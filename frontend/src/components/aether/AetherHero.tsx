import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

import { AvatarController } from "@/components/avatar/AvatarController";
import type { AvatarState } from "@/components/avatar/AvatarState";
import { AetherCore } from "@/components/three/AetherCore";
import { bindCoreToAvatar } from "@/components/three/coreSignal";
import { subscribeAudioLevel } from "@/voice/microphone";

import { TOGGLE_VOICE_EVENT } from "./events";

export { TOGGLE_VOICE_EVENT };

interface AetherHeroProps {
  /** Screen position (0..1) of the core's centre. */
  anchor: { x: number; y: number };
}

const CAPTIONS: Partial<Record<AvatarState, { title: string; hint: string }>> = {
  idle: { title: "Online", hint: "Tap the core or press Ctrl + Space to talk" },
  listening: { title: "Listening", hint: "Speak naturally — I'll respond when you pause" },
  thinking: { title: "Thinking", hint: "Working on it…" },
  speaking: { title: "Speaking", hint: "Tap the core to interrupt" },
  success: { title: "Done", hint: "Ready for the next task" },
  happy: { title: "Done", hint: "Ready for the next task" },
  error: { title: "Attention", hint: "Something needs a look — see the chat" },
  warning: { title: "Attention", hint: "Something needs a look — see the chat" },
  sleep: { title: "Sleeping", hint: "Tap to wake" },
};

const TONE: Partial<Record<AvatarState, string>> = {
  listening: "text-cyan-200",
  thinking: "text-violet-200",
  speaking: "text-sky-100",
  error: "text-rose-200",
  warning: "text-amber-200",
  success: "text-emerald-200",
  happy: "text-emerald-200",
};

/**
 * Full-screen living backdrop: starfield, holographic grid and the Aether Core
 * avatar, which reacts to listening/thinking/speaking and follows the cursor.
 */
export function AetherHero({ anchor }: AetherHeroProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const coreRef = useRef<AetherCore | null>(null);
  const levelRingRef = useRef<SVGCircleElement | null>(null);
  const [mode, setMode] = useState<AvatarState>("idle");
  const [webglReady, setWebglReady] = useState(true);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const core = AetherCore.create(container, { variant: "hero", anchor });
    if (!core) {
      setWebglReady(false);
      return;
    }
    coreRef.current = core;
    core.setFormation(0);
    core.start();

    // Quick re-formation when the dashboard appears.
    const started = performance.now();
    let frame = requestAnimationFrame(function form() {
      const t = (performance.now() - started) / 1200;
      core.setFormation(Math.min(1, t));
      if (t < 1) frame = requestAnimationFrame(form);
    });

    const unbind = bindCoreToAvatar(core);
    return () => {
      cancelAnimationFrame(frame);
      unbind();
      core.dispose();
      coreRef.current = null;
    };
    // The anchor is applied separately so the scene is not rebuilt on resize.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    coreRef.current?.setAnchor(anchor);
  }, [anchor]);

  // Follow the cursor and track the avatar state for the caption.
  useEffect(() => {
    const controller = AvatarController.getInstance();
    const onMove = (event: MouseEvent) => controller.setCursorPosition(event.clientX, event.clientY);
    const onLeave = () => controller.clearCursorPosition();
    window.addEventListener("mousemove", onMove, { passive: true });
    document.addEventListener("mouseleave", onLeave);
    let lastMode: AvatarState | null = null;
    const unsubscribe = controller.subscribe((state) => {
      if (state.state !== lastMode) {
        lastMode = state.state;
        setMode(state.state);
      }
    });
    return () => {
      window.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseleave", onLeave);
      unsubscribe();
    };
  }, []);

  // Microphone level ring (drawn imperatively, no React re-render per frame).
  useEffect(() => {
    return subscribeAudioLevel((level) => {
      const ring = levelRingRef.current;
      if (!ring) return;
      const circumference = 2 * Math.PI * 46;
      ring.style.strokeDasharray = `${circumference}`;
      ring.style.strokeDashoffset = `${circumference * (1 - Math.min(1, level * 1.4))}`;
    });
  }, []);

  const caption = CAPTIONS[mode] ?? CAPTIONS.idle!;
  const tone = TONE[mode] ?? "text-sky-100";

  return (
    <div className="pointer-events-none fixed inset-0 z-0">
      <div ref={containerRef} className="absolute inset-0" />
      <div className="aether-scanlines absolute inset-0 opacity-25" />
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_45%,rgba(2,4,10,0.75)_100%)]" />

      {!webglReady && (
        <div
          className="aether-emblem absolute h-56 w-56 -translate-x-1/2 -translate-y-1/2"
          style={{ left: `${anchor.x * 100}%`, top: `${anchor.y * 100}%` }}
        >
          <span className="aether-emblem__ring" />
          <span className="aether-emblem__ring aether-emblem__ring--inner" />
          <span className="aether-emblem__core" />
        </div>
      )}

      {/* Tap-to-talk hit area over the core */}
      <button
        type="button"
        aria-label={mode === "listening" ? "Send what I said" : mode === "speaking" ? "Interrupt Aether" : "Talk to Aether"}
        title={caption.hint}
        onClick={() => window.dispatchEvent(new CustomEvent(TOGGLE_VOICE_EVENT))}
        className="pointer-events-auto absolute h-[min(30vh,15rem)] w-[min(30vh,15rem)] -translate-x-1/2 -translate-y-1/2 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60"
        style={{ left: `${anchor.x * 100}%`, top: `${anchor.y * 100}%` }}
      />

      {/* State caption + mic level */}
      <div
        className="absolute flex -translate-x-1/2 flex-col items-center gap-2 text-center"
        style={{ left: `${anchor.x * 100}%`, top: `calc(${anchor.y * 100}% + min(19vh, 10.5rem))` }}
      >
        <svg width="26" height="26" viewBox="0 0 100 100" className="aether-level-ring" style={{ opacity: mode === "listening" ? 1 : 0 }}>
          <circle cx="50" cy="50" r="46" fill="none" stroke="rgba(125,211,252,0.15)" strokeWidth="6" />
          <circle
            ref={levelRingRef}
            cx="50"
            cy="50"
            r="46"
            fill="none"
            stroke="#22d3ee"
            strokeWidth="6"
            strokeLinecap="round"
            transform="rotate(-90 50 50)"
          />
        </svg>
        <AnimatePresence mode="wait">
          <motion.div
            key={caption.title}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.25 }}
            className="flex flex-col items-center"
          >
            <span className={`font-display text-xs uppercase tracking-[0.5em] ${tone}`}>{caption.title}</span>
            <span className="mt-1 text-[11px] text-sky-100/55">{caption.hint}</span>
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}
