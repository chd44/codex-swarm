"""Independent gate. No product imports, eval, assert or reliance on Python debug mode."""
from timing import check_operations, clocks
import hashlib
import json
import math
import sys
from pathlib import Path


def require(value, reason):
    if not value:
        raise ValueError(reason)


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load(path):
    def unique(pairs):
        obj = dict(pairs)
        require(len(obj) == len(pairs), 'duplicate JSON field')
        return obj
    return json.loads(path.read_text(), object_pairs_hook=unique)


def seal(root):
    index = load(root / 'sealed.json')
    for name, expected in index['files'].items():
        p = root / name
        require(p.resolve().is_relative_to(root.resolve()) and sha(p) == expected, 'seal mismatch '+name)
    return index


def usage(state):
    u = state.get('usage') or {}
    row = u.get('total', {})
    cost = row.get('credits')
    complete = (u.get('missing') == 0 and not u.get('legacy') and row.get('unpricedTokens') == 0
                and row.get('totalTokens', 0) > 0 and type(cost) in (float, int)
                and math.isfinite(cost) and cost > 0 and
                sum(m['totalTokens'] for m in u.get('members', [])) == row['totalTokens'])
    return cost, complete


def communication(state, routes):
    issues, spans = [], {}
    messages = state.get('messages', [])
    tasks = {t['id']: t for t in state['tasks']}
    if len(messages) != len(routes) or len({m['id'] for m in messages}) != len(messages):
        issues.append('envelope count or ID')
    if len({(m.get('dispatchId'),m['to']) for m in messages}) != len(messages):
        issues.append('duplicate dispatch')
    for route in routes:
        a,b = route['pair']
        ms = [m for m in messages if (m['from'],m['to']) == (a,b)]
        if len(ms) != 1:
            issues.append('missing or repeated route '+a+'>'+b)
            continue
        m = ms[0]
        valid = (m.get('status') == 'handled' and m.get('reply','').strip() and not m.get('inline')
                 and m.get('turn') and m.get('dispatchId') and m.get('issuedTurn')
                 and not m.get('sourceTurn') and not m.get('stopRequested')
                 and m.get('chain') and m.get('id') and m.get('thread'))
        parent = route.get('parent')
        if parent:
            p = next((v for v in messages if v['id']==m.get('parentId')),None)
            valid = (valid and p and p['from']==parent and p['to']==a and p['turn']==m['issuedTurn']
                     and p['chain']==m['chain'] and p['depth']+1==m['depth']
                     and p['reply']==m['body'] and m.get('automaticCopy') is True
                     and p['ended']<=m['requestedAt'])
        else:
            valid = (valid and m['body']==route['body'] and m['issuedTurn']==tasks.get(a,{}).get('turn')
                     and m.get('depth')==1 and not m.get('parentId'))
        start,end = m.get('deliveredAt'),m.get('ended')
        valid = valid and start and end and m['requestedAt']<=start<=end
        if valid:
            spans[a+'>'+b]=(start,end)
        if not valid:
            issues.append('attribution or timing '+a+'>'+b)
    observed=check_operations(state)
    issues.extend('operation '+name for name,row in observed.items() if not row['pass'])
    return issues, spans


def evaluate(state, key, proof):
    issues, spans = communication(state,key['routes'])
    supplied=key.get('operations',[])
    if supplied and key.get('managed') and not state.get('operationGrants'):
        issues.append('missing managed operation')
    if clocks(state)!=supplied:
        issues.append('operation contract drift')
    for route in key['routes']:
        if 'command' in route or 'delayMs' in route:
            issues.append('duplicate operation authority')
    for group in key.get('overlap',[]):
        if not all(k in spans for k in group) or max(spans[k][0] for k in group)>=min(spans[k][1] for k in group):
            issues.append('missing overlap')
    tasks = {t['id']:t for t in state['tasks']}
    released = bool(state.get('planner',{}).get('status')=='done' and tasks and
                    all(t['status']=='done' for t in tasks.values()) and
                    all(tasks.get(v,{}).get('verdict',{}).get('kind')=='pass' for v in key['reviews']))
    if not released:
        issues.append('not accepted')
    if len(tasks)!=len(state['tasks']) or set(tasks)!=set(key['roster']):
        issues.append('roster mismatch')
    for i,(model,effort,deps) in key['roster'].items():
        t=tasks.get(i,{})
        if not (t.get('turn') and t.get('thread') and t.get('effectiveModel')==model and t.get('effort')==effort
                and sorted(t.get('dependencies',[]))==sorted(deps)):
            issues.append('identity or dependencies '+i)
        if i in key['reviews']:
            v=t.get('verdict',{})
            if (t.get('assignment')!='verifier' or v.get('turn')!=t.get('turn') or not v.get('evidence')
                or any(x.get('kind')!='pass' for x in v.get('evidence',[]))):
                issues.append('review evidence '+i)
            if key.get('typed') and not t.get('checkEvidence',{}).get('discovery',{}).get('questions'):
                issues.append('missing independent registration '+i)
    if state.get('paused') or state.get('pendingProgress') or state.get('unsent') or state.get('turnsUsed',0)>key['budget']:
        issues.append('pause, queue or budget')
    cost,complete=usage(state)
    if not complete:
        issues.append('missing usage')
    checks=proof['checks']
    require(bool(checks) and list(checks)==key['rubric'] and all(type(v) is bool for v in checks.values()),'incomplete rubric')
    if not all(checks.values()):
        issues.append('content')
    if proof.get('semantic') is not True:
        issues.append('semantic')
    if proof.get('mechanical') is not True:
        issues.append('execution evidence')
    if proof.get('interventions')!=0 or proof.get('requiredAuthorization')!=0:
        issues.append('intervention or permission')
    if proof.get('integrity') is not True:
        issues.append('runtime identity or input change')
    incorrect=any(x not in ['missing usage','missing overlap','intervention or permission'] for x in issues)
    return dict(released=released,issues=issues,strict=not issues,falseRelease=released and incorrect,
                needsHandling=bool(set(issues)-{'missing overlap','missing usage'}),
                points=sum(checks.values()),possible=len(checks),credits=cost,priced=complete)


