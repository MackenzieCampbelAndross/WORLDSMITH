import { getSupabaseClient } from "@/lib/supabase";
import { createFileSignedUrls, deleteProjectObject, uploadProjectCover, uploadProjectObject } from "@/lib/storage";
import { extractOpsMetadata, type OpsMetadata } from "@/lib/workflow";

export const PROJECT_TYPES = [
  "Residential",
  "Apartment",
  "Villa",
  "Commercial",
  "Mixed Use",
  "Hospitality",
  "Other",
] as const;

export const DEVELOPMENT_STAGES = [
  "Concept",
  "Design Development",
  "Approvals",
  "Under Construction",
  "Completed",
] as const;

export const UNIT_TYPES = ["2 BHK", "3 BHK", "4 BHK", "Penthouse", "Villa"] as const;

// The reconstruction engine furnishes from a fixed procedural library, so the
// style choice is constrained to the values it can actually build.
export const FURNISHING_STYLES = [
  "modern",
  "minimalist",
  "scandinavian",
  "warm_luxury",
] as const;

export type FurnishingStyle = (typeof FURNISHING_STYLES)[number];

export const FURNISHING_STYLE_LABELS: Record<FurnishingStyle, string> = {
  modern: "Modern",
  minimalist: "Minimalist",
  scandinavian: "Scandinavian",
  warm_luxury: "Warm luxury",
};

export const PROJECT_STATUSES = [
  "DRAFT",
  "SUBMITTED",
  "REVIEWING",
  "ASSETS_RECEIVED",
  "PROCESSING",
  "INTERNAL_REVIEW",
  "CLIENT_REVIEW",
  "COMPLETED",
] as const;

export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const STATUS_LABELS: Record<ProjectStatus, string> = {
  DRAFT: "Draft",
  SUBMITTED: "Plan Received",
  REVIEWING: "Understanding Plan",
  ASSETS_RECEIVED: "Reconstructing",
  PROCESSING: "Generating World",
  INTERNAL_REVIEW: "Quality Review",
  CLIENT_REVIEW: "Ready",
  COMPLETED: "Ready",
};

export const FILE_CATEGORIES = [
  "floor_plans",
  "elevations",
  "site_plans",
  "cad",
  "references",
  "documents",
  "models",
  "textures",
  "exports",
  "other",
] as const;

export type FileCategory = (typeof FILE_CATEGORIES)[number];

export const FILE_CATEGORY_LABELS: Record<FileCategory, string> = {
  floor_plans: "Floor Plans",
  elevations: "Elevations",
  site_plans: "Site Plans",
  cad: "CAD",
  references: "References",
  documents: "Documents",
  models: "Models",
  textures: "Textures",
  exports: "Exports",
  other: "Other",
};

export const PLAN_CATEGORIES: FileCategory[] = [
  "floor_plans",
  "elevations",
  "site_plans",
  "cad",
  "documents",
];

export const PROCESSING_STAGE_COUNT = 11;

export interface NotificationPrefs {
  production_updates: boolean;
  review_requests: boolean;
  world_ready: boolean;
  newsletter: boolean;
}

export interface UserProfile {
  firstName: string;
  lastName: string;
  companyName: string;
  phone: string;
  email: string;
  companyId: string | null;
  avatarUrl?: string;
  title?: string;
  notificationPrefs: NotificationPrefs;
  createdAt: Date | null;
}

export interface PersonalInfo {
  avatarUrl: string;
  firstName: string;
  lastName: string;
  title: string;
  email: string;
  phone: string;
  linkedinUrl: string;
}

export interface CompanyInfo {
  name: string;
  logoUrl: string;
  website: string;
  businessType: string;
  yearEstablished: string;
  companySize: string;
  description: string;
}

export interface BusinessAddress {
  country: string;
  state: string;
  city: string;
  officeAddress: string;
  postalCode: string;
}

export interface BusinessContacts {
  primaryContactName: string;
  primaryContactEmail: string;
  primaryContactPhone: string;
  billingEmail: string;
  alternateContact: string;
}

export interface BrandIdentity {
  brandLogoUrl: string;
  primaryColor: string;
  secondaryColor: string;
  brandGuidelinesUrl: string;
  brandGuidelinesName: string;
  preferredBrandingOption: string;
}

