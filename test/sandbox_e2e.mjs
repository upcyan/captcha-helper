// 在独立 iframe 全局中运行完整脚本，复现沙箱并验证修复。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const SCRIPT = fs.readFileSync('captcha-helper.user.js', 'utf8');
const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));

const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u === '/' || u === '/page.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset="utf-8"></head><body>' +
      '<form><input type="text" name="captcha" maxlength="4" id="ci">' +
      '<img id="cimg" width="120" height="40" src="/captcha.png"></form></body></html>');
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
await new Promise(r => server.listen(8953, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8953';

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
page.on('pageerror', e => console.log('[pageerror]', String(e).slice(0, 160)));
await page.goto(BASE + '/page.html');

const out = await page.evaluate(async ({ script, base }) => {
  // 独立 iframe 作为脚本的执行全局（近似油猴沙箱）
  const iframe = document.createElement('iframe');
  iframe.style.display = 'none';
  document.body.appendChild(iframe);
  const iw = iframe.contentWindow;

  // 把主页面的 DOM 相关对象桥接进去，让脚本操作真实页面
  iw.document.__proto__ = document.__proto__;

  const fn = new iw.Function('script', 'base', 'doc', 'loc', `
    return (async () => {
      const store = {};
      const g = iw_globals;
      g.GM_getValue = (k, d) => (k in store ? store[k] : d);
      g.GM_setValue = (k, v) => { store[k] = v; };
      g.__CAPTCHA_ASSIST_NO_UI__ = true;
      const origFetch = g.fetch.bind(g);
      g.fetch = (u, o) => origFetch(String(u).replace(/^https:\\/\\/[^/]+.*\\/([^/]+)$/, base + '/$1'), o);
      (0, eval)(script);
      return { hasApi: !!g.__captchaAssist };
    })();
  `);

  iw.iw_globals = iw;
  iw.iw_doc = document;

  // 直接在 iframe 全局下求值脚本
  const runner = new iw.Function('script', 'base', `
    return (async () => {
      const store = {};
      window.GM_getValue = (k, d) => (k in store ? store[k] : d);
      window.GM_setValue = (k, v) => { store[k] = v; };
      window.__CAPTCHA_ASSIST_NO_UI__ = true;
      const origFetch = window.fetch.bind(window);
      window.fetch = (u, o) => origFetch(String(u).replace(/^https:\\/\\/[^/]+.*\\/([^/]+)$/, base + '/$1'), o);
      (0, eval)(script);
      const api = window.__captchaAssist;
      if (!api) return { err: 'no api' };
      try {
        const text = await api.recognize(document.getElementById('cimg'));
        return { ok: true, text, version: api.cfg ? 'cfg-ok' : '?' };
      } catch (e) { return { ok: false, err: String(e.message || e).slice(0, 200) }; }
    })();
  `);

  // iframe 无法直接操作主页面 DOM，改为在 iframe 内部构造 DOM
  iframe.contentDocument.open();
  iframe.contentDocument.write('<!doctype html><html><head><meta charset=utf-8></head><body>' +
    '<form><input type="text" name="captcha" maxlength="4" id="ci">' +
    '<img id="cimg" width="120" height="40" src="' + base + '/captcha.png"></form></body></html>');
  iframe.contentDocument.close();
  await new Promise(r => setTimeout(r, 300));

  const r = await runner(script, base);
  return r;
}, { script: SCRIPT, base: BASE });

console.log(JSON.stringify(out, null, 2));
console.log(out.ok && String(out.text).toUpperCase() === fx[0].truth ? 'PASS  隔离全局中识别正确' : 'FAIL');
await browser.close();
server.close();
