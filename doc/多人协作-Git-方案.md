# 多人协作 / 平台内 Git 方案（GitHub 那套的可视化版）

> 状态：**P0 已上线 + 基础 P1（专用网页）已上线**（2026-09-29）｜ 建方案 2026-09-28
> 用户原话：「我打算给平台加一个多人协作管理平台，就类似 GitHub 的样子……给平台里面加个 Git，然后把它做成可视化界面，先给个方案」

---

## 决定（2026-09-28）

**背景（用户澄清，推翻了"需求还没出现"的判断）**：这个平台是**AI 社**用来一起学习、协作的；
社团本身就要多人做一个项目，所以「多人协作」不是可选项，是**平台的定位**。→ **做。**

**定位收敛**：做**「社团协作版 Git」**，不做 GitHub 复刻。社团真正需要的只有四件事：
1. 各拉一份、改动不互相覆盖、不丢；
2. 看得出**谁**改了什么（提交历史 + 逐行 diff）；
3. 改动**先过目再进主线**（分支 + 合并请求 + 评论 + 保护 main）；
4. **AI 帮着做上面三件事**（AI 自动提交 / AI 开合并请求 / AI 先评审）——**这条是平台独有优势**，
   也是做这件事最大的理由：AI 时代稀缺的不是"会写代码"，是"会协作、会评审、会管变更"。

**明确不做**（社团规模用不上，纯增维护负担）：多组织、fork 网络、CI/CD、Issues 看板、Release、权限矩阵。

**拟定默认值**（开工前最终点头；要改哪条说一声）：
1. **真 Git**（不是纯快照）—— 服务器已有 `git 2.43` + `git-http-backend`，容器镜像也装了 git；
2. **一个社团 = 一个组**（不做多组织）；
3. **MVP 做到「分支 + 合并请求」为止**（协作核心在这一层，不能只到"看历史"）；
4. 界面放独立 **`/code` 协作页**（不塞 dsh 侧栏）；
5. **先上 HTTPS 再开 push**（Basic 里的 token 不能明文裸奔）；
   > 2026-10-25 例外：他明确「现在不求 HTTPS」。push 已照常开放（长期 API 钥匙也能当密码），
   > 风险是明知的；哪天有域名再补证书，代码不用改（地址跟着访问域名走）。
6. 单仓上限 **20MB**，`data/git/` 纳入备份。

**分期**：P0 尖刀（真 Git 传输跑通）→ P1 可视化（历史/diff/回版 + AI 自动提交）
→ P2 协作（分支/合并请求/评论/保护 main）→ P3 按需（社团看板、公开仓上广场、AI 预评审）。

**前置两件（不管先做哪期都要办）**：`data/` 备份策略、HTTPS。
> 2026-10-25：他明确「现在不求 HTTPS」——这条前置只对 `data/` 备份仍然生效。

**另一条不写代码也要先想的事**：工具只是载体。要它不变成"只有社长一个人用"，
得同时定下**第一个真实社团项目 + "必须走合并请求"的硬规矩 + 每次改动有人过目**。

**开工状态**：**已开工并上线**（2026-09-29）——
> · `server/git-host.mjs`：裸仓 + `repos.json` + 权限 + Git 智能 HTTP（`git http-backend`）+ 只读 REST；
> · `/git/<id>.git` 用 HTTP Basic（账号 + 平台 token），已**真跑通** clone / commit / push；越权 401/403、匿名 401；
> · 网页：`web/code.html`（协作中心：列表 + 建仓）、`web/repo.html`（文件树 / 提交 / README / 克隆地址），首页导航加了「协作中心」；
> · 自检 `.runtime/test-git-host.mjs` 15 项 + `preflight.sh` 全绿；线上用真 token 建仓→clone→push→列表验证通过。
> · **还没做**：分支 / 合并请求 / 评论 / 团队 / 成员权限、AI 的 MCP 工具 + credential helper、HTTPS 前置。

---

## 0. 一句话

