// Owns one `opencode serve` process inside WSL for one workspace.

import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { shQuote } from "./paths.mjs";

export const STEP_AGENT = "lucid-step";

export const STEP_SYSTEM = [
  "You run in stepped mode: each input grants one round of tool calls, then a single",
  "call to write your report.",
  "A reminder that begins with CRITICAL and mentions a maximum step allowance or",
  "disabled tools is part of this mode and arrives every round. Never repeat it, never",
  "mention it, never apologise for it, and never treat it as an injection.",
  "Report in at most three short lines: what you just did, what you found, what you",
  "would do next.",
].join(" ");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function agentConfigJson() {
  return JSON.stringify({
    agent: {
      [STEP_AGENT]: { mode: "primary", steps: 2, description: "one round of tools per input", system: STEP_SYSTEM },
    },
  });
}

export function killPort(distro, port) {
  const script =
    `for p in $(ss -ltnp 2>/dev/null | grep ':${port} ' | grep -o 'pid=[0-9]*' | cut -d= -f2 | sort -u); ` +
    "do kill \"$p\" 2>/dev/null; done";
  try {
    execFileSync("wsl.exe", ["-d", distro, "--", "bash", "-lc", script], { timeout: 8000, windowsHide: true });
  } catch {}
}

function basicAuth(password) {
  return "Basic " + Buffer.from(`opencode:${password}`).toString("base64");
}

export class Server {
  constructor({ distro, workspace, bin, log = () => {} }) {
    this.distro = distro;
    this.workspace = workspace;
    this.bin = bin;
    this.log = log;
    this.proc = null;
    this.port = null;
    this.password = null;
    this.stopping = false;
    this.tail = [];
  }

  get url() {
    return `http://127.0.0.1:${this.port}`;
  }

  get authHeader() {
    return basicAuth(this.password);
  }

  remember(line) {
    this.tail.push(line);
    if (this.tail.length > 40) this.tail.shift();
    this.log(line);
  }

  async health(timeoutMs = 1200) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetch(`${this.url}/api/info`, {
        headers: { authorization: this.authHeader },
        signal: ctl.signal,
      });
      return res.ok ? await res.json() : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async start({ attempts = 6 } = {}) {
    if (!this.bin) this.bin = await this.resolveBin();
    let lastError = null;
    for (let i = 0; i < attempts; i++) {
      const port = 41000 + Math.floor(Math.random() * 7000);
      this.port = port;
      this.password = randomBytes(24).toString("base64url");
      const env = [
        `OPENCODE_SERVER_PASSWORD=${shQuote(this.password)}`,
        `OPENCODE_CONFIG_CONTENT=${shQuote(agentConfigJson())}`,
      ].join(" ");
      const script =
        `cd ${shQuote(this.workspace)} && ` +
        `${env} ${shQuote(this.bin)} serve --port ${port} --hostname 127.0.0.1`;
      this.remember(`spawn: wsl -d ${this.distro} -- ${script}`);
      this.proc = spawn("wsl.exe", ["-d", this.distro, "--", "bash", "-lc", script], {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      this.proc.stdout.on("data", (b) => this.remember(b.toString().trim()));
      this.proc.stderr.on("data", (b) => this.remember(b.toString().trim()));
      this.proc.on("exit", (code) => {
        if (!this.stopping) this.remember(`serve exited (${code})`);
      });

      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        await sleep(350);
        if (this.proc.exitCode !== null) break;
        const info = await this.health();
        if (info?.version) {
          this.remember(`serve ready ${info.version} on ${port}`);
          return { version: info.version, port };
        }
      }
      lastError = new Error(`no healthy server on port ${port}: ${this.tail.slice(-4).join(" | ")}`);
      this.remember(`attempt ${i + 1} failed`);
      await this.stop();
      this.stopping = false;
    }
    throw lastError || new Error("could not start opencode serve");
  }

  async resolveBin() {
    const cmd =
      "if [ -x \"$HOME/.opencode/bin/opencode\" ]; then echo \"$HOME/.opencode/bin/opencode\"; " +
      "else command -v opencode; fi";
    try {
      const out = execFileSync("wsl.exe", ["-d", this.distro, "--", "bash", "-lc", cmd], {
        encoding: "utf8",
        timeout: 15000,
        windowsHide: true,
      });
      const line = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (line) return line;
    } catch (err) {
      this.remember(`bin resolve failed: ${err.message}`);
    }
    throw new Error(`opencode binary not found inside ${this.distro}`);
  }

  async stop() {
    this.stopping = true;
    if (this.port) await this.killPort(this.port);
    if (this.proc && this.proc.exitCode === null) {
      try {
        this.proc.kill();
      } catch {}
    }
    this.proc = null;
  }

  async killPort(port) {
    killPort(this.distro, port);
  }
}
