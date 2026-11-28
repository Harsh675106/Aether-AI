from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.models.conversation import Conversation, Message


class ConversationAccessError(PermissionError):
    """The conversation belongs to a different user."""


class ConversationHistoryStore:
    """Chat history (short-term memory) in SQLite or PostgreSQL.

    Each conversation is one chat session and is owned by the user who started
    it. Passing ``user_id`` scopes every read and write to that owner: another
    user's conversation reads as empty and cannot be appended to.
    """

    def __init__(self, session_factory_or_db_path: async_sessionmaker[AsyncSession] | str) -> None:
        if isinstance(session_factory_or_db_path, str):
            db_path = session_factory_or_db_path
            if not (db_path.startswith("sqlite") or db_path.startswith("postgresql")):
                db_path = f"sqlite+aiosqlite:///{db_path}"
            self._engine = create_async_engine(db_path)
            self.session_factory = async_sessionmaker(self._engine, expire_on_commit=False)
            self._needs_init = True
        else:
            self.session_factory = session_factory_or_db_path
            self._engine = None
            self._needs_init = False

    async def _ensure_initialized(self) -> None:
        if self._needs_init and self._engine is not None:
            from app.database.base import Base
            from app.models import audit_event, user  # noqa: F401  (register tables)

            async with self._engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            self._needs_init = False

    async def create_conversation(self, title: str, *, user_id: str | None = None) -> str:
        await self._ensure_initialized()
        conversation_id = str(uuid.uuid4())
        async with self.session_factory() as session:
            async with session.begin():
                session.add(Conversation(id=conversation_id, title=title, user_id=user_id))
        return conversation_id

    async def ensure_conversation(
        self, conversation_id: str, *, title: str = "conversation", user_id: str | None = None
    ) -> None:
        """Create the conversation for ``user_id`` if new; refuse someone else's."""
        await self._ensure_initialized()
        async with self.session_factory() as session:
            async with session.begin():
                conversation = await session.get(Conversation, conversation_id)
                if conversation is None:
                    session.add(Conversation(id=conversation_id, title=title, user_id=user_id))
                elif user_id is not None and conversation.user_id != user_id:
                    raise ConversationAccessError(conversation_id)

    async def append_message(
        self, conversation_id: str, role: str, content: str, *, user_id: str | None = None
    ) -> None:
        await self._ensure_initialized()
        await self.ensure_conversation(conversation_id, user_id=user_id)
        async with self.session_factory() as session:
            async with session.begin():
                session.add(Message(conversation_id=conversation_id, role=role, content=content))

    async def get_conversation(
        self, conversation_id: str, *, limit: int | None = None, user_id: str | None = None
    ) -> list[dict[str, Any]] | None:
        """Return the conversation's messages in order; with ``limit``, only the newest N."""
        await self._ensure_initialized()
        async with self.session_factory() as session:
            query = select(Message).where(Message.conversation_id == conversation_id)
            if user_id is not None:
                query = query.join(Conversation, Conversation.id == Message.conversation_id).where(
                    Conversation.user_id == user_id
                )
            if limit is not None:
                # Newest N rows, then back to chronological order.
                query = query.order_by(Message.id.desc()).limit(max(1, limit))
            else:
                query = query.order_by(Message.id.asc())
            result = await session.execute(query)
            messages = list(result.scalars().all())
            if not messages:
                return None
            if limit is not None:
                messages.reverse()
            return [
                {
                    "role": msg.role,
                    "content": msg.content,
                    "created_at": msg.created_at.isoformat() if msg.created_at else None,
                }
                for msg in messages
            ]
