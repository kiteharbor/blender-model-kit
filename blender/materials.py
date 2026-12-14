# One material catalogue for models written in code: the colours and painted textures, one
# painter, one vertex-colour shade bake and one exporter. Blender 5.2; not run by itself.
# Nothing in this file names a game: the catalogue's entries come from a JSON file the game
# supplies (load()), so the file can move from game to game as part of a kit.
#
# API (import materials as M, with the kit's blender/ folder on sys.path)
#
#   M.load(path)                      read a catalogue JSON into M.CATALOGUE (later files win)
#   M.catalogue(path, args=())        M.load(path), then every "--patch <file>" in args over it
#                                     (a session's changes, tried before they are merged in)
#   M.use(ids, palette=None, shades=8)
#                                     make `ids` the names a builder's faces may carry. A
#                                     builder keeps a face's colour as an index into a names
#                                     list; `palette` is the module or object that owns that
#                                     list (it gets COLOURS, NAMES and SHADES set in place).
#                                     M.NAMES is then that same list.
#   M.lit(id) -> np.array(3)          the colour at its lightest shade, rgb * (1 + spread): the
#                                     picture holds it and the vertex colours only darken it.
#   M.Atlas(width, height, name)      one picture of patches, one patch a material:
#     .add(id, rect=(x, y, w, h), project="box", seed=None, painter=None, **kw)
#                                     a patch at pixel (x, y) from the picture's top left. The
#                                     patch is painted by the material's painter (or `painter`,
#                                     a model's own function with the same signature), with
#                                     the material's params overridden by **kw.
#     .place(id, w, h, project, **kw) the same at the next free spot (shelves from the top)
#                                     Projections (project=):
#                                       flat   every corner on the patch's middle
#                                       box    the face along its main axis, metres; kw span_u,
#                                              span_v ((lo, hi) in metres the patch covers),
#                                              top (du, dv) added to (x, y) on faces turned up
#                                       grain  a part (faces of one material joined by edges,
#                                              or the builder's "part" layer) along its longest
#                                              axis (or kw axis "X", "Y", "Z"), at a random
#                                              spot of the patch; kw scale (pixels a metre)
#                                       cyl    round a vertical axis: u the angle, v the height
#                                              in metres; kw z0, z1, centre (x, y) or the
#                                              part's middle, turn (a random turn a part)
#                                       top    seen from above, metres; kw half, centre
#     .image() -> bpy Image           the painted picture (packed)
#     .apply(obj, materials, offset)  each face's UVs on its patch, its material slot (a glow
#                                     material for glowing ones when given), smooth shading
#                                     for materials marked smooth; drops the build layers
#   M.material(img, name="Palette", glow=False)
#                                     the picture as a material (the vertex colours ride on
#                                     the mesh as COLOR_0, which multiplies it in glTF)
#   M.bake(targets, others=(), ...)   the shade at every face corner into the colour layer
#                                     "Color", on builders before to_object(); see bake()
#   M.cull_hidden(builder)            drops faces nothing can see (shut inside other parts);
#                                     bent faces are cut into triangles first (split_bent)
#   M.split_bent(builder, tol)        cuts into triangles every face whose corners are not in
#                                     one plane
#   M.tidy(builder)                   merges doubles and makes normals and indices fresh, as a
#                                     builder's to_object() does (bake and cull_hidden call it)
#   M.fresh(builder)                  indices and lookup tables made again after an edit
#   M.triangulate(obj)                cuts faces into triangles without slivers of no area
#                                     (the gate fails those); before export
#   M.export(objs, path, jpeg=True)   a GLB with COLOR_0 and the picture as a JPEG (or PNG)
#
# A builder here is anything with `bm` (a bmesh) whose faces carry int layers "colour" (an
# index into M.NAMES) and "shade" (0 to SHADES - 1, a part's random step), and `colour` and
# `shade` naming those layers (the game's own Builder class).
#
# The catalogue JSON: {"<id>": {"rgb": [r, g, b], "spread": s, "paint": "<painter>",
# "params": {...}, "smooth": bool, "glow": bool, "from": ["<model>:<old name>", ...],
# "note": "..."}}. A colour inside params is another catalogue ID, never an RGB value.
#
# Painters (PAINTERS), each fn(u, v, mat, seed, p) -> (h, w, 3) colours, u and v arrays in
# the patch's units (metres for box, grain and top; the angle and metres for cyl):
#   flat    one colour
#   wood    grain along u: broad soft streaks, thin dark lines, bleached patches; p contrast,
#           along ("v" turns the grain), knots (a square metre), splits (0 to 1), tint (an ID)
#           and tint_amount
#   copper  copper going green in blots with a muddy ring; p mud, green (IDs), more
#   shell   a scallop seen from the front; p centre (u, v), radius, blush (an ID)
#   stone   soft mottling, chalky pale blotches and a speckle, moss in three steps where
#           p moss_field(u, v) is over 0; p contrast, cells, light, pale, speck, moss, moss_thin
#   straw   short stalks over a mottled ground; p count (a square metre), length (lo, hi),
#           spread, tones
#   rings   a sawn end: year rings round (0, 0), a dark heart, splits; p rings (a metre),
#           radius, cracks
#   rope    twisted strands slanting across; p ku, kv (turns a unit of u and v), dark (an ID)
#   metal   blots and streaks of patina, wear; p patina, wear (IDs), amount, scale (su, sv)
#   coal    an ember, u how hot it lies (0 to 1), v from its foot to its crown; p hot, warm,
#           crust, crust_hot, crown, crown_hot (IDs)
#   glow    a lit pane, brighter round p centre; p bright (an ID)
import json
import math
import os
import random
import zlib
from collections import defaultdict

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

