// The local notes and status files: <notesDir>/<id>.json for a model, <notesDir>/props/<id>.json
// for a prop (the format is in README.md).
import fs from "node:fs";
import path from "node:path";
import { normalizeStatus } from "./config.mjs";

export function notesFile(notesDir, kind, id) {
  return kind === "prop" ? path.join(notesDir, "props", `${id}.json`) : path.join(notesDir, `${id}.json`);
}

export function readNotes(notesDir, kind, id) {
  const file = notesFile(notesDir, kind, id);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function writeNotes(notesDir, kind, id, doc) {
  const file = notesFile(notesDir, kind, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

export function notesDoc(notesDir, kind, id, defaultStatus) {
  const doc = readNotes(notesDir, kind, id) || {};
  const notes = Array.isArray(doc.notes) ? doc.notes : [];
  numberNotes(notes);
  return {
    [kind === "prop" ? "prop" : "model"]: id,
    status: normalizeStatus(doc.status, defaultStatus),
    statusChanged: doc.statusChanged || null,
    notes,
  };
}

// A model's notes are numbered 1, 2, 3 in the order they were added, so "beacon, note 3" names
// one in a chat. A note from before the numbers gets the next free one. Returns the highest.
export function numberNotes(notes) {
  let top = notes.reduce((m, n) => Math.max(m, Number.isInteger(n.no) ? n.no : 0), 0);
  for (const n of notes) if (!Number.isInteger(n.no)) n.no = ++top;
  return top;
}

// Marks: spots tapped on the model, each [x, y, z] in the glTF file's own space (metres, Y up)
// of the note's side, old or new. At most 12, to a millimetre. Null when there are none.
export function cleanMarks(list) {
  if (!Array.isArray(list)) return null;
  const out = [];
  for (const p of list.slice(0, 12)) {
    if (
      !Array.isArray(p) ||
      p.length !== 3 ||
      !p.every((v) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e4)
    )
      continue;
    out.push(p.map((v) => Math.round(v * 1000) / 1000));
  }
  return out.length ? out : null;
}

// The view the marks were made from: turn and tilt in radians, zoom, the share of the
// model's height left by the cut (1 is the whole model), and the share of its depth cut away
// on the side facing the camera (0 is none).
export function cleanView(v) {
  if (!v || typeof v !== "object") return null;
  const ok = (x) => typeof x === "number" && Number.isFinite(x);
  if (!ok(v.yaw) || !ok(v.pitch) || !ok(v.zoom)) return null;
  const r = (x) => Math.round(x * 1000) / 1000;
  const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
  const turn = 2 * Math.PI;
  return {
    yaw: r(((v.yaw % turn) + turn) % turn),
    pitch: r(clamp(v.pitch, -0.2, 1.45)),
    zoom: r(clamp(v.zoom, 0.15, 4)),
    cut: r(ok(v.cut) ? clamp(v.cut, 0.02, 1) : 1),
    front: r(ok(v.front) ? clamp(v.front, 0, 0.95) : 0),
  };
}

// The ids that have a notes file, by kind.
export function listNoteIds(notesDir) {
  const ids = (dir) =>
    fs.existsSync(dir)
      ? fs
          .readdirSync(dir)
          .filter((f) => f.endsWith(".json"))
          .map((f) => f.slice(0, -5))
      : [];
  return { model: ids(notesDir), prop: ids(path.join(notesDir, "props")) };
}

export function newNoteId() {
  return `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function cleanText(s, max) {
  return String(s ?? "")
    .replace(/[\u2013\u2014]/g, "-")
    .slice(0, max); // no em or en dashes in notes
}
