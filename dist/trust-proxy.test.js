import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import express from "express";
import { rateLimit } from "express-rate-limit";

const source = await readFile(new URL("./server.js", import.meta.url), "utf8");
const appSetup = source.indexOf('const app = createMcpExpressApp({');
const trustProxy = source.indexOf('app.set("trust proxy", "loopback");', appSetup);
const authRouter = source.indexOf("app.use(mcpAuthRouter", trustProxy);

assert.ok(appSetup >= 0, "createServer() must create the MCP Express app");
assert.ok(trustProxy > appSetup, "MCP app must configure trust proxy after creation");
assert.ok(authRouter > trustProxy, "trust proxy must be configured before OAuth rate limiters");
assert.equal(source.includes('app.set("trust proxy", true);'), false, "trust proxy must not be unrestricted");

const probe = express();
probe.set("trust proxy", "loopback");
probe.use(rateLimit({ windowMs: 60_000, limit: 10 }));
probe.get("/", (_req, res) => res.sendStatus(204));
const server = await new Promise((resolve, reject) => {
    const candidate = probe.listen(0, "127.0.0.1", () => resolve(candidate));
    candidate.once("error", reject);
});

const validationErrors = [];
const originalConsoleError = console.error;
console.error = (...args) => validationErrors.push(args.join(" "));
try {
    const port = server.address().port;
    const response = await fetch(`http://127.0.0.1:${port}/`, {
        headers: { "X-Forwarded-For": "203.0.113.7" },
    });
    assert.equal(response.status, 204, "loopback XFF request must reach the handler");
} finally {
    console.error = originalConsoleError;
    await new Promise((resolve) => server.close(resolve));
}

assert.equal(
    validationErrors.some((message) => message.includes("ERR_ERL_UNEXPECTED_X_FORWARDED_FOR")),
    false,
    "loopback trust proxy must prevent express-rate-limit XFF validation errors",
);

console.log(JSON.stringify({ trustProxy: "loopback", rateLimitXForwardedFor: true }));
