(() => {
  const $=id=>document.getElementById(id);
  const sections={space:'我的空间',projects:'作品索引',learn:'学习与交接',controls:'组件与状态',atoms:'设计原子',brand:'徽标与印谱'};
  function show(id, target) {
    for(const b of $('tabs').children){
      const selected=b.dataset.panel===id, pane=$(b.dataset.panel);
      pane.hidden=!selected; pane.classList.toggle('pui-fx-turn',selected);
      if(selected)b.setAttribute('aria-current','page');else b.removeAttribute('aria-current');
    }
    if(target){const el=$(target);el.tabIndex=-1;el.focus({preventScroll:true});el.scrollIntoView({block:'start'});}
  }
  for(const [id,label] of Object.entries(sections)){
    const b=document.createElement('button');b.dataset.panel=id;b.textContent=label;
    b.setAttribute('aria-controls',id);b.onclick=()=>show(id);$('tabs').append(b);
  }
  function bridgePrint(){
    const frame=document.createElement('span');frame.className='pui-art';
    frame.innerHTML=`<svg viewBox="0 0 600 175" style="display:block;width:100%" aria-hidden="true">
      <rect width="600" height="175" fill="var(--pui-print)"/><circle cx="456" cy="70" r="52" fill="var(--pui-sun)"/>
      <path fill="var(--pui-water)" d="M0 138L140 103L305 145L450 126L600 97V175H0Z"/>
      <g fill="none" stroke="var(--pui-paper)"><path stroke-width="4" d="M0 93H600 M0 100H600 M56 175Q290 -161 544 175"/>
      ${Array.from({length:29},(_,i)=>`<path d="M${i*16+76} 93V${7+(i-14)**2*.72}"/>`).join('')}</g>
      <path fill="var(--pui-print)" d="M0 132L200 166L380 145L600 163V175H0Z"/></svg><small>版画示意封面 · 非运行截图</small>`;
    return frame;
  }
  const items=[
    ['elm','智能排课助手','实用工具','今天','上次完成了课表导入。下一步，找出同一位老师同时出现在两个班的情况。'],
    ['river','一场雨的声音','声音实验','昨天','把每小时降雨量写成一段十六小节的节奏。'],
    ['ink','文件归档器','自动化脚本','周四','按拍摄日期整理照片，先预览，再决定是否移动。'],
    ['kite','风筝与逆风','游戏','周二','找到让风筝升高的角度，在风向改变前收线。'],
    ['fold','纸桥承重实验','研究报告','上周','同一张纸，折成哪种形状能承受更多硬币？',bridgePrint],
    ['long','关于校园不同区域在午间与课后时段的声音分布及其对阅读环境影响的连续观察记录','研究报告','上月','记录方法、图表和仍然没有答案的问题。']
  ].map(([seed,name,kind,updated,summary,cover])=>({seed,name,kind,updated,summary,cover}));
  const tasks=['识别输入和输出','拆解排课规则','让 AI 听懂冲突'].map((name,i)=>({name,done:i<2}));
  PuiProjects.home($('space'),{current:items[0],recent:items.slice(0,4),selection:items[4],tasks,
    bridge:()=>show('learn','device'),browse:()=>show('projects','projects'),
    learn:t=>t.done?PuiProjects.detail({...t,kind:'已完成 · 示例记录',seed:t.name,summary:t===tasks[0]?'输入课表，输出冲突清单。':'同一位老师不能同时在两个班上课。'}):show('learn','task')});
  PuiProjects.index($('projects'),items);PuiControls.mount($('kit'));PuiPractice.task($('task'));PuiPractice.device($('device'));
  const {mark,logo}=PuiMarks;$('logo').innerHTML=logo(44);
  $('brand').innerHTML=`<h1>社团徽标与作品印谱</h1><p class="lede">微调候选 · 同一徽标按尺寸收起电路和折面。项目使用独立视觉种子，不代表身份。</p>
    <div class="pui-cluster pui-card">${[184,96,48,32,24,16].map(n=>`<figure>${logo(n)}<figcaption>${n}px</figcaption></figure>`).join('')}</div>
    <h2 class="pui-chapter">同一件作品，三种尺度</h2><div class="pui-grid">${items.map(x=>`<div class="pui-stack"><div class="pui-cluster">${[16,32,96].map(n=>mark(x.seed,n)).join('')}</div>${x.name}</div>`).join('')}</div>
    <h2 class="pui-chapter">小尺寸辨识 · 48 枚</h2><div class="pui-cluster">${Array.from({length:48},(_,i)=>mark('test'+i,32)).join('')}</div>`;
  $('atoms').innerHTML=`<h1>设计原子</h1><p>当前页面的计算值，随风格、明暗和密度即时变化。</p><div id="palette" class="pui-grid"></div>
    <div class="pui-split"><section class="pui-stack"><h2 class="pui-chapter">文字层级</h2><h3>纸桥承重实验</h3><p>同一张纸，可以托起多少枚硬币？</p><small>题注　/　实验记录 · 第三稿</small><code>INDEX 0123456789 → 03</code></section>
    <section class="pui-stack"><h2 class="pui-chapter">尺度与手感</h2><pre id="sizes"></pre><div class="pui-cluster"><button id="press" class="pui-btn pui-btn--primary">试按一下</button><button disabled class="pui-btn">不可用</button><output id="count">0 次</output></div></section></div>
    <h2 class="pui-chapter">接入示例</h2><pre>&lt;body data-pui="folio" data-style="album" data-tone="light"&gt;\n&lt;button class="pui-btn pui-btn--primary"&gt;继续&lt;/button&gt;\nPuiProjects.index(root, items)\nPuiPractice.task(root) // 本地示例，不提交成绩</pre>`;
  let count=0;$('press').onclick=()=>$('count').value=`${++count} 次`;
  const prefs=$('prefs'),dark=matchMedia('(prefers-color-scheme:dark)'),reduce=matchMedia('(prefers-reduced-motion:reduce)');
  function apply(){
    const d=document.body.dataset;
    for(const el of prefs.elements)if(el.name)d[el.name]=el.type==='checkbox'?el.checked:el.value;
    d.tone=d.theme==='auto'?(dark.matches?'dark':'light'):d.theme;
    $('motionInfo').textContent=reduce.matches?'系统减动优先，位移已关闭。':'入场压印仅在重新进入「我的空间」时播放一次。';
    const style=getComputedStyle(document.body), token=name=>style.getPropertyValue('--pui-'+name).trim();
    $('palette').innerHTML=['bg','card','ink','ink-2','accent','spot','ok','warn','danger'].map(n=>`<div class="pui-cluster"><svg width="40" height="40" aria-hidden="true"><rect width="40" height="40" rx="4" fill="var(--pui-${n})" stroke="var(--pui-line)"/></svg><code>${n}　${token(n)}</code></div>`).join('');
    $('sizes').textContent=['gap','gutter','r-sm','r-md','lift','t-fast','t'].map(n=>`${n.padEnd(10)}${token(n)}`).join('\n');
  }
  $('tune').onclick=()=>{const panel=$('settings');panel.hidden=!panel.hidden;$('tune').setAttribute('aria-expanded',String(!panel.hidden))};
  $('bare').onclick=()=>{for(const n of ['plain','noart','gray'])prefs.elements[n].checked=true;prefs.elements.marks.value='none';prefs.elements.motion.value='off';apply()};
  document.addEventListener('change',e=>{if(e.target.form===prefs)apply()});prefs.onreset=()=>queueMicrotask(apply);
  dark.onchange=reduce.onchange=apply;apply();show('space');
})();