export interface AdditionalInfo {
  discoverySource: string;
  primaryReason: string;
  notes: string;
}

export interface FullClientProfile {
  personal: PersonalInfo;
  company: CompanyInfo;
  address: BusinessAddress;
  contacts: BusinessContacts;
  brand: BrandIdentity;
  additional: AdditionalInfo;
}

export const BUSINESS_TYPES = [
  "Real Estate Developer",
  "Real Estate Agency",
  "Architecture Firm",
  "Construction Company",
  "Property Consultant",
  "Other",
] as const;

export const COMPANY_SIZES = [
  "1 to 10 employees",
  "11 to 50 employees",
  "51 to 200 employees",
  "201 to 500 employees",
  "500+ employees",
] as const;

export const BRANDING_OPTIONS = [
  "Standard CreSTION",
  "Co-branded",
  "Custom Client Identity",
  "White-label",
] as const;

export const DISCOVERY_SOURCES = [
  "Architectural Press",
  "Industry Referral",
  "Search Engine / Web",
  "LinkedIn / Social Media",
  "Exhibition / Summit",
  "Direct Outreach",
  "Other",
] as const;

export interface Company {
  id: string;
  ownerId: string;
  name: string;
  website: string;
  details: string;
  createdAt: Date | null;
}

export interface Project {
  id: string;
  ownerId: string;
  companyId: string | null;
  name: string;
  developer: string;
  location: string;
  type: string;
  developmentStage: string;
  status: ProjectStatus;
  buildings: number;
  floors: number;
  units: number;
  unitTypes: string[];
  interiorStyle: string;
  exteriorStyle: string;
  planWidthMeters: number;
  planLengthMeters: number;
  furnishingStyle: string;
  materials: string;
  landscape: string;
  lighting: string;
  referenceProjects: string;
  visualizationScope: Record<string, unknown>;
  ops: OpsMetadata;
  coverPath: string | null;
  submittedAt: Date | null;
  createdAt: Date | null;
  updatedAt: Date | null;
}

export interface ProjectFile {
  id: string;
  projectId: string;
  name: string;
  path: string;
  size: number;
  kind: "plan" | "file";
  category: FileCategory;
  uploadedBy: string | null;
  processingStatus: "pending" | "processing" | "complete" | "failed";
  mimeType: string;
  createdAt: Date | null;
}

export interface Activity {
  id: string;
  projectId: string | null;
  projectName: string;
  message: string;
  eventType: string;
  createdAt: Date | null;
}

export interface World {
  id: string;
  projectId: string;
  status: "processing" | "review" | "ready" | "failed";
  worldUrl: string | null;
  previewPath: string | null;
  shareSlug: string | null;
  embedUrl: string | null;
  glbPath: string | null;
  fbxPath: string | null;
  objPath: string | null;
  sourceAvailable: boolean;
}

export interface AnalyticsRow {
  id: string;
  projectId: string;
  recordedOn: string;
  visits: number;
  uniqueVisitors: number;
  avgSessionSeconds: number;
  areas: Record<string, number>;
  engagement: Record<string, number>;
}

export interface ProjectDraftInput {
  name: string;
  developer: string;
  location: string;
  type: string;
  developmentStage: string;
  planWidthMeters: number;
  planLengthMeters: number;
  furnishingStyle: FurnishingStyle;
}

export interface ProjectDraftPatch extends Partial<ProjectDraftInput> {
  buildings?: number;
  floors?: number;
  units?: number;
  unitTypes?: string[];
  interiorStyle?: string;
  exteriorStyle?: string;
  materials?: string;
  landscape?: string;
  lighting?: string;
  referenceProjects?: string;
  visualizationScope?: Record<string, unknown>;
  coverPath?: string | null;
}

type Row = Record<string, unknown>;

const toDate = (value: unknown): Date | null =>
  typeof value === "string" ? new Date(value) : null;

const toNumber = (value: unknown): number => Number(value ?? 0);

const toStringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.map(String) : [];

const toRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

