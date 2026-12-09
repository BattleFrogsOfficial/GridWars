# Renders The Sorcerer's Duel's distant world as pre-rendered panoramas, the way late-90s CGI games did it.
#
#   blender --background --factory-startup --python tools/blender/build_world.py -- [views…] [--quick]
#
# Everything beyond the two towers is modelled, lit and ray-traced here with Cycles: the lake
# with its sheer, broken cliffs, meadows climbing into hills, two giant mountains, castles with
# lit windows, cottages, lamp posts casting pools of light on cobbled paths, trees, moonlight,
# shadows, reflections in the water and distance haze. Each camera of the TV gets a panorama
# rendered from where it stands (views: slot0 slot1 win0 win1 lobby); the TV maps it onto a dome
# behind the live towers, water, wizards and spells. The sky is left transparent so the TV's own
# animated, swirling sky shows through.
#
# Output (then converted to WebP by tools/blender/pack_world.py):
#   build/world/<view>.png   and   public/tv/world/lake.json (the shoreline, for the live water)
#
# Coordinates: Blender (x, y, z) = three.js (x, -z, y). The lane runs along Y.

import bpy, bmesh, json, math, os, random, runpy, sys
from mathutils import Euler, Vector, noise
from mathutils.bvhtree import BVHTree

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, '..', '..'))
ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
QUICK = '--quick' in ARGS
VIEWS_WANTED = [a for a in ARGS if not a.startswith('--')]
M = runpy.run_path(os.path.join(HERE, 'build_models.py'))          # modelling helpers
lathe, tube, mesh, box_uv, finish, rock_lump, uv_layer = (M[k] for k in ('lathe', 'tube', 'mesh', 'box_uv', 'finish', 'rock_lump', 'uv_layer'))
TAU = math.tau
WATER = -6.0
PLAYER_Z = 9.0
OUT_PNG = os.path.join(ROOT, 'build', 'world')
OUT_PUB = os.path.join(ROOT, 'public', 'tv', 'world')
rnd = random.Random(1234)


def three(x, y, z):                    # three.js coords -> Blender
    return Vector((x, -z, y))


