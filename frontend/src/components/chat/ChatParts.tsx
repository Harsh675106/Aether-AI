import { useEffect, useRef, useState } from "react";
import { AnimatePresence, animate, motion, useMotionValue, useTransform } from "framer-motion";
import { Check, Copy, Globe, Square, Volume2 } from "lucide-react";

import { useSettingsStore } from "@/stores/settingsStore";
import { prepareSpeechText } from "@/voice/formatter";
import { subscribeAudioLevel } from "@/voice/microphone";
import { browserSpeechSynthesisProvider } from "@/voice/providers";
import type { ChatRouteMode } from "@/types/chat";

/** Number that counts up/down smoothly when it changes. */
export function AnimatedCount({ value, className = "" }: { value: number; className?: string }) {
  const motionValue = useMotionValue(value);
  const rounded = useTransform(motionValue, (latest) => Math.round(latest).toString());
  useEffect(() => {
    const controls = animate(motionValue, value, { duration: 0.6, ease: "easeOut" });
    return () => controls.stop();
  }, [motionValue, value]);
  return <motion.span className={className}>{rounded}</motion.span>;
}

/**
 * Typewriter placeholder rendered over the empty composer. It owns its own
 * state so the (expensive) message list never re-renders while it types.
 */
export function TypewriterPlaceholder({ phrases, active }: { phrases: string[]; active: boolean }) {
  const [text, setText] = useState("");
  useEffect(() => {
    if (!active || phrases.length === 0) {
      setText("");
      return;
    }
    let phrase = 0;
    let index = 0;
    let deleting = false;
    let timer = 0;
    const step = () => {
      const current = phrases[phrase % phrases.length];
      if (!deleting) {
        index += 1;
        setText(current.slice(0, index));
        if (index >= current.length) {
          deleting = true;
          timer = window.setTimeout(step, 1800);
          return;
        }
        timer = window.setTimeout(step, 38 + Math.random() * 40);
      } else {
        index -= 2;
        setText(current.slice(0, Math.max(0, index)));
        if (index <= 0) {
          deleting = false;
          index = 0;
          phrase += 1;
          timer = window.setTimeout(step, 350);
          return;
        }
        timer = window.setTimeout(step, 18);
      }
    };
    timer = window.setTimeout(step, 600);
    return () => window.clearTimeout(timer);
  }, [active, phrases]);

  if (!active) return null;
  return (
    <span className="pointer-events-none absolute inset-y-0 left-4 right-4 flex items-center truncate text-sm text-slate-300/45" aria-hidden="true">
      {text}
      <span className="ml-0.5 inline-block h-4 w-px animate-pulse bg-cyan-300/70" />
    </span>
  );
}

/** Pending-reply indicator: orbiting dots, a status label and shimmering skeleton lines. */
export function ThinkingIndicator({ label, route }: { label: string; route?: ChatRouteMode | null }) {
  const searching = route === "web" || /search/i.test(label);
  return (
    <div className="flex flex-col gap-3 py-1">
      <div className="flex items-center gap-3">
        <div className="relative h-6 w-6">
          {searching ? (
            <motion.div
              className="absolute inset-0 flex items-center justify-center text-cyan-300"
              animate={{ rotate: 360 }}
              transition={{ repeat: Infinity, duration: 2.4, ease: "linear" }}
            >
              <Globe className="h-5 w-5" />
            </motion.div>
          ) : (
            <motion.div
              className="absolute inset-0"
              animate={{ rotate: 360 }}
              transition={{ repeat: Infinity, duration: 1.6, ease: "linear" }}
            >
              {[0, 1, 2].map((dot) => (
                <motion.span
                  key={dot}
                  className="absolute h-1.5 w-1.5 rounded-full bg-cyan-300 shadow-[0_0_8px_#22d3ee]"
                  style={{
                    left: `${50 + 40 * Math.cos((dot * 2 * Math.PI) / 3)}%`,
                    top: `${50 + 40 * Math.sin((dot * 2 * Math.PI) / 3)}%`,
                    marginLeft: -3,
                    marginTop: -3,
                  }}
                  animate={{ scale: [1, 1.6, 1], opacity: [0.6, 1, 0.6] }}
                  transition={{ repeat: Infinity, duration: 1.2, delay: dot * 0.4, ease: "easeInOut" }}
                />
              ))}
            </motion.div>
          )}
        </div>
        <span className="text-xs uppercase tracking-[0.22em] text-slate-200/80">
          {label}
          <motion.span animate={{ opacity: [0.2, 1, 0.2] }} transition={{ repeat: Infinity, duration: 1.2 }}>
            …
          </motion.span>
        </span>
      </div>
      <div className="flex flex-col gap-2">
        <div className="chat-skeleton w-[88%]" />
        <div className="chat-skeleton w-[72%]" style={{ animationDelay: "0.15s" }} />
        <div className="chat-skeleton w-[46%]" style={{ animationDelay: "0.3s" }} />
      </div>
    </div>
  );
}

