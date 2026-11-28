"""Accounts and device sessions stored in the application database.

Sessions use opaque random bearer tokens (not JWTs): only a SHA-256 hash is
stored, so a leaked database cannot be replayed, and signing out revokes the
session immediately.
"""
from __future__ import annotations

import asyncio
import hashlib
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.auth.passwords import dummy_hash, hash_password, verify_password
from app.models.user import AuthSession, User

# Refresh "last used" at most this often to avoid a write on every request.
_TOUCH_INTERVAL = timedelta(minutes=5)


class EmailAlreadyRegistered(Exception):
    pass


class InvalidCredentials(Exception):
    pass


@dataclass(frozen=True)
class CurrentUser:
    id: str
    email: str
    name: str
    created_at: datetime
    session_id: str
    session_started_at: datetime


@dataclass(frozen=True)
class IssuedSession:
    token: str
    expires_at: datetime
    user: CurrentUser


def _aware(value: datetime) -> datetime:
    """SQLite returns naive datetimes; treat them as UTC."""
    return value if value.tzinfo else value.replace(tzinfo=UTC)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class AuthService:
    def __init__(self, session_factory: async_sessionmaker[AsyncSession], *, session_days: int = 30) -> None:
        self._session_factory = session_factory
        self._session_ttl = timedelta(days=max(1, session_days))

    async def signup(self, *, name: str, email: str, password: str, user_agent: str | None = None) -> IssuedSession:
        password_hash = await asyncio.to_thread(hash_password, password)
        async with self._session_factory() as db:
            try:
                async with db.begin():
                    existing = await db.scalar(select(User.id).where(User.email == email))
                    if existing:
                        raise EmailAlreadyRegistered(email)
                    user = User(email=email, name=name, password_hash=password_hash)
                    db.add(user)
                    await db.flush()
                    return await self._issue(db, user, user_agent)
            except IntegrityError as exc:  # concurrent sign-up with the same email
                raise EmailAlreadyRegistered(email) from exc

    async def login(self, *, email: str, password: str, user_agent: str | None = None) -> IssuedSession:
        async with self._session_factory() as db:
            async with db.begin():
                user = await db.scalar(select(User).where(User.email == email))
                stored_hash = user.password_hash if user else dummy_hash()
                valid = await asyncio.to_thread(verify_password, password, stored_hash)
                if user is None or not valid:
                    raise InvalidCredentials()
                return await self._issue(db, user, user_agent)

    async def logout(self, token: str) -> None:
        async with self._session_factory() as db:
            async with db.begin():
                await db.execute(delete(AuthSession).where(AuthSession.token_hash == hash_token(token)))

    async def resolve(self, token: str) -> CurrentUser | None:
        """Return the signed-in user for a bearer token, or None if invalid/expired."""
        if not token or len(token) > 512:
            return None
        now = datetime.now(UTC)
        async with self._session_factory() as db:
            async with db.begin():
                row = (
                    await db.execute(
                        select(AuthSession, User)
                        .join(User, User.id == AuthSession.user_id)
                        .where(AuthSession.token_hash == hash_token(token))
                    )
                ).first()
                if row is None:
                    return None
                session, user = row
                if _aware(session.expires_at) <= now:
                    await db.delete(session)
                    return None
                if now - _aware(session.last_used_at) > _TOUCH_INTERVAL:
                    session.last_used_at = now
                return CurrentUser(
                    id=user.id,
                    email=user.email,
                    name=user.name,
                    created_at=_aware(user.created_at),
                    session_id=session.id,
                    session_started_at=_aware(session.created_at),
                )

    async def _issue(self, db: AsyncSession, user: User, user_agent: str | None) -> IssuedSession:
        now = datetime.now(UTC)
        token = secrets.token_urlsafe(32)
        session = AuthSession(
            user_id=user.id,
            token_hash=hash_token(token),
            created_at=now,
            last_used_at=now,
            expires_at=now + self._session_ttl,
            user_agent=(user_agent or "")[:255] or None,
        )
        db.add(session)
        user.last_login_at = now
        # Housekeeping: drop this user's expired sessions.
        await db.execute(
            delete(AuthSession).where(AuthSession.user_id == user.id, AuthSession.expires_at <= now)
        )
        await db.flush()
        return IssuedSession(
            token=token,
            expires_at=session.expires_at,
            user=CurrentUser(
                id=user.id,
                email=user.email,
                name=user.name,
                created_at=_aware(user.created_at or now),
                session_id=session.id,
                session_started_at=now,
            ),
        )
