// The files a catalogue entry is made of: old GLBs written from git history, GLB summaries
// (cached by mtime) and the geometry gate's JSON.
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { summarizeGlb } from "../glb.mjs";

export function run(cmd, argv, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, argv, { maxBuffer: 256 * 1024 * 1024, encoding: "buffer", ...opts }, (err, stdout, stderr) => {
      resolve({ err, stdout, stderr });
    });
  });
}

// Writes each missing old GLB from `oldFrom` (`<rev>:<path>` for git show).
export async function extractOldGlbs(config, log = console) {
  for (const m of config.models) {
    if (!m.old || !m.oldFrom || fs.existsSync(m.old)) continue;
    const { err, stdout, stderr } = await run("git", ["show", m.oldFrom], { cwd: config.root });
    if (err) {
      log.warn(`old ${m.id}: git show ${m.oldFrom} failed: ${String(stderr).trim()}`);
      continue;
    }
    fs.mkdirSync(path.dirname(m.old), { recursive: true });
    fs.writeFileSync(m.old, stdout);
    log.log(`old ${m.id}: ${m.oldFrom} -> ${config.rel(m.old)}`);
  }
}

const summaryCache = new Map();

export function glbSummary(file) {
  if (!file || !fs.existsSync(file)) return null;
  const stat = fs.statSync(file);
  const hit = summaryCache.get(file);
  if (hit && hit.mtime === stat.mtimeMs) return hit.summary;
  let summary;
  try {
    summary = summarizeGlb(file);
  } catch (e) {
    summary = { error: String(e.message || e) };
  }
  summary.bytes = stat.size;
  summaryCache.set(file, { mtime: stat.mtimeMs, summary });
  return summary;
}

// The gate's JSON (check_model.py --json). Tolerant: an object with triangles, parts,
// islands, materials, problems; or a list of such objects, the first one taken.
export function readCheck(file, rel = (p) => p) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    let j = JSON.parse(fs.readFileSync(file, "utf8"));
    if (Array.isArray(j)) j = j[0] || {};
    if (j && j.results && Array.isArray(j.results)) j = j.results[0] || {};
    const problems = Array.isArray(j.problems)
      ? j.problems.map((p) => (typeof p === "string" ? p : JSON.stringify(p)))
      : [];
    return {
      triangles: j.triangles ?? null,
      parts: j.parts ?? null,
      islands: j.islands ?? null,
      materials: Array.isArray(j.materials) ? j.materials.length : (j.materials ?? null),
      materialNames: Array.isArray(j.materials) ? j.materials : null,
      problems,
      passed: j.passed ?? j.ok ?? problems.length === 0,
      checkedAt: fs.statSync(file).mtime.toISOString(),
    };
  } catch (e) {
    return { error: `cannot read ${rel(file)}: ${e.message}` };
  }
}
