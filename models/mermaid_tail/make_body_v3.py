# Blender 5.3 背景執行：人魚上半身 v3
# 做法：不再自己拼人體，改用現成的角色模型（Quaternius「Animated Woman」，CC0，來源 poly.pizza/m/nIItLV9nxS），
#      去掉腿和腳、轉成遊戲用的座標、骨頭改成遊戲認得的名字，匯出 body_v3.glb。
# 用法：blender -b --factory-startup -P make_body_v3.py -- <woman.glb> <out.glb> <out.blend>
# 座標（跟 v2 一樣）：頭朝 -Y（匯出後是 three 的 +Z），背朝 +Z（three 的 +Y），腰在原點。
import bpy, sys, math
from mathutils import Matrix, Vector

SRC, OUT_GLB, OUT_BLEND = sys.argv[sys.argv.index('--') + 1:][:3]
SUBDIV = 2                        # 細分次數
SCALE = 1.25                      # 放大到腰寬接近魚尾上緣
WAIST = Vector((0.0, -0.075, 1.13))   # 原模型的腰部中心（裙子腰線），搬到原點

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
bpy.ops.import_scene.gltf(filepath=SRC)

arm = bpy.data.objects['CharacterArmature']
meshes = [bpy.data.objects['Formad_Head'], bpy.data.objects['Formal_Body']]
for o in list(bpy.data.objects):
    if o is not arm and o not in meshes:
        bpy.data.objects.remove(o, do_unlink=True)

# 原模型的臉只有眉毛和兩個小黑點。補上眼白、虹膜、瞳孔、反光和嘴唇（原模型座標：上 = +Z、臉朝 -Y），整塊跟著 Head 骨頭
import bmesh
def face_extras():
    bm = bmesh.new()
    MAT = ['EyeWhite', 'Iris', 'Pupil', 'Lips']
    def blob(c, r, mi, bend=0.0):
        vs = bmesh.ops.create_uvsphere(bm, u_segments=24, v_segments=14, radius=1.0)['verts']
        bmesh.ops.transform(bm, matrix=Matrix.Translation(c) @ Matrix.Diagonal((r[0], r[1], r[2], 1.0)), verts=vs)
        for v in vs:
            v.co.z += bend * (v.co.x - c[0]) ** 2          # 嘴角往上：微笑
            for f in v.link_faces: f.material_index = mi
    for s in (1, -1):                                                         # 眼睛做扁，貼在臉上，不要凸出來
        blob((0.047 * s, -0.1495, 1.681), (0.0150, 0.0065, 0.0108), 0)        # 眼白
        blob((0.046 * s, -0.1525, 1.681), (0.0086, 0.0045, 0.0086), 1)        # 虹膜
        blob((0.046 * s, -0.1545, 1.681), (0.0046, 0.0032, 0.0046), 2)        # 瞳孔
        blob((0.046 * s + 0.003, -0.1568, 1.6845), (0.0017, 0.0012, 0.0017), 0)  # 反光
        blob((0.048 * s, -0.1500, 1.6905), (0.0165, 0.0060, 0.0030), 2, bend=-9.0)  # 上眼線
    blob((0, -0.1500, 1.5975), (0.0215, 0.0080, 0.0050), 3, bend=7.0)         # 嘴唇
    me = bpy.data.meshes.new('MermaidFace'); bm.to_mesh(me); bm.free()
    COL = {'EyeWhite': (0.96, 0.94, 0.9, 1), 'Iris': (0.05, 0.35, 0.4, 1), 'Pupil': (0.01, 0.02, 0.03, 1), 'Lips': (0.7, 0.2, 0.22, 1)}
    for n in MAT:
        m = bpy.data.materials.new(n); m.diffuse_color = COL[n]; me.materials.append(m)
    for p in me.polygons: p.use_smooth = True
    ob = bpy.data.objects.new('MermaidFace', me); bpy.context.scene.collection.objects.link(ob)
    ob.vertex_groups.new(name='Head').add(list(range(len(me.vertices))), 1.0, 'REPLACE')
    return ob
faceOb = face_extras()
meshes.append(faceOb)
bpy.context.view_layer.update()

# 不要動畫，只留靜止姿勢
arm.animation_data_clear()
for a in list(bpy.data.actions):
    bpy.data.actions.remove(a)
for pb in arm.pose.bones:
    pb.location = (0, 0, 0); pb.rotation_quaternion = (1, 0, 0, 0); pb.rotation_euler = (0, 0, 0); pb.scale = (1, 1, 1)
bpy.context.view_layer.update()

# 把物件的位移、旋轉、縮放都烤進資料，再套上「轉向＋放大＋搬到原點」
# 原模型：上 = +Z、臉朝 -Y。目標：上（頭）= -Y、胸前 = -Z → 繞 X 轉 +90°：(x, y, z) → (x, -z, y)
X = Matrix.Rotation(math.radians(90), 4, 'X') @ Matrix.Scale(SCALE, 4) @ Matrix.Translation(-WAIST)
mats = {o: o.matrix_world.copy() for o in [arm] + meshes}
for o in meshes:
    o.parent = None
arm.parent = None
for o in [arm] + meshes:
    o.data.transform(X @ mats[o])
    o.matrix_world = Matrix.Identity(4)
for o in meshes:
    o.data.update()

# 骨頭：刪掉腿，改成遊戲用的名字
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode='EDIT')
eb = arm.data.edit_bones
LEG = [b.name for b in eb if b.name.split('.')[0] in ('UpperLeg', 'LowerLeg', 'Foot', 'PT')]
for n in LEG:
    eb.remove(eb[n])
bpy.ops.object.mode_set(mode='OBJECT')
RENAME = {'Abdomen': 'Spine'}
for s in 'LR':
    RENAME.update({f'UpperArm.{s}': f'UpperArm_{s}', f'LowerArm.{s}': f'ForeArm_{s}', f'Wrist.{s}': f'Hand_{s}', f'Shoulder.{s}': f'Shoulder_{s}'})
for o in meshes:
    hips = o.vertex_groups.get('Hips')
    # 腿骨的權重併到 Hips（腰線附近可能有一點）
    for n in LEG:
        g = o.vertex_groups.get(n)
        if not g: continue
        for v in o.data.vertices:
            for ge in v.groups:
                if ge.group == g.index and ge.weight > 0:
                    hips.add([v.index], ge.weight, 'ADD')
        o.vertex_groups.remove(g)
for old, new in RENAME.items():
    arm.data.bones[old].name = new        # 頂點群組會跟著改名

for o in meshes:
    o.parent = arm
    o.matrix_parent_inverse = Matrix.Identity(4)
    for m in o.modifiers:
        if m.type == 'ARMATURE': m.object = arm
    if not any(m.type == 'ARMATURE' for m in o.modifiers):
        o.modifiers.new('Armature', 'ARMATURE').object = arm
meshes[0].name = 'MermaidHead'; meshes[1].name = 'MermaidBody'

# 原模型是一面一面的低面數風格。合併重複點 → 細分一次（權重會跟著內插）→ 平滑著色，看起來才不會一塊一塊的
for o in meshes[:2]:
    bm = bmesh.new(); bm.from_mesh(o.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
    bm.to_mesh(o.data); bm.free()
    bpy.context.view_layer.objects.active = o
    for x in bpy.data.objects: x.select_set(x is o)
    sub = o.modifiers.new('Subsurf', 'SUBSURF'); sub.levels = SUBDIV; sub.subdivision_type = 'CATMULL_CLARK'
    bpy.ops.object.modifier_move_to_index(modifier='Subsurf', index=0)
    bpy.ops.object.modifier_apply(modifier='Subsurf')
    for p in o.data.polygons: p.use_smooth = True

bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
bpy.ops.export_scene.gltf(filepath=OUT_GLB, export_format='GLB', export_apply=False, export_skins=True, export_animations=False)
for b in ('Spine', 'Chest', 'Neck', 'Head', 'UpperArm_L', 'ForeArm_L', 'Hand_L'):
    print('BONE', b, [round(x, 3) for x in arm.data.bones[b].head_local])
for o in meshes:
    ws = [v.co for v in o.data.vertices]
    print('MESH', o.name, len(ws), [round(min(w[i] for w in ws), 3) for i in range(3)], [round(max(w[i] for w in ws), 3) for i in range(3)])
print('DONE', OUT_GLB)
