const palettes=[
  [['松烟墨','#0c151b','#225254','#242536','#9adacc'],['夜青','#0c1422','#244668','#25243c','#b0ccf4'],['暮山','#131521','#49384e','#153c45','#e5bad2'],['乌金','#151616','#554130','#202c30','#f4cc97']],
  [['青瓷','#f6f3e9','#afd6ce','#f4dec3','#176259'],['月白','#f4f5f1','#c3d7ea','#e4e0ef','#335c84'],['晨光','#faf4e9','#f2cdb6','#cbdde5','#8e4936'],['宣纸','#f7f2e6','#e6d1aa','#e7e3d5','#795225']]
];
const moods=[0,3,1,2,0,1,2,3];
let tone='auto';try{tone=localStorage.getItem('book05.tone')||tone}catch{}
if(qs.has('tone'))tone=qs.get('tone');
if(!['auto','flat','0','1','2','3'].includes(tone))tone='auto';
const pair=()=>palettes[+(root.dataset.theme==='paper')];
function light(){
  const index=route==='work'?+location.hash.split('/')[1]:route==='home'?S.featured:0;
  const c=pair()[tone==='auto'?moods[index]||0:+tone||0];
  root.dataset.tone=tone;
  ['base','bloom','shade','accent'].forEach((key,i)=>root.style.setProperty('--album-'+key,c[i+1]));
  $('.tone span').textContent=tone==='flat'?'素面':c[0];
  $('.tone').title='画册配色 · '+(tone==='auto'?'随作品变化':'固定');
  const a=$('.zy-nav [aria-current]'); if(a)a.parentElement.scrollLeft=a.offsetLeft-a.parentElement.offsetLeft-12;
  if(sound&&!$('#listen.playing'))stopSound();
}
function picker(){
  const options=[['auto','随作品'],...pair().map(([name],i)=>[String(i),name]),['flat','素面']];
  modal('画册配色',`<p class="zy-sm">随作品换光，或固定一种底色。右上角日月可切换墨与纸。</p><div class="samples">${options.map(([v,name])=>{const c=pair()[+v||0];return `<button data-act="palette:${v}" aria-pressed="${tone===v}"><i style="background:${v==='flat'?'var(--zy-bg)':v==='auto'?'linear-gradient(120deg,'+pair().map(p=>p[2]).join(',')+')':`linear-gradient(135deg,${c[3]},${c[1]},${c[2]})`}"></i>${name}${tone===v?icon('check'):''}</button>`}).join('')}</div>`);
}
const pad=n=>String(n).padStart(2,'0');
function folio(p){return `<div class="folio"><span class="zy-label"><b>我的空间</b>　 /　十二月 · 第三周</span><div class="flip"><button data-act="prev" aria-label="上一件项目">${icon('back')}</button><span>${pad(p.id+1)} <em>/</em> ${pad(W.length)}</span><button data-act="switch" aria-label="下一件项目">${icon('arrow')}</button></div></div><hr class="zy-rule zy-rule--heavy">`}
function cover(p){return `<figure><a class="spread" href="#work/${p.id}" aria-label="查看${esc(p.t)}">${plate(p)}</a><figcaption>${!p.id?`<button id="listen" data-act="listen" aria-pressed="false">${icon('play')}试听雨声 <small>00:12</small></button>`:`<span>${p.k}　 /　${p.art?'示意封面':'印记封面'}</span>`}<span>${!p.id?'合成示意　·　':''}No. ${String(p.s).padStart(3,'0')}</span></figcaption></figure>`}
let sound;
function stopSound(){
  if(sound){sound.close().catch(()=>{});sound=null}
  const b=$('#listen');if(b){b.classList.remove('playing');b.setAttribute('aria-pressed','false');b.innerHTML=icon('play')+'试听雨声 <small>00:12</small>'}
}
async function listen(){
  if(sound)return stopSound();
  const b=$('#listen');
  try{
    const c=sound=new AudioContext();await c.resume();if(c!==sound)return;
    const start=c.currentTime,rate=c.sampleRate,buf=c.createBuffer(2,rate*12,rate);
    for(let ch=0;ch<2;ch++){
      const data=buf.getChannelData(ch);let low=0;
      for(let i=0;i<data.length;i++){
        const t=i/rate;low=low*.93+.07*(Math.random()*2-1);
        data[i]=(low+.024*(Math.random()-.5))*(.21+.48*Math.exp(-(((t-6)/2)**2))+.05*Math.sin(t*4));
      }
    }
    const master=c.createGain();master.connect(c.destination);master.gain.setValueAtTime(0,start);master.gain.linearRampToValueAtTime(.7,start+.5);master.gain.setValueAtTime(.7,start+10);master.gain.linearRampToValueAtTime(0,start+12);
    const rain=c.createBufferSource();rain.buffer=buf;rain.connect(master);rain.onended=()=>{if(sound===c)stopSound()};rain.start();
    [293.66,440,392,659.25,587.33,440,293.66].forEach((hz,i)=>{
      const o=c.createOscillator(),g=c.createGain(),t=start+.18+i*1.56;o.frequency.value=hz;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.049,t+.022);g.gain.exponentialRampToValueAtTime(.0001,t+2.35);o.connect(g).connect(master);o.start(t);o.stop(t+2.4)
    });
    b.classList.add('playing');b.setAttribute('aria-pressed','true');b.innerHTML='Ⅱ　停止试听 <small>00:12</small>';
  }catch{stopSound();toast('当前浏览器无法播放声音')}
}
window.addEventListener('pagehide',stopSound);