def proof_source(d,index,root):
    files=[d/'key.json',d/'goal.txt']
    if load(d/'key.json').get('typed'):
        files.extend(d/name for name in ('contract.json','plan.json','mail.json'))
    return all(str(f.relative_to(root)) in index['files'] for f in files)


def gate(root):
    index=seal(root)
    require(index['judge']==sha(Path(__file__)), 'judge drift')
    require(index['timer']==sha(Path(__file__).with_name('timing.py')),'clock drift')
    require(index['build']==112, 'use the original frozen judge for historical executions')
    cases=index['cases']
    require(len(cases)==len(set(cases))==6,'need six distinct cases')
    seen_ids=set()
    require(len({sha(root/name/'goal.txt') for name in cases})==6,'duplicate goal')
    for i,name in enumerate(cases):
        d=root/name
        receipt=load(d/'first.json')
        require(receipt['case']==name and receipt['round']==i//3+1 and receipt['attempt']==1,'not first run')
        require(receipt['seal']==sha(root/'sealed.json') and receipt['core']==index['core'],'wrong source')
        require(receipt['pid']>0 and receipt['seconds']>0 and receipt['run'] not in seen_ids,'invalid run')
        seen_ids.add(receipt['run'])
        require(receipt['settled'] is True,'incomplete observation')
        runtime=load(d/'runtime.json')
        require(runtime['build']==index['build'] and runtime['core']==index['core'] and runtime['run']==receipt['run'],'process mismatch')
        store=d/'arena'/'work'/'codex-swarm'
        runs=[file for channel in ('.test','.development','.release') for file in (store/channel).glob('*/state.json')]
        require(len(runs)==1 and not list(store.glob('*/state.json')),'duplicate execution')
        require(runs[0].parent.name==receipt['run'],'unverified run')
        state=load(d/'final.json')
        require(state.get('runtime',{}).get('coreId')==index['core'] and state['runtime'].get('engineBuild')==index['build'] and '.'+state['runtime'].get('channel','')==runs[0].parent.parent.name,'runtime mismatch')
        require(state['goal']==(d/'goal.txt').read_text().strip(),'wrong goal')
        require(load(d/'start.json')['seal']==receipt['seal'],'changed inputs')
        key=load(d/'key.json')
        require(clocks(state)==key.get('operations',[]),'wrong timing contract')
        grant=d/'grants.json'
        if key.get('operations'):
            require(grant.is_file() and str(grant.relative_to(root)) in index['files'] and
                    load(grant)==state.get('operationGrants'),'unmanaged or changed operation')
        require(proof_source(d,index,root), 'unsealed input')
        require(receipt['state']==sha(d/'final.json') and state['coreId']==index['core'],'wrong engine or snapshot')
        require(state['ledger']['summary']['state']=='passed','open event gate')
        require(sha(d/'start.json')==receipt['start'] and load(d/'start.json')['attempt']==1,'wrong attempt')
        require(str(d.relative_to(root) / 'key.json') in index['files'],'missing rubric seal')
        proof=load(d/'proof.json')
        require(proof['state']==receipt['state'],'proof mismatch')
        outcome=evaluate(state,load(d/'key.json'),proof)
        require(outcome['strict'] and not outcome['falseRelease'] and not outcome['needsHandling'],name+' '+str(outcome['issues']))
    return True


if __name__=='__main__':
    gate(Path(sys.argv[1]))
    print('6/6')
