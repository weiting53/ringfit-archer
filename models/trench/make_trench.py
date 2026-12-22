"""Rock set pieces for the trench: arch, spire, overhang, basalt columns.

Run with Blender in background mode:
    blender -b -P make_trench.py
Writes trench.glb and preview.png next to this file. Each piece is roughly unit
sized with its origin where it attaches (floor or wall); the game scales and places them.
Blender Z is up; the exporter converts to glTF Y-up.
"""
import math
import os
import random
from math import sin, cos, pi
from pathlib import Path

import bpy
import bmesh
from mathutils import Vector, noise

ROOT = Path(__file__).resolve().parent
TMP = ROOT / "tmp"
TMP.mkdir(exist_ok=True)
os.environ["TEMP"] = os.environ["TMP"] = str(TMP)
bpy.ops.wm.read_factory_settings(use_empty=True)
rng = random.Random(4207)
TAU = 2 * pi


def fbm(p, octaves=4, scale=1.0):
    s, a, f, n = 0.0, 1.0, scale, 0.0
    for _ in range(octaves):
        s += a * noise.noise(Vector(p) * f)
        n += a
        a *= 0.5
        f *= 2.07
    return s / n


def rocky(p, seed):
    """Displacement along the normal: broad lumps, cracks, and stepped strata."""
    q = Vector(p) + Vector((seed * 3.1, seed * 1.7, seed * 5.3))
    lumps = fbm(q, 3, 2.2)
    ridged = 1.0 - abs(fbm(q + Vector((7, 3, 1)), 3, 5.0)) * 2.0      # sharp creases
    strata = sin(q.z * 26 + fbm(q, 2, 3.0) * 5)                       # horizontal layering
    strata = max(-1.0, min(1.0, strata * 2.5))
    return lumps * 0.55 + ridged * 0.14 + strata * 0.045 + fbm(q, 2, 17.0) * 0.05


def finish(name, verts, faces, smooth=True):
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    for poly in me.polygons:
        poly.use_smooth = smooth
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def grid_faces(nu, nv, wrap_u=False, wrap_v=False):
    """Quads for a (nu x nv) vertex grid indexed u * nv + v."""
    faces = []
    for u in range(nu if wrap_u else nu - 1):
        for v in range(nv if wrap_v else nv - 1):
            a, b = u * nv + v, u * nv + (v + 1) % nv
            c, d = ((u + 1) % nu) * nv + (v + 1) % nv, ((u + 1) % nu) * nv + v
            faces.append((a, b, c, d))
    return faces


def make_arch():
    """A natural rock bridge standing in the XZ plane: span 2 (x from -1 to 1), top near z = 1.
    The legs run a little below z = 0 so they can be sunk into the floor and walls."""
    nu, nv, verts = 120, 30, []
    for u in range(nu):
        t = u / (nu - 1)
        th = math.radians(-22) + t * math.radians(224)               # along the arch
        thick = 0.2 + 0.1 * abs(cos(th)) ** 1.5 + 0.05 * fbm((th * 2, 0, 1.3), 2, 1.0)   # heavier at the feet
        centre = Vector((cos(th) * (1.0 + 0.06 * sin(th * 3.0)), 0.0, sin(th) * 0.92))
        out = Vector((cos(th), 0.0, sin(th)))
        for v in range(nv):
            ph = v / nv * TAU
            n = out * cos(ph) + Vector((0, 1, 0)) * sin(ph)
            # deeper front-to-back than tall, like a slab the water wore a hole through
            p = centre + out * cos(ph) * thick + Vector((0, 1, 0)) * sin(ph) * thick * 1.45
            verts.append(p + n * (fbm(p + Vector((3, 1, 8)), 3, 1.3) * 0.16 + rocky(p * 0.9, 1) * 0.1))   # big slabs first, fine cracks second
    faces = grid_faces(nu, nv, wrap_v=True)
    faces.append(tuple(range(nv - 1, -1, -1)))
    faces.append(tuple((nu - 1) * nv + v for v in range(nv)))
    return finish("Arch", verts, faces)


def make_spire():
    """A leaning rock spire: base on z = 0, tip near z = 1."""
    nu, nv, verts = 56, 28, []
    for u in range(nu):
        t = u / (nu - 1)
        r = 0.26 * (1 - t) ** 0.75 * (1 + 0.22 * sin(t * 9.0) * (1 - t)) + 0.012
        centre = Vector((0.1 * t * t + 0.03 * sin(t * 6), 0.06 * sin(t * 4.2), t))
        for v in range(nv):
            ph = v / nv * TAU
            n = Vector((cos(ph), sin(ph), 0.25)).normalized()
            p = centre + Vector((cos(ph), sin(ph), 0)) * r
            verts.append(p + n * rocky(p * 1.8, 2) * 0.16 * (1 - t * 0.8))
    faces = grid_faces(nu, nv, wrap_v=True)
    faces.append(tuple(range(nv - 1, -1, -1)))
    faces.append(tuple((nu - 1) * nv + v for v in range(nv)))
    return finish("Spire", verts, faces)


