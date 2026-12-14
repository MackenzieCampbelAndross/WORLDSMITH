import { motion, type HTMLMotionProps } from "motion/react";

export interface MorphingSquareProps {
  message?: string;
  messagePlacement?: "top" | "bottom" | "left" | "right";
}

export function MorphingSquare({
  className = "",
  message,
  messagePlacement = "bottom",
  style,
  ...props
}: HTMLMotionProps<"div"> & MorphingSquareProps) {
  const flexDirection =
    messagePlacement === "top"
      ? "column-reverse"
      : messagePlacement === "right"
        ? "row"
        : messagePlacement === "left"
          ? "row-reverse"
          : "column";

  return (
    <div
      style={{
        display: "flex",
        flexDirection,
        gap: 10,
        alignItems: "center",
        justifyContent: "center",
        padding: "28px 16px",
        color: "#475569",
        fontSize: 13,
        fontWeight: 500,
      }}
    >
      <motion.div
        className={className}
        style={{
          width: 32,
          height: 32,
          backgroundColor: "#14532d",
          ...style,
        }}
        animate={{
          borderRadius: ["10%", "50%", "10%"],
          rotate: [0, 180, 360],
        }}
        transition={{
          duration: 2,
          repeat: Number.POSITIVE_INFINITY,
          ease: "easeInOut",
        }}
        {...props}
      />
      {message && <div>{message}</div>}
    </div>
  );
}
