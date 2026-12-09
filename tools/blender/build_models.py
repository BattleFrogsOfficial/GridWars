# Builds The Sorcerer's Duel's 3D models in Blender and exports them as .glb files for the TV.
#
#   blender --background --factory-startup --python tools/blender/build_models.py -- [out_dir] [names…]
#
# out_dir defaults to public/tv/models; names (wizard tower bridge castle cottage tree1 … crag3)
# limit what is rebuilt. Everything is modelled from code, so the models can be tweaked and
# rebuilt at any time. Conventions:
#   - 1 Blender unit = 1 metre = 1 game unit. Characters and buildings face -Y (the glTF
#     exporter turns that into +Z, the direction the TV code expects).
#   - UVs are in metres, so the TV can apply its tiling textures at a fixed real-world size.
#   - Material names (Robe, Brick, Cobble, Roof, …) tell the TV which of its own textures to
#     use; the colours set here are only fallbacks.
#   - The wizard is split into named parts (Body, Hat, ArmR, ArmL, Staff, Orb) that the TV
#     poses and animates itself.

import bpy, bmesh, math, os, random, sys
from mathutils import Vector, noise

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.abspath(ARGS[0]) if ARGS else os.path.join(HERE, '..', '..', 'public', 'tv', 'models')
ONLY = set(ARGS[1:])
TAU = math.tau

FALLBACK = {
    'Robe': (0.35, 0.1, 0.5), 'Hat': (0.3, 0.08, 0.45), 'Trim': (1.0, 0.75, 0.3), 'Gold': (1.0, 0.78, 0.3),
    'Skin': (0.9, 0.7, 0.55), 'Beard': (0.92, 0.92, 0.95), 'Eye': (1, 1, 1), 'Wood': (0.35, 0.22, 0.12),
    'Brick': (0.45, 0.47, 0.45), 'Stone': (0.55, 0.55, 0.52), 'Cobble': (0.45, 0.45, 0.5), 'Rock': (0.25, 0.3, 0.35),
    'Roof': (0.5, 0.25, 0.9), 'Slate': (0.3, 0.35, 0.55), 'Door': (0.35, 0.22, 0.12), 'WindowLit': (1, 0.75, 0.35),
    'Dark': (0.03, 0.03, 0.05), 'Banner': (0.6, 0.1, 0.2), 'Flag': (0.45, 0.2, 0.85), 'Bark': (0.3, 0.2, 0.14),
    'Mantle': (0.25, 0.06, 0.35), 'Hair': (0.9, 0.9, 0.92), 'Leaves': (0.2, 0.45, 0.15), 'Pine': (0.1, 0.3, 0.2),
    'Iron': (0.08, 0.08, 0.1), 'Thatch': (0.6, 0.5, 0.3),
}


# ---------------------------------------------------------------- helpers
def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def material(name):
    m = bpy.data.materials.get(name)
    if m is None:
        m = bpy.data.materials.new(name)
        m.use_nodes = True
        bsdf = m.node_tree.nodes.get('Principled BSDF')
        bsdf.inputs['Base Color'].default_value = (*FALLBACK.get(name, (0.6, 0.6, 0.6)), 1)
        bsdf.inputs['Roughness'].default_value = 0.85
    return m


def empty(name, parent=None, loc=(0, 0, 0)):
    o = bpy.data.objects.new(name, None)
    bpy.context.scene.collection.objects.link(o)
    o.parent = parent
    o.location = loc
    return o


def mesh(name, bm, mats, parent=None, loc=(0, 0, 0), smooth=True, angle=40):
    """mats: one material name, or a list (faces use material_index into it)."""
    ngons = [f for f in bm.faces if len(f.verts) > 4]
    if ngons:
        bmesh.ops.triangulate(bm, faces=ngons, quad_method='BEAUTY', ngon_method='BEAUTY')
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in ([mats] if isinstance(mats, str) else mats):
        me.materials.append(material(m))
    for p in me.polygons:
        p.use_smooth = smooth
    if smooth:
        me.use_auto_smooth = True
        me.auto_smooth_angle = math.radians(angle)
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o.parent = parent
    o.location = loc
    return o


def uv_layer(bm):
    return bm.loops.layers.uv.verify()


def box_uv(bm, faces=None, offset=(0, 0, 0)):
    """Box-project UVs in metres (each face uses its dominant axis)."""
    uv = uv_layer(bm)
    bm.normal_update()
    ox, oy, oz = offset
    for f in faces if faces is not None else bm.faces:
        n = f.normal
        ax = max(range(3), key=lambda i: abs(n[i]))
        for l in f.loops:
            x, y, z = l.vert.co.x + ox, l.vert.co.y + oy, l.vert.co.z + oz
            l[uv].uv = (y, z) if ax == 0 else (x, z) if ax == 1 else (x, y)


def lathe(profile, seg=32, radial=None, center=None, sy=1.0, zfun=None, cap_bottom=False, cap_top=False,
          rref=None, mat=0, bm=None, syf=None):
    """Surface of revolution around Z. profile: [(z, r)] from bottom to top.
    radial(a, z, r) → r, center(z) → (x, y), zfun(a, z, r) → z. UVs in metres."""
    bm = bm or bmesh.new()
    uv = uv_layer(bm)
    rings, arc = [], [0.0]
    for k, (z, r) in enumerate(profile):
        cx, cy = center(z) if center else (0, 0)
        ring = []
        for i in range(seg):
            a = TAU * i / seg
            rr = radial(a, z, r) if radial else r
            zz = zfun(a, z, r) if zfun else z
            ring.append(bm.verts.new((cx + rr * math.cos(a), cy + rr * math.sin(a) * (syf(z) if syf else sy), zz)))
        rings.append(ring)
        if k:
            z0, r0 = profile[k - 1]
            arc.append(arc[-1] + math.hypot(z - z0, r - r0))
    circ = TAU * (rref if rref is not None else max(r for _, r in profile))
    faces = []
    for k in range(len(rings) - 1):
        for i in range(seg):
            j = (i + 1) % seg
            f = bm.faces.new((rings[k][i], rings[k][j], rings[k + 1][j], rings[k + 1][i]))
            f.material_index = mat
            for l, (col, row) in zip(f.loops, ((i, k), (i + 1, k), (i + 1, k + 1), (i, k + 1))):
                l[uv].uv = (col / seg * circ, arc[row])
            faces.append(f)
    for ring, want in ((rings[0], cap_bottom), (rings[-1], cap_top)):
        if want:
            f = bm.faces.new(list(reversed(ring)) if ring is rings[0] else ring)
            f.material_index = mat
            for l in f.loops:
                l[uv].uv = (l.vert.co.x, l.vert.co.y)
    return bm


def torus(R, r, seg=48, tube=10, sy=1.0, z=0.0, mat=0, bm=None, arc=TAU):
    bm = bm or bmesh.new()
    uv = uv_layer(bm)
    closed = arc >= TAU - 1e-6
    nu = seg if closed else seg + 1
    rows = []
    for i in range(nu):
        a = arc * i / seg
        row = []
        for j in range(tube):
            b = TAU * j / tube
            rr = R + r * math.cos(b)
            row.append(bm.verts.new((rr * math.cos(a), rr * math.sin(a) * sy, z + r * math.sin(b))))
        rows.append(row)
    for i in range(seg):
        i2 = (i + 1) % nu if closed else i + 1
        for j in range(tube):
            j2 = (j + 1) % tube
            f = bm.faces.new((rows[i][j], rows[i2][j], rows[i2][j2], rows[i][j2]))
            f.material_index = mat
            for l, (u, v) in zip(f.loops, ((i, j), (i + 1, j), (i + 1, j + 1), (i, j + 1))):
                l[uv].uv = (u / seg * arc * R, v / tube * TAU * r)
    return bm


