import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  applyWorktree, checkJoint, jointSnapshot, projectOwnership, sameWorktreePath,
  snapshotCwd, taskCwd, validateWorktreePaths, verifyStorageTree, worktreeDiff
} from '../skills/codex-swarm/scripts/worktrees.mjs';

const git=(cwd,...args)=>execFileSync('git',['-C',cwd,...args],{stdio:['ignore','pipe','pipe']});
const task=id=>({id,status:'done',workspace:'worktree'});

test('Git for Windows pathnames handle drives, separators, case and aliases',()=>{
  assert(sameWorktreePath('D:/项目 工作/课题','d:\\项目 工作\\课题','win32'));
  assert(sameWorktreePath('\\\\host\\share\\课题','//HOST/share/课题','win32'));
  assert(!sameWorktreePath('D:/项目 工作/课题','E:/项目 工作/课题','win32'));
  assert(!sameWorktreePath('/tmp/Project','/tmp/project','linux'));
  validateWorktreePaths(['项目 子目录/片段.txt','项目 子目录/脚本.sh'],'win32');
  for(const names of [
    ['Foo/a','foo/b'],['a.txt','A.txt'],['a','A/child'],['a/..'],
    ['name./file'],['Aux.dat'],['COM¹.txt'],['C:relative'],['a\\b'],['../outside']
  ])assert.throws(()=>validateWorktreePaths(names,'win32'),/Git/);
});

test('freeze and apply reviewed changes in an isolated Chinese subdirectory',()=>{
  const tmp=fs.mkdtempSync(path.join(process.env.SWARM_TEST_TEMP||os.tmpdir(),'worktrees-'));
  try{
    const root=path.join(tmp,'项目 仓库'),runDir=path.join(tmp,'运行 目录');
    const cwd=path.join(root,'课题 数据'), hooks=path.join(root,'危险 hooks');
    for(const dir of [cwd,runDir,hooks])fs.mkdirSync(dir,{recursive:true});
    git(root,'init','--quiet','--template=');
    git(root,'config','user.name','Worktree Test');
    git(root,'config','user.email','test@example.org');
    git(root,'config','core.autocrlf','false');
    fs.writeFileSync(path.join(hooks,'reference-transaction'),'#!/bin/sh\nexit 47\n',{mode:0o755});
    fs.writeFileSync(path.join(root,'.gitattributes'),'"课题 数据/*.txt" text eol=crlf\n');
    fs.writeFileSync(path.join(cwd,'脚本.sh'),'#!/bin/sh\necho before\n',{mode:0o755});
    fs.writeFileSync(path.join(cwd,'数据 A.txt'),'line 1\r\nline 2\r\n');
    fs.writeFileSync(path.join(cwd,'数据 B.bin'),Buffer.from([0,1,2]));
    git(root,'add','--','.gitattributes','课题 数据');
    git(root,'add','--chmod=+x','--','课题 数据/脚本.sh');
    git(root,'commit','--quiet','-m','baseline');
    git(root,'config','core.hooksPath',hooks);
    const priorCeiling=process.env.GIT_CEILING_DIRECTORIES;
    try{
      process.env.GIT_CEILING_DIRECTORIES=root;
      assert.equal(taskCwd({cwd,runDir,mode:'workspace-write'},task('ceiling')),cwd);
      assert(!fs.existsSync(path.join(runDir,'worktrees')));
    }finally{
      if(priorCeiling===undefined)delete process.env.GIT_CEILING_DIRECTORIES;
      else process.env.GIT_CEILING_DIRECTORIES=priorCeiling;
    }
    const oldIndex=fs.readFileSync(path.join(root,'.git','index'));
    const oldRegistration=git(root,'worktree','list','--porcelain','-z');
    const oldObjects=git(root,'count-objects','-v');
    const a=task('a'), b=task('b');
    const state={cwd,runDir,mode:'workspace-write',projectReview:{workflow:'locked'},tasks:[a,b]};
    const writerA=taskCwd(state,a),writerB=taskCwd(state,b);
    assert.equal(path.basename(writerA),path.basename(cwd));
    fs.writeFileSync(path.join(writerA,'数据 A.txt'),'line 1\r\nreviewed\r\n');
    fs.writeFileSync(path.join(writerA,'脚本.sh'),'#!/bin/sh\necho after\n');
    fs.writeFileSync(path.join(writerB,'数据 B.bin'),Buffer.from([0,3,4]));
    const diff=worktreeDiff(state,a);
    assert.deepEqual(projectOwnership(state,a,diff).files,['数据 A.txt','脚本.sh']);
    assert(!diff.diff.includes('old mode'));
    const snapshot=jointSnapshot(state,[a,b]);
    const combined={workspace:'read-only',checkKind:'combined',snapshot,dependencies:['a','b']};
    const frozen=snapshotCwd(state,combined);
    assert.equal(fs.readFileSync(path.join(frozen,'数据 A.txt'),'utf8'),'line 1\r\nreviewed\r\n');
    assert.deepEqual(fs.readFileSync(path.join(frozen,'数据 B.bin')),Buffer.from([0,3,4]));
    assert.equal(fs.readFileSync(path.join(cwd,'数据 A.txt'),'utf8'),'line 1\r\nline 2\r\n');
    assert.deepEqual(git(root,'worktree','list','--porcelain','-z'),oldRegistration);
    assert.deepEqual(git(root,'count-objects','-v'),oldObjects);
    assert.deepEqual(fs.readFileSync(path.join(root,'.git','index')),oldIndex);
    checkJoint(state,combined);
    fs.writeFileSync(path.join(cwd,'数据 A.txt'),'conflict\r\n');
    assert.throws(()=>applyWorktree(state,a,diff.revision),/同名文件已有改动/);
    fs.writeFileSync(path.join(cwd,'数据 A.txt'),'line 1\r\nline 2\r\n');
    assert.throws(()=>applyWorktree(state,a,'stale'),/改动已变化/);
    applyWorktree(state,a,diff.revision);
    verifyStorageTree(state,a);
    fs.renameSync(path.join(cwd,'数据 B.bin'),path.join(cwd,'原文件.bin'));
    const link=path.join(cwd,'数据 B.bin');
    const windows=process.platform==='win32';
    fs.symlinkSync(windows?frozen:path.join(cwd,'原文件.bin'),link,windows?'junction':'file');
    assert.throws(()=>applyWorktree(state,b,worktreeDiff(state,b).revision),/链接或重解析点/);
    fs.rmSync(link,{recursive:true});
    fs.renameSync(path.join(cwd,'原文件.bin'),path.join(cwd,'数据 B.bin'));
    applyWorktree(state,b,worktreeDiff(state,b).revision);
    verifyStorageTree(state,b);
    checkJoint(state,combined);
    assert.deepEqual(fs.readFileSync(path.join(root,'.git','index')),oldIndex);
  }finally{
    fs.rmSync(tmp,{recursive:true,force:true});
  }
});
