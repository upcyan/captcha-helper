# 验证码自动识别与补全

> **个人自用项目** · 仅供自己维护的系统和自动化测试使用，不面向公众提供支持。
> 用途边界与其他说明见 [NOTICE.md](NOTICE.md)。

一个油猴脚本，在页面里找到图形验证码、识别、填进输入框。**不依赖任何服务器**——识别在浏览器内完成，模型首次使用时下载并缓存，之后离线可用。

**脚本默认不在任何页面运行**，需要你自己指定启用的站点。

## 两种用法

| | 纯前端（默认） | 自建服务（可选） |
| --- | --- | --- |
| 需要安装 | 只用油猴 | 另起一个 Python 服务 |
| 识别位置 | 浏览器内（onnxruntime-web） | 本机 ddddocr |
| 首次开销 | 下载约 9.4MB 资源 | 装依赖 |
| 适用 | 日常使用 | 需要更高准确率、或想用更大模型 |

默认走纯前端。面板里可随时切到自建服务。

## 一、安装脚本

1. 浏览器装 Tampermonkey / Violentmonkey / **ScriptCat（脚本猫）** 任一。
2. 新建脚本，把 `captcha-helper.user.js` 全文粘进去。
3. **改脚本头部的 `@match`，指定要启用的站点**（见下节）——不改的话脚本不会在任何页面运行。
4. 打开目标页面，右下角出现「验证码助手」即为加载成功。

### 脚本管理器里的「脚本主页」（3.4.1 加）

头部声明了主页类元数据，装好后在管理器的脚本详情里能直接点进仓库：

```
// @homepage     https://github.com/upcyan/captcha-helper
// @homepageURL  https://github.com/upcyan/captcha-helper
// @website      https://github.com/upcyan/captcha-helper
// @source       https://github.com/upcyan/captcha-helper
// @supportURL   https://github.com/upcyan/captcha-helper/issues
```

