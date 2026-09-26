/**
 * 工作台实时通道（/api/remote.mux）的**压缩中转** —— 2026-09-26 加。
 *
 * 为什么需要它（他问"服务器撑得住吗？本机秒开"）：
 *   dsh 建这条 WebSocket 时**没开压缩** —— `new WebSocketServer({ noServer: true })`，
 *   而 ws 库 8.x 的 `perMessageDeflate` 默认是 false（实测 ws 8.21.3）。
 *   于是"打开一次工作台"就要把 1.6–2.3MB 会话历史**原样**从香港搬到学生浏览器：
 *   nginx access.log 里每条 `GET /api/remote.mux` 后面的字节数就是它。
 *   服务器本身完全没吃满：本地发 1.1MB 用 0.096s、出口 20.5MB/s、CPU 20% —— 慢的是这段跨境搬运。
 *   同一份内容压一下（拿 again 那条 3.9MB 会话实测）：gzip 4.1x、brotli 8.2x。
 *
 * 做法：把「浏览器 ↔ 服务器」这一段换成本模块，浏览器侧开 permessage-deflate；
 *      本模块 ↔ 工作台是**本机 loopback**（127.0.0.1:<实例端口>），不用压。
 *      nginx 只把 `location = /api/remote.mux` 指过来（见 server/nginx-routes.mjs 的 map + location）。
 *      **没在名单里的账号一个字都不变**，出问题删掉那段 location 就立刻回到原路。
 *
 * 它不解析任何协议内容 —— 只是一条双向管道，帧原样搬运（text/binary 都搬）。
 */
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";

/** 这条实时通道的路径（dsh 的 REMOTE_STREAM_MUX_PATH） */
export const MUX_PATH = "/api/remote.mux";

/**
 * 找 ws 模块：平台自己没有 node_modules（部署只带源码），就借 dsh 自带的那份。
 * 和 server/instances.mjs 里 welcomeNoticeVersion() 找 dsh 的写法保持一致：多候选、逐个试。
 */
function loadWs() {
  const require = createRequire(import.meta.url);
  const candidates = [
    "ws",                                                                     // 万一以后平台自己装了
    "/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/ws",                 // 服务器上 dsh 全局装的那份
    path.join(process.env.HOME ?? "", ".npm-global/lib/node_modules/@deepseek-ai/dsh/node_modules/ws"),   // 本机 npm -g
  ];
  const tried = [];
  for (const c of candidates) {
    try { return require(c); } catch (e) { tried.push(c + "（" + String(e && e.code) + "）"); }
  }
  throw new Error("ws-compress: 找不到 ws 模块，试过：" + tried.join("、"));
}

/** 字节数说人话（日志用） */
function kb(n) {
  if (!n) return "0";
  if (n >= 1048576) return (n / 1048576).toFixed(1) + "MB";
  return Math.round(n / 1024) + "KB";
}

/**
 * 启动压缩中转。
 * @param {{port?:number,host?:string,log?:Function}} [opts]
 * @returns {{port:number, close:Function}}
 */
export function startWsCompress({ port = Number(process.env.PLATFORM_WS_COMPRESS_PORT ?? 9003), host = "127.0.0.1", log = console.log } = {}) {
  const ws = loadWs();
  const WebSocket = ws.WebSocket ?? ws;
  const WebSocketServer = ws.WebSocketServer;
  if (typeof WebSocketServer !== "function") throw new Error("ws-compress: ws 模块没有 WebSocketServer");

  // 浏览器那一侧：**开压缩**（这就是整个模块存在的意义）
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: { threshold: 256, clientNoContextTakeover: true, serverNoContextTakeover: true },
    maxPayload: 256 * 1024 * 1024,
  });

  const server = http.createServer((req, res) => {
    res.writeHead(426, { "content-type": "text/plain; charset=utf-8" });
    res.end("ws-compress: 这里只接 WebSocket 升级\n");
  });

  server.on("upgrade", (req, socket, head) => {
    let url;
    try { url = new URL(req.url ?? "/", "http://placeholder"); } catch { socket.destroy(); return; }
    if (url.pathname !== MUX_PATH) { socket.destroy(); return; }
    // nginx 用 $instance_port 告诉我们这台会话属于哪个工作台端口
    const target = Number(req.headers["x-instance-port"] ?? 0);
    if (!Number.isInteger(target) || target < 1 || target > 65535) { socket.destroy(); return; }

    wss.handleUpgrade(req, socket, head, (down) => {
      const headers = {};
      // ⚠️ 必须把 **Host 一起转给上游**：dsh 用 Host 做 trusted-host 校验（实例用
      //    --trusted-host u<账号>.<后缀> 启动），换成 127.0.0.1 会被它 403 拒掉
      //    （2026-09-26 实测：不转 Host 时上游回 403 Unexpected server response）。
      // cookie 是 dsh 自己的会话 cookie；origin 也要原样带（dsh 的 /api 有 Origin 栅栏）。
      for (const k of ["host", "cookie", "origin", "user-agent", "sec-websocket-protocol", "authorization"]) {
        if (req.headers[k] !== undefined) headers[k] = req.headers[k];
      }
      // 上游不压缩（本机 loopback，压了纯烧 CPU）
      const up = new WebSocket("ws://127.0.0.1:" + target + MUX_PATH + (url.search || ""), {
        headers,
        perMessageDeflate: false,
        maxPayload: 256 * 1024 * 1024,
        handshakeTimeout: 15000,
      });

      let fromUp = 0;                       // 上游发来的原始字节（压缩前）
      const baseWritten = (down._socket && down._socket.bytesWritten) || 0;   // 压缩后真正发给浏览器的字节
      const label = "端口" + target;
      let closed = false;
      const shut = (why) => {
        if (closed) return;
        closed = true;
        const sent = ((down._socket && down._socket.bytesWritten) || 0) - baseWritten;
        const ratio = sent > 0 ? (fromUp / sent) : 0;
        log("[ws-compress] " + label + " 通道结束（" + why + "）：上游 " + kb(fromUp) +
            " → 发给浏览器 " + kb(sent) + (ratio >= 1.05 ? "（省了 " + ratio.toFixed(1) + "x）" : ""));
        try { up.close(); } catch {}
        try { down.close(); } catch {}
      };

      down.on("message", (data, isBinary) => {
        if (up.readyState === WebSocket.OPEN) up.send(data, { binary: isBinary });
      });
      up.on("message", (data, isBinary) => {
        fromUp += data.length;
        if (down.readyState === WebSocket.OPEN) down.send(data, { binary: isBinary });
      });
      up.on("close", () => shut("上游关了"));
      up.on("error", (e) => shut("上游出错 " + String((e && e.message) || e)));
      down.on("close", () => shut("浏览器关了"));
      down.on("error", (e) => shut("浏览器出错 " + String((e && e.message) || e)));
    });
  });

  server.on("error", (e) => log("[ws-compress] 监听失败：" + String((e && e.message) || e)));
  server.listen(port, host, () => log("[ws-compress] 压缩中转已启动：http://" + host + ":" + port + MUX_PATH));

  return {
    port,
    close: () => {
      try { wss.close(); } catch {}
      try { server.close(); } catch {}
    },
  };
}
