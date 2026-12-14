"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { motion, useScroll, useTransform } from "motion/react";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Pill } from "@/components/ui/pill";
import { FILM } from "@/content/film";
import { useLanding } from "./context";

// Framed scale: the stage starts at 90 % of its box and grows to fill it.
const FRAMED = 0.9;
const VISIBLE = 0.4;

const ICON = {
  play: <path d="M7 4.5v11l9-5.5z" fill="currentColor" stroke="none" />,
  pause: <path d="M7.5 4.5v11M12.5 4.5v11" strokeWidth="2.2" />,
  on: <path d="M3.5 8h3l4-3.5v11l-4-3.5h-3zM13.5 7.5a3.5 3.5 0 010 5M15.5 5.5a6.5 6.5 0 010 9" />,
  off: <path d="M3.5 8h3l4-3.5v11l-4-3.5h-3zM13.5 8l4 4M17.5 8l-4 4" />,
};

function Icon({ d }: { d: keyof typeof ICON }) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="size-5">
      {ICON[d]}
    </svg>
  );
}

const CONTROL =
  "grid size-11 bg-ink/70 place-items-center rounded-full border border-paper/25 text-paper transition-[border-color,scale] duration-150 ease-quart hover:border-paper/60 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-paper";

/** Brand film after the tour: grows from a framed 16:9 stage to full-bleed as it scrolls in, plays muted while on screen. */
export function Film() {
  const { reduced } = useLanding();
  const stage = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const seen = useRef(false);
  // The visitor's play/pause choice; null until they press one, then it overrides autoplay.
  const want = useRef<boolean | null>(null);
  const [near, setNear] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [sound, setSound] = useState(false);
  const [started, setStarted] = useState(false);

  const { scrollYProgress } = useScroll({ target: stage, offset: ["start end", "center center"] });
  const scale = useTransform(scrollYProgress, [0, 1], [FRAMED, 1]);
  const radius = useTransform(scrollYProgress, [0.6, 1], [16, 0]);
  // The controls sit outside the scaled frame (true 44 px targets) and track its bottom-right corner; cqw: the box width.
  const corner = useTransform(scale, (k) => `translate(${(-(1 - k) * 50).toFixed(3)}cqw, ${(-(1 - k) * 28.125).toFixed(3)}cqw)`);

  const sync = useCallback(() => {
    const v = video.current;
    if (!v) return;
    const on = seen.current && (want.current ?? !reduced);
    if (on && v.paused) v.play().catch(() => {});
    else if (!on && !v.paused) v.pause();
  }, [reduced]);

  // Metadata only once the stage is within a viewport; nothing is fetched before that but the poster.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    // React may not reflect `muted` onto a hydrated element; muted autoplay needs it.
    if (video.current) video.current.muted = true;
    const io = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) return;
        setNear(true);
        io.disconnect();
      },
      { rootMargin: "100% 0px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        seen.current = e.isIntersecting && e.intersectionRatio >= VISIBLE;
        sync();
      },
      { threshold: [0, VISIBLE] },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [sync]);

  const togglePlay = () => {
    const v = video.current;
    if (!v) return;
    want.current = v.paused;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };

  const toggleSound = () => {
    const v = video.current;
    if (v) v.muted = !v.muted;
  };

  return (
    <section id="film" aria-labelledby="film-title" data-tone="dark" className="relative bg-ink py-(--section-pad) text-paper">
      <header className="px-(--edge-inset) desk:grid desk:grid-cols-[minmax(0,1fr)_minmax(0,36ch)] desk:items-end desk:gap-16">
        <div>
          <Eyebrow className="text-paper/80">{FILM.eyebrow}</Eyebrow>
          <h2 id="film-title" className="mt-5 font-anton text-[clamp(40px,4.4vw,80px)] uppercase leading-[0.9]">
            {FILM.title.map((line) => (
              <span key={line} className="block">
                {line}
              </span>
            ))}
          </h2>
        </div>
        <p className="mt-5 max-w-[40ch] text-[15px] font-light leading-[1.55] text-paper/70 desk:mt-0 desk:pb-2 desk:text-base">{FILM.line}</p>
      </header>

      {/* A 16:9 box that, centred, clears the fixed nav (72 px + 16 px air above and below), letterboxed on ink, never
          cropped (the film carries its own text), and no wider than 1280 px so the 576p source is not blown up. */}
      <div
        ref={stage}
        className="relative mx-auto mt-[clamp(32px,6vh,72px)] aspect-video w-[min(100%,calc((100svh_-_176px)*16/9),1280px)] [container-type:inline-size]"
      >
        <motion.div
          className="absolute inset-0 overflow-hidden rounded-2xl bg-ink-2 will-change-transform"
          // Static values, not undefined: motion keeps the last scroll-driven style otherwise.
          style={reduced ? { scale: 1, borderRadius: 16 } : { scale, borderRadius: radius }}
        >
          {/* The poster as an image underneath: decoded ahead of the viewport like any image, so the stage is never
              blank while the video element decodes its own poster. */}
          {/* eslint-disable-next-line @next/next/no-img-element -- the video's poster file as is, no optimiser variant */}
          <img src={FILM.poster} alt="" aria-hidden="true" loading="lazy" decoding="async" className="absolute inset-0 size-full object-cover" />
          <video
            ref={video}
            className="absolute inset-0 size-full object-cover"
            poster={FILM.poster}
            preload={near ? "metadata" : "none"}
            muted
            loop
            playsInline
            aria-label={FILM.label}
            onPlay={() => {
              setPlaying(true);
              setStarted(true);
            }}
            onPause={() => setPlaying(false)}
            onVolumeChange={(e) => setSound(!e.currentTarget.muted)}
          >
            {FILM.sources.map((s) => (
              <source key={s.type} src={s.src} type={s.type} />
            ))}
          </video>
          <span aria-hidden="true" className="pointer-events-none absolute inset-0 rounded-[inherit] border border-line-d" />

          {/* Bottom left, clear of the poster's own centred words and of the controls. */}
          {reduced && !started && (
            <div className="absolute inset-0 flex items-end bg-ink/25 p-[clamp(10px,2.4vw,28px)]">
              <Pill icon="play" onClick={togglePlay}>
                {FILM.start}
              </Pill>
            </div>
          )}
        </motion.div>

        {/* Bottom right: the film's own captions sit on the left. */}
        <motion.div
          className="absolute bottom-[clamp(10px,2.4vw,28px)] right-[clamp(10px,2.4vw,28px)] flex gap-2"
          style={{ transform: reduced ? "none" : corner }}
        >
          <button type="button" suppressHydrationWarning aria-label={FILM.play} aria-pressed={playing} onClick={togglePlay} className={CONTROL}>
            <Icon d={playing ? "pause" : "play"} />
          </button>
          <button type="button" suppressHydrationWarning aria-label={FILM.sound} aria-pressed={sound} onClick={toggleSound} className={CONTROL}>
            <Icon d={sound ? "on" : "off"} />
          </button>
        </motion.div>
      </div>
    </section>
  );
}
