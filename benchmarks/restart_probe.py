"""Two interpreter lifetimes for synthetic checkpoint tests.

The case supplies a pure transition function. Only the scratch checkpoint
is passed between processes, never the foreground interpreter's state.
"""
from pathlib import Path
import json
import os
import subprocess
import sys
import tempfile


def run_phase(transition, directory, phase, events, initial):
    checkpoint = directory / 'checkpoint.json'
    if phase == 'save':
        if checkpoint.exists():
            raise ValueError('unexpected existing checkpoint')
        state = initial
    elif phase == 'resume':
        state = json.loads(checkpoint.read_text())
    else:
        raise ValueError('unknown phase')
    loaded = json.loads(json.dumps(state))
    for event in events:
        transition(state, event)
    temporary = directory / 'pending'
    temporary.write_text(json.dumps(state))
    temporary.replace(checkpoint)
    print(json.dumps(dict(pid=os.getpid(), loaded=loaded,
                          saved=json.loads(checkpoint.read_text()))))


def check_boundary(first, second):
    if not all(type(row.get('pid')) is int and row['pid'] > 0 for row in (first, second)):
        raise ValueError('missing process identity')
    if first['pid'] == second['pid']:
        raise ValueError('same process')
    if first['loaded'] == first['saved']:
        raise ValueError('unchanged checkpoint')
    if second['loaded'] != first['saved']:
        raise ValueError('state lost at restart')


def validate(first, second, expected_checkpoint, expected_final):
    check_boundary(first, second)
    if first['saved'] != expected_checkpoint:
        raise ValueError('wrong checkpoint')
    if second['saved'] != expected_final:
        raise ValueError('wrong final state')


def experiment(transition, initial, split):
    role = sys.argv[1]
    events = json.loads(Path('events.json').read_text())
    if not 0 < split < len(events):
        raise ValueError('need events on both sides of restart')
    if role in ('save', 'resume'):
        run_phase(transition, Path(sys.argv[2]), role,
                  events[:split] if role == 'save' else events[split:], initial)
        return
    if role not in ('alpha', 'beta', 'inspect'):
        raise ValueError('unexpected role')
    with tempfile.TemporaryDirectory(dir=os.environ['TMPDIR']) as scratch:
        def launch(phase):
            output = subprocess.check_output(
                [sys.executable, '-I', '-B', __file__, phase, scratch], timeout=15)
            return json.loads(output)
        first = launch('save')
        second = launch('resume')
        check_boundary(first, second)
        print(json.dumps(dict(first=first, second=second)))
