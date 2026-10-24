# 地区中转 Worker（Groq / Gemini 用）

## 部署（3 条命令，在你自己的 Cloudflare 账号里）
```bash
cd deploy/relay-worker
npx wrangler deploy                                  # 第一次会登录/授权
npx wrangler secret put RELAY_SECRET                 # 随便一串，例如 32 位随机
```
部署完给你一个地址，形如 `https://api-relay.<你>.workers.dev`。

## 验一下
```bash
curl https://api-relay.<你>.workers.dev/<SECRET>/groq/openai/v1/models \
  -H "authorization: Bearer gsk_..."
curl https://api-relay.<你>.workers.dev/<SECRET>/gemini/v1beta/openai/models \
  -H "authorization: Bearer <GEMINI_KEY>"
```
200 就成了。之后把地址给我，我改通道的 `baseURL`。

## 支持的前缀
| 前缀 | 转发到 |
|---|---|
| `groq` | `https://api.groq.com` |
| `gemini` | `https://generativelanguage.googleapis.com` |

要加别的上游，改 `src/index.js` 的 `UP` 表即可。
