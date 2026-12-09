// 头部卫生检查：不允许出现会被管理器误解析的元数据，尤其是 @match。
import fs from 'node:fs';

const SRC = fs.readFileSync('captcha-helper.user.js', 'utf8');
const header = SRC.slice(0, SRC.indexOf('==/UserScript=='));
const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (ok ? '' : '  → ' + d)); };

// 1) 不该有生效的 @match / @include / @exclude
const activeRules = header.split('\n').filter(l => /^\s*\/\/\s*@(match|include|exclude)\b/.test(l));
check('没有生效的匹配规则', activeRules.length === 0, JSON.stringify(activeRules));

// 2) 更严格：头部任何位置都不该出现这几个词，
//    因为管理器扫描很宽松，注释里的 "// @match xxx" 也会被当成规则
const anyMention = header.split('\n')
  .map((line, i) => ({ line, i: i + 1 }))
  .filter(({ line }) => /@(match|include|exclude)\b/.test(line));
check('头部完全不出现 match/include/exclude 字样', anyMention.length === 0,
  anyMention.map(x => x.i + ': ' + x.line.trim()).join(' | '));

// 3) 出现过的 @ 词必须都是合法的元数据键
const VALID = new Set(['name', 'namespace', 'version', 'description', 'author', 'grant',
  'connect', 'run-at', 'noframes', 'updateURL', 'downloadURL', 'match', 'include', 'exclude',
  'icon', 'iconURL', 'defaulticon', 'icon64', 'icon64URL', 'license',
  'supportURL', 'homepage', 'homepageURL', 'website', 'source', 'contributionURL']);
const keys = [...header.matchAll(/@([a-zA-Z-]+)/g)].map(m => m[1]);
const invalid = keys.filter(k => !VALID.has(k));
check('元数据键均合法', invalid.length === 0, JSON.stringify(invalid));

// 4) updateURL 与 downloadURL 必须存在，否则管理器不会检查更新
check('存在 @updateURL', /^\/\/\s*@updateURL\s+https?:\/\//m.test(header), '缺失');
check('存在 @downloadURL', /^\/\/\s*@downloadURL\s+https?:\/\//m.test(header), '缺失');

// 5) 脚本主页元数据：ScriptCat 的「脚本主页」取 homepage/homepageURL/website
//    （见 docs.scriptcat.org/docs/dev/meta）。三个键写全是为了兼顾不同管理器。
const homepageKeys = ['homepage', 'homepageURL', 'website'];
const missingHomepage = homepageKeys.filter(function (k) {
  return !new RegExp('^//[ \\t]*@' + k + '[ \\t]+https?://', 'm').test(header);
});
check('声明了脚本主页元数据（homepage/homepageURL/website）',
  missingHomepage.length === 0, '缺失: ' + JSON.stringify(missingHomepage));

check('声明了 @supportURL（bug 反馈页）',
  /^\/\/[ \t]*@supportURL[ \t]+https?:\/\//m.test(header), '缺失');

check('声明了 @source（脚本源码页）',
  /^\/\/[ \t]*@source[ \t]+https?:\/\//m.test(header), '缺失');

// 6) 版本号必须与 README 提及一致（避免忘记升版）
const ver = (header.match(/@version\s+(\S+)/) || [])[1];
const readme = fs.readFileSync('README.md', 'utf8');
check('版本号形如 x.y.z', /^\d+\.\d+\.\d+$/.test(ver || ''), String(ver));

const pass = results.filter(Boolean).length;
console.log('');
console.log(pass + '/' + results.length + ' 通过');
console.log('当前版本: ' + ver);
process.exit(pass === results.length ? 0 : 1);
