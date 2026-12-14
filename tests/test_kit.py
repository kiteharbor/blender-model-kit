"""Tests of the kit's Blender side, run with the bpy module (pip install bpy==5.2.5):

  python -m unittest discover -s tests

The builder's faces and parts, the catalogue, the gate on models that pass and fail, and the
texel bake: every painted face on the picture, the lamps, the same picture on every run.
"""
import json
import os
import subprocess
import sys
import tempfile
import unittest

import bpy
import numpy as np
from mathutils import Matrix, Vector

KIT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(KIT, "blender"))

import builder as K  # noqa: E402
import materials as M  # noqa: E402
import texels as T  # noqa: E402

CATALOGUE = os.path.join(KIT, "examples", "market", "materials.json")
IDS = ["stone_block", "wood_post", "wood_plank", "glass_warm", "iron"]


def fresh() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)
    M.catalogue(CATALOGUE)
    M.use(IDS)


def face_values(obj, name: str) -> list:
    return [a.value for a in obj.data.attributes[name].data]


def small_model() -> list:
    """A post on a plinth with a plank across its top and a glowing pane hung under it."""
    b = K.Builder()
    b.box(Vector((0, 0, 0.1)), Vector((0.6, 0.6, 0.2)), "stone_block")
    b.box(Vector((0, 0, 0.7)), Vector((0.12, 0.12, 1.0)), "wood_post")
    b.box(Vector((0.2, 0, 1.22)), Vector((0.8, 0.1, 0.04)), "wood_plank")
    b.box(Vector((0.45, 0, 1.1)), Vector((0.08, 0.08, 0.2)), "glass_warm")
    M.cull_hidden(b)
    obj = b.to_object("Post")
    return [obj]


def gate(path: str, *args: str) -> tuple:
    out = path + ".json"
    run = subprocess.run([sys.executable, os.path.join(KIT, "blender", "run_bpy.py"),
                          os.path.join(KIT, "blender", "check_model.py"), "--", path,
                          "--json", out, *args], capture_output=True, text=True)
    with open(out, encoding="utf-8") as f:
        return run.returncode, json.load(f), run.stdout


