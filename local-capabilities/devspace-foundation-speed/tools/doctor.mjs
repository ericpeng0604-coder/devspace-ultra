import { readInput, out, fail, run, commandVersion, gitFingerprint, recordTiming } from "../lib/common.mjs";

async function httpCheck(url, timeoutMs = 1500) {
  const started = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctrl.signal });
    return { ok: r.status >= 200 && r.status < 500, status: r.status, durationMs: Date.now() - started };
  } catch (e) { return { ok: false, error: e?.name === "AbortError" ? "timeout" : String(e?.message || e), durationMs: Date.now() - started }; }
  finally { clearTimeout(timer); }
}

const started = Date.now();
try {
  const input = await readInput();
  const { repoPath, deep = false } = input;
  const checks = await Promise.all([
    commandVersion("git", ["--version"], repoPath),
    commandVersion("gh", ["--version"], repoPath),
    commandVersion("node", ["--version"], repoPath),
    commandVersion("npm", ["--version"], repoPath),
    commandVersion("python", ["--version"], repoPath),
    commandVersion("py", ["-3", "--version"], repoPath),
    commandVersion("winget", ["--version"], repoPath),
    commandVersion("sccache", ["--version"], repoPath),
    commandVersion("mise", ["--version"], repoPath),
    commandVersion("hyperfine", ["--version"], repoPath),
    commandVersion("go", ["version"], repoPath),
    httpCheck("http://127.0.0.1:7676/")
  ]);
  const names = ["git","gh","node","npm","python","py","winget","sccache","mise","hyperfine","go","devspaceLocal"];
  const result = Object.fromEntries(names.map((n,i) => [n, checks[i]]));
  if (result.gh.available) {
    const auth = await run("gh", ["auth", "status"], { cwd: repoPath, timeoutMs: 7000 });
    result.gh.authenticated = auth.ok;
  }
  let git = null;
  if (repoPath) {
    try { git = await gitFingerprint(repoPath); } catch (e) { git = { ok: false, error: String(e?.message || e) }; }
  }
  const deepResults = {};
  if (deep && result.mise.available) {
    const r = await run("mise", ["doctor"], { cwd: repoPath, timeoutMs: 20000 });
    deepResults.miseDoctor = { ok: r.ok, output: (r.stdout || r.stderr).slice(-12000) };
  }
  if (deep && result.sccache.available) {
    const r = await run("sccache", ["--show-stats"], { cwd: repoPath, timeoutMs: 10000 });
    deepResults.sccacheStats = { ok: r.ok, output: (r.stdout || r.stderr).slice(-12000) };
  }
  const elapsed = Date.now() - started;
  await recordTiming("doctor", deep ? "deep" : "fast", elapsed, "ok", { repo: repoPath || null });
  const required = ["git","node"];
  const healthy = required.every(n => result[n]?.available) && result.devspaceLocal.ok;
  out({ ok: true, healthy, durationMs: elapsed, checks: result, git, deep: deepResults });
} catch (e) { fail(String(e?.message || e)); }
