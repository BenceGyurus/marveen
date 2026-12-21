#!/usr/bin/env bash
prechecks="$(cd "$(dirname "$0")" && pwd)" || exit 0
python3 "$prechecks/kanban_audit_precheck.py"
