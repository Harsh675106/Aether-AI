from __future__ import annotations

import asyncio
import io
import os
import re
import threading
import time
from typing import Any

import av
from app.core.logging import get_logger
from app.core.settings import Settings
from app.voice.schemas import VoiceTranscriptionResponse

# Faster-Whisper passes a PyAV option removed in recent PyAV versions.
_orig_av_open = av.open


def _compat_av_open(*args, **kwargs):
    kwargs.pop("metadata_errors", None)
    return _orig_av_open(*args, **kwargs)


av.open = _compat_av_open

logger = get_logger(__name__)
MIN_AUDIO_BYTES = 100
FINAL_LOCK_TIMEOUT_SECONDS = 15.0

# Phrases Whisper produces from silence/background noise (YouTube-subtitle artefacts).
ALWAYS_HALLUCINATED = {
    "you",
    "thanks for watching",
    "thank you for watching",
    "thank you so much for watching",
    "thanks for watching and see you next time",
    "please subscribe",
    "like and subscribe",
    "bye",
    "bye bye",
}
HALLUCINATION_PREFIXES = (
    "subtitles by",
    "subtitle by",
    "transcribed by",
    "transcription by",
    "captions by",
    "amaraorg",
    "translated by",
)
SOMETIMES_HALLUCINATED = {"thank you", "thanks", "okay", "ok"}


class VoiceTranscriptionBusyError(RuntimeError):
    """Raised when another recording is already being transcribed."""


class VoiceService:
    """Production-grade local speech-to-text service using Faster-Whisper."""

    _instance: VoiceService | None = None
    _lock = threading.Lock()

    def __init__(self, settings: Settings | None = None) -> None:
        self.settings = settings or Settings()
        self.model_size = getattr(self.settings, "voice_model_size", "base")
        self.device = getattr(self.settings, "voice_device", "cpu")
        self.compute_type = getattr(self.settings, "voice_compute_type", "int8")
        self.cpu_threads = getattr(self.settings, "voice_cpu_threads", 4)
        self.beam_size = getattr(self.settings, "voice_beam_size", 2)
        self.initial_prompt = getattr(self.settings, "voice_initial_prompt", "")
        self._model: Any | None = None
        self._model_error: str | None = None
        self._init_lock = threading.Lock()
        self._transcription_lock = threading.Lock()

    @classmethod
    def get_instance(cls, settings: Settings | None = None) -> VoiceService:
        if cls._instance is None:
            with cls._lock:
                if cls._instance is None:
                    cls._instance = cls(settings=settings)
        return cls._instance

    async def load_model(self) -> None:
        """Load the model in a worker thread during application startup."""
        await asyncio.to_thread(self._load_model_sync)

    def _load_model_sync(self) -> None:
        if self._model is not None:
            return

        with self._init_lock:
            if self._model is not None:
                return

            logger.info(
                "loading_faster_whisper_model",
                model_size=self.model_size,
                device=self.device,
                compute_type=self.compute_type,
            )
            try:
                from faster_whisper import WhisperModel

                start_t = time.perf_counter()
                self._model = WhisperModel(
                    self.model_size,
                    device=self.device,
                    compute_type=self.compute_type,
                    cpu_threads=self.cpu_threads,
                    download_root=os.path.expanduser("~/.cache/huggingface/hub"),
                )
                self._model_error = None
                duration = round(time.perf_counter() - start_t, 2)
                logger.info("faster_whisper_model_ready", duration_seconds=duration)
            except Exception as exc:
                self._model_error = str(exc)
                logger.exception("faster_whisper_model_load_failed", error=str(exc))
                raise

    def is_ready(self) -> bool:
        return self._model is not None

    @property
    def model_error(self) -> str | None:
        return self._model_error

    def shutdown(self) -> None:
        self._model = None
        logger.info("faster_whisper_model_unloaded")

    async def transcribe_audio_bytes(
        self,
        audio_bytes: bytes,
        filename: str = "audio.webm",
        *,
        language: str | None = None,
        mode: str = "final",
    ) -> VoiceTranscriptionResponse:
        """Transcribe audio bytes asynchronously using Faster-Whisper in a worker thread."""
        if not audio_bytes or len(audio_bytes) < MIN_AUDIO_BYTES:
            return _empty_response()

        if self._model is None:
            if self._model_error:
                raise RuntimeError(f"Speech model failed to load: {self._model_error}")
            raise RuntimeError("Speech model is still loading. Please try again shortly.")

        return await asyncio.to_thread(
            self._transcribe_sync, audio_bytes, filename, language=language, mode=mode
        )

    def _transcribe_sync(
        self,
        audio_bytes: bytes,
        filename: str,
        *,
        language: str | None = None,
        mode: str = "final",
    ) -> VoiceTranscriptionResponse:
        if not audio_bytes or len(audio_bytes) < MIN_AUDIO_BYTES:
            return _empty_response()

        model = self._model
        if model is None:
            raise RuntimeError("Speech model is not loaded.")

        is_partial = mode == "partial"
        language_hint = _normalize_language(language)

        # Partial (live) transcriptions are best-effort: never queue them behind a
        # final transcription. Final transcriptions wait briefly for the lock.
        acquired = (
            self._transcription_lock.acquire(blocking=False)
            if is_partial
            else self._transcription_lock.acquire(timeout=FINAL_LOCK_TIMEOUT_SECONDS)
        )
        if not acquired:
            raise VoiceTranscriptionBusyError(
                "A recording is already being transcribed. Please wait and try again."
            )

        start_t = time.perf_counter()
        try:
            # Decode straight from memory: PyAV accepts file-like objects, so no
            # temporary file round-trip is needed.
            audio_stream = io.BytesIO(audio_bytes)
            audio_stream.name = filename or "audio.webm"
            segments, info = model.transcribe(
                audio_stream,
                beam_size=1 if is_partial else max(1, int(self.beam_size)),
                best_of=1,
                temperature=0.0 if is_partial else (0.0, 0.2, 0.4),
                language=language_hint,
                condition_on_previous_text=False,
                without_timestamps=True,
                initial_prompt=self.initial_prompt or None,
                vad_filter=True,
                vad_parameters={"min_silence_duration_ms": 300, "speech_pad_ms": 200},
            )
            kept_segments = [segment for segment in segments if _keep_segment(segment)]
        finally:
            self._transcription_lock.release()

        transcript = " ".join(
            text for segment in kept_segments if (text := str(segment.text).strip())
        ).strip()
        if _is_hallucination(transcript, kept_segments):
            transcript = ""

        elapsed = round(time.perf_counter() - start_t, 3)
        detected_language = str(getattr(info, "language", None) or language_hint or "en")
        language_probability = float(getattr(info, "language_probability", 0.0) or 0.0)
        duration = float(getattr(info, "duration", 0.0) or 0.0)

        logger.info(
            "audio_transcribed",
            mode=mode,
            transcript_length=len(transcript),
            detected_language=detected_language,
            language_probability=round(language_probability, 3),
            duration=round(duration, 2),
            processing_time=elapsed,
        )

        return VoiceTranscriptionResponse(
            text=transcript,
            language=detected_language,
            language_probability=language_probability,
            duration=duration,
            executed_command=False,
        )


