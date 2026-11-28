import * as THREE from "three";
import { createVellumPlanTexture, createWoodTableTexture } from "./textures";

export interface VellumTableRig {
  group: THREE.Group;
  update: (introProgress: number, scrollProgress: number, elapsed: number) => void;
  dispose: () => void;
}

// Sized to completely cover the viewport edge-to-edge on standard & ultrawide screens
const SHEET_W = 44;
const SHEET_D = 33; // z from -16.5 (top) to +16.5 (bottom)
const SEG_X = 64;
const SEG_Z = 96;

/**
 * Creates the brown wooden drafting table + physics-driven drafting vellum
 * that unrolls from the very top of the screen edge-to-edge, shrinking its
 * roll radius naturally as it settles to cover 100% of the viewport.
 */
export function createVellumTableRig(): VellumTableRig {
  const group = new THREE.Group();

  // 1. Brown Wooden Drafting Table (visible ahead of the unrolling vellum)
  const woodTex = createWoodTableTexture();
  const tableGeo = new THREE.PlaneGeometry(110, 86);
  tableGeo.rotateX(-Math.PI / 2);
  const tableMat = new THREE.MeshStandardMaterial({
    map: woodTex,
    roughness: 0.68,
    metalness: 0.06,
    transparent: true,
    opacity: 1,
  });
  const tableMesh = new THREE.Mesh(tableGeo, tableMat);
  tableMesh.position.y = -0.02;
  tableMesh.receiveShadow = true;
  group.add(tableMesh);

  // 2. Drafting Vellum Sheet (deformable vertex mesh)
  const vellumTex = createVellumPlanTexture();
  const sheetGeo = new THREE.PlaneGeometry(SHEET_W, SHEET_D, SEG_X, SEG_Z);
  sheetGeo.rotateX(-Math.PI / 2);

  const posAttr = sheetGeo.attributes.position as THREE.BufferAttribute;
  const restPositions = new Float32Array(posAttr.array.length);
  restPositions.set(posAttr.array);

  const sheetMat = new THREE.MeshStandardMaterial({
    map: vellumTex,
    roughness: 0.88,
    metalness: 0.01,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.99,
  });

  const sheetMesh = new THREE.Mesh(sheetGeo, sheetMat);
  sheetMesh.castShadow = true;
  sheetMesh.receiveShadow = true;
  group.add(sheetMesh);

  // 3. Shrinking Vellum Roll Cylinder at the unrolling front
  const rollGeo = new THREE.CylinderGeometry(1, 1, SHEET_W, 40, 1, false);
  rollGeo.rotateZ(Math.PI / 2);
  const rollMat = new THREE.MeshStandardMaterial({
    color: 0xe8e0cf,
    roughness: 0.75,
    metalness: 0.02,
    transparent: true,
    opacity: 0.98,
  });
  const rollMesh = new THREE.Mesh(rollGeo, rollMat);
  rollMesh.castShadow = true;
  rollMesh.receiveShadow = true;
  group.add(rollMesh);

  const update = (introProgress: number, scrollProgress: number, elapsed: number) => {
    const p = THREE.MathUtils.clamp(introProgress, 0, 1);
    const ease = 1 - Math.pow(1 - p, 2.4);

    // Visible Z span at y=0 (fov 40, cam y=20.5) is [-7.46, +7.46].
    // Start just above the top edge of the screen (-9.2) and unroll past the bottom (+9.2)
    // so it falls like a projection screen covering the entire stage edge-to-edge.
    const zStart = -9.2;
    const zEnd = 9.2;
    const frontZ = THREE.MathUtils.lerp(zStart, zEnd, ease);

    const remainingFrac = Math.max(0, 1 - ease);
    const radius = THREE.MathUtils.lerp(0.18, 1.05, Math.sqrt(remainingFrac));

    if (p < 0.995) {
      rollMesh.visible = true;
      rollMesh.position.set(0, radius + 0.02, frontZ);
      rollMesh.scale.set(1, radius, radius);
      rollMesh.rotation.x = ease * Math.PI * 6.0;
      rollMat.opacity = remainingFrac < 0.08 ? (remainingFrac / 0.08) * 0.98 : 0.98;
    } else {
      rollMesh.visible = false;
    }

    const settleAmp = Math.pow(Math.max(0, 1 - p), 1.4);
    const flutterPhase = elapsed * 5.8;

    for (let i = 0; i < posAttr.count; i++) {
      const rx = restPositions[i * 3];
      const rz = restPositions[i * 3 + 2];

      const x = rx;
      let y = 0.02;
      let z = rz;

      if (rz > frontZ) {
        const arcDist = rz - frontZ;
        const theta = Math.min(arcDist / Math.max(radius, 0.18), Math.PI * 2.2);
        z = frontZ + Math.sin(theta) * radius;
        y = 0.02 + radius * (1 - Math.cos(theta));
      } else {
        const distBehind = frontZ - rz;
        const liftZone = Math.exp(-distBehind * 0.55) * radius * 0.5;
        const wave =
          Math.sin(distBehind * 0.95 - flutterPhase) *
          0.2 *
          settleAmp *
          Math.min(1, distBehind * 0.25);
        y = 0.02 + liftZone + Math.max(0, wave);
      }

      posAttr.setXYZ(i, x, y, z);
    }

    posAttr.needsUpdate = true;
    sheetGeo.computeVertexNormals();

    // Fade out wooden table & vellum smoothly as the full outdoor estate takes over (55% -> 76% scroll)
    const worldFade = THREE.MathUtils.smoothstep(scrollProgress, 0.55, 0.76);
    const tableOpacity = 1 - worldFade;
    tableMat.opacity = tableOpacity;
    sheetMat.opacity = 0.99 * tableOpacity;

    const showRig = tableOpacity > 0.01;
    tableMesh.visible = showRig;
    sheetMesh.visible = showRig;
  };

  const dispose = () => {
    woodTex.dispose();
    vellumTex.dispose();
    tableGeo.dispose();
    tableMat.dispose();
    sheetGeo.dispose();
    sheetMat.dispose();
    rollGeo.dispose();
    rollMat.dispose();
  };

  return { group, update, dispose };
}
