"""Compare first receipts against a separate, predeclared channel contract.

Keep the launcher result as an independent veto. Do not replay or rewrite
messages when an older listener interprets a reply as another delivery.
"""


def compare_mail(messages, routes):
    issues = []
    if len(messages) != len(routes):
        issues.append('unexpected delivery count')
    ids = [m.get('id') for m in messages]
    if not all(ids) or len(set(ids)) != len(ids):
        issues.append('missing or duplicate message id')
    by_route = {}
    for i, rule in enumerate(routes):
        candidates = [m for m in messages if m.get('from') == rule['sender']
                      and m.get('to') == rule['recipient']]
        if len(candidates) != 1:
            issues.append(f'route {i} missing or repeated')
            continue
        m = by_route[i] = candidates[0]
        if m.get('status') != 'handled' or not (m.get('reply') or '').strip():
            issues.append(f'route {i} unconfirmed')
        if 'reply' in rule and m.get('reply') != rule['reply']:
            issues.append(f'route {i} reply mismatch')
        if 'body' in rule and m.get('body') != rule['body']:
            issues.append(f'route {i} body mismatch')
        if 'forward' in rule:
            parent = by_route.get(rule['forward'])
            if (not parent or parent is m or parent.get('to') != m.get('from')
                    or m.get('parentId') != parent.get('id') or m.get('body') != parent.get('reply')):
                issues.append(f'route {i} unbound forward')
    if len({m.get('id') for m in by_route.values()}) != len(messages):
        issues.append('unassigned message')
    return issues


def assess(specs, snapshots, results):
    """Audit named listeners separately. Always retain every failing control."""
    if not specs or (set(snapshots) | set(results)) - set(specs):
        raise ValueError('unexpected channel set')
    report = {}
    for name, spec in specs.items():
        issues = report[name] = []
        if results.get(name) is not True:
            issues.append('live check failed or absent')
        s = snapshots.get(name)
        if not s:
            issues.append('missing first state')
            continue
        if s.get('engineBuild') != spec['build']:
            issues.append('build mismatch')
        if 'channel' in spec:
            identity = s.get('runtime') or {}
            if (identity.get('channel') != spec['channel'] or identity.get('engineBuild') != spec['build']
                    or not identity.get('coreId') or not s.get('experimentalApi')
                    or s.get('executionIdentity') != identity or s.get('panelIdentity') != identity):
                issues.append('wrong runtime')
        tasks = s.get('tasks') or []
        if (sorted(t['id'] for t in tasks) != sorted(spec['members'])
                or any(not t.get('thread') or not t.get('turn') or t.get('status') != 'done' for t in tasks)):
            issues.append('missing or unfinished member')
        if s.get('unsent') or s.get('pendingProgress'):
            issues.append('unfinished requests')
        issues.extend(compare_mail(s.get('messages', []), spec['routes']))
    return report
