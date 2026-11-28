import {
  executeLocalVoiceCommand,
  localWhisperSpeechRecognitionProvider,
  browserSpeechSynthesisProvider,
  type SpeechToTextProvider,
} from "./providers";
import { publishVoiceMonitoringEvent } from "./monitoring";
import { prepareSpeechText } from "./formatter";
import type { VoiceEngineOptions, VoiceState } from "./types";

const DEFAULT_CONVERSATION_ID = "frontend-voice";
const STOP_PHRASES = ["stop listening", "go to sleep", "stop voice mode", "goodbye aether"];
/** The microphone stays open between turns, so resuming can be almost instant. */
const RESUME_LISTEN_DELAY_MS = 150;
const NO_SPEECH_RESTART_MS = 200;
const TRANSIENT_RETRY_DELAY_MS = 900;
const MAX_TRANSIENT_FAILURES = 3;

function createId() {
  return crypto.randomUUID();
}

function normalizeTranscript(transcript: string) {
  return transcript.replace(/\s+/g, " ").trim();
}

function isStopPhrase(transcript: string) {
  const normalized = transcript.toLowerCase().replace(/[.!?,]+$/g, "").trim();
  return STOP_PHRASES.some((phrase) => normalized === phrase || normalized.startsWith(`${phrase} `));
}

/** Whisper sometimes returns punctuation-only or filler text for background noise. */
function isMeaningfulTranscript(transcript: string) {
  const letters = transcript.replace(/[^\p{L}\p{N}]+/gu, "");
  return letters.length >= 2;
}

export class AetherVoiceEngine {
  private readonly speechRecognition: SpeechToTextProvider = localWhisperSpeechRecognitionProvider;
  private readonly speechSynthesis = browserSpeechSynthesisProvider;
  private readonly listeners = new Set<(state: VoiceState) => void>();
  private readonly settings: Required<Omit<VoiceEngineOptions, "chatTransport">>;
  private chatTransport: VoiceEngineOptions["chatTransport"];
  private state: VoiceState;
  private recognitionSession: { start: () => void; stop: () => void; abort: () => void } | null =
    null;
  private running = false;
  private paused = false;
  private sessionId: string | null = null;
  private conversationId: string;
  private streamedResponse = "";
  private stopRequested = false;
  private activeLanguage: { name: string; code: string };
  private restartTimer: number | null = null;
  private recognitionGeneration = 0;
  private consecutiveNoSpeechErrors = 0;
  private consecutiveTransientFailures = 0;

  // Centralized State Machine Flags
  private isMicActive = false;
  private isListeningModeActive = false;
  private isSpeakingActive = false;

  constructor(options: VoiceEngineOptions) {
    this.chatTransport = options.chatTransport;
    this.settings = {
      wakeWord: options.wakeWord ?? "",
      language:
        options.language ??
        (typeof navigator !== "undefined" && navigator.language ? navigator.language : "en-US"),
      speechRate: options.speechRate ?? 1.05,
      speechPitch: options.speechPitch ?? 1,
      speechVolume: options.speechVolume ?? 1,
      voiceName: options.voiceName ?? null,
      continuousListening: options.continuousListening ?? true,
      autoRestart: options.autoRestart ?? true,
      silenceTimeoutMs: options.silenceTimeoutMs ?? 850,
      conversationId: options.conversationId ?? DEFAULT_CONVERSATION_ID,
    };
    this.conversationId = this.settings.conversationId;
    this.activeLanguage = { name: this.settings.language, code: this.settings.language };

    this.state = {
      phase: "idle",
      sessionId: null,
      correlationId: null,
      wakeWord: this.settings.wakeWord,
      transcript: "",
      response: "",
      supported: this.isSupported(),
      error: null,
      notice: null,
      listening: false,
      active: false,
      speaking: false,
      speechDetected: false,
      detectedLanguage: this.activeLanguage.name,
      detectedLanguageCode: this.activeLanguage.code,
      updatedAt: Date.now(),
    };
  }

