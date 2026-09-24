import type { Locator, Page } from '@playwright/test';

/**
 * 假光标 + 点击涟漪：Playwright 录像不渲染真实鼠标，操作看起来是"自己发生"的。
 * 注入一个 fixed 的箭头 div，点击前先移动过去，视觉上就像真人在点。
 */
const CURSOR_ID = '__rec_cursor';
const RIPPLE_CLASS = '__rec_ripple';

const CURSOR_SVG = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
  <path d="M5.6 3.2 19 12.1l-6.3 1.1-2.4 6.5z" fill="#ffffff" stroke="#2b2455" stroke-width="1.6" stroke-linejoin="round"/>
</svg>`;

const STYLE = `
#${CURSOR_ID} {
  position: fixed; left: 0; top: 0; width: 24px; height: 24px;
  z-index: 2147483000; pointer-events: none;
  filter: drop-shadow(0 2px 5px rgba(0, 0, 0, .38));
  will-change: transform;
}
#${CURSOR_ID}.pressed { transform-origin: 6px 4px; }
.${RIPPLE_CLASS} {
  position: fixed; width: 14px; height: 14px; margin: -7px 0 0 -7px;
  border-radius: 50%; border: 2px solid #6a66d8; background: rgba(117, 97, 232, .28);
  z-index: 2147482999; pointer-events: none;
  animation: __rec_ripple .5s ease-out forwards;
}
@keyframes __rec_ripple {
  from { transform: scale(.5); opacity: .95; }
  to   { transform: scale(3.4); opacity: 0; }
}
`;

/** 页面加载后调用一次即可（每次导航后需重装） */
export async function installFakeCursor(page: Page, x = 1150, y = 720) {
  await page
    .addStyleTag({ content: STYLE })
    .catch(() => undefined);
  await page.evaluate(
    ({ id, svg, x, y }) => {
      document.getElementById(id)?.remove();
      const el = document.createElement('div');
      el.id = id;
      el.innerHTML = svg;
      el.style.transform = `translate(${x}px, ${y}px)`;
      document.body.appendChild(el);
    },
    { id: CURSOR_ID, svg: CURSOR_SVG, x, y },
  );
}

/** 平移到视口坐标（带缓动，看着像人手动） */
export async function moveCursorTo(page: Page, x: number, y: number, ms = 420) {
  await page
    .evaluate(
      ({ id, x, y, ms }) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.style.transition = `transform ${ms}ms cubic-bezier(.22,.61,.36,1)`;
        el.style.transform = `translate(${x}px, ${y}px)`;
      },
      { id: CURSOR_ID, x, y, ms },
    )
    .catch(() => undefined);
  await page.waitForTimeout(ms + 80);
}

export async function rippleAt(page: Page, x: number, y: number) {
  await page
    .evaluate(
      ({ cls, x, y }) => {
        const dot = document.createElement('div');
        dot.className = cls;
        dot.style.left = `${x}px`;
        dot.style.top = `${y}px`;
        document.body.appendChild(dot);
        setTimeout(() => dot.remove(), 600);
      },
      { cls: RIPPLE_CLASS, x, y },
    )
    .catch(() => undefined);
}

/** 鼠标移到元素中心 → 涟漪 → 真实点击 */
export async function clickWithCursor(page: Page, locator: Locator) {
  await locator.scrollIntoViewIfNeeded().catch(() => undefined);
  const box = await locator.boundingBox().catch(() => null);
  if (!box) {
    await locator.click();
    return;
  }
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  // 箭头尖在左上角，往左上一丢丢更像真实指针落点
  await moveCursorTo(page, x - 4, y - 3);
  await rippleAt(page, x, y);
  await locator.click();
}

/** 只移动不点（用于"看着在敲键盘"之类的镜头） */
export async function moveCursorToLocator(page: Page, locator: Locator, ms = 420) {
  const box = await locator.boundingBox().catch(() => null);
  if (!box) return;
  await moveCursorTo(page, box.x + box.width / 2 - 4, box.y + box.height / 2 - 3, ms);
}
