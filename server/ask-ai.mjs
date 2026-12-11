/**
 * 「问AI」的两半：**注入页面的那一段** + **服务端替作品调模型的那一半**（2026-11-07 抽出来）。
 *
 * 为什么单独一个模块：同一个函数要装进三个地方 —— 工作台预览、广场作品沙箱、以及
 * 服务端替广场作品调模型。以前各写各的，于是「预览能用、广场不能用」这种半成品反复出现。
 * 现在只有**一份**浏览器实现（ASK_AI_CLIENT_JS），两边各自给一个"怎么发请求"的壳。
 *
 * 设计口径（他 2026-11-07：「正常应该就是我们开发调用 api 那样的，不要做限制」）：
 *   · 参数**原样透传**：tools / tool_choice / response_format / top_p / stop / seed … 都能带，
 *     平台只改 model 默认值、max_tokens 兜底；标准写法 `tools:[…]` 直接交给模型，返回里的
 *     `choices[0].message.tool_calls` 原样交回给调用方（要自己跑循环就自己跑）。
 *   · 中文甜参数是**方便**，不是限制：`工具:{名字:{说明,参数,执行}}` 会自动转成 OpenAI tools，
 *     函数在页面里跑，平台把结果回填 —— 最多 3 轮 / 6 次（可用 最多轮数/最多工具调用 改）。
 *   · `搜索:true` / `工具:{搜索:true,抓取:true}` 用平台自己的 /v1/tools（按次计费，走网关的闸）。
 *
 * 安全边界没变：作品页面拿不到钥匙（广场里连平台上下文都没有），记账和身份由服务端定。
 */

/** 服务端**不接受**的参数：这几个是页面上的甜参数，或者只属于平台 */
const SUGAR = new Set(["prompt", "system", "messages", "maxTokens", "搜索", "工具",
  "最多轮数", "最多工具调用", "apiKey", "key", "id", "tool", "stream"]);

const clip = (s, n) => String(s == null ? "" : s).slice(0, n);

/**
 * 把客户端发来的 messages 规范化：**结构一个都不敢丢**（2026-11-07 之前丢过）。
 * 以前这里只留 role/content，于是 agent 循环的第二轮必然崩：
 *   · assistant 的 tool_calls 被丢掉 → 模型不知道上一轮叫过工具；
 *   · role:"tool" 被改成 "user"、tool_call_id 被丢掉 → 上游 400（tool 消息必须配对）。
 */
function normalizeMessages(list) {
  const out = [];
  for (const m of Array.isArray(list) ? list.slice(0, 120) : []) {
    if (!m || typeof m !== "object") continue;
    const role = ["system", "user", "assistant", "tool"].includes(m.role) ? m.role : "user";
    const o = { role };
    if (typeof m.content === "string") o.content = clip(m.content, 20000);
    else if (Array.isArray(m.content)) o.content = m.content;      // 多模态（图/文件）原样
    else o.content = null;                                          // assistant 只带 tool_calls 时就是这样
    if (role === "tool") {
      o.tool_call_id = String(m.tool_call_id ?? "");
      if (m.name) o.name = String(m.name);
      if (typeof m.content === "string") o.content = clip(m.content, 20000);
    }
    if (Array.isArray(m.tool_calls) && m.tool_calls.length) {
      o.tool_calls = m.tool_calls.slice(0, 24).map((c) => ({
        id: String(c?.id ?? ""),
        type: "function",
        function: { name: String(c?.function?.name ?? ""), arguments: clip(c?.function?.arguments ?? "{}", 20000) },
      }));
    }
    out.push(o);
  }
  return out;
}

/** answers 里给调用方的「文字」（content 可能是字符串 / 多模态数组 / null） */
function textOf(c) {
  if (c == null) return "";
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p) => (p && typeof p.text === "string" ? p.text : "")).join("");
  return String(c);
}

