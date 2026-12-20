import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
const browser=await chromium.launch({channel:'chrome',args:['--disable-gpu']});
try {
  const p=await browser.newPage();p.setDefaultTimeout(6000);
  const errors=[];p.on('pageerror',e=>errors.push(e.message));p.on('request',r=>{if(!r.url().startsWith('file:'))errors.push(r.url())});
  await p.goto(new URL('../web/pui-lab.html',import.meta.url).href);
  await p.keyboard.press('Tab');assert(await p.locator(':focus-visible').count());
  await p.click('#tune');await p.click('#bare');assert.equal(await p.locator('.pui-mark:visible,.pui-art:visible').count(),0);
  await p.click('#prefs [type=reset]');await p.click('#tune');
  const tab=id=>p.click(`[data-panel=${id}]`);
  await tab('learn');await p.fill('#task textarea','未提交草稿');
  await p.selectOption('[name=theme]','dark');await p.selectOption('[name=style]','lab');
  assert.equal(await p.inputValue('#task textarea'),'未提交草稿');
  await tab('controls');await p.click('[data-reset]');await p.keyboard.press('Escape');assert.equal(await p.locator('dialog[open]').count(),0);
  await p.selectOption('[data-state]','error');await p.click('[data-recover]');
  await tab('projects');await p.click('#projects .pui-card');await p.keyboard.press('Escape');
  await tab('atoms');await p.hover('#press');
  await p.waitForFunction(()=>getComputedStyle(document.querySelector('#press')).transform.endsWith(', -1)'));
  await p.mouse.down();await p.waitForFunction(()=>getComputedStyle(document.querySelector('#press')).transform.includes('0.975'));await p.mouse.up();
  await p.emulateMedia({reducedMotion:'reduce'});assert.equal(await p.locator('#press').evaluate(e=>getComputedStyle(e).transform),'none');
  await p.evaluate(()=>{for(let i=0;i<30;i++)document.querySelectorAll('#tabs button')[i%6].click()});
  assert(await p.isVisible('#brand'));assert.equal(await p.locator('main>section:visible').count(),1);
  assert.notEqual(await p.locator('#brand svg g[transform]').first().evaluate(e=>getComputedStyle(e).transform),'none');
  const issues=[];
  for(const width of [320,390,640,1024,1440]){
    await p.setViewportSize({width,height:820});
    issues.push(...await p.evaluate(()=>{
      const fails=[];
      for(const style of ['album','lab'])for(const theme of ['light','dark'])for(const density of ['normal','airy','compact']){
        for(const [name,value] of Object.entries({style,theme,density})){const e=document.querySelector(`[name=${name}]`);e.value=value;e.dispatchEvent(new Event('change',{bubbles:true}))}
        for(const button of document.querySelectorAll('#tabs button')){
          button.click();if(document.documentElement.scrollWidth>innerWidth+1)fails.push([innerWidth,style,theme,density,button.textContent,document.documentElement.scrollWidth]);
        }
      }return fails;
    }));
  }
  assert.deepEqual(issues.slice(0,5),[]);assert.deepEqual(errors,[]);console.log('360 组布局、键盘与指针、快速切换、草稿、减动、离线请求通过');
} finally {await browser.close()}
