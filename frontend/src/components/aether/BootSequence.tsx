import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";

import { AetherCore } from "@/components/three/AetherCore";
import { useServiceStatusStore, type ServiceState } from "@/stores/serviceStatusStore";

interface BootSequenceProps {
  onComplete: () => void;
}

const WORDMARK = "AETHER";
const MIN_DURATION_MS = 3800;
const MAX_DURATION_MS = 7500;
const REDUCED_MOTION_DURATION_MS = 1400;

const STATE_STYLES: Record<ServiceState, { mark: string; tone: string }> = {
  pending: { mark: "···", tone: "text-sky-200/60" },
  ok: { mark: "ONLINE", tone: "text-emerald-300" },
  warn: { mark: "STANDBY", tone: "text-amber-300" },
  fail: { mark: "OFFLINE", tone: "text-rose-300" },
};

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Cinematic start-up: the Aether Core assembles itself from a particle cloud
 * while real health checks for the backend, Ollama, Whisper and SearXNG run.
 * Click, Enter, Space or Escape skips it.
 */
export function BootSequence({ onComplete }: BootSequenceProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const completedRef = useRef(false);
  const [progress, setProgress] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const services = useServiceStatusStore((state) => state.services);
  const refresh = useServiceStatusStore((state) => state.refresh);
  const reducedMotion = useRef(prefersReducedMotion()).current;
  const minDuration = reducedMotion ? REDUCED_MOTION_DURATION_MS : MIN_DURATION_MS;

  const finish = useCallback(() => {
    if (completedRef.current) return;
    completedRef.current = true;
    onComplete();
  }, [onComplete]);

  // Real service checks.
  const [checksDone, setChecksDone] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void refresh().finally(() => {
      if (!cancelled) setChecksDone(true);
    });
    return () => {
      cancelled = true;
    };
  }, [refresh]);

  // Three.js core formation.
  useEffect(() => {
    const container = containerRef.current;
    if (!container || reducedMotion) return;
    const core = AetherCore.create(container, { variant: "boot", anchor: { x: 0.5, y: 0.42 } });
    if (!core) return;
    core.setFormation(0);
    core.setSignal({ mode: "booting" });
    core.start();

    const started = performance.now();
    let frame = 0;
    const tick = () => {
      const t = (performance.now() - started) / 1000;
      core.setFormation(Math.min(1, t / 2.4));
      if (t > 2.6) core.setSignal({ mode: "idle" });
      // Eyes "wake up" once the core has formed.
      core.setSignal({ blink: t < 2.2 ? 1 : t < 2.5 ? 1 - (t - 2.2) / 0.3 : 0 });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      core.dispose();
    };
  }, [reducedMotion]);

  // Timeline + completion.
  useEffect(() => {
    const started = performance.now();
    const timer = window.setInterval(() => {
      const ms = performance.now() - started;
      setElapsed(ms);
      setProgress(Math.min(1, ms / minDuration));
      if (ms >= MAX_DURATION_MS) {
        finish();
      }
    }, 60);
    return () => window.clearInterval(timer);
  }, [finish, minDuration]);

  useEffect(() => {
    if (checksDone && elapsed >= minDuration) {
      finish();
    }
  }, [checksDone, elapsed, finish, minDuration]);

  // Skip with keyboard.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (["Escape", "Enter", " "].includes(event.key)) {
        finish();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [finish]);

  const visibleLines = Math.min(services.length, Math.floor((elapsed - 500) / 380) + 1);
  const wordmarkStart = reducedMotion ? 0 : 1.7;
  const resolved = services.filter((service) => service.state !== "pending").length;
  const displayProgress = Math.min(progress, checksDone ? 1 : 0.35 + (resolved / services.length) * 0.6);

  return (
    <motion.div
      key="aether-boot"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 1.04, filter: "blur(6px)", transition: { duration: 0.8, ease: "easeInOut" } }}
      className="fixed inset-0 z-[9999] cursor-pointer overflow-hidden bg-[#02040a] text-white"
      onClick={finish}
      role="dialog"
      aria-label="Aether is starting"
    >
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(14,116,144,0.22),transparent_60%)]" />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_70%_80%,rgba(249,115,22,0.10),transparent_45%)]" />
      <div ref={containerRef} className="absolute inset-0" />
      <div className="aether-scanlines pointer-events-none absolute inset-0 opacity-40" />

      {/* Corner HUD brackets */}
      {["left-6 top-6 border-l border-t", "right-6 top-6 border-r border-t", "left-6 bottom-6 border-l border-b", "right-6 bottom-6 border-r border-b"].map(
        (position) => (
          <motion.div
            key={position}
            initial={{ opacity: 0, scale: 1.3 }}
            animate={{ opacity: 0.7, scale: 1 }}
            transition={{ duration: 0.8, ease: "easeOut" }}
            className={`pointer-events-none absolute h-12 w-12 border-cyan-300/50 ${position}`}
          />
        )
      )}

      <div className="pointer-events-none absolute left-8 top-8 font-mono text-[10px] uppercase tracking-[0.35em] text-cyan-200/60">
        Aether OS · boot sequence
      </div>
      <div className="pointer-events-none absolute right-8 top-8 font-mono text-[10px] uppercase tracking-[0.35em] text-cyan-200/60">
        {new Date().toLocaleDateString(undefined, { weekday: "short", day: "2-digit", month: "short" })}
      </div>

      {/* Wordmark */}
      <div className="pointer-events-none absolute inset-x-0 top-[66%] flex flex-col items-center">
        <div className="flex gap-[0.42em] font-display text-[clamp(2.4rem,5vw,4.2rem)] font-semibold">
          {WORDMARK.split("").map((letter, index) => (
            <motion.span
              key={`${letter}-${index}`}
              initial={{ opacity: 0, y: 18, filter: "blur(8px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              transition={{ delay: wordmarkStart + index * 0.08, duration: 0.6, ease: "easeOut" }}
              className="aether-wordmark-glow"
            >
              {letter}
            </motion.span>
          ))}
        </div>
        <motion.p
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: wordmarkStart + 0.7, duration: 0.8 }}
          className="mt-3 text-[11px] uppercase tracking-[0.55em] text-sky-100/70"
        >
          Autonomous desktop intelligence
        </motion.p>

        <div className="mt-6 h-[2px] w-[min(22rem,70vw)] overflow-hidden rounded-full bg-white/10">
          <motion.div
            className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-sky-300 to-orange-400 shadow-[0_0_18px_rgba(34,211,238,0.8)]"
            animate={{ width: `${Math.round(displayProgress * 100)}%` }}
            transition={{ ease: "easeOut", duration: 0.25 }}
          />
        </div>
      </div>

      {/* System check log */}
      <div className="pointer-events-none absolute bottom-10 left-10 w-[min(26rem,80vw)] font-mono text-[11px]">
        {services.slice(0, Math.max(0, visibleLines)).map((service) => {
          const style = STATE_STYLES[service.state];
          return (
            <motion.div
              key={service.id}
              initial={{ opacity: 0, x: -12 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.35 }}
              className="flex items-center justify-between gap-4 py-0.5 text-sky-100/80"
            >
              <span className="truncate">
                <span className="text-cyan-400/70">›</span> {service.label}
              </span>
              <span className={`shrink-0 tracking-[0.25em] ${style.tone}`} title={service.detail}>
                {style.mark}
              </span>
            </motion.div>
          );
        })}
      </div>

      <div className="absolute bottom-10 right-10 text-right font-mono text-[10px] uppercase tracking-[0.35em] text-sky-100/50">
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            finish();
          }}
          className="pointer-events-auto rounded-full border border-white/15 px-3 py-1.5 transition hover:border-cyan-300/60 hover:text-cyan-100"
        >
          Skip ›
        </button>
      </div>
    </motion.div>
  );
}

export default BootSequence;
