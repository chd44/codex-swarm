// Full-page screenshots of the preview server at the three sidebar widths.
//   node tests/fixtures/screenshots.mjs <baseUrl> <outDir> [scenario,...]
// Start the preview first: node tests/fixtures/preview-server.mjs 4317
import fs from 'node:fs';
import path from 'node:path';
import { launch, sleep } from './cdp.mjs';

const [base = 'http://127.0.0.1:4317', out = 'screens', only] = process.argv.slice(2);
const click = id => `document.getElementById('${id}').click()`;
const pick = id => `(document.querySelector('[data-member="${id}"] .memberOpen') || [...document.querySelectorAll('button')].find(b=>b.textContent.includes('@${id}')))?.click()`;
export const scenarios = {
  overview: { hash: 'demo', steps: [] },
  members: { hash: 'demo', steps: [click('listTab')] },
  'board-letters': { hash: 'demo', steps: [click('boardTab')] },
  'board-chains': { hash: 'demo', steps: [click('boardTab'), click('chainMode')] },
  'board-time': { hash: 'demo', steps: [click('boardTab'), click('timeMode')] },
  'map-flow': { hash: 'demo', steps: [click('mapTab'), click('flowMode')] },
  'map-hive': { hash: 'demo', steps: [click('mapTab'), click('hiveMode')] },
  'map-history': { hash: 'demo', steps: [click('mapTab'), click('first'), click('next'), click('next'), click('next')] },
  'detail-manage': { hash: 'demo', steps: [click('listTab'), pick('api')] },
  'detail-view': { hash: 'view-demo', steps: [click('listTab'), pick('api')] },
};

const browser = await launch();
fs.mkdirSync(out, { recursive: true });
const names = only ? only.split(',') : Object.keys(scenarios);
for (const width of [370, 430, 1100]) for (const name of names) {
  const s = scenarios[name];
  await browser.open(base + '/#' + s.hash, width);
  for (const step of s.steps) { await browser.evaluate(step); await sleep(350); }
  await sleep(500);
  const height = Math.min(6000, await browser.evaluate('document.documentElement.scrollHeight'));
  const shot = await browser.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
  const file = path.join(out, `${name}-${width}.png`);
  fs.writeFileSync(file, Buffer.from(shot.result.data, 'base64'));
  console.log(file);
}
await browser.close();
