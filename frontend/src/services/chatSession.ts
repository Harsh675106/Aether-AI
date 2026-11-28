/**
 * One backend conversation per chat session.
 *
 * Text and voice share the session's conversation so follow-ups work across
 * both. A session lasts as long as the app window (sessionStorage survives a
 * page reload but not an app restart); "New chat" starts a fresh one. Durable
 * facts about the user live in long-term memory, not in the conversation.
 */
import { useAuthStore } from "@/services/auth";

const STORAGE_PREFIX = "aether.chat.sessionId";

/** Sessions are per account: switching users never continues another's chat. */
function storageKey(): string {
  return `${STORAGE_PREFIX}.${useAuthStore.getState().user?.id ?? "anonymous"}`;
}

function createSessionId(): string {
  // 36 characters: fits the backend's conversation id column.
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
    const random = (Math.random() * 16) | 0;
    return (char === "x" ? random : (random & 0x3) | 0x8).toString(16);
  });
}

function store(id: string): void {
  try {
    window.sessionStorage.setItem(storageKey(), id);
  } catch {
    /* storage unavailable: the id still lives for this page */
  }
}

const current = new Map<string, string>();

/** The conversation id of the current chat session for the signed-in user. */
export function getChatSessionId(): string {
  const key = storageKey();
  let id = current.get(key) ?? null;
  if (id) return id;
  try {
    id = window.sessionStorage.getItem(key);
  } catch {
    id = null;
  }
  if (!id) {
    id = createSessionId();
    store(id);
  }
  current.set(key, id);
  return id;
}

/** Start a new chat session (e.g. "New chat") and return its id. */
export function startNewChatSession(): string {
  const id = createSessionId();
  current.set(storageKey(), id);
  store(id);
  return id;
}

/** Forget every chat session in this window (after signing out). */
export function resetChatSessions(): void {
  current.clear();
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.sessionStorage.length; index += 1) {
      const key = window.sessionStorage.key(index);
      if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
    }
    keys.forEach((key) => window.sessionStorage.removeItem(key));
  } catch {
    /* storage unavailable */
  }
}