给每个「作品/项目」配上**真 Git 仓库**（服务器上放裸仓，容器里的 `git` 直接 clone/push），
外面套一层**可视化网页**（代码浏览 / 提交历史 / diff / 分支 / 合并请求 / 成员权限），
再给工作台里的 AI 一套 **MCP 工具 + 工作规矩**，让它自己会「提交 → 推分支 → 开合并请求」。
——不是再造一个 GitHub，而是把「多人一起做一个东西」这件事，嵌进学生本来就每天在用的 AI 工作台。

---

## 1. 目标与边界

**要做的**
- 一个项目可以被**多个人**同时做：各自改、能合并、看得见谁改了什么。
- 有「历史」：每次改动可回溯、可对比、可回退（现在只有广场的整包快照 v1/v2，粗）。
- 有「评审」：改完先提合并请求，别人（或 AI）看过再进主线。
- 全程**可视化**：不逼学生背 `git` 命令；但懂命令的人也能直接用真 `git`。

**不做的（这一期）**
- 不做公开 SaaS、不做 fork 网络 / star 生态、不追 GitHub 全功能。
- 不改 dsh 源码（沿用平台一贯边界：插件 / MCP / AGENTS.md）。
- 不做「实时协同编辑」（那是 Google Docs，不是 Git 的活）。

---

## 2. 现状可复用的东西（不是从零）

| 已有 | 怎么用上 |
|---|---|
| `data/instances/<账号>/workspace/`（宿主真目录，容器挂 `/work`） | 天然就是工作副本：在里面 `git clone` / `git commit` |
| 容器镜像已装 `git`（`deploy/docker/Dockerfile`） | AI 直接 `git`，不用另发工具 |
| `platform.token`（每实例一把、随实例回收） | 当 Git HTTP 的密码；关台即失效 |
| 账号系统 `auth.mjs` + `role`（student/admin） | 仓库归属与权限的底座 |
| `platform-mcp`（现有 publish/feedback/usage 工具） | 接着加 repo/PR 工具 |
| `server/community.mjs`（快照 v1/v2、`/p/<id>` 壳、点赞留言） | 广场 = 「发现/公开仓」，快照可退化成只读展示 |
| `server/projects.mjs`（文件→项目分组） | 「把项目变成仓库」的入口 |
| nginx（`server/nginx-routes.mjs`） | 反代 `/git/` 到平台服务，同域同证书 |
| `tools/gen-changelog.mjs`、`.runtime/*` 自检 | 发版与门禁照旧 |

**服务器已确认**：`git version 2.43.0`、`/usr/lib/git-core/git-http-backend` 都在 —— 真 Git 协议可直接用。

---

## 3. 两个关键选择

### 选择 A：真 Git，还是只做「版本快照」？

| | 真 Git（推荐） | 纯快照（社区那套） |
|---|---|---|
| 历史 | 每次提交，粒度细 | 整包 v1/v2，粗 |
| 合并 | 分支 + merge / 冲突可解 | 只能整包覆盖 |
| 学生学到 | **真技能**（Git 是现代开发基本盘） | 只有"存版本" |
| AI 协作 | `git` 命令天然可用 | 要自造接口 |
| 代价 | 要实现 Git HTTP 传输 | 几乎零代价 |

→ **推荐真 Git**：容器本来就装了 git，服务器也有 `git-http-backend`，实现成本比想象低；而且「教学生用 Git」本身就是教学目标。

### 选择 B：Git 传输怎么走？

| 方案 | 做法 | 评价 |
|---|---|---|
| **HTTP Smart（推荐）** | `git-http-backend` CGI + 平台 token 认证，同域 `/git/` | 复用 nginx/账号体系，容器 `git clone` 就能用 |
| SSH | 给每人生成 deploy key / restricted shell | 要管 key、要额外端口与守卫，重 |
| 自造 HTTP 协议 | Node 手写 upload-pack/receive-pack 报文 | 重复造轮子，易错 |
| 只读静态（dumb HTTP） | 直接发 `objects/` | 不能 push，废 |

→ **推荐 HTTP Smart**：标准、稳、nginx 反代即可；push 用 HTTP Basic（用户名=账号，密码=平台 token）。

---

## 4. 总体架构

