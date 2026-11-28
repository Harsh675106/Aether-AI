/** Window event that toggles voice mode (fired by the 3D core and shortcuts). */
export const TOGGLE_VOICE_EVENT = "aether:toggle-voice";

/** Window event that sends text to the chat as if the user typed it. */
export const SEND_MESSAGE_EVENT = "aether:send-message";

export function sendToAether(text: string): void {
  window.dispatchEvent(new CustomEvent<{ text: string }>(SEND_MESSAGE_EVENT, { detail: { text } }));
}
