import { useCallback, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";

import { AetherHero } from "@/components/aether/AetherHero";
import { AetherLogo } from "@/components/aether/AetherLogo";
import { BootSequence } from "@/components/aether/BootSequence";
import { ChatPanelAether } from "@/components/chat/ChatPanelAether";
import { StatusPanel } from "@/components/status/StatusPanel";
import { BottomNavbar } from "@/components/bottom/BottomNavbar";
import { MonitorPanel } from "@/components/monitor/MonitorPanel";
import { BrowserLauncher, BrowserWindow } from "@/components/browser";
import { useWindowSize } from "@/hooks/useWindowSize";

const GUTTER = 24;
const TOP_BAR = 92;
const MONITOR_STORAGE_KEY = "aether.monitor.collapsed";

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Column widths mirrored by the Tailwind classes below (so the 3D core can sit in the gap). */
function chatWidth(viewportWidth: number) {
  return clamp(viewportWidth * 0.33, 400, 600);
}
function monitorWidth(viewportWidth: number, collapsed: boolean) {
  return collapsed ? 48 : clamp(viewportWidth * 0.22, 300, 380);
}

function readMonitorCollapsed(width: number): boolean {
  try {
    const stored = window.localStorage.getItem(MONITOR_STORAGE_KEY);
    if (stored !== null) return stored === "1";
  } catch {
    /* storage unavailable */
  }
  // On narrower windows give the avatar room by default.
  return width < 1360;
}

export function DesktopLayout() {
  const [bootComplete, setBootComplete] = useState(false);
  const { width, height } = useWindowSize();
  const [monitorCollapsed, setMonitorCollapsed] = useState(() => readMonitorCollapsed(width));

  const toggleMonitor = useCallback(() => {
    setMonitorCollapsed((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(MONITOR_STORAGE_KEY, next ? "1" : "0");
      } catch {
        /* storage unavailable */
      }
      return next;
    });
  }, []);

  const chatW = chatWidth(width);
  const monitorW = monitorWidth(width, monitorCollapsed);

  // Centre the core in the free space between the chat and activity columns.
  const anchor = useMemo(() => {
    const left = GUTTER + chatW;
    const right = width - GUTTER - monitorW;
    const x = clamp((left + right) / 2 / Math.max(1, width), 0.35, 0.8);
    const y = clamp((TOP_BAR + (height - 96)) / 2 / Math.max(1, height) - 0.04, 0.3, 0.6);
    return { x, y };
  }, [chatW, monitorW, width, height]);

  const handleBootComplete = useCallback(() => setBootComplete(true), []);

  return (
    <div className="relative h-screen min-h-[640px] overflow-hidden bg-[#02040a] text-white">
      {/* Cheap CSS nebula under the WebGL scene (also the no-WebGL fallback). */}
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_60%_40%,rgba(14,116,144,0.28),transparent_55%),radial-gradient(ellipse_at_85%_90%,rgba(249,115,22,0.12),transparent_45%),radial-gradient(ellipse_at_10%_90%,rgba(56,189,248,0.10),transparent_40%)]" />

      {bootComplete && (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 1.2 }}>
          <AetherHero anchor={anchor} />
        </motion.div>
      )}

      <div className="pointer-events-none relative z-20 h-full">
        {/* Top bar */}
        <header
          className="absolute left-6 right-6 top-5 flex items-center justify-between gap-6"
          style={{ height: TOP_BAR - 28 }}
        >
          <AetherLogo />
          <StatusPanel />
        </header>

        {/* Chat column (width/top mirror chatWidth()/TOP_BAR so the core stays centred) */}
        <ChatPanelAether className="absolute bottom-[88px] left-6" style={{ top: TOP_BAR, width: chatW }} />

        {/* Activity column */}
        <div
          className="pointer-events-none absolute right-6 flex justify-end"
          style={{ top: TOP_BAR, bottom: 140, width: monitorW }}
        >
          <MonitorPanel
            collapsed={monitorCollapsed}
            onToggle={toggleMonitor}
            className={monitorCollapsed ? "self-start" : "h-full w-full"}
          />
        </div>

        <main className="sr-only">Aether dashboard</main>

        {/* Floating Browser Window & Launcher */}
        <div className="pointer-events-auto">
          <BrowserWindow />
          <BrowserLauncher />
          <BottomNavbar />
        </div>
      </div>

      <AnimatePresence>{!bootComplete && <BootSequence onComplete={handleBootComplete} />}</AnimatePresence>
    </div>
  );
}
