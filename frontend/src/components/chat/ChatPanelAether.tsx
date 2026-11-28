import { motion, AnimatePresence, type Variants } from "framer-motion";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  BrainCircuit,
  CloudSun,
  Code2,
  Compass,
  FileText,
  Globe,
  Image as ImageIcon,
  Loader2,
  Mic,
  MicOff,
  Newspaper,
  PlayCircle,
  Radio,
  ShoppingCart,
  Sparkles,
  Square,
  Trash2,
  Video,
  Volume2,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { SEND_MESSAGE_EVENT, TOGGLE_VOICE_EVENT } from "@/components/aether/events";
import { LivePanelFx, type LiveFxMode } from "@/components/aether/LivePanelFx";
import { AnimatedCount, MessageActions, MicPulseRing, ThinkingIndicator, TypewriterPlaceholder } from "@/components/chat/ChatParts";
import { MarkdownMessage } from "@/components/chat/Markdown/MarkdownMessage";
import { useChat } from "@/hooks/useChat";
import { useVoiceAssistant } from "@/hooks/useVoiceAssistant";
import { useSmartScroll } from "@/hooks/useSmartScroll";
import { AvatarController } from "@/components/avatar";
import { subscribeAudioLevel } from "@/voice/microphone";
import type { ChatMessage, ChatRouteMode } from "@/types/chat";

const SUGGESTIONS = [
  { text: "What's the latest news in AI today?", icon: Newspaper, tone: "text-cyan-300" },
  { text: "Play lofi beats on YouTube", icon: PlayCircle, tone: "text-orange-300" },
  { text: "Explain how transformers work", icon: BrainCircuit, tone: "text-violet-300" },
  { text: "Search best budget laptops on Amazon", icon: ShoppingCart, tone: "text-amber-300" },
  { text: "What's the weather in Delhi right now?", icon: CloudSun, tone: "text-sky-300" },
  { text: "Write a Python script to rename files", icon: Code2, tone: "text-emerald-300" },
];

const PLACEHOLDER_PHRASES = [
  "Ask Aether anything…",
  "Summarize this page",
  "Who won the match last night?",
  "Open github and search react",
  "Explain recursion with an example",
  "Play some focus music on YouTube",
];

const ROUTE_BADGES: Partial<Record<ChatRouteMode, { label: string; icon: typeof Globe; tone: string }>> = {
  web: { label: "Live web", icon: Globe, tone: "border-cyan-300/30 bg-cyan-400/10 text-cyan-100" },
  local: { label: "Local model", icon: BrainCircuit, tone: "border-violet-300/30 bg-violet-400/10 text-violet-100" },
  browser: { label: "Browser", icon: Compass, tone: "border-sky-300/30 bg-sky-400/10 text-sky-100" },
  page: { label: "This page", icon: FileText, tone: "border-emerald-300/30 bg-emerald-400/10 text-emerald-100" },
  image: { label: "Images", icon: ImageIcon, tone: "border-pink-300/30 bg-pink-400/10 text-pink-100" },
  video: { label: "Videos", icon: Video, tone: "border-orange-300/30 bg-orange-400/10 text-orange-100" },
};

const STATUS_TONE: Record<LiveFxMode, string> = {
  idle: "text-emerald-300",
  listening: "text-cyan-300",
  thinking: "text-violet-300",
  busy: "text-violet-300",
  speaking: "text-sky-300",
  success: "text-emerald-300",
  error: "text-rose-300",
};

const userBubbleVariants: Variants = {
  hidden: { opacity: 0, x: 48, scale: 0.9 },
  show: { opacity: 1, x: 0, scale: 1, transition: { type: "spring", stiffness: 380, damping: 26 } },
};

const assistantBubbleVariants: Variants = {
  hidden: { opacity: 0, x: -36, filter: "blur(8px)" },
  show: { opacity: 1, x: 0, filter: "blur(0px)", transition: { type: "spring", stiffness: 260, damping: 26 } },
};

function pendingStatusLabel(message: ChatMessage): string {
  switch (message.status) {
    case "reading":
      return "Reading the page";
    case "searching":
      return "Searching the web";
    case "generating":
      return message.route === "web" ? "Writing from live sources" : "Writing the answer";
    default:
      return message.route === "web" ? "Searching the web" : "Thinking";
  }
}

