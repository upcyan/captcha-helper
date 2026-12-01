// 真实站点验收：在 Edge 里打开指定登录页，走「点悬浮条 → 立即识别」，
// 检查是否定位到验证码、是否把结果填进对应输入框，并留图存证。
// 用法：SITE_URL=http://... node test/edge_live_site.mjs
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const EDGE = process.env.EDGE_PATH ||
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const SITE = process.env.SITE_URL || 'http://59.203.212.242:8001/authenticate/login';
const EXT_DIR = path.resolve('.edge-ext-live');
const SHOT_DIR = path.resolve('test/artifacts');
const REAL_NET = process.env.EDGE_REAL_NET === '1';

// 扩展：content script 以 MAIN world 注入，GM_* 用内存 shim（够跑通识别链路）
fs.rmSync(EXT_DIR, { recursive: true, force: true });
fs.mkdirSync(EXT_DIR, { recursive: true });
fs.writeFileSync(path.join(EXT_DIR, 'manifest.json'), JSON.stringify({
  manifest_version: 3,
  name: 'CAPTCHA Assist live-site harness',
  version: '0.0.0',
  content_scripts: [{
    matches: ['http://*/*', 'https://*/*'],
    js: ['gm-shim.js', 'captcha-helper.user.js'],
    run_at: 'document_idle',
    world: 'MAIN',
    all_frames: false,
  }],
}, null, 2));
fs.writeFileSync(path.join(EXT_DIR, 'gm-shim.js'), `
(() => {
  const store = Object.create(null);
  window.GM_getValue = (k, d) => (k in store ? store[k] : d);
  window.GM_setValue = (k, v) => { store[k] = v; };
  window.GM_deleteValue = (k) => { delete store[k]; };
  window.GM_registerMenuCommand = () => {};
})();
`);
fs.copyFileSync('captcha-helper.user.js', path.join(EXT_DIR, 'captcha-helper.user.js'));

const ROUTED = [];
const ASSET_RE = /\/(captcha-ocr-int8\.onnx|ort\.wasm\.min\.js|ort-wasm-simd-threaded\.(?:mjs|wasm)|charset\.json)(?:\?.*)?$/;

const userDataDir = path.resolve('.edge-profile-live');
fs.rmSync(userDataDir, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(userDataDir, {
  executablePath: fs.existsSync(EDGE) ? EDGE : undefined,
  channel: fs.existsSync(EDGE) ? undefined : 'msedge',
  headless: true,
  viewport: { width: 1280, height: 820 },
  ignoreHTTPSErrors: true,
  args: ['--no-sandbox', '--disable-extensions-except=' + EXT_DIR, '--load-extension=' + EXT_DIR],
});

// FAKE_BIGINT=1：注入一个"看起来像函数、语义不对"的 BigInt，复现安全软件 polyfill
// （卡巴斯基网页防护就这么干：typeof 是 function，BigInt(1) 返回的不是 bigint）。
if (process.env.FAKE_BIGINT === '1') {
  await ctx.addInitScript(() => {
    const Native = window.BigInt;
    function FakeBigInt(v) { this.value = String(v); }
    FakeBigInt.asIntN = Native.asIntN;
    FakeBigInt.asUintN = Native.asUintN;
    FakeBigInt.prototype.toString = function () { return this.value; };
    Object.defineProperty(window, 'BigInt', { value: FakeBigInt, writable: true, configurable: true });
  });
  console.log('已注入假 BigInt（模拟安全软件 polyfill）');
}

// FAKE_BIGINT=1：注入一个"看起来像函数、语义不对"的 BigInt，复现安全软件 polyfill
// （卡巴斯基网页防护就这么干：typeof 是 function，BigInt(1) 返回的不是 bigint）。
if (process.env.FAKE_BIGINT === '1') {
  await ctx.addInitScript(() => {
    const Native = window.BigInt;
    function FakeBigInt(v) { this.value = String(v); }
    FakeBigInt.asIntN = Native.asIntN;
    FakeBigInt.asUintN = Native.asUintN;
    FakeBigInt.prototype.toString = function () { return this.value; };
    Object.defineProperty(window, 'BigInt', { value: FakeBigInt, writable: true, configurable: true });
  });
  console.log('已注入假 BigInt（模拟安全软件 polyfill）');
}

// 资源从仓库本地镜像取（与 Release 字节一致，SHA-256 校验照旧）；EDGE_REAL_NET=1 时走真实源
if (!REAL_NET) {
  await ctx.route(ASSET_RE, async (route) => {
    const name = route.request().url().match(ASSET_RE)[1];
    ROUTED.push(name);
    await route.fulfill({ status: 200, body: fs.readFileSync(path.join('assets', name)) });
  });
}

const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 160)); });

