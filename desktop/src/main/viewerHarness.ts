import { BrowserWindow } from "electron";
import { createReadStream, promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";

/**
 * Runs the reference viewer harness (harness.html) in a hidden window on this
 * machine's GPU, against the optimised GLB. Writes thumbnail.webp and
 * regression.png and returns the viewer metrics for the quality gate.
 */
export interface ViewerMetrics {
  ok: boolean;
  message?: string;
  gpu: string;
  softwareRenderer: boolean;
  fps: number | null;
  frameMsP95: number | null;
  maxDrawCalls: number;
  maxTriangles: number;
  textureMemoryBytes: number;
  loadMs: number;
  lightmaps: number;
  views: Array<{ id: string; room: number; drawCalls: number; triangles: number; meanRgb: number[]; tile: number[] }>;
  sheetTile: [number, number, number];
}

export function dataUrlBytes(url: string): Buffer {
  const comma = url.indexOf(",");
  return Buffer.from(url.slice(comma + 1), "base64");
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".glb": "model/gltf-binary",
};

async function startHarnessServer(harnessHtml: string, glbPath: string): Promise<{ port: number; close: () => Promise<void> }> {
  const root = path.resolve(path.dirname(harnessHtml));
  const entry = path.basename(harnessHtml);
  const server = http.createServer(async (req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname === "/scene.glb") {
      try {
        const stat = await fs.stat(glbPath);
        res.writeHead(200, { "Content-Type": "model/gltf-binary", "Content-Length": stat.size, "Cache-Control": "no-store" });
        createReadStream(glbPath).pipe(res);
      } catch {
        res.writeHead(404).end();
      }
      return;
    }
    const rel = pathname === "/" ? entry : pathname.replace(/^\/+/, "");
    const resolved = path.resolve(root, rel);
    if (!resolved.startsWith(root + path.sep) && resolved !== path.join(root, entry)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const data = await fs.readFile(resolved);
      const ext = path.extname(resolved).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] ?? "application/octet-stream", "Cache-Control": "no-store" });
      res.end(data);
    } catch {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export async function runViewerHarness(harnessHtml: string, glbPath: string, outDir: string, timeoutMs = 180_000): Promise<ViewerMetrics> {
  // Serve the harness and GLB over loopback HTTP rather than file:// so
  // <script type="module" crossorigin> and GLTFLoader fetch() never hit
  // Chromium's file:// null-origin CORS block.
  const srv = await startHarnessServer(harnessHtml, glbPath);
  // Keep show: true + opacity: 0 on Windows so Chromium runs the real VSync
  // compositor (requestAnimationFrame) at 60 Hz instead of 1 Hz occluded throttle.
  const win = new BrowserWindow({
    show: true,
    opacity: 0,
    skipTaskbar: true,
    focusable: false,
    frame: false,
    width: 1280,
    height: 720,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false },
  });
  try {
    await win.loadURL(`http://127.0.0.1:${srv.port}/harness.html?glb=${encodeURIComponent("/scene.glb")}`);
    const deadline = Date.now() + timeoutMs;
    let result: (ViewerMetrics & { thumbnail?: string; regression?: string }) | null = null;
    while (Date.now() < deadline) {
      result = await win.webContents.executeJavaScript("window.__HARNESS_RESULT ?? null");
      if (result) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!result) throw new Error("Viewer harness timed out.");
    if (!result.ok) throw new Error(`Viewer harness: ${result.message}`);
    if (result.thumbnail) await fs.writeFile(path.join(outDir, "thumbnail.webp"), dataUrlBytes(result.thumbnail));
    if (result.regression) await fs.writeFile(path.join(outDir, "regression.png"), dataUrlBytes(result.regression));
    const { thumbnail: _t, regression: _r, ...metrics } = result;
    await fs.writeFile(path.join(outDir, "viewer_metrics.json"), JSON.stringify(metrics, null, 2));
    return metrics;
  } finally {
    win.destroy();
    await srv.close();
  }
}
