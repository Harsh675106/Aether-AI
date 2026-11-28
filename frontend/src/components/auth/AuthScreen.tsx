import { useState, type FormEvent, type ReactNode } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, Eye, EyeOff, Loader2, Lock, Mail, ShieldCheck, User } from "lucide-react";

import { useAuthStore } from "@/services/auth";

type Mode = "sign-in" | "sign-up";

function Field({
  icon,
  label,
  children,
}: {
  icon: ReactNode;
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[11px] font-medium uppercase tracking-[0.2em] text-sky-100/55">{label}</span>
      <span className="group flex items-center gap-3 rounded-2xl border border-white/10 bg-black/30 px-4 transition focus-within:border-cyan-300/50 focus-within:shadow-[0_0_0_3px_rgba(34,211,238,0.12),0_0_24px_rgba(34,211,238,0.12)]">
        <span className="text-cyan-200/50 transition group-focus-within:text-cyan-200">{icon}</span>
        {children}
      </span>
    </label>
  );
}

const INPUT =
  "h-12 min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-white/30";

/** Sign in / create an account. Shown before the dashboard when no one is signed in. */
export function AuthScreen() {
  const signIn = useAuthStore((state) => state.signIn);
  const signUp = useAuthStore((state) => state.signUp);
  const notice = useAuthStore((state) => state.notice);

  const [mode, setMode] = useState<Mode>("sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isSignUp = mode === "sign-up";

  const switchMode = () => {
    setMode(isSignUp ? "sign-in" : "sign-up");
    setError(null);
  };

  const validate = (): string | null => {
    if (isSignUp && !name.trim()) return "Enter your name.";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(email.trim())) return "Enter a valid email address.";
    if (isSignUp && (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password))) {
      return "Use at least 8 characters with letters and numbers.";
    }
    if (!password) return "Enter your password.";
    return null;
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (isSignUp) await signUp(name.trim(), email.trim(), password);
      else await signIn(email.trim(), password);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  };

  const message = error ?? notice;

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-[#02040a] px-4 py-10 text-white">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_60%_40%,rgba(14,116,144,0.28),transparent_55%),radial-gradient(ellipse_at_85%_90%,rgba(249,115,22,0.12),transparent_45%),radial-gradient(ellipse_at_10%_90%,rgba(56,189,248,0.10),transparent_40%)]" />

      <motion.div
        initial={{ opacity: 0, y: 24, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
        className="relative w-full max-w-md"
      >
        <div className="mb-8 flex flex-col items-center text-center">
          <div className="aether-emblem h-16 w-16" aria-hidden="true">
            <span className="aether-emblem__ring" />
            <span className="aether-emblem__ring aether-emblem__ring--inner" />
            <span className="aether-emblem__core" />
          </div>
          <h1 className="aether-wordmark-glow mt-5 text-3xl font-semibold uppercase tracking-[0.38em]">Aether</h1>
          <span className="mt-2 text-[10px] uppercase tracking-[0.42em] text-sky-100/50">Desktop intelligence</span>
        </div>

        <section aria-labelledby="auth-title" className="aether-panel rounded-[2rem] p-6 sm:p-8">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={mode}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.2 }}
            >
              <h2 id="auth-title" className="text-xl font-semibold tracking-tight">
                {isSignUp ? "Create your account" : "Welcome back"}
              </h2>
              <p className="mt-1 text-sm text-white/50">
                {isSignUp
                  ? "Aether keeps your memories and chats private to your account."
                  : "Sign in to continue where you left off."}
              </p>
            </motion.div>
          </AnimatePresence>

          <form onSubmit={submit} noValidate className="mt-6 space-y-4">
            <AnimatePresence initial={false}>
              {isSignUp && (
                <motion.div
                  key="name"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: "auto" }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.25 }}
                  className="overflow-hidden"
                >
                  <Field icon={<User className="h-4 w-4" />} label="Name">
                    <input
                      className={INPUT}
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      placeholder="What should Aether call you?"
                      autoComplete="name"
                      maxLength={120}
                    />
                  </Field>
                </motion.div>
              )}
            </AnimatePresence>

            <Field icon={<Mail className="h-4 w-4" />} label="Email">
              <input
                className={INPUT}
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                placeholder="you@example.com"
                autoComplete="email"
                autoFocus
                maxLength={320}
              />
            </Field>

            <Field icon={<Lock className="h-4 w-4" />} label="Password">
              <input
                className={INPUT}
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder={isSignUp ? "At least 8 characters, letters and numbers" : "Your password"}
                autoComplete={isSignUp ? "new-password" : "current-password"}
                maxLength={256}
              />
              <button
                type="button"
                onClick={() => setShowPassword((value) => !value)}
                className="rounded-lg p-1.5 text-white/40 transition hover:text-white"
                aria-label={showPassword ? "Hide password" : "Show password"}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </Field>

            <div aria-live="polite" className="min-h-[1.25rem]">
              {message && (
                <p role={error ? "alert" : undefined} className={`text-xs ${error ? "text-rose-300" : "text-amber-200/80"}`}>
                  {message}
                </p>
              )}
            </div>

            <motion.button
              type="submit"
              disabled={busy}
              whileTap={{ scale: 0.98 }}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl border border-cyan-300/40 bg-gradient-to-r from-cyan-400/25 via-sky-400/20 to-cyan-400/25 text-sm font-semibold tracking-wide text-cyan-50 shadow-[0_0_30px_rgba(34,211,238,0.18)] transition hover:border-cyan-200/70 hover:shadow-[0_0_40px_rgba(34,211,238,0.3)] disabled:cursor-wait disabled:opacity-60"
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
              {isSignUp ? "Create account" : "Sign in"}
            </motion.button>
          </form>

          <p className="mt-6 text-center text-sm text-white/50">
            {isSignUp ? "Already have an account?" : "New to Aether?"}{" "}
            <button type="button" onClick={switchMode} className="font-medium text-cyan-200 transition hover:text-cyan-100">
              {isSignUp ? "Sign in" : "Create an account"}
            </button>
          </p>
        </section>

        <p className="mt-5 flex items-center justify-center gap-1.5 text-[11px] text-white/35">
          <ShieldCheck className="h-3.5 w-3.5" /> Stored on this computer. Passwords are never saved in plain text.
        </p>
      </motion.div>
    </div>
  );
}
