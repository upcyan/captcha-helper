// 校验纯 JS SHA-256 输出与 ASSETS 期望值一致
import fs from 'node:fs';
import http from 'node:http';
import { chromium } from 'playwright';

const SCRIPT = fs.readFileSync('captcha-helper.user.js', 'utf8');
const modelBytes = new Uint8Array(fs.readFileSync('assets/captcha-ocr-int8.onnx'));

const server = http.createServer((req, res) => { res.writeHead(200); res.end('ok'); });
await new Promise(r => server.listen(8979, '127.0.0.1', r));

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto('http://127.0.0.1:8979/');
const payload = { script: SCRIPT, modelBytes: Array.from(modelBytes) };
const out = await page.evaluate(async (p) => {
  const store = {};
  window.GM_getValue = (k, d) => (k in store ? store[k] : d);
  window.GM_setValue = (k, v) => { store[k] = v; };
  window.__CAPTCHA_ASSIST_NO_UI__ = true;
  (0, eval)(p.script);
  const api = window.__captchaAssist;
  const model = new Uint8Array(p.modelBytes);
  return {
    empty: await api.sha256Hex(new Uint8Array(0)),
    abc: await api.sha256Hex(new TextEncoder().encode('abc')),
    model: await api.sha256Hex(model),
  };
}, payload);

console.log(JSON.stringify(out, null, 2));
const checks = [
  ['empty', out.empty === 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'],
  ['abc', out.abc === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ['model', out.model === 'b8f2ad9cbc1f2e3922a6cb9459e30824e7e2467f3fb4fd61420640e34ea0bf68'],
];
let pass = 0;
for (const [n, ok] of checks) { console.log((ok ? 'PASS  ' : 'FAIL  ') + n); if (ok) pass++; }
await browser.close(); server.close();
process.exit(pass === checks.length ? 0 : 1);