  private setMicrophoneActive(active: boolean): void {
    if (this.isMicActive === active) return;
    this.isMicActive = active;
    this.publishEvent(
      active ? "voice_microphone_activated" : "voice_microphone_deactivated",
      active ? "Microphone Activated" : "Microphone Deactivated",
      active ? "Microphone hardware initialized and ready." : "Microphone hardware released.",
      "info",
      active ? "running" : "stopped",
      { session_id: this.sessionId, conversation_id: this.conversationId }
    );
  }

  private setListeningModeActive(active: boolean): void {
    if (this.isListeningModeActive === active) return;
    this.isListeningModeActive = active;
    this.publishEvent(
      active ? "voice_listening_started" : "voice_listening_stopped",
      active ? "Listening Started" : "Listening Stopped",
      active ? "Listening for speech commands." : "Voice listening paused or ended.",
      "info",
      active ? "running" : "stopped",
      { session_id: this.sessionId, conversation_id: this.conversationId }
    );
  }

  private setSpeakingActive(active: boolean): void {
    if (this.isSpeakingActive === active) return;
    this.isSpeakingActive = active;
    this.publishEvent(
      active ? "voice_speaking" : "voice_speaking_stopped",
      active ? "Speaking Response Started" : "Speaking Response Stopped",
      active ? "The response is being spoken aloud." : "Voice playback completed.",
      "info",
      active ? "running" : "complete",
      { session_id: this.sessionId, conversation_id: this.conversationId }
    );
  }

  private updateDetectedLanguage(code: string, forceEvent = false): void {
    const name = code;
    const isChanged = this.activeLanguage.code !== code;
    this.activeLanguage = { name, code };
    this.updateState({ detectedLanguage: name, detectedLanguageCode: code });
    if (isChanged || forceEvent) {
      this.publishEvent(
        "voice_language_detected",
        "Language Detected",
        `Voice language set to ${name} (${code}).`,
        "info",
        "running",
        { language: name, code, session_id: this.sessionId, conversation_id: this.conversationId }
      );
    }
  }

  updateChatTransport(chatTransport: VoiceEngineOptions["chatTransport"]): void {
    this.chatTransport = chatTransport;
  }

  /** Apply user preferences (from the Settings panel) without restarting the engine. */
  updateSettings(
    patch: Partial<
      Pick<VoiceEngineOptions, "speechRate" | "speechPitch" | "voiceName" | "continuousListening">
    >
  ): void {
    if (typeof patch.speechRate === "number") this.settings.speechRate = patch.speechRate;
    if (typeof patch.speechPitch === "number") this.settings.speechPitch = patch.speechPitch;
    if (patch.voiceName !== undefined) this.settings.voiceName = patch.voiceName ?? null;
    if (typeof patch.continuousListening === "boolean") {
      this.settings.continuousListening = patch.continuousListening;
    }
  }

  subscribe(listener: (state: VoiceState) => void): () => void {
    this.listeners.add(listener);
    listener({ ...this.state });
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): VoiceState {
    return { ...this.state };
  }

  isSupported(): boolean {
    // Recognition is the required part of voice commands. Do not disable it
    // simply because a browser/webview has no speech-synthesis implementation.
    return this.speechRecognition.isSupported();
  }

  async start(): Promise<void> {
    if (this.running) {
      return;
    }

    if (!this.isSupported()) {
      this.updateState({
        phase: "error",
        supported: false,
        error: "Local voice recording is unavailable. Check microphone access and WebView2 support.",
        listening: false,
        active: false,
        speaking: false,
      });
      this.publishEvent(
        "voice_error",
        "Voice Error",
        "Speech recognition is not supported in this environment.",
        "error",
        "error",
        { reason: "unsupported" }
      );
      return;
    }

    this.running = true;
    this.stopRequested = false;
    this.paused = false;
    this.streamedResponse = "";
    this.consecutiveNoSpeechErrors = 0;
    this.consecutiveTransientFailures = 0;
    this.sessionId = createId();
    this.conversationId = `${this.settings.conversationId}-${this.sessionId}`;

    this.updateState({
      phase: "starting",
      sessionId: this.sessionId,
      correlationId: this.conversationId,
      wakeWord: this.settings.wakeWord,
      transcript: "",
      response: "",
      supported: true,
      error: null,
      notice: null,
      listening: false,
      active: false,
      speaking: false,
      speechDetected: false,
    });
    this.publishEvent(
      "voice_started",
      "Voice Engine Started",
      "Voice services are initializing.",
      "info",
      "running",
      { session_id: this.sessionId, conversation_id: this.conversationId }
    );

    await this.beginListening();
  }

