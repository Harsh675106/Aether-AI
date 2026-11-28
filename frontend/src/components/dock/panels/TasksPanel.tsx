import { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ListTodo, Plus, Sparkles, Trash2 } from "lucide-react";

import { sendToAether } from "@/components/aether/events";
import { DockSheet, DockSheetHeader } from "@/components/dock/DockSheet";

const STORAGE_KEY = "aether.tasks.v1";

interface Task {
  id: string;
  text: string;
  done: boolean;
  createdAt: number;
}

type Filter = "all" | "open" | "done";

function loadTasks(): Task[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as Task[]) : [];
    return Array.isArray(parsed) ? parsed.filter((task) => task && typeof task.text === "string") : [];
  } catch {
    return [];
  }
}

function saveTasks(tasks: Task[]): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(tasks));
  } catch {
    /* storage unavailable */
  }
}

interface TasksPanelProps {
  open: boolean;
  onClose: () => void;
}

export function TasksPanel({ open, onClose }: TasksPanelProps) {
  const [tasks, setTasks] = useState<Task[]>(loadTasks);
  const [draft, setDraft] = useState("");
  const [filter, setFilter] = useState<Filter>("all");

  useEffect(() => {
    if (open) setTasks(loadTasks());
  }, [open]);

  const update = (next: Task[]) => {
    setTasks(next);
    saveTasks(next);
  };

  const addTask = (event: React.FormEvent) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text) return;
    update([{ id: crypto.randomUUID(), text, done: false, createdAt: Date.now() }, ...tasks]);
    setDraft("");
  };

  const visible = useMemo(
    () => tasks.filter((task) => (filter === "all" ? true : filter === "done" ? task.done : !task.done)),
    [tasks, filter]
  );
  const doneCount = tasks.filter((task) => task.done).length;
  const progress = tasks.length ? doneCount / tasks.length : 0;

  return (
    <DockSheet open={open} onClose={onClose} accent="emerald" size="md" labelledBy="tasks-title" zIndex={86} className="h-[min(80vh,46rem)]">
      <DockSheetHeader
        icon={<ListTodo className="h-6 w-6" />}
        eyebrow="Your focus list"
        title="Tasks"
        titleId="tasks-title"
        subtitle={`${tasks.length - doneCount} open · ${doneCount} done`}
        onClose={onClose}
      />

      <div className="flex min-h-0 flex-1 flex-col gap-4 p-5 sm:p-6">
        {/* Progress */}
        <div>
          <div className="mb-1.5 flex items-center justify-between text-[10px] uppercase tracking-[0.3em] text-white/45">
            <span>Progress</span>
            <span>{Math.round(progress * 100)}%</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
            <motion.div
              className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-teal-300 to-cyan-300 shadow-[0_0_14px_rgba(52,211,153,0.7)]"
              animate={{ width: `${progress * 100}%` }}
              transition={{ type: "spring", stiffness: 120, damping: 20 }}
            />
          </div>
        </div>

        <form onSubmit={addTask} className="dock-input flex items-center gap-2 px-3 py-2">
          <input
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder="Add a task… e.g. Review the project report"
            aria-label="New task"
            className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-white/35"
          />
          <motion.button
            type="submit"
            whileTap={{ scale: 0.9, rotate: 90 }}
            disabled={!draft.trim()}
            className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-400/20 text-emerald-100 transition hover:bg-emerald-400/35 disabled:opacity-40"
            aria-label="Add task"
          >
            <Plus className="h-4 w-4" />
          </motion.button>
        </form>

        <div className="flex items-center gap-1.5">
          {(["all", "open", "done"] as Filter[]).map((option) => (
            <button
              key={option}
              type="button"
              onClick={() => setFilter(option)}
              className="relative rounded-full px-3 py-1 text-[10px] uppercase tracking-[0.25em] text-white/70"
            >
              {filter === option && (
                <motion.span
                  layoutId="tasks-filter"
                  className="absolute inset-0 rounded-full border border-emerald-300/40 bg-emerald-400/15"
                  transition={{ type: "spring", stiffness: 400, damping: 30 }}
                />
              )}
              <span className="relative">{option}</span>
            </button>
          ))}
          {doneCount > 0 && (
            <button
              type="button"
              onClick={() => update(tasks.filter((task) => !task.done))}
              className="ml-auto text-[10px] uppercase tracking-[0.2em] text-white/40 transition hover:text-rose-200"
            >
              Clear done
            </button>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {visible.length === 0 ? (
            <motion.div
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              className="flex h-full min-h-40 flex-col items-center justify-center text-center"
            >
              <motion.div
                animate={{ y: [0, -6, 0] }}
                transition={{ repeat: Infinity, duration: 3, ease: "easeInOut" }}
                className="flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-300/20 bg-emerald-400/10 text-emerald-200/70"
              >
                <ListTodo className="h-7 w-7" />
              </motion.div>
              <p className="mt-4 text-sm text-white/70">{filter === "done" ? "Nothing completed yet" : "You're all clear"}</p>
              <p className="mt-1 text-xs text-white/40">Add something above — tasks stay on this device.</p>
            </motion.div>
          ) : (
            <ul className="flex flex-col gap-2">
              <AnimatePresence initial={false}>
                {visible.map((task) => (
                  <motion.li
                    key={task.id}
                    layout
                    initial={{ opacity: 0, x: -30, scale: 0.95 }}
                    animate={{ opacity: 1, x: 0, scale: 1 }}
                    exit={{ opacity: 0, x: 60, scale: 0.9, transition: { duration: 0.2 } }}
                    transition={{ type: "spring", stiffness: 320, damping: 26 }}
                    className="dock-card group flex items-center gap-3 px-3 py-2.5"
                  >
                    <motion.button
                      type="button"
                      whileTap={{ scale: 0.8 }}
                      onClick={() => update(tasks.map((item) => (item.id === task.id ? { ...item, done: !item.done } : item)))}
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border transition ${
                        task.done
                          ? "border-emerald-300 bg-emerald-400/80 text-slate-950 shadow-[0_0_12px_rgba(52,211,153,0.8)]"
                          : "border-white/25 text-transparent hover:border-emerald-300/70"
                      }`}
                      aria-label={task.done ? "Mark as not done" : "Mark as done"}
                    >
                      <Check className="h-3.5 w-3.5" />
                    </motion.button>
                    <span className={`min-w-0 flex-1 text-sm transition ${task.done ? "text-white/35 line-through" : "text-white/90"}`}>
                      {task.text}
                    </span>
                    <div className="flex shrink-0 items-center gap-1 opacity-0 transition group-hover:opacity-100">
                      {!task.done && (
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            window.setTimeout(() => sendToAether(`Help me with this task: ${task.text}`), 180);
                          }}
                          className="flex h-7 items-center gap-1 rounded-full px-2 text-[10px] uppercase tracking-[0.15em] text-emerald-200 transition hover:bg-emerald-400/15"
                          title="Ask Aether to help"
                        >
                          <Sparkles className="h-3 w-3" /> Ask
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => update(tasks.filter((item) => item.id !== task.id))}
                        className="flex h-7 w-7 items-center justify-center rounded-full text-white/40 transition hover:bg-rose-500/15 hover:text-rose-200"
                        aria-label="Delete task"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
          )}
        </div>
      </div>
    </DockSheet>
  );
}
