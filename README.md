# Model kit

Build a game's 3D models in code: Blender Python scripts that write GLBs from parts, one
catalogue of materials, a texture painted for each model texel by texel, a shared set of small
props, an automatic geometry gate, and a catalogue page where the old and the new model turn
side by side and notes can be pinned to them. By Kite Harbor Games, who build the models of
their mobile games with it.

![A well and a market stall from the example, each with a shared picture of patches and with a
picture painted for it alone](docs/market.jpg)

Why models in code: a model generated from a picture is quick, but every fix is another roll of
the dice, its surface is lumpy, and its triangles are many. A model written as parts (a post, a
board, a slate) can be changed one number at a time, stays light enough for a phone, and every
part has a name a note can point to.

Nothing in the kit names a game: a game brings its own materials, its list of models and its
scripts. The [example](examples/market) is a small market of two models, built both ways.

## Start

You need Blender 5.2, or only Python 3.13 with the `bpy` module from PyPI (Blender as a module,
no window), and Node 22 or later for the catalogue page.

```sh
pip install bpy==5.2.5                      # or use a Blender 5.2 install
python examples/market/build.py --bpy       # builds the well and the stall, runs the gate
node catalogue/server.mjs --config examples/market/models.json
```

Then open `http://127.0.0.1:8765/`. With Blender installed, `python examples/market/build.py`
runs it from the PATH (or from the `BLENDER` variable), and one model is built with

```sh
blender -b --factory-startup --python examples/market/well.py -- --look texels
```

## The process, in seven points

1. **A parts list before code.** Every model script opens with a table: part, what it is and
   why it is there, decision (keep, add, drop), material ID. Nothing the game camera cannot see
   is built.
2. **One material catalogue.** Every colour and painted look lives in the game's
   `materials.json` under an ID (`wood_post`, `brass`, `glass_warm`); a script names IDs only
   and never writes an RGB value.
3. **Shared small props.** Barrels, crates, sacks, rope coils, lanterns, bollards, mugs and pots
   are placed with `props.py`; a building places them and never draws them again.
4. **An automatic geometry gate.** `check_model.py` fails a GLB with a floating part, a
   triangle of no area, too many triangles or a node under the ground. A model ships only when
   it passes.
5. **A catalogue page.** Every model with its status, the old and the new in 3D turning
   together, triangle counts, the gate's findings, and notes pinned to a model, to one of its
   parts or to marks tapped on it. The next build pass reads the open notes first.
6. **Round after round until it wins.** A new model replaces the old one only when it is
   clearly better from the game camera and up close; each round is judged on a labelled before
   and after sheet, and the next round fixes what is weaker.
7. **The second return.** When the same part comes back a second time, stop tuning numbers:
   ask what the thing is and what it is made of (a hoop is an iron band nailed round the
   staves, not a ring floating near them), then build that.

## Folders

| Path | What it holds |
| --- | --- |
| `blender/builder.py` | the builder a script draws its parts into |
| `blender/materials.py` | the catalogue, its painters, a picture of patches, the vertex-colour shade, hidden-face culling and the exporter |
| `blender/texels.py`, `blender/brushes.py` | a picture painted for one model alone, texel by texel, and its painters and weathering |
| `blender/props.py` | the small props |
| `blender/check_model.py` | the geometry gate, run on a GLB |
| `blender/run_bpy.py` | runs a Blender script with the `bpy` module instead of Blender |
| `catalogue/` | the catalogue page, its local server, the hosted copy on Cloudflare and `sync.mjs`; its own [README](catalogue/README.md) |
| `examples/market/` | the example: a well and a market stall |
| `tests/` | the Python tests (with `bpy`); the catalogue's are in `catalogue/test/` |
| `.gdignore` | keeps Godot from importing anything here when the kit is copied into a game |

## A model script

The example's [well](examples/market/well.py) in short:

