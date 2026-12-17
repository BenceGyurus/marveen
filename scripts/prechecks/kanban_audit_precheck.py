#!/usr/bin/env python3
"""Bypass a Kanban audit only if the existing board is empty."""
import json
from pathlib import Path
import sqlite3


def has_reviewable_cards(root):
    store = root / 'store'
    with (store / 'kanban-audit-state.json').open(encoding='utf-8') as stream:
        previous = json.load(stream).get('last_audit_at')
    if not isinstance(previous, (int, float)) or previous <= 0:
        return True
    with sqlite3.connect((store / 'claudeclaw.db').as_uri() + '?mode=ro', uri=True, timeout=1) as db:
        return db.execute('SELECT 1 FROM kanban_cards WHERE archived_at IS NULL LIMIT 1').fetchone() is not None


if __name__ == '__main__':
    try:
        if not has_reviewable_cards(Path(__file__).resolve().parents[2]):
            print('SKIP')
    except (OSError, sqlite3.Error, ValueError, AttributeError):
        pass
