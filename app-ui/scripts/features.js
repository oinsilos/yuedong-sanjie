/* ============================================================
   悦动三界 · 功能扩展（歌单 / 下载中心 / 播放历史）
   依赖 app.js 暴露的 window.YDSJ；纯原型交互 + 本地持久化偏好
   ============================================================ */
(function () {
  'use strict';
  const Y = window.YDSJ;
  if (!Y) { console.warn('YDSJ API missing'); return; }
  const { D, icon, esc, artURI, toast, openSheet, openOverlay, closeOverlay } = Y;
  const $ = (s, el = document) => el.querySelector(s);

  /* ---------------- 歌单数据 ---------------- */
  const EXTRA_TRACKS = [
    { title: '稻香', artist: '周杰伦', badge: '酷我', dur: '03:43' },
    { title: '七里香', artist: '周杰伦', badge: '网易', dur: '04:59' },
    { title: '富士山下', artist: '陈奕迅', badge: '酷我', dur: '04:20' },
    { title: '光年之外', artist: '邓紫棋', badge: '网易', dur: '03:55' },
    { title: '后来', artist: '刘若英', badge: '酷我', dur: '05:40' },
    { title: '平凡之路', artist: '朴树', badge: '网易', dur: '05:01' },
  ];
  const ALL_SONGS = (D.tracks || []).concat(EXTRA_TRACKS);

  const PLAYLISTS = [
    { id: 'pl-like', name: '我喜欢的音乐', owner: '悦动用户', count: 128, kind: 'MUSIC', tone: 2, desc: '点过红心的单曲，自动同步' },
    { id: 'pl-night', name: '深夜单曲循环', owner: '悦动用户', count: 36, kind: 'MUSIC', tone: 4, desc: '凌晨两点的情绪出口' },
    { id: 'pl-commute', name: '通勤华语精选', owner: '悦动用户', count: 52, kind: 'MUSIC', tone: 0, desc: '地铁公交上的熟悉旋律' },
    { id: 'pl-focus', name: '专注纯音乐', owner: '悦动用户', count: 24, kind: 'DISC', tone: 2, desc: '工作学习 BGM' },
    { id: 'pl-hot', name: '华语热歌榜 TOP100', owner: '悦动榜单', count: 100, kind: 'MUSIC', tone: 1, desc: '每日更新 · 来自已验证音源' },
    { id: 'pl-green', name: '《绿色》治愈合集', owner: '悦动编辑', count: 18, kind: 'MUSIC', tone: 2, desc: '若不是你突然闯进我生活' },
    { id: 'pl-drive', name: '车载 DJ 节奏', owner: '悦动编辑', count: 44, kind: 'DISC', tone: 1, desc: '跑山高速提神节拍' },
    { id: 'pl-emo', name: '深夜 Emo 情歌', owner: '悦动编辑', count: 63, kind: 'MUSIC', tone: 3, desc: '别在深夜听这些歌' },
    { id: 'pl-ost', name: '影视 OST 精选', owner: '悦动编辑', count: 29, kind: 'MUSIC', tone: 0, desc: '明日乐园 / 无名之辈 / 晴天' },
    { id: 'pl-lofi', name: '咖啡 Lo-Fi 白噪音', owner: '悦动编辑', count: 31, kind: 'DISC', tone: 4, desc: '看书与写代码伴侣' },
    { id: 'pl-canto', name: '粤语经典', owner: '悦动编辑', count: 47, kind: 'MUSIC', tone: 5, desc: '富士山下 · 海阔天空' },
    { id: 'pl-rap', name: '说唱新声代', owner: '悦动编辑', count: 38, kind: 'MUSIC', tone: 5, desc: '中文说唱新鲜血液' },
  ];
  const MINE_IDS = ['pl-like', 'pl-night', 'pl-commute', 'pl-focus'];

  // 歌单本地状态：加入数量、收藏、用户自建
  const PL_KEY = 'ydsj_playlists_v1';
  let plStore = { counts: {}, favs: [], custom: [] };
  try { Object.assign(plStore, JSON.parse(localStorage.getItem(PL_KEY) || '{}')); } catch (e) {}
  function savePl() { try { localStorage.setItem(PL_KEY, JSON.stringify(plStore)); } catch (e) {} }
  function allPlaylists() {
    const custom = plStore.custom.map(p => ({ id: p.id, name: p.name, owner: '我创建的', count: p.count || 0, kind: 'MUSIC', tone: 1, desc: '自建歌单', custom: true }));
    return PLAYLISTS.concat(custom);
  }
  function plById(id) { return allPlaylists().find(p => p.id === id) || PLAYLISTS[0]; }
  function plCount(p) { return plStore.counts[p.id] != null ? plStore.counts[p.id] : p.count; }
  function plCover(p) { return artURI(p.name, p.id, p.kind === 'DISC' ? 'DISC' : 'MUSIC'); }

  /* ---------------- 下载设置（单一 JSON 键 + 版本字段） ---------------- */
  const SET_KEY = 'ydsj_dl_settings_v1';
  const dlSettings = Object.assign({ v: 1, quality: '标准', wifiOnly: true, lyrics: true, naming: 'title-artist', concurrent: 2 },
    JSON.parse(localStorage.getItem(SET_KEY) || '{}'));
  function saveSettings() { try { localStorage.setItem(SET_KEY, JSON.stringify(dlSettings)); } catch (e) {} }
  // 文件命名纯函数：歌曲 + 设置 → 文件名（经验：命名策略集中管理）
  function fileName(song, s) {
    const t = (song.title || '未知歌曲').replace(/[\\/:*?"<>|]/g, '_');
    const a = (song.artist || '未知艺术家').replace(/[\\/:*?"<>|]/g, '_');
    if (s.naming === 'artist-title') return `${a} - ${t}`;
    if (s.naming === 'title') return t;
    return `${t} - ${a}`;
  }

  /* ---------------- 下载任务（原型模拟；正式版接 RN 下载器/服务器直链） ---------------- */
  let tasks = [
    { id: 'd1', kind: 'vod', title: '明日乐园 · 第03集 夜航', sub: '光速资源 · 720P MP4', progress: 72, speed: '1.8 MB/s', status: 'ing', size: '128 MB' },
    { id: 'd2', kind: 'music', title: '绿色 · 陈雪凝', sub: 'FLAC 无损' + (dlSettings.lyrics ? ' · 含歌词' : ''), progress: 46, speed: '820 KB/s', status: 'ing', size: '28 MB' },
    { id: 'd3', kind: 'book', title: '史上最强炼气期 · 第1284章', sub: 'TXT · 3.2 MB', progress: 100, speed: '', status: 'done', size: '3.2 MB' },
    { id: 'd4', kind: 'music', title: '晴天 · 周杰伦', sub: '320K MP3 · 10.4 MB', progress: 100, speed: '', status: 'done', size: '10.4 MB' },
  ];
  let dlTab = 'ing';
  let dlSeq = 100;
  function ingCount() { return tasks.filter(t => t.status === 'ing').length; }
  function updateDlPill() {
    const pill = $('#dlPill');
    if (pill) pill.textContent = ingCount() ? `${ingCount()} 进行中` : '查看';
  }
  function addDownload(songOrTitle, kind) {
    const isSong = typeof songOrTitle === 'object';
    const title = isSong ? `${songOrTitle.title} · ${songOrTitle.artist}` : songOrTitle;
    const q = dlSettings.quality === '无损' ? 'FLAC 无损' : dlSettings.quality === '较高' ? '320K MP3' : '128K AAC';
    const t = {
      id: 'd' + (++dlSeq), kind: kind || (isSong ? 'music' : 'vod'),
      title, sub: isSong ? `${q}${dlSettings.lyrics ? ' · 含歌词' : ''}` : '服务器解析直链 · 720P',
      progress: 0, speed: '0 KB/s', status: 'ing', size: '—',
    };
    tasks.unshift(t);
    updateDlPill();
    return t;
  }
  // 模拟下载推进
  setInterval(() => {
    let changed = false, finished = [];
    tasks.forEach(t => {
      if (t.status !== 'ing') return;
      t.progress = Math.min(100, t.progress + Math.random() * 3.2 + 0.6);
      t.speed = (0.5 + Math.random() * 2.4).toFixed(1) + ' MB/s';
      changed = true;
      if (t.progress >= 100) { t.progress = 100; t.status = 'done'; t.speed = ''; finished.push(t); }
    });
    if (changed) paintDlBars();
    finished.forEach(t => { toast(`下载完成：${t.title.slice(0, 18)}`, 'i-check'); });
    if (finished.length) { updateDlPill(); if ($('#ov-downloads')) renderDownloads(dlTab, true); }
  }, 1000);

  /* ============================================================
     歌单中心
     ============================================================ */
  function plCardHTML(p) {
    return `
      <button class="pl-card" data-act="pl-open" data-id="${esc(p.id)}">
        <span class="pl-cover">
          <img src="${plCover(p)}" alt="${esc(p.name)}"/>
          <span class="pl-count">${icon('i-note')}${plCount(p)}</span>
          <span class="pl-play" data-act="pl-play-all" data-id="${esc(p.id)}">${icon('i-play')}</span>
        </span>
        <h3>${esc(p.name)}</h3>
        <p>${esc(p.owner)} · ${esc(p.desc || '')}</p>
      </button>`;
  }

  function openPlaylists(tab) {
    const mine = allPlaylists().filter(p => MINE_IDS.includes(p.id) || p.custom);
    const square = PLAYLISTS.filter(p => !MINE_IDS.includes(p.id));
    const active = tab === 'square' ? 'square' : 'mine';
    openOverlay('ov-playlists', `
      <div class="ov-feature">
        <div class="ov-feature-top">
          <button class="ov-icon-btn" data-act="close-overlay" aria-label="返回">${icon('i-back')}</button>
          <h2>音乐歌单</h2>
          <button class="btn btn-primary btn-sm" data-act="pl-create" style="height:36px">${icon('i-spark')}新建</button>
        </div>
        <div class="ov-feature-body">
          <div class="seg-tabs">
            <button class="seg-tab ${active === 'mine' ? 'is-active' : ''}" data-act="pl-tab" data-tab="mine">我的歌单 <span class="n">${mine.length}</span></button>
            <button class="seg-tab ${active === 'square' ? 'is-active' : ''}" data-act="pl-tab" data-tab="square">歌单广场 <span class="n">${square.length}</span></button>
          </div>
          <div class="pl-grid">
            ${active === 'mine' ? `<button class="pl-create-card" data-act="pl-create"><span class="plus">${icon('i-spark')}</span>新建歌单</button>` : ''}
            ${(active === 'mine' ? mine : square).map(plCardHTML).join('')}
          </div>
          <p class="dl-path-hint" style="margin-top:18px">歌单与「加入歌单」为原型交互，计数保存在本机浏览器；正式版由服务器账号同步（MusicFree/LX 歌单接口）。</p>
        </div>
      </div>`);
  }

  /* ---------------- 新建歌单小弹窗 ---------------- */
  function openCreatePl() {
    const mask = document.createElement('div');
    mask.className = 'mini-modal-mask';
    mask.innerHTML = `
      <div class="mini-modal" role="dialog" aria-label="新建歌单">
        <h3>新建歌单</h3>
        <input id="plNameInput" maxlength="20" placeholder="给歌单起个名字，如：通勤摇滚" />
        <div class="mm-actions">
          <button class="btn btn-ghost" id="plCancel">取消</button>
          <button class="btn btn-primary" id="plConfirm">创建</button>
        </div>
      </div>`;
    $('#overlayRoot').appendChild(mask);
    requestAnimationFrame(() => mask.classList.add('is-show'));
    const input = $('#plNameInput', mask);
    setTimeout(() => input.focus(), 120);
    function close() { mask.classList.remove('is-show'); setTimeout(() => mask.remove(), 220); }
    $('#plCancel', mask).onclick = close;
    mask.addEventListener('click', e => { if (e.target === mask) close(); });
    function confirm() {
      const name = (input.value || '').trim() || '未命名歌单';
      const id = 'pl-custom-' + Date.now();
      plStore.custom.push({ id, name, count: 0 });
      plStore.counts[id] = 0;
      savePl(); close();
      toast(`歌单「${name}」已创建`, 'i-check', 'book');
      openPlaylists('mine');
    }
    $('#plConfirm', mask).onclick = confirm;
    input.addEventListener('keydown', e => { if (e.key === 'Enter') confirm(); });
  }

  /* ---------------- 歌单详情 ---------------- */
  function openPlDetail(id) {
    const p = plById(id);
    const fav = plStore.favs.includes(id);
    const songs = ALL_SONGS;
    openOverlay('ov-pl-detail', `
      <div class="ov-feature">
        <div class="ov-feature-top">
          <button class="ov-icon-btn" data-act="open-playlists" aria-label="返回歌单">${icon('i-back')}</button>
          <h2>歌单详情</h2>
          <button class="ov-icon-btn" data-act="toast" data-msg="歌单链接已复制（骨架）" data-ic="i-list">${icon('i-list')}</button>
        </div>
        <div class="ov-feature-body">
          <div class="pl-detail-head">
            <span class="pd-cover"><img src="${plCover(p)}" alt="${esc(p.name)}"/></span>
            <span class="pd-info">
              <span class="pd-kicker">${p.custom ? 'MY PLAYLIST' : 'OFFICIAL PLAYLIST'}</span>
              <h2>${esc(p.name)}</h2>
              <span class="pd-meta">${esc(p.owner)} · ${plCount(p)} 首<br/>${esc(p.desc || '')}</span>
              <span class="pd-actions">
                <button class="btn btn-primary" data-act="pl-play-all" data-id="${esc(p.id)}">${icon('i-play')}播放全部</button>
                <button class="btn btn-ghost pd-fav ${fav ? 'is-fav' : ''}" data-act="pl-fav" data-id="${esc(p.id)}">${icon('i-heart')}${fav ? '已收藏' : '收藏'}</button>
              </span>
            </span>
          </div>
          <div class="seg-tabs" style="padding-bottom:8px">
            <span class="seg-tab is-active">歌曲 ${songs.length}</span>
            <span class="seg-tab">简介</span>
            <span class="seg-tab">评论</span>
          </div>
          <div>
            ${songs.map((s, i) => `
              <div class="pl-song-row" data-act="play-track" data-idx="${i}">
                <span class="ps-index">${String(i + 1).padStart(2, '0')}</span>
                <span class="ps-cover"><img loading="lazy" src="${artURI(s.title, 'pls' + i, 'MUSIC')}" alt="${esc(s.title)}"/></span>
                <span class="ps-main"><b>${esc(s.title)}</b><small>${esc(s.artist)} · ${esc(s.badge || '统一音源')} · ${esc(s.dur || '')}</small></span>
                <span class="ps-actions">
                  <button class="ps-icon add" data-act="pl-add-track" data-idx="${i}" aria-label="添加到歌单">${icon('i-list')}</button>
                  <button class="ps-icon dl" data-act="dl-song" data-idx="${i}" aria-label="下载">${icon('i-download')}</button>
                </span>
              </div>`).join('')}
          </div>
        </div>
      </div>`);
  }

  /* ---------------- 单曲 → 添加到歌单 操作表 ---------------- */
  function openAddToSheet(trackIdx) {
    const s = ALL_SONGS[Number(trackIdx)] || (D.tracks || [])[Number(trackIdx)];
    if (!s) return;
    const items = allPlaylists().slice(0, 8).map(p => ({ id: p.id, name: p.name, sub: `${plCount(p)} 首 · ${p.owner}`, tone: 'book' }));
    openSheet({
      title: '添加到歌单', sub: s.title, items, selected: 'pl-like',
      onPick: it => {
        plStore.counts[it.id] = (plStore.counts[it.id] != null ? plStore.counts[it.id] : plById(it.id).count) + 1;
        savePl();
        toast(`已把「${s.title}」加入 ${it.name}`, 'i-check', 'book');
      },
    });
  }

  /* ============================================================
     下载中心
     ============================================================ */
  function taskCover(t) {
    if (t.kind === 'music') return artURI(t.title.split(' · ')[0], t.id, 'MUSIC');
    if (t.kind === 'book') return artURI(t.title.split(' · ')[0], t.id, 'BOOK');
    return artURI('明日乐园', t.id, 'BACKDROP');
  }
  function taskRowHTML(t) {
    return `
      <div class="dl-task" data-id="${t.id}">
        <span class="dl-cover"><img loading="lazy" src="${taskCover(t)}" alt=""/><span class="dl-type">${t.kind === 'music' ? 'AUDIO' : t.kind === 'book' ? 'TXT' : 'VIDEO'}</span></span>
        <span class="dl-main">
          <b>${esc(t.title)}</b>
          <span class="dl-meta"><span class="tag-q">${esc((t.sub || '').split(' · ')[0])}</span><span>${esc(t.size)}</span></span>
          <span class="dl-progress ${t.status === 'done' ? 'is-done' : ''}"><i id="dl-bar-${t.id}" style="width:${t.progress}%"></i></span>
          <span class="dl-foot">
            <span class="dl-pct ${t.status === 'done' ? 'is-done' : ''}" id="dl-pct-${t.id}">${t.status === 'done' ? '已完成' : Math.floor(t.progress) + '%'}</span>
            <span class="dl-speed" id="dl-speed-${t.id}">${t.status === 'ing' ? esc(t.speed) : ''}</span>
          </span>
        </span>
        <span class="dl-actions">
          ${t.status === 'ing'
            ? `<button class="dl-icon pause" data-act="dl-pause" data-id="${t.id}" aria-label="暂停">${icon('i-pause')}</button>`
            : t.status === 'pause'
              ? `<button class="dl-icon pause" data-act="dl-resume" data-id="${t.id}" aria-label="继续">${icon('i-play')}</button>`
              : `<span class="dl-done-badge">${icon('i-check')}完成</span>`}
          <button class="dl-icon del" data-act="dl-cancel" data-id="${t.id}" aria-label="删除">${icon('i-close')}</button>
        </span>
      </div>`;
  }

  function settingsHTML() {
    const qs = ['标准', '较高', '无损'];
    return `
      <div class="dl-setting-group">
        <div class="dl-setting-title">音质 / 画质</div>
        <div class="dl-set-row">
          <span class="dsr-txt"><b>音乐下载音质</b><small>无损为 FLAC，需音源支持（实测 7 个 LX / 17 个 MusicFree 插件可用）</small></span>
          <span class="seg-mini" data-set="quality">
            ${qs.map(q => `<button class="${dlSettings.quality === q ? 'is-active' : ''}" data-act="dl-set-quality" data-q="${q}">${q}</button>`).join('')}
          </span>
        </div>
        <div class="dl-set-row">
          <span class="dsr-txt"><b>仅 Wi-Fi 下载</b><small>移动网络下暂停下载任务</small></span>
          <button class="switch ${dlSettings.wifiOnly ? 'is-on' : ''}" data-act="dl-toggle" data-key="wifiOnly" role="switch" aria-checked="${dlSettings.wifiOnly}"><i></i></button>
        </div>
        <div class="dl-set-row">
          <span class="dsr-txt"><b>同时下载歌词</b><small>保存 .lrc 与封面到同名文件</small></span>
          <button class="switch ${dlSettings.lyrics ? 'is-on' : ''}" data-act="dl-toggle" data-key="lyrics" role="switch" aria-checked="${dlSettings.lyrics}"><i></i></button>
        </div>
        <div class="dl-set-row">
          <span class="dsr-txt"><b>同时任务数</b><small>服务器解析并发上限（原型仅记录）</small></span>
          <span class="seg-mini" data-set="concurrent">
            ${[1, 2, 3].map(n => `<button class="${dlSettings.concurrent === n ? 'is-active' : ''}" data-act="dl-set-concurrent" data-n="${n}">${n}</button>`).join('')}
          </span>
        </div>
      </div>
      <div class="dl-setting-group">
        <div class="dl-setting-title">文件命名方式</div>
        ${[
          ['title-artist', '歌曲名 - 艺术家', '绿色 - 陈雪凝'],
          ['artist-title', '艺术家 - 歌曲名', '陈雪凝 - 绿色'],
          ['title', '仅歌曲名', '绿色'],
        ].map(([v, label, demo]) => `
          <div class="radio-line ${dlSettings.naming === v ? 'is-active' : ''}" data-act="dl-naming" data-v="${v}">
            <span class="radio-dot"><i></i></span><span>${label}</span>
            <span class="dl-path-hint" style="margin:0 0 0 auto">${demo}</span>
          </div>`).join('')}
        <p class="dl-path-hint">保存位置由正式 APK 的系统下载器 / App 专属目录决定（Android：Download/悦动三界 或 Android/data/包名/files）；浏览器原型不提供任意目录选择，命名规则通过纯函数 fileName(song, settings) 统一生效。</p>
      </div>`;
  }

  function openDownloads(tab) {
    dlTab = tab || dlTab;
    openOverlay('ov-downloads', `
      <div class="ov-feature">
        <div class="ov-feature-top">
          <button class="ov-icon-btn" data-act="close-overlay" aria-label="返回">${icon('i-back')}</button>
          <h2>下载中心</h2>
          <button class="ov-icon-btn" data-act="dl-tab" data-tab="set" aria-label="下载设置">${icon('i-sliders')}</button>
        </div>
        <div class="ov-feature-body" id="dlBodyWrap">
          <div class="seg-tabs">
            <button class="seg-tab ${dlTab === 'ing' ? 'is-active' : ''}" data-act="dl-tab" data-tab="ing">下载中 <span class="n">${ingCount()}</span></button>
            <button class="seg-tab ${dlTab === 'done' ? 'is-active' : ''}" data-act="dl-tab" data-tab="done">已完成 <span class="n">${tasks.filter(t => t.status === 'done').length}</span></button>
            <button class="seg-tab ${dlTab === 'set' ? 'is-active' : ''}" data-act="dl-tab" data-tab="set">下载设置</button>
          </div>
          <div id="dlBody">${dlBodyHTML()}</div>
        </div>
      </div>`);
  }
  function dlBodyHTML() {
    if (dlTab === 'set') return settingsHTML();
    const list = tasks.filter(t => dlTab === 'ing' ? t.status !== 'done' : t.status === 'done');
    if (!list.length) {
      return `<div class="dl-empty">${icon('i-download')}<b>${dlTab === 'ing' ? '没有进行中的下载' : '还没有已完成内容'}</b><p>在歌曲 / 影视 / 书源详情点下载，<br/>任务会出现在这里（原型为模拟进度）。</p></div>`;
    }
    return list.map(taskRowHTML).join('');
  }
  function renderDownloads(tab, keepTab) {
    if (tab) dlTab = tab;
    const body = $('#dlBody');
    if (body) body.innerHTML = dlBodyHTML();
    // 同步分段高亮
    document.querySelectorAll('#ov-downloads .seg-tab').forEach(b => b.classList.toggle('is-active', b.dataset.tab === dlTab));
  }
  function paintDlBars() {
    tasks.forEach(t => {
      const bar = $('#dl-bar-' + t.id), pct = $('#dl-pct-' + t.id), sp = $('#dl-speed-' + t.id);
      if (bar) bar.style.width = t.progress + '%';
      if (pct && t.status === 'ing') pct.textContent = Math.floor(t.progress) + '%';
      if (sp && t.status === 'ing') sp.textContent = t.speed;
    });
  }

  /* ============================================================
     播放历史
     ============================================================ */
  function openHistory(tab) {
    const t = tab || 'all';
    const groups = [];
    if (t === 'all' || t === 'vod') groups.push({
      label: '影视 / 直播', items: (D.continueWatching || []).map((w, i) => ({
        type: 'vod', idx: i, title: w.title, sub: `${w.ep} · 看到 ${w.progress}%`, time: i === 0 ? '刚刚' : '昨天', cover: w.cover, bar: w.progress,
      })),
    });
    if (t === 'all' || t === 'music') groups.push({
      label: '音乐', items: (D.tracks || []).slice(0, 5).map((s, i) => ({
        type: 'music', idx: i, title: s.title, sub: `${s.artist} · ${s.badge}`, time: i === 0 ? '17:10' : `周${'一二三四五'[i % 5]}`, cover: s.cover, bar: i === 0 ? 82 : 0,
      })),
    });
    if (t === 'all' || t === 'book') groups.push({
      label: '书斋', items: (D.books || []).slice(0, 4).map((b, i) => ({
        type: 'book', idx: i, title: b.title, sub: `${b.chapter} · 读至 ${b.progress}%`, time: i === 0 ? '今天' : '本周', cover: b.cover, bar: b.progress,
      })),
    });
    openOverlay('ov-history', `
      <div class="ov-feature">
        <div class="ov-feature-top">
          <button class="ov-icon-btn" data-act="close-overlay">${icon('i-back')}</button>
          <h2>播放 / 阅读历史</h2>
          <button class="ov-icon-btn" data-act="toast" data-msg="历史记录已清空（骨架）" data-ic="i-close">${icon('i-close')}</button>
        </div>
        <div class="ov-feature-body">
          <div class="seg-tabs">
            ${[['all', '全部'], ['vod', '影视'], ['music', '音乐'], ['book', '书斋']].map(([v, l]) =>
              `<button class="seg-tab ${t === v ? 'is-active' : ''}" data-act="hist-tab" data-tab="${v}">${l}</button>`).join('')}
          </div>
          ${groups.map(g => `
            <div class="hist-group-label">${g.label}</div>
            ${g.items.map(it => `
              <div class="hist-row" data-act="hist-open" data-type="${it.type}" data-idx="${it.idx}">
                <span class="hist-cover"><img loading="lazy" src="${it.cover}" alt=""/></span>
                <span class="hist-main">
                  <b>${esc(it.title)}</b><small>${esc(it.sub)}</small>
                  ${it.bar ? `<span class="hist-bar"><i style="width:${it.bar}%"></i></span>` : ''}
                </span>
                <span class="hist-time">${esc(it.time)}</span>
              </div>`).join('')}
          `).join('')}
        </div>
      </div>`);
  }

  /* ============================================================
     入口注入（现有视图只渲染一次，直接注入即可）
     ============================================================ */
  // 1) 听音页：我的歌单横轨（插在 music-hero 之后、曲目列表之前）
  const musicView = document.querySelector('.view[data-view="music"]');
  if (musicView && !musicView.querySelector('.pl-section')) {
    const hero = $('.music-hero', musicView);
    const railCards = MINE_IDS.slice(0, 6).map(id => plCardHTML(plById(id))).join('');
    hero.insertAdjacentHTML('afterend', `
      <section class="pl-section">
        <div class="sec-head"><h2 style="--accent:var(--music)">我的歌单</h2>
          <button class="more" data-act="open-playlists">全部${icon('i-chev-r')}</button>
        </div>
        <div class="rail">${railCards}</div>
      </section>`);
    // 2) 听音页每首曲目行内加“加入歌单”
    musicView.querySelectorAll('.track-row').forEach(row => {
      const side = $('.track-side', row);
      const idx = row.dataset.idx;
      if (side && !$('.track-add', side)) side.insertAdjacentHTML('beforeend', `<button class="track-add" data-act="pl-add-track" data-idx="${idx}" aria-label="添加到歌单">${icon('i-list')}</button>`);
    });
  }

  // 3) 我的页：功能组（下载中心 / 历史 / 歌单）
  const meView = document.querySelector('.view[data-view="me"]');
  if (meView && !$('.yd-feature-group', meView)) {
    const pad = $('.view-pad-bottom', meView);
    const group = document.createElement('div');
    group.className = 'me-group yd-feature-group';
    group.innerHTML = `
      <button class="me-row" data-act="open-downloads">
        <span class="mr-ic" style="color:var(--brand)">${icon('i-download')}</span>
        <span><b>下载中心</b><small>影视 / 音乐 / 小说缓存与下载设置</small></span>
        <span class="mr-right"><span class="pill-num" id="dlPill">${ingCount()} 进行中</span>${icon('i-chev-r')}</span>
      </button>
      <button class="me-row" data-act="open-history">
        <span class="mr-ic">${icon('i-clock')}</span>
        <span><b>播放 / 阅读历史</b><small>跨影视、音乐、书斋的继续内容</small></span>
        <span class="mr-right">${icon('i-chev-r')}</span>
      </button>
      <button class="me-row" data-act="open-playlists">
        <span class="mr-ic" style="color:var(--book)">${icon('i-note')}</span>
        <span><b>我的歌单</b><small>创建、收藏、添加歌曲与下载</small></span>
        <span class="mr-right"><span class="pill-num">${allPlaylists().length} 个</span>${icon('i-chev-r')}</span>
      </button>`;
    meView.insertBefore(group, pad);
  }

  // 4) 覆盖层动态注入：搜索结果曲目加“加入歌单”；全屏播放器加“下载”
  const mo = new MutationObserver(muts => {
    muts.forEach(m => m.addedNodes.forEach(node => {
      if (node.nodeType !== 1) return;
      if (node.id === 'ov-music') {
        const row = $('.mf-bottom-row', node);
        if (row && !$('.mf-dl', row)) row.insertAdjacentHTML('beforeend', `<button class="mf-dl" data-act="dl-current">${icon('i-download')}下载</button>`);
      }
      if (node.id === 'ov-search') {
        node.querySelectorAll('.track-row .track-side').forEach(side => {
          const r = side.closest('.track-row');
          if (r && !$('.track-add', side)) side.insertAdjacentHTML('beforeend', `<button class="track-add" data-act="pl-add-track" data-idx="${r.dataset.idx}" aria-label="添加到歌单">${icon('i-list')}</button>`);
        });
      }
    }));
  });
  mo.observe(document.getElementById('overlayRoot'), { childList: true });

  /* ---------------- 事件委托 ---------------- */
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const act = el.dataset.act;
    try {
      switch (act) {
        case 'open-playlists': openPlaylists('mine'); break;
        case 'pl-tab': openPlaylists(el.dataset.tab); break;
        case 'pl-create': openCreatePl(); break;
        case 'pl-open': openPlDetail(el.dataset.id); break;
        case 'pl-fav': {
          const id = el.dataset.id;
          const i = plStore.favs.indexOf(id);
          if (i >= 0) plStore.favs.splice(i, 1); else plStore.favs.push(id);
          savePl();
          el.classList.toggle('is-fav');
          el.innerHTML = `${icon('i-heart')}${plStore.favs.includes(id) ? '已收藏' : '收藏'}`;
          toast(plStore.favs.includes(id) ? '已收藏歌单' : '已取消收藏', 'i-heart', 'book');
          break;
        }
        case 'pl-play-all': {
          e.stopPropagation();
          Y.playTrack(0);
          toast(`开始播放歌单：${plById(el.dataset.id).name}`, 'i-note');
          break;
        }
        case 'pl-add-track': e.stopPropagation(); openAddToSheet(el.dataset.idx); break;
        case 'open-downloads': openDownloads('ing'); break;
        case 'dl-tab': renderDownloads(el.dataset.tab); break;
        case 'dl-pause': {
          const t = tasks.find(x => x.id === el.dataset.id);
          if (t) { t.status = 'pause'; t.speed = '已暂停'; renderDownloads('ing'); }
          break;
        }
        case 'dl-resume': {
          const t = tasks.find(x => x.id === el.dataset.id);
          if (t) { t.status = 'ing'; t.speed = (0.6 + Math.random() * 2).toFixed(1) + ' MB/s'; renderDownloads('ing'); }
          break;
        }
        case 'dl-cancel': {
          const i = tasks.findIndex(x => x.id === el.dataset.id);
          if (i >= 0) tasks.splice(i, 1);
          updateDlPill(); renderDownloads(dlTab, true);
          toast('任务已删除', 'i-close');
          break;
        }
        case 'dl-current': {
          const s = Y.state.track || (D.tracks || [])[0];
          const t = addDownload(s, 'music');
          toast(`已加入下载：${fileName(s, dlSettings)}.flac`, 'i-download');
          updateDlPill();
          break;
        }
        case 'dl-song': {
          const s = ALL_SONGS[Number(el.dataset.idx)];
          addDownload(s, 'music');
          toast(`已加入下载：${fileName(s, dlSettings)}`, 'i-download');
          break;
        }
        case 'dl-set-quality': dlSettings.quality = el.dataset.q; saveSettings(); renderDownloads('set'); break;
        case 'dl-set-concurrent': dlSettings.concurrent = Number(el.dataset.n); saveSettings(); renderDownloads('set'); break;
        case 'dl-toggle': {
          const key = el.dataset.key;
          dlSettings[key] = !dlSettings[key];
          saveSettings();
          el.classList.toggle('is-on', dlSettings[key]);
          el.setAttribute('aria-checked', String(dlSettings[key]));
          toast(`${key === 'wifiOnly' ? '仅 Wi-Fi 下载' : '下载歌词'}：${dlSettings[key] ? '开' : '关'}`, 'i-check');
          break;
        }
        case 'dl-naming': dlSettings.naming = el.dataset.v; saveSettings(); renderDownloads('set'); break;
        case 'open-history': openHistory('all'); break;
        case 'hist-tab': openHistory(el.dataset.tab); break;
        case 'hist-open': {
          const { type, idx } = el.dataset;
          const ov = el.closest('.overlay');
          if (ov) closeOverlay(ov.querySelector('[data-act="close-overlay"]') || el);
          setTimeout(() => {
            if (type === 'vod') Y.openVodDetail(idx === '0' ? 'hero' : Number(idx));
            else if (type === 'music') Y.playTrack(Number(idx));
            else if (type === 'book') Y.openReader(Number(idx));
          }, 220);
          break;
        }
        default: break;
      }
    } catch (err) { console.error('feature action error', act, err); }
  });
})();
