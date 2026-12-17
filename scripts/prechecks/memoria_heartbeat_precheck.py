#!/usr/bin/env python3
"""PRECHECKSZURO1004 -- preCheck for the memoria-heartbeat scheduled task.

The round reviews "what happened since the previous round" in the MAIN
agent's session. Measured on one install over 72 h (232 rounds): every round
that wrote a memory or a skill had either main-session tool calls or an
inbound message in its window; 131 rounds had neither and all 131 ended
"quiet". So: nothing happened since the last closing stamp -> nothing to
review. Only an EMPTY window counts: some productive rounds followed just 1-3
tool calls, so "little work" is not a safe signal.

The wrapper selects the main agent's CLI. Claude Code uses the candidate
config roots under ~/.claude, .channels-config and MAIN_AGENT_CONFIG_DIR.
Codex matches each session's working directory. Antigravity uses the CLI's
last conversation for this project's working directory.

Contract (schedule-runner.ts runPreCheck): stdout "SKIP" skips the LLM round,
anything else (or a non-zero exit, a crash, a timeout) runs it. This script
FAILS OPEN: every error path prints nothing and exits 0, so the round runs.

Modes (file MODE_PATH, one word; absent = DEFAULT_MODE, unknown = shadow):
  shadow  never prints SKIP; only logs what it would have done.
  live    prints SKIP when the window is empty.
Every decision is logged as one JSON line to LOG_PATH, in both modes.

Safety net: if the last stamp is older than MAX_SILENCE_S, the round runs
regardless (a stamp that stopped being written must not silence the task).
A stamp later than now + FUTURE_TOLERANCE_S is an error state (a clock jump, a
restored snapshot, a stamp written in milliseconds): the activity window
[last, now] would be empty by construction and MAX_SILENCE_S could never fire,
so the round runs and the log says 'future-stamp'.
A window in which no candidate transcript gained a single row after the stamp
was not seen (in a live transcript the round that wrote the stamp keeps writing
after it): the round runs and the log says 'no-fresh-transcript'. A row counts
as fresh when its timestamp, cut to whole seconds, is later than the stamp; a
row in the stamp's own second does not. A stamp ahead of the clock that wrote
the rows (within FUTURE_TOLERANCE_S) therefore usually runs the round too: an
extra round, never a missed one.
A SKIP is printed only after its decision line was appended to LOG_PATH; if the
append raises, the round runs.

Paths are overridable by environment variables for the tests only.
"""
import glob
import json
import os
import re
import sys
import time
from datetime import datetime, timezone

ROOT = os.environ.get('MHP_ROOT') or os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
STATE_PATH = os.environ.get('MHP_STATE_PATH', f'{ROOT}/store/memoria-heartbeat-state.json')
LOG_PATH = os.environ.get('MHP_LOG_PATH', f'{ROOT}/store/precheck/memoria-heartbeat.jsonl')
MODE_PATH = os.environ.get('MHP_MODE_PATH', f'{ROOT}/store/precheck/memoria-heartbeat.mode')
MAX_SILENCE_S = 4 * 3600
# How far ahead of the clock a stamp may be before it counts as broken: room for
# ordinary clock skew, far below any real gap between two rounds.
FUTURE_TOLERANCE_S = 300
# The mode when MODE_PATH is absent or holds anything else. A release decision:
# 'shadow' logs only and never skips; 'live' skips an empty window. 'live' since
# the 24 h shadow measurement on the reference install (2026-10-05): after every
# would-skip decision whose round the runner fired, the round ended quiet. An
# owner opts out with the single word 'shadow' in MODE_PATH.
DEFAULT_MODE = 'live'
STAMP_FILE_NAME = 'memoria-heartbeat-state.json'


def project_dir_name(root):
    """Claude Code's projects-folder name for a cwd: every character that is not
    a letter, a digit or '-' becomes '-', with no collapsing."""
    return re.sub(r'[^A-Za-z0-9-]', '-', root)


def env_file_value(key):
    try:
        with open(os.path.join(ROOT, '.env'), encoding='utf-8') as fh:
            for line in fh:
                if line.startswith(f'{key}='):
                    return line.split('=', 1)[1].strip().strip('"').strip("'")
    except OSError:
        pass
    return ''


