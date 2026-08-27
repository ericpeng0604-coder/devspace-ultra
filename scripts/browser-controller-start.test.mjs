import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatSwarmCoordinator } from "../dist/chat-swarm.js";

const stateDir = await mkdtemp(join(tmpdir(), "devspace-browser-controller-start-"));
try {
  const coordinator = new ChatSwarmCoordinator({ stateDir, workerSlotOffset: 3, maxWorkerSlots: 2 });
  const created = await coordinator.create({ name: "browser-controller-start", workerSlots: 2, peer: { identitySource: "browser-controller-test" } });
  const browserWorker04 = await coordinator.joinBrowserDirect({ inviteCode: created.inviteCode, label: "worker-04", pageKey: "browser-controller-start-worker-04" });
  const worker04 = { workerId: browserWorker04.workerId, workerToken: browserWorker04.workerToken };
  const worker05 = await coordinator.join({ inviteCode: created.inviteCode, label: "worker-05", peer: { identitySource: "browser-extension" } });
  assert.equal(worker04.workerId, "worker-04");
  assert.equal(worker05.workerId, "worker-05");

  const started = await coordinator.browserControllerStart({
    swarmId: created.swarmId,
    goalId: "GOAL-BROWSER-CONTROLLER-START",
    prompt: "Browser-native controller start focused proof.",
    taskKey: "goal-browser-controller-start",
    workPoolRef: "swarm-browser-controller-start",
  });
  assert.equal(started.tasks.length, 1);
  assert.equal(started.tasks[0].legId, "LEG-001");
  assert.equal(started.tasks[0].goalId, "GOAL-BROWSER-CONTROLLER-START");
  assert.equal(started.goals.length, 1);
  assert.equal(started.goals[0].current_leg, "LEG-001");

  await assert.rejects(
    coordinator.browserControllerStart({
      swarmId: created.swarmId,
      goalId: "GOAL-BROWSER-CONTROLLER-START",
      prompt: "duplicate first leg",
      taskKey: "goal-browser-controller-start-duplicate",
    }),
    /DUPLICATE_ACTIVE_LEG|Goal .* already exists/,
  );

  const browserClaim = await coordinator.claimBrowserTask(browserWorker04.browserWakeToken);
  assert.equal(browserClaim.state, "task");
  assert.equal(typeof browserClaim.workerToken, "string");
  assert.ok(browserClaim.workerToken.length >= 16);
  const workerTask = browserClaim;
  assert.equal(workerTask.task.legId, "LEG-001");
  await coordinator.acknowledgeTask({ workerToken: browserClaim.workerToken, taskId: workerTask.task.taskId });
  const partial = await coordinator.submit({
    workerToken: browserClaim.workerToken,
    taskId: workerTask.task.taskId,
    generation: workerTask.task.generation,
    status: "partial",
    result: "checkpointed",
    checkpoint: {
      goalId: "GOAL-BROWSER-CONTROLLER-START",
      legId: "LEG-001",
      generation: workerTask.task.generation,
      doneSoFar: "controller start",
      remaining: "continuation",
      evidence: "focused test",
      blocker: "NONE",
      nextSafeAction: "continue from checkpoint",
    },
    waitForNextMs: 0,
  });
  assert.equal(partial.relayTask.legId, "LEG-002");
  const continuation = await coordinator.next({ workerToken: worker05.workerToken, waitMs: 0 });
  assert.equal(continuation.task.legId, "LEG-002");
  await coordinator.close();
  console.log("browser-native controller start: PASS (MCP_REQUIRED=NO; exactly one LEG-001; LEG-002 continuity)");
} finally {
  await rm(stateDir, { recursive: true, force: true });
}
