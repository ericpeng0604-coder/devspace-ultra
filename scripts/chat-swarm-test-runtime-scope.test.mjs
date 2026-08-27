import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatSwarmCoordinator } from "../dist/chat-swarm.js";

const stateDir = await mkdtemp(join(tmpdir(), "devspace-test-worker-scope-"));
try {
  const coordinator = new ChatSwarmCoordinator({ stateDir, workerSlotOffset: 3, maxWorkerSlots: 2 });
  const swarm = await coordinator.create({ name: "test-runtime-scope", workerSlots: 2, peer: { identitySource: "test" } });
  const worker04 = await coordinator.join({ inviteCode: swarm.inviteCode, label: "test-worker-04", peer: { identitySource: "test" } });
  const worker05 = await coordinator.join({ inviteCode: swarm.inviteCode, label: "test-worker-05", peer: { identitySource: "test" } });
  assert.equal(worker04.workerId, "worker-04");
  assert.equal(worker05.workerId, "worker-05");
  await assert.rejects(
    coordinator.create({ name: "too-many", workerSlots: 3, peer: { identitySource: "test" } }),
    /at most 2 worker slots/,
  );
  await coordinator.close();
  console.log("test runtime worker scope: PASS (worker-04, worker-05; max 2)");
} finally {
  await rm(stateDir, { recursive: true, force: true });
}
