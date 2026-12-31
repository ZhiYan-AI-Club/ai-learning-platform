// 印记与示意画面：全部本地矢量生成，不读项目内容、不调用生图接口。
const ZYArt = (() => {
  const rnd = seed => { let s = seed * 9301 + 49297; return () => ((s = (s * 16807) % 2147483647) / 2147483647); };
  const r2 = n => Math.round(n * 100) / 100;
  const arr = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');

  /* 经纬花押：骨架由种子决定 —— 经线数（3–7）、内核形（圆/方/菱/三角）、落点方位。
     小尺寸只留外圈+内核+落点；中尺寸加经线；大尺寸再加刻度与细纬线。 */
  function seal(seed, size = 'm', extra = '') {
    const r = rnd(seed + 11), petals = 3 + (seed % 5), core = seed % 4, ang = (seed * 67) % 360;
    const rot = r() * 60, small = size === 's', large = size === 'l';
    const sw = small ? 11 : large ? 1.1 : 3.2;
    const coreShape = [
      `<circle r="${small ? 44 : 22}"/>`,
      `<rect x="${small ? -38 : -19}" y="${small ? -38 : -19}" width="${small ? 76 : 38}" height="${small ? 76 : 38}" transform="rotate(${r2(small ? 0 : rot)})"/>`,
      `<rect x="${small ? -36 : -17}" y="${small ? -36 : -17}" width="${small ? 72 : 34}" height="${small ? 72 : 34}" transform="rotate(45)"/>`,
      small ? `<path d="M-50 -22H50M-50 22H50"/>` : `<path d="M-24 -9H24M-24 9H24" transform="rotate(${r2(rot)})"/>`][core];
    // 小尺寸只留外圈 + 内核形 + 落点：靠形状与方位区分，不靠细节
    const lines = small ? '' : arr(petals, i => {
      const a = rot + i * 180 / petals;
      return `<ellipse rx="86" ry="${r2(18 + (seed % 3) * 7)}" transform="rotate(${r2(a)})"/>`;
    });
    const fine = large ? `<g class="fine" stroke-width=".6">${arr(petals * 4, i => `<ellipse rx="${r2(64 + 14 * Math.sin(i * 1.7 + seed))}" ry="${r2(9 + (i % 4) * 4)}" transform="rotate(${r2(rot + i * 45 / petals)})"/>`)}<circle r="58"/></g>` : '';
    const ticks = large ? `<g class="ticks" stroke-width=".8">${arr(120, i => `<path d="M0 -97v${i % 10 ? 3 : 8}" transform="rotate(${i * 3})"/>`)}</g>` : '';
    const ring = small ? `<circle r="88"/>` : `<circle r="98"/>${large ? '<circle r="92" stroke-width=".6"/>' : ''}`;
    const rad = small ? 88 : 98, x = r2(Math.cos(ang * Math.PI / 180) * rad), y = r2(Math.sin(ang * Math.PI / 180) * rad);
    return `<svg class="zy-seal ${extra}" viewBox="-112 -112 224 224" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="${sw}">${ticks}${fine}${ring}${lines}${coreShape}<circle class="solid" r="${small ? 13 : large ? 4 : 7}"/><circle class="dot" cx="${x}" cy="${y}" r="${small ? 22 : large ? 7 : 13}"/></svg>`;
  }

  // 噪点：给示意画面一层颗粒，避免“矢量塑料感”
  const grain = (id, o = .35) => `<filter id="g${id}" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="${id}"/><feColorMatrix values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 ${o} 0"/><feComposite in2="SourceGraphic" operator="in"/></filter>`;
  const wrap = (id, bg, body, o) => `<svg class="art" viewBox="0 0 800 600" preserveAspectRatio="xMidYMid slice" aria-hidden="true"><defs>${grain(id, o)}</defs><rect width="800" height="600" fill="${bg}"/>${body}<rect width="800" height="600" filter="url(#g${id})"/></svg>`;

  const ART = {
    // 声音：一周雨量 → 叠层波形
    rain(id) {
      const r = rnd(3); let body = '';
      for (let k = 0; k < 34; k++) {
        const y0 = 120 + k * 12.5; let d = `M60 ${y0}`;
        for (let x = 60; x <= 740; x += 8) {
          const c = Math.exp(-((x - 400) ** 2) / 26000) * (k > 8 && k < 28 ? 1 : .35);
          const v = c * (18 + 46 * r()) * (Math.sin(x * .05 + k) * .5 + .7);
          d += ` L${x} ${r2(y0 - v)}`;
        }
        body += `<path d="${d} L740 600 L60 600Z" fill="#0f1c22"/><path d="${d}" fill="none" stroke="${k === 19 ? '#e07a52' : '#cfd8cf'}" stroke-width="${k === 19 ? 1.6 : .9}" opacity="${k === 19 ? 1 : .88}"/>`;
      }
      return wrap(id, '#0f1c22', body + `<text x="120" y="76" fill="#cfd8cf" opacity=".55" font-size="13" letter-spacing="4" font-family="sans-serif">RAIN · 7 DAYS · 1 TRACK</text>`, .45);
    },
    // 研究：折纸桥
    fold(id) {
      let body = '', pts = [];
      for (let i = 0; i <= 14; i++) pts.push([40 + i * 52, i % 2 ? 250 : 350]);
      const top = pts.map(p => p.join(' ')).join(' L');
      body += `<path d="M${top} L768 600 L40 600Z" fill="#e9dfc8"/>`;
      for (let i = 0; i < 14; i++) {
        const [a, b] = [pts[i], pts[i + 1]];
        body += `<path d="M${a[0]} ${a[1]} L${b[0]} ${b[1]} L${b[0]} ${b[1] + 210} L${a[0]} ${a[1] + 210}Z" fill="${i % 2 ? '#d8cbb0' : '#f2ead7'}"/>`;
      }
      body += `<rect x="0" y="520" width="800" height="80" fill="#2c2a27"/>`;
      body += arr(9, i => `<ellipse cx="${300 + i * 24}" cy="${236 - (i % 2) * 5}" rx="11" ry="4" fill="#b9873f" stroke="#7d5b2b" stroke-width="1"/>`);
      body += `<path d="M40 470 H760" stroke="#b8462b" stroke-width="1.2" stroke-dasharray="2 5"/><text x="130" y="96" fill="#2c2a27" font-size="40" font-family="serif" letter-spacing="2">折距 26 mm</text><text x="132" y="128" fill="#2c2a27" opacity=".6" font-size="13" letter-spacing="4" font-family="sans-serif">LOAD TEST · 9 COINS</text>`;
      return wrap(id, '#c9b994', body, .3);
    },
    // 声音：走廊回声，同心弧
    echo(id) {
      let body = '';
      for (let i = 0; i < 26; i++) body += `<circle cx="140" cy="300" r="${30 + i * 26}" fill="none" stroke="#a9c4d6" stroke-width="${i % 5 ? .7 : 1.6}" opacity="${r2(1 - i / 30)}"/>`;
      for (let i = 0; i < 26; i++) body += `<circle cx="1120" cy="300" r="${30 + i * 26}" fill="none" stroke="#a9c4d6" stroke-width=".6" opacity="${r2(.5 - i / 60)}"/>`;
      body += `<rect x="0" y="292" width="800" height="16" fill="#1a2a3a" opacity=".6"/><circle cx="140" cy="300" r="6" fill="#f0e6d2"/><path d="M140 300 H 640" stroke="#f0e6d2" stroke-width="1" stroke-dasharray="1 6"/><text x="560" y="540" fill="#a9c4d6" font-size="13" letter-spacing="4" font-family="sans-serif" opacity=".7">Δt = 0.21 s</text>`;
      return wrap(id, '#13202c', body, .4);
    },
    // 工具：排课表
    timetable(id) {
      const r = rnd(8), cols = ['#2f5f73', '#c9a45c', '#86a58f', '#d3c7b0', '#a5563d'];
      let body = arr(5, c => arr(8, w => {
        const f = r(); const x = 110 + c * 128, y = 120 + w * 52;
        if (f < .22) return `<rect x="${x}" y="${y}" width="118" height="44" fill="none" stroke="#3a3f45" stroke-dasharray="2 4"/>`;
        const conflict = c === 2 && w === 1;
        return `<rect x="${x}" y="${y}" width="118" height="44" fill="${cols[Math.floor(f * 5)]}" opacity="${conflict ? 1 : .9}"/>${conflict ? `<rect x="${x - 4}" y="${y - 4}" width="126" height="52" fill="none" stroke="#e07a52" stroke-width="2"/>` : ''}`;
      }));
      body += arr(5, c => `<text x="${110 + c * 128}" y="100" fill="#9aa1a8" font-size="13" font-family="sans-serif" letter-spacing="3">周${'一二三四五'[c]}</text>`);
      body += arr(8, w => `<text x="60" y="${148 + w * 52}" fill="#5c636b" font-size="12" font-family="sans-serif">0${w + 1}</text>`);
      return wrap(id, '#16191d', body, .3);
    },
    // 游戏：迷宫
    maze(id) {
      const r = rnd(21), n = 16, s = 30, ox = 160, oy = 60; let d = '';
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const X = ox + x * s, Y = oy + y * s;
        d += r() > .5 ? `M${X} ${Y}h${s}` : `M${X} ${Y}v${s}`;
      }
      let path = `M${ox + 15} ${oy + 15}`; let px = ox + 15, py = oy + 15;
      for (let i = 0; i < 26; i++) { if (i % 3) px += s; else py += s; if (px > ox + n * s - 15) px -= s * 2; path += ` L${px} ${py}`; }
      const body = `<rect x="${ox}" y="${oy}" width="${n * s}" height="${n * s}" fill="none" stroke="#e8e2d0" stroke-width="3"/><path d="${d}" stroke="#e8e2d0" stroke-width="3" stroke-linecap="square"/><path d="${path}" fill="none" stroke="#e5b33b" stroke-width="5" stroke-linejoin="round" opacity=".95"/><rect x="${px - 9}" y="${py - 9}" width="18" height="18" fill="#e5b33b"/>`;
      return wrap(id, '#1f3a32', body, .35);
    },
    // 研究：用水调查
    water(id) {
      const vals = [62, 48, 81, 37, 55, 70, 44];
      let body = vals.map((v, i) => `<rect x="${110 + i * 86}" y="${470 - v * 4}" width="50" height="${v * 4}" fill="${i === 2 ? '#2b5d8a' : '#8fb0c8'}"/><text x="${135 + i * 86}" y="500" text-anchor="middle" fill="#30404d" font-size="13" font-family="sans-serif">${['一', '二', '三', '四', '五', '六', '日'][i]}</text>`).join('');
      body += `<path d="M80 470 H740" stroke="#30404d"/><text x="120" y="92" fill="#1d2a35" font-size="38" font-family="serif">三号楼 · 周三</text><text x="122" y="124" fill="#30404d" opacity=".6" font-size="13" letter-spacing="4" font-family="sans-serif">WATER · LITRES / DAY</text>`;
      return wrap(id, '#e4e7e2', body, .25);
    }
  };

  const art = (kind, id) => (ART[kind] ? ART[kind](id) : '');
  return { seal, art, rnd };
})();
