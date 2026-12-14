-- The hosted model catalogue's database (Cloudflare D1). Safe to run again: every statement
-- only creates what is missing. Run it once per game:
--   wrangler d1 execute <db> --remote --file catalogue/cloud/schema.sql
-- or paste it into the D1 console.

-- The catalogue as the last push left it: one row per model or prop, in the pushed order.
-- `entry` is the JSON the build computer made (summaries, gate result, blob hashes).
CREATE TABLE IF NOT EXISTS entries (
  kind TEXT NOT NULL,            -- 'model' or 'prop'
  id TEXT NOT NULL,
  position INTEGER NOT NULL,
  entry TEXT NOT NULL,
  PRIMARY KEY (kind, id)
);

-- Single values: title, notesDir, propsSource, page (JSON map of page path to sha256),
-- updated (ISO time of the last push) and who (who pushed).
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- A status the owner or an agent set. Kept when a push drops the model.
CREATE TABLE IF NOT EXISTS statuses (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  status TEXT NOT NULL,          -- final, not-final, in-work, no-idea
  changed TEXT,                  -- ISO time
  PRIMARY KEY (kind, id)
);

-- Notes pinned to a model or prop, or to one of its parts. Kept when a push drops the model.
-- A database made before note numbers and marks (December 2026) takes the last three columns
-- once, by hand:
--   ALTER TABLE notes ADD COLUMN no INTEGER;
--   ALTER TABLE notes ADD COLUMN marks TEXT;
--   ALTER TABLE notes ADD COLUMN view TEXT;
CREATE TABLE IF NOT EXISTS notes (
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  target TEXT NOT NULL,          -- the model or prop id
  part TEXT,                     -- glTF node name, NULL for the whole model
  side TEXT,                     -- 'new', 'old' or NULL
  text TEXT NOT NULL,
  author TEXT NOT NULL,          -- a name, never an email
  created TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0,
  done_at TEXT,
  no INTEGER,                    -- 1, 2, 3 per model in the order added; NULL on older rows
  marks TEXT,                    -- JSON [[x, y, z], ...] in the side's glTF file space, or NULL
  view TEXT,                     -- JSON {yaw, pitch, zoom, cut} the marks were made from
  PRIMARY KEY (kind, target, id)
);
CREATE INDEX IF NOT EXISTS notes_open ON notes (kind, target, done);

-- Which blobs KV holds, so a push can ask what is missing without reading KV.
CREATE TABLE IF NOT EXISTS blobs (
  sha TEXT PRIMARY KEY,          -- sha256 hex of the bytes, the KV key is 'blob:<sha>'
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  created TEXT NOT NULL
);
