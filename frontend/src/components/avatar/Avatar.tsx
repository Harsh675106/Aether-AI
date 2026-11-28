import React, { useEffect, useRef, useState } from "react";

import { AetherCore } from "@/components/three/AetherCore";
import { bindCoreToAvatar } from "@/components/three/coreSignal";
import { useAvatarController } from "./AvatarHooks";

interface AvatarProps {
  className?: string;
  size?: number;
}

/**
 * Standalone 3D Aether avatar (its own small WebGL canvas). It mirrors the
 * shared AvatarController — listening, thinking, speaking (lip-sync), blinking
 * and cursor-following eyes — and falls back to a CSS emblem without WebGL.
 */
export const Avatar: React.FC<AvatarProps> = ({ className = "", size = 110 }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const controller = useAvatarController();
  const [fallback, setFallback] = useState(false);
  const [mode, setMode] = useState<string>("idle");

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const core = AetherCore.create(container, { variant: "avatar", quality: size < 140 ? "low" : "high" });
    if (!core) {
      setFallback(true);
      return;
    }
    core.start();
    const unbind = bindCoreToAvatar(core);
    return () => {
      unbind();
      core.dispose();
    };
  }, [size]);

  useEffect(() => {
    let last = "";
    return controller.subscribe((state) => {
      if (state.state !== last) {
        last = state.state;
        setMode(state.state);
      }
    });
  }, [controller]);

  return (
    <div
      aria-label={`Aether avatar, ${mode}`}
      data-state={mode}
      className={`relative shrink-0 ${className}`}
      style={{ width: size, height: size }}
    >
      <div ref={containerRef} className="absolute inset-0" />
      {fallback && (
        <div className="aether-emblem absolute inset-0">
          <span className="aether-emblem__ring" />
          <span className="aether-emblem__ring aether-emblem__ring--inner" />
          <span className="aether-emblem__core" />
        </div>
      )}
    </div>
  );
};
