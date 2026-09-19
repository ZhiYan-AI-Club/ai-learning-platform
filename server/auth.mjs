// 账号系统：零依赖（node 内置 crypto）。
//
// 三件事：密码哈希（scrypt）、会话签名（HMAC）、用户与"账号→实例"映射的存储。
// 所有敏感文件都落在 data/platform/（已 gitignore，绝不进仓库）。
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return "scrypt$" + SCRYPT.N + "$" + salt.toString("hex") + "$" + key.toString("hex");
}

export function verifyPassword(password, stored) {
  try {
    const [tag, N, saltHex, keyHex] = String(stored).split("$");
    if (tag !== "scrypt") return false;
    const salt = Buffer.from(saltHex, "hex");
    const want = Buffer.from(keyHex, "hex");
    const got = crypto.scryptSync(password, salt, want.length, { N: Number(N), r: SCRYPT.r, p: SCRYPT.p });
    return crypto.timingSafeEqual(got, want);
  } catch { return false; }
}

/** 会话签名：payload.signature，payload 里带用户名与过期时间 */
export function signSession(data, secret) {
  const body = Buffer.from(JSON.stringify(data), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  return body + "." + sig;
}

export function verifySession(token, secret) {
  if (!token || !token.includes(".")) return null;
  const [body, sig] = token.split(".");
  const want = crypto.createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig ?? "");
  const b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!data.exp || data.exp < Date.now()) return null;
    return data;
  } catch { return null; }
}

/** 平台签名密钥：首次运行生成，之后固定（重启不失效）*/
export function ensureSecret(file) {
  if (fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim();
  const secret = crypto.randomBytes(32).toString("base64url");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, secret + "\n", { mode: 0o600 });
  return secret;
}

const EMPTY = { version: 1, users: [] };

export function loadUsers(file) {
  if (!fs.existsSync(file)) return structuredClone(EMPTY);
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return structuredClone(EMPTY); }
}

export function saveUsers(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
}

export function findUser(data, username) {
  return data.users.find((u) => u.username === username);
}

/** 对外暴露的用户视图：绝不带 passwordHash */
export function publicUser(u) {
  if (!u) return null;
  const { passwordHash, ...rest } = u;
  return rest;
}