import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

export const HOME = process.env.DEVSPACE_FOUNDATION_HOME || path.join(os.homedir(), ".devspace", "foundation-speed");

export async function readInput() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

export function out(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

export function fail(message, extra = {}, code = 1) {
  out({ ok: false, error: message, ...extra });
  process.exitCode = code;
}

export function sha256(value) {
  const h = crypto.createHash("sha256");
  h.update(Buffer.isBuffer(value) ? value : String(value));
  return h.digest("hex");
}

export async function ensureDir(dir) { await fsp.mkdir(dir, { recursive: true }); }

export async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, "utf8")); }
  catch (e) { if (e?.code === "ENOENT") return fallback; throw e; }
}

export async function atomicJson(file, value) {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  await fsp.rename(tmp, file);
}

export async function run(exe, args = [], opts = {}) {
  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? 15000;
  return await new Promise((resolve) => {
    const maxOutput = opts.maxOutput ?? 250000;
    let stdout = "", stderr = "", settled = false;
    let child;
    try {
      child = spawn(exe, args, {
        cwd: opts.cwd,
        windowsHide: true,
        shell: false,
        env: { ...process.env, ...(opts.env || {}) }
      });
    } catch (e) {
      resolve({ ok: false, code: null, stdout: "", stderr: String(e), durationMs: Date.now() - started, missing: e?.code === "ENOENT" });
      return;
    }
    const timer = setTimeout(() => {
      if (settled) return;
      child.kill();
    }, timeoutMs);
    child.stdout?.on("data", (d) => { if (stdout.length < maxOutput) stdout += d.toString(); });
    child.stderr?.on("data", (d) => { if (stderr.length < maxOutput) stderr += d.toString(); });
    child.on("error", (e) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      resolve({ ok: false, code: null, stdout, stderr: stderr || String(e), durationMs: Date.now() - started, missing: e?.code === "ENOENT" });
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      resolve({
        ok: code === 0,
        code,
        signal,
        stdout: opts.trimOutput === false ? stdout : stdout.trim(),
        stderr: opts.trimOutput === false ? stderr : stderr.trim(),
        durationMs: Date.now() - started,
        missing: false
      });
    });
  });
}

export async function commandVersion(exe, args = ["--version"], cwd) {
  const r = await run(exe, args, { cwd, timeoutMs: 5000 });
  const text = (r.stdout || r.stderr || "").split(/\r?\n/)[0].trim();
  return { available: r.ok, version: r.ok ? text : null };
}

export function repoKey(repoPath) { return sha256(path.resolve(repoPath).toLowerCase()).slice(0, 24); }

async function hashChangedFiles(root, statusRaw) {
  const parts = [statusRaw];
  const lines = statusRaw.split(/\r?\n/).filter(Boolean);
  const changed = [];
  for (const line of lines) {
    const p0 = line.slice(3).trim();
    const p = p0.includes(" -> ") ? p0.split(" -> ").pop() : p0;
    changed.push(p);
    const full = path.resolve(root, p);
    try {
      const st = await fsp.stat(full);
      if (st.isFile() && st.size <= 10 * 1024 * 1024) {
        parts.push(p, await fsp.readFile(full));
      } else parts.push(`${p}:${st.size}:${st.mtimeMs}`);
    } catch { parts.push(`${p}:missing`); }
  }
  const h = crypto.createHash("sha256");
  for (const part of parts) h.update(Buffer.isBuffer(part) ? part : String(part));
  return { dirtyHash: h.digest("hex"), changedFiles: [...new Set(changed)] };
}

export async function gitFingerprint(repoPath) {
  const rootR = await run("git", ["-C", repoPath, "rev-parse", "--show-toplevel"], { timeoutMs: 7000 });
  if (!rootR.ok) throw new Error(`not a git repository: ${repoPath}`);
  const root = rootR.stdout.trim();
  const [headR, branchR, statusR] = await Promise.all([
    run("git", ["-C", root, "rev-parse", "HEAD"], { timeoutMs: 7000 }),
    run("git", ["-C", root, "branch", "--show-current"], { timeoutMs: 7000 }),
    run("git", ["-C", root, "status", "--porcelain=v1", "--untracked-files=all"], { timeoutMs: 10000, trimOutput: false })
  ]);
  if (!headR.ok || !statusR.ok) throw new Error("unable to fingerprint git repository");
  const dirty = await hashChangedFiles(root, statusR.stdout);
  return {
    root,
    head: headR.stdout.trim(),
    branch: branchR.ok ? branchR.stdout.trim() : "",
    clean: !statusR.stdout.trim(),
    dirtyHash: dirty.dirtyHash,
    changedFiles: dirty.changedFiles
  };
}

export async function runtimeFingerprint(repoPath) {
  const [git, node, py, py3] = await Promise.all([
    commandVersion("git", ["--version"], repoPath),
    commandVersion("node", ["--version"], repoPath),
    commandVersion("python", ["--version"], repoPath),
    commandVersion("py", ["-3", "--version"], repoPath)
  ]);
  return { platform: process.platform, arch: process.arch, git: git.version, node: node.version, python: py.version || py3.version };
}

export async function recordTiming(category, label, durationMs, status = "ok", metadata = {}) {
  try {
    const dir = path.join(HOME, "timing");
    await ensureDir(dir);
    const rec = { ts: new Date().toISOString(), category, label, durationMs, status, ...metadata };
    await fsp.appendFile(path.join(dir, "events.jsonl"), JSON.stringify(rec) + "\n", "utf8");
  } catch { /* timing must never break real work */ }
}

export async function detectPython(repoPath, explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.platform === "win32") candidates.push(path.join(repoPath, ".venv", "Scripts", "python.exe"));
  else candidates.push(path.join(repoPath, ".venv", "bin", "python"));
  candidates.push("python");
  for (const c of candidates) {
    if (c.includes(path.sep) && !fs.existsSync(c)) continue;
    const r = await run(c, ["--version"], { cwd: repoPath, timeoutMs: 5000 });
    if (r.ok) return c;
  }
  if (process.platform === "win32") {
    const r = await run("py", ["-3", "--version"], { cwd: repoPath, timeoutMs: 5000 });
    if (r.ok) return "py";
  }
  return null;
}

export function quantile(sorted, q) {
  if (!sorted.length) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos), rest = pos - base;
  return sorted[base + 1] !== undefined ? sorted[base] + rest * (sorted[base + 1] - sorted[base]) : sorted[base];
}
