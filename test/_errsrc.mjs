// "Cannot convert undefined to a BigInt" 到底是谁抛的？
import { chromium } from 'playwright';
const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.goto('about:blank');
const out = await page.evaluate(() => {
  const r = {};
  // 1) BigInt(undefined)
  try { BigInt(undefined); r.bigintUndefined = 'ok'; }
  catch (e) { r.bigintUndefined = 'ERR ' + e.message; }

  // 2) BigInt64Array.from 元素为 undefined
  try { BigInt64Array.from([1, undefined], BigInt); r.fromUndefined = 'ok'; }
  catch (e) { r.fromUndefined = 'ERR ' + e.message; }

  // 3) 正常
  try { BigInt64Array.from([1, 2], BigInt); r.fromOk = 'ok'; }
  catch (e) { r.fromOk = 'ERR ' + e.message; }

  // 4) dims 里有 undefined 时 toBigInt
  try { const a = [1, undefined]; a.map(x => BigInt(x)); r.mapUndef = 'ok'; }
  catch (e) { r.mapUndef = 'ERR ' + e.message; }

  return r;
});
console.log(JSON.stringify(out, null, 2));
await browser.close();
