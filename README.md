# AI 学习平台（校内）

> 目标：把 dsh 改造成**学校自己管的多租户 AI 开发/学习平台**。
> 方案底稿：`个人知识库/项目决策记录/校内AI开发平台-设想与完整方案.md`（尚未立项，本仓库是动手的第一步）

## 当前阶段

**阶段 0：本机跑通链路**（2026-09-18 起）

先在**这台 Mac** 上把「域名 → nginx → 后端服务」跑通，等学校服务器批下来再整体平移过去。
域名备案走不通个人名义（未成年），正式上线时以学校主体备案。

## 目录

```
dev/            本地开发环境（不进生产）
  nginx/        nginx 配置（故意不装进 /usr/local/etc）
  server/       后端服务
  scripts/      启停脚本
doc/            设计与决策文档
.runtime/       运行时产物：pid / 日志（已 gitignore）
```

## 怎么跑

```bash
dev/scripts/dev-up.sh      # 拉起后端 + nginx
open http://localhost:8080                                   # 浏览器里看
curl --resolve ai.test:8080:127.0.0.1 http://ai.test:8080/   # 验证「域名 → nginx → 后端」
dev/scripts/dev-down.sh    # 停掉
```

`--resolve` 是本地验证的关键：它让 curl **假装** `ai.test` 解析到 127.0.0.1，
不需要改 `/etc/hosts`、不需要 sudo，就能验证域名链路。

## 待办 / 待定

- [ ] 确认真实域名与注册商 → 替换 nginx `server_name`，并让浏览器也能认这个域名
- [ ] 平台外壳选型（多租户怎么实现 —— 方案 §3.4 待拍板 #9）
- [ ] 学校服务器接入（方案 §15 #7）
