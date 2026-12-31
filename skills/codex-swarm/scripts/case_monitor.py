"""Trusted case receiver. Runs outside the worker, after the worker has exited.

Read a bounded sequence of facts only. Never load a snapshot, evaluate a case,
or accept a worker-supplied calls/fixture object. Windows uses the same parser
in its existing broker. On POSIX the host supplies the captured pipe on stdin.
"""
import hashlib
import json
import sys

HEADER = b'swarm-case-v2\n'
LIMIT = 256 * 1024
CALL_BYTES = 240 * 1024
FIXTURE = {'ValueError', 'KeyError', 'IndexError', 'TypeError', 'NameError'}


def collect(data):
    if len(data) > LIMIT or not data.startswith(HEADER) or not data.endswith(b'\n'):
        raise ValueError('incomplete case diagnostic')
    transcript, _, checksum = data[len(HEADER):-1].rpartition(b'\n')
    if hashlib.sha256(transcript + b'\n').hexdigest().encode('ascii') != checksum:
        raise ValueError('case diagnostic length or contents changed')
    *events, last = transcript.split(b'\n')
    calls = set()
    size = 0
    fault = False
    for line in events:
        event = json.loads(line.decode('ascii'))
        if event is None:
            fault = True  # A project exception escaped into the case. Never undo this.
        elif type(event) is str and ':' in event and event not in calls:
            size += len(json.dumps(event, ensure_ascii=True)) + 1
            if size > CALL_BYTES:
                return {'ok': False, 'error': 'case diagnostic limit exceeded'}
            calls.add(event)
        else:
            raise ValueError('invalid case event')
    end = json.loads(last.decode('ascii'))
    if not isinstance(end, list) or not end or type(end[0]) is not bool:
        raise ValueError('missing case completion')
    result = {'ok': end[0], 'calls': sorted(calls)}
    if len(end) == 1:
        return result
    if end[0] is False and len(end) == 2 and isinstance(end[1], str):
        return {'ok': False, 'error': end[1][:300]}
    if (end[0] is not False or len(end) != 3 or end[1] not in FIXTURE
            or type(end[2]) is not int or not 0 < end[2] <= 16384):
        raise ValueError('invalid case termination')
    if not fault:
        result['fixture'] = {'type': end[1], 'line': end[2]}
    return result


if __name__ == '__main__':
    print(json.dumps(collect(sys.stdin.buffer.read(LIMIT + 1)), ensure_ascii=True, separators=(',', ':')))