function formatTime(timestamp?: number): string {
  if (!timestamp) return "";
  return new Date(timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** Live microphone level bars, updated imperatively (no React re-render per frame). */
function MicLevelMeter({ active }: { active: boolean }) {
  const barsRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    return subscribeAudioLevel((level) => {
      const bars = barsRef.current?.children;
      if (!bars) return;
      for (let index = 0; index < bars.length; index += 1) {
        const bar = bars[index] as HTMLElement;
        const shape = 0.55 + 0.45 * Math.sin((index + 1) * 1.7 + performance.now() / 120);
        const height = Math.max(0.12, Math.min(1, level * 1.6 * shape));
        bar.style.transform = `scaleY(${height})`;
      }
    });
  }, []);
  return (
    <div ref={barsRef} className={`flex h-4 items-center gap-[3px] transition-opacity ${active ? "opacity-100" : "opacity-30"}`} aria-hidden="true">
      {Array.from({ length: 7 }).map((_, index) => (
        <span
          key={index}
          className="block h-4 w-[3px] origin-center rounded-full bg-gradient-to-t from-cyan-400 to-sky-200 transition-transform duration-75"
          style={{ transform: "scaleY(0.12)" }}
        />
      ))}
    </div>
  );
}

interface ChatPanelAetherProps {
  className?: string;
  style?: React.CSSProperties;
}

