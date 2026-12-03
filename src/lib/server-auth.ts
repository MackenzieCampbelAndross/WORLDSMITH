import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from "@/lib/supabase-config";

export type UserRole = "client" | "staff" | "founder" | "admin";
const STAFF_ROLES = new Set<UserRole>(["staff", "founder", "admin"]);

const SKEW_MS = 5 * 60 * 1000;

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
    return {
      ok: false,
      response: jsonNoStore({ message: "Authentication required. Please sign in." }, 401),
    };
  }

  const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: {
      apikey: SUPABASE_PUBLISHABLE_KEY,
      Authorization: `Bearer ${token}`,
    },
    signal: AbortSignal.timeout(10_000),
  });

  if (!userRes.ok) {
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

  if (role === "client" && isEmailAllowlisted(user.email)) {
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
 *   X-Crestion-Signature: sha256=<hex(HMAC_SHA256(secret, canonical))>
 * Canonical string:
 *   GET/DELETE: "<METHOD>\n<pathname>\n<timestamp>"
 *   POST/PUT/PATCH: "<METHOD>\n<pathname>\n<timestamp>\n<sha256_hex(rawBody)>"
 */
export function verifyWorkerSignature(
  request: Request,
  rawBody: Buffer,
): { ok: true; serviceKey: string } | { ok: false; response: NextResponse } {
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
  if (!signature || !timestamp || !signature.startsWith("sha256=")) {
    return {
      ok: false,
      response: jsonNoStore({ message: "Missing worker signature or timestamp." }, 401),
    };
  }

  const sentAt = Number(timestamp);
  if (!Number.isFinite(sentAt) || Math.abs(Date.now() - sentAt) > SKEW_MS) {
    return {
      ok: false,
      response: jsonNoStore({ message: "Worker signature timestamp expired." }, 403),
    };
  }

  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const canonicalLines = [method, url.pathname, timestamp];
  if (method !== "GET" && method !== "HEAD" && method !== "DELETE") {
    const bodyHash = createHash("sha256").update(rawBody).digest("hex");
    canonicalLines.push(bodyHash);
  }
  const canonical = canonicalLines.join("\n");

  const expected = Buffer.from(createHmac("sha256", secret).update(canonical).digest("hex"));
  const provided = Buffer.from(signature.slice("sha256=".length).trim().toLowerCase());
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    return {
      ok: false,
      response: jsonNoStore({ message: "Invalid worker signature." }, 403),
    };
  }

  return { ok: true, serviceKey };
}
