from __future__ import annotations

import asyncio
import re
import time
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import quote_plus, urlparse

from app.browser.service import BrowserService
from app.chat.confidence import ResponseConfidenceAnalyzer
from app.chat.intent import IntentCategory, IntentClassifier
from app.chat.memory_manager import RelevantMemoryManager, owner_scope
from app.chat.monitoring_logger import MonitoringLogger, PipelineMetadata
from app.chat.response_generator import GenerationContext, ResponseGenerator
from app.chat.routing import RoutingDecision, RoutingEngine
from app.chat.schemas import ChatMessage
from app.chat.search_router import SearchRouter
from app.core.interfaces import LLMProvider, MemoryManager, Planner, ToolManager
from app.core.logging import get_logger
from app.core.settings import Settings
from app.images.service import ImageSearchService
from app.memory import facts as memory_facts
from app.memory.history_store import ConversationHistoryStore
from app.memory.manager import PlaceholderMemoryManager
from app.monitoring.service import MonitoringService
from app.web.search import (
    CitationBuilder,
    EvidenceValidationResult,
    SearXNGClient,
    WebContentExtractor,
    WebSearchPipeline,
)

logger = get_logger(__name__)

OFFLINE_DISCLAIMER = (
    "⚠️ *Live sources were unavailable, so this answer is from my offline knowledge "
    "and may be out of date.*\n\n"
)
LIVE_SOURCES_SEPARATOR = "\n\n---\n🔎 **Checked live sources:**\n\n"

# Phrases showing the local model itself admits it lacks current information.
KNOWLEDGE_CUTOFF_PHRASES = (
    "as of my last update",
    "as of my last knowledge update",
    "as of my knowledge cutoff",
    "knowledge cutoff",
    "knowledge cut-off",
    "my training data",
    "my training cutoff",
    "i don't have real-time",
    "i do not have real-time",
    "i don't have access to real-time",
    "i do not have access to real-time",
    "i don't have access to current",
    "i do not have access to current",
    "i don't have current information",
    "i do not have current information",
    "i cannot browse",
    "i can't browse",
    "i am unable to browse",
    "i'm unable to browse",
    "i cannot access the internet",
    "i can't access the internet",
    "i don't have the ability to browse",
    "i don't have live",
    "i do not have live",
)

PAGE_TEXT_LIMIT = 8000

BROWSER_TOOL_NAMES = {
    "open": "browser_open",
    "navigate": "browser_navigate",
    "search": "browser_search",
    "screenshot": "browser_screenshot",
    "click": "browser_click",
    "click_text": "browser_click_text",
    "type": "browser_type",
    "fill_search": "browser_fill_search",
    "press": "browser_press_key",
    "scroll": "browser_scroll",
    "back": "browser_back",
    "forward": "browser_forward",
    "reload": "browser_reload",
    "minimize": "browser_minimize",
    "restore": "browser_restore",
    "maximize": "browser_maximize",
    "close_tab": "browser_close_tab",
    "close": "browser_close",
    "get_content": "browser_get_content",
}

# Background jobs (long-term memory extraction) outlive the request that
# started them; keep references so they are not garbage-collected mid-run.
_BACKGROUND_TASKS: set[asyncio.Task[Any]] = set()


def _run_in_background(coro: Any) -> asyncio.Task[Any]:
    task = asyncio.create_task(coro)
    _BACKGROUND_TASKS.add(task)
    task.add_done_callback(_BACKGROUND_TASKS.discard)
    return task


async def wait_for_background_tasks() -> None:
    """Wait for pending background jobs (used by tests and shutdown)."""
    while _BACKGROUND_TASKS:
        await asyncio.gather(*list(_BACKGROUND_TASKS), return_exceptions=True)


# Plan steps that act on the floating browser's native tabs. Only the desktop
# shell owns those tabs, so these are sent to it as ``browser_command`` stream
# metadata instead of being executed through backend automation.
NATIVE_TAB_ACTIONS = frozenset({"close_tab", "close_other_tabs", "close_all_tabs"})


@dataclass(frozen=True)
class OrchestrationDecision:
    use_memory: bool = False
    use_web_search: bool = False
    use_image_search: bool = False
    use_tools: bool = False


class FallbackManager:
    """Gracefully degrade when optional backend components fail."""

    async def search_with_retry(
        self,
        pipeline: WebSearchPipeline | None,
        query: str,
        *,
        # Matches the context builder's six slots (a summary + five sources).
        limit: int = 6,
    ) -> tuple[str, list[dict[str, Any]], EvidenceValidationResult]:
        if pipeline is None:
            return (
                "",
                [],
                EvidenceValidationResult(supported=False, reason="web search not configured"),
            )

        last_error = "search failed"
        for _ in range(2):
            try:
                if hasattr(pipeline, "run_with_evidence"):
                    return await pipeline.run_with_evidence(query, limit=limit)
                context, citations = await pipeline.run(query, limit=limit)
                return (
                    context,
                    citations,
                    EvidenceValidationResult(
                        supported=bool(context),
                        reason="legacy pipeline fallback",
                        source_count=len(citations),
                    ),
                )
            except Exception as exc:  # pragma: no cover - defensive guard
                last_error = str(exc)
                logger.warning("web_search_attempt_failed", exc_info=exc)
        return "", [], EvidenceValidationResult(supported=False, reason=last_error)


