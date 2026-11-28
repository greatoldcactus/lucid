// lucid: boot, prefs, http listener.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Lucid, listen } from "./server.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.join(root, "..", "data");
const prefsFile = path.join(dataDir, "state.json");

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const log = (line) => console.log(`[lucid] ${line}`);

async function loadPrefs() {
  try {
    return JSON.parse(await readFile(prefsFile, "utf8"));
  } catch {
    return {};
  }
}

const prefs = await loadPrefs();
if (arg("workspace")) prefs.workspace = arg("workspace");
if (arg("distro")) prefs.distro = arg("distro");
if (prefs.workspace === undefined) prefs.workspace = "C:\\projects";
if (prefs.stopAfterRound === undefined) prefs.stopAfterRound = true;

async function savePrefs() {
  await mkdir(dataDir, { recursive: true });
  await writeFile(prefsFile, JSON.stringify(prefs, null, 2));
}

const lucid = new Lucid({ prefs, savePrefs, log });
await lucid.boot();

const port = Number(arg("port", process.env.LUCID_PORT || 4281));
const server = listen(lucid, port);
server.on("error", (err) => {
  log(`cannot listen on ${port}: ${err.message}`);
  process.exit(1);
});
log(`ui on http://127.0.0.1:${port}  workspace ${prefs.workspace}  (${prefs.distro})`);

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  log("shutting down");
  server.close();
  await lucid.shutdown();
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
process.on("uncaughtException", (err) => log(`uncaught: ${err.stack || err.message}`));
