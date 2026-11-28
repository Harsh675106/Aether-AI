import { useCallback, useMemo, useState, type ComponentType } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bell,
  BrainCircuit,
  FolderOpen,
  Globe,
  Images,
  ListTodo,
  Puzzle,
  Settings2,
  Video,
  Wrench,
} from "lucide-react";

import { useImageSearch } from "@/components/image-search";
import { useFiles } from "@/components/files";
import { useVideoSearch } from "@/components/videos";
import { PluginShowcaseModal } from "@/components/plugins/PluginShowcaseModal";
import { MemoryModal } from "@/components/memory/MemoryModal";
import { ToolsPanel } from "@/components/dock/panels/ToolsPanel";
import { TasksPanel } from "@/components/dock/panels/TasksPanel";
import { NotificationsPanel } from "@/components/dock/panels/NotificationsPanel";
import { SettingsPanel } from "@/components/dock/panels/SettingsPanel";
import { isAlertEvent } from "@/components/dock/panels/notificationUtils";
import { useMonitoring } from "@/hooks/useMonitoring";
import { useBrowserStore } from "@/stores/browserStore";
import { originFromElement, useDockStore, type DockPanel } from "@/stores/dockStore";
import { useMonitoringStore } from "@/stores/monitoringStore";

type DockItemId =
  | "images"
  | "browser"
  | "videos"
  | "memory"
  | "tools"
  | "tasks"
  | "plugins"
  | "files"
  | "notifications"
  | "settings";

interface DockItem {
  id: DockItemId;
  label: string;
  icon: ComponentType<{ className?: string }>;
  /** rgb triplet used for glow / active highlight */
  color: string;
  iconTone: string;
  title: string;
  badge?: number;
  active: boolean;
  /** Live indicator dot (e.g. browser running) */
  live?: boolean;
  onActivate: () => void;
}

const DOCK_COLORS: Record<DockItemId, { color: string; iconTone: string }> = {
  images: { color: "34, 211, 238", iconTone: "text-cyan-300" },
  browser: { color: "56, 189, 248", iconTone: "text-sky-300" },
  videos: { color: "251, 146, 60", iconTone: "text-orange-300" },
  memory: { color: "167, 139, 250", iconTone: "text-violet-300" },
  tools: { color: "45, 212, 191", iconTone: "text-teal-300" },
  tasks: { color: "52, 211, 153", iconTone: "text-emerald-300" },
  plugins: { color: "232, 121, 249", iconTone: "text-fuchsia-300" },
  files: { color: "125, 211, 252", iconTone: "text-sky-200" },
  notifications: { color: "251, 191, 36", iconTone: "text-amber-300" },
  settings: { color: "148, 163, 184", iconTone: "text-slate-200" },
};

const dockVariants = {
  hidden: { opacity: 0, y: 30, scale: 0.96 },
  show: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: { type: "spring" as const, stiffness: 160, damping: 20, staggerChildren: 0.05, delayChildren: 0.15 },
  },
};

const itemVariants = {
  hidden: { opacity: 0, y: 22, scale: 0.6 },
  show: { opacity: 1, y: 0, scale: 1, transition: { type: "spring" as const, stiffness: 420, damping: 22 } },
};

