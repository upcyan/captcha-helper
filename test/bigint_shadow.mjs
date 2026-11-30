// 通过删除全局 BigInt 模拟沙箱遮蔽（脚本内 BigInt 标识符将解析失败）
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
await new Promise(r => server.listen(8975, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8975';

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto(BASE + '/p.html');

const out = await page.evaluate(async ({ script, base }) => {
  // 在一个业务函数的局部作用域里遮蔽 BigInt，模拟脚本看到的环境
  const store = {};
  window.GM_getValue = (k, d) => (k in store ? store[k] : d);
  window.GM_setValue = (k, v) => { store[k] = v; };
  window.__CAPTCHA_ASSIST_NO_UI__ = true;
  const origFetch = window.fetch.bind(window);
  window.fetch = (u, o) => origFetch(String(u).replace(/^https:\/\/[^/]+.*\/([^/]+)$/, base + '/$1'), o);
  document.body.innerHTML = '<form><input type="text" name="captcha" maxlength="4" id="ci">' +
    '<img id="cimg" width="120" height="40" src="' + base + '/captcha.png"></form>';

  // 用形参遮蔽：脚本内对 BigInt 的引用会解析到这个 undefined 形参
  const shadow = new Function('BigInt', 'script', 'try { (0, eval)(script); } catch (e) { window.__ERR__ = String(e.message); }');
  shadow(undefined, script);

  if (window.__ERR__) return { err: window.__ERR__ };
  const api = window.__captchaAssist;
  if (!api) return { err: 'no api' };
  try {
    const text = await api.recognize(document.getElementById('cimg'));
    return { ok: true, text };
  } catch (e) {
    return { ok: false, err: String(e.message || e).slice(0, 200) };
  }
}, { script: SCRIPT, base: BASE });

const pass = out.ok && String(out.text).toUpperCase() === fx[0].truth;
console.log((pass ? 'PASS  ' : 'FAIL  ') + JSON.stringify(out).slice(0, 220));
await browser.close();
server.close();
