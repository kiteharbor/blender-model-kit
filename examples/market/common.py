"""What the market's model scripts share: the kit on the path, their arguments and the two
finishes a model can have. Not run by itself.

  --look texels   (the default) a picture painted for this model alone, texel by texel
                  (texels.py): the model's own grain, worn edges, shade and lamplight
  --look atlas    a picture of patches, one a material, shared by every part, and the shade in
                  the vertex colours (materials.py): smaller, quicker, flatter
  --out <file>    where the GLB goes; models/<name>.glb, or models/<name>_atlas.glb
  --patch <file>  catalogue entries tried over materials.json before they are merged into it
"""
import os
import sys
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "blender"))  # the kit

import bpy  # noqa: E402

import materials as M  # noqa: E402
import texels as T  # noqa: E402

ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg(name: str, default=None):
    return ARGS[ARGS.index(name) + 1] if name in ARGS else default


def start(ids: list) -> None:
    """An empty scene, the catalogue, and `ids` as the materials the builders' faces may
    carry."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    M.catalogue(os.path.join(HERE, "materials.json"), ARGS)
    M.use(ids)


def finish(name: str, parts: dict, whole: tuple = ("Props",), size: int = 512,
           lamp: float = 0.0) -> str:
    """The model from its builders, one a node of the GLB ({"Stone": b, "Timber": b2, ...}),
    finished the way --look says and written as a GLB. Faces shut in by other parts of the
    same builder are dropped, except in the builders named in `whole`: the shared props are
    left whole (a barrel's staves between its hoops would go). Returns the file's path."""
    look = arg("--look", "texels")
    if look not in ("texels", "atlas"):
        raise SystemExit("--look is texels or atlas")
    stem = name.lower() + ("" if look == "texels" else "_" + look)
    out = arg("--out", os.path.join(HERE, "models", stem + ".glb"))
    dropped = sum(M.cull_hidden(b) for key, b in parts.items() if key not in whole)
    if look == "atlas":
        # The shade at every face corner first, while the parts are still builders.
        M.bake(list(parts.values()), reach=0.4, rays=24)
    objs = [b.to_object(key) for key, b in parts.items()]
    if look == "atlas":
        # One patch a material, each part laid on it along its grain from a spot of its own.
        used = sorted({M.NAMES[a.value] for o in objs for a in o.data.attributes["colour"].data})
        atlas = M.Atlas(1024, 1024, stem)
        for id_ in used:
            atlas.place(id_, 256, 128, "grain", scale=256)
        img = atlas.image()
        mats = [M.material(img, "Palette"), M.material(img, "Glow", glow=True)]
        for o in objs:
            atlas.apply(o, mats)
            M.triangulate(o)
        M.export(objs, out)
        print("%s look=atlas hidden faces dropped=%d triangles=%d" % (
            name.upper(), dropped, sum(len(o.data.polygons) for o in objs)))
        return out
    for o in objs:
        ids = T.from_builder(o)
    seed = zlib.crc32(name.encode()) % 100000
    img, st = T.paint(objs, ids, int(arg("--size", size)), seed, lamp=lamp)
    T.finish(objs, img, stem)
    T.export(objs, out)
    print("%s look=texels hidden faces dropped=%d triangles=%d charts=%d pixels a metre=%.0f "
          "seconds=%.1f" % (name.upper(), dropped, st["triangles"], st["charts"],
                            st["pixels_a_metre"], st["seconds"]))
    return out
