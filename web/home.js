/* 首页只编排现有接口；工作台启动、登录、通知仍由首页原逻辑负责。 */
async function homeGet(url) {
  const r = await fetch(url, { cache: 'no-store' });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || '读取失败，请稍后重试');
  return j;
}
function homeEscape(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
}
async function loadHomeUsage() {
  const user = ME;
  try {
    const j = await homeGet('/api/usage');
    if (ME !== user) return;
    document.getElementById('homeTokens').textContent = fmtTokens(j.total);
    document.getElementById('homeUsageNote').textContent = j.asOf ? '本人工作台累计 · 更新于 ' + fmtTime(j.asOf) : '本人工作台累计 · 暂无使用记录';
  } catch {
    if (ME !== user) return;
    document.getElementById('homeTokens').textContent = '—';
    document.getElementById('homeUsageNote').textContent = '用量暂时未能读取，可稍后在详情页查看';
  }
}
async function loadHomeProjects() {
  const user = ME, box = document.getElementById('myProj'), loose = document.getElementById('looseLine');
  try {
    const j = await homeGet('/api/workspace/projects');
    if (ME !== user) return;
    const all = j.projects || [], projects = all.filter(p => p.kind === 'folder').sort((a,b) => (b.newest || 0) - (a.newest || 0));
    const multi = (j.workspaces || []).length > 1;
    const query = p => p.ws ? '&ws=' + encodeURIComponent(p.ws) : '';
    const view = p => '/project.html?path=' + encodeURIComponent(p.name + '/') + query(p);
    const meta = p => [multi ? p.wsTitle || '工作区' : '', (p.count || 0) + ' 个文件', fmtSize(p.bytes), p.newest ? fmtTime(p.newest) + ' 更新' : ''].filter(Boolean).join(' · ');
    const actions = p => '<div class="home-project-actions"><button type="button" class="pui-btn" data-home-workbench>打开工作台</button><a href="/api/workspace/download?path=' + encodeURIComponent(p.name) + query(p) + '" download>打包带走</a><a href="/community.html?publish=' + encodeURIComponent(p.name + '/') + query(p) + '">发布到广场</a></div>';
    const p = projects[0];
    if (!p) {
      box.innerHTML = '<div class="pui-card home-empty"><h2>从第一个想法开始</h2><p>在工作台里和 AI 做一个项目，整理进文件夹后就会出现在这里。</p><button class="pui-btn pui-btn--primary" type="button" data-home-workbench>打开工作台 →</button></div>';
    } else {
      const cover = (p.files || []).find(f => new RegExp('^' + p.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/cover\\.(png|jpe?g|webp)$', 'i').test(f.name));
      const src = cover ? '/w/' + (p.ws ? '@' + encodeURIComponent(p.ws) + '/' : '') + cover.name.split('/').map(encodeURIComponent).join('/') : '';
      box.innerHTML = '<article class="pui-card featured pui-grad-surface"><a class="project-cover" href="' + homeEscape(view(p)) + '" aria-label="查看项目：' + homeEscape(p.name) + '"><span class="math-symbol">' + homeEscape(p.name) + '</span><span class="cover-caption">我的创作</span>' + (src ? '<img src="' + homeEscape(src) + '" alt="" loading="lazy">' : '') + '</a><div class="project-detail"><span class="pui-badge">最近编辑</span><h2>' + homeEscape(p.name) + '</h2><p>' + homeEscape(meta(p)) + '</p><div class="project-footer"><a class="pui-btn pui-btn--primary" href="' + homeEscape(view(p)) + '">打开项目 →</a></div>' + actions(p) + '</div></article>';
      if (projects.length > 1) box.innerHTML += '<div class="section-heading secondary-heading"><h3>其他项目</h3><span>' + (projects.length - 1) + ' 个项目</span></div>' + projects.slice(1).map((p,i) => '<div class="pui-row project-row"><span class="project-icon">' + String(i+1).padStart(2,'0') + '</span><div class="project-info"><a href="' + homeEscape(view(p)) + '"><b>' + homeEscape(p.name) + '</b></a><small>' + homeEscape(meta(p)) + '</small>' + actions(p) + '</div><a class="row-arrow" href="' + homeEscape(view(p)) + '" aria-label="查看项目：' + homeEscape(p.name) + '">↗</a></div>').join('');
    }
    box.querySelectorAll('img').forEach(img => { img.onerror = () => img.remove(); });
    box.querySelectorAll('[data-home-workbench]').forEach(b => { b.onclick = openWs; });
    const n = all.filter(p => p.kind !== 'folder').reduce((sum,p) => sum + (p.count || 1),0);
    loose.hidden = !n;
    loose.replaceChildren();
    if (n) {
      loose.append('还有 ' + n + ' 个文件未整理进项目文件夹。');
      const a = document.createElement('a'); a.href = '/files.html'; a.textContent = '查看我的文件 →'; loose.append(a);
    }
  } catch {
    if (ME !== user) return;
    loose.hidden = true;
    box.innerHTML = '<div class="pui-card home-empty"><p>项目暂时未能读取。</p><button class="pui-btn" id="retryHomeProjects" type="button">重新读取</button> <a href="/files.html">查看我的文件 →</a></div>';
    document.getElementById('retryHomeProjects').onclick = loadHomeProjects;
  }
}
