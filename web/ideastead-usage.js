function renderIdeastead(container, data) {
  container.replaceChildren();
  if (!data.latest) return;
  function line(tag, text, cls) {
    var el = document.createElement(tag);
    el.textContent = text;
    if (cls) el.className = cls;
    container.appendChild(el);
  }
  function usd(n) { return "$" + n.toFixed(4); }
  line("h3", "账户余额 " + usd(data.latest.balance) + (data.stale || data.failure ? "（上次记录）" : ""));
  line("p", "官方累计用量 " + usd(data.latest.used) + " · 采样于 " + new Date(data.latest.at).toLocaleString("zh-CN", {timeZone:"Asia/Shanghai"}) + " 北京时间", "cap");
  data.windows.forEach(function (w) {
    var reason = data.stale ? "采样已过期" : w.gaps ? "有 " + w.gaps + " 段数据异常或缺失" : w.inferred > w.limit ? "推算超出上限" : "采样时间不足";
    line("strong", (w.hours === 5 ? "近 5 小时" : "近 7 天") + " · 上限 $" + w.limit + " · " +
      (w.remaining == null ? "暂不估算（" + reason + "）" : "预计剩余 " + usd(w.remaining)), "pui-row");
    line("p", "有效采样 " + Math.floor(w.coveredMinutes / 60) + " 小时 " + w.coveredMinutes % 60 + " 分钟 · 疑似套餐抵扣 " + usd(w.inferred) + " · 观测到余额下降 " + usd(w.wallet), "cap");
  });
  line("p", "按滚动窗口估算：累计用量增量减去同期余额下降。赠送、调账或固定重置时间都可能影响结果，以官方订阅页为准。", "cap");
}
