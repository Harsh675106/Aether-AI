from __future__ import annotations

import asyncio
import re
from collections import OrderedDict
from datetime import datetime
from typing import Any, ClassVar

from app.core.logging import get_logger

logger = get_logger(__name__)

ROUTER_PROMPT = """You route questions for an assistant whose offline knowledge may be outdated (training data ends around 2023-2024). Today is {today}.
Reply SEARCH if a correct answer needs current, recent, live, local or fast-changing information: news, events, people's current roles or status, prices, product releases, sports results, anything after 2023, or facts about lesser-known people, companies or products.
Reply LOCAL if it is timeless knowledge, history, definitions, reasoning, coding, math, writing or chit-chat.
Question: {question}
Answer with one word, SEARCH or LOCAL:"""


class SearchRouter:
    """Asks the local model for a quick SEARCH/LOCAL verdict on ambiguous questions.

    Only used when deterministic rules are unsure. Results are cached (LRU) per
    normalized query and the router fails open to LOCAL on any error or timeout,
    so a slow or missing model never blocks the answer.
    """

    MAX_CACHE_ENTRIES = 512
    _cache: ClassVar[OrderedDict[str, bool]] = OrderedDict()

    def __init__(
        self,
        llm_provider: Any,
        *,
        enabled: bool = True,
        timeout: float = 4.0,
    ) -> None:
        self._llm_provider = llm_provider
        self._enabled = enabled
        self._timeout = timeout

    @property
    def available(self) -> bool:
        return self._enabled and callable(getattr(self._llm_provider, "quick_classify", None))

    async def should_search(self, query: str) -> bool | None:
        """Return True (search), False (local) or None (no verdict; caller keeps default)."""
        if not self.available:
            return None
        key = self._normalize(query)
        if not key:
            return None
        cached = self._cache.get(key)
        if cached is not None:
            self._cache.move_to_end(key)
            return cached

        prompt = ROUTER_PROMPT.format(
            today=datetime.now().strftime("%d %B %Y"),
            question=query.strip()[:500],
        )
        try:
            raw = await asyncio.wait_for(
                self._llm_provider.quick_classify(prompt, timeout=self._timeout, num_predict=4),
                timeout=self._timeout + 0.5,
            )
        except Exception as exc:  # timeout, connection refused, bad response...
            logger.info("search_router_unavailable", error=str(exc))
            return None

        verdict = self._parse(str(raw))
        if verdict is None:
            return None
        self._cache[key] = verdict
        self._cache.move_to_end(key)
        while len(self._cache) > self.MAX_CACHE_ENTRIES:
            self._cache.popitem(last=False)
        logger.info("search_router_verdict", query=query[:120], search=verdict)
        return verdict

    @staticmethod
    def _parse(raw: str) -> bool | None:
        text = raw.strip().upper()
        if "SEARCH" in text:
            return True
        if "LOCAL" in text:
            return False
        return None

    @staticmethod
    def _normalize(query: str) -> str:
        return re.sub(r"\s+", " ", query.lower()).strip(" ?!.")
