// Brand film copy and media. The film carries its own on-screen text and end card, so this stays short.

export const FILM = {
  eyebrow: "THE FILM · 0:47",
  /** One entry per line of the poster heading. */
  title: ["From a drawing", "to a room you can stand in."],
  line: "One floor plan, furnished and walked room by room, then seen whole from above.",
  /** Accessible name of the video: what it shows, since there are no captions. */
  label: "Crestion Labs brand film: a floor plan becomes a furnished 3D home, walked room by room, then seen whole from above.",
  /** Toggle labels stay fixed; aria-pressed carries the state. */
  play: "Play film",
  sound: "Sound",
  /** Shown over the poster when autoplay is off (reduced motion). */
  start: "Play the film",
  poster: "/film/poster.webp",
  sources: [
    { src: "/film/brand.webm", type: "video/webm" },
    { src: "/film/brand.mp4", type: "video/mp4" },
  ],
} as const;
