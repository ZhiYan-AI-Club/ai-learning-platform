/**
 * 平台 UI 插件 · 浏览器半
 * 通过 dsh 的插槽系统往工作台里加东西 —— 不改 dsh 源码。
 *
 * 1) 左栏底部「★ 学习中心」按钮 + 浮层摘要（作品/复盘/算力/画像 + 复盘摘录）
 * 2) 右侧面板三种真实页签（dsh 官方两段式注册）：
 *    ctx.sidebarRightTabs.register({id, kind, title}) 定义一种页
 *    ctx.slots.register({name:'sidebar.right.pane.tab', id}) 提供它的内容
 *    浮层里点「我的作品 / 我的收获 / 我的习惯」= 打开对应页签
 */
window.__ModuleLoader__.load({
	id: "platform-ui",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		var React = require("react");
		/** 客户端依赖：插槽服务 + 右侧面板（页签注册 + 导航） */
		var inject = ["slots", "sidebarRightTabs", "sidebarRight"];

		var C = { bg: "#0f1420", card: "#151b26", line: "#26304a", ink: "#e8eef8", ink2: "#9fb2cf",
			ink3: "#6b7a91", blue: "#5b8cff", green: "#4fd1a5", gold: "#ffd479" };
		var KIND = { works: "platform.works", recap: "platform.recap", profile: "platform.profile" };
		var S = {
			wrap: { padding: "14px 14px 30px", color: C.ink, fontSize: "13px", lineHeight: "1.75",
				fontFamily: "-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif" },
			hint: { color: C.ink3, fontSize: "12.5px", padding: "6px 2px" },
			row: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 10px", margin: "6px 0",
				background: C.card, border: "1px solid " + C.line, borderRadius: "9px", cursor: "pointer" },
			rowOn: { borderColor: "rgba(91,140,255,.85)", background: "rgba(91,140,255,.10)" },
			meta: { color: C.ink3, fontSize: "11.5px", flex: "0 0 auto" },
			title: { fontWeight: 600, fontSize: "13.5px", margin: "2px 0 8px" },
			btn: { background: "rgba(91,140,255,.14)", border: "1px solid rgba(91,140,255,.6)", color: C.ink,
				borderRadius: "8px", padding: "7px 12px", fontSize: "12.5px", cursor: "pointer", fontFamily: "inherit" },
			pre: { whiteSpace: "pre-wrap", wordBreak: "break-word", background: C.card, border: "1px solid " + C.line,
				borderRadius: "9px", padding: "10px 12px", fontSize: "12.5px", color: C.ink2, maxHeight: "520px", overflow: "auto" }
		};
		function mix(a, b) { var o = {}, k; for (k in a) o[k] = a[k]; for (k in b) o[k] = b[k]; return o; }

		/** 平台主域：把工作台子域的第一段去掉就是它 */
		function platformBase() {
			var h = location.hostname, port = location.port ? ":" + location.port : "";
			var i = h.indexOf(".");
			var host = i < 0 ? h : h.slice(i + 1);
			return location.protocol + "//" + host + port;
		}
		function api(path, opts) {
			return fetch(platformBase() + path, mix({ credentials: "include", cache: "no-store" }, opts || {}))
				.then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); });
		}
		function esc(s) {
			return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
		}
		function fmtTokens(n) {
			n = Number(n || 0);
			if (n >= 1e6) return (n / 1e6).toFixed(1) + "M";
			if (n >= 1e3) return (n / 1e3).toFixed(1) + "k";
			return String(n);
		}
		function fmtSize(n) {
			n = Number(n || 0);
			if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
			if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
			return n + " B";
		}
		function short(md, n) {
			var t = String(md || "").replace(/[#*>`\-|]/g, " ").replace(/\s+/g, " ").trim();
			return t.length > n ? t.slice(0, n) + "…" : t;
		}
		/** 复盘/画像是 markdown，这里做一个小渲染器（标题/粗体/列表/表格/引用） */
		function inline(s) {
			return esc(s).replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>");
		}
		function mdToHtml(md) {
			var lines = String(md || "").split(/\r?\n/), out = [], i = 0, inList = false;
			function closeList() { if (inList) { out.push("</ul>"); inList = false; } }
			while (i < lines.length) {
				var L = lines[i];
				if (/^\s*\|/.test(L)) {
					closeList();
					var rows = [];
					while (i < lines.length && /^\s*\|/.test(lines[i])) { rows.push(lines[i]); i++; }
					var html = "<table>";
					rows.forEach(function (r, ri) {
						if (/^\s*\|[\s:\-|]+\|\s*$/.test(r)) return;
						var cells = r.replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|");
						var tag = ri === 0 ? "th" : "td";
						html += "<tr>" + cells.map(function (c) { return "<" + tag + ">" + inline(c.trim()) + "</" + tag + ">"; }).join("") + "</tr>";
					});
					out.push(html + "</table>");
					continue;
				}
				var m = L.match(/^(#{1,6})\s+(.*)$/);
				if (m) { closeList(); out.push("<h" + Math.min(m[1].length + 1, 6) + ">" + inline(m[2]) + "</h" + Math.min(m[1].length + 1, 6) + ">"); i++; continue; }
				if (/^\s*[-*]\s+/.test(L)) { if (!inList) { out.push("<ul>"); inList = true; } out.push("<li>" + inline(L.replace(/^\s*[-*]\s+/, "")) + "</li>"); i++; continue; }
				if (/^\s*>\s?/.test(L)) { closeList(); out.push("<blockquote>" + inline(L.replace(/^\s*>\s?/, "")) + "</blockquote>"); i++; continue; }
				if (!L.trim()) { closeList(); i++; continue; }
				closeList(); out.push("<p>" + inline(L) + "</p>"); i++;
			}
			closeList();
			return out.join("");
		}
		function ensureMdCss() {
			if (document.getElementById("platform-ui-md-css")) return;
			var st = document.createElement("style");
			st.id = "platform-ui-md-css";
			st.textContent =
				".pui-md h2,.pui-md h3{font-size:14px;margin:14px 0 6px;color:#e8eef8}" +
				".pui-md h2{font-size:16px}.pui-md p{margin:6px 0;color:#c3cfe0}" +
				".pui-md ul{margin:6px 0 6px 18px;color:#c3cfe0}.pui-md li{margin:3px 0}" +
				".pui-md blockquote{margin:8px 0;padding:6px 10px;border-left:2px solid #5b8cff;background:rgba(91,140,255,.08);color:#9fb2cf;border-radius:0 8px 8px 0}" +
				".pui-md table{border-collapse:collapse;width:100%;margin:8px 0;font-size:12px}" +
				".pui-md th,.pui-md td{border:1px solid #26304a;padding:5px 7px;text-align:left;vertical-align:top;color:#c3cfe0}" +
				".pui-md th{background:#151b26;color:#e8eef8;font-weight:600}" +
				".pui-md code{background:#1b2331;padding:1px 4px;border-radius:4px;font-size:12px}" +
				".pui-md b{color:#e8eef8}";
			document.head.appendChild(st);
		}
		function Markdown(props) {
			ensureMdCss();
			return React.createElement("div", { className: "pui-md", dangerouslySetInnerHTML: { __html: mdToHtml(props.text) } });
		}
		function useFetch(path) {
			var s = React.useState({ loading: true, data: null, error: null });
			React.useEffect(function () {
				var alive = true;
				s[1]({ loading: true, data: null, error: null });
				api(path).then(function (d) { if (alive) s[1]({ loading: false, data: d, error: null }); })
					.catch(function (e) { if (alive) s[1]({ loading: false, data: null, error: String((e && e.message) || e) }); });
				return function () { alive = false; };
			}, [path]);
			return s[0];
		}

		// ───────────────────────── 浮层摘要（原有） ─────────────────────────
		function panelHTML() {
			return "" +
				'<div style="display:flex;align-items:center;margin-bottom:10px">' +
					'<div style="font-weight:600;flex:1">★ 学习中心</div>' +
					'<button id="pui-close" style="background:none;border:0;color:#7c8a9e;cursor:pointer;font-size:16px;line-height:1">×</button>' +
				"</div>" +
				'<div id="pui-body" style="color:#a9b6c8">读取中…</div>' +
				'<div style="margin-top:12px;padding-top:10px;border-top:1px solid #1b2331;color:#7c8a9e;font-size:12px">' +
					"以后还会有：🧠 AI 知识地图　🎯 教 AI 解决问题　🤖 做自己的 AI 助手</div>";
		}
		function row(tab, emoji, label, value, extra) {
			return '<div data-tab="' + (tab || "") + '" style="margin:7px 0;' + (tab ? "cursor:pointer" : "") + '">' +
				emoji + " " + label + "　<b style=\"color:#e8eef8\">" + value + "</b>" +
				(extra || "") + (tab ? '　<span style="color:#5b8cff;font-size:11.5px">点开 ›</span>' : "") + "</div>";
		}
		function fillPanel(box, openTab) {
			var body = box.querySelector("#pui-body");
			var out = { files: null, sessions: null, usage: null, profile: null, report: null };
			function paint() {
				var rows = [];
				rows.push(row("works", "📦", "我的作品", out.files === null ? "…" : out.files.length + " 个",
					out.files && out.files.length ? '　<span style="color:#5a6779">最近：' + esc(out.files[0].name) + "</span>" : ""));
				var withReport = out.sessions ? out.sessions.filter(function (s) { return s.report; }).length : 0;
				rows.push(row("recap", "📊", "我的收获", out.sessions === null ? "…" : withReport + " 次复盘"));
				if (out.report) rows.push('<div style="border-left:2px solid #5b8cff;padding:6px 10px;background:rgba(91,140,255,.07);border-radius:0 8px 8px 0;color:#8b9bb4;margin:8px 0">' + esc(short(out.report, 58)) + "</div>");
				rows.push(row("profile", "🧭", "我的习惯",
					out.profile === null ? "…" : (out.profile ? '<b style="color:#4fd1a5">已有画像</b>' : '<span style="color:#5a6779">还没生成</span>')));
				rows.push('<div style="margin:7px 0">🔋 用量　<b style="color:#e8eef8">' +
					(out.usage === null ? "…" : fmtTokens(out.usage.total) + " token") + "</b></div>");
				body.innerHTML = rows.join("");
				Array.prototype.forEach.call(body.querySelectorAll("[data-tab]"), function (el) {
					el.onclick = function () { if (el.getAttribute("data-tab")) openTab(el.getAttribute("data-tab")); };
				});
			}
			paint();
			api("/api/workspace/files").then(function (j) { out.files = (j.files || []).filter(function (f) { return !f.dir; }); paint(); }).catch(function () { out.files = []; paint(); });
			api("/api/sessions").then(function (j) {
				out.sessions = j || [];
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
		function ensurePanel(openTab) {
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
			fillPanel(el, openTab);
			return el;
		}

		// ───────────────────────── 右侧页签内容 ─────────────────────────
		/** 我的作品：列文件 → 点开直接看，HTML 用平台的预览页（沙箱 + localStorage 垫片） */
		function WorksBody() {
			var st = useFetch("/api/workspace/files");
			var selS = React.useState(null), sel = selS[0];
			if (st.loading) return React.createElement("div", { style: S.wrap }, React.createElement("div", { style: S.hint }, "读取中…"));
			if (st.error) return React.createElement("div", { style: S.wrap }, React.createElement("div", { style: S.hint }, "读取失败：" + st.error));
			var files = ((st.data && st.data.files) || []).filter(function (f) { return !f.dir; });
			var list = files.map(function (f, i) {
				return React.createElement("div", { key: f.name, onClick: function () { selS[1](f.name); }, style: mix(S.row, sel === f.name ? S.rowOn : {}) },
					React.createElement("span", { style: { flex: "1", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, f.name),
					React.createElement("span", { style: S.meta }, fmtSize(f.size)));
			});
			var preview = null;
			if (sel) {
				var url = platformBase() + "/api/workspace/raw?path=" + encodeURIComponent(sel);
				if (/\.(png|jpe?g|gif|webp)$/i.test(sel)) preview = React.createElement("img", { src: url, style: { maxWidth: "100%", borderRadius: "10px", border: "1px solid " + C.line } });
				else if (/\.html?$/i.test(sel)) preview = React.createElement("iframe", { src: platformBase() + "/view.html?path=" + encodeURIComponent(sel), style: { width: "100%", height: "430px", border: "1px solid " + C.line, borderRadius: "10px", background: "#000" } });
				else preview = React.createElement(TextView, { path: sel });
			}
			return React.createElement("div", { style: S.wrap },
				React.createElement("div", { style: S.title }, "📦 我的作品（" + files.length + "）"),
				preview || React.createElement("div", { style: S.hint }, "点一个文件就能直接看，HTML 还能当场玩"),
				React.createElement("div", { style: { marginTop: "12px" } }, list));
		}
		function TextView(props) {
			var st = useFetch("/api/workspace/file?path=" + encodeURIComponent(props.path));
			if (st.loading) return React.createElement("div", { style: S.hint }, "读取中…");
			if (st.error) return React.createElement("div", { style: S.hint }, "读取失败：" + st.error);
			var d = st.data || {};
			if (d.tooBig) return React.createElement("div", { style: S.hint }, "文件太大，先下载看吧");
			return React.createElement("pre", { style: S.pre }, d.text || "");
		}
		/** 复盘报告：挑一件事 → 看 AI 写的复盘；没有就当场让它写 */
		function RecapBody() {
			var st = useFetch("/api/sessions");
			var selS = React.useState(null), sel = selS[0], setSel = selS[1];
			var repS = React.useState(null), rep = repS[0], setRep = repS[1];
			var jobS = React.useState(null), job = jobS[0], setJob = jobS[1];
			React.useEffect(function () {
				if (!sel) return;
				var alive = true;
				setRep({ loading: true });
				setJob(null);
				api("/api/report?id=" + encodeURIComponent(sel.id))
					.then(function (d) { if (alive) setRep({ text: d.report }); })
					.catch(function () { if (alive) setRep({ text: null }); });
				return function () { alive = false; };
			}, [sel && sel.id]);
			function generate() {
				setJob({ text: "正在排队…" });
				fetch(platformBase() + "/api/analyze", { method: "POST", credentials: "include",
					headers: { "content-type": "application/json" }, body: JSON.stringify({ id: sel.id }) })
					.then(function () {
						var tick = setInterval(function () {
							api("/api/jobs/" + encodeURIComponent(sel.id)).then(function (j) {
								if (j.status === "running") { setJob({ text: j.progress || "AI 正在读这次的全部经过…" }); return; }
								clearInterval(tick);
								if (j.status === "done" && j.report) { setRep({ text: j.report }); setJob(null); }
								else setJob({ text: "没能生成：" + (j.error || "未知原因") });
							}).catch(function () { clearInterval(tick); setJob({ text: "查询失败" }); });
						}, 3000);
					})
					.catch(function (e) { setJob({ text: "启动失败：" + e.message }); });
			}
			if (st.loading) return React.createElement("div", { style: S.wrap }, React.createElement("div", { style: S.hint }, "读取中…"));
			if (st.error) return React.createElement("div", { style: S.wrap }, React.createElement("div", { style: S.hint }, "读取失败：" + st.error));
			var list = (st.data || []).slice().sort(function (a, b) { return (b.mtime || 0) - (a.mtime || 0); }).slice(0, 25);
			var items = list.map(function (s) {
				var when = new Date(Number(s.mtime)).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
				return React.createElement("div", { key: s.id, onClick: function () { setSel(s); }, style: mix(S.row, sel && sel.id === s.id ? S.rowOn : {}) },
					React.createElement("span", { style: { flex: "1" } }, when),
					React.createElement("span", { style: mix(S.meta, { color: s.report ? C.green : C.ink3 }) }, s.report ? "有复盘" : "还没复盘"));
			});
			var detail = null;
			if (sel) {
				if (job) detail = React.createElement("div", { style: S.hint }, job.text);
				else if (!rep) detail = React.createElement("div", { style: S.hint }, "读取中…");
				else if (rep.text) detail = React.createElement("div", null,
					React.createElement("div", { style: S.title }, "📊 这件事的复盘"), React.createElement(Markdown, { text: rep.text }));
				else detail = React.createElement("div", null,
					React.createElement("div", { style: S.title }, "📊 这件事还没有复盘"),
					React.createElement("button", { style: S.btn, onClick: generate }, "让 AI 讲讲这次做了什么"),
					React.createElement("div", { style: mix(S.hint, { marginTop: "8px" }) }, "大概要等十几秒到一分钟"));
			}
			return React.createElement("div", { style: S.wrap },
				React.createElement("div", { style: S.title }, "📊 复盘报告"),
				detail || React.createElement("div", { style: S.hint }, "左边挑一件做过的事"),
				React.createElement("div", { style: mix(S.title, { marginTop: "14px" }) }, "做过的事（" + list.length + "）"), items);
		}
		/** AI 能力画像：平台根据历史会话生成的「你和 AI 怎么配合」 */
		function ProfileBody() {
			var st = useFetch("/api/profile");
			if (st.loading) return React.createElement("div", { style: S.wrap }, React.createElement("div", { style: S.hint }, "读取中…"));
			if (st.error) return React.createElement("div", { style: S.wrap }, React.createElement("div", { style: S.hint }, "读取失败：" + st.error));
			var text = st.data && st.data.report;
			if (!text) return React.createElement("div", { style: S.wrap },
				React.createElement("div", { style: S.title }, "🧭 AI 能力画像"),
				React.createElement("div", { style: S.hint }, "还没生成。先去平台首页的「AI 个人能力」页生成一次，这里就能看到了。"));
			return React.createElement("div", { style: S.wrap },
				React.createElement("div", { style: S.title }, "🧭 AI 能力画像"),
				React.createElement(Markdown, { text: text }));
		}

		/* ── 空会话「起手式」：6 张卡，点一张把那句话填进输入框 ──
		   零基础同学最大的问题是面对空白不知道说什么（设计稿原话）。
		   挂载点用 conversation.input.dock（输入框上方那条），再用 CSS 只在
		   空会话时显示 —— 空会话时 composerStack 会多一个 composerHero 类。 */
		var IDEAS = [
			["🎮 做个小游戏", "猜数字 / 贪吃蛇", "做个贪吃蛇小游戏，手机能用手指滑着玩"],
			["🌐 写个网页", "个人主页 / 小工具", "帮我做一个个人主页，能发给同学看的那种"],
			["🧮 讲一道题", "把思路讲明白", "给我讲一道数学题，先讲思路再写过程"],
			["📒 整理笔记", "把材料理清楚", "帮我把这些笔记整理成一份看得清楚的材料"],
			["🔧 做个小工具", "批量改名 / 整理文件", "写个小工具，帮我把一堆文件批量改名"],
			["💬 随便聊聊", "想不清就从这开始", "我还没想好做什么，你带我看看能干什么"]
		];
		var STARTER_CSS = ".pui-starters{display:none}" +
			"[class*=composerHero] .pui-starters{display:block}" +
			".pui-starters .pui-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}" +
			"@media (max-width:720px){.pui-starters .pui-grid{grid-template-columns:repeat(2,1fr)}}" +
			".pui-card{text-align:left;background:#151b26;border:1px solid #26304a;border-radius:10px;" +
			"padding:9px 11px;cursor:pointer;font-family:inherit;color:#e8eef8}" +
			".pui-card:hover{border-color:rgba(91,140,255,.75);background:rgba(91,140,255,.10)}";
		function ensureStarterCss() {
			if (document.getElementById("pui-starter-css")) return;
			var s = document.createElement("style");
			s.id = "pui-starter-css"; s.textContent = STARTER_CSS;
			document.head.appendChild(s);
		}
		/** 把那句话写进输入框。dsh 的输入框是 Lexical，走 insertText 事件它才认。 */
		function fillComposer(text) {
			var tries = 0;
			(function attempt() {
				var ed = document.querySelector('[data-lexical-editor="true"]') || document.querySelector('[contenteditable="true"]');
				if (ed) {
					try {
						ed.focus();
						var sel = window.getSelection(), range = document.createRange();
						range.selectNodeContents(ed);
						sel.removeAllRanges(); sel.addRange(range);
						document.execCommand("insertText", false, text);
						return;
					} catch (e) { try { console.warn("[platform-ui] 填输入框失败", String(e && e.message)); } catch (e2) {} }
				}
				if (++tries < 6) setTimeout(attempt, 120);
			})();
		}
		function StarterCards() {
			return React.createElement("div", { className: "pui-starters" },
				React.createElement("div", { style: { maxWidth: "640px", margin: "0 auto 10px" } },
					React.createElement("div", { style: { fontSize: "12.5px", color: C.ink3, margin: "0 0 8px 2px" } },
						"想做点什么？点一张卡，这句话就自动进下面的输入框"),
					React.createElement("div", { className: "pui-grid" },
						IDEAS.map(function (it) {
							return React.createElement("button", {
								key: it[0], className: "pui-card", type: "button",
								onClick: function () { fillComposer(it[2]); }
							},
								React.createElement("b", { style: { display: "block", fontSize: "13px", marginBottom: "2px", fontWeight: 600 } }, it[0]),
								React.createElement("span", { style: { fontSize: "11.5px", color: C.ink3 } }, it[1]));
						}))));
		}

		/* ── 左栏常驻「学习中心」导航（设计稿第①条） ──
		   设计稿要的是常驻导航，而不是藏在角落的一个按钮：
		   我的作品 / 我的收获 / 我的习惯 三行各带数字，点一下打开右侧对应页签；
		   下面一行小字是「以后再会有」的三门课。标题那行点一下仍然开右下角摘要浮层（带复盘摘录和用量）。 */
		function makeLearningNav(ctx) {
			function openTab(short) {
				var kind = KIND[short] || short;   // 短名（works/recap/profile）
				try { ctx.sidebarRight.openTab(kind); }
				catch (e) { try { console.warn("[platform-ui] 打开页签失败", String((e && e.message) || e)); } catch (e2) {} }
			}
			function toggle() {
				var old = document.getElementById("platform-center-panel");
				if (old) old.parentNode.removeChild(old); else ensurePanel(openTab);
			}
			// 颜色全部走 dsh 自己的主题变量：侧栏有亮/暗两套皮，写死颜色会瞎
			var NUM = { marginLeft: "auto", flex: "0 0 auto", color: "var(--dsw-alias-label-primary, #e8eef8)", fontSize: "11.5px", fontWeight: 600 };
			var LBL = { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" };
			function NavRow(props) {
				return React.createElement("button", {
					type: "button", title: props.tip || props.label, onClick: props.onClick,
					style: { display: "flex", alignItems: "center", gap: "7px", width: "100%", minWidth: 0, textAlign: "left",
						background: "transparent", border: 0, borderRadius: "8px", padding: "5px 7px",
						color: "var(--dsw-alias-label-secondary, #9fb2cf)", fontSize: "12.5px", cursor: "pointer", fontFamily: "inherit" },
					onMouseEnter: function (e) { e.currentTarget.style.background = "var(--dsw-alias-interactive-bg-hover, rgba(91,140,255,.10))"; },
					onMouseLeave: function (e) { e.currentTarget.style.background = "transparent"; }
				},
					React.createElement("span", { style: { flex: "0 0 auto" } }, props.emoji),
					React.createElement("span", { style: LBL }, props.label),
					React.createElement("span", { style: NUM }, props.value));
			}
			return function LearningNav(props) {
				var wide = !(props && props.wide === false);
				var s = React.useState({ files: null, recap: null, profile: null, usage: null });
				var d = s[0], set = s[1];
				React.useEffect(function () {
					var alive = true;
					function put(patch) { if (alive) set(function (o) { return mix(o, patch); }); }
					api("/api/workspace/files").then(function (j) { put({ files: (j.files || []).filter(function (f) { return !f.dir; }).length }); }).catch(function () { put({ files: 0 }); });
					api("/api/sessions").then(function (j) { put({ recap: (j || []).filter(function (x) { return x.report; }).length }); }).catch(function () { put({ recap: 0 }); });
					api("/api/profile").then(function (j) { put({ profile: !!(j && j.report) }); }).catch(function () { put({ profile: false }); });
					api("/api/usage").then(function (j) { put({ usage: (j && j.total) || 0 }); }).catch(function () { put({ usage: 0 }); });
					return function () { alive = false; };
				}, []);
				if (!wide) {   // 侧栏收起时只留一个图标
					return React.createElement("button", {
						type: "button", title: "学习中心", onClick: toggle,
						style: { flex: "1 1 auto", width: "100%", background: "rgba(91,140,255,.12)", border: "1px solid rgba(91,140,255,.55)",
							color: "var(--dsw-alias-label-primary, #e8eef8)", borderRadius: "9px", padding: "7px 0", cursor: "pointer", fontFamily: "inherit" }
					}, "★");
				}
				var dash = function (v, f) { return v === null ? "…" : f(v); };
				// footer.action 是个 flex 行，根节点必须自己撑满，否则 label/value 会被挤扁、右侧数字被裁掉
				return React.createElement("div", { style: { flex: "1 1 auto", minWidth: 0, width: "100%", margin: "0 0 6px", padding: "0 2px" } },
					React.createElement("button", {
						type: "button", onClick: toggle, title: "点开摘要（复盘摘录 / 用量）",
						style: { display: "flex", alignItems: "center", gap: "8px", width: "100%",
							background: "rgba(91,140,255,.12)", border: "1px solid rgba(91,140,255,.55)",
							color: "var(--dsw-alias-label-primary, #e8eef8)", borderRadius: "9px", padding: "6px 9px", fontSize: "12.5px",
							cursor: "pointer", fontFamily: "inherit" }
					}, "★ 学习中心", React.createElement("span", { style: { marginLeft: "auto", color: "var(--dsw-alias-label-secondary, #9fb2cf)", fontSize: "11px" } }, "摘要 ›")),
					React.createElement("div", { style: { marginTop: "5px" } },
						React.createElement(NavRow, { emoji: "📦", label: "我的作品", tip: "我做出来的东西", value: dash(d.files, function (v) { return v + " 个"; }), onClick: function () { openTab("works"); } }),
						React.createElement(NavRow, { emoji: "📊", label: "我的收获", tip: "每次做完，AI 写的那份复盘", value: dash(d.recap, function (v) { return v + " 次"; }), onClick: function () { openTab("recap"); } }),
						React.createElement(NavRow, { emoji: "🧭", label: "我的习惯", tip: "你和 AI 是怎么配合的", value: d.profile === null ? "…" : (d.profile ? "已有" : "还没"), onClick: function () { openTab("profile"); } })),
					React.createElement("div", { style: { color: "var(--dsw-alias-label-secondary, #9fb2cf)", fontSize: "11.5px", padding: "2px 7px", display: "flex", gap: "6px" } },
						"🔋 用量", React.createElement("b", { style: { marginLeft: "auto", color: "var(--dsw-alias-label-primary, #e8eef8)", fontWeight: 600 } }, dash(d.usage, fmtTokens))),
					React.createElement("div", { style: { color: "var(--dsw-alias-label-secondary, #9fb2cf)", fontSize: "10.5px", lineHeight: 1.6, padding: "2px 7px 0", opacity: 0.85 } },
						"以后还会有：AI 知识地图 · 教 AI 解决问题 · 做自己的 AI 助手"));
			};
		}

		/* ── 新手引导（设计稿第④条）：7 步，一步一步说人话 ──
		   只在没看过的时候出现一次，看完/跳过都记在浏览器里。 */
		var TOUR = [
			["这是你的工作台", "一台只属于你的云上电脑。在这儿不用写代码，说人话就行。"],
			["左边是你做过的东西", "每做完一次，东西和聊天记录都会自动攒在这儿，下次接着改。"],
			["中间那个框", "想做什么，直接打字说。比如：「做个贪吃蛇，手机能手指滑着玩」。"],
			["不知道说什么？", "上面那几张卡点一下，这句话就自己进输入框了。"],
			["左下角「学习中心」", "我做出来的东西、每次的复盘、AI 用量，一眼就能看到。"],
			["右边的复盘 / 习惯 / 作品", "做完不用跑出去看报告，右边随时能翻。"],
			["做得不好也没关系", "东西不会丢，下次打开还是这些。改坏了再让 AI 改回来就行。"]
		];
		function startTour() {
			if (document.getElementById("pui-tour")) return;
			if (!window.localStorage) return;
			try { if (localStorage.getItem("pui-tour-done") === "1") return; } catch (e) { return; }
			var i = 0;
			var box = document.createElement("div");
			box.id = "pui-tour";
			box.style.cssText = [
				"position:fixed", "top:14px", "left:50%", "transform:translateX(-50%)",
				"width:min(430px, calc(100vw - 32px))", "z-index:99998",
				"background:var(--dsw-alias-bg-base, #fff)", "color:var(--dsw-alias-label-primary, #111)",
				"border:1px solid var(--dsw-alias-border-l3, #ddd)", "border-radius:14px",
				"padding:14px 16px", "box-shadow:0 18px 50px rgba(0,0,0,.35)",
				"font:13.5px/1.75 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif"
			].join(";");
			function done() { try { localStorage.setItem("pui-tour-done", "1"); } catch (e) {} if (box.parentNode) box.parentNode.removeChild(box); }
			function paint() {
				var step = TOUR[i];
				box.innerHTML = "";
				var head = document.createElement("div");
				head.style.cssText = "display:flex;align-items:center;gap:8px;margin-bottom:4px";
				var t = document.createElement("b");
				t.textContent = step[0]; t.style.fontSize = "14.5px";
				var n = document.createElement("span");
				n.textContent = (i + 1) + " / " + TOUR.length;
				n.style.cssText = "margin-left:auto;color:var(--dsw-alias-label-secondary,#888);font-size:11.5px";
				head.appendChild(t); head.appendChild(n);
				var p = document.createElement("div");
				p.textContent = step[1];
				p.style.cssText = "color:var(--dsw-alias-label-secondary,#666);margin-bottom:12px";
				var bar = document.createElement("div");
				bar.style.cssText = "display:flex;gap:8px;align-items:center";
				function btn(label, primary, fn) {
					var b = document.createElement("button");
					b.type = "button"; b.textContent = label;
					b.style.cssText = "border-radius:9px;padding:6px 14px;font-size:12.5px;cursor:pointer;font-family:inherit;" +
						(primary ? "background:#5b8cff;border:1px solid #5b8cff;color:#fff;font-weight:600"
							: "background:transparent;border:1px solid var(--dsw-alias-border-l3,#ccc);color:inherit");
					b.onclick = fn;
					return b;
				}
				if (i > 0) bar.appendChild(btn("上一步", false, function () { i--; paint(); }));
				bar.appendChild(btn(i === TOUR.length - 1 ? "知道了" : "下一步", true, function () {
					if (i === TOUR.length - 1) done(); else { i++; paint(); }
				}));
				var skip = document.createElement("button");
				skip.type = "button";
				skip.textContent = "跳过";
				skip.style.cssText = "margin-left:auto;background:transparent;border:0;padding:4px 2px;color:var(--dsw-alias-label-secondary,#888);cursor:pointer;font-size:12.5px;text-decoration:underline;font-family:inherit";
				skip.onclick = done;
				bar.appendChild(skip);
				box.appendChild(head); box.appendChild(p); box.appendChild(bar);
			}
			paint();
			document.body.appendChild(box);
		}

		function apply(ctx) {
			// 0) 空会话起手式卡片（输入框上方那条）
			ctx.effect(function () {
				ensureStarterCss();
				return ctx.slots.inject("conversation.input.dock", function () {
					return ctx.slots.register({ name: "conversation.input.dock", id: "platform-starters" }, StarterCards);
				});
			}, "platform-ui: 起手式卡片");

			// 0.5) 新手引导（只在没看过时出现一次；等界面渲染完再挂）
			ctx.effect(function () {
				var timer = setTimeout(function () { try { startTour(); } catch (e) {} }, 2500);
				return function () { clearTimeout(timer); var el = document.getElementById("pui-tour"); if (el && el.parentNode) el.parentNode.removeChild(el); };
			}, "platform-ui: 新手引导");

			// 1) 左栏底部入口
			ctx.effect(function () {
				return ctx.slots.inject("sidebar.footer.action", function () {
					return ctx.slots.register({ name: "sidebar.footer.action", id: "platform-center" }, makeLearningNav(ctx));
				});
			}, "platform-ui: 学习中心入口");

			// 2) 右侧页签：类型 + 内容（两段式）
			ctx.effect(function () {
				var ds = [];
				function addTab(id, kind, title, desc, Body) {
					ds.push(ctx.sidebarRightTabs.register({
						id: id, kind: kind,
						title: function () { return title; },
						guide: [{ order: 120, title: function () { return title; }, description: function () { return desc; } }]
					}));
					ds.push(ctx.slots.inject("sidebar.right.pane.tab", function () {
						// keyed 插槽的键就是类型定义的 id（官方 ui-sidebar-files 也是这个写法）
						return ctx.slots.register({ name: "sidebar.right.pane.tab", key: id }, Body);
					}));
				}
				try {
					addTab("platform-ui:works", KIND.works, "我的作品", "做出来的东西，点开就能看", WorksBody);
					addTab("platform-ui:recap", KIND.recap, "复盘报告", "AI 写的每次复盘", RecapBody);
					addTab("platform-ui:profile", KIND.profile, "AI 能力画像", "你和 AI 是怎么配合的", ProfileBody);
					console.log("[platform-ui] 已注入右侧页签：我的作品 / 复盘报告 / AI 能力画像");
				} catch (e) { try { console.warn("[platform-ui] 页签注册失败", String((e && e.message) || e)); } catch (e2) {} }
				return function () { ds.forEach(function (d) { try { d(); } catch (e) {} }); };
			}, "platform-ui: 右侧页签");
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
