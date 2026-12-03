// Hero "Plan to world" copy (spec §2.2). Headline parts: `lead` in Cormorant, `accent` in Instrument Serif italic.

export type Cta = { label: string; href: string };

export interface Beat {
  id: "b0" | "b1" | "b2" | "b3";
  /** Pinned-progress range [start, end) this beat is active in over the brick build (SEQ_STARTS without WebGL). */
  range: readonly [number, number];
  eyebrow: string;
  /** Chapter label on the HUD ruler. */
  mark: string;
  lead: string;
  accent: string;
  body: string;
  /** Text tone: ink over the build (B0-B2), paper over photoreal (B3). */
  tone: "ink" | "paper";
  primary?: Cta;
  ghost?: Cta;
  chips?: readonly string[];
}

export const BEATS: readonly Beat[] = [
  {
    id: "b0",
    range: [0, 0.12], // the plan inks in and the first courses fall (intro), then the walls start rising
    eyebrow: "PLAN TO WORLD",
    mark: "PLAN",
    lead: "A world, before",
    accent: "it's built.",
    body: "We turn architectural plans and renderings into 3D worlds your buyers can walk through before you break ground.",
    tone: "ink",
    primary: { label: "Book a demo", href: "#contact" },
    ghost: { label: "Explore a world", href: "#explore" },
  },
  {
    id: "b1",
    range: [0.12, 0.31], // walls rise to full height
    eyebrow: "CHAPTER 01 · WALLS RISE",
    mark: "MODEL",
    lead: "Every wall, raised",
    accent: "from your drawings.",
    body: "Walls, openings and levels are modelled to the dimensions on your plans.",
    tone: "ink",
  },
  {
    id: "b2",
    range: [0.31, 0.6], // slab, upper floor, cedar, roof, glass, pool, camera settle
    eyebrow: "CHAPTER 02 · DRESSED TO SPEC",
    mark: "MATERIAL",
    lead: "Finished in the",
    accent: "specification you sold.",
    body: "Stone, timber, glass and water, dressed from your finish schedule and lit for golden hour.",
    tone: "ink",
  },
  {
    id: "b3",
    range: [0.6, 0.94], // the switch dissolves to the photo (engine e 0.92-0.94, where the house is complete and still), then frames 88-113; ends where the HUD and copy leave (HERO_P.hudOut)
    eyebrow: "CHAPTER 03 · OPEN TO BUYERS",
    mark: "WORLD",
    lead: "Your buyers walk in",
    accent: "today.",
    body: "One link opens the whole home in any browser, months before the slab is poured.",
    tone: "paper",
    chips: ["Built from your plans", "Shareable link", "Embeds on your listing"],
    primary: { label: "Tour a demo home", href: "#explore" },
  },
];

/** Scroll choreography thresholds in pinned progress p (spec §2.2). scrubStart and scrimIn are the image-sequence fallback's. */
export const HERO_P = {
  scrubStart: 0.03,
  scrubEnd: 0.9,
  hysteresis: 0.01,
  // Starts at the B2→B3 switch, not before it: darkening under B2's ink copy (spec had 0.68) muddies frames 85-88.
  scrimIn: [0.705, 0.75],
  hudOut: [0.94, 0.97],
  dive: [0.95, 1],
} as const;

/**
 * Brick build (WebGL): engine e = intro + (1 - intro) * p / end; the intro autoplays after the loader, then scroll builds.
 * The B3 switch must stay inside the engine's still range (BricksEngine.dissolve, e 0.92-1) both ways (± hysteresis).
 */
export const BUILD = {
  intro: { to: 0.25, secs: 2.8 },
  end: 0.66,
  /** 1-based master frame the engine's final pose lines up with. */
  photoFrom: 88,
} as const;

/** Beat starts of the image-sequence fallback (no WebGL), as the hero ran before the brick build. */
export const SEQ_STARTS = [0, 0.21, 0.52, 0.71] as const;

export const HUD = {
  caption: "DRAWING → WORLD · SCROLL TO BUILD",
  frame: "FRAME",
  /** Build counter: bricks landed of the total. */
  bricks: "BRICKS",
  /** Visible-on-focus skip link target past the pinned hero. */
  skip: "#explore",
} as const;

/**
 * End-state hover polygons (V3), traced on frame 113 in its native 1920×1080 space. The mobile set is the
 * centre crop x 528..1392 of the same frames, so a viewBox swap keeps them registered.
 * The tooltip never says "walk this level": Explore is a different (procedural) house.
 */
export const POLYGONS = [
  {
    id: "upper",
    label: "Upper level",
    d: "M262 240L480 216L1052 252L1500 262L1497 497L1240 497L1050 490L480 517L268 500Z",
  },
  {
    id: "ground",
    label: "Ground level",
    d: "M225 500L480 517L1050 490L1420 495L1425 668L705 676L520 705L440 705L390 800L228 705Z",
  },
  {
    id: "terrace",
    label: "Pool terrace",
    d: "M440 705L520 705L705 676L1425 668L1425 622L1558 645L1556 660L1470 676L1670 735L1700 752L1590 810L1060 1000L390 800Z",
  },
] as const;

/** Second line of every polygon tooltip, and the polygon link target. */
export const POLYGON_TIP = { meta: "Explore a world", href: "#explore" } as const;

/** Reduced-motion stills (1-based frame numbers), one per beat. */
export const STILL_FRAMES = [1, 40, 75, 113] as const;
