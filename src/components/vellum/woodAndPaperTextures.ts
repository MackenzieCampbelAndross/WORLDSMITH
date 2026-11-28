import * as THREE from "three";

function makeRand(seedInit: number) {
  let seed = seedInit;
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

/**
 * Generates high-resolution walnut/oak wooden drafting table PBR maps
 * (diffuse, bump, roughness) for realistic studio lighting & shadows.
 */
export function createWoodTableMaps(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const size = 1024;
  const cDiff = document.createElement("canvas");
  const cBump = document.createElement("canvas");
  const cRough = document.createElement("canvas");
  cDiff.width = cBump.width = cRough.width = size;
  cDiff.height = cBump.height = cRough.height = size;

  const ctxD = cDiff.getContext("2d")!;
  const ctxB = cBump.getContext("2d")!;
  const ctxR = cRough.getContext("2d")!;
  const rand = makeRand(404);

  ctxD.fillStyle = "#4b2e1b";
  ctxD.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#888888";
  ctxB.fillRect(0, 0, size, size);
  ctxR.fillStyle = "#a8a8a8";
  ctxR.fillRect(0, 0, size, size);

  const plankCount = 7;
  const plankH = size / plankCount;

  for (let p = 0; p < plankCount; p++) {
    const y0 = p * plankH;
    const shift = (rand() - 0.5) * 20;
    const r = Math.min(255, Math.max(0, 78 + shift));
    const g = Math.min(255, Math.max(0, 47 + shift * 0.65));
    const b = Math.min(255, Math.max(0, 28 + shift * 0.4));

    ctxD.fillStyle = `rgb(${r | 0}, ${g | 0}, ${b | 0})`;
    ctxD.fillRect(0, y0, size, plankH);

    // Plank seam
    ctxD.fillStyle = "rgba(16, 8, 3, 0.6)";
    ctxD.fillRect(0, y0, size, 2.5);
    ctxB.fillStyle = "#222222";
    ctxB.fillRect(0, y0, size, 3);

    // Organic wood grain fibers
    for (let i = 0; i < 150; i++) {
      const gy = y0 + rand() * plankH;
      const alpha = 0.05 + rand() * 0.12;
      const isDark = rand() > 0.42;
      ctxD.strokeStyle = isDark
        ? `rgba(24, 11, 4, ${alpha})`
        : `rgba(145, 96, 56, ${alpha * 0.72})`;
      ctxD.lineWidth = 0.6 + rand() * 2.0;

      ctxB.strokeStyle = isDark ? "rgba(65, 65, 65, 0.35)" : "rgba(170, 170, 170, 0.25)";
      ctxB.lineWidth = ctxD.lineWidth;

      ctxR.strokeStyle = isDark ? "rgba(210, 210, 210, 0.3)" : "rgba(130, 130, 130, 0.25)";
      ctxR.lineWidth = ctxD.lineWidth;

      const amp = 2 + rand() * 6;
      const freq = 0.004 + rand() * 0.008;
      const phase = rand() * Math.PI * 2;

      for (const ctx of [ctxD, ctxB, ctxR]) {
        ctx.beginPath();
        ctx.moveTo(0, gy);
        for (let x = 0; x <= size; x += 24) {
          ctx.lineTo(x, gy + Math.sin(x * freq + phase) * amp);
        }
        ctx.stroke();
      }
    }

    // Occasional wood knot
    if (rand() > 0.5) {
      const kx = 100 + rand() * (size - 200);
      const ky = y0 + plankH * (0.25 + rand() * 0.5);
      const kr = 8 + rand() * 14;
      const grad = ctxD.createRadialGradient(kx, ky, 1, kx, ky, kr * 2.4);
      grad.addColorStop(0, "rgba(22, 10, 4, 0.55)");
      grad.addColorStop(0.5, "rgba(44, 22, 10, 0.25)");
      grad.addColorStop(1, "rgba(44, 22, 10, 0)");
      ctxD.fillStyle = grad;
      ctxD.beginPath();
      ctxD.ellipse(kx, ky, kr * 2.4, kr * 0.85, 0, 0, Math.PI * 2);
      ctxD.fill();
    }
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2.4, 1.8);
  map.anisotropy = 8;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2.4, 1.8);

  const roughnessMap = new THREE.CanvasTexture(cRough);
  roughnessMap.wrapS = roughnessMap.wrapT = THREE.RepeatWrapping;
  roughnessMap.repeat.set(2.4, 1.8);

  return { map, bumpMap, roughnessMap };
}

/**
 * Dense cotton-rag drafting vellum texture (diffuse + fine paper tooth bump).
 */
