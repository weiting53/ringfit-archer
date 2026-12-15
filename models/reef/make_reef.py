"""Run with Blender in background mode. All dimensions are metres."""
import math
import os
import random
import struct
import json
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector
from math import sin, cos, pi, exp

ROOT = Path(__file__).resolve().parent
TMP = ROOT / "tmp"
TMP.mkdir(exist_ok=True)
os.environ["TEMP"] = os.environ["TMP"] = str(TMP)
bpy.ops.wm.read_factory_settings(use_empty=True)
rng = random.Random(731)
TAU = 2*pi
objects = []


def mix(a, b, t):
    t = max(0, min(1, t))
    return tuple(x*(1-t)+y*t for x,y in zip(a,b))


class Surface:
    def __init__(self):
        self.v, self.f, self.c = [], [], []

    def point(self, p, c):
        self.v.append(tuple(p))
        self.c.append(c)
        return len(self.v)-1

    def join(self, a, b):
        for j in range(len(a)):
            k = (j+1) % len(a)
            self.f.append((a[j], a[k], b[k], b[j]))

    def cap(self, ring, p, c):
        v = self.point(p,c)
        for j,i in enumerate(ring):
            self.f.append((i,ring[(j+1)%len(ring)],v))

    def tube(self, centers, radii, colors, sides):
        pts = list(map(Vector, centers))
        prev = None
        axis = Vector((1,0,0))
        for i,p in enumerate(pts):
            tangent = (pts[min(i+1,len(pts)-1)]-pts[max(0,i-1)]).normalized()
            axis = (axis-tangent*axis.dot(tangent)).normalized()
            side = tangent.cross(axis)
            ring = [self.point(p+radii[i]*(axis*cos(TAU*j/sides)+side*sin(TAU*j/sides)),colors[i]) for j in range(sides)]
            if prev is None:
                self.cap(ring,p,colors[i])
            else:
                self.join(prev,ring)
            prev = ring
        self.cap(prev,pts[-1],colors[-1])

    def finish(self,name,limit,location=(0,0,0)):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.v,[],self.f)
        mesh.update()
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bmesh.ops.triangulate(bm,faces=list(bm.faces))
        bmesh.ops.recalc_face_normals(bm,faces=list(bm.faces))
        assert all(e.is_manifold for e in bm.edges),name
        assert min(f.calc_area() for f in bm.faces)>1e-10,name
        assert len(bm.faces)<=limit,(name,len(bm.faces))
        bm.to_mesh(mesh)
        bm.free()
        attr = mesh.color_attributes.new(name="Col",type="BYTE_COLOR",domain="POINT")
        for el,c in zip(attr.data,self.c):
            el.color_srgb = (*c,1)
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        shader = mat.node_tree.nodes.get("Principled BSDF")
        node = mat.node_tree.nodes.new("ShaderNodeVertexColor")
        node.layer_name = "Col"
        mat.node_tree.links.new(node.outputs["Color"],shader.inputs["Base Color"])
        shader.inputs["Roughness"].default_value = .68
        mesh.materials.append(mat)
        for f in mesh.polygons:
            f.use_smooth = True
        obj = bpy.data.objects.new(name,mesh)
        bpy.context.collection.objects.link(obj)
        obj.location = location
        objects.append(obj)
        return obj


def branch(start, angle, length, width, lean, depth):
    points, radii, colors = [], [], []
    for t,r in [(0,1),(.4,.87),(.72,.68),(.92,.50),(1,.22)]:
        d = length*lean*(1.45*t-.55*t*t)
        p = start+Vector((d*cos(angle+.12*t),d*sin(angle+.12*t),length*t))
        points.append(p)
        radii.append(width*r)
        colors.append(mix((.64,.43,.22),(.93,.84,.94),(.12 if depth else .23)+t**3*(.30 if depth else .77)))
    s.tube(points,radii,colors,7)
    if depth:
        for i,offset in [(2,-1),(3,1)]:
            branch(points[i],angle+offset*rng.uniform(.65,1.35),length*rng.uniform(.65,.80),width*.65,rng.uniform(.45,1.38),depth-1)


s = Surface()
for j in range(3):
    a = j*TAU/3
    branch(Vector((.065*cos(a),.065*sin(a),.035)),a,.39+j*.018,.067,.64,3)
# Ground the tilted basal rings and normalize colony height.
zmin = min(p[2] for p in s.v)
zmax = max(p[2] for p in s.v)
s.v = [(x,y,.9*(z-zmin)/(zmax-zmin)) for x,y,z in s.v]
s.finish("coral_staghorn",3500)

