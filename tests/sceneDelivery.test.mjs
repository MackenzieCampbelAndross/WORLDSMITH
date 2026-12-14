import test from "node:test";
import assert from "node:assert/strict";

import { resolveReadyScenes } from "../src/lib/sceneDelivery.ts";

/** A minimal stand-in for the Supabase client: one table, one bucket. */
function fakeSupabase(rows, { missing = [], descriptor = null, tableError = null } = {}) {
  const filters = [];
  const signed = [];
  return {
    signed,
    filters,
    from() {
      const q = {
        select: () => q,
        eq: (col, val) => (filters.push([col, val]), q),
        order: async () =>
          tableError
            ? { data: null, error: tableError }
            : { data: rows.filter((r) => filters.every(([c, v]) => r[c] === v)), error: null },
      };
      return q;
    },
    storage: {
      from: (bucket) => ({
        createSignedUrl: async (path) => {
          signed.push(`${bucket}/${path}`);
          return missing.includes(path)
            ? { data: null, error: { message: "Object not found" } }
            : { data: { signedUrl: `https://signed/${bucket}/${path}` }, error: null };
        },
        download: async () => ({ data: descriptor ? new Blob([JSON.stringify(descriptor)]) : null, error: null }),
      }),
    },
  };
}

const P = "10000000-0000-4000-8000-000000000001";
const row = (over) => ({
  id: "v", version: 1, renderer: "threejs", status: "ready", project_id: P,
  glb_path: `org/${P}/v/scene.glb`, thumbnail_path: null, ue5_artifact_path: null,
  ue5_delivery: null, published_at: null, storage_bucket: "scenes", ...over,
});

test("only ready versions are resolved, signed from the scenes bucket", async () => {
  const sb = fakeSupabase([row({ id: "a", version: 2 }), row({ id: "b", version: 3, status: "candidate" })]);
  const { primary, ue5 } = await resolveReadyScenes(sb, P);
  assert.deepEqual(sb.filters, [["project_id", P], ["status", "ready"]]);
  assert.equal(primary.sceneVersionId, "a");
  assert.equal(primary.glbUrl, `https://signed/scenes/org/${P}/v/scene.glb`);
  assert.equal(primary.collisionUrl, `https://signed/scenes/org/${P}/v/collision.json`);
  assert.equal(primary.thumbnailUrl, `https://signed/scenes/org/${P}/v/thumbnail.webp`);
  assert.equal(ue5, null);
});

test("threejs is the default; a ue5 version is offered alongside", async () => {
  const sb = fakeSupabase([
    row({ id: "u", version: 4, renderer: "ue5", glb_path: null, ue5_artifact_path: `org/${P}/u/ue5_build.zip`, ue5_delivery: "packaged" }),
    row({ id: "t", version: 3 }),
  ]);
  const { primary, ue5 } = await resolveReadyScenes(sb, P);
  assert.equal(primary.renderer, "threejs");
  assert.equal(ue5.renderer, "ue5");
  assert.equal(ue5.ue5.delivery, "packaged");
  assert.equal(ue5.glbUrl, null);
});

test("a ue5-only project resolves its stream URL, https only", async () => {
  const ue5Row = row({ id: "u", renderer: "ue5", glb_path: null, ue5_artifact_path: `org/${P}/u/ue5_stream.json`, ue5_delivery: "pixel_streaming" });
  const ok = await resolveReadyScenes(fakeSupabase([ue5Row], { descriptor: { streamUrl: "https://stream.example/player" } }), P);
  assert.equal(ok.primary.renderer, "ue5");
  assert.equal(ok.primary.ue5.streamUrl, "https://stream.example/player");
  const bad = await resolveReadyScenes(fakeSupabase([ue5Row], { descriptor: { streamUrl: "javascript:alert(1)" } }), P);
  assert.equal(bad.primary.ue5.streamUrl, null);
});

test("a missing GLB is not deliverable, and a missing table means legacy delivery", async () => {
  const gone = await resolveReadyScenes(fakeSupabase([row({})], { missing: [`org/${P}/v/scene.glb`] }), P);
  assert.equal(gone.primary, null);
  const legacy = await resolveReadyScenes(fakeSupabase([], { tableError: { message: "relation does not exist" } }), P);
  assert.deepEqual(legacy, { primary: null, ue5: null });
});

test("SCENE_VERSION_DELIVERY=off falls back to legacy delivery", async () => {
  process.env.SCENE_VERSION_DELIVERY = "off";
  try {
    assert.deepEqual(await resolveReadyScenes(fakeSupabase([row({})]), P), { primary: null, ue5: null });
  } finally {
    delete process.env.SCENE_VERSION_DELIVERY;
  }
});
