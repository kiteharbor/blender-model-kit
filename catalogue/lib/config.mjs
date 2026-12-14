// A game's models.json, read the same way by the local server (server.mjs) and the cloud
// commands (sync.mjs). Paths come out absolute; rel() turns one back into a repository path.
import fs from "node:fs";
import path from "node:path";

export const STATUSES = ["final", "not-final", "in-work", "no-idea"];
export const STATUS_LABELS = {
  final: "final",
  "not-final": "not final",
  "in-work": "in work",
  "no-idea": "no idea yet",
};

export function normalizeStatus(s, fallback = "no-idea") {
  if (!s) return fallback;
  const k = String(s)
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-");
  if (k === "no-idea-yet") return "no-idea";
  return STATUSES.includes(k) ? k : fallback;
}

export function loadConfig(configPath) {
  const file = path.resolve(configPath);
  const configDir = path.dirname(file);
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const root = path.resolve(configDir, raw.root || ".");
  const notesDir = path.resolve(root, raw.notesDir || path.join(path.relative(root, configDir), "notes"));
  const checkDir = raw.checkDir ? path.resolve(root, raw.checkDir) : null;
  const models = (raw.models || []).map((m) => ({
    id: String(m.id),
    name: m.name || m.id,
    group: m.group || "",
    old: m.old ? path.resolve(root, m.old) : null,
    oldFrom: m.oldFrom || null,
    oldScale: m.oldScale === undefined ? "fit" : m.oldScale,
    new: m.new ? path.resolve(root, m.new) : null,
    script: m.script ? path.resolve(root, m.script) : null,
    check: m.check ? path.resolve(root, m.check) : checkDir ? path.join(checkDir, `${m.id}.json`) : null,
    status: normalizeStatus(m.status, "not-final"),
    raw: m,
  }));
  for (const m of models) {
    if (!/^[A-Za-z0-9_.-]+$/.test(m.id)) throw new Error(`model id "${m.id}": use letters, digits, _ . - only`);
  }
  const rel = (p) => (p ? path.relative(root, p).split(path.sep).join("/") : null);
  return {
    file,
    root,
    rel,
    title: raw.title || "Model catalogue",
    notesDir,
    checkDir,
    checkCommand: Array.isArray(raw.checkCommand) ? raw.checkCommand : null,
    propsFile: raw.propsFile ? path.resolve(root, raw.propsFile) : null,
    inlineProps: raw.props || [],
    cloudUrl: raw.cloud && typeof raw.cloud.url === "string" ? raw.cloud.url.replace(/\/+$/, "") : null,
    models,
  };
}
