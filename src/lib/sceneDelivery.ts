import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Client-side delivery of published scene_versions (Phase 7).
 *
 * Only `status = 'ready'` versions are ever resolved. The `scenes` bucket is
 * private and has no owner storage policies, so URLs are signed server-side
 * after the caller's access to the project has been checked. Renderer-aware:
 * a threejs version yields a GLB for the Three.js viewer; a ue5 version yields
 * its launch or stream artifact. The web viewer never depends on UE5: when a
 * project has both, the threejs version is the default.
 */

export type SceneRenderer = "threejs" | "ue5";

export interface DeliveredScene {
  sceneVersionId: string;
  version: number;
  renderer: SceneRenderer;
  publishedAt: string | null;
  glbUrl: string | null;
  thumbnailUrl: string | null;
  collisionUrl: string | null;
  /**
   * UE5 delivery. `url` is the signed artifact (a packaged build archive, a
   * flythrough video, or the stream descriptor); `streamUrl` is the Pixel
   * Streaming player URL read from that descriptor (https only).
   */
  ue5: { delivery: "packaged" | "pixel_streaming" | "video" | null; url: string | null; streamUrl: string | null } | null;
  expiresIn: number;
}

export interface SceneDelivery {
  /** The scene the viewer should open (threejs when available). */
  primary: DeliveredScene | null;
  /** A premium UE5 version, if one is published alongside. */
  ue5: DeliveredScene | null;
}

interface SceneRow {
  id: string;
  version: number;
  renderer: SceneRenderer;
  status: string;
  glb_path: string | null;
  thumbnail_path: string | null;
  ue5_artifact_path: string | null;
  ue5_delivery: "packaged" | "pixel_streaming" | "video" | null;
  published_at: string | null;
  storage_bucket?: string | null;
}

const EXPIRES_IN = 3600;
/** Matches SCENES_BUCKET in buildQueue.ts; rows record their own bucket. */
const DEFAULT_BUCKET = "scenes";

function sibling(path: string | null, file: string): string | null {
  if (!path) return null;
  const cut = path.lastIndexOf("/");
  return cut < 0 ? null : `${path.slice(0, cut)}/${file}`;
}

async function sign(sb: SupabaseClient, bucket: string, paths: Array<string | null>): Promise<Array<string | null>> {
  return Promise.all(
    paths.map(async (path) => {
      if (!path) return null;
      const { data, error } = await sb.storage.from(bucket).createSignedUrl(path, EXPIRES_IN);
      return error || !data?.signedUrl ? null : data.signedUrl;
    }),
  );
}

async function deliver(sb: SupabaseClient, row: SceneRow): Promise<DeliveredScene | null> {
  const bucket = row.storage_bucket || DEFAULT_BUCKET;
  if (row.renderer === "threejs") {
    const [glbUrl, thumbnailUrl, collisionUrl] = await sign(sb, bucket, [
      row.glb_path,
      row.thumbnail_path ?? sibling(row.glb_path, "thumbnail.webp"),
      sibling(row.glb_path, "collision.json"),
    ]);
    if (!glbUrl) return null; // A ready row whose GLB cannot be signed is not deliverable.
    return {
      sceneVersionId: row.id,
      version: row.version,
      renderer: "threejs",
      publishedAt: row.published_at,
      glbUrl,
      thumbnailUrl,
      collisionUrl,
      ue5: null,
      expiresIn: EXPIRES_IN,
    };
  }
  const [artifactUrl, thumbnailUrl] = await sign(sb, bucket, [row.ue5_artifact_path, row.thumbnail_path]);
  if (!artifactUrl) return null;
  let streamUrl: string | null = null;
  if (row.ue5_delivery === "pixel_streaming" && row.ue5_artifact_path) {
    const { data: blob } = await sb.storage.from(bucket).download(row.ue5_artifact_path);
    try {
      const descriptor = blob ? (JSON.parse(await blob.text()) as { streamUrl?: unknown }) : null;
      const candidate = typeof descriptor?.streamUrl === "string" ? descriptor.streamUrl : "";
      streamUrl = /^https:\/\//.test(candidate) ? candidate : null;
    } catch {
      streamUrl = null;
    }
  }
  return {
    sceneVersionId: row.id,
    version: row.version,
    renderer: "ue5",
    publishedAt: row.published_at,
    glbUrl: null,
    thumbnailUrl,
    collisionUrl: null,
    ue5: { delivery: row.ue5_delivery, url: artifactUrl, streamUrl },
    expiresIn: EXPIRES_IN,
  };
}

/** The ready scene versions of one project, signed. Caller must have checked access. */
export async function resolveReadyScenes(sb: SupabaseClient, projectId: string): Promise<SceneDelivery> {
  // Rollback switch: SCENE_VERSION_DELIVERY=off makes every page use the
  // legacy worlds.glb_path again without touching any data.
  if ((process.env.SCENE_VERSION_DELIVERY ?? "").trim().toLowerCase() === "off") return { primary: null, ue5: null };
  const { data, error } = await sb
    .from("scene_versions")
    .select("id,version,renderer,status,glb_path,thumbnail_path,ue5_artifact_path,ue5_delivery,published_at,storage_bucket")
    .eq("project_id", projectId)
    .eq("status", "ready")
    .order("version", { ascending: false });
  // Before the scene_versions migration is applied the table does not exist:
  // behave as "no scene versions" so legacy worlds keep working.
  if (error || !data) return { primary: null, ue5: null };
  const rows = data as SceneRow[];
  const three = rows.find((r) => r.renderer === "threejs");
  const unreal = rows.find((r) => r.renderer === "ue5");
  const [threeScene, ue5Scene] = await Promise.all([
    three ? deliver(sb, three) : Promise.resolve(null),
    unreal ? deliver(sb, unreal) : Promise.resolve(null),
  ]);
  return { primary: threeScene ?? ue5Scene, ue5: ue5Scene };
}
