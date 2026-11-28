import { useEffect, useState, type ReactNode } from "react";
import { motion } from "framer-motion";
import { Languages, LogOut, Mic, RotateCcw, Settings2, Sparkles, UserRound, Volume2 } from "lucide-react";

import { DockSheet, DockSheetHeader } from "@/components/dock/DockSheet";
import { sheetItemVariants, sheetListVariants } from "@/components/dock/sheetMotion";
import { DEFAULT_SETTINGS, useSettingsStore } from "@/stores/settingsStore";
import { useAuthStore } from "@/services/auth";

const LANGUAGES = [
  { value: "", label: "Auto-detect" },
  { value: "en", label: "English" },
  { value: "hi", label: "Hindi" },
  { value: "pa", label: "Punjabi" },
  { value: "es", label: "Spanish" },
  { value: "fr", label: "French" },
  { value: "de", label: "German" },
];

function useVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    const read = () => setVoices(window.speechSynthesis.getVoices?.() ?? []);
    read();
    window.speechSynthesis.addEventListener?.("voiceschanged", read);
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", read);
  }, []);
  return voices;
}

function Section({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <motion.section variants={sheetItemVariants} className="dock-card p-4 sm:p-5">
      <div className="mb-4 flex items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-sky-200">
          {icon}
        </span>
        <h3 className="text-sm font-semibold text-white">{title}</h3>
      </div>
      <div className="flex flex-col gap-4">{children}</div>
    </motion.section>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (value: boolean) => void; label: string; hint: string }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4">
      <span>
        <span className="block text-sm text-white/85">{label}</span>
        <span className="block text-xs text-white/45">{hint}</span>
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={`relative h-6 w-11 shrink-0 rounded-full border transition-colors ${
          checked ? "border-sky-300/60 bg-sky-400/40" : "border-white/15 bg-white/10"
        }`}
      >
        <motion.span
          layout
          transition={{ type: "spring", stiffness: 600, damping: 30 }}
          className={`absolute top-0.5 h-[18px] w-[18px] rounded-full bg-white shadow ${checked ? "right-0.5" : "left-0.5"}`}
        />
      </button>
    </label>
  );
}

function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 flex items-center justify-between text-xs text-white/60">
        {label}
        <span className="font-mono text-sky-200">{value.toFixed(2)}×</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="dock-range w-full"
      />
    </label>
  );
}

interface SettingsPanelProps {
  open: boolean;
  onClose: () => void;
}

