/* ============================================================
   悦动三界 · 前端界面骨架交互（浅色「云白影院」版）
   纯原生 JS：Tab 保活路由 / 覆盖层 / 操作表 / Toast / 迷你+全屏播放器
   数据：window.YDSJ_DATA（由 server/ 已验证清单生成）
   ============================================================ */
(function () {
  'use strict';
  const D = window.YDSJ_DATA || {};
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
  const icon = id => `<svg class="ic" aria-hidden="true"><use href="#${id}"></use></svg>`;
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  /* ---------- 离线排版封面（text_to_image 在本环境只返回占位图时的方案） ---------- */
  // 与浅色主题同源：深底海报 + 沉稳提亮的分类强调色
  const ART_PALETTES = [
    { bg1: '#241206', bg2: '#0d0804', ac: '#e0913f', ac2: '#f6d3ac' }, // 0 琥珀（影视）
    { bg1: '#1c0c08', bg2: '#0c0504', ac: '#dd5a3c', ac2: '#f4c6b8' }, // 1 朱红（品牌/焦点）
    { bg1: '#07150f', bg2: '#040b08', ac: '#2fbf85', ac2: '#bdeed8' }, // 2 翡翠（音乐）
    { bg1: '#170a1d', bg2: '#0a050e', ac: '#b063d2', ac2: '#e7cbf3' }, // 3 紫（书斋）
    { bg1: '#061418', bg2: '#030b0e', ac: '#34b8d0', ac2: '#c4eef5' }, // 4 青（直播）
    { bg1: '#101526', bg2: '#070a14', ac: '#7e93e8', ac2: '#d6def8' }, // 5 靛（节奏点缀）
  ];
  function hashStr(s) { let h = 0; s = String(s || ''); for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; }
  function paletteFor(kind, seed, title) {
    const h = hashStr(seed + '|' + title);
    if (kind === 'BOOK') return ART_PALETTES[3];
    if (kind === 'LIVE') return ART_PALETTES[4];
    if (kind === 'MUSIC') return ART_PALETTES[2];
    if (kind === 'DISC') return ART_PALETTES[h % 2 ? 2 : 4];
    if (kind === 'HERO') return ART_PALETTES[1];
    if (kind === 'BACKDROP') return ART_PALETTES[h % 2 ? 0 : 1];
    return ART_PALETTES[h % 7 === 0 ? 5 : (h % 2)]; // FILM：暖色系为主，少量靛
  }
  function wrapCJK(t, n) {
    t = String(t || '悦动三界').replace(/[《》·]/g, '');
    const a = [];
    for (let i = 0; i < t.length; i += n) a.push(t.slice(i, i + n));
    return a.slice(0, 4);
  }
  function artURI(title, seed, kind) {
    const p = paletteFor(kind, seed, title);
    const square = kind === 'MUSIC' || kind === 'DISC';
    const wide = kind === 'BACKDROP' || kind === 'LIVE';
    const W = 600, H = square ? 600 : (wide ? 340 : 800);
    const lines = wrapCJK(title, square ? 4 : 6);
    const fs = square ? 86 : 58, lh = Math.round(fs * 1.28);
    const blockH = lines.length * lh;
    const y0 = square ? H / 2 - blockH / 2 + fs * 0.35 : H - 150 - blockH + fs;
    const tspans = (kind === 'DISC' || wide) ? '' : lines.map((ln, i) =>
      `<text x="46" y="${y0 + i * lh}" font-family="'Noto Sans SC','PingFang SC','Microsoft YaHei',sans-serif" font-weight="900" font-size="${fs}" letter-spacing="2" fill="#f4f6f1">${esc(ln)}</text>`).join('');
    const motif = kind === 'DISC'
      ? `<g fill="none" stroke="${p.ac}" stroke-opacity=".28">${[70, 118, 168, 220, 268].map(r => `<circle cx="300" cy="300" r="${r}" stroke-width="${r === 268 ? 2 : 1}"/>`).join('')}</g>
         <g>${[0, 1, 2, 3, 4, 5, 6].map(i => `<rect x="${188 + i * 34}" y="${196 + ((i * 41) % 90)}" width="15" rx="7.5" height="${110 + ((i * 47) % 120)}" fill="${p.ac}" opacity="${0.3 + (i % 3) * 0.2}"/>`).join('')}</g>
         <text x="300" y="556" text-anchor="middle" font-family="'JetBrains Mono',Consolas,monospace" font-weight="700" font-size="22" letter-spacing="8" fill="${p.ac}" opacity=".9">YUEDONG</text>`
      : kind === 'MUSIC'
        ? `<g opacity=".9">${[0, 1, 2, 3, 4].map(i => `<rect x="${430 + i * 26}" y="${120 + ((i * 37) % 70)}" width="13" rx="6.5" height="${90 + ((i * 53) % 90)}" fill="${p.ac}" opacity="${0.25 + (i % 3) * 0.22}"/>`).join('')}</g>`
        : kind === 'BOOK'
          ? `<g><rect x="452" y="60" width="98" height="98" rx="16" fill="${p.ac}" opacity=".16" stroke="${p.ac}" stroke-opacity=".5"/><text x="501" y="128" text-anchor="middle" font-family="'Noto Sans SC','Microsoft YaHei',sans-serif" font-weight="900" font-size="52" fill="${p.ac}">悦</text></g>`
          : `<g fill="none" stroke="${p.ac}" stroke-opacity=".35" stroke-width="2">${[0, 1, 2].map(i => `<circle cx="508" cy="150" r="${70 + i * 42}"/>`).join('')}<circle cx="508" cy="150" r="26" fill="${p.ac}" fill-opacity=".85" stroke="none"/></g>`;
    const backdropMotif = wide ? `
      <g fill="none" stroke="${p.ac}" stroke-opacity=".30" stroke-width="2">${[60, 105, 150].map(r => `<circle cx="505" cy="96" r="${r}"/>`).join('')}</g>
      <circle cx="505" cy="96" r="24" fill="${p.ac}" fill-opacity=".9"/>
      <g stroke="${p.ac2}" stroke-opacity=".10" stroke-width="1">${Array.from({ length: 6 }, (_, i) => `<line x1="0" y1="${i * 64 + 20}" x2="600" y2="${i * 64 + 20}"/>`).join('')}</g>
      <rect x="44" y="250" width="54" height="5" rx="2.5" fill="${p.ac}"/>
      <text x="46" y="292" font-family="'JetBrains Mono',Consolas,monospace" font-weight="700" font-size="17" letter-spacing="5" fill="${p.ac}" opacity=".9">YDSJ · ${kind === 'LIVE' ? 'LIVE' : 'CINEMA'}</text>` : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.bg1}"/><stop offset="1" stop-color="${p.bg2}"/></linearGradient>
        <radialGradient id="glow" cx=".82" cy=".12" r=".9"><stop offset="0" stop-color="${p.ac}" stop-opacity=".30"/><stop offset=".55" stop-color="${p.ac}" stop-opacity=".05"/><stop offset="1" stop-color="${p.ac}" stop-opacity="0"/></radialGradient>
        <filter id="noise"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" stitchTiles="stitch"/><feColorMatrix type="saturate" values="0"/></filter>
      </defs>
      <rect width="${W}" height="${H}" fill="url(#bg)"/>
      <rect width="${W}" height="${H}" fill="url(#glow)"/>
      <g stroke="${p.ac2}" stroke-opacity=".07" stroke-width="1">${Array.from({ length: square ? 7 : (wide ? 5 : 10) }, (_, i) => `<line x1="0" y1="${i * (wide ? 64 : 80) + 40}" x2="${W}" y2="${i * (wide ? 64 : 80) + 40}"/>`).join('')}</g>
      ${wide ? backdropMotif : motif}
      ${(kind === 'DISC' || wide) ? '' : `<rect x="46" y="${Math.max(40, y0 - fs - 34)}" width="56" height="6" rx="3" fill="${p.ac}"/>`}
      ${tspans}
      ${(kind === 'DISC' || wide) ? '' : `<text x="48" y="${H - 46}" font-family="'JetBrains Mono',Consolas,monospace" font-weight="700" font-size="19" letter-spacing="4" fill="${p.ac}" opacity=".92">YDSJ · ${kind}</text>`}
      <rect width="${W}" height="${H}" filter="url(#noise)" opacity=".05"/>
    </svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  const KIND_BY_CTX = [
    ['.mf-disc,.disc', 'DISC'],
    ['.mp-cover,.track-cover,.track-chip-cover', 'MUSIC'],
    ['.book-cover,.rank-cover', 'BOOK'],
    ['.live-stage', 'LIVE'],
    ['.hero-img,.detail-hero .dh-img,.player-stage,.watch-cover,.sr-film-row .poster-cover', 'BACKDROP'],
    ['.poster-cover', 'FILM'],
  ];
  function kindFor(img) {
    for (const [sel, k] of KIND_BY_CTX) { if (img.closest(sel)) return k; }
    return 'FILM';
  }
  function hydrateArt(root) {
    $$('img[src*="text_to_image"]', root || document).forEach(img => {
      img.src = artURI(img.alt || '悦动三界', img.dataset.seed || (img.alt + img.parentElement.className), kindFor(img));
      img.removeAttribute('srcset');
    });
  }

  const phone = $('#phone');
  const screen = $('#screen');
  const tabbar = $('#tabbar');
  const indicator = $('#tabIndicator');
  const overlayRoot = $('#overlayRoot');
  const sheetRoot = $('#sheetRoot');
  const toastRoot = $('#toastRoot');
  const miniPlayer = $('#miniPlayer');

  // 浅色主题：五个 Tab 统一朱红品牌 accent（保留按域扩展为不同色的能力）
  const ACCENT = {
    home: ['var(--brand)', '#ffffff'],
    vod: ['var(--brand)', '#ffffff'],
    music: ['var(--brand)', '#ffffff'],
    book: ['var(--brand)', '#ffffff'],
    me: ['var(--brand)', '#ffffff'],
  };
  const state = { tab: 'home', track: null, trackIdx: -1, playing: false, cur: 0, dur: 0, reduced: document.documentElement.dataset.motion === 'reduced' };

  /* ---------------- Toast（WF-01） ---------------- */
  function toast(msg, icId = 'i-check', tone = '') {
    const el = document.createElement('div');
    el.className = 'toast';
    if (tone) el.dataset.tone = tone;
    el.innerHTML = `${icon(icId)}<span>${esc(msg)}</span>`;
    toastRoot.appendChild(el);
    requestAnimationFrame(() => el.classList.add('is-show'));
    setTimeout(() => { el.classList.remove('is-show'); setTimeout(() => el.remove(), 280); }, 2200);
  }

  /* ---------------- 底部操作表（AM-10） ---------------- */
  function openSheet({ title = '请选择', sub = '', items = [], selected = null, onPick = null }) {
    sheetRoot._items = items;
    sheetRoot._onPick = onPick;
    sheetRoot.innerHTML = `
      <div class="sheet-mask" data-act="close-sheet"></div>
      <div class="sheet" role="dialog" aria-modal="true" aria-label="${esc(title)}">
        <div class="sheet-grab"></div>
        <div class="sheet-head"><h3>${esc(title)}</h3><span>${esc(sub)}</span></div>
        <div class="sheet-body">
          ${items.map((it, i) => `
            <button class="action-item ${it.id != null && it.id === selected ? 'is-selected' : ''}" data-i="${i}">
              <span class="ai-dot" ${it.tone ? `data-tone="${it.tone}"` : ''}></span>
              <span style="min-width:0"><b>${esc(it.name)}</b>${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span>
              <span class="ai-check">${icon('i-check')}</span>
            </button>`).join('')}
        </div>
        <button class="sheet-cancel" data-act="close-sheet">取消</button>
      </div>`;
    requestAnimationFrame(() => sheetRoot.classList.add('is-open'));
  }
  function closeSheet() {
    sheetRoot.classList.remove('is-open');
    setTimeout(() => { sheetRoot.innerHTML = ''; sheetRoot._items = null; sheetRoot._onPick = null; }, 300);
  }

  /* ---------------- 覆盖层 ---------------- */
  function openOverlay(id, html, cls = '') {
    closeOverlays();
    const wrap = document.createElement('div');
    wrap.className = `overlay ${cls}`;
    wrap.id = id;
    wrap.innerHTML = html;
    overlayRoot.appendChild(wrap);
    hydrateArt(wrap);
    requestAnimationFrame(() => requestAnimationFrame(() => wrap.classList.add('is-open')));
    return wrap;
  }
  function closeOverlay(el) { const ov = el && el.closest ? el.closest('.overlay') : null; if (ov) { ov.classList.remove('is-open'); setTimeout(() => ov.remove(), 380); } }
  function closeOverlays() { $$('.overlay', overlayRoot).forEach(o => { o.classList.remove('is-open'); setTimeout(() => o.remove(), 380); }); }

  /* ============================================================ 首页 */
  function viewHome() {
    const h = D.hero || {};
    return `
    <div class="home-top stagger">
      <div class="brand">
        <span class="brand-mark"><span></span><span></span><span></span></span>
        <span class="brand-txt"><b>悦动三界</b><small>YUEDONG · 3 REALMS</small></span>
      </div>
      <span class="server-pill"><span class="dot"></span>源已就绪</span>
    </div>
    <button class="search-entry stagger" data-act="open-search" aria-label="搜索">${icon('i-search')}<span>搜索影视 / 音乐 / 小说…</span><kbd>搜索</kbd></button>
    <div class="realm-grid stagger">
      <button class="realm" data-r="film" data-act="realm"><small>11 源</small><span class="r-ic">${icon('i-film')}</span><span>影视</span></button>
      <button class="realm" data-r="music" data-act="realm"><small>24 插件</small><span class="r-ic">${icon('i-note')}</span><span>听音</span></button>
      <button class="realm" data-r="book" data-act="realm"><small>709 源</small><span class="r-ic">${icon('i-book')}</span><span>书斋</span></button>
      <button class="realm" data-r="live" data-act="realm"><small>11 路</small><span class="r-ic">${icon('i-tv')}</span><span>直播</span></button>
    </div>
    <div class="hero-card stagger" data-act="open-vod" data-idx="hero" role="button" aria-label="明日乐园详情">
      <span class="hero-img"><img src="${h.backdrop || ''}" alt="明日乐园" fetchpriority="high"/></span>
      <div class="hero-body">
        <div class="hero-tags"><span class="tag is-accent">焦点新剧</span><span class="tag">${esc(h.meta || '')}</span></div>
        <h2 class="hero-title">${esc(h.title || '明日乐园')}</h2>
        <div class="hero-meta"><span class="src-dot"></span><span>${esc(h.source || '')} · m3u8 实测可播</span><span>·</span><span>${esc(h.badge || '')}</span></div>
        <div class="hero-actions">
          <button class="btn btn-primary" data-act="play-hero">${icon('i-play')}立即播放</button>
          <button class="btn btn-ghost" data-act="open-vod" data-idx="hero">详情</button>
        </div>
      </div>
    </div>
    <div class="sec-head stagger"><h2 style="--accent:var(--film)">继续观看</h2><button class="more" data-act="tab" data-tab="vod">片库${icon('i-chev-r')}</button></div>
    <div class="rail stagger">
      ${(D.continueWatching || []).map(w => `
        <button class="watch-card" data-act="play-film" data-title="${esc(w.title)}" data-cover="${esc(w.cover)}">
          <span class="watch-cover"><img loading="lazy" src="${w.cover}" alt="${esc(w.title)}"/><span class="w-play">${icon('i-play')}</span><span class="watch-progress"><i style="width:${w.progress}%"></i></span></span>
          <h3>${esc(w.title)}</h3><p>${esc(w.ep)} · 已看 ${w.progress}%</p>
        </button>`).join('')}
    </div>
    <div class="sec-head stagger"><h2 style="--accent:var(--film)">热门影视</h2><button class="more" data-act="tab" data-tab="vod">全部 ${icon('i-chev-r')}</button></div>
    <div class="rail stagger">
      ${(D.films || []).slice(0, 8).map((f, i) => `
        <button class="poster-card" data-act="open-vod" data-idx="${i}">
          <span class="poster-cover"><img loading="lazy" src="${f.cover}" alt="${esc(f.title)}"/><span class="tag">${esc(f.tag || '')}</span><span class="play-mini">${icon('i-play')}</span></span>
          <h3>${esc(f.title)}</h3><p>${esc(f.sub || '')}</p>
        </button>`).join('')}
    </div>
    <div class="sec-head stagger"><h2>律动单曲</h2><button class="more" data-act="tab" data-tab="music">听音${icon('i-chev-r')}</button></div>
    <div class="rail stagger">
      ${(D.tracks || []).slice(0, 6).map((t, i) => `
        <button class="track-chip-card" data-act="play-track" data-idx="${i}">
          <span class="track-chip-cover"><img loading="lazy" src="${t.cover}" alt="${esc(t.title)}"/><span class="eq-mask"><span class="eq is-on"><i></i><i></i><i></i></span></span></span>
          <h3>${esc(t.title)}</h3><p>${esc(t.artist)}</p>
        </button>`).join('')}
    </div>
    <div class="sec-head stagger"><h2 style="--accent:var(--book)">书斋热读</h2><button class="more" data-act="tab" data-tab="book">书斋${icon('i-chev-r')}</button></div>
    <div class="rail stagger">
      ${(D.books || []).slice(0, 6).map((b, i) => `
        <button class="book-card" data-act="open-reader" data-idx="${i}">
          <span class="book-cover"><img loading="lazy" src="${b.cover}" alt="${esc(b.title)}"/>${b.hit ? '<span class="hit-flag">源命中</span>' : ''}</span>
          <h3>${esc(b.title)}</h3><p>${esc(b.author || '')}</p>
        </button>`).join('')}
    </div>
    <div class="view-pad-bottom"></div>`;
  }

  /* ============================================================ 片库 */
  function viewVod() {
    const chips = ['精选', '剧集', '电影', '动漫', '综艺'];
    return `
    <div class="sec-head" style="margin-top:2px">
      <h2 style="--accent:var(--film)">片库</h2>
      <button class="src-pill" data-act="sheet-vod-sources"><span class="dot"></span>${(D.vodSources || []).length} 个采集源 · 光速</button>
    </div>
    <div class="chip-row" data-chip-group="vod">
      ${chips.map((c, i) => `<button class="chip ${i === 0 ? 'is-active' : ''}" data-chip="${c}" data-tone="film">${c}</button>`).join('')}
      <button class="chip" data-act="open-live">${icon('i-tv')}直播</button>
    </div>
    <div class="vod-grid">
      ${(D.films || []).map((f, i) => `
        <button class="poster-card" data-act="open-vod" data-idx="${i}">
          <span class="poster-cover"><img loading="lazy" src="${f.cover}" alt="${esc(f.title)}"/><span class="tag">${esc(f.tag || '')}</span></span>
          <h3>${esc(f.title)}</h3><p>${esc(f.sub || '')}</p>
        </button>`).join('')}
    </div>
    <div class="src-line"><span class="src-pill"><span class="dot"></span>明日乐园 · 光速/红牛/华为吧等 10 源实测</span></div>
    <div class="view-pad-bottom"></div>`;
  }

  /* ============================================================ 听音 */
  function viewMusic() {
    const t0 = (D.tracks || [])[0] || {};
    const uni = (D.musicPlugins && D.musicPlugins.unified) || [];
    return `
    <div class="sec-head" style="margin-top:2px"><h2>听音</h2><span class="sec-sub">${uni.length} UNIFIED PLUGINS</span></div>
    <div class="chip-row" data-chip-group="music">
      <button class="chip is-active" data-chip="全部">全部</button>
      <button class="chip" data-chip="MusicFree"><span class="n">${(D.musicPlugins.musicfree || []).length}</span>MusicFree</button>
      <button class="chip" data-chip="LX"><span class="n">${(D.musicPlugins.lx || []).length}</span>LX 聚合</button>
      <button class="chip" data-chip="绿色">绿色</button>
      <button class="chip" data-chip="免费可播">免费可播</button>
    </div>
    <div class="music-hero">
      <span class="disc ${state.playing ? 'is-spinning' : ''}" id="heroDisc"><img src="${t0.cover || ''}" alt="绿色"/></span>
      <div class="mh-info">
        <span class="mh-kicker">NOW PLAYING · 绿色</span>
        <h3>绿色</h3>
        <p>陈雪凝 · 统一插件 lx-allinone / mf-03</p>
        <div class="mh-badges"><span class="q-badge">128K</span><span class="q-badge">HTTP 206</span><span class="q-badge">免费流</span></div>
      </div>
    </div>
    <div class="track-list">
      ${(D.tracks || []).map((t, i) => `
        <div class="track-row ${state.trackIdx === i ? 'is-playing' : ''}" data-act="play-track" data-idx="${i}" role="button">
          <span class="track-index">${state.trackIdx === i && state.playing ? '<span class="eq is-on"><i></i><i></i><i></i></span>' : String(i + 1).padStart(2, '0')}</span>
          <span class="track-cover"><img loading="lazy" src="${t.cover}" alt="${esc(t.title)}"/></span>
          <span class="track-main"><b>${esc(t.title)}</b><small>${esc(t.artist)} · ${esc(t.badge || '')}</small></span>
          <span class="track-side"><span class="track-dur">${esc(t.dur || '')}</span><span class="track-play">${icon(state.trackIdx === i && state.playing ? 'i-pause' : 'i-play')}</span></span>
        </div>`).join('')}
    </div>
    <div class="view-pad-bottom"></div>`;
  }

  /* ============================================================ 书斋 */
  function viewBook() {
    const shelf = (D.books || []).slice(0, 4);
    return `
    <div class="sec-head" style="margin-top:2px"><h2 style="--accent:var(--book)">书斋</h2><span class="sec-sub">${(D.counts && D.counts.book_verified) || 709} SOURCES</span></div>
    <div class="book-banner" data-act="open-reader" data-idx="0" role="button">
      <span class="bb-ic">${icon('i-spark')}</span>
      <span style="min-width:0"><b>《史上最强炼气期》<br/>304 个书源搜索命中</b><small>709 个书源规则完整可达 · 点击继续阅读 · 已读 42%</small></span>
      <span class="bb-num" style="font-size:26px;margin-left:auto">42%</span>
    </div>
    <div class="shelf-grid">
      ${shelf.map((b, i) => `
        <button class="shelf-card" data-act="open-reader" data-idx="${i}">
          <span class="book-cover"><img loading="lazy" src="${b.cover}" alt="${esc(b.title)}"/>${b.hit ? '<span class="hit-flag">命中</span>' : ''}</span>
          <span class="shelf-info">
            <h3>${esc(b.title)}</h3>
            <span class="ch">${esc(b.chapter || '')}</span>
            <span class="shelf-progress"><span class="bar"><i style="width:${b.progress || 0}%"></i></span><span>${b.progress === 100 ? '已读完' : '读至 ' + (b.progress || 0) + '%'}</span></span>
          </span>
        </button>`).join('')}
    </div>
    <div class="sec-head"><h2 style="--accent:var(--book)">热读榜</h2><span class="sec-sub">HOT RANK</span></div>
    <div class="rank-list">
      ${(D.books || []).map((b, i) => `
        <div class="rank-row" data-act="open-reader" data-idx="${i}" role="button">
          <span class="rank-num">${i + 1}</span>
          <span class="rank-cover"><img loading="lazy" src="${b.cover}" alt=""/></span>
          <span class="rank-main"><h3>${esc(b.title)}</h3><p>${esc(b.chapter || '')} · ${esc(b.cat || '')}</p><span class="tags"><em>${esc(b.cat || '网文')}</em>${b.hit ? '<em>304 源命中</em>' : ''}</span></span>
        </div>`).join('')}
    </div>
    <div class="view-pad-bottom"></div>`;
  }

  /* ============================================================ 我的 */
  function viewMe() {
    const c = D.counts || {};
    const f = D.failed || {};
    const stats = [
      { n: c.vod_verified || 11, l: '影视源', tone: 'film', act: 'sheet-vod-sources' },
      { n: c.live_verified || 11, l: '直播源', tone: 'live', act: 'sheet-live-sources' },
      { n: c.book_verified || 709, l: '书源', tone: 'book', act: 'sheet-book-sources' },
      { n: (c.lx_verified || 7) + (c.musicfree_verified || 17), l: '音源插件', tone: 'music', act: 'sheet-music-sources' },
    ];
    return `
    <div class="me-profile">
      <span class="me-avatar">悦</span>
      <div><h2>悦动用户</h2><p>骨架版 · 源全部由服务器下发</p></div>
      <span class="vip">SERVER-ONLY</span>
    </div>
    <div class="server-card">
      <div class="sc-head">${icon('i-server')}源服务器（唯一配置）<span class="state" id="manifestState"><span class="dot"></span>内置快照</span></div>
      <div class="server-url">
        ${icon('i-server')}
        <input id="manifestUrl" value="https://YOUR-DOMAIN/sources/sources_manifest.json" aria-label="清单地址"/>
        <button data-act="sync-manifest">拉取</button>
      </div>
      <div class="sc-stats">
        ${stats.map(s => `<button class="sc-stat" data-tone="${s.tone}" data-act="${s.act}" style="text-align:center"><b>${s.n}</b><span>${s.l}</span></button>`).join('')}
      </div>
      <div class="sc-actions">
        <button class="btn btn-primary btn-sm" data-act="sync-manifest">${icon('i-download')}同步清单</button>
        <button class="btn btn-ghost btn-sm" data-act="toast" data-msg="巡检脚本位于 _src_work，可每日复跑刷新" data-ic="i-clock">每日巡检</button>
      </div>
    </div>
    <div class="me-group">
      <button class="me-row" data-act="sheet-vod-sources"><span class="mr-ic">${icon('i-film')}</span><span><b>影视采集源</b><small>maccms JSON · 明日乐园实测</small></span><span class="mr-right"><span class="pill-num">${c.vod_verified || 11} 可用</span>${icon('i-chev-r')}</span></button>
      <button class="me-row" data-act="sheet-live-sources"><span class="mr-ic">${icon('i-tv')}</span><span><b>直播源</b><small>m3u / txt · 抽样流探测</small></span><span class="mr-right"><span class="pill-num">${c.live_verified || 11} 可用</span>${icon('i-chev-r')}</span></button>
      <button class="me-row" data-act="sheet-book-sources"><span class="mr-ic">${icon('i-book')}</span><span><b>书源管理</b><small>Legado 规则 · 304 命中炼气期</small></span><span class="mr-right"><span class="pill-num">${c.book_hit || 304} 命中</span>${icon('i-chev-r')}</span></button>
      <button class="me-row" data-act="sheet-music-sources"><span class="mr-ic">${icon('i-note')}</span><span><b>音源插件</b><small>统一接口 yuedong-music-plugin/1</small></span><span class="mr-right"><span class="pill-num">${(c.lx_verified || 7) + (c.musicfree_verified || 17)} 个</span>${icon('i-chev-r')}</span></button>
    </div>
    <div class="me-group">
      <div class="me-row"><span class="mr-ic">${icon('i-spark')}</span><span><b>减弱动态效果</b><small>关闭启动/弹簧/错峰动效（reduced-motion）</small></span>
        <span class="mr-right"><button class="switch ${state.reduced ? 'is-on' : ''}" id="motionSwitch" role="switch" aria-checked="${state.reduced}" aria-label="减弱动态效果"><i></i></button></span>
      </div>
      <button class="me-row" data-act="toast" data-msg="骨架仅演示界面与导航，播放/搜索数据为已验证源快照" data-ic="i-server"><span class="mr-ic">${icon('i-list')}</span><span><b>关于本骨架</b><small>悦动三界 app-ui · 390×844 · 云白影院浅色主题</small></span><span class="mr-right">${icon('i-chev-r')}</span></button>
    </div>
    <div class="me-group">
      <button class="me-row" data-act="toast" data-msg="未通过源已单独存放在 failed/，不会下发" data-ic="i-close"><span class="mr-ic" style="color:var(--danger)">${icon('i-close')}</span><span><b>未通过源（已隔离）</b><small>影视 ${f.vod || 45} · 直播 ${f.live || 18} · 音源 ${(f.musicfree || 59) + (f.lx || 12)}</small></span><span class="mr-right">${icon('i-chev-r')}</span></button>
    </div>
    <div class="view-pad-bottom"></div>`;
  }

  const VIEWS = { home: viewHome, vod: viewVod, music: viewMusic, book: viewBook, me: viewMe };

  function renderShell() {
    screen.innerHTML = ['home', 'vod', 'music', 'book', 'me'].map(t =>
      `<section class="view ${t === state.tab ? 'is-active' : ''}" data-view="${t}" aria-hidden="${t !== state.tab}">${VIEWS[t]()}</section>`).join('');
    hydrateArt(screen);
    requestAnimationFrame(moveIndicator);
  }
  function moveIndicator() {
    const btn = tabbar.querySelector(`.tab[data-tab="${state.tab}"]`);
    if (btn) indicator.style.transform = `translateX(${btn.offsetLeft + btn.offsetWidth / 2 - 13}px)`;
    // 浅色主题下所有 Tab 统一使用朱红品牌 accent（ACCENT 表保留按域扩展能力）
    const [accent, ink] = ACCENT[state.tab] || ACCENT.home;
    phone.style.setProperty('--accent', accent);
    phone.style.setProperty('--accent-ink', ink);
    tabbar.querySelectorAll('.tab').forEach(t => t.classList.toggle('is-active', t.dataset.tab === state.tab));
    $$('.view', screen).forEach(v => {
      const active = v.dataset.view === state.tab;
      v.classList.toggle('is-active', active);
      v.setAttribute('aria-hidden', String(!active));
    });
  }
  function switchTab(tab) {
    if (!VIEWS[tab]) return;
    state.tab = tab;
    moveIndicator();
    const v = screen.querySelector(`.view[data-view="${tab}"]`);
    if (v) v.scrollTop = 0;
  }

  /* ---------------- 搜索覆盖层 ---------------- */
  function openSearch() {
    const ov = openOverlay('ov-search', `
      <div class="ov-search" style="display:flex;flex-direction:column;height:100%">
        <div class="search-bar-wrap">
          <span class="search-bar">${icon('i-search')}<input id="searchInput" placeholder="搜索 影视 / 音乐 / 小说" /></span>
          <button class="search-cancel" data-act="close-overlay">取消</button>
        </div>
        <div class="ov-body">
          <div class="search-suggest" id="searchSuggest">
            <h4>热门搜索</h4>
            <div class="hot-chips">
              ${['明日乐园', '绿色', '史上最强炼气期', '我家的熊孩子', '无上神帝', '晴天', '盘龙斗罗', '炼气十万年'].map((w, i) => `
                <button class="hot-chip" data-act="hot-search" data-kw="${esc(w)}">${i < 3 ? `<span class="rank">${i + 1}</span>` : ''}${esc(w)}</button>`).join('')}
            </div>
            <h4>已验证源快捷入口</h4>
            <div class="hot-chips">
              <button class="hot-chip" data-act="tab-from-overlay" data-tab="vod">${icon('i-film')}11 影视源</button>
              <button class="hot-chip" data-act="tab-from-overlay" data-tab="music">${icon('i-note')}24 音源插件</button>
              <button class="hot-chip" data-act="tab-from-overlay" data-tab="book">${icon('i-book')}709 书源</button>
              <button class="hot-chip" data-act="open-live">${icon('i-tv')}11 直播源</button>
            </div>
          </div>
          <div class="search-results" id="searchResults" hidden>
            <div class="sr-tabs" id="srTabs">
              <button class="sr-tab is-active" data-srtab="vod">影视</button>
              <button class="sr-tab" data-srtab="music">音乐</button>
              <button class="sr-tab" data-srtab="book">小说</button>
            </div>
            <div class="sr-pane is-active" data-srpane="vod">
              ${(D.films || []).slice(0, 5).map((f, i) => `
                <div class="sr-film-row" data-act="open-vod" data-idx="${i}">
                  <span class="poster-cover"><img loading="lazy" src="${f.cover}" alt=""/></span>
                  <span style="min-width:0"><h4>${esc(f.title)}</h4><p>${esc(f.sub)} · 服务器 maccms 源搜索</p><span class="play-line">${icon('i-play')}解析播放</span></span>
                </div>`).join('')}
            </div>
            <div class="sr-pane" data-srpane="music">
              ${(D.tracks || []).map((t, i) => `
                <div class="track-row" data-act="play-track" data-idx="${i}">
                  <span class="track-index">${String(i + 1).padStart(2, '0')}</span>
                  <span class="track-cover"><img loading="lazy" src="${t.cover}" alt=""/></span>
                  <span class="track-main"><b>${esc(t.title)}</b><small>${esc(t.artist)} · ${esc(t.badge)}</small></span>
                  <span class="track-side"><span class="track-dur">${esc(t.dur)}</span><span class="track-play">${icon('i-play')}</span></span>
                </div>`).join('')}
            </div>
            <div class="sr-pane" data-srpane="book">
              ${(D.books || []).slice(0, 5).map((b, i) => `
                <div class="rank-row" data-act="open-reader" data-idx="${i}">
                  <span class="rank-num">${i + 1}</span>
                  <span class="rank-cover"><img loading="lazy" src="${b.cover}" alt=""/></span>
                  <span class="rank-main"><h3>${esc(b.title)}</h3><p>${esc(b.chapter)} · ${esc(b.cat)}</p><span class="tags"><em>${esc(b.cat)}</em>${b.hit ? '<em>304 源命中</em>' : ''}</span></span>
                </div>`).join('')}
            </div>
          </div>
        </div>
      </div>`);
    const input = $('#searchInput', ov);
    setTimeout(() => input && input.focus(), 320);
    if (input) input.addEventListener('input', () => {
      const kw = input.value.trim();
      $('#searchSuggest', ov).hidden = !!kw;
      $('#searchResults', ov).hidden = !kw;
    });
    return ov;
  }

  /* ---------------- 影视详情 ---------------- */
  function getFilm(idx) {
    if (idx === 'hero' || idx === undefined) return { ...(D.films || [])[0], title: D.hero.title, cover: D.hero.backdrop, sub: D.hero.meta, tag: '焦点新剧', hero: true };
    return (D.films || [])[Number(idx)] || (D.films || [])[0];
  }
  function openVodDetail(idx) {
    const f = getFilm(idx);
    const cover = f.hero ? D.hero.backdrop : f.cover;
    return openOverlay('ov-detail', `
      <div class="ov-detail" style="display:flex;flex-direction:column;height:100%">
        <div class="detail-hero">
          <span class="dh-img"><img src="${cover}" alt="${esc(f.title)}"/></span>
          <div class="detail-nav">
            <button class="ov-icon-btn" data-act="close-overlay" aria-label="返回">${icon('i-back')}</button>
            <button class="ov-icon-btn" data-act="toast" data-msg="已加入收藏（骨架演示）" data-ic="i-bookmark">${icon('i-bookmark')}</button>
          </div>
          <div class="detail-head">
            <h1>${esc(f.title)}</h1>
            <div class="meta"><span class="tag is-accent">${esc(f.tag || '热播')}</span><span class="tag">${esc(f.sub || '')}</span><span class="tag">11 源可播</span></div>
          </div>
        </div>
        <div class="ov-body">
          <div class="detail-body">
            <div class="detail-actions">
              <button class="btn btn-primary" data-act="play-film" data-title="${esc(f.title)}" data-cover="${cover}">${icon('i-play')}播放 第01集</button>
              <button class="btn btn-ghost" data-act="sheet-vod-sources">${icon('i-list')}选源</button>
            </div>
            <div class="detail-src">
              <span class="dot"></span><span>当前线路：<b>光速资源 · gsm3u8</b> · 《明日乐园》实测 m3u8 200 / 分片 206</span>
              <button class="switch-src" data-act="sheet-vod-sources">切换${icon('i-chev-r')}</button>
            </div>
            <div class="detail-section">
              <h3>选集 <span class="sec-sub">共 ${D.hero.episodes || 8} 集（骨架）</span></h3>
              <div class="ep-grid">
                ${Array.from({ length: D.hero.episodes || 8 }, (_, i) => `<button class="ep ${i === 0 ? 'is-active' : ''}" data-act="play-film" data-title="${esc(f.title)} 第${String(i + 1).padStart(2, '0')}集" data-cover="${cover}">${String(i + 1).padStart(2, '0')}</button>`).join('')}
              </div>
            </div>
            <div class="detail-section">
              <h3>播放线路</h3>
              <div class="line-tabs">
                <button class="line-tab is-active">gsm3u8 直链</button>
                <button class="line-tab">gsyun 网页</button>
                <button class="line-tab">备用线路</button>
              </div>
            </div>
            <div class="detail-section">
              <h3>简介</h3>
              <p class="desc-text">《明日乐园》是一部围绕夜间游乐园展开的都市科幻剧集。本骨架仅演示详情—选集—播放器的界面结构与转场；真实播放地址由 <code>server/vod/maccms_verified.json</code> 中的 maccms 采集接口在 App 端解析 <code>vod_play_url</code> 得到，已对该剧完成搜索、详情、m3u8 主清单与首个分片的实测验证。</p>
              <div class="skeleton" style="height:11px;width:92%"></div><div class="skeleton" style="height:11px;width:78%"></div>
            </div>
          </div>
        </div>
      </div>`);
  }

  /* ---------------- 影视/直播播放器骨架 ---------------- */
  function openVodPlayer(title, cover, isLive) {
    return openOverlay('ov-vodplayer', `
      <div class="ov-player" style="display:flex;flex-direction:column;height:100%">
        <div class="player-stage">
          <img src="${esc(cover || '')}" alt=""/>
          <div class="ps-center"><button class="ps-play" data-act="toast" data-msg="骨架不接真实播放器；App 端用 ExoPlayer/IJK 播放解析出的 m3u8" data-ic="i-film">${icon('i-play')}</button></div>
          <div class="detail-nav" style="top:calc(44px + env(safe-area-inset-top))">
            <button class="ov-icon-btn" data-act="close-overlay">${icon('i-back')}</button>
            <button class="ov-icon-btn" data-act="sheet-vod-sources">${icon('i-list')}</button>
          </div>
          ${isLive ? '<span class="live-badge" style="top:auto;bottom:12px;left:14px"><span class="dot"></span>LIVE</span>' : ''}
        </div>
        <div class="ov-body">
          <div class="player-hint">
            <span class="ph-badge">${isLive ? 'LIVE HLS · 直播流' : 'HLS · m3u8 已实测 200/206'}</span>
            <h3>${esc(title || '明日乐园')}</h3>
            <p>${isLive ? '直播频道地址来自 server/live/live_verified.json，App 端直接交给播放器内核。' : '界面骨架演示播放状态；正式 App 在此挂载播放器内核并传入服务器解析的直链与防盗链 Header。'}</p>
            <div class="fake-controls">
              <span class="time">12:08</span><span class="fake-track"><i></i></span><span class="time">${isLive ? 'LIVE' : '28:40'}</span>${icon('i-play')}
            </div>
          </div>
        </div>
      </div>`);
  }

  /* ---------------- 全屏音乐播放器 ---------------- */
  function parseDur(s) { const m = /(\d+):(\d+)/.exec(s || ''); return m ? (+m[1]) * 60 + (+m[2]) : 250; }
  function fmt(t) { t = Math.max(0, Math.floor(t)); return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; }
  function openMusicPlayer() {
    if (!state.track) playTrack(0);
    const t = state.track || (D.tracks || [])[0];
    return openOverlay('ov-music', `
      <div class="ov-music">
        <div class="music-full">
          <div class="mf-top">
            <button class="ov-icon-btn" data-act="close-overlay" aria-label="收起">${icon('i-chev-d')}</button>
            <span class="mf-source">YX · UNIFIED PLUGIN</span>
            <button class="ov-icon-btn" data-act="toast" data-msg="播放队列（骨架演示）" data-ic="i-list">${icon('i-list')}</button>
          </div>
          <div class="mf-disc-wrap"><div class="mf-disc ${state.playing ? 'is-playing' : ''}" id="mfDisc"><img src="${t.cover}" alt="${esc(t.title)}"/></div></div>
          <div class="mf-title">
            <h2>${esc(t.title)}</h2>
            <p>${esc(t.artist)} · ${esc(t.badge || '统一音源')}</p>
            <span class="mf-q"><span class="q-badge">128K</span><span class="q-badge">206 STREAM</span><span class="q-badge">FREE</span></span>
          </div>
          <div class="mf-lyric" id="mfLyric">
            <p>绿色是你送给我的颜色</p>
            <p class="is-active">若不是你突然闯进我生活</p>
            <p>我怎会把死守的寂寞放任了</p>
          </div>
          <div class="mf-seek">
            <span class="t" id="mfCur">${fmt(state.cur)}</span>
            <span class="mf-track" id="mfTrack"><i id="mfBar" style="width:${state.dur ? (state.cur / state.dur * 100) : 0}%"></i></span>
            <span class="t">${fmt(state.dur || parseDur(t.dur))}</span>
          </div>
          <div class="mf-controls">
            <button class="mf-ctl" data-act="mf-shuffle" aria-label="随机">${icon('i-shuffle')}</button>
            <button class="mf-ctl" data-act="mf-prev" aria-label="上一首">${icon('i-prev')}</button>
            <button class="mf-play" id="mfPlayBtn" data-act="toggle-play" aria-label="播放/暂停">${icon(state.playing ? 'i-pause' : 'i-play')}</button>
            <button class="mf-ctl" data-act="mf-next" aria-label="下一首">${icon('i-next')}</button>
            <button class="mf-ctl is-on" data-act="mf-repeat" aria-label="循环">${icon('i-repeat')}</button>
          </div>
          <div class="mf-bottom-row">
            <button data-act="toast" data-msg="已收藏（骨架演示）" data-ic="i-heart">${icon('i-heart')}喜欢</button>
            <button data-act="toast" data-msg="歌词由音源插件 getLyric 提供" data-ic="i-book">歌词源</button>
            <button data-act="sheet-music-sources">${icon('i-note')}切换音源</button>
          </div>
        </div>
      </div>`);
  }

  function playTrack(idx) {
    const list = D.tracks || [];
    const i = Math.max(0, Math.min(idx, list.length - 1));
    state.trackIdx = i; state.track = list[i]; state.playing = true; state.cur = 0; state.dur = parseDur(state.track.dur);
    miniPlayer.hidden = false;
    phone.classList.add('has-mini');
    $('#mpCover').src = artURI(state.track.title, 'mini-' + i, 'MUSIC');
    $('#mpTitle').textContent = state.track.title;
    $('#mpArtist').textContent = state.track.artist;
    miniPlayer.classList.add('is-playing');
    $('#mpPlay').innerHTML = icon('i-pause');
    $$('.track-row').forEach((row, ri) => {
      row.classList.toggle('is-playing', ri === i);
      const pi = $('.track-play', row); if (pi) pi.innerHTML = icon(ri === i ? 'i-pause' : 'i-play');
      const idxEl = $('.track-index', row);
      if (idxEl && ri === i) idxEl.innerHTML = '<span class="eq is-on"><i></i><i></i><i></i></span>';
      else if (idxEl) idxEl.textContent = String(ri + 1).padStart(2, '0');
    });
    const disc = $('#heroDisc'); if (disc) disc.classList.add('is-spinning');
    const mfDisc = $('#mfDisc'); if (mfDisc) mfDisc.classList.add('is-playing');
    const mfBtn = $('#mfPlayBtn'); if (mfBtn) mfBtn.innerHTML = icon('i-pause');
  }
  function togglePlay() {
    if (!state.track) { playTrack(0); return; }
    state.playing = !state.playing;
    miniPlayer.classList.toggle('is-playing', state.playing);
    $('#mpPlay').innerHTML = icon(state.playing ? 'i-pause' : 'i-play');
    const mfBtn = $('#mfPlayBtn'); if (mfBtn) mfBtn.innerHTML = icon(state.playing ? 'i-pause' : 'i-play');
    const mfDisc = $('#mfDisc'); if (mfDisc) mfDisc.classList.toggle('is-playing', state.playing);
    const disc = $('#heroDisc'); if (disc) disc.classList.toggle('is-spinning', state.playing);
    const row = $(`.track-row[data-idx="${state.trackIdx}"]`);
    if (row) {
      row.classList.add('is-playing');
      const pi = $('.track-play', row); if (pi) pi.innerHTML = icon(state.playing ? 'i-pause' : 'i-play');
      const idxEl = $('.track-index', row);
      if (idxEl) idxEl.innerHTML = state.playing ? '<span class="eq is-on"><i></i><i></i><i></i></span>' : String(state.trackIdx + 1).padStart(2, '0');
    }
  }
  setInterval(() => {
    if (!state.playing || !state.track) return;
    state.cur += 1;
    if (state.cur >= state.dur) { state.cur = 0; playTrack((state.trackIdx + 1) % (D.tracks || []).length); return; }
    const pct = Math.min(100, state.cur / state.dur * 100);
    const bar = $('#mpProgressBar'); if (bar) bar.style.width = pct + '%';
    const mfBar = $('#mfBar'); if (mfBar) mfBar.style.width = pct + '%';
    const mfCur = $('#mfCur'); if (mfCur) mfCur.textContent = fmt(state.cur);
  }, 1000);

  /* ---------------- 阅读器 ---------------- */
  const READER_PARAS = [
    '夜色像一块洗旧了的墨布，垂在连绵群山之上。山风穿过崖边的老松，发出海潮一般的声响，而崖顶那块青石上，坐着一个看上去不过二十出头的青年。',
    '他已经在这里坐了很久。久到石面上落了一层松针，久到东方的云色由墨转青，又由青转白。青年睁开眼时，眸底没有乍醒的迷茫，只有一口沉得看不见底的古井。',
    '“第一千二百八十四次吐纳。”他低声数着，声音被风吹散在群峰之间，“炼气期……还是炼气期。”',
    '常人若修到这一步，早已该御剑乘风、呼风唤雨；可他修炼的法门与众不同——别人炼气是引天地灵气入体，他炼气，却是把每一缕灵气在经脉中反复淬炼，一遍，又一遍，直到那灵气精纯得近乎液态。',
    '山脚下的宗门灯火渐次亮起，晨钟从云海深处传来，一声压着一声。青年起身，旧青衫在风中展开，他抬步向下山的路走去，看似缓慢，一步落下却已在数丈之外。',
    '路还是那条石阶，三千六百级。他走得不急不缓，每一步落下，石阶缝隙里的尘露都轻轻一颤，像是有某种沉睡的东西，正在这具看似凡俗的躯壳深处，随他的心跳缓缓翻身。',
  ];
  function openReader(idx) {
    const b = (D.books || [])[Number(idx)] || (D.books || [])[0];
    return openOverlay('ov-reader', `
      <div class="ov-reader" id="readerBox" style="display:block;height:100%">
        <div class="reader-top">
          <button class="ov-icon-btn" data-act="close-overlay">${icon('i-back')}</button>
          <span class="reader-title">${esc(b.title)} · ${esc(b.chapter || '')}</span>
          <button class="ov-icon-btn" style="margin-left:auto" data-act="toast" data-msg="已加入书架（骨架演示）" data-ic="i-bookmark">${icon('i-bookmark')}</button>
        </div>
        <div class="reader-body" data-act="reader-toggle">
          <h2 class="reader-chapter">${esc(b.chapter || '第一章')}</h2>
          ${READER_PARAS.map(p => `<p>${p}</p>`).join('')}
          <p style="text-align:center;text-indent:0;color:var(--muted-2);font-size:13px">— 骨架演示正文为原创占位文本 · 正式版由 Legado 书源规则解析 —</p>
        </div>
        <div class="reader-bottom">
          <div class="reader-progress">
            <button data-act="toast" data-msg="上一章（骨架）" data-ic="i-back">${icon('i-back')}</button>
            <span class="rp-track"><i></i></span><span>42%</span>
            <button data-act="toast" data-msg="下一章（骨架）" data-ic="i-next">${icon('i-next')}</button>
          </div>
        </div>
      </div>`);
  }

  /* ---------------- 直播 ---------------- */
  function openLive() {
    const chs = D.liveChannels || [];
    return openOverlay('ov-live', `
      <div class="ov-detail" style="display:flex;flex-direction:column;height:100%">
        <div class="detail-nav" style="position:absolute;top:calc(46px + env(safe-area-inset-top));left:0;right:0;z-index:5">
          <button class="ov-icon-btn" data-act="close-overlay">${icon('i-back')}</button>
          <button class="ov-icon-btn" data-act="sheet-live-sources">${icon('i-tv')}</button>
        </div>
        <div class="ov-body">
          <div class="live-stage" style="margin-top:calc(96px + env(safe-area-inset-top))">
            <img src="${(D.continueWatching && D.continueWatching[0].cover) || ''}" alt=""/>
            <span class="live-badge"><span class="dot"></span>LIVE</span>
            <button class="ls-play" data-act="play-live"><svg class="ic"><use href="#i-play"></use></svg></button>
            <span class="ls-name">${esc(chs[0] && chs[0].name || 'CCTV-1 综合')}</span>
            <span class="ls-src">8.138.7.223 · 6/6 探测</span>
          </div>
          <div class="chip-row" style="margin-top:16px">
            <button class="chip is-active" data-chip="全部">全部频道</button>
            <button class="chip" data-chip="央视">央视</button>
            <button class="chip" data-chip="卫视">卫视</button>
            <button class="chip" data-chip="轮播">轮播</button>
          </div>
          <div style="padding:4px 4px 40px">
            ${chs.map((c, i) => `
              <div class="channel-row ${i === 0 ? 'is-live' : ''}" data-act="play-live" data-name="${esc(c.name)}">
                <span class="ch-logo">${esc(c.logo)}</span>
                <span class="ch-main"><b>${esc(c.name)}</b><small>${esc(c.group)} · HLS 实测</small></span>
                <span class="ch-state">${i === 0 ? '<span class="eq is-on"><i></i><i></i><i></i></span>播放中' : 'HD'}</span>
              </div>`).join('')}
          </div>
        </div>
      </div>`);
  }

  /* ---------------- 操作表数据 ---------------- */
  function sheetVodSources() {
    const items = (D.vodSources || []).map(v => ({ id: v.name, name: v.name, sub: `${v.total ? '片库 ' + Number(v.total).toLocaleString() + ' · ' : ''}${v.api}`, tone: 'film' }));
    openSheet({ title: '影视采集源', sub: `${items.length} VERIFIED`, items, selected: items[0] && items[0].id, onPick: it => { closeSheet(); toast(`已切换到「${it.name}」（骨架演示）`, 'i-film', 'film'); } });
  }
  function sheetLiveSources() {
    const items = (D.liveSources || []).map(l => ({ id: l.name, name: l.name, sub: `${l.channels || '?'} 频道 · 抽样 ${l.probeOk || '?'}/${l.probeTotal || '?'}`, tone: 'live' }));
    openSheet({ title: '直播源', sub: `${items.length} VERIFIED`, items, selected: items[0] && items[0].id, onPick: it => { closeSheet(); toast(`直播源「${it.name}」`, 'i-tv'); } });
  }
  function sheetMusicSources() {
    const uni = (D.musicPlugins && D.musicPlugins.unified) || [];
    const items = uni.map(p => ({ id: p.id, name: p.name, sub: `${p.origin === 'lx' ? 'LX 聚合 · ' + (p.platforms || []).join('/') : 'MusicFree · ' + (((D.musicPlugins.musicfree.find(m => m.name === p.name) || {}).platform) || '')}`, tone: p.origin === 'lx' ? 'music' : '' }));
    openSheet({ title: '统一音源插件', sub: `${items.length} PLUGINS`, items, selected: 'lx-allinone', onPick: it => { closeSheet(); toast(`音源「${it.name}」· 统一接口调用`, 'i-note'); } });
  }
  function sheetBookSources() {
    const top = D.bookTop || [];
    const items = top.map((n, i) => ({ id: 'b' + i, name: n, sub: '搜索命中《史上最强炼气期》', tone: 'book' }));
    openSheet({ title: '书源（命中 Top）', sub: `304 HIT / ${(D.counts || {}).book_verified || 709} OK`, items, selected: 'b0', onPick: it => { closeSheet(); toast(`使用书源「${it.name}」`, 'i-book', 'book'); } });
  }

  /* ---------------- 全局事件委托 ---------------- */
  document.addEventListener('click', (e) => {
    const tabBtn = e.target.closest('.tab[data-tab]');
    if (tabBtn) { switchTab(tabBtn.dataset.tab); return; }

    const sw = e.target.closest('#motionSwitch');
    if (sw) {
      state.reduced = !state.reduced;
      document.documentElement.dataset.motion = state.reduced ? 'reduced' : 'full';
      sw.classList.toggle('is-on', state.reduced);
      sw.setAttribute('aria-checked', String(state.reduced));
      toast(state.reduced ? '已开启减弱动态效果' : '已恢复完整动效', 'i-spark', 'book');
      return;
    }

    const actEl = e.target.closest('[data-act]');
    if (!actEl) return;
    switch (actEl.dataset.act) {
      case 'open-search': openSearch(); break;
      case 'close-overlay': closeOverlay(actEl); break;
      case 'close-sheet': closeSheet(); break;
      case 'tab': switchTab(actEl.dataset.tab); break;
      case 'tab-from-overlay': closeOverlays(); switchTab(actEl.dataset.tab); break;
      case 'realm': {
        const r = actEl.dataset.r;
        if (r === 'live') openLive();
        else switchTab(r === 'music' ? 'music' : r === 'book' ? 'book' : 'vod');
        break;
      }
      case 'open-vod': openVodDetail(actEl.dataset.idx); break;
      case 'play-hero': openVodPlayer(D.hero.title, D.hero.backdrop, false); break;
      case 'play-film': openVodPlayer(actEl.dataset.title, actEl.dataset.cover, false); break;
      case 'play-live': openVodPlayer(actEl.dataset.name || (D.liveChannels[0] || {}).name, (D.continueWatching[0] || {}).cover, true); break;
      case 'open-live': openLive(); break;
      case 'open-reader': openReader(actEl.dataset.idx); break;
      case 'play-track': playTrack(Number(actEl.dataset.idx)); break;
      case 'toggle-play': togglePlay(); break;
      case 'mp-expand': openMusicPlayer(); break;
      case 'mp-close': miniPlayer.hidden = true; state.playing = false; miniPlayer.classList.remove('is-playing'); phone.classList.remove('has-mini'); $('#mpPlay').innerHTML = icon('i-play'); break;
      case 'mf-prev': playTrack((state.trackIdx - 1 + (D.tracks || []).length) % (D.tracks || []).length); break;
      case 'mf-next': playTrack((state.trackIdx + 1) % (D.tracks || []).length); break;
      case 'mf-shuffle': toast('随机播放（骨架演示）', 'i-shuffle'); break;
      case 'mf-repeat': toast('循环模式（骨架演示）', 'i-repeat'); break;
      case 'sheet-vod-sources': sheetVodSources(); break;
      case 'sheet-live-sources': sheetLiveSources(); break;
      case 'sheet-music-sources': sheetMusicSources(); break;
      case 'sheet-book-sources': sheetBookSources(); break;
      case 'hot-search': {
        const ov = openSearch();
        const input = $('#searchInput', ov);
        if (input) { input.value = actEl.dataset.kw; input.dispatchEvent(new Event('input')); }
        break;
      }
      case 'sync-manifest': {
        const st = $('#manifestState');
        fetch('../server/sources_manifest.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : Promise.reject(new Error('bad'))).then(j => {
          if (st) st.innerHTML = '<span class="dot"></span>已同步 ' + new Date().toTimeString().slice(0, 5);
          toast(`清单已同步：影视 ${j.entries.vod.count} · 书 ${j.entries.book.countExtended} · 插件 24`, 'i-server');
        }).catch(() => {
          if (st) st.innerHTML = '<span class="dot" style="background:var(--warn)"></span>内置快照';
          toast('file:// 直开不拉取清单，已使用内置快照；用本地服务器打开可同步', 'i-server');
        });
        break;
      }
      case 'reader-toggle': {
        const box = $('#readerBox');
        if (box) box.classList.toggle('chrome-hidden');
        break;
      }
      case 'toast': toast(actEl.dataset.msg || '骨架演示操作', actEl.dataset.ic || 'i-check'); break;
    }
  });

  // 操作表选择
  sheetRoot.addEventListener('click', e => {
    const item = e.target.closest('.action-item[data-i]');
    if (!item || !sheetRoot._items) return;
    const it = sheetRoot._items[Number(item.dataset.i)];
    const cb = sheetRoot._onPick;
    closeSheet();
    if (cb && it) cb(it);
  });

  // chips 单选
  document.addEventListener('click', e => {
    const chip = e.target.closest('.chip-row .chip[data-chip]');
    if (!chip) return;
    const row = chip.closest('.chip-row');
    $$('.chip[data-chip]', row).forEach(c => c.classList.remove('is-active'));
    chip.classList.add('is-active');
  });

  // 搜索结果分类 Tab
  document.addEventListener('click', e => {
    const tab = e.target.closest('[data-srtab]');
    if (!tab) return;
    const wrap = tab.closest('.search-results');
    if (!wrap) return;
    $$('.sr-tab', wrap).forEach(t => t.classList.toggle('is-active', t === tab));
    $$('.sr-pane', wrap).forEach(p => p.classList.toggle('is-active', p.dataset.srpane === tab.dataset.srtab));
  });

  window.addEventListener('resize', moveIndicator);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => requestAnimationFrame(moveIndicator));
  window.addEventListener('load', moveIndicator);

  /* ---------------- 时钟 + 启动页 ---------------- */
  function tickClock() { const d = new Date(); const el = $('#sbTime'); if (el) el.textContent = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; }
  tickClock(); setInterval(tickClock, 10000);

  renderShell();
  $('#mpExpand').addEventListener('click', openMusicPlayer);
  setTimeout(() => { const s = $('#splash'); if (s) s.classList.add('is-done'); }, 1500);

  /* ---------------- 对外公共 API（供 features.js 扩展功能复用） ---------------- */
  window.YDSJ = {
    D, state,
    icon, esc, artURI,
    toast, openSheet, closeSheet, openOverlay, closeOverlay,
    playTrack, openMusicPlayer, openVodDetail, openReader, openLive,
    switchTab,
  };
})();
