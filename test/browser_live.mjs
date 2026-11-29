// 最严苛的验证：不预置任何资源，让脚本自己从 GitHub 下载、校验、缓存、推理。
import fs from 'node:fs';
import { chromium } from 'playwright';

const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));
const SCRIPT = fs.readFileSync('captcha-helper.user.js', 'utf8');

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const page = await browser.newPage();
page.on('console', m => { const s = m.text(); if (s.includes('验证码助手')) console.log('  [page]', s.slice(0, 150)); });
page.on('pageerror', e => console.log('  [pageerror]', String(e).slice(0, 200)));

await page.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body>' +
  '<form><input type="text" name="captcha" maxlength="4" id="ci">' +
  '<img id="cimg" width="120" height="40"></form></body></html>');

// 图片走 dataURL，避免依赖本地服务器；资源则真的从 GitHub 取
await page.evaluate((d) => { document.getElementById('cimg').src = d; },
  fx[0].dataUrl);

await page.evaluate((script) => {
  window.__CAPTCHA_ASSIST_NO_UI__ = true;
  const store = {};
  window.GM_getValue = (k, d) => (k in store ? store[k] : d);
  window.GM_setValue = (k, v) => { store[k] = v; };
  window.__STORE__ = store;
  (0, eval)(script);
}, SCRIPT);

console.log('开始首轮识别（会下载约 9.4MB 资源）…');
const t0 = Date.now();
const r1 = await page.evaluate(async () => {
  try {
    const api = window.__captchaAssist;
    const text = await api.recognize(document.getElementById('cimg'));
    return { ok: true, text };
  } catch (e) { return { ok: false, err: String(e && e.message || e) }; }
});
const t1 = Date.now();
console.log('首轮:', JSON.stringify(r1), ((t1 - t0) / 1000).toFixed(1) + 's');

if (!r1.ok) { await browser.close(); process.exit(1); }

// 第二轮：应完全走缓存，不联网
const t2 = Date.now();
const r2 = await page.evaluate(async () => {
  const api = window.__captchaAssist;
  const text = await api.recognize(document.getElementById('cimg'));
  const stored = Object.keys(window.__STORE__);
  return { text, stored };
});
const t3 = Date.now();
console.log('第二轮:', JSON.stringify(r2), ((t3 - t2) / 1000).toFixed(2) + 's');

const pass1 = String(r1.text).toUpperCase() === fx[0].truth;
const pass2 = String(r2.text).toUpperCase() === fx[0].truth;
const cached = r2.stored.some(k => k.includes('model'));
console.log('');
console.log((pass1 ? 'PASS' : 'FAIL') + '  从 GitHub 下载资源后识别正确');
console.log((pass2 ? 'PASS' : 'FAIL') + '  二次识别（走缓存）正确');
console.log((cached ? 'PASS' : 'FAIL') + '  模型已写入油猴存储可离线复用');

await browser.close();
process.exit(pass1 && pass2 && cached ? 0 : 1);
