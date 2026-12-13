(() => {
  const $ = (s) => document.querySelector(s),
    root = $("#meter"),
    preview = window.orbitDemo;
  const esc = (v) =>
    String(v ?? "").replace(
      /[&<>"']/g,
      (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
    );
  const n = (x) => Number(x).toLocaleString("en-US"),
    compact = (x) =>
      x >= 1e6 ? (x / 1e6).toFixed(2) + "M" : x >= 1e4 ? (x / 1000).toFixed(1) + "K" : n(x);
  const money = (x, precision = 9) =>
    x == null
      ? "未知"
      : "$" + Number(x).toLocaleString("en-US", { maximumFractionDigits: precision, minimumFractionDigits: 2 });
  const stamp = (t) => new Date(t + 28800000).toISOString().slice(0, 16).replace("T", " "),
    sum = (a, k) => a.reduce((v, r) => v + (+r[k] || 0), 0);
  const periods = { day: "每日", week: "每周一", month: "每月", "5h": "滚动 5 小时" };
  let data,
    cfg,
    days = 14,
    who = "",
    model = "",
    page = 0,
    dirty = false,
    tab = new Map([["settings", "settings"], ["members", "user"]]).get(new URLSearchParams(location.search).get("tab") ?? location.hash.slice(1)) || "overview",
    saved = "",
    draft = {}, grantUser = "", grantMessage = "";
  const button = (id, text, cl = "") =>
    `<button type="button" class="${cl}" data-act="${esc(id)}">${esc(text)}</button>`;
  const options = (items, val) =>
    items
      .map((i) => {
        const [k, l] = Array.isArray(i) ? i : [i, i];
        return `<option value="${esc(k)}" ${k === val ? "selected" : ""}>${esc(l)}</option>`;
      })
      .join("");
  const bar = (v, color = "var(--accent)") =>
    `<div class="track"><i style="width:${Math.min(100, Math.max(0, v * 100 || 0))}%;background:${color}"></i></div>`;
  const table = (heads, rows) =>
    rows.length
      ? `<div class="scroll"><table><thead><tr>${heads.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((v) => `<td>${v}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
      : '<p class="empty">当前范围暂无记录</p>';
  const panel = (title, body, aside = "") =>
    `<section class="orbit-panel stack"><div class="row spread"><h2>${title}</h2>${aside}</div>${body}</section>`;
  const groups = (rows, k) => {
    const map = new Map();
    for (const r of rows) {
      if (!map.has(r[k])) map.set(r[k], []);
      map.get(r[k]).push(r);
    }
    return [...map].sort((a, b) => sum(b[1], "tokens") - sum(a[1], "tokens"));
  };
  const ratio = (a) =>
    a.length
      ? ((100 * a.filter((x) => x.status >= 200 && x.status < 300).length) / a.length).toFixed(1) + "%"
      : "—";
  const amount = (a, precision) =>
    a.every((r) => r.usd == null) && a.length
      ? "未知"
      : money(sum(a, "usd"), precision) + (a.some((r) => r.usd == null) ? " *" : "");
  const metric = (label, value, detail, hero = false) =>
    `<div class="orbit-panel metric ${hero ? "hero" : ""}"><small>${label}</small><strong class="value">${value}</strong><small>${detail}</small></div>`;
  function overview(a) {
    const total = sum(a, "tokens"),
      input = sum(a, "miss") + sum(a, "hit"),
      lat = a.filter((r) => Number.isFinite(r.ms));
    const metrics =
      metric("总用量 · Token", compact(total), "输出 " + compact(sum(a, "out")), true) +
      metric("折算金额 · USD", amount(a, 2), a.filter((r) => r.usd == null).length + " 条未定价") +
      metric("请求次数", n(a.length), "成功率 " + ratio(a)) +
      metric(
        "缓存命中率",
        input ? ((100 * sum(a, "hit")) / input).toFixed(1) + "%" : "—",
        "平均响应 " + (lat.length ? (sum(lat, "ms") / lat.length / 1000).toFixed(2) + " s" : "—"),
      );
    const byDay = new Map(groups(a, "day")),
      dates = Array.from({ length: days }, (_, i) =>
        stamp(data.now - (days - 1 - i) * 86400000).slice(0, 10),
      );
    const peak = Math.max(1, ...dates.map((d) => sum(byDay.get(d) || [], "tokens"))),
      keys = ["miss", "hit", "out"],
      labels = ["未缓存输入", "缓存命中", "输出"],
      colors = ["var(--accent)", "var(--mint)", "#a5b4ec"];
    const chart = dates
      .map((d) => {
        const b = byDay.get(d) || [],
          msg = d + " · " + n(sum(b, "tokens")) + " Token · " + amount(b);
        return `<div class="column" tabindex="0" data-tip="${esc(msg)}" aria-label="${esc(msg)}">${keys.map((k, i) => `<i style="height:${(100 * sum(b, k)) / peak}%;background:${colors[i]}"></i>`).join("")}</div>`;
      })
      .join("");
    const plot = panel(
      "用量趋势",
      `<div class="row">${labels.map((l, i) => `<small><i class="dot" style="background:${colors[i]}"></i>${l} ${compact(sum(a, keys[i]))}</small>`).join("")}</div><div class="plot">${chart}</div><div class="row spread"><small>${dates[0].slice(5)}</small><small id="tip">每日峰值 ${compact(peak === 1 && !total ? 0 : peak)}</small><small>${dates.at(-1).slice(5)}</small></div>`,
      button("tab:days", "按日明细 →", "link"),
    );
    const models = groups(a, "model");
    const mix = panel(
      "模型分布",
      models
        .slice(0, 5)
        .map(([m, b], i) => {
          const p = sum(b, "tokens") / (total || 1);
          return `<div><div class="row spread"><button class="link truncate" data-act="model:${esc(m)}">${esc(m)}</button><small>${(100 * p).toFixed(1)}%</small></div>${bar(p, colors[i % 3])}</div>`;
        })
        .join("") || '<p class="empty">暂无模型数据</p>',
      `<small>${models.length} 个模型</small>`,
    );
    return (
      `<div class="metrics">${metrics}</div><div class="grid wide">${plot}${mix}</div>` +
      summary(a, data.admin && !who ? "user" : "model")
    );
  }
  const availableRoutes = () => (data.config?.maps || []).filter((m) => {
    const i = data.config.channels.findIndex((c) => c.id === m.channel);
    return data.config.channels[i]?.enabled && data.ready[i] && [m.input, m.cache, m.output].every(Number.isFinite);
  }).sort((a, b) => a.model.localeCompare(b.model) || a.channel.localeCompare(b.channel));
  function grantForm() {
    if (!grantUser) return "";
    const routes = availableRoutes();
    const choices = routes.map((m, i) => [i, `${m.model} · ${data.config.channels.find((c) => c.id === m.channel).name}`]);
    return panel(`为 ${esc(grantUser)} 开通模型`, routes.length ? `<form id="grantForm" class="stack"><p class="muted">只列已启用、已配置凭据和计价的路线。保存会同时授权所选路线并设置额度；同账号、同模型、同周期的个人规则会被替换，其他规则仍然生效。至少填写一项额度。</p><div class="fields"><label>模型与渠道<select name="route" required>${options([["", "选择模型与渠道"], ...choices], "")}</select></label><label>周期<select name="period">${options(Object.entries(periods), "day")}</select></label><label>Token 上限<input name="tokens" type="number" min="1" step="1" max="1000000000000" placeholder="可留空"></label><label>折算金额上限（USD）<input name="usd" type="number" min="0.000001" max="10000000" step="any" placeholder="可留空"></label></div><div class="row"><button class="primary" type="submit">保存授权与额度</button><output id="grantStatus" role="status"></output></div></form>` : '<p class="empty">暂无可开通路线，请先在网关配置里启用渠道并填好模型计价。</p>', button("grant-cancel", "关闭", "link"));
  }
  function summary(a, key) {
    const title = { user: "成员用量", model: "模型用量", channel: "渠道用量", day: "每日明细" }[key];
    const g = groups(a, key);
    if (key === "user" && data.admin) {
      const seen = new Set(g.map(([u]) => u));
      for (const u of data.members) if ((!who || who === u) && !seen.has(u)) g.push([u, []]);
    }
    if (key === "day") g.sort((x, y) => y[0].localeCompare(x[0]));
    const manage = key === "user" && data.admin;
    const compactMembers = manage && tab === "user";
    const grants = compactMembers ? new Map() : null;
    if (grants) for (const m of data.config.maps) for (const user of m.allowUsers || []) {
      if (!grants.has(user)) grants.set(user, new Set());
      grants.get(user).add(m.model);
    }
    return (manage ? grantForm() + (grantMessage ? `<p class="notice" role="status">${esc(grantMessage)}</p>` : "") : "") + panel(
      compactMembers ? "成员与模型权限" : title,
      (compactMembers ? '<p class="muted">授权与用量分开显示。点击成员名可查看用量；点击「开通模型」可同时配置授权和额度。</p>' : "") + table(
        compactMembers ? ["成员", "模型授权", "请求", "总 Token", "折算金额", "操作"] : [title.slice(0, 2), "请求", "成功率", "未缓存输入", "缓存命中", "输出", "总 Token", "折算金额", ...(manage ? ["操作"] : [])],
        g.map(([k, b]) => {
          const name = key === "user" || key === "model" ? button(key + ":" + k, k, "link") : esc(k);
          const act = data.members.includes(k) ? button("grant:" + k, "开通模型", "link") : "—";
          if (compactMembers) {
            const models = [...(grants.get(k) || [])].sort();
            return [name, models.length ? `<span class="pill" title="${esc(models.join("、"))}">已授权 ${models.length} 个</span>` : '<small>未授权</small>', b.length ? n(b.length) : "—", b.length ? n(sum(b, "tokens")) : "—", b.length ? amount(b, 2) : "—", act];
          }
          return [name, n(b.length), ratio(b), ...["miss", "hit", "out", "tokens"].map((t) => n(sum(b, t))), amount(b), ...(manage ? [act] : [])];
        }),
      ),
      `<small>${g.length} ${compactMembers ? "位成员" : "项 · 按北京时间"}</small>`,
    );
  }
  function details(a) {
    const start = page * 25;
    return panel(
      "请求明细",
      table(
        [
          "时间",
          ...(data.admin ? ["成员", "渠道"] : []),
          "模型",
          "未缓存输入",
          "缓存命中",
          "输出",
          "Token",
          "折算金额",
          "响应",
          "状态",
          "来源",
        ],
        a
          .slice(start, start + 25)
          .map((r) => [
            stamp(r.at),
            ...(data.admin ? [esc(r.user), esc(r.channel)] : []),
            esc(r.model),
            ...[r.miss, r.hit, r.out].map((v) =>
              v == null || r.pending || r.source === "上界暂计" ? "—" : n(v),
            ),
            n(r.tokens),
            money(r.usd),
            r.ms == null ? "—" : n(r.ms) + " ms",
            r.pending ? "待核算" : esc(r.status),
            r.source,
          ]),
      ),
      `<div class="row"><small>${a.length ? start + 1 : 0}–${Math.min(start + 25, a.length)} / ${a.length}</small>${page ? button("prev", "上页") : ""}${start + 25 < a.length ? button("next", "下页") : ""}</div>`,
    );
  }
  function quota() {
    const gauge = (v, limit, fmt) => {
      if (limit == null) return "不限";
      const p = limit ? v / limit : 1;
      return `<span class="${p >= 0.8 ? "warn" : ""}">${fmt(v)} / ${fmt(limit)}</span>${bar(p, p >= 0.8 ? "var(--warn)" : "var(--mint)")}<small>余 ${fmt(Math.max(0, limit - v))}</small>`;
    };
    return panel(
      "聚合额度",
      `<p class="notice">仅统计 Orbit 网关请求，历史请求不抵扣。</p>` +
        table(
          ["成员", "模型", "周期", "Token", "折算金额", "下次释放 / 重置"],
          data.budgets
            .filter((r) => (!who || who === r.user) && (!model || r.model === "*" || model === r.model))
            .map((r) => [
              esc(r.user),
              r.model === "*" ? "全部模型" : esc(r.model),
              periods[r.period],
              gauge(r.used, r.tokens, n),
              gauge(r.spent, r.usd, money),
              r.reset ? stamp(r.reset) : "—",
            ]),
        ),
      data.admin ? button("tab:settings", "调整规则", "link") : "",
    );
  }
  let discovery = "";
  function settings() {
    const field = (path, label, value, type = "text", choices) =>
      `<label>${esc(label)}${choices ? `<select data-field="${path}">${options(choices, value)}</select>` : `<input data-field="${path}" type="${type}" ${type === "number" ? 'min="0" step="any"' : ""} value="${esc(value)}">`}</label>`;
    const members = data.members,
      channels = cfg.channels.map((c) => [c.id, c.name]);
    const cards = cfg.channels
      .map((c, i) => {
        const f = (k, l, t, o) => field(`channels.${i}.${k}`, l, c[k], t, o);
        return panel(
          esc(c.name),
          `<div class="row spread"><span class="pill">${data.ready[i] && c.base === data.config.channels[i].base ? "凭据已配置" : "待绑定凭据"}</span><small>${c.id === "relay" ? "POOL_RELAY_KEY · POOL_RELAY_BASE" : c.id === "goat" ? "Command Code 现有凭据 / POOL_GOAT_KEY" : "复用当前上游凭据"}</small></div>${c.id === "relay" ? f("base", "兼容 OpenAI 的 Base URL", "url") : `<div class="note">${esc(c.base)}</div>`}<div class="fields">${f("priority", "优先级", "number")}${f("weight", "权重", "number")}${f("fee", "固定月费 USD", "number")}</div>`,
          f("enabled", "调度", null, [
            [false, "停用"],
            [true, "启用"],
          ]),
        );
      })
      .join("");
    const lists = ["maps", "limits"]
      .map((key, j) =>
        panel(
          j ? "03　成员与模型限额" : "02　模型映射与计价",
          `<p class="muted">${j ? "默认规则按人独立计数。个人同模型、同周期规则覆盖默认，其余规则叠加。留空不限，0 禁用，任一触顶即停。" : "从上游发现的模型先登记，不自动放行。每个模型须配置完整计价、为目标账号设置额度并授权。相同平台 ID 跨渠道共用额度。"}</p>` +
            cfg[key]
              .map((r, i) => {
                const f = (k, l, t, o) => field(`${key}.${i}.${k}`, l, r[k], t, o);
                return `<div class="item stack"><div class="fields">${j ? f("user", "适用成员", null, [["*", "每位成员"], ...members]) + f("model", "平台 ID（* 为全部）") + f("period", "重置周期", null, Object.entries(periods)) + f("tokens", "Token 上限", "number") + f("usd", "美元上限", "number") : f("channel", "来源", null, channels) + f("model", "平台模型 ID") + f("upstream", "上游模型 ID") + f("input", "输入", "number") + f("cache", "缓存", "number") + f("output", "输出", "number") + f("maxField", "上游输出参数", null, ["max_tokens", "max_completion_tokens"]) + `<label>授权账号（未选即不开放）<select multiple size="3" data-field="maps.${i}.allowUsers">${members.map((u) => `<option value="${esc(u)}" ${r.allowUsers?.includes(u) ? "selected" : ""}>${esc(u)}</option>`).join("")}</select></label>`}${button(`remove:${key}:${i}`, "移除", "link warn")}</div></div>`;
              })
              .join(""),
          button("add:" + key, j ? "＋ 添加限额" : "＋ 添加模型") + (j ? "" : ` ${button("discover", "从上游发现模型")} <output id="discovery" role="status">${esc(discovery)}</output>`),
        ),
      )
      .join("");
    draft.user ??= who || members[0];
    draft.model ??= model || cfg.maps[0]?.model || "";
    draft.input ??= 1000;
    draft.output ??= 500;
    const sim = panel(
      "04　试算一次请求",
      `<p class="muted">使用当前表单与聚合账本，检查授权及额度；不发上游请求、不检查密钥、不扣费。</p><div class="fields">${field("draft.user", "成员", draft.user, null, members)}${field("draft.model", "平台模型 ID", draft.model)}${field("draft.input", "输入上界", draft.input, "number")}${field("draft.output", "最大输出", draft.output, "number")}${button("simulate", "试算")}</div><output id="sim" role="status"></output>`,
    );
    return `<div class="notice">新模型默认不开放；保存后授权立即生效，旧模型池不受影响。密钥仅由服务端配置。数字越小越优先，同级按权重分配。</div><div class="row spread"><h2>01　上游渠道</h2><small>已填固定月费合计 ${money(sum(cfg.channels, "fee"))} / 月 · 非实际账单</small></div><div class="grid">${cards}</div>${lists}${sim}<div class="orbit-panel row spread footer"><output id="feedback" role="status">${esc(saved || `版本 ${cfg.revision} · ${dirty ? "未保存" : cfg.updated ? stamp(cfg.updated) + " " + cfg.actor : "初始配置"}`)}</output><div class="row">${button("undo", "撤销修改")}${button("save", preview ? "保存到预览" : "保存配置", "primary")}</div></div>`;
  }
  function render() {
    if (!data.admin && ["settings", "channel", "user"].includes(tab)) tab = "overview";
    const tabs = [
      ["overview", "总览"],
      ...(data.admin
        ? [
            ["user", "成员"],
            ["channel", "渠道"],
          ]
        : []),
      ["model", "模型"],
      ["days", "按日"],
      ["requests", "请求明细"],
      ["quota", "额度"],
      ...(data.admin ? [["settings", "网关配置"]] : []),
    ];
    const a = data.rows.filter((r) => (!who || who === r.user) && (!model || model === r.model)),
      config = tab === "settings";
    const filters = `<div class="row orbit-filters">${data.admin ? `<select aria-label="成员" id="who">${options([["", "全部成员"], ...new Set([...data.members, ...data.rows.map((r) => r.user)])], who)}</select>` : ""}<select aria-label="模型" id="model">${options([["", "全部模型"], ...new Set([...data.rows.map((r) => r.model), ...data.budgets.map((b) => b.model).filter((m) => m !== "*")])], model)}</select>${
      tab !== "quota"
        ? `<select id="days" aria-label="范围">${options(
            [7, 14, 30, 90].map((d) => [d, `近 ${d} 天`]),
            days,
          )}</select>`
        : ""
    }${button("refresh", "刷新")}</div>`;
    root.innerHTML =
      `<div class="row spread"><div><div class="eyebrow">ORBIT　/　${config ? "CONTROL" : "USAGE"}</div><div class="row"><h1>${config ? "网关配置" : "用量分析"}</h1><span class="pill">${preview ? "演示数据 · 不联网" : data.admin ? "全平台" : "仅自己"}</span></div></div>${config ? button("tab:overview", "← 返回分析") : filters}</div><nav class="tabs">${tabs.map(([k, l]) => `<button data-act="tab:${k}" aria-current="${tab === k}">${l}${k === "settings" && dirty ? " •" : ""}</button>`).join("")}</nav>` +
      (config
        ? settings()
        : tab === "overview"
          ? overview(a)
          : tab === "requests"
            ? details(a)
            : tab === "quota"
              ? quota()
              : summary(a, tab === "days" ? "day" : tab)) +
      (!config
        ? `<div class="row spread"><small>北京时间 · ${stamp(data.now)} · * 仅合计已定价记录，折算金额并非实际账单。</small>${preview ? "" : `<a class="action" href="/api.html">我的 API Key ↗</a>`}</div>`
        : "");
    root.setAttribute("aria-busy", "false");
    root.querySelector("[aria-current=true]")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  async function api(query, payload) {
    if (preview) return preview(query, payload);
    const res = await fetch(
      "/api/subscriptions?" + query,
      payload
        ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }
        : {},
    );
    if (res.status === 401) throw Error("请先登录平台");
    const body = await res.json();
    if (!res.ok) throw Error(body.error || "读取失败");
    return body;
  }
  let seq = 0;
  async function load() {
    const ticket = ++seq;
    try {
      const result = await api("days=" + days);
      if (ticket !== seq) return;
      data = result;
      if (!dirty) cfg = structuredClone(data.config);
      render();
    } catch (err) {
      if (data) alert(err.message);
      else {
        root.textContent = err.message;
        root.insertAdjacentHTML("beforeend", button("refresh", "重新加载"));
        root.setAttribute("aria-busy", "false");
      }
    }
  }
  root.oninput = (e) => {
    const el = e.target;
    if (!el.dataset.field) return;
    const [key, index, k] = el.dataset.field.split(".");
    const value =
      el.multiple ? [...el.selectedOptions].map((o) => o.value) : el.type === "number"
        ? el.value === ""
          ? null
          : Number(el.value)
        : k === "enabled"
          ? el.value === "true"
          : el.value;
    $("#sim").textContent = "";
    if (key === "draft") {
      draft[index] = value;
      return;
    }
    cfg[key][index][k] = value;
    dirty = true;
    saved = "";
    $("#feedback").textContent = "有未保存的修改";
  };
  root.onchange = (e) => {
    const el = e.target;
    if (el.dataset.field || el.closest("#grantForm")) return;
    page = 0;
    if (el.id === "days") {
      days = Number(el.value);
      return load();
    }
    if (el.id === "who") who = el.value;
    if (el.id === "model") model = el.value;
    render();
  };
  root.onfocusin = root.onmouseover = (e) => {
    if (e.target.closest("[data-tip]")) $("#tip").textContent = e.target.closest("[data-tip]").dataset.tip;
  };
  root.onsubmit = async (e) => {
    if (e.target.id !== "grantForm" || !data.admin || !grantUser) return;
    e.preventDefault();
    const f = new FormData(e.target), target = $("#grantStatus");
    const route = f.get("route") === "" ? null : availableRoutes()[Number(f.get("route"))];
    const tokens = f.get("tokens") === "" ? null : Number(f.get("tokens"));
    const usd = f.get("usd") === "" ? null : Number(f.get("usd"));
    if (!route || (tokens === null && usd === null)) { target.textContent = "请选择模型并至少填写一项额度。"; return; }
    if (dirty) { target.textContent = "网关配置有未保存的修改，请先保存或撤销。"; return; }
    const next = structuredClone(data.config), user = grantUser, period = f.get("period");
    const mapping = next.maps.find((m) => m.channel === route.channel && m.model === route.model);
    const rule = { user, model: route.model, period, tokens, usd };
    const i = next.limits.findIndex((l) => l.user === user && l.model === route.model && l.period === period);
    if (i >= 0 && !window.confirm(`替换 ${user} 的 ${route.model}（${periods[period]}）个人额度？`)) return;
    if (i >= 0) next.limits[i] = rule;
    else next.limits.push(rule);
    mapping.allowUsers = [...new Set([...(mapping.allowUsers || []), user])];
    root.inert = true;
    try {
      const result = await api("", next);
      cfg = structuredClone(result);
      data.config = result;
      grantUser = "";
      grantMessage = `已保存 ${user} 的 ${route.model} 授权与${periods[period]}额度。`;
      render();
      await load();
    } catch (err) { target.textContent = err.message; }
    finally { root.inert = false; }
  };
  root.onclick = async (e) => {
    const el = e.target.closest("[data-act]");
    if (!el) return;
    const [action, ...rest] = el.dataset.act.split(":"),
      value = rest.join(":");
    if (action === "grant" && data.admin && data.members.includes(value)) {
      grantUser = value;
      grantMessage = "";
      render();
      $("#grantForm select")?.focus();
      return;
    }
    if (action === "grant-cancel") { grantUser = ""; render(); return; }
    if (action === "refresh") return load();
    if (action === "prev" || action === "next") page += action === "prev" ? -1 : 1;
    else page = 0;
    if (action === "tab") {
      tab = value;
      if (tab === "settings") draft = {};
    }
    if (action === "user") {
      who = value;
      tab = "model";
    }
    if (action === "model") {
      model = value;
      tab = "requests";
    }
    if (action === "add" || action === "remove") {
      dirty = true;
      saved = "";
      const key = rest[0];
      if (action === "remove") cfg[key].splice(+rest[1], 1);
      else
        cfg[key].push(
          key === "maps"
            ? { channel: "goat", model: "orbit:", upstream: "", input: null, cache: null, output: null, allowUsers: [], maxField: "max_tokens" }
            : { user: who || "*", model: model || "*", period: "month", tokens: null, usd: null },
        );
    }
    if (action === "undo") {
      cfg = structuredClone(data.config);
      dirty = false;
      saved = "";
    }
    if (action === "discover") {
      const target = $("#discovery");
      root.inert = true;
      target.textContent = "正在读取上游模型目录…";
      try {
        const { upstreams } = await api("discover", { channels: cfg.channels });
        let added = 0;
        for (const { channel, models } of upstreams) for (const upstream of models) {
          if (cfg.maps.length >= 1000 || cfg.maps.some((m) => m.channel === channel && m.upstream === upstream)) continue;
          cfg.maps.push({ channel, model: "orbit:" + upstream, upstream, input: null, cache: null, output: null, allowUsers: [], maxField: "max_tokens" });
          added++;
        }
        dirty ||= added > 0;
        saved = "";
        discovery = `新增 ${added} 个待核模型，保存后登记。` + upstreams.map((r) => `${cfg.channels.find((c) => c.id === r.channel)?.name}：${r.status === 200 ? r.models.length + " 个" : r.status === "not-configured" ? "未绑定凭据" : "发现失败（" + r.status + "）"}`).join(" · ");
        render();
      } catch (err) { target.textContent = err.message; }
      finally { root.inert = false; }
      return;
    }
    if (action === "simulate" || action === "save") {
      const target = action === "save" ? $("#feedback") : $("#sim");
      root.inert = true;
      try {
        if (action === "simulate") {
          const r = await api("simulate", { config: cfg, ...draft });
          target.textContent =
            r.status === 429
              ? "拒绝 · 已触顶或剩余额度不足"
              : r.status === 403 ? "拒绝 · 此账号未获授权"
              : r.status === 503
                ? "未就绪，请检查额度、计价和渠道开关"
                : "允许 · " + r.route.map((x) => x.channel + " " + money(x.usd)).join(" → ");
          return;
        }
        cfg = await api("", cfg);
        dirty = false;
        saved = preview ? "已保存到本次预览，刷新后重置" : "配置已保存 · 仅获授权账号可调用";
        return await load();
      } catch (err) {
        target.textContent = err.message;
        return;
      } finally {
        root.inert = false;
      }
    }
    render();
    if (action === "add")
      root.querySelector(`[data-field="${value}.${cfg[value].length - 1}.model"]`)?.focus();
  };
  window.addEventListener("beforeunload", (e) => {
    if (dirty && !preview) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  load();
})();