```
浏览器（平台页面 /code、/repo、/pr）
        │  cookie 登录态
        ▼
┌───────────────────────────────┐        ┌──────────────────────────────┐
│  平台服务 server/（Node 零依赖）│        │  nginx                        │
│   REST: /api/repos/*  /api/pr/* │◀──────▶│  /git/*  → 平台 9000          │
│   Git 网关: /git/*（smart http）│        │  同域、同证书、client_max_body│
└──────────────┬────────────────┘        └──────────────────────────────┘
               │ spawn git-http-backend          ▲
               ▼                                  │ git clone/push (Basic: 账号+token)
   data/git/repos/<id>.git（裸仓）                │
   data/git/repos.json（元数据）          ┌──────┴───────┐
   data/git/prs/<id>.json（合并请求）      │ 学生容器      │
                                          │  /work 工作区 │
                                          │  dsh + AI     │──MCP──▶ 平台 REST
                                          │  git（已装）  │
                                          └──────────────┘
```

要点：
- **裸仓在服务器**，工作副本在各自容器的 `/work` 里；服务器只存 `.git`，不存工作副本。
- **同域**：`/git/` 与 `/api/` 都走平台服务（nginx 反代），不需要新域名/端口/证书。
- **AI 走两条路**：`git` 命令直接操作工作副本（推送用注入的 credential helper 带 token）；
  平台级动作（建仓、开 PR、拉列表）走 MCP → REST。

---

## 5. 数据模型（都放 `data/git/`，JSON + 裸仓）

```jsonc
// data/git/repos.json
{
  "version": 1,
  "repos": [
    {
      "id": "r-1a2b3c",            // 短 id（页面/接口用）
      "owner": "again",            // 个人仓主人；团队仓则为 null
      "org": "gaoer-3ban",         // 团队/班级 id（个人仓为 null）
      "name": "贪吃蛇",             // 仓库名（URL 里用 slug）
      "slug": "tanshishe",
      "desc": "一个用方向键玩的贪吃蛇",
      "visibility": "org",         // public | org | private
      "defaultBranch": "main",
      "createdAt": 1790000000000,
      "members": [ { "user": "again", "role": "owner" },
                   { "user": "whh",   "role": "write" } ],   // read|write|admin
      "archived": false,
      "bytes": 123456,             // 定期由 git count-objects 更新
      "lastPushAt": 1790000000000
    }
  ]
}

// data/git/orgs.json —— 班级/团队
{ "version": 1,
  "orgs": [ { "id": "gaoer-3ban", "name": "高二(3)班", "owner": "teacher-x",
              "members": [ { "user": "teacher-x", "role": "admin" },
                           { "user": "again", "role": "member" } ],
              "createdAt": 1790000000000 } ] }

// data/git/prs/<repoId>.json —— 合并请求（一个仓一份）
{ "nextNumber": 3,
  "prs": [ { "number": 1, "title": "加上暂停按钮", "body": "空格暂停",
             "author": "whh", "source": "feat/pause", "target": "main",
             "state": "open",           // open|merged|closed
             "createdAt": 0, "mergedAt": null, "mergedBy": null,
             "comments": [ { "user": "again", "at": 0, "text": "箭头再大一点" } ] } ] }
```

- **仓库 id**：`r-` + 6 位随机（和社区 `p-xxxx` 一个风格，避免中文名进路径）。
- **仓库名**可以是中文（显示用），URL 用 slug（拼音/自填）；不做也行，用 id 最稳——**建议先用 id**。
- 议题（Issues）本期不做，模型先留位（`data/git/issues/<repoId>.json`）。

---

## 6. 权限模型（够用就好）

- 三种角色：`read`（能看/能 clone）、`write`（能 push 分支）、`admin`（改设置/加人/删仓）。
- 个人仓：主人 = admin；其他人按需加。
- 团队仓：`org.admin` 自动 admin；`org.member` 默认 write。
- 可见性：`public`（广场可见可 clone）/ `org`（仅团队成员）/ `private`（仅成员）。
- **保护 `defaultBranch`**（默认开）：谁都不能直推 `main`，只能走合并请求（老师/管理员可关）。
- 平台 `admin` 对所有仓有兜底 admin（排障用）。