const mapProfile = (row: Row): UserProfile => {
  const prefs = toRecord(row.notification_prefs);
  return {
    firstName: String(row.first_name ?? ""),
    lastName: String(row.last_name ?? ""),
    companyName: String(row.company_name ?? ""),
    phone: String(row.phone ?? ""),
    email: String(row.email ?? ""),
    companyId: typeof row.company_id === "string" ? row.company_id : null,
    notificationPrefs: {
      production_updates: prefs.production_updates !== false,
      review_requests: prefs.review_requests !== false,
      world_ready: prefs.world_ready !== false,
      newsletter: prefs.newsletter === true,
    },
    createdAt: toDate(row.created_at),
  };
};

const mapProject = (row: Row): Project => ({
  id: String(row.id ?? ""),
  ownerId: String(row.owner_id ?? ""),
  companyId: typeof row.company_id === "string" ? row.company_id : null,
  name: String(row.name ?? ""),
  developer: String(row.developer ?? ""),
  location: String(row.location ?? ""),
  type: String(row.type ?? ""),
  developmentStage: String(row.development_stage ?? ""),
  status: (row.status as ProjectStatus) ?? "DRAFT",
  buildings: toNumber(row.buildings),
  floors: toNumber(row.floors),
  units: toNumber(row.units),
  unitTypes: toStringArray(row.unit_types),
  interiorStyle: String(row.interior_style ?? ""),
  exteriorStyle: String(row.exterior_style ?? ""),
  planWidthMeters: toNumber(row.plan_width_meters),
  planLengthMeters: toNumber(row.plan_length_meters),
  furnishingStyle: String(row.furnishing_style ?? ""),
  materials: String(row.materials ?? ""),
  landscape: String(row.landscape ?? ""),
  lighting: String(row.lighting ?? ""),
  referenceProjects: String(row.reference_projects ?? ""),
  visualizationScope: toRecord(row.visualization_scope),
  ops: extractOpsMetadata(row.visualization_scope, row.status),
  coverPath: typeof row.cover_path === "string" ? row.cover_path : null,
  submittedAt: toDate(row.submitted_at),
  createdAt: toDate(row.created_at),
  updatedAt: toDate(row.updated_at),
});

const mapFile = (row: Row): ProjectFile => ({
  id: String(row.id ?? ""),
  projectId: String(row.project_id ?? ""),
  name: String(row.name ?? ""),
  path: String(row.storage_path ?? ""),
  size: toNumber(row.size_bytes),
  kind: row.kind === "plan" ? "plan" : "file",
  category: (row.category as FileCategory) ?? "documents",
  uploadedBy: typeof row.uploaded_by === "string" ? row.uploaded_by : null,
  processingStatus:
    row.processing_status === "processing" ||
    row.processing_status === "complete" ||
    row.processing_status === "failed"
      ? row.processing_status
      : "pending",
  mimeType: String(row.mime_type ?? ""),
  createdAt: toDate(row.created_at),
});

const mapActivity = (row: Row): Activity => ({
  id: String(row.id ?? ""),
  projectId: typeof row.project_id === "string" ? row.project_id : null,
  projectName: String(row.project_name ?? ""),
  message: String(row.message ?? ""),
  eventType: String(row.event_type ?? "general"),
  createdAt: toDate(row.created_at),
});

export function resolveWorldUrl(
  rawUrl: string | null,
  slug: string | null,
  kind: "share" | "embed" = "share",
): string | null {
  if (typeof window !== "undefined") {
    const origin = window.location.origin;
    if (slug) return `${origin}/${kind}/${slug}`;
    if (rawUrl) {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
          return `${origin}${parsed.pathname}${parsed.search}`;
        }
      } catch {
        // ignore invalid url
      }
    }
  }

  const fallbackOrigin = (
    process.env.NEXT_PUBLIC_SITE_URL ||
    process.env.SITE_URL ||
    "https://crestionlabs.vercel.app"
  ).replace(/\/$/, "");

  if (slug) return `${fallbackOrigin}/${kind}/${slug}`;
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1") {
        return `${fallbackOrigin}${parsed.pathname}${parsed.search}`;
      }
    } catch {
      // ignore
    }
    return rawUrl;
  }
  return null;
}

const mapWorld = (row: Row): World => {
  const shareSlug = typeof row.share_slug === "string" ? row.share_slug : null;
  const rawWorldUrl = typeof row.world_url === "string" ? row.world_url : null;
  const rawEmbedUrl = typeof row.embed_url === "string" ? row.embed_url : null;

  return {
    id: String(row.id ?? ""),
    projectId: String(row.project_id ?? ""),
    status:
      row.status === "review" || row.status === "ready" || row.status === "failed"
        ? row.status
        : "processing",
    worldUrl: resolveWorldUrl(rawWorldUrl, shareSlug, "share"),
    previewPath: typeof row.preview_path === "string" ? row.preview_path : null,
    shareSlug,
    embedUrl: resolveWorldUrl(rawEmbedUrl, shareSlug, "embed"),
    glbPath: typeof row.glb_path === "string" ? row.glb_path : null,
    fbxPath: typeof row.fbx_path === "string" ? row.fbx_path : null,
    objPath: typeof row.obj_path === "string" ? row.obj_path : null,
    sourceAvailable: row.source_available === true,
  };
};

const mapAnalytics = (row: Row): AnalyticsRow => ({
  id: String(row.id ?? ""),
  projectId: String(row.project_id ?? ""),
  recordedOn: String(row.recorded_on ?? ""),
  visits: toNumber(row.visits),
  uniqueVisitors: toNumber(row.unique_visitors),
  avgSessionSeconds: toNumber(row.avg_session_seconds),
  areas: toRecord(row.areas) as Record<string, number>,
  engagement: toRecord(row.engagement) as Record<string, number>,
});

const fail = (error: { message?: string } | null): never => {
  throw new Error(error?.message || "Crestion Labs request failed.");
};

export async function fetchProfile(uid: string): Promise<UserProfile | null> {
  const supabase = getSupabaseClient();
  const [{ data: profileData, error }, { data: companyData }] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", uid).maybeSingle(),
    supabase.from("companies").select("details").eq("owner_id", uid).maybeSingle(),
  ]);
  if (error) fail(error);
  if (!profileData) return null;
  const mapped = mapProfile(profileData);
  if (companyData?.details && typeof companyData.details === "string") {
    try {
      const details = JSON.parse(companyData.details);
      if (details.personal?.avatarUrl) mapped.avatarUrl = String(details.personal.avatarUrl);
      if (details.personal?.title) mapped.title = String(details.personal.title);
    } catch {}
  }
  return mapped;
}

export async function ensureProfile(
  uid: string,
  email: string,
  metadata: Record<string, unknown>,
): Promise<UserProfile> {
  const existing = await fetchProfile(uid);
  if (existing) return existing;

  const payload = {
    id: uid,
    email,
    first_name: String(metadata.first_name ?? ""),
    last_name: String(metadata.last_name ?? ""),
    company_name: String(metadata.company_name ?? ""),
    phone: String(metadata.phone ?? ""),
  };
  const { data, error } = await getSupabaseClient()
    .from("profiles")
    .insert(payload)
    .select("*")
    .single();
  if (error) fail(error);
  return mapProfile(data);
}

export async function saveProfile(
  uid: string,
  fields: Pick<UserProfile, "firstName" | "lastName" | "phone">,
): Promise<void> {
  const { error } = await getSupabaseClient()
    .from("profiles")
    .update({
      first_name: fields.firstName,
      last_name: fields.lastName,
      phone: fields.phone,
    })
    .eq("id", uid);
  if (error) fail(error);
}

export async function saveNotificationPrefs(
  uid: string,
  prefs: NotificationPrefs,
): Promise<void> {
  const { error } = await getSupabaseClient()
    .from("profiles")
    .update({ notification_prefs: prefs })
    .eq("id", uid);
  if (error) fail(error);
}

export async function fetchCompany(uid: string): Promise<Company | null> {
  const { data, error } = await getSupabaseClient()
    .from("companies")
    .select("*")
    .eq("owner_id", uid)
    .maybeSingle();
  if (error) fail(error);
  if (!data) return null;
  return {
    id: String(data.id),
    ownerId: String(data.owner_id),
    name: String(data.name ?? ""),
    website: String(data.website ?? ""),
    details: String(data.details ?? ""),
    createdAt: toDate(data.created_at),
  };
}

