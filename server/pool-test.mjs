/**
 * 「测试线路」—— 管理员在模型池页面点一下，服务端就拿这条线路的**真钥匙发一个极小真请求**，
 * 把结果（可用 / 限流 / 钥匙错 / 模型没了 / 超时）落盘；页面显示"上次检测在多久之前"。
 *
 * 为什么要有它（2026-09-29 真撞上）：`ready`（有钥匙 + 配置对）**不等于"上游真的通"** ——
 * openrouter 那条 `inclusionai/ling-3.0-flash-fin:free` 配置看着好好的，实际返回
 * 404「This model is unavailable for free」；而页面上它还是"✔ 可用"。
 * 所以「配置就绪」和「实测能连」必须分开显示，且后者只有真发一次请求才知道。
 *
 * 安全（这是管理员动作，会花一点点钱/免费额度）：
 *   · 接口层只放管理员（见 app.mjs 的 /api/pool/test）；
 *   · 一次一个通道、串行，不并发轰上游；
 *   · 15 秒超时；不把 key 写进任何返回值/日志；上游正文截断。
 */
import fs from "node:fs";
import path from "node:path";
import { keyOf, loadPool, buildUpstreamBody, channelHeaders } from "./llm-gateway.mjs";

/** 测试结果的家：每条通道一行，只留最近一次 */
const file = (root) => path.join(root, "data", "platform", "llm-tests.json");

/** 读全部测试结果（读不到就当没有）→ { "<通道id>": {at,ok,kind,status,ms,why} } */
export function readTestResults(root) {
  try {
    const j = JSON.parse(fs.readFileSync(file(root), "utf8"));
    return j && typeof j.tests === "object" && j.tests ? j.tests : {};
  } catch { return {}; }
}

/** 写一条测试结果（只保留最近一次，避免文件无限长） */
export function writeTestResult(root, r) {
  try {
    const f = file(root);
    let j = {};
    try { j = JSON.parse(fs.readFileSync(f, "utf8")); } catch {}
    const tests = j && typeof j.tests === "object" && j.tests ? j.tests : {};
    tests[r.id] = { at: r.at, ok: r.ok, kind: r.kind, status: r.status, ms: r.ms, why: r.why };
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ version: 1, tests }, null, 2));
  } catch (e) { console.error("[pool-test] 测试结果落盘失败:", e.message); }
}

/** HTTP 状态码 → 页面能直接用的类别（前端按类别上色/给话术）*/
export function classifyStatus(status) {
  if (status === 429) return "rate-limited";
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "missing";
  if (status === 400) return "bad-request";
  if (status >= 500) return "upstream-error";
  return "http-" + status;
}

/**
 * 探一条通道。返回 `{ id, at, ok, kind, status, ms, why }`
 * kind：ok | empty | no-key | no-model | rate-limited | auth | missing | bad-request
 *       | upstream-error | http-N | timeout | network
 * @param {string} root 平台根目录
 * @param {object} ch   通道配置（来自 loadPool().channels）
 * @param {{pool?:object, timeoutMs?:number}} [opts]
 */
export async function probeChannel(root, ch, { pool = loadPool(root), timeoutMs = 15000 } = {}) {
  const at = Date.now();
  const base = { id: ch.id, at, ok: false, kind: "unknown", status: 0, ms: 0, why: "" };
  if (!ch.model) return { ...base, kind: "no-model", why: "还没填模型名" };
  const key = keyOf(root, ch);
  if (!key) return { ...base, kind: "no-key", why: "没有钥匙" };

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const t0 = Date.now();
  try {
    // 走和网关**同一处**拼装（含"关思考"），测出来才是真实链路状态
    const { body } = buildUpstreamBody(ch, {
      messages: [{ role: "user", content: "只回复两个字：在线" }],
      max_tokens: 200,   // 给思考型模型留出余量，否则它们会把额度全烧在思考上、正文为空
      temperature: 0,
    }, pool);
    const r = await fetch(ch.baseURL.replace(/\/+$/, "") + "/chat/completions", {
      method: "POST", signal: ac.signal,
      // ⚠️ 必须和网关发同一组头（2026-11-01 实测踩到）：需要门禁头的通道（gpt-luna 的 X-Relay-Key）
      // 漏掉它 → 测试按钮永远回 403「forbidden」，看着像"key 坏了"，其实只是少了一个头。
      headers: { "content-type": "application/json", authorization: "Bearer " + key, ...channelHeaders(ch) },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    let j = {}; try { j = JSON.parse(text); } catch {}
    const ms = Date.now() - t0;
    clearTimeout(timer);
    if (r.status === 200) {
      const content = String(j?.choices?.[0]?.message?.content ?? "").trim();
      return content
        ? { ...base, ok: true, kind: "ok", status: 200, ms, why: "可用", at: Date.now() }
        : { ...base, kind: "empty", status: 200, ms, why: "200 但正文是空的", at: Date.now() };
    }
    const why = String(j?.error?.message ?? j?.message ?? text ?? "").replace(/\s+/g, " ").slice(0, 200) || "（上游没给正文）";
    return { ...base, kind: classifyStatus(r.status), status: r.status, ms, why, at: Date.now() };
  } catch (e) {
    clearTimeout(timer);
    const aborted = e?.name === "AbortError";
    return { ...base, kind: aborted ? "timeout" : "network", ms: Date.now() - t0,
      why: aborted ? ("超过 " + Math.max(1, Math.round(timeoutMs / 1000)) + " 秒没回") : String(e?.message ?? e).slice(0, 150),
      at: Date.now() };
  }
}