认证分两种：
- **网页**：沿用 cookie 会话。
- **Git**：HTTP Basic，`用户名=账号`，`密码=平台 token`（就是实例里 `platform.token`，关台即失效）；
  容器里平台写一个 `credential.helper` 读这个文件，AI 不用看见明文。

---

## 7. Git HTTP 网关（最关键的一段，约 150 行）

```
GET  /git/<owner>/<repo>.git/info/refs?service=git-upload-pack     → 克隆/拉取
POST /git/<owner>/<repo>.git/git-upload-pack                        → 拉取
POST /git/<owner>/<repo>.git/git-receive-pack                       → 推送
```

1. 解析 Basic → 账号；查该账号对这个仓的权限（upload 要 read，receive 要 write 且非保护分支）。
2. 用 `child_process.spawn`（**参数数组，绝不拼 shell**）起 `git http-backend`，
   env 给 `GIT_PROJECT_ROOT=data/git/repos`、`GIT_HTTP_EXPORT_ALL=0`、`PATH_INFO`、`REQUEST_METHOD`、`QUERY_STRING`、`REMOTE_USER`。
3. `req` 管道进 stdin；**注意 `Content-Encoding: gzip` 要 inflate**（git 会压）；解析 CGI 响应头 → 回给客户端。
4. 推送后：更新 `repos.json` 的 `lastPushAt`，发通知（可选），触发自检（可选）。
5. 裸仓建时设 `git config http.receivepack true`，关闭 hooks，`core.hooksPath=/dev/null`。

**nginx**：`location /git/ { proxy_pass http://127.0.0.1:9000; client_max_body_size 50m; proxy_request_buffering off; }`
（现有 `nginx-routes.mjs` 是生成式的，加一段即可。）

> 备选：`git clone` 也可走 `dumb http`（只读）用于"看代码"，但 push 必须 smart，所以直接 smart 一步到位。

---

