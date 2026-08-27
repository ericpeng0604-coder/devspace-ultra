import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

async function readStdinJson() {
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

function requireFields(input, fields, action) {
  for (const field of fields) {
    if (input[field] === undefined || input[field] === null || input[field] === "") {
      throw new Error(`lease action=${action} requires ${field}`);
    }
  }
}

const input = await readStdinJson();
requireFields(input, ["repoPath", "action"], input.action ?? "unknown");

const localAppData = process.env.LOCALAPPDATA;
if (!localAppData) throw new Error("LOCALAPPDATA is required to locate DevSpaceUltraSource");
const nativeModulePath = join(localAppData, "DevSpaceUltraSource", "dist", "ai-work-leases.js");
const { AiWorkLeaseCoordinator } = await import(pathToFileURL(nativeModulePath).href);

const workspaceId = "ai-work-lease-hot";
const repoRoot = resolve(input.repoPath);
const workspaces = {
  getWorkspace(requestedId) {
    if (requestedId !== workspaceId) throw new Error(`Unknown hot lease workspace: ${requestedId}`);
    return { id: workspaceId, root: repoRoot };
  },
};
const coordinator = new AiWorkLeaseCoordinator(workspaces);
const common = {
  workspaceId,
  ...(input.branch ? { branch: input.branch } : {}),
  ...(input.registryPath ? { registryPath: input.registryPath } : {}),
  ...(input.remote ? { remote: input.remote } : {}),
};

let result;
if (input.action === "status") {
  result = await coordinator.status(common);
} else if (input.action === "acquire") {
  requireFields(input, ["holderType", "holderIdentity", "workId", "taskRef", "lane", "baseMain", "workingBranch"], input.action);
  result = await coordinator.acquire({
    ...common,
    leaseId: input.leaseId,
    holderType: input.holderType,
    holderIdentity: input.holderIdentity,
    workId: input.workId,
    taskRef: input.taskRef,
    lane: input.lane,
    baseMain: input.baseMain,
    workingBranch: input.workingBranch,
    writePaths: input.writePaths ?? [],
    coordinationKeys: input.coordinationKeys ?? [],
    exclusiveResources: input.exclusiveResources ?? [],
  });
} else if (input.action === "heartbeat") {
  requireFields(input, ["leaseId", "holderIdentity"], input.action);
  result = await coordinator.heartbeat({ ...common, leaseId: input.leaseId, holderIdentity: input.holderIdentity });
} else if (input.action === "release") {
  requireFields(input, ["leaseId", "holderIdentity"], input.action);
  result = await coordinator.release({ ...common, leaseId: input.leaseId, holderIdentity: input.holderIdentity, result: input.result });
} else {
  throw new Error(`Unsupported action: ${input.action}`);
}

process.stdout.write(`${JSON.stringify(result)}\n`);