export async function saveCompany(
  uid: string,
  fields: { name: string; website: string; details: string },
): Promise<Company> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("companies")
    .upsert({ owner_id: uid, ...fields }, { onConflict: "owner_id" })
    .select("*")
    .single();
  if (error) fail(error);

  await supabase
    .from("profiles")
    .update({ company_id: data.id, company_name: fields.name })
    .eq("id", uid);

  return {
    id: String(data.id),
    ownerId: String(data.owner_id),
    name: String(data.name ?? ""),
    website: String(data.website ?? ""),
    details: String(data.details ?? ""),
    createdAt: toDate(data.created_at),
  };
}

export const DEFAULT_CLIENT_PROFILE: FullClientProfile = {
  personal: {
    avatarUrl: "",
    firstName: "",
    lastName: "",
    title: "",
    email: "",
    phone: "",
    linkedinUrl: "",
  },
  company: {
    name: "",
    logoUrl: "",
    website: "",
    businessType: "Real Estate Developer",
    yearEstablished: "",
    companySize: "11 to 50 employees",
    description: "",
  },
  address: {
    country: "",
    state: "",
    city: "",
    officeAddress: "",
    postalCode: "",
  },
  contacts: {
    primaryContactName: "",
    primaryContactEmail: "",
    primaryContactPhone: "",
    billingEmail: "",
    alternateContact: "",
  },
  brand: {
    brandLogoUrl: "",
    primaryColor: "#1f5e44",
    secondaryColor: "#17201b",
    brandGuidelinesUrl: "",
    brandGuidelinesName: "",
    preferredBrandingOption: "Standard CreSTION",
  },
  additional: {
    discoverySource: "",
    primaryReason: "",
    notes: "",
  },
};

export async function fetchFullClientProfile(uid: string): Promise<FullClientProfile> {
  const supabase = getSupabaseClient();
  const [{ data: profileRow }, { data: companyRow }] = await Promise.all([
    supabase.from("profiles").select("*").eq("id", uid).maybeSingle(),
    supabase.from("companies").select("*").eq("owner_id", uid).maybeSingle(),
  ]);

  let parsedDetails: Record<string, unknown> = {};
  if (companyRow?.details && typeof companyRow.details === "string") {
    try {
      parsedDetails = JSON.parse(companyRow.details);
    } catch {
      parsedDetails = { rawDetails: companyRow.details };
    }
  }

  const p = (parsedDetails.personal as Record<string, unknown>) || {};
  const c = (parsedDetails.company as Record<string, unknown>) || {};
  const a = (parsedDetails.address as Record<string, unknown>) || {};
  const ct = (parsedDetails.contacts as Record<string, unknown>) || {};
  const b = (parsedDetails.brand as Record<string, unknown>) || {};
  const ad = (parsedDetails.additional as Record<string, unknown>) || {};

  const firstName = String(profileRow?.first_name ?? p.firstName ?? "");
  const lastName = String(profileRow?.last_name ?? p.lastName ?? "");
  const email = String(profileRow?.email ?? "");
  const phone = String(profileRow?.phone ?? p.phone ?? "");
  const companyName = String(companyRow?.name ?? profileRow?.company_name ?? c.name ?? "");

  return {
    personal: {
      avatarUrl: String(p.avatarUrl ?? (profileRow as Row)?.avatar_url ?? ""),
      firstName,
      lastName,
      title: String(p.title ?? (profileRow as Row)?.title ?? ""),
      email,
      phone,
      linkedinUrl: String(p.linkedinUrl ?? ""),
    },
    company: {
      name: companyName,
      logoUrl: String(c.logoUrl ?? ""),
      website: String(companyRow?.website ?? c.website ?? ""),
      businessType: String(c.businessType ?? "Real Estate Developer"),
      yearEstablished: String(c.yearEstablished ?? ""),
      companySize: String(c.companySize ?? "11 to 50 employees"),
      description: String(c.description ?? (typeof parsedDetails.rawDetails === "string" ? parsedDetails.rawDetails : "")),
    },
    address: {
      country: String(a.country ?? ""),
      state: String(a.state ?? ""),
      city: String(a.city ?? ""),
      officeAddress: String(a.officeAddress ?? ""),
      postalCode: String(a.postalCode ?? ""),
    },
    contacts: {
      primaryContactName: String(ct.primaryContactName ?? [firstName, lastName].filter(Boolean).join(" ")),
      primaryContactEmail: String(ct.primaryContactEmail ?? email),
      primaryContactPhone: String(ct.primaryContactPhone ?? phone),
      billingEmail: String(ct.billingEmail ?? ""),
      alternateContact: String(ct.alternateContact ?? ""),
    },
    brand: {
      brandLogoUrl: String(b.brandLogoUrl ?? c.logoUrl ?? ""),
      primaryColor: String(b.primaryColor || "#1f5e44"),
      secondaryColor: String(b.secondaryColor || "#17201b"),
      brandGuidelinesUrl: String(b.brandGuidelinesUrl ?? ""),
      brandGuidelinesName: String(b.brandGuidelinesName ?? ""),
      preferredBrandingOption: String(b.preferredBrandingOption || "Standard CreSTION"),
    },
    additional: {
      discoverySource: String(ad.discoverySource ?? ""),
      primaryReason: String(ad.primaryReason ?? ""),
      notes: String(ad.notes ?? ""),
    },
  };
}

