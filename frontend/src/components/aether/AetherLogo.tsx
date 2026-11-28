import { motion } from "framer-motion";

/** Brand mark: animated emblem + Orbitron wordmark. */
export function AetherLogo() {
  return (
    <motion.div
      initial={{ opacity: 0, y: -16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.7, ease: "easeOut" }}
      className="pointer-events-auto flex shrink-0 items-center gap-3"
    >
      <div className="aether-emblem h-11 w-11" aria-hidden="true">
        <span className="aether-emblem__ring" />
        <span className="aether-emblem__ring aether-emblem__ring--inner" />
        <span className="aether-emblem__core" />
      </div>
      <div className="flex flex-col leading-none">
        <h1 className="aether-wordmark-glow text-[26px] font-semibold uppercase tracking-[0.38em]">
          Aether
        </h1>
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: "100%" }}
          transition={{ delay: 0.5, duration: 0.9 }}
          className="mt-1.5 h-px bg-gradient-to-r from-cyan-400 via-orange-400 to-transparent"
        />
        <span className="mt-1.5 text-[9px] uppercase tracking-[0.42em] text-sky-100/50">
          Desktop intelligence
        </span>
      </div>
    </motion.div>
  );
}
