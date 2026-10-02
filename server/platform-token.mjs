/**
 * 工作台里的 AI 用的「平台钥匙」。
 *
 * 为什么需要它：平台的登录态住在**浏览器 cookie** 里，而 AI 活在**实例进程**里，两者之间
 * 没有任何凭据通道 —— 所以 AI 调上传/发布接口一律 401（学生原话："我都用 AI 了还能没有登录态？"）。
 *
 * 形态（刻意做成"可撤销 + 限定身份 + 随实例回收"）：
 *   · 起实例时生成一把随机令牌，**明文只写进那台实例的 DSH_HOME**（platform.token，0600）
 *   · 平台只存 sha256(令牌) → 账号，磁盘上不留明文
 *   · 语义等于"这个学生的身份"，但能做的事仍然受工作区边界限制（越界检查一条不少）
 *   · 手动关台 / 管理员关台 / 闲置回收 → **立刻删除**（和自带模型钥匙同一套生命周期）
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const file = (root) => path.join(root, "data", "platform", "tokens.json");
const hash = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
function load(root) { try { return JSON.parse(fs.readFileSync(file(root), "utf8")); } catch { return {}; } }
function save(root, map) {
  fs.mkdirSync(path.dirname(file(root)), { recursive: true });
  fs.writeFileSync(file(root), JSON.stringify(map, null, 2), { mode: 0o600 });
}

/** 给这台实例发一把钥匙；返回钥匙文件名（写不进就算了，不该拦住起工作台）*/
export function issueToken(root, username, dshHome) {
  try {
    const token = crypto.randomBytes(24).toString("base64url");
    const map = load(root);
    // 保留**上一代**哈希：轮换钥匙时，正在跑的那台工作台手里还是旧钥匙 ——
    // 不认它的话，学生的 AI 会突然报「API 密钥无效」（2026-09-26 真把他打死了）。
    // 关台时 revokeToken 会把整条记录删掉，所以旧钥匙不会一直有效。
    map[username] = { hash: hash(token), prevHash: map[username]?.hash ?? null, at: Date.now() };
    save(root, map);
    fs.mkdirSync(dshHome, { recursive: true });
    const f = path.join(dshHome, "platform.token");
    fs.writeFileSync(f, token + "\n", { mode: 0o600 });
    try { fs.chownSync(f, 999, 988); } catch {}      // 容器里是 uid 999，属主要对齐
    return f;
  } catch { return null; }
}

/** 关台就收回：删文件 + 删哈希 */
export function revokeToken(root, username, dshHome) {
  try {
    // 无条件删：以前写成 `if (map[username])`，一旦 load 出问题（读到坏 JSON 就返回 {}）
    // 就会跳过 save → 哈希留在盘上 → **关台后旧钥匙还能用**（2026-09-26 实测踩到）
    const map = load(root);
    delete map[username];
    save(root, map);
  } catch {}
  try { fs.rmSync(path.join(dshHome, "platform.token"), { force: true }); } catch {}
}

/** 按**明文令牌**直接查账号（返回用户名或 null）—— Git 的 Basic 密码那一路用它 */
export function userByToken(root, token) {
  const t = String(token ?? "").trim();
  if (!t) return null;
  const h = hash(t);
  const map = load(root);
  for (const [u, v] of Object.entries(map)) if (v && (v.hash === h || v.prevHash === h)) return u;
  return null;
}

/** 从 Authorization: Bearer <令牌> 解析出账号（解析不到返回 null）*/
export function userFromToken(root, req) {
  const m = /^Bearer\s+(.+)$/i.exec(String(req.headers.authorization ?? ""));
  if (!m) return null;
  return userByToken(root, m[1]);
}

/**
 * 需要"一把能用的钥匙"时用它，不要直接 issueToken。
 * 为什么：issueToken 会**轮换**；如果那台工作台正在跑，轮换会让它手里的旧钥匙立刻失效。
 * 这里先看实例目录里那把还能不能用，能用就原样返回，绝不轮换。
 */
export function ensureToken(root, username, dshHome) {
  const f = path.join(dshHome, "platform.token");
  try {
    const t = fs.readFileSync(f, "utf8").trim();
    const v = load(root)[username];
    if (t && v && (v.hash === hash(t) || v.prevHash === hash(t))) return f;
  } catch {}
  return issueToken(root, username, dshHome);
}

/**
 * 把一把已经发出、但被轮换掉的钥匙**收回成上一代**（救活正在跑的工作台用）。
 * 场景：实例里存着旧钥匙 → 后来又签发过新钥匙 → 旧钥匙连网关都是 401。
 */
export function adoptPrevToken(root, username, token) {
  const map = load(root);
  if (!map[username]) return false;
  map[username].prevHash = hash(String(token).trim());
  save(root, map);
  return true;
}