export function SettingsPanel({ open, onClose }: SettingsPanelProps) {
  const settings = useSettingsStore((store) => store.settings);
  const update = useSettingsStore((store) => store.update);
  const reset = useSettingsStore((store) => store.reset);
  const voices = useVoices();

  const preview = () => {
    if (!window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance("Hello, I'm Aether. This is how I sound.");
    utterance.rate = settings.speechRate;
    utterance.pitch = settings.speechPitch;
    const voice = voices.find((item) => item.name === settings.voiceName);
    if (voice) utterance.voice = voice;
    window.speechSynthesis.speak(utterance);
  };

  const isDefault = JSON.stringify(settings) === JSON.stringify(DEFAULT_SETTINGS);

  return (
    <DockSheet open={open} onClose={onClose} accent="sky" size="lg" labelledBy="settings-title" zIndex={86}>
      <DockSheetHeader
        icon={<Settings2 className="h-6 w-6" />}
        eyebrow="Preferences"
        title="Settings"
        titleId="settings-title"
        subtitle="Saved on this device and applied immediately."
        onClose={onClose}
        actions={
          <motion.button
            type="button"
            onClick={reset}
            disabled={isDefault}
            whileHover={{ rotate: -120 }}
            className="hidden h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-white/5 text-white/60 transition-colors hover:text-white disabled:opacity-30 sm:flex"
            title="Reset to defaults"
            aria-label="Reset settings to defaults"
          >
            <RotateCcw className="h-4 w-4" />
          </motion.button>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto p-5 sm:p-7">
        <motion.div variants={sheetListVariants} initial="hidden" animate="show" className="grid gap-4 md:grid-cols-2">
          <Section icon={<Volume2 className="h-4 w-4" />} title="Voice output">
            <Slider label="Speaking rate" value={settings.speechRate} min={0.6} max={1.6} step={0.05} onChange={(speechRate) => update({ speechRate })} />
            <Slider label="Pitch" value={settings.speechPitch} min={0.6} max={1.4} step={0.05} onChange={(speechPitch) => update({ speechPitch })} />
            <label className="block">
              <span className="mb-1.5 block text-xs text-white/60">Voice</span>
              <select
                value={settings.voiceName ?? ""}
                onChange={(event) => update({ voiceName: event.target.value || null })}
                className="dock-input w-full px-3 py-2 text-sm text-white"
              >
                <option value="" className="bg-slate-900">Automatic (best match)</option>
                {voices.map((voice) => (
                  <option key={`${voice.name}-${voice.lang}`} value={voice.name} className="bg-slate-900">
                    {voice.name} · {voice.lang}
                  </option>
                ))}
              </select>
            </label>
            <motion.button
              type="button"
              onClick={preview}
              whileTap={{ scale: 0.95 }}
              className="dock-pill inline-flex w-fit items-center gap-2 px-3.5 py-1.5 text-xs"
            >
              <Sparkles className="h-3.5 w-3.5" /> Preview voice
            </motion.button>
          </Section>

          <Section icon={<Mic className="h-4 w-4" />} title="Listening">
            <label className="block">
              <span className="mb-1.5 flex items-center gap-1.5 text-xs text-white/60">
                <Languages className="h-3.5 w-3.5" /> Speech language
              </span>
              <select
                value={settings.transcriptionLanguage}
                onChange={(event) => update({ transcriptionLanguage: event.target.value })}
                className="dock-input w-full px-3 py-2 text-sm text-white"
              >
                {LANGUAGES.map((language) => (
                  <option key={language.value || "auto"} value={language.value} className="bg-slate-900">
                    {language.label}
                  </option>
                ))}
              </select>
              <span className="mt-1.5 block text-[11px] text-white/40">
                Picking your language skips detection and makes transcription faster.
              </span>
            </label>
            <Toggle
              checked={settings.continuousListening}
              onChange={(continuousListening) => update({ continuousListening })}
              label="Keep listening after replies"
              hint="Off = one request per tap of the mic."
            />
          </Section>

          <Section icon={<Sparkles className="h-4 w-4" />} title="Display">
            <Toggle
              checked={settings.reducedMotion}
              onChange={(reducedMotion) => update({ reducedMotion })}
              label="Reduce motion"
              hint="Simpler panel transitions — useful on slower PCs."
            />
          </Section>

          <Section icon={<Settings2 className="h-4 w-4" />} title="Shortcuts">
            <ul className="space-y-2 text-xs text-white/65">
              {[
                ["Ctrl + Space", "Start / send / interrupt voice"],
                ["Alt + V", "Same as above"],
                ["Enter", "Send message"],
                ["Shift + Enter", "New line"],
                ["Esc", "Close the open panel"],
              ].map(([keys, label]) => (
                <li key={keys} className="flex items-center justify-between gap-3">
                  <span>{label}</span>
                  <kbd className="rounded-md border border-white/15 bg-white/5 px-2 py-0.5 font-mono text-[11px] text-sky-100">{keys}</kbd>
                </li>
              ))}
            </ul>
          </Section>
        </motion.div>

        <AccountRow />
      </div>
    </DockSheet>
  );
}

/** "Signed in as … · Sign out" — the only account control in the app. */
function AccountRow() {
  const user = useAuthStore((state) => state.user);
  const signOut = useAuthStore((state) => state.signOut);
  const [signingOut, setSigningOut] = useState(false);
  if (!user) return null;

  return (
    <div className="dock-card mt-4 flex items-center gap-3 px-4 py-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-white/60">
        <UserRound className="h-4 w-4" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[11px] uppercase tracking-[0.18em] text-white/40">Signed in as</p>
        <p className="truncate text-sm text-white/85" title={user.email}>
          {user.name} <span className="text-white/45">· {user.email}</span>
        </p>
      </div>
      <motion.button
        type="button"
        whileTap={{ scale: 0.95 }}
        disabled={signingOut}
        onClick={() => {
          setSigningOut(true);
          void signOut();
        }}
        className="dock-pill inline-flex shrink-0 items-center gap-2 px-3.5 py-1.5 text-xs disabled:opacity-50"
      >
        <LogOut className="h-3.5 w-3.5" /> Sign out
      </motion.button>
    </div>
  );
}
