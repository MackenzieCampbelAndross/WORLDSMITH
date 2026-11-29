"use client";

import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { HeroTypography } from "./HeroTypography";

interface VellumVillaHeroProps {
  onAnimationComplete?: (complete: boolean) => void;
}

const TOTAL_FRAMES = 113;
const SEQUENCE_PATHS = Array.from({ length: TOTAL_FRAMES }, (_, i) => {
  const num = String(i + 1).padStart(3, "0");
  return `/hero-sequence/frame-${num}.jpg`;
});

function drawImageCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  w: number,
  h: number,
  alpha = 1,
) {
  if (!img.complete || img.naturalWidth === 0) return;
  const imgRatio = img.naturalWidth / img.naturalHeight;
  const canvasRatio = w / Math.max(1, h);

  let dw = w;
  let dh = h;
  let dx = 0;
  let dy = 0;

  if (canvasRatio > imgRatio) {
    dw = w;
    dh = w / imgRatio;
    dy = (h - dh) * 0.5;
  } else {
    dh = h;
    dw = h * imgRatio;
    dx = (w - dw) * 0.5;
  }

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

/**
 * Architectural Blueprint -> 3D Villa Construction Hero
 *
 * 1. Initial State (on load):
 *    Starts with camera from CENTER TOP (overhead plan view), centered on the blueprint.
 *
 * 2. Camera Glide & Tilt (Frames 1 -> 20):
 *    As you begin scrolling, the camera smoothly glides and tilts down from center top,
 *    arriving seamlessly at the 35-degree angled perspective view of the blueprint.
 *
 * 3. 3D Construction Build (Frames 20 -> 113):
 *    From this angle, the 3D villa constructs directly on top of the blueprint lines:
 *    - Foundation & terrace slabs rise
 *    - Travertine walls, pillars, and room divisions assemble block-by-block
 *    - Cantilevered upper story locks into place, glass panels slide in, pool forms
 *    - Camera swoops into the final low-drone hero angle, revealing full villa,
 *      landscaped grounds, SUV, and mountain horizon
 *
 * 4. Completion (>= 90% scroll):
 *    Reveals the Crestion Labs navigation & "A world before it's built." headline on bottom-left.
 */
export const VellumVillaHero: React.FC<VellumVillaHeroProps> = ({
  onAnimationComplete,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [textVisible, setTextVisible] = useState(false);

  const onAnimationCompleteRef = useRef(onAnimationComplete);
  useEffect(() => {
    onAnimationCompleteRef.current = onAnimationComplete;
  }, [onAnimationComplete]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let canvasW = 0;
    let canvasH = 0;

    // Preload all 113 frames
    const images: HTMLImageElement[] = SEQUENCE_PATHS.map((src, index) => {
      const img = new Image();
      img.src = src;
      // Draw first frame (center top) immediately once loaded
      if (index === 0) {
        img.onload = () => {
          if (canvasW > 0 && canvasH > 0) {
            drawImageCover(ctx, img, canvasW, canvasH, 1);
          }
        };
        if (img.complete && img.naturalWidth > 0 && canvasW > 0) {
          drawImageCover(ctx, img, canvasW, canvasH, 1);
        }
      }
      return img;
    });

    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);

      canvasW = w;
      canvasH = h;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Render initial frame if available
      const f0 = images[0];
      if (f0 && f0.complete && f0.naturalWidth > 0) {
        drawImageCover(ctx, f0, canvasW, canvasH, 1);
      }
    };

    handleResize();
    window.addEventListener("resize", handleResize);

    // Track scroll
    let targetScroll = 0;
    let smoothScroll = 0;
    const computeScroll = () => {
      const track = trackRef.current;
      if (!track) return;
      const rect = track.getBoundingClientRect();
      const total = track.offsetHeight - window.innerHeight;
      if (total <= 0) {
        targetScroll = 0;
        return;
      }
      targetScroll = THREE.MathUtils.clamp(-rect.top / total, 0, 1);
    };
    window.addEventListener("scroll", computeScroll, { passive: true });
    computeScroll();

    let lastComplete = false;
    let prevTime = performance.now();
    let rafId = 0;

    const render = (now: number) => {
      rafId = requestAnimationFrame(render);
      const dt = Math.min(0.033, (now - prevTime) / 1000);
      prevTime = now;

      // Smooth scroll interpolation (responsive yet cinematic)
      smoothScroll += (targetScroll - smoothScroll) * Math.min(1, dt * 10);

      // Map scroll progress (0 to 0.92) to frame indices (0 to 112)
      const seqProgress = THREE.MathUtils.clamp(smoothScroll / 0.92, 0, 1);
      const exactIdx = seqProgress * (TOTAL_FRAMES - 1);
      const idxA = Math.floor(exactIdx);
      const idxB = Math.min(TOTAL_FRAMES - 1, idxA + 1);
      const blend = exactIdx - idxA;

      ctx.clearRect(0, 0, canvasW, canvasH);
      const imgA = images[idxA];
      const imgB = images[idxB];

      if (imgA && imgA.complete && imgA.naturalWidth > 0) {
        drawImageCover(ctx, imgA, canvasW, canvasH, 1);
      }
      if (imgB && imgB.complete && imgB.naturalWidth > 0 && idxB !== idxA && blend > 0.005) {
        drawImageCover(ctx, imgB, canvasW, canvasH, blend);
      }

      // Check completion for navigation & hero headline
      const isComplete = smoothScroll >= 0.9;
      if (isComplete !== lastComplete) {
        lastComplete = isComplete;
        setTextVisible(isComplete);
        onAnimationCompleteRef.current?.(isComplete);
      }
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("scroll", computeScroll);
    };
  }, []);

  return (
    <section
      ref={trackRef}
      aria-label="Architectural Blueprint to Luxury Villa Hero"
      className="relative w-full h-[580vh] bg-[#c7b59e]"
    >
      <div className="sticky top-0 w-full h-[100svh] min-h-[640px] overflow-hidden">
        {/* Full-Screen Construction Sequence Canvas (Starts from Center-Top overhead view) */}
        <canvas
          ref={canvasRef}
          className="pointer-events-none absolute inset-0 z-10 block w-full h-full"
        />

        {/* Subtle bottom-left scrim for crisp headline legibility */}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-x-0 bottom-0 z-20 h-60 bg-gradient-to-t from-black/70 via-black/28 to-transparent transition-opacity duration-1000 ${
            textVisible ? "opacity-100" : "opacity-0"
          }`}
        />

        {/* Final Headline: Appears on bottom-left once the villa is assembled */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-30">
          <HeroTypography visible={textVisible} />
        </div>
      </div>
    </section>
  );
};
