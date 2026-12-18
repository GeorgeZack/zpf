// Runs the headless sprite bake and writes assets/zombies/zombie-atlas.png + JSON.
// Usage: node tools/bake-zombie.mjs [pageUrl] [debugPort]
// Requires the local dev server serving the repo (e.g. run.sh / port 8317).
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const pageUrl = process.argv[2] || 'http://127.0.0.1:8317/tools/bake-zombie.html';
const debugPort = Number(process.argv[3] || 9271);
const outPng = resolve(root, 'assets/zombies/zombie-atlas.png');
const outJson = resolve(root, 'assets/zombies/zombie-atlas.json');

const chromium = spawn('chromium', [
  '--headless=new', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
  `--remote-debugging-port=${debugPort}`, '--window-size=1280,900', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  let target = null;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json`)).json();
      target = list.find((x) => x.type === 'page');
    } catch { /* retry */ }
  }
  if (!target) throw new Error('Chromium DevTools endpoint not available');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 1; const pending = new Map(); const errors = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    else if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') errors.push(m.params.args.map((a) => a.value || a.description).join(' '));
  };
  const send = (method, params = {}) => new Promise((res) => { const i = id++; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
  const ev = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text);
    return r.result?.result?.value;
  };
  await send('Runtime.enable'); await send('Page.enable');
  await send('Page.navigate', { url: pageUrl });
  for (let i = 0; i < 100; i++) { if (await ev('!!window.__bake')) break; await sleep(200); }
  const result = await ev(`window.__bake.ready.then(()=>window.__bake.bakeAtlas(0))`);
  if (!result?.dataUrl?.startsWith('data:image/png;base64,')) throw new Error('Bake did not return PNG data');
  mkdirSync(dirname(outPng), { recursive: true });
  writeFileSync(outPng, Buffer.from(result.dataUrl.split(',')[1], 'base64'));
  const views = result.meta.views;
  const rows = result.meta.rows;
  const layout = {
    source: 'Quaternius Zombie (CC0) — https://poly.pizza/m/VlXjG0N8Eg',
    cellW: result.meta.cellW, cellH: result.meta.cellH,
    columns: views.length,
    rows: rows.length,
    bands: { low: 0, high: 8, overhead: 16 },
    anims: {},
  };
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!layout.anims[r.key]) layout.anims[r.key] = { start: i, count: 0 };
    layout.anims[r.key].count++;
  }
  writeFileSync(outJson, JSON.stringify(layout, null, 2) + '\n');
  console.log(`wrote ${outPng} (${views.length * result.meta.cellW}x${rows.length * result.meta.cellH}, ${rows.length} rows × ${views.length} views)`);
  console.log(`wrote ${outJson}`);
  if (errors.length) console.warn('page errors:', errors.slice(0, 8));
  ws.close();
} finally {
  chromium.kill('SIGKILL');
}
