/** Stagger presets for lists inside a DockSheet (cards pop in one after another). */
export const sheetListVariants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.045, delayChildren: 0.25 } },
};

export const sheetItemVariants = {
  hidden: { opacity: 0, y: 18, scale: 0.96, filter: "blur(4px)" },
  show: {
    opacity: 1,
    y: 0,
    scale: 1,
    filter: "blur(0px)",
    transition: { type: "spring" as const, stiffness: 260, damping: 22 },
  },
};
