/**
 * 长期 API 钥匙（2026-10-23 他要求：「自己生成一个 api，显式地放在一个界面……平台提供 api 地址」）。
 *
 * 和工作台那把 `platform.token` 的区别（别混用）：
 *   · `platform.token` —— 每台工作台一把，**关台就作废**，给工作台里的 AI 用；
 *   · 这里的 `pk_…`   —— 每人一把长期钥匙，**不随工作台开关失效**，给「你自己的程序」用；
 *     重新生成 = 旧的立刻失效；停用 = 删掉。
 *
 * 安全口径（写死，别放宽）：
 *   · 磁盘上只存 sha256，**不存明文**；明文只在生成那一刻回给浏览器一次，刷新就看不到了；
 *   · 一个人**只有一把**（重新生成就是轮换），不搞一坨 key 让人管不过来（他说「管理似乎不太需要」）；
 *   · 默认记账到**钥匙主人自己**；`billTo: "platform"` 只能由管理员在管理页打开
 *     （见 app.mjs 的 `/api/keys/billto`）——网关据此决定让不让它要求平台买单；
 *   · 这把钥匙**不携带角色**：它只等于"这个学生本人"，管理操作一律不认它
 *     （和 token-scope.mjs 的「平台 AI 改不了平台本身」同一条边界）。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const file = (root) => path.join(root, "data", "platform", "api-keys.json");
const hash = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const isPlatform = (v) => v === "platform";

function load(root) {
  try {
    const j = JSON.parse(fs.readFileSync(file(root), "utf8"));
    return j && typeof j === "object" ? j : {};
  } catch { return {}; }
}
function save(root, map) {
  fs.mkdirSync(path.dirname(file(root)), { recursive: true });
  const tmp = file(root) + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(map, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file(root));
}
function publicMeta(user, v) {
  return {
    user,
    prefix: String(v.prefix ?? ""),
    createdAt: v.createdAt ?? null,
    lastUsedAt: v.lastUsedAt ?? null,
    billTo: isPlatform(v.billTo) ? "platform" : "self",
  };
}

/** 所有人的钥匙（只有管理员用得到；**不含 hash**） */
export function listApiKeys(root) {
  const m = load(root);
  return Object.entries(m)
    .filter(([, v]) => v && v.hash)
    .map(([u, v]) => publicMeta(u, v))
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

/** 某个人的钥匙元信息（不含 hash）；没有 → null */
export function getApiKey(root, user) {
  const v = load(root)[user];
  return v && v.hash ? publicMeta(user, v) : null;
}

/**
 * 生成 / 轮换。**旧钥匙立刻失效**（不保留上一代）——
 * 这里故意不像 platform.token 那样留 prevHash：长期钥匙轮换就该是"旧的不再能用"。
 * 如果哪天要"平滑轮换"，先想清楚"旧钥匙还能用多久"这个窗口谁来定。
 * @returns {{token:string, meta:object}} token 只在这一刻存在
 */
export function createApiKey(root, user, { billTo } = {}) {
  const token = "pk_" + crypto.randomBytes(24).toString("base64url");
  const m = load(root);
  const prev = m[user];
  m[user] = {
    hash: hash(token),
    prefix: token.slice(0, 10),          // 给界面显示：pk_abc1234…
    createdAt: Date.now(),
    lastUsedAt: null,
    // 轮换时**保留**原来的计费归属（管理员开过平台账的，不会因为换一把就掉回自己）
    billTo: isPlatform(billTo) ? "platform" : (isPlatform(prev?.billTo) ? "platform" : "self"),
  };
  save(root, m);
  return { token, meta: publicMeta(user, m[user]) };
}

/** 停用：删掉整条。返回之前有没有 */
export function revokeApiKey(root, user) {
  const m = load(root);
  const had = Boolean(m[user]);
  if (had) { delete m[user]; save(root, m); }
  return had;
}

/** 管理员改计费归属；没有钥匙 → null（页面据此提示"他还没生成"）*/
export function setApiKeyBillTo(root, user, billTo) {
  const m = load(root);
  if (!m[user]?.hash) return null;
  m[user].billTo = isPlatform(billTo) ? "platform" : "self";
  save(root, m);
  return publicMeta(user, m[user]);
}

/** lastUsedAt 每分钟最多写一次：别让每次请求都改一遍文件 */
const touched = new Map();
function touch(root, user) {
  const now = Date.now();
  if ((touched.get(user) ?? 0) > now - 60000) return;
  touched.set(user, now);
  try {
    const m = load(root);
    if (m[user]?.hash) { m[user].lastUsedAt = now; save(root, m); }
  } catch { /* 记不上不影响这次请求 */ }
}

/**
 * 按明文钥匙找主人（网关鉴权用）。
 * @returns {{user:string, billTo:"self"|"platform"}|null}
 */
export function userByApiKey(root, token) {
  const t = String(token ?? "").trim();
  if (!t.startsWith("pk_")) return null;
  const h = hash(t);
  const m = load(root);
  for (const [user, v] of Object.entries(m)) {
    if (!v?.hash) continue;
    const a = Buffer.from(String(v.hash), "utf8");
    const b = Buffer.from(h, "utf8");
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) {
      touch(root, user);
      return { user, billTo: isPlatform(v.billTo) ? "platform" : "self" };
    }
  }
  return null;
}
