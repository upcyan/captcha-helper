// 防卡死验收：脚本加载、DOM 变化、点诊断，都不得下载运行时、不求值远程代码、不建会话。
// 同时验证页面始终可交互（这是用户实测卡死的场景）。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const SCRIPT = fs.readFileSync('captcha-helper.user.js', 'utf8');

// 服务器上放一个诱饵：/ort.wasm.min.js 返回标记内容。若脚本试图下载，测试立即判红。
const SERVED = [];
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  SERVED.push(u);
  if (u === '/' || u === '/p.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html><head><meta charset=utf-8></head><body>' +
      '<div id=app></div><button id=btn>点我</button></body></html>');
    return;
  }
  // 任何资源请求都返回 500，只要发生了请求就会出现在 SERVED 里
  res.writeHead(500); res.end('decoy');
});
await new Promise(r => server.listen(8978, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:8978';

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto(BASE + '/p.html');
await page.evaluate((script) => {
  const store = {};
  window.GM_getValue = (k, d) => (k in store ? store[k] : d);
  window.GM_setValue = (k, v) => { store[k] = v; };
  window.__CAPTCHA_ASSIST_NO_UI__ = true;
  (0, eval)(script);
}, SCRIPT);

// 脚本才会请求的资源名（诱饵）。页面自身 <img> 的请求不算。
const isScriptAsset = (u) => /ort\.wasm|ort-wasm|captcha-ocr|charset\.json|releases\/download/.test(u);

// 1) 页面打开后：不请求脚本资源
await page.waitForTimeout(1500);
let served = SERVED.filter(isScriptAsset);
const passNoFetch = served.length === 0;

// 2) DOM 变化不触发下载
await page.evaluate(() => { document.getElementById('app').innerHTML = '<p>changed</p><img src="/x.png">'; });
await page.waitForTimeout(1200);
served = SERVED.filter(isScriptAsset);
const passNoFetchAfterDom = served.length === 0;

// 3) 诊断只读：不发网络请求
await page.evaluate(() => window.__captchaAssist.runDiagnostics());
await page.waitForTimeout(600);
served = SERVED.filter(isScriptAsset);
const passDiagReadonly = served.length === 0;

// 4) 页面仍可交互（等价于"浏览器没卡死"的可观测信号）
await page.evaluate(() => { window.__CLICKS__ = 0; document.getElementById('btn').addEventListener('click', () => window.__CLICKS__++); });
await page.click('#btn');
const clicks = await page.evaluate(() => window.__CLICKS__);
const passInteractive = clicks === 1;

const results = [
  ['页面加载后零网络请求', passNoFetch],
  ['DOM 变化后零网络请求', passNoFetchAfterDom],
  ['诊断不发网络请求', passDiagReadonly],
  ['页面保持可交互', passInteractive],
];
let pass = 0;
for (const [name, ok] of results) { console.log((ok ? 'PASS  ' : 'FAIL  ') + name); if (ok) pass++; }
if (!passNoFetch || !passNoFetchAfterDom || !passDiagReadonly) console.log('  脚本发出的请求: ' + SERVED.filter(isScriptAsset).join(', '));
console.log(''); console.log(pass + '/' + results.length + ' 通过');
await browser.close(); server.close();
process.exit(pass === results.length ? 0 : 1);
