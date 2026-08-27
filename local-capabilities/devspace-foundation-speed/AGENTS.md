# DevSpace Foundation Speed — Agent Usage Rules

When doing coding or validation work through DevSpace, always keep the Foundation Speed tools in the set of options you consider. They are candidates, not mandatory steps: use them only when they fit the current workload and can safely reduce repeated work or wall-clock time.

## Speed-tool candidates

Consider these four tools whenever relevant, even if the user did not explicitly name them:

- `sccache`: consider for repeated C, C++, or Rust compilation/build work. Prefer it when the same or similar compiler inputs are likely to be rebuilt. Do not claim a speedup unless cache statistics or a benchmark support it.
- `mise`: consider when a task depends on tool/runtime versions, reproducible local environments, or version drift across sessions/workers. Do not change project tool versions without a task-specific reason.
- `hyperfine`: consider when comparing command performance, measuring an optimization, or deciding which path is faster. Use repeated runs; do not rely on one timing sample.
- `pytest-xdist`: consider for sufficiently large, parallel-safe pytest suites. Keep tiny suites serial when worker startup overhead is likely to dominate. Do not parallelize tests that share ports, files, game instances, global state, GPUs, or other exclusive resources unless isolation is proven.

## setup-speed-tools

`setup-speed-tools` is only an approved installer/status helper for this fixed allowlist:

- `sccache`
- `mise`
- `hyperfine`
- `pytest-xdist`

Before installing, check status first when practical. Install only when the current task can benefit and the tool is missing. Never treat `setup-speed-tools` as an arbitrary package installer and never expand the allowlist implicitly.

## Selection examples

- Repeated native build -> consider `sccache`.
- Runtime/tool version mismatch -> consider `mise`.
- Need proof that an optimization is faster -> consider `hyperfine`.
- Large pytest suite -> consider `pytest-xdist` after checking parallel safety.
- Small focused pytest suite -> usually keep it serial.

These rules complement checkpoint, evidence-cache, repo-index, doctor, test-shard, and timing. Prefer measured, safe speedups over automatic parallelism or unnecessary installation.