```python
import builder as K, materials as M, props as P, texels as T

M.catalogue("materials.json")                   # the IDs and their looks
M.use(["stone_block", "wood_post", ...])         # the IDs this model's faces may carry
stone = K.Builder()
stone.box(centre, size, "stone_block")           # every add() is a part with a number
stone.ring(9, [(0.56, 0.0), (0.56, 0.75)], "mortar")
props = K.Builder()
P.barrel(props, at, 0.3)                         # a shared prop, in its default materials
M.cull_hidden(stone)                             # faces shut in by other parts go
objs = [stone.to_object("Stone"), props.to_object("Props")]
for o in objs:
    ids = T.from_builder(o)                      # colours and parts as the bake reads them
picture, stats = T.paint(objs, ids, 512, seed=7, lamp=0.8)
T.finish(objs, picture, "well")
T.export(objs, "well.glb")
```

The example's `common.py` holds the two finishes: `--look texels` above, and `--look atlas`, a
picture of patches (one a material) that every part shares, with the shade in the vertex
colours: smaller and quicker to build, flatter to look at.

## The two looks

**A picture of patches** (`materials.py`): one patch a material, painted in Python (wood grain,
stone, slate, rope, metal...); each part is laid on its material's patch along its grain from a
spot of its own, so no two boards show the same knots. The shade is ray traced at every face
corner into the vertex colours (`COLOR_0`), which multiply the picture.

**A picture for the model alone** (`texels.py`): the model's surface is cut into flat charts and
packed at one size in pixels a metre; every texel knows where it is on the model, and is painted
by its material's painter and then weathered (`brushes.py`): a tone of its own for every part,
ambient occlusion baked by Cycles, worn light edges, grime in the joints, rain streaks, damp and
moss low down, and the warm light of the model's own lamps. A chart nothing can see becomes a
dot; two faces in one plane with pictures of their own get one colour, so they cannot flicker.
The same script gives the same picture on every run.

A model made elsewhere as a strip of flat colours can be painted the same way from its GLB:
`T.load_glb(path, kinds)` groups its colours and guesses each group's kind (wood, stone,
metal...) unless told.

## The API in short

The full API is at the top of each file.

**builder.py** (`import builder as K`): `K.Builder()` with `add(verts, faces, name, names=None,
per_face=False)`, `box(centre, size, name, rot)`, `ring(sides, profile, name, ..., matrix)` and
`to_object(name)`; every face carries its material (an index into `M.NAMES`), its part's
random shade and its part's number. `K.join(objs, name)` joins objects and keeps their parts
apart.

**materials.py** (`import materials as M`)

- `M.load(path)`, `M.catalogue(path, args)`: read the catalogue; `catalogue` also loads every
  `--patch <file>` given in a script's arguments over it, so a change to a few IDs can be tried
  in a file of its own before it is merged into `materials.json`.
- `M.use(ids)`: the IDs a builder's faces may carry; `M.lit(id)`: an ID's lightest colour.
- `M.Atlas(w, h, name)`: `.add` or `.place` a patch a material (projections `flat`, `box`,
  `grain`, `cyl`, `top`), `.image()` paints it, `.apply(obj, materials)` lays the UVs.
- `M.bake(targets, others, ...)`: ray-traced shade at every face corner into the vertex
  colours, with a `rule` hook for a model's own curve.
- `M.cull_hidden(b)`: drops faces shut in by other parts (bent faces are cut first,
  `M.split_bent`); `M.tidy(b)` and `M.fresh(b)` keep the bmesh's indices fresh.
- `M.material(img, glow=False)`, `M.triangulate(obj)`, `M.export(objs, path)`.

**texels.py** (`import texels as T`): `T.from_builder(obj)`, `T.load_glb(path, kinds)`,
`T.paint(objs, ids, size, seed, reach, lamp, lamp_reach, whole)`, `T.finish(objs, picture,
name)`, `T.export(objs, path)`.

**props.py** (`import props as P`): `P.<prop>(b, at, size, turn=0.0, **material IDs)` for
`barrel`, `crate` (`brace=True` adds a diagonal board on each side), `sack`, `rope_coil`,
`hand_lantern` (`hang=True` hangs it from `at`), `bollard`, `mug`, `pot`; `P.PROPS` and `P.IDS`.
Every part of a prop touches the next, so a prop passes the gate by itself.

**check_model.py**:

```
blender -b --factory-startup --python blender/check_model.py -- <file.glb>
    [--max-tris N] [--ground Z | lowest] [--touch M] [--thin M] [--json <out.json>]
    [--shot <out.png>] [--quiet]
```

## The materials catalogue

