"use client";

import { useEffect, useRef } from "react";
import { animate, scrambleText } from "animejs";

/**
 * Scramble-in text (spec §2.6, V6). The final text is server-rendered; when `play` is true the
 * characters scramble through `chars` and settle left to right. Re-plays whenever `text` changes.
 */
export type CounterProps = {
  text: string;
  /** Scramble alphabet; anime range syntax ("0-9", "A-Z0-9"). */
  chars?: string;
  /** ms each character spends scrambling before it settles. */
  settle?: number;
  play?: boolean;
  className?: string;
};

export function Counter({ text, chars = "0-9", settle = 900, play = true, className = "" }: CounterProps) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || !play || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const anim = animate(el, { textContent: scrambleText({ text, chars, settleDuration: settle, perturbation: 0.3 }) });
    return () => {
      anim.cancel();
      el.textContent = text;
    };
  }, [text, chars, settle, play]);

  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      {/* Keyed by text so React swaps the node anime wrote to instead of patching it. */}
      <span key={text} ref={ref} aria-hidden="true">
        {text}
      </span>
    </span>
  );
}