export function ChatPanelAether({ className = "", style }: ChatPanelAetherProps) {
  const [draft, setDraft] = useState("");
  const [focused, setFocused] = useState(false);
  const [launchKey, setLaunchKey] = useState(0);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const { messages, isStreaming, error, sendMessage, addLocalResponse, clearMessages, stopGenerating } = useChat();
  const voice = useVoiceAssistant(sendMessage, addLocalResponse);

  const voiceState = voice.state;
  const isVoiceRunning = voice.isRunning;
  const phase = voiceState.phase;

  const isListening = voiceState.listening || phase === "listening";
  const isSpeaking = voiceState.speaking || phase === "speaking";
  const isProcessing =
    phase === "processing_speech" ||
    phase === "understanding" ||
    phase === "executing" ||
    phase === "sending_to_chatbot" ||
    phase === "receiving_ai_response" ||
    phase === "converting_to_speech";
  const hasVoiceError = phase === "error" || Boolean(voiceState.error);

  // Drive the avatar from chat + voice state.
  useEffect(() => {
    const controller = AvatarController.getInstance();
    if (error || hasVoiceError) {
      controller.setState("error");
    } else if (isListening) {
      controller.setState("listening");
    } else if (isSpeaking) {
      controller.setState("speaking");
    } else if (isProcessing || isStreaming) {
      controller.setState("thinking");
    } else if (phase === "completed") {
      controller.setState("success");
    } else {
      controller.setState("idle");
    }
  }, [isListening, isProcessing, isStreaming, isSpeaking, error, hasVoiceError, phase]);

  const fxMode: LiveFxMode = error || hasVoiceError
    ? "error"
    : isListening
      ? "listening"
      : isSpeaking
        ? "speaking"
        : isProcessing || isStreaming
          ? "thinking"
          : "idle";

  const lastMessage = messages[messages.length - 1];
  const statusText = useMemo(() => {
    if (fxMode === "error") return "Needs attention";
    if (fxMode === "listening") return voiceState.speechDetected ? "Hearing you" : "Listening";
    if (fxMode === "speaking") return "Speaking";
    if (fxMode === "thinking") {
      return lastMessage?.role === "assistant" && !lastMessage.text ? pendingStatusLabel(lastMessage) : "Working";
    }
    return "Online";
  }, [fxMode, lastMessage, voiceState.speechDetected]);

  // Tap-the-core and Ctrl+Space / Alt+V toggle voice.
  const toggleVoiceRef = useRef(voice.toggle);
  toggleVoiceRef.current = voice.toggle;
  useEffect(() => {
    const onToggle = () => void toggleVoiceRef.current();
    const onKey = (event: KeyboardEvent) => {
      const isShortcut =
        (event.ctrlKey && event.code === "Space") || (event.altKey && event.key.toLowerCase() === "v");
      if (isShortcut) {
        event.preventDefault();
        onToggle();
      }
    };
    window.addEventListener(TOGGLE_VOICE_EVENT, onToggle);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(TOGGLE_VOICE_EVENT, onToggle);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const { containerRef, handleScroll, scrollToBottom, isAtBottom } = useSmartScroll<HTMLDivElement>([
    messages,
    isStreaming,
    voiceState.transcript,
    voiceState.response,
  ]);

  // Auto-size the input up to ~5 lines.
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = "0px";
    input.style.height = `${Math.min(140, input.scrollHeight)}px`;
  }, [draft]);

  const submit = async (text: string) => {
    const message = text.trim();
    if (!message || isStreaming) {
      return;
    }
    setDraft("");
    setLaunchKey((key) => key + 1);
    scrollToBottom("smooth");
    await sendMessage(message, { source: "text" });
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    await submit(draft);
  };

  // Dock panels (Tools, Tasks) can send commands through the chat.
  const submitRef = useRef(submit);
  submitRef.current = submit;
  useEffect(() => {
    const onSend = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text;
      if (text) void submitRef.current(text);
    };
    window.addEventListener(SEND_MESSAGE_EVENT, onSend);
    return () => window.removeEventListener(SEND_MESSAGE_EVENT, onSend);
  }, []);

  const getVoicePhaseLabel = () => {
    switch (phase) {
      case "starting":
        return "Warming up the mic";
      case "listening":
        return voiceState.speechDetected ? "Hearing you" : "Listening";
      case "processing_speech":
        return "Transcribing";
      case "understanding":
        return "Understanding";
      case "executing":
        return "Running command";
      case "sending_to_chatbot":
        return "Thinking";
      case "receiving_ai_response":
        return "Answering";
      case "converting_to_speech":
      case "speaking":
        return "Speaking";
      case "completed":
        return "Ready";
      case "error":
        return "Voice error";
      default:
        return "Voice ready";
    }
  };

  const micTitle = !voice.supported
    ? "Voice engine not supported in this environment"
    : isVoiceRunning
      ? isListening
        ? "Send now (Aether also sends automatically when you pause)"
        : isSpeaking
          ? "Interrupt and listen"
          : "Stop Voice Engine"
      : 'Start Voice Engine (Ctrl + Space, or say "Aether")';

  const hasDraft = draft.trim().length > 0;

  return (
    <motion.aside
      initial={{ opacity: 0, x: -40, rotateY: 8 }}
      animate={{ opacity: 1, x: 0, rotateY: 0 }}
      transition={{ type: "spring", stiffness: 120, damping: 20 }}
      style={style}
      className={`aether-panel pointer-events-auto flex min-h-0 flex-col overflow-hidden rounded-[2rem] text-white ${className}`}
    >
      <LivePanelFx mode={fxMode} pulseKey={lastMessage?.id ?? null} />

      {/* Header */}
      <div className="relative z-10 flex items-center justify-between gap-3 border-b border-white/10 px-5 pb-3 pt-4">
        <div className="flex min-w-0 items-center gap-3">
          <motion.div
            className="aether-emblem h-9 w-9 shrink-0"
            animate={fxMode === "idle" ? { scale: 1 } : { scale: [1, 1.12, 1] }}
            transition={fxMode === "idle" ? { duration: 0.3 } : { repeat: Infinity, duration: 1.1 }}
            aria-hidden="true"
          >
            <span className="aether-emblem__ring" />
            <span className="aether-emblem__ring aether-emblem__ring--inner" />
            <span className="aether-emblem__core" />
          </motion.div>
          <div className="min-w-0">
            <h2 className="chat-title-shine text-lg font-semibold tracking-tight">Live assistant</h2>
            <div className="mt-0.5 flex items-center gap-2 text-[10px] uppercase tracking-[0.26em]">
              <span className="relative flex h-2 w-2">
                <span className={`absolute inline-flex h-full w-full animate-ping rounded-full bg-current opacity-60 ${STATUS_TONE[fxMode]}`} />
                <span className={`relative inline-flex h-2 w-2 rounded-full bg-current ${STATUS_TONE[fxMode]}`} />
              </span>
              <AnimatePresence mode="wait">
                <motion.span
                  key={statusText}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.2 }}
                  className={STATUS_TONE[fxMode]}
                >
                  {statusText}
                </motion.span>
              </AnimatePresence>
              {messages.length > 0 && (
                <span className="text-white/35">
                  · <AnimatedCount value={messages.length} /> msgs
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <AnimatePresence>
            {isVoiceRunning && (
              <motion.div
                initial={{ opacity: 0, scale: 0.6, x: 10 }}
                animate={{ opacity: 1, scale: 1, x: 0 }}
                exit={{ opacity: 0, scale: 0.6, x: 10 }}
                className="inline-flex items-center gap-1.5 rounded-full border border-cyan-400/30 bg-cyan-500/10 px-2.5 py-0.5 text-[10px] uppercase tracking-[0.2em] text-cyan-200"
              >
                <Mic className="h-3 w-3" />
                Voice
              </motion.div>
            )}
          </AnimatePresence>
          <motion.button
            type="button"
            onClick={clearMessages}
            disabled={messages.length === 0}
            whileHover={messages.length ? { scale: 1.05 } : undefined}
            whileTap={{ scale: 0.92 }}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/10 px-3 py-1 text-[10px] uppercase tracking-[0.25em] text-sky-100/80 transition-colors hover:border-rose-300/40 hover:text-rose-100 disabled:opacity-40"
            title="Clear conversation"
          >
            <Trash2 className="h-3 w-3" />
            Clear
          </motion.button>
        </div>
      </div>

      {/* Messages */}
      <div className="relative z-10 min-h-0 flex-1">
        <div ref={containerRef} onScroll={handleScroll} className="h-full overflow-y-auto overflow-x-hidden px-4 py-4 scrollbar-custom">
          <AnimatePresence mode="wait">
            {messages.length === 0 && (
              <motion.div
                key="empty"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, y: -20, filter: "blur(6px)" }}
                transition={{ duration: 0.35 }}
                className="flex h-full flex-col justify-center gap-5 px-1"
              >
                <div>
                  <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: 0.1 }}
                    className="flex items-center gap-2 text-[10px] uppercase tracking-[0.35em] text-orange-200/80"
                  >
                    <motion.span animate={{ rotate: [0, 18, -12, 0] }} transition={{ repeat: Infinity, duration: 3, repeatDelay: 1.5 }}>
                      <Sparkles className="h-4 w-4 text-orange-300" />
                    </motion.span>
                    Ready when you are
                  </motion.div>
                  <h3 className="mt-3 text-[1.65rem] font-semibold leading-tight">
                    {"How can I help you today?".split(" ").map((word, index) => (
                      <motion.span
                        key={`${word}-${index}`}
                        initial={{ opacity: 0, y: 14, filter: "blur(6px)" }}
                        animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                        transition={{ delay: 0.2 + index * 0.07, type: "spring", stiffness: 260, damping: 22 }}
                        className={`mr-[0.28em] inline-block ${index >= 3 ? "chat-title-shine" : "text-white"}`}
                      >
                        {word}
                      </motion.span>
                    ))}
                  </h3>
                  <motion.p
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ delay: 0.7 }}
                    className="mt-2 text-sm leading-6 text-sky-100/60"
                  >
                    Ask anything, drive the floating browser, or tap the mic and just talk. Current events are checked
                    against live web sources automatically.
                  </motion.p>
                </div>
                <motion.div
                  className="flex flex-wrap gap-2"
                  initial="hidden"
                  animate="show"
                  variants={{ hidden: {}, show: { transition: { staggerChildren: 0.06, delayChildren: 0.75 } } }}
                >
                  {SUGGESTIONS.map((suggestion) => {
                    const Icon = suggestion.icon;
                    return (
                      <motion.button
                        key={suggestion.text}
                        type="button"
                        variants={{
                          hidden: { opacity: 0, y: 16, scale: 0.94 },
                          show: { opacity: 1, y: 0, scale: 1, transition: { type: "spring", stiffness: 300, damping: 22 } },
                        }}
                        whileHover={{ y: -3, scale: 1.02 }}
                        whileTap={{ scale: 0.97 }}
                        className="aether-chip chat-suggestion max-w-full justify-start gap-2 px-3 py-2 text-left text-[12px] leading-snug"
                        onClick={() => void submit(suggestion.text)}
                      >
                        <Icon className={`h-4 w-4 shrink-0 ${suggestion.tone}`} />
                        <span>{suggestion.text}</span>
                      </motion.button>
                    );
                  })}
                </motion.div>
              </motion.div>
            )}
          </AnimatePresence>

          <div className="flex flex-col gap-3">
            <AnimatePresence initial={false}>
              {messages.map((message, index) => {
                const isAssistant = message.role === "assistant";
                const isLast = index === messages.length - 1;
                const isLive = isAssistant && isLast && isStreaming;
                const badge = message.route ? ROUTE_BADGES[message.route] : undefined;
                const BadgeIcon = badge?.icon;

                return (
                  <motion.div
                    key={message.id}
                    variants={isAssistant ? assistantBubbleVariants : userBubbleVariants}
                    initial="hidden"
                    animate="show"
                    exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.15 } }}
                    className={`group flex max-w-[94%] flex-col gap-2 rounded-[1.25rem] px-3.5 py-3 text-sm ${
                      isAssistant
                        ? `chat-bubble-ai is-new mr-auto text-slate-100 ${isLive ? "is-streaming" : ""}`
                        : "chat-bubble-user ml-auto text-sky-50"
                    }`}
                  >
                    {isAssistant ? (
                      <>
                        <div className="flex items-center gap-2 text-[10px] uppercase tracking-[0.3em] text-sky-200/70">
                          <Sparkles className={`h-3.5 w-3.5 text-cyan-300 ${isLive ? "animate-spin [animation-duration:3s]" : ""}`} />
                          Aether
                          <AnimatePresence>
                            {badge && BadgeIcon && (
                              <motion.span
                                initial={{ opacity: 0, scale: 0.5, x: -6 }}
                                animate={{ opacity: 1, scale: 1, x: 0 }}
                                transition={{ type: "spring", stiffness: 500, damping: 22 }}
                                className={`ml-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9px] tracking-[0.18em] ${badge.tone}`}
                              >
                                <BadgeIcon className="h-3 w-3" />
                                {badge.label}
                              </motion.span>
                            )}
                          </AnimatePresence>
                          <span className="ml-auto text-[9px] normal-case tracking-normal text-white/30 opacity-0 transition-opacity group-hover:opacity-100">
                            {formatTime(message.createdAt)}
                          </span>
                        </div>
                        {message.text ? (
                          <>
                            <MarkdownMessage content={message.text} />
                            {isLive ? (
                              <span className="chat-caret" aria-hidden="true" />
                            ) : (
                              <div className="-mb-1 flex justify-end">
                                <MessageActions text={message.text} />
                              </div>
                            )}
                          </>
                        ) : isStreaming ? (
                          <ThinkingIndicator label={pendingStatusLabel(message)} route={message.route} />
                        ) : null}
                        {isLive && (
                          <motion.span
                            className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] bg-gradient-to-r from-transparent via-violet-400 to-transparent"
                            animate={{ x: ["-100%", "100%"] }}
                            transition={{ repeat: Infinity, duration: 1.4, ease: "easeInOut" }}
                          />
                        )}
                      </>
                    ) : (
                      <div className="flex items-start gap-2">
                        {message.source === "voice" && <Mic className="mt-1 h-3.5 w-3.5 shrink-0 text-cyan-200/70" />}
                        <p className="whitespace-pre-wrap leading-7 text-sky-50/95">{message.text}</p>
                      </div>
                    )}
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
          <AnimatePresence>
            {error ? (
              <motion.p
                initial={{ opacity: 0, x: -10 }}
                animate={{ opacity: 1, x: [0, -6, 6, -3, 0] }}
                exit={{ opacity: 0 }}
                className="mt-3 text-sm text-rose-300"
              >
                {error}
              </motion.p>
            ) : null}
          </AnimatePresence>
        </div>

        <AnimatePresence>
          {!isAtBottom && (
            <motion.button
              initial={{ opacity: 0, y: 14, scale: 0.6 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 14, scale: 0.6 }}
              whileHover={{ y: 2 }}
              type="button"
              onClick={() => scrollToBottom("smooth")}
              className="absolute bottom-4 right-4 z-20 flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-sky-950/80 text-sky-300 shadow-[0_4px_12px_rgba(56,189,248,0.25)] backdrop-blur-sm transition-colors hover:bg-sky-900"
              aria-label="Scroll to latest message"
            >
              <motion.span animate={{ y: [0, 3, 0] }} transition={{ repeat: Infinity, duration: 1.2 }}>
                <ArrowDown className="h-4 w-4" />
              </motion.span>
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      {/* Composer */}
      <div className="relative z-10 border-t border-white/10 px-4 pb-4 pt-3">
        <AnimatePresence>
          {(isVoiceRunning || hasVoiceError) && (
            <motion.div
              initial={{ opacity: 0, height: 0, marginBottom: 0, scale: 0.96 }}
              animate={{ opacity: 1, height: "auto", marginBottom: 10, scale: 1 }}
              exit={{ opacity: 0, height: 0, marginBottom: 0, scale: 0.96 }}
              transition={{ type: "spring", stiffness: 300, damping: 28 }}
              className={`overflow-hidden rounded-[1.1rem] border px-3.5 py-2 text-xs ${
                hasVoiceError
                  ? "border-rose-400/40 bg-rose-950/60 text-rose-100"
                  : "border-cyan-400/25 bg-gradient-to-r from-cyan-950/50 via-slate-900/50 to-orange-950/30"
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  {hasVoiceError ? (
                    <AlertCircle className="h-4 w-4 shrink-0 text-rose-400" />
                  ) : isListening ? (
                    <MicLevelMeter active={Boolean(voiceState.speechDetected)} />
                  ) : isSpeaking ? (
                    <Volume2 className="h-4 w-4 shrink-0 animate-pulse text-sky-300" />
                  ) : isProcessing ? (
                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-amber-300" />
                  ) : (
                    <Radio className="h-4 w-4 shrink-0 animate-pulse text-cyan-400" />
                  )}

                  <div className="flex min-w-0 flex-col">
                    <AnimatePresence mode="wait">
                      <motion.span
                        key={getVoicePhaseLabel()}
                        initial={{ opacity: 0, y: 5 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -5 }}
                        transition={{ duration: 0.15 }}
                        className={`font-semibold uppercase tracking-[0.2em] ${hasVoiceError ? "text-rose-300" : "text-cyan-100"}`}
                      >
                        {getVoicePhaseLabel()}
                        {!hasVoiceError && phase !== "completed" ? "…" : ""}
                      </motion.span>
                    </AnimatePresence>
                    {voiceState.error ? (
                      <span className="mt-0.5 line-clamp-2 text-[11px] leading-tight text-rose-200/90">
                        {voiceState.error}
                      </span>
                    ) : voiceState.notice ? (
                      <span className="mt-0.5 line-clamp-2 text-[11px] leading-tight text-amber-200/90">
                        {voiceState.notice}
                      </span>
                    ) : voiceState.transcript ? (
                      <span className="truncate text-[11px] italic text-slate-300">“{voiceState.transcript}”</span>
                    ) : isListening ? (
                      <span className="text-[11px] text-slate-400">Speak naturally — I'll send it when you pause.</span>
                    ) : null}
                  </div>
                </div>

                <motion.button
                  type="button"
                  whileHover={{ scale: 1.1 }}
                  whileTap={{ scale: 0.85 }}
                  onClick={() => void voice.stop()}
                  title="Stop voice mode"
                  aria-label="Stop voice mode"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-white/10 bg-black/60 text-white transition-colors hover:bg-black"
                >
                  <Square className="h-3 w-3 fill-current" />
                </motion.button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <form onSubmit={handleSubmit} className="flex items-end gap-2">
          <div className="chat-composer flex min-w-0 flex-1 items-end px-4 py-2.5">
            <div className="relative w-full">
              <TypewriterPlaceholder
                phrases={isVoiceRunning ? ["Voice is on — speak, or type here…"] : PLACEHOLDER_PHRASES}
                active={!draft && !focused}
              />
              <textarea
                ref={inputRef}
                rows={1}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    void submit(draft);
                  }
                }}
                placeholder={focused ? (isVoiceRunning ? "Voice is on — speak, or type here…" : "Ask Aether anything…") : ""}
                aria-label="Message Aether"
                className="relative block max-h-[140px] w-full resize-none bg-transparent text-sm leading-6 text-white outline-none placeholder:text-slate-300/50"
              />
            </div>
          </div>

          <motion.button
            type="button"
            onClick={() => void voice.toggle()}
            disabled={!voice.supported}
            title={micTitle}
            aria-label={micTitle}
            whileHover={voice.supported ? { scale: 1.08 } : undefined}
            whileTap={{ scale: 0.9 }}
            className={`relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border text-sm transition-colors duration-300 ${
              !voice.supported
                ? "cursor-not-allowed border-white/10 bg-white/5 text-slate-500"
                : isVoiceRunning
                  ? isListening
                    ? "border-cyan-300/70 bg-cyan-500/25 text-cyan-100 shadow-[0_0_24px_rgba(34,211,238,0.45)]"
                    : isSpeaking
                      ? "border-sky-300/60 bg-sky-500/20 text-sky-100 shadow-[0_0_20px_rgba(56,189,248,0.4)]"
                      : "border-violet-300/50 bg-violet-500/15 text-violet-100"
                  : "border-white/15 bg-white/5 text-slate-200 hover:border-cyan-300/50 hover:bg-cyan-400/15 hover:text-white"
            }`}
          >
            <MicPulseRing active={isVoiceRunning && isListening} />
            {isVoiceRunning ? (
              isListening ? (
                <Mic className="h-5 w-5" />
              ) : isSpeaking ? (
                <Volume2 className="h-5 w-5" />
              ) : (
                <Loader2 className="h-5 w-5 animate-spin" />
              )
            ) : voice.supported ? (
              <Mic className="h-5 w-5" />
            ) : (
              <MicOff className="h-5 w-5" />
            )}
          </motion.button>

          <AnimatePresence mode="wait" initial={false}>
            {isStreaming ? (
              <motion.button
                key="stop"
                type="button"
                onClick={stopGenerating}
                title="Stop generating"
                aria-label="Stop generating"
                initial={{ scale: 0, rotate: -90 }}
                animate={{ scale: 1, rotate: 0 }}
                exit={{ scale: 0, rotate: 90 }}
                whileTap={{ scale: 0.85 }}
                transition={{ type: "spring", stiffness: 500, damping: 24 }}
                className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-rose-300/40 bg-rose-500/15 text-rose-100 transition-colors hover:bg-rose-500/25"
              >
                <span className="absolute inset-0 animate-ping rounded-full border border-rose-300/30" />
                <Square className="h-4 w-4 fill-current" />
              </motion.button>
            ) : (
              <motion.button
                key="send"
                type="submit"
                disabled={!hasDraft}
                title="Send"
                aria-label="Send message"
                initial={{ scale: 0, rotate: 90 }}
                animate={{
                  scale: hasDraft ? 1.06 : 1,
                  rotate: 0,
                  boxShadow: hasDraft ? "0 0 26px rgba(34,211,238,0.55)" : "0 0 0 rgba(0,0,0,0)",
                }}
                exit={{ scale: 0, rotate: -90 }}
                whileHover={hasDraft ? { scale: 1.12 } : undefined}
                whileTap={{ scale: 0.88 }}
                transition={{ type: "spring", stiffness: 500, damping: 24 }}
                className="relative inline-flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-cyan-300/40 bg-gradient-to-br from-cyan-400/30 to-sky-600/20 text-white disabled:cursor-not-allowed disabled:opacity-40"
              >
                <motion.span
                  key={launchKey}
                  initial={launchKey ? { y: 22, opacity: 0 } : false}
                  animate={{ y: 0, opacity: 1 }}
                  transition={{ type: "spring", stiffness: 400, damping: 20 }}
                >
                  <ArrowUp className="h-5 w-5" />
                </motion.span>
              </motion.button>
            )}
          </AnimatePresence>
        </form>
      </div>
    </motion.aside>
  );
}
