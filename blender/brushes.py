# Painters and weathering for a texture painted texel by texel (texels.py). Not run by itself.
#
# The painters of materials.py paint a patch that many parts share. Here every texel belongs to
# one place on the model, so on top of a material's painter come the things a hand-painted
# texture has and a shared patch cannot: a tone of its own for every part, shade in the joints,
# worn light edges, damp near the ground, rain streaks down the walls, moss where water stands,
# and the warm light of a lamp on what is near it.
#
# Everything is numpy over flat arrays of texels: u and v are the texel's place on its part in
# metres (along the grain and across it), pos its place on the model, nrm its face's normal.
#
# New painters, registered in M.PAINTERS under the names materials.json may give as "paint":
#   plaster  whitewash: soft stains, trowel marks, hairline cracks, patches worn to the stone
#            under it; p under (an ID), patches (0 to 1)
#   slate    a split roof slate: fine layers along u, chipped pale spots, lichen; p lichen (an
#            ID), lichen_amount
#   rock     a sea rock: bands of strata, mottling, cracks; p light, dark (IDs), bands
#   cloth    woven cloth: threads both ways, soft stains, faded folds; p weave (threads a metre)
#   leaf     a blade of weed: a midrib and veins along u, pale tips; p vein (an ID)
#   thatch   reed thatch: long stalks along u in tones of the colour; p tones
#   painted  boards under a coat of paint: faint grain, the paint thin in blots; p under (an
#            ID), thin (0 to 1)
#   ember    a fire's glow: hot in the middle of the part; p bright (an ID)
import math

import numpy as np

import materials as M

TAU = 2 * math.pi


# ---------------------------------------------------------------- noise in three dimensions
def vnoise3(x: np.ndarray, y: np.ndarray, z: np.ndarray, seed: int) -> np.ndarray:
    """Smooth value noise in 0..1 over a lattice of random values a unit apart."""
    table = np.random.default_rng(seed).random((64, 64, 64))
    ix, iy, iz = (np.floor(a).astype(np.int64) for a in (x, y, z))
    fx, fy, fz = x - ix, y - iy, z - iz
    fx, fy, fz = (f * f * (3 - 2 * f) for f in (fx, fy, fz))
    out = np.zeros_like(x, dtype=np.float64)
    for dx in (0, 1):
        wx = fx if dx else 1 - fx
        for dy in (0, 1):
            wy = fy if dy else 1 - fy
            for dz in (0, 1):
                wz = fz if dz else 1 - fz
                out += wx * wy * wz * table[(ix + dx) & 63, (iy + dy) & 63, (iz + dz) & 63]
    return out


def fbm3(pos: np.ndarray, scale: float, seed: int, octaves: int = 3) -> np.ndarray:
    """Value noise of a few octaves over points (n, 3), in 0..1."""
    out, amp, total = np.zeros(len(pos)), 1.0, 0.0
    for k in range(octaves):
        s = scale * 2 ** k
        out += amp * vnoise3(pos[:, 0] * s, pos[:, 1] * s, pos[:, 2] * s, seed + 31 * k)
        total += amp
        amp *= 0.5
    return out / total


def ridges(u: np.ndarray, v: np.ndarray, scale: float, seed: int) -> np.ndarray:
    """Thin wandering lines, 1 on a line: where two noises cross their middle."""
    a = M.fbm(u * scale, v * scale, seed, 3) - 0.5
    return M.smooth(0.022, 0.0, np.abs(a))