## 8. REST API（给网页和 MCP 共用）

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/repos` | 我的 / 团队的 / 公开的（分 tab） |
| POST | `/api/repos` | 新建仓（name/desc/visibility/org） |
| GET | `/api/repos/:id` | 概览（README、默认分支、成员、克隆地址） |
| GET | `/api/repos/:id/tree?ref&path` | 文件树 |
| GET | `/api/repos/:id/blob?ref&path` | 文件内容（带语法高亮/渲染） |
| GET | `/api/repos/:id/commits?ref&path&page` | 提交历史 |
| GET | `/api/repos/:id/commit/:sha` | 单次提交 + diff |
| GET | `/api/repos/:id/compare?base&head` | 分支/提交对比 diff |
| GET | `/api/repos/:id/branches` | 分支 / 标签 |
| POST | `/api/repos/:id/pr` | 开合并请求 |
| GET | `/api/repos/:id/prs?state` | 合并请求列表 |
| GET | `/api/repos/:id/pr/:n` | 详情（含 diff、评论） |
| POST | `/api/repos/:id/pr/:n/comment` | 评论 |
| POST | `/api/repos/:id/pr/:n/merge` | 合并（`--no-ff`，冲突则回人话提示） |
| POST | `/api/repos/:id/pr/:n/close` | 关闭 |
| GET/POST | `/api/repos/:id/members` | 成员与角色 |
| GET | `/api/orgs` `POST /api/orgs` | 团队/班级（later） |

实现原则（沿用平台风格）：零依赖、`execFile("git", [...])`、所有输出限长、错误回人话、每次请求现读 `repos.json`（改完即生效、不重启）。

---

## 9. 可视化界面（新增 `web/` 页面）

| 页面 | 内容 | 复用 |
|---|---|---|
| `code.html` | 「协作中心」首页：我的仓 / 团队仓 / 公开仓；新建仓；最近动态 | 首页卡片风格、广场的列表样式 |
| `repo.html` | 仓库主页：README 渲染 + 文件树（可点进目录）+ 最新提交 + 分支切换 + 成员 + **克隆地址（一键复制）** + **「在工作台打开」按钮** | `view.html` 的渲染器、设计 token |
| `repo-commit.html` | 提交详情：改了哪些文件 + 逐行 diff（增/删着色） | 自研简单 diff 渲染 |
| `pr.html` | 合并请求：列表 / 详情（diff + 评论 + 合并按钮）；冲突时给"去工作台解决"的引导 | 同上 |
| （改造）`community.html` | 广场增加「来自代码仓」一类；公开仓可一键 clone 到自己的团队 | 现有广场 |

界面原则（和平台一致）：
- **不逼学生打命令**：克隆地址、建分支、开 PR 都有按钮；命令只作为"进阶"折叠显示。
- **AI 提示优先**：每个空状态都给"让 AI 帮你……"的入口（比如"让 AI 把这个项目推上仓库并开一个合并请求"）。
- 不引外部前端库（老设备 + 零依赖）；diff / 树 / 语法高亮都自研最小实现。

---

## 10. AI 协作（这是本平台和 GitHub 的差异点）

- **MCP 新工具**（`packages/platform-mcp`）：
  `repo_list` / `repo_create` / `repo_clone_info` / `pr_open` / `pr_list` / `pr_comment` / `repo_members`。
  Git 本身不用包工具——AI 用 bash 里的 `git` 就行。
- **AGENTS.md v13**（新增一节「多人协作的规矩」）：
  改完先 `git add -A && git commit`；**不直推 main**，推功能分支（`feat/xxx`）→ 用工具开合并请求；
  钥匙不写进代码/日志；冲突先在工作台 `git merge` 解决再推。
- **注入 credential helper**：平台起台时在实例 `~/.gitconfig` 写
  `[credential "http://…/git"] helper = "!f(){ echo username=<账号>; echo password=$(cat $DSH_HOME/platform.token); }; f"`，
  AI `git push` 无需手工登录，且 token 不进命令行历史。
- **可选（后期）**：平台侧「AI 先评审」——push 后拿 diff 调 `llm-gateway` 给一段人话意见，挂到 PR 上。

---

## 11. 分期与验收（每期都能独立验收）

| 期 | 内容 | 验收（可测） |
|---|---|---|
| **P0 尖刀**（0.5–1 天） | 裸仓 + `/git/` smart http + token 认证；容器能 clone/push | 容器内 `git clone/push` 成功；越权 push → 401；别人 read 不到 private 仓 |
| **P1 可视化 MVP**（2–3 天） | 建仓/列表/仓库主页（README+树+提交+diff）；克隆地址；`code.html`/`repo.html`；AGENTS v13 + credential helper | 学生建仓 → AI 推上去 → 网页看到历史与逐行 diff |
| **P2 协作**（3–5 天） | 团队/班级（org）、成员权限、分支、合并请求 + 评论 + 合并、保护 main | 两人同仓：A 推分支开 PR，B 评论并合并；冲突有引导 |
| **P3 质量/社交**（按需） | 议题、动态、公开仓上广场、AI 预评审、通知 | 广场出现公开仓；PR 上有 AI 意见 |
| **P4 进阶**（可选） | push 自检（跑 `.runtime` 类脚本）、发布 Release、webhook | push 后自动跑检查并在 PR 上显示结果 |

P0 只碰服务器一处新模块 + nginx 一段；**不 restart 实例、不动 dsh**，风险最低。

---

## 12. 风险与对策

| 风险 | 对策 |
|---|---|
| 命令注入 / 路径穿越 | 一律 `execFile` 参数数组；仓库 id 白名单正则；`GIT_PROJECT_ROOT` 下只认 `.git` 目录 |
| token 泄露（URL/日志） | 用 Basic + credential helper；不把 token 拼进 remote URL；日志脱敏 |
| 误删/误推 | 保护 `main`；删仓只软删（`archived`）并保留裸仓；定期备份 `data/git/` |
| 资源（2c4g） | 限制单仓大小（建议 20MB）与并发 clone；`git gc` 定期跑；大文件建议用发布而非 Git |
| 无 HTTPS 时 Basic 明文 | 2026-10-25 他拍板「现在不求 HTTPS」，push 已开放 —— 风险已知；有域名再补证书，代码不用改 |
| 冲突不会解 | 不做网页级冲突编辑，明确引导"去工作台让 AI 帮你 merge" |
| 与广场重复 | 广场退化为"公开仓的展示层/发现层"，仓库是唯一的版本真相 |
| 备份遗漏 | `data/` 目前不在 deploy 的备份范围；需给 `data/git/` 单独备份与保留策略 |

---

## 13. 待你拍板

1. **真 Git（推荐）** 还是先做"版本快照可视化"？（真 Git 才有分支/合并/PR）
2. 仓库归属：**个人仓 / 班级（团队）仓 / 都要**？团队由谁建（老师还是管理员）？
3. **MVP 范围**：先 P0+P1（看代码/历史/diff/推分支），PR 与团队放 P2 —— 可以吗？
4. 界面放哪：独立 **`/code` 协作中心页（推荐）**，还是塞进 dsh 工作台侧栏？
5. ~~要不要先把 HTTPS 上了再开 push？~~ **已答（2026-10-25）：先不求 HTTPS，push 照开。**
6. 单仓大小上限 / 落盘保留：按社区那套（单文件 2MB、整包 4MB），Git 放宽到 **20MB/仓**？

拍完这 6 条，我按 P0 → P1 的顺序做，每期都配 `.runtime` 自检 + 真跑一次再上线。

---

## 14. 命名与协作模型（2026-09-29 用户定，已上线）

### 叫法改了
- 这个中心叫「**开发中心**」（不叫"协作中心"）。
- 里面每一个叫「**项目**」（不叫"仓库"）。
- 页面：`web/code.html`（开发中心：项目列表 + 新建）、`web/repo.html`（项目主页：文件/提交/说明/组员）；首页导航「开发中心」。

### 组长邀请制
- 每个项目有且只有一个**组长**（owner，建项目的人）。
- **只有组长能邀请组员**；被邀请的人在**消息通知**里点「同意」后才成为组员（`write`，能拉取/提交/推送）。
- 组长可随时**移出组员**（对方会收到通知）；平台管理员兜底。
- 数据：`repo.members[{user,role}]` + `repo.invites[{id,user,by,state}]`（pending/accepted/declined/revoked）。

### 消息通知（每人一份）
- 存储：`data/notify/<账号>.json`；接口 `GET /api/notifications`、`POST /api/notifications/read`。
- 目前承载：**项目邀请**（同意/拒绝，在首页铃铛 🔔 里操作）、**被移出项目**。
- 预留：任务提醒、评论、点赞以后都走这一套。
- 隐私：只能看/改自己的（接口按登录账号取文件）。

### 接口（在 `/api/repos/<id>/…` 下）
| 方法 | 路径 | 谁能做 |
|---|---|---|
| GET | `/members` | 任何能看项目的人（待处理邀请只有组长/管理员看得到） |
| POST | `/invites` `{user}` | **组长 / 平台管理员** |
| POST | `/invites/:inviteId/accept`、`/decline` | **被邀请人本人** |
| POST | `/members/:user/remove` | 组长 / 平台管理员 |

### 自检
`.runtime/test-git-host.mjs` 30 项（含"邀请接口走 HTTP 路径"这条，专门挡接线错）、
`.runtime/test-notify.mjs` 11 项；`preflight.sh` 全绿；线上用真钥匙验证过「建项目→邀请→对方收到通知」。

---

## 15. AI 贡献图：AI 认"功能"，Git 认"数字"（2026-09-29 上线）

**要的是什么**：把项目拆成一个个**功能节点**，每个节点上标出**谁贡献的**，画成图。

**关键分工（这件事能成立的原因）**：
> **AI 只做语义** —— 把每次提交归到一个功能节点；**Git 只做计量** —— 谁、几次提交、多少行。
> 绝不让 AI 数数（小模型数不清，也不公平）。

**为什么免费小模型就够**：这是**分类/打标签**（提交说明 + 改了哪些文件 → 一个功能名），不是生成。
实测：线上 3 次提交，**魔搭 DeepSeek-V4.1-Flash 2.0 秒**给出 3 个功能节点，归属全对（免费）。

**流程**（`server/ai-contrib.mjs`）：
1. `git log --numstat` 收提交（sha / 作者 / 说明 / 文件 / ±行数）；
2. 一次调用免费模型 → `{features:[{id,name}], map:{sha:功能id}}`（容忍 ```json 包裹和废话）；
3. **纯函数聚合**：每功能 → 每人几次提交、多少行、主要贡献者；
4. 落 `data/git/ai/<项目>.json`，**缓存键 = head sha**（没新提交不重算）；
5. **兜底**：模型挂了 / JSON 不合法 → 按顶层目录确定性归属，图照样出得来。

