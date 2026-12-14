"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "@/components/auth-provider";
import { formatBytes } from "@/lib/format";
import { inspectPlanFile, PLAN_EXTENSIONS, planFormatError } from "@/lib/planCheck";
import { submitProductionRequest } from "@/lib/production";
import {
  createDraftProject,
  deleteProjectFile,
  fetchProject,
  fetchProjectFiles,
  FURNISHING_STYLES,
  FURNISHING_STYLE_LABELS,
  PROJECT_TYPES,
  updateDraftProject,
  uploadProjectFile,
  type FurnishingStyle,
  type Project,
  type ProjectFile,
} from "@/lib/portal";

const ACCEPTED = PLAN_EXTENSIONS.join(",");

const isOptionalSpan = (raw: string): boolean => {
  if (!raw.trim()) return true;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 2 && value <= 100;
};

interface QueuedDoc {
  localId: string;
  file: File;
  errors: string[];
  checking: boolean;
}

export default function NewProjectPage() {
  const router = useRouter();
  const { user, profile } = useAuth();
  const [name, setName] = useState("");
  const [width, setWidth] = useState("");
  const [length, setLength] = useState("");
  const [remarks, setRemarks] = useState("");
  const [queuedDocs, setQueuedDocs] = useState<QueuedDoc[]>([]);
  const [existingFiles, setExistingFiles] = useState<ProjectFile[]>([]);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draftProject, setDraftProject] = useState<Project | null>(null);
  const [busy, setBusy] = useState<"saving" | "submitting" | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!user) return;
    const id = new URLSearchParams(window.location.search).get("draft");
    if (!id) return;

    let active = true;
    void (async () => {
      try {
        const existing = await fetchProject(id);
        if (!active) return;
        if (!existing) {
          setError("We couldn't open that draft. It may have been removed.");
          return;
        }
        if (existing.status !== "DRAFT") {
          router.replace(`/projects/${existing.id}`);
          return;
        }
        const files = await fetchProjectFiles(existing.id);
        if (!active) return;
        setDraftId(existing.id);
        setDraftProject(existing);
        setName(existing.name);
        if (existing.location) setRemarks(existing.location);
        if (existing.planWidthMeters) setWidth(String(existing.planWidthMeters));
        if (existing.planLengthMeters) setLength(String(existing.planLengthMeters));
        setExistingFiles(files);
      } catch {
        if (active) setError("We couldn't open that draft. Please try again.");
      }
    })();

    return () => {
      active = false;
    };
  }, [user, router]);

  const addFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setError(null);
    const additions: QueuedDoc[] = [];
    for (const next of Array.from(files)) {
      const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const formatErr = planFormatError(next);
      additions.push({
        localId,
        file: next,
        errors: formatErr ? [formatErr] : [],
        checking: !formatErr,
      });
    }
    setQueuedDocs((prev) => [...prev, ...additions]);

    for (const item of additions) {
      if (item.errors.length > 0) continue;
      void inspectPlanFile(item.file)
        .then((result) => {
          setQueuedDocs((prev) =>
            prev.map((doc) =>
              doc.localId === item.localId
                ? { ...doc, errors: result.errors ?? [], checking: false }
                : doc,
            ),
          );
        })
        .catch(() => {
          setQueuedDocs((prev) =>
            prev.map((doc) =>
              doc.localId === item.localId ? { ...doc, checking: false } : doc,
            ),
          );
        });
    }
  };

  const hasPlan = useMemo(
    () =>
      existingFiles.some((f) => f.category === "floor_plans") ||
      queuedDocs.some((d) => d.errors.length === 0 && !d.checking),
    [existingFiles, queuedDocs],
  );

  const hasInvalidQueued = queuedDocs.some((d) => d.errors.length > 0 || d.checking);
  const spansValid = isOptionalSpan(width) && isOptionalSpan(length);
  const canSubmit = Boolean(name.trim() && hasPlan && !hasInvalidQueued && spansValid && !busy);

  const persistDraft = async (): Promise<string | null> => {
    if (!user) return null;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError("Enter a project name.");
      return null;
    }
    if (!spansValid) {
      setError("Plan width and length must be between 2 and 100 meters.");
      return null;
    }

    const payload = {
      name: trimmedName,
      type: PROJECT_TYPES[0],
      location: remarks.trim(),
      developer: profile?.companyName?.trim() || "",
      developmentStage: "Pre-launch",
      furnishingStyle: "modern" as FurnishingStyle,
      planWidthMeters: width.trim() ? Number(width) : 10,
      planLengthMeters: length.trim() ? Number(length) : 10,
    };

    let projectId = draftId;
    let project = draftProject;
    if (projectId && project) {
      await updateDraftProject(projectId, payload);
    } else {
      projectId = await createDraftProject(user.id, profile?.companyId ?? null, payload);
      setDraftId(projectId);
      project = await fetchProject(projectId);
      if (project) setDraftProject(project);
    }

    if (project) {
      for (const doc of queuedDocs) {
        if (doc.errors.length > 0) continue;
        const uploaded = await uploadProjectFile(user.id, project, doc.file, "floor_plans");
        setExistingFiles((prev) => [...prev, uploaded]);
      }
    }
    setQueuedDocs([]);
    return projectId;
  };

  const handleSaveDraft = async () => {
    if (busy) return;
    setError(null);
    setBusy("saving");
    try {
      const savedId = await persistDraft();
      if (savedId) router.push(`/projects/${savedId}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save draft.");
    } finally {
      setBusy(null);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setError(null);
    setBusy("submitting");
    try {
      const savedId = await persistDraft();
      if (!savedId) return;
      await submitProductionRequest(savedId);
      router.push(`/projects/${savedId}`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not submit project.");
    } finally {
      setBusy(null);
    }
  };

  const removeExisting = async (file: ProjectFile) => {
    if (busy || !user || !draftProject) return;
    try {
      await deleteProjectFile(user.id, draftProject, file);
      setExistingFiles((prev) => prev.filter((f) => f.id !== file.id));
    } catch {
      setError("Could not remove file.");
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="flex min-h-[calc(100svh-8rem)] w-full flex-1 flex-col justify-between gap-6"
    >
      {/* Top Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="font-display text-[10.5px] font-semibold uppercase tracking-[0.18em] text-[#5e6b62]">
            New Project
          </p>
          <h1 className="mt-1 font-cormorant text-[34px] font-semibold leading-[1.06] tracking-[-0.02em] text-[#142019] sm:text-[42px]">
            Submit a floor plan.
          </h1>
          <p className="mt-1.5 font-body text-[13px] text-[#5c665f]">
            Provide your project name, dimensions, and floor plan to start 3D reconstruction.
          </p>
        </div>

        <Link
          href="/projects"
          className="inline-flex items-center gap-1.5 rounded-full border border-black/[0.08] bg-white px-4 py-2 font-body text-[12px] font-medium text-[#142019] hover:bg-[#f4f2ea]"
        >
          ← Back to projects
        </Link>
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-[12px] border border-red-200 bg-red-50 px-4 py-3 font-body text-[12.5px] text-red-800"
        >
          {error}
        </div>
      )}

      {/* Full-screen 2-Column Workspace */}
      <div className="grid flex-1 grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left: Essential Details */}
        <div className="flex flex-col justify-between rounded-[18px] border border-black/[0.06] bg-white p-6 shadow-[0_2px_8px_rgba(0,0,0,0.03)] lg:col-span-5">
          <div className="space-y-6">
            <div>
              <label htmlFor="project-name" className="block font-body text-[12px] font-semibold text-[#142019]">
                Project name <span className="text-red-600">*</span>
              </label>
              <input
                id="project-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Oakridge Villa — Ground Floor"
                className="mt-2 h-11 w-full rounded-[10px] border border-black/15 bg-[#faf9f5] px-3.5 font-body text-[13.5px] text-[#142019] outline-none transition-colors focus:border-[#194732] focus:bg-white"
              />
            </div>

            <div>
              <p className="font-body text-[12px] font-semibold text-[#142019]">
                Overall plan dimensions (meters)
              </p>
              <p className="mt-0.5 font-body text-[11.5px] text-[#7a847d]">
                Used to calibrate real-world scale (2–100 m).
              </p>
              <div className="mt-2.5 grid grid-cols-2 gap-3">
                <div>
                  <label htmlFor="plan-width" className="block font-body text-[11px] text-[#5c665f]">
                    Width (m)
                  </label>
                  <input
                    id="plan-width"
                    type="number"
                    step="0.01"
                    min="2"
                    max="100"
                    value={width}
                    onChange={(e) => setWidth(e.target.value)}
                    placeholder="12.50"
                    className="mt-1 h-11 w-full rounded-[10px] border border-black/15 bg-[#faf9f5] px-3.5 font-body text-[13.5px] text-[#142019] outline-none transition-colors focus:border-[#194732] focus:bg-white"
                  />
                </div>
                <div>
                  <label htmlFor="plan-length" className="block font-body text-[11px] text-[#5c665f]">
                    Length (m)
                  </label>
                  <input
                    id="plan-length"
                    type="number"
                    step="0.01"
                    min="2"
                    max="100"
                    value={length}
                    onChange={(e) => setLength(e.target.value)}
                    placeholder="18.00"
                    className="mt-1 h-11 w-full rounded-[10px] border border-black/15 bg-[#faf9f5] px-3.5 font-body text-[13.5px] text-[#142019] outline-none transition-colors focus:border-[#194732] focus:bg-white"
                  />
                </div>
              </div>
            </div>

            <div>
              <label htmlFor="project-remarks" className="block font-body text-[12px] font-semibold text-[#142019]">
                Remarks <span className="font-normal text-[#7a847d]">(optional)</span>
              </label>
              <textarea
                id="project-remarks"
                rows={4}
                value={remarks}
                onChange={(e) => setRemarks(e.target.value)}
                placeholder="Any notes, ceiling height details, or instructions for our team..."
                className="mt-2 w-full resize-none rounded-[10px] border border-black/15 bg-[#faf9f5] p-3.5 font-body text-[13px] text-[#142019] outline-none transition-colors focus:border-[#194732] focus:bg-white"
              />
            </div>
          </div>

          <div className="mt-8 border-t border-black/[0.06] pt-4 font-body text-[11.5px] text-[#7a847d]">
            Accepted formats: PDF, PNG, JPG, WebP.
          </div>
        </div>

        {/* Right: Floor Plan Dropzone */}
        <div className="flex flex-col justify-between rounded-[18px] border border-black/[0.06] bg-white p-6 shadow-[0_2px_8px_rgba(0,0,0,0.03)] lg:col-span-7">
          <div className="flex flex-1 flex-col">
            <label
              onDragOver={(e) => {
                e.preventDefault();
                setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOver(false);
                addFiles(e.dataTransfer.files);
              }}
              className={`flex flex-1 cursor-pointer flex-col items-center justify-center rounded-[14px] border-2 border-dashed p-8 text-center transition-colors ${
                dragOver
                  ? "border-[#194732] bg-[#eef5f1]"
                  : "border-black/15 bg-[#faf9f5] hover:border-[#194732]/50"
              }`}
            >
              <input
                type="file"
                accept={ACCEPTED}
                multiple
                className="sr-only"
                onChange={(e) => addFiles(e.target.files)}
              />
              <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#e6efe9] text-[#194732]">
                <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
                  <path d="M12 16V4m0 0-4 4m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>
              <p className="mt-4 font-body text-[15px] font-semibold text-[#142019]">
                Drop your floor plan here, or click to browse
              </p>
              <p className="mt-1 font-body text-[12px] text-[#5c665f]">
                PDF, PNG, JPG or WebP — one file per storey
              </p>
            </label>

            {(existingFiles.length > 0 || queuedDocs.length > 0) && (
              <ul className="mt-4 space-y-2">
                {existingFiles.map((file) => (
                  <li
                    key={file.id}
                    className="flex items-center justify-between rounded-[10px] border border-black/[0.06] bg-[#faf9f5] px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-body text-[12.5px] font-medium text-[#142019]">{file.name}</p>
                      <p className="font-body text-[11px] text-[#5c665f]">{formatBytes(file.size)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void removeExisting(file)}
                      className="font-body text-[11.5px] font-medium text-red-700 hover:underline"
                    >
                      Remove
                    </button>
                  </li>
                ))}
                {queuedDocs.map((doc) => (
                  <li
                    key={doc.localId}
                    className="flex items-center justify-between rounded-[10px] border border-black/[0.06] bg-[#faf9f5] px-3.5 py-2.5"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-body text-[12.5px] font-medium text-[#142019]">{doc.file.name}</p>
                      <p className="font-body text-[11px] text-[#5c665f]">
                        {doc.checking
                          ? "Checking file…"
                          : doc.errors.length > 0
                            ? doc.errors[0]
                            : `${formatBytes(doc.file.size)} · Ready`}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setQueuedDocs((prev) => prev.filter((d) => d.localId !== doc.localId))}
                      className="font-body text-[11.5px] font-medium text-red-700 hover:underline"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-end gap-3 border-t border-black/[0.06] pt-5">
            <button
              type="button"
              disabled={busy !== null || !name.trim()}
              onClick={() => void handleSaveDraft()}
              className="rounded-[10px] border border-black/15 bg-white px-4 py-2.5 font-body text-[12.5px] font-medium text-[#142019] transition-colors hover:bg-[#f4f2ea] disabled:opacity-50"
            >
              {busy === "saving" ? "Saving…" : "Save draft"}
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="rounded-[10px] bg-[#194732] px-5 py-2.5 font-body text-[12.5px] font-semibold text-white shadow-sm transition-colors hover:bg-[#133827] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === "submitting" ? "Submitting…" : "Submit for 3D build"}
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}