# ---------------------------------------------------------------- the painters
def paint_plaster(u, v, mat, seed, p):
    base = M.lit(mat.id)
    col = M.field(base, u.shape)
    stain = M.fbm(u * 1.3, v * 1.3, seed, 4) - 0.5
    trowel = M.fbm(u * 3.0, v * 14.0, seed + 3, 3) - 0.5
    speck = M.vnoise(u * 90.0, v * 90.0, seed + 5) - 0.5
    col = col * (1.0 + 0.16 * stain + 0.05 * trowel + 0.03 * speck)[..., None]
    # Warm where it is stained, cool where it is clean.
    col = col + stain[..., None] * np.array((0.035, 0.012, -0.03))
    crack = ridges(u, v, 2.2, seed + 7) * M.smooth(0.45, 0.7, M.fbm(u * 0.9, v * 0.9, seed + 8, 2))
    col = col * (1.0 - 0.3 * crack)[..., None]
    if p.get("under"):
        gone = M.smooth(0.62, 0.7, M.fbm(u * 2.4, v * 2.4, seed + 11, 4)
                        + 0.35 * (p.get("patches", 0.3) - 0.5))
        under = M.lit(p["under"]) * (0.9 + 0.2 * M.fbm(u * 9.0, v * 9.0, seed + 12, 3))[..., None]
        rim = M.smooth(0.56, 0.62, M.fbm(u * 2.4, v * 2.4, seed + 11, 4)
                       + 0.35 * (p.get("patches", 0.3) - 0.5)) - gone
        col = col * (1.0 - 0.12 * rim)[..., None]
        col = M.blend(col, under, gone)
    return col


def paint_slate(u, v, mat, seed, p):
    base = M.lit(mat.id)
    layer = M.fbm(u * 3.0, v * 70.0, seed, 3) - 0.5
    cloud = M.fbm(u * 5.0, v * 5.0, seed + 2, 3) - 0.5
    col = M.field(base, u.shape) * (1.0 + 0.14 * layer + 0.2 * cloud)[..., None]
    chip = M.smooth(0.7, 0.8, M.fbm(u * 22.0, v * 22.0, seed + 4, 2))
    col = M.blend(col, base * 1.25 + 0.03, 0.35 * chip)
    if p.get("lichen"):
        f = M.fbm(u * 7.0, v * 7.0, seed + 6, 4) + 0.5 * (p.get("lichen_amount", 0.3) - 0.5)
        dots = M.smooth(0.6, 0.68, f) * (0.6 + 0.4 * M.vnoise(u * 60.0, v * 60.0, seed + 7))
        col = M.blend(col, M.lit(p["lichen"]), 0.75 * dots)
    return col


def paint_rock(u, v, mat, seed, p):
    base = M.lit(mat.id)
    light = M.lit(p["light"]) if p.get("light") else base * 1.16
    dark = M.lit(p["dark"]) if p.get("dark") else base * 0.8
    warp = (M.fbm(u * 1.5, v * 1.5, seed, 3) - 0.5) * 0.5
    bands = M.fbm(u * 0.8, (v + warp) * p.get("bands", 9.0), seed + 1, 3)
    mott = M.fbm(u * 6.0, v * 6.0, seed + 2, 4)
    col = M.blend(M.field(dark, u.shape), light, M.smooth(0.25, 0.75, 0.55 * bands + 0.45 * mott))
    speck = M.vnoise(u * 80.0, v * 80.0, seed + 4) - 0.5
    col = col * (1.0 + 0.07 * speck)[..., None]
    crack = ridges(u, v + warp, 3.0, seed + 5)
    return col * (1.0 - 0.28 * crack)[..., None]


def paint_cloth(u, v, mat, seed, p):
    base = M.lit(mat.id)
    k = p.get("weave", 220.0)
    weave = 0.5 * np.sin(u * k * TAU) * np.sin(v * k * TAU)
    stain = M.fbm(u * 2.2, v * 2.2, seed, 4) - 0.5
    fold = M.fbm(u * 1.2, v * 6.0, seed + 3, 3) - 0.5
    col = M.field(base, u.shape) * (1.0 + 0.05 * weave + 0.2 * stain + 0.1 * fold)[..., None]
    return col + stain[..., None] * np.array((0.02, 0.01, -0.02))


def paint_leaf(u, v, mat, seed, p):
    base = M.lit(mat.id)
    vein = M.lit(p["vein"]) if p.get("vein") else base * 1.3
    wave = M.fbm(u * 6.0, v * 30.0, seed, 3) - 0.5
    col = M.field(base, u.shape) * (1.0 + 0.3 * wave)[..., None]
    lines = M.smooth(0.72, 0.9, M.fbm(u * 3.0, v * 160.0, seed + 2, 2))
    col = M.blend(col, vein, 0.45 * lines)
    blot = M.smooth(0.6, 0.8, M.fbm(u * 9.0, v * 9.0, seed + 4, 3))
    return col * (1.0 - 0.22 * blot)[..., None]


