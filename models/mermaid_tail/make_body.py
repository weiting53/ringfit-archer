# Blender 5.3 背景執行：做人魚上半身 v2
# 做法：用解剖形狀拼（骨盆、腰、肋骨、胸、斜方肌、三角肌、二頭肌、前臂、手掌、五根手指）
#      → 體素重建（Voxel Remesh）把它們融成一塊 → 平滑接縫 → 減面 → 自己算權重綁骨架 → 匯出 body.glb
# 用法：blender -b --factory-startup -P make_body.py -- <out.glb> <out.blend>
# 座標：頭朝 -Y（匯出後是 three 的 +Z），背朝 +Z（three 的 +Y），腰在原點；T-pose 趴著、手心朝下。
# 骨頭位置跟 v1 一樣（遊戲裡的動作、頭髮、貝殼胸罩都靠這些位置）。
import bpy, bmesh, math, sys
from mathutils import Vector, Matrix

argv = sys.argv[sys.argv.index('--') + 1:]
OUT_GLB, OUT_BLEND = argv[0], argv[1]
SMOOTH_IT = int(argv[2]) if len(argv) > 2 else 30
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
scn = bpy.context.scene

# 方便寫：P(x, up, fwd) → Blender 座標（up 往頭、fwd 往胸前）
def P(x, up, fwd=0.0):
    return Vector((x, -up, -fwd))

bm = bmesh.new()

def ellipsoid(c, rx, rup, rfwd, rot=None):
    """c 用 P() 給；rx/rup/rfwd 是三個方向的半徑"""
    geom = bmesh.ops.create_uvsphere(bm, u_segments=40, v_segments=24, radius=1.0)
    vs = geom['verts']
    S = Matrix.Diagonal((rx, rup, rfwd, 1.0))
    M = Matrix.Translation(c) @ (rot.to_4x4() if rot else Matrix.Identity(4)) @ S
    bmesh.ops.transform(bm, matrix=M, verts=vs)

