"use client";

import React, { useState } from "react";
import { useProjectWorkspace } from "@/components/portal/ProjectWorkspaceContext";
import { getSupabaseClient } from "@/lib/supabase";

/**
 * Shown only when the reconstruction engine paused because it could not verify
 * the building's scale. The client's confirmed outer dimensions authorise
 * geometry exactly as a founder confirmation would.
 */
export function DimensionConfirmation() {
  const { project, refresh } = useProjectWorkspace();
  const proposal = project.ops.scaleProposal ?? null;

  const [width, setWidth] = useState(
    proposal?.widthMeters ? String(proposal.widthMeters) : project.planWidthMeters || "",
  );
  const [length, setLength] = useState(
    proposal?.lengthMeters ? String(proposal.lengthMeters) : project.planLengthMeters || "",
  );
  const [floors, setFloors] = useState(
    String(project.ops.approvedNumFloors ?? project.floors ?? 1),
  );
  const [floorHeight, setFloorHeight] = useState(
    project.ops.approvedFloorToFloorMeters
      ? String(project.ops.approvedFloorToFloorMeters)
      : "",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const { data: session } = await getSupabaseClient().auth.getSession();
      const token = session.session?.access_token;
      if (!token) throw new Error("Your session has expired. Sign in again.");

      const response = await fetch(
        `/api/portal/projects/${encodeURIComponent(project.id)}/dimensions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            widthMeters: Number(width),
            lengthMeters: Number(length),
            floors: Number(floors),
            floorToFloorMeters: floorHeight.trim() ? Number(floorHeight) : undefined,
          }),
        },
      );
      const payload = (await response.json().catch(() => ({}))) as { message?: string };
      if (!response.ok) {
        throw new Error(payload.message || "The dimensions could not be saved.");
      }
      setDone(true);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The dimensions could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  if (done) {
    return (
      <section className="mb-6 rounded-[12px] border border-[#1f5e44]/20 bg-[#f2f7f3] px-5 py-4">
        <p className="font-body text-[12px] leading-6 text-[#1f5e44]">
          Thank you — your dimensions are confirmed and reconstruction is queued.
        </p>
      </section>
    );
  }

  return (
    <section className="mb-6 overflow-hidden rounded-[12px] border border-[#b08a4a]/30 bg-[#fbf7ef] shadow-sm">
      <div className="border-b border-[#b08a4a]/20 px-5 py-4">
        <h2 className="font-accent text-[22px] leading-none text-[#171713]">
          Confirm the building dimensions
        </h2>
        <p className="mt-2 max-w-[620px] font-body text-[12px] leading-6 text-[#5c5344]">
          Reconstruction is paused because the drawings do not state a scale we can
          verify. Enter the building&apos;s outer dimensions exactly as measured or
          specified. Nothing is built from an assumed scale.
        </p>
      </div>

      <form onSubmit={submit} className="grid gap-4 px-5 py-5 sm:grid-cols-4">
        <label className="block">
          <span className="font-body text-[9px] uppercase tracking-[0.14em] text-[#8a8374]">
            Outer width (m)
          </span>
          <input
            required
            inputMode="decimal"
            value={width}
            onChange={(event) => setWidth(event.target.value)}
            className="mt-1 w-full rounded-[8px] border border-black/[0.12] bg-white px-3 py-2 font-body text-[12px] text-[#3f3b33]"
          />
        </label>
        <label className="block">
          <span className="font-body text-[9px] uppercase tracking-[0.14em] text-[#8a8374]">
            Outer depth (m)
          </span>
          <input
            required
            inputMode="decimal"
            value={length}
            onChange={(event) => setLength(event.target.value)}
            className="mt-1 w-full rounded-[8px] border border-black/[0.12] bg-white px-3 py-2 font-body text-[12px] text-[#3f3b33]"
          />
        </label>
        <label className="block">
          <span className="font-body text-[9px] uppercase tracking-[0.14em] text-[#8a8374]">
            Storeys
          </span>
          <input
            inputMode="numeric"
            value={floors}
            onChange={(event) => setFloors(event.target.value)}
            className="mt-1 w-full rounded-[8px] border border-black/[0.12] bg-white px-3 py-2 font-body text-[12px] text-[#3f3b33]"
          />
        </label>
        <label className="block">
          <span className="font-body text-[9px] uppercase tracking-[0.14em] text-[#8a8374]">
            Storey height (m)
          </span>
          <input
            inputMode="decimal"
            value={floorHeight}
            onChange={(event) => setFloorHeight(event.target.value)}
            placeholder="2.8"
            className="mt-1 w-full rounded-[8px] border border-black/[0.12] bg-white px-3 py-2 font-body text-[12px] text-[#3f3b33]"
          />
        </label>

        {error && (
          <p className="sm:col-span-4 font-body text-[11.5px] text-[#a3422a]">{error}</p>
        )}

        <div className="sm:col-span-4 flex items-center gap-3">
          <button
            type="submit"
            disabled={saving}
            className="rounded-[8px] bg-[#1f5e44] px-4 py-2 font-body text-[9.5px] uppercase tracking-[0.12em] text-white disabled:opacity-50"
          >
            {saving ? "Saving…" : "Confirm dimensions"}
          </button>
          {proposal?.file && (
            <span className="font-body text-[10px] text-[#8a8374]">
              Source sheet: {proposal.file}
              {proposal.storey !== null && proposal.storey !== undefined
                ? ` · storey ${Number(proposal.storey) + 1}`
                : ""}
            </span>
          )}
        </div>
      </form>
    </section>
  );
}
