import { getAudioLevel } from "@/voice/microphone";

/**
 * Microphone amplitude for avatar animation.
 *
 * This used to open its own getUserMedia stream every time the avatar entered
 * the "listening" state, which fought the voice recorder for the microphone and
 * added start-up latency. It now reads the level published by the voice
 * engine's shared microphone/VAD instead.
 */
export class AvatarAudio {
  private active = false;

  public async startListening(): Promise<void> {
    this.active = true;
  }

  public stopListening(): void {
    this.active = false;
  }

  /** Current input level from 0.0 to 1.0. */
  public getAmplitude(): number {
    if (!this.active) {
      return 0;
    }
    return Math.min(1, Math.max(0, getAudioLevel()));
  }
}