def make_overhang():
    """A shelf sticking out of a wall along +Y: attaches at y = 0, reaches y = 1, flat-ish top at z = 0."""
    nu, nv, verts = 44, 36, []
    for u in range(nu):
        t = u / (nu - 1)                                               # 0 at the wall, 1 at the lip
        half_w = 0.62 * (1 - t ** 2.2) ** 0.5 + 0.02
        depth = 0.34 * (1 - t) ** 0.8 + 0.03                           # thick at the wall, thin lip
        for v in range(nv):
            ph = v / nv * TAU
            x, z = cos(ph) * half_w, sin(ph)
            z = z * 0.05 if z > 0 else z * depth                       # top nearly flat, belly hangs down
            p = Vector((x, t * 1.0 - 0.12, z))
            n = Vector((cos(ph), 0.3, sin(ph))).normalized()
            verts.append(p + n * rocky(p * 1.6, 3) * (0.05 if sin(ph) > 0.2 else 0.15))
    faces = grid_faces(nu, nv, wrap_v=True)
    faces.append(tuple(range(nv - 1, -1, -1)))
    faces.append(tuple((nu - 1) * nv + v for v in range(nv)))
    return finish("Overhang", verts, faces)


def make_columns():
    """A cluster of hexagonal basalt columns on z = 0, tallest about 1, footprint about 1 across."""
    verts, faces, R = [], [], 0.105
    for qx in range(-4, 5):
        for qy in range(-4, 5):
            cx, cy = R * 1.5 * qx, R * math.sqrt(3) * (qy + qx / 2)
            d = math.hypot(cx, cy)
            if d > 0.5 + 0.08 * fbm((cx * 3, cy * 3, 0), 2, 1.0):
                continue
            h = max(0.08, (1.0 - d * 1.5) * (0.75 + 0.5 * fbm((cx * 4, cy * 4, 2.0), 2, 1.0)) + rng.uniform(-0.1, 0.1))
            tilt = Vector((rng.uniform(-0.04, 0.04), rng.uniform(-0.04, 0.04), 0))
            base = len(verts)
            rr = R * 0.97
            for z, s, off in ((-0.25, 1.0, 0.0), (h - 0.012, 1.0, 1.0), (h, 0.86, 1.0)):   # shaft, then a small chamfer
                for k in range(6):
                    a = k / 6 * TAU
                    verts.append(Vector((cx + cos(a) * rr * s, cy + sin(a) * rr * s, z)) + tilt * off * h)
            for ring in range(2):
                for k in range(6):
                    a, b = base + ring * 6 + k, base + ring * 6 + (k + 1) % 6
                    faces.append((a, b, b + 6, a + 6))
            faces.append(tuple(base + 12 + k for k in range(6)))
    return finish("Columns", verts, faces, smooth=False)


pieces = [make_arch(), make_spire(), make_overhang(), make_columns()]

mat = bpy.data.materials.new("TrenchRock")
mat.diffuse_color = (0.42, 0.45, 0.5, 1)
for ob in pieces:
    ob.data.materials.append(mat)
    print(f"{ob.name}: {len(ob.data.vertices)} verts, {len(ob.data.polygons)} faces")

bpy.ops.export_scene.gltf(filepath=str(ROOT / "trench.glb"), export_format="GLB", export_yup=True, export_animations=False)
print("exported", ROOT / "trench.glb")

# ---------- preview render (does not affect the export) ----------
try:
    for i, ob in enumerate(pieces):
        ob.location.x = (i - 1.5) * 2.6
    scene = bpy.context.scene
    cam = bpy.data.objects.new("Cam", bpy.data.cameras.new("Cam"))
    scene.collection.objects.link(cam)
    cam.location = (0.6, -9.5, 2.6)
    cam.rotation_euler = (math.radians(80), 0, math.radians(3))
    cam.data.lens = 34
    scene.camera = cam
    sun = bpy.data.objects.new("Sun", bpy.data.lights.new("Sun", "SUN"))
    sun.data.energy = 4
    sun.rotation_euler = (math.radians(50), 0, math.radians(35))
    scene.collection.objects.link(sun)
    world = bpy.data.worlds.new("W")
    world.color = (0.16, 0.22, 0.28)
    scene.world = world
    scene.render.engine = "BLENDER_EEVEE"
    scene.render.resolution_x, scene.render.resolution_y = 1600, 800
    scene.render.filepath = str(ROOT / "preview.png")
    bpy.ops.render.render(write_still=True)
    print("rendered preview")
except Exception as e:                                                  # noqa: BLE001
    print("preview render skipped:", e)
