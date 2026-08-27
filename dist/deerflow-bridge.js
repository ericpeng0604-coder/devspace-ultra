import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";

const DEFAULT_DEERFLOW_URL = "http://127.0.0.1:8001";
const DEFAULT_TOKEN_PATH = path.join(os.homedir(), ".devspace", "deerflow-runtime", "internal-auth-token");

function readLocalInternalAuthToken(tokenPath = DEFAULT_TOKEN_PATH) {
    try { return fs.readFileSync(tokenPath, "utf8").trim(); }
    catch { return ""; }
}

const READ_ONLY_OPEN_WORLD = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const MUTATING_OPEN_WORLD = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };

function textResult(structuredContent, text = JSON.stringify(structuredContent, null, 2)) {
    return { content: [{ type: "text", text }], structuredContent };
}
function errorResult(error) {
    const message = error instanceof Error ? error.message : String(error);
    return { isError: true, content: [{ type: "text", text: message }], structuredContent: { ok: false, error: message } };
}
function trimBaseUrl(value) { return String(value || DEFAULT_DEERFLOW_URL).replace(/\/+$/, ""); }

export class DeerFlowBridge {
    constructor(options = {}) {
        this.baseUrl = trimBaseUrl(options.baseUrl ?? process.env.DEERFLOW_URL);
        this.internalAuthToken = options.internalAuthToken ?? process.env.DEER_FLOW_INTERNAL_AUTH_TOKEN ?? readLocalInternalAuthToken(options.internalAuthTokenPath);
        this.ownerUserId = options.ownerUserId ?? process.env.DEER_FLOW_OWNER_USER_ID ?? "devspace-chatgpt";
        this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
        if (typeof this.fetchImpl !== "function") throw new Error("Global fetch is unavailable; DeerFlow bridge requires Node.js fetch support.");
    }
    authHeaders(extra = {}, method = "GET") {
        const headers = { ...extra };
        if (this.internalAuthToken) {
            headers["X-DeerFlow-Internal-Token"] = this.internalAuthToken;
            headers["X-DeerFlow-Owner-User-Id"] = this.ownerUserId;
            if (["POST", "PUT", "PATCH", "DELETE"].includes(String(method).toUpperCase())) {
                const csrfToken = randomBytes(24).toString("base64url");
                headers["X-CSRF-Token"] = csrfToken;
                headers.Cookie = `csrf_token=${csrfToken}`;
            }
        }
        return headers;
    }
    async request(path, options = {}) {
        const method = options.method ?? "GET";
        const response = await this.fetchImpl(`${this.baseUrl}${path}`, { ...options, headers: this.authHeaders(options.headers, method) });
        const raw = await response.text();
        let body;
        if (raw) { try { body = JSON.parse(raw); } catch { body = raw; } }
        if (!response.ok) throw new Error(`DeerFlow HTTP ${response.status}: ${typeof body === "string" ? body : JSON.stringify(body ?? {})}`);
        return body;
    }
    async status() {
        try {
            const health = await this.request("/health");
            return { ok: true, reachable: true, baseUrl: this.baseUrl, mode: "llm-safe-controller", llmRunsAllowed: false, authConfigured: Boolean(this.internalAuthToken), ownerUserId: this.ownerUserId, health };
        } catch (error) {
            return { ok: false, reachable: false, baseUrl: this.baseUrl, mode: "llm-safe-controller", llmRunsAllowed: false, authConfigured: Boolean(this.internalAuthToken), ownerUserId: this.ownerUserId, error: error instanceof Error ? error.message : String(error) };
        }
    }
    async startContext({ goal, metadata = {} }) {
        const body = await this.request("/api/threads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ metadata: { ...metadata, goal, controller: "chatgpt", execution_bridge: "devspace", deerflow_mode: "llm_safe", external_llm_runs_allowed: false } }) });
        return { ok: true, mode: "llm-safe-controller", llmRunsAllowed: false, threadId: body?.thread_id, thread: body };
    }
    async checkpoint({ threadId, summary, nextAction, status = "PARTIAL", evidence = {} }) {
        const payload = { schema_version: 1, created_at: new Date().toISOString(), controller: "chatgpt", execution_bridge: "devspace", deerflow_mode: "llm_safe", external_llm_runs_allowed: false, status, summary, next_action: nextAction, evidence };
        const form = new FormData();
        const filename = `devspace-checkpoint-${Date.now()}.json`;
        form.append("files", new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }), filename);
        const body = await this.request(`/api/threads/${encodeURIComponent(threadId)}/uploads`, { method: "POST", body: form });
        return { ok: true, threadId, filename, checkpoint: payload, upload: body };
    }
    async result({ threadId }) {
        const [state, runHistory] = await Promise.all([this.request(`/api/threads/${encodeURIComponent(threadId)}/state`), this.request(`/api/threads/${encodeURIComponent(threadId)}/runs`)]);
        const runs = Array.isArray(runHistory?.runs) ? runHistory.runs : [];
        return { ok: true, threadId, mode: "llm-safe-controller", llmRunsAllowed: false, llmSafety: runs.length === 0 ? "PASS" : "VIOLATION_RUN_PRESENT", runCount: runs.length, runs, state };
    }
    async cancel({ threadId, runId, action = "interrupt" }) {
        const body = await this.request(`/api/threads/${encodeURIComponent(threadId)}/runs/${encodeURIComponent(runId)}/cancel?action=${encodeURIComponent(action)}`, { method: "POST" });
        return { ok: true, threadId, runId, action, cancelled: body };
    }
}

export function createGoalCheckpointMirror(bridge = new DeerFlowBridge()) {
    return async ({ goalId, workPoolRef, threadId, checkpoint }) => {
        let resolvedThreadId = threadId;
        if (!resolvedThreadId) {
            const context = await bridge.startContext({
                goal: `Goal Relay ${goalId}`,
                metadata: {
                    source: "goal-relay",
                    goal_id: goalId,
                    work_pool_ref: workPoolRef ?? "NONE",
                },
            });
            if (!context.threadId)
                throw new Error(`DeerFlow did not return a tracking thread for ${goalId}.`);
            resolvedThreadId = context.threadId;
        }
        const stored = await bridge.checkpoint({
            threadId: resolvedThreadId,
            summary: checkpoint.doneSoFar,
            nextAction: checkpoint.nextSafeAction,
            status: checkpoint.result === "BLOCKED" ? "BLOCKED" : "PARTIAL",
            evidence: {
                source: "goal-relay",
                controller: "chatgpt",
                deerflow_mode: "llm_safe",
                goal_id: goalId,
                leg_id: checkpoint.legId,
                generation: checkpoint.generation,
                result: checkpoint.result,
                status: checkpoint.result,
                done_so_far: checkpoint.doneSoFar,
                remaining: checkpoint.remaining,
                evidence: checkpoint.evidence,
                blocker: checkpoint.blocker,
                next_safe_action: checkpoint.nextSafeAction,
                saved_at: checkpoint.savedAt,
                work_pool_ref: workPoolRef ?? "NONE",
            },
        });
        const safety = await bridge.result({ threadId: resolvedThreadId });
        return {
            threadId: resolvedThreadId,
            filename: stored.filename,
            llmSafety: safety.llmSafety,
            runCount: safety.runCount,
        };
    };
}

export function registerDeerFlowTools(server, bridge = new DeerFlowBridge(), z) {
    if (!z) throw new Error("registerDeerFlowTools requires the host Zod instance.");
    server.registerTool("deerflow_status", { title: "DeerFlow Status", description: "Check whether the local DeerFlow Gateway is reachable. This integration never creates DeerFlow agent runs.", inputSchema: {}, annotations: READ_ONLY_OPEN_WORLD }, async () => { try { const result = await bridge.status(); return textResult(result); } catch (error) { return errorResult(error); } });
    server.registerTool("deerflow_start", { title: "Start DeerFlow Tracking Context", description: "Create a DeerFlow tracking thread only; no agent run or LLM call.", inputSchema: { goal: z.string().min(1).max(20_000), metadata: z.record(z.string(), z.unknown()).optional() }, annotations: MUTATING_OPEN_WORLD }, async (input) => { try { const result = await bridge.startContext(input); return textResult(result, `Created LLM-safe DeerFlow context ${result.threadId}.`); } catch (error) { return errorResult(error); } });
    server.registerTool("deerflow_checkpoint", { title: "Save DeerFlow Checkpoint", description: "Upload a JSON checkpoint without starting an agent run.", inputSchema: { threadId: z.string().min(1).max(200), summary: z.string().min(1).max(40_000), nextAction: z.string().min(1).max(20_000), status: z.enum(["PARTIAL", "BLOCKED", "DONE"]).default("PARTIAL"), evidence: z.record(z.string(), z.unknown()).optional() }, annotations: MUTATING_OPEN_WORLD }, async (input) => { try { const result = await bridge.checkpoint(input); return textResult(result, `Saved DeerFlow checkpoint ${result.filename}.`); } catch (error) { return errorResult(error); } });
    server.registerTool("deerflow_result", { title: "Read DeerFlow Context", description: "Read state and run history; runCount must stay zero in LLM-safe mode.", inputSchema: { threadId: z.string().min(1).max(200) }, annotations: READ_ONLY_OPEN_WORLD }, async (input) => { try { const result = await bridge.result(input); return textResult(result); } catch (error) { return errorResult(error); } });
    server.registerTool("deerflow_cancel", { title: "Cancel DeerFlow Run", description: "Emergency stop only for an already-existing run; this integration never creates one.", inputSchema: { threadId: z.string().min(1).max(200), runId: z.string().min(1).max(200), action: z.enum(["interrupt", "rollback"]).default("interrupt") }, annotations: MUTATING_OPEN_WORLD }, async (input) => { try { const result = await bridge.cancel(input); return textResult(result); } catch (error) { return errorResult(error); } });
}
