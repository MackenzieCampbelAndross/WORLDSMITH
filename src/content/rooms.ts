// Explore copy (spec §2.3): the 7 tour stops in walking order, plus the section's fixed UI copy.
import type { TourViewId } from "@/three/views";

export type Stat = { label: string; value: string };

export interface Stop {
  /** Key into TOUR_VIEWS (@/three/views): window lights and exposure. */
  view: TourViewId;
  /** Key into ROOMS (@/three/world): pin anchor and free-roam start. */
  room: string;
  index: string;
  label: string;
  /** Rail label (10 px caps, so short). */
  short: string;
  /** Eye hotspot anchor on the stop's hero surface (world metres). */
  eye: readonly [number, number, number];
  title: string;
  body: string;
  stats: readonly [Stat, Stat, Stat];
}

// AREA is the floor-plate size modelled in three/world.ts (the floor(...) calls), so it is real for this demo world.
const area = (w: number, d: number): Stat => ({ label: "AREA", value: `${Math.round(w * d)} m²` });
const CEILING: Stat = { label: "CEILING", value: "4.0 m" };

/** Walking order (reordered from TOUR_ORDER for a continuous path). */
export const STOPS: readonly Stop[] = [
  {
    view: "living",
    room: "living",
    short: "LIVING",
    eye: [-6.45, 1.9, -6.0],
    index: "01",
    label: "LIVING ROOM",
    title: "Garden outlook, soft west light",
    body: "Buyers judge the light before the layout. Every window here is placed from the drawings.",
    stats: [area(4.58, 6.78), CEILING, { label: "LIGHT", value: "West" }],
  },
  {
    view: "dining",
    room: "dining",
    short: "DINING",
    eye: [-4.65, 0.95, 1.4],
    index: "02",
    label: "DINING AREA",
    title: "Open plan, westward garden window",
    body: "Walk the sightlines your buyers will live with: table to garden, kitchen to lounge.",
    stats: [area(4.58, 5.44), { label: "SEATS", value: "5" }, { label: "LIGHT", value: "West" }],
  },
  {
    view: "kitchen",
    room: "kitchen",
    short: "KITCHEN",
    eye: [-3.25, 1.4, 8.3],
    index: "03",
    label: "KITCHEN",
    title: "Stone and timber, garden-facing sink",
    body: "Finishes come from your schedule, so the kitchen they tour is the kitchen they buy.",
    stats: [area(2.54, 4.38), CEILING, { label: "FINISH", value: "Stone/timber" }],
  },
  {
    view: "bed2",
    room: "bed2",
    short: "BED 2",
    eye: [6.2, 1.15, 6.85],
    index: "04",
    label: "BEDROOM 2",
    title: "Leafy outlook, quiet rear corner",
    body: "Second bedrooms sell families. Show the space, not a floor-plan rectangle.",
    stats: [area(4.58, 4.88), { label: "OUTLOOK", value: "Rear garden" }, { label: "BED", value: "1.8 m" }],
  },
  {
    view: "bed3",
    room: "bed3",
    short: "BED 3",
    eye: [6.45, 1.6, 1.7],
    index: "05",
    label: "BEDROOM 3",
    title: "Private garden access, eastern light",
    body: "Morning light, mapped to the real orientation of the plot.",
    stats: [area(4.58, 3.54), { label: "ASPECT", value: "East" }, { label: "ACCESS", value: "Garden" }],
  },
  {
    view: "master",
    room: "master",
    short: "MASTER",
    eye: [6.2, 1.15, -6.15],
    index: "06",
    label: "MASTER BEDROOM",
    title: "Garden aspect, a calm private suite",
    body: "The room that closes the sale, furnished and lit before a single block is laid.",
    stats: [area(4.58, 5.58), CEILING, { label: "OUTLOOK", value: "Garden" }],
  },
  {
    view: "balcony",
    room: "porch",
    short: "PORCH",
    eye: [-2.4, 1.0, -10.3],
    index: "07",
    label: "FRONT PORCH",
    title: "Covered sit-out at the front door",
    body: "Outdoor rooms count. Buyers can stand on them today.",
    stats: [area(6.8, 2.7), { label: "COVER", value: "Yes" }, { label: "VIEW", value: "Front garden" }],
  },
];

export const WORLD_NAME = "CASA VERDANT";

/**
 * Explore choreography in pinned progress q (spec §2.3). Shared by the engine (camera) and the
 * section (UI), so it stays free of three.js.
 */
export const TOUR = {
  /** Clay hold ends: caption out. */
  caption: 0.05,
  /** Clay to materials swap, behind the paper veil. */
  swap: 0.057,
  /** Pins in, orbit +20°. */
  pins: 0.06,
  /** Dive: pins out, frame/rail/minimap in. */
  dive: 0.11,
  /** First stop starts. */
  walk: 0.15,
  /** Crane out. */
  crane: 0.87,
  /** Outro card. */
  outro: 0.96,
  /** One stop's share of q. */
  stop: (0.87 - 0.15) / 7,
} as const;

/** Fractions of a stop's window: travel 0–.35, dwell .35–.85, exit .85–1; card .30–.88. */
export const STOP_PART = { dwell: [0.35, 0.85], card: [0.3, 0.88] } as const;

export const stopStart = (i: number) => TOUR.walk + i * TOUR.stop;
/** Dwell centre of stop i: where pins, rail stops and keys scroll to. */
export const dwellAt = (i: number) => stopStart(i) + 0.6 * TOUR.stop;
/** Stop index and local fraction for q, or null outside the walkthrough. */
export function stopAt(q: number): { i: number; t: number } | null {
  if (q < TOUR.walk || q >= TOUR.crane) return null;
  const x = (q - TOUR.walk) / TOUR.stop;
  const i = Math.min(STOPS.length - 1, Math.floor(x));
  return { i, t: x - i };
}

export const EXPLORE = {
  caption: "Casa Verdant, a demo world",
  breadcrumb: ["PLAN", "MODEL", "WORLD"],
  preparing: "PREPARING THE WORLD",
  /** Replaces the preparing line once the world renders; readyLive is the one screen-reader announcement. */
  ready: "WORLD READY",
  readyLive: "World ready.",
  /** Card index line: `${stop.index} · ${WORLD_NAME}` (the outro shows WORLD_NAME alone). */
  floor: "GROUND FLOOR",
  railStart: "OVERVIEW",
  railEnd: "YOUR WORLD",
  hoverHint: "CLICK TO WALK IN",
  roam: "Walk it freely",
  skip: "Skip tour",
  drawer: {
    cta: { label: "Book a demo for your project", href: "#contact" },
    roam: "Walk this room freely",
    close: "Close room details",
  },
  outro: {
    title: "This could be your project.",
    body: "Send us your plans. We return a world like this one, ready to share with buyers.",
    cta: { label: "Book a demo", href: "#contact" },
    roam: "Walk it freely",
  },
  noWebGL: {
    title: "Casa Verdant, a demo world",
    body: "Your browser can't show the live 3D world here, so here are its rooms.",
    cta: { label: "Book a demo", href: "#contact" },
  },
} as const;
