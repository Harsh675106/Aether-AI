"""Session history (short-term) and user-fact memory (long-term) behaviour."""
from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest

from app.chat.intent import IntentCategory
from app.chat.memory_manager import RelevantMemoryManager
from app.chat.orchestrator import ConversationOrchestrator, wait_for_background_tasks
from app.core.interfaces import MemoryManager
from app.core.settings import Settings
from app.memory.facts import fact_key, normalize_fact, parse_extracted_facts, should_extract
from app.memory.history_store import ConversationHistoryStore


class StoreMemory(MemoryManager):
    """In-memory MemoryManager with list/delete, newest first."""

    def __init__(self, memories: list[dict[str, Any]] | None = None) -> None:
        self.memories: list[dict[str, Any]] = list(memories or [])
        self._next = 0

    async def record_event(self, event: Any) -> None:
        self._next += 1
        self.memories.insert(0, {"id": f"m{self._next}", **dict(event)})

    async def search_semantic(self, query: str, *, limit: int = 3) -> list[dict[str, Any]]:
        exact = [m for m in self.memories if m["content"].lower() == query.lower()]
        return [{**m, "distance": 0.0} for m in exact][:limit]

    async def list_memories(self, *, limit: int = 100) -> list[dict[str, Any]]:
        return self.memories[:limit]

    async def delete_memories(self, ids: Any) -> int:
        before = len(self.memories)
        self.memories = [m for m in self.memories if m["id"] not in set(ids)]
        return before - len(self.memories)


class FactProvider:
    def __init__(self, facts: str, delay: float = 0.0) -> None:
        self.facts = facts
        self.delay = delay
        self.prompts: list[str] = []

    async def complete(self, prompt: str, *, metadata: object | None = None) -> str:
        self.prompts.append(prompt)
        if self.delay:
            await asyncio.sleep(self.delay)
        return self.facts

    async def stream_complete(self, prompt: str, *, metadata: object | None = None):
        self.prompts.append(prompt)
        yield "Nice to meet you!"


def make_orchestrator(provider: Any, memory: Any, history: ConversationHistoryStore | None = None) -> ConversationOrchestrator:
    return ConversationOrchestrator(
        llm_provider=provider,
        settings=Settings(),
        memory_manager=memory,
        history_store=history,
    )


# ---------------------------------------------------------------- fact rules

def test_only_self_disclosure_triggers_extraction() -> None:
    assert should_extract("my name is Harsh")
    assert should_extract("I study computer science at GNDEC")
    assert should_extract("Do you remember that I like tea?")
    assert should_extract("Can you play a song, I love punjabi music")
    assert not should_extract("what is my name?")
    assert not should_extract("play punjabi song")
    assert not should_extract("open youtube")
    assert not should_extract("explain OOP")


def test_facts_are_validated_and_keyed() -> None:
    assert normalize_fact("The user's name is Aether.") is None  # the assistant's name
    assert normalize_fact("User... is the owner of the assistant") is None
    assert normalize_fact("NONE") is None
    assert normalize_fact("- User lives in Ludhiana.") == "The user lives in Ludhiana"
    assert fact_key("The user is Harsh Kumar") == "name"
    assert fact_key("The user is 21 years old") == "age"
    assert fact_key("The user lives in Ludhiana") == "location"
    assert fact_key("The user likes Python") is None
    assert parse_extracted_facts("1. The user likes Python.\nUser likes Python\nNONE") == ["The user likes Python"]


# ---------------------------------------------------------------- long-term memory

@pytest.mark.asyncio
async def test_new_single_valued_fact_replaces_the_old_one(tmp_path: Path) -> None:
    memory = StoreMemory([{"id": "old", "content": "The user's name is Harshit", "conversation_id": "s0"}])
    history = ConversationHistoryStore(str(tmp_path / "history.sqlite3"))
    orchestrator = make_orchestrator(FactProvider("The user's name is Harsh."), memory, history)

    await orchestrator._persist_conversation("s1", "Actually my name is Harsh", "Got it, Harsh.")

    contents = [m["content"] for m in memory.memories]
    assert contents == ["The user's name is Harsh"]
    assert memory.memories[0]["fact_key"] == "name"
    assert memory.memories[0]["conversation_id"] == "s1"


@pytest.mark.asyncio
async def test_requests_and_questions_are_not_stored_as_memories(tmp_path: Path) -> None:
    provider = FactProvider("The user wants to listen to a Punjabi song.")
    memory = StoreMemory()
    history = ConversationHistoryStore(str(tmp_path / "history.sqlite3"))
    orchestrator = make_orchestrator(provider, memory, history)

    await orchestrator._persist_conversation("s1", "play a punjabi song", "Playing it.")
    await orchestrator._persist_conversation(
        "s1", "what is my name?", "I don't know yet.", intent_category=IntentCategory.PERSONAL_MEMORY
    )

    assert provider.prompts == []  # the model was never asked
    assert memory.memories == []


