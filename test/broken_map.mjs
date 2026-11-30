// 复现用户环境的畸形 Map，验证修复：脚本应能正常加载 ORT 并完成识别
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const SCRIPT = fs.readFileSync('captcha-helper.user.js', 'utf8');
const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));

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
await new Promise(r => server.listen(8970, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8970';

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto(BASE + '/p.html');

const out = await page.evaluate(async ({ script, base }) => {
  // 模拟畸形 Map：get 找不到返回 null
  const RealMap = Map;
  function BrokenMap(iter) {
    const m = new RealMap(iter);
    return new Proxy(m, {
      get(target, prop) {
        if (prop === 'get') return (k) => { const v = target.get(k); return v === undefined ? null : v; };
        const v = target[prop];
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  }
  window.Map = BrokenMap;
  // 叠加 BigInt 遮蔽（用户环境两个问题并存）
  delete window.BigInt;

  const store = {};
  window.GM_getValue = (k, d) => (k in store ? store[k] : d);
  window.GM_setValue = (k, v) => { store[k] = v; };
  window.__CAPTCHA_ASSIST_NO_UI__ = true;
  const origFetch = window.fetch.bind(window);
  window.fetch = (u, o) => origFetch(String(u).replace(/^https:\/\/[^/]+.*\/([^/]+)$/, base + '/$1'), o);

  // 页面里放一个验证码
  document.body.innerHTML = '<form><input type="text" name="captcha" maxlength="4" id="ci">' +
    '<img id="cimg" width="120" height="40" src="' + base + '/captcha.png"></form>';

  (0, eval)(script);
  const api = window.__captchaAssist;
  if (!api) return { err: 'no api' };
  try {
    const text = await api.recognize(document.getElementById('cimg'));
    return { ok: true, text, logs: api.logs.map(l => l.kind + ': ' + l.msg) };
  } catch (e) {
    return { ok: false, err: String(e.message || e).slice(0, 300), logs: api.logs.map(l => l.kind + ': ' + l.msg) };
  }
}, { script: SCRIPT, base: BASE });

console.log(JSON.stringify(out, null, 2));
const pass = out.ok && String(out.text).toUpperCase() === fx[0].truth;
console.log(pass ? 'PASS  畸形 Map 环境下识别正确' : 'FAIL');
await browser.close();
server.close();
process.exit(pass ? 0 : 1);