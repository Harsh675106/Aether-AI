import { motion } from "framer-motion";
import {
  BrainCircuit,
  Camera,
  Compass,
  FileText,
  Globe,
  Image as ImageIcon,
  Mic,
  MonitorCog,
  PlayCircle,
  Wrench,
} from "lucide-react";

import { sendToAether } from "@/components/aether/events";
import { DockSheet, DockSheetHeader } from "@/components/dock/DockSheet";
import { sheetItemVariants, sheetListVariants } from "@/components/dock/sheetMotion";

interface ToolsPanelProps {
  open: boolean;
  onClose: () => void;
}

const TOOLS = [
  {
    name: "Live web answers",
    icon: Globe,
    tone: "from-cyan-400/30 to-sky-500/10 text-cyan-200",
    description: "Current events, prices, weather and scores are checked against SearXNG and cited.",
    examples: ["What's the latest news in AI today?", "Gold rate in India today", "Who won yesterday's IPL match?"],
  },
  {
    name: "Floating browser",
    icon: Compass,
    tone: "from-sky-400/30 to-indigo-500/10 text-sky-200",
    description: "Open sites, search inside them, click, type and scroll — by voice or text.",
    examples: ["Open github", "Search wireless earbuds on amazon", "Scroll down", "Open the second result"],
  },
  {
    name: "Media control",
    icon: PlayCircle,
    tone: "from-orange-400/30 to-rose-500/10 text-orange-200",
    description: "Play anything on YouTube and control playback in the open page.",
    examples: ["Play lofi beats on YouTube", "Pause", "Skip 30 seconds", "Set speed to 1.5x"],
  },
  {
    name: "Page understanding",
    icon: FileText,
    tone: "from-emerald-400/30 to-teal-500/10 text-emerald-200",
    description: "Reads the page in the floating browser and answers questions about it.",
    examples: ["Summarize this page", "What is this video about", "Explain this article"],
  },
  {
    name: "Image search",
    icon: ImageIcon,
    tone: "from-pink-400/30 to-fuchsia-500/10 text-pink-200",
    description: "Finds images and opens them in the viewer with sessions you can revisit.",
    examples: ["Show me pictures of the northern lights", "Find wallpapers of mountains"],
  },
  {
    name: "Memory",
    icon: BrainCircuit,
    tone: "from-violet-400/30 to-purple-500/10 text-violet-200",
    description: "Remembers facts and preferences you share and recalls them later.",
    examples: ["Remember that I prefer Python", "What do you know about me?"],
  },
  {
    name: "Screenshots",
    icon: Camera,
    tone: "from-teal-400/30 to-cyan-500/10 text-teal-200",
    description: "Captures the floating browser and stores it in Files.",
    examples: ["Take a screenshot", "Take a full page screenshot"],
  },
  {
    name: "Desktop",
    icon: MonitorCog,
    tone: "from-amber-400/30 to-yellow-500/10 text-amber-200",
    description: "Opens safe local apps and folders, and answers date/time instantly.",
    examples: ["Open calculator", "Open my downloads folder", "What's the time?"],
  },
];

export function ToolsPanel({ open, onClose }: ToolsPanelProps) {
  const run = (example: string) => {
    onClose();
    // Let the sheet start closing before the chat reacts.
    window.setTimeout(() => sendToAether(example), 180);
  };

  return (
    <DockSheet open={open} onClose={onClose} accent="cyan" size="xl" labelledBy="tools-title" zIndex={86}>
      <DockSheetHeader
        icon={<Wrench className="h-6 w-6" />}
        eyebrow="Aether capabilities"
        title="Tools"
        titleId="tools-title"
        subtitle={
          <span className="inline-flex items-center gap-1.5">
            <Mic className="h-3.5 w-3.5" /> Click any example to run it — or say it with voice mode.
          </span>
        }
        onClose={onClose}
      />
      <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-7">
        <motion.div
          variants={sheetListVariants}
          initial="hidden"
          animate="show"
          className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
          style={{ perspective: 1200 }}
        >
          {TOOLS.map((tool, index) => {
            const Icon = tool.icon;
            return (
              <motion.article
                key={tool.name}
                variants={sheetItemVariants}
                whileHover={{ y: -6, rotateX: 5, rotateY: index % 2 ? -5 : 5 }}
                transition={{ type: "spring", stiffness: 300, damping: 20 }}
                className="dock-card flex flex-col p-4"
              >
                <div className="flex items-center gap-3">
                  <motion.div
                    whileHover={{ rotate: [0, -12, 12, 0] }}
                    transition={{ duration: 0.5 }}
                    className={`flex h-11 w-11 items-center justify-center rounded-xl border border-white/10 bg-gradient-to-br ${tool.tone}`}
                  >
                    <Icon className="h-5 w-5" />
                  </motion.div>
                  <h3 className="text-sm font-semibold text-white">{tool.name}</h3>
                </div>
                <p className="mt-3 text-xs leading-5 text-white/55">{tool.description}</p>
                <div className="mt-4 flex flex-wrap gap-1.5">
                  {tool.examples.map((example) => (
                    <button
                      key={example}
                      type="button"
                      onClick={() => run(example)}
                      className="dock-pill px-2.5 py-1 text-left text-[11px]"
                      title="Run this in the chat"
                    >
                      {example}
                    </button>
                  ))}
                </div>
              </motion.article>
            );
          })}
        </motion.div>
      </div>
    </DockSheet>
  );
}
