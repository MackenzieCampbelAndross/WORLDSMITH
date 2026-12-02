"""Bake global illumination into a lightmap for a delivered world.

Runs headless with the `bpy` wheel (Blender 4.2 as a Python module):

    python -I bake_lightmap.py scene.glb collision.json out.glb [--size 2048] [--samples 256]

Steps: import the GLB, give every mesh a second UV set packed into one
atlas, light the house (HDRI sky, sun, a ceiling light per room), bake
Cycles' diffuse lighting (direct + indirect, no albedo) into that atlas,
and export the GLB again with the lightmap UVs as TEXCOORD_1 and the
lightmap embedded. Vertex positions are not modified; verify_geometry.py
checks that.

The viewer reads `extras.crestionLightmap` from the GLB and applies the
atlas as each material's lightMap (uv channel 1).
"""

from __future__ import annotations

import argparse
import json
import math
import os
import struct
import sys
import time

import bpy
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
SUN_DIRECTION = (0.5, 0.78, 0.38)  # three.js space, matches the Daylight preset


def three_to_blender(x: float, y: float, z: float) -> tuple[float, float, float]:
    return (x, -z, y)


def parse_args() -> argparse.Namespace:
    argv = sys.argv[1:]
    parser = argparse.ArgumentParser()
    parser.add_argument("glb")
    parser.add_argument("collision")
    parser.add_argument("out")
    parser.add_argument("--size", type=int, default=2048)
    parser.add_argument("--samples", type=int, default=256)
    parser.add_argument("--hdri", default=os.path.join(HERE, "..", "..", "public", "hdri", "park.exr"))
    return parser.parse_args(argv)


def log(message: str) -> None:
    print(f"[bake] {message}", flush=True)


def build_lightmap_uvs(meshes: list[bpy.types.Object]) -> None:
    for obj in meshes:
        layers = obj.data.uv_layers
        # Keep TEXCOORD_0 in place: meshes without one get an empty set so
        # the lightmap always exports as TEXCOORD_1.
        if len(layers) == 0:
            layers.new(name="UVMap")
        lightmap = layers.new(name="lightmap")
        layers.active = lightmap
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.uv.smart_project(angle_limit=math.radians(66), island_margin=0.0, area_weight=0.0,
                             correct_aspect=True, scale_to_bounds=False)
    bpy.ops.uv.pack_islands(udim_source="CLOSEST_UDIM", rotate=True, margin_method="FRACTION",
                            margin=0.002, shape_method="AABB")
    bpy.ops.object.mode_set(mode="OBJECT")


def add_lights(collision: dict, hdri: str) -> None:
    world = bpy.data.worlds.new("BakeSky")
    bpy.context.scene.world = world
    world.use_nodes = True
    nodes = world.node_tree.nodes
    background = nodes["Background"]
    if os.path.exists(hdri):
        environment = nodes.new("ShaderNodeTexEnvironment")
        environment.image = bpy.data.images.load(hdri)
        world.node_tree.links.new(environment.outputs["Color"], background.inputs["Color"])
    background.inputs["Strength"].default_value = 1.0

    sun_data = bpy.data.lights.new("BakeSun", type="SUN")
    sun_data.energy = 3.5
    sun_data.angle = math.radians(1.5)
    sun_data.color = (1.0, 0.95, 0.88)
    sun = bpy.data.objects.new("BakeSun", sun_data)
    bpy.context.collection.objects.link(sun)
    direction = np.array(three_to_blender(*SUN_DIRECTION), dtype=float)
    direction /= np.linalg.norm(direction)
    # A sun light shines along its local -Z.
    sun.rotation_mode = "QUATERNION"
    from mathutils import Vector
    sun.rotation_quaternion = Vector(direction.tolist()).to_track_quat("Z", "Y")

    wall_height = float(collision.get("wall_height", 2.8))
    floors = {f["index"]: f for f in collision.get("floors", [])}
    for room in collision.get("rooms", []):
        floor = floors.get(room.get("floor", 0), {})
        base = float(room.get("elevation_m", floor.get("elevation_m", 0.0)))
        height = float(floor.get("height_m", wall_height))
        area = max(2.0, float(room.get("area_m2") or 12.0))
        side = max(0.6, math.sqrt(area) * 0.45)
        light = bpy.data.lights.new(f"Ceiling_{room['id']}", type="AREA")
        light.shape = "SQUARE"
        light.size = side
        light.energy = 12.0 * area  # a soft warm-white ceiling light, scaled to the room
        light.color = (1.0, 0.93, 0.84)
        obj = bpy.data.objects.new(light.name, light)
        x, z = room["center"]
        obj.location = three_to_blender(x, base + height - 0.12, z)
        bpy.context.collection.objects.link(obj)


