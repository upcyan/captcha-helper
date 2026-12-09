// 回归验收：验证码只能写进验证码输入框，不能写进用户名/密码。
//
// 用户实测：新版把用户名也填成了验证码（8NN949）。
// 复现出来的根因是「配对不稳定」——验证码输入框如果叫 name="code"（不在关键词表里），
// 它的配对分数很低，和用户名/密码这种 0 分框差不多；而 inputScore 里有一条
// `if (input.value) score -= 1` 的惩罚，第一次填完之后被填的框掉分，
// 于是下一轮扫描会改挑另一个框，同一个验证码就被依次写进用户名、密码。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const SCRIPT_FILE = process.env.SCRIPT || 'captcha-helper.user.js';
const SCRIPT = fs.readFileSync(SCRIPT_FILE, 'utf8');
const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));

const LAYOUTS = {
  // 关键：验证码框用 name="code"，用户名/密码紧挨着
  'code 命名': '<form method="post" action="takelogin.php">' +
    '<input type="text" name="username" size="40" id="username">' +
    '<input type="password" name="password" size="40" id="password">' +
    '<img id="cimg" src="/captcha.php" alt="验证码" width="150" height="45">' +
    '<input type="text" name="code" size="6" id="code"></form>',
  // 对照：常规 name="captcha" + maxlength
  'captcha 命名': '<form method="post" action="takelogin.php">' +
    '<input type="text" name="username" size="40" id="username">' +
    '<input type="password" name="password" size="40" id="password">' +
    '<img id="cimg" src="/captcha.php" alt="验证码" width="150" height="45">' +
    '<input type="text" name="captcha" size="6" maxlength="6" id="captcha"></form>',

  // 用户实测的第二个站点：NexusPHP 表格登录页，「两步验证」行紧挨在验证图片上方。
  // 两步验证框 maxlength=6（6 位动态码），验证码框 name="code" 且没有 maxlength —— 
  // 光靠属性打分，两步验证框会赢，验证码就被写进了两步验证框。
  '两步验证行': '<form method="post" action="takelogin.php"><table>' +
    '<tr><td class="rowhead">用户名:</td><td><input type="text" name="username" id="username"></td></tr>' +
    '<tr><td class="rowhead">密码:</td><td><input type="password" name="password" id="password"></td></tr>' +
    '<tr><td class="rowhead">两步验证</td><td><input type="text" name="two_step_code" maxlength="6" id="two_step_code"></td></tr>' +
    '<tr><td class="rowhead">验证图片:</td><td><img id="cimg" src="/captcha.php" alt="验证码" width="150" height="45"></td></tr>' +
    '<tr><td class="rowhead">验证码:</td><td><input type="text" name="code" id="code"></td></tr>' +
    '</table></form>',
};

let layout = '';
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  if (u === '/' || u === '/p.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset=utf-8></head><body>' + layout + '</body></html>');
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
await new Promise(r => server.listen(8972, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8972';

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (ok ? '' : '  → ' + d)); };

for (const [label, html] of Object.entries(LAYOUTS)) {
  layout = html;
  const page = await browser.newPage();
  await page.goto(BASE + '/p.html');
  const out = await page.evaluate(async ({ script, base }) => {
    window.GM_getValue = () => ''; window.GM_setValue = () => {};
    window.__CAPTCHA_ASSIST_NO_UI__ = true;
    const origFetch = window.fetch.bind(window);
    window.fetch = (u, o) => origFetch(String(u).replace(/^https:\/\/[^/]+.*\/([^/]+)$/, base + '/$1'), o);
    (0, eval)(script);
    const api = window.__captchaAssist;

    const pairName = () => {
      const f = api.findCaptchas(document);
      return f.length ? (f[0].input ? (f[0].input.name || f[0].input.id) : null) : 'NO_ITEM';
    };
    const vals = () => {
      const two = document.getElementById('two_step_code');
      return {
        username: document.getElementById('username').value,
        password: document.getElementById('password').value,
        twoStep: two ? two.value : '',
        code: (document.getElementById('code') || document.getElementById('captcha')).value,
      };
    };

    const pairs = [pairName()];
    await api.scan();
    pairs.push(pairName());
    await api.scan();
    pairs.push(pairName());
    await api.scan();
    pairs.push(pairName());
    const v = vals();
    return { pairs, v };
  }, { script: SCRIPT, base: BASE });
  await page.close();

  const captchaVal = out.v.code;
  console.log('  [' + label + '] 配对序列=' + JSON.stringify(out.pairs) + ' 值=' + JSON.stringify(out.v));
  check(label + '：用户名没被写进验证码', out.v.username === '', 'username=' + JSON.stringify(out.v.username));
  check(label + '：密码没被写进验证码', out.v.password === '', 'password=' + JSON.stringify(out.v.password));
  check(label + '：两步验证框没被写进验证码', out.v.twoStep === '', 'twoStep=' + JSON.stringify(out.v.twoStep));
  check(label + '：验证码框已填入', String(captchaVal).toUpperCase() === fx[0].truth, 'code=' + JSON.stringify(captchaVal));
  check(label + '：多轮扫描配对稳定',
    new Set(out.pairs).size === 1 && out.pairs[0] !== 'NO_ITEM',
    'pairs=' + JSON.stringify(out.pairs));
}

await browser.close();
server.close();
const pass = results.filter(Boolean).length;
console.log('');
console.log(pass + '/' + results.length + ' 通过');
process.exit(pass === results.length ? 0 : 1);
