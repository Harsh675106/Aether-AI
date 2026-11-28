from collections.abc import Mapping, Sequence
from typing import Any

from app.core.interfaces import MemoryManager


class PlaceholderMemoryManager(MemoryManager):
    async def record_event(self, event: Mapping[str, Any]) -> None:
        _ = event

    async def search_semantic(
        self, query: str, *, limit: int = 3, user_id: str | None = None
    ) -> Sequence[Mapping[str, Any]]:
        _ = query, limit, user_id
        return []

