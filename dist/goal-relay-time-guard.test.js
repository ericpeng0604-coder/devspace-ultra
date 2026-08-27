import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ChatSwarmCoordinator } from "./chat-swarm.js";

const previousGuardMs = process.env.DEVSPACE_GOAL_RELAY_TIME_GUARD_MS;
process.env.DEVSPACE_GOAL_RELAY_TIME_GUARD_MS = "1000";
const temp = await mkdtemp(join(tmpdir(), "devspace-goal-time-guard-"));

function checkpoint(label) {
    return {
        doneSoFar: `DONE-${label}`,
        remaining: `REMAINING-${label}`,
        evidence: `EVIDENCE-${label}`,
        blocker: "NONE",
        nextSafeAction: `NEXT-${label}`,
    };
}

try {
    const c = new ChatSwarmCoordinator({ stateDir: temp });
    const created = await c.create({ name: "goal-time-guard", workerSlots: 2, peer: { identitySource: "test" } });
    const workerA = await c.join({ inviteCode: created.inviteCode, label: "time-guard-a", peer: { identitySource: "test-a" } });
    const workerB = await c.join({ inviteCode: created.inviteCode, label: "time-guard-b", peer: { identitySource: "test-b" } });

    await c.dispatch({
        orchestratorToken: created.orchestratorToken,
        tasks: [{
            prompt: "Long Goal that should hand off automatically.",
            goalId: "GOAL-TIME-GUARD-001",
            taskKey: "goal-time-guard-001",
        }],
    });

    const leg1 = await c.next({ workerToken: workerA.workerToken, waitMs: 0 });
    assert.equal(leg1.state, "task");
    assert.equal(leg1.task.legId, "LEG-001");
    await c.acknowledgeTask({ workerToken: workerA.workerToken, taskId: leg1.task.taskId });

    const beforeGuard = await c.reserveWorkerWake(workerA.workerToken);
    assert.equal(beforeGuard.state, "busy");

    await delay(1100);
    const guard = await c.reserveWorkerWake(workerA.workerToken);
    assert.equal(guard.state, "time_guard");
    assert.equal(guard.goalId, "GOAL-TIME-GUARD-001");
    assert.equal(guard.legId, "LEG-001");
    assert.equal(guard.generation, leg1.task.generation);
    assert.ok(guard.elapsedMs >= 1000);
    assert.equal(guard.thresholdMs, 1000);

    const duplicateGuard = await c.reserveWorkerWake(workerA.workerToken);
    assert.equal(duplicateGuard.state, "busy", "Time Guard should not spam the same worker inside the retry window.");

    const partial = await c.submit({
        workerToken: workerA.workerToken,
        taskId: leg1.task.taskId,
        generation: leg1.task.generation,
        status: "partial",
        result: "Time Guard handoff",
        checkpoint: checkpoint("TIME-GUARD"),
        waitForNextMs: 0,
    });
    assert.equal(partial.relayTask.legId, "LEG-002");
    assert.equal(partial.goal.status, "READY");
    assert.equal(partial.goal.last_checkpoint.doneSoFar, "DONE-TIME-GUARD");

    const previousWorker = await c.reserveWorkerWake(workerA.workerToken);
    assert.equal(previousWorker.state, "idle", "The previous GPT should not immediately reclaim its own continuation while another worker is available.");

    const nextWorkerWake = await c.reserveWorkerWake(workerB.workerToken);
    assert.equal(nextWorkerWake.state, "task_available", "The next eligible GPT must be automatically wakeable after PARTIAL.");
    assert.equal(nextWorkerWake.taskId, partial.relayTask.taskId);

    const leg2 = await c.next({ workerToken: workerB.workerToken, waitMs: 0 });
    assert.equal(leg2.state, "task");
    assert.equal(leg2.task.legId, "LEG-002");
    assert.match(leg2.task.prompt, /DONE-TIME-GUARD/);
    assert.match(leg2.task.prompt, /NEXT-TIME-GUARD/);

    await c.acknowledgeTask({ workerToken: workerB.workerToken, taskId: leg2.task.taskId });
    const done = await c.submit({
        workerToken: workerB.workerToken,
        taskId: leg2.task.taskId,
        generation: leg2.task.generation,
        status: "completed",
        result: "Continuation completed",
        waitForNextMs: 0,
    });
    assert.equal(done.goal.status, "READY_FOR_REVIEW");

    const status = await c.goalStatus({ orchestratorToken: created.orchestratorToken, goalId: "GOAL-TIME-GUARD-001" });
    assert.ok(status.goals[0].transitions.some((item) => item.reason === "time_guard_requested:LEG-001"));

    console.log(JSON.stringify({
        ok: true,
        goalRelayTimeGuard: "PASS",
        thresholdMs: 1000,
        automaticPartialPath: "PASS",
        automaticNextGptWake: "PASS",
        nextLeg: "LEG-002",
        previousWorkerImmediateReclaim: 0,
        totalGptMax: 4,
    }));
    await c.close();
}
finally {
    if (previousGuardMs === undefined)
        delete process.env.DEVSPACE_GOAL_RELAY_TIME_GUARD_MS;
    else
        process.env.DEVSPACE_GOAL_RELAY_TIME_GUARD_MS = previousGuardMs;
    await rm(temp, { recursive: true, force: true });
}
