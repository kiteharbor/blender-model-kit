"""The builder a model script draws its parts into: one bmesh whose faces each carry a catalogue
material, a part's random shade and the part's number. Blender 5.2; not run by itself. Nothing
here names a game.

API (import builder as K, with the kit's blender/ folder on sys.path)

  b = K.Builder(rnd=None)     an empty mesh. `rnd` is the random.Random a part's shade comes
                              from (the module's own random by default, so a script that
                              calls random.seed() once gets the same model every run)
  b.add(verts, faces, name, names=None, per_face=False)
                              a part: Vectors, faces as tuples of indices into them, every face
                              in the material `name` or each in its own from `names`; one
                              random shade for the part, or one a face with per_face=True.
                              Every add() is a part with a number of its own
  b.box(centre, size, name, rot=Matrix())
                              a box of `size` (x, y, z) round `centre`, turned by `rot`
  b.ring(sides, profile, name, turn=0.0, cap_top=False, cap_bottom=False, names=None,
         matrix=None)          a solid of revolution of `sides` facets through (radius, height)
                              points round Z, bottom up; `names` a material a band; `matrix`
                              moves it into place (an axle lying along X)
  b.fixed                     None, or a shade every part takes (a run of one colour)
  b.to_object(name)           the faces as an object of the scene: doubles merged, normals
                              outward, and the face attributes "colour", "shade" and "part"

A face's material is an index into materials.NAMES, so materials.use(ids) comes first; its
shade runs from 0 to materials.SHADES - 1. materials.py (the atlas, the shade bake, culling),
props.py and texels.py all work on a Builder or on the object it makes.
"""
import math
import random

import bmesh
import bpy
from mathutils import Matrix, Vector

import materials as M


class Builder:
    """Collects the faces of one mesh, each with its material, shade and part."""

    def __init__(self, rnd: random.Random | None = None) -> None:
        self.bm = bmesh.new()
        self.colour = self.bm.faces.layers.int.new("colour")
        self.shade = self.bm.faces.layers.int.new("shade")
        self.part = self.bm.faces.layers.int.new("part")
        self.rnd = rnd or random
        self.parts = 0
        # One shade for every part, or None for a shade a part.
        self.fixed: int | None = None

    def add(self, verts: list, faces: list, name: str, names: list | None = None,
            per_face: bool = False) -> None:
        vs = [self.bm.verts.new(v) for v in verts]
        self.parts += 1
        shade = self.rnd.randrange(M.SHADES) if self.fixed is None else self.fixed
        for i, f in enumerate(faces):
            face = self.bm.faces.new([vs[j] for j in f])
            face[self.colour] = M.NAMES.index(names[i] if names else name)
            face[self.shade] = self.rnd.randrange(M.SHADES) if per_face else shade
            face[self.part] = self.parts

    def box(self, centre: Vector, size: Vector, name: str, rot: Matrix = Matrix()) -> None:
        h = Vector(size) / 2
        corners = [Vector((sx * h.x, sy * h.y, sz * h.z))
                   for sz in (-1, 1) for sy in (-1, 1) for sx in (-1, 1)]
        verts = [Vector(centre) + rot @ c for c in corners]
        faces = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2),
                 (1, 3, 7, 5)]
        self.add(verts, faces, name)

    def ring(self, sides: int, profile: list, name: str, turn: float = 0.0,
             cap_top: bool = False, cap_bottom: bool = False, names: list | None = None,
             matrix: Matrix | None = None) -> None:
        verts = []
        for r, z in profile:
            for s in range(sides):
                a = turn + s * math.tau / sides
                v = Vector((r * math.cos(a), r * math.sin(a), z))
                verts.append(matrix @ v if matrix is not None else v)
        faces, fnames = [], []
        for k in range(len(profile) - 1):
            for s in range(sides):
                a, b = k * sides + s, k * sides + (s + 1) % sides
                faces.append((a, b, b + sides, a + sides))
                fnames.append(names[k] if names else name)
        if cap_bottom:
            faces.append(tuple(reversed(range(sides))))
            fnames.append(fnames[0])
        if cap_top:
            top = (len(profile) - 1) * sides
            faces.append(tuple(range(top, top + sides)))
            fnames.append(fnames[-1])
        self.add(verts, faces, name, fnames)

    def to_object(self, name: str) -> bpy.types.Object:
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts, dist=0.0001)
        bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        mesh = bpy.data.meshes.new(name)
        self.bm.to_mesh(mesh)
        self.bm.free()
        obj = bpy.data.objects.new(name, mesh)
        bpy.context.scene.collection.objects.link(obj)
        return obj


def join(objs: list, name: str) -> bpy.types.Object:
    """Objects made by builders joined into the first, renamed `name`. Each builder numbers its
    parts from 1, so the later objects' part numbers are moved on past the earlier ones', and a
    part stays a part of its own."""
    first = 0
    for o in objs:
        attr = o.data.attributes.get("part")
        if attr is None:
            continue
        nums = [p.value for p in attr.data]
        if first:
            for p, n in zip(attr.data, nums):
                p.value = n + first
        first += max(nums, default=0)
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    objs[0].name = name
    objs[0].data.name = name
    return objs[0]
