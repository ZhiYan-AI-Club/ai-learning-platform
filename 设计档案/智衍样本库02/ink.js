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
 ZY.player=()=>`<button class="sound" data-action="play" aria-pressed="false"><span>▶ 试听</span><svg aria-hidden="true" viewBox="0 0 288 32">${bars}</svg><output>0:12</output></button>`;
 ZY.stop=()=>{if(!current)return;const {source,el,timer}=current;current=null;clearInterval(timer);source.onended=null;source.stop();el.setAttribute('aria-pressed','false');el.firstElementChild.textContent='▶ 试听';el.lastElementChild.textContent='0:12'};
 ZY.play=el=>{
   if(current){ZY.stop();return}
   try{
     ctx??=new AudioContext();ctx.resume();const data=ctx.createBuffer(1,samples.length,rate);data.copyToChannel(samples,0);
     const source=ctx.createBufferSource();source.buffer=data;source.connect(ctx.destination);source.onended=ZY.stop;source.start();
     el.firstElementChild.textContent='■ 停止';el.setAttribute('aria-pressed','true');const start=ctx.currentTime;
     current={el,source,timer:setInterval(()=>{el.lastElementChild.textContent='0:'+String(Math.max(0,Math.ceil(duration-ctx.currentTime+start))).padStart(2,'0')},250)};
   }catch{el.textContent='当前浏览器无法试听'}
 };
})();
