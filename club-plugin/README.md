# 社团公用电脑 · 登录脚本

电脑上装一次，同学打开就能用：**登录一次，平台模型和平台工具一起到手**，退出即销毁。

> **2026-11-01 起，给同学用的形态是 dsh 插件**，不是这个脚本：
> `dsh-club-login/`（插件本身）、`plaza/`（广场下载页）、下载地址
> `http://43.128.43.12.sslip.io/downloads/dsh-club-login-0.2.3.zip`。
> 广场那条：`http://43.128.43.12.sslip.io/p/p-xc746`（登录后能看）。
> 改完 zip 用 `node tools/pack-club-plugin.mjs` 重打；广场页用
> `tools/plaza-publish-club-plugin.mjs` 发新版本（**要先停平台服务**，db 是内存里的）。
> 下面这份 `login.mjs` 留着当"不装插件、只要一把临时钥匙"的备选。

## 用之前要做的（管理员，只需一次）

平台侧改过 3 处（本仓已改好，需要部署到服务器才生效）：
1. `server/mcp-remote.mjs` —— 设备 token 的 scope 加上 `model:chat`
2. `server/app.mjs` —— 模型网关接受 `mcp_` 设备 token
3. `server/mcp-remote.mjs` —— 新增 `/api/mcp/device/revoke-self`（设备自己退出时作废自己）

另外 `web/device.html` 的授权提示改成"会消耗你自己的模型额度"（原文写"不占模型额度"，已不成立）。

部署：`bash deploy/deploy.sh --dry-run` 看一眼，再 `--when-idle`。只有前端的话用 `--static`。

## 同学怎么用

```bash
node login.mjs --url https://平台域名
```

输账号密码（密码框打星号），它会打印一个目录。然后：

```bash
DSH_HOME=<它打印的目录> dsh --patch <目录>/club.patch.yml
```

用完：

```bash
node login.mjs --logout --dir <那个目录>
```

## 它到底做了什么

```
账号密码 → POST /api/login（拿登录态，用完即弃）
        → 设备码三连（要码 → 授权 → 取 token）→ 拿到 mcp_…
        → 写一份临时 DSH 配置目录（settings.yaml / .credentials.yaml / club.patch.yml）
退出    → 通知服务器作废这把 token → 删掉目录
```

## 三条不能改的口径

1. **密码只过一次请求。** 不落盘、不进日志、不进命令行参数（`ps` 看得见）。JS 里清不掉内存，能做到的只是"不再持有"，别对外承诺"已抹除"。
2. **换的是设备 token，不是 pk_ 钥匙。** `POST /api/keys` 一生成就轮换，会把同学自己机器上的钥匙踢下线。设备 token 每次独立、能单独撤销。
3. **真正的销毁在服务器。** 只删本地文件不算 —— 盘上删掉的东西能恢复。所以退出顺序是"先作废、再删目录"。

## 还没验的

- **DSH 真机启动**：配置格式是从平台自己的 `applyPoolModel` 抄的、`--patch` 的形状和 `web/device.html` 里给的一致，但没有在真实的社团电脑上跑过一次。第一次装的时候要看着它起来。
- 平台上该怎么起 DSH（mac 的 App 和 Windows 的 CLI 不一样），启动命令要按那台电脑定。
