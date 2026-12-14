# Model catalogue

A web page for models built in code: every model of a game in one list with its status, the
old model and the new one side by side in 3D, their triangle counts, the geometry gate's
summary, the parts and materials, and notes pinned to a model or to one of its parts. A tiny
local server serves the page and the GLBs and keeps the notes and statuses as JSON files, so the
next build agent reads them before its pass. The same page also runs hosted on Cloudflare
behind an email sign in (`cloud/README.md`).

The kit knows nothing of any game: a game supplies a `models.json`. The folder holds:

| Path | What it is |
| --- | --- |
| `page/` | the page: `index.html`, `app.js`, `style.css`, and `vendor/workbench-ui/`, a copy of the studio's Workbench UI (refresh it with `scripts/update-workbench-ui.mjs`) |
| `server.mjs` | the local server |
| `lib/`, `glb.mjs` | what the local server and `sync.mjs` share: config, GLB summaries, entries, notes files |
| `cloud/` | the hosted copy: one Worker, its D1 schema, its README |
| `sync.mjs` | pushes models and the page to the hosted copy, reads its notes |
| `test/` | `node --test "catalogue/test/*.test.mjs"` |

- Node only (tested with 24), no npm packages: `node:http`, `node:fs`, `node:child_process`
  (for `git show` and the optional gate command).
- The server listens on `127.0.0.1` only and sends nothing anywhere. The page loads three.js
  0.170.0 from jsDelivr (pinned in the import map in `index.html`); everything else comes from
  the local server.

## Start it

From the game's repository root:

```
node tools/model-kit/catalogue/server.mjs --config <models.json> --port 8765
```

then open `http://127.0.0.1:8765/`. `--port` defaults to 8765. The page reads `models.json`
again on every reload, so a new model or a changed path needs no restart. A link can open a
model directly: `http://127.0.0.1:8765/#model=<id>`; `#tab=props` opens the Props tab.

On start the server writes each missing old GLB from git history (`oldFrom`, below).

## What the page does

The page is built on the studio's Workbench UI: a bar on top, the list on the left, the views
in the middle and the model's status and notes on the right. The two side panels fold away
(the buttons in the bar, or Ctrl+B); below 900 px wide they open over the views, and on a phone
held upright the two views stand one above the other. Light and dark themes follow the system
until the switch in the bar is used. The address keeps the state (`#model=pier`,
`&q=`, `&status=`, `&material=`, `&view=new`, `&part=`, `&cut=0.45`, `&note=3`), so a link
opens the same view; `&note=3` turns the camera to where note 3's marks were made.

- **List** (left): every model in its group with a small picture, its status as a word and a
  colour (final, not final, in work, no idea yet), its new triangle count, the gate's mark (a
  tick when nothing it found shows in the game, a warning when something may; none on a Final
  model) and the number of open notes. A search box, the status counts (each one a filter) and
  a material filter sit above it. Arrow keys, Home and End move in the list; `[` and `]` step
  from anywhere, T turns or stops, R resets the view. The pictures are drawn once in the browser
  and kept in its storage.
- **Old and new** (middle): both GLBs in 3D, turning together; drag on either to turn and tilt
  both, the wheel zooms both. A 1.8 m figure stands beside each for scale (the checkbox hides
  it). The old model is scaled to the new one's largest dimension unless `oldScale` says
  otherwise, and the view says by how much. The camera's near and far planes follow its
  distance, so walls a millimetre apart do not flicker in the page (they may in the game).
- **Cut**: the slider on the right of each view draws only what is below that share of the
  model's height, and both faces of every wall, so a house shows its rooms from above. Both
  views cut together; C cuts at half height or undoes it, R resets it. **Side**, the slider
  along the bottom, cuts away the side of the model that faces the camera, as deep as it is
  slid, so a building shows its rooms from the front; the cut turns with the view, and moving
  it stops the turning. V cuts half the depth or undoes it.
- **Status and notes** (right): the status as four tiles, saved at once (Final approves the
  model); the notes; a table of triangles, parts, materials and file size, old against new;
  then the gate, the parts, the materials and the files.
- **Gate**: what `check_model.py --json` found in the model, in plain words for whoever
  approves it, each with how much it shows: **Seen** (likely seen in the game: a piece hanging
  in the air 5 cm or more from the rest, too many triangles), **Close** (seen only up close: a
  gap of 1 to 5 cm, a model going under the ground, a broken triangle), **Hidden** (a gap under
  1 cm, a piece lying on the ground, a dip of a few cm into the ground). Seen ones are listed,
  the rest folded; Show puts a mark where a finding is on the new model. "For the 3D artist"
  holds the gate's own lines and numbers. A Final model's gate is not a warning: the pill says
  Approved. "Not checked" when there is no answer; with `checkCommand` in `models.json` a
  button runs the gate and stores its answer.
- **Marks**: a tap (a click that does not drag) on either model puts a numbered mark on that
  spot, up to 12 for one note; a tap on a dashed mark takes it away. The next note added keeps
  the marks, the part under the first one and the camera and cut they were made from. A note's
  marks show on the model with its number while it is open; tapping one opens the note, and
  the number beside the note turns the camera back to them.
- **Part**: click a part in the parts list, or a note's part, to tint it orange and see its
  name, triangles and materials. A part is a glTF node that carries a mesh, so a model exported
  as one joined object has one part.
- **Notes**: write a note for the model (Ctrl+Enter adds it); with marks it keeps them, with a
  part picked it is pinned to that part. Notes are numbered per model (1, 2, 3); "Copy link"
  gives the note's address to paste in a chat. A note can be ticked done, edited or deleted. "Notes by" in the bar says who
  writes (owner or lead); on the hosted page the signed-in person writes, and the bar shows
  their name and a Sign out link.
- **Materials** (right, folded): the model's materials. Clicking one filters the list to the
  models that use it and tints that material's meshes in the views.
- **Props** tab: the shared prop kit's parts with triangles, size, the models that use them,
  a status and notes; a prop with a GLB is shown in 3D.

## models.json

Paths are relative to `root`, and `root` is relative to the folder of `models.json`.

```json
{
  "title": "My game models",
  "root": "../../..",
  "notesDir": "tools/models/catalogue/notes",
  "checkDir": "build/model-kit/check",
  "checkCommand": ["blender", "-b", "--factory-startup", "--python",
                   "tools/model-kit/blender/check_model.py", "--", "{glb}", "--json"],
  "propsFile": "build/model-kit/props.json",
  "props": [
    { "id": "barrel", "name": "Barrel", "fn": "barrel", "status": "no idea yet" }
  ],
  "models": [
    {
      "id": "crate",
      "name": "Crate of sparks",
      "group": "props",
      "status": "not final",
      "new": "assets/models/crate.glb",
      "old": "build/model-kit/old/crate.glb",
      "oldFrom": "7a9107ef^:assets/models/crate.glb",
      "oldScale": "fit",
      "script": "tools/models/crate.py",
      "check": "build/model-kit/check/crate.json"
    }
  ]
}
```

| Field | Meaning |
| --- | --- |
| `title` | the page's title |
| `root` | the repository root, relative to this file; default its own folder |
| `notesDir` | where notes and statuses are kept; default `notes/` next to `models.json` |
| `checkDir` | where the gate's JSON is read: `<checkDir>/<id>.json`, unless a model names its own `check` |
| `checkCommand` | optional: the gate as a command line; `{glb}`, `{id}` and `{root}` are filled in. The last line of its output that parses as JSON (or the JSON block that ends it) is stored as the model's check file |
| `propsFile` | optional: a JSON file listing the props (a list, or `{ "props": [...] }`); when it exists it wins over `props` |
| `props` | the props listed here when there is no `propsFile` |
| `models[].id` | letters, digits, `_`, `.`, `-`; names the notes file |
| `models[].status` | the starting status: `final`, `not final`, `in work`, `no idea yet`; a saved status wins |
| `models[].new`, `old` | the GLBs; either may be missing |
| `models[].oldFrom` | `<rev>:<path>` for `git show`: the server writes `old` from it when `old` is missing |
| `models[].oldScale` | `"fit"` (default: the old model's largest dimension made the new one's) or a number |
| `models[].script` | the script that builds the model; the page links to it |
| `models[].group` | free text, for the game's own use |

A prop: `id`, `name`, `fn` (the function in the prop kit: the server lists the model scripts
that call `props.<fn>(` or `P.<fn>(` as "used in"), `usedIn` (model ids, added to what the
search finds), `glb` (optional; triangles, size and materials are then read from it),
`triangles`, `size` (`[x, y, z]` in metres), `materials`, `status`, `description`.

The gate's JSON, one object per model (a list or `{ "results": [...] }` takes its first item):

```json
{ "triangles": 2206, "parts": 1, "islands": 41, "materials": ["Palette", "Glass"],
  "problems": ["island 7 floats 0.03 m above the ground"] }
```

`materials` may be a count or a list of names; `problems` is a list of lines, empty when it
passes.

## Notes and statuses

One file a model, `<notesDir>/<id>.json`, and one a prop, `<notesDir>/props/<id>.json`, written
whole on every change (through a temporary file, then renamed):

```json
{
  "model": "house",
  "status": "in-work",
  "statusChanged": "2026-12-12T20:06:44.000Z",
  "notes": [
    {
      "id": "nmxkuh3utclk4",
      "no": 1,
      "part": "Attic",
      "side": "new",
      "marks": [[-1.098, 1.519, 0.79]],
      "view": { "yaw": 0.6, "pitch": 1, "zoom": 1, "cut": 0.45, "front": 0 },
      "text": "The roof straw reads too yellow next to the old one",
      "author": "owner",
      "created": "2026-12-12T20:06:44.000Z",
      "done": false
    }
  ]
}
```

`status` is one of `final`, `not-final`, `in-work`, `no-idea`. A note's `no` is its number on
the page, 1, 2, 3 per model in the order added (a note from before the numbers gets the next
free one when the file is next written). `part` is the glTF node name (`null` for the whole
model) and `side` says whether it was picked on the `new` or the `old` model. `marks`, when
there are any, are the tapped spots as `[x, y, z]` in that side's GLB file space (metres, Y up;
Blender's world is `(x, -z, y)`), and `view` the camera turn and tilt in radians, the zoom, the
height cut (`cut`, the share of the height drawn) and the side cut (`front`, the share of the
depth cut away towards the camera) they were made from. A build agent reads the notes whose `done` is false before its pass, and may tick
them done itself by setting `done` to true in the file (or through the API below).

## The server's API

| Request | Does |
| --- | --- |
| `GET /api/catalogue` | the models with summaries, statuses, open note counts and gate results; each model's `scriptUrl` (`/script/<id>` here, `null` without a script); `host` (`"local"` here, `"cloud"` for the hosted copy in `cloud/`), `user` (`null` here, `{ name }` of the signed-in person there) and `updated` (`null` here, the time of the last push there) |
| `GET /api/props` | the props |
| `GET /api/model/<id>/notes` | the model's notes file (or an empty one) |
| `POST /api/model/<id>/notes` | adds a note: `{ text, author, part, side, marks, view }`; it gets the next `no` |
| `PATCH /api/model/<id>/notes/<noteId>` | `{ done }` or `{ text }` |
| `DELETE /api/model/<id>/notes/<noteId>` | removes a note |
| `PUT /api/model/<id>/status` | `{ status }` |
| `POST /api/model/<id>/check` | runs `checkCommand` on the new GLB |
| `/api/prop/<id>/...` | the same notes and status calls for a prop |
| `GET /glb/<id>/old`, `/glb/<id>/new`, `/glb/prop/<id>` | the GLB files |
| `GET /script/<id>` | the model's script as text |
