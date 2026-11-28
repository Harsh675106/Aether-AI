import { findBestVoiceForLanguage, type LanguageConfig } from "./languages";
import { microphoneHub, VoiceActivityDetector } from "./microphone";
import { AvatarController } from "@/components/avatar";

export { RegexWakeWordDetector } from "./wakeWord";

const API_URL = import.meta.env.VITE_AETHER_API_URL ?? "http://localhost:8001/api/v1";
const HEALTH_RETRY_DELAYS_MS = [0, 400, 1000, 2000];
const MODEL_LOAD_TIMEOUT_MS = 60_000;
/** Once the backend reports "ready", skip the health round-trip for this long. */
const HEALTH_CACHE_MS = 120_000;
/** Without Web Audio (no VAD) a recording is finalised automatically after this long. */
const FALLBACK_MAX_RECORDING_MS = 12_000;
const MIN_AUDIO_BYTES = 100;

export type SpeechRecognitionSessionOptions = {
  onStart?: () => void;
  onEnd?: () => void;
  onAudioStart?: () => void;
  /** Sustained speech was detected (VAD). */
  onSpeechStart?: () => void;
  /** Recording finished; audio is being transcribed. */
  onUnderstanding?: () => void;
  onResult: (
    transcript: string,
    isFinal: boolean,
    metadata?: { language?: string }
  ) => void;
  onInterimResult?: (transcript: string, metadata?: { language?: string }) => void;
  onError: (message: string, rawErrorType?: string) => void;
};

export type SpeechRecognitionSession = {
  start: () => void;
  stop: () => void;
  abort: () => void;
};

export interface SpeechToTextProvider {
  isSupported(): boolean;
  createSession(options: SpeechRecognitionSessionOptions): SpeechRecognitionSession | null;
  /** Release any persistent microphone stream held between utterances. */
  releaseMicrophone?(): void;
}

export type TextToSpeechOptions = {
  language: string;
  voiceName?: string | null;
  rate: number;
  pitch: number;
  volume: number;
};

export interface TextToSpeechProvider {
  isSupported(): boolean;
  speak(text: string, options: TextToSpeechOptions): Promise<void>;
  stop(): void;
}

type TranscriptionResponse = {
  text: string;
  language: string;
};

type VoiceHealthResponse = {
  status: "ready" | "loading" | "error";
  error?: string | null;
};

type VoiceCommandResponse = {
  handled: boolean;
  message: string;
  action_type: string | null;
};

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    window.clearTimeout(timeout);
  }
}

let voiceBackendReadyUntil = 0;

async function waitForVoiceBackend(): Promise<void> {
  if (Date.now() < voiceBackendReadyUntil) {
    return;
  }

  let lastError = "Aether voice backend is unavailable.";
  let modelIsLoading = false;
  const checkHealth = async () => {
    const response = await fetchWithTimeout(`${API_URL}/voice/health`, { method: "GET" }, 3000);
    if (!response.ok) {
      throw new Error(`Voice backend health check failed (${response.status}).`);
    }
    return (await response.json()) as VoiceHealthResponse;
  };
  const markReady = () => {
    voiceBackendReadyUntil = Date.now() + HEALTH_CACHE_MS;
  };

  for (const delay of HEALTH_RETRY_DELAYS_MS) {
    if (delay) {
      await new Promise((resolve) => window.setTimeout(resolve, delay));
    }
    try {
      const health = await checkHealth();
      if (health.status === "ready") {
        markReady();
        return;
      }
      if (health.status === "error") {
        throw new Error(health.error || "The local speech model could not be loaded.");
      }
      modelIsLoading = true;
      break;
    } catch (error) {
      if (error instanceof Error) {
        lastError = error.message;
      }
    }
  }

  if (!modelIsLoading) {
    throw new Error(
      lastError.includes("could not be loaded")
        ? lastError
        : "Cannot connect to Aether's voice backend. Check that FastAPI is running."
    );
  }

  const startedAt = Date.now();
  while (Date.now() - startedAt < MODEL_LOAD_TIMEOUT_MS) {
    await new Promise((resolve) => window.setTimeout(resolve, 1000));
    try {
      const health = await checkHealth();
      if (health.status === "ready") {
        markReady();
        return;
      }
      if (health.status === "error") {
        throw new Error(health.error || "The local speech model could not be loaded.");
      }
      lastError = "The local speech model is still loading.";
    } catch (error) {
      if (error instanceof Error) {
        lastError = error.message;
      }
    }
  }

  throw new Error(lastError);
}

