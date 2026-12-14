"""A village well, built from parts. Run with Blender 5.2 from the kit's root:

  blender -b --factory-startup --python examples/market/well.py -- [--look texels | atlas]
      [--out <file.glb>]

A round wall of stone blocks in staggered courses on a ring of flagstones, capped with wider
stones, dark water inside; two posts carry a beam, a ridge and a roof of red slates over a
windlass with its rope down to the water and a crank; a bucket and a coil of rope wait on the
cap, and a lantern hangs from a bracket on a post. Metres; Blender's axes (Z up), the crank on
+X, the front towards -Y; the origin on the ground under the well's middle.

Parts (a model is looked at from the front and a little above):

| part | what it is and why | decision | material |
| --- | --- | --- | --- |
| flagstones | a ring of slabs round the foot, so the well stands on something | keep | stone_flag |
| wall | blocks in four courses, staggered, a joint of mortar between them | keep | stone_block |
| mortar | a ring behind the blocks that shows in the joints | keep | mortar |
| cap | wider stones round the top, where a bucket is set down | keep | stone_cap |
| water | a dark disc a little under the cap | keep | water |
| posts | two square posts standing on the cap | keep | wood_post |
| beam, ridge | a beam on the posts, the ridge over it on two short king posts | keep | wood_beam |
| roof | slates in three courses a side, each course over the one below | keep | shingle_red |
| windlass | an axle between the posts, rope round it and down to the water | keep | rope |
| crank | an arm and a grip on the axle's end past the right post | keep | iron |
| bucket, coil | the shared props on the cap | keep | wood_barrel, rope |
| bracket | an iron arm out of the left post's front | keep | iron |
| lantern | the shared prop on the bracket; it glows and lights what is near | keep | brass |
| the inside of the wall under the water | nobody sees it | drop | |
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

IDS = ["stone_block", "stone_cap", "stone_flag", "mortar", "water", "wood_post", "wood_beam",
       "shingle_red", "rope", "rope_dark", "iron", "brass", "glass_warm", "wood_barrel",
       "wood_barrel_lid"]

R_IN, R_OUT = 0.56, 0.76  # the wall
FLAG_TOP = 0.06
COURSES = 4
COURSE_H = 0.17
WALL_TOP = FLAG_TOP + COURSES * COURSE_H
CAP_H = 0.07
CAP_TOP = WALL_TOP + CAP_H
WATER_Z = WALL_TOP - 0.28
POST_X = 0.64  # the posts' middles
POST_W = 0.1
BEAM_Z = 1.95
AXLE_Z = 1.3
AXLE_R = 0.055
LAMP_Z = 1.62  # the lantern's hook
JOINT = 0.008  # mortar between blocks


def arc_block(b: K.Builder, r0: float, r1: float, a0: float, a1: float, z0: float, z1: float,
              name: str, seg: int = 3) -> None:
    """A block of a round wall: between radii r0 and r1, angles a0 and a1, heights z0 and z1,
    its long faces bent in `seg` facets."""
    verts = []
    for k in range(seg + 1):
        a = a0 + (a1 - a0) * k / seg
        c, s = math.cos(a), math.sin(a)
        for r in (r0, r1):
            for z in (z0, z1):
                verts.append(Vector((r * c, r * s, z)))
    # Corner k*4 + (0 inner bottom, 1 inner top, 2 outer bottom, 3 outer top).
    faces = []
    for k in range(seg):
        i, j = 4 * k, 4 * (k + 1)
        faces += [(i + 2, j + 2, j + 3, i + 3),  # outer
                  (i, i + 1, j + 1, j),  # inner
                  (i + 1, i + 3, j + 3, j + 1),  # top
                  (i, j, j + 2, i + 2)]  # bottom
    e = 4 * seg
    faces += [(0, 2, 3, 1), (e, e + 1, e + 3, e + 2)]  # the ends
    b.add(verts, faces, name)


def build_flags(b: K.Builder) -> None:
    n = 11
    turn = random.uniform(0, math.tau)
    for k in range(n):
        a0 = turn + k * math.tau / n + 0.012
        a1 = turn + (k + 1) * math.tau / n - 0.012
        outer = 1.12 + random.uniform(-0.05, 0.05)
        arc_block(b, R_IN + 0.04, outer, a0, a1, 0.0, FLAG_TOP - random.uniform(0, 0.01),
                  "stone_flag")


def build_wall(b: K.Builder) -> None:
    n = 9
    for c in range(COURSES):
        z0 = FLAG_TOP + c * COURSE_H
        shift = (0.5 if c % 2 else 0.0) * math.tau / n
        for k in range(n):
            # A joint a block's width round, the same everywhere (an angle of JOINT / R_OUT).
            a0 = shift + k * math.tau / n + JOINT / R_OUT / 2
            a1 = shift + (k + 1) * math.tau / n - JOINT / R_OUT / 2
            out = R_OUT + random.uniform(-0.012, 0.012)
            arc_block(b, R_IN, out, a0, a1, z0 + JOINT / 2, z0 + COURSE_H - JOINT / 2,
                      "stone_block")
    # The mortar: a ring inside the blocks from the ground up, its faces seen only through the
    # joints; every block touches it.
    b.ring(18, [(R_OUT - 0.03, 0.0), (R_OUT - 0.03, WALL_TOP)], "mortar")


def build_cap(b: K.Builder) -> None:
    n = 8
    for k in range(n):
        a0 = k * math.tau / n + 0.01
        a1 = (k + 1) * math.tau / n - 0.01
        arc_block(b, R_IN - 0.03, R_OUT + 0.05, a0, a1, WALL_TOP, CAP_TOP, "stone_cap")


def build_water(b: K.Builder) -> None:
    b.ring(18, [(R_IN, WATER_Z), (0.0, WATER_Z)], "water", cap_bottom=False)


def build_frame(b: K.Builder) -> None:
    for side in (-1, 1):
        b.box(Vector((side * POST_X, 0.0, (CAP_TOP + BEAM_Z) / 2)),
              Vector((POST_W, POST_W, BEAM_Z - CAP_TOP)), "wood_post")
    # The beam over both posts, and the ridge on two short king posts.
    b.box(Vector((0.0, 0.0, BEAM_Z + 0.05)), Vector((2 * POST_X + 0.3, 0.12, 0.1)), "wood_beam")
    for side in (-1, 1):
        b.box(Vector((side * (POST_X - 0.1), 0.0, BEAM_Z + 0.18)), Vector((0.07, 0.07, 0.16)),
              "wood_beam")
    b.box(Vector((0.0, 0.0, BEAM_Z + 0.3)), Vector((2 * POST_X + 0.5, 0.09, 0.09)), "wood_beam")


def build_roof(b: K.Builder) -> None:
    """Three courses of slates a side, each course laid on the ridge or on the course above,
    tipped a little steeper than the one above so its foot stands out from it, its slates
    staggered against the course above and each turned a hair, as a roofer lays them."""
    ridge = Vector((0.0, 0.0, BEAM_Z + 0.345))
    length = 2 * POST_X + 0.62
    for side in (-1, 1):
        top = ridge.copy()
        for k in range(3):
            pitch = math.radians(34 + 3 * k)
            run = 0.34
            down = Vector((0.0, side * math.cos(pitch), -math.sin(pitch)))
            n = 8 + k % 2
            width = length / n
            for i in range(n):
                x = -length / 2 + (i + 0.5) * width
                lift = Vector((0.0, 0.0, 0.012 + 0.003 * i % 2))
                mid = top + down * (run / 2) + lift + Vector((x, 0.0, 0.0))
                rot = (Matrix.Rotation(side * -pitch, 3, "X")
                       @ Matrix.Rotation(random.uniform(-0.03, 0.03), 3, "Y"))
                b.box(mid, Vector((width - 0.012, run, 0.022)), "shingle_red", rot)
            top = top + down * (run * 0.78)


def build_windlass(b: K.Builder) -> None:
    # Rings are made round Z: this matrix lays one along X at the axle's height.
    along_x = Matrix.Translation((0.0, 0.0, AXLE_Z)) @ Matrix.Rotation(math.pi / 2, 4, "Y")
    half = POST_X - POST_W / 2
    b.ring(8, [(AXLE_R, -half - 0.02), (AXLE_R, POST_X + 0.12)], "wood_beam", cap_top=True,
           cap_bottom=True, matrix=along_x)
    # The rope wound round its middle, and the rope down to the water.
    wound = [(AXLE_R + 0.022, -0.16), (AXLE_R + 0.03, 0.0), (AXLE_R + 0.022, 0.16)]
    b.ring(10, wound, "rope", cap_top=True, cap_bottom=True, matrix=along_x)
    b.box(Vector((0.0, -(AXLE_R + 0.03), (AXLE_Z + WATER_Z) / 2)),
          Vector((0.022, 0.022, AXLE_Z - WATER_Z)), "rope")
    # An iron bracket out of the left post's front, for the lantern.
    b.box(Vector((-POST_X, -POST_W / 2 - 0.12, LAMP_Z + 0.015)), Vector((0.025, 0.25, 0.03)),
          "iron")
    # The crank past the right post: an arm down, a grip out.
    x = POST_X + 0.1
    b.box(Vector((x, 0.0, AXLE_Z - 0.1)), Vector((0.03, 0.035, 0.25)), "iron")
    b.box(Vector((x + 0.07, 0.0, AXLE_Z - 0.2)), Vector((0.16, 0.03, 0.03)), "iron")


def main() -> None:
    random.seed(11)
    C.start(IDS)
    stone, timber, props = K.Builder(), K.Builder(), K.Builder()
    build_flags(stone)
    build_wall(stone)
    build_cap(stone)
    build_water(stone)
    build_frame(timber)
    build_roof(timber)
    build_windlass(timber)
    P.barrel(props, Vector((-0.42, -0.5, CAP_TOP)), 0.3, turn=0.4)
    P.rope_coil(props, Vector((0.5, 0.42, CAP_TOP)), 0.12)
    P.hand_lantern(props, Vector((-POST_X, -POST_W / 2 - 0.22, LAMP_Z)), 0.26, hang=True)
    C.finish("Well", {"Stone": stone, "Timber": timber, "Props": props}, size=512, lamp=0.8)


if __name__ == "__main__":
    main()
