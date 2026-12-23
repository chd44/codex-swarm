from pathlib import Path
import subprocess as sp,json
from timing import check_operations
from qualification import require

def verify(engine):
    cases=[]
    for mail in (False,True):
        for duration,expected in [(None,False),(0,False),(999,False),(1000,True),(1001,True),(-1,False),('1000',False),(10**18,False)]:
            for change in ('none','wrong-turn','exit','narrow','missing','conflict','duplicate','inverted','unrelated','no-id'):
                rule=dict(group='conditions',member='actor',id='first',command='date',minimumMs=1000)
                if mail:rule.update(replyTo='sender')
                op=dict(operationId='operation',member='actor',command='date',turn='turn',mailId='m',dispatchId='d',start=20,end=2000,exitCode=0)
                if duration is not None:op.update(durationMs=duration)
                worker=dict(id='actor',status='done',turn='turn')
                envelope={'id':'m','from':'sender','to':'actor','status':'handled','turn':'turn','dispatchId':'d','started':5,'deliveredAt':5,'ended':2100,'reply':'response'}
                target=envelope if mail else worker
                ops=target['replyOperations' if mail else 'primaryOperations']=[op]
                if change=='wrong-turn':op.update(turn='other')
                if change=='exit':op.update(exitCode=1)
                if change=='narrow':op.update(end=21)
                if change=='missing':ops.clear()
                if change=='conflict':target.update(operationConflict=True)
                if change=='duplicate':ops.append(op.copy())
                if change=='inverted':op.update(end=1)
                if change=='unrelated':op.update(command='ls')
                if change=='no-id':op.pop('operationId')
                s=dict(tasks=[worker],messages=[envelope],acceptance={'conditions':[rule]},taskContract={'items':[rule]})
                cases.append((s,expected and change in ('none','narrow')))
        import copy
        for fault in ('valid','short','wrong-receipt','double','lost','wrong-clock','missing-ns','bad-order'):
            sample=copy.deepcopy(next(x for x,v in cases if v and bool(x['taskContract']['items'][0].get('replyTo'))==mail and x.get('operationGrants') is None))
            obj=sample['messages' if mail else 'tasks'][0]
            op=obj['replyOperations' if mail else 'primaryOperations'][0]
            if not mail:
                op.pop('mailId');op.pop('dispatchId');op['submittedAt']=2200
            op.update(clock='child-monotonic-v1',durationNs='1000000000')
            if fault=='short':op['durationNs']='999999999'
            if fault=='wrong-clock':op['clock']='different'
            if fault=='missing-ns':op.pop('durationNs')
            if fault=='bad-order':
                if mail:obj['ended']=100
                else:op['submittedAt']=100
            receipt=dict(op,id='first',status='completed',ok=True)
            if fault=='wrong-receipt':receipt['operationId']='another'
            sample.update(operationGrants={'commands':[{}]},operationLog=[receipt]*({'lost':0,'double':2}.get(fault,1)))
            cases.append((sample,fault=='valid'))
    module=(engine/'skills/codex-swarm/scripts/evidence-core.mjs').resolve().as_uri()
    program="import {operationChecks} from "+json.dumps(module)+";import {readFileSync} from 'node:fs';const rows=JSON.parse(readFileSync(0));console.log(JSON.stringify(rows.map(s=>operationChecks(s,{dependencies:['actor']})[0].kind==='pass')));"
    result=json.loads(sp.check_output(['node','--input-type=module','-e',program],input=json.dumps([s for s,_ in cases]),text=True))
    require(len(result)==len(cases),'lost tests')
    for (s,expect),actual in zip(cases,result):
        judged=check_operations(s)['first']['pass']
        require(actual==judged==expect, str((s,actual,judged,expect)))
    print(len(result),'cases, engine = judge = expected')
if __name__=='__main__':
    import sys
    verify(Path(sys.argv[1]))
