// 邀请码：注册要凭码。
// 为什么不是开放注册：服务器内存和 AI 费用都有限，陌生人乱注册会把资源吃光。
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const EMPTY = { version: 1, codes: [] };

export function loadInvites(file) {
  if (!fs.existsSync(file)) return structuredClone(EMPTY);
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return structuredClone(EMPTY); }
}

export function saveInvites(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
}

/** 生成一个好念、好抄的码：XXXX-XXXX（去掉了 0/O/1/I 这些容易看混的字符）*/
export function newCode() {
  const AB = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const pick = (n) => Array.from({ length: n }, () => AB[crypto.randomInt(AB.length)]).join("");
  return pick(4) + "-" + pick(4);
}

export function findInvite(data, code) {
  const c = String(code ?? "").trim().toUpperCase();
  if (!c) return null;
  return data.codes.find((x) => String(x.code).toUpperCase() === c) ?? null;
}

/** 用一个邀请码（校验 + 标记占用）。返回 { ok, reason } */
export function consumeInvite(file, code, username) {
  const data = loadInvites(file);
  const inv = findInvite(data, code);
  if (!inv) return { ok: false, reason: "邀请码不对" };
  if (inv.usedBy) return { ok: false, reason: "这个邀请码已经用过了" };
  inv.usedBy = username;
  inv.usedAt = new Date().toISOString();
  saveInvites(file, data);
  return { ok: true };
}
