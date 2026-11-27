# Blender 5.3 headless (also runs on 2.80): build a mermaid tail (body + fluke + side frills), export GLB + save .blend
# Blender axes: tail runs along +Y, up = +Z  (glTF export -> three: +Y becomes -Z, Z becomes Y)
import bpy, bmesh, math, sys

argv = sys.argv[sys.argv.index('--') + 1:]
OUT_GLB, OUT_BLEND = argv[0], argv[1]

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)

def smooth(a, b, x):
    t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)

def lerp(a, b, t):
    return a + (b - a) * t

def mat(name, col):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.diffuse_color = col
    return m

M_SCALE = mat('Scales', (0.06, 0.45, 0.5, 1))
M_FIN = mat('Fin', (0.4, 0.9, 0.9, 1))

def new_obj(name, bm, material):
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for p in me.polygons:
        p.use_smooth = True
    me.materials.append(material)
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob

L = 1.18          # body length (waist -> fluke root)
NL, NA = 48, 36   # rings, verts per ring

def width(t):
    base = lerp(0.175, 0.062, smooth(0.08, 0.95, t))
    hip = 0.035 * math.exp(-((t - 0.2) / 0.13) ** 2)
    knee = 0.012 * math.exp(-((t - 0.62) / 0.08) ** 2)
    return base + hip + knee

def height(t):
    return width(t) * lerp(0.86, 0.55, smooth(0.3, 1.0, t))

# ---------- body ----------
bm = bmesh.new()
uvl = bm.loops.layers.uv.new('UVMap')
rings = []
for i in range(NL + 1):
    t = i / NL
    y = t * L
    w, h = width(t), height(t)
    ridge = 0.25 * smooth(0.45, 1.0, t)          # lateral keel toward the fluke
    sag = 0.02 * math.sin(math.pi * t)            # gentle downward arc
    ring = []
    for j in range(NA):
        a = j / NA * 2 * math.pi
        c, s = math.cos(a), math.sin(a)
        k = 1 + ridge * abs(c) ** 10
        x = c * w * k
        z = s * h * (1 + 0.06 * max(0, s)) - sag  # slightly fuller back
        ring.append(bm.verts.new((x, y, z)))
    rings.append(ring)
for i in range(NL):
    for j in range(NA):
        a, b = rings[i][j], rings[i][(j + 1) % NA]
        c, d = rings[i + 1][(j + 1) % NA], rings[i + 1][j]
        f = bm.faces.new((a, d, c, b))
        for lp, (uu, vv) in zip(f.loops, ((j, i), (j, i + 1), (j + 1, i + 1), (j + 1, i))):
            lp[uvl].uv = (uu / NA, vv / NL)
bm.faces.new(list(reversed(rings[0])))   # waist cap (hidden in torso)
bm.faces.new(rings[-1])
bm.normal_update()
body = new_obj('TailBody', bm, M_SCALE)

# ---------- fin surface helper (half, mirrored) ----------
def fin_surface(name, lead, trail, span, thick, nu=28, nv=14, xoff=0.0, zfn=None):
    """lead(u)/trail(u): y of leading/trailing edge at spanwise u in [0,1];
    thickness tapers to 0 at edges; built as top+bottom sheets, merged."""
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.new('UVMap')
    sheets = []
    for side in (1, -1):
        grid = []
        for iu in range(nu + 1):
            u = iu / nu
            row = []
            for iv in range(nv + 1):
                v = iv / nv
                y = lerp(lead(u), trail(u), v)
                th = thick * (1 - u) ** 0.6 * math.sin(math.pi * v) ** 0.7
                # fin rays: faint corrugation along span
                th += 0.004 * math.sin(u * 40) * math.sin(math.pi * v) * (1 - u)
                z = (zfn(u, v) if zfn else 0) + side * th * 0.5
                row.append(bm.verts.new((xoff + u * span, y, z)))
            grid.append(row)
        sheets.append(grid)
        for iu in range(nu):
            for iv in range(nv):
                q = (grid[iu][iv], grid[iu + 1][iv], grid[iu + 1][iv + 1], grid[iu][iv + 1])
                f = bm.faces.new(q if side > 0 else tuple(reversed(q)))
                uvs = ((iu, iv), (iu + 1, iv), (iu + 1, iv + 1), (iu, iv + 1))
                if side < 0:
                    uvs = tuple(reversed(uvs))
                for lp, (a, b) in zip(f.loops, uvs):
                    lp[uvl].uv = (a / nu, b / nv)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.0015)
    bm.normal_update()
    ob = new_obj(name, bm, M_FIN)
    mod = ob.modifiers.new('Mirror', 'MIRROR')
    mod.use_axis[0] = True
    mod.use_clip = True
    mod.use_mirror_merge = True
    return ob

# fluke: wide crescent, notched in the middle, scalloped trailing edge
SPAN = 0.72
fluke = fin_surface(
    'Fluke',
    lead=lambda u: L - 0.06 + 0.52 * u ** 1.5,
    trail=lambda u: L + 0.36 + 0.22 * u ** 1.7 + 0.012 * math.sin(u * math.pi * 6) * u * (1 - u) * 4
                    - 0.06 * math.exp(-(u / 0.08) ** 2),
    span=SPAN, thick=0.05,
    zfn=lambda u, v: 0.05 * u * u - 0.03 * v * (1 - u),
)

# side frills: thin wispy fins sweeping back from the hips
frill = fin_surface(
    'Frill',
    lead=lambda u: 0.30 + 0.34 * u,
    trail=lambda u: 0.62 + 0.30 * u ** 0.8,
    span=0.16, thick=0.012, nu=12, nv=10, xoff=0.17,
    zfn=lambda u, v: -0.03 * u - 0.02 * v,
)

# subdivision for smoothness (applied on export)
for ob in (body, fluke, frill):
    s = ob.modifiers.new('Subsurf', 'SUBSURF')
    s.levels = 1
    s.render_levels = 1

bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
bpy.ops.export_scene.gltf(filepath=OUT_GLB, export_format='GLB', export_apply=True)
print('DONE', OUT_GLB)
