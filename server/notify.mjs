/**
 * 平台消息通知（每人一份）—— 2026-09-29 加。
 *
 * 为什么要它：项目（开发中心里的仓库）现在要"组长邀请组员、组员同意才进得来"，
 * 邀请得有地方落地 —— 就是这里。以后"任务中心提醒、被评论、被点赞"也都走这一套。
 *
 * 形态：
 *   · 每人一个文件：data/notify/<账号>.json（只存平台自己产生的通知，不存任何密钥）
 *   · 一条通知：{ id, at, type, title, body, data, read }
 *   · 接口：GET /api/notifications；POST /api/notifications/read
 *
 * 隐私：只能看/改**自己的** —— 接口层按登录账号取文件，别人看不到。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const MAX_ITEMS = 100;                      // 每人最多留 100 条，旧的丢掉
const USER_RE = /^[a-zA-Z0-9_]{2,20}$/;      // 账号名与 auth.mjs 一致

const fileOf = (root, user) => path.join(root, "data", "notify", user + ".json");

export function listNotify(root, user) {
  if (!USER_RE.test(String(user ?? ""))) return { items: [], unread: 0 };
  try {
    const j = JSON.parse(fs.readFileSync(fileOf(root, user), "utf8"));
    const items = Array.isArray(j.items) ? j.items : [];
    return { items, unread: items.filter((x) => !x.read).length };
  } catch { return { items: [], unread: 0 }; }
}

function save(root, user, items) {
  fs.mkdirSync(path.dirname(fileOf(root, user)), { recursive: true });
  fs.writeFileSync(fileOf(root, user), JSON.stringify({ version: 1, items: items.slice(0, MAX_ITEMS) }, null, 2));
}

/** 给某人推一条通知（返回这条通知，方便调用方把 id 记在别处） */
export function pushNotify(root, to, { type, title, body = "", data = null }) {
  if (!USER_RE.test(String(to ?? ""))) return null;
  const item = {
    id: "n-" + crypto.randomBytes(4).toString("hex"),
    at: Date.now(),
    type: String(type || "info"),
    title: String(title || "").slice(0, 80),
    body: String(body || "").slice(0, 300),
    data: data && typeof data === "object" ? data : null,
    read: false,
  };
  const { items } = listNotify(root, to);
  items.unshift(item);
  save(root, to, items);
  return item;
}

/**
 * 标记已读：给 id 就标那条，`all:true` 全标。
 *
 * `drop: true`（2026-10-06 加）—— **看过就从列表里去掉**（他要的"点过就删掉"）。
 * 只清"看完就没用"的（回复、被移出项目、@ 提及…）；
 * **带动作按钮的邀请必须留下** —— 删了按钮就没了，组员永远进不来。
 */
export function markRead(root, user, { id = null, all = false, drop = false } = {}) {
  const { items } = listNotify(root, user);
  let n = 0;
  const kept = [];
  for (const it of items) {
    const hit = all || it.id === id;
    if (!hit) { kept.push(it); continue; }
    if (!it.read) n++;
    it.read = true;
    if (!drop || shouldKeep(it)) kept.push(it);      // drop 模式下：看完就丢，除邀请
  }
  save(root, user, kept);
  return n;
}

/**
 * 这条通知"看完之后还得留着"吗？
 *  · 项目邀请：上面挂着「同意/拒绝」，删了这一组按钮就没了 → 必须留（他 2026-10-06 拍板）
 *  · 其余：一律删（工单对话另有历史，删通知不丢内容）
 */
function shouldKeep(it) {
  return it.type === "project-invite" || it.type === "invite";
}

/** 把带某个 data 字段的通知标已读（比如邀请被处理后，顺手把它标记掉） */
export function markReadByData(root, user, key, value) {
  const { items } = listNotify(root, user);
  for (const it of items) if (it.data && it.data[key] === value) it.read = true;
  save(root, user, items);
}

/**
 * 处理完的邀请**从列表里消失**（2026-10-06 加）：同意/拒绝之后不留痕迹 ——
 * 它已经变成"你加入了某项目"，堆在消息里没有意义。
 * ⚠️ 和 markReadByData 的区别：那个只标已读（东西还在），这个真删。
 */
export function dropByData(root, user, key, value) {
  const { items } = listNotify(root, user);
  const kept = items.filter((it) => !(it.data && it.data[key] === value));
  save(root, user, kept);
  return items.length - kept.length;
}

/**
 * 通知接口。
 * @returns {Promise<boolean>} 处理了没有
 */
export async function handleNotifyApi(root, req, res, url, me, { json, readBody }) {
  // ⚠️⚠️ 必须返回 true（2026-11-08 查到根因）：`json()` 自己返回 undefined，
  //   `return json(...)` 就让 app.mjs 以为"这个请求没人管"，继续往下走它自己的 404 ——
  //   那时响应已经发过，再 writeHead 一次就抛 "Cannot write headers after they are sent to the client"，
  //   外层 catch 只能记成「路由已经回过响应之后又抛错」。线上刷了 **17636 条**，全是这个：
  //   铃铛每次轮询 /api/notifications 都要白抛一次（客户端拿到的是先发出去的那份 200，所以没人发现）。
  //   和 community.mjs 里 `done()` 的注释是同一个坑，那边当年就是这么修的。
  const done = (code, body) => { json(res, code, body); return true; };
  if (url.pathname === "/api/notifications" && req.method === "GET") {
    const { items, unread } = listNotify(root, me.username);
    return done(200, { items, unread });
  }
  if (url.pathname === "/api/notifications/read" && req.method === "POST") {
    let body = {}; try { body = JSON.parse((await readBody(req)) || "{}"); } catch {}
    // drop：看完就删（他要的"点一次永久消失"）。默认 false，老调用方行为不变。
    const n = markRead(root, me.username, {
      id: body.id ? String(body.id) : null,
      all: body.all === true,
      drop: body.drop === true,
    });
    const { unread } = listNotify(root, me.username);
    return done(200, { ok: true, changed: n, unread });
  }
  if (url.pathname !== "/api/notifications" && !url.pathname.startsWith("/api/notifications/")) return false;
  return done(404, { error: "没有这个通知接口" });
}
