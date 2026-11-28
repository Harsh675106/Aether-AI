import { useEffect, useState } from "react";

export interface WindowSize {
  width: number;
  height: number;
}

function readSize(): WindowSize {
  if (typeof window === "undefined") {
    return { width: 1440, height: 960 };
  }
  return { width: window.innerWidth, height: window.innerHeight };
}

/** Current viewport size, updated (rAF-throttled) on resize. */
export function useWindowSize(): WindowSize {
  const [size, setSize] = useState<WindowSize>(readSize);

  useEffect(() => {
    let frame: number | null = null;
    const onResize = () => {
      if (frame !== null) return;
      frame = requestAnimationFrame(() => {
        frame = null;
        setSize(readSize());
      });
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (frame !== null) cancelAnimationFrame(frame);
    };
  }, []);

  return size;
}