TAU = 2 * math.pi


# ---------------------------------------------------------------- the catalogue
class Mat:
    def __init__(self, id_: str, d: dict) -> None:
        self.id = id_
        self.rgb = tuple(d["rgb"])
        self.spread = float(d.get("spread", 0.0))
        self.paint = d.get("paint", "flat")
        self.params = dict(d.get("params", {}))
        self.smooth = bool(d.get("smooth", False))
        self.glow = bool(d.get("glow", False))
        self.note = d.get("note", "")


CATALOGUE: dict[str, Mat] = {}
NAMES: list[str] = []
SHADES = 8


def load(path: str) -> None:
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    for k, d in data.items():
        if k.startswith("_"):
            continue  # a comment
        CATALOGUE[k] = Mat(k, d)


def catalogue(path: str, args=()) -> None:
    """The game's catalogue, then each "--patch <file>" in `args` (a script's arguments) over
    it: a session tries a change to some IDs in a file of its own, and the change is merged
    into the game's file when it is kept."""
    load(path)
    args = list(args)
    for i, a in enumerate(args[:-1]):
        if a == "--patch":
            load(args[i + 1])


def use(ids, palette=None, shades: int = 8) -> None:
    global NAMES, SHADES
    missing = [i for i in ids if i not in CATALOGUE]
    if missing:
        raise KeyError("not in the catalogue: " + ", ".join(missing))
    SHADES = shades
    if palette is None:
        NAMES[:] = list(ids)
        return
    palette.COLOURS.clear()
    palette.COLOURS.update({i: (CATALOGUE[i].rgb, CATALOGUE[i].spread) for i in ids})
    palette.NAMES[:] = list(ids)
    palette.SHADES = shades
    NAMES = palette.NAMES


def lit(id_: str) -> np.ndarray:
    m = CATALOGUE[id_]
    return np.minimum(1.0, np.array(m.rgb) * (1 + m.spread))


# ---------------------------------------------------------------- noise
def vnoise(u: np.ndarray, v: np.ndarray, seed: int) -> np.ndarray:
    """Smooth value noise in 0..1 over a grid of random values a unit apart."""
    table = np.random.default_rng(seed).random((256, 256))
    iu, iv = np.floor(u).astype(np.int64), np.floor(v).astype(np.int64)
    fu, fv = u - iu, v - iv
    fu, fv = fu * fu * (3 - 2 * fu), fv * fv * (3 - 2 * fv)
    a = table[iu & 255, iv & 255]
    b = table[(iu + 1) & 255, iv & 255]
    c = table[iu & 255, (iv + 1) & 255]
    d = table[(iu + 1) & 255, (iv + 1) & 255]
    return a + (b - a) * fu + (c - a) * fv + (a - b - c + d) * fu * fv


def fbm(u: np.ndarray, v: np.ndarray, seed: int, octaves: int = 4) -> np.ndarray:
    """Value noise of a few octaves, each twice as fine and half as strong, in 0..1."""
    out, amp, total = np.zeros_like(u), 1.0, 0.0
    for k in range(octaves):
        out += amp * vnoise(u * 2 ** k, v * 2 ** k, seed + 17 * k)
        total += amp
        amp *= 0.5
    return out / total


