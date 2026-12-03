import type { HTMLAttributes } from "react";

/** 26 px tag (spec §3.5): translucent dark or light, or the signal accent with ink text. */
export type ChipProps = { variant?: "dark" | "light" | "signal" } & HTMLAttributes<HTMLSpanElement>;

const SKIN = {
  dark: "bg-[rgba(11,16,13,.82)] text-paper",
  light: "bg-[rgba(240,237,227,.7)] text-ink",
  signal: "bg-signal text-ink",
} as const;

export function Chip({ variant = "dark", className = "", children, ...rest }: ChipProps) {
  return (
    <span
      {...rest}
      className={`inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-full px-3 font-display text-[11px] font-medium tabular-nums ${SKIN[variant]} ${className}`}
    >
      {children}
    </span>
  );
}
