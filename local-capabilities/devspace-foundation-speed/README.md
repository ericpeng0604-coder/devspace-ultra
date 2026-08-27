# DevSpace Foundation Speed

Six foundation pieces aimed at reducing real wall-clock time for DevSpace/GPT coding work.

1. **Task Checkpoint Store** — durable, Git-aware task resume state outside the working tree.
2. **Build/Test Evidence Cache** — strict evidence reuse keyed by HEAD + dirty file contents + runtime + signature. Optional `sccache` stats integrate compiler caching.
3. **Repo Hot Index Service** — incremental tracked-file map with roles, symbols, hot scoring, and query.
4. **Test Sharding** — safe parallel adapters for pytest-xdist, CTest and Cargo.
5. **Fast Doctor** — parallel health checks for Git/GitHub/Python/Node/DevSpace and speed dependencies.
6. **Timing Dashboard** — shared timing ledger plus Hyperfine-backed benchmarks.

## Optional mature dependencies

The `setup-speed-tools` adapter can install a narrow allowlist on Windows:

- `Mozilla.sccache`
- `jdx.mise`
- `sharkdp.hyperfine`
- `pytest-xdist` into an explicitly selected Python environment

It intentionally does **not** install Aider or Zoekt by default. The built-in repo index is intentionally lighter. Aider/Zoekt can be added later if the measured index/search bottleneck justifies the extra service/runtime cost.

## State location

By default, runtime state is kept in `~/.devspace/foundation-speed`, not in repositories. Override with `DEVSPACE_FOUNDATION_HOME`.

## Safety / correctness rules

- Cache evidence fails closed when repository/runtime fingerprints differ.
- Checkpoints include current Git state and must be reconciled on resume.
- Test sharding does not auto-parallelize unknown Node test runners.
- Setup installs only a fixed package allowlist; arbitrary package names are rejected by the manifest schema.
