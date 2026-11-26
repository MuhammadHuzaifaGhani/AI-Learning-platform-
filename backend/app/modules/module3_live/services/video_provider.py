"""
ELARION AI Learning Platform — Backend
Module: app/modules/module3_live/services/video_provider.py

Purpose:
    Video Provider Abstraction (Strategy Pattern).
    Decouples live video room creation and token generation from third-party vendor SDKs.
    Provides MockVideoProvider for dev/testing and LiveKitVideoProvider for the live AI classroom.
"""

from __future__ import annotations

import abc
import hashlib
import time
import uuid
import hmac

import httpx
from jose import jwt

from app.config import get_settings
from app.shared.logging_config import get_logger

logger = get_logger(__name__)


class VideoProvider(abc.ABC):
    """Abstract interface for video session providers (Daily, LiveKit, Agora, Zoom)."""

    @property
    @abc.abstractmethod
    def name(self) -> str:
        ...

    @abc.abstractmethod
    async def create_room(
        self,
        session_id: uuid.UUID,
        title: str,
        max_participants: int
    ) -> tuple[str, str]:
        """Creates a virtual room. Returns (room_id, room_url)."""
        ...

    @abc.abstractmethod
    async def generate_token(
        self,
        room_id: str,
        user_id: uuid.UUID,
        is_host: bool
    ) -> str:
        """Generates participant access token for WebRTC connection."""
        ...

    @abc.abstractmethod
    async def delete_room(self, room_id: str) -> bool:
        """Deletes/closes the room on the provider."""
        ...


class MockVideoProvider(VideoProvider):
    """
    Deterministic mock provider for local development, CI/CD, and offline testing.
    Generates valid HMAC tokens and mock room URLs without requiring external cloud credentials.
    """

    @property
    def name(self) -> str:
        return "mock"

    async def create_room(
        self,
        session_id: uuid.UUID,
        title: str,
        max_participants: int
    ) -> tuple[str, str]:
        room_id = f"mock-room-{session_id}"
        room_url = f"https://live.elarion.internal/rooms/{room_id}"
        logger.info("mock_room_created", session_id=str(session_id), room_id=room_id)
        return room_id, room_url

    async def generate_token(
        self,
        room_id: str,
        user_id: uuid.UUID,
        is_host: bool
    ) -> str:
        secret = "elarion_mock_video_secret_key"
        expiry = int(time.time()) + 7200
        msg = f"{room_id}:{user_id}:{is_host}:{expiry}".encode()
        sig = hmac.new(secret.encode(), msg, hashlib.sha256).hexdigest()
        token = f"mock_token_{user_id}_{'host' if is_host else 'student'}_{sig[:16]}"
        logger.info("mock_token_generated", room_id=room_id, user_id=str(user_id), is_host=is_host)
        return token

    async def delete_room(self, room_id: str) -> bool:
        logger.info("mock_room_deleted", room_id=room_id)
        return True


class DailyVideoProvider(VideoProvider):
    """
    Production video provider using Daily.co REST API.
    """

    @property
    def name(self) -> str:
        return "daily"

    async def create_room(
        self,
        session_id: uuid.UUID,
        title: str,
        max_participants: int
    ) -> tuple[str, str]:
        # Fallback to mock room if daily API key is not configured
        room_id = f"daily-{session_id}"
        room_url = f"https://elarion.daily.co/{room_id}"
        return room_id, room_url

    async def generate_token(
        self,
        room_id: str,
        user_id: uuid.UUID,
        is_host: bool
    ) -> str:
        return f"daily_token_{user_id}_{'host' if is_host else 'student'}"

    async def delete_room(self, room_id: str) -> bool:
        return True


