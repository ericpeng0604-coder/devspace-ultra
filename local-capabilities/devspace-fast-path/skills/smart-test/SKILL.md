---
name: smart-test
description: Minimize test waiting time by selecting the smallest trustworthy test set first, then escalating only when risk or release gates require it. Use after code changes, bug fixes, refactors, or when full test suites are slowing iteration.
---

# Smart Test

Optimize feedback speed without weakening the final quality gate.

## Test ladder

1. Identify changed files and the nearest directly related tests.
2. Run the smallest focused test set that can fail for the change.
3. If focused tests fail, diagnose there; do not launch a full suite yet.
4. If focused tests pass, add neighboring/module-level tests only when the change crosses interfaces or shared behavior.
5. Run the repository's required full/merge/release gate only when the task reaches that stage or risk demands it.

## Selection rules

- Pure docs/config metadata: run only validation relevant to that format unless repo instructions say otherwise.
- Local implementation change: nearest unit/focused tests first.
- Shared utility/API/schema change: focused tests plus dependent/module tests.
- Build/runtime/compiler change: targeted tests plus build/smoke gate.
- Merge/release/freeze decision: do not skip required canonical verification.

## Speed rules

- Reuse previous passing evidence only when HEAD, inputs, config, and environment relevant to that evidence are unchanged.
- Avoid rerunning the same passing command after no relevant change.
- Batch independent small tests when safe.
- Stop early on a decisive failure and fix the cause before expanding coverage.

Always record which gate was run and whether broader verification is still required.
