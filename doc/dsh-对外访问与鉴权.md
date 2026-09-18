# dsh 网页版：认证机制与对外访问（2026-09-18 源码实测）

> 起因：想让"其他人"打开网页就能用 dsh。
> 结论先说：**dsh 没有"开放给他人访问"的开关，而且官方是故意不给的。**

## 一、先纠正一个误解：dsh 网页版**有**认证

`@deepseek-ai/dsh-host-webserver` 的 README 写着 host 只有两个取值，
`0.0.0.0` 是 "deliberate network exposure — the server carries no TLS, authentication, or origin policy of its own"。
**但那说的是最底层 webserver 插件**；`dsh web` 应用层另外有一整套认证：

| 机制 | 实测（源码 `@deepseek-ai/dsh-client-connection/lib/index.js`） |
|---|---|
| 启动令牌 | 每进程随机 32 字节，**只存在内存**（`PROCESS_LAUNCH_TOKENS` WeakMap，不落盘），启动时打印：`dsh web: http://127.0.0.1:<port>/?token=...` |
| 交换 | 带 `?token=` 访问一次 → 303 跳转 + `Set-Cookie` |
| 会话 cookie | 名 = `dsh-auth-<sha256(authority)>`，值 = `v1.<payload>.<HMAC-SHA256>`，属性 `HttpOnly; SameSite=Strict; Path=/` |
| 签名密钥 | 持久存在凭据库（`client-connection` / `browser-session`），跨重启不变 |
| 校验 | **cookie 与 Host 强绑定**：`payload.authority !== authority` 直接判失败 |

一句话：**token 是进程级的一次性入场券，cookie 是按 Host 签名的长期通行证。**

## 二、官方故意不给的那个开关

`dsh --profile web --host 0.0.0.0` 会被**直接拒绝**（源码 `dsh-web-app/lib/startup.js`），原话：

> error: --host 0.0.0.0 is intentionally not supported yet for safety:
> it would expose remote code execution to the network; use 127.0.0.1 instead

理由很直白：dsh 的 agent 能执行任意命令 —— 绑 `0.0.0.0` 等于把 RCE 送上网。

`dsh web` 支持的参数：`--host`（实际只接受 127.0.0.1）、`--port`、
`--trusted-host <authority...>`（给 `/api` 的浏览器信任栅栏加白名单，**反代场景就靠它**）、`--no-open`。

## 三、我们的做法：在 dsh 前面加一道门

```
浏览器 → nginx:8081（第一层：HTTP Basic Auth = 我们的密码）
       → 127.0.0.1:3080（第二层：dsh 自己的 token / cookie）
```

已验证（2026-09-18）：

| 测试 | 结果 |
|---|---|
| 不带密码访问 `http://192.168.10.92:8081/` | nginx **401** —— 第一层拦住 |
| 带密码访问同一地址 | **dsh 的 401**：`dsh web authentication required; reopen the URL printed by dsh web.` |
| 意义 | 反代链路**已完全打通**，只剩 dsh 自己那把 token |

两个关键配置（`dev/nginx/nginx.dev.conf`）：

1. `proxy_set_header Host 127.0.0.1:3080;` —— **必须固定 Host**。dsh 的 cookie 按 Host 签名，
   Host 一变 cookie 全部失效；固定之后，外部不管从哪个地址进来，dsh 眼里都是同一个站点。
2. `auth_basic_user_file` 用**绝对路径**。nginx 这条指令的相对路径是相对
   **配置文件所在目录**，不是 `-p prefix`。第一次写成 `.htpasswd` 就踩了坑：
   日志里 `open() .../dev/nginx/.htpasswd failed (2: No such file or directory)` → 一律 403。

密码文件：`.runtime/.htpasswd`（已 gitignore，不进仓库）。改密码：

```bash
printf 'ai:%s\n' "$(openssl passwd -apr1 '新密码')" > .runtime/.htpasswd
dev/scripts/dev-up.sh    # 幂等，会自动 reload
```

## 四、这道门后面还剩两个真问题（尚未解决）

1. **token 拿不到**：launch token 只在 `dsh web` 启动时打印一次、且只存在内存。
   要给别人用，要么留着那次打印的 URL，要么重启 `dsh web` 抓输出
   （**注意：重启会打断正在使用的 Web 会话**）。
2. **所有人共用一个 dsh = 共用一台电脑**：同一个工作目录、同一份文件、同一个 API Key、
   同一个 shell 权限。**这不是"平台"，只是"共享一个终端"**。
   给 1~2 个信得过的人演示可以；给一个班用必须做多租户隔离。

## 五、所以"真正的平台"要自研什么

- 每个用户一个**独立的 dsh 实例**（独立工作目录、独立凭据、独立端口）
- 外层统一登录 + 路由（谁连到哪个实例）
- 实例生命周期（启动、休眠、回收、配额）

这正是方案底稿 §3.3「真正要自研的三样」与 §3.4「部署形态——待拍板 #9」要解决的问题。
