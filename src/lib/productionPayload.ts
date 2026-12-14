import { SUPABASE_URL } from "@/lib/supabaseConfig";

type Row = Record<string, unknown>;

export type PayloadResult =
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; message: string; status: number };

const numericOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

const isMeasured = (value: number | null): value is number =>
  value !== null && value >= 2 && value <= 100;

const PLAN_EXTENSIONS = [".png", ".jpg", ".jpeg", ".pdf"];
const MAX_PLAN_BYTES = 25 * 1024 * 1024;

const isReadablePlan = (file: Row): boolean => {
  const name = String(file.name ?? "").toLowerCase();
  const size = Number(file.size_bytes ?? 0);
  const category = String(file.category ?? "");
  const isSourceDrawing =
    file.kind === "plan" ||
    ["floor_plans", "elevations", "site_plans", "documents"].includes(category);
  return (
    isSourceDrawing &&
    PLAN_EXTENSIONS.some((extension) => name.endsWith(extension)) &&
    size > 0 &&
    size <= MAX_PLAN_BYTES
  );
};

const rest = (table: string, filter: string) =>
  `${SUPABASE_URL}/rest/v1/${table}?${filter}&select=*`;

/**
 * Packages a project's metadata and short-lived signed download URLs for all
 * uploaded architectural documents (floor plans, elevations, site plans, PDFs).
 */
export async function buildProductionPayload(
  project: Row,
  headers: Record<string, string>,
  options?: { allowUnmeasuredScale?: boolean },
): Promise<PayloadResult> {
  const projectId = String(project.id ?? "");
  const jsonHeaders = { ...headers, "Content-Type": "application/json" };

  const rawWidth = numericOrNull(project.plan_width_meters);
  const rawLength = numericOrNull(project.plan_length_meters);
  const planWidthMeters = isMeasured(rawWidth) ? rawWidth : null;
  const planLengthMeters = isMeasured(rawLength) ? rawLength : null;

  if (!options?.allowUnmeasuredScale && (rawWidth !== null || rawLength !== null)) {
    if (!isMeasured(rawWidth) || !isMeasured(rawLength)) {
      return {
        ok: false,
        status: 422,
        message:
          "Floor plan width and length must both be between 2 and 100 metres when provided.",
      };
    }
  }

  const [profileResponse, filesResponse, configsResponse, placementsResponse] = await Promise.all([
    fetch(rest("profiles", `id=eq.${encodeURIComponent(String(project.owner_id ?? ""))}`), {
      headers,
    }),
    fetch(rest("project_files", `project_id=eq.${encodeURIComponent(projectId)}&order=created_at.asc`), {
      headers,
    }),
    fetch(rest("room_configs", `project_id=eq.${encodeURIComponent(projectId)}`), {
      headers,
    }),
    fetch(rest("furniture_placements", `project_id=eq.${encodeURIComponent(projectId)}&order=created_at.asc`), {
      headers,
    }),
  ]);
  const profile = ((await profileResponse.json().catch(() => [])) as Row[])[0] ?? {};
  const files = (await filesResponse.json()) as Row[];
  const roomConfigsRaw = await configsResponse.json().catch(() => []);
  const placementsRaw = await placementsResponse.json().catch(() => []);
  const roomConfigs = Array.isArray(roomConfigsRaw) ? roomConfigsRaw : [];
  const furniturePlacements = Array.isArray(placementsRaw) ? placementsRaw : [];

  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, status: 422, message: "Upload at least one architectural PDF or floor plan before submitting." };
  }

  // Exclude generated worker/output files when packaging input source documents
  const sourceFiles = files.filter((file) => {
    const p = String(file.storage_path ?? "");
    const cat = String(file.category ?? "");
    return !p.includes("/worker/") && !p.includes("/world/") && cat !== "models" && cat !== "exports";
  });

  if (sourceFiles.length === 0 || !sourceFiles.some(isReadablePlan)) {
    return {
      ok: false,
      status: 422,
      message:
        "Upload at least one architectural drawing or document as PDF, PNG or JPG (up to 25 MB).",
    };
  }

  const companyId = typeof project.company_id === "string" ? project.company_id : null;
  let company: Row | null = null;
  if (companyId) {
    const companyResponse = await fetch(
      rest("companies", `id=eq.${encodeURIComponent(companyId)}`),
      { headers },
    );
    company = ((await companyResponse.json().catch(() => [])) as Row[])[0] ?? null;
  }

  const packagedFiles: Array<Record<string, unknown>> = [];
  for (const file of sourceFiles) {
    const path = typeof file.storage_path === "string" ? file.storage_path : "";
    if (!path) continue;
    const encodedPath = path.split("/").map(encodeURIComponent).join("/");
    const signResponse = await fetch(
      `${SUPABASE_URL}/storage/v1/object/sign/project-files/${encodedPath}`,
      {
        method: "POST",
        headers: jsonHeaders,
        body: JSON.stringify({ expiresIn: 3600 }),
      },
    );
    if (!signResponse.ok) {
      return {
        ok: false,
        status: 502,
        message: "Project files could not be packaged. Check storage permissions and try again.",
      };
    }
    const signed = (await signResponse.json()) as { signedURL?: string };
    if (!signed.signedURL) {
      return { ok: false, status: 502, message: "Project files could not be packaged." };
    }
    packagedFiles.push({
      id: file.id,
      name: file.name,
      category: file.category,
      kind: file.kind,
      mimeType: file.mime_type,
      sizeBytes: file.size_bytes,
      storagePath: path,
      signedUrl: `${SUPABASE_URL}/storage/v1${signed.signedURL}`,
      expiresIn: 3600,
    });
  }

  return {
    ok: true,
    payload: {
      version: 2,
      requestId: projectId,
      projectId,
      submittedAt: project.submitted_at ?? new Date().toISOString(),
      portal: "crestionlabs",
      client: {
        id: String(project.owner_id ?? ""),
        email: profile.email ?? "",
        firstName: profile.first_name ?? "",
        lastName: profile.last_name ?? "",
        phone: profile.phone ?? "",
      },
      company: company
        ? {
            id: company.id,
            name: company.name,
            website: company.website,
            details: company.details,
          }
        : null,
      project: {
        id: projectId,
        name: project.name,
        developer: project.developer,
        location: project.location,
        type: project.type,
        developmentStage: project.development_stage,
        buildings: project.buildings,
        floors: project.floors,
        units: project.units,
        unitTypes: project.unit_types,
        interiorStyle: project.interior_style,
        exteriorStyle: project.exterior_style,
        planWidthMeters,
        planLengthMeters,
        furnishingStyle: String(project.furnishing_style ?? "modern"),
        materials: project.materials,
        landscape: project.landscape,
        lighting: project.lighting,
        referenceProjects: project.reference_projects,
        visualizationScope: project.visualization_scope,
        createdAt: project.created_at,
      },
      files: packagedFiles,
      interiorOverrides:
        roomConfigs.length > 0 || furniturePlacements.length > 0
          ? { roomConfigs, furniturePlacements }
          : null,
    },
  };
}
