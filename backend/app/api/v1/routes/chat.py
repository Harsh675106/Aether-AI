from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Request
from fastapi.responses import StreamingResponse

from app.api.dependencies import get_container
from app.auth.dependencies import CurrentUserDep
from app.chat.schemas import ChatCompletionRequest
from app.core.container import ApplicationContainer

router = APIRouter()


@router.post("/chat/completions")
async def chat_completions(
    request: ChatCompletionRequest,
    user: CurrentUserDep,
    container: ApplicationContainer = Depends(get_container),
) -> StreamingResponse:
    chat_service = container.chat_service()

    async def event_stream() -> object:
        async for chunk in chat_service.stream_completion(request, user_id=user.id):
            yield f"data: {chunk.model_dump_json()}\n\n"

    return StreamingResponse(event_stream(), media_type="text/event-stream")


@router.get("/chat/conversations/{conversation_id}/messages")
async def conversation_messages(
    conversation_id: Annotated[str, Path(min_length=1, max_length=64)],
    container: Annotated[ApplicationContainer, Depends(get_container)],
    user: CurrentUserDep,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> dict[str, object]:
    """Recent messages of one of the user's chat sessions (restored after a reload)."""
    messages = (
        await container.history_store().get_conversation(conversation_id, limit=limit, user_id=user.id)
        or []
    )
    return {"conversation_id": conversation_id, "messages": messages, "count": len(messages)}
