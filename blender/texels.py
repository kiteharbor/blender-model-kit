"""A texture painted for one model alone, texel by texel, instead of a picture of patches that
many parts share. Blender 5.2 with numpy; not run by itself. Nothing in this file names a game.

What it does with a model (one or more mesh objects, their faces cut into triangles):

1. cuts the surface into flat charts, one a face of a part, and packs them into one square
   picture at the same number of pixels a metre everywhere; a chart nothing can see from
   outside becomes a dot, and one that shows only in part is cut down to what shows;
2. finds for every texel where it is on the model: its point, its face's normal, how shut in it
   is (ambient occlusion baked by Cycles), how far it is from an outer edge of its part and how
   high it is over the ground;
3. paints it: the material's painter from the catalogue (materials.py and brushes.py: wood
   grain along the part, stone, slate, plaster, metal...), then the weathering of brushes.py
   (a tone a part, shade in joints, worn edges, rain streaks, damp at the foot, moss, the warm
   light of the model's own lamps);
4. where two faces lie in one plane with pictures of their own (a stone set in a wall), gives
   the face behind the colour of the face in front, so the depth test cannot make them flicker.

The triangles stay as they are; only the picture and the UVs change. The same model gives the
same picture on every run: the faces are put in one order before anything is drawn.

API (import texels as T, with the kit's blender/ folder on sys.path)

  T.from_builder(obj)         a Builder's object (builder.py) ready for paint(): its colours
                              and parts as the bake's attributes, glowing faces in material
                              slots of their own. Returns the catalogue IDs, the list paint()
                              takes as `ids`.
  T.load_glb(path, kinds, free_uv=False, smooth_=None, model=None)
                              a model of flat colours from a GLB made elsewhere: its colours
                              grouped by hue, each group a catalogue entry made here from its
                              kind (KINDS; guessed from the colour unless `kinds` names it by
                              its hex). Returns (objects, group names, {name: ID}, flat).
  T.paint(objs, ids, size, seed, reach=0.45, lamp=0.0, lamp_reach=0.6, whole=False,
          show_fights=False) -> (picture (size, size, 3) in 0..1, stats)
                              the bake. Faces carry the int attribute "bk_colour" (an index
                              into `ids`), and may carry "bk_part" (a part's number) and the
                              float "bk_shade"; slot 0 is painted, faces in later slots glow
                              and light what is near them by `lamp` within `lamp_reach`
                              metres. `reach` is how far the occlusion looks; `whole` keeps
                              every chart whole, for a model that is opened or cut where
                              it is shown.
  T.finish(objs, picture, name)
                              the picture as the material of slot 0 and the bake's attributes
                              dropped; returns the Blender image.
  T.export(objs, path, quality=88)
                              the objects as a GLB with the picture as a JPEG.

A model whose faces should keep their own UVs as a second set (a plant that bends by its v)
passes free_uv=True to load_glb.
"""
import colorsys
import math
import os
import random
import time
import zlib
from collections import defaultdict

import bmesh
import bpy
import numpy as np

import brushes as B
import materials as M

PAD = 2  # texels of gutter round a chart
FLAT_LIMIT = math.radians(12)  # faces of a flat-shaded part within this of each other: a chart
SMOOTH_LIMIT = math.radians(50)
SHARP = math.cos(math.radians(38))  # an edge worn light: its faces at least this far apart


# ---------------------------------------------------------------- the whole bake
def paint(objs: list, ids: list, size: int, seed: int, reach: float = 0.45, lamp: float = 0.0,
          lamp_reach: float = 0.6, whole: bool = False, show_fights: bool = False):
    """The picture for `objs`, their UVs laid on it. See the file's head."""
    t0 = time.time()
    for o in objs:
        triangulate(o)
        canonical(o)
    bpy.context.view_layer.update()
    s = Soup(objs)
    W = H = size
    charts, piece_of, chart_of, pieces = make_charts(s, ids, random.Random(seed))
    # A first pass finds what nothing can see (a slate under the next slate, a beam's end in
    # a wall): a chart is cut down to the box round what shows, or to a dot when nothing does.
    fit(charts, W, H)
    owner, A = rasterise(s, charts, W, H)
    lay_uvs(s, charts, chart_of, A, W, H)
    ground = float(s.P[:, :, 2].min())
    far = 2.0 * float(np.linalg.norm(s.P.reshape(-1, 3).max(axis=0)
                                     - s.P.reshape(-1, 3).min(axis=0)))
    occ = bake_occlusion(objs, W, H, None, far, 128)
    shut, cut = crop(s, charts, owner, occ, ground, whole=whole)
    scale = fit(charts, W, H)
    owner, A = rasterise(s, charts, W, H)
    lay_uvs(s, charts, chart_of, A, W, H)
    occ = bake_occlusion(objs, W, H, ground, reach, 96)
    # A dot has no face to bake on: half shade, so that a chart judged hidden by mistake is
    # dull and not black.
    dots = np.array([c.weight == 0.0 for c in charts])
    occ[(owner >= 0) & dots[chart_of[np.maximum(owner, 0)]]] = 0.5
    occ = soften(occ, owner, chart_of, 1)
    lamps = glow_faces(s, objs)
    img = paint_texels(s, charts, piece_of, chart_of, pieces, ids, W, H, occ, owner, A, seed,
                       lamps, dict(lamp=lamp, lamp_reach=lamp_reach))
    piece_area = np.array([float(s.area[p].sum()) for p in pieces])
    pairs = fight_pairs(s, piece_of, chart_of)
    fought = settle_fights(s, pairs, piece_area, piece_of, chart_of, img, owner, A,
                           np.array((1.0, 0.0, 1.0)) if show_fights else None)
    if fought:
        # The gutters were spread from the colours as they were before.
        img = spread_out(img, owner >= 0, 6)
    stats = dict(triangles=len(s.P), charts=len(charts), hidden=shut, cut=cut,
                 pixels_a_metre=scale, filled=float((owner >= 0).sum()) / (W * H),
                 fights=len(pairs), settled=fought, seconds=time.time() - t0)
    return img, stats


def finish(objs: list, img: np.ndarray, name: str) -> bpy.types.Image:
    """The picture as an image of the file and as the material "Palette" in slot 0 of every
    object (a material of that name already there is renamed); the bake's attributes go."""
    H, W = img.shape[:2]
    pic = bpy.data.images.new(name + "_baked", W, H, alpha=False)
    rgba = np.concatenate((img, np.ones((H, W, 1))), axis=2)
    pic.pixels.foreach_set(rgba[::-1].astype(np.float32).ravel())
    pic.filepath_raw = "//" + name + "_baked.png"
    pic.file_format = "PNG"
    pic.pack()
    for m in list(bpy.data.materials):
        if m.name == "Palette":
            m.name = "Palette_old"
    palette = M.material(pic, "Palette")
    for o in objs:
        o.material_slots[0].material = palette
        for attr in ("bk_colour", "bk_part", "bk_shade"):
            if attr in o.data.attributes:
                o.data.attributes.remove(o.data.attributes[attr])
    return pic