三个主页键是故意写全的：ScriptCat 的「脚本主页」认 `homepage` / `homepageURL` / `website`
任意一个（见 [ScriptCat 元数据文档](https://docs.scriptcat.org/docs/dev/meta/)），
Tampermonkey 优先 `homepageURL`，Greasemonkey 时代的脚本只认 `website`。
`@supportURL` 是 bug 反馈页，`@source` 是源码页。

`test/scriptcat_meta.mjs` 直接复刻 ScriptCat 的解析器跑这条头部，改动元数据会被它挡住。

### 指定启用站点

脚本头部**不包含任何匹配规则**，所以安装后不会在任何页面运行。两种加法：

**方式一：在脚本管理器的界面里加**（推荐）

ScriptCat / Tampermonkey 的脚本详情页都有「网站匹配」或「设置」区域，点「添加匹配」填你的地址即可，例如：

```
https://example.com/*
http://192.168.1.10/*
```

这样加完，脚本管理器会记住，更新脚本时也不会丢。

**方式二：直接写进脚本头部**

在脚本里手动加一行：

```js
// @match        https://example.com/*
```

> 为什么不预置注释掉的示例：脚本管理器解析头部很宽松，**注释里的 `@match` 字样也会被当成真实规则**。之前版本写了三条示例注释，结果 `*://*/*` 被真的启用，脚本注入到了所有页面。所以现在头部干脆不出现这个词。

### 卡在「下载推理运行时」

状态栏停在 `下载推理运行时（1/4）` 说明当前是 2.0.0 旧版——它的第一个下载源是 GitHub 直连，国内经常 45 秒超时。2.1.1 已把可达的代理排到前面，实测首次下载加识别 8 秒完成。

日志里出现 `推理运行时未挂载到 window` 也说明是旧版，同样是 2.0.0 的问题，已在 2.1.1 修复。

> 3.4.0 起状态行改成 `下载运行时组件（源 1/4）4.2MB/11.3MB`：多了「源」字和已下载字节数。
> 长时间停在 `（1/N）` 且字节数不动，说明那个下载源本身慢——见下文【一直卡在下载】。

### 关于「点击更新没反应」

脚本头部带 `@updateURL`，但指向的是 GitHub 代理地址：

```
https://gh-proxy.com/https://raw.githubusercontent.com/upcyan/captcha-helper/main/captcha-helper.user.js
```

GitHub raw 与 jsdelivr 在国内经常连不上（实测 jsdelivr 全线 000），所以用代理。如果点更新还是没反应，说明代理也不通，直接重新下载脚本覆盖安装即可——**更新只是省事，不是必须**。

用 `./check-update.sh` 可以检查链路是否可用。

### 装不上时用本地安装

代理时通时不通，最稳的办法是从本机装：

```bash
./serve-install.sh          # 起在 127.0.0.1:8777
```

浏览器打开 `http://127.0.0.1:8777/captcha-helper.user.js`，脚本管理器会自动接管安装，完全不走外网。

> 脚本管理器（ScriptCat / Tampermonkey / Violentmonkey）只有在**安装时带来的 `@updateURL`** 存在时才会自动检查更新。你现在装的版本如果早于这次修复，头部没有这个字段，所以点更新不会有反应——重新安装一次即可。

首次识别时脚本会自动下载推理资源（约 9.4MB，gzip 后），进度显示在面板里。下载后缓存在油猴存储中，后续不再联网。

脚本已声明 `@connect` 域名白名单，Tampermonkey 首次跨域请求会弹授权，选「总是允许」。

## 二、怎么用

- 脚本装好后**默认不会自动做任何事**：识别只由面板按钮或油猴菜单触发。想打开页面就自动识别，勾选面板里的「自动识别」。
- 点右下角展开面板：
  - **启用**：总开关。
  - **自动识别**：开启后页面加载完自动开始识别，晚到的验证码图会在约 14 秒内被补扫到（默认关闭）。开启意味着允许脚本在页面打开时静默下载运行时并建会话——受限沙箱里曾实测拖慢页面（见常见问题），所以默认关，只在自己常开的站点上勾。
  - **自动提交**：填完自动提交所在表单。默认关闭，建议先确认识别准确率再开。
  - **转大写**：识别结果统一转大写。ddddocr 输出的字母默认小写，而多数验证码以大写呈现，默认开启。
  - **识别方式**：浏览器内 / 自建服务。
  - **隐藏悬浮条**：把右下角的悬浮按钮收起来，默认关闭。隐藏后识别照常工作，只是不显示按钮。
  - **立即识别**：手动触发。
  - 底部是识别日志，失败原因写在这里。
- 油猴菜单里有三个命令：**显示/隐藏悬浮条**（隐藏后从这里恢复，不用改配置）、**立即识别验证码**、**预下载识别模型**。

## 三、它是怎么找验证码的

不依赖特定站点，靠特征打分：

1. 找出页面所有 `img` / `canvas`，沿祖先链排除隐藏元素，再排除尺寸离谱的。
2. 按属性给分：id / name / class / alt / src 里出现 `captcha`、`verify`、`code`、`yzm`、`验证码` 等关键词加分；宽高比 1.4–9、宽 36–460px、高 14–180px 的加分。
3. 为候选图找输入框：同一 form（或向上 3 层容器）内，按属性关键词、`maxlength` 4–6、可见性、DOM 距离打分，取最高分。
4. 图文总分过线才处理；同一张图（按 src + 尺寸判断）只识别一次，失败最多重试 2 次；每轮最多处理 2 个候选。

取图：canvas 直接导出；同源 img 画到 canvas；跨域污染再退回 `GM_xmlhttpRequest` 下载（带 cookie，能过需要登录态的验证码接口）。

填值时用原生 `value` setter，再派发 `input` / `change` / `keydown` / `keyup` / `blur`，Vue、React 的双向绑定也能被触发。

## 四、浏览器内识别是怎么实现的

模型是 ddddocr 的 int8 分类网络（MIT 许可），用 onnxruntime-web 的 wasm 后端在页面里推理：

1. 图片等比缩放到高 64，转灰度（BT.601 权重），归一化到 [0,1]，形状 `[1,1,64,W]`。
2. 推理输出实测是 `[T,1,C]`（时间维在前，C=8210）。
3. CTC 解码：逐帧取 argmax，合并连续重复，去掉 blank(0)，按字符集映射成文本。

这三步都在本地实现，没有调用 ddddocr 的 Python 代码。预处理用 canvas 的双线性缩放，实测与 Python 的 LANCZOS 在同一批样本上结果一致。

## 五、自建服务（可选）

```bash
python3 -m venv .venv
.venv/bin/pip install -i https://mirrors.aliyun.com/pypi/simple ddddocr
./start-ocr.sh --port 8848
```

> 官方 PyPI 在国内常常只有几十 KB/s；清华源实测没有 ddddocr，阿里云 / 腾讯云 / 华为云 / 中科大都有。

自检 `curl -s http://127.0.0.1:8848/health`，然后在面板里把「识别方式」切到「自建服务」。

参数：`--host`（默认 127.0.0.1，别随便改 0.0.0.0）、`--port`（默认 8848）、`--mode default|det`（det 会先检测文字再逐块分类）、`--scale`（放大倍数，默认 2）。

## 六、验证

```bash
# 真实下载 + 识别全流程（不预置资源，从 GitHub 取）
PLAYWRIGHT_BROWSERS_PATH=./.pw-browsers node test/browser_live.mjs

# 资源与模型一致性（需要先 npm i onnxruntime-web pngjs）
node test/verify_ortweb.mjs        # ORT-Web 推理 == Python 基准
node test/verify_preprocess.mjs    # JS 预处理 == Python LANCZOS
node test/verify_userscript.mjs    # 脚本内 CTC 解码 == 基准

# 真实 Chromium 端到端（需要 npx playwright install chromium）
PLAYWRIGHT_BROWSERS_PATH=./.pw-browsers node test/browser_e2e.mjs
PLAYWRIGHT_BROWSERS_PATH=./.pw-browsers node test/browser_csp.mjs   # 沙箱隔离与 CSP 降级
PLAYWRIGHT_BROWSERS_PATH=./.pw-browsers node test/pill_visibility.mjs  # 悬浮条显隐与 @match 停用
PLAYWRIGHT_BROWSERS_PATH=./.pw-browsers node test/sandbox_e2e.mjs      # 沙箱隔离下完整识别
node test/header_hygiene.mjs                                           # 头部元数据卫生
node test/scriptcat_meta.mjs                                           # ScriptCat 能解析出「脚本主页」
PLAYWRIGHT_BROWSERS_PATH=./.pw-browsers node test/input_target.mjs      # 只填验证码框，不碰用户名/密码
PLAYWRIGHT_BROWSERS_PATH=./.pw-browsers node test/pair_ranking.mjs      # 候选框排行写进日志/诊断
PLAYWRIGHT_BROWSERS_PATH=./.pw-browsers node test/diagnostics.mjs       # 自检输出
PLAYWRIGHT_BROWSERS_PATH=./.pw-browsers node test/asset_cache.mjs      # 资源缓存：二次打开不再重下 11MB
PLAYWRIGHT_BROWSERS_PATH=./.pw-browsers node test/scan_concurrency.mjs # 并发扫描不误报「没找到验证码」
PLAYWRIGHT_BROWSERS_PATH=./.pw-browsers node test/panel_flow.mjs       # 面板端到端：点立即识别 → 填入

# 更新链路自检
./check-update.sh

# 识别准确率自测
.venv/bin/python test/accuracy.py http://127.0.0.1:8848/ocr 20
```

实测结果：

- 真实 Chromium 6/6 通过：自动定位、隐藏元素排除、浏览器内推理、结果填入、会话复用、canvas 识别。
- 悬浮条显隐 8/8 通过：默认显示、隐藏后 DOM 保留可恢复、隐藏不影响识别。
- 首次识别：资源已在本地缓存时约 2.5 秒（含模型加载）；需要从网络下载资源时实测 32 秒。之后每次约 0.34 秒。
- 填写目标 15/15 通过：验证码只进验证码框，用户名/密码/两步验证框不被写脏，多轮扫描配对稳定。
- 候选框排行 16/16 通过：排行结构、不可填原因、打分理由、模糊告警、诊断输出。
- ScriptCat 元数据 10/10 通过：复刻 ScriptCat 的解析器能从头部取出脚本主页。
- 资源缓存 10/10 通过：首次下载后落盘，第二、三次重新打开页面零资源下载。
- 并发扫描 3/3 通过：并发调用 `scan()` 都返回真实结果，不再把「正在识别」误报成「没找到验证码」。
- 面板端到端 4/4 通过：勾「自动识别」后点「立即识别」能填入，状态行不停在下载进度上。
- 识别准确率在自带的「4 位字母数字 + 旋转 + 干扰线」样本上 95%–100% 浮动。

准确率这组数字只说明模型在这类画风上够用，不代表所有站点——真实站点的字体、扭曲、粘连差别很大。

## 七、资源包

推理资源放在 [Release v1.0.0](https://github.com/upcyan/captcha-helper/releases/tag/v1.0.0)，不进仓库历史。清单与校验和见 `assets/manifest.json`。

脚本按以下顺序尝试下载源，全部失败才报错，每个文件都用 SHA-256 校验：

1. gh.ddlc.top 代理
2. ghproxy.net 代理
3. gh-proxy.com 代理
4. GitHub 直连

实测：直连在国内经常 45 秒超时；三个代理的**同一时刻速度差别很大**——按 11MB 的
wasm 算，gh.ddlc.top 约 220 KB/s（50 秒）、ghproxy.net 约 90 KB/s（2 分钟）、
gh-proxy.com 只有 15–60 KB/s 且常中途卡住（要 12 分钟，必然撞 180 秒超时）。
所以按实测吞吐排序，而不是按「代理都差不多」来排。

3.4.0 之前 gh-proxy.com 排第一，11MB 的 wasm 每次都撞超时——这就是面板一直停在
`下载运行时组件（1/3）` 的直接原因。

### 资源缓存

五个资源（wasm / 胶水 / ORT 入口 / 模型 / 字符集）首次下载后都会写进 GM 存储，
取用前重新校验 SHA-256（缓存被截断或写坏会被发现并重下）。之前只缓存了模型和字符集，
运行时三件套（合计约 11.3MB）每次打开页面都要重下。

缓存写不进去时（配额满、隐私模式）面板会打出「缓存写入失败」，而不是静默地反复重下。

## 八、局限与注意

- **准确率取决于验证码类型。** 对数字字母混合、轻微干扰的图准确率高；点选、滑块、极验、行为验证做不了，脚本也不会假装能做。
- **不要用于绕过他人系统的访问控制。** 给自己维护的系统、内网工具、自动化测试填验证码是正当用法；对第三方站点批量登录、撞库、抢购属于违规甚至违法。
- 自建服务默认只绑 127.0.0.1。
- 脚本不持久化识别出的文本，日志只在内存里留最近 40 条。

## 九、常见问题

**打开页面就卡死（v2.7.x）**：2.7.x 启用后会自动扫描验证码并加载模型，在受限沙箱里把页面拖到无响应。2.8.0 起默认**完全没有自动执行**：识别只在点「立即识别」或油猴菜单时发生。3.3.0 加回「自动识别」勾选项，但**默认关闭**、由面板显式开启才生效——默认配置下依旧零自动执行，`test/no_autoheavy.mjs` 验收专门守护这条。

**面板报 `Cannot read properties of null (reading 'priority')` 或卡在下载**：2.3.0 起不再只有一条加载路径。脚本会依次尝试 blob / wasmBinary / data-URL / 镜像直连四种方式，哪种能跑就用哪种，失败的方式会记进面板日志。

如果仍然失败，点面板里的 **「运行诊断」**，它会把浏览器环境、运行时版本、每种加载方式的真实错误全打出来。把那段日志发出去就能定位，不用自己开控制台找堆栈。

2.6.0 修掉了一个更隐蔽的坑：某些油猴沙箱会代理全局对象，把 `Map.prototype.get` 在「找不到键」时返回 `null` 而不是 `undefined`。onnxruntime 用 `backends.get(name) === void 0` 判断未注册，`null` 会让它误判，接着读 `null.priority` 直接崩在模块求值阶段——这种情况下改多少种加载方式都没用。

脚本现在求值前先探测 `Map` 是否守规矩，不守就注入一个按规范实现的替代品。

2.7.0 又补了同类问题：沙箱遮蔽 `BigInt` 时 onnxruntime 报 `Cannot convert undefined to a BigInt`。但它的胶水模块经 blob URL 动态 import 运行在页面全局——**往 window 写引用的补丁在可写被拦截的代理下完全失效**（实测：set 假成功、读回仍是 undefined）。

3.0.0 的最终方案：同源 iframe 就是一个沙箱碰不到的干净 realm。所有策略失败时，ORT 的求值、wasm 加载、会话创建、推理**全部迁入 iframe**，主页面只传像素数组、收回文本。识别路径变成三级：new Function → script 标签 → iframe 干净环境。

3.1.0 修的是一个更像"正常页面"的坑：**安全软件会把 `BigInt` 换成 polyfill**（实测卡巴斯基网页防护注入 `me.kis.v2.scr.kaspersky-labs.com/main.js`）。这种实现 `typeof BigInt === 'function'`，但 `BigInt(1)` 返回的不是 `bigint` 原始值，ORT 做 int64 转换时报 `Cannot convert undefined to a BigInt`——原来的检测只看 `typeof`，完全发现不了。现在按**语义**校验（`typeof BigInt(1) === 'bigint'`），不合格就临时换成同源 iframe 里的原生实现，识别结束立刻还原页面自己的。实测安庆市统一身份认证中心 `http://59.203.212.242:8001/authenticate/login` 从"识别失败"变成 2.1 秒填对。

3.2.0 把"干净环境"做到了 Worker 级：iframe 的全局仍可能被安全软件的页面注入脚本污染（实测：注入脚本会跟着进 about:blank 子框架），Worker 没有 DOM，内容脚本注入不进来。现在的识别路径是四段：页面内 new Function → script 标签 → **Worker 干净环境** → iframe 干净环境，前一段失败自动换下一段，每段的失败原因都写进面板日志。

2.7.0 又补了同类问题：有些沙箱还会遮蔽 `BigInt` 等全局构造器，onnxruntime 用它做 int64 转换，缺失时报 `Cannot convert undefined to a BigInt`。现在会把探测到的全局构造器按形参注入求值过程，缺哪个补哪个。自检日志里会写 `全局构造器：齐全/缺失 xxx`。

**报「无法校验下载内容（crypto.subtle 不可用）」**：HTTP 页面下浏览器不提供 WebCrypto。2.9.0 内置了纯 JS SHA-256，校验不再依赖 crypto.subtle，非安全上下文也能完成识别（校验语义不变：哈希不匹配照样拒绝）。若升级后仍报此错，说明装的还是旧版。

**点击更新没反应**：当前安装的版本头部没有 `@updateURL`（这次才加上），重新下载覆盖安装一次，之后才能自动更新。

> 更新源只指向 GitHub 直连。之前曾用第三方代理做自动更新源——自动更新的代码会被管理器无条件执行，经代理分发等于信任一个可篡改内容的中间方，2.8.0 起移除。

**面板不出现**：最常见的原因是没改 `@match`——脚本默认不在任何页面运行。其次检查油猴里脚本是否启用、页面是否被浏览器限制注入（扩展商店页、about: 页面）、以及是否误勾了「隐藏悬浮条」（从油猴菜单恢复）。

**一直卡在下载 / 面板一直显示「下载运行时组件（1/3）」**：3.4.0 已修。两个原因叠加：

- 运行时三件套（wasm 11MB + 胶水 + ORT 入口）从来没被缓存，每打开一次页面就重下一次；
- 第一个下载源 gh-proxy.com 实测只有 15–60 KB/s，11MB 要十几分钟，必然撞上 180 秒超时。

升级后资源首次下载即落盘、之后离线可用，下载源按实测吞吐排序，下载中显示已下载字节数。

如果升级后仍然每次都下载，看面板「运行诊断」里的 `已缓存资源` 是不是 ✗——那是
GM 存储写不进去（配额满 / 隐私模式），面板会同时打出「缓存写入失败」。这种情况下的
保底办法仍是手动下载 `assets/manifest.json` 列出的文件，或改用自建服务模式。

**用户名 / 密码 / 两步验证 被填成了验证码**（3.4.2 / 3.4.3 修）：3.4.1 ~ 3.4.2 确实有这个问题，已复现并改掉。

同一个病灶（配对挑错框）在两个站点上以两种形式出现，所以分两次修：

| 版本 | 症状 | 根因 |
| --- | --- | --- |
| 3.4.2 | 用户名、密码都被写成验证码 | 配对分数随“是否已填”变化，多次扫描之间漂移 |
| 3.4.3 | 两步验证框被写成验证码，真验证码框空着 | 两步验证框有 `maxlength=6`，属性分压过真验证码框 |

3.4.3 那次的具体数字：`two_step_code`（`maxlength=6`，+2 分，距离 5 → +1）共 3 分，
真正的 `name="code"`（无关键词、无 maxlength，距离 5 → +1）只有 1 分——**两步验证框就这么赢了**。
只按属性和距离打分，迟早会被这种巧合同名坑到，所以 3.4.3 改用**表格行标签**裁决：
表格登录页把「验证码:」写在输入框左边，而「两步验证」行往往紧挨在验证图片上方，
距离打平时只有标签能分清谁是谁。

3.4.2 那次的细节：

根因是**配对不稳定**。验证码输入框如果叫 `name="code"`（`code` 不在关键词表里，只有
`checkcode`/`check_code` 这类才算），它的配对分数很低，和用户名、密码这种 0 分框分不出高下。
而 `inputScore` 里有一句 `if (input.value) score -= 1`——被填过的框掉一分，于是
**下一轮扫描会改挑另一个框**：第一轮写进用户名，第二轮写进密码，真正的验证码框一直是空的。
自动识别每 1.2s 扫一轮，几秒内就能把这个页面上的两个框都写坏，正好一次耗掉两次登录机会。

改法三条：
- 用户名 / 密码 / 邮箱 / 搜索这类字段**直接排除**，不许作为验证码的填写目标（密码框按 `type` 直接排除）；
- 去掉「已有值就减分」那条惩罚——去重靠 `lastText` 比对，不靠评分；
- 同一张验证码图**钉住第一次配到的输入框**，之后不再重新配对（页面重渲染导致框被移除时才重配）。

3.4.3 加的第四条改动：

- **按表格行标签打分**：行标签含「验证码」+6；含「两步验证 / 二次验证 / 动态码 / OTP / 2FA / 验证器」−8；
  含「用户名 / 密码 / 邮箱 / 手机 / 账号」−6。行文本超过 24 字（这一行塞了多个标签）时不作判据，退回属性打分；
  非表格布局完全不受影响。
- 凭证名单同时补上 `two_step_code` / `totp` / `2fa` / `authenticator` / `dynamic_code` 这类名字。

`test/input_target.mjs` 守护这两种病灶：`name="code"`、`name="captcha"`、
**「两步验证」表格行** 三种布局各扫三轮（6 个断言组，15/15 通过），
断言用户名 / 密码 / 两步验证框始终为空、验证码框填对、配对全程稳定。

**怎么知道脚本为什么把这个验证码填进了那个框**（3.4.4 加）：

以前只能靠猜。3.4.4 起脚本自己把**候选框排行**交出来：

- 点「运行诊断」，会输出页面上每张验证码图对应的候选排行，例如

  ```
  验证码图 #1：img#cimg 总分 14
    候选框排行：input#code[name=code] 6分（行标签「验证码:」+6） ｜ input#username -6分[不可填：用户名/密码/两步验证类字段]（行标签「用户名:」-6） ｜ input#two_step_code -6分[不可填：…]（行标签「两步验证」-8）
  ```

  每一格是 `字段 分数（加分/减分的逐条原因）`，「不可填」后面跟的是被排除的理由。
- 只有**拿不准**的时候才在日志里写一条 `配对不明确（…），候选：…`：可填候选并列（分差 ≤1）或最高分本身就低（<2）。正常页面不会刷屏。
- 「已填入」日志改成了 `已填入 input#code[name=code]：A7K2`，直接写明写进了哪个框。
- 配对过的框如果被页面重渲染移除，会写一条 `上次配对的输入框已从页面移除，重新配对`。

排行的打分口径（`explainInputScore`）：属性含关键词 +4；`maxlength` 4–6 +2 / 3–8 +1；隐藏 −6；
距离 ≤2 +2 / ≤5 +1 / >12 −2；**行标签**含「验证码」+6、含「两步验证」这类 −8、含「用户名/密码」这类 −6。

`test/pair_ranking.mjs` 守护这条：断言排行结构、不可填原因、理由文本、模糊布局会告警、清晰布局不告警、诊断会输出排行。

**每次都识别错**：切到自建服务并加 `--mode det` 试；仍是错的说明这类验证码超出模型能力。

**识别结果为空**：图片可能还没加载完，脚本会在下一轮 DOM 变化时重试；也可能是图片接口需要 referer。

## 许可

脚本与文档为个人自用项目。推理模型来自 [ddddocr](https://github.com/sml2h3/ddddocr)（MIT），运行时为 [onnxruntime-web](https://github.com/microsoft/onnxruntime)（MIT）。