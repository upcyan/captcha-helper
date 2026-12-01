import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';

const source = await readFile('captcha-helper.user.js', 'utf8');
const browser = await chromium.launch({ args: ['--no-sandbox'] });
try {
  const page = await browser.newPage();
  const requests = [];
  await page.route('**/*', async route => {
    requests.push(route.request().url());
    await route.abort();
  });
  await page.clock.install();
  await page.setContent('<main id="app"><input id="field" value="unchanged"><button id="btn">点我</button></main>');
  await page.evaluate(() => {
    const state = window.testState = { requests: 0, frames: 0, clicks: 0 };
    window.GM_xmlhttpRequest = () => { state.requests++; throw new Error('Unexpected network request'); };
    const createElement = document.createElement.bind(document);
    document.createElement = (tag, ...args) => {
      if (tag === 'iframe' || tag === 'script') state.frames++;
      return createElement(tag, ...args);
    };
    document.querySelector('#btn').addEventListener('click', () => state.clicks++);
  });
  await page.evaluate(script => (0, eval)(script), source);
  await page.clock.runFor(1500);
  await page.evaluate(() => document.querySelector('#app').append(document.createElement('p')));
  await page.clock.runFor(1200);
  await page.waitForSelector('#ca-diag', { state: 'attached' });
  await page.locator('#ca-diag').dispatchEvent('click');
  await page.clock.runFor(600);
  assert.match(await page.locator('#ca-log').textContent(), /自检结束（只读/);
  await page.click('#btn');
  assert.deepEqual(await page.evaluate(() => window.testState), { requests: 0, frames: 0, clicks: 1 });
  assert.deepEqual(requests, []);
  assert.equal(await page.locator('#field').inputValue(), 'unchanged');
  console.log('PASS 启动、页面变化和诊断不请求资源、不注入脚本或 iframe，页面保持可交互');
} finally {
  await browser.close();
}
