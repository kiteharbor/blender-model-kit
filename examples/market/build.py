"""Builds the market's models in both looks and runs the geometry gate on each, from the kit's
root:

  python examples/market/build.py            Blender from the PATH (or the BLENDER variable)
  python examples/market/build.py --bpy      the bpy module of this Python instead
                                             (pip install bpy==5.2.5, Python 3.13)
  python examples/market/build.py well       one model

Writes models/<id>.glb (painted texel by texel), models/<id>_atlas.glb (a shared picture of
patches) and check/<id>.json (the gate's answer on the first, which the catalogue page shows).
Exits 1 when a build fails or the gate finds a problem.
"""
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
KIT = os.path.normpath(os.path.join(HERE, "..", ".."))
MODELS = ["well", "stall"]


def blender(script: str, *args: str) -> int:
    if "--bpy" in sys.argv:
        cmd = [sys.executable, os.path.join(KIT, "blender", "run_bpy.py"), script]
    else:
        cmd = [os.environ.get("BLENDER", "blender"), "-b", "--factory-startup", "--python",
               script]
    return subprocess.call(cmd + ["--", *args], cwd=KIT)


def main() -> None:
    names = [a for a in sys.argv[1:] if not a.startswith("--")] or MODELS
    failed = []
    for name in names:
        script = os.path.join(HERE, name + ".py")
        new = os.path.join(HERE, "models", name + ".glb")
        old = os.path.join(HERE, "models", name + "_atlas.glb")
        if blender(script, "--look", "atlas", "--out", old) or \
                blender(script, "--look", "texels", "--out", new):
            failed.append(name + " (build)")
            continue
        gate = os.path.join(KIT, "blender", "check_model.py")
        if blender(gate, new, "--json", os.path.join(HERE, "check", name + ".json"), "--quiet"):
            failed.append(name + " (gate)")
    if failed:
        print("FAILED: " + ", ".join(failed))
        sys.exit(1)
    print("Built and checked: " + ", ".join(names))


if __name__ == "__main__":
    main()