  async stop(): Promise<void> {
    // Unmounting (or React StrictMode's double mount) calls stop() on an engine
    // that never started — don't log a misleading "Voice Engine Stopped".
    if (!this.running && this.state.phase === "idle") {
      this.stopRequested = true;
      this.speechRecognition.releaseMicrophone?.();
      return;
    }

    this.running = false;
    this.stopRequested = true;
    this.paused = true;
    this.clearRestartTimer();
    this.recognitionGeneration += 1;
    this.speechSynthesis.stop();
    this.stopRecognition();
    this.speechRecognition.releaseMicrophone?.();

    this.setSpeakingActive(false);
    this.setListeningModeActive(false);
    this.setMicrophoneActive(false);

    this.updateState({
      phase: "completed",
      listening: false,
      active: false,
      speaking: false,
      speechDetected: false,
      notice: null,
    });
    this.publishEvent(
      "voice_stopped",
      "Voice Engine Stopped",
      "Voice engine interaction has been stopped.",
      "info",
      "stopped",
      { session_id: this.sessionId, conversation_id: this.conversationId }
    );
  }

  /**
   * Mic button behaviour:
   * - not running → start voice mode
   * - listening → send what was said now (no need to wait for the silence timeout)
   * - speaking → interrupt the reply and listen again immediately
   * - anything else → stop voice mode
   */
  async toggle(): Promise<void> {
    if (!this.running) {
      await this.start();
      return;
    }

    const phase = this.state.phase;
    if (phase === "listening") {
      this.finishRecording();
      return;
    }
    if (phase === "speaking" || phase === "converting_to_speech") {
      this.interrupt();
      return;
    }
    await this.stop();
  }

  /** Stop the current spoken reply; the loop then returns to listening. */
  interrupt(): void {
    if (!this.running) return;
    this.speechSynthesis.stop();
  }

  finishRecording(): void {
    if (!this.running || !this.recognitionSession || this.state.phase !== "listening") {
      return;
    }

    this.updateState({ phase: "processing_speech", listening: false, active: true });
    this.setListeningModeActive(false);
    this.recognitionSession.stop();
  }

