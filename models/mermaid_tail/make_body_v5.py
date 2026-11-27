# Blender 5.3 背景執行（要載入 MPFB 外掛，所以不能加 --factory-startup）：人魚上半身 v5
# 做法：用 MakeHuman（MPFB 外掛）產生寫實的歐美女生，配現成的長髮和運動內衣，不自己畫。
#      去掉腰以下、轉成遊戲用的座標、骨頭改成遊戲認得的名字，匯出 body_v5.glb。
# 用法：blender -b -P make_body_v5.py -- <素材資料夾> <out.glb> <out.blend>
# 座標（跟前幾版一樣）：頭朝 -Y（匯出後是 three 的 +Z），背朝 +Z（three 的 +Y），腰在原點。
import bpy, bmesh, sys, math, os
from mathutils import Matrix, Vector
import addon_utils
addon_utils.enable('bl_ext.user_default.mpfb', default_set=True)     # 背景模式下外掛不一定已啟用，這裡只在這次執行中啟用
from bl_ext.user_default.mpfb.services.humanservice import HumanService
from bl_ext.user_default.mpfb.services.targetservice import TargetService

args = sys.argv[sys.argv.index('--') + 1:]
ASSETS, OUT_GLB, OUT_BLEND = args[:3]
SYS = os.path.join(ASSETS, 'makehuman_system_assets_cc0')
HAIR = os.path.join(SYS, 'hair', 'long01', 'long01.mhclo')
TOP = os.path.join(ASSETS, 'underwear02_cc0', 'clothes', 'punkduck_sport_bra', 'punkduck_sport_bra.mhclo')
SKIN = os.path.join(SYS, 'skins', 'young_caucasian_female', 'young_caucasian_female.mhmat')
SCALE = 1.15
CUT_BELOW = 0.06      # 腰以下留這麼多（公尺），塞進魚尾裡

for o in list(bpy.data.objects):
    bpy.data.objects.remove(o, do_unlink=True)

md = TargetService.get_default_macro_info_dict()
md.update({'gender': 0.0, 'age': 0.5, 'muscle': 0.6, 'weight': 0.42, 'proportions': 0.85, 'height': 0.5, 'cupsize': 0.5, 'firmness': 0.7})
md['race'] = {'asian': 0.0, 'caucasian': 1.0, 'african': 0.0}
base = HumanService.create_human(scale=0.1, macro_detail_dict=md)
HumanService.set_character_skin(SKIN, base, skin_type='GAMEENGINE', material_instances=False)
HumanService.add_builtin_rig(base, 'game_engine')     # 先加骨架，之後加的頭髮、眼睛、衣服才會跟著骨頭動
for typ, f in (('Eyes', os.path.join(SYS, 'eyes', 'low-poly', 'low-poly.mhclo')),
               ('Eyebrows', os.path.join(SYS, 'eyebrows', 'eyebrow001', 'eyebrow001.mhclo')),
               ('Eyelashes', os.path.join(SYS, 'eyelashes', 'eyelashes01', 'eyelashes01.mhclo')),
               ('Hair', HAIR), ('Clothes', TOP)):
    HumanService.add_mhclo_asset(f, base, asset_type=typ, subdiv_levels=0, material_type='GAMEENGINE')
bpy.context.view_layer.update()
arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
meshes = [o for o in bpy.data.objects if o.type == 'MESH']
print('OBJS', [(o.name, len(o.data.vertices), [m.type for m in o.modifiers], len(o.vertex_groups)) for o in meshes])

# 把形狀和遮罩都烤進網格（輔助用的面、被衣服蓋住的面會被遮罩拿掉），骨架修改器留著
for o in meshes:
    bpy.context.view_layer.objects.active = o
    for x in bpy.data.objects:
        x.select_set(x is o)
    if o.data.shape_keys:
        try:
            TargetService.bake_targets(o)
        except Exception as e:
            print('bake via shape_key_remove', e)
            bpy.ops.object.shape_key_remove(all=True, apply_mix=True)
    for m in list(o.modifiers):
        if m.type == 'ARMATURE':
            continue
        if m.type == 'SUBSURF':
            o.modifiers.remove(m)
            continue
        try:
            bpy.ops.object.modifier_apply(modifier=m.name)
        except Exception as e:
            print('modifier', o.name, m.name, e)
            o.modifiers.remove(m)

bones = arm.data.bones
W = arm.matrix_world
waist = W @ bones['spine_01'].head_local
print('WAISTBONE', [round(x, 3) for x in waist], 'HEAD', [round(x, 3) for x in (W @ bones['head'].head_local)])
allv = [o.matrix_world @ v.co for o in meshes for v in o.data.vertices]
print('BOUNDS', [round(min(v[i] for v in allv), 3) for i in range(3)], [round(max(v[i] for v in allv), 3) for i in range(3)])
ey = [o for o in meshes if 'low-poly' in o.name.lower() or 'eye' in o.name.lower()]
headc = W @ bones['head'].head_local
facey = sum((o.matrix_world @ v.co).y for o in ey for v in o.data.vertices) / max(1, sum(len(o.data.vertices) for o in ey))
FACE_NEG_Y = facey < headc.y
print('FACE toward -Y:', FACE_NEG_Y, [o.name for o in ey])

