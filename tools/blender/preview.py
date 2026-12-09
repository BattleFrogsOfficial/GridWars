# Renders quick Cycles previews of exported .glb models (for checking them without the game).
#   blender --background --factory-startup --python tools/blender/preview.py -- out_dir model.glb [more.glb …]
import bpy, math, os, sys
from mathutils import Vector

args = sys.argv[sys.argv.index('--') + 1:]
out, files = args[0], args[1:]
os.makedirs(out, exist_ok=True)
for f in files:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=f)
    objs = [o for o in bpy.context.scene.objects if o.type == 'MESH']
    pts = [o.matrix_world @ Vector(c) for o in objs for c in o.bound_box]
    lo = Vector((min(p.x for p in pts), min(p.y for p in pts), min(p.z for p in pts)))
    hi = Vector((max(p.x for p in pts), max(p.y for p in pts), max(p.z for p in pts)))
    c, size = (lo + hi) / 2, max((hi - lo).length, 0.5)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = 24
    sc.cycles.use_denoising = False
    sc.render.resolution_x = sc.render.resolution_y = 520
    sc.world = bpy.data.worlds.new('w')
    sc.world.color = (0.12, 0.14, 0.25)
    for d, e in (((0.6, -1, 0.8), 3.0), ((-1, 0.4, 0.5), 1.2)):
        l = bpy.data.objects.new('sun', bpy.data.lights.new('sun', 'SUN'))
        l.data.energy = e
        sc.collection.objects.link(l)
        l.rotation_euler = Vector(d).to_track_quat('Z', 'Y').to_euler()
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam'))
    sc.collection.objects.link(cam)
    sc.camera = cam
    name = os.path.splitext(os.path.basename(f))[0]
    for view, d in (('front', (0.25, -1, 0.15)), ('side', (1, -0.2, 0.1)), ('back', (-0.3, 1, 0.3))):
        cam.location = c + Vector(d).normalized() * size * 1.5
        cam.rotation_euler = (c - cam.location).to_track_quat('-Z', 'Y').to_euler()
        sc.render.filepath = os.path.join(out, f'{name}_{view}.png')
        bpy.ops.render.render(write_still=True)
