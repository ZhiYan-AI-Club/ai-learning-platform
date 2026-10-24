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
		/** 客户端依赖：插槽服务 + 右侧面板（页签注册 + 导航） + remote（读工作区文件字节）
		    ⚠️ remote 必须写进来：文件预览正文要用 ctx.remote.workspaceFiles.readAll，
		       不声明就取不到 —— 报 "cannot get property \"remote\" without inject"，
		       而且报在插槽渲染里（slot entry crashed in 'sidebar.right.pane.tab'），
		       外面只看到面板空白，很难联想到是缺依赖（2026-10-03 踩过）。 */
		var inject = ["slots", "sidebarRightTabs", "sidebarRight", "remote", "remote.workspaceFiles"];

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
			// 多工作区时项目名旁边的"属于哪个工作区"小标签（只有一个工作区时不渲染它）
			wsTag: { color: C.ink3, fontSize: "10.5px", border: "1px solid " + C.line, borderRadius: "999px",
				padding: "0 6px", flex: "0 0 auto", whiteSpace: "nowrap" },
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
		/** 预览一个文件：图直接显示、HTML 用平台预览页（沙箱 + localStorage 垫片）、其余按文本看
		 *  ⚠️ 2026-10-03 起 `path` 是个对象 `{path, ws}` —— 一个账号可能有**好几个工作区**，
		 *     光有相对路径分不清是哪个工作区里的（两个工作区都可能有 `index.html`）。 */
		function FilePreview(props) {
			var sel = props.path || {};
			var p = sel.path;
			var wsq = sel.ws ? "&ws=" + encodeURIComponent(sel.ws) : "";
			if (/\.(png|jpe?g|gif|webp)$/i.test(p)) return React.createElement("img", { src: platformBase() + "/api/workspace/raw?path=" + encodeURIComponent(p) + wsq, style: { maxWidth: "100%", borderRadius: "10px", border: "1px solid " + C.line } });
			if (/\.html?$/i.test(p)) return React.createElement("iframe", { src: platformBase() + "/view.html?path=" + encodeURIComponent(p) + wsq, style: { width: "100%", height: "430px", border: "1px solid " + C.line, borderRadius: "10px", background: C.bg } });
			return React.createElement(TextView, { path: p, ws: sel.ws });
		}

		/** 我的项目：一个项目 = 一个文件夹 / 一组同名文件 / 一个单文件作品；
		    点项目展开它的文件，点文件预览。分组由后端 server/projects.mjs 统一算（一个工作区一组）。
		    2026-10-03：**横跨所有工作区** —— 只有这样，他在 `~/视频工作流开发` 里做的东西才会出现。
		    项目上的 `ws` / `wsTitle` 标出它属于哪个工作区；只有一个工作区时界面跟以前一模一样。 */
		function ProjectsBody() {
			var st = useFetch("/api/workspace/projects");
			var openS = React.useState(null), open = openS[0];
			var selS = React.useState(null), sel = selS[0];
			if (st.loading) return React.createElement("div", { style: S.wrap }, React.createElement("div", { style: S.hint }, "读取中…"));
			if (st.error) return React.createElement("div", { style: S.wrap }, React.createElement("div", { style: S.hint }, "读取失败：" + st.error));
			var projects = (st.data && st.data.projects) || [];
			var totalFiles = (st.data && st.data.files) || 0;
			var multi = ((st.data && st.data.workspaces) || []).length > 1;
			// 同一个工作区里重名的项目是两回事，所以"展开哪个"的键要带上工作区
			var keyOf = function (p) { return (p.ws || "") + "\u0000" + p.name; };
			var preview = sel ? React.createElement("div", { style: { marginBottom: "10px" } }, React.createElement(FilePreview, { path: sel })) : null;
			var list = projects.map(function (p) {
				var pk = keyOf(p);
				var on = open === pk;
				var head = React.createElement("div", {
					key: pk, onClick: function () { openS[1](on ? null : pk); if (!on) selS[1](null); },
					style: mix(S.row, on ? S.rowOn : {})
				},
					React.createElement("span", { style: { flex: "0 0 auto" } }, p.kind === "folder" ? "📁" : p.count > 1 ? "🗂" : "📄"),
					React.createElement("span", { style: { flex: "1", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
						p.name + (p.count > 1 ? "（" + p.count + " 个文件）" : "")),
					// 多工作区时才挂这个标签（只有一个工作区时后端也不会有多条，挂了反而多余）
					multi ? React.createElement("span", { style: S.wsTag }, p.wsTitle || "工作区") : null,
					React.createElement("span", { style: S.meta }, fmtSize(p.bytes)));
				if (!on) return head;
				var kids = p.files.map(function (f) {
					var short = f.name.indexOf("/") >= 0 ? f.name.slice(f.name.indexOf("/") + 1) : f.name;
					var picked = sel && sel.path === f.name && (sel.ws || "") === (p.ws || "");
					return React.createElement("div", {
						key: f.name, onClick: function () { selS[1]({ path: f.name, ws: p.ws }); },
						style: mix(S.row, { marginLeft: "14px", background: "transparent" }, picked ? S.rowOn : {})
					},
						React.createElement("span", { style: { flex: "1", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: C.ink2 } }, short),
						React.createElement("span", { style: S.meta }, fmtSize(f.size)));
				});
				var pubWs = p.ws ? "&ws=" + encodeURIComponent(p.ws) : "";
				kids.push(React.createElement("div", { key: "__pub", style: { marginLeft: "14px", padding: "2px 0 4px" } },
					React.createElement("a", {
						href: platformBase() + "/community.html?" + (p.kind === "folder"
							? "publish=" + encodeURIComponent(p.name + "/")
							: "files=" + encodeURIComponent((p.files || []).map(function (f) { return f.name; }).join(","))) + pubWs,
						target: "_blank", rel: "noopener",
						style: { fontSize: "12px", color: C.ink2, textDecoration: "underline" }
					}, "🚀 发布到项目广场")));
				return React.createElement("div", { key: pk }, head, kids);
			});
			return React.createElement("div", { style: S.wrap },
				React.createElement("div", { style: S.title }, "📦 我的项目（" + projects.length + "）"),
				React.createElement("div", { style: S.hint }, "一个项目 = 一件事。共 " + totalFiles + " 个文件，点项目展开、点文件就能看（HTML 还能当场玩）" +
					(multi ? "。你有 " + ((st.data && st.data.workspaces) || []).length + " 个工作区，标签写着项目在哪个工作区里。" : "")),
				preview,
				React.createElement("div", { style: { marginTop: "10px" } }, list));
		}
		function TextView(props) {
			var st = useFetch("/api/workspace/file?path=" + encodeURIComponent(props.path) + (props.ws ? "&ws=" + encodeURIComponent(props.ws) : ""));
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

		/* ── 轻量「文件预览」页签：认领 dsh-resource://file/** ────────────────
		   为什么要有这个（2026-10-03）：工作台里点任何文件都报
		     sidebarRight: no registered tab type claims "dsh-resource://file/…"
		   根因是我们自己在 server/instances.mjs 里 disabled 了官方
		   ui-sidebar-documentpreview（2026-09-25 为手机端省 6.57MB 加的），
		   而它是**唯一**注册 pattern "dsh-resource://file/**" 的插件 ——
		   禁掉它 = 文件树、AI present 的附件、交付物**全部**打不开。
		   官方插件太大不能无脑放回来（手机微信浏览器扛不住 11MB 组合包），
		   所以这里自己认领同一个 pattern，只做「看得见」这一件事。
		   契约（读自官方 dsh-client-ui-sidebar-right 的 SidebarRightTabRegistry）：
		     · register({id, kind, patterns, priority, canOpen, title})
		     · RANKS: extension 3 > builtin 2 > fallback 1；kind 相同的两条注册要有档位差
		     · patterns 里带 ":" 的按整串地址匹配，不带 ":" 的按 URI path 匹配
		     · 内容走 slots.register({name:"sidebar.right.pane.tab", key: id}, Body)
		   我们注册成 fallback 档（和官方同一个档位、同一个 kind 会冲突），
		   所以用**自己的 kind**：官方没装时我们顶上，官方装回来了也互不打架。 */
		var FILE_KIND = "platform.file";
		var FILE_PREFIX = "dsh-resource://file/";
		/** 地址 → {scope, sessionId, path}；非本 scheme 或不合法返回 null（照抄官方 grammar） */
		function parseFileAddress(address) {
			try {
				if (String(address).indexOf(FILE_PREFIX) !== 0) return null;
				var end = String(address).search(/[?#]/);
				var body = String(address).slice(FILE_PREFIX.length, end === -1 ? undefined : end);
				var parts = body.split("/");
				var scope = parts.shift();
				if (scope === "session") {
					var id = parts.shift();
					if (!id || !parts.length) return null;
					return { scope: scope, sessionId: decodeURIComponent(id), path: parts.map(decodeURIComponent).join("/") };
				}
				if (scope === "absolute") {
					var segs = parts.map(decodeURIComponent);
					if (!segs.length || segs[0] === "") return null;
					return { scope: scope, path: "/" + segs.join("/") };
				}
				return null;
			} catch (e) { return null; }
		}
		function basenameOf(address) {
			var a = parseFileAddress(address);
			if (!a) return "文件";
			var seg = a.path.split("/").filter(Boolean);
			return seg.length ? seg[seg.length - 1] : a.path;
		}
		/** 扩展名 → 用哪种方式渲染 */
		function kindOfName(name) {
			var m = /\.([A-Za-z0-9]+)$/.exec(String(name || ""));
			var ext = m ? m[1].toLowerCase() : "";
			if (["png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "svg"].indexOf(ext) >= 0) return "image";
			if (["mp4", "webm", "ogv", "mov"].indexOf(ext) >= 0) return "video";
			if (["mp3", "wav", "ogg", "m4a", "aac", "flac"].indexOf(ext) >= 0) return "audio";
			if (["pdf"].indexOf(ext) >= 0) return "pdf";
			if (["html", "htm"].indexOf(ext) >= 0) return "html";
			if (["md", "markdown"].indexOf(ext) >= 0) return "markdown";
			if (["txt", "json", "csv", "js", "mjs", "cjs", "ts", "jsx", "tsx", "css", "py", "sh", "yml", "yaml", "xml", "log", "ini", "toml", "sql", "java", "c", "cpp", "h", "go", "rs", "rb", "php", "vue", "svelte"].indexOf(ext) >= 0) return "text";
			return "binary";
		}
		function fmtBytes(n) {
			n = Number(n || 0);
			if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
			if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
			return n + " B";
		}
		/** base64 → UTF-8 文本（TextDecoder 认 Uint8Array；中文文件名/内容都要它对） */
		function b64ToText(b64) {
			var bin = atob(String(b64 || ""));
			var bytes = new Uint8Array(bin.length);
			for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
			try { return new TextDecoder("utf-8").decode(bytes); }
			catch (e) { return bin; }
		}
		/** 二进制 → Blob URL：图片/音视频/PDF 直接给浏览器原生渲染器 */
		function b64ToBlobUrl(b64, mime) {
			var bin = atob(String(b64 || ""));
			var bytes = new Uint8Array(bin.length);
			for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
			return URL.createObjectURL(new Blob([bytes], { type: mime || "application/octet-stream" }));
		}
		function mimeOfName(name) {
			var k = kindOfName(name), ext = (String(name).match(/\.([A-Za-z0-9]+)$/) || [])[1];
			ext = ext ? ext.toLowerCase() : "";
			var map = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
				bmp: "image/bmp", ico: "image/x-icon", avif: "image/avif", svg: "image/svg+xml",
				mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", ogv: "video/ogg",
				mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac",
				pdf: "application/pdf" };
			return map[ext] || "application/octet-stream";
		}

		/* 文本自动换行 + 等宽，长行不撑破面板 */
		function ensureFileCss() {
			if (document.getElementById("platform-ui-file-css")) return;
			var st = document.createElement("style");
			st.id = "platform-ui-file-css";
			st.textContent =
				".pui-file{padding:12px 14px 30px;color:var(--dsw-alias-label-primary,#14161a)}" +
				".pui-file-head{display:flex;align-items:center;gap:8px;margin:0 0 10px;font-size:12.5px;" +
				"color:var(--dsw-alias-label-tertiary,#8b91a0);flex-wrap:wrap}" +
				".pui-file-name{font-weight:600;color:var(--dsw-alias-label-primary,#14161a);font-size:13.5px;" +
				"word-break:break-all}" +
				".pui-file-pre{margin:0;padding:10px 12px;border-radius:9px;overflow:auto;max-height:70vh;" +
				"background:var(--dsw-alias-markdown-code-block,#f1f2f5);border:1px solid var(--dsw-alias-border-l2,#e4e7ee);" +
				"font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px;line-height:1.7;" +
				"white-space:pre-wrap;word-break:break-word;color:var(--dsw-alias-label-secondary,#5c6270)}" +
				".pui-file-media{max-width:100%;border-radius:10px;border:1px solid var(--dsw-alias-border-l2,#e4e7ee);" +
				"background:var(--dsw-alias-bg-layer-1,#f6f7f9);display:block}" +
				".pui-file-frame{width:100%;height:min(70vh,620px);border:1px solid var(--dsw-alias-border-l2,#e4e7ee);" +
				"border-radius:10px;background:#fff}" +
				".pui-file-hint{color:var(--dsw-alias-label-tertiary,#8b91a0);font-size:12.5px;padding:4px 2px}";
			document.head.appendChild(st);
		}

		/* 文件预览正文：唯一职责就是「把文件显示出来」。
		   契约（读官方 TextPreview 的实现得到，别改猜）：
		     · 正文组件从 props 里拿到框架绑定的 `useTabInfo` 钩子 —— 不是我们自己的 prop；
		       地址在 `useTabInfo().tab.contentId` 里（claim() 里写死 contentId = address）。
		     · 取字节走 dsh 自己的远端接口 `ctx.remote.workspaceFiles.readAll(sessionId, path)`，
		       不绕平台接口 —— session 作用域的路径由 dsh 自己解析，和文件树看到的完全一致。
		     · readAll 返回 {ok, value:{data(base64), bytes, offset, eof}}。 */
		function FileTabBody(props) {
			ensureFileCss();
			var useTabInfo = props && props.useTabInfo;
			var ctx = props && props.ctx;
			var tabS = useTabInfo ? useTabInfo() : null;
			var address = String((tabS && tabS.tab && tabS.tab.contentId) || "");
			var parsed = parseFileAddress(address);
			var stS = React.useState({ loading: true, error: null, text: null, url: null, size: 0 });
			var st = stS[0];
			var S2 = stS[1];

			React.useEffect(function () {
				if (!parsed) { S2({ loading: false, error: "这个地址我不认识：" + address, text: null, url: null, size: 0 }); return; }
				var alive = true, madeUrl = null;
				var kind = kindOfName(parsed.path);
				S2({ loading: true, error: null, text: null, url: null, size: 0 });
				var files = ctx && ctx.remote && ctx.remote.workspaceFiles;
				if (!files || !files.readAll) {
					S2({ loading: false, error: "读不到工作区文件接口（workspaceFiles 不可用）", text: null, url: null, size: 0 });
					return;
				}
				if (parsed.scope !== "session") {
					S2({ loading: false, error: "暂不支持这种作用域：" + parsed.scope, text: null, url: null, size: 0 });
					return;
				}
				Promise.resolve(files.readAll(parsed.sessionId, parsed.path)).then(function (r) {
					if (!alive) return;
					if (!r || r.ok === false) {
						S2({ loading: false, error: String((r && r.error) || "读取失败"), text: null, url: null, size: 0 });
						return;
					}
					var v = r.value || r;
					var b64 = v.data || "";
					var size = Number(v.bytes || v.size || 0);
					if (kind === "image" || kind === "video" || kind === "audio" || kind === "pdf") {
						madeUrl = b64ToBlobUrl(b64, mimeOfName(parsed.path));
						S2({ loading: false, error: null, text: null, url: madeUrl, size: size });
					} else if (kind === "html") {
						// HTML 必须走平台的 /w/ 路由，不能用 iframe srcDoc 塞源码 ——
						// 缘由见 server/app.mjs 的 /w/ 段：浏览器是按 URL 的**目录部分**解析相对引用的，
						// 塞成一坨字符串时 <link href="style.css"> 无处可指，页面会只剩白底黑字
						// （2026-09-26 学生「界面只有文字与白色」就是这么来的）。
						// /w/<路径>/index.html 让相对引用自然落到 /w/<路径>/style.css。
						// 这里只把 dsh 地址里的 workspace 相对路径原样拼进 /w/。
						S2({ loading: false, error: null, text: null,
							url: platformBase() + "/w/" + parsed.path.replace(/^\/+/, "").split("/").map(encodeURIComponent).join("/"),
							size: size });
					} else if (kind === "binary") {
						var dot = parsed.path.lastIndexOf(".");
						S2({ loading: false, error: "这种文件（" + (dot >= 0 ? parsed.path.slice(dot) : "未知类型") + "）不能在浏览器里预览，" +
							"大小 " + fmtBytes(size) + "。可以让 AI 帮你处理它。", text: null, url: null, size: size });
					} else {
						S2({ loading: false, error: null, text: b64ToText(b64), url: null, size: size });
					}
				}).catch(function (e) {
					if (alive) S2({ loading: false, error: String((e && e.message) || e), text: null, url: null, size: 0 });
				});
				return function () {
					alive = false;
					if (madeUrl) { try { URL.revokeObjectURL(madeUrl); } catch (e) {} }
				};
			}, [address]);

			if (!parsed) return React.createElement("div", { className: "pui-file" },
				React.createElement("div", { className: "pui-file-hint" }, "这个地址我不认识：", React.createElement("br"), address));
			var kind = kindOfName(parsed.path);
			var head = React.createElement("div", { className: "pui-file-head" },
				React.createElement("span", { className: "pui-file-name" }, basenameOf(address)),
				st.size ? React.createElement("span", null, fmtBytes(st.size)) : null);
			var body;
			if (st.loading) body = React.createElement("div", { className: "pui-file-hint" }, "读取中…");
			else if (st.error) body = React.createElement("div", { className: "pui-file-hint" }, st.error);
			else if (st.url && kind === "image") body = React.createElement("img", { className: "pui-file-media", src: st.url, alt: basenameOf(address) });
			else if (st.url && kind === "video") body = React.createElement("video", { className: "pui-file-media", src: st.url, controls: true });
			else if (st.url && kind === "audio") body = React.createElement("audio", { style: { width: "100%" }, src: st.url, controls: true });
			else if (st.url && kind === "pdf") body = React.createElement("iframe", { className: "pui-file-frame", src: st.url, title: basenameOf(address) });
			else if (st.url && kind === "html") body = React.createElement("iframe", {
				className: "pui-file-frame", title: basenameOf(address),
				sandbox: "allow-scripts allow-forms allow-modals allow-popups", src: st.url
			});
			else body = React.createElement("pre", { className: "pui-file-pre" }, String(st.text == null ? "" : st.text));
			return React.createElement("div", { className: "pui-file" }, head, body);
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
			// cls：给行加类（目前用来加 pui-mobileonly —— 只在手机上出现，桌面当它不存在）
			function NavRow(props) {
				return React.createElement("button", {
					type: "button", title: props.tip || props.label, onClick: props.onClick,
					className: "pui-row" + (props.cls ? " " + props.cls : "")
				},
					React.createElement("span", { style: { flex: "0 0 auto" } }, props.emoji),
					React.createElement("span", { className: "pui-row-label" }, props.label),
					React.createElement("span", { className: "pui-row-num" }, props.value));
			}
			/* ── 手机上要两个入口：左抽屉管导航，右边那个抽屉管文件 ──
			   背景（2026-10-03 他）：手机端左抽屉里装「会话 + 学习中心」这类导航；
			   文件（dsh 右栏的「文件」页签）单独从右边出来，别和导航挤在一起。
			   但右栏在手机上只有一条很深的入口 —— 原来要点「我的项目 → 加号 → 选文件」，
			   等于没有。所以这里补两个明确入口，都只在手机上出现（桌面一字不动）：
			     · 侧栏收起时（手机左上那条图标竖条）：★ 下面加一个 🗂
			     · 侧栏展开时（左抽屉）：学习中心那组里加一行「工作台文件」
			   点它走 dsh 自己的 sidebarRight.openTab("files")，不碰它的状态机。 */
			function openFiles() { openTab("files"); }
			function MiniBtn(props) {
				return React.createElement("button", {
					type: "button", title: props.label, "aria-label": props.label, onClick: props.onClick,
					className: props.cls, style: props.style
				}, props.glyph);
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
				if (!wide) {   // 侧栏收起时只留图标（手机左上那条竖条）
					var mini = { width: "100%", background: C.hover, border: "1px solid " + C.line3,
						color: C.ink, borderRadius: "8px", padding: "6px 0", cursor: "pointer", fontFamily: "inherit" };
					return React.createElement("div", {
						style: { display: "flex", flexDirection: "column", gap: "6px",
							flex: "1 1 auto", minWidth: 0, width: "100%" }
					},
						React.createElement(MiniBtn, { glyph: "★", label: "学习中心", style: mini, onClick: function () { openTab("works"); } }),
						React.createElement(MiniBtn, { glyph: "🗂", label: "文件（在右边打开）", style: mini, cls: "pui-mobileonly", onClick: openFiles }));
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
							onClick: function () { window.open(platformBase() + "/files.html", "_blank", "noopener"); } }),
						React.createElement(NavRow, { emoji: "🗂", label: "工作台文件", cls: "pui-mobileonly",
							tip: "工作台里的文件树（和电脑上右边那一栏是同一个），手机上从右边滑出来", value: "打开 ›",
							onClick: openFiles })),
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

		/* ── "AI 正在干活"提示条：**2026-10-02 已删除**（他：「判定很奇怪，不如直接删了吧」）──
		   删掉的原因（留个记录，免得以后有人又想加回来）：
		   它的判据是**猜 DOM**，不是真状态 ——
		     · 用 `document.querySelectorAll("button")` 找 aria-label 里含「停止生成」的按钮
		       → 依赖 dsh 界面**没改文案**，一改就永远不显示（或永远显示）；
		     · 再用 `[class*=scrollBody]` 这种**模糊类名**取正文长度，判断"是不是安静了"
		       → dsh 换一次类名就失效；
		     · 每 500ms 轮询 + 量 innerText（强制整页重排），当年还因为这个把中文输入打断过。
		   也就是说：**它显示"在干活"的时候不一定在干活，显示"卡住了"的时候也可能正干得好好的** ——
		   一个说不准的提示，比没有提示更糟（学生会照着它去点取消，而取消会真把这一轮掐断）。
		   dsh 自己的输入框按钮（发送/停止）本来就能看出在不在干活，那才是准的。 */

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
					"今天你在「稳定模式」上已经用掉了 " + fmtWan(q.tokensToday) + " token（每天就这么多）。" +
					"接下来这一整天都走免费模型：活照样能干完，就是想得慢一些、复杂一点的活容易出错。" +
					// ⚠️ 这里改过三次名字，教训都记着（别凭印象写，要对着 mymodel.mjs 的 name 写）：
					//    · 2026-10-02：原来写「省钱模式」—— 界面里根本没有这个名字的选项，
					//      指向不存在的按钮比不说更糟（他会去找、找不到，然后以为平台坏了）；
					//    · 2026-10-04：从「混合模式」改成「免费模式」—— 因为同一天去掉了
					//      "撑不住自动升到付费"（那条路现在物理上够不着付费通道，见 freeOnlyRoutes）。
					//      留着"混合/自动升级"就是骗人：学生以为会兜底，实际会直接报错。
					//    这个名字必须和 mymodel.mjs 里 pool 的 name 逐字对得上。
					"想省着点用，可以把模型切成「免费模式」（只用免费通道，绝不会用付费模型）；" +
					(q.resetAt || "第二天早上 8 点额度自动恢复") + "。"));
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
		   拆会话最省（同样 400 步的活拆成 10 条 40 步的会话约 700 万，而不是 5855 万），
		   但**阈值他定在 120 步**（2026-09-27："还是 120 吧"）——提醒太早会打断正在做的事。
		   改进的是另一件事：原来点过「知道了」就**永远**不再出现；现在每多 60 步再提醒一次。 */
		var LONG_SESSION_STEPS = 120;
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

		/* ── 免费模式用哪一家：学生自己选（2026-10-23 他定的）─────────────────
		   他的原话：「免费模式我觉得应该要学生自己选免费模型，然后失败时有提醒降级」。
		   为什么不做成 dsh 模型下拉里多几项：那样会出现"界面写着 Agnes、其实魔搭答的" ——
		   dsh 的模型名是它对上游的承诺，而"这次由哪家免费通道答"是我们的路由细节。
		   所以做成输入框上方一条细选择器：选了谁、上一轮谁答的、有没有降级，一眼看到。
		   数据来自 /api/pool/free（只回自己的；选择存在平台侧，下一次请求就生效、不用重开工作台）。 */
		function FreeModelPick() {
			var st = React.useState(null);
			var busy = React.useState(false);
			React.useEffect(function () {
				var alive = true;
				function load() {
					api("/api/pool/free").then(function (d) {
						if (alive && d && d.channels) st[1](d);
					}).catch(function () { /* 拿不到就不显示，绝不因为这条挡住工作台 */ });
				}
				load();
				var t = window.setInterval(load, 8000);
				return function () { alive = false; window.clearInterval(t); };
			}, []);
			var d = st[0];
			if (!d || d.managed === false || !d.channels || !d.channels.length) return null;
			function choose(e) {
				var id = e.target.value;
				busy[1](true);
				api("/api/pool/free", {
					method: "POST", headers: { "content-type": "application/json" },
					body: JSON.stringify({ id: id }),
				}).then(function (n) { if (n && n.channels) st[1](n); })
					.catch(function () {})
					.then(function () { busy[1](false); });
			}
			/* 上一轮的状态只显示 30 分钟内的：昨天的"降级"今天还挂在输入框上面，就成了误导 */
			var last = d.last, note = null, tone = C.cap;
			if (last && last.free !== false && typeof last.at === "number" && Date.now() - last.at < 30 * 60 * 1000) {
				if (last.status !== 200) { note = "上一轮：免费通道都没连上"; tone = C.gold; }
				else if (last.degraded) {
					var who = last.chosenLabel || last.chosen;
					var to = last.channelLabel || last.channel;
					// 降级原因要写对：看不了图 ≠ 那家挂了（否则学生会去怪一个其实没问题的通道）
					note = last.degradedReason === "vision"
						? "上一轮「" + who + "」看不了图片，已自动改用「" + to + "」"
						: last.degradedReason === "unavailable"
							? "上一轮「" + who + "」现在不可用，已自动改用「" + to + "」"
							: "上一轮「" + who + "」不可用，已自动改用「" + to + "」";
					tone = C.gold;
				} else if (last.channelLabel) { note = "上一轮：" + last.channelLabel; }
			}
			/* 有人选了你选的那家、它现在不能用 → 网关会挂着等，这里给两个按钮（2026-10-25）：
			   点"改用 X"=把自己的偏好改成 X（网关那边下一次轮询就看到，接着把这一轮答完，不用重发消息）。
			   点"继续等"只是关掉提示，网关那边继续等到超时或它自己缓过来。 */
			// 两种来源都要认（2026-10-25）：
			//   d.pending     = 有个请求正**挂着等**你点头（选了的那家满了，还没开始答）
			//   d.last.needConsent = 那个请求**已经失败**了（选的那家这次挂了/不存在），等你选完再重发
			var pend = d.pending || (d.last && d.last.needConsent && Date.now() - d.last.at < 30 * 60 * 1000 ? d.last.needConsent : null);
			var pendBar = null;
			if (pend && pend.chosen) {
				var left = pend.until ? Math.max(0, Math.round((pend.until - Date.now()) / 1000)) : 0;
				pendBar = React.createElement("div", {
					style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap",
						maxWidth: "700px", margin: "0 auto 8px", padding: "7px 10px", fontSize: "12px",
						color: C.ink, background: C.goldSoft || C.card, border: "1px solid " + (C.gold || C.line3),
						borderRadius: "8px", lineHeight: "1.6" },
				},
					React.createElement("span", { style: { flex: "1 1 260px" } },
						"「" + (pend.chosenLabel || pend.chosen) + "」" +
						(pend.why === "rpm" ? "这一分钟用满了" : pend.why === "vision" ? "看不了图片"
							: pend.why === "gone" ? "已经不存在了" : "这次没能回答") +
						(left > 0 ? "，还在等它（约 " + left + " 秒）" : "") +
						(left > 0 ? "。要换一家吗？" : "。换一家后请再发一次消息。")),
					(pend.offer || []).slice(0, 1).map(function (o) {
						return React.createElement("button", {
							key: o.id, disabled: busy[1],
							onClick: function () { choose({ target: { value: o.id } }); },
							style: { background: C.accent, color: "#fff", border: "none", borderRadius: "7px",
								padding: "4px 10px", fontSize: "12px", cursor: "pointer", fontFamily: "inherit" },
						}, "改用 " + o.label);
					}),
					React.createElement("button", {
						disabled: busy[1], onClick: function () { choose({ target: { value: "auto" } }); },
						style: { background: "transparent", color: C.ink3, border: "1px solid " + C.line3,
							borderRadius: "7px", padding: "4px 10px", fontSize: "12px", cursor: "pointer", fontFamily: "inherit" },
					}, "以后都自动选"));
			}
			if (pendBar) return pendBar;
			var opts = [{ id: "auto", label: "自动（推荐）" }].concat(d.channels);
			return React.createElement("div", {
				style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap",
					maxWidth: "700px", margin: "0 auto 8px", fontSize: "12px", color: C.ink3, lineHeight: "1.6" },
			},
				React.createElement("span", { style: { flex: "0 0 auto" } }, "免费模式用"),
				React.createElement("select", {
					value: d.prefer || "auto", onChange: choose, disabled: busy[0],
					title: "只在「免费模式」下生效。选了之后这家坏了会自动换下一家，并在这里告诉你",
					style: { background: C.card, color: C.ink, border: "1px solid " + C.line3,
						borderRadius: "7px", padding: "3px 7px", fontSize: "12px", fontFamily: "inherit",
						maxWidth: "min(60vw, 260px)" },
				}, opts.map(function (c) {
					return React.createElement("option", { key: c.id, value: c.id, disabled: c.ready === false, title: c.note || undefined },
						c.label + (c.ready === false ? "（不可用）" : ""));
				})),
				note ? React.createElement("span", { style: { color: tone, flex: "1 1 240px", minWidth: "0" } }, note) : null);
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

			// 0.7) 「AI 正在干活」提示条 —— **2026-10-02 已删除**（见上面 BusyBar 那段注释：
			//      它靠猜 DOM 判断状态，说不准；说不准的提示比没有提示更糟）。

			// 0.74) 「免费模式用哪一家」选择器（2026-10-23）—— 排在额度提示**上面**：
			//       它是日常选择，额度用完是偶发事件；两条都出现时先看到"我在用谁"。
			ctx.effect(function () {
				return ctx.slots.inject("conversation.composer.dock", function () {
					return ctx.slots.register({
						name: "conversation.composer.dock", id: "platform-free-pick", order: 3,
					}, FreeModelPick);
				});
			}, "platform-ui: 免费模型选择");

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

			// 3) 文件预览页签：认领 dsh-resource://file/**（见上面 FileTabBody 的长注释）
			//    注意 kind 是**我们自己的** platform.file —— 不占官方 "text" 那个 kind，
			//    否则万一官方插件被放回来，两条注册同 kind 同档会直接抛错。
			ctx.effect(function () {
				var ds = [];
				try {
					ds.push(ctx.sidebarRightTabs.register({
						id: "platform-ui:file",
						kind: FILE_KIND,
						patterns: ["dsh-resource://file/**"],
						priority: "fallback",
						canOpen: function (address) { return !!parseFileAddress(address); },
						title: function (address) { return basenameOf(address); },
						guide: [{ order: 130, title: function () { return "看文件"; },
							description: function () { return "点工作区里的文件，在这里看内容"; } }]
					}));
					ds.push(ctx.slots.inject("sidebar.right.pane.tab", function () {
						return ctx.slots.register({
							name: "sidebar.right.pane.tab", key: "platform-ui:file",
							inject: function () { return { ctx: ctx }; }
						}, FileTabBody);
					}));
					console.log("[platform-ui] 已注入文件预览页签（认领 dsh-resource://file/**）");
				} catch (e) { try { console.warn("[platform-ui] 文件页签注册失败", String((e && e.message) || e)); } catch (e2) {} }
				return function () { ds.forEach(function (d) { try { d(); } catch (e) {} }); };
			}, "platform-ui: 文件预览页签");
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