def export(objs: list, path: str, quality: int = 88) -> None:
    """The objects as one GLB, the picture in it as a JPEG."""
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.ops.export_scene.gltf(filepath=os.path.abspath(path), export_format="GLB",
                              use_selection=True, export_apply=True,
                              export_image_format="JPEG", export_jpeg_quality=quality)


def from_builder(obj: bpy.types.Object) -> list:
    """A Builder's object (faces with the int attributes "colour", an index into M.NAMES, and
    "part") ready for paint(): the colour as "bk_colour", the part as "bk_part", every face in
    slot 0 but the glowing ones, which go to a slot of their own a material (emission in the
    material's lightest colour). Returns the IDs: M.NAMES as it is now."""
    me = obj.data
    n = len(me.polygons)
    colour = np.zeros(n, np.int32)
    me.attributes["colour"].data.foreach_get("value", colour)
    part = np.zeros(n, np.int32)
    if "part" in me.attributes:
        me.attributes["part"].data.foreach_get("value", part)
    for name, vals in (("bk_colour", colour), ("bk_part", part)):
        if name in me.attributes:
            me.attributes.remove(me.attributes[name])
        me.attributes.new(name, "INT", "FACE")
        me.attributes[name].data.foreach_set("value", vals)
    for name in ("colour", "shade", "part"):
        if name in me.attributes:
            me.attributes.remove(me.attributes[name])
    ids = list(M.NAMES)
    me.materials.clear()
    me.materials.append(bpy.data.materials.new("bk_painted"))
    slot = np.zeros(n, np.int32)
    for ci in sorted({int(c) for c in colour}):
        mat = M.CATALOGUE[ids[ci]]
        if not mat.glow:
            continue
        glow = bpy.data.materials.get("Glow_" + mat.id)
        if glow is None:
            glow = bpy.data.materials.new("Glow_" + mat.id)
            glow.use_nodes = True
            bsdf = glow.node_tree.nodes["Principled BSDF"]
            rgb = [float(c) ** 2.2 for c in M.lit(mat.id)]
            bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
            bsdf.inputs["Emission Color"].default_value = (*rgb, 1.0)
            bsdf.inputs["Emission Strength"].default_value = 1.0
        me.materials.append(glow)
        slot[colour == ci] = len(me.materials) - 1
    me.polygons.foreach_set("material_index", slot)
    me.update()
    return ids


