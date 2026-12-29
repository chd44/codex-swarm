"""Native CLI and saved-data checks. Uses local synthetic traces, never a browser or a model."""
from pathlib import Path
import json,subprocess,tempfile,os,sys,uuid,datetime,hashlib
root=Path(__file__).resolve().parents[2]
ROOT=root/'work'
(ROOT/'work').mkdir(parents=True,exist_ok=True)
(ROOT/'evidence').mkdir(parents=True,exist_ok=True)
CLI=root/'scripts/swarm.py'
results=[]
def case(ids,name,fn):
    try:fn();status='pass';err=''
    except Exception as e:status='fail';err=str(e) or type(e).__name__
    results.append(dict(ids=ids,name=name,status=status,error=err[:170]))
    print(status,ids,name,err[:120])
def check(b,msg='invalid state'):
    if not b:raise AssertionError(msg)
with tempfile.TemporaryDirectory(dir=ROOT/'work') as tmp:
    home=Path(tmp)
    owner=str(uuid.uuid4())
    env=dict(PATH=os.environ['PATH'],HOME=tmp,TMPDIR=tmp,CODEX_HOME=tmp,LANG='en_US.UTF-8',PYTHONDONTWRITEBYTECODE='1',GIT_CONFIG_NOSYSTEM='1',GIT_CONFIG_GLOBAL='/dev/null')
    def cli(*args,thread=owner,ok=True):
        p=subprocess.run([sys.executable,'-IB',CLI,'--workspace',tmp,*args],cwd=tmp,env={**env,'CODEX_THREAD_ID':thread},text=True,capture_output=True,timeout=12)
        check((p.returncode==0)==ok,'exit '+str(p.returncode)+' '+p.stderr[:110])
        return json.loads(p.stdout) if ok else p.stderr
    def plan():
        f=home/'plan.json'
        f.write_text(json.dumps({'goal':'sum','parallelLimit':2,'turnBudget':3,'maxReworks':0,'tasks':[dict(id='a',title='a',instruction='compute',dependencies=[])]}))
        return Path(cli('--plan',f)['run'])
    def invoke(op,thread=owner,ok=True,**kw):
        return cli('--run',run,'--command',json.dumps(dict(op=op,id='a',**kw)),thread=thread,ok=ok)
    def saved():return json.loads((run/'state.json').read_text())
    def stamp():return (run/'state.json').read_bytes()
    def start():
        s=saved()['state']
        check(s['parallelLimit']==2 and s['turnBudget']==3 and s['maxReworks']==0)
        check(s['owner']==owner and not (run/'session.json').exists())
    run=plan()
    case('207,625','计划的限制与聊天绑定先落盘，不启动后台',start)
    def invalid_count():
        spec=json.loads((home/'plan.json').read_text())
        bad=home/'bad.json'
        for n in [-1,True,0.2,2**53]:
            bad.write_text(json.dumps(dict(spec,maxReworks=n)));cli('--plan',bad,ok=False)
    case('210','计划中的返工次数须为安全非负整数',invalid_count)
    def routes():
        for args,want in [([], 'direct'),(['--needs-review'],'swarm'),(['--write','--shared-core'],'independent'),(['--parallel-units','3','--heavy-units','2'],'swarm')]:
            check(cli('--explain-route',*args)['selected']==want)
        check(len(cli('--history')['runs'])==1)
    case('655,656','三档选择只作预览，不按目标文本扩大权限',routes)
    def conflict():
        for arg in ['--history','--chat-status','--diagnose']:
            cli(arg,'--strategy','swarm',ok=False)
        cli('--status',run,'--turn-budget','1',ok=False)
        cli('--run',run,'--write',ok=False)
    case('655,657','拒绝用只读查询偷偷携带新派工参数',conflict)
    def duplicate():
        old=stamp()
        cli('--run',run,'--command','{"op":"list","op":"pause","value":true}',ok=False)
        check(stamp()==old,'duplicate command persisted')
    case('120,659','重复字段的操作必须在写入前拒绝',duplicate)
    invoke('pause',value=False)
    lease=invoke('assign')
    def no_double():
        before=stamp()
        invoke('assign',ok=False)
        check(stamp()==before)
        check(saved()['state']['turnsUsed']==1)
        check(lease['tool']=='spawn_agent')
    case('471,486,994,997','重复派工和进程重启不重复计费或发令',no_double)
    today=datetime.date.today().strftime('%Y/%m/%d')
    d=home/'sessions'/today;d.mkdir(parents=True)
    child=str(uuid.uuid4())
    f=d/('rollout-synthetic-'+child+'.jsonl')
    def record(payload,typ='event_msg'):
        return json.dumps(dict(timestamp='2026-12-27T12:01:02+00:00',type=typ,payload=payload))+'\n'
    def setup(parent):
        f.write_text(record(dict(id=child,parent_thread_id=parent,agent_path='/root/a'),'session_meta')+
                     record(dict(type='task_started',turn_id='one')))
    def reject():
        setup('different')
        before=stamp()
        invoke('join',thread=child,nonce=lease['nonce'],ok=False)
        check(stamp()==before)
    case('482,643','错误父线程与过期登记无法夺取派工',reject)
    setup(owner)
    invoke('join',thread=child,nonce=lease['nonce'])
    def wrong():
        before=stamp();invoke('stop',thread='alien',ok=False)
        check(stamp()==before)
    case('175,637','其他会话无法控制成员',wrong)
    note=invoke('send',text='question')
    m=json.loads(note['args']['message'])
    def recovery():
        confirm=saved()['state']
        check(confirm['messages'][0]['status']=='queued' and confirm['turnsUsed']==1)
        invoke('ack',thread=child,mailId=m['mailId'],body='different',text='a',ok=False)
        check(saved()['state']['messages'][0]['status']=='queued')
        invoke('ack',thread=child,mailId=m['mailId'],body=m['body'],text='a')
        invoke('ack',thread=child,mailId=m['mailId'],body=m['body'],text='duplicate',ok=False)
        check(saved()['state']['messages'][0]['reply']=='a')
    case('280,670,671,998','重开真实 CLI 后保留待确认信件，不自动重发；正确回执只能收一次',recovery)
    invoke('deliver',thread=child,text='42')
    raw=record(dict(type='task_complete',turn_id='one'))
    with f.open('a') as stream:stream.write(raw[:-1])
    check(cli('--run',run)['tasks'][0]['status']=='running')
    with f.open('a') as stream:stream.write('\n')
    def readonly():
        before=stamp();cli('--status',run);check(stamp()==before,'status consumed event')
    case('647,648,1018','离线 --status 不推进事件游标和写盘',readonly)
    def completed():
        state=cli('--run',run)
        check(state['tasks'][0]['status']=='done' and state['tasks'][0]['result']=='42')
        check(state['viewOnly'] and child not in json.dumps(state) and owner not in json.dumps(state))
        check(cli('--run',run)['version']==state['version'])
        check(state['open_replay']==state['open_board'] and state['native_board'].endswith('.swarmboard)'))
        check(len(list(run.glob('*.html')))==1)
        check(cli('--chat-status')['open_board']==state['open_replay'])
    case('490,970,995','半行不结算，完整结束记录只入账一次，界面不含线程编号',completed)
    def truncated():
        before=stamp();f.write_text('')
        cli('--run',run,ok=False);check(stamp()==before)
    case('993,1017','日志截断后禁止覆盖原有状态',truncated)
    channel=json.loads((root/'skills/codex-swarm/package.json').read_text())['runtimeChannel']
    check(channel in ('development','release'))
    legacy=home/'work/codex-swarm'/('.'+channel)/'20261228-010101-aabbcc'
    legacy.mkdir(parents=True,mode=0o700)
    text=json.dumps(dict(cwd=tmp,mode='read-only',tasks=[dict(id='gate',checkKind='independent',status='done',verdict={'kind':'pass','turn':'old'},turn='now')],unsent=[{'error':'missing'}]))
    path=legacy/'state.json';path.write_text(text)
    def old():
        s=cli('--status',legacy)
        check(s['reviews']['gate']['stage']=='blocked' and s['unsent'][0]['error']=='missing')
        check(path.read_text()==text)
    case('209,211,651,652','旧记录可读且旧轮次通过结论会被驳回',old)
    def old_execute():
        cli('--run',legacy,'--command','{"op":"list"}',ok=False)
        check(path.read_text()==text and not (legacy/'chat.lock').exists())
        check(any(x['id']==legacy.name for x in cli('--history')['runs']))
    case('640,643,653','旧任务可列出，不能接管或续跑',old_execute)
    def symlink():
        link=home/'alias';link.symlink_to(legacy,target_is_directory=True)
        cli('--status',link,ok=False)
        (home/'filedir').mkdir();(home/'filedir/state.json').symlink_to(path)
        cli('--status',home/'filedir',ok=False)
    case('640,650','读取旧状态拒绝目录和记录的软链接',symlink)
    def ambiguous():
        thread='old-thread'
        pointer=legacy.parent/('.chat-'+hashlib.sha256(thread.encode()).hexdigest())
        pointer.write_text(legacy.name)
        oldp=pointer.read_bytes()
        s=cli('--chat-status',thread=thread)
        check(s['reviews']['gate']['stage']=='blocked' and s['viewOnly'])
        check(pointer.read_bytes()==oldp)
        check(not (run.parent/pointer.name).exists())
    case('211,212,625','同通道的旧聊天只读展示，不建立新绑定',ambiguous)
    def other_channel():
        other='.development' if channel=='release' else '.release'
        other_dir=legacy.parent.parent/other/legacy.name
        other_dir.mkdir(parents=True,mode=0o700)
        (other_dir/'state.json').write_text(text)
        thread='other-thread'
        pointer=other_dir.parent/('.chat-'+hashlib.sha256(thread.encode()).hexdigest())
        pointer.write_text(legacy.name)
        check(cli('--chat-status',thread=thread)=={'run':None})
        check(cli('--status',other_dir)['viewOnly'])
        check(pointer.read_text()==legacy.name and not (run.parent/pointer.name).exists())
    case('channels','跨通道只能按路径查看，不自动接管',other_channel)
(ROOT/'evidence'/((sys.argv[1] if len(sys.argv)>1 else 'cli-run')+'.json')).write_text(json.dumps(results,ensure_ascii=False,indent=2))
print('passed',sum(x['status']=='pass' for x in results),'of',len(results))
sys.exit(int(any(x['status']!='pass' for x in results)))
