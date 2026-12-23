"""Independent evidence checks. Compare execution duration, never notification gaps."""
def natural(n):
    return type(n) is int and 0 <= n <= 9007199254740991


def clocks(state):
    items=(state.get('taskContract') or {}).get('items',[])
    return [r for r in items if r.get('group')=='conditions' and r.get('command')]


def check_operations(state):
    tasks={t['id']:t for t in state['tasks']}
    results={}
    rules=clocks(state)
    for rule in rules:
        owner=rule['member']
        sender=rule.get('replyTo')
        obj=tasks.get(owner,{})
        if sender:
            matches=[m for m in state.get('messages',[]) if m['from']==sender and m['to']==owner and m['status']!='superseded']
            obj=matches[0] if len(matches)==1 else {}
        eligible=bool(obj.get('turn') and not obj.get('operationConflict'))
        if sender:
            eligible=eligible and obj.get('status')=='handled' and not obj.get('inline') and not obj.get('stopRequested') and bool(
                obj.get('id') and obj.get('dispatchId') and obj.get('reply','').strip() and obj.get('deliveredAt')) and all(
                natural(obj.get(k)) for k in ('started','deliveredAt','ended'))
        else:
            eligible=eligible and obj.get('status')=='done'
        def linked(op):
            if not (op.get('turn')==obj['turn'] and natural(op.get('start')) and natural(op.get('end')) and op['start']<=op['end']):
                return False
            if sender:
                return (op.get('mailId')==obj['id'] and op.get('dispatchId')==obj['dispatchId'] and
                        obj['started']<=op['start'] and op['end']<=obj['ended'] and type(op.get('exitCode')) is int)
            return op.get('member')==owner
        operations=[op for op in obj.get('replyOperations' if sender else 'primaryOperations',[]) if eligible and linked(op)]
        def select(command):
            rows=[op for op in operations if op.get('command')==command]
            if len(rows)==1 and rows[0].get('operationId') and type(rows[0].get('exitCode')) is int and rows[0]['exitCode']==0:
                if not sender or rows[0]['start']>=obj['deliveredAt']:
                    return rows[0]
        op=select(rule['command'])
        threshold=rule.get('minimumMs')
        measured=op.get('durationMs') if op else None
        ok=op is not None and ('minimumMs' not in rule or natural(threshold) and threshold>0 and natural(measured) and measured>=threshold)
        if ok and 'operationGrants' in state:
            receipt=[r for r in state.get('operationLog',[]) if r.get('id')==rule['id'] or r.get('operationId')==op['operationId']]
            ns=op.get('durationNs')
            ok=(len(receipt)==1 and receipt[0].get('status')=='completed' and receipt[0].get('ok') is True and
                receipt[0].get('id')==rule['id'] and receipt[0].get('member')==owner and
                op.get('clock')=='child-monotonic-v1' and isinstance(ns,str) and ns.isascii() and ns.isdigit() and len(ns)<=15 and
                natural(measured) and int(ns)//1000000==measured and
                all(receipt[0].get(k)==op.get(k) for k in ('command','member','turn','mailId','dispatchId','operationId',
                   'start','end','durationMs','durationNs','clock','exitCode')) and
                (bool(sender) or natural(op.get('submittedAt')) and op['end']<=op['submittedAt']))
        if ok and rule.get('after'):
            prior=[r for r in rules if r['id']==rule['after'] and r['member']==owner and r.get('replyTo')==sender]
            prev=select(prior[0]['command']) if len(prior)==1 else None
            ok=bool(prev and prev['end']<op['start'])
        results[rule['id']]={'pass':ok,'actor':owner,'source':sender,'minimumMs':threshold,'durationMs':measured}
    return results
