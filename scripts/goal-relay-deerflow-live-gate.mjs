import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatSwarmCoordinator } from "../dist/chat-swarm.js";
import { DeerFlowBridge, createGoalCheckpointMirror } from "../dist/deerflow-bridge.js";

function handoff(label) {
    return {
        doneSoFar: `DONE-${label}`,
        remaining: `REMAINING-${label}`,
        evidence: `EVIDENCE-${label}`,
        blocker: "NONE",
        nextSafeAction: `NEXT-${label}`,
    };
}

async function activeLegCount(coordinator, orchestratorToken, goalId) {
    const snapshot = await coordinator.collect({ orchestratorToken, waitFor: "none", waitMs: 0 });
    return snapshot.tasks.filter((task) => task.goalId === goalId && ["queued", "claimed"].includes(task.status)).length;
}

const temp = await mkdtemp(join(tmpdir(), "devspace-goal-relay-deerflow-live-"));
let coordinator;
try {
    const bridge = new DeerFlowBridge();
    const gateway = await bridge.status();
    assert.equal(gateway.ok, true, `DeerFlow Gateway unavailable: ${gateway.error || "unknown error"}`);
    assert.equal(gateway.reachable, true);
    assert.equal(gateway.authConfigured, true, "Internal auth token is not configured");
    assert.equal(gateway.llmRunsAllowed, false);

    coordinator = new ChatSwarmCoordinator({
        stateDir: temp,
        goalCheckpointMirror: createGoalCheckpointMirror(bridge),
    });
    const swarm = await coordinator.create({ name: "goal-relay-deerflow-live-gate", workerSlots: 3, peer: { identitySource: "live-gate" } });
    const worker1 = await coordinator.join({ inviteCode: swarm.inviteCode, label: "live-gate-w1", peer: { identitySource: "live-gate", identityFingerprint: "1" } });
    const worker2 = await coordinator.join({ inviteCode: swarm.inviteCode, label: "live-gate-w2", peer: { identitySource: "live-gate", identityFingerprint: "2" } });

    const dispatched = await coordinator.dispatch({
        orchestratorToken: swarm.orchestratorToken,
        tasks: [{ prompt: "Live gate Goal Relay to DeerFlow checkpoint mirror", goalId: "GOAL-DEERFLOW-LIVE-GATE", workPoolRef: "live-gate", taskKey: "goal-deerflow-live-gate" }],
    });
    assert.equal(dispatched.tasks[0].legId, "LEG-001");

    const leg1 = await coordinator.next({ workerToken: worker1.workerToken, waitMs: 0 });
    await coordinator.acknowledgeTask({ workerToken: worker1.workerToken, taskId: leg1.task.taskId });
    const partial1 = await coordinator.submit({
        workerToken: worker1.workerToken,
        taskId: leg1.task.taskId,
        generation: leg1.task.generation,
        status: "partial",
        checkpoint: handoff("LIVE-1"),
        result: "live checkpoint one",
        waitForNextMs: 0,
    });
    assert.equal(partial1.goal.last_checkpoint.doneSoFar, "DONE-LIVE-1");
    assert.equal(partial1.relayTask.legId, "LEG-002");
    assert.equal(await activeLegCount(coordinator, swarm.orchestratorToken, "GOAL-DEERFLOW-LIVE-GATE"), 1);

    await assert.rejects(
        () => coordinator.submit({
            workerToken: worker1.workerToken,
            taskId: leg1.task.taskId,
            generation: leg1.task.generation,
            status: "completed",
            result: "stale submit must fail",
            waitForNextMs: 0,
        }),
        /STALE_SUBMIT = REJECT/,
    );

    await coordinator.flushGoalCheckpointMirrors();
    const firstMirror = (await coordinator.goalStatus({ orchestratorToken: swarm.orchestratorToken, goalId: "GOAL-DEERFLOW-LIVE-GATE" })).goals[0];
    assert.ok(firstMirror.deerflow_thread_id, "DeerFlow mirror did not persist a thread id");
    assert.equal(firstMirror.deerflow_mirror.status, "PASS");
    assert.equal(firstMirror.deerflow_mirror.run_count, 0);
    assert.equal(firstMirror.deerflow_mirror.llm_safety, "PASS");
    const firstThreadId = firstMirror.deerflow_thread_id;

    const leg2 = await coordinator.next({ workerToken: worker2.workerToken, waitMs: 0 });
    assert.equal(leg2.task.legId, "LEG-002");
    await coordinator.acknowledgeTask({ workerToken: worker2.workerToken, taskId: leg2.task.taskId });
    const partial2 = await coordinator.submit({
        workerToken: worker2.workerToken,
        taskId: leg2.task.taskId,
        generation: leg2.task.generation,
        status: "partial",
        checkpoint: handoff("LIVE-2"),
        result: "live checkpoint two",
        waitForNextMs: 0,
    });
    assert.equal(partial2.relayTask.legId, "LEG-003");
    assert.equal(await activeLegCount(coordinator, swarm.orchestratorToken, "GOAL-DEERFLOW-LIVE-GATE"), 1);

    await coordinator.flushGoalCheckpointMirrors();
    const secondMirror = (await coordinator.goalStatus({ orchestratorToken: swarm.orchestratorToken, goalId: "GOAL-DEERFLOW-LIVE-GATE" })).goals[0];
    assert.equal(secondMirror.deerflow_thread_id, firstThreadId, "Goal Relay created more than one DeerFlow thread for the same Goal");
    assert.equal(secondMirror.deerflow_mirror.status, "PASS");

    const deerflowResult = await bridge.result({ threadId: firstThreadId });
    assert.equal(deerflowResult.runCount, 0, `Unexpected DeerFlow agent runs detected: ${deerflowResult.runCount}`);
    assert.equal(deerflowResult.llmSafety, "PASS");
    assert.equal(deerflowResult.llmRunsAllowed, false);

    console.log(JSON.stringify({
        result: "PASS",
        gateway: gateway.baseUrl,
        goalLocalCheckpoint: "PASS",
        partialImmediateRequeue: "PASS",
        deerflowMirror: "PASS",
        deerflowThreadReuse: "PASS",
        checkpointUpload: "PASS",
        deerflowRunCount: deerflowResult.runCount,
        deerflowLlmSafety: deerflowResult.llmSafety,
        llmRunsAllowed: deerflowResult.llmRunsAllowed,
        duplicateActiveLeg: 0,
        staleSubmitAccepted: 0,
        totalGptMax: 4,
        threadId: firstThreadId,
    }));
}
finally {
    if (coordinator) await coordinator.close();
    await rm(temp, { recursive: true, force: true });
}