def canonical(obj: bpy.types.Object) -> None:
    """The faces in one order whatever order the script made them in: by material slot, then
    by their middle, then by their corners. A builder's steps can leave a few faces in an order
    of the moment (a bmesh operator over a set); the charts, the parts' tones and so the whole
    picture follow the faces' order, so without this two runs of one script differ."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.index_update()

    def key(f):
        c = f.calc_center_median()
        return (f.material_index, round(c.x, 5), round(c.y, 5), round(c.z, 5),
                tuple(sorted(v.index for v in f.verts)))

    bm.faces.index_update()
    rank = {f.index: k for k, f in enumerate(sorted(bm.faces, key=key))}
    bm.faces.sort(key=lambda f: rank[f.index])  # the key must be a number
    bm.faces.index_update()
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


# ---------------------------------------------------------------- a model from its GLB
# ---------------------------------------------------------------- a model from its GLB
# A colour's kind for load_glb(): the painter and its numbers (IDs they name must be in the
# catalogue).
KINDS = {
    "wood": dict(paint="wood", params={"contrast": 0.8, "splits": 0.5}),
    "wood_pale": dict(paint="wood", params={"contrast": 0.5, "splits": 0.3}),
    "stone": dict(paint="stone", params={"contrast": 0.14, "cells": 5}),
    "rock": dict(paint="rock", params={"bands": 7}),
    "metal": dict(paint="metal", params={"amount": 0.14, "scale": [24, 30]}),
    "rusty": dict(paint="metal", params={"patina": "rust", "amount": 0.55, "scale": [26, 30]}),
    "cloth": dict(paint="cloth", params={"weave": 140}),
    "leaf": dict(paint="leaf", params={}),
    "painted": dict(paint="painted", params={"thin": 0.2}),
    "plaster": dict(paint="plaster", params={}),
    "plain": dict(paint="flat", params={}),
    "dark": dict(paint="flat", params={"bake": {"ao": 0.0, "wear": 0.0, "grime": 0.0,
                                                 "damp": 0.0, "sky": 0.0, "tone": 0.0}}),
}


def guess_kind(rgb) -> str:
    """A kind for a colour nobody named: greys are stone, browns wood, greens leaves, strong
    colours paint."""
    h, sat, val = colorsys.rgb_to_hsv(*[min(1.0, max(0.0, c)) for c in rgb])
    if val < 0.1:
        return "dark"
    if sat < 0.14:
        return "plaster" if val > 0.82 else "metal" if val < 0.3 else "stone"
    if 0.19 <= h <= 0.47:
        return "plain"
    if 0.47 < h < 0.72 and sat < 0.38:
        return "stone"
    if (h < 0.125 or h > 0.96) and sat < 0.72 and val < 0.78:
        return "wood"
    if 0.06 <= h < 0.17 and sat < 0.45:
        return "wood_pale" if val < 0.9 else "plaster"
    return "painted"


def hex_of(rgb) -> str:
    return "%02x%02x%02x" % tuple(int(round(255 * min(1.0, max(0.0, c)))) for c in rgb)


# The second UV set of a model that bends by its UVs: its own UVs, as its maker wrote them.
FREE_UV = "bk_free"


def glb_model(path: str) -> str:
    """The model a GLB is: its file's name, without a "_flat" at its end (the flat file kept
    beside a model once it is baked, <model>_flat.glb, still names the model)."""
    name = os.path.splitext(os.path.basename(path))[0]
    return name[:-len("_flat")] if name.endswith("_flat") else name


def load_glb(path: str, kinds: dict, free_uv: bool = False, smooth_: bool | None = None,
             model: str | None = None):
    """The GLB's meshes ready for the bake: every face that is drawn from a picture or a plain
    colour gets its colour group ("bk_colour") and its own shade against the group's
    ("bk_shade"), the vertices are welded so faces know their neighbours, and the painted
    faces go to material slot 0. Returns the objects, the groups' names, and for each name its
    material ID, made here from the colour and its kind.

    `free_uv` is for a model that bends in the wind by its UV's v (0 on a stone or a post, up
    to 1 where a weed or a lantern hangs free, read by a sway shader): the bake takes the first
    UV set for its picture, so the model's own UVs are kept as a second set ("bk_free").

    `smooth_` overrides whether the model counts as smooth (charts across facets up to 50
    degrees, shading smoothed below 40). A model mostly of flat faces counts as flat, so a
    rounded hull of flat facets would become a chart a facet, each with its own grain and tone,
    a dark grid: give it smooth_=True.

    `model` names the catalogue entries made here ("<model>/<hex>"); the file's name (without
    "_flat") by default."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(path))
    objs = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if any(o.type == "ARMATURE" for o in bpy.context.scene.objects):
        raise SystemExit("a model with a skeleton is not painted this way")
    pictures = {}

    def source(mat):
        """(picture pixels or None, plain colour) of a material that is painted; None for one
        that glows or is seen through, which stays as it is."""
        if mat is None or not mat.use_nodes or "Principled BSDF" not in mat.node_tree.nodes:
            return None
        bsdf = mat.node_tree.nodes["Principled BSDF"]
        if bsdf.inputs["Emission Strength"].default_value > 0 and (
                bsdf.inputs["Emission Color"].is_linked
                or max(bsdf.inputs["Emission Color"].default_value[:3]) > 0):
            return None
        if bsdf.inputs["Alpha"].is_linked or bsdf.inputs["Alpha"].default_value < 0.999:
            return None
        base = bsdf.inputs["Base Color"]
        if base.is_linked and base.links[0].from_node.type == "TEX_IMAGE":
            img = base.links[0].from_node.image
            if img.name not in pictures:
                px = np.zeros(img.size[0] * img.size[1] * 4, np.float32)
                img.pixels.foreach_get(px)
                pictures[img.name] = px.reshape(img.size[1], img.size[0], 4)[:, :, :3]
            return pictures[img.name], None
        return None, np.array([c ** (1 / 2.2) for c in base.default_value[:3]])

    faces = []  # (object, face colours (n, 3), painted (n,), areas (n,), painted slots)
    smooth = 0.0
    for o in objs:
        triangulate(o)
        me = o.data
        n = len(me.polygons)
        mi = np.zeros(n, np.int32)
        me.polygons.foreach_get("material_index", mi)
        area = np.zeros(n)
        me.polygons.foreach_get("area", area)
        sm = np.zeros(n, bool)
        me.polygons.foreach_get("use_smooth", sm)
        smooth += float((area * sm).sum()) - float((area * ~sm).sum())
        col = np.zeros((n, 3))
        painted = np.zeros(n, bool)
        slots = set()
        uv = np.zeros((n, 2))
        if me.uv_layers.active is not None:
            luv = np.zeros(len(me.loops) * 2)
            me.uv_layers.active.data.foreach_get("uv", luv)
            uv = luv.reshape(-1, 3, 2).mean(axis=1)
            if free_uv:
                # A copy of the model's own UVs, after the set the picture will take.
                first = me.uv_layers.active.name
                me.uv_layers.new(name=FREE_UV, do_init=True)
                me.uv_layers.active = me.uv_layers[first]
                me.uv_layers[first].active_render = True
        for k, slot in enumerate(o.material_slots):
            src = source(slot.material)
            sel = mi == k
            if src is None or not sel.any():
                continue
            painted |= sel
            slots.add(k)
            pic, plain = src
            if pic is None:
                col[sel] = plain
            else:
                h, w = pic.shape[:2]
                x = np.floor(uv[sel, 0] % 1.0 * w).astype(int).clip(0, w - 1)
                y = np.floor(uv[sel, 1] % 1.0 * h).astype(int).clip(0, h - 1)
                col[sel] = pic[y, x]
        faces.append((o, col, painted, area, slots))
    # Groups: colours of one hue, whatever their shade; the darkest by their shade alone.
    every = np.concatenate([f[1][f[2]] for f in faces])
    areas = np.concatenate([f[3][f[2]] for f in faces])
    if not len(every):
        raise SystemExit("nothing in " + path + " is painted from a picture or a plain colour")
    uniq, inv = np.unique(np.round(every * 255).astype(int), axis=0, return_inverse=True)
    inv = inv.ravel()
    if len(uniq) > 600:
        raise SystemExit("%d colours: a model with a painted picture, not a strip of flat "
                         "colours" % len(uniq))
    weight = np.bincount(inv, weights=areas, minlength=len(uniq))
    groups = []  # [sum of rgb * area, area, hue (rgb / its largest), value]
    group_of = np.zeros(len(uniq), np.int32)
    for u in np.argsort(-weight):
        c = uniq[u] / 255.0
        val = float(c.max())
        hue = c / max(val, 1e-6)
        for g, (_, _, ghue, gval) in enumerate(groups):
            if val < 0.16 and gval < 0.16:
                break
            if (val >= 0.16 and gval >= 0.16 and np.abs(hue - ghue).max() < 0.13
                    and 0.55 < val / gval < 1.8):
                break
        else:
            g = len(groups)
            groups.append([np.zeros(3), 0.0, hue, val])
        groups[g][0] += c * weight[u]
        groups[g][1] += weight[u]
        group_of[u] = g
    if len(groups) > 40:
        raise SystemExit("%d colour groups: not a model of flat colours" % len(groups))
    rgbs = [g[0] / max(g[1], 1e-12) for g in groups]
    flat = smooth <= 0 if smooth_ is None else not smooth_
    names, ids = [], {}
    model = model or glb_model(path)
    for g, rgb in enumerate(rgbs):
        name = hex_of(rgb)
        kind = kinds.get(name) or guess_kind(rgb)
        if kind not in KINDS:
            raise SystemExit("no kind " + kind + "; one of " + ", ".join(sorted(KINDS)))
        id_ = model + "/" + name
        d = dict(rgb=[float(c) for c in rgb], spread=0.07, smooth=not flat,
                 paint=KINDS[kind]["paint"], params=dict(KINDS[kind]["params"]))
        # A model from a GLB is mostly small and low: the damp at a building's foot would
        # cover all of it.
        bake = dict(d["params"].get("bake", {}))
        bake.setdefault("damp", 0.3 * B.LOOKS.get(d["paint"], B.LOOKS["flat"])["damp"])
        d["params"]["bake"] = bake
        M.CATALOGUE[id_] = M.Mat(id_, d)
        names.append(name)
        ids[name] = id_
        print("NAME %-8s %-10s area %.3f" % (name, kind, groups[g][1]))
    # Onto the meshes.
    at = 0
    for o, col, painted, _area, slots in faces:
        me = o.data
        n = len(me.polygons)
        k = int(painted.sum())
        gi = np.zeros(n, np.int32)
        shade = np.ones(n)
        mine = group_of[inv[at:at + k]]
        at += k
        gi[painted] = mine
        base = np.array(rgbs)[mine]
        shade[painted] = (col[painted].max(axis=1) + 0.02) / (base.max(axis=1) + 0.02)
        for name, kind_, vals in (("bk_colour", "INT", gi), ("bk_shade", "FLOAT", shade)):
            me.attributes.new(name, kind_, "FACE")
            me.attributes[name].data.foreach_set("value", vals)
        # Slot 0 for what is painted, the rest after it.
        old = [sl.material for sl in o.material_slots]
        mi = np.zeros(n, np.int32)
        me.polygons.foreach_get("material_index", mi)
        kept = [i for i, m in enumerate(old) if i not in slots and m is not None]
        new_index = np.zeros(n, np.int32)
        for j, i in enumerate(kept):
            new_index[mi == i] = j + 1
        me.materials.clear()
        me.materials.append(bpy.data.materials.new("bk_painted"))
        for i in kept:
            me.materials.append(old[i])
        me.polygons.foreach_set("material_index", new_index)
        # Welded, so a face knows the faces across its edges; flat stays flat.
        bm = bmesh.new()
        bm.from_mesh(me)
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
        if not flat:
            for e in bm.edges:
                if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > math.radians(40):
                    e.smooth = False
        bm.to_mesh(me)
        bm.free()
        me.update()
    return objs, names, ids, flat


