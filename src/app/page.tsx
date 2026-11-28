"use client";

import React, { useState, useEffect, useRef } from "react";
import { useAuth } from "@/components/auth-provider";
import { Navigation } from "@/components/Navigation";
import { VellumVillaHero } from "@/components/VellumVillaHero";
import { ContactModal } from "@/components/ContactModal";
import { Section03Showcase } from "@/components/Section03Showcase";
import { Section04HomeTour } from "@/components/Section04HomeTour";
import { FinalCta } from "@/components/FinalCta";
import { SiteFooter } from "@/components/SiteFooter";

const WORDMARK_PROBE_Y = 24;

export default function Home() {
  const { user, openAuth, logout } = useAuth();
  const [heroComplete, setHeroComplete] = useState(false);
  const [pastHero, setPastHero] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const [navTheme, setNavTheme] = useState<"dark" | "light">("dark");
  const [wordmarkSplit, setWordmarkSplit] = useState<number | null>(null);
  const [overlayProgress, setOverlayProgress] = useState<number>(0);

  const transitionTrackRef = useRef<HTMLDivElement>(null);
  const pinnedStageRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleScroll = () => {
      let scrollProgress = 0;
      if (transitionTrackRef.current && pinnedStageRef.current) {
        const rect = transitionTrackRef.current.getBoundingClientRect();
        const totalDistance =
          transitionTrackRef.current.offsetHeight - pinnedStageRef.current.offsetHeight;
        if (totalDistance > 0) {
          const scrolled = -rect.top;
          scrollProgress = Math.min(Math.max(scrolled / totalDistance, 0), 1);
          setOverlayProgress(scrollProgress);
        }

        setPastHero(rect.top <= window.innerHeight * 0.9);

        const stageRect = pinnedStageRef.current.getBoundingClientRect();
        const panelTop = stageRect.top + (1 - scrollProgress) * stageRect.height;
        const stageCoversWordmark =
          stageRect.top <= WORDMARK_PROBE_Y && stageRect.bottom >= WORDMARK_PROBE_Y;

        let onLightBackground = false;
        let nextWordmarkSplit: number | null = null;

        if (stageCoversWordmark) {
          const wordmark = document.getElementById("wordmark");
          if (wordmark) {
            const wordmarkRect = wordmark.getBoundingClientRect();
            const split = Math.min(
              Math.max(panelTop - wordmarkRect.top, 0),
              wordmarkRect.height,
            );

            if (split >= wordmarkRect.height) {
              onLightBackground = false;
            } else if (split <= 0) {
              onLightBackground = true;
            } else {
              nextWordmarkSplit = split;
              onLightBackground = false;
            }
          }
        } else {
          const sectionAtProbe = (id: string) => {
            const section = document.getElementById(id);
            if (!section) return false;
            const bounds = section.getBoundingClientRect();
            return bounds.top <= WORDMARK_PROBE_Y && bounds.bottom >= WORDMARK_PROBE_Y;
          };

          if (sectionAtProbe("interactive-showcase")) onLightBackground = false;
          else if (sectionAtProbe("buyer-experience")) onLightBackground = true;
          else if (sectionAtProbe("contact")) onLightBackground = false;
        }

        setWordmarkSplit(nextWordmarkSplit);
        setNavTheme(onLightBackground ? "light" : "dark");
      } else {
        setWordmarkSplit(null);
        setNavTheme("dark");
      }
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    handleScroll();
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  const handleContactClick = () => {
    const contactSection = document.getElementById("contact");
    if (contactSection) {
      const top = contactSection.getBoundingClientRect().top + window.scrollY;
      window.scrollTo({ top, behavior: "smooth" });
      return;
    }
    setContactOpen(true);
  };

  return (
    <main className="relative w-full bg-[#ecece2] text-[#f0f1e6] selection:bg-[#a8cebc] selection:text-[#171713] font-body overflow-x-clip">
      <Navigation
        theme={navTheme}
        visible={heroComplete || pastHero}
        wordmarkSplit={wordmarkSplit}
        onContactClick={handleContactClick}
        onLoginClick={openAuth}
        signedIn={Boolean(user)}
        onLogoutClick={() => {
          void logout();
        }}
      />

      <VellumVillaHero onAnimationComplete={setHeroComplete} />

      <div ref={transitionTrackRef} className="relative w-full h-[140vh]">
        <div
          ref={pinnedStageRef}
          className="sticky top-0 w-full h-[100svh] min-h-[640px] overflow-hidden bg-[#1b1a16]"
        >
          <section
            id="manifesto-panel"
            className="absolute inset-0 w-full h-full z-30 bg-[#ecece2] text-[#1f6651] flex flex-col justify-between overflow-hidden will-change-transform"
            style={{
              transform: `translate3d(0, ${(1 - overlayProgress) * 100}%, 0)`,
            }}
          >
            <div
              className="pointer-events-none absolute inset-0 z-0 grid-lines"
              style={{ "--grid-line-color": "rgba(31, 102, 81, 0.05)" } as React.CSSProperties}
              aria-hidden="true"
            />

            <div className="relative z-10 w-full max-w-7xl mx-auto px-6 sm:px-10 lg:px-14 pt-28 sm:pt-32 md:pt-36 pb-12 sm:pb-16 flex-1 flex flex-col min-h-[calc(100svh-4rem)]">
              <div className="max-w-5xl py-8 sm:py-12">
                <p className="font-body text-xl sm:text-2xl md:text-[2rem] lg:text-[2.35rem] font-normal leading-[1.32] md:leading-[1.28] tracking-[-0.022em] text-[#1f6651] text-left">
                  Crestion Labs transforms{" "}
                  <span className="box-decoration-clone bg-[#a8cebc] text-[#171713]">
                    architectural plans and renderings into immersive 3D worlds
                  </span>
                  , letting buyers explore developments before construction begins. We combine architectural expertise and spatial technology to turn unbuilt properties into interactive experiences that inspire confidence and accelerate decisions.
                </p>
              </div>
            </div>
          </section>
        </div>
      </div>

      <Section03Showcase />
      <Section04HomeTour />
      <FinalCta />
      <SiteFooter />
      <ContactModal isOpen={contactOpen} onClose={() => setContactOpen(false)} />
    </main>
  );
}