def tube(points, radius, sides=8, mat=0, bm=None, taper=None):
    """A tube along a polyline of Vector points. taper(t) scales the radius (t in 0..1)."""
    bm = bm or bmesh.new()
    uv = uv_layer(bm)
    rings = []
    n = len(points)
    for k, p in enumerate(points):
        d = (points[min(k + 1, n - 1)] - points[max(k - 1, 0)]).normalized()
        ref = Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((1, 0, 0))
        u = d.cross(ref).normalized()
        v = d.cross(u).normalized()
        r = radius * (taper(k / (n - 1)) if taper else 1)
        rings.append([bm.verts.new(p + (u * math.cos(TAU * s / sides) + v * math.sin(TAU * s / sides)) * r) for s in range(sides)])
    for k in range(n - 1):
        for s in range(sides):
            s2 = (s + 1) % sides
            f = bm.faces.new((rings[k][s], rings[k][s2], rings[k + 1][s2], rings[k + 1][s]))
            f.material_index = mat
            for l, (a, b) in zip(f.loops, ((s, k), (s + 1, k), (s + 1, k + 1), (s, k + 1))):
                l[uv].uv = (a / sides * TAU * radius, b * 0.1)
    end = bm.faces.new(list(reversed(rings[0])))
    end.material_index = mat
    end = bm.faces.new(rings[-1])
    end.material_index = mat
    return bm


def box(bm, cx, cy, cz, sx, sy, sz, mat=0, taper=1.0):
    """Axis-aligned box centred at (cx, cy, cz); taper < 1 narrows the top."""
    hx, hy, hz = sx / 2, sy / 2, sz / 2
    v = [bm.verts.new((cx + x * (taper if z > 0 else 1), cy + y * (taper if z > 0 else 1), cz + z))
         for z in (-hz, hz) for y in (-hy, hy) for x in (-hx, hx)]
    idx = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]
    fs = []
    for q in idx:
        f = bm.faces.new([v[i] for i in q])
        f.material_index = mat
        fs.append(f)
    return fs


def rotate_faces(bm, faces, angle, pivot=(0, 0, 0)):
    verts = {v for f in faces for v in f.verts}
    c, s = math.cos(angle), math.sin(angle)
    px, py, _ = pivot
    for v in verts:
        x, y = v.co.x - px, v.co.y - py
        v.co.x, v.co.y = px + x * c - y * s, py + x * s + y * c


def sphere(bm, center, radius, scale=(1, 1, 1), useg=16, vseg=10, mat=0):
    ret = bmesh.ops.create_uvsphere(bm, u_segments=useg, v_segments=vseg, radius=radius)
    for v in ret['verts']:
        v.co.x = v.co.x * scale[0] + center[0]
        v.co.y = v.co.y * scale[1] + center[1]
        v.co.z = v.co.z * scale[2] + center[2]
    fs = {f for v in ret['verts'] for f in v.link_faces}
    for f in fs:
        f.material_index = mat
    return list(fs)


def ngon_extrude(bm, outline, depth_axis, d0, d1, mat=0):
    """outline: [(a, b)] polygon in the plane perpendicular to depth_axis ('x' or 'y'),
    where a is the other horizontal axis and b is z. Extruded from d0 to d1."""
    def co(a, b, d):
        return (d, a, b) if depth_axis == 'x' else (a, d, b)
    vs = [bm.verts.new(co(a, b, d0)) for a, b in outline]
    face = bm.faces.new(vs)
    face.material_index = mat
    ret = bmesh.ops.extrude_face_region(bm, geom=[face])
    moved = [e for e in ret['geom'] if isinstance(e, bmesh.types.BMVert)]
    off = (d1 - d0, 0, 0) if depth_axis == 'x' else (0, d1 - d0, 0)
    bmesh.ops.translate(bm, verts=moved, vec=off)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])


def finish(bm):
    ngons = [f for f in bm.faces if len(f.verts) > 4]
    if ngons:                                  # caps: the glTF tangents need tris and quads
        bmesh.ops.triangulate(bm, faces=ngons, quad_method='BEAUTY', ngon_method='BEAUTY')
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    return bm


def export(name):
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, name + '.glb')
    bpy.ops.export_scene.gltf(filepath=path, export_format='GLB', export_yup=True, export_apply=True,
                              export_materials='EXPORT', export_cameras=False, export_lights=False,
                              export_animations=False, export_skins=False, export_morph=False,
                              export_tangents=False, export_colors=True)
    tris = sum(len(p.vertices) - 2 for o in bpy.data.objects if o.type == 'MESH' for p in o.data.polygons)
    print(f'exported {name}.glb  ({tris} triangles, {os.path.getsize(path) // 1024} KB)')


def smoothstep(a, b, x):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


# ---------------------------------------------------------------- the wizard
# Modelled after old fantasy paintings: a heavy, deeply folded robe that pools on the ground, a
# mantle over the shoulders, wide hanging sleeves, a long wavy white beard, a tall crumpled hat
# and a gnarled staff. The mesh itself stays light (~9k triangles) for the Raspberry Pi; the
# cloth wrinkles, beard strands and soft shadows come from a high-detail copy, baked into a
# shared normal map and ambient-occlusion map.
#
# Proportions roughly follow BODY in public/shared/rules.js (robe to ~1.45, head ~1.7, hat
# from ~1.84). Facing -Y, so the character's right hand is at -X.

def cloth(a, z, r, amp, seed=0.0, n1=9, n2=14):
    """Hanging-cloth folds: rounded ridges and sharp creases that wander a little with height."""
    w = a + 0.12 * math.sin(z * 2.3 + seed) + 0.05 * math.sin(z * 5.1 + seed * 2)
    f = 0.65 * abs(math.sin(w * n1 / 2 + seed)) + 0.35 * abs(math.sin(w * n2 / 2 + seed * 1.7 + 0.4))
    return r * (1 + amp * (f - 0.55))


