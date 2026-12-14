# Wrapper: same arguments as anim.py. After the .blend loads, switch the
# denoiser to OptiX on the GPU (the scene's CPU OpenImageDenoise ran out of
# memory during long runs), then run anim.py unchanged.
import bpy, os, runpy
from bpy.app.handlers import persistent

@persistent
def _denoise(_):
    c = bpy.context.scene.cycles
    c.use_denoising = True
    c.denoiser = os.environ.get('DENOISER', 'OPTIX')
    c.denoising_input_passes = 'RGB_ALBEDO_NORMAL'
    print('DENOISER', c.denoiser, flush=True)

bpy.app.handlers.load_post.append(_denoise)
runpy.run_path(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'anim.py'), run_name='__main__')
