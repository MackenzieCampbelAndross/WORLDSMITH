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

test("the B3 switch (photo dissolve) stays inside the engine's still range both ways", async () => {
  const { BEATS, BUILD, HERO_P } = await import("../src/content/hero.ts");
  const edge = BEATS[3].range[0];
  for (const p of [edge - HERO_P.hysteresis, edge + HERO_P.hysteresis]) {
    const e = buildAt(p, BUILD.intro.to, BUILD.end);
    assert.ok(e >= 0.92 && e <= 1, `e=${e} at p=${p}`);
  }
});
