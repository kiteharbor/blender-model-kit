"""A market stall, built from parts. Run with Blender 5.2 from the kit's root:

  blender -b --factory-startup --python examples/market/stall.py -- [--look texels | atlas]
      [--out <file.glb>]

Four posts carry a striped cloth awning that slopes to the front, its edge cut in flaps; a
counter of planks stands between the front posts with sacks, pots, mugs and a heap of fruit
on it; crates and a barrel wait beside it, and a lantern hangs under the awning's front beam.
Metres; Blender's axes (Z up), the front towards -Y; the origin on the ground under the
stall's middle.

Parts (a stall is looked at from the front and a little above):

| part | what it is and why | decision | material |
| --- | --- | --- | --- |
| posts | four square posts, the back ones taller so the awning sheds rain | keep | wood_post |
| beams | a beam along the front and the back posts' tops, two along the sides | keep | wood_beam |
| awning | cloth strips from back to front, red and cream in turn | keep | cloth_red, cloth_cream |
| flaps | the awning's edge over the front, a flap a strip | keep | cloth_red, cloth_cream |
| counter | a front of boards, two sides, a top of planks | keep | wood_grey, wood_plank |
| fruit | apples and pears in a heap on a board on the counter | keep | apple, pear, wood_plank |
| goods | sacks, a pot and mugs on the counter: the shared props | keep | sacking, iron_pot, tin |
| crates, barrel | the shared props on the ground, a crate on a crate | keep | wood_crate |
| lantern | the shared prop under the front beam; it glows and lights the counter | keep | brass |
| the counter's inside | nobody sees it under its top | drop | |
"""
import math
import os
import random
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from mathutils import Matrix, Vector  # noqa: E402

import common as C  # noqa: E402
import builder as K  # noqa: E402
import props as P  # noqa: E402

IDS = ["wood_post", "wood_beam", "wood_plank", "wood_grey", "cloth_red", "cloth_cream", "apple",
       "pear", "sacking", "rope", "iron_pot", "iron", "tin", "wood_crate", "wood_crate_edge",
       "wood_barrel", "wood_barrel_lid", "brass", "glass_warm"]

HALF_W, HALF_D = 0.95, 0.5  # the posts' middles
POST_W = 0.09
FRONT_TOP, BACK_TOP = 1.85, 2.2
BEAM = 0.08
COUNTER_TOP = 0.92
STRIPS = 9
FLAP = 0.17


def awning_z(y: float) -> float:
    """The height of the awning's underside over a point between the front and back beams."""
    t = (y + HALF_D) / (2 * HALF_D)
    return FRONT_TOP + BEAM + t * (BACK_TOP - FRONT_TOP)


def build_frame(b: K.Builder) -> None:
    for x in (-HALF_W, HALF_W):
        for y, top in ((-HALF_D, FRONT_TOP), (HALF_D, BACK_TOP)):
            b.box(Vector((x, y, top / 2)), Vector((POST_W, POST_W, top)), "wood_post")
    for y, top in ((-HALF_D, FRONT_TOP), (HALF_D, BACK_TOP)):
        b.box(Vector((0.0, y, top + BEAM / 2)), Vector((2 * HALF_W + 0.24, BEAM, BEAM)),
              "wood_beam")
    # The side beams run up the slope, resting on both beams.
    rise = BACK_TOP - FRONT_TOP
    pitch = math.atan2(rise, 2 * HALF_D)
    length = math.hypot(rise, 2 * HALF_D) + 0.1
    for x in (-HALF_W, HALF_W):
        # Under the cloth where it sags most.
        mid = Vector((x, 0.0, (FRONT_TOP + BACK_TOP) / 2 + BEAM / 2 - 0.04))
        b.box(mid, Vector((BEAM * 0.8, length, BEAM)), "wood_beam",
              Matrix.Rotation(pitch, 3, "X"))


def build_awning(b: K.Builder) -> None:
    """Strips of cloth from the back beam to past the front one, a little apart in height so
    that no two lie in one plane, and a flap hanging from each strip's front end."""
    width = (2 * HALF_W + 0.3) / STRIPS
    y0, y1 = HALF_D + 0.12, -HALF_D - 0.1
    for i in range(STRIPS):
        name = "cloth_red" if i % 2 == 0 else "cloth_cream"
        x0 = -HALF_W - 0.15 + i * width
        x1 = x0 + width
        lift = 0.003 + 0.002 * (i % 2)
        # The cloth lies on the back and front beams, sags a little between them and droops
        # a little past them.
        ys = [y0, HALF_D, 0.0, -HALF_D, y1]
        zs = [awning_z(y0) - 0.02, awning_z(HALF_D), awning_z(0.0) - 0.035, awning_z(-HALF_D),
              awning_z(y1) - 0.015]
        verts, faces = [], []
        for y, z in zip(ys, zs):
            for x in (x0, x1):
                verts += [Vector((x, y, z + lift)), Vector((x, y, z + lift + 0.006))]
        # Rows of four: (x0 bottom, x0 top, x1 bottom, x1 top); a closed thin sheet.
        rows = len(ys)
        for r in range(rows - 1):
            a, c = 4 * r, 4 * (r + 1)
            faces += [(a + 1, a + 3, c + 3, c + 1), (a, c, c + 2, a + 2),
                      (a, a + 1, c + 1, c), (a + 2, c + 2, c + 3, a + 3)]
        e = 4 * (rows - 1)
        faces += [(0, 2, 3, 1), (e, e + 1, e + 3, e + 2)]
        b.add(verts, faces, name)
        z1 = zs[-1] + lift
        # The flap: down from the strip's front end, its foot cut in a point.
        top = z1 + 0.003
        mid = (x0 + x1) / 2
        flap = [Vector((x0, y1, top)), Vector((x1, y1, top)), Vector((x1, y1, top - FLAP)),
                Vector((mid, y1, top - FLAP - 0.06)), Vector((x0, y1, top - FLAP))]
        back = [v + Vector((0.0, 0.006, 0.0)) for v in flap]
        n = len(flap)
        faces = [tuple(range(n)), tuple(reversed(range(n, 2 * n)))]
        faces += [(k, n + k, n + (k + 1) % n, (k + 1) % n) for k in range(n)]
        b.add(flap + back, faces, name)


