// 在 jsdom 中加载油猴脚本，接真实本地识别服务，验证「发现 → 识别 → 填入」整条链路。
import { readFileSync } from 'node:fs';
import { JSDOM, VirtualConsole } from 'jsdom';

const SCRIPT = readFileSync(new URL('../captcha-helper.user.js', import.meta.url), 'utf8');
const ENDPOINT = process.env.OCR_ENDPOINT || 'http://127.0.0.1:8848/ocr';

// 用 SVG 生成一张带固定文本的图片，避免依赖外部文件。
function dataUrlSvg(text) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="40">' +
    '<rect width="120" height="40" fill="#fff"/>' +
    '<text x="12" y="30" font-family="DejaVu Sans, sans-serif" font-size="28" font-weight="bold" fill="#222">' + text + '</text></svg>';
  return 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
}

function makeDom(bodyHtml) {
  const vc = new VirtualConsole();
  vc.on('jsdomError', () => {});
  return new JSDOM('<!doctype html><html><head></head><body>' + bodyHtml + '</body></html>', {
    url: 'http://127.0.0.1:8000/demo.html',
    runScripts: 'outside-only',
    virtualConsole: vc,
    pretendToBeVisual: true,
  });
}

function withNode(dom, fn) {
  const { window } = dom;
  window.eval('window.__CAPTCHA_ASSIST_NO_UI__ = true;');
  // jsdom 无 GM_* API，脚本会退回 fetch；给它一个 Node 的 fetch。
  window.fetch = (...a) => fetch(...a);
  window.eval(SCRIPT);
  return fn(window);
}

const cases = [];
function check(name, cond, detail) {
  cases.push({ name, ok: !!cond, detail });
}

// --- 用例 1：经典 form + img 验证码 + maxlength=4 输入框 ---
{
  const dom = makeDom(
    '<form><input type="text" name="user"><div class="cap">' +
    '<input type="text" name="captcha" maxlength="4">' +
    '<img id="cimg" alt="验证码" src="' + dataUrlSvg('A7K2') + '"></div></form>'
  );
  const res = await withNode(dom, async (w) => {
    const found = w.__captchaAssist.findCaptchas(w.document);
    const fill = w.document.querySelector('input[name=captcha]');
    const dataUrl = found.length ? await w.__captchaAssist.toDataUrl(found[0].media) : '';
    return { found: found.map((f) => ({ score: f.score, input: f.input && f.input.name })), dataUrl, fill: !!fill };
  });
  check('用例1 能找到验证码图与输入框', res.found.length === 1 && res.found[0].input === 'captcha', JSON.stringify(res.found));
  check('用例1 能取到图片 dataURL', res.dataUrl.startsWith('data:image/svg+xml'), res.dataUrl.slice(0, 40));
  dom.window.close();
}

// --- 用例 2：没有关键词、靠位置+尺寸识别；输入框在图片右边 ---
{
  const dom = makeDom(
    '<div><input type="text" name="vcode" maxlength="5"><img src="' + dataUrlSvg('B3M9') + '" width="100" height="34"></div>' +
    '<div><input type="text" name="search"><img src="/logo.png" width="200" height="60"></div>'
  );
  const res = await withNode(dom, (w) => {
    const found = w.__captchaAssist.findCaptchas(w.document);
    return found.map((f) => ({ score: f.score, input: f.input && f.input.name, src: (f.media.getAttribute('src') || '').slice(0, 20) }));
  });
  check('用例2 只命中验证码图，不错认 logo', res.length >= 1 && res[0].input === 'vcode', JSON.stringify(res));
  dom.window.close();
}

// --- 用例 3：真实调用本地服务，检查识别结果与填入 ---
{
  const fx = JSON.parse(readFileSync(new URL('./fixtures/fixtures.json', import.meta.url), 'utf8'))[0];
  const dom = makeDom(
    '<form id="f"><input type="text" name="captcha" maxlength="4" id="cap-input">' +
    '<img id="cap-img" width="120" height="40" src="' + fx.dataUrl + '"></form>'
  );
  const res = await withNode(dom, async (w) => {
    const found = w.__captchaAssist.findCaptchas(w.document);
    if (!found.length) return { err: 'not found' };
    const dataUrl = await w.__captchaAssist.toDataUrl(found[0].media);
    let text = null;
    let error = null;
    try {
      const r = await fetch(ENDPOINT, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: dataUrl }),
      });
      const j = await r.json();
      text = j.text;
    } catch (e) { error = String(e); }
    if (text) w.__captchaAssist.fillInput(found[0].input, w.__captchaAssist.cleanText(text).toUpperCase());
    return { text, error, value: w.document.querySelector('#cap-input').value };
  });
  check('用例3 服务返回了图片里的文字', String(res.text).toUpperCase() === fx.truth, JSON.stringify(res));
  check('用例3 识别结果写进了输入框', res.value === fx.truth, 'value=' + res.value);
  dom.window.close();
}

// --- 用例 4：cleanText 过滤 ---
{
  const dom = makeDom('<div></div>');
  const res = await withNode(dom, (w) => [
    w.__captchaAssist.cleanText(' A 7-k2 '),
    w.__captchaAssist.cleanText('ab\ncd'),
    w.__captchaAssist.cleanText('中文验证'),
  ]);
  check('用例4 cleanText 去掉空格与符号', res[0] === 'A7k2', res[0]);
  check('用例4 cleanText 去掉换行', res[1] === 'abcd', res[1]);
  check('用例4 cleanText 保留中文', res[2] === '中文验证', res[2]);
  dom.window.close();
}

// --- 用例 5：隐藏的验证码图不应该被选中 ---
{
  const dom = makeDom(
    '<div style="display:none"><img id="hidden" src="' + dataUrlSvg('ZZZZ') + '" width="100" height="34"></div>' +
    '<div style="display:none"><input type="text" name="captcha" maxlength="4"></div>'
  );
  const res = await withNode(dom, (w) => w.__captchaAssist.findCaptchas(w.document).map((f) => f.media.id));
  check('用例5 跳过隐藏的图片', !res.includes('hidden'), JSON.stringify(res));
  dom.window.close();
}

let pass = 0;
for (const c of cases) {
  console.log((c.ok ? 'PASS  ' : 'FAIL  ') + c.name + (c.ok ? '' : '  → ' + c.detail));
  if (c.ok) pass++;
}
console.log('\n' + pass + '/' + cases.length + ' 通过');
process.exit(pass === cases.length ? 0 : 1);