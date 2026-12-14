import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";

type Common = {
  /** primary: filled CTA with icon disc · ghost: hairline · bar: full-width caps bar. */
  variant?: "primary" | "ghost" | "bar";
  /** Surface the pill sits on. Light flips primary to forest and focus rings to ink. */
  tone?: "dark" | "light";
  /** Trailing glyph. `diag` (↗) rotates 45° on hover. */
  icon?: "arrow" | "diag" | "play" | "none";
  /** sm = 40 px tall with a 24 px disc (nav); its hit area still reaches 44 px. */
  size?: "md" | "sm";
  className?: string;
  children: ReactNode;
};

/** Renders an <a> when `href` is set, otherwise a <button type="button">. */
export type PillProps = Common &
  (
    | ({ href: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, keyof Common | "href">)
    | ({ href?: undefined } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, keyof Common>)
  );

const GLYPH = {
  arrow: <path d="M3 8h10M9 4l4 4-4 4" />,
  diag: <path d="M4.5 11.5l7-7M5.5 4.5h6v6" />,
  play: <path d="M5 3.5v9l7.5-4.5z" fill="currentColor" />,
};

function Glyph({ icon, className }: { icon: keyof typeof GLYPH; className: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
      {GLYPH[icon]}
    </svg>
  );
}

const SKIN = {
  primary: {
    dark: "bg-signal text-ink hover:bg-[#b8eed3]",
    light: "bg-forest text-paper hover:bg-[#184b36]",
  },
  ghost: {
    dark: "border border-paper/35 text-paper backdrop-blur-[8px] [-webkit-backdrop-filter:blur(8px)] hover:border-paper/70",
    light: "border border-ink/35 text-ink backdrop-blur-[8px] [-webkit-backdrop-filter:blur(8px)] hover:border-ink/70",
  },
  bar: {
    dark: "bg-paper text-ink hover:bg-paper/85",
    light: "bg-ink text-paper hover:bg-ink/85",
  },
} as const;

// Disc behind the glyph on primary pills: ink disc + signal glyph on dark, signal disc + ink glyph on light.
const DISC = { dark: "bg-ink text-signal", light: "bg-signal text-ink" } as const;

export function Pill({ variant = "primary", tone = "dark", icon = "arrow", size = "md", className = "", children, ...rest }: PillProps) {
  const bar = variant === "bar";
  const sm = size === "sm";
  const shape = bar
    ? "h-11 w-full justify-between rounded-[10px] px-4 font-display text-[11px] font-semibold uppercase tracking-[0.14em]"
    : `${sm ? "relative h-10 before:absolute before:inset-x-0 before:-inset-y-0.5" : "h-11 pointer-coarse:h-12"} rounded-full font-body text-[13px] font-semibold tracking-[0.02em] ${
        variant === "primary" && icon !== "none" ? (sm ? "pl-4 pr-1" : "pl-5 pr-1.5") : sm ? "px-4" : "px-5"
      }`;
  const focus = tone === "light" ? "focus-visible:outline-ink" : "focus-visible:outline-paper";
  const cls = `group inline-flex shrink-0 select-none items-center gap-3 whitespace-nowrap transition-[background-color,border-color,opacity,scale] duration-150 ease-quart active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-[3px] ${focus} ${SKIN[variant][tone]} ${shape} ${className}`;

  const spin = icon === "diag" ? "transition-transform duration-200 ease-quart group-hover:rotate-45" : "";
  const glyph =
    icon === "none" ? null : variant === "primary" ? (
      <span className={`grid shrink-0 place-items-center rounded-full ${DISC[tone]} ${sm ? "size-6" : "size-8"}`}>
        <Glyph icon={icon} className={`${sm ? "size-3" : "size-3.5"} ${spin}`} />
      </span>
    ) : (
      <Glyph icon={icon} className={`size-3.5 ${spin}`} />
    );

  const inner = (
    <>
      <span>{children}</span>
      {glyph}
    </>
  );

  if (rest.href !== undefined) {
    return (
      <a {...(rest as AnchorHTMLAttributes<HTMLAnchorElement>)} className={cls}>
        {inner}
      </a>
    );
  }
  return (
    <button type="button" suppressHydrationWarning {...(rest as ButtonHTMLAttributes<HTMLButtonElement>)} className={cls}>
      {inner}
    </button>
  );
}