  private async beginListening(): Promise<void> {
    if (!this.running || this.stopRequested) {
      return;
    }

    this.clearRestartTimer();
    this.stopRecognition();
    this.paused = false;

    // Keep the UI in "starting" until the recorder confirms that capture began.
    this.updateState({ phase: "starting", listening: false, active: false, speechDetected: false });

    const sessionGeneration = ++this.recognitionGeneration;
    const isCurrent = () =>
      this.recognitionGeneration === sessionGeneration && this.running && !this.stopRequested;

    const session = this.speechRecognition.createSession({
      onStart: () => {
        if (!isCurrent() || this.paused) return;
        this.updateState({
          phase: "listening",
          listening: true,
          active: false,
          error: null,
          speechDetected: false,
        });
        this.setMicrophoneActive(true);
        this.setListeningModeActive(true);
      },
      onAudioStart: () => {
        if (!isCurrent()) return;
        this.publishEvent(
          "voice_audio_start",
          "Microphone Audio Capturing",
          "Microphone audio track is actively delivering audio stream.",
          "info",
          "running",
          { session_id: this.sessionId, conversation_id: this.conversationId }
        );
      },
      onSpeechStart: () => {
        if (!isCurrent() || this.state.phase !== "listening") return;
        this.consecutiveNoSpeechErrors = 0;
        this.updateState({ speechDetected: true, notice: null });
        this.publishEvent(
          "voice_speech_detected",
          "Speech Detected",
          "Voice activity detected — recording your request.",
          "info",
          "running",
          { session_id: this.sessionId, conversation_id: this.conversationId }
        );
      },
      onEnd: () => {
        if (this.recognitionGeneration === sessionGeneration) {
          this.recognitionSession = null;
        }
      },
      onUnderstanding: () => {
        if (!isCurrent()) return;
        this.setListeningModeActive(false);
        this.updateState({
          phase: "processing_speech",
          listening: false,
          active: true,
          speechDetected: false,
        });
      },
      onInterimResult: (transcript, metadata) => {
        if (!isCurrent() || this.paused || this.state.phase !== "listening") return;
        const normalizedTranscript = normalizeTranscript(transcript);
        if (!normalizedTranscript) return;
        this.updateDetectedLanguage(metadata?.language || this.settings.language);
        this.updateState({ transcript: normalizedTranscript });
      },
      onResult: (transcript, isFinal, metadata) => {
        if (!isCurrent() || this.paused) return;
        this.consecutiveNoSpeechErrors = 0;
        this.consecutiveTransientFailures = 0;
        void this.handleRecognitionResult(transcript, isFinal, metadata?.language);
      },
      onError: (message, rawErrorType) => {
        if (!isCurrent() || this.paused) return;

        const err = message.toLowerCase();
        if (err.includes("aborted")) return;

        const isNoSpeech =
          rawErrorType === "no-speech" || err.includes("no speech") || err.includes("no-speech");
        if (isNoSpeech) {
          this.consecutiveNoSpeechErrors += 1;
          this.publishEvent(
            "voice_no_speech",
            "No Speech Detected",
            "Microphone is listening, but no words were recognized.",
            "warning",
            "running",
            { consecutive: this.consecutiveNoSpeechErrors }
          );
          this.updateState({
            notice:
              this.consecutiveNoSpeechErrors >= 3
                ? "I can't hear you clearly — check your microphone or speak a little louder."
                : null,
          });
          this.scheduleRestartListening(NO_SPEECH_RESTART_MS);
          return;
        }

        if (rawErrorType === "not-allowed" || rawErrorType === "audio-capture") {
          void this.handleError(message, { reason: "microphone", raw_error: rawErrorType });
          return;
        }

        // Backend busy / network blip: keep voice mode alive and retry.
        this.consecutiveTransientFailures += 1;
        if (this.consecutiveTransientFailures >= MAX_TRANSIENT_FAILURES) {
          void this.handleError(message, { reason: "local_voice_engine", raw_error: rawErrorType });
          return;
        }
        this.publishEvent("voice_retry", "Voice Retry", message, "warning", "running", {
          attempt: this.consecutiveTransientFailures,
          raw_error: rawErrorType,
        });
        this.updateState({ notice: `${message} Retrying…` });
        this.scheduleRestartListening(TRANSIENT_RETRY_DELAY_MS);
      },
    });

    if (!session) {
      // A previous recording is still being transcribed; try again shortly.
      this.consecutiveTransientFailures += 1;
      if (this.consecutiveTransientFailures >= MAX_TRANSIENT_FAILURES + 2) {
        await this.handleError("Unable to start local audio recording.", {
          reason: "session_unavailable",
        });
        return;
      }
      this.scheduleRestartListening(300);
      return;
    }

    this.recognitionSession = session;

    try {
      session.start();
    } catch (error) {
      await this.handleError(
        error instanceof Error ? error.message : "Failed to start voice listening.",
        { reason: "start_failure" }
      );
    }
  }