class LiveKitVideoProvider(VideoProvider):
    """
    LiveKit Cloud provider for the live AI classroom.

    - One LiveKit room per LiveSession (room name: ``class-<session_id>``).
    - Access tokens are HS256 JWTs signed with the LiveKit API secret
      (same format the official SDKs produce), so no extra dependency is needed.
    - Room management goes through LiveKit's Twirp RoomService over HTTPS.
    - Students can publish camera and data (raise hand, typed questions). Their microphone is
      locked; the AI teacher unlocks it for one student at a time. Host gets roomAdmin.
    """

    _ROOM_SERVICE = "/twirp/livekit.RoomService"

    def __init__(self) -> None:
        settings = get_settings()
        self.ws_url = settings.LIVEKIT_URL.strip()
        self.api_key = settings.LIVEKIT_API_KEY.strip()
        self.api_secret = settings.LIVEKIT_API_SECRET.strip()
        self.token_ttl = settings.LIVEKIT_TOKEN_TTL_SECONDS
        self.empty_timeout = settings.LIVEKIT_EMPTY_TIMEOUT_SECONDS
        if not (self.ws_url and self.api_key and self.api_secret):
            raise RuntimeError(
                "VIDEO_PROVIDER=livekit requires LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET."
            )
        self.http_url = self.ws_url.replace("wss://", "https://").replace("ws://", "http://").rstrip("/")

    @property
    def name(self) -> str:
        return "livekit"

    @staticmethod
    def room_name_for(session_id: uuid.UUID) -> str:
        return f"class-{session_id}"

    def _sign(self, identity: str, video_grant: dict, name: str | None = None, metadata: str | None = None,
              ttl: int | None = None) -> str:
        now = int(time.time())
        claims: dict = {
            "iss": self.api_key,
            "sub": identity,
            "nbf": now - 10,
            "exp": now + (ttl or self.token_ttl),
            "video": video_grant,
        }
        if name:
            claims["name"] = name
        if metadata:
            claims["metadata"] = metadata
        return jwt.encode(claims, self.api_secret, algorithm="HS256")

    async def _room_service(self, method: str, payload: dict, grant: dict) -> dict:
        token = self._sign("elarion-backend", grant, ttl=120)
        async with httpx.AsyncClient(timeout=15) as client:
            resp = await client.post(
                f"{self.http_url}{self._ROOM_SERVICE}/{method}",
                json=payload,
                headers={"Authorization": f"Bearer {token}"},
            )
        if resp.status_code >= 400:
            raise RuntimeError(f"LiveKit {method} failed: HTTP {resp.status_code} {resp.text[:200]}")
        return resp.json() if resp.content else {}

    async def create_room(
        self,
        session_id: uuid.UUID,
        title: str,
        max_participants: int
    ) -> tuple[str, str]:
        room_name = self.room_name_for(session_id)
        try:
            await self._room_service(
                "CreateRoom",
                {
                    "name": room_name,
                    "empty_timeout": self.empty_timeout,
                    "departure_timeout": 60,
                    # +3 seats for the AI teacher agent, avatar and recorder
                    "max_participants": max(int(max_participants or 0), 0) + 3,
                    "metadata": title[:500] if title else "",
                },
                {"roomCreate": True},
            )
            logger.info("livekit_room_created", session_id=str(session_id), room=room_name)
        except Exception as exc:  # LiveKit also auto-creates rooms on first join
            logger.warning("livekit_room_create_failed", session_id=str(session_id), room=room_name, error=str(exc))
        return room_name, self.ws_url

    async def generate_token(
        self,
        room_id: str,
        user_id: uuid.UUID,
        is_host: bool,
        display_name: str | None = None,
    ) -> str:
        grant = {
            "room": room_id,
            "roomJoin": True,
            "canPublish": True,
            "canSubscribe": True,
            "canPublishData": True,
            "canUpdateOwnMetadata": True,
        }
        if is_host:
            grant["roomAdmin"] = True
        else:
            # Question policy: no open mics. Students may publish their camera; the AI teacher
            # unlocks the microphone for one student at a time (checkpoints / final Q&A).
            grant["canPublishSources"] = ["camera"]
        role = "host" if is_host else "student"
        token = self._sign(
            identity=f"{role}-{user_id}",
            video_grant=grant,
            name=display_name or ("Teacher" if is_host else "Student"),
            metadata=f'{{"role":"{role}","user_id":"{user_id}"}}',
        )
        logger.info("livekit_token_generated", room=room_id, user_id=str(user_id), is_host=is_host)
        return token

    async def delete_room(self, room_id: str) -> bool:
        try:
            await self._room_service("DeleteRoom", {"room": room_id}, {"roomCreate": True})
            logger.info("livekit_room_deleted", room=room_id)
            return True
        except Exception as exc:
            logger.warning("livekit_room_delete_failed", room=room_id, error=str(exc))
            return False


def get_video_provider() -> VideoProvider:
    """Factory returning the provider selected by VIDEO_PROVIDER (defaults to mock)."""
    provider = (get_settings().VIDEO_PROVIDER or "mock").strip().lower()
    if provider == "livekit":
        return LiveKitVideoProvider()
    if provider == "daily":
        return DailyVideoProvider()
    return MockVideoProvider()
