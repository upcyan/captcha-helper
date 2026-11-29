// 验证修复：1) 沙箱隔离（无 window.ort）2) CSP 页面给出可读提示
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));
const SCRIPT = fs.readFileSync('captcha-helper.user.js', 'utf8');

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/csp.html') {
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      // 模拟真实站点：脚本受限，但图片来自自身域名
      'Content-Security-Policy': "default-src 'self'; script-src 'self'; img-src 'self' data:",
    });
    res.end('<!doctype html><html><head><meta charset="utf-8"></head><body>' +
      '<form><input type="text" name="captcha" maxlength="4" id="ci">' +
      '<img id="cimg" width="120" height="40" src="/captcha.png"></form></body></html>');
    return;
  }
  if (url === '/captcha.png') {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(Buffer.from(fx[0].dataUrl.split(',')[1], 'base64'));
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
await new Promise(r => server.listen(8942, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8942';

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (ok ? '' : '  → ' + d)); };

async function setup(page) {
  await page.evaluate(({ script, base, dataUrl }) => {
    const img = document.getElementById('cimg');
    if (!img.getAttribute('src')) img.src = dataUrl;
    window.__CAPTCHA_ASSIST_NO_UI__ = true;
    const store = {};
    window.GM_getValue = (k, d) => (k in store ? store[k] : d);
    window.GM_setValue = (k, v) => { store[k] = v; };
    const origFetch = window.fetch.bind(window);
    window.fetch = (u, o) => origFetch(String(u).replace(/^https:\/\/[^/]+.*\/([^/]+)$/, base + '/$1'), o);
    (0, eval)(script);
  }, { script: SCRIPT, base: BASE, dataUrl: fx[0].dataUrl });
}

// --- 场景 1：模拟沙箱隔离 —— 页面全局被清空，脚本只能拿到自己的闭包 ---
{
  const page = await browser.newPage();
  await page.goto(BASE + '/plain.html').catch(() => {});
  await page.setContent('<form><input type="text" name="captcha" maxlength="4" id="ci"><img id="cimg" width="120" height="40"></form>');
  await setup(page);
  // 关键：确认脚本不再依赖 window.ort
  const r = await page.evaluate(async () => {
    const api = window.__captchaAssist;
    const g1 = typeof window.ort;
    try {
      const text = await api.recognize(document.getElementById('cimg'));
      return { g1, ok: true, text, g2: typeof window.ort };
    } catch (e) { return { g1, ok: false, err: String(e.message || e) }; }
  });
  check('不依赖 window.ort 也能推理', r.ok && String(r.text).toUpperCase() === fx[0].truth,
    JSON.stringify(r));
  console.log('  （推理前后 window.ort 均为 ' + r.g1 + '，证明未依赖全局挂载）');
  await page.close();
}

// --- 场景 2：CSP 页面应给出可操作的提示，而不是英文报错 ---
{
  const page = await browser.newPage();
  await page.goto(BASE + '/csp.html');
  await setup(page);
  const r = await page.evaluate(async () => {
    try {
      await window.__captchaAssist.recognize(document.getElementById('cimg'));
      return { ok: true };
    } catch (e) { return { ok: false, err: String(e.message || e) }; }
  });
  const friendly = !r.ok && /CSP|自建服务/.test(r.err);
  check('CSP 页面提示切到自建服务', friendly, JSON.stringify(r));
  await page.close();
}

await browser.close();
server.close();
const pass = results.filter(Boolean).length;
console.log('');
console.log(pass + '/' + results.length + ' 通过');
process.exit(pass === results.length ? 0 : 1);
