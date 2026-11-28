from __future__ import annotations

from typing import Annotated

from fastapi import Depends, HTTPException, Request, status

from app.api.dependencies import get_container
from app.auth.service import AuthService, CurrentUser
from app.core.container import ApplicationContainer


def bearer_token(request: Request) -> str | None:
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() == "bearer" and token.strip():
        return token.strip()
    return None


def get_auth_service(
    container: Annotated[ApplicationContainer, Depends(get_container)],
) -> AuthService:
    return container.auth_service()


async def get_current_user(
    request: Request,
    auth: Annotated[AuthService, Depends(get_auth_service)],
) -> CurrentUser:
    token = bearer_token(request)
    user = await auth.resolve(token) if token else None
    if user is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sign in to continue",
            headers={"WWW-Authenticate": "Bearer"},
        )
    request.state.user = user
    return user


CurrentUserDep = Annotated[CurrentUser, Depends(get_current_user)]
