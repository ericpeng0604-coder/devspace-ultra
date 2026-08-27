import { spawn } from "node:child_process";
import { resolve } from "node:path";

async function readInput() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  return JSON.parse(raw || "{}");
}

function run(command, args, cwd) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd, shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { if (stdout.length < 200000) stdout += chunk; });
    child.stderr.on("data", (chunk) => { if (stderr.length < 50000) stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) return reject(new Error(`gh exited ${code}: ${stderr.trim() || stdout.trim()}`));
      resolvePromise({ stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

const input = await readInput();
if (typeof input.repoPath !== "string" || !input.repoPath.trim()) throw new Error("repoPath is required");
if (!Number.isInteger(input.issue) || input.issue < 1) throw new Error("issue must be a positive integer");
if (typeof input.body !== "string" || !input.body.trim() || input.body.length > 30000) throw new Error("body must be 1..30000 chars");
const repoPath = resolve(input.repoPath);
const result = await run("gh", ["issue", "comment", String(input.issue), "--body", input.body], repoPath);
process.stdout.write(JSON.stringify({ ok: true, issue: input.issue, output: result.stdout }) + "\n");
