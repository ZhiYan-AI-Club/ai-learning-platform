import {chromium} from 'playwright-core';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
const b=await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'});
try{
const p=await b.newPage({viewport:{width:1366,height:880},reducedMotion:'reduce'}), errors=[];
p.setDefaultTimeout(4000);p.on('pageerror',e=>{console.log(e);errors.push(e.message)});p.on('requestfailed',r=>errors.push(r.url().slice(0,80)));
const shot=name=>p.screenshot({path:'visual-qa/book05/'+name+'.png'}),click=a=>p.click(`[data-act="${a}"]`);
await p.goto(pathToFileURL('智衍·墨与纸05·画册.html').href);await p.evaluate(()=>document.fonts.ready);await shot('ink');await click('listen');await p.waitForSelector('#listen.playing');await click('listen');await click('theme');await shot('paper');await click('switch');await shot('fold');await click('prev');await click('tone');await click('palette:2');await click('tone');await click('palette:auto');await click('theme');
let count=0;
async function check(n){count++;if(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth))errors.push(n)}
for(const width of [320,390,768,1024,1366]){
 await p.setViewportSize({width,height:860});await p.evaluate(()=>location.hash='home');await p.waitForSelector('.hero');if(width===390)await shot('phone');
 for(let i=0;i<8;i++){await check(width+' hero '+i);await click('switch')}
 for(const route of ['gallery','work/0','projects','files','practice','usage','library']){await p.evaluate(r=>location.hash=r,route);await p.waitForSelector(`html[data-page="${route.split('/')[0]}"]`);await check(width+' '+route);if(width===1366&&route==='gallery')await shot('gallery')}
}
console.log(count,errors);assert.deepEqual(errors,[]);
}finally{await b.close()}