# ---------------------------------------------------------------- the model as arrays
class Soup:
    """Every triangle of the objects: corners in the world, normals, colour, part, object."""

    def __init__(self, objs: list) -> None:
        P, vid, col, part, mat, obj_of, shade, base = [], [], [], [], [], [], [], 0
        self.objs = objs
        self.first = []
        for k, o in enumerate(objs):
            me = o.data
            nv, nt = len(me.vertices), len(me.polygons)
            co = np.zeros(nv * 3, np.float64)
            me.vertices.foreach_get("co", co)
            mw = np.array(o.matrix_world)
            co = co.reshape(-1, 3) @ mw[:3, :3].T + mw[:3, 3]
            vi = np.zeros(nt * 3, np.int32)
            me.polygons.foreach_get("vertices", vi)
            vi = vi.reshape(-1, 3)
            for name, into in (("bk_colour", col), ("bk_part", part)):
                a = np.zeros(nt, np.int32)
                if name in me.attributes:
                    me.attributes[name].data.foreach_get("value", a)
                into.append(a)
            sh = np.ones(nt, np.float32)
            if "bk_shade" in me.attributes:
                me.attributes["bk_shade"].data.foreach_get("value", sh)
            shade.append(sh)
            mi = np.zeros(nt, np.int32)
            me.polygons.foreach_get("material_index", mi)
            mat.append(mi)
            P.append(co[vi])
            vid.append(vi + base)
            obj_of.append(np.full(nt, k, np.int32))
            self.first.append(sum(len(x) for x in P) - nt)
            base += nv
        self.P = np.concatenate(P)
        self.vid = np.concatenate(vid)
        self.colour = np.concatenate(col)
        self.part = np.concatenate(part)
        self.shade = np.concatenate(shade).astype(np.float64)
        self.mat = np.concatenate(mat)
        self.obj = np.concatenate(obj_of)
        e1, e2 = self.P[:, 1] - self.P[:, 0], self.P[:, 2] - self.P[:, 0]
        n = np.cross(e1, e2)
        self.area = np.linalg.norm(n, axis=1) / 2
        self.N = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-12)
        self.mid = self.P.mean(axis=1)
        # Triangles across each edge.
        self.edges = defaultdict(list)
        for t in range(len(self.P)):
            v = self.vid[t]
            for a, b in ((v[0], v[1]), (v[1], v[2]), (v[2], v[0])):
                self.edges[(a, b) if a < b else (b, a)].append(t)

    def across(self, t: int) -> list:
        v = self.vid[t]
        out = []
        for a, b in ((v[0], v[1]), (v[1], v[2]), (v[2], v[0])):
            out.append([s for s in self.edges[(a, b) if a < b else (b, a)] if s != t])
        return out


def part_axes(s: Soup, piece: np.ndarray) -> np.ndarray:
    """A part's own axes, longest first (rows), from the spread of its corners. Where two are
    alike the odd one leads (a round tower's staves run up it); a lump's lead is up."""
    pts = np.unique(s.P[piece].reshape(-1, 3).round(5), axis=0)
    c = pts - pts.mean(axis=0)
    w, v = np.linalg.eigh(c.T @ c / max(1, len(pts)))
    order = np.argsort(w)[::-1]
    w, axes = np.sqrt(np.maximum(w[order], 0.0)), v[:, order].T.copy()
    if w[0] < 1e-9:
        return np.eye(3)
    if w[1] > 0.82 * w[0]:
        if w[2] < 0.82 * w[1]:
            # A disc, a ring or a square board: its two long axes are a toss-up, so take the
            # world's most upright or most level one in their plane.
            n = axes[2]
            up = np.array((0.0, 0.0, 1.0))
            lead = up - n * up.dot(n)
            if np.linalg.norm(lead) < 0.3:
                lead = np.array((1.0, 0.0, 0.0)) - n * n[0]
            lead /= np.linalg.norm(lead)
            axes = np.array((lead, np.cross(n, lead), n))
        else:
            axes = np.array(((0.0, 0.0, 1.0), (1.0, 0.0, 0.0), (0.0, 1.0, 0.0)))
    for a in axes:
        if a[np.argmax(np.abs(a))] < 0:
            a *= -1
    return axes


class Chart:
    __slots__ = ("tris", "n", "e1", "e2", "lo", "size", "gu", "gv", "piece", "weight", "x", "y",
                 "turned", "scale", "w", "h", "id", "group")


def make_charts(s: Soup, ids: list, rnd: random.Random):
    """Charts of the triangles painted from the picture (material slot 0), and for every
    triangle its piece (a part of the model) and chart."""
    T = len(s.P)
    piece_of = np.full(T, -1, np.int32)
    chart_of = np.full(T, -1, np.int32)
    pieces = []
    # Pieces: a builder's part, or, where there is no part number, joined faces of a colour.
    by_part = defaultdict(list)
    for t in range(T):
        if s.part[t] > 0:
            by_part[(int(s.obj[t]), int(s.part[t]))].append(t)
    # In the order of each part's first triangle: the faces' order is fixed (canonical()),
    # the parts' numbers may not be.
    for key in sorted(by_part, key=lambda k: (k[0], by_part[k][0])):
        piece_of[by_part[key]] = len(pieces)
        pieces.append(np.array(by_part[key]))
    for t0 in range(T):
        if piece_of[t0] >= 0:
            continue
        todo, got = [t0], [t0]
        piece_of[t0] = len(pieces)
        while todo:
            t = todo.pop()
            for nb in s.across(t):
                for u in nb:
                    if piece_of[u] < 0 and s.part[u] == 0 and s.colour[u] == s.colour[t0]:
                        piece_of[u] = len(pieces)
                        todo.append(u)
                        got.append(u)
        pieces.append(np.array(got))
    axes = [part_axes(s, p) for p in pieces]
    charts = []
    for t0 in range(T):
        if chart_of[t0] >= 0 or s.mat[t0] != 0 or s.area[t0] <= 0:
            continue
        mat = M.CATALOGUE[ids[s.colour[t0]]]
        limit = math.cos(SMOOTH_LIMIT if mat.smooth else FLAT_LIMIT)
        n0 = s.N[t0]
        todo, got = [t0], [t0]
        chart_of[t0] = len(charts)
        while todo:
            t = todo.pop()
            for nb in s.across(t):
                for u in nb:
                    if (chart_of[u] < 0 and s.mat[u] == 0 and piece_of[u] == piece_of[t0]
                            and s.colour[u] == s.colour[t0] and s.N[u].dot(n0) > limit
                            and s.area[u] > 0):
                        chart_of[u] = len(charts)
                        todo.append(u)
                        got.append(u)
        c = Chart()
        c.id = len(charts)
        c.tris = np.array(got)
        c.piece = int(piece_of[t0])
        c.group = int(s.colour[t0])
        n = (s.N[c.tris] * s.area[c.tris, None]).sum(axis=0)
        c.n = n / np.linalg.norm(n)
        frame_chart(c, s, axes[c.piece], mat)
        charts.append(c)
    return charts, piece_of, chart_of, pieces