`materials.json`: `{"<id>": {"rgb": [r, g, b], "spread": s, "paint": "<painter>", "params":
{...}, "smooth": bool, "glow": bool, "note": "..."}}`; keys starting with `_` are comments. A
colour inside `params` is another ID, never an RGB value. `spread` is how far a part's shade
may go from the colour. The painters and their params are listed at the top of `materials.py`
(flat, wood, copper, shell, stone, straw, rings, rope, metal, coal, glow) and of `brushes.py`
(plaster, slate, rock, cloth, leaf, thatch, painted, ember); `params.bake` tunes the weathering
of one material (`brushes.LOOKS` has the defaults a kind of surface).

## The gate

A loose piece must stand on the ground or touch, through a chain of touching pieces, something
that does (within `--touch`, 1 cm by default; hanging from a hook is touching). No triangle of no
area or thinner than `--thin`; no more than `--max-tris`; no node below the ground. It prints one
`MODEL` line and a `PROBLEM` line each, exits 1 on a problem, and with `--json` writes the
summary the catalogue page shows. With `--shot` it renders the model with its floating pieces in
red. Run it on every model after every build.

## The catalogue page

```
node catalogue/server.mjs --config <models.json> --port 8765
```

then `http://127.0.0.1:8765/`. Node only, no packages, listens on 127.0.0.1. What it shows and
the formats of `models.json` and the notes are in [catalogue/README.md](catalogue/README.md).

![The catalogue page with the market example: the well's picture of patches and its own
painted picture side by side, its status, notes and the gate](docs/catalogue.jpg)

The same page can also run on Cloudflare behind an email sign in, so models can be judged and
notes written from a phone. Models and the page go up with `node catalogue/sync.mjs push` and
`page`, never with a new deploy, and `sync notes` or `sync pull` read the notes and statuses
back: [catalogue/cloud/README.md](catalogue/cloud/README.md).

## Using it in a game

1. Copy this repository's files (without `.git`) whole into the game, for example into
   `tools/model-kit/`, `.gdignore` included, and note the commit copied. Change nothing in the
   copy for one game; a fix goes to the kit and is copied on.
2. Start the game's `materials.json` with the IDs its first model needs, and a `models.json`
   for the page.
3. Write the first model script with the parts table and the kit on its path:

   ```python
   HERE = os.path.dirname(os.path.abspath(__file__))
   sys.path.insert(0, os.path.join(HERE, "<relative path to>", "model-kit", "blender"))
   import builder as K
   import materials as M
   ```

   Build it with Blender 5.2 and run the gate on it.
4. Add a `.gdignore` (or your engine's equivalent) to the folders of scripts and data, so the
   engine does not import them.

A game with a builder class of its own can keep it: the kit works on anything with a bmesh `bm`
whose faces carry int layers `colour` (an index into `M.NAMES`) and `shade`, the attributes
`colour` and `shade` naming those layers, and `add(verts, faces, name, names=None,
per_face=False)`.

## Tests

```sh
pip install bpy==5.2.5 ruff
python -m unittest discover -s tests          # the builder, the gate, the bake
ruff check .
npm install && npm test                        # the catalogue (node --test) and Prettier
```

## Traps found so far

- Blender 5.2's `bmesh.ops.create_uvsphere` lists its faces in a different order each run. A
  script that gives each face its own random shade (`per_face=True`) then shades the sphere
  differently every build: sort the faces before adding them.
- A ray cast from just over a bent face's middle can hit the face itself; `cull_hidden` cuts
  bent faces into triangles first.
- A merge of doubles or a delete leaves bmesh indices stale: call `M.fresh(b)` before reading
  `v.index` (the kit's own steps do).
- Compare two builds by their data (positions, UVs, vertex colours, pixels), not by a hash of
  the file: the file drifts between runs.
- A cloth of two sheets must be closed along its rims, or the normals of both sheets turn one
  way and the back of one bakes black.
- Two parts with pictures of their own in one plane flicker in the game even when they did not
  with one flat colour each: `texels.paint` settles them, and `show_fights=True` paints where.

## Licence

MIT, see [LICENSE](LICENSE). Pull requests and issues are welcome; report a security problem
privately ([SECURITY.md](SECURITY.md)).
