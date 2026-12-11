// 最小验证服务：只为证明「域名 → nginx → 后端」这条链路是通的。
// 它不是平台，后面会被真正的多租户外壳替换掉。
import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 9000);
const DOMAIN = process.env.DEV_DOMAIN ?? "127.0.0.1.sslip.io";

const server = createServer((req, res) => {
  const html = `<!doctype html>
<html lang="zh-CN">
<head><meta charset="utf-8"><title>链路验证 OK</title></head>
<body style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;max-width:680px;margin:60px auto;line-height:1.7">
  <h1>✅ 链路通了</h1>
  <p>nginx 收到的 Host：<code>${req.headers.host ?? "(空)"}</code>（期望 ${DOMAIN}）</p>
  <p>请求路径：<code>${req.url}</code></p>
  <p>后端处理时间：${new Date().toISOString()}</p>
  <hr>
  <p style="color:#666">这个页面由 <code>dev/server/hello.mjs</code> 直接返回 —— 说明 nginx 反向代理已生效。</p>
</body></html>`;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[hello] backend on http://127.0.0.1:${PORT} (expect domain: ${DOMAIN})`);
});
