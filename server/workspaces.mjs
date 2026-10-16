// ── 「这个账号到底有几个工作区」────────────────────────────────────────
//
// 为什么需要这个文件（2026-10-03，他报的）：
//   他原话：「我的项目的地方，它只能读到默认工作区里的文件，其他工作区的文件读不了啊」。
//   查下来是平台的**设计缺口**，不是他操作错了 ——
//
//   dsh 天生是**多工作区**的：侧栏能把任意文件夹「添加为工作区」，登记在
//     $DSH_HOME/storages/workspace.json  →  { global.workspaceIds, tables.workspaces[<uuid>].path }
//   而平台这边从头到尾只认**一个**目录（`workspaceDirOf()`），
//   于是「我的文件 / 我的项目 / 概览统计 / 打包下载 / 发布到广场」全都只看得见默认那个 ——
//   他在 `~/视频工作流开发` 里做的两个文件夹，平台一个字都看不见。
//
//   讽刺的是**写的那一半早就承认多工作区**了：`server/instances.mjs` 里那句
//   「口径（他明确要的）：`workspace` 只是**默认工作区**，学生可以多建几个工作区 ——
//     建在 `~` 下的、建在 workspace 下的，**都持久**」。
//   容器也确实把 `<实例>/home` 挂进了 `/home/student`，所以那些文件**一直在磁盘上、一直在备份里**，
//   只是平台不去读。这个文件就是把「读」补齐。
//
// ⚠️ 翻译是本文件唯一容易错的地方，所以规则写死、只认三种形态（见 toHostDir）：
//     容器 /work            → <实例>/workspace
//     容器 /home/student/**  → <实例>/home/**
//     宿主 <实例>/**         → 原样（本机模式、以及迁移前的老登记）
//   其余一律**丢掉**：容器里还挂得进 `/opt/ai-platform/packages`（平台自己的代码）、
//   dsh 的只读树、`/tmp`……那些不是学生的东西，翻译成宿主路径等于把平台代码目录端给学生看。
import fs from "node:fs";
import path from "node:path";
import { WORKSPACE_IN_CONTAINER, HOME_IN_CONTAINER } from "./instances.mjs";

/** dsh 的一份工作区登记（顺序即侧栏顺序）*/
export function readWorkspaceRegistry(dshHome) {
  const file = path.join(dshHome, "storages", "workspace.json");
  let j;
  try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return []; }
  const ids = j?.global?.workspaceIds;
  const table = j?.tables?.workspaces;
  if (!Array.isArray(ids) || !table) return [];
  const out = [];
  for (const id of ids) {
    const rec = table[id];
    if (!rec || typeof rec.path !== "string" || !rec.path) continue;
    out.push({ id, path: rec.path, title: typeof rec.title === "string" && rec.title ? rec.title : path.basename(rec.path) });
  }
  return out;
}

/**
 * 一条 dsh 记的路径 → 宿主目录；翻译不了就返回 null（**宁可少一个，不可多一个**）。
 * @param {string} dshPath dsh 眼里的绝对路径（容器里建的 /work、/home/student/…）
 * @param {{instancesRoot:string, username:string}} ctx
 */
export function toHostDir(dshPath, { instancesRoot, username }) {
  const instRoot = path.resolve(path.join(instancesRoot, username));
  // 去掉末尾斜杠再比，但根目录 "/" 要留住（不然变成空串）
  let p = String(dshPath).replace(/\/+$/, "");
  if (!p) p = "/";
  // 最后一道闸：无论走哪条分支，结果必须**还在这个账号的实例目录里**。
  // 为什么要有它：这个函数读的是磁盘上的一个 JSON，里面写什么由不得平台 ——
  // `/home/student/../../..` 这种一旦被原样 join，翻译出来的就是宿主上的任意目录。
  const keep = (dir) => {
    const abs = path.resolve(dir);
    return abs === instRoot || abs.startsWith(instRoot + path.sep) ? abs : null;
  };
  const under = (base, rest) => keep(rest ? path.join(base, rest) : base);

  // ① 容器里的工作区挂载点
  if (p === WORKSPACE_IN_CONTAINER || p.startsWith(WORKSPACE_IN_CONTAINER + "/")) {
    return under(path.join(instRoot, "workspace"), p.slice(WORKSPACE_IN_CONTAINER.length + 1));
  }
  // ② 容器里的家目录（他就是在 `~/视频工作流开发` 建的）
  if (p === HOME_IN_CONTAINER || p.startsWith(HOME_IN_CONTAINER + "/")) {
    return under(path.join(instRoot, "home"), p.slice(HOME_IN_CONTAINER.length + 1));
  }
  // ③ 已经是宿主路径（本机 native 模式；容器模式下平台自己种的登记也是宿主路径）
  const abs = path.resolve(p);
  if (abs === instRoot || abs.startsWith(instRoot + path.sep)) return abs;
  // ④ 其他的不认识 —— 平台代码、dsh 只读树、/tmp……
  return null;
}

