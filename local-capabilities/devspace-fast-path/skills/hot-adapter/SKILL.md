---
name: hot-adapter
description: Speed up repeated DevSpace operations by preferring narrow trusted capability adapters over rebuilding the same shell/tool sequence every time. Use when a workflow repeats GitHub, dispatch, publish, evidence, branch, test, build, or other stable multi-step operations.
---

# Hot Adapter

Use the shortest safe execution path for repeated operations.

## Fast path

1. Before reconstructing a repeated command sequence, search the capability catalog for a matching enabled trusted adapter.
2. Inspect only the selected capability; do not load every tool schema.
3. If an exact narrow adapter exists, call it directly with structured arguments.
4. Fall back to ordinary workspace tools when no adapter matches or when the workflow is one-off.
5. When the same stable workflow repeatedly costs several tool calls, treat it as a candidate for a new narrow adapter rather than a giant general shell tool.

## Adapter design rules

When the user asks to create or install an adapter:
- Give it one purpose.
- Use structured JSON input with strict validation.
- Pin important branch/SHA/path constraints when mutation risk exists.
- Avoid shell interpolation for mutation operations when a safer API/CLI invocation is available.
- Return compact machine-readable evidence.
- Keep destructive/release actions explicit; never hide approval gates.

## Speed rules

- Prefer one adapter call over repeated inspect -> compose -> shell steps.
- Reuse existing hot adapters before creating duplicates.
- Keep the capability catalog compact through progressive disclosure.
- Do not probe unrelated MCP servers or load unrelated schemas.
