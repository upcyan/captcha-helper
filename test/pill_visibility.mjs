// 验证：默认 @match 已停用；隐藏悬浮条默认关闭且可恢复；隐藏后识别仍可用。
import fs from 'node:fs';
import { chromium } from 'playwright';

const SCRIPT = fs.readFileSync('captcha-helper.user.js', 'utf8');
const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (ok ? '' : '  → ' + d)); };

// 1) header 静态检查
const header = SCRIPT.slice(0, SCRIPT.indexOf('==/UserScript=='));
const activeMatch = header.split('\n').filter(l => /^\/\/\s*@match/.test(l.trim()));
check('没有生效的 @match（默认不在任何页面运行）', activeMatch.length === 0, JSON.stringify(activeMatch));
// 头部不能出现任何 @match 字样：管理器会把注释里的示例也解析成真实规则。
check('header 不含 @match 字样（避免被误解析）', !/@match/i.test(header), '头部仍出现 @match');
check('默认配置 hidePill 为 false', /hidePill:\s*false/.test(SCRIPT), '未找到 hidePill:false');

const browser = await chromium.launch({ args: ['--no-sandbox'] });
const page = await browser.newPage();
await page.setContent('<form><input type="text" name="captcha" maxlength="4" id="ci">' +
  '<img id="cimg" alt="验证码" width="120" height="40" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"></form>');

// 2) 默认不隐藏
await page.evaluate((script) => {
  window.GM_getValue = (k, d) => d;
  window.GM_setValue = () => {};
  (0, eval)(script);
}, SCRIPT);
let vis = await page.evaluate(() => {
  const root = document.getElementById('ca-root');
  return { exists: !!root, display: root ? getComputedStyle(root).display : null, pillText: document.getElementById('ca-pill')?.textContent };
});
check('默认显示悬浮条', vis.exists && vis.display !== 'none', JSON.stringify(vis));

// 3) 勾选隐藏 → 悬浮条消失，DOM 保留
const hidden = await page.evaluate(() => {
  const cb = document.getElementById('ca-hidepill');
  cb.checked = true;
  cb.dispatchEvent(new Event('change', { bubbles: true }));
  const root = document.getElementById('ca-root');
  return { display: getComputedStyle(root).display, cfg: window.__captchaAssist.cfg.hidePill, stillInDom: !!root };
});
check('勾选后悬浮条隐藏', hidden.display === 'none' && hidden.cfg === true, JSON.stringify(hidden));
check('隐藏后 DOM 保留（可恢复）', hidden.stillInDom, JSON.stringify(hidden));

// 4) 隐藏状态下识别能力仍在
const stillWorks = await page.evaluate(() => {
  const found = window.__captchaAssist.findCaptchas(document);
  return { found: found.length, input: found[0] && found[0].input && found[0].input.id };
});
check('隐藏悬浮条不影响识别能力', stillWorks.found >= 1, JSON.stringify(stillWorks));

// 5) 取消勾选 → 恢复显示
const restored = await page.evaluate(() => {
  const cb = document.getElementById('ca-hidepill');
  cb.checked = false;
  cb.dispatchEvent(new Event('change', { bubbles: true }));
  const root = document.getElementById('ca-root');
  return { display: getComputedStyle(root).display, cfg: window.__captchaAssist.cfg.hidePill };
});
check('取消勾选后恢复显示', restored.display !== 'none' && restored.cfg === false, JSON.stringify(restored));

await browser.close();
const pass = results.filter(Boolean).length;
console.log('');
console.log(pass + '/' + results.length + ' 通过');
process.exit(pass === results.length ? 0 : 1);