def _empty_response() -> VoiceTranscriptionResponse:
    return VoiceTranscriptionResponse(
        text="",
        language="en",
        language_probability=0.0,
        duration=0.0,
        executed_command=False,
    )


def _normalize_language(language: str | None) -> str | None:
    """Map a client hint ("en", "en-US", "hi-IN", "auto") to a Whisper language code."""
    if not language:
        return None
    code = language.strip().lower().replace("_", "-").split("-")[0]
    if not code or code == "auto" or not code.isalpha() or len(code) > 3:
        return None
    return code


def _keep_segment(segment: Any) -> bool:
    """Drop segments Whisper itself flags as probable silence/noise."""
    no_speech_prob = float(getattr(segment, "no_speech_prob", 0.0) or 0.0)
    avg_logprob = float(getattr(segment, "avg_logprob", 0.0) or 0.0)
    return not (no_speech_prob > 0.6 and avg_logprob < -1.0)


def _canonical(text: str) -> str:
    return re.sub(r"[^a-z0-9 ]+", "", text.lower()).strip()


def _is_hallucination(transcript: str, segments: list[Any]) -> bool:
    """Detect the stock phrases Whisper emits for near-silent audio."""
    canonical = _canonical(transcript)
    if not canonical:
        return True
    if canonical in ALWAYS_HALLUCINATED or any(
        canonical.startswith(prefix) for prefix in HALLUCINATION_PREFIXES
    ):
        return True
    if canonical in SOMETIMES_HALLUCINATED:
        # "Thank you" can be a real utterance, so only drop it when Whisper
        # itself was unsure that any speech was present.
        worst_no_speech = max(
            (float(getattr(segment, "no_speech_prob", 0.0) or 0.0) for segment in segments),
            default=0.0,
        )
        worst_logprob = min(
            (float(getattr(segment, "avg_logprob", 0.0) or 0.0) for segment in segments),
            default=0.0,
        )
        return worst_no_speech > 0.2 or worst_logprob < -0.7
    return False
