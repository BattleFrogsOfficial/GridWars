# Builds the title screen's 3D lettering, "Sorcerer's / Duel", for the TV and the phones
# (public/tv/models/title.glb).
#
#   blender --background --factory-startup --python tools/blender/build_title.py
#
# Every letter is two meshes:
#   R<line>_<i>  its outline as a rim of cobblestones: a tube that follows the glyph's outline,
#                broken into lumpy stones with grout between them (stone shade in vertex colours)
#   C<line>_<i>  its face, a flat glyph shrunk to sit inside the rim and set back behind it, so
#                the middle of each letter reads as an indented, glowing channel
# Both share the letter's origin, so the TV can float a letter as one piece.
#
# Font: Cinzel Decorative Bold (SIL Open Font License, tools/blender/fonts/OFL.txt). Only its
# outlines end up in the model.

import bpy, os
from mathutils import Vector, noise

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
FONT = os.path.join(HERE, 'fonts', 'CinzelDecorative-Bold.ttf')
OUT = os.path.join(ROOT, 'public', 'tv', 'models', 'title.glb')
# text, letter size, centre height of the line, letter spacing (1 = the font's own)
LINES = [("Sorcerer's", 1.0, 0.6, 1.0), ('Duel', 1.42, -0.7, 1.0)]
RIM = 0.034         # stone tube radius, per unit of letter size
INSET = 0.018       # how far the face shrinks inside the outline
DEPTH = 0.022       # how far the face sits behind the rim's centre

bpy.ops.wm.read_factory_settings(use_empty=True)
font = bpy.data.fonts.load(FONT)
stone = bpy.data.materials.new('TitleStone')
core = [bpy.data.materials.new('TitleCore0'), bpy.data.materials.new('TitleCore1')]
scene = bpy.context.scene


def curve_mesh(body, size, spacing, fill='BOTH', bevel=0.0, extrude=0.0, offset=0.0, res=4, bres=0):
    cu = bpy.data.curves.new('t', 'FONT')
    cu.body = body
    cu.font = font
    cu.size = size
    cu.space_character = spacing
    cu.fill_mode = fill
    cu.extrude = extrude
    cu.bevel_depth = bevel
    cu.bevel_resolution = bres
    cu.offset = offset
    cu.resolution_u = res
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


def cobble(me, size, seed):
    """Break the rim tube into stones: push vertices in along the Voronoi cell borders (grout),
    bulge each stone a little on its own, and shade each stone in the vertex colours."""
    r = RIM * size
    cell = 1.0 / (0.06 * size)
    off = Vector((seed * 13.1, seed * 7.7, seed * 3.3))
    normals = [v.normal.copy() for v in me.vertices]
    shades = []
    for v, n in zip(me.vertices, normals):
        dists, pts = noise.voronoi(v.co * cell + off, distance_metric='DISTANCE')
        edge = dists[1] - dists[0]                 # 0 on a border between two stones
        grout = min(1.0, edge / 0.28)
        cid = pts[0]
        lump = noise.noise(cid * 3.7) * 0.5 + 0.5
        bump = (grout ** 0.6) * (0.22 + 0.18 * lump) + noise.noise(v.co * 9 / size) * 0.04
        v.co += n * r * (bump - 0.3)
        tone = 0.55 + 0.45 * (noise.noise(cid * 5.3) * 0.5 + 0.5)
        shades.append(tone * (0.35 + 0.65 * grout))
    col = me.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
    for i, s in enumerate(shades):
        col.data[i].color = (s, s, s, 1.0)


tris = 0
for li, (text, size, cy, spacing) in enumerate(LINES):
    full = curve_mesh(text, size, spacing)
    left, right_end = bounds(full)[0], bounds(full)[1]
    width = right_end - left
    bpy.data.meshes.remove(full)
    for i, ch in enumerate(text):
        # where this letter sits in the line, kerning and spacing included
        prefix = curve_mesh(text[:i + 1], size, spacing)
        right = bounds(prefix)[1]
        bpy.data.meshes.remove(prefix)
        solid = curve_mesh(ch, size, spacing)
        sx0, sx1, sy0, sy1 = bounds(solid)
        bpy.data.meshes.remove(solid)
        face = curve_mesh(ch, size, spacing, offset=-INSET * size, extrude=0.012 * size, res=5)
        rim = curve_mesh(ch, size, spacing, fill='NONE', bevel=RIM * size, res=10, bres=2)
        centre = Vector(((sx0 + sx1) / 2, (sy0 + sy1) / 2, 0))
        cobble(rim, size, li * 31 + i)
        for me, mat, z in ((rim, stone, 0.0), (face, core[li], -DEPTH * size)):
            # centre on the origin and stand it up facing -Y (= +Z in three.js)
            for v in me.vertices:
                p = v.co - centre
                v.co = Vector((p.x, -(p.z + z), p.y))
            me.materials.append(mat)
            for p in me.polygons:
                p.use_smooth = me is rim
        for kind, me in (('R', rim), ('C', face)):
            ob = bpy.data.objects.new(f'{kind}{li}_{i:02d}', me)
            ob.location = (centre.x + (right - sx1) - left - width / 2, 0, centre.y + cy)
            scene.collection.objects.link(ob)
            me.calc_loop_triangles()
            tris += len(me.loop_triangles)

bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_yup=True, export_apply=True,
                          export_tangents=False, export_materials='EXPORT', export_colors=True)
print(f'exported title.glb ({tris} triangles, {os.path.getsize(OUT) // 1024} KB)')