def bake(meshes: list[bpy.types.Object], size: int, samples: int) -> bpy.types.Image:
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = False
    scene.cycles.max_bounces = 6
    scene.cycles.diffuse_bounces = 4
    scene.render.bake.margin = 6
    scene.render.bake.use_clear = True

    image = bpy.data.images.new("Lightmap", width=size, height=size, float_buffer=True, alpha=False)
    # Baking needs a target node on every face's material; meshes exported
    # without one get a temporary plain material, removed before export.
    fallback = bpy.data.materials.new("LightmapBakeFallback")
    for obj in meshes:
        if not obj.material_slots:
            obj.data.materials.append(fallback)
        for slot in obj.material_slots:
            if slot.material is None:
                slot.material = fallback
    materials = {slot.material for obj in meshes for slot in obj.material_slots if slot.material}
    for material in materials:
        material.use_nodes = True
        node = material.node_tree.nodes.new("ShaderNodeTexImage")
        node.name = "LightmapBakeTarget"
        node.image = image
        material.node_tree.nodes.active = node
    # Cycles prepares the scene once per baked object, which made 519
    # separate pieces take minutes before sampling. Bake one joined copy
    # (same UVs, same materials) and throw it away afterwards.
    bpy.ops.object.select_all(action="DESELECT")
    for obj in meshes:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    bpy.ops.object.duplicate()
    bpy.ops.object.join()
    proxy = bpy.context.view_layer.objects.active
    proxy.name = "LightmapBakeProxy"
    for obj in meshes:
        obj.hide_render = True
    bpy.ops.object.select_all(action="DESELECT")
    proxy.select_set(True)
    bpy.context.view_layer.objects.active = proxy
    started = time.time()
    bpy.ops.object.bake(type="DIFFUSE", pass_filter={"DIRECT", "INDIRECT"}, uv_layer="lightmap",
                        margin=6, use_clear=True)
    bpy.data.objects.remove(proxy)
    for obj in meshes:
        obj.hide_render = False
    log(f"baked {size}px at {samples} samples in {time.time() - started:.0f}s")
    for material in materials:
        node = material.node_tree.nodes.get("LightmapBakeTarget")
        if node:
            material.node_tree.nodes.remove(node)
    for obj in meshes:
        for index, slot in enumerate(obj.material_slots):
            if slot.material == fallback:
                obj.data.materials.pop(index=index)
                break
    return image


def denoise(image: bpy.types.Image, size: int) -> np.ndarray:
    """Run Open Image Denoise over the bake through the compositor."""
    work = os.path.abspath("lightmap_raw.exr")
    image.filepath_raw = work
    image.file_format = "OPEN_EXR"
    image.save()
    scene = bpy.context.scene
    camera = bpy.data.objects.new("DenoiseCamera", bpy.data.cameras.new("DenoiseCamera"))
    scene.collection.objects.link(camera)
    scene.camera = camera
    engine = scene.render.engine
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.render.resolution_x = size
    scene.render.resolution_y = size
    scene.render.resolution_percentage = 100
    scene.view_settings.view_transform = "Standard"
    scene.render.image_settings.file_format = "OPEN_EXR"
    scene.render.image_settings.color_depth = "32"
    scene.use_nodes = True
    tree = scene.node_tree
    tree.nodes.clear()
    source = tree.nodes.new("CompositorNodeImage")
    source.image = bpy.data.images.load(work)
    node = tree.nodes.new("CompositorNodeDenoise")
    node.use_hdr = True
    composite = tree.nodes.new("CompositorNodeComposite")
    tree.links.new(source.outputs[0], node.inputs["Image"])
    tree.links.new(node.outputs[0], composite.inputs[0])
    out = os.path.abspath("lightmap_denoised.exr")
    scene.render.filepath = out
    bpy.ops.render.render(write_still=True)
    result = bpy.data.images.load(out)
    pixels = np.array(result.pixels[:], dtype=np.float32).reshape(size, size, 4)[:, :, :3]
    scene.use_nodes = False
    scene.render.engine = engine
    bpy.data.objects.remove(camera)
    for path in (work, out):
        os.remove(path)
    return pixels


