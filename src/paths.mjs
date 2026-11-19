// Path handling: lucid runs on Windows, the opencode server runs inside WSL.
// A workspace is always carried around as a WSL path; the human sees both.

import { execFileSync } from "node:child_process";

export function toWslPath(input) {
  if (!input) throw new Error("workspace required");
  let p = String(input).trim().replace(/^"|"$/g, "").replace(/\\/g, "/");
  if (p.startsWith("/")) {
    if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
    return p;
  }
  const drive = /^([A-Za-z]):(\/.*)?$/.exec(p);
  if (!drive) throw new Error(`not a Windows or WSL path: ${input}`);
  const rest = (drive[2] || "/").replace(/\/+$/, "");
  return `/mnt/${drive[1].toLowerCase()}${rest}`;
}

export function toWindowsPath(input) {
  const p = toWslPath(input);
  const m = /^\/mnt\/([a-z])(\/.*)?$/.exec(p);
  if (!m) return null;
  return `${m[1].toUpperCase()}:${(m[2] || "/").replace(/\//g, "\\")}`;
}

// The shell string handed to `wsl.exe -- bash -lc`. Single-quoted, so refuse
// anything that would break out of the quote.
export function shQuote(value) {
  const s = String(value);
  if (s.includes("'")) throw new Error(`single quote not allowed here: ${s}`);
  return `'${s}'`;
}

export function listDistros() {
  try {
    const out = execFileSync("wsl.exe", ["-l", "-q"], { encoding: "utf16le", timeout: 8000 });
    return out
      .split(/\r?\n/)
      .map((s) => s.replace(/\0/g, "").trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

export function pickDistro(preferred) {
  const all = listDistros();
  if (preferred && all.includes(preferred)) return preferred;
  return all[0] || "Ubuntu";
}
