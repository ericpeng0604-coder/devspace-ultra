---
name: fast-doctor
description: Run doctor at the start of work that depends on the local toolchain, after a connection failure, or when a command fails for environmental reasons.
---

# Fast Environment Doctor

Run doctor at the start of work that depends on the local toolchain, after a connection failure, or when a command fails for environmental reasons. Use fast mode first. Use deep mode only when mise or sccache diagnostics are actually relevant. Do not repeatedly rerun doctor during healthy linear work.
