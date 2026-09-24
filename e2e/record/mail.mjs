// 极简 SMTP 发信（SSL + AUTH LOGIN + 附件），只用 node 内置模块
import tls from "node:tls";
import fs from "node:fs";
import path from "node:path";

const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
const HOST = arg("host", "smtp.163.com");
const PORT = Number(arg("port", "465"));
const USER = process.env.SMTP_USER;
const PASS = process.env.SMTP_PASS;
const TO = arg("to");
const SUBJECT = arg("subject", "零基础 AI 学习平台演示");
const BODY = arg("body", "见附件。");
const ATTACH = arg("attach", "");

if (!USER || !PASS) { console.error("缺 SMTP_USER / SMTP_PASS（163 授权码）"); process.exit(2); }
if (!TO) { console.error("缺 --to 收件地址"); process.exit(2); }

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const wrap76 = (s) => s.replace(/(.{76})/g, "$1\r\n");
const BOUND = "----dsh" + Date.now().toString(36);

function buildMessage() {
  const head = [
    "From: " + USER,
    "To: " + TO,
    "Subject: =?UTF-8?B?" + b64(SUBJECT) + "?=",
    "MIME-Version: 1.0",
  ];
  if (!ATTACH) {
    return head.concat([
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64", "", wrap76(b64(BODY)),
    ]).join("\r\n");
  }
  const name = path.basename(ATTACH);
  const data = fs.readFileSync(ATTACH).toString("base64");
  return head.concat([
    'Content-Type: multipart/mixed; boundary="' + BOUND + '"', "",
    "--" + BOUND,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64", "", wrap76(b64(BODY)), "",
    "--" + BOUND,
    "Content-Type: video/mp4; name=\"=?UTF-8?B?" + b64(name) + "?=\"",
    "Content-Transfer-Encoding: base64",
    "Content-Disposition: attachment; filename=\"=?UTF-8?B?" + b64(name) + "?=\"", "",
    wrap76(data), "",
    "--" + BOUND + "--", "",
  ]).join("\r\n");
}

const sock = tls.connect({ host: HOST, port: PORT, servername: HOST });
await new Promise((res, rej) => { sock.once("secureConnect", res); sock.once("error", rej); });

let buf = "", waiters = [];
sock.on("data", (d) => {
  buf += d.toString("utf8");
  let i;
  while ((i = buf.indexOf("\r\n")) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 2);
    const done = /^\d{3} /.test(line);
    if (waiters.length) waiters[0].lines.push(line);
    if (done && waiters.length) waiters.shift().res(waiters.length ? null : null);
  }
});
function reply() {
  return new Promise((res, rej) => {
    const w = { lines: [], res };
    waiters.push(w);
    setTimeout(() => rej(new Error("SMTP 超时，最后收到: " + w.lines.join(" | "))), 60000);
  });
}
async function cmd(line) {
  sock.write(line + "\r\n");
  await reply();
}
await reply();                                    // 220 问候
await cmd("EHLO localhost");
await cmd("AUTH LOGIN");
await cmd(b64(USER));
await cmd(b64(PASS));
await cmd("MAIL FROM:<" + USER + ">");
await cmd("RCPT TO:<" + TO + ">");
await cmd("DATA");
sock.write(buildMessage().replace(/\r\n\./g, "\r\n..") + "\r\n.\r\n");
await reply();
await cmd("QUIT");
sock.end();
console.log("已投递: " + TO + (ATTACH ? "  附件 " + path.basename(ATTACH) : ""));
