// ==UserScript==
// @name         验证码自动识别与补全
// @namespace    local.captcha.assist
// @version      2.7.0
// @description  自动发现页面验证码并在浏览器内完成识别与填写；默认不在任何页面运行，需自行添加站点
// @author       local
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
// @connect      gcore.jsdelivr.net
// @connect      fastly.jsdelivr.net
// @connect      registry.npmmirror.com
// @connect      gh-proxy.com
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-idle
// @noframes     false
//
// ── 更新检查 ──────────────────────────────────────────────
// GitHub 的 raw 与 jsdelivr 在国内经常连不上，这里用可达的代理地址。
// 拉不到更新很正常，直接重新下载脚本覆盖安装即可。
// @updateURL    https://gh-proxy.com/https://raw.githubusercontent.com/upcyan/captcha-helper/main/captcha-helper.user.js
// @downloadURL  https://gh-proxy.com/https://raw.githubusercontent.com/upcyan/captcha-helper/main/captcha-helper.user.js
// ==/UserScript==

(function () {
  'use strict';

  var VERSION = '2.7.0';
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

  // 实测 GitHub 直连在国内常常超时，代理反而更快，所以代理排前面。
  var MIRRORS = [
    'https://gh-proxy.com/https://github.com/' + REPO + '/releases/download/' + ASSET_TAG + '/',
    'https://ghproxy.net/https://github.com/' + REPO + '/releases/download/' + ASSET_TAG + '/',
    'https://github.com/' + REPO + '/releases/download/' + ASSET_TAG + '/'
  ];

  var DEFAULTS = {
    enabled: true,
    engine: 'local',          // local = 浏览器内推理；server = 自建识别服务
    endpoint: 'http://127.0.0.1:8848/ocr',
    autoSubmit: false,
    autoOnChange: true,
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
  function gmSet(k, v) {
    try { if (typeof GM_setValue === 'function') { GM_setValue(k, v); return; } } catch (e) {}
    try { localStorage.setItem(k, v); } catch (e) {}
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
  function progress(msg) { if (ui.status) ui.status.textContent = msg; }

  // ---------- 资源下载与缓存 ----------

  function fetchBinary(url, timeoutMs) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      function done(fn, v) { if (!settled) { settled = true; fn(v); } }
      var timer = setTimeout(function () { done(reject, new Error('下载超时')); }, timeoutMs || 120000);
      try {
        if (typeof GM_xmlhttpRequest === 'function') {
          GM_xmlhttpRequest({
            method: 'GET', url: url, responseType: 'arraybuffer', timeout: timeoutMs || 120000,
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
          return r.arrayBuffer();
        }).then(function (b) { clearTimeout(timer); done(resolve, b); },
                function (e) { clearTimeout(timer); done(reject, e); });
      } catch (e) { clearTimeout(timer); done(reject, e); }
    });
  }

  async function sha256Hex(buf) {
    if (!(typeof crypto !== 'undefined' && crypto.subtle && crypto.subtle.digest)) return null;
    try {
      var d = await crypto.subtle.digest('SHA-256', buf);
      return Array.prototype.map.call(new Uint8Array(d), function (b) {
        return ('0' + b.toString(16)).slice(-2);
      }).join('');
    } catch (e) { return null; }
  }

  // 依次尝试各镜像，校验 SHA-256，全部失败才报错。
  async function downloadAsset(key, label) {
    var asset = ASSETS[key];
    var lastErr = null;
    for (var i = 0; i < MIRRORS.length; i++) {
      var url = MIRRORS[i] + asset.name;
      try {
        progress('下载' + (label || asset.name) + '（' + (i + 1) + '/' + MIRRORS.length + '）…');
        var buf = await fetchBinary(url, asset.name.endsWith('.wasm') ? 180000 : 240000);
        var hex = await sha256Hex(buf);
        if (hex && hex !== asset.sha256) { lastErr = new Error('校验失败'); continue; }
        return buf;
      } catch (e) { lastErr = e; }
    }
    throw new Error('资源下载失败：' + asset.name + '（' + (lastErr && lastErr.message) + '）');
  }

  var cache = { charset: null, session: null, ortLoading: null, modelBuf: null };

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

  function loadOrt() {
    if (ortLib) return Promise.resolve(ortLib);
    if (!ortCode) return downloadAsset('ortJs', '推理运行时').then(function (buf) {
      ortCode = new TextDecoder('utf-8').decode(buf);
      return loadOrt();
    });
    // 有些油猴沙箱用代理改写全局，Map.prototype.get 找不到键时返回 null 而非 undefined。
    // onnxruntime 用 `backends.get(name) === void 0` 判断"未注册"，null 会让它误判，
    // 接着读 null.priority 就崩在模块求值阶段——怎么改加载方式都救不回来。
    // 所以求值前先探测，异常就注入一个行为合规的 Map。
    var safeMap = getSafeMap();
    var safeGlobals = getSafeGlobals();

    // 求值方式也备两条：new Function 在部分扩展沙箱里会被拦截或行为异常，
    // 退回 script 标签（脚本在页面上下文执行，全局可见）。
    var attempts = [
      { name: 'new Function', run: function () {
        // 把探测到的全局按形参注入，缺哪个补哪个，避免沙箱遮蔽导致运行时崩
        var names = ['Map', 'BigInt', 'BigInt64Array', 'BigUint64Array', 'Set', 'Promise',
          'Uint8Array', 'Float32Array', 'ArrayBuffer'];
        var args = names.map(function (n) {
          return n === 'Map' ? safeMap : (safeGlobals[n] || null);
        });
        var factory = new Function(names.join(','),
          ortCode + '\n;return typeof ort !== "undefined" ? ort : undefined;');
        return factory.apply(null, args);
      } },
      { name: 'script 标签', run: function () {
        return injectScriptSync(ortCode);
      } }
    ];

    var errors = [];
    for (var i = 0; i < attempts.length; i++) {
      try {
        var lib = attempts[i].run();
        if (lib && lib.InferenceSession) {
          ortLib = lib;
          if (i > 0) log('运行时通过「' + attempts[i].name + '」加载成功');
          return Promise.resolve(ortLib);
        }
        errors.push(attempts[i].name + ': 未返回 InferenceSession');
      } catch (e) {
        var msg = String(e && e.message || e);
        if (/Content Security Policy|unsafe-eval/i.test(msg)) {
          throw new Error('该页面 CSP 禁止动态求值，浏览器内模式不可用，请在面板切到「自建服务」');
        }
        // 把堆栈最内层几帧带上，否则只剩一句无从下手的 message
        var frames = String(e && e.stack || '').split('\n')
          .filter(function (l) { return /\bat\b/.test(l); })
          .slice(0, 3)
          .map(function (l) { return l.trim().replace(/^at\s+/, '').slice(0, 100); });
        var detail = attempts[i].name + ': ' + msg.slice(0, 90);
        if (frames.length) detail += ' <' + frames.join(' ↑ ') + '>';
        errors.push(detail);
        lastDiag = detail;
      }
    }
    throw new Error('推理运行时加载失败 —— ' + errors.join(' ｜ '));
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

  // 油猴沙箱可能遮蔽部分全局构造器（实测 BigInt 取不到），
  // onnxruntime 内部会用它做 int64 转换，缺失时报 "Cannot convert undefined to a BigInt"。
  // 这里从页面全局取一份可信的引用，传给求值过程兜底。
  function getSafeGlobals() {
    var g = {};
    var candidates = {
      BigInt: 'function',
      BigInt64Array: 'function',
      BigUint64Array: 'function',
      Map: 'function',
      Set: 'function',
      Promise: 'function',
      Uint8Array: 'function',
      Float32Array: 'function',
      ArrayBuffer: 'function'
    };
    var host = null;
    try { host = window; } catch (e) {}
    for (var name in candidates) {
      var val = null;
      try { val = eval(name); } catch (e) { val = null; }
      if (typeof val === 'function') { g[name] = val; continue; }
      try {
        if (host && typeof host[name] === 'function') { g[name] = host[name]; continue; }
      } catch (e) {}
      // 最后从 iframe 里取一份干净的
      try {
        var f = document.createElement('iframe');
        f.style.display = 'none';
        (document.body || document.documentElement).appendChild(f);
        var fv = f.contentWindow[name];
        f.remove();
        if (typeof fv === 'function') g[name] = fv;
      } catch (e) {}
    }
    return g;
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
    var mjsBuf = await downloadAsset('ortMjs', '运行时胶水');
    var wasmBuf = await downloadAsset('ortWasm', '运行时组件');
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

  async function getSession() {
    if (cache.session) return cache.session;
    if (cache.ortLoading) return cache.ortLoading;
    cache.ortLoading = (async function () {
      var ort = ortLib || await loadOrt();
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
    var session = await getSession();
    var charset = await getCharset();
    var t = preprocessToTensor(canvasOrImg);
    var ort = ortLib;
    var feeds = {};
    feeds[session.inputNames[0]] = new ort.Tensor('float32', t.data, t.shape);
    var res = await session.run(feeds);
    var key = Object.keys(res)[0];
    var out = res[key];
    return ctcDecode(out.data, out.dims, charset);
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

  function isFillable(el) {
    if (!el || el.tagName.toLowerCase() !== 'input') return false;
    var t = (el.type || 'text').toLowerCase();
    if (['text', 'tel', 'number', 'search', 'password'].indexOf(t) === -1) return false;
    if (el.disabled || el.readOnly) return false;
    return !isHidden(el);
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

  function inputScore(input, media) {
    var score = 0;
    var a = attrsOf(input);
    if (KW.test(a)) score += 4;
    var ml = parseInt(input.getAttribute('maxlength') || input.maxLength || '0', 10);
    if (ml >= 4 && ml <= 6) score += 2;
    else if (ml >= 3 && ml <= 8) score += 1;
    if (isHidden(input)) score -= 6;
    if (input.value) score -= 1;
    var dist = domDistance(media, input);
    if (dist <= 2) score += 2;
    else if (dist <= 5) score += 1;
    if (dist > 12) score -= 2;
    return score;
  }

  function findInputFor(media) {
    var scope = scopeOf(media);
    var cands = scope.querySelectorAll('input');
    var best = null;
    var bestScore = -999;
    for (var i = 0; i < cands.length; i++) {
      var c = cands[i];
      if (!isFillable(c)) continue;
      var s = inputScore(c, media);
      if (s > bestScore) { bestScore = s; best = c; }
    }
    return best ? { input: best, score: bestScore } : null;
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
      var is = hit ? hit.score : -6;
      var total = ms + is;
      if (ms >= 5 && hit) total += 1;
      if (total < 5) continue;
      out.push({ media: el, input: hit ? hit.input : null, score: total });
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
    var input = item.input;
    var st = state.get(el) || { sig: '', tries: 0, done: false, lastText: '' };
    var sig = sigOf(item);
    if (st.sig !== sig) { st = { sig: sig, tries: 0, done: false, lastText: st.lastText }; }
    if (st.done && (!input || input.value === st.lastText)) { state.set(el, st); return; }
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
      log((filled ? '已填入：' : '识别结果（无输入框）：') + text);
      if (filled && cfg.autoSubmit) setTimeout(function () { submitForm(input); }, 120);
    } catch (e) {
      log('识别失败：' + (e && e.message ? e.message : e), 'error');
    }
    state.set(el, st);
  }

  var running = false;
  async function scan() {
    if (!cfg.enabled || running) return 0;
    running = true;
    try {
      var items = findCaptchas(document).slice(0, 2);
      if (!items.length) return 0;
      for (var i = 0; i < items.length; i++) await processItem(items[i]);
      return items.length;
    } finally { running = false; }
  }

  var timer = null;
  function scheduleScan(delay) {
    if (timer) clearTimeout(timer);
    timer = setTimeout(function () { timer = null; scan(); }, delay || 500);
  }

  function observe() {
    if (!document.body || typeof MutationObserver === 'undefined') return;
    var mo = new MutationObserver(function (records) {
      if (!cfg.enabled || !cfg.autoOnChange) return;
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === 'attributes' || (r.addedNodes && r.addedNodes.length)) { scheduleScan(700); return; }
      }
    });
    mo.observe(document.body, {
      childList: true, subtree: true,
      attributes: true, attributeFilter: ['src', 'style', 'class']
    });
  }

  // ---------- 面板 ----------

  var ui = { root: null, body: null, log: null, pill: null, status: null };

  // 隐藏时保留 DOM 与识别能力，只是不显示，随时可从油猴菜单恢复。
  function applyPillVisibility() {
    if (!ui.root) return;
    ui.root.style.display = cfg.hidePill ? 'none' : '';
  }

  function renderLog() {
    if (!ui.log) return;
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
      '    <label><input type="checkbox" id="ca-autosubmit"> 自动提交</label></div>',
      '  <div class="ca-row"><label><input type="checkbox" id="ca-autochange"> 刷新后识别</label>',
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
    $('ca-autosubmit').checked = cfg.autoSubmit;
    $('ca-autochange').checked = cfg.autoOnChange;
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
      if (cfg.enabled) scheduleScan(200);
    });
    $('ca-autosubmit').addEventListener('change', function (e) { cfg.autoSubmit = e.target.checked; saveCfg(); });
    $('ca-autochange').addEventListener('change', function (e) { cfg.autoOnChange = e.target.checked; saveCfg(); });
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
      scan().then(function (n) { if (!n) log('没找到验证码', 'warn'); });
    });
    $('ca-diag').addEventListener('click', function () { runDiagnostics(); });
    applyPillVisibility();
    renderLog();
  }

  // ---------- 环境自检 ----------

  // 出错时用户只需要看日志，不用开控制台找堆栈。
  async function runDiagnostics() {
    log('===== 开始自检 v' + VERSION + ' =====');
    log('页面：' + location.host + '  UA：' + (navigator.userAgent.match(/Chrome\/[\d.]+/) || ['?'])[0]);

    // 关键 API 是否可用
    var caps = [];
    caps.push('fetch=' + (typeof fetch));
    caps.push('crypto.subtle=' + (!!(typeof crypto !== 'undefined' && crypto.subtle)));
    caps.push('Blob=' + (typeof Blob));
    caps.push('Worker=' + (typeof Worker));
    caps.push('crossOriginIsolated=' + (typeof crossOriginIsolated !== 'undefined' ? crossOriginIsolated : '?'));
    log('能力：' + caps.join(' '));

    log('运行时脚本：' + (ortCode ? ortCode.length + ' 字符，开头 ' + JSON.stringify(ortCode.slice(0, 24)) : '未下载'));
    if (typeof isSecureContext !== 'undefined') log('isSecureContext=' + isSecureContext);

    log('运行时脚本：' + (ortCode ? ortCode.length + ' 字符，开头 ' + JSON.stringify(ortCode.slice(0, 24)) : '未下载'));
    log('isSecureContext=' + (typeof isSecureContext !== 'undefined' ? isSecureContext : '?'));
    var mapOk = true;
    try {
      var mm = new Map();
      mm.set('a', 1);
      mapOk = mm.get('absent') === undefined && mm.get('a') === 1;
    } catch (e) { mapOk = false; }
    log('Map 行为正常：' + mapOk + (mapOk ? '' : '（已自动修补）'));
    var sg = getSafeGlobals();
    var missing = [];
    ['BigInt', 'BigInt64Array', 'Set', 'Promise', 'Uint8Array', 'Float32Array'].forEach(function (n) {
      if (!sg[n]) missing.push(n);
    });
    log('全局构造器：' + (missing.length ? '缺失 ' + missing.join(',') : '齐全'));

    try {
      var ort = await loadOrt();
      log('运行时模块加载成功，版本 ' + ((ort.env && ort.env.versions && ort.env.versions.web) || '?'));
    } catch (e) {
      log('运行时模块加载失败：' + e.message, 'error');
      log('===== 自检结束 =====');
      return;
    }

    // 逐个策略试，把真实错误暴露出来
    var ortRef = ortLib;
    var strategies = ['blob', 'binary', 'dataurl', 'mirror'];
    for (var i = 0; i < strategies.length; i++) {
      var s = strategies[i];
      try {
        progress('自检：' + s);
        var sess = await createSessionWith(ortRef, s);
        log('策略 ' + s + ' 可用（输入 ' + sess.inputNames.join(',') + '）');
        if (!cache.session) cache.session = sess;
      } catch (e) {
        log('策略 ' + s + ' 不可用：' + String(e && e.message || e).slice(0, 120), 'warn');
      }
    }
    progress('');
    log('===== 自检结束，把以上日志发我即可定位 =====');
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
    observe();
    if (cfg.enabled) scheduleScan(800);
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
      runDiagnostics: runDiagnostics,
      cfg: cfg,
      logs: logs,
      ui: ui,
      setOrt: function (o) { ortLib = o; }
    };
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
    window.addEventListener('load', function () { if (cfg.enabled) scheduleScan(400); });
  }
})();