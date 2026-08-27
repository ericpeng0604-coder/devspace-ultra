import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve, relative, sep } from "node:path";

const REPO = "ericpeng0604-coder/sts2-ai-training";
const BRANCH = "gpt/sts1-baseline-v0-worker-lifecycle-diagnostic";
const FILE = "diagnostics/sts1/jialeiv_drift_diagnostic.py";

async function readInput() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  return JSON.parse(raw || "{}");
}

function run(command, args, cwd, stdinText = null) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: [stdinText === null ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { if (stdout.length < 500000) stdout += chunk; });
    child.stderr.on("data", (chunk) => { if (stderr.length < 100000) stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => {
      if (code !== 0) return reject(new Error(`gh exited ${code}: ${stderr.trim() || stdout.trim()}`));
      resolvePromise({ stdout: stdout.trim(), stderr: stderr.trim() });
    });
    if (stdinText !== null) {
      child.stdin.end(stdinText, "utf8");
    }
  });
}

function assertInsideRepo(repoPath, filePath) {
  const rel = relative(repoPath, filePath);
  if (!rel || rel.startsWith(".." + sep) || rel === ".." || resolve(repoPath, rel) !== filePath) {
    throw new Error("diagnostic file must resolve inside repoPath");
  }
}

const input = await readInput();
if (typeof input.repoPath !== "string" || !input.repoPath.trim()) throw new Error("repoPath is required");
if (typeof input.expectedHead !== "string" || !/^[0-9a-fA-F]{40}$/.test(input.expectedHead)) throw new Error("expectedHead must be a 40-char SHA");
if (typeof input.message !== "string" || !input.message.trim() || input.message.length > 200) throw new Error("message must be 1..200 chars");

const repoPath = resolve(input.repoPath);
const localFile = resolve(repoPath, FILE);
assertInsideRepo(repoPath, localFile);

const refRes = await run("gh", ["api", `repos/${REPO}/git/matching-refs/heads/${BRANCH}`], repoPath);
const refs = JSON.parse(refRes.stdout);
const exactRef = Array.isArray(refs) ? refs.find((item) => item?.ref === `refs/heads/${BRANCH}`) : null;
const actualHead = exactRef?.object?.sha;
if (actualHead !== input.expectedHead) {
  throw new Error(`remote head mismatch: expected ${input.expectedHead}, got ${actualHead}`);
}

const fileRes = await run("gh", ["api", "--method", "GET", `repos/${REPO}/contents/${FILE}`, "-f", `ref=${BRANCH}`], repoPath);
const remoteFile = JSON.parse(fileRes.stdout);
if (typeof remoteFile?.sha !== "string") throw new Error("remote file SHA missing");

const content = await readFile(localFile);
const body = JSON.stringify({
  message: input.message,
  content: content.toString("base64"),
  sha: remoteFile.sha,
  branch: BRANCH,
});

const updateRes = await run(
  "gh",
  [
    "api",
    "--method", "PUT",
    `repos/${REPO}/contents/${FILE}`,
    "--input", "-",
  ],
  repoPath,
  body,
);
const updated = JSON.parse(updateRes.stdout);
const commitSha = updated?.commit?.sha;
const contentSha = updated?.content?.sha;
if (typeof commitSha !== "string" || typeof contentSha !== "string") {
  throw new Error("GitHub update response missing commit/content SHA");
}

const verifyRes = await run("gh", ["api", `repos/${REPO}/git/matching-refs/heads/${BRANCH}`], repoPath);
const verifyRefs = JSON.parse(verifyRes.stdout);
const verifiedRef = Array.isArray(verifyRefs) ? verifyRefs.find((item) => item?.ref === `refs/heads/${BRANCH}`) : null;
const verifiedHead = verifiedRef?.object?.sha;
if (verifiedHead !== commitSha) {
  throw new Error(`post-update branch head mismatch: commit ${commitSha}, ref ${verifiedHead}`);
}

process.stdout.write(JSON.stringify({
  ok: true,
  repository: REPO,
  branch: BRANCH,
  path: FILE,
  previousHead: input.expectedHead,
  commitSha,
  contentSha,
}) + "\n");