def paint_thatch(u, v, mat, seed, p):
    base = M.lit(mat.id)
    wob = (M.fbm(u * 2.0, v * 5.0, seed, 3) - 0.5) * 0.05
    stalk = M.fbm(u * 5.0, (v + wob) * 150.0, seed + 1, 3)
    tuft = M.fbm(u * 9.0, (v + wob) * 30.0, seed + 2, 3) - 0.5
    col = M.field(base, u.shape) * (1.0 + 0.32 * (stalk - 0.5) + 0.22 * tuft)[..., None]
    dark = M.smooth(0.66, 0.8, stalk)
    col = col * (1.0 - 0.25 * dark)[..., None]
    pale = M.smooth(0.3, 0.16, stalk)
    return M.blend(col, base * 1.22 + 0.04, 0.5 * pale)


def paint_painted(u, v, mat, seed, p):
    base = M.lit(mat.id)
    grain = M.fbm(u * 2.0, v * 60.0, seed, 3) - 0.5
    cloud = M.fbm(u * 3.0, v * 3.0, seed + 1, 4) - 0.5
    col = M.field(base, u.shape) * (1.0 + 0.1 * grain + 0.16 * cloud)[..., None]
    if p.get("under"):
        f = M.fbm(u * 5.0, v * 16.0, seed + 3, 4) + 0.4 * (p.get("thin", 0.3) - 0.5)
        thin = M.smooth(0.6, 0.7, f)
        under = M.lit(p["under"]) * (1.0 + 0.3 * grain)[..., None]
        col = M.blend(col, under, 0.85 * thin)
    return col


def paint_ember(u, v, mat, seed, p):
    base = M.lit(mat.id)
    flick = M.fbm(u * 14.0, v * 14.0, seed, 3)
    col = M.field(base, u.shape)
    if p.get("bright"):
        col = M.blend(col, M.lit(p["bright"]), M.smooth(0.35, 0.8, flick))
    return col * (0.92 + 0.16 * flick)[..., None]


PAINTERS = {"plaster": paint_plaster, "slate": paint_slate, "rock": paint_rock,
            "cloth": paint_cloth, "leaf": paint_leaf, "thatch": paint_thatch,
            "painted": paint_painted, "ember": paint_ember}
M.PAINTERS.update(PAINTERS)


