import * as THREE from "three";

export function makeRand(seedInit: number) {
  let seed = seedInit;
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

/**
 * Generates once per page. dispose() only frees a texture's GPU copy, so the next engine (a new renderer)
 * re-uploads the same object instead of redrawing it on the main thread mid-scroll.
 */
const once = <T>(make: () => T) => {
  let v: T | undefined;
  return () => (v ??= make());
};

/** Diffuse, normal and roughness maps for one surface. The villa box-projects UVs in metres, so repeat stays 1. */
export interface PbrMaps {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
}

/** Canvas of w×h pixels; `scale` < 1 keeps drawing code in logical units on a smaller bitmap. */
const canvas2d = (w: number, h = w, scale = 1) => {
  const c = document.createElement("canvas");
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.scale(scale, scale);
  return [c, ctx] as const;
};
// Stone and concrete are drawn in 1024-unit logic onto 512 px maps: ~1 cm per texel, finer than a screen pixel
// at the Process camera's distance, and a quarter of the generation, upload and memory cost.
const HALF = 0.5;

const tex = (c: HTMLCanvasElement, color = false) => {
  const t = new THREE.CanvasTexture(c);
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
};

/** Tangent-space normal map from a tileable height canvas (red channel, white = high). */
function normalFrom(height: HTMLCanvasElement, strength: number): THREE.CanvasTexture {
  const w = height.width;
  const h = height.height;
  const src = height.getContext("2d", { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
  const [c, ctx] = canvas2d(w, h);
  const img = ctx.createImageData(w, h);
  const H = (x: number, y: number) => src[(((y + h) % h) * w + ((x + w) % w)) * 4] / 255;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Canvas y runs down while texture v runs up (flipY), hence +dy.
      const dx = (H(x + 1, y) - H(x - 1, y)) * strength;
      const dy = (H(x, y + 1) - H(x, y - 1)) * strength;
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const i = (y * w + x) * 4;
      img.data[i] = (-dx * inv * 0.5 + 0.5) * 255;
      img.data[i + 1] = (dy * inv * 0.5 + 0.5) * 255;
      img.data[i + 2] = (inv * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return tex(c);
}

/** Honed travertine paving: 4×4 tiles per map (1.2 m each at the villa's 4.8 m tile), banded veins, pores, joints. */
export const createTravertineMaps = once((): PbrMaps => {
  const size = 1024;
  const [cD, d] = canvas2d(size, size, HALF);
  const [cH, hgt] = canvas2d(size, size, HALF);
  const [cR, r] = canvas2d(256);
  const rand = makeRand(901);
  const step = size / 4;

  hgt.fillStyle = "#b4b4b4";
  hgt.fillRect(0, 0, size, size);
  // Each stone is cut from a slightly different bed: its own tone and polish.
  for (let ty = 0; ty < 4; ty++) {
    for (let tx = 0; tx < 4; tx++) {
      const t = (rand() - 0.5) * 16;
      d.fillStyle = `rgb(${222 + t}, ${212 + t * 0.9}, ${193 + t * 0.8})`;
      d.fillRect(tx * step, ty * step, step, step);
      const g = 150 + (rand() - 0.5) * 40;
      r.fillStyle = `rgb(${g}, ${g}, ${g})`;
      r.fillRect(tx * 64, ty * 64, 64, 64);
    }
  }
  // Banded veining, running along the cut
  for (let i = 0; i < 260; i++) {
    const y = rand() * size;
    const hh = 1 + rand() * 12;
    const a = 0.03 + rand() * 0.08;
    d.fillStyle = rand() > 0.5 ? `rgba(168, 150, 124, ${a})` : `rgba(250, 245, 236, ${a})`;
    d.fillRect(0, y, size, hh);
    hgt.fillStyle = `rgba(150, 150, 150, ${a * 1.6})`;
    hgt.fillRect(0, y, size, hh * 0.6);
  }
  // Open pores: dark, sunken, rougher
  for (let i = 0; i < 3800; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 1 + rand() * 6;
    d.fillStyle = `rgba(122, 108, 88, ${0.06 + rand() * 0.1})`;
    d.fillRect(x, y, w, 1.5);
    hgt.fillStyle = `rgba(40, 40, 40, ${0.2 + rand() * 0.25})`;
    hgt.fillRect(x, y, w, 1.5);
    r.fillStyle = "rgba(235, 235, 235, 0.5)";
    r.fillRect(x / 4, y / 4, Math.max(1, w / 4), 1);
  }
  // Joints
  d.strokeStyle = "rgba(128, 114, 96, 0.4)";
  d.lineWidth = 2;
  hgt.strokeStyle = "#303030";
  hgt.lineWidth = 4;
  r.strokeStyle = "#f0f0f0";
  r.lineWidth = 2;
  for (let i = 0; i <= 4; i++) {
    const p = i * step;
    for (const [ctx, k] of [[d, 1], [hgt, 1], [r, 0.25]] as const) {
      ctx.beginPath();
      ctx.moveTo(p * k, 0);
      ctx.lineTo(p * k, size * k);
      ctx.moveTo(0, p * k);
      ctx.lineTo(size * k, p * k);
      ctx.stroke();
    }
  }
  return { map: tex(cD, true), normalMap: normalFrom(cH, 2.2), roughnessMap: tex(cR) };
});

/** Board-formed concrete: 0.4 m boards (2.4 m map), panel joints, tie holes and trowel mottling. */
export const createConcreteMaps = once((): PbrMaps => {
  const size = 1024;
  const [cD, d] = canvas2d(size, size, HALF);
  const [cH, hgt] = canvas2d(size, size, HALF);
  const [cR, r] = canvas2d(256);
  const rand = makeRand(314);
  const board = size / 6;

  hgt.fillStyle = "#909090";
  hgt.fillRect(0, 0, size, size);
  for (let b = 0; b < 6; b++) {
    const y = b * board;
    const t = (rand() - 0.5) * 9;
    d.fillStyle = `rgb(${236 + t}, ${231 + t}, ${221 + t})`;
    d.fillRect(0, y, size, board);
    const g = 190 + (rand() - 0.5) * 24;
    r.fillStyle = `rgb(${g}, ${g}, ${g})`;
    r.fillRect(0, y / 4, 256, board / 4);
    // Faint timber grain printed by the formwork
    for (let i = 0; i < 26; i++) {
      const gy = y + rand() * board;
      hgt.fillStyle = `rgba(${rand() > 0.5 ? 170 : 110}, 128, 128, 0.18)`;
      hgt.fillRect(0, gy, size, 1 + rand() * 2);
    }
    d.fillStyle = "rgba(120, 112, 100, 0.18)";
    d.fillRect(0, y, size, 2);
    hgt.fillStyle = "#4a4a4a";
    hgt.fillRect(0, y, size, 3);
  }
  // Panel joints every 1.2 m and tie holes on a 0.6 m grid
  for (const x of [0, size / 2]) {
    d.fillStyle = "rgba(110, 102, 92, 0.22)";
    d.fillRect(x, 0, 2, size);
    hgt.fillStyle = "#3a3a3a";
    hgt.fillRect(x, 0, 3, size);
  }
  for (let ty = 0; ty < 4; ty++) {
    for (let tx = 0; tx < 4; tx++) {
      const x = (tx + 0.5) * (size / 4);
      const y = (ty + 0.5) * (size / 4);
      d.fillStyle = "rgba(96, 90, 80, 0.5)";
      hgt.fillStyle = "#262626";
      for (const ctx of [d, hgt]) {
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  for (let i = 0; i < 5000; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const s = 1 + rand() * 3;
    d.fillStyle = rand() > 0.5 ? "rgba(150, 142, 130, 0.05)" : "rgba(255, 253, 248, 0.07)";
    d.fillRect(x, y, s, s);
    hgt.fillStyle = rand() > 0.5 ? "rgba(100,100,100,0.14)" : "rgba(180,180,180,0.14)";
    hgt.fillRect(x, y, s, s);
  }
  return { map: tex(cD, true), normalMap: normalFrom(cH, 1.6), roughnessMap: tex(cR) };
});

/** Cedar: 0.125 m boards along u (8 per 1 m map), each with its own tone, grain and oil sheen. */
export const createCedarMaps = once((): PbrMaps => {
  const size = 512;
  const [cD, d] = canvas2d(size);
  const [cH, hgt] = canvas2d(size);
  const [cR, r] = canvas2d(128);
  const rand = makeRand(777);
  const board = size / 8;

  for (let b = 0; b < 8; b++) {
    const y = b * board;
    const t = (rand() - 0.5) * 26;
    d.fillStyle = `rgb(${182 + t}, ${142 + t * 0.8}, ${104 + t * 0.6})`;
    d.fillRect(0, y, size, board);
    hgt.fillStyle = "#a0a0a0";
    hgt.fillRect(0, y, size, board);
    const g = 120 + (rand() - 0.5) * 40;
    r.fillStyle = `rgb(${g}, ${g}, ${g})`;
    r.fillRect(0, y / 4, 128, board / 4);
    for (let i = 0; i < 22; i++) {
      const gy = y + rand() * board;
      d.strokeStyle = rand() > 0.4 ? "rgba(96, 62, 34, 0.2)" : "rgba(214, 176, 132, 0.18)";
      d.lineWidth = 0.6 + rand() * 1.4;
      d.beginPath();
      d.moveTo(0, gy);
      d.bezierCurveTo(size * 0.33, gy + (rand() - 0.5) * 5, size * 0.66, gy + (rand() - 0.5) * 5, size, gy);
      d.stroke();
      hgt.fillStyle = "rgba(60, 60, 60, 0.25)";
      hgt.fillRect(0, gy, size, 1);
    }
    d.fillStyle = "rgba(60, 38, 20, 0.45)";
    d.fillRect(0, y, size, 2);
    hgt.fillStyle = "#202020";
    hgt.fillRect(0, y, size, 3);
  }
  return { map: tex(cD, true), normalMap: normalFrom(cH, 2), roughnessMap: tex(cR) };
});

/** Tileable pool ripples (integer wave numbers only, so the map wraps without a seam). */
export const createWaterNormalMap = once((): THREE.CanvasTexture => {
  const size = 128;
  const [c, ctx] = canvas2d(size);
  const img = ctx.createImageData(size, size);
  // [ku, kv, amplitude, phase]: the height is Σ a·sin(ku·u + kv·v + φ); the normal is its gradient.
  const waves = [
    [3, 1, 0.5, 0.3], [-2, 4, 0.42, 1.9], [5, -3, 0.26, 4.1], [7, 6, 0.16, 2.2], [-9, 4, 0.12, 5.3], [11, -10, 0.07, 0.8],
  ];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / size) * Math.PI * 2;
      const v = (y / size) * Math.PI * 2;
      let dx = 0;
      let dy = 0;
      for (const [ku, kv, a, ph] of waves) {
        const cs = Math.cos(ku * u + kv * v + ph) * a;
        dx += cs * ku * 0.12;
        dy += cs * kv * 0.12;
      }
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const i = (y * size + x) * 4;
      img.data[i] = (-dx * inv * 0.5 + 0.5) * 255;
      img.data[i + 1] = (dy * inv * 0.5 + 0.5) * 255;
      img.data[i + 2] = (inv * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = tex(c);
  t.anisotropy = 1;
  return t;
});

/**
 * Near-white lawn detail (vertex colours carry the hue, so this only modulates them): soft clumping and
 * 1.5 m mowing stripes, 12 per map so they tile at the terrain's 18 m repeat.
 */
export const createLawnTexture = once((): THREE.CanvasTexture => {
  const size = 256;
  const [c, ctx] = canvas2d(size);
  const img = ctx.createImageData(size, size);
  const rand = makeRand(555);
  const ph = [rand() * 6.28, rand() * 6.28, rand() * 6.28, rand() * 6.28];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / size) * Math.PI * 2;
      const v = (y / size) * Math.PI * 2;
      // Fine clumps only: a coarse term repeats as a visible lattice across the lawn's 5x5 tiling. The lawn's
      // vertex colours carry the large-scale mottling instead.
      const clump = Math.sin(u * 13 - v * 9 + ph[2]) * Math.sin(v * 11 + ph[3]) * 0.3;
      const stripe = Math.floor((x / size) * 12) % 2 ? 0.012 : -0.012;
      const l = 0.9 + clump * 0.05 + stripe + (rand() - 0.5) * 0.08;
      const i = (y * size + x) * 4;
      img.data[i] = l * 236;
      img.data[i + 1] = l * 240;
      img.data[i + 2] = l * 226;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const t = tex(c, true);
  t.repeat.set(5, 5);
  return t;
});

/**
 * Planting layout in plan metres, [x, z, scale]. The villa grows trees here and the vellum plan draws their
 * canopies, so the drawing and the world agree.
 */
export const PLANTING = {
  olives: [
    [-9.8, -3.0, 1.15],
    [8.7, -3.6, 1.25],
    [9.9, 2.6, 1.0],
    [8.4, 7.3, 0.95],
    [-7.6, 6.6, 1.05],
  ],
  cypresses: [-11, -8.25, -5.5, -2.75, 0, 2.75, 5.5, 8.25, 11].map((x, i) => [x, -7.7, 0.92 + ((i * 7) % 5) * 0.04]),
  shrubs: [
    ...[-1.0, 0.9, 2.8, 4.7, 6.6].map((x, i) => [x, 6.2, 0.68 + (i % 2) * 0.06]),
    [-9.2, -0.2, 1],
    [-9.3, 3.0, 0.9],
    [-12.3, 2.4, 1.1],
    [-12.2, -1.2, 0.95],
    [-2.4, 8.4, 0.9],
    [10.6, -5.6, 1],
    [11.9, -1.0, 1.05],
  ],
} as const;

/**
 * Generates a high-res drafting vellum texture with cotton-rag fiber grain,
 * architectural border, title block, and a realistic dark-graphite pencil
 * floor plan of the luxury villa.
 */
/** World size of the plan sheet (x by z, metres); the texture maps 1:1 onto a plane this size at the origin. */
export const PLAN_SHEET = { w: 30, d: 22.5 } as const;

function drawPlan(): HTMLCanvasElement {
  const w = 2048;
  const h = 1536;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  const rand = makeRand(1337);

  // Warm translucent cotton-rag vellum base
  ctx.fillStyle = "#f2ede1";
  ctx.fillRect(0, 0, w, h);

  const paperGrad = ctx.createRadialGradient(w * 0.5, h * 0.48, 120, w * 0.5, h * 0.5, w * 0.7);
  paperGrad.addColorStop(0, "rgba(255, 252, 244, 0.45)");
  paperGrad.addColorStop(0.7, "rgba(235, 227, 210, 0.22)");
  paperGrad.addColorStop(1, "rgba(216, 206, 186, 0.45)");
  ctx.fillStyle = paperGrad;
  ctx.fillRect(0, 0, w, h);

  // Cotton fiber micro-specks
  for (let i = 0; i < 7000; i++) {
    const x = rand() * w;
    const y = rand() * h;
    ctx.fillStyle =
      rand() > 0.5
        ? `rgba(120, 108, 88, ${0.02 + rand() * 0.04})`
        : `rgba(255, 255, 250, ${0.04 + rand() * 0.08})`;
    ctx.fillRect(x, y, 1 + rand() * 2, 1 + rand() * 1.5);
  }

  // World coordinates mapped to the sheet
  const scaleX = w / PLAN_SHEET.w;
  const scaleZ = h / PLAN_SHEET.d;
  const px = (wx: number) => w * 0.5 + wx * scaleX;
  const pz = (wz: number) => h * 0.5 + wz * scaleZ;

  // Subtle drafting grid
  ctx.strokeStyle = "rgba(85, 80, 72, 0.075)";
  ctx.lineWidth = 1;
  for (let gx = -15; gx <= 15; gx += 1) {
    ctx.beginPath();
    ctx.moveTo(px(gx), pz(-12));
    ctx.lineTo(px(gx), pz(12));
    ctx.stroke();
  }
  for (let gz = -11; gz <= 11; gz += 1) {
    ctx.beginPath();
    ctx.moveTo(px(-15), pz(gz));
    ctx.lineTo(px(15), pz(gz));
    ctx.stroke();
  }

  const pencilLine = (
    x1: number,
    z1: number,
    x2: number,
    z2: number,
    opts?: {
      weight?: number;
      alpha?: number;
      overshoot?: number;
      doublePass?: boolean;
      dashed?: boolean;
    },
  ) => {
    const weight = opts?.weight ?? 2.0;
    const alpha = opts?.alpha ?? 0.8;
    const overshoot = opts?.overshoot ?? 0.18;
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz) || 1;
    const ux = dx / len;
    const uz = dz / len;

    const sx = px(x1 - ux * overshoot);
    const sz = pz(z1 - uz * overshoot);
    const ex = px(x2 + ux * overshoot);
    const ez = pz(z2 + uz * overshoot);

    ctx.save();
    if (opts?.dashed) ctx.setLineDash([8, 7]);
    ctx.lineCap = "round";

    const passes = opts?.doublePass ? 2 : 1;
    for (let p = 0; p < passes; p++) {
      ctx.strokeStyle = `rgba(32, 32, 30, ${p === 0 ? alpha : alpha * 0.42})`;
      ctx.lineWidth = p === 0 ? weight : weight * 0.65;
      ctx.beginPath();
      const steps = Math.max(4, Math.floor(len * 4));
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const jx = (rand() - 0.5) * 1.3;
        const jz = (rand() - 0.5) * 1.3;
        const cx = sx + (ex - sx) * t + jx;
        const cz = sz + (ez - sz) * t + jz;
        if (i === 0) ctx.moveTo(cx, cz);
        else ctx.lineTo(cx, cz);
      }
      ctx.stroke();
    }
    ctx.restore();
  };

  const pencilRect = (
    cx: number,
    cz: number,
    rw: number,
    rd: number,
    opts?: Parameters<typeof pencilLine>[4],
  ) => {
    const x1 = cx - rw / 2;
    const x2 = cx + rw / 2;
    const z1 = cz - rd / 2;
    const z2 = cz + rd / 2;
    pencilLine(x1, z1, x2, z1, opts);
    pencilLine(x2, z1, x2, z2, opts);
    pencilLine(x2, z2, x1, z2, opts);
    pencilLine(x1, z2, x1, z1, opts);
  };

  // Faint graphite smudge / eraser revision marks
  const smudge = (wx: number, wz: number, rx: number, rz: number) => {
    const g = ctx.createRadialGradient(px(wx), pz(wz), 4, px(wx), pz(wz), rx * scaleX);
    g.addColorStop(0, "rgba(50, 48, 44, 0.08)");
    g.addColorStop(0.6, "rgba(70, 66, 58, 0.03)");
    g.addColorStop(1, "rgba(70, 66, 58, 0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(px(wx), pz(wz), rx * scaleX, rz * scaleZ, rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  };
  smudge(-2.5, -1.8, 1.8, 0.9);
  smudge(3.6, 2.2, 1.5, 1.1);
  smudge(0.2, 4.1, 2.2, 0.7);

  // Faint construction axis lines
  pencilLine(-14, -3.6, 14, -3.6, { weight: 1.0, alpha: 0.24, overshoot: 0.5 });
  pencilLine(-14, 2.6, 14, 2.6, { weight: 1.0, alpha: 0.24, overshoot: 0.5 });
  pencilLine(-5.8, -10, -5.8, 10, { weight: 1.0, alpha: 0.24, overshoot: 0.5 });
  pencilLine(4.8, -10, 4.8, 10, { weight: 1.0, alpha: 0.24, overshoot: 0.5 });

  // Estate Boundary & Approach Road
  pencilRect(0, 0, 26, 18.4, { weight: 1.5, alpha: 0.36, dashed: true, overshoot: 0.2 });
  pencilLine(-14.5, 7.6, -5.5, 7.6, { weight: 1.4, alpha: 0.35, overshoot: 0.2 });
  pencilLine(-14.5, 12.0, -5.5, 12.0, { weight: 1.4, alpha: 0.35, overshoot: 0.2 });
  pencilRect(-7.6, 6.2, 9.2, 6.2, { weight: 1.2, alpha: 0.3, overshoot: 0.15 });

  // Terrace Podium & Infinity Pool
  pencilRect(0.2, 0.8, 14.4, 9.6, { weight: 2.0, alpha: 0.58, overshoot: 0.22 });
  pencilRect(2.6, 3.6, 7.6, 2.9, { weight: 2.6, alpha: 0.78, doublePass: true, overshoot: 0.18 });
  ctx.strokeStyle = "rgba(40, 42, 44, 0.18)";
  ctx.lineWidth = 1;
  for (let hx = -1.0; hx < 6.2; hx += 0.45) {
    ctx.beginPath();
    ctx.moveTo(px(hx), pz(2.2));
    ctx.lineTo(px(hx + 0.8), pz(5.0));
    ctx.stroke();
  }

  // Ground Floor Main Villa Footprint (matches 3D coordinates 1:1)
  pencilRect(-0.5, -0.9, 10.2, 5.4, {
    weight: 4.0,
    alpha: 0.88,
    doublePass: true,
    overshoot: 0.22,
  });
  pencilRect(-5.0, -0.2, 3.6, 6.8, {
    weight: 3.6,
    alpha: 0.85,
    doublePass: true,
    overshoot: 0.2,
  });

  // Interior Partitions
  pencilLine(-2.2, -3.6, -2.2, 1.8, { weight: 2.6, alpha: 0.8, overshoot: 0.14 });
  pencilLine(1.4, -3.6, 1.4, -0.4, { weight: 2.6, alpha: 0.8, overshoot: 0.14 });
  pencilLine(-2.2, -0.8, 4.6, -0.8, { weight: 2.0, alpha: 0.6, dashed: true, overshoot: 0.1 });

  // Upper Cantilever Dashed Projection
  pencilRect(1.7, 0.6, 8.2, 5.1, {
    weight: 2.0,
    alpha: 0.62,
    dashed: true,
    overshoot: 0.2,
  });

  // Staircase treads
  for (let s = 0; s < 9; s++) {
    const sx = -1.85 + s * 0.32;
    pencilLine(sx, -3.3, sx, -1.9, { weight: 1.4, alpha: 0.72, overshoot: 0.05 });
  }

  // Door swing arcs
  const drawDoorSwing = (cx: number, cz: number, r: number, a0: number, a1: number) => {
    ctx.save();
    ctx.strokeStyle = "rgba(38, 38, 36, 0.55)";
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(px(cx), pz(cz), r * scaleX, a0, a1);
    ctx.stroke();
    ctx.restore();
    pencilLine(cx, cz, cx + Math.cos(a0) * r, cz + Math.sin(a0) * r, {
      weight: 1.8,
      alpha: 0.7,
      overshoot: 0.03,
    });
  };
  drawDoorSwing(-3.2, 0.6, 0.95, 0, Math.PI * 0.5);
  drawDoorSwing(1.4, -1.5, 0.85, Math.PI * 0.5, Math.PI);

  // Dimensions
  const dimLine = (x1: number, z1: number, x2: number, z2: number, label: string) => {
    pencilLine(x1, z1, x2, z2, { weight: 1.1, alpha: 0.5, overshoot: 0.25 });
    pencilLine(x1 - 0.15, z1 - 0.15, x1 + 0.15, z1 + 0.15, { weight: 1.8, alpha: 0.6, overshoot: 0 });
    pencilLine(x2 - 0.15, z2 - 0.15, x2 + 0.15, z2 + 0.15, { weight: 1.8, alpha: 0.6, overshoot: 0 });
    ctx.save();
    ctx.fillStyle = "rgba(35, 35, 32, 0.65)";
    ctx.font = "500 20px monospace";
    ctx.textAlign = "center";
    ctx.fillText(label, px((x1 + x2) / 2), pz((z1 + z2) / 2) - 8);
    ctx.restore();
  };
  dimLine(-6.8, -4.7, 4.6, -4.7, "11.40 m");
  dimLine(-7.9, -3.6, -7.9, 3.2, "6.80 m");
  dimLine(-1.2, 5.7, 6.4, 5.7, "POOL 7.60 m");

  // Room labels
  ctx.save();
  ctx.fillStyle = "rgba(32, 32, 30, 0.62)";
  ctx.font = "italic 23px Georgia, serif";
  ctx.textAlign = "center";
  ctx.fillText("LIVING PAVILION", px(1.5), pz(0.4));
  ctx.fillText("KITCHEN / DINING", px(-0.4), pz(-2.1));
  ctx.fillText("ENTRY COURT", px(-5.0), pz(1.1));
  ctx.fillText("INFINITY POOL", px(2.6), pz(3.7));
  ctx.fillText("CANTILEVER OVERHEAD", px(2.5), pz(1.5));
  ctx.restore();

  // Planting: olive canopies, cypress dots and shrub circles where the world grows them
  const ring = (x: number, z: number, rad: number, dashed: boolean, alpha: number) => {
    ctx.save();
    ctx.strokeStyle = `rgba(36, 38, 34, ${alpha})`;
    ctx.lineWidth = 1.6;
    if (dashed) ctx.setLineDash([7, 6]);
    ctx.beginPath();
    ctx.arc(px(x), pz(z), rad * scaleX, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  };
  for (const [x, z, s] of PLANTING.olives) {
    ring(x, z, 1.7 * s, true, 0.5);
    pencilLine(x - 0.25, z, x + 0.25, z, { weight: 1.2, alpha: 0.6, overshoot: 0 });
    pencilLine(x, z - 0.25, x, z + 0.25, { weight: 1.2, alpha: 0.6, overshoot: 0 });
  }
  for (const [x, z, s] of PLANTING.cypresses) ring(x, z, 0.55 * s, false, 0.55);
  for (const [x, z, s] of PLANTING.shrubs) ring(x, z, 0.42 * s, false, 0.4);

  // Sheet Border & Title Block
  ctx.strokeStyle = "rgba(35, 35, 32, 0.45)";
  ctx.lineWidth = 2;
  ctx.strokeRect(48, 48, w - 96, h - 96);

  const tbW = 380;
  const tbH = 112;
  const tbX = w - 68 - tbW;
  const tbY = h - 68 - tbH;
  ctx.strokeStyle = "rgba(35, 35, 32, 0.5)";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(tbX, tbY, tbW, tbH);
  ctx.beginPath();
  ctx.moveTo(tbX, tbY + 42);
  ctx.lineTo(tbX + tbW, tbY + 42);
  ctx.stroke();

  ctx.fillStyle = "rgba(32, 32, 30, 0.78)";
  ctx.font = "600 18px Georgia, serif";
  ctx.fillText("CRESTION LABS  //  VILLA 01", tbX + 16, tbY + 27);
  ctx.font = "500 13px monospace";
  ctx.fillStyle = "rgba(32, 32, 30, 0.62)";
  ctx.fillText("SHEET A-101   SCALE 1:100   REV 04", tbX + 16, tbY + 68);
  ctx.fillText("GROUND PLAN & CANTILEVER PROJECTION", tbX + 16, tbY + 94);

  return canvas;
}

let plan: HTMLCanvasElement | undefined;
/**
 * The drawn sheet, made once per page: Process shows this same canvas as its CSS poster while Explore holds
 * the WebGL context, then uploads it as the 3D sheet's texture.
 */
export const vellumPlan = () => (plan ??= drawPlan());

export function createVellumPlanTexture(): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(vellumPlan());
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}