@pytest.mark.asyncio
async def test_live_chat_finishes_before_memory_extraction(tmp_path: Path) -> None:
    history = ConversationHistoryStore(str(tmp_path / "history.sqlite3"))
    memory = StoreMemory()
    orchestrator = make_orchestrator(FactProvider("The user studies computer science.", delay=0.2), memory, history)

    chunks = [
        chunk
        async for chunk in orchestrator.stream_response(
            [{"role": "user", "content": "I study computer science"}], conversation_id="s1"
        )
    ]

    assert "".join(chunks)
    assert memory.memories == []  # still running in the background
    await wait_for_background_tasks()
    assert [m["content"] for m in memory.memories] == ["The user studies computer science"]


# ---------------------------------------------------------------- session history

@pytest.mark.asyncio
async def test_each_session_has_its_own_history(tmp_path: Path) -> None:
    history = ConversationHistoryStore(str(tmp_path / "history.sqlite3"))
    await history.append_message("session-a", "user", "Let's talk about cricket")
    await history.append_message("session-a", "assistant", "Sure, cricket it is.")
    orchestrator = make_orchestrator(FactProvider("NONE"), StoreMemory(), history)

    session_a = await orchestrator._load_history([{"role": "user", "content": "next"}], "session-a")
    session_b = await orchestrator._load_history([{"role": "user", "content": "next"}], "session-b")

    assert [m.content for m in session_a] == ["Let's talk about cricket", "Sure, cricket it is."]
    assert session_b == []


@pytest.mark.asyncio
async def test_stored_history_is_not_duplicated_by_inline_messages(tmp_path: Path) -> None:
    history = ConversationHistoryStore(str(tmp_path / "history.sqlite3"))
    await history.append_message("s1", "user", "first")
    await history.append_message("s1", "assistant", "reply")
    orchestrator = make_orchestrator(FactProvider("NONE"), StoreMemory(), history)

    loaded = await orchestrator._load_history(
        [
            {"role": "user", "content": "first"},
            {"role": "assistant", "content": "reply"},
            {"role": "user", "content": "second"},
        ],
        "s1",
    )

    assert [m.content for m in loaded] == ["first", "reply"]


@pytest.mark.asyncio
async def test_history_keeps_only_recent_turns_and_skips_empty_replies(tmp_path: Path) -> None:
    history = ConversationHistoryStore(str(tmp_path / "history.sqlite3"))
    orchestrator = ConversationOrchestrator(
        llm_provider=FactProvider("NONE"),
        settings=Settings(),
        memory_manager=StoreMemory(),
        history_store=history,
        max_history_messages=4,
    )
    for index in range(5):
        await orchestrator._persist_conversation("s1", f"question {index}", f"answer {index}")
    await orchestrator._persist_conversation("s1", "aborted question", "")

    loaded = await orchestrator._load_history([{"role": "user", "content": "now"}], "s1")
    stored = await history.get_conversation("s1")

    assert [m.content for m in loaded] == ["answer 3", "question 4", "answer 4", "aborted question"]
    assert stored is not None
    assert (stored[-1]["role"], stored[-1]["content"]) == ("user", "aborted question")
    assert len(stored) == 11  # 5 full turns + the unanswered question, no empty reply


# ---------------------------------------------------------------- recall

@pytest.mark.asyncio
async def test_profile_facts_personalise_every_answer() -> None:
    memory = StoreMemory(
        [
            {"id": "3", "content": "The user likes Python"},
            {"id": "2", "content": "The user's name is Harsh", "fact_key": "name"},
            {"id": "1", "content": "The user's name is Harshit"},  # older, same key
            {"id": "0", "content": "The user watched a movie yesterday"},
        ]
    )
    result = await RelevantMemoryManager(memory).retrieve(
        "suggest a weekend project", enabled=False, include_profile=True
    )

    assert result.used
    assert "The user's name is Harsh" in result.context
    assert "Harshit" not in result.context
    assert "The user likes Python" in result.context
    assert "movie" not in result.context


@pytest.mark.asyncio
async def test_no_memory_context_without_profile_or_recall() -> None:
    memory = StoreMemory([{"id": "1", "content": "The user's name is Harsh", "fact_key": "name"}])
    result = await RelevantMemoryManager(memory).retrieve("hello", enabled=False)
    assert not result.used
    assert result.context == ""


def test_introductions_and_goals_trigger_memory() -> None:
    for message in ("I am Harsh Who are you", "i am harsh", "myself Harsh", "I want to learn DSA"):
        assert should_extract(message), message
    for message in ("what is my name?", "Am I a student?", "open youtube"):
        assert not should_extract(message), message


def test_event_questions_are_not_answered_with_todays_date() -> None:
    orchestrator = make_orchestrator(FactProvider("NONE"), StoreMemory())
    assert not orchestrator._is_current_datetime_query(
        "Tell me upcoming match of Indian cricket team with another team. Tell me the another team and the match date."
    )
    assert orchestrator._is_current_datetime_query("what is the date today")
