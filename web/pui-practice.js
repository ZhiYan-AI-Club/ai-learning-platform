// 实验场的本地适配器：不访问账号、设备、评分或 AI 服务；移除节点即丢弃草稿。
(() => {
  'use strict';

  function task(root) {
    root.innerHTML = `<section class="pui-split" aria-label="排课练习示例">
      <div class="pui-stack">
        <div class="pui-kicker">学习助手 · 情境提示</div>
        <h3>一位老师，两间教室</h3>
        <p>周三第二节，两份课表里都有同一位老师。怎样让排课助手发现问题？</p>
        <div class="pui-row">七年级一班　数学 · 教师 A</div>
        <div class="pui-row">七年级二班　数学 · 教师 A</div>
        <details class="pui-note"><summary>给我一点提示</summary>
          <p>试着圈出两条记录中相同的字段。只比较班级名称，能找到冲突吗？</p>
        </details>
      </div>
      <div class="pui-stack">
        <div class="pui-kicker">对话任务 · 本地模拟，不评分</div>
        <div class="pui-stack" data-history></div>
        <form class="pui-stack">
          <label class="pui-stack"><strong></strong>
            <textarea rows="3" required maxlength="500" placeholder="写下你的判断…"></textarea>
          </label>
          <label><input type="checkbox"> 模拟下次提交失败</label>
          <div class="pui-cluster">
            <button class="pui-btn pui-btn--primary" type="submit">提交回答</button>
            <button class="pui-btn" type="button">暂停练习</button>
          </div>
        </form>
        <div role="status"></div>
        <div><button class="pui-btn" type="button" hidden></button></div>
      </div>
    </section>`;
    const form = root.querySelector('form');
    const input = form.querySelector('textarea');
    const fail = form.querySelector('input');
    const submit = form.querySelector('[type=submit]');
    const resume = root.querySelector('div > button[hidden]');
    const status = root.querySelector('[role=status]');
    const history = root.querySelector('[data-history]');
    const questions = ['怎样描述这条冲突规则？', '举一个看似相似、实际不冲突的例子。'];
    const notes = ['对照：同一时段，同一位老师不能同时上两堂课。', '对照：如果改为不同节次，就可以由同一位老师授课。'];
    let round = 0;
    function prompt() {
      form.querySelector('strong').textContent = `${round + 1} / ${questions.length}　${questions[round]}`;
    }
    function suspend(done) {
      form.hidden = true;
      resume.hidden = false;
      resume.textContent = done ? '重新练习' : '继续练习';
      status.textContent = done ? '已记录两轮示例回答，仅在当前页面有效。' : '练习已暂停，草稿暂存于当前页面。';
      resume.focus();
    }
    form.querySelector('[type=button]').onclick = () => suspend(false);
    resume.onclick = () => {
      if (round === questions.length) {
        history.replaceChildren();
        round = 0;
        prompt();
      }
      resume.hidden = true;
      form.hidden = false;
      status.textContent = '';
      input.focus();
    };
    form.onsubmit = event => {
      event.preventDefault();
      if (form.hidden) return;
      const answer = input.value.trim();
      if (!answer) {
        status.textContent = '请写下你的判断，不能只输入空格。';
        input.focus();
        return;
      }
      if (fail.checked) {
        fail.checked = false;
        submit.textContent = '重试提交';
        status.textContent = '模拟提交失败，回答已保留。请重试。';
        return;
      }
      const row = document.createElement('div');
      row.className = 'pui-note';
      const text = document.createElement('p');
      text.dir = 'auto';
      text.textContent = `${round + 1} / ${questions.length}　${answer}`;
      row.append(text, notes[round]);
      history.append(row);
      submit.textContent = '提交回答';
      input.value = '';
      if (++round === questions.length) return suspend(true);
      prompt();
      status.textContent = '已保存第一轮示例回答，请继续。';
      input.focus();
    };
    prompt();
  }

  function device(root) {
    root.innerHTML = `<section class="pui-split" aria-label="桌面交接示例">
      <div class="pui-stack">
        <div class="pui-kicker">电脑上的 DSH · 本地模拟</div>
        <h3>社团电脑 03</h3>
        <p>仅交接「智能排课助手」的项目名称与需求摘要，不含练习对话和文件。此处不会实际发送数据。</p>
        <div class="pui-cluster">
          <label><input type="checkbox" data-auth> 已授权</label>
          <label><input type="checkbox" data-online> 插件在线</label>
        </div>
      </div>
      <div class="pui-stack">
        <div class="pui-kicker">交接回执</div>
        <div class="pui-note" role="status" aria-atomic="true"></div>
        <div class="pui-cluster" data-actions></div>
      </div>
    </section>`;
    const auth = root.querySelector('[data-auth]');
    const online = root.querySelector('[data-online]');
    const status = root.querySelector('[role=status]');
    const actions = root.querySelector('[data-actions]');
    let state = 'idle';
    const messages = {
      idle: '尚未发送。', pending: '已发送，等待插件回执。请选择模拟结果。',
      received: '插件已接收。请到桌面继续，接收不代表任务完成。',
      rejected: '设备已拒绝本次交接。', cancelled: '本次交接已撤销。',
      unknown: '回执超时，接收结果未知。请先到桌面核对，避免重复发送。'
    };
    function update(moveFocus = false) {
      const ready = auth.checked && online.checked;
      if (!ready && state === 'pending') state = 'unknown';
      status.textContent = `${auth.checked ? '已授权' : '未授权'} · ${online.checked ? '在线' : '离线'}　${messages[state]}`;
      actions.replaceChildren();
      function action(label, next, disabled = false) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = actions.childElementCount ? 'pui-btn' : 'pui-btn pui-btn--primary';
        button.textContent = label;
        button.disabled = disabled;
        button.onclick = () => { state = next; update(true); };
        actions.append(button);
      }
      if (state === 'pending') {
        action('模拟接收', 'received');
        action('模拟拒绝', 'rejected');
        action('模拟超时', 'unknown');
        action('撤销交接', 'cancelled');
      } else if (state === 'unknown') {
        action('核对：已接收', 'received');
        action('核对：未接收', 'idle');
      } else if (state === 'received') {
        action('重置示例', 'idle');
      } else {
        action('确认模拟发送', 'pending', !ready);
      }
      if (moveFocus) (actions.querySelector('button:enabled') || (!auth.checked ? auth : online)).focus();
    }
    auth.onchange = online.onchange = () => update();
    update();
  }

  window.PuiPractice = { task, device };
})();
