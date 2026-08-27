---
name: git-diff-router
description: Speed up repository work by routing inspection, review, and tests from the actual Git diff instead of rescanning the entire codebase. Use when a branch/worktree has changes, when reviewing a PR/commit, or when deciding what files/tests are relevant after an edit.
---

# Git Diff Router

Use the change set as the map.

## Fast path

1. Determine the comparison point: working tree vs HEAD, branch vs merge-base, or explicit commit range.
2. Inspect changed file names and a compact diff summary first.
3. Classify each changed file by role: implementation, tests, config/build, docs/evidence, generated/vendor.
4. Route follow-up reads only to:
   - changed implementation files,
   - their direct callers/dependencies when needed,
   - matching tests,
   - affected config/build files.
5. Avoid broad repository exploration unless the diff crosses module boundaries or ownership is unclear.
6. Hand the affected test set to `smart-test` when available.

## Escalation

Broaden inspection when public APIs changed, shared schemas/contracts changed, build/dependency files changed, or the diff touches multiple subsystems.

## Output

Keep a compact routing table: changed file -> likely impact -> files/tests to inspect next.
