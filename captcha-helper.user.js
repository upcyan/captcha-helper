// ==UserScript==
// @name         验证码自动识别与补全
// @namespace    local.captcha.assist
// @version      1.0.0
// @description  自动发现页面上的图片验证码，调用本地 ddddocr 服务识别并填入输入框；支持自动提交、验证码刷新后自动重识别
// @author       local
// @match        *://*/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_addStyle
// @connect      127.0.0.1
// @connect      localhost
// @run-at       document-idle
// @noframes     false
// ==/UserScript==

(function () {
  'use strict';

  var CFG_KEY = 'captcha_assist_cfg_v1';
  var DEFAULTS = {
    enabled: true,
    endpoint: 'http://127.0.0.1:8848/ocr',
    autoSubmit: false,
    autoOnChange: true,
    uppercase: true,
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
    var scopes = [root || document];
    for (var si = 0; si < scopes.length; si++) {
      var nodes = scopes[si].querySelectorAll ? scopes[si].querySelectorAll('img, canvas') : [];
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
    }
    out.sort(function (a, b) { return b.score - a.score; });
    return out;
  }

  // ---------- 图像转 dataURL ----------

  function guessMime(url) {
    var u = String(url).split('?')[0].toLowerCase();
    if (u.indexOf('.jpg') > -1 || u.indexOf('.jpeg') > -1) return 'image/jpeg';
    if (u.indexOf('.gif') > -1) return 'image/gif';
    if (u.indexOf('.webp') > -1) return 'image/webp';
    return 'image/png';
  }

  function bufToBase64(buf) {
    var bytes = new Uint8Array(buf);
    var chunk = 0x8000;
    var parts = [];
    for (var i = 0; i < bytes.length; i += chunk) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunk)));
    }
    return btoa(parts.join(''));
  }

  function fetchBinary(url) {
    return new Promise(function (resolve, reject) {
      try {
        if (typeof GM_xmlhttpRequest === 'function') {
          GM_xmlhttpRequest({
            method: 'GET', url: url, responseType: 'arraybuffer', timeout: 12000,
            onload: function (r) {
              if (r.status >= 200 && r.status < 300 && r.response) resolve(r.response);
              else reject(new Error('HTTP ' + r.status));
            },
            onerror: function () { reject(new Error('网络错误')); },
            ontimeout: function () { reject(new Error('超时')); }
          });
          return;
        }
        fetch(url, { credentials: 'include' }).then(function (r) {
          if (!r.ok) throw new Error('HTTP ' + r.status);
          return r.arrayBuffer();
        }).then(resolve, reject);
      } catch (e) { reject(e); }
    });
  }

  function canvasDataUrl(img) {
    var sz = sizeOf(img);
    var c = document.createElement('canvas');
    c.width = sz.w || 120;
    c.height = sz.h || 40;
    var ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/png');
  }

  async function toDataUrl(el) {
    var tag = el.tagName.toLowerCase();
    if (tag === 'canvas') {
      try { return el.toDataURL('image/png'); } catch (e) {}
    }
    var src = el.currentSrc || el.src || '';
    if (src.indexOf('data:') === 0) return src;
    if (src && el.complete !== false && (el.naturalWidth || 0) > 0) {
      try { return canvasDataUrl(el); } catch (e) { /* 跨域污染，走下载 */ }
    }
    if (!src) throw new Error('取不到图片地址');
    var abs = src;
    try { abs = new URL(src, location.href).href; } catch (e) {}
    var buf = await fetchBinary(abs);
    return 'data:' + guessMime(abs) + ';base64,' + bufToBase64(buf);
  }

  // ---------- 调用识别服务 ----------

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
      fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body
      }).then(function (r) { return r.json(); }).then(resolve, reject);
    });
  }

  function cleanText(raw) {
    if (!raw) return '';
    return String(raw).replace(/\s+/g, '').replace(/[^0-9a-zA-Z\u4e00-\u9fa5]/g, '');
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

  // ---------- 调度：扫描 / 去重 / 重试 ----------

  var state = new WeakMap();

  function sigOf(item) {
    var el = item.media;
    var src = el.currentSrc || el.src || '';
    return src + '|' + sizeOf(el).w + 'x' + sizeOf(el).h;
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
      var dataUrl = await toDataUrl(el);
      var res = await postOcr(cfg.endpoint, dataUrl);
      var text = cleanText(res.text || res.result || '');
      if (!text) throw new Error('识别结果为空');
      // ddddocr 对字母默认输出小写，而验证码基本以大写呈现，默认统一转大写。
      if (cfg.uppercase) text = text.toUpperCase();
      if (res.check === false) throw new Error('服务端校验未通过');
      if (text.length < cfg.minLen || text.length > cfg.maxLen) log('识别长度可疑：' + text, 'warn');
      st.done = true;
      st.lastText = text;
      var filled = false;
      if (input) filled = fillInput(input, text);
      log((filled ? '已填入：' : '识别结果（无输入框）：') + text);
      if (filled && cfg.autoSubmit) {
        setTimeout(function () { submitForm(input); }, 120);
      }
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

  // ---------- 监听页面变化 ----------

  function observe() {
    if (!document.body || typeof MutationObserver === 'undefined') return;
    var mo = new MutationObserver(function (records) {
      if (!cfg.enabled || !cfg.autoOnChange) return;
      for (var i = 0; i < records.length; i++) {
        var r = records[i];
        if (r.type === 'attributes') { scheduleScan(700); return; }
        if (r.addedNodes && r.addedNodes.length) { scheduleScan(700); return; }
      }
    });
    mo.observe(document.body, {
      childList: true, subtree: true,
      attributes: true, attributeFilter: ['src', 'style', 'class']
    });
  }

  // ---------- 面板 ----------

  var ui = { root: null, body: null, log: null, pill: null };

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
      '#ca-body{display:none;width:290px;margin-top:8px;background:#fff;border:1px solid #e3e3e8;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.18);padding:12px}',
      '#ca-body.ca-open{display:block}',
      '.ca-row{display:flex;align-items:center;justify-content:space-between;margin:6px 0;gap:8px}',
      '.ca-row label{color:#444;white-space:nowrap}',
      '.ca-row input[type=text]{flex:1;min-width:0;border:1px solid #d7d7dd;border-radius:6px;padding:4px 6px;font-size:12px}',
      '.ca-btn{border:1px solid #d7d7dd;background:#f7f7f9;border-radius:6px;padding:4px 10px;cursor:pointer;font-size:12px}',
      '.ca-btn:hover{background:#eeeef2}',
      '#ca-log{margin-top:8px;max-height:130px;overflow:auto;background:#fafafc;border:1px solid #eeeef2;border-radius:6px;padding:6px;font-size:11px;line-height:1.6}',
      '.ca-line{white-space:pre-wrap;word-break:break-all;color:#555}',
      '.ca-error{color:#c0392b}.ca-warn{color:#b7791f}',
      '#ca-title{font-weight:600;margin-bottom:6px;display:flex;justify-content:space-between;align-items:center}'
    ].join('\n');
    document.head.appendChild(style);

    var root = document.createElement('div');
    root.id = 'ca-root';
    root.innerHTML = [
      '<div id="ca-pill">验证码助手</div>',
      '<div id="ca-body">',
      '  <div id="ca-title"><span>验证码自动识别</span><span class="ca-btn" id="ca-close">收起</span></div>',
      '  <div class="ca-row"><label><input type="checkbox" id="ca-enabled"> 启用</label>',
      '    <label><input type="checkbox" id="ca-autosubmit"> 自动提交</label></div>',
      '  <div class="ca-row"><label><input type="checkbox" id="ca-autochange"> 刷新后识别</label>',
      '    <label><input type="checkbox" id="ca-uppercase"> 转大写</label></div>',
      '  <div class="ca-row"><label>服务地址</label><input type="text" id="ca-endpoint"></div>',
      '  <div class="ca-row"><span>识别一次</span><span class="ca-btn" id="ca-scan">立即识别</span></div>',
      '  <div id="ca-log"></div>',
      '</div>'
    ].join('');
    document.body.appendChild(root);

    ui.root = root;
    ui.pill = root.querySelector('#ca-pill');
    ui.body = root.querySelector('#ca-body');
    ui.log = root.querySelector('#ca-log');

    var $ = function (id) { return root.querySelector('#' + id); };
    $('ca-enabled').checked = cfg.enabled;
    $('ca-autosubmit').checked = cfg.autoSubmit;
    $('ca-autochange').checked = cfg.autoOnChange;
    $('ca-uppercase').checked = cfg.uppercase;
    $('ca-endpoint').value = cfg.endpoint;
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
    $('ca-endpoint').addEventListener('change', function (e) { cfg.endpoint = e.target.value.trim(); saveCfg(); });
    $('ca-scan').addEventListener('click', function () {
      Array.prototype.forEach.call(document.querySelectorAll('*'), function () {}); // no-op
      scan().then(function (n) { if (!n) log('没找到验证码', 'warn'); });
    });
    renderLog();
  }

  // ---------- 启动 ----------

  function boot() {
    if (typeof window.__CAPTCHA_ASSIST_NO_UI__ === 'undefined') buildUI();
    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('立即识别验证码', function () { scan(); });
      GM_registerMenuCommand('启用/停用', function () { cfg.enabled = !cfg.enabled; saveCfg(); if (ui.body) ui.body.classList.toggle('ca-open'); });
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
      toDataUrl: toDataUrl,
      cfg: cfg,
      logs: logs
    };
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', boot);
    } else {
      boot();
    }
    window.addEventListener('load', function () { if (cfg.enabled) scheduleScan(400); });
  }
})();
