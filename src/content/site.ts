// Shell copy: nav, loader, skip links (spec §2.0, §2.1, §3.5).

export const BRAND = "CRESTION LABS";

/** Centre nav links; `id` is the section id the link scrolls to and the IO marks active. */
export const NAV_LINKS = [
  { id: "explore", label: "Explore" },
  { id: "process", label: "Process" },
  { id: "worlds", label: "Worlds" },
  { id: "delivery", label: "Delivery" },
] as const;

export const NAV = {
  cta: { label: "Book a demo", href: "#contact" },
  login: "Log in",
  logout: "Log out",
  dashboard: { label: "Dashboard", href: "/dashboard" },
  menuOpen: "Open menu",
  menuClose: "Close menu",
  /** aria-labels for the desktop link list and the mobile sheet. */
  sections: "Sections",
  menu: "Menu",
} as const;

export const LOADER = {
  wordmark: BRAND,
  tagline: "Plans in. Worlds out.",
} as const;

/** Visible-on-focus skip link label for pinned sections. */
export const SKIP = "Skip this section";
