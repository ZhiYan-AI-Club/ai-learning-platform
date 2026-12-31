const {esc,seal,button,heading,row,work,theme}=ZY;
const $=s=>document.querySelector(s),root=document.documentElement,main=$('main'),modal=$('dialog');
const pages={home:'我的空间',gallery:'作品展',projects:'项目',files:'文件',usage:'用量',library:'视觉库'};
const projects=[
 ['山谷听雨','声音实验','今天 16:20','valley','把一周的降雨记录变成声音。','用雨量控制沙锤的音量，用风速控制节拍。昨天试听时，发现小雨和大雨之间的切换太突然。','下一步，平滑两段雨声之间的过渡，再戴耳机试听。'],
 ['纸桥能承受多重？','研究报告','昨天 19:14','fold','同一张纸，折几次最结实？','把两本书隔开 20 厘米，架上一张纸，再把硬币逐枚放到桥面中央。平铺的纸很快就弯了，折成波浪形后，桥面能撑得更久。','下一轮固定纸张宽度，比较不同折距下的承重。'],
 ['走廊里的回声','声音实验','12 月 18 日','wave','从一次拍手里，找出走廊的长度。','把录音放大，找到拍手和第一次回声的两个峰值。声音往返走了一趟，计算距离时要除以二。','把操场的录音放在旁边，看看峰值有什么不同。'],
 ['智能排课助手','实用工具','12 月 17 日','','导入两张课表，标出冲突。','同一位老师不应该在同一节课出现在两个班。','检查跨年级的课程。'],
 ['社团活动照片批量重命名与重复文件整理脚本（保留原始拍摄日期）','自动化脚本','12 月 12 日','','按拍摄日期整理照片。','先生成文件清单，再预览新名字。','检查同名文件。'],
 ['迷宫寻路','游戏','12 月 09 日','','用键盘走出一座随机迷宫。','每一步都在地图上留下一条短线。','给手机增加方向键。']
].map(([title,kind,date,art,summary,text,next],id)=>({title,kind,date,art,summary,text,next,id,mark:id+1,action:'project:'+id}));
const files=[['雨量记录.csv','表格','8 KB','日期,雨量（毫米）\n12-14,2\n12-15,7\n12-16,0'],['试听笔记.md','文档','2 KB','小雨和大雨之间的切换太突然，试试把音量变化分成四步。'],['桥面实验记录.txt','文档','4 KB','材料：A4 纸、两本书、硬币。先固定桥墩间距。'],['走廊采样.wav','音频','12 MB','样板只展示文件信息，不包含原始录音。'],['课表检查.py','脚本','5 KB','示例片段：检查同一时段的教师安排。'],['照片整理说明.md','文档','3 KB','先预览重命名清单，再处理同名文件。']];
const tasks=['整理七天的雨量记录','为每段雨声选一个音色','比较两版雨声的过渡'];
const done=[true,true,false];
let route,filter='',sort='recent',grid=false,state='正常';
const bar=html=>`<div class="bar">${html}</div>`;
const link=(key,text)=>`<a href="#${key}">${text} →</a>`;
const jump=(key,text)=>`<a class="pui-btn pui-fx-lift pui-btn--primary" href="#${key}">${text}　→</a>`;
const rows=list=>list.map(row).join('');
const taskList=()=>heading('本周任务',`<small>${done.filter(Boolean).length} / 3</small>`)+`<progress aria-label="任务完成数" max="3" value="${done.filter(Boolean).length}"></progress>`+rows(tasks.map((title,i)=>({title,kind:done[i]?'✓ 已完成':'去练习 →',action:'task:'+i})));
let featured=0;
function home(){
 const p=projects[featured];
 const excerptPanel=`<section class="notes"><b>${featured===1?'实验记录':'处理规则'}</b><p>${p.text}</p><small>下一步　${p.next}</small></section>`;
 return `<div class="folio line"><b>我的空间</b><div class="bar"><small>上次编辑　${p.date}</small>${button('切换项目 ⇄','switch')}</div></div><article class="record"><div><span class="eyebrow">继续创作　 /　 ${p.kind}</span><h1 class="${featured?'long':''}">${featured===4?'社团照片整理':p.title}</h1><p>${p.summary}</p>${bar(jump('work/'+featured,'打开项目')+button('项目文件','files:'+featured))}</div>${featured?excerptPanel:ZY.player()}</article>
 <div class="desks"><section>${heading('最近项目',link('projects','全部项目'))}${rows(projects.slice(0,4))}</section><aside>${taskList()}</aside></div>
 <section class="column"><b>社团选刊</b><div id="selection">${excerpt()}</div>${button('换一件','cycle')}</section>`;
}
let pick=1;
function excerpt(){const p=projects[pick];return `<a href="#work/${pick}"><strong>${p.title}</strong><span>${p.summary}</span> ↗</a>`}
function gallery(){return `<h1>作品展</h1><div class="exhibit">${projects.filter(x=>x.art).map(work).join('')}</div><section class="block">${heading('工具、脚本与游戏')}${rows(projects.filter(x=>!x.art))}</section>`}
function detail(id){
 const p=projects[id];if(!p)return gallery();
 return `<article class="reading">${link('gallery','作品展')}<h1>${p.title}</h1><small>${p.kind}　·　${p.date}</small>${p.art?`<figure><img class="cover" alt="${p.title}示意封面" src="${p.art}.jpg"><figcaption>示意封面，非运行截图</figcaption></figure>`:''}<h2 class="block">${p.summary}</h2><p>${p.text}</p><h3>下次试试</h3><p>${p.next}</p><div class="line heading">${button('查看项目文件','files:'+id)}${link('work/'+((id+1)%projects.length),'下一件')}</div></article>`;
}
const fileMap=[[0,1],[2],[3],[4],[5],[]];
const fileRow=i=>({title:files[i][0],kind:files[i][1],date:files[i][2],action:'file:'+i});
function browser(){
 const isFile=route==='files';
 return `<h1>${isFile?'我的文件':'项目列表'}</h1><div class="tools bar"><input type="search" aria-label="搜索名称或类型" placeholder="搜索名称或类型" value="${esc(filter)}"><select id="sort" aria-label="排序"><option value="recent">最近修改</option><option value="name" ${sort==='name'?'selected':''}>按名称</option></select>${button(grid?'列表视图':'网格视图','grid')}</div><div id="results"></div>`;
}
function results(){
 const list=(route==='files'?files.map((_,i)=>fileRow(i)):projects.slice()).filter(x=>(x.title+x.kind).toLowerCase().includes(filter.trim().toLowerCase()));
 if(sort==='name')list.sort((a,b)=>a.title.localeCompare(b.title,'zh-CN'));
 $('#results').innerHTML=heading(`${list.length} 项`)+(!list.length?`<p>没有匹配的结果。</p>${button('清除搜索','reset')}`:grid?`<div class="shelf tools">${list.map(x=>x.art&&!root.classList.contains('noArt')?work(x):`<button class="pui-card is-click" data-action="${x.action}"><h3>${esc(x.title)}</h3><small>${x.kind}　${x.date}</small></button>`).join('')}</div>`:rows(list));
}
function usage(){
 const values=[4,12,7,0,16,6,9];
 return `<h1>我的用量</h1><div class="pair"><section>${heading('本周请求次数','<small>合计 54 次</small>')}<div class="chart">${values.map((v,i)=>`<div style="--value:${v*5}%"><small>${v}</small><time>周${'一二三四五六日'[i]}</time></div>`).join('')}</div></section><section>${heading('按用途')} ${rows(['学习助手','对话任务','项目创作'].map((title,i)=>({title,kind:[18,12,24][i]+' 次',action:'usage:'+i})))}</section></div>`;
}
const toggles={noArt:'隐藏封面',noSeal:'隐藏印记',still:'关闭动效'};
const states=['正常','加载','空白','出错'];
function specimen(){return bar(states.map(x=>`<button class="pui-btn" aria-pressed="${state===x}" data-action="state:${x}">${x}</button>`).join(''))+({正常:row(projects[4]),加载:'<p role="status">正在读取项目…</p>',空白:'<p>还没有项目。</p>'+link('gallery','看看社团作品'),出错:'<p>暂时无法读取项目。</p>'+button('重试','state:正常')})[state]}
function library(){
 const colors=['bg','bg-raised','ink','ink-3','accent','spot','line','binding','foil','insert'];
 return `<h1>视觉库</h1><p>切换顶部风格与明暗，在任意页面检查效果。下列开关对整个样板生效。</p>${bar(Object.entries(toggles).map(([k,v])=>`<label><input type="checkbox" data-flag="${k}" ${root.classList.contains(k)?'checked':''}> ${v}</label>`).join(''))}
 <section class="block">${heading('声部 · 版心与侧栏')}<p>侧栏定位，横线划分章节。首页不使用封面，声音时间轴仅用于有音频的项目。</p><div class="swatches tools">${colors.map(k=>`<div><span class="chip" style="--swatch:var(--pui-${k})"></span><code>--pui-${k}</code><br><small>${getComputedStyle(root).getPropertyValue('--pui-'+k)}</small></div>`).join('')}</div></section>
 <div class="pair"><section>${heading('排版与操作')}<h3 class="tools">山谷听雨</h3><p>标题负责分组，正文负责阅读。时间和文件大小靠右对齐。</p>${bar(button('打开项目','project:0',true)+button('查看文件','files')+'<button class="pui-btn" disabled>已保存</button>')}<pre>${esc(button('打开项目','project:0',true))}</pre></section>
 <section>${heading('项目行与状态')}<div id="spec" class="tools">${specimen()}</div><pre>ZY.row({ title: '山谷听雨', kind: '声音实验',\n  mark: 1, date: '今天', action: 'project:0' })</pre></section></div>
 <section class="block">${heading('版式样本')}<div class="tools bar">${Object.entries(pages).slice(0,-1).map(([k,n])=>link(k,n)).join('')}${link('work/1','详情')}</div><p>画册用标题、题注和留白串起阅读顺序；实验室用对齐、分区和更紧凑的行距帮助检索。同一条项目数据只维护一次。</p></section>`;
}
function render(){
 ZY.stop();
 const [key,id]=location.hash.slice(1).split('/');route=Object.hasOwn(pages,key)||key==='work'?key:'home';
 if(modal.open)modal.close();
 $('nav').innerHTML=Object.entries(pages).map(([k,n])=>`<a href="#${k}" ${k===(route==='work'?'gallery':route)?'aria-current="page"':''}>${n}</a>`).join('');
 document.title='智衍 · '+(pages[route]||'作品详情');
 const view={home,gallery,projects:browser,files:browser,usage,library,work:detail}[route];
 root.dataset.page=route;
 main.innerHTML=`<div class="pui-fx-in sheet">${view(Number(id||0))}</div>`;
 if(route==='work'&&Number(id)===0)$('.reading h1').insertAdjacentHTML('afterend',ZY.player());
 if($('#results'))results();
}
function popup(title,html){$('dialog section').innerHTML=`<h2 id="subject">${esc(title)}</h2>${html}`;if(!modal.open)modal.showModal()}
document.addEventListener('click',e=>{
 const target=e.target.closest('[data-action]');if(!target)return;
 const [act,arg]=target.dataset.action.split(':'),i=Number(arg||0);
 switch(act){
 case 'switch':featured=featured===0?1:featured===1?4:0;render();$('[data-action=switch]').focus({preventScroll:true});break;
 case 'cycle':pick=pick===1?2:1;$('#selection').innerHTML=excerpt();break;
 case 'play':ZY.play(target);break;
 case 'cue':ZY.cue(target);break;
 case 'project':location.hash='work/'+i;break;
 case 'files':popup(projects[i].title,`<p>项目文件</p>${rows(fileMap[i].map(fileRow))||'<p>暂无文件</p>'}${link('files','所有文件')}`);break;
 case 'file':popup(files[i][0],`<p>${files[i][1]}　${files[i][2]}</p><pre>${esc(files[i][3])}</pre>`);break;
 case 'task':popup(tasks[i],`<p>${['将日期和雨量整理成两列。','小雨用沙锤，大雨用鼓点。','先听突变版，再听渐变版，记录差异。'][i]}</p><small>仅演示任务状态，不提交成绩。</small><p>${button(done[i]?'重新练习':'模拟完成','done:'+i,true)}</p>`);break;
 case 'done':done[i]=!done[i];modal.close();$('aside').innerHTML=taskList();$('aside').querySelectorAll('button')[i].focus();break;
 case 'usage':popup('请求记录',`<p>本周${['学习助手 18','对话任务 12','项目创作 24'][i]} 次，占全部请求的 ${Math.round([18,12,24][i]/54*100)}%。</p><small>示例统计，不涉及实际计费。</small>`);break;
 case 'grid':grid=!grid;target.textContent=grid?'列表视图':'网格视图';results();break;
 case 'reset':filter='';$('input[type=search]').value='';results();$('input[type=search]').focus();break;
 case 'state':state=arg;$('#spec').innerHTML=specimen();$('#spec [aria-pressed=true]').focus();break;
 }
});
document.addEventListener('input',e=>{if(e.target.type==='search'){filter=e.target.value;results()}});
document.addEventListener('change',e=>{const el=e.target;if(el.id==='sort'){sort=el.value;results()}if(el.dataset.flag)root.classList.toggle(el.dataset.flag,el.checked)});
function appearance(dark){
 theme($('#style').value,dark);$('#night').textContent=dark?'浅色':'深色';
 if(route==='library')render();
 try{localStorage.setItem('zy.spec.3',JSON.stringify([root.dataset.style,dark]))}catch{}
}
$('#style').onchange=()=>appearance(root.classList.contains('dark'));
$('#night').onclick=()=>appearance(!root.classList.contains('dark'));
window.onhashchange=()=>{filter='';render();main.focus({preventScroll:true});scrollTo(0,0)};
$('.brand').insertAdjacentHTML('afterbegin',seal(1));
let saved;try{saved=JSON.parse(localStorage.getItem('zy.spec.3'))}catch{}
$('#style').value=saved?.[0]==='lab'?'lab':'book';appearance(!!saved?.[1]);render();
