"use client";

// Free roam ("Walk it freely"): fullscreen requested inside the click, a fixed z-60 overlay where
// fullscreen is refused, the plan-drawing loader (900 ms at least), the 3-slide onboarding deck
// (skippable), Esc and scroll lock. A history entry lets system Back close it. The caller disposes its
// own WebGL stage while `onActive(true)` (one context, one world) and rebuilds on `onActive(false)`.
import dynamic from "next/dynamic";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type Ref } from "react";
import { isolate } from "@/components/ui/drawer";
import { Pill } from "@/components/ui/pill";

const Viewer = dynamic(() => import("./viewer"), { ssr: false, loading: () => <div className="size-full bg-ink" /> });

// The plan drawing plays through at least this long, so a fast world build never flashes the loader.
const LOADER_HOLD_MS = 900;

export interface RoamHandle {
  /** Call from the click handler (fullscreen needs the user gesture). `room` is a ROOMS id. */
  start: (room?: string) => void;
}

const noop = () => () => {};
// Touch copy only where touch is the main pointer: a touchscreen laptop walks with keys and a mouse.
const touch = () => matchMedia("(pointer: coarse)").matches;

function Keycap({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return (
    <kbd
      className={`inline-flex h-6 items-center justify-center rounded-[3px] border border-vellum/25 bg-vellum/10 px-1.5 font-display text-[10px] font-semibold uppercase leading-none tracking-[0.1em] text-vellum shadow-[inset_0_-1.5px_0_rgba(0,0,0,0.45)] ${
        wide ? "min-w-[3.4rem]" : "min-w-6"
      }`}
    >
      {children}
    </kbd>
  );
}

function Tag({ children }: { children: ReactNode }) {
  return <span className="inline-flex items-center border border-signal/30 px-2 py-1 font-display text-[11px] uppercase leading-none tracking-[0.16em] text-signal">{children}</span>;
}

const delay = (s: string) => ({ "--loader-delay": s }) as CSSProperties;

export function Roam({ ref, reduced, onActive }: { ref?: Ref<RoamHandle>; reduced: boolean; onActive: (on: boolean) => void }) {
  const panel = useRef<HTMLDivElement>(null);
  const [started, setStarted] = useState(false);
  const [room, setRoom] = useState<string | undefined>();
  const [mounted, setMounted] = useState(false);
  const [viewerReady, setViewerReady] = useState(false);
  const [loaderGone, setLoaderGone] = useState(false);
  const [immersive, setImmersive] = useState(false);
  const [deckOpen, setDeckOpen] = useState(false);
  const [deckSlide, setDeckSlide] = useState(0);
  const [deckReplay, setDeckReplay] = useState(false);
  const isTouch = useSyncExternalStore(noop, touch, () => false);
  const active = useRef(onActive);
  const opened = useRef({ at: 0, n: 0 }); // open time and session (a late ready from a closed session is dropped)
  useEffect(() => {
    active.current = onActive;
  });

  const stop = useCallback(() => {
    opened.current.n++;
    setStarted(false);
    setMounted(false);
    setViewerReady(false);
    setLoaderGone(false);
    setDeckOpen(false);
    setDeckSlide(0);
    setDeckReplay(false);
    setImmersive(false);
    if (document.fullscreenElement === panel.current) document.exitFullscreen?.().catch(() => undefined);
    active.current(false);
  }, []);

  useImperativeHandle(ref, () => ({
    start(next) {
      opened.current.at = performance.now();
      setRoom(next);
      setStarted(true);
      active.current(true);
      // Must run inside the click gesture; fall back to the fixed overlay where refused (e.g. iOS).
      const el = panel.current;
      if (el && document.fullscreenEnabled) el.requestFullscreen?.().catch(() => setImmersive(true));
      else setImmersive(true);
      history.pushState({ roam: true }, "");
    },
  }));

  // Close by popping our history entry when it is on top; popstate (system Back) also closes.
  const leave = useCallback(() => {
    if (history.state?.roam) history.back();
    stop();
  }, [stop]);
  useEffect(() => {
    if (!started) return;
    window.addEventListener("popstate", stop);
    return () => window.removeEventListener("popstate", stop);
  }, [started, stop]);

  // Activity hides the page with state intact: close free roam so it reopens fresh.
  useLayoutEffect(() => () => stop(), [stop]);

  // Leaving fullscreen (Esc) keeps the walk going in the overlay; Esc there, or Close, ends it.
  useEffect(() => {
    const onChange = () => {
      if (!document.fullscreenElement && started) setImmersive(true);
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [started]);

  useEffect(() => {
    if (!immersive) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && leave();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [immersive, leave]);

  // Modal while open: the page behind is inert, focus moves in and returns to the opener on close.
  useEffect(() => {
    const el = panel.current;
    if (!started || !el) return;
    return isolate(el);
  }, [started]);
  // Focus sits on the panel whenever the deck is not holding it (the deck's button takes it on open).
  useEffect(() => {
    if (started && !deckOpen) panel.current?.focus({ preventScroll: true });
  }, [started, deckOpen]);

  // The page must not scroll under the walk.
  useEffect(() => {
    if (!started) return;
    const prev = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      document.documentElement.style.overflow = prev;
    };
  }, [started]);

  // Mount the viewer once the loader has painted; its world builds in idle slices and links asynchronously behind it.
  useEffect(() => {
    if (!started) return;
    const t = setTimeout(() => setMounted(true), 50);
    return () => clearTimeout(t);
  }, [started]);

  // Keep the loader until its cross-fade has finished, then open the onboarding deck.
  useEffect(() => {
    if (!viewerReady) return;
    const gone = setTimeout(() => setLoaderGone(true), 700);
    const deck = setTimeout(() => {
      setDeckSlide(0);
      setDeckReplay(false);
      setDeckOpen(true);
    }, 700);
    return () => {
      clearTimeout(gone);
      clearTimeout(deck);
    };
  }, [viewerReady]);

  const onReady = useCallback(() => {
    const { at, n } = opened.current;
    const wait = reduced ? 0 : Math.max(0, LOADER_HOLD_MS - (performance.now() - at));
    setTimeout(() => n === opened.current.n && setViewerReady(true), wait);
  }, [reduced]);
  const onGuide = useCallback(() => {
    setDeckSlide(0);
    setDeckReplay(true);
    setDeckOpen(true);
  }, []);

  const slides = [
    {
      eyebrow: "Perspective",
      title: "Choose your vantage",
      body: "Move between first person, a dollhouse cut-away and an elevated overview of the plan, whichever best reads the design.",
      art: (
        <div className="flex flex-wrap gap-2">
          <Tag>First person</Tag>
          <Tag>Overview</Tag>
          <Tag>Dollhouse</Tag>
        </div>
      ),
    },
    {
      eyebrow: "Movement",
      title: "Walk the residence",
      body: isTouch
        ? "Use the joystick on the left half of the screen to move through the space."
        : "Navigate with W A S D or the arrow keys, turn with Q and E, and hold Shift to run. Movement is continuous, so you can pass from the entry hall to the rear garden without leaving the view.",
      art: isTouch ? (
        <Tag>Left half</Tag>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex gap-1">
            {["W", "A", "S", "D"].map((k) => (
              <Keycap key={k}>{k}</Keycap>
            ))}
          </span>
          <span className="font-body text-[11px] text-vellum/40">/</span>
          <span className="flex gap-1">
            {["↑", "↓", "←", "→"].map((k) => (
              <Keycap key={k}>{k}</Keycap>
            ))}
          </span>
          <span className="flex gap-1">
            {["Q", "E"].map((k) => (
              <Keycap key={k}>{k}</Keycap>
            ))}
          </span>
          <span className="font-body text-[11px] text-vellum/40">+</span>
          <Keycap wide>Shift</Keycap>
        </div>
      ),
    },
    {
      eyebrow: "Orientation",
      title: "Look as you move",
      body: isTouch
        ? "Drag on the right half of the screen to look around. The view updates as you move."
        : "Click once inside the scene to capture the cursor, then move to look around. Press Esc to release the cursor or exit fullscreen.",
      art: isTouch ? (
        <Tag>Right half</Tag>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Keycap wide>MOUSE</Keycap>
          <Keycap wide>ESC</Keycap>
        </div>
      ),
    },
  ];
  const lastSlide = deckSlide === slides.length - 1;
  const fade = reduced ? "duration-0" : "duration-700";

  return (
    <div
      ref={panel}
      tabIndex={-1}
      aria-hidden={!started}
      className={`fixed inset-0 z-60 overflow-hidden bg-ink outline-none ${started ? "" : "pointer-events-none invisible"}`}
    >
      {started && mounted && (
        <div className={`absolute inset-0 transition-opacity ${fade} ${viewerReady ? "opacity-100" : "opacity-0"}`}>
          <Viewer reducedMotion={reduced} onReady={onReady} onGuide={onGuide} room={room} />
        </div>
      )}

      {/* Loader: an architectural plan draws itself while the scene compiles. */}
      {started && !loaderGone && (
        <div role="status" aria-live="polite" className={`absolute inset-0 z-20 overflow-hidden bg-ink transition-opacity ${fade} ${viewerReady ? "pointer-events-none opacity-0" : "opacity-100"}`}>
          <div className="pointer-events-none absolute inset-0 grid-lines" style={{ "--grid-line-color": "rgba(159, 232, 196, 0.06)" } as CSSProperties} aria-hidden="true" />
          <div className="relative flex size-full flex-col items-center justify-center gap-4 px-6 sm:gap-6">
            <p className="font-display text-[10px] font-semibold uppercase leading-none tracking-[0.42em] text-vellum/85 sm:text-[11px]">Crestion Labs</p>
            <svg viewBox="0 0 480 260" fill="none" className="w-[58%] max-w-[460px] overflow-visible" aria-hidden="true">
              <rect x="30" y="22" width="420" height="206" stroke="#9FE8C4" strokeOpacity="0.28" strokeWidth="0.7" strokeDasharray="4 7" className="loader-fade" />
              <rect x="68" y="42" width="320" height="160" pathLength={1} stroke="#F0EDE3" strokeWidth="1.1" className="loader-line" style={delay("0.05s")} />
              <rect x="74" y="48" width="308" height="148" pathLength={1} stroke="#F0EDE3" strokeOpacity="0.45" strokeWidth="0.5" className="loader-line" style={delay("0.12s")} />
              <line x1="208" y1="48" x2="208" y2="142" pathLength={1} stroke="#F0EDE3" strokeOpacity="0.7" strokeWidth="0.8" className="loader-line" style={delay("0.24s")} />
              <line x1="74" y1="142" x2="208" y2="142" pathLength={1} stroke="#F0EDE3" strokeOpacity="0.7" strokeWidth="0.8" className="loader-line" style={delay("0.3s")} />
              <line x1="296" y1="48" x2="296" y2="202" pathLength={1} stroke="#F0EDE3" strokeOpacity="0.7" strokeWidth="0.8" className="loader-line" style={delay("0.28s")} />
              <line x1="296" y1="112" x2="382" y2="112" pathLength={1} stroke="#F0EDE3" strokeOpacity="0.7" strokeWidth="0.8" className="loader-line" style={delay("0.36s")} />
              <line x1="208" y1="104" x2="296" y2="104" pathLength={1} stroke="#F0EDE3" strokeOpacity="0.5" strokeWidth="0.8" className="loader-line" style={delay("0.4s")} />
              <path d="M 208 168 A 26 26 0 0 0 182 142" pathLength={1} stroke="#9FE8C4" strokeOpacity="0.6" strokeWidth="0.7" className="loader-line" style={delay("0.46s")} />
              <rect x="88" y="60" width="52" height="40" pathLength={1} stroke="#9FE8C4" strokeOpacity="0.32" strokeWidth="0.6" className="loader-line" style={delay("0.42s")} />
              <rect x="314" y="132" width="58" height="30" pathLength={1} stroke="#9FE8C4" strokeOpacity="0.32" strokeWidth="0.6" className="loader-line" style={delay("0.48s")} />
              <rect x="96" y="162" width="42" height="28" pathLength={1} stroke="#9FE8C4" strokeOpacity="0.32" strokeWidth="0.6" className="loader-line" style={delay("0.52s")} />
              <line x1="68" y1="234" x2="388" y2="234" pathLength={1} stroke="#9FE8C4" strokeOpacity="0.55" strokeWidth="0.6" className="loader-line" style={delay("0.5s")} />
              <line x1="68" y1="229" x2="68" y2="239" pathLength={1} stroke="#9FE8C4" strokeOpacity="0.55" strokeWidth="0.6" className="loader-line" style={delay("0.55s")} />
              <line x1="388" y1="229" x2="388" y2="239" pathLength={1} stroke="#9FE8C4" strokeOpacity="0.55" strokeWidth="0.6" className="loader-line" style={delay("0.55s")} />
              <circle cx="434" cy="52" r="10" pathLength={1} stroke="#9FE8C4" strokeOpacity="0.6" strokeWidth="0.6" className="loader-line" style={delay("0.5s")} />
              <path d="M 434 46 L 434 58 M 434 46 L 430.5 51 M 434 46 L 437.5 51" pathLength={1} stroke="#9FE8C4" strokeOpacity="0.8" strokeWidth="0.6" className="loader-line" style={delay("0.56s")} />
              <text x="68" y="34" className="loader-fade font-display" fill="#9FE8C4" fillOpacity="0.7" fontSize="6.5" letterSpacing="2" style={delay("0.35s")}>GROUND FLOOR</text>
              <text x="430" y="76" className="loader-fade font-display" fill="#9FE8C4" fillOpacity="0.7" fontSize="6.5" letterSpacing="1" style={delay("0.6s")}>N</text>
              <text x="68" y="250" className="loader-fade font-display" fill="#9FE8C4" fillOpacity="0.45" fontSize="6" letterSpacing="1.6" style={delay("0.62s")}>SCALE 1:100</text>
            </svg>
            <div className="flex w-[46%] max-w-[240px] flex-col items-center gap-3">
              <div className="relative h-px w-full overflow-hidden bg-vellum/15">
                <span className="loader-sweep absolute inset-y-0 left-0 w-1/3 bg-signal" />
              </div>
              <p className="loader-breathe font-display text-[9px] uppercase tracking-[0.28em] text-signal/80 sm:text-[10px]">Preparing the world</p>
            </div>
          </div>
        </div>
      )}

      {/* Onboarding deck: shown once before the walk; Skip closes it. */}
      {deckOpen && (
        <>
          <div className="absolute inset-0 z-30" aria-hidden="true" />
          <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center p-4">
            <div
              role="dialog"
              aria-modal="true"
              aria-label="How to explore the house"
              style={{ width: "min(84%, 21rem)", maxHeight: "92%" }}
              className="guide-rise pointer-events-auto relative flex flex-col overflow-y-auto rounded-[18px] border border-signal/25 bg-ink text-vellum shadow-[0_40px_120px_-30px_rgba(0,0,0,0.95)]"
            >
              <div className="relative flex items-center justify-between border-b border-signal/25 bg-forest px-4 py-2.5">
                <span className="font-display text-[11px] uppercase tracking-[0.16em] text-vellum/85">How to explore</span>
                <div className="flex items-center gap-3">
                  <span className="font-display text-[11px] tracking-[0.16em] text-vellum">
                    {String(deckSlide + 1).padStart(2, "0")} / {String(slides.length).padStart(2, "0")}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setDeckOpen(false);
                      setDeckReplay(false);
                    }}
                    className="-my-2.5 -mr-2 inline-flex min-h-11 min-w-11 items-center justify-center px-2 font-display text-[11px] uppercase tracking-[0.16em] text-vellum/70 transition-colors hover:text-vellum focus-visible:outline-2 focus-visible:outline-vellum"
                  >
                    {deckReplay ? "Close" : "Skip"}
                  </button>
                </div>
              </div>
              <div key={deckSlide} className="guide-rise relative px-5 py-5 sm:px-6">
                <span className="font-display text-[11px] uppercase tracking-[0.16em] text-signal/80">{slides[deckSlide].eyebrow}</span>
                <h3 className="mt-2.5 font-accent text-[clamp(1.45rem,4.8vh,2.15rem)] font-normal italic leading-[1.04] tracking-[-0.01em] text-vellum">{slides[deckSlide].title}</h3>
                <p className="mt-3 font-body text-[14px] leading-[1.6] text-vellum/80">{slides[deckSlide].body}</p>
                <div className="mt-4 border-t border-signal/15 pt-4">{slides[deckSlide].art}</div>
              </div>
              <div className="relative border-t border-signal/20 px-4 py-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="hidden items-center gap-1.5 sm:flex" aria-hidden="true">
                    {slides.map((_, i) => (
                      <span key={i} className={`h-px w-5 transition-colors ${i <= deckSlide ? "bg-signal" : "bg-vellum/20"}`} />
                    ))}
                  </div>
                  <div className="ml-auto flex items-center gap-2">
                    {deckSlide > 0 && (
                      <button type="button" onClick={() => setDeckSlide((s) => Math.max(0, s - 1))} className="min-h-11 px-2 font-display text-[11px] uppercase tracking-[0.16em] text-vellum/70 transition-colors hover:text-vellum focus-visible:outline-2 focus-visible:outline-vellum">
                        Back
                      </button>
                    )}
                    <button
                      type="button"
                      autoFocus
                      onClick={() => {
                        if (!lastSlide) setDeckSlide((s) => s + 1);
                        else {
                          setDeckOpen(false);
                          setDeckReplay(false);
                        }
                      }}
                      className="inline-flex min-h-11 items-center gap-2 bg-signal px-4 font-display text-[11px] font-semibold uppercase tracking-[0.16em] text-ink transition-colors hover:bg-vellum focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-vellum"
                    >
                      {lastSlide ? "Start walking" : "Next"}
                      <span aria-hidden="true">→</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {started && (
        <Pill variant="ghost" tone="dark" icon="none" onClick={leave} className="absolute bottom-4 right-4 z-40 bg-ink/60">
          Back to the tour
        </Pill>
      )}
    </div>
  );
}