function microphoneError(error: unknown): { message: string; code: string } {
  const name = error instanceof DOMException ? error.name : "UnknownError";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return {
      message:
        "Microphone access is blocked. Allow microphone access for Aether in Windows Settings → Privacy & security → Microphone, then restart Aether.",
      code: "not-allowed",
    };
  }
  if (name === "NotFoundError") {
    return {
      message: "No microphone was found. Connect or enable a microphone, then try again.",
      code: "audio-capture",
    };
  }
  return {
    message: `Unable to access the microphone (${name}). Check that it is connected and not in use by another application.`,
    code: "audio-capture",
  };
}

function pickRecorderMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") {
    return undefined;
  }
  return ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"].find((type) =>
    MediaRecorder.isTypeSupported(type)
  );
}

function fileExtensionFor(mimeType: string): string {
  if (mimeType.includes("ogg")) return "ogg";
  if (mimeType.includes("mp4")) return "mp4";
  if (mimeType.includes("wav")) return "wav";
  return "webm";
}

/** Optional language hint for Whisper (e.g. "en", "hi"); empty = auto-detect. */
let transcriptionLanguageHint = "";

export function setTranscriptionLanguageHint(language: string | null | undefined): void {
  transcriptionLanguageHint = (language ?? "").trim().toLowerCase();
}

async function transcribeAudio(audio: Blob, mimeType: string): Promise<TranscriptionResponse> {
  const formData = new FormData();
  formData.append("file", audio, `recording.${fileExtensionFor(mimeType)}`);
  formData.append("mode", "final");
  if (transcriptionLanguageHint) {
    formData.append("language", transcriptionLanguageHint);
  }
  const response = await fetchWithTimeout(
    `${API_URL}/voice/transcribe`,
    { method: "POST", body: formData },
    60_000
  );
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    const error = new Error(
      detail?.detail || `Local speech transcription failed (${response.status}).`
    ) as Error & { status?: number };
    error.status = response.status;
    throw error;
  }
  return (await response.json()) as TranscriptionResponse;
}

/**
 * Records with MediaRecorder on a shared, persistent microphone stream and
 * finalises automatically when the VAD hears the user stop talking. Audio is
 * transcribed once per utterance by local Faster-Whisper (no more re-uploading
 * the whole growing buffer every two seconds).
 */
class LocalWhisperSpeechRecognitionProvider implements SpeechToTextProvider {
  private sessionActive = false;
  private transcriptionActive = false;

  isSupported(): boolean {
    return (
      typeof navigator !== "undefined" &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== "undefined"
    );
  }

  /** Releases the persistent microphone (call when voice mode stops). */
  releaseMicrophone(): void {
    microphoneHub.release();
  }

