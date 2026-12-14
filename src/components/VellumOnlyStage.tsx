"use client";

import React, { useEffect, useRef } from "react";
import * as THREE from "three";
import { createVellumUnrollSim } from "./vellum/vellumPhysics";
import {
  composeCenteredVellumPlanTexture,
  createVellumSheetMaps,
  createWoodTableMaps,
} from "./vellum/woodAndPaperTextures";

/**
 * Full-screen Three.js stage featuring ONLY:
 * 1. A photorealistic brown walnut wooden drafting table filling the viewport.
 * 2. A dense, physically simulated drafting vellum roll unrolling realistically
 *    from the very top edge of the screen to the bottom edge until it covers 100% of the stage.
 * Click anywhere to replay the unroll.
 */
export const VellumOnlyStage: React.FC = () => {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(host.clientWidth, host.clientHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x23140b);

    const camera = new THREE.PerspectiveCamera(
      42,
      host.clientWidth / Math.max(1, host.clientHeight),
      0.2,
      120,
    );
    // Slight architectural overhead tilt so 3D paper height, folds, and table shadows read clearly
    camera.position.set(0, 20.5, 5.2);
    camera.lookAt(0, 0, 0);

    // Studio Lighting (warm raking key light + soft ambient fill)
    const hemi = new THREE.HemisphereLight(0xfff4e2, 0x3b2313, 0.72);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffe9ca, 2.1);
    keyLight.position.set(14, 24, 10);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(2048, 2048);
    keyLight.shadow.camera.near = 2;
    keyLight.shadow.camera.far = 70;
    const d = 24;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0015;
    keyLight.shadow.normalBias = 0.06;
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xd9e4ec, 0.42);
    fillLight.position.set(-16, 14, -10);
    scene.add(fillLight);

    // 1. Brown Wooden Drafting Table (completely fills viewport beneath)
    const woodMaps = createWoodTableMaps();
    const tableGeo = new THREE.PlaneGeometry(96, 72);
    tableGeo.rotateX(-Math.PI / 2);
    const tableMat = new THREE.MeshStandardMaterial({
      map: woodMaps.map,
      bumpMap: woodMaps.bumpMap,
      bumpScale: 0.04,
      roughnessMap: woodMaps.roughnessMap,
      roughness: 0.68,
      metalness: 0.05,
    });
    const tableMesh = new THREE.Mesh(tableGeo, tableMat);
    tableMesh.position.y = 0;
    tableMesh.receiveShadow = true;
    scene.add(tableMesh);

    // 2. Smooth, Uneven Drafting Vellum Unroll with Centered Charcoal Floor Plan
    const vellumMaps = createVellumSheetMaps();
    let composedPlanTex: THREE.CanvasTexture | null = null;

    const vellumMat = new THREE.MeshPhysicalMaterial({
      map: vellumMaps.map,
      bumpMap: vellumMaps.bumpMap,
      bumpScale: 0.022,
      roughness: 0.88,
      metalness: 0.0,
      sheen: 0.35,
      sheenRoughness: 0.75,
      sheenColor: new THREE.Color(0xfff6e5),
      side: THREE.DoubleSide,
    });

    let disposed = false;
    const planImg = new Image();
    planImg.onload = () => {
      if (disposed) return;
      composedPlanTex = composeCenteredVellumPlanTexture(planImg, 0.56);
      vellumMat.map = composedPlanTex;
      vellumMat.needsUpdate = true;
    };
    planImg.src = "/vellum-charcoal-plan.jpg";

    const cloth = createVellumUnrollSim(vellumMat, 44, -11.2, 9.4, 56, 110);
    const vellumMesh = new THREE.Mesh(cloth.geometry, vellumMat);
    vellumMesh.castShadow = true;
    vellumMesh.receiveShadow = false;
    scene.add(vellumMesh);
    scene.add(cloth.rollMesh);

    let elapsed = 0;
    let prevTime = performance.now();
    let rafId = 0;

    const handleReplay = () => {
      elapsed = 0;
      cloth.reset();
    };
    host.addEventListener("click", handleReplay);

    const handleResize = () => {
      if (!host) return;
      const w = host.clientWidth;
      const h = Math.max(1, host.clientHeight);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", handleResize);

    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.033, (now - prevTime) / 1000);
      prevTime = now;

      elapsed += dt;
      cloth.step(dt, elapsed);

      renderer.render(scene, camera);
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      disposed = true;
      cancelAnimationFrame(rafId);
      host.removeEventListener("click", handleReplay);
      window.removeEventListener("resize", handleResize);
      woodMaps.map.dispose();
      woodMaps.bumpMap.dispose();
      woodMaps.roughnessMap.dispose();
      tableGeo.dispose();
      tableMat.dispose();
      vellumMaps.map.dispose();
      vellumMaps.bumpMap.dispose();
      composedPlanTex?.dispose();
      cloth.dispose();
      vellumMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <main className="relative w-screen h-[100svh] overflow-hidden bg-[#23140b]">
      <div
        ref={hostRef}
        className="w-full h-full cursor-pointer"
        aria-label="Drafting vellum falling onto a wooden table"
      />
    </main>
  );
};
