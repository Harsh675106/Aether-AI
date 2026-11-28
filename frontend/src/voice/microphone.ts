/**
 * Shared microphone + voice-activity detection (VAD) for Aether.
 *
 * One MediaStream is acquired when voice mode starts and kept alive until voice
 * mode stops. Re-acquiring the microphone for every utterance added several
 * hundred milliseconds of latency per turn and made the UI flicker between
 * "starting" and "listening". The same analyser also feeds the live input level
 * used by the avatar and the chat level meter, so nothing else needs to open a
 * second capture stream.
 */

type LevelListener = (level: number) => void;

let currentLevel = 0;
const levelListeners = new Set<LevelListener>();

/** Normalised (0..1) microphone level, updated ~20 times per second while listening. */
export function getAudioLevel(): number {
  return currentLevel;
}

export function subscribeAudioLevel(listener: LevelListener): () => void {
  levelListeners.add(listener);
  return () => {
    levelListeners.delete(listener);
  };
}

function publishAudioLevel(level: number): void {
  currentLevel = level;
  for (const listener of levelListeners) {
    listener(level);
  }
}

export const MICROPHONE_CONSTRAINTS: MediaTrackConstraints = {
  channelCount: 1,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

class MicrophoneHub {
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private samples: Float32Array<ArrayBuffer> | null = null;
  private acquiring: Promise<MediaStream> | null = null;

  async acquire(): Promise<MediaStream> {
    if (this.stream && this.isLive(this.stream)) {
      void this.context?.resume().catch(() => undefined);
      return this.stream;
    }
    if (this.acquiring) {
      return this.acquiring;
    }

    this.acquiring = (async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: MICROPHONE_CONSTRAINTS });
      this.stream = stream;
      this.setupAnalyser(stream);
      return stream;
    })();

    try {
      return await this.acquiring;
    } finally {
      this.acquiring = null;
    }
  }

  /** True when level metering / VAD is available (Web Audio present). */
  hasAnalyser(): boolean {
    return this.analyser !== null;
  }

  /** Root-mean-square amplitude of the latest audio frame (roughly 0..0.5 for speech). */
  readRms(): number {
    if (!this.analyser || !this.samples) {
      return 0;
    }
    if (this.context?.state === "suspended") {
      void this.context.resume().catch(() => undefined);
    }
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (let index = 0; index < this.samples.length; index += 1) {
      const value = this.samples[index];
      sum += value * value;
    }
    return Math.sqrt(sum / this.samples.length);
  }

  publishLevel(rms: number): void {
    // Speech RMS rarely exceeds ~0.25; scale so normal speech fills the meter.
    publishAudioLevel(Math.min(1, rms * 5.5));
  }

  release(): void {
    publishAudioLevel(0);
    try {
      this.source?.disconnect();
    } catch {
      /* already disconnected */
    }
    this.source = null;
    this.analyser = null;
    this.samples = null;
    if (this.context && this.context.state !== "closed") {
      void this.context.close().catch(() => undefined);
    }
    this.context = null;
    this.stream?.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        /* ignore */
      }
    });
    this.stream = null;
  }

  private isLive(stream: MediaStream): boolean {
    const tracks = stream.getTracks();
    return tracks.length > 0 && tracks.some((track) => track.readyState !== "ended");
  }

  private setupAnalyser(stream: MediaStream): void {
    const AudioContextCtor =
      typeof window !== "undefined"
        ? window.AudioContext ??
          (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
        : undefined;
    if (!AudioContextCtor) {
      return;
    }
    try {
      this.context = new AudioContextCtor();
      this.source = this.context.createMediaStreamSource(stream);
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.15;
      this.source.connect(this.analyser);
      this.samples = new Float32Array(new ArrayBuffer(this.analyser.fftSize * 4));
      void this.context.resume().catch(() => undefined);
    } catch (error) {
      console.warn("[Voice] Web Audio analyser unavailable; falling back to manual stop.", error);
      this.analyser = null;
      this.samples = null;
      this.source = null;
      if (this.context && this.context.state !== "closed") {
        void this.context.close().catch(() => undefined);
      }
      this.context = null;
    }
  }
}

export const microphoneHub = new MicrophoneHub();

