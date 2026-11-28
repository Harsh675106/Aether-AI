import { create } from "zustand";

/**
 * Local accounts.
 *
 * The backend issues an opaque session token at sign-up / sign-in. It is kept
 * in localStorage (the desktop app stays signed in across restarts) and added
 * to every request to the Aether API by one fetch interceptor, so existing
 * code (chat, voice, memory, videos…) needs no changes. A 401 from the API
 * signs the app out and shows the sign-in screen again.
 */

const API_URL: string =
  (import.meta as unknown as { env: { VITE_AETHER_API_URL?: string } }).env.VITE_AETHER_API_URL ??
  "http://localhost:8001/api/v1";
const TOKEN_KEY = "aether.auth.token";
const USER_KEY = "aether.auth.user";

export type AuthUser = {
  id: string;
  email: string;
  name: string;
  created_at?: string;
};

export type AuthStatus = "checking" | "signed-out" | "signed-in";

type AuthResponse = { token: string; expires_at: string; user: AuthUser };

interface AuthState {
  status: AuthStatus;
  user: AuthUser | null;
  token: string | null;
  /** Shown on the sign-in screen (e.g. "session expired", backend offline). */
  notice: string | null;
  restore: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (name: string, email: string, password: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** The server rejected the session (expired / revoked). */
  expire: () => void;
}

function readStored(): { token: string | null; user: AuthUser | null } {
  try {
    const token = window.localStorage.getItem(TOKEN_KEY);
    const rawUser = window.localStorage.getItem(USER_KEY);
    return { token, user: rawUser ? (JSON.parse(rawUser) as AuthUser) : null };
  } catch {
    return { token: null, user: null };
  }
}

function persist(token: string | null, user: AuthUser | null): void {
  try {
    if (token && user) {
      window.localStorage.setItem(TOKEN_KEY, token);
      window.localStorage.setItem(USER_KEY, JSON.stringify(user));
    } else {
      window.localStorage.removeItem(TOKEN_KEY);
      window.localStorage.removeItem(USER_KEY);
    }
  } catch {
    /* storage unavailable: the session lasts until the window closes */
  }
}

/** Turn an API error body into a sentence for the form. */
async function errorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: unknown; errors?: unknown };
    if (typeof body.detail === "string" && body.detail !== "Invalid request payload") return body.detail;
    const list = Array.isArray(body.detail) ? body.detail : Array.isArray(body.errors) ? body.errors : [];
    const first = list[0] as { msg?: string } | undefined;
    if (first?.msg) return first.msg.replace(/^Value error, /, "");
  } catch {
    /* not JSON */
  }
  return fallback;
}

const nativeFetch: typeof fetch = (...args) => window.fetch(...args);
let rawFetch: typeof fetch = nativeFetch;

async function postAuth(path: string, body: unknown): Promise<AuthResponse> {
  let response: Response;
  try {
    response = await rawFetch(`${API_URL}/auth/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Aether's backend is not reachable. Make sure it is running, then try again.");
  }
  if (!response.ok) {
    const fallback =
      response.status === 401
        ? "Incorrect email or password."
        : response.status === 409
          ? "An account with this email already exists."
          : response.status === 429
            ? "Too many attempts. Try again in a few minutes."
            : "Something went wrong. Please try again.";
    throw new Error(await errorMessage(response, fallback));
  }
  return (await response.json()) as AuthResponse;
}

const BACKEND_WAIT_MS = 60_000;

/** Resolve once the backend answers its health check (or after a minute). */
async function waitForBackend(timeoutMs = BACKEND_WAIT_MS): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await rawFetch(`${API_URL}/health`, { cache: "no-store" });
      if (response.ok) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return false;
}

const signOutListeners = new Set<() => void>();

/** Run cleanup (close the browser, clear activity…) whenever the user signs out. */
export function onSignOut(listener: () => void): () => void {
  signOutListeners.add(listener);
  return () => signOutListeners.delete(listener);
}

export const useAuthStore = create<AuthState>((set, get) => {
  const signedIn = (data: AuthResponse) => {
    persist(data.token, data.user);
    set({ status: "signed-in", token: data.token, user: data.user, notice: null });
  };

  const clearSession = (notice: string | null) => {
    persist(null, null);
    const wasSignedIn = get().status === "signed-in";
    set({ status: "signed-out", token: null, user: null, notice });
    if (wasSignedIn) signOutListeners.forEach((listener) => listener());
  };

  return {
    status: "checking",
    user: null,
    token: null,
    notice: null,

    restore: async () => {
      // The packaged desktop app starts its backend at launch; give it time
      // to come up before showing sign-in or checking the saved session.
      await waitForBackend();
      const stored = readStored();
      if (!stored.token) {
        set({ status: "signed-out" });
        return;
      }
      try {
        const response = await rawFetch(`${API_URL}/auth/me`, {
          headers: { Accept: "application/json", Authorization: `Bearer ${stored.token}` },
        });
        if (response.status === 401) {
          clearSession("Your session has ended. Please sign in again.");
          return;
        }
        if (!response.ok) throw new Error(String(response.status));
        const user = (await response.json()) as AuthUser;
        persist(stored.token, user);
        set({ status: "signed-in", token: stored.token, user, notice: null });
      } catch {
        // Backend offline: keep the stored session (it is re-checked on the
        // next request) rather than forcing a sign-in the user can't complete.
        if (stored.user) {
          set({ status: "signed-in", token: stored.token, user: stored.user, notice: null });
        } else {
          set({ status: "signed-out", notice: "Aether's backend is not reachable yet." });
        }
      }
    },

    signIn: async (email, password) => {
      signedIn(await postAuth("login", { email, password }));
    },

    signUp: async (name, email, password) => {
      signedIn(await postAuth("signup", { name, email, password }));
    },

    signOut: async () => {
      const token = get().token;
      if (token) {
        try {
          await rawFetch(`${API_URL}/auth/logout`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
          });
        } catch {
          /* offline: the local session is cleared anyway */
        }
      }
      clearSession(null);
    },

    expire: () => clearSession("Your session has ended. Please sign in again."),
  };
});

/** Current session token (for WebSocket URLs, which cannot carry headers). */
export function getAuthToken(): string | null {
  return useAuthStore.getState().token;
}

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

let installed = false;

/**
 * Add the session token to every Aether API request and sign out on 401.
 * Requests to other hosts (Ollama, SearXNG probes, websites) are untouched.
 */
export function installAuthFetch(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const original = window.fetch.bind(window);
  rawFetch = original;

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input);
    const isApi = url.startsWith(API_URL);
    const token = useAuthStore.getState().token;
    let nextInit = init;
    if (isApi && token) {
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (!headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`);
      nextInit = { ...init, headers };
    }
    const response = await original(input, nextInit);
    if (isApi && response.status === 401 && token && !url.startsWith(`${API_URL}/auth/`)) {
      // Expired or revoked session: back to the sign-in screen.
      if (useAuthStore.getState().token === token) useAuthStore.getState().expire();
    }
    return response;
  };
}
