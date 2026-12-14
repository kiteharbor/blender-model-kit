"""A shared kit of small props for models written in code: functions that place a barrel, a
crate, a sack, a coil of rope, a hand lantern, a bollard, a mug or a pot into a builder at a
spot and a size, in catalogue materials. A building places props; it never draws them again.
Nothing here names a game; Blender 5.2, not run by itself.

API (import props as P, with the kit's blender/ folder on sys.path)

  Every function is   P.<prop>(b, at, size, turn=0.0, **materials)
    b        a builder: anything with add(verts, faces, name, names=None, per_face=False), as
             materials.py describes (the game's own Builder class)
    at       a Vector, the point on the floor under the prop's middle (its foot stands on it)
    size     its height in metres (for the coil of rope: its outer radius)
    turn     a turn round the vertical, in radians
    materials  catalogue IDs for its parts, each with a default; the IDs must be in
             materials.use() before the prop is placed

  P.barrel(b, at, 0.9, wood="wood_barrel", lid="wood_barrel_lid", hoop="iron")
  P.crate(b, at, 0.5, wood="wood_crate", edge="wood_crate_edge", brace=False)
                 (brace=True nails a diagonal board across each of its four sides)
  P.sack(b, at, 0.6, cloth="sacking", cord="rope")
  P.rope_coil(b, at, 0.25, rope="rope", turns=3)
  P.hand_lantern(b, at, 0.35, metal="brass", glass="glass_warm", dark="iron")
                 (hangs from its ring when `at` is the ring's top and hang=True)
  P.bollard(b, at, 0.5, metal="iron_rusty")
  P.mug(b, at, 0.12, body="tin")
  P.pot(b, at, 0.3, body="iron_pot", rim="iron")
  P.PROPS    name -> function, for a catalogue page or a sweep
  P.IDS      every default material ID the props use

Each part rests on or touches the next, so a prop passes check_model.py's floating test by
itself; its foot is on `at`. Shapes are low poly for a phone: a barrel about 300 triangles, a
mug about 120.
"""
import math
import random

from mathutils import Matrix, Vector

TAU = 2 * math.pi


# ---------------------------------------------------------------- shapes
def place(at: Vector, turn: float):
    rot = Matrix.Rotation(turn, 3, "Z")
    return lambda p: at + rot @ Vector(p)


def lathe(b, put, profile: list, sides: int, name: str, names: list | None = None,
          cap_top: bool = True, cap_bottom: bool = True, per_face: bool = False,
          wobble: float = 0.0, phase: float = 0.0) -> None:
    """A solid of revolution through (radius, height) points, bottom up; `names` a material per
    band between two points; `wobble` pushes each point in and out a little (a lumpy sack)."""
    verts = []
    for k, (r, z) in enumerate(profile):
        for s in range(sides):
            a = phase + s * TAU / sides
            rr = r * (1 + (random.uniform(-wobble, wobble) if wobble and 0 < k < len(profile) - 1
                           else 0.0))
            verts.append(put((rr * math.cos(a), rr * math.sin(a), z)))
    faces, fn = [], []
    for k in range(len(profile) - 1):
        for s in range(sides):
            a, c = k * sides + s, k * sides + (s + 1) % sides
            faces.append((a, c, c + sides, a + sides))
            fn.append(names[k] if names else name)
    if cap_bottom and profile[0][0] > 0:
        faces.append(tuple(reversed(range(sides))))
        fn.append(fn[0])
    if cap_top and profile[-1][0] > 0:
        top = (len(profile) - 1) * sides
        faces.append(tuple(range(top, top + sides)))
        fn.append(fn[-1])
    b.add(verts, faces, name, fn, per_face=per_face)


def box(b, put, centre: tuple, size: tuple, name: str) -> None:
    cx, cy, cz = centre
    hx, hy, hz = (s / 2 for s in size)
    verts = [put((cx + sx * hx, cy + sy * hy, cz + sz * hz))
             for sz in (-1, 1) for sy in (-1, 1) for sx in (-1, 1)]
    faces = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]
    b.add(verts, faces, name)


