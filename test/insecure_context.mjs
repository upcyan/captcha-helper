// 复现非安全上下文（http://局域网IP），此时 crypto.subtle 不存在
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const SCRIPT = fs.readFileSync('captcha-helper.user.js', 'utf8');
const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));

// 非安全上下文只对「非环回」来源成立，所以必须用本机局域网 IP。
// 之前写死成作者机器的 192.168.68.51，换台机器就连接超时，用例直接跑不起来。
function lanIPv4() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const n of list || []) {
      if (n.internal) continue;
      if (n.family === 'IPv4' || n.family === 4) return n.address;
    }
  }
  return null;
}
const HOST = process.env.HOST_IP || lanIPv4();
if (!HOST) {
  console.log('SKIP  未找到非环回网卡，无法构造非安全上下文（可设 HOST_IP 指定）');
  process.exit(0);
}
const PORT = 8966;

const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u === '/' || u === '/p.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset=utf-8></head><body></body></html>');
    return;
  }
  if (u === '/captcha.png') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(Buffer.from(fx[0].dataUrl.split(',')[1], 'base64'));
    return;
  }
  const f = path.join('assets', path.basename(u));
  if (fs.existsSync(f)) {
    const ext = path.extname(f);
    const mime = ext === '.mjs' ? 'text/javascript' : ext === '.wasm' ? 'application/wasm'
      : ext === '.json' ? 'application/json' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime, 'Access-Control-Allow-Origin': '*' });
    res.end(fs.readFileSync(f));
    return;
  }
  res.writeHead(404); res.end('no');
});
await new Promise(r => server.listen(PORT, '0.0.0.0', r));
const BASE = 'http://' + HOST + ':' + PORT;

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
page.on('console', m => { const s = m.text(); if (!s.includes('Failed to load resource')) console.log('  [c]', s.slice(0, 140)); });
await page.goto(BASE + '/p.html');
await page.evaluate(() => {
    document.body.innerHTML = '<form><input type="text" name="captcha" maxlength="4" id="ci">' +
      '<img id="cimg" alt="验证码" width="120" height="40" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></form>';
  });

const info = await page.evaluate(() => ({
  isSecureContext: window.isSecureContext,
  subtle: !!(crypto && crypto.subtle),
  origin: location.origin,
}));
console.log('环境:', JSON.stringify(info));

const out = await page.evaluate(async ({ script, base }) => {
  const store = {};
  window.GM_getValue = (k, d) => (k in store ? store[k] : d);
  window.GM_setValue = (k, v) => { store[k] = v; };
  window.__CAPTCHA_ASSIST_NO_UI__ = true;
  const origFetch = window.fetch.bind(window);
  window.fetch = (u, o) => origFetch(String(u).replace(/^https:\/\/[^/]+.*\/([^/]+)$/, base + '/$1'), o);
  (0, eval)(script);
  const api = window.__captchaAssist;
  if (!api) return { err: 'no api' };
  await api.runDiagnostics();

  // 绿灯断言：纯 JS SHA-256 兜底后，非安全上下文应能完成识别
  let rec = { ok: true };
  try {
    await api.recognize(document.getElementById('cimg'));
  } catch (e) { rec = { ok: false, err: String(e.message || e).slice(0, 160) }; }
  const rejectOk = rec.ok;
  return { logs: api.logs.map(l => l.kind + ' | ' + l.msg), rejectOk, rec };
}, { script: SCRIPT, base: BASE });

out.logs.forEach(l => console.log('  ' + l));
console.log((out.rejectOk ? 'PASS  ' : 'FAIL  ') + '非安全上下文下仍能完成识别（纯 JS SHA-256 兜底）' + (out.rejectOk ? '' : ' → ' + JSON.stringify(out.rec)));
await browser.close();
const pass = out.rejectOk;
process.exit(pass ? 0 : 1);
