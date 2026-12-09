// ==UserScript==
// @name         验证码自动识别与补全
// @namespace    local.captcha.assist
// @version      3.4.4
// @description  自动发现页面验证码并在浏览器内完成识别与填写；默认不在任何页面运行，需自行添加站点
// @author       local
// @homepage     https://github.com/upcyan/captcha-helper
// @homepageURL  https://github.com/upcyan/captcha-helper
// @website      https://github.com/upcyan/captcha-helper
// @source       https://github.com/upcyan/captcha-helper
// @supportURL   https://github.com/upcyan/captcha-helper/issues
//
// 主页相关三写（homepage / homepageURL / website）是故意的：
// 不同管理器认的键不一样，ScriptCat 三个都认，Tampermonkey 优先 homepageURL。
//
// 本脚本不预设生效范围，安装后请手动添加匹配规则（见 README「指定启用站点」）。
// 头部刻意不放注释掉的示例：脚本管理器会把注释里的元数据字样也解析成真实规则，
// 从而把脚本注入到本不该运行的页面。
//
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      github.com
// @connect      objects.githubusercontent.com
// @connect      release-assets.githubusercontent.com
// @connect      gh.ddlc.top
// @connect      ghproxy.net
// @connect      gh-proxy.com
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-idle
// @noframes     false
//
// ── 更新检查 ──────────────────────────────────────────────
// 只指向 GitHub 直连。自动更新的代码会被脚本管理器无条件执行，
// 不能经过可篡改内容的第三方代理；国内连不上就手动覆盖安装
// （serve-install.sh 或重新下载）。
// @updateURL    https://raw.githubusercontent.com/upcyan/captcha-helper/main/captcha-helper.user.js
// @downloadURL  https://raw.githubusercontent.com/upcyan/captcha-helper/main/captcha-helper.user.js
// ==/UserScript==

