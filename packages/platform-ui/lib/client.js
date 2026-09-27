/**
 * 平台 UI 插件 · 浏览器半
 * 通过 dsh 的插槽系统往工作台里加东西 —— 不改 dsh 源码。
 *
 * 1) 左栏底部「★ 学习中心」按钮 + 浮层摘要（作品/复盘/算力/画像 + 复盘摘录）
 * 2) 右侧面板三种真实页签（dsh 官方两段式注册）：
 *    ctx.sidebarRightTabs.register({id, kind, title}) 定义一种页
 *    ctx.slots.register({name:'sidebar.right.pane.tab', id}) 提供它的内容
 *    导航里点「我的项目 / 我的收获 / 我的习惯」= 打开对应页签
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
		/** 中文里「万」比「M」好懂：额度这种大数（1000 万）就该按 1000 万说 */
		function fmtWan(n) {
			n = Number(n || 0);
			if (n >= 10000) return Math.round(n / 10000) + " 万";
			return String(n);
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
		/** 预览一个文件：图直接显示、HTML 用平台预览页（沙箱 + localStorage 垫片）、其余按文本看 */
		function FilePreview(props) {
			var sel = props.path;
			if (/\.(png|jpe?g|gif|webp)$/i.test(sel)) return React.createElement("img", { src: platformBase() + "/api/workspace/raw?path=" + encodeURIComponent(sel), style: { maxWidth: "100%", borderRadius: "10px", border: "1px solid " + C.line } });
			if (/\.html?$/i.test(sel)) return React.createElement("iframe", { src: platformBase() + "/view.html?path=" + encodeURIComponent(sel), style: { width: "100%", height: "430px", border: "1px solid " + C.line, borderRadius: "10px", background: C.bg } });
			return React.createElement(TextView, { path: sel });
		}

		/** 我的项目：一个项目 = 一个文件夹 / 一组同名文件 / 一个单文件作品；
		    点项目展开它的文件，点文件预览。分组由后端 server/projects.mjs 统一算。 */
		function ProjectsBody() {
			var st = useFetch("/api/workspace/projects");
			var openS = React.useState(null), open = openS[0];
			var selS = React.useState(null), sel = selS[0];
			if (st.loading) return React.createElement("div", { style: S.wrap }, React.createElement("div", { style: S.hint }, "读取中…"));
			if (st.error) return React.createElement("div", { style: S.wrap }, React.createElement("div", { style: S.hint }, "读取失败：" + st.error));
			var projects = (st.data && st.data.projects) || [];
			var totalFiles = (st.data && st.data.files) || 0;
			var preview = sel ? React.createElement("div", { style: { marginBottom: "10px" } }, React.createElement(FilePreview, { path: sel })) : null;
			var list = projects.map(function (p) {
				var on = open === p.name;
				var head = React.createElement("div", {
					key: p.name, onClick: function () { openS[1](on ? null : p.name); if (!on) selS[1](null); },
					style: mix(S.row, on ? S.rowOn : {})
				},
					React.createElement("span", { style: { flex: "0 0 auto" } }, p.kind === "folder" ? "📁" : p.count > 1 ? "🗂" : "📄"),
					React.createElement("span", { style: { flex: "1", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
						p.name + (p.count > 1 ? "（" + p.count + " 个文件）" : "")),
					React.createElement("span", { style: S.meta }, fmtSize(p.bytes)));
				if (!on) return head;
				var kids = p.files.map(function (f) {
					var short = f.name.indexOf("/") >= 0 ? f.name.slice(f.name.indexOf("/") + 1) : f.name;
					return React.createElement("div", {
						key: f.name, onClick: function () { selS[1](f.name); },
						style: mix(S.row, { marginLeft: "14px", background: "transparent" }, sel === f.name ? S.rowOn : {})
					},
						React.createElement("span", { style: { flex: "1", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: C.ink2 } }, short),
						React.createElement("span", { style: S.meta }, fmtSize(f.size)));
				});
				kids.push(React.createElement("div", { key: "__pub", style: { marginLeft: "14px", padding: "2px 0 4px" } },
					React.createElement("a", {
						href: platformBase() + "/community.html?" + (p.kind === "folder"
							? "publish=" + encodeURIComponent(p.name + "/")
							: "files=" + encodeURIComponent((p.files || []).map(function (f) { return f.name; }).join(","))),
						target: "_blank", rel: "noopener",
						style: { fontSize: "12px", color: C.ink2, textDecoration: "underline" }
					}, "🚀 发布到项目广场")));
				return React.createElement("div", { key: p.name }, head, kids);
			});
			return React.createElement("div", { style: S.wrap },
				React.createElement("div", { style: S.title }, "📦 我的项目（" + projects.length + "）"),
				React.createElement("div", { style: S.hint }, "一个项目 = 一件事。共 " + totalFiles + " 个文件，点项目展开、点文件就能看（HTML 还能当场玩）"),
				preview,
				React.createElement("div", { style: { marginTop: "10px" } }, list));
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
			var tS = React.useState(null), text = tS[0], setText = tS[1];
			var jS = React.useState(null), job = jS[0], setJob = jS[1];
			React.useEffect(function () {
				if (st.data && st.data.report) setText(st.data.report);
			}, [st.data && st.data.report]);
			/* 生成入口就在这儿 —— 以前这里只写"去平台首页生成"，可首页那个页面早就变成
			   自动跳回首页的指路牌了，于是谁也生成不了（线上 0 份画像就是这个原因）。 */
			function generate() {
				setJob({ text: "正在排队…" });
				api("/api/profile", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })
					.then(function () {
						var tick = setInterval(function () {
							api("/api/profile").then(function (j) {
								if (j.status === "running") { setJob({ text: j.progress || "AI 正在读你过去的对话…" }); return; }
								clearInterval(tick);
								if (j.report) { setText(j.report); setJob(null); }
								else setJob({ text: "没能生成：" + (j.error || "对话还太少（要够长的一段才会进画像）") });
							}).catch(function () { clearInterval(tick); setJob({ text: "查询失败" }); });
						}, 3000);
					})
					.catch(function (e) { setJob({ text: "启动失败：" + (e && e.message) }); });
			}
			if (st.loading) return React.createElement("div", { style: S.wrap }, React.createElement("div", { style: S.hint }, "读取中…"));
			if (st.error) return React.createElement("div", { style: S.wrap }, React.createElement("div", { style: S.hint }, "读取失败：" + st.error));
			var btn = React.createElement("button", { style: S.btn, onClick: generate }, text ? "重新生成画像" : "生成我的画像");
			if (job) return React.createElement("div", { style: S.wrap },
				React.createElement("div", { style: S.title }, "🧭 AI 能力画像"),
				React.createElement("div", { style: S.hint }, job.text));
			if (!text) return React.createElement("div", { style: S.wrap },
				React.createElement("div", { style: S.title }, "🧭 AI 能力画像"),
				React.createElement("div", { style: S.hint }, "还没有画像。它看的是你过去和 AI 怎么配合 —— 点下面这个按钮，AI 会把你的对话读一遍再写。"),
				btn,
				React.createElement("div", { style: mix(S.hint, { marginTop: "8px" }) }, "大概十几秒到一分钟；对话太少时可能生成不出东西"));
			return React.createElement("div", { style: S.wrap },
				React.createElement("div", { style: S.title }, "🧭 AI 能力画像"),
				React.createElement(Markdown, { text: text }),
				React.createElement("div", { style: { marginTop: "12px" } }, btn));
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
		/* 组件类（.pui-card/.pui-grid/.pui-row…）由平台的 /theme.css 提供 —— 见 doc/设计系统.md。
		   插件只负责把这套设计系统引进来，不再自己内联一堆样式。 */
		var THEME_CSS_URL = platformBase() + "/theme.css";
		function ensureThemeCss() {
			if (document.getElementById("pui-theme-css")) return;
			var l = document.createElement("link");
			l.id = "pui-theme-css"; l.rel = "stylesheet"; l.href = THEME_CSS_URL;
			document.head.appendChild(l);
			// 起手式卡片只在空会话显示：空会话时 composerStack 会多一个 composerHero 类
			var s = document.createElement("style");
			s.id = "pui-starters-gate";
			s.textContent = ".pui-starters{display:none}[class*=composerHero] .pui-starters{display:block}";
			document.head.appendChild(s);
		}
		/* ── 思考链的显示：**故意不碰**（2026-09-26 的结论）──
		   背景：dsh 默认会把"一轮结束后"的过程（思考 + 工具调用）折起来（hidden=until-found），
		   内容在 DOM 里、点那行「过程」/「思考」就能展开看全文 —— **这是 dsh 原本的设计**。
		   我一度在这里注入 CSS 把它强制展开，理由是"同学以为 AI 不思考了"。他试过之后明确说：
		   "有没有一种可能，就不要渲染，就 DSH 原本的配置就可以了呢" —— 对，撤掉。
		   教训（值得记住）：**显示层是用户的习惯，别替用户改默认**；
		   要解释"思考被折起来了、点一下能看"，而不是把它改成另一种样子。
		   真要走设置（ui-chat.transcriptView = normal）也得先问，而且远端页面读不到 host 设置。 */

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
								key: it[0], className: "pui-card is-click", type: "button",
								onClick: function () { fillComposer(it[2]); }
							},
								React.createElement("b", { className: "pui-idea" }, it[0]),
								React.createElement("span", { className: "pui-idea-sub" }, it[1]));
						}))));
		}

		/* ── 左栏常驻「学习中心」导航（设计稿第①条） ──
		   设计稿要的是常驻导航，而不是藏在角落的一个按钮：
		   我的项目 / 我的收获 / 我的习惯 三行各带数字，点一下打开右侧对应页签；
		   下面一行小字是「以后再会有」的三门课。标题那行点一下仍然开右下角摘要浮层（带复盘摘录和用量）。 */
		function makeLearningNav(ctx) {
			function openTab(short) {
				var kind = KIND[short] || short;   // 短名（works/recap/profile）
				try { ctx.sidebarRight.openTab(kind); }
				catch (e) { try { console.warn("[platform-ui] 打开页签失败", String((e && e.message) || e)); } catch (e2) {} }
			}
			// 行样式全在 /theme.css 的 .pui-row（照抄 dsh 侧栏 panelRow 的尺寸与配色），这里只给结构
			function NavRow(props) {
				return React.createElement("button", {
					type: "button", title: props.tip || props.label, onClick: props.onClick,
					className: "pui-row"
				},
					React.createElement("span", { style: { flex: "0 0 auto" } }, props.emoji),
					React.createElement("span", { className: "pui-row-label" }, props.label),
					React.createElement("span", { className: "pui-row-num" }, props.value));
			}
			return function LearningNav(props) {
				var wide = !(props && props.wide === false);
				var s = React.useState({ files: null, recap: null, profile: null, usage: null });
				var d = s[0], set = s[1];
				React.useEffect(function () {
					var alive = true;
					function put(patch) { if (alive) set(function (o) { return mix(o, patch); }); }
					api("/api/workspace/projects").then(function (j) { put({ files: (j.projects || []).length }); }).catch(function () { put({ files: 0 }); });
					api("/api/sessions").then(function (j) { put({ recap: (j || []).filter(function (x) { return x.report; }).length }); }).catch(function () { put({ recap: 0 }); });
					api("/api/profile").then(function (j) { put({ profile: !!(j && j.report) }); }).catch(function () { put({ profile: false }); });
					api("/api/usage").then(function (j) { put({ usage: (j && j.total) || 0, usageAt: (j && j.asOf) || 0, billed: (j && j.billed) || 0, cached: (j && j.cached) || 0 }); }).catch(function () { put({ usage: 0, usageAt: 0 }); });
					return function () { alive = false; };
				}, []);
				if (!wide) {   // 侧栏收起时只留一个图标
					return React.createElement("button", {
						type: "button", title: "学习中心", onClick: function () { openTab("works"); },
						style: { flex: "1 1 auto", width: "100%", background: C.hover, border: "1px solid " + C.line3,
							color: C.ink, borderRadius: "8px", padding: "6px 0", cursor: "pointer", fontFamily: "inherit" }
					}, "★");
				}
				var dash = function (v, f) { return v === null ? "…" : f(v); };
				// footer.action 是个 flex 行，根节点必须自己撑满，否则 label/value 会被挤扁、右侧数字被裁掉
				return React.createElement("div", { style: { flex: "1 1 auto", minWidth: 0, width: "100%", margin: "0 0 6px", padding: "0 2px" } },
					React.createElement("div", {
						style: { display: "flex", alignItems: "center", gap: "8px", width: "100%",
							color: C.cap, padding: "6px 8px 2px", fontSize: "11.5px", letterSpacing: ".02em" }
					}, "★ 学习中心", React.createElement("span", { style: { marginLeft: "auto", fontSize: "11px" } }, "都开在右边 ›")),
					React.createElement("div", { style: { marginTop: "5px" } },
						React.createElement(NavRow, { emoji: "📦", label: "我的项目", tip: "做出来的东西，按项目收好了", value: dash(d.files, function (v) { return v + " 个"; }), onClick: function () { openTab("works"); } }),
						React.createElement(NavRow, { emoji: "📊", label: "我的收获", tip: "每次做完，AI 写的那份复盘", value: dash(d.recap, function (v) { return v + " 次"; }), onClick: function () { openTab("recap"); } }),
						React.createElement(NavRow, { emoji: "🧭", label: "我的习惯", tip: "你和 AI 是怎么配合的", value: d.profile === null ? "…" : (d.profile ? "已有" : "还没"), onClick: function () { openTab("profile"); } }),
						React.createElement(NavRow, { emoji: "🏛", label: "项目广场", tip: "同学做过的项目都在这儿；也能把自己的作品发上去", value: "去看看 ›",
							onClick: function () { window.open(platformBase() + "/community.html", "_blank", "noopener"); } }),
						React.createElement(NavRow, { emoji: "📁", label: "我的文件", tip: "工作台里做出来的东西都在这儿；只列目录，点开才下载（大文件也不会拖慢工作台）", value: "去看看 ›",
							onClick: function () { window.open(platformBase() + "/files.html", "_blank", "noopener"); } })),
					React.createElement("div", { title: d.usageAt ? ("和工作台显示的同一个数（含缓存读取）。\n统计到 " + new Date(Number(d.usageAt)).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) + "\n其中新算的输入+输出 " + fmtTokens(d.billed || 0) + "，缓存读取 " + fmtTokens(d.cached || 0)) : "",
						style: { color: C.ink2, fontSize: "11.5px", padding: "2px 8px", display: "flex", gap: "6px" } },
						"🔋 用量", React.createElement("b", { style: { marginLeft: "auto", color: C.ink, fontWeight: 600 } }, dash(d.usage, fmtTokens))),
					React.createElement("div", { style: { color: C.cap, fontSize: "10.5px", lineHeight: 1.6, padding: "2px 8px 0" } },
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
			// 按钮样式同样来自 /theme.css（.pui-btn / .pui-btn--primary / .pui-btn--ghost）
			function btn(label, primary, onClick, ghost) {
				return React.createElement("button", {
					type: "button", onClick: onClick,
					className: "pui-btn" + (primary ? " pui-btn--primary" : ghost ? " pui-btn--ghost" : "")
				}, label);
			}
			return React.createElement("div", { className: "pui-tour", style: { maxWidth: "430px", margin: "0 auto 10px" } },
				React.createElement("div", { className: "pui-card", style: { boxShadow: C.shadow, lineHeight: 1.75 } },
					React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px" } },
						React.createElement("b", { style: { fontSize: "14.5px" } }, step[0]),
						React.createElement("span", { className: "pui-badge" }, (i + 1) + " / " + TOUR.length)),
					React.createElement("div", { style: { color: C.ink2, margin: "4px 0 11px" } }, step[1]),
					React.createElement("div", { style: { display: "flex", gap: "8px", alignItems: "center" } },
						i > 0 ? btn("上一步", false, function () { idx[1](i - 1); }) : null,
						btn(i === TOUR.length - 1 ? "知道了" : "下一步", true, function () {
							if (i === TOUR.length - 1) finish(); else idx[1](i + 1);
						}),
						btn("跳过", false, finish, true))));
		}

		/* ── "AI 正在干活"提示条 ──
		   为什么要它：有同学（我自己也是）遇到过"半天没动静"，分不清是在干活还是卡死了，于是点取消 ——
		   而取消会把这一轮直接掐断。判据来自实测：干活时输入框那个按钮的 aria-label 从「发送消息」
		   变成「停止生成」；再盯着会话正文长度，长时间不涨就说明它在跑命令 / 读网页。 */
		function BusyBar() {
			var st = React.useState({ busy: false, secs: 0, quiet: 0 });
			React.useEffect(function () {
				var startedAt = 0, lastChange = Date.now(), lastLen = -1;
				var last = { busy: false, secs: 0, quiet: 0 };
				var pick = function () { return document.querySelector('[class*=scrollBody]') || document.querySelector("main") || document.body; };
				var iv = setInterval(function () {
					var busy = Array.prototype.some.call(document.querySelectorAll("button"), function (b) {
						return /停止生成/.test((b.getAttribute("aria-label") || "") + (b.getAttribute("title") || "") + (b.innerText || ""));
					});
					if (busy) {
						// 只在**干活时**量正文长度：innerText 会强制整页重排，空闲时每 500ms 量一次是白烧
						var len = (pick().innerText || "").length;
						if (len !== lastLen) { lastLen = len; lastChange = Date.now(); }
						if (!startedAt) startedAt = Date.now();
					} else { startedAt = 0; lastLen = -1; }
					var next = {
						busy: busy,
						secs: busy ? Math.round((Date.now() - startedAt) / 1000) : 0,
						quiet: Math.round((Date.now() - lastChange) / 1000),
					};
					// ⚠️ 只有"显示出来的东西真的会变"时才 setState。
					// 原来无条件每 500ms 更新一次 → 输入框那一带（这条 bar 跟输入框同一个 dock）
					// 整片重渲染 + 每 500ms 强制整页重排：长任务里会把中文输入打断（吞字），
					// 也会把流式正文的渲染打乱（界面像是什么都没输出）。2026-09-26 实锤。
					if (next.busy !== last.busy || (busy && (next.secs !== last.secs || next.quiet !== last.quiet))) {
						last = next;
						st[1](next);
					}
				}, 500);
				return function () { clearInterval(iv); };
			}, []);
			var s = st[0];
			if (!s.busy) return null;
			var quiet = s.quiet >= 15;
			return React.createElement("div", { className: "pui-busy" + (quiet ? " is-quiet" : "") },
				React.createElement("span", { className: "pui-dot" }),
				React.createElement("span", null, quiet ? "它正在跑命令或读网页，界面会安静一会儿 —— " : "AI 正在干活 —— "),
				React.createElement("b", null, "已 " + s.secs + " 秒"),
				React.createElement("span", { style: { marginLeft: "auto", color: C.ink3 } },
					quiet ? "别急着取消，取消会把这轮掐断" : ""));
		}

		/* ── 「今日额度已用完，已切换到免费模型」提示（2026-09-27 他要的）──
		   为什么要有：付费的「强模型」每人每天有额度，额度用完网关会**悄悄**把请求降级到
		   免费通道 —— 学生只会觉得"AI 突然变笨、还变慢了"，容易以为平台坏了、白白折腾。
		   这一条就是把原因、后果、什么时候恢复讲清楚，让他心里有数。
		   数据从哪来：平台自己的 /api/quota（只查自己的数，不排名、不比较）。
		   什么时候出现：额度用完那一刻（每 30 秒问一次，干活的间隙就能亮起来）。
		   怎么消失：额度不用完就永远不出现；出现了点「知道了」当天不再打扰，第二天额度
		   重置了它自己就没了（按 UTC 日期记，和额度重置同一把尺子）。 */
		var QUOTA_HIDE_KEY = "pui-quota-hint-day";
		function QuotaBanner() {
			var st = React.useState(null);
			var hid = React.useState(function () {
				try { return window.localStorage.getItem(QUOTA_HIDE_KEY) || ""; } catch (e) { return ""; }
			});
			React.useEffect(function () {
				var alive = true;
				function load() {
					api("/api/quota").then(function (q) {
						if (!alive) return;
						if (!q || !q.hint) { st[1](null); return; }
						st[1](q);
						// 换天了就把"不再打扰"清掉：额度重置，提示也该能再出现
						try {
							var seen = window.localStorage.getItem(QUOTA_HIDE_KEY) || "";
							if (seen && seen !== q.day) window.localStorage.removeItem(QUOTA_HIDE_KEY);
						} catch (e) {}
					}).catch(function () { /* 拿不到就当没这回事，绝不因为额度提示挡住工作台 */ });
				}
				load();
				var t = window.setInterval(load, 30000);
				return function () { alive = false; window.clearInterval(t); };
			}, []);
			var q = st[0];
			if (!q || !q.hint) return null;
			if (hid[0] && hid[0] === q.day) return null;
			function ack() {
				try { window.localStorage.setItem(QUOTA_HIDE_KEY, q.day); } catch (e) {}
				hid[1](q.day);
			}
			return React.createElement("div", {
				className: "pui-card",
				style: { maxWidth: "640px", margin: "0 auto 8px", fontSize: "12.5px", color: C.ink2, lineHeight: 1.7 },
			},
				React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px" } },
					React.createElement("b", { style: { color: C.ink } }, "今日额度已用完，已为您切换至免费模型，速度偏慢"),
					React.createElement("span", { style: { flex: "1" } }),
					React.createElement("button", {
						type: "button", className: "pui-btn pui-btn--ghost", onClick: ack,
					}, "知道了")),
				React.createElement("div", { style: { marginTop: "4px" } },
					// 单位就写 **token**（2026-09-27 他定的）：工作台自己就在显示 token，
					// 学生天天看这个词，写成"字"反而要对不上号。其余照旧零术语（不写 UTC、不写实现词）。
					"今天你在「强模型」上已经用掉了 " + fmtWan(q.tokensToday) + " token（每天就这么多）。" +
					"接下来这一整天都走免费模型：活照样能干完，就是想得慢一些、复杂一点的活容易出错。" +
					"想省着点用，可以把模型切成「省钱模式」；" + (q.resetAt || "第二天早上 8 点额度自动恢复") + "。"));
		}

		/* ── 「这个会话太长了」提示（2026-09-26 他要的）──
		   为什么要有：会话越长，AI 每一步都要把前面重新看一遍 —— 越慢、也越费。
		   实测（学生一条会话）：317 步 / 20 轮，每一步要带 30 万 token，一轮十几步 ≈ 两三分钟。
		   数据从哪来：挂在 dsh 自己的「会话统计」那一行的同一个插槽上，拿它的
		   useProjection("sessionStats")（turns/steps/tokens），**不解析 DOM、不猜**。
		   只在步数超过阈值时出现；点「知道了」就收起来（按浏览器标签记，不打扰别人）。 */
		/* 阈值怎么定的（2026-09-27 拿线上真会话量出来的）：
		   一条 405 步的会话，输入合计 5855 万 token；一条 155 步的是 1062 万。
		   会话的 token 是**步数的平方级**：每一步都要把前面整套重发一遍，
		   实测上下文 ≈ 11k + 约 0.33k × 步数（40 步 ≈ 24k，120 步 ≈ 50k，400 步 ≈ 145k）。
		   所以"做完一件事就换新会话"不是洁癖，是最省的一招：
		   同样 400 步的活，拆成 10 条 40 步的会话，输入合计约 700 万，而不是 5855 万（省 ~88%）。
		   原来阈值 120 步、而且"点过知道了就永远不再出现" —— 太晚，也太容易一次性关掉。
		   现在：40 步开始提醒；之后每多 60 步再提醒一次（记的是"上次提醒时的步数"，不是布尔值）。 */
		var LONG_SESSION_STEPS = 40;
		var HINT_REPEAT_STEPS = 60;
		var HINT_ACK_KEY = "pui-long-session-hint-steps";
		function SessionLengthHint(props) {
			// ⚠️ hooks 不能条件调用：先把 useProjection 定下来（拿不到就退化成永远返回 undefined）
			var useProjection = props && typeof props.useProjection === "function"
				? props.useProjection : function () { return undefined; };
			var stats = useProjection("sessionStats");
			var ack = React.useState(function () {
				try { return Number(window.sessionStorage.getItem(HINT_ACK_KEY)) || 0; } catch (e) { return 0; }
			});
			var steps = (stats && Number(stats.steps)) || 0;
			if (steps < LONG_SESSION_STEPS) return null;
			if (ack[0] && steps < ack[0] + HINT_REPEAT_STEPS) return null;
			function ackIt() {
				try { window.sessionStorage.setItem(HINT_ACK_KEY, String(steps)); } catch (e) {}
				ack[1](steps);
			}
			return React.createElement("div", {
				className: "pui-card",
				style: { maxWidth: "640px", margin: "0 auto 8px", fontSize: "12.5px", color: C.ink2, lineHeight: 1.7 },
			},
				React.createElement("div", { style: { display: "flex", alignItems: "center", gap: "8px" } },
					React.createElement("b", { style: { color: C.ink } }, "这个会话已经 " + steps + " 步了，建议开个新的"),
					React.createElement("span", { style: { flex: "1" } }),
					React.createElement("button", {
						type: "button", className: "pui-btn pui-btn--ghost", onClick: ackIt,
					}, "知道了")),
				React.createElement("div", { style: { marginTop: "4px" } },
					"会话越长，AI 每一步都要把前面整套重看一遍 —— 第 400 步比第 40 步贵十倍左右。" +
					"做完一件事就点左上角「新会话」：新会话从空白开始，又快又省；" +
					"这条会话不会丢，左边列表里随时能翻回来。"));
		}

		/* ── 把工作台固定成暗色 ──
		   dsh 的主题偏好在"非本机访问"时不会被沿用：ThemeRuntime 一律从 system 起，
		   再 adopt 本机 settings scope（远端页面拿不到），于是学生看到的是"跟着手机系统走"的皮。
		   平台壳是暗的，工作台跟着系统变亮就对不上，所以这里按平台的观感把它钉成暗色。
		   实测：宿主嵌进 HTML 的首帧脚本里 preference 确实是 dark，但插件加载后被改回 system→light。 */
		function enforceDark() {
			var apply = function () {
				var b = document.body, r = document.documentElement;
				if (!b) return;
				if (!b.hasAttribute("data-ds-dark-theme")) b.setAttribute("data-ds-dark-theme", "");
				if (r.style.colorScheme !== "dark") r.style.colorScheme = "dark";
			};
			apply();
			var mo = new MutationObserver(apply);
			mo.observe(document.body, { attributes: true, attributeFilter: ["data-ds-dark-theme"] });
			mo.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
			return function () { try { mo.disconnect(); } catch (e) {} };
		}

		function apply(ctx) {
			// 0) 固定暗色（平台壳是暗的，工作台不能跟着手机系统变亮）
			ctx.effect(function () {
				var stop = enforceDark();
				return stop;
			}, "platform-ui: 固定暗色");

			// 0) 空会话起手式卡片（输入框上方那条）
			ctx.effect(function () {
				ensureThemeCss();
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

			// 0.7) "AI 正在干活"提示条（只在干活时渲染）
			ctx.effect(function () {
				return ctx.slots.inject("conversation.input.dock", function () {
					return ctx.slots.register({ name: "conversation.input.dock", id: "platform-busy" }, BusyBar);
				});
			}, "platform-ui: 干活提示条");

			// 0.75) 「今日额度已用完，已切换到免费模型」—— 排在会话太长提示**上面**（这条更要紧）
			ctx.effect(function () {
				return ctx.slots.inject("conversation.composer.dock", function () {
					return ctx.slots.register({
						name: "conversation.composer.dock", id: "platform-quota", order: 5,
					}, QuotaBanner);
				});
			}, "platform-ui: 额度用完提示");

			// 0.8) 「这个会话太长了」提示 —— 挂在 dsh 会话统计那一行的同一个插槽上（拿它的 sessionStats）
			ctx.effect(function () {
				return ctx.slots.inject("conversation.composer.dock", function () {
					return ctx.slots.register({
						name: "conversation.composer.dock", id: "platform-session-hint", order: 10,
					}, SessionLengthHint);
				});
			}, "platform-ui: 会话太长提示");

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
					addTab("platform-ui:works", KIND.works, "我的项目", "做出来的东西按项目收好，点开就能看", ProjectsBody);
					addTab("platform-ui:recap", KIND.recap, "复盘报告", "AI 写的每次复盘", RecapBody);
					addTab("platform-ui:profile", KIND.profile, "AI 能力画像", "你和 AI 是怎么配合的", ProfileBody);
					console.log("[platform-ui] 已注入右侧页签：我的项目 / 复盘报告 / AI 能力画像");
				} catch (e) { try { console.warn("[platform-ui] 页签注册失败", String((e && e.message) || e)); } catch (e2) {} }
				return function () { ds.forEach(function (d) { try { d(); } catch (e) {} }); };
			}, "platform-ui: 右侧页签");
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