/**
 * 这一半是**服务端**的：身份 = 登录的人，钥匙只在这里用，账按调用方要求记。
 * @param {object} o
 * @param {number} o.llmPort   本机网关口
 * @param {(username:string)=>string} o.keyFor  该账号的平台钥匙（没有就现生成一把）
 */
export function createAskPlatformAi({ llmPort, keyFor } = {}) {
  // 少传/传错名字时**立刻炸**，别等广场来一次请求才回 "keyFor is not a function"
  // （2026-11-07 真踩过：app.mjs 传的是 keyOf，广场问AI 全 502，而预览那条路不走这里、测不出来）。
  if (typeof keyFor !== "function") throw new Error("createAskPlatformAi 要传 keyFor（拿某个账号平台钥匙的函数）");
  if (!Number(llmPort)) throw new Error("createAskPlatformAi 要传 llmPort（模型网关端口）");
  /** 搜一下 / 抓一个网页：直接走网关的 /v1/tools（按次计费、有每日次数闸） */
  async function runTool(key, tool) {
    const name = String(tool?.name ?? "");
    const args = tool?.args && typeof tool.args === "object" ? tool.args : {};
    const isFetch = name === "抓取";
    if (!isFetch && name !== "搜索") throw new Error("不认识的平台工具：" + (name || "(空)"));
    const body = isFetch
      ? { url: String(args.url ?? "") }
      : { query: String(args.query ?? args.q ?? ""), count: Math.min(Math.max(Number(args.count) || 8, 1), 20) };
    const r = await fetch("http://127.0.0.1:" + llmPort + (isFetch ? "/v1/tools/fetch" : "/v1/tools/search"), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + key, "x-pool-bill-to": "platform" },
      body: JSON.stringify(body),
    });
    const t = await r.text();
    let j = {}; try { j = JSON.parse(t); } catch {}
    if (!r.ok) throw new Error(typeof j?.error === "string" ? j.error : (j?.error?.message || "工具接口返回 " + r.status));
    return j;   // 搜索：{results:[…]}；抓取：{content:"…"}（上游原样）
  }

  /**
   * 平台替**广场作品**调一次模型（作品的 need 里有 "ai" 时，见 community.mjs 的 projAsk 桥）。
   * 两条边界，改之前先读：
   *   · 身份 = **打开作品的那个人**（服务端从登录态认出来，作品改不了）；
   *   · 账记到**平台**头上（X-Pool-Bill-To: platform）—— 这才是"用平台额度、学生不用自己的 key"。
   */
  return async function askPlatformAi(me, p = {}) {
    const key = keyFor(me.username);
    if (!key) throw new Error("平台模型钥匙还没准备好，稍后再试");
    if (p.tool) return runTool(key, p.tool);

    if (p.stream) throw new Error("问AI 目前只支持非流式（别传 stream）；要流式请直接用平台模型接口 /v1/chat/completions");
    const msgs = normalizeMessages(p.messages);
    if (!msgs.length && p.prompt != null) msgs.push({ role: "user", content: clip(p.prompt, 20000) });
    if (p.system) msgs.unshift({ role: "system", content: clip(p.system, 8000) });
    if (!msgs.length) throw new Error("要给我 prompt 或者 messages");

    // ── 参数透传：除了平台自己的几个甜参数，其余原样交给网关/上游 ──
    const body = {};
    for (const [k, v] of Object.entries(p)) if (!SUGAR.has(k)) body[k] = v;
    body.messages = msgs;
    body.model = p.model ? clip(p.model, 60) : "api-light";
    if (!(Number(body.max_tokens) > 0)) body.max_tokens = Number(p.maxTokens) > 0 ? Math.min(Number(p.maxTokens), 8192) : 2048;
    else body.max_tokens = Math.min(Number(body.max_tokens), 8192);

    const r = await fetch("http://127.0.0.1:" + llmPort + "/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + key, "x-pool-bill-to": "platform" },
      body: JSON.stringify(body),
    });
    const t = await r.text();
    let j = {}; try { j = JSON.parse(t); } catch {}
    if (!r.ok) {
      const msg = typeof j?.error === "string" ? j.error : (j?.error?.message || ("模型接口返回 " + r.status));
      throw new Error(msg);
    }
    const m = (j.choices && j.choices[0] && j.choices[0].message) || {};
    const u = j.usage || {};
    // 原样带上 choices（含 tool_calls），再补上平台字段 —— 调用方两种读法都能用。
    return {
      ...j,
      文字: textOf(m.content),
      工具调用: m.tool_calls ?? null,
      模型: j.model || body.model,
      通道: r.headers.get("x-pool-channel") || "平台额度",
      花的是谁: "平台",
      用量: { 输入: u.prompt_tokens || 0, 输出: u.completion_tokens || 0 },
    };
  };
}

