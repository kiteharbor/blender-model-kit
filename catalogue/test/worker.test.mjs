// The hosted Worker in process: the page API behind Access, the agent API behind signatures,
// blobs and the page served from KV.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { test } from "node:test";
import { captureLogs, signAgent, tinyGlb, useAccessFetch, workerSetup } from "./helpers.mjs";

const BASE = "https://models.test";
const sha = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

async function setup(t, extraEnv) {
  const s = await workerSetup(extraEnv);
  useAccessFetch(t, s.access);
  const token = await s.access.token("Owner@Studio.test");
  // A person's request, through Access.
  s.page = (path, { method = "GET", body, token: tk = token } = {}) =>
    s.call(BASE + path, {
      method,
      headers: {
        ...(tk ? { "Cf-Access-Jwt-Assertion": tk } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  // An agent's signed request.
  s.agent = (path, { method = "GET", body, type = "application/json", key = s.key, time } = {}) => {
    const bytes =
      body === undefined ? Buffer.alloc(0) : Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
    const headers = {
      ...signAgent(key, method, BASE + path, bytes, time),
      ...(method === "GET" ? {} : { "Content-Type": type }),
    };
    return s.call(BASE + path, { method, headers, body: method === "GET" ? undefined : bytes });
  };
  s.putBlob = async (bytes, type = "model/gltf-binary") => {
    const h = sha(bytes);
    const res = await s.agent(`/agent/blobs/${h}`, { method: "PUT", body: bytes, type });
    assert.equal(res.status, 200, await res.clone().text());
    return h;
  };
  return s;
}

const entry = (id, glb, extra = {}) => ({
  id,
  name: id.toUpperCase(),
  group: "g",
  status: "in-work",
  script: `tools/${id}.py`,
  scriptBlob: null,
  oldScale: "fit",
  old: null,
  new: { path: `assets/${id}.glb`, exists: true, summary: { triangles: 12 }, blob: glb },
  check: { triangles: 12, problems: [], passed: true },
  checkPath: `build/${id}.json`,
  ...extra,
});

test("the page API: catalogue, notes added, ticked, edited and deleted, status", async (t) => {
  const s = await setup(t, { PEOPLE: JSON.stringify({ "owner@studio.test": "Alice" }) });
  const glb = await s.putBlob(tinyGlb());
  const script = await s.putBlob(Buffer.from("print('crate')\n"), "text/plain; charset=utf-8");
  const put = await s.agent("/agent/catalogue", {
    method: "PUT",
    body: {
      title: "Test models",
      notesDir: "notes",
      models: [entry("crate", glb, { scriptBlob: script }), entry("barrel", glb)],
      props: [{ id: "rope", name: "Rope", status: "final", glbBlob: glb, glbPath: "p/rope.glb", usedIn: ["crate"] }],
    },
  });
  assert.equal(put.status, 200, await put.clone().text());

  const cat = await (await s.page("/api/catalogue")).json();
  assert.equal(cat.title, "Test models");
  assert.equal(cat.host, "cloud");
  assert.equal(cat.canCheck, false);
  assert.deepEqual(cat.user, { name: "Alice" });
  assert.ok(cat.updated);
  assert.deepEqual(
    cat.models.map((m) => m.id),
    ["crate", "barrel"],
  );
  const crate = cat.models[0];
  assert.equal(crate.status, "in-work");
  assert.equal(crate.new.url, `/blob/${glb}.glb`);
  assert.equal(crate.new.exists, true);
  assert.equal(crate.scriptUrl, `/blob/${script}.py`);
  assert.equal(cat.models[1].scriptUrl, null);
  assert.equal(crate.old, null);

  const props = await (await s.page("/api/props")).json();
  assert.equal(props.props[0].glb, `/blob/${glb}.glb`);
  assert.equal(props.props[0].status, "final");

  let doc = await (
    await s.page("/api/model/crate/notes", {
      method: "POST",
      body: { text: "Roof too yellow \u2014 warmer", part: "Attic", author: "someone else" },
    })
  ).json();
  assert.equal(doc.model, "crate");
  assert.equal(doc.notes.length, 1);
  const note = doc.notes[0];
  assert.equal(note.author, "Alice", "the author is the signed-in person, whatever the body says");
  assert.equal(note.side, "new");
  assert.equal(note.text, "Roof too yellow - warmer");
  assert.equal(note.done, false);
  assert.ok(!("doneAt" in note));

  doc = await (await s.page(`/api/model/crate/notes/${note.id}`, { method: "PATCH", body: { done: true } })).json();
  assert.equal(doc.notes[0].done, true);
  assert.ok(doc.notes[0].doneAt);
  doc = await (
    await s.page(`/api/model/crate/notes/${note.id}`, { method: "PATCH", body: { done: false, text: "Roof warmer" } })
  ).json();
  assert.equal(doc.notes[0].done, false);
  assert.equal(doc.notes[0].text, "Roof warmer");
  assert.ok(!("doneAt" in doc.notes[0]));

  doc = await (await s.page("/api/model/crate/status", { method: "PUT", body: { status: "Final" } })).json();
  assert.equal(doc.status, "final");
  assert.ok(doc.statusChanged);
  assert.equal((await s.page("/api/model/crate/status", { method: "PUT", body: { status: "done" } })).status, 400);

  const again = await (await s.page("/api/catalogue")).json();
  assert.equal(again.models[0].status, "final");
  assert.equal(again.models[0].noteCount, 1);

  doc = await (await s.page(`/api/model/crate/notes/${note.id}`, { method: "DELETE" })).json();
  assert.equal(doc.notes.length, 0);
  assert.equal((await s.page(`/api/model/crate/notes/${note.id}`, { method: "DELETE" })).status, 404);
  assert.equal((await s.page("/api/model/nope/notes")).status, 404);
  assert.equal((await s.page("/api/prop/rope/notes", { method: "POST", body: { text: "thicker" } })).status, 200);

  const check = await s.page("/api/model/crate/check", { method: "POST" });
  assert.equal(check.status, 501);
  assert.match((await check.json()).error, /computer that builds the models/);
});

test("notes and statuses survive a push that drops the model", async (t) => {
  const s = await setup(t);
  const glb = await s.putBlob(tinyGlb());
  await s.agent("/agent/catalogue", { method: "PUT", body: { models: [entry("crate", glb)] } });
  await s.page("/api/model/crate/notes", { method: "POST", body: { text: "keep me" } });
  await s.page("/api/model/crate/status", { method: "PUT", body: { status: "final" } });
  await s.agent("/agent/catalogue", { method: "PUT", body: { models: [entry("barrel", glb)] } });
  const notes = await (await s.agent("/agent/notes")).json();
  assert.equal(notes.models.crate.status, "final");
  assert.equal(notes.models.crate.notes[0].text, "keep me");
  assert.equal(notes.models.crate.notes[0].author, "owner", "no PEOPLE: the email before @");
  assert.equal(notes.models.barrel, undefined, "only ids with a status or notes");
  await s.agent("/agent/catalogue", { method: "PUT", body: { models: [entry("crate", glb)] } });
  const cat = await (await s.page("/api/catalogue")).json();
  assert.equal(cat.models[0].status, "final");
  assert.equal(cat.models[0].noteCount, 1);
});

test("notes are numbered per model and keep their marks and view; older rows get the next number", async (t) => {
  const s = await setup(t);
  const glb = await s.putBlob(tinyGlb());
  await s.agent("/agent/catalogue", {
    method: "PUT",
    body: { models: [entry("crate", glb)], props: [{ id: "rope", name: "Rope", glbBlob: glb }] },
  });
  // A row from before the numbers and marks.
  await s.env.DB.prepare(
    "INSERT INTO notes (id, kind, target, text, author, created) VALUES ('old1', 'model', 'crate', 'old', 'owner', '2026-01-01')",
  ).run();
  const marks = [
    [0.12345, 1.5, -2],
    [1, "x", 2],
    [3, 4],
    [0, 0, 1e9],
  ];
  let doc = await (
    await s.page("/api/model/crate/notes", {
      method: "POST",
      body: { text: "wall flickers", part: "Wall", marks, view: { yaw: -1, pitch: 9, zoom: 0.5, cut: 0.4, front: 2 } },
    })
  ).json();
  const [legacy, marked] = doc.notes;
  assert.equal(legacy.no, 1);
  assert.equal(marked.no, 2);
  assert.deepEqual(marked.marks, [[0.123, 1.5, -2]], "bad points are dropped, the rest rounded to a mm");
  assert.equal(marked.side, "new");
  assert.deepEqual(marked.view, { yaw: 5.283, pitch: 1.45, zoom: 0.5, cut: 0.4, front: 0.95 });
  doc = await (
    await s.page("/api/model/crate/notes", { method: "POST", body: { text: "no marks", marks: [[1, 2]] } })
  ).json();
  assert.equal(doc.notes[2].no, 3);
  assert.ok(!("marks" in doc.notes[2]) && !("view" in doc.notes[2]), "no good point: no marks, no view");
  doc = await (
    await s.page("/api/prop/rope/notes", { method: "POST", body: { text: "thicker", marks: [[1, 2, 3]] } })
  ).json();
  assert.equal(doc.notes[0].no, 1, "props number their own notes");
  assert.ok(!("marks" in doc.notes[0]), "props take no marks");
  const all = await (await s.agent("/agent/notes")).json();
  assert.deepEqual(
    all.models.crate.notes.map((n) => n.no),
    [1, 2, 3],
  );
});

test("Access: no token, a wrong audience, another team, an expired token are 401; missing settings 500", async (t) => {
  const s = await setup(t);
  const logs = captureLogs(t);
  const other = await (await import("./helpers.mjs")).fakeAccess();
  const now = Math.floor(Date.now() / 1000);
  const good = await s.access.token("a@b.test");
  const bad = [
    null,
    "not a token",
    await s.access.token("a@b.test", { aud: ["someone-else"] }),
    await s.access.token("a@b.test", { exp: now - 120 }),
    await s.access.token("a@b.test", { iss: "https://other.cloudflareaccess.com" }),
    await other.token("a@b.test", { iss: s.access.issuer, aud: [s.access.audience] }),
    `${good.split(".")[0]}.${Buffer.from(JSON.stringify({ email: "boss@b.test", aud: [s.access.audience], iss: s.access.issuer, exp: now + 99 })).toString("base64url")}.${good.split(".")[2]}`,
  ];
  for (const token of bad) {
    for (const path of ["/api/catalogue", "/", `/blob/${"0".repeat(64)}`]) {
      const res = await s.page(path, { token });
      assert.equal(res.status, 401, `${path} ${String(token).slice(0, 20)}`);
    }
  }
  assert.ok(logs.some((l) => /none/.test(l)));
  assert.ok(
    logs.some((l) => /ACCESS_AUD/.test(l)),
    "a wrong audience names the setting",
  );
  assert.ok(logs.some((l) => /expired/.test(l)));
  assert.ok(
    logs.every((l) => !bad.some((tk) => tk && tk.length > 20 && l.includes(tk))),
    "never the token",
  );
  assert.equal(
    (await s.page("/api/catalogue", { token: await s.access.token("a@b.test", { exp: now - 30 }) })).status,
    200,
    "a minute of skew",
  );
  assert.equal(s.access.reads, 1, "the team's keys are read once");

  for (const missing of ["ACCESS_AUD", "ACCESS_TEAM_DOMAIN"]) {
    const env = { ...s.env, [missing]: "" };
    const res = await s.worker.fetch(
      new Request(`${BASE}/api/catalogue`, { headers: { "Cf-Access-Jwt-Assertion": good } }),
      env,
      {},
    );
    assert.equal(res.status, 500);
    assert.match((await res.json()).error, new RegExp(missing));
  }
});

test("the agent signature: good, another key, an old time, an altered body, no AGENT_KEYS", async (t) => {
  const s = await setup(t);
  const logs = captureLogs(t);
  assert.equal((await s.agent("/agent/notes")).status, 200);
  const { agentKey } = await import("./helpers.mjs");
  assert.equal((await s.agent("/agent/notes", { key: agentKey() })).status, 401);
  assert.equal((await s.agent("/agent/notes", { time: Date.now() - 6 * 60 * 1000 })).status, 401);
  const body = Buffer.from(JSON.stringify({ status: "final" }));
  const headers = {
    ...signAgent(s.key, "PUT", `${BASE}/agent/model/crate/status`, body),
    "Content-Type": "application/json",
  };
  const altered = await s.call(`${BASE}/agent/model/crate/status`, {
    method: "PUT",
    headers,
    body: JSON.stringify({ status: "in-work" }),
  });
  assert.equal(altered.status, 401);
  const same = await s.call(`${BASE}/agent/model/crate/status`, { method: "PUT", headers, body });
  assert.equal(same.status, 200);
  assert.equal((await s.call(`${BASE}/agent/notes`)).status, 401, "no signature");
  assert.ok(logs.some((l) => /no key in AGENT_KEYS/.test(l)) && logs.some((l) => /5 minutes/.test(l)));
  const res = await s.worker.fetch(new Request(`${BASE}/agent/notes`), { ...s.env, AGENT_KEYS: undefined }, {});
  assert.equal(res.status, 500);
  assert.match((await res.json()).error, /AGENT_KEYS/);
});

test("blobs: missing listed, a wrong hash refused, a catalogue naming a missing blob refused whole", async (t) => {
  const s = await setup(t);
  const glb = tinyGlb();
  const h = sha(glb);
  let res = await s.agent("/agent/blobs/missing", { method: "POST", body: { hashes: [h, h] } });
  assert.deepEqual(await res.json(), { missing: [h] });
  res = await s.agent(`/agent/blobs/${"a".repeat(64)}`, { method: "PUT", body: glb });
  assert.equal(res.status, 400);
  await s.putBlob(glb);
  await s.putBlob(glb);
  assert.equal(s.env.BLOBS.writes, 1, "a known blob is not written again");
  res = await s.agent("/agent/blobs/missing", { method: "POST", body: { hashes: [h] } });
  assert.deepEqual(await res.json(), { missing: [] });

  const absent = "b".repeat(64);
  res = await s.agent("/agent/catalogue", {
    method: "PUT",
    body: { models: [entry("crate", h), entry("barrel", absent)] },
  });
  assert.equal(res.status, 400);
  assert.deepEqual((await res.json()).missing, [absent]);
  assert.deepEqual((await (await s.agent("/agent/catalogue")).json()).models, [], "nothing written");
  res = await s.agent("/agent/catalogue", { method: "PUT", body: { models: [entry("crate", h), entry("crate", h)] } });
  assert.equal(res.status, 400, "an id twice");

  res = await s.page(`/blob/${h}.glb`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "model/gltf-binary");
  assert.equal(res.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), glb);
  assert.equal((await s.page(`/blob/${absent}`)).status, 404);
});

test("the page is served from blobs: index.html at /, types and caching, 404 for the rest", async (t) => {
  const s = await setup(t);
  assert.equal((await s.page("/")).status, 404, "no page pushed yet");
  const html = await s.putBlob(Buffer.from("<!doctype html><title>x</title>"), "text/html");
  const js = await s.putBlob(Buffer.from("export const x = 1;\n"), "text/javascript");
  let res = await s.agent("/agent/page", { method: "PUT", body: { files: { "app.js": js } } });
  assert.equal(res.status, 400, "no index.html");
  res = await s.agent("/agent/page", {
    method: "PUT",
    body: { files: { "index.html": html, "vendor/x/a.js": js, "c.css": "c".repeat(64) } },
  });
  assert.equal(res.status, 400, "a missing blob");
  res = await s.agent("/agent/page", { method: "PUT", body: { files: { "index.html": html, "vendor/x/a.js": js } } });
  assert.equal(res.status, 200);

  res = await s.page("/");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.match(await res.text(), /<title>x/);
  res = await s.page("/vendor/x/a.js");
  assert.equal(res.headers.get("Content-Type"), "text/javascript; charset=utf-8");
  assert.match(res.headers.get("Cache-Control"), /max-age=300/);
  assert.equal((await s.page("/nope.js")).status, 404);
  assert.equal((await s.page("/../index.html")).status, 200, "URL parsing folds ../ away");
});
