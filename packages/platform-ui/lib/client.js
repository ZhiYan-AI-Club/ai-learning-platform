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

		// 颜色一律走 dsh 的主题变量：工作台有亮/暗两套皮，写死颜色必然跟它打架（兜底值只在变量缺失时生效）
		var C = {
			bg: "var(--dsw-alias-bg-base, #fff)",
			card: "var(--dsw-alias-bg-layer-1, #f6f7f9)",
			card2: "var(--dsw-alias-bg-layer-2, #eef0f4)",
			line: "var(--dsw-alias-border-l2, #e4e7ee)",
			line3: "var(--dsw-alias-border-l3, #d5d9e2)",
			ink: "var(--dsw-alias-label-primary, #14161a)",
			ink2: "var(--dsw-alias-label-secondary, #5c6270)",
			ink3: "var(--dsw-alias-label-tertiary, #8b91a0)",
			cap: "var(--dsw-alias-label-caption, #9aa0ae)",
			blue: "var(--dsw-alias-brand-primary, #4d6bfe)",
			fill: "var(--dsw-alias-button-primary-fill, #4d6bfe)",
			onFill: "var(--dsw-alias-label-primary-inverted, #fff)",
			green: "var(--dsw-alias-state-success-primary, #0f9d6a)",
			gold: "var(--dsw-alias-state-warn-label, #b8791a)",
			hover: "var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.045))",
			active: "var(--dsw-alias-interactive-bg-active, rgba(0,0,0,.07))",
			sel: "var(--dsw-alias-interactive-bg-active, rgba(0,0,0,.07))",
			link: "var(--dsw-alias-link, #4d6bfe)",
			code: "var(--dsw-alias-markdown-code-block, #f1f2f5)",
			shadow: "var(--dsw-elevation-prominent, 0 10px 30px rgba(0,0,0,.18))"
		};
		var KIND = { works: "platform.works", recap: "platform.recap", profile: "platform.profile" };
		var S = {
			wrap: { padding: "14px 14px 30px", color: C.ink, fontSize: "13px", lineHeight: "1.75",
				fontFamily: "-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif" },
			hint: { color: C.ink3, fontSize: "12.5px", padding: "6px 2px" },
			row: { display: "flex", alignItems: "center", gap: "8px", padding: "8px 10px", margin: "6px 0",
				background: C.card, border: "1px solid " + C.line, borderRadius: "9px", cursor: "pointer" },
			rowOn: { borderColor: C.blue, background: C.sel },
			meta: { color: C.ink3, fontSize: "11.5px", flex: "0 0 auto" },
			title: { fontWeight: 600, fontSize: "13.5px", margin: "2px 0 8px" },
			btn: { background: C.hover, border: "1px solid " + C.line3, color: C.ink,
				borderRadius: "8px", padding: "7px 12px", fontSize: "12.5px", cursor: "pointer", fontFamily: "inherit" },
			btnPri: { background: C.fill, border: "1px solid " + C.fill, color: C.onFill, fontWeight: 600,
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
				".pui-md h2,.pui-md h3{font-size:14px;margin:14px 0 6px;color:var(--dsw-alias-label-primary,#14161a)}" +
				".pui-md h2{font-size:16px}.pui-md p{margin:6px 0;color:var(--dsw-alias-label-secondary,#5c6270)}" +
				".pui-md ul{margin:6px 0 6px 18px;color:var(--dsw-alias-label-secondary,#5c6270)}.pui-md li{margin:3px 0}" +
				".pui-md blockquote{margin:8px 0;padding:6px 10px;border-left:2px solid var(--dsw-alias-brand-primary,#4d6bfe);" +
				"background:var(--dsw-alias-bg-layer-2,#eef0f4);color:var(--dsw-alias-label-tertiary,#8b91a0);border-radius:0 8px 8px 0}" +
				".pui-md table{border-collapse:collapse;width:100%;margin:8px 0;font-size:12px}" +
				".pui-md th,.pui-md td{border:1px solid var(--dsw-alias-border-l2,#e4e7ee);padding:5px 7px;text-align:left;vertical-align:top;color:var(--dsw-alias-label-secondary,#5c6270)}" +
				".pui-md th{background:var(--dsw-alias-bg-layer-2,#eef0f4);color:var(--dsw-alias-label-primary,#14161a);font-weight:600}" +
				".pui-md code{background:var(--dsw-alias-markdown-code-block,#f1f2f5);padding:1px 4px;border-radius:4px;font-size:12px}" +
				".pui-md b{color:var(--dsw-alias-label-primary,#14161a)}";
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
		// 卡片也走主题变量：亮色皮上是浅底描边，暗色皮上自动变深底
		var STARTER_CSS =
			".pui-starters{display:none}" +
			"[class*=composerHero] .pui-starters{display:block}" +
			".pui-starters .pui-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}" +
			"@media (max-width:720px){.pui-starters .pui-grid{grid-template-columns:repeat(2,1fr)}}" +
			".pui-card{box-sizing:border-box;text-align:left;font-family:inherit;cursor:pointer;" +
			"background:var(--dsw-alias-bg-layer-1,#f6f7f9);border:1px solid var(--dsw-alias-border-l2,#e4e7ee);" +
			"border-radius:10px;padding:9px 11px;color:var(--dsw-alias-label-primary,#14161a)}" +
			".pui-card:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(0,0,0,.045));" +
			"border-color:var(--dsw-alias-border-l3,#d5d9e2)}";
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
						type: "button", title: "学习中心", onClick: function () { openTab("works"); },
						style: { flex: "1 1 auto", width: "100%", background: "rgba(91,140,255,.12)", border: "1px solid rgba(91,140,255,.55)",
							color: "var(--dsw-alias-label-primary, #e8eef8)", borderRadius: "9px", padding: "7px 0", cursor: "pointer", fontFamily: "inherit" }
					}, "★");
				}
				var dash = function (v, f) { return v === null ? "…" : f(v); };
				// footer.action 是个 flex 行，根节点必须自己撑满，否则 label/value 会被挤扁、右侧数字被裁掉
				return React.createElement("div", { style: { flex: "1 1 auto", minWidth: 0, width: "100%", margin: "0 0 6px", padding: "0 2px" } },
					React.createElement("div", {
						style: { display: "flex", alignItems: "center", gap: "8px", width: "100%",
							color: "var(--dsw-alias-label-primary, #e8eef8)", padding: "4px 7px", fontSize: "12.5px", fontWeight: 600 }
					}, "★ 学习中心", React.createElement("span", { style: { marginLeft: "auto", color: "var(--dsw-alias-label-secondary, #9fb2cf)", fontSize: "11px", fontWeight: 400 } }, "都开在右边 ›")),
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

		/* ── 新手引导（设计稿第④条）：7 步 ──
		   和起手式卡片一样挂进 dsh 的插槽渲染，不在页面上贴 DOM 浮层。 */
		var TOUR = [
			["这是你的工作台", "一台只属于你的云上电脑。在这儿不用写代码，说人话就行。"],
			["左边是你做过的东西", "每做完一次，东西和聊天记录都会自动攒在这儿，下次接着改。"],
			["中间那个框", "想做什么，直接打字说。比如：「做个贪吃蛇，手机能手指滑着玩」。"],
			["不知道说什么？", "上面那几张卡点一下，这句话就自己进输入框了。"],
			["左下角「学习中心」", "我做出来的东西、每次的复盘、AI 用量，一眼就能看到。"],
			["右边的复盘 / 习惯 / 作品", "做完不用跑出去看报告，右边随时能翻。"],
			["做得不好也没关系", "东西不会丢，下次打开还是这些。改坏了再让 AI 改回来就行。"]
		];
		var TOUR_KEY = "pui-tour-done";
		function tourSeen() {
			try { return !!(window.localStorage && localStorage.getItem(TOUR_KEY) === "1"); } catch (e) { return true; }
		}
		function TourCard() {
			var seen = React.useState(tourSeen);   // 传函数 = 惰性初始化，只在第一次渲染时读一次
			var idx = React.useState(0);
			if (seen[0]) return null;
			var i = Math.min(idx[0], TOUR.length - 1), step = TOUR[i];
			function finish() {
				try { localStorage.setItem(TOUR_KEY, "1"); } catch (e) {}
				seen[1](true);
			}
			var LINE = "1px solid var(--dsw-alias-border-l3, #ddd)";
			function btn(label, primary, onClick, extra) {
				return React.createElement("button", {
					type: "button", onClick: onClick,
					style: mix({ borderRadius: "9px", padding: "6px 14px", fontSize: "12.5px",
						cursor: "pointer", fontFamily: "inherit" }, primary
						? { background: "#5b8cff", border: "1px solid #5b8cff", color: "#fff", fontWeight: 600 }
						: { background: "transparent", border: LINE, color: "inherit" }, extra || {})
				}, label);
			}
			return React.createElement("div", { className: "pui-tour", style: { maxWidth: "430px", margin: "0 auto 10px" } },
				React.createElement("div", {
					style: { background: "var(--dsw-alias-bg-base, #fff)", color: "var(--dsw-alias-label-primary, #111)",
						border: LINE, borderRadius: "14px", padding: "13px 15px",
						boxShadow: "0 10px 30px rgba(0,0,0,.18)", fontSize: "13px", lineHeight: 1.75 }
				},
					React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px" } },
						React.createElement("b", { style: { fontSize: "14.5px" } }, step[0]),
						React.createElement("span", { style: { marginLeft: "auto", color: "var(--dsw-alias-label-secondary, #888)", fontSize: "11.5px" } },
							(i + 1) + " / " + TOUR.length)),
					React.createElement("div", { style: { color: "var(--dsw-alias-label-secondary, #666)", margin: "4px 0 11px" } }, step[1]),
					React.createElement("div", { style: { display: "flex", gap: "8px", alignItems: "center" } },
						i > 0 ? btn("上一步", false, function () { idx[1](i - 1); }) : null,
						btn(i === TOUR.length - 1 ? "知道了" : "下一步", true, function () {
							if (i === TOUR.length - 1) finish(); else idx[1](i + 1);
						}),
						btn("跳过", false, finish, { marginLeft: "auto", border: 0, padding: "4px 2px", textDecoration: "underline", color: "var(--dsw-alias-label-secondary, #888)" }))));
		}

		function apply(ctx) {
			// 0) 空会话起手式卡片（输入框上方那条）
			ctx.effect(function () {
				ensureStarterCss();
				return ctx.slots.inject("conversation.input.dock", function () {
					return ctx.slots.register({ name: "conversation.input.dock", id: "platform-starters" }, StarterCards);
				});
			}, "platform-ui: 起手式卡片");

			// 0.5) 新手引导：和起手式卡片挂同一条 dock（注册在后 = 排在卡片下面），没看过才渲染
			ctx.effect(function () {
				return ctx.slots.inject("conversation.input.dock", function () {
					return ctx.slots.register({ name: "conversation.input.dock", id: "platform-tour" }, TourCard);
				});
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
