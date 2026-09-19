// 初始化/更新一个平台账号：node server/init-user.mjs <用户名> <密码> [--role admin] [--port 3080]
//
// "账号 → 实例"的分配就写在这里：每个账号记着自己那台 dsh 的端口/工作区。
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hashPassword, loadUsers, saveUsers, findUser, publicUser } from "./auth.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const USERS_FILE = path.join(ROOT, "data", "platform", "users.json");

const args = process.argv.slice(2);
const [username, password] = args;
if (!username || !password) {
  console.error("用法: node server/init-user.mjs <用户名> <密码> [--role admin] [--port 3080] [--label 说明]");
  process.exit(1);
}
const arg = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : d; };
const role = arg("--role", "student");
const port = arg("--port", null);
const label = arg("--label", port ? "实例 :" + port : "未分配实例");

const data = loadUsers(USERS_FILE);
const existing = findUser(data, username);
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
saveUsers(USERS_FILE, data);

console.log((existing ? "已更新" : "已创建") + "账号:", JSON.stringify(publicUser(user), null, 1));
console.log("\n用户数:", data.users.length, "｜ 存储:", USERS_FILE);