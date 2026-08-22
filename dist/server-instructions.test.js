import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("./server.js", import.meta.url), "utf8");
const start = source.indexOf("function serverInstructions(config)");
const end = source.indexOf("function formatVisibleAgent", start);

assert.ok(start >= 0, "serverInstructions() must exist");
assert.ok(end > start, "serverInstructions() body must be discoverable");

const instructionsSource = source.slice(start, end);
const requiredFastPathPhrases = [
    "reuse an existing active swarm",
    "only one necessary chat_swarm_status call",
    "For cold or first-use workers, perform one parallel warm-up",
    "single chat_swarm_dispatch batch",
    "prefer first-available routing",
    "targetWorkerId only when continuity or specialization requires it",
    "Dispatch the full batch before any chat_swarm_collect",
    "never use a sequential dispatch-wait-collect loop",
    "do not repeatedly collect just to check progress",
    "do not keep polling merely to confirm workers are alive",
    "short, bounded, exact-scope prompts",
    "required output format",
    "avoid asking workers to repeat analysis already assigned elsewhere",
    "preserve and reuse the same worker conversation/context",
    "Do not recover or resume a worker merely because it is slow",
    "clear stalled or interrupted condition",
    "explicit worker runtime failure",
    "worker UI is clearly interrupted",
    "Never recover from guesswork",
    "reuse the exact same taskKey",
    "task decomposition, dependency and parallelism judgment, routing, deduplication, cross-worker verification, and final integration",
    "must never skip required tests, result collection, correctness checks, quality review, safety gates, or other necessary verification",
    "Real dependencies must remain sequential",
];

for (const phrase of requiredFastPathPhrases) {
    assert.ok(instructionsSource.includes(phrase), `serverInstructions() missing Swarm Fast Path rule: ${phrase}`);
}

assert.ok(
    instructionsSource.includes("chatSwarmInstruction =")
        && instructionsSource.includes("+ chatSwarmFastPathInstruction"),
    "Swarm Fast Path must be wired into the default server instructions",
);

console.log(JSON.stringify({
    serverInstructionsFastPath: true,
    rulesChecked: requiredFastPathPhrases.length,
}));
