/* API 钥匙页（2026-10-23）
   数据全部来自 /api/keys（后端只回自己的）；管理员额外拉 /api/keys/all。
   原则：
     · 明文钥匙**只在生成那一刻**出现在页面上，刷新就没了 —— 所以生成后要显眼地提示"现在复制"；
     · 重新生成 / 停用都要二次确认（旧的立刻失效，程序会断）；
     · 不做花活：没有框架、没有依赖，出错了就把后端那句话显示出来。 */
(function () {
  var S = { data: null, token: null };

  function h(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
      .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function when(ts) {
    if (!ts) return "还没用过";
    try { return new Date(ts).toLocaleString("zh-CN", { hour12: false }); } catch (e) { return String(ts); }
  }
  function api(path, opts) {
    return fetch(path, Object.assign({ credentials: "same-origin", cache: "no-store" }, opts || {}))
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (j) {
          if (!r.ok) throw new Error((j && j.error) || ("接口返回 " + r.status));
          return j;
        });
      });
  }
  function copy(text, btn) {
    function done() {
      if (!btn) return;
      var old = btn.textContent;
      btn.textContent = "已复制";
      setTimeout(function () { btn.textContent = old; }, 1400);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallback(); });
    } else fallback();
    function fallback() {
      var ta = document.createElement("textarea");
      ta.value = text; ta.style.position = "fixed"; ta.style.opacity = "0";
      document.body.appendChild(ta); ta.select();
      try { document.execCommand("copy"); done(); } catch (e) {}
      ta.remove();
    }
  }

  function renderBase() {
    var d = S.data;
    document.getElementById("baseURL").textContent = d.baseURL || "（没拿到）";
    var key = S.token || "<你的钥匙>";
    document.getElementById("example").textContent =
      'curl ' + (d.baseURL || "https://…/v1") + '/chat/completions \\\n' +
      '  -H "Authorization: Bearer ' + key + '" \\\n' +
      '  -H "Content-Type: application/json" \\\n' +
      '  -d \'{"model":"api-light","messages":[{"role":"user","content":"你好"}]}\'';
    renderDsh(d.baseURL || "https://…/v1", key);
  }

  /* dsh 接入（2026-10-25）：和平台内部实例用**同一份**路线声明。
     两处必须一起看：改这里之前先看 server/mymodel.mjs 的 applyPoolModel —— 那边是权威口径。 */
  function renderDsh(base, key) {
    var model = function (id, name, extra) {
      return '        - id: ' + id + '\n' +
        '          name: "' + name + '"\n' +
        '          contextWindow: 300000\n' +
        '          maxTokens: 384000\n' +
        '          input: [text, image]\n' +
        '          reasoningEfforts: false\n' + (extra || '');
    };
    document.getElementById("dshSettings").textContent =
      'llm-pi-ai:\n' +
      '  providers:\n' +
      '    platform:\n' +
      '      apiKeyEnv: PLATFORM_POOL_KEY\n' +
      '      displayName: "模型池"\n' +
      '      api: openai-completions\n' +
      '      baseURL: ' + base + '\n' +
      '      models:\n' +
      model('pool', '免费模式 · Agnes 3.0 Flash（魔搭兜底）') +
      model('pool-paid', '稳定模式 · DeepSeek V4.1 Flash（每天有额度）') +
      'agent-default-model:\n' +
      '  provider: platform\n' +
      '  model: pool';
    document.getElementById("dshCreds").textContent =
      'version: 1\nrefs:\n  PLATFORM_POOL_KEY: ' + key;
  }

  function renderKey() {
    var d = S.data, box = document.getElementById("keyBox");
    if (S.token) {
      box.innerHTML =
        '<div class="kline"><b>已生成 —— 现在复制，关掉就看不到了</b><span class="pui-badge">只显示一次</span></div>' +
        '<div class="kbox" style="margin-top:8px"><code id="newToken">' + h(S.token) + '</code></div>' +
        '<div class="kline" style="margin-top:10px">' +
        '<button class="pui-btn pui-btn--primary" type="button" data-act="copyToken">复制钥匙</button>' +
        '<span class="knotice">你的程序里填这把。刷新页面后只显示前几位。</span></div>';
      return;
    }
    if (!d.key) {
      box.innerHTML =
        '<p class="knotice" style="margin:0 0 10px">还没有钥匙。生成一把，它会一直有效（除非你停用或重新生成）。</p>' +
        '<button class="pui-btn pui-btn--primary" type="button" data-act="new">生成钥匙</button>';
      return;
    }
    var k = d.key;
    box.innerHTML =
      '<div class="kline">' +
      '<code class="kval">' + h(k.prefix) + '…</code>' +
      '<span class="pui-badge">' + (k.billTo === "platform" ? "平台账" : "记你自己") + '</span>' +
      '<span style="flex:1"></span>' +
      '<button class="pui-btn" type="button" data-act="rotate">重新生成</button>' +
      '<button class="pui-btn pui-btn--ghost" type="button" data-act="revoke">停用</button></div>' +
      '<div class="kgrid" style="margin-top:10px">' +
      '<div>生成时间<br><span class="kval">' + h(when(k.createdAt)) + '</span></div>' +
      '<div>最后使用<br><span class="kval">' + h(when(k.lastUsedAt)) + '</span></div>' +
      '<div>计费<br><span class="kval">' + (k.billTo === "platform" ? "平台账（不占你的额度）" : "你自己") + '</span></div>' +
      '</div>' +
      '<p class="knotice" style="margin:10px 0 0">页面只显示前几位。程序里用的完整钥匙只在生成时出现一次 —— 忘了就重新生成。</p>';
  }

  function renderBill() {
    var d = S.data, box = document.getElementById("billBox");
    var u = d.usage || {};
    var cap = Number(u.capTokens);
    var used = Number(u.tokensToday);
    var line = "今天在付费通道用了 " + (isFinite(used) ? used.toLocaleString("en-US") : "0") + " token";
    if (u.unlimited) line += "（你这个账号不限量）";
    else if (cap > 0) line += "，每天上限 " + cap.toLocaleString("en-US") + " token";
    var who = d.key && d.key.billTo === "platform"
      ? "这把钥匙记在<b>平台</b>头上：不占你的每日额度（平台账由管理员开）。"
      : "这把钥匙记在<b>你自己</b>头上：和你在工作台里聊天共用同一份额度。";
    box.innerHTML = '<p style="margin:0 0 6px">' + who + '</p>' +
      '<p class="knotice" style="margin:0">' + h(line) + '。免费通道不占额度；额度按 UTC 日期结账，第二天早上 8 点恢复。' +
      ' 详见 <a href="/usage.html">用量</a>。</p>';
  }

  function renderAdmin() {
    if (!S.data.admin) return;
    document.getElementById("adminSec").style.display = "";
    api("/api/keys/all").then(function (j) {
      var rows = (j.keys || []).map(function (k) {
        return '<div class="pui-row" style="display:flex;gap:10px;align-items:center;flex-wrap:wrap">' +
          '<b style="min-width:90px">' + h(k.user) + '</b>' +
          '<code>' + h(k.prefix) + '…</code>' +
          '<span class="knotice">最后使用：' + h(when(k.lastUsedAt)) + '</span>' +
          '<span style="flex:1"></span>' +
          '<select data-user="' + h(k.user) + '" style="min-width:110px">' +
          '<option value="self"' + (k.billTo === "platform" ? "" : " selected") + '>记他自己</option>' +
          '<option value="platform"' + (k.billTo === "platform" ? " selected" : "") + '>平台账</option>' +
          '</select></div>';
      }).join("");
      document.getElementById("adminList").innerHTML = rows || '<p class="knotice">还没有人生成钥匙。</p>';
    }).catch(function (e) {
      document.getElementById("adminList").innerHTML = '<p class="knotice kwarn">' + h(e.message) + '</p>';
    });
  }

  function load() {
    return api("/api/keys").then(function (d) {
      S.data = d;
      renderBase(); renderKey(); renderBill(); renderAdmin();
    }).catch(function (e) {
      document.getElementById("keyBox").innerHTML = '<p class="knotice kwarn">' + h(e.message) + '</p>';
    });
  }

  document.addEventListener("click", function (ev) {
    var t = ev.target.closest ? ev.target.closest("[data-copy],[data-act]") : null;
    if (!t) return;
    var cp = t.getAttribute("data-copy");
    if (cp) {
      var el = document.getElementById(cp);
      copy(el ? el.textContent : "", t);
      return;
    }
    var act = t.getAttribute("data-act");
    if (act === "copyToken") { copy(S.token || "", t); return; }
    if (act === "new") {
      api("/api/keys", { method: "POST" }).then(function (d) {
        S.token = d.token; S.data = d; renderBase(); renderKey(); renderBill();
      }).catch(function (e) { alert("生成失败：" + e.message); });
      return;
    }
    if (act === "rotate") {
      if (!confirm("重新生成后旧的钥匙立刻失效，正在用它的程序会断。继续？")) return;
      api("/api/keys", { method: "POST" }).then(function (d) {
        S.token = d.token; S.data = d; renderBase(); renderKey(); renderBill();
      }).catch(function (e) { alert("重新生成失败：" + e.message); });
      return;
    }
    if (act === "revoke") {
      if (!confirm("停用后这把钥匙立刻失效（可以再生成一把）。继续？")) return;
      api("/api/keys", { method: "DELETE" }).then(function (d) {
        S.token = null; S.data = d; renderBase(); renderKey(); renderBill();
      }).catch(function (e) { alert("停用失败：" + e.message); });
    }
  });

  document.addEventListener("change", function (ev) {
    var sel = ev.target;
    if (!sel || sel.tagName !== "SELECT" || !sel.getAttribute("data-user")) return;
    var user = sel.getAttribute("data-user");
    api("/api/keys/billto", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ user: user, billTo: sel.value }),
    }).then(function () {
      if (user === (S.data && S.data.key && S.data.key.user)) return load();
      if (S.data.admin) renderAdmin();
    }).catch(function (e) { alert("改不了：" + e.message); renderAdmin(); });
  });

  load();
})();
