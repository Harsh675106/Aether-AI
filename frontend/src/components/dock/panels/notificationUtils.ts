import type { MonitoringEvent } from "@/types/monitoring";

export type NotificationSeverity = "error" | "warning" | "success" | "info";

export function severityOf(event: MonitoringEvent): NotificationSeverity {
  const severity = event.severity?.toLowerCase();
  if (severity === "error" || severity === "critical" || event.status?.toLowerCase() === "error") return "error";
  if (severity === "warning") return "warning";
  if (severity === "success") return "success";
  return isAlertEvent(event) ? "warning" : "info";
}

const PROBLEM_SEVERITIES = new Set(["error", "critical", "warning"]);
const PROBLEM_STATUSES = new Set(["error", "failed", "failure", "degraded", "fallback", "timeout", "offline", "unavailable"]);
/** Wording backend/voice events use when something failed and Aether fell back. */
const FALLBACK_WORDS =
  /\b(fallback|fall(?:ing|s)?[\s_-]?back|fell[\s_-]?back|degraded|unavailable|unreachable|offline|timed?[\s_-]?out|timeout|retry(?:ing)?|failed|failure|error)\b/i;

function isFallbackEvent(event: MonitoringEvent): boolean {
  if (event.details && (event.details.fallback === true || event.details.degraded === true)) return true;
  // Only the event's identity, not its free-text description, which can quote
  // user content ("explain why my build failed").
  return FALLBACK_WORDS.test(`${event.event_type ?? ""} ${event.title ?? ""}`.replace(/[._]/g, " "));
}

/**
 * Alerts are for problems only: errors, warnings, and fallbacks (search
 * failed → local model, automation offline → native open, voice retries…).
 * Routine "OK"/completed events never raise an alert; they stay visible
 * under "Everything" and in the activity panel.
 */
export function isAlertEvent(event: MonitoringEvent): boolean {
  const severity = event.severity?.toLowerCase() ?? "";
  const status = event.status?.toLowerCase() ?? "";
  if (PROBLEM_SEVERITIES.has(severity) || PROBLEM_STATUSES.has(status)) return true;
  if (severity === "success" || status === "complete" || status === "completed" || status === "ok") return false;
  return isFallbackEvent(event);
}
