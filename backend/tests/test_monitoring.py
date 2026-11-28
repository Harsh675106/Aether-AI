import asyncio

import pytest
from fastapi.testclient import TestClient

from app.chat.service import ChatService
from app.core.container import ApplicationContainer
from app.core.settings import Settings
from app.main import create_app
from app.monitoring.service import MonitoringService, get_monitoring_service


@pytest.mark.asyncio
async def test_monitoring_service_emits_live_events() -> None:
    service = MonitoringService()
    subscriber = service.subscribe()

    await service.publish_event(
        event_type="activity",
        subsystem="backend",
        severity="info",
        category="workflow",
        title="Request received",
        description="A new request was received by the backend.",
    )

    event = await asyncio.wait_for(anext(subscriber), timeout=1)

    assert event["title"] == "Request received"
    assert event["subsystem"] == "backend"


def test_chat_service_uses_shared_monitoring_service() -> None:
    container = ApplicationContainer(settings=Settings(environment="testing"))
    shared_monitoring = container.monitoring_service()

    chat_service = container.chat_service()

    assert isinstance(chat_service, ChatService)
    assert chat_service.monitoring_service is shared_monitoring
    assert chat_service.orchestrator._monitoring_service is shared_monitoring


def test_monitoring_snapshot_contains_only_events() -> None:
    service = MonitoringService()

    snapshot = service.snapshot()

    assert "events" in snapshot
    assert "stats" not in snapshot


@pytest.mark.asyncio
async def test_monitoring_service_track_event_wrapper_emits_payload() -> None:
    service = MonitoringService()

    payload = await service.track_event(
        "chat_started",
        {"conversation_id": "frontend-chat"},
    )

    assert payload["event_type"] == "chat_started"
    assert payload["details"]["conversation_id"] == "frontend-chat"


def test_monitoring_websocket_emits_initial_event() -> None:
    app = create_app()

    with TestClient(app) as client:
        signup = client.post(
            "/api/v1/auth/signup",
            json={"name": "Monitor", "email": "monitor@example.com", "password": "watching123"},
        )
        assert signup.status_code == 201, signup.text
        token = signup.json()["token"]
        with client.websocket_connect(f"/api/v1/monitoring/ws?token={token}") as websocket:
            snapshot = websocket.receive_json()
            initial_event = websocket.receive_json()

            assert snapshot["type"] == "snapshot"
            assert initial_event["type"] == "event"
            assert initial_event["payload"]["title"] == "Monitoring stream connected"


def test_monitoring_websocket_requires_sign_in() -> None:
    from starlette.websockets import WebSocketDisconnect

    with TestClient(create_app()) as client:
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect("/api/v1/monitoring/ws?token=not-a-real-token") as websocket:
                websocket.receive_json()
