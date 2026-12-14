// The model catalogue, hosted: one Cloudflare Worker per game. It serves the same page and the
// same /api/ as the local server (../server.mjs), so the page cannot tell where it runs, and an
// /agent/ API that the build computer's `sync.mjs` uses to push models and read the notes.
//
// - People come in through Cloudflare Access (email sign in). Access signs a token into the
//   Cf-Access-Jwt-Assertion header; every request outside /agent/ is refused unless that token
//   passes: RS256 with the team's key, issuer, audience ACCESS_AUD, time.
// - /agent/ bypasses Access. Each call is signed with an Ed25519 key whose public half is in
//   AGENT_KEYS: X-Agent-Time (ms) and X-Agent-Signature, base64 of the signature of
//   "METHOD\nPATH_WITH_QUERY\nTIME\nSHA256_HEX_OF_BODY".
// - Bytes (GLBs, scripts, the page's own files) are blobs in KV under blob:<sha256>; the
//   catalogue entries, statuses, notes and the page's file map are rows in D1 (schema.sql).
//
// Bindings: DB (D1), BLOBS (KV). Vars: ACCESS_TEAM_DOMAIN, ACCESS_AUD, AGENT_KEYS (JSON list of
// base64 raw Ed25519 public keys). Optional secret PEOPLE: JSON { "email": "Name" }.
// One file, no imports: it is uploaded as is. Setup and use: README.md next to this file.

const STATUSES = ["final", "not-final", "in-work", "no-idea"];
const STATUS_LABELS = { final: "final", "not-final": "not final", "in-work": "in work", "no-idea": "no idea yet" };
const DASHES = new RegExp(`[${String.fromCharCode(0x2013, 0x2014)}]`, "g");
const SHA = /^[0-9a-f]{64}$/;
const MODEL_ID = /^[A-Za-z0-9_.-]+$/;
const MAX_BLOB = 25 * 1024 * 1024; // KV's largest value
const MAX_JSON = 8 * 1024 * 1024;
const AGENT_SKEW_MS = 5 * 60 * 1000;
const PAGE_TYPES = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
};

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      if (url.pathname.startsWith("/agent/")) return await agentRoute(request, env, url);
      const user = await authenticate(request, env);
      if (request.method !== "GET" && request.headers.get("Sec-Fetch-Site") === "cross-site") {
        throw new HttpError(403, "A change must come from the catalogue's own page.");
      }
      if (url.pathname.startsWith("/api/")) return await apiRoute(request, env, url, user);
      if (request.method !== "GET" && request.method !== "HEAD") throw new HttpError(405, "method not allowed");
      const blob = url.pathname.match(/^\/blob\/([0-9a-f]{64})(?:\.[A-Za-z0-9]+)?$/);
      if (blob) {
        const res = await blobResponse(env, ctx, url.origin, blob[1]);
        if (!res) throw new HttpError(404, "no such blob");
        return res;
      }
      const script = url.pathname.match(/^\/script\/([^/]+)$/);
      if (script) return await scriptRedirect(env, decode(script[1]));
      return await servePage(env, ctx, url);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
      console.error(`catalogue error: ${(e && e.stack) || e}`);
      return json({ error: "internal error" }, 500);
    }
  },
};

// ---------- small helpers ----------

function decode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    throw new HttpError(400, "bad path");
  }
}

function setting(env, name) {
  const v = env[name];
  if (v === undefined || v === null || (typeof v === "string" && !v.trim())) {
    throw new HttpError(500, `The catalogue is not set up yet: ${name} is missing.`);
  }
  return v;
}

function jsonSetting(env, name) {
  const v = setting(env, name);
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    throw new HttpError(500, `The catalogue is set up with an error: ${name} is not JSON.`);
  }
}

function normalizeStatus(s, fallback = "no-idea") {
  if (!s) return fallback;
  const k = String(s)
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (k === "no-idea-yet") return "no-idea";
  return STATUSES.includes(k) ? k : fallback;
}

const defaultStatus = (kind) => (kind === "prop" ? "no-idea" : "not-final");
const cleanText = (s, max) =>
  String(s ?? "")
    .replace(DASHES, "-")
    .slice(0, max);
