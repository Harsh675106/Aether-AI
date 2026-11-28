import { describe, expect, it } from "vitest";

import type { MonitoringEvent } from "@/types/monitoring";
import { isAlertEvent, severityOf } from "./notificationUtils";

function event(overrides: Partial<MonitoringEvent>): MonitoringEvent {
  return {
    event_id: Math.random().toString(36),
    event_type: "chat.pipeline",
    subsystem: "backend",
    severity: "info",
    category: "conversation",
    title: "Chat response ready",
    description: "",
    status: "running",
    timestamp: Date.now(),
    ...overrides,
  };
}

describe("alerts only for problems and fallbacks", () => {
  it("ignores routine OK / completed events", () => {
    expect(isAlertEvent(event({ severity: "success", status: "complete", event_type: "api.request_completed", title: "GET /health" }))).toBe(false);
    expect(isAlertEvent(event({ severity: "info", status: "complete", title: "Memory lookup completed" }))).toBe(false);
    expect(isAlertEvent(event({ severity: "success", title: "Voice Engine Started" }))).toBe(false);
    expect(isAlertEvent(event({ severity: "info", title: "Chat request received" }))).toBe(false);
    // A user's words in the description never raise an alert.
    expect(isAlertEvent(event({ severity: "info", description: "explain why my build failed" }))).toBe(false);
  });

  it("alerts on errors, warnings and fallbacks", () => {
    expect(isAlertEvent(event({ severity: "error", status: "error", title: "Action click failed" }))).toBe(true);
    expect(isAlertEvent(event({ severity: "warning", title: "Voice Retry" }))).toBe(true);
    expect(isAlertEvent(event({ severity: "info", status: "fallback", title: "Web search failed — answered from the local model" }))).toBe(true);
    expect(isAlertEvent(event({ severity: "info", status: "running", event_type: "search.fallback", title: "Using backup engine" }))).toBe(true);
    expect(isAlertEvent(event({ severity: "info", details: { fallback: true } }))).toBe(true);
    expect(isAlertEvent(event({ severity: "critical" }))).toBe(true);
  });

  it("shows fallbacks as warnings", () => {
    expect(severityOf(event({ severity: "info", status: "fallback", title: "Web search failed" }))).toBe("warning");
    expect(severityOf(event({ severity: "warning", status: "fallback" }))).toBe("warning");
    expect(severityOf(event({ severity: "error" }))).toBe("error");
    expect(severityOf(event({ severity: "success" }))).toBe("success");
    expect(severityOf(event({ severity: "info" }))).toBe("info");
  });
});
