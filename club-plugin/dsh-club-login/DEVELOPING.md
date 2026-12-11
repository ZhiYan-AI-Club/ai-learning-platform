# dsh-club-login · 开发说明

> 给同学看的使用教程是 [README.md](./README.md)。这份是给维护者看的：怎么工作、验到哪、还有什么没做。

社团公用电脑：**用平台账号登录一次，dsh 里立刻多出「平台」这一组模型**（不用重启）；退出登录就把服务器上那把钥匙一起作废。

## 包是怎么组织的

| 文件 | 作用 |
|---|---|
| `index.js` | 宿主入口：注册模型通道、发登录页、挂 MCP 工具；接口见下面「宿主接口」 |
| `src/adapter.js` | 模型通道：把 dsh 的请求转成 OpenAI 格式打到平台 `/v1/chat/completions` |
| `src/platform.js` | 登录 → 设备 token → 退出时撤销 |
| `src/mcp.js` | 把平台 `/mcp` 上的工具注册进 dsh |
| `src/page.js` | 兜底的独立登录页（`/club-login`） |
| `client.js` | 浏览器半：设置页 `settings.section`（id `club-login`）+ 左栏图标 `settings.section.icon` |
| `dist/index.js` | **打包产物**（`node build.mjs` 生成，单文件零 import），patch 指的就是它 |

### 宿主接口（都在同源下）

| 接口 | 干什么 |
|---|---|
| `GET /club-login/api/status` | 登录态、账号、平台地址、模型清单、工具数、闲置倒计时 |
| `POST /club-login/api/login` · `logout` | 登录 / 退出（退出会顺手让服务器撤销） |
| `GET /club-login/api/tools` · `POST …/remount` | 工具清单 / 重新挂载（不动登录态） |
| `GET /club-login/api/probe` | 连接自检：平台可达 → 登录态 → 工具 → 模型通道，每项带毫秒和原文 |
| `GET /club-login/api/quota` | 今日额度，走平台 MCP 的 `quota` 工具（**不落 cookie**） |

⚠️ 宿主代码改完**必须重启 dsh** 才生效（客户端那半会热换，宿主不会）。前端对老宿主有降级：
三条新接口 404 时页面显示「宿主版本较旧，重启 dsh 后再看」，不会白屏。

⚠️ `cordis.patch.yml` 的 `name` 必须指 `dist/index.js`。
2026-10-30 实测：指 `index.js`（里面 `import ./src/*.js`）会报 `import failed`，装不上。

⚠️ `package.json` 的 `exports` 必须列出 `./dist/index.js`。少了这条，Node 直接
`ERR_PACKAGE_PATH_NOT_EXPORTED` —— 2026-11-01 打包时踩到，补上后 `dsh plugin add` 才真的能装。

## 安装是 link，不是复制

`dsh plugin add <目录>` 实际是 `pnpm add link:<目录>`，profile 里记的是软链。
所以**装完那个目录不能删、不能挪**。`dsh plugin add` 会把包名写进 profile 的
`dsh.profile.bundles`，包的 `cordis.patch.yml` 作为一层 bundle patch 生效（不写进 profile 的 patch 文件）。

## 它怎么工作

```
浏览器 → POST /club-login/api/login
      → 宿主拿账号密码去 POST /api/login（拿一次性登录态）
      → 设备码三连 → mcp_… 设备 token
      → ctx.llm.registerAdapter(['platform'], …)   ← 当场生效，不用重启
      → 之后每个模型请求：/v1/chat/completions，Authorization: Bearer mcp_…
退出   → POST /api/mcp/device/revoke-self（服务器作废）→ 内存里丢掉

额度   → GET /club-login/api/quota
      → 宿主用同一把设备 token 调 MCP 的 quota 工具（平台侧 server/mcp-remote.mjs）
      → 为什么不读 /api/quota：那个接口只认浏览器 cookie（app.mjs 的 currentUser），
        设备 token 只在模型网关被接受。为一行数字在内存里留一张完整会话不划算。
闲置   → 每 30 秒看一次"最后一次调模型"的时间，到点自动退出（config.idleMinutes，0=关）
```

## 三个刻意的决定

