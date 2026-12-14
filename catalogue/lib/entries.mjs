// What the page shows of each model and prop, built once from models.json and the files, for
// both hosts: the local server adds its own URLs and the notes files; sync.mjs adds the blob
// hashes and pushes the result as the cloud's entries, so both pages show the same numbers.
import fs from "node:fs";
import path from "node:path";
import { normalizeStatus, STATUSES, STATUS_LABELS } from "./config.mjs";
import { glbSummary, readCheck } from "./files.mjs";
import { notesDoc } from "./notes.mjs";

const exists = (file) => !!file && fs.existsSync(file);

// A model as the page shows it, without status, note count and URLs. `files` holds the
// absolute paths an entry names (not sent anywhere).
export function modelView(config, m) {
  const { rel } = config;
  return {
    id: m.id,
    name: m.name,
    group: m.group,
    status: m.status, // the starting status from models.json; a saved one wins
    script: rel(m.script),
    oldScale: m.oldScale,
    old: m.old ? { path: rel(m.old), exists: exists(m.old), from: m.oldFrom, summary: glbSummary(m.old) } : null,
    new: m.new ? { path: rel(m.new), exists: exists(m.new), summary: glbSummary(m.new) } : null,
    check: readCheck(m.check, rel),
    checkPath: rel(m.check),
    files: {
      old: exists(m.old) ? m.old : null,
      new: exists(m.new) ? m.new : null,
      script: exists(m.script) ? m.script : null,
    },
  };
}

// The props, from the props file when it exists, else from models.json; `usedIn` found in the
// model scripts that call the prop's function.
export function propsView(config, log = console) {
  const { rel } = config;
  let list = config.inlineProps;
  let source = "models.json";
  if (config.propsFile && fs.existsSync(config.propsFile)) {
    try {
      const j = JSON.parse(fs.readFileSync(config.propsFile, "utf8"));
      list = Array.isArray(j) ? j : j.props || [];
      source = rel(config.propsFile);
    } catch (e) {
      log.warn(`props file: ${e.message}`);
    }
  }
  const scripts = config.models
    .filter((m) => m.script && fs.existsSync(m.script))
    .map((m) => ({ id: m.id, text: fs.readFileSync(m.script, "utf8") }));
  const props = list.map((p) => {
    const id = String(p.id);
    const glb = p.glb ? path.resolve(config.root, p.glb) : null;
    const summary = glbSummary(glb);
    const ok = summary && !summary.error;
    const usedIn = Array.isArray(p.usedIn) ? p.usedIn.slice() : [];
    if (p.fn) {
      const re = new RegExp(`\\b(?:props|P)\\.${p.fn.replace(/[^A-Za-z0-9_]/g, "")}\\s*\\(`);
      for (const s of scripts) if (re.test(s.text) && !usedIn.includes(s.id)) usedIn.push(s.id);
    }
    return {
      id,
      name: p.name || id,
      fn: p.fn || null,
      glbPath: rel(glb),
      triangles: p.triangles ?? (ok ? summary.triangles : null),
      size: p.size ?? (ok ? summary.size : null),
      materials: p.materials ?? (ok ? summary.materials : []),
      usedIn,
      status: normalizeStatus(p.status, "no-idea"),
      description: p.description || "",
      files: { glb: exists(glb) ? glb : null },
    };
  });
  return { source, props };
}

// ---------- the local server's answers ----------

export function localModel(config, view) {
  const doc = notesDoc(config.notesDir, "model", view.id, view.status);
  const url = (side) => `/glb/${view.id}/${side}`;
  return {
    id: view.id,
    name: view.name,
    group: view.group,
    status: doc.status,
    noteCount: doc.notes.filter((n) => !n.done).length,
    script: view.script,
    scriptUrl: view.script ? `/script/${encodeURIComponent(view.id)}` : null,
    oldScale: view.oldScale,
    old: view.old
      ? {
          path: view.old.path,
          url: url("old"),
          exists: view.old.exists,
          from: view.old.from,
          summary: view.old.summary,
        }
      : null,
    new: view.new ? { path: view.new.path, url: url("new"), exists: view.new.exists, summary: view.new.summary } : null,
    check: view.check,
    checkPath: view.checkPath,
  };
}

export function localCatalogue(config) {
  return {
    title: config.title,
    statuses: STATUSES.map((k) => ({ id: k, label: STATUS_LABELS[k] })),
    notesDir: config.rel(config.notesDir),
    canCheck: !!config.checkCommand,
    host: "local",
    user: null,
    updated: null,
    models: config.models.map((m) => localModel(config, modelView(config, m))),
  };
}

export function localProps(config) {
  const { source, props } = propsView(config);
  return {
    source,
    props: props.map((p) => {
      const doc = notesDoc(config.notesDir, "prop", p.id, p.status);
      return {
        id: p.id,
        name: p.name,
        fn: p.fn,
        glb: p.files.glb ? `/glb/prop/${encodeURIComponent(p.id)}` : null,
        glbPath: p.glbPath,
        triangles: p.triangles,
        size: p.size,
        materials: p.materials,
        usedIn: p.usedIn,
        status: doc.status,
        noteCount: doc.notes.filter((n) => !n.done).length,
        description: p.description,
      };
    }),
  };
}

// ---------- the cloud's entries ----------

// `hashOf(file)` gives a file's sha256. Returns the entries and the files they name, by hash.
export function cloudEntries(config, hashOf) {
  const files = new Map(); // sha256 -> { file, type, owners: [model id or prop:<id>] }
  const blob = (file, type, owner) => {
    if (!file) return null;
    const sha = hashOf(file);
    if (!files.has(sha)) files.set(sha, { file, type, owners: [] });
    files.get(sha).owners.push(owner);
    return sha;
  };
  const models = config.models.map((m) => {
    const { files: f, ...v } = modelView(config, m);
    const entry = { ...v, scriptBlob: null };
    entry.scriptBlob = blob(f.script, "text/plain; charset=utf-8", m.id);
    if (entry.old) entry.old.blob = blob(f.old, "model/gltf-binary", m.id);
    if (entry.new) entry.new.blob = blob(f.new, "model/gltf-binary", m.id);
    return entry;
  });
  const { source, props: list } = propsView(config);
  const props = list.map(({ files: f, ...p }) => ({ ...p, glbBlob: blob(f.glb, "model/gltf-binary", `prop:${p.id}`) }));
  return { title: config.title, notesDir: config.rel(config.notesDir), propsSource: source, models, props, files };
}
