// Stand-ins for the Worker's world, in process: D1 on node:sqlite, KV on a Map, Cloudflare
// Access with its own RSA key, the agent's Ed25519 signature, and tiny GLBs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const CATALOGUE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCHEMA = fs.readFileSync(path.join(CATALOGUE, "cloud", "schema.sql"), "utf8");

// D1's statement API (prepare, bind, first, all, run, batch) over an in-memory SQLite.
export function fakeD1() {
  const db = new DatabaseSync(":memory:");
  db.exec(SCHEMA);
  db.exec(SCHEMA); // the schema is safe to run twice
  const plain = (row) => (row ? { ...row } : row);
  const statement = (sql, params = []) => ({
    bind(...args) {
      for (const a of args)
        if (a === undefined || typeof a === "boolean") throw new Error(`D1_TYPE_ERROR: ${typeof a} cannot be bound`);
      return statement(sql, args);
    },
    async first(column) {
      const row = plain(db.prepare(sql).get(...params));
      if (!row) return null;
      return column ? row[column] : row;
    },
    async all() {
      return {
        results: db
          .prepare(sql)
          .all(...params)
          .map(plain),
        success: true,
        meta: {},
      };
    },
    async run() {
      const r = db.prepare(sql).run(...params);
      return {
        results: [],
        success: true,
        meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) },
      };
    },
    exec() {
      const s = db.prepare(sql);
      if (s.columns().length) return { results: s.all(...params).map(plain), success: true, meta: {} };
      s.run(...params);
      return { results: [], success: true, meta: {} };
    },
  });
  return {
    db,
    prepare: (sql) => statement(sql),
    async batch(list) {
      db.exec("BEGIN");
      try {
        const out = list.map((s) => s.exec());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  };
}

// KV with metadata, counting reads and writes.
export function fakeKV() {
  const map = new Map();
  const kv = {
    map,
    reads: 0,
    writes: 0,
    async put(key, value, options = {}) {
      kv.writes++;
      const bytes =
        typeof value === "string"
          ? Buffer.from(value)
          : Buffer.from(value instanceof ArrayBuffer ? new Uint8Array(value) : value);
      map.set(key, { bytes, metadata: options.metadata ?? null });
    },
    async getWithMetadata(key, type) {
      kv.reads++;
      const hit = map.get(key);
      if (!hit) return { value: null, metadata: null };
      const t = typeof type === "string" ? type : type && type.type;
      const value =
        t === "arrayBuffer"
          ? hit.bytes.buffer.slice(hit.bytes.byteOffset, hit.bytes.byteOffset + hit.bytes.length)
          : hit.bytes.toString();
      return { value, metadata: hit.metadata };
    },
    async get(key, type) {
      return (await kv.getWithMetadata(key, type)).value;
    },
  };
  return kv;
}

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");
const b64json = (value) => b64url(Buffer.from(JSON.stringify(value)));

// A Cloudflare Access team: its keys at <team>/cdn-cgi/access/certs, tokens signed like the
// Cf-Access-Jwt-Assertion header. Each one has its own random domain.
export async function fakeAccess() {
  const pair = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const kid = crypto.randomUUID().replace(/-/g, "");
  const team = `team-${kid.slice(0, 8)}.cloudflareaccess.com`;
  const issuer = `https://${team}`;
  const audience = kid + kid;
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const access = {
    env: { ACCESS_TEAM_DOMAIN: team, ACCESS_AUD: audience },
    issuer,
    audience,
    reads: 0,
    // Answers the certs URL, passes anything else to `next`.
    fetch: (next) => async (url, init) => {
      if (String(url) === `${issuer}/cdn-cgi/access/certs`) {
        access.reads++;
        return Response.json({ keys: [{ kid, kty: "RSA", alg: "RS256", use: "sig", e: jwk.e, n: jwk.n }] });
      }
      return next ? next(url, init) : new Response("not found", { status: 404 });
    },
    async token(email, claims = {}, options = {}) {
      const now = Math.floor(Date.now() / 1000);
      const head = b64json({ alg: options.alg ?? "RS256", kid: options.kid ?? kid, typ: "JWT" });
      const body = b64json({
        aud: [audience],
        email,
        exp: now + 3600,
        iat: now,
        nbf: now,
        iss: issuer,
        type: "app",
        sub: "x",
        ...claims,
      });
      const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, Buffer.from(`${head}.${body}`));
      return `${head}.${body}.${b64url(new Uint8Array(signature))}`;
    },
  };
  return access;
}

// An agent key pair: the PEM for sync.mjs and the base64 public key for AGENT_KEYS.
export function agentKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  return {
    privateKey,
    pem: privateKey.export({ type: "pkcs8", format: "pem" }),
    public: Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url").toString("base64"),
  };
}

export function signAgent(key, method, url, body = Buffer.alloc(0), time = Date.now()) {
  const u = new URL(url);
  const hash = crypto.createHash("sha256").update(body).digest("hex");
  const message = `${method}\n${u.pathname}${u.search}\n${time}\n${hash}`;
  return {
    "X-Agent-Time": String(time),
    "X-Agent-Signature": crypto.sign(null, Buffer.from(message), key.privateKey).toString("base64"),
  };
}

// A valid GLB with a JSON chunk only: one node, one mesh, `tris` triangles, a box min..max.
export function tinyGlb({ name = "Body", tris = 12, min = [0, 0, 0], max = [1, 1, 1], material = "Wood" } = {}) {
  const json = {
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name, mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    materials: [{ name: material }],
    accessors: [
      { count: 8, type: "VEC3", componentType: 5126, min, max },
      { count: tris * 3, type: "SCALAR", componentType: 5123 },
    ],
  };
  let text = JSON.stringify(json);
  while (text.length % 4) text += " ";
  const chunk = Buffer.from(text);
  const header = Buffer.alloc(20);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + chunk.length, 8);
  header.writeUInt32LE(chunk.length, 12);
  header.writeUInt32LE(0x4e4f534a, 16);
  return Buffer.concat([header, chunk]);
}

export function tempDir(prefix = "catalogue-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// The Worker with fresh bindings, reachable as fetch(url, init) the way sync.mjs calls it.
// Its own calls to Access's certs go to the fake team.
export async function workerSetup(extraEnv = {}) {
  const worker = (await import("../cloud/worker.js")).default;
  const access = await fakeAccess();
  const key = agentKey();
  const env = { DB: fakeD1(), BLOBS: fakeKV(), ...access.env, AGENT_KEYS: JSON.stringify([key.public]), ...extraEnv };
  const call = (url, init) => worker.fetch(new Request(url, init), env, { waitUntil() {} });
  return { worker, access, key, env, call };
}

// Swaps globalThis.fetch for the fake Access for the duration of a test.
export function useAccessFetch(t, access) {
  const real = globalThis.fetch;
  globalThis.fetch = access.fetch(real);
  t.after(() => {
    globalThis.fetch = real;
  });
}

// Collects console.warn and console.error lines for a test, silently.
export function captureLogs(t) {
  const lines = [];
  for (const level of ["warn", "error"]) {
    const original = console[level];
    console[level] = (...a) => lines.push(a.join(" "));
    t.after(() => {
      console[level] = original;
    });
  }
  return lines;
}