1. **token 只在内存里。** 不写 `settings.yaml`、不写凭据文件。dsh 一退出就没了 —— 公用电脑上这才是"用完即走"。
2. **登录请求由宿主发。** 浏览器直接打平台接口会撞 CORS，而且密码不该经过页面。
3. **界面只用插槽挂，不碰 dsh 的 DOM。** 登录页挂在 `settings.section`（id `club-login`），
   图标挂 `settings.section.icon`（id 必须与 section 相同），全部走 `ctx.slots`。
   2026-11-07 之前是挂在 `conversation.input.dock` 的一张卡，撤掉的原因：卡片和设置页
   各存一份登录态，谁都不知道对方刚登录/退出。现在只有设置页一个常驻入口。

## 依赖平台侧

平台仓库要带上这三处改动（见本仓 `server/`）：

| 文件 | 改了什么 |
|---|---|
| `server/mcp-remote.mjs` | 设备 token 的 scope 加 `model:chat` |
| `server/app.mjs` | 模型网关接受 `mcp_` 设备 token（按 scope 判） |
| `server/mcp-remote.mjs` | 新增 `/api/mcp/device/revoke-self` |
| `server/llm-gateway.mjs` | 新增 `GET /v1/models`（按账号过滤的模型清单）。服务器还没有这个接口时，插件自动退回 `/v1/pool` 的 `routes` + `namedChannels` |

## 验证到了哪一步

**已验（本机真跑）**：`src/platform.js` 的登录 → 拿 token → 调模型拿到回复 → 调 MCP 拿到工具列表 → 退出后 401。用的是平台真实接口。

**已验（打包安装链，2026-11-01）**：解压 zip → `dsh plugin add <解压目录>` → `--dump-config` 里能看到
`dsh-club-login/dist/index.js` + `config.url` → 该入口能被 node import 出 `apply/inject/name`。

**已验（2026-11-07，无浏览器）**：

- `test/host-routes.test.mjs`：假 ctx + 假 fetch 跑通 登录 → 状态 → 工具清单 → 重挂 → 自检 → 额度 → 闲置退出（并断言退出时真的发了 revoke）。
- `test/settings-page.test.mjs`：最小 React 桩渲染设置页，覆盖未登录/登录/退出/失败/额度缺失，外加"退出时在途 /status 不能把状态盖回去"（真出过一次）。
- 平台侧 `quota` 工具：`.runtime/_club-quota-tool.mjs` 用真模块 + 假请求跑通（工具在列表里、只回自己的数、别的 token 不串号、无 token 401）。

**没验（必须真机跑一次）**：

- **设置页在真浏览器里的样子**（本机 GUI 带鉴权，自动化进不去）—— 重启 dsh 后打开设置看一眼。
- **平台还没部署**：`quota` 工具在 `server/mcp-remote.mjs` 里，线上服务器要发版才有；
  没发之前设置页会显示「还读不到：没有这个工具：quota」，其余功能不受影响。
- `src/adapter.js` 的分片形状。它是照 `@deepseek-ai/dsh-llm` 的约定和 `our-free-model` 的参考实现写的。
  2026-11-01 真机上第一次带工具历史跑才发现：工具结果被转成 `role:"tool"` 却丢了 `tool_call_id`，上游 400。
  已修（`test/adapter.test.mjs` 钉住），但**修完还没在真 dsh 里复跑过** —— 装上后务必：① 发一句话看有没有回复；② 让它调一个工具（比如"看看工作区里有什么"），确认工具调用能正常往返。
- `index.js` 的插件加载（`ctx.llm.registerAdapter` / `ctx.webServer.register` 的实际行为）。

## 还没做的

- **平台部署**：`quota` 工具要发到线上（`server/mcp-remote.mjs`），否则额度那块只显示"还读不到"。
- token 有效期（现在平台侧设备 token 不过期，靠退出时撤销）
- HTTPS：平台现在只有 `http://43.128.43.12.sslip.io`，**登录密码是明文过公网**
- 发版：`package.json` 还是 0.2.1，学生下载的 zip 里没有设置页。要发就把版本号 +1，
  用 `tools/pack-club-plugin.mjs` 重新打包（README 里的下载链接跟着改）
