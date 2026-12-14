import type { ProjectStatus } from "@/lib/portal";

export const SUBMISSION_STAGES = [
  "Plan Received",
  "Understanding Plan",
  "Reconstructing",
  "Generating World",
  "Quality Review",
  "Ready",
] as const;

const STAGE_BY_STATUS: Record<ProjectStatus, number> = {
  DRAFT: -1,
  SUBMITTED: 0,
  REVIEWING: 1,
  ASSETS_RECEIVED: 2,
  PROCESSING: 3,
  INTERNAL_REVIEW: 4,
  CLIENT_REVIEW: 5,
  COMPLETED: 5,
};

export const submissionStageIndex = (status: ProjectStatus): number => STAGE_BY_STATUS[status] ?? -1;

export const isDeliveredStatus = (status: ProjectStatus): boolean =>
  status === "CLIENT_REVIEW" || status === "COMPLETED";

export const STATUS_DESCRIPTIONS: Record<ProjectStatus, string> = {
  DRAFT: "Submit your architectural plans or PDFs to start your world.",
  SUBMITTED: "Your documents are in the Creston Labs internal review queue.",
  REVIEWING: "Approved for reconstruction. The local PropertyAI worker is queued.",
  ASSETS_RECEIVED: "Architectural documents retrieved by the reconstruction engine.",
  PROCESSING: "PropertyAI is generating 3D geometry and interactive space.",
  INTERNAL_REVIEW: "3D reconstruction is complete and undergoing founder quality inspection.",
  CLIENT_REVIEW: "Your world is ready to enter and share.",
  COMPLETED: "Your world is published and ready to enter and share.",
};