def frame_chart(c: Chart, s: Soup, axes: np.ndarray, mat) -> None:
    """The chart's two axes in its plane, turned to the tightest box round it, and the grain's
    two (gu along the part's lead axis where the face holds it)."""
    n = c.n
    t1 = np.cross(n, (0.0, 0.0, 1.0) if abs(n[2]) < 0.9 else (1.0, 0.0, 0.0))
    t1 /= np.linalg.norm(t1)
    t2 = np.cross(n, t1)
    pts = s.P[c.tris].reshape(-1, 3)
    xy = np.stack((pts @ t1, pts @ t2), axis=1)
    tri = xy.reshape(-1, 3, 2)
    d = np.concatenate((tri[:, 1] - tri[:, 0], tri[:, 2] - tri[:, 1], tri[:, 0] - tri[:, 2]))
    length = np.linalg.norm(d, axis=1)
    order = np.argsort(length)[::-1][:16]
    best = None
    for k in order:
        if length[k] < 1e-9:
            continue
        a = d[k] / length[k]
        b = np.array((-a[1], a[0]))
        pa, pb = xy @ a, xy @ b
        area = (pa.max() - pa.min()) * (pb.max() - pb.min())
        if best is None or area < best[0] - 1e-12:
            best = (area, a, b)
    _, a, b = best
    c.e1 = t1 * a[0] + t2 * a[1]
    c.e2 = t1 * b[0] + t2 * b[1]
    p1, p2 = pts @ c.e1, pts @ c.e2
    c.lo = np.array((p1.min(), p2.min()))
    c.size = np.array((p1.max() - p1.min(), p2.max() - p2.min()))
    # The grain: along the part's lead axis, or on its sawn end the other two.
    lead = axes[0] if abs(n.dot(axes[0])) < 0.75 else axes[1]
    c.gu, c.gv = (c.e1, c.e2) if abs(c.e1.dot(lead)) >= abs(c.e2.dot(lead)) else (c.e2, c.e1)
    c.weight = 1.0


# ---------------------------------------------------------------- packing
def pack(charts: list, W: int, H: int, scale: float):
    """Shelves from the top, the tall charts first, those as tall as each other by material
    (so a chart's neighbours are mostly of its own kind). A shelf whose next chart is half its
    height or less gives the rest of its width to shelves of its own, so one tall chart does
    not leave a band empty. Returns True when all fit; sets each chart's place, size in texels
    and whether it lies turned."""
    rects = []
    for c in charts:
        k = scale * c.weight
        w = max(1, math.ceil(c.size[0] * k)) + 2 * PAD
        h = max(1, math.ceil(c.size[1] * k)) + 2 * PAD
        turned = h > w
        if turned:
            w, h = h, w
        if w > W:
            return False
        rects.append((-h, c.group, -w, c.id, c, turned, k))
    rects.sort(key=lambda r: r[:4])
    # An area: its left, top, width, height, shelves ([top, height, used width]), used height.
    areas = [[0, 0, W, H, [], 0]]

    def place(w: int, h: int):
        for a in areas:
            for sh in a[4]:
                if sh[1] < h or sh[2] + w > a[2]:
                    continue
                if 2 * h <= sh[1]:
                    sub = [a[0] + sh[2], a[1] + sh[0], a[2] - sh[2], sh[1], [[0, h, w]], h]
                    sh[2] = a[2]
                    areas.append(sub)
                    return sub[0], sub[1]
                x = a[0] + sh[2]
                sh[2] += w
                return x, a[1] + sh[0]
        for a in reversed(areas):
            if a[5] + h <= a[3] and w <= a[2]:
                a[4].append([a[5], h, w])
                a[5] += h
                return a[0], a[1] + a[5] - h
        return None

    for h, _group, w, _id, c, turned, k in rects:
        at = place(-w, -h)
        if at is None:
            return False
        c.x, c.y = at
        c.turned, c.scale, c.w, c.h = turned, k, -w, -h
    return True


def fit(charts: list, W: int, H: int) -> float:
    area = sum(c.size[0] * c.size[1] * c.weight ** 2 for c in charts)
    hi = math.sqrt(W * H / max(area, 1e-9))
    lo = hi * 0.2
    for _ in range(18):
        mid = (lo + hi) / 2
        if pack(charts, W, H, mid):
            lo = mid
        else:
            hi = mid
    if not pack(charts, W, H, lo):
        raise ValueError("the charts do not fit the picture")
    return lo


def atlas_xy(c: Chart, pts: np.ndarray) -> np.ndarray:
    """Points of the model (n, 3) on the chart, in the picture's pixels from its top left."""
    a = (pts @ c.e1 - c.lo[0]) * c.scale + PAD
    b = (pts @ c.e2 - c.lo[1]) * c.scale + PAD
    if c.turned:
        a, b = b, a
    return np.stack((c.x + a, c.y + b), axis=1)


