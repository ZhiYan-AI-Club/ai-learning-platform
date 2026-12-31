// 一段离线合成的雨声。波形与播放取自同一缓冲，不依赖音频服务。
(()=>{
 const rate=22050,duration=12,samples=new Float32Array(rate*duration);
 let seed=91,low=0,high=0,ctx,current;
 const random=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
 for(let n=0;n<samples.length;n++){
   const t=n/rate,white=random()-.5;
   low+=.055*(white-low);high+=.64*(white-high);
   samples[n]=(low+.23*high)*(.38+.21*Math.sin(2*t)+.14*Math.cos(3*t));
 }
 for(let k=0;k<480;k++){
   const start=Math.floor(random()*samples.length),f=440+random()*1700,amp=.012+random()**5*.11;
   for(let j=0;j<1800&&start+j<samples.length;j++)samples[start+j]+=amp*Math.exp(-j/260)*Math.sin(6.283*f*j/rate);
 }
 samples.forEach((v,n)=>samples[n]=v*Math.min(1,n/5500,(samples.length-n)/11025));
 const bars=Array.from({length:72},(_,i)=>{
   const a=samples.subarray(i*3675,(i+1)*3675),h=Math.min(29,3+Math.sqrt(a.reduce((x,y)=>x+y*y,0)/a.length)*340);
   return `<path stroke="currentColor" stroke-width="2" d="M${i*4+1} ${16-h/2}v${h}"/>`;
 }).join('');
 ZY.player=()=>`<section class="deck"><div class="listen"><button aria-label="播放" data-action="play">▶</button><span>试听草稿</span><output>0:00 / 0:12</output></div><div class="tape"><svg aria-hidden="true" viewBox="0 0 288 32" preserveAspectRatio="none">${bars}</svg><i class="needle"></i><input type="range" aria-label="试听进度（秒）" min="0" max="12" step="0.1" value="0"></div><div class="ticks"><span>00</span><span>03</span><span>06</span><span>09</span><span>12 秒</span></div><button class="cue" data-action="cue">↳　0:06　从这里听两段雨声的衔接</button></section>`;
 function position(deck,t){deck.querySelector('input').value=t;deck.style.setProperty('--pos',t/12*100+'%');deck.querySelector('output').textContent='0:'+String(Math.floor(t)).padStart(2,'0')+' / 0:12'}
 ZY.stop=()=>{if(!current)return;const {source,el,timer}=current;current=null;clearInterval(timer);source.onended=null;source.stop();el.setAttribute('aria-label','播放');el.textContent='▶'};
 document.addEventListener('input',e=>{if(e.target.type!=='range')return;const deck=e.target.closest('.deck');if(!deck)return;const playing=!!current;ZY.stop();position(deck,+e.target.value);if(playing)ZY.play(deck.querySelector('[data-action=play]'))});
 ZY.cue=el=>{const deck=el.closest('.deck');ZY.stop();position(deck,6);ZY.play(deck.querySelector('[data-action=play]'))};
 ZY.play=el=>{
   if(current){ZY.stop();return}
   try{
     ctx??=new AudioContext();ctx.resume();const data=ctx.createBuffer(1,samples.length,rate);data.copyToChannel(samples,0);
     const deck=el.closest('.deck'),offset=+deck.querySelector('input').value%12;
     const source=ctx.createBufferSource();source.buffer=data;source.connect(ctx.destination);source.onended=()=>{if(current?.source===source){ZY.stop();position(deck,0)}};source.start(0,offset);
     el.textContent='Ⅱ';el.setAttribute('aria-label','暂停');const start=ctx.currentTime-offset;
     current={el,source,timer:setInterval(()=>position(deck,Math.min(12,ctx.currentTime-start)),50)};
   }catch{el.textContent='当前浏览器无法试听'}
 };
})();
