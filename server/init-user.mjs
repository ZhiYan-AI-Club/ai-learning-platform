// 初始化/更新一个平台账号：node server/init-user.mjs <用户名> <密码> [--role admin] [--port 3080]
//
// "账号 → 实例"的分配就写在这里：每个账号记着自己那台 dsh 的端口/工作区。
//
// ⚠️ 给「忘了密码」的情况用：**必须带 --only-password**。
//    不带的话走的是下面的"重建整条记录"分支，会把 role 回落成 student、
//    把 instance 整个重建（丢掉 workspaceDir）—— 等于改完密码就把管理员权限改没了。
//    刻意没把这个分支设成默认：改默认行为会静默改变语义（工程铁律：默认值翻转最危险）。
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hashPassword, loadUsers, saveUsers, findUser, publicUser } from "./auth.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const USERS_FILE = path.join(ROOT, "data", "platform", "users.json");

const args = process.argv.slice(2);
const [username, password] = args;
if (!username || !password) {
  console.error("用法: node server/init-user.mjs <用户名> <密码> [--role admin] [--port 3080] [--label 说明]");
  console.error("忘记密码时: node server/init-user.mjs <用户名> <新密码> --only-password");
  process.exit(1);
}
// 只看密码，其余字段一概不动（这是唯一安全的重置方式）
const onlyPassword = args.includes("--only-password");
// 只看会改什么、不落盘 —— 用来先确认有没有选错人
const dryRun = args.includes("--dry-run");
const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d; };
const role = arg("--role", "student");
const port = arg("--port", null);
const label = arg("--label", port ? "实例 :" + port : "未分配实例");

const data = loadUsers(USERS_FILE);
const existing = findUser(data, username);

// 分支一：只改密码。别的字段一个都不碰 —— 尤其是 role 和 instance.workspaceDir。
if (existing && onlyPassword) {
  const before = publicUser(existing);
  existing.passwordHash = hashPassword(password);
  const after = publicUser(existing);
  const drifted = Object.keys(after).filter(
    (k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]));
  console.log("账号:", username, "｜", roleLabel(before));
  console.log("密码外的字段有无变化:", drifted.length === 0 ? "无 ✅" : "有 ❌ " + drifted.join(","));
  console.log("保持原样的字段:", Object.keys(after).join(", "), "｜ instance:", JSON.stringify(after.instance));
  if (drifted.length) { console.error("\n拒绝写入：只改密码模式却动了别的字段，脚本有问题。"); process.exit(3); }
  if (dryRun) { console.log("\n--dry-run：没有写入。去掉 --dry-run 才真的改。"); process.exit(0); }
  saveUsers(USERS_FILE, data);
  console.log("\n✅ 密码已重置，权限与实例绑定保持不变。存储:", USERS_FILE);
  process.exit(0);
}

function roleLabel(u) { return (u.role ?? "student") === "admin" ? "管理员" : "学生"; }

if (existing && existing.role === "admin" && !["--role"].some((f) => args.includes(f))) {
  console.error("⚠️ 你在重建一个管理员账号，但没给 --role admin —— role 会掉回 student。");
  console.error("   只是忘了密码的话，改用: node server/init-user.mjs " + username + " <新密码> --only-password");
  process.exit(2);
}

const user = {
  username,
  displayName: arg("--name", username),
  role,
  passwordHash: hashPassword(password),
  createdAt: existing?.createdAt ?? new Date().toISOString(),
  instance: {
    kind: port ? "external" : "managed",
    label,
    status: port ? "running" : "none",
    ...(port ? { port: Number(port), cwd: arg("--cwd", ROOT) } : {}),
    // 指定"用电脑上哪个文件夹当工作区"；不指定就用默认的 data/instances/<账号>/workspace
    ...(arg("--workspace", null) ? { workspaceDir: path.resolve(arg("--workspace", null)) } : {}),
  },
};
if (existing) Object.assign(existing, user);
else data.users.push(user);
if (dryRun) {
  console.log("--dry-run：没有写入。改动预览:", JSON.stringify(publicUser(user), null, 1));
  process.exit(0);
}
saveUsers(USERS_FILE, data);

console.log((existing ? "已更新" : "已创建") + "账号:", JSON.stringify(publicUser(user), null, 1));
console.log("\n用户数:", data.users.length, "｜ 存储:", USERS_FILE);