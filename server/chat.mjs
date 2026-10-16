/**
 * 聊天室：大厅 + 小组（2026-10-05 加）。
 *
 * 他的原话：「加一个聊天室吧，小功能，然后还可以私聊，小组聊」→ 后来「先不要私聊吧」
 * → 「@功能也可以加一下，搞得酷炫一点」→ 「小组肯定是开发仓库的一组才可以，
 *    大厅 at 除了管理员之外不能 at 所有人」。
 *
 * 所以只有两种频道（**没有私聊** —— 那类"管理员能不能看"的原则问题直接不存在了）：
 *   · `public`           大厅：所有登录用户都能看、都能说
 *   · `group:<repoId>`   小组：**只有那个开发仓库的 members** 能看能说
 *
 * ── 设计上的几个取舍（改之前先读）────────────────────────────────────────
 * ① **一频道一个文件**（data/chat/<频道id>.json）：
 *    小组频道天然隔离（不是组员连文件都读不到），删群 = 删文件，不会串。
 * ② **不做 WebSocket，用增量轮询**：全平台只有 7 个账号，
 *    3 秒拉一次增量（after=<最后一条的时间戳>）完全够；WebSocket 要多一套连接管理、
 *    断线重连（今天刚被"重连卡"折腾过），性价比不划算。
 * ③ **频道 id 必须白名单校验**：只认 "public" 和 "group:<**已存在**的仓库id>"。
 *    否则有人塞 `../../data/platform/users` 就能读别人的东西（路径穿越）。
 * ④ **@ 的权限**：大厅里 @全体（@all/@所有人）**只有管理员能用**（他明确要求）；
 *    小组里 @ 只能 @ 组员；每次最多 @ 5 个，防止刷通知。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pushNotify } from "./notify.mjs";

const MAX_ITEMS = 500;          // 每个频道最多留 500 条，旧的丢掉
const MAX_TEXT = 1000;          // 单条最长 1000 字
const RATE_WINDOW = 10000;      // 限流窗口 10 秒
const RATE_MAX = 8;             // 10 秒内最多 8 条（够正常聊天，挡得住刷屏）
const MAX_MENTION = 5;          // 一条里最多 @ 几个人

const chatDir = (root) => path.join(root, "data", "chat");
const fileOf = (root, ch) => path.join(chatDir(root), ch.replace(/[^a-zA-Z0-9_-]/g, "_") + ".json");

/** 读一个频道（不存在就是空的） */
function load(root, ch) {
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(root, ch), "utf8"));
    return Array.isArray(j.items) ? j.items : [];
  } catch { return []; }
}

function save(root, ch, items) {
  fs.mkdirSync(chatDir(root), { recursive: true });
  const f = fileOf(root, ch);
  // 先写临时文件再改名：轮询在同时读，直接覆盖会读到写了一半的 JSON
  const tmp = f + ".tmp" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, items: items.slice(-MAX_ITEMS) }, null, 2));
  fs.renameSync(tmp, f);
}

/**
 * 解析频道 id → 一个"我能不能进"的判断。
 * @returns {{ ok: true, ch: string, kind: "public"|"group", repo?: object } | { ok: false, why: string }}
 *
 * ⚠️ 这里是**唯一**的频道入口。任何新玩法（比如将来的私聊）都必须走这里，
 *    别在别处自己拼频道名 —— 路径穿越就是这么来的。
 */
export function resolveChannel(root, ch, user, { reposOf } = {}) {
  const s = String(ch ?? "");
  if (s === "public") return { ok: true, ch: "public", kind: "public" };
  const m = /^group:([a-zA-Z0-9_-]{1,40})$/.exec(s);
  if (!m) return { ok: false, why: "没有这个频道" };
  const repos = reposOf ? reposOf(root) : [];
  const repo = repos.find((r) => r.id === m[1]);
  if (!repo) return { ok: false, why: "这个小组不在了" };
  // 组员才能进 —— 这是整个聊天室最要紧的一条权限
  const isMember = (repo.members ?? []).some((x) => x.user === user);
  if (!isMember) return { ok: false, why: "这是「" + repo.name + "」小组的频道，你不是组员" };
  return { ok: true, ch: "group:" + repo.id, kind: "group", repo };
}

/** 我能进的频道列表（大厅 + 我参与的仓库） */
export function channelsFor(root, user, { reposOf, isAdmin } = {}) {
  const out = [{ ch: "public", kind: "public", name: "大厅", note: "所有人都在这里" }];
  const repos = reposOf ? reposOf(root) : [];
  for (const r of repos) {
    if (!(r.members ?? []).some((x) => x.user === user)) continue;
    out.push({ ch: "group:" + r.id, kind: "group", name: r.name,
      note: "开发小组 · " + (r.members ?? []).length + " 人" });
  }
  return out;
}

/** 每个频道最后一条的时间（给"未读"用） */
export function lastAt(root, ch) {
  const items = load(root, ch);
  return items.length ? items[items.length - 1].at : 0;
}

/**
 * 取消息：after 给时间戳就只回「那之后」的（轮询增量）。
 *
 * ⚠️ 用 at > after - 1 而不是 at > after（2026-10-05 修的真 bug）：
 *   两条消息可能落在**同一毫秒**（一个人快速连发、或两个人同时发）。
 *   严格大于时，第二条会被判成「不新」，于是**永远拉不到** ——
 *   要等下一次有人说话才被带出来。
 *   这是自测（test-chat）偶发红了一次才发现的：看着像测试不稳定，其实是真丢消息。
 *   容差 1ms 会重复拉到同毫秒的那条，所以**调用方必须按 id 去重**（前端已经这么做）。
 */
export function messages(root, ch, { after = 0, limit = 200 } = {}) {
  const items = load(root, ch);
  const from = items.filter((x) => x.at > after - 1);
  return from.slice(-limit);
}

/**
 * @ 谁 —— 从文本里抠出 @名字。
 * ⚠️ 只**返回文本里出现的**，**是否真的推通知由调用方按权限再判一次** ——
 *    别在这里就把通知发了（这里不知道频道成员，容易 @ 到不该 @ 的人）。
 */
export function parseMentions(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/@([a-zA-Z0-9_]{2,20})/g)) out.add(m[1]);
  if (/@(all|所有人|全体)/.test(text)) out.add("__all__");
  return [...out];
}

/**
 * 发一条。
 * @returns {{ ok: true, item, sent: string[] } | { ok: false, code: number, why: string }}
 */
export function send(root, { ch, kind, repo }, user, text, { reposOf, isAdmin, nameOf, allUsers } = {}) {
  const t = String(text ?? "").trim().slice(0, MAX_TEXT);
  if (!t) return { ok: false, code: 400, why: "说点什么吧" };

  const items = load(root, ch);
  // 限流：看这个人最近 RATE_WINDOW 内发了几条
  const now = Date.now();
  const recent = items.filter((x) => x.from === user && now - x.at < RATE_WINDOW).length;
  if (recent >= RATE_MAX) return { ok: false, code: 429, why: "慢一点，10 秒内最多 " + RATE_MAX + " 条" };

  const item = {
    id: "c-" + crypto.randomBytes(4).toString("hex"),
    from: user,
    name: String(nameOf ? nameOf(user) : user).slice(0, 30),
    text: t,
    at: now,
  };

  // ── @ 的权限（他明确要求的那条）──────────────────────────────────────
  // 大厅里 @全体 只有管理员能用；不是管理员就**把 @全体 当作普通文字**（不报错、
  // 也不推通知）—— 报错会让人以为"发不出去"，其实他只是想 @ 某个人。
  const mentions = parseMentions(t);
  const targets = [];
  const members = kind === "group" ? (repo.members ?? []).map((x) => x.user) : null;
  for (const who of mentions) {
    if (who === "__all__") {
      if (isAdmin) targets.push("__all__");
      continue;                       // 非管理员：静默忽略，不推通知
    }
    if (who === user) continue;       // @ 自己没意义
    if (members && !members.includes(who)) continue;   // 小组里只能 @ 组员
    targets.push(who);
    if (targets.length >= MAX_MENTION) break;          // 一次 @ 太多会被当刷屏
  }
  if (targets.length) item.mentions = targets;

  items.push(item);
  save(root, ch, items);

  // 推通知：@ 到的人才收得到（这是"高亮 + 通知"里的通知那一半）
  const sent = [];
  try {
    if (targets.includes("__all__")) {
      // @全体：只推给**能看到这个频道**的人。
      //   小组 → 组员；大厅 → 所有账号（走 allUsers 回调拿，不在这里猜）。
      // ⚠️ 2026-10-05 自测抓到的自己的 bug：原来大厅分支写的是 `reposOf ? null : null`
      //    —— 恒为 null，于是"管理员 @全体"**一个人都推不到**，却照样返回成功。
      //    这种"看着成功、实际什么都没做"的写法最难查，所以宁可在拿不到名单时**不推也不假装推**。
      const all = kind === "group"
        ? (repo.members ?? []).map((x) => x.user)
        : (typeof allUsers === "function" ? allUsers() : []);
      for (const u of all) { if (u && u !== user) { pushNotify(root, u, notifyOf(user, item, ch)); sent.push(u); } }
    } else {
      for (const u of targets) { pushNotify(root, u, notifyOf(user, item, ch)); sent.push(u); }
    }
  } catch (e) { /* 通知失败不该让消息发不出去 */ }

  return { ok: true, item, sent };
}

function notifyOf(from, item, ch) {
  return {
    type: "chat-mention",
    title: item.name + " 在聊天室 @ 了你",
    body: item.text.slice(0, 120),
    data: { ch, href: "/chat.html?ch=" + encodeURIComponent(ch) },
  };
}

/** 管理员删一条（大厅里公开说的话，删不涉及"偷看"） */
export function remove(root, ch, id) {
  const items = load(root, ch);
  const next = items.filter((x) => x.id !== id);
  if (next.length === items.length) return false;
  save(root, ch, next);
  return true;
}
