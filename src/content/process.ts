// Process "Build it" copy (spec §2.4). Headline lines are Anton caps; A = before the build, B = after.

export const PROCESS = {
  a: {
    eyebrow: "DRAWINGS RECEIVED · NOTHING BUILT",
    headline: ["ONE PLAN.", "NONE OF IT", "BUILT YET."],
    body: "Press Build it to watch this plan rise: slabs and walls first, then glass, water and planting.",
    build: "Build it",
  },
  b: {
    eyebrow: "WORLD READY · LINK SENT",
    headline: ["ONE PLAN.", "ALL OF IT", "HERE."],
    body: "Every wall from your drawings, every finish from your schedule, live in the browser.",
    primary: { label: "Book a demo", href: "#contact" },
    reset: "Strip it back",
  },
  /** Step list heading and the screen-reader announcements for the build. */
  sequence: "Build sequence",
  status: { building: "Building the world from the plan.", built: "World built. Book a demo or strip it back." },
} as const;

/** Step list; each step lights up once the rig's progress p passes `from`. */
export const STEPS = [
  { index: "01", label: "PLANS IN", from: 0 },
  { index: "02", label: "MASSING", from: 0.02 },
  { index: "03", label: "OPENINGS & GLASS", from: 0.57 },
  { index: "04", label: "WATER & LANDSCAPE", from: 0.74 },
  { index: "05", label: "WORLD LINK", from: 0.98 },
] as const;
