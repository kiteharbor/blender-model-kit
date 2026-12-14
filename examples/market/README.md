# The market: an example

Two models built from parts with the kit, each in both looks, and a catalogue to look at them.

| File | What it is |
| --- | --- |
| `well.py` | a village well: stone blocks in staggered courses, a slate roof, a windlass, a lantern on a bracket |
| `stall.py` | a market stall: a striped awning with flaps, a counter of planks, fruit, sacks, crates and a lantern |
| `common.py` | what both share: the kit on the path, the arguments, the two finishes |
| `materials.json` | the market's material catalogue |
| `models.json` | the catalogue page's list: the texel look as "new", the atlas look as "old" |
| `build.py` | builds both models in both looks and runs the gate on each |
| `models/` | the GLBs, built and committed, so the page works without Blender |
| `check/` | the gate's answers, which the page shows |

Build them (about a minute) and open the catalogue:

```sh
python examples/market/build.py --bpy       # or without --bpy, with Blender 5.2 on the PATH
node catalogue/server.mjs --config examples/market/models.json
```

One model, one look:

```sh
blender -b --factory-startup --python examples/market/well.py -- --look atlas
python blender/run_bpy.py examples/market/stall.py -- --look texels --size 512
```

Each script opens with its parts table: what every part is, why it is there and its material.
A new model starts the same way: the table first, then the parts, each with a catalogue ID.
Notes written on the page go to `notes/` (not committed).
