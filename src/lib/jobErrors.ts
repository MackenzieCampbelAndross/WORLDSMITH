/**
 * Structured build-job error codes, shared with the Python worker
 * (propertyai/floor_plan_reconstruction/engine/errors.py) and the Electron admin
 * app (propertyai/desktop/src/shared/errors.ts). Keep all three in step; the
 * contract test in tests/jobErrors.test.mjs checks this list.
 *
 * `retryable` means a lease-expiry re-claim may try the same job again without
 * a human. Everything else needs operations to act (confirm scale, re-approve,
 * replace the drawing) before the job is queued again.
 */
export const JOB_ERROR_CODES = {
  SCALE_UNCONFIRMED: { retryable: false, label: "Building dimensions need confirming" },
  SOURCE_MISSING: { retryable: false, label: "No drawing could be downloaded" },
  SOURCE_DOWNLOAD_FAILED: { retryable: true, label: "Drawing download failed" },
  PARSE_FAILED: { retryable: false, label: "The drawing could not be read" },
  GEOMETRY_INVALID: { retryable: false, label: "Generated geometry failed validation" },
  CONTRACT_INVALID: { retryable: false, label: "A plan or scene file broke its schema" },
  VALIDATION_MISMATCH: { retryable: false, label: "The model does not match the drawing" },
  QUALITY_GATE_FAILED: { retryable: false, label: "The visual quality gate failed" },
  RENDERER_VERSION_MISMATCH: { retryable: false, label: "Blender or UE5 version is not the pinned one" },
  RENDERER_FAILED: { retryable: true, label: "Blender or UE5 exited with an error" },
  UPLOAD_FAILED: { retryable: true, label: "Uploading outputs failed" },
  LEASE_LOST: { retryable: true, label: "Another worker took over this job" },
  ATTEMPTS_EXHAUSTED: { retryable: false, label: "Retry limit reached" },
  INTERNAL: { retryable: false, label: "Unexpected worker error" },
} as const;

export type JobErrorCode = keyof typeof JOB_ERROR_CODES;

export function isJobErrorCode(value: unknown): value is JobErrorCode {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(JOB_ERROR_CODES, value);
}

/** Normalise whatever a worker sent into a known code. */
export function normaliseJobErrorCode(value: unknown): JobErrorCode {
  return isJobErrorCode(value) ? value : "INTERNAL";
}