def build_wizard():
    reset()
    root = empty('Wizard')
    body = empty('Body', root)
    parts = []                                # (object, displacement style) for the bake

    def part(obj, style):
        parts.append((obj, style))
        return obj

    # --- robe: cinched at the waist, folds deepening toward a pooled, uneven hem
    robe_prof = [(0.0, 0.50), (0.035, 0.52), (0.1, 0.495), (0.3, 0.44), (0.55, 0.385), (0.78, 0.335), (0.88, 0.31),
                 (0.98, 0.325), (1.12, 0.335), (1.26, 0.335), (1.36, 0.31), (1.43, 0.25), (1.49, 0.16), (1.53, 0.1), (1.56, 0.07)]

    def robe_r(a, z, r):
        amp = 0.16 * smoothstep(0.95, 0.0, z) ** 0.9 + 0.05 * smoothstep(0.9, 1.0, z) * smoothstep(1.3, 1.0, z)
        return cloth(a, z, r, amp, 0.3)

    def robe_z(a, z, r):
        if z > 0.02:
            return z
        back = max(0.0, math.sin(a))          # the back trails a little lower, the front lifts
        return z - 0.012 * back + 0.03 * max(0.0, -math.sin(a)) * (0.5 + 0.5 * math.sin(a * 6))

    robe_sy = lambda z: 0.86 - 0.24 * smoothstep(0.7, 1.3, z)
    bm = lathe(robe_prof, seg=48, radial=robe_r, zfun=robe_z, syf=robe_sy, cap_bottom=True, rref=0.4)
    part(mesh('Robe', finish(bm), 'Robe', body), 'cloth')

    # --- mantle: a shorter cape over the shoulders with a scalloped hem
    def mantle_r(a, z, r):
        return cloth(a, z, r, 0.12 * smoothstep(1.35, 1.0, z), 1.7, 11, 17)

    def mantle_z(a, z, r):
        return z - (0.05 * (0.5 + 0.5 * math.sin(a * 11 / 2 + 1.7)) + 0.07 * max(0.0, math.sin(a)) if z < 1.0 else 0)

    mprof = [(0.98, 0.395), (1.12, 0.39), (1.25, 0.385), (1.35, 0.37), (1.42, 0.32), (1.48, 0.235), (1.53, 0.165), (1.57, 0.13), (1.6, 0.12)]
    bm = lathe(mprof, seg=44, radial=mantle_r, zfun=mantle_z, syf=lambda z: 0.66 + 0.1 * smoothstep(1.4, 1.6, z), rref=0.4)
    part(mesh('Mantle', finish(bm), 'Mantle', body), 'cloth')

    # --- rope belt with hanging tassel ends
    bm = bmesh.new()
    pts = []
    for i in range(41):
        a = TAU * i / 40
        rr = robe_r(a, 0.9, 0.318) + 0.012
        pts.append(Vector((rr * math.cos(a), rr * math.sin(a) * robe_sy(0.9), 0.9 + 0.01 * math.sin(a * 3))))
    tube(pts, 0.022, sides=6, bm=bm)
    for sx in (-1, 1):
        rope = [Vector((sx * (0.06 + 0.02 * t), -0.285 - 0.03 * math.sin(t * 2), 0.9 - 0.4 * t)) for t in [i / 6 for i in range(7)]]
        tube(rope, 0.016, sides=5, bm=bm)
    part(mesh('Belt', finish(bm), 'Trim', body), 'wood')

    # --- head: a long face with a strong brow, big nose, cheeks and ears
    bm = bmesh.new()
    sphere(bm, (0, 0.0, 1.71), 0.2, (0.92, 0.98, 1.12), 18, 12)
    sphere(bm, (0, -0.15, 1.78), 0.06, (2.2, 0.8, 0.7), 12, 8)           # brow ridge
    sphere(bm, (0, -0.2, 1.69), 0.04, (0.7, 1.35, 1.9), 12, 8)          # long nose
    sphere(bm, (0, -0.238, 1.64), 0.034, (1.1, 1.0, 0.85), 12, 8)       # nose tip
    for sx in (-1, 1):
        sphere(bm, (sx * 0.09, -0.12, 1.665), 0.055, (0.9, 0.7, 0.75), 12, 8)   # cheeks
        sphere(bm, (sx * 0.19, 0.0, 1.70), 0.045, (0.45, 0.9, 1.4), 10, 8)  # ears
    part(mesh('Head', finish(bm), 'Skin', body), 'skin')
    bm = bmesh.new()
    for sx in (-1, 1):
        sphere(bm, (sx * 0.068, -0.172, 1.728), 0.022, (1, 0.7, 0.85), 10, 6)
    mesh('Eyes', finish(bm), 'Eye', body)

    # --- beard, moustache, brows and long hair at the back
    bm = bmesh.new()
    bprof = []
    for k in range(15):
        t = k / 14
        z = 1.67 - t * 0.8
        w = 0.165 * (1 - t ** 1.8) ** 0.7 + 0.04 * math.sin(t * math.pi) + 0.006
        bprof.append((z, w))
    bprof.reverse()

    def beard_c(z):
        t = (1.67 - z) / 0.8
        chest = -0.17 - 0.1 * smoothstep(0.0, 0.3, t) + 0.02 * smoothstep(0.5, 1.0, t)
        return (0.025 * math.sin(t * 4.5) * t, chest)

    def beard_r(a, z, r):
        t = (1.67 - z) / 0.8
        return r * (1 + 0.16 * abs(math.sin(a * 4 + t * 5)) + 0.07 * math.sin(a * 11 + t * 9) - 0.08)

    lathe(bprof, seg=28, radial=beard_r, center=beard_c, syf=lambda z: 0.42 + 0.25 * smoothstep(1.45, 1.67, z), cap_top=True, bm=bm, rref=0.15)
    for sx in (-1, 1):
        mo = [Vector((sx * 0.01, -0.235, 1.615)), Vector((sx * 0.06, -0.235, 1.6)), Vector((sx * 0.11, -0.215, 1.56)),
              Vector((sx * 0.135, -0.2, 1.49)), Vector((sx * 0.13, -0.2, 1.42))]
        tube(mo, 0.03, sides=7, bm=bm, taper=lambda t: 1.1 - 0.85 * t)
        br = [Vector((sx * 0.015, -0.2, 1.775)), Vector((sx * 0.07, -0.205, 1.79)), Vector((sx * 0.13, -0.18, 1.81)), Vector((sx * 0.19, -0.14, 1.84))]
        tube(br, 0.026, sides=6, bm=bm, taper=lambda t: 1.0 - 0.8 * t)
    hprof = [(1.2, 0.17), (1.3, 0.2), (1.42, 0.23), (1.52, 0.24), (1.6, 0.235), (1.72, 0.215), (1.82, 0.2), (1.86, 0.16)]

    def hair_r(a, z, r):
        back = smoothstep(-0.2, 0.6, math.sin(a))     # only behind the head
        return (0.12 + (r - 0.12) * back) * (1 + 0.12 * abs(math.sin(a * 7 + z * 9)) - 0.04)

    lathe(hprof, seg=26, radial=hair_r, center=lambda z: (0, 0.03 + 0.12 * smoothstep(1.7, 1.25, z)), syf=lambda z: 0.8 + 0.15 * smoothstep(1.45, 1.75, z),
          bm=bm, rref=0.2)
    part(mesh('Beard', finish(bm), 'Hair', body), 'hair')

    # --- tall crumpled hat with a drooping brim and a tip that bends back
    hat = empty('Hat', body, (0, 0, 1.84))
    brim = [(0.035, 0.2), (0.035, 0.38), (0.0, 0.5), (-0.04, 0.53), (-0.055, 0.52), (-0.02, 0.38), (0.0, 0.2)]
    bm = lathe(list(reversed(brim)), seg=40, zfun=lambda a, z, r: z - 0.09 * max(0.0, r - 0.32) * (1.2 + math.sin(a * 3 + 1) + 0.5 * math.sin(a * 7)),
               rref=0.5)
    H = 0.98
    cone = [(H * t, 0.235 * (1 - t) ** 1.05 + 0.006 + 0.01 * math.sin(t * 19) * (1 - t)) for t in [k / 20 for k in range(21)]]

    def hat_c(z):
        t = z / H
        return (0.035 * t * t, 0.03 * t + 0.16 * smoothstep(0.55, 1.0, t) * t)

    def hat_r(a, z, r):
        t = z / H
        return r * (1 + 0.09 * math.sin(z * 26 + a * 2 + math.sin(a * 3)) * (1 - t) + 0.04 * math.sin(a * 5 + z * 4))

    def hat_z(a, z, r):
        t = z / H
        return z - 0.2 * smoothstep(0.72, 1.0, t) * t

    lathe(cone, seg=28, radial=hat_r, center=hat_c, zfun=hat_z, cap_top=True, bm=bm, rref=0.25)
    part(mesh('HatCone', finish(bm), 'Hat', hat), 'hat')
    bm = bmesh.new()
    pts = []
    for i in range(41):
        a = TAU * i / 40
        rr = hat_r(a, 0.06, 0.235 * (1 - 0.06 / H) + 0.006) + 0.012
        pts.append(Vector((rr * math.cos(a) + 0.0, rr * math.sin(a) + 0.002, 0.06)))
    tube(pts, 0.022, sides=6, bm=bm)
    part(mesh('HatBand', finish(bm), 'Trim', hat), 'wood')

    # --- arms: shoulder pivots so the TV can pose them; wide sleeves, cuffs, hands
    for name, sx in (('ArmR', -1), ('ArmL', 1)):
        arm = empty(name, body, (sx * 0.28, 0, 1.34))
        sleeve = [(-0.6, 0.165), (-0.56, 0.16), (-0.44, 0.13), (-0.3, 0.105), (-0.14, 0.095), (0.0, 0.1), (0.07, 0.07), (0.1, 0.02)]

        def sleeve_r(a, z, r, sx=sx):
            return cloth(a, z, r, 0.2 * smoothstep(-0.05, -0.6, z), 2.1 + sx, 7, 11)

        def sleeve_z(a, z, r):
            return z - (0.07 * (0.5 - 0.5 * math.sin(a)) if z < -0.59 else 0)   # the opening hangs lower at the back

        bm = lathe(sleeve, seg=20, radial=sleeve_r, zfun=sleeve_z, center=lambda z, sx=sx: (sx * 0.025 * max(0.0, -z), 0), rref=0.12)
        part(mesh('Sleeve' + name[-1], finish(bm), 'Robe', arm), 'cloth')
        bm = bmesh.new()
        lathe([(-0.5, 0.135), (-0.499, 0.002)], seg=16, bm=bm, center=lambda z, sx=sx: (sx * 0.0125, 0))
        mesh('Lining' + name[-1], finish(bm), 'Dark', arm)
        bm = bmesh.new()
        sphere(bm, (sx * 0.012, 0, -0.64), 0.055, (0.75, 0.95, 1.1), 12, 8)            # palm
        sphere(bm, (sx * 0.012, -0.02, -0.705), 0.045, (0.7, 0.95, 0.8), 10, 6)        # curled fingers
        tube([Vector((sx * 0.012 - sx * 0.04, -0.02, -0.62)), Vector((sx * 0.012 - sx * 0.055, -0.05, -0.66)),
              Vector((sx * 0.012 - sx * 0.04, -0.06, -0.695))], 0.017, sides=6, bm=bm, taper=lambda t: 1 - 0.3 * t)  # thumb
        part(mesh('Hand' + name[-1], finish(bm), 'Skin', arm), 'skin')
        if name == 'ArmR':
            staff = empty('Staff', arm, (0, 0, -0.66))
            rnd = random.Random(3)
            prof = [(-0.75 + i * 0.105, 0.03 + 0.008 * math.sin(i * 1.7) + 0.006 * rnd.random()) for i in range(20)]
            prof[0] = (-0.75, 0.02)
            bm = lathe(prof, seg=9, center=lambda z: (0.02 * math.sin(z * 3), 0.016 * math.sin(z * 5 + 1)),
                       radial=lambda a, z, r: r * (1 + 0.18 * math.sin(a * 3 + z * 11)), cap_bottom=True, rref=0.04)
            for k in range(4):     # gnarled roots at the top, twisting up around the orb
                ang = TAU * k / 4 + 0.3
                pts = []
                for i in range(9):
                    t = i / 8
                    rr = 0.03 + 0.12 * math.sin(t * math.pi * 0.9)
                    pts.append(Vector((rr * math.cos(ang + t * 1.1), rr * math.sin(ang + t * 1.1), 1.12 + t * 0.32)))
                tube(pts, 0.024, sides=6, bm=bm, taper=lambda t: 1 - 0.7 * t)
            part(mesh('Shaft', finish(bm), 'Wood', staff), 'wood')
            empty('Orb', staff, (0, 0, 1.3))

    # Each arm is shaded only by itself: in the rest pose the staff and hands sit inside the
    # robe, and the TV swings them out, so occlusion from the body would be wrong.
    meshes = lambda objs: [o for o in objs if o.type == 'MESH']
    arms = [bpy.data.objects[n] for n in ('ArmR', 'ArmL')]
    arm_parts = {o for a in arms for o in a.children_recursive}
    vertex_ao(meshes([o for o in root.children_recursive if o not in arm_parts]), dist=0.3, floor=0.0)
    for a in arms:
        vertex_ao(meshes(a.children_recursive), dist=0.25, lift=0.15)
    export('wizard')