  private stopRecognition(): void {
    if (!this.recognitionSession) {
      return;
    }

    try {
      this.recognitionSession.abort();
    } catch {
      console.warn("[Voice] Failed to release the active recording session.");
    }

    this.recognitionSession = null;
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) {
      window.clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private scheduleRestartListening(delayMs = 350): void {
    if (!this.running || this.stopRequested || this.paused) {
      return;
    }

    this.clearRestartTimer();
    this.restartTimer = window.setTimeout(() => {
      this.restartTimer = null;
      if (!this.running || this.stopRequested || this.paused) {
        return;
      }
      void this.beginListening();
    }, delayMs);
  }

  private async handleRecognitionResult(
    transcript: string,
    isFinal: boolean,
    detectedLanguage?: string
  ): Promise<void> {
    if (!this.running || this.stopRequested) {
      return;
    }

    const normalizedTranscript = normalizeTranscript(transcript);
    if (!normalizedTranscript) {
      return;
    }

    this.updateDetectedLanguage(detectedLanguage || this.settings.language);
    this.updateState({
      transcript: normalizedTranscript,
      phase: isFinal ? "understanding" : "listening",
      active: true,
      listening: !isFinal,
    });

    if (!isFinal) {
      return;
    }

    if (!isMeaningfulTranscript(normalizedTranscript)) {
      this.scheduleRestartListening(NO_SPEECH_RESTART_MS);
      return;
    }

    this.publishEvent(
      "voice_speech_recognized",
      "Speech Recognized",
      `Recognized speech: "${normalizedTranscript}"`,
      "info",
      "running",
      {
        transcript: normalizedTranscript,
        session_id: this.sessionId,
        conversation_id: this.conversationId,
      }
    );
    await this.handleSpokenCommand(normalizedTranscript);
  }

  private async handleSpokenCommand(transcript: string): Promise<void> {
    const rawTranscript = normalizeTranscript(transcript);
    if (!rawTranscript) {
      return;
    }

    // Strip optional wake word prefix ("Aether, open youtube" / "Hey Aether, …").
    const cleanedTranscript =
      rawTranscript.replace(/^(?:(?:hey|hi|ok|okay)\s+)?(?:aether|ether|either)[,:.!\s]*/i, "").trim() ||
      rawTranscript;

    if (isStopPhrase(cleanedTranscript)) {
      await this.stop();
      return;
    }

    this.setListeningModeActive(false);

    const languageCode = this.activeLanguage.code;
    const queryLanguage = {
      name: languageCode,
      code: languageCode === "hi" ? "hi-IN" : languageCode === "en" ? "en-US" : languageCode,
    };
    this.updateDetectedLanguage(languageCode, true);

    this.streamedResponse = "";
    this.updateState({
      phase: "understanding",
      transcript: cleanedTranscript,
      response: "",
      listening: false,
      active: true,
      speaking: false,
      notice: null,
      detectedLanguage: queryLanguage.name,
      detectedLanguageCode: queryLanguage.code,
    });
    this.publishEvent(
      "voice_processing_speech",
      "Processing Speech",
      "Speech input is being prepared for the chatbot.",
      "info",
      "running",
      {
        transcript: cleanedTranscript,
        detected_language: queryLanguage.name,
        detected_language_code: queryLanguage.code,
        session_id: this.sessionId,
        conversation_id: this.conversationId,
      }
    );

    this.pauseRecognition();

    try {
      let response: string | null;
      const command = await executeLocalVoiceCommand(cleanedTranscript).catch((error: unknown) => {
        // The command endpoint is an optimisation — fall through to chat if it fails.
        console.warn("[Voice] Local command check failed; sending to chat instead.", error);
        return { handled: false, message: "", action_type: null };
      });

      if (command.handled) {
        this.updateState({ phase: "executing" });
        response = command.message;
        this.chatTransport.addLocalResponse?.(cleanedTranscript, command.message);
      } else {
        this.updateState({ phase: "sending_to_chatbot" });
        this.publishEvent(
          "voice_sending_to_chatbot",
          "Sending to Chatbot",
          "User speech is being routed through the AI chat pipeline.",
          "info",
          "running",
          {
            transcript: cleanedTranscript,
            detected_language: queryLanguage.name,
            detected_language_code: queryLanguage.code,
            session_id: this.sessionId,
            conversation_id: this.conversationId,
          }
        );

        // Voice shares the text chat's conversation so follow-ups work across both.
        response = await this.chatTransport.sendMessage(cleanedTranscript, {
          source: "voice",
          onDelta: (delta, accumulated) => {
            if (delta && !this.state.phase.startsWith("receiving")) {
              this.updateState({ phase: "receiving_ai_response" });
              this.publishEvent(
                "voice_receiving_ai_response",
                "Receiving AI Response",
                "The chatbot is streaming a spoken answer.",
                "info",
                "running",
                {
                  session_id: this.sessionId,
                  conversation_id: this.conversationId,
                  detected_language: queryLanguage.name,
                  detected_language_code: queryLanguage.code,
                }
              );
            }

            this.streamedResponse = accumulated;
            this.updateState({ response: accumulated });
          },
        });
      }

      if (!this.running || this.stopRequested) {
        return;
      }

      const finalResponse = response ?? this.streamedResponse;
      if (!finalResponse.trim()) {
        this.updateState({ phase: "completed", listening: false, active: false, speaking: false });
        this.publishEvent(
          "voice_completed",
          "Playback Completed",
          "No speech response was generated.",
          "info",
          "complete",
          { session_id: this.sessionId, conversation_id: this.conversationId }
        );
        if (this.settings.autoRestart && this.settings.continuousListening) {
          await this.restartListeningLoop();
        }
        return;
      }

      const spokenText = prepareSpeechText(finalResponse);

      this.updateState({
        phase: "converting_to_speech",
        response: finalResponse,
        speaking: false,
        detectedLanguage: queryLanguage.name,
        detectedLanguageCode: queryLanguage.code,
      });
      this.publishEvent(
        "voice_converting_to_speech",
        "Converting Text to Speech",
        "Preparing the AI response for playback.",
        "info",
        "running",
        {
          response_length: finalResponse.length,
          spoken_length: spokenText.length,
          detected_language: queryLanguage.name,
          detected_language_code: queryLanguage.code,
          session_id: this.sessionId,
          conversation_id: this.conversationId,
        }
      );

      this.updateState({ phase: "speaking", speaking: true });
      this.setSpeakingActive(true);

      await this.speechSynthesis.speak(spokenText, {
        language: queryLanguage.code,
        voiceName: this.settings.voiceName,
        rate: this.settings.speechRate,
        pitch: this.settings.speechPitch,
        volume: this.settings.speechVolume,
      });

      this.setSpeakingActive(false);
      if (!this.running || this.stopRequested) {
        return;
      }
      this.updateState({ phase: "completed", listening: false, active: false, speaking: false });
      this.publishEvent(
        "voice_completed",
        "Playback Completed",
        "Voice response playback finished.",
        "info",
        "complete",
        {
          session_id: this.sessionId,
          conversation_id: this.conversationId,
          detected_language: queryLanguage.name,
          detected_language_code: queryLanguage.code,
        }
      );

      if (this.settings.autoRestart && this.settings.continuousListening) {
        await this.restartListeningLoop();
      }
    } catch (error) {
      this.setSpeakingActive(false);
      await this.handleError(error instanceof Error ? error.message : "Voice processing failed.", {
        reason: "conversation_flow",
      });
    }
  }

  private async restartListeningLoop(): Promise<void> {
    if (!this.running || this.stopRequested) {
      return;
    }

    this.paused = false;
    this.updateState({
      phase: "starting",
      response: "",
      listening: false,
      active: false,
      speaking: false,
      speechDetected: false,
    });

    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, RESUME_LISTEN_DELAY_MS);
    });

    if (!this.running || this.stopRequested) {
      return;
    }

    await this.beginListening();
  }

  private pauseRecognition(): void {
    this.paused = true;
    this.clearRestartTimer();
    this.recognitionGeneration += 1;
    this.stopRecognition();
  }

  private async handleError(message: string, details: Record<string, unknown>): Promise<void> {
    this.running = false;
    this.stopRequested = true;
    this.paused = true;
    this.clearRestartTimer();
    this.speechSynthesis.stop();
    this.stopRecognition();
    this.speechRecognition.releaseMicrophone?.();

    this.setSpeakingActive(false);
    this.setListeningModeActive(false);
    this.setMicrophoneActive(false);

    this.updateState({
      phase: "error",
      listening: false,
      active: false,
      speaking: false,
      speechDetected: false,
      notice: null,
      error: message,
    });
    this.publishEvent("voice_error", "Voice Error", message, "error", "error", {
      session_id: this.sessionId,
      conversation_id: this.conversationId,
      ...details,
    });
  }

  private publishEvent(
    eventType: string,
    title: string,
    description: string,
    severity: "info" | "warning" | "error",
    status: string,
    details: Record<string, unknown>
  ): void {
    publishVoiceMonitoringEvent({
      event_id: `voice-${createId()}`,
      event_type: eventType,
      subsystem: "voice",
      severity,
      category: "voice",
      title,
      description,
      status,
      timestamp: Date.now(),
      correlation_id: this.conversationId,
      details,
    });
  }

  private updateState(partialState: Partial<VoiceState>): void {
    this.state = {
      ...this.state,
      ...partialState,
      updatedAt: Date.now(),
    };

    for (const listener of this.listeners) {
      listener({ ...this.state });
    }
  }
}
