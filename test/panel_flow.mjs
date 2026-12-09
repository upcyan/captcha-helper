// 端到端验收（对着用户的真实症状）：面板开着、勾了自动识别、
// 页面上有 NexusPHP 风格的验证码 —— 点「立即识别」必须填对，
// 且状态行不能停在「下载运行时组件（1/3）」。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const SCRIPT_FILE = process.env.SCRIPT || 'captcha-helper.user.js';
const SCRIPT = fs.readFileSync(SCRIPT_FILE, 'utf8');
const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));
const STATUSES = [];

const NEXUS_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>登录</title></head><body>
<table class="main" align="center">
<tr><td class="row">用户名:</td><td><input type="text" name="username" size="20" /></td></tr>
<tr><td class="row">密码:</td><td><input type="password" name="password" size="20" /></td></tr>
<tr><td class="row">验证图片:</td><td><img src="/captcha.php?rand=9" alt="验证码" width="150" height="45" /></td></tr>
<tr><td class="row">验证码:</td><td><input type="text" name="captcha" size="6" maxlength="6" /></td></tr>
<tr><td colspan="2"><input type="submit" value="登录" /></td></tr>
</table></body></html>`;

const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u === '/' || u === '/p.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(NEXUS_HTML);
    return;
  }
  if (u === '/captcha.php') {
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
await new Promise(r => server.listen(8968, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8968';

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto(BASE + '/p.html');

const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (ok ? '' : '  → ' + d)); };

// 注入脚本（带面板，模拟真实油猴环境）
await page.evaluate(({ script, base }) => {
  window.GM_getValue = () => ''; window.GM_setValue = () => {};
  window.GM_registerMenuCommand = () => {};
  const origFetch = window.fetch.bind(window);
  window.fetch = (u, o) => origFetch(String(u).replace(/^https:\/\/[^/]+.*\/([^/]+)$/, base + '/$1'), o);
  (0, eval)(script);
}, { script: SCRIPT, base: BASE });

// 面板存在
const hasPanel = await page.locator('#ca-root').count();
check('面板已渲染', hasPanel === 1, 'count=' + hasPanel);

// 展开面板（面板体默认隐藏，点悬浮条才展开）
await page.click('#ca-pill');
await page.waitForSelector('#ca-body.ca-open', { timeout: 5000 });

// 勾选「启用」和「自动识别」
await page.check('#ca-enabled');
await page.check('#ca-autoscan');
await page.waitForTimeout(300);

// 点「立即识别」
await page.click('#ca-scan');
await page.waitForTimeout(6000);

const state = await page.evaluate(() => ({
  value: document.querySelector('input[name=captcha]').value,
  status: (document.getElementById('ca-status') || {}).textContent || '',
  logs: window.__captchaAssist.logs.map(l => l.kind + ' | ' + l.msg),
}));
console.log('  状态行: ' + state.status);
console.log('  日志:'); state.logs.forEach(l => console.log('    ' + l));

check('验证码已填入输入框', state.value !== '' && state.value.toUpperCase() === fx[0].truth,
  'value=' + state.value + ' expect=' + fx[0].truth);
check('日志里没有「没找到验证码」', !state.logs.some(l => l.includes('没找到验证码')),
  state.logs.join(' | '));
check('状态行没有停在「下载运行时组件（1/3）」',
  !/下载.*（1\/3）/.test(state.status), 'status=' + state.status);

await browser.close();
server.close();
const pass = results.filter(Boolean).length;
console.log('');
console.log(pass + '/' + results.length + ' 通过');
process.exit(pass === results.length ? 0 : 1);