export function createVellumSheetMaps(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const w = 1024;
  const h = 1024;
  const cDiff = document.createElement("canvas");
  const cBump = document.createElement("canvas");
  cDiff.width = cBump.width = w;
  cDiff.height = cBump.height = h;

  const ctxD = cDiff.getContext("2d")!;
  const ctxB = cBump.getContext("2d")!;
  const rand = makeRand(888);

  ctxD.fillStyle = "#efe8d8";
  ctxD.fillRect(0, 0, w, h);
  ctxB.fillStyle = "#888888";
  ctxB.fillRect(0, 0, w, h);

  // Soft translucent cotton-rag mottling
  for (let i = 0; i < 420; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const r = 18 + rand() * 55;
    const g = ctxD.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(
      0,
      rand() > 0.5 ? "rgba(255, 252, 245, 0.08)" : "rgba(212, 200, 178, 0.08)",
    );
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctxD.fillStyle = g;
    ctxD.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // Fine paper fibers & tooth
  for (let i = 0; i < 9000; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const len = 2 + rand() * 6;
    const ang = rand() * Math.PI * 2;
    ctxD.strokeStyle =
      rand() > 0.5 ? "rgba(135, 122, 100, 0.055)" : "rgba(255, 255, 250, 0.08)";
    ctxD.lineWidth = 0.8;
    ctxD.beginPath();
    ctxD.moveTo(x, y);
    ctxD.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    ctxD.stroke();

    ctxB.strokeStyle =
      rand() > 0.5 ? "rgba(110, 110, 110, 0.16)" : "rgba(155, 155, 155, 0.16)";
    ctxB.beginPath();
    ctxB.moveTo(x, y);
    ctxB.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    ctxB.stroke();
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const bumpMap = new THREE.CanvasTexture(cBump);
  return { map, bumpMap };
}

/**
 * Composites the charcoal floor plan centered and scaled down (~60%) onto
 * a larger seamless warm cream vellum canvas so the entire plan + title block
 * sits comfortably in the middle of the screen while the vellum fills 100% of the viewport.
 */
export function composeCenteredVellumPlanTexture(
  planImg: HTMLImageElement,
  scale = 0.58,
): THREE.CanvasTexture {
  const w = 2048;
  const h = 1152;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const rand = makeRand(909);

  // Sample exact paper background color from the corner of the plan image
  ctx.fillStyle = "#f4efe0";
  ctx.fillRect(0, 0, w, h);

  // Soft cotton-rag mottling across the outer vellum margins
  for (let i = 0; i < 500; i++) {
    const x = rand() * w;
    const y = rand() * h;
    const r = 24 + rand() * 70;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(
      0,
      rand() > 0.5 ? "rgba(255, 253, 246, 0.1)" : "rgba(214, 204, 182, 0.08)",
    );
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // Draw the charcoal plan centered & scaled down
  const dw = w * scale;
  const dh = h * scale;
  const dx = (w - dw) * 0.5;
  const dy = (h - dh) * 0.5;

  // Use offscreen canvas to softly feather the outer 6% edge of the plan into the vellum
  const off = document.createElement("canvas");
  off.width = Math.round(dw);
  off.height = Math.round(dh);
  const octx = off.getContext("2d")!;
  octx.drawImage(planImg, 0, 0, off.width, off.height);

  octx.globalCompositeOperation = "destination-in";
  const maskH = octx.createLinearGradient(0, 0, off.width, 0);
  maskH.addColorStop(0, "rgba(0,0,0,0)");
  maskH.addColorStop(0.05, "rgba(0,0,0,1)");
  maskH.addColorStop(0.95, "rgba(0,0,0,1)");
  maskH.addColorStop(1, "rgba(0,0,0,0)");
  octx.fillStyle = maskH;
  octx.fillRect(0, 0, off.width, off.height);

  const maskV = octx.createLinearGradient(0, 0, 0, off.height);
  maskV.addColorStop(0, "rgba(0,0,0,0)");
  maskV.addColorStop(0.05, "rgba(0,0,0,1)");
  maskV.addColorStop(0.95, "rgba(0,0,0,1)");
  maskV.addColorStop(1, "rgba(0,0,0,0)");
  octx.fillStyle = maskV;
  octx.fillRect(0, 0, off.width, off.height);

  ctx.drawImage(off, dx, dy);

  // Subtle faint charcoal smudge & stray construction ticks in the outer margins
  ctx.strokeStyle = "rgba(45, 42, 38, 0.14)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(dx - 80, dy + dh * 0.31);
  ctx.lineTo(dx + 30, dy + dh * 0.31);
  ctx.moveTo(dx + dw - 30, dy + dh * 0.31);
  ctx.lineTo(dx + dw + 90, dy + dh * 0.31);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}
