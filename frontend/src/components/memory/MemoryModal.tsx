import { useCallback, useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import {
  BrainCircuit,
  Clock3,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";

import { apiDelete, apiGet } from "@/services/apiClient";
import { DockSheet } from "@/components/dock/DockSheet";
import { sheetItemVariants, sheetListVariants } from "@/components/dock/sheetMotion";

type MemoryItem = {
  id: string;
  content: string;
  source: string;
  conversation_id?: string | null;
  created_at?: string | null;
  distance?: number | null;
};

type MemoryResponse = {
  memories: MemoryItem[];
  count: number;
  query?: string;
};

type MemoryModalProps = {
  isOpen: boolean;
  onClose: () => void;
};

function formatDate(value?: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export function MemoryModal({ isOpen, onClose }: MemoryModalProps) {
  const [query, setQuery] = useState("");
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const loadMemories = useCallback(async (searchQuery = "") => {
    const request = ++requestId.current;
    setLoading(true);
    setError(null);
    const path = searchQuery
      ? `/memory/search?q=${encodeURIComponent(searchQuery)}&limit=50`
      : "/memory?limit=100";
    try {
      const response = await apiGet<MemoryResponse>(path);
      if (request !== requestId.current) return;
      setMemories(response.memories ?? []);
      setCount(response.count ?? response.memories?.length ?? 0);
    } catch (caught) {
      if (request !== requestId.current) return;
      setError(caught instanceof Error ? caught.message : "Unable to load Aether memories.");
      setMemories([]);
      setCount(0);
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen) void loadMemories();
    else requestId.current += 1;
  }, [isOpen, loadMemories]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  const handleSearch = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalized = query.trim();
    if (normalized) void loadMemories(normalized);
    else void loadMemories();
  };

  const [deletingId, setDeletingId] = useState<string | null>(null);

  /** Forget a memory Aether got wrong or should no longer use. */
  const forgetMemory = async (memory: MemoryItem) => {
    if (!memory.id || deletingId) return;
    setDeletingId(memory.id);
    setError(null);
    try {
      await apiDelete(`/memory/${encodeURIComponent(memory.id)}`);
      setMemories((current) => current.filter((item) => item.id !== memory.id));
      setCount((current) => Math.max(0, current - 1));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Unable to forget that memory.");
    } finally {
      setDeletingId(null);
    }
  };

  const showAll = () => {
    setQuery("");
    void loadMemories();
  };

  return (
    <DockSheet open={isOpen} onClose={onClose} accent="violet" size="lg" labelledBy="memory-title" zIndex={82} className="h-[min(84vh,52rem)]">
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_top_left,_rgba(167,139,250,0.14),transparent_35%),radial-gradient(circle_at_bottom_right,_rgba(34,211,238,0.09),transparent_35%)]" />
            <header className="relative border-b border-white/10 px-5 py-5 sm:px-8 sm:py-7">
              <div className="flex items-start justify-between gap-5">
                <div className="flex min-w-0 items-center gap-3.5">
                  <div className="dock-sheet__icon relative flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl">
                    <BrainCircuit className="h-6 w-6" />
                  </div>
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.34em] text-violet-200/75">
                      <Sparkles className="h-3.5 w-3.5" /> Aether recall
                    </p>
                    <h2 id="memory-title" className="dock-sheet__title mt-1 text-2xl font-semibold tracking-tight">
                      Memory
                    </h2>
                    <p className="mt-1 text-xs text-slate-300/55">
                      Personal facts and preferences Aether remembers across sessions. Remove anything that is wrong.
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void loadMemories(query.trim())}
                    disabled={loading}
                    title="Refresh memories"
                    aria-label="Refresh memories"
                    className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-white/60 transition hover:border-violet-200/25 hover:text-white disabled:opacity-50"
                  >
                    <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close memory"
                    className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] text-white/60 transition hover:border-white/25 hover:text-white"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>
              </div>

              <form onSubmit={handleSearch} className="mt-5 flex gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search className="absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-violet-200/50" />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="Search what Aether remembers..."
                    aria-label="Search memory"
                    className="h-12 w-full rounded-2xl border border-white/10 bg-white/[0.04] pl-11 pr-4 text-sm text-white outline-none transition placeholder:text-white/35 focus:border-violet-200/35 focus:bg-white/[0.07]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loading}
                  className="inline-flex h-12 items-center gap-2 rounded-2xl border border-violet-200/25 bg-violet-300/10 px-4 text-sm font-medium text-violet-100 transition hover:bg-violet-300/20 disabled:opacity-50"
                >
                  {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
                  <span className="hidden sm:inline">Search</span>
                </button>
              </form>
              <div className="mt-3 flex items-center justify-between gap-3 text-[11px] text-white/40">
                <span>{query.trim() ? "Semantic search" : "All memories"}</span>
                <div className="flex items-center gap-3">
                  <span>{count} {count === 1 ? "memory" : "memories"}</span>
                  {query.trim() && (
                    <button type="button" onClick={showAll} className="text-violet-200/75 transition hover:text-violet-100">
                      Show all
                    </button>
                  )}
                </div>
              </div>
            </header>

            <main className="relative min-h-0 flex-1 overflow-y-auto p-4 sm:p-7">
              {error && (
                <div role="alert" className="mb-4 rounded-xl border border-rose-300/20 bg-rose-400/10 px-4 py-3 text-sm text-rose-100">
                  {error}
                </div>
              )}
              {loading && memories.length === 0 ? (
                <div className="flex min-h-64 flex-col items-center justify-center gap-3 text-violet-100/65">
                  <Loader2 className="h-8 w-8 animate-spin" />
                  <span className="text-xs uppercase tracking-[0.24em]">Reaching into memory</span>
                </div>
              ) : memories.length ? (
                <motion.div variants={sheetListVariants} initial="hidden" animate="show" className="grid gap-3 md:grid-cols-2">
                  {memories.map((memory, index) => (
                    <motion.article
                      key={memory.id || `${memory.content}-${index}`}
                      variants={sheetItemVariants}
                      whileHover={{ y: -4, scale: 1.01 }}
                      className="dock-card p-4 sm:p-5"
                    >
                      <div className="flex items-start gap-2">
                        <p className="min-w-0 flex-1 text-sm leading-6 text-slate-100/90">{memory.content}</p>
                        {memory.id && (
                          <button
                            type="button"
                            onClick={() => void forgetMemory(memory)}
                            disabled={deletingId !== null}
                            title="Forget this memory"
                            aria-label={`Forget: ${memory.content}`}
                            className="-mr-1 -mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/35 transition hover:bg-rose-400/10 hover:text-rose-200 disabled:opacity-40"
                          >
                            {deletingId === memory.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                          </button>
                        )}
                      </div>
                      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-white/[0.07] pt-3 text-[10px] uppercase tracking-[0.13em] text-white/35">
                        <span className="rounded-full border border-violet-200/10 bg-violet-300/[0.06] px-2 py-1 text-violet-100/60">
                          {memory.source || "conversation"}
                        </span>
                        {formatDate(memory.created_at) && (
                          <span className="inline-flex items-center gap-1">
                            <Clock3 className="h-3 w-3" />
                            {formatDate(memory.created_at)}
                          </span>
                        )}
                        {memory.conversation_id && (
                          <span className="ml-auto max-w-40 truncate" title={memory.conversation_id}>
                            Conversation {memory.conversation_id.slice(0, 8)}
                          </span>
                        )}
                      </div>
                    </motion.article>
                  ))}
                </motion.div>
              ) : (
                <div className="flex min-h-64 flex-col items-center justify-center text-center">
                  <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-violet-200/15 bg-violet-300/[0.06] text-violet-100/55">
                    <BrainCircuit className="h-7 w-7" />
                  </div>
                  <p className="mt-4 text-sm font-medium text-white/75">
                    {query.trim() ? "No related memories found" : "Aether's memory is ready"}
                  </p>
                  <p className="mt-1 max-w-md text-xs leading-5 text-white/40">
                    {query.trim()
                      ? "Try a different phrase, or show all stored memories."
                      : "As Aether learns useful personal facts and preferences from conversations, they will appear here."}
                  </p>
                </div>
              )}
            </main>
    </DockSheet>
  );
}
