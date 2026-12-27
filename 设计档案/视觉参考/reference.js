const data={
 td:['腾讯 TDesign','https://tdesign.tencent.com/','44% 29%','蓝色环带是视觉中心。周围台阶、透明管道和细孔很密，亮度却接近，细节没有抢走第一眼。','试一试：缩小后能否先看见一个重点，而非十处高光？'],
 ima:['腾讯 ima','https://ima.qq.com/download','51% 30%','看右侧浅绿如何过渡到近白色。说明文字退后，深色按钮只占一小块，仍然很容易找到。','反例：给每个控件都铺渐变，主次反而消失。'],
 mac:['Apple Mac','https://www.apple.com.cn/mac/','22% 85%','白色产品区与浅灰选择区只靠底色分开。标题、产品行和分类栏从同一条左边界开始。','试一试：去掉边框以后，间距和底色能否独立完成分组？'],
 os:['Apple OS','https://www.apple.com.cn/os/','50% 17%','在深色首屏，两个相邻的入口，一个实心，一个只保留细亮边。下方设备屏幕才是颜色最丰富的地方。','反例：让所有表面发亮、透色，正文也跟着背景漂移。']
};
const $=s=>document.querySelector(s),views=$('#views');
for(const [name,keys] of [['科技与秩序',['td','mac']],['清透与明暗',['ima','os']],['腾讯两种密度',['td','ima']],['Apple 两种层级',['mac','os']]]){
 const b=document.createElement('button');b.className='pui-btn';b.textContent=name;$('#pair').append(b);
 b.onclick=()=>{for(const el of $('#pair').children)el.setAttribute('aria-pressed',el===b);
 views.innerHTML=keys.map(k=>{const [title,url,origin,note,test]=data[k];return `<article><a class="frame" style="--origin:${origin}" href="assets/${k}.jpg" target="_blank"><img alt="${title} 官网首屏" src="assets/${k}.jpg"></a><h3>${title}<a href="${url}" target="_blank" rel="noopener">官网 ↗</a></h3><p>${note}</p><small>${test}</small></article>`}).join('')};
}
$('#pair button').click();$('#zoom').onclick=e=>{const on=views.classList.toggle('zoom');e.currentTarget.setAttribute('aria-pressed',on);e.currentTarget.textContent=on?'恢复全景':'局部放大'};
const tray=$('#switch'),marker=tray.querySelector('i'),reduce=matchMedia('(prefers-reduced-motion:reduce)');
function move(target,animate){
 const active=animate&&!reduce.matches&&!$('#still').checked;
 const start=getComputedStyle(marker).transform;marker.getAnimations().forEach(a=>a.cancel());
 const end=`translateX(${target.offsetLeft}px) scaleX(${target.offsetWidth/100})`;marker.style.transform=end;
 if(active)marker.animate([{transform:start},{transform:end}],{duration:320,easing:'ease-out'});
 for(const btn of tray.querySelectorAll('button')){btn.setAttribute('aria-pressed',btn===target);btn.getAnimations().forEach(a=>a.cancel());if(active&&btn===target)btn.animate([{opacity:.65},{opacity:1}],{duration:160,easing:'ease-out'})}
}
for(const btn of tray.querySelectorAll('button'))btn.onclick=()=>move(btn,true);
const reset=()=>move(tray.querySelector('[aria-pressed=true]'),false);
new ResizeObserver(reset).observe(tray);reduce.onchange=reset;$('#still').onchange=reset;reset();
