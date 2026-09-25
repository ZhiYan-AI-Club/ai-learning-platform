# 演示视频流水线（通用包）

**录 → 转 → 剪 → 验**，一条命令一段，全自动；文案/分镜进 JSON，改文案不重录。
本包是从**两次真实出片**里抽出来的通用件：

| 那次 | 学到的东西 |
|---|---|
| wan-wp-crm 的 AI 助手演示 | 「文案即脚本」（步骤写 JSON）+ 假光标/字幕/标题卡 + 「人机确认」环节的录法 |
| AI 学习平台的两分半成片 | 剪辑 spec 引擎（裁剪/提速/转场/进度条/水印）+ 配乐响度 + 线上验收 + 发布链路 |

**新项目只用做两件事**：写一个适配器（点什么）＋ 写一份 config（录哪儿）。其余全在这个包里。

> 想先看原理：线上有一页可交互的讲解 —— http://43.128.43.12.sslip.io/video-pipeline.html
> （四步各带一个小演示：假光标怎么动、等待段怎么被压掉、裁剪与拼接长什么样），源码 `web/video-pipeline.html`。

## 0. 自检（先确认这套东西在你机器上是好的）

```bash
bash tools/video-pipeline/selftest.sh
```
它不碰任何真实产品、不花 AI 额度：录一个本地静态页 → 转 mp4 → 按 spec 剪一小段 → 验硬指标。
**改完本包的脚本先跑它**，别直接拿去录真项目。

## 1. 五分钟上手

```bash
# ① 把包拷进项目（或直接 git submodule / 复制这个目录）
cp -r tools/video-pipeline <你的项目>/tools/

# ② 写适配器：<项目>/demo.adapter.mjs —— 只管"点什么"
#    可参考本包 adapters/ai-platform.example.mjs（脚本式）或 steps.example.mjs（步骤式）

# ③ 写配置：<项目>/demo.config.mjs
#    { base, name, outDir, viewport, adapter }

# ④ 录
node tools/video-pipeline/record.mjs --config demo.config.mjs
# ⑤ 转（把"等 AI/等加载"那段提速压掉）
bash tools/video-pipeline/to-mp4.sh .runtime/video/demo.webm .runtime/video/demo.mp4
# ⑥ 剪（先写一份 edit-spec.json）
node tools/video-pipeline/edit.mjs .runtime/video/edit-spec.json --stage=a   # 分段
node tools/video-pipeline/edit.mjs .runtime/video/edit-spec.json --stage=b   # 拼接+配乐+水印
# ⑦ 验
node tools/video-pipeline/verify.mjs .runtime/video/成片.mp4
```

**什么时候要重跑哪一步**：改文案/操作 → 重跑①（要花的钱只在这里）；改节奏/裁剪/字幕 → 只重跑⑥；
换配乐 → 只重跑⑥的 stage b；片子改完 → ⑦ + 上台前抽帧看两眼。

## 2. 适配层契约（唯一需要你写的东西）

`record.mjs` 把工具箱 `wf` 交给你的适配器：`export async function run(wf, cfg)`。

| `wf.*` | 作用 |
|---|---|
| `page` / `ctx` / `browser` | 原生 Playwright 对象，随便用 |
| `base` | config 里的应用地址 |
| `cap(text)` / `card(title,sub)` / `cardOff()` | 字幕条 / 标题卡（注入的浮层，会被录进画面） |
| `moveTo(loc)` / `click(loc)` | **假光标缓动 + 点击涟漪**（观感的关键，别用裸 `loc.click()`） |
| `shot(name)` | 静帧，落在 `<outDir>/frames/`（抽帧核对用） |
| `hold(ms)` / `sleep(ms)` / `log(msg)` | 节奏与日志 |
| `mark(name)` | 打时间标记（如 `aiStart`/`aiEnd`）→ 写进 `marks.json` → `to-mp4.sh` 拿它做提速 |
| `cookies()` | 当前 cookie 串（适配器要轮询自家接口时用） |
| `now()` | 录像相对秒数 |

两条纪律：
1. **适配器里不许出现"录"的逻辑**（不许自己截屏、自己画字幕）——那是通用层的事；
2. **等结果必须可超时、可跳过**（`timeout` + 宁可继续也别整条片子废掉）——模型和网络是不确定的。

## 3. 剪辑 spec（把"录"和"剪"解耦）

```jsonc
{
  "sources": [".runtime/video/demo.webm"],   // 素材（多个）
  "out": ".runtime/video/成片.mp4",
  "width": 1600, "height": 1000, "fps": 25,  // 成片规格（默认 1600×1000/25）
  "transition": 0.4,                          // 段间 xfade 时长
  "watermark": "平台名",
  "music": { "src": ".runtime/music/source.mp3", "loudnorm": -18, "fadeIn": 1.2, "fadeOut": 6 },
  "credit": { "text": "配乐：…", "sec": 126 },  // 片尾署名从第几秒起
  "segments": [
    { "src": 0, "from": 205, "to": 206.4,
      "crop": { "w": 1200, "h": 750, "x": 400, "y": 100 },  // 手机上看不清全屏 → 只留关键区
      "speed": 1.0,
      "trans": "fadewhite",
      "callouts": [{ "text": "AI 自己写、自己试、自己改", "at": 0.15, "until": 1.35 }] }
  ]
}
```
字体可用 `DRAW_FONT=/path/to/中文字体.ttc` 覆盖（默认取 macOS 的冬青黑体）。

