import { SUPABASE_URL } from "@/lib/supabaseConfig";
import { buildProductionPayload } from "@/lib/productionPayload";
import { jsonNoStore, serviceHeaders, verifyWorkerSignature } from "@/lib/serverAuth";
import { OPS_STATE_LABELS, extractOpsMetadata, isWorkerClaimable } from "@/lib/workflow";

type Row = Record<string, unknown>;

/**
 * Pull leg of the bridge. A studio machine on a laptop — behind NAT, offline at
 * the moment of submission, or simply not the one the portal was pointed at —
 * cannot be pushed to. It asks for this queue instead, signed with the same
 * shared secret, timestamp and single-use nonce as every other worker call.
 *
 * The queue carries two kinds of request, each labelled with its review state:
 *  - submissions still waiting for the founder (review.approved = false), so
 *    staff can read the client's drawings in the operations workspace; and
 *  - founder-approved jobs a worker may build (review.approved = true).
 * Only the second kind may ever be reconstructed. The engine enforces that from
 * `review.approved`, and the worker API enforces it again on claim.
 */
export async function GET(request: Request) {
  if (!process.env.PRODUCTION_BACKEND_SECRET?.trim()) {
    return jsonNoStore(
      {
        message:
          "Intake signing isn't configured on the portal. Set PRODUCTION_BACKEND_SECRET on this deployment to the value the engine uses.",
      },
      503,
    );
  }
  const auth = await verifyWorkerSignature(request, Buffer.alloc(0));
  if (!auth.ok) return auth.response;

  const headers = serviceHeaders(auth.serviceKey);
  const response = await fetch(
    `${SUPABASE_URL}/rest/v1/projects?status=in.(SUBMITTED,REVIEWING,ASSETS_RECEIVED,PROCESSING)&order=updated_at.asc&select=*`,
    { headers },
  );
  if (!response.ok) {
    return jsonNoStore({ message: "The queue could not be read.", detail: await response.text() }, 502);
  }
  const projects = (await response.json()) as Row[];

  const nowMs = Date.now();
  const requests: Array<Record<string, unknown>> = [];
  const skipped: Array<{ projectId: string; message: string }> = [];
  for (const project of projects) {
    const ops = extractOpsMetadata(project.visualization_scope, project.status);
    const approved = isWorkerClaimable(project.status, project.visualization_scope, nowMs);
    const pendingReview = project.status === "SUBMITTED" && ops.workflowState === "PENDING_REVIEW";
    if (!approved && !pendingReview) continue;

    const built = await buildProductionPayload(project, headers, { allowUnmeasuredScale: true });
    if (!built.ok) {
      skipped.push({ projectId: String(project.id), message: built.message });
      continue;
    }
    requests.push({
      ...built.payload,
      review: {
        workflowState: ops.workflowState,
        label: OPS_STATE_LABELS[ops.workflowState],
        approved,
        reviewedAt: ops.reviewedAt ?? null,
        reviewedByEmail: approved ? ops.reviewedByEmail ?? null : null,
        approvedWidthMeters: approved ? ops.approvedWidthMeters ?? null : null,
        approvedLengthMeters: approved ? ops.approvedLengthMeters ?? null : null,
        approvedNumFloors: approved ? ops.approvedNumFloors ?? null : null,
      },
    });
  }

  return jsonNoStore({ ok: true, count: requests.length, requests, skipped });
}