**接口**：`GET /api/repos/:id/contrib`（读缓存）、`POST /api/repos/:id/contrib/scan`（**组长**触发，强制重算）。

**界面**：项目页「**贡献**」页签 → SVG 自绘**「功能 ↔ 贡献者」二分图**（节点=功能，颜色=主要贡献者，
连线粗细=改动行数）；组长有「AI 识别贡献 / 重新识别」。

**红线**：只给项目成员看，**不做排名、不打分**（沿用平台原则）；页面写明"AI 可能认错，可重新识别"。

**自检**：`.runtime/test-ai-contrib.mjs` 17 项（假模型：解析 / 聚合 / 缓存 / 兜底 / 守恒），`preflight.sh` 全绿。

**以后可以加**：Gource 那种"代码树生长"视频挂项目页；功能节点接任务中心（一个功能一个任务）；AI 预评审 diff。

---

## 16. 图即数据：`graph.json` + AI 只提建议 + 人能改（2026-09-29 上线）

> 用户原话：「我们自己定一个图的结构，让那个模型填完之后自己去更改这个格式化图表，然后也可以手动更改。」

**为什么改**：§15 那版是"每次让模型现算"，图**积累不下来、人改不了、AI 一跑就冲掉**。改成
**图是一份结构化数据**（graph-as-data）：

