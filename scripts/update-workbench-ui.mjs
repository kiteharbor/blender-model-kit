// Copies Workbench UI, the look shared by the studio's tools (kiteharbor/workbench-ui), into the
// catalogue page: its stylesheet and the browser modules the page uses, into
// catalogue/page/vendor/workbench-ui/. Never edit those copies: change the kit, then run this again.
//
//   node scripts/update-workbench-ui.mjs [--from <workbench-ui folder>]
//
// The folder defaults to WORKBENCH_UI or ../workbench-ui next to this repository. The kit's version
// and commit go into the first line of every copy.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = join(dirname(fileURLToPath(import.meta.url)), "..");
const at = process.argv.indexOf("--from");
const from = resolve(at > 0 ? process.argv[at + 1] : (process.env.WORKBENCH_UI ?? join(repo, "..", "workbench-ui")));
if (!existsSync(join(from, "dist", "workbench.css"))) {
  console.error(`No Workbench UI at ${from}. Pass --from <folder>.`);
  process.exit(1);
}

const to = join(repo, "catalogue", "page", "vendor", "workbench-ui");
const FILES = [
  "workbench.css",
  ...["theme", "layout", "toast", "dialog", "info", "format", "icons"].map((m) => `js/${m}.js`),
];

const version = JSON.parse(readFileSync(join(from, "package.json"), "utf8")).version;
let commit = "unknown";
try {
  commit = execFileSync("git", ["-C", from, "rev-parse", "--short=12", "HEAD"], { encoding: "utf8" }).trim();
} catch {
  // not a git checkout: the version alone says what was copied
}
const stamp = `/* Workbench UI ${version} (${commit}), copied by scripts/update-workbench-ui.mjs: change the kit, not this copy. */\n`;

for (const file of FILES) {
  const text = readFileSync(join(from, "dist", file), "utf8").replace(/\r\n/g, "\n");
  mkdirSync(dirname(join(to, file)), { recursive: true });
  writeFileSync(join(to, file), stamp + text);
}
console.log(`Copied Workbench UI ${version} (${commit}) into catalogue/page/vendor/workbench-ui.`);
