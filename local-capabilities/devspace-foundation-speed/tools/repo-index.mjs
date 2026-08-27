import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { HOME, readInput, out, fail, readJson, atomicJson, gitFingerprint, repoKey, run, recordTiming } from "../lib/common.mjs";

const SOURCE_EXT = new Set([".py",".js",".jsx",".ts",".tsx",".mjs",".cjs",".c",".cc",".cpp",".cxx",".h",".hh",".hpp",".go",".rs",".java",".kt",".kts",".cs",".rb",".php",".swift"]);
const TEXT_EXT = new Set([...SOURCE_EXT, ".md", ".rst", ".toml", ".yaml", ".yml", ".json", ".ini", ".cfg"]);
function roles(rel) {
  const s = rel.replaceAll("\\", "/").toLowerCase();
  const base = path.basename(s);
  const r = [];
  if (/\b(test|tests|spec|specs)\b/.test(s) || /(^|[._-])(test|spec)([._-]|$)/.test(base)) r.push("test");
  if (/(^|\/)(src|lib|app|packages|crates)(\/|$)/.test(s)) r.push("source");
  if (/(^|\/)(scripts|tools|bin)(\/|$)/.test(s)) r.push("script");
  if (/(^|\/)(docs?|documentation)(\/|$)/.test(s) || /readme|changelog|contributing/.test(base)) r.push("docs");
  if (/(evidence|artifact|result|report|benchmark)/.test(s)) r.push("evidence");
  if (/^(package\.json|pyproject\.toml|cargo\.toml|cmakelists\.txt|makefile|tox\.ini|pytest\.ini|tsconfig.*\.json|.*\.ya?ml)$/.test(base) || /config/.test(base)) r.push("config");
  return [...new Set(r.length ? r : ["other"])];
}
function extractSymbols(text, ext) {
  const found = [];
  const rules = {
    ".py": [/^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/gm, /^\s*class\s+([A-Za-z_]\w*)/gm],
    ".js": [/\b(?:function|class)\s+([A-Za-z_$][\w$]*)/g, /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g],
    ".jsx": [/\b(?:function|class)\s+([A-Za-z_$][\w$]*)/g, /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g],
    ".ts": [/\b(?:function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g, /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g],
    ".tsx": [/\b(?:function|class|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g, /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(/g],
    ".go": [/^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/gm, /^\s*type\s+([A-Za-z_]\w*)\s+/gm],
    ".rs": [/\b(?:fn|struct|enum|trait|type)\s+([A-Za-z_]\w*)/g],
    ".java": [/\b(?:class|interface|enum|record)\s+([A-Za-z_]\w*)/g],
    ".kt": [/\b(?:class|interface|object|fun)\s+([A-Za-z_]\w*)/g],
    ".cs": [/\b(?:class|interface|struct|enum|record)\s+([A-Za-z_]\w*)/g],
    ".c": [/\b(?:struct|enum|typedef)\s+([A-Za-z_]\w*)/g],
    ".cc": [/\b(?:class|struct|enum)\s+([A-Za-z_]\w*)/g],
    ".cpp": [/\b(?:class|struct|enum)\s+([A-Za-z_]\w*)/g],
    ".cxx": [/\b(?:class|struct|enum)\s+([A-Za-z_]\w*)/g],
    ".h": [/\b(?:class|struct|enum)\s+([A-Za-z_]\w*)/g],
    ".hpp": [/\b(?:class|struct|enum)\s+([A-Za-z_]\w*)/g]
  };
  for (const re of (rules[ext] || [])) {
    for (const m of text.matchAll(re)) {
      if (m[1] && !found.includes(m[1])) found.push(m[1]);
      if (found.length >= 80) return found;
    }
  }
  return found;
}
async function trackedFiles(root) {
  const r = await run("git", ["-C", root, "ls-files", "-z"], { timeoutMs: 30000, maxOutput: 8 * 1024 * 1024 });
  if (!r.ok) throw new Error("git ls-files failed");
  return r.stdout.split("\0").filter(Boolean);
}
async function indexOne(root, rel, old) {
  const full = path.join(root, rel);
  let st;
  try { st = await fsp.stat(full); } catch { return null; }
  if (!st.isFile()) return null;
  if (old && old.size === st.size && old.mtimeMs === st.mtimeMs) return old;
  const ext = path.extname(rel).toLowerCase();
  let symbols = [];
  if (TEXT_EXT.has(ext) && st.size <= 768 * 1024) {
    try { symbols = extractSymbols(await fsp.readFile(full, "utf8"), ext); } catch {}
  }
  const rr = roles(rel);
  let hotScore = 1;
  if (rr.includes("source")) hotScore += 8;
  if (rr.includes("test")) hotScore += 6;
  if (rr.includes("config")) hotScore += 7;
  if (rr.includes("script")) hotScore += 5;
  if (/readme/i.test(rel)) hotScore += 5;
  hotScore += Math.min(symbols.length, 20) * 0.25;
  hotScore -= Math.min(rel.split(/[\\/]/).length - 1, 8) * 0.2;
  return { path: rel, ext, size: st.size, mtimeMs: st.mtimeMs, roles: rr, symbols, hotScore: Math.round(hotScore * 100) / 100 };
}
async function build(root, oldIndex = null) {
  const fp = await gitFingerprint(root);
  const list = await trackedFiles(fp.root);
  const old = Object.fromEntries((oldIndex?.files || []).map(x => [x.path, x]));
  const changedSet = new Set(fp.changedFiles.map(x => x.replaceAll("\\", "/")));
  const files = [];
  let refreshed = 0, reused = 0;
  const concurrency = 24;
  let cursor = 0;
  async function worker() {
    while (true) {
      const i = cursor++;
      if (i >= list.length) return;
      const rel = list[i];
      const prior = old[rel];
      const entry = await indexOne(fp.root, rel, prior);
      if (!entry) continue;
      if (entry === prior) reused++; else refreshed++;
      if (changedSet.has(rel.replaceAll("\\", "/"))) entry.hotScore += 15;
      files.push(entry);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, list.length)) }, () => worker()));
  files.sort((a,b) => b.hotScore - a.hotScore || a.path.localeCompare(b.path));
  return { version: 1, repoPath: fp.root, builtAt: new Date().toISOString(), git: fp, fileCount: files.length, refreshed, reused, files };
}