export async function saveFullClientProfile(
  uid: string,
  full: FullClientProfile,
): Promise<FullClientProfile> {
  const supabase = getSupabaseClient();

  const detailsPayload = JSON.stringify({
    personal: {
      avatarUrl: full.personal.avatarUrl,
      title: full.personal.title,
      linkedinUrl: full.personal.linkedinUrl,
    },
    company: {
      logoUrl: full.company.logoUrl,
      businessType: full.company.businessType,
      yearEstablished: full.company.yearEstablished,
      companySize: full.company.companySize,
      description: full.company.description,
    },
    address: full.address,
    contacts: full.contacts,
    brand: full.brand,
    additional: full.additional,
  });

  const { data: companyData, error: companyError } = await supabase
    .from("companies")
    .upsert(
      {
        owner_id: uid,
        name: full.company.name,
        website: full.company.website,
        details: detailsPayload,
      },
      { onConflict: "owner_id" },
    )
    .select("id")
    .single();

  if (companyError) fail(companyError);

  const { error: profileError } = await supabase
    .from("profiles")
    .update({
      first_name: full.personal.firstName,
      last_name: full.personal.lastName,
      phone: full.personal.phone,
      company_name: full.company.name,
      company_id: companyData?.id,
    })
    .eq("id", uid);

  if (profileError) fail(profileError);

  return fetchFullClientProfile(uid);
}

export async function saveClientProfileSection<K extends keyof FullClientProfile>(
  uid: string,
  sectionKey: K,
  sectionData: FullClientProfile[K],
): Promise<FullClientProfile> {
  const current = await fetchFullClientProfile(uid);
  const updated: FullClientProfile = {
    ...current,
    [sectionKey]: {
      ...current[sectionKey],
      ...sectionData,
    },
  };
  return saveFullClientProfile(uid, updated);
}

export async function fetchProjects(uid: string): Promise<Project[]> {
  const { data, error } = await getSupabaseClient()
    .from("projects")
    .select("*")
    .eq("owner_id", uid)
    .order("updated_at", { ascending: false });
  if (error) fail(error);
  return (data ?? []).map(mapProject);
}

export async function fetchProject(id: string): Promise<Project | null> {
  const { data, error } = await getSupabaseClient()
    .from("projects")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error) fail(error);
  return data ? mapProject(data) : null;
}

export async function fetchProjectFiles(projectId: string): Promise<ProjectFile[]> {
  const { data, error } = await getSupabaseClient()
    .from("project_files")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false });
  if (error) fail(error);
  return (data ?? []).map(mapFile);
}

export async function fetchActivity(uid: string, limit = 8): Promise<Activity[]> {
  const { data, error } = await getSupabaseClient()
    .from("activity")
    .select("*")
    .eq("owner_id", uid)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) fail(error);
  return (data ?? []).map(mapActivity);
}

export async function fetchProjectActivity(
  projectId: string,
  limit = 8,
): Promise<Activity[]> {
  const { data, error } = await getSupabaseClient()
    .from("activity")
    .select("*")
    .eq("project_id", projectId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) fail(error);
  return (data ?? []).map(mapActivity);
}

export async function fetchWorld(projectId: string): Promise<World | null> {
  const { data, error } = await getSupabaseClient()
    .from("worlds")
    .select("*")
    .eq("project_id", projectId)
    .maybeSingle();
  if (error) fail(error);
  return data ? mapWorld(data) : null;
}

export async function fetchAnalytics(projectId: string): Promise<AnalyticsRow[]> {
  const { data, error } = await getSupabaseClient()
    .from("project_analytics")
    .select("*")
    .eq("project_id", projectId)
    .order("recorded_on", { ascending: true });
  if (error) fail(error);
  return (data ?? []).map(mapAnalytics);
}

export async function countWorlds(): Promise<number> {
  const { count, error } = await getSupabaseClient()
    .from("worlds")
    .select("id", { count: "exact" })
    .eq("status", "ready")
    .limit(1);
  if (error) fail(error);
  return count ?? 0;
}

export async function countPlanFiles(): Promise<number> {
  const { count, error } = await getSupabaseClient()
    .from("project_files")
    .select("id", { count: "exact" })
    .eq("kind", "plan")
    .limit(1);
  if (error) fail(error);
  return count ?? 0;
}

export async function createDraftProject(
  uid: string,
  companyId: string | null,
  input: ProjectDraftInput,
): Promise<string> {
  const { data, error } = await getSupabaseClient()
    .from("projects")
    .insert({
      owner_id: uid,
      company_id: companyId,
      name: input.name.trim(),
      developer: input.developer.trim(),
      location: input.location.trim(),
      type: input.type,
      development_stage: input.developmentStage,
      plan_width_meters: input.planWidthMeters,
      plan_length_meters: input.planLengthMeters,
      furnishing_style: input.furnishingStyle,
      status: "DRAFT",
    })
    .select("id")
    .single();
  if (error) fail(error);
  if (!data) throw new Error("The project could not be created.");
  return String(data.id);
}

export async function updateDraftProject(
  id: string,
  patch: ProjectDraftPatch,
): Promise<void> {
  const payload: Record<string, unknown> = {};
  if (patch.name !== undefined) payload.name = patch.name.trim();
  if (patch.developer !== undefined) payload.developer = patch.developer.trim();
  if (patch.location !== undefined) payload.location = patch.location.trim();
  if (patch.type !== undefined) payload.type = patch.type;
  if (patch.developmentStage !== undefined) payload.development_stage = patch.developmentStage;
  if (patch.buildings !== undefined) payload.buildings = patch.buildings;
  if (patch.floors !== undefined) payload.floors = patch.floors;
  if (patch.units !== undefined) payload.units = patch.units;
  if (patch.unitTypes !== undefined) payload.unit_types = patch.unitTypes;
  if (patch.interiorStyle !== undefined) payload.interior_style = patch.interiorStyle;
  if (patch.exteriorStyle !== undefined) payload.exterior_style = patch.exteriorStyle;
  if (patch.planWidthMeters !== undefined) payload.plan_width_meters = patch.planWidthMeters;
  if (patch.planLengthMeters !== undefined) payload.plan_length_meters = patch.planLengthMeters;
  if (patch.furnishingStyle !== undefined) payload.furnishing_style = patch.furnishingStyle;
  if (patch.materials !== undefined) payload.materials = patch.materials;
  if (patch.landscape !== undefined) payload.landscape = patch.landscape;
  if (patch.lighting !== undefined) payload.lighting = patch.lighting;
  if (patch.referenceProjects !== undefined) payload.reference_projects = patch.referenceProjects;
  if (patch.visualizationScope !== undefined) payload.visualization_scope = patch.visualizationScope;
  if (patch.coverPath !== undefined) payload.cover_path = patch.coverPath;
  if (Object.keys(payload).length === 0) return;

  const { error } = await getSupabaseClient().from("projects").update(payload).eq("id", id);
  if (error) fail(error);
}