class ConversationOrchestrator:
    """Intent-first orchestration for memory, web search, browser actions and Ollama.

    Besides text chunks, ``stream_response`` yields empty strings whenever it has
    stream metadata for the client (route decision, status, browser URL). Callers
    collect it with :meth:`pop_stream_metadata` right after each yielded chunk.
    """

    def __init__(
        self,
        llm_provider: LLMProvider,
        memory_manager: MemoryManager | None = None,
        settings: Settings | None = None,
        prompt_builder: object | None = None,
        history_store: ConversationHistoryStore | None = None,
        web_search_client: SearXNGClient | None = None,
        web_content_extractor: WebContentExtractor | None = None,
        web_search_pipeline: WebSearchPipeline | None = None,
        image_search_service: ImageSearchService | None = None,
        search_decision_engine: object | None = None,
        monitoring_service: MonitoringService | None = None,
        confidence_threshold: float = 0.55,
        max_history_messages: int = 20,
        planner: Planner | None = None,
        tool_manager: ToolManager | None = None,
        browser_service: BrowserService | None = None,
        youtube_command_router: Any = None,
        video_command_router: Any = None,
        search_router: SearchRouter | None = None,
    ) -> None:
        self._llm_provider = llm_provider
        self._memory_manager = memory_manager or PlaceholderMemoryManager()
        self._settings = settings
        self._history_store = history_store
        self._web_search_client = web_search_client
        self._web_content_extractor = web_content_extractor or WebContentExtractor()
        self._web_search_pipeline = web_search_pipeline or WebSearchPipeline(
            search_client=self._web_search_client
        )
        self._image_search_service = image_search_service
        self._pending_image_search_metadata: dict[str, Any] | None = None
        self._pending_stream_metadata: dict[str, Any] = {}
        self._monitoring_service = monitoring_service
        self._confidence_analyzer = ResponseConfidenceAnalyzer()

        # Dynamic fallback imports to prevent circular issues
        from app.agents.planner import PlaceholderPlanner
        from app.tools.manager import PlaceholderToolManager

        self._planner = planner or PlaceholderPlanner(settings, llm_provider)
        self._tool_manager = tool_manager or PlaceholderToolManager()
        self._browser_service = browser_service
        if youtube_command_router is None and browser_service is not None:
            from app.youtube.youtube_command_router import YouTubeCommandRouter
            from app.youtube.youtube_manager import YouTubeManager

            youtube_command_router = YouTubeCommandRouter(YouTubeManager(browser_service))
        self._youtube_command_router = youtube_command_router
        self._video_command_router = video_command_router

        self._intent_classifier = IntentClassifier()
        self._routing_engine = RoutingEngine()
        self._search_router = search_router or SearchRouter(
            llm_provider,
            enabled=bool(getattr(settings, "search_router_llm", True)),
            timeout=float(getattr(settings, "search_router_timeout", 4.0)),
        )
        self._relevant_memory = RelevantMemoryManager(self._memory_manager)
        self._response_generator = ResponseGenerator(llm_provider, prompt_builder=prompt_builder)  # type: ignore[arg-type]
        self._fallback_manager = FallbackManager()
        self._monitoring_logger = MonitoringLogger(monitoring_service)
        self._citation_builder = CitationBuilder()
        self._confidence_threshold = confidence_threshold
        self._max_history_messages = max_history_messages

    # ------------------------------------------------------------------ stream metadata
    def pop_image_search_metadata(self) -> dict[str, Any] | None:
        payload = self._pending_image_search_metadata
        self._pending_image_search_metadata = None
        return payload

    def pop_video_search_metadata(self) -> dict[str, Any] | None:
        if self._video_command_router is None:
            return None
        return self._video_command_router.pop_search_metadata()

    def pop_stream_metadata(self) -> dict[str, Any] | None:
        """Return and clear pending client metadata (keys: route, status, browser_url, browser_command)."""
        payload = self._pending_stream_metadata
        self._pending_stream_metadata = {}
        return payload or None

    def pop_route_metadata(self) -> dict[str, Any] | None:
        """Return only the pending route decision (kept for API symmetry)."""
        return self._pending_stream_metadata.pop("route", None)

    def _queue_route(self, decision: RoutingDecision | None, *, mode: str, reason: str | None = None) -> None:
        self._pending_stream_metadata["route"] = {
            "intent": decision.intent.category.value if decision else "Unknown",
            "use_search": bool(decision.use_search) if decision else False,
            "use_memory": bool(decision.use_memory) if decision else False,
            "mode": mode,
            "reason": reason or (decision.reason if decision else ""),
        }

    def _queue_status(self, status: str) -> None:
        self._pending_stream_metadata["status"] = status

    def set_video_context(
        self,
        conversation_id: str | None,
        results: list[dict[str, Any]],
        selected: dict[str, Any] | None,
    ) -> None:
        if self._video_command_router is not None:
            self._video_command_router.set_context(conversation_id, results, selected)

    def decide(self, messages: list[dict[str, str]]) -> OrchestrationDecision:
        """Compatibility shim for existing tests and callers."""
        user_query = self._last_user_message(messages)
        has_history = len(messages) > 1
        intent = self._intent_classifier.classify(user_query, has_history=has_history)
        decision = self._routing_engine.decide(intent)
        return OrchestrationDecision(
            use_memory=decision.use_memory,
            use_web_search=decision.use_search,
            use_image_search=decision.use_image_search,
        )

    # ------------------------------------------------------------------ main pipeline
    async def stream_response(
        self,
        messages: list[dict[str, str]],
        *,
        conversation_id: str | None = None,
        user_id: str | None = None,
        system_prompt: str | None = None,
        temperature: float | None = None,
        max_tokens: int | None = None,
        top_p: float | None = None,
        request_source: str | None = None,
        page_context: Mapping[str, Any] | None = None,
    ) -> AsyncIterator[str]:
        started_at = self._monitoring_logger.start_timer()
        await self._monitoring_logger.request_received(
            conversation_id=conversation_id, message_count=len(messages)
        )

        user_query = self._last_user_message(messages)
        history_messages = await self._load_history(messages, conversation_id, user_id=user_id)
        page = self._clean_page_context(page_context)
        intent = self._intent_classifier.classify(user_query, has_history=bool(history_messages))
        decision = self._routing_engine.decide(intent)
        if page is not None:
            decision = RoutingDecision(
                intent=intent,
                use_memory=False,
                use_search=False,
                use_image_search=False,
                use_ollama=True,
                use_tools=False,
                use_planner=False,
                confidence=95,
                reason="Answering about the page open in the floating browser.",
            )
        metadata = PipelineMetadata(
            intent=intent.category.value,
            memory="Skipped",
            search="Skipped",
            ollama="Skipped",
            confidence=decision.confidence,
            reason=decision.reason,
        )

        metadata.details["routing_confidence"] = decision.confidence
        metadata.details["request_source"] = request_source
        await self._monitoring_logger.pipeline_stage(
            event_type="chat.routing",
            title="Chat route selected",
            description=f"Request classified as {intent.category.value}.",
            conversation_id=conversation_id,
            details={
                "intent": intent.category.value,
                "use_memory": decision.use_memory,
                "use_search": decision.use_search,
                "use_ollama": decision.use_ollama,
                "confidence": decision.confidence,
                "reason": decision.reason,
                "page_context": page is not None,
            },
            status="complete",
        )

        generation_metadata: dict[str, Any] = {
            "conversation_id": conversation_id,
            "temperature": temperature,
            "max_tokens": max_tokens,
            "top_p": top_p,
            "intent": intent.category.value,
            "request_source": request_source,
        }

        response_parts: list[str] = []
        citations: list[dict[str, Any]] = []

        try:
            # -------------------------------------------------- page Q&A
            if page is not None:
                self._queue_route(decision, mode="page")
                self._queue_status("generating")
                yield ""
                metadata.ollama = "Used"
                metadata.details["page_url"] = page.get("url")
                async for chunk in self._response_generator.stream(
                    GenerationContext(
                        user_query=user_query,
                        history=history_messages,
                        system_prompt=system_prompt,
                        page_context=page,
                        metadata={**generation_metadata, "route": {"page": True}},
                    )
                ):
                    response_parts.append(chunk)
                    yield chunk
                if not "".join(response_parts).strip():
                    fallback = "I couldn't read enough of this page to answer. Try reloading it."
                    response_parts.append(fallback)
                    yield fallback
                return

            # -------------------------------------------------- dedicated routers
            if self._video_command_router is not None:
                video_response = await self._video_command_router.execute(
                    user_query,
                    conversation_id,
                    **owner_scope(user_id),
                )
                if video_response is not None:
                    self._queue_route(decision, mode="direct", reason="Video search command.")
                    yield ""
                    response_parts.append(video_response)
                    yield video_response
                    return

            if self._youtube_command_router is not None:
                youtube_response = await self._youtube_command_router.execute(
                    user_query,
                    conversation_id,
                )
                if youtube_response is not None:
                    self._queue_route(decision, mode="browser", reason="YouTube command.")
                    pop_url = getattr(self._youtube_command_router, "pop_browser_url", None)
                    fallback_url = pop_url() if callable(pop_url) else None
                    if isinstance(fallback_url, str) and fallback_url:
                        self._pending_stream_metadata["browser_url"] = fallback_url
                        metadata.details["browser_url"] = fallback_url
                    yield ""
                    response_parts.append(youtube_response)
                    yield youtube_response
                    return

            direct_response = self._direct_response(intent.category, user_query)
            if direct_response is not None:
                self._queue_route(decision, mode="direct", reason="Answered deterministically.")
                yield ""
                response_parts.append(direct_response)
                yield direct_response
                return

            # -------------------------------------------------- browser automation
            if decision.use_planner:
                self._queue_route(decision, mode="browser")
                yield ""
                async for chunk in self._run_browser_plan(user_query, metadata, conversation_id):
                    if chunk:
                        response_parts.append(chunk)
                    yield chunk
                return

            # -------------------------------------------------- image search
            if decision.use_image_search:
                self._queue_route(decision, mode="image")
                yield ""
                image_service = self._image_search_service
                if image_service is None:
                    fallback = "Image search is not configured right now."
                    response_parts.append(fallback)
                    yield fallback
                    return

                image_response = await image_service.search(
                    user_query,
                    limit=12,
                    conversation_id=conversation_id,
                    request_source=request_source,
                )
                image_metadata = {
                    "query": image_response.query,
                    "request_source": image_response.request_source,
                    "provider": image_response.provider,
                    "results": [result.model_dump() for result in image_response.results],
                }
                metadata.details["image_search"] = image_metadata
                metadata.details["image_result_count"] = len(image_response.results)
                metadata.details["route"] = {"image_search": True}
                self._pending_image_search_metadata = image_metadata
                confirmation = (
                    "I found several images for your request. They are displayed in the Image Viewer."
                    if image_response.results
                    else "I could not find reliable image results for that request right now."
                )
                response_parts.append(confirmation)
                yield confirmation
                return

            # -------------------------------------------------- hybrid search routing
            if intent.needs_llm_check and decision.use_ollama and not decision.use_search:
                verdict = await self._search_router.should_search(user_query)
                metadata.details["llm_router_verdict"] = verdict
                if verdict:
                    decision = self._routing_engine.with_search(
                        decision, "Local model judged that live web data is needed."
                    )
                    metadata.reason = decision.reason

            self._queue_route(decision, mode=decision.mode)
            yield ""

            # Profile facts (name, city, preferences...) personalise every
            # model-generated answer; semantic recall only when routed to memory.
            memory_result = await self._relevant_memory.retrieve(
                user_query,
                enabled=decision.use_memory,
                limit=5,
                include_profile=decision.use_ollama,
                user_id=user_id,
            )
            metadata.memory = (
                f"Used ({memory_result.result_count})"
                if memory_result.used
                else f"Skipped ({memory_result.skipped_reason})"
            )

            await self._monitoring_logger.pipeline_stage(
                event_type="chat.memory_completed",
                title="Memory lookup completed",
                description=metadata.memory,
                conversation_id=conversation_id,
                details={"enabled": decision.use_memory, "result_count": memory_result.result_count},
                status="complete",
            )

            web_context = ""
            if decision.use_search:
                self._queue_status("searching")
                yield ""
                web_context, citations, validation = await self._fallback_manager.search_with_retry(
                    self._web_search_pipeline,
                    self._resolve_follow_up_query(user_query, history_messages, decision),
                    limit=5,
                )
                if not validation.supported:
                    web_context, citations = "", []
                metadata.search = "Used" if web_context else f"Failed ({validation.reason})"
                metadata.sources = self._unique_source_count(citations)
                metadata.details["search_validation"] = validation.reason
            else:
                validation = EvidenceValidationResult(supported=False, reason="search skipped by router")

            search_ok = bool(validation.supported or not decision.use_search)
            await self._monitoring_logger.pipeline_stage(
                event_type="chat.search_completed",
                title=(
                    "Web search stage completed"
                    if search_ok
                    else "Web search failed — answered from the local model"
                ),
                description=(
                    f"Web search returned {len(citations)} usable sources."
                    if search_ok
                    else f"No usable web sources ({validation.reason}); Aether fell back to the local model."
                ),
                conversation_id=conversation_id,
                details={
                    "validation": validation.reason,
                    "source_count": len(citations),
                    "fallback": not search_ok,
                },
                status="complete" if search_ok else "fallback",
                severity="success" if search_ok else "warning",
            )

            if decision.use_search and not web_context:
                # Never refuse: fall back to the local model with a visible caveat.
                response_parts.append(OFFLINE_DISCLAIMER)
                yield OFFLINE_DISCLAIMER

            metadata.ollama = "Used" if decision.use_ollama else "Skipped"
            if decision.use_ollama:
                self._queue_status("generating")
                yield ""
                await self._monitoring_logger.pipeline_stage(
                    event_type="chat.model_started",
                    title="Model generation started",
                    description="Generating a response with the configured language model.",
                    conversation_id=conversation_id,
                    details={"provider": "ollama", "temperature": temperature, "max_tokens": max_tokens},
                )
                generated_chunks: list[str] = []
                async for chunk in self._response_generator.stream(
                    GenerationContext(
                        user_query=user_query,
                        history=history_messages,
                        memory_context=memory_result.context or None,
                        web_context=web_context or None,
                        system_prompt=system_prompt,
                        metadata={
                            **generation_metadata,
                            "route": {
                                "memory": decision.use_memory,
                                "search": decision.use_search,
                                "image_search": decision.use_image_search,
                                "ollama": decision.use_ollama,
                            },
                        },
                    )
                ):
                    generated_chunks.append(chunk)
                    response_parts.append(chunk)
                    yield chunk

                generated_response = "".join(generated_chunks).strip()
                await self._monitoring_logger.pipeline_stage(
                    event_type="chat.model_completed",
                    title="Model generation completed",
                    description=f"Generated {len(generated_response)} response characters.",
                    conversation_id=conversation_id,
                    details={"response_length": len(generated_response)},
                    status="complete",
                    severity="success",
                )
                if not generated_response:
                    logger.warning("empty_llm_response")
                    fallback_message = "I was unable to generate a response. Please try again."
                    response_parts.append(fallback_message)
                    yield fallback_message
                    return

                confidence = self._confidence_analyzer.analyze(
                    generated_response,
                    query=user_query,
                    citations=len(citations),
                )
                metadata.details.update(
                    {
                        "response_confidence": confidence.score,
                        "confidence_reason": confidence.reason,
                        "response_length": len(generated_response),
                    }
                )

                # The model admitted it lacks current information: ground it with
                # live sources and append (never replace) the streamed answer.
                if not decision.use_search and self._admits_missing_live_data(generated_response):
                    logger.info("knowledge_cutoff_fallback_triggered", extra={"query": user_query})
                    self._queue_status("searching")
                    yield ""
                    retry_context, retry_citations, retry_validation = (
                        await self._fallback_manager.search_with_retry(
                            self._web_search_pipeline,
                            user_query,
                            limit=5,
                        )
                    )
                    if retry_validation.supported and retry_context:
                        metadata.search = "Triggered by knowledge-cutoff answer"
                        citations.extend(retry_citations)
                        response_parts.append(LIVE_SOURCES_SEPARATOR)
                        yield LIVE_SOURCES_SEPARATOR
                        self._queue_status("generating")
                        yield ""
                        async for retry_chunk in self._response_generator.stream(
                            GenerationContext(
                                user_query=user_query,
                                history=history_messages,
                                memory_context=memory_result.context or None,
                                web_context=retry_context,
                                system_prompt=system_prompt,
                                metadata={**generation_metadata, "reason": "knowledge_cutoff_fallback"},
                            )
                        ):
                            response_parts.append(retry_chunk)
                            yield retry_chunk

            unique_citations = self._deduplicate_citations(citations)
            if unique_citations:
                sources_section = self._citation_builder.build_markdown(unique_citations)
                if sources_section:
                    response_parts.append(sources_section)
                    yield sources_section

        except Exception as exc:  # pragma: no cover - defensive guard
            logger.exception("conversation_orchestration_failed", exc_info=exc)
            if self._is_model_unreachable(exc):
                fallback = (
                    "⚠️ Aether can't reach the local AI model. Make sure Ollama is running "
                    "(`ollama serve`) and the configured model is pulled, then try again."
                )
            else:
                fallback = "Aether hit a backend error while generating the response. Please try again."
            model_down = self._is_model_unreachable(exc)
            try:
                await self._monitoring_logger.pipeline_stage(
                    event_type="chat.model_unreachable" if model_down else "chat.failed",
                    title="AI model unreachable" if model_down else "Chat response failed",
                    description=(
                        "Aether can't reach the local AI model (Ollama)."
                        if model_down
                        else f"The backend failed while answering: {exc}"
                    ),
                    conversation_id=conversation_id,
                    details={"error": str(exc)[:300]},
                    status="error",
                    severity="error",
                )
            except Exception:  # monitoring must never mask the reply
                pass
            response_parts.append(("\n\n" if response_parts else "") + fallback)
            yield ("\n\n" if len(response_parts) > 1 else "") + fallback
        finally:
            full_response = "".join(response_parts)
            await self._persist_conversation(
                conversation_id,
                user_query,
                full_response,
                intent_category=intent.category,
                extract_in_background=True,
                user_id=user_id,
            )
            metadata.latency_ms = int((time.perf_counter() - started_at) * 1000)
            metadata.sources = self._unique_source_count(citations)
            await self._monitoring_logger.response_ready(
                conversation_id=conversation_id, metadata=metadata
            )

    # ------------------------------------------------------------------ browser automation
    async def _run_browser_plan(
        self,
        user_query: str,
        metadata: PipelineMetadata,
        conversation_id: str | None,
    ) -> AsyncIterator[str]:
        await self._monitoring_logger.pipeline_stage(
            event_type="chat.planner_started",
            title="Planner Execution Started",
            description=f"Formulating a browser action plan for: '{user_query}'",
            conversation_id=conversation_id,
            details={"objective": user_query},
        )
        try:
            plan_steps = [str(step) for step in await self._planner.create_plan(user_query) if str(step).strip()]
        except Exception as exc:
            logger.error("planner_creation_failed", error=str(exc))
            yield "I couldn't work out the browser steps for that. Try rephrasing it, e.g. “search lofi on YouTube”."
            return
        metadata.details["plan_steps"] = list(plan_steps)
        await self._monitoring_logger.pipeline_stage(
            event_type="chat.planner_completed",
            title="Planner Formulated Plan",
            description=f"Generated {len(plan_steps)} actions to execute.",
            conversation_id=conversation_id,
            details={"plan_steps": list(plan_steps)},
            status="complete",
        )
        if not plan_steps:
            yield "I couldn't work out the browser steps for that."
            return

        steps = [self._split_step(step) for step in plan_steps]

        # A single navigation is fastest when the desktop shell opens it natively.
        if len(steps) == 1 and steps[0][0] in {"open", "navigate", "search"}:
            action, target = steps[0]
            url = self._browser_target_url(target if action != "search" else target or user_query)
            metadata.details["browser_url"] = url
            self._pending_stream_metadata["browser_url"] = url
            yield ""
            yield f"🌐 Opening {self._friendly_url(url)} in the floating browser."
            return

        only_tab_actions = all(action in NATIVE_TAB_ACTIONS for action, _ in steps)
        for index, (action, target) in enumerate(steps):
            if action in NATIVE_TAB_ACTIONS:
                command = self._native_tab_command(action, target)
                metadata.details.setdefault("browser_commands", []).append(command)
                self._pending_stream_metadata["browser_command"] = command
                yield ""  # flush the command as its own chunk, in step order
                yield self._tab_step_message(action, target)
                continue
            yield self._step_status_line(action, target)
            tool_name = BROWSER_TOOL_NAMES.get(action, f"browser_{action}")
            tool_args = self._tool_args(action, target)
            try:
                if not self._browser_service:
                    raise RuntimeError("browser automation is not connected")
                if not hasattr(self._tool_manager, "execute_tool"):
                    raise RuntimeError("the tool manager cannot execute browser tools")
                result = await self._tool_manager.execute_tool(  # type: ignore[attr-defined]
                    tool_name, tool_args, self._browser_service
                )
                await self._monitoring_logger.pipeline_stage(
                    event_type=f"chat.tool.{tool_name}",
                    title=f"Action {action} completed",
                    description=str(result)[:300],
                    conversation_id=conversation_id,
                    details={"args": tool_args, "result": str(result)[:300]},
                    status="complete",
                    severity="success",
                )
                if action == "screenshot" and isinstance(result, str) and result:
                    yield f"📸 Screenshot saved: `{result}`\n"
            except Exception as exc:
                logger.warning("browser_step_failed", step=f"{action}:{target}", error=str(exc))
                await self._monitoring_logger.pipeline_stage(
                    event_type="chat.tool.error",
                    title=f"Action {action} failed",
                    description=str(exc),
                    conversation_id=conversation_id,
                    details={"step": f"{action}:{target}", "error": str(exc)},
                    status="error",
                    severity="error",
                )
                if action in {"open", "navigate", "search"}:
                    # Automation (CDP) unavailable: let the desktop shell open it natively.
                    url = self._browser_target_url(target)
                    metadata.details["browser_url"] = url
                    self._pending_stream_metadata["browser_url"] = url
                    yield ""
                    message = f"🌐 Opening {self._friendly_url(url)} in the floating browser."
                    if index < len(steps) - 1:
                        message += " Once it has loaded, ask me again for the next step."
                    yield message
                    return
                yield f"⚠️ I couldn't {self._step_verb(action, target)}: {exc}"
                return

        if not only_tab_actions:
            yield "✅ Done."

    @staticmethod
    def _native_tab_command(action: str, target: str) -> dict[str, Any]:
        command: dict[str, Any] = {"action": action}
        target = target.strip()
        if action == "close_tab" and target:
            command["target"] = int(target) if re.fullmatch(r"-?\d+", target) else target
        return command

    @staticmethod
    def _tab_step_message(action: str, target: str) -> str:
        if action == "close_all_tabs":
            return "🗂️ Closing all tabs in the floating browser.\n"
        if action == "close_other_tabs":
            return "🗂️ Closing the other tabs.\n"
        target = target.strip()
        if not target:
            return "🗂️ Closing the current tab.\n"
        if target == "-1":
            return "🗂️ Closing the last tab.\n"
        if re.fullmatch(r"\d+", target):
            return f"🗂️ Closing tab {target}.\n"
        return f"🗂️ Closing the {target} tab.\n"

    @staticmethod
    def _split_step(step: str) -> tuple[str, str]:
        if ":" in step and not re.match(r"^https?://", step):
            action, target = step.split(":", 1)
            return action.strip().lower(), target.strip()
        return step.strip().lower(), ""

    @staticmethod
    def _tool_args(action: str, target: str) -> dict[str, Any]:
        if action in {"open", "navigate"}:
            return {"url": target}
        if action == "search":
            return {"query": target}
        if action == "screenshot":
            return {"full_page": target == "full"}
        if action == "scroll":
            return {"direction": target or "down"}
        if action == "click":
            return {"selector": target}
        if action == "click_text":
            return {"text": target}
        if action == "type":
            if "|" in target:
                selector, value = target.split("|", 1)
                return {"selector": selector, "text": value}
            return {"text": target}
        if action == "fill_search":
            return {"text": target}
        if action == "press":
            return {"key": target or "Enter"}
        return {"target": target} if target else {}

    def _step_status_line(self, action: str, target: str) -> str:
        if action in {"open", "navigate"}:
            return f"🌐 Opening {self._friendly_url(self._browser_target_url(target))}…\n"
        if action == "search":
            return f"🔎 Searching for “{target}”…\n"
        if action == "screenshot":
            return "📸 Taking a screenshot…\n"
        if action == "scroll":
            return f"📜 Scrolling {target or 'down'}…\n"
        if action in {"click", "click_text"}:
            return f"🖱️ Clicking “{target}”…\n"
        if action in {"type", "fill_search"}:
            text = target.split("|", 1)[-1]
            return f"⌨️ Typing “{text}”…\n"
        if action == "back":
            return "↩️ Going back…\n"
        if action == "forward":
            return "↪️ Going forward…\n"
        if action == "reload":
            return "🔄 Reloading the page…\n"
        return f"⚙️ {action.replace('_', ' ').capitalize()}…\n"

    @staticmethod
    def _step_verb(action: str, target: str) -> str:
        verbs = {
            "click": f"click “{target}”",
            "click_text": f"click “{target}”",
            "type": "type into the page",
            "fill_search": f"type “{target}” into the search box",
            "scroll": f"scroll {target or 'down'}",
            "screenshot": "take a screenshot",
        }
        return verbs.get(action, action.replace("_", " "))

    @staticmethod
    def _browser_target_url(target: str) -> str:
        candidate = target.strip()
        if not candidate:
            return "https://www.google.com"
        if re.match(r"^https?://", candidate, re.I):
            return candidate
        if re.match(r"^[\w-]+(\.[\w-]+)+(:\d+)?(/\S*)?$", candidate):
            return f"https://{candidate}"
        return f"https://www.google.com/search?q={quote_plus(candidate)}"

    @staticmethod
    def _friendly_url(url: str) -> str:
        parsed = urlparse(url)
        host = parsed.netloc.removeprefix("www.")
        if host == "google.com" and parsed.path.startswith("/search"):
            match = re.search(r"[?&]q=([^&]+)", url)
            if match:
                from urllib.parse import unquote_plus

                return f"Google results for “{unquote_plus(match.group(1))}”"
        return host or url

    # ------------------------------------------------------------------ helpers
    @staticmethod
    def _is_model_unreachable(exc: BaseException) -> bool:
        import httpx

        return isinstance(exc, (httpx.ConnectError, httpx.ConnectTimeout, ConnectionError)) or (
            isinstance(exc, httpx.HTTPStatusError) and exc.response.status_code == 404
        )

    @staticmethod
    def _admits_missing_live_data(response: str) -> bool:
        lowered = response.lower().replace("’", "'")
        return any(phrase in lowered for phrase in KNOWLEDGE_CUTOFF_PHRASES)

    @staticmethod
    def _clean_page_context(page_context: Mapping[str, Any] | None) -> dict[str, str] | None:
        if not isinstance(page_context, Mapping):
            return None
        text = re.sub(r"[ \t]+", " ", str(page_context.get("text") or "")).strip()
        if not text:
            return None
        return {
            "url": str(page_context.get("url") or "").strip()[:2000],
            "title": str(page_context.get("title") or "").strip()[:300],
            "text": text[:PAGE_TEXT_LIMIT],
        }

    def _direct_response(self, category: IntentCategory, query: str) -> str | None:
        if category == IntentCategory.GREETING:
            return "Hello! How can I help you today?"
        if category == IntentCategory.IDENTITY_QUESTION:
            return "I'm Aether, your self-hosted AI assistant."
        return self._build_current_datetime_response(query)

    def _last_user_message(self, messages: list[dict[str, str]]) -> str:
        return next(
            (
                message.get("content", "")
                for message in reversed(messages)
                if message.get("role") == "user"
            ),
            "",
        )

    async def _load_history(
        self,
        messages: list[dict[str, str]],
        conversation_id: str | None,
        *,
        user_id: str | None = None,
    ) -> list[ChatMessage]:
        """Short-term memory: the recent turns of this session's conversation.

        The stored conversation is authoritative (the desktop app sends only the
        new message). Messages sent inline by the client are used only when
        there is no stored history, so turns are never counted twice.
        """
        history: list[ChatMessage] = []
        if conversation_id and self._history_store is not None:
            try:
                stored_history = (
                    await self._history_store.get_conversation(
                        conversation_id, limit=self._max_history_messages, user_id=user_id
                    )
                ) or []
            except Exception as exc:  # history must never break a reply
                logger.warning("conversation_history_unavailable", error=str(exc))
                stored_history = []
            history.extend(
                ChatMessage(role=message["role"], content=message["content"])
                for message in stored_history
                if str(message.get("content") or "").strip()
            )

        if not history:
            history.extend(
                ChatMessage(role=message["role"], content=message["content"])
                for message in messages[:-1]
                if message.get("role") in {"system", "user", "assistant", "tool"}
                and str(message.get("content") or "").strip()
            )
        return history[-self._max_history_messages :]

    def _resolve_follow_up_query(
        self, query: str, history: list[ChatMessage], decision: RoutingDecision
    ) -> str:
        """Turn "How old is he?" into "Narendra Modi How old is he?" for the search engine."""
        if decision.intent.category != IntentCategory.FOLLOW_UP_QUESTION or not history:
            return query
        recent = [message for message in history if message.role in {"user", "assistant"}][-4:]
        for message in reversed(recent):
            first_sentence = re.split(r"(?<=[.!?])\s+", message.content.strip(), maxsplit=1)[0]
            entities = re.findall(
                r"\b([A-Z][a-zA-Z0-9&.'-]+(?:\s+(?:of\s+|the\s+)?[A-Z][a-zA-Z0-9&.'-]+)+)\b",
                first_sentence,
            )
            entities = [
                entity
                for entity in entities
                if entity.split()[0].lower() not in {"the", "i", "what", "who", "how", "when", "where"}
            ]
            if entities:
                return f"{entities[0]} {query}"
        last_user = next((message.content for message in reversed(recent) if message.role == "user"), "")
        return f"{last_user} {query}".strip()

    async def _persist_conversation(
        self,
        conversation_id: str | None,
        user_query: str,
        assistant_response: str,
        intent_category: IntentCategory | None = None,
        *,
        extract_in_background: bool = False,
        user_id: str | None = None,
    ) -> None:
        """Store the turn in this session's history, then update long-term memory.

        From the live chat stream, fact extraction (an extra model call) runs in
        the background so the reply finishes immediately.
        """
        if not conversation_id or self._history_store is None or not user_query.strip():
            return
        try:
            await self._history_store.ensure_conversation(
                conversation_id, title="conversation", user_id=user_id
            )
            await self._history_store.append_message(conversation_id, "user", user_query, user_id=user_id)
            # An empty reply (aborted or failed stream) would teach the model
            # that the question was answered with nothing.
            if assistant_response.strip():
                await self._history_store.append_message(
                    conversation_id, "assistant", assistant_response, user_id=user_id
                )
        except Exception as exc:
            logger.warning("conversation_history_save_failed", error=str(exc))

        if not self._should_extract_memory(intent_category, user_query):
            return
        extraction = self._extract_and_save_memories(
            conversation_id, user_query, assistant_response, intent_category, user_id=user_id
        )
        if extract_in_background:
            _run_in_background(extraction)
        else:
            await extraction

    def _should_extract_memory(self, intent_category: IntentCategory | None, query: str) -> bool:
        """Only messages where the user shares something about themselves."""
        if intent_category is not None:
            ignore_categories = {
                IntentCategory.GREETING,
                IntentCategory.WEATHER,
                IntentCategory.FINANCE,
                IntentCategory.SPORTS,
                IntentCategory.NEWS,
                IntentCategory.IMAGE_SEARCH,
                IntentCategory.LOCAL_SEARCH,
                IntentCategory.TIME_SENSITIVE_QUESTION,
                IntentCategory.BROWSER_ACTION,
            }
            if intent_category in ignore_categories:
                return False
        return memory_facts.should_extract(query)

    async def _extract_and_save_memories(
        self,
        conversation_id: str,
        user_query: str,
        assistant_response: str,
        intent_category: IntentCategory | None = None,
        *,
        user_id: str | None = None,
    ) -> None:
        if not self._memory_manager or isinstance(self._memory_manager, PlaceholderMemoryManager):
            return

        if not self._should_extract_memory(intent_category, user_query):
            logger.info("memory_extraction_skipped_non_personal", extra={"query": user_query})
            return

        try:
            extracted = await self._llm_provider.complete(
                memory_facts.extraction_prompt(user_query, assistant_response),
                metadata={"temperature": 0, "max_tokens": 200},
            )
            facts = memory_facts.parse_extracted_facts(extracted or "")
            if not facts:
                return

            scope = owner_scope(user_id)
            existing_memories = await self._list_memories_safely(user_id)
            for fact in facts:
                # Same fact already stored (semantically) -> nothing to do.
                similar = await self._memory_manager.search_semantic(fact, limit=1, **scope)
                if similar:
                    distance = similar[0].get("distance")
                    if distance is not None and float(distance) < 0.25:
                        logger.info("memory_duplicate_skipped", extra={"fact": fact, "distance": distance})
                        continue

                key = memory_facts.fact_key(fact)
                if key:
                    # Single-valued facts (name, age, city...): the new statement
                    # replaces what was stored before instead of contradicting it.
                    stale_ids = [
                        str(memory["id"])
                        for memory in existing_memories
                        if memory.get("id")
                        and (memory.get("fact_key") or memory_facts.fact_key(str(memory.get("content") or ""))) == key
                        and str(memory.get("content") or "").strip().lower() != fact.lower()
                    ]
                    if stale_ids:
                        await self._delete_memories_safely(stale_ids, user_id)
                        logger.info("memory_superseded", extra={"fact_key": key, "replaced": len(stale_ids)})

                event: dict[str, Any] = {
                    "content": fact,
                    "source": "conversation",
                    "conversation_id": conversation_id,
                }
                if user_id is not None:
                    event["user_id"] = user_id
                if key:
                    event["fact_key"] = key
                await self._memory_manager.record_event(event)
                logger.info("memory_saved", extra={"conversation_id": conversation_id, "fact": fact})
        except Exception as exc:
            logger.warning("failed_to_extract_or_save_memory", exc_info=exc)
            await self._monitoring_logger.pipeline_stage(
                event_type="memory.save_failed",
                title="Memory could not be saved",
                description=f"Aether could not update long-term memory: {exc}",
                conversation_id=conversation_id,
                status="error",
                severity="warning",
            )

    async def _list_memories_safely(self, user_id: str | None = None) -> list[Mapping[str, Any]]:
        list_memories = getattr(self._memory_manager, "list_memories", None)
        if list_memories is None:
            return []
        try:
            return list(await list_memories(limit=500, **owner_scope(user_id)))
        except Exception as exc:
            logger.warning("memory_list_failed", error=str(exc))
            return []

    async def _delete_memories_safely(self, ids: list[str], user_id: str | None = None) -> None:
        delete_memories = getattr(self._memory_manager, "delete_memories", None)
        if delete_memories is None:
            return
        try:
            await delete_memories(ids, **owner_scope(user_id))
        except Exception as exc:
            logger.warning("memory_delete_failed", error=str(exc))

    def _deduplicate_citations(self, citations: list[dict[str, Any]]) -> list[dict[str, Any]]:
        seen: set[str] = set()
        unique: list[dict[str, Any]] = []
        for citation in citations:
            url = str(citation.get("url") or "").strip().rstrip("/").lower()
            title = str(citation.get("title") or "").strip().lower()
            key = url or title
            if not key or key in seen:
                continue
            seen.add(key)
            unique.append(citation)
        return unique

    def _unique_source_count(self, citations: list[dict[str, Any]]) -> int:
        return len(self._deduplicate_citations(citations))

    def _is_current_datetime_query(self, query: str) -> bool:
        normalized = query.lower()
        date_phrases = (
            "today's day and date",
            "today's date",
            "tomorrow's date",
            "tomorrow date",
            "yesterday's date",
            "yesterday date",
            "day and date today",
            "current date",
            "current time",
            "what day is it",
            "what date is it",
            "what is today's date",
            "what is tomorrow's date",
            "what is yesterday's date",
        )
        if any(phrase in normalized for phrase in date_phrases):
            return True
        # "When is India's next match? Tell me the match date" asks about an
        # event, not the calendar: only short questions about the date itself.
        if re.search(
            r"\b(match|matches|game|fixture|series|tournament|release|launch|exam|result|election|"
            r"event|festival|birthday|movie|flight|train|meeting|deadline|next|upcoming|schedule)\b",
            normalized,
        ) or len(normalized.split()) > 10:
            return False
        has_calendar_word = re.search(r"\b(date|day|time)\b", normalized) is not None
        return has_calendar_word and re.search(
            r"\b(india|ist|current|now|today|tomorrow|yesterday)\b", normalized
        ) is not None

    def _build_current_datetime_response(self, query: str) -> str | None:
        if not self._is_current_datetime_query(query):
            return None

        normalized_query = query.lower()
        use_india_time = "india" in normalized_query or "ist" in normalized_query
        now = datetime.now(UTC)
        if use_india_time:
            now = now + timedelta(hours=5, minutes=30)

        offset_days = 0
        label = "Today"
        if "tomorrow" in normalized_query:
            offset_days = 1
            label = "Tomorrow"
        elif "yesterday" in normalized_query:
            offset_days = -1
            label = "Yesterday"

        target = now + timedelta(days=offset_days)
        date_label = target.strftime("%A, %d %B %Y")
        zone_label = " in India" if use_india_time else ""

        if "time" in normalized_query and offset_days == 0:
            suffix = "IST" if use_india_time else "UTC"
            prefix = "In India, it" if use_india_time else "It"
            return f"{prefix} is {target.strftime('%H:%M:%S')} {suffix} on {date_label}."

        return f"{label}{zone_label} is {date_label}."
