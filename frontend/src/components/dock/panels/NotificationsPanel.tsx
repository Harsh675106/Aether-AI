import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Bell, BellOff, CheckCircle2, Info, XCircle } from "lucide-react";

import { DockSheet, DockSheetHeader } from "@/components/dock/DockSheet";
import { useMonitoring } from "@/hooks/useMonitoring";
import { useMonitoringStore } from "@/stores/monitoringStore";
import { isAlertEvent, severityOf } from "./notificationUtils";

type Filter = "important" | "all";

const SEVERITY = {
  error: { icon: XCircle, tone: "text-rose-300", ring: "border-rose-400/30 bg-rose-500/10", dot: "bg-rose-400" },
  warning: { icon: AlertTriangle, tone: "text-amber-300", ring: "border-amber-400/30 bg-amber-500/10", dot: "bg-amber-400" },
  success: { icon: CheckCircle2, tone: "text-emerald-300", ring: "border-emerald-400/30 bg-emerald-500/10", dot: "bg-emerald-400" },
  info: { icon: Info, tone: "text-sky-300", ring: "border-sky-400/25 bg-sky-500/10", dot: "bg-sky-400" },
} as const;

function timeAgo(timestamp: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  return `${Math.round(minutes / 60)}h ago`;
}

interface NotificationsPanelProps {
  open: boolean;
  onClose: () => void;
}

export function NotificationsPanel({ open, onClose }: NotificationsPanelProps) {
  const { events } = useMonitoring();
  const lastSeenAt = useMonitoringStore((state) => state.lastSeenAt);
  const markAllSeen = useMonitoringStore((state) => state.markAllSeen);
  const clear = useMonitoringStore((state) => state.clear);
  const [filter, setFilter] = useState<Filter>("important");
  const [, setTick] = useState(0);

  // Mark as read when the panel closes; refresh relative times while open.
  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 15_000);
    return () => {
      window.clearInterval(timer);
      markAllSeen();
    };
  }, [open, markAllSeen]);

  const visible = useMemo(() => {
    const list = filter === "important" ? events.filter(isAlertEvent) : events;
    return [...list].reverse().slice(0, 60);
  }, [events, filter]);

  return (
    <DockSheet open={open} onClose={onClose} accent="amber" size="md" labelledBy="notifications-title" zIndex={86} className="h-[min(80vh,46rem)]">
      <DockSheetHeader
        icon={<Bell className="h-6 w-6" />}
        eyebrow="System alerts"
        title="Notifications"
        titleId="notifications-title"
        subtitle={`${events.filter(isAlertEvent).length} problems · ${events.length} events this session`}
        onClose={onClose}
        actions={
          events.length > 0 ? (
            <button
              type="button"
              onClick={clear}
              className="hidden rounded-full border border-white/10 px-3 py-1.5 text-[10px] uppercase tracking-[0.2em] text-white/55 transition hover:border-rose-300/40 hover:text-rose-100 sm:block"
            >
              Clear all
            </button>
          ) : null
        }
      />

      <div className="flex min-h-0 flex-1 flex-col gap-3 p-5 sm:p-6">
        <div className="flex items-center gap-1.5">
          {(["important", "all"] as Filter[]).map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setFilter(option)}
              className="relative rounded-full px-3 py-1 text-[10px] uppercase tracking-[0.25em] text-white/70"
            >
              {filter === option && (
                <motion.span
                  layoutId="notifications-filter"
                  className="absolute inset-0 rounded-full border border-amber-300/40 bg-amber-400/15"
                  transition={{ type: "spring", stiffness: 400, damping: 30 }}
                />
              )}
              <span className="relative">{option === "important" ? "Alerts" : "Everything"}</span>
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {visible.length === 0 ? (
            <div className="flex h-full min-h-48 flex-col items-center justify-center text-center">
              <motion.div
                animate={{ rotate: [0, -12, 12, -6, 0] }}
                transition={{ repeat: Infinity, repeatDelay: 2.5, duration: 0.8 }}
                className="flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-300/20 bg-amber-400/10 text-amber-200/70"
              >
                <BellOff className="h-7 w-7" />
              </motion.div>
              <p className="mt-4 text-sm text-white/70">{filter === "important" ? "Everything is working" : "All quiet"}</p>
              <p className="mt-1 text-xs text-white/40">
                {filter === "important"
                  ? "You'll only be alerted when something fails, needs attention, or Aether falls back to another option."
                  : "Activity from this session will show up here."}
              </p>
            </div>
          ) : (
            <ul className="flex flex-col gap-2">
              <AnimatePresence initial={false}>
                {visible.map((event, index) => {
                  const severity = SEVERITY[severityOf(event)];
                  const Icon = severity.icon;
                  const unread = event.timestamp > lastSeenAt;
                  return (
                    <motion.li
                      key={event.event_id}
                      layout
                      initial={{ opacity: 0, y: -14, scale: 0.97 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, x: 40 }}
                      transition={{ type: "spring", stiffness: 300, damping: 26, delay: Math.min(index * 0.03, 0.3) }}
                      className="dock-card flex items-start gap-3 px-3.5 py-3"
                    >
                      <div className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border ${severity.ring}`}>
                        <Icon className={`h-4 w-4 ${severity.tone}`} />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <p className="truncate text-sm font-medium text-white/90">{event.title}</p>
                          {unread && <span className={`h-1.5 w-1.5 shrink-0 animate-pulse rounded-full ${severity.dot}`} />}
                        </div>
                        {event.description && (
                          <p className="mt-0.5 line-clamp-2 text-xs leading-5 text-white/50">{event.description}</p>
                        )}
                        <p className="mt-1 text-[10px] uppercase tracking-[0.2em] text-white/30">
                          {event.subsystem} · {timeAgo(event.timestamp)}
                        </p>
                      </div>
                    </motion.li>
                  );
                })}
              </AnimatePresence>
            </ul>
          )}
        </div>
      </div>
    </DockSheet>
  );
}