  createSession(options: SpeechRecognitionSessionOptions): SpeechRecognitionSession | null {
    if (!this.isSupported() || this.sessionActive || this.transcriptionActive) {
      return null;
    }
    this.sessionActive = true;

    let stream: MediaStream | null = null;
    let recorder: MediaRecorder | null = null;
    let chunks: BlobPart[] = [];
    let disposed = false;
    let finalizing = false;
    let ended = false;
    let fallbackTimer: number | null = null;
    let vad: VoiceActivityDetector | null = null;

    const releaseSession = () => {
      this.sessionActive = false;
    };
    const clearFallbackTimer = () => {
      if (fallbackTimer !== null) {
        window.clearTimeout(fallbackTimer);
        fallbackTimer = null;
      }
    };
    const stopVad = () => {
      vad?.stop();
      vad = null;
      microphoneHub.publishLevel(0);
    };
    const emitEnd = () => {
      if (!ended) {
        ended = true;
        options.onEnd?.();
      }
    };

    const reportError = (error: unknown) => {
      const message = error instanceof Error ? error.message : "Voice recording failed.";
      const status = (error as { status?: number } | null)?.status;
      const code =
        error instanceof DOMException && error.name === "NotAllowedError"
          ? "not-allowed"
          : status === 429
            ? "busy"
            : "backend";
      options.onError(message, code);
    };

    const transcribe = async () => {
      if (disposed || this.transcriptionActive) {
        return;
      }
      this.transcriptionActive = true;
      releaseSession();

      try {
        const mimeType = recorder?.mimeType || "audio/webm";
        const audio = new Blob(chunks, { type: mimeType });
        chunks = [];
        if (audio.size < MIN_AUDIO_BYTES) {
          options.onError(
            "No speech was recorded. Try speaking closer to your microphone.",
            "no-speech"
          );
          return;
        }

        options.onUnderstanding?.();
        const result = await transcribeAudio(audio, mimeType);
        if (disposed) {
          return;
        }
        const text = result.text.trim();
        if (!text) {
          options.onError("No speech was recognized. Try again and speak clearly.", "no-speech");
          return;
        }
        options.onResult(text, true, { language: result.language });
      } catch (error) {
        if (!disposed) {
          reportError(error);
        }
      } finally {
        this.transcriptionActive = false;
        emitEnd();
      }
    };

    const startRecorder = (activeStream: MediaStream) => {
      const mimeType = pickRecorderMimeType();
      const nextRecorder = mimeType
        ? new MediaRecorder(activeStream, { mimeType, audioBitsPerSecond: 48_000 })
        : new MediaRecorder(activeStream);
      chunks = [];
      nextRecorder.ondataavailable = (event) => {
        if (event.data.size) {
          chunks.push(event.data);
        }
      };
      nextRecorder.onerror = (event) => {
        stopVad();
        clearFallbackTimer();
        reportError(event);
        releaseSession();
        emitEnd();
      };
      nextRecorder.onstop = () => {
        if (finalizing && !disposed) {
          void transcribe();
        }
      };
      recorder = nextRecorder;
      nextRecorder.start(100);
    };

    /** Drop silent audio and start a fresh recording without leaving listening mode. */
    const recycleRecorder = () => {
      if (disposed || finalizing || !stream) {
        return;
      }
      const previous = recorder;
      if (previous && previous.state === "recording") {
        previous.ondataavailable = null;
        previous.onstop = null;
        try {
          previous.stop();
        } catch {
          /* ignore */
        }
      }
      startRecorder(stream);
    };

    const finalize = () => {
      if (disposed || finalizing) {
        return;
      }
      finalizing = true;
      stopVad();
      clearFallbackTimer();
      if (recorder?.state === "recording") {
        recorder.stop();
      } else {
        releaseSession();
        emitEnd();
      }
    };

    return {
      start: () => {
        void (async () => {
          try {
            // Warm the backend check and the microphone in parallel.
            const [, acquiredStream] = await Promise.all([
              waitForVoiceBackend(),
              microphoneHub.acquire(),
            ]);
            if (disposed || finalizing) {
              return;
            }
            stream = acquiredStream;
            startRecorder(acquiredStream);

            if (microphoneHub.hasAnalyser()) {
              vad = new VoiceActivityDetector({
                onSpeechStart: () => {
                  if (!disposed && !finalizing) {
                    options.onSpeechStart?.();
                  }
                },
                onSpeechEnd: finalize,
                onMaxDuration: finalize,
                onIdleTimeout: () => {
                  // Nothing said for a while: discard the silent buffer so the
                  // eventual upload stays small, and keep listening.
                  recycleRecorder();
                  vad?.resetIdle();
                },
              });
              vad.start();
            } else {
              fallbackTimer = window.setTimeout(finalize, FALLBACK_MAX_RECORDING_MS);
            }

            options.onAudioStart?.();
            options.onStart?.();
          } catch (error) {
            stopVad();
            releaseSession();
            if (error instanceof DOMException) {
              const mapped = microphoneError(error);
              options.onError(mapped.message, mapped.code);
            } else {
              reportError(error);
            }
            emitEnd();
          }
        })();
      },
      stop: finalize,
      abort: () => {
        disposed = true;
        finalizing = false;
        stopVad();
        clearFallbackTimer();
        if (recorder?.state === "recording") {
          recorder.ondataavailable = null;
          recorder.onstop = null;
          try {
            recorder.stop();
          } catch {
            /* ignore */
          }
        }
        chunks = [];
        releaseSession();
      },
    };
  }
}

export async function executeLocalVoiceCommand(
  transcript: string
): Promise<VoiceCommandResponse> {
  const response = await fetchWithTimeout(
    `${API_URL}/voice/execute?${new URLSearchParams({ transcript })}`,
    { method: "POST" },
    10_000
  );
  if (!response.ok) {
    throw new Error(`Voice command request failed (${response.status}).`);
  }
  return (await response.json()) as VoiceCommandResponse;
}

const MAX_SPEECH_CHUNK_CHARS = 190;

/**
 * Splits text into sentence-sized chunks. Chromium/WebView2 silently stops
 * utterances longer than ~15 seconds without firing `onend`, which used to
 * leave voice mode stuck in "speaking" until a timeout fired.
 */
export function splitTextForSpeech(text: string, maxChars = MAX_SPEECH_CHUNK_CHARS): string[] {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return [];
  }

  const sentences = normalized.match(/[^.!?।]+[.!?।]+["')\]]*|[^.!?।]+$/g) ?? [normalized];
  const chunks: string[] = [];
  let current = "";

  const append = (piece: string) => {
    if (!piece) return;
    const joined = current ? `${current} ${piece}` : piece;
    if (joined.length <= maxChars) {
      current = joined;
      return;
    }
    if (current) {
      chunks.push(current);
    }
    current = piece;
  };

  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;
    if (sentence.length <= maxChars) {
      append(sentence);
      continue;
    }
    // Very long sentence: break on clause punctuation, then on word boundaries.
    for (const clause of sentence.split(/(?<=[,;:])\s+/)) {
      if (clause.length <= maxChars) {
        append(clause);
        continue;
      }
      for (const word of clause.split(" ")) {
        append(word);
      }
    }
  }
  if (current) {
    chunks.push(current);
  }
  return chunks;
}

