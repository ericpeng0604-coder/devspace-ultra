---
name: checkpoint-store
description: Use the durable checkpoint tool at task boundaries, before risky work, before handoff, and when resuming an interrupted project.
---

# Task Checkpoint Store

Use the durable checkpoint tool at task boundaries, before risky work, before handoff, and when resuming an interrupted project. Store only compact execution state: goal, current decision, changed files, evidence already completed, blocker, and exact next action. Prefer loading a checkpoint before rescanning a repository. Never treat a checkpoint as authoritative if its recorded Git HEAD/dirty hash differs from currentGit; reconcile the difference first.