fs.mkdirSync(SHOT_DIR, { recursive: true });
console.log('打开：' + SITE);
await page.goto(SITE, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForSelector('#ca-root', { timeout: 15000 });
await page.waitForTimeout(800);

const env = JSON.parse(await page.evaluate(() => JSON.stringify({
  ua: navigator.userAgent,
  secure: window.isSecureContext,
  subtle: !!(window.crypto && window.crypto.subtle),
  title: document.title,
})));
console.log('环境：' + JSON.stringify(env));

// 目标验证码结构（该站点为 #code + #codeImg）
const target = JSON.parse(await page.evaluate(() => {
  const img = document.querySelector('#codeImg') || document.querySelector('img[src*=ode]');
  const input = document.querySelector('#code');
  return JSON.stringify({
    img: img ? { src: img.src, w: img.width, h: img.height, id: img.id } : null,
    input: input ? { id: input.id, name: input.name, maxlength: input.maxLength } : null,
  });
}));
console.log('站点验证码：' + JSON.stringify(target));

// 存图存证（同源可直接 canvas 导出）
if (target.img) {
  const dataUrl = await page.evaluate(async () => {
    const img = document.querySelector('#codeImg');
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return c.toDataURL('image/png');
  });
  fs.writeFileSync(path.join(SHOT_DIR, 'site-captcha.png'), Buffer.from(dataUrl.split(',')[1], 'base64'));
}

await page.screenshot({ path: path.join(SHOT_DIR, 'edge-live-before.png') });

// 真实操作序列
await page.click('#ca-pill');
await page.waitForSelector('#ca-body.ca-open', { timeout: 5000 });
const t0 = Date.now();
await page.click('#ca-scan');
// 该页面会破坏 Playwright 的对象序列化（对象/数组回传变 undefined），只用原始值轮询
let got = '';
const deadline = Date.now() + 120000;
while (Date.now() < deadline) {
  got = await page.inputValue('#code').catch(() => '');
  if (got) break;
  await page.waitForTimeout(250);
}
const ms = Date.now() - t0;

const panelText = await page.evaluate(() => {
  const el = document.getElementById('ca-log');
  return el ? el.textContent : '';
});
const panelLog = panelText.split('\n').filter(Boolean).slice(0, 8);
await page.screenshot({ path: path.join(SHOT_DIR, 'edge-live-after.png') });

await ctx.close();

const pass = !!got && got.length >= 3;
console.log((pass ? 'PASS  ' : 'FAIL  ') + '识别并填入 #code：' + JSON.stringify(got) + '  ' + ms + 'ms');
console.log('下载资源：' + ([...new Set(ROUTED)].join(',') || (REAL_NET ? '真实网络' : '无')));
console.log('面板日志：');
panelLog.forEach(l => console.log('  ' + l));
if (consoleErrors.length) console.log('页面 console error：' + consoleErrors.slice(0, 3).join(' | '));
console.log('截图：' + path.relative(process.cwd(), path.join(SHOT_DIR, 'edge-live-after.png')));
process.exit(pass ? 0 : 1);
