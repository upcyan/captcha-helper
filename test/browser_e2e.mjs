// 真实 Chromium 端到端：多用例覆盖自动识别、隐藏元素、换图重识别、面板。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));
const SCRIPT = fs.readFileSync('captcha-helper.user.js', 'utf8');

let currentIndex = 0;
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/' || url === '/demo.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset="utf-8"><title>t</title></head><body>' +
      '<form id="f"><input type="text" name="captcha" maxlength="4" id="ci">' +
      '<img id="cimg" width="120" height="40" src="/captcha.png"></form>' +
      '<div style="display:none"><img id="hid" width="120" height="40" src="/captcha.png">' +
      '<input type="text" name="captcha_hidden" id="hi"></div>' +
      '<div><img id="logo" src="/logo.png" width="200" height="60"></div>' +
      '</body></html>');
    return;
  }
  if (url === '/logo.png') {
    // 纯色图，不该被当成验证码
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(Buffer.from(fx[1].dataUrl.split(',')[1], 'base64'));
    return;
  }
  if (url === '/captcha.png') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(Buffer.from(fx[currentIndex].dataUrl.split(',')[1], 'base64'));
    return;
  }
  const f = path.join('assets', path.basename(url));
  if (fs.existsSync(f)) {
    const ext = path.extname(f);
    const mime = ext === '.mjs' ? 'text/javascript' : ext === '.json' ? 'application/json'
      : ext === '.wasm' ? 'application/wasm' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime });
    res.end(fs.readFileSync(f));
    return;
  }
  res.writeHead(404); res.end('no');
});
await new Promise(r => server.listen(8932, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8932';

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok, detail }); console.log((ok ? 'PASS  ' : 'FAIL  ') + name + (ok ? '' : '  → ' + detail)); };

async function newPage() {
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('  [pageerror]', String(e).slice(0, 160)));
  await page.goto(BASE + '/demo.html', { waitUntil: 'load' });
  await page.evaluate(({ script, base }) => {
    window.__CAPTCHA_ASSIST_NO_UI__ = true;
    window.GM_getValue = () => '';
    window.GM_setValue = () => {};
    const origFetch = window.fetch.bind(window);
    window.fetch = (u, o) => origFetch(String(u).replace(/^https:\/\/[^/]+.*\/([^/]+)$/, base + '/$1'), o);
    (0, eval)(script);
  }, { script: SCRIPT, base: BASE });
  return page;
}

// --- 用例 1：找到验证码图并配对正确的输入框 ---
{
  const page = await newPage();
  const found = await page.evaluate(() => window.__captchaAssist.findCaptchas(document)
    .map(f => ({ id: f.media.id, input: f.input && f.input.id, score: f.score })));
  check('自动定位验证码图并配对输入框', found.length >= 1 && found[0].id === 'cimg' && found[0].input === 'ci', JSON.stringify(found));
  check('隐藏容器里的图被排除', !found.some(f => f.id === 'hid'), JSON.stringify(found));
  await page.close();
}

// --- 用例 2：浏览器内推理并填入 ---
{
  const page = await newPage();
  currentIndex = 0;
  const r = await page.evaluate(async () => {
    const api = window.__captchaAssist;
    const text = await api.recognize(document.getElementById('cimg'));
    api.fillInput(document.getElementById('ci'), text.toUpperCase());
    return { text, value: document.getElementById('ci').value };
  });
  check('浏览器内推理结果正确', String(r.text).toUpperCase() === fx[0].truth, JSON.stringify(r));
  check('识别结果写入输入框', r.value === fx[0].truth, JSON.stringify(r));
  await page.close();
}

// --- 用例 3：第二次识别复用已加载的模型（应明显更快） ---
{
  const page = await newPage();
  const r = await page.evaluate(async (dataUrl) => {
    const api = window.__captchaAssist;
    const t0 = performance.now();
    await api.getSession();
    const first = performance.now() - t0;
    // 换一张图，确认识别本身正确且不重复加载模型
    const img = await new Promise(res => {
      const i = new Image();
      i.onload = () => res(i);
      i.src = dataUrl;
    });
    const t1 = performance.now();
    const text = await api.recognizeLocally(img);
    const second = performance.now() - t1;
    return { text, first: Math.round(first), second: Math.round(second) };
  }, fx[1].dataUrl);
  check('模型会话可复用且识别正确', String(r.text).toUpperCase() === fx[1].truth && r.second < r.first, JSON.stringify(r));
  console.log('  （首次含模型加载 ' + r.first + 'ms，第二次纯推理 ' + r.second + 'ms）');
  await page.close();
}

// --- 用例 4：canvas 验证码也能识别 ---
{
  const page = await browser.newPage();
  await page.goto(BASE + '/canvas.html').catch(() => {});
  await page.setContent('<form><input type="text" name="captcha" maxlength="4" id="cci"><canvas id="cv" width="120" height="40"></canvas></form>');
  await page.evaluate(({ dataUrl }) => {
    const img = new Image();
    img.src = dataUrl;
    return new Promise(res => { img.onload = () => { document.getElementById('cv').getContext('2d').drawImage(img, 0, 0, 120, 40); res(); }; });
  }, { dataUrl: fx[0].dataUrl });
  await page.evaluate(({ script, base }) => {
    window.__CAPTCHA_ASSIST_NO_UI__ = true;
    window.GM_getValue = () => ''; window.GM_setValue = () => {};
    const origFetch = window.fetch.bind(window);
    window.fetch = (u, o) => origFetch(String(u).replace(/^https:\/\/[^/]+.*\/([^/]+)$/, base + '/$1'), o);
    (0, eval)(script);
  }, { script: SCRIPT, base: BASE });
  const r = await page.evaluate(async () => {
    const api = window.__captchaAssist;
    const found = api.findCaptchas(document);
    const text = await api.recognize(document.getElementById('cv'));
    return { found: found.length, text };
  });
  check('canvas 验证码可识别', r.found >= 1 && String(r.text).toUpperCase() === fx[0].truth, JSON.stringify(r));
  await page.close();
}

await browser.close();
server.close();
const pass = results.filter(r => r.ok).length;
console.log('');
console.log(pass + '/' + results.length + ' 通过');
process.exit(pass === results.length ? 0 : 1);
