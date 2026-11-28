import { Fragment, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  CheckCircle2,
  ChevronRight,
  Compass,
  Cpu,
  Globe,
  Image as ImageIcon,
  MessageSquare,
  Mic,
  Server,
  Video,
  Volume2,
  Waves,
} from "lucide-react";

import { LivePanelFx, type LiveFxMode } from "@/components/aether/LivePanelFx";
import { AnimatedCount } from "@/components/chat/ChatParts";
import { isAlertEvent, severityOf } from "@/components/dock/panels/notificationUtils";
import { useMonitoring } from "@/hooks/useMonitoring";
import { useSmartScroll } from "@/hooks/useSmartScroll";
import type { MonitoringEvent } from "@/types/monitoring";

function getEventTone(event: MonitoringEvent) {
  const isImage = event.subsystem === "images" || event.category === "image";
  const isVoice = event.subsystem === "voice" || event.category === "voice";

  if (isImage) {
    if (event.severity === "error" || event.event_type.includes("error")) {
      return {
        dot: "bg-rose-500",
        text: "text-rose-300",
        glow: "shadow-[0_0_18px_rgba(244,63,94,0.55)]",
        label: "IMAGE ERROR",
        icon: <AlertTriangle className="h-3 w-3 inline text-rose-300" />,
        badgeStyle: "border-rose-500/30 bg-rose-500/10 text-rose-200",
      };
    }

    return {
      dot: "bg-cyan-400",
      text: "text-cyan-200",
      glow: "shadow-[0_0_18px_rgba(56,189,248,0.55)]",
      label: "IMAGE",
      icon: <ImageIcon className="h-3 w-3 inline text-cyan-200" />,
      badgeStyle: "border-cyan-400/30 bg-cyan-500/10 text-cyan-100",
    };
  }

  if (isVoice) {
    const type = event.event_type;

    if (type.includes("error") || event.severity === "error") {
      return {
        dot: "bg-rose-500",
        text: "text-rose-400",
        glow: "shadow-[0_0_18px_rgba(244,63,94,0.6)]",
        label: "VOICE ERROR",
        icon: <AlertTriangle className="h-3 w-3 inline text-rose-400" />,
        badgeStyle: "border-rose-500/30 bg-rose-500/10 text-rose-300",
      };
    }

    if (type.includes("speaking") || type.includes("converting")) {
      return {
        dot: "bg-purple-400",
        text: "text-purple-300",
        glow: "shadow-[0_0_18px_rgba(192,132,252,0.6)]",
        label: "SPEAKING",
        icon: <Volume2 className="h-3 w-3 inline text-purple-300" />,
        badgeStyle: "border-purple-400/30 bg-purple-500/10 text-purple-300",
      };
    }

    if (
      type.includes("processing") ||
      type.includes("sending") ||
      type.includes("receiving") ||
      type.includes("recognized")
    ) {
      return {
        dot: "bg-amber-400",
        text: "text-amber-300",
        glow: "shadow-[0_0_18px_rgba(245,158,11,0.6)]",
        label: "PROCESSING",
        icon: <Cpu className="h-3 w-3 inline text-amber-300" />,
        badgeStyle: "border-amber-400/30 bg-amber-500/10 text-amber-300",
      };
    }

    if (
      type.includes("listening") ||
      type.includes("wake_word") ||
      type.includes("microphone") ||
      type.includes("started")
    ) {
      return {
        dot: "bg-cyan-400",
        text: "text-cyan-300",
        glow: "shadow-[0_0_18px_rgba(56,189,248,0.6)]",
        label: "LISTENING",
        icon: <Mic className="h-3 w-3 inline text-cyan-300" />,
        badgeStyle: "border-cyan-400/30 bg-cyan-500/10 text-cyan-300",
      };
    }

    return {
      dot: "bg-emerald-400",
      text: "text-emerald-300",
      glow: "shadow-[0_0_18px_rgba(52,211,153,0.6)]",
      label: "COMPLETED",
      icon: <CheckCircle2 className="h-3 w-3 inline text-emerald-300" />,
      badgeStyle: "border-emerald-400/30 bg-emerald-500/10 text-emerald-300",
    };
  }

  if (event.severity === "success") {
    return {
      dot: "bg-emerald-400",
      text: "text-emerald-300",
      glow: "shadow-[0_0_18px_#4ADE80]",
      label: "SUCCESS",
      icon: "✓",
      badgeStyle: "border-emerald-400/20 bg-emerald-400/10 text-emerald-200",
    };
  }

  if (event.severity === "warning") {
    return {
      dot: "bg-orange-400",
      text: "text-orange-300",
      glow: "shadow-[0_0_18px_#FB923C]",
      label: "WARNING",
      icon: "⚡",
      badgeStyle: "border-orange-400/20 bg-orange-400/10 text-orange-200",
    };
  }

  return {
    dot: "bg-cyan-400",
    text: "text-cyan-300",
    glow: "shadow-[0_0_18px_#5EEBFF]",
    label: "INFO",
    icon: "◉",
    badgeStyle: "border-cyan-400/20 bg-cyan-400/10 text-cyan-200",
  };
}

