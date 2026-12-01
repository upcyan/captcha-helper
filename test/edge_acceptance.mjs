// Edge 实机验收：把 userscript 作为「未打包扩展」装进真实 Microsoft Edge，
// 在本地页面上走完用户真实路径——点悬浮条 → 点「立即识别」→ 下载资源 → 推理 → 填框。
// 与 browser_*.mjs 的区别：那些用 Playwright 自带 Chromium 且用 evaluate 注入脚本，
// 这个用机器上装的 Edge 二进制 + content_scripts 注入，能验到扩展沙箱与版本差异。
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { chromium } from 'playwright';

const EDGE = process.env.EDGE_PATH ||
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const EXT_DIR = path.resolve('.edge-ext');
const SHOT_DIR = path.resolve('test/artifacts');
const PORT = 8979;
const BASE = 'http://127.0.0.1:' + PORT;
const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));

// ---------- 扩展：content script 注入到 MAIN world，GM_* 用内存 shim ----------
fs.rmSync(EXT_DIR, { recursive: true, force: true });
fs.mkdirSync(EXT_DIR, { recursive: true });
fs.writeFileSync(path.join(EXT_DIR, 'manifest.json'), JSON.stringify({
  manifest_version: 3,
  name: 'CAPTCHA Assist acceptance harness',
  version: '0.0.0',
  content_scripts: [{
    matches: ['http://127.0.0.1/*'],
    js: ['gm-shim.js', 'captcha-helper.user.js'],
    run_at: 'document_idle',
    world: 'MAIN',
    all_frames: false,
  }],
}, null, 2));
fs.writeFileSync(path.join(EXT_DIR, 'gm-shim.js'), `
// 最小 GM_* 兼容层：只覆盖脚本用到的存储与菜单 API。
// 真实油猴里模型落在 GM 存储（IndexedDB/文件）；这里放内存，够验下载-校验-推理-复用链路。
(() => {
  const store = Object.create(null);
  window.GM_getValue = (k, d) => (k in store ? store[k] : d);
  window.GM_setValue = (k, v) => { store[k] = v; };
  window.GM_deleteValue = (k) => { delete store[k]; };
  window.GM_registerMenuCommand = () => {};
})();
`);
fs.copyFileSync('captcha-helper.user.js', path.join(EXT_DIR, 'captcha-helper.user.js'));

// ---------- 本地站点：真实登录表单 + 真实验证码图 ----------
const HITS = [];
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  HITS.push(u);
  if (u === '/login') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><html><head><meta charset="utf-8"><title>登录</title>
