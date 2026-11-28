import { create } from "zustand";

import type { MonitoringEvent } from "@/types/monitoring";
import { getAuthToken } from "@/services/auth";
import { subscribeVoiceMonitoringEvents } from "@/voice/monitoring";

const API_BASE = import.meta.env.VITE_AETHER_API_URL ?? "http://localhost:8001/api/v1";
const WS_URL =
  import.meta.env.VITE_AETHER_WS_URL ??
  API_BASE.replace(/^http/, "ws").replace(/\/api\/v1$/, "/api/v1/monitoring/ws");
const MAX_EVENTS = 80;
const RECONNECT_DELAYS_MS = [1500, 3000, 6000, 12000, 20000];

function isDuplicate(last: MonitoringEvent | undefined, incoming: MonitoringEvent): boolean {
  if (!last) return false;
  if (last.event_id === incoming.event_id) return true;
  return (
    last.event_type === incoming.event_type &&
    last.title === incoming.title &&
    last.status === incoming.status &&
    last.description === incoming.description
  );
}

function appendEvent(current: MonitoringEvent[], incoming: MonitoringEvent): MonitoringEvent[] {
  if (isDuplicate(current[current.length - 1], incoming)) {
    return current;
  }
  if (current.some((item) => item.event_id === incoming.event_id)) {
    return current;
  }
  return [...current, incoming].slice(-MAX_EVENTS);
}

const OFFLINE_EVENT: MonitoringEvent = {
  event_id: "monitoring-error",
  event_type: "connection",
  subsystem: "frontend",
  severity: "warning",
  category: "monitoring",
  title: "Monitoring unavailable",
  description: "Unable to connect to the live monitoring stream.",
  status: "error",
  timestamp: Date.now(),
};

interface MonitoringStore {
  events: MonitoringEvent[];
  connected: boolean;
  /** Timestamp of the newest event the user has seen in the notifications panel. */
  lastSeenAt: number;
  push: (event: MonitoringEvent) => void;
  markAllSeen: () => void;
  clear: () => void;
}

export const useMonitoringStore = create<MonitoringStore>((set) => ({
  events: [],
  connected: false,
  lastSeenAt: Date.now(),
  push: (event) => set((state) => ({ events: appendEvent(state.events, event) })),
  markAllSeen: () => set({ lastSeenAt: Date.now() }),
  clear: () => set({ events: [], lastSeenAt: Date.now() }),
}));

// One shared WebSocket for every component that shows monitoring data
// (activity panel, notifications, dock badge), reference-counted.
let subscribers = 0;
let socket: WebSocket | null = null;
let reconnectTimer: number | null = null;
let reconnectAttempt = 0;
let unsubscribeVoice: (() => void) | null = null;

function connect(): void {
  if (socket || typeof WebSocket === "undefined") return;
  // WebSockets can't send headers, so the session token goes in the URL.
  const token = getAuthToken();
  if (!token) return;
  try {
    socket = new WebSocket(`${WS_URL}${WS_URL.includes("?") ? "&" : "?"}token=${encodeURIComponent(token)}`);
  } catch {
    socket = null;
    scheduleReconnect();
    return;
  }

  socket.onopen = () => {
    reconnectAttempt = 0;
    useMonitoringStore.setState({ connected: true });
  };
  socket.onmessage = (message) => {
    try {
      const payload = JSON.parse(message.data);
      if (payload.type === "snapshot") {
        const snapshotEvents = Array.isArray(payload.payload?.events) ? payload.payload.events : [];
        useMonitoringStore.setState((state) => ({
          events: snapshotEvents.length ? snapshotEvents.slice(-MAX_EVENTS) : state.events,
        }));
        return;
      }
      if (payload.type === "event" && payload.payload?.event_id) {
        useMonitoringStore.getState().push(payload.payload as MonitoringEvent);
      }
    } catch {
      // Ignore malformed websocket payloads.
    }
  };
  socket.onerror = () => {
    useMonitoringStore.setState((state) =>
      state.events.length > 0 ? state : { events: [{ ...OFFLINE_EVENT, timestamp: Date.now() }] }
    );
  };
  socket.onclose = () => {
    socket = null;
    useMonitoringStore.setState({ connected: false });
    if (subscribers > 0) scheduleReconnect();
  };
}

function scheduleReconnect(): void {
  if (reconnectTimer !== null || subscribers === 0) return;
  const delay = RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
  reconnectAttempt += 1;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

/** Start (or share) the monitoring connection; returns a release function. */
export function retainMonitoring(): () => void {
  subscribers += 1;
  if (subscribers === 1) {
    connect();
    unsubscribeVoice = subscribeVoiceMonitoringEvents((event) => {
      useMonitoringStore.getState().push(event);
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    subscribers = Math.max(0, subscribers - 1);
    if (subscribers === 0) {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      unsubscribeVoice?.();
      unsubscribeVoice = null;
      const current = socket;
      socket = null;
      if (current) {
        current.onclose = null;
        current.close();
      }
    }
  };
}
