// 实例管理器：为每个账号启动 / 停止一台**平台自己的** dsh 工作台。
//
// 与之前那版的区别（之前理解偏了）：
//   之前 = iframe 指向用户手动启的 3080（那是"你自己的 dsh"）
//   现在 = 平台按账号现场启动一台（端口 / DSH_HOME / 工作区 全部由平台分配）
//
// 每台实例 = 一个独立目录：
//   data/instances/<账号>/
//     dsh-home/     该实例的配置与会话（DSH_HOME）
//     workspace/    该实例的"硬盘"（学生做的东西都在这）
import { spawn, execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 仓库根目录 */
const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
/**
 * 所有实例的根目录（每个账号在下面一个子目录：dsh-home/ + workspace/）。
 *
 * **为什么做成可配置**：现在指向本机的 data/instances；等平台部署到学校服务器，
 * 存储会很大（可能单独购置硬盘/挂载盘），那时只要换这一个环境变量：
 *   AI_PLATFORM_INSTANCES_DIR=/mnt/data/ai-platform  → 重启平台即可，代码不用动。
 */
export const INSTANCES_ROOT = process.env.AI_PLATFORM_INSTANCES_DIR
  ? path.resolve(process.env.AI_PLATFORM_INSTANCES_DIR)
  : path.join(REPO, "data", "instances");

/**
 * 给实例生成一份 --patch 覆盖：挂载"平台皮肤"插件。
 * 皮肤只往 index 里注入一段 CSS（覆盖 dsh 的 --dsw-alias-* 语义 token），
 * 不动 dsh 源码 —— 见 packages/platform-skin/。
 */
/**
 * 实例凭据白名单（**唯一一处**）：只有这里列的 ref 会被拷进学生实例。
 * 导出是为了让起台时的"兜底清理"和"拷贝"用同一份名单 —— 各写一份就会不一致，
 * 而这类不一致的表现是"线上某个老实例还躺着一把平台 key"，很难发现（2026-10-02 踩过）。
 */
export const REF_WHITELIST = ["PLATFORM_POOL_KEY"];

/**
 * 平台人设：中文思维链 + 输出精简 + 面向初学者，每次请求都拼进系统提示。
 *
 * 为什么由 platform-persona 插件注册成 section，而不是写 dsh 的 system-prompt 行：
 *   0.2.x 的 standard preset 自带 @deepseek-ai/dsh-persona，会**遮蔽**部署级 persona；
 *   继续用 system-prompt 写，升级后这段会静默失效（2026-11-01 查到的）。
 *   systemPrompt.section 是普通段落，preset 遮蔽不到，两个版本都生效。
 * ⚠️ 文本里不能出现 {{...}}：未注册的变量会让提示词组装直接失败。
 * ⚠️ 这段每次请求都要读，别往里加"用到才需要"的细节（那些放 AGENTS.md / 平台文档）。
 */
const PERSONA = "默认用简体中文回答和解释。**思考过程也必须用中文**（推理、计划、判断、自言自语都要中文），只有代码、命令、文件名、路径、报错原文保留英文。用户明确要求用别的语言时，按用户说的来。**输出要精简**：先说结果/结论，再补一两句必要理由；不要复述你刚写进文件的代码或文字（只说改了哪个文件、怎么验证）；不要写流水账（\"首先…然后…接着…\"）和客套话（\"希望有帮助\"）；一次回复默认几行就够。他是初学者：**该解释的必须讲清楚、不许甩没解释的术语**，但同一个意思只说一遍；只有他明确问原理时才展开。写进文件的代码和内容照常写齐全，不要为了短而省略。关于联网搜索（实测它有固定弱项，按这几条用）：① 查论文/学术资料时查询词带上 site:arxiv.org（或具体会议站），并尽量加 after:<年份>；② 优先采信官方文档、官方公告、论文原文和权威媒体，转发站、聚合站、别人博客的转述只能当线索；③ 搜索里出现\"已发布\"\"曝光\"之类的说法但没有官方来源时，**直接说\"没找到官方说法\"**，不要当成事实转述；④ 精确事实（时间、价格、地址、版本号）以打开原文核对为准，摘要不够就去抓原网页。";

export function writeSkinPatch(dir, opts = {}) {
  const patchFile = path.join(dir, "skin.patch.yml");
  const skin = "file://" + encodeURI(path.join(REPO, "packages", "platform-skin", "plugins", "skin.mjs"));
  const lines = [
    "- insert:",
    "    - id: platform-skin",
    "      name: '" + skin + "'",
  ];
  // ② 平台 UI 插件（浏览器半）：往 dsh 的插槽里加东西，不改它的源码。
  //    宿主半是个空 apply，只为给 Loader 一个行；file:// 指到它的 index.js，
  //    宿主会向上找到同目录的 package.json（dsh.client）并把 ./client 供成 bundle。
  const uiEntry = path.join(REPO, "packages", "platform-ui", "lib", "index.js");
  if (fs.existsSync(uiEntry)) {
    lines.push("    - id: platform-ui");
    lines.push("      name: 'file://" + encodeURI(uiEntry) + "'");
  }
  // ③ 平台人设（中文思维链 / 输出精简 / 面向初学者）—— 一个独立小插件，注册成普通系统提示 section。
  //    为什么不用 dsh 的 system-prompt 行：0.2.x 的 standard preset 自带 persona，会把它盖掉（见 PERSONA）。
  //    文本通过 config.text 传进去，保证文案只有 PERSONA 一处来源。
  const personaEntry = path.join(REPO, "packages", "platform-skin", "plugins", "persona.mjs");
  if (fs.existsSync(personaEntry)) {
    lines.push("    - id: platform-persona");
    lines.push("      name: 'file://" + encodeURI(personaEntry) + "'");
    lines.push("      config:");
    lines.push("        text: '" + PERSONA.replace(/'/g, "''") + "'");
  }
  // ② 浏览器工具（MCP）：服务器上装一份 Chromium，这里以 MCP 形式挂进工作台，
  //    AI 就多出 mcp__browser__* 这组原生工具（开网页/点击/抓内容/截图），
  //    抓到的东西落在自己的工作区里。每个实例用独立 profile → cookie 一人一份不串。
  //    没装（比如本机开发）就不挂，不报错。
  // 容器运行器下先不挂浏览器工具：镜像里既没有 MCP CLI 也没有 Chromium，
  // 挂了只会让 dsh 去 spawn 一个不存在的命令（而且这个工具在宿主机上本来也是坏的 —— 没装浏览器）。
  // 等真要装浏览器时，把它一起打进镜像再接上（见 doc/硬隔离-容器方案.md）。
  const mcpCli = process.env.PLATFORM_MCP_BROWSER_CLI || "/usr/lib/node_modules/@playwright/mcp/cli.js";
  if (fs.existsSync(mcpCli) && !opts.skipMcpBrowser) {
    const profile = path.join(dir, "browser-profile");
    const outDir = path.join(dir, "browser-out");
    fs.mkdirSync(profile, { recursive: true });
    fs.mkdirSync(outDir, { recursive: true });
    lines.push(
      "    - id: mcp-browser",
      "      name: '@deepseek-ai/dsh-mcp-client'",
      "      config:",
      "        serverName: browser",
      "        transport: stdio",
      "        command: node",
      "        args:",
      "          - '" + mcpCli + "'",
      "          - '--headless'",
      "          - '--browser'",
      "          - 'chromium'",
      "          - '--user-data-dir'",
      "          - '" + profile + "'",
      "          - '--output-dir'",
      "          - '" + outDir + "'",
      "          - '--idle-timeout'",
      "          - '300000'",
    );
  }
  // ② 平台工具（MCP）：让工作台里的 AI 能拿**学生本人的身份**替他发布作品 / 提反馈 / 看用量。
  //    为什么必须由平台来挂：AI 不在浏览器里，没有 cookie 登录态，直接调平台写接口一律 401
  //    （学生原话："我都用 AI 了还能没有登录态？"）。平台起实例时写进 DSH_HOME 的
  //    「平台钥匙」就是它的身份，这个小程序负责拿钥匙去调接口 —— 见 packages/platform-mcp/。
  //    没设 failOnStartupError（dsh 默认 false）：这个工具挂了也**不能**拖住工作台启动，
  //    学生该能正常进来聊天，只是少了几个工具。
  const mcpServer = path.join(REPO, "packages", "platform-mcp", "server.mjs");
  if (fs.existsSync(mcpServer)) {
    const tokenFile = opts.tokenFile || path.join(dir, "dsh-home", "platform.token");
    const apiBase = opts.apiBase || process.env.PLATFORM_MCP_API || "http://127.0.0.1:9000";
    // 模型网关地址（ask_model 用）。native 就是本机 9002；容器模式由调用方传 DOCKER_LLM_API。
    const llmBase = opts.llmBase || process.env.PLATFORM_MCP_LLM || "http://127.0.0.1:9002";
    // 容器里看不到宿主路径：容器模式下 MCP 程序是**只读挂进去**的（见 startDocker 的 -v）
    const serverPath = opts.mcpServerPath || mcpServer;
    lines.push(
      "    - id: mcp-platform",
      "      name: '@deepseek-ai/dsh-mcp-client'",
      "      config:",
      "        serverName: platform",
      "        transport: stdio",
      "        command: node",
      "        args:",
      "          - '" + serverPath + "'",
      "          - '--token-file'",
      "          - '" + tokenFile + "'",
      "          - '--api'",
      "          - '" + apiBase + "'",
      "          - '--llm'",
      "          - '" + llmBase + "'",
    );
  }

  // ③ 关掉一个"重得离谱"的浏览器插件：侧栏的文件预览页签。
  //    它的 client bundle 单独就有 6.57MB（53 个客户端插件总共 10.65MB），
  //    桌面 Chrome 扛得住，但手机的微信浏览器加载 11MB 的客户端包会直接失败
  //    （2026-09-25 实测：她那台手机报 "Failed to load plugins"，而我电脑上同一台实例正常）。
  //    学生看文件走平台自己的「我的作品 / 点文件打开」，工作台里这个页签用不上。
  lines.push(
    "- id: ui-sidebar-documentpreview",
    "  name: '@deepseek-ai/dsh-client-ui-sidebar-documentpreview'",
    "  disabled: true",
  );
  // ④ 不挂「模型设置 + 产品引导」插件：它每次打开工作台都会弹一段写给 Harness 开发者的
  //    「内测声明」（"0.1 版本仍处在面向 Harness 开发者测试的阶段…欢迎加入 DSH 插件生态"），
  //    学生看不懂，还得点一下「继续」才能用。
  //    为什么不能靠预置设置解决：dsh 的客户端设置作用域是"看 transport"的 ——
  //      dsh-client-ui-settings/lib/client.js: persistence = ctx.remote.$host.isLoopback ? "host" : "memory"
  //    远程浏览器（学生手机/电脑）是 memory 模式，**不读也不写**持久值，所以弹窗每次都会再出现。
  //    实测（2026-09-25，测试账号 + 手工起实例）：关掉这个插件后弹窗消失，工作台照常，
  //    输入框旁「DeepSeek-V41-Flash」模型选择也还在（平台已经预置了模型与密钥，学生不需要那页设置）。
  lines.push(
    "- id: ui-settings-models",
    "  name: '@deepseek-ai/dsh-client-ui-settings-models'",
    "  disabled: true",
  );
  // ⑤ 人设行（platform-persona）在上面的 insert 块里加 —— 见 PERSONA 的注释。

  // ⑧ 搜索走网关的「专用 Search API」，不走模型轮次搜索（2026-10-17）：
  //    · 默认 provider（deepseek-official）= 每次搜索发一次**完整的辅助模型请求**（实测 6.5s、
  //      输入 8.4k + 输出 1.1k token，约 1.3~2.5 分/次）；专用 API = 一次 HTTP（0.5~0.9s），
  //      按次计费，检索源同一个。详见 doc/模型通道与额度.md §20。
  //    · 更关键：实例凭据白名单里**只有 PLATFORM_POOL_KEY**，默认 provider 读 DEEPSEEK_API_KEY
  //      会直接报 WEB_PROVIDER_CREDENTIAL_MISSING —— 新实例一搜就死，所以这是"能不能用"的事。
  //    · baseURL 指到网关 /v1/tools：网关用平台 key 转发、按人限次记次（学生拿不到平台 key）。
  //    · fetch 用本地 http（免费）；失败率高再换 deepseek-fetch-api（同样指网关）。
  //    ⚠️ 这两条的 config 是**整行替换**：`web` 行必须把 fetchProvider 一起写上，否则它回落到默认值。
  const gwBase = String(opts.llmBase || process.env.PLATFORM_MCP_LLM || "http://127.0.0.1:9002").replace(/\/+$/, "");
  lines.push(
    "- id: web",
    "  config:",
    "    searchProvider: deepseek-search-api",
    "    fetchProvider: http",
    "- id: web-deepseek-api",
    "  config:",
    "    apiKeyEnv: PLATFORM_POOL_KEY",
    "    baseURL: " + gwBase + "/v1/tools",
    "    count: 5",
  );
  fs.writeFileSync(patchFile, lines.join("\n") + "\n");
  return patchFile;
}

/* ────────────────────────────────────────────────────────────────────────
 * 运行器：native（宿主进程）还是 docker（一人一容器）
 *
 * 为什么要有个开关：换运行器是**动生产的改动**，必须能一键退回去。
 * 默认 native = 今天的行为；PLATFORM_RUNNER=docker 才走容器。
 * 设计见 doc/硬隔离-容器方案.md（P3）。
 * ──────────────────────────────────────────────────────────────────────── */
const RUNNER = process.env.PLATFORM_RUNNER === "docker" ? "docker" : "native";
const DOCKER_IMAGE = process.env.PLATFORM_DOCKER_IMAGE ?? "platform-dsh:0.2.1-rc.5";
const DOCKER_MEMORY = process.env.PLATFORM_DOCKER_MEMORY ?? "768m";
const DOCKER_CPUS = process.env.PLATFORM_DOCKER_CPUS ?? "1";
const DOCKER_PIDS = process.env.PLATFORM_DOCKER_PIDS ?? "512";
// 宿主那棵 dsh 树（只读挂进容器：插件一个不少，版本永远和宿主一致 —— 见方案 §6.3）
const DOCKER_DSH_TREE = process.env.PLATFORM_DOCKER_DSH_TREE ?? "/usr/lib/node_modules/@deepseek-ai/dsh";
const DOCKER_DSH_PORT = 3081;          // 容器内 dsh 听它；转发层听 3080 对外
const WORKSPACE_IN_CONTAINER = "/work";
const DSH_HOME_IN_CONTAINER = "/home/student/.dsh";/**
 * ── 学生的家目录：**必须是持久的**（2026-10-02 定，血的教训）──
 *
 * 他原话：「我当时在学生的私域底下建的工作区，为什么不会在学生所划定的储存区里面呢」
 * —— 问得对，那是平台的坑，不是他的误解。
 *
 * 改之前：容器里 `HOME=/home/student`，但**只挂了它里面的 `.dsh`**，`/home/student` 本身
 * 是容器的一次性可写层。于是 `~` 看着是"学生的私域"，实际容器一重建就全没 ——
 * 而容器**每次闲置 20 分钟回收、每次崩溃、每次平台重启都会重建**。
 * 真事：他在 `~/视频工作流开发` 里做了 4 轮对话、装了 `@napi-rs/canvas`、下了中文字体、
 * 写了两个文件，容器一重建**全没了**，会话也变成"未分组"（cwd 指向一个不存在的路径）。
 *
 * 现在：宿主 `<实例>/home` 挂到 `/home/student`，`~` 下的东西真正落盘。
 * `.dsh` 与 `skin.patch.yml` 仍是**嵌套挂载**（实测：父挂载不会盖掉子挂载）。
 *
 * 口径（他明确要的）：`workspace` 只是**默认工作区**，学生可以多建几个工作区 ——
 * 建在 `~` 下的、建在 workspace 下的，**都持久**。
 */
const HOME_IN_CONTAINER = "/home/student";
// 这两个路径要**对外露面**了（2026-10-03）：平台现在要把 dsh 登记的工作区路径翻译回宿主目录
// （`server/workspaces.mjs`）。翻译规则必须和这里的挂载规则严格一致 ——
// 挂到哪儿、就从哪儿翻译回来；一旦分家，症状是"工作区列表里少一个/指向一个不存在的路径"。
export { WORKSPACE_IN_CONTAINER, HOME_IN_CONTAINER };
// 容器里 AI 要调平台接口（发布/反馈/用量）。平台自己只听 127.0.0.1，容器进不来，
// 所以走 host.docker.internal（run 时加 --add-host=host.docker.internal:host-gateway），
// 平台进程那边还需要一个**只绑在 docker 网桥上**的转发口 —— 见 doc/硬隔离-容器方案.md。
const DOCKER_PLATFORM_API = process.env.PLATFORM_MCP_API_DOCKER ?? "http://host.docker.internal:9000";
// 模型网关（llm-gateway，默认 9002）在容器里的地址 —— ask_model 这个 MCP 工具要调它。
// 和平台接口同一个 host，只是端口不同；两个端口都在 BRIDGE_PORTS 里（见下面），所以容器都到得了。
const DOCKER_LLM_API = process.env.PLATFORM_MCP_LLM_DOCKER ?? "http://host.docker.internal:9002";
// 平台插件（皮肤/UI/身份说明书/平台工具）在容器里要能用。做法：把**整个 packages 目录只读挂进去，
// 而且挂在宿主同一条绝对路径**上 —— 这样补丁里那些 file:///opt/ai-platform/packages/... 路径
// 容器内外一致（镜像里虽然 COPY 了一份，但那是构建时的快照，改插件就得重建镜像，太笨）。
// 只挂 packages：容器看不到 server/、data/、web/（data 里是全班的工作区和账号，那正是要堵的洞）。
const PKGS_HOST_DIR = path.join(REPO, "packages");
const PKGS_IN_CONTAINER = "/opt/ai-platform/packages";
const MCP_IN_CONTAINER = PKGS_IN_CONTAINER + "/platform-mcp/server.mjs";

/**
 * 按账号灰度：PLATFORM_DOCKER_USERS=whh,666 只让名单里的账号走容器，其余照旧 native。
 * 为什么要它：全量切换是一次"所有人"的变更，灰度能先在**一个真账号**上把
 * nginx 子域 + 模型调用 + 认领/回收整条链路走一遍，出问题也只影响一个人。
 * PLATFORM_RUNNER=docker 才是全量（名单就不看了）。
 */
const DOCKER_USERS = String(process.env.PLATFORM_DOCKER_USERS ?? "")
  .split(",").map((x) => x.trim()).filter(Boolean);
export function runnerFor(username) {
  if (RUNNER === "docker") return "docker";
  return DOCKER_USERS.includes(username) ? "docker" : "native";
}
export function runnerInfo() {
  const any = RUNNER === "docker" || DOCKER_USERS.length > 0;
  return { runner: RUNNER, grayscale: DOCKER_USERS, image: any ? DOCKER_IMAGE : null,
    memory: any ? DOCKER_MEMORY : null, cpus: any ? DOCKER_CPUS : null };
}

const containerName = (u) => "platform-" + String(u).replace(/[^a-zA-Z0-9_.-]/g, "").toLowerCase();
const networkName = (u) => "platform-net-" + String(u).replace(/[^a-zA-Z0-9_.-]/g, "").toLowerCase();

/** 跑一条 docker 命令；失败时把 stderr 带进错误里（排障全靠它）*/
function docker(args, opts = {}) {
  return new Promise((res, rej) => {
    execFile("docker", args, { encoding: "utf8", timeout: opts.timeout ?? 60000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const e = new Error("docker " + args.slice(0, 2).join(" ") + " 失败：" +
            String(stderr || err.message).trim().slice(0, 300));
          e.stderr = String(stderr ?? "");
          return rej(e);
        }
        res(String(stdout));
      });
  });
}

/**
 * 容器还活着吗。返回 true / false / **null（查不到，别当成死了）**。
 * 为什么要有 null：inspect 偶发失败（daemon 忙、容器刚创建还没登记）如果当成"死了"，
 * 就会误杀/误报 —— 第一版就是这么写，结果日志只抓到半截就抛错了。
 */
async function dockerRunning(name) {
  try { return (await docker(["inspect", "-f", "{{.State.Running}}", name])).trim() === "true"; }
  catch (e) {
    // ⚠️ 两种"没答案"必须分开（原来混成一个 null，于是"容器不存在"被当成"还活着"）：
    //   · "no such object" = 容器真的不在了 → 判死（这正是最常发生的场景：容器被删/崩掉）
    //   · 其他（docker 没响应/没权限）→ null，交给调用方按"还活着"保守处理，别误杀在用的工作台
    const why = String(e?.stderr ?? "") + String(e?.message ?? "");
    return /no such (object|container)/i.test(why) ? false : null;
  }
}

/**
 * 真查一台容器还活着吗（异步，会打 docker inspect）。
 * 为什么需要：平台里判断存活的地方是**同步**的，用的是 60 秒才刷一次的缓存 ——
 * 容器被删/崩掉之后那一分钟里，缓存还会说"活着"（实测：那一刻点「打开工作台」，
 * 平台会回一个打不开的旧地址，还白占一个"满员"名额）。
 * 约定：查不到（docker 报错/超时）按**活着**处理 —— 宁可多留一会儿，也别误杀正在用的工作台。
 */
export async function containerAlive(name) {
  const st = await dockerRunning(name);
  return st === null ? true : st;
}

// ── 容器 → 平台接口的转发口（容器里 AI 的「平台工具」要用）──
// 为什么需要：AI 活在容器里，要调平台接口（发布/反馈/用量）才能替学生干活，
// 但平台进程只听 127.0.0.1:9000（见 app.mjs 的 server.listen），容器进不来。
// 每台实例有一张**自己的** docker 网桥（platform-net-<账号>），它的网关就是容器眼里的
// host.docker.internal（run 时加了 --add-host=host.docker.internal:host-gateway）。
// 所以只要在**那个网关上**开一个转发口（<网关>:9000 → 127.0.0.1:9000）：
// 同一张网桥里的那台容器能到，公网到不了，别的同学的网桥也到不了 ——
// 比"让平台监听 0.0.0.0"安全得多（那等于把带令牌的接口挂到公网上）。
const apiBridges = new Map();          // "网关IP:端口" → net.Server（一个组合只开一次）
const API_BRIDGE_PORT = Number(process.env.PLATFORM_API_BRIDGE_PORT ?? 9000);
// 容器里要连的宿主服务：平台接口(9000) + 模型网关(9002)。网桥按"哪个端口要露给容器"列在这里。
const BRIDGE_PORTS = [API_BRIDGE_PORT, Number(process.env.PLATFORM_LLM_PORT ?? 9002)];

/**
 * 给某个账号的容器（重新）开好网桥转发口。
 * 为什么需要单独一个入口：**平台重启后被"认领"的容器不会走 startDocker**，
 * 于是网桥没开 —— 容器里的 AI 就连不到平台接口（工具全废）和模型网关（池子全废）。
 * 实测：重启后 `ss` 里 172.18.0.1:9002 消失，就是这个原因。
 */
export async function ensureBridges(username) {
  try { return await ensureApiBridge(networkName(username)); }
  catch (e) { return null; }
}

/** 给某张实例网桥开转发口（平台接口 9000 + 模型网关 9002）；开不起来返回 null
 *  （**不能拦住起工作台**：最多是 AI 少几个工具 / 用不了池子，人还能用）*/
export async function ensureApiBridge(netName) {
  let gw = "";
  try {
    gw = (await docker(["network", "inspect", netName, "--format", "{{(index .IPAM.Config 0).Gateway}}"])).trim();
  } catch { return null; }
  if (!gw) return null;
  for (const port of BRIDGE_PORTS) {
    const key = gw + ":" + port;
    if (apiBridges.has(key)) continue;
    try {
      const srv = net.createServer((sock) => {
        const up = net.connect(port, "127.0.0.1");
        const die = () => { try { sock.destroy(); } catch {} try { up.destroy(); } catch {} };
        sock.on("error", die); up.on("error", die);
        sock.pipe(up); up.pipe(sock);
      });
      await new Promise((res, rej) => {
        srv.once("error", rej);
        srv.listen(port, gw, () => res());
      });
      apiBridges.set(key, srv);
      console.log("[bridge] 容器→宿主转发口已开：" + gw + ":" + port + "（" + netName + "）");
    } catch (e) {
      console.log("[bridge] 转发口 " + port + " 没开起来（不影响起工作台）：" + String(e?.message ?? e));
    }
  }
  return gw;
}

/**
 * docker 的存活判断是异步的（docker inspect），但平台里判断存活的地方是同步的
 * （aliveRunning / sweepIdle / 满员检查）。所以这里缓存一份，由 refreshDockerAlive()
 * 定期刷新；拿不到缓存时**默认算活着**（宁可多留一会儿，也别把活着的工作台判死）。
 */
const dockerAlive = new Map();   // 容器名 → 还活着吗
export async function refreshDockerAlive() {
  for (const rec of loadRunning()) {
    if (rec.runner === "docker" && rec.container) dockerAlive.set(rec.container, await dockerRunning(rec.container));
  }
  return dockerAlive;
}

/** 已启动实例的运行表（平台重启后靠它回收孤儿进程）*/
const RUNNING_FILE = path.join(INSTANCES_ROOT, "running.json");
function loadRunning() {
  try { return JSON.parse(fs.readFileSync(RUNNING_FILE, "utf8")); } catch { return []; }
}
function saveRunning(list) {
  fs.mkdirSync(INSTANCES_ROOT, { recursive: true });
  fs.writeFileSync(RUNNING_FILE, JSON.stringify(list, null, 2) + "\n");
}
function rememberInstance(rec) {
  saveRunning(loadRunning().filter((r) => r.username !== rec.username).concat([rec]));
}
export function forgetInstance(username) {
  saveRunning(loadRunning().filter((r) => r.username !== username));
}

/**
 * 平台启动时调用：**能认领就认领，认不了才回收**。
 *
 * 为什么从"一律杀"改成"认领"（2026-09-25 实锤的痛）：
 *   旧行为是平台一重启就把还活着的 dsh 全杀掉（防孤儿）。可平台每次发版都要重启 ——
 *   于是"上线一个修复" = "把所有正在用的同学踢下线"：她 02:01 起来的工作台，
 *   02:02 我重启平台，浏览器紧接着去取界面文件，拿到的是 nginx 的 404。
 * 现在 running.json 里连 token 一起存，认领回来的实例能原样把地址还给同学，
 * 工作台根本不用重开（新代码在下次起实例时自然生效）。
 *
 * 什么情况下认领不了：进程没了 / 端口没在听 / 老记录里没有 token（旧版本写的）。
 * 想强制清空（比如改了实例启动参数，要所有人重开）：PLATFORM_RESTART_REAPS=1
 */
export async function adoptOrReap() {
  const force = process.env.PLATFORM_RESTART_REAPS === "1";
  const adopted = [], killed = [];
  for (const rec of loadRunning()) {
    const alive = rec.runner === "docker"
      ? (rec.container ? await dockerRunning(rec.container) : false)
      : Boolean(rec.pid) && isAlive(rec.pid);
    // 判"还能不能连上"，而不是判"这个端口空不空"：
    // 用 bind 试空的方式会漏掉"只监听了别的地址（比如 ::）"的进程，把活着的实例误判成死的。
    const reachable = alive && rec.port ? await portOpen(rec.port) : false;
    // 容器不需要 /proc 校验（容器名本身就是身份）；native 仍要防 pid 被回收后认错人
    const ours = rec.runner === "docker" ? true : looksLikeOurInstance(rec);
    const ok = !force && Boolean(rec.token) && alive && reachable && ours;
    if (ok) { adopted.push(rec); if (rec.runner === "docker" && rec.container) dockerAlive.set(rec.container, true); }
    else {
      if (rec.runner === "docker" && rec.container) {
        dockerAlive.set(rec.container, false);
        docker(["rm", "-f", rec.container]).catch(() => {});
      } else {
        try { process.kill(-rec.pid, "SIGTERM"); } catch { try { process.kill(rec.pid, "SIGTERM"); } catch {} }
      }
      killed.push(rec.username + ":" + rec.port);
    }
  }
  saveRunning(adopted);
  return { adopted, killed };
}

/**
 * 这个端口上有人能应答吗（连一下，不是"试着占一下"）。
 * 认领存活实例时用：语义就是"同学现在还能连上它吗"。
 */
function portOpen(port, host = "127.0.0.1", ms = 600) {
  return new Promise((res) => {
    const s = net.connect({ port, host });
    const done = (v) => { try { s.destroy(); } catch {} res(v); };
    s.setTimeout(ms);
    s.once("connect", () => done(true));
    s.once("timeout", () => done(false));
    s.once("error", () => done(false));
  });
}

/**
 * 再确认一次"这个 pid 真的是我们要的那台 dsh"，防 pid 被系统回收后认错人。
 * Linux 上读 /proc/<pid>/cmdline（命令行里有 --profile <账号> 和端口）；
 * 读不到（比如 macOS 开发机）就不拦，交给 pid + 端口 + token 三重条件。
 */
function looksLikeOurInstance(rec) {
  try {
    const cmd = fs.readFileSync("/proc/" + rec.pid + "/cmdline", "utf8").replace(/\0/g, " ");
    if (!cmd.trim()) return true;                     // 空 → 不是 Linux 的 /proc，别在这儿卡住
    return cmd.includes("--profile " + rec.username) && cmd.includes(String(rec.port));
  } catch { return true; }
}

/**
 * 老接口：一律回收。留着给"强制清空"和排障用。
 */
export function reapOrphans() {
  const killed = [];
  for (const rec of loadRunning()) {
    if (rec.runner === "docker" && rec.container) {
      docker(["rm", "-f", rec.container]).catch(() => {});
      killed.push(rec.username + ":" + rec.port);
      continue;
    }
    try { process.kill(-rec.pid, "SIGTERM"); killed.push(rec.username + ":" + rec.port); }
    catch { try { process.kill(rec.pid, "SIGTERM"); killed.push(rec.username + ":" + rec.port); } catch {} }
  }
  saveRunning([]);
  return killed;
}

/**
 * 预置 dsh 的"工作区"记录，这样界面不会让用户自己去选目录。
 *
 * dsh 把工作区存在 $DSH_HOME/storages/workspace.json（纯 JSON），
 * 记录结构来自源码 dsh-workspace：
 *   tables.workspaces[id] = { path(realpath 规范化), title, sessionIds, createdAt, updatedAt }
 *   global.workspaceIds = [id]      ← 显示顺序
 *   id 由 randomUUID() 生成
 */
function seedWorkspace(dshHome, workspaceDir, writeWelcome, recordPath) {
  const storeDir = path.join(dshHome, "storages");
  const file = path.join(storeDir, "workspace.json");
  try {
    const canonical = recordPath ?? fs.realpathSync(workspaceDir);   // 容器里是 /work，不是宿主路径
    // 已有的登记**只增不减**：容器里 dsh 的文件接口是"按登记的 workspace 根目录设围墙"的
    //（`dsh-api-workspace-files` 的 outside-workspace），而会话记的 cwd 是建会话时的路径。
    // 老代码在这里"路径不一样就整份重写"，于是切容器前那个工作区连同它的 sessionIds 一起没了 ——
    // 老对话还在列表里，但打开文件时找不到对应的 workspace 根 → "打不开文件"（2026-09-26 实锤）。
    // 现在：canonical 不在登记里就**追加**一个，老登记原样保留（老路径靠 startDocker 的兼容挂载仍然有效）。
    // ⚠️⚠️ 2026-10-02 修：**读不懂就收手，绝不"当成空文件"重写**。
    //   老代码是 `catch { prev = null }` —— 解析失败后 prev 变 null、workspaceIds 变 []，
    //   于是"已登记过吗"必然判 false，一路走到下面**把整个文件覆盖掉**：
    //   学生自己建的工作区（连同它的 sessionIds）**静默消失**，不报错、不留备份。
    //   实测过 4 种触发法，全部丢数据：JSON 被截断 / 空文件 / global 缺 workspaceIds / tables 结构异常。
    //   这不是假想：这个文件被 dsh **不断改写**（切工作区、建工作区都在写），写坏一次就够了。
    //
    //   规矩照 **dsh 自己的做法**（`dsh-storage-json/lib/index.js`，不是我们发明的）：
    //     · 文件不是合法 JSON / 结构不对  → dsh 抛 `malformed-medium`，**绝不覆盖、绝不删**；
    //     · 单条记录 schema 不过          → 策略 `backup-and-skip`：移到 `<key>.json.bak.<YYYYMMDDHHmm>` 后当它不存在；
    //     · 写文件                        → 原子替换 + fsync 目录。
    //   我们照抄：**备份成 `workspace.json.bak.<YYYYMMDDHHmm>`，然后跳过本次预置**。
    //   为什么要跳过而不是"重建一个只含默认工作区的文件"：本函数的职责只是"保证默认工作区已登记"，
    //   **没有资格重建整个文件**。收手最多是"这次没自动登记默认工作区"（学生自己选一次目录即可），
    //   而重写会真的把数据弄丢 —— 两害相权，收手。
    let prev = null;
    if (fs.existsSync(file)) {
      let raw = null;
      try { raw = fs.readFileSync(file, "utf8"); } catch (e) {
        console.error("[instances] 读不了 workspace.json，跳过预置（不动它）：", String(e?.message ?? e));
        return;
      }
      let bad = null;
      try { prev = JSON.parse(raw); } catch (e) { bad = "不是合法 JSON：" + String(e?.message ?? e); }
      if (!bad) {
        const g = prev?.global, t = prev?.tables;
        // 结构不对也算坏（照 dsh 的 malformed-medium）：global/tables 得是对象，workspaceIds 得是数组
        if (typeof prev !== "object" || prev === null) bad = "顶层不是对象";
        else if (typeof t !== "object" || t === null) bad = "tables 不是对象";
        else if (g !== undefined && g !== null && typeof g !== "object") bad = "global 不是对象";
        else if (g?.workspaceIds !== undefined && !Array.isArray(g.workspaceIds)) bad = "global.workspaceIds 不是数组";
      }
      if (bad) {
        // 备份（命名与 dsh 一致：<原名>.bak.<YYYYMMDDHHmm>；同分钟覆盖）
        const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "").slice(0, 12);
        const aside = file + ".bak." + stamp;
        try { fs.renameSync(file, aside); } catch (e) {
          console.error("[instances] workspace.json 有问题但备份失败，**跳过预置以免覆盖**：", String(e?.message ?? e));
          return;   // 备份都做不了 → 更不能写，宁可这次不登记默认工作区
        }
        console.error("[instances] workspace.json " + bad + " → 已移到 " + path.basename(aside) +
          "（照 dsh 的 backup-and-skip），**本次跳过预置、不覆盖**。dsh 起来后会自己按规则重建；" +
          "那个 .bak 文件留着给人工看。");
        return;
      }
      const ids = prev?.global?.workspaceIds ?? [];
      const hit = ids.some((id) => prev?.tables?.workspaces?.[id]?.path === canonical);
      if (hit) return;   // 已经登记过这个目录 → 别动
    }

    // 欢迎文件只在"平台默认目录"里放；用户自己指定的文件夹一概不碰。
    // ⚠️ 写到 **workspaceDir（宿主真实目录）**，不是 canonical：容器模式下 canonical 是
    // 容器里的 /work，宿主上不存在 → 写它会抛 ENOENT，而这个 try 会把**后面的注册也一起丢掉**
    // （2026-09-26 实测：新容器实例工作区空着、workspace.json 也没写）。
    // canonical 只用来**记录**这台实例的路径（容器里的 dsh 要认这个路径）。
    const welcome = path.join(workspaceDir, "欢迎.md");
    if (writeWelcome && !fs.existsSync(welcome)) {
      try { fs.writeFileSync(welcome, [
        "# 我的工作区",
        "",
        "这个文件夹就是你工作台的「硬盘」。",
        "",
        "- 它现在位于你电脑上的：" ,
        "  `" + canonical + "`",
        "- 以后平台搬到学校服务器，它会换成服务器上的目录（用起来没区别）",
        "",
        "你在这里做的事（写代码、做网页、整理资料）产生的文件，都会落在这个文件夹里 ——",
        "在浏览器的工作台里能看到，在电脑的文件管理器里也能看到，是同一份。",
        "",
      ].join("\n")); } catch (e) { /* 欢迎文件写不进去不影响启动 */ }
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const entry = { path: canonical, title: path.basename(canonical) || "我的工作区", sessionIds: [], createdAt: now, updatedAt: now };
    const tables = prev?.tables && typeof prev.tables === "object" ? prev.tables : {};
    const workspaces = tables.workspaces && typeof tables.workspaces === "object" ? tables.workspaces : {};
    const oldIds = Array.isArray(prev?.global?.workspaceIds) ? prev.global.workspaceIds.filter((w) => workspaces[w]) : [];
    fs.mkdirSync(storeDir, { recursive: true });
    // 保留原有字段：**只加不删**。老代码把整个文件重建成"只有 unit/global/tables 三样"，
    // 万一 dsh 以后在顶层或 global 里加了别的键，那些键会**被我们悄悄抹掉**（schema 一变就炸）。
    // 现在从 prev 展开，只覆盖我们要动的那几个。
    const next = {
      ...prev,
      unit: { ...(prev?.unit ?? {}), name: "workspace", version: prev?.unit?.version ?? 2 },
      global: {
        ...(prev?.global ?? {}),
        initialized: true,
        workspaceIds: [id, ...oldIds],
        archivedSessionIds: prev?.global?.archivedSessionIds ?? [],
      },
      tables: { ...tables, workspaces: { [id]: entry, ...workspaces } },
    };
    // 原子替换（照 dsh 的做法：写临时文件 → rename，POSIX 上是原子替换）。
    // 为什么要它：直接 writeFileSync 覆盖，写到一半断电/磁盘满会留下**半截 JSON** ——
    // 而上面那段"读不懂就收手"的兜底虽然能保住数据，但会把默认工作区的自动登记也一起停掉。
    // 原子写让"半截文件"这个状态**根本不出现**。
    const tmp = file + ".tmp-" + process.pid;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
    fs.renameSync(tmp, file);
  } catch (e) { /* 预置失败不该拦住启动 */ }
}

/**
 * 某账号的目录布局。
 * workspaceOverride = 用电脑上某个**已有的文件夹**当工作区（不传就用默认的 data/instances/<账号>/workspace）。
 */
export function paths(username, workspaceOverride) {
  const dir = path.join(INSTANCES_ROOT, username);
  return {
    dir,
    dshHome: path.join(dir, "dsh-home"),
    workspace: workspaceOverride ? path.resolve(workspaceOverride) : path.join(dir, "workspace"),
    // 学生的「家目录」在宿主上的落点（容器里是 /home/student）—— 见 HOME_IN_CONTAINER 的注释。
    // 它和 workspace 是**两个都要持久**的地方：workspace 是默认工作区，
    // 学生还可以在 ~ 下另建若干工作区（他 2026-10-02 明确要的）。
    home: path.join(dir, "home"),
  };
}

function portFree(port) {
  return new Promise((res) => {
    const s = net.createServer();
    s.once("error", () => res(false));
    s.once("listening", () => s.close(() => res(true)));
    s.listen(port, "127.0.0.1");
  });
}

export async function pickPort(from = 3100, to = 3199) {
  for (let p = from; p <= to; p++) if (await portFree(p)) return p;
  throw new Error("没有空闲端口了（3100-3199 都被占）");
}


/** 当前身份说明书版本：模板升级时改这里，实例下次启动会自动换成新版 */
// ⚠️ v17 起**不再往实例里写「平台手册.md」** —— 它的内容整体并进了平台文档页 `/docs.html`
//   （工具参数、模型路线、问AI/存档、发布准备、错误码都在那一页）。
//   为什么合并（2026-10-05 他：「平台手册，这个直接整合进文档吧」）：
//     ① 两份东西讲同一件事，改一处忘一处，助教就会按旧口径干活；
//     ② 文档页是**给人和 AI 共用**的，还能随时改随时生效；
//     ③ 说明书里背一份参数表，平台改了它也不会变 —— 合并后只有一个来源。
//   所以说明书现在只留「身份 + 原则」，**具体接口一律指到 /docs.html**。
//   MANUAL_NAME 保留，只用来**清理**老实例里那份过期手册（见 seedAgentsDoc）。
const MANUAL_NAME = "平台手册.md";
const AGENTS_VERSION = "platform-agents v29";   // v29：作品可以**写**访客的工作区（need 写 workspace:write，用 工作区.写()；只新建、可撤销；访客勾了才给写）。（2026-11-07）   // v27：平台工具手册入口改成 platform_manual 工具（2026-11-07）   // v26：问AI 能接工具/联网搜；说明书里的手册入口改成 platform_manual 工具（2026-11-07）   // v25：加「调平台工具前先读 MCP resource platform://tools/manual」（2026-11-01）   // v24：精简（165→83 行，13.1KB→5.6KB）：只留人设/原则/指路；「访客上传」「读访客工作区」两节搬进 /docs.html #guest-files（2026-11-01）   // v23：写明公网 API 地址 + 「API 钥匙」页（学生问"地址填什么"不再含糊）。（2026-10-23）   // v22：加「读打开它的人的工作区」—— need 写 workspace，用 工作区.选()/读()/收回()；放行与否由访客当场决定。（2026-10-11）   // v21：加「访客上传」—— project.json 的 need 写 upload，项目里用 上传.选()/送(file)。（2026-10-11）   // v20：加「项目说明书 project.json」—— 发布到广场时平台会读它（tags 上卡片、need 是要申请的能力）。（2026-10-11）   // v19：加「他可能有多个工作区」—— 发布默认只找主工作区，文件在子工作区时会报"不存在"，要填 ws；并写明别用符号链接（指向工作区外会被拒）（2026-10-06）   // v18：**文档页引用改成完整地址** —— 原来写 `/docs.html`，而工作台跑在 u<账号>.<suffix> 上，学生在工作台里照抄这个路径会落到本机 dsh → 404（2026-10-05 用户反馈）。同时 server/nginx-routes.mjs 给子域加了一条 `/docs.html` → 平台站点的兜底跳转   // v17：**平台手册并进文档页**，说明书去掉工具细节，只留身份/原则/人设；新增「你是谁（人设）」一节（2026-10-05）   // v16：**瘦身** —— 把"用到才查"的参考拆到 `平台手册.md`（2026-10-05；v17 起改为并进 /docs.html）   // v15：加「网页里直接调 问AI()」；补全 MCP 各工具的参数/返回表（2026-10-05）   // v14：加「平台模型接口」（学生想在自己程序里调 AI 时不用去上游申钥匙）；并**改掉**旧那句"不要把钥匙原文打印出来"——他现在正当需要它，改成分场合（2026-10-03）   // v13：写明「平台钥匙不是管理员」—— 管理操作服务端一律拒绝，哪怕账号是管理员（2026-10-02，和 §75 同一条）   // v12：这份说明书**每次请求都要读一遍**，所以给全文瘦身（147→128 行，11.8KB→10.0KB），规矩一条没少（2026-09-27 他：稍微精简一点点）   // v11：加「先缩小范围再看内容」——rg -l/-c 先把范围缩掉，别 cat 整个文件/整份日志；并给容器装了 ripgrep（2026-09-27）   // v10：加「输出要精简」——先说结果/别复述/别流水账（2026-09-27 他给的账：输出只占 token 的 0.5%，却占一半的钱）   // v9：加「项目大了先看地图（repomix）」   // v8：最多先问一次 + 先产出能看的东西再迭代（治「连问三次、十几分钟没输出」）   // v7：平台工具（MCP）上线 —— 发布/反馈/用量变成原生工具，钥匙退到"工具用不了才手动用"（2026-09-26）   // v4：加「一件作品=一个文件夹」的打包规矩（2026-09-26）   // v3：补上"存档/公共"与"发到广场"（2026-09-26）   // 改了 AGENTS.md 就要在这里升版本，否则老实例不会重新写入

/**
 * 把平台身份说明书写进实例的 DSH_HOME。规则：
 *  - 没有 → 写
 *  - 有、且带旧版本标记 → 覆盖成新版
 *  - 有、但同学自己改过（没有版本标记）→ 不碰
 */
export function seedAgentsDoc(dshHome) {   // 返回 { changed: [...] }，给巡检记日志用
  const src = path.join(REPO, "packages", "platform-agents", "AGENTS.md");
  if (!fs.existsSync(src)) return;
  const dst = path.join(dshHome, "AGENTS.md");
  const changed = [];   // 这次同步了哪几个文件（巡检据此打日志）
  try {
    const want = fs.readFileSync(src, "utf8");
    let upToDate = false;
    if (fs.existsSync(dst)) {
      const cur = fs.readFileSync(dst, "utf8");
      if (!/platform-agents v\d+/.test(cur)) upToDate = true;   // 同学自己改过 → 尊重他，不动
      else if (cur.indexOf(AGENTS_VERSION) >= 0) upToDate = true; // 已是最新 → 不动
    }
    if (!upToDate) { fs.writeFileSync(dst, want); changed.push("AGENTS.md"); }
  } catch (e) { /* 写不进去不该拦住启动 */ }

  // ── 老实例里那份「平台手册.md」：**删掉**（v17 起内容并进了 /docs.html）──────
  // 为什么是删而不是留着：说明书已经不再引用它，留着就是一份**过期的第二来源** ——
  //   助教按老习惯去读，会拿到旧参数（比如已经不存在的路径、改过的 model 取值），
  //   而且它不在平台文档页里，改了文档它也不会跟着变。留着比删掉更危险。
  // ⚠️ 只删我们自己写的那份：带版本标记 `平台手册 v` 才动；同学自己写的同名文件不碰。
  try {
    const manDst = path.join(dshHome, MANUAL_NAME);
    if (fs.existsSync(manDst)) {
      const cur = fs.readFileSync(manDst, "utf8");
      if (/<!--\s*平台手册 v\d+/.test(cur)) {
        fs.rmSync(manDst, { force: true });
        changed.push(MANUAL_NAME + "(已并入 /docs.html，删除过期副本)");
      }
    }
  } catch (e) { /* 删不掉不该拦住启动 */ }
  return { changed };
}

/** 给新实例准备模型配置：只带 refs（模型 key），不带 records（那是本机 web 会话密钥）*/
/**
 * dsh 的「内测声明」弹窗版本号（dsh-client-ui-settings-models 的 WELCOME_NOTICE_VERSION）。
 *
 * 为什么要管它：那段声明是写给 Harness 开发者的（"0.1 版本仍处在面向 Harness 开发者测试的阶段…
 * 欢迎加入 DSH 插件生态"），学生每次开工作台都被它挡一下，还得点「继续」。
 * dsh 的判断是**逐字相等**：settings.yaml 里的 welcomeNoticeVersion 等于它，弹窗就不出现。
 * 所以平台在起实例时就替学生确认掉（跟它给 ui-theme / locale 预置一样，不改 dsh 源码）。
 *
 * 版本号优先从装好的 dsh 里读（dsh 升级后自动跟上）；读不到就用已知值。
 */
function welcomeNoticeVersion() {
  if (process.env.PLATFORM_WELCOME_NOTICE_VERSION) return process.env.PLATFORM_WELCOME_NOTICE_VERSION;
  const rel = "node_modules/@deepseek-ai/dsh-client-ui-settings-models/lib/client.js";
  const candidates = [
    // 0.2.x 起依赖装在 dsh 自己的 node_modules 下（宿主实测：顶层只有 dsh 一个包）。
    // 漏了这条，读到的永远是下面的兜底值 —— dsh 一升级，"内测声明"弹窗就悄悄回来（2026-11-01）。
    "/usr/lib/node_modules/@deepseek-ai/dsh/" + rel,
    "/usr/lib/" + rel,                                                   // 老布局（包被拍平）
    path.join(path.dirname(path.dirname(process.execPath)), "lib", rel), // 本地 npm -g
    path.join(os.homedir(), ".npm-global/lib", rel),
  ];
  for (const f of candidates) {
    try {
      const m = fs.readFileSync(f, "utf8").match(/WELCOME_NOTICE_VERSION\s*=\s*"([^"]+)"/);
      if (m) return m[1];
    } catch {}
  }
  return "2026-08-13.1";   // 2026-08 装着的那版 dsh 的值
}

export function seedConfig(dshHome, homeDir) {
  // homeDir 只是给测试用的（默认还是真实家目录）。为什么要这个口子：
  // 凭据白名单必须能**在没有真实 ~/.dsh 的机器上**验住 —— 否则只能靠肉眼盯着，
  // 而这次泄露（见下面 REF_WHITELIST）恰恰就是"肉眼盯着"漏掉的。
  const src = path.join(homeDir || os.homedir(), ".dsh");
  fs.mkdirSync(dshHome, { recursive: true });
  const settings = path.join(src, "settings.yaml");
  if (fs.existsSync(settings)) fs.copyFileSync(settings, path.join(dshHome, "settings.yaml"));
  // 统一风格：让 dsh 界面和平台一致（深色）
  // 字段来自 dsh 源码：settings 命名空间 ui-theme，字段 preference / fontSize
  //   （@deepseek-ai/dsh-client-ui-theme → THEME_SETTINGS_NAMESPACE / THEME_PREFERENCE_FIELD）
  // 统一风格 + 中文化（字段都来自 dsh 源码）：
  //   ui-theme → dsh-client-ui-theme：preference(light|dark|system) / fontSize(12~17)
  //   locale   → dsh-client-locale：preference(en|zh)，不写就跟随浏览器语言
  const settingsPath = path.join(dshHome, "settings.yaml");
  if (fs.existsSync(settingsPath)) {
    const txt = fs.readFileSync(settingsPath, "utf8");
    const extra = [];
    if (!/^ui-theme:/m.test(txt)) extra.push("ui-theme:\n  preference: dark\n  fontSize: 15");
    if (!/^locale:/m.test(txt)) extra.push("locale:\n  preference: zh");
    // 替学生点掉「内测声明」（那段是写给 Harness 开发者的，同学看不懂还得点一下才能用）。
    // **但要清楚它的边界**：dsh 的客户端设置作用域是"看 transport"的 ——
    //   dsh-client-ui-settings/lib/client.js: const persistence = ctx.remote.$host.isLoopback ? "host" : "memory";
    // 也就是说**远程浏览器（学生手机）根本不会读也不会写这份持久值**，ack 只活在那个页面里，
    // 每次重新打开工作台都会再弹一次。这里写进去只对 loopback 会话（服务器本机打开）有效。
    // 想让同学完全看不到，只能不挂那个插件（会连「设置→模型」页一起去掉），见 doc/工程经验-全文-20261002.md 第 21 节。
    if (!/^ui-onboarding:/m.test(txt)) extra.push("ui-onboarding:\n  welcomeNoticeVersion: " + welcomeNoticeVersion());
    if (extra.length) {
      fs.writeFileSync(settingsPath, txt + (txt.endsWith("\n") ? "" : "\n") + extra.join("\n") + "\n");
    }
  }

  // ── 凭据：**只带这台工作台自己要用的**（2026-10-02 修的一次真泄露）──
  //
  // 原来这里是把宿主 ~/.dsh/.credentials.yaml 的 refs **整段**拷进每个实例，于是：
  //   · 每个学生的 dsh-home 里都有 **DEEPSEEK_API_KEY（我自己的付费 key，明文）**；
  //   · 那是一台容器，学生**和他的 AI** 都能读 —— 实测 docker exec 里 grep sk- 直接打得出来；
  //   · 拿走后可以绕开平台（不过网关、不记账、不受每日额度管）直接花我的余额。
  // 根子在「拷的是什么」和实例真正需要的不一致：实例要的只有**它自己那把池子钥匙**
  // （PLATFORM_POOL_KEY，由 applyPoolModel 写进去）。
  //
  // 所以改成**白名单**：只有名单里的 ref 会被带过去，别的一律不拷。
  // 以后谁再加「平台自己的上游 key」，必须在这里显式列出，并先想清楚「学生能不能读」。
  const REF_WHITELIST = ["PLATFORM_POOL_KEY"];   // 导出：`pruneForeignCreds` 起台时的"兜底清理"必须用**同一份**名单，各写一份就会不一致

  // 平台身份说明书：dsh 默认会把 $DSH_HOME/AGENTS.md 作为【持久基线】喂给 agent
  // （dsh-agent-instructions 插件，无需改 dsh 源码；升级也不会丢）
  seedAgentsDoc(dshHome);

  const cred = path.join(src, ".credentials.yaml");
  if (fs.existsSync(cred)) {
    const txt = fs.readFileSync(cred, "utf8");
    const m = txt.match(/refs:\n([\s\S]*?)(?:\nrecords:|$)/);
    if (m) {
      // refs 段是「两空格缩进的 key: value」，逐行筛，只留白名单里的
      const kept = m[1].split("\n").filter((line) => {
        const name = (line.match(/^\s{2}([A-Za-z0-9_]+):/) || [])[1];
        return name && REF_WHITELIST.includes(name);
      });
      const dst = path.join(dshHome, ".credentials.yaml");
      if (kept.length) {
        fs.writeFileSync(dst, "version: 1\nrefs:\n" + kept.map((l) => l.replace(/\s+$/, "")).join("\n") + "\n", { mode: 0o600 });
      } else if (fs.existsSync(dst)) {
        // 一个都不该带时：连文件都不建（applyPoolModel 随后会写入池子钥匙）
        fs.rmSync(dst, { force: true });
      }
    }
  }

  // 兜底清理：**已经建过的**实例里可能躺着以前拷进去的宿主 key（这次就是），
  // 起台时顺手扫一遍 —— 白名单是「以后不再拷」，这一段管「以前拷进去的」。
  try {
    const dropped = pruneForeignCreds(path.join(dshHome, ".credentials.yaml"), REF_WHITELIST, undefined, { keepSession: true });
    if (dropped.length) {
      console.log("[creds] 这台实例里躺着不属于它的凭据，已删掉（备份 .credentials.yaml.bak-prune）：" + dropped.join(", "));
    }
  } catch (e) { console.log("[creds] 清理实例凭据失败（不影响起工作台）:", String(e?.message ?? e)); }
}

/**
 * 把实例凭据文件里**不属于白名单**的 ref 删掉（留一份 .bak-prune 备份）。
 * 为什么要它：白名单只拦得住「新建的实例」，拦不住「以前照老规矩建好的」。
 * 为什么用备份而不是直接删：那是别人的工作台目录，删错了没法解释；
 * 备份留在同目录（.credentials.yaml.bak-prune），出问题能立刻还原。
 * 返回删掉了哪些名字（给日志用）。
 */
export function pruneForeignCreds(file, whitelist, logDirOverride, opts = {}) {
  let txt;
  try { txt = fs.readFileSync(file, "utf8"); } catch { return []; }
  const m = txt.match(/refs:\n([\s\S]*?)(?:\nrecords:|$)/);
  if (!m) return [];
  const lines = m[1].split("\n");
  const kept = [], dropped = [];
  for (const line of lines) {
    const name = (line.match(/^\s{2}([A-Za-z0-9_]+):/) || [])[1];
    if (!name) continue;
    // 备選（`keepSession`）：起台时顺手扫的那一遍，只管 **`*_API_KEY` 这一类"平台上游钥匙"** ——
    // 别的一律留着。为什么收窄（2026-10-17）：学生工作台还会有**自己的**通道钥匙
    // （`applyUserModel` 带着他本人填的 ZAI / KIMI …，那些是他自己的，不是平台的）；
    // 按白名单一刀切会把它们当"外来凭据"删掉 —— 那是"悄悄改了他的设置"。
    // 名单 = **平台自己的**上游钥匙（`DEEPSEEK_API_KEY` / `AGNES_API_KEY` …）；
    // ⚠️ 学生自己填的钥匙叫 `PLATFORM_USER_MODEL_KEY`（见 mymodel.mjs 的 USER_MODEL_ENV），
    //    名字里也有 PLATFORM_，**必须排除**，否则他自带的模型路线会在下次起台时被删掉。
    const foreign = opts.keepSession ? (name !== "PLATFORM_USER_MODEL_KEY" && /_API_KEY$/.test(name)) : true;
    if (whitelist.includes(name) || !foreign) kept.push(line); else dropped.push(name);
  }
  if (!dropped.length) return [];
  // ⚠️⚠️ 备份**不能放在学生目录里**（2026-10-02 我自己踩的）：
  //   第一版备份写成同目录的 .credentials.yaml.bak-prune —— 那里面是**原样带 key 的原文**，
  //   等于"清了个寂寞"：key 还在学生的 dsh-home 里，学生和他的 AI 照样读得到（线上实测过）。
  //   现在的做法：**只留"删过哪些名字"的记录**，不留值 —— 要回滚就整体回滚旧文件，
  //   留着明文备份只是又一次把 key 摊在盘上。
  try {
    // file = <实例根>/<账号>/dsh-home/.credentials.yaml → 日志放 <实例根>/../cred-backups/
    // （实例根就是 INSTANCES_ROOT；放它外面，学生容器挂不到那儿）
    const logDir = logDirOverride || path.join(path.dirname(INSTANCES_ROOT), "cred-backups");
    fs.mkdirSync(logDir, { recursive: true });
    fs.appendFileSync(path.join(logDir, "prune.log"),
      new Date().toISOString() + "  " + file + "  删掉：" + dropped.join(", ") + "\n", { mode: 0o600 });
  } catch {}
  // ⚠️ 正则里的 records: 是被吃掉的（它在捕获组之外，但 slice 是从整个匹配结束处切的），
  // 所以这里要**补回去** —— 第一版忘了补，结果 records 段没了头，再跑一次会把 records 里的
  // 字段名当成 ref 名去过滤（实测第二次返回 ['x']）。这类"改一行、坏一段"的事必须靠测试挡住。
  const rest = "records:" + txt.slice(m.index + m[0].length);   // 原样留着（那是会话凭据，不是模型 key）
  const head = "version: 1\nrefs:\n" + (kept.length ? kept.map((l) => l.replace(/\s+$/, "")).join("\n") + "\n" : "");
  fs.writeFileSync(file, head + rest, { mode: 0o600 });
  return dropped;
}

/**
 * 启动一台实例；返回 { pid, port, token, url }。
 *
 * opts.port         指定端口（被占则自动改挑）
 * opts.trustedHosts 额外信任的 authority（dsh 的 /api 有 Host/Origin 栅栏，
 *                   经 nginx 子域名转发时必须把该子域名加进来，否则 403）
 */
/** 启动一台实例：按运行器分发（默认 native，见文件顶部 RUNNER 说明）*/
export function start(username, opts = {}) {
  return runnerFor(username) === "docker" ? startDocker(username, opts) : startNative(username, opts);
}

/**
 * docker 运行器：一人一容器。
 * 关键点（都踩过坑，见 doc/硬隔离-容器方案.md §6）：
 *  · dsh 硬拒绝 --host 0.0.0.0 → 容器内听 127.0.0.1:3081，由镜像里的转发层听 0.0.0.0:3080
 *  · dsh 本体只读挂载宿主那棵树（npm i -g 在容器里装不全插件）
 *  · 工作区在容器里是 /work，所以"工作区登记"要写容器路径，否则界面里那个目录打不开
 *  · 端口只发布到宿主 127.0.0.1，一人一张网桥，容器之间不通
 */
async function startDocker(username, opts = {}) {
  const { dir, dshHome, workspace, home } = paths(username, opts.workspaceDir);
  fs.mkdirSync(workspace, { recursive: true });
  // 家目录也要先在宿主上备好（见 HOME_IN_CONTAINER 的注释：它是学生的持久私域，
  // 学生可以在它下面另建工作区）。首次创建时放一份说明，免得又有人以为 ~ 是临时的。
  fs.mkdirSync(home, { recursive: true });
  seedConfig(dshHome);
  // ⚠️ 登记路径必须与**容器的 cwd** 一致（2026-09-27 修"选完工作区又跳回选择器"的**真正病根**）：
  //   这里原来传的是 WORKSPACE_IN_CONTAINER（"/work"），而 dsh 会把"当前目录"也登记成一个工作区 ——
  //   同一个文件夹于是变成**两个工作区**（/work 一个、宿主路径一个），而且平台这份是"只增不减"：
  //   每次实例启动都会把 /work 补回来（我手删过两次，一启动就回来，就是这个函数干的）。
  //   学生新建会话时选哪个都对不上，被弹回选择器；实测 30 秒里连建 9 个空会话，服务端一条报错都没有。
  //   现在两边统一成**宿主那条路径**（startDocker 里 `-w workspace` 也改成它了；容器里这条路径
  //   由那条"兼容挂载"保证存在），于是 cwd == 登记 == 会话 header 里的 cwd == 会话目录 slug，
  //   工作区只剩一个，历史会话一个不动。
  seedWorkspace(dshHome, workspace, !opts.workspaceDir, workspace);

  // 属主对齐：容器里是 uid 999，如果 dsh-home 是 root 建的，dsh 连 profiles/ 都建不了，
  // 启动即报 EACCES 秒退（第一次验收就是这么失败的：测试脚本用 root 跑，线上平台自己跑 999 所以没暴露）。
  // 递归 chown dsh-home（配置与会话，量小）；工作区只改根目录，不动同学文件的属主。
  // 2026-10-04 修：**一个节点失败不能再拖垮整棵树**。
  //   线上事故：again 的 sessions/--home-student-…--/ 一直是 root:root 755，
  //   学生在那个工作区里**新建会话就报** EACCES: mkdir .../session-xxxx。
  //   查下来是老写法两个毛病叠在一起：
  //     ① chownTree **深度优先、且任何一层抛错就整个中断** —— 实测（造的假树）：
  //        只要 a/b 抛一次，**同级的 c 和祖先 a 全都不会被 chown**；
  //        而线上那个 root 目录的**子**目录却是 aiplatform —— 正好对上
  //        「递归完子项、准备 chown 自己时中断」这个形状；
  //     ② 外面那个 catch 把它**静默吞掉**（连一行日志都没有）——
  //        所以「没 chown 成功」这件事平台自己都不知道，直到学生撞上 EACCES。
  //   新写法：逐个 try，失败的**记下来继续走**，最后统一报一次（不打断开台）。
  //   为什么必须继续走：一个坏节点不该让**其他**正常工作区都失去属主对齐 ——
  //   那正是这次事故里另一个项目目录的处境。
  const chownFailures = [];
  const chownOne = (d) => {
    try { fs.chownSync(d, 999, 988); }
    catch (e) { chownFailures.push(d + "（" + String(e?.code ?? e?.message ?? e) + "）"); }
  };
  const chownTree = (d) => {
    let st = null;
    try { st = fs.lstatSync(d); } catch (e) { chownFailures.push(d + "（lstat " + String(e?.code ?? e) + "）"); return; }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      let names = [];
      try { names = fs.readdirSync(d); } catch (e) { chownFailures.push(d + "（readdir " + String(e?.code ?? e) + "）"); }
      for (const n of names) chownTree(path.join(d, n));
    }
    chownOne(d);
  };
  try { fs.mkdirSync(dshHome, { recursive: true }); } catch (e) { chownFailures.push(dshHome + "（mkdir " + String(e?.code ?? e) + "）"); }
  chownTree(dshHome);
  chownOne(workspace);            // 工作区只改根目录，不动同学文件的属主
  chownOne(home);                 // 家目录同上：容器里是 uid 999
  chownOne(dir);
  if (chownFailures.length) {
    // 不 throw（开台不能被它拦住），但**必须留痕** —— 静默正是这次事故拖这么久的原因
    console.error("[instances] " + username + " 属主对齐有 " + chownFailures.length + " 处没成功" +
      "（容器里 uid=999 可能写不了，症状是学生新建会话报 EACCES）:\n  " + chownFailures.slice(0, 12).join("\n  "));
  }

  const name = containerName(username);
  const net = networkName(username);
  const port = opts.port && await portFree(opts.port) ? opts.port : await pickPort();
  // 平台工具在容器里也要能用：钥匙文件走容器内路径，平台接口走 host.docker.internal
  const patchFile = writeSkinPatch(dir, {
    skipMcpBrowser: true,
    tokenFile: DSH_HOME_IN_CONTAINER + "/platform.token",
    apiBase: DOCKER_PLATFORM_API,
    llmBase: DOCKER_LLM_API,
    mcpServerPath: MCP_IN_CONTAINER,   // 与宿主同一条绝对路径（packages 是只读挂进去的）
  });
  const fresh = !fs.existsSync(path.join(dshHome, "profiles", username, "package.json"));

  try { await docker(["image", "inspect", DOCKER_IMAGE]); }
  catch (e) {
    const msg = String(e.message ?? e);
    // 别把"没权限"说成"没镜像" —— 平台进程（aiplatform）不在 docker 组时就是这样，
    // 我照着这条错误信息找了半天"镜像为什么不见了"（见 doc/工程经验-全文-20261002.md §31 那次复盘）。
    if (/permission denied|docker\.sock/i.test(msg)) {
      throw new Error("平台进程没有 docker 权限：把账号加进 docker 组再重启平台 —— " +
        "usermod -aG docker aiplatform && systemctl restart ai-platform（详细原因：" + msg.slice(0, 120) + "）");
    }
    throw new Error("找不到镜像 " + DOCKER_IMAGE + "：先在服务器上跑 bash deploy/docker/build.sh（详细原因：" + msg.slice(0, 120) + "）");
  }

  await docker(["rm", "-f", name]).catch(() => {});          // 清掉同名残留（崩过之后重启会碰上）
  try { await docker(["network", "inspect", net]); }
  catch { await docker(["network", "create", net]); }

  // 让容器里的 AI 能调到平台接口（失败也不拦，只影响 AI 的工具）
  const bridgeGw = await ensureApiBridge(net);

  const args = ["run", "-d", "--name", name, "--network", net,
    "--memory", DOCKER_MEMORY, "--cpus", DOCKER_CPUS, "--pids-limit", DOCKER_PIDS,
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "-p", "127.0.0.1:" + port + ":3080",
    // 必须**显式**指到这台实例网桥的网关：docker 的 host-gateway 给的是 docker0（172.17.0.1），
    // 而我们把转发口开在该实例自己的网桥网关（如 172.19.0.1）上 —— 实测：不显式指定就连不上
    "--add-host", "host.docker.internal:" + (bridgeGw || "host-gateway"),
    "-v", PKGS_HOST_DIR + ":" + PKGS_IN_CONTAINER + ":ro",
    // ── 家目录：**必须放在 .dsh 之前**（父挂载先于子挂载）──
    // 这一条是"学生的私域真的持久"的关键：没有它，容器里 `~` 就是一次性层，
    // 学生在 `~` 下建的工作区/文件会在容器重建（闲置回收、崩溃、平台重启）时**静默消失**。
    // Docker 会按目标路径深度排序，但这里显式写在前面，读代码的人一眼能明白先后。
    "-v", home + ":" + HOME_IN_CONTAINER,
    "-v", dshHome + ":" + DSH_HOME_IN_CONTAINER,
    "-v", workspace + ":" + WORKSPACE_IN_CONTAINER,
    // 兼容挂载（2026-09-26）：换成容器**之前**建的会话，header 里记的 cwd 是宿主路径
    //（`<INSTANCES_ROOT>/<账号>/workspace`），而那个路径在容器里不存在 ——
    // 表现就是"老对话里打不开文件"（GET /api/file?path=<宿主路径> → 404 FS_NOT_FOUND），
    // 同理 workspace.json 里还写着宿主路径的账号，文件面板整个打不开。
    // 把同一个目录再挂一份到原路径，老会话/老登记原样能用，**不动一个字节的用户数据**。
    // 想彻底清掉这条：得把会话 header 里的 cwd 也改写（zstd 压过的 jsonl），风险大，先留着。
    "-v", workspace + ":" + workspace,
    // 工作目录 = **宿主那条工作区路径**（而不是镜像里那个 /work）—— 2026-09-27 修"选完工作区又跳回选择器"：
    //   dsh 会把"当前目录"自动登记成一个 workspace，而它关心的是**路径字符串**：
    //   镜像的 WORKDIR 是 /work，可 workspace.json 里老登记写的是宿主路径（`<instances>/<账号>/workspace`），
    //   于是同一个文件夹在界面上变成**两个工作区**（一个 /work、一个宿主路径，后者装着全部会话）。
    //   学生新建会话时选哪个都不对劲：选完不是回到另一个工作区，就是又被弹回选择器（实测 02:47 一分钟里
    //   连建了 8 个空会话，服务端一条报错都没有）。
    //   把 cwd 换成宿主路径后：cwd == 已有登记 == 会话 slug（`--opt-ai-platform-data-instances-<账号>-workspace--`），
    //   工作区只剩一个，**历史会话一个不动**。/work 那条挂载保留（镜像里别的东西还认它）。
    "-w", workspace,
    "-v", patchFile + ":/home/student/skin.patch.yml:ro",
    "-v", DOCKER_DSH_TREE + ":/usr/local/lib/node_modules/@deepseek-ai/dsh:ro",
    DOCKER_IMAGE,
    "--profile", username];
  if (fresh) args.push("--from-default-profile", "web");
  args.push("--patch", "/home/student/skin.patch.yml");
  for (const h of opts.trustedHosts ?? []) args.push("--trusted-host", String(h));
  args.push("--host", "127.0.0.1", "--no-open", "--port", String(DOCKER_DSH_PORT));

  await docker(args, { timeout: 120000 });
  const startedAt = Date.now();
  dockerAlive.set(name, true);

  // 日志落盘：跟一个 docker logs -f（容器卡住/崩了时这是唯一现场，跟 native 的 writeLog 对齐）
  const logFile = path.join(dir, "instance.log");
  let logStream = null;
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + ".1");
    logStream = fs.createWriteStream(logFile, { flags: "a", mode: 0o600 });
  } catch (e) { logStream = null; }
  const stamp = () => new Date().toISOString().slice(11, 19);
  try { logStream?.write("[" + stamp() + "] === 启动(容器) " + username + " " + name + " port=" + port + " ===\n"); } catch {}
  const follower = spawn("docker", ["logs", "-f", "--tail", "0", name], { stdio: ["ignore", "pipe", "pipe"] });
  const append = (d) => { try { logStream?.write(d); } catch {} };
  follower.stdout.on("data", append);
  follower.stderr.on("data", append);
  follower.on("exit", () => { try { logStream?.end(); } catch {} });
  follower.unref?.();

  let log = "";
  for (let i = 0; i < 60; i++) {                              // 最多 90 秒
    await new Promise((r) => setTimeout(r, 1500));
    try { log = await docker(["logs", name]); } catch { log = ""; }
    const m = log.match(/token=([A-Za-z0-9_-]+)/);
    if (m) {
      rememberInstance({ username, runner: "docker", container: name, port, startedAt, token: m[1] });
      return { pid: 0, port, token: m[1], url: "http://127.0.0.1:" + port + "/?token=" + m[1],
        fresh, startedAt, runner: "docker", container: name };
    }
    if ((await dockerRunning(name)) === false) {
      dockerAlive.set(name, false);
      let full = log;
      try { full = await docker(["logs", name]); } catch {}
      // 顺手把"最像原因"的那条也说出来（见下面 oddOwnedFiles 的注释）
      const odd = oddOwnedFiles(dshHome);
      const hint = odd.length
        ? "\n\ndsh-home 里有**不属于本进程**的文件（容器里的 dsh 用 chokidar 监听整个 dsh-home，" +
          "读到就会 EACCES 直接崩；平台以 aiplatform 身份跑，改不动别人的文件）：\n  " + odd.join("\n  ")
        : "";
      const why = "容器退出了，日志尾部：\n" + full.slice(-800) + hint;
      try { logStream?.write(why + "\n"); } catch {}
      throw new Error(why);
    }
  }
  await docker(["rm", "-f", name]).catch(() => {});
  dockerAlive.set(name, false);
  throw new Error("容器 90 秒没起来，日志尾部：\n" + log.slice(-500));
}

/**
 * dsh-home 里有没有**不属于本进程**的文件。
 *
 * 为什么要有它（2026-10-02，我自己造成的线上故障）：容器里的 dsh 用 chokidar **监听整个 dsh-home**，
 * 只要目录里存在一个它读不了的文件（比如 root 属主、0600），chokidar 就抛
 * `EACCES: permission denied, watch '…'` → **dsh 进程直接退出**。
 * 当时的经过：我在改 `reasoningEfforts` 时用 root 身份在 7 个账号的 dsh-home 里各留了一份
 * `settings.yaml.bak-reff`（root:root 0600）—— 于是**全班 7 台工作台全部起不来**，
 * 而学生看到的只是一个光秃秃的 502（真因只在 `instance.log` 里）。
 *
 * 平台以 aiplatform 身份跑，**改不动 root 的文件**（chown 要 root），所以这里只能"早说"：
 * 把可疑文件列出来，拼进报错，让下一个人不用再从头查一遍。
 * 只看两层：真凶一定是紧挨着 dsh-home 的那几层，深挖既慢又没意义。
 */
function oddOwnedFiles(dir, limit = 6) {
  const out = [];
  let me = -1;
  try { me = process.getuid(); } catch {}
  const walk = (d, depth) => {
    if (depth > 2 || out.length >= limit) return;
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { out.push(d + "（读不了：" + e.code + "）"); return; }
    for (const e of ents) {
      if (out.length >= limit) return;
      const p = path.join(d, e.name);
      try {
        const st = fs.statSync(p);
        if (me >= 0 && st.uid !== me) out.push(p + "（属主 uid=" + st.uid + "，平台是 " + me + "）");
        if (e.isDirectory()) walk(p, depth + 1);
      } catch (err) {
        out.push(p + "（读不了：" + err.code + "）");
      }
    }
  };
  walk(dir, 0);
  return out;
}

