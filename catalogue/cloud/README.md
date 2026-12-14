# The hosted catalogue

The model catalogue can also run on Cloudflare, so the owner can look at the models and write
notes and statuses from a phone. The page is the same `catalogue/page/` folder the local server
serves, and the Worker answers the same `/api/` calls, so the page works the same in both places.
Adding a model, approving one or changing the page never needs a new deploy of the Worker.

## What runs where

| Where | What |
| --- | --- |
| Cloudflare Access | Lets in only the people on its list (a code sent to their email). Adds a signed token to every request. |
| The Worker (`worker.js`) | One per game. Checks the Access token, serves the page, the blobs and `/api/`; serves `/agent/` to the build computer, checked by signature. |
| KV namespace (`BLOBS`) | Every file as a blob under `blob:<sha256>`: GLBs, model scripts, the page's files. |
| D1 database (`DB`) | The catalogue entries, statuses, notes, the page's file map and the list of blobs (`schema.sql`). |
| The build computer | Builds the models and runs the gate, then `node catalogue/sync.mjs push`. Reads the notes with `sync notes` or `sync pull`. |

The entries are computed on the build computer by the same code the local server uses
(`catalogue/lib/`): GLB summaries, the gate's JSON, the old model from git. The Worker stores
them as they come and adds the status and open note count at request time. Notes and statuses
are kept when a push drops a model, and come back when it returns.

Nothing in the Worker sends data anywhere: its only outgoing call is to the Access team's public
keys (`https://<team>.cloudflareaccess.com/cdn-cgi/access/certs`), read once an hour.

## Settings of the Worker

| Name | Kind | Value |
| --- | --- | --- |
| `DB` | D1 binding | the game's database |
| `BLOBS` | KV binding | the game's namespace |
| `ACCESS_TEAM_DOMAIN` | plain text | `<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | plain text | the Access application's audience (AUD) tag |
| `AGENT_KEYS` | plain text | a JSON list of agent public keys, `["<base64 of 32 bytes>"]` |
| `PEOPLE` | secret, optional | `{ "someone@example.com": "Alice" }`: the name a note is signed with |

Without `PEOPLE` a note is signed with the part of the email before `@`. The email itself is
never stored. A missing `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` or `AGENT_KEYS` makes every call
answer 500 naming it; the Worker never runs open.

## One-time setup on Cloudflare

All of it fits the free plans. The steps use the Cloudflare API (an API token with Workers,
D1, KV and Access edit rights on the account, kept out of git); the dashboard has the same
steps under the same names. `<acc>` is the account id.

1. **D1 database.** `POST /accounts/<acc>/d1/database` with `{ "name": "<game>-models" }`.
   Note its `uuid`. Run the schema: `POST /accounts/<acc>/d1/database/<uuid>/query` with
   `{ "sql": "<the text of schema.sql>" }` (or paste it into the D1 console). It is safe to
   run again after a schema change.
2. **KV namespace.** `POST /accounts/<acc>/storage/kv/namespaces` with
   `{ "title": "<game>-models-blobs" }`. Note its `id`.
3. **The agent key**, on the build computer (Windows):
   `node catalogue/sync.mjs key --new`. It keeps the private key in
   `%LOCALAPPDATA%\kiteharbor\model-kit\agent-key.dpapi`, protected by DPAPI for the current
   Windows user, and prints only the public key. That public key goes into `AGENT_KEYS`. On
   another computer set `MODEL_KIT_AGENT_KEY` to a PKCS8 PEM instead; each computer may have
   its own key, all listed in `AGENT_KEYS`. `key --public` prints the stored key's public half
   again.
4. **The Worker.** A multipart `PUT /accounts/<acc>/workers/scripts/<game>-models` with two
   parts: `worker.js` (this file, content type `application/javascript+module`) and
   `metadata` (JSON):

   ```json
   {
     "main_module": "worker.js",
     "compatibility_date": "2026-12-01",
     "bindings": [
       { "type": "d1", "name": "DB", "id": "<d1 uuid>" },
       { "type": "kv_namespace", "name": "BLOBS", "namespace_id": "<kv id>" },
       { "type": "plain_text", "name": "ACCESS_TEAM_DOMAIN", "text": "<team>.cloudflareaccess.com" },
       { "type": "plain_text", "name": "ACCESS_AUD", "text": "<aud tag, from step 6>" },
       { "type": "plain_text", "name": "AGENT_KEYS", "text": "[\"<public key>\"]" }
     ],
     "keep_bindings": ["secret_text"]
   }
   ```

   `keep_bindings` keeps the `PEOPLE` secret through later uploads. Set it once with
   `PUT /accounts/<acc>/workers/scripts/<game>-models/secrets` and
   `{ "name": "PEOPLE", "text": "{...}", "type": "secret_text" }`.
   Then switch the `workers.dev` address off, so the only way in is the custom domain behind
   Access: `POST /accounts/<acc>/workers/scripts/<game>-models/subdomain` with
   `{ "enabled": false }`.
5. **The custom domain.** `PUT /accounts/<acc>/workers/domains` with
   `{ "hostname": "<game>-models.<studio domain>", "service": "<game>-models", "zone_id": "<zone>", "environment": "production" }`
   (dashboard: the Worker, Settings, Domains and Routes, Add, Custom domain).
6. **Access for people.** Zero Trust, Access, Applications, Add an application, Self-hosted:
   the domain `<game>-models.<studio domain>`, the one-time PIN login method, and one Allow
   policy that includes the emails of the people who may look and write notes. Copy the
   application's audience (AUD) tag into `ACCESS_AUD` (step 4) and the team domain into
   `ACCESS_TEAM_DOMAIN`.
7. **Access for agents.** A second self-hosted application on the same domain with the path
   `agent/` (it covers `/agent/` and everything under it) and one policy whose action is
   Bypass, including Everyone. Access then lets the build computer through without a sign in,
   and the Worker checks every `/agent/` call's signature itself. The more specific path wins
   over the first application.
8. **The page**: `node catalogue/sync.mjs page --url https://<game>-models.<studio domain>`.
9. Put the address into the game's `models.json` so no command needs `--url`:
   `"cloud": { "url": "https://<game>-models.<studio domain>" }`.

## Adding or changing a model

Build the model, run the gate (the hosted page cannot run it: its "run the gate" call answers
501), then:

```
node tools/model-kit/catalogue/sync.mjs push --config <models.json>
```

It writes missing old GLBs from git, builds the entries as the local server would, uploads only
the files the cloud does not have yet (by sha256), and replaces the catalogue. It prints one line
per model (`new`, `changed`, `same`), the props that changed, the models the push dropped, and
the page address. `--only crate,barrel` still sends the whole list but uploads only those models'
files; another model whose files are not in the cloud keeps its last pushed entry.

## How the owner approves

On the page: the status menu of a model (final, not final, in work, no idea yet) and its notes,
pinned to the model, to a part or to marks tapped on the model. Each change is saved at once in
D1. A note's "Copy link" (`#model=<id>&note=<n>`) is how the owner points at it in a chat.

## How an agent reads notes and approvals

- `node catalogue/sync.mjs notes --config <models.json>`: every model's status and its open
  notes (`--all` for done ones too, `--json` for a program), each with its number (`#3`) and
  its marks in the GLB's space and in Blender's world. A link the owner pastes,
  `#model=beacon&note=3`, is note `#3` of `beacon` there.
- `node catalogue/sync.mjs pull --config <models.json>`: writes the cloud's notes and statuses
  into the local notes files (`<notesDir>/<id>.json`), in the format of `../README.md`. The cloud
  wins for a note with the same id and for a status set in the cloud; a local note the cloud
  lacks is kept and listed.
- `node catalogue/sync.mjs done <model> <noteId or number>` ticks a note done; `status <model> <status>`
  sets a status (`--prop` for a prop). The author of a note an agent adds is `lead`.
- Or SQL, through a Cloudflare API session (`POST /accounts/<acc>/d1/database/<uuid>/query`):

  ```sql
  -- open notes
  SELECT kind, target, no, id, part, side, marks, view, author, created, text
  FROM notes WHERE done = 0 ORDER BY kind, target, no;
  -- statuses set on the page or by an agent (a model without a row has its models.json status)
  SELECT kind, id, status, changed FROM statuses ORDER BY kind, id;
  ```

## Updating the page versus the Worker

- **The page** (`catalogue/page/**`): `node catalogue/sync.mjs page`. It uploads the files that
  changed and replaces the page's file map. HTML is served with `no-store`, the other page files
  with a five minute cache, so a reload shows the new page within minutes.
- **The Worker** (`worker.js`): a new upload as in step 4. Only needed when the Worker itself
  changes. `schema.sql` is run again when it changes.

## The agent API

Every call carries `X-Agent-Time` (milliseconds since 1970) and `X-Agent-Signature`: the base64
Ed25519 signature of the UTF-8 text `METHOD\nPATH_WITH_QUERY\nTIME\nSHA256_HEX_OF_BODY` (the
sha256 of an empty body for a GET). The time must be within 5 minutes of the Worker's.

| Request | Does |
| --- | --- |
| `POST /agent/blobs/missing` | `{ hashes: [...] }` -> `{ missing: [...] }` |
| `PUT /agent/blobs/<sha256>` | the bytes, with their `Content-Type`; refused when the sha256 differs; 25 MiB at most |
| `GET /agent/catalogue` | the stored entries as pushed, with title, updated, who |
| `PUT /agent/catalogue` | `{ title, notesDir, propsSource, who, models: [...], props: [...] }`; refused whole (400 with `missing`) when an entry names a blob not uploaded |
| `PUT /agent/page` | `{ files: { "<path>": "<sha256>" } }`; must hold `index.html` |
| `GET /agent/notes` | `{ models: { <id>: <notes file> }, props: {...} }` for every id with a status or notes |
| `/agent/model/<id>/...`, `/agent/prop/<id>/...` | the notes and status calls of `/api/`, also for a model a push dropped |

The page's own calls are those of `../README.md`; `/blob/<sha256>` serves a blob (an extension
after the hash is ignored) with a one year immutable cache, and `/script/<id>` redirects to the
model script's blob.

## Free plan limits

Nothing here bills: Workers, KV and D1 all stay on their free plans, which stop serving rather
than charge when a daily limit is reached. The limits that matter (check the current numbers on
Cloudflare's pricing pages before relying on them):

| Product | Free limit | What the catalogue uses |
| --- | --- | --- |
| Workers | 100,000 requests a day, 10 ms CPU a request | a page view is about 10 requests plus one per GLB shown |
| KV | 100,000 reads and 1,000 writes a day, 1 GB stored, 25 MiB a value | one write per new file in a push; repeat reads of a blob come from the Cache API |
| D1 | 5 million rows read and 100,000 rows written a day, 500 MB a database, 50 queries a request | at most 5 queries a request; a push writes one row per model and prop |

The Worker hashes every uploaded file to check it. On the free plan's 10 ms of CPU a very large
file (several MiB) can exceed that; the models of this kit are far smaller. If an upload of a
big file fails with a CPU limit error, push it again later or split the model.
