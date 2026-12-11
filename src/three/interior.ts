// Room-by-room furnishing of Casa Verdant: furniture, lighting, textiles, plants and the lived-in
// accessories the buyer tour lingers on. A generator so the async build yields between rooms.
import * as THREE from "three";
import type { Kit } from "./kit";
import type { Materials } from "./materials";
import { FLOOR, WALL_H, turn, type Furniture } from "./furniture";
import type { createPlants } from "./plants";
import { lathe, rbox, rng, spline } from "./shapes";

type Plants = ReturnType<typeof createPlants>;

/** Canvas painting for the framed art (abstract, in the villa palette). */
function artTexture(palette: [string, string, string], mode: "arches" | "landscape" | "strokes", seed: number) {
  const c = document.createElement("canvas");
  c.width = 480;
  c.height = 340;
  const ctx = c.getContext("2d")!;
  const r = rng(seed);
  const grad = ctx.createLinearGradient(0, 0, 480, 340);
  grad.addColorStop(0, palette[0]);
  grad.addColorStop(1, palette[1]);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 480, 340);
  ctx.strokeStyle = ctx.fillStyle = palette[2];
  if (mode === "arches") {
    ctx.lineWidth = 26;
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.arc(240, 350, 100 + i * 48, Math.PI, Math.PI * 2);
      ctx.stroke();
    }
  } else if (mode === "landscape") {
    ctx.globalAlpha = 0.28;
    ctx.beginPath();
    ctx.moveTo(0, 260);
    ctx.bezierCurveTo(140, 220, 260, 290, 480, 200);
    ctx.lineTo(480, 340);
    ctx.lineTo(0, 340);
    ctx.fill();
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.arc(120, 100, 60, 0, Math.PI * 2);
    ctx.fill();
  } else {
    for (let i = 0; i < 5; i++) {
      ctx.globalAlpha = 0.18 + i * 0.05;
      ctx.lineWidth = 8 + i * 3;
      ctx.beginPath();
      ctx.moveTo(40 + i * 22, 300);
      ctx.bezierCurveTo(160, 60 + i * 14, 300, 300 - i * 16, 450, 70 + i * 18);
      ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
  for (let i = 0; i < 2600; i++) {
    const v = 120 + r() * 70;
    ctx.fillStyle = `rgba(${v},${v},${v},0.035)`;
    ctx.fillRect(r() * 480, r() * 340, 1.4, 1.4);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function* furnish(
  k: Kit,
  M: Materials,
  F: Furniture,
  P: Plants,
  own: (x: THREE.Material | THREE.Texture) => void,
): Generator<void, void> {
  const { put, at } = k;
  const PI = Math.PI;

  /** Framed canvas on a wall; `facing` is the direction the picture looks. */
  const art = (x: number, y: number, z: number, w: number, h: number, facing: "+x" | "-x" | "+z" | "-z", tex: THREE.Texture) => {
    const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.88 });
    own(tex);
    own(mat);
    const ry = facing === "+z" ? 0 : facing === "-z" ? PI : facing === "+x" ? PI / 2 : -PI / 2;
    at(x, z, ry, () => {
      put(rbox(w + 0.08, h + 0.08, 0.035, 0.008, 2), M.oak, [0, y, 0.0175], { uv: 1.2 });
      put(new THREE.PlaneGeometry(w, h), mat, [0, y, 0.037], { cast: false });
    });
  };

  const fruit = (n: number, r: number, seed: number) => {
    const rr = rng(seed);
    const mats = [M.clay, M.sage, M.rust];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * PI * 2 + rr();
      put(k.tpl(`fruit${r}`, () => new THREE.SphereGeometry(r, k.seg(16), k.seg(12))), mats[i % 3], [Math.cos(a) * r * 1.1, r * 1.3 + (i === n - 1 ? r * 0.8 : 0), Math.sin(a) * r * 1.1]);
    }
  };

  // ============================================================ LIVING
  at(-4.35, -4.75, 0, () => F.rug(4.0, 4.2));
  yield;
  at(-5.85, -3.15, turn("-x"), () => F.sofa(2.7, 1.0, M.sofa, { accent: [M.rust, M.linen, M.sage] }));
  yield;
  at(-4.5, -3.1, 0, () => {
    F.table(1.3, 0.7, 0.27, M.oak, M.black, 0.04);
    put(rbox(1.18, 0.025, 0.6, 0.008, 2), M.walnut, [0, FLOOR + 0.08, 0], { uv: 1.2 });
  });
  yield;
  at(-4.74, -3.2, 0.16, () => F.books(3, 1), FLOOR + 0.27);
  yield;
  at(-4.18, -2.98, 0, () => {
    F.bowl(0.16);
    fruit(3, 0.04, 3);
  }, FLOOR + 0.27);
  yield;
  at(-4.62, -2.92, 0, () => {
    F.vase(0.22, M.ceramic, 0.06);
    P.stems(0.2, 0.9, 5);
  }, FLOOR + 0.27);
  yield;
  at(-2.11, -3.1, turn("+x"), () => {
    F.cabinet(1.6, 0.46, 0.42, M.walnut, { doors: 3, top: M.travertine, pull: "none", plinth: 0.08 });
    put(rbox(1.62, 0.93, 0.035, 0.01, 2), M.frameDark, [0, FLOOR + 1.5, -0.21]);
  });
  yield;
  at(-2.11, -2.6, turn("+x"), () => F.books(2, 4), FLOOR + 0.49);
  yield;
  at(-2.11, -3.6, 0, () => F.vase(0.3, M.clayPot, 0.08), FLOOR + 0.49);
  yield;
  at(-4.9, -7.1, 0, () => F.sofa(0.86, 0.84, M.oatmeal, { legH: 0.14, seats: 1, accent: [M.rust], legMat: M.oak }));
  yield;
  at(-3.5, -7.1, 0, () => F.sofa(0.86, 0.84, M.oatmeal, { legH: 0.14, seats: 1, accent: [M.linen], legMat: M.oak }));
  yield;
  at(-4.2, -7.3, 0, () => {
    put(lathe(spline([[0.16, 0], [0.05, 0.03], [0.04, 0.25], [0.06, 0.46], [0.22, 0.48]], 10), k.seg(28)), M.walnut, [0, FLOOR, 0]);
    put(new THREE.CylinderGeometry(0.22, 0.22, 0.025, k.seg(36)), M.travertine, [0, FLOOR + 0.49, 0]);
  });
  yield;
  at(-4.2, -7.3, 0, () => F.vase(0.18, M.clayPot, 0.07), FLOOR + 0.5);
  yield;
  P.fig(-6.0, -8.0, 1.2, 11);
  yield;
  P.potPalm(-2.55, -7.7, 0.6, 12);
  yield;
  at(-2.78, -6.55, 0, () => F.floorLamp());
  yield;
  F.ceilingLamp(-4.2, -5.2);
  yield;
  F.downlight(-2.8, -7.4);
  yield;
  F.downlight(-5.6, -7.4);
  yield;
  for (const z of [-7.95, -4.85]) at(-6.4, z, PI / 2, () => F.curtain(0.55, 3.43, M.drape)); // rod 12 cm over the 3.6 head; south panel clear of the sofa
  yield;

  // ============================================================ DINING
  at(-4.6, 1.1, 0, () => F.table(2.0, 1.1, 0.8, M.oak, M.walnut, 0.05));
  yield;
  at(-4.6, 1.1, 0, () => put(rbox(1.1, 0.006, 0.34, 0.003, 1), M.linen, [0, 0.003, 0], { uv: 4, cast: false }), FLOOR + 0.8); // ends short of the head setting
  yield;
  for (const [x, z, ry] of [[-5.15, -0.1, 0], [-4.05, -0.1, 0], [-5.15, 2.3, PI], [-4.05, 2.3, PI], [-5.95, 1.1, PI / 2]] as const)
    at(x, z, ry, () => F.chair(M.leather));
  for (const [x, z] of [[-5.15, 0.75], [-4.05, 0.75], [-5.15, 1.45], [-4.05, 1.45], [-5.4, 1.1]] as const)
    at(x, z, 0, () => {
      F.plate(0.13);
      put(k.tpl("napkin", () => rbox(0.12, 0.008, 0.18, 0.003, 1)), M.sage, [0.18, 0.004, 0]);
    }, FLOOR + 0.8);
  at(-4.3, 1.1, 0, () => {
    F.vase(0.3, M.ceramic, 0.08);
    P.stems(0.28, 1.1, 21);
  }, FLOOR + 0.806);
  yield;
  at(-4.95, 1.1, 0, () => {
    F.bowl(0.15, M.walnut);
    fruit(4, 0.04, 7);
  }, FLOOR + 0.806);
  yield;
  F.pendant(-4.95, 1.1, 1.0);
  yield;
  F.pendant(-4.25, 1.1, 1.0);
  yield;
  at(-6.21, -0.75, turn("-x"), () => F.cabinet(1.5, 0.6, 0.46, M.walnut, { doors: 3, top: M.travertine, pull: "none" })); // top on the 0.9 sill line
  yield;
  at(-6.21, -1.15, 0, () => F.vase(0.34, M.clayPot, 0.09), FLOOR + 0.63);
  yield;
  at(-6.21, -0.4, 0, () => F.books(3, 9), FLOOR + 0.63);
  yield;
  art(-6.44, 2.1, 2.4, 1.35, 0.98, "+x", artTexture(["#d8c7ad", "#ad987c", "#54402f"], "landscape", 31));
  yield;
  P.fig(-5.95, 3.42, 1.0, 13, M.clayPot); // north-west corner: the tour's dining dwell starts by the door, where it stood in the lens
  yield;

  // ============================================================ KITCHEN
  at(-3.22, 6.35, 0, () => F.rug(1.0, 2.6));
  yield;
  at(-3.53, 8.12, turn("+z"), () => {
    F.cabinet(1.7, 0.86, 0.6, M.painted, { doors: 3 });
    put(rbox(1.78, 0.04, 0.66, 0.008, 2), M.counter, [0, FLOOR + 0.88, 0.02], { uv: 0.8 });
    // undermount sink: steel rim, dark basin, gooseneck tap behind it
    put(rbox(0.52, 0.006, 0.4, 0.004, 1), M.steel, [0.15, FLOOR + 0.903, 0.04]);
    put(rbox(0.46, 0.004, 0.34, 0.002, 1), M.black, [0.15, FLOOR + 0.906, 0.04], { cast: false });
    at(0.15, -0.2, 0, () => F.tap(0.3, 0.2), FLOOR + 0.9);
    // board, bowl, crock and herbs
    at(-0.3, 0.1, 0.08, () => put(rbox(0.38, 0.025, 0.26, 0.008, 2), M.oak, [0, 0.0125, 0], { uv: 2 }), FLOOR + 0.9);
    at(-0.33, 0.08, 0, () => {
      F.bowl(0.15);
      fruit(3, 0.045, 2);
    }, FLOOR + 0.925); // on the board
    at(0.72, 0.12, 0, () => {
      F.vase(0.17, M.walnut, 0.08);
      P.stems(0.14, 0.6, 33);
    }, FLOOR + 0.9);
  });
  yield;
  for (const [i, jx] of [-3.6, -3.35, -3.1].entries())
    at(jx, 8.5, 0, () => {
      put(k.tpl(`jar${i}`, () => lathe([[0, 0], [0.05, 0], [0.055, 0.02], [0.055, 0.16 + i * 0.03], [0.05, 0.17 + i * 0.03], [0, 0.17 + i * 0.03]], k.seg(24))), M.ceramic, [0, 0, 0]);
      put(new THREE.CylinderGeometry(0.056, 0.056, 0.025, k.seg(24)), M.oak, [0, 0.18 + i * 0.03, 0]);
    }, 1.33); // inner sill board top (world.ts: sill + 0.03)
  at(-4.12, 5.2, turn("-x"), () => {
    F.cabinet(1.4, 0.86, 0.56, M.painted, { doors: 2 });
    put(rbox(1.46, 0.04, 0.62, 0.008, 2), M.counter, [0, FLOOR + 0.88, 0.02], { uv: 0.8 });
  });
  yield;
  put(rbox(0.5, 0.008, 0.58, 0.003, 1), M.frameDark, [-4.1, FLOOR + 0.904, 5.2], { cast: false });
  yield;
  for (const [bx, bz] of [[-4.22, 5.05], [-3.98, 5.05], [-4.22, 5.35], [-3.98, 5.35]] as const)
    put(k.tpl("burner", () => lathe([[0.06, 0], [0.075, 0], [0.075, 0.002], [0.06, 0.002]], k.seg(24))), M.metal, [bx, FLOOR + 0.908, bz], { cast: false });
  // fridge: brushed steel, split doors, bar handles
  put(rbox(0.68, 2.1, 0.7, 0.02, 3), M.steel, [-2.27, FLOOR + 1.05, 8.05]);
  yield;
  put(rbox(0.66, 0.008, 0.01, 0.003, 1), M.black, [-2.27, FLOOR + 1.35, 7.7], { cast: false });
  yield;
  put(rbox(0.016, 0.5, 0.025, 0.007, 2), M.metal, [-2.02, FLOOR + 1.08, 7.6875]);
  yield;
  put(rbox(0.016, 0.42, 0.025, 0.007, 2), M.metal, [-2.02, FLOOR + 1.67, 7.6875]);
  yield;
  k.collide(0.68, 2.1, 0.7, -2.27, FLOOR + 1.05, 8.05);
  yield;
  F.ceilingLamp(-3.2, 6.2, 0.14, WALL_H);
  yield;
  F.downlight(-3.15, 4.6, WALL_H);
  yield;

  // Utility
  for (const ux of [-6.05, -5.35]) {
    put(rbox(0.62, 0.86, 0.62, 0.03, 3), M.porcelain, [ux, FLOOR + 0.43, 8.1]);
    at(ux, 7.79, 0, () => {
      put(lathe([[0.16, 0], [0.2, 0], [0.2, 0.025], [0.16, 0.03]], k.seg(32)), M.metal, [0, 0, 0], { r: [-PI / 2, 0, 0] });
      put(new THREE.CircleGeometry(0.165, k.seg(32)).rotateY(PI), M.frameDark, [0, 0, -0.02], { cast: false }); // glass in the ring, facing the room
    }, FLOOR + 0.5);
    k.collide(0.62, 0.86, 0.62, ux, FLOOR + 0.43, 8.1);
  }
  at(-6.14, 5.1, turn("-x"), () => F.cabinet(1.5, 0.8, 0.56, M.painted, { doors: 2, top: M.counter }));
  yield;
  put(rbox(0.3, 0.03, 1.0, 0.008, 2), M.oak, [-6.31, 1.9, 7.93], { uv: 1.2 }); // solid wall north of the window
  yield;
  for (let i = 0; i < 3; i++) put(F.pillow(0.26, 0.06, 0.34, 0.2), i % 2 ? M.linen : M.oatmeal, [-6.31, 1.95 + i * 0.065, 7.78], { uv: 4 });
  yield;
  F.ceilingLamp(-5.5, 6.2, 0.1, WALL_H);
  yield;

  // ============================================================ FOYER, HALL, PASSAGE
  at(0, -6.9, 0, () => F.rug(1.6, 2.2));
  yield;
  at(1.49, -6.1, turn("+x"), () => F.cabinet(1.15, 0.52, 0.42, M.walnut, { drawers: 2, top: M.travertine, pull: "knob" }));
  yield;
  at(1.49, -6.4, 0, () => F.vase(0.24, M.ceramic, 0.07), FLOOR + 0.55);
  yield;
  // round mirror with a brass ring
  at(1.714, -6.1, -PI / 2, () => {
    put(new THREE.CylinderGeometry(0.4, 0.4, 0.012, k.seg(48)), M.mirror, [0, 1.85, 0.01], { r: [PI / 2, 0, 0] });
    put(new THREE.TorusGeometry(0.405, 0.016, 8, k.seg(64)), M.brass, [0, 1.85, 0.02]);
  });
  yield;
  P.fig(1.2, -7.95, 0.85, 14); // 1.07 m slot between the door leaf and the partition: a palm's fronds cannot fit
  yield;
  F.ceilingLamp(0, -6.4, 0.15);
  yield;
  F.downlight(0, -8.0);
  yield;
  at(-1.52, -2.7, turn("-x"), () => F.cabinet(1.1, 0.7, 0.36, M.walnut, { doors: 2, top: M.travertine, pull: "none" }));
  yield;
  at(-1.52, -2.95, 0, () => F.books(3, 2), FLOOR + 0.73);
  yield;
  at(-1.52, -2.4, 0, () => {
    F.vase(0.32, M.ceramic, 0.08);
    P.stems(0.3, 1.0, 41);
  }, FLOOR + 0.73);
  yield;
  art(-1.72, 2.05, -2.7, 0.7, 0.9, "+x", artTexture(["#c9a27c", "#e2d3bd", "#7a4a2c"], "arches", 32));
  yield;
  F.ceilingLamp(0.2, -3.0, 0.15);
  yield;
  at(-1.55, 3.3, turn("-x"), () => F.cabinet(0.9, 1.9, 0.32, M.oak, { doors: 2, pull: "none" }));
  yield;
  art(1.72, 2.0, 3.0, 0.6, 0.8, "-x", artTexture(["#b9c6b5", "#e9e4d6", "#41604c"], "strokes", 33));
  yield;
  at(0, 5.0, 0, () => F.rug(1.1, 3.4));
  yield;
  for (const z of [2.0, 4.0, 6.0, 7.8]) F.downlight(0, z, WALL_H);
  yield;

  // ============================================================ MASTER BEDROOM + BATH
  at(5.25, -6.1, turn("+x"), () => F.bed(2.05, 2.1, { accent: [M.clay, M.sage, M.linen], throwMat: M.rust }));
  yield;
  for (const z of [-7.55, -4.65]) {
    at(6.15, z, turn("+x"), () => F.cabinet(0.48, 0.5, 0.42, M.walnut, { drawers: 2, pull: "knob", top: M.oak, plinth: 0 }));
    at(6.15, z, 0, () => F.tableLamp(0.5), FLOOR + 0.53);
  }
  yield;
  at(2.19, -7.0, turn("-x"), () => F.wardrobe(2.4, 0.6)); // west partition: off the north window
  yield;
  at(5.1, -3.15, turn("+z"), () => F.cabinet(1.2, 0.86, 0.5, M.walnut, { drawers: 3, top: M.travertine })); // back on the bath partition
  yield;
  at(4.75, -3.13, 0, () => F.vase(0.26, M.ceramic, 0.075), FLOOR + 0.89);
  yield;
  at(5.35, -3.15, 0.2, () => F.books(2, 6), FLOOR + 0.89);
  yield;
  at(4.6, -6.1, 0, () => F.rug(2.4, 3.2));
  yield;
  P.fig(2.4, -3.3, 1.0, 15);
  yield;
  art(5.1, 2.1, -2.88, 1.0, 0.7, "-z", artTexture(["#d9c9b2", "#b49a7c", "#3f5a48"], "strokes", 34));
  yield;
  F.ceilingLamp(4.2, -5.8, 0.16);
  yield;
  for (const [dx, dz] of [[2.7, -7.6], [5.6, -7.6], [2.7, -3.6], [5.6, -3.6]] as const) F.downlight(dx, dz);
  yield;
  at(6.4, -4.1, -PI / 2, () => F.curtain(0.5, 3.32, M.drape)); // one panel on the free south jamb: headboard, nightstands and lamps fill the window wall
  yield;

  // freestanding oval tub
  at(5.95, -1.5, 0, () => {
    const prof: Array<[number, number]> = spline([[0.36, 0], [0.44, 0.08], [0.49, 0.36], [0.5, 0.5]], 8).concat([[0.48, 0.53], [0.455, 0.5], [0.43, 0.3], [0.34, 0.12], [0, 0.1]]);
    put(lathe(prof, k.seg(40)), M.porcelain, [0, FLOOR, 0], { s: [0.86, 1.1, 1.8] });
    at(-0.52, 0, PI / 2, () => F.tap(0.85, 0.25), FLOOR); // spout over the water
  });
  yield;
  k.collide(0.9, 0.6, 1.9, 5.95, FLOOR + 0.3, -1.5);
  put(rbox(0.5, 0.012, 0.8, 0.004, 1), M.linen, [5.2, FLOOR + 0.006, -1.0], { uv: 4, cast: false }); // bath mat
  yield;
  // vanity: floating walnut drawers, travertine top, vessel basin, round mirror
  at(3.25, -0.535, PI, () => {
    F.cabinet(1.5, 0.42, 0.48, M.walnut, { drawers: 2, plinth: 0, y: FLOOR + 0.42, pull: "bar" });
    put(rbox(1.52, 0.035, 0.5, 0.006, 2), M.travertine, [0, FLOOR + 0.86, 0], { uv: 1 });
    put(lathe(spline([[0, 0], [0.1, 0.005], [0.18, 0.06], [0.2, 0.13]], 8).concat([[0.19, 0.135], [0.17, 0.07], [0, 0.03]]), k.seg(32)), M.porcelain, [0.25, FLOOR + 0.877, 0.02]);
    at(0.25, -0.2, 0, () => F.tap(0.3, 0.18), FLOOR + 0.877);
    put(new THREE.CylinderGeometry(0.38, 0.38, 0.012, k.seg(48)), M.mirror, [0, 1.85, -0.248], { r: [PI / 2, 0, 0] });
    put(new THREE.TorusGeometry(0.385, 0.014, 8, k.seg(64)), M.brass, [0, 1.85, -0.239]);
  });
  yield;
  at(4.9, -2.39, 0, () => {
    put(rbox(0.44, 0.86, 0.16, 0.03, 3), M.porcelain, [0, FLOOR + 0.43, -0.24]); // back-to-wall cistern box, floor to 0.86
    put(lathe(spline([[0.12, 0], [0.15, 0.1], [0.19, 0.3], [0.2, 0.38]], 8).concat([[0.17, 0.39], [0.1, 0.25], [0, 0.22]]), k.seg(32)), M.porcelain, [0, FLOOR, 0.08], { s: [1, 1, 1.32] });
    put(rbox(0.4, 0.025, 0.52, 0.012, 3), M.porcelain, [0, FLOOR + 0.395, 0.08]);
  });
  yield;
  k.collide(0.58, 0.6, 0.5, 4.9, 0.45, -2.39);
  yield;
  put(rbox(0.04, 2.3, 1.1, 0.01, 2), M.glassClear, [4.3, FLOOR + 1.18, -1.5], { cast: false }); // stands in the tray edge
  put(new THREE.CylinderGeometry(0.01, 0.01, WALL_H - FLOOR - 2.33, 8), M.brass, [4.3, (FLOOR + 2.33 + WALL_H) / 2, -1.5], { roof: true }); // ceiling stay
  yield;
  put(rbox(0.72, 0.03, 1.1, 0.01, 2), M.travertine, [3.96, FLOOR + 0.015, -1.5], { uv: 1 });
  yield;
  put(new THREE.CylinderGeometry(0.012, 0.012, WALL_H - 2.65, 10), M.brass, [3.75, (2.65 + WALL_H) / 2, -1.5], { roof: true }); // ceiling drop to the head
  put(new THREE.CylinderGeometry(0.035, 0.035, 0.01, k.seg(20)), M.brass, [3.75, WALL_H - 0.005, -1.5], { roof: true });
  yield;
  put(new THREE.CylinderGeometry(0.11, 0.11, 0.015, k.seg(32)), M.brass, [3.75, 2.65, -1.5], { roof: true });
  yield;
  put(new THREE.CylinderGeometry(0.012, 0.012, 0.75, 10), M.brass, [1.95, 1.65, -1.9], { r: [PI / 2, 0, 0] });
  for (const bz of [-2.2, -1.6]) put(new THREE.CylinderGeometry(0.008, 0.008, 0.07, 8), M.brass, [1.915, 1.65, bz], { r: [0, 0, PI / 2] }); // wall brackets
  yield;
  put(rbox(0.03, 0.55, 0.42, 0.012, 2), M.linen, [1.95, 1.4, -1.9], { uv: 4 });
  yield;
  F.ceilingLamp(4.2, -1.5, 0.11, WALL_H);
  yield;
  F.downlight(3.0, -1.5, WALL_H);
  yield;

  // ============================================================ BEDROOMS 3 AND 2
  const desk = (x: number, z: number, w: number, d: number, seed: number) =>
    at(x, z, turn("+z"), () => {
      F.table(w, d, 0.75, M.oak, M.black, 0.035);
      at(-w * 0.3, 0.05, 0.2, () => F.books(3, seed), FLOOR + 0.75);
      at(w * 0.3, -0.05, 0, () => F.tableLamp(0.42), FLOOR + 0.75);
      at(0, -0.12, 0, () => {
        F.vase(0.14, M.clayPot, 0.05);
        P.stems(0.12, 0.5, seed + 50);
      }, FLOOR + 0.75);
    });

  at(5.31, 0.86, turn("+x"), () => F.bed(1.6, 2.0, { accent: [M.sage, M.oatmeal], throwMat: M.clay }));
  yield;
  at(6.15, 2.12, turn("+x"), () => F.cabinet(0.48, 0.5, 0.42, M.walnut, { drawers: 2, pull: "knob", top: M.oak, plinth: 0 }));
  yield;
  at(6.15, 2.12, 0, () => F.tableLamp(0.5), FLOOR + 0.53);
  yield;
  at(2.95, 0.17, turn("-z"), () => F.wardrobe(1.5, 0.55));
  yield;
  desk(2.75, 3.15, 1.1, 0.5, 3);
  yield;
  at(2.75, 2.5, 0, () => F.chair(M.oatmeal));
  yield;
  at(3.9, 1.4, 0, () => F.rug(1.8, 1.4));
  yield;
  P.fig(5.7, 2.95, 0.8, 16, M.clayPot); // palm fronds cannot fit 0.26 m off the window wall
  yield;
  F.ceilingLamp(4.2, 1.5, 0.13);
  yield;
  F.downlight(2.7, 2.6);
  yield;
  at(6.4, 2.98, -PI / 2, () => F.curtain(0.45, 3.2, M.drape)); // north jamb: the south jamb is behind the headboard
  yield;

  at(5.31, 6.9, turn("+x"), () => F.bed(1.8, 2.0, { accent: [M.rust, M.sand, M.linen], throwMat: M.sage }));
  yield;
  at(6.15, 5.6, turn("+x"), () => F.cabinet(0.48, 0.5, 0.42, M.walnut, { drawers: 2, pull: "knob", top: M.oak, plinth: 0 }));
  yield;
  at(6.15, 5.68, 0, () => F.tableLamp(0.5), FLOOR + 0.53);
  yield;
  at(6.15, 5.45, 0.1, () => F.books(2, 8), FLOOR + 0.53);
  yield;
  at(3.05, 3.87, turn("-z"), () => F.wardrobe(1.6, 0.55));
  yield;
  desk(2.7, 8.16, 1.1, 0.55, 7);
  yield;
  at(2.7, 7.55, 0, () => F.chair(M.oatmeal));
  yield;
  at(3.9, 6.5, 0, () => F.rug(1.9, 1.5));
  yield;
  P.fig(2.3, 6.95, 0.85, 17, M.ceramic);
  yield;
  F.ceilingLamp(4.2, 6.0, 0.13);
  yield;
  F.downlight(3.0, 5.0);
  yield;
  at(6.4, 4.43, -PI / 2, () => F.curtain(0.45, 3.2, M.drape)); // south jamb: the north jamb is behind the headboard
  yield;

  // ============================================================ PORCH
  const P0 = 0.29 - FLOOR; // porch deck sits 2 cm above the interior floor
  at(0.3, -10.28, 0, () => F.rug(4.2, 1.5), P0);
  yield;
  at(-2.1, -10.35, 0, () => {
    for (let i = 0; i < 3; i++) put(rbox(1.9, 0.03, 0.15, 0.008, 2), M.cedar, [0, FLOOR + 0.42, -0.18 + i * 0.18], { uv: 1.2 });
    for (const sx of [-0.8, 0.8]) put(rbox(0.06, 0.4, 0.46, 0.01, 2), M.cedar, [sx, FLOOR + 0.2, 0], { uv: 1.2 });
    put(F.pillow(0.7, 0.1, 0.42, 0.2), M.oatmeal, [0.2, FLOOR + 0.49, 0], { uv: 4 });
    put(F.pillow(0.38, 0.12, 0.36, 0.3), M.rust, [-0.45, FLOOR + 0.495, 0], { r: [0, 0.35, 0], uv: 4 }); // lies flat: the bench has no back
  }, P0);
  yield;
  k.collide(1.9, 0.5, 0.52, -2.1, 0.5, -10.35);
  yield;
  for (const [lx, lz] of [[-0.72, -10.36], [1.7, -9.55]] as const)
    at(lx, lz, turn("+z"), () => F.sofa(0.74, 0.74, M.oatmeal, { legH: 0.18, seats: 1, legMat: M.cedar }), P0);
  at(0.05, -10.25, 0, () => {
    put(lathe(spline([[0.2, 0], [0.07, 0.04], [0.06, 0.2], [0.08, 0.4], [0.32, 0.43]], 10), k.seg(32)), M.cedar, [0, FLOOR, 0]);
    put(new THREE.CylinderGeometry(0.34, 0.34, 0.03, k.seg(40)), M.travertine, [0, FLOOR + 0.445, 0]);
    at(0, 0, 0, () => {
      F.bowl(0.12);
      fruit(3, 0.035, 4);
    }, FLOOR + 0.46);
  }, P0);
  yield;
  P.potPalm(-3.05, -9.45, 0.7, 18, M.stonePot, 0.29); // clear of the cedar screen, glazing and bench
  yield;
  P.potPalm(3.05, -10.1, 0.8, 19, M.stonePot, 0.29); // off the master window wall, clear of the column
  yield;
  at(1.0, -9.0, 0, () => {
    F.vase(0.16, M.clayPot, 0.07);
    P.stems(0.14, 0.7, 61);
  }, 0.29);
  yield;
}
