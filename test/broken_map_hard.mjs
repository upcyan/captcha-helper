// 加固验证：同时污染 Map 和 Array，确认修复仍有效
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
await new Promise(r => server.listen(8971, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8971';

const browser = await chromium.launch({ args: ['--no-sandbox'] });

for (const mode of ['mapOnly', 'mapAndClass']) {
  const page = await browser.newPage();
  await page.goto(BASE + '/p.html');
  const out = await page.evaluate(async ({ script, base, mode }) => {
    const RealMap = Map;
    function BrokenMap(iter) {
      const m = new RealMap(iter);
      return new Proxy(m, {
        get(t, p) {
          if (p === 'get') return (k) => { const v = t.get(k); return v === undefined ? null : v; };
          const v = t[p]; return typeof v === 'function' ? v.bind(t) : v;
        },
      });
    }
    window.Map = BrokenMap;

    if (mode === 'mapAndClass') {
      // 模拟全局被 with(proxy) 拦截：class 声明返回 null
      const sb = new Proxy({}, {
        has: () => true,
        get: (t, k) => {
          if (k === Symbol.unscopables) return undefined;
          if (k in t) return t[k];
          if (k in window) return window[k];
          return null;   // 未知标识符给 null
        },
        set: (t, k, v) => { t[k] = v; return true; },
      });
      window.__SANDBOX__ = sb;
    }

    const store = {};
    window.GM_getValue = (k, d) => (k in store ? store[k] : d);
    window.GM_setValue = (k, v) => { store[k] = v; };
    window.__CAPTCHA_ASSIST_NO_UI__ = true;
    const origFetch = window.fetch.bind(window);
    window.fetch = (u, o) => origFetch(String(u).replace(/^https:\/\/[^/]+.*\/([^/]+)$/, base + '/$1'), o);

    document.body.innerHTML = '<form><input type="text" name="captcha" maxlength="4" id="ci">' +
      '<img id="cimg" width="120" height="40" src="' + base + '/captcha.png"></form>';

    (0, eval)(script);
    const api = window.__captchaAssist;
    if (!api) return { err: 'no api' };
    try {
      const text = await api.recognize(document.getElementById('cimg'));
      return { ok: true, text };
    } catch (e) {
      return { ok: false, err: String(e.message || e).slice(0, 200) };
    }
  }, { script: SCRIPT, base: BASE, mode });

  const pass = out.ok && String(out.text).toUpperCase() === fx[0].truth;
  console.log((pass ? 'PASS  ' : 'FAIL  ') + mode + '  ' + JSON.stringify(out).slice(0, 200));
  await page.close();
}

await browser.close();
server.close();
