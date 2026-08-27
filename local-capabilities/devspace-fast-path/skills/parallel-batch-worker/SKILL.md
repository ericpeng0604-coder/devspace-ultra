---
name: parallel-batch-worker
description: Speed up coding and research work by batching independent checks and running independent workstreams concurrently. Use when a task has 2+ separable investigations, tests, reviews, searches, or worker assignments, or when the user asks to make DevSpace/GPT work faster.
---

# Parallel Batch Worker

Optimize wall-clock time, not worker count.

## Fast path

1. Identify independent work before starting tools.
2. Batch related read-only checks into one tool call when safe.
3. If parallel worker/subagent tools are available, dispatch all independent workstreams before collecting any result.
4. Keep overlapping files, destructive actions, final integration, and release decisions with one owner.
5. Continue useful coordinator work while workers run; do not poll repeatedly.
6. Collect results in one pass when possible, deduplicate overlap, then run one central verification.

## Do not parallelize

- A short linear task that is faster to do directly.
- Two workers editing the same file or shared mutable state.
- Steps where B depends on A's output.
- Multiple expensive full test suites when one targeted suite plus a final gate is enough.

## Speed rules

- Prefer dispatch-all -> work -> collect-all over dispatch -> wait -> dispatch.
- Prefer one bounded prompt per worker with exact deliverable and scope.
- Reuse already-open workspaces and active workers.
- Avoid repeated status checks unless a worker is actually stalled.
- Report only the integrated result and unresolved blockers.
