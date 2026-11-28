import { beforeEach, describe, expect, it, vi } from "vitest";

import { AetherVoiceEngine } from "./engine";

class MockMediaRecorder {
  static isTypeSupported = vi.fn(() => true);
  static latestInstance: MockMediaRecorder | null = null;
  state: RecordingState = "inactive";
  mimeType = "audio/webm;codecs=opus";
  ondataavailable: ((event: BlobEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onstop: (() => void) | null = null;

  constructor(_stream: MediaStream, _options?: MediaRecorderOptions) {
    MockMediaRecorder.latestInstance = this;
  }

  start() {
    this.state = "recording";
  }

  emitAudio() {
    this.ondataavailable?.({
      data: new Blob([new Uint8Array(200)], { type: "audio/webm" }),
    } as BlobEvent);
  }

  stop() {
    this.state = "inactive";
    this.emitAudio();
    this.onstop?.();
  }
}

const response = (body: unknown, status = 200) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  }) as Response;

describe("AetherVoiceEngine", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal("MediaRecorder", MockMediaRecorder);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith("/voice/health")) {
          return response({ status: "ready" });
        }
        if (url.endsWith("/voice/transcribe")) {
          return response({ text: "explain machine learning", language: "en" });
        }
        if (url.includes("/voice/execute?")) {
          return response({ handled: false, message: "", action_type: null });
        }
        return response({});
      })
    );
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: {
        getUserMedia: vi.fn(async () => ({
          getTracks: () => [{ stop: vi.fn() }],
        })),
      },
    });
    Object.defineProperty(window, "speechSynthesis", {
      configurable: true,
      value: {
        speak: vi.fn((utterance: SpeechSynthesisUtterance) => {
          queueMicrotask(() => utterance.onend?.(new Event("end") as SpeechSynthesisEvent));
        }),
        cancel: vi.fn(),
        getVoices: vi.fn().mockReturnValue([]),
      },
    });
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      configurable: true,
      value: vi.fn().mockImplementation((text: string) => ({ text })),
    });
  });

  it("records locally, transcribes through FastAPI, and sends the transcript to chat", async () => {
    const sendMessage = vi.fn(async () => "Machine learning is a type of AI.");
    const engine = new AetherVoiceEngine({
      chatTransport: { sendMessage },
    });

    await engine.start();
    await vi.waitFor(() => expect(engine.getState().listening).toBe(true));
    MockMediaRecorder.latestInstance?.emitAudio();
    // Tapping the mic while listening sends the utterance immediately.
    await engine.toggle();

    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith(
        "explain machine learning",
        expect.objectContaining({ source: "voice" })
      )
    );
    expect(engine.getState().transcript).toBe("explain machine learning");
    const transcribeCall = vi
      .mocked(fetch)
      .mock.calls.find(([input]) => String(input).endsWith("/voice/transcribe"));
    expect(transcribeCall).toBeDefined();
    await engine.stop();
  });

  it("keeps listening after a recording with no recognizable speech", async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/voice/health")) {
        return response({ status: "ready" });
      }
      if (url.endsWith("/voice/transcribe")) {
        return response({ text: "", language: "en" });
      }
      return response({});
    });
    const sendMessage = vi.fn();
    const engine = new AetherVoiceEngine({ chatTransport: { sendMessage } });

    await engine.start();
    await vi.waitFor(() => expect(engine.getState().listening).toBe(true));
    MockMediaRecorder.latestInstance?.emitAudio();
    await engine.toggle();

    await vi.waitFor(() => expect(engine.getState().listening).toBe(true), { timeout: 3000 });
    expect(engine.getState().phase).toBe("listening");
    expect(engine.getState().error).toBeNull();
    expect(sendMessage).not.toHaveBeenCalled();
    await engine.stop();
  });

  it("splits long replies into short speech chunks", async () => {
    const { splitTextForSpeech } = await import("./providers");
    const longText = "This is a sentence. ".repeat(40);
    const chunks = splitTextForSpeech(longText);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 190)).toBe(true);
    expect(chunks.join(" ").replace(/\s+/g, " ")).toBe(longText.trim());
  });

  it("reports microphone permission denial and releases the engine", async () => {
    vi.spyOn(navigator.mediaDevices, "getUserMedia").mockRejectedValue(
      new DOMException("Permission denied", "NotAllowedError")
    );
    const engine = new AetherVoiceEngine({
      chatTransport: { sendMessage: vi.fn() },
    });

    await engine.start();

    await vi.waitFor(() => expect(engine.getState().phase).toBe("error"));
    expect(engine.getState().error).toContain("Microphone access is blocked");
  });

  it("cancels a recording without submitting audio", async () => {
    const engine = new AetherVoiceEngine({
      chatTransport: { sendMessage: vi.fn() },
    });

    await engine.start();
    await vi.waitFor(() => expect(engine.getState().listening).toBe(true));
    await engine.stop();

    expect(engine.getState().phase).toBe("completed");
    expect(fetch).not.toHaveBeenCalledWith(
      expect.stringContaining("/voice/transcribe"),
      expect.anything()
    );
  });

  it("initializes with local recording support and an idle state", () => {
    const engine = new AetherVoiceEngine({
      chatTransport: { sendMessage: vi.fn() },
    });

    expect(engine.getState().phase).toBe("idle");
    expect(engine.getState().supported).toBe(true);
    expect(engine.getState().listening).toBe(false);
  });
});