# ---------------------------------------------------------------- baked ambient occlusion
def vertex_ao(objs, dist=0.35, rays=48, floor=None, power=1.0, lift=0.0):
    """Bake ambient occlusion into a vertex-colour attribute by ray-casting each vertex's
    hemisphere against all the given objects (and optionally a ground plane at z=floor).
    Done in Python rather than with Cycles: free to draw on the Pi, no texture needed."""
    from mathutils.bvhtree import BVHTree
    verts, polys = [], []
    for o in objs:
        mw, base = o.matrix_world, len(verts)
        verts += [mw @ v.co for v in o.data.vertices]
        polys += [[base + i for i in p.vertices] for p in o.data.polygons]
    if floor is not None:
        base = len(verts)
        verts += [Vector((x, y, floor)) for x, y in ((-50, -50), (50, -50), (50, 50), (-50, 50))]
        polys.append([base, base + 1, base + 2, base + 3])
    tree = BVHTree.FromPolygons(verts, polys)
    dirs = []                                  # cosine-weighted hemisphere (z up)
    for i in range(rays):
        u, v = (i + 0.5) / rays, (i * 0.618034) % 1
        r, phi = math.sqrt(u), TAU * v
        dirs.append(Vector((r * math.cos(phi), r * math.sin(phi), math.sqrt(1 - u))))
    for o in objs:
        me, mw = o.data, o.matrix_world
        nm = mw.to_3x3().inverted().transposed()
        attr = me.color_attributes.new('Col', 'BYTE_COLOR', 'POINT')
        for v in me.vertices:
            p = mw @ v.co
            n = (nm @ v.normal).normalized()
            t = n.orthogonal().normalized()
            b = n.cross(t)
            occ = 0.0
            for d in dirs:
                w = t * d.x + b * d.y + n * d.z
                hit = tree.ray_cast(p + n * 0.003, w, dist)
                if hit[0] is not None:
                    occ += 1 - hit[3] / dist
            ao = lift + (1 - lift) * max(0.0, 1 - occ / rays) ** power
            attr.data[v.index].color = (ao, ao, ao, 1)
        me.color_attributes.active_color = attr


# ---------------------------------------------------------------- shared bits for buildings
def rock_lump(bm, center, size, rnd, stretch=(1, 1, 0.7), subdiv=2, amp=0.35, freq=1.8):
    ret = bmesh.ops.create_icosphere(bm, subdivisions=subdiv, radius=size)
    seed = Vector((rnd.uniform(0, 100), rnd.uniform(0, 100), rnd.uniform(0, 100)))
    for v in ret['verts']:
        n = v.co.normalized()
        d = noise.fractal(v.co * freq / size + seed, 0.6, 2.0, 4)
        v.co = Vector((v.co.x * stretch[0], v.co.y * stretch[1], v.co.z * stretch[2])) + n * d * size * amp + center
    return ret['verts']


def arch_outline(w, h, n=8):
    """An arched opening, as (u, v) points from the bottom left, w wide and h tall."""
    r = w / 2
    pts = [(-r, 0), (r, 0), (r, h - r)]
    pts += [(r * math.cos(t), h - r + r * math.sin(t)) for t in [math.pi * k / n for k in range(1, n)]]
    return pts + [(-r, h - r)]


def place_flat(pts, origin, angle, out=0.0):
    """Map (u, v) points onto a wall facing direction `angle` (radians, 0 = +X) at origin."""
    ox, oy, oz = origin
    c, s = math.cos(angle), math.sin(angle)
    return [Vector((ox + c * out - s * u, oy + s * out + c * u, oz + v)) for u, v in pts]


