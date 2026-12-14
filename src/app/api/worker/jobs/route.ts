import { buildQueueMode } from "@/lib/buildQueue";
import { buildProductionPayload } from "@/lib/productionPayload";
import { jsonNoStore, verifyWorkerSignature } from "@/lib/serverAuth";
import { createServiceSupabase } from "@/lib/supabaseRest";
import { extractOpsMetadata, isWorkerClaimable } from "@/lib/workflow";

type Row = Record<string, unknown>;

export async function GET(request: Request) {
  const auth = await verifyWorkerSignature(request, Buffer.alloc(0));
  if (!auth.ok) return auth.response;

  // One trigger path only: with BUILD_QUEUE=jobs the desktop app owns builds
  // and worker.py must see an empty queue (DECISIONS.md D-003).
  if (buildQueueMode() === "jobs") {
    return jsonNoStore({
      ok: true,
      count: 0,
      jobs: [],
      skipped: [],
      queue: "jobs",
      message: "Builds are claimed by the desktop admin app (BUILD_QUEUE=jobs).",
      serverTime: new Date().toISOString(),
    });
  }

  const sb = createServiceSupabase(auth.serviceKey);
  const { data: projects, error } = await sb
    .from("projects")
    .select("*")
    .in("status", ["REVIEWING", "ASSETS_RECEIVED", "PROCESSING"])
    .order("updated_at", { ascending: true })
    .limit(50);

  if (error) {
    return jsonNoStore({ message: "Could not read worker queue.", detail: error.message }, 502);
  }

  const nowMs = Date.now();
  const headers = {
    apikey: auth.serviceKey,
    Authorization: `Bearer ${auth.serviceKey}`,
  };

  const jobs: Array<Record<string, unknown>> = [];
  const skipped: Array<{ projectId: string; message: string }> = [];

  for (const project of projects ?? []) {
    if (!isWorkerClaimable(project.status, project.visualization_scope, nowMs)) {
      continue;
    }

    const ops = extractOpsMetadata(project.visualization_scope, project.status);
    const effectiveProject: Row = {
      ...(project as Row),
      plan_width_meters: ops.approvedWidthMeters ?? project.plan_width_meters,
      plan_length_meters: ops.approvedLengthMeters ?? project.plan_length_meters,
      furnishing_style: ops.approvedFurnishingStyle ?? project.furnishing_style,
      floors: ops.approvedNumFloors ?? project.floors,
    };

    const built = await buildProductionPayload(effectiveProject, headers, {
      allowUnmeasuredScale: true,
    });
    if (!built.ok) {
      skipped.push({ projectId: String(project.id), message: built.message });
      continue;
    }

    jobs.push({
      ...built.payload,
      ops: {
        workflowState: ops.workflowState,
        attemptCount: ops.attemptCount ?? 0,
        reviewedByEmail: ops.reviewedByEmail ?? null,
        reviewedAt: ops.reviewedAt ?? null,
        decisionNotes: ops.decisionNotes ?? null,
        approvedWidthMeters: ops.approvedWidthMeters ?? project.plan_width_meters ?? null,
        approvedLengthMeters: ops.approvedLengthMeters ?? project.plan_length_meters ?? null,
        approvedFurnishingStyle:
          ops.approvedFurnishingStyle ?? project.furnishing_style ?? "modern",
        approvedNumFloors: ops.approvedNumFloors ?? Math.max(1, Number(project.floors ?? 1) || 1),
        approvedFloorToFloorMeters: ops.approvedFloorToFloorMeters ?? null,
        approvedFinishPreset: ops.approvedFinishPreset ?? null,
        furnishingVariant: ops.furnishingVariant ?? 0,
      },
    });
  }

  return jsonNoStore({
    ok: true,
    count: jobs.length,
    jobs,
    skipped,
    serverTime: new Date(nowMs).toISOString(),
  });
}