s = Surface()
N = 36
rows = []
for i in range(41):
    u = i/41
    ring = []
    for j in range(N):
        a = TAU*j/N
        lat = u*pi/2 + sin(pi*u)*(.103*sin(3*a+7*u)+.074*sin(5*a-10*u)+.048*cos(2*a+16*u))
        ridge = (1-cos(TAU*i/4))/2
        scale = .515+.035*ridge
        ring.append(s.point((scale*cos(lat)*cos(a),scale*cos(lat)*sin(a),scale*sin(lat)),mix((.28,.32,.15),(.76,.76,.40),ridge**.7)))
    if rows:
        s.join(rows[-1],ring)
    rows.append(ring)
s.cap(rows[0],(0,0,0),(.32,.34,.16))
s.cap(rows[-1],(0,0,.54),(.7,.70,.36))
s.finish("coral_brain",3000)

s = Surface()
s.tube([(0,0,0),(0,0,.08),(-.023,.005,.25),(0,0,.40)],[.16,.12,.105,.23],[(.28,.46,.35)]*4,15)
for layer,(cx,cy,z,rad) in enumerate([(-.19,.07,.32,.54),(.10,-.02,.43,.70)]):
    prev = None
    for k,(u,h) in enumerate([(.10,-.075),(.55,-.058),(.94,-.028),(1,0),(.95,.018),(.81,.022),(.65,.029),(.48,.035),(.31,.037),(.14,.04)]):
        ring = []
        for j in range(66):
            a = TAU*j/66
            r = rad*u*(1+.065*sin(7*a+layer)+.045*sin(11*a+.7)+.035*cos(3*a))
            knob = rng.uniform(0,.052) if k>=5 else 0
            ring.append(s.point((cx+r*cos(a),cy+.86*r*sin(a),z+h+.033*u*sin(4*a+layer)+knob),mix((.21,.55,.46),(.78,.90,.68),(.85 if k in (3,4) else knob*9+.07))))
        if prev is None:
            s.cap(ring,(cx,cy,z-.08),(.28,.49,.40))
        else:
            s.join(prev,ring)
        prev = ring
    s.cap(prev,(cx,cy,z+.06),(.38,.68,.53))
s.finish("coral_table",3000)

s = Surface()
for i in range(8):
    a = i*2.4
    d = .11*math.sqrt(i)
    h = [.88,.59,.72,.39,.65,.49,.34,.56][i]
    base = mix((.91,.32,.19),(.55,.24,.65),(i*3%8)/7)
    prev = None
    for k,(t,r,shade) in enumerate([(0,.079,.55),(.15,.073,.72),(.64,.079,.92),(.93,.094,1),(1,.092,1),(.994,.071,.85),(.86,.061,.45),(.23,.045,.17)]):
        ring = []
        for j in range(18):
            b = TAU*j/18
            rr = r*(1+.064*sin(5*b+a)+.031*sin(3*b-a))
            ring.append(s.point(((d+.083*t*t)*cos(a)+rr*cos(b),(d+.083*t*t)*sin(a)+rr*sin(b),t*h+.013*t*sin(2*b+a)),mix(tuple(v*shade for v in base),(1,.77,.68),.38 if k in (4,5) else .015)))
        center = ((d+.083*t*t)*cos(a),(d+.083*t*t)*sin(a),t*h)
        if prev is None:
            s.cap(ring,center,base)
        else:
            s.join(prev,ring)
        prev = ring
    s.cap(prev,center,tuple(v*.17 for v in base))
s.finish("coral_tubes",2500)

s = Surface()
s.tube([(0,0,0),(0,0,.034),(0,0,.09),(0,0,.104)],[.095,.087,.127,.105],[(.53,.21,.37),(.79,.34,.49),(.96,.57,.65),(.69,.28,.48)],24)
for i in range(46):
    a = i*2.39996
    u = math.sqrt((i+.5)/46)
    start = .115*u
    reach = .026+.081*u
    h = .155-.055*u+rng.uniform(-.021,.019)
    pts = []
    for t in [0,.46,.78,.91,1]:
        b = a+.25*sin(t*pi+i)*t
        r = start+reach*t**1.6
        pts.append((r*cos(b),r*sin(b),.093+h*t))
    s.tube(pts,[.011,.009,.007,.010,.004],[(.79,.32,.52),(.99,.57,.70),(1,.73,.80),(1,.89,.89),(1,.97,.94)],6)
s.finish("anemone",3000)

