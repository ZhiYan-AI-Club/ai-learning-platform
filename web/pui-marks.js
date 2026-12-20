/* 经纬 v1 · 社团徽章与作品花押。装饰图形须与可读名称并列，种子不写入 DOM。 */
(() => {
  'use strict';
  const sizeOf = n => Number.isFinite(+n) ? Math.max(12, Math.min(1024, Math.round(+n))) : 32;
  const svg = (kind, size, content) => `<svg xmlns="http://www.w3.org/2000/svg" class="pui-${kind}" width="${size}" height="${size}" viewBox="-100 -100 200 200" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${content}</svg>`;
  const mirror = shape => `${shape}<g transform="scale(-1 1)">${shape}</g>`;
  const repeatHalf = shape => `${shape}<g transform="rotate(180)">${shape}</g>`;
  let serial = 0;

  // 用原徽章的双环、开口与中轴定位。小尺寸真正删线，不把整张电路压到像素缝里。
  function logo(px = 40) {
    const size = sizeOf(px);
    if (size < 24) return svg('logo', size, `
      <path d="M-21 -86A89 89 0 0 0 -21 86M21 -86A89 89 0 0 1 21 86" stroke-width="13"/>
      <path d="M-51 32L-22 -36L7 32M-39 10H-5M42 -36V32" stroke-width="17"/>`);
    const full = size >= 88;
    const id = `pui-silver-${++serial}`;
    const fringe = `<path d="M-2 -86A86 86 0 0 0 -80 -31"/>`;
    const pins = full ? `
      <path d="M-4 -81A81 81 0 0 0 -75 -31M-4 -81V-66Q-13 -55 0 -53
        M-20 -70Q-33 -67 -46 -58V-55M-46 -51V-44M-44 -42H-38L-27 -31
        M-60 -42L-55 -37H-33M-62 -32H-38L-35 -29M-25 -57V-35L-32 -42V-57M-15 -57V-40
        M-86 -18H-81V-25H-27M-41 -25V-20"/>
      <g fill="var(--pui-glint)">${[[-17,-70],[-46,-53],[-46,-42],[-62,-44],[-65,-32],[-25,-50],[-81,-25],[-41,-25]].map(([x,y])=>`<circle cx="${x}" cy="${y}" r="2.35"/>`).join('')}</g>`
      : `<path d="M-52 -43L-42 -33H-27M-21 -63V-44"/><circle cx="-56" cy="-47" r="4"/><circle cx="-21" cy="-68" r="4"/>`;
    const foil = full ? `<defs><linearGradient id="${id}" x1="0" x2=".7" y1="0" y2="1">
      <stop stop-color="currentColor"/><stop offset=".22" stop-color="var(--pui-metal)"/>
      <stop offset=".36" stop-color="var(--pui-glint)"/><stop offset=".56" stop-color="var(--pui-metal)"/>
      <stop offset=".82" stop-color="currentColor"/><stop offset="1" stop-color="var(--pui-glint)"/>
    </linearGradient></defs>` : '';
    const rails = full ? `<g stroke-width="1.05">${repeatHalf(mirror(pins)+`<path d="M0 -77V-67M-8 -66A10 10 0 1 0 8 -66"/>`)}</g>
      ${mirror(`<path d="M-63 0H-52L-49 3H-38M-56 0V-7"/><circle cx="-66" r="2.7"/>
        <path fill="var(--pui-metal)" stroke-width=".65" d="M-81 -8L-72 -17H-61V-8ZM-84 -4H-69V4H-84ZM-76 8H-61V12H-49L-57 20H-76Z"/>`)}
      <path fill="var(--pui-metal)" d="M-10 26H12V39H-10Z"/>`
      : size >= 38 ? `<g stroke-width="3.5">${repeatHalf(mirror(pins))}</g>` : '';
    const letters = full ? `M-38 20L-34 11L-23 6L-29 20ZM-33 9L-17 -28H-8L-23 4ZM-7 -27L10 14L-1 6L-12 -17ZM0 8L11 16L13 20H3ZM-19 0H-6L-3 5H-22ZM-24 20L-12 10L0 20Z
      M14 -28H19V6L14 10ZM14 12L19 8V20H14ZM22 -28H24V20H22ZM26 -28H31V20H26Z`
      : `M-52 32L-26 -34H-11L16 32H0L-5 18H-32L-37 32ZM-27 5H-10L-19 -18ZM27 -34H42V32H27Z`;
    return svg('logo', size, `${foil}
      <circle r="94" stroke-width="${full ? 1.4 : 6}"/>
      ${size >= 38 ? `<g stroke-width="${full ? 3 : 4}">${repeatHalf(mirror(fringe))}</g>` : ''}
      ${rails}<path fill-rule="evenodd" stroke-width="${full ? .7 : 0}" fill="currentColor" d="${letters}"/>
      ${full ? `<g class="pui-album-only" stroke="none" fill="url(#${id})"><path d="${letters}"/><path d="M-10 26H12V39H-10Z"/><circle r="90" fill="none" stroke="url(#${id})" stroke-width="1.3"/></g>` : ''}`);
  }

  // 视觉种子只决定轮廓，不代表身份。两种笔触共用每一瓣的端点与偏心落点。
  function mark(seed, px = 32) {
    const size = sizeOf(px);
    let h = 5381;
    for (const ch of String(seed)) h = (Math.imul(h, 33) ^ ch.codePointAt(0)) >>> 0;
    h = Math.imul(h ^ h >>> 16, 0x45d9f3b) >>> 0;
    h = (h ^ h >>> 16) >>> 0;
    const count = 3 + h % 5;
    const turn = 360 / count;
    const tilt = (h >>> 5) % 12 * 15;
    const small = size < 24;
    const line = small ? 13 : size < 48 ? 7 : 3.2;
    const span = Math.round(135 / count) + ((h >>> 11) % 14);
    const bend = ((h >>> 16) % 23) - 11;
    let curves = '', traces = '', detail = '';
    for (let i = 0; i < count; i++) {
      const r = i && ((h >>> (i + 19)) & 1) ? 62 : 84;
      const transform = `rotate(${(turn * i).toFixed(2)})`;
      curves += `<path transform="${transform}" d="M0 -8Q${bend-span} -46 0 -${r}Q${bend+span} -46 0 -8Z"/>`;
      traces += `<path transform="${transform}" d="M0 -8L${Math.round((bend-span)/2)} -45L0 -${r}L${Math.round((bend+span)/2)} -45Z"/>`;
      if (size >= 48) detail += `<path transform="${transform}" d="M0 -16V-${r-9}"/>`;
    }
    return svg('mark', size, `<g transform="rotate(${tilt})" stroke-width="${line}">
      <g class="pui-album-only">${curves}</g><g class="pui-lab-only">${traces}</g>
      ${small ? '' : `<g class="pui-mark-detail" stroke="var(--pui-accent)" stroke-width="${line * .58}">
        <circle r="90" stroke-dasharray="${140 + (h % 128)} 33 16 420" transform="rotate(6)"/>${detail}</g>`}
      <circle r="${small ? 10 : 7}" fill="currentColor" stroke="none"/>
      <circle transform="rotate(${turn/2})" cy="-73" r="${small ? 15 : 10}" fill="var(--pui-spot)" stroke="none"/>
    </g>`);
  }
  window.PuiMarks = Object.freeze({logo, mark});
})();
