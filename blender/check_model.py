"""A geometry gate for models written in code. Loads a GLB in Blender and fails (exit code 1,
one line a problem) on:
  - a floating part: a loose piece (a connected island of triangles) that neither stands on the
    ground nor touches, through a chain of touching pieces, something that does; touching means
    within --touch metres (default 1 cm) of another piece, crossing it, or sunk into it (a corner
    of one shut in by the other). A lantern on its hook touches the hook, so hanging is touching;
  - a degenerate triangle: no area, or its three corners in a line (thinner than --thin);
  - more triangles than --max-tris;
  - a node below the ground: a mesh whose lowest point is under --ground by more than --touch.
It prints one summary line (triangles, parts, islands, materials) and, with --json, writes the
summary and the problems to a JSON file for a catalogue page.

Run with Blender 5.2:
  blender -b --factory-startup --python check_model.py -- <file.glb> [--max-tris N]
      [--ground Z | lowest] [--touch M] [--thin M] [--json <out.json>]
      [--shot <out.png>] [--quiet]
With --shot it renders the model from the front and above, its floating pieces in red.

The model's axes as Blender imports a glTF: Z up, the ground at --ground (0 by default, where a
model's origin stands; "lowest" for a model that stands on something else, as a room in a
tower). Nothing here knows a game; the thresholds are arguments.
"""
import json

import os
import sys
from collections import defaultdict

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree


def args() -> dict:
    a = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    if not a:
        print("usage: check_model.py -- <file.glb> [--max-tris N] [--ground Z] [--touch M] "
              "[--thin M] [--json out]")
        sys.exit(2)

    def opt(name, conv, default):
        return conv(a[a.index(name) + 1]) if name in a else default
    return {"file": a[0], "max_tris": opt("--max-tris", int, 0),
            "ground": opt("--ground", str, "0"),
            "touch": opt("--touch", float, 0.01), "thin": opt("--thin", float, 1e-5),
            "json": opt("--json", str, ""), "shot": opt("--shot", str, ""), "quiet": "--quiet" in a}


def load(path: str) -> list:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.abspath(path))
    bpy.context.view_layer.update()
    return [o for o in bpy.context.scene.objects if o.type == "MESH"]


