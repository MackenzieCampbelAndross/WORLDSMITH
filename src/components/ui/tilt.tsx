"use client";

import { useRef, type PointerEvent, type ReactNode } from "react";
import { easeOut, motion, useScroll, useSpring, useTransform } from "motion/react";

/**
 * 3D card (spec §2.8, V6): tilted back as it scrolls in, flattening by the time it reaches the
 * viewport centre, plus a spring cursor tilt toward the pointer (mouse only). `flat` turns both off.
 */
export type TiltProps = { children: ReactNode; className?: string; flat?: boolean; max?: number };

const SPRING = { stiffness: 120, damping: 20 };

export function Tilt({ children, className = "", flat = false, max = 6 }: TiltProps) {
  // Measure the untransformed wrapper so the card's own movement never feeds back into its progress.
  const ref = useRef<HTMLDivElement>(null);
  const { scrollYProgress: p } = useScroll({ target: ref, offset: ["start end", "center center"] });
  // A gentle ease-out: a strong one would spend the tilt while the card is still below the fold.
  const enterX = useTransform(p, [0, 1], [12, 0], { ease: easeOut });
  const enterZ = useTransform(p, [0, 1], [-3, 0], { ease: easeOut });
  const enterY = useTransform(p, [0, 1], [80, 0], { ease: easeOut });
  const tiltX = useSpring(0, SPRING);
  const tiltY = useSpring(0, SPRING);
  const rotateX = useTransform(() => enterX.get() + tiltX.get());

  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (flat || e.pointerType !== "mouse") return;
    const r = e.currentTarget.getBoundingClientRect();
    // The half under the cursor comes toward the viewer.
    tiltY.set((0.5 - (e.clientX - r.left) / r.width) * 2 * max);
    tiltX.set(((e.clientY - r.top) / r.height - 0.5) * 2 * max);
  };
  const onLeave = () => {
    tiltX.set(0);
    tiltY.set(0);
  };

  return (
    <div ref={ref} onPointerMove={onMove} onPointerLeave={onLeave} className={`perspective-[1400px] ${className}`}>
      <motion.div
        className="transform-3d will-change-transform"
        style={flat ? { rotateX: 0, rotateY: 0, rotateZ: 0, y: 0 } : { rotateX, rotateY: tiltY, rotateZ: enterZ, y: enterY }}
      >
        {children}
      </motion.div>
    </div>
  );
}
