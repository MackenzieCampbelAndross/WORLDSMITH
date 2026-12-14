"use client";

import { useEffect, useState } from "react";
import { getSupabaseClient } from "@/lib/supabase";
import type { DeliveredScene } from "@/lib/sceneDelivery";

export interface PublishedSceneState {
  /** true until the first answer (or failure) arrives. */
  loading: boolean;
  /** The scene the viewer should open: threejs when published, else ue5. */
  scene: DeliveredScene | null;
  /** A premium UE5 version, when one is published alongside. */
  ue5: DeliveredScene | null;
}

/**
 * The latest ready scene_version for a project, with signed URLs from the
 * server. Returns scene = null when the project has none, so callers fall
 * back to the legacy worlds.glb_path. Failures are treated the same way:
 * the legacy delivery path keeps working if this route is unavailable.
 */
export function usePublishedScene(projectId: string | null | undefined, enabled = true): PublishedSceneState {
  const key = projectId && enabled ? projectId : null;
  // Answers are stored with the project they belong to, so a change of project
  // reads as loading until its own answer arrives (no setState in the effect body).
  const [answer, setAnswer] = useState<{ key: string; scene: DeliveredScene | null; ue5: DeliveredScene | null } | null>(null);

  useEffect(() => {
    if (!key) return;
    let active = true;
    const settle = (scene: DeliveredScene | null, ue5: DeliveredScene | null) => {
      if (active) setAnswer({ key, scene, ue5 });
    };
    void (async () => {
      try {
        const { data } = await getSupabaseClient().auth.getSession();
        const token = data.session?.access_token;
        if (!token) return settle(null, null);
        const response = await fetch(`/api/portal/projects/${encodeURIComponent(key)}/scene`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        const body = (await response.json().catch(() => ({}))) as { scene?: DeliveredScene | null; ue5?: DeliveredScene | null };
        settle(response.ok ? body.scene ?? null : null, response.ok ? body.ue5 ?? null : null);
      } catch {
        settle(null, null);
      }
    })();
    return () => {
      active = false;
    };
  }, [key]);

  if (!key) return { loading: false, scene: null, ue5: null };
  if (answer?.key !== key) return { loading: true, scene: null, ue5: null };
  return { loading: false, scene: answer.scene, ue5: answer.ue5 };
}
