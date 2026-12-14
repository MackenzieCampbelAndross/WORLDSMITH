import catalogueJson from "../../public/catalogue.json";

/**
 * The furniture & finish catalogue is generated from the reconstruction engine
 * (`propertyai/floor_plan_reconstruction/export_catalogue.py`). Only products in
 * this file are rendered by the engine, so the portal and /ops must never offer
 * anything else.
 */
export interface CatalogueAsset {
  assetId: string;
  /** Stable product code; derived by the engine so it never changes on repricing. */
  sku?: string | null;
  label: string;
  category: string;
  description?: string;
  sizeM: [number, number, number];
  collision: boolean;
  source: string;
  manufacturer?: string | null;
  /** Null until Creston's approved price list is configured. */
  priceMinor?: number | null;
  priceStatus?: "unconfigured" | "quoted" | "invoiced";
  variants?: Array<Record<string, unknown>>;
  materials?: string[];
  imageUrl?: string | null;
  modelUrl?: string | null;
}

export interface FinishPreset {
  id: string;
  label: string;
  style: string;
  style_label: string;
  variant: number;
  description: string;
  swatches: Record<string, string>;
  materials: Record<string, Record<string, unknown>>;
}

export interface Catalogue {
  schemaVersion: number;
  engineVersion: string;
  generatedAt: string;
  units: string;
  styles: { id: string; label: string }[];
  finishes: FinishPreset[];
  roomTypes: { id: string; label: string; furnishable: boolean }[];
  categories: string[];
  assets: CatalogueAsset[];
  placementRules: Record<string, unknown>;
}

export const CATALOGUE = catalogueJson as unknown as Catalogue;

export const FINISH_PRESETS = CATALOGUE.finishes;

export function finishPreset(id: string | null | undefined): FinishPreset | null {
  if (!id) return null;
  return FINISH_PRESETS.find((preset) => preset.id === id) ?? null;
}

/** True for furniture whose top surface can hold tabletop items (TVs, lamps, decor). */
export function isSupportSurfaceAsset(assetId: string): boolean {
  return /(table|desk|console|tv_stand|stand|counter|nightstand|sideboard)/i.test(assetId);
}

/** True for items that can be placed on top of a table, desk, or console. */
export function isStackableAsset(assetId: string): boolean {
  return /^(tv|bed_lamp|plant|vase|monitor|laptop|clock|lamp)/i.test(assetId) ||
    /(table_lamp|bed_lamp|tv|plant|decor)/i.test(assetId);
}

export function catalogueAssetsForCategory(category: string): CatalogueAsset[] {
  return CATALOGUE.assets.filter((asset) => asset.category === category);
}

/** A stable, human-readable summary of the catalogue for UI subtitles. */
export function catalogueSummary(): string {
  return `${CATALOGUE.assets.length} products · ${CATALOGUE.categories.length} categories · ${FINISH_PRESETS.length} finishes`;
}
