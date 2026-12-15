// Local preview of the panel with synthetic data and no Codex process.
//   node tests/fixtures/preview-server.mjs [port] [assetDir] [state.json]
// Only the files the real server whitelists are served, so a new asset that
// would 404 in production also 404s here.
// Manage mode: http://127.0.0.1:<port>/#demo   View-only: http://127.0.0.1:<port>/#view-demo
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { demoState } from './demo-state.mjs';
import { diagnose } from '../../skills/codex-swarm/scripts/run-state.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] || 4317);
const assets = path.resolve(process.argv[3] || path.join(here, '../../skills/codex-swarm/scripts'));
const state = process.argv[4] ? JSON.parse(fs.readFileSync(process.argv[4], 'utf8')) : demoState();
state.connection = 'ready'; state.models ||= []; state.diagnostics=1;
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.cjs': 'text/javascript', '.png': 'image/png', '.json': 'application/json' };
const files = { '/': 'panel.html', '/panel.css': 'panel.css', '/panel.js': 'panel.js', '/retry.js': 'retry.js', '/review-state.js': 'review-state.js', '/hive.js': 'hive.js', '/flight.js': 'flight.js', '/mentions.js': 'mentions.cjs', '/flight.json': 'art/flight.json' };
for (const role of ['queen', 'scout', 'builder', 'verifier', 'scribe', 'worker', 'meadow']) files['/art/' + role + '.png'] = 'art/' + role + '.png';
files['/storage-ui.js']='storage-ui.js'; files['/storage.css']='storage.css';
const changed = () => { state.version++; };

async function act(a) {
  const t = [state.planner, ...state.tasks].find(x => x.id === a.id);
  switch (a.op) {
    case 'limits': state.turnBudget=a.turnBudget;state.parallelLimit=a.parallelLimit;break;
    case 'pause': state.paused = !!a.value; break;
    case 'bump': { // what a running member's activity log does every few seconds
      const api = state.tasks.find(x => x.id === 'api') || state.tasks[0];
      api.events.push({ at: Date.now(), msg: '执行命令' });
      state.timeline.push({ at: Date.now(), kind: 'activity', message: '执行命令', from: null, agent: { id: api.id, title: api.title, role: api.role, status: api.status, dependencies: api.dependencies } });
      break;
    }
    case 'steer':
      await new Promise(r => setTimeout(r, 1200)); // long enough to see the "sending" state
      if (a.text.includes('失败')) throw Error('当前轮次已经结束，请等待下一轮');
      { const msg = '你 → ' + t.title + ' · ' + a.text.trim(); // same shape as Swarm.log(t,msg,'userMessage')
        t.events.push({ at: Date.now(), msg });
        state.timeline.push({ at: Date.now(), kind: 'userMessage', message: msg, from: null, agent: { id: t.id, title: t.title, role: t.role, status: t.status, dependencies: t.dependencies } }); }
      break;
    case 'worktree_diff':
      return { files: ['auth/refresh.ts', 'auth/refresh.test.ts', 'config/auth.ts'], revision: 'demo', diff: '--- a/auth/refresh.ts\n+++ b/auth/refresh.ts\n@@ -40,3 +40,5 @@\n-  if (token.expired) return refresh();\n+  if (token.expired) {\n+    return inflight ??= refresh().finally(() => { inflight = null; });\n+  }\n' };
    case 'stop_mail': { const m = state.messages.find(x => x.to === a.id && x.status === 'delivering'); if (m) m.stopRequested = true; break; }
    default: break;
  }
  changed();
  return { ok: true };
}

http.createServer(async (req, res) => {
  const send = (code, body, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' }); res.end(type.startsWith('application/json') && !Buffer.isBuffer(body) ? JSON.stringify(body) : body); };
  const url = req.url.split('?')[0];
  if (req.method === 'GET' && url === '/diagnostics') {
    return send(200,{diagnostics:diagnose(state,{shared:true,panelCount:1})});
  }
  if (req.method === 'GET' && url !== '/state') {
    if (!Object.hasOwn(files, url)) return send(404, { error: 'not served by server.mjs' });
    const full = path.join(assets, files[url]);
    return send(200, fs.readFileSync(full), types[path.extname(full)] || 'application/octet-stream');
  }
  const auth = req.headers.authorization || '';
  if (url === '/state') return send(200, auth.startsWith('Bearer view-') ? { ...state, viewOnly: true } : state);
  if (url === '/action' && req.method === 'POST') {
    if (auth.startsWith('Bearer view-')) return send(401, { error: '观看链接不能操作' });
    let body = ''; for await (const b of req) body += b;
    try { return send(200, await act(JSON.parse(body))); } catch (e) { return send(400, { error: e.message }); }
  }
  send(404, { error: 'no such route' });
}).listen(port, '127.0.0.1', () => console.log('preview http://127.0.0.1:' + port + '/#demo  (assets ' + assets + ')'));