class BuilderTest(unittest.TestCase):
    def setUp(self) -> None:
        fresh()

    def test_every_add_is_a_part_with_its_material(self) -> None:
        b = K.Builder()
        b.box(Vector((0, 0, 0.5)), Vector((1, 1, 1)), "stone_block")
        b.ring(6, [(0.2, 1.0), (0.2, 2.0)], "wood_post", cap_top=True)
        obj = b.to_object("Thing")
        self.assertEqual(len(obj.data.polygons), 6 + 6 + 1)
        self.assertEqual(face_values(obj, "part"), [1] * 6 + [2] * 7)
        colours = face_values(obj, "colour")
        self.assertEqual({M.NAMES[c] for c in colours[:6]}, {"stone_block"})
        self.assertEqual({M.NAMES[c] for c in colours[6:]}, {"wood_post"})
        self.assertTrue(all(0 <= s < M.SHADES for s in face_values(obj, "shade")))

    def test_a_ring_is_moved_by_its_matrix(self) -> None:
        b = K.Builder()
        along_x = Matrix.Translation((0, 0, 3)) @ Matrix.Rotation(np.pi / 2, 4, "Y")
        b.ring(8, [(0.1, -1.0), (0.1, 1.0)], "iron", matrix=along_x)
        obj = b.to_object("Axle")
        xs = [v.co.x for v in obj.data.vertices]
        zs = [v.co.z for v in obj.data.vertices]
        self.assertAlmostEqual(max(xs) - min(xs), 2.0, places=5)
        self.assertAlmostEqual(min(zs), 2.9, places=2)

    def test_join_keeps_the_parts_of_two_builders_apart(self) -> None:
        a, b = K.Builder(), K.Builder()
        a.box(Vector((0, 0, 0.5)), Vector((1, 1, 1)), "stone_block")
        b.box(Vector((2, 0, 0.5)), Vector((1, 1, 1)), "wood_post")
        b.box(Vector((4, 0, 0.5)), Vector((1, 1, 1)), "wood_post")
        obj = K.join([a.to_object("A"), b.to_object("B")], "Both")
        self.assertEqual(sorted(set(face_values(obj, "part"))), [1, 2, 3])
        self.assertEqual(obj.name, "Both")

    def test_an_id_not_in_the_catalogue_is_refused(self) -> None:
        with self.assertRaises(KeyError):
            M.use(["no_such_material"])

    def test_a_patch_file_wins_over_the_catalogue(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            patch = os.path.join(tmp, "patch.json")
            with open(patch, "w", encoding="utf-8") as f:
                json.dump({"iron": {"rgb": [1, 0, 0], "spread": 0.0}}, f)
            M.catalogue(CATALOGUE, ["--patch", patch])
            self.assertEqual(M.CATALOGUE["iron"].rgb, (1, 0, 0))
        M.catalogue(CATALOGUE)


class GateTest(unittest.TestCase):
    def build(self, path: str, gap: float) -> None:
        fresh()
        b = K.Builder()
        b.box(Vector((0, 0, 0.5)), Vector((1, 1, 1)), "stone_block")
        b.box(Vector((0, 0, 1.05 + gap)), Vector((0.5, 0.5, 0.1)), "wood_plank")
        obj = b.to_object("Block")
        M.triangulate(obj)
        obj.data.materials.append(bpy.data.materials.new("Palette"))
        M.export([obj], path, jpeg=False)

    def test_a_piece_that_rests_on_another_passes(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "ok.glb")
            self.build(path, 0.0)
            code, found, _ = gate(path)
            self.assertEqual(code, 0)
            self.assertEqual(found["problems"], [])

    def test_a_floating_piece_fails(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "float.glb")
            self.build(path, 0.1)
            code, found, out = gate(path)
            self.assertEqual(code, 1, out)
            self.assertTrue(any("float" in p for p in found["problems"]), found["problems"])

    def test_too_many_triangles_fail(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "many.glb")
            self.build(path, 0.0)
            code, found, _ = gate(path, "--max-tris", "10")
            self.assertEqual(code, 1)
            self.assertTrue(found["problems"])


class TexelsTest(unittest.TestCase):
    def bake(self, size: int = 128):
        fresh()
        objs = small_model()
        for o in objs:
            ids = T.from_builder(o)
        img, stats = T.paint(objs, ids, size, seed=5, lamp=0.8)
        return objs, img, stats

    def test_every_painted_face_lies_on_the_picture(self) -> None:
        objs, img, stats = self.bake()
        self.assertEqual(img.shape, (128, 128, 3))
        self.assertGreater(stats["charts"], 10)
        self.assertGreater(stats["filled"], 0.2)
        me = objs[0].data
        uv = np.zeros(len(me.loops) * 2)
        me.uv_layers.active.data.foreach_get("uv", uv)
        self.assertTrue(((uv >= 0.0) & (uv <= 1.0)).all())
        self.assertTrue(np.isfinite(img).all())
        self.assertGreater(float(img.std()), 0.02, "the picture is not one flat colour")

    def test_the_glowing_pane_has_a_material_of_its_own(self) -> None:
        objs, _img, _stats = self.bake(64)
        names = [m.name for m in objs[0].data.materials]
        self.assertEqual(names[0], "bk_painted")
        self.assertIn("Glow_glass_warm", names)

    def test_the_same_model_gives_the_same_picture(self) -> None:
        _objs, a, _ = self.bake(96)
        _objs, b, _ = self.bake(96)
        np.testing.assert_array_equal(a, b)

    def test_finish_and_export_write_a_glb_with_a_jpeg(self) -> None:
        objs, img, _ = self.bake(64)
        T.finish(objs, img, "post")
        self.assertNotIn("bk_colour", objs[0].data.attributes)
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "post.glb")
            T.export(objs, path)
            with open(path, "rb") as f:
                head = f.read(20)
            self.assertEqual(head[:4], b"glTF")
            code, found, out = gate(path)
            self.assertEqual(code, 0, out)


if __name__ == "__main__":
    unittest.main()
