(() => {
  const $ = id => document.getElementById(id);
  const esc = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const day = Date.parse('2026-11-06T00:00:00+08:00');
  const data = [
    ['math','交互式数学练习','folder',0,16,true],['plants','植物观察日记','folder',0,14,true],['notes','AI 学习笔记','folder',0,12,false],['materials','课程资料','folder',0,9,false],
    ['plan','本周学习计划.md','document',2480,15],['ideas','灵感收集.md','document',6120,13],['slide','AI 入门课件.pdf','document',2480000,11],['cover','观察记录.png','image',864000,10],
    ['math-index','交互式数学练习/index.html','code',18400,16],['math-css','交互式数学练习/style.css','code',8200,15],['math-cover','交互式数学练习/cover.png','image',148000,14],
    ['plant-index','植物观察日记/index.html','code',12400,14],['plant-note','植物观察日记/观察记录.md','document',3200,13],['note-start','AI 学习笔记/第一周.md','document',4300,12],['course-pdf','课程资料/提示词练习.pdf','document',1240000,9]
  ].map(([id,path,type,size,hour,project=false])=>({id,path,type,size,modified:day+hour*3600000,project,workspace:'main'}));
  data.push({id:'personal-doc',path:'阅读清单.md',type:'document',size:1600,modified:day+11*3600000,workspace:'personal'});
  const state = {workspace:'main',category:'all',path:'',search:'',sort:'newest',grid:false};
  const categories = [['all','全部文件'],['recent','最近修改'],['projects','项目'],['documents','文档'],['images','图片']];
  const icon = type => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">'+(type==='folder' ? '<path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9H3Z"/>' : type==='image' ? '<rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="m4 17 5-5 4 4 3-3 4 4"/>' : '<path d="M6 3h8l4 4v14H6Z"/><path d="M14 3v5h4M9 12h6M9 16h5"/>')+'</svg>';
  const glyph = type => '<span class="file-glyph" data-kind="'+type+'">'+icon(type)+'</span>';
  const name = item => item.path.split('/').pop();
  const parent = item => item.path.includes('/') ? item.path.slice(0,item.path.lastIndexOf('/')) : '';
  const bytes = n => n >= 1e6 ? (n/1e6).toFixed(1)+' MB' : n >= 1024 ? Math.round(n/1024)+' KB' : n+' B';
  const time = n => new Date(n).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai'});
  const typeName = item => item.type==='folder' ? (item.project?'项目文件夹':'文件夹') : ({document:'文档',image:'图片',code:'代码文件'})[item.type];
  const workspaceItems = () => data.filter(item=>item.workspace===state.workspace);
  const matchesCategory = (item,category) => category==='all' || category==='recent' && item.type!=='folder' || category==='projects' && item.project || category==='documents' && item.type==='document' || category==='images' && item.type==='image';
  const children = folder => workspaceItems().filter(item=>item.type!=='folder' && item.path.startsWith(folder.path+'/'));
  let toastTimer;
  function toast(message) { $('previewStatus').textContent=message;$('previewStatus').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('previewStatus').hidden=true,3500); }
  function open(item) { if(item.type==='folder'){state.path=item.path;state.category='all';state.search='';$('search').value='';render();}else details(item); }
  function details(item) {
    $('detailBody').innerHTML=glyph(item.type)+'<h2 class="detail-title">'+esc(name(item))+'</h2><span class="pui-badge">'+typeName(item)+'</span><dl class="detail-meta"><dt>位置</dt><dd>'+esc((state.workspace==='main'?'学习工作区':'个人工作区')+(parent(item)?' / '+parent(item):''))+'</dd><dt>修改时间</dt><dd>今天 '+time(item.modified)+'</dd><dt>'+(item.type==='folder'?'包含':'大小')+'</dt><dd>'+(item.type==='folder'?children(item).length+' 个文件':bytes(item.size))+'</dd></dl><div class="detail-actions">'+(item.type==='folder'?'<button class="pui-btn pui-btn--primary" data-action="enter">进入文件夹</button>':'<button class="pui-btn pui-btn--primary" data-action="preview">打开文件</button>')+'<button class="pui-btn" data-action="download">'+(item.type==='folder'?'打包下载':'下载')+'</button>'+(item.project?'<button class="pui-btn" data-action="publish">发布到广场</button>':'')+'</div>';
    $('detailBody').querySelectorAll('[data-action]').forEach(button=>button.onclick=()=>{
      if(button.dataset.action==='enter'){$('details').close();open(item);return;}
      $('details').close();toast(button.dataset.action==='publish'?'这是示例项目，预览中不会发布。':button.dataset.action==='download'?'这是示例文件，预览中不提供下载。':'这是示例文件，正式版可打开实际内容。');
    });
    $('details').showModal();
  }
  function render() {
    const all=workspaceItems(), folders=all.filter(i=>i.type==='folder'), files=all.filter(i=>i.type!=='folder');
    $('categories').innerHTML=categories.map(([key,label])=>'<button type="button" class="pui-row" data-category="'+key+'" aria-current="'+(state.category===key)+'">'+glyph(key==='projects'?'folder':key==='images'?'image':'document')+'<span>'+label+'</span><span class="pui-row-num">'+(key==='all'?files.length:all.filter(i=>matchesCategory(i,key)).length)+'</span></button>').join('');
    $('categories').querySelectorAll('[data-category]').forEach(button=>button.onclick=()=>{state.category=button.dataset.category;state.path='';render();});
    $('storage').textContent=files.length+' 个文件 · '+bytes(files.reduce((n,i)=>n+i.size,0));
    let entries=all.filter(item=>matchesCategory(item,state.category));
    if(state.search){const q=state.search.toLocaleLowerCase();entries=entries.filter(item=>item.path.toLocaleLowerCase().includes(q));}
    else if(state.category==='all') entries=entries.filter(item=>parent(item)===state.path);
    entries.sort((a,b)=>state.sort==='name'?name(a).localeCompare(name(b),'zh-CN'):state.sort==='size'?(b.size-a.size):b.modified-a.modified);
    if(state.category==='all'&&!state.search) entries.sort((a,b)=>(a.type==='folder'?0:1)-(b.type==='folder'?0:1));
    const locationLabel=categories.find(([key])=>key===state.category)[1];
    $('breadcrumbs').innerHTML='<button class="pui-btn pui-btn--ghost" id="rootCrumb">'+(state.search?'搜索结果':locationLabel)+'</button>'+(state.path&&!state.search?'<span>/</span><b>'+esc(state.path)+'</b>':'');
    $('rootCrumb').onclick=()=>{state.path='';state.search='';$('search').value='';render();};
    $('resultCount').textContent=entries.length+' 项';
    $('entries').classList.toggle('is-grid',state.grid);document.querySelector('.list-head').hidden=state.grid;
    $('listView').setAttribute('aria-pressed',String(!state.grid));$('gridView').setAttribute('aria-pressed',String(state.grid));
    $('empty').hidden=entries.length>0;
    $('entries').innerHTML=entries.map(item=>'<article class="pui-row file-entry"><button class="entry-open" type="button" data-open="'+item.id+'">'+glyph(item.type)+'<span><b>'+esc(name(item))+'</b><small>'+esc(item.type==='folder'?children(item).length+' 个文件'+(item.project?' · 项目':''):state.search||state.category!=='all'?(parent(item)||'工作区根目录')+' · '+typeName(item):typeName(item))+'</small></span></button><span class="entry-date">今天 '+time(item.modified)+'</span><span class="entry-size">'+(item.type==='folder'?'—':bytes(item.size))+'</span><button class="pui-btn entry-more" type="button" data-details="'+item.id+'" aria-label="'+esc(name(item))+'的更多操作">⋯</button></article>').join('');
    $('entries').querySelectorAll('[data-open]').forEach(button=>button.onclick=()=>open(all.find(item=>item.id===button.dataset.open)));
    $('entries').querySelectorAll('[data-details]').forEach(button=>button.onclick=()=>details(all.find(item=>item.id===button.dataset.details)));
    $('listingNote').textContent=state.path?'文件夹中的项目内容':'文件夹优先 · 内容按需打开';
  }
  $('workspace').onchange=()=>{state.workspace=$('workspace').value;state.path='';state.category='all';state.search='';$('search').value='';render();};
  $('search').oninput=()=>{state.search=$('search').value.trim();render();};
  $('sort').onchange=()=>{state.sort=$('sort').value;render();};
  $('listView').onclick=()=>{state.grid=false;render();};$('gridView').onclick=()=>{state.grid=true;render();};
  $('reset').onclick=()=>{state.category='all';state.path='';state.search='';$('search').value='';render();};
  $('upload').onclick=()=>toast('当前为设计预览，文件不会上传。');
  document.querySelector('.close-details').onclick=()=>$('details').close();
  render();
})();
