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
import { spawn } from "node:child_process";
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
function writeSkinPatch(dir) {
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
  // ② 浏览器工具（MCP）：服务器上装一份 Chromium，这里以 MCP 形式挂进工作台，
  //    AI 就多出 mcp__browser__* 这组原生工具（开网页/点击/抓内容/截图），
  //    抓到的东西落在自己的工作区里。每个实例用独立 profile → cookie 一人一份不串。
  //    没装（比如本机开发）就不挂，不报错。
  const mcpCli = process.env.PLATFORM_MCP_BROWSER_CLI || "/usr/lib/node_modules/@playwright/mcp/cli.js";
  if (fs.existsSync(mcpCli)) {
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
  fs.writeFileSync(patchFile, lines.join("\n") + "\n");
  return patchFile;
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
 * 平台启动时调用：把上一次遗留的实例进程清掉。
 * 为什么要这个：平台进程重启后内存表就空了，但它启动的 dsh 实例还在跑（detached），
 * 没人管也没人杀 —— 攒几次就是一堆占内存的孤儿（实测踩过：again 的实例平台显示已停、进程还在）。
 */
export function reapOrphans() {
  const killed = [];
  for (const rec of loadRunning()) {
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
function seedWorkspace(dshHome, workspaceDir, writeWelcome) {
  const storeDir = path.join(dshHome, "storages");
  const file = path.join(storeDir, "workspace.json");
  try {
    const canonical = fs.realpathSync(workspaceDir);
    if (fs.existsSync(file)) {
      const cur = JSON.parse(fs.readFileSync(file, "utf8"));
      const ids = cur?.global?.workspaceIds ?? [];
      const first = ids.length ? cur?.tables?.workspaces?.[ids[0]] : null;
      // 已经登记过、而且就是同一个目录 → 别动
      if (first && first.path === canonical) return;
    }

    // 欢迎文件只在"平台默认目录"里放；用户自己指定的文件夹一概不碰
    const welcome = path.join(canonical, "欢迎.md");
    if (writeWelcome && !fs.existsSync(welcome)) {
      fs.writeFileSync(welcome, [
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
      ].join("\n"));
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    fs.mkdirSync(storeDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({
      unit: { name: "workspace", version: 2 },
      global: { initialized: true, workspaceIds: [id], archivedSessionIds: [] },
      tables: { workspaces: { [id]: { path: canonical, title: path.basename(canonical) || "我的工作区", sessionIds: [], createdAt: now, updatedAt: now } } },
    }, null, 2) + "\n");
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
const AGENTS_VERSION = "platform-agents v1";

/**
 * 把平台身份说明书写进实例的 DSH_HOME。规则：
 *  - 没有 → 写
 *  - 有、且带旧版本标记 → 覆盖成新版
 *  - 有、但同学自己改过（没有版本标记）→ 不碰
 */
function seedAgentsDoc(dshHome) {
  const src = path.join(REPO, "packages", "platform-agents", "AGENTS.md");
  if (!fs.existsSync(src)) return;
  const dst = path.join(dshHome, "AGENTS.md");
  try {
    const want = fs.readFileSync(src, "utf8");
    if (fs.existsSync(dst)) {
      const cur = fs.readFileSync(dst, "utf8");
      if (!/platform-agents v\d+/.test(cur)) return;   // 同学自己改过 → 尊重他
      if (cur.indexOf(AGENTS_VERSION) >= 0) return;      // 已是最新 → 不动
    }
    fs.writeFileSync(dst, want);
  } catch (e) { /* 写不进去不该拦住启动 */ }
}

/** 给新实例准备模型配置：只带 refs（模型 key），不带 records（那是本机 web 会话密钥）*/
export function seedConfig(dshHome) {
  const src = path.join(os.homedir(), ".dsh");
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
    if (extra.length) {
      fs.writeFileSync(settingsPath, txt + (txt.endsWith("\n") ? "" : "\n") + extra.join("\n") + "\n");
    }
  }

  // 平台身份说明书：dsh 默认会把 $DSH_HOME/AGENTS.md 作为【持久基线】喂给 agent
  // （dsh-agent-instructions 插件，无需改 dsh 源码；升级也不会丢）
  seedAgentsDoc(dshHome);

  const cred = path.join(src, ".credentials.yaml");
  if (fs.existsSync(cred)) {
    const txt = fs.readFileSync(cred, "utf8");
    const m = txt.match(/refs:\n([\s\S]*?)(?:\nrecords:|$)/);
    if (m) fs.writeFileSync(path.join(dshHome, ".credentials.yaml"), "version: 1\nrefs:\n" + m[1], { mode: 0o600 });
  }
}

/**
 * 启动一台实例；返回 { pid, port, token, url }。
 *
 * opts.port         指定端口（被占则自动改挑）
 * opts.trustedHosts 额外信任的 authority（dsh 的 /api 有 Host/Origin 栅栏，
 *                   经 nginx 子域名转发时必须把该子域名加进来，否则 403）
 */
export function start(username, opts = {}) {
  return new Promise(async (resolve, reject) => {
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

    const child = spawn("dsh", args, {
      env: { ...process.env, DSH_HOME: dshHome },
      cwd: workspace,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let buf = "";
    const timer = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} reject(new Error("实例 90 秒没起来，日志尾部：\n" + buf.slice(-500))); }, 90000);

    const onData = (d) => {
      buf += d.toString();
      const m = buf.match(/token=([A-Za-z0-9_-]+)/);
      if (m) {
        clearTimeout(timer);
        const startedAt = Date.now();
        rememberInstance({ username, pid: child.pid, port, startedAt });
        resolve({ pid: child.pid, port, token: m[1], url: "http://127.0.0.1:" + port + "/?token=" + m[1], fresh, startedAt });
      }
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (code) => { clearTimeout(timer); reject(new Error("实例进程退出（code " + code + "）：\n" + buf.slice(-500))); });
  });
}

export function stop(pid) {
  try { process.kill(-pid, "SIGTERM"); return true; } catch {
    try { process.kill(pid, "SIGTERM"); return true; } catch { return false; }
  }
}

export function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}