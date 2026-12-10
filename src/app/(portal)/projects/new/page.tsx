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
  FILE_CATEGORY_LABELS,
  FURNISHING_STYLES,
  FURNISHING_STYLE_LABELS,
  PROJECT_TYPES,
  updateDraftProject,
  uploadProjectFile,
  type FileCategory,
  type FurnishingStyle,
  type Project,
  type ProjectFile,
} from "@/lib/portal";

const ACCEPTED = PLAN_EXTENSIONS.join(",");
const UPLOAD_DOC_CATEGORIES: FileCategory[] = [
  "floor_plans",
  "elevations",
  "site_plans",
  "documents",
];

const isOptionalSpan = (raw: string): boolean => {
  if (!raw.trim()) return true;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 2 && value <= 100;
};

interface QueuedDoc {
  localId: string;
  file: File;
  category: FileCategory;
  errors: string[];
  checking: boolean;
}

interface Requirement {
  label: string;
  hint: string;
  passed: boolean;
}

export default function NewProjectPage() {
  const router = useRouter();
  const { user, profile } = useAuth();
  const [name, setName] = useState("");
  const [type, setType] = useState<(typeof PROJECT_TYPES)[number]>(PROJECT_TYPES[0]);
  const [width, setWidth] = useState("");
  const [length, setLength] = useState("");
  const [style, setStyle] = useState<FurnishingStyle>("modern");
  const [queuedDocs, setQueuedDocs] = useState<QueuedDoc[]>([]);
  const [existingFiles, setExistingFiles] = useState<ProjectFile[]>([]);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [draftProject, setDraftProject] = useState<Project | null>(null);
  const [busy, setBusy] = useState<"saving" | "uploading" | "submitting" | null>(null);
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
        setType(
          PROJECT_TYPES.includes(existing.type as (typeof PROJECT_TYPES)[number])
            ? (existing.type as (typeof PROJECT_TYPES)[number])
            : PROJECT_TYPES[0],
        );
        if (FURNISHING_STYLES.includes(existing.furnishingStyle as FurnishingStyle)) {
          setStyle(existing.furnishingStyle as FurnishingStyle);
        }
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

  const addFiles = (files: FileList | null, defaultCategory: FileCategory = "floor_plans") => {
    if (!files || files.length === 0) return;
    setError(null);
    const additions: QueuedDoc[] = [];
    for (const next of Array.from(files)) {
      const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const lower = next.name.toLowerCase();
      const guessedCategory: FileCategory = lower.includes("elev")
        ? "elevations"
        : lower.includes("site")
          ? "site_plans"
          : lower.includes("section") || lower.includes("schedule")
            ? "documents"
            : defaultCategory;
      const format = planFormatError(next);
      additions.push({
        localId,
        file: next,
        category: guessedCategory,
        errors: format ? [format] : [],
        checking: !format,
      });
    }
    setQueuedDocs((prev) => [...prev, ...additions]);

    for (const item of additions) {
      if (item.errors.length > 0) continue;
      void inspectPlanFile(item.file).then((result) => {
        setQueuedDocs((prev) =>
          prev.map((doc) =>
            doc.localId === item.localId
              ? { ...doc, errors: result.errors, checking: false }
              : doc,
          ),
        );
      });
    }
  };

  const requirements: Requirement[] = useMemo(() => {
    const totalDocs = existingFiles.length + queuedDocs.length;
    const anyChecking = queuedDocs.some((doc) => doc.checking);
    const firstDocError = queuedDocs.find((doc) => doc.errors.length > 0)?.errors[0] ?? null;
    const spansMatched = Boolean(width.trim()) === Boolean(length.trim());
    const validSpans = isOptionalSpan(width) && isOptionalSpan(length) && spansMatched;

    return [
      {
        label: "Project name",
        hint: "Name the project.",
        passed: name.trim().length > 0,
      },
      {
        label: "Architectural files",
        hint:
          firstDocError ??
          "Upload at least one PDF, PNG or JPG (floor plans, elevations or sections up to 25 MB each).",
        passed: totalDocs > 0 && !firstDocError && !anyChecking,
      },
      {
        label: "Dimensions (optional)",
        hint: "Provide both outer width and length (2–100 m), or leave both blank for PDF/Ops calibration.",
        passed: validSpans,
      },
      {
        label: "Furnishing style",
        hint: "Pick one of the four styles Creston can build.",
        passed: (FURNISHING_STYLES as readonly string[]).includes(style),
      },
    ];
  }, [name, width, length, style, queuedDocs, existingFiles]);

  const onSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !user) return;
    setError(null);

    const unmet = requirements.filter((item) => !item.passed);
    if (unmet.length > 0) {
      setError(`${unmet[0].label}: ${unmet[0].hint}`);
      return;
    }

    const widthMeters = width.trim() ? Number(width) : 0;
    const lengthMeters = length.trim() ? Number(length) : 0;

    let id = draftId;
    let project = draftProject;

    try {
      if (!id) {
        setBusy("saving");
        id = await createDraftProject(user.id, profile?.companyId ?? null, {
          name: name.trim(),
          developer: profile?.companyName ?? "",
          location: "",
          type,
          developmentStage: "",
          planWidthMeters: widthMeters,
          planLengthMeters: lengthMeters,
          furnishingStyle: style,
        });
        project = await fetchProject(id);
        if (!project) throw new Error("The project could not be created.");
        setDraftId(id);
        setDraftProject(project);
        window.history.replaceState({}, "", `/projects/new?draft=${id}`);
      } else {
        setBusy("saving");
        await updateDraftProject(id, {
          name: name.trim(),
          type,
          planWidthMeters: widthMeters,
          planLengthMeters: lengthMeters,
          furnishingStyle: style,
        });
      }

      if (queuedDocs.length > 0) {
        setBusy("uploading");
        const uploadedRecords: ProjectFile[] = [];
        for (const doc of queuedDocs) {
          const saved = await uploadProjectFile(user.id, project!, doc.file, doc.category);
          uploadedRecords.push(saved);
        }
        setExistingFiles((prev) => [...prev, ...uploadedRecords]);
        setQueuedDocs([]);
      }

      setBusy("submitting");
      await submitProductionRequest(id);
      router.push(`/projects/${id}?submitted=1`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The submission could not be completed.");
      setBusy(null);
    }
  };

  const removeExisting = async (file: ProjectFile) => {
    if (!user || !draftProject || busy) return;
    try {
      await deleteProjectFile(user.id, draftProject, file);
      setExistingFiles((prev) => prev.filter((item) => item.id !== file.id));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not remove file.");
    }
  };

  const busyLabel =
    busy === "saving"
      ? "Saving project…"
      : busy === "uploading"
        ? "Uploading architectural PDFs…"
        : busy === "submitting"
          ? "Submitting for review…"
          : "Submit for Review";

  return (
    <div className="mx-auto max-w-[780px]">
      <Link href="/projects" className="font-body text-[10px] uppercase tracking-[0.16em] text-[#8a8374] transition-colors hover:text-[#1f5e44]">
        ← Projects
      </Link>

      <h1 className="mt-5 font-accent text-[42px] leading-none tracking-[-0.02em] text-[#171713] sm:text-[50px]">
        Submit architectural package.
      </h1>
      <p className="mt-3 max-w-[580px] font-body text-[12.5px] leading-6 text-[#716b5d]">
        Upload your floor plans, elevations, sections or CAD-exported PDFs. Our operations team
        reviews every package manually before reconstruction begins.
      </p>

      {draftProject?.ops?.workflowState &&
        ["CHANGES_REQUESTED", "REJECTED", "QA_FAILED"].includes(draftProject.ops.workflowState) && (
          <div className="mt-5 rounded-[12px] border border-red-200 bg-red-50 px-4 py-3.5">
            <p className="font-body text-[11.5px] font-semibold text-red-900">
              Operations feedback
            </p>
            <p className="mt-1 font-body text-[12px] text-red-800">
              {draftProject.ops.rejectionReason || "Please update your architectural package and re-submit."}
            </p>
          </div>
        )}

      <form onSubmit={onSubmit} className="mt-8 rounded-[16px] border border-black/[0.08] bg-white px-6 py-7 shadow-sm sm:px-8">
        <div>
          <label htmlFor="submission-name" className="font-body text-[9px] uppercase tracking-[0.16em] text-neutral-500">
            Project name
          </label>
          <input
            id="submission-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="The Grove"
            className="mt-2 h-11 w-full rounded-[8px] border border-black/[0.1] bg-white px-3 font-body text-[13px] text-[#171713] outline-none transition-colors placeholder:text-neutral-400 focus:border-[#1f5e44]"
          />
        </div>

        <div className="mt-5">
          <label htmlFor="submission-type" className="font-body text-[9px] uppercase tracking-[0.16em] text-[#8a8374]">
            Property type
          </label>
          <select
            id="submission-type"
            value={type}
            onChange={(event) => setType(event.target.value as (typeof PROJECT_TYPES)[number])}
            className="mt-2 h-11 w-full rounded-[7px] border border-black/[0.08] bg-white px-3 font-body text-[13px] text-[#171713] outline-none transition-colors focus:border-[#1f5e44]"
          >
            {PROJECT_TYPES.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </div>

        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <div>
            <label htmlFor="submission-width" className="font-body text-[9px] uppercase tracking-[0.16em] text-neutral-500">
              Plan width (m, optional)
            </label>
            <input
              id="submission-width"
              type="number"
              inputMode="decimal"
              min={2}
              max={100}
              step="0.01"
              value={width}
              onChange={(event) => setWidth(event.target.value)}
              placeholder="12.0"
              className="mt-2 h-11 w-full rounded-[7px] border border-black/[0.08] bg-white px-3 font-body text-[13px] text-[#171713] outline-none transition-colors placeholder:text-neutral-400 focus:border-[#1f5e44]"
            />
          </div>
          <div>
            <label htmlFor="submission-length" className="font-body text-[9px] uppercase tracking-[0.16em] text-neutral-500">
              Plan length (m, optional)
            </label>
            <input
              id="submission-length"
              type="number"
              inputMode="decimal"
              min={2}
              max={100}
              step="0.01"
              value={length}
              onChange={(event) => setLength(event.target.value)}
              placeholder="9.0"
              className="mt-2 h-11 w-full rounded-[7px] border border-black/[0.08] bg-white px-3 font-body text-[13px] text-[#171713] outline-none transition-colors placeholder:text-neutral-400 focus:border-[#1f5e44]"
            />
          </div>
        </div>
        <p className="mt-2 font-body text-[10.5px] leading-5 text-neutral-500">
          Optional if dimensions are printed inside your PDFs. Our team verifies scale prior to reconstruction.
        </p>

        <div className="mt-5">
          <label htmlFor="submission-style" className="font-body text-[9px] uppercase tracking-[0.16em] text-neutral-500">
            Furnishing style
          </label>
          <select
            id="submission-style"
            value={style}
            onChange={(event) => setStyle(event.target.value as FurnishingStyle)}
            className="mt-2 h-11 w-full rounded-[7px] border border-black/[0.08] bg-white px-3 font-body text-[13px] text-[#171713] outline-none transition-colors focus:border-[#1f5e44]"
          >
            {FURNISHING_STYLES.map((option) => (
              <option key={option} value={option}>
                {FURNISHING_STYLE_LABELS[option]}
              </option>
            ))}
          </select>
        </div>

        <div className="mt-5">
          <p className="font-body text-[9px] uppercase tracking-[0.16em] text-neutral-500">
            Architectural PDFs &amp; Drawings (multi-file supported)
          </p>

          <label className="mt-2 flex cursor-pointer flex-col items-center justify-center rounded-[10px] border border-dashed border-neutral-300 bg-neutral-50 px-5 py-7 text-center transition-colors hover:border-[#1f5e44]">
            <span className="font-body text-[12px] font-medium text-neutral-800">
              Add architectural PDFs, floor plans, elevations or sections
            </span>
            <span className="mt-1 font-body text-[10px] text-neutral-500">
              PDF, PNG or JPG · up to 25 MB per file · select one or multiple files
            </span>
            <span className="mt-3 rounded-[6px] border border-black/[0.1] bg-white px-3 py-1.5 font-body text-[9px] uppercase tracking-[0.12em] text-neutral-800">
              Browse files
            </span>
            <input
              type="file"
              multiple
              accept={ACCEPTED}
              className="sr-only"
              onChange={(event) => {
                addFiles(event.target.files);
                event.target.value = "";
              }}
            />
          </label>

          {existingFiles.length > 0 && (
            <div className="mt-3 space-y-2">
              {existingFiles.map((item) => (
                <div
                  key={item.id}
                  className="flex items-center justify-between gap-3 rounded-[8px] border border-black/[0.08] bg-[#f7f7f7] px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="truncate font-body text-[12px] text-[#171713]">{item.name}</p>
                    <p className="font-body text-[10px] text-neutral-500">
                      {FILE_CATEGORY_LABELS[item.category]} · {formatBytes(item.size)} · Uploaded
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void removeExisting(item)}
                    className="font-body text-[10px] text-red-700 hover:underline"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}

          {queuedDocs.length > 0 && (
            <div className="mt-3 space-y-2">
              {queuedDocs.map((doc) => (
                <div
                  key={doc.localId}
                  className={`flex flex-wrap items-center justify-between gap-3 rounded-[8px] border px-3 py-2.5 ${
                    doc.errors.length > 0
                      ? "border-red-200 bg-red-50/70"
                      : "border-black/[0.08] bg-white"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-body text-[12px] font-medium text-[#171713]">
                      {doc.file.name}
                    </p>
                    <p className="font-body text-[10px] text-neutral-500">
                      {formatBytes(doc.file.size)} · {doc.checking ? "Checking…" : "Ready to upload"}
                    </p>
                    {doc.errors[0] && (
                      <p className="mt-1 font-body text-[10.5px] text-red-700">{doc.errors[0]}</p>
                    )}
                  </div>
                  <select
                    value={doc.category}
                    aria-label={`Category for ${doc.file.name}`}
                    onChange={(event) => {
                      const nextCat = event.target.value as FileCategory;
                      setQueuedDocs((prev) =>
                        prev.map((item) =>
                          item.localId === doc.localId ? { ...item, category: nextCat } : item,
                        ),
                      );
                    }}
                    className="h-8 rounded-[6px] border border-black/[0.1] bg-white px-2 font-body text-[11px] text-[#171713]"
                  >
                    {UPLOAD_DOC_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {FILE_CATEGORY_LABELS[cat]}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      setQueuedDocs((prev) => prev.filter((item) => item.localId !== doc.localId))
                    }
                    className="font-body text-[10px] text-neutral-600 hover:text-red-700"
                  >
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="mt-6 rounded-[12px] border border-black/[0.06] bg-neutral-50 px-4 py-3.5">
          <p className="font-body text-[9px] uppercase tracking-[0.16em] text-neutral-500">
            Submission Checklist
          </p>
          <ul className="mt-2.5 space-y-1.5">
            {requirements.map((item) => (
              <li key={item.label} className="flex items-start gap-2.5">
                <span
                  aria-hidden="true"
                  className={`mt-[6px] h-1.5 w-1.5 shrink-0 rounded-full ${
                    item.passed ? "bg-[#1f5e44]" : "bg-[#a13328]"
                  }`}
                />
                <span
                  className={`font-body text-[11px] leading-5 ${
                    item.passed ? "text-neutral-700" : "text-[#a13328]"
                  }`}
                >
                  <span className="font-medium">{item.label}</span>
                  {item.passed ? "" : ` — ${item.hint}`}
                </span>
              </li>
            ))}
          </ul>
        </div>

        {error && (
          <p role="alert" className="mt-5 rounded-[8px] border border-red-200 bg-red-50 px-3.5 py-2.5 font-body text-[11.5px] leading-5 text-red-800">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={busy !== null}
          className="mt-6 inline-flex w-full items-center justify-center rounded-[10px] bg-[#1f5e44] px-5 py-3 font-body text-[12px] font-medium text-white transition-colors hover:bg-[#174d37] disabled:cursor-not-allowed disabled:opacity-60 sm:w-auto"
        >
          {busyLabel}
        </button>

        <p className="mt-4 font-body text-[10.5px] leading-5 text-[#8a8374]">
          Creston Operations inspects every package manually before reconstruction begins.
        </p>
      </form>
    </div>
  );
}
