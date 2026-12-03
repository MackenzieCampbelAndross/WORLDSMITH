// Contact band and footer copy (spec §2.9). Form field labels stay in site/contact.tsx next to their validation.

export const CONTACT = {
  eyebrow: "GET IN TOUCH",
  word: "Before.",
  caption: "WALK IT BEFORE YOU BUILD IT",
  heading: "TELL US ABOUT YOUR PROJECT.",
  // No reply-time promise: this is the existing FinalCta wording.
  body: "Leave your details and we'll take it from there.",
  submit: "Book a demo",
  sending: "Sending…",
  success: "Thank you. We'll be in touch soon.",
  image: { src: "/showcase/contact-cantilever.png", alt: "" },
  email: "crestionlabs@gmail.com",
} as const;