/**
 * 注入页面的那一段（浏览器里跑，ES5 语法，别用模板字符串 —— 它本身要塞进模板字符串里）。
 * 装好后是 `window.问AI(参数)`；页面把「怎么发请求」「怎么调内置工具」通过 cfg 传进来：
 *   cfg.请求(body) -> Promise<模型返回 JSON>
 *   cfg.内置(名字, 参数) -> Promise<搜索结果 / 网页正文>
 */
export const ASK_AI_CLIENT_JS = `
(function () {
  function 取文本(c) {
    if (c == null) return "";
    if (typeof c === "string") return c;
    if (Array.isArray(c)) {
      var s = "";
      for (var i = 0; i < c.length; i++) if (c[i] && typeof c[i].text === "string") s += c[i].text;
      return s;
    }
    return String(c);
  }
  function 截断(s, n) {
    if (typeof s !== "string") s = s == null ? "" : JSON.stringify(s);
    return s.length > n ? s.slice(0, n) + "…（已截断）" : s;
  }
  function 转参数表(t) {
    if (!t || typeof t !== "object") return { type: "object", properties: {} };
    if (t.type === "object" || t.properties) return t;
    var props = {}, req = [];
    for (var k in t) {
      if (!Object.prototype.hasOwnProperty.call(t, k)) continue;
      var v = t[k], ty = typeof v === "string" ? v : (v && v.type) || "string";
      props[k] = { type: ty };
      if (v && typeof v === "object" && v.说明) props[k].description = String(v.说明);
      req.push(k);
    }
    return { type: "object", properties: props, required: req };
  }
  // 模型侧的函数名必须是 [a-zA-Z0-9_-]（OpenAI 的硬限制，Groq 这类会直接 400）；
  // 中文名字（「读分数」「搜索」）一律换成英文别名，执行/工具记录里再换回来 —— 学生看到的还是中文。
  var 合法名 = /^[a-zA-Z0-9_-]{1,64}$/;
  function 内置定义(名) {
    if (名 === "搜索") return { type: "function", function: { name: "web_search",
      description: "联网搜索。需要最新事实、出处、价格、版本号时先搜再说；返回 results（标题/链接/摘要/日期）。",
      parameters: { type: "object", properties: { query: { type: "string", description: "搜索词" }, count: { type: "number" } }, required: ["query"] } } };
    return { type: "function", function: { name: "web_fetch",
      description: "打开一个网址，取回网页正文（Markdown）。摘要不够、要核对原文时用。",
      parameters: { type: "object", properties: { url: { type: "string" } }, required: ["url"] } } };
  }
  // 参数 → { 表: 交给模型的 tools, 本地: 页面里跑的函数, 内置: 搜索/抓取, 反查: 英文别名→中文名 }
  function 备工具(参数) {
    var 表 = [], 本地 = {}, 内置 = {}, 见 = {}, 反查 = {}, 序 = 0;
    function 加(t) {
      if (t && t.function && t.function.name && !见[t.function.name]) { 见[t.function.name] = 1; 表.push(t); }
    }
    // 调用方自己写的标准 tools 原样用（英文名本来就不用换）
    if (Array.isArray(参数.tools)) for (var i = 0; i < 参数.tools.length; i++) 加(参数.tools[i]);
    var t = 参数.工具;
    if (!t && 参数.搜索 === true) t = { 搜索: true };
    if (t) {
      var 名单 = Array.isArray(t) ? t : Object.keys(t);
      for (var j = 0; j < 名单.length; j++) {
        var 名 = 名单[j], 定义 = Array.isArray(t) ? true : t[名];
        if (定义 === true || 定义 == null) {
          if (名 === "搜索" || 名 === "抓取") { 内置[名] = 1; var d = 内置定义(名); 反查[d.function.name] = 名; 加(d); }
          continue;
        }
        var 执行 = typeof 定义 === "function" ? 定义 : 定义.执行;
        var 说明 = (定义 && (定义.说明 || 定义.description)) || 名;
        if (typeof 执行 === "function") 本地[名] = 执行;
        var 线上名 = 合法名.test(名) ? 名 : "tool_" + (++序);
        while (见[线上名] && 线上名 !== 名) 线上名 = "tool_" + (++序);   // 别撞上调用方自己的工具名
        反查[线上名] = 名;
        加({ type: "function", function: { name: 线上名, description: String(说明), parameters: 转参数表(定义 && 定义.参数) } });
      }
    }
    return { 表: 表, 本地: 本地, 内置: 内置, 反查: 反查 };
  }
  var 跳过 = { prompt: 1, system: 1, messages: 1, maxTokens: 1, "搜索": 1, "工具": 1,
    "最多轮数": 1, "最多工具调用": 1, tools: 1, stream: 1, apiKey: 1, key: 1 };
  function 拼请求体(参数, 消息, 工具表) {
    var b = {};
    for (var k in 参数) {
      if (!Object.prototype.hasOwnProperty.call(参数, k) || 跳过[k]) continue;
      b[k] = 参数[k];
    }
    b.messages = 消息;
    if (!b.model) b.model = "api-light";
    if (!(Number(b.max_tokens) > 0)) b.max_tokens = Number(参数.maxTokens) > 0 ? Number(参数.maxTokens) : 2048;
    if (工具表.length) b.tools = 工具表;
    return b;
  }

  // 当前日期：模型不知道自己处在哪一年，就会认定"2026 的事还没发生"，连搜都不搜（2026-11-07 实测）。
  // ⚠️ 只能补到「天」，而且**补在最后一条提问的末尾**（2026-11-07 他提的）：
  //   写进 system 提示 = 每次请求都改前缀 → 上游的提示词缓存全废，钱和速度一起炸；
  //   写到时/分更糟（每分钟都变）。补在用户消息末尾时，前面的历史消息仍是原样，缓存照中。
  function 补日期(消息) {
    var d = new Date();
    var 行 = "（当前日期：" + d.getFullYear() + "年" + (d.getMonth() + 1) + "月" + d.getDate() + "日）";
    var 出 = 消息.slice();
    for (var i = 出.length - 1; i >= 0; i--) {
      var m = 出[i];
      if (!m || m.role !== "user") continue;
      var 副本 = {};
      for (var k in m) if (Object.prototype.hasOwnProperty.call(m, k)) 副本[k] = m[k];
      if (Array.isArray(副本.content)) {
        副本.content = 副本.content.concat([{ type: "text", text: 行 }]);
      } else {
        var 原 = 副本.content == null ? "" : String(副本.content);
        副本.content = 原 + (原 ? "\\n\\n" : "") + 行;
      }
      出[i] = 副本;
      return 出;
    }
    // 一条 user 消息都没有（极少见）：只在末尾补一条，不动最前面的 system
    出.push({ role: "user", content: 行 });
    return 出;
  }

  window.__装配问AI__ = function (cfg) {
    function 问AI(参数) {
      return new Promise(function (resolve, reject) {
        参数 = 参数 || {};
        if (参数.stream) { reject(new Error("问AI 只支持非流式（stream）；要流式请直接用平台模型接口 /v1/chat/completions")); return; }
        var 工具 = 备工具(参数);
        var 消息 = Array.isArray(参数.messages) ? 参数.messages.slice() : null;
        if (!消息 && 参数.prompt != null) 消息 = [{ role: "user", content: String(参数.prompt) }];
        if (!消息) { reject(new Error("要给我 prompt 或者 messages")); return; }
        if (参数.system) 消息 = [{ role: "system", content: String(参数.system) }].concat(消息);
        消息 = 补日期(消息);
        var 记录 = [], 来源 = [], 调用数 = 0;
        var 最多轮 = Number(参数.最多轮数) > 0 ? Number(参数.最多轮数) : 3;
        var 最多调 = Number(参数.最多工具调用) > 0 ? Number(参数.最多工具调用) : 6;

        function 收尾(j, m) {
          var 出 = {};
          for (var k in j) 出[k] = j[k];
          var u = (j && j.usage) || {};
          出.文字 = 取文本(m.content);
          出.工具调用 = m.tool_calls || null;
          出.工具记录 = 记录;
          出.来源 = 来源;
          出.模型 = (j && j.model) || "";
          出.通道 = 出.通道 || "";
          出.花的是谁 = 出.花的是谁 || "";
          出.用量 = { 输入: u.prompt_tokens || 0, 输出: u.completion_tokens || 0 };
          return 出;
        }
        function 一轮(轮) {
          return cfg.请求(拼请求体(参数, 消息, 工具.表)).then(function (j) {
            var m = (j && j.choices && j.choices[0] && j.choices[0].message) || {};
            var calls = m.tool_calls || [];
            var 能跑 = calls.length > 0;
            for (var i = 0; 能跑 && i < calls.length; i++) {
              var n = calls[i] && calls[i].function && calls[i].function.name;
              n = 工具.反查[n] || n;                              // 英文别名换回学生写的名字
              if (!工具.本地[n] && !工具.内置[n]) 能跑 = false;   // 不认识的工具：原样交回去，别替调用方瞎猜
            }
            if (!能跑 || 轮 >= 最多轮 || 调用数 + calls.length > 最多调) return 收尾(j, m);
            消息.push({ role: "assistant", content: m.content == null ? null : m.content, tool_calls: calls });
            return Promise.all(calls.map(function (c) {
              var 名 = 工具.反查[c.function.name] || c.function.name, 参 = {};
              try { 参 = JSON.parse(c.function.arguments || "{}") || {}; } catch (e) { 参 = {}; }
              var 跑;
              try { 跑 = 工具.本地[名] ? Promise.resolve(工具.本地[名](参)) : cfg.内置(名, 参); }
              catch (e) { 跑 = Promise.reject(e); }
              return 跑.then(function (值) {
                var 文 = typeof 值 === "string" ? 值 : JSON.stringify(值 == null ? "" : 值);
                if (名 === "搜索" && 值 && Array.isArray(值.results)) 来源 = 来源.concat(值.results);
                记录.push({ 名字: 名, 参数: 参, 结果: 截断(文, 800) });
                return { role: "tool", tool_call_id: c.id || "", content: 截断(文, 4000) };
              }, function (e) {
                记录.push({ 名字: 名, 参数: 参, 错误: String((e && e.message) || e) });
                return { role: "tool", tool_call_id: c.id || "", content: "工具执行出错：" + String((e && e.message) || e) };
              });
            })).then(function (回填) {
              调用数 += calls.length;
              for (var i = 0; i < 回填.length; i++) 消息.push(回填[i]);
              return 一轮(轮 + 1);
            });
          });
        }
        一轮(0).then(resolve, reject);
      });
    }
    window.问AI = 问AI;
    return 问AI;
  };
})();
`;
