import test from "node:test";
import assert from "node:assert/strict";

import { blendPair, buildAt, coverDpr, coverRect, firstPassSize, frameAt, frameSrc, fromMaster, preloadOrder, ramp, stepAt } from "../src/lib/sequence.ts";

test("preloadOrder returns every index exactly once", () => {
  for (const n of [1, 57, 100, 113]) {
    const order = preloadOrder(n);
    assert.equal(order.length, n);
    assert.deepEqual([...order].sort((a, b) => a - b), Array.from({ length: n }, (_, i) => i));
  }
});

test("preloadOrder starts with the stride-8 first pass", () => {
  const order = preloadOrder(113);
  assert.equal(firstPassSize(113), 15);
  assert.deepEqual(order.slice(0, 15), Array.from({ length: 15 }, (_, i) => i * 8));
  assert.equal(firstPassSize(57), 8);
  // A count whose last frame is off-stride still gets the last frame in the first pass.
  assert.equal(firstPassSize(100), 14);
  assert.equal(preloadOrder(100)[13], 99);
});

test("frameAt clamps at both ends and maps linearly between", () => {
  assert.equal(frameAt(-1, 113, 0.03, 0.9), 0);
  assert.equal(frameAt(0.03, 113, 0.03, 0.9), 0);
  assert.equal(frameAt(0.9, 113, 0.03, 0.9), 112);
  assert.equal(frameAt(2, 113, 0.03, 0.9), 112);
  assert.equal(frameAt(0.5, 57), 28);
});

test("blendPair falls back to the nearest loaded neighbours", () => {
  const all = () => true;
  assert.deepEqual(blendPair(5.25, 113, all), { a: 5, b: 6, t: 0.25 });
  assert.deepEqual(blendPair(5, 113, all), { a: 5, b: 5, t: 0 });
  const keyframes = (i) => i % 8 === 0;
  assert.deepEqual(blendPair(4, 113, keyframes), { a: 0, b: 8, t: 0.5 });
  assert.deepEqual(blendPair(112, 113, keyframes), { a: 112, b: 112, t: 0 });
  assert.equal(blendPair(3, 113, () => false), null);
  assert.deepEqual(blendPair(3, 113, (i) => i === 10), { a: 10, b: 10, t: 0 });
});

test("coverRect crops the long axis and frameSrc pads to 4 digits", () => {
  assert.deepEqual(coverRect({ width: 1600, height: 900 }, 800, 900), { sx: 400, sy: 0, sw: 800, sh: 900 });
  assert.equal(frameSrc("/seq/hero/v2/d", 0), "/seq/hero/v2/d/0001.webp");
});

test("fromMaster maps 113-frame numbers onto the 57-frame mobile set", () => {
  assert.equal(fromMaster(1, 113), 0);
  assert.equal(fromMaster(113, 113), 112);
  assert.equal(fromMaster(1, 57), 0);
  assert.equal(fromMaster(113, 57), 56);
  assert.equal(fromMaster(75, 57), 37);
  assert.equal(fromMaster(500, 57), 56);
});

test("stepAt switches past an edge only once p clears the hysteresis band", () => {
  const edges = [0.21, 0.52, 0.71, 0.94];
  assert.equal(stepAt(0, edges, 0, 0.01), 0);
  assert.equal(stepAt(0.215, edges, 0, 0.01), 0); // inside the band: stay
  assert.equal(stepAt(0.221, edges, 0, 0.01), 1);
  assert.equal(stepAt(0.205, edges, 1, 0.01), 1); // inside the band going back: stay
  assert.equal(stepAt(0.199, edges, 1, 0.01), 0);
  assert.equal(stepAt(0.8, edges, 0, 0.01), 3); // a jump crosses several edges at once
  assert.equal(stepAt(1, edges, 0, 0.01), 4);
  assert.equal(stepAt(0.1, edges, 4, 0.01), 0);
  assert.equal(stepAt(0.21, edges, 2, 0), 1);
});

test("coverDpr never makes the canvas denser than the visible frame pixels", () => {
  assert.equal(coverDpr(1600, 900, 1440, 900, 2), 1); // retina laptop: the frame has 1 px per CSS px
  assert.equal(coverDpr(864, 1080, 390, 844, 3), 1080 / 844); // phone: height-bound crop
  assert.equal(coverDpr(1600, 900, 800, 450, 1.5), 1.5); // small box: device DPR wins
  assert.equal(coverDpr(1600, 900, 3840, 2160, 1), 1); // never below 1
});

test("buildAt joins the intro and the scroll build without a jump", () => {
  assert.equal(buildAt(0, 0, 0.66), 0);
  assert.equal(buildAt(0, 0.25, 0.66), 0.25); // intro done, not scrolled
  assert.equal(buildAt(0.66, 0.1, 0.66), 1); // build end reaches 1 whatever the intro has reached
  assert.equal(buildAt(0.9, 0.25, 0.66), 1);
  assert.equal(buildAt(0.33, 0.25, 0.66), 0.625);
  // Scrolling mid-intro: the intro still moving only ever pushes e forward, never past 1.
  assert.ok(buildAt(0.2, 0.2, 0.66) < buildAt(0.2, 0.25, 0.66));
  assert.equal(ramp(0.96, 0.92, 1).toFixed(2), "0.50");
  assert.equal(ramp(0.5, 0.92, 1), 0);
});

