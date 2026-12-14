import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Canonical string shared by the portal and the PropertyAI engine
 * (propertyai/floor_plan_reconstruction/intake.py `_portal_get`, and the worker
 * client). Both sides must produce it byte for byte:
 *   GET/HEAD/DELETE: "<METHOD>\n<pathname>\n<timestamp>\n<nonce>"
 *   anything else:   "<METHOD>\n<pathname>\n<timestamp>\n<nonce>\n<sha256_hex(rawBody)>"
 */
export function workerCanonical(
  method: string,
  pathname: string,
  timestamp: string,
  nonce: string,
  rawBody: Buffer | Uint8Array = Buffer.alloc(0),
): string {
  const upper = method.toUpperCase();
  const lines = [upper, pathname, timestamp, nonce];
  if (upper !== "GET" && upper !== "HEAD" && upper !== "DELETE") {
    lines.push(createHash("sha256").update(rawBody).digest("hex"));
  }
  return lines.join("\n");
}

export function signWorkerCanonical(secret: string, canonical: string): string {
  return `sha256=${createHmac("sha256", secret).update(canonical).digest("hex")}`;
}

/** Constant-time comparison of a provided `sha256=<hex>` header with the expected one. */
export function workerSignatureMatches(secret: string, canonical: string, provided: string): boolean {
  if (!provided.startsWith("sha256=")) return false;
  const expected = Buffer.from(createHmac("sha256", secret).update(canonical).digest("hex"));
  const given = Buffer.from(provided.slice("sha256=".length).trim().toLowerCase());
  return expected.length === given.length && timingSafeEqual(expected, given);
}

export const WORKER_SIGNATURE_SKEW_MS = 5 * 60 * 1000;

export function workerTimestampFresh(timestamp: string, nowMs = Date.now()): boolean {
  const sentAt = Number(timestamp);
  return Number.isFinite(sentAt) && Math.abs(nowMs - sentAt) <= WORKER_SIGNATURE_SKEW_MS;
}