(function () {
  'use strict';

  var VERSION = '3.4.4';
  var CFG_KEY = 'captcha_assist_cfg_v2';
  var MODEL_CACHE_KEY = 'captcha_assist_model_v1';

  // 免安装：脚本只带逻辑，模型与 wasm 运行时首次使用时下载并缓存。
  var ASSET_TAG = 'v1.0.0';
  var REPO = 'upcyan/captcha-helper';
  var ASSETS = {
    ortJs: { name: 'ort.wasm.min.js', sha256: 'f095f43790d87198e41401e1170f5a1c1c9cf028610a9b179e3abe6f6be8dbef' },
    ortWasm: { name: 'ort-wasm-simd-threaded.wasm', sha256: '704f51767fe3e11443aac6b5509c8654688e4cea3d988f96a069390b6eccbabc' },
    ortMjs: { name: 'ort-wasm-simd-threaded.mjs', sha256: 'b58de73c7b47b86290578489c6b5b16ade5d237cd5f340f0776a219bb833bd04' },
    model: { name: 'captcha-ocr-int8.onnx', sha256: 'b8f2ad9cbc1f2e3922a6cb9459e30824e7e2467f3fb4fd61420640e34ea0bf68' },
    charset: { name: 'charset.json', sha256: '342d871c34fd467420cd39b58a4624b505da53114e77a69b43b48b8a3ee1b24d' }
  };

  // 镜像按实测吞吐从快到慢排（国内网络，以 11MB 的 wasm 为准）：
  //   gh.ddlc.top  ≈ 220 KB/s，11MB 约 50 秒
  //   ghproxy.net  ≈ 90 KB/s，11MB 约 2 分钟
  //   gh-proxy.com ≈ 15–60 KB/s 且常中途超时（11MB 要 12 分钟，必然撞超时）
  //   github.com   直连，境外网络才快，放最后兜底
  // 代理域名时不时就会失效，所以保留多份；但每个文件都要过 SHA-256，
  // 换到哪个源都不影响内容正确性。
  var MIRRORS = [
    'https://gh.ddlc.top/https://github.com/' + REPO + '/releases/download/' + ASSET_TAG + '/',
    'https://ghproxy.net/https://github.com/' + REPO + '/releases/download/' + ASSET_TAG + '/',
    'https://gh-proxy.com/https://github.com/' + REPO + '/releases/download/' + ASSET_TAG + '/',
    'https://github.com/' + REPO + '/releases/download/' + ASSET_TAG + '/'
  ];

  var DEFAULTS = {
    enabled: true,
    autoScan: false,          // 开启后页面加载完自动开始识别；默认关，理由见 boot()
    engine: 'local',          // local = 浏览器内推理；server = 自建识别服务
    endpoint: 'http://127.0.0.1:8848/ocr',
    autoSubmit: false,
    uppercase: true,
    hidePill: false,
    minLen: 3,
    maxLen: 10
  };

  var IS_TOP = true;
  try { IS_TOP = (window.top === window.self); } catch (e) { IS_TOP = false; }

  function gmGet(k, d) {
    try { if (typeof GM_getValue === 'function') return GM_getValue(k, d); } catch (e) {}
    try { var v = localStorage.getItem(k); return v === null ? d : v; } catch (e) {}
    return d;
  }
  var cacheWriteWarned = false;
  // 返回是否写成功。缓存写不进去（配额满、隐私模式）时，
  // 每次打开页面都要重新下载十几兆资源——必须让用户知道原因。
  function gmSet(k, v) {
    try { if (typeof GM_setValue === 'function') { GM_setValue(k, v); return true; } } catch (e) {}
    try { localStorage.setItem(k, v); return true; } catch (e) {
      if (!cacheWriteWarned) {
        cacheWriteWarned = true;
        log('缓存写入失败（' + String((e && e.name) || e) + '）：下次打开页面会重新下载资源', 'warn');
      }
      return false;
    }
  }

  var cfg = (function () {
    var raw = gmGet(CFG_KEY, '');
    var o = {};
    try { o = raw ? JSON.parse(raw) : {}; } catch (e) { o = {}; }
    var out = {};
    for (var k in DEFAULTS) out[k] = (o[k] === undefined ? DEFAULTS[k] : o[k]);
    return out;
  })();
  function saveCfg() { gmSet(CFG_KEY, JSON.stringify(cfg)); }

  var logs = [];
  function log(msg, kind) {
    var line = { t: new Date().toLocaleTimeString(), msg: String(msg), kind: kind || 'info' };
    logs.push(line);
    if (logs.length > 40) logs.shift();
    try { console.log('[验证码助手] ' + line.msg); } catch (e) {}
    renderLog();
  }
  function progress(msg) { if (ui && ui.status) ui.status.textContent = msg; }
  function fmtMB(n) { return (Math.max(0, n) / 1048576).toFixed(1) + 'MB'; }

  // ---------- 资源下载与缓存 ----------

  // onProgress(doneBytes, totalBytes)：给状态行显示真实进度。
  // 11MB 的 wasm 在慢速镜像上要几分钟，只显示「（1/3）」会让人以为卡死了。
  function fetchBinary(url, timeoutMs, onProgress) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      function done(fn, v) { if (!settled) { settled = true; fn(v); } }
      var timer = setTimeout(function () { done(reject, new Error('下载超时')); }, timeoutMs || 120000);
      try {
        if (typeof GM_xmlhttpRequest === 'function') {
          GM_xmlhttpRequest({
            method: 'GET', url: url, responseType: 'arraybuffer', timeout: timeoutMs || 120000,
            onprogress: function (r) {
              if (onProgress && r && r.lengthComputable) onProgress(r.loaded, r.total);
            },
            onload: function (r) {
              clearTimeout(timer);
              if (r.status >= 200 && r.status < 300 && r.response) done(resolve, r.response);
              else done(reject, new Error('HTTP ' + r.status));
            },
            onerror: function () { clearTimeout(timer); done(reject, new Error('网络错误')); },
            ontimeout: function () { clearTimeout(timer); done(reject, new Error('下载超时')); }
          });
          return;
        }
        fetch(url).then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          // 有流就读流，能报进度；没有就退回 arrayBuffer。
          if (onProgress && r.body && typeof r.body.getReader === 'function') {
            var total = Number(r.headers.get('content-length')) || 0;
            var reader = r.body.getReader();
            var chunks = [], received = 0;
            var pump = function () {
              return reader.read().then(function (res) {
                if (res.done) {
                  var out = new Uint8Array(received), off = 0;
                  for (var i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].length; }
                  return out.buffer;
                }
                chunks.push(res.value);
                received += res.value.length;
                onProgress(received, total);
                return pump();
              });
            };
            return pump();
          }
          return r.arrayBuffer();
        }).then(function (b) { clearTimeout(timer); done(resolve, b); },
                function (e) { clearTimeout(timer); done(reject, e); });
      } catch (e) { clearTimeout(timer); done(reject, e); }
    });
  }

  // fail-closed 语义不变：哈希不匹配照样拒绝，只是校验速度慢一点。
  // 算法与 FIPS 180-4 一致，与 crypto.subtle 同等强度（锚点是安装时写入的期望哈希）。
  var _shaTables = null;
  function shaTables() {
    if (_shaTables) return _shaTables;
    var K = new Uint32Array(64);
    var H = new Uint32Array(8);
    var root = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var frac = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
                0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
                0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
                0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
                0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
                0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
                0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
                0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
    K.set(frac);
    H.set(root);
    _shaTables = { K: K, H: H };
    return _shaTables;
  }

  function sha256Pure(bytes) {
    var t = shaTables();
    var K = t.K, H = t.H;
    var len = bytes.length;
    var bitLenHi = Math.floor(len / 0x20000000);
    var bitLenLo = (len << 3) >>> 0;
    var withLen = (len + 9 + 63) & ~63;
    var buf = new Uint8Array(withLen);
    buf.set(bytes);
    buf[len] = 0x80;
    // 写 64 位长度（大端），高 32 位在前
    var dv = new DataView(buf.buffer);
    dv.setUint32(withLen - 8, bitLenHi);
    dv.setUint32(withLen - 4, bitLenLo);

    var w = new Uint32Array(64);
    var h0 = H[0], h1 = H[1], h2 = H[2], h3 = H[3],
        h4 = H[4], h5 = H[5], h6 = H[6], h7 = H[7];
    for (var i = 0; i < withLen; i += 64) {
      for (var j = 0; j < 16; j++) w[j] = dv.getUint32(i + j * 4);
      for (var j2 = 16; j2 < 64; j2++) {
        var w15 = w[j2 - 15], w2 = w[j2 - 2];
        var s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
        var s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
        w[j2] = (w[j2 - 16] + s0 + w[j2 - 7] + s1) | 0;
      }
      var a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (var k = 0; k < 64; k++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K[k] + w[k]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0;
        d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7]
      .map(function (x) { return ('00000000' + (x >>> 0).toString(16)).slice(-8); })
      .join('');
  }

  // 优先 crypto.subtle；不可用时走纯 JS 实现，返回值同为小写 hex。
  async function sha256Hex(buf) {
    if (typeof crypto !== 'undefined' && crypto.subtle && crypto.subtle.digest) {
      try {
        var d = await crypto.subtle.digest('SHA-256', buf);
        return Array.prototype.map.call(new Uint8Array(d), function (b) {
          return ('0' + b.toString(16)).slice(-2);
        }).join('');
      } catch (e) { /* 落到纯 JS */ }
    }
    return sha256Pure(new Uint8Array(buf));
  }

  // 依次尝试各镜像，校验 SHA-256，全部失败才报错。
  async function downloadAsset(key, label) {
    var asset = ASSETS[key];
    var lastErr = null;
    var name = label || asset.name;
    for (var i = 0; i < MIRRORS.length; i++) {
      var url = MIRRORS[i] + asset.name;
      try {
        progress('下载' + name + '（源 ' + (i + 1) + '/' + MIRRORS.length + '）…');
        var buf = await fetchBinary(url, asset.name.endsWith('.wasm') ? 180000 : 240000,
          function (done, total) {
            progress('下载' + name + '（源 ' + (i + 1) + '/' + MIRRORS.length + '）' +
              (total ? ' ' + fmtMB(done) + '/' + fmtMB(total) : ' ' + fmtMB(done)));
          });
        var hex = await sha256Hex(buf);
        // fail-closed：校验不了（如 HTTP 页面下 crypto.subtle 缺失）就拒绝，
        // 下载内容会被 new Function 执行，不能没有完整性保证。
        if (!hex) { lastErr = new Error('无法校验下载内容（crypto.subtle 不可用）'); continue; }
        if (hex !== asset.sha256) { lastErr = new Error('校验失败'); continue; }
        return buf;
      } catch (e) { lastErr = e; }
    }
    throw new Error('资源下载失败：' + asset.name + '（' + (lastErr && lastErr.message) + '）');
  }

  var cache = { charset: null, session: null, ortLoading: null, modelBuf: null, assets: {} };

  // 资源缓存：每个文件第一次下载后按 SHA-256 校验并落盘，之后离线可用。
  // 原来只有字符集和模型进了缓存，运行时组件（wasm 11MB + 胶水 + ORT 入口）
  // 每次页面加载都要重新下载——这正是面板一直停在「下载运行时组件（1/3）」的原因。
  // 存的是 base64 文本，和已有的模型缓存格式一致。
  function cachedAssetKey(key) { return MODEL_CACHE_KEY + '_asset_' + key; }

  async function getAssetBuffer(key, label) {
    if (cache.assets[key]) return cache.assets[key];
    var raw = gmGet(cachedAssetKey(key), '');
    if (raw) {
      try {
        var buf = base64ToBuf(raw);
        // 缓存也可能被截断或写坏，取用前再校验一次，不信任缓存。
        var hex = await sha256Hex(buf);
        if (hex === ASSETS[key].sha256) {
          cache.assets[key] = buf;
          progress((label || ASSETS[key].name) + ' 已缓存（' + fmtMB(buf.byteLength) + '）');
          return buf;
        }
      } catch (e) {}
      gmSet(cachedAssetKey(key), '');
    }
    var downloaded = await downloadAsset(key, label);
    cache.assets[key] = downloaded;
    try { gmSet(cachedAssetKey(key), bufToBase64(downloaded)); } catch (e) {}
    return downloaded;
  }

  async function getCharset() {
    if (cache.charset) return cache.charset;
    var raw = gmGet(MODEL_CACHE_KEY + '_charset', '');
    if (raw) {
      try { cache.charset = JSON.parse(raw); return cache.charset; } catch (e) {}
    }
    var buf = await downloadAsset('charset', '字符集');
    var text = new TextDecoder('utf-8').decode(buf);
    cache.charset = JSON.parse(text);
    gmSet(MODEL_CACHE_KEY + '_charset', text);
    return cache.charset;
  }

  async function getModelBuffer() {
    if (cache.modelBuf) return cache.modelBuf;
    var b64 = gmGet(MODEL_CACHE_KEY + '_model', '');
    if (b64) {
      try {
        cache.modelBuf = base64ToBuf(b64);
        return cache.modelBuf;
      } catch (e) {}
    }
    var buf = await downloadAsset('model', '识别模型（约 13MB，仅首次）');
    cache.modelBuf = buf;
    try { gmSet(MODEL_CACHE_KEY + '_model', bufToBase64(buf)); } catch (e) {}
    return buf;
  }

  // 13MB 的模型用 apply 展开会爆栈，必须走 TextDecoder 或小块循环。
  function bufToBase64(buf) {
    var bytes = new Uint8Array(buf);
    var chunk = 0x8000;
    var parts = [];
    for (var i = 0; i < bytes.length; i += chunk) {
      var sub = bytes.subarray(i, Math.min(i + chunk, bytes.length));
      var s = '';
      for (var j = 0; j < sub.length; j++) s += String.fromCharCode(sub[j]);
      parts.push(s);
    }
    return btoa(parts.join(''));
  }
  function base64ToBuf(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  // ort 的打包形式是 var ort=(()=>{...})()，从不写 window.ort；
  // 而油猴沙箱与页面是两个 JS 世界，window 甚至不是同一个对象。
  // 所以不要指望全局变量，把模块包进函数、显式取回它的返回值。
  var ortLib = null;
  // 非空表示整个 ORT 生命周期都在同源 iframe 的干净 realm 里跑，
  // 页面自己的全局（BigInt/Map 的 polyfill）碰不到它。
  var ortRealm = null;
  // 非空表示推理跑在 Worker 里：Worker 的全局与页面/DOM 完全不相交，
  // 安全软件的内容脚本和油猴沙箱的代理都碰不到它。
  var ortWorker = null;
  // 当前生效的全局补丁（还原表）；非空表示页面全局已被临时换成原生实现。
  var activeGlobalPatch = null;

  // 页面经常会用 polyfill 覆盖 BigInt：typeof 是 function，但语义不是原生的。
  // ORT 拿它做 int64 转换会报 "Cannot convert undefined to a BigInt"，
  // 而且这种覆盖对新 Function / script 标签两种求值方式都生效，页面 realm 里补不干净。
  // 在"页面世界"里判断 BigInt 是不是原生的。
  // 油猴脚本跑在沙箱里，window 往往是个代理，读到的未必是页面真实的值；
  // 而 ORT 的胶水模块经 blob URL 动态 import 后正是跑在页面世界，
  // 所以必须用 <script> 标签在页面上下文里问一句，结果写回 DOM 再读出来。
  function pageBigIntOk() {
    try {
      var host = document.head || document.documentElement;
      if (!host) return null;
      var marker = document.createElement('span');
      marker.setAttribute('data-ca-bigint', '?');
      marker.style.display = 'none';
      host.appendChild(marker);
      var s = document.createElement('script');
      s.textContent = 'try{var e=document.currentScript;e.parentNode.setAttribute("data-ca-bigint",(typeof BigInt==="function"&&typeof BigInt(1)==="bigint")?"1":"0");}catch(x){}';
      host.appendChild(s);
      s.remove();
      var v = marker.getAttribute('data-ca-bigint');
      marker.remove();
      if (v === '1') return true;
      if (v === '0') return false;
    } catch (e) {}
    return null;
  }

  function bigIntTrusted() {
    // 页面世界说了算；问不出来（CSP 挡内联脚本等）时：
    // 脚本管理器里优先保守走隔离环境——沙箱的 window 是代理，读到的值不可信。
    var page = pageBigIntOk();
    if (page === false) return false;
    if (page === null && typeof GM_info !== 'undefined') return false;
    var probes = [];
    try { probes.push(BigInt); } catch (e) {}
    try { if (typeof window !== 'undefined') probes.push(window.BigInt); } catch (e) {}
    if (!probes.length) return page === true;
    for (var i = 0; i < probes.length; i++) {
      var fn = probes[i];
      if (typeof fn !== 'function') return false;
      try { if (typeof fn(1) !== 'bigint') return false; } catch (e) { return false; }
    }
    return true;
  }

  // Worker 版干净 realm：用 classic worker + importScripts 加载 ORT。
  // 之所以比 iframe 更硬：iframe 里的全局仍可能被安全软件的页面注入脚本污染，
  // Worker 没有 DOM，内容脚本注入不进来。
  function createWorkerRealm(ortText, mjsBuf, wasmBuf, modelBuf, charset) {
    return new Promise(function (resolve, reject) {
      var src = [
        'var ort=null,session=null,cs=null;',
        'self.onmessage=async function(e){var m=e.data;try{',
        'if(m.type==="init"){',
        // Worker 的 location 是 blob: URL，ORT 拿它当 base 解析相对路径会抛 Invalid URL，
        // 这里把主页面的 origin 作为兜底 base 塞进 URL 构造函数。
        'var __O=self.URL;function __U(u,b){if(b){try{return new __O(u,b);}catch(e){}}return new __O(u,m.base);}',
        '__U.prototype=__O.prototype;__U.createObjectURL=function(x){return __O.createObjectURL(x);};__U.revokeObjectURL=function(x){return __O.revokeObjectURL(x);};self.URL=__U;',
        'importScripts(m.ortUrl);',
        'ort=self.ort;if(!ort||!ort.InferenceSession)throw new Error("worker 里拿不到 ort");',
        'ort.env.wasm.numThreads=1;ort.env.wasm.simd=true;ort.env.logLevel="error";',
        'ort.env.wasm.wasmBinary=new Uint8Array(m.wasm);',
        'ort.env.wasm.wasmPaths={mjs:URL.createObjectURL(new Blob([m.mjs],{type:"text/javascript"}))};',
        'session=await ort.InferenceSession.create(new Uint8Array(m.model),{executionProviders:["wasm"],graphOptimizationLevel:"all"});',
        'cs=m.charset;self.postMessage({id:m.id,ok:true});return;}',
        'if(m.type==="run"){',
        'var data=new Float32Array(m.pixels);',
        'var tensor=new ort.Tensor("float32",data,[1,1,m.h,m.w]);',
        'var feeds={};feeds[session.inputNames[0]]=tensor;',
        'var res=await session.run(feeds);var d=res[Object.keys(res)[0]];',
        'var C=d.dims[d.dims.length-1],T=d.dims[0],txt="",prev=-1;',
        'for(var i=0;i<T;i++){var b=i*C,best=0,bv=-Infinity;for(var c=0;c<C;c++){var v=d.data[b+c];if(v>bv){bv=v;best=c;}}if(best!==0&&best!==prev)txt+=cs[best]||"";prev=best;}',
        'self.postMessage({id:m.id,ok:true,text:txt});return;}',
        '}catch(err){self.postMessage({id:m.id,ok:false,err:String(err&&err.message||err)});}};'
      ].join('\n');

      var w;
      try {
        w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      } catch (e) { reject(new Error('Worker 不可用：' + String(e && e.message || e))); return; }

      var seq = 0, waiting = {};
      var timer = setTimeout(function () { reject(new Error('Worker 初始化超时（120s）')); }, 120000);
      w.onerror = function (ev) {
        clearTimeout(timer);
        reject(new Error('Worker 出错：' + String((ev && ev.message) || 'unknown')));
      };
      w.onmessage = function (ev) {
        var d = ev.data, cb = waiting[d.id];
        if (!cb) return;
        delete waiting[d.id];
        if (d.ok) cb.resolve(d);
        else cb.reject(new Error(d.err));
      };
      var call = function (msg, transfer) {
        return new Promise(function (res2, rej2) {
          var id = ++seq;
          waiting[id] = { resolve: res2, reject: rej2 };
          msg.id = id;
          w.postMessage(msg, transfer || []);
        });
      };
      var ortUrl = URL.createObjectURL(new Blob([ortText], { type: 'text/javascript' }));
      call({ type: 'init', ortUrl: ortUrl, base: location.origin + '/', mjs: mjsBuf, wasm: wasmBuf, model: modelBuf, charset: charset },
        [mjsBuf.buffer, wasmBuf.buffer, modelBuf.buffer])
        .then(function () {
          clearTimeout(timer);
          resolve({
            worker: w,
            run: function (pixels, width, height) {
              return call({ type: 'run', pixels: pixels, w: width, h: height }, [pixels.buffer])
                .then(function (d) { return d.text; });
            }
          });
        }, function (e) { clearTimeout(timer); reject(e); });
    });
  }

  async function loadOrtInWorker() {
    var mjs = toLocalBuffer(await getAssetBuffer('ortMjs', '运行时胶水'));
    var wasm = toLocalBuffer(await getAssetBuffer('ortWasm', '运行时组件'));
    var model = toLocalBuffer(await getModelBuffer());
    var charset = await getCharset();
    ortWorker = await createWorkerRealm(ortCode, mjs, wasm, model, charset);
    ortLib = { InferenceSession: true };
    log('已切换到 Worker 干净环境加载运行时');
  }

  async function loadOrtInCleanRealm() {
    var realm = await createCleanRealm();
    var lib = await realm.evalOrt(ortCode);
    if (!lib || !lib.InferenceSession) throw new Error('realm 未返回 InferenceSession');
    realm.win.__caOrt = lib;
    ortRealm = realm;
    ortLib = lib;
    log('已切换到 iframe 干净环境加载运行时');
  }

  async function loadOrt() {
    if (ortLib) return ortLib;
    var jsBuf = await getAssetBuffer('ortJs', '推理运行时');
    ortCode = new TextDecoder('utf-8').decode(jsBuf);

    // 当前作用域的 BigInt 不是原生实现时（油猴沙箱、页面被安全软件注入 polyfill），
    // 优先用 iframe 干净 realm：沙箱对 window 的写入经常"假成功"，打补丁不可靠。
    if (!bigIntTrusted()) {
      log('BigInt 非原生（页面注入），改用隔离环境加载运行时', 'warn');
      // ① Worker：全局最干净，页面的安全软件注入和沙箱代理都到不了这里
      try {
        await loadOrtInWorker();
        return ortLib;
      } catch (e) {
        log('Worker 干净环境不可用：' + String(e && e.message || e).slice(0, 90), 'warn');
      }
      // ② 同源 iframe：退而求其次
      try {
        await loadOrtInCleanRealm();
        return ortLib;
      } catch (e) {
        log('iframe 干净环境不可用：' + String(e && e.message || e).slice(0, 90), 'warn');
      }
    }

    // 有些油猴沙箱用代理改写全局，Map.prototype.get 找不到键时返回 null 而非 undefined。
    // onnxruntime 用 `backends.get(name) === void 0` 判断"未注册"，null 会让它误判，
    // 接着读 null.priority 就崩在模块求值阶段——怎么改加载方式都救不回来。
    // 所以求值前先探测，异常就注入一个行为合规的 Map。
    var safeMap = getSafeMap();
    var safeGlobals = getSafeGlobals();
    // ORT 的 mjs 胶水通过 blob URL 动态 import，运行在页面全局作用域——
    // new Function 的形参注入对它无效，只能在求值期间把引用临时放回 window。
    // 补丁由调用方（recognizeLocally / getSession）持有，覆盖到推理结束才还原。
    var ownedPatch = !activeGlobalPatch;
    var savedGlobals = activeGlobalPatch || patchWindowGlobals(safeGlobals);
    activeGlobalPatch = savedGlobals;
    // 兜底：调用方异常退出没还原时，5 分钟后强制还原，别把页面全局一直改着。
    setTimeout(function () {
      if (activeGlobalPatch === savedGlobals) { restoreWindowGlobals(savedGlobals); activeGlobalPatch = null; }
    }, 300000);

    // 求值方式也备两条：new Function 在部分扩展沙箱里会被拦截或行为异常，
    // 退回 script 标签（脚本在页面上下文执行，全局可见）。
    var attempts = [
      { name: 'new Function', run: function () {
        // 只注入"确认存在"的构造器。传 undefined 形参比不传更糟：
        // 形参会在函数作用域里遮蔽全局，把"继承正常全局"这条路也堵死。
        var names = [], args = [];
        for (var n in safeGlobals) {
          if (n === 'Map') { names.push('Map'); args.push(safeMap); continue; }
          names.push(n); args.push(safeGlobals[n]);
        }
        var factory = new Function(names.join(','),
          ortCode + '\n;return typeof ort !== "undefined" ? ort : undefined;');
        return factory.apply(null, args);
      } },
      { name: 'script 标签', run: function () {
        return injectScriptSync(ortCode);
      } }
    ];

    var errors = [];
    var cspBlocked = false;
    try {
      for (var i = 0; i < attempts.length; i++) {
        try {
          var lib = attempts[i].run();
          if (lib && lib.InferenceSession) {
            ortLib = lib;
            if (i > 0) log('运行时通过「' + attempts[i].name + '」加载成功');
            return ortLib;
          }
          errors.push(attempts[i].name + ': 未返回 InferenceSession');
        } catch (e) {
          var msg = String(e && e.message || e);
          if (/Content Security Policy|unsafe-eval/i.test(msg)) {
            // CSP 挡住动态求值不代表没救：iframe 的 realm 可能被允许，先去试。
            cspBlocked = true;
            errors.push(attempts[i].name + ': CSP 禁止动态求值');
            log('页面 CSP 禁止动态求值，改试 iframe 干净环境', 'warn');
            break;
          }
          var frames = String(e && e.stack || '').split('\n')
            .filter(function (l) { return /\bat\b/.test(l); })
            .slice(0, 3)
            .map(function (l) { return l.trim().replace(/^at\s+/, '').slice(0, 100); });
          var detail = attempts[i].name + ': ' + msg.slice(0, 90);
          if (frames.length) detail += ' <' + frames.join(' ↑ ') + '>';
          errors.push(detail);
          lastDiag = detail;
          log('运行时加载失败（' + attempts[i].name + '）：' + msg.slice(0, 90), 'warn');
        }
      }
      // 两种求值方式都失败：多半是沙箱代理改写了全局原语（Map.get 返回 null、
      // BigInt 遮蔽等）。退路：同源 iframe 的干净 realm——ORT 全生命周期在 iframe 里
      // 执行，主页面沙箱代理碰不到它的全局。
      try {
        await loadOrtInCleanRealm();
        return ortLib;
      } catch (e2) { errors.push('iframe realm: ' + String(e2 && e2.message || e2).slice(0, 90)); }

      throw new Error('推理运行时加载失败 —— ' + errors.join(' ｜ ') +
        (cspBlocked ? '（页面 CSP 限制动态求值，可在面板切到「自建服务」）' : ''));
    } catch (e) {
      if (ownedPatch && activeGlobalPatch === savedGlobals) {
        restoreWindowGlobals(savedGlobals);
        activeGlobalPatch = null;
      }
      throw e;
    }
  }

  var ortCode = null;
  var lastDiag = '';

  // wasm 运行时的 .wasm 文件必须能被 ORT 取到，这里把下载好的字节注入成 blob URL。
  // 油猴沙箱与页面的 ArrayBuffer 属于不同 realm，ORT 会以 "must be 'path' or 'buffer'"
  // 或读取 null 属性的方式失败。用本上下文的 Uint8Array 重建一份，配型才对得上。
  function toLocalBuffer(buf) {
    var src = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    var out = new Uint8Array(src.length);
    out.set(src);
    return out;
  }

  // 判定一个全局构造器能不能给 ORT 用。
  // 页面经常被安全软件（实测卡巴斯基网页防护）注入 polyfill：typeof 是 function，
  // 但 BigInt(1) 返回的不是 bigint 原始值，ORT 做 int64 转换时就报
  // "Cannot convert undefined to a BigInt"。所以不能只看 typeof。
  function trustedGlobal(name, val) {
    if (typeof val !== 'function') return false;
    if (name === 'BigInt') {
      try { return typeof val(1) === 'bigint'; } catch (e) { return false; }
    }
    return true;
  }

  // 油猴沙箱可能遮蔽部分全局构造器（实测 BigInt 取不到），
  // onnxruntime 内部会用它做 int64 转换，缺失时报 "Cannot convert undefined to a BigInt"。
  // 这里取一份可信的引用：先看当前作用域，再看 window，最后从同源 iframe 里取原生实现。
  function getSafeGlobals() {
    var g = {};
    var candidates = [
      'BigInt', 'BigInt64Array', 'BigUint64Array', 'Map', 'Set',
      'Promise', 'Uint8Array', 'Float32Array', 'ArrayBuffer'
    ];
    var host = null;
    try { host = window; } catch (e) {}
    for (var i = 0; i < candidates.length; i++) {
      var name = candidates[i];
      var val = null;
      try { val = eval(name); } catch (e) { val = null; }
      if (trustedGlobal(name, val)) { g[name] = val; continue; }
      try {
        if (host && trustedGlobal(name, host[name])) { g[name] = host[name]; continue; }
      } catch (e) {}
      // 最后从 iframe 里取一份干净的
      try {
        var f = document.createElement('iframe');
        f.style.display = 'none';
        (document.body || document.documentElement).appendChild(f);
        var fv = f.contentWindow[name];
        f.remove();
        if (trustedGlobal(name, fv)) g[name] = fv;
      } catch (e) {}
    }
    return g;
  }

  // 把页面上的假货/缺失全局临时补回 window，供 blob URL 动态 import 的
  // ORT 胶水模块使用；返回还原表，识别结束后由 restoreWindowGlobals 恢复。
  // 只替换语义不对的项（例如卡巴斯基的 BigInt polyfill），页面自己的合规实现不动。
  function patchWindowGlobals(safeGlobals) {
    var patched = {};
    for (var name in safeGlobals) {
      var v = safeGlobals[name];
      if (!v) continue;
      var cur = null;
      try { cur = window[name]; } catch (e) {}
      if (cur === v || trustedGlobal(name, cur)) continue;
      var rec = { had: false, orig: cur };
      try { rec.had = Object.prototype.hasOwnProperty.call(window, name); } catch (e) {}
      try {
        window[name] = v;
        if (window[name] === v) patched[name] = rec;
      } catch (e) {}
    }
    return patched;
  }

  // 还原成页面原来的实现：原本没有的删掉，原本有的写回。
  function restoreWindowGlobals(patched) {
    for (var name in patched) {
      try {
        if (patched[name].had) window[name] = patched[name].orig;
        else delete window[name];
      } catch (e) {}
    }
  }

  // 补丁要覆盖「建会话 + 推理」全程：模型下载可能几十秒，中途还原会让
  // blob 里的 ORT 胶水重新拿到页面那份假 BigInt。识别结束统一还原。
  function beginSafeGlobals() {
    if (activeGlobalPatch) return function () {};
    activeGlobalPatch = patchWindowGlobals(getSafeGlobals());
    return function () {
      restoreWindowGlobals(activeGlobalPatch);
      activeGlobalPatch = null;
    };
  }


  // 探测当前 Map 是否守规矩：get 找不到键应返回 undefined。
  // 不守规矩时给一个数组实现的等价物，语义按规范来。
  function getSafeMap() {
    var broken = false;
    try {
      var m = new Map();
      m.set('k', 1);
      if (m.get('k') !== 1) broken = true;
      if (m.get('absent') !== undefined) broken = true;
      if (m.has('absent') !== false) broken = true;
    } catch (e) { broken = true; }
    if (!broken) return Map;

    function SafeMap(iter) {
      this._keys = [];
      this._vals = [];
      if (iter) {
        for (var i = 0; i < iter.length; i++) this.set(iter[i][0], iter[i][1]);
      }
    }
    SafeMap.prototype.set = function (k, v) {
      var i = this._keys.indexOf(k);
      if (i === -1) { this._keys.push(k); this._vals.push(v); }
      else { this._vals[i] = v; }
      return this;
    };
    SafeMap.prototype.get = function (k) {
      var i = this._keys.indexOf(k);
      return i === -1 ? undefined : this._vals[i];
    };
    SafeMap.prototype.has = function (k) { return this._keys.indexOf(k) !== -1; };
    SafeMap.prototype['delete'] = function (k) {
      var i = this._keys.indexOf(k);
      if (i === -1) return false;
      this._keys.splice(i, 1); this._vals.splice(i, 1);
      return true;
    };
    SafeMap.prototype.forEach = function (cb, thisArg) {
      for (var i = 0; i < this._keys.length; i++) cb.call(thisArg, this._vals[i], this._keys[i], this);
    };
    SafeMap.prototype.clear = function () { this._keys = []; this._vals = []; };
    Object.defineProperty(SafeMap.prototype, 'size', {
      get: function () { return this._keys.length; }
    });
    return SafeMap;
  }

  // 用 script 标签求值，并读回它声明的 ort 变量。
  // 同源 iframe = 干净 realm：页面沙箱代理包不到它的全局。
  // ORT 求值、wasm 加载、会话创建、推理全部在 iframe 内完成，
  // 主页面只把图片像素数组传过去、把文本结果拿回来。
  function createCleanRealm() {
    return new Promise(function (resolve, reject) {
      var f = document.createElement('iframe');
      f.style.display = 'none';
      f.src = 'about:blank';
      f.addEventListener('load', function () {
        try {
          var iw = f.contentWindow;
          // about:blank 的 location 是 "about:blank"，ORT 拿它当 base 去 new URL() 会抛
          // "Failed to construct 'URL': Invalid base URL"（about:blank 的 origin 序列化成 "null"）。
          // 这里把主页面的真实 origin 传进去：写一个 <base> 让 document.baseURI 可用，
          // 再把 realm 的 URL 构造函数包一层，base 无效时退回这个 origin。
          var realmBase = location.origin;
          iw.__caBase = realmBase;
          try {
            iw.document.open();
            iw.document.write('<!doctype html><html><head><base href="' + realmBase + '/"></head><body></body></html>');
            iw.document.close();
          } catch (e) {}
          try {
            iw.eval('(function(){var O=window.URL,FALLBACK=' + JSON.stringify(realmBase + '/') +
              ';function U(u,b){if(b)try{return new O(u,b);}catch(e){}' +
              'return new O(u,FALLBACK);}U.prototype=O.prototype;' +
              'U.createObjectURL=function(x){return O.createObjectURL(x);};' +
              'U.revokeObjectURL=function(x){return O.revokeObjectURL(x);};window.URL=U;})()');
          } catch (e) {}
          var realm = { win: iw };
          realm.evalOrt = function (code) {
            return iw.eval('(function(){' + code + ';return typeof ort!=="undefined"?ort:undefined;})()');
          };
          realm.createSession = function (mjsArr, wasmArr, modelArr, useBinary) {
            iw.__in = { mjs: mjsArr, wasm: wasmArr, model: modelArr, useBinary: useBinary };
            return iw.eval('(async function(){ try { var inn = window.__in; var ort = window.__caOrt; ort.env.wasm.numThreads = 1; ort.env.wasm.simd = true; ort.env.logLevel = "error"; if (inn.useBinary) { ort.env.wasm.wasmBinary = new Uint8Array(inn.wasm); ort.env.wasm.wasmPaths = { mjs: URL.createObjectURL(new Blob([inn.mjs], {type:"text/javascript"})) }; } else { ort.env.wasm.wasmPaths = { mjs: URL.createObjectURL(new Blob([inn.mjs], {type:"text/javascript"})), wasm: URL.createObjectURL(new Blob([inn.wasm], {type:"application/wasm"})) }; } var model = new Uint8Array(inn.model); var session = await ort.InferenceSession.create(model, { executionProviders: ["wasm"], graphOptimizationLevel: "all" }); window.__caSession = session; return { inputNames: session.inputNames }; } catch (e) { throw new Error("realmSession: " + (e && e.message) + " | " + String(e && e.stack || "").split("\\n").slice(0, 4).join(" ~ ")); } })()'); }; realm.run = function (pixels, width, height, charset) { iw.__caPixels = pixels; iw.__caH = height; iw.__caW = width; iw.__caCharset = charset; return iw.eval('(async function(){ try { var ort = window.__caOrt; var session = window.__caSession; var src = window.__caPixels; var data = new Float32Array(src); if (!(data instanceof Float32Array)) throw new Error("pixels 不是本地 Float32Array: " + Object.prototype.toString.call(src) + " len=" + (src && src.length)); var dims = [1, 1, window.__caH, window.__caW]; var tensor = new ort.Tensor("float32", data, dims); var feeds = {}; feeds[session.inputNames[0]] = tensor; var res = await session.run(feeds); var d = res[Object.keys(res)[0]]; var charset = window.__caCharset; var T = d.dims[0], C = d.dims[d.dims.length - 1]; var text = ""; var prev = -1; for (var t = 0; t < T; t++) { var b = t * C, best = 0, bv = -Infinity; for (var c = 0; c < C; c++) { var v = d.data[b + c]; if (v > bv) { bv = v; best = c; } } if (best !== 0 && best !== prev) text += charset[best] || ""; prev = best; } return text; } catch (e) { throw new Error("realmRun: " + (e && e.message)); } })()');
          };
          resolve(realm);
        } catch (e) { reject(e); }
      });
      (document.body || document.documentElement).appendChild(f);
    });
  }

  function injectScriptSync(code) {
    var holder = '__caOrtHolder' + Date.now();
    var s = document.createElement('script');
    s.textContent = code + '\n;window["' + holder + '"] = typeof ort !== "undefined" ? ort : undefined;';
    (document.head || document.documentElement).appendChild(s);
    s.remove();
    var lib = window[holder];
    try { delete window[holder]; } catch (e) {}
    return lib;
  }

  function wasmBlobUrl(buf, type) {
    var blob = new Blob([buf], { type: type || 'application/wasm' });
    return URL.createObjectURL(blob);
  }

  // 依次试多组加载配置，把每一步的真实错误都记下来——
  // 不同油猴环境对 blob / 动态 import / 多线程的支持差别很大，靠单一路径必翻车。
  async function createSessionWith(ort, strategy) {
    var mjsBuf = await getAssetBuffer('ortMjs', '运行时胶水');
    var wasmBuf = await getAssetBuffer('ortWasm', '运行时组件');
    var mjsLocal = toLocalBuffer(mjsBuf);
    var wasmLocal = toLocalBuffer(wasmBuf);

    if (strategy === 'blob') {
      ort.env.wasm.wasmPaths = {
        mjs: wasmBlobUrl(mjsLocal, 'text/javascript'),
        wasm: wasmBlobUrl(wasmLocal)
      };
    } else if (strategy === 'dataurl') {
      // blob 被 CSP 挡时，用 data: URL 绕过
      ort.env.wasm.wasmPaths = {
        mjs: 'data:text/javascript;base64,' + bufToBase64(mjsLocal),
        wasm: 'data:application/wasm;base64,' + bufToBase64(wasmLocal)
      };
    } else if (strategy === 'mirror') {
      // 直接指向镜像上的原始文件，让 ORT 自己下载
      ort.env.wasm.wasmPaths = mirrorsForWasm();
    } else if (strategy === 'binary') {
      ort.env.wasm.wasmBinary = wasmLocal;
      ort.env.wasm.wasmPaths = { mjs: wasmBlobUrl(mjsLocal, 'text/javascript') };
    }
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;
    ort.env.logLevel = 'error';

    var model = toLocalBuffer(await getModelBuffer());
    return await ort.InferenceSession.create(model, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all'
    });
  }

  function mirrorsForWasm() {
    var base = MIRRORS[0];
    return {
      mjs: base + ASSETS.ortMjs.name,
      wasm: base + ASSETS.ortWasm.name
    };
  }

  // 在 iframe 干净 realm 里建会话：三个二进制都传过去，wasm 走 wasmBinary 避免再发请求。
  async function createSessionInRealm() {
    var mjs = toLocalBuffer(await getAssetBuffer('ortMjs', '运行时胶水'));
    var wasm = toLocalBuffer(await getAssetBuffer('ortWasm', '运行时组件'));
    var model = toLocalBuffer(await getModelBuffer());
    var info = await ortRealm.createSession(mjs, wasm, model, true);
    log('运行时加载成功（方式：iframe 干净环境）');
    return { realm: true, inputNames: (info && info.inputNames) || [] };
  }

  async function getSession() {
    if (cache.session) return cache.session;
    if (cache.ortLoading) return cache.ortLoading;
    cache.ortLoading = (async function () {
      // 建会话期间页面的假全局必须被换掉；识别调用已经持有补丁时这里只是空操作。
      var release = beginSafeGlobals();
      try {
        var ort = ortLib || await loadOrt();
        if (ortWorker) {
          cache.session = { worker: true };
          return cache.session;
        }
        if (ortRealm) {
          var realms = await createSessionInRealm();
          cache.session = realms;
          return realms;
        }
        var strategies = ['blob', 'binary', 'dataurl', 'mirror'];
        var failures = [];
        for (var i = 0; i < strategies.length; i++) {
          try {
            var s = await createSessionWith(ort, strategies[i]);
            if (i > 0) log('运行时加载成功（方式：' + strategies[i] + '）');
            cache.session = s;
            return s;
          } catch (e) {
            var msg = String(e && e.message || e);
            failures.push(strategies[i] + ': ' + msg.slice(0, 80));
            log('加载方式 ' + strategies[i] + ' 失败：' + msg.slice(0, 60), 'warn');
          }
        }
        throw new Error('所有加载方式都失败 —— ' + failures.join(' ｜ '));
      } finally { release(); }
    })();
    try { return await cache.ortLoading; }
    finally { cache.ortLoading = null; }
  }

  // ---------- 图像预处理与 CTC 解码 ----------

  // 与 ddddocr 默认模型对齐：等比缩放到高 64，转灰度，归一化到 [0,1]，形状 [1,1,64,W]。
  function preprocessToTensor(img) {
    var th = 64;
    var w = img.naturalWidth || img.width;
    var h = img.naturalHeight || img.height;
    if (!w || !h) throw new Error('图片尺寸无效');
    var tw = Math.max(1, Math.round(w * (th / h)));
    var c = document.createElement('canvas');
    c.width = tw; c.height = th;
    var ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('canvas 不可用，无法预处理图片');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, tw, th);
    var px = ctx.getImageData(0, 0, tw, th).data;
    var out = new Float32Array(tw * th);
    for (var i = 0, p = 0; i < out.length; i++, p += 4) {
      out[i] = (0.299 * px[p] + 0.587 * px[p + 1] + 0.114 * px[p + 2]) / 255;
    }
    return { data: out, shape: [1, 1, th, tw] };
  }

  // 输出实测是 [T,1,C]，时间维在前；先 argmax，再合并连续重复与 blank(0)。
  function ctcDecode(data, dims, charset) {
    var T = dims[0];
    var C = dims[dims.length - 1];
    var parts = [];
    var prev = -1;
    for (var t = 0; t < T; t++) {
      var base = t * C;
      var best = 0;
      var bestV = -Infinity;
      for (var c = 0; c < C; c++) {
        var v = data[base + c];
        if (v > bestV) { bestV = v; best = c; }
      }
      if (best !== 0 && best !== prev) {
        var ch = charset[best];
        if (ch) parts.push(ch);
      }
      prev = best;
    }
    return parts.join('');
  }

  async function recognizeLocally(canvasOrImg) {
    // 补丁覆盖建会话 + 推理全程，结束后立刻还原页面原来的全局。
    var release = beginSafeGlobals();
    try {
      var charset = await getCharset();
      var t = preprocessToTensor(canvasOrImg);
      // 先建会话再判路径：loadOrt 可能把运行时切到 iframe realm，
      // 这时候用页面侧构造 tensor 会跨 realm，ORT 直接拒绝。
      var session = await getSession();
      if (ortWorker) {
        return await ortWorker.run(t.data, t.shape[3], t.shape[2]);
      }
      if (ortRealm) {
        return await ortRealm.run(t.data, t.shape[3], t.shape[2], charset);
      }
      var ort = ortLib;
      var feeds = {};
      feeds[session.inputNames[0]] = new ort.Tensor('float32', t.data, t.shape);
      var res = await session.run(feeds);
      var key = Object.keys(res)[0];
      var out = res[key];
      return ctcDecode(out.data, out.dims, charset);
    } finally { release(); }
  }

  // ---------- 识别媒体（img / canvas） ----------

  var KW = /(captcha|verify|verif|vcode|validate|checkcode|yzm|yanzheng|authcode|seccode|kaptcha|randcode|randomcode|securitycode|imagecode|imgcode|codeimg|safecode|valid_?code|check_?code|verificationcode|验证码)/i;

  function attrsOf(el) {
    var s = '';
    if (!el || !el.tagName) return s;
    if (el.id) s += ' id=' + el.id;
    if (el.name) s += ' name=' + el.name;
    if (typeof el.className === 'string') s += ' class=' + el.className;
    if (el.getAttribute) {
      var ls = ['alt', 'title', 'src', 'placeholder', 'aria-label', 'data-src', 'data-code'];
      for (var i = 0; i < ls.length; i++) {
        var v = el.getAttribute(ls[i]);
        if (v) s += ' ' + ls[i] + '=' + v;
      }
    }
    return s;
  }

  function nearAttrs(el, depth) {
    var s = '';
    var p = el;
    for (var i = 0; i < depth && p; i++) { s += ' ' + attrsOf(p); p = p.parentElement; }
    return s;
  }

  // 沿祖先链判断可见性：display:none 的容器会让后代同样不可见，只看元素自身不够。
  function ancestorHidden(el) {
    var p = el;
    for (var i = 0; p && p.tagName && i < 30; i++) {
      if (p.hasAttribute && p.hasAttribute('hidden')) return true;
      var st = null;
      try { st = getComputedStyle(p); } catch (e) {}
      if (st && (st.display === 'none' || st.visibility === 'hidden')) return true;
      p = p.parentElement;
    }
    return false;
  }

  function isHidden(el) {
    if (!el || !el.tagName) return true;
    var tag = el.tagName.toLowerCase();
    if (tag === 'input' && el.type === 'hidden') return true;
    return ancestorHidden(el);
  }

  function sizeOf(el) {
    var w = el.naturalWidth || el.width || el.offsetWidth || 0;
    var h = el.naturalHeight || el.height || el.offsetHeight || 0;
    if ((!w || !h) && el.getAttribute) {
      w = w || parseInt(el.getAttribute('width') || '0', 10) || 0;
      h = h || parseInt(el.getAttribute('height') || '0', 10) || 0;
    }
    if (!w || !h) {
      try {
        var st = getComputedStyle(el);
        w = w || Math.round(parseFloat(st.width) || 0);
        h = h || Math.round(parseFloat(st.height) || 0);
      } catch (e) {}
    }
    return { w: w || 0, h: h || 0 };
  }

  function mediaScore(el) {
    var score = 0;
    if (KW.test(nearAttrs(el, 3))) score += 5;
    var isCanvas = el.tagName.toLowerCase() === 'canvas';
    var sz = sizeOf(el);
    if (sz.w && sz.h) {
      var ratio = sz.w / sz.h;
      if (sz.w >= 36 && sz.h >= 14 && sz.w <= 460 && sz.h <= 180 && ratio >= 1.4 && ratio <= 9) score += 2;
      if (sz.w < 24 || sz.h < 12) score -= 3;
    }
    if (isCanvas) score += 1;
    return score;
  }

  // 哪些输入框「明显不是验证码框」，不许被填成验证码。
  // 实测踩过的坑：验证码框叫 name="code" 时不在关键词表里，配对分数和
  // 「用户名」「密码」这种 0 分框分不出高下，于是验证码被写进了用户名和密码，
  // 一次就把登录尝试次数耗掉两次。
  var LOOKS_CAPTCHA = /(captcha|verify|verif|vcode|yzm|yanzheng|authcode|seccode|kaptcha|randcode|randomcode|securitycode|imagecode|imgcode|codeimg|safecode|checkcode|验证码)/i;
  var NOT_CAPTCHA_TOKEN = /^(user|username|login|signin|signup|email|mail|account|nick|nickname|passwd|password|pwd|phone|mobile|tel|search|query|q|keyword|realname|otp|totp|2fa|mfa)$/i;
  // 两步验证 / 动态码这一类也不是验证码输入框。
  // 实测踩过的坑：NexusPHP 登录页的「两步验证」框叫 two_step_code 且有 maxlength=6，
  // 属性分比真正的验证码框（name="code"、无 maxlength）还高，于是验证码写进了两步验证框。
  var NOT_CAPTCHA_SUB = /(username|user_name|userid|user_id|passwd|password|account|nickname|e-?mail|two_?step|twostep|authenticator|dynamic_?code|google_?auth|二次验证|两步验证)/i;

  function inputTokens(el) {
    var out = [];
    if (el.id) out.push(el.id);
    if (el.name) out.push(el.name);
    if (typeof el.className === 'string') {
      var cs = el.className.split(/\s+/);
      for (var i = 0; i < cs.length; i++) if (cs[i]) out.push(cs[i]);
    }
    return out;
  }

  function looksLikeCredentialField(el) {
    var toks = inputTokens(el);
    // 名字里带 captcha/code 之类的先按验证码算，别把 user_code 这种误杀
    for (var i = 0; i < toks.length; i++) if (LOOKS_CAPTCHA.test(toks[i])) return false;
    for (var j = 0; j < toks.length; j++) {
      if (NOT_CAPTCHA_TOKEN.test(toks[j]) || NOT_CAPTCHA_SUB.test(toks[j])) return true;
    }
    return false;
  }

  // 不能填的原因。空串表示这个框可以当验证码框。
  // 单独拆出来是为了让面板能写出「这个候选为什么被排除」，而不是只说结论。
  function denyReason(el) {
    if (!el || !el.tagName || el.tagName.toLowerCase() !== 'input') return '非 input';
    var t = (el.type || 'text').toLowerCase();
    if (['text', 'tel', 'number', 'search', 'password'].indexOf(t) === -1) return 'type=' + t;
    if (el.disabled) return 'disabled';
    if (el.readOnly) return 'readOnly';
    if (t === 'password') return '密码框';
    if (looksLikeCredentialField(el)) return '用户名/密码/两步验证类字段';
    if (isHidden(el)) return '隐藏';
    return '';
  }

  function isFillable(el) { return !denyReason(el); }

  // 候选框的可读名字，写日志用
  function describeInput(el) {
    if (!el || !el.tagName) return '?';
    var s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    if (el.name) s += '[name=' + el.name + ']';
    if (el.type && el.type !== 'text') s += '(type=' + el.type + ')';
    return s;
  }

  // 取输入框所在表格行的标签文本（如「验证码:」）。非表格布局返回 ''。
  // 行文本过长说明这一行塞了多个标签，不足以定位，此时也不作为判据。
  function labelOfRow(el) {
    var p = el;
    for (var i = 0; i < 5 && p; i++) {
      if (p.tagName && p.tagName.toLowerCase() === 'tr') {
        var txt = '';
        try { txt = String(p.textContent || ''); } catch (e) { txt = ''; }
        txt = txt.replace(/\s+/g, '');
        return (txt.length > 0 && txt.length <= 24) ? txt : '';
      }
      p = p.parentElement;
    }
    return '';
  }

  function isAttached(node) {
    if (!node) return false;
    if (typeof node.isConnected === 'boolean') return node.isConnected;
    try { return document.contains(node); } catch (e) { return false; }
  }

  function domDistance(a, b) {
    var seen = [];
    var p = a;
    while (p) { seen.push(p); p = p.parentElement; }
    var d = 0;
    var q = b;
    while (q) {
      var i = seen.indexOf(q);
      if (i >= 0) return d + i;
      q = q.parentElement;
      d++;
    }
    return 999;
  }

  function scopeOf(el) {
    var f = el.closest ? el.closest('form') : null;
    if (f) return f;
    var p = el.parentElement;
    for (var i = 0; i < 3 && p && p.parentElement; i++) p = p.parentElement;
    return p || document.body;
  }

  // 打分顺便记下「为什么是这个分」。配对挑错框时，这一串原因比结论有用得多。
  function explainInputScore(input, media) {
    var score = 0;
    var why = [];
    var a = attrsOf(input);
    if (KW.test(a)) { score += 4; why.push('属性含关键词 +4'); }
    var ml = parseInt(input.getAttribute('maxlength') || input.maxLength || '0', 10);
    if (ml >= 4 && ml <= 6) { score += 2; why.push('maxlength=' + ml + ' +2'); }
    else if (ml >= 3 && ml <= 8) { score += 1; why.push('maxlength=' + ml + ' +1'); }
    if (isHidden(input)) { score -= 6; why.push('隐藏 -6'); }
    // 这里曾经有 `if (input.value) score -= 1`：被填过的框掉分，于是下一轮扫描
    // 会改挑别的框，同一个验证码就被依次写进用户名、密码。
    // 配对要稳定，这条惩罚必须去掉（去重靠 state.lastText，不靠评分）。
    var dist = domDistance(media, input);
    if (dist <= 2) { score += 2; why.push('距离' + dist + ' +2'); }
    else if (dist <= 5) { score += 1; why.push('距离' + dist + ' +1'); }
    if (dist > 12) { score -= 2; why.push('距离' + dist + ' -2'); }
    // 行标签比属性和距离都可靠：表格登录页把「验证码:」写在输入框左边，
    // 而「两步验证」行常常紧挨在验证图片上方——距离打平时，只有标签能分出谁是谁。
    var lab = labelOfRow(input);
    if (lab) {
      if (/验证码|captcha/i.test(lab)) { score += 6; why.push('行标签「' + lab + '」+6'); }
      else if (/两步验证|二次验证|双重验证|动态密码|动态码|动态口令|验证器|谷歌验证|authenticator|otp|2fa|mfa|totp/i.test(lab)) { score -= 8; why.push('行标签「' + lab + '」-8'); }
      else if (/用户名|密码|邮箱|手机|账号|帐号/i.test(lab)) { score -= 6; why.push('行标签「' + lab + '」-6'); }
      else { why.push('行标签「' + lab + '」不认识'); }
    } else {
      why.push('无行标签');
    }
    return { score: score, why: why };
  }

  function inputScore(input, media) { return explainInputScore(input, media).score; }

  // 把候选排行写成一行日志
  function formatRank(rank, limit) {
    var parts = [];
    for (var i = 0; i < rank.length && i < (limit || 4); i++) {
      var r = rank[i];
      var s = describeInput(r.input) + ' ' + r.score + '分';
      if (!r.fillable) s += '[不可填：' + r.denied + ']';
      if (r.why && r.why.length) s += '（' + r.why.join('，') + '）';
      parts.push(s);
    }
    return parts.join(' ｜ ');
  }

  // 返回 { input, score, rank }。rank 是作用域内所有 input 的打分排行（含不可填的，
  // 并注明排除原因），配对挑错框时直接看这一串就知道当时为什么这么选。
  function findInputFor(media) {
    var scope = scopeOf(media);
    var cands = scope.querySelectorAll('input');
    var rank = [];
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      var denied = denyReason(c);
      var e = explainInputScore(c, media);
      rank.push({ input: c, score: e.score, why: e.why, fillable: !denied, denied: denied });
    }
    rank.sort(function (a, b) { return b.score - a.score; });
    for (var j = 0; j < rank.length; j++) {
      if (rank[j].fillable) return { input: rank[j].input, score: rank[j].score, rank: rank };
    }
    return { input: null, score: -999, rank: rank };
  }

  function findCaptchas(root) {
    var out = [];
    var nodes = (root || document).querySelectorAll ? (root || document).querySelectorAll('img, canvas') : [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (isHidden(el)) continue;
      var ms = mediaScore(el);
      if (ms < 2) continue;
      var hit = findInputFor(el);
      var is = hit.input ? hit.score : -6;
      var total = ms + is;
      if (ms >= 5 && hit.input) total += 1;
      if (total < 5) continue;
      out.push({ media: el, input: hit.input, score: total, rank: hit.rank });
    }
    out.sort(function (a, b) { return b.score - a.score; });
    return out;
  }

  // ---------- 取图 ----------

  function guessMime(url) {
    var u = String(url).split('?')[0].toLowerCase();
    if (u.indexOf('.jpg') > -1 || u.indexOf('.jpeg') > -1) return 'image/jpeg';
    if (u.indexOf('.gif') > -1) return 'image/gif';
    if (u.indexOf('.webp') > -1) return 'image/webp';
    return 'image/png';
  }

  function renderToDataUrl(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'canvas') {
      try { return el.toDataURL('image/png'); } catch (e) {}
    }
    var sz = sizeOf(el);
    var c = document.createElement('canvas');
    c.width = sz.w || 120;
    c.height = sz.h || 40;
    var ctx = c.getContext('2d');
    if (!ctx) throw new Error('canvas 不可用，无法取图');
    ctx.drawImage(el, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  }

  // 取一张能交给推理的 <img>：同源图直接画 canvas，跨域污染再退回下载。
  async function toImageElement(el) {
    if (el.tagName.toLowerCase() === 'canvas') {
      var url = renderToDataUrl(el);
      return await loadImage(url);
    }
    var src = el.currentSrc || el.src || '';
    if (el.complete !== false && (el.naturalWidth || 0) > 0) {
      try {
        renderToDataUrl(el);   // 探测是否被跨域污染
        return el;
      } catch (e) { /* 污染，走下载 */ }
    }
    if (src && src.indexOf('data:') === 0) return await loadImage(src);
    if (!src) throw new Error('取不到图片地址');
    var abs = src;
    try { abs = new URL(src, location.href).href; } catch (e) {}
    var buf = await fetchBinary(abs, 12000);
    var b64 = 'data:' + guessMime(abs) + ';base64,' + bufToBase64(buf);
    return await loadImage(b64);
  }

  function loadImage(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('图片解码失败')); };
      img.src = url;
    });
  }

  function toDataUrl(el) { return renderToDataUrl(el); }

  // ---------- 识别（本地推理 / 自建服务） ----------

  function postOcr(endpoint, dataUrl) {
    var body = JSON.stringify({ image: dataUrl });
    return new Promise(function (resolve, reject) {
      if (typeof GM_xmlhttpRequest === 'function') {
        GM_xmlhttpRequest({
          method: 'POST', url: endpoint, data: body, timeout: 20000,
          headers: { 'Content-Type': 'application/json' },
          onload: function (r) {
            var data = null;
            try { data = JSON.parse(r.responseText); } catch (e) {}
            if (r.status >= 200 && r.status < 300 && data) resolve(data);
            else reject(new Error('服务返回 ' + r.status + (data && data.error ? '：' + data.error : '')));
          },
          onerror: function () { reject(new Error('连不上识别服务')); },
          ontimeout: function () { reject(new Error('识别超时')); }
        });
        return;
      }
      fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body })
        .then(function (r) { return r.json(); }).then(resolve, reject);
    });
  }

  function cleanText(raw) {
    if (!raw) return '';
    return String(raw).replace(/\s+/g, '').replace(/[^0-9a-zA-Z\u4e00-\u9fa5]/g, '');
  }

  async function recognize(el) {
    if (cfg.engine === 'server') {
      var res = await postOcr(cfg.endpoint, renderToDataUrl(el));
      if (res && res.check === false) throw new Error('服务端校验未通过');
      return (res && (res.text || res.result)) || '';
    }
    var img = await toImageElement(el);
    return await recognizeLocally(img);
  }

  // ---------- 写入输入框 ----------

  function fillInput(input, text) {
    if (!input || input.value === text) return false;
    input.focus();
    var proto = (typeof HTMLTextAreaElement !== 'undefined' && input instanceof HTMLTextAreaElement)
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
    try {
      var desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(input, text);
      else input.value = text;
    } catch (e) { input.value = text; }
    ['input', 'change', 'keydown', 'keyup', 'blur'].forEach(function (type) {
      try { input.dispatchEvent(new Event(type, { bubbles: true })); } catch (e) {}
    });
    return true;
  }

  function submitForm(input) {
    var form = input && input.form;
    if (!form) return false;
    try {
      if (typeof form.requestSubmit === 'function') { form.requestSubmit(); return true; }
      var btn = form.querySelector('button[type=submit], input[type=submit], button');
      if (btn) { btn.click(); return true; }
      form.submit();
      return true;
    } catch (e) { return false; }
  }

  // ---------- 调度 ----------

  var state = new WeakMap();

  function sigOf(item) {
    var el = item.media;
    var src = el.currentSrc || el.src || '';
    var sz = sizeOf(el);
    return src + '|' + sz.w + 'x' + sz.h;
  }

  async function processItem(item) {
    var el = item.media;
    var sig = sigOf(item);
    var st = state.get(el) || { sig: '', tries: 0, done: false, lastText: '', input: null, reported: false };
    if (st.sig !== sig) { st = { sig: sig, tries: 0, done: false, lastText: st.lastText, input: null, reported: false }; }
    // 配对一旦定下就钉住：每次扫描重新配对会让同一个验证码落到不同的框里。
    if (st.input && !isAttached(st.input)) {
      log('上次配对的输入框已从页面移除，重新配对', 'warn');
      st.input = null;
    }
    if (!st.input) st.input = item.input;
    var input = st.input;
    if (!input) { state.set(el, st); return; }
    // 只在「拿不准」的时候把候选排行写进日志，正常页面不刷屏。
    // 判据：可填候选并列（分差 ≤1），或者最高分本身就低（<2）。
    if (!st.reported && item.rank && item.rank.length > 1) {
      var fillables = [];
      for (var ri = 0; ri < item.rank.length; ri++) if (item.rank[ri].fillable) fillables.push(item.rank[ri]);
      if (fillables.length > 1) {
        var margin = fillables[0].score - fillables[1].score;
        if (margin <= 1 || fillables[0].score < 2) {
          st.reported = true;
          log('配对不明确（' + describeInput(el) + '），候选：' + formatRank(fillables, 4), 'warn');
        }
      }
    }
    if (st.done && input.value === st.lastText) { state.set(el, st); return; }
    if (st.tries >= 2) { state.set(el, st); return; }

    st.tries++;
    state.set(el, st);
    try {
      var text = cleanText(await recognize(el));
      if (!text) throw new Error('识别结果为空');
      if (cfg.uppercase) text = text.toUpperCase();
      if (text.length < cfg.minLen || text.length > cfg.maxLen) log('识别长度可疑：' + text, 'warn');
      st.done = true;
      st.lastText = text;
      var filled = input ? fillInput(input, text) : false;
      log((filled ? '已填入 ' + describeInput(input) + '：' : '识别结果（无输入框）：') + text);
      if (filled && cfg.autoSubmit) setTimeout(function () { submitForm(input); }, 120);
    } catch (e) {
      log('识别失败：' + (e && e.message ? e.message : e), 'error');
    }
    state.set(el, st);
  }

  // 正在进行的扫描（Promise）。并发调用复用同一个：
  // 原来第二次调用直接返回 0，面板就会把「正在识别」误报成「没找到验证码」。
  // 自动识别开着时（每 1.2s 一轮）用户再点「立即识别」必然踩到。
  var running = null;
  function scan() {
    if (!cfg.enabled) return Promise.resolve(0);
    if (running) return running;
    var p = (async function () {
      var items = findCaptchas(document).slice(0, 2);
      if (!items.length) return 0;
      for (var i = 0; i < items.length; i++) await processItem(items[i]);
      return items.length;
    })();
    running = p;
    var clear = function () { if (running === p) running = null; };
    p.then(clear, clear);
    return p;
  }

  // 自动识别（默认关闭）：勾选后页面加载完自动开始扫描。
  // 验证码图经常比 DOM 晚到，所以每 1.2s 扫一轮、最多 12 轮（约 14s），
  // 没找到就收工，不在页面上常驻定时器。processItem 按图签名去重、
  // 失败最多重试 2 次，重复扫描不会重复下载或重复识别。
  var autoScanTimer = null;
  function autoScanLoop() {
    if (!cfg.autoScan || !cfg.enabled || autoScanTimer) return;
    var rounds = 0;
    var stop = function () {
      if (autoScanTimer) { clearInterval(autoScanTimer); autoScanTimer = null; }
    };
    var tick = function () {
      if (!cfg.autoScan || !cfg.enabled) { stop(); return; }
      rounds++;
      scan().then(function () { if (rounds >= 12) stop(); }, stop);
    };
    tick();
    autoScanTimer = setInterval(tick, 1200);
  }

  // ---------- 面板 ----------

  var ui = { root: null, body: null, log: null, pill: null, status: null };

  // 隐藏时保留 DOM 与识别能力，只是不显示，随时可从油猴菜单恢复。
  function applyPillVisibility() {
    if (!ui.root) return;
    ui.root.style.display = cfg.hidePill ? 'none' : '';
  }

  function renderLog() {
    if (!ui || !ui.log) return;
    ui.log.innerHTML = '';
    for (var i = logs.length - 1; i >= 0; i--) {
      var d = document.createElement('div');
      d.className = 'ca-line ca-' + logs[i].kind;
      d.textContent = logs[i].t + '  ' + logs[i].msg;
      ui.log.appendChild(d);
    }
  }

  function buildUI() {
    if (!IS_TOP || typeof document === 'undefined' || !document.body) return;
    if (document.getElementById('ca-root')) return;
    var style = document.createElement('style');
    style.textContent = [
      '#ca-root{position:fixed;right:16px;bottom:16px;z-index:2147483647;font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#1b1b1f}',
      '#ca-pill{background:#1b1b1f;color:#fff;padding:7px 12px;border-radius:16px;cursor:pointer;box-shadow:0 3px 12px rgba(0,0,0,.28);user-select:none}',
      '#ca-pill.ca-off{background:#8a8a92}',
      '#ca-body{display:none;width:300px;margin-top:8px;background:#fff;border:1px solid #e3e3e8;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.18);padding:12px}',
      '#ca-body.ca-open{display:block}',
      '.ca-row{display:flex;align-items:center;justify-content:space-between;margin:6px 0;gap:8px}',
      '.ca-row label{color:#444;white-space:nowrap}',
      '.ca-row input[type=text]{flex:1;min-width:0;border:1px solid #d7d7dd;border-radius:6px;padding:4px 6px;font-size:12px}',
      '.ca-row select{flex:1;border:1px solid #d7d7dd;border-radius:6px;padding:3px 5px;font-size:12px}',
      '.ca-btn{border:1px solid #d7d7dd;background:#f7f7f9;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:12px}',
      '.ca-btn:hover{background:#eeeef2}',
      '#ca-log{margin-top:8px;max-height:130px;overflow:auto;background:#fafafc;border:1px solid #eeeef2;border-radius:6px;padding:6px;font-size:11px;line-height:1.6}',
      '.ca-line{white-space:pre-wrap;word-break:break-all;color:#555}',
      '.ca-error{color:#c0392b}.ca-warn{color:#b7791f}',
      '#ca-title{font-weight:600;margin-bottom:6px;display:flex;justify-content:space-between;align-items:center;gap:8px}',
      '#ca-status{color:#888;font-size:11px;margin-top:4px;min-height:16px}',
      '#ca-pill-ver{opacity:.55;font-size:11px}',
      '#ca-ver{color:#999;font-size:11px;font-weight:400}'
    ].join('\n');
    document.head.appendChild(style);

    var root = document.createElement('div');
    root.id = 'ca-root';
    root.innerHTML = [
      '<div id="ca-pill">验证码助手 <span id="ca-pill-ver">v' + VERSION + '</span></div>',
      '<div id="ca-body">',
      '  <div id="ca-title"><span>验证码自动识别 <span id="ca-ver">v' + VERSION + '</span></span>' +
      '<span class="ca-btn" id="ca-close">收起</span></div>',
      '  <div class="ca-row"><label><input type="checkbox" id="ca-enabled"> 启用</label>',
      '    <label><input type="checkbox" id="ca-autoscan"> 自动识别</label></div>',
      '  <div class="ca-row"><label><input type="checkbox" id="ca-autosubmit"> 自动提交</label>',
      '    <label><input type="checkbox" id="ca-uppercase"> 转大写</label></div>',
      '  <div class="ca-row"><label><input type="checkbox" id="ca-hidepill"> 隐藏悬浮条</label>',
      '    <span id="ca-hint" style="color:#999;font-size:11px">用油猴菜单恢复</span></div>',
      '  <div class="ca-row"><label>识别方式</label><select id="ca-engine">',
      '    <option value="local">浏览器内（免服务）</option>',
      '    <option value="server">自建服务</option>',
      '  </select></div>',
      '  <div class="ca-row" id="ca-endpoint-row"><label>服务地址</label><input type="text" id="ca-endpoint"></div>',
      '  <div class="ca-row"><span>识别一次</span><span class="ca-btn" id="ca-scan">立即识别</span></div>',
      '  <div class="ca-row"><span>环境自检</span><span class="ca-btn" id="ca-diag">运行诊断</span></div>',
      '  <div id="ca-status"></div>',
      '  <div id="ca-log"></div>',
      '</div>'
    ].join('');
    document.body.appendChild(root);

    ui.root = root;
    ui.pill = root.querySelector('#ca-pill');
    ui.body = root.querySelector('#ca-body');
    ui.log = root.querySelector('#ca-log');
    ui.status = root.querySelector('#ca-status');

    var $ = function (id) { return root.querySelector('#' + id); };
    $('ca-enabled').checked = cfg.enabled;
    $('ca-autoscan').checked = cfg.autoScan;
    $('ca-autosubmit').checked = cfg.autoSubmit;
    $('ca-uppercase').checked = cfg.uppercase;
    $('ca-hidepill').checked = cfg.hidePill;
    $('ca-engine').value = cfg.engine;
    $('ca-endpoint').value = cfg.endpoint;
    $('ca-endpoint-row').style.display = cfg.engine === 'server' ? '' : 'none';
    ui.pill.className = cfg.enabled ? '' : 'ca-off';

    ui.pill.addEventListener('click', function () { ui.body.classList.toggle('ca-open'); });
    $('ca-close').addEventListener('click', function () { ui.body.classList.remove('ca-open'); });
    $('ca-enabled').addEventListener('change', function (e) {
      cfg.enabled = e.target.checked; saveCfg();
      ui.pill.className = cfg.enabled ? '' : 'ca-off';
    });
    $('ca-autoscan').addEventListener('change', function (e) {
      cfg.autoScan = e.target.checked; saveCfg();
      // 当场生效，不用刷新页面
      if (cfg.autoScan) autoScanLoop();
      else log('自动识别已关闭，本页的扫描停止；下次加载页面不再自动识别');
    });
    $('ca-autosubmit').addEventListener('change', function (e) { cfg.autoSubmit = e.target.checked; saveCfg(); });
    $('ca-uppercase').addEventListener('change', function (e) { cfg.uppercase = e.target.checked; saveCfg(); });
    $('ca-hidepill').addEventListener('change', function (e) {
      cfg.hidePill = e.target.checked; saveCfg();
      applyPillVisibility();
      if (cfg.hidePill) log('悬浮条已隐藏，可通过油猴菜单「显示/隐藏悬浮条」恢复');
    });
    $('ca-engine').addEventListener('change', function (e) {
      cfg.engine = e.target.value; saveCfg();
      $('ca-endpoint-row').style.display = cfg.engine === 'server' ? '' : 'none';
    });
    $('ca-endpoint').addEventListener('change', function (e) { cfg.endpoint = e.target.value.trim(); saveCfg(); });
    $('ca-scan').addEventListener('click', function () {
      if (!cfg.enabled) { log('已停用：请先勾选「启用」', 'warn'); return; }
      scan().then(function (n) {
        if (n) progress('已处理 ' + n + ' 个验证码');
        else log('没找到验证码：页面上没有可识别的验证码图', 'warn');
      });
    });
    $('ca-diag').addEventListener('click', function () { runDiagnostics(); });
    applyPillVisibility();
    renderLog();
  }

  // ---------- 环境自检 ----------

  // 只读检查：不下载资源、不求值远程代码、不创建模型会话。
  // 之前的诊断会逐个策略创建会话，在受限沙箱里把页面拖到无响应。
  function runDiagnostics() {
    log('===== 开始自检 v' + VERSION + ' =====');
    log('页面：' + location.host + (location.protocol === 'https:' ? ' (https)' : ' (http)'));
    log('isSecureContext=' + (typeof isSecureContext !== 'undefined' ? isSecureContext : '?'));

    var caps = [];
    caps.push('fetch=' + (typeof fetch));
    caps.push('crypto.subtle=' + (!!(typeof crypto !== 'undefined' && crypto.subtle)));
    caps.push('Blob=' + (typeof Blob));
    caps.push('Worker=' + (typeof Worker));
    caps.push('WebAssembly=' + (typeof WebAssembly));
    log('能力：' + caps.join(' '));

    var mapOk = true;
    try {
      var mm = new Map();
      mm.set('a', 1);
      mapOk = mm.get('absent') === undefined && mm.get('a') === 1;
    } catch (e) { mapOk = false; }
    log('Map 行为正常：' + mapOk);

    var missing = [];
    ['BigInt', 'BigInt64Array', 'BigUint64Array', 'Set', 'Promise', 'Uint8Array', 'Float32Array', 'ArrayBuffer'].forEach(function (n) {
      try { if (typeof eval(n) !== 'function') missing.push(n); } catch (e) { missing.push(n); }
    });
    var bigintOk = bigIntTrusted();
    log('全局构造器：' + (missing.length ? '缺失 ' + missing.join(',') : '齐全') +
      (bigintOk ? '' : '（BigInt 非原生）'));
    if (!bigintOk) {
      log('BigInt 非原生（安全软件注入常见）：推理会走 Worker / iframe 隔离环境。', 'warn');
    }

    var cachedModel = gmGet(MODEL_CACHE_KEY + '_model', '');
    log('已缓存模型：' + (cachedModel ? '是（' + Math.round(cachedModel.length * 3 / 4 / 1048576) + ' MB）' : '否'));
    // 运行时组件的缓存状态：没缓存的话，每次打开页面都要重下 11MB。
    var cachedAssets = [];
    for (var ak in ASSETS) {
      var cv = gmGet(MODEL_CACHE_KEY + '_asset_' + ak, '');
      cachedAssets.push(ak + (cv ? '✓' : '✗'));
    }
    log('已缓存资源：' + cachedAssets.join(' '));
    log('识别方式：' + (cfg.engine === 'server' ? '自建服务 ' + cfg.endpoint : '浏览器内推理'));

    if (typeof crypto === 'undefined' || !crypto.subtle) {
      log('HTTP 非安全上下文：crypto.subtle 不可用，将使用内置 SHA-256 校验下载内容。');
    }
    // 候选框排行：配对挑错框时，这一段能直接看出当时为什么那么选。
    // 纯 DOM 计算，不发网络请求、不求值远程代码。
    try {
      var found = findCaptchas(document);
      if (!found.length) {
        log('候选框排行：页面上没找到验证码图（检查图片是否可见、尺寸是否离谱）');
      }
      for (var ci = 0; ci < found.length && ci < 2; ci++) {
        log('验证码图 #' + (ci + 1) + '：' + describeInput(found[ci].media) + ' 总分 ' + found[ci].score);
        log('  候选框排行：' + (found[ci].rank && found[ci].rank.length
          ? formatRank(found[ci].rank, 5) : '（作用域内没有 input）'));
      }
    } catch (e) {
      log('候选框排行计算失败：' + (e && e.message ? e.message : e), 'warn');
    }
    log('===== 自检结束（只读，未加载任何远程代码）=====');
  }

  // ---------- 启动 ----------

  function boot() {
    if (typeof window.__CAPTCHA_ASSIST_NO_UI__ === 'undefined') buildUI();
    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('显示/隐藏悬浮条', function () {
        cfg.hidePill = !cfg.hidePill; saveCfg(); applyPillVisibility();
      });
      GM_registerMenuCommand('立即识别验证码', function () { scan(); });
      GM_registerMenuCommand('预下载识别模型', function () {
        getSession().then(function () { log('模型已就绪并缓存'); }, function (e) { log('模型下载失败：' + e.message, 'error'); });
      });
    }
    // 自动识别默认关闭：自动执行会在含验证码的页面上静默下载运行时并创建会话，
    // 在受限沙箱里已实测把页面拖到无响应。要不要承担这个代价交给用户勾选，
    // 默认配置下依旧零自动执行（test/no_autoheavy.mjs 守护这条）。
    if (cfg.autoScan) autoScanLoop();
  }

  if (typeof window !== 'undefined') {
    window.__captchaAssist = {
      findCaptchas: findCaptchas,
      scan: scan,
      fillInput: fillInput,
      cleanText: cleanText,
      recognize: recognize,
      recognizeLocally: recognizeLocally,
      ctcDecode: ctcDecode,
      preprocessToTensor: preprocessToTensor,
      toDataUrl: toDataUrl,
      getSession: getSession,
      getCharset: getCharset,
      loadOrt: loadOrt,
      sha256Hex: sha256Hex,
      runDiagnostics: runDiagnostics,
      findInputFor: findInputFor,
      explainInputScore: explainInputScore,
      formatRank: formatRank,
      describeInput: describeInput,
      cfg: cfg,
      logs: logs,
      ui: ui,
      setOrt: function (o) { ortLib = o; }
    };
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }
})();