## 4. 十三个坑（两次出片踩出来的，按阶段排）

**工具链**
1. **Playwright 自带的 ffmpeg 转不了 mp4**：精简构建只 enable 了 VP8/webm，没有 libx264（报 `Unrecognized option 'movflags'`）。
   装完整版：`python3 -m venv /tmp/ffvenv && /tmp/ffvenv/bin/pip install imageio-ffmpeg` → 指到 `~/.local/bin/ffmpeg`。
   转码参数里 **`-pix_fmt yuv420p` 必须加**，否则 QuickTime/微信不认。
2. **Playwright 自带 chromium 常常没下载**（`npx playwright install` 不是人人都会跑）：`record.mjs` 会自己在本机缓存里
   找 `ms-playwright/chromium*/…/headless_shell`，找不到再退回系统 Chrome。
3. **取录像必须在 `ctx.close()` 之后**：顺序反了拿到的是 0 字节空文件。
4. **`new URL(import.meta.url).pathname` 在中文目录下会变成 `%E5%AD%A6…`** → 用 `fileURLToPath()`。

**录**
5. **长耗时步骤要"跟随式字幕"**：等十几秒时把当前状态轮询写进字幕条，别让画面死等。
6. **录制会暴露产品 bug，别当成录制器问题**：踩到过——发送后输入框不清空、探针失败误拦发送、
   组件 `watch` 没 `immediate`。录前录后都值得跑一遍断言。
7. **中文按钮名会被插空格**：`<Button>取消</Button>` 的可访问名是「取 消」，按名字找按钮一律用正则容错 `/取\s*消/`。
8. **叠加层只画在最外层文档**：`if (window.top !== window) return;` —— 应用的 iframe 跨域，画在里面会被裁掉。
9. **凭据/环境先确认**：多套 e2e 凭据、多租户会弹"选择租户"；**只用演示数据，别录真实客户/手机号/密钥**。

**剪**
10. **xfade 的偏移要用"实际时长"算**：每段渲染时长和标称差零点几秒，累加越界后 ffmpeg 会**静默吞掉最后一段**。
11. **往有字幕的素材上叠字（水印/署名），位置先抽帧确认**：烧进画面的字幕条在剪辑时看不见，很容易撞成一团。
12. **配乐响度别凭耳朵猜**：先量 `input_i/lra/tp/thresh`，再喂回 `loudnorm` 加 `linear=true` 常数增益压到目标（无旁白取 −18 LUFS）。

**验**
13. **验"是不是同一条曲子"别用波形相关**：AAC 编解码本身就改相位（同一条 mp3 单独过一遍解码相关也只有 0.1），看包络 + 频谱图。
    同理，**判据要盯真正要判的东西**——判断"link 插没插上"就看 `<link href=…>` 元素，别用也会出现在注释里的字符串。

## 5. 交付前自检

- [ ] `selftest.sh` 全过（包本身没坏）
- [ ] `verify.mjs` 四个硬指标：时长 / 体积 / 编码（h264+yuv420p）/ 整体 LUFS
- [ ] 抽 2~3 帧看一眼：字幕在、标题卡在、目标界面在、没有 DevTools/Vite 遮罩
- [ ] 有写操作的产品：**验数据**（确认的那条存在 / 取消的那条不存在），别只看画面
- [ ] 没有真实客户/手机号/密钥入镜
- [ ] 素材与成片不进 git（`outDir` 加进 `.gitignore`）

## 6. 文件清单

| 文件 | 作用 |
|---|---|
| `record.mjs` | 通用录制器：浏览器 + 录像 + 注入浮层 + 时间标记；**失败也留视频** |
| `overlay.js` | 注入页面的浮层：假光标 / 点击涟漪 / 字幕条 / 标题卡（只在最外层文档画） |
| `to-mp4.sh` | webm → mp4，按 marks 把等待段提速（`SPEED=10`） |
| `edit.mjs` | 两段式剪辑引擎：`--stage=a` 分段、`--stage=b` 拼接调色配乐、`--stage=all` |
| `verify.mjs` | 成片硬指标 + 抽帧自检 |
| `levels.mjs` | 给音轨画"每 5 秒 RMS"图，看响度分布 |
| `adapters/*.example.mjs` | 两种适配器写法（脚本式 / 步骤式） |
| `config.example.mjs` | 配置模板 |
| `selftest.sh` + `selftest/` | 不花钱的自检（本地页录一遍全流程） |

## 7. 两个参考落地

| 项目 | 看什么 |
|---|---|
| **wan-wp-crm** `apps/wp/e2e/record/` | 步骤式剧本（`scenarios/*.json` + `scripted-demo.spec.ts`）、「人机确认」录法（先演取消、再演确认、最后验数据） |
| **AI 学习平台** `e2e/record/` | 脚本式录制（`record.mjs`）、剪辑 spec（`edit.mjs` + `.runtime/video/edit-spec.json`）、配乐（`make-music.mjs`/`levels.mjs`）、线上验收（`verify-demo.mjs`）、发布（`deploy/update-video.sh`） |

两边合起来就是这套流水线的完整样子：**一边赢在"文案即脚本"，一边赢在"剪辑+音频+发布链路"**。
