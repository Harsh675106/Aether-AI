from __future__ import annotations

import json
from collections.abc import AsyncIterator, Mapping
from typing import Any

import httpx

from app.core.interfaces import LLMProvider
from app.core.settings import Settings


class OllamaProvider(LLMProvider):
    """Async Ollama provider using the local REST API."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.base_url = settings.ollama_base_url.rstrip("/")

    @staticmethod
    def _option(metadata: Mapping[str, Any], key: str, default: Any) -> Any:
        value = metadata.get(key)
        return default if value is None else value

    def _build_payload(
        self, prompt: str, *, metadata: Mapping[str, Any] | None = None
    ) -> dict[str, Any]:
        metadata_dict = dict(metadata or {})
        temperature = self._option(metadata_dict, "temperature", self.settings.temperature)
        top_p = self._option(metadata_dict, "top_p", self.settings.top_p)
        max_tokens = self._option(metadata_dict, "max_tokens", self.settings.max_tokens)

        options: dict[str, Any] = {
            "temperature": temperature,
            "top_p": top_p,
            "num_predict": max_tokens,
        }
        stop = metadata_dict.get("stop")
        if stop:
            options["stop"] = [str(sequence) for sequence in stop]
        return {
            "model": self.settings.llm_model,
            "prompt": prompt,
            "stream": True,
            "keep_alive": getattr(self.settings, "llm_keep_alive", "30m"),
            "options": options,
        }

    async def complete(self, prompt: str, *, metadata: Mapping[str, Any] | None = None) -> str:
        chunks: list[str] = []
        async for chunk in self.stream_complete(prompt, metadata=metadata):
            chunks.append(chunk)
        return "".join(chunks)

    async def quick_classify(
        self,
        prompt: str,
        *,
        timeout: float = 4.0,
        num_predict: int = 4,
    ) -> str:
        """Run a tiny, deterministic, non-streaming completion (used for routing).

        Raises on transport errors or timeouts so callers can fail open.
        """
        payload = {
            "model": self.settings.llm_model,
            "prompt": prompt,
            "stream": False,
            "keep_alive": getattr(self.settings, "llm_keep_alive", "30m"),
            "options": {
                "temperature": 0,
                "top_p": 1,
                "num_predict": num_predict,
            },
        }
        async with httpx.AsyncClient(timeout=httpx.Timeout(timeout, connect=1.5)) as client:
            response = await client.post(f"{self.base_url}/api/generate", json=payload)
            response.raise_for_status()
            data = response.json()
        return str(data.get("response", "")) if isinstance(data, dict) else ""

    async def stream_complete(
        self, prompt: str, *, metadata: Mapping[str, Any] | None = None
    ) -> AsyncIterator[str]:
        payload = self._build_payload(prompt, metadata=metadata)
        async with httpx.AsyncClient(timeout=self.settings.llm_timeout) as client:
            async with client.stream(
                "POST",
                f"{self.base_url}/api/generate",
                json=payload,
            ) as response:
                response.raise_for_status()
                async for line in response.aiter_lines():
                    if not line:
                        continue
                    try:
                        data = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if isinstance(data, dict):
                        chunk = data.get("response", "")
                        if chunk:
                            yield chunk
