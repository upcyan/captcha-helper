// 对比浏览器式预处理（双线性缩放 + 灰度）与 Python LANCZOS 的识别差异。
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { PNG } from 'pngjs';

const require = createRequire(import.meta.url);
const ort = require('onnxruntime-web');
ort.env.wasm.numThreads = 1;
// Windows 盘符路径必须转成 file:// URL，否则 ORT 的 ESM 加载器报 protocol 'e:'
ort.env.wasm.wasmPaths = pathToFileURL(path.join(process.cwd(), 'node_modules/onnxruntime-web/dist') + path.sep).href;

const charset = JSON.parse(fs.readFileSync('assets/charset.json', 'utf8'));
const model = fs.readFileSync('assets/captcha-ocr-int8.onnx');
const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] });

// 浏览器 canvas 的缩放：双线性插值 + 灰度（canvas 的灰度用 luminance 权重）
function prepBrowser(png) {
  const { width, height, data } = png;
  const th = 64;
  const tw = Math.round(width * (th / height));
  const out = new Float32Array(tw * th);
  for (let y = 0; y < th; y++) {
    const sy = (y + 0.5) * (height / th) - 0.5;
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(height - 1, y0 + 1);
    const fy = Math.min(1, Math.max(0, sy - y0));
    for (let x = 0; x < tw; x++) {
      const sx = (x + 0.5) * (width / tw) - 0.5;
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(width - 1, x0 + 1);
      const fx = Math.min(1, Math.max(0, sx - x0));
      const px = (xx, yy) => {
        const i = (yy * width + xx) * 4;
        // ITU-R BT.601 亮度，与 canvas convertToBlur / PIL 'L' 一致
        return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      };
      const v =
        px(x0, y0) * (1 - fx) * (1 - fy) +
        px(x1, y0) * fx * (1 - fy) +
        px(x0, y1) * (1 - fx) * fy +
        px(x1, y1) * fx * fy;
      out[y * tw + x] = v / 255;
    }
  }
  return { data: out, shape: [1, 1, th, tw] };
}

function ctcDecode(data, dims) {
  const T = dims[0];
  const C = dims[dims.length - 1];
  const out = [];
  let prev = -1;
  for (let t = 0; t < T; t++) {
    let best = 0, bestV = -Infinity;
    for (let c = 0; c < C; c++) { const v = data[t * C + c]; if (v > bestV) { bestV = v; best = c; } }
    if (best !== 0 && best !== prev) out.push(charset[best] || '?');
    prev = best;
  }
  return out.join('');
}

const fx = JSON.parse(fs.readFileSync('test/fixtures/fixtures.json', 'utf8'));
let pass = 0;
for (const item of fx) {
  const buf = Buffer.from(item.dataUrl.split(',')[1], 'base64');
  const png = PNG.sync.read(buf);
  const p = prepBrowser(png);
  const res = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', p.data, p.shape) });
  const d = res[Object.keys(res)[0]];
  const text = ctcDecode(d.data, d.dims);
  const ok = text.toUpperCase() === item.truth;
  if (ok) pass++;
  console.log((ok ? 'PASS' : 'FAIL') + '  truth=' + item.truth + '  浏览器式预处理=' + text);
}
console.log('');
console.log(pass + '/' + fx.length + ' 通过（JS 双线性 + BT.601 灰度）');