# ---------------------------------------------------------------- texels
def rasterise(s: Soup, charts: list, W: int, H: int):
    """For every texel the triangle that owns it (-1 none), and each triangle's corners in
    the picture. A triangle reaches three quarters of a texel past its edges, so its charts'
    rims are painted too."""
    owner = np.full((H, W), -1, np.int32)
    best = np.full((H, W), -1e9, np.float32)
    A = np.zeros((len(s.P), 3, 2))
    for c in charts:
        xy = atlas_xy(c, s.P[c.tris].reshape(-1, 3)).reshape(-1, 3, 2)
        A[c.tris] = xy
        x0, y0, x1, y1 = c.x, c.y, c.x + c.w, c.y + c.h
        for k, t in enumerate(c.tris):
            p = xy[k]
            bx0 = max(x0, int(math.floor(p[:, 0].min() - 1)))
            bx1 = min(x1, int(math.ceil(p[:, 0].max() + 1)))
            by0 = max(y0, int(math.floor(p[:, 1].min() - 1)))
            by1 = min(y1, int(math.ceil(p[:, 1].max() + 1)))
            if bx1 <= bx0 or by1 <= by0:
                continue
            gx, gy = np.meshgrid(np.arange(bx0, bx1) + 0.5, np.arange(by0, by1) + 0.5)
            d = ((p[1, 1] - p[2, 1]) * (p[0, 0] - p[2, 0])
                 + (p[2, 0] - p[1, 0]) * (p[0, 1] - p[2, 1]))
            if abs(d) < 1e-12:
                # A sliver thinner than a texel: its nearest texel.
                cx = min(max(int(p[:, 0].mean()), x0), x1 - 1)
                cy = min(max(int(p[:, 1].mean()), y0), y1 - 1)
                if best[cy, cx] < -1e8:
                    owner[cy, cx], best[cy, cx] = t, -1e8
                continue
            b0 = ((p[1, 1] - p[2, 1]) * (gx - p[2, 0]) + (p[2, 0] - p[1, 0]) * (gy - p[2, 1])) / d
            b1 = ((p[2, 1] - p[0, 1]) * (gx - p[2, 0]) + (p[0, 0] - p[2, 0]) * (gy - p[2, 1])) / d
            b2 = 1.0 - b0 - b1
            # Each barycentric as a distance in texels from its edge.
            hgt = abs(d) / np.maximum(
                np.linalg.norm(p[[2, 0, 1]] - p[[1, 2, 0]], axis=1), 1e-9)
            inside = np.minimum(np.minimum(b0 * hgt[0], b1 * hgt[1]), b2 * hgt[2])
            sub_o = owner[by0:by1, bx0:bx1]
            sub_b = best[by0:by1, bx0:bx1]
            take = (inside > -0.75) & (inside > sub_b)
            sub_o[take] = t
            sub_b[take] = inside[take]
    return owner, A


def texel_points(s: Soup, owner: np.ndarray, A: np.ndarray, within: bool = False):
    """Every owned texel's row, column, triangle and point on the model. A texel on a
    triangle's rim has its centre past the edge: its point is then a little off the face, or
    with `within` the point of the face itself nearest to it."""
    ys, xs = np.nonzero(owner >= 0)
    t = owner[ys, xs]
    p = A[t]
    gx, gy = xs + 0.5, ys + 0.5
    d = ((p[:, 1, 1] - p[:, 2, 1]) * (p[:, 0, 0] - p[:, 2, 0])
         + (p[:, 2, 0] - p[:, 1, 0]) * (p[:, 0, 1] - p[:, 2, 1]))
    d = np.where(np.abs(d) < 1e-12, 1.0, d)
    b0 = ((p[:, 1, 1] - p[:, 2, 1]) * (gx - p[:, 2, 0])
          + (p[:, 2, 0] - p[:, 1, 0]) * (gy - p[:, 2, 1])) / d
    b1 = ((p[:, 2, 1] - p[:, 0, 1]) * (gx - p[:, 2, 0])
          + (p[:, 0, 0] - p[:, 2, 0]) * (gy - p[:, 2, 1])) / d
    b = np.stack((b0, b1, 1.0 - b0 - b1), axis=1)
    if within:
        b = np.clip(b, 0.0, 1.0)
        b /= np.maximum(b.sum(axis=1, keepdims=True), 1e-9)
    else:
        b = np.clip(b, -0.5, 1.5)
    pos = (s.P[t] * b[:, :, None]).sum(axis=1)
    return ys, xs, t, pos


# ---------------------------------------------------------------- faces that fight
FIGHT_GAP = 0.008  # metres: two faces closer than this, facing alike, fight in the depth test
FIGHT_TIE = 0.0005  # closer than this, neither is in front


def fight_pairs(s: Soup, piece_of: np.ndarray, chart_of: np.ndarray) -> list:
    """Painted triangles of different charts that face the same way within about 8 degrees
    and whose boxes touch within FIGHT_GAP: where they overlap, the depth test picks one or
    the other from frame to frame. Their colours flicker unseen while both are one flat
    colour; with a picture each, it shows (steps, stones set in a wall, a bracket on a post,
    bands on a tube). Two charts of one piece count too: a piece can be
    boxes run through each other (the links of a chain, each four bars)."""
    on = np.nonzero((s.mat == 0) & (chart_of >= 0) & (s.area > 1e-8))[0]
    lo = s.P[on].min(axis=1) - FIGHT_GAP
    hi = s.P[on].max(axis=1) + FIGHT_GAP
    n = s.N[on]
    ch = chart_of[on]
    pairs = []
    for k in range(len(on)):
        rest = slice(k + 1, None)
        near = ((n[rest] @ n[k]) > 0.99) & (ch[rest] != ch[k])
        near &= (lo[rest] <= hi[k]).all(axis=1) & (hi[rest] >= lo[k]).all(axis=1)
        for j in np.nonzero(near)[0]:
            pairs.append((int(on[k]), int(on[k + 1 + j])))
    return pairs


def settle_fights(s: Soup, pairs: list, piece_area: np.ndarray, piece_of: np.ndarray,
                  chart_of: np.ndarray, img: np.ndarray, owner: np.ndarray,
                  A: np.ndarray, show: np.ndarray | None = None) -> int:
    """Where two fighting faces overlap, the texels of the one behind take the colour the one
    in front shows at the same point, so whichever the depth test draws, the same colour
    shows. Of two level within FIGHT_TIE the smaller piece (a stone in a wall, a step on a
    floor) is the one in front, and of two as large, or two charts of one piece, the earlier
    one. A texel on a face's rim answers for the nearest point of the face: a bar or a band a
    texel or two wide is all rim. Two pieces that only meet edge to edge still share a thin
    band there; two charts of one piece (a wall's band of another colour) must truly overlap.
    `show`, a colour, paints the texels that changed in it instead, to see where they are.
    Returns how many texels changed."""
    if not pairs:
        return 0
    ys, xs, t, pos = texel_points(s, owner, A, within=True)
    by_tri = defaultdict(list)
    for i, tri in enumerate(t):
        by_tri[int(tri)].append(i)
    src = img.copy()
    H, W = img.shape[:2]
    changed = 0
    for a, b in pairs:
        for me, other in ((a, b), (b, a)):
            idx = by_tri.get(me)
            if not idx:
                continue
            idx = np.array(idx)
            p = pos[idx]
            nrm = s.N[other]
            q0, q1, q2 = s.P[other]
            gap = (p - q0) @ nrm
            close = np.abs(gap) < FIGHT_GAP
            if not close.any():
                continue
            pm, po = int(piece_of[me]), int(piece_of[other])
            smaller = ((piece_area[po], po, int(chart_of[other]))
                       < (piece_area[pm], pm, int(chart_of[me])))
            rim = -1e-6 if pm == po else -0.02
            behind = (gap < -FIGHT_TIE) | ((np.abs(gap) <= FIGHT_TIE) & smaller)
            take = close & behind
            if not take.any():
                continue
            # Where the point falls on the other face, along that face's normal.
            f = p[take] - gap[take, None] * nrm
            e0, e1, e2 = q1 - q0, q2 - q0, f - q0
            d00, d01, d11 = e0 @ e0, e0 @ e1, e1 @ e1
            d20, d21 = e2 @ e0, e2 @ e1
            den = d00 * d11 - d01 * d01
            if abs(den) < 1e-18:
                continue
            v = (d11 * d20 - d01 * d21) / den
            w = (d00 * d21 - d01 * d20) / den
            u = 1.0 - v - w
            inside = (u >= rim) & (v >= rim) & (w >= rim)
            if not inside.any():
                continue
            at = (A[other][None, :, :] * np.stack((u, v, w), axis=1)[:, :, None]).sum(axis=1)
            gx = np.clip(at[:, 0].astype(int), 0, W - 1)
            gy = np.clip(at[:, 1].astype(int), 0, H - 1)
            sel = idx[take][inside]
            img[ys[sel], xs[sel]] = show if show is not None else src[gy[inside], gx[inside]]
            changed += int(inside.sum())
    return changed