def transcript_dirs():
    """Every folder that may hold the main agent's transcripts (see the docstring)."""
    override = os.environ.get('MHP_TRANSCRIPT_DIR')
    if override:
        return [override]
    roots = [os.path.expanduser('~/.claude'), os.path.join(ROOT, '.channels-config')]
    extra = os.environ.get('MAIN_AGENT_CONFIG_DIR') or env_file_value('MAIN_AGENT_CONFIG_DIR')
    if extra:
        roots.append(os.path.expanduser(extra))
    name = project_dir_name(ROOT)
    dirs, seen = [], set()
    for r in roots:
        d = os.path.join(r, 'projects', name)
        # A config root's projects/ is often a symlink to ~/.claude/projects:
        # the same folder must be read once, or every row counts twice.
        real = os.path.realpath(d)
        if os.path.isdir(d) and real not in seen:
            seen.add(real)
            dirs.append(d)
    return dirs


def parse_ts(value):
    return datetime.strptime(value[:19], '%Y-%m-%dT%H:%M:%S').replace(tzinfo=timezone.utc).timestamp()


def read_mode():
    try:
        with open(MODE_PATH, encoding='utf-8') as fh:
            mode = fh.read().strip()
    except FileNotFoundError:
        return DEFAULT_MODE
    # A file that is there but unreadable is somebody's choice, mistyped: take
    # the side that never skips, so a garbled opt-out cannot turn skipping on.
    return mode if mode in ('shadow', 'live') else 'shadow'


def user_text(content):
    if isinstance(content, str):
        return content
    return ' '.join(x.get('text', '') for x in (content or []) if isinstance(x, dict) and x.get('type') == 'text')


def alternate_transcript_paths(provider):
    if provider == 'codex':
        home = os.environ.get('CODEX_HOME') or env_file_value('CODEX_HOME') or os.path.expanduser('~/.codex')
        return glob.glob(os.path.join(home, 'sessions', '*', '*', '*', 'rollout-*.jsonl'))
    home = os.path.expanduser('~/.gemini/antigravity-cli')
    with open(os.path.join(home, 'cache', 'last_conversations.json'), encoding='utf-8') as stream:
        conversations = json.load(stream)
    conversation = conversations.get(ROOT) or conversations.get(os.path.realpath(ROOT))
    if not isinstance(conversation, str) or not re.fullmatch(r'[a-zA-Z0-9_-]+', conversation):
        raise ValueError('no Antigravity conversation for the main agent')
    return [os.path.join(home, 'brain', conversation, '.system_generated', 'logs', 'transcript.jsonl')]


def count_alt_row(provider, row, counts):
    kind = row.get('type')
    prompt = ''
    tools = []
    if provider == 'codex':
        payload = row.get('payload') or {}
        if kind == 'event_msg' and payload.get('type') == 'user_message':
            prompt = payload.get('message') or ''
        if kind == 'response_item' and payload.get('type') in ('function_call', 'custom_tool_call', 'web_search_call'):
            tools = [payload]
    else:
        if kind == 'USER_INPUT':
            prompt = row.get('content') or ''
            request = re.search(r'<USER_REQUEST>\s*([\s\S]*?)\s*</USER_REQUEST>', prompt)
            if request:
                prompt = request.group(1)
        if kind == 'PLANNER_RESPONSE':
            tools = row.get('tool_calls') or []
    counts['tool_uses'] += sum(STAMP_FILE_NAME not in json.dumps(tool) for tool in tools)
    text = prompt.lstrip()
    if text.startswith(('[Inbox]', '<channel')):
        counts['inbox'] += 1
    elif text and not text.startswith(('SCHEDULED TASK NOTICE', '<scheduled-task', '<environment_context', '<system-reminder')):
        counts['prompts'] += 1


def count_alternate_activity(provider, since, counts):
    for path in alternate_transcript_paths(provider):
        if os.path.islink(path) or os.path.getmtime(path) < since:
            continue
        with open(path, encoding='utf-8', errors='replace') as stream:
            if provider == 'codex':
                first = json.loads(stream.readline())
                cwd = (first.get('payload') or {}).get('cwd')
                if first.get('type') != 'session_meta' or not cwd or os.path.realpath(cwd) != os.path.realpath(ROOT):
                    continue
            counts['files'] += 1
            for line in stream:
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                ts = row.get('created_at') or row.get('timestamp')
                if not ts or parse_ts(ts) <= since:
                    continue
                counts['fresh_rows'] += 1
                count_alt_row(provider, row, counts)
    return counts


