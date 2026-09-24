/**
 * 平台 UI 插件 · 浏览器半
 * 通过 dsh 的插槽系统往工作台里加东西 —— 不改 dsh 源码。
 * spike 目标：在左侧栏底部加一个「学习中心」入口，点开是一个面板。
 */
window.__ModuleLoader__.load({
	id: "platform-ui",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		var React = require("react");
		/** 客户端依赖：只用插槽服务 */
		var inject = ["slots"];

		/** 平台主域：把工作台子域的「第一段」去掉就是它 */
		function platformBase() {
			var h = location.hostname, port = location.port ? ":" + location.port : "";
			var i = h.indexOf(".");
			var host = i < 0 ? h : h.slice(i + 1);
			return location.protocol + "//" + host + port;
		}
		function api(path) {
			return fetch(platformBase() + path, { credentials: "include", cache: "no-store" })
				.then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
		}
		function esc(s) {
			return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
		}
		function fmtTokens(n) {
			n = Number(n || 0);
			if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
			if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
			return String(n);
		}
		/** 把复盘里的 markdown 压成一行短句 */
		function short(md, n) {
			var t = String(md || "").replace(/[#*>`\-]/g, " ").replace(/\s+/g, " ").trim();
			return t.length > n ? t.slice(0, n) + "…" : t;
		}
		function panelHTML() {
			return '' +
				'<div style="display:flex;align-items:center;margin-bottom:10px">' +
					'<div style="font-weight:600;flex:1">★ 学习中心</div>' +
					'<button id="pui-close" style="background:none;border:0;color:#7c8a9e;cursor:pointer;font-size:16px;line-height:1">×</button>' +
				'</div>' +
				'<div id="pui-body" style="color:#a9b6c8">读取中…</div>' +
				'<div style="margin-top:12px;padding-top:10px;border-top:1px solid #1b2331;color:#7c8a9e;font-size:12px">' +
					'以后还会有：🧠 AI 知识地图　🎯 教 AI 解决问题　🤖 做自己的 AI 助手</div>';
		}
		function fillPanel(box) {
			var body = box.querySelector("#pui-body");
			var out = { files: null, sessions: null, usage: null, profile: null, report: null };
			function paint() {
				var rows = [];
				rows.push('<div style="margin:7px 0">📦 我的作品　<b style="color:#e8eef8">' +
					(out.files === null ? "…" : out.files.length + " 个") + '</b>' +
					(out.files && out.files.length ? '　<span style="color:#5a6779">最近：' + esc(out.files[0].name) + '</span>' : '') + '</div>');
				var withReport = out.sessions ? out.sessions.filter(function (s) { return s.report; }).length : 0;
				rows.push('<div style="margin:7px 0">📊 我的收获　<b style="color:#e8eef8">' +
					(out.sessions === null ? "…" : withReport + " 次复盘") + '</b></div>');
				if (out.report) rows.push('<div style="border-left:2px solid #5b8cff;padding:6px 10px;background:rgba(91,140,255,.07);border-radius:0 8px 8px 0;color:#8b9bb4;margin:8px 0">' + esc(short(out.report, 58)) + '</div>');
				rows.push('<div style="margin:7px 0">🧭 我的习惯　' +
					(out.profile === null ? '<b style="color:#e8eef8">…</b>'
						: (out.profile ? '<b style="color:#4fd1a5">已有画像</b>' : '<span style="color:#5a6779">还没生成</span>')) + '</div>');
				rows.push('<div style="margin:7px 0">🔋 用量　<b style="color:#e8eef8">' +
					(out.usage === null ? "…" : fmtTokens(out.usage.total) + " token") + '</b></div>');
				body.innerHTML = rows.join("");
			}
			paint();
			api("/api/workspace/files").then(function (j) { out.files = (j.files || []).filter(function (f) { return !f.dir; }); paint(); }).catch(function () { out.files = []; paint(); });
			api("/api/sessions").then(function (j) {
				out.sessions = j || [];
				// 挑一份「有料」的复盘做摘录：空会话的结论很尴尬（"你一句话都没说"）
				var cands = out.sessions.filter(function (s) { return s.report; })
					.sort(function (a, b) { return (b.mtime || 0) - (a.mtime || 0); }).slice(0, 3);
				paint();
				if (!cands.length) return;
				return Promise.all(cands.map(function (s) {
					return fetch(platformBase() + "/api/report?id=" + encodeURIComponent(s.id), { credentials: "include", cache: "no-store" })
						.then(function (r) { return r.json(); })
						.then(function (d) { return typeof d.report === "string" ? d.report : ""; })
						.catch(function () { return ""; });
				})).then(function (texts) {
					var ok = texts.filter(function (t) {
						return t.length > 200 && t.indexOf("你一句话都没说") < 0 && t.indexOf("记录里看不出") < 0;
					});
					if (ok.length) out.report = ok[0];
					paint();
				});
			}).catch(function () { out.sessions = []; paint(); });
			api("/api/usage").then(function (j) { out.usage = j; paint(); }).catch(function () { out.usage = {}; paint(); });
			api("/api/profile").then(function (j) { out.profile = !!(j && j.report); paint(); }).catch(function () { out.profile = false; paint(); });
		}
		function ensurePanel() {
			var old = document.getElementById("platform-center-panel");
			if (old) return old;
			var el = document.createElement("div");
			el.id = "platform-center-panel";
			el.style.cssText = [
				"position:fixed", "right:18px", "bottom:18px", "width:320px", "z-index:99999",
				"background:#141a25", "border:1px solid #2b3a52", "border-radius:14px",
				"padding:15px 17px", "color:#e8eef8",
				"font:13px/1.8 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif",
				"box-shadow:0 18px 50px rgba(0,0,0,.55)"
			].join(";");
			el.innerHTML = panelHTML();
			document.body.appendChild(el);
			var c = el.querySelector("#pui-close");
			if (c) c.onclick = function () { el.parentNode.removeChild(el); };
			fillPanel(el);
			return el;
		}
		function toggle() {
			var old = document.getElementById("platform-center-panel");
			if (old) old.parentNode.removeChild(old); else ensurePanel();
		}
		function CenterButton() {
			return React.createElement("button", {
				onClick: toggle,
				title: "学习中心",
				style: {
					display: "flex", alignItems: "center", justifyContent: "center", gap: "8px",
					width: "100%", background: "rgba(91,140,255,.12)",
					border: "1px solid rgba(91,140,255,.55)", color: "#e8eef8",
					borderRadius: "9px", padding: "7px 10px", fontSize: "12.5px",
					cursor: "pointer", fontFamily: "inherit"
				}
			}, "★ 学习中心");
		}
		function apply(ctx) {
			ctx.effect(function () {
				return ctx.slots.inject("sidebar.footer.action", function () {
					return ctx.slots.register({ name: "sidebar.footer.action", id: "platform-center" }, CenterButton);
				});
			}, "platform-ui: 学习中心入口");
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
