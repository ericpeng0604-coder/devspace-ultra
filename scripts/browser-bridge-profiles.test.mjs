import assert from "node:assert/strict";

await import("../chat-swarm-browser-bridge/profiles.js");

const prod = globalThis.chatSwarmProfileById("production");
const test = globalThis.chatSwarmProfileById("test");

assert.equal(prod.baseUrl, "http://127.0.0.1:7676");
assert.equal(prod.label, "PROD");
assert.equal(prod.workerScope, "worker-01–worker-03");
assert.equal(test.baseUrl, "http://127.0.0.1:7677");
assert.equal(test.label, "TEST");
assert.equal(test.workerScope, "worker-04–worker-05");
assert.equal(globalThis.chatSwarmProfileForBaseUrl("http://127.0.0.1:7676/").id, "production");
assert.equal(globalThis.chatSwarmProfileForBaseUrl("http://127.0.0.1:7677").id, "test");
assert.equal(globalThis.chatSwarmProfileForBaseUrl("https://example.test"), null);

console.log("browser bridge runtime profiles: PASS");
