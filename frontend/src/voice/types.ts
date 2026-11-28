import type { MonitoringEvent } from "@/types/monitoring";

export type VoicePhase =
  | "idle"
  | "starting"
  | "listening"
  | "processing_speech"
  | "understanding"
  | "executing"
  | "sending_to_chatbot"
  | "receiving_ai_response"
  | "converting_to_speech"
  | "speaking"
  | "completed"
  | "error";

export type VoiceState = {
  phase: VoicePhase;
  sessionId: string | null;
  correlationId: string | null;
  wakeWord: string;
  transcript: string;
  response: string;
  supported: boolean;
  error: string | null;
  listening: boolean;
  active: boolean;
  speaking: boolean;
  /** VAD heard sustained speech in the current listening window. */
  speechDetected?: boolean;
  /** Non-fatal hint shown in the voice banner (e.g. "Can't hear you"). */
  notice?: string | null;
  detectedLanguage?: string;
  detectedLanguageCode?: string;
  updatedAt: number;
};

export type VoiceChatTransport = {
  sendMessage: (
    content: string,
    options?: {
      conversationId?: string;
      source?: "voice";
      onDelta?: (delta: string, accumulated: string) => void;
    }
  ) => Promise<string | null>;
  addLocalResponse?: (userMessage: string, assistantMessage: string) => void;
};

export type VoiceEngineOptions = {
  chatTransport: VoiceChatTransport;
  wakeWord?: string;
  language?: string;
  speechRate?: number;
  speechPitch?: number;
  speechVolume?: number;
  voiceName?: string | null;
  continuousListening?: boolean;
  autoRestart?: boolean;
  silenceTimeoutMs?: number;
  conversationId?: string;
};

export type VoiceMonitoringDetails = MonitoringEvent;
