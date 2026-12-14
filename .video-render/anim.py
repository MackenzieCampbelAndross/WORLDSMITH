# anim.py -- blend outdir shot fps [w h samples] [only_frames comma list]
# Renders one camera move per shot, frame by frame, in one process (BVH stays cached).
import bpy, sys, time, math, os
from mathutils import Vector
a = sys.argv[sys.argv.index('--') + 1:]
blend, outdir, shot, fps = a[0], a[1], a[2], float(a[3])
W, H, SPP = (int(a[4]), int(a[5]), int(a[6])) if len(a) > 6 else (1280, 720, 20)
only = [int(x) for x in a[7].split(',')] if len(a) > 7 and a[7] else None
bpy.ops.wm.open_mainfile(filepath=blend)
sc = bpy.context.scene
gpu = os.environ.get('CYCLES_GPU')  # OPTIX or CUDA on a machine with an NVIDIA card
if gpu:
    prefs = bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type = gpu; prefs.get_devices()
    for d in prefs.devices: d.use = d.type == gpu
    print('DEVICES', [(d.name, d.type, d.use) for d in prefs.devices], flush=True)
    sc.cycles.device = 'GPU'
sc.render.resolution_x, sc.render.resolution_y = W, H
sc.render.resolution_percentage = 100
sc.cycles.samples = SPP
sc.render.use_motion_blur = False
sc.render.use_persistent_data = True
P = lambda x, y, z: Vector((x, -z, y))
def ease(u): return u * u * (3 - 2 * u)
def lerp(p, q, u): return [x + (y - x) * u for x, y in zip(p, q)]
def sph(t, r, p, az): return [t[0] + r * math.sin(p) * math.sin(az), t[1] + r * math.cos(p), t[2] + r * math.sin(p) * math.cos(az)]

DUR = 5.4  # seconds per shot (a little over two bars, for transitions)
C = [6.15, 0.3, 7.1]
SHOTS = {
    # name: (fn(u) -> (pos, target), lens, fstop, ceilings)
    'living': (lambda u: (lerp([5.6, 1.42, 8.75], [4.8, 1.34, 6.7], u), lerp([1.5, 0.85, 7.85], [1.5, 0.85, 7.2], u)), 30, 2.4, True),
    'dining': (lambda u: (lerp([6.6, 1.62, 3.4], [5.7, 1.42, 2.5], u), lerp([3.0, 0.95, 2.3], [3.0, 0.9, 2.6], u)), 30, 2.2, True),
    'bedroom': (lambda u: (lerp([10.15, 1.46, 4.95], [9.35, 1.32, 4.15], u), lerp([9.7, 0.75, 1.6], [9.5, 0.75, 1.6], u)), 32, 2.4, True),
    'crane': (lambda u: (lerp([-1.9, 5.9, 12.4], [-1.0, 4.7, 9.2], u), lerp([4.2, 0.2, 6.9], [4.8, 0.2, 5.3], u)), 32, 4.0, False),
    'orbit': (lambda u: (sph([C[0] - 0.4, 0.3, C[2]], 21.0 - 1.5 * u, 0.84 - 0.05 * u, 0.85 + 0.55 * u + math.pi), [C[0] - 0.4, 0.3, C[2]]), 40, 8.0, False),
}
fn, lens, fstop, ceil = SHOTS[shot]
for o in sc.objects:
    if 'Ceiling' in o.name: o.hide_render = not ceil
    if o.type == 'LIGHT' and o.name.startswith('fill_'): o.visible_camera = False
cam = sc.camera; cam.data.lens = lens; cam.data.dof.aperture_fstop = fstop
os.makedirs(outdir, exist_ok=True)
n = int(round(DUR * fps))
frames = only if only is not None else range(n + 1)
for f in frames:
    u = f / n
    pos, tgt = fn(ease(u) * 0.25 + u * 0.75)  # mostly linear, soft ends
    p, t = P(*pos), P(*tgt)
    cam.location = p; cam.rotation_euler = (t - p).to_track_quat('-Z', 'Y').to_euler()
    cam.data.dof.focus_distance = (t - p).length
    sc.render.filepath = os.path.join(outdir, f'{shot}_{f:04d}.jpg')
    if os.path.exists(sc.render.filepath): continue
    t0 = time.time(); bpy.ops.render.render(write_still=True)
    print(f'FRAME {shot} {f}/{n} {time.time() - t0:.1f}s', flush=True)
