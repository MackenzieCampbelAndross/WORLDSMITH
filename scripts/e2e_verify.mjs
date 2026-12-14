#!/usr/bin/env node
/**
 * Full end-to-end integration test against live Next.js + Supabase + PropertyAI worker.
 * Exercises: Client multi-PDF upload -> /ops queue -> Manual founder approval ->
 * Local Python worker -> Direct Supabase upload -> Founder QA -> Publication ->
 * Client GLB access & RBAC isolation checks, then cleans up temporary test records.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";

function loadEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^"|"$/g, "");
    }
  }
}

loadEnv(path.resolve(process.cwd(), ".env.local"));

const PORTAL_URL = process.env.E2E_PORTAL_URL || "http://127.0.0.1:3009";
// The studio engine whose CRESTION_PORTAL_URL points at PORTAL_URL. Set to an
// empty string to skip the intake-pull checks.
const ENGINE_URL = process.env.E2E_ENGINE_URL ?? "http://127.0.0.1:8002";

async function enginePull() {
  const res = await apiFetch(`${ENGINE_URL}/intake/requests/pull`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  assert.equal(res.status, 200, `Engine pull failed: ${await res.text()}`);
  return res.json();
}

async function engineRequestsFor(projectId) {
  const res = await apiFetch(`${ENGINE_URL}/intake/requests?project_id=${encodeURIComponent(projectId)}`);
  assert.equal(res.status, 200);
  return (await res.json()).requests;
}
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const BACKEND_SECRET = process.env.PRODUCTION_BACKEND_SECRET;

assert.ok(SUPABASE_URL && ANON_KEY && SERVICE_KEY && BACKEND_SECRET, "Missing required env vars");

const sbAdmin = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function createTempUser(email, password, role = "client") {
  const { data, error } = await sbAdmin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { first_name: "E2E", last_name: role, company_name: "Creston E2E" },
    app_metadata: role === "client" ? {} : { role },
  });
  if (error || !data.user) throw new Error(`Create user ${email} failed: ${error?.message}`);

  const client = createClient(SUPABASE_URL, ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: signInData, error: signErr } = await client.auth.signInWithPassword({
    email,
    password,
  });
  if (signErr || !signInData.session) {
    throw new Error(`Sign-in ${email} failed: ${signErr?.message}`);
  }
  return {
    user: data.user,
    token: signInData.session.access_token,
    client,
  };
}

function workerGetHeaders(pathname, nonce = globalThis.crypto.randomUUID().replace(/-/g, "")) {
  const ts = String(Date.now());
  // The gateway rejects a replayed nonce, so every call needs a fresh one.
  const canonical = `GET\n${pathname}\n${ts}\n${nonce}`;
  const sig = createHmac("sha256", BACKEND_SECRET).update(canonical).digest("hex");
  return {
    "X-Crestion-Timestamp": ts,
    "X-Crestion-Nonce": nonce,
    "X-Crestion-Signature": `sha256=${sig}`,
    Connection: "close",
  };
}

async function apiFetch(url, init = {}) {
  if (url.startsWith("http://")) {
    return new Promise((resolve, reject) => {
      const parsed = new URL(url);
      const bodyStr = init.body ? String(init.body) : null;
      const headers = { ...(init.headers || {}) };
      if (bodyStr && !headers["Content-Length"]) {
        headers["Content-Length"] = Buffer.byteLength(bodyStr);
      }
      const req = http.request(
        {
          hostname: parsed.hostname,
          port: parsed.port || 80,
          path: parsed.pathname + parsed.search,
          method: init.method || "GET",
          headers,
          agent: false,
        },
        (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            resolve({
              status: res.statusCode || 0,
              ok: (res.statusCode || 0) >= 200 && (res.statusCode || 0) < 300,
              json: async () => JSON.parse(text),
              text: async () => text,
              clone() {
                return this;
              },
            });
          });
        },
      );
      req.on("error", reject);
      if (bodyStr) req.write(bodyStr);
      req.end();
    });
  }
  return fetch(url, init);
}

async function main() {
  const runTag = `${Date.now()}`;
  const tempClientEmail = `e2e.client.${runTag}@crestionlabs.com`;
  const tempFounderEmail = `e2e.founder.${runTag}@crestionlabs.com`;
  const tempPass = `CrestionE2E#${runTag}!`;

  let clientCtx = null;
  let founderCtx = null;
  let projectId = null;

  try {
    console.log("[e2e] 1. Creating isolated E2E client & founder test accounts...");
    clientCtx = await createTempUser(tempClientEmail, tempPass, "client");
    founderCtx = await createTempUser(tempFounderEmail, tempPass, "founder");

    // RBAC checks
    console.log("[e2e] 2. Verifying RBAC & worker HMAC guards...");
    const unauthOps = await fetch(`${PORTAL_URL}/api/ops/projects`);
    assert.equal(unauthOps.status, 401, "Unauthenticated /api/ops/projects must return 401");

    const clientOps = await fetch(`${PORTAL_URL}/api/ops/projects`, {
      headers: { Authorization: `Bearer ${clientCtx.token}` },
    });
    assert.equal(clientOps.status, 403, "Client token on /api/ops/projects must return 403");

    const badWorker = await fetch(`${PORTAL_URL}/api/worker/jobs`, {
      headers: {
        "X-Crestion-Timestamp": String(Date.now()),
        "X-Crestion-Signature": `sha256=${"0".repeat(64)}`,
      },
    });
    assert.equal(badWorker.status, 403, "Bad worker HMAC must return 403");

    // Client creates project and uploads multi-PDF bundle
    console.log("[e2e] 3. Client creating draft & uploading multi-PDF package...");
    const { data: projRow, error: projErr } = await clientCtx.client
      .from("projects")
      .insert({
        owner_id: clientCtx.user.id,
        name: `E2E Villa ${runTag}`,
        type: "Residential",
        plan_width_meters: 12.0,
        plan_length_meters: 9.0,
        furnishing_style: "modern",
        status: "DRAFT",
      })
      .select("id")
      .single();
    if (projErr || !projRow) throw new Error(`Client project insert failed: ${projErr?.message}`);
    projectId = projRow.id;
    console.log(`[e2e]    Created projectId=${projectId}`);

    const pdfPaths = [
      path.resolve("propertyai/test_assets/creston_architectural_test_pack/sheets/01_ground_floor_plan.pdf"),
      path.resolve("propertyai/test_assets/creston_architectural_test_pack/sheets/03_front_elevation.pdf"),
    ];
    for (const [idx, localPath] of pdfPaths.entries()) {
      const bytes = fs.readFileSync(localPath);
      const name = path.basename(localPath);
      const cat = idx === 0 ? "floor_plans" : "elevations";
      const storagePath = `${projectId}/${cat}/${Date.now()}-${name}`;
      const { error: upErr } = await clientCtx.client.storage
        .from("project-files")
        .upload(storagePath, bytes, { contentType: "application/pdf", upsert: false });
      if (upErr) throw new Error(`Storage upload ${name} failed: ${upErr.message}`);

      const { error: pfErr } = await clientCtx.client.from("project_files").insert({
        project_id: projectId,
        name,
        storage_path: storagePath,
        size_bytes: bytes.byteLength,
        kind: "plan",
        category: cat,
        uploaded_by: clientCtx.user.id,
        mime_type: "application/pdf",
      });
      if (pfErr) throw new Error(`project_files insert failed: ${pfErr.message}`);
    }

    // Client submits project
    console.log("[e2e] 4. Client submitting project (verifying zero auto-processing)...");
    const submitRes = await fetch(`${PORTAL_URL}/api/production/request`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${clientCtx.token}`,
      },
      body: JSON.stringify({ projectId }),
    });
    assert.equal(submitRes.status, 200, `Submit failed: ${await submitRes.clone().text()}`);
    const submitJson = await submitRes.json();
    assert.equal(submitJson.status, "SUBMITTED");

    // Verify submitted project does NOT appear in worker queue prior to manual founder approval
    const preQueueRes = await fetch(`${PORTAL_URL}/api/worker/jobs`, {
      headers: workerGetHeaders("/api/worker/jobs"),
    });
    assert.equal(preQueueRes.status, 200);
    const preQueue = await preQueueRes.json();
    assert.ok(
      !(preQueue.jobs || []).some((j) => j.projectId === projectId),
      "Submitted project MUST NOT enter worker queue before manual founder approval!",
    );

    if (ENGINE_URL) {
      console.log("[e2e] 4b. Studio pulls the queue: pending submission arrives, locked, once...");
      await enginePull();
      let pulled = await engineRequestsFor(projectId);
      assert.equal(pulled.length, 1, "Pulled submission must appear exactly once in the studio");
      assert.equal(pulled[0].review.approved, false, "A pending submission must not arrive approved");
      assert.equal(pulled[0].status, "new");
      assert.equal(pulled[0].plan_count, 2, "Both PDFs must be listed");
      assert.ok(pulled[0].plans_ready, "PDFs must be stored on the studio machine");
      const detail = await (await apiFetch(`${ENGINE_URL}/intake/requests/${pulled[0].request_id}`)).json();
      for (const file of detail.files) {
        const download = await apiFetch(`${ENGINE_URL}${file.url}`);
        assert.equal(download.status, 200, `Stored file ${file.name} must download`);
        assert.ok((await download.text()).startsWith("%PDF"), `${file.name} must be a PDF`);
      }
      const locked = await apiFetch(`${ENGINE_URL}/intake/requests/${pulled[0].request_id}/build`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      assert.equal(locked.status, 403, "Building an unapproved submission must be refused");
      await enginePull();
      pulled = await engineRequestsFor(projectId);
      assert.equal(pulled.length, 1, "A second pull must not duplicate the submission");
    }

    // Founder inspects project in /ops and approves it
    console.log("[e2e] 5. Founder inspecting in /ops and manually approving...");
    const opsQueueRes = await fetch(`${PORTAL_URL}/api/ops/projects`, {
      headers: { Authorization: `Bearer ${founderCtx.token}` },
    });
    assert.equal(opsQueueRes.status, 200);
    const opsQueue = await opsQueueRes.json();
    assert.ok((opsQueue.projects || []).some((p) => p.id === projectId));

    const opsDetailRes = await fetch(`${PORTAL_URL}/api/ops/projects/${projectId}`, {
      headers: { Authorization: `Bearer ${founderCtx.token}` },
    });
    assert.equal(opsDetailRes.status, 200);
    const opsDetail = await opsDetailRes.json();
    assert.equal(opsDetail.sourceDocuments.length, 2, "Expected 2 uploaded PDFs in /ops");

    const approveRes = await fetch(`${PORTAL_URL}/api/ops/projects/${projectId}/decision`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${founderCtx.token}`,
      },
      body: JSON.stringify({
        action: "approve",
        planWidthMeters: 12.0,
        planLengthMeters: 9.0,
        furnishingStyle: "modern",
        floors: 1,
        notes: "E2E approved",
      }),
    });
    assert.equal(approveRes.status, 200, `Approve failed: ${await approveRes.clone().text()}`);

    if (ENGINE_URL) {
      await enginePull();
      const refreshed = await engineRequestsFor(projectId);
      assert.equal(refreshed.length, 1);
      assert.equal(refreshed[0].review.approved, true, "Approval must reach the studio on the next pull");
    }

    // Execute real local PropertyAI worker against PORTAL_URL
    console.log("[e2e] 6. Running real PropertyAI worker (--once)...");
    const pyExe = path.resolve("propertyai/floor_plan_reconstruction/gpu_venv/Scripts/python.exe");
    const workerPy = path.resolve("propertyai/floor_plan_reconstruction/worker.py");
    const workerOut = execFileSync(pyExe, [workerPy, "--once", "--portal-url", PORTAL_URL], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    console.log(workerOut.trim().split("\n").map((l) => `    ${l}`).join("\n"));

    // Verify staged state is INTERNAL_REVIEW and NOT yet client-visible
    console.log("[e2e] 7. Verifying INTERNAL_REVIEW blocks client access before QA publish...");
    const prePublishSync = await apiFetch(`${PORTAL_URL}/api/production/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${clientCtx.token}`,
      },
      body: JSON.stringify({ projectId }),
    });
    assert.equal(prePublishSync.status, 200);
    const preSyncJson = await prePublishSync.json();
    assert.equal(preSyncJson.status, "INTERNAL_REVIEW");
    assert.equal(preSyncJson.delivered, false, "World must NOT be delivered before founder QA publish");

    // Founder QA inspection + publish
    console.log("[e2e] 8. Founder QA inspection & publication...");
    const qaDetailRes = await apiFetch(`${PORTAL_URL}/api/ops/projects/${projectId}`, {
      headers: { Authorization: `Bearer ${founderCtx.token}` },
    });
    assert.equal(qaDetailRes.status, 200);
    const qaDetail = await qaDetailRes.json();
    assert.ok(qaDetail.previewAssets?.glbUrl, "Founder QA must have signed preview GLB URL");
    assert.equal(qaDetail.project.ops.validationReport?.geometry_valid, true);

    const publishRes = await apiFetch(`${PORTAL_URL}/api/ops/projects/${projectId}/publish`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${founderCtx.token}`,
      },
      body: JSON.stringify({ action: "publish", notes: "QA passed in E2E verification" }),
    });
    assert.equal(publishRes.status, 200, `Publish failed: ${await publishRes.clone().text()}`);
    const publishJson = await publishRes.json();
    assert.equal(publishJson.status, "COMPLETED");

    // Client verifies completed project + GLB download
    console.log("[e2e] 9. Verifying client accesses published world & valid GLB binary...");
    const postSync = await apiFetch(`${PORTAL_URL}/api/production/sync`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${clientCtx.token}`,
      },
      body: JSON.stringify({ projectId }),
    });
    const postSyncJson = await postSync.json();
    assert.equal(postSyncJson.status, "COMPLETED");
    assert.equal(postSyncJson.delivered, true);

    const slug = publishJson.world.share_slug;
    const shareRes = await apiFetch(`${PORTAL_URL}/api/w/${slug}`);
    assert.equal(shareRes.status, 200);
    const shareJson = await shareRes.json();
    assert.ok(shareJson.glbUrl, "Client share API must resolve glbUrl");

    const glbFetch = await apiFetch(shareJson.glbUrl);
    assert.equal(glbFetch.status, 200);
    const glbBuf = Buffer.from(await glbFetch.arrayBuffer());
    assert.equal(glbBuf.subarray(0, 4).toString("ascii"), "glTF", "Downloaded asset must have glTF magic header");
    console.log(`[e2e]    SUCCESS! Downloaded valid GLB (${glbBuf.byteLength} bytes) for project ${projectId}.`);

    // Interior configuration: real geometry, real collision rules, real persistence.
    console.log("[e2e] 10. Configuring the delivered interior (room finishes & furniture)...");
    const interiorGet = await apiFetch(`${PORTAL_URL}/api/portal/projects/${projectId}/interior`, {
      headers: { Authorization: `Bearer ${clientCtx.token}` },
    });
    assert.equal(interiorGet.status, 200, "Interior GET must succeed for the owner");
    const interior = await interiorGet.json();
    assert.ok(interior.rooms.length > 0, "Published world must expose room geometry");
    const room = interior.rooms[0];
    const centre = room.polygon.reduce(
      (acc, point) => [acc[0] + point[0] / room.polygon.length, acc[1] + point[1] / room.polygon.length],
      [0, 0],
    );
    const asset = interior.catalogue.assets.find((entry) => entry.assetId === "sofa") ||
      interior.catalogue.assets[0];
    assert.ok(asset, "Catalogue must contain products");

    const placeRes = await apiFetch(`${PORTAL_URL}/api/portal/projects/${projectId}/interior`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientCtx.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action: "placement.add",
        floor: room.floor,
        roomId: room.id,
        assetId: asset.assetId,
        x: centre[0],
        z: centre[1],
        rotationDeg: 0,
      }),
    });
    assert.equal(placeRes.status, 200, `Placement rejected: ${await placeRes.clone().text()}`);
    const placed = await placeRes.json();

    const overlapRes = await apiFetch(`${PORTAL_URL}/api/portal/projects/${projectId}/interior`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientCtx.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action: "placement.add",
        floor: room.floor,
        roomId: room.id,
        assetId: asset.assetId,
        x: centre[0],
        z: centre[1],
        rotationDeg: 0,
      }),
    });
    assert.equal(overlapRes.status, 422, "A second item on the same spot must be refused");

    const finishRes = await apiFetch(`${PORTAL_URL}/api/portal/projects/${projectId}/interior`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clientCtx.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action: "room.finish",
        floor: room.floor,
        roomId: room.id,
        roomName: room.name,
        wallFinishId: "signature-oak",
        floorFinishId: "cool-stone",
      }),
    });
    assert.equal(finishRes.status, 200, `Room finish rejected: ${await finishRes.clone().text()}`);

    const reloadRes = await apiFetch(`${PORTAL_URL}/api/portal/projects/${projectId}/interior`, {
      headers: { Authorization: `Bearer ${clientCtx.token}` },
    });
    const reloaded = await reloadRes.json();
    assert.equal(reloaded.placements.length, 1, "Placement must survive a reload");
    assert.equal(reloaded.placements[0].sku, asset.sku, "Placement must keep its catalogue SKU");
    assert.equal(reloaded.configs[0].wall_finish_id, "signature-oak");
    console.log(`[e2e]    Placed ${placed.placement.label} in ${room.name} and saved finishes.`);

    // Commercial governance: unapproved rates must never become payable.
    console.log("[e2e] 11. Verifying billing cannot charge from unapproved prices...");
    const quoteRes = await apiFetch(`${PORTAL_URL}/api/ops/projects/${projectId}/quote`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${founderCtx.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ addOns: [] }),
    });
    assert.equal(quoteRes.status, 200, `Quote failed: ${await quoteRes.clone().text()}`);
    const quoteJson = await quoteRes.json();
    assert.equal(quoteJson.quote.status, "draft", "Unapproved rates must stay draft");
    assert.equal(quoteJson.quote.basis.payable, false);

    const checkoutRes = await apiFetch(`${PORTAL_URL}/api/portal/projects/${projectId}/checkout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${clientCtx.token}` },
    });
    assert.equal(checkoutRes.status, 409, "Checkout must refuse a non-payable quotation");

    // Replay protection: the same signed request must only work once.
    console.log("[e2e] 12. Verifying worker request replay protection...");
    const replayNonce = globalThis.crypto.randomUUID().replace(/-/g, "");
    const firstHeaders = workerGetHeaders("/api/worker/jobs", replayNonce);
    const firstCall = await apiFetch(`${PORTAL_URL}/api/worker/jobs`, { headers: firstHeaders });
    assert.ok([200, 204].includes(firstCall.status), `First signed call failed: ${firstCall.status}`);
    const secondCall = await apiFetch(`${PORTAL_URL}/api/worker/jobs`, { headers: firstHeaders });
    assert.equal(secondCall.status, 409, "A replayed worker request must be rejected");
  } finally {
    console.log("[e2e] 10. Cleaning up temporary E2E records and storage objects...");
    if (projectId && ENGINE_URL) {
      const leftovers = await engineRequestsFor(projectId).catch(() => []);
      for (const entry of leftovers) {
        await apiFetch(`${ENGINE_URL}/intake/requests/${entry.request_id}/ignore`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        }).catch(() => {});
      }
    }
    if (projectId) {
      const { data: files } = await sbAdmin
        .from("project_files")
        .select("storage_path")
        .eq("project_id", projectId);
      const storagePaths = (files || []).map((f) => f.storage_path).filter(Boolean);
      const { data: worldRow } = await sbAdmin
        .from("worlds")
        .select("glb_path")
        .eq("project_id", projectId)
        .maybeSingle();
      if (worldRow?.glb_path) {
        const prefixDir = path.posix.dirname(worldRow.glb_path);
        const { data: listed } = await sbAdmin.storage.from("project-files").list(prefixDir);
        for (const entry of listed || []) {
          storagePaths.push(`${prefixDir}/${entry.name}`);
        }
      }
      if (storagePaths.length > 0) {
        await sbAdmin.storage.from("project-files").remove([...new Set(storagePaths)]).catch(() => {});
      }
      await sbAdmin.from("furniture_placements").delete().eq("project_id", projectId);
      await sbAdmin.from("room_configs").delete().eq("project_id", projectId);
      await sbAdmin.from("invoices").delete().eq("project_id", projectId);
      await sbAdmin.from("quotes").delete().eq("project_id", projectId);
      await sbAdmin.from("activity").delete().eq("project_id", projectId);
      await sbAdmin.from("processing_jobs").delete().eq("project_id", projectId);
      await sbAdmin.from("worlds").delete().eq("project_id", projectId);
      await sbAdmin.from("project_files").delete().eq("project_id", projectId);
      await sbAdmin.from("projects").delete().eq("id", projectId);
    }
    if (clientCtx?.user?.id) {
      await sbAdmin.from("companies").delete().eq("owner_id", clientCtx.user.id);
      await sbAdmin.from("profiles").delete().eq("id", clientCtx.user.id);
      await sbAdmin.auth.admin.deleteUser(clientCtx.user.id).catch(() => {});
    }
    if (founderCtx?.user?.id) {
      await sbAdmin.from("companies").delete().eq("owner_id", founderCtx.user.id);
      await sbAdmin.from("profiles").delete().eq("id", founderCtx.user.id);
      await sbAdmin.auth.admin.deleteUser(founderCtx.user.id).catch(() => {});
    }
  }
}

main().catch((err) => {
  console.error("[e2e] FAILED:", err);
  process.exit(1);
});