test("the build ends on the opening pose before the hero copy leaves, with the house up by B3", async () => {
  const { BEATS, BUILD, HERO_P } = await import("../src/content/hero.ts");
  // e = 1 (the clay house on the tour's opening pose) is reached inside the hero, whatever the intro reached.
  assert.equal(buildAt(BUILD.end, 0, BUILD.end), 1);
  assert.equal(buildAt(BUILD.end, BUILD.intro.to, BUILD.end), 1);
  assert.ok(BUILD.end < HERO_P.hudOut[0]);
  // Beats tile the build in order, and B3 ("walk in today") only shows once the walls are up (layer walls end at e 0.7).
  for (let i = 1; i < BEATS.length; i++) assert.equal(BEATS[i].range[0], BEATS[i - 1].range[1]);
  const edge = BEATS[3].range[0];
  for (const p of [edge - HERO_P.hysteresis, edge + HERO_P.hysteresis]) {
    const e = buildAt(p, BUILD.intro.to, BUILD.end);
    assert.ok(e >= 0.7 && e < 1, `e=${e} at p=${p}`);
  }
});

test("the tour rail starts on the opening pose at rest and never jumps", async () => {
  // path.ts uses the app's "@/" alias and extensionless imports: resolve them for this one import.
  const { registerHooks } = await import("node:module");
  const src = new URL("../src/", import.meta.url);
  registerHooks({
    resolve(spec, ctx, next) {
      if (spec.startsWith("@/")) return next(new URL(`${spec.slice(2)}.ts`, src).href, ctx);
      if (spec.startsWith("./") && ctx.parentURL?.includes("/src/three/") && !/\.\w+$/.test(spec)) return next(`${spec}.ts`, ctx);
      return next(spec, ctx);
    },
  });
  const THREE = await import("three");
  const { createRail } = await import("../src/three/path.ts");
  const { OPENING } = await import("../src/three/plan.ts");
  const { TOUR } = await import("../src/content/rooms.ts");
  const rail = createRail(1);
  const pos = new THREE.Vector3();
  const look = new THREE.Vector3();
  rail.pose(0, pos, look);
  assert.ok(pos.distanceTo(new THREE.Vector3(...OPENING.pos)) < 1e-6 && look.distanceTo(new THREE.Vector3(...OPENING.target)) < 1e-6);
  rail.pose(1e-4, pos, look);
  assert.ok(pos.distanceTo(new THREE.Vector3(...OPENING.pos)) < 1e-3, "leaves the opening pose from rest");
  // C1 in practice: per 1e-4 of q the camera moves under 10 cm and the view turns under 2°, with no speed spikes.
  const prev = new THREE.Vector3();
  const prevDir = new THREE.Vector3();
  const dir = new THREE.Vector3();
  let lastStep = 0;
  for (let i = 0; i <= 10000; i++) {
    const q = (i / 10000) * TOUR.outro;
    rail.pose(q, pos, look);
    dir.copy(look).sub(pos).normalize();
    if (i) {
      const step = pos.distanceTo(prev);
      assert.ok(step < 0.1, `q=${q.toFixed(4)} moves ${step.toFixed(3)} m`);
      assert.ok(dir.angleTo(prevDir) < THREE.MathUtils.degToRad(2), `q=${q.toFixed(4)} turns`);
      if (i > 1) assert.ok(Math.abs(step - lastStep) < 0.02, `q=${q.toFixed(4)} speed jump`);
      lastStep = step;
    }
    prev.copy(pos);
    prevDir.copy(dir);
  }
  // No whip-pans: the view turns at most a few degrees per 11 px of scroll anywhere on the rail, desktop (700vh track)
  // and phone (540vh, exterior pulled back by fit), and the dive from the orbit into the living room stays calmer still.
  const { fit } = await import("../src/three/plan.ts");
  const { STOP_PART, stopStart } = await import("../src/content/rooms.ts");
  const firstDwell = stopStart(0) + STOP_PART.dwell[0] * TOUR.stop;
  for (const [w, h, track] of [[1261, 665, 7], [390, 844, 5.4]]) {
    const r = createRail(fit(w / h));
    const notch = 11 / (track * h);
    const sub = 4;
    const turns = [];
    for (let q = 0; q <= TOUR.outro; q += notch / sub) {
      r.pose(q, pos, look);
      dir.copy(look).sub(pos).normalize();
      turns.push(q > 0 ? THREE.MathUtils.radToDeg(dir.angleTo(prevDir)) : 0);
      prevDir.copy(dir);
    }
    for (let i = sub; i < turns.length; i++) {
      const q = (i * notch) / sub;
      const deg = turns.slice(i - sub + 1, i + 1).reduce((a, b) => a + b, 0);
      const cap = q > TOUR.pins && q < firstDwell ? 2.8 : 3.6;
      assert.ok(deg < cap, `${w}x${h} q=${q.toFixed(4)} turns ${deg.toFixed(2)}° per 11 px`);
    }
  }
});
