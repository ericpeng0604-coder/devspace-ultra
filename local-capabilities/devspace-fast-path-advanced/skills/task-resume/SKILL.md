---
name: task-resume
description: Resume interrupted or transferred development work quickly from a compact reliable checkpoint covering goal, branch or SHA, changed files, completed evidence, blocker, and next action. Use when work continues in a new chat, session, or worker, after interruption, or when the user says continue, resume, or pick up where we left off.
---

# Task Resume

Resume from evidence instead of re-investigating the whole project.

## Fast path

1. Identify the active goal and success gate.
2. Read the smallest trustworthy checkpoint available: current Git branch/HEAD, recent diff, task notes, issue/PR evidence, and relevant test outputs.
3. Build a compact resume record with:
   - goal
   - branch / HEAD SHA
   - files already changed
   - evidence already completed
   - unresolved blocker
   - exact next action
4. Reuse prior valid evidence when code, config, environment, and relevant inputs are unchanged.
5. Do not reread large repository areas unless the checkpoint is missing or contradicted by current state.
6. Continue execution immediately from the next action.

## Invalidation

Treat cached progress as stale when the branch/HEAD changed unexpectedly, relevant files changed, environment/config changed, or prior evidence cannot be tied to a concrete version.

## Output discipline

Keep the resume state short and operational. Prefer versioned facts over narrative history.
