#!/usr/bin/env bash
# PRECHECKSZURO1004: preCheck wrapper for memoria-heartbeat (runPreCheck runs
# `bash <this file>`). The logic and its fail-open contract live in the Python
# file next to it; a failure to even start it must also run the round, so the
# exit status is forced to 0 and nothing is printed on that path.
prechecks="$(cd "$(dirname "$0")" && pwd)" || exit 0
if [ -z "${MHP_CLI_TYPE:-}" ] && [ -z "${MHP_TRANSCRIPT_DIR:-}" ]; then
  source "$prechecks/../lib/main-cli-type.sh" || exit 0
  MHP_CLI_TYPE="$(marveen_main_cli_type "${MHP_ROOT:-$(dirname "$(dirname "$prechecks")")}")"
  export MHP_CLI_TYPE
fi
python3 "$prechecks/memoria_heartbeat_precheck.py" 2>/dev/null || true
exit 0
