import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";

import { useBrowserStore } from "@/stores/browserStore";
import { useDockStore, type DockOrigin } from "@/stores/dockStore";
import { useSettingsStore } from "@/stores/settingsStore";

export type DockAccent = "cyan" | "violet" | "fuchsia" | "sky" | "emerald" | "amber" | "rose";

interface DockSheetProps {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  accent?: DockAccent;
  /** Max width preset of the sheet. */
  size?: "md" | "lg" | "xl";
  /** Extra classes for the sheet (e.g. a fixed height). */
  className?: string;
  labelledBy?: string;
  zIndex?: number;
  /** Dim + blur the dashboard behind the sheet. */
  dimBackdrop?: boolean;
  /** Disable when the content handles Escape itself (e.g. a lightbox). */
  closeOnEscape?: boolean;
}

const SIZE_CLASSES = {
  md: "max-w-3xl",
  lg: "max-w-5xl",
  xl: "max-w-7xl",
} as const;

const EASE_OUT = [0.22, 1, 0.36, 1] as const;
const PARTICLE_COUNT = 18;

function defaultOrigin(): DockOrigin {
  if (typeof window === "undefined") return { x: 720, y: 860 };
  return { x: window.innerWidth / 2, y: window.innerHeight - 40 };
}

function revealRadius(origin: DockOrigin): number {
  const width = typeof window === "undefined" ? 1440 : window.innerWidth;
  const height = typeof window === "undefined" ? 900 : window.innerHeight;
  return Math.hypot(Math.max(origin.x, width - origin.x), Math.max(origin.y, height - origin.y)) + 60;
}

/**
 * Animated shell for every panel that opens from the bottom dock.
 *
 * The sheet bursts out of the dock button that opened it: a circular portal
 * reveal expands from that point, ripple rings pulse outward, and the panel
 * springs up in 3D with a rotating light border, a scanning beam, drifting
 * particles and a staggered entrance for its content. It collapses back into
 * the same point on close. Honors reduced-motion (system or Settings).
 */
