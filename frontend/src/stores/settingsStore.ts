import { create } from "zustand";

const STORAGE_KEY = "aether.settings.v1";

export interface AetherSettings {
  /** Text-to-speech rate (0.6 – 1.6). */
  speechRate: number;
  /** Text-to-speech pitch (0.6 – 1.4). */
  speechPitch: number;
  /** Preferred speechSynthesis voice name; null = automatic. */
  voiceName: string | null;
  /** Whisper language hint: "" = auto-detect. */
  transcriptionLanguage: string;
  /** Keep listening after each reply. */
  continuousListening: boolean;
  /** Tone down decorative animation (dock sheets, scanlines). */
  reducedMotion: boolean;
}

export const DEFAULT_SETTINGS: AetherSettings = {
  speechRate: 1.05,
  speechPitch: 1,
  voiceName: null,
  transcriptionLanguage: "",
  continuousListening: true,
  reducedMotion: false,
};

function load(): AetherSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const parsed = JSON.parse(raw) as Partial<AetherSettings>;
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function save(settings: AetherSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    /* storage unavailable — settings stay in memory for this session */
  }
}

interface SettingsStore {
  settings: AetherSettings;
  update: (patch: Partial<AetherSettings>) => void;
  reset: () => void;
}

export const useSettingsStore = create<SettingsStore>((set, get) => ({
  settings: typeof window === "undefined" ? DEFAULT_SETTINGS : load(),
  update: (patch) => {
    const next = { ...get().settings, ...patch };
    save(next);
    set({ settings: next });
  },
  reset: () => {
    save(DEFAULT_SETTINGS);
    set({ settings: DEFAULT_SETTINGS });
  },
}));
