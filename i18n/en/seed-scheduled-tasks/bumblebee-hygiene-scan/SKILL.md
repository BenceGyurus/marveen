---
name: bumblebee-hygiene-scan
description: Weekly package inventory against known supply-chain threats. Monday at 09:00.
---

# Bumblebee weekly supply-chain scan

The command task runs `scripts/bumblebee-hygiene-scan.py` without a model call. The script looks for `~/.local/bin/bumblebee`. It uses the catalogs under `~/.claude/tools/bumblebee-threat-intel` when present and the bundled catalogs otherwise.

The latest run is recorded in `store/bumblebee-last-scan.json`. `skipped` means the binary was missing. `unverified` means the scan or its positive control failed. A `complete` run with zero findings passed a synthetic control against an installed package. If the scan finds a match, the existing owner notification channel receives the package identifiers.

The owner updates the binary and any local catalogs. The binary source is `github.com/perplexityai/bumblebee`.