def smooth(x, a, b):
    t = min(1.0, max(0.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def mix(a, b, t):
    return a + (b - a) * t


def fbm(x, y, s, off, oct=4):
    """Perlin fBm mapped to roughly 0..1."""
    v, amp, f, norm = 0.0, 0.5, 1.0, 0.0
    for _ in range(oct):
        v += amp * noise.noise(Vector((x * s * f + off, y * s * f + off * 1.37, off * 0.71)))
        norm += amp
        amp *= 0.5
        f *= 2.03
    return min(1.0, max(0.0, 0.5 + 0.9 * v / norm))


# ---------------------------------------------------------------- the land
PADS = []


def base_height(x, y):
    """Lake round the lane with sheer, uneven cliffs; then land that rolls and climbs away."""
    dl = max(0.0, abs(y) - PLAYER_Z)
    d = math.hypot(x, dl)
    shore = 19 + 10 * fbm(x, y, 0.03, 3.1, 3) + 2.6 * fbm(x, y, 0.16, 1.7, 2)
    # buttresses and gullies: the cliff line juts in and out every few metres
    shore += 3.2 * (noise.ridged_multi_fractal(Vector((x * 0.11, y * 0.11, 5.0)), 1.0, 2.0, 3, 1.0, 1.0) - 0.6)
    top = 2.0 + 7.5 * fbm(x, y, 0.022, 8.3, 3) ** 1.6                   # cliff height varies a lot
    width = 0.35 + 1.4 * fbm(x, y, 0.05, 4.4, 2) ** 2                   # mostly sheer, sometimes broken
    shelf = smooth(fbm(x, y, 0.04, 9.9, 2), 0.55, 0.65)                 # rocky shelves at the foot in places
    r = math.hypot(x, y)
    steep = smooth(fbm(x, y, 0.0045, 31, 3), 0.3, 0.72)
    climb = (4 + 46 * steep) * smooth(r, 30, 420) ** 1.3                # the land climbs, but levels off
    hills = (1.2 + 14 * smooth(r, 30, 200) * (0.5 + steep)) * (fbm(x, y, 0.016, 11, 4) - 0.35)
    roll = 1.3 * fbm(x, y, 0.05, 20, 3) + 0.35 * fbm(x, y, 0.13, 40, 2)
    land = WATER + top + smooth(d, shore, shore + 30) * 1.2 + roll + hills + climb
    floor = mix(WATER - 3.5, WATER + 0.3 + 0.5 * fbm(x, y, 0.3, 2, 2), shelf * smooth(d, shore - 3.0, shore - 1.6))
    # broken faces: in places a ledge part-way up, so the cliff climbs in two steps
    ledge = smooth(fbm(x, y, 0.06, 6.6, 2), 0.42, 0.6) * (1.2 + 2.8 * fbm(x, y, 0.2, 7.7, 2))
    frac = 0.3 + 0.4 * fbm(x, y, 0.09, 2.2, 2)
    t1 = smooth(d, shore, shore + width)
    t2 = smooth(d, shore + ledge, shore + ledge + width * 0.8)
    t = frac * t1 + (1 - frac) * t2
    h = mix(floor, land, t)
    # a jagged lip and rough faces
    face = 4 * t * (1 - t)
    h += face * 1.4 * (noise.noise(Vector((x * 0.9, y * 0.9, 3.3))) + 0.5 * noise.noise(Vector((x * 2.3, y * 2.3, 1.1))))
    return h


def height(x, y):
    h = base_height(x, y)
    for p in PADS:
        h = mix(h, p[3], 1 - smooth(math.hypot(x - p[0], y - p[1]), p[2], p[2] * 2))
    return h


GROUND = []          # BVH trees of the built terrain and mountains


def ground(x, y, r=0.0):
    """Height of the built surface under (x, y); with r, the lowest point within r (for trunks on slopes)."""
    pts = [(x, y)] + ([(x + r, y), (x - r, y), (x, y + r), (x, y - r)] if r else [])
    out = []
    for px, py in pts:
        best = -1e9
        for t in GROUND:
            hit = t.ray_cast(Vector((px, py, 2000)), Vector((0, 0, -1)))
            if hit[0] is not None:
                best = max(best, hit[0].z)
        out.append(best if best > -1e8 else height(px, py))
    return min(out)


def add_pad(x, y, r):
    PADS.append((x, y, r, max(WATER + 2.5, base_height(x, y))))


def grid_coords(dense_half, dense_step, far_half, n_far):
    xs = [-dense_half + i * dense_step for i in range(int(2 * dense_half / dense_step) + 1)]
    out = [dense_half + (far_half - dense_half) * (k / n_far) ** 1.7 for k in range(1, n_far + 1)]
    return [-v for v in reversed(out)] + xs + out


def terrain():
    step = 0.6 if QUICK else 0.3
    xs = grid_coords(52, step, 900, 40 if QUICK else 80)
    ys = grid_coords(70, step, 900, 40 if QUICK else 80)
    me = bpy.data.meshes.new('Terrain')
    verts = [(x, y, height(x, y)) for y in ys for x in xs]
    nx = len(xs)
    faces = [(j * nx + i, j * nx + i + 1, (j + 1) * nx + i + 1, (j + 1) * nx + i) for j in range(len(ys) - 1) for i in range(nx - 1)]
    me.from_pydata(verts, [], faces)
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    o = bpy.data.objects.new('Terrain', me)
    bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(MAT['Ground'])
    print('terrain', len(verts), 'verts')
    return o


def mountain(cx, cy, peak_h, seed, size=420):
    n = 160 if QUICK else 300
    bm = bmesh.new()
    ret = bmesh.ops.create_grid(bm, x_segments=n, y_segments=n, size=size / 2)
    side = -1 if seed else 1
    for v in ret['verts']:
        lx, ly = v.co.x, v.co.y
        d = math.hypot(lx, ly * 1.25) / 190
        p = Vector((lx * 0.012 + seed, ly * 0.012 + seed * 2, seed))
        ridged = noise.ridged_multi_fractal(p, 1.0, 2.1, 7, 1.0, 2.2) / 2.2
        peak = math.exp(-(d * 1.8) ** 2) + 0.55 * math.exp(-(math.hypot(lx - side * 95, ly + 30) / 70) ** 2)
        h = peak_h * peak * (0.45 + 0.7 * ridged) + 6 * noise.noise(Vector((lx * 0.05, ly * 0.05, seed)))
        h *= 1 - smooth(d, 0.75, 1.1)
        v.co = Vector((cx + lx, cy + ly, base_height(cx + lx, cy + ly) - 2 + h))
    me = bpy.data.meshes.new('Mountain')
    bm.to_mesh(me)
    bm.free()
    me.polygons.foreach_set('use_smooth', [True] * len(me.polygons))
    o = bpy.data.objects.new('Mountain', me)
    bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(MAT['Mountain'])
    return o


def shoreline():
    """The lake's outline (three.js x, z): the first land met walking out from the centre."""
    pts = []
    for i in range(360):
        a = TAU * i / 360
        r = 3.0
        while r < 90 and base_height(math.cos(a) * r, math.sin(a) * r) <= WATER + 0.05:
            r += 0.25
        pts.append([round(math.cos(a) * r, 2), round(-math.sin(a) * r, 2)])
    return pts


# ---------------------------------------------------------------- materials (Cycles nodes)
MAT = {}


def node_mat(name, build):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    shader = build(nt)
    nt.links.new(shader, out.inputs['Surface'])
    MAT[name] = m
    return m


def N(nt, kind, **inputs):
    n = nt.nodes.new(kind)
    for k, v in inputs.items():                # node properties first: they switch sockets on/off
        if k.startswith('_'):
            setattr(n, k[1:], v)
    for k, v in inputs.items():
        if k.startswith('_'):
            continue
        if k.isdigit():
            sock = n.inputs[int(k)]
        else:                                  # the Mix node has an A and B per data type
            sock = next(s for s in n.inputs if s.name == k and s.enabled)
        if isinstance(v, bpy.types.NodeSocket):
            nt.links.new(v, sock)
        else:
            sock.default_value = v
    return n


def ramp(nt, fac, stops):
    r = N(nt, 'ShaderNodeValToRGB', Fac=fac)
    els = r.color_ramp.elements
    while len(els) > len(stops):
        els.remove(els[-1])
    while len(els) < len(stops):
        els.new(0.5)
    for e, (pos, col) in zip(els, stops):
        e.position = pos
        e.color = (*col, 1) if len(col) == 3 else col
    return r.outputs['Color']


def bsdf(nt, color, rough=0.85, normal=None, emit=None, emit_strength=0.0, spec=0.3):
    b = N(nt, 'ShaderNodeBsdfPrincipled', Roughness=rough)
    b.inputs['Specular IOR Level'].default_value = spec
    nt.links.new(color, b.inputs['Base Color']) if isinstance(color, bpy.types.NodeSocket) else setattr(b.inputs['Base Color'], 'default_value', (*color, 1))
    if normal is not None:
        nt.links.new(normal, b.inputs['Normal'])
    if emit is not None:
        if isinstance(emit, bpy.types.NodeSocket):
            nt.links.new(emit, b.inputs['Emission Color'])
        else:
            b.inputs['Emission Color'].default_value = (*emit, 1)
        b.inputs['Emission Strength'].default_value = emit_strength
    return b.outputs['BSDF']


def coords(nt, kind='Object', scale=1.0):
    tc = N(nt, 'ShaderNodeTexCoord')
    if scale == 1.0:
        return tc.outputs[kind]
    return N(nt, 'ShaderNodeVectorMath', _operation='SCALE', Vector=tc.outputs[kind], Scale=scale).outputs['Vector']


def bump(nt, height, strength=0.4, dist=0.1, normal=None):
    b = N(nt, 'ShaderNodeBump', Height=height, Strength=strength, Distance=dist)
    if normal is not None:
        nt.links.new(normal, b.inputs['Normal'])
    return b.outputs['Normal']


def noise_tex(nt, vec, scale, detail=6, rough=0.6):
    return N(nt, 'ShaderNodeTexNoise', Vector=vec, Scale=scale, Detail=detail, Roughness=rough).outputs['Fac']


def make_materials():
    # night palette: deep blue-greens; colour only where light falls
    def ground(nt):
        p = coords(nt, 'Object')
        geo = N(nt, 'ShaderNodeNewGeometry')
        nz = N(nt, 'ShaderNodeSeparateXYZ', Vector=geo.outputs['Normal']).outputs['Z']
        z = N(nt, 'ShaderNodeSeparateXYZ', Vector=p).outputs['Z']
        patch = noise_tex(nt, p, 0.04, 4)
        fine = noise_tex(nt, p, 1.8, 8, 0.65)
        grass = ramp(nt, N(nt, 'ShaderNodeMath', _operation='ADD', **{'0': patch, '1': N(nt, 'ShaderNodeMath', _operation='MULTIPLY', **{'0': fine, '1': 0.35}).outputs[0]}).outputs[0],
                     [(0.35, (0.006, 0.02, 0.016)), (0.62, (0.014, 0.05, 0.03)), (0.85, (0.035, 0.075, 0.03))])
        cols = N(nt, 'ShaderNodeVectorMath', _operation='MULTIPLY', **{'0': p, '1': (0.7, 0.7, 0.22)}).outputs[0]
        strata = N(nt, 'ShaderNodeTexVoronoi', Vector=cols, Scale=1.0, Randomness=0.9, _feature='DISTANCE_TO_EDGE').outputs['Distance']
        strata = ramp(nt, strata, [(0.0, (0.45, 0.45, 0.45)), (0.05, (0.8, 0.8, 0.8)), (0.3, (1, 1, 1))])
        rockn = noise_tex(nt, p, 0.9, 8)
        rock = ramp(nt, N(nt, 'ShaderNodeMix', _data_type='FLOAT', Factor=0.5, A=strata, B=rockn).outputs['Result'],
                    [(0.25, (0.012, 0.013, 0.02)), (0.6, (0.035, 0.035, 0.048)), (0.9, (0.07, 0.065, 0.075))])
        moss = ramp(nt, noise_tex(nt, p, 0.35, 3), [(0.5, (0, 0, 0)), (0.65, (1, 1, 1))])
        steep = ramp(nt, nz, [(0.55, (1, 1, 1)), (0.8, (0, 0, 0))])
        rock_mossy = N(nt, 'ShaderNodeMix', _data_type='RGBA', Factor=N(nt, 'ShaderNodeMath', _operation='MULTIPLY', **{'0': moss, '1': 0.6}).outputs[0], A=rock, B=(0.02, 0.05, 0.02, 1)).outputs['Result']
        col = N(nt, 'ShaderNodeMix', _data_type='RGBA', Factor=steep, A=grass, B=rock_mossy).outputs['Result']
        hgt = N(nt, 'ShaderNodeMix', _data_type='FLOAT', Factor=steep, A=fine, B=N(nt, 'ShaderNodeMath', _operation='ADD', **{'0': strata, '1': rockn}).outputs[0]).outputs['Result']
        return bsdf(nt, col, 0.9, bump(nt, hgt, 0.6, 0.15))
    node_mat('Ground', ground)

    def mountain_mat(nt):
        p = coords(nt, 'Object')
        geo = N(nt, 'ShaderNodeNewGeometry')
        nz = N(nt, 'ShaderNodeSeparateXYZ', Vector=geo.outputs['Normal']).outputs['Z']
        z = N(nt, 'ShaderNodeSeparateXYZ', Vector=p).outputs['Z']
        n = noise_tex(nt, p, 0.03, 6)
        zz = N(nt, 'ShaderNodeMath', _operation='ADD', **{'0': z, '1': N(nt, 'ShaderNodeMath', _operation='MULTIPLY', **{'0': n, '1': 40}).outputs[0]}).outputs[0]
        snow_h = ramp(nt, N(nt, 'ShaderNodeMath', _operation='DIVIDE', **{'0': zz, '1': 260}).outputs[0], [(0.38, (0, 0, 0)), (0.46, (1, 1, 1))])
        flat = ramp(nt, nz, [(0.45, (0, 0, 0)), (0.7, (1, 1, 1))])
        snow = N(nt, 'ShaderNodeMath', _operation='MULTIPLY', **{'0': snow_h, '1': flat}).outputs[0]
        rock = ramp(nt, noise_tex(nt, p, 0.08, 8), [(0.3, (0.012, 0.014, 0.025)), (0.75, (0.045, 0.05, 0.07))])
        low = ramp(nt, N(nt, 'ShaderNodeMath', _operation='DIVIDE', **{'0': zz, '1': 260}).outputs[0], [(0.02, (0.02, 0.05, 0.025)), (0.12, (1, 1, 1))])
        rockc = N(nt, 'ShaderNodeMix', _data_type='RGBA', _blend_type='MULTIPLY', Factor=1.0, A=rock, B=low).outputs['Result']
        col = N(nt, 'ShaderNodeMix', _data_type='RGBA', Factor=snow, A=rockc, B=(0.32, 0.36, 0.5, 1)).outputs['Result']
        return bsdf(nt, col, 0.85, bump(nt, noise_tex(nt, p, 0.3, 8), 0.5, 1.0))
    node_mat('Mountain', mountain_mat)

    def water(nt):
        p = coords(nt, 'Object')
        w = N(nt, 'ShaderNodeTexNoise', Vector=N(nt, 'ShaderNodeMapping', Vector=p, Scale=(1, 1, 1)).outputs[0], Scale=0.6, Detail=4).outputs['Fac']
        return bsdf(nt, (0.004, 0.02, 0.025), 0.04, bump(nt, w, 0.05, 0.2), emit=(0.0, 0.14, 0.16), emit_strength=0.02, spec=0.8)
    node_mat('Water', water)

    def brick(nt, base=(0.09, 0.09, 0.085), scale=2.6, mortar=(0.015, 0.018, 0.015)):
        uv = coords(nt, 'UV')
        b = N(nt, 'ShaderNodeTexBrick', Vector=uv, Scale=scale, Color1=(*base, 1), Color2=(base[0] * 0.7, base[1] * 0.72, base[2] * 0.72, 1),
              Mortar=(*mortar, 1), **{'Mortar Size': 0.03, 'Bias': 0.0})
        p = coords(nt, 'Object')
        moss = ramp(nt, noise_tex(nt, p, 0.5, 5), [(0.52, (0, 0, 0)), (0.7, (1, 1, 1))])
        grime = noise_tex(nt, p, 3.0, 8)
        col = N(nt, 'ShaderNodeMix', _data_type='RGBA', Factor=moss, A=b.outputs['Color'], B=(0.02, 0.045, 0.015, 1)).outputs['Result']
        col = N(nt, 'ShaderNodeMix', _data_type='RGBA', _blend_type='MULTIPLY', Factor=0.6, A=col, B=ramp(nt, grime, [(0.3, (0.5, 0.5, 0.5)), (0.7, (1, 1, 1))])).outputs['Result']
        hgt = N(nt, 'ShaderNodeMath', _operation='ADD', **{'0': b.outputs['Fac'], '1': N(nt, 'ShaderNodeMath', _operation='MULTIPLY', **{'0': grime, '1': 0.3}).outputs[0]}).outputs[0]
        return bsdf(nt, col, 0.9, bump(nt, N(nt, 'ShaderNodeMath', _operation='SUBTRACT', **{'0': 1.0, '1': hgt}).outputs[0], 0.7, 0.05))
    node_mat('Brick', brick)
    node_mat('Stone', lambda nt: brick(nt, (0.14, 0.135, 0.12), 1.4))
    node_mat('Cobble', lambda nt: bsdf(nt, ramp(nt, N(nt, 'ShaderNodeTexVoronoi', Vector=coords(nt, 'Object'), Scale=3.5).outputs['Distance'],
                                                [(0.0, (0.03, 0.026, 0.022)), (0.35, (0.018, 0.017, 0.016)), (0.5, (0.005, 0.006, 0.005))]), 0.8,
                                       bump(nt, N(nt, 'ShaderNodeTexVoronoi', Vector=coords(nt, 'Object'), Scale=3.5, _feature='DISTANCE_TO_EDGE').outputs['Distance'], 0.6, 0.05)))

    def shingles(nt, base):
        b = N(nt, 'ShaderNodeTexBrick', Vector=coords(nt, 'UV'), Scale=4.0, Color1=(*base, 1), Color2=tuple(c * 0.6 for c in base) + (1,),
              Mortar=(0.01, 0.005, 0.02, 1), **{'Mortar Size': 0.02, 'Row Height': 0.3, 'Brick Width': 0.4})
        return bsdf(nt, b.outputs['Color'], 0.6, bump(nt, b.outputs['Fac'], 0.5, 0.05), spec=0.5)
    node_mat('Roof', lambda nt: shingles(nt, (0.16, 0.05, 0.4)))
    node_mat('Slate', lambda nt: shingles(nt, (0.06, 0.07, 0.12)))
    node_mat('Thatch', lambda nt: bsdf(nt, ramp(nt, N(nt, 'ShaderNodeTexWave', Vector=coords(nt, 'Object'), Scale=6, Distortion=8, _bands_direction='Z').outputs['Fac'],
                                                [(0.2, (0.08, 0.055, 0.02)), (0.8, (0.22, 0.16, 0.07))]), 0.95))
    node_mat('Wood', lambda nt: bsdf(nt, ramp(nt, noise_tex(nt, coords(nt, 'Object', 1), 6, 6), [(0.3, (0.03, 0.015, 0.008)), (0.7, (0.09, 0.05, 0.025))]), 0.8))
    node_mat('Iron', lambda nt: bsdf(nt, (0.02, 0.02, 0.025), 0.4, spec=0.6))
    node_mat('Gold', lambda nt: bsdf(nt, (0.8, 0.55, 0.15), 0.3, emit=(1, 0.6, 0.2), emit_strength=0.3, spec=0.8))
    node_mat('Flag', lambda nt: bsdf(nt, (0.25, 0.06, 0.55), 0.7, emit=(0.3, 0.08, 0.6), emit_strength=0.4))
    node_mat('Banner', lambda nt: bsdf(nt, (0.3, 0.05, 0.08), 0.7))
    node_mat('Dark', lambda nt: bsdf(nt, (0.005, 0.004, 0.006), 0.9))
    node_mat('WindowLit', lambda nt: N(nt, 'ShaderNodeEmission', Color=(1.0, 0.5, 0.15, 1), Strength=26.0).outputs[0])
    node_mat('Lamp', lambda nt: N(nt, 'ShaderNodeEmission', Color=(1.0, 0.65, 0.3, 1), Strength=60.0).outputs[0])

    def foliage(nt, dark, light):
        p = coords(nt, 'Object')
        leaf = N(nt, 'ShaderNodeTexVoronoi', Vector=p, Scale=9.0).outputs['Distance']
        n = noise_tex(nt, p, 0.6, 4)
        col = ramp(nt, N(nt, 'ShaderNodeMix', _data_type='FLOAT', Factor=0.6, A=leaf, B=n).outputs['Result'], [(0.2, dark), (0.75, light)])
        b = N(nt, 'ShaderNodeBsdfPrincipled', Roughness=0.7)
        nt.links.new(col, b.inputs['Base Color'])
        b.inputs['Subsurface Weight'].default_value = 0.0
        nt.links.new(bump(nt, leaf, 0.9, 0.08), b.inputs['Normal'])
        return b.outputs['BSDF']
    node_mat('Leaves', lambda nt: foliage(nt, (0.004, 0.012, 0.01), (0.022, 0.05, 0.03)))
    node_mat('Pine', lambda nt: foliage(nt, (0.003, 0.01, 0.01), (0.012, 0.035, 0.03)))
    node_mat('Bark', lambda nt: bsdf(nt, ramp(nt, N(nt, 'ShaderNodeTexWave', Vector=coords(nt, 'Object'), Scale=3, Distortion=10, _bands_direction='Z').outputs['Fac'],
                                              [(0.2, (0.012, 0.008, 0.006)), (0.8, (0.05, 0.035, 0.025))]), 0.9,
                                     bump(nt, noise_tex(nt, coords(nt, 'Object'), 8, 8), 0.8, 0.03)))
    node_mat('Rock', lambda nt: bsdf(nt, ramp(nt, noise_tex(nt, coords(nt, 'Object'), 1.2, 8), [(0.3, (0.02, 0.022, 0.03)), (0.75, (0.09, 0.09, 0.1))]), 0.85,
                                     bump(nt, noise_tex(nt, coords(nt, 'Object'), 3, 8), 0.7, 0.1)))
    node_mat('MoonDisc', lambda nt: N(nt, 'ShaderNodeEmission', Color=(0.8, 0.85, 1.0, 1), Strength=6.0).outputs[0])


# ---------------------------------------------------------------- props
def import_model(name):
    """Import a model built by build_models.py into its own collection (for instancing)."""
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=os.path.join(ROOT, 'public', 'tv', 'models', f'{name}.glb'))
    new = [o for o in bpy.data.objects if o not in before]
    col = bpy.data.collections.new(name)
    for o in new:
        for c in o.users_collection:
            c.objects.unlink(o)
        col.objects.link(o)
        if o.type == 'MESH':
            for s in o.material_slots:
                key = s.material.name.split('.')[0] if s.material else 'Stone'
                s.material = MAT.get(key, MAT['Stone'])
            bev = o.modifiers.new('Weather', 'BEVEL')        # soften every hard box edge
            bev.width = 0.04
            bev.segments = 2
            bev.limit_method = 'ANGLE'
    return col, new


def instance(col, loc, rot=0.0, scale=1.0, name='inst'):
    o = bpy.data.objects.new(name, None)
    o.instance_type = 'COLLECTION'
    o.instance_collection = col
    o.location = loc
    o.rotation_euler = (0, 0, rot)
    o.scale = (scale, scale, scale)
    bpy.context.scene.collection.objects.link(o)
    return o


def glow_points(objs):
    return [o.matrix_world.translation.copy() for o in objs if o.name.startswith('Glow')]


def point_light(loc, energy, color=(1.0, 0.6, 0.3), radius=0.15):
    l = bpy.data.lights.new('lamp', 'POINT')
    l.energy = energy
    l.color = color
    l.shadow_soft_size = radius
    o = bpy.data.objects.new('lamp', l)
    o.location = loc
    bpy.context.scene.collection.objects.link(o)


def tree_oak(seed):
    """A fuller oak than the TV's own: a gnarled trunk, boughs, and many leafy clumps."""
    r = random.Random(seed)
    bm = bmesh.new()
    h = r.uniform(7, 10)
    lean = Vector((r.uniform(-0.6, 0.6), r.uniform(-0.6, 0.6), 0))
    top = Vector((0, 0, h * 0.5)) + lean
    lathe([(-0.4, 0.7), (0.0, 0.5), (0.5, 0.36), (h * 0.3, 0.3), (h * 0.5, 0.24)], seg=12, rref=0.3, bm=bm,
          center=lambda z: (lean.x * (z / (h * 0.5)) ** 2, lean.y * (z / (h * 0.5)) ** 2),
          radial=lambda a, z, rr: rr * (1 + (0.4 * abs(math.sin(a * 2.5)) if z < 0.3 else 0.08 * math.sin(a * 3 + z * 2))))
    clumps = []
    for k in range(6):
        a = TAU * k / 6 + r.uniform(-0.3, 0.3)
        end = top + Vector((math.cos(a) * 2.4, math.sin(a) * 2.4, r.uniform(0.6, 2.2)))
        tube([top.lerp(end, t) + Vector((0, 0, 0.5 * math.sin(t * math.pi))) for t in (0, 0.3, 0.6, 1.0)], 0.2, sides=6, bm=bm, taper=lambda t: 1 - 0.75 * t)
        clumps.append(end)
    box_uv(bm)
    trunk = mesh('Trunk', finish(bm), 'Bark', None)
    trunk.material_slots[0].material = MAT['Bark']
    bm = bmesh.new()
    centre = top + Vector((0, 0, 2.0))
    for i in range(26):                            # leafy masses over a lumpy dome
        u, v = r.random(), r.random()
        th, ph = TAU * u, math.acos(1 - 1.4 * v)
        c = centre + Vector((math.sin(ph) * math.cos(th) * 3.0, math.sin(ph) * math.sin(th) * 3.0, math.cos(ph) * 2.2 - 0.4))
        rock_lump(bm, c, r.uniform(0.9, 1.5), r, (1, 1, 0.85), subdiv=3, amp=0.35, freq=2.2)
    leaves = mesh('Leaves', finish(bm), 'Leaves', None, angle=80)
    leaves.material_slots[0].material = MAT['Leaves']
    return [trunk, leaves]


def tree_pine(seed):
    r = random.Random(seed)
    bm = bmesh.new()
    h = r.uniform(9, 14)
    lathe([(-0.3, 0.35), (h * 0.3, 0.22), (h * 0.95, 0.04)], seg=8, rref=0.2, bm=bm)
    box_uv(bm)
    trunk = mesh('Trunk', finish(bm), 'Bark', None)
    trunk.material_slots[0].material = MAT['Bark']
    bm = bmesh.new()
    tiers = 11
    for k in range(tiers):
        t = k / tiers
        z0 = h * (0.15 + 0.8 * t)
        rad = 2.6 * (1 - t) ** 0.85 + 0.3
        th = h * 0.16
        ph = r.random() * 6
        lathe([(z0 - 0.35 * rad, rad), (z0 + th * 0.35, rad * 0.55), (z0 + th, 0.05)], seg=26, bm=bm, cap_bottom=True, rref=rad,
              radial=lambda a, z, rr, ph=ph: rr * (1 + 0.22 * abs(math.sin(a * 9 + ph)) - 0.1 + 0.08 * math.sin(a * 23 + ph)),
              zfun=lambda a, z, rr, ph=ph: z - 0.3 * abs(math.sin(a * 9 + ph)) * rr / 2.5)
    needles = mesh('Needles', finish(bm), 'Pine', None, angle=80)
    needles.material_slots[0].material = MAT['Pine']
    return [trunk, needles]


def collection_of(name, objs):
    col = bpy.data.collections.new(name)
    for o in objs:
        for c in o.users_collection:
            c.objects.unlink(o)
        col.objects.link(o)
    return col


# ---------------------------------------------------------------- the layout (three.js coords, as the TV used)
CASTLE_A = (-18, -66)
COTTAGES_A = [(-38, -46, 0.4, 1), (14, -50, -0.2, 2), (38, -34, -0.9, 1), (-4, -100, 0.1, 2), (60, -55, 0.3, 1), (-62, -60, 0.6, 2)]
MAIN_PATH_A = [(-18, -57), (-15, -50), (-9, -44), (-6, -38)]
ROAD_A = [(-175, -66), (-110, -58), (-62, -52), (-36, -54), (-16, -55), (8, -57), (30, -44), (58, -49), (110, -54), (180, -48)]
LANE_A = [(-4, -100), (-9, -84), (-15, -68)]
flip = lambda p: (-p[0], -p[1])


def path_mesh(lines):
    bm = bmesh.new()
    uv = uv_layer(bm)
    for pts in lines:
        curve = []
        for (ax, az), (bx, bz) in zip(pts, pts[1:]):
            n = max(2, int(math.hypot(bx - ax, bz - az) / 0.8))
            curve += [(ax + (bx - ax) * i / n, az + (bz - az) * i / n) for i in range(n)]
        curve.append(pts[-1])
        # light smoothing
        for _ in range(6):
            curve = [curve[0]] + [((curve[i - 1][0] + 2 * curve[i][0] + curve[i + 1][0]) / 4, (curve[i - 1][1] + 2 * curve[i][1] + curve[i + 1][1]) / 4) for i in range(1, len(curve) - 1)] + [curve[-1]]
        prev = None
        along = 0.0
        for i, (x, z) in enumerate(curve):
            px, pz = curve[max(0, i - 1)]
            nx_, nz_ = curve[min(len(curve) - 1, i + 1)]
            tx, tz = nx_ - px, nz_ - pz
            tl = math.hypot(tx, tz) or 1
            tx, tz = tx / tl, tz / tl
            if i:
                along += math.hypot(x - px, z - pz)
            row = []
            for s in (-1, 1):
                w = 1.0 * (1 + 0.15 * math.sin(i * 1.7 + s))
                ex, ez = x - tz * w * s, z + tx * w * s
                bx_, by_ = ex, -ez
                row.append(bm.verts.new((bx_, by_, ground(bx_, by_) + 0.05)))
            if prev:
                f = bm.faces.new((prev[0], prev[1], row[1], row[0]))
                for l in f.loops:
                    l[uv].uv = (l.vert.co.x, l.vert.co.y)
            prev = row
    o = mesh('Paths', finish(bm), 'Cobble', None, smooth=True)
    o.material_slots[0].material = MAT['Cobble']
    return [[(x, -z) for x, z in curve_pts] for curve_pts in lines]


def dist_to_lines(x, y, lines):
    best = 1e9
    for pts in lines:
        for (ax, ay), (bx, by) in zip(pts, pts[1:]):
            vx, vy = bx - ax, by - ay
            t = max(0.0, min(1.0, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy)))
            best = min(best, math.hypot(x - ax - vx * t, y - ay - vy * t))
    return best


