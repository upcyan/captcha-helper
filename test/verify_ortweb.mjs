// 验证 onnxruntime-web(wasm) 能否跑通 ddddocr 的 int8 模型。
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ort = require('onnxruntime-web');

ort.env.wasm.numThreads = 1;
ort.env.wasm.simd = true;
ort.env.wasm.wasmPaths = path.join(process.cwd(), 'node_modules/onnxruntime-web/dist') + '/';

const { charset, cases } = JSON.parse(fs.readFileSync('test/ortweb_input.json', 'utf8'));
const modelPath = path.join(process.cwd(), '.venv/lib/python3.11/site-packages/ddddocr/common_old.onnx');

const session = await ort.InferenceSession.create(fs.readFileSync(modelPath), {
  executionProviders: ['wasm'],
  graphOptimizationLevel: 'all',
});
console.log('session inputs:', session.inputNames);

function ctcDecode(data, dims) {
  const T = dims[0];
  const C = dims[dims.length - 1];
  const out = [];
  let prev = -1;
  for (let t = 0; t < T; t++) {
    let best = 0;
    let bestV = -Infinity;
    for (let c = 0; c < C; c++) {
      const v = data[t * C + c];
      if (v > bestV) { bestV = v; best = c; }
    }
    if (best !== 0 && best !== prev) out.push(charset[best] || '?');
    prev = best;
  }
  return out.join('');
}

let pass = 0;
for (const c of cases) {
  const tensor = new ort.Tensor('float32', new Float32Array(c.data), c.shape);
  const res = await session.run({ [session.inputNames[0]]: tensor });
  const d = res[Object.keys(res)[0]];
  const text = ctcDecode(d.data, d.dims);
  const ok = text.toUpperCase() === c.truth;
  if (ok) pass++;
  console.log((ok ? 'PASS' : 'FAIL') + '  truth=' + c.truth + '  ort-web=' + text + '  dims=' + JSON.stringify(d.dims));
}
console.log('');
console.log(pass + '/' + cases.length + ' 与 Python 基准一致');
process.exit(pass === cases.length ? 0 : 1);
