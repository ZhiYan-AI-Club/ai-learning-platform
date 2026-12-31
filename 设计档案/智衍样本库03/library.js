// Local renderers; only the slot arguments accept trusted HTML.
window.ZY = (()=>{
  const esc = s=>String(s).replace(/[&<>"']/g,c=>`&#${c.charCodeAt(0)};`);
  const root = document.documentElement;
  const arr=(n,f)=>Array.from({length:n},(_,i)=>f(i)).join('');
  // 第四辑的小印记，静态占位。
  function seal(n){
    const m=5+n%5;
    return `<svg class="seal" viewBox="-110 -110 220 220" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6">${arr(m,i=>`<ellipse rx="88" ry="${21+n*2}" transform="rotate(${i*180/m})"/>`)}<circle r="${32+n*2}"/><circle r="100"/><circle r="8" fill="currentColor"/></svg>`;
  }
  const button=(label,action,primary=false)=>`<button class="pui-btn pui-fx-lift${primary?' pui-btn--primary':''}" data-action="${esc(action)}">${esc(label)}</button>`;
  const heading=(title,slot='')=>`<div class="line heading"><h2>${esc(title)}</h2>${slot}</div>`;
  const row=({title,kind='',date='',mark=0,action})=>`<button class="pui-row" data-action="${esc(action)}">${mark?seal(mark):''}<strong>${esc(title)}</strong>${kind?`<small>${esc(kind)}</small>`:''}${date?`<time>${esc(date)}</time>`:''}</button>`;
  const work=({title,kind,art,id})=>`<a class="work" href="#work/${esc(id)}">${art?`<img src="${esc(art)}.jpg" alt="">`:''}<h3>${esc(title)}</h3><small>${esc(kind)}</small></a>`;
  function theme(style,dark){root.dataset.style=style==='lab'?'lab':'book';root.classList.toggle('dark',!!dark)}
  return {esc,seal,button,heading,row,work,theme};
})();
