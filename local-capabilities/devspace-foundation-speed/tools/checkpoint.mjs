import path from "node:path";
import { HOME, readInput, out, fail, readJson, atomicJson, gitFingerprint, repoKey, recordTiming } from "../lib/common.mjs";

const started = Date.now();
try {
  const input = await readInput();
  const { action, repoPath, taskId = "current", data = {} } = input;
  if (!action || !repoPath) throw new Error("action and repoPath are required");
  const fp = await gitFingerprint(repoPath);
  const file = path.join(HOME, "checkpoints", `${repoKey(fp.root)}.json`);
  const db = await readJson(file, { version: 1, repoPath: fp.root, tasks: {} });

  if (action === "save") {
    const entry = {
      taskId,
      updatedAt: new Date().toISOString(),
      git: fp,
      data
    };
    db.repoPath = fp.root;
    db.tasks[taskId] = entry;
    await atomicJson(file, db);
    await recordTiming("checkpoint", "save", Date.now() - started, "ok", { repo: fp.root });
    out({ ok: true, saved: entry });
  } else if (action === "load") {
    let entry = db.tasks[taskId];
    if (!entry && taskId === "current") {
      entry = Object.values(db.tasks).sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))[0];
    }
    out({ ok: true, found: !!entry, checkpoint: entry || null, currentGit: fp });
  } else if (action === "list") {
    const tasks = Object.values(db.tasks).sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).map(x => ({ taskId: x.taskId, updatedAt: x.updatedAt, head: x.git?.head, branch: x.git?.branch, blocker: x.data?.blocker, nextAction: x.data?.nextAction }));
    out({ ok: true, repoPath: fp.root, tasks });
  } else if (action === "delete") {
    const existed = !!db.tasks[taskId];
    delete db.tasks[taskId];
    await atomicJson(file, db);
    out({ ok: true, deleted: existed, taskId });
  } else throw new Error(`unsupported action: ${action}`);
} catch (e) { fail(String(e?.message || e)); }