const newNoteId = () => `n${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

// As lib/notes.mjs: marks are [x, y, z] in the side's glTF file space, at most 12, to a mm; the
// view is the camera they were made from and the cut.
function cleanMarks(list) {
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

function cleanView(v) {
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

// A JSON column: its value, or null when empty or broken.
function columnJson(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function base64Bytes(text, url = false) {
  if (url && !/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("not base64url");
  const plain = url ? text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4) : text;
  const binary = atob(plain);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function sha256Hex(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

function parseJson(bytes) {
  if (bytes.length > MAX_JSON) throw new HttpError(413, "body too large");
  const text = new TextDecoder().decode(bytes);
  try {
    const v = text ? JSON.parse(text) : {};
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("not an object");
    return v;
  } catch {
    throw new HttpError(400, "the body is not a JSON object");
  }
}

async function readJson(request) {
  if (Number(request.headers.get("Content-Length") || 0) > MAX_JSON) throw new HttpError(413, "body too large");
  return parseJson(new Uint8Array(await request.arrayBuffer()));
}

const q = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);

// ---------- Cloudflare Access ----------

const LEEWAY_S = 60; // clocks may differ a little between Access and the Worker
const KEYS_TTL_MS = 60 * 60 * 1000; // the team's keys are read again after an hour,
const KEYS_RETRY_MS = 10 * 1000; // or for an unknown key id, but never more often than this
const teamKeys = new Map(); // issuer -> { keys: Map(kid -> CryptoKey), at, asked }
const reading = new Map(); // issuer -> the read under way

function teamIssuer(domain) {
  return `https://${String(domain)
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "")
    .toLowerCase()}`;
}

async function readTeamKeys(issuer) {
  const response = await fetch(`${issuer}/cdn-cgi/access/certs`, { method: "GET" });
  if (!response.ok) throw new Error(`certs ${response.status}`);
  const body = await response.json();
  const keys = new Map();
  for (const jwk of body && Array.isArray(body.keys) ? body.keys : []) {
    if (!jwk || jwk.kty !== "RSA" || typeof jwk.kid !== "string") continue;
    const key = await crypto.subtle.importKey(
      "jwk",
      { kty: "RSA", n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"],
    );
    keys.set(jwk.kid, key);
  }
  const now = Date.now();
  return { keys, at: now, asked: now };
}

// The team's key with this id. When Access cannot give the keys, the known ones stay in use
// and Access is asked again in 10 s; with none known yet, that is an error.
async function teamKey(issuer, kid) {
  let known = teamKeys.get(issuer);
  const now = Date.now();
  const wanted = !known || now - known.at > KEYS_TTL_MS || !known.keys.has(kid);
  if (wanted && (!known || now - known.asked > KEYS_RETRY_MS)) {
    let read = reading.get(issuer);
    if (!read) {
      read = readTeamKeys(issuer).finally(() => reading.delete(issuer));
      reading.set(issuer, read);
    }
    try {
      known = await read;
      teamKeys.set(issuer, known);
    } catch (error) {
      if (!known) throw error;
      known.asked = Date.now();
      console.error(`Access keys not read, the known ones kept: ${error.message || error}`);
    }
  }
  return known ? known.keys.get(kid) : undefined;
}

// The email in a token that passes every check, else why it was refused (never the token).
async function checkAccessToken(token, issuer, audience) {
  const parts = token.split(".");
  if (parts.length !== 3) return { refused: "not a token" };
  const [head, body, signature] = parts;
  let header, claims, signatureBytes;
  try {
    header = JSON.parse(new TextDecoder().decode(base64Bytes(head, true)));
    claims = JSON.parse(new TextDecoder().decode(base64Bytes(body, true)));
    signatureBytes = base64Bytes(signature, true);
  } catch {
    return { refused: "not a token" };
  }
  if (!header || header.alg !== "RS256" || typeof header.kid !== "string")
    return { refused: "not RS256 with a key id" };
  if (!claims || typeof claims !== "object") return { refused: "no claims" };
  const key = await teamKey(issuer, header.kid);
  if (!key) return { refused: "a key id the team does not have (check ACCESS_TEAM_DOMAIN)" };
  const signed = new TextEncoder().encode(`${head}.${body}`);
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signatureBytes, signed)))
    return { refused: "bad signature" };
  const seconds = Date.now() / 1000;
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== issuer) return { refused: "another issuer (check ACCESS_TEAM_DOMAIN)" };
  if (!audiences.includes(audience)) return { refused: "another application (check ACCESS_AUD)" };
  if (typeof claims.exp !== "number" || claims.exp + LEEWAY_S < seconds) return { refused: "expired" };
  if (typeof claims.nbf === "number" && claims.nbf - LEEWAY_S > seconds) return { refused: "not valid yet" };
  if (typeof claims.email !== "string" || !claims.email.includes("@"))
    return { refused: "no email (a service token?)" };
  return { email: claims.email.toLowerCase() };
}

const SIGNED_OUT = "The email sign in could not be confirmed. Reload the page and sign in again.";

// The person behind a request: { name } from PEOPLE, else the email before "@". The email
// itself goes nowhere.
async function authenticate(request, env) {
  const issuer = teamIssuer(setting(env, "ACCESS_TEAM_DOMAIN"));
  const audience = String(setting(env, "ACCESS_AUD")).trim();
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) {
    console.warn("Access token refused: none (did the request come through Access?)");
    throw new HttpError(401, SIGNED_OUT);
  }
  let result;
  try {
    result = await checkAccessToken(token, issuer, audience);
  } catch (error) {
    console.error(`Access token check failed: ${error.message || error}`);
    throw new HttpError(503, "The sign in could not be checked. Try again in a minute.");
  }
  if (result.refused) {
    console.warn(`Access token refused: ${result.refused}`);
    throw new HttpError(401, SIGNED_OUT);
  }
  return { name: personName(result.email, env) };
}

function personName(email, env) {
  const people = env.PEOPLE ? jsonSetting(env, "PEOPLE") : {};
  if (!people || typeof people !== "object" || Array.isArray(people)) {
    throw new HttpError(500, "The catalogue is set up with an error: PEOPLE.");
  }
  for (const [address, name] of Object.entries(people)) {
    if (address.toLowerCase() === email && typeof name === "string" && name.trim()) return name.trim().slice(0, 40);
  }
  return email.slice(0, email.indexOf("@")).slice(0, 40);
}

// ---------- agent signatures ----------

const agentKeyCache = new Map(); // the AGENT_KEYS text -> Promise of CryptoKeys

async function agentKeys(env) {
  const list = jsonSetting(env, "AGENT_KEYS");
  if (!Array.isArray(list) || !list.length || list.some((k) => typeof k !== "string")) {
    throw new HttpError(500, "The catalogue is set up with an error: AGENT_KEYS is not a list of keys.");
  }
  const cacheKey = list.join(",");
  let keys = agentKeyCache.get(cacheKey);
  if (!keys) {
    keys = Promise.all(
      list.map(async (k) =>
        crypto.subtle.importKey("raw", base64Bytes(k.trim()), { name: "Ed25519" }, false, ["verify"]),
      ),
    );
    agentKeyCache.set(cacheKey, keys);
  }
  try {
    return await keys;
  } catch {
    agentKeyCache.delete(cacheKey);
    throw new HttpError(
      500,
      "The catalogue is set up with an error: AGENT_KEYS holds a value that is not a base64 Ed25519 public key.",
    );
  }
}

function refuseAgent(reason) {
  console.warn(`Agent request refused: ${reason}`);
  return new HttpError(401, `The agent signature was refused: ${reason}.`);
}

// Checks the signature and returns the body's bytes and their sha256.
async function authenticateAgent(request, env, url) {
  const keys = await agentKeys(env);
  const time = request.headers.get("X-Agent-Time") || "";
  const sig = request.headers.get("X-Agent-Signature") || "";
  if (!time || !sig) throw refuseAgent("no signature");
  if (!/^\d{1,16}$/.test(time) || Math.abs(Date.now() - Number(time)) > AGENT_SKEW_MS)
    throw refuseAgent("the time is more than 5 minutes off");
  if (Number(request.headers.get("Content-Length") || 0) > MAX_BLOB)
    throw new HttpError(413, "body too large (25 MiB at most)");
  const body = new Uint8Array(await request.arrayBuffer());
  if (body.length > MAX_BLOB) throw new HttpError(413, "body too large (25 MiB at most)");
  const bodyHash = await sha256Hex(body);
  const message = new TextEncoder().encode(`${request.method}\n${url.pathname}${url.search}\n${time}\n${bodyHash}`);
  let signature;
  try {
    signature = base64Bytes(sig);
  } catch {
    throw refuseAgent("the signature is not base64");
  }
  for (const key of keys) {
    if (await crypto.subtle.verify({ name: "Ed25519" }, key, signature, message)) return { body, bodyHash };
  }
  throw refuseAgent("no key in AGENT_KEYS verifies it");
}

// ---------- blobs ----------

async function blobResponse(env, ctx, origin, sha) {
  const cache = typeof caches !== "undefined" ? caches.default : null;
  const key = new Request(`${origin}/blob/${sha}`);
  if (cache) {
    const hit = await cache.match(key);
    if (hit) return hit;
  }
  const { value, metadata } = await env.BLOBS.getWithMetadata(`blob:${sha}`, { type: "arrayBuffer" });
  if (value === null || value === undefined) return null;
  const res = new Response(value, {
    headers: {
      "Content-Type": (metadata && metadata.type) || "application/octet-stream",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
  if (cache) {
    const put = cache.put(key, res.clone());
    if (ctx && ctx.waitUntil) ctx.waitUntil(put);
    else await put;
  }
  return res;
}

async function missingBlobs(env, hashes) {
  if (!Array.isArray(hashes) || hashes.length > 5000 || hashes.some((h) => typeof h !== "string" || !SHA.test(h))) {
    throw new HttpError(400, "hashes: a list of sha256 hex strings (5000 at most)");
  }
  const wanted = [...new Set(hashes)];
  if (!wanted.length) return [];
  const { results } = await q(
    env,
    "SELECT sha FROM blobs WHERE sha IN (SELECT value FROM json_each(?1))",
    JSON.stringify(wanted),
  ).all();
  const have = new Set(results.map((r) => r.sha));
  return wanted.filter((h) => !have.has(h));
}

async function putBlob(env, sha, body, bodyHash, type) {
  if (!SHA.test(sha)) throw new HttpError(400, "the path names no sha256");
  if (bodyHash !== sha) throw new HttpError(400, `the body's sha256 is ${bodyHash}, not ${sha}`);
  const known = await q(env, "SELECT sha FROM blobs WHERE sha = ?1", sha).first();
  if (known) return { sha, size: body.length, stored: false };
  const contentType = /^[\w.+-]+\/[\w.+-]+(; ?charset=[\w-]+)?$/i.test(type || "") ? type : "application/octet-stream";
  await env.BLOBS.put(`blob:${sha}`, body.buffer, { metadata: { type: contentType, size: body.length } });
  await q(
    env,
    "INSERT OR IGNORE INTO blobs (sha, type, size, created) VALUES (?1, ?2, ?3, ?4)",
    sha,
    contentType,
    body.length,
    new Date().toISOString(),
  ).run();
  return { sha, size: body.length, stored: true };
}

