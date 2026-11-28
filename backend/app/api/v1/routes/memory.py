from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path, Query

from app.api.dependencies import get_container
from app.auth.dependencies import CurrentUserDep
from app.core.container import ApplicationContainer

router = APIRouter()


@router.get("/memory")
async def list_memories(
    container: Annotated[ApplicationContainer, Depends(get_container)],
    user: CurrentUserDep,
    limit: Annotated[int, Query(ge=1, le=500)] = 100,
) -> dict[str, object]:
    memories = await container.memory_manager().list_memories(limit=limit, user_id=user.id)
    return {"memories": memories, "count": len(memories)}


@router.delete("/memory/{memory_id}")
async def delete_memory(
    memory_id: Annotated[str, Path(min_length=1, max_length=128)],
    container: Annotated[ApplicationContainer, Depends(get_container)],
    user: CurrentUserDep,
) -> dict[str, object]:
    """Forget one of the user's memories (e.g. a fact Aether got wrong)."""
    deleted = await container.memory_manager().delete_memories([memory_id], user_id=user.id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Memory not found")
    return {"deleted": True, "id": memory_id}


@router.get("/memory/search")
async def search_memories(
    q: Annotated[str, Query(min_length=1, max_length=500)],
    container: Annotated[ApplicationContainer, Depends(get_container)],
    user: CurrentUserDep,
    limit: Annotated[int, Query(ge=1, le=100)] = 20,
) -> dict[str, object]:
    query = q.strip()
    if not query:
        raise HTTPException(status_code=422, detail="Memory search query must not be blank")
    results = await container.memory_manager().search_semantic(query, limit=limit, user_id=user.id)
    memories = [
        {
            "id": str(item.get("id") or ""),
            "content": str(item.get("content") or ""),
            "source": str((item.get("metadata") or {}).get("source", "conversation")),
            "conversation_id": (item.get("metadata") or {}).get("conversation_id"),
            "created_at": (item.get("metadata") or {}).get("created_at"),
            "distance": item.get("distance"),
        }
        for item in results
    ]
    return {"query": query, "memories": memories, "count": len(memories)}
