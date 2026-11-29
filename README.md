# 验证码自动识别与补全

> **个人自用项目** · 仅供自己维护的系统和自动化测试使用，不面向公众提供支持。
> 用途边界与其他说明见 [NOTICE.md](NOTICE.md)。

一套「油猴脚本 + 本地识别服务」的组合：脚本在页面里找到验证码图片、调本地服务 OCR、把结果填进输入框。
图片只发到 127.0.0.1，不经过任何第三方。

## 组成

| 文件 | 作用 |
| --- | --- |
| `captcha-helper.user.js` | 油猴脚本。发现验证码、取图、请求识别、填入输入框、可选自动提交。 |
| `ocr_server.py` | 本地识别服务（ddddocr + ONNX Runtime），HTTP 监听 127.0.0.1:8848。 |
| `start-ocr.sh` | 启动服务的薄封装，参数原样透传给 `ocr_server.py`。 |
| `demo.html` | 演示页，内含一个 canvas 验证码，用来验证整条链路。 |
| `test/` | 回归测试与准确率自测。 |

## 一、启动识别服务

首次安装依赖（本机已装好 .venv 就跳过）：

```bash
cd /vol1/1000/deepseek_harness/CAPTCHA_recognition
python3 -m venv .venv
.venv/bin/pip install -i https://mirrors.aliyun.com/pypi/simple ddddocr
```

> 官方 PyPI 在国内常常只有几十 KB/s 甚至中途断开；清华源实测没有 ddddocr。阿里云 / 腾讯云 / 华为云 / 中科大都有，几 MB/s 装完。

启动：

```bash
./start-ocr.sh --port 8848
```

看到 `captcha-ocr listening on http://127.0.0.1:8848` 即为就绪。自检：

```bash
curl -s http://127.0.0.1:8848/health
# {"ok": true, "engine": "default"}
```

常用参数：

- `--host`：默认 127.0.0.1。改成 0.0.0.0 会暴露到局域网，别随便开。
- `--port`：默认 8848，脚本里的服务地址要跟着改。
- `--mode default|det`：`default` 整图直接分类，适合 4-6 位、干扰少的验证码；`det` 先做文字检测再逐块分类，适合字符分散、长度不定或干扰线较重的图。
- `--scale`：识别前放大倍数，默认 2。小图（高 20px 以下）放大后更准。

要长期跑：

```bash
nohup ./start-ocr.sh > ocr.log 2>&1 &
```

## 二、安装油猴脚本

1. 浏览器装 Tampermonkey（或 Violentmonkey）。
2. 新建脚本，把 `captcha-helper.user.js` 全文粘进去，保存。
3. 打开任意页面，右下角出现「验证码助手」悬浮按钮即为加载成功。

脚本已声明 `@connect 127.0.0.1 / localhost`，Tampermonkey 首次跨域请求会弹一次授权，选「总是允许」。

## 三、怎么用

- 默认自动工作：页面加载后约 0.8 秒扫描一次，之后监听 DOM 变化（图片换图、节点新增）自动重识别。
- 点右下角按钮展开面板：
  - **启用**：总开关。
  - **自动提交**：填完自动提交所在表单。默认关闭，建议先手动确认识别准确率再开。
  - **刷新后识别**：验证码换图后自动重新识别，默认开启。
  - **转大写**：识别结果统一转大写。ddddocr 对字母默认输出小写，而多数验证码以大写呈现，默认开启；目标站点用纯小写就关掉。
  - **服务地址**：识别服务地址，默认 `http://127.0.0.1:8848/ocr`。
  - **立即识别**：手动触发一次。
  - 面板底部是识别日志，失败原因会写在这里。

面板设置存在 `GM_getValue`（无此 API 时退回 localStorage），按浏览器全局共享。

## 四、它是怎么找验证码的

不依赖特定站点，靠特征打分：

1. 找出页面所有 `img` / `canvas`，沿祖先链排除隐藏元素，再排除尺寸离谱的。
2. 按属性给分：id / name / class / alt / src 里出现 `captcha`、`verify`、`code`、`yzm`、`验证码` 等关键词加分；宽高比 1.4–9、宽 36–460px、高 14–180px 的加分。
3. 为候选图找输入框：同一 form（或向上 3 层容器）内，按属性关键词、`maxlength` 4–6、可见性、DOM 距离打分，取最高分。
4. 图文总分过线才处理；同一张图（按 src + 尺寸判断）只识别一次，失败最多重试 2 次；单页每轮最多处理 2 个候选，避免误判时刷屏。

取图顺序：`canvas.toDataURL` → 同源 img 画到 canvas 导出 → `GM_xmlhttpRequest` 下载转 base64（带 cookie，能过需要登录态的验证码接口）。跨域污染 canvas 的情况自动走最后一条。

填值时用原生 `value` setter，再派发 `input` / `change` / `keydown` / `keyup` / `blur`，Vue、React 这类框架的双向绑定也能被触发。

## 五、验证

```bash
# 1. 起服务（另开终端）
./start-ocr.sh &

# 2. 浏览器体验：起静态服务后打开 http://127.0.0.1:8000/demo.html
python3 -m http.server 8000

# 3. 脚本逻辑回归（需要服务在跑）
npm i jsdom --registry=https://registry.npmmirror.com --cache ./.npm-cache
node test/e2e.mjs

# 4. 识别准确率自测：生成已知答案的验证码批量送检
.venv/bin/python test/accuracy.py http://127.0.0.1:8848/ocr 20
```

实测结果：`test/e2e.mjs` 9/9 通过；`test/accuracy.py` 在自带的「4 位字母数字 + 旋转 + 干扰线」样本上 20/20 全对。这只说明默认引擎在这类画风上够用，不代表所有站点——真实站点的字体、扭曲、粘连差别很大。

`test/e2e.mjs` 覆盖：图文配对、低关键词场景不误判 logo、真实 PNG 走完整识别链路、隐藏元素剔除、`cleanText` 清洗。素材由 `test/make_fixture.py` 生成，答案固化在 `test/fixtures/fixtures.json`。

## 六、局限与注意

- **准确率取决于验证码类型。** ddddocr 对数字字母混合、轻微干扰的图准确率高；点选、滑块、极验、旋转、行为验证它做不了，脚本也不会假装能做。
- **不要用于绕过他人系统的访问控制。** 给自己维护的系统、内网工具、自动化测试填验证码是正当用法；对第三方站点批量登录、撞库、抢购属于违规甚至违法，本工具不支持也不建议。
- 服务默认只绑 127.0.0.1，不要图省事开成 0.0.0.0 又不加认证。
- 脚本不持久化任何识别出的文本，日志只在内存里留最近 40 条。

## 七、常见问题

**面板不出现**：检查油猴脚本是否启用、页面是否被浏览器限制注入（如扩展商店页、about: 页面）。

**日志提示「连不上识别服务」**：服务没起，或改了 `--port` 但面板里的服务地址没跟着改。

**每次都识别错**：换 `--mode det` 试；仍是错的说明这类验证码超出 ddddocr 能力，需要换专用模型或人工。

**识别结果为空**：图片可能还没加载完（`img.complete` 为 false），脚本会在下一轮 DOM 变化时重试；也可能是图片接口需要 referer，此时尽量让页面自身加载图片而不是手动下载。