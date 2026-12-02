import { jsonNoStore } from "@/lib/serverAuth";

/**
 * Version policy for the Electron admin app. An app older than
 * DESKTOP_MIN_VERSION refuses to claim jobs until it is updated. Public on
 * purpose: it carries no data, and the app checks it before sign-in finishes.
 */
export function GET() {
  const valid = (v: string | undefined) => (v && /^\d+\.\d+\.\d+$/.test(v.trim()) ? v.trim() : undefined);
  return jsonNoStore({
    minimumVersion: valid(process.env.DESKTOP_MIN_VERSION) ?? "0.1.0",
    latestVersion: valid(process.env.DESKTOP_LATEST_VERSION),
    downloadUrl: process.env.DESKTOP_DOWNLOAD_URL?.trim() || undefined,
  });
}
