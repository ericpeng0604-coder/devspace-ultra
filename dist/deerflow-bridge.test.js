import assert from "node:assert/strict";
import { DeerFlowBridge, createGoalCheckpointMirror } from "./deerflow-bridge.js";

function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function makeFetch(handler) {
    const calls = [];
    const fetchImpl = async (url, options = {}) => {
        calls.push({ url: String(url), options });
        return handler(String(url), options, calls.length - 1);
    };
    return { fetchImpl, calls };
}

async function testStatusAndAuthHeaders() {
    const mock = makeFetch((url, options) => {
        assert.equal(url, "http://127.0.0.1:8001/health");
        assert.equal(options.headers["X-DeerFlow-Internal-Token"], "secret");
        assert.equal(options.headers["X-DeerFlow-Owner-User-Id"], "chatgpt-owner");
        return jsonResponse({ status: "ok" });
    });
    const bridge = new DeerFlowBridge({ fetchImpl: mock.fetchImpl, internalAuthToken: "secret", ownerUserId: "chatgpt-owner" });
    const result = await bridge.status();
    assert.equal(result.ok, true);
    assert.equal(result.reachable, true);
    assert.equal(result.llmRunsAllowed, false);
    assert.equal(mock.calls.length, 1);
}

async function testStartCreatesThreadOnly() {
    const mock = makeFetch((url, options) => {
        assert.equal(url, "http://127.0.0.1:8001/api/threads");
        assert.equal(options.method, "POST");
        assert.ok(options.headers["X-CSRF-Token"]);
        assert.equal(options.headers.Cookie, `csrf_token=${options.headers["X-CSRF-Token"]}`);
        const body = JSON.parse(options.body);
        assert.equal(body.metadata.goal, "Investigate STS parity");
        assert.equal(body.metadata.controller, "chatgpt");
        assert.equal(body.metadata.deerflow_mode, "llm_safe");
        assert.equal(body.metadata.external_llm_runs_allowed, false);
        assert.equal(url.includes("/runs"), false);
        return jsonResponse({ thread_id: "thread-1", metadata: body.metadata });
    });
    const bridge = new DeerFlowBridge({ fetchImpl: mock.fetchImpl });
    const result = await bridge.startContext({ goal: "Investigate STS parity" });
    assert.equal(result.threadId, "thread-1");
    assert.equal(result.llmRunsAllowed, false);
    assert.equal(mock.calls.length, 1);
    assert.equal(mock.calls.some((call) => call.url.includes("/runs")), false);
}

async function testCheckpointUploadsJsonWithoutRun() {
    const mock = makeFetch(async (url, options) => {
        assert.equal(url, "http://127.0.0.1:8001/api/threads/thread-1/uploads");
        assert.equal(options.method, "POST");
        assert.ok(options.body instanceof FormData);
        const file = options.body.get("files");
        assert.ok(file instanceof Blob);
        const payload = JSON.parse(await file.text());
        assert.equal(payload.summary, "Bridge is green");
        assert.equal(payload.next_action, "Run live validation");
        assert.equal(payload.external_llm_runs_allowed, false);
        assert.equal(url.includes("/runs"), false);
        return jsonResponse({ success: true, files: [{ filename: file.name }] });
    });
    const bridge = new DeerFlowBridge({ fetchImpl: mock.fetchImpl });
    const result = await bridge.checkpoint({ threadId: "thread-1", summary: "Bridge is green", nextAction: "Run live validation", evidence: { tests: "PASS" } });
    assert.equal(result.ok, true);
    assert.equal(result.checkpoint.status, "PARTIAL");
    assert.equal(mock.calls.some((call) => call.url.includes("/runs")), false);
}

async function testResultFailsSafetyGateWhenRunExists() {
    const mock = makeFetch((url) => {
        if (url.endsWith("/state")) return jsonResponse({ values: { artifacts: [] }, next: [] });
        if (url.endsWith("/runs")) return jsonResponse({ runs: [{ run_id: "unexpected-run", status: "running" }] });
        throw new Error(`Unexpected URL: ${url}`);
    });
    const bridge = new DeerFlowBridge({ fetchImpl: mock.fetchImpl });
    const result = await bridge.result({ threadId: "thread-1" });
    assert.equal(result.runCount, 1);
    assert.equal(result.llmSafety, "VIOLATION_RUN_PRESENT");
}

async function testCancelOnlyTargetsExistingRun() {
    const mock = makeFetch((url, options) => {
        assert.equal(url, "http://127.0.0.1:8001/api/threads/thread-1/runs/run-9/cancel?action=interrupt");
        assert.equal(options.method, "POST");
        return jsonResponse({ status: "interrupted" });
    });
    const bridge = new DeerFlowBridge({ fetchImpl: mock.fetchImpl });
    const result = await bridge.cancel({ threadId: "thread-1", runId: "run-9" });
    assert.equal(result.ok, true);
    assert.equal(result.action, "interrupt");
}

async function testGoalCheckpointMirrorContractAndThreadReuse() {
    let startCalls = 0;
    const checkpointCalls = [];
    const fakeBridge = {
        async startContext(input) {
            startCalls += 1;
            assert.equal(input.metadata.source, "goal-relay");
            assert.equal(input.metadata.goal_id, "GOAL-1");
            return { threadId: "thread-goal-1" };
        },
        async checkpoint(input) {
            checkpointCalls.push(input);
            return { filename: `${input.evidence.leg_id}.json` };
        },
        async result() {
            return { runCount: 1, llmSafety: "VIOLATION_RUN_PRESENT" };
        },
    };
    const mirror = createGoalCheckpointMirror(fakeBridge);
    const baseCheckpoint = {
        goalId: "GOAL-1",
        legId: "LEG-001",
        generation: 1,
        result: "PARTIAL",
        doneSoFar: "DONE-A",
        remaining: "REMAINING-A",
        evidence: "EVIDENCE-A",
        blocker: "NONE",
        nextSafeAction: "NEXT-A",
        savedAt: "2026-08-27T10:00:00.000Z",
    };
    const first = await mirror({ goalId: "GOAL-1", workPoolRef: "#355", checkpoint: baseCheckpoint });
    assert.equal(first.threadId, "thread-goal-1");
    assert.equal(first.runCount, 1);
    assert.equal(first.llmSafety, "VIOLATION_RUN_PRESENT");
    assert.equal(checkpointCalls[0].evidence.source, "goal-relay");
    assert.equal(checkpointCalls[0].evidence.controller, "chatgpt");
    assert.equal(checkpointCalls[0].evidence.deerflow_mode, "llm_safe");
    assert.equal(checkpointCalls[0].evidence.done_so_far, "DONE-A");
    assert.equal(checkpointCalls[0].evidence.next_safe_action, "NEXT-A");

    const second = await mirror({
        goalId: "GOAL-1",
        workPoolRef: "#355",
        threadId: first.threadId,
        checkpoint: { ...baseCheckpoint, legId: "LEG-002", doneSoFar: "DONE-B" },
    });
    assert.equal(second.threadId, "thread-goal-1");
    assert.equal(startCalls, 1);
    assert.equal(checkpointCalls.length, 2);
}

await testStatusAndAuthHeaders();
await testStartCreatesThreadOnly();
await testCheckpointUploadsJsonWithoutRun();
await testResultFailsSafetyGateWhenRunExists();
await testCancelOnlyTargetsExistingRun();
await testGoalCheckpointMirrorContractAndThreadReuse();
console.log("deerflow-bridge tests: PASS (6/6)");
