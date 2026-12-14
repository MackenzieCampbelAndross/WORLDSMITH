"""Check that a baked GLB has exactly the geometry of the original.

    python -I verify_geometry.py original.glb baked.glb

For every mesh node (matched by name) compares the world-space vertex
positions (as a set, since UV seams may split a vertex into copies), the
triangle count and the surface area. Exits 1 on any difference.
"""

import sys

import bpy
import numpy as np


def load(path: str) -> dict[str, tuple[np.ndarray, int, float]]:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    result = {}
    for obj in bpy.data.objects:
        if obj.type != "MESH":
            continue
        matrix = np.array(obj.matrix_world)
        points = np.array([v.co for v in obj.data.vertices], dtype=np.float64)
        points = points @ matrix[:3, :3].T + matrix[:3, 3]
        unique = np.unique(np.round(points, 5), axis=0)
        triangles = sum(len(p.vertices) - 2 for p in obj.data.polygons)
        area = sum(p.area for p in obj.data.polygons)
        result[obj.name] = (unique, triangles, area)
    return result


def main() -> None:
    original, baked = sys.argv[1], sys.argv[2]
    a = load(original)
    b = load(baked)
    problems = []
    if set(a) != set(b):
        problems.append(f"mesh names differ: only in original {sorted(set(a) - set(b))[:5]}, "
                        f"only in baked {sorted(set(b) - set(a))[:5]}")
    worst = 0.0
    for name in sorted(set(a) & set(b)):
        pa, ta, aa = a[name]
        pb, tb, ab = b[name]
        if ta != tb:
            problems.append(f"{name}: {ta} vs {tb} triangles")
        if pa.shape != pb.shape:
            problems.append(f"{name}: {len(pa)} vs {len(pb)} distinct vertices")
            continue
        worst = max(worst, float(np.abs(pa - pb).max()) if len(pa) else 0.0)
        if abs(aa - ab) > 1e-4 * max(1.0, aa):
            problems.append(f"{name}: area {aa:.5f} vs {ab:.5f}")
    print(f"meshes compared: {len(set(a) & set(b))}; largest vertex difference: {worst * 1000:.4f} mm")
    if worst > 1e-4:
        problems.append(f"vertex positions moved by up to {worst * 1000:.3f} mm")
    if problems:
        print("GEOMETRY CHANGED")
        for line in problems[:20]:
            print(" -", line)
        sys.exit(1)
    print("GEOMETRY UNCHANGED")


if __name__ == "__main__":
    main()
