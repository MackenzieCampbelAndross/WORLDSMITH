"use client";

import React from "react";

interface HeroTypographyProps {
  visible?: boolean;
}

export const HeroTypography: React.FC<HeroTypographyProps> = ({ visible = true }) => {
  return (
    <div
      aria-hidden={!visible}
      className={`relative z-20 flex w-full flex-col justify-end px-6 pb-12 pt-4 font-body pointer-events-none transition-all duration-1000 ease-out sm:px-10 sm:pb-10 lg:px-14 lg:pb-12 ${
        visible ? "opacity-100 translate-y-0" : "opacity-0 translate-y-6"
      }`}
    >
      <div className="grid grid-cols-1 items-end lg:grid-cols-12">
        <div className="pointer-events-auto lg:col-span-8">
          <h1 className="max-w-4xl select-text font-display text-[clamp(2.4rem,6.6vw,5.85rem)] font-bold leading-[0.98] tracking-[-0.035em] text-[#f0f1e6]">
            A world before <br />
            it’s <span className="font-accent font-normal italic tracking-tight text-[#d0e5d3]">built.</span>
          </h1>
        </div>
      </div>
    </div>
  );
};