<style>body{font:14px/1.6 system-ui;background:#f5f5f7;margin:0;padding:40px}
form{width:320px;margin:0 auto;background:#fff;padding:24px;border-radius:10px;box-shadow:0 4px 20px rgba(0,0,0,.08)}
label{display:block;color:#555;margin:10px 0 4px}input[type=text],input[type=password]{width:100%;box-sizing:border-box;padding:7px;border:1px solid #d7d7dd;border-radius:6px}
.cap{display:flex;gap:8px;align-items:center;margin-top:4px}.cap input{flex:1}button{margin-top:18px;width:100%;padding:9px;border:0;border-radius:6px;background:#1b6cff;color:#fff;font-size:14px}
</style></head><body>
<form id="f">
  <label>账号</label><input type="text" name="user" value="demo">
  <label>密码</label><input type="password" name="pass" value="secret">
  <label>验证码</label>
  <div class="cap"><input type="text" name="captcha" id="captcha" maxlength="4" placeholder="请输入验证码">
  <img id="cimg" alt="验证码" width="120" height="40" src="/cap.png"></div>
  <button type="submit">登录</button>
</form>
</body></html>`);
    return;
  }
  if (u === '/cap.png') {
    res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
    res.end(Buffer.from(fx[0].dataUrl.split(',')[1], 'base64'));
    return;
  }
  const f = path.join('assets', path.basename(u));
  if (fs.existsSync(f)) {
    const ext = path.extname(f);
    const mime = ext === '.mjs' ? 'text/javascript' : ext === '.wasm' ? 'application/wasm'
      : ext === '.json' ? 'application/json' : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime, 'Access-Control-Allow-Origin': '*' });
    res.end(fs.readFileSync(f));
    return;
  }
  res.writeHead(404); res.end('no');
});
await new Promise(r => server.listen(PORT, '127.0.0.1', r));

const results = [];
const check = (name, ok, detail) => results.push({ name, ok: !!ok, detail });

// 资源走本地镜像：脚本照旧按自己的下载源发请求，我们把这些 URL 接到仓库里
// 与 Release 字节一致的 assets（SHA-256 校验真实执行）。这样验收不受公司网络影响。
const ROUTED = [];
const REAL_NET = process.env.EDGE_REAL_NET === '1';
const ASSET_RE = /\/(captcha-ocr-int8\.onnx|ort\.wasm\.min\.js|ort-wasm-simd-threaded\.(?:mjs|wasm)|charset\.json)(?:\?.*)?$/;
async function routeAssets(ctx) {
  if (REAL_NET) { console.log('EDGE_REAL_NET=1：不接管资源，走真实下载源'); return; }
  await ctx.route(ASSET_RE, async (route) => {
    const name = route.request().url().match(ASSET_RE)[1];
    ROUTED.push(name);
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': name.endsWith('.json') ? 'application/json' : 'application/octet-stream' },
      body: fs.readFileSync(path.join('assets', name)),
    });
  });
}

// ---------- 启动真实 Edge ----------
const userDataDir = path.resolve('.edge-profile');
fs.rmSync(userDataDir, { recursive: true, force: true });
const launchOpts = {
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-extensions-except=' + EXT_DIR,
    '--load-extension=' + EXT_DIR,
  ],
  viewport: { width: 1100, height: 760 },
};

let ctx = await chromium.launchPersistentContext(userDataDir, {
  executablePath: fs.existsSync(EDGE) ? EDGE : undefined,
  channel: fs.existsSync(EDGE) ? undefined : 'msedge',
  ...launchOpts,
});
await routeAssets(ctx);
let page = await ctx.newPage();
await page.goto(BASE + '/login', { waitUntil: 'load' });

// 无头模式下旧版 Edge 不加载扩展 → 退回有头模式再试一次（验收场景允许弹窗）
let injected = await page.waitForSelector('#ca-root', { timeout: 4000 }).then(() => true).catch(() => false);
if (!injected) {
  console.log('无头模式未加载扩展，改用有头 Edge 重试…');
  await ctx.close();
  ctx = await chromium.launchPersistentContext(userDataDir, {
    executablePath: fs.existsSync(EDGE) ? EDGE : undefined,
    channel: fs.existsSync(EDGE) ? undefined : 'msedge',
    ...launchOpts,
    headless: false,
  });
  await routeAssets(ctx);
  page = await ctx.newPage();
  await page.goto(BASE + '/login', { waitUntil: 'load' });
  injected = await page.waitForSelector('#ca-root', { timeout: 8000 }).then(() => true).catch(() => false);
}

const ua = await page.evaluate(() => navigator.userAgent);
check('运行在真实 Microsoft Edge', /Edg\//.test(ua), ua);
check('userscript 作为扩展注入成功', injected, injected ? '' : '未找到 #ca-root');
check('加载后未自动请求推理资源', !HITS.some(u => /ort\.wasm|ort-wasm|charset\.json/.test(u)),
  HITS.filter(u => /ort\.wasm|ort-wasm|charset\.json/.test(u)).join(','));

// 复现真实操作：点悬浮条展开面板，再点「立即识别」
await page.click('#ca-pill');
await page.waitForSelector('#ca-body.ca-open', { timeout: 3000 });
check('悬浮条可展开面板', true);

const t0 = Date.now();
await page.click('#ca-scan');
const filled = await page.waitForFunction(
  () => document.getElementById('captcha').value.length > 0, null, { timeout: 60000 }
).then(() => true).catch(() => false);
const firstMs = Date.now() - t0;

const value = await page.inputValue('#captcha');
check('首次识别把结果写进输入框', filled && value.toUpperCase() === fx[0].truth,
  'got=' + JSON.stringify(value) + ' 首轮=' + firstMs + 'ms');
check('首轮完成下载 + 校验 + 推理', filled, firstMs + 'ms');

const uniqueAssets = [...new Set(ROUTED)];
check('推理资源逐项取回并校验通过', uniqueAssets.length >= 3 &&
  uniqueAssets.includes('captcha-ocr-int8.onnx') && uniqueAssets.includes('ort-wasm-simd-threaded.wasm'),
  uniqueAssets.join(','));

// 第二次：走会话复用，不应再下载
const before = ROUTED.length;
await page.fill('#captcha', '');
const t1 = Date.now();
await page.click('#ca-scan');
await page.waitForFunction(
  () => document.getElementById('captcha').value.length > 0, null, { timeout: 20000 }
).catch(() => {});
const secondMs = Date.now() - t1;
const refill = await page.inputValue('#captcha');
check('二次识别命中会话缓存', ROUTED.length === before && refill.toUpperCase() === fx[0].truth,
  '新增下载=' + (ROUTED.length - before) + ' 二次=' + secondMs + 'ms');

// 诊断面板
await page.click('#ca-diag');
await page.waitForFunction(
  () => (document.getElementById('ca-log') || {}).textContent?.includes('自检结束'), null, { timeout: 5000 }
).catch(() => {});
const logText = await page.evaluate(() => (document.getElementById('ca-log') || {}).textContent || '');
check('诊断面板输出完整', /开始自检/.test(logText) && /自检结束/.test(logText),
  logText.split('自检结束')[0].slice(-60));

// 截图留证
fs.mkdirSync(SHOT_DIR, { recursive: true });
const shot = path.join(SHOT_DIR, 'edge-acceptance.png');
await page.screenshot({ path: shot, fullPage: false });

await ctx.close();
server.close();

let pass = 0;
for (const r of results) {
  console.log((r.ok ? 'PASS  ' : 'FAIL  ') + r.name + (r.ok || !r.detail ? '' : '  → ' + r.detail));
  if (r.ok) pass++;
}
console.log('\n' + pass + '/' + results.length + ' 通过  ·  截图：' + path.relative(process.cwd(), shot));
process.exit(pass === results.length ? 0 : 1);