const FILTERS: Array<{ id: string; label: string; match: (event: MonitoringEvent) => boolean }> = [
  { id: "all", label: "All", match: () => true },
  { id: "voice", label: "Voice", match: (event) => event.subsystem === "voice" || event.category === "voice" },
  { id: "chat", label: "Chat", match: (event) => ["chat", "backend", "api"].includes(event.subsystem) },
  {
    id: "web",
    label: "Web",
    match: (event) => ["web", "images", "videos"].includes(event.subsystem) || ["search", "image"].includes(event.category),
  },
  { id: "browser", label: "Browser", match: (event) => event.subsystem === "browser" || event.category === "browser" },
  { id: "alerts", label: "Alerts", match: isAlertEvent },
];

const SUBSYSTEM_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  voice: Mic,
  chat: MessageSquare,
  web: Globe,
  images: ImageIcon,
  videos: Video,
  browser: Compass,
  backend: Server,
  api: Server,
};

const SPARK_BUCKETS = 12;
const SPARK_BUCKET_MS = 10_000;
const NEW_EVENT_MS = 3_000;

function formatDetail(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return value.length > 80 ? `${value.slice(0, 80)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    const json = JSON.stringify(value);
    return json.length > 80 ? `${json.slice(0, 80)}…` : json;
  } catch {
    return "…";
  }
}

/** Heartbeat line whose speed follows the event rate. */
function Ekg({ speed, className = "" }: { speed: string; className?: string }) {
  return (
    <svg
      viewBox="0 0 110 24"
      className={`activity-ekg ${className}`}
      style={{ ["--ekg-speed" as string]: speed }}
      aria-hidden="true"
    >
      <path
        d="M0 12 H30 L36 4 L42 20 L48 8 L52 12 H70 L74 9 L78 15 L82 12 H110"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

interface MonitorPanelProps {
  /** When true, the panel shrinks to a slim "Activity" tab. */
  collapsed?: boolean;
  onToggle?: () => void;
  className?: string;
}

export function MonitorPanel({ collapsed = false, onToggle, className = "" }: MonitorPanelProps = {}) {
  const { events } = useMonitoring();
  const [filter, setFilter] = useState("all");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const seenWhileCollapsed = useRef(events.length);

  // Re-evaluate time-based stats a few times a minute.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    setNow(Date.now());
  }, [events.length]);
  useEffect(() => {
    if (!collapsed) seenWhileCollapsed.current = events.length;
  }, [collapsed, events.length]);

  const activeFilter = FILTERS.find((item) => item.id === filter) ?? FILTERS[0];
  const visibleEvents = useMemo(() => events.filter(activeFilter.match), [events, activeFilter]);
  const counts = useMemo(
    () => Object.fromEntries(FILTERS.map((item) => [item.id, events.filter(item.match).length])),
    [events]
  );

  const perMinute = events.filter((event) => now - event.timestamp < 60_000).length;
  const alerts = events.filter(isAlertEvent).length;
  const buckets = useMemo(() => {
    const values = new Array(SPARK_BUCKETS).fill(0) as number[];
    for (const event of events) {
      const age = now - event.timestamp;
      if (age < 0 || age >= SPARK_BUCKETS * SPARK_BUCKET_MS) continue;
      values[SPARK_BUCKETS - 1 - Math.floor(age / SPARK_BUCKET_MS)] += 1;
    }
    return values;
  }, [events, now]);
  const bucketMax = Math.max(1, ...buckets);
  const ekgSpeed = perMinute > 20 ? "0.9s" : perMinute > 5 ? "1.6s" : perMinute > 0 ? "2.6s" : "4.5s";

  const latest = events[events.length - 1];
  const fxMode: LiveFxMode =
    latest && severityOf(latest) === "error" && now - latest.timestamp < 15_000
      ? "error"
      : latest && now - latest.timestamp < 4_000
        ? "busy"
        : "idle";

  const { containerRef, handleScroll, scrollToBottom, isAtBottom } = useSmartScroll<HTMLDivElement>(
    [visibleEvents],
    { threshold: 60 }
  );

  if (collapsed) {
    const tone = latest ? getEventTone(latest) : null;
    const unseen = Math.max(0, events.length - seenWhileCollapsed.current);
    return (
      <motion.button
        type="button"
        onClick={onToggle}
        initial={{ opacity: 0, x: 24, scale: 0.9 }}
        animate={{ opacity: 1, x: 0, scale: 1 }}
        whileHover={{ x: -4, scale: 1.04 }}
        whileTap={{ scale: 0.95 }}
        transition={{ type: "spring", stiffness: 320, damping: 22 }}
        className={`aether-panel pointer-events-auto relative z-30 flex w-12 flex-col items-center gap-3 overflow-hidden rounded-[1.5rem] py-4 text-sky-100/80 transition-colors hover:text-white ${className}`}
        title="Show live activity"
        aria-label="Show live activity"
      >
        <LivePanelFx mode={fxMode} pulseKey={latest?.event_id ?? null} aurora={false} />
        <Waves className="relative h-4 w-4 text-cyan-300" />
        <span className="relative text-[10px] uppercase tracking-[0.35em] [writing-mode:vertical-rl]">Activity</span>
        <Ekg speed={ekgSpeed} className="relative h-3 w-8 rotate-90 text-cyan-300/80" />
        <AnimatePresence>
          {unseen > 0 && (
            <motion.span
              key={unseen}
              initial={{ scale: 0 }}
              animate={{ scale: 1 }}
              exit={{ scale: 0 }}
              transition={{ type: "spring", stiffness: 600, damping: 18 }}
              className="relative min-w-[20px] rounded-full bg-cyan-400 px-1 text-center text-[9px] font-bold text-slate-950 shadow-[0_0_10px_rgba(34,211,238,0.8)]"
            >
              {unseen > 99 ? "99+" : unseen}
            </motion.span>
          )}
        </AnimatePresence>
        {!unseen && tone && <span className={`relative h-2 w-2 rounded-full ${tone.dot} ${tone.glow}`} />}
      </motion.button>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, x: 40, rotateY: -8 }}
      animate={{ opacity: 1, x: 0, rotateY: 0 }}
      transition={{ type: "spring", stiffness: 120, damping: 20 }}
      className={`monitor-panel aether-panel pointer-events-auto relative z-30 overflow-hidden rounded-[2rem] ${className}`}
    >
      <LivePanelFx mode={fxMode} pulseKey={latest?.event_id ?? null} />

      <div className="relative z-10 flex h-full flex-col p-4">
        {/* Header */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <div className="relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-300/25 bg-gradient-to-br from-cyan-400/20 to-sky-600/5 text-cyan-200">
              <span className="absolute -inset-1 rounded-[0.9rem] border border-dashed border-cyan-300/30 [animation:dock-border-spin-plain_12s_linear_infinite]" />
              <Activity className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <p className="aether-label">Aether live</p>
              <h2 className="chat-title-shine mt-0.5 text-base font-semibold">Activity</h2>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-emerald-400/10 px-2.5 py-1 text-[10px] uppercase tracking-[0.24em] text-emerald-200">
              <Ekg speed={ekgSpeed} className="h-3 w-9 text-emerald-300" />
              Live
            </div>
            {onToggle && (
              <motion.button
                type="button"
                onClick={onToggle}
                whileHover={{ x: 3 }}
                whileTap={{ scale: 0.85 }}
                className="flex h-7 w-7 items-center justify-center rounded-full border border-white/10 text-sky-100/70 transition-colors hover:border-cyan-300/40 hover:text-white"
                title="Collapse activity panel"
                aria-label="Collapse activity panel"
              >
                <ChevronRight className="h-4 w-4" />
              </motion.button>
            )}
          </div>
        </div>

        {/* Stats + sparkline */}
        <div className="mt-4 grid grid-cols-3 gap-2">
          {[
            { label: "Per min", value: perMinute, tone: "text-cyan-200" },
            { label: "Alerts", value: alerts, tone: alerts ? "text-amber-200" : "text-white/80" },
            { label: "Total", value: events.length, tone: "text-white/90" },
          ].map((stat, index) => (
            <motion.div
              key={stat.label}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.2 + index * 0.08 }}
              className="rounded-xl border border-white/[0.07] bg-white/[0.03] px-2.5 py-2"
            >
              <div className="text-[9px] uppercase tracking-[0.28em] text-white/40">{stat.label}</div>
              <AnimatedCount value={stat.value} className={`mt-0.5 block font-mono text-lg font-semibold ${stat.tone}`} />
            </motion.div>
          ))}
        </div>
        <div className="mt-2 flex h-9 items-end gap-[3px] rounded-xl border border-white/[0.06] bg-black/15 px-2 pb-1.5 pt-2" title="Events over the last 2 minutes">
          {buckets.map((value, index) => (
            <motion.span
              key={index}
              className={`flex-1 rounded-sm ${index === SPARK_BUCKETS - 1 ? "bg-cyan-300 shadow-[0_0_8px_#22d3ee]" : "bg-cyan-400/45"}`}
              animate={{ height: `${Math.max(8, (value / bucketMax) * 100)}%`, opacity: value ? 1 : 0.35 }}
              transition={{ type: "spring", stiffness: 220, damping: 20 }}
            />
          ))}
        </div>

        {/* Filters */}
        <div className="mt-3 flex flex-wrap gap-1 border-b border-white/10 pb-3">
          {FILTERS.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setFilter(item.id)}
              className={`relative rounded-full px-2.5 py-1 text-[10px] uppercase tracking-[0.18em] transition-colors ${
                filter === item.id ? "text-white" : "text-white/50 hover:text-white/80"
              }`}
            >
              {filter === item.id && (
                <motion.span
                  layoutId="activity-filter"
                  className="absolute inset-0 rounded-full border border-cyan-300/40 bg-cyan-400/15 shadow-[0_0_12px_rgba(34,211,238,0.25)]"
                  transition={{ type: "spring", stiffness: 420, damping: 32 }}
                />
              )}
              <span className="relative">
                {item.label}
                {counts[item.id] ? <span className="ml-1 text-white/40">{counts[item.id]}</span> : null}
              </span>
            </button>
          ))}
        </div>

        {/* Timeline */}
        <div className="relative mt-3 min-h-0 flex-1 overflow-hidden">
          {visibleEvents.length > 0 && <div className="activity-rail" />}

          <div
            ref={containerRef}
            onScroll={handleScroll}
            className="h-full min-h-0 overflow-y-auto overflow-x-hidden pr-2 font-mono [&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-cyan-400/50 [&::-webkit-scrollbar-track]:bg-transparent"
          >
            {visibleEvents.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-4">
                <div className="activity-radar" />
                <span className="text-[11px] uppercase tracking-[0.3em] text-cyan-300/80">
                  {filter === "all" ? "Waiting for activity…" : `No ${activeFilter.label.toLowerCase()} activity yet`}
                </span>
              </div>
            ) : (
              <div className="space-y-2.5 pb-10">
                <AnimatePresence initial={false}>
                  {visibleEvents.map((event, index) => {
                    const isLatest = index === visibleEvents.length - 1;
                    const isNew = now - event.timestamp < NEW_EVENT_MS || isLatest;
                    const tone = getEventTone(event);
                    const SubsystemIcon = SUBSYSTEM_ICONS[event.subsystem] ?? Activity;
                    const expanded = expandedId === event.event_id;
                    const detailEntries = Object.entries(event.details ?? {}).slice(0, 6);

                    return (
                      <motion.div
                        key={event.event_id}
                        initial={{ opacity: 0, x: 36, filter: "blur(4px)" }}
                        animate={{ opacity: isLatest ? 1 : 0.85, x: 0, filter: "blur(0px)" }}
                        exit={{ opacity: 0, x: -20 }}
                        transition={{ type: "spring", stiffness: 300, damping: 26 }}
                        className={`relative pl-9 ${isNew ? "activity-row-new" : ""}`}
                      >
                        {/* Timeline node */}
                        <div className={`absolute left-[6px] top-2.5 h-3.5 w-3.5 rounded-full border-2 border-slate-950 ${tone.dot} ${tone.glow}`}>
                          {isLatest && <div className={`absolute inset-0 animate-ping rounded-full ${tone.dot} opacity-50`} />}
                        </div>

                        <button
                          type="button"
                          onClick={() => setExpandedId(expanded ? null : event.event_id)}
                          className="group w-full rounded-xl px-2 py-1 text-left transition-colors hover:bg-white/[0.04]"
                          aria-expanded={expanded}
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[11px] text-white/40">
                              {new Date(event.timestamp).toLocaleTimeString([], {
                                hour: "2-digit",
                                minute: "2-digit",
                                second: "2-digit",
                              })}
                            </span>
                            <span className={`flex items-center gap-1 text-[10px] font-bold tracking-[0.2em] ${tone.text}`}>
                              {tone.icon} {tone.label}
                            </span>
                            <span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-[0.2em] text-cyan-200/70">
                              <SubsystemIcon className="h-3 w-3" />
                              {event.subsystem}
                            </span>
                            <motion.span
                              animate={{ rotate: expanded ? 90 : 0 }}
                              className="ml-auto text-white/30 opacity-0 transition-opacity group-hover:opacity-100"
                            >
                              <ChevronRight className="h-3.5 w-3.5" />
                            </motion.span>
                          </div>
                          <div className="mt-1 flex items-center gap-2 overflow-hidden">
                            <span className={`min-w-0 truncate text-[13px] font-semibold ${isLatest ? "text-white" : "text-white/90"}`}>
                              {event.title}
                            </span>
                            {isLatest && <span className="h-4 w-[2px] shrink-0 animate-pulse bg-cyan-300" />}
                          </div>
                          {event.description && !expanded && (
                            <p className="mt-0.5 line-clamp-2 text-[12px] leading-snug text-white/55">{event.description}</p>
                          )}
                        </button>

                        <AnimatePresence initial={false}>
                          {expanded && (
                            <motion.div
                              initial={{ height: 0, opacity: 0 }}
                              animate={{ height: "auto", opacity: 1 }}
                              exit={{ height: 0, opacity: 0 }}
                              transition={{ type: "spring", stiffness: 300, damping: 30 }}
                              className="overflow-hidden"
                            >
                              <div className="mx-2 mb-1 mt-1 rounded-xl border border-white/[0.07] bg-black/25 p-2.5 text-[11px] leading-5">
                                {event.description && <p className="mb-2 text-white/70">{event.description}</p>}
                                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                                  <dt className="text-white/35">type</dt>
                                  <dd className="truncate text-cyan-100/80">{event.event_type}</dd>
                                  {typeof event.duration_ms === "number" && (
                                    <>
                                      <dt className="text-white/35">duration</dt>
                                      <dd className="text-cyan-100/80">{Math.round(event.duration_ms)} ms</dd>
                                    </>
                                  )}
                                  {detailEntries.map(([key, value]) => (
                                    <Fragment key={key}>
                                      <dt className="text-white/35">{key}</dt>
                                      <dd className="truncate text-cyan-100/80" title={formatDetail(value)}>
                                        {formatDetail(value)}
                                      </dd>
                                    </Fragment>
                                  ))}
                                </dl>
                              </div>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </motion.div>
                    );
                  })}
                </AnimatePresence>
              </div>
            )}
          </div>

          <AnimatePresence>
            {!isAtBottom && (
              <motion.button
                initial={{ opacity: 0, y: 14, scale: 0.6 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 14, scale: 0.6 }}
                type="button"
                onClick={() => scrollToBottom("smooth")}
                className="pointer-events-auto absolute bottom-4 right-4 z-20 flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-sky-950/80 text-sky-300 shadow-[0_4px_12px_rgba(56,189,248,0.25)] backdrop-blur-sm transition-colors hover:bg-sky-900"
                aria-label="Scroll to latest activity"
              >
                <motion.span animate={{ y: [0, 3, 0] }} transition={{ repeat: Infinity, duration: 1.2 }}>
                  <ArrowDown className="h-4 w-4" />
                </motion.span>
              </motion.button>
            )}
          </AnimatePresence>
        </div>
      </div>
    </motion.div>
  );
}