def count_activity(since):
    """Main-session work after `since`: tool calls (the stamp itself excluded),
    [Inbox] nudges, and direct (non-scheduled, non-meta) user prompts."""
    counts = {'tool_uses': 0, 'inbox': 0, 'prompts': 0, 'files': 0, 'fresh_rows': 0}
    provider = os.environ.get('MHP_CLI_TYPE') or 'claude'
    if provider in ('codex', 'agy'):
        return count_alternate_activity(provider, since, counts)
    paths = [p for d in transcript_dirs() for p in glob.glob(os.path.join(d, '*.jsonl'))]
    if not paths:
        raise FileNotFoundError('no main-agent transcript folder found')
    for path in paths:
        if os.path.getmtime(path) < since:
            continue
        counts['files'] += 1
        with open(path, encoding='utf-8', errors='replace') as fh:
            for line in fh:
                # Cheap pre-filter: only rows newer than the stamp matter.
                try:
                    row = json.loads(line)
                except ValueError:
                    continue
                ts = row.get('timestamp')
                if not ts or parse_ts(ts) <= since:
                    continue
                counts['fresh_rows'] += 1
                kind = row.get('type')
                content = (row.get('message') or {}).get('content')
                if kind == 'assistant':
                    for block in content or []:
                        if isinstance(block, dict) and block.get('type') == 'tool_use':
                            if STAMP_FILE_NAME in json.dumps(block.get('input')):
                                continue
                            counts['tool_uses'] += 1
                elif kind == 'user' and not row.get('isMeta'):
                    if isinstance(content, list) and any(
                            isinstance(x, dict) and x.get('type') == 'tool_result' for x in content):
                        continue
                    text = user_text(content).lstrip()
                    if text.startswith('[Inbox]') or text.startswith('<channel'):
                        counts['inbox'] += 1
                    elif text and not text.startswith('SCHEDULED TASK NOTICE') and not text.startswith('<'):
                        counts['prompts'] += 1
    return counts


def log(entry):
    os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
    with open(LOG_PATH, 'a', encoding='utf-8') as fh:
        fh.write(json.dumps(entry) + '\n')


def decide(now):
    """Returns (would_skip, entry) -- entry is the log line."""
    entry = {'ts': datetime.fromtimestamp(now, timezone.utc).isoformat(timespec='seconds')}
    with open(STATE_PATH, encoding='utf-8') as fh:
        last = int(json.load(fh)['last_run_at'])
    entry['last_run_at'] = last
    entry['silence_s'] = int(now - last)
    if last > now + FUTURE_TOLERANCE_S:
        entry['reason'] = 'future-stamp'
        return False, entry
    if now - last > MAX_SILENCE_S:
        entry['reason'] = 'max-silence'
        return False, entry
    counts = count_activity(last)
    entry.update(counts)
    if counts['fresh_rows'] == 0:
        # Nothing was written after the stamp in any candidate folder, not even
        # the round that wrote it: this folder is not the live session's, so
        # the window was not seen. (Covers files == 0 and a touched old file.)
        entry['reason'] = 'no-fresh-transcript'
        return False, entry
    empty = counts['tool_uses'] == 0 and counts['inbox'] == 0 and counts['prompts'] == 0
    entry['reason'] = 'empty-window' if empty else 'activity'
    return empty, entry


def main():
    now = time.time()
    mode = read_mode()
    try:
        would_skip, entry = decide(now)
    except Exception as err:  # fail open: the round runs
        try:
            log({'ts': datetime.fromtimestamp(now, timezone.utc).isoformat(timespec='seconds'),
                 'mode': mode, 'would_skip': False, 'skipped': False, 'error': f'{type(err).__name__}: {err}'})
        except Exception:
            pass
        return 0
    skipped = would_skip and mode == 'live'
    entry.update({'mode': mode, 'would_skip': would_skip, 'skipped': skipped})
    try:
        log(entry)
    except Exception as err:
        # An unlogged SKIP would be a missed round nobody can account for. Say
        # why on stderr (stdout stays empty: that is the run-the-round answer).
        print(f'precheck: log append failed: {type(err).__name__}: {err}', file=sys.stderr)
        return 0
    if skipped:
        print('SKIP')
    return 0


if __name__ == '__main__':
    sys.exit(main())