def place_round(pts, cx, cy, radius_at, angle, z0, out=0.015):
    """Map (u, v) points onto a round wall (radius_at(z)) around (cx, cy), centred on `angle`."""
    res = []
    for u, v in pts:
        z = z0 + v
        r = radius_at(z) + out
        a = angle + u / r
        res.append(Vector((cx + r * math.cos(a), cy + r * math.sin(a), z)))
    return res


def window(lit, frame, pts3d, frame_r=0.06):
    """A glowing pane plus a stone surround along its outline."""
    lit.faces.new([lit.verts.new(p) for p in pts3d])
    if frame is not None:
        ring = pts3d + [pts3d[0]]
        tube(ring, frame_r, sides=5, bm=frame)


def glow_marker(parent, name, loc):
    """Empties named Glow… tell the TV where to put a cheap glow sprite (no real light)."""
    return empty(name, parent, loc)


# ---------------------------------------------------------------- the pedestal tower
TOWER_R = 1.9          # top radius; matches PEDESTAL_R in public/tv/scene.js
WATER = -6.0
BASE = WATER - 1.5


def tower_radius(z):
    return TOWER_R + 0.045 * -z


def build_tower():
    """A round stone tower rising out of the lake on a rocky islet. Faces -Y (toward the rival)."""
    reset()
    root = empty('Tower')
    rings = [BASE + (0 - BASE) * k / 14 for k in range(15)]
    bm = lathe([(z, tower_radius(z)) for z in rings], seg=48, rref=TOWER_R)
    mesh('Shaft', finish(bm), 'Brick', root, angle=60)

    stone, lit = bmesh.new(), bmesh.new()
    for zb, h in ((-2.4, 0.22), (-4.4, 0.22), (WATER + 0.25, 0.45)):       # protruding stone bands
        r = tower_radius(zb) + 0.08
        lathe([(zb - h / 2 - 0.03, r - 0.08), (zb - h / 2, r), (zb + h / 2, r), (zb + h / 2 + 0.04, r - 0.08)], seg=48, bm=stone, rref=r)
    lathe([(-0.62, tower_radius(-0.62)), (-0.6, 2.06), (0.0, 2.06), (0.0, 1.98)], seg=48, bm=stone, rref=2.0)   # parapet ledge
    for i in range(24):                                                     # corbels under the ledge
        a = TAU * (i + 0.5) / 24
        fs = box(stone, 0, 0, 0, 0.16, 0.18, 0.32)
        for v in {v for f in fs for v in f.verts}:
            k = (v.co.z + 0.16) / 0.32
            v.co.y = v.co.y * (0.4 + 0.6 * k) + (tower_radius(-0.78) + 0.02 + 0.06 * k)
            v.co.z += -0.78
        rotate_faces(stone, fs, a - math.pi / 2)

    front = -math.pi / 2
    # arched windows: two on the front (seen by the rival), more around the sides and back
    for ang, z, w, h in ((front - 0.62, -2.15, 0.42, 0.85), (front + 0.62, -3.9, 0.42, 0.85), (front + 0.15, -5.3, 0.36, 0.6),
                         (0.15, -1.9, 0.4, 0.8), (math.pi - 0.15, -1.9, 0.4, 0.8), (0.4, -4.0, 0.36, 0.7), (math.pi - 0.4, -4.0, 0.36, 0.7),
                         (math.pi / 2 + 0.6, -3.0, 0.36, 0.7), (math.pi / 2 - 0.6, -3.0, 0.36, 0.7)):
        window(lit, stone, place_round(arch_outline(w, h), 0, 0, tower_radius, ang, z), 0.05)
    # a door at the back, at the waterline, with steps down onto the rocks
    door = place_round(arch_outline(0.95, 1.7, 10), 0, 0, tower_radius, math.pi / 2, WATER + 0.5)
    window(lit, stone, door, 0.09)
    for k in range(3):
        y = tower_radius(WATER) + 0.3 + k * 0.35
        box(stone, 0, y, WATER + 0.38 - k * 0.2, 1.3, 0.4, 0.2)
    box_uv(stone)
    mesh('Stonework', finish(stone), 'Stone', root, angle=35)
    mesh('Windows', lit, 'WindowLit', root, smooth=False)
    glow_marker(root, 'GlowDoor', (0, tower_radius(WATER) + 0.6, WATER + 1.1))

    bm = bmesh.new()                                                         # cobbled deck
    lathe([(0.0, 2.0), (0.001, 0.001)], seg=48, bm=bm)
    box_uv(bm)
    mesh('Deck', finish(bm), 'Cobble', root)

    bm = bmesh.new()                                                         # merlons, open toward the rival
    r = random.Random(11)
    for i in range(18):
        a = TAU * i / 18 + r.uniform(-0.03, 0.03)
        if abs(math.atan2(math.sin(a - front), math.cos(a - front))) < 0.8:
            continue
        # weathered blocks: each its own size, bevelled, chipped and a little out of true
        h = r.uniform(0.3, 0.5) * (0.6 if r.random() < 0.15 else 1)
        fs = box(bm, 0, 1.88, 0.0 + h / 2, r.uniform(0.38, 0.5), r.uniform(0.28, 0.34), h, taper=r.uniform(0.86, 0.97))
        edges = list({e for f in fs for e in f.edges})
        bmesh.ops.bevel(bm, geom=edges, offset=0.025, segments=1, affect='EDGES', profile=0.5)
        new_faces = [f for f in bm.faces if all(abs(v.co.y - 1.88) < 0.3 and abs(v.co.x) < 0.4 and v.co.z > -0.05 for v in f.verts) and not f.tag]
        moved = {v for f in new_faces for v in f.verts}
        seed = Vector((r.uniform(0, 50), r.uniform(0, 50), 0))
        tilt = r.uniform(-0.06, 0.06)
        for v in moved:
            v.co += Vector((noise.noise(v.co * 7 + seed), noise.noise(v.co * 7 + seed + Vector((3, 0, 0))), noise.noise(v.co * 7 - seed))) * 0.03
            v.co.x += v.co.z * tilt
        rotate_faces(bm, new_faces, a - math.pi / 2)
        for f in new_faces:
            f.tag = True
    box_uv(bm)
    mesh('Merlons', finish(bm), 'Brick', root, angle=30)

    # wall lanterns either side of the front, on iron brackets
    iron, glass = bmesh.new(), bmesh.new()
    for side in (-1, 1):
        a = front + side * 1.05
        r = tower_radius(-1.0)
        c, s = math.cos(a), math.sin(a)
        p0 = Vector((c * r, s * r, -1.05))
        p1 = Vector((c * (r + 0.35), s * (r + 0.35), -1.0))
        tube([p0, p0 + (p1 - p0) * 0.5 + Vector((0, 0, 0.08)), p1], 0.025, sides=5, bm=iron)
        box(glass, p1.x, p1.y, -1.22, 0.16, 0.16, 0.24)
        box(iron, p1.x, p1.y, -1.06, 0.22, 0.22, 0.06, taper=0.4)
        glow_marker(root, f'GlowLamp{side}', (p1.x, p1.y, -1.22))
    mesh('Iron', finish(iron), 'Iron', root, angle=50)
    mesh('LampGlass', glass, 'WindowLit', root, smooth=False)

    # the player's banners hanging from the ledge, either side of the front
    bm = bmesh.new()
    uv = uv_layer(bm)
    for side in (-1, 1):
        a = front + side * 0.55
        rows = []
        for k in range(9):
            t = k / 8
            z = -0.68 - t * 1.4
            row = [place_round([(u, 0)], 0, 0, tower_radius, a, z, 0.06 + 0.04 * math.sin(t * 3.5))[0] for u in (-0.25, 0.25)]
            rows.append([bm.verts.new(p) for p in row])
        tip = bm.verts.new(place_round([(0, 0)], 0, 0, tower_radius, a, -0.68 - 1.4 - 0.3, 0.08)[0])
        for k in range(8):
            bm.faces.new((rows[k][0], rows[k][1], rows[k + 1][1], rows[k + 1][0]))
        bm.faces.new((rows[8][0], rows[8][1], tip))
    for f in bm.faces:
        for l in f.loops:
            l[uv].uv = (math.atan2(l.vert.co.y, l.vert.co.x) * 2, l.vert.co.z)
    mesh('Banners', finish(bm), 'Banner', root, angle=60)

    bm = bmesh.new()                                                         # the rocky islet
    rnd = random.Random(7)
    for i in range(22):
        a = TAU * i / 22 + rnd.uniform(-0.15, 0.15)
        r = tower_radius(WATER) + rnd.uniform(0.0, 0.9)
        rock_lump(bm, Vector((r * math.cos(a), r * math.sin(a), WATER + rnd.uniform(-0.35, 0.05))), rnd.uniform(0.4, 0.95), rnd)
    box_uv(bm)
    mesh('Rocks', finish(bm), 'Rock', root, angle=35)
    export('tower')