const started = Date.now();
try {
  const input = await readInput();
  const { action, repoPath, query = "", limit = 25 } = input;
  if (!action || !repoPath) throw new Error("action and repoPath are required");
  const fp = await gitFingerprint(repoPath);
  const file = path.join(HOME, "repo-index", `${repoKey(fp.root)}.json`);
  const existing = await readJson(file, null);
  if (action === "build" || action === "update") {
    const idx = await build(fp.root, action === "update" ? existing : null);
    await atomicJson(file, idx);
    await recordTiming("repo-index", action, Date.now() - started, "ok", { repo: fp.root, files: idx.fileCount, refreshed: idx.refreshed });
    out({ ok: true, action, repoPath: fp.root, fileCount: idx.fileCount, refreshed: idx.refreshed, reused: idx.reused, builtAt: idx.builtAt, topHot: idx.files.slice(0, Math.min(limit, 25)).map(({path,roles,symbols,hotScore}) => ({path,roles,symbols:symbols.slice(0,12),hotScore})) });
  } else if (action === "status") {
    if (!existing) {
      out({ ok: true, exists: false, repoPath: fp.root, currentGit: fp });
    } else {
      out({ ok: true, exists: true, repoPath: fp.root, builtAt: existing.builtAt, fileCount: existing.fileCount, indexedGit: existing.git, currentGit: fp, stale: existing.git?.head !== fp.head || existing.git?.dirtyHash !== fp.dirtyHash });
    }
  } else if (action === "query") {
    if (!existing) throw new Error("index missing; run build first");
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const scored = existing.files.map(f => {
      const pathText = f.path.toLowerCase();
      const symText = (f.symbols || []).join(" ").toLowerCase();
      const roleText = (f.roles || []).join(" ").toLowerCase();
      let score = f.hotScore || 0;
      for (const t of terms) {
        if (pathText === t) score += 100;
        if (pathText.includes(t)) score += 25;
        if (symText.includes(t)) score += 35;
        if (roleText.includes(t)) score += 10;
      }
      if (terms.length && !terms.every(t => pathText.includes(t) || symText.includes(t) || roleText.includes(t))) score -= 30;
      return { f, score };
    }).filter(x => !terms.length || x.score > (x.f.hotScore || 0) - 1).sort((a,b) => b.score - a.score || a.f.path.localeCompare(b.f.path)).slice(0, limit);
    out({ ok: true, query, stale: existing.git?.head !== fp.head || existing.git?.dirtyHash !== fp.dirtyHash, results: scored.map(({f,score}) => ({ path: f.path, roles: f.roles, symbols: (f.symbols||[]).slice(0,20), score: Math.round(score*100)/100 })) });
  } else throw new Error(`unsupported action: ${action}`);
} catch (e) { fail(String(e?.message || e)); }
