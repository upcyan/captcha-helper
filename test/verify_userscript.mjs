// 验证纯前端脚本的核心链路：预置 ort + 模型，确认识别结果与基准一致。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { JSDOM, VirtualConsole } from 'jsdom';

const require = createRequire(import.meta.url);
const ort = require('onnxruntime-web');
ort.env.wasm.numThreads = 1;
// Windows 盘符路径必须转成 file:// URL，否则 ORT 的 ESM 加载器报 protocol 'e:'
ort.env.wasm.wasmPaths = pathToFileURL(path.join(process.cwd(), 'node_modules/onnxruntime-web/dist') + path.sep).href;

const SCRIPT = fs.readFileSync('captcha-helper.user.js', 'utf8');
const charset = JSON.parse(fs.readFileSync('assets/charset.json', 'utf8'));
const modelBuf = fs.readFileSync('assets/captcha-ocr-int8.onnx');
const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));

const vc = new VirtualConsole();
vc.on('jsdomError', (e) => { if (!String(e).includes('Not implemented')) console.error('jsdomError:', String(e).slice(0, 200)); });
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', {
  url: 'http://127.0.0.1:8000/demo.html',
  runScripts: 'outside-only',
  virtualConsole: vc,
});
const { window } = dom;

// 预置：模拟已经下载好的运行时与模型
window.eval('window.__CAPTCHA_ASSIST_NO_UI__ = true;');
window.ort = ort;
window.eval(`window.__PRELOAD__ = { charset: ${JSON.stringify(charset)}, model: null };`);

// 让脚本的下载与缓存调用走注入值
window.GM_getValue = (k, d) => {
  if (k.endsWith('_charset')) return JSON.stringify(charset);
  return d;
};
window.GM_setValue = () => {};
window.GM_xmlhttpRequest = undefined;

window.eval(SCRIPT);
const api = window.__captchaAssist;

// 直接测试 CTC 解码：用 Python 基准的张量
const { cases } = JSON.parse(fs.readFileSync('test/ortweb_input.json', 'utf8'));
let pass = 0, total = 0;
for (const c of cases) {
  total++;
  const session = await ort.InferenceSession.create(modelBuf, { executionProviders: ['wasm'] });
  const tensor = new ort.Tensor('float32', new Float32Array(c.data), c.shape);
  const res = await session.run({ [session.inputNames[0]]: tensor });
  const d = res[Object.keys(res)[0]];
  const text = api.ctcDecode(d.data, d.dims, charset);
  const ok = text.toUpperCase() === c.truth;
  if (ok) pass++;
  console.log((ok ? 'PASS' : 'FAIL') + '  脚本内 ctcDecode truth=' + c.truth + ' got=' + text);
}
console.log('');
console.log(pass + '/' + total + ' 脚本内解码器与基准一致');
process.exit(pass === total ? 0 : 1);
