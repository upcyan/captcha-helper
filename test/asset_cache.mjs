// 回归验收：运行时资源必须被缓存，否则每次打开页面都要重下 11MB+。
// 这条守护 3.4.0 修的「面板一直停在 下载运行时组件（1/3）」。
//
// 关键点：GM 存储的读写是**同步**的，真实油猴（GM_getValue/GM_setValue）如此。
// 所以这里用同步 XHR 搭一个跨页面持久、容量足够的存储替身——
// localStorage 容量只有 5MB，装不下 11MB 的 wasm，用它会得到假失败。
//
// 可用 SCRIPT 环境变量指定被测脚本（用来验证这条用例在旧版本上是红的）。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const SCRIPT_FILE = process.env.SCRIPT || 'captcha-helper.user.js';
const SCRIPT = fs.readFileSync(SCRIPT_FILE, 'utf8');
const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));
const COUNTS = {};

// 同步、跨页持久、容量足够的 GM 存储替身。
const STORE = new Map();

const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  const q = req.url.split('?')[1] || '';
  const name = path.basename(u);

  // GM 存储桥：GET 读、POST 写，全部同步。
  if (u === '/__store') {
    const k = new URLSearchParams(q).get('k');
    if (req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        STORE.set(k, body);
        res.writeHead(204); res.end();
      });
      return;
    }
    if (STORE.has(k)) {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(STORE.get(k));
      return;
    }
    res.writeHead(404); res.end();
    return;
  }

  COUNTS[name] = (COUNTS[name] || 0) + 1;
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
  const f = path.join('assets', name);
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
await new Promise(r => server.listen(8966, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8966';

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const ctx = await browser.newContext();

const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (ok ? '' : '  → ' + d)); };

const recognizeOnce = async () => {
  const page = await ctx.newPage();
  await page.goto(BASE + '/p.html');
  const r = await page.evaluate(async ({ script, base }) => {
    // 同步读取：GM_getValue 在真实油猴里是同步 API，必须同步返回。
    // 用同步 XHR 读 Node 侧的存储。
    window.GM_getValue = (k, d) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', '/__store?k=' + encodeURIComponent(k), false);
      try { xhr.send(); } catch (e) { return d; }
      if (xhr.status === 200 && xhr.responseText) return xhr.responseText;
      return d;
    };
    window.GM_setValue = (k, v) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', '/__store?k=' + encodeURIComponent(k), false);
      try { xhr.send(String(v)); } catch (e) {}
    };
    window.GM_registerMenuCommand = () => {};
    window.__CAPTCHA_ASSIST_NO_UI__ = true;
    const origFetch = window.fetch.bind(window);
    window.fetch = (u, o) => origFetch(String(u).replace(/^https:\/\/[^/]+.*\/([^/]+)$/, base + '/$1'), o);
    (0, eval)(script);
    const api = window.__captchaAssist;
    const t0 = performance.now();
    const text = await api.recognize(document.getElementById('cimg'));
    return { text, ms: Math.round(performance.now() - t0), logs: api.logs.map(l => l.kind + ' | ' + l.msg) };
  }, { script: SCRIPT, base: BASE });
  await page.close();
  return r;
};

// 第一次：完整下载
const r1 = await recognizeOnce();
check('首次识别成功', String(r1.text).toUpperCase() === fx[0].truth, JSON.stringify(r1).slice(0, 200));
const firstCounts = { ...COUNTS };
check('首次下载了 wasm 运行时组件', firstCounts['ort-wasm-simd-threaded.wasm'] === 1,
  'count=' + firstCounts['ort-wasm-simd-threaded.wasm']);

// 第二次：新页面（模拟重新打开标签页）——运行时组件不该再下载
const before = { ...COUNTS };
const r2 = await recognizeOnce();
check('第二次识别仍成功', String(r2.text).toUpperCase() === fx[0].truth, JSON.stringify(r2).slice(0, 200));
check('第二次不再下载 wasm 运行时组件',
  COUNTS['ort-wasm-simd-threaded.wasm'] === before['ort-wasm-simd-threaded.wasm'],
  'before=' + before['ort-wasm-simd-threaded.wasm'] + ' after=' + COUNTS['ort-wasm-simd-threaded.wasm']);
check('第二次不再下载 ORT 入口 js',
  COUNTS['ort.wasm.min.js'] === before['ort.wasm.min.js'],
  'before=' + before['ort.wasm.min.js'] + ' after=' + COUNTS['ort.wasm.min.js']);
check('第二次不再下载运行时胶水 mjs',
  COUNTS['ort-wasm-simd-threaded.mjs'] === before['ort-wasm-simd-threaded.mjs'],
  'before=' + before['ort-wasm-simd-threaded.mjs'] + ' after=' + COUNTS['ort-wasm-simd-threaded.mjs']);
check('第二次不再下载模型', COUNTS['captcha-ocr-int8.onnx'] === before['captcha-ocr-int8.onnx'],
  'before=' + before['captcha-ocr-int8.onnx'] + ' after=' + COUNTS['captcha-ocr-int8.onnx']);
check('第二次不再下载字符集', COUNTS['charset.json'] === before['charset.json'],
  'before=' + before['charset.json'] + ' after=' + COUNTS['charset.json']);

// 第三次：确认缓存稳定（不是偶然命中一次）
const r3 = await recognizeOnce();
check('第三次识别仍成功', String(r3.text).toUpperCase() === fx[0].truth, JSON.stringify(r3).slice(0, 200));
check('第三次依然零资源下载',
  COUNTS['ort-wasm-simd-threaded.wasm'] === firstCounts['ort-wasm-simd-threaded.wasm'] &&
  COUNTS['ort.wasm.min.js'] === firstCounts['ort.wasm.min.js'],
  JSON.stringify(COUNTS));

await browser.close();
server.close();
const pass = results.filter(Boolean).length;
console.log('');
console.log(pass + '/' + results.length + ' 通过');
process.exit(pass === results.length ? 0 : 1);
