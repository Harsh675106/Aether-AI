"""Accounts, sessions and per-user data isolation through the real API."""
from __future__ import annotations

import asyncio
import uuid

import pytest
from fastapi.testclient import TestClient

from app.api.v1.routes import auth as auth_routes
from app.main import create_app


@pytest.fixture()
def client():
    auth_routes._failed_logins.clear()
    with TestClient(create_app()) as test_client:
        yield test_client


def signup(client: TestClient, name: str = "Harsh", password: str = "secret123") -> dict:
    email = f"{name.lower()}-{uuid.uuid4().hex[:8]}@example.com"
    response = client.post("/api/v1/auth/signup", json={"name": name, "email": email, "password": password})
    assert response.status_code == 201, response.text
    return {**response.json(), "email": email, "password": password}


def auth(account: dict) -> dict[str, str]:
    return {"authorization": f"Bearer {account['token']}"}


# ---------------------------------------------------------------- accounts

def test_signup_login_me_and_logout(client: TestClient) -> None:
    account = signup(client, "Priya")
    assert account["user"]["name"] == "Priya"
    assert account["token"]

    me = client.get("/api/v1/auth/me", headers=auth(account))
    assert me.status_code == 200
    assert me.json()["email"] == account["email"]

    login = client.post("/api/v1/auth/login", json={"email": account["email"].upper(), "password": "secret123"})
    assert login.status_code == 200
    second_token = login.json()["token"]
    assert second_token != account["token"]

    assert client.post("/api/v1/auth/logout", headers=auth(account)).status_code == 204
    assert client.get("/api/v1/auth/me", headers=auth(account)).status_code == 401
    # Signing out one device leaves the other session valid.
    assert client.get("/api/v1/auth/me", headers={"authorization": f"Bearer {second_token}"}).status_code == 200


def test_signup_validation_and_duplicates(client: TestClient) -> None:
    account = signup(client, "Sam")
    duplicate = client.post(
        "/api/v1/auth/signup", json={"name": "Sam", "email": account["email"], "password": "secret123"}
    )
    assert duplicate.status_code == 409

    weak = client.post("/api/v1/auth/signup", json={"name": "A", "email": "a@example.com", "password": "short"})
    assert weak.status_code == 422
    letters_only = client.post(
        "/api/v1/auth/signup", json={"name": "A", "email": "b@example.com", "password": "onlyletters"}
    )
    assert letters_only.status_code == 422
    bad_email = client.post("/api/v1/auth/signup", json={"name": "A", "email": "nope", "password": "secret123"})
    assert bad_email.status_code == 422


def test_wrong_password_and_lockout(client: TestClient) -> None:
    account = signup(client, "Lock")
    for _ in range(auth_routes.MAX_FAILED_LOGINS):
        wrong = client.post("/api/v1/auth/login", json={"email": account["email"], "password": "wrong-pass1"})
        assert wrong.status_code == 401
    locked = client.post("/api/v1/auth/login", json={"email": account["email"], "password": "secret123"})
    assert locked.status_code == 429


def test_protected_routes_require_sign_in(client: TestClient) -> None:
    assert client.get("/api/v1/health").status_code == 200
    assert client.get("/api/v1/memory").status_code == 401
    assert client.get("/api/v1/videos/saved").status_code == 401
    assert client.get("/api/v1/screenshots").status_code == 401
    assert client.get("/api/v1/memory", headers={"authorization": "Bearer forged"}).status_code == 401


# ---------------------------------------------------------------- per-user data

def test_memories_are_private_to_each_user(client: TestClient) -> None:
    alice, bob = signup(client, "Alice"), signup(client, "Bob")
    memory = client.app.state.container.memory_manager()

    async def remember() -> None:
        await memory.record_event({"content": "The user's name is Alice", "user_id": alice["user"]["id"]})
        await memory.record_event({"content": "The user's name is Bob", "user_id": bob["user"]["id"]})

    asyncio.run(remember())

    alice_memories = client.get("/api/v1/memory", headers=auth(alice)).json()["memories"]
    bob_memories = client.get("/api/v1/memory", headers=auth(bob)).json()["memories"]
    assert [m["content"] for m in alice_memories] == ["The user's name is Alice"]
    assert [m["content"] for m in bob_memories] == ["The user's name is Bob"]

    search = client.get("/api/v1/memory/search", params={"q": "name"}, headers=auth(bob)).json()
    assert [m["content"] for m in search["memories"]] == ["The user's name is Bob"]

    # Bob cannot delete Alice's memory.
    alice_memory_id = alice_memories[0]["id"]
    assert client.delete(f"/api/v1/memory/{alice_memory_id}", headers=auth(bob)).status_code == 404
    assert client.delete(f"/api/v1/memory/{alice_memory_id}", headers=auth(alice)).status_code == 200
    assert client.get("/api/v1/memory", headers=auth(alice)).json()["count"] == 0


def test_chat_history_is_private_to_each_user(client: TestClient) -> None:
    alice, bob = signup(client, "Ann"), signup(client, "Ben")
    history = client.app.state.container.history_store()
    conversation_id = str(uuid.uuid4())

    asyncio.run(history.append_message(conversation_id, "user", "my secret plan", user_id=alice["user"]["id"]))

    own = client.get(f"/api/v1/chat/conversations/{conversation_id}/messages", headers=auth(alice)).json()
    other = client.get(f"/api/v1/chat/conversations/{conversation_id}/messages", headers=auth(bob)).json()
    assert [m["content"] for m in own["messages"]] == ["my secret plan"]
    assert other["messages"] == []

    # Bob can't write into Alice's conversation either.
    with pytest.raises(PermissionError):
        asyncio.run(history.append_message(conversation_id, "user", "hijack", user_id=bob["user"]["id"]))


def test_saved_videos_are_private_to_each_user(client: TestClient) -> None:
    alice, bob = signup(client, "Ada"), signup(client, "Bo")
    video = {
        "id": "result-1",
        "title": "Lofi beats",
        "video_url": "https://www.youtube.com/watch?v=abc123",
        "platform": "YouTube",
    }
    saved = client.post("/api/v1/videos/save", json=video, headers=auth(alice))
    assert saved.status_code == 200, saved.text
    video_id = saved.json()["video"]["id"]

    assert [v["id"] for v in client.get("/api/v1/videos/saved", headers=auth(alice)).json()["videos"]] == [video_id]
    assert client.get("/api/v1/videos/saved", headers=auth(bob)).json()["videos"] == []
    assert client.delete(f"/api/v1/videos/saved/{video_id}", headers=auth(bob)).status_code == 404
    assert client.delete(f"/api/v1/videos/saved/{video_id}", headers=auth(alice)).status_code == 200
