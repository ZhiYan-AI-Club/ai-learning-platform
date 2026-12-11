/**
 * 登录页面。**不走 dsh 的设计系统**：这是个独立小页面，用自己的一点点内联样式。
 *
 * 平台地址**不让同学填**：它在安装时由管理员写进插件配置（cordis patch 的 config.url），
 * 页面上只留账号和密码。没配置时才退化成"地址也要填"——那是给排障用的，不是给学生用的。
 */
export function renderPage({ defaultUrl }) {
  const fixed = String(defaultUrl ?? '').trim()
  const hasUrl = fixed !== ''
  const shown = escapeHtml(fixed)

  const addressBlock = hasUrl
    ? '<p class="platform">平台：' + shown + '</p>'
    : '<label for="base">平台地址</label><input id="base" placeholder="https://你的平台域名" autocomplete="off">'

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>登录平台 · 社团电脑</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: #0b0f17; color: #e6edf7;
    font: 14px/1.7 -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif; }
  .card { width: min(420px, calc(100vw - 32px)); background: #141b26; border: 1px solid #243044;
    border-radius: 14px; padding: 26px 24px; }
  h1 { font-size: 17px; margin: 0 0 4px; }
  p.hint { color: #8b9bb4; font-size: 12.5px; margin: 0 0 18px; }
  p.platform { color: #b6c2d4; font-size: 12.5px; margin: 0 0 16px;
    padding: 7px 10px; background: #0f1520; border: 1px solid #243044; border-radius: 8px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  label { display: block; font-size: 12.5px; color: #b6c2d4; margin: 0 0 6px; }
  input { width: 100%; padding: 10px 12px; margin-bottom: 14px; border-radius: 9px;
    border: 1px solid #2e3b52; background: #0f1520; color: #e6edf7; font: inherit;
    transition: border-color .15s ease; }
  input:focus { outline: none; border-color: #4d8dff; }
  button { width: 100%; padding: 10px 12px; border-radius: 9px; border: 1px solid #4d8dff;
    background: #4d8dff; color: #0b0f17; font: inherit; font-weight: 600; cursor: pointer;
    transition: filter .15s ease; }
  button:hover { filter: brightness(1.08); }
  button:disabled { opacity: .55; cursor: default; }
  button.ghost { background: transparent; color: #e6edf7; border-color: #2e3b52; font-weight: 400; }
  .msg { margin: 12px 0 0; font-size: 12.5px; min-height: 20px; }
  .err { color: #ff7b72; } .ok { color: #3fb950; }
  .done { display: none; }
  .done.on { display: block; }
  .row { display: flex; gap: 10px; margin-top: 6px; }
</style>
</head>
<body>
<div class="card">
  <div id="form">
    <h1>登录平台</h1>
    <p class="hint">用你的平台账号登录。登录后 dsh 里马上就能用平台的模型。</p>
    ${addressBlock}
    <label for="username">账号</label>
    <input id="username" placeholder="登录名，或者你填过的名字" autocomplete="username">
    <label for="password">密码</label>
    <input id="password" type="password" autocomplete="current-password">
    <div class="row">
      <button id="go">登录</button>
    </div>
    <p class="msg" id="msg"></p>
  </div>
  <div id="done" class="done">
    <h1>已经登录</h1>
    <p class="hint" id="who"></p>
    <p class="hint">回到 dsh，模型选择里就能看到「平台」这一组。用完在这里退出，服务器上那把钥匙会一起作废。</p>
    <p class="hint">命令行工具也在插件里：<a href="/club-login/qiao.mjs" download>下载 qiao.mjs</a>。建仓库、推代码、传作品都能用（用法见插件 README）。</p>
    <button class="ghost" id="out">退出登录</button>
    <p class="msg" id="msg2"></p>
  </div>
</div>
<script>
  var $ = function (id) { return document.getElementById(id) }
  var FIXED_BASE = ${JSON.stringify(hasUrl ? fixed : '')}
  function say(el, text, kind) { el.className = 'msg ' + (kind || ''); el.textContent = text }
  function baseValue() { var el = $('base'); return el ? el.value.trim() : FIXED_BASE }

  function showStatus(s) {
    if (s.loggedIn) {
      $('form').style.display = 'none'; $('done').classList.add('on')
      $('who').textContent = '当前账号：' + s.user + '（这台电脑叫「' + s.name + '」）'
    } else {
      $('done').classList.remove('on'); $('form').style.display = 'block'
    }
  }

  fetch('/club-login/api/status', { cache: 'no-store' })
    .then(function (r) { return r.json() }).then(showStatus).catch(function () {})

  $('go').onclick = function () {
    var base = baseValue(), username = $('username').value.trim(), password = $('password').value
    if (!base) { say($('msg'), '这台机器还没配平台地址，找管理员', 'err'); return }
    if (!username || !password) { say($('msg'), '账号和密码都要填', 'err'); return }
    $('go').disabled = true; say($('msg'), '正在登录…')
    fetch('/club-login/api/login', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ base: base, username: username, password: password })
    }).then(function (r) {
      // 用 text 再自己 parse：后端一抛错，dsh 的 webserver 回的是 400 **空响应**，
      // 直接 r.json() 会 reject，页面就只能说"连不上 dsh"——真正的原因被吞掉了。
      return r.text().then(function (t) {
        var j = null
        try { j = JSON.parse(t) } catch (e) {}
        return { ok: r.ok, status: r.status, j: j || {} }
      })
    })
      .then(function (o) {
        $('go').disabled = false
        $('password').value = ''
        if (!o.ok) { say($('msg'), o.j.error || ('登录失败（HTTP ' + o.status + '）'), 'err'); return }
        say($('msg'), '登录成功' + (o.j.tools ? '（挂上 ' + o.j.tools + ' 个平台工具）' : ''), 'ok')
        setTimeout(function () {
          fetch('/club-login/api/status', { cache: 'no-store' }).then(function (r) { return r.json() }).then(showStatus)
        }, 300)
      })
      .catch(function () { $('go').disabled = false; say($('msg'), '连不上 dsh，重开一次页面试试', 'err') })
  }

  $('out').onclick = function () {
    fetch('/club-login/api/logout', { method: 'POST' })
      .then(function (r) { return r.json() })
      .then(function () { say($('msg2'), '', ''); $('username').value = ''; showStatus({ loggedIn: false }) })
      .catch(function () { say($('msg2'), '退出失败，重开一次页面试试', 'err') })
  }
</script>
</body>
</html>`
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
}