def islands(points: list, tris: list) -> list[int]:
    """The island of every triangle: triangles joined through corners at the same place (the
    exporter splits a corner where its normal or UV changes, so joining by index is not
    enough)."""
    key = {}
    vid = []
    for p in points:
        k = (round(p.x, 5), round(p.y, 5), round(p.z, 5))
        vid.append(key.setdefault(k, len(key)))
    parent = list(range(len(key)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for t in tris:
        a, b, c = (find(vid[i]) for i in t)
        parent[b] = a
        parent[find(c)] = find(a)
    roots = {}
    return [roots.setdefault(find(vid[t[0]]), len(roots)) for t in tris]


def spread(seen: set, touch: dict) -> set:
    """Every island reached from `seen` through touching ones."""
    seen, todo = set(seen), list(seen)
    while todo:
        k = todo.pop()
        for m in touch[k]:
            if m not in seen:
                seen.add(m)
                todo.append(m)
    return seen


def bounds(points: list, tris: list, ts: list) -> tuple:
    pts = [points[v] for i in ts for v in tris[i]]
    return (Vector([min(p[j] for p in pts) for j in range(3)]),
            Vector([max(p[j] for p in pts) for j in range(3)]))


def shot(objs: list, red: list, path: str) -> None:
    """The model from the front and a little above, in flat grey, the given (object, polygon)
    faces red."""
    grey = bpy.data.materials.new("gate_grey")
    grey.diffuse_color = (0.75, 0.75, 0.75, 1.0)
    hot = bpy.data.materials.new("gate_red")
    hot.diffuse_color = (1.0, 0.05, 0.05, 1.0)
    for ob in objs:
        ob.data.materials.clear()
        ob.data.materials.append(grey)
        ob.data.materials.append(hot)
        for p in ob.data.polygons:
            p.material_index = 0
    for ob, pi in red:
        ob.data.polygons[pi].material_index = 1
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.color_type = "MATERIAL"
    scene.display.shading.show_cavity = True
    scene.render.resolution_x, scene.render.resolution_y = 900, 900
    pts = [ob.matrix_world @ v.co for ob in objs for v in ob.data.vertices]
    lo = Vector([min(p[i] for p in pts) for i in range(3)])
    hi = Vector([max(p[i] for p in pts) for i in range(3)])
    mid, size = (lo + hi) / 2, max((hi - lo).length, 1e-3)
    cam = bpy.data.objects.new("gate_cam", bpy.data.cameras.new("gate_cam"))
    scene.collection.objects.link(cam)
    cam.location = mid + Vector((0.45, -1.0, 0.6)).normalized() * size * 1.6
    cam.rotation_euler = (mid - cam.location).to_track_quat("-Z", "Y").to_euler()
    cam.data.lens = 50
    scene.camera = cam
    scene.render.filepath = os.path.abspath(path)
    bpy.ops.render.render(write_still=True)


def main() -> None:
    o = args()
    objs = load(o["file"])
    problems = []
    points, tris, tri_obj, tri_poly, mats = [], [], [], [], set()
    nodes = []
    if o["ground"] == "lowest":
        bpy.context.view_layer.update()
        o["ground"] = min(((ob.matrix_world @ v.co).z for ob in objs for v in ob.data.vertices),
                          default=0.0)
    else:
        o["ground"] = float(o["ground"])
    for ob in objs:
        mesh = ob.data
        mesh.calc_loop_triangles()
        mw = ob.matrix_world
        base = len(points)
        pts = [mw @ v.co for v in mesh.vertices]
        points += pts
        for m in mesh.materials:
            if m is not None:
                mats.add(m.name)
        n0 = len(tris)
        for lt in mesh.loop_triangles:
            tris.append(tuple(base + i for i in lt.vertices))
            tri_obj.append(ob.name)
            tri_poly.append((ob, lt.polygon_index))
        low = min((p.z for p in pts), default=0.0)
        nodes.append({"name": ob.name, "triangles": len(tris) - n0, "lowest": round(low, 4)})
        if pts and low < o["ground"] - o["touch"]:
            problems.append("below ground: node %s reaches %.3f m under the ground"
                            % (ob.name, o["ground"] - low))
    # Degenerate triangles.
    bad = 0
    for ti, t in enumerate(tris):
        a, b, c = (points[i] for i in t)
        area2 = (b - a).cross(c - a).length
        longest = max((b - a).length, (c - b).length, (a - c).length)
        if area2 < 1e-12 or (longest > 0 and area2 / longest < o["thin"]):
            bad += 1
            if bad <= 5:
                mid = (a + b + c) / 3
                problems.append("degenerate triangle in %s at (%.3f, %.3f, %.3f)"
                                % (tri_obj[ti], mid.x, mid.y, mid.z))
    if bad > 5:
        problems.append("degenerate triangles: %d in all" % bad)
    if o["max_tris"] and len(tris) > o["max_tris"]:
        problems.append("triangles: %d over the limit of %d" % (len(tris), o["max_tris"]))
    # Islands, per node (two nodes are two parts even where they meet).
    isl = [0] * len(tris)
    count = 0
    by_obj = defaultdict(list)
    for i, name in enumerate(tri_obj):
        by_obj[name].append(i)
    for name, idx in by_obj.items():
        local = islands(points, [tris[i] for i in idx])
        for i, k in zip(idx, local):
            isl[i] = count + k
        count += (max(local) + 1) if local else 0
    members = defaultdict(list)
    for i, k in enumerate(isl):
        members[k].append(i)
    tree = BVHTree.FromPolygons(points, tris, epsilon=0.0)
    lowest = {k: min(points[v].z for i in ts for v in tris[i]) for k, ts in members.items()}
    # Which islands touch which: a corner of one within `touch` of another's surface, or an
    # edge of one crossing another.
    touch = defaultdict(set)
    for k, ts in members.items():
        verts = {v for i in ts for v in tris[i]}
        for v in verts:
            for hit in tree.find_nearest_range(points[v], o["touch"]):
                other = isl[hit[2]]
                if other != k:
                    touch[k].add(other)
                    touch[other].add(k)
        edges = {tuple(sorted((t[a], t[b]))) for i in ts for t in (tris[i],)
                 for a, b in ((0, 1), (1, 2), (2, 0))}
        for e0, e1 in edges:
            p, q = points[e0], points[e1]
            d = q - p
            length = d.length
            if length < 1e-9:
                continue
            d = d / length
            start, left = p, length
            for _ in range(8):
                loc, _n, idx, dist = tree.ray_cast(start, d, left)
                if loc is None:
                    break
                if isl[idx] != k:
                    touch[k].add(isl[idx])
                    touch[isl[idx]].add(k)
                    break
                step = dist + 1e-5
                start, left = start + d * step, left - step
                if left <= 0:
                    break
    seen = {k for k, z in lowest.items() if z <= o["ground"] + o["touch"]}
    seen = spread(seen, touch)
    floating = [k for k in members if k not in seen]
    if floating:
        # A piece sunk into another (a cap over a post) need not touch its surfaces, when the
        # faces between them were left out: it touches if a corner of one is shut in by the
        # other (5 of 6 rays along the axes hit it).
        box = {k: bounds(points, tris, ts) for k, ts in members.items()}
        trees = {}

        def tree_of(k):
            if k not in trees:
                ts = [tris[i] for i in members[k]]
                trees[k] = BVHTree.FromPolygons(points, ts, epsilon=0.0)
            return trees[k]
        axes = [Vector(d) for d in ((1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1),
                                    (0, 0, -1))]

        def shut_in(a: int, b: int) -> bool:
            """A corner of island a inside island b."""
            lo, hi = box[b]
            t = tree_of(b)
            for v in {v for i in members[a] for v in tris[i]}:
                p = points[v]
                if not all(lo[j] <= p[j] <= hi[j] for j in range(3)):
                    continue
                if sum(t.ray_cast(p, d)[0] is not None for d in axes) >= 5:
                    return True
            return False
        for k in floating:
            lo, hi = box[k]
            for m in members:
                if m == k or m in touch[k]:
                    continue
                lo2, hi2 = box[m]
                if any(hi[j] < lo2[j] - o["touch"] or hi2[j] < lo[j] - o["touch"]
                       for j in range(3)):
                    continue
                if shut_in(k, m) or shut_in(m, k):
                    touch[k].add(m)
                    touch[m].add(k)
        seen = spread(seen, touch)
        floating = [k for k in members if k not in seen]
    # How far each floating piece is from what stands: the smallest gaps, where the chain
    # breaks, first.
    held = [tris[i] for i, k in enumerate(isl) if k in seen]
    held_tree = BVHTree.FromPolygons(points, held, epsilon=0.0) if held else None
    gap = {}
    for k in floating:
        best = float("inf")
        if held_tree is not None:
            for v in {v for i in members[k] for v in tris[i]}:
                hit = held_tree.find_nearest(points[v])
                if hit[0] is not None:
                    best = min(best, hit[3])
        gap[k] = best
    # The floating pieces in groups that touch one another (a lantern and its chain): each
    # group once, with its gap to what stands, the widest gaps first.
    left, groups = set(floating), []
    for k in sorted(floating):
        if k in left:
            g = spread({k}, {m: touch[m] & left for m in left}) & left
            left -= g
            groups.append(sorted(g))
    groups.sort(key=lambda g: -min(gap[k] for k in g))
    report = []
    for n, g in enumerate(groups):
        ts = [i for k in g for i in members[k]]
        pts = [points[v] for i in ts for v in tris[i]]
        c = sum(pts, Vector()) / len(pts)
        report.append({"pieces": len(g), "triangles": len(ts), "node": tri_obj[ts[0]],
                       "centre": [round(c.x, 3), round(c.y, 3), round(c.z, 3)],
                       "lowest": round(min(lowest[k] for k in g), 3),
                       "gap_cm": (round(min(gap[k] for k in g) * 100, 2)
                                  if min(gap[k] for k in g) < 1e9 else None)})
        if n >= 12:
            continue
        problems.append("floating: %d piece%s, %d triangles, in %s at (%.3f, %.3f, %.3f), lowest "
                        "%.3f m, %.1f cm from the nearest piece that stands"
                        % (len(g), "" if len(g) == 1 else "s", len(ts), tri_obj[ts[0]], c.x, c.y,
                           c.z, min(lowest[k] for k in g), min(gap[k] for k in g) * 100))
    if len(groups) > 12:
        problems.append("floating: %d groups in all, %d pieces" % (len(groups), len(floating)))
    lo = Vector([min(p[i] for p in points) for i in range(3)]) if points else Vector()
    hi = Vector([max(p[i] for p in points) for i in range(3)]) if points else Vector()
    summary = {
        "file": os.path.basename(o["file"]),
        "triangles": len(tris),
        "parts": len(objs),
        "islands": len(members),
        "materials": sorted(mats),
        "size": [round(hi[i] - lo[i], 3) for i in range(3)],
        "nodes": nodes,
        "floating": report,
        "degenerate": bad,
        "problems": problems,
        "ok": not problems,
    }
    print("MODEL %s triangles=%d parts=%d islands=%d materials=%d (%s) %s" % (
        summary["file"], len(tris), len(objs), len(members), len(mats), ", ".join(sorted(mats)),
        "OK" if not problems else "FAIL %d" % len(problems)))
    if not o["quiet"]:
        for p in problems:
            print("PROBLEM " + p)
    if o["shot"]:
        shot(objs, [tri_poly[i] for k in floating for i in members[k]], o["shot"])
    if o["json"]:
        os.makedirs(os.path.dirname(os.path.abspath(o["json"])) or ".", exist_ok=True)
        with open(o["json"], "w", encoding="utf-8") as f:
            json.dump(summary, f, indent=1)
    sys.stdout.flush()
    if problems:
        os._exit(1)  # Blender's own exit would report 0


if __name__ == "__main__":
    main()