async function requireBlobs(env, hashes) {
  const missing = await missingBlobs(env, hashes);
  if (missing.length) throw new HttpError(400, `${missing.length} blob(s) are not uploaded`, { missing });
}

// ---------- the catalogue ----------

const blobUrl = (sha, file) =>
  sha ? `/blob/${sha}${/\.([A-Za-z0-9]+)$/.test(file || "") ? file.slice(file.lastIndexOf(".")) : ""}` : null;

// One kind's entries in the pushed order, with status and open note count from D1 now.
async function listing(env, kind) {
  const [entries, statuses, counts, meta] = await env.DB.batch([
    q(env, "SELECT id, entry FROM entries WHERE kind = ?1 ORDER BY position", kind),
    q(env, "SELECT id, status FROM statuses WHERE kind = ?1", kind),
    q(env, "SELECT target AS id, COUNT(*) AS n FROM notes WHERE kind = ?1 AND done = 0 GROUP BY target", kind),
    env.DB.prepare("SELECT key, value FROM meta"),
  ]);
  const status = new Map(statuses.results.map((r) => [r.id, r.status]));
  const count = new Map(counts.results.map((r) => [r.id, r.n]));
  const items = entries.results.map((r) => {
    const e = JSON.parse(r.entry);
    return {
      e,
      status: normalizeStatus(status.get(r.id), normalizeStatus(e.status, defaultStatus(kind))),
      noteCount: count.get(r.id) || 0,
    };
  });
  return { items, meta: Object.fromEntries(meta.results.map((r) => [r.key, r.value])) };
}

