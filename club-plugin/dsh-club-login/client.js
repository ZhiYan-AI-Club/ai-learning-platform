/**
 * dsh-club-login · 浏览器半
 *
 * 把「平台账号」注册成 dsh 设置里的**一整页**（settings.section，id `club-login`），
 * 再给它配一个左栏图标（settings.section.icon，id 必须与 section 相同）。
 *
 * 2026-11-07 改：原来挂在 conversation.input.dock 的那张登录卡撤掉了。
 * 两个入口盯着同一份登录态，谁都不知道对方刚登录/退出，用户会看到
 * 「设置里已登录、输入框上方还在让你登录」。设置页是常驻入口，一个就够。
 * 独立页 /club-login 还在（宿主那半边发的），排障时仍然能用。
 *
 * 页面分四块，回答四个问题：连上没（自检）、还剩多少（额度）、连上了什么（工具）、
 * 怎么换人（登录/退出）。数据全部来自宿主那半边的同源接口，这半边不存任何凭据。
 */
// ⚠️ id 必须**等于 package.json 里的 name**（dsh-club-login）。
//
// 2026-10-30 这里写的是 "club-login"，结果前端报 "import failed（entry.fiber === void 0）"，
// web boot 失败还会触发 sanitizeProfile()，把用户整份 cordis.patch.yml 换掉。
// 2026-10-31 查清了：浏览器侧 ClientModuleSystem 用 stripClientSuffix(registration.id)
// 做判重的 key，宿主那张模块表的 row 是**包名**。两边对不上时，批量脚本跑完发现
// 「期望的 row 没注册」，就回退成「单资源 URL 再执行一遍同一个 bundle」——
// 第二次就撞 duplicate factory registration（dsh-client-modules/lib/client.js:702-708、743-775）。
// 所以：**改 id，别加"重复注册守卫"**（守卫会让第二次载入什么都不产出，又变回没有 fiber）。
//
// 注意上面说的是**模块 id**（dsh-club-login），和下面两个插槽的 id（club-login）是两码事。
window.__ModuleLoader__.load({
  id: "dsh-club-login",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    var React = require("react");
    var h = React.createElement;

    /** 只声明用得到的服务。少声明一个，取不到就是 "cannot get property … without inject"。 */
    var inject = ["slots"];

    // 颜色一律走 dsh 的主题变量，写死必跟亮/暗两套皮肤打架
    var C = {
      card: "var(--dsw-alias-bg-layer-1, #f6f7f9)",
      line: "var(--dsw-alias-border-l2, #e4e7ee)",
      ink: "var(--dsw-alias-label-primary, #14161a)",
      ink2: "var(--dsw-alias-label-secondary, #5b6272)",
      ink3: "var(--dsw-alias-label-tertiary, #8b91a0)",
      fill: "var(--dsw-alias-button-primary-fill, #4d6bfe)",
      onFill: "var(--dsw-alias-label-primary-inverted, #fff)",
      hover: "var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.045))",
      ok: "var(--dsw-alias-state-success-primary, #0f9d6a)",
      warn: "var(--dsw-alias-state-warning-primary, #b26a00)",
      err: "var(--dsw-alias-state-error-primary, #d9363e)",
      shadow: "var(--dsw-elevation-prominent, 0 10px 30px rgba(0,0,0,.12))"
    };
    var FONT = "-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif";

    // ── 请求 ────────────────────────────────────────────────────────────────
    function post(path, body) {
      return fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body || {})
      }).then(function (r) {
        return r.json().then(function (j) { return { ok: r.ok, status: r.status, j: j || {} }; });
      });
    }

    /** GET 的 404 也要能分辨：宿主还是旧版本时，这几条路由根本不存在。 */
    function get(path) {
      return fetch(path, { cache: "no-store" }).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (j) {
          return { ok: r.ok, status: r.status, data: j };
        });
      });
    }

    /** 导航项文字。设置页的 label 是个 thunk，切语言时 shell 会自己重读。 */
    function navLabel() {
      var lang = "";
      try { lang = String(navigator.language || "").toLowerCase(); } catch (e) { /* 老浏览器 */ }
      return lang.indexOf("zh") === 0 ? "平台账号" : "Club account";
    }

    /** 1.2 万 / 3.4 亿 —— 给 token 这种大数看 */
    function human(n) {
      var v = Number(n);
      if (!isFinite(v)) return "—";
      if (v >= 1e8) return (v / 1e8).toFixed(1) + " 亿";
      if (v >= 1e4) return (v / 1e4).toFixed(1) + " 万";
      return String(Math.round(v));
    }

    // 输入框：设置页比原来的卡片宽，但字号仍跟设置面板一致（12.5px）
    var inputStyle = {
      width: "100%", boxSizing: "border-box", padding: "8px 11px", font: "inherit",
      fontSize: "12.5px", color: C.ink, background: "transparent",
      border: "1px solid " + C.line, borderRadius: "8px", outline: "none"
    };
    var fieldStyle = { display: "flex", flexDirection: "column", gap: "6px" };
    var fieldLabelStyle = { fontSize: "12px", color: C.ink2, fontWeight: "500" };
    var hintStyle = { fontSize: "11.5px", color: C.ink3, lineHeight: "1.65" };

    function buttonStyle(filled, disabled) {
      return {
        flex: "0 0 auto",
        background: filled ? C.fill : C.hover,
        border: "1px solid " + (filled ? C.fill : C.line),
        color: filled ? C.onFill : C.ink,
        borderRadius: "8px", padding: "7px 16px", fontSize: "12.5px",
        fontWeight: filled ? "600" : "500",
        cursor: disabled ? "default" : "pointer",
        opacity: disabled ? 0.6 : 1,
        fontFamily: FONT
      };
    }

    function cardStyle() {
      return {
        padding: "14px", background: C.card, border: "1px solid " + C.line,
        borderRadius: "12px", boxShadow: C.shadow, display: "flex",
        flexDirection: "column", gap: "12px", fontFamily: FONT
      };
    }

    function CardTitle(props) {
      return h("div", { style: { display: "flex", alignItems: "baseline", gap: "8px" } },
        h("b", { style: { fontSize: "13px", color: C.ink } }, props.title),
        props.hint ? h("span", { style: { fontSize: "11.5px", color: C.ink3 } }, props.hint) : null,
        props.action ? h("span", { style: { marginLeft: "auto" } }, props.action) : null);
    }

    /** 左栏图标：一张证件卡。设置里已经有「账户」那一页，别再画个人形撞车。 */
    function ClubIcon(props) {
      var size = props && props.size ? props.size : 18;
      var active = !!(props && props.active);
      return h("svg", {
        width: size, height: size, viewBox: "0 0 24 24", fill: "none",
        stroke: "currentColor", strokeWidth: active ? 1.9 : 1.6,
        strokeLinecap: "round", strokeLinejoin: "round",
        "aria-hidden": "true", style: { display: "block" }
      },
        h("rect", { x: 3, y: 5.2, width: 18, height: 13.6, rx: 2.6 }),
        h("circle", { cx: 8.8, cy: 10.9, r: 1.9 }),
        h("path", { d: "M5.7 16c.5-1.5 1.7-2.3 3.1-2.3s2.6.8 3.1 2.3" }),
        h("path", { d: "M14.6 10.4h3.4M14.6 13.6h3.4" })
      );
    }

    function ClubSettingsPage() {
      var [status, setStatus] = React.useState(null);
      var [loadError, setLoadError] = React.useState("");
      var [busy, setBusy] = React.useState(false);
      var [error, setError] = React.useState("");
      var [note, setNote] = React.useState("");
      var [form, setForm] = React.useState({ base: "", username: "", password: "", device: "" });

      var [tools, setTools] = React.useState(null);       // { count, tools } | { unavailable }
      var [quota, setQuota] = React.useState(null);       // { available, quota|reason } | { unavailable }
      var [probe, setProbe] = React.useState(null);       // { ok, warn, steps } | { unavailable }
      var [probeBusy, setProbeBusy] = React.useState(false);
      var [remountBusy, setRemountBusy] = React.useState(false);
      var [quotaBusy, setQuotaBusy] = React.useState(false);
      // 在途请求的序号：退出登录时先 ++，让还没回来的 /status 结果自己作废。
      // 不加这个，点完「退出登录」那一瞬间回来的旧状态会把「已登录」盖回去 —— 实测能复现。
      var seq = React.useRef(0);

      function loadTools() {
        get("/club-login/api/tools").then(function (o) {
          if (o.status === 404) { setTools({ unavailable: true }); return; }
          if (!o.ok || !o.data) { setTools({ error: "读不到工具清单" }); return; }
          setTools(o.data);
        }).catch(function () { setTools({ error: "读不到工具清单" }); });
      }

      function loadQuota() {
        setQuotaBusy(true);
        get("/club-login/api/quota").then(function (o) {
          setQuotaBusy(false);
          if (o.status === 404) { setQuota({ unavailable: true }); return; }
          if (!o.ok || !o.data) { setQuota({ available: false, reason: "读不到额度" }); return; }
          setQuota(o.data);
        }).catch(function () { setQuotaBusy(false); setQuota({ available: false, reason: "读不到额度" }); });
      }

      var load = React.useCallback(function () {
        var mine = ++seq.current;
        get("/club-login/api/status").then(function (o) {
          if (mine !== seq.current) return;      // 期间退出/重新登录过，这份结果不算数
          if (!o.ok || !o.data) { setLoadError("连不上 dsh 的登录服务，刷新一次页面试试"); return; }
          var s = o.data;
          setStatus(s);
          setLoadError("");
          if (s.defaultUrl) {
            setForm(function (f) {
              return { ...f, base: f.base || s.defaultUrl, device: f.device || s.deviceName || "" };
            });
          }
          if (s.loggedIn) { loadTools(); loadQuota(); }
          else { setTools(null); setQuota(null); setProbe(null); }
        }).catch(function () { setLoadError("连不上 dsh 的登录服务，刷新一次页面试试"); });
      }, []);

      React.useEffect(function () { load(); }, [load]);

      // 独立页 /club-login 也能登录/退出。切回窗口时对一次状态，
      // 否则这边会一直显示打开设置那一刻的旧登录态。
      React.useEffect(function () {
        function sync() { if (document.visibilityState !== "hidden") load(); }
        document.addEventListener("visibilitychange", sync);
        window.addEventListener("focus", sync);
        return function () {
          document.removeEventListener("visibilitychange", sync);
          window.removeEventListener("focus", sync);
        };
      }, [load]);

      function submit() {
        if (!form.base || !form.username || !form.password) { setError("地址、账号、密码都要填"); return; }
        setBusy(true); setError(""); setNote("");
        post("/club-login/api/login", form).then(function (o) {
          setBusy(false);
          // 密码立刻从组件状态里清掉
          setForm(function (f) { return { ...f, password: "" }; });
          if (!o.ok) { setError(o.j.error || "登录失败"); return; }
          setNote("已登录" + (o.j.tools ? " · 挂上 " + o.j.tools + " 个工具" : ""));
          // 重新读一次 /status，而不是拿登录响应拼状态：模型清单、工具数、
          // 实际生效的平台地址都以宿主那份为准，少一处就能少一个对不上的地方。
          load();
        }).catch(function () { setBusy(false); setError("连不上 dsh，重开一次试试"); });
      }

      function logout() {
        setBusy(true); setError(""); setNote("");
        seq.current++;                            // 在途的 /status 立刻作废
        post("/club-login/api/logout", {}).then(function (o) {
          setBusy(false);
          if (!o.ok) { setError("退出失败"); return; }
          setStatus({ loggedIn: false, defaultUrl: form.base || (status && status.defaultUrl) || "" });
          setTools(null); setQuota(null); setProbe(null);
        }).catch(function () { setBusy(false); setError("退出失败"); });
      }

      function remount() {
        setRemountBusy(true); setNote("");
        post("/club-login/api/remount", {}).then(function (o) {
          setRemountBusy(false);
          if (o.status === 404) { setTools({ unavailable: true }); return; }
          if (!o.ok) { setNote(o.j.error || "重新挂载失败"); return; }
          setTools({ count: o.j.count || 0, tools: o.j.tools || [] });
          setNote("重新挂载完成 · " + (o.j.count || 0) + " 个工具");
        }).catch(function () { setRemountBusy(false); setNote("重新挂载失败"); });
      }

      function runProbe() {
        setProbeBusy(true); setNote("");
        get("/club-login/api/probe").then(function (o) {
          setProbeBusy(false);
          if (o.status === 404) { setProbe({ unavailable: true }); return; }
          if (!o.ok || !o.data) { setProbe({ error: "自检没跑起来" }); return; }
          setProbe(o.data);
        }).catch(function () { setProbeBusy(false); setProbe({ error: "自检没跑起来" }); });
      }

      var head = h("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
        h("h2", { style: { margin: 0, fontSize: "15px", fontWeight: "600", color: C.ink, fontFamily: FONT } }, "平台账号"),
        h("p", { style: { ...hintStyle, margin: 0 } },
          "用社团平台的账号登录，登录后当场多出平台模型和工具；退出登录会让服务器上那把钥匙一起作废。"));

      var wrap = function (children) {
        return h("div", {
          style: { maxWidth: "640px", display: "flex", flexDirection: "column", gap: "16px", fontFamily: FONT }
        }, [head].concat(children));
      };

      if (loadError) {
        return wrap([
          h("div", { key: "e", style: { padding: "12px 14px", background: C.card, border: "1px solid " + C.line,
            borderRadius: "12px", color: C.err, fontSize: "12.5px" } }, loadError),
          h("div", { key: "r" }, h("button", { type: "button", onClick: load, style: buttonStyle(false, false) }, "重试"))
        ]);
      }

      if (status === null) return wrap([h("div", { key: "l", style: hintStyle }, "正在读取登录状态…")]);

      var showBase = !status.defaultUrl;

      // ── 未登录：表单 ──
      var loginCard = h("div", { style: cardStyle() }, [
        h("div", { key: "platform", style: fieldStyle },
          h("span", { style: fieldLabelStyle }, "平台地址"),
          showBase
            ? h("input", {
                style: inputStyle, placeholder: "https://你的平台域名", value: form.base,
                autoComplete: "off", "aria-label": "平台地址",
                onChange: function (e) { setForm(function (f) { return { ...f, base: e.target.value.trim() }; }); }
              })
            : h("div", { style: { ...inputStyle, padding: "8px 11px", color: C.ink2,
                background: C.hover, wordBreak: "break-all" } }, status.defaultUrl)),
        h("div", { key: "user", style: fieldStyle },
          h("span", { style: fieldLabelStyle }, "账号"),
          h("input", {
            style: inputStyle, placeholder: "平台账号", value: form.username,
            autoComplete: "username", "aria-label": "账号",
            onChange: function (e) { setForm(function (f) { return { ...f, username: e.target.value }; }); }
          })),
        h("div", { key: "pass", style: fieldStyle },
          h("span", { style: fieldLabelStyle }, "密码"),
          h("input", {
            style: inputStyle, type: "password", placeholder: "平台密码", value: form.password,
            autoComplete: "current-password", "aria-label": "密码",
            onChange: function (e) { setForm(function (f) { return { ...f, password: e.target.value }; }); },
            onKeyDown: function (e) { if (e.key === "Enter") submit(); }
          })),
        h("div", { key: "device", style: fieldStyle },
          h("span", { style: fieldLabelStyle }, "设备名"),
          h("input", {
            style: inputStyle, placeholder: "这台电脑在平台上的名字，例如 社团电脑", value: form.device,
            autoComplete: "off", "aria-label": "设备名",
            onChange: function (e) { setForm(function (f) { return { ...f, device: e.target.value }; }); }
          }),
          h("span", { style: { ...hintStyle, fontSize: "11px" } }, "平台上按这个名字认设备；多台公用电脑时改成不同的名字")),
        error ? h("div", { key: "err", style: { color: C.err, fontSize: "12px" } }, error) : null,
        h("div", { key: "submit", style: { display: "flex", alignItems: "center", gap: "10px" } },
          h("button", { type: "button", disabled: busy, onClick: submit, style: buttonStyle(true, busy) },
            busy ? "登录中…" : "登录"),
          h("span", { style: { ...hintStyle, fontSize: "11px" } }, "密码只发给本机的 dsh，由宿主转给平台"))
      ]);

      // ── 已登录：状态 + 额度 + 工具 + 自检 ──
      var sessionCard = h("div", { style: cardStyle() }, [
        h("div", { key: "who" },
          CardTitle({
            title: "已登录 " + status.user + (status.name ? "（" + status.name + "）" : ""),
            hint: "",
            action: h("button", { type: "button", disabled: busy, onClick: logout, style: buttonStyle(false, busy) },
              busy ? "退出中…" : "退出登录")
          })),
        h("div", { key: "meta", style: { display: "grid", gridTemplateColumns: "auto 1fr", gap: "6px 12px",
          fontSize: "12px", color: C.ink3, wordBreak: "break-all" } }, [
          h("span", { key: "bp" }, "平台"),
          h("span", { key: "bv", style: { color: C.ink2 } }, status.base || status.defaultUrl || "—"),
          h("span", { key: "mp" }, "模型"),
          h("span", { key: "mv", style: { color: C.ink2 } },
            (status.models || []).length > 0 ? status.models.join("、") : "—"),
          h("span", { key: "ip" }, "闲置"),
          h("span", { key: "iv", style: { color: C.ink2 } },
            status.idleMinutes > 0
              ? "最后一次用模型起 " + status.idleMinutes + " 分钟没动静就自动退出"
              : "不自动退出")
        ]),
        note ? h("div", { key: "note", style: { fontSize: "12px", color: C.ok } }, note) : null,
        error ? h("div", { key: "err2", style: { color: C.err, fontSize: "12px" } }, error) : null
      ]);

      var quotaCard = h("div", { style: cardStyle() }, [
        h("div", { key: "t" },
          CardTitle({
            title: "今日额度",
            hint: quotaBusy ? "读取中…" : "",
            action: h("button", { type: "button", disabled: quotaBusy, onClick: loadQuota,
              style: buttonStyle(false, quotaBusy) }, "刷新")
          })),
        quota === null
          ? h("div", { key: "l", style: hintStyle }, "读取中…")
          : quota.unavailable
            ? h("div", { key: "u", style: hintStyle }, "宿主版本较旧，没有额度接口 —— 重启 dsh 后再看")
            : quota.available === false
              ? h("div", { key: "r", style: hintStyle }, "还读不到：" + (quota.reason || "平台没回"))
              : QuotaBody(quota.quota || {})
      ]);

      var toolsCard = h("div", { style: cardStyle() }, [
        h("div", { key: "t" },
          CardTitle({
            title: "平台工具",
            hint: tools && !tools.unavailable && !tools.error ? (tools.count || 0) + " 个" : "",
            action: h("button", { type: "button", disabled: remountBusy || !status.loggedIn, onClick: remount,
              style: buttonStyle(false, remountBusy || !status.loggedIn) }, remountBusy ? "挂载中…" : "重新挂载")
          })),
        tools === null
          ? h("div", { key: "l", style: hintStyle }, "读取中…")
          : tools.unavailable
            ? h("div", { key: "u", style: hintStyle }, "宿主版本较旧，没有这条接口 —— 重启 dsh 后再看")
            : tools.error
              ? h("div", { key: "e", style: { ...hintStyle, color: C.err } }, tools.error)
              : (tools.tools || []).length === 0
                ? h("div", { key: "0", style: hintStyle }, "一个都没挂上 —— 点「重新挂载」试一次")
                : h("div", { key: "list", style: { display: "flex", flexDirection: "column", gap: "8px" } },
                    (tools.tools || []).map(function (t) {
                      return h("div", { key: t.name, style: { display: "flex", flexDirection: "column", gap: "2px" } },
                        h("code", { style: { fontSize: "11.5px", color: C.ink } }, t.name),
                        h("span", { style: { ...hintStyle, fontSize: "11px" } },
                          String(t.description || "").slice(0, 110)));
                    }))
      ]);

      var probeCard = h("div", { style: cardStyle() }, [
        h("div", { key: "t" },
          CardTitle({
            title: "连接自检",
            hint: "发消息没反应时先点这个",
            action: h("button", { type: "button", disabled: probeBusy, onClick: runProbe,
              style: buttonStyle(false, probeBusy) }, probeBusy ? "检查中…" : "检查连接")
          })),
        probe === null
          ? h("div", { key: "l", style: hintStyle }, "还没检查过")
          : probe.unavailable
            ? h("div", { key: "u", style: hintStyle }, "宿主版本较旧，没有自检接口 —— 重启 dsh 后再看")
            : probe.error
              ? h("div", { key: "e", style: { ...hintStyle, color: C.err } }, probe.error)
              : h("div", { key: "steps", style: { display: "flex", flexDirection: "column", gap: "7px" } },
                  (probe.steps || []).map(function (s) {
                    return h("div", { key: s.id, style: { display: "grid", gridTemplateColumns: "16px 1fr auto", gap: "8px",
                      alignItems: "baseline", fontSize: "12px" } },
                      h("span", { style: { color: s.ok ? C.ok : C.err } }, s.ok ? "✓" : "✗"),
                      h("span", { style: { color: C.ink } },
                        s.label + "：",
                        h("span", { style: { color: s.ok ? C.ink2 : C.err } }, String(s.detail || ""))),
                      h("span", { style: { ...hintStyle, fontSize: "11px" } }, s.ms + " ms"));
                  }),
                  probe.warn
                    ? h("div", { style: { fontSize: "11.5px", color: C.warn, marginTop: "2px" } }, "⚠ " + probe.warn)
                    : null)
      ]);

      return wrap(status.loggedIn
        ? [sessionCard, quotaCard, toolsCard, probeCard]
        : [loginCard]);
    }

    /** 额度正文：已用 / 上限、进度条、降级提示、恢复时间。 */
    function QuotaBody(q) {
      var used = Number(q.tokensToday) || 0;
      var cap = Number(q.capTokens) || 0;
      var left = Number(q.leftTokens);
      if (!isFinite(left)) left = Math.max(0, cap - used);
      var pct = cap > 0 ? Math.min(100, Math.round((used / cap) * 100)) : 0;
      var barColor = q.exhausted ? C.err : pct >= 80 ? C.warn : C.ok;

      return h("div", { style: { display: "flex", flexDirection: "column", gap: "8px" } }, [
        h("div", { key: "nums", style: { display: "flex", alignItems: "baseline", gap: "8px", fontSize: "12.5px", color: C.ink } },
          h("b", null, human(left) + " token"),
          h("span", { style: { color: C.ink3, fontSize: "11.5px" } },
            "可用 · 今日已用 " + human(used) + " / " + human(cap))),
        h("div", { key: "bar", style: { height: "6px", borderRadius: "999px", background: C.hover, overflow: "hidden" } },
          h("div", { style: { width: pct + "%", height: "100%", background: barColor, borderRadius: "999px" } })),
        q.hint
          ? h("div", { key: "hint", style: { fontSize: "11.5px", color: C.warn } }, q.hint)
          : h("div", { key: "ok", style: { fontSize: "11.5px", color: C.ink3 } }, "额度够用，强模型正常"),
        h("div", { key: "note", style: { ...hintStyle, fontSize: "11px" } },
          (q.resetAt || "第二天早上 8 点额度自动恢复") + (q.quotaNote ? " · " + q.quotaNote : ""))
      ]);
    }

    function apply(ctx) {
      ctx.effect(function () {
        return ctx.slots.inject("settings.section", function () {
          return ctx.slots.register({
            name: "settings.section",
            id: "club-login",
            order: 40,
            label: navLabel
          }, ClubSettingsPage);
        });
      }, "club-login: 设置页");

      ctx.effect(function () {
        return ctx.slots.inject("settings.section.icon", function () {
          return ctx.slots.register({
            name: "settings.section.icon",
            id: "club-login",
            order: 40
          }, ClubIcon);
        });
      }, "club-login: 设置页图标");
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  }
});
