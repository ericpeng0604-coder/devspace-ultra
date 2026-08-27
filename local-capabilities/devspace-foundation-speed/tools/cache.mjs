import path from "node:path";
import { HOME, readInput, out, fail, readJson, atomicJson, gitFingerprint, runtimeFingerprint, repoKey, sha256, run, recordTiming } from "../lib/common.mjs";

const started = Date.now();
try {
  const input = await readInput();
  const { action, repoPath, signature, result } = input;
  if (!action || !repoPath) throw new Error("action and repoPath are required");
  const fp = await gitFingerprint(repoPath);
  const rt = await runtimeFingerprint(fp.root);
  const file = path.join(HOME, "cache", `${repoKey(fp.root)}.json`);
  const db = await readJson(file, { version: 1, repoPath: fp.root, entries: {} });
  const makeKey = () => {
    if (!signature) throw new Error("signature is required for lookup/store");
    return sha256(JSON.stringify({ head: fp.head, dirtyHash: fp.dirtyHash, signature, runtime: rt }));
  };

  if (action === "lookup") {
    const key = makeKey();
    const entry = db.entries[key] || null;
    await recordTiming("cache", entry ? "hit" : "miss", Date.now() - started, "ok", { repo: fp.root });
    out({ ok: true, hit: !!entry, key, entry, fingerprint: { git: fp, runtime: rt } });
  } else if (action === "store") {
    if (!result || typeof result !== "object") throw new Error("result object is required for store");
    const key = makeKey();
    db.repoPath = fp.root;
    db.entries[key] = { key, signature, storedAt: new Date().toISOString(), git: fp, runtime: rt, result };
    const entries = Object.values(db.entries).sort((a,b) => String(b.storedAt).localeCompare(String(a.storedAt))).slice(0, 500);
    db.entries = Object.fromEntries(entries.map(e => [e.key, e]));
    await atomicJson(file, db);
    out({ ok: true, stored: true, key });
  } else if (action === "stats") {
    const sccache = await run("sccache", ["--show-stats"], { cwd: fp.root, timeoutMs: 10000 });
    out({ ok: true, entries: Object.keys(db.entries).length, sccache: sccache.ok ? sccache.stdout : null, fingerprint: { git: fp, runtime: rt } });
  } else if (action === "clear") {
    db.entries = {};
    await atomicJson(file, db);
    out({ ok: true, cleared: true });
  } else throw new Error(`unsupported action: ${action}`);
} catch (e) { fail(String(e?.message || e)); }