function cloudModel({ e, status, noteCount }) {
  const side = (s, old) =>
    s
      ? {
          path: s.path ?? null,
          url: blobUrl(s.blob, s.path),
          exists: !!s.blob,
          ...(old ? { from: s.from ?? null } : {}),
          summary: s.summary ?? null,
        }
      : null;
  return {
    id: e.id,
    name: e.name ?? e.id,
    group: e.group ?? "",
    status,
    noteCount,
    script: e.script ?? null,
    scriptUrl: blobUrl(e.scriptBlob, e.script),
    oldScale: e.oldScale ?? "fit",
    old: side(e.old, true),
    new: side(e.new, false),
    check: e.check ?? null,
    checkPath: e.checkPath ?? null,
  };
}

async function catalogue(env, user) {
  const { items, meta } = await listing(env, "model");
  return {
    title: meta.title || "Model catalogue",
    statuses: STATUSES.map((k) => ({ id: k, label: STATUS_LABELS[k] })),
    notesDir: meta.notesDir || null,
    canCheck: false,
    host: "cloud",
    user: { name: user.name },
    updated: meta.updated || null,
    models: items.map(cloudModel),
  };
}

async function propsList(env) {
  const { items, meta } = await listing(env, "prop");
  const props = items.map(({ e, status, noteCount }) => ({
    id: e.id,
    name: e.name ?? e.id,
    fn: e.fn ?? null,
    glb: blobUrl(e.glbBlob, e.glbPath),
    glbPath: e.glbPath ?? null,
    triangles: e.triangles ?? null,
    size: e.size ?? null,
    materials: e.materials ?? [],
    usedIn: e.usedIn ?? [],
    status,
    noteCount,
    description: e.description ?? "",
  }));
  return { source: meta.propsSource || "models.json", props };
}

