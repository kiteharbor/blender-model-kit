// sync.mjs against the Worker in process, and the local server and the hosted copy agreeing.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawn, execFileSync } from "node:child_process";
import { test } from "node:test";
import { main } from "../sync.mjs";
import { CATALOGUE, tempDir, tinyGlb, useAccessFetch, workerSetup } from "./helpers.mjs";

const BASE = "https://models.test";

// A tiny game: crate (new, old from git, script, gate JSON) and barrel (new only), a prop.
function fixture() {
  const dir = tempDir();
  const write = (rel, data) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), data);
  };
  write("assets/crate.glb", tinyGlb({ name: "Crate", tris: 40, max: [1, 0.8, 1] }));
  write("assets/barrel.glb", tinyGlb({ name: "Barrel", tris: 64, max: [0.6, 1, 0.6], material: "Iron" }));
  write("tools/crate.py", "import props\nprops.rope(1)\n");
  write(
    "build/check/crate.json",
    JSON.stringify({ triangles: 40, parts: 1, islands: 2, materials: ["Wood"], problems: [] }),
  );
  write("props/rope.glb", tinyGlb({ name: "Rope", tris: 8, max: [0.3, 0.1, 0.3], material: "Rope" }));
  write("old-crate.glb", tinyGlb({ name: "OldCrate", tris: 900, max: [2, 2, 2] }));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  const oldBlob = execFileSync("git", ["hash-object", "-w", "old-crate.glb"], { cwd: dir, encoding: "utf8" }).trim();
  fs.rmSync(path.join(dir, "old-crate.glb"));
  const config = {
    title: "Tiny game models",
    root: ".",
    notesDir: "notes",
    checkDir: "build/check",
    cloud: { url: BASE },
    props: [{ id: "rope", name: "Rope", fn: "rope", glb: "props/rope.glb" }],
    models: [
      {
        id: "crate",
        name: "Crate",
        group: "props",
        status: "in work",
        new: "assets/crate.glb",
        old: "build/old/crate.glb",
        oldFrom: oldBlob,
        script: "tools/crate.py",
      },
      { id: "barrel", name: "Barrel", status: "final", new: "assets/barrel.glb" },
    ],
  };
  write("models.json", JSON.stringify(config, null, 2));
  return { dir, config: path.join(dir, "models.json"), write };
}

async function setup(t) {
  const s = await workerSetup();
  useAccessFetch(t, s.access);
  const token = await s.access.token("owner@studio.test");
  s.page = async (p, { method = "GET", body } = {}) => {
    const res = await s.call(BASE + p, {
      method,
      headers: { "Cf-Access-Jwt-Assertion": token, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.ok(res.ok, `${p}: ${res.status}`);
    return res.headers.get("Content-Type").startsWith("application/json") ? res.json() : res;
  };
  s.home = tempDir("catalogue-home-");
  s.sync = async (...argv) => {
    const out = [];
    await main(argv, {
      fetch: s.call,
      env: { MODEL_KIT_AGENT_KEY: s.key.pem, LOCALAPPDATA: s.home },
      out: (l) => out.push(l),
      err: (l) => out.push(l),
    });
    return out;
  };
  return s;
}

test("push, then the owner's notes come back through notes, pull, done and status", async (t) => {
  const s = await setup(t);
  const f = fixture();
  let out = await s.sync("push", "--config", f.config);
  assert.ok(fs.existsSync(path.join(f.dir, "build/old/crate.glb")), "the old GLB was written from git first");
  assert.ok(out.includes("crate: new (40 triangles)"), out.join("\n"));
  assert.ok(out.includes("barrel: new (64 triangles)"));
  assert.match(out.at(-1), /pushed 2 models and 1 props, 5 files uploaded .*https:\/\/models\.test\/$/);

  out = await s.sync("push", "--config", f.config);
  assert.ok(out.includes("crate: same (40 triangles)") && out.includes("barrel: same (64 triangles)"), out.join("\n"));
  assert.match(out.at(-1), /0 files uploaded/);

  f.write("assets/barrel.glb", tinyGlb({ name: "Barrel", tris: 70 }));
  out = await s.sync("push", "--config", f.config, "--only", "crate");
  assert.ok(out.includes("barrel: kept (not in --only) (64 triangles)"), out.join("\n"));
  assert.equal(
    (await s.page("/api/catalogue")).models[1].new.summary.triangles,
    64,
    "the cloud kept the barrel it had",
  );
  out = await s.sync("push", "--config", f.config, "--only", "barrel");
  assert.ok(out.includes("barrel: changed (70 triangles)"), out.join("\n"));
  await assert.rejects(s.sync("push", "--config", f.config, "--only", "nope"), /no such model: nope/);

  // The owner, on the phone.
  const added = await s.page("/api/model/crate/notes", { method: "POST", body: { text: "Lid floats", part: "Lid" } });
  await s.page("/api/model/barrel/status", { method: "PUT", body: { status: "not-final" } });
  await s.page("/api/prop/rope/notes", { method: "POST", body: { text: "Thicker rope" } });
  const noteId = added.notes[0].id;

  out = await s.sync("notes", "--config", f.config);
  assert.ok(out.includes("crate [in-work]: 1 open"), out.join("\n"));
  assert.ok(out.some((l) => l.includes(`${noteId} on Lid, owner,`) && l.endsWith("Lid floats")));
  assert.ok(out.includes("barrel [not-final]"));
  assert.ok(out.includes("prop rope [no-idea]: 1 open"));
  const asJson = JSON.parse((await s.sync("notes", "--config", f.config, "--json")).join("\n"));
  assert.equal(asJson.models.crate.notes[0].text, "Lid floats");
  assert.equal(asJson.models.barrel.status, "not-final");

  // A note written locally that the cloud never saw is kept by pull.
  fs.mkdirSync(path.join(f.dir, "notes"), { recursive: true });
  const localNote = {
    id: "nlocal1",
    part: null,
    side: null,
    text: "local only",
    author: "lead",
    created: "2026-01-01T00:00:00.000Z",
    done: false,
  };
  fs.writeFileSync(
    path.join(f.dir, "notes/crate.json"),
    JSON.stringify({ model: "crate", status: "final", statusChanged: "2026-01-01T00:00:00.000Z", notes: [localNote] }),
  );
  out = await s.sync("pull", "--config", f.config);
  assert.match(out[0], /pulled: 3 notes files written/);
  assert.ok(
    out.some((l) => l.includes("model crate nlocal1: local only")),
    out.join("\n"),
  );
  const crate = JSON.parse(fs.readFileSync(path.join(f.dir, "notes/crate.json"), "utf8"));
  assert.deepEqual(
    crate.notes.map((n) => n.id),
    ["nlocal1", noteId],
  );
  assert.equal(crate.status, "final", "the cloud has no status set for crate: the local one stays");
  const barrel = JSON.parse(fs.readFileSync(path.join(f.dir, "notes/barrel.json"), "utf8"));
  assert.equal(barrel.status, "not-final", "a status set in the cloud wins");
  assert.ok(fs.existsSync(path.join(f.dir, "notes/props/rope.json")));
  assert.match((await s.sync("pull", "--config", f.config))[0], /0 notes files written, 3 unchanged/);

  out = await s.sync("done", "crate", noteId, "--config", f.config);
  assert.deepEqual(out, [`model crate: note ${noteId} done`]);
  out = await s.sync("status", "crate", "final", "--url", BASE);
  assert.deepEqual(out, ["model crate: final"]);
  const doc = await s.page("/api/model/crate/notes");
  assert.equal(doc.notes[0].done, true);
  assert.equal(doc.status, "final");
  out = await s.sync("notes", "--config", f.config);
  assert.ok(out.includes("crate [final]"), "a done note is not listed");
  out = await s.sync("notes", "--config", f.config, "--all");
  assert.ok(out.some((l) => l.startsWith("  [done] #1 ") && l.includes(noteId)));
});

test("the local server's catalogue and the pushed entries agree", async (t) => {
  const s = await setup(t);
  const f = fixture();
  await s.sync("push", "--config", f.config);

  const server = spawn(process.execPath, [path.join(CATALOGUE, "server.mjs"), "--config", f.config, "--port", "0"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => server.kill());
  let stderr = "";
  server.stderr.on("data", (c) => (stderr += c));
  const local = await new Promise((resolve, reject) => {
    let text = "";
    server.stdout.on("data", (c) => {
      text += c;
      const m = text.match(/http:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) resolve(`http://127.0.0.1:${m[1]}`);
    });
    server.on("exit", (code) => reject(new Error(`server exited ${code}: ${stderr}`)));
  });
  const realFetch = (url) => fetch(url); // the fake Access passes anything else through
  const localCat = await (await realFetch(`${local}/api/catalogue`)).json();
  const localProps = await (await realFetch(`${local}/api/props`)).json();
  const cloudCat = await s.page("/api/catalogue");
  const cloudProps = await s.page("/api/props");
  assert.equal(stderr, "", "no errors in the server's log");

  assert.equal(localCat.host, "local");
  assert.equal(localCat.user, null);
  assert.equal(localCat.updated, null);
  assert.equal(localCat.models[0].scriptUrl, "/script/crate");
  assert.equal(cloudCat.host, "cloud");

  // Everything but where the files are served from is the same.
  const strip = (m) => ({
    ...m,
    scriptUrl: !!m.scriptUrl,
    old: m.old && { ...m.old, url: !!m.old.url },
    new: m.new && { ...m.new, url: !!m.new.url },
  });
  const same = ({ host, user, updated, canCheck, models, ...rest }) => ({ ...rest, models: models.map(strip) });
  assert.deepEqual(same(cloudCat), same(localCat));
  assert.equal(cloudCat.models[0].old.summary.triangles, 900);
  assert.equal(cloudCat.models[0].check.islands, 2);
  const stripProp = (p) => ({ ...p, glb: !!p.glb });
  assert.deepEqual(cloudProps.props.map(stripProp), localProps.props.map(stripProp));
  assert.equal(cloudProps.source, localProps.source);
  assert.deepEqual(cloudProps.props[0].usedIn, ["crate"]);

  // The files behind the URLs are the same bytes.
  for (const side of ["old", "new"]) {
    const a = Buffer.from(await (await realFetch(local + localCat.models[0][side].url)).arrayBuffer());
    const b = Buffer.from(await (await s.page(cloudCat.models[0][side].url)).arrayBuffer());
    assert.deepEqual(a, b, side);
  }
  const script = await s.page(cloudCat.models[0].scriptUrl);
  assert.equal(await script.text(), "import props\nprops.rope(1)\n");
});

test("sync page pushes every page file; the Worker serves it", async (t) => {
  const s = await setup(t);
  const out = await s.sync("page", "--url", BASE);
  const count = (dir) =>
    fs
      .readdirSync(dir, { withFileTypes: true })
      .reduce((n, d) => n + (d.isDirectory() ? count(path.join(dir, d.name)) : 1), 0);
  assert.match(out[0], new RegExp(`^page: ${count(path.join(CATALOGUE, "page"))} files`));
  const res = await s.page("/");
  assert.equal(await res.text(), fs.readFileSync(path.join(CATALOGUE, "page/index.html"), "utf8"));
  const css = await s.page("/style.css");
  assert.equal(css.headers.get("Content-Type"), "text/css; charset=utf-8");
  assert.match((await s.sync("page", "--url", BASE))[0], /0 uploaded/);
});

test(
  "key --new keeps the private key under DPAPI and prints only the public key",
  { skip: process.platform !== "win32" && "DPAPI is Windows only" },
  async () => {
    const home = tempDir("catalogue-key-");
    const out = [];
    const io = { env: { LOCALAPPDATA: home }, out: (l) => out.push(l), err: () => {} };
    await main(["key", "--new"], io);
    const file = path.join(home, "kiteharbor", "model-kit", "agent-key.dpapi");
    const stored = fs.readFileSync(file, "utf8");
    assert.ok(!stored.includes("PRIVATE KEY"), "never written unprotected");
    assert.equal(out.length, 1);
    assert.equal(Buffer.from(out[0], "base64").length, 32);
    await assert.rejects(main(["key", "--new"], io), /exists/);
    await main(["key", "--public"], io);
    assert.equal(out[1], out[0], "the stored key decrypts to the same pair");
  },
);