/** Copy + read-aloud buttons shown when hovering an assistant reply. */
export function MessageActions({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const settings = useSettingsStore((store) => store.settings);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };

  const speak = async () => {
    if (speaking) {
      browserSpeechSynthesisProvider.stop();
      setSpeaking(false);
      return;
    }
    setSpeaking(true);
    try {
      await browserSpeechSynthesisProvider.speak(prepareSpeechText(text, 1200), {
        language: "en-US",
        voiceName: settings.voiceName,
        rate: settings.speechRate,
        pitch: settings.speechPitch,
        volume: 1,
      });
    } finally {
      setSpeaking(false);
    }
  };

  return (
    <div className="flex items-center gap-1 opacity-0 transition-opacity duration-200 group-hover:opacity-100 focus-within:opacity-100">
      <motion.button
        type="button"
        whileTap={{ scale: 0.85 }}
        onClick={() => void copy()}
        className="flex h-7 w-7 items-center justify-center rounded-full text-slate-300/70 transition hover:bg-white/10 hover:text-white"
        title={copied ? "Copied" : "Copy reply"}
        aria-label="Copy reply"
      >
        <AnimatePresence mode="wait" initial={false}>
          <motion.span
            key={copied ? "done" : "copy"}
            initial={{ scale: 0, rotate: -90 }}
            animate={{ scale: 1, rotate: 0 }}
            exit={{ scale: 0, rotate: 90 }}
            transition={{ type: "spring", stiffness: 500, damping: 25 }}
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
          </motion.span>
        </AnimatePresence>
      </motion.button>
      <motion.button
        type="button"
        whileTap={{ scale: 0.85 }}
        onClick={() => void speak()}
        className="flex h-7 w-7 items-center justify-center rounded-full text-slate-300/70 transition hover:bg-white/10 hover:text-white"
        title={speaking ? "Stop reading" : "Read aloud"}
        aria-label={speaking ? "Stop reading" : "Read reply aloud"}
      >
        {speaking ? <Square className="h-3 w-3 fill-current text-sky-300" /> : <Volume2 className="h-3.5 w-3.5" />}
      </motion.button>
    </div>
  );
}

/** Ring around the mic button that swells with the live microphone level. */
export function MicPulseRing({ active }: { active: boolean }) {
  const ringRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    return subscribeAudioLevel((level) => {
      const ring = ringRef.current;
      if (!ring) return;
      const scale = 1 + Math.min(1, level * 1.5) * 0.55;
      ring.style.transform = `scale(${scale})`;
      ring.style.opacity = String(0.25 + Math.min(1, level * 2) * 0.6);
    });
  }, []);
  return (
    <span
      ref={ringRef}
      aria-hidden="true"
      className={`pointer-events-none absolute inset-0 rounded-full border-2 border-cyan-300/80 shadow-[0_0_18px_rgba(34,211,238,0.6)] transition-[transform,opacity] duration-75 ${
        active ? "" : "hidden"
      }`}
      style={{ opacity: 0.25 }}
    />
  );
}