def edge_distance(s: Soup, charts: list, chart_of: np.ndarray, piece_of: np.ndarray,
                  ys, xs, t) -> np.ndarray:
    """Metres from each texel to the nearest outer edge of its part on its chart's rim: an
    edge where the next face turns away (a box's corner), not one where it turns in."""
    out = np.full(len(t), np.inf)
    cid = chart_of[t]
    order = np.argsort(cid, kind="stable")
    bounds = np.searchsorted(cid[order], np.arange(len(charts) + 1))
    for c in charts:
        sel = order[bounds[c.id]:bounds[c.id + 1]]
        if len(sel) == 0:
            continue
        segs = []
        for tt in c.tris:
            v = s.P[tt]
            for k, nb in enumerate(s.across(tt)):
                if any(chart_of[u] == c.id for u in nb):
                    continue
                a, b = v[k], v[(k + 1) % 3]
                mine = [u for u in nb if piece_of[u] == c.piece] or nb
                if mine:
                    # Outer when the next face's middle lies behind this face's plane, and
                    # sharp: a lump's facets (a sack, a thatch) are not worn edges.
                    side = min((s.mid[u] - (a + b) / 2).dot(c.n) for u in mine)
                    if side > -1e-5 or max(s.N[u].dot(c.n) for u in mine) > SHARP:
                        continue
                segs.append((a, b))
        if not segs:
            continue
        seg = atlas_xy(c, np.array(segs).reshape(-1, 3)).reshape(-1, 2, 2)
        px = np.stack((xs[sel] + 0.5, ys[sel] + 0.5), axis=1)
        best = np.full(len(sel), np.inf)
        for a, b in seg:
            ab = b - a
            L2 = max(ab.dot(ab), 1e-12)
            k = np.clip(((px - a) @ ab) / L2, 0.0, 1.0)
            dd = px - (a + k[:, None] * ab)
            best = np.minimum(best, np.sqrt((dd * dd).sum(axis=1)))
        out[sel] = best / max(c.scale, 1e-9)
    return out


def bake_occlusion(objs: list, W: int, H: int, ground: float | None, reach: float,
                   samples: int) -> np.ndarray:
    """How shut in every texel is, 0 open to 1, baked by Cycles over the UVs just laid: rays
    stopped within `reach` metres by the model or by the ground (None: no ground)."""
    scene = bpy.context.scene
    img = bpy.data.images.new("bk_occlusion", W, H, alpha=False)
    img.colorspace_settings.name = "Non-Color"
    target = bpy.data.materials.new("bk_target")
    target.use_nodes = True
    tex = target.node_tree.nodes.new("ShaderNodeTexImage")
    tex.image = img
    target.node_tree.nodes.active = tex
    was = []
    for o in objs:
        was.append([sl.material for sl in o.material_slots])
        for sl in o.material_slots:
            sl.material = target
    floor = plane = None
    if ground is not None:
        plane = bpy.data.meshes.new("bk_ground")
        r = 60.0
        plane.from_pydata([(-r, -r, ground), (r, -r, ground), (r, r, ground), (-r, r, ground)],
                          [], [(0, 1, 2, 3)])
        floor = bpy.data.objects.new("bk_ground", plane)
        scene.collection.objects.link(floor)
    world = scene.world or bpy.data.worlds.new("bk_world")
    scene.world = world
    world.light_settings.distance = reach
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = False
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    # The bake fills only texels whose middle is on a face; a margin carries it over the rim
    # texels that rasterise() gives a chart (less than the gutter, so charts do not meet).
    bpy.ops.object.bake(type="AO", margin=PAD, margin_type="EXTEND", use_clear=True)
    px = np.zeros(W * H * 4, np.float32)
    img.pixels.foreach_get(px)
    for o, mats in zip(objs, was):
        for sl, m in zip(o.material_slots, mats):
            sl.material = m
    if floor is not None:
        bpy.data.objects.remove(floor)
        bpy.data.meshes.remove(plane)
    bpy.data.materials.remove(target)
    bpy.data.images.remove(img)
    return 1.0 - px.reshape(H, W, 4)[::-1, :, 0].astype(np.float64)


def soften(a: np.ndarray, owner: np.ndarray, chart_of: np.ndarray, rounds: int = 1) -> np.ndarray:
    """A value a texel averaged with its neighbours of the same chart, to calm the bake's
    noise without bleeding one chart into the next."""
    cid = np.where(owner >= 0, chart_of[np.maximum(owner, 0)], -1)
    for _ in range(rounds):
        total, count = a.copy(), np.ones_like(a)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            same = np.roll(cid, (dy, dx), axis=(0, 1)) == cid
            total += np.where(same, np.roll(a, (dy, dx), axis=(0, 1)), 0.0)
            count += same
        a = total / count
    return a


def spread_out(img: np.ndarray, filled: np.ndarray, rounds: int) -> np.ndarray:
    """Painted texels spread into the gutters round them, so a smaller copy of the picture
    (a mip) mixes a chart's rim with its own colour, not with nothing."""
    img, filled = img.copy(), filled.copy()
    for _ in range(rounds):
        total = np.zeros_like(img)
        count = np.zeros(filled.shape)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0), (1, 1), (1, -1), (-1, 1), (-1, -1)):
            f = np.roll(filled, (dy, dx), axis=(0, 1))
            total += np.where(f[..., None], np.roll(img, (dy, dx), axis=(0, 1)), 0.0)
            count += f
        new = ~filled & (count > 0)
        img[new] = total[new] / count[new][:, None]
        filled |= new
    if filled.any():
        img[~filled] = img[filled].mean(axis=0)
    return img


