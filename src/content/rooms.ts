// Explore copy: the 7 tour stops in walking order, plus the section's fixed UI copy.
import type { TourViewId } from "@/three/views";
import { FLOORS, PORCH } from "@/three/plan";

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

// AREA is the floor plate modelled in the world (three/plan.ts FLOORS), so it is real for this demo world.
const m2 = (w: number, d: number): Stat => ({ label: "AREA", value: `${Math.round(w * d)} m²` });
const area = (id: string) => {
  const f = FLOORS.find((p) => p.id === id)!;
  return m2(f.w, f.d);
};
const CEILING: Stat = { label: "CEILING", value: "4.0 m" };

/** Walking order: one continuous path through the house. */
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
    stats: [area("living"), CEILING, { label: "LIGHT", value: "West" }],
  },
  {
    view: "dining",
    room: "dining",
    short: "DINING",
    eye: [-4.73, 1.45, 1.35],
    index: "02",
    label: "DINING AREA",
    title: "Open plan, westward garden window",
    body: "Walk the sightlines your buyers will live with: table to garden, kitchen to lounge.",
    stats: [area("dining"), { label: "SEATS", value: "5" }, { label: "LIGHT", value: "West" }],
  },
  {
    view: "kitchen",
    room: "kitchen",
    short: "KITCHEN",
    eye: [-3.75, 1.95, 8.4],
    index: "03",
    label: "KITCHEN",
    title: "Stone and timber, garden-facing sink",
    body: "Finishes come from your schedule, so the kitchen they tour is the kitchen they buy.",
    stats: [area("kitchen"), CEILING, { label: "FINISH", value: "Stone/timber" }],
  },
  {
    view: "bed2",
    room: "bed2",
    short: "BED 2",
    eye: [6.45, 2.0, 6.25],
    index: "04",
    label: "BEDROOM 2",
    title: "Leafy outlook, quiet rear corner",
    body: "Second bedrooms sell families. Show the space, not a floor-plan rectangle.",
    stats: [area("bed2"), { label: "OUTLOOK", value: "Rear garden" }, { label: "BED", value: "1.8 m" }],
  },
  {
    view: "bed3",
    room: "bed3",
    short: "BED 3",
    eye: [6.45, 2.1, 1.2],
    index: "05",
    label: "BEDROOM 3",
    title: "Private garden access, eastern light",
    body: "Morning light, mapped to the real orientation of the plot.",
    stats: [area("bed3"), { label: "ASPECT", value: "East" }, { label: "ACCESS", value: "Garden" }],
  },
  {
    view: "master",
    room: "master",
    short: "MASTER",
    eye: [6.45, 2.1, -6.55],
    index: "06",
    label: "MASTER BEDROOM",
    title: "Garden aspect, a calm private suite",
    body: "The room that closes the sale, furnished and lit before a single block is laid.",
    stats: [area("master"), CEILING, { label: "OUTLOOK", value: "Garden" }],
  },
  {
    view: "balcony",
    room: "porch",
    short: "PORCH",
    eye: [-1.3, 1.6, -10.9],
    index: "07",
    label: "FRONT PORCH",
    title: "Covered sit-out at the front door",
    body: "Outdoor rooms count. Buyers can stand on them today.",
    stats: [m2(PORCH.deck.w, PORCH.deck.d), { label: "COVER", value: "Yes" }, { label: "VIEW", value: "Front garden" }],
  },
];

export const WORLD_NAME = "CASA VERDANT";

/**
 * Explore choreography in pinned progress q. Shared by the engine (camera) and the
 * section (UI), so it stays free of three.js.
 */
export const TOUR = {
  /** Clay to colour: materials, light and garden come in over q 0..reveal while the camera starts its orbit. */
  reveal: 0.07,
  /** Pins in (the orbit runs from q 0 to the dive). */
  pins: 0.07,
  /** Dive: pins out, frame/rail/minimap in. */
  dive: 0.1,
  /** First stop starts. */
  walk: 0.15,
  /** Crane out. */
  crane: 0.87,
  /** Outro card. */
  outro: 0.96,
  /** One stop's share of q. */
  stop: (0.87 - 0.15) / 7,
} as const;

/**
 * Fractions of a stop's window: travel in 0–.44, dwell .44–.76, exit .76–1 (the legs get the larger share: their turns
 * need scroll). The card holds from mid-way down the leg in to just before the leg out (.15–.96), so a settling scroll
 * never shows a card and then takes it away.
 */
export const STOP_PART = { dwell: [0.44, 0.76], card: [0.15, 0.96] } as const;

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
  /** The one screen-reader announcement once the live world is up. */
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
