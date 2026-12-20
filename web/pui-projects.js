/* 只接收展示字段；封面由调用者提供 DOM 节点，不从项目内容生成。 */
(() => {
  function node(tag, cls, text) {
    const el = document.createElement(tag);
    el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  }
  function action(text, run, cls='pui-btn') {
    const b = node('button',cls,text);
    b.type='button'; b.onclick=run;
    return b;
  }
  function stamp(item,size) {
    const el=node('span',size>96?'pui-watermark':'');
    el.innerHTML=PuiMarks.mark(item.seed,size);
    return el;
  }
  function row(item,open) {
    const b=action('',()=>open(item),'pui-row');
    b.append(stamp(item,32),node('strong','',item.name),node('small','',item.kind),node('time','',item.updated),node('span','','↗'));
    return b;
  }
  function tile(item,open) {
    const b=action('',()=>open(item),'pui-stack pui-card');
    if(item.cover) b.append(item.cover());
    const header=node('span','pui-cluster');
    header.append(stamp(item,32),node('strong','',item.name));
    b.append(header,node('small','',`${item.kind}　/　${item.updated}`),node('span','',item.summary));
    return b;
  }
  function detail(item) {
    const dialog=node('dialog','');dialog.setAttribute('aria-label',item.name);
    const body=node('div','pui-stack');
    body.append(node('span','pui-kicker',item.kind),node('h2','',item.name));
    if(item.cover) body.append(item.cover()); else body.append(stamp(item,96));
    body.append(node('p','',item.summary),action('关闭',()=>dialog.close()));
    dialog.append(body);document.body.append(dialog);dialog.onclose=()=>dialog.remove();dialog.showModal();
  }
  function index(root,items,open=detail) {
    const filters=node('div','pui-cluster'),grid=node('div','pui-grid');
    const status=node('small','');status.setAttribute('role','status');
    function apply(kind) {
      for(const b of filters.children) b.setAttribute('aria-pressed',String(b.textContent===kind));
      const matches=items.filter(x=>kind==='全部'||x.kind===kind);
      status.textContent=`${matches.length} 件作品`;
      grid.replaceChildren(...matches.map(x=>tile(x,open)));
      if(!matches.length) grid.append(node('p','pui-empty','还没有可展示的作品。'));
    }
    for(const kind of new Set(['全部',...items.map(x=>x.kind)])) filters.append(action(kind,()=>apply(kind)));
    root.classList.add('pui-stack');root.replaceChildren(node('h1','','作品索引'),filters,status,grid);apply('全部');
  }
  function home(root,{current,recent,selection,tasks,learn,bridge,browse,open=detail}) {
    const feature=node('div','pui-feature'), article=node('article','pui-stack');
    const links=node('div','pui-cluster');
    links.append(action('桌面交接　↗',bridge,'pui-btn pui-btn--primary'),action('项目简介',()=>open(current),'pui-btn pui-btn--ghost'));
    article.append(stamp(current,256),node('div','pui-kicker','01　/　继续创作'),node('h1','',current.name),node('p','',current.summary),links);
    const aside=node('aside',''),heading=node('div','pui-cluster pui-between');
    const done=tasks.filter(t=>t.done).length;
    heading.append(node('h2','','本周任务'),node('span','pui-num',`${done} / ${tasks.length}`));aside.append(heading);
    if(!tasks.length) aside.append(node('p','pui-empty','本周暂无任务'));
    else {
      const progress=node('progress','');progress.max=tasks.length;progress.value=done;progress.setAttribute('aria-label','本周任务进度');aside.append(progress);
      tasks.forEach((t,i)=>{
        const b=action('',()=>learn(t),'pui-row');
        b.append(node('span','pui-num',String(i+1).padStart(2,'0')),node('strong','',t.name),node('small','',t.done?'已完成 ✓':'继续 →'));aside.append(b);
      });
    }
    feature.append(article,aside);
    const lower=node('div','pui-split pui-index'),list=node('section',''),pick=node('section','');
    list.append(node('h2','pui-chapter','最近项目'),...recent.map(x=>row(x,open)),action('全部作品　→',browse,'pui-btn pui-btn--ghost'));
    if(!recent.length)list.append(node('p','pui-empty','还没有最近项目'));
    pick.append(node('h2','pui-chapter','社团选刊'),tile(selection,open));lower.append(list,pick);
    root.classList.add('pui-stack');root.replaceChildren(feature,lower);
  }
  window.PuiProjects=Object.freeze({row,tile,detail,index,home});
})();
