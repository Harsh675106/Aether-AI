import { create } from "zustand";

/** Panels that open from the bottom dock and are owned by the dock itself. */
export type DockPanel = "tools" | "tasks" | "notifications" | "settings";

export interface DockOrigin {
  x: number;
  y: number;
}

interface DockStore {
  active: DockPanel | null;
  /** Screen point the most recent sheet should grow out of (the clicked dock button). */
  origin: DockOrigin | null;
  setOrigin: (origin: DockOrigin | null) => void;
  open: (panel: DockPanel, origin?: DockOrigin) => void;
  toggle: (panel: DockPanel, origin?: DockOrigin) => void;
  close: () => void;
}

export const useDockStore = create<DockStore>((set, get) => ({
  active: null,
  origin: null,
  setOrigin: (origin) => set({ origin }),
  open: (panel, origin) => set({ active: panel, origin: origin ?? get().origin }),
  toggle: (panel, origin) =>
    set((state) =>
      state.active === panel ? { active: null } : { active: panel, origin: origin ?? state.origin }
    ),
  close: () => set({ active: null }),
}));

/** Centre of an element, used as the origin for the sheet animation. */
export function originFromElement(element: Element | null): DockOrigin | null {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
}
