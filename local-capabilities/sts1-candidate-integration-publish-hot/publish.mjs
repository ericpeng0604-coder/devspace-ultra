import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

const REPO = "ericpeng0604-coder/sts2-ai-training";
const BASE_BRANCH = "main";
const BRANCH = "gpt/sts1-candidate-integration-v1";
const FILES = [
  "src/roguelike_ai/sts1_candidate_integration.py",
  "tests/test_sts1_candidate_integration.py",
  "docs/sts1/STS1_CANDIDATE_INTEGRATION_V1.md",
];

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
      if (code !== 0) {
        reject(new Error(`gh exited ${code}: ${stderr.trim() || stdout.trim()}`));
        return;
      }
      resolvePromise({ stdout: stdout.trim(), stderr: stderr.trim() });
    });
    if (stdinText !== null) child.stdin.end(stdinText, "utf8");
  });
}

function assertInsideRepo(repoPath, filePath) {
  const rel = relative(repoPath, filePath);
  if (!rel || rel === ".." || rel.startsWith(".." + sep) || resolve(repoPath, rel) !== filePath) {
    throw new Error("publish file must resolve inside repoPath");
  }
}

const input = await readInput();
if (typeof input.repoPath !== "string" || !input.repoPath.trim()) throw new Error("repoPath is required");
if (typeof input.expectedBase !== "string" || !/^[0-9a-fA-F]{40}$/.test(input.expectedBase)) {
  throw new Error("expectedBase must be a 40-char SHA");
}
if (typeof input.message !== "string" || !input.message.trim() || input.message.length > 200) {
  throw new Error("message must be 1..200 chars");
}

const repoPath = resolve(input.repoPath);
const localFiles = FILES.map((path) => ({ path, fullPath: resolve(repoPath, path) }));
for (const item of localFiles) assertInsideRepo(repoPath, item.fullPath);

const mainRef = JSON.parse((await run(
  "gh",
  ["api", "--method", "GET", `repos/${REPO}/git/ref/heads/${BASE_BRANCH}`],
  repoPath,
)).stdout);
const actualBase = mainRef?.object?.sha;
if (actualBase !== input.expectedBase) {
  throw new Error(`main head mismatch: expected ${input.expectedBase}, got ${actualBase}`);
}

const branchRefs = JSON.parse((await run(
  "gh",
  ["api", "--method", "GET", `repos/${REPO}/git/matching-refs/heads/${BRANCH}`],
  repoPath,
)).stdout);
const exactBranch = Array.isArray(branchRefs)
  ? branchRefs.find((item) => item?.ref === `refs/heads/${BRANCH}`)
  : null;
if (exactBranch) throw new Error(`target branch already exists at ${exactBranch.object?.sha}`);

const baseCommit = JSON.parse((await run(
  "gh",
  ["api", "--method", "GET", `repos/${REPO}/git/commits/${input.expectedBase}`],
  repoPath,
)).stdout);
const baseTree = baseCommit?.tree?.sha;
if (typeof baseTree !== "string") throw new Error("base tree SHA missing");

const entries = [];
for (const item of localFiles) {
  const bytes = await readFile(item.fullPath);
  const blob = JSON.parse((await run(
    "gh",
    ["api", "--method", "POST", `repos/${REPO}/git/blobs`, "--input", "-"],
    repoPath,
    JSON.stringify({ content: bytes.toString("base64"), encoding: "base64" }),
  )).stdout);
  if (typeof blob?.sha !== "string") throw new Error(`blob SHA missing for ${item.path}`);
  entries.push({ path: item.path, mode: "100644", type: "blob", sha: blob.sha });
}

const tree = JSON.parse((await run(
  "gh",
  ["api", "--method", "POST", `repos/${REPO}/git/trees`, "--input", "-"],
  repoPath,
  JSON.stringify({ base_tree: baseTree, tree: entries }),
)).stdout);
if (typeof tree?.sha !== "string") throw new Error("new tree SHA missing");

const commit = JSON.parse((await run(
  "gh",
  ["api", "--method", "POST", `repos/${REPO}/git/commits`, "--input", "-"],
  repoPath,
  JSON.stringify({ message: input.message, tree: tree.sha, parents: [input.expectedBase] }),
)).stdout);
if (typeof commit?.sha !== "string") throw new Error("new commit SHA missing");

await run(
  "gh",
  ["api", "--method", "POST", `repos/${REPO}/git/refs`, "--input", "-"],
  repoPath,
  JSON.stringify({ ref: `refs/heads/${BRANCH}`, sha: commit.sha }),
);

const verifyRefs = JSON.parse((await run(
  "gh",
  ["api", "--method", "GET", `repos/${REPO}/git/matching-refs/heads/${BRANCH}`],
  repoPath,
)).stdout);
const verified = Array.isArray(verifyRefs)
  ? verifyRefs.find((item) => item?.ref === `refs/heads/${BRANCH}`)
  : null;
if (verified?.object?.sha !== commit.sha) {
  throw new Error(`post-create branch verification failed: expected ${commit.sha}, got ${verified?.object?.sha}`);
}

process.stdout.write(JSON.stringify({
  ok: true,
  repository: REPO,
  baseBranch: BASE_BRANCH,
  baseSha: input.expectedBase,
  branch: BRANCH,
  commitSha: commit.sha,
  files: FILES,
}) + "\n");