async function startNative(username, opts = {}) {
  // ⚠️ 这里**绝对不能**写成 `new Promise(async (resolve, reject) => { … })`：
  // async 执行器里抛的错不会 reject 外层 promise，而是变成一个**没人接的**未处理拒绝，
  // node 直接退出 → systemd 重启 → **全班同学一起掉线**。
  // 2026-09-26 实测踩到：某个账号起实例时目录权限不对（EACCES），平台进程 exit 1，
  // 而 /api/instance/start 里明明包着 try/catch，那个 catch 永远等不到 reject。
  // 现在的写法：准备动作直接写在 async 函数体（出错由调用方 catch），
  // 只有"等 dsh 起来"这一段用 Promise —— 执行器是**非 async** 的，这种才安全。
  const { dshHome, workspace } = paths(username, opts.workspaceDir);
  fs.mkdirSync(workspace, { recursive: true });
  seedConfig(dshHome);
  seedWorkspace(dshHome, workspace, !opts.workspaceDir);   // 预置工作区登记（用户指定的目录里不放任何东西）
  const port = opts.port && await portFree(opts.port) ? opts.port : await pickPort();
  const fresh = !fs.existsSync(path.join(dshHome, "profiles", username, "package.json"));
  const args = ["--profile", username];
  if (fresh) args.push("--from-default-profile", "web");
  args.push("--patch", writeSkinPatch(paths(username).dir));   // 平台皮肤
  // 每个信任项单独给一个 --trusted-host（该 flag 是可变参数；这样写不会被后面的选项吃掉）
  for (const h of opts.trustedHosts ?? []) args.push("--trusted-host", String(h));
  args.push("--no-open", "--port", String(port));

  return new Promise((resolve, reject) => {
    const child = spawn("dsh", args, {
      env: { ...process.env, DSH_HOME: dshHome },
      cwd: workspace,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    // 实例自己的输出落盘 —— 出问题（卡住 / 崩了）时唯一能查的现场。
    // 2026-09-25 有同学反馈"卡了"，结果实例的 stdout/stderr 只进了内存，什么线索都没留下。
    const logFile = path.join(paths(username).dir, "instance.log");
    let logStream = null;
    try {
      if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, logFile + ".1");
      logStream = fs.createWriteStream(logFile, { flags: "a", mode: 0o600 });
    } catch (e) { logStream = null; }
    const stamp = () => new Date().toISOString().slice(11, 19);
    const writeLog = (line) => { if (logStream) { try { logStream.write("[" + stamp() + "] " + line); } catch (e) {} } };
    writeLog("=== 启动 " + username + "  pid=" + child.pid + "  port=" + port + "  " + new Date().toISOString() + " ===\n");

    let buf = "";
    const timer = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} reject(new Error("实例 90 秒没起来，日志尾部：\n" + buf.slice(-500))); }, 90000);

    const onData = (d) => {
      writeLog(d.toString());
      buf += d.toString();
      if (buf.length > 200000) buf = buf.slice(-100000);   // 只留尾部，别把内存吃光
      const m = buf.match(/token=([A-Za-z0-9_-]+)/);
      if (m) {
        clearTimeout(timer);
        const startedAt = Date.now();
        rememberInstance({ username, pid: child.pid, port, startedAt, token: m[1] });
        resolve({ pid: child.pid, port, token: m[1], url: "http://127.0.0.1:" + port + "/?token=" + m[1], fresh, startedAt });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      // 退出也要留痕：以前只有 promise reject，promise 已经 resolve 过就什么都不剩了
      const why = "实例进程退出（code " + code + (signal ? ", signal " + signal : "") + "）";
      writeLog(why + "\n");
      if (logStream) { try { logStream.end(); } catch (e) {} }
      console.log("[instances] " + username + " " + why);
      reject(new Error(why + "：\n" + buf.slice(-500)));
    });
  });
}

/**
 * 停一台实例。收"记录"（推荐）或老的 pid 数字。
 * 为什么改成收记录：容器没有宿主 pid，身份是容器名（见 doc/硬隔离-容器方案.md）。
 */
export function stop(target) {
  if (target && typeof target === "object" && target.runner === "docker" && target.container) {
    const name = target.container;
    dockerAlive.set(name, false);
    docker(["rm", "-f", name])
      .then(() => (target.username ? docker(["network", "rm", networkName(target.username)]) : null))
      // 删容器失败不能静默：静默 = 容器悄悄占着内存和名额，谁都发现不了
      .catch((e) => console.log("[instances] 删容器失败（要查）:", name, String(e?.message ?? e).slice(0, 160)));
    return true;
  }
  const pid = target && typeof target === "object" ? target.pid : target;
  try { process.kill(-pid, "SIGTERM"); return true; } catch {
    try { process.kill(pid, "SIGTERM"); return true; } catch { return false; }
  }
}

/** 还活着吗。收"记录"或 pid 数字；容器的答案来自 dockerAlive 缓存（异步刷新的）*/
export function isAlive(target) {
  if (target && typeof target === "object") {
    if (target.runner === "docker") return target.container ? (dockerAlive.get(target.container) ?? true) : false;
    return isAlive(target.pid);
  }
  try { process.kill(target, 0); return true; } catch { return false; }
}