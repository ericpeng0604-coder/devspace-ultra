import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as z from "zod/v4";
import { git } from "./git.js";

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

const MUTATING = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

const DEFAULT_BRANCH = "coordination/ai-write-lock";
const DEFAULT_REGISTRY_PATH = ".agents/coordination/AI_WORK_REGISTRY.json";
const DEFAULT_REMOTE = "origin";

function textResult(structuredContent, text = JSON.stringify(structuredContent, null, 2)) {
  return { content: [{ type: "text", text }], structuredContent };
}

function errorResult(error) {
  const message = error instanceof Error ? error.message : String(error);
  return { isError: true, content: [{ type: "text", text: message }], structuredContent: { ok: false, error: message } };
}

function normalizeList(value) {
  return [...new Set((value ?? []).map((item) => String(item).trim()).filter(Boolean))];
}

function normalizePathScope(value) {
  const normalized = String(value).trim().replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!normalized || normalized.startsWith("/") || normalized.includes("../") || normalized === ".." || /[*?[\]]/.test(normalized)) {
    throw new Error(`Lease write_paths must be exact workspace-relative paths without globbing: ${value}`);
  }
  return normalized;
}

function assertSafeBranch(branch) {
  if (!branch || branch.startsWith("-") || branch.includes("..") || branch.includes("@{") || branch.includes("\\") || branch.endsWith("/") || branch.endsWith(".lock") || !/^[A-Za-z0-9._/-]+$/.test(branch)) {
    throw new Error(`Unsafe coordination branch: ${branch}`);
  }
  return branch;
}

function assertSafeRemote(remote) {
  if (!remote || remote.startsWith("-") || !/^[A-Za-z0-9._-]+$/.test(remote)) {
    throw new Error(`Unsafe git remote: ${remote}`);
  }
  return remote;
}

function assertSafeRegistryPath(path) {
  const normalized = normalizePathScope(path);
  if (!normalized.endsWith("AI_WORK_REGISTRY.json")) {
    throw new Error(`Registry path must identify AI_WORK_REGISTRY.json: ${path}`);
  }
  return normalized;
}

function scopesOverlap(left, right) {
  if (left === right) return true;
  return left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}

export function findLeaseConflicts(activeLeases, requested) {
  const writePaths = normalizeList(requested.write_paths).map(normalizePathScope);
  const coordinationKeys = normalizeList(requested.coordination_keys);
  const exclusiveResources = normalizeList(requested.exclusive_resources);
  const conflicts = [];

  for (const lease of activeLeases ?? []) {
    if (lease?.status !== "ACTIVE") continue;
    const leasePaths = normalizeList(lease.write_paths).map(normalizePathScope);
    const leaseKeys = new Set(normalizeList(lease.coordination_keys));
    const leaseResources = new Set(normalizeList(lease.exclusive_resources));
    const pathConflicts = [];
    for (const requestedPath of writePaths) {
      for (const ownedPath of leasePaths) {
        if (scopesOverlap(requestedPath, ownedPath)) pathConflicts.push({ requested: requestedPath, owned: ownedPath });
      }
    }
    const keyConflicts = coordinationKeys.filter((key) => leaseKeys.has(key));
    const resourceConflicts = exclusiveResources.filter((key) => leaseResources.has(key));
    if (pathConflicts.length || keyConflicts.length || resourceConflicts.length) {
      conflicts.push({
        lease_id: lease.lease_id,
        holder_identity: lease.holder_identity,
        work_id: lease.work_id,
        path_conflicts: pathConflicts,
        coordination_key_conflicts: keyConflicts,
        exclusive_resource_conflicts: resourceConflicts,
      });
    }
  }
  return conflicts;
}

function validateRegistry(registry) {
  if (!registry || registry.schema_version !== "ai-work-registry-v2" || !Array.isArray(registry.active_leases) || !Array.isArray(registry.released_leases)) {
    throw new Error("AI_WORK_REGISTRY must use schema ai-work-registry-v2 with active_leases[] and released_leases[]");
  }
  return registry;
}

function commitIdentityEnv() {
  return {
    GIT_AUTHOR_NAME: "DevSpace Lease Controller",
    GIT_AUTHOR_EMAIL: "devspace-lease@localhost",
    GIT_COMMITTER_NAME: "DevSpace Lease Controller",
    GIT_COMMITTER_EMAIL: "devspace-lease@localhost",
  };
}

export class AiWorkLeaseCoordinator {
  constructor(workspaces) {
    this.workspaces = workspaces;
    this.mutationTail = Promise.resolve();
  }

  serializeMutation(operation) {
    const run = this.mutationTail.then(operation, operation);
    this.mutationTail = run.catch(() => undefined);
    return run;
  }

  resolveWorkspace(workspaceId) {
    return this.workspaces.getWorkspace(workspaceId);
  }

  async readRemoteRegistry(input) {
    const workspace = this.resolveWorkspace(input.workspaceId);
    const branch = assertSafeBranch(input.branch ?? DEFAULT_BRANCH);
    const registryPath = assertSafeRegistryPath(input.registryPath ?? DEFAULT_REGISTRY_PATH);
    const remote = assertSafeRemote(input.remote ?? DEFAULT_REMOTE);
    const remoteRef = `refs/remotes/${remote}/${branch}`;
    await git(workspace.root, ["fetch", "--no-tags", remote, `refs/heads/${branch}:${remoteRef}`]);
    const commit = (await git(workspace.root, ["rev-parse", `${remoteRef}^{commit}`])).stdout.trim();
    const raw = (await git(workspace.root, ["show", `${commit}:${registryPath}`], { maxBuffer: 4 * 1024 * 1024 })).stdout;
    const registry = validateRegistry(JSON.parse(raw));
    return { workspace, branch, registryPath, remote, remoteRef, commit, registry };
  }

  async status(input) {
    const current = await this.readRemoteRegistry(input);
    return {
      ok: true,
      branch: current.branch,
      registryPath: current.registryPath,
      remoteHead: current.commit,
      activeLeases: current.registry.active_leases,
      activeLeaseCount: current.registry.active_leases.length,
      releasedLeaseCount: current.registry.released_leases.length,
    };
  }

  async mutateRegistry(current, nextRegistry, message) {
    const tempDir = await mkdtemp(join(tmpdir(), "devspace-ai-lease-"));
    const tempIndex = join(tempDir, "index");
    const tempRegistry = join(tempDir, "AI_WORK_REGISTRY.json");
    try {
      await writeFile(tempRegistry, `${JSON.stringify(nextRegistry, null, 2)}\n`, "utf8");
      const blob = (await git(current.workspace.root, ["hash-object", "-w", tempRegistry])).stdout.trim();
      const indexEnv = { GIT_INDEX_FILE: tempIndex };
      await git(current.workspace.root, ["read-tree", current.commit], { env: indexEnv });
      await git(current.workspace.root, ["update-index", "--add", "--cacheinfo", "100644", blob, current.registryPath], { env: indexEnv });
      const tree = (await git(current.workspace.root, ["write-tree"], { env: indexEnv })).stdout.trim();
      const commit = (await git(current.workspace.root, ["commit-tree", tree, "-p", current.commit, "-m", message], {
        env: { ...indexEnv, ...commitIdentityEnv() },
      })).stdout.trim();
      try {
        await git(current.workspace.root, [
          "push",
          `--force-with-lease=refs/heads/${current.branch}:${current.commit}`,
          current.remote,
          `${commit}:refs/heads/${current.branch}`,
        ], { maxBuffer: 4 * 1024 * 1024 });
      }
      catch (error) {
        const latest = await this.readRemoteRegistry({
          workspaceId: current.workspace.id,
          branch: current.branch,
          registryPath: current.registryPath,
          remote: current.remote,
        }).catch(() => undefined);
        const latestHead = latest?.commit ?? "UNKNOWN";
        throw new Error(`AI_WORK_REGISTRY_CAS_CONFLICT: expected remote head ${current.commit}, observed ${latestHead}. Re-read status and retry from the fresh registry.`);
      }
      const verified = await this.readRemoteRegistry({
        workspaceId: current.workspace.id,
        branch: current.branch,
        registryPath: current.registryPath,
        remote: current.remote,
      });
      if (verified.commit !== commit) {
        throw new Error(`AI_WORK_REGISTRY_VERIFY_FAILED: pushed ${commit}, observed ${verified.commit}`);
      }
      return { commit, registry: verified.registry };
    }
    finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }

  async acquire(input) {
    return this.serializeMutation(async () => {
      const current = await this.readRemoteRegistry(input);
      const writePaths = normalizeList(input.writePaths).map(normalizePathScope);
      const coordinationKeys = normalizeList(input.coordinationKeys);
      const exclusiveResources = normalizeList(input.exclusiveResources);
      const leaseId = input.leaseId?.trim() || `devspace-${Date.now()}-${randomUUID().slice(0, 8)}`;
      if (current.registry.active_leases.some((lease) => lease.lease_id === leaseId) || current.registry.released_leases.some((lease) => lease.lease_id === leaseId)) {
        throw new Error(`Lease id already exists: ${leaseId}`);
      }
      const conflicts = findLeaseConflicts(current.registry.active_leases, {
        write_paths: writePaths,
        coordination_keys: coordinationKeys,
        exclusive_resources: exclusiveResources,
      });
      if (conflicts.length) {
        throw new Error(`AI_WORK_LEASE_CONFLICT: ${JSON.stringify(conflicts)}`);
      }
      const now = new Date().toISOString();
      const lease = {
        lease_id: leaseId,
        holder_type: input.holderType,
        holder_identity: input.holderIdentity,
        work_id: input.workId,
        task_ref: input.taskRef,
        lane: input.lane,
        base_main: input.baseMain,
        working_branch: input.workingBranch,
        write_paths: writePaths,
        coordination_keys: coordinationKeys,
        exclusive_resources: exclusiveResources,
        acquired_at: now,
        last_heartbeat_at: now,
        status: "ACTIVE",
      };
      const next = {
        ...current.registry,
        active_leases: [...current.registry.active_leases, lease],
      };
      const result = await this.mutateRegistry(current, next, `coordination: acquire lease ${leaseId}`);
      const verifiedLease = result.registry.active_leases.find((item) => item.lease_id === leaseId);
      if (!verifiedLease || verifiedLease.status !== "ACTIVE") throw new Error(`AI_WORK_LEASE_VERIFY_FAILED: ${leaseId}`);
      return { ok: true, action: "acquire", lease: verifiedLease, remoteHead: result.commit };
    });
  }

  async heartbeat(input) {
    return this.serializeMutation(async () => {
      const current = await this.readRemoteRegistry(input);
      const index = current.registry.active_leases.findIndex((lease) => lease.lease_id === input.leaseId);
      if (index < 0) throw new Error(`Active lease not found: ${input.leaseId}`);
      const existing = current.registry.active_leases[index];
      if (existing.holder_identity !== input.holderIdentity) throw new Error(`Lease holder mismatch for ${input.leaseId}`);
      const updated = { ...existing, last_heartbeat_at: new Date().toISOString() };
      const active = [...current.registry.active_leases];
      active[index] = updated;
      const result = await this.mutateRegistry(current, { ...current.registry, active_leases: active }, `coordination: heartbeat lease ${input.leaseId}`);
      return { ok: true, action: "heartbeat", lease: result.registry.active_leases.find((item) => item.lease_id === input.leaseId), remoteHead: result.commit };
    });
  }

