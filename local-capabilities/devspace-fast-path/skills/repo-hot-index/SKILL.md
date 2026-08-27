---
name: repo-hot-index
description: Build and reuse a compact hot map of a repository so agents can jump to likely entrypoints, tests, configs, evidence, and current Git state without repeatedly rescanning the whole codebase. Use on large or repeatedly visited repos when navigation/search overhead is slowing work.
---

# Repo Hot Index

Create the smallest useful map before broad reading.

## Fast path

1. Reuse the current workspace; do not reopen it without need.
2. Read root instructions first. Reuse any existing architecture/index docs before searching.
3. In one batched read-only inspection, capture only:
   - current branch and HEAD
   - changed files
   - top-level directories
   - likely entrypoints
   - nearest tests for the requested area
   - relevant config/evidence locations
4. Produce an in-session hot index with exact paths and one-line roles.
5. Read only files tied to the current task. Expand the index only when evidence says another area matters.

## Invalidation

Refresh only the affected index entries when HEAD, branch, or changed files move. Do not rescan unchanged areas.

## Avoid

- Recursive reading of the whole repository by default.
- Repeating searches already answered in the current session.
- Loading large generated files, caches, datasets, build outputs, or vendor trees unless directly required.
- Writing a persistent index into the repository unless the task explicitly calls for one.

## Output shape

Keep the hot index compact: path -> role -> why it matters now. Prefer 5-15 entries rather than a full file catalog.