export function DockSheet({
  open,
  onClose,
  children,
  accent = "cyan",
  size = "lg",
  className = "",
  labelledBy,
  zIndex = 80,
  dimBackdrop = true,
  closeOnEscape = true,
}: DockSheetProps) {
  const systemReducedMotion = useReducedMotion();
  const settingsReducedMotion = useSettingsStore((store) => store.settings.reducedMotion);
  const calm = Boolean(systemReducedMotion || settingsReducedMotion);

  // Capture the origin at the moment the sheet opens, so a later click
  // elsewhere doesn't move it mid-animation (idempotent under StrictMode).
  const originRef = useRef<DockOrigin>(defaultOrigin());
  const wasOpenRef = useRef(false);
  if (open && !wasOpenRef.current) {
    originRef.current = useDockStore.getState().origin ?? defaultOrigin();
  }
  wasOpenRef.current = open;

  // Consume the origin so a sheet opened later from elsewhere (e.g. image
  // results from chat) rises from the dock centre, not a stale button.
  useEffect(() => {
    if (open) useDockStore.getState().setOrigin(null);
  }, [open]);

  // The floating browser is a native WebView2 child window that always paints
  // above the page, so tuck it away while a sheet is open. Opening something
  // in the browser from the sheet (e.g. a video) raises the whole browser
  // above the sheet again — see browserStore.raisedAboveOverlays.
  useEffect(() => {
    if (!open) return;
    useBrowserStore.getState().pushOverlay();
    return () => useBrowserStore.getState().popOverlay();
  }, [open]);

  useEffect(() => {
    if (!open || !closeOnEscape) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeOnEscape, onClose]);

  const particles = useMemo(
    () =>
      Array.from({ length: PARTICLE_COUNT }, (_, index) => ({
        id: index,
        left: `${(index * 53.7) % 100}%`,
        delay: `${(index * 0.37) % 6}s`,
        duration: `${7 + ((index * 1.7) % 6)}s`,
        size: 2 + (index % 3),
      })),
    []
  );

  const origin = originRef.current;
  const radius = revealRadius(origin);
  const closedClip = `circle(0px at ${origin.x}px ${origin.y}px)`;
  const openClip = `circle(${radius}px at ${origin.x}px ${origin.y}px)`;

  // Horizontal offset of the origin relative to the viewport centre → tilt the
  // sheet toward the button it came from.
  const horizontalBias =
    typeof window === "undefined" ? 0 : (origin.x - window.innerWidth / 2) / Math.max(1, window.innerWidth / 2);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="dock-sheet"
          className="dock-sheet-layer fixed inset-0"
          style={{ zIndex }}
          initial={calm ? { opacity: 0 } : { clipPath: closedClip }}
          animate={calm ? { opacity: 1 } : { clipPath: openClip }}
          exit={calm ? { opacity: 0 } : { clipPath: closedClip, transition: { duration: 0.5, ease: [0.64, 0, 0.78, 0] } }}
          transition={{ duration: calm ? 0.2 : 0.7, ease: EASE_OUT }}
          onClick={onClose}
          data-accent={accent}
        >
          {/* Backdrop */}
          <div
            className={`absolute inset-0 ${dimBackdrop ? "bg-[rgba(2,6,16,0.62)] backdrop-blur-md" : "bg-transparent"}`}
          />
          {!calm && (
            <>
              <div
                className="dock-sheet-glow pointer-events-none absolute inset-0"
                style={{ background: `radial-gradient(circle at ${origin.x}px ${origin.y}px, rgba(var(--sheet-a), 0.28), transparent 45%)` }}
              />
              <div className="dock-sheet-grid pointer-events-none absolute inset-0" />
              {[0, 1, 2].map((ring) => (
                <motion.span
                  key={ring}
                  className="dock-sheet-ripple pointer-events-none absolute rounded-full"
                  style={{ left: origin.x, top: origin.y }}
                  initial={{ width: 0, height: 0, opacity: 0.9, x: "-50%", y: "-50%" }}
                  animate={{ width: radius * 1.4, height: radius * 1.4, opacity: 0 }}
                  transition={{ duration: 1.3, delay: ring * 0.18, ease: "easeOut" }}
                />
              ))}
            </>
          )}

          {/* Sheet */}
          <div className="relative flex h-full items-end justify-center px-3 pb-[84px] pt-6 sm:px-6" style={{ perspective: 1600 }}>
            <motion.section
              role="dialog"
              aria-modal="true"
              aria-labelledby={labelledBy}
              onClick={(event) => event.stopPropagation()}
              style={{ transformOrigin: `${50 + horizontalBias * 35}% 110%` }}
              initial={
                calm
                  ? { opacity: 0, y: 12 }
                  : { opacity: 0, y: 160, scale: 0.55, rotateX: 28, rotateZ: horizontalBias * 4, filter: "blur(14px)" }
              }
              animate={{ opacity: 1, y: 0, scale: 1, rotateX: 0, rotateZ: 0, filter: "blur(0px)" }}
              exit={
                calm
                  ? { opacity: 0, y: 12 }
                  : {
                      opacity: 0,
                      y: 180,
                      scale: 0.5,
                      rotateX: 30,
                      rotateZ: horizontalBias * 5,
                      filter: "blur(12px)",
                      transition: { duration: 0.42, ease: [0.64, 0, 0.78, 0] },
                    }
              }
              transition={calm ? { duration: 0.2 } : { type: "spring", stiffness: 170, damping: 21, mass: 0.95 }}
              className={`dock-sheet relative flex max-h-[calc(100vh-110px)] w-full flex-col overflow-hidden rounded-[2rem] text-white ${SIZE_CLASSES[size]} ${calm ? "dock-sheet--calm" : ""} ${className}`}
            >
              <span className="dock-sheet__border" aria-hidden="true" />
              <span className="dock-sheet__border dock-sheet__border--glow" aria-hidden="true" />
              {!calm && (
                <>
                  <span className="dock-sheet__beam" aria-hidden="true" />
                  <span className="dock-sheet__aurora" aria-hidden="true" />
                  <span className="dock-sheet__particles" aria-hidden="true">
                    {particles.map((particle) => (
                      <span
                        key={particle.id}
                        style={{
                          left: particle.left,
                          width: particle.size,
                          height: particle.size,
                          animationDelay: particle.delay,
                          animationDuration: particle.duration,
                        }}
                      />
                    ))}
                  </span>
                </>
              )}
              <span className="dock-sheet__corner dock-sheet__corner--tl" aria-hidden="true" />
              <span className="dock-sheet__corner dock-sheet__corner--tr" aria-hidden="true" />
              <span className="dock-sheet__corner dock-sheet__corner--bl" aria-hidden="true" />
              <span className="dock-sheet__corner dock-sheet__corner--br" aria-hidden="true" />

              <div className="dock-sheet__content relative flex min-h-0 flex-1 flex-col">{children}</div>
            </motion.section>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

/** Header used by the dock panels: animated icon badge, eyebrow, title and close button. */
export function DockSheetHeader({
  icon,
  eyebrow,
  title,
  titleId,
  subtitle,
  onClose,
  actions,
}: {
  icon: ReactNode;
  eyebrow: string;
  title: string;
  titleId?: string;
  subtitle?: ReactNode;
  onClose: () => void;
  actions?: ReactNode;
}) {
  return (
    <header className="relative flex items-start justify-between gap-4 border-b border-white/10 px-5 py-5 sm:px-7">
      <div className="flex min-w-0 items-center gap-4">
        <div className="dock-sheet__icon relative flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl">
          <span className="dock-sheet__icon-ring" aria-hidden="true" />
          {icon}
        </div>
        <div className="min-w-0">
          <p className="dock-sheet__eyebrow text-[10px] uppercase tracking-[0.38em]">{eyebrow}</p>
          <h2 id={titleId} className="dock-sheet__title mt-1 truncate text-xl font-semibold tracking-tight text-white sm:text-2xl">
            {title}
          </h2>
          {subtitle && <div className="mt-1 text-xs text-white/50">{subtitle}</div>}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {actions}
        <motion.button
          type="button"
          onClick={onClose}
          whileHover={{ rotate: 90, scale: 1.08 }}
          whileTap={{ scale: 0.9 }}
          transition={{ type: "spring", stiffness: 400, damping: 18 }}
          className="flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-white/5 text-lg text-white/70 transition-colors hover:border-white/30 hover:text-white"
          aria-label="Close panel"
          title="Close (Esc)"
        >
          ×
        </motion.button>
      </div>
    </header>
  );
}
