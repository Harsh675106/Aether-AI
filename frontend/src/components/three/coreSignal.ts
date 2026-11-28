import { AvatarController } from "@/components/avatar/AvatarController";
import type { AvatarState } from "@/components/avatar/AvatarState";
import { getAudioLevel } from "@/voice/microphone";
import type { AetherCore, CoreMode } from "./AetherCore";

const MODE_BY_STATE: Record<AvatarState, CoreMode> = {
  idle: "idle",
  listening: "listening",
  thinking: "thinking",
  speaking: "speaking",
  happy: "success",
  success: "success",
  warning: "warning",
  error: "error",
  sleep: "sleep",
};

export function toCoreMode(state: AvatarState): CoreMode {
  return MODE_BY_STATE[state] ?? "idle";
}

/**
 * Streams the avatar controller (state, gaze, blink, lip-sync) and the live
 * microphone level into an AetherCore. Returns an unsubscribe function.
 */
export function bindCoreToAvatar(core: AetherCore): () => void {
  const controller = AvatarController.getInstance();
  return controller.subscribe((state) => {
    core.setSignal({
      mode: toCoreMode(state.state),
      level: getAudioLevel(),
      mouth: state.mouthOpen,
      eyeX: Math.max(-1, Math.min(1, state.eyeX)),
      eyeY: Math.max(-1, Math.min(1, state.eyeY)),
      blink: state.blink,
    });
  });
}