# ---------------------------------------------------------------- castles
def round_tower(wall, roof, lit, frame, x, y, r, h, roof_h, wins=(), seed=0):
    rad = lambda z: r * (1.06 - 0.06 * min(1, z / (h * 0.5)))
    lathe([(0, r * 1.06), (h * 0.5, r), (h, r)], seg=24, center=lambda z: (x, y), bm=wall, rref=r)
    lathe([(h, r), (h + 0.05, r * 1.15), (h + 0.6, r * 1.15), (h + 0.6, r * 0.95)], seg=24, center=lambda z: (x, y), bm=wall, rref=r)
    for i in range(10):
        a = TAU * i / 10
        px, py = x + math.cos(a) * r * 1.05, y + math.sin(a) * r * 1.05
        fs = box(wall, px, py, h + 0.85, 0.45, 0.3, 0.5)
        rotate_faces(wall, fs, a - math.pi / 2, (px, py, 0))
    rr = r * 1.32
    prof = [(h + 0.3, rr), (h + 0.55, rr * 0.92)] + [(h + 0.55 + roof_h * t, rr * 0.9 * (1 - t) ** 1.3 + 0.02) for t in [i / 10 for i in range(1, 11)]]
    lathe(prof, seg=24, center=lambda z: (x, y), cap_bottom=True, bm=roof, rref=rr,
          radial=lambda a, z, rv: rv * (1 + 0.03 * math.sin(a * 12)))
    for ang, z in wins:
        window(lit, frame, place_round(arch_outline(0.5, 0.95), x, y, rad, ang, z), 0.05)
    return h + 0.55 + roof_h


def crenellate(bm, x0, y0, x1, y1, z, step=1.0):
    n = max(1, int(math.hypot(x1 - x0, y1 - y0) / step))
    for i in range(n):
        t = (i + 0.5) / n
        box(bm, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, z + 0.3, 0.55, 0.55, 0.6)


def build_castle():
    """A fairy-tale castle: curtain walls, round towers with purple cone roofs, a gatehouse,
    a keep with a tall tower, and lots of warmly lit windows. The gate faces -Y."""
    reset()
    root = empty('Castle')
    wall, roof, lit, frame, gold, dark, flag = (bmesh.new() for _ in range(7))
    W, D, H = 16, 10, 6.5
    F = -math.pi / 2                                        # facing -Y
    for (cx, cy, sx, sy) in ((0, -D / 2, W, 1), (0, D / 2, W, 1), (-W / 2, 0, 1, D), (W / 2, 0, 1, D)):
        box(wall, cx, cy, H / 2, sx, sy, H)
    for (x0, y0, x1, y1) in ((-W / 2, -D / 2 - 0.25, W / 2, -D / 2 - 0.25), (-W / 2, D / 2 + 0.25, W / 2, D / 2 + 0.25),
                             (-W / 2 - 0.25, -D / 2, -W / 2 - 0.25, D / 2), (W / 2 + 0.25, -D / 2, W / 2 + 0.25, D / 2)):
        crenellate(wall, x0, y0, x1, y1, H)
    for x in (-5.5, -3.2, 3.2, 5.5):                         # windows along the front wall
        window(lit, frame, place_flat(arch_outline(0.55, 1.0), (x, -D / 2, 3.4), F, 0.51), 0.05)
    for y in (-2, 1.5):                                     # and the side walls
        for sx in (-1, 1):
            window(lit, frame, place_flat(arch_outline(0.55, 1.0), (sx * W / 2, y, 3.4), 0 if sx > 0 else math.pi, 0.51), 0.05)
    tops = []
    for (x, y) in ((-W / 2, -D / 2), (W / 2, -D / 2), (-W / 2, D / 2), (W / 2, D / 2)):
        out = math.atan2(y, x)
        tops.append((x, y, round_tower(wall, roof, lit, frame, x, y, 1.7, 10.5, 5.0, ((F, 4.0), (F + 0.9 * (1 if x > 0 else -1), 7.2), (out, 5.6)))))
    for x in (-2.1, 2.1):                                   # gatehouse
        tops.append((x, -D / 2 - 0.5, round_tower(wall, roof, lit, frame, x, -D / 2 - 0.5, 1.1, 8.5, 3.4, ((F, 5.8),))))
    box(wall, 0, -D / 2 - 0.25, 4.75, 3.4, 1.7, 9.5)
    crenellate(wall, -1.7, -D / 2 - 1.15, 1.7, -D / 2 - 1.15, 9.5, 0.8)
    gate = place_flat(arch_outline(2.0, 3.2, 10), (0, -D / 2 - 1.1, 0), F, 0.01)
    window(dark, frame, gate, 0.12)
    inner = place_flat(arch_outline(1.5, 2.6, 10), (0, -D / 2 - 0.5, 0), F, 0.0)
    lit.faces.new([lit.verts.new(p) for p in inner])         # warm light glowing through the gate
    for x in (-0.6, 0.6):
        window(lit, frame, place_flat(arch_outline(0.45, 0.9), (x, -D / 2 - 1.1, 6.0), F, 0.01), 0.05)
    glow_marker(root, 'GlowGate', (0, -D / 2 - 1.6, 1.4))
    box(wall, 0, 1.4, 6, 7, 5.4, 12)                        # keep
    crenellate(wall, -3.5, -1.35 - 0.25, 3.5, -1.35 - 0.25, 12)
    crenellate(wall, -3.5, 4.1 + 0.25, 3.5, 4.1 + 0.25, 12)
    for i in range(4):
        for z in (7.4, 9.8):
            window(lit, frame, place_flat(arch_outline(0.55, 1.05), (-2.4 + i * 1.6, -1.3, z), F, 0.01), 0.05)
    tops.append((1.2, 2.2, round_tower(wall, roof, lit, frame, 1.2, 2.2, 2.0, 18.5, 6.5, ((F, 13.5), (F, 15.8), (0.0, 14.5), (math.pi, 14.5)))))
    for x, y, top in tops:                                  # gold finials and pennants
        sphere(gold, (x, y, top + 0.15), 0.2, (1, 1, 1), 10, 8)
        tube([Vector((x, y, top + 0.2)), Vector((x, y, top + 1.6))], 0.035, sides=5, bm=gold)
        vs = [flag.verts.new(p) for p in ((x, y, top + 1.55), (x, y, top + 1.05), (x + 1.1, y + 0.1, top + 1.2), (x + 1.2, y + 0.05, top + 1.4))]
        flag.faces.new(vs)
    for bm_, name, mat, sm in ((wall, 'Walls', 'Brick', False), (roof, 'Roofs', 'Roof', True), (frame, 'Trim', 'Stone', True),
                               (gold, 'Finials', 'Gold', True), (lit, 'Windows', 'WindowLit', False), (dark, 'Gate', 'Dark', False),
                               (flag, 'Flags', 'Flag', False)):
        box_uv(bm_)
        mesh(name, finish(bm_) if mat not in ('WindowLit', 'Dark', 'Flag') else bm_, mat, root, smooth=sm, angle=50)
    export('castle')


