"""Runs a Blender script with the bpy module from PyPI instead of a Blender install, as
`blender -b --factory-startup --python <script> -- <args>` would:

  pip install bpy==5.2.5          (Python 3.13; the module is Blender 5.2 with no window)
  python blender/run_bpy.py <script> -- <args>

bmesh and mathutils exist only once bpy is imported, which this does before the script runs.
"""
import os
import runpy
import sys

import bpy  # noqa: F401  (bmesh and mathutils need it first)

if len(sys.argv) < 2:
    raise SystemExit(__doc__)
script = sys.argv[1]
sys.argv = [script] + sys.argv[2:]
bpy.ops.wm.read_factory_settings(use_empty=True)
runpy.run_path(os.path.abspath(script), run_name="__main__")