export type VoiceActivityCallbacks = {
  /** Fired once when sustained speech is first detected. */
  onSpeechStart: () => void;
  /** Fired when speech was heard and has now been followed by enough silence. */
  onSpeechEnd: () => void;
  /** Fired when nothing has been said for `noSpeechTimeoutMs` (recorder can be recycled). */
  onIdleTimeout: () => void;
  /** Fired when an utterance exceeds `maxUtteranceMs`. */
  onMaxDuration: () => void;
};

export type VoiceActivityOptions = {
  frameMs?: number;
  /** Silence (ms) that ends a short utterance. */
  endSilenceMs?: number;
  /** Silence (ms) that ends a long (> 3s) utterance — people pause more mid-thought. */
  longEndSilenceMs?: number;
  /** Shortest burst (ms) that counts as speech rather than a click or cough. */
  minSpeechMs?: number;
  noSpeechTimeoutMs?: number;
  maxUtteranceMs?: number;
};

/**
 * Energy-based VAD with an adaptive noise floor. Cheap, synchronous, and good
 * enough to decide "the user stopped talking" — Faster-Whisper's own Silero VAD
 * trims the audio precisely on the backend.
 */
export class VoiceActivityDetector {
  private timer: number | null = null;
  private noiseFloor = 0;
  private calibrated = false;
  private framesAbove = 0;
  private speechStartedAt = 0;
  private lastVoiceAt = 0;
  private idleSince = 0;
  private speaking = false;
  private readonly options: Required<VoiceActivityOptions>;

  constructor(
    private readonly callbacks: VoiceActivityCallbacks,
    options: VoiceActivityOptions = {}
  ) {
    this.options = {
      frameMs: options.frameMs ?? 50,
      endSilenceMs: options.endSilenceMs ?? 850,
      longEndSilenceMs: options.longEndSilenceMs ?? 1150,
      minSpeechMs: options.minSpeechMs ?? 220,
      noSpeechTimeoutMs: options.noSpeechTimeoutMs ?? 15_000,
      maxUtteranceMs: options.maxUtteranceMs ?? 20_000,
    };
  }

  get hasSpeech(): boolean {
    return this.speaking;
  }

  start(): void {
    this.stop();
    const now = performance.now();
    this.idleSince = now;
    this.speaking = false;
    this.framesAbove = 0;
    this.timer = window.setInterval(() => this.tick(), this.options.frameMs);
  }

  /** Restart the idle window without discarding the learned noise floor. */
  resetIdle(): void {
    this.idleSince = performance.now();
    this.speaking = false;
    this.framesAbove = 0;
  }

  stop(): void {
    if (this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
  }

  private threshold(): number {
    return Math.min(0.08, Math.max(0.011, this.noiseFloor * 3));
  }

  private tick(): void {
    const rms = microphoneHub.readRms();
    microphoneHub.publishLevel(rms);
    const now = performance.now();

    if (!this.calibrated) {
      this.noiseFloor = rms;
      this.calibrated = true;
      return;
    }

    const threshold = this.threshold();
    const isLoud = rms > threshold;

    if (!this.speaking) {
      if (isLoud) {
        this.framesAbove += 1;
        if (this.framesAbove * this.options.frameMs >= this.options.minSpeechMs) {
          this.speaking = true;
          this.speechStartedAt = now - this.framesAbove * this.options.frameMs;
          this.lastVoiceAt = now;
          this.callbacks.onSpeechStart();
        }
      } else {
        this.framesAbove = 0;
        // Track the room's background noise while nobody is talking.
        this.noiseFloor = this.noiseFloor * 0.92 + rms * 0.08;
        if (now - this.idleSince >= this.options.noSpeechTimeoutMs) {
          this.idleSince = now;
          this.callbacks.onIdleTimeout();
        }
      }
      return;
    }

    // Hysteresis: keep counting speech slightly below the start threshold.
    if (rms > threshold * 0.75) {
      this.lastVoiceAt = now;
    }

    const utteranceMs = now - this.speechStartedAt;
    const silenceMs = now - this.lastVoiceAt;
    const requiredSilence =
      utteranceMs > 3000 ? this.options.longEndSilenceMs : this.options.endSilenceMs;

    if (utteranceMs >= this.options.maxUtteranceMs) {
      this.stop();
      this.callbacks.onMaxDuration();
      return;
    }

    if (silenceMs >= requiredSilence) {
      this.stop();
      this.callbacks.onSpeechEnd();
    }
  }
}
