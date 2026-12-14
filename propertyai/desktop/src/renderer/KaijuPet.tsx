import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import kaijuImg from "./assets/pet-kaiju.jpg";

const QUIPS = [
  "RAWR! 🦖",
  "Following you!",
  "*happy kaiju noises*",
  "Drag me anywhere!",
  "Stomping 2D plans into 3D!",
];

export function KaijuPet() {
  const [pos, setPos] = useState({ x: 24, y: typeof window !== "undefined" ? window.innerHeight - 110 : 600 });
  const [facingRight, setFacingRight] = useState(true);
  const [followCursor, setFollowCursor] = useState(true);
  const [quip, setQuip] = useState<string | null>(null);
  const [minimized, setMinimized] = useState(false);
  const cursorRef = useRef({ x: 200, y: 400 });
  const draggingRef = useRef(false);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      cursorRef.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener("mousemove", onMove);
    return () => window.removeEventListener("mousemove", onMove);
  }, []);

  useEffect(() => {
    if (!followCursor || minimized) return;
    let raf = 0;
    const tick = () => {
      if (!draggingRef.current) {
        setPos((cur) => {
          const targetX = cursorRef.current.x - 36;
          const targetY = cursorRef.current.y - 36;
          const dx = targetX - cur.x;
          const dy = targetY - cur.y;
          const dist = Math.hypot(dx, dy);
          if (Math.abs(dx) > 4) setFacingRight(dx > 0);
          // Stop a comfortable distance from the cursor so it doesn't block clicks
          if (dist < 72) return cur;
          return {
            x: cur.x + dx * 0.035,
            y: cur.y + dy * 0.035,
          };
        });
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [followCursor, minimized]);

  const pet = () => {
    const next = QUIPS[Math.floor(Math.random() * QUIPS.length)];
    setQuip(next);
    window.setTimeout(() => {
      setQuip((cur) => (cur === next ? null : cur));
    }, 2000);
  };

  if (minimized) {
    return (
      <button
        type="button"
        onClick={() => setMinimized(false)}
        title="Show Kaiju Pet"
        style={{
          position: "fixed",
          left: 16,
          bottom: 16,
          zIndex: 50,
          width: 34,
          height: 34,
          borderRadius: "999px",
          border: "1px solid rgba(255,255,255,0.16)",
          background: "#14532d",
          color: "#fff",
          fontSize: 16,
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        🦖
      </button>
    );
  }

  return (
    <motion.div
      drag
      dragMomentum={false}
      onDragStart={() => {
        draggingRef.current = true;
      }}
      onDragEnd={(_e, info) => {
        draggingRef.current = false;
        setPos((p) => ({ x: p.x + info.offset.x, y: p.y + info.offset.y }));
      }}
      style={{
        position: "fixed",
        left: pos.x,
        top: pos.y,
        zIndex: 50,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 6,
        userSelect: "none",
        cursor: "grab",
        touchAction: "none",
      }}
    >
      <AnimatePresence>
        {quip && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.95 }}
            transition={{ duration: 0.15 }}
            style={{
              background: "#14532d",
              color: "#ffffff",
              fontSize: 11,
              fontWeight: 500,
              padding: "4px 10px",
              borderRadius: "999px",
              border: "1px solid rgba(255,255,255,0.14)",
              whiteSpace: "nowrap",
              pointerEvents: "none",
            }}
          >
            {quip}
          </motion.div>
        )}
      </AnimatePresence>

      <div style={{ position: "relative" }} onClick={pet} onDoubleClick={() => setFollowCursor((f) => !f)}>
        <motion.img
          src={kaijuImg}
          alt="Kaiju Pet"
          draggable={false}
          animate={{
            y: [0, -4, 0],
            scaleX: facingRight ? 1 : -1,
          }}
          transition={{
            y: { duration: 1.6, repeat: Number.POSITIVE_INFINITY, ease: "easeInOut" },
            scaleX: { duration: 0.12 },
          }}
          style={{
            width: 68,
            height: 68,
            borderRadius: "50%",
            objectFit: "cover",
            imageRendering: "pixelated",
            display: "block",
            filter: "drop-shadow(0 8px 18px rgba(0,0,0,0.75))",
          }}
        />
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setMinimized(true);
          }}
          title="Minimize pet"
          style={{
            position: "absolute",
            top: -4,
            right: -4,
            width: 18,
            height: 18,
            borderRadius: "999px",
            border: "1px solid rgba(255,255,255,0.2)",
            background: "#18181b",
            color: "#a1a1aa",
            fontSize: 11,
            lineHeight: 1,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: 0,
          }}
        >
          ×
        </button>
      </div>
    </motion.div>
  );
}
