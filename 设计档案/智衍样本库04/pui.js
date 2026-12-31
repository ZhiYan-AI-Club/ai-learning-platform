(() => {
  const root = document.documentElement;
  const query = new URLSearchParams(location.search);
  const groups = document.querySelectorAll('.proof-controls .zy-seg');
  const stages = document.querySelectorAll('.proof-stage');
  const feedback = document.querySelector('#feedback');
  const completed = new Set([0]);
  let selected = 1;

  function choose(group, value) {
    const options = [...group.querySelectorAll('button')];
    const current = options.find(option => option.dataset.value === value) || options[0];
    for (const option of options) option.setAttribute('aria-pressed', String(option === current));
    root.dataset[group.id] = current.dataset.value;
  }
  function render() {
    const state = root.dataset.state;
    for (const stage of stages) {
      const rows = stage.querySelectorAll('.pui-row');
      stage.querySelector('.pui-badge').textContent = state === 'ready'
        ? `已完成 ${completed.size} / ${rows.length}` : document.querySelector('#state [aria-pressed=true]').textContent;
      for (const panel of stage.querySelectorAll('[data-panel]')) panel.hidden = panel.dataset.panel !== state;
      rows.forEach((row, i) => {
        row.setAttribute('aria-current', String(i === selected));
        row.querySelector('.pui-row-num').textContent = completed.has(i) ? '已完成' : '待学习';
      });
      stage.querySelector('[data-action=done]').textContent = completed.has(selected) ? '撤销完成' : '标记完成';
    }
  }
  for (const group of groups) {
    let value = query.get(group.id);
    if (!value && group.id !== 'state') {
      try { value = localStorage.getItem(`zy04.${group.id}`); } catch { /* 离线文件可禁用存储 */ }
    }
    choose(group, value);
    group.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      choose(group, button.dataset.value);
      render();
      feedback.textContent = `${group.getAttribute('aria-label')}：${button.textContent}。仅影响当前预览。`;
    });
  }
  for (const stage of stages) {
    stage.append(document.querySelector('#course').content.cloneNode(true));
    stage.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      const rows = [...stage.querySelectorAll('.pui-row')];
      const action = button.dataset.action;
      if (action === 'ready') choose(document.querySelector('#state'), 'ready');
      else if (action === 'reset') {
        completed.clear();
        selected = 0;
      } else if (action === 'done') {
        if (completed.has(selected)) completed.delete(selected);
        else completed.add(selected);
      } else selected = rows.indexOf(button);
      render();
      if (action === 'ready') rows[selected].focus();
      feedback.textContent = `当前：${rows[selected].innerText.replace(/\s+/g, ' ')}。两栏已同步。`;
    });
  }
  render();
})();
