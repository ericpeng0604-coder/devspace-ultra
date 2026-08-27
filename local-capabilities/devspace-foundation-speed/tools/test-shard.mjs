import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readInput, out, fail, run, detectPython, recordTiming } from "../lib/common.mjs";

function exists(root, rel) { return fs.existsSync(path.join(root, rel)); }
function autoWorkers() {
  const n = typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(12, n));
}
async function detect(root) {
  const py = await detectPython(root);
  let pytest = false, xdist = false;
  if (py) {
    const r = py === "py" ? await run(py, ["-3", "-c", "import pytest; print(pytest.__version__)"], { cwd: root, timeoutMs: 7000 }) : await run(py, ["-c", "import pytest; print(pytest.__version__)"], { cwd: root, timeoutMs: 7000 });
    pytest = r.ok;
    if (pytest) {
      const x = py === "py" ? await run(py, ["-3", "-c", "import xdist; print(xdist.__version__)"], { cwd: root, timeoutMs: 7000 }) : await run(py, ["-c", "import xdist; print(xdist.__version__)"], { cwd: root, timeoutMs: 7000 });
      xdist = x.ok;
    }
  }
  const ctest = exists(root, "CMakeLists.txt") && (await run("ctest", ["--version"], { cwd: root, timeoutMs: 5000 })).ok;
  const cargo = exists(root, "Cargo.toml") && (await run("cargo", ["--version"], { cwd: root, timeoutMs: 5000 })).ok;
  return { python: py, pytest, xdist, ctest, cargo, nodeProject: exists(root, "package.json") };
}

const started = Date.now();
try {
  const input = await readInput();
  const { action, repoPath, framework = "auto", workers = autoWorkers(), dist = "loadscope", extraArgs = [] } = input;
  if (!action || !repoPath) throw new Error("action and repoPath are required");
  const caps = await detect(repoPath);
  if (action === "detect") {
    out({ ok: true, repoPath, recommendedWorkers: workers, capabilities: caps });
    process.exit(0);
  }
  if (action !== "run") throw new Error(`unsupported action: ${action}`);
  let selected = framework;
  if (selected === "auto") selected = caps.pytest ? "pytest" : caps.ctest ? "ctest" : caps.cargo ? "cargo" : "";
  if (!selected) throw new Error("no supported sharding framework detected");
  let r;
  if (selected === "pytest") {
    if (!caps.pytest) throw new Error("pytest is not available in this repository Python environment");
    if (!caps.xdist) throw new Error("pytest-xdist is not installed in this repository Python environment; use setup-speed-tools with pytest-xdist and this repoPath");
    const args = ["-m", "pytest", "-n", String(workers), "--dist", dist, ...extraArgs];
    r = caps.python === "py" ? await run("py", ["-3", ...args], { cwd: repoPath, timeoutMs: 295000 }) : await run(caps.python, args, { cwd: repoPath, timeoutMs: 295000 });
  } else if (selected === "ctest") {
    if (!caps.ctest) throw new Error("CTest not available");
    r = await run("ctest", ["--parallel", String(workers), ...extraArgs], { cwd: repoPath, timeoutMs: 295000 });
  } else if (selected === "cargo") {
    if (!caps.cargo) throw new Error("Cargo not available");
    r = await run("cargo", ["test", ...extraArgs, "--", `--test-threads=${workers}`], { cwd: repoPath, timeoutMs: 295000 });
  } else throw new Error(`unsupported framework: ${selected}`);
  await recordTiming("tests", `${selected}-sharded`, r.durationMs, r.ok ? "ok" : "failed", { repo: repoPath, workers });
  out({ ok: r.ok, framework: selected, workers, durationMs: r.durationMs, exitCode: r.code, stdout: r.stdout.slice(-100000), stderr: r.stderr.slice(-50000) });
  if (!r.ok) process.exitCode = 1;
} catch (e) { fail(String(e?.message || e)); }