# ---------------------------------------------------------------- cottages
def build_cottage(variant):
    """Stone cottages with lit windows. Variant 1: a long slate-roofed house with a chimney;
    variant 2: a taller, narrower house with a thatched roof and a dormer. The door faces -Y."""
    reset()
    root = empty('Cottage')
    walls, roof, wood, lit, chim = (bmesh.new() for _ in range(5))
    W, D, H, pitch = ((5.0, 3.8, 2.7, 1.6), (3.8, 3.4, 3.6, 2.1))[variant - 1]
    F = -math.pi / 2
    box(walls, 0, 0, H / 2, W, D, H)
    for sx in (-1, 1):                                       # gable ends
        x = sx * W / 2
        walls.faces.new([walls.verts.new(p) for p in ((x, -D / 2, H), (x, D / 2, H), (x, 0, H + pitch))][::sx])
    thick = 0.14 if variant == 1 else 0.3
    for sy in (-1, 1):                                       # roof slabs with overhang
        y0, z0, z1 = sy * (D / 2 + 0.45), H - 0.3 * pitch / 1.6, H + pitch + 0.12
        x0, x1 = -W / 2 - 0.35, W / 2 + 0.35
        v = [roof.verts.new(p) for p in ((x0, y0, z0), (x1, y0, z0), (x1, 0, z1), (x0, 0, z1),
                                          (x0, y0, z0 + thick), (x1, y0, z0 + thick), (x1, 0, z1 + thick), (x0, 0, z1 + thick))]
        for q in ((0, 1, 2, 3), (4, 7, 6, 5), (0, 4, 5, 1), (1, 5, 6, 2), (3, 2, 6, 7), (0, 3, 7, 4)):
            roof.faces.new([v[i] for i in q])
    box(roof, 0, 0, H + pitch + 0.1 + thick, W + 0.8, 0.32, 0.16)
    cx = W / 2 - 0.9
    box(chim, cx, 0.55, H + pitch * 0.6, 0.7, 0.7, pitch * 1.3 + 1.0)
    box(chim, cx, 0.55, H + pitch * 1.25 + 0.55, 0.85, 0.85, 0.14)
    # door with a canopy; windows with frames and glazing bars; a lantern by the door
    box(wood, 0, -D / 2 - 0.03, 0.85, 0.95, 0.06, 1.7)
    box(wood, 0, -D / 2 - 0.4, 2.05, 1.5, 0.75, 0.08)
    wins = [(-1.5, 1.45), (1.5, 1.45)] if variant == 1 else [(-1.0, 1.4), (1.0, 1.4), (0, 2.75)]
    for x, z in wins:
        box(lit, x, -D / 2 - 0.02, z, 0.75, 0.02, 0.8)
        for (dx, dz, sx, sz) in ((0, 0.43, 0.95, 0.1), (0, -0.43, 0.95, 0.1), (0.42, 0, 0.1, 0.95), (-0.42, 0, 0.1, 0.95), (0, 0, 0.05, 0.8), (0, 0, 0.75, 0.05)):
            box(wood, x + dx, -D / 2 - 0.05, z + dz, sx, 0.06, sz)
    for sx in (-1, 1):
        box(lit, sx * (W / 2 + 0.01), 0.3, 1.45, 0.02, 0.7, 0.75)
    box(lit, 0, D / 2 + 0.01, 1.45, 0.7, 0.02, 0.75)
    box(lit, 0.68, -D / 2 - 0.16, 1.9, 0.15, 0.15, 0.22)
    glow_marker(root, 'GlowLamp', (0.68, -D / 2 - 0.3, 1.9))
    for bm_, name, mat in ((walls, 'Walls', 'Brick'), (roof, 'Roof', 'Slate' if variant == 1 else 'Thatch'), (wood, 'Woodwork', 'Wood'),
                           (lit, 'Windows', 'WindowLit'), (chim, 'Chimney', 'Stone')):
        box_uv(bm_)
        mesh(name, finish(bm_), mat, root, smooth=False)
    export(f'cottage{variant}')


# ---------------------------------------------------------------- lamp post
def build_lamp():
    reset()
    root = empty('Lamp')
    iron, glass, stone = bmesh.new(), bmesh.new(), bmesh.new()
    box(stone, 0, 0, 0.15, 0.42, 0.42, 0.3, taper=0.8)
    lathe([(0.3, 0.075), (0.45, 0.05), (2.3, 0.04), (2.35, 0.07), (2.42, 0.07)], seg=8, bm=iron, rref=0.06)
    for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1)):                 # lantern frame
        box(iron, sx * 0.12, sy * 0.12, 2.62, 0.03, 0.03, 0.38)
    box(iron, 0, 0, 2.44, 0.3, 0.3, 0.04)
    box(iron, 0, 0, 2.88, 0.36, 0.36, 0.2, taper=0.15)
    sphere(iron, (0, 0, 3.0), 0.04, (1, 1, 1), 8, 6)
    box(glass, 0, 0, 2.63, 0.22, 0.22, 0.34)
    glow_marker(root, 'GlowLamp', (0, 0, 2.63))
    box_uv(stone)
    mesh('Base', finish(stone), 'Stone', root, smooth=False)
    mesh('Iron', finish(iron), 'Iron', root, angle=45)
    mesh('Glass', finish(glass), 'WindowLit', root, smooth=False)
    export('lamp')


# ---------------------------------------------------------------- trees and shrubs
def skin_skeleton(rnd, height, depth, spread, root_r=0.3):
    """A branching skeleton as a mesh with skin radii. Returns (bm, branch tips)."""
    bm = bmesh.new()
    skin = bm.verts.layers.skin.verify()
    tips = []

    def vert(co, r):
        v = bm.verts.new(co)
        v[skin].radius = (r, r)
        return v

    def grow(v, d, length, r, depth):
        steps = 4
        prev = v
        for s in range(steps):
            d = (d + Vector((rnd.uniform(-0.35, 0.35), rnd.uniform(-0.35, 0.35), rnd.uniform(-0.05, 0.25)))).normalized()
            rr = r * (1 - 0.7 * (s + 1) / steps) + 0.015
            nv = vert(prev.co + d * length / steps, rr)
            bm.edges.new((prev, nv))
            if depth > 0 and s >= 1 and rnd.random() < 0.6:
                side = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), rnd.uniform(0.3, 1.0) * spread)).normalized()
                grow(nv, side, length * rnd.uniform(0.5, 0.7), rr * 0.8, depth - 1)
            prev = nv
        tips.append(prev.co.copy())

    root = vert((0, 0, -0.3), root_r * 1.3)
    root[skin].use_root = True
    for k in range(4):
        a = TAU * k / 4 + rnd.uniform(-0.4, 0.4)
        bm.edges.new((root, vert((math.cos(a) * root_r * 2.4, math.sin(a) * root_r * 2.4, -0.35), 0.05)))
    trunk = vert((0, 0, height * 0.18), root_r)
    bm.edges.new((root, trunk))
    grow(trunk, Vector((rnd.uniform(-0.15, 0.15), rnd.uniform(-0.15, 0.15), 1)).normalized(), height * 0.75, root_r * 0.95, depth)
    return bm, tips


