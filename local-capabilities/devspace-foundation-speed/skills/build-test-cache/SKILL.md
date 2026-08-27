---
name: build-test-cache
description: Before rerunning an expensive test or build with unchanged inputs, query evidence-cache with a stable human-readable command signature.
---

# Build/Test Evidence Cache

Before rerunning an expensive test or build with unchanged inputs, query evidence-cache with a stable human-readable command signature. Reuse only a cache hit produced by the exact current repository fingerprint and runtime fingerprint. Cache misses, changed dirtyHash, changed HEAD, changed runtime, or ambiguous signatures require a real run. sccache is complementary: use it for compiler artifact caching, while evidence-cache records whether validation was already performed.
