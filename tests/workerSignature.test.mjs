import test from "node:test";
import assert from "node:assert/strict";

import {
  signWorkerCanonical,
  workerCanonical,
  workerSignatureMatches,
  workerTimestampFresh,
  WORKER_SIGNATURE_SKEW_MS,
} from "../src/lib/workerSignature.ts";

// Vectors produced by the engine's own algorithm
// (propertyai/floor_plan_reconstruction/intake.py `_portal_get` and worker.py
// `_signed_headers`) with a throwaway secret. If either side changes its
// canonical string, these stop matching.
const SECRET = "test-secret-not-real";
const TS = "1796145748000";

test("GET canonical matches the engine's pull signature byte for byte", () => {
  const canonical = workerCanonical("get", "/api/production/queue", TS, "0123456789abcdef0123456789abcdef");
  assert.equal(canonical, `GET\n/api/production/queue\n${TS}\n0123456789abcdef0123456789abcdef`);
  assert.equal(
    signWorkerCanonical(SECRET, canonical),
    "sha256=0a0a6a2e8b3ef8b0900f33be5ce827de8a926be1973851b5996e2a9befe64165",
  );
});

test("POST canonical binds the body hash, matching the worker client", () => {
  const canonical = workerCanonical("POST", "/api/worker/jobs/p1/claim", TS, "fedcba9876543210", Buffer.from('{"a":1}'));
  assert.equal(
    signWorkerCanonical(SECRET, canonical),
    "sha256=a63472eb887e9ca923f9e2a83eb7d24bc93e75bcb4086aedd689b6a70626667c",
  );
});

test("signature check rejects a wrong secret, a tampered path and a missing prefix", () => {
  const canonical = workerCanonical("GET", "/api/production/queue", TS, "0123456789abcdef");
  const good = signWorkerCanonical(SECRET, canonical);
  assert.equal(workerSignatureMatches(SECRET, canonical, good), true);
  assert.equal(workerSignatureMatches(SECRET, canonical, good.toUpperCase().replace("SHA256=", "sha256=")), true);
  assert.equal(workerSignatureMatches("another-secret", canonical, good), false);
  assert.equal(
    workerSignatureMatches(SECRET, workerCanonical("GET", "/api/worker/jobs", TS, "0123456789abcdef"), good),
    false,
  );
  assert.equal(workerSignatureMatches(SECRET, canonical, good.slice("sha256=".length)), false);
  assert.equal(workerSignatureMatches(SECRET, canonical, "sha256=" + "0".repeat(64)), false);
});

test("timestamps outside the five-minute window are refused", () => {
  const now = 1_796_145_748_000;
  assert.equal(workerTimestampFresh(String(now), now), true);
  assert.equal(workerTimestampFresh(String(now - WORKER_SIGNATURE_SKEW_MS), now), true);
  assert.equal(workerTimestampFresh(String(now - WORKER_SIGNATURE_SKEW_MS - 1), now), false);
  assert.equal(workerTimestampFresh(String(now + WORKER_SIGNATURE_SKEW_MS + 1), now), false);
  assert.equal(workerTimestampFresh("not-a-number", now), false);
});