def build_world():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    make_materials()
    scene = bpy.context.scene

    castles = [CASTLE_A, flip(CASTLE_A)]
    cottages = list(COTTAGES_A) + [(-x, -z, r + math.pi, v) for x, z, r, v in COTTAGES_A]
    for x, z in castles:
        add_pad(x, -z, 16)
    for x, z, _, _ in cottages:
        add_pad(x, -z, 5)

    ground_objs = [terrain(), mountain(-125, 300, 175, 0), mountain(165, -330, 195, 7)]
    # Props stand on the meshes as built (the far terrain is coarser than height() says, and the
    # mountains rise over it), so nothing floats or sinks: drop a ray onto them.
    dg = bpy.context.evaluated_depsgraph_get()
    GROUND[:] = [BVHTree.FromObject(o, dg) for o in ground_objs]

    water = bpy.data.objects.new('Water', bpy.data.meshes.new('Water'))
    water.data.from_pydata([(-400, -400, WATER), (400, -400, WATER), (400, 400, WATER), (-400, 400, WATER)], [], [(0, 1, 2, 3)])
    water.data.materials.append(MAT['Water'])
    scene.collection.objects.link(water)

    lines3 = []
    for p in (MAIN_PATH_A, ROAD_A, LANE_A):
        lines3 += [p, [flip(q) for q in p]]
    path_mesh(lines3)
    lines = [[(x, -z) for x, z in p] for p in lines3]

    # castles: bigger than the TV's old ones, standing over the lake like the references
    ccol, cobjs = import_model('castle')
    for i, (x, z) in enumerate(castles):
        bx, by = x, -z
        rot = (0.15 if i == 0 else math.pi + 0.15)
        instance(ccol, (bx, by, height(bx, by) - 0.4), rot, 1.55)
    # lights at the castle gates (the model's Glow markers)
    gates = glow_points(cobjs)
    for i, (x, z) in enumerate(castles):
        rot = (0.15 if i == 0 else math.pi + 0.15)
        for g in gates:
            v = g.copy() * 1.55
            v.rotate(Euler((0, 0, rot)))
            point_light(Vector((x, -z, height(x, -z) - 0.4)) + v + Vector((0, 0, 0.5)), 900, (1.0, 0.5, 0.2), 0.6)

    for v in (1, 2):
        col, objs = import_model(f'cottage{v}')
        lamp = glow_points(objs)[0]
        for x, z, r, kind in cottages:
            if kind != v:
                continue
            bx, by = x, -z
            instance(col, (bx, by, ground(bx, by) - 0.15), r, 1.0)
            off = lamp.copy()
            off.rotate(Euler((0, 0, r)))
            point_light(Vector((bx, by, ground(bx, by) - 0.15)) + off, 60, (1.0, 0.55, 0.22), 0.1)
            # light spilling from the windows
            front = Vector((0, -2.6, 1.5))
            front.rotate(Euler((0, 0, r)))
            point_light(Vector((bx, by, ground(bx, by))) + front, 80, (1.0, 0.55, 0.25), 0.8)

    lcol, lobjs = import_model('lamp')
    lglow = glow_points(lobjs)[0]
    for pts in lines:
        dense = []
        for (ax, ay), (bx, by) in zip(pts, pts[1:]):
            n = max(1, int(math.hypot(bx - ax, by - ay)))
            dense += [(ax + (bx - ax) * k / n, ay + (by - ay) * k / n) for k in range(n)]
        for k in range(6, len(dense) - 3, 14):
            (x, y), (nx_, ny_) = dense[k], dense[k + 1]
            tl = math.hypot(nx_ - x, ny_ - y) or 1
            s = 1 if (k // 14) % 2 else -1
            lx, ly = x - (ny_ - y) / tl * 2.0 * s, y + (nx_ - x) / tl * 2.0 * s
            if base_height(lx, ly) < WATER + 1 or math.hypot(lx, ly) > 180:
                continue
            g = ground(lx, ly) - 0.05
            instance(lcol, (lx, ly, g), 0)
            point_light(Vector((lx, ly, g)) + lglow, 45, (1.0, 0.62, 0.3), 0.08)
    for o in lobjs:
        if o.type == 'MESH':
            for s in o.material_slots:
                if s.material == MAT['WindowLit']:
                    s.material = MAT['Lamp']

    # trees and bushes
    oaks = [collection_of(f'oak{s}', tree_oak(s)) for s in (1, 2, 3)]
    pines = [collection_of(f'pine{s}', tree_pine(s)) for s in (1, 2)]
    bcol, _ = import_model('shrub1')
    dcol, _ = import_model('deadtree1')
    n_trees = 160 if QUICK else 420

    def clear(x, y, gap):
        return (base_height(x, y) > WATER + 1.5 and dist_to_lines(x, y, lines) > gap
                and all(math.hypot(x - p[0], y - p[1]) > p[2] + gap for p in PADS)
                and not (abs(x) < 10 and abs(y) < 48))
    placed = 0
    for _ in range(n_trees * 30):
        if placed >= n_trees:
            break
        a, r = rnd.random() * TAU, 30 + 330 * rnd.random() ** 1.3
        x, y = math.cos(a) * r, math.sin(a) * r
        grove = fbm(x, y, 0.02, 9, 2)
        if grove < 0.5 or not clear(x, y, 4):
            continue
        col = rnd.choice(pines) if fbm(x, y, 0.01, 5, 2) > 0.55 else rnd.choice(oaks)
        instance(col, (x, y, ground(x, y, 0.7) - 0.1), rnd.random() * TAU, rnd.uniform(0.8, 1.35))
        placed += 1
    for _ in range(250 if QUICK else 700):
        a, r = rnd.random() * TAU, 24 + 140 * rnd.random()
        x, y = math.cos(a) * r, math.sin(a) * r
        if clear(x, y, 2):
            instance(bcol, (x, y, ground(x, y, 0.6) - 0.1), rnd.random() * TAU, rnd.uniform(0.8, 1.7))
    for _ in range(10):
        a, r = rnd.random() * TAU, 28 + 50 * rnd.random()
        x, y = math.cos(a) * r, math.sin(a) * r
        if clear(x, y, 3):
            instance(dcol, (x, y, ground(x, y, 0.5) - 0.1), rnd.random() * TAU, 1.1)
    # boulders tumbled at the foot of the cliffs
    bm = bmesh.new()
    for _ in range(900):
        a, r = rnd.random() * TAU, 15 + 30 * rnd.random()
        x, y = math.cos(a) * r, math.sin(a) * r
        h = base_height(x, y)
        if h < WATER + 0.4 and base_height(x * 1.06, y * 1.06) > WATER + 1.5:
            rock_lump(bm, Vector((x, y, max(h, WATER - 0.8))), rnd.uniform(0.4, 1.6), rnd, (1, 1, 0.7))
    o = mesh('Boulders', finish(bm), 'Rock', None, angle=40)
    o.material_slots[0].material = MAT['Rock']

    # the moon, for reflections only (the TV draws the visible one)
    moon_dir = three(0.2, 0.3, -1).normalized()
    disc = bpy.data.objects.new('MoonDisc', bpy.data.meshes.new('MoonDisc'))
    bm = bmesh.new()
    bmesh.ops.create_circle(bm, cap_ends=True, radius=150, segments=48)
    bm.to_mesh(disc.data)
    bm.free()
    disc.data.materials.append(MAT['MoonDisc'])
    disc.location = moon_dir * 2000
    disc.rotation_euler = moon_dir.to_track_quat('Z', 'Y').to_euler()
    disc.visible_camera = False
    disc.visible_shadow = False
    scene.collection.objects.link(disc)

    # light: a strong cold moon (the one key light), a faint violet galaxy fill, dark sky
    for d, e, col, ang in ((moon_dir, 1.9, (0.55, 0.66, 1.0), 1.0), (three(-0.2, 0.2, 1).normalized(), 1.5, (0.55, 0.28, 1.0), 4)):
        sun = bpy.data.lights.new('sun', 'SUN')
        sun.energy = e
        sun.color = col
        sun.angle = math.radians(ang)
        o = bpy.data.objects.new('sun', sun)
        o.rotation_euler = (-d).to_track_quat('-Z', 'Y').to_euler()
        scene.collection.objects.link(o)
    world = bpy.data.worlds.new('Night')
    world.use_nodes = True
    bg = world.node_tree.nodes['Background']
    sky = world.node_tree.nodes.new('ShaderNodeTexGradient')
    tc = world.node_tree.nodes.new('ShaderNodeTexCoord')
    sep = world.node_tree.nodes.new('ShaderNodeSeparateXYZ')
    world.node_tree.links.new(tc.outputs['Generated'], sep.inputs[0])
    rmp = world.node_tree.nodes.new('ShaderNodeValToRGB')
    world.node_tree.links.new(sep.outputs['Z'], rmp.inputs['Fac'])
    rmp.color_ramp.elements[0].position = 0.5
    rmp.color_ramp.elements[0].color = (0.05, 0.07, 0.2, 1)
    rmp.color_ramp.elements[1].position = 0.75
    rmp.color_ramp.elements[1].color = (0.03, 0.02, 0.1, 1)
    world.node_tree.links.new(rmp.outputs['Color'], bg.inputs['Color'])
    bg.inputs['Strength'].default_value = 1.1
    scene.world = world
    return scene


# ---------------------------------------------------------------- cameras and rendering
# Where each TV camera stands (three.js coords) and the slice of the world it can see.
# The TV's cameras only fly between these spots (and turn while there), and the TV blends the
# panoramas of the nearest two as a camera moves. A spot whose camera may look any way has two
# halves (…A looking -z, …B looking +z).
VIEWS = {
    #          position              the centre looks   lon half-range  lat range    width
    'slot0':  ((1.3, 3.9, 14.0),     (0, 0, -1),        80,             (-55, 35),   3072),   # behind Crimson
    'slot1':  ((-1.3, 3.9, -14.0),   (0, 0, 1),         80,             (-55, 35),   3072),   # behind Azure
    'win0':   ((0.0, 2.6, 3.0),      (0, 0, 1),         70,             (-50, 35),   3072),   # facing Crimson
    'win1':   ((0.0, 2.6, -3.0),     (0, 0, -1),        70,             (-50, 35),   3072),   # facing Azure
    'lobbyA': ((0.0, 7.0, 0.0),      (0, 0, -1),        90,             (-60, 35),   3072),   # high over the lake
    'lobbyB': ((0.0, 7.0, 0.0),      (0, 0, 1),         90,             (-60, 35),   3072),
    'eastA':  ((11.0, 4.5, 0.0),     (0, 0, -1),        90,             (-60, 40),   2560),   # beside the lane
    'eastB':  ((11.0, 4.5, 0.0),     (0, 0, 1),         90,             (-60, 40),   2560),
    'westA':  ((-11.0, 4.5, 0.0),    (0, 0, -1),        90,             (-60, 40),   2560),
    'westB':  ((-11.0, 4.5, 0.0),    (0, 0, 1),         90,             (-60, 40),   2560),
}


def setup_render(scene):
    scene.render.engine = 'CYCLES'
    cy = scene.cycles
    cy.device = 'CPU'
    cy.samples = 24 if QUICK else 110
    cy.use_adaptive_sampling = True
    cy.adaptive_threshold = 0.03 if QUICK else 0.02
    cy.use_denoising = False
    cy.max_bounces = 4
    cy.diffuse_bounces = 2
    cy.glossy_bounces = 2
    cy.transmission_bounces = 2
    cy.sample_clamp_indirect = 2.0
    cy.sample_clamp_direct = 12.0
    cy.use_light_tree = True
    scene.render.film_transparent = True
    scene.view_settings.view_transform = 'Standard'      # keeps the moonlit greens and blues saturated
    scene.view_settings.exposure = 0.3
    scene.render.image_settings.file_format = 'PNG'
    scene.render.image_settings.color_mode = 'RGBA'
    vl = scene.view_layers[0]
    vl.use_pass_mist = True
    scene.world.mist_settings.start = 15
    scene.world.mist_settings.depth = 480
    scene.world.mist_settings.falloff = 'QUADRATIC'
    # compositor: distance haze in deep blue (keeping the sky transparent), then bloom on the lights
    scene.use_nodes = True
    nt = scene.node_tree
    nt.nodes.clear()
    rl = nt.nodes.new('CompositorNodeRLayers')
    fog = nt.nodes.new('CompositorNodeMixRGB')
    fog.blend_type = 'MIX'
    fog.inputs[2].default_value = (0.025, 0.03, 0.11, 1)
    mistk = nt.nodes.new('CompositorNodeMath')
    mistk.operation = 'MULTIPLY'
    mistk.inputs[1].default_value = 0.92
    nt.links.new(rl.outputs['Mist'], mistk.inputs[0])
    nt.links.new(mistk.outputs[0], fog.inputs[0])
    nt.links.new(rl.outputs['Image'], fog.inputs[1])
    setalpha = nt.nodes.new('CompositorNodeSetAlpha')
    nt.links.new(fog.outputs[0], setalpha.inputs['Image'])
    nt.links.new(rl.outputs['Alpha'], setalpha.inputs['Alpha'])
    glare = nt.nodes.new('CompositorNodeGlare')
    glare.glare_type = 'FOG_GLOW'
    glare.threshold = 0.9
    glare.size = 7
    glare.mix = -0.3
    nt.links.new(setalpha.outputs[0], glare.inputs['Image'])
    comp = nt.nodes.new('CompositorNodeComposite')
    nt.links.new(glare.outputs[0], comp.inputs['Image'])
    nt.links.new(rl.outputs['Alpha'], comp.inputs['Alpha'])


def render_view(scene, name):
    pos, look, lon, lat, width = VIEWS[name]
    cam_data = bpy.data.cameras.new(name)
    cam_data.type = 'PANO'
    cam_data.panorama_type = 'EQUIRECTANGULAR'
    cam_data.longitude_min, cam_data.longitude_max = -math.radians(lon), math.radians(lon)
    cam_data.latitude_min, cam_data.latitude_max = math.radians(lat[0]), math.radians(lat[1])
    cam_data.clip_start, cam_data.clip_end = 0.5, 5000
    cam = bpy.data.objects.new(name, cam_data)
    scene.collection.objects.link(cam)
    cam.location = three(*pos)
    fwd = three(*look)
    cam.rotation_euler = (math.pi / 2, 0, math.atan2(-fwd.x, fwd.y))   # the pano centre looks along fwd
    scene.camera = cam
    w = width // (3 if QUICK else 1)
    scene.render.resolution_x = w
    scene.render.resolution_y = int(w * (lat[1] - lat[0]) / (2 * lon))
    scene.render.filepath = os.path.join(OUT_PNG, f'{name}.png')
    bpy.ops.render.render(write_still=True)
    return {'pos': pos, 'look': look, 'lon': lon, 'lat': lat}


if __name__ == '__main__':
    os.makedirs(OUT_PNG, exist_ok=True)
    os.makedirs(OUT_PUB, exist_ok=True)
    scene = build_world()
    setup_render(scene)
    meta = {'water': WATER, 'shore': shoreline(), 'views': {}}
    meta_path = os.path.join(OUT_PUB, 'world.json')
    if os.path.exists(meta_path):
        meta['views'] = json.load(open(meta_path)).get('views', {})
    for name in VIEWS_WANTED or list(VIEWS):
        meta['views'][name] = render_view(scene, name)
        json.dump(meta, open(meta_path, 'w'))
        print('rendered', name, flush=True)
