import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { AiWorkLeaseCoordinator, findLeaseConflicts } from "./ai-work-leases.js";

const execFileAsync = promisify(execFile);

async function run(cwd, args) {
  const { stdout, stderr } = await execFileAsync("git", args, { cwd, maxBuffer: 4 * 1024 * 1024 });
  return { stdout: stdout.trim(), stderr: stderr.trim() };
}

async function main() {
  assert.equal(findLeaseConflicts([], { write_paths: [], coordination_keys: [], exclusive_resources: [] }).length, 0);
  assert.equal(findLeaseConflicts([
    { status: "ACTIVE", lease_id: "one", holder_identity: "A", work_id: "W", write_paths: ["src/module"], coordination_keys: ["issue:1"], exclusive_resources: ["cache:test"] },
  ], { write_paths: ["src/module/file.js"], coordination_keys: [], exclusive_resources: [] }).length, 1);
  assert.equal(findLeaseConflicts([
    { status: "RELEASED", lease_id: "old", write_paths: [], coordination_keys: [], exclusive_resources: ["cache:test"] },
  ], { write_paths: [], coordination_keys: [], exclusive_resources: ["cache:test"] }).length, 0);

  const root = await mkdtemp(join(tmpdir(), "devspace-ai-work-lease-test-"));
  const remote = join(root, "remote.git");
  const repo = join(root, "repo");
  await mkdir(repo, { recursive: true });
  try {
    await run(root, ["init", "--bare", remote]);
    await run(repo, ["init"]);
    await run(repo, ["config", "user.name", "Lease Test"]);
    await run(repo, ["config", "user.email", "lease-test@example.invalid"]);
    const registryPath = join(repo, ".agents", "coordination", "AI_WORK_REGISTRY.json");
    await mkdir(dirname(registryPath), { recursive: true });
    await writeFile(registryPath, `${JSON.stringify({
      schema_version: "ai-work-registry-v2",
      repository: "example/test",
      coordination_branch: "coordination/ai-write-lock",
      active_leases: [],
      released_leases: [],
    }, null, 2)}\n`, "utf8");
    await run(repo, ["add", ".agents/coordination/AI_WORK_REGISTRY.json"]);
    await run(repo, ["commit", "-m", "initial registry"]);
    await run(repo, ["branch", "-M", "main"]);
    await run(repo, ["remote", "add", "origin", remote]);
    await run(repo, ["push", "-u", "origin", "main"]);
    await run(repo, ["checkout", "-b", "coordination/ai-write-lock"]);
    await run(repo, ["push", "-u", "origin", "coordination/ai-write-lock"]);
    await run(repo, ["checkout", "main"]);
    const initialHead = (await run(repo, ["rev-parse", "HEAD"])).stdout;
    const initialStatus = (await run(repo, ["status", "--porcelain"])).stdout;
    assert.equal(initialStatus, "");

    const workspaces = {
      getWorkspace(workspaceId) {
        assert.equal(workspaceId, "ws_test");
        return { id: workspaceId, root: repo };
      },
    };
    const coordinator = new AiWorkLeaseCoordinator(workspaces);
    const status0 = await coordinator.status({ workspaceId: "ws_test" });
    assert.equal(status0.activeLeaseCount, 0);

    const acquired = await coordinator.acquire({
      workspaceId: "ws_test",
      leaseId: "lease-a",
      holderType: "GPT",
      holderIdentity: "controller-a",
      workId: "WORK-A",
      taskRef: "issue:313",
      lane: "MAINLINE-1",
      baseMain: initialHead,
      workingBranch: "detached:test",
      writePaths: [],
      coordinationKeys: [],
      exclusiveResources: ["cache:test-resource"],
    });
    assert.equal(acquired.ok, true);
    assert.equal(acquired.lease.status, "ACTIVE");
    assert.deepEqual(acquired.lease.exclusive_resources, ["cache:test-resource"]);

    await assert.rejects(() => coordinator.acquire({
      workspaceId: "ws_test",
      leaseId: "lease-b",
      holderType: "GPT",
      holderIdentity: "controller-b",
      workId: "WORK-B",
      taskRef: "issue:999",
      lane: "SIDE_LINE",
      baseMain: initialHead,
      workingBranch: "detached:test-b",
      writePaths: [],
      coordinationKeys: [],
      exclusiveResources: ["cache:test-resource"],
    }), /AI_WORK_LEASE_CONFLICT/);

    const heartbeat = await coordinator.heartbeat({ workspaceId: "ws_test", leaseId: "lease-a", holderIdentity: "controller-a" });
    assert.equal(heartbeat.lease.status, "ACTIVE");

    const released = await coordinator.release({ workspaceId: "ws_test", leaseId: "lease-a", holderIdentity: "controller-a", result: "PASS" });
    assert.equal(released.lease.status, "RELEASED");
    assert.equal(released.lease.result, "PASS");

    const duplicateRelease = await coordinator.release({ workspaceId: "ws_test", leaseId: "lease-a", holderIdentity: "controller-a", result: "PASS" });
    assert.equal(duplicateRelease.duplicate, true);

    const status1 = await coordinator.status({ workspaceId: "ws_test" });
    assert.equal(status1.activeLeaseCount, 0);
    assert.equal(status1.releasedLeaseCount, 1);

    const currentBranch = (await run(repo, ["branch", "--show-current"])).stdout;
    const finalHead = (await run(repo, ["rev-parse", "HEAD"])).stdout;
    const finalStatus = (await run(repo, ["status", "--porcelain"])).stdout;
    assert.equal(currentBranch, "main");
    assert.equal(finalHead, initialHead, "lease operations must not move the checked-out branch HEAD");
    assert.equal(finalStatus, "", "lease operations must not dirty the working tree");

    const remoteRegistry = JSON.parse((await run(repo, ["show", "origin/coordination/ai-write-lock:.agents/coordination/AI_WORK_REGISTRY.json"])).stdout);
    assert.equal(remoteRegistry.active_leases.length, 0);
    assert.equal(remoteRegistry.released_leases.length, 1);
    assert.equal(remoteRegistry.released_leases[0].lease_id, "lease-a");
    assert.equal((await readFile(registryPath, "utf8")).includes("lease-a"), false, "checked-out main registry must remain untouched");
  }
  finally {
    await rm(root, { recursive: true, force: true });
  }
  console.log("ai-work-leases tests: PASS");
}

await main();