export async function uploadProjectFile(
  uid: string,
  project: Project,
  file: File,
  category: FileCategory,
): Promise<ProjectFile> {
  const supabase = getSupabaseClient();
  const uploaded = await uploadProjectObject(project.id, category, file);
  const kind = PLAN_CATEGORIES.includes(category) ? "plan" : "file";
  const { data, error } = await supabase
    .from("project_files")
    .insert({
      project_id: project.id,
      name: file.name,
      storage_path: uploaded.path,
      size_bytes: file.size,
      kind,
      category,
      uploaded_by: uid,
      mime_type: file.type,
    })
    .select("*")
    .single();
  if (error) {
    console.error("[files] project_files insert rejected", { projectId: project.id, error });
    await deleteProjectObject(uploaded.path).catch(() => {});
    throw new Error(`Recording the plan failed: ${error.message ?? "unknown reason"}`);
  }

  await logActivity(
    uid,
    project.id,
    project.name,
    `${FILE_CATEGORY_LABELS[category]} file “${file.name}” uploaded`,
    "file_uploaded",
  );

  return mapFile(data);
}

export async function deleteProjectFile(
  uid: string,
  project: Project,
  file: ProjectFile,
): Promise<void> {
  const supabase = getSupabaseClient();
  await deleteProjectObject(file.path).catch(() => {});
  const { error } = await supabase.from("project_files").delete().eq("id", file.id);
  if (error) fail(error);

  if (project.coverPath === file.path && project.status === "DRAFT") {
    await supabase.from("projects").update({ cover_path: null }).eq("id", project.id);
  }

  await logActivity(
    uid,
    project.id,
    project.name,
    `“${file.name}” removed`,
    "file_removed",
  );
}

export async function setProjectCover(id: string, path: string | null): Promise<void> {
  const { error } = await getSupabaseClient()
    .from("projects")
    .update({ cover_path: path })
    .eq("id", id);
  if (error) fail(error);
}

/** Stores a frame of the finished world as the project's card image. */
export async function saveProjectCover(id: string, blob: Blob): Promise<void> {
  const { path } = await uploadProjectCover(id, blob);
  await setProjectCover(id, path);
}

export async function logActivity(
  ownerId: string,
  projectId: string,
  projectName: string,
  message: string,
  eventType = "general",
): Promise<void> {
  await getSupabaseClient().from("activity").insert({
    owner_id: ownerId,
    project_id: projectId,
    project_name: projectName,
    message,
    event_type: eventType,
    actor_id: ownerId,
  });
}

export async function getSignedUrls(paths: string[]): Promise<Record<string, string>> {
  return createFileSignedUrls(paths);
}

export interface DashboardData {
  projects: Project[];
  activity: Activity[];
  worlds: number;
  plans: number;
  newProjectsThisMonth: number;
  processingCount: number;
  activeProject: Project | null;
  activeFiles: ProjectFile[];
  activeWorld: World | null;
}

export async function fetchDashboard(uid: string): Promise<DashboardData> {
  const [projects, activity, worlds, plans] = await Promise.all([
    fetchProjects(uid),
    fetchActivity(uid, 8),
    countWorlds(),
    countPlanFiles(),
  ]);

  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);

  const activeStatuses: ProjectStatus[] = [
    "PROCESSING",
    "INTERNAL_REVIEW",
    "CLIENT_REVIEW",
    "REVIEWING",
    "ASSETS_RECEIVED",
    "SUBMITTED",
  ];
  const activeProject =
    projects.find((project) => activeStatuses.includes(project.status)) ??
    projects.find((project) => project.status !== "COMPLETED") ??
    projects[0] ??
    null;

  let activeFiles: ProjectFile[] = [];
  let activeWorld: World | null = null;
  if (activeProject) {
    const [files, world] = await Promise.all([
      fetchProjectFiles(activeProject.id).catch(() => []),
      fetchWorld(activeProject.id).catch(() => null),
    ]);
    activeFiles = files;
    activeWorld = world;
  }

  return {
    projects,
    activity,
    worlds,
    plans,
    newProjectsThisMonth: projects.filter(
      (project) => project.createdAt && project.createdAt >= monthStart,
    ).length,
    processingCount: projects.filter((project) => ["REVIEWING", "ASSETS_RECEIVED", "PROCESSING", "INTERNAL_REVIEW"].includes(project.status)).length,
    activeProject,
    activeFiles,
    activeWorld,
  };
}
