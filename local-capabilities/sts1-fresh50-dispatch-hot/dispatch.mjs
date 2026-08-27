import { spawn } from "node:child_process";
import { resolve } from "node:path";

const REPO = "ericpeng0604-coder/sts2-ai-training";
const BRANCH = "gpt/sts1-baseline-v0-worker-lifecycle-diagnostic";
const WORKFLOW = "sts1-jialeiv-baseline-v0.yml";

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
    child.stderr.on("data", (chunk) => { if (stderr.length < 100000) stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) return reject(new Error(`${command} exited ${code}: ${stderr.trim() || stdout.trim()}`));
      resolvePromise({ stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

const input = await readInput();
if (typeof input.repoPath !== "string" || !input.repoPath.trim()) throw new Error("repoPath is required");
if (typeof input.expectedHead !== "string" || !/^[0-9a-fA-F]{40}$/.test(input.expectedHead)) throw new Error("expectedHead must be a 40-char SHA");

const repoPath = resolve(input.repoPath);
const refRes = await run("gh", ["api", `repos/${REPO}/git/matching-refs/heads/${BRANCH}`], repoPath);
const refs = JSON.parse(refRes.stdout);
const exactRef = Array.isArray(refs) ? refs.find((item) => item?.ref === `refs/heads/${BRANCH}`) : null;
const actualHead = exactRef?.object?.sha;
if (actualHead !== input.expectedHead) {
  throw new Error(`remote head mismatch: expected ${input.expectedHead}, got ${actualHead}`);
}

await run("gh", ["workflow", "run", WORKFLOW, "--repo", REPO, "--ref", BRANCH], repoPath);

const verifyRes = await run("gh", ["api", `repos/${REPO}/git/matching-refs/heads/${BRANCH}`], repoPath);
const verifyRefs = JSON.parse(verifyRes.stdout);
const verifiedRef = Array.isArray(verifyRefs) ? verifyRefs.find((item) => item?.ref === `refs/heads/${BRANCH}`) : null;
const verifiedHead = verifiedRef?.object?.sha;
if (verifiedHead !== input.expectedHead) {
  throw new Error(`branch moved during dispatch: expected ${input.expectedHead}, got ${verifiedHead}`);
}

process.stdout.write(JSON.stringify({
  ok: true,
  repository: REPO,
  branch: BRANCH,
  workflow: WORKFLOW,
  headSha: input.expectedHead,
  dispatched: true,
}) + "\n");
