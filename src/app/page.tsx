import type { Metadata } from "next";
import { Landing } from "@/components/site/landing";

const site = process.env.NEXT_PUBLIC_SITE_URL || process.env.SITE_URL;
const title = "Crestion Labs — A world before it's built.";
const description =
  "We turn architectural plans and renderings into 3D worlds your buyers can walk through before you break ground.";
const og = { url: "/stills/og.jpg", width: 1200, height: 630, alt: "A finished villa with travertine walls and an infinity pool at golden hour" };

export const metadata: Metadata = {
  ...(site && URL.canParse(site) ? { metadataBase: new URL(site) } : {}),
  title,
  description,
  openGraph: { title, description, type: "website", images: [og] },
  twitter: { card: "summary_large_image", title, description, images: [og.url] },
};

export default function Home() {
  return <Landing />;
}
