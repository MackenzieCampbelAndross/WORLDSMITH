"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
  useVelocity,
} from "motion/react";

const FLOW_SPRING = { stiffness: 320, damping: 40, mass: 0.6 };
const SWELL_SPRING = { stiffness: 520, damping: 34, mass: 0.6 };
const MAX_STRETCH = 0.28;
const STRETCH_SPEED = 550;

export interface SquishToggleOption<T extends string> {
  value: T;
  label: string;
}

interface SquishToggleProps<T extends string> {
  options: [SquishToggleOption<T>, SquishToggleOption<T>];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
  ariaLabel?: string;
}

export function SquishToggle<T extends string>({
  options,
  value,
  onChange,
  disabled = false,
  ariaLabel = "Toggle option",
}: SquishToggleProps<T>) {
  const reduce = useReducedMotion();
  const trackRef = useRef<HTMLDivElement>(null);
  const [halfWidth, setHalfWidth] = useState(0);
  const activeIndex = value === options[1].value ? 1 : 0;

  useEffect(() => {
    const el = trackRef.current;
    if (!el) return;
    const measure = () => {
      const inner = Math.max(0, el.clientWidth - 8);
      setHalfWidth(inner / 2);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const x = useMotionValue(activeIndex * halfWidth);
  const flow = useSpring(useVelocity(x), FLOW_SPRING);
  const swell = useSpring(1, SWELL_SPRING);
  const gain = reduce ? 0 : 0.36;
  const stretchOf = (v: number) => 1 + Math.min(MAX_STRETCH, Math.abs(v) / STRETCH_SPEED) * gain;
  const scaleX = useTransform([flow, swell], ([v, h]: number[]) => stretchOf(v) * h);
  const scaleY = useTransform([flow, swell], ([v, h]: number[]) => h / stretchOf(v));

  useEffect(() => {
    const target = activeIndex * halfWidth;
    if (reduce || halfWidth === 0) {
      x.jump(target);
      return;
    }
    const controls = animate(x, target, {
      type: "spring",
      stiffness: 220,
      damping: 22,
      mass: 0.9,
      restDelta: 0.001,
      restSpeed: 0.01,
    });
    return () => controls.stop();
  }, [activeIndex, halfWidth, reduce, x]);

  return (
    <div
      ref={trackRef}
      role="tablist"
      aria-label={ariaLabel}
      onPointerEnter={(e) => {
        if (e.pointerType === "mouse" && !disabled) swell.set(1.025);
      }}
      onPointerLeave={() => swell.set(1)}
      className="relative grid grid-cols-2 rounded-[8px] border border-black/15 bg-black/[0.06] p-1"
    >
      <motion.span
        aria-hidden="true"
        style={{
          x,
          scaleX,
          scaleY,
          width: halfWidth > 0 ? `${halfWidth}px` : "calc(50% - 4px)",
        }}
        className="pointer-events-none absolute bottom-1 left-1 top-1 rounded-[6px] bg-[#171713] shadow-sm"
      />
      {options.map((opt) => {
        const selected = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="tab"
            aria-selected={selected}
            disabled={disabled}
            onClick={() => onChange(opt.value)}
            className={`relative z-10 cursor-pointer rounded-[6px] py-1.5 font-body text-[11.5px] font-medium transition-colors duration-200 disabled:cursor-not-allowed ${
              selected ? "text-[#f0f1e6]" : "text-black/70 hover:text-black"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