for top in [False,True]:
    s = Surface()
    prev = None
    for k,(r,thick) in enumerate([(.10,1),(.29,1),(.49,1),(.68,1),(.83,1),(.94,1),(1,0),(.966,-1),(.89,-1),(.73,-1),(.52,-1),(.30,-1),(.11,-1)]):
        ring = []
        for j in range(88):
            a = TAU*j/88
            # Fan coordinates radiate from the posterior hinge.
            x = 1.45*r*cos(a)
            y = .89*r*sin(a)
            fan = math.atan2(x,y+.91)
            rib = cos(15*fan)
            scallop = 1+.042*r**2*rib
            x *= scallop
            y *= scallop
            lip = .55+.11*r**2*rib*(.64+.36*sin(a))
            dome = (1-r*r)**.83*(.49+.057*min(1,r*4)*rib)
            z = lip+(1 if top else -1)*(dome-(.075*(1-r**5) if thick<0 else 0))
            if thick==1:
                c = mix((.57,.48,.66),(.95,.88,.74),.48+.29*rib+.15*cos(46*r))
            else:
                c = mix((.85,.80,.88),mix((.06,.43,.56),(.24,.83,.72),.5+.5*rib),min(1,max(0,(r-.66)*4)))
            ring.append(s.point((x,y,z),c))
        if prev is None:
            s.cap(ring,(0,0,.55+(.49 if top else -.49)),(.85,.78,.72))
        else:
            s.join(prev,ring)
        prev = ring
    s.cap(prev,(0,0,.55+(.415 if top else -.415)),(.84,.8,.87))
    if not top:
        # Flatten a small resting patch while preserving the common lip.
        low = min(p[2] for p in s.v)
        s.v = [(x,y,max(0,z-(low+.009)*max(0,1-z/.45))) for x,y,z in s.v]
    hinge = s.v[6*88+66] if top else (0,0,0)
    s.v = [(x-hinge[0],y-hinge[1],z-hinge[2]) for x,y,z in s.v]
    s.finish("clam_top" if top else "clam_bottom",2500,hinge)

bpy.ops.export_scene.gltf(filepath=str(ROOT/"reef.glb"),export_format="GLB",export_yup=True,export_vertex_color="ACTIVE",export_animations=False)
# Read back the actual GLB metadata before staging the preview.
data = (ROOT/"reef.glb").read_bytes()
doc = json.loads(data[20:20+struct.unpack_from("<I",data,12)[0]])
report = []
for mesh in doc["meshes"]:
    prim, = mesh["primitives"]
    assert "COLOR_0" in prim["attributes"]
    pos = doc["accessors"][prim["attributes"]["POSITION"]]
    node = next(n for n in doc["nodes"] if n.get("name")==mesh["name"])
    delta = node.get("translation",[0,0,0])
    bounds = [tuple(round(v+d,4) for v,d in zip(pos[key],delta)) for key in ("min","max")]
    report.append((mesh["name"],doc["accessors"][prim["indices"]]["count"]//3,bounds))

# Orthographic studio sheet, small specimens grouped separately from the clam.
scene = bpy.context.scene
places = [(-2.0,1.25,0),(-.40,1.25,0),(1.48,1.25,0),(-2.05,-1.12,0),(-1.05,-1.34,0),(.98,-1.45,0),(.98,-1.45,0)]
for obj,offset in zip(objects,places):
    obj.location += Vector(offset)
for obj in objects[-2:]:
    obj.rotation_euler.z = pi
objects[-1].location.y = places[-1][1]-hinge[1]
objects[-1].rotation_euler.x = math.radians(27)
bpy.ops.mesh.primitive_plane_add(size=200)
floor = bpy.context.object
mat = bpy.data.materials.new("Deep teal studio")
mat.diffuse_color = (.024,.066,.073,1)
floor.data.materials.append(mat)
floor.location.z = -.006
def aim(obj,target):
    obj.rotation_euler = (Vector(target)-obj.location).to_track_quat('-Z','Y').to_euler()
bpy.ops.object.camera_add(location=(0,-9,6.2))
cam = bpy.context.object
aim(cam,(0,0,.45))
cam.data.type = "ORTHO"
cam.data.ortho_scale = 6.15
scene.camera = cam
for xyz,power,size in [((-3,-4,7),610,5),((4,1,6),500,4),((0,5,4),380,3)]:
    bpy.ops.object.light_add(type="AREA",location=xyz)
    lamp = bpy.context.object
    lamp.data.energy = power
    lamp.data.shape = 'DISK'
    lamp.data.size = size
    aim(lamp,(0,0,0))
scene.world = bpy.data.worlds.new("Studio")
scene.world.color = (.24,.24,.24)
# Eevee renders the actual vertex-colored materials.
scene.render.engine = "BLENDER_EEVEE"
scene.render.resolution_x = 1600
scene.render.resolution_y = 900
scene.render.resolution_percentage = 100
scene.render.filepath = str(ROOT/"preview.png")
bpy.ops.render.render(write_still=True)
for name,count,bounds in report:
    print(f"{name:16s} {count:4d} tris   GLB world bounds (m) {bounds}")


