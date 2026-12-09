// 回归验收：并发 scan() 不能把「正在识别」误报成「没找到验证码」。
//
// 触发场景（用户实测）：面板勾了「自动识别」，它每 1.2s 扫一轮；
// 用户在这期间点「立即识别」，第二次 scan() 被 running 守卫挡掉、返回 0，
// 面板于是打出「没找到验证码」——但页面上明明有验证码。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const SCRIPT_FILE = process.env.SCRIPT || 'captcha-helper.user.js';
const SCRIPT = fs.readFileSync(SCRIPT_FILE, 'utf8');
const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));

const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u === '/' || u === '/p.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset=utf-8></head><body>' +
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
    res.writeHead(200, { 'Content-Type': mime });
    res.end(fs.readFileSync(f));
    return;
  }
  res.writeHead(404); res.end('no');
});
await new Promise(r => server.listen(8967, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8967';

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto(BASE + '/p.html');

const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (ok ? '' : '  → ' + d)); };

const r = await page.evaluate(async ({ script, base }) => {
  window.GM_getValue = () => ''; window.GM_setValue = () => {};
  window.__CAPTCHA_ASSIST_NO_UI__ = true;
  const origFetch = window.fetch.bind(window);
  window.fetch = (u, o) => origFetch(String(u).replace(/^https:\/\/[^/]+.*\/([^/]+)$/, base + '/$1'), o);
  (0, eval)(script);
  const api = window.__captchaAssist;

  const found = api.findCaptchas(document).length;

  // 同时发起两次扫描：模拟「自动识别在跑，用户又点了立即识别」
  const [a, b] = await Promise.all([api.scan(), api.scan()]);

  // 再来一次：自动识别每 1.2s 一轮，用户在这期间点按钮
  const [c, d] = await Promise.all([api.scan(), api.scan()]);

  return { found, a, b, c, d };
}, { script: SCRIPT, base: BASE });

check('页面上确实能找到验证码', r.found >= 1, 'found=' + r.found);
check('并发两次 scan 都报告处理了验证码', r.a >= 1 && r.b >= 1, JSON.stringify(r));
check('并发两轮 scan 都报告处理了验证码', r.c >= 1 && r.d >= 1, JSON.stringify(r));

await browser.close();
server.close();
const pass = results.filter(Boolean).length;
console.log('');
console.log(pass + '/' + results.length + ' 通过');
process.exit(pass === results.length ? 0 : 1);
