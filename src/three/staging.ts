import * as THREE from "three";

/**
 * Light staging for the buyer tour. The architecture, furniture and dressing all come from
 * the world build; this adds the tour's practical lights and soft contact shadows under furniture
 * (the only grounding lite gets, since it renders without shadow maps).
 */
export function addTourStaging(root: THREE.Group): () => void {
  const group = new THREE.Group();
  group.name = "buyer-tour-staging";
  root.add(group);

  const shadowCanvas = document.createElement("canvas");
  shadowCanvas.width = 128;
  shadowCanvas.height = 128;
  const ctx = shadowCanvas.getContext("2d")!;
  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 62);
  grad.addColorStop(0, "rgba(0,0,0,0.62)");
  grad.addColorStop(0.5, "rgba(0,0,0,0.34)");
  grad.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);
  const shadowTex = new THREE.CanvasTexture(shadowCanvas);
  const shadowMat = new THREE.MeshBasicMaterial({ map: shadowTex, transparent: true, depthWrite: false, opacity: 0.6, color: 0x1a1712 });
  const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);

  // One instanced draw for every blob (x, y, z, w, d).
  const blobs: Array<[number, number, number, number, number]> = [
    [-4.9, 0.309, -7.1, 1.15, 1.15], [-3.5, 0.309, -7.1, 1.15, 1.15], [-4.5, 0.309, -3.1, 1.6, 1.0],
    [-5.85, 0.309, -3.15, 1.35, 3.0], [-6.0, 0.285, -8.0, 0.85, 0.85], [-2.5, 0.285, -7.95, 0.85, 0.85],
    [-4.6, 0.285, 1.1, 2.3, 1.45], [5.25, 0.285, -6.1, 2.4, 2.3], [5.35, 0.285, 0.55, 2.3, 2.05],
    [5.35, 0.285, 6.9, 2.3, 2.2], [6.15, 0.285, -7.55, 0.7, 0.7], [6.15, 0.285, -4.65, 0.7, 0.7],
    [-1.5, 0.311, -10.36, 1.2, 1.2], [1.7, 0.311, -9.55, 1.2, 1.2], [0.05, 0.311, -10.25, 1.0, 1.0],
  ];
  const contacts = new THREE.InstancedMesh(plane, shadowMat, blobs.length);
  const m = new THREE.Matrix4();
  blobs.forEach(([x, y, z, w, d], i) => contacts.setMatrixAt(i, m.makeScale(w, 1, d).setPosition(x, y, z)));
  contacts.renderOrder = 2;
  group.add(contacts);

  // Warm practical pools: garden, kitchen and porch. Not shadow casters.
  const gardenFill = new THREE.PointLight(0xffd7ad, 40, 16, 1.8);
  gardenFill.position.set(9.4, 3.6, 4.0);
  const kitchenGlow = new THREE.PointLight(0xffd9ae, 7, 4, 2);
  kitchenGlow.position.set(-3.5, 2.2, 7.8);
  const kitchenFill = new THREE.PointLight(0xffe2c2, 9, 5, 2);
  kitchenFill.position.set(-3.15, 1.9, 6.4);
  const porchFill = new THREE.PointLight(0xffd6a6, 16, 10, 2);
  porchFill.position.set(0, 2.7, -10.1);
  group.add(gardenFill, kitchenGlow, kitchenFill, porchFill);

  return () => {
    root.remove(group);
    contacts.dispose();
    plane.dispose();
    shadowMat.dispose();
    shadowTex.dispose();
  };
}