def ring(b, put, centre: tuple, axis: str, radius: float, thick: float, name: str,
         sides: int = 10, around: int = 6, arc: float = TAU, start: float = 0.0) -> None:
    """A tube bent round a circle (a hoop, a handle, a lantern's ring): `axis` "z" lies flat,
    "x" or "y" stands up facing that way; `arc` less than a full turn leaves it open."""
    full = arc >= TAU - 1e-6
    n = sides if full else sides + 1
    cx, cy, cz = centre
    verts = []
    for i in range(n):
        a = start + arc * i / sides
        ca, sa = math.cos(a), math.sin(a)
        for j in range(around):
            t = TAU * j / around
            r = radius + thick * math.cos(t)
            h = thick * math.sin(t)
            if axis == "z":
                p = (cx + r * ca, cy + r * sa, cz + h)
            elif axis == "x":
                p = (cx + h, cy + r * ca, cz + r * sa)
            else:
                p = (cx + r * ca, cy + h, cz + r * sa)
            verts.append(put(p))
    faces = []
    for i in range(sides if full else sides):
        i2 = (i + 1) % n
        for j in range(around):
            j2 = (j + 1) % around
            faces.append((i * around + j, i2 * around + j, i2 * around + j2, i * around + j2))
    if not full:
        faces.append(tuple(reversed(range(around))))
        faces.append(tuple(range(sides * around, sides * around + around)))
    b.add(verts, faces, name)


# ---------------------------------------------------------------- the props
def barrel(b, at: Vector, size: float = 0.9, turn: float = 0.0, wood: str = "wood_barrel",
           lid: str = "wood_barrel_lid", hoop: str = "iron") -> None:
    """Staves bulging to a belly, a sunk lid, two hoops near each end. A hoop is a band whose
    inner edges lie on the staves (it touches them) and whose face stands out from them."""
    put = place(at, turn)
    h, r = size, size * 0.34
    prof = [(r * 0.86, 0.0), (r * 0.95, h * 0.2), (r, h * 0.5), (r * 0.95, h * 0.8),
            (r * 0.86, h)]
    sides = 14
    phase = random.uniform(0, 1)
    lathe(b, put, prof, sides, wood, cap_top=False, per_face=True, phase=phase)
    # The lid, sunk a little inside the rim, and the rim's inner wall down to it.
    lathe(b, put, [(r * 0.86, h), (r * 0.8, h), (r * 0.8, h - 0.03 * size)], sides, wood,
          cap_top=False, cap_bottom=False)
    lathe(b, put, [(r * 0.8, h - 0.03 * size), (0.0, h - 0.03 * size)], sides, lid,
          cap_top=False, cap_bottom=False)
    for z in (0.1, 0.3, 0.7, 0.9):
        z0, z1 = h * z - 0.025 * size, h * z + 0.025 * size
        r0, r1 = radius_at(prof, z0), radius_at(prof, z1)
        t = 0.006 * size
        # Under, outside and over the band; on the staves' own corners (the same sides and
        # phase), so its inner edges lie on them. Open on the inside, which the staves hide.
        lathe(b, put, [(r0, z0), (r0 + t, z0), (r1 + t, z1), (r1, z1)], sides, hoop,
              cap_top=False, cap_bottom=False, phase=phase)


def radius_at(profile: list, z: float) -> float:
    """A lathe profile's radius at height z (straight between its points)."""
    for (r0, z0), (r1, z1) in zip(profile, profile[1:]):
        if z0 <= z <= z1:
            return r0 + (r1 - r0) * (z - z0) / max(z1 - z0, 1e-9)
    return profile[-1][0]


def crate(b, at: Vector, size: float = 0.5, turn: float = 0.0, wood: str = "wood_crate",
          edge: str = "wood_crate_edge", brace: bool = False) -> None:
    """A box of boards with a frame of battens on its edges; with `brace`, a board nailed
    corner to corner across each of its four sides, its ends under the battens."""
    put = place(at, turn)
    s, t = size, size * 0.09
    box(b, put, (0, 0, s / 2), (s - t, s - t, s - t * 0.5), wood)
    for sx in (-1, 1):
        for sy in (-1, 1):
            box(b, put, (sx * (s - t) / 2, sy * (s - t) / 2, s / 2), (t, t, s), edge)
    for z in (t / 2, s - t / 2):
        for sy in (-1, 1):
            box(b, put, (0, sy * (s - t) / 2, z), (s - t * 1.02, t, t), edge)
        for sx in (-1, 1):
            box(b, put, (sx * (s - t) / 2, 0, z), (t, s - t * 1.02, t), edge)
    if brace:
        # On the box's face, thinner than the battens stand out, from the middle of one
        # corner's battens to the opposite one's; each side slants the other way round.
        length = (s - t) * math.sqrt(2)
        for k in range(4):
            a = k * TAU / 4
            out = Vector((math.cos(a), math.sin(a), 0.0))
            side = Vector((-math.sin(a), math.cos(a), 0.0))
            slant = math.pi / 4 if k % 2 else -math.pi / 4
            along = side * math.cos(slant) + Vector((0, 0, 1)) * math.sin(slant)
            centre = out * ((s - t) / 2 + t * 0.2) + Vector((0, 0, s / 2))
            slab(b, put, centre, along, out, length, t * 0.9, t * 0.4, edge)


def slab(b, put, centre: Vector, along: Vector, out: Vector, length: float, width: float,
         thick: float, name: str) -> None:
    """A board: `length` along `along`, `thick` along `out`, `width` across both."""
    across = out.cross(along).normalized()
    verts = [put(centre + along * (sl * length / 2) + across * (sw * width / 2)
                 + out * (so * thick / 2))
             for so in (-1, 1) for sw in (-1, 1) for sl in (-1, 1)]
    # The corners in box()'s order (x along, y across, z out), so its faces face outward.
    faces = [(0, 2, 3, 1), (4, 5, 7, 6), (0, 1, 5, 4), (2, 6, 7, 3), (0, 4, 6, 2), (1, 3, 7, 5)]
    if along.cross(across).dot(out) < 0:
        faces = [tuple(reversed(f)) for f in faces]
    b.add(verts, faces, name)


def sack(b, at: Vector, size: float = 0.6, turn: float = 0.0, cloth: str = "sacking",
         cord: str = "rope") -> None:
    """A soft sack sagging on the floor, its neck tied with a cord and a crumpled tuft."""
    put = place(at, turn)
    h, r = size, size * 0.42
    prof = [(r * 0.55, 0.0), (r * 0.92, h * 0.08), (r, h * 0.28), (r * 0.9, h * 0.5),
            (r * 0.55, h * 0.7), (r * 0.26, h * 0.8)]
    lathe(b, put, prof, 12, cloth, per_face=False, wobble=0.06, cap_top=True)
    ring(b, put, (0, 0, h * 0.8), "z", r * 0.27, size * 0.025, cord, sides=10, around=5)
    lathe(b, put, [(r * 0.22, h * 0.8), (r * 0.36, h * 0.92), (r * 0.18, h)], 7, cloth,
          wobble=0.15)


def rope_coil(b, at: Vector, size: float = 0.25, turn: float = 0.0, rope: str = "rope",
              turns: int = 3) -> None:
    """Turns of rope lying on one another, each a little smaller, the end trailing off."""
    put = place(at, turn)
    t = size * 0.11
    for k in range(turns):
        rr = size - t - k * t * 0.7
        ring(b, put, (0, 0, t + k * t * 1.7), "z", rr, t, rope, sides=14, around=6)
    # The end, lying on the floor against the lowest turn.
    ring(b, put, (size + size * 0.4 - t, 0, t), "z", size * 0.4, t, rope, sides=6, around=6,
         arc=math.pi * 0.8, start=math.pi * 0.6)


def hand_lantern(b, at: Vector, size: float = 0.35, turn: float = 0.0, metal: str = "brass",
                 glass: str = "glass_warm", dark: str = "iron", hang: bool = False) -> None:
    """A hand lantern: a fount, a glass chimney glowing, a cap and a ring to carry or hang it
    by. With hang=True `at` is the top of its ring (a hook's tip), not its foot."""
    h, r = size, size * 0.24
    if hang:
        at = at - Vector((0, 0, h))
    put = place(at, turn)
    lathe(b, put, [(r, 0.0), (r, h * 0.2), (r * 0.8, h * 0.25)], 10, metal)
    lathe(b, put, [(r * 0.75, h * 0.25), (r * 0.82, h * 0.5), (r * 0.7, h * 0.7)], 10, glass)
    for s in range(4):
        a = s * TAU / 4 + TAU / 8
        x, y = math.cos(a) * r * 0.8, math.sin(a) * r * 0.8
        box(b, put, (x, y, h * 0.475), (h * 0.03, h * 0.03, h * 0.5), dark)
    lathe(b, put, [(r * 0.85, h * 0.7), (r * 0.6, h * 0.78), (r * 0.2, h * 0.84)], 10, metal)
    ring(b, put, (0, 0, h * 0.84 + h * 0.08), "y", h * 0.08, h * 0.018, dark, sides=10,
         around=5)


def bollard(b, at: Vector, size: float = 0.5, turn: float = 0.0,
            metal: str = "iron_rusty") -> None:
    """A mooring bollard: a squat post with a waist and a flared, rounded head."""
    put = place(at, turn)
    h, r = size, size * 0.3
    lathe(b, put, [(r * 1.25, 0.0), (r * 1.25, h * 0.08), (r, h * 0.12), (r * 0.85, h * 0.55),
                   (r * 1.1, h * 0.78), (r * 1.2, h * 0.88), (r * 0.9, h), (0.0, h)], 12, metal)


def mug(b, at: Vector, size: float = 0.12, turn: float = 0.0, body: str = "tin") -> None:
    """A mug: its wall with a lip and a floor inside, a handle on its side."""
    put = place(at, turn)
    h, r = size, size * 0.42
    lathe(b, put, [(r * 0.95, 0.0), (r, h * 0.1), (r, h), (r * 0.88, h), (r * 0.88, h * 0.1),
                   (0.0, h * 0.1)], 10, body, cap_top=False)
    ring(b, put, (r * 1.18, 0, h * 0.55), "y", h * 0.26, h * 0.05, body, sides=8, around=5,
         arc=math.pi * 1.2, start=-math.pi * 0.6)


def pot(b, at: Vector, size: float = 0.3, turn: float = 0.0, body: str = "iron_pot",
        rim: str = "iron") -> None:
    """A round-bellied pot on three stubby feet, a rolled rim and two lugs."""
    put = place(at, turn)
    h, r = size, size * 0.62
    foot = h * 0.08
    lathe(b, put, [(r * 0.5, foot), (r * 0.9, h * 0.3), (r, h * 0.55), (r * 0.85, h * 0.85),
                   (r * 0.8, h * 0.92), (r * 0.72, h * 0.92), (r * 0.72, h * 0.6),
                   (0.0, h * 0.6)], 14, body, cap_top=False)
    ring(b, put, (0, 0, h * 0.92), "z", r * 0.8, h * 0.035, rim, sides=14, around=5)
    for s in range(3):
        a = s * TAU / 3
        box(b, put, (math.cos(a) * r * 0.45, math.sin(a) * r * 0.45, foot / 2 + 0.002),
            (h * 0.09, h * 0.09, foot + 0.004), rim)
    for sx in (-1, 1):
        ring(b, put, (sx * r * 0.93, 0, h * 0.75), "x", h * 0.07, h * 0.022, rim, sides=8,
             around=5, arc=math.pi, start=0.0)


PROPS = {"barrel": barrel, "crate": crate, "sack": sack, "rope_coil": rope_coil,
         "hand_lantern": hand_lantern, "bollard": bollard, "mug": mug, "pot": pot}
IDS = ["wood_barrel", "wood_barrel_lid", "iron", "wood_crate", "wood_crate_edge", "sacking",
       "rope", "brass", "glass_warm", "iron_rusty", "tin", "iron_pot"]
