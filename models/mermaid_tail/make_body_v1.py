# Blender 5.3 背景執行（2.80 也能跑）：做人魚上半身（Skin modifier 拉出連續身體 → 細分 → 自己算權重綁骨架），匯出 body.glb
# 用法：blender -b --factory-startup -P make_body.py -- <out.glb> <out.blend>
# 座標：頭朝 -Y（匯出後是 three 的 +Z），背朝 +Z（three 的 +Y），腰在原點；T-pose 趴著。
import bpy, bmesh, math, sys
from mathutils import Vector

argv = sys.argv[sys.argv.index('--') + 1:]
OUT_GLB, OUT_BLEND = argv[0], argv[1]
for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
scn = bpy.context.scene

# ---------- 骨架點（名稱, 位置, 半徑(寬, 厚)） ----------
P = {
    'waist':  ((0, 0.00, 0.000), (0.168, 0.140)),
    'belly':  ((0, -0.13, 0.004), (0.150, 0.118)),
    'ribs':   ((0, -0.26, 0.010), (0.158, 0.122)),
    'chest':  ((0, -0.38, 0.014), (0.160, 0.128)),
    'upper':  ((0, -0.47, 0.020), (0.136, 0.108)),
    'neck0':  ((0, -0.525, 0.028), (0.054, 0.052)),
    'neck1':  ((0, -0.590, 0.036), (0.045, 0.045)),
}
for s, n in ((1, 'L'), (-1, 'R')):
    P['sh_' + n] = ((0.148 * s, -0.46, 0.024), (0.052, 0.050))
    P['el_' + n] = ((0.408 * s, -0.46, 0.024), (0.036, 0.034))
    P['wr_' + n] = ((0.645 * s, -0.46, 0.024), (0.025, 0.020))
    P['tip_' + n] = ((0.740 * s, -0.46, 0.024), (0.031, 0.011))  # 手掌扁
EDGES = [('waist', 'belly'), ('belly', 'ribs'), ('ribs', 'chest'), ('chest', 'upper'), ('upper', 'neck0'), ('neck0', 'neck1')]
for n in 'LR':
    EDGES += [('upper', 'sh_' + n), ('sh_' + n, 'el_' + n), ('el_' + n, 'wr_' + n), ('wr_' + n, 'tip_' + n)]

names = list(P)
me = bpy.data.meshes.new('skel')
me.from_pydata([P[k][0] for k in names], [(names.index(a), names.index(b)) for a, b in EDGES], [])
ob = bpy.data.objects.new('BodySkel', me)
scn.collection.objects.link(ob)
sk = ob.modifiers.new('Skin', 'SKIN')
sk.use_smooth_shade = True
sk.branch_smoothing = 0.6
for i, k in enumerate(names):
    sv = me.skin_vertices[0].data[i]
    sv.radius = P[k][1]
    sv.use_root = (k == 'waist')
sub = ob.modifiers.new('Subsurf', 'SUBSURF')
sub.levels = 2

# 套用修改器 → 實體網格
dg = bpy.context.evaluated_depsgraph_get()
mesh = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
body = bpy.data.objects.new('MermaidBody', mesh)
scn.collection.objects.link(body)
bpy.data.objects.remove(ob, do_unlink=True)
for p in mesh.polygons:
    p.use_smooth = True
mat = bpy.data.materials.new('Skin')
mesh.materials.append(mat)

# ---------- 骨架 ----------
arm_data = bpy.data.armatures.new('Rig')
rig = bpy.data.objects.new('Rig', arm_data)
scn.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
V = lambda k: Vector(P[k][0])
BONES = [  # 名稱, 頭, 尾, 父
    ('Spine', V('waist'), V('ribs'), None),
    ('Chest', V('ribs'), V('upper'), 'Spine'),
    ('Neck', V('upper'), V('neck1'), 'Chest'),
    ('Head', V('neck1'), V('neck1') + Vector((0, -0.2, 0.02)), 'Neck'),
]
for n in 'LR':
    BONES += [
        ('Shoulder_' + n, V('upper'), V('sh_' + n), 'Chest'),
        ('UpperArm_' + n, V('sh_' + n), V('el_' + n), 'Shoulder_' + n),
        ('ForeArm_' + n, V('el_' + n), V('wr_' + n), 'UpperArm_' + n),
        ('Hand_' + n, V('wr_' + n), V('tip_' + n), 'ForeArm_' + n),
    ]
eb = arm_data.edit_bones
for name, h, t, par in BONES:
    b = eb.new(name)
    b.head, b.tail = h, t
    if par:
        b.parent = eb[par]
        b.use_connect = (eb[par].tail - h).length < 1e-6
bpy.ops.object.mode_set(mode='OBJECT')

# ---------- 權重：每個頂點取最近兩根骨頭，反距離四次方 ----------
DEFORM = [b[0] for b in BONES if not b[0].startswith('Shoulder')]
segs = {b[0]: (b[1], b[2]) for b in BONES}
groups = {n: body.vertex_groups.new(name=n) for n in DEFORM}

def seg_dist(p, a, b):
    ab = b - a
    t = max(0.0, min(1.0, (p - a).dot(ab) / ab.length_squared))
    return (p - (a + ab * t)).length

for v in mesh.vertices:
    p = v.co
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
print('DONE', OUT_GLB, len(mesh.vertices), 'verts')
