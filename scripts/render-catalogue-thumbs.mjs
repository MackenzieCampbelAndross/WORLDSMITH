import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("C:/Users/Mackenzie Campbel/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright");

const ROOT = process.cwd();
const PUBLIC_DIR = path.join(ROOT, "public");
const MODELS_DIR = path.join(PUBLIC_DIR, "catalogue", "models");
const THUMBS_DIR = path.join(PUBLIC_DIR, "catalogue", "thumbs");
const CATALOGUE_PATH = path.join(PUBLIC_DIR, "catalogue.json");

fs.mkdirSync(THUMBS_DIR, { recursive: true });

const MIME = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".mjs": "application/javascript",
  ".json": "application/json",
  ".glb": "model/gltf-binary",
  ".png": "image/png",
};

const html = `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin:0;background:#f4f5f6;">
<canvas id="c" width="320" height="260"></canvas>
<script type="importmap">
{
  "imports": {
    "three": "/three/build/three.module.js",
    "three/addons/": "/three/examples/jsm/"
  }
}
</script>
<script type="module">
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";

const canvas = document.getElementById("c");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
renderer.setSize(320, 260, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.AgXToneMapping ?? THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.setClearColor(0xf3f4f6, 1);

const scene = new THREE.Scene();
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

const hemi = new THREE.HemisphereLight(0xffffff, 0xe5e7eb, 0.9);
scene.add(hemi);
const key = new THREE.DirectionalLight(0xfffaf0, 1.4);
key.position.set(3, 5, 4);
scene.add(key);
const fill = new THREE.DirectionalLight(0xeef6ff, 0.55);
fill.position.set(-4, 2, -2);
scene.add(fill);

const camera = new THREE.PerspectiveCamera(34, 320 / 260, 0.05, 100);
const loader = new GLTFLoader();

window.renderGlb = async (url) => {
  const gltf = await loader.loadAsync(url);
  const root = gltf.scene;
  scene.add(root);
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z, 0.25);

  const dist = (maxDim / 2) / Math.tan((34 * Math.PI) / 360) * 1.45;
  camera.position.set(center.x + dist * 0.72, center.y + dist * 0.42, center.z + dist * 0.72);
  camera.lookAt(center);
  camera.updateProjectionMatrix();

  renderer.render(scene, camera);
  const dataUrl = canvas.toDataURL("image/png");
  scene.remove(root);
  return dataUrl;
};
</script>
</body>
</html>`;

const server = http.createServer((req, res) => {
  const urlPath = (req.url || "/").split("?")[0];
  if (urlPath === "/render.html") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end(html);
    return;
  }
  const filePath = urlPath.startsWith("/three/")
    ? path.join(ROOT, "node_modules", "three", urlPath.slice("/three/".length))
    : path.join(PUBLIC_DIR, urlPath);
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;

const browser = await chromium.launch({
  executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  headless: true,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl"],
});
const page = await browser.newPage();
await page.goto(`${baseUrl}/render.html`, { waitUntil: "networkidle" });
await page.waitForFunction(() => typeof window.renderGlb === "function");

const files = fs.readdirSync(MODELS_DIR).filter((f) => f.endsWith(".glb")).sort();
for (const file of files) {
  const assetId = file.replace(/\.glb$/, "");
  const dataUrl = await page.evaluate((u) => window.renderGlb(u), `/catalogue/models/${file}`);
  const base64 = dataUrl.split(",")[1];
  fs.writeFileSync(path.join(THUMBS_DIR, `${assetId}.png`), Buffer.from(base64, "base64"));
}

await browser.close();
server.close();

const catalogue = JSON.parse(fs.readFileSync(CATALOGUE_PATH, "utf8"));
let updated = 0;
for (const asset of catalogue.assets || []) {
  const thumbFile = path.join(THUMBS_DIR, `${asset.assetId}.png`);
  if (fs.existsSync(thumbFile)) {
    asset.imageUrl = `/catalogue/thumbs/${asset.assetId}.png`;
    updated += 1;
  }
}
fs.writeFileSync(CATALOGUE_PATH, `${JSON.stringify(catalogue, null, 2)}\n`, "utf8");
console.log(`Rendered ${files.length} thumbnails; updated ${updated} assets in catalogue.json.`);
