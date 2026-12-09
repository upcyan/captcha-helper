// 兼容性验收：ScriptCat 能从这个头部解析出「脚本主页」。
//
// 这里直接复刻 ScriptCat 的解析器（src/pkg/utils/script.ts，2026-12 的 main 分支）：
//   const HEADER_BLOCK = /\/\/[ \t]*==User(Script|Subscribe)==([\s\S]+?)\/\/ \t*==\/User\1==/m;
//   const META_LINE    = /\/\/[ \t]*@(\S+)[ \t]*(.*)$/gm;
// 它把指令名统一小写后按数组聚合，所以 @homepageURL 读出来是 metadata.homepageurl。
// ScriptCat 文档（docs.scriptcat.org/docs/dev/meta）写明：
//   supportURL → 支持站点/bug 反馈页
//   homepage, homepageURL, website → 脚本主页
//   source → 脚本源码页
import fs from 'node:fs';

const SRC = fs.readFileSync(process.env.SCRIPT || 'captcha-helper.user.js', 'utf8');

// —— 复刻 ScriptCat 的解析 ——
const HEADER_BLOCK = /\/\/[ \t]*==User(Script|Subscribe)==([\s\S]+?)\/\/[ \t]*==\/User\1==/m;
const META_LINE = /\/\/[ \t]*@(\S+)[ \t]*(.*)$/gm;

function scriptCatParseMetadata(code) {
  const m = HEADER_BLOCK.exec(code);
  if (!m) return null;
  const isSubscribe = m[1] === 'Subscribe';
  const headerContent = m[2];
  const metadata = {};
  META_LINE.lastIndex = 0;
  let r;
  while ((r = META_LINE.exec(headerContent)) !== null) {
    const key = r[1].toLowerCase();
    const val = (r[2] || '').trim();
    (metadata[key] || (metadata[key] = [])).push(val);
  }
  if (!metadata.name || Object.keys(metadata).length < 3) return null;
  if (!metadata.namespace) metadata.namespace = [''];
  if (isSubscribe) metadata.usersubscribe = [];
  return metadata;
}

const results = [];
const check = (n, ok, d) => { results.push(ok); console.log((ok ? 'PASS  ' : 'FAIL  ') + n + (ok ? '' : '  → ' + d)); };

const meta = scriptCatParseMetadata(SRC);
check('ScriptCat 能解析出元数据（非 null）', !!meta, 'HEADER_BLOCK 没匹配上');
if (!meta) {
  console.log('');
  console.log(results.filter(Boolean).length + '/' + results.length + ' 通过');
  process.exit(1);
}

// 小写键：homepageurl / supporturl
const first = (k) => (meta[k] && meta[k].length ? meta[k][0] : '');

check('basic name/version 就位',
  !!first('name') && /^\d+\.\d+\.\d+$/.test(first('version')),
  JSON.stringify({ name: first('name'), version: first('version') }));

// ScriptCat 的「脚本主页」认这三个键里的任意一个
const HOME_KEYS = ['homepage', 'homepageurl', 'website'];
check('声明了 homepage', !!first('homepage'), JSON.stringify(first('homepage')));
check('声明了 homepageURL', !!first('homepageurl'), JSON.stringify(first('homepageurl')));
check('声明了 website', !!first('website'), JSON.stringify(first('website')));
check('三个主页键指向同一个地址',
  HOME_KEYS.every(k => first(k) === first('homepage')) && !!first('homepage'),
  HOME_KEYS.map(k => k + '=' + first(k)).join(' '));

check('主页是可达的 GitHub 仓库地址',
  /^https:\/\/github\.com\/upcyan\/captcha-helper$/.test(first('homepage')),
  first('homepage'));

check('声明了 supportURL（bug 反馈页）',
  /^https:\/\/.+\/issues$/.test(first('supporturl')),
  first('supporturl'));

check('声明了 source（源码页）',
  !!first('source'), first('source'));

// ScriptCat 对主页做 URL 解析用于渲染链接，这里确认它至少是可解析的绝对 URL
let parseOk = true;
for (const k of [...HOME_KEYS, 'supporturl', 'source']) {
  try { new URL(first(k)); } catch (e) { parseOk = false; }
}
check('主页类元数据都是合法绝对 URL', parseOk, '有不可解析的值');

console.log('');
console.log('解析出的主页：' + first('homepage'));
console.log('');
const pass = results.filter(Boolean).length;
console.log(pass + '/' + results.length + ' 通过');
process.exit(pass === results.length ? 0 : 1);
