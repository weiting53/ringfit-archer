# Blender 5.3 背景執行：人魚上半身 v4
# 做法：用現成的女生角色（VRoid 預設角色 Sendagaya Shino，CC0），臉和長髮都是原模型的，不自己畫。
#      去掉腰以下、轉成遊戲用的座標、骨頭改成遊戲認得的名字，匯出 body_v4.glb。
# 用法：blender -b --factory-startup -P make_body_v4.py -- <shino.glb> <out.glb> <out.blend> [notop]
# 座標（跟 v2、v3 一樣）：頭朝 -Y（匯出後是 three 的 +Z），背朝 +Z（three 的 +Y），腰在原點。
import bpy, bmesh, sys, math
from mathutils import Matrix, Vector

args = sys.argv[sys.argv.index('--') + 1:]
SRC, OUT_GLB, OUT_BLEND = args[:3]
NOTOP = 'notop' in args            # 拿掉上衣和領結，只留身體
SCALE = 1.3
WAIST = Vector((0.0, 0.01, 1.0))   # 原模型的腰部中心，搬到原點
CUT = 0.93                         # 這個高度以下的面全部刪掉（腿、裙子、鞋）

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)
bpy.ops.import_scene.gltf(filepath=SRC)
arm = bpy.data.objects['Armature']
meshes = [o for o in bpy.data.objects if o.type == 'MESH' and o.parent is arm]
for o in list(bpy.data.objects):
    if o is not arm and o not in meshes:
        bpy.data.objects.remove(o, do_unlink=True)

arm.animation_data_clear()
for a in list(bpy.data.actions):
    bpy.data.actions.remove(a)

# 刪掉不要的面：腰以下、裙子、鞋（和上衣）
DROP = ['Bottoms', 'Shoes'] + (['Tops', 'AccessoryNeck'] if NOTOP else [])
for o in meshes:
    me = o.data
    bm = bmesh.new(); bm.from_mesh(me)
    names = [m.name for m in me.materials]
    dead = [f for f in bm.faces if any(k in names[f.material_index] for k in DROP) or all(v.co.z < CUT for v in f.verts)]
    bmesh.ops.delete(bm, geom=dead, context='FACES')
    bm.to_mesh(me); bm.free()
    ws = [v.co for v in me.vertices if abs(v.co.z - WAIST.z) < 0.02]
    if ws: print('WAIST', o.name, 'x', round(min(w.x for w in ws), 3), round(max(w.x for w in ws), 3), 'y', round(min(w.y for w in ws), 3), round(max(w.y for w in ws), 3))

# 轉向＋放大＋搬到原點。原模型：上 = +Z、臉朝 +Y。先繞 Z 轉 180°（臉朝 -Y），再繞 X 轉 +90°（頭朝 -Y、胸前朝 -Z）
X = Matrix.Rotation(math.radians(90), 4, 'X') @ Matrix.Rotation(math.radians(180), 4, 'Z') @ Matrix.Scale(SCALE, 4) @ Matrix.Translation(-WAIST)
mats = {o: o.matrix_world.copy() for o in [arm] + meshes}
for o in meshes: o.parent = None
for o in meshes:
    o.data.transform(X @ mats[o], shape_keys=True); o.matrix_world = Matrix.Identity(4); o.data.update()
arm.data.transform(X @ mats[arm]); arm.matrix_world = Matrix.Identity(4)

# 骨頭：刪掉腿和裙子，改成遊戲用的名字
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode='EDIT')
eb = arm.data.edit_bones
LEG = [b.name for b in eb if any(k in b.name for k in ('Leg', 'Foot', 'Toe', 'Skirt'))]
for n in LEG: eb.remove(eb[n])
bpy.ops.object.mode_set(mode='OBJECT')
RENAME = {'J_Bip_C_Spine': 'Spine', 'J_Bip_C_Chest': 'Spine2', 'J_Bip_C_UpperChest': 'Chest', 'J_Bip_C_Neck': 'Neck', 'J_Bip_C_Head': 'Head', 'J_Bip_C_Hips': 'Hips'}
for s in 'LR':
    RENAME.update({f'J_Bip_{s}_UpperArm': f'UpperArm_{s}', f'J_Bip_{s}_LowerArm': f'ForeArm_{s}', f'J_Bip_{s}_Hand': f'Hand_{s}', f'J_Bip_{s}_Shoulder': f'Shoulder_{s}'})
for o in meshes:
    hips = o.vertex_groups.get('J_Bip_C_Hips')
    for n in LEG:
        g = o.vertex_groups.get(n)
        if not g: continue
        if hips:
            for v in o.data.vertices:
                for ge in v.groups:
                    if ge.group == g.index and ge.weight > 0: hips.add([v.index], ge.weight, 'ADD')
        o.vertex_groups.remove(g)
for old, new in RENAME.items():
    arm.data.bones[old].name = new
for i, b in enumerate([b for b in arm.data.bones if b.name.startswith('HairJoint')]):
    b.name = f'Hair_{i:03d}'       # 頭髮的骨頭：遊戲裡用來讓頭髮飄

for o in meshes:
    o.parent = arm; o.matrix_parent_inverse = Matrix.Identity(4)
    for m in o.modifiers:
        if m.type == 'ARMATURE': m.object = arm

bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
bpy.ops.export_scene.gltf(filepath=OUT_GLB, export_format='GLB', export_apply=False, export_skins=True, export_animations=False, export_morph=True, export_image_format='AUTO')
for b in ('Spine', 'Chest', 'Neck', 'Head', 'UpperArm_L', 'ForeArm_L', 'Hand_L'):
    print('BONE', b, [round(x, 3) for x in arm.data.bones[b].head_local])
for o in meshes:
    ws = [v.co for v in o.data.vertices]
    print('MESH', o.name, len(ws), [round(min(w[i] for w in ws), 3) for i in range(3)], [round(max(w[i] for w in ws), 3) for i in range(3)])
    if o.data.shape_keys: print('KEYS', [k.name for k in o.data.shape_keys.key_blocks])
print('DONE', OUT_GLB)