# ---------------------------------------------------------------- the weathering
# How strongly each kind of surface takes each layer; a material's own "bake" params win.
#   tone    how far one part's tone is from the next (times the material's spread)
#   ao      shade in joints and corners
#   wear    light on worn edges; wear_w its width in metres
#   grime   dirt gathered in the joints
#   streak  rain marks down upright faces
#   damp    the dark foot of things standing on wet ground
#   sky     lighter faces turned up, darker turned down
LOOKS = {
    "wood": dict(tone=1.6, ao=0.5, wear=0.42, wear_w=0.016, grime=0.45, streak=0.3, damp=0.55,
                 sky=0.09),
    "stone": dict(tone=1.5, ao=0.5, wear=0.38, wear_w=0.03, grime=0.5, streak=0.25, damp=0.6,
                  sky=0.08),
    "rock": dict(tone=1.4, ao=0.5, wear=0.36, wear_w=0.035, grime=0.4, streak=0.1, damp=0.7,
                 sky=0.1),
    "plaster": dict(tone=0.6, ao=0.42, wear=0.12, wear_w=0.02, grime=0.7, streak=0.55, damp=0.8,
                    sky=0.05),
    "slate": dict(tone=2.2, ao=0.45, wear=0.4, wear_w=0.014, grime=0.3, streak=0.2, damp=0.0,
                  sky=0.06),
    "metal": dict(tone=0.8, ao=0.5, wear=0.8, wear_w=0.011, grime=0.5, streak=0.12, damp=0.3,
                  sky=0.1),
    "copper": dict(tone=0.8, ao=0.5, wear=0.5, wear_w=0.011, grime=0.4, streak=0.1, damp=0.3,
                   sky=0.1),
    "cloth": dict(tone=0.8, ao=0.45, wear=0.15, wear_w=0.02, grime=0.4, streak=0.2, damp=0.3,
                  sky=0.08),
    "rope": dict(tone=0.8, ao=0.45, wear=0.1, wear_w=0.01, grime=0.3, streak=0.0, damp=0.3,
                 sky=0.08),
    "leaf": dict(tone=1.2, ao=0.35, wear=0.25, wear_w=0.012, grime=0.0, streak=0.0, damp=0.0,
                 sky=0.1),
    "thatch": dict(tone=1.0, ao=0.5, wear=0.25, wear_w=0.03, grime=0.5, streak=0.3, damp=0.0,
                   sky=0.08),
    "straw": dict(tone=1.0, ao=0.5, wear=0.25, wear_w=0.03, grime=0.5, streak=0.3, damp=0.0,
                  sky=0.08),
    "painted": dict(tone=1.2, ao=0.5, wear=0.55, wear_w=0.016, grime=0.45, streak=0.3, damp=0.5,
                    sky=0.09),
    "flat": dict(tone=1.0, ao=0.45, wear=0.25, wear_w=0.014, grime=0.3, streak=0.0, damp=0.2,
                 sky=0.08),
}
LOOKS["rings"] = dict(LOOKS["wood"], streak=0.0)
LOOKS["shell"] = LOOKS["flat"]
LOOKS["coal"] = dict(LOOKS["flat"], wear=0.0)
# Glowing things are painted as they are: light does not weather.
BARE = dict(tone=0.0, ao=0.0, wear=0.0, wear_w=0.01, grime=0.0, streak=0.0, damp=0.0, sky=0.0)
LOOKS["glow"] = BARE
LOOKS["ember"] = BARE

SHADOW = np.array((0.74, 0.78, 0.96))  # shade leans to blue
DIRT = np.array((0.62, 0.55, 0.46))
ALGAE = np.array((0.78, 0.92, 0.74))


def look_of(mat) -> dict:
    look = dict(LOOKS.get(mat.paint, LOOKS["flat"]))
    if mat.glow:
        look = dict(BARE)
    look.update(mat.params.get("bake", {}))
    return look


def weather(col: np.ndarray, mat, look: dict, t: dict, seed: int) -> np.ndarray:
    """The painter's colours `col` (n, 3) of one material's texels, weathered. `t` holds the
    texels' arrays: pos (n, 3) on the model, nrm (n, 3), occ (0 open to 1 shut in), edge
    (metres to the nearest outer edge of the part, inf when none), tone (-1 to 1, one a part),
    low (metres above the ground)."""
    pos, nrm, occ = t["pos"], t["nrm"], t["occ"]
    spread = min(max(mat.spread, 0.03), 0.12)
    # The picture's colour is the material's lightest (rgb * (1 + spread)): back to its middle.
    col = col / (1.0 + mat.spread)
    col = col * (1.0 + look["tone"] * spread * t["tone"])[:, None]
    # A warmer or cooler cast a part, a little.
    col = col + (t["tone2"] * look["tone"] * spread * 0.25)[:, None] * np.array((0.6, 0.1, -0.7))
    if look["sky"]:
        col = col * (1.0 + look["sky"] * nrm[:, 2])[:, None]
    if look["streak"]:
        upright = M.smooth(0.75, 0.35, np.abs(nrm[:, 2]))
        along = pos[:, 0] * nrm[:, 1] - pos[:, 1] * nrm[:, 0]
        s = M.fbm(along * 22.0, pos[:, 2] * 1.4, seed + 41, 3)
        dark = M.smooth(0.56, 0.78, s) * upright
        pale = M.smooth(0.42, 0.24, s) * upright
        col = col * (1.0 - 0.16 * look["streak"] * dark)[:, None]
        col = col * (1.0 + 0.1 * look["streak"] * pale)[:, None]
    if look["wear"]:
        n1 = fbm3(pos, 34.0, seed + 43, 2)
        width = look["wear_w"] * (0.55 + 0.9 * n1)
        w = M.smooth(1.0, 0.0, t["edge"] / np.maximum(width, 1e-6)) * (1.0 - 0.8 * occ)
        w = w * (0.45 + 0.75 * fbm3(pos, 11.0, seed + 44, 2))
        if look.get("wear_to"):
            to = M.lit(look["wear_to"])[None, :] * (0.9 + 0.2 * n1)[:, None]
        else:
            grey = col.mean(axis=1, keepdims=True)
            to = (col * 0.8 + grey * 0.2) * 1.32 + 0.05
        col = col + (to - col) * (np.clip(w, 0, 1) * look["wear"])[:, None]
    if look["ao"]:
        o = M.smooth(0.03, 0.9, occ)
        col = col * (1.0 - look["ao"] * o)[:, None]
        col = col * (1.0 + (SHADOW - 1.0)[None, :] * (0.7 * o)[:, None])
    if look["grime"]:
        g = M.smooth(0.25, 0.8, occ + 0.35 * (fbm3(pos, 9.0, seed + 47, 3) - 0.5))
        col = col * (1.0 + (DIRT - 1.0)[None, :] * (look["grime"] * 0.6 * g)[:, None])
    if look["damp"]:
        edge = t["low"] + 0.12 * (fbm3(pos, 6.0, seed + 51, 3) - 0.5)
        d = M.smooth(look.get("damp_h", 0.22), 0.0, edge) * look["damp"]
        col = col * (1.0 - 0.3 * d)[:, None]
        col = col * (1.0 + (ALGAE - 1.0)[None, :] * (0.5 * d)[:, None])
    if look.get("moss"):
        # Moss where water stands: on faces turned up, in corners, low down.
        # moss_up and moss_low weigh faces turned up and the height (a hull's weed grows low
        # on its sides, not on its planks' tops).
        f = (look.get("moss_up", 0.42) * M.smooth(0.2, 1.0, nrm[:, 2]) + 0.4 * occ
             + look.get("moss_low", 0.3) * M.smooth(look.get("moss_h", 0.5), 0.0, t["low"])
             + 0.55 * (fbm3(pos, look.get("moss_scale", 3.0), seed + 53, 4) - 0.5)
             + look.get("moss_amount", 0.0))
        fine = fbm3(pos, 40.0, seed + 54, 2) - 0.5
        # Moss keeps the shade of what it grows on: it is painted over the weathered stone.
        lum = (col.mean(axis=1) / max(float(np.mean(mat.rgb)), 1e-6))[:, None]
        moss = np.array(M.CATALOGUE[look["moss"]].rgb)[None, :] * lum * (1.0 + 0.3 * fine)[:, None]
        if look.get("moss_thin"):
            thin = np.array(M.CATALOGUE[look["moss_thin"]].rgb)[None, :] * lum
            col = col + (thin - col) * (0.6 * M.smooth(0.5, 0.6, f + 0.08 * fine))[:, None]
        col = col + (moss - col) * (0.85 * M.smooth(0.62, 0.7, f + 0.1 * fine))[:, None]
    return col


def lamplight(col: np.ndarray, pos: np.ndarray, nrm: np.ndarray, lamps: list,
              reach: float, strength: float) -> np.ndarray:
    """The warm light of each glowing face on the texels near it: lamps is a list of
    (middle (3,), normal (3,), area, colour (3,))."""
    if not lamps or strength <= 0.0:
        return col
    add = np.zeros_like(col)
    for mid, _n, area, colour in lamps:
        d = mid[None, :] - pos
        dist = np.sqrt((d * d).sum(axis=1)) + 1e-6
        facing = np.clip((d * nrm).sum(axis=1) / dist, 0.0, 1.0)
        fall = M.smooth(reach, 0.0, dist) ** 2
        add += (fall * (0.35 + 0.65 * facing) * min(1.0, area * 60.0))[:, None] * colour[None, :]
    add = np.minimum(add, 1.0)
    # Light adds its colour and lifts what it falls on.
    return col * (1.0 + 0.5 * strength * add) + 0.22 * strength * add
