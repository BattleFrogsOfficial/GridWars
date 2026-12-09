# Builds the title screen's 3D lettering, "Sorcerer's / Duel", one mesh per letter so the TV can
# float each letter on its own (public/tv/models/title.glb).
#
#   blender --background --factory-startup --python tools/blender/build_title.py
#
# Font: Cinzel Decorative Bold (SIL Open Font License, tools/blender/fonts/OFL.txt). Only its
# outlines, turned into bevelled solid letters, end up in the model.

import bpy, os
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
FONT = os.path.join(HERE, 'fonts', 'CinzelDecorative-Bold.ttf')
OUT = os.path.join(ROOT, 'public', 'tv', 'models', 'title.glb')
LINES = [("Sorcerer's", 1.0, 0.82), ('Duel', 1.45, -0.9)]       # text, letter size, line height (centre)

bpy.ops.wm.read_factory_settings(use_empty=True)
font = bpy.data.fonts.load(FONT)
mat = bpy.data.materials.new('TitleGold')
scene = bpy.context.scene


def text_mesh(body, size):
    cu = bpy.data.curves.new('t', 'FONT')
    cu.body = body
    cu.font = font
    cu.size = size
    cu.extrude = 0.07 * size
    cu.bevel_depth = 0.022 * size
    cu.bevel_resolution = 1
    cu.resolution_u = 5
    ob = bpy.data.objects.new('t', cu)
    scene.collection.objects.link(ob)
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    bpy.data.objects.remove(ob)
    bpy.data.curves.remove(cu)
    return me


def bounds(me):
    xs = [v.co.x for v in me.vertices]
    ys = [v.co.y for v in me.vertices]
    return min(xs), max(xs), min(ys), max(ys)


tris = 0
for li, (text, size, cy) in enumerate(LINES):
    letters = []
    for i, ch in enumerate(text):
        me = text_mesh(ch, size)
        prefix = text_mesh(text[:i + 1], size)       # where this letter ends, kerning included
        right = bounds(prefix)[1]
        bpy.data.meshes.remove(prefix)
        x0, x1, y0, y1 = bounds(me)
        letters.append((ch, me, right - x1))
    width = bounds(text_mesh(text, size))[1]
    for i, (ch, me, dx) in enumerate(letters):
        x0, x1, y0, y1 = bounds(me)
        centre = Vector(((x0 + x1) / 2, (y0 + y1) / 2, 0))
        # move the letter's centre to its origin, stand it up facing -Y (= +Z in three.js)
        for v in me.vertices:
            p = v.co - centre
            v.co = Vector((p.x, -p.z, p.y))
        me.materials.append(mat)
        for p in me.polygons:
            p.use_smooth = False
        name = f'L{li}_{i:02d}'
        ob = bpy.data.objects.new(name, me)
        ob.location = (centre.x + dx - width / 2, 0, centre.y + cy)
        scene.collection.objects.link(ob)
        me.calc_loop_triangles()
        tris += len(me.loop_triangles)

bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=True, export_apply=True,
                          export_tangents=False, export_materials='EXPORT')
print(f'exported title.glb ({tris} triangles, {os.path.getsize(OUT) // 1024} KB)')
