// The model catalogue's local server: serves the page, the GLBs named in a game's models.json,
// a summary of each GLB, the geometry gate's JSON, and reads and writes the notes and statuses.
// Node's own modules only, no npm packages. It listens on 127.0.0.1 only and sends nothing
// anywhere. The hosted copy (cloud/worker.js) answers the same API from Cloudflare.
//
//   node tools/model-kit/catalogue/server.mjs --config <models.json> [--port 8765]
//
// The formats of models.json and of a notes file are in README.md next to this file. What the
// page shows of a model is built in lib/, shared with sync.mjs.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, normalizeStatus, STATUSES } from "./lib/config.mjs";
import { extractOldGlbs, readCheck, run } from "./lib/files.mjs";
import { cleanMarks, cleanText, cleanView, newNoteId, notesDoc, numberNotes, writeNotes } from "./lib/notes.mjs";
import { localCatalogue, localProps } from "./lib/entries.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const args = { port: 8765, host: "127.0.0.1", config: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--config") args.config = argv[++i];
    else if (a === "--port") args.port = Number(argv[++i]);
    else if (a === "--help" || a === "-h") args.help = true;
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.config) {
  console.log("usage: node server.mjs --config <models.json> [--port 8765]");
  process.exit(args.help ? 0 : 2);
}

let config = loadConfig(args.config);
const reload = () => (config = loadConfig(args.config));

// ---------- the gate, run on request ----------

async function runCheck(m) {
  if (!config.checkCommand) return { error: "no checkCommand in models.json" };
  if (!m.new || !fs.existsSync(m.new)) return { error: "no new GLB" };
  const root = config.root;
  const argv = config.checkCommand.map((a) =>
    a.replaceAll("{glb}", m.new).replaceAll("{id}", m.id).replaceAll("{root}", root),
  );
  const [cmd, ...rest] = argv;
  const { stdout, stderr } = await run(cmd, rest, { cwd: root, timeout: 5 * 60 * 1000 });
  const text = String(stdout);
  // Blender prints its own lines first: take the last line that parses as JSON, else the
  // block from the last line that starts with a brace to the end.
  let found = null;
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0 && !found; i--) {
    const t = lines[i].trim();
    if (!t.startsWith("{") && !t.startsWith("[")) continue;
    try {
      found = JSON.parse(t);
    } catch {
      try {
        found = JSON.parse(lines.slice(i).join("\n"));
      } catch {
        // an earlier line, then
      }
    }
  }
  if (!found) return { error: `no JSON in the gate's output: ${String(stderr).slice(-400) || text.slice(-400)}` };
  fs.mkdirSync(path.dirname(m.check), { recursive: true });
  fs.writeFileSync(m.check, JSON.stringify(found, null, 2) + "\n", "utf8");
  return { check: readCheck(m.check, config.rel) };
}

// ---------- http ----------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".glb": "model/gltf-binary",
  ".py": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

function send(res, code, body, type = "application/json; charset=utf-8") {
  const data = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store" });
  res.end(data);
}