def encode(pixels: np.ndarray, size: int) -> tuple[bytes, float]:
    pixels = np.maximum(pixels, 0.0)
    lit = pixels[pixels.max(axis=2) > 1e-4]
    scale = float(np.percentile(lit, 99.5)) if lit.size else 1.0
    scale = max(scale, 1e-3)
    # sRGB-like curve keeps 8 bits of precision in the dark end.
    encoded = np.clip(pixels / scale, 0.0, 1.0) ** (1 / 2.2)
    rgba = np.concatenate([encoded, np.ones((size, size, 1), dtype=np.float32)], axis=2)
    out = bpy.data.images.new("LightmapLDR", width=size, height=size, alpha=False)
    out.pixels.foreach_set(rgba.ravel())
    out.filepath_raw = os.path.abspath("lightmap_tmp.png")
    out.file_format = "PNG"
    out.save()
    with open(out.filepath_raw, "rb") as handle:
        data = handle.read()
    os.remove(out.filepath_raw)
    return data, scale


def embed_lightmap(path: str, png: bytes, scale: float) -> None:
    with open(path, "rb") as handle:
        blob = handle.read()
    json_length = struct.unpack("<I", blob[12:16])[0]
    document = json.loads(blob[20:20 + json_length])
    bin_start = 20 + json_length
    bin_length = struct.unpack("<I", blob[bin_start:bin_start + 4])[0]
    binary = bytearray(blob[bin_start + 8:bin_start + 8 + bin_length])
    while len(binary) % 4:
        binary.append(0)
    offset = len(binary)
    binary.extend(png)
    while len(binary) % 4:
        binary.append(0)
    document["buffers"][0]["byteLength"] = len(binary)
    document.setdefault("bufferViews", []).append({"buffer": 0, "byteOffset": offset, "byteLength": len(png)})
    document.setdefault("images", []).append({"bufferView": len(document["bufferViews"]) - 1,
                                              "mimeType": "image/png", "name": "lightmap"})
    document.setdefault("samplers", []).append({"magFilter": 9729, "minFilter": 9987,
                                                "wrapS": 33071, "wrapT": 33071})
    document.setdefault("textures", []).append({"source": len(document["images"]) - 1,
                                                "sampler": len(document["samplers"]) - 1})
    document.setdefault("extras", {})["crestionLightmap"] = {
        "version": 1,
        "texture": len(document["textures"]) - 1,
        "texCoord": 1,
        # Linear irradiance = sRGB-decoded texel * scale; three.js divides
        # diffuse by pi, Cycles' diffuse pass does not.
        "scale": scale,
        "intensity": scale * math.pi,
        "preset": "daylight",
    }
    encoded = json.dumps(document, separators=(",", ":")).encode()
    while len(encoded) % 4:
        encoded += b" "
    total = 12 + 8 + len(encoded) + 8 + len(binary)
    with open(path, "wb") as handle:
        handle.write(struct.pack("<III", 0x46546C67, 2, total))
        handle.write(struct.pack("<II", len(encoded), 0x4E4F534A))
        handle.write(encoded)
        handle.write(struct.pack("<II", len(binary), 0x004E4942))
        handle.write(bytes(binary))


def main() -> None:
    args = parse_args()
    with open(args.collision) as handle:
        collision = json.load(handle)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(args.glb))
    meshes = [obj for obj in bpy.data.objects if obj.type == "MESH"]
    log(f"{len(meshes)} meshes")
    build_lightmap_uvs(meshes)
    add_lights(collision, os.path.abspath(args.hdri))
    image = bake(meshes, args.size, args.samples)
    png, scale = encode(denoise(image, args.size), args.size)
    log(f"lightmap {len(png) // 1024} KB, scale {scale:.3f}")
    for obj in list(bpy.data.objects):
        if obj.type == "LIGHT":
            bpy.data.objects.remove(obj)
    bpy.ops.object.select_all(action="SELECT")
    bpy.ops.export_scene.gltf(
        filepath=os.path.abspath(args.out),
        export_format="GLB",
        export_texcoords=True,
        # The engine exports no normals; keep it that way so the viewer's
        # shading is unchanged.
        export_normals=False,
        export_tangents=False,
        export_attributes=False,
        export_extras=True,
        export_yup=True,
        export_apply=False,
        export_lights=False,
        export_cameras=False,
        export_animations=False,
    )
    embed_lightmap(os.path.abspath(args.out), png, scale)
    log(f"wrote {args.out} ({os.path.getsize(args.out) // 1024} KB)")


if __name__ == "__main__":
    main()
