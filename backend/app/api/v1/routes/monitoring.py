from fastapi import APIRouter, WebSocket, WebSocketDisconnect, status

from app.monitoring.service import get_monitoring_service

router = APIRouter()


@router.websocket("/monitoring/ws")
async def monitoring_ws(websocket: WebSocket) -> None:
    container = getattr(getattr(websocket.app, "state", None), "container", None)

    # Browsers cannot set headers on a WebSocket, so the session token comes
    # as a query parameter.
    token = websocket.query_params.get("token", "")
    user = await container.auth_service().resolve(token) if container is not None and token else None
    if user is None:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason="Sign in to continue")
        return

    await websocket.accept()
    service = container.monitoring_service() if container is not None else get_monitoring_service()

    # Only show activity from this sign-in onward, so one account never sees
    # what the previous account on this device was doing.
    since_ms = user.session_started_at.timestamp() * 1000
    snapshot = service.snapshot()
    snapshot["events"] = [
        event for event in snapshot.get("events", []) if float(event.get("timestamp") or 0) >= since_ms
    ]
    await websocket.send_json({"type": "snapshot", "payload": snapshot})

    connected_event = await service.publish_event(
        event_type="connection",
        subsystem="backend",
        severity="info",
        category="monitoring",
        title="Monitoring stream connected",
        description="The live monitoring stream is now active.",
    )
    await websocket.send_json({"type": "event", "payload": connected_event})

    try:
        async for payload in service.subscribe():
            await websocket.send_json({"type": "event", "payload": payload})
    except WebSocketDisconnect:
        return
