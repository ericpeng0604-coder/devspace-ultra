---
name: test-result-cache
description: Reuse trustworthy prior test evidence to avoid rerunning unchanged tests. Use when the same commit/config/environment has already passed relevant tests, when repeated validation is slowing work, or before deciding whether a test must be rerun.
---

# Test Result Cache

Reuse evidence only when it is still valid.

## Cache key

A reusable test result should be tied to as much of the following as available:
- commit/HEAD SHA or exact diff identity
- test command / test selection
- relevant config
- dependency/build/runtime version when material
- simulator/model/data SHA when material
- platform/environment when material

## Fast path

1. Look for prior test evidence before launching a test.
2. Compare the current cache key with the prior evidence.
3. If all relevant inputs are unchanged and the prior result is complete, reuse it.
4. If any relevant input changed, rerun the smallest affected test set.
5. Escalate to broader tests only when release/merge gates require them.

## Never reuse

Do not reuse evidence after changes to the tested code path, test files, dependencies, build flags, runtime behavior, simulator/model/data inputs, or when the previous run was partial, flaky, timed out, interrupted, or lacks version provenance.

## Output

State `REUSED` or `RERUN`, the evidence/version used, and the reason. Never claim PASS from unversioned memory.