def capsule(a, b, ra, rb, seg=24, rings=18):
    """a→b 的錐形膠囊（兩端半球）。a、b 用 P() 給"""
    d = (b - a); L = d.length; z = d.normalized()
    x = z.orthogonal().normalized(); y = z.cross(x)
    verts = []
    # 沿軸線做一串圓環：a 端半球 → 錐身 → b 端半球
    prof = []
    for i in range(rings // 2 + 1):
        t = i / (rings // 2) * math.pi / 2
        prof.append((-ra * math.cos(t), ra * math.sin(t)))           # a 端半球（軸向位置, 半徑）
    for i in range(1, 7):
        k = i / 7
        prof.append((k * L, ra + (rb - ra) * k))
    for i in range(rings // 2 + 1):
        t = math.pi / 2 - i / (rings // 2) * math.pi / 2
        prof.append((L + rb * math.cos(t), rb * math.sin(t)))
    rows = []
    for ax, r in prof:
        row = []
        for j in range(seg):
            ang = j / seg * 2 * math.pi
            row.append(bm.verts.new(a + z * ax + (x * math.cos(ang) + y * math.sin(ang)) * max(r, 1e-4)))
        rows.append(row)
    for i in range(len(rows) - 1):
        for j in range(seg):
            bm.faces.new((rows[i][j], rows[i][(j + 1) % seg], rows[i + 1][(j + 1) % seg], rows[i + 1][j]))
    bm.faces.new(list(reversed(rows[0])))
    bm.faces.new(rows[-1])

# ---------- 軀幹：沿脊椎的截面放樣（寬、前深、後深隨高度平順變化）----------
# (高度, 半寬, 前深, 後深)；腰最細、肋骨最寬、肩膀往脖子斜下去
PROF = [
    (-0.12, 0.162, 0.126, 0.126),
    (0.00, 0.158, 0.116, 0.118),
    (0.08, 0.134, 0.094, 0.100),
    (0.15, 0.114, 0.086, 0.094),
    (0.23, 0.126, 0.094, 0.099),
    (0.31, 0.142, 0.104, 0.106),
    (0.37, 0.146, 0.100, 0.104),
    (0.42, 0.140, 0.088, 0.096),
    (0.455, 0.116, 0.070, 0.082),
    (0.48, 0.084, 0.055, 0.064),
    (0.50, 0.066, 0.046, 0.054),
    (0.515, 0.050, 0.042, 0.050),
]
def catmull(k, t):
    # k: 每個欄位的 Catmull-Rom 插值，t 是高度
    for i in range(len(PROF) - 1):
        if PROF[i][0] <= t <= PROF[i + 1][0]: break
    p0, p1, p2, p3 = PROF[max(0, i - 1)], PROF[i], PROF[i + 1], PROF[min(len(PROF) - 1, i + 2)]
    u = (t - p1[0]) / (p2[0] - p1[0])
    a, b, c, d = p0[k], p1[k], p2[k], p3[k]
    return 0.5 * ((2 * b) + (-a + c) * u + (2 * a - 5 * b + 4 * c - d) * u * u + (-a + 3 * b - 3 * c + d) * u ** 3)
NA, NR = 56, 70
lo, hi = PROF[0][0], PROF[-1][0]
rows = []
for i in range(NR + 1):
    up = lo + (hi - lo) * i / NR
    w, df, db = catmull(1, up), catmull(2, up), catmull(3, up)
    lean = -0.02 * max(0.0, (up - 0.38) / 0.14)      # 上胸稍微往後收
    row = []
    for j in range(NA):
        a = j / NA * 2 * math.pi
        c, sn = math.cos(a), math.sin(a)
        e = 2.4                                           # 超橢圓：比橢圓方一點，比較像軀幹
        x = math.copysign(abs(c) ** (2 / e), c) * w
        f = math.copysign(abs(sn) ** (2 / e), sn)
        z = f * (df if f > 0 else db)
        # 背中間脊椎溝、前面腹部微凸
        if f < 0: z -= 0.006 * math.exp(-(x / 0.03) ** 2) * min(1, max(0, (up - 0.05) / 0.1)) * -1
        row.append(bm.verts.new(P(x, up, z + lean)))
    rows.append(row)
for i in range(NR):
    for j in range(NA):
        bm.faces.new((rows[i][j], rows[i][(j + 1) % NA], rows[i + 1][(j + 1) % NA], rows[i + 1][j]))
bm.faces.new(list(reversed(rows[0]))); bm.faces.new(rows[-1])
for s in (1, -1):
    ellipsoid(P(0.060 * s, 0.352, 0.050), 0.060, 0.056, 0.055)                       # 胸部（貝殼胸罩會蓋住）
    ellipsoid(P(0.140 * s, 0.444, -0.008), 0.048, 0.044, 0.044)                      # 三角肌（肩頭）
# 脖子：往頭稍微後傾
capsule(P(0, 0.47, -0.014), P(0, 0.61, -0.036), 0.050, 0.044)

# ---------- 手臂（T-pose，手心朝下）----------
AY, AZ = 0.46, -0.024        # 手臂高度、前後
for s in (1, -1):
    capsule(P(0.15 * s, AY, AZ), P(0.408 * s, AY, AZ), 0.043, 0.032)                 # 上臂
    ellipsoid(P(0.255 * s, AY + 0.004, AZ + 0.006), 0.085, 0.036, 0.037)             # 二頭肌
    capsule(P(0.408 * s, AY, AZ), P(0.645 * s, AY, AZ), 0.031, 0.021)                # 前臂
    ellipsoid(P(0.465 * s, AY + 0.002, AZ), 0.075, 0.033, 0.035)                     # 前臂上段比較粗
    # 手掌：扁的（上下薄、前後寬）
    ellipsoid(P(0.69 * s, AY - 0.002, AZ), 0.050, 0.014, 0.036)
    # 四根手指：從掌緣往外，稍微往下彎
    for fz, ln in ((0.026, 0.066), (0.009, 0.080), (-0.009, 0.076), (-0.025, 0.060)):
        k = P(0.728 * s, AY - 0.003, AZ + fz)
        mid = P((0.728 + ln * 0.55) * s, AY - 0.008, AZ + fz * 1.08)
        tip = P((0.728 + ln) * s, AY - 0.017, AZ + fz * 1.12)
        capsule(k, mid, 0.0085, 0.0078, seg=14, rings=10)
        capsule(mid, tip, 0.0078, 0.0068, seg=14, rings=10)
    # 大拇指：從手掌靠胸前那側斜出去
    capsule(P(0.668 * s, AY - 0.004, AZ + 0.03), P(0.705 * s, AY - 0.008, AZ + 0.058), 0.011, 0.0095, seg=14, rings=10)
    capsule(P(0.705 * s, AY - 0.008, AZ + 0.058), P(0.735 * s, AY - 0.012, AZ + 0.074), 0.0095, 0.008, seg=14, rings=10)

parts = bpy.data.meshes.new('parts')
bm.to_mesh(parts); bm.free()
src = bpy.data.objects.new('Parts', parts)
scn.collection.objects.link(src)

# 融合：體素重建 → 平滑（保體積）→ 減面
# 第一步：體素重建
rm = src.modifiers.new('Remesh', 'REMESH'); rm.mode = 'VOXEL'; rm.voxel_size = 0.0032; rm.adaptivity = 0.0
dg = bpy.context.evaluated_depsgraph_get()
fused = bpy.data.meshes.new_from_object(src.evaluated_get(dg))
bpy.data.objects.remove(src, do_unlink=True); bpy.data.meshes.remove(parts)
ob2 = bpy.data.objects.new('Fused', fused); scn.collection.objects.link(ob2)
# 第二步：軀幹和手臂用力平滑（把一塊一塊的接縫抹順），手掌手指幾乎不動（不然手指會被磨掉）
vg = ob2.vertex_groups.new(name='smooth')
for v in fused.vertices:
    ax = abs(v.co.x)
    w = 1.0 if ax < 0.6 else max(0.0, 1.0 - (ax - 0.6) / 0.05)
    if w > 0: vg.add([v.index], w, 'REPLACE')
sm = ob2.modifiers.new('Smooth', 'LAPLACIANSMOOTH'); sm.iterations = SMOOTH_IT; sm.lambda_factor = 0.9; sm.use_volume_preserve = True; sm.vertex_group = 'smooth'
sm2 = ob2.modifiers.new('Smooth2', 'LAPLACIANSMOOTH'); sm2.iterations = 3; sm2.lambda_factor = 0.4; sm2.use_volume_preserve = True
dc = ob2.modifiers.new('Decimate', 'DECIMATE'); dc.decimate_type = 'COLLAPSE'; dc.ratio = 0.06
dg = bpy.context.evaluated_depsgraph_get()
mesh = bpy.data.meshes.new_from_object(ob2.evaluated_get(dg))
bpy.data.objects.remove(ob2, do_unlink=True); bpy.data.meshes.remove(fused)

# 清理：合併重複點、刪掉散點
bm = bmesh.new(); bm.from_mesh(mesh)
bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-5)
loose = [v for v in bm.verts if not v.link_faces]
bmesh.ops.delete(bm, geom=loose, context='VERTS')
bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
bm.to_mesh(mesh); bm.free()
for p in mesh.polygons:
    p.use_smooth = True
body = bpy.data.objects.new('MermaidBody', mesh)
scn.collection.objects.link(body)
mat = bpy.data.materials.new('Skin')
mesh.materials.append(mat)

# ---------- 骨架（跟 v1 同位置）----------
J = {
    'waist': P(0, 0.0, 0.0), 'ribs': P(0, 0.26, -0.010), 'upper': P(0, 0.47, -0.020), 'neck1': P(0, 0.59, -0.036),
}
for s, n in ((1, 'L'), (-1, 'R')):
    J['sh_' + n] = P(0.148 * s, 0.46, -0.024)
    J['el_' + n] = P(0.408 * s, 0.46, -0.024)
    J['wr_' + n] = P(0.645 * s, 0.46, -0.024)
    J['tip_' + n] = P(0.740 * s, 0.46, -0.024)
arm_data = bpy.data.armatures.new('Rig')
rig = bpy.data.objects.new('Rig', arm_data)
scn.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
BONES = [
    ('Spine', J['waist'], J['ribs'], None),
    ('Chest', J['ribs'], J['upper'], 'Spine'),
    ('Neck', J['upper'], J['neck1'], 'Chest'),
    ('Head', J['neck1'], J['neck1'] + Vector((0, -0.2, 0.02)), 'Neck'),
]
for n in 'LR':
    BONES += [
        ('Shoulder_' + n, J['upper'], J['sh_' + n], 'Chest'),
        ('UpperArm_' + n, J['sh_' + n], J['el_' + n], 'Shoulder_' + n),
        ('ForeArm_' + n, J['el_' + n], J['wr_' + n], 'UpperArm_' + n),
        ('Hand_' + n, J['wr_' + n], J['tip_' + n], 'ForeArm_' + n),
    ]
eb = arm_data.edit_bones
for name, h, t, par in BONES:
    b = eb.new(name)
    b.head, b.tail = h, t
    if par:
        b.parent = eb[par]
        b.use_connect = (eb[par].tail - h).length < 1e-6
bpy.ops.object.mode_set(mode='OBJECT')

# ---------- 權重：最近兩根骨頭、反距離四次方；手指整根給 Hand ----------
DEFORM = [b[0] for b in BONES if not b[0].startswith('Shoulder')]
segs = {b[0]: (b[1], b[2]) for b in BONES}
segs['Hand_L'] = (J['wr_L'], P(0.82, 0.46, -0.024))
segs['Hand_R'] = (J['wr_R'], P(-0.82, 0.46, -0.024))
groups = {n: body.vertex_groups.new(name=n) for n in DEFORM}

def seg_dist(p, a, b):
    ab = b - a
    t = max(0.0, min(1.0, (p - a).dot(ab) / ab.length_squared))
    return (p - (a + ab * t)).length

for v in mesh.vertices:
    p = v.co
    if abs(p.x) > 0.66:                       # 手掌、手指：只跟手走
        groups['Hand_L' if p.x > 0 else 'Hand_R'].add([v.index], 1.0, 'REPLACE')
        continue
    ds = sorted(((seg_dist(p, *segs[n]), n) for n in DEFORM))[:2]
    ws = [1.0 / (d + 0.015) ** 4 for d, _ in ds]
    tot = sum(ws)
    for (d, n), w in zip(ds, ws):
        groups[n].add([v.index], w / tot, 'REPLACE')

body.parent = rig
mod = body.modifiers.new('Armature', 'ARMATURE')
mod.object = rig

bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
bpy.ops.export_scene.gltf(filepath=OUT_GLB, export_format='GLB', export_apply=False, export_skins=True)
print('DONE', OUT_GLB, len(mesh.vertices), 'verts', len(mesh.polygons), 'faces')
