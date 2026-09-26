/**
 * 容器内的透明 TCP 转发：0.0.0.0:<listen> → 127.0.0.1:<target>
 *
 * 为什么需要它：dsh 硬拒绝 `--host 0.0.0.0`（原话："it would expose remote code execution
 * to the network"，见 dsh-web-app/lib/startup.js）—— 它宁可只绑回环。我们尊重这个立场，
 * 但也得让宿主（nginx 反代）够得着，所以**在容器内部**加这一层：
 *   dsh 仍然只听 127.0.0.1:3081，转发层听 0.0.0.0:3080（只在这张一人一网的网桥里）
 *   宿主只把 127.0.0.1:<平台分配端口> 发布到这个 3080
 *
 * 为什么不用 `--network host` 绕过：那等于让容器直接站在宿主网络上 ——
 * 能打平台内部接口（127.0.0.1:9000）、能连别人的实例端口，硬隔离就白做了。
 *
 * 纯 node 原生 net，无依赖；TCP 层透传，所以 HTTP / WebSocket / SSE 全都穿得过去。
 */
import net from "node:net";

const listen = Number(process.argv[2] ?? 3080);
const target = String(process.argv[3] ?? "127.0.0.1:3081");
const idx = target.lastIndexOf(":");
const host = target.slice(0, idx) || "127.0.0.1";
const port = Number(target.slice(idx + 1));

const server = net.createServer((client) => {
  const upstream = net.connect(port, host);
  client.pipe(upstream);
  upstream.pipe(client);
  const bye = () => { client.destroy(); upstream.destroy(); };
  client.on("error", bye);
  upstream.on("error", bye);
  client.on("close", bye);
  upstream.on("close", bye);
});

server.on("error", (e) => {
  console.error("[forward] 起不来：" + (e && e.message));
  process.exit(1);
});

server.listen(listen, "0.0.0.0", () => {
  console.log("[forward] 0.0.0.0:" + listen + " → " + host + ":" + port);
});