def build_counter(b: K.Builder) -> None:
    front_y = -HALF_D + POST_W / 2 + 0.02
    width = 2 * HALF_W - POST_W
    # The front: upright boards side by side, each a hair apart.
    n = 9
    bw = width / n
    for i in range(n):
        x = -width / 2 + (i + 0.5) * bw
        h = COUNTER_TOP - 0.04 + random.uniform(-0.01, 0.0)
        b.box(Vector((x, front_y, h / 2)), Vector((bw - 0.006, 0.03, h)), "wood_grey")
    for x in (-width / 2 + 0.015, width / 2 - 0.015):
        b.box(Vector((x, front_y + 0.25, (COUNTER_TOP - 0.04) / 2)),
              Vector((0.03, 0.5, COUNTER_TOP - 0.04)), "wood_grey")
    # The top: planks along the counter, a gap between them, overhanging the front.
    planks = 4
    depth = 0.58
    pw = depth / planks
    for k in range(planks):
        y = front_y - 0.04 + (k + 0.5) * pw
        b.box(Vector((0.0, y, COUNTER_TOP - 0.02)), Vector((width + 0.06, pw - 0.008, 0.04)),
              "wood_plank")


def build_fruit(b: K.Builder, at: Vector) -> None:
    """A board on the counter and a heap of round fruit on it, each fruit resting on the
    board or on two below it."""
    b.box(at + Vector((0.0, 0.0, 0.01)), Vector((0.42, 0.3, 0.02)), "wood_plank")
    r = 0.04
    spots = [(x, y, 0) for x in (-0.13, -0.045, 0.04, 0.125) for y in (-0.08, 0.0, 0.08)]
    spots += [(x, y, 1) for x in (-0.09, -0.005, 0.08) for y in (-0.04, 0.04)]
    spots += [(x, 0.0, 2) for x in (-0.045, 0.04)]
    for x, y, level in spots:
        name = "apple" if random.random() < 0.6 else "pear"
        c = at + Vector((x + random.uniform(-0.005, 0.005), y, 0.02 + r + level * r * 1.45))
        rr = r * random.uniform(0.92, 1.05)
        profile = [(0.0, -rr), (rr * 0.7, -rr * 0.75), (rr, 0.0), (rr * 0.72, rr * 0.72),
                   (0.0, rr * (1.1 if name == "pear" else 0.95))]
        b.ring(8, profile, name, turn=random.uniform(0, 1),
               matrix=Matrix.Translation(c))


def main() -> None:
    random.seed(23)
    C.start(IDS)
    frame, awning, counter, props = K.Builder(), K.Builder(), K.Builder(), K.Builder()
    build_frame(frame)
    build_awning(awning)
    build_counter(counter)
    top = Vector((0.0, -HALF_D + 0.3, COUNTER_TOP))
    build_fruit(counter, top + Vector((-0.45, -0.02, 0.0)))
    P.sack(props, top + Vector((0.42, 0.1, 0.0)), 0.36, turn=0.3)
    P.sack(props, top + Vector((0.68, 0.04, 0.0)), 0.3, turn=1.4)
    P.pot(props, top + Vector((0.05, 0.04, 0.0)), 0.18)
    for k, x in enumerate((0.2, 0.26, 0.32)):
        P.mug(props, top + Vector((x - 0.05, -0.12 + 0.03 * k, 0.0)), 0.1, turn=k)
    P.crate(props, Vector((HALF_W + 0.42, -0.15, 0.0)), 0.42, turn=0.15)
    P.crate(props, Vector((HALF_W + 0.42, -0.15, 0.42)), 0.36, turn=-0.1, brace=True)
    P.barrel(props, Vector((-HALF_W - 0.42, 0.05, 0.0)), 0.75, turn=0.5)
    P.rope_coil(props, Vector((-HALF_W - 0.4, -0.5, 0.0)), 0.16)
    P.hand_lantern(props, Vector((0.25, -HALF_D, FRONT_TOP)), 0.26, hang=True)
    C.finish("Stall", {"Frame": frame, "Awning": awning, "Counter": counter, "Props": props},
             size=1024, lamp=0.9)


if __name__ == "__main__":
    main()
