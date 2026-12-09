// 验收：把「候选框排行」写进面板日志。
//
// 前两轮修填错框的 bug 时，我只能事后一条条猜当时的配对逻辑。
// 这个改动让脚本自己把排行和打分理由写出来：
//   - findCaptchas() 的每一项现在带 rank（作用域内全部 input，含不可填的及排除原因）
//   - 配对不明确（可填候选并列 / 最高分太低）时写一条 warn
//   - 「运行诊断」输出完整的候选框排行
//   - 「已填入」日志写明写进了哪个字段
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const SCRIPT_FILE = process.env.SCRIPT || 'captcha-helper.user.js';
const SCRIPT = fs.readFileSync(SCRIPT_FILE, 'utf8');
const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));

// A. 模糊布局：验证码图后面跟两个属性几乎一样的输入框，分差 0
const AMBIGUOUS = '<form>' +
  '<img id="cimg" src="/captcha.php" width="150" height="45">' +
  '<input type="text" name="code" id="code">' +
  '<input type="text" id="other">' +
  '</form>';

// B. 清晰布局：表格行有「验证码:」标签，另有用户名/密码/两步验证
const CLEAR = '<form><table>' +
  '<tr><td>用户名:</td><td><input type="text" name="username" id="username"></td></tr>' +
  '<tr><td>密码:</td><td><input type="password" name="password" id="password"></td></tr>' +
  '<tr><td>两步验证</td><td><input type="text" name="two_step_code" maxlength="6" id="two_step_code"></td></tr>' +
  '<tr><td>验证图片:</td><td><img id="cimg" src="/captcha.php" width="150" height="45"></td></tr>' +
  '<tr><td>验证码:</td><td><input type="text" name="code" id="code"></td></tr>' +
  '</table></form>';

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
await new Promise(r => server.listen(8973, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8973';

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (ok ? '' : '  → ' + d)); };

async function boot(html) {
  layout = html;
  const page = await browser.newPage();
  await page.goto(BASE + '/p.html');
  await page.evaluate(async ({ script, base }) => {
    window.GM_getValue = () => ''; window.GM_setValue = () => {};
    window.__CAPTCHA_ASSIST_NO_UI__ = true;
    const origFetch = window.fetch.bind(window);
    window.fetch = (u, o) => origFetch(String(u).replace(/^https?:\/\/[^/]+.*\/([^/]+)$/, base + '/$1'), o);
    (0, eval)(script);
  }, { script: SCRIPT, base: BASE });
  return page;
}

// ---------- A. 排行结构 + 不可填原因 ----------
{
  const page = await boot(CLEAR);
  const r = await page.evaluate(() => {
    const api = window.__captchaAssist;
    const found = api.findCaptchas(document);
    const f = found[0];
    return {
      count: found.length,
      hasRank: !!(f && f.rank),
      rankLen: f && f.rank ? f.rank.length : 0,
      top: f && f.input ? (f.input.id || f.input.name) : null,
      entries: f && f.rank ? f.rank.map(x => ({
        name: x.input ? (x.input.id || x.input.name || '(无名)') : '?',
        score: x.score,
        fillable: x.fillable,
        denied: x.denied,
        why: x.why,
      })) : [],
      sorted: f && f.rank ? f.rank.every((x, i, a) => i === 0 || a[i - 1].score >= x.score) : false,
      formatted: f && f.rank ? api.formatRank(f.rank, 5) : '',
    };
  });
  console.log('  排行: ' + JSON.stringify(r.entries.map(e => e.name + ':' + e.score + (e.fillable ? '' : '(' + e.denied + ')'))));
  check('findCaptchas 每项带 rank', r.hasRank && r.rankLen >= 4, 'rankLen=' + r.rankLen);
  check('排行按分数降序', r.sorted, '不是降序');
  check('排行含全部作用域内 input（含不可填）', r.rankLen === 4, 'rankLen=' + r.rankLen);
  check('命中项是验证码框', r.top === 'code', 'top=' + r.top);

  const uname = r.entries.find(e => e.name === 'username');
  const pwd = r.entries.find(e => e.name === 'password');
  const twofa = r.entries.find(e => e.name === 'two_step_code');
  check('用户名被标为不可填并给出原因', uname && uname.fillable === false && !!uname.denied, JSON.stringify(uname));
  check('密码被标为不可填（密码框）', pwd && pwd.fillable === false && /密码框/.test(pwd.denied || ''), JSON.stringify(pwd));
  check('两步验证被标为不可填', twofa && twofa.fillable === false && !!twofa.denied, JSON.stringify(twofa));
  check('排行文本带「不可填」和原因', /不可填/.test(r.formatted), r.formatted.slice(0, 160));
  check('排行文本带打分理由（行标签）', /行标签「验证码:?」\+6/.test(r.formatted), r.formatted.slice(0, 200));
  await page.close();
}

// ---------- B. 模糊布局写出「配对不明确」 ----------
{
  const page = await boot(AMBIGUOUS);
  const r = await page.evaluate(async () => {
    const api = window.__captchaAssist;
    await api.scan();
    return api.logs.map(l => l.kind + ' | ' + l.msg);
  });
  const ambiguous = r.filter(l => l.includes('配对不明确'));
  check('模糊布局写出「配对不明确」', ambiguous.length >= 1, JSON.stringify(r).slice(0, 300));
  check('那条日志带候选排行和分数', ambiguous.length > 0 && /\d+分/.test(ambiguous[0]), ambiguous[0] || '');
  check('「已填入」日志写明字段', r.some(l => /已填入 input#code/.test(l)), JSON.stringify(r).slice(0, 300));
  await page.close();
}

// ---------- C. 清晰布局不刷屏 ----------
{
  const page = await boot(CLEAR);
  const r = await page.evaluate(async () => {
    const api = window.__captchaAssist;
    await api.scan();
    return api.logs.map(l => l.kind + ' | ' + l.msg);
  });
  check('清晰布局不报「配对不明确」', !r.some(l => l.includes('配对不明确')), JSON.stringify(r).slice(0, 300));
  await page.close();
}

// ---------- D. 运行诊断输出候选框排行 ----------
{
  const page = await boot(CLEAR);
  const r = await page.evaluate(async () => {
    const api = window.__captchaAssist;
    await api.runDiagnostics();
    return api.logs.map(l => l.msg);
  });
  check('诊断输出候选框排行', r.some(l => l.includes('候选框排行')), JSON.stringify(r).slice(0, 400));
  check('诊断里的排行含排除原因', r.some(l => /不可填/.test(l)), JSON.stringify(r).slice(0, 400));
  check('诊断里的排行含打分理由', r.some(l => /行标签「验证码:?」/.test(l)), JSON.stringify(r).slice(0, 400));
  await page.close();
}

await browser.close();
server.close();
const pass = results.filter(Boolean).length;
console.log('');
console.log(pass + '/' + results.length + ' 通过');
process.exit(pass === results.length ? 0 : 1);
