import test from "node:test";
import assert from "node:assert/strict";

import {
  distanceToBoundary,
  footprintAabb,
  footprintCorners,
  pointInPolygon,
  validatePlacement,
} from "../src/lib/interiorValidation.ts";
import { computeQuote, formatMoney, RATE_CARD, rateCardStatus } from "../src/lib/pricing.ts";

// A 4 m x 3 m room, corners at the origin.
const room = {
  id: 1,
  floor: 0,
  name: "Living Room",
  areaM2: 12,
  polygon: [
    [0, 0],
    [4, 0],
    [4, 3],
    [0, 3],
  ],
};

const sofa = { x: 2, z: 1.5, rotationDeg: 0, size: [2.2, 0.88, 0.92] };

test("pointInPolygon distinguishes inside, outside and edge points", () => {
  assert.equal(pointInPolygon([2, 1], room.polygon), true);
  assert.equal(pointInPolygon([5, 1], room.polygon), false);
  assert.equal(pointInPolygon([2, -1], room.polygon), false);
});

test("a sofa in the middle of a room is a valid placement", () => {
  const check = validatePlacement(sofa, room, []);
  assert.equal(check.ok, true, check.reason ?? "");
});

test("furniture may sit against a wall but not outside it", () => {
  const againstWall = { ...sofa, x: 1.1, z: 0.46 };
  assert.equal(validatePlacement(againstWall, room, []).ok, true);

  const outside = { ...sofa, x: 4.6, z: 1.5 };
  const check = validatePlacement(outside, room, []);
  assert.equal(check.ok, false);
  assert.match(check.reason ?? "", /outside/i);
});

test("overlapping placements are rejected", () => {
  const check = validatePlacement({ ...sofa, x: 2.2 }, room, [sofa]);
  assert.equal(check.ok, false);
  assert.match(check.reason ?? "", /overlap/i);
});

test("a placement may be updated in place without colliding with itself", () => {
  const check = validatePlacement(
    { ...sofa, id: "abc", x: 2.05 },
    room,
    [{ ...sofa, id: "abc" }],
    [],
  );
  assert.equal(check.ok, true, check.reason ?? "");
});

test("furniture cannot block a doorway", () => {
  const door = { x: 2, z: 0.1, radiusM: 0.9 };
  const check = validatePlacement({ ...sofa, x: 2, z: 0.6 }, room, [], [door]);
  assert.equal(check.ok, false);
  assert.match(check.reason ?? "", /doorway/i);
});

test("rotation changes the footprint and its bounding box", () => {
  const straight = footprintAabb({ ...sofa, rotationDeg: 0 });
  const turned = footprintAabb({ ...sofa, rotationDeg: 90 });
  assert.ok(Math.abs(straight.maxX - straight.minX - 2.2) < 1e-6);
  assert.ok(Math.abs(turned.maxX - turned.minX - 0.92) < 1e-6);
  const corners = footprintCorners({ ...sofa, rotationDeg: 45 });
  assert.equal(corners.length, 4);
});

test("a product larger than the room is refused", () => {
  const check = validatePlacement({ x: 2, z: 1.5, rotationDeg: 0, size: [9, 1, 9] }, room, []);
  assert.equal(check.ok, false);
});

test("distanceToBoundary measures to the nearest wall", () => {
  assert.ok(Math.abs(distanceToBoundary([2, 1], room.polygon) - 1) < 1e-6);
});

test("the rate card stays unapproved unless explicitly switched on", () => {
  delete process.env.PRICING_STATUS;
  assert.equal(rateCardStatus(), "unconfigured");
  process.env.PRICING_STATUS = "approved";
  assert.equal(rateCardStatus(), "approved");
  process.env.PRICING_STATUS = "something-else";
  assert.equal(rateCardStatus(), "unconfigured");
  delete process.env.PRICING_STATUS;
});

test("an unapproved rate card can never produce a payable quote", () => {
  delete process.env.PRICING_STATUS;
  const quote = computeQuote({
    widthMeters: 12,
    depthMeters: 9,
    storeys: 2,
    finishPresetId: "signature-oak",
    dimensionsConfirmed: true,
  });
  assert.equal(quote.payable, false);
  assert.ok(quote.blockers.some((blocker) => /rates are not approved/i.test(blocker)));
  assert.equal(quote.currency, "INR");
  assert.ok(quote.totalCents > 0);
});

test("an approved rate card still requires confirmed dimensions", () => {
  process.env.PRICING_STATUS = "approved";
  const provisional = computeQuote({
    widthMeters: 12,
    depthMeters: 9,
    storeys: 1,
    finishPresetId: null,
    dimensionsConfirmed: false,
  });
  assert.equal(provisional.payable, false);
  assert.ok(provisional.blockers.some((blocker) => /dimensions are not confirmed/i.test(blocker)));

  const firm = computeQuote({
    widthMeters: 12,
    depthMeters: 9,
    storeys: 1,
    finishPresetId: null,
    dimensionsConfirmed: true,
  });
  assert.equal(firm.payable, true);
  assert.equal(firm.blockers.length, 0);
  assert.equal(firm.basis.grossAreaM2, 108);

  // Money is integer minor units; no floating point leaks into the totals.
  for (const value of [firm.subtotalCents, firm.taxCents, firm.totalCents, firm.depositCents]) {
    assert.equal(Number.isInteger(value), true);
  }
  delete process.env.PRICING_STATUS;
});

test("finish tiers price the measured area and extra storeys", () => {
  const standard = computeQuote({
    widthMeters: 10,
    depthMeters: 10,
    storeys: 1,
    finishPresetId: "cool-stone",
    dimensionsConfirmed: true,
  });
  const bespoke = computeQuote({
    widthMeters: 10,
    depthMeters: 10,
    storeys: 1,
    finishPresetId: "warm-heritage",
    dimensionsConfirmed: true,
  });
  assert.ok(bespoke.totalCents > standard.totalCents);
  assert.equal(standard.basis.finishTier, "standard");
  assert.equal(bespoke.basis.finishTier, "bespoke");

  const twoStoreys = computeQuote({
    widthMeters: 10,
    depthMeters: 10,
    storeys: 2,
    finishPresetId: "cool-stone",
    dimensionsConfirmed: true,
  });
  assert.ok(twoStoreys.totalCents > standard.totalCents);
});

test("money formats in the configured currency", () => {
  assert.match(formatMoney(120000, "INR"), /1,200/);
  assert.match(formatMoney(120000, RATE_CARD.currency), /1,200/);
});