def skin_to_mesh(name, bm, subsurf, mat, parent):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    o.parent = parent
    o.modifiers.new('Skin', 'SKIN')
    if subsurf:
        o.modifiers.new('Smooth', 'SUBSURF').levels = subsurf
    bpy.ops.object.select_all(action='DESELECT')
    bpy.context.view_layer.objects.active = o
    o.select_set(True)
    bpy.ops.object.convert(target='MESH')
    bm = bmesh.new()
    bm.from_mesh(o.data)
    for v in bm.verts:
        v.co += v.normal * 0.03 * noise.fractal(v.co * 3, 0.5, 2.0, 3)
    box_uv(bm)
    bm.to_mesh(o.data)
    bm.free()
    o.data.materials.append(material(mat))
    for p in o.data.polygons:
        p.use_smooth = True
    return o


def build_oak(seed):
    """A broad leafy tree: a gnarled trunk under a canopy of lumpy foliage clumps."""
    reset()
    rnd = random.Random(seed)
    root = empty('Tree')
    h = rnd.uniform(6.5, 8.5)
    lean = Vector((rnd.uniform(-0.4, 0.4), rnd.uniform(-0.4, 0.4), 0))
    trunk_top = Vector((0, 0, h * 0.55)) + lean
    bm = lathe([(-0.3, 0.55), (0.0, 0.42), (0.35, 0.3), (h * 0.3, 0.25), (h * 0.55, 0.2)], seg=8, rref=0.3,
               center=lambda z: (lean.x * (z / (h * 0.55)) ** 2, lean.y * (z / (h * 0.55)) ** 2),
               radial=lambda a, z, r: r * (1 + (0.35 * abs(math.sin(a * 2)) if z < 0.2 else 0.06 * math.sin(a * 3 + z))))
    for k in range(4):                        # boughs up into the canopy
        a = TAU * k / 4 + rnd.uniform(-0.3, 0.3)
        end = trunk_top + Vector((math.cos(a) * 1.6, math.sin(a) * 1.6, rnd.uniform(0.8, 1.6)))
        pts = [trunk_top.lerp(end, t) + Vector((0, 0, 0.3 * math.sin(t * math.pi))) for t in (0, 0.35, 0.7, 1.0)]
        tube(pts, 0.17, sides=5, bm=bm, taper=lambda t: 1 - 0.75 * t)
    box_uv(bm)
    mesh('Trunk', finish(bm), 'Bark', root)
    bm = bmesh.new()
    mid = trunk_top + Vector((0, 0, 1.0))
    clumps = [(mid + Vector((0, 0, 1.2)), 1.9)]
    n = 7
    for i in range(n):                       # a ring of clumps, alternately higher and lower
        a = TAU * i / n + rnd.uniform(-0.25, 0.25)
        rr = rnd.uniform(1.5, 2.1)
        clumps.append((mid + Vector((math.cos(a) * rr, math.sin(a) * rr, (0.5 if i % 2 else -0.4) + rnd.uniform(-0.3, 0.3))), rnd.uniform(1.2, 1.6)))
    for c, size in clumps:
        rock_lump(bm, c, size, rnd, (1, 1, 0.8), amp=0.22, freq=1.4)
    box_uv(bm)
    mesh('Foliage', finish(bm), 'Leaves', root, angle=70)
    vertex_ao([o for o in root.children if o.type == 'MESH'], dist=1.2, rays=32, floor=0.0, lift=0.35)
    export(f'oak{seed}')


def build_pine(seed):
    """A conifer: a straight trunk under stacked, drooping, ragged tiers."""
    reset()
    rnd = random.Random(seed)
    root = empty('Tree')
    h = rnd.uniform(7, 10)
    bm = lathe([(-0.2, 0.28), (h * 0.3, 0.18), (h * 0.9, 0.04)], seg=7, rref=0.2)
    box_uv(bm)
    mesh('Trunk', finish(bm), 'Bark', root)
    bm = bmesh.new()
    tiers = 6
    for k in range(tiers):
        t = k / tiers
        z0 = h * (0.2 + 0.72 * t)
        r = 2.3 * (1 - t) ** 0.9 + 0.35
        th = h * 0.27 * (1 - 0.4 * t)
        lathe([(z0 - 0.25 * r, r), (z0 + th * 0.45, r * 0.5), (z0 + th, 0.03)], seg=14, bm=bm, cap_bottom=True, rref=r,
              radial=lambda a, z, rr, k=k: rr * (1 + 0.16 * abs(math.sin(a * 7 + k)) - 0.08 + 0.06 * rnd.random()),
              zfun=lambda a, z, rr, k=k: z - 0.18 * abs(math.sin(a * 7 + k)) * rr / 2)
    box_uv(bm)
    mesh('Foliage', finish(bm), 'Pine', root, angle=80)
    vertex_ao([o for o in root.children if o.type == 'MESH'], dist=1.2, rays=32, floor=0.0, lift=0.3)
    export(f'pine{seed}')


def build_deadtree(seed):
    reset()
    rnd = random.Random(seed)
    root = empty('Tree')
    bm, tips = skin_skeleton(rnd, rnd.uniform(5, 6.5), 2, 0.6, 0.27)
    skin_to_mesh('Trunk', bm, 0, 'Bark', root)
    export(f'deadtree{seed}')


def build_shrub(seed):
    reset()
    rnd = random.Random(seed)
    root = empty('Shrub')
    bm = bmesh.new()
    for i in range(3):
        a = TAU * i / 3 + rnd.uniform(-0.5, 0.5)
        r = rnd.uniform(0.0, 0.5)
        size = rnd.uniform(0.45, 0.75)
        rock_lump(bm, Vector((math.cos(a) * r, math.sin(a) * r, size * 0.45)), size, rnd, (1, 1, 0.75), subdiv=2, amp=0.2, freq=1.4)
    box_uv(bm)
    mesh('Foliage', finish(bm), 'Leaves', root, angle=80)
    vertex_ao([o for o in root.children if o.type == 'MESH'], dist=0.6, rays=24, floor=0.0, lift=0.35)
    export(f'shrub{seed}')


def build_crag(seed):
    """Weathered rock spires for the lake shore."""
    reset()
    rnd = random.Random(seed)
    bm = bmesh.new()
    ret = bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1.0)
    off = Vector((seed * 13.1, seed * 7.7, seed * 3.3))
    height = rnd.uniform(2.2, 3.4)
    lean = Vector((rnd.uniform(-0.25, 0.25), rnd.uniform(-0.25, 0.25), 0))
    for v in ret['verts']:
        p = v.co.copy()
        t = (p.z + 1) / 2
        p.x *= 1 - 0.75 * t ** 1.4
        p.y *= 1 - 0.75 * t ** 1.4
        p.z = t * height - 0.4
        n = v.co.normalized()
        ridges = 0.25 * abs(noise.noise(Vector((math.atan2(v.co.y, v.co.x) * 2.5, 0, seed))))
        p += n * (noise.fractal(v.co * 1.7 + off, 0.55, 2.0, 5) * 0.35 + ridges) * (1 - 0.5 * t)
        p += lean * t * t * height
        v.co = p
    box_uv(bm)
    mesh('Crag', finish(bm), 'Rock', None, smooth=True, angle=28)
    export(f'crag{seed}')


BUILDERS = {
    'wizard': build_wizard, 'tower': build_tower, 'castle': build_castle,
    'cottage1': lambda: build_cottage(1), 'cottage2': lambda: build_cottage(2), 'lamp': build_lamp,
    'oak1': lambda: build_oak(1), 'oak2': lambda: build_oak(2), 'pine1': lambda: build_pine(1), 'pine2': lambda: build_pine(2),
    'deadtree1': lambda: build_deadtree(1), 'shrub1': lambda: build_shrub(1), 'shrub2': lambda: build_shrub(2),
    'crag1': lambda: build_crag(1), 'crag2': lambda: build_crag(2),
}

if __name__ == '__main__':
    for name, fn in BUILDERS.items():
        if not ONLY or name in ONLY:
            fn()