/**
 * 这个账号此刻**能读的**工作区列表；默认工作区永远排第一。
 *
 * @param {{dshHome:string, username:string, instancesRoot:string, primaryDir:string}} opts
 *   primaryDir = 平台认的那个默认工作区（`workspaceDirOf()` 的结果）
 * @returns {[{id:string, title:string, dir:string, primary:boolean, aliases:string[]}]}
 *   `id` 是给 URL 用的稳定标识：默认那个固定叫 `workspace`（老链接一个都不用改），
 *   其余用 dsh 的 uuid（唯一、不跟任何人的文件夹重名）。
 */
export function workspacesFor({ dshHome, username, instancesRoot, primaryDir }) {
  const out = [];
  const seen = new Set();
  // 用 realpath 归一：容器里的 /work 和宿主那条**是同一个文件夹**，必须合并成一条，
  // 否则界面上会出现两个内容一模一样的工作区（2026-09-27 踩过这个"同一目录两副面孔"的坑）。
  const keyOf = (dir) => {
    let r = dir;
    try { r = fs.realpathSync(dir); } catch { r = path.resolve(dir); }
    return process.platform === "win32" ? r.toLowerCase() : r;
  };
  const add = (w) => {
    const dir = path.resolve(w.dir);
    let isDir = false;
    try { isDir = fs.statSync(dir).isDirectory(); } catch { isDir = false; }
    // 登记了但盘上不存在 → 别列（列了就是点进去 404）。
    // ⚠️ 唯一的例外是**默认工作区**：账号刚建、目录还没生出来时它必然不在，
    //    但上传/保存都得有它落脚（上传自己会 mkdir），所以它永远在列表里。
    if (!isDir && !w.primary) return;
    const k = keyOf(dir);
    if (seen.has(k)) {                       // 同一个目录的第二个名字 → 记成别名，不新增一条
      const hit = out.find((x) => keyOf(x.dir) === k);
      if (hit && w.alias && !hit.aliases.includes(w.alias)) hit.aliases.push(w.alias);
      return;
    }
    seen.add(k);
    out.push({ id: w.id, title: w.title, dir, primary: Boolean(w.primary), aliases: w.alias ? [w.alias] : [] });
  };

  add({ id: "workspace", title: path.basename(primaryDir) || "workspace", dir: primaryDir, primary: true });
  for (const w of readWorkspaceRegistry(dshHome)) {
    const dir = toHostDir(w.path, { instancesRoot, username });
    if (!dir) continue;
    add({ id: w.id, title: w.title, dir, alias: w.id });
  }
  return out;
}

/**
 * 按 `ws` 参数挑一个工作区。**不给就默认那个** —— 所有老链接（不带 ws 的）行为完全不变。
 *
 * `ws` 接受三种写法（按顺序匹配）：
 *   ① 工作区 id（稳定，界面给的就是它）
 *   ② 别名（老链接里用过的那种）
 *   ③ **标题**（人看得懂的那个，如「视频工作流开发」）
 *
 * 为什么加 ③（2026-10-06）：MCP 的 publish_project 让学生填 ws 时，
 *   他手里只有「视频工作流开发」这种**标题**，id 是一串 uuid、他根本看不到。
 *   只认 id 的话，工具说明里写"填标题"就是骗人 —— 实测填标题回 "路径不合法"。
 *   标题在**同一个账号内**可能重名（他给两个工作区起同名是允许的），
 *   所以重名时**不猜**：返回 null，让调用方看到"不合法"而不是悄悄发错工作区。
 *   （宁可报错，也不能把作品发到另一个工作区去 —— 那是不可见的数据错乱。）
 *
 * @returns 找到的那个，或者 null（参数是伪造的/已经删掉的/标题有歧义）
 */
export function pickWorkspace(list, wsId) {
  const want = String(wsId ?? "").trim();
  if (!want) return list.find((w) => w.primary) ?? list[0] ?? null;
  const byId = list.find((w) => w.id === want || w.aliases.includes(want));
  if (byId) return byId;
  // 标题匹配：**只有唯一命中才算数**，重名直接判不合法（见上面的注释）
  const byTitle = list.filter((w) => String(w.title ?? "").trim() === want);
  return byTitle.length === 1 ? byTitle[0] : null;
}

/** 给界面看的一层（不含磁盘细节）*/
export function publicWorkspaces(list) {
  return list.map((w) => ({ id: w.id, title: w.title, primary: w.primary }));
}