  async release(input) {
    return this.serializeMutation(async () => {
      const current = await this.readRemoteRegistry(input);
      const index = current.registry.active_leases.findIndex((lease) => lease.lease_id === input.leaseId);
      if (index < 0) {
        const released = current.registry.released_leases.find((lease) => lease.lease_id === input.leaseId);
        if (released && released.holder_identity === input.holderIdentity) {
          return { ok: true, action: "release", duplicate: true, lease: released, remoteHead: current.commit };
        }
        throw new Error(`Active lease not found: ${input.leaseId}`);
      }
      const existing = current.registry.active_leases[index];
      if (existing.holder_identity !== input.holderIdentity) throw new Error(`Lease holder mismatch for ${input.leaseId}`);
      const now = new Date().toISOString();
      const released = {
        ...existing,
        last_heartbeat_at: now,
        status: "RELEASED",
        released_at: now,
        ...(input.result ? { result: input.result } : {}),
      };
      const next = {
        ...current.registry,
        active_leases: current.registry.active_leases.filter((_, leaseIndex) => leaseIndex !== index),
        released_leases: [...current.registry.released_leases, released],
      };
      const result = await this.mutateRegistry(current, next, `coordination: release lease ${input.leaseId}`);
      const verifiedLease = result.registry.released_leases.find((item) => item.lease_id === input.leaseId);
      if (!verifiedLease || verifiedLease.status !== "RELEASED") throw new Error(`AI_WORK_LEASE_RELEASE_VERIFY_FAILED: ${input.leaseId}`);
      return { ok: true, action: "release", duplicate: false, lease: verifiedLease, remoteHead: result.commit };
    });
  }
}

const commonInputSchema = {
  workspaceId: z.string().min(1).describe("Workspace identifier returned by open_workspace for the repository that owns AI_WORK_REGISTRY.json."),
  branch: z.string().min(1).max(240).default(DEFAULT_BRANCH),
  registryPath: z.string().min(1).max(500).default(DEFAULT_REGISTRY_PATH),
  remote: z.string().min(1).max(80).default(DEFAULT_REMOTE),
};

export function registerAiWorkLeaseTools(server, workspaces) {
  const coordinator = new AiWorkLeaseCoordinator(workspaces);
  server.registerTool("ai_work_lease_status", {
    title: "Read AI Work Leases",
    description: "Read the fresh remote AI_WORK_REGISTRY v2 from its coordination branch. Use this before shared-resource or mutating project work when project rules require concurrency ownership. This never checks out or changes the user's working tree.",
    inputSchema: commonInputSchema,
    annotations: READ_ONLY,
  }, async (input) => {
    try { return textResult(await coordinator.status(input)); }
    catch (error) { return errorResult(error); }
  });

  server.registerTool("ai_work_lease", {
    title: "Manage AI Work Lease",
    description: "Safely acquire, heartbeat, or release an AI_WORK_REGISTRY v2 lease using a remote-branch compare-and-swap commit. The tool never checks out the coordination branch and never edits the user's working tree. Acquisition fails closed on overlapping tracked write paths, coordination keys, exclusive resources, stale remote state, schema mismatch, or concurrent CAS contention.",
    inputSchema: {
      ...commonInputSchema,
      action: z.enum(["acquire", "heartbeat", "release"]),
      leaseId: z.string().min(1).max(240).optional(),
      holderType: z.string().min(1).max(80).optional(),
      holderIdentity: z.string().min(1).max(240),
      workId: z.string().min(1).max(240).optional(),
      taskRef: z.string().min(1).max(500).optional(),
      lane: z.string().min(1).max(120).optional(),
      baseMain: z.string().regex(/^[0-9a-fA-F]{40}$/).optional(),
      workingBranch: z.string().min(1).max(300).optional(),
      writePaths: z.array(z.string().min(1).max(1000)).max(256).default([]),
      coordinationKeys: z.array(z.string().min(1).max(500)).max(256).default([]),
      exclusiveResources: z.array(z.string().min(1).max(500)).max(256).default([]),
      result: z.string().max(1000).optional(),
    },
    annotations: MUTATING,
  }, async (input) => {
    try {
      if (input.action === "acquire") {
        for (const field of ["holderType", "workId", "taskRef", "lane", "baseMain", "workingBranch"]) {
          if (!input[field]) throw new Error(`ai_work_lease action=acquire requires ${field}`);
        }
        return textResult(await coordinator.acquire(input));
      }
      if (!input.leaseId) throw new Error(`ai_work_lease action=${input.action} requires leaseId`);
      if (input.action === "heartbeat") return textResult(await coordinator.heartbeat(input));
      return textResult(await coordinator.release(input));
    }
    catch (error) { return errorResult(error); }
  });
}
