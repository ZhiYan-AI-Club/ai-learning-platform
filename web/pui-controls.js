/* PUI · 基础交互。mount 仅装配本地样例；其余方法可单独调用。 */
(() => {
  'use strict';
  let serial = 0;

  function notify(region, message) {
    region.replaceChildren(document.createTextNode(message));
  }

  function validate(field, hint, message = '') {
    field.setCustomValidity(message);
    const ok = field.validity.valid;
    field.setAttribute('aria-invalid', String(!ok));
    hint.textContent = ok ? '' : (message || field.validationMessage);
    if (!ok) field.focus();
    return ok;
  }

  function confirmDialog(dialog, onConfirm) {
    if (dialog.open) return;
    // Esc 不会重置上一次的 returnValue。
    dialog.returnValue = '';
    dialog.showModal();
    dialog.addEventListener('close', () => {
      if (dialog.returnValue === 'confirm') onConfirm();
    }, {once: true});
  }

  function pageOf(items, {filter, compare, page = 1, size = 3} = {}) {
    const matches = filter ? items.filter(filter) : items.slice();
    if (compare) matches.sort(compare);
    size = Math.max(1, Math.floor(size) || 1);
    const total = matches.length;
    const pages = Math.max(1, Math.ceil(total / size));
    page = Math.min(pages, Math.max(1, Math.floor(page) || 1));
    return {total, pages, page, rows: matches.slice((page - 1) * size, page * size)};
  }

  function mount(root) {
    const id = `pui-controls-${++serial}`;
    root.innerHTML = `
      <div class="pui-stack">
        <div class="pui-split">
          <form class="pui-stack" novalidate autocomplete="off">
            <div class="pui-kicker">01 / 输入与选择</div>
            <h2>编辑一条题注</h2>
            <label class="pui-stack">作品名称（必填）
              <input name="titleText" required maxlength="80" placeholder="给这件作品起个名字" aria-describedby="${id}-error">
            </label>
            <span role="alert" id="${id}-error"></span>
            <label class="pui-stack">一句话介绍
              <textarea rows="2" name="caption" maxlength="160" placeholder="它解决了什么问题？"></textarea>
            </label>
            <div class="pui-cluster">
              <label>类型 <select name="kind"><option>研究报告</option><option>工具</option><option>脚本</option></select></label>
              <label><input type="checkbox" name="draft"> 草稿</label>
              <label><input type="checkbox" name="showCaption" role="switch" checked> 显示介绍</label>
            </div>
            <div class="pui-cluster" role="group" aria-label="题注顺序">
              <label><input type="radio" name="order" checked value="name"> 名称在前</label>
              <label><input type="radio" name="order" value="kind"> 类型在前</label>
            </div>
            <div class="pui-cluster">
              <button class="pui-btn pui-btn--primary" type="submit">保存样例</button>
              <button class="pui-btn" type="button" data-reset>重置</button>
              <button class="pui-btn pui-btn--ghost" type="button" disabled>发布（不可用）</button>
            </div>
          </form>
          <section class="pui-stack">
            <div class="pui-kicker">02 / 即时预览</div>
            <article class="pui-card pui-stack">
              <div><span class="pui-badge" data-status></span></div>
              <h3 data-title></h3><p data-caption></p>
            </article>
            <details data-actions><summary>样例菜单</summary>
              <div class="pui-cluster">
                <button type="button" class="pui-btn" data-example>填入长标题</button>
                <button type="button" class="pui-btn" data-restore disabled>恢复已存版本</button>
              </div>
            </details>
            <details><summary>题注有什么用？</summary><p>用一句话补充封面看不出的信息。例如：记录雨天不同屋檐下的声音，比较材料对音色的影响。</p></details>
            <div class="pui-note">仅在此页演练。保存后可从样例菜单恢复；刷新后清空。</div>
            <div role="status" data-notice></div>
          </section>
        </div>
        <dialog aria-labelledby="${id}-question">
          <form method="dialog" class="pui-stack">
            <h3 id="${id}-question">重置这条题注？</h3>
            <p>未保存的修改会丢失，已存样例保留。</p>
            <div class="pui-cluster">
              <button class="pui-btn" value="cancel" autofocus>取消</button>
              <button class="pui-btn pui-btn--primary" value="confirm">确认重置</button>
            </div>
          </form>
        </dialog>
        <section class="pui-stack">
          <div class="pui-kicker">03 / 检索与状态</div>
          <h2>作品清单</h2>
          <div class="pui-cluster">
            <input type="search" aria-label="搜索作品名称" placeholder="搜索作品名称">
            <select aria-label="筛选类型" data-filter><option value="">所有类型</option><option>研究报告</option><option>工具</option><option>脚本</option></select>
            <select aria-label="模拟清单状态" data-state><option value="ready">正常</option><option value="loading">加载中</option><option value="empty">空清单</option><option value="error">加载失败</option></select>
          </div>
          <div role="status" data-summary tabindex="-1"></div>
          <div data-list>
            <table aria-label="示例作品">
              <thead><tr><th scope="col">作品名称</th><th scope="col">类型</th><th scope="col" aria-sort="descending"><button type="button" class="pui-btn pui-btn--ghost" data-sort>更新 ↓</button></th></tr></thead>
              <tbody></tbody>
            </table>
            <div class="pui-cluster">
              <button type="button" class="pui-btn" data-prev>上一页</button><span data-page></span>
              <button type="button" class="pui-btn" data-next>下一页</button>
            </div>
          </div>
          <div><button type="button" class="pui-btn" data-recover hidden></button></div>
        </section>
      </div>`;
    const get = selector => root.querySelector(selector);
    const form = get('form');
    const fields = form.elements;
    const title = fields.titleText;
    const notice = get('[data-notice]');
    const error = get('[role=alert]');
    const restore = get('[data-restore]');
    let saved;
    function preview() {
      const parts = [title.value.trim() || '未命名作品', fields.kind.value];
      if (fields.order.value === 'kind') parts.reverse();
      get('[data-title]').textContent = parts.join(' · ');
      get('[data-status]').textContent = fields.draft.checked ? '草稿' : '预览';
      get('[data-caption]').textContent = fields.showCaption.checked ? (fields.caption.value.trim() || '尚未填写介绍') : '';
      title.setCustomValidity('');
      title.removeAttribute('aria-invalid');
      error.textContent = notice.textContent = '';
    }
    form.oninput = preview;
    form.onsubmit = event => {
      event.preventDefault();
      if (!validate(title, error, title.value.trim() ? '' : '请填写作品名称，不能只输入空格。')) return;
      saved = new FormData(form);
      restore.disabled = false;
      notify(notice, `已保存本页样例：${title.value.trim()}`);
    };
    get('[data-reset]').onclick = () => confirmDialog(get('dialog'), () => {
      form.reset();
      preview();
      notify(notice, '题注已重置。');
    });
    function finishAction() {
      get('[data-actions]').open = false;
      preview();
      title.focus();
    }
    const longTitle = '从图书馆到教学楼：基于不同季节日照与步行时间的校园遮阴路线实地调查及可视化研究';
    get('[data-example]').onclick = () => {
      title.value = longTitle;
      finishAction();
    };
    restore.onclick = () => {
      for (const key of ['titleText', 'caption', 'kind', 'order']) fields[key].value = saved.get(key);
      for (const key of ['draft', 'showCaption']) fields[key].checked = saved.has(key);
      finishAction();
      notify(notice, '已恢复保存时的题注。');
    };
    preview();

    const items = [
      ['纸桥承重实验', '研究报告', '12-20'], ['课表冲突检查器', '工具', '12-18'],
      ['照片批量归档', '脚本', '12-17'], [longTitle, '研究报告', '12-14'],
      ['校园植物索引', '工具', '12-10'], ['图书借阅统计', '脚本', '12-07'], ['雨声与屋檐', '研究报告', '12-01']
    ];
    const search = get('input[type=search]');
    const filter = get('[data-filter]');
    const state = get('[data-state]');
    const sort = get('[data-sort]');
    const recover = get('[data-recover]');
    const summary = get('[data-summary]');
    const list = get('[data-list]');
    const prev = get('[data-prev]');
    const next = get('[data-next]');
    let direction = -1;
    function draw(page = 1) {
      const result = pageOf(items, {
        page, filter: ([name, kind]) => name.includes(search.value.trim()) && (!filter.value || filter.value === kind),
        compare: (a, b) => direction * a[2].localeCompare(b[2])
      });
      const mode = state.value === 'ready' && !result.total ? 'missing' : state.value;
      const messages = {
        loading: ['正在读取样例…', '结束模拟加载'], error: ['未能读取清单。筛选条件已保留。', '重试'],
        empty: ['还没有作品。', '查看样例'], missing: ['没有符合条件的作品。', '清除筛选']
      };
      list.hidden = mode !== 'ready';
      list.setAttribute('aria-busy', String(mode === 'loading'));
      recover.hidden = !list.hidden;
      if (list.hidden) {
        notify(summary, messages[mode][0]);
        recover.textContent = messages[mode][1];
        recover.onclick = () => {
          if (mode === 'missing' || mode === 'empty') search.value = filter.value = '';
          state.value = 'ready';
          draw(result.page);
          summary.focus();
        };
        return;
      }
      notify(summary, `共 ${result.total} 件 · 第 ${result.page} 页`);
      const body = get('tbody');
      body.replaceChildren();
      for (const row of result.rows) {
        const tr = body.insertRow();
        for (const text of row) tr.insertCell().textContent = text;
      }
      get('[data-page]').textContent = `${result.page} / ${result.pages}`;
      prev.disabled = result.page === 1;
      next.disabled = result.page === result.pages;
      prev.onclick = () => { draw(result.page - 1); if (prev.disabled) next.focus(); };
      next.onclick = () => { draw(result.page + 1); if (next.disabled) prev.focus(); };
      state.onchange = () => draw(result.page);
    }
    sort.onclick = () => {
      direction *= -1;
      sort.textContent = direction > 0 ? '更新 ↑' : '更新 ↓';
      sort.parentElement.setAttribute('aria-sort', direction > 0 ? 'ascending' : 'descending');
      draw();
    };
    search.oninput = filter.onchange = () => draw();
    draw();
  }
  window.PuiControls = Object.freeze({mount, notify, validate, confirmDialog, pageOf});
})();