function DockButton({ item }: { item: DockItem }) {
  const Icon = item.icon;
  return (
    <motion.button
      type="button"
      variants={itemVariants}
      whileHover={{ y: -5, scale: 1.07 }}
      whileTap={{ scale: 0.9, y: 0 }}
      transition={{ type: "spring", stiffness: 500, damping: 22 }}
      onClick={item.onActivate}
      aria-label={item.title}
      aria-pressed={item.active}
      title={item.title}
      style={{ ["--dock-color" as string]: `rgba(${item.color}, 0.65)` }}
      className={`aether-dock-item group inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-[10px] font-semibold uppercase tracking-[0.16em] transition-colors duration-300 ${
        item.active ? "text-white" : "text-slate-200/85 hover:text-white"
      }`}
    >
      {item.active && (
        <motion.span
          layoutId="aether-dock-active"
          className="aether-dock-active"
          transition={{ type: "spring", stiffness: 420, damping: 32 }}
        />
      )}
      <span className="aether-dock-item__glow" aria-hidden="true" />
      <motion.span
        className="relative inline-flex"
        whileHover={{ rotate: [0, -14, 12, -6, 0], scale: 1.15 }}
        transition={{ duration: 0.55 }}
      >
        <Icon className={`h-4 w-4 ${item.iconTone} drop-shadow-[0_0_6px_currentColor]`} />
        {item.live && (
          <span className="absolute -right-1 -top-1 flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-sky-400" />
          </span>
        )}
      </motion.span>
      <span className="relative">{item.label}</span>
      <AnimatePresence mode="popLayout" initial={false}>
        {item.badge ? (
          <motion.span
            key={item.badge}
            initial={{ scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            exit={{ scale: 0, opacity: 0 }}
            transition={{ type: "spring", stiffness: 600, damping: 18 }}
            className="relative min-w-[18px] rounded-full px-1.5 py-px text-center text-[9px] font-bold tracking-normal text-slate-950"
            style={{ background: `rgb(${item.color})`, boxShadow: `0 0 10px rgba(${item.color}, 0.8)` }}
          >
            {item.badge > 99 ? "99+" : item.badge}
          </motion.span>
        ) : null}
      </AnimatePresence>
      <span
        className="pointer-events-none absolute inset-x-3 -bottom-px h-px origin-center scale-x-0 rounded-full opacity-0 transition duration-300 group-hover:scale-x-100 group-hover:opacity-100"
        style={{ background: `linear-gradient(90deg, transparent, rgb(${item.color}), transparent)` }}
      />
    </motion.button>
  );
}

export function BottomNavbar() {
  const imageSearch = useImageSearch();
  const files = useFiles();
  const videoSearch = useVideoSearch();
  const browserState = useBrowserStore((store) => store.state);
  const openBrowser = useBrowserStore((store) => store.openBrowser);
  const toggleBrowser = useBrowserStore((store) => store.toggleBrowser);
  const activePanel = useDockStore((store) => store.active);
  const togglePanel = useDockStore((store) => store.toggle);
  const closePanel = useDockStore((store) => store.close);
  const setOrigin = useDockStore((store) => store.setOrigin);
  const { events } = useMonitoring();
  const lastSeenAt = useMonitoringStore((store) => store.lastSeenAt);

  const [pluginsOpen, setPluginsOpen] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const closePlugins = useCallback(() => setPluginsOpen(false), []);
  const closeMemory = useCallback(() => setMemoryOpen(false), []);

  const unreadAlerts = useMemo(
    () => events.filter((event) => isAlertEvent(event) && event.timestamp > lastSeenAt).length,
    [events, lastSeenAt]
  );

  const items: DockItem[] = useMemo(() => {
    const closeOthers = (keep: DockItemId) => {
      if (keep !== "images" && imageSearch.viewer.isOpen) imageSearch.close();
      if (keep !== "videos" && videoSearch.isOpen) videoSearch.close();
      if (keep !== "files" && files.isOpen) files.closeFiles();
      if (keep !== "memory") setMemoryOpen(false);
      if (keep !== "plugins") setPluginsOpen(false);
      if (!["tools", "tasks", "notifications", "settings"].includes(keep)) closePanel();
    };
    const panel = (id: DockPanel) => () => {
      closeOthers(id);
      togglePanel(id);
    };
    const base: Array<Omit<DockItem, "color" | "iconTone">> = [
      {
        id: "images",
        label: "Images",
        icon: Images,
        title: "Reopen image searches",
        badge: imageSearch.history.length || undefined,
        active: imageSearch.viewer.isOpen,
        onActivate: () => {
          closeOthers("images");
          if (imageSearch.viewer.isOpen) imageSearch.close();
          else void imageSearch.openHistory();
        },
      },
      {
        id: "browser",
        label: "Browser",
        icon: Globe,
        title: browserState.isOpen ? (browserState.isVisible ? "Hide floating browser" : "Show floating browser") : "Open floating browser",
        active: browserState.isOpen && browserState.isVisible,
        live: browserState.isOpen,
        onActivate: () => {
          if (browserState.isOpen) void toggleBrowser();
          else void openBrowser("https://www.google.com");
        },
      },
      {
        id: "videos",
        label: "Videos",
        icon: Video,
        title: "Search and save videos",
        active: videoSearch.isOpen,
        onActivate: () => {
          closeOthers("videos");
          if (videoSearch.isOpen) videoSearch.close();
          else videoSearch.open();
        },
      },
      {
        id: "memory",
        label: "Memory",
        icon: BrainCircuit,
        title: "View and search Aether's memories",
        active: memoryOpen,
        onActivate: () => {
          closeOthers("memory");
          setMemoryOpen((open) => !open);
        },
      },
      { id: "tools", label: "Tools", icon: Wrench, title: "What Aether can do", active: activePanel === "tools", onActivate: panel("tools") },
      { id: "tasks", label: "Tasks", icon: ListTodo, title: "Your task list", active: activePanel === "tasks", onActivate: panel("tasks") },
      {
        id: "plugins",
        label: "Plugins",
        icon: Puzzle,
        title: "Explore the Aether project stack",
        active: pluginsOpen,
        onActivate: () => {
          closeOthers("plugins");
          setPluginsOpen((open) => !open);
        },
      },
      {
        id: "files",
        label: "Files",
        icon: FolderOpen,
        title: "Captured screenshots",
        badge: files.screenshots.length || undefined,
        active: files.isOpen,
        onActivate: () => {
          closeOthers("files");
          if (files.isOpen) files.closeFiles();
          else files.openFiles();
        },
      },
      {
        id: "notifications",
        label: "Alerts",
        icon: Bell,
        title: "Notifications",
        badge: unreadAlerts || undefined,
        active: activePanel === "notifications",
        onActivate: panel("notifications"),
      },
      { id: "settings", label: "Settings", icon: Settings2, title: "Preferences", active: activePanel === "settings", onActivate: panel("settings") },
    ];
    return base.map((item) => ({ ...item, ...DOCK_COLORS[item.id] }));
  }, [
    activePanel,
    browserState.isOpen,
    browserState.isVisible,
    closePanel,
    files,
    imageSearch,
    memoryOpen,
    openBrowser,
    pluginsOpen,
    toggleBrowser,
    togglePanel,
    unreadAlerts,
    videoSearch,
  ]);

  return (
    <>
      <style>{`
        @keyframes bottomPulse {
          0% { transform: translateX(-140%); }
          100% { transform: translateX(240%); }
        }
      `}</style>

      {createPortal(
      <motion.nav
        variants={dockVariants}
        initial="hidden"
        animate="show"
        className="aether-panel pointer-events-auto fixed inset-x-0 bottom-4 z-[95] mx-auto flex w-fit max-w-[calc(100vw-3rem)] items-center justify-center rounded-full px-2 py-1.5"
        aria-label="Aether dock"
        // Remember which button was pressed so its panel grows out of it.
        onClickCapture={(event) => {
          const button = (event.target as Element).closest("button");
          setOrigin(originFromElement(button));
        }}
      >
        <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-full">
          <div
            className="absolute inset-x-[15%] -bottom-px h-px bg-gradient-to-r from-transparent via-cyan-300/70 to-transparent"
            style={{ animation: "bottomPulse 9s linear infinite" }}
          />
          <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/25 to-transparent" />
        </div>

        <div className="relative flex flex-wrap items-center justify-center gap-0.5">
          {items.map((item) => (
            <DockButton key={item.id} item={item} />
          ))}
        </div>
      </motion.nav>,
        document.body
      )}

      <PluginShowcaseModal isOpen={pluginsOpen} onClose={closePlugins} />
      <MemoryModal isOpen={memoryOpen} onClose={closeMemory} />
      <ToolsPanel open={activePanel === "tools"} onClose={closePanel} />
      <TasksPanel open={activePanel === "tasks"} onClose={closePanel} />
      <NotificationsPanel open={activePanel === "notifications"} onClose={closePanel} />
      <SettingsPanel open={activePanel === "settings"} onClose={closePanel} />
    </>
  );
}