function sendFile(res, file) {
  if (!file || !fs.existsSync(file)) return send(res, 404, { error: "not found" });
  const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
  res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store" });
  fs.createReadStream(file).pipe(res);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 1024 * 1024) {
        reject(new Error("body too large"));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function findModel(id) {
  return config.models.find((m) => m.id === id) || null;
}

function findProp(id) {
  return localProps(config).props.find((p) => p.id === id) || null;
}

async function handleNotes(req, res, kind, id, rest) {
  const target = kind === "prop" ? findProp(id) : findModel(id);
  if (!target) return send(res, 404, { error: `no ${kind} ${id}` });
  const dir = config.notesDir;
  const doc = notesDoc(dir, kind, id, target.status);

  if (rest.length === 1 && rest[0] === "notes" && req.method === "GET") return send(res, 200, doc);

  if (rest.length === 1 && rest[0] === "notes" && req.method === "POST") {
    const b = await readBody(req);
    const text = cleanText(b.text, 4000).trim();
    if (!text) return send(res, 400, { error: "empty note" });
    const marks = kind === "model" ? cleanMarks(b.marks) : null;
    const view = marks ? cleanView(b.view) : null;
    const note = {
      id: newNoteId(),
      no: numberNotes(doc.notes) + 1,
      part: b.part ? cleanText(b.part, 200) : null,
      side: b.side === "old" ? "old" : b.part || marks ? "new" : null,
      ...(marks ? { marks } : {}),
      ...(view ? { view } : {}),
      text,
      author: cleanText(b.author || "owner", 40),
      created: new Date().toISOString(),
      done: false,
    };
    doc.notes.push(note);
    writeNotes(dir, kind, id, doc);
    return send(res, 200, doc);
  }

  if (rest.length === 2 && rest[0] === "notes") {
    const note = doc.notes.find((n) => n.id === rest[1]);
    if (!note) return send(res, 404, { error: "no such note" });
    if (req.method === "DELETE") {
      doc.notes = doc.notes.filter((n) => n.id !== rest[1]);
    } else if (req.method === "PATCH") {
      const b = await readBody(req);
      if (typeof b.done === "boolean") {
        note.done = b.done;
        note.doneAt = b.done ? new Date().toISOString() : undefined;
      }
      if (typeof b.text === "string" && b.text.trim()) note.text = cleanText(b.text, 4000).trim();
    } else return send(res, 405, { error: "method" });
    writeNotes(dir, kind, id, doc);
    return send(res, 200, doc);
  }

  if (rest.length === 1 && rest[0] === "status" && req.method === "PUT") {
    const b = await readBody(req);
    const s = normalizeStatus(b.status, null);
    if (!s) return send(res, 400, { error: `status is one of ${STATUSES.join(", ")}` });
    doc.status = s;
    doc.statusChanged = new Date().toISOString();
    writeNotes(dir, kind, id, doc);
    return send(res, 200, doc);
  }

  return send(res, 404, { error: "not found" });
}

// The page is the folder page/, served as it is (the hosted copy serves the same folder).
const PAGE = path.join(HERE, "page");

function pageFile(pathname) {
  const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  const file = path.resolve(PAGE, rel);
  if (file !== PAGE && !file.startsWith(PAGE + path.sep)) return null;
  return fs.existsSync(file) && fs.statSync(file).isFile() ? file : null;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);

    const page = req.method === "GET" && !["api", "glb", "script"].includes(parts[0]) ? pageFile(url.pathname) : null;
    if (page) return sendFile(res, page);

    if (parts[0] === "api") {
      if (parts[1] === "catalogue" && req.method === "GET") {
        reload();
        return send(res, 200, localCatalogue(config));
      }
      if (parts[1] === "props" && parts.length === 2 && req.method === "GET") return send(res, 200, localProps(config));
      if (parts[1] === "model" && parts[2]) {
        if (parts[3] === "check" && req.method === "POST") {
          const m = findModel(parts[2]);
          if (!m) return send(res, 404, { error: "no such model" });
          return send(res, 200, await runCheck(m));
        }
        return await handleNotes(req, res, "model", parts[2], parts.slice(3));
      }
      if (parts[1] === "prop" && parts[2]) return await handleNotes(req, res, "prop", parts[2], parts.slice(3));
      return send(res, 404, { error: "no such api" });
    }

    if (parts[0] === "glb" && parts.length === 3) {
      if (parts[1] === "prop") {
        const p = findProp(parts[2]);
        return sendFile(res, p && p.glbPath ? path.resolve(config.root, p.glbPath) : null);
      }
      const m = findModel(parts[1]);
      if (!m) return send(res, 404, { error: "no such model" });
      return sendFile(res, parts[2] === "old" ? m.old : parts[2] === "new" ? m.new : null);
    }

    if (parts[0] === "script" && parts[1]) {
      const m = findModel(parts[1]);
      return sendFile(res, m ? m.script : null);
    }

    return send(res, 404, { error: "not found" });
  } catch (e) {
    console.error(e);
    return send(res, 500, { error: String(e.message || e) });
  }
});

await extractOldGlbs(config);
server.listen(args.port, args.host, () => {
  const { port } = server.address();
  console.log(
    `${config.title}: http://${args.host}:${port}/  (${config.models.length} models, notes in ${config.rel(config.notesDir)})`,
  );
});
