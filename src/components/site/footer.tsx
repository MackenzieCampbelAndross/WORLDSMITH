import React from "react";
import { BRAND, LOADER } from "@/content/site";
import { CONTACT } from "@/content/contact";

const MailIcon = () => (
  <svg
    viewBox="0 0 24 24"
    className="h-3.5 w-3.5 shrink-0"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.4"
    aria-hidden="true"
  >
    <rect x="3" y="5.5" width="18" height="13" rx="1.2" />
    <path d="m3.6 7 8.4 6 8.4-6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

export const Footer: React.FC = () => {
  return (
    <footer data-tone="dark" className="relative overflow-hidden border-t border-line-d bg-ink font-body text-paper">
      <div className="flex flex-col gap-4 px-(--edge) pt-8 sm:flex-row sm:items-center sm:justify-between">
        <p className="font-display text-[11px] font-semibold uppercase tracking-[0.24em] text-paper/60">
          {BRAND} · {LOADER.tagline}
        </p>
        <a
          href={`mailto:${CONTACT.email}`}
          className="inline-flex items-center gap-2.5 self-start rounded-sm min-h-11 py-2 font-display text-[12px] tracking-[0.04em] text-paper/70 transition-colors duration-200 hover:text-signal focus-visible:outline-2 focus-visible:outline-offset-[3px] focus-visible:outline-paper sm:self-auto"
        >
          <MailIcon />
          {CONTACT.email}
        </a>
      </div>

      {/* Ghost wordmark: the shared grain-filled .footer-wordmark, tinted toward ink. */}
      <p
        aria-hidden="true"
        className="footer-wordmark mt-[clamp(32px,6vw,96px)] select-none whitespace-nowrap text-center font-cormorant text-[min(12.4vw,179px)] font-semibold tracking-[0.02em]"
        style={{ backgroundColor: "#1b241e", lineHeight: 0.8 }}
      >
        {BRAND}
      </p>
    </footer>
  );
};