WAIST = Vector((0.0, waist.y, waist.z + 0.02))
for o in meshes:
    me = o.data
    mw = o.matrix_world
    bm = bmesh.new()
    bm.from_mesh(me)
    dead = [f for f in bm.faces if all((mw @ v.co).z < WAIST.z - CUT_BELOW for v in f.verts)]
    bmesh.ops.delete(bm, geom=dead, context='FACES')
    bm.to_mesh(me)
    bm.free()
    ws = [mw @ v.co for v in me.vertices]
    ws = [w for w in ws if abs(w.z - WAIST.z) < 0.02 and abs(w.x) < 0.3]
    if ws:
        print('WAIST', o.name, 'x', round(min(w.x for w in ws), 3), round(max(w.x for w in ws), 3), 'y', round(min(w.y for w in ws), 3), round(max(w.y for w in ws), 3))

# 轉向＋搬到原點。MakeHuman：上 = +Z、臉朝 -Y → 繞 X 轉 +90°：頭朝 -Y、胸前朝 -Z
R = Matrix.Rotation(math.radians(90), 4, 'X')
if not FACE_NEG_Y:
    R = R @ Matrix.Rotation(math.radians(180), 4, 'Z')
X = R @ Matrix.Scale(SCALE, 4) @ Matrix.Translation(-WAIST)
mats = {o: o.matrix_world.copy() for o in [arm] + meshes}
for o in meshes:
    o.parent = None
for o in meshes:
    o.data.transform(X @ mats[o])
    o.matrix_world = Matrix.Identity(4)
    o.data.update()
arm.data.transform(X @ mats[arm])
arm.matrix_world = Matrix.Identity(4)

bpy.context.view_layer.objects.active = arm
for x in bpy.data.objects:
    x.select_set(x is arm)
bpy.ops.object.mode_set(mode='EDIT')
eb = arm.data.edit_bones
LEG = [b.name for b in eb if b.name.split('_')[0] in ('thigh', 'calf', 'foot', 'ball')]
for n in LEG:
    eb.remove(eb[n])
bpy.ops.object.mode_set(mode='OBJECT')
RENAME = {'spine_01': 'Spine', 'spine_02': 'Spine2', 'spine_03': 'Chest', 'neck_01': 'Neck', 'head': 'Head', 'pelvis': 'Hips'}
for s, S in (('l', 'L'), ('r', 'R')):
    RENAME.update({f'upperarm_{s}': f'UpperArm_{S}', f'lowerarm_{s}': f'ForeArm_{S}', f'hand_{s}': f'Hand_{S}', f'clavicle_{s}': f'Shoulder_{S}'})
bone_names = set(b.name for b in arm.data.bones) | set(LEG)
for o in meshes:
    hips = o.vertex_groups.get('pelvis')
    for n in LEG:
        g = o.vertex_groups.get(n)
        if not g:
            continue
        if hips:
            for v in o.data.vertices:
                for ge in v.groups:
                    if ge.group == g.index and ge.weight > 0:
                        hips.add([v.index], ge.weight, 'ADD')
        o.vertex_groups.remove(g)
    for g in list(o.vertex_groups):           # 只留骨頭的權重群組，其他輔助群組拿掉
        if g.name not in bone_names:
            o.vertex_groups.remove(g)
for old, new in RENAME.items():
    arm.data.bones[old].name = new
for o in meshes:
    o.parent = arm
    o.matrix_parent_inverse = Matrix.Identity(4)
    for m in o.modifiers:
        if m.type == 'ARMATURE':
            m.object = arm
    if not any(m.type == 'ARMATURE' for m in o.modifiers):
        o.modifiers.new('Armature', 'ARMATURE').object = arm
    for p in o.data.polygons:
        p.use_smooth = True

bpy.ops.wm.save_as_mainfile(filepath=OUT_BLEND)
bpy.ops.export_scene.gltf(filepath=OUT_GLB, export_format='GLB', export_apply=False, export_skins=True, export_animations=False, export_image_format='JPEG', export_jpeg_quality=88)
for b in ('Spine', 'Chest', 'Neck', 'Head', 'UpperArm_L', 'ForeArm_L', 'Hand_L'):
    print('BONE', b, [round(x, 3) for x in arm.data.bones[b].head_local])
for o in meshes:
    ws = [v.co for v in o.data.vertices]
    if ws:
        print('MESH', o.name, len(ws), [round(min(w[i] for w in ws), 3) for i in range(3)], [round(max(w[i] for w in ws), 3) for i in range(3)], [m.name for m in o.data.materials])
print('DONE', OUT_GLB)