class BrowserSpeechSynthesisProvider implements TextToSpeechProvider {
  private generation = 0;

  constructor() {
    if (typeof window !== "undefined" && window.speechSynthesis) {
      try {
        // Voices load asynchronously in Chromium; touch the list early.
        window.speechSynthesis.getVoices?.();
        window.speechSynthesis.addEventListener?.("voiceschanged", () => {
          try {
            window.speechSynthesis.getVoices();
          } catch {
            /* ignore */
          }
        });
      } catch {
        /* ignore */
      }
    }
  }

  isSupported(): boolean {
    return (
      typeof window !== "undefined" &&
      Boolean(window.speechSynthesis && window.SpeechSynthesisUtterance)
    );
  }

  async speak(text: string, options: TextToSpeechOptions): Promise<void> {
    if (!this.isSupported() || !text || !text.trim()) {
      return;
    }

    const synth = window.speechSynthesis;
    const generation = ++this.generation;
    try {
      synth.cancel();
    } catch {
      /* ignore */
    }

    const controller = AvatarController.getInstance();
    controller.startSpeaking({ text });

    const voice = this.resolveVoice(options);
    const chunks = splitTextForSpeech(text);
    let offset = 0;

    try {
      for (const chunk of chunks) {
        if (generation !== this.generation) {
          break;
        }
        const found = text.indexOf(chunk.slice(0, 16), offset);
        const baseIndex = found >= 0 ? found : offset;
        await this.speakChunk(chunk, options, voice, generation, (charIndex, charLength) => {
          controller.handleWordBoundary(baseIndex + charIndex, charLength);
        });
        offset = baseIndex + Math.max(1, chunk.length - 2);
      }
    } finally {
      if (generation === this.generation) {
        controller.stopSpeaking();
      }
    }
  }

  stop(): void {
    this.generation += 1;
    if (this.isSupported()) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        /* ignore */
      }
    }
    AvatarController.getInstance().stopSpeaking();
  }

  private resolveVoice(options: TextToSpeechOptions): SpeechSynthesisVoice | null {
    try {
      const availableVoices = window.speechSynthesis.getVoices?.() ?? [];
      if (options.voiceName && availableVoices.length > 0) {
        const matchedVoice = availableVoices.find((item) => item.name === options.voiceName);
        if (matchedVoice) {
          return matchedVoice;
        }
      }
      const langConfig = {
        code: options.language || "en-US",
        name: options.language || "en-US",
        wakeWordVariants: [],
      } as unknown as LanguageConfig;
      return findBestVoiceForLanguage(langConfig);
    } catch {
      return null;
    }
  }

  private speakChunk(
    chunk: string,
    options: TextToSpeechOptions,
    voice: SpeechSynthesisVoice | null,
    generation: number,
    onBoundary: (charIndex: number, charLength: number) => void
  ): Promise<void> {
    const synth = window.speechSynthesis;
    return new Promise<void>((resolve) => {
      const utterance = new SpeechSynthesisUtterance(chunk);
      utterance.lang = options.language || "en-IN";
      utterance.rate = Math.max(0.5, Math.min(options.rate || 1, 2.0));
      utterance.pitch = Math.max(0.5, Math.min(options.pitch || 1, 1.5));
      utterance.volume = Math.max(0, Math.min(options.volume ?? 1, 1.0));
      if (voice) {
        utterance.voice = voice;
      }

      let settled = false;
      let watchdog: number | null = null;
      let stopPoll: number | null = null;
      const done = () => {
        if (settled) return;
        settled = true;
        if (watchdog !== null) window.clearTimeout(watchdog);
        if (stopPoll !== null) window.clearInterval(stopPoll);
        resolve();
      };

      utterance.onend = done;
      utterance.onerror = done;
      utterance.onboundary = (event) => {
        if (event.name === "word") {
          onBoundary(event.charIndex, event.charLength || 0);
        }
      };

      // Safety net: ~75ms per character at rate 1, plus slack.
      const rate = Math.max(0.5, options.rate || 1);
      watchdog = window.setTimeout(done, Math.max(3500, (chunk.length * 75) / rate + 2500));
      // Resolve promptly if stop() was called from elsewhere.
      stopPoll = window.setInterval(() => {
        if (generation !== this.generation) done();
      }, 120);

      try {
        synth.resume?.();
      } catch {
        /* ignore */
      }
      synth.speak(utterance);
    });
  }
}

export const localWhisperSpeechRecognitionProvider = new LocalWhisperSpeechRecognitionProvider();
export const browserSpeechSynthesisProvider = new BrowserSpeechSynthesisProvider();
