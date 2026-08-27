---
name: test-sharding
description: For expensive test suites, run test-shard detect first.
---

# Test Sharding

For expensive test suites, run test-shard detect first. Use parallel pytest only when pytest-xdist is present in the selected project Python environment. Prefer focused tests before sharding a full suite. Use sharding for independent tests; if tests share ports, files, global state, game instances, GPUs, or other exclusive resources, reduce workers or keep those tests serial.
