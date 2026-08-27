import path from "node:path";
import fs from "node:fs";
import { readInput, out, fail, run, commandVersion, detectPython } from "../lib/common.mjs";

const WINGET_IDS = { sccache: "Mozilla.sccache", mise: "jdx.mise", hyperfine: "sharkdp.hyperfine" };
const EXES = { sccache: "sccache", mise: "mise", hyperfine: "hyperfine" };
async function xdistStatus(repoPath, pythonExe) {
  if (!repoPath && !pythonExe) return { available: false, reason: "repoPath or pythonExe required" };
  const cwd = repoPath || process.cwd();
  const py = await detectPython(cwd, pythonExe);
  if (!py) return { available: false, reason: "python not found" };
  const args = py === "py" ? ["-3", "-c", "import xdist; print(xdist.__version__)"] : ["-c", "import xdist; print(xdist.__version__)"];
  const r = await run(py, args, { cwd, timeoutMs: 10000 });
  return { available: r.ok, version: r.ok ? r.stdout.trim() : null, python: py };
}
try {
  const input = await readInput();
  const { action, items, repoPath, pythonExe } = input;
  if (!action || !Array.isArray(items) || !items.length) throw new Error("action and items are required");
  if (action === "status") {
    const status = {};
    for (const item of items) {
      if (item === "pytest-xdist") status[item] = await xdistStatus(repoPath, pythonExe);
      else status[item] = await commandVersion(EXES[item], ["--version"], repoPath);
    }
    out({ ok: true, status });
    process.exit(0);
  }
  if (action !== "install") throw new Error(`unsupported action: ${action}`);
  const results = {};
  for (const item of items) {
    if (item === "pytest-xdist") {
      if (!repoPath && !pythonExe) throw new Error("pytest-xdist installation requires repoPath or pythonExe so the target Python environment is explicit");
      const cwd = repoPath || process.cwd();
      const py = await detectPython(cwd, pythonExe);
      if (!py) { results[item] = { ok: false, error: "python not found" }; continue; }
      const args = py === "py" ? ["-3", "-m", "pip", "install", "pytest-xdist"] : ["-m", "pip", "install", "pytest-xdist"];
      const r = await run(py, args, { cwd, timeoutMs: 295000 });
      results[item] = { ok: r.ok, exitCode: r.code, output: (r.stdout || r.stderr).slice(-20000), python: py };
    } else {
      if (process.platform !== "win32") { results[item] = { ok: false, error: "automatic installer currently supports Windows winget only" }; continue; }
      const winget = await commandVersion("winget", ["--version"]);
      if (!winget.available) { results[item] = { ok: false, error: "winget not available" }; continue; }
      const r = await run("winget", ["install", "--id", WINGET_IDS[item], "--exact", "--silent", "--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity"], { timeoutMs: 295000 });
      results[item] = { ok: r.ok, exitCode: r.code, output: (r.stdout || r.stderr).slice(-20000) };
    }
  }
  out({ ok: Object.values(results).every(x => x.ok), results, note: "A newly installed executable may require a new process before PATH changes become visible." });
} catch (e) { fail(String(e?.message || e)); }