def smooth(a: float, b: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def blend(col: np.ndarray, to, t: np.ndarray) -> np.ndarray:
    """col moved towards `to` (a colour or an array of colours) by t."""
    return col + (np.asarray(to) - col) * np.asarray(t)[..., None]


def field(base: np.ndarray, shape) -> np.ndarray:
    return np.broadcast_to(base, tuple(shape) + (3,)).copy()


# ---------------------------------------------------------------- the painters
def paint_flat(u, v, mat, seed, p):
    return field(lit(mat.id), u.shape)


def paint_wood(u, v, mat, seed, p):
    if p.get("along") == "v":
        u, v = v, u
    base = lit(mat.id)
    contrast = p.get("contrast", 1.0)
    wob = (fbm(u * 1.6, v * 4.0, seed + 5, 3) - 0.5) * 0.06  # the grain wanders
    vv = v + wob
    broad = fbm(u * 1.7, vv * 24.0, seed + 2, 4)
    dark = smooth(0.5, 0.72, broad)
    light = smooth(0.48, 0.3, broad)
    line = smooth(0.62, 0.78, fbm(u * 2.5, vv * 110.0, seed, 3))
    blot = fbm(u * 5.0, v * 9.0, seed + 6, 3) - 0.5
    bleach = smooth(0.52, 0.74, fbm(u * 2.6, v * 6.0, seed + 3, 3))
    hue = fbm(u * 1.3, v * 2.2, seed + 4, 2) - 0.5
    k = 1.0 + contrast * (-0.3 * dark + 0.1 * light - 0.13 * line + 0.16 * blot)
    col = base[None, None, :] * k[..., None]
    pale = np.array((0.96, 0.97, 0.96)) * base.mean() * 1.15
    col = col + (pale[None, None, :] - col) * (0.3 * contrast * bleach)[..., None]
    col = col + hue[..., None] * np.array((-0.02, 0.02, 0.01))[None, None, :]
    if p.get("tint"):
        t = smooth(0.35, 0.75, fbm(u * 2.0, v * 3.0, seed + 8, 2)) * p.get("tint_amount", 0.4)
        col = blend(col, lit(p["tint"]) * k[..., None], t)
    if p.get("splits", 0.0) > 0:
        split = smooth(0.93, 0.99, 0.5 + 0.5 * np.sin((vv + wob * 3) * TAU * 7.0)) * smooth(
            0.35, 0.65, fbm(u * 1.1, v * 5, seed + 11, 3))
        col = col * (1.0 - 0.45 * p["splits"] * split)[..., None]
    knots = p.get("knots", 0.0)
    if knots > 0:
        area = max(1e-6, float((u.max() - u.min()) * (v.max() - v.min())))
        rnd = random.Random(seed)
        knot = np.zeros_like(u)
        for _ in range(max(1, int(knots * area))):
            ku, kv = rnd.uniform(u.min(), u.max()), rnd.uniform(v.min(), v.max())
            r = rnd.uniform(0.025, 0.045)
            d2 = ((u - ku) / (r * 2.4)) ** 2 + ((v - kv) / r) ** 2
            knot = np.maximum(knot, np.exp(-d2 * 1.6))
        col = col * (1 - 0.6 * knot)[..., None]
    return col


def paint_copper(u, v, mat, seed, p):
    base = lit(mat.id)
    mud, green = lit(p["mud"]), lit(p["green"])
    f = fbm(u * 16.0, v * 16.0, seed, 4) + p.get("more", 0.0)
    rough = fbm(u * 60.0, v * 60.0, seed + 1, 3) - 0.5
    fleck = vnoise(u * 110.0, v * 110.0, seed + 2)
    shade = fbm(u * 30.0, v * 30.0, seed + 3, 2) - 0.5
    col = field(base, f.shape)
    col = col * (1 + 0.22 * shade)[..., None]
    g = f + 0.34 * rough
    t1 = smooth(0.45, 0.53, g)
    col = col + (mud[None, None, :] - col) * (0.8 * t1)[..., None]
    t2 = smooth(0.51, 0.6, g)
    col = col + (green[None, None, :] - col) * t2[..., None]
    inside = smooth(0.85, 0.95, fleck) * t2  # copper through the green
    col = col + (base[None, None, :] * 0.9 - col) * (0.7 * inside)[..., None]
    out = smooth(0.84, 0.94, 1 - fleck) * (1 - t1)  # green out in the copper
    col = col + (mud[None, None, :] - col) * (0.6 * out)[..., None]
    grime = smooth(0.55, 0.75, fbm(u * 20.0, v * 20.0, seed + 4, 2))
    return col * (1 - 0.18 * grime)[..., None]


def paint_shell(u, v, mat, seed, p):
    cu, cv = p.get("centre", (0.0, 0.0))
    du, dv = u - cu, v - cv
    r = np.sqrt(du * du + dv * dv) / p.get("radius", 0.115)
    a = np.arctan2(dv, du)
    col = field(lit(mat.id), u.shape)
    blush = lit(p["blush"])
    col = col + (blush[None, None, :] - col) * (0.6 * smooth(0.7, 0.1, r))[..., None]
    rings = 0.5 + 0.5 * np.sin(r * 26.0 + 2.0 * fbm(u * 30, v * 30, seed, 2))
    col = col * (1 - 0.06 * rings)[..., None]
    sheen = np.stack([np.sin(a * 3.0 + r * 5.0), np.sin(a * 3.0 + r * 5.0 + 2.1),
                      np.sin(a * 3.0 + r * 5.0 + 4.2)], axis=-1)
    return col + sheen * (0.05 * smooth(0.4, 1.0, r))[..., None]


def paint_stone(u, v, mat, seed, p):
    base = lit(mat.id)
    c = p.get("contrast", 0.15)
    cells = p.get("cells", 4.0)
    light = lit(p["light"]) if p.get("light") else base * (1 + c)
    dark = base * (1 - c) if p.get("light") else base * (1 - c)
    m1 = fbm(u * cells, v * cells, seed, 4) * 2 - 1
    m2 = fbm(u * cells * 2.7, v * cells * 2.7, seed + 2, 3) * 2 - 1
    col = blend(field(dark, u.shape), light, smooth(-0.55, 0.65, m1 + 0.35 * m2))
    speck = vnoise(u * cells * 17, v * cells * 17, seed + 4) * 2 - 1
    col = col * (1.0 + p.get("speck", 0.05) * speck)[..., None]
    if p.get("pale"):
        col = blend(col, lit(p["pale"]), smooth(0.3, 0.75, m2) * p.get("pale_amount", 0.28))
    mf = p.get("moss_field")
    if mf is not None and p.get("moss"):
        f = mf(u, v)
        b = fbm(u * 25, v * 25, seed + 6, 2) * 2 - 1
        tinge = smooth(0.04, 0.14, f) * 0.5
        col = col * (1 - tinge[..., None]) + col * np.asarray((0.95, 1.05, 0.72)) * tinge[..., None]
        if p.get("moss_thin"):
            thin = smooth(0.18, 0.28, f + 0.05 * b)
            col = blend(col, lit(p["moss_thin"]) * (1.0 + 0.12 * b)[..., None], thin)
        thick = smooth(0.34, 0.44, f + 0.08 * b)
        col = blend(col, lit(p["moss"]) * (1.0 + 0.18 * b)[..., None], thick)
    return col


def paint_straw(u, v, mat, seed, p):
    """Stalks drawn into the pixel grid the u, v arrays stand for."""
    base = lit(mat.id)
    h, w = u.shape
    ground = 1 + p.get("ground", 0.1) * (2 * fbm(u * 3, v * 3, seed, 3) - 1)
    col = field(base, u.shape) * ground[..., None]
    du = (u[0, -1] - u[0, 0]) / max(1, w - 1)
    dv = (v[-1, 0] - v[0, 0]) / max(1, h - 1)
    area = abs(du * w * dv * h)
    rnd = np.random.default_rng(seed)
    tones = p.get("tones", (1.2, 1.14, 1.1, 1.06, 0.92))
    lo, hi = p.get("length", (0.07, 0.18))
    for _ in range(int(p.get("count", 1000) * area)):
        x0, y0 = rnd.random() * w, rnd.random() * h
        a = math.pi / 2 + rnd.normal(0, p.get("spread", 0.6))
        length = rnd.uniform(lo, hi) / max(abs(du), 1e-9)
        t = np.linspace(0, length, max(2, int(length * 1.5)))
        xs = np.floor(x0 + np.cos(a) * t).astype(int) % w
        ys = np.floor(y0 + np.sin(a) * t * abs(du / dv)).astype(int) % h
        tone = base * rnd.choice(tones)
        for dx in (0, 1):
            xi = (xs + dx) % w
            col[ys, xi] = col[ys, xi] * 0.5 + tone * 0.5
    return col


def paint_rings(u, v, mat, seed, p):
    base = lit(mat.id)
    r = np.sqrt(u * u + v * v)
    a = np.arctan2(v, u)
    wob = (fbm(u * 12, v * 12, seed, 3) - 0.5) * 0.024
    rings = 0.5 + 0.5 * np.sin((r + wob) * TAU * p.get("rings", 32))
    col = field(base, u.shape) * (1.0 - 0.22 * smooth(0.6, 1.0, rings))[..., None]
    col = col * (1.0 - 0.35 * smooth(0.05, 0.0, r))[..., None]
    rnd = random.Random(seed)
    for _ in range(p.get("cracks", 2)):
        ca = rnd.uniform(0, TAU)
        split = smooth(0.985, 1.0, np.cos(a - ca)) * smooth(0.03, 0.08, r)
        col = col * (1.0 - 0.55 * split)[..., None]
    rad = p.get("radius", 0.2)
    return col * (1.0 - 0.25 * smooth(rad * 0.7, rad, r))[..., None]


def paint_rope(u, v, mat, seed, p):
    phase = u * p.get("ku", 48.0) + v * p.get("kv", TAU / 0.05)
    s = 0.5 + 0.5 * np.sin(phase)
    col = blend(field(lit(p["dark"]), u.shape), lit(mat.id), smooth(0.05, 0.6, s))
    return col * (1.0 + 0.08 * (2 * fbm(u * 3, v * 20, seed, 3) - 1))[..., None]


def paint_metal(u, v, mat, seed, p):
    su, sv = p.get("scale", (18.0, 30.0))
    col = field(lit(mat.id), u.shape)
    if p.get("patina"):
        t = smooth(0.45, 0.8, fbm(u * su, v * sv, seed, 4)) * p.get("amount", 0.7)
        col = blend(col, lit(p["patina"]), t)
    else:
        col = col * (1 + p.get("amount", 0.15) * (2 * fbm(u * su, v * sv, seed, 4) - 1))[..., None]
    if p.get("wear"):
        col = blend(col, lit(p["wear"]), smooth(0.55, 0.8, fbm(u * 6, v * 6, seed + 3, 3)) * 0.5)
    return col


def paint_coal(u, v, mat, seed, p):
    n = fbm(u * 40, v * 6, seed, 4) * 2 - 1
    low = blend(field(lit(p["hot"]), u.shape), lit(p["warm"]), smooth(0.0, 0.55, v))
    low = low * (0.75 + 0.25 * smooth(0.0, 0.9, u))[..., None]
    shoulder = blend(field(lit(p["crust"]), u.shape), lit(p["crust_hot"]), smooth(0.0, 1.0, u))
    crown = blend(field(lit(p["crown"]), u.shape), lit(p["crown_hot"]), smooth(0.1, 0.95, u))
    crust = shoulder + (crown - shoulder) * smooth(0.70, 1.0, v)[..., None]
    crust = crust * (1.0 + 0.18 * n)[..., None]
    return blend(crust, low, smooth(0.66 + 0.06 * n, 0.3, v))


def paint_glow(u, v, mat, seed, p):
    cu, cv = p.get("centre", (0.0, 0.0))
    g = smooth(0.9, 0.0, np.abs(u - cu) * 8 + np.abs(v - cv) * 4)
    return blend(field(lit(mat.id), u.shape), lit(p["bright"]), g) if p.get("bright") else \
        field(lit(mat.id), u.shape)


PAINTERS = {"flat": paint_flat, "wood": paint_wood, "copper": paint_copper, "shell": paint_shell,
            "stone": paint_stone, "straw": paint_straw, "rings": paint_rings, "rope": paint_rope,
            "metal": paint_metal, "coal": paint_coal, "glow": paint_glow}


# ---------------------------------------------------------------- the atlas
class Patch:
    def __init__(self, id_, rect, project, seed, painter, kw) -> None:
        self.id = id_
        self.x, self.y, self.w, self.h = rect
        self.project = project
        self.seed = seed
        self.painter = painter
        self.kw = kw
        self.m = kw.get("margin", 0 if project in ("box", "flat") else 8)
        iw, ih = self.w - 2 * self.m, self.h - 2 * self.m
        if project == "box":
            (u0, u1), (v0, v1) = kw["span_u"], kw["span_v"]
            self.u0, self.v0, self.u_len, self.v_len = u0, v0, u1 - u0, v1 - v0
        elif project == "grain":
            self.u0 = self.v0 = 0.0
            self.u_len, self.v_len = iw / kw["scale"], ih / kw["scale"]
        elif project == "cyl":
            self.u0, self.u_len = 0.0, TAU + kw.get("extra", 0.9)
            self.v0, self.v_len = kw.get("z0", 0.0), kw.get("z1", 1.0) - kw.get("z0", 0.0)
        elif project == "top":
            half = kw["half"]
            self.u0 = self.v0 = -half
            self.u_len = self.v_len = 2 * half
        else:  # flat
            self.u0 = self.v0 = 0.0
            self.u_len = self.v_len = 1.0
        self.su, self.sv = iw / self.u_len, ih / self.v_len
        self.clamp = kw.get("eps", 0.004) * self.su if project == "box" else 1.0

    def grid(self):
        """The pixels (margin included) in the patch's units, rows from the top."""
        cols = (np.arange(self.w) + 0.5 - self.m) / self.su + self.u0
        rows = (self.h - np.arange(self.h) - 0.5 - self.m) / self.sv + self.v0
        return np.meshgrid(cols, rows)

    def uv(self, u: float, v: float, W: int, H: int) -> tuple[float, float]:
        if self.project == "flat":
            px, py = self.x + self.w / 2, self.y + self.h / 2
        else:
            px = self.x + self.m + (u - self.u0) * self.su
            py = self.y + self.h - self.m - (v - self.v0) * self.sv
            px = min(max(px, self.x + self.clamp), self.x + self.w - self.clamp)
            py = min(max(py, self.y + self.clamp * self.sv / self.su),
                     self.y + self.h - self.clamp * self.sv / self.su)
        return px / W, 1 - py / H


class Atlas:
    def __init__(self, width: int = 1024, height: int = 1024, name: str = "palette") -> None:
        self.W, self.H, self.name = width, height, name
        self.patches: dict[str, Patch] = {}

    def add(self, id_: str, rect: tuple, project: str = "box", seed: int | None = None,
            painter=None, **kw) -> Patch:
        mat = CATALOGUE[id_]
        if seed is None:
            seed = zlib.crc32(id_.encode()) % 100000
        p = Patch(id_, rect, "flat" if mat.paint == "flat" and project == "box" else project,
                  seed, painter or PAINTERS[mat.paint], kw)
        self.patches[id_] = p
        return p

    def place(self, id_: str, w: int, h: int, project: str = "box", **kw) -> Patch:
        """add() at the next free spot, left to right in shelves from the top."""
        x, y, shelf = getattr(self, "_cursor", (0, 0, 0))
        if x + w > self.W:
            x, y, shelf = 0, y + shelf, 0
        if y + h > self.H:
            raise ValueError("the atlas is full at " + id_)
        self._cursor = (x + w, y, max(shelf, h))
        return self.add(id_, (x, y, w, h), project, **kw)

    def image(self, save: str | None = None) -> bpy.types.Image:
        img = np.zeros((self.H, self.W, 3))
        first = next(iter(self.patches.values()))
        img[:] = lit(first.id)
        for p in self.patches.values():
            mat = CATALOGUE[p.id]
            params = {**mat.params, **{k: v for k, v in p.kw.items() if k not in (
                "span_u", "span_v", "top", "eps", "margin", "scale", "z0", "z1", "extra",
                "half", "turn", "axis")}}
            if p.project == "flat":
                img[p.y:p.y + p.h, p.x:p.x + p.w] = lit(p.id)
                continue
            u, v = p.grid()
            img[p.y:p.y + p.h, p.x:p.x + p.w] = p.painter(u, v, mat, p.seed, params)
        rgba = np.concatenate([np.clip(img, 0, 1), np.ones((self.H, self.W, 1))], axis=2)
        pic = bpy.data.images.new(self.name, self.W, self.H)
        pic.pixels.foreach_set(rgba[::-1].astype(np.float32).ravel())  # rows from the bottom
        pic.filepath_raw = "//" + self.name + ".png"
        pic.file_format = "PNG"
        pic.pack()
        if save:  # a copy to look at
            pic.save(filepath=os.path.abspath(save))
        return pic

    def apply(self, obj: bpy.types.Object, materials: list, offset: Vector = Vector(),
              seed: int = 1) -> None:
        """UVs, material slots and smooth shading for every face of obj. `materials` is
        [palette] or [palette, glow]: a glowing material's faces take the second. `offset`
        takes the mesh to the space the patches were painted in."""
        mesh = obj.data
        for m in materials:
            mesh.materials.append(m)
        bm = bmesh.new()
        bm.from_mesh(mesh)
        bm.faces.ensure_lookup_table()
        colour = bm.faces.layers.int.get("colour")
        part = bm.faces.layers.int.get("part")
        uvl = bm.loops.layers.uv.verify()
        rnd = random.Random(seed)
        groups = defaultdict(list)
        for f in bm.faces:
            id_ = NAMES[f[colour]]
            if id_ not in self.patches:
                raise KeyError("no patch for " + id_)
            mat = CATALOGUE[id_]
            f.smooth = mat.smooth
            f.material_index = 1 if mat.glow and len(materials) > 1 else 0
            p = self.patches[id_]
            if p.project in ("flat", "box"):
                for lp in f.loops:
                    u, v = box_project(lp.vert.co + offset, f.normal, p.kw.get("top", (0.0, 0.0)))
                    lp[uvl].uv = p.uv(u, v, self.W, self.H)
            else:
                groups[id_].append(f)
        for id_, faces in groups.items():
            p = self.patches[id_]
            for piece in pieces(faces, colour, part):
                coords = project_piece(piece, p, offset, rnd)
                for lp, (u, v) in coords.items():
                    lp[uvl].uv = p.uv(u, v, self.W, self.H)
        bm.to_mesh(mesh)
        bm.free()
        for name in ("colour", "shade", "part"):
            if name in mesh.attributes:
                mesh.attributes.remove(mesh.attributes[name])
        if "Color" in mesh.color_attributes:
            mesh.color_attributes.active_color = mesh.color_attributes["Color"]
            mesh.color_attributes.render_color_index = mesh.color_attributes.active_color_index


def box_project(p: Vector, n: Vector, top: tuple) -> tuple[float, float]:
    """A point on the face's main axis plane, in metres: u across (left to right seen from
    outside), v up; on a face turned up or down, x and y shifted by `top`."""
    ax = max(range(3), key=lambda i: abs(n[i]))
    if ax == 2:
        return p.x + top[0], p.y + top[1]
    if ax == 1:
        return (p.x if n.y < 0 else -p.x), p.z
    return (p.y if n.x > 0 else -p.y), p.z


def pieces(faces: list, colour, part) -> list[list]:
    """The faces in pieces: one "part" each when the layer is there, else faces of one
    material joined by their edges."""
    if part is not None:
        out = defaultdict(list)
        for f in faces:
            out[f[part]].append(f)
        return [out[k] for k in sorted(out)]
    left = set(faces)
    out = []
    for seed in faces:
        if seed not in left:
            continue
        left.discard(seed)
        piece, todo = [seed], [seed]
        while todo:
            f = todo.pop()
            for e in f.edges:
                for g in e.link_faces:
                    if g in left and g[colour] == seed[colour]:
                        left.discard(g)
                        piece.append(g)
                        todo.append(g)
        out.append(piece)
    return out


def project_piece(faces: list, p: Patch, offset: Vector, rnd: random.Random) -> dict:
    pts = [v.co + offset for f in faces for v in f.verts]
    lo = Vector([min(q[i] for q in pts) for i in range(3)])
    hi = Vector([max(q[i] for q in pts) for i in range(3)])
    mid = (lo + hi) / 2
    coords = {}
    if p.project == "grain":
        axes = [Vector((1, 0, 0)), Vector((0, 1, 0)), Vector((0, 0, 1))]
        size = hi - lo
        gi = "XYZ".index(p.kw["axis"]) if p.kw.get("axis") else max(range(3), key=lambda i: size[i])
        g = axes[gi]
        for f in faces:
            n = f.normal
            if abs(n.dot(g)) > 0.7:  # the sawn end
                a1, a2 = [axes[i] for i in range(3) if i != gi]
            else:
                a1, a2 = g, n.cross(g).normalized()
            for lp in f.loops:
                q = lp.vert.co + offset
                coords[lp] = (q.dot(a1), q.dot(a2))
        us = [c[0] for c in coords.values()]
        vs = [c[1] for c in coords.values()]
        du, dv = max(us) - min(us), max(vs) - min(vs)
        ku = min(1.0, p.u_len / du) if du > 0 else 1.0
        kv = min(1.0, p.v_len / dv) if dv > 0 else 1.0
        ou = rnd.uniform(0, max(0.0, p.u_len - du * ku))
        ov = rnd.uniform(0, max(0.0, p.v_len - dv * kv))
        umin, vmin = min(us), min(vs)
        return {lp: ((u - umin) * ku + ou, (v - vmin) * kv + ov) for lp, (u, v) in coords.items()}
    centre = p.kw.get("centre")
    cx, cy = centre if centre is not None else (mid.x, mid.y)
    if p.project == "cyl":
        turn = rnd.uniform(0, TAU) if p.kw.get("turn", False) else 0.0
        for f in faces:
            angles = []
            for lp in f.loops:
                q = lp.vert.co + offset
                a = math.atan2(q.y - cy, q.x - cx) + turn
                if angles:
                    while a - angles[0] > math.pi:
                        a -= TAU
                    while a - angles[0] < -math.pi:
                        a += TAU
                angles.append(a)
            shift = math.floor(min(angles) / TAU) * TAU
            for lp, a in zip(f.loops, angles):
                coords[lp] = (a - shift, (lp.vert.co + offset).z)
        return coords
    # top
    turn = rnd.uniform(0, TAU) if centre is None else 0.0
    c, s = math.cos(turn), math.sin(turn)
    for f in faces:
        for lp in f.loops:
            q = lp.vert.co + offset
            x, y = q.x - cx, q.y - cy
            coords[lp] = (c * x - s * y, s * x + c * y)
    return coords


def material(img: bpy.types.Image, name: str = "Palette", glow: bool = False,
             roughness: float = 0.85) -> bpy.types.Material:
    """The picture as a material, sampled smoothly so the painting stays soft. A glowing one
    shines with its own picture too (glTF emissiveTexture)."""
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = roughness
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = img
    tex.interpolation = "Linear"
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    if glow:
        nt.links.new(tex.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = 1.0
    return mat


# ---------------------------------------------------------------- the shade
def tidy(b) -> None:
    """What a builder's to_object() does first, so the bake sees the final faces; the indices
    made fresh after the merge of doubles, as the bake and the ray trees read them."""
    bmesh.ops.remove_doubles(b.bm, verts=b.bm.verts, dist=0.0001)
    bmesh.ops.recalc_face_normals(b.bm, faces=b.bm.faces)
    b.bm.normal_update()
    fresh(b)


def fresh(b) -> None:
    """Vertex and face indices numbered again in order, and the lookup tables made again: a
    merge, a cut or a delete leaves them stale."""
    b.bm.verts.index_update()
    b.bm.faces.index_update()
    b.bm.verts.ensure_lookup_table()
    b.bm.faces.ensure_lookup_table()


def hemisphere(rays: int) -> list[tuple]:
    golden = math.pi * (3 - math.sqrt(5))
    out = []
    for k in range(rays):
        t = (k + 0.5) / rays
        r = math.sqrt(t)
        out.append((r * math.cos(k * golden), r * math.sin(k * golden), math.sqrt(1 - t)))
    return out


def bake(targets: list, others: list = (), reach: float = 0.13, rays: int = 32,
         ao: float = 0.75, up: float = 0.1, low: tuple = (0.0, 0.22, 0.14),
         jitter: float = 0.3, base: float = 0.62, spread_scale: float = 1.0,
         fixed: dict | None = None, ground: float | None = None, rule=None) -> None:
    """The shade at every face corner, into the corner colour layer "Color" of each target
    builder (glTF COLOR_0, which multiplies the picture). Rays from near the corner over the
    face's half of the sky: the more of them stopped within `reach` by any target or `others`
    (and by the plane z = `ground`, when given), the darker. A corner's value
        v = base + jitter * (the part's random shade, -0.5 to 0.5) + up * normal.z - ao * occ
    darkened by low[2] towards the ground under low[1] metres (down to low[0]), is turned into
    a brightness against the lightest shade the picture holds: (1 + s (2 v - 1)) / (1 + s),
    s the material's spread times spread_scale. A material of spread 0 stays 1; `fixed` gives
    a material one v; rule(id, point, normal, occ, v) may give back an (r, g, b) instead."""
    allb = list(targets) + list(others)
    for b in allb:
        tidy(b)  # the indices fresh after the merge (polys below read them)
    verts, polys = [], []
    for b in allb:
        off = len(verts)
        verts += [v.co.copy() for v in b.bm.verts]
        polys += [tuple(off + v.index for v in f.verts) for f in b.bm.faces]
    tree = BVHTree.FromPolygons(verts, polys)
    dirs = hemisphere(rays)
    top = SHADES - 1
    for b in targets:
        layer = b.bm.loops.layers.float_color.new("Color")
        for f in b.bm.faces:
            id_ = NAMES[f[b.colour]]
            spread = CATALOGUE[id_].spread * spread_scale
            if spread == 0.0 and rule is None:
                for loop in f.loops:
                    loop[layer] = (1.0, 1.0, 1.0, 1.0)
                continue
            nrm = f.normal
            centre = f.calc_center_median()
            t1 = nrm.orthogonal().normalized()
            t2 = nrm.cross(t1)
            grain = jitter * (f[b.shade] / top - 0.5)
            for loop in f.loops:
                p = loop.vert.co * 0.85 + centre * 0.15
                occ = 0.0
                if fixed and id_ in fixed:
                    v = fixed[id_]
                else:
                    start = p + nrm * 0.002
                    for x, y, z in dirs:
                        d = t1 * x + t2 * y + nrm * z
                        hit = tree.ray_cast(start, d, reach)
                        dist = hit[3] if hit[0] is not None else None
                        if ground is not None and d.z < -1e-4:
                            tg = (ground - start.z) / d.z
                            if 0.0 < tg < reach and (dist is None or tg < dist):
                                dist = tg
                        if dist is not None:
                            occ += 1.0 - dist / reach
                    occ /= rays
                    v = base + grain + up * nrm.z - ao * occ
                    if p.z < low[1]:
                        v -= low[2] * (low[1] - max(p.z, low[0])) / max(low[1] - low[0], 1e-6)
                v = max(0.0, min(1.0, v))
                if rule is not None:
                    r, g, bl = rule(id_, p, nrm, occ, v)
                    loop[layer] = (r, g, bl, 1.0)
                    continue
                k = (1 + spread * (2 * v - 1)) / (1 + spread)
                loop[layer] = (k, k, k, 1.0)


def split_bent(b, tol: float = 0.0005) -> int:
    """Cuts into triangles every face whose corners are not in one plane (more than `tol`
    metres off it, as a rough stone's facets): a ray cast from just over a bent face's middle
    can hit the face itself. The exporter cuts every face into triangles anyway. Returns how
    many faces were cut."""
    bent = []
    for f in b.bm.faces:
        if len(f.verts) > 3:
            c, n = f.calc_center_median(), f.normal
            if max(abs((v.co - c).dot(n)) for v in f.verts) > tol:
                bent.append(f)
    bmesh.ops.triangulate(b.bm, faces=bent, quad_method="BEAUTY", ngon_method="BEAUTY")
    return len(bent)


def cull_hidden(b, close: float = 0.03, rays: int = 20, bent: float | None = 0.0005) -> int:
    """Drops the faces shut in by other parts: nearly every ray from the face's middle over
    its half of the sky stops within `close` metres. A one-sided sheet seen from its back is
    turned over instead. Faces bent more than `bent` metres are cut into triangles first, so
    no ray starts under its own face (None leaves them). Returns how many faces went; the
    indices are fresh after."""
    tidy(b)
    if bent is not None:
        split_bent(b, bent)
        tidy(b)
    tree = BVHTree.FromBMesh(b.bm)
    dirs = hemisphere(rays)

    def shut(c: Vector, n: Vector) -> bool:
        t1 = n.orthogonal().normalized()
        t2 = n.cross(t1)
        hits = sum(1 for x, y, z in dirs
                   if tree.ray_cast(c + n * 0.0008, t1 * x + t2 * y + n * z, close)[0] is not None)
        return hits >= rays * 0.9

    gone = []
    for f in b.bm.faces:
        c, n = f.calc_center_median(), f.normal
        if shut(c, n):
            sheet = any(len(e.link_faces) == 1 for e in f.edges)
            if sheet and not shut(c, -n):
                f.normal_flip()
            else:
                gone.append(f)
    bmesh.ops.delete(b.bm, geom=gone, context="FACES_ONLY")
    bmesh.ops.delete(b.bm, geom=[v for v in b.bm.verts if not v.link_faces], context="VERTS")
    fresh(b)
    return len(gone)


# ---------------------------------------------------------------- the exporter
def triangulate(obj: bpy.types.Object, area: float = 1e-10) -> int:
    """Cuts every face into triangles here, the "beauty" way, instead of leaving it to the
    exporter, whose cut of a face with corners in a line (a board's end, where the crooked
    facets meet it) leaves triangles of no area; any left after that are collapsed. UVs and
    corner colours ride along. Returns how many triangles had no area."""
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.triangulate(bm, faces=bm.faces, quad_method="BEAUTY", ngon_method="BEAUTY")
    flat = [f for f in bm.faces if f.calc_area() < area]
    if flat:
        bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-6)
    bm.to_mesh(obj.data)
    bm.free()
    return len(flat)


def export(objs: list, path: str, jpeg: bool = True, quality: int = 90) -> None:
    """The objects as one GLB with their corner colours (COLOR_0) and the picture."""
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    extra = dict(export_image_format="JPEG", export_jpeg_quality=quality) if jpeg else {}
    bpy.ops.export_scene.gltf(filepath=os.path.abspath(path), export_format="GLB",
                              use_selection=True, export_apply=True,
                              export_vertex_color="ACTIVE", **extra)
