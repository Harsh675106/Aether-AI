import { AnimatePresence, motion } from "framer-motion";

import { useSettingsStore } from "@/stores/settingsStore";

export type LiveFxMode = "idle" | "listening" | "thinking" | "speaking" | "success" | "error" | "busy";

interface LivePanelFxProps {
  /** Drives the border colour and spin speed. */
  mode?: LiveFxMode;
  /** Change this value to fire a one-off "new content" flash. */
  pulseKey?: string | number | null;
  /** Show the drifting aurora layer (off for very small panels). */
  aurora?: boolean;
}

/**
 * Decorative "alive" layer for dashboard panels: a rotating light border whose
 * colour and speed follow Aether's state, an occasional scan sweep, a soft
 * aurora, HUD corner ticks and a flash whenever new content arrives.
 * Purely visual — place it as the first child of a `relative` panel.
 */
export function LivePanelFx({ mode = "idle", pulseKey = null, aurora = true }: LivePanelFxProps) {
  const reducedMotion = useSettingsStore((store) => store.settings.reducedMotion);

  return (
    <span className={`live-fx ${reducedMotion ? "live-fx--calm" : ""}`} data-mode={mode} aria-hidden="true">
      <span className="live-fx__border" />
      <span className="live-fx__border live-fx__border--glow" />
      {!reducedMotion && (
        <>
          {aurora && <span className="live-fx__aurora" />}
          <span className="live-fx__sweep" />
        </>
      )}
      <span className="live-fx__corner live-fx__corner--tl" />
      <span className="live-fx__corner live-fx__corner--br" />
      <AnimatePresence>
        {pulseKey !== null && !reducedMotion && (
          <motion.span
            key={pulseKey}
            className="live-fx__pulse"
            initial={{ opacity: 0.9 }}
            animate={{ opacity: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 1.1, ease: "easeOut" }}
          />
        )}
      </AnimatePresence>
    </span>
  );
}
