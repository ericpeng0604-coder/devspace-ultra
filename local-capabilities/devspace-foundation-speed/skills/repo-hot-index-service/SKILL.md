---
name: repo-hot-index-service
description: On a large or repeatedly visited repository, build the repo index once, update it after meaningful changes, and query it before broad filesystem scans.
---

# Repo Hot Index Service

On a large or repeatedly visited repository, build the repo index once, update it after meaningful changes, and query it before broad filesystem scans. Use index results as navigation hints, not as a substitute for reading the exact files that will be changed. If query reports stale=true, update the index before relying on it.
