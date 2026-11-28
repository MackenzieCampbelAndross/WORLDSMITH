import * as THREE from "three";

export interface VellumUnrollSim {
  geometry: THREE.BufferGeometry;
  rollMesh: THREE.Mesh;
  step: (dt: number, elapsed: number) => void;
  reset: () => void;
  dispose: () => void;
}

/**
 * Smooth, glitch-free physical vellum unroll simulation:
 * - C2-continuous tangent fillet into a separate high-res shrinking roll cylinder
 *   (zero polygon-snapping or normal-popping glitches).
 * - Dramatic visible radius shrink from R0 = 1.65 down to R_core = 0.14.
 * - Organic stick-slip rolling cadence + diagonal left/right skew.
 * - Persistent multi-frequency paper "shrinks" (subtle buckles, diagonal tension
 *   creases, and edge curl) that catch raking studio light realistically.
 */
export function createVellumUnrollSim(
  vellumMaterial: THREE.Material,
  width = 44,
  zStart = -10.5,
  zEnd = 9.4,
  segX = 88,
  segZ = 180,
): VellumUnrollSim {
  const depth = zEnd - zStart;
  const centerZ = (zStart + zEnd) * 0.5;

  const geometry = new THREE.PlaneGeometry(width, depth, segX, segZ);
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, 0, centerZ);

  const posAttr = geometry.attributes.position as THREE.BufferAttribute;
  const restPositions = new Float32Array(posAttr.array.length);
  restPositions.set(posAttr.array);

  // Separate high-res roll cylinder for glitch-free shading & dramatic shrink
  const rollGeo = new THREE.CylinderGeometry(1, 1, width + 0.2, 48, 1, false);
  rollGeo.rotateZ(Math.PI / 2);
  const rollMesh = new THREE.Mesh(rollGeo, vellumMaterial);
  rollMesh.castShadow = true;
  rollMesh.receiveShadow = true;

  const R0 = 1.65;
  const R_CORE = 0.14;
  const DURATION = 2.6;

  // Pseudo-random static paper imperfection field (persistent creases/buckles)
  const wrinkleAt = (u: number, vNorm: number) => {
    const w1 = Math.sin(u * 7.3 + vNorm * 5.1) * Math.cos(u * 3.7 - vNorm * 4.2);
    const w2 = Math.sin(u * 13.5 - vNorm * 9.4 + 1.2) * 0.45;
    const w3 = Math.cos(u * 21.0 + vNorm * 14.0) * 0.2;
    return w1 * 0.065 + w2 * 0.035 + w3 * 0.015;
  };

  const reset = () => {
    rollMesh.visible = true;
  };

  const step = (_dt: number, elapsed: number) => {
    const raw = THREE.MathUtils.clamp(elapsed / DURATION, 0, 1);

    // Organic stick-slip + gravity-momentum curve (slight catch, surge, soft settle)
    const baseEase = 1 - Math.pow(1 - raw, 2.25);
    const stickSlip =
      Math.sin(raw * Math.PI * 3.0) * 0.028 * (1 - raw) * Math.sin(raw * Math.PI);
    const progress = THREE.MathUtils.clamp(baseEase + stickSlip, 0, 1);

    // Dramatic visible shrink via conservation of paper area
    const remaining = Math.max(0, 1 - progress);
    const radius = Math.sqrt(
      R_CORE * R_CORE + remaining * (R0 * R0 - R_CORE * R_CORE),
    );

    const baseFrontZ = THREE.MathUtils.lerp(zStart, zEnd, progress);
    const postTime = Math.max(0, elapsed - DURATION);
    const settleDecay = Math.exp(-postTime * 2.8);
    const activeMotion = (1 - Math.pow(progress, 3)) * 0.9 + settleDecay * 0.15;

    // Position & shrink the physical roll cylinder (with subtle uneven tilt!)
    if (progress < 0.996) {
      rollMesh.visible = true;
      const skewTilt = Math.sin(progress * Math.PI) * 0.022;
      rollMesh.position.set(0, radius + 0.025, baseFrontZ);
      rollMesh.scale.set(1, radius, radius);
      rollMesh.rotation.y = skewTilt;
      rollMesh.rotation.x = progress * Math.PI * 7.5;
    } else {
      rollMesh.visible = false;
    }

    for (let i = 0; i < posAttr.count; i++) {
      const rx = restPositions[i * 3];
      const rz = restPositions[i * 3 + 2];

      const u = rx / (width * 0.5); // -1 .. +1
      const vNorm = (rz - zStart) / depth; // 0 .. 1

      // Noticeable natural left/right skew as the roll unspools unevenly
      const skewZ =
        Math.sin(progress * Math.PI) * (0.65 * u + 0.18 * Math.sin(u * 2.4 + 0.5));
      const frontZ = baseFrontZ + skewZ;

      let y = 0.022;
      let z = rz;

      if (rz >= frontZ) {
        // Tuck cleanly inside the roll cylinder without collapsing/inverting triangles
        const over = rz - frontZ;
        const tuck = Math.min(over, radius * 0.65);
        z = frontZ + tuck * 0.45;
        y = 0.022 + tuck * 0.55;
      } else {
        const distBehind = frontZ - rz;

        // C2 smooth tangent peel lift off the roll
        const peel = Math.exp(-distBehind * 0.85) * radius * 0.28;

        // Traveling air-cushion wave behind the moving roll
        const airWave =
          Math.sin(distBehind * 0.78 - elapsed * 5.8 + u * 1.1) *
          0.13 *
          activeMotion *
          Math.min(1, distBehind * 0.3);

        // Organic paper "shrinks" / micro-buckles & tension creases
        const staticShrink = wrinkleAt(u, vNorm) * (0.45 + 0.55 * activeMotion);
        const edgeCurl =
          Math.pow(Math.abs(u), 2.4) * (0.08 + 0.18 * activeMotion);

        y = 0.022 + peel + Math.max(0, airWave) + Math.max(0, staticShrink) + edgeCurl;
      }

      posAttr.setXYZ(i, rx, y, z);
    }

    posAttr.needsUpdate = true;
    geometry.computeVertexNormals();
  };

  const dispose = () => {
    geometry.dispose();
    rollGeo.dispose();
  };

  return { geometry, rollMesh, step, reset, dispose };
}
