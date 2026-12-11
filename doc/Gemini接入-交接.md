# 交接：让平台用上 Gemini（或别的境外模型）

> 写给下一个会话的我：这份是**背景 + 结论 + 待办**，照着做就行，别再从零查一遍。

## 一、现状（2026-11-07 实测，别重复踩）

| 检查 | 结果 |
|---|---|
| 服务器位置 | 香港（AS132203 Tencent Cloud） |
| 直连 `generativelanguage.googleapis.com` | **400 `User location is not supported for the API use`** |
| 走 OpenRouter 的 `google/gemini-3.8-flash` | **403 `This model is not available in your region`** |
| 走 OpenRouter 的 `google/gemma-4-31b:free` | 400，同上（地区） |
| 已有的 gemini key（`data/platform/llm-keys.json`） | 存在（53 字符），**不是 key 的问题** |

**结论：这是地区封锁，换 key、换账号都没用。** 只有让请求从受支持地区出去才有戏。

## 二、已经做完的替代方案（不用再做）

- 池子里加了 `commandcode` 通道（`deepseek/deepseek-v4.1-flash-fast`，走 again 自己的 coding plan key），
  `allowUsers: ["again"]`，排免费链第一位；
- 作品 `课内复习` 的默认 model：`api-light` → `pool-free` → **`ch:commandcode`**（2026-11-08 他定，
  改动在作品源码 `~/Desktop/个人学习助手/课内复习/index.html` 的 `currentModel()`；要重新发布才生效）。

所以**除非必须要 Gemini 这个模型，否则这个任务可以先不做**。

## 二·五、2026-11-08 凌晨：两条路都试过了，**暂时走不通**

### 试过 1：机场订阅搬到服务器（失败）

- 订阅来自他 ClashX 的配置（`iKuuu_V2` → `wwa5r.no-mad-world.club/link/...?clash=3`）；
- 服务器能拉到（HTTP 200 / 494KB / **46 个节点**：HK 11、JP 18、SG 3、KR 1，**没有美国**）；
- 装 mihomo v1.19.33 跑起来后，所有节点都报：

```
dial …hk01-ae5.entry.v51124-6.qpon:19276 → dns resolve failed: couldn't find ip
```

- **根因**：这套机场的节点域名靠订阅里的私有 DNS 解析
  （`nameserver-policy: "+.v51124-6.qpon" → tcp://e2388…fyi:8080`）。
  那台 DNS 主机在服务器上**能解析、8080 也通**，但查节点域名**返回空** ——
  只认国内客户端来源，境外服务器问不出来。
- 结论：**机场节点离不开国内网络，不能搬到境外服务器用。**
  （服务器上的 mihomo 与订阅文件已清理，没有残留进程。）

### 试过 2：用他的 Mac 当跳板（未做，判断为不值）

可行但要：Mac 上开一个本地 SOCKS/HTTP 端口（他现在是 TUN 模式，7890 已关）+
服务器反向 SSH 连回来 + Mac 必须常开。为了一个 Gemini，多两个故障点，不值。

### 关键事实（别再搞混）

| 机器 | 出口 | 说明 |
|---|---|---|
| 他的 Mac | 142.249.36.141（**美国·洛杉矶**，TUN 模式） | 只影响本机，服务器用不到 |
| 平台服务器 | 43.128.43.12（**香港**） | Google 按地区拒 |
| 美国服务器 | **不存在**（他从来没有过，之前那句“连起来了”指的是 VPN 连通） | — |

### 结论

**没有境外机器之前，Gemini 这条路封死。** 不要再尝试“把机场搬到服务器”或“用 Mac 当跳板”。
真要做，唯一干净的解法是**租一台境外小 VPS（美/日/新，$3~5/月）**，在它上面跑 3proxy/squid，
平台侧按第三节 B 接（`undici` ProxyAgent，只对 gemini 通道生效）。

替代方案已经有了：`commandcode` 通道（他自己的 coding plan 钥匙，`deepseek/deepseek-v4.1-flash`），
作品的 model 也已改成 `pool-free`，日常够用 —— **Gemini 属于“锦上添花”，不是阻塞项**。

## 三、要做的话，两条路

### A. 服务器上跑 mihomo（clash 内核），订阅 → 本地 SOCKS5

前提：一份机场订阅链接（ikuuu 之类），且账号允许非客户端环境使用、节点在美国/新加坡。

1. 装内核（Linux amd64），把订阅转成配置：
   ```bash
   # 下载 mihomo，写 config.yaml：
   #   mixed-port: 7890
   #   proxy-providers: { sub: { type: http, url: <订阅链接>, interval: 3600 } }
   #   proxy-groups: [ { name: auto, type: url-test, use: [sub], url: https://www.gstatic.com/generate_204, interval: 300 } ]
   #   rules: [ { MATCH, auto } ]
   ./mihomo -d /etc/mihomo            # 或做成 systemd 服务
   ```
2. 验证：
   ```bash
   curl -s -m 15 --socks5-hostname 127.0.0.1:7890 \
     "https://generativelanguage.googleapis.com/v1beta/models?key=$GEMINI_KEY"
   # 期望：{"models":[...]}，不再是 User location is not supported
   ```
3. **改网关代码**（关键，别想当然）：Node 的 `fetch` **不读** `HTTPS_PROXY`，
   必须在 `server/llm-gateway.mjs` 里给需要代理的通道加一个 `proxy: "socks5://127.0.0.1:7890"`
   字段，调用处改成 `undici` 的 `ProxyAgent`（`new Agent({ connect: { proxy } })` 或 `ProxyAgent`），
   并**只对这条通道生效** —— 别的通道走直连，别让一个代理拖累全池。
4. 验收：
   - 网关点名叫通道：`model: "ch:gemini"` 返回 200；
   - `/v1/pool` 里 `gemini` 变 `ready: true`；
   - 关掉 mihomo 时，其它通道**照常工作**（代理故障不能连坐）。

### B. 一台境外小 VPS 跑 squid / 3proxy（**2026-11-08 起这是首选**）

他已经有一台美国服务器，所以不用买机场订阅：在那台机器上跑一个 3proxy/squid 或 mihomo，
平台侧只把 Gemini 的请求指过去。比 A 更稳、少一个第三方依赖。

步骤：
1. 美国机器上开一个**只监听内网/白名单 IP** 的 SOCKS5（别对公网裸奔，至少加账号密码 + 防火墙只放平台 IP `43.128.43.12`）；
2. 平台这边按 A 的第 3 步改网关（`undici` 的 `ProxyAgent`，只对 gemini 通道生效）；
3. 验证命令同 A 的第 2 步（`curl --socks5-hostname`）。

## 四、风险（先看再动手）

- **订阅设备数限制**：很多机场限制同时在线的设备/IP，服务器上常驻可能挤掉你自己的客户端；
- **常驻进程**：mihomo 挂了要有人知道（加 systemd + 健康检查，别让它静默失败）；
- **影响面**：一定要做成"按通道开启"，失败时快速回退到直连通道；
- **key/订阅**：都别写进仓库，订阅读下来放 `/etc/ai-platform.env` 或 `data/platform/`（和现有 key 同处）。

## 五、做完了回来更新这份

- 如果做了 A/B：在这里补"最终用哪条、验证命令、怎么关掉"；
- 如果决定不做：把第三节整段删掉，只留一句"2026-11 决定不做，用 commandcode 兜底"。
