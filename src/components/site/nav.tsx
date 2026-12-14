"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, MotionConfig, motion } from "motion/react";
import { Pill } from "@/components/ui/pill";
import { BRAND, NAV, NAV_LINKS } from "@/content/site";
import { DUR, EASE } from "@/lib/ease";
import { useLanding } from "./context";

export type NavProps = {
  signedIn: boolean;
  /** Opens the auth overlay (useAuth().openAuth). */
  onLogin: () => void;
  /** Signs out (useAuth().logout). */
  onLogout: () => void;
};

const FOCUS = "rounded-sm outline-offset-4 focus-visible:outline-2";
const TEXT = `font-body text-[13px] font-medium whitespace-nowrap transition-colors duration-200 ${FOCUS}`;

const HomeIcon = () => (
  <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" fill="none" aria-hidden="true">
    <path
      d="M2.5 7.2 8 2.5l5.5 4.7v6a.8.8 0 0 1-.8.8H3.3a.8.8 0 0 1-.8-.8v-6Z"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinejoin="round"
    />
    <path d="M6.2 14V9.6h3.6V14" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
  </svg>
);

/** Floating glass nav pill. Login / Log out here is the site's only login entry point. */
export function Nav({ signedIn, onLogin, onLogout }: NavProps) {
  const { ready } = useLanding();
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const header = useRef<HTMLElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const menuBtn = useRef<HTMLButtonElement>(null);

  // Active link: the linked section that crosses the viewport's middle line. A section drawn under another one's
  // box (Explore under the hero's last viewport) marks its visible span with a [data-nav] element instead.
  useEffect(() => {
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const id = (e.target as HTMLElement).dataset.nav ?? e.target.id;
          if (e.isIntersecting) setActive(id);
          else setActive((a) => (a === id ? null : a));
        }
      },
      { rootMargin: "-50% 0px -50% 0px" },
    );
    for (const l of NAV_LINKS) {
      const el = document.querySelector(`[data-nav="${l.id}"]`) ?? document.getElementById(l.id);
      if (el) io.observe(el);
    }
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!open) return;
    const html = document.documentElement;
    html.style.overflow = "hidden";
    // Page behind the sheet leaves the a11y tree; no aria-modal, since the close button lives in the header, outside the sheet.
    const behind = [...document.querySelectorAll<HTMLElement>("main, footer")].filter((n) => !n.inert);
    behind.forEach((n) => (n.inert = true));
    sheet.current?.querySelector("a")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      menuBtn.current?.focus();
    };
    // Tabbing out of the pill and sheet closes the sheet rather than trapping focus.
    const onFocus = (e: FocusEvent) => {
      const t = e.target as Node;
      if (!header.current?.contains(t) && !sheet.current?.contains(t)) setOpen(false);
    };
    const wide = matchMedia("(min-width: 900px)");
    const onWide = () => wide.matches && setOpen(false);
    addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocus);
    wide.addEventListener("change", onWide);
    return () => {
      html.style.overflow = "";
      behind.forEach((n) => (n.inert = false));
      removeEventListener("keydown", onKey);
      document.removeEventListener("focusin", onFocus);
      wide.removeEventListener("change", onWide);
    };
  }, [open]);

  const close = () => setOpen(false);
  const auth = () => {
    close();
    if (signedIn) onLogout();
    else onLogin();
  };

  return (
    // "user": transforms jump for prefers-reduced-motion. Read at animation time, so it holds even though `reduced` is false at hydration.
    // Pill width floors at 840 px from 1200 px up: the signed-in row needs about 815 px and 66vw is only 792 px there.
    <MotionConfig reducedMotion="user">
      <motion.header
        ref={header}
        initial={{ opacity: 0, y: -12 }}
        animate={ready ? { opacity: 1, y: 0 } : undefined}
        transition={{ duration: 0.42, ease: EASE.expo, delay: 0.2 }}
        className="glass-l fixed inset-x-0 top-4 z-40 mx-auto flex h-[52px] w-[calc(100vw-24px)] items-center gap-4 rounded-full border border-ink/6 pr-2 pl-5 text-ink shadow-[0_10px_30px_-12px_rgba(11,16,13,0.25)] desk:h-14 desk:gap-6 desk:pl-7 min-[1200px]:w-[clamp(840px,66vw,1040px)]"
      >
        <a id="wordmark" href="#top" onClick={close} className={`inline-flex min-h-11 shrink-0 items-center font-cormorant text-[15px] font-semibold tracking-[0.2em] whitespace-nowrap focus-visible:outline-ink ${FOCUS}`}>
          {BRAND}
        </a>

        <nav aria-label={NAV.sections} className="hidden flex-1 justify-center desk:flex">
          <ul className="flex gap-8">
            {NAV_LINKS.map((l) => {
              const on = active === l.id;
              return (
                <li key={l.id}>
                  <a
                    href={`#${l.id}`}
                    aria-current={on ? "true" : undefined}
                    className={`relative -my-3 block min-w-11 py-3 text-center focus-visible:outline-ink ${TEXT} ${on ? "text-ink" : "text-ink/70 hover:text-ink"}`}
                  >
                    {l.label}
                    <span
                      aria-hidden="true"
                      className={`absolute bottom-1 left-1/2 size-1 -translate-x-1/2 rounded-full bg-forest transition-[opacity,scale] duration-200 ease-quart ${on ? "scale-100 opacity-100" : "scale-0 opacity-0"}`}
                    />
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="ml-auto flex shrink-0 items-center gap-3 desk:ml-0 desk:gap-6">
          {signedIn ? (
            <Link
              href={NAV.dashboard.href}
              onClick={close}
              aria-label="Go to Dashboard"
              className={`-mx-2 inline-flex min-h-11 items-center gap-1.5 px-2 text-ink/70 hover:text-ink focus-visible:outline-ink ${TEXT}`}
            >
              <HomeIcon />
              <span>Home</span>
            </Link>
          ) : (
            <button
              type="button"
              suppressHydrationWarning
              onClick={auth}
              className={`-mx-2 inline-flex min-h-11 items-center px-2 text-ink/70 hover:text-ink focus-visible:outline-ink ${TEXT}`}
            >
              {NAV.login}
            </button>
          )}
          <span className="hidden desk:block">
            <Pill href={NAV.cta.href} tone="light" size="sm" icon="diag">
              {NAV.cta.label}
            </Pill>
          </span>
          <button
            ref={menuBtn}
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            aria-controls="nav-sheet"
            aria-label={open ? NAV.menuClose : NAV.menuOpen}
            className="grid size-11 place-items-center rounded-full bg-ink text-paper outline-offset-[3px] focus-visible:outline-2 focus-visible:outline-ink desk:hidden"
          >
            <span aria-hidden="true" className="relative block h-2.5 w-4">
              <span className={`absolute inset-x-0 top-[5px] h-px bg-current transition-[translate,rotate] duration-300 ease-expo ${open ? "translate-y-0 rotate-45" : "-translate-y-[5px]"}`} />
              <span className={`absolute inset-x-0 top-[5px] h-px bg-current transition-[translate,rotate] duration-300 ease-expo ${open ? "translate-y-0 -rotate-45" : "translate-y-[4px]"}`} />
            </span>
          </button>
        </div>
      </motion.header>

      {/* Mobile sheet sits under the pill (z 39) so the close button stays on top. Outside the header: its transform would trap `fixed`. */}
      <AnimatePresence>
        {open && (
          <motion.div
            id="nav-sheet"
            ref={sheet}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: DUR.drawer / 1000, ease: EASE.quart }}
            className="fixed inset-0 z-39 flex flex-col overflow-y-auto overscroll-contain bg-ink px-[max(24px,var(--inset))] pt-28 pb-[max(32px,env(safe-area-inset-bottom))] text-paper desk:hidden"
          >
            <nav aria-label={NAV.menu}>
              <ul>
                {[...NAV_LINKS.map((l) => ({ key: l.id, href: `#${l.id}`, label: l.label })), ...(signedIn ? [{ key: "dash", href: NAV.dashboard.href, label: NAV.dashboard.label }] : [])].map((l, i) => {
                  const on = active === l.key;
                  const cls = `group flex items-baseline gap-3 py-1.5 font-cormorant text-[40px] leading-[1.15] transition-colors duration-200 focus-visible:outline-paper ${FOCUS} ${on ? "text-paper" : "text-paper/75 hover:text-paper"}`;
                  const inner = (
                    <>
                      {l.label}
                      {on && <span aria-hidden="true" className="size-1.5 self-center rounded-full bg-signal" />}
                    </>
                  );
                  return (
                    <motion.li
                      key={l.key}
                      initial={{ opacity: 0, y: 24 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: DUR.reveal / 1000, ease: EASE.expo, delay: 0.06 + i * 0.04 }}
                      className="border-b border-line-d"
                    >
                      {l.key === "dash" ? (
                        <Link href={l.href} onClick={close} className={cls}>
                          {inner}
                        </Link>
                      ) : (
                        <a href={l.href} onClick={close} aria-current={on ? "true" : undefined} className={cls}>
                          {inner}
                        </a>
                      )}
                    </motion.li>
                  );
                })}
              </ul>
            </nav>
            <motion.div
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: DUR.reveal / 1000, ease: EASE.expo, delay: 0.26 }}
              className="mt-auto pt-6"
            >
              <Pill href={NAV.cta.href} onClick={close} tone="dark" className="w-full justify-between">
                {NAV.cta.label}
              </Pill>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </MotionConfig>
  );
}
