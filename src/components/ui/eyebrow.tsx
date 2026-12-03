import type { HTMLAttributes } from "react";

/** Tracked-caps micro label with a 6 px dot: signal on dark, forest on light (spec §3.5). */
export type EyebrowProps = { tone?: "dark" | "light"; dot?: boolean } & HTMLAttributes<HTMLParagraphElement>;

export function Eyebrow({ tone = "dark", dot = true, className = "", children, ...rest }: EyebrowProps) {
  return (
    <p
      {...rest}
      className={`flex items-center gap-2.5 font-display text-[11px] font-semibold uppercase leading-none tracking-[0.16em] tabular-nums ${className}`}
    >
      {dot && <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${tone === "dark" ? "bg-signal" : "bg-forest"}`} />}
      <span>{children}</span>
    </p>
  );
}