# ---------------------------------------------------------------- painting
def paint_texels(s: Soup, charts, piece_of, chart_of, pieces, ids, W, H, occ_map,
                 owner, A, seed: int, lamps: list, opts: dict) -> np.ndarray:
    ys, xs, t, pos = texel_points(s, owner, A)
    rnd = random.Random(seed)
    n_piece = len(pieces)
    tone = np.array([rnd.uniform(-1, 1) for _ in range(n_piece)])
    tone2 = np.array([rnd.uniform(-1, 1) for _ in range(n_piece)])
    shift = np.array([(rnd.uniform(0, 3.0), rnd.uniform(0, 3.0)) for _ in range(n_piece)])
    gu = np.array([c.gu for c in charts])[chart_of[t]]
    gv = np.array([c.gv for c in charts])[chart_of[t]]
    pc = piece_of[t]
    u = (pos * gu).sum(axis=1) + shift[pc, 0]
    v = (pos * gv).sum(axis=1) + shift[pc, 1]
    edge = edge_distance(s, charts, chart_of, piece_of, ys, xs, t)
    ground = s.P[:, :, 2].min()
    data = dict(pos=pos, nrm=s.N[t], occ=np.clip(occ_map[ys, xs], 0.0, 1.0), edge=edge,
                tone=tone[pc], tone2=tone2[pc], low=pos[:, 2] - ground)
    col = np.zeros((len(t), 3))
    tcol = s.colour[t]
    for ci in np.unique(tcol):
        sel = np.nonzero(tcol == ci)[0]
        mat = M.CATALOGUE[ids[ci]]
        params = {k: v_ for k, v_ in mat.params.items() if k != "bake"}
        mseed = zlib.crc32(mat.id.encode()) % 100000
        c = M.PAINTERS[mat.paint](u[sel][:, None], v[sel][:, None], mat, mseed, params)
        c = np.asarray(c).reshape(-1, 3)
        look = B.look_of(mat)
        c = B.weather(c, mat, look, {k: a[sel] for k, a in data.items()}, seed + int(ci))
        c = c * (np.clip(s.shade[t[sel]], 0.6, 1.5) ** 0.5)[:, None]
        if not mat.glow and mat.paint not in ("glow", "ember"):
            c = B.lamplight(c, pos[sel], data["nrm"][sel], lamps, opts.get("lamp_reach", 0.6),
                            opts.get("lamp", 0.0) * look.get("lit", 1.0))
        col[sel] = c
    img = np.zeros((H, W, 3))
    filled = np.zeros((H, W), bool)
    img[ys, xs] = np.clip(col, 0.0, 1.0)
    filled[ys, xs] = True
    return spread_out(img, filled, 6)


def lay_uvs(s: Soup, charts, chart_of, A, W: int, H: int) -> None:
    for k, o in enumerate(s.objs):
        me = o.data
        uv = me.uv_layers.active or me.uv_layers.new(name="UVMap")
        nt = len(me.polygons)
        first = s.first[k]
        cur = np.zeros(nt * 3 * 2, np.float32)
        uv.data.foreach_get("uv", cur)
        cur = cur.reshape(nt, 3, 2)
        tri = np.arange(first, first + nt)
        on = chart_of[tri] >= 0
        a = A[tri[on]]
        cur[on, :, 0] = a[:, :, 0] / W
        cur[on, :, 1] = 1.0 - a[:, :, 1] / H
        uv.data.foreach_set("uv", cur.ravel())


def glow_faces(s: Soup, objs: list) -> list:
    """The glowing faces (material slots past the first) as lamps: middle, normal, area and
    the colour of their material's light."""
    lamps = []
    for t in np.nonzero(s.mat > 0)[0]:
        o = objs[s.obj[t]]
        m = o.material_slots[int(s.mat[t])].material
        colour = np.array((1.0, 0.75, 0.4))
        if m and m.use_nodes and "Principled BSDF" in m.node_tree.nodes:
            e = m.node_tree.nodes["Principled BSDF"].inputs["Emission Color"].default_value
            colour = np.array([c ** (1 / 2.2) for c in e[:3]])
        lamps.append((s.mid[t], s.N[t], float(s.area[t]), colour))
    # A few big lamps instead of hundreds of faces: one a metre cell.
    cells = defaultdict(list)
    for lamp in lamps:
        cells[tuple(np.floor(lamp[0] / 0.25).astype(int))].append(lamp)
    out = []
    for group in cells.values():
        area = sum(g[2] for g in group)
        mid = sum(g[0] * g[2] for g in group) / area
        out.append((mid, group[0][1], area, sum(g[3] * g[2] for g in group) / area))
    return out


def triangulate(obj) -> None:
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=bm.faces, quad_method="BEAUTY", ngon_method="BEAUTY")
    flat = [f for f in bm.faces if f.calc_area() < 1e-10]
    if flat:
        bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-6)
    bm.to_mesh(obj.data)
    bm.free()


def crop(s: Soup, charts: list, owner: np.ndarray, occ: np.ndarray, ground: float,
         shut_at: float = 0.97, whole: bool = False):
    """Cuts every chart down to the box round its texels that can be seen from outside the
    model (more than 3 in 100 rays from the texel get away, the ground not in their way: a
    face turned down is seen from the side), a texel wider each way. A chart with none, or
    one lying on the ground, becomes a dot; one turned to the ground is drawn at 0.6 of the
    size, and one that shows through gaps only (a block's top under the next block) at as
    little as 0.4. Returns how many became dots and how many were cut.

    `whole` is for a model that is opened or cut where it is shown (a house drawn as a ruin
    with its roof and the tops of its walls cut away, so faces the whole house hides can
    show): no chart is cut,
    because the part of a face outside its box lies on its neighbours' texels; one that
    shows little is drawn smaller instead."""
    shut = cut = 0
    for c in charts:
        x0, y0 = c.x + PAD, c.y + PAD
        x1, y1 = c.x + c.w - PAD, c.y + c.h - PAD
        mine = owner[y0:y1, x0:x1] >= 0
        seen = mine & (occ[y0:y1, x0:x1] < shut_at)
        lying = c.n[2] < -0.7 and float(s.P[c.tris][:, :, 2].max()) < ground + 0.03
        if lying or not seen.any():
            c.weight = 0.0
            shut += 1
            continue
        if c.n[2] < -0.7:
            c.weight = 0.6
        if whole:
            share = seen.sum() / max(1, mine.sum())
            if share < 0.3:
                c.weight *= max(0.4, math.sqrt(share / 0.3))
            continue
        rows, cols = np.nonzero(seen.any(axis=1))[0], np.nonzero(seen.any(axis=0))[0]
        a0, a1, b0, b1 = cols[0], cols[-1] + 1, rows[0], rows[-1] + 1
        share = seen.sum() / max(1, mine[b0:b1, a0:a1].sum())
        if share < 0.3:
            c.weight *= max(0.4, math.sqrt(share / 0.3))
        if c.turned:
            a0, a1, b0, b1 = b0, b1, a0, a1
        lo = c.lo + np.array((a0 - 1.0, b0 - 1.0)) / c.scale
        hi = c.lo + np.array((a1 + 1.0, b1 + 1.0)) / c.scale
        lo = np.maximum(lo, c.lo)
        hi = np.minimum(hi, c.lo + c.size)
        if ((hi - lo) < c.size - 1e-9).any() and (hi - lo).prod() < 0.9 * c.size.prod():
            cut += 1
            c.lo, c.size = lo, hi - lo
    return shut, cut
