import type { Page } from '@playwright/test';

/**
 * 录制用字幕层：底部字幕条 + 开场标题卡。
 * 用 fixed 定位 + 高 z-index 注入，不影响页面交互，也进不了录制之外的产物。
 */
const CAPTION_ID = '__rec_caption';
const TITLE_ID = '__rec_title';

async function ensureStyles(page: Page) {
  await page.addStyleTag({
    content: `
      #${CAPTION_ID} {
        position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%);
        max-width: 76%; padding: 10px 20px; border-radius: 999px;
        background: rgba(24, 20, 48, .82); color: #fff;
        font: 500 17px/1.5 -apple-system, "PingFang SC", sans-serif;
        letter-spacing: .02em; z-index: 2147483000; pointer-events: none;
        box-shadow: 0 6px 24px rgba(0, 0, 0, .28); white-space: nowrap;
        transition: opacity .25s ease;
      }
      #${TITLE_ID} {
        position: fixed; inset: 0; display: flex; flex-direction: column;
        align-items: center; justify-content: center; gap: 10px;
        background: linear-gradient(140deg, #2b2455 0%, #4a3f8f 60%, #6a5acd 100%);
        color: #fff; z-index: 2147483001; pointer-events: none;
        transition: opacity .4s ease;
        font-family: -apple-system, "PingFang SC", sans-serif;
      }
      #${TITLE_ID} .t { font-size: 40px; font-weight: 700; letter-spacing: .04em; }
      #${TITLE_ID} .s { font-size: 18px; opacity: .82; }
    `,
  });
}

export async function caption(page: Page, text: string): Promise<void> {
  await ensureStyles(page);
  await page.evaluate(
    ({ id, text }) => {
      let el = document.getElementById(id);
      if (!el) {
        el = document.createElement('div');
        el.id = id;
        document.body.appendChild(el);
      }
      el.textContent = text;
    },
    { id: CAPTION_ID, text },
  );
}

export async function clearCaption(page: Page): Promise<void> {
  await page
    .evaluate((id) => document.getElementById(id)?.remove(), CAPTION_ID)
    .catch(() => undefined);
}

/** 开场标题卡：显示 ms 毫秒后淡出移除 */
export async function titleCard(
  page: Page,
  title: string,
  sub = '',
  ms = 2600,
): Promise<void> {
  await ensureStyles(page);
  await page.evaluate(
    ({ id, title, sub }) => {
      document.getElementById(id)?.remove();
      const el = document.createElement('div');
      el.id = id;
      el.innerHTML = `<div class="t"></div><div class="s"></div>`;
      el.querySelector('.t')!.textContent = title;
      el.querySelector('.s')!.textContent = sub;
      document.body.appendChild(el);
    },
    { id: TITLE_ID, title, sub },
  );
  await page.waitForTimeout(ms);
  await page.evaluate((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 420);
  }, TITLE_ID);
  await page.waitForTimeout(500);
}
