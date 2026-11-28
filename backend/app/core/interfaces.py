from abc import ABC, abstractmethod
from collections.abc import Mapping, Sequence
from typing import Any, Protocol


class HealthCheck(Protocol):
    async def check(self) -> Mapping[str, str]:
        """Return component health information."""


class LLMProvider(ABC):
    @abstractmethod
    async def complete(self, prompt: str, *, metadata: Mapping[str, Any] | None = None) -> str:
        """Generate a completion for a prompt."""

    @abstractmethod
    async def stream_complete(
        self, prompt: str, *, metadata: Mapping[str, Any] | None = None
    ) -> Any:
        """Yield streamed text chunks for a prompt."""


class Planner(ABC):
    @abstractmethod
    async def create_plan(self, objective: str) -> Sequence[str]:
        """Create an ordered plan for an objective."""


class MemoryManager(ABC):
    @abstractmethod
    async def record_event(self, event: Mapping[str, Any]) -> None:
        """Store a memory (``content``, ``user_id``, ``conversation_id``, ...)."""

    @abstractmethod
    async def search_semantic(
        self, query: str, *, limit: int = 3, user_id: str | None = None
    ) -> Sequence[Mapping[str, Any]]:
        """Return semantically similar memories for a query (only ``user_id``'s when given)."""

    async def list_memories(
        self, *, limit: int = 100, user_id: str | None = None
    ) -> Sequence[Mapping[str, Any]]:
        """Return stored memories, newest first (``id``, ``content``, ``fact_key``...)."""
        _ = limit, user_id
        return []

    async def delete_memories(self, ids: Sequence[str], *, user_id: str | None = None) -> int:
        """Delete memories by id (only ``user_id``'s when given); return how many existed."""
        _ = ids, user_id
        return 0


class ToolManager(ABC):
    @abstractmethod
    async def list_tools(self) -> Sequence[str]:
        """List authorized tools."""


class WorkflowEngine(ABC):
    @abstractmethod
    async def describe(self) -> str:
        """Describe workflow engine state."""

