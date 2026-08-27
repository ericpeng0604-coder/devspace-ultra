import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatSwarmCoordinator } from "./chat-swarm.js";

const temp = await mkdtemp(join(tmpdir(), "devspace-goal-relay-"));
const mirrorCalls = [];
const goalCheckpointMirror = async ({ goalId, workPoolRef, threadId, checkpoint }) => {
    if (goalId === "GOAL-MIRROR-FAIL")
        throw new Error("synthetic DeerFlow outage");
    const resolvedThreadId = threadId || `deerflow-${goalId}`;
    mirrorCalls.push({ goalId, workPoolRef, threadId: resolvedThreadId, checkpoint });
    if (goalId === "GOAL-MIRROR-VIOLATION") {
        return {
            threadId: resolvedThreadId,
            filename: `${checkpoint.legId}.json`,
            llmSafety: "VIOLATION_RUN_PRESENT",
            runCount: 1,
        };
    }
    return {
        threadId: resolvedThreadId,
        filename: `${checkpoint.legId}.json`,
        llmSafety: "PASS",
        runCount: 0,
    };
};

function handoff(label, blocker = "NONE") {
    return {
        doneSoFar: `DONE-${label}`,
        remaining: `REMAINING-${label}`,
        evidence: `EVIDENCE-${label}`,
        blocker,
        nextSafeAction: `NEXT-${label}`,
    };
}

async function activeLegCount(coordinator, orchestratorToken, goalId) {
    const snapshot = await coordinator.collect({
        orchestratorToken,
        waitFor: "none",
        waitMs: 0,
    });
    return snapshot.tasks.filter((task) => task.goalId === goalId && ["queued", "claimed"].includes(task.status)).length;
}

try {
    const c = new ChatSwarmCoordinator({ stateDir: temp, goalCheckpointMirror });
    const created = await c.create({ name: "goal-relay-focused", workerSlots: 3, peer: { identitySource: "test" } });
    const workers = [];
    for (let i = 0; i < 3; i++) {
        workers.push(await c.join({
            inviteCode: created.inviteCode,
            label: `relay-w${i + 1}`,
            peer: { identitySource: "test", identityFingerprint: String(i + 1) },
        }));
    }
    assert.equal((await c.status(created.orchestratorToken)).activeWorkers, 3);

    // TOTAL_GPT_MAX = Dispatcher 1 + Workers 3. A Goal Relay cannot start in a
    // swarm configured above three worker slots.
    const oversized = await c.create({ name: "goal-relay-too-large", workerSlots: 4, peer: { identitySource: "test" } });
    await assert.rejects(
        () => c.dispatch({
            orchestratorToken: oversized.orchestratorToken,
            tasks: [{ prompt: "must reject", goalId: "GOAL-TOO-LARGE", taskKey: "goal-too-large" }],
        }),
        /TOTAL_GPT_MAX = 4/,
    );

    // Three-leg smoke Goal.
    const smokeDispatch = await c.dispatch({
        orchestratorToken: created.orchestratorToken,
        tasks: [{
            prompt: "Complete A, then B, then C. This Goal intentionally needs three Legs.",
            goalId: "GOAL-RELAY-SMOKE-001",
            workPoolRef: "sts2-ai-training#355",
            taskKey: "goal-relay-smoke-001",
        }],
    });
    assert.equal(smokeDispatch.tasks[0].legId, "LEG-001");
    assert.equal(smokeDispatch.goals[0].status, "READY");
    assert.equal(await activeLegCount(c, created.orchestratorToken, "GOAL-RELAY-SMOKE-001"), 1);

    const leg1 = await c.next({ workerToken: workers[0].workerToken, waitMs: 0 });
    assert.equal(leg1.task.legId, "LEG-001");
    assert.equal(leg1.task.generation, 1);
    await c.acknowledgeTask({ workerToken: workers[0].workerToken, taskId: leg1.task.taskId });

    // Duplicate claim protection: another Worker cannot claim the same Goal while
    // Leg 1 is active, and the orchestrator cannot dispatch a second active Leg.
    assert.equal((await c.next({ workerToken: workers[1].workerToken, waitMs: 0 })).state, "idle");
    await assert.rejects(
        () => c.dispatch({
            orchestratorToken: created.orchestratorToken,
            tasks: [{ prompt: "duplicate", goalId: "GOAL-RELAY-SMOKE-001", taskKey: "goal-relay-smoke-duplicate" }],
        }),
        /DUPLICATE_ACTIVE_LEG = REJECT/,
    );
    assert.equal(await activeLegCount(c, created.orchestratorToken, "GOAL-RELAY-SMOKE-001"), 1);

    const partialA = await c.submit({
        workerToken: workers[0].workerToken,
        taskId: leg1.task.taskId,
        generation: leg1.task.generation,
        status: "partial",
        result: "A complete",
        checkpoint: handoff("A"),
        waitForNextMs: 0,
    });
    assert.equal(partialA.submitted.status, "partial");
    assert.equal(partialA.relayTask.legId, "LEG-002");
    assert.equal(partialA.goal.last_checkpoint.doneSoFar, "DONE-A");
    assert.equal(partialA.goal.status, "READY");
    assert.equal(await activeLegCount(c, created.orchestratorToken, "GOAL-RELAY-SMOKE-001"), 1);
    await c.flushGoalCheckpointMirrors();
    assert.equal(mirrorCalls.length, 1);
    assert.equal(mirrorCalls[0].checkpoint.doneSoFar, "DONE-A");
    const mirroredA = await c.goalStatus({ orchestratorToken: created.orchestratorToken, goalId: "GOAL-RELAY-SMOKE-001" });
    assert.equal(mirroredA.goals[0].deerflow_thread_id, "deerflow-GOAL-RELAY-SMOKE-001");
    assert.equal(mirroredA.goals[0].checkpoint_mirror.status, "PASS");
    assert.equal(mirroredA.goals[0].deerflow_mirror.status, "PASS");
    assert.equal(mirroredA.goals[0].deerflow_mirror.run_count, 0);
    assert.equal(mirroredA.goals[0].deerflow_mirror.llm_safety, "PASS");

    // Once PARTIAL created the next Leg, a late submit from the old Leg is stale.
    await assert.rejects(
        () => c.submit({
            workerToken: workers[0].workerToken,
            taskId: leg1.task.taskId,
            generation: leg1.task.generation,
            status: "completed",
            result: "late old worker",
            waitForNextMs: 0,
        }),
        /STALE_SUBMIT = REJECT/,
    );

    // Scheduled GPT is only a safety net. A healthy event-driven requeue must not
    // be duplicated.
    const safetyHealthy = await c.goalSafetyNet({ orchestratorToken: created.orchestratorToken });
    assert.equal(safetyHealthy.repaired.length, 0);
    assert.equal(safetyHealthy.duplicateNormalRelay, 0);
    assert.ok(safetyHealthy.normalRelaySkipped >= 1);
    assert.equal(await activeLegCount(c, created.orchestratorToken, "GOAL-RELAY-SMOKE-001"), 1);

    // With another idle Worker available, the previous Worker does not immediately
    // take its own continuation. Worker 2 must receive and read checkpoint A.
    assert.equal((await c.next({ workerToken: workers[0].workerToken, waitMs: 0 })).state, "idle");
    const leg2FirstClaim = await c.next({ workerToken: workers[1].workerToken, waitMs: 0 });
    assert.equal(leg2FirstClaim.task.legId, "LEG-002");
    assert.match(leg2FirstClaim.task.prompt, /Before doing anything, read and trust this persisted checkpoint/);
    assert.match(leg2FirstClaim.task.prompt, /DONE_SO_FAR:\nDONE-A/);
    assert.match(leg2FirstClaim.task.prompt, /NEXT_SAFE_ACTION:\nNEXT-A/);
    await c.acknowledgeTask({ workerToken: workers[1].workerToken, taskId: leg2FirstClaim.task.taskId });

    // Worker death/recycle after checkpoint A: same Leg is safely requeued from
    // checkpoint instead of restarting the Goal.
    const recycled = await c.recycleWorker({
        orchestratorToken: created.orchestratorToken,
        workerId: workers[1].workerId,
        force: true,
        reason: "focused test confirmed dead worker",
    });
    assert.equal(recycled.requeuedTask.taskId, leg2FirstClaim.task.taskId);
    const replacement2 = await c.join({
        inviteCode: created.inviteCode,
        label: "relay-w2-replacement",
        peer: { identitySource: "test", identityFingerprint: "2b" },
    });
    assert.equal(replacement2.workerId, workers[1].workerId);
    workers[1] = replacement2;

    const leg2 = await c.next({ workerToken: workers[1].workerToken, waitMs: 0 });
    assert.equal(leg2.task.taskId, leg2FirstClaim.task.taskId);
    assert.equal(leg2.task.generation, leg2FirstClaim.task.generation + 1);
    assert.match(leg2.task.prompt, /DONE-A/);

    // Generation/lease protection rejects an old generation even from the current
    // replacement worker identity.
    await assert.rejects(
        () => c.submit({
            workerToken: workers[1].workerToken,
            taskId: leg2.task.taskId,
            generation: leg2FirstClaim.task.generation,
            status: "completed",
            result: "stale generation",
            waitForNextMs: 0,
        }),
        /STALE_SUBMIT = REJECT/,
    );

    const partialB = await c.submit({
        workerToken: workers[1].workerToken,
        taskId: leg2.task.taskId,
        generation: leg2.task.generation,
        status: "partial",
        result: "B complete",
        checkpoint: handoff("B"),
        waitForNextMs: 0,
    });
    assert.equal(partialB.relayTask.legId, "LEG-003");
    assert.equal(await activeLegCount(c, created.orchestratorToken, "GOAL-RELAY-SMOKE-001"), 1);
    await c.flushGoalCheckpointMirrors();
    assert.equal(mirrorCalls.length, 2);
    assert.equal(mirrorCalls[1].threadId, "deerflow-GOAL-RELAY-SMOKE-001");
    assert.equal(mirrorCalls[1].checkpoint.doneSoFar, "DONE-B");

    const leg3 = await c.next({ workerToken: workers[2].workerToken, waitMs: 0 });
    assert.equal(leg3.task.legId, "LEG-003");
    assert.match(leg3.task.prompt, /DONE_SO_FAR:\nDONE-B/);
    assert.match(leg3.task.prompt, /NEXT_SAFE_ACTION:\nNEXT-B/);
    const done = await c.submit({
        workerToken: workers[2].workerToken,
        taskId: leg3.task.taskId,
        generation: leg3.task.generation,
        status: "completed",
        result: "C complete",
        waitForNextMs: 0,
    });
    assert.equal(done.relayTask, undefined);
    assert.equal(done.goal.status, "READY_FOR_REVIEW");
    assert.equal(done.goal.final_result, "DONE");
    assert.equal(await activeLegCount(c, created.orchestratorToken, "GOAL-RELAY-SMOKE-001"), 0);

    const reviewed = await c.goalReview({
        orchestratorToken: created.orchestratorToken,
        goalId: "GOAL-RELAY-SMOKE-001",
        decision: "done",
    });
    assert.equal(reviewed.goal.status, "DONE");

    // BLOCKED never requeues.
    await c.dispatch({
        orchestratorToken: created.orchestratorToken,
        tasks: [{ prompt: "Become blocked", goalId: "GOAL-RELAY-BLOCKED", taskKey: "goal-relay-blocked" }],
    });
    const blockedClaim = await c.next({ workerToken: workers[0].workerToken, waitMs: 0 });
    await c.acknowledgeTask({ workerToken: workers[0].workerToken, taskId: blockedClaim.task.taskId });
    const blocked = await c.submit({
        workerToken: workers[0].workerToken,
        taskId: blockedClaim.task.taskId,
        generation: blockedClaim.task.generation,
        status: "blocked",
        checkpoint: handoff("BLOCKED", "REAL-BLOCKER"),
        result: "blocked as designed",
        waitForNextMs: 0,
    });
    assert.equal(blocked.goal.status, "BLOCKED");
    assert.equal(blocked.relayTask, undefined);
    assert.equal(await activeLegCount(c, created.orchestratorToken, "GOAL-RELAY-BLOCKED"), 0);
    const blockedSafety = await c.goalSafetyNet({ orchestratorToken: created.orchestratorToken });
    assert.equal(blockedSafety.repaired.some((item) => item.goalId === "GOAL-RELAY-BLOCKED"), false);
    await c.flushGoalCheckpointMirrors();
    assert.equal(mirrorCalls.length, 3);
    assert.equal(mirrorCalls[2].checkpoint.result, "BLOCKED");
    const blockedMirrored = await c.goalStatus({ orchestratorToken: created.orchestratorToken, goalId: "GOAL-RELAY-BLOCKED" });
    assert.equal(blockedMirrored.goals[0].deerflow_mirror.status, "PASS");
    assert.equal(blockedMirrored.goals[0].deerflow_mirror.run_count, 0);

    // A DeerFlow mirror outage must never block the local durable checkpoint or
    // immediate Goal Relay requeue. The mirror is explicitly secondary evidence.
    await c.dispatch({
        orchestratorToken: created.orchestratorToken,
        tasks: [{ prompt: "Mirror failure must not stop relay", goalId: "GOAL-MIRROR-FAIL", taskKey: "goal-mirror-fail" }],
    });
    const mirrorFailClaim = await c.next({ workerToken: workers[0].workerToken, waitMs: 0 });
    await c.acknowledgeTask({ workerToken: workers[0].workerToken, taskId: mirrorFailClaim.task.taskId });
    const mirrorFailPartial = await c.submit({
        workerToken: workers[0].workerToken,
        taskId: mirrorFailClaim.task.taskId,
        generation: mirrorFailClaim.task.generation,
        status: "partial",
        checkpoint: handoff("MIRROR-FAIL"),
        result: "local relay must continue",
        waitForNextMs: 0,
    });
    assert.equal(mirrorFailPartial.relayTask.legId, "LEG-002");
    assert.equal(await activeLegCount(c, created.orchestratorToken, "GOAL-MIRROR-FAIL"), 1);
    await c.flushGoalCheckpointMirrors();
    const mirrorFailStatus = await c.goalStatus({ orchestratorToken: created.orchestratorToken, goalId: "GOAL-MIRROR-FAIL" });
    assert.equal(mirrorFailStatus.goals[0].checkpoint_mirror.status, "FAILED");
    assert.match(mirrorFailStatus.goals[0].checkpoint_mirror.error, /synthetic DeerFlow outage/);
    const mirrorFailLeg2 = await c.next({ workerToken: workers[1].workerToken, waitMs: 0 });
    assert.equal(mirrorFailLeg2.task.goalId, "GOAL-MIRROR-FAIL");
    await c.acknowledgeTask({ workerToken: workers[1].workerToken, taskId: mirrorFailLeg2.task.taskId });
    const mirrorFailDone = await c.submit({
        workerToken: workers[1].workerToken,
        taskId: mirrorFailLeg2.task.taskId,
        generation: mirrorFailLeg2.task.generation,
        status: "completed",
        result: "mirror outage did not block completion",
        waitForNextMs: 0,
    });
    assert.equal(mirrorFailDone.goal.status, "READY_FOR_REVIEW");
    assert.equal(mirrorFailDone.goal.final_result, "DONE");
    await c.goalReview({ orchestratorToken: created.orchestratorToken, goalId: "GOAL-MIRROR-FAIL", decision: "done" });

    // LLM safety is fail-closed even though Goal Relay availability is fail-open.
    // An unexpected DeerFlow run is recorded as a safety violation, while the
    // locally durable continuation remains available to the next GPT Worker.
    await c.dispatch({
        orchestratorToken: created.orchestratorToken,
        tasks: [{ prompt: "Record run safety violation without blocking relay", goalId: "GOAL-MIRROR-VIOLATION", taskKey: "goal-mirror-violation" }],
    });
    const violationClaim = await c.next({ workerToken: workers[0].workerToken, waitMs: 0 });
    await c.acknowledgeTask({ workerToken: workers[0].workerToken, taskId: violationClaim.task.taskId });
    const violationPartial = await c.submit({
        workerToken: workers[0].workerToken,
        taskId: violationClaim.task.taskId,
        generation: violationClaim.task.generation,
        status: "partial",
        checkpoint: handoff("VIOLATION"),
        result: "local relay remains authoritative",
        waitForNextMs: 0,
    });
    assert.equal(violationPartial.relayTask.legId, "LEG-002");
    assert.equal(await activeLegCount(c, created.orchestratorToken, "GOAL-MIRROR-VIOLATION"), 1);
    await c.flushGoalCheckpointMirrors();
    const violationStatus = await c.goalStatus({ orchestratorToken: created.orchestratorToken, goalId: "GOAL-MIRROR-VIOLATION" });
    assert.equal(violationStatus.goals[0].deerflow_mirror.status, "SAFETY_VIOLATION");
    assert.equal(violationStatus.goals[0].deerflow_mirror.run_count, 1);
    assert.equal(violationStatus.goals[0].deerflow_mirror.llm_safety, "VIOLATION_RUN_PRESENT");
    assert.equal(violationStatus.goals[0].deerflow_mirror.error, "VIOLATION_RUN_PRESENT");
    const violationLeg2 = await c.next({ workerToken: workers[1].workerToken, waitMs: 0 });
    assert.equal(violationLeg2.task.goalId, "GOAL-MIRROR-VIOLATION");
    await c.acknowledgeTask({ workerToken: workers[1].workerToken, taskId: violationLeg2.task.taskId });
    const violationDone = await c.submit({
        workerToken: workers[1].workerToken,
        taskId: violationLeg2.task.taskId,
        generation: violationLeg2.task.generation,
        status: "completed",
        result: "Goal Relay completion survives DeerFlow safety violation",
        waitForNextMs: 0,
    });
    assert.equal(violationDone.goal.status, "READY_FOR_REVIEW");
    await c.goalReview({ orchestratorToken: created.orchestratorToken, goalId: "GOAL-MIRROR-VIOLATION", decision: "done" });

    // If a worker dies after execution started but before any checkpoint, fail
    // closed and preserve an explicit blocker instead of inventing progress.
    await c.dispatch({
        orchestratorToken: created.orchestratorToken,
        tasks: [{ prompt: "Die before first checkpoint", goalId: "GOAL-RELAY-NO-CHECKPOINT", taskKey: "goal-relay-no-checkpoint" }],
    });
    const noCheckpointClaim = await c.next({ workerToken: workers[0].workerToken, waitMs: 0 });
    await c.acknowledgeTask({ workerToken: workers[0].workerToken, taskId: noCheckpointClaim.task.taskId });
    const noCheckpointRecycle = await c.recycleWorker({
        orchestratorToken: created.orchestratorToken,
        workerId: workers[0].workerId,
        force: true,
        reason: "focused test confirmed dead before checkpoint",
    });
    assert.equal(noCheckpointRecycle.requeuedTask, undefined);
    assert.equal(noCheckpointRecycle.blockedGoal.status, "BLOCKED");
    assert.equal(noCheckpointRecycle.blockedGoal.last_evidence, "NONE");
    const replacement1 = await c.join({
        inviteCode: created.inviteCode,
        label: "relay-w1-replacement",
        peer: { identitySource: "test", identityFingerprint: "1b" },
    });
    assert.equal(replacement1.workerId, workers[0].workerId);
    workers[0] = replacement1;
    assert.equal(await activeLegCount(c, created.orchestratorToken, "GOAL-RELAY-NO-CHECKPOINT"), 0);

    // Persistence/restart: a PARTIAL checkpoint and its already-created next Leg
    // survive coordinator restart.
    await c.dispatch({
        orchestratorToken: created.orchestratorToken,
        tasks: [{ prompt: "Persistence Goal", goalId: "GOAL-RELAY-PERSIST", taskKey: "goal-relay-persist" }],
    });
    const persistLeg1 = await c.next({ workerToken: workers[0].workerToken, waitMs: 0 });
    await c.submit({
        workerToken: workers[0].workerToken,
        taskId: persistLeg1.task.taskId,
        generation: persistLeg1.task.generation,
        status: "partial",
        checkpoint: handoff("PERSIST"),
        result: "persist checkpoint",
        waitForNextMs: 0,
    });
    await c.close();

    const c2 = new ChatSwarmCoordinator({ stateDir: temp });
    const persisted = await c2.goalStatus({ orchestratorToken: created.orchestratorToken, goalId: "GOAL-RELAY-PERSIST" });
    assert.equal(persisted.goals[0].last_checkpoint.doneSoFar, "DONE-PERSIST");
    assert.equal(persisted.goals[0].current_leg, "LEG-002");
    assert.equal(await activeLegCount(c2, created.orchestratorToken, "GOAL-RELAY-PERSIST"), 1);
    const persistedLeg2 = await c2.next({ workerToken: workers[1].workerToken, waitMs: 0 });
    assert.equal(persistedLeg2.task.legId, "LEG-002");
    assert.match(persistedLeg2.task.prompt, /DONE-PERSIST/);

    const transitions = (await c2.goalStatus({ orchestratorToken: created.orchestratorToken, goalId: "GOAL-RELAY-SMOKE-001" })).goals[0].transitions;
    assert.ok(transitions.some((item) => item.status === "PAUSED_WITH_PROGRESS"));
    assert.ok(transitions.some((item) => item.status === "READY_FOR_REVIEW"));
    assert.ok(transitions.some((item) => item.status === "DONE"));

    console.log(JSON.stringify({
        ok: true,
        focusedGoalRelayTests: "PASS",
        partialImmediateRequeue: "PASS",
        checkpointPersistence: "PASS",
        nextWorkerContinuation: "PASS",
        doneNoRequeue: "PASS",
        blockedNoRequeue: "PASS",
        duplicateClaim: "REJECT",
        duplicateActiveLeg: 0,
        staleSubmit: "REJECT",
        staleSubmitAccepted: 0,
        workerRecycleRecovery: "PASS",
        workerDeathWithoutCheckpoint: "FAIL_CLOSED",
        scheduledSafetyNetDuplicateRelay: 0,
        goalRestartFromZero: 0,
        deerflowMirrorSuccess: "PASS",
        deerflowOfflineNonBlocking: "PASS",
        deerflowThreadReuse: "PASS",
        deerflowRunSafety: "PASS",
        deerflowBlockedMirror: "PASS",
        deerflowDoneNonBlocking: "PASS",
        totalGptMax: 4,
        smokeLegs: 3,
        finalResult: "DONE",
    }));
    await c2.close();
}
finally {
    await rm(temp, { recursive: true, force: true });
}
