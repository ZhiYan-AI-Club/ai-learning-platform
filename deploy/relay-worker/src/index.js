// 地区中转：把我们的请求从 Cloudflare 的出口发出去（Groq / Gemini 都按地区拦我们）
//
//   我们 ──> https://<worker>.workers.dev/<SECRET>/groq/openai/v1/chat/completions
//                   └ 转发到 ──> https://api.groq.com/openai/v1/chat/completions
//
// 为什么用"路径前缀 + 密钥段"而不是自定义请求头：我们的网关只会带 `authorization`，
// 不会带额外头 —— 把密钥放进路径，网关那边**一行代码都不用改**，只改 baseURL。
const UP = {
  groq: "https://api.groq.com",
  gemini: "https://generativelanguage.googleapis.com",
};

export default {
  async fetch(req, env) {
    const u = new URL(req.url);
    const parts = u.pathname.split("/").filter(Boolean);   // [secret, 前缀, ...其余]
    // ⚠️ Cloudflare 控制台里变量名可能被写成 `RELAY-SECRET`（连字符）—— 两种都认，
    //   免得"改了代码、部署成功、却一直 403"（2026-10-25 就是这么卡住的）。
    const SECRET = env.RELAY_SECRET || env["RELAY-SECRET"];
    if (parts[0] !== SECRET) {
      return new Response(SECRET ? "forbidden: secret mismatch" : "forbidden: secret not set", { status: 403 });
    }

    // 诊断用：告诉我这个 Worker 的出口在哪个国家/机房（不看这个就只能瞎猜 403 的原因）
    if (parts[1] === "_trace") {
      const r = await fetch("https://www.cloudflare.com/cdn-cgi/trace");
      return new Response(await r.text(), { headers: { "content-type": "text/plain" } });
    }

    const target = UP[parts[1]];
    if (!target) {
      const r2 = new Response(JSON.stringify({ error: "unknown prefix", prefixes: Object.keys(UP) }),
        { status: 404, headers: { "content-type": "application/json" } });
      return r2;
    }
    const rest = "/" + parts.slice(2).join("/");
    if (u.pathname.endsWith("/_ping")) return new Response("ok");

    // 只转发这两样头：别的（host、cf-*）带过去会被上游当成异常请求
    // ⚠️ 必须带 User-Agent：不带的话上游的 WAF 会当成机器人直接 403（`{"error":{"message":"Forbidden"}}`）
    const headers = {
      "content-type": req.headers.get("content-type") || "application/json",
      "user-agent": req.headers.get("user-agent") || "Mozilla/5.0 (compatible; ai-platform-relay/1.0)",
    };
    const auth = req.headers.get("authorization");
    if (auth) headers.authorization = auth;

    const r = await fetch(target + rest + u.search, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
    });
    // 原样回传状态码与流（SSE 必须边收边发，不能先读成文本）
    return new Response(r.body, {
      status: r.status,
      headers: { "content-type": r.headers.get("content-type") || "application/json" },
    });
  },
};
