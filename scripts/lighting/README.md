# Baked lighting

Bakes global illumination (bounce light, soft room shadows, lit ceilings)
into a lightmap for a delivered world, using Blender 4.2's Cycles as a
Python module. The 3D viewer (`src/components/portal/DeliveredWorld.tsx`)
picks the lightmap up automatically; worlds without one keep the
real-time lighting.

## Setup (once)

Blender's Python module needs Python 3.11:

    python3.11 -m venv .venv-bake
    .venv-bake/bin/pip install bpy==4.2.0 numpy

## Bake a world

    .venv-bake/bin/python -I scripts/lighting/bake_lightmap.py \
        path/to/scene.glb path/to/collision.json path/to/scene.baked.glb \
        --size 2048 --samples 64

    .venv-bake/bin/python -I scripts/lighting/verify_geometry.py \
        path/to/scene.glb path/to/scene.baked.glb

`verify_geometry.py` must print `GEOMETRY UNCHANGED` before a baked GLB
is published: it compares every mesh's vertex positions, triangle count
and surface area with the original.

Timing for CLAUDE INTEGRATION TEST 001 (519 meshes, 52k triangles):
about 6.5 minutes at 2048 px / 64 samples on a 4-core cloud CPU. A
CUDA/OptiX GPU is much faster (set `scene.cycles.device = "GPU"`).
The GLB grows from 1.9 MB to about 7 MB.

## What it does

1. Imports the GLB and adds a second UV set (`TEXCOORD_1`), packed into
   one atlas across all meshes. Meshes without textures get an empty
   first UV set so the lightmap is always `TEXCOORD_1`.
2. Lights the house like the viewer's Daylight preset: the `park` HDRI
   sky, a sun, and a warm ceiling light in every room from
   `collision.json`.
3. Bakes Cycles' diffuse lighting (direct + indirect, no albedo) on one
   joined copy of the house, denoises it with Open Image Denoise, and
   stores it as an sRGB PNG with its scale.
4. Re-exports the GLB (no normals, as the engine exports it) and embeds
   the PNG, recording it in `extras.crestionLightmap`.

## Limits

- The bake is for Daylight. Evening in the viewer falls back to
  real-time lighting; Neutral uses the Daylight bake.
- Client-placed Design Studio furniture isn't in the bake; it is lit in
  real time.
- Skirting and door trim sits inside the walls and bakes dark, so the
  viewer leaves it out of the lightmap.
- Not yet wired into the worker's publish step: run it by hand on the
  GLB before publishing, or add it to the worker after the room-graph
  fix lands.
