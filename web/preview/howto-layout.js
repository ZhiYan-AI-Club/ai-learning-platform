(() => {
  const $=id=>document.getElementById(id);
  const examples={
    game:['一个手机上玩的贪吃蛇小游戏','给我和同学课间玩，手指滑动就能控制，节奏轻松一点','先能开始游戏、记录分数、结束后重新来一局。'],
    tool:['一个错题记录小工具','给我自己复习用，按科目整理，手机上也能看清','先能新增错题、填写自己的思路、按科目查看。'],
    page:['一个展示自己作品的个人主页','给想了解我的人看，简洁一点，作品放在最显眼的地方','先有自我介绍、作品列表和一个可以打开的作品链接。']
  };
  const fields=['idea','audience','firstVersion'];
  function update(){
    const [idea,audience,version]=fields.map(id=>$(id).value.trim());
    const sentence=text=>/[。！？.!?]$/.test(text)?text:text+'。';
    const goal=idea||'【想做的东西】';
    $('draft').textContent=sentence(/^我想/.test(goal)?goal:'我想做'+goal)+'\n\n'+sentence(audience||'【给谁用，希望是什么感觉】')+'\n\n第一版：'+sentence(version||'【先做到什么，就可以试一试】')+'\n\n请先做一个能试用的版本，完成后告诉我怎么打开和检查。';
    $('copyStatus').textContent='';
  }
  document.querySelectorAll('[data-example]').forEach(button=>button.onclick=()=>{
    fields.forEach((id,index)=>$(id).value=examples[button.dataset.example][index]);
    document.querySelectorAll('[data-example]').forEach(b=>b.setAttribute('aria-pressed',String(b===button)));update();
  });
  fields.forEach(id=>$(id).oninput=()=>{document.querySelectorAll('[data-example]').forEach(b=>b.setAttribute('aria-pressed','false'));update();});
  $('ideaForm').onsubmit=event=>event.preventDefault();
  $('copyIdea').onclick=async()=>{
    const text=$('draft').textContent;
    try{
      if(navigator.clipboard&&window.isSecureContext)await navigator.clipboard.writeText(text);
      else{
        const input=document.createElement('textarea');input.value=text;input.setAttribute('aria-hidden','true');input.style.position='fixed';input.style.opacity='0';document.body.append(input);input.select();
        const copied=document.execCommand('copy');input.remove();if(!copied)throw new Error('copy');
      }
      $('copyStatus').textContent='已复制，去工作台粘贴就能开始。';
    }catch{
      const range=document.createRange();range.selectNodeContents($('draft'));const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);$('copyStatus').textContent='请长按或使用复制快捷键，复制已选中的文字。';
    }
  };
  update();
})();
