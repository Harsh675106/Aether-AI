from __future__ import annotations

import time
from collections import defaultdict
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.auth.dependencies import CurrentUserDep, bearer_token, get_auth_service
from app.auth.schemas import AuthResponse, LoginRequest, SignupRequest, UserOut
from app.auth.service import AuthService, CurrentUser, EmailAlreadyRegistered, InvalidCredentials, IssuedSession

router = APIRouter(prefix="/auth")
AuthDep = Annotated[AuthService, Depends(get_auth_service)]

# Brute-force protection: too many failed sign-ins for one email (or from one
# client) within the window are refused for a while.
MAX_FAILED_LOGINS = 10
FAILED_LOGIN_WINDOW = 15 * 60  # seconds
_failed_logins: dict[str, list[float]] = defaultdict(list)


def _recent_failures(key: str, now: float) -> list[float]:
    attempts = [stamp for stamp in _failed_logins.get(key, []) if now - stamp < FAILED_LOGIN_WINDOW]
    if attempts:
        _failed_logins[key] = attempts
    else:
        _failed_logins.pop(key, None)
    return attempts


def _login_keys(email: str, request: Request) -> list[str]:
    client = request.client.host if request.client else "unknown"
    return [f"email:{email}", f"client:{client}"]


def _user_out(user: CurrentUser) -> UserOut:
    return UserOut(id=user.id, email=user.email, name=user.name, created_at=user.created_at)


def _response(issued: IssuedSession) -> AuthResponse:
    return AuthResponse(token=issued.token, expires_at=issued.expires_at, user=_user_out(issued.user))


@router.post("/signup", response_model=AuthResponse, status_code=status.HTTP_201_CREATED)
async def signup(body: SignupRequest, request: Request, auth: AuthDep) -> AuthResponse:
    try:
        issued = await auth.signup(
            name=body.name,
            email=body.email,
            password=body.password,
            user_agent=request.headers.get("user-agent"),
        )
    except EmailAlreadyRegistered as exc:
        raise HTTPException(status.HTTP_409_CONFLICT, "An account with this email already exists") from exc
    return _response(issued)


@router.post("/login", response_model=AuthResponse)
async def login(body: LoginRequest, request: Request, auth: AuthDep) -> AuthResponse:
    now = time.monotonic()
    keys = _login_keys(body.email, request)
    if any(len(_recent_failures(key, now)) >= MAX_FAILED_LOGINS for key in keys):
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            "Too many failed sign-in attempts. Try again in a few minutes.",
        )
    try:
        issued = await auth.login(
            email=body.email, password=body.password, user_agent=request.headers.get("user-agent")
        )
    except InvalidCredentials as exc:
        for key in keys:
            _failed_logins[key].append(now)
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Incorrect email or password") from exc
    for key in keys:
        _failed_logins.pop(key, None)
    return _response(issued)


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
async def logout(request: Request, auth: AuthDep) -> None:
    token = bearer_token(request)
    if token:
        await auth.logout(token)


@router.get("/me", response_model=UserOut)
async def me(user: CurrentUserDep) -> UserOut:
    return _user_out(user)
