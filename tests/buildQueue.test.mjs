import test from "node:test";
import assert from "node:assert/strict";

import {
  buildQueueMode,
  isSceneOutputFile,
  projectStateForJob,
  sceneObjectPath,
} from "../src/lib/buildQueue.ts";
import { JOB_ERROR_CODES, normaliseJobErrorCode } from "../src/lib/jobErrors.ts";
import {
  WORKER_MAX_ATTEMPTS,
  buildIdempotencyKey,
  extractOpsMetadata,
  isWorkerClaimable,
} from "../src/lib/workflow.ts";

const ORG = "00000000-0000-4000-8000-00000000000a";
const PROJECT = "10000000-0000-4000-8000-000000000001";
const SCENE = "aaaaaaaa-0000-4000-8000-000000000001";

test("scene outputs follow scenes/{org}/{project}/{scene_version}/{file}", () => {
  assert.equal(sceneObjectPath(ORG, PROJECT, SCENE, "scene.glb"), `${ORG}/${PROJECT}/${SCENE}/scene.glb`);
  assert.throws(() => sceneObjectPath("../etc", PROJECT, SCENE, "scene.glb"));
  assert.equal(isSceneOutputFile("thumbnail.webp"), true);
  assert.equal(isSceneOutputFile("../../x.glb"), false);
});

test("legacy queue stays the default; jobs is opt-in", () => {
  const before = process.env.BUILD_QUEUE;
  delete process.env.BUILD_QUEUE;
  assert.equal(buildQueueMode(), "legacy");
  process.env.BUILD_QUEUE = "jobs";
  assert.equal(buildQueueMode(), "jobs");
  process.env.BUILD_QUEUE = "anything-else";
  assert.equal(buildQueueMode(), "legacy");
  if (before === undefined) delete process.env.BUILD_QUEUE;
  else process.env.BUILD_QUEUE = before;
});

test("job lifecycle maps onto the unchanged portal states", () => {
  assert.equal(projectStateForJob("queued").workflowState, "APPROVED_FOR_PROCESSING");
  assert.equal(projectStateForJob("claimed").projectStatus, "ASSETS_RECEIVED");
  assert.equal(projectStateForJob("validating").projectStatus, "PROCESSING");
  assert.ok(projectStateForJob("uploading").progress > projectStateForJob("parsing").progress);
  assert.equal(projectStateForJob("ready").workflowState, "QUALITY_INSPECTION");
  assert.equal(projectStateForJob("failed").workflowState, "FAILED");
});

test("retry limit stops re-claims of one approval", () => {
  const scope = (attemptCount) => ({
    ops: {
      workflowState: "WORKER_CLAIMED",
      attemptCount,
      leaseExpiresAt: new Date(Date.now() - 1000).toISOString(),
    },
  });
  assert.equal(isWorkerClaimable("ASSETS_RECEIVED", scope(1)), true);
  assert.equal(isWorkerClaimable("ASSETS_RECEIVED", scope(WORKER_MAX_ATTEMPTS)), false);
  assert.equal(
    isWorkerClaimable("REVIEWING", { ops: { workflowState: "APPROVED_FOR_PROCESSING", attemptCount: 0 } }),
    true,
  );
});

test("idempotency key changes with each approval, not with re-claims", () => {
  const a = extractOpsMetadata({ ops: { workflowState: "APPROVED_FOR_PROCESSING", reviewedAt: "2026-12-01T10:00:00Z" } });
  const b = extractOpsMetadata({ ops: { workflowState: "WORKER_CLAIMED", reviewedAt: "2026-12-01T10:00:00Z", attemptCount: 2 } });
  const c = extractOpsMetadata({ ops: { workflowState: "APPROVED_FOR_PROCESSING", reviewedAt: "2026-12-02T09:00:00Z" } });
  assert.equal(buildIdempotencyKey(PROJECT, a), buildIdempotencyKey(PROJECT, b));
  assert.notEqual(buildIdempotencyKey(PROJECT, a), buildIdempotencyKey(PROJECT, c));
});

test("unknown worker error codes become INTERNAL", () => {
  assert.equal(normaliseJobErrorCode("LEASE_LOST"), "LEASE_LOST");
  assert.equal(normaliseJobErrorCode("rm -rf"), "INTERNAL");
  assert.equal(JOB_ERROR_CODES.UPLOAD_FAILED.retryable, true);
  assert.equal(JOB_ERROR_CODES.PARSE_FAILED.retryable, false);
});