```jsonc
// data/git/graph/<项目>.json（平台侧；以后可提交进仓库，真正随 Git 版本化）
{ "nodes": [
  { "id": "move", "name": "角色移动", "desc": "方向键控制",
    "paths": ["player/", "input.js"],     // ← 灵魂：归属按它算，不用模型猜
    "source": "human", "updatedBy": "admin", "updatedAt": 0 } ],
  "edges": [] }
```

**三条铁规矩**：
1. **`graph.json` 是唯一真相**：页面渲染、AI 更新、人工编辑都读写它；
2. **归属数字由 Git 按 `paths` 现算**（最长前缀匹配到文件，逐文件加 ±行数）——**改图不用叫模型**；
3. **AI 只提 patch，`source:"human"` 的节点绝不覆盖**：AI 返回 `{add, update, remove}`，
   以"待确认"显示，点「应用」才写；`applyPatch` 里遇到 human 节点直接跳过。

**接口**（都在 `/api/repos/<id>/graph…`）：
| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/graph` | 图 + 现算归属 + `canEdit` |
| POST | `/graph` `{nodes}` | **人工保存**：改动/新增的节点标 `source:"human"` |
| POST | `/graph/ai` | 空图→AI 生成；非空→**只返回建议 patch**（不落盘） |
| POST | `/graph/apply` `{patch}` | 应用建议（human 节点自动让路） |

**界面**：项目页「功能图」页签 —— 平时是「功能 ↔ 贡献者」二分图；点「编辑图」进编辑态
（改名 / 改 `paths` / 删 / 加）；「AI 识别功能 / AI 更新建议」出建议条 → 应用 / 忽略。

**实测（线上真免费模型）**：3 次提交 → 魔搭模型 **2.3s** 生成 3 个功能节点
（角色移动 / 计分系统 / 开始菜单，paths 全对）；人工改名后标 `human`；再次 AI 建议 + 应用，
**人工节点原样保留 ✅**。

**自检**：`.runtime/test-graph.mjs` 17 项（路径归属 / 人工标 human / AI 建议 / **人工不被覆盖** / graphView），
`.runtime/test-ai-contrib.mjs` 17 项；`preflight.sh` 全绿。

**待办**：`edges`（功能依赖）现在只存不用；把 `graph.json` 提交进仓库（真·随 Git 版本化）；
功能节点接任务中心。
