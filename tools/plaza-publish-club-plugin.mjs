/**
 * 把 club-plugin 的下载页 + zip 发到广场（一次发布 = 一个项目）。
 *
 * 为什么要有这个脚本：广场的「发布」只接受已登录用户的请求，而发版这件事是
 * 运维动作（跟着 zip 版本走），不该占一个学生的账号。所以直接在服务器上以
 * 管理员身份走 community.publishFromDir —— 和网页里点「发布」是同一条代码路径。
 *
 * ⚠️ 必须在**平台服务停着**的时候跑：db.json 是启动时读进内存的，
 *    服务开着时写盘会被它下一次保存覆盖。
 *
 * 用法（在服务器上）：
 *   node tools/plaza-publish-club-plugin.mjs /tmp/plaza-club                 # 新建
 *   node tools/plaza-publish-club-plugin.mjs /tmp/plaza-club p-xxxxx          # 发新版本
 *   node tools/plaza-publish-club-plugin.mjs /tmp/plaza-club "" /tmp/fakep    # 本地演练（不碰线上数据）
 */
import fs from "node:fs";
import path from "node:path";

const [dir, projectId, dataRootArg] = process.argv.slice(2);
if (!dir) {
  console.error("用法：node tools/plaza-publish-club-plugin.mjs <目录> [项目id] [数据根]");
  process.exit(2);
}
const APP = "/opt/ai-platform";
const DATA_ROOT = dataRootArg || APP;

const { createCommunity } = await import(path.join(APP, "server", "community.mjs"));
const { loadUsers } = await import(path.join(APP, "server", "auth.mjs"));

const users = loadUsers(path.join(DATA_ROOT, "data", "platform", "users.json"));
const admin = (users.users ?? []).find((u) => u.role === "admin");
if (!admin) throw new Error("找不到管理员账号");

const community = createCommunity({
  root: DATA_ROOT,
  workspaceDirOf: () => null,
  injectStorageShim: () => {},
  safeWorkspacePath: () => null,
  askAi: async () => "",
});

const card = community.publishFromDir(admin, {
  dir,
  projectId: projectId || undefined,
  title: "用平台账号登录 dsh（插件下载）",
  desc: "社团电脑装一次：同学用自己的平台账号登录，就能用平台的模型和工具；退出即作废。",
  note: "插件 0.2.1",
});

console.log(JSON.stringify(card, null, 2));
