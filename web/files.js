(() => {
  const $ = id => document.getElementById(id);
  const esc = value => String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let data = [], workspaces = [], loaded = false, requestSeq = 0, folderCounts = new Map();
  const state = {workspace:'',category:'all',path:'',search:'',sort:'newest',grid:false};
  const categories = [['all','全部文件'],['recent','最近修改'],['projects','项目'],['documents','文档'],['images','图片']];
  const icon = type => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">'+(type==='folder' ? '<path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9H3Z"/>' : type==='image' ? '<rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="m4 17 5-5 4 4 3-3 4 4"/>' : '<path d="M6 3h8l4 4v14H6Z"/><path d="M14 3v5h4M9 12h6M9 16h5"/>')+'</svg>';
  const glyph = type => '<span class="file-glyph" data-kind="'+type+'">'+icon(type)+'</span>';
  const name = item => item.path.split('/').pop();
  const parent = item => item.path.includes('/') ? item.path.slice(0,item.path.lastIndexOf('/')) : '';
  const bytes = n => n >= 1e6 ? (n/1e6).toFixed(1)+' MB' : n >= 1024 ? Math.round(n/1024)+' KB' : n+' B';
  const time = n => n ? new Date(n).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'Asia/Shanghai'}) : '—';
  const workspaceTitle = id => workspaces.find(w=>w.id===id)?.title || '工作区';
  const rawUrl = item => '/w/' + (item.workspace ? '@'+encodeURIComponent(item.workspace)+'/' : '') + item.path.split('/').map(encodeURIComponent).join('/');
  const query = (key, value, ws) => { const q=new URLSearchParams();if(value)q.set(key,value);if(ws)q.set('ws',ws);return q.toString(); };
  const downloadUrl = (folder,ws) => '/api/workspace/download?' + query('path',folder,ws);
  const projectUrl = (item,publish=false) => (publish?'/community.html?':'/project.html?') + query(publish?'publish':'path',item.path+'/',item.workspace);
  const typeName = item => item.type==='folder' ? (item.project?'项目文件夹':'文件夹') : ({document:'文档',image:'图片',code:'代码文件',other:'文件'})[item.type];
  const workspaceItems = () => data.filter(item=>item.workspace===state.workspace);
  const matchesCategory = (item,category) => category==='all' || category==='recent' && item.type!=='folder' || category==='projects' && item.project || category==='documents' && item.type==='document' || category==='images' && item.type==='image';
  const folderSummary = item => (folderCounts.get(item.id)||0)+' 个文件';
  let toastTimer;
  function toast(message) { $('fileStatus').textContent=message;$('fileStatus').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('fileStatus').hidden=true,3500); }
  function open(item) { if(item.type==='folder'){state.path=item.path;state.category='all';state.search='';$('search').value='';render();}else openFile(item); }
  function details(item) {
    const folder=item.type==='folder';
    const links=(folder ? '<button class="pui-btn pui-btn--primary" id="enterFolder" type="button">进入文件夹</button>' : '<a class="pui-btn pui-btn--primary" href="'+esc(rawUrl(item))+'" target="_blank" rel="noopener">打开文件 ↗</a>') +
      '<a class="pui-btn" href="'+esc(folder?downloadUrl(item.path,item.workspace):rawUrl(item))+'" download>'+(folder?'打包下载':'下载')+'</a>' +
      '<button class="pui-btn" id="moveEntry" type="button">移动到…</button>' +
      (!folder && editable(item)?'<button class="pui-btn" id="editEntry" type="button">编辑内容</button>':'') +
      (item.project?'<a class="pui-btn" href="'+esc(projectUrl(item))+'">查看项目</a><a class="pui-btn" href="'+esc(projectUrl(item,true))+'">发布到广场</a>':'');
    $('detailBody').innerHTML=glyph(item.type)+'<h2 class="detail-title">'+esc(name(item))+'</h2><span class="pui-badge">'+typeName(item)+'</span><dl class="detail-meta"><dt>位置</dt><dd>'+esc(workspaceTitle(item.workspace)+(parent(item)?' / '+parent(item):''))+'</dd><dt>修改时间</dt><dd>'+time(item.modified)+'</dd><dt>'+(folder?'包含':'大小')+'</dt><dd>'+(folder?folderSummary(item):bytes(item.size))+'</dd></dl><div class="detail-actions">'+links+'</div>';
    if(folder)$('enterFolder').onclick=()=>{$('details').close();open(item);};
    $('moveEntry').onclick=()=>chooseMove(item);
    if($('editEntry'))$('editEntry').onclick=()=>{$('details').close();editFile(item);};
    $('details').showModal();
  }
  const editable = item => /\.(md|markdown|txt|html?|css|js|mjs|json|py|csv|yml|yaml|sh|ts|c|cpp|java)$/i.test(item.path) && item.size<=256*1024;
  let editing, originalText='', revision;
  async function api(url, body) {
    const response=await fetch(url,body?{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});
    const result=await response.json();if(!response.ok)throw new Error(result.error||'操作失败');return result;
  }
  function openFile(item) {
    if(editable(item))editFile(item);
    else window.open(rawUrl(item),'_blank','noopener');
  }
  async function editFile(item) {
    editing=item;$('editorTitle').textContent=name(item);$('editorText').value='';$('editorText').disabled=true;$('saveFile').disabled=true;
    $('editorStatus').textContent='正在读取…';$('editor').showModal();
    try {
      const file=await api('/api/workspace/file?'+query('path',item.path,item.workspace));
      if(file.text===null)throw new Error('此文件无法在线编辑，请下载后修改');
      originalText=file.text;revision=file.mtime;$('editorText').value=file.text;$('editorText').disabled=false;$('saveFile').disabled=false;$('editorStatus').textContent='';
    } catch(e){$('editorStatus').textContent=e.message;}
  }
  function closeEditor(){if($('editorText').value!==originalText&&!$('editorText').disabled&&!confirm('有未保存的修改，确定关闭？'))return;$('editor').close();}
  $('closeEditor').onclick=closeEditor;$('editor').oncancel=e=>{e.preventDefault();closeEditor();};
  window.addEventListener('beforeunload',e=>{if($('editor').open&&!$('editorText').disabled&&$('editorText').value!==originalText){e.preventDefault();e.returnValue='';}});
  $('saveFile').onclick=async()=>{
    $('saveFile').disabled=true;
    try{await api('/api/workspace/save',{path:editing.path,ws:editing.workspace,text:$('editorText').value,mtime:revision});originalText=$('editorText').value;$('editor').close();toast('已保存');await load();}
    catch(e){$('editorStatus').textContent=e.message;}finally{$('saveFile').disabled=false;}
  };
  async function move(item,folder){
    const destination=(folder?folder+'/':'')+name(item);
    if(destination===item.path)return;
    await api('/api/workspace/move',{ws:item.workspace,path:item.path,destination});
    toast('已移动到 '+(folder||'工作区根目录'));await load();
  }
  function chooseMove(item){
    $('details').close();$('moveStatus').textContent='';
    const folders=['',...workspaceItems().filter(i=>i.type==='folder'&&i.path!==item.path&&!i.path.startsWith(item.path+'/')).map(i=>i.path)];
    $('moveTarget').replaceChildren(...folders.map(p=>{const o=document.createElement('option');o.value=p;o.textContent=p||'工作区根目录';return o;}));
    $('moveTarget').value=parent(item);$('moveDialog').showModal();
    $('confirmMove').onclick=async()=>{const button=$('confirmMove');button.disabled=true;try{await move(item,$('moveTarget').value);$('moveDialog').close();}catch(e){$('moveStatus').textContent=e.message;}finally{button.disabled=false;}};
  }
  $('cancelMove').onclick=()=>$('moveDialog').close();
  let dragged;
  function dropTarget(element,folder){
    element.ondragover=e=>{if(!dragged)return;e.preventDefault();e.dataTransfer.dropEffect='move';element.classList.add('drop-target');};
    element.ondragleave=()=>element.classList.remove('drop-target');
    element.ondrop=async e=>{e.preventDefault();element.classList.remove('drop-target');const item=dragged;dragged=null;if(item)try{await move(item,folder);}catch(error){toast(error.message);}};
  }
  function render() {
    const all=workspaceItems(), files=all.filter(i=>i.type!=='folder');
    $('categories').innerHTML=categories.map(([key,label])=>'<button type="button" class="pui-row" data-category="'+key+'" aria-current="'+(state.category===key)+'">'+glyph(key==='projects'?'folder':key==='images'?'image':'document')+'<span>'+label+'</span><span class="pui-row-num">'+(key==='all'?files.length:all.filter(i=>matchesCategory(i,key)).length)+'</span></button>').join('');
    $('categories').querySelectorAll('[data-category]').forEach(button=>button.onclick=()=>{state.category=button.dataset.category;state.path='';render();});
    $('storage').textContent=files.length+' 个文件 · '+bytes(files.reduce((n,i)=>n+i.size,0));
    let entries=all.filter(item=>matchesCategory(item,state.category));
    if(state.search){const q=state.search.toLocaleLowerCase();entries=entries.filter(item=>item.path.toLocaleLowerCase().includes(q));}
    else if(state.category==='all') entries=entries.filter(item=>parent(item)===state.path);
    entries.sort((a,b)=>state.sort==='name'?name(a).localeCompare(name(b),'zh-CN'):state.sort==='size'?(b.size-a.size):b.modified-a.modified);
    if(state.category==='all'&&!state.search) entries.sort((a,b)=>(a.type==='folder'?0:1)-(b.type==='folder'?0:1));
    const locationLabel=categories.find(([key])=>key===state.category)[1];
    const crumbs=state.path.split('/').filter(Boolean);
    $('breadcrumbs').innerHTML='<button class="pui-btn pui-btn--ghost" id="rootCrumb">'+(state.search?'搜索结果':esc(locationLabel))+'</button>' + (!state.search?crumbs.map((part,i)=>'<span>/</span><button type="button" class="pui-btn pui-btn--ghost" data-crumb="'+i+'">'+esc(part)+'</button>').join(''):'');
    $('rootCrumb').onclick=()=>{state.path='';state.search='';$('search').value='';render();};
    $('breadcrumbs').querySelectorAll('[data-crumb]').forEach(button=>button.onclick=()=>{state.path=crumbs.slice(0,Number(button.dataset.crumb)+1).join('/');render();});
    $('resultCount').textContent=entries.length+' 项';
    $('entries').classList.toggle('is-grid',state.grid);document.querySelector('.list-head').hidden=state.grid;
    $('listView').setAttribute('aria-pressed',String(!state.grid));$('gridView').setAttribute('aria-pressed',String(state.grid));
    $('empty').hidden=!loaded || entries.length>0;
    $('emptyTitle').textContent=state.search || state.category!=='all' ? '没有找到文件' : state.path ? '文件夹里还没有文件' : '工作区还是空的';
    $('emptyText').textContent=state.search || state.category!=='all' ? '试试其他关键词，或换一个分类。' : '上传文件，或在工作台里开始一次创作。';
    $('reset').hidden=!state.search && state.category==='all';
    if(!$('upload').disabled)$('upload').textContent=state.path?'＋ 上传到根目录':'＋ 上传文件';
    $('downloadAll').hidden=!loaded;$('downloadAll').href=downloadUrl(state.path,state.workspace);$('downloadAll').textContent=state.path?'打包文件夹':'打包工作区';
    $('entries').innerHTML=entries.map(item=>'<article class="pui-row file-entry"><button class="entry-open" type="button" data-open="'+esc(item.id)+'">'+glyph(item.type)+'<span><b>'+esc(name(item))+'</b><small>'+esc(item.type==='folder'?folderSummary(item)+(item.project?' · 项目':''):state.search||state.category!=='all'?(parent(item)||'工作区根目录')+' · '+typeName(item):typeName(item))+'</small></span></button><span class="entry-date">'+time(item.modified)+'</span><span class="entry-size">'+(item.type==='folder'?'—':bytes(item.size))+'</span><button class="pui-btn entry-more" type="button" data-details="'+esc(item.id)+'" aria-label="'+esc(name(item))+'的更多操作">⋯</button></article>').join('');
    $('entries').querySelectorAll('[data-open]').forEach(button=>button.onclick=()=>open(all.find(item=>item.id===button.dataset.open)));
    $('entries').querySelectorAll('[data-details]').forEach(button=>button.onclick=()=>details(all.find(item=>item.id===button.dataset.details)));
    $('entries').querySelectorAll('.file-entry').forEach(row=>{
      const item=all.find(i=>i.id===row.querySelector('[data-open]').dataset.open);row.draggable=true;
      row.ondragstart=e=>{dragged=item;e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',item.path);};row.ondragend=()=>{dragged=null;document.querySelectorAll('.drop-target').forEach(el=>el.classList.remove('drop-target'));};
      if(item.type==='folder')dropTarget(row,item.path);
    });
    dropTarget($('rootCrumb'),'');
    $('breadcrumbs').querySelectorAll('[data-crumb]').forEach(button=>dropTarget(button,crumbs.slice(0,Number(button.dataset.crumb)+1).join('/')));
    $('listingNote').textContent=state.path?'文件夹中的项目内容':'文件夹优先 · 内容按需打开';
  }
  async function getFiles() {
    const response=await fetch('/api/workspace/files',{credentials:'include',cache:'no-store'});
    if(response.status===401){location.assign('/');throw new Error('请先登录');}
    let body;try{body=await response.json();}catch{throw new Error('服务器返回异常，请稍后重试');}
    if(!response.ok)throw new Error(body.error||'文件列表暂时无法读取');
    return body;
  }
  function normalize(body) {
    const raw=Array.isArray(body.files)?body.files:[];
    workspaces=(body.workspaces||[]).map(w=>({...w,id:String(w.id)}));
    for(const f of raw){const id=String(f.ws||'');if(!workspaces.some(w=>w.id===id))workspaces.push({id,title:f.wsTitle||'工作区'});}
    if(!workspaces.length)workspaces=[{id:'',title:'我的工作区',primary:true}];
    const primary=workspaces.find(w=>w.primary)||workspaces[0];
    if(!workspaces.some(w=>w.id===state.workspace))state.workspace=primary.id;
    $('workspace').replaceChildren(...workspaces.map(w=>{const o=document.createElement('option');o.value=w.id;o.textContent=w.title||'工作区';return o;}));
    $('workspace').value=state.workspace;
    const map=new Map();
    for(const f of raw){
      const path=String(f.name||'').replace(/\/+$/,'');if(!path)continue;
      const workspace=String(f.ws??primary.id), extension=path.split('.').pop().toLowerCase();
      const type=f.dir?'folder':/^(png|jpe?g|gif|webp|svg|avif|bmp|ico)$/.test(extension)?'image':/^(md|txt|pdf|docx?|pptx?|xlsx?|csv|rtf)$/.test(extension)?'document':/^(html?|css|[cm]?js|jsx|ts|tsx|py|java|json|ya?ml|sh|c|cpp|go|rs|sql)$/.test(extension)?'code':'other';
      const item={id:JSON.stringify([workspace,path]),path,workspace,type,size:Number(f.size)||0,modified:Number(f.mtime)||0,project:!!f.dir&&!path.includes('/')};
      map.set(item.id,item);
      const parts=path.split('/');for(let i=1;i<parts.length;i++){const dir=parts.slice(0,i).join('/'),id=JSON.stringify([workspace,dir]);if(!map.has(id))map.set(id,{id,path:dir,workspace,type:'folder',size:0,modified:item.modified,project:i===1});}
    }
    data=[...map.values()];folderCounts=new Map();
    for(const item of data){
      if(item.type==='folder')continue;
      const parts=item.path.split('/');
      for(let i=1;i<parts.length;i++){const id=JSON.stringify([item.workspace,parts.slice(0,i).join('/')]);folderCounts.set(id,(folderCounts.get(id)||0)+1);}
    }
  }
  async function load() {
    const seq=++requestSeq;$('loadStatus').hidden=false;$('loadStatus').textContent='正在读取文件…';$('loadStatus').dataset.error='false';
    try{
      const body=await getFiles();if(seq!==requestSeq)return;
      normalize(body);loaded=true;$('workspace').disabled=false;$('upload').disabled=false;$('loadStatus').hidden=true;
      if(state.path&&!workspaceItems().some(i=>i.type==='folder'&&i.path===state.path))state.path='';
      render();
    }catch(error){
      if(seq!==requestSeq)return;
      $('loadStatus').dataset.error='true';$('loadStatus').textContent=error.message;
      const retry=document.createElement('button');retry.className='pui-btn';retry.textContent='重新读取';retry.type='button';retry.onclick=load;$('loadStatus').append(retry);
      if(!loaded){$('entries').replaceChildren();$('empty').hidden=true;}
    }
  }
  const toBase64=file=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]||'');reader.onerror=reject;reader.readAsDataURL(file);});
  $('upFile').onchange=async()=>{
    const files=Array.from($('upFile').files||[]);if(!files.length)return;
    if(files.some(f=>f.size>20*1024*1024)){toast('单个文件不能超过 20MB');$('upFile').value='';return;}
    const workspace=state.workspace, button=$('upload');button.disabled=true;button.textContent='上传中…';
    try{
      const encoded=await Promise.all(files.map(async f=>({name:f.name,dataBase64:await toBase64(f)})));
      const response=await fetch('/api/workspace/upload',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({files:encoded,ws:workspace})});
      if(response.status===401){location.assign('/');return;}
      if(response.status===413)throw new Error('文件总量过大，请分几次上传');
      const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'上传失败，请稍后重试');
      toast('已上传 '+(result.saved?.length||0)+' 个文件到「'+workspaceTitle(workspace)+'」根目录');
      if(state.workspace===workspace){state.path='';state.search='';state.category='all';$('search').value='';}
      await load();
    }catch(error){toast(error.message||'上传失败，请稍后重试');}
    finally{button.disabled=false;button.textContent=state.path?'＋ 上传到根目录':'＋ 上传文件';$('upFile').value='';}
  };
  $('workspace').onchange=()=>{state.workspace=$('workspace').value;state.path='';state.category='all';state.search='';$('search').value='';render();};
  $('search').oninput=()=>{state.search=$('search').value.trim();render();};
  $('sort').onchange=()=>{state.sort=$('sort').value;render();};
  $('listView').onclick=()=>{state.grid=false;render();};$('gridView').onclick=()=>{state.grid=true;render();};
  $('reset').onclick=()=>{state.category='all';state.path='';state.search='';$('search').value='';render();};
  $('upload').onclick=()=>$('upFile').click();
  document.querySelector('.close-details').onclick=()=>$('details').close();
  load();
})();
