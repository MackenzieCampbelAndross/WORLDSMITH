// Copy for Compare, Numbers, Gallery and Delivery (spec §2.5-§2.8). Anton headings are arrays of lines.

/** Every image entry has this shape (src, alt, intrinsic width/height for next/image). */
export type Img = { readonly src: string; readonly alt: string; readonly width: number; readonly height: number };

export const COMPARE = {
  eyebrow: "SAME VILLA · DRAWING TO WORLD",
  heading: ["PLAN / PLACE."],
  cards: [
    {
      chip: "DRAWING",
      image: { src: "/stills/plan.jpg", alt: "Pencil floor plan of the villa on vellum, rooms and dimensions drawn by hand", width: 1920, height: 1080 },
    },
    {
      chip: "WORLD",
      image: { src: "/stills/world.jpg", alt: "The same villa finished at golden hour: travertine walls, cedar slats and an infinity pool", width: 1920, height: 1080 },
    },
  ],
} as const;

export const NUMBERS = {
  eyebrow: "THE NUMBERS",
  rows: [
    { value: "4", label: "WAYS TO SEE IT", body: "Overview, dollhouse, first person and third person, all in one link." },
    { value: "0", label: "APPS TO INSTALL", body: "It opens in the browser on phone, tablet or sales-suite screen." },
    { value: "1", label: "LINK PER PROJECT", body: "Share it, embed it on your listing, track it in your portal." },
    { value: "7", label: "ROOMS IN THIS WORLD", body: "The demo world above: seven furnished stops you can walk." },
  ],
} as const;

export const GALLERY = {
  eyebrow: "WHAT WE BUILD",
  heading: ["EVERY", "TYPOLOGY."],
  /** `pin` while scroll drives the pan (desktop, motion allowed); `swipe` on the native snap row. */
  hint: { pin: "Scroll to pan", swipe: "Swipe to browse" },
  /** Accessible name for the 5-dot pager. */
  pager: "Gallery panels",
  panels: [
    {
      index: "01",
      eyebrow: "VILLAS",
      heading: ["ABOVE THE", "VALLEY."],
      caption: "Single homes, sold off-plan",
      /** Per-panel tag: these are illustrative, not delivered client projects. */
      tag: "Concept render",
      image: { src: "/villa-hero-final.jpg", alt: "Two-storey travertine villa with cedar slats and an infinity pool above a green valley", width: 1376, height: 768 },
    },
    {
      index: "02",
      eyebrow: "COMMUNITIES",
      heading: ["STREETS BEFORE", "STREETS."],
      caption: "Masterplans buyers can stroll",
      tag: "Concept render",
      image: { src: "/showcase/community-splash.png", alt: "Palm-lined walkway between terraced homes and lily ponds at sunset", width: 1792, height: 1024 },
    },
    {
      index: "03",
      eyebrow: "STREET-FRONT",
      heading: ["ARRIVE AT", "DUSK."],
      caption: "Entrances, lighting, kerb appeal",
      tag: "Concept render",
      image: { src: "/showcase/villa-splash.png", alt: "Single-storey home at dusk with a lit timber porch, stone wall and front lawn", width: 1792, height: 1024 },
    },
    {
      index: "04",
      eyebrow: "WATERFRONT",
      heading: ["THE", "CANTILEVER."],
      caption: "Edges, reflections, views",
      tag: "Concept render",
      image: { src: "/showcase/contact-cantilever.png", alt: "Minimal concrete and glass residence cantilevered over a still reflecting pool at dusk", width: 1024, height: 1024 },
    },
    {
      index: "05",
      eyebrow: "YOUR DRAWINGS",
      heading: ["ANY PLAN,", "ANY FORMAT."],
      caption: "Sketch, PDF or CAD",
      tag: "Sample drawing",
      /** Near-white paper: Panel adds a bottom scrim so the copy keeps its contrast. */
      light: true,
      image: { src: "/vellum-charcoal-plan.jpg", alt: "Charcoal villa site plan on vellum with terrace, infinity pool and olive trees", width: 1376, height: 768 },
    },
  ],
} as const;

export const DELIVERY = {
  eyebrow: "WHAT YOU GET",
  /** Second line renders in --signal. */
  heading: ["ONE LINK.", "EVERY BUYER."],
  body: "Share a link, embed it on your listing or run it on a sales-suite screen. Your team tracks every project in the Crestion portal.",
  stats: [
    { label: "EMBED", value: "Any site" },
    { label: "DEVICES", value: "Phone to desktop" },
    { label: "PORTAL", value: "Project tracking" },
  ],
  cta: { label: "Book a demo", href: "#contact" },
  card: {
    url: "/share/your-project",
    /** Mode switcher drawn inside the card; the first is shown as active. Decorative. */
    modes: ["First person", "Dollhouse", "Overview"],
    image: { src: "/showcase/villa-splash.png", alt: "A shared world link open in a browser, showing a lit home at dusk", width: 1792, height: 1024 },
  },
} as const;
