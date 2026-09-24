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

		function ensurePanel() {
			var old = document.getElementById("platform-center-panel");
			if (old) return old;
			var el = document.createElement("div");
			el.id = "platform-center-panel";
			el.style.cssText = [
				"position:fixed", "right:18px", "bottom:18px", "width:286px", "z-index:99999",
				"background:#141a25", "border:1px solid #2b3a52", "border-radius:14px",
				"padding:15px 17px", "color:#e8eef8",
				"font:13px/1.8 -apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif",
				"box-shadow:0 18px 50px rgba(0,0,0,.55)"
			].join(";");
			el.innerHTML =
				'<div style="font-weight:600;margin-bottom:9px">★ 学习中心</div>' +
				'<div style="color:#a9b6c8">📦 我的作品</div>' +
				'<div style="color:#a9b6c8">📊 我的收获（复盘）</div>' +
				'<div style="color:#a9b6c8">🧭 我的习惯（画像）</div>' +
				'<div style="color:#7c8a9e;margin-top:9px">🧠 AI 知识地图　🎯 教 AI 解决问题　🤖 做自己的 AI 助手</div>' +
				'<div style="margin-top:11px;font-size:11.5px;color:#5a6779">这一块是插件渲染的 —— 没有改 dsh 源码</div>' +
				'<button id="platform-center-close" style="margin-top:11px;width:100%;background:#5b8cff;border:0;' +
				'color:#08101f;border-radius:9px;padding:8px;font-weight:600;cursor:pointer;font-family:inherit">知道了</button>';
			document.body.appendChild(el);
			var btn = document.getElementById("platform-center-close");
			if (btn) btn.onclick = function () { el.parentNode.removeChild(el); };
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
