from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from app.core.interfaces import MemoryManager
from app.core.logging import get_logger
from app.memory.facts import fact_key

logger = get_logger(__name__)

# Core facts (name, age, city...) are small and always useful for a personal
# reply, so they accompany every model-generated answer.
MAX_PROFILE_FACTS = 6
MAX_PREFERENCE_FACTS = 3
MAX_MEMORY_LINES = 8


def owner_scope(user_id: str | None) -> dict[str, str]:
    """``user_id`` keyword for memory calls — omitted when there is no user, so
    memory backends without per-user support keep working."""
    return {"user_id": user_id} if user_id is not None else {}


@dataclass(frozen=True)
class MemoryRetrievalResult:
    context: str
    used: bool
    skipped_reason: str | None
    result_count: int = 0


class RelevantMemoryManager:
    """Build the long-term memory context for a reply.

    * Profile facts — the newest fact per single-valued key (name, age,
      location...) plus a few recent preferences — are included whenever
      ``include_profile`` is set, so Aether can personalise any answer.
    * Semantic search over all memories runs when the router asks for memory
      (e.g. "what did I tell you about my project?").
    """

    def __init__(self, memory_manager: MemoryManager) -> None:
        self._memory_manager = memory_manager

    async def retrieve(
        self,
        query: str,
        *,
        enabled: bool,
        limit: int = 3,
        include_profile: bool = False,
        user_id: str | None = None,
    ) -> MemoryRetrievalResult:
        lines: list[str] = []
        seen: set[str] = set()

        def add(content: object) -> None:
            text = str(content or "").strip()
            if text and text.lower() not in seen and len(lines) < MAX_MEMORY_LINES:
                seen.add(text.lower())
                lines.append(text)

        scope = owner_scope(user_id)
        if enabled:
            memories = await self._memory_manager.search_semantic(query, limit=limit, **scope)
            for item in self._filter_relevant(query, memories):
                add(item.get("content"))

        if include_profile:
            for fact in await self._profile_facts(user_id):
                add(fact)

        if not lines:
            reason = "no relevant memory found" if enabled or include_profile else "intent did not require memory"
            return MemoryRetrievalResult(context="", used=False, skipped_reason=reason)
        return MemoryRetrievalResult(
            context="\n".join(f"- {line}" for line in lines),
            used=True,
            skipped_reason=None,
            result_count=len(lines),
        )

    async def _profile_facts(self, user_id: str | None = None) -> list[str]:
        list_memories = getattr(self._memory_manager, "list_memories", None)
        if list_memories is None:
            return []
        try:
            memories = await list_memories(limit=200, **owner_scope(user_id))
        except Exception as exc:  # memory must never break a reply
            logger.warning("profile_memory_unavailable", error=str(exc))
            return []

        keyed: dict[str, str] = {}
        preferences: list[str] = []
        for memory in memories:  # newest first
            content = str(memory.get("content") or "").strip()
            if not content:
                continue
            key = memory.get("fact_key") or fact_key(content)
            if key:
                if key not in keyed and len(keyed) < MAX_PROFILE_FACTS:
                    keyed[key] = content
            elif len(preferences) < MAX_PREFERENCE_FACTS and self._is_preference(content):
                preferences.append(content)
        return [*keyed.values(), *preferences]

    @staticmethod
    def _is_preference(content: str) -> bool:
        lowered = content.lower()
        return any(
            marker in lowered
            for marker in ("prefer", "likes", "loves", "enjoys", "dislikes", "hates", "favorite", "favourite", "wants answers")
        )

    def _filter_relevant(self, query: str, memories: Sequence[Mapping[str, Any]]) -> list[Mapping[str, Any]]:
        if not memories:
            return []

        query_tokens = self._tokens(query)
        if not query_tokens:
            return []

        relevant: list[Mapping[str, Any]] = []
        for memory in memories:
            content = str(memory.get("content", ""))
            score = memory.get("score") or memory.get("distance")
            if isinstance(score, (int, float)):
                if "distance" in memory and float(score) > 1.2:
                    continue
                if "score" in memory and float(score) < 0.2:
                    continue

            memory_tokens = self._tokens(content)
            if query_tokens & memory_tokens or self._is_personal_recall(query):
                relevant.append(memory)

        return relevant[:3]

    def _is_personal_recall(self, query: str) -> bool:
        import re
        lowered = query.lower()
        words = set(re.findall(r"[a-z0-9]+", lowered))
        personal_words = {
            "i", "me", "my", "myself", "name", "remember", "recall", "study", 
            "studying", "student", "work", "working", "doing", "live", 
            "living", "hobbies", "hobby", "preference", "preferences", "interest", 
            "interests", "am"
        }
        if words & personal_words:
            return True
        return any(term in lowered for term in ("what did i tell", "previous", "earlier", "continue", "language"))

    def _tokens(self, text: str) -> set[str]:
        import re

        stopwords = {
            "what",
            "is",
            "are",
            "the",
            "a",
            "an",
            "my",
            "me",
            "you",
            "your",
            "did",
            "do",
            "to",
            "of",
            "in",
            "and",
            "or",
        }
        return {token for token in re.findall(r"[a-z0-9]+", text.lower()) if token not in stopwords}

