/**
 * 「实验 key 的白名单」—— 管理员在管理页勾"谁能用哪条实验通道"，存在这一份文件里。
 *
 * 为什么要有这个模块（2026-11-01 他要求）：
 *   实验通道 gpt-luna（GPT-6 Luna）烧的是**自己花钱买的 OpenAI key**（走 Val Town 中转，
 *   绕地区限制、随时可能被封），所以只对指定账号开放。原来名单是**写死在两处代码里**的：
 *     · server/llm-gateway.mjs 的通道 allowUsers —— 决定"调不调得到"；
 *     · server/app.mjs 的 EXPERIMENTAL_MODELS —— 决定"工作台下拉里看不看得见"。
 *   他原话：「在管理页加一个实验 key 的白名单……我能在管理页选择让谁用」。
 *   于是名单从代码搬到 data/platform/experiment-whitelist.json，两处都读这一份 ——
 *   **加人/减人只改一个地方，改完立刻生效，不用发版、不用重启**。
 *
 * 数据形状（文件不存在 = 用代码里那条通道的 allowUsers 当出厂默认，见下）：
 *   { "note": "...", "channels": { "gpt-luna": ["again", "tanglai"] } }
 *
 * ⚠️ 语义（想清楚了再改，这条最容易翻车）：
 *   · 文件里有这个通道、数组是空的 [] → **谁都没有**（等于关掉这条实验通道），
 *     不是"没有限制" —— 空名单绝不能被当成"全员可用"（那是把自费 key 送给全班）。
 *   · 文件里没有这个通道 → 用代码里通道的 allowUsers（出厂默认）。这样第一次上线、
 *     文件还没落地时，行为和不改之前**一字不差**。
 *   · 只有 `experiment: true` 的通道走这套；普通通道的 allowUsers 不受影响。
 *
 * 为什么名单**只在这里一份**：以前两处写死，改一处忘另一处，症状是"看得见但一点就报错"
 * 或"根本看不见"——都是学生先踩到、我们再发现。现在网关加载池子时就把名单合并进去
 * （见 llm-gateway.mjs 的 applyWhitelist），所有读 channel.allowUsers 的地方自动一致。
 */
import fs from "node:fs";
import path from "node:path";

/** 白名单文件的位置（和 users.json / quotas.json 同一层） */
export function whitelistFile(root) {
  return path.join(root, "data", "platform", "experiment-whitelist.json");
}

/** 给某个账号看/用的实验通道里的「额外模型项」——名字和输入模态都写在这里，两处共用一份 */
export function experimentModel(channel) {
  return {
    // dsh 里填的模型 id：用网关的路线名（pool-luna），不用 ch:gpt-luna ——
    // 后者带冒号要赌 dsh 不拆（见 llm-gateway.mjs 里 pool-luna 那段说明）。
    id: channel.dshModel || "ch:" + channel.id,
    name: channel.dshName || ("实验：" + channel.label),
    input: "[text]",                      // 这条上游没实测看图 → 不声明（宁可少声明）
  };
}

// 文件读得很频繁（网关每个请求都要名单），所以按 mtime 缓存一份；
// 管理员一保存 → mtime 变 → 下一次请求就是新名单（不用重启）。
const cache = new Map();   // file → { mtime, data }

/** 读全部白名单：{ 通道 id: [账号...] }。文件不存在/坏了 → 空对象（= 全用代码里的默认） */
export function loadWhitelist(root) {
  const f = whitelistFile(root);
  let mtime = 0;
  try { mtime = fs.statSync(f).mtimeMs; } catch { return {}; }
  const hit = cache.get(f);
  if (hit && hit.mtime === mtime) return hit.data;
  let data = {};
  try {
    const j = JSON.parse(fs.readFileSync(f, "utf8"));
    const c = j && j.channels;
    if (c && typeof c === "object" && !Array.isArray(c)) {
      for (const [id, list] of Object.entries(c)) {
        if (Array.isArray(list)) data[id] = list.map((x) => String(x)).filter(Boolean);
      }
    }
  } catch { data = {}; }   // 坏文件也当"没配"：绝不能因为读不到就把自费 key 对外开放
  cache.set(f, { mtime, data });
  return data;
}

/** 写全部白名单（原子写：先写临时文件再 rename，半截文件不会把名单读坏） */
export function saveWhitelist(root, map) {
  const f = whitelistFile(root);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = f + ".tmp-" + process.pid;
  const channels = {};
  for (const [id, list] of Object.entries(map || {})) channels[id] = [...new Set((list || []).map(String))].sort();
  fs.writeFileSync(tmp, JSON.stringify({
    note: "实验 key 的白名单（管理页「模型与额度」里勾选）。改完立刻生效，不用重启平台。",
    channels,
  }, null, 2) + "\n");
  fs.renameSync(tmp, f);
  cache.delete(f);   // 自己的写不靠 mtime（同一毫秒内写两次会读到旧的）
  return channels;
}

/**
 * 某条实验通道**现在**对谁开放。
 * @returns {string[]|null} null = 这条通道不限人（不是实验通道，别拿它当"没人"）
 */
export function allowUsersOf(root, channel) {
  const id = channel && channel.id;
  if (!id) return null;
  const map = loadWhitelist(root);
  if (Object.prototype.hasOwnProperty.call(map, id)) return map[id].slice();
  return Array.isArray(channel.allowUsers) ? channel.allowUsers.slice() : null;
}

/**
 * 把白名单合并进池子的通道表（llm-gateway 的 loadPool 末尾调用，唯一一处）。
 * 只动 experiment: true 的通道，其余原样返回。
 *
 * 为什么返回新对象、不原地改：没配置文件时池子就是 DEFAULT_POOL 本身，
 * 原地改会把这些通道的名单永久写进"出厂默认"，下一次换个 root（自检里很常见）就串了。
 */
export function applyWhitelist(root, pool) {
  const channels = (pool.channels || []).map((c) => {
    if (c.experiment !== true) return c;
    const list = allowUsersOf(root, c);
    // 名单缺失/写成空 → 谁都别用（fail-closed）。注意空数组在网关里的语义就是"没人"，
    // 不会被当成 !allowUsers（= 全员），见 llm-gateway.mjs 的 liveChannels。
    return { ...c, allowUsers: Array.isArray(list) ? list : [] };
  });
  return { ...pool, channels };
}