async function scriptRedirect(env, id) {
  const row = await q(
    env,
    "SELECT json_extract(entry, '$.scriptBlob') AS sha, json_extract(entry, '$.script') AS script FROM entries WHERE kind = 'model' AND id = ?1",
    id,
  ).first();
  if (!row || !row.sha) throw new HttpError(404, "no script");
  return new Response(null, {
    status: 302,
    headers: { Location: blobUrl(row.sha, row.script), "Cache-Control": "no-store" },
  });
}

// ---------- notes and statuses ----------

function noteOut(r) {
  const note = { id: r.id, no: r.no ?? null, part: r.part ?? null, side: r.side ?? null };
  const marks = columnJson(r.marks);
  const view = columnJson(r.view);
  if (marks) note.marks = marks;
  if (view) note.view = view;
  Object.assign(note, { text: r.text, author: r.author, created: r.created, done: !!r.done });
  if (r.done && r.done_at) note.doneAt = r.done_at;
  return note;
}

function makeDoc(kind, id, st, rows, fallback) {
  const notes = rows.map(noteOut);
  // A row from before the numbers gets the next free one, as lib/notes.mjs numberNotes.
  let top = notes.reduce((m, n) => Math.max(m, Number.isInteger(n.no) ? n.no : 0), 0);
  for (const n of notes) if (!Number.isInteger(n.no)) n.no = ++top;
  return {
    [kind === "prop" ? "prop" : "model"]: id,
    status: normalizeStatus(st && st.status, fallback),
    statusChanged: (st && st.changed) || null,
    notes,
  };
}

async function loadDoc(env, kind, id, fallback) {
  const [s, n] = await env.DB.batch([
    q(env, "SELECT status, changed FROM statuses WHERE kind = ?1 AND id = ?2", kind, id),
    q(env, "SELECT * FROM notes WHERE kind = ?1 AND target = ?2 ORDER BY created, rowid", kind, id),
  ]);
  return makeDoc(kind, id, s.results[0], n.results, fallback);
}

// The notes calls of server.mjs's handleNotes. `strict`: the model or prop must be in the
// catalogue (the page); an agent may also reach the notes of one a push dropped.
async function notesRoute(env, method, kind, id, rest, readBody, authorOf, strict) {
  if (!id || id.length > 200 || (kind === "model" && !MODEL_ID.test(id))) throw new HttpError(404, `no ${kind} ${id}`);
  const row = await q(
    env,
    "SELECT json_extract(entry, '$.status') AS status FROM entries WHERE kind = ?1 AND id = ?2",
    kind,
    id,
  ).first();
  if (!row && strict) throw new HttpError(404, `no ${kind} ${id}`);
  const fallback = normalizeStatus(row && row.status, defaultStatus(kind));
  const now = new Date().toISOString();
  const doc = async () => json(await loadDoc(env, kind, id, fallback));

  if (rest.length === 1 && rest[0] === "notes" && method === "GET") return doc();

  if (rest.length === 1 && rest[0] === "notes" && method === "POST") {
    const b = await readBody();
    const text = cleanText(b.text, 4000).trim();
    if (!text) throw new HttpError(400, "empty note");
    const part = b.part ? cleanText(b.part, 200) : null;
    const marks = kind === "model" ? cleanMarks(b.marks) : null;
    const view = marks ? cleanView(b.view) : null;
    const side = b.side === "old" ? "old" : b.part || marks ? "new" : null;
    // Rows from before the numbers keep the numbers the page showed them with (makeDoc's rule);
    // the new note takes the next one.
    const rows = (
      await q(env, "SELECT id, no FROM notes WHERE kind = ?1 AND target = ?2 ORDER BY created, rowid", kind, id).all()
    ).results;
    let top = rows.reduce((m, r) => Math.max(m, Number.isInteger(r.no) ? r.no : 0), 0);
    const writes = rows
      .filter((r) => !Number.isInteger(r.no))
      .map((r) =>
        q(env, "UPDATE notes SET no = ?4 WHERE kind = ?1 AND target = ?2 AND id = ?3", kind, id, r.id, ++top),
      );
    writes.push(
      q(
        env,
        "INSERT INTO notes (id, kind, target, part, side, text, author, created, done, no, marks, view) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9, ?10, ?11)",
        newNoteId(),
        kind,
        id,
        part,
        side,
        text,
        cleanText(authorOf(b), 40) || "owner",
        now,
        top + 1,
        marks ? JSON.stringify(marks) : null,
        view ? JSON.stringify(view) : null,
      ),
    );
    await env.DB.batch(writes);
    return doc();
  }

  if (rest.length === 2 && rest[0] === "notes") {
    const key = [kind, id, rest[1]];
    const found = await q(env, "SELECT id FROM notes WHERE kind = ?1 AND target = ?2 AND id = ?3", ...key).first();
    if (!found) throw new HttpError(404, "no such note");
    if (method === "DELETE") {
      await q(env, "DELETE FROM notes WHERE kind = ?1 AND target = ?2 AND id = ?3", ...key).run();
    } else if (method === "PATCH") {
      const b = await readBody();
      const done = typeof b.done === "boolean" ? (b.done ? 1 : 0) : null;
      const text = typeof b.text === "string" && b.text.trim() ? cleanText(b.text, 4000).trim() : null;
      await q(
        env,
        `UPDATE notes SET done = COALESCE(?4, done), text = COALESCE(?6, text),
           done_at = CASE WHEN ?4 IS NULL THEN done_at WHEN ?4 = 1 THEN ?5 ELSE NULL END
         WHERE kind = ?1 AND target = ?2 AND id = ?3`,
        ...key,
        done,
        now,
        text,
      ).run();
    } else throw new HttpError(405, "method");
    return doc();
  }

  if (rest.length === 1 && rest[0] === "status" && method === "PUT") {
    const b = await readBody();
    const s = normalizeStatus(b.status, null);
    if (!s) throw new HttpError(400, `status is one of ${STATUSES.join(", ")}`);
    await q(
      env,
      `INSERT INTO statuses (kind, id, status, changed) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT (kind, id) DO UPDATE SET status = excluded.status, changed = excluded.changed`,
      kind,
      id,
      s,
      now,
    ).run();
    return doc();
  }

  throw new HttpError(404, "not found");
}

// Every model and prop that has a status or notes, in the local notes file shape.
async function allNotes(env) {
  const [entries, statuses, notes] = await env.DB.batch([
    env.DB.prepare("SELECT kind, id, json_extract(entry, '$.status') AS status FROM entries"),
    env.DB.prepare("SELECT kind, id, status, changed FROM statuses"),
    env.DB.prepare("SELECT * FROM notes ORDER BY created, rowid"),
  ]);
  const start = new Map(entries.results.map((r) => [`${r.kind}/${r.id}`, r.status]));
  const status = new Map(statuses.results.map((r) => [`${r.kind}/${r.id}`, r]));
  const byTarget = new Map();
  for (const r of statuses.results) byTarget.set(`${r.kind}/${r.id}`, { kind: r.kind, id: r.id, rows: [] });
  for (const r of notes.results) {
    const k = `${r.kind}/${r.target}`;
    if (!byTarget.has(k)) byTarget.set(k, { kind: r.kind, id: r.target, rows: [] });
    byTarget.get(k).rows.push(r);
  }
  const out = { models: {}, props: {} };
  for (const [k, { kind, id, rows }] of byTarget) {
    const fallback = normalizeStatus(start.get(k), defaultStatus(kind));
    out[kind === "prop" ? "props" : "models"][id] = makeDoc(kind, id, status.get(k), rows, fallback);
  }
  return out;
}

// ---------- pushes from the build computer ----------

function entryList(list, kind) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new HttpError(400, `${kind}s: a list of entries`);
  const seen = new Set();
  for (const e of list) {
    const id = e && typeof e.id === "string" ? e.id : null;
    if (!id || id.length > 200 || (kind === "model" && !MODEL_ID.test(id)))
      throw new HttpError(400, `a ${kind} entry without a valid id`);
    if (seen.has(id)) throw new HttpError(400, `${kind} ${id} is listed twice`);
    seen.add(id);
  }
  return list;
}

async function putCatalogue(env, body) {
  const models = entryList(body.models, "model");
  const props = entryList(body.props, "prop");
  const named = [];
  const name = (sha, what) => {
    if (sha === undefined || sha === null) return;
    if (typeof sha !== "string" || !SHA.test(sha)) throw new HttpError(400, `${what}: not a sha256`);
    named.push(sha);
  };
  for (const e of models) {
    name(e.scriptBlob, `${e.id} scriptBlob`);
    name(e.old && e.old.blob, `${e.id} old.blob`);
    name(e.new && e.new.blob, `${e.id} new.blob`);
  }
  for (const e of props) name(e.glbBlob, `prop ${e.id} glbBlob`);
  await requireBlobs(env, named);

  const rows = [...models.map((e) => ({ k: "model", i: e.id, e })), ...props.map((e) => ({ k: "prop", i: e.id, e }))];
  const statements = [env.DB.prepare("DELETE FROM entries")];
  // A bound value may hold 2 MB in D1: the rows go in chunks of about 1 MB, one statement each.
  let position = 0;
  for (let chunk = [], size = 0, i = 0; i <= rows.length; i++) {
    const text = i < rows.length ? JSON.stringify({ ...rows[i], p: position++ }) : "";
    if (chunk.length && (i === rows.length || size + text.length > 1_000_000)) {
      statements.push(
        q(
          env,
          `INSERT INTO entries (kind, id, position, entry)
         SELECT json_extract(value, '$.k'), json_extract(value, '$.i'), json_extract(value, '$.p'), json_extract(value, '$.e')
         FROM json_each(?1)`,
          `[${chunk.join(",")}]`,
        ),
      );
      chunk = [];
      size = 0;
    }
    if (text) {
      chunk.push(text);
      size += text.length;
    }
  }
  const updated = new Date().toISOString();
  const meta = {
    title: cleanText(body.title || "Model catalogue", 200),
    notesDir: cleanText(body.notesDir || "", 300),
    propsSource: cleanText(body.propsSource || "models.json", 300),
    updated,
    who: cleanText(body.who || "agent", 80),
  };
  statements.push(
    q(
      env,
      `INSERT INTO meta (key, value) SELECT key, value FROM json_each(?1) WHERE true
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
      JSON.stringify(meta),
    ),
  );
  await env.DB.batch(statements);
  return { models: models.length, props: props.length, updated };
}

async function agentCatalogue(env) {
  const [entries, meta] = await env.DB.batch([
    env.DB.prepare("SELECT kind, entry FROM entries ORDER BY position"),
    env.DB.prepare("SELECT key, value FROM meta WHERE key IN ('title', 'updated', 'who')"),
  ]);
  const out = { ...Object.fromEntries(meta.results.map((r) => [r.key, r.value])), models: [], props: [] };
  for (const r of entries.results) out[r.kind === "prop" ? "props" : "models"].push(JSON.parse(r.entry));
  return out;
}

async function putPage(env, body) {
  const files = body.files;
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new HttpError(400, "files: { path: sha256 }");
  if (!Object.hasOwn(files, "index.html")) throw new HttpError(400, "the page has no index.html");
  for (const [p, sha] of Object.entries(files)) {
    if (!p || p.length > 300 || p.startsWith("/") || p.split("/").some((s) => s === "" || s === "." || s === ".."))
      throw new HttpError(400, `bad page path ${p}`);
    if (typeof sha !== "string" || !SHA.test(sha)) throw new HttpError(400, `${p}: not a sha256`);
  }
  await requireBlobs(env, Object.values(files));
  await q(
    env,
    "INSERT INTO meta (key, value) VALUES ('page', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    JSON.stringify(files),
  ).run();
  return { files: Object.keys(files).length };
}

async function servePage(env, ctx, url) {
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'page'").first();
  if (!row) throw new HttpError(404, "The page is not pushed yet: node catalogue/sync.mjs page");
  const files = JSON.parse(row.value);
  const path = url.pathname === "/" ? "index.html" : decode(url.pathname.slice(1));
  const sha = Object.hasOwn(files, path) ? files[path] : null;
  const blob = sha ? await blobResponse(env, ctx, url.origin, sha) : null;
  if (!blob) throw new HttpError(404, "not found");
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return new Response(blob.body, {
    headers: {
      "Content-Type": PAGE_TYPES[ext] || "application/octet-stream",
      "Cache-Control": ext === "html" ? "no-store" : "private, max-age=300",
    },
  });
}

// ---------- routes ----------

async function apiRoute(request, env, url, user) {
  const p = url.pathname.split("/").filter(Boolean).map(decode).slice(1);
  const m = request.method;
  if (p[0] === "catalogue" && p.length === 1 && m === "GET") return json(await catalogue(env, user));
  if (p[0] === "props" && p.length === 1 && m === "GET") return json(await propsList(env));
  if (p[0] === "model" && p[1] && p[2] === "check" && p.length === 3) {
    throw new HttpError(
      501,
      "The gate runs on the computer that builds the models: run it there, then push (node catalogue/sync.mjs push).",
    );
  }
  if ((p[0] === "model" || p[0] === "prop") && p[1]) {
    return notesRoute(
      env,
      m,
      p[0],
      p[1],
      p.slice(2),
      () => readJson(request),
      () => user.name,
      true,
    );
  }
  throw new HttpError(404, "no such api");
}

async function agentRoute(request, env, url) {
  const { body, bodyHash } = await authenticateAgent(request, env, url);
  const p = url.pathname.split("/").filter(Boolean).map(decode).slice(1);
  const m = request.method;
  const readBody = async () => parseJson(body);
  if (p[0] === "blobs" && p[1] === "missing" && p.length === 2 && m === "POST") {
    return json({ missing: await missingBlobs(env, (await readBody()).hashes) });
  }
  if (p[0] === "blobs" && p.length === 2 && m === "PUT")
    return json(await putBlob(env, p[1], body, bodyHash, request.headers.get("Content-Type")));
  if (p[0] === "catalogue" && p.length === 1 && m === "GET") return json(await agentCatalogue(env));
  if (p[0] === "catalogue" && p.length === 1 && m === "PUT") return json(await putCatalogue(env, await readBody()));
  if (p[0] === "page" && p.length === 1 && m === "PUT") return json(await putPage(env, await readBody()));
  if (p[0] === "notes" && p.length === 1 && m === "GET") return json(await allNotes(env));
  if ((p[0] === "model" || p[0] === "prop") && p[1]) {
    const author = (b) => (typeof b.author === "string" && b.author.trim() ? b.author.trim() : "lead");
    return notesRoute(env, m, p[0], p[1], p.slice(2), readBody, author, false);
  }
  throw new HttpError(404, "no such agent call");
}
