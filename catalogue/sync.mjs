// The build computer's side of the hosted catalogue (cloud/worker.js): push models and the
// page, read the owner's notes and statuses. Node 24, no npm packages. Every call to the
// Worker's /agent/ API is signed with this computer's Ed25519 key.
//
//   node catalogue/sync.mjs push   --config <models.json> [--url <base>] [--only id,id]
//   node catalogue/sync.mjs page   [--url <base>] [--config <models.json>]
//   node catalogue/sync.mjs pull   --config <models.json> [--url <base>]
//   node catalogue/sync.mjs notes  --config <models.json> [--url <base>] [--json] [--all]
//   node catalogue/sync.mjs done   <model> <noteId or number> [--prop] [--config <models.json> | --url <base>]
//   node catalogue/sync.mjs status <model> <status> [--prop] [--config <models.json> | --url <base>]
//   node catalogue/sync.mjs key --new [--force] [--key-file <file>]
//   node catalogue/sync.mjs key --public [--key-file <file>]
//
// The base URL: --url, else `cloud.url` in models.json. The private key: env
// MODEL_KIT_AGENT_KEY (PKCS8 PEM), else --key-file (a PEM, or a file `key --new` wrote), else
// %LOCALAPPDATA%\kiteharbor\model-kit\agent-key.dpapi (the PEM protected with Windows DPAPI for
// the current user). The private key is never printed nor written unprotected.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadConfig, normalizeStatus, STATUSES } from "./lib/config.mjs";
import { extractOldGlbs } from "./lib/files.mjs";
import { cloudEntries } from "./lib/entries.mjs";
import { listNoteIds, readNotes, writeNotes } from "./lib/notes.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PAGE_DIR = path.join(HERE, "page");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".glb": "model/gltf-binary",
};

const USAGE = `usage:
  node catalogue/sync.mjs push   --config <models.json> [--url <base>] [--only id,id]
  node catalogue/sync.mjs page   [--url <base>] [--config <models.json>]
  node catalogue/sync.mjs pull   --config <models.json> [--url <base>]
  node catalogue/sync.mjs notes  --config <models.json> [--url <base>] [--json] [--all]
  node catalogue/sync.mjs done   <model> <noteId or number> [--prop] [--config <models.json> | --url <base>]
  node catalogue/sync.mjs status <model> <status> [--prop] [--config <models.json> | --url <base>]
  node catalogue/sync.mjs key --new [--force] [--key-file <file>]
  node catalogue/sync.mjs key --public [--key-file <file>]`;

class UsageError extends Error {}

function parseArgs(argv) {
  const args = { _: [] };
  const valued = { "--config": "config", "--url": "url", "--only": "only", "--key-file": "keyFile" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (valued[a]) {
      if (i + 1 >= argv.length) throw new UsageError(`${a} needs a value`);
      args[valued[a]] = argv[++i];
    } else if (["--json", "--all", "--prop", "--new", "--public", "--force"].includes(a)) args[a.slice(2)] = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else if (a.startsWith("--")) throw new UsageError(`unknown option ${a}`);
    else args._.push(a);
  }
  return args;
}

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

// Sorted keys, so two entries compare by content and not by key order.
function canon(v) {
  if (Array.isArray(v)) return `[${v.map(canon).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .filter((k) => v[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canon(v[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

// ---------- the key ----------

function defaultKeyFile(env) {
  return path.join(
    env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
    "kiteharbor",
    "model-kit",
    "agent-key.dpapi",
  );
}

// Runs a PowerShell script with `input` on its stdin and returns its stdout.
function powershell(script, input) {
  return new Promise((resolve, reject) => {
    const child = spawn("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { windowsHide: true });
    const out = [];
    const err = [];
    child.stdout.on("data", (c) => out.push(c));
    child.stderr.on("data", (c) => err.push(c));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
      else
        reject(new Error(`powershell failed (${code}): ${Buffer.concat(err).toString("utf8").trim().slice(0, 300)}`));
    });
    child.stdin.end(input);
  });
}

function needWindows() {
  if (process.platform !== "win32")
    throw new Error("a DPAPI key file works on Windows only: set MODEL_KIT_AGENT_KEY instead");
}

async function dpapiProtect(plain) {
  needWindows();
  const script =
    "$t = [Console]::In.ReadToEnd(); ConvertTo-SecureString -String $t -AsPlainText -Force | ConvertFrom-SecureString";
  return (await powershell(script, plain)).trim();
}

async function dpapiUnprotect(text) {
  needWindows();
  const script =
    "$s = ConvertTo-SecureString -String ([Console]::In.ReadToEnd().Trim()); " +
    "[Console]::Out.Write([System.Net.NetworkCredential]::new('', $s).Password)";
  return powershell(script, text);
}

async function readKeyFile(file) {
  const text = fs.readFileSync(file, "utf8");
  return text.includes("-----BEGIN") ? text : dpapiUnprotect(text);
}

async function privateKey(ctx, args) {
  let pem = ctx.env.MODEL_KIT_AGENT_KEY ? ctx.env.MODEL_KIT_AGENT_KEY.replace(/\\n/g, "\n") : null;
  if (!pem && args.keyFile) pem = await readKeyFile(args.keyFile);
  if (!pem && fs.existsSync(defaultKeyFile(ctx.env))) pem = await readKeyFile(defaultKeyFile(ctx.env));
  if (!pem)
    throw new Error(
      "no agent key: set MODEL_KIT_AGENT_KEY, pass --key-file, or make one with: node catalogue/sync.mjs key --new",
    );
  let key;
  try {
    key = crypto.createPrivateKey(pem);
  } catch {
    throw new Error("the agent key is not a PKCS8 PEM private key");
  }
  if (key.asymmetricKeyType !== "ed25519") throw new Error("the agent key is not an Ed25519 key");
  return key;
}

const publicKeyText = (key) =>
  Buffer.from(crypto.createPublicKey(key).export({ format: "jwk" }).x, "base64url").toString("base64");

async function keyCommand(ctx, args) {
  if (args.new) {
    const file = args.keyFile || defaultKeyFile(ctx.env);
    if (fs.existsSync(file) && !args.force)
      throw new Error(`${file} exists: keep it, or pass --force to replace it (the old key then stops working)`);
    const { privateKey: priv } = crypto.generateKeyPairSync("ed25519");
    const protectedText = await dpapiProtect(priv.export({ type: "pkcs8", format: "pem" }));
    if (!/^[0-9a-f]+$/i.test(protectedText)) throw new Error("DPAPI gave no protected text");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, protectedText + "\n", "utf8");
    ctx.err(`private key protected for this Windows user in ${file}`);
    ctx.out(publicKeyText(priv));
    return;
  }
  if (args.public) return ctx.out(publicKeyText(await privateKey(ctx, args)));
  throw new UsageError("key: --new or --public");
}

// ---------- the agent API ----------

async function agent(ctx, args, config) {
  const base = (args.url || (config && config.cloudUrl) || "").replace(/\/+$/, "");
  if (!base) throw new UsageError("no --url and no cloud.url in models.json");
  if (!/^https?:\/\//.test(base)) throw new UsageError(`not a URL: ${base}`);
  const key = await privateKey(ctx, args);
  const call = async (method, pathWithQuery, body, contentType = "application/json") => {
    const bytes =
      body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body), "utf8");
    const url = new URL(base + pathWithQuery);
    const time = String(Date.now());
    const message = `${method}\n${url.pathname}${url.search}\n${time}\n${sha256(bytes)}`;
    const signature = crypto.sign(null, Buffer.from(message, "utf8"), key).toString("base64");
    const headers = { "X-Agent-Time": time, "X-Agent-Signature": signature };
    if (method !== "GET") headers["Content-Type"] = contentType;
    const res = await ctx.fetch(url.href, { method, headers, body: method === "GET" ? undefined : bytes });
    const text = await res.text();
    let j;
    try {
      j = JSON.parse(text);
    } catch {
      j = { error: text.slice(0, 300) };
    }
    if (!res.ok) {
      const missing = Array.isArray(j.missing) ? ` (missing: ${j.missing.join(", ")})` : "";
      throw new Error(`${method} ${url.pathname}: ${res.status} ${j.error || res.statusText}${missing}`);
    }
    return j;
  };
  return { base, call };
}

// Uploads the blobs the Worker lacks among `files` (sha -> { file | bytes, type }) that
// `wanted(sha)` allows; returns the hashes still missing and how many went up.
async function uploadBlobs(call, files, wanted = () => true) {
  const { missing } = await call("POST", "/agent/blobs/missing", { hashes: [...files.keys()] });
  let sent = 0;
  let bytes = 0;
  const still = [];
  for (const sha of missing) {
    const f = files.get(sha);
    if (!wanted(sha)) {
      still.push(sha);
      continue;
    }
    const body = f.bytes || fs.readFileSync(f.file);
    if (sha256(body) !== sha) throw new Error(`${f.file} changed while pushing: run again`);
    await call("PUT", `/agent/blobs/${sha}`, body, f.type);
    sent++;
    bytes += body.length;
  }
  return { still, sent, bytes };
}

const mib = (n) => `${(n / 1024 / 1024).toFixed(2)} MiB`;

async function push(ctx, args) {
  if (!args.config) throw new UsageError("push needs --config <models.json>");
  const config = loadConfig(args.config);
  const { base, call } = await agent(ctx, args, config);
  await extractOldGlbs(config, { log: ctx.out, warn: ctx.err });
  const hashes = new Map();
  const hashOf = (file) => {
    if (!hashes.has(file)) hashes.set(file, sha256(fs.readFileSync(file)));
    return hashes.get(file);
  };
  const built = cloudEntries(config, hashOf);
  const only = args.only
    ? new Set(
        args.only
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      )
    : null;
  if (only) {
    const unknown = [...only].filter((id) => !config.models.some((m) => m.id === id));
    if (unknown.length) throw new UsageError(`--only: no such model: ${unknown.join(", ")}`);
  }
  const previous = await call("GET", "/agent/catalogue");
  const before = new Map([
    ...previous.models.map((e) => [`model/${e.id}`, e]),
    ...previous.props.map((e) => [`prop/${e.id}`, e]),
  ]);

  const wanted = (sha) => !only || built.files.get(sha).owners.some((o) => only.has(o));
  const { still, sent, bytes } = await uploadBlobs(call, built.files, wanted);

  // An entry outside --only whose files are not uploaded keeps the cloud's last entry, or
  // goes up without those files when the cloud has none.
  const missing = new Set(still);
  const kept = new Set();
  const settle = (kind, e, names) => {
    if (!names(e).some((sha) => sha && missing.has(sha))) return e;
    const prev = before.get(`${kind}/${e.id}`);
    kept.add(`${kind}/${e.id}`);
    if (prev) return prev;
    const copy = structuredClone(e);
    for (const side of ["old", "new"]) if (copy[side] && missing.has(copy[side].blob)) copy[side].blob = null;
    if (missing.has(copy.scriptBlob)) copy.scriptBlob = null;
    if (missing.has(copy.glbBlob)) copy.glbBlob = null;
    return copy;
  };
  const models = built.models.map((e) =>
    settle("model", e, (x) => [x.scriptBlob, x.old && x.old.blob, x.new && x.new.blob]),
  );
  const props = built.props.map((e) => settle("prop", e, (x) => [x.glbBlob]));

  const result = await call("PUT", "/agent/catalogue", {
    title: built.title,
    notesDir: built.notesDir,
    propsSource: built.propsSource,
    who: os.hostname(),
    models,
    props,
  });

  const line = (kind, e) => {
    const prev = before.get(`${kind}/${e.id}`);
    const state = kept.has(`${kind}/${e.id}`)
      ? prev
        ? "kept (not in --only)"
        : "new, without files (not in --only)"
      : !prev
        ? "new"
        : canon(prev) === canon(e)
          ? "same"
          : "changed";
    const tris = e.new && e.new.summary && e.new.summary.triangles;
    return `${kind === "prop" ? "prop " : ""}${e.id}: ${state}${tris ? ` (${tris} triangles)` : ""}`;
  };
  for (const e of models) ctx.out(line("model", e));
  for (const e of props) if (line("prop", e).indexOf(": same") < 0) ctx.out(line("prop", e));
  const ids = new Set([...models.map((e) => `model/${e.id}`), ...props.map((e) => `prop/${e.id}`)]);
  for (const k of before.keys())
    if (!ids.has(k)) ctx.out(`${k.replace("/", " ")}: dropped (its notes and status stay)`);
  ctx.out(`pushed ${result.models} models and ${result.props} props, ${sent} files uploaded (${mib(bytes)}): ${base}/`);
}

async function pushPage(ctx, args) {
  const config = args.config ? loadConfig(args.config) : null;
  const { base, call } = await agent(ctx, args, config);
  const files = new Map();
  const map = {};
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, d.name);
      if (d.isDirectory()) walk(full);
      else if (d.isFile()) {
        const bytes = fs.readFileSync(full);
        const sha = sha256(bytes);
        const rel = path.relative(PAGE_DIR, full).split(path.sep).join("/");
        map[rel] = sha;
        files.set(sha, {
          file: full,
          bytes,
          type: TYPES[path.extname(full).toLowerCase()] || "application/octet-stream",
        });
      }
    }
  };
  walk(ctx.pageDir || PAGE_DIR);
  const { sent, bytes } = await uploadBlobs(call, files);
  await call("PUT", "/agent/page", { files: map });
  ctx.out(`page: ${Object.keys(map).length} files, ${sent} uploaded (${mib(bytes)}): ${base}/`);
}

async function pull(ctx, args) {
  if (!args.config) throw new UsageError("pull needs --config <models.json>");
  const config = loadConfig(args.config);
  const { call } = await agent(ctx, args, config);
  const cloud = await call("GET", "/agent/notes");
  let written = 0;
  let same = 0;
  const localOnly = [];
  const seen = { model: new Set(), prop: new Set() };
  for (const [kind, docs] of [
    ["model", cloud.models],
    ["prop", cloud.props],
  ]) {
    for (const [id, doc] of Object.entries(docs)) {
      seen[kind].add(id);
      const local = readNotes(config.notesDir, kind, id);
      const localNotes = local && Array.isArray(local.notes) ? local.notes : [];
      const inCloud = new Set(doc.notes.map((n) => n.id));
      const keep = localNotes.filter((n) => !inCloud.has(n.id));
      for (const n of keep) localOnly.push({ kind, id, note: n });
      const notes = [...doc.notes, ...keep].sort((a, b) => String(a.created).localeCompare(String(b.created)));
      const next = {
        [kind]: id,
        status: doc.statusChanged ? doc.status : normalizeStatus(local && local.status, doc.status),
        statusChanged: doc.statusChanged || (local && local.statusChanged) || null,
        notes,
      };
      if (local && canon(local) === canon(next)) same++;
      else {
        writeNotes(config.notesDir, kind, id, next);
        written++;
      }
    }
  }
  const ids = listNoteIds(config.notesDir);
  for (const kind of ["model", "prop"]) {
    for (const id of ids[kind]) {
      if (seen[kind].has(id)) continue;
      const local = readNotes(config.notesDir, kind, id);
      for (const n of (local && local.notes) || []) localOnly.push({ kind, id, note: n });
    }
  }
  ctx.out(`pulled: ${written} notes files written, ${same} unchanged, in ${config.rel(config.notesDir)}`);
  if (localOnly.length) {
    ctx.out(`kept, only in the local files (${localOnly.length}):`);
    for (const { kind, id, note } of localOnly)
      ctx.out(`  ${kind} ${id} ${note.id}: ${String(note.text).slice(0, 80)}`);
  }
}

async function notes(ctx, args) {
  if (!args.config) throw new UsageError("notes needs --config <models.json>");
  const config = loadConfig(args.config);
  const { call } = await agent(ctx, args, config);
  const cloud = await call("GET", "/agent/notes");
  const pick = (doc) => ({
    status: doc.status,
    statusChanged: doc.statusChanged,
    notes: doc.notes.filter((n) => args.all || !n.done),
  });
  const models = {};
  for (const m of config.models)
    models[m.id] = pick(cloud.models[m.id] || { status: m.status, statusChanged: null, notes: [] });
  for (const [id, doc] of Object.entries(cloud.models)) if (!models[id]) models[id] = { ...pick(doc), dropped: true };
  const props = Object.fromEntries(Object.entries(cloud.props).map(([id, doc]) => [id, pick(doc)]));
  if (args.json) return ctx.out(JSON.stringify({ models, props }, null, 2));
  const print = (label, id, d) => {
    const open = d.notes.filter((n) => !n.done).length;
    ctx.out(`${label}${id} [${d.status}]${d.dropped ? " (not in models.json)" : ""}${open ? `: ${open} open` : ""}`);
    for (const n of d.notes) {
      const where = n.part ? ` on ${n.part}${n.side === "old" ? " (old)" : ""}` : "";
      ctx.out(
        `  ${n.done ? "[done] " : ""}#${n.no} ${n.id}${where}, ${n.author}, ${String(n.created).slice(0, 10)}: ${n.text}`,
      );
      if (n.marks?.length) ctx.out(`    ${marksLine(n)}`);
    }
  };
  for (const [id, d] of Object.entries(models)) print("", id, d);
  for (const [id, d] of Object.entries(props)) print("prop ", id, d);
}

// Where the marks are, in the glTF file of the note's side and in Blender's world (Z up),
// which is how the scripted models are built: Blender (x, y, z) = glTF (x, -z, y).
function marksLine(n) {
  const f = (v) => (Object.is(v, -0) ? 0 : v).toFixed(3);
  const gl = n.marks.map((p) => `(${p.map(f).join(", ")})`).join(" ");
  const bl = n.marks.map(([x, y, z]) => `(${[x, -z, y].map(f).join(", ")})`).join(" ");
  return `${n.marks.length === 1 ? "mark" : `${n.marks.length} marks`} on the ${n.side === "old" ? "old" : "new"} model, metres: glTF ${gl}; Blender ${bl}`;
}

async function mutate(ctx, args, what) {
  const [id, value] = args._.slice(1);
  if (!id || !value) throw new UsageError(`${what} <model> <${what === "done" ? "noteId" : "status"}> [--prop]`);
  const config = args.config ? loadConfig(args.config) : null;
  const { call } = await agent(ctx, args, config);
  const kind = args.prop ? "prop" : "model";
  const at = `/agent/${kind}/${encodeURIComponent(id)}`;
  if (what === "done") {
    // A note goes by its id or by its number on the page ("beacon 3").
    let noteId = value;
    if (/^\d+$/.test(value)) {
      const doc = await call("GET", `${at}/notes`);
      const n = doc.notes.find((x) => x.no === Number(value));
      if (!n) throw new UsageError(`${kind} ${id} has no note ${value}`);
      noteId = n.id;
    }
    await call("PATCH", `${at}/notes/${encodeURIComponent(noteId)}`, { done: true });
    ctx.out(`${kind} ${id}: note ${value} done`);
  } else {
    const status = normalizeStatus(value, null);
    if (!status) throw new UsageError(`status is one of ${STATUSES.join(", ")}`);
    const doc = await call("PUT", `${at}/status`, { status });
    ctx.out(`${kind} ${id}: ${doc.status}`);
  }
}

// io: { fetch, env, out, err, pageDir } for tests; the defaults are the real ones.
export async function main(argv, io = {}) {
  const ctx = {
    fetch: io.fetch || globalThis.fetch,
    env: io.env || process.env,
    out: io.out || ((s) => console.log(s)),
    err: io.err || ((s) => console.error(s)),
    pageDir: io.pageDir,
  };
  const args = parseArgs(argv);
  const cmd = args._[0];
  if (args.help || !cmd) return ctx.out(USAGE);
  if (cmd === "push") return push(ctx, args);
  if (cmd === "page") return pushPage(ctx, args);
  if (cmd === "pull") return pull(ctx, args);
  if (cmd === "notes") return notes(ctx, args);
  if (cmd === "done" || cmd === "status") return mutate(ctx, args, cmd);
  if (cmd === "key") return keyCommand(ctx, args);
  throw new UsageError(`unknown command ${cmd}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((e) => {
    console.error(e instanceof UsageError ? `${e.message}\n${USAGE}` : `error: ${e.message}`);
    process.exit(e instanceof UsageError ? 2 : 1);
  });
}
