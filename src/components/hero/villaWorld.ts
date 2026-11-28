import * as THREE from "three";
import {
  createCedarMaps,
  createConcreteMaps,
  createTerrainTexture,
  createTravertineMaps,
  createWaterNormalMap,
} from "./textures";

interface AnimatedPart {
  mesh: THREE.Object3D;
  start: number;
  end: number;
  mode: "riseY" | "extendX" | "dropY" | "fade" | "scaleAll";
  targetY?: number;
}

export interface VillaWorldRig {
  group: THREE.Group;
  update: (scrollProgress: number, elapsed: number) => void;
  dispose: () => void;
}

function band(p: number, start: number, end: number): number {
  const t = THREE.MathUtils.clamp((p - start) / Math.max(0.0001, end - start), 0, 1);
  return 1 - Math.pow(1 - t, 3);
}

/**
 * Builds the photorealistic PBR luxury villa + sculpted mountains, estate walls,
 * approach road, and trees aligned 1:1 with the vellum floor plan.
 */
export function createVillaWorldRig(): VillaWorldRig {
  const group = new THREE.Group();
  const parts: AnimatedPart[] = [];
  const disposables: Array<{ dispose: () => void }> = [];

  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  // PBR Textures
  const travertineMaps = createTravertineMaps();
  const concreteMaps = createConcreteMaps();
  const cedarMaps = createCedarMaps();
  const waterNormal = createWaterNormalMap();
  const terrainTex = createTerrainTexture();
  disposables.push(
    travertineMaps.map,
    travertineMaps.bumpMap,
    concreteMaps.map,
    concreteMaps.bumpMap,
    cedarMaps.map,
    cedarMaps.bumpMap,
    waterNormal,
    terrainTex,
  );

  // PBR Materials
  const travertineMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: travertineMaps.map,
      bumpMap: travertineMaps.bumpMap,
      bumpScale: 0.035,
      roughness: 0.72,
      metalness: 0.04,
    }),
  );
  const concreteWallMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: concreteMaps.map,
      bumpMap: concreteMaps.bumpMap,
      bumpScale: 0.025,
      roughness: 0.68,
      metalness: 0.04,
    }),
  );
  const limestoneFeatureMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: travertineMaps.map,
      bumpMap: travertineMaps.bumpMap,
      bumpScale: 0.055,
      color: 0xc9beaa,
      roughness: 0.82,
      metalness: 0.04,
    }),
  );
  const bronzeFrameMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x221f1c,
      roughness: 0.28,
      metalness: 0.82,
      envMapIntensity: 1.4,
    }),
  );
  const cedarWoodMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: cedarMaps.map,
      bumpMap: cedarMaps.bumpMap,
      bumpScale: 0.03,
      roughness: 0.58,
      metalness: 0.04,
    }),
  );
  const glassMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0xd8ebe7,
      roughness: 0.04,
      metalness: 0.08,
      transmission: 0.72,
      transparent: true,
      opacity: 0.52,
      ior: 1.52,
      reflectivity: 0.95,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      envMapIntensity: 1.8,
    }),
  );
  const poolWaterMat = trackMat(
    new THREE.MeshPhysicalMaterial({
      color: 0x1e6b6d,
      roughness: 0.06,
      metalness: 0.12,
      normalMap: waterNormal,
      normalScale: new THREE.Vector2(0.35, 0.35),
      clearcoat: 1.0,
      clearcoatRoughness: 0.04,
      transparent: true,
      opacity: 0.88,
      envMapIntensity: 1.6,
    }),
  );
  const warmGlowMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0xffdca8,
      emissive: 0xffb35c,
      emissiveIntensity: 0,
      roughness: 0.35,
    }),
  );

  const addWallBox = (
    w: number,
    h: number,
    d: number,
    x: number,
    baseY: number,
    z: number,
    mat: THREE.Material,
    start: number,
    end: number,
    mode: AnimatedPart["mode"] = "riseY",
  ) => {
    const geo = trackGeo(new THREE.BoxGeometry(w, h, d));
    if (mode === "riseY") {
      geo.translate(0, h / 2, 0);
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, baseY, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    parts.push({ mesh, start, end, mode, targetY: baseY });
    return mesh;
  };

  // ============================================================================
  // BEAT 1 (0.02 - 0.14): Terrace Plinth, Steps & Infinity Pool Coping
  // ============================================================================
  addWallBox(14.4, 0.42, 9.6, 0.2, 0, 0.8, travertineMat, 0.02, 0.12);
  addWallBox(1.8, 0.22, 2.6, -7.6, 0, 1.4, travertineMat, 0.05, 0.13);
  addWallBox(1.1, 0.12, 2.6, -8.3, 0, 1.4, travertineMat, 0.06, 0.14);
  addWallBox(7.9, 0.48, 0.25, 2.6, 0, 2.15, limestoneFeatureMat, 0.04, 0.14);
  addWallBox(7.9, 0.48, 0.25, 2.6, 0, 5.05, limestoneFeatureMat, 0.04, 0.14);
  addWallBox(0.25, 0.48, 3.1, -1.25, 0, 3.6, limestoneFeatureMat, 0.04, 0.14);
  addWallBox(0.25, 0.48, 3.1, 6.45, 0, 3.6, limestoneFeatureMat, 0.04, 0.14);

  // ============================================================================
  // BEAT 2 (0.10 - 0.28): Primary Ground Floor Structural Walls & Columns
  // ============================================================================
  const gBase = 0.42;
  const gH = 3.2;
  addWallBox(11.4, gH, 0.38, -1.1, gBase, -3.6, limestoneFeatureMat, 0.1, 0.22);
  addWallBox(0.38, gH, 6.8, -6.8, gBase, -0.2, concreteWallMat, 0.12, 0.24);
  addWallBox(3.6, gH, 0.38, -5.0, gBase, 3.2, concreteWallMat, 0.14, 0.25);
  addWallBox(0.42, gH, 2.8, 4.6, gBase, -2.2, limestoneFeatureMat, 0.15, 0.26);

  const colPositions: Array<[number, number]> = [
    [4.6, 1.8],
    [1.4, 1.8],
    [-2.2, 1.8],
    [4.6, -0.6],
  ];
  colPositions.forEach(([cx, cz], idx) => {
    addWallBox(0.26, gH, 0.26, cx, gBase, cz, bronzeFrameMat, 0.16 + idx * 0.02, 0.27 + idx * 0.01);
  });

  // ============================================================================
  // BEAT 3 (0.24 - 0.40): Interior Partitions, Floating Stairs & Built-ins
  // ============================================================================
  addWallBox(0.22, gH, 5.4, -2.2, gBase, -0.9, concreteWallMat, 0.24, 0.34);
  addWallBox(0.22, gH, 3.2, 1.4, gBase, -2.0, concreteWallMat, 0.26, 0.36);
  for (let s = 0; s < 9; s++) {
    addWallBox(
      0.34,
      0.1,
      1.35,
      -1.85 + s * 0.32,
      gBase + 0.28 + s * 0.34,
      -2.6,
      cedarWoodMat,
      0.28 + s * 0.012,
      0.38 + s * 0.01,
      "scaleAll",
    );
  }
  addWallBox(2.6, 0.92, 1.05, -0.4, gBase, -2.1, limestoneFeatureMat, 0.3, 0.39);
  addWallBox(2.4, 0.76, 1.0, 2.7, gBase, -1.6, cedarWoodMat, 0.32, 0.4);

  // ============================================================================
  // BEAT 4 (0.38 - 0.55): Upper Cantilever Beams & Upper Floor Slab
  // ============================================================================
  const uBase = gBase + gH;
  [-1.6, 0.2, 2.0, 2.9].forEach((bz, i) => {
    addWallBox(7.8, 0.24, 0.22, 1.6, uBase, bz, bronzeFrameMat, 0.38 + i * 0.02, 0.48 + i * 0.015, "extendX");
  });
  addWallBox(8.2, 0.34, 5.1, 1.7, uBase + 0.18, 0.6, concreteWallMat, 0.44, 0.55);
  addWallBox(4.8, 0.3, 5.6, -4.4, uBase + 0.18, -0.8, concreteWallMat, 0.43, 0.54);

  // ============================================================================
  // BEAT 5 (0.52 - 0.68): Upper Pavilion Walls, Mullions & Glass Curtain Walls
  // ============================================================================
  const uWallBase = uBase + 0.5;
  const uH = 2.85;
  addWallBox(7.8, uH, 0.32, 1.6, uWallBase, -1.8, concreteWallMat, 0.52, 0.62);
  addWallBox(0.32, uH, 4.8, -2.2, uWallBase, 0.6, limestoneFeatureMat, 0.53, 0.63);
  addWallBox(0.2, uH, 3.6, 1.8, uWallBase, 0.0, concreteWallMat, 0.55, 0.64);

  for (let mx = -2.0; mx <= 4.6; mx += 1.65) {
    addWallBox(0.08, gH, 0.1, mx, gBase, 1.8, bronzeFrameMat, 0.54, 0.65);
  }
  addWallBox(6.6, gH - 0.12, 0.06, 1.3, gBase + 0.06, 1.8, glassMat, 0.57, 0.67, "fade");
  addWallBox(0.06, gH - 0.12, 2.4, 4.6, gBase + 0.06, 0.6, glassMat, 0.57, 0.67, "fade");

  for (let mx = -2.0; mx <= 5.4; mx += 1.85) {
    addWallBox(0.08, uH, 0.1, mx, uWallBase, 2.95, bronzeFrameMat, 0.58, 0.67);
  }
  addWallBox(7.4, uH - 0.12, 0.06, 1.7, uWallBase + 0.06, 2.95, glassMat, 0.6, 0.69, "fade");
  addWallBox(0.06, uH - 0.12, 4.7, 5.45, uWallBase + 0.06, 0.6, glassMat, 0.6, 0.69, "fade");

  // ============================================================================
  // BEAT 6 (0.64 - 0.78): Roof Overhangs, Cedar Soffits, Pergola & Balustrades
  // ============================================================================
  const roofBase = uWallBase + uH;
  addWallBox(9.4, 0.32, 6.2, 1.8, roofBase, 0.6, concreteWallMat, 0.64, 0.75, "dropY");
  for (let sx = -2.0; sx <= 5.4; sx += 0.45) {
    addWallBox(0.14, 0.08, 4.8, sx, uBase + 0.02, 0.6, cedarWoodMat, 0.66, 0.76, "fade");
  }
  addWallBox(4.4, 0.18, 0.2, -4.4, uWallBase + 0.1, 1.9, bronzeFrameMat, 0.67, 0.76);
  for (let lz = -3.2; lz <= 1.8; lz += 0.48) {
    addWallBox(4.2, 0.12, 0.08, -4.4, uWallBase + 0.2, lz, cedarWoodMat, 0.68, 0.77, "fade");
  }
  addWallBox(4.6, 0.95, 0.05, -4.4, uBase + 0.48, 2.0, glassMat, 0.69, 0.78, "fade");
  addWallBox(4.6, 0.06, 0.08, -4.4, uBase + 1.43, 2.0, bronzeFrameMat, 0.7, 0.78);

  // ============================================================================
  // BEAT 7 (0.74 - 0.88): Pool Water, Warm Interior Glow, Loungers & Trees
  // ============================================================================
  const waterGeo = trackGeo(new THREE.BoxGeometry(7.4, 0.34, 2.7));
  const waterMesh = new THREE.Mesh(waterGeo, poolWaterMat);
  waterMesh.position.set(2.6, 0.25, 3.6);
  waterMesh.receiveShadow = true;
  group.add(waterMesh);
  parts.push({ mesh: waterMesh, start: 0.74, end: 0.84, mode: "fade" });

  const glowStrip1 = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(6.2, 0.08, 2.6)), warmGlowMat);
  glowStrip1.position.set(1.2, gBase + gH - 0.15, -0.5);
  group.add(glowStrip1);
  const glowStrip2 = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(5.8, 0.08, 2.8)), warmGlowMat);
  glowStrip2.position.set(1.7, uWallBase + uH - 0.15, 0.6);
  group.add(glowStrip2);

  const interiorLight1 = new THREE.PointLight(0xffb56b, 0, 16, 1.5);
  interiorLight1.position.set(1.2, 2.2, -0.4);
  group.add(interiorLight1);
  const interiorLight2 = new THREE.PointLight(0xffb56b, 0, 16, 1.5);
  interiorLight2.position.set(2.2, 5.6, 0.8);
  group.add(interiorLight2);

  [-0.2, 1.1].forEach((lx) => {
    addWallBox(0.75, 0.24, 1.95, lx, 0.42, 0.8, travertineMat, 0.78, 0.86, "scaleAll");
  });

  // Sculptural multi-layered Olive / Cypress Trees
  const trunkMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x4b382a, roughness: 0.92 }));
  const foliageMat = trackMat(new THREE.MeshStandardMaterial({ color: 0x3b5436, roughness: 0.86 }));
  const treeCoords: Array<[number, number, number]> = [
    [-8.5, -4.5, 1.2],
    [-9.2, 4.8, 1.0],
    [8.2, -3.8, 1.35],
    [8.9, 1.5, 1.1],
    [7.4, 5.8, 0.95],
    [-5.8, -6.2, 1.15],
  ];
  treeCoords.forEach(([tx, tz, sc], idx) => {
    const tree = new THREE.Group();
    const trunk = new THREE.Mesh(trackGeo(new THREE.CylinderGeometry(0.11, 0.18, 1.8 * sc, 10)), trunkMat);
    trunk.position.y = 0.9 * sc;
    trunk.castShadow = true;
    tree.add(trunk);

    const offsets: Array<[number, number, number, number]> = [
      [0, 2.45 * sc, 0, 1.05 * sc],
      [0.45 * sc, 2.05 * sc, 0.3 * sc, 0.75 * sc],
      [-0.4 * sc, 2.15 * sc, -0.25 * sc, 0.72 * sc],
    ];
    offsets.forEach(([ox, oy, oz, r]) => {
      const c = new THREE.Mesh(trackGeo(new THREE.IcosahedronGeometry(r, 2)), foliageMat);
      c.position.set(ox, oy, oz);
      c.scale.set(1.15, 0.78, 1.1);
      c.castShadow = true;
      c.receiveShadow = true;
      tree.add(c);
    });

    tree.position.set(tx, 0, tz);
    group.add(tree);
    parts.push({ mesh: tree, start: 0.76 + idx * 0.015, end: 0.88, mode: "scaleAll" });
  });

  // ============================================================================
  // BEAT 8 (0.55 - 0.90): Surrounding World — Terrain, Estate Walls, Road & Sculpted Mountains
  // ============================================================================
  const worldGroup = new THREE.Group();
  group.add(worldGroup);

  // Sculpted Terrain & Distant Mountain Range (single continuous high-res displaced mesh!)
  const terrainGeo = trackGeo(new THREE.PlaneGeometry(260, 260, 140, 140));
  terrainGeo.rotateX(-Math.PI / 2);
  const tPos = terrainGeo.attributes.position as THREE.BufferAttribute;
  const tColors = new Float32Array(tPos.count * 3);

  const cGrass = new THREE.Color(0x415237);
  const cSlope = new THREE.Color(0x33422e);
  const cRock = new THREE.Color(0x5b584d);
  const cPeak = new THREE.Color(0x747065);
  const tmpCol = new THREE.Color();

  for (let i = 0; i < tPos.count; i++) {
    const x = tPos.getX(i);
    const z = tPos.getZ(i);
    const distFromVilla = Math.hypot(x, z);

    let y = -0.05;
    // Keep flat around the villa estate (radius < 18)
    if (distFromVilla > 18) {
      const blend = THREE.MathUtils.smoothstep(distFromVilla, 18, 42);
      // Ridged mountain elevation concentrated behind the villa (North & West: z < -15 or x < -20)
      const backWeight =
        THREE.MathUtils.smoothstep(-z, 10, 65) * 0.85 +
        THREE.MathUtils.smoothstep(-x, 16, 70) * 0.65;
      const ridge1 = 1 - Math.abs(Math.sin(x * 0.045 + z * 0.025));
      const ridge2 = 1 - Math.abs(Math.cos(x * 0.08 - z * 0.065));
      const detail = Math.sin(x * 0.16) * Math.cos(z * 0.14) * 1.4;
      const mountainH = (ridge1 * 22 + ridge2 * 13 + detail) * backWeight;
      const rollingHills = (Math.sin(x * 0.06) * Math.cos(z * 0.06) + 1) * 1.3;
      y += blend * (rollingHills + mountainH);
    }

    tPos.setY(i, y);

    if (y < 2.5) {
      tmpCol.copy(cGrass);
    } else if (y < 10) {
      tmpCol.lerpColors(cGrass, cSlope, (y - 2.5) / 7.5);
    } else if (y < 20) {
      tmpCol.lerpColors(cSlope, cRock, (y - 10) / 10);
    } else {
      tmpCol.lerpColors(cRock, cPeak, Math.min(1, (y - 20) / 12));
    }
    tColors[i * 3] = tmpCol.r;
    tColors[i * 3 + 1] = tmpCol.g;
    tColors[i * 3 + 2] = tmpCol.b;
  }
  terrainGeo.setAttribute("color", new THREE.BufferAttribute(tColors, 3));
  terrainGeo.computeVertexNormals();

  const terrainMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: terrainTex,
      vertexColors: true,
      roughness: 0.94,
      metalness: 0.02,
      transparent: true,
      opacity: 0,
    }),
  );
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  worldGroup.add(terrainMesh);

  // Approach Road & Motor Court
  const roadMat = trackMat(
    new THREE.MeshStandardMaterial({
      color: 0x3b3c39,
      bumpMap: concreteMaps.bumpMap,
      bumpScale: 0.02,
      roughness: 0.86,
      metalness: 0.04,
      transparent: true,
      opacity: 0,
    }),
  );
  const roadMain = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(64, 0.06, 4.4)), roadMat);
  roadMain.position.set(-16, 0.0, 9.8);
  roadMain.receiveShadow = true;
  worldGroup.add(roadMain);

  const motorCourt = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(9.2, 0.07, 6.2)), roadMat);
  motorCourt.position.set(-7.6, 0.01, 6.2);
  motorCourt.receiveShadow = true;
  worldGroup.add(motorCourt);

  // Estate Perimeter Stone Walls
  const estateWallMat = trackMat(
    new THREE.MeshStandardMaterial({
      map: travertineMaps.map,
      bumpMap: travertineMaps.bumpMap,
      bumpScale: 0.04,
      color: 0xbcb19d,
      roughness: 0.85,
      transparent: true,
      opacity: 0,
    }),
  );
  const addPerimeterWall = (w: number, h: number, d: number, x: number, z: number) => {
    const m = new THREE.Mesh(trackGeo(new THREE.BoxGeometry(w, h, d)), estateWallMat);
    m.position.set(x, h / 2, z);
    m.castShadow = true;
    m.receiveShadow = true;
    worldGroup.add(m);
  };
  addPerimeterWall(26, 1.5, 0.45, 0, -9.2);
  addPerimeterWall(0.45, 1.5, 18.4, 13.0, 0);
  addPerimeterWall(0.45, 1.5, 16.0, -13.0, -1.2);
  addPerimeterWall(17.0, 1.2, 0.45, 4.5, 9.2);

  // ============================================================================
  // UPDATE LOOP
  // ============================================================================
  const update = (scrollProgress: number, elapsed: number) => {
    const p = THREE.MathUtils.clamp(scrollProgress, 0, 1);

    // Strictly hide all 3D villa geometry while resting on the unrolled vellum
    if (p <= 0.015) {
      group.visible = false;
      return;
    }
    group.visible = true;

    for (const part of parts) {
      const k = band(p, part.start, part.end);
      if (k <= 0.001) {
        part.mesh.visible = false;
        continue;
      }
      part.mesh.visible = true;

      if (part.mode === "riseY") {
        part.mesh.scale.set(1, k, 1);
      } else if (part.mode === "extendX") {
        part.mesh.scale.set(k, 1, 1);
      } else if (part.mode === "dropY") {
        part.mesh.position.y = (part.targetY ?? 0) + (1 - k) * 1.4;
        part.mesh.scale.set(1, k, 1);
      } else if (part.mode === "scaleAll") {
        part.mesh.scale.setScalar(k);
      } else if (part.mode === "fade") {
        part.mesh.scale.set(1, 0.92 + 0.08 * k, 1);
      }
    }

    const glassK = band(p, 0.57, 0.69);
    glassMat.opacity = 0.52 * glassK;

    const waterK = band(p, 0.74, 0.84);
    poolWaterMat.opacity = 0.88 * waterK;
    waterNormal.offset.set(elapsed * 0.025, elapsed * 0.018);

    const glowK = band(p, 0.76, 0.88);
    warmGlowMat.emissiveIntensity = glowK * 1.7;
    interiorLight1.intensity = glowK * 13;
    interiorLight2.intensity = glowK * 15;

    const worldK = band(p, 0.56, 0.86);
    worldGroup.visible = worldK > 0.01;
    terrainMat.opacity = worldK;
    roadMat.opacity = worldK;
    estateWallMat.opacity = worldK;
    worldGroup.position.y = (1 - worldK) * -1.4;
  };

  const dispose = () => {
    disposables.forEach((d) => d.dispose());
  };

  return { group, update, dispose };
}
