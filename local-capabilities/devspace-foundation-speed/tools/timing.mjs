import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { HOME, readInput, out, fail, run, commandVersion, quantile, recordTiming } from "../lib/common.mjs";

async function events(limit = 5000) {
  try {
    const raw = await fsp.readFile(path.join(HOME, "timing", "events.jsonl"), "utf8");
    return raw.split(/\r?\n/).filter(Boolean).slice(-limit).map(x => JSON.parse(x));
  } catch (e) { if (e?.code === "ENOENT") return []; throw e; }
}
function quoteToken(s) {
  s = String(s);
  if (!/[\s"]/g.test(s)) return s;
  return `"${s.replaceAll('"', '\\"')}"`;
}
try {
  const input = await readInput();
  const { action, repoPath, limit = 100, executable, args = [], runs = 10 } = input;
  if (action === "history") {
    const ev = await events(limit);
    out({ ok: true, count: ev.length, events: ev.reverse() });
  } else if (action === "summary") {
    const ev = await events(Math.max(limit, 5000));
    const groups = new Map();
    for (const e of ev) {
      const key = `${e.category}:${e.label}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(Number(e.durationMs) || 0);
    }
    const summary = [...groups.entries()].map(([key, vals]) => {
      vals.sort((a,b) => a-b);
      const total = vals.reduce((a,b)=>a+b,0);
      return { key, count: vals.length, totalMs: total, avgMs: Math.round(total/vals.length), p50Ms: Math.round(quantile(vals, .5)), p95Ms: Math.round(quantile(vals, .95)) };
    }).sort((a,b) => b.totalMs - a.totalMs).slice(0, limit);
    out({ ok: true, eventCount: ev.length, bottlenecks: summary });
  } else if (action === "benchmark") {
    if (!executable) throw new Error("executable is required for benchmark");
    const hf = await commandVersion("hyperfine", ["--version"], repoPath);
    if (!hf.available) throw new Error("hyperfine is not installed; use setup-speed-tools first");
    const cmd = [executable, ...args].map(quoteToken).join(" ");
    const tmp = path.join(os.tmpdir(), `devspace-hyperfine-${process.pid}-${Date.now()}.json`);
    const r = await run("hyperfine", ["--warmup", "1", "--runs", String(runs), "--export-json", tmp, cmd], { cwd: repoPath, timeoutMs: 295000 });
    let data = null;
    try { data = JSON.parse(await fsp.readFile(tmp, "utf8")); } catch {}
    try { await fsp.unlink(tmp); } catch {}
    await recordTiming("benchmark", executable, r.durationMs, r.ok ? "ok" : "failed", { repo: repoPath || null, runs });
    out({ ok: r.ok, durationMs: r.durationMs, hyperfine: data, stdout: r.stdout, stderr: r.stderr });
    if (!r.ok) process.exitCode = 1;
  } else throw new Error(`unsupported action: ${action}`);
} catch (e) { fail(String(e?.message || e)); }
