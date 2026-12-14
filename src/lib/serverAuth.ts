import { NextResponse } from "next/server";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/supabaseConfig";
import { workerCanonical, workerSignatureMatches, workerTimestampFresh } from "@/lib/workerSignature";

export type UserRole = "client" | "staff" | "founder" | "admin";
const STAFF_ROLES = new Set<UserRole>(["staff", "founder", "admin"]);

export interface AuthenticatedContext {
  userId: string;
  email: string;
  role: UserRole;
  isStaff: boolean;
  token: string;
  serviceKey: string;
}

export function jsonNoStore(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export function serviceHeaders(serviceKey: string, json = false): Record<string, string> {
  return json
    ? {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        "Content-Type": "application/json",
      }
    : {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
      };
}

function normalizeRole(value: unknown): UserRole {
  const s = String(value ?? "").trim().toLowerCase();
  if (s === "founder" || s === "staff" || s === "admin") return s;
  return "client";
}

function isEmailAllowlisted(email: string): boolean {
  const raw = process.env.OPS_ADMIN_EMAILS?.trim() ?? "";
  if (!raw || !email) return false;
  const normalized = email.trim().toLowerCase();
  return raw
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
    .includes(normalized);
}

export async function authenticateRequest(
  request: Request,
): Promise<{ ok: true; ctx: AuthenticatedContext } | { ok: false; response: NextResponse }> {
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!serviceKey) {
    return {
      ok: false,
      response: jsonNoStore(
        { message: "Server service role is not configured (SUPABASE_SERVICE_ROLE_KEY missing)." },
        503,
      ),
    };
  }

  const authHeader = request.headers.get("authorization") ?? "";
  const token = authHeader.startsWith("Bearer ")
    ? authHeader.slice("Bearer ".length).trim()
    : "";
  if (!token) {
    console.warn("[serverAuth] authenticateRequest: no bearer token", { url: request.url });
    return {
      ok: false,
      response: jsonNoStore({ message: "Authentication required. Please sign in." }, 401),
    };
  }

  // Diagnostic: decode exp without verifying.
  let tokenExpInfo = "undecodable";
  try {
    const parts = token.split(".");
    if (parts.length === 3) {
      const payload = JSON.parse(Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as { exp?: number; sub?: string };
      const now = Math.floor(Date.now() / 1000);
      tokenExpInfo = payload.exp
        ? (payload.exp - now >= 0 ? `valid ${payload.exp - now}s` : `EXPIRED ${now - payload.exp}s ago`) + ` sub=${payload.sub ?? "?"}`
        : `no-exp sub=${payload.sub ?? "?"}`;
    }
  } catch {
    tokenExpInfo = "decode-failed";
  }

  const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${token}`,
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (!userRes.ok) {
    const body = await userRes.text().catch(() => "");
    console.warn("[serverAuth] Supabase /auth/v1/user rejected token", {
      status: userRes.status,
      statusText: userRes.statusText,
      body: body.slice(0, 300),
      tokenExpInfo,
    });
    return {
      ok: false,
      response: jsonNoStore({ message: "Session expired or invalid. Sign in again." }, 401),
    };
  }

  const user = (await userRes.json()) as {
    id?: string;
    email?: string;
    email_confirmed_at?: string | null;
    app_metadata?: Record<string, unknown>;
  };

  if (!user.id || !user.email) {
    return {
      ok: false,
      response: jsonNoStore({ message: "Session expired or invalid. Sign in again." }, 401),
    };
  }

  if (!user.email_confirmed_at) {
    return {
      ok: false,
      response: jsonNoStore({ message: "Confirm your email address before continuing." }, 403),
    };
  }

  let role = normalizeRole(user.app_metadata?.role);

  if (role === "client") {
    // Check profiles.role if migration was applied; ignore gracefully if column doesn't exist yet.
    const profileRes = await fetch(
      `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=id,role,email`,
      {
        headers: serviceHeaders(serviceKey),
        signal: AbortSignal.timeout(10_000),
      },
    ).catch(() => null);

    if (profileRes?.ok) {
      const rows = (await profileRes.json().catch(() => [])) as Array<{ role?: string }>;
      if (rows[0]?.role) {
        role = normalizeRole(rows[0].role);
      }
    }
  }

  // The email allowlist is a convenience for the founder's own deployments. It
  // is deliberately inert on preview deployments and when explicitly disabled,
  // so an unverified preview host cannot mint founder access from an env var.
  const previewDeployment = (process.env.VERCEL_ENV ?? "").trim() === "preview";
  const allowlistEnabled = (process.env.OPS_EMAIL_ALLOWLIST_DISABLED ?? "").trim() !== "true";
  if (role === "client" && allowlistEnabled && !previewDeployment && isEmailAllowlisted(user.email)) {
    role = "founder";
  }

  return {
    ok: true,
    ctx: {
      userId: user.id,
      email: user.email,
      role,
      isStaff: STAFF_ROLES.has(role),
      token,
      serviceKey,
    },
  };
}

export async function requireStaff(
  request: Request,
): Promise<{ ok: true; ctx: AuthenticatedContext } | { ok: false; response: NextResponse }> {
  const auth = await authenticateRequest(request);
  if (!auth.ok) return auth;
  if (!auth.ctx.isStaff) {
    return {
      ok: false,
      response: jsonNoStore(
        { message: "Forbidden: internal operations access requires a staff or founder role." },
        403,
      ),
    };
  }
  return auth;
}

/**
 * Verifies signed HMAC requests from the local PropertyAI worker.
 * Signature format:
 *   X-Crestion-Timestamp: <unix_ms>
 *   X-Crestion-Nonce: <unique per request>
 *   X-Crestion-Signature: sha256=<hex(HMAC_SHA256(secret, canonical))>
 * Canonical string:
 *   GET/DELETE: "<METHOD>\n<pathname>\n<timestamp>\n<nonce>"
 *   POST/PUT/PATCH: "<METHOD>\n<pathname>\n<timestamp>\n<nonce>\n<sha256_hex(rawBody)>"
 */
/**
 * Records a worker request nonce so the same signed request cannot be used twice.
 *
 * The nonce lives in the database rather than process memory, because a serverless
 * deployment spreads requests across instances that share no state.
 */
type NonceClaim = "claimed" | "replayed" | "unavailable" | "unreachable";

async function claimWorkerNonce(serviceKey: string, nonce: string): Promise<NonceClaim> {
  const response = await fetch(`${SUPABASE_URL}/rest/v1/worker_nonces`, {
    method: "POST",
    headers: { ...serviceHeaders(serviceKey, true), Prefer: "return=minimal" },
    body: JSON.stringify({ nonce, seen_at: new Date().toISOString() }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  // Fail closed either way, but tell the operator which: a missing table or an
  // unreachable database is a deployment problem, not a replay.
  if (!response) return "unreachable";
  if (response.status === 409) return "replayed";
  if (response.ok) {
    // Opportunistic cleanup keeps the table small without a scheduled job.
    const cutoff = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    void fetch(`${SUPABASE_URL}/rest/v1/worker_nonces?seen_at=lt.${cutoff}`, {
      method: "DELETE",
      headers: serviceHeaders(serviceKey),
      signal: AbortSignal.timeout(10_000),
    }).catch(() => undefined);
    return "claimed";
  }
  return "unavailable";
}

export async function verifyWorkerSignature(
  request: Request,
  rawBody: Buffer,
): Promise<{ ok: true; serviceKey: string } | { ok: false; response: NextResponse }> {
  const secret = process.env.PRODUCTION_BACKEND_SECRET?.trim();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!secret || !serviceKey) {
    return {
      ok: false,
      response: jsonNoStore(
        { message: "Worker gateway not configured (PRODUCTION_BACKEND_SECRET or SUPABASE_SERVICE_ROLE_KEY missing)." },
        503,
      ),
    };
  }

  const signature = request.headers.get("x-crestion-signature");
  const timestamp = request.headers.get("x-crestion-timestamp");
  const nonce = request.headers.get("x-crestion-nonce") ?? "";
  if (!signature || !timestamp || !signature.startsWith("sha256=")) {
    return {
      ok: false,
      response: jsonNoStore({ message: "Missing worker signature or timestamp." }, 401),
    };
  }
  if (nonce.length < 8 || nonce.length > 128) {
    return {
      ok: false,
      response: jsonNoStore(
        { message: "Missing or malformed worker nonce (8-128 characters required)." },
        401,
      ),
    };
  }

  if (!workerTimestampFresh(timestamp)) {
    return {
      ok: false,
      response: jsonNoStore({ message: "Worker signature timestamp expired." }, 403),
    };
  }

  const url = new URL(request.url);
  const canonical = workerCanonical(request.method, url.pathname, timestamp, nonce, rawBody);
  if (!workerSignatureMatches(secret, canonical, signature)) {
    return {
      ok: false,
      response: jsonNoStore({ message: "Invalid worker signature." }, 403),
    };
  }

  const claim = await claimWorkerNonce(serviceKey, nonce);
  if (claim === "unreachable") {
    return {
      ok: false,
      response: jsonNoStore(
        {
          message:
            "Replay protection is unavailable: the portal could not reach the database to record this request. Check the network and retry.",
        },
        503,
      ),
    };
  }
  if (claim === "unavailable") {
    return {
      ok: false,
      response: jsonNoStore(
        {
          message:
            "Replay protection is unavailable on the portal: the worker_nonces table could not be written. Apply supabase/worker-nonce.sql.",
        },
        503,
      ),
    };
  }
  if (claim === "replayed") {
    return {
      ok: false,
      response: jsonNoStore(
        { message: "This signed request has already been used (nonce replayed)." },
        409,
      ),
    };
  }

  return { ok: true, serviceKey };
}
