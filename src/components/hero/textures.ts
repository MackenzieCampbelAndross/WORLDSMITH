import * as THREE from "three";

function makeRand(seedInit: number) {
  let seed = seedInit;
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

/**
 * Warm walnut/oak wooden drafting table texture.
 */
export function createWoodTableTexture(): THREE.CanvasTexture {
  const width = 1024;
  const height = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  const rand = makeRand(42);

  ctx.fillStyle = "#4d301c";
  ctx.fillRect(0, 0, width, height);

  const plankCount = 8;
  const plankH = height / plankCount;

  for (let p = 0; p < plankCount; p++) {
    const y0 = p * plankH;
    const shift = (rand() - 0.5) * 16;
    ctx.fillStyle = `rgb(${(82 + shift) | 0}, ${(50 + shift * 0.65) | 0}, ${(30 + shift * 0.4) | 0})`;
    ctx.fillRect(0, y0, width, plankH);

    ctx.fillStyle = "rgba(18, 9, 4, 0.5)";
    ctx.fillRect(0, y0, width, 2);

    for (let i = 0; i < 120; i++) {
      const gy = y0 + rand() * plankH;
      const alpha = 0.05 + rand() * 0.11;
      ctx.strokeStyle =
        rand() > 0.45
          ? `rgba(26, 13, 5, ${alpha})`
          : `rgba(148, 98, 58, ${alpha * 0.7})`;
      ctx.lineWidth = 0.7 + rand() * 1.8;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      const amp = 2 + rand() * 5;
      const freq = 0.004 + rand() * 0.008;
      const phase = rand() * Math.PI * 2;
      for (let x = 0; x <= width; x += 32) {
        ctx.lineTo(x, gy + Math.sin(x * freq + phase) * amp);
      }
      ctx.stroke();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(3, 3);
  texture.anisotropy = 8;
  return texture;
}

/**
 * Travertine / Limestone PBR diffuse + bump maps with realistic stone veins and tile joints.
 */
export function createTravertineMaps(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 1024;
  const cDiff = document.createElement("canvas");
  const cBump = document.createElement("canvas");
  cDiff.width = cBump.width = size;
  cDiff.height = cBump.height = size;
  const ctxD = cDiff.getContext("2d")!;
  const ctxB = cBump.getContext("2d")!;
  const rand = makeRand(901);

  ctxD.fillStyle = "#ded5c4";
  ctxD.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#b8b8b8";
  ctxB.fillRect(0, 0, size, size);

  // Organic mineral veining
  for (let i = 0; i < 240; i++) {
    const y = rand() * size;
    const h = 2 + rand() * 14;
    const alpha = 0.04 + rand() * 0.08;
    ctxD.fillStyle = rand() > 0.5 ? `rgba(175, 160, 138, ${alpha})` : `rgba(248, 244, 236, ${alpha})`;
    ctxD.fillRect(0, y, size, h);
    ctxB.fillStyle = `rgba(130, 130, 130, ${alpha * 1.4})`;
    ctxB.fillRect(0, y, size, h * 0.6);
  }

  // Subtle porous stone pitting
  for (let i = 0; i < 4500; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const w = 1 + rand() * 5;
    ctxD.fillStyle = `rgba(118, 106, 88, ${0.04 + rand() * 0.08})`;
    ctxD.fillRect(x, y, w, 1.5);
    ctxB.fillStyle = `rgba(60, 60, 60, ${0.15 + rand() * 0.2})`;
    ctxB.fillRect(x, y, w, 1.5);
  }

  // Architectural large-format tile joints
  const step = size / 4;
  ctxD.strokeStyle = "rgba(110, 98, 82, 0.32)";
  ctxD.lineWidth = 2;
  ctxB.strokeStyle = "#303030";
  ctxB.lineWidth = 3;
  for (let i = 0; i <= 4; i++) {
    const p = i * step;
    ctxD.beginPath();
    ctxD.moveTo(p, 0);
    ctxD.lineTo(p, size);
    ctxD.moveTo(0, p);
    ctxD.lineTo(size, p);
    ctxD.stroke();

    ctxB.beginPath();
    ctxB.moveTo(p, 0);
    ctxB.lineTo(p, size);
    ctxB.moveTo(0, p);
    ctxB.lineTo(size, p);
    ctxB.stroke();
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(3, 2);
  map.anisotropy = 8;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(3, 2);
  return { map, bumpMap };
}

/**
 * Architectural board-formed / troweled concrete diffuse + bump maps.
 */
export function createConcreteMaps(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 1024;
  const cDiff = document.createElement("canvas");
  const cBump = document.createElement("canvas");
  cDiff.width = cBump.width = size;
  cDiff.height = cBump.height = size;
  const ctxD = cDiff.getContext("2d")!;
  const ctxB = cBump.getContext("2d")!;
  const rand = makeRand(314);

  ctxD.fillStyle = "#ece7dc";
  ctxD.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#909090";
  ctxB.fillRect(0, 0, size, size);

  // Subtle architectural panel seams
  const panelH = size / 6;
  for (let p = 0; p < 6; p++) {
    const y = p * panelH;
    const tone = (rand() - 0.5) * 10;
    ctxD.fillStyle = `rgb(${(234 + tone) | 0}, ${(229 + tone) | 0}, ${(218 + tone) | 0})`;
    ctxD.fillRect(0, y, size, panelH);
    ctxD.fillStyle = "rgba(120, 112, 100, 0.14)";
    ctxD.fillRect(0, y, size, 1.5);
    ctxB.fillStyle = "#525252";
    ctxB.fillRect(0, y, size, 2);
  }

  // Fine plaster/concrete mottling
  for (let i = 0; i < 6000; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 1 + rand() * 3;
    ctxD.fillStyle =
      rand() > 0.5 ? "rgba(155, 148, 136, 0.045)" : "rgba(255, 253, 248, 0.06)";
    ctxD.fillRect(x, y, r, r);
    ctxB.fillStyle = rand() > 0.5 ? "rgba(110,110,110,0.12)" : "rgba(170,170,170,0.12)";
    ctxB.fillRect(x, y, r, r);
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(2, 1);
  map.anisotropy = 8;

  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(2, 1);
  return { map, bumpMap };
}

/**
 * Warm architectural cedar/teak wood texture for soffits, louvers, and decking.
 */
export function createCedarMaps(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
} {
  const size = 512;
  const cDiff = document.createElement("canvas");
  const cBump = document.createElement("canvas");
  cDiff.width = cBump.width = size;
  cDiff.height = cBump.height = size;
  const ctxD = cDiff.getContext("2d")!;
  const ctxB = cBump.getContext("2d")!;
  const rand = makeRand(777);

  ctxD.fillStyle = "#925e39";
  ctxD.fillRect(0, 0, size, size);
  ctxB.fillStyle = "#888888";
  ctxB.fillRect(0, 0, size, size);

  for (let i = 0; i < 160; i++) {
    const y = rand() * size;
    ctxD.strokeStyle =
      rand() > 0.4 ? "rgba(62, 34, 16, 0.16)" : "rgba(182, 128, 82, 0.14)";
    ctxD.lineWidth = 0.8 + rand() * 1.6;
    ctxD.beginPath();
    ctxD.moveTo(0, y);
    ctxD.lineTo(size, y + (rand() - 0.5) * 6);
    ctxD.stroke();

    ctxB.strokeStyle = "rgba(55, 55, 55, 0.25)";
    ctxB.beginPath();
    ctxB.moveTo(0, y);
    ctxB.lineTo(size, y);
    ctxB.stroke();
  }

  const map = new THREE.CanvasTexture(cDiff);
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.RepeatWrapping;
  const bumpMap = new THREE.CanvasTexture(cBump);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  return { map, bumpMap };
}

/**
 * Procedural water normal map for realistic pool ripples and sun specular highlights.
 */
export function createWaterNormalMap(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const img = ctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x / size) * Math.PI * 2;
      const v = (y / size) * Math.PI * 2;
      const dx =
        Math.cos(u * 4 + v * 2) * 0.35 +
        Math.cos(u * 7 - v * 5) * 0.2 +
        Math.sin(u * 11 + v * 9) * 0.12;
      const dy =
        Math.sin(v * 4 - u * 2) * 0.35 +
        Math.sin(v * 6 + u * 5) * 0.2 +
        Math.cos(v * 10 - u * 8) * 0.12;

      const idx = (y * size + x) * 4;
      img.data[idx] = Math.min(255, Math.max(0, 128 + dx * 65));
      img.data[idx + 1] = Math.min(255, Math.max(0, 128 + dy * 65));
      img.data[idx + 2] = 245;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 2);
  return tex;
}

/**
 * Natural Mediterranean hillside grass & earth texture for surrounding estate terrain.
 */
export function createTerrainTexture(): THREE.CanvasTexture {
  const size = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const rand = makeRand(555);

  ctx.fillStyle = "#3f5035";
  ctx.fillRect(0, 0, size, size);

  for (let i = 0; i < 4500; i++) {
    const x = rand() * size;
    const y = rand() * size;
    const r = 4 + rand() * 24;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const tone = rand();
    if (tone < 0.35) {
      g.addColorStop(0, "rgba(44, 60, 36, 0.22)");
    } else if (tone < 0.7) {
      g.addColorStop(0, "rgba(86, 102, 62, 0.18)");
    } else {
      g.addColorStop(0, "rgba(108, 96, 66, 0.12)");
    }
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(12, 12);
  tex.anisotropy = 8;
  return tex;
}

/**
 * Generates a high-res drafting vellum texture with cotton-rag fiber grain,
 * architectural border, title block, and a realistic dark-graphite pencil
 * floor plan of the luxury villa.
 */
export function createVellumPlanTexture(): THREE.CanvasTexture {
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

  // World coordinates mapped to sheet (44 x 33 world units)
  const scaleX = w / 44;
  const scaleZ = h / 33;
  const px = (wx: number) => w * 0.5 + wx * scaleX;
  const pz = (wz: number) => h * 0.5 + wz * scaleZ;

  // Subtle drafting grid
  ctx.strokeStyle = "rgba(85, 80, 72, 0.075)";
  ctx.lineWidth = 1;
  for (let gx = -20; gx <= 20; gx += 1) {
    ctx.beginPath();
    ctx.moveTo(px(gx), pz(-15));
    ctx.lineTo(px(gx), pz(15));
    ctx.stroke();
  }
  for (let gz = -15; gz <= 15; gz += 1) {
    ctx.beginPath();
    ctx.moveTo(px(-20), pz(gz));
    ctx.lineTo(px(20), pz(gz));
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
    ctx.font = "500 15px monospace";
    ctx.textAlign = "center";
    ctx.fillText(label, px((x1 + x2) / 2), pz((z1 + z2) / 2) - 8);
    ctx.restore();
  };
  dimLine(-6.8, -4.7, 4.6, -4.7, "24.80 m");
  dimLine(-7.9, -3.6, -7.9, 3.2, "14.40 m");
  dimLine(-1.2, 5.7, 6.4, 5.7, "POOL 12.00 m");

  // Room labels
  ctx.save();
  ctx.fillStyle = "rgba(32, 32, 30, 0.62)";
  ctx.font = "italic 17px Georgia, serif";
  ctx.textAlign = "center";
  ctx.fillText("LIVING PAVILION", px(1.5), pz(0.4));
  ctx.fillText("KITCHEN / DINING", px(-0.4), pz(-2.1));
  ctx.fillText("ENTRY COURT", px(-5.0), pz(1.1));
  ctx.fillText("INFINITY POOL", px(2.6), pz(3.7));
  ctx.fillText("CANTILEVER OVERHEAD", px(2.5), pz(1.5));
  ctx.restore();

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

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
}
