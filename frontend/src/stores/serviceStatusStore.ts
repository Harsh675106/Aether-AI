import { create } from "zustand";

const API_URL = import.meta.env.VITE_AETHER_API_URL ?? "http://localhost:8001/api/v1";
const OLLAMA_URL = import.meta.env.VITE_OLLAMA_URL ?? "http://127.0.0.1:11434";
const SEARXNG_URL = import.meta.env.VITE_SEARXNG_URL ?? "http://127.0.0.1:8080";
const CHECK_TIMEOUT_MS = 2500;

export type ServiceId = "core" | "api" | "llm" | "voice" | "search";
export type ServiceState = "pending" | "ok" | "warn" | "fail";

export interface ServiceStatus {
  id: ServiceId;
  label: string;
  state: ServiceState;
  detail: string;
}

const DEFINITIONS: Array<Pick<ServiceStatus, "id" | "label">> = [
  { id: "core", label: "Neural core" },
  { id: "api", label: "Backend API" },
  { id: "llm", label: "Language model · Ollama" },
  { id: "voice", label: "Voice engine · Whisper" },
  { id: "search", label: "Live web search · SearXNG" },
];

async function withTimeout<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
  try {
    return await run(controller.signal);
  } finally {
    window.clearTimeout(timer);
  }
}

/** Resolves when the host answers at all (CORS-opaque responses still count). */
async function reachable(url: string): Promise<boolean> {
  try {
    await withTimeout((signal) => fetch(url, { mode: "no-cors", cache: "no-store", signal }));
    return true;
  } catch {
    return false;
  }
}

async function checkService(id: ServiceId): Promise<Pick<ServiceStatus, "state" | "detail">> {
  switch (id) {
    case "core":
      return { state: "ok", detail: "online" };
    case "api": {
      try {
        const response = await withTimeout((signal) => fetch(`${API_URL}/health`, { signal }));
        return response.ok
          ? { state: "ok", detail: "online" }
          : { state: "fail", detail: `HTTP ${response.status}` };
      } catch {
        return { state: "fail", detail: "offline" };
      }
    }
    case "llm":
      return (await reachable(`${OLLAMA_URL}/api/version`))
        ? { state: "ok", detail: "online" }
        : { state: "fail", detail: "offline — run `ollama serve`" };
    case "voice": {
      try {
        const response = await withTimeout((signal) => fetch(`${API_URL}/voice/health`, { signal }));
        if (!response.ok) return { state: "fail", detail: `HTTP ${response.status}` };
        const body = (await response.json()) as { status?: string };
        if (body.status === "ready") return { state: "ok", detail: "ready" };
        if (body.status === "loading") return { state: "warn", detail: "warming up" };
        return { state: "fail", detail: "model failed to load" };
      } catch {
        return { state: "fail", detail: "offline" };
      }
    }
    case "search":
      return (await reachable(`${SEARXNG_URL}/healthz`))
        ? { state: "ok", detail: "online" }
        : { state: "warn", detail: "offline — answers use local knowledge" };
  }
}

interface ServiceStatusStore {
  services: ServiceStatus[];
  lastChecked: number | null;
  checking: boolean;
  refresh: () => Promise<ServiceStatus[]>;
}

export const useServiceStatusStore = create<ServiceStatusStore>((set, get) => ({
  services: DEFINITIONS.map((definition) => ({ ...definition, state: "pending", detail: "checking" })),
  lastChecked: null,
  checking: false,
  refresh: async () => {
    if (get().checking) {
      return get().services;
    }
    set({ checking: true });
    await Promise.all(
      DEFINITIONS.map(async (definition) => {
        const result = await checkService(definition.id);
        set((state) => ({
          services: state.services.map((service) =>
            service.id === definition.id ? { ...service, ...result } : service
          ),
        }));
      })
    );
    set({ checking: false, lastChecked: Date.now() });
    return get().services;
  },
}));
