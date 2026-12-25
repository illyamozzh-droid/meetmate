// ==UserScript==
// @name         Masya (Meet/Zoom)
// @namespace    https://github.com/illyamozzh-droid/meetmate
// @version      5.4.0
// @description  Моніторинг українських субтитрів Google Meet, пошук тригерів, сповіщення в Telegram з Gemini та розумний автовихід.
// @match        https://meet.google.com/*
// @match        https://app.zoom.us/*
// @match        https://*.zoom.us/myhome*
// @match        https://*.zoom.us/wc/*
// @match        https://*.zoom.us/j/*
// @match        https://*.zoom.us/s/*
// @match        https://*.zoom.us/meeting/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      api.telegram.org
// @connect      generativelanguage.googleapis.com
// @connect      openrouter.ai
// @connect      api.groq.com
// @connect      meetmate-relay.illyamozzh.workers.dev
// @updateURL    https://raw.githubusercontent.com/illyamozzh-droid/meetmate/main/meetmate.user.js
// @downloadURL  https://raw.githubusercontent.com/illyamozzh-droid/meetmate/main/meetmate.user.js
// ==/UserScript==

(() => {
  'use strict';
  const IS_ZOOM = /(?:^|\.)zoom\.us$/i.test(location.hostname || '');
  function compareSemverLite(a, b) {
    const pa = String(a || '').split('.').map(n => parseInt(n, 10) || 0);
    const pb = String(b || '').split('.').map(n => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const da = pa[i] || 0;
      const db = pb[i] || 0;
      if (da > db) return 1;
      if (da < db) return -1;
    }
    return 0;
  }

  function checkSilentUpdateBadge(footerEl) {
    if (!footerEl || STATE._silentUpdateChecked || typeof GM_xmlhttpRequest !== 'function') return;
    STATE._silentUpdateChecked = true;
    GM_xmlhttpRequest({
      method: 'GET',
      url: 'https://meetmate-relay.illyamozzh.workers.dev/api/version',
      timeout: 6000,
      onload: (res) => {
        try {
          if (!res || res.status !== 200) return;
          const data = JSON.parse(res.responseText || '{}');
          if (!data.ok || !data.version) return;
          if (compareSemverLite(data.version, APP_VERSION) > 0 && !footerEl.querySelector('.mm-silent-upd')) {
            const link = document.createElement('a');
            link.className = 'mm-silent-upd';
            link.href = data.installUrl || 'https://meetmate-relay.illyamozzh.workers.dev/install/meetmate.user.js';
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = ` · ↑ v${data.version}`;
            link.title = `Доступна нова версія MeetMate v${data.version} (натисни для оновлення в 1 клік)`;
            link.style.cssText = 'color:#6ee7b7;text-decoration:none;font-weight:700;cursor:pointer;';
            footerEl.appendChild(link);
          }
        } catch (_) {}
      }
    });
  }

    let _mmEcoWorker = null;
  let _mmEcoWakeLock = null;
  let _mmEcoAudioCtx = null;

  function applyEcoMode(enabled) {
    const on = Boolean(enabled);
    CONFIG.ECO_MODE = on;
    try {
      const root = STATE.shadowRoot || document.documentElement;
      const host = document.getElementById('meet-ua-helper-host');
      if (host) host.classList.toggle('mm-eco-mode', on);
      document.documentElement.classList.toggle('mm-eco-mode', on);
      if (STATE.panel) {
        STATE.panel.style.backdropFilter = on ? 'none' : '';
        STATE.panel.style.webkitBackdropFilter = on ? 'none' : '';
      }
      const anim = document.getElementById('meetmate-corner-anim');
      if (anim) anim.style.display = on ? 'none' : '';
      try { if (typeof setMasyaMood === 'function') setMasyaMood(on ? 'eco' : 'idle', 0); } catch (_) {}
      const pet = document.getElementById('meetmate-chip-pet');
      if (pet) pet.style.animation = on ? 'none' : '';
      const btn = STATE.ecoBtn;
      if (btn) {
        btn.textContent = on ? '⚡ Еко: ВКЛ' : '⚡ Еко';
        btn.style.background = on ? 'rgba(16,185,129,0.28)' : '';
        btn.style.borderColor = on ? '#10b981' : '';
        btn.style.color = on ? '#6ee7b7' : '';
      }
      if (on) {
        if (!_mmEcoWorker && typeof Worker === 'function' && typeof Blob === 'function') {
          const blob = new Blob(['setInterval(() => postMessage(Date.now()), 15000);'], { type: 'text/javascript' });
          _mmEcoWorker = new Worker(URL.createObjectURL(blob));
          _mmEcoWorker.onmessage = () => {
            try { if (typeof discoverMeetElements === 'function' && document.hidden) discoverMeetElements(); } catch (_) {}
          };
        }
        if (navigator.wakeLock && !_mmEcoWakeLock) {
          navigator.wakeLock.request('screen').then(wl => { _mmEcoWakeLock = wl; }).catch(() => {});
        }
        if (!_mmEcoAudioCtx && (window.AudioContext || window.webkitAudioContext)) {
          try {
            const AC = window.AudioContext || window.webkitAudioContext;
            _mmEcoAudioCtx = new AC();
            const osc = _mmEcoAudioCtx.createOscillator();
            const gain = _mmEcoAudioCtx.createGain();
            gain.gain.value = 0.0001;
            osc.connect(gain);
            gain.connect(_mmEcoAudioCtx.destination);
            osc.start();
          } catch (_) {}
        }
      } else {
        if (_mmEcoWorker) { try { _mmEcoWorker.terminate(); } catch (_) {} _mmEcoWorker = null; }
        if (_mmEcoWakeLock) { try { _mmEcoWakeLock.release(); } catch (_) {} _mmEcoWakeLock = null; }
        if (_mmEcoAudioCtx) { try { _mmEcoAudioCtx.close(); } catch (_) {} _mmEcoAudioCtx = null; }
      }
    } catch (_) {}
  }

  function isWithinSchoolWindow(now = new Date()) {
    if (!CONFIG.SCHEDULE_ENABLED || !Array.isArray(CONFIG.LESSON_SCHEDULE) || !CONFIG.LESSON_SCHEDULE.length) return true;
    const day = now.getDay() === 0 ? 7 : now.getDay();
    const weekType = (typeof getCurrentWeekType === 'function') ? getCurrentWeekType(now) : 'A';
    const curMin = now.getHours() * 60 + now.getMinutes();
    return CONFIG.LESSON_SCHEDULE.some(item => {
      if (!item || typeof lessonMatchesDayAndWeek !== 'function') return false;
      if (!lessonMatchesDayAndWeek(item, day, weekType)) return false;
      const start = timeToMinutes(item.start);
      const end = timeToMinutes(item.end);
      if (!Number.isFinite(start)) return false;
      const endOk = Number.isFinite(end) ? end : start + 45;
      return curMin >= start - 3 && curMin <= endOk + 5;
    });
  }

  function updateQuietModeState() {
    if (!CONFIG.QUIET_OUTSIDE_LESSONS) return;
    if (!CONFIG.SCHEDULE_ENABLED || !Array.isArray(CONFIG.LESSON_SCHEDULE) || !CONFIG.LESSON_SCHEDULE.length) return;
    const quiet = !isInActiveCall() && !isWithinSchoolWindow();
    const pet = document.getElementById('meetmate-chip-pet');
    if (pet) pet.style.visibility = quiet ? 'hidden' : '';
    if (STATE.panel && !STATE._userExpandedInQuiet) {
      STATE.panel.style.opacity = quiet ? '0.92' : '';
    }
  }

  async function syncSkippedLessonsFromCloud() {
    if (typeof isCloudMode !== 'function' || !isCloudMode()) return;
    const now = NOW();
    if (STATE._lastSkipSyncAt && now - STATE._lastSkipSyncAt < 60 * 1000) return;
    STATE._lastSkipSyncAt = now;
    try {
      const res = await cloudPost('/api/getSkippedLessons', {}, 7000);
      if (res && res.ok && Array.isArray(res.skipped)) {
        for (const k of res.skipped) {
          if (typeof k === 'string' && k) markScheduleLessonHandled(k);
        }
      }
    } catch (_) {}
  }

    const ISLAND_LAYOUT_KEY = 'meetmate_island_layout_v1';
  const HK_OVERLAY_KEY = 'meetmate_hk_overlay_cfg_v1';

  const ISLAND_BUTTON_DEFS = [
    ['mic', 'Мікро'],
    ['cam', 'Камера'],
    ['leave', 'Вийти'],
    ['chat', 'Чат'],
    ['quick', 'Пульт'],
    ['summary', 'Конспект'],
    ['tg', 'Перевірка TG'],
    ['ai', 'Перевірка ШІ'],
    ['hud', 'HUD'],
    ['eco', '⚡ Еко'],
    ['sim', '🧪 Тест виклику'],
    ['clear', 'Очистити']
  ];

  const ISLAND_PRESETS = {
    '1': {
      mic: 'main', cam: 'main', leave: 'main', chat: 'main', summary: 'main', hud: 'main',
      quick: 'more', tg: 'more', ai: 'more', sim: 'more', eco: 'more', clear: 'more'
    },
    '2': {
      mic: 'hide', cam: 'hide', leave: 'hide', chat: 'hide',
      tg: 'main', ai: 'main', summary: 'main', quick: 'main',
      hud: 'main', eco: 'main', sim: 'main', clear: 'main'
    }
  };

  function loadIslandLayout() {
    try {
      const raw = (typeof GM_getValue === 'function') ? GM_getValue(ISLAND_LAYOUT_KEY, '') : localStorage.getItem(ISLAND_LAYOUT_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && (parsed.mode === '1' || parsed.mode === '2' || parsed.mode === '3')) {
        return { mode: parsed.mode, custom: { ...ISLAND_PRESETS['1'], ...(parsed.custom || {}) } };
      }
    } catch (_) {}
    return { mode: '1', custom: { ...ISLAND_PRESETS['1'] } };
  }

  function saveIslandLayout(cfg) {
    try {
      const serialized = JSON.stringify(cfg);
      if (typeof GM_setValue === 'function') GM_setValue(ISLAND_LAYOUT_KEY, serialized);
      try { localStorage.setItem(ISLAND_LAYOUT_KEY, serialized); } catch (_) {}
    } catch (_) {}
    applyIslandLayout();
  }

  function applyIslandLayout() {
    const map = STATE.islandBtnMap;
    const mainRow = STATE.islandMainRow;
    const moreBtn = STATE.islandMoreBtn;
    const moreRow = STATE.islandMoreRow;
    if (!map || !mainRow) return;
    const cfg = loadIslandLayout();
    const layout = cfg.mode === '3' ? cfg.custom : (ISLAND_PRESETS[cfg.mode] || ISLAND_PRESETS['1']);
    const order = cfg.mode === '1'
      ? ['mic', 'cam', 'leave', 'chat', 'summary', 'hud', 'quick', 'tg', 'ai', 'eco', 'sim', 'clear']
      : ['tg', 'ai', 'summary', 'quick', 'hud', 'eco', 'sim', 'clear', 'mic', 'cam', 'leave', 'chat'];
    const mainNodes = [];
    const moreNodes = [];
    for (const id of order) {
      const btn = map[id];
      if (!btn) continue;
      const place = layout[id] || 'hide';
      if (place === 'main') {
        btn.style.display = '';
        mainNodes.push(btn);
      } else if (place === 'more') {
        btn.style.display = '';
        moreNodes.push(btn);
      } else {
        btn.style.display = 'none';
      }
    }
    if (STATE.whisperBtn) {
      STATE.whisperBtn.style.display = CONFIG.PC_MODE ? '' : 'none';
      if (CONFIG.PC_MODE) mainNodes.push(STATE.whisperBtn);
    }
    if (moreBtn && moreRow) {
      if (moreNodes.length > 0) {
        moreBtn.style.display = '';
        mainNodes.push(moreBtn);
      } else {
        moreBtn.style.display = 'none';
        moreRow.style.display = 'none';
        STATE.islandMoreOpen = false;
      }
      moreRow.replaceChildren(...moreNodes);
    }
    mainRow.replaceChildren(...mainNodes);
  }

  function loadHkOverlayCfg() {
    try {
      const raw = (typeof GM_getValue === 'function') ? GM_getValue(HK_OVERLAY_KEY, '') : localStorage.getItem(HK_OVERLAY_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') {
        return {
          corner: ['tl', 'tr', 'bl', 'br'].includes(parsed.corner) ? parsed.corner : 'tl',
          scale: Math.min(1.6, Math.max(0.6, Number(parsed.scale) || 1)),
          opacity: Math.min(1, Math.max(0.2, Number(parsed.opacity) || 0.88))
        };
      }
    } catch (_) {}
    return { corner: 'tl', scale: 1, opacity: 0.88 };
  }

  function saveHkOverlayCfg(partial) {
    const next = { ...loadHkOverlayCfg(), ...(partial || {}) };
    try {
      const serialized = JSON.stringify(next);
      if (typeof GM_setValue === 'function') GM_setValue(HK_OVERLAY_KEY, serialized);
      try { localStorage.setItem(HK_OVERLAY_KEY, serialized); } catch (_) {}
    } catch (_) {}
    const el = document.getElementById('meetmate-hotkeys-overlay');
    if (el) applyHkOverlayStyle(el, next);
  }

  function applyHkOverlayStyle(el, cfg = loadHkOverlayCfg()) {
    const corner = cfg.corner || 'tl';
    el.style.top = (corner === 'tl' || corner === 'tr') ? '14px' : 'auto';
    el.style.bottom = (corner === 'bl' || corner === 'br') ? '14px' : 'auto';
    el.style.left = (corner === 'tl' || corner === 'bl') ? '14px' : 'auto';
    el.style.right = (corner === 'tr' || corner === 'br') ? '14px' : 'auto';
    el.style.transformOrigin = `${corner.startsWith('t') ? 'top' : 'bottom'} ${corner.endsWith('l') ? 'left' : 'right'}`;
    el.style.transform = `scale(${cfg.scale || 1})`;
    el.style.opacity = String(cfg.opacity ?? 0.88);
  }

  function renderHotkeysOverlayContent(el) {
    const labels = [
      ['hud', 'HUD відповідь'],
      ['explain', 'Пояснити'],
      ['mic', 'Мікрофон'],
      ['cam', 'Камера'],
      ['chat', 'Чат Meet'],
      ['hand', 'Рука'],
      ['captions', 'Субтитри'],
      ['summary', 'Конспект → TG'],
      ['sim', 'Симулятор'],
      ['leave', 'Вийти'],
      ['help', 'Це меню']
    ];
    const title = document.createElement('div');
    title.textContent = '⌨ Гарячі клавіші';
    title.style.cssText = 'font-weight:700;font-size:11px;letter-spacing:.03em;color:#93c5fd;margin-bottom:5px;';
    const list = document.createElement('div');
    list.style.cssText = 'display:grid;grid-template-columns:auto auto;gap:2px 10px;font-size:10.5px;line-height:1.45;';
    for (const [key, desc] of labels) {
      const kEl = document.createElement('span');
      kEl.textContent = (CONFIG.HOTKEYS && CONFIG.HOTKEYS[key]) ? CONFIG.HOTKEYS[key] : '—';
      kEl.style.cssText = 'font-family:monospace;color:#6ee7b7;font-weight:700;';
      const dEl = document.createElement('span');
      dEl.textContent = desc;
      dEl.style.cssText = 'color:#e2e8f0;';
      list.append(kEl, dEl);
    }
    el.replaceChildren(title, list);
  }

  function toggleHotkeysOverlay() {
    let el = document.getElementById('meetmate-hotkeys-overlay');
    if (el) {
      el.remove();
      return;
    }
    el = document.createElement('div');
    el.id = 'meetmate-hotkeys-overlay';
    el.style.cssText = [
      'position:fixed',
      'z-index:2147483645',
      'pointer-events:none',
      'user-select:none',
      'background:rgba(11,16,28,0.92)',
      'border:1px solid rgba(148,163,184,0.28)',
      'border-radius:10px',
      'padding:8px 10px',
      'box-shadow:0 8px 24px rgba(0,0,0,0.45)',
      'color:#e2e8f0',
      'font-family:system-ui,-apple-system,sans-serif',
      'min-width:170px'
    ].join(';');
    renderHotkeysOverlayContent(el);
    applyHkOverlayStyle(el);
    document.body.appendChild(el);
  }

    function mmLang(uk, ru) {
    return CONFIG.APP_LANG === 'ru' ? ru : uk;
  }

  function isAndroidDeviceProfile() {
    if (CONFIG.DEVICE_TYPE === 'android') return true;
    if (CONFIG.DEVICE_TYPE === 'pc') return false;
    return /android/i.test(navigator.userAgent || '');
  }

  function applyDeviceAndLangProfile() {
    const isAndroid = isAndroidDeviceProfile();
    // Hide PC-only features on Android (voice capture & custom cursor), keep wide UI & touch trail!
    if (STATE.whisperBtn) STATE.whisperBtn.style.display = (!isAndroid && CONFIG.PC_MODE) ? '' : 'none';
    if (STATE.pcModeRowEl) STATE.pcModeRowEl.style.display = isAndroid ? 'none' : '';
    try {
      const root = STATE.shadowRoot || document;
      root.querySelectorAll('.mm-pc-cursor-only').forEach(el => {
        el.style.display = isAndroid ? 'none' : '';
      });
    } catch (_) {}

    // Apply UK / RU labels to main island buttons and Settings Hub tabs
    const map = STATE.islandBtnMap;
    if (map) {
      if (map.mic) map.mic.textContent = mmLang('Мікро', 'Микро');
      if (map.cam) map.cam.textContent = mmLang('Камера', 'Камера');
      if (map.leave) map.leave.textContent = mmLang('Вийти', 'Выйти');
      if (map.chat) map.chat.textContent = mmLang('Чат', 'Чат');
      if (map.quick) map.quick.textContent = mmLang('Пульт', 'Пульт');
      if (map.summary) map.summary.textContent = mmLang('Конспект', 'Конспект');
      if (map.tg) map.tg.textContent = mmLang('Перевірка TG', 'Проверка TG');
      if (map.ai) map.ai.textContent = mmLang('Перевірка ШІ', 'Проверка ИИ');
      if (map.eco) map.eco.textContent = CONFIG.ECO_MODE ? mmLang('⚡ Еко: ВКЛ', '⚡ Эко: ВКЛ') : mmLang('⚡ Еко', '⚡ Эко');
      if (map.sim) map.sim.textContent = mmLang('🧪 Тест виклику', '🧪 Тест вызова');
      if (map.clear) map.clear.textContent = mmLang('Очистити', 'Очистить');
    }
    if (STATE.islandMoreBtn) STATE.islandMoreBtn.textContent = STATE.islandMoreOpen ? mmLang('Ще ▴', 'Ещё ▴') : mmLang('Ще ▾', 'Ещё ▾');
    if (STATE.settingsSearchInput) {
      STATE.settingsSearchInput.placeholder = mmLang('🔍 Пошук налаштувань (шрифт, гіф, мік, клавіші…)', '🔍 Поиск настроек (шрифт, гиф, мик, клавиши…)');
    }
    if (STATE.settingsTabBtns) {
      const lbls = {
        general: mmLang('⚡ Основне', '⚡ Основное'),
        look: mmLang('🎨 Вигляд', '🎨 Внешний вид'),
        chip: mmLang('🤖 Чіп і Ігри', '🤖 Чип и Игры'),
        keys: mmLang('⌨ Клавіші', '⌨ Клавиши'),
        sched: mmLang('📅 Розклад', '📅 Расписание'),
        sys: mmLang('🔧 Система', '🔧 Система')
      };
      for (const [k, btn] of Object.entries(STATE.settingsTabBtns)) {
        if (btn && lbls[k]) btn.textContent = lbls[k];
      }
    }
    if (STATE.navTopBtn) STATE.navTopBtn.textContent = mmLang('⬒ Зверху', '⬒ Сверху');
    if (STATE.navSideBtn) STATE.navSideBtn.textContent = mmLang('◧ Зліва', '◧ Слева');
    if (STATE.settingsTitleEl) STATE.settingsTitleEl.textContent = `${mmLang('Налаштування', 'Настройки')} ${CONFIG.APP_NAME || 'MeetMate'} · v${APP_VERSION}`;
  }

    async function compressImageFileForAi(file, maxWidth = 1400, quality = 0.78) {
    const dataUrl = await readFileAsDataUrl(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = reject;
        el.src = dataUrl;
      });
      const w = img.naturalWidth || img.width || 0;
      const h = img.naturalHeight || img.height || 0;
      if (w > 0 && h > 0 && (w > maxWidth || dataUrl.length > 900000)) {
        const scale = w > maxWidth ? maxWidth / w : 1;
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w * scale));
        c.height = Math.max(1, Math.round(h * scale));
        const ctx = c.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, c.width, c.height);
          const out = c.toDataURL('image/jpeg', quality);
          const [, b64] = out.split(',');
          if (b64) return { base64: b64, mimeType: 'image/jpeg' };
        }
      }
    } catch (_) {}
    const [meta, base64] = String(dataUrl || '').split(',');
    const mimeMatch = /data:([^;]+);base64/.exec(meta || '');
    return { base64: base64 || '', mimeType: mimeMatch ? mimeMatch[1] : 'image/jpeg' };
  }

  function normalizePhotoScheduleLines(rawReply) {
    const clean = String(rawReply || '').replace(/```[a-z]*|```/gi, '').trim();
    const dayMap = [
      [/^(?:понед[іе]лок|понедельник|пн\.?)/i, '1'],
      [/^(?:вівторок|вторник|вт\.?)/i, '2'],
      [/^(?:середа|среда|ср\.?)/i, '3'],
      [/^(?:четверг?|чт\.?)/i, '4'],
      [/^(?:п['’]?ятниц[яа]|пятница|пт\.?)/i, '5'],
      [/^(?:субот[аи]|суббота|сб\.?)/i, '6'],
      [/^(?:неділ[яі]|воскресень[ея]|нд\.?|вс\.?)/i, '7']
    ];
    return clean
      .split(/\r?\n/)
      .map(raw => {
        let l = raw.trim().replace(/^[-•*\s]+/, '').replace(/[–—]/g, '-').replace(/(\d{1,2})\.(\d{2})/g, '$1:$2');
        for (const [re, num] of dayMap) {
          if (re.test(l)) { l = l.replace(re, num); break; }
        }
        // Normalize Cyrillic week letters after day number: 3А -> 3A, 3Б/3В -> 3B
        l = l.replace(/^([1-7])\s*А(?=\s)/i, '$1A').replace(/^([1-7])\s*[БВ](?=\s)/i, '$1B');
        return l.trim();
      })
      .filter(line => /^[1-7]\s*[AB]?\s+\d{1,2}:\d{2}/i.test(line));
  }

    function findSubjectLink(map, subj) {
    if (!map || !map.size || !subj) return '';
    const norm = s => String(s || '').toLocaleLowerCase('uk-UA').replace(/[^a-zа-яіїєґ0-9]+/g, ' ').trim();
    const target = norm(subj);
    if (!target) return '';
    const tWords = target.split(' ').filter(w => w.length >= 2);
    const aliases = [
      ['англ', 'english'],
      ['укр літ', 'українська література'],
      ['укр мова', 'українська мова'],
      ['заруб', 'зарубіжна'],
      ['фізк', 'фізична'],
      ['муз', 'музичне'],
      ['образотв', 'образотворче'],
      ['з б д', 'збд'],
      ['збд', 'географія'],
      ['культ добр', 'кд'],
      ['пізнаєм', 'пізнаємо'],
      ['громад', 'громадянська'],
      ['др і театр', 'драматургія']
    ];
    let bestUrl = '';
    let bestScore = 0;
    for (const [k, url] of map.entries()) {
      const kn = norm(k);
      if (!kn || !url) continue;
      if (kn === target) return url;
      let score = 0;
      if (kn.includes(target) || target.includes(kn)) score += 6;
      const kCompact = kn.replace(/\s+/g, '');
      const tCompact = target.replace(/\s+/g, '');
      if (kCompact.includes(tCompact) || tCompact.includes(kCompact)) score += 4;
      for (const w of tWords) {
        if (kn.includes(w.slice(0, 4))) score += 2;
      }
      for (const [a, b] of aliases) {
        if ((target.includes(a) && kn.includes(b)) || (target.includes(b) && kn.includes(a))) score += 8;
      }
      if (score > bestScore) { bestScore = score; bestUrl = url; }
    }
    return bestScore >= 4 ? bestUrl : '';
  }

    const WEEK_STATS_KEY = 'meetmate_week_stats_v1';

  function getWeekStatsData() {
    const wk = (typeof getIsoWeekKey === 'function') ? getIsoWeekKey() : new Date().toISOString().slice(0, 10);
    try {
      const raw = (typeof GM_getValue === 'function') ? GM_getValue(WEEK_STATS_KEY, '') : localStorage.getItem(WEEK_STATS_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && parsed.week === wk) return parsed;
    } catch (_) {}
    return { week: wk, lessons: 0, calls: 0, summaries: 0, games: 0 };
  }

  function bumpWeeklyStat(field, inc = 1) {
    try {
      const d = getWeekStatsData();
      d[field] = (Number(d[field]) || 0) + inc;
      const s = JSON.stringify(d);
      if (typeof GM_setValue === 'function') GM_setValue(WEEK_STATS_KEY, s);
      try { localStorage.setItem(WEEK_STATS_KEY, s); } catch (_) {}
    } catch (_) {}
  }

  function formatWeeklyShareCard() {
    const d = getWeekStatsData();
    if (CONFIG.APP_LANG === 'ru') {
      return [
        '🏆 Моя неделя в MeetMate',
        `• Уроков посещено: ${d.lessons || 0}`,
        `• Вызовов по имени поймано: ${d.calls || 0}`,
        `• Конспектов сохранено: ${d.summaries || 0}`,
        `• Партий в мини-игры: ${d.games || 0}`,
        '',
        't.me/bickdiMID_bot'
      ].join('\n');
    }
    return [
      '🏆 Мій тиждень у MeetMate',
      `• Уроків відвідано: ${d.lessons || 0}`,
      `• Викликів по імені зловлено: ${d.calls || 0}`,
      `• Конспектів збережено: ${d.summaries || 0}`,
      `• Партій у міні-ігри: ${d.games || 0}`,
      '',
      't.me/bickdiMID_bot'
    ].join('\n');
  }

  function getActiveCheatStorageKey() {
    try {
      const cur = (typeof getUpcomingLesson === 'function') ? getUpcomingLesson() : null;
      if (cur && cur.subject) {
        const slug = String(cur.subject).toLocaleLowerCase('uk-UA').replace(/[^a-zа-яіїєґ0-9]+/g, '_').slice(0, 32);
        if (slug) return { key: `meetmate_cheat_notes:${slug}`, label: cur.subject };
      }
    } catch (_) {}
    return { key: 'meetmate_cheat_notes', label: 'Загальна' };
  }

    const APP_VERSION = (() => {
    try {
      if (typeof GM_info !== 'undefined' && GM_info && GM_info.script && GM_info.script.version) {
        return String(GM_info.script.version);
      }
    } catch (_) {}
    return '3.5.3';
  })();

  const CONFIG = {
    APP_NAME: 'Masya',
    SHOW_AI_DEBUG: true,
    HOTKEYS: { hud: 'Ctrl+Shift+Q', explain: 'Ctrl+Shift+E', mic: 'Ctrl+Shift+M', cam: 'Ctrl+Shift+V', chat: 'Ctrl+Shift+C', hand: 'Ctrl+Shift+H', captions: 'Ctrl+Shift+S', summary: 'Ctrl+Shift+K', sim: 'Ctrl+Shift+T', leave: 'Ctrl+Shift+L', help: 'Alt+H' },

    CLOUD_URL: 'https://meetmate-relay.illyamozzh.workers.dev',
    CLOUD_TOKEN: '',
    BOT_TOKEN: '',
    CHAT_ID: '',
    GEMINI_API_KEY: '',
    GEMINI_MODEL: 'gemini-3.5-flash-lite',
    GEMINI_FALLBACK_MODELS: ['gemini-3.1-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash', 'gemini-4-hydrogen'],

    OPENROUTER_API_KEY: '',
    OPENROUTER_MODEL: 'openrouter/free',
    GROQ_API_KEY: '',
    GROQ_MODEL: 'openai/gpt-oss-120b',

    WEEK_ANCHOR_DATE: '2026-12-14',
    WEEK_ANCHOR_TYPE: 'A',

    NAME_TRIGGERS: [],

    KEYWORD_TRIGGERS: [
      'тест*', 'тестуван*', 'самостійн*', 'самостоятельн*', 'с/р',
      'контрольн*', 'к/р', 'лабораторн*', 'лабораторк*',
      'підсумков*', 'залік*', 'диктант*', 'діагностичн*', 'перевірочн*',
      'перекличк*', 'хто присутн*', 'на оцінку',
      'всеосвіт*', 'класрум*', 'classroom', 'moodle', 'мудл*', 'elearn',
      'відкрийте тест', 'починаємо тест', 'пишемо контрольну', 'пишемо самостійну',
      // University / ВНЗ triggers (strict phrases to avoid lecture spam)
      'модульна робота', 'модульний контроль', 'модульна контрольн*', 'пишемо модуль',
      'колоквіум*', 'коллоквиум*', 'курсов*', 'диплом*',
      'екзамен*', 'экзамен*', 'іспит*', 'зачет*', 'сесі*', 'сесси*',
      'дедлайн*', 'deadline',
      'захист курсов*', 'захист диплом*', 'захист лабораторн*', 'захист проєкт*'
    ],

    PREPARE_TRIGGERS: [
      'до дошк*', 'відповідай*', 'відповіст*', 'відповідає*',
      'відкрийте мікрофон', 'увімкніть мікрофон', 'включіть мікрофон',
      'увімкніть камеру', 'включіть камеру', 'покажіть', 'назвіть',
      'напишіть у чат', 'напишіть в чат', 'хто хоче', 'давай ти'
    ],
    PREPARE_WINDOW_SEC: 20,

    BUFFER_SIZE: 14,
    COOLDOWN_SEC: 12,
    DUPLICATE_MEMORY_SEC: 30,
    MAX_CONTEXT_CHARS: 3200,

    SEND_TO_TELEGRAM: true,
    SEND_TO_GEMINI: true,
    SEND_RAW_CONTEXT_TO_TELEGRAM: true,

    SEND_AI_REPLY_TO_TELEGRAM: true,

    AUTO_POST_AI_REPLY_TO_MEET_CHAT: false,
    AI_REPLY_MAX_CHARS: 700,

    CAPTURE_SCREEN_FOR_GEMINI: true,

    SEND_DETAILED_FOLLOWUP_REPLY: true,

    AUTO_SEND_LESSON_SUMMARY: true,
    SUMMARY_AT_SCHEDULED_END: true,
    SUMMARY_ON_LEAVE: true,
    MAX_SUMMARY_TRANSCRIPT_CHARS: 20000,
    SLIDE_CAPTURE_INTERVAL_SEC: 90,
    MAX_SLIDE_FRAMES: 6,
    SILENCE_ALERT_MIN: 4,
    DISCONNECT_DETECTOR: true,

    AUTO_HANDLE_ROLLCALL: true,
    ROLLCALL_RAISE_HAND: true,
    ROLLCALL_LOWER_HAND_AFTER_SEC: 30,
    ROLLCALL_SEND_CHAT: true,
    ROLLCALL_CHAT_PHRASES: ['Є', 'Я є', 'Присутній'],
    ROLLCALL_COOLDOWN_SEC: 180,

    AUTO_ENABLE_CAPTIONS: true,
    CAPTIONS_CHECK_INTERVAL_SEC: 1,

    AUTO_JOIN: true,
    AUTO_MUTE_MIC_BEFORE_JOIN: true,
    AUTO_TURN_CAMERA_OFF_BEFORE_JOIN: true,
    PARTICIPANT_NAME: '',

    DROP_ACTION: 'notify',
    MIN_PEAK_PARTICIPANTS: 5,
    LEAVE_WHEN_PARTICIPANTS_AT_MOST: 3,
    DROP_CONFIRM_SEC: 8,
    TELEGRAM_REMOTE_CONTROL: true,

    AUTO_LEAVE_ON_GOODBYE: true,
    GOODBYE_MIN_HITS: 5,
    GOODBYE_WINDOW_SEC: 90,
    SCHEDULE_END_GRACE_MIN: 5,

    TG_POLL_INTERVAL_MS: 1800,
    AUTO_LEAVE_AT_END: true,
    PC_MODE: false,
    ECO_MODE: false,
    QUIET_OUTSIDE_LESSONS: true,
    APP_LANG: 'uk',
    DEVICE_TYPE: 'auto',
    LEAVE_AFTER_END_MINUTES: 2,

    SCHEDULE_ENABLED: true,
    OPEN_BEFORE_MINUTES: 1,
    OPEN_AFTER_MINUTES: 5,

    LESSON_SCHEDULE: [],

    LOBBY_TIMEOUT_MIN: 12,
    MEET_CHAT_LINK_FORWARDER: true,
    SETTINGS_STORAGE_KEY: 'meetmate_settings_v1',
    PAUSE_STORAGE_KEY: 'meetmate_schedule_paused',
    UI_POSITION: 'bottom: 12px; right: 12px;'
  };

  function loadSavedSettings() {
    try {
      let raw = null;
      if (typeof GM_getValue === 'function') {
        raw = GM_getValue(CONFIG.SETTINGS_STORAGE_KEY, null);
      }
      if (!raw && window.localStorage) {
        raw = localStorage.getItem(CONFIG.SETTINGS_STORAGE_KEY);
      }
      const saved = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!saved || typeof saved !== 'object') return;
      if (typeof saved.BOT_TOKEN === 'string' && saved.BOT_TOKEN.trim()) CONFIG.BOT_TOKEN = saved.BOT_TOKEN.trim();
      if (typeof saved.CHAT_ID === 'string' && saved.CHAT_ID.trim()) CONFIG.CHAT_ID = saved.CHAT_ID.trim();
      if (typeof saved.GEMINI_API_KEY === 'string' && saved.GEMINI_API_KEY.trim()) CONFIG.GEMINI_API_KEY = saved.GEMINI_API_KEY.trim();
      if (typeof saved.OPENROUTER_API_KEY === 'string' && saved.OPENROUTER_API_KEY.trim()) CONFIG.OPENROUTER_API_KEY = saved.OPENROUTER_API_KEY.trim();
      if (typeof saved.GROQ_API_KEY === 'string' && saved.GROQ_API_KEY.trim()) CONFIG.GROQ_API_KEY = saved.GROQ_API_KEY.trim();
      if (typeof saved.APP_NAME === 'string' && saved.APP_NAME.trim()) CONFIG.APP_NAME = saved.APP_NAME.trim();
      if (typeof saved.CLOUD_URL === 'string' && saved.CLOUD_URL.trim()) CONFIG.CLOUD_URL = saved.CLOUD_URL.trim().replace(/\/+$/, '');
      if (typeof saved.CLOUD_TOKEN === 'string' && saved.CLOUD_TOKEN.trim()) CONFIG.CLOUD_TOKEN = saved.CLOUD_TOKEN.trim();
      if (typeof saved.PARTICIPANT_NAME === 'string' && saved.PARTICIPANT_NAME.trim()) CONFIG.PARTICIPANT_NAME = saved.PARTICIPANT_NAME.trim();
      if (Array.isArray(saved.NAME_TRIGGERS) && saved.NAME_TRIGGERS.length) CONFIG.NAME_TRIGGERS = saved.NAME_TRIGGERS;
      if (typeof saved.AUTO_LEAVE_AT_END === 'boolean') CONFIG.AUTO_LEAVE_AT_END = saved.AUTO_LEAVE_AT_END;
      if (typeof saved.PC_MODE === 'boolean') CONFIG.PC_MODE = saved.PC_MODE;
      if (typeof saved.ECO_MODE === 'boolean') CONFIG.ECO_MODE = saved.ECO_MODE;
      if (typeof saved.QUIET_OUTSIDE_LESSONS === 'boolean') CONFIG.QUIET_OUTSIDE_LESSONS = saved.QUIET_OUTSIDE_LESSONS;
      if (saved.APP_LANG === 'uk' || saved.APP_LANG === 'ru') CONFIG.APP_LANG = saved.APP_LANG;
      if (saved.DEVICE_TYPE === 'android' || saved.DEVICE_TYPE === 'pc' || saved.DEVICE_TYPE === 'auto') CONFIG.DEVICE_TYPE = saved.DEVICE_TYPE;
      if (Number.isFinite(Number(saved.SILENCE_ALERT_MIN)) && Number(saved.SILENCE_ALERT_MIN) >= 0) CONFIG.SILENCE_ALERT_MIN = Number(saved.SILENCE_ALERT_MIN);
      if (Number.isFinite(Number(saved.LOBBY_TIMEOUT_MIN)) && Number(saved.LOBBY_TIMEOUT_MIN) >= 1) CONFIG.LOBBY_TIMEOUT_MIN = Number(saved.LOBBY_TIMEOUT_MIN);
      if (Array.isArray(saved.LESSON_SCHEDULE) && saved.LESSON_SCHEDULE.length) CONFIG.LESSON_SCHEDULE = saved.LESSON_SCHEDULE;
      if (typeof saved.WEEK_ANCHOR_DATE === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(saved.WEEK_ANCHOR_DATE)) CONFIG.WEEK_ANCHOR_DATE = saved.WEEK_ANCHOR_DATE;
      if (saved.WEEK_ANCHOR_TYPE === 'A' || saved.WEEK_ANCHOR_TYPE === 'B') CONFIG.WEEK_ANCHOR_TYPE = saved.WEEK_ANCHOR_TYPE;
    } catch (_) {}
  }
  loadSavedSettings();

  const DEFAULT_LESSON_SCHEDULE = JSON.parse(JSON.stringify(CONFIG.LESSON_SCHEDULE || []));

  function saveSettingsObject(partial) {
    try {
      let existing = {};
      if (typeof GM_getValue === 'function') {
        const raw = GM_getValue(CONFIG.SETTINGS_STORAGE_KEY, null);
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed && typeof parsed === 'object') existing = parsed;
      } else if (window.localStorage) {
        const raw = localStorage.getItem(CONFIG.SETTINGS_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (parsed && typeof parsed === 'object') existing = parsed;
      }
      const merged = { ...existing, ...partial };
      if (typeof GM_setValue === 'function') GM_setValue(CONFIG.SETTINGS_STORAGE_KEY, merged);
      if (window.localStorage) localStorage.setItem(CONFIG.SETTINGS_STORAGE_KEY, JSON.stringify(merged));
    } catch (_) {}
  }

  function isValidMeetUrl(value) {
    try {
      const url = new URL(String(value || '').trim());
      const host = url.hostname.toLowerCase();
      const okHost = host === 'meet.google.com' || /(?:^|\.)zoom\.us$/i.test(host);
      return url.protocol === 'https:' && okHost && url.username === '' && url.password === '' && url.pathname !== '/';
    } catch (_) { return false; }
  }

  function extractSubjectLinksText(schedule) {
    const map = new Map();
    for (const item of (schedule || [])) {
      if (!item || !item.subject || !isValidMeetUrl(item.url)) continue;
      if (!map.has(item.subject)) map.set(item.subject, item.url);
    }
    return [...map.entries()].map(([subj, url]) => `${subj}\n${url}`).join('\n\n');
  }

  function parseSubjectLinksText(rawText) {
    const lines = String(rawText || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const map = new Map();
    let lastSubject = '';
    for (const line of lines) {
      const inlineMatch = /^(.+?)\s*[-—–:|]\s*(https:\/\/meet\.google\.com\/\S+)/i.exec(line);
      if (inlineMatch && isValidMeetUrl(inlineMatch[2])) {
        map.set(inlineMatch[1].trim(), inlineMatch[2].trim());
        lastSubject = '';
        continue;
      }
      const urlMatch = /^(https:\/\/meet\.google\.com\/\S+)/i.exec(line);
      if (urlMatch) {
        if (lastSubject && isValidMeetUrl(urlMatch[1])) map.set(lastSubject, urlMatch[1].trim());
        lastSubject = '';
        continue;
      }
      lastSubject = line.replace(/:$/, '').trim();
    }
    return map;
  }

  function formatScheduleEditorText(schedule) {
    return (schedule || []).map(item => {
      const dayTag = `${item.day}${item.week ? String(item.week).toUpperCase() : ''}`;
      return `${dayTag} ${item.start}-${item.end} | ${item.subject} | ${item.url}`;
    }).join('\n');
  }

  function parseScheduleEditorText(rawText, linksMap = new Map()) {
    const lines = String(rawText || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const out = [];
    for (const line of lines) {
      if (line.startsWith('//') || line.startsWith('#')) continue;

      const m = /^([1-7])\s*([ABАВБ])?\s+(\d{1,2}[:.]\d{2})\s*[-–—]\s*(\d{1,2}[:.]\d{2})\s*\|\s*([^|]+?)\s*(?:\|\s*(https?:\/\/\S+))?$/i.exec(line);
      if (!m) continue;
      const day = Number(m[1]);
      let week = m[2] ? m[2].toUpperCase() : '';
      if (week === 'А') week = 'A';
      if (week === 'В' || week === 'Б') week = 'B';
      const padT = s => { const x = String(s).replace('.', ':'); return x.length === 4 ? '0' + x : x; };
      const start = padT(m[3]);
      const end = padT(m[4]);
      const subject = m[5].trim();
      let url = (m[6] || '').trim();
      if (!url && linksMap.size) {
        url = linksMap.get(subject) || '';
        if (!url) {
          const sl = subject.toLocaleLowerCase('uk-UA');
          for (const [k, v] of linksMap.entries()) {
            if (k.toLocaleLowerCase('uk-UA') === sl || k.toLocaleLowerCase('uk-UA').includes(sl) || sl.includes(k.toLocaleLowerCase('uk-UA'))) {
              url = v;
              break;
            }
          }
        }
      }
      if (!url || !isValidMeetUrl(url)) continue;
      if (!Number.isFinite(timeToMinutes(start)) || !Number.isFinite(timeToMinutes(end)) || timeToMinutes(end) <= timeToMinutes(start)) continue;
      const entry = { day, start, end, subject, url };
      if (week === 'A' || week === 'B') entry.week = week;
      out.push(entry);
    }
    return out;
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Не вдалося прочитати файл'));
      reader.readAsDataURL(file);
    });
  }

  function downloadTextFile(filename, content) {
    try {
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (_) {}
  }

  const STATE = {
    captionsRoot: null,
    captionsObserver: null,
    buffer: [],
    lessonTranscript: [],
    recentLines: new Map(),
    processedCaptionKeys: new Set(),
    goodbyeSpeakers: new Map(),
    lastGoodbyeSnapshotCount: 0,
    summarySentForCall: false,
    summaryInProgress: false,
    summaryLastKey: '',
    lastSummaryAttemptAt: 0,
    slideFrames: [],
    lastSlideCaptureAt: 0,
    lastSlideHash: '',
    silenceAlertSent: false,
    disconnectAlertSent: false,
    pairedNoticeKey: '',
    lastTriggerAt: 0,
    lastNameTriggerAt: 0,
    lastTriggeredNameLine: '',
    diagLog: [],
    lastBackupAt: 0,
    selfCheckDone: false,
    callEnteredAt: 0,
    lastUrgentKeywordAt: 0,
    keywordLastFired: new Map(),
    modelCooldowns: new Map(),
    lastCaptionAt: 0,
    preparedAt: 0,
    preparedReason: '',
    preparedFrame: null,
    preparedReply: '',
    preparedPromise: null,
    prepareInProgress: false,
    lastTriggerSignature: '',
    lastRollCallAt: 0,
    pendingRollCallText: '',
    pendingRollCallMsgId: 0,
    pendingRollCallCreatedAt: 0,
    actedRollCallMsgIds: new Set(),
    replyDraftSeq: 0,
    replyDrafts: new Map(),
    lastAiMeta: null,
    lastJudgeAt: 0,
    awaitingRollCallEdit: false,
    titleEl: null,
    settingsTitleEl: null,
    schedTitleEl: null,
    status: 'Пошук субтитрів…',
    statusKind: 'waiting',
    panel: null,
    statusText: null,
    statusDot: null,
    quickIsland: null,
    quickIslandOpen: false,
    quickToggleBtn: null,
    quickCamBtn: null,
    quickMicBtn: null,
    initialized: false,
    lastCaptionsAttemptAt: 0,
    captionsEnableBusy: false,
    captionsConfirmedOn: false,
    joinedForCurrentPage: false,
    lastPostedReply: '',
    replyInProgress: false,
    scheduleLastOpenKey: '',
    prejoinAttemptAt: 0,
    peakParticipants: 0,
    lowParticipantsSince: 0,
    leftCallTriggered: false,
    goodbyeHits: [],
    dropAlertSent: false,
    dropAlertMessageId: 0,
    tgOffset: 0,
    tgInitialized: false,
    tgCommandsRegistered: false,
    tgPollingBusy: false,
    lastTgPollAt: 0,
    seenChatLinks: new Set(),
    lastChatLinkScanAt: 0,
    lobbyEnteredAt: 0,
    lobbyTimeoutHandled: false,
    settingsModal: null
  };

  const NOW = () => Date.now();
  function pushDiagLog(msg) {
    try {
      const t = new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      STATE.diagLog.push(`[${t}] ${normalizeText(msg).slice(0, 140)}`);
      if (STATE.diagLog.length > 25) STATE.diagLog.shift();
    } catch (_) {}
  }

  function getCallBackupKey() {
    const room = (location.pathname || '/').replace(/[^a-z0-9-]/gi, '') || 'home';
    return `meetmate_tx_${room}_${getTodayKey()}`;
  }

  function saveTranscriptBackup(force = false) {
    if (!isInActiveCall() || !STATE.lessonTranscript.length) return;
    const now = NOW();
    if (!force && now - STATE.lastBackupAt < 15000) return;
    STATE.lastBackupAt = now;
    try {
      const key = getCallBackupKey();
      localStorage.setItem(key, JSON.stringify({
        ts: now,
        lines: STATE.lessonTranscript.slice(-400)
      }));
    } catch (_) {}
  }

  function restoreTranscriptBackupIfAny() {
    if (STATE.lessonTranscript.length) return;
    try {
      const raw = localStorage.getItem(getCallBackupKey());
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.lines) && parsed.lines.length && (NOW() - (parsed.ts || 0) < 90 * 60 * 1000)) {
        STATE.lessonTranscript = parsed.lines.slice(-400);
        pushDiagLog(`Відновлено ${STATE.lessonTranscript.length} рядків із бекапу`);
        setStatus(`Відновлено транскрипт (${STATE.lessonTranscript.length} ряд.)`, 'active');
      }
    } catch (_) {}
  }

  function clearTranscriptBackup() {
    try { localStorage.removeItem(getCallBackupKey()); } catch (_) {}
  }

  function isSimilarTriggerLine(prevLine, nextLine) {
    const a = normalizeText(prevLine).toLocaleLowerCase('uk-UA');
    const b = normalizeText(nextLine).toLocaleLowerCase('uk-UA');
    if (!a || !b) return false;
    if (a === b || b.startsWith(a) || a.startsWith(b)) return true;
    const wa = new Set(a.split(/\s+/).filter(w => w.length >= 3));
    const wb = b.split(/\s+/).filter(w => w.length >= 3);
    if (!wa.size || !wb.length) return false;
    let common = 0;
    for (const w of wb) if (wa.has(w)) common++;
    return (common / Math.min(wa.size, wb.length)) >= 0.7;
  }

  async function runSelfCheckIfNeeded() {
    if (!isInActiveCall() || STATE.selfCheckDone) return;
    if (!STATE.callEnteredAt) {
      STATE.callEnteredAt = NOW();
      restoreTranscriptBackupIfAny();
      return;
    }
    if (NOW() - STATE.callEnteredAt < 15000) return;
    STATE.selfCheckDone = true;

    const issues = [];
    const hasAiKey = hasAnyAiAccess();
    const count = getParticipantCount();
    if (!STATE.captionsRoot) issues.push('субтитри ще не знайдено');
    if (!hasAiKey) issues.push('немає жодного API-ключа ІІ');
    if (!CONFIG.PARTICIPANT_NAME) issues.push("не вказано ім'я в Meet");

    pushDiagLog(`Самоперевірка: субтитри=${STATE.captionsRoot ? 'OK' : 'Ні'}, людей=${count ?? '?'}, AI=${hasAiKey ? 'OK' : 'Ні'}`);
    if (issues.length && (isCloudMode() || (CONFIG.BOT_TOKEN && CONFIG.CHAT_ID))) {
      await sendTelegram(`⚠️ Самоперевірка ${CONFIG.APP_NAME || 'MeetMate'} при вході:\n• ${issues.join('\n• ')}`);
    }
  }

  function formatDiagMessage() {
    const hasAi = [
      CONFIG.GEMINI_API_KEY ? 'Gemini' : '',
      CONFIG.OPENROUTER_API_KEY ? 'OpenRouter' : '',
      CONFIG.GROQ_API_KEY ? 'Groq' : ''
    ].filter(Boolean).join(', ') || 'немає';
    const cooldowns = [...STATE.modelCooldowns.entries()]
      .filter(([, until]) => until > NOW())
      .map(([k, until]) => `${k} (${Math.ceil((until - NOW()) / 1000)}с)`)
      .join(', ') || 'немає';
    const count = getParticipantCount();
    return [
      `🩺 Діагностика ${CONFIG.APP_NAME || 'MeetMate'}:`,
      `• Субтитри: ${STATE.captionsRoot ? 'активні ✅' : 'не знайдено ❌'}`,
      `• Учасників: ${count !== null ? count : 'невідомо'}`,
      `• Рядків / слайдів: ${STATE.lessonTranscript.length} / ${STATE.slideFrames.length}`,
      `• Провайдери ІІ: ${hasAi}`,
      `• У паузі (cooldown): ${cooldowns}`,
      `• Статус: ${STATE.status}`,
      '',
      '🧾 Останні події:',
      ...(STATE.diagLog.length ? STATE.diagLog.slice(-12) : ['(поки порожньо)'])
    ].join('\n');
  }

  const SLEEP = ms => new Promise(resolve => setTimeout(resolve, ms));

  function normalizeText(value) {
    return String(value || '')
      .normalize('NFC')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function cleanReadableText(rawText) {
    let s = String(rawText || '');

    s = s.replace(/```[a-z]*\n?/gi, '').replace(/```/g, '');
    s = s.replace(/^\s{0,3}#{1,6}\s+/gm, '');
    s = s.replace(/^\s*[-*_]{3,}\s*$/gm, '');

    s = s.replace(/\$\$([\s\S]*?)\$\$/g, '$1');
    s = s.replace(/\$([^$]+)\$/g, '$1');
    s = s.replace(/\\left|\\right/g, '');
    s = s.replace(/\\text\{([^}]*)\}/g, '$1');
    s = s.replace(/\\mathrm\{([^}]*)\}/g, '$1');
    for (let i = 0; i < 3; i++) {
      s = s.replace(/\\frac\{([^{}]+)\}\{([^{}]+)\}/g, '($1)/($2)');
      s = s.replace(/\\sqrt\{([^{}]+)\}/g, '√($1)');
    }
    s = s
      .replace(/\\[()\[\]]/g, '')
      .replace(/\\cdot|\\times/g, '×')
      .replace(/\\div/g, '÷')
      .replace(/\\approx/g, '≈')
      .replace(/\\neq|\\ne/g, '≠')
      .replace(/\\leq|\\le/g, '≤')
      .replace(/\\geq|\\ge/g, '≥')
      .replace(/\\pm/g, '±')
      .replace(/\\infty/g, '∞')
      .replace(/\\rightarrow|\\to/g, '→')
      .replace(/\\Rightarrow/g, '⇒')
      .replace(/\\leftrightarrow/g, '↔')
      .replace(/\\lambda/g, 'λ')
      .replace(/\\Lambda/g, 'Λ')
      .replace(/\\Delta/g, 'Δ')
      .replace(/\\delta/g, 'δ')
      .replace(/\\alpha/g, 'α')
      .replace(/\\beta/g, 'β')
      .replace(/\\gamma/g, 'γ')
      .replace(/\\rho/g, 'ρ')
      .replace(/\\mu/g, 'μ')
      .replace(/\\nu/g, 'ν')
      .replace(/\\omega/g, 'ω')
      .replace(/\\Omega/g, 'Ω')
      .replace(/\\sigma/g, 'σ')
      .replace(/\\tau/g, 'τ')
      .replace(/\\varphi|\\phi/g, 'φ')
      .replace(/\\theta/g, 'θ')
      .replace(/\\eta/g, 'η')
      .replace(/\\kappa/g, 'κ')
      .replace(/\\varepsilon|\\epsilon/g, 'ε')
      .replace(/\\pi/g, 'π')
      .replace(/\\degree|\^\{\\circ\}|\^\\circ/g, '°')
      .replace(/\\([a-zA-Z]+)/g, '')
      .replace(/\^2\b/g, '²')
      .replace(/\^3\b/g, '³')
      .replace(/\^\{2\}/g, '²')
      .replace(/\^\{3\}/g, '³')
      .replace(/([A-Za-zА-Яа-яІіЇїЄєҐґ])_([0-9]+)/g, (_, ch, digits) => ch + digits.replace(/[0-9]/g, d => '₀₁₂₃₄₅₆₇₈₉'[Number(d)]))
      .replace(/([A-Za-zА-Яа-яІіЇїЄєҐґ])_\{([^}]+)\}/g, '$1$2')
      .replace(/([A-Za-zА-Яа-яІіЇїЄєҐґ])_([A-Za-zА-Яа-яІіЇїЄєҐґ]+)/g, '$1$2')
      .replace(/[{}]/g, '');

    s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
    s = s.replace(/__([^_]+)__/g, '$1');
    s = s.replace(/(^|[\s(«"])\*([^\s*][^*]*?)\*(?=$|[\s).,!?:;»"])/gm, '$1$2');
    s = s.replace(/`([^`]+)`/g, '$1');
    // Заміна markdown-маркерів на акуратні буліти
    s = s.replace(/^\s*\*\s+/gm, '• ');
    // Залишкові поодинокі ** або $
    s = s.replace(/\*\*/g, '').replace(/\$/g, '');
    // Зайві порожні рядки
    s = s.replace(/\n{3,}/g, '\n\n').trim();
    return s;
  }

  function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  function phraseMatches(text, phrase) {
    const source = normalizeText(text).toLocaleLowerCase('uk-UA');
    const rawTerm = normalizeText(phrase).toLocaleLowerCase('uk-UA');
    if (!source || !rawTerm) return false;
    const isPrefix = rawTerm.endsWith('*');
    const term = isPrefix ? rawTerm.slice(0, -1) : rawTerm;
    const pattern = escapeRegExp(term).replace(/\s+/g, '\\s+');
    const tail = isPrefix ? '[\\p{L}\\p{N}]*' : '';
    try {
      return new RegExp(`(?:^|[^\\p{L}\\p{N}])${pattern}${tail}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(source);
    } catch (_) {
      return isPrefix ? source.includes(term) : (` ${source} `).includes(` ${term} `);
    }
  }

  function latinToCyrillicPhonetic(word) {
    return String(word || '')
      .toLocaleLowerCase('en-US')
      .replace(/shch/g, 'щ')
      .replace(/zh|zzh/g, 'ж')
      .replace(/ch/g, 'ч')
      .replace(/sh/g, 'ш')
      .replace(/kh/g, 'х')
      .replace(/ts/g, 'ц')
      .replace(/yu|iu/g, 'ю')
      .replace(/ya|ia/g, 'я')
      .replace(/ye|ie/g, 'є')
      .replace(/yi/g, 'ї')
      .replace(/i/g, 'и')
      .replace(/y/g, 'и')
      .replace(/a/g, 'а')
      .replace(/b/g, 'б')
      .replace(/c/g, 'к')
      .replace(/d/g, 'д')
      .replace(/e/g, 'е')
      .replace(/f/g, 'ф')
      .replace(/g/g, 'г')
      .replace(/h/g, 'г')
      .replace(/j/g, 'ж')
      .replace(/k/g, 'к')
      .replace(/l/g, 'л')
      .replace(/m/g, 'м')
      .replace(/n/g, 'н')
      .replace(/o/g, 'о')
      .replace(/p/g, 'п')
      .replace(/q/g, 'к')
      .replace(/r/g, 'р')
      .replace(/s/g, 'с')
      .replace(/t/g, 'т')
      .replace(/u/g, 'у')
      .replace(/v|w/g, 'в')
      .replace(/x/g, 'кс')
      .replace(/z/g, 'з');
  }

  function normalizePhoneticUk(word) {
    let s = normalizeText(word).toLocaleLowerCase('uk-UA');
    if (/[a-z]/i.test(s)) s = latinToCyrillicPhonetic(s);
    return s
      .replace(/[^\p{L}]/gu, '')
      .replace(/[ьъ]/g, '')
      .replace(/[їіиыеє]/g, 'и')
      .replace(/[оа]/g, 'о')
      .replace(/жж|зж|жз|дз|дж/g, 'ж')
      .replace(/сч/g, 'ш')
      .replace(/([\p{L}])\1+/gu, '$1');
  }

  function levenshteinDist(a, b) {
    if (a === b) return 0;
    const al = a.length, bl = b.length;
    if (!al) return bl;
    if (!bl) return al;
    const dp = Array.from({ length: bl + 1 }, (_, i) => i);
    for (let i = 1; i <= al; i++) {
      let prev = dp[0];
      dp[0] = i;
      for (let j = 1; j <= bl; j++) {
        const temp = dp[j];
        dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = temp;
      }
    }
    return dp[bl];
  }

  function generateBasicTriggersFromName(fullName) {
    const words = normalizeText(fullName).split(/\s+/).map(w => w.replace(/[^\p{L}'’ʼ-]/gu, '')).filter(w => w.length >= 2);
    const out = new Set();
    for (const w of words) {
      out.add(w);
      const low = w.toLocaleLowerCase('uk-UA');
      // Універсальні відмінкові закінчення для будь-якого імені (Оля→Олю/Олі, Юля→Юлю, Аня→Аню, Дмитро→Дмитра/Дмитре)
      if (low.length >= 3 && /[аяо]$/i.test(low)) {
        const base = w.slice(0, -1);
        const ends = /[я]$/i.test(low) ? ['я', 'ю', 'і', 'є', 'е'] : /[а]$/i.test(low) ? ['а', 'у', 'і', 'о', 'е'] : ['о', 'а', 'у', 'е', 'і'];
        for (const e of ends) out.add(base + e);
      }
      if (low.length >= 5) {
        const stem = w.slice(0, -1);
        out.add(`${stem}*`);
      }
      if (low.length >= 7) {
        out.add(`${w.slice(0, -2)}*`);
      }
      // Універсальна UA <-> RU адаптація (для будь-якого імені, без хардкоду)
      if (/^і/i.test(low)) out.add('И' + w.slice(1));
      if (/^и/i.test(low)) out.add('І' + w.slice(1));
      if (/^о/i.test(low) && low.length >= 5) out.add('Е' + w.slice(1));
      if (/^о/i.test(low) && low.length >= 6) out.add('А' + w.slice(1));
      if (/^е/i.test(low) && low.length >= 5) out.add('О' + w.slice(1));
      if (/^к/i.test(low) && low.length >= 6) out.add('Е' + w.toLocaleLowerCase('uk-UA'));
      if (/^дмитр/i.test(low)) out.add('Дмитрий');
      if (/^микол/i.test(low)) out.add('Николай');
    }
    return [...out];
  }

  const TRIGGER_BAD_WORDS = new Set([
    'ля', 'лі', 'лю', 'ле', 'ло', 'ла', 'ль', 'дя', 'тя', 'ня', 'ря',
    'для', 'після', 'на', 'не', 'ні', 'та', 'да', 'до', 'по', 'за', 'із', 'зі', 'від', 'при', 'без', 'між', 'під', 'над', 'про',
    'це', 'чи', 'ну', 'ой', 'ей', 'як', 'ми', 'ви', 'ти', 'он', 'ось', 'так', 'всі', 'все', 'але', 'або', 'що', 'хто', 'де', 'тут', 'там',
    'може', 'можу', 'можна', 'можеш', 'буде', 'було', 'бути', 'має', 'мають', 'треба',
    'мати', 'матір', 'матери', 'матері', 'мат', 'матер', 'бля', 'блять', 'бляха', 'сука', 'хуй', 'пізда', 'пизда', 'їбати', 'ебать', 'нах', 'нахуй'
  ]);
  const TRIGGER_PROFANITY_RE = /(блят|блять|сук[аиу]|ху[йяєю]|пізд|пизд|єб[ауио]|еб[ауио]|наху[йя]|матір|матер|мат[иь]|застос)/i;

  function isSafeNameTrigger(term) {
    const clean = String(term || '').toLocaleLowerCase('uk-UA').replace(/\*$/g, '').trim().replace(/[^\p{L}'’ʼ-]+/gu, '');
    if (clean.length < 3) return false;
    if (TRIGGER_BAD_WORDS.has(clean)) return false;
    if (TRIGGER_PROFANITY_RE.test(clean)) return false;
    return true;
  }

  async function generateAiTriggersForName(fullName) {
    const base = generateBasicTriggersFromName(fullName).filter(isSafeNameTrigger);
    if (!fullName || !hasAnyAiAccess()) {
      return base;
    }
    try {
      const prompt = [
        `Для українського імені та/або прізвища «${fullName}» згенеруй список тригерів для пошуку в живих субтитрах Google Meet.`,
        'Включи: усі популярні українські відмінки, кличний відмінок, російські відповідники та типові фонетичні спотворення/помилки розпізнавання мовлення (напр. і/и, о/а).',
        'ЗАБОРОНЕНО: короткі склади (менше 3 літер, напр. «ля»), чужі імена, звичайні слова та лайку.',
        'Поверни ТІЛЬКИ слова через кому в один рядок, без нумерації, без пояснень і без лапок.'
      ].join('\n');
      const reply = await askGemini(prompt, null, {
        thinkingLevel: 'low',
        maxOutputTokens: 320,
        timeout: 12000,
        systemInstruction: 'Відповідай лише безпечним списком слів від 3 літер через кому в один рядок.'
      });
      if (!reply) return base;
      const aiWords = cleanReadableText(reply)
        .replace(/[\n;]+/g, ',')
        .split(',')
        .map(s => s.replace(/^[•\-*\d.)\s]+/, '').replace(/[«»"'`]/g, '').trim())
        .filter(isSafeNameTrigger);
      return [...new Set([...base, ...aiWords])].slice(0, 40);
    } catch (_) {
      return base;
    }
  }

  const CALLOUT_CUE_RE = /(\?|(?<!\p{L})(ти тут|ты тут|ти є|ты есть|відповідай|отвечай|відповідь|ответ|прочитай|читай|скажи|назви|назови|будь ласка|пожалуйста|давай|включи|увімкни|мікро|микро|камеру|не чути|не слышно|підключись|подключись|що скажеш|что скажешь|до дошки|к доске|далі|дальше|перевір|проверь|продовжуй|продолжай|твій|твоя|твоє|твой|твоя|твоё|слухаєш|слушаешь|де ти|где ты|зараз|сейчас|хто|кто|приклади|номер|завдання|задание)(?!\p{L}))/iu;

  function normalizeAsrPhonetic(raw) {
    let s = String(raw || '').toLocaleLowerCase('uk-UA').trim();
    if (!s) return '';
    // 100% universal mixed-script & Latin -> Cyrillic transliteration (works for ANY name!)
    const hasLat = /[a-z]/.test(s);
    const hasCyr = /[а-яіїєґ]/.test(s);
    if (hasLat) {
      if (hasCyr) {
        // Mixed homoglyphs like "Mоzzhеrin" -> normalize Latin visually/phonetically
        const cyrHomToLat = { а:'a', е:'e', о:'o', р:'p', с:'c', х:'x', і:'i', к:'k', м:'m', т:'t', в:'b' };
        s = s.replace(/[аеорсхікмтв]/g, ch => cyrHomToLat[ch] || ch);
      }
      // Standard Ukrainian/Russian digraphs -> Cyrillic
      s = s
        .replace(/shch|sch/g, 'ш')
        .replace(/zh|zzh/g, 'ж')
        .replace(/ch/g, 'ч')
        .replace(/sh/g, 'ш')
        .replace(/kh/g, 'х')
        .replace(/ts/g, 'ц')
        .replace(/ya|ia/g, 'а')
        .replace(/yu|iu/g, 'у')
        .replace(/ye|ie/g, 'е')
        .replace(/yi|ji/g, 'і')
        .replace(/yo|io/g, 'о')
        .replace(/a/g, 'а').replace(/b/g, 'б').replace(/c/g, 'с').replace(/d/g, 'д')
        .replace(/e/g, 'е').replace(/f/g, 'ф').replace(/g/g, 'г').replace(/h/g, 'г')
        .replace(/i/g, 'і').replace(/j/g, 'і').replace(/k/g, 'к').replace(/l/g, 'л')
        .replace(/m/g, 'м').replace(/n/g, 'н').replace(/o/g, 'а').replace(/p/g, 'п')
        .replace(/r/g, 'р').replace(/s/g, 'с').replace(/t/g, 'т').replace(/u/g, 'у')
        .replace(/v/g, 'в').replace(/w/g, 'в').replace(/x/g, 'кс').replace(/y/g, 'і')
        .replace(/z/g, 'з');
    }
    // Normalize Ukrainian + Russian ASR confusions
    s = s
      .replace(/[’ʼ'`ьъ]/g, '')
      .replace(/зж|жж|дж/g, 'ж')
      .replace(/ы|ї|й/g, 'і')
      .replace(/и/g, 'і')
      .replace(/є|э/g, 'е')
      .replace(/ё/g, 'о')
      .replace(/ґ/g, 'г')
      .replace(/щ/g, 'ш')
      .replace(/я/g, 'а')
      .replace(/ю/g, 'у')
      .replace(/о/g, 'а')
      .replace(/([а-яіїєґ])\1+/g, '$1');
    return s.replace(/[^\p{L}]+/gu, '');
  }

  function stripSelfSpeakerLabel(line) {
    let s = normalizeText(line || '');
    if (!s) return '';
    const colonIdx = s.indexOf(':');
    if (colonIdx > 0 && colonIdx <= 36) {
      const prefix = s.slice(0, colonIdx).trim();
      const rest = s.slice(colonIdx + 1).trim();
      const pPh = normalizeAsrPhonetic(prefix);
      const myWords = CONFIG.PARTICIPANT_NAME
        ? normalizeText(CONFIG.PARTICIPANT_NAME).split(/\s+/).map(normalizeAsrPhonetic).filter(Boolean)
        : [];
      const prefixIsSelf = myWords.length > 0 && myWords.some(mw => mw.length >= 3 && pPh.includes(mw));
      if (prefixIsSelf && rest.length >= 2) return rest;
    }
    return s;
  }

  function getMatches(line) {
    // Remove leading self speaker label (e.g. "Ілля Мозжерін: ...") so our own mic never triggers us
    const cleanedLine = stripSelfSpeakerLabel(line);
    const source = normalizeText(cleanedLine).toLocaleLowerCase('uk-UA');
    const hasCalloutCue = CALLOUT_CUE_RE.test(source);

    const safeTriggers = (CONFIG.NAME_TRIGGERS || []).filter(isSafeNameTrigger);
    const names = [];
    const seen = new Set();
    const addMatch = (label, score) => {
      if (score < 72) return;
      const key = String(label || '').toLocaleLowerCase('uk-UA').trim();
      if (!key || seen.has(key)) return;
      seen.add(key);
      names.push(label);
    };

    // Tier 1: Exact / stem match against safe curated triggers (score 95)
    for (const term of safeTriggers) {
      if (!phraseMatches(cleanedLine, term)) continue;
      const tLow = String(term).toLocaleLowerCase('uk-UA').replace(/\*$/g, '').trim();
      if (TRIGGER_BAD_WORDS.has(tLow) || TRIGGER_PROFANITY_RE.test(tLow)) continue;
      addMatch(term, 95);
    }

    // Tier 2: Real PARTICIPANT_NAME words only — ASR phonetic + confidence scoring
    const realNameWords = CONFIG.PARTICIPANT_NAME
      ? normalizeText(CONFIG.PARTICIPANT_NAME)
          .split(/[\s\-–—]+/)
          .map(w => w.replace(/[^\p{L}'’ʼ]+/gu, '').trim())
          .filter(w => w.length >= 3 && !TRIGGER_BAD_WORDS.has(w.toLocaleLowerCase('uk-UA')))
      : [];

    const targetPhonetics = [...new Set(
      realNameWords.map(normalizeAsrPhonetic).filter(p => p.length >= 3)
    )];

    const lineWords = source.split(/[^\p{L}]+/u).filter(w => w.length >= 1);
    const linePhonetics = lineWords.map(normalizeAsrPhonetic);

    const candidates = [];
    for (let idx = 0; idx < lineWords.length; idx++) {
      const w1 = lineWords[idx];
      const lp = linePhonetics[idx];
      const w1Low = w1.toLocaleLowerCase('uk-UA');
      if (w1.length >= 3 && lp && lp.length >= 3 && !TRIGGER_BAD_WORDS.has(w1Low) && !TRIGGER_PROFANITY_RE.test(w1Low)) {
        candidates.push({ raw: w1, lp, nWords: 1 });
      }
      // 2-word split recovery ("Іль я", "Моз жерін", "Мозже рін")
      if (idx + 1 < lineWords.length) {
        const w2 = lineWords[idx + 1];
        const w2Low = w2.toLocaleLowerCase('uk-UA');
        if (w1.length <= 9 && w2.length <= 9 && !TRIGGER_BAD_WORDS.has(w1Low) && !TRIGGER_BAD_WORDS.has(w2Low)) {
          const joinedRaw = w1Low + w2Low;
          const pairLp = normalizeAsrPhonetic(joinedRaw);
          if (pairLp && pairLp.length >= 3 && !TRIGGER_PROFANITY_RE.test(joinedRaw)) {
            candidates.push({ raw: w1 + ' ' + w2, lp: pairLp, nWords: 2 });
          }
        }
      }
      // 3-word split recovery ("моз же рін")
      if (idx + 2 < lineWords.length) {
        const w2 = lineWords[idx + 1];
        const w3 = lineWords[idx + 2];
        const w2Low = w2.toLocaleLowerCase('uk-UA');
        const w3Low = w3.toLocaleLowerCase('uk-UA');
        if (w1.length <= 4 && w2.length <= 4 && w3.length <= 5 && !TRIGGER_BAD_WORDS.has(w1Low) && !TRIGGER_BAD_WORDS.has(w2Low) && !TRIGGER_BAD_WORDS.has(w3Low)) {
          const joinedRaw = w1Low + w2Low + w3Low;
          const triLp = normalizeAsrPhonetic(joinedRaw);
          if (triLp && triLp.length >= 5 && !TRIGGER_PROFANITY_RE.test(joinedRaw)) {
            candidates.push({ raw: `${w1} ${w2} ${w3}`, lp: triLp, nWords: 3 });
          }
        }
      }
    }

    const firstCharOk = (a, b) => {
      if (!a || !b) return false;
      if (a[0] === b[0]) return true;
      const eq = ['іиїй', 'еє', 'оа', 'гґх', 'зсц', 'жшч', 'дт', 'бп', 'вф', 'нм'];
      return eq.some(g => g.includes(a[0]) && g.includes(b[0]));
    };

    const cueBonus = hasCalloutCue ? 15 : 0;

    for (const tw of targetPhonetics) {
      for (const c of candidates) {
        const lp = c.lp;
        if (!lp) continue;
        // Exact phonetic match (after ASR normalization)
        if (lp === tw && !TRIGGER_BAD_WORDS.has(lp)) {
          addMatch(c.raw, c.nWords === 1 ? 94 : 88);
          continue;
        }
        // Short targets (<= 3 phonetic chars) require EXACT ASR match (zero fuzzy!)
        if (tw.length <= 3) continue;

        const maxDist = tw.length >= 10 ? 3 : (tw.length >= 7 ? 2 : 1);
        const lenDiff = Math.abs(lp.length - tw.length);
        if (lenDiff > (maxDist >= 3 ? 2 : (maxDist >= 2 ? 1 : maxDist))) continue;
        if (!firstCharOk(lp, tw)) continue;

        const dist = levenshteinDist(lp, tw);
        if (dist > maxDist) continue;

        // Confidence scoring:
        // dist=1 -> 78 (always triggers); dist=2 -> 64 (+15 cue=79); dist=3 on 10+ letter names -> 60 (+15 cue=75, only when addressed!)
        const baseScore = dist === 1 ? (c.nWords === 1 ? 78 : 74) : (dist === 2 ? 64 : 60);
        addMatch(c.raw, baseScore + cueBonus);
      }
    }

    const keywords = CONFIG.KEYWORD_TRIGGERS.filter(term => phraseMatches(line, term));
    const hasKeywordRoot = label => {
      const root = normalizeText(label).toLocaleLowerCase('uk-UA').slice(0, 5);
      return keywords.some(k => normalizeText(k).toLocaleLowerCase('uk-UA').replace(/\*$/g, '').startsWith(root));
    };

    const splitKeywordPatterns = [
      { label: 'контрольна', re: /(?:^|[^\p{L}\p{N}])контроль\s*н[ауіоіїю][\p{L}]*(?=$|[^\p{L}\p{N}])/iu },
      { label: 'самостійна', re: /(?:^|[^\p{L}\p{N}])самост[іи]й\s*н[ауіоіїю][\p{L}]*(?=$|[^\p{L}\p{N}])/iu },
      { label: 'лабораторна', re: /(?:^|[^\p{L}\p{N}])лаборатор\s*н[ауіоіїю][\p{L}]*(?=$|[^\p{L}\p{N}])/iu },
      { label: 'практична', re: /(?:^|[^\p{L}\p{N}])практич\s*н[ауіоіїю][\p{L}]*(?=$|[^\p{L}\p{N}])/iu },
      { label: 'перевірна', re: /(?:^|[^\p{L}\p{N}])перевір\s*н[ауіоіїю][\p{L}]*(?=$|[^\p{L}\p{N}])/iu },
      { label: 'тест', re: /(?:^|[^\p{L}\p{N}])тест\s*(?:уван|ик|а|и|у|і|ов)[\p{L}]*(?=$|[^\p{L}\p{N}])/iu }
    ];
    for (const p of splitKeywordPatterns) {
      try {
        if (!hasKeywordRoot(p.label) && p.re.test(source)) keywords.push(p.label);
      } catch (_) {}
    }
    const prepare = (CONFIG.PREPARE_TRIGGERS || []).filter(term => phraseMatches(line, term));

    const hasCallCue = /\?|ти тут|відповідай|відповіст|зайди|зроби|тест|контрольн|самостійн|класрум|classroom|скільки|може/i.test(source);
    if (!names.length && hasCallCue) {
      for (const tw of targetPhonetics) {
        if (tw.length === 3 && lineWords.some(w => {
          const lp = normalizePhoneticUk(w);
          return lp.length === 2 && lp === tw.slice(1);
        })) {
          names.push(lineWords.find(w => normalizePhoneticUk(w) === tw.slice(1)) || tw.slice(1));
          break;
        }
      }
    }

    const dedupCI = arr => {
      const seen = new Set();
      const out = [];
      for (const item of arr) {
        const k = String(item || '').toLocaleLowerCase('uk-UA').trim();
        if (!k || seen.has(k)) continue;
        seen.add(k);
        out.push(item);
      }
      return out;
    };
    return { names: dedupCI(names), keywords: dedupCI(keywords), prepare: dedupCI(prepare) };
  }

  function setStatus(message, kind = 'waiting') {
    STATE.status = message;
    STATE.statusKind = kind;
    if (STATE.statusText) STATE.statusText.textContent = message;
    if (STATE.statusDot) {
      const colors = {
        waiting: '#d6a33a', active: '#31b36b', alert: '#d9534f',
        error: '#d9534f', neutral: '#8b929c'
      };
      STATE.statusDot.style.background = colors[kind] || colors.neutral;
    }
  }

  function buildPanel() {
    const mountTarget = document.body || document.documentElement;
    if (STATE.panel || !mountTarget) return;

    const host = document.createElement('div');
    host.id = 'meet-ua-helper-host';
    host.style.cssText = `position:fixed; z-index:2147483647; ${CONFIG.UI_POSITION} font:12px/1.35 Arial,sans-serif;`;
    const shadow = host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = [
      '*{box-sizing:border-box}',
      '.panel{min-width:248px;max-width:315px;max-height:calc(100vh - 16px);overflow-y:auto;background:#20242b;color:#f4f6f8;border:1px solid #4b535e;border-radius:14px;padding:10px 12px;box-shadow:0 4px 18px #0006}',
      '.head{display:flex;align-items:center;gap:8px;font-size:15px;font-weight:700;margin-bottom:7px}',
      '.dot{width:10px;height:10px;border-radius:50%;background:#d6a33a;flex:none}',
      '.status{font-size:13px;color:#d2d7de;overflow-wrap:anywhere;margin-bottom:10px}',
      '.buttons{display:flex;gap:6px;flex-wrap:wrap}',
      'button{border:1px solid #56606c;background:#343b45;color:#fff;border-radius:9px;padding:7px 10px;font-size:12px;font-weight:600;min-height:32px;cursor:pointer}',
      'button:active{background:#4a5563}',
      '.small{opacity:.78;font-size:11px;margin-top:6px;padding-bottom:2px;line-height:1.25}',
      'button.on{background:#2d6a4f;border-color:#40916c}',
      'button.off{background:#5c2b2b;border-color:#8c3b3b}',
      '.quick-island{position:fixed;bottom:215px;right:12px;width:230px;background:#1b1f26;color:#f4f6f8;border:1px solid #4b535e;border-radius:14px;padding:10px;box-shadow:0 6px 22px #0008;display:none;flex-direction:column;gap:8px}',
      '.quick-island.open{display:flex}',
      '.quick-btn{width:100%;padding:12px 10px;font-size:15px;font-weight:700;border-radius:10px;text-align:center}',
      '.quick-btn.leave{background:#9e2a2b;border-color:#c94040}',
      '.settings-modal{position:fixed;inset:0;background:#0009;display:none;align-items:center;justify-content:center;padding:14px;z-index:2147483647}',
      '.settings-modal.open{display:flex}',
      '.settings-card{width:100%;max-width:360px;max-height:88vh;overflow-y:auto;background:#1e222a;color:#f4f6f8;border:1px solid #4b535e;border-radius:14px;padding:14px;box-shadow:0 8px 30px #000a;display:flex;flex-direction:column;gap:10px}',
      '.settings-title{font-size:16px;font-weight:700}',
      '.settings-field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:#cfd5dd}',
      '.settings-field input[type="text"],.settings-field input[type="password"],.settings-field input[type="number"]{width:100%;padding:8px 10px;border-radius:8px;border:1px solid #4f5864;background:#14171d;color:#fff;font-size:13px}',
      '.settings-row{display:flex;align-items:center;gap:8px;font-size:13px;color:#e4e8ee}',
      '.settings-actions{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;margin-top:4px}',
      '.sched-card{width:100%;max-width:520px;max-height:92vh;overflow-y:auto;background:#1e222a;color:#f4f6f8;border:1px solid #4b535e;border-radius:14px;padding:14px;box-shadow:0 8px 30px #000a;display:flex;flex-direction:column;gap:10px}',
      '.sched-textarea{width:100%;min-height:110px;padding:8px 10px;border-radius:8px;border:1px solid #4f5864;background:#14171d;color:#fff;font:12px/1.4 ui-monospace,Consolas,monospace;resize:vertical}',
      '.sched-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}',
      '.sched-row select,.sched-row input{padding:7px 8px;border-radius:8px;border:1px solid #4f5864;background:#14171d;color:#fff;font-size:12px}',
      '.sched-hint{font-size:11px;color:#aeb6c2;line-height:1.35}',
      '.sched-status{font-size:12px;color:#9ed5b5;min-height:16px}'
    ].join('');

    const panel = document.createElement('div');
    panel.className = 'panel';

    const head = document.createElement('div');
    head.className = 'head';
    const dot = document.createElement('span');
    dot.className = 'dot';
    const title = document.createElement('span');
    title.textContent = CONFIG.APP_NAME || 'MeetMate';
    const hidePanelBtn = document.createElement('button');
    hidePanelBtn.type = 'button';
    hidePanelBtn.textContent = '—';
    hidePanelBtn.title = 'Сховати панель (працює у фоні)';
    hidePanelBtn.style.cssText = 'margin-left:auto;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.08);color:#e2e8f0;border-radius:7px;padding:1px 7px;font-size:12px;font-weight:700;cursor:pointer;';
    hidePanelBtn.addEventListener('click', () => saveUiTheme({ collapsed: true }));
    head.append(dot, title, hidePanelBtn);

    const statusEl = document.createElement('div');
    statusEl.className = 'status';
    statusEl.textContent = 'Пошук субтитрів…';

    const buttons = document.createElement('div');
    buttons.className = 'buttons';

    const tgBtn = document.createElement('button');
    tgBtn.id = 'tg';
    tgBtn.textContent = 'Перевірка TG';

    const aiBtn = document.createElement('button');
    aiBtn.id = 'ai';
    aiBtn.textContent = 'Перевірка ШІ';

    const summaryBtn = document.createElement('button');
    summaryBtn.id = 'summary';
    summaryBtn.textContent = 'Конспект';

    const quickToggleBtn = document.createElement('button');
    quickToggleBtn.id = 'quick-toggle';
    quickToggleBtn.textContent = 'Пульт';

    const simTestBtn = document.createElement('button');
    simTestBtn.textContent = '🧪 Тест виклику';
    simTestBtn.title = 'Тихий симулятор фраз без мікрофона';
    simTestBtn.addEventListener('click', () => openSilentSimulator());
    const clearBtn = document.createElement('button');
    clearBtn.id = 'clear';
    clearBtn.textContent = 'Очистити';

    const whisperBtn = document.createElement('button');
    whisperBtn.id = 'mm-whisper-btn';
    whisperBtn.textContent = '🎙 Слухати';
    whisperBtn.title = 'ПК-слухач звуку вкладки через Groq Whisper (працює у Meet і Zoom навіть без субтитрів)';
    whisperBtn.style.display = CONFIG.PC_MODE ? '' : 'none';
    whisperBtn.addEventListener('click', () => {
      if (STATE.whisperActive) stopWhisperTabListener();
      else void startWhisperTabListener();
    });
    STATE.whisperBtn = whisperBtn;

    const ecoBtn = document.createElement('button');
    ecoBtn.className = 'btn';
    ecoBtn.id = 'mm-eco-btn';
    ecoBtn.textContent = CONFIG.ECO_MODE ? '⚡ Еко: ВКЛ' : '⚡ Еко';
    ecoBtn.title = 'Еко-режим / Анти-сон (глушить анімації й blur, тримає вкладку живою)';
    ecoBtn.addEventListener('click', () => {
      const next = !CONFIG.ECO_MODE;
      saveSettingsObject({ ECO_MODE: next });
      applyEcoMode(next);
      setStatus(next ? '⚡ Еко-режим увімкнено (анти-сон)' : '⚡ Еко-режим вимкнено', next ? 'active' : 'waiting');
    });
    STATE.ecoBtn = ecoBtn;

    const hudBtn = document.createElement('button');
    hudBtn.className = 'btn';
    hudBtn.id = 'mm-hud-open-btn';
    hudBtn.textContent = 'HUD';
    hudBtn.title = 'Відкрити або сховати швидкий HUD (зручно без клавіатури)';
    hudBtn.addEventListener('click', () => {
      try {
        const hud = ensureQuickHud();
        const isVisible = hud.style.display !== 'none' && hud.style.display !== '';
        if (isVisible) {
          hud.style.display = 'none';
        } else {
          const fastEl = hud.querySelector('#mm-hud-fast');
          showQuickHud({
            fastText: (fastEl && fastEl.textContent && fastEl.textContent.trim()) ? '' : 'Готовий до підказок — тисни кнопки нижче.',
            sourceLabel: 'HUD'
          });
        }
      } catch (err) {
        console.warn('[MeetMate] HUD toggle error:', err);
      }
    });
    STATE.hudBtn = hudBtn;

    const islandMicBtn = document.createElement('button');
    islandMicBtn.textContent = 'Мікро';
    islandMicBtn.addEventListener('click', () => {
      const mb = typeof findMicControlButton === 'function' ? findMicControlButton() : null;
      if (mb) mb.click();
    });
    const islandCamBtn = document.createElement('button');
    islandCamBtn.textContent = 'Камера';
    islandCamBtn.addEventListener('click', () => {
      const cb = typeof findCameraControlButton === 'function' ? findCameraControlButton() : null;
      if (cb) cb.click();
    });
    const islandChatBtn = document.createElement('button');
    islandChatBtn.textContent = 'Чат';
    islandChatBtn.addEventListener('click', () => {
      if (typeof ensureMeetChatOpen === 'function') ensureMeetChatOpen();
    });
    const islandLeaveBtn = document.createElement('button');
    islandLeaveBtn.textContent = 'Вийти';
    islandLeaveBtn.style.color = '#fda4af';
    islandLeaveBtn.addEventListener('click', () => {
      if (typeof leaveCallAndReset === 'function') void leaveCallAndReset('Вийшов кнопкою з острівця.');
    });

    const islandMoreRow = document.createElement('div');
    islandMoreRow.className = 'buttons';
    islandMoreRow.style.cssText = 'display:none;margin-top:6px;padding-top:6px;border-top:1px solid rgba(255,255,255,0.1);';
    const islandMoreBtn = document.createElement('button');
    islandMoreBtn.textContent = 'Ще ▾';
    islandMoreBtn.addEventListener('click', () => {
      STATE.islandMoreOpen = !STATE.islandMoreOpen;
      islandMoreRow.style.display = STATE.islandMoreOpen ? '' : 'none';
      islandMoreBtn.textContent = STATE.islandMoreOpen ? 'Ще ▴' : 'Ще ▾';
    });

    STATE.islandMainRow = buttons;
    STATE.islandMoreBtn = islandMoreBtn;
    STATE.islandMoreRow = islandMoreRow;
    STATE.islandBtnMap = {
      mic: islandMicBtn, cam: islandCamBtn, leave: islandLeaveBtn, chat: islandChatBtn,
      tg: tgBtn, ai: aiBtn, summary: summaryBtn, quick: quickToggleBtn,
      hud: hudBtn, eco: ecoBtn, sim: simTestBtn, clear: clearBtn
    };
    applyIslandLayout();
    setTimeout(() => applyEcoMode(CONFIG.ECO_MODE), 100);

    const small = document.createElement('div');
    small.className = 'small';
    small.textContent = `Meet / Zoom · v${APP_VERSION}`;
    setTimeout(() => checkSilentUpdateBadge(small), 3500);

    panel.append(head, statusEl, buttons, islandMoreRow, small);

    const quickIsland = document.createElement('div');
    quickIsland.className = 'quick-island';

    const quickCamBtn = document.createElement('button');
    quickCamBtn.className = 'quick-btn';
    quickCamBtn.textContent = 'Камера';

    const quickMicBtn = document.createElement('button');
    quickMicBtn.className = 'quick-btn';
    quickMicBtn.textContent = 'Мікрофон';

    const quickChatBtn = document.createElement('button');
    quickChatBtn.className = 'quick-btn';
    quickChatBtn.textContent = 'Чат';

    const quickLeaveBtn = document.createElement('button');
    quickLeaveBtn.className = 'quick-btn leave';
    quickLeaveBtn.textContent = 'Вихід з конференції';

    const quickSettingsBtn = document.createElement('button');
    quickSettingsBtn.className = 'quick-btn';
    quickSettingsBtn.textContent = '⚙️ Налаштування';

    const quickExtrasRow = document.createElement('div');
    quickExtrasRow.style.cssText = 'display:flex;gap:5px;width:100%;';
    const quickGameBtn = document.createElement('button');
    quickGameBtn.type = 'button';
    quickGameBtn.className = 'quick-btn';
    quickGameBtn.style.cssText = 'flex:1;padding:5px 4px;font-size:11px;';
    quickGameBtn.id = 'mm-quick-games-btn';
    quickGameBtn.textContent = '🎮 Ігри';
    quickGameBtn.addEventListener('click', () => { try { toggleGamesPicker(); } catch (_) {} });
    const quickNotesBtn = document.createElement('button');
    quickNotesBtn.id = 'mm-quick-cheat-btn';
    quickNotesBtn.type = 'button';
    quickNotesBtn.className = 'quick-btn';
    quickNotesBtn.style.cssText = 'flex:1;padding:5px 4px;font-size:11px;';
    quickNotesBtn.textContent = '📝 Шпора';
    quickNotesBtn.addEventListener('click', () => { try { toggleCheatSheet(); } catch (_) {} });
    quickExtrasRow.id = 'mm-quick-extras-row';
    quickExtrasRow.append(quickGameBtn, quickNotesBtn);

    const quickDragGrip = document.createElement('div');
    quickDragGrip.textContent = '⠿ Пульт';
    quickDragGrip.style.cssText = 'font-size:10px;font-weight:700;color:#94a3b8;text-align:center;cursor:move;touch-action:none;user-select:none;padding:2px 0 4px;border-bottom:1px solid rgba(255,255,255,0.08);width:100%;';
    quickIsland.append(quickDragGrip, quickCamBtn, quickMicBtn, quickChatBtn, quickSettingsBtn, quickExtrasRow, quickLeaveBtn);
    makeFloatingDraggable(quickIsland, quickDragGrip);

    const settingsModal = document.createElement('div');
    settingsModal.className = 'settings-modal';
    const settingsCard = document.createElement('div');
    settingsCard.className = 'settings-card';
    const settingsTitle = document.createElement('div');
    settingsTitle.className = 'settings-title mm-span-full';
    settingsTitle.textContent = `Налаштування ${CONFIG.APP_NAME || 'MeetMate'} · v${APP_VERSION}`;

    function makeField(labelText, type, value, placeholder = '') {
      const wrap = document.createElement('label');
      wrap.className = 'settings-field';
      const span = document.createElement('span');
      span.textContent = labelText;
      const input = document.createElement('input');
      input.type = type;
      input.value = value == null ? '' : String(value);
      if (placeholder) input.placeholder = placeholder;
      wrap.append(span, input);
      return { wrap, input };
    }

    const fAppName = makeField('Назва помічника', 'text', CONFIG.APP_NAME || 'MeetMate', 'MeetMate');
    const fCloudUrl = makeField('Cloud Server URL (опціонально — без ключів)', 'text', CONFIG.CLOUD_URL || '', 'https://meetmate.workers.dev');
    const fPairCode = makeField('Код прив’язки від бота (6 цифр)', 'text', '', '123456');
    const pairBtn = document.createElement('button');
    pairBtn.textContent = CONFIG.CLOUD_TOKEN ? '🔗 Cloud підключено ✅ (оновити)' : '🔗 Підключити через код';
    pairBtn.style.marginTop = '-4px';
    const fBot = makeField('Telegram BOT_TOKEN', 'password', CONFIG.BOT_TOKEN, '123456:ABC...');
    const fChat = makeField('Telegram CHAT_ID', 'text', CONFIG.CHAT_ID, '123456789');
    const fGem = makeField('GEMINI_API_KEY', 'password', CONFIG.GEMINI_API_KEY, 'AIza...');
    const fOpenRouter = makeField('OPENROUTER_API_KEY (необов.)', 'password', CONFIG.OPENROUTER_API_KEY, 'sk-or-v1-...');
    const fGroq = makeField('GROQ_API_KEY (необов.)', 'password', CONFIG.GROQ_API_KEY, 'gsk_...');
    const fName = makeField("Ім'я та прізвище в Meet", 'text', CONFIG.PARTICIPANT_NAME, 'Напр. Петренко Іван');
    const fTriggers = makeField('Тригери імені (автоматично — необов’язково)', 'text', (CONFIG.NAME_TRIGGERS || []).join(', '), 'Залиш порожнім — згенеруються самі');
    const autoTrigBtn = document.createElement('button');
    autoTrigBtn.textContent = '✨ Автопідбір варіацій імені (ІІ)';
    autoTrigBtn.style.marginTop = '-4px';
    const fSilence = makeField('Сповіщення про тишу (хв, 0=вимк)', 'number', CONFIG.SILENCE_ALERT_MIN);
    const fLobby = makeField('Таймаут лобі (хв)', 'number', CONFIG.LOBBY_TIMEOUT_MIN);

    const autoLeaveRow = document.createElement('label');
    autoLeaveRow.className = 'settings-row';
    const fAutoLeave = document.createElement('input');
    fAutoLeave.type = 'checkbox';
    fAutoLeave.checked = Boolean(CONFIG.AUTO_LEAVE_AT_END);
    const autoLeaveTxt = document.createElement('span');
    autoLeaveTxt.textContent = 'Автовихід у кінці уроку';
    autoLeaveRow.append(fAutoLeave, autoLeaveTxt);

    const pcModeRow = document.createElement('label');
    pcModeRow.className = 'settings-row';
    const fPcMode = document.createElement('input');
    fPcMode.type = 'checkbox';
    fPcMode.checked = Boolean(CONFIG.PC_MODE);
    const pcModeTxt = document.createElement('span');
    pcModeTxt.textContent = '💻 ПК-мод (кнопка «Слухати» — Whisper для Meet і Zoom)';
    pcModeRow.append(fPcMode, pcModeTxt);

    const settingsActions = document.createElement('div');
    settingsActions.className = 'settings-actions mm-span-full';
    const cancelSetBtn = document.createElement('button');
    cancelSetBtn.textContent = 'Скасувати';
    const saveSetBtn = document.createElement('button');
    saveSetBtn.className = 'on';
    saveSetBtn.textContent = 'Зберегти';
    settingsActions.append(cancelSetBtn, saveSetBtn);

    const openSchedBtn = document.createElement('button');
    openSchedBtn.className = 'quick-btn';
    openSchedBtn.textContent = '📅 Посилання і розклад';

    const expRow = document.createElement('div');
    expRow.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;';
    for (const [fmt, lbl] of [['html', '📄 Експорт HTML'], ['md', '📝 .MD'], ['txt', '📃 .TXT']]) {
      const eb = document.createElement('button');
      eb.type = 'button';
      eb.className = 'quick-btn';
      eb.style.cssText = 'flex:1;min-width:80px;font-size:11.5px;padding:6px 8px;';
      eb.textContent = lbl;
      eb.addEventListener('click', () => downloadWeeklyNotes(fmt));
      expRow.appendChild(eb);
    }

    const revokeBtn = document.createElement('button');
    revokeBtn.className = 'quick-btn';
    revokeBtn.textContent = '🚪 Відключити пристрій (скинути токен)';
    revokeBtn.style.display = CONFIG.CLOUD_TOKEN ? 'block' : 'none';
    revokeBtn.addEventListener('click', async () => {
      try {
        if (isCloudMode()) await cloudPost('/api/revoke', {}, 8000).catch(() => {});
      } catch (_) {}
      CONFIG.CLOUD_TOKEN = '';
      try {
        const s = typeof loadUserSettings === 'function' ? loadUserSettings() : {};
        s.CLOUD_TOKEN = '';
        if (typeof saveUserSettings === 'function') saveUserSettings(s);
      } catch (_) {}
      pairBtn.textContent = '🔗 Підключити через код';
      revokeBtn.style.display = 'none';
      setStatus('Пристрій відключено від Cloud', 'active');
    });

    const advKeysDetails = document.createElement('details');
    advKeysDetails.style.cssText = 'border:1px solid rgba(255,255,255,0.14);border-radius:10px;padding:8px 10px;background:rgba(255,255,255,0.03);';
    const advKeysSummary = document.createElement('summary');
    advKeysSummary.textContent = '🔑 Розширені ключі (свій бот / API)';
    advKeysSummary.style.cssText = 'cursor:pointer;font-size:12.5px;font-weight:700;color:#cbd5e1;user-select:none;';
    const advKeysBody = document.createElement('div');
    advKeysBody.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:8px;';
    advKeysBody.append(fBot.wrap, fChat.wrap, fGem.wrap, fOpenRouter.wrap, fGroq.wrap);
    advKeysDetails.append(advKeysSummary, advKeysBody);

    const hkDetails = document.createElement('details');
    hkDetails.style.cssText = 'border:1px solid rgba(255,255,255,0.14);border-radius:10px;padding:8px 10px;background:rgba(255,255,255,0.03);';
    const hkSummary = document.createElement('summary');
    hkSummary.textContent = '⌨️ Гарячі клавіші';
    hkSummary.style.cssText = 'cursor:pointer;font-size:12.5px;font-weight:700;color:#cbd5e1;user-select:none;';
    const hkBody = document.createElement('div');
    hkBody.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-top:8px;';
    const hkDefs = [
      ['hud', 'Вікно швидкої відповіді (HUD)'],
      ['explain', 'Пояснити поточне завдання'],
      ['mic', 'Мікрофон увімк./вимк.'],
      ['cam', 'Камера увімк./вимк.'],
      ['chat', 'Відкрити чат Meet'],
      ['hand', 'Підняти / опустити руку'],
      ['captions', 'Субтитри увімк./вимк.'],
      ['summary', 'Зробити конспект → TG'],
      ['sim', 'Тихий симулятор (🧪 Тест)'],
      ['leave', 'Вийти з конференції Meet'],
      ['help', 'Показати / сховати список клавіш']
    ];
    for (const [keyName, label] of hkDefs) {
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;';
      const lbl = document.createElement('span');
      lbl.textContent = label;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quick-btn';
      btn.style.cssText = 'min-width:128px;font-family:monospace;font-size:11.5px;padding:4px 8px;';
      btn.textContent = CONFIG.HOTKEYS[keyName] || 'Не призначено';
      btn.addEventListener('click', () => {
        btn.textContent = 'Натисни клавішу…';
        const onKey = ev => {
          ev.preventDefault();
          ev.stopPropagation();
          if (ev.key === 'Escape') {
            btn.textContent = CONFIG.HOTKEYS[keyName] || 'Не призначено';
            document.removeEventListener('keydown', onKey, true);
            return;
          }
          const combo = eventToCombo(ev);
          if (!combo) return;
          saveHotkeys({ [keyName]: combo });
          btn.textContent = combo;
          document.removeEventListener('keydown', onKey, true);
        };
        document.addEventListener('keydown', onKey, true);
      });
      row.append(lbl, btn);
      hkBody.appendChild(row);
    }
    const hkReset = document.createElement('button');
    hkReset.type = 'button';
    hkReset.className = 'quick-btn';
    hkReset.textContent = '↺ Скинути клавіші за замовчуванням';
    hkReset.addEventListener('click', () => {
      saveHotkeys({ hud: 'Ctrl+Shift+Q', explain: 'Ctrl+Shift+E', mic: 'Ctrl+Shift+M', cam: 'Ctrl+Shift+V', chat: 'Ctrl+Shift+C', hand: 'Ctrl+Shift+H', captions: 'Ctrl+Shift+S', summary: 'Ctrl+Shift+K', sim: 'Ctrl+Shift+T', leave: 'Ctrl+Shift+L', help: 'Alt+H' });
      const btns = hkBody.querySelectorAll('div button');
      hkDefs.forEach(([k], i) => { if (btns[i]) btns[i].textContent = CONFIG.HOTKEYS[k]; });
    });
    hkBody.appendChild(hkReset);
    hkDetails.append(hkSummary, hkBody);

    const curInitTheme = loadUiTheme();
    const modeSwitchWrap = document.createElement('div');
    modeSwitchWrap.className = 'mm-span-full';
    modeSwitchWrap.style.cssText = 'display:flex;gap:4px;padding:3px;border-radius:10px;background:rgba(15,23,42,0.7);border:1px solid rgba(255,255,255,0.12);';
    const modeSimpleBtn = document.createElement('button');
    modeSimpleBtn.type = 'button';
    modeSimpleBtn.textContent = '🟢 Спрощений';
    modeSimpleBtn.style.cssText = 'flex:1;padding:6px 8px;border-radius:8px;border:none;font-size:12px;font-weight:700;cursor:pointer;transition:all .16s ease;';
    const modeAdvBtn = document.createElement('button');
    modeAdvBtn.type = 'button';
    modeAdvBtn.textContent = '⚡ Просунутий';
    modeAdvBtn.style.cssText = 'flex:1;padding:6px 8px;border-radius:8px;border:none;font-size:12px;font-weight:700;cursor:pointer;transition:all .16s ease;';
    modeSwitchWrap.append(modeSimpleBtn, modeAdvBtn);

    // --- Photoshop-style HSV 2D Square Color Picker (Trusted Types safe, zero innerHTML) ---
    const hexToHsv = hex => {
      const hStr = /^#[0-9a-f]{6}$/i.test(String(hex || '')) ? hex : '#38bdf8';
      const r = parseInt(hStr.slice(1, 3), 16) / 255;
      const g = parseInt(hStr.slice(3, 5), 16) / 255;
      const b = parseInt(hStr.slice(5, 7), 16) / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
      let h = 0;
      if (d !== 0) {
        if (max === r) h = ((g - b) / d) % 6;
        else if (max === g) h = (b - r) / d + 2;
        else h = (r - g) / d + 4;
        h *= 60;
        if (h < 0) h += 360;
      }
      return { h, s: max === 0 ? 0 : d / max, v: max };
    };
    const hsvToHex = (h, s, v) => {
      const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
      let r = 0, g = 0, b = 0;
      if (h < 60) [r, g, b] = [c, x, 0];
      else if (h < 120) [r, g, b] = [x, c, 0];
      else if (h < 180) [r, g, b] = [0, c, x];
      else if (h < 240) [r, g, b] = [0, x, c];
      else if (h < 300) [r, g, b] = [x, 0, c];
      else [r, g, b] = [c, 0, x];
      const toH = n => Math.round((n + m) * 255).toString(16).padStart(2, '0');
      return `#${toH(r)}${toH(g)}${toH(b)}`;
    };

    const makeProColorPicker = (labelText, initialHex, onChange) => {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'display:flex;flex-direction:column;gap:6px;padding:7px;border-radius:9px;background:rgba(15,23,42,0.58);border:1px solid rgba(255,255,255,0.12);';

      const head = document.createElement('div');
      head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;';
      const lbl = document.createElement('span');
      lbl.textContent = labelText;
      lbl.style.cssText = 'font-size:11.5px;color:#e2e8f0;font-weight:700;';
      const right = document.createElement('div');
      right.style.cssText = 'display:flex;align-items:center;gap:5px;';
      const preview = document.createElement('span');
      preview.style.cssText = 'width:18px;height:18px;border-radius:5px;border:1px solid rgba(255,255,255,0.4);flex-shrink:0;';
      const hexInp = document.createElement('input');
      hexInp.type = 'text';
      hexInp.maxLength = 7;
      hexInp.style.cssText = 'width:70px;font-size:11px;font-family:monospace;padding:2px 5px;border-radius:5px;border:1px solid rgba(255,255,255,0.2);background:rgba(2,6,23,0.75);color:#f8fafc;text-align:center;';
      right.append(preview, hexInp);
      head.append(lbl, right);

      const svWrap = document.createElement('div');
      svWrap.style.cssText = 'position:relative;width:100%;height:112px;border-radius:7px;overflow:hidden;cursor:crosshair;touch-action:none;border:1px solid rgba(255,255,255,0.18);';
      const svCanvas = document.createElement('canvas');
      svCanvas.width = 220; svCanvas.height = 112;
      svCanvas.style.cssText = 'width:100%;height:100%;display:block;';
      const svKnob = document.createElement('div');
      svKnob.style.cssText = 'position:absolute;width:12px;height:12px;border-radius:50%;border:2px solid #fff;box-shadow:0 0 0 1px #000,0 2px 5px rgba(0,0,0,0.6);transform:translate(-50%,-50%);pointer-events:none;';
      svWrap.append(svCanvas, svKnob);

      const hueWrap = document.createElement('div');
      hueWrap.style.cssText = 'position:relative;width:100%;height:14px;border-radius:999px;cursor:ew-resize;touch-action:none;background:linear-gradient(to right,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00);border:1px solid rgba(255,255,255,0.2);';
      const hueKnob = document.createElement('div');
      hueKnob.style.cssText = 'position:absolute;top:50%;width:14px;height:14px;border-radius:50%;border:2px solid #fff;box-shadow:0 0 0 1px #000;transform:translate(-50%,-50%);pointer-events:none;';
      hueWrap.appendChild(hueKnob);

      const swRow = document.createElement('div');
      swRow.style.cssText = 'display:flex;gap:5px;flex-wrap:wrap;';

      let hsv = hexToHsv(initialHex);
      const drawSv = () => {
        try {
          const ctx = svCanvas.getContext('2d');
          if (!ctx) return;
          const w = svCanvas.width, h = svCanvas.height;
          ctx.fillStyle = `hsl(${Math.round(hsv.h)},100%,50%)`;
          ctx.fillRect(0, 0, w, h);
          const gW = ctx.createLinearGradient(0, 0, w, 0);
          gW.addColorStop(0, 'rgba(255,255,255,1)');
          gW.addColorStop(1, 'rgba(255,255,255,0)');
          ctx.fillStyle = gW;
          ctx.fillRect(0, 0, w, h);
          const gB = ctx.createLinearGradient(0, 0, 0, h);
          gB.addColorStop(0, 'rgba(0,0,0,0)');
          gB.addColorStop(1, 'rgba(0,0,0,1)');
          ctx.fillStyle = gB;
          ctx.fillRect(0, 0, w, h);
        } catch (_) {}
      };
      const render = (emit = false) => {
        const hex = hsvToHex(hsv.h, hsv.s, hsv.v);
        preview.style.background = hex;
        hexInp.value = hex;
        svKnob.style.left = `${(hsv.s * 100).toFixed(1)}%`;
        svKnob.style.top = `${((1 - hsv.v) * 100).toFixed(1)}%`;
        hueKnob.style.left = `${((hsv.h / 360) * 100).toFixed(1)}%`;
        hueKnob.style.background = `hsl(${Math.round(hsv.h)},100%,50%)`;
        drawSv();
        if (emit && onChange) onChange(hex);
      };

      const bindDrag = (el, handler) => {
        let dragging = false;
        const move = e => {
          if (!dragging) return;
          const rect = el.getBoundingClientRect();
          const cx = Math.max(0, Math.min(rect.width, e.clientX - rect.left));
          const cy = Math.max(0, Math.min(rect.height, e.clientY - rect.top));
          handler(rect.width ? cx / rect.width : 0, rect.height ? cy / rect.height : 0);
        };
        el.addEventListener('pointerdown', e => {
          dragging = true;
          try { el.setPointerCapture(e.pointerId); } catch (_) {}
          move(e);
        });
        el.addEventListener('pointermove', move);
        const stop = () => { dragging = false; };
        el.addEventListener('pointerup', stop);
        el.addEventListener('pointercancel', stop);
      };
      bindDrag(svWrap, (nx, ny) => { hsv.s = nx; hsv.v = 1 - ny; render(true); });
      bindDrag(hueWrap, nx => { hsv.h = Math.min(359.9, nx * 360); render(true); });

      hexInp.addEventListener('change', () => {
        const v = hexInp.value.trim();
        if (/^#[0-9a-f]{6}$/i.test(v)) { hsv = hexToHsv(v); render(true); }
      });

      ['#38bdf8', '#a855f7', '#10b981', '#f59e0b', '#f43f5e', '#facc15', '#ffffff'].forEach(hex => {
        const sw = document.createElement('button');
        sw.type = 'button';
        sw.title = hex;
        sw.style.cssText = `width:18px;height:18px;border-radius:50%;border:1px solid rgba(255,255,255,0.4);background:${hex};cursor:pointer;padding:0;`;
        sw.addEventListener('click', () => { hsv = hexToHsv(hex); render(true); });
        swRow.appendChild(sw);
      });

      render(false);
      wrap.append(head, svWrap, hueWrap, swRow);
      return { el: wrap, setHex: h => { hsv = hexToHsv(h); render(false); } };
    };

    const proPanel = document.createElement('div');
    proPanel.className = 'mm-span-full mm-pro-panel';
    proPanel.style.cssText = 'display:flex;flex-direction:column;gap:8px;border:1px solid rgba(56,189,248,0.35);border-radius:10px;padding:10px;background:rgba(14,165,233,0.06);';
    const proTitle = document.createElement('div');
    proTitle.textContent = '⚡ Просунуті налаштування (живий тюнінг)';
    const skinRow = document.createElement('div');
    skinRow.className = 'mm-span-full';
    skinRow.style.cssText = 'display:flex;align-items:center;gap:6px;padding:6px 8px;border-radius:9px;background:rgba(15,23,42,0.55);border:1px solid rgba(56,189,248,0.28);';
    const skinLbl = document.createElement('span');
    skinLbl.textContent = '🖥 Вид інтерфейсу:';
    skinLbl.style.cssText = 'font-size:11.5px;font-weight:700;color:#e0f2fe;flex:1;';
    const skinBtns = [];
    const syncSkinBtns = active => {
      skinBtns.forEach(([k, b]) => {
        const on = k === String(active || '1');
        b.style.borderColor = on ? 'rgba(56,189,248,0.95)' : 'rgba(255,255,255,0.18)';
        b.style.background = on ? 'rgba(14,165,233,0.32)' : 'rgba(255,255,255,0.05)';
      });
    };
    skinRow.appendChild(skinLbl);
    [['1', '1'], ['2', '2']].forEach(([sk, sl]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'quick-btn';
      b.style.cssText = 'padding:5px 9px;font-size:11px;font-weight:700;';
      b.textContent = sl;
      b.addEventListener('click', () => {
        syncSkinBtns(sk);
        saveUiTheme({ uiSkin: sk });
        try { setChipPetMood('ok', 1200, 'settings'); } catch (_) {}
      });
      skinBtns.push([sk, b]);
      skinRow.appendChild(b);
    });
    syncSkinBtns(curInitTheme.uiSkin || '1');
    proTitle.style.cssText = 'font-size:12px;font-weight:800;color:#7dd3fc;';

    const makeProSlider = (labelTxt, min, max, step, val, unit, onInput) => {
      const w = document.createElement('div');
      const lbl = document.createElement('div');
      lbl.textContent = `${labelTxt}: ${val}${unit}`;
      lbl.style.cssText = 'font-size:11.5px;color:#e2e8f0;margin-bottom:2px;';
      const r = document.createElement('input');
      r.type = 'range'; r.min = String(min); r.max = String(max); r.step = String(step); r.value = String(val);
      r.style.width = '100%';
      r.addEventListener('input', () => {
        lbl.textContent = `${labelTxt}: ${r.value}${unit}`;
        onInput(Number(r.value));
      });
      w.append(lbl, r);
      return { el: w, setVal: v => { r.value = String(v); lbl.textContent = `${labelTxt}: ${v}${unit}`; } };
    };

    const makeProSec = txt => {
      const d = document.createElement('div');
      d.textContent = txt;
      d.style.cssText = 'font-size:11.5px;font-weight:700;color:#7dd3fc;margin-top:4px;padding-top:7px;border-top:1px solid rgba(255,255,255,0.12);';
      return d;
    };

    // Section 1: Real Trigger & Response Logic
    const secLogic = makeProSec('🎯 Реагування і анти-спам');
    const pCooldown = makeProSlider('Кулдаун тригера імені', 5, 90, 1, Number(curInitTheme.cooldownSec) || CONFIG.COOLDOWN_SEC || 12, ' с', v => {
      CONFIG.COOLDOWN_SEC = v;
      saveSettingsObject({ COOLDOWN_SEC: v });
      saveUiTheme({ cooldownSec: v });
    });
    const pRollCd = makeProSlider('Кулдаун переклички', 30, 300, 10, Number(curInitTheme.rollcallCooldownSec) || CONFIG.ROLLCALL_COOLDOWN_SEC || 180, ' с', v => {
      CONFIG.ROLLCALL_COOLDOWN_SEC = v;
      saveSettingsObject({ ROLLCALL_COOLDOWN_SEC: v });
      saveUiTheme({ rollcallCooldownSec: v });
    });

    // Section 2: Whisper VAD
    const secVad = makeProSec('🎙 Whisper VAD (чутливість мовлення)');
    const pVad = makeProSlider('Поріг шуму VAD', 0.005, 0.045, 0.001, curInitTheme.vadThreshold || 0.015, '', v => saveUiTheme({ vadThreshold: v }));
    const pSil = makeProSlider('Пауза кінця фрази', 300, 1500, 50, curInitTheme.vadSilenceMs || 650, ' мс', v => saveUiTheme({ vadSilenceMs: v }));
    const pMax = makeProSlider('Макс. шматок аудіо', 6, 20, 1, curInitTheme.vadMaxChunkSec || 12, ' с', v => saveUiTheme({ vadMaxChunkSec: v }));

    // Section 3: Deep UI Styling + Photoshop Accent Picker
    const secStyle = makeProSec('🎨 Стиль панелей (живий вигляд)');
    const pBlur = makeProSlider('Розмиття скла (blur)', 0, 24, 1, Number.isFinite(Number(curInitTheme.blurPx)) ? curInitTheme.blurPx : 12, 'px', v => saveUiTheme({ blurPx: v }));
    const pRad = makeProSlider('Заокруглення кутів', 6, 26, 1, Number.isFinite(Number(curInitTheme.radiusPx)) ? curInitTheme.radiusPx : 14, 'px', v => saveUiTheme({ radiusPx: v }));
    const pBorder = makeProSlider('Товщина рамки', 0, 4, 1, Number.isFinite(Number(curInitTheme.borderWidthPx)) ? curInitTheme.borderWidthPx : 1, 'px', v => saveUiTheme({ borderWidthPx: v }));
    const pGlow = makeProSlider('Сила свічення панелей', 0, 100, 5, Number.isFinite(Number(curInitTheme.glowStrength)) ? curInitTheme.glowStrength : 35, '%', v => saveUiTheme({ glowStrength: v }));

    const fontRow = document.createElement('div');
    fontRow.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;';
    const fontBtns = [];
    const syncFontBtns = active => {
      fontBtns.forEach(([k, b]) => {
        const on = k === active;
        b.style.borderColor = on ? 'rgba(56,189,248,0.9)' : 'rgba(255,255,255,0.16)';
        b.style.background = on ? 'rgba(56,189,248,0.22)' : 'rgba(255,255,255,0.05)';
      });
    };
    [
      ['default', 'Стандарт'],
      ['jetbrains', 'JetBrains Mono'],
      ['inter', 'Inter'],
      ['space', 'Space Grotesk'],
      ['rubik', 'Rubik'],
      ['press', 'Pixel'],
      ['mono', 'Mono'],
      ['custom', 'Свій']
    ].forEach(([k, lbl]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'quick-btn';
      b.style.cssText = 'flex:1;min-width:56px;padding:4px 6px;font-size:11px;';
      b.textContent = lbl;
      b.addEventListener('click', () => {
        syncFontBtns(k);
        saveUiTheme({ fontFamilyPreset: k });
      });
      fontBtns.push([k, b]);
      fontRow.appendChild(b);
    });
    syncFontBtns(curInitTheme.fontFamilyPreset || 'default');
    const fontFileRow = document.createElement('div');
    fontFileRow.style.cssText = 'display:flex;gap:6px;align-items:center;';
    const fontFileLbl = document.createElement('label');
    fontFileLbl.textContent = curInitTheme.customFontName ? `🔤 ${curInitTheme.customFontName.slice(0, 24)}` : '🔤 Завантажити шрифт (.ttf/.otf/.woff2)';
    fontFileLbl.style.cssText = 'flex:1;text-align:center;border:1px solid rgba(56,189,248,0.35);background:rgba(56,189,248,0.12);padding:5px;border-radius:8px;cursor:pointer;font-weight:700;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
    const fontFileInp = document.createElement('input');
    fontFileInp.type = 'file';
    fontFileInp.accept = '.ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2';
    fontFileInp.style.display = 'none';
    fontFileInp.addEventListener('change', async ev => {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!file) return;
      if (file.size > 10 * 1024 * 1024) {
        alert('Шрифт завеликий (макс. 10 МБ).');
        return;
      }
      try {
        const buf = await file.arrayBuffer();
        await fontDbPut(buf, file.name);
        await loadCustomFontFromBuffer(buf);
        fontFileLbl.textContent = `🔤 ${file.name.slice(0, 24)}`;
        syncFontBtns('custom');
        saveUiTheme({ fontFamilyPreset: 'custom', customFontName: file.name });
      } catch (err) {
        alert('Не вдалося завантажити шрифт: ' + ((err && err.message) || err));
      }
    });
    fontFileLbl.appendChild(fontFileInp);
    const fontClearBtn = document.createElement('button');
    fontClearBtn.type = 'button';
    fontClearBtn.className = 'quick-btn';
    fontClearBtn.textContent = '✕';
    fontClearBtn.title = 'Видалити свій шрифт';
    fontClearBtn.addEventListener('click', () => {
      fontDbClear().catch(() => {});
      fontFileLbl.textContent = '🔤 Завантажити шрифт (.ttf/.otf/.woff2)';
      syncFontBtns('default');
      saveUiTheme({ fontFamilyPreset: 'default', customFontName: '' });
    });
    fontFileRow.append(fontFileLbl, fontClearBtn);

    const accPicker = makeProColorPicker('Колір акценту інтерфейсу', curInitTheme.accentColor || '#38bdf8', hex => {
      saveUiTheme({ accentColor: hex });
    });

    // Section 4: Alert sound
    const sndSep = makeProSec('🔔 Звук сповіщення (коли назвали ім’я)');
    const sndRow = document.createElement('div');
    sndRow.style.cssText = 'display:flex;gap:6px;align-items:center;';
    const sndSel = document.createElement('select');
    sndSel.style.cssText = 'flex:1;font-size:11.5px;padding:5px 7px;border-radius:7px;border:1px solid rgba(255,255,255,0.18);background:rgba(15,23,42,0.85);color:#f8fafc;';
    [
      ['pixel', '🎮 Піксельний пінг (Чіп)'],
      ['chime', '🔔 Дзвіночок (м’який)'],
      ['soft', '🫧 Тихий клік (навушники)'],
      ['radar', '📡 Радар (подвійний)'],
      ['off', '🔇 Без звуку']
    ].forEach(([val, txt]) => {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = txt;
      sndSel.appendChild(opt);
    });
    sndSel.value = curInitTheme.alertSoundEnabled === false ? 'off' : (curInitTheme.alertSoundType || 'pixel');
    sndSel.addEventListener('change', () => {
      const v = sndSel.value;
      if (v === 'off') saveUiTheme({ alertSoundEnabled: false, alertSoundType: 'pixel' });
      else {
        saveUiTheme({ alertSoundEnabled: true, alertSoundType: v });
        try { playAlertSound(v); } catch (_) {}
      }
    });
    const sndTestBtn = document.createElement('button');
    sndTestBtn.type = 'button';
    sndTestBtn.className = 'quick-btn';
    sndTestBtn.textContent = '🔊 Тест';
    sndTestBtn.addEventListener('click', () => {
      try { playAlertSound(sndSel.value === 'off' ? 'pixel' : sndSel.value); } catch (_) {}
    });
    sndRow.append(sndSel, sndTestBtn);
    const pSndVol = makeProSlider('Гучність сигналу', 5, 100, 5, Number.isFinite(Number(curInitTheme.alertSoundVolume)) ? curInitTheme.alertSoundVolume : 45, '%', v => saveUiTheme({ alertSoundVolume: v }));

    // Section 5: Editable cursor trail + Photoshop HSV color picker
    const trSep = makeProSec('✨ Слід за курсором (живий тюнінг)');
    const trEnableRow = document.createElement('label');
    trEnableRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11.5px;color:#e2e8f0;cursor:pointer;';
    const trEnableTxt = document.createElement('span');
    trEnableTxt.textContent = 'Увімкнути слід (працює при русі миші)';
    const trEnableChk = document.createElement('input');
    trEnableChk.type = 'checkbox';
    trEnableChk.checked = Boolean(curInitTheme.cursorTrailEnabled);
    trEnableChk.addEventListener('change', () => saveUiTheme({ cursorTrailEnabled: trEnableChk.checked }));
    trEnableRow.append(trEnableTxt, trEnableChk);

    const trFxRow = document.createElement('div');
    trFxRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;';
    const trFxBtns = [];
    const syncTrFxBtns = active => {
      trFxBtns.forEach(([k, b]) => {
        const on = k === active;
        b.style.borderColor = on ? 'rgba(56,189,248,0.9)' : 'rgba(255,255,255,0.16)';
        b.style.background = on ? 'rgba(56,189,248,0.22)' : 'rgba(255,255,255,0.05)';
      });
    };
    [['dots', 'Крапки'], ['sparks', 'Іскри'], ['ring', 'Кільця'], ['neon', 'Неон']].forEach(([k, lbl]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'quick-btn';
      b.style.cssText = 'flex:1;min-width:54px;padding:4px 6px;font-size:11px;';
      b.textContent = lbl;
      b.addEventListener('click', () => {
        syncTrFxBtns(k);
        trEnableChk.checked = true;
        saveUiTheme({ cursorTrailEffect: k, cursorTrailEnabled: true });
      });
      trFxBtns.push([k, b]);
      trFxRow.appendChild(b);
    });
    syncTrFxBtns(curInitTheme.cursorTrailEffect || 'dots');

    const pTrInt = makeProSlider('Щільність (інтервал)', 10, 90, 2, Number(curInitTheme.cursorTrailIntervalMs) || 22, ' мс', v => saveUiTheme({ cursorTrailIntervalMs: v }));
    const pTrDur = makeProSlider('Тривалість сліду', 180, 1200, 20, Number(curInitTheme.cursorTrailDurationMs) || 420, ' мс', v => saveUiTheme({ cursorTrailDurationMs: v }));
    const pTrSize = makeProSlider('Розмір частинок', 4, 24, 1, Number(curInitTheme.cursorTrailSizePx) || 8, 'px', v => saveUiTheme({ cursorTrailSizePx: v }));
    const trPicker = makeProColorPicker('Колір сліду за курсором', curInitTheme.cursorTrailColor || '#38bdf8', hex => {
      saveUiTheme({ cursorTrailColor: hex });
    });

    // Section 5b: Interface Spacing & Layout (for PC / tablet)
    const secLayout = makeProSec('📐 Розмітка і відступи інтерфейсу');
    const pWideW = makeProSlider('Ширина вікна (ПК)', 620, 1060, 10, Number(curInitTheme.uiWideWidthPx) || 760, 'px', v => saveUiTheme({ uiWideWidthPx: v }));
    const pGap = makeProSlider('Відступ між блоками (gap)', 2, 20, 1, Number.isFinite(Number(curInitTheme.uiGapPx)) ? curInitTheme.uiGapPx : 6, 'px', v => saveUiTheme({ uiGapPx: v }));
    const pPad = makeProSlider('Внутрішній відступ (padding)', 6, 24, 1, Number.isFinite(Number(curInitTheme.uiPadPx)) ? curInitTheme.uiPadPx : 12, 'px', v => saveUiTheme({ uiPadPx: v }));
    const colRow = document.createElement('div');
    colRow.style.cssText = 'display:flex;gap:5px;align-items:center;';
    const colLbl = document.createElement('span');
    colLbl.textContent = 'Колонки (ПК):';
    colLbl.style.cssText = 'font-size:11.5px;color:#e2e8f0;margin-right:4px;';
    const colBtns = [];
    const syncColBtns = active => {
      colBtns.forEach(([n, b]) => {
        const on = n === active;
        b.style.borderColor = on ? 'rgba(56,189,248,0.9)' : 'rgba(255,255,255,0.16)';
        b.style.background = on ? 'rgba(56,189,248,0.22)' : 'rgba(255,255,255,0.05)';
      });
    };
    colRow.appendChild(colLbl);
    [1, 2, 3].forEach(n => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'quick-btn';
      b.style.cssText = 'flex:1;padding:4px 6px;font-size:11px;';
      b.textContent = `${n}`;
      b.addEventListener('click', () => {
        syncColBtns(n);
        saveUiTheme({ uiWideCols: n });
      });
      colBtns.push([n, b]);
      colRow.appendChild(b);
    });
    syncColBtns(Math.max(1, Math.min(3, Number(curInitTheme.uiWideCols) || 2)));

    const syncMzBtn = document.createElement('button');
    syncMzBtn.type = 'button';
    syncMzBtn.className = 'quick-btn';
    syncMzBtn.textContent = '🔄 Синхронізувати налаштування Meet ↔ Zoom';
    syncMzBtn.addEventListener('click', () => {
      const fresh = loadUiTheme();
      STATE._stickerObjectUrl = '';
      STATE._stickerLoaded = false;
      STATE._customFontLoaded = false;
      applyUiTheme(fresh);
      syncColBtns(Math.max(1, Math.min(3, Number(fresh.uiWideCols) || 2)));
      pWideW.setVal(Number(fresh.uiWideWidthPx) || 760);
      pGap.setVal(Number.isFinite(Number(fresh.uiGapPx)) ? fresh.uiGapPx : 6);
      pPad.setVal(Number.isFinite(Number(fresh.uiPadPx)) ? fresh.uiPadPx : 12);
      alert('Синхронізовано з загального сховища Tampermonkey (Meet ↔ Zoom)!');
    });

    // Section 5c: Collapsible Extras (Cheat Sheet + Games)
    const extrasDetails = document.createElement('details');
    extrasDetails.className = 'mm-span-full';
    extrasDetails.style.cssText = 'margin-top:4px;border:1px solid rgba(56,189,248,0.28);border-radius:9px;padding:7px 9px;background:rgba(15,23,42,0.45);';
    const extrasSum = document.createElement('summary');
    extrasSum.textContent = '🎮 Налаштування доп. (Шпаргалка та Ігри)';
    extrasSum.style.cssText = 'cursor:pointer;font-size:12px;font-weight:800;color:#7dd3fc;user-select:none;';
    const extrasBody = document.createElement('div');
    extrasBody.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:8px;';

    const makeSimpleSw = (txt, init, onCh) => {
      const r = document.createElement('div');
      r.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;cursor:pointer;user-select:none;';
      const l = document.createElement('span');
      l.textContent = txt; l.style.cssText = 'font-size:11.5px;color:#e2e8f0;flex:1;';
      const tr = document.createElement('button');
      tr.type = 'button'; tr.setAttribute('role', 'switch');
      tr.style.cssText = 'position:relative;width:36px;height:20px;border-radius:999px;border:1px solid rgba(255,255,255,0.2);padding:0;cursor:pointer;transition:background .16s ease;flex-shrink:0;';
      const th = document.createElement('span');
      th.style.cssText = 'position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;transition:transform .16s ease;pointer-events:none;';
      tr.appendChild(th);
      let c = Boolean(init);
      const paint = (v, emit) => {
        c = Boolean(v);
        tr.setAttribute('aria-checked', String(c));
        tr.style.background = c ? 'rgba(14,165,233,0.92)' : 'rgba(148,163,184,0.25)';
        th.style.transform = c ? 'translateX(16px)' : 'translateX(0)';
        if (emit) onCh(c);
      };
      paint(c, false);
      const flip = () => paint(!c, true);
      tr.addEventListener('click', ev => { ev.stopPropagation(); flip(); });
      r.addEventListener('click', flip);
      r.append(l, tr);
      return r;
    };

    const swCheat = makeSimpleSw('📝 Кнопка «Шпора» у Пульті', curInitTheme.showCheatBtn !== false, v => saveUiTheme({ showCheatBtn: v }));
    const swGames = makeSimpleSw('🎮 Кнопка «Ігри» у Пульті', curInitTheme.showGamesBtn !== false, v => saveUiTheme({ showGamesBtn: v }));

    const gameWinDetails = document.createElement('details');
    gameWinDetails.style.cssText = 'border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:6px 8px;background:rgba(2,6,23,0.4);';
    const gameWinSum = document.createElement('summary');
    gameWinSum.textContent = '⚙️ Налаштування вікна гри';
    gameWinSum.style.cssText = 'cursor:pointer;font-size:11.5px;font-weight:700;color:#cbd5e1;user-select:none;';
    const gameWinBody = document.createElement('div');
    gameWinBody.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-top:7px;';
    const pGameScale = makeProSlider('Розмір вікна гри', 75, 150, 5, Number(curInitTheme.gameScalePct) || 100, '%', v => saveUiTheme({ gameScalePct: v }));
    const pGameOp = makeProSlider('Прозорість вікна гри', 40, 100, 5, Number(curInitTheme.gameOpacityPct) || 95, '%', v => saveUiTheme({ gameOpacityPct: v }));
    const swGameAutoHide = makeSimpleSw('Згортати гру при виклику на ім’я', curInitTheme.gameAutoHideOnCall !== false, v => saveUiTheme({ gameAutoHideOnCall: v }));
    const inpModeRow = document.createElement('div');
    inpModeRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;';
    const inpModeLbl = document.createElement('div');
    inpModeLbl.textContent = 'Керування іграми:';
    inpModeLbl.style.cssText = 'font-size:11px;color:#cbd5e1;width:100%;';
    inpModeRow.appendChild(inpModeLbl);
    const inpBtns = [];
    const syncInpBtns = active => {
      inpBtns.forEach(([k, b]) => {
        const on = k === (active || 'auto');
        b.style.borderColor = on ? 'rgba(56,189,248,0.95)' : 'rgba(255,255,255,0.16)';
        b.style.background = on ? 'rgba(14,165,233,0.28)' : 'rgba(255,255,255,0.05)';
      });
    };
    [['auto', 'Авто'], ['keyboard', 'Клавіатура'], ['mouse', 'Миша'], ['touch', 'Сенсор']].forEach(([k, lbl]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'quick-btn';
      b.style.cssText = 'flex:1;min-width:54px;padding:4px 5px;font-size:10.5px;';
      b.textContent = lbl;
      b.addEventListener('click', () => {
        syncInpBtns(k);
        saveUiTheme({ gameInputMode: k });
      });
      inpBtns.push([k, b]);
      inpModeRow.appendChild(b);
    });
    syncInpBtns(curInitTheme.gameInputMode || 'auto');
    gameWinBody.append(pGameScale.el, pGameOp.el, swGameAutoHide, inpModeRow);
    gameWinDetails.append(gameWinSum, gameWinBody);

    const gamePickDetails = document.createElement('details');
    gamePickDetails.style.cssText = 'border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:6px 8px;background:rgba(2,6,23,0.4);';
    const gamePickSum = document.createElement('summary');
    gamePickSum.textContent = '✅ Вибір ігор для меню «Пульт → Ігри»';
    gamePickSum.style.cssText = 'cursor:pointer;font-size:11.5px;font-weight:700;color:#cbd5e1;user-select:none;';
    const gamePickBody = document.createElement('div');
    gamePickBody.style.cssText = 'display:flex;flex-direction:column;gap:5px;margin-top:7px;font-size:11.5px;';
    const curGames = { g2048: true, snake: true, ttt: true, pong: true, ...(curInitTheme.enabledGames || {}) };
    [
      ['g2048', '🎮 2048'],
      ['snake', '🐍 Змійка (Nokia класика)'],
      ['ttt', '❌⭕ Хрестики-нулики (HARD ШІ)'],
      ['pong', '🏓 Пінг-Понг (швидкий бот)'],
      ['mines', '💣 Сапер (7×7)'],
      ['react', '⚡ Реакція (тест мс)']
    ].forEach(([gk, glbl]) => {
      const row = document.createElement('label');
      row.style.cssText = 'display:flex;align-items:center;gap:7px;cursor:pointer;color:#e2e8f0;';
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = curGames[gk] !== false;
      chk.addEventListener('change', () => {
        const latest = loadUiTheme();
        const eg = { g2048: true, snake: true, ttt: true, pong: true, ...(latest.enabledGames || {}) };
        eg[gk] = chk.checked;
        saveUiTheme({ enabledGames: eg });
      });
      const tx = document.createElement('span');
      tx.textContent = glbl;
      row.append(chk, tx);
      gamePickBody.appendChild(row);
    });
    gamePickDetails.append(gamePickSum, gamePickBody);

    extrasBody.append(swCheat, swGames, gameWinDetails, gamePickDetails);
    extrasDetails.append(extrasSum, extrasBody);

    // Section 6: Theme JSON export/import
    const profSep = makeProSec('📦 Перенесення на інший пристрій / Профіль');
    const profRow = document.createElement('div');
    profRow.style.cssText = 'display:flex;gap:6px;';
    const expThemeBtn = document.createElement('button');
    expThemeBtn.type = 'button';
    expThemeBtn.className = 'quick-btn';
    expThemeBtn.style.flex = '1';
    expThemeBtn.textContent = '📤 Експорт теми';
    expThemeBtn.addEventListener('click', async () => {
      const safe = { ...loadUiTheme() };
      delete safe.stickerImg;
      const json = JSON.stringify(safe);
      try {
        await navigator.clipboard.writeText(json);
        alert('Тему скопійовано в буфер обміну!');
      } catch (_) {
        window.prompt('Скопіюй JSON теми:', json);
      }
    });
    const impThemeBtn = document.createElement('button');
    impThemeBtn.type = 'button';
    impThemeBtn.className = 'quick-btn';
    impThemeBtn.style.flex = '1';
    impThemeBtn.textContent = '📥 Імпорт теми';
    impThemeBtn.addEventListener('click', () => {
      const raw = window.prompt('Встав JSON теми від друга:');
      if (!raw || !raw.trim()) return;
      try {
        const parsed = JSON.parse(raw.trim());
        if (!parsed || typeof parsed !== 'object') throw new Error('Невірний формат');
        const allowed = {};
        Object.keys(DEFAULT_UI_THEME).forEach(k => {
          if (k === 'stickerImg') return;
          if (Object.prototype.hasOwnProperty.call(parsed, k)) allowed[k] = parsed[k];
        });
        saveUiTheme(allowed);
        alert('Тему застосовано! Онови сторінку для повної синхронізації.');
      } catch (err) {
        alert('Помилка імпорту теми: ' + ((err && err.message) || err));
      }
    });
    profRow.append(expThemeBtn, impThemeBtn);

    const proResetBtn = document.createElement('button');
    proResetBtn.type = 'button';
    proResetBtn.className = 'quick-btn';
    proResetBtn.textContent = '↺ Скинути просунуті до стандартних';
    proResetBtn.addEventListener('click', () => {
      pCooldown.setVal(12); CONFIG.COOLDOWN_SEC = 12;
      pRollCd.setVal(180); CONFIG.ROLLCALL_COOLDOWN_SEC = 180;
      pVad.setVal(0.015); pSil.setVal(650); pMax.setVal(12);
      pBlur.setVal(12); pRad.setVal(14); pBorder.setVal(1); pGlow.setVal(35);
      syncFontBtns('default');
      accPicker.setHex('#38bdf8');
      sndSel.value = 'pixel'; pSndVol.setVal(45);
      trEnableChk.checked = false; syncTrFxBtns('dots');
      pTrInt.setVal(22); pTrDur.setVal(420); pTrSize.setVal(8);
      trPicker.setHex('#38bdf8');
      saveSettingsObject({ COOLDOWN_SEC: 12, ROLLCALL_COOLDOWN_SEC: 180 });
      saveUiTheme({
        cooldownSec: 12, rollcallCooldownSec: 180,
        vadThreshold: 0.015, vadSilenceMs: 650, vadMaxChunkSec: 12,
        blurPx: 6, radiusPx: 14, borderWidthPx: 1, glowStrength: 35,
        fontFamilyPreset: 'default', accentColor: '#38bdf8',
        alertSoundEnabled: true, alertSoundType: 'pixel', alertSoundVolume: 45,
        cursorTrailEnabled: false, cursorTrailEffect: 'dots', cursorTrailColor: '#38bdf8',
        cursorTrailIntervalMs: 22, cursorTrailDurationMs: 420, cursorTrailSizePx: 8,
        uiWideWidthPx: 760, uiGapPx: 6, uiPadPx: 12, uiWideCols: 2
      });
    });

    const makeProCard = (...nodes) => {
      const card = document.createElement('div');
      card.className = 'mm-pro-card';
      card.style.cssText = 'display:flex;flex-direction:column;gap:7px;padding:9px 10px;border-radius:10px;background:rgba(15,23,42,0.55);border:1px solid rgba(255,255,255,0.09);box-sizing:border-box;min-width:0;';
      card.append(...nodes);
      return card;
    };

    const cardLogic = makeProCard(secLogic, pCooldown.el, pRollCd.el);
    const cardVad = makeProCard(secVad, pVad.el, pSil.el, pMax.el);
    const cardStyle = makeProCard(secStyle, pBlur.el, pRad.el, pBorder.el, pGlow.el, fontRow, fontFileRow, accPicker.el);
    const cardSnd = makeProCard(sndSep, sndRow, pSndVol.el);
    const cardTrail = makeProCard(
      (() => { const d = document.createElement('details'); d.style.cssText = 'border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:6px 8px;background:rgba(2,6,23,0.35);'; const s = document.createElement('summary'); s.textContent = '✨ Слід за курсором / дотиком'; s.style.cssText = 'cursor:pointer;font-size:11.5px;font-weight:700;color:#7dd3fc;user-select:none;'; const b = document.createElement('div'); b.style.cssText = 'display:flex;flex-direction:column;gap:7px;margin-top:8px;'; b.append(trEnableRow, trFxRow, pTrInt.el, pTrDur.el, pTrSize.el, trPicker.el); d.append(s, b); return d; })()
    );
    const cardLayout = makeProCard(secLayout, pWideW.el, pGap.el, pPad.el, colRow, syncMzBtn);
    const fullBakRow = document.createElement('div');
    fullBakRow.style.cssText = 'display:flex;gap:6px;';
    const expAllBtn = document.createElement('button');
    expAllBtn.type = 'button';
    expAllBtn.className = 'quick-btn';
    expAllBtn.style.cssText = 'flex:1;border-color:rgba(16,185,129,0.45);background:rgba(16,185,129,0.14);font-weight:700;';
    expAllBtn.textContent = '💾 Експорт усе (файл)';
    expAllBtn.addEventListener('click', async () => {
      try {
        const safeCfg = {
          APP_NAME: CONFIG.APP_NAME,
          PARTICIPANT_NAME: CONFIG.PARTICIPANT_NAME,
          NAME_TRIGGERS: CONFIG.NAME_TRIGGERS,
          LESSON_SCHEDULE: CONFIG.LESSON_SCHEDULE,
          SILENCE_ALERT_MIN: CONFIG.SILENCE_ALERT_MIN,
          LOBBY_TIMEOUT_MIN: CONFIG.LOBBY_TIMEOUT_MIN,
          AUTO_LEAVE_AT_END: CONFIG.AUTO_LEAVE_AT_END,
          PC_MODE: CONFIG.PC_MODE,
          COOLDOWN_SEC: CONFIG.COOLDOWN_SEC,
          ROLLCALL_COOLDOWN_SEC: CONFIG.ROLLCALL_COOLDOWN_SEC,
          HOTKEYS: CONFIG.HOTKEYS,
          CURRENT_WEEK_TYPE: CONFIG.CURRENT_WEEK_TYPE
        };
        const theme = loadUiTheme();
        let sharedAnim = '';
        try {
          if (typeof GM_getValue === 'function') sharedAnim = String(GM_getValue('meetmate_shared_sticker_anim', '') || '');
        } catch (_) {}
        if (!sharedAnim) {
          try {
            const db = await openStickerDb();
            const rec = await new Promise((res, rej) => {
              const req = db.transaction('kv', 'readonly').objectStore('kv').get('corner_sticker');
              req.onsuccess = () => res(req.result || null);
              req.onerror = () => rej(req.error);
            });
            if (rec && rec.blob && rec.blob.size <= 6 * 1024 * 1024) {
              const dataUrl = await blobToDataUrl(rec.blob);
              sharedAnim = JSON.stringify({ dataUrl, kind: rec.kind || 'image', mime: rec.mime || rec.blob.type || '', updatedAt: Date.now() });
            }
          } catch (_) {}
        }
        let cheatNotes = '';
        try {
          cheatNotes = (typeof GM_getValue === 'function') ? String(GM_getValue('meetmate_cheat_notes', '') || '') : (localStorage.getItem('meetmate_cheat_notes') || '');
        } catch (_) {}
        const backup = {
          _meetmateBackup: 1,
          version: APP_VERSION,
          exportedAt: new Date().toISOString(),
          config: safeCfg,
          theme,
          sharedAnim,
          cheatNotes
        };
        const json = JSON.stringify(backup);
        downloadTextFile(`meetmate-backup-v${APP_VERSION}.json`, json);
        setStatus('Бекап збережено (без API-ключів) ✅', 'active');
      } catch (err) {
        alert('Помилка експорту: ' + ((err && err.message) || err));
      }
    });

    const impAllLbl = document.createElement('label');
    impAllLbl.textContent = '📂 Імпорт усе (файл)';
    impAllLbl.style.cssText = 'flex:1;text-align:center;border:1px solid rgba(56,189,248,0.45);background:rgba(56,189,248,0.14);padding:6px;border-radius:8px;cursor:pointer;font-weight:700;font-size:11.5px;display:flex;align-items:center;justify-content:center;';
    const impAllInp = document.createElement('input');
    impAllInp.type = 'file';
    impAllInp.accept = '.json,application/json';
    impAllInp.style.display = 'none';
    impAllInp.addEventListener('change', async ev => {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const data = JSON.parse(text);
        if (!data || !data._meetmateBackup) throw new Error('Це не файл бекапу MeetMate.');
        if (data.config && typeof data.config === 'object') {
          Object.assign(CONFIG, data.config);
          saveSettingsObject(data.config);
        }
        if (data.sharedAnim && typeof data.sharedAnim === 'string') {
          try {
            if (typeof GM_setValue === 'function') GM_setValue('meetmate_shared_sticker_anim', data.sharedAnim);
            const parsed = JSON.parse(data.sharedAnim);
            if (parsed && parsed.dataUrl) {
              const blob = dataUrlToBlob(parsed.dataUrl, parsed.mime);
              if (blob) await stickerDbPut(blob, parsed.kind || 'image', parsed.mime || blob.type || '');
            }
          } catch (_) {}
        }
        if (typeof data.cheatNotes === 'string') {
          try {
            if (typeof GM_setValue === 'function') GM_setValue('meetmate_cheat_notes', data.cheatNotes);
            else localStorage.setItem('meetmate_cheat_notes', data.cheatNotes);
          } catch (_) {}
        }
        if (data.theme && typeof data.theme === 'object') {
          STATE._stickerObjectUrl = '';
          STATE._stickerLoaded = false;
          saveUiTheme(data.theme);
        }
        alert('✅ Усе перенесено (розклад, налаштування, гіфки, шпаргалка)! Онови сторінку для повного оновлення меню.');
      } catch (err) {
        alert('Помилка імпорту: ' + ((err && err.message) || err));
      }
    });
    impAllLbl.appendChild(impAllInp);
    fullBakRow.append(expAllBtn, impAllLbl);

    const cardProf = makeProCard(profSep, fullBakRow, profRow, proResetBtn);

    // Dedicated visible Chip Pet settings card right inside Pro Settings too!
    const cardChip = makeProCard(
      (() => { const h = document.createElement('div'); h.textContent = '👾 Живий реактивний Чіп'; h.style.cssText = 'font-size:11.5px;font-weight:700;color:#7dd3fc;'; return h; })(),
      makeSimpleSw('🐾 Увімкнути Масю (живий компаньйон)', curInitTheme.masyaEnabled !== false, v => { saveUiTheme({ masyaEnabled: v }); try { applyMasyaPet(); } catch (_) {} }),
      makeProSlider('Розмір Масі', 72, 180, 4, Number(curInitTheme.masyaSize) || 116, 'px', v => { saveUiTheme({ masyaSize: v }); try { applyMasyaPet(); } catch (_) {} }).el,
      makeSimpleSw('Увімкнути живого Чіпа', Boolean(curInitTheme.chipPetEnabled), v => saveUiTheme({ chipPetEnabled: v })),
      makeSimpleSw('Моргання дисплея', curInitTheme.chipPetBlink !== false, v => saveUiTheme({ chipPetBlink: v })),
      makeSimpleSw('Тремтіння при тривозі', curInitTheme.chipPetShake !== false, v => saveUiTheme({ chipPetShake: v })),
      makeProSlider('Інтервал моргання', 2, 7, 0.5, Number(curInitTheme.chipPetBlinkSec) || 3.5, 'с', v => saveUiTheme({ chipPetBlinkSec: v })).el,
      makeProSlider('Розмір Чіпа', 56, 160, 4, Number(curInitTheme.chipPetSize) || 88, 'px', v => saveUiTheme({ chipPetSize: v })).el,
      (() => {
        const cr = document.createElement('div');
        cr.style.cssText = 'display:flex;gap:4px;';
        [['tl', '↖ Лів-верх'], ['tr', '↗ Прав-верх'], ['bl', '↙ Лів-низ']].forEach(([k, lbl]) => {
          const cb = document.createElement('button');
          cb.type = 'button'; cb.className = 'quick-btn';
          cb.style.cssText = 'flex:1;padding:4px 5px;font-size:11px;';
          cb.textContent = lbl;
          cb.addEventListener('click', () => saveUiTheme({ chipPetCorner: k, chipPetEnabled: true }));
          cr.appendChild(cb);
        });
        return cr;
      })(),
      (() => {
        const d = document.createElement('details');
        d.style.cssText = 'border:1px solid rgba(255,255,255,0.1);border-radius:8px;padding:5px 7px;background:rgba(2,6,23,0.35);';
        const s = document.createElement('summary');
        s.textContent = '🎛 Точні реакції Чіпа на дії';
        s.style.cssText = 'cursor:pointer;font-size:11px;font-weight:700;color:#93c5fd;user-select:none;';
        const b = document.createElement('div');
        b.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:4px 8px;margin-top:6px;font-size:11px;';
        const crx = { captions: true, name: true, keyword: true, game: true, settings: true, tg: true, ...(curInitTheme.chipReactions || {}) };
        [['captions', 'Субтитри / мовлення'], ['name', 'Виклик на ім’я'], ['keyword', 'Тести / ключові'], ['game', 'Ігри / шпаргалка'], ['settings', 'Налаштування'], ['tg', 'Команди Telegram']].forEach(([rk, rlbl]) => {
          const lr = document.createElement('label');
          lr.style.cssText = 'display:flex;align-items:center;gap:5px;cursor:pointer;color:#e2e8f0;';
          const ck = document.createElement('input');
          ck.type = 'checkbox'; ck.checked = crx[rk] !== false;
          ck.addEventListener('change', () => {
            const latest = loadUiTheme();
            const nx = { captions: true, name: true, keyword: true, game: true, settings: true, tg: true, ...(latest.chipReactions || {}) };
            nx[rk] = ck.checked;
            saveUiTheme({ chipReactions: nx });
          });
          lr.append(ck, document.createTextNode(rlbl));
          b.appendChild(lr);
        });
        d.append(s, b);
        return d;
      })()
    );

    proTitle.className = 'mm-span-full';
    skinRow.className = 'mm-span-full';
    extrasDetails.className = 'mm-span-full';
    // --- Card: Island Modes (1 / 2 / 3) ---
    const islandCardBody = document.createElement('div');
    islandCardBody.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
    const modeRow = document.createElement('div');
    modeRow.style.cssText = 'display:flex;gap:6px;';
    const customBox = document.createElement('div');
    customBox.style.cssText = 'display:none;flex-direction:column;gap:4px;margin-top:4px;';

    const renderIslandModeUi = () => {
      const cur = loadIslandLayout();
      [...modeRow.querySelectorAll('button')].forEach(b => {
        const active = b.dataset.mode === cur.mode;
        b.style.background = active ? 'rgba(59,130,246,0.35)' : '';
        b.style.borderColor = active ? '#60a5fa' : '';
      });
      customBox.style.display = cur.mode === '3' ? 'flex' : 'none';
    };

    for (const m of ['1', '2', '3']) {
      const mb = document.createElement('button');
      mb.type = 'button';
      mb.className = 'quick-btn';
      mb.dataset.mode = m;
      mb.textContent = m;
      mb.style.cssText = 'flex:1;font-weight:700;padding:5px 0;';
      mb.addEventListener('click', () => {
        const cur = loadIslandLayout();
        saveIslandLayout({ ...cur, mode: m });
        renderIslandModeUi();
      });
      modeRow.appendChild(mb);
    }

    const modeHint = document.createElement('div');
    modeHint.style.cssText = 'font-size:11px;opacity:.78;line-height:1.35;';
    modeHint.textContent = '1 — Мікро, Камера, Вийти, Чат, Конспект, HUD + «Ще» · 2 — розширений (Пульт, перевірки, Еко) · 3 — свій набір';

    const curLayoutInit = loadIslandLayout();
    for (const [id, label] of ISLAND_BUTTON_DEFS) {
      const r = document.createElement('div');
      r.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px;';
      const lbl = document.createElement('span');
      lbl.textContent = label;
      const sel = document.createElement('select');
      sel.style.cssText = 'font-size:11px;padding:2px 6px;border-radius:6px;background:rgba(15,23,42,0.85);color:#e2e8f0;border:1px solid rgba(255,255,255,0.18);';
      for (const [val, txt] of [['main', 'Основний'], ['more', 'У «Ще»'], ['hide', 'Приховати']]) {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = txt;
        if ((curLayoutInit.custom[id] || 'hide') === val) opt.selected = true;
        sel.appendChild(opt);
      }
      sel.addEventListener('change', () => {
        const cur = loadIslandLayout();
        cur.custom[id] = sel.value;
        saveIslandLayout(cur);
      });
      r.append(lbl, sel);
      customBox.appendChild(r);
    }
    islandCardBody.append(modeRow, modeHint, customBox);
    renderIslandModeUi();
    const cardIslandModes = makeProCard('Режими острівця (1 / 2 / 3)', islandCardBody);

    // --- Card: Hotkeys Overlay Settings ---
    const ovCfg = loadHkOverlayCfg();
    const ovBody = document.createElement('div');
    ovBody.style.cssText = 'display:flex;flex-direction:column;gap:6px;font-size:11.5px;';
    const ovHint = document.createElement('div');
    ovHint.style.cssText = 'opacity:.78;line-height:1.35;';
    ovHint.textContent = `Відкривається й ховається лише гарячою клавішею (${(CONFIG.HOTKEYS && CONFIG.HOTKEYS.help) || 'Alt+H'}). Не перехоплює кліки.`;

    const ovCornerRow = document.createElement('div');
    ovCornerRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
    const ovCornerLbl = document.createElement('span');
    ovCornerLbl.textContent = 'Кут екрана';
    const ovCornerSel = document.createElement('select');
    ovCornerSel.style.cssText = 'font-size:11px;padding:2px 6px;border-radius:6px;background:rgba(15,23,42,0.85);color:#e2e8f0;border:1px solid rgba(255,255,255,0.18);';
    for (const [val, txt] of [['tl', 'Верх зліва'], ['tr', 'Верх справа'], ['bl', 'Низ зліва'], ['br', 'Низ справа']]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = txt;
      if (ovCfg.corner === val) opt.selected = true;
      ovCornerSel.appendChild(opt);
    }
    ovCornerSel.addEventListener('change', () => saveHkOverlayCfg({ corner: ovCornerSel.value }));
    ovCornerRow.append(ovCornerLbl, ovCornerSel);

    const ovScaleRow = document.createElement('div');
    ovScaleRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
    const ovScaleLbl = document.createElement('span');
    ovScaleLbl.textContent = `Розмір: ${Math.round(ovCfg.scale * 100)}%`;
    const ovScale = document.createElement('input');
    ovScale.type = 'range'; ovScale.min = '0.6'; ovScale.max = '1.6'; ovScale.step = '0.05'; ovScale.value = String(ovCfg.scale);
    ovScale.addEventListener('input', () => {
      const v = Number(ovScale.value);
      ovScaleLbl.textContent = `Розмір: ${Math.round(v * 100)}%`;
      saveHkOverlayCfg({ scale: v });
    });
    ovScaleRow.append(ovScaleLbl, ovScale);

    const ovOpRow = document.createElement('div');
    ovOpRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;';
    const ovOpLbl = document.createElement('span');
    ovOpLbl.textContent = `Прозорість: ${Math.round(ovCfg.opacity * 100)}%`;
    const ovOp = document.createElement('input');
    ovOp.type = 'range'; ovOp.min = '0.2'; ovOp.max = '1'; ovOp.step = '0.05'; ovOp.value = String(ovCfg.opacity);
    ovOp.addEventListener('input', () => {
      const v = Number(ovOp.value);
      ovOpLbl.textContent = `Прозорість: ${Math.round(v * 100)}%`;
      saveHkOverlayCfg({ opacity: v });
    });
    ovOpRow.append(ovOpLbl, ovOp);

    ovBody.append(ovHint, ovCornerRow, ovScaleRow, ovOpRow);
    const cardHkOverlay = makeProCard('Меню гарячих клавіш (оверлей)', ovBody);

    proPanel.append(
      proTitle, skinRow,
      cardIslandModes, cardHkOverlay, cardChip, cardLogic,
      cardVad, cardSnd,
      cardStyle, cardLayout,
      cardTrail, cardProf,
      extrasDetails
    );

    const applySettingsModeUi = mode => {
      const adv = mode === 'advanced';
      modeSimpleBtn.style.background = !adv ? 'rgba(16,185,129,0.28)' : 'transparent';
      modeSimpleBtn.style.color = !adv ? '#ecfdf5' : '#94a3b8';
      modeAdvBtn.style.background = adv ? 'rgba(14,165,233,0.34)' : 'transparent';
      modeAdvBtn.style.color = adv ? '#e0f2fe' : '#94a3b8';
      proPanel.style.display = adv ? 'flex' : 'none';
      if (typeof advKeysDetails !== 'undefined' && advKeysDetails) advKeysDetails.style.display = adv ? '' : 'none';
      try {
        settingsCard.querySelectorAll('.mm-pc-cursor-only').forEach(el => { el.style.display = adv ? '' : 'none'; });
      } catch (_) {}
    };
    modeSimpleBtn.addEventListener('click', () => {
      applySettingsModeUi('simple');
      saveUiTheme({ settingsMode: 'simple' });
    });
    modeAdvBtn.addEventListener('click', () => {
      applySettingsModeUi('advanced');
      saveUiTheme({ settingsMode: 'advanced' });
    });
    applySettingsModeUi(curInitTheme.settingsMode || 'simple');

    settingsCard.append(
      settingsTitle, fAppName.wrap, modeSwitchWrap, proPanel, fCloudUrl.wrap, fPairCode.wrap, pairBtn, revokeBtn,
      fName.wrap, fTriggers.wrap, autoTrigBtn,
      fSilence.wrap, fLobby.wrap, autoLeaveRow, pcModeRow,
      hkDetails, (() => {
        const thDetails = document.createElement('details');
        thDetails.style.cssText = 'border:1px solid rgba(255,255,255,0.14);border-radius:10px;padding:8px 10px;background:rgba(255,255,255,0.03);';
        const thSummary = document.createElement('summary');
        thSummary.textContent = '🎨 Зовнішній вигляд (розмір, кут, фон)';
        thSummary.style.cssText = 'cursor:pointer;font-size:12.5px;font-weight:700;color:#cbd5e1;user-select:none;';
        const thBody = document.createElement('div');
        thBody.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:8px;font-size:12px;';

        const makeSlider = (labelTxt, min, max, val, unit, onInput) => {
          const w = document.createElement('div');
          const lbl = document.createElement('div');
          lbl.textContent = `${labelTxt}: ${val}${unit}`;
          lbl.style.marginBottom = '2px';
          const r = document.createElement('input');
          r.type = 'range'; r.min = String(min); r.max = String(max); r.value = String(val);
          r.style.width = '100%';
          r.addEventListener('input', () => {
            lbl.textContent = `${labelTxt}: ${r.value}${unit}`;
            onInput(Number(r.value));
          });
          w.append(lbl, r);
          return w;
        };

        const cur = loadUiTheme();
        const sScale = makeSlider('Розмір панелей', 65, 135, cur.scale, '%', v => saveUiTheme({ scale: v }));
        const sOp = makeSlider('Прозорість', 25, 100, cur.opacity, '%', v => saveUiTheme({ opacity: v }));
        const sBr = makeSlider('Яскравість фону', 40, 130, cur.brightness, '%', v => saveUiTheme({ brightness: v }));

        const cornerRow = document.createElement('div');
        cornerRow.style.cssText = 'display:flex;gap:4px;flex-wrap:wrap;';
        for (const [cid, clbl] of [['tl', '↖ Верх-ліво'], ['tr', '↗ Верх-право'], ['bl', '↙ Низ-ліво'], ['br', '↘ Низ-право']]) {
          const cb = document.createElement('button');
          cb.type = 'button';
          cb.className = 'quick-btn';
          cb.textContent = clbl;
          cb.style.cssText = 'flex:1;min-width:90px;font-size:11px;padding:4px 6px;';
          cb.addEventListener('click', () => saveUiTheme({ corner: cid, panelPos: null, hudPos: null }));
          cornerRow.appendChild(cb);
        }

        const bgRow = document.createElement('div');
        bgRow.style.cssText = 'display:flex;gap:6px;align-items:center;';
        const bgLbl = document.createElement('label');
        bgLbl.textContent = '🖼 Завантажити фон';
        bgLbl.style.cssText = 'flex:1;text-align:center;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.08);padding:6px;border-radius:8px;cursor:pointer;font-weight:700;';
        const bgInp = document.createElement('input');
        bgInp.type = 'file'; bgInp.accept = 'image/*'; bgInp.style.display = 'none';
        bgInp.addEventListener('change', ev => {
          const file = ev.target.files && ev.target.files[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => {
            const img = new Image();
            img.onload = () => {
              const maxSide = 480;
              const ratio = Math.min(1, maxSide / Math.max(img.width, img.height));
              const c = document.createElement('canvas');
              c.width = Math.max(1, Math.round(img.width * ratio));
              c.height = Math.max(1, Math.round(img.height * ratio));
              c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
              const compressed = c.toDataURL('image/jpeg', 0.72);
              saveUiTheme({ bgImage: compressed });
            };
            img.src = String(reader.result || '');
          };
          reader.readAsDataURL(file);
        });
        bgLbl.appendChild(bgInp);

        const bgReset = document.createElement('button');
        bgReset.type = 'button';
        bgReset.className = 'quick-btn';
        bgReset.textContent = '↺ Скинути стиль';
        bgReset.addEventListener('click', () => {
          stickerDbClear().catch(() => {});
          cursorDbClear().catch(() => {});
          if (STATE._cursorObjectUrl) {
            try { URL.revokeObjectURL(STATE._cursorObjectUrl); } catch (_) {}
            STATE._cursorObjectUrl = '';
          }
          if (STATE._stickerObjectUrl) {
            try { URL.revokeObjectURL(STATE._stickerObjectUrl); } catch (_) {}
            STATE._stickerObjectUrl = '';
          }
          STATE._stickerMediaKind = '';
          STATE._stickerLoaded = false;
          saveUiTheme({ ...DEFAULT_UI_THEME });
        });
        bgRow.append(bgLbl, bgReset);

        const makeToggleSwitch = (labelText, initial, onToggle) => {
          const row = document.createElement('div');
          row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 0;cursor:pointer;user-select:none;';
          const lbl = document.createElement('span');
          lbl.textContent = labelText;
          lbl.style.cssText = 'font-size:12px;color:#e2e8f0;flex:1;';
          const track = document.createElement('button');
          track.type = 'button';
          track.setAttribute('role', 'switch');
          track.style.cssText = 'position:relative;width:36px;height:20px;border-radius:999px;border:1px solid rgba(255,255,255,0.2);padding:0;cursor:pointer;transition:background .18s ease,border-color .18s ease;flex-shrink:0;';
          const thumb = document.createElement('span');
          thumb.style.cssText = 'position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:#fff;transition:transform .18s ease;box-shadow:0 1px 3px rgba(0,0,0,0.4);pointer-events:none;';
          track.appendChild(thumb);
          let checked = Boolean(initial);
          const setChecked = (val, emit = false) => {
            checked = Boolean(val);
            track.setAttribute('aria-checked', String(checked));
            track.style.background = checked ? 'rgba(14,165,233,0.9)' : 'rgba(148,163,184,0.25)';
            track.style.borderColor = checked ? 'rgba(56,189,248,0.95)' : 'rgba(255,255,255,0.18)';
            thumb.style.transform = checked ? 'translateX(16px)' : 'translateX(0)';
            if (emit && onToggle) onToggle(checked);
          };
          setChecked(checked, false);
          const flip = () => setChecked(!checked, true);
          track.addEventListener('click', ev => { ev.stopPropagation(); flip(); });
          row.addEventListener('click', flip);
          row.append(lbl, track);
          return { el: row, setChecked, getChecked: () => checked };
        };

        const stSep = document.createElement('div');
        stSep.textContent = '📌 Кутові стікери (автосинхронізація Meet ↔ Zoom до 4 МБ)';
        stSep.style.cssText = 'margin-top:6px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.12);font-size:11.5px;font-weight:700;color:#93c5fd;';

        const imgOnInit = Boolean(cur.stickerImg) && cur.stickerImgEnabled !== false;
        const animOnInit = Boolean(cur.stickerKind) && cur.stickerAnimEnabled !== false;

        const tgImg = makeToggleSwitch('🖼 Показувати міні-картинку', imgOnInit, on => {
          saveUiTheme({ stickerImgEnabled: on });
        });

        const stImgRow = document.createElement('div');
        stImgRow.style.cssText = 'display:flex;gap:6px;align-items:center;';
        const stImgLbl = document.createElement('label');
        stImgLbl.textContent = '🖼 Картинка (PNG/JPG)';
        stImgLbl.style.cssText = 'flex:1;text-align:center;border:1px solid rgba(56,189,248,0.35);background:rgba(56,189,248,0.12);padding:5px;border-radius:8px;cursor:pointer;font-weight:700;font-size:11.5px;';
        const stImgInp = document.createElement('input');
        stImgInp.type = 'file';
        stImgInp.accept = 'image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp';
        stImgInp.style.display = 'none';
        stImgInp.addEventListener('change', ev => {
          const file = ev.target.files && ev.target.files[0];
          ev.target.value = '';
          if (!file) return;
          const isPng = /png|webp/i.test(`${file.type || ''} ${file.name || ''}`);
          const reader = new FileReader();
          reader.onload = () => {
            const img = new Image();
            img.onload = () => {
              const maxSide = 480;
              const ratio = Math.min(1, maxSide / Math.max(img.width, img.height));
              const c = document.createElement('canvas');
              c.width = Math.max(1, Math.round(img.width * ratio));
              c.height = Math.max(1, Math.round(img.height * ratio));
              c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
              const dataUrl = isPng ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.82);
              tgImg.setChecked(true, false);
              saveUiTheme({ stickerImg: dataUrl, stickerImgEnabled: true });
            };
            img.src = String(reader.result || '');
          };
          reader.readAsDataURL(file);
        });
        stImgLbl.appendChild(stImgInp);
        const stImgClear = document.createElement('button');
        stImgClear.type = 'button';
        stImgClear.className = 'quick-btn';
        stImgClear.textContent = '✕';
        stImgClear.title = 'Видалити міні-картинку';
        stImgClear.addEventListener('click', () => {
          tgImg.setChecked(false, false);
          saveUiTheme({ stickerImg: '', stickerImgEnabled: false });
        });
        stImgRow.append(stImgLbl, stImgClear);

        const sStSize = makeSlider('Розмір картинки', 40, 420, cur.stickerImgSize || cur.stickerSize || 120, 'px', v => saveUiTheme({ stickerImgSize: v }));
        const sStOp = makeSlider('Прозорість картинки', 10, 100, cur.stickerImgOpacity || cur.stickerOpacity || 85, '%', v => saveUiTheme({ stickerImgOpacity: v }));
        const sStX = makeSlider('Картинка X (ліво↔право)', 0, 100, Number.isFinite(Number(cur.stickerImgX)) ? cur.stickerImgX : (cur.stickerX ?? 2), '%', v => saveUiTheme({ stickerImgX: v }));
        const sStY = makeSlider('Картинка Y (верх↔низ)', 0, 100, Number.isFinite(Number(cur.stickerImgY)) ? cur.stickerImgY : (cur.stickerY ?? 2), '%', v => saveUiTheme({ stickerImgY: v }));

        const tgAnim = makeToggleSwitch('🎞 Показувати анімацію (GIF/відео)', animOnInit, on => {
          saveUiTheme({ stickerAnimEnabled: on });
        });

        const stAnimRow = document.createElement('div');
        stAnimRow.style.cssText = 'display:flex;gap:6px;align-items:center;';
        const stAnimLbl = document.createElement('label');
        stAnimLbl.textContent = '🎞 Анімація (GIF/MP4/WebM)';
        stAnimLbl.style.cssText = 'flex:1;text-align:center;border:1px solid rgba(168,85,247,0.4);background:rgba(168,85,247,0.12);padding:5px;border-radius:8px;cursor:pointer;font-weight:700;font-size:11.5px;';
        const stAnimInp = document.createElement('input');
        stAnimInp.type = 'file';
        stAnimInp.accept = 'image/gif,image/webp,video/mp4,video/webm,.gif,.webp,.mp4,.webm';
        stAnimInp.style.display = 'none';
        stAnimInp.addEventListener('change', async ev => {
          const file = ev.target.files && ev.target.files[0];
          ev.target.value = '';
          if (!file) return;
          if (file.size > 20 * 1024 * 1024) {
            alert('Файл завеликий (макс. 20 МБ). Обріжте відео або стисніть GIF.');
            return;
          }
          const meta = `${file.type || ''} ${file.name || ''}`.toLowerCase();
          const kind = /^video\/|\.(mp4|webm|mov)(\s|$)/.test(meta) ? 'video' : 'image';
          try {
            await stickerDbPut(file, kind, file.type || (kind === 'video' ? 'video/mp4' : 'image/gif'));
            if (STATE._stickerObjectUrl) {
              try { URL.revokeObjectURL(STATE._stickerObjectUrl); } catch (_) {}
            }
            STATE._stickerObjectUrl = URL.createObjectURL(file);
            STATE._stickerMediaKind = kind;
            STATE._stickerLoaded = true;
            tgAnim.setChecked(true, false);
            saveUiTheme({ stickerKind: kind, stickerAnimEnabled: true });
          } catch (err) {
            alert('Не вдалося зберегти анімацію: ' + ((err && err.message) || err));
          }
        });
        stAnimLbl.appendChild(stAnimInp);
        const stAnimClear = document.createElement('button');
        stAnimClear.type = 'button';
        stAnimClear.className = 'quick-btn';
        stAnimClear.textContent = '✕';
        stAnimClear.title = 'Видалити анімацію';
        stAnimClear.addEventListener('click', () => {
          stickerDbClear().catch(() => {});
          if (STATE._stickerObjectUrl) {
            try { URL.revokeObjectURL(STATE._stickerObjectUrl); } catch (_) {}
            STATE._stickerObjectUrl = '';
          }
          STATE._stickerMediaKind = '';
          STATE._stickerLoaded = false;
          tgAnim.setChecked(false, false);
          saveUiTheme({ stickerKind: '', stickerAnimEnabled: false });
        });
        stAnimRow.append(stAnimLbl, stAnimClear);

        const sAnSize = makeSlider('Розмір анімації', 40, 420, cur.stickerAnimSize || 150, 'px', v => saveUiTheme({ stickerAnimSize: v }));
        const sAnOp = makeSlider('Прозорість анімації', 10, 100, cur.stickerAnimOpacity || 90, '%', v => saveUiTheme({ stickerAnimOpacity: v }));
        const sAnX = makeSlider('Анімація X (ліво↔право)', 0, 100, Number.isFinite(Number(cur.stickerAnimX)) ? cur.stickerAnimX : 2, '%', v => saveUiTheme({ stickerAnimX: v }));
        const sAnY = makeSlider('Анімація Y (верх↔низ)', 0, 100, Number.isFinite(Number(cur.stickerAnimY)) ? cur.stickerAnimY : 95, '%', v => saveUiTheme({ stickerAnimY: v }));

        const curSep = document.createElement('div');
        curSep.textContent = '🖱 Кастомний курсор (ПК + планшет з мишкою)';
        curSep.style.cssText = 'margin-top:6px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.12);font-size:11.5px;font-weight:700;color:#93c5fd;';

        const tgCurEnable = makeToggleSwitch('Увімкнути (авто-ховається на тачі)', Boolean(cur.cursorEnabled), on => {
          saveUiTheme({ cursorEnabled: on });
        });
        const tgCurHide = makeToggleSwitch('Ховати стандартну стрілку', cur.cursorHideNative !== false, on => {
          saveUiTheme({ cursorHideNative: on });
        });
        const tgForceMouse = makeToggleSwitch('Завжди режим миші (фікс для планшета)', Boolean(cur.cursorForceMouse), on => {
          STATE._cursorIsMouse = true;
          saveUiTheme({ cursorForceMouse: on });
        });


        const curStylesRow = document.createElement('div');
        curStylesRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;';
        const curPresets = [
          ['chip', 'Чіп'],
          ['dot', 'Крапка'],
          ['pixel', 'Піксель'],
          ['crosshair', 'Приціл'],
          ['custom', 'Свій']
        ];
        const curStyleBtns = [];
        const syncCurStyleBtns = active => {
          curStyleBtns.forEach(([k, b]) => {
            const on = k === active;
            b.style.borderColor = on ? 'rgba(56,189,248,0.85)' : 'rgba(255,255,255,0.16)';
            b.style.background = on ? 'rgba(56,189,248,0.22)' : 'rgba(255,255,255,0.05)';
          });
        };
        curPresets.forEach(([key, label]) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'quick-btn';
          btn.style.cssText = 'flex:1;min-width:52px;padding:4px 6px;font-size:11px;';
          btn.textContent = label;
          btn.addEventListener('click', () => {
            syncCurStyleBtns(key);
            tgCurEnable.setChecked(true, false);
            saveUiTheme({ cursorStyle: key, cursorEnabled: true });
          });
          curStyleBtns.push([key, btn]);
          curStylesRow.appendChild(btn);
        });
        syncCurStyleBtns(cur.cursorStyle || 'chip');

        const curFileRow = document.createElement('div');
        curFileRow.style.cssText = 'display:flex;gap:6px;align-items:center;';
        const curFileLbl = document.createElement('label');
        curFileLbl.textContent = '📎 Файл (.png/.gif/.cur/.webp)';
        curFileLbl.style.cssText = 'flex:1;text-align:center;border:1px solid rgba(56,189,248,0.35);background:rgba(56,189,248,0.12);padding:5px;border-radius:8px;cursor:pointer;font-weight:700;font-size:11.5px;';
        const curFileInp = document.createElement('input');
        curFileInp.type = 'file';
        curFileInp.accept = 'image/png,image/gif,image/webp,image/svg+xml,image/x-icon,.png,.gif,.webp,.svg,.cur,.ani,.ico';
        curFileInp.style.display = 'none';
        curFileInp.addEventListener('change', async ev => {
          const file = ev.target.files && ev.target.files[0];
          ev.target.value = '';
          if (!file) return;
          if (file.size > 10 * 1024 * 1024) {
            alert('Файл завеликий для курсора (макс. 10 МБ).');
            return;
          }
          try {
            await cursorDbPut(file, file.type || 'image/png');
            if (STATE._cursorObjectUrl) {
              try { URL.revokeObjectURL(STATE._cursorObjectUrl); } catch (_) {}
            }
            STATE._cursorObjectUrl = URL.createObjectURL(file);
            syncCurStyleBtns('custom');
            tgCurEnable.setChecked(true, false);
            saveUiTheme({ cursorEnabled: true, cursorStyle: 'custom', cursorHasCustom: true, cursorUrl: '' });
          } catch (err) {
            alert('Не вдалося зберегти курсор: ' + ((err && err.message) || err));
          }
        });
        curFileLbl.appendChild(curFileInp);

        const curClearBtn = document.createElement('button');
        curClearBtn.type = 'button';
        curClearBtn.className = 'quick-btn';
        curClearBtn.textContent = '✕';
        curClearBtn.title = 'Скинути свій курсор';
        curClearBtn.addEventListener('click', () => {
          cursorDbClear().catch(() => {});
          if (STATE._cursorObjectUrl) {
            try { URL.revokeObjectURL(STATE._cursorObjectUrl); } catch (_) {}
            STATE._cursorObjectUrl = '';
          }
          curUrlInp.value = '';
          syncCurStyleBtns('chip');
          saveUiTheme({ cursorStyle: 'chip', cursorHasCustom: false, cursorUrl: '' });
        });
        curFileRow.append(curFileLbl, curClearBtn);

        const curUrlRow = document.createElement('div');
        curUrlRow.style.cssText = 'display:flex;gap:6px;align-items:center;';
        const curUrlInp = document.createElement('input');
        curUrlInp.type = 'url';
        curUrlInp.placeholder = 'Або URL курсора з сайту (https://...)';
        curUrlInp.value = cur.cursorUrl || '';
        curUrlInp.style.cssText = 'flex:1;min-width:0;font-size:11px;padding:5px 7px;border-radius:7px;border:1px solid rgba(255,255,255,0.18);background:rgba(15,23,42,0.7);color:#f8fafc;';
        const curUrlBtn = document.createElement('button');
        curUrlBtn.type = 'button';
        curUrlBtn.className = 'quick-btn';
        curUrlBtn.textContent = 'ОК';
        curUrlBtn.addEventListener('click', () => {
          const u = curUrlInp.value.trim();
          if (!u) {
            saveUiTheme({ cursorUrl: '', cursorStyle: cur.cursorHasCustom ? 'custom' : 'chip' });
            return;
          }
          if (!/^https:\/\//i.test(u)) {
            alert('Для безпеки дозволені лише посилання https://');
            return;
          }
          syncCurStyleBtns('custom');
          tgCurEnable.setChecked(true, false);
          saveUiTheme({ cursorEnabled: true, cursorStyle: 'custom', cursorUrl: u });
        });
        curUrlRow.append(curUrlInp, curUrlBtn);

        const sCurSize = makeSlider('Розмір курсора', 16, 64, cur.cursorSize || 28, 'px', v => saveUiTheme({ cursorSize: v }));

        const curPcDetails = document.createElement('details');
        curPcDetails.className = 'mm-pc-cursor-only';
        curPcDetails.style.cssText = 'margin-top:6px;border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:6px 8px;background:rgba(15,23,42,0.4);';
        const curPcSummary = document.createElement('summary');
        curPcSummary.textContent = '🖱 Кастомний курсор';
        curPcSummary.style.cssText = 'cursor:pointer;font-size:11.5px;font-weight:700;color:#93c5fd;user-select:none;';
        const curPcBody = document.createElement('div');
        curPcBody.style.cssText = 'display:flex;flex-direction:column;gap:7px;margin-top:8px;';
        curPcBody.append(tgCurEnable.el, tgForceMouse.el, curStylesRow, curFileRow, curUrlRow, tgCurHide.el, sCurSize);
        curPcDetails.append(curPcSummary, curPcBody);

        const chipPetSep = document.createElement('div');
        chipPetSep.textContent = '👾 Живий реактивний Чіп (реагує на урок)';
        chipPetSep.style.cssText = 'margin-top:6px;padding-top:8px;border-top:1px solid rgba(255,255,255,0.12);font-size:11.5px;font-weight:700;color:#7dd3fc;';
        const tgChipPet = makeToggleSwitch('Увімкнути живого Чіпа', Boolean(cur.chipPetEnabled), on => {
          saveUiTheme({ chipPetEnabled: on });
        });
        const sChipSize = makeSlider('Розмір Чіпа', 56, 160, Number(cur.chipPetSize) || 88, 'px', v => saveUiTheme({ chipPetSize: v }));
        const chipCornerRow = document.createElement('div');
        chipCornerRow.style.cssText = 'display:flex;gap:4px;';
        [['tl', '↖ Лів-верх'], ['tr', '↗ Прав-верх'], ['bl', '↙ Лів-низ']].forEach(([k, lbl]) => {
          const cb = document.createElement('button');
          cb.type = 'button';
          cb.className = 'quick-btn';
          cb.style.cssText = 'flex:1;padding:4px 5px;font-size:11px;';
          cb.textContent = lbl;
          cb.addEventListener('click', () => saveUiTheme({ chipPetCorner: k, chipPetEnabled: true }));
          chipCornerRow.appendChild(cb);
        });

        const tgChipBlink = makeToggleSwitch('Моргання дисплея Чіпа', cur.chipPetBlink !== false, v => saveUiTheme({ chipPetBlink: v }));
        const tgChipShake = makeToggleSwitch('Тремтіння при тривозі', cur.chipPetShake !== false, v => saveUiTheme({ chipPetShake: v }));
        const sChipBlink = makeSlider('Інтервал моргання', 2, 7, Number(cur.chipPetBlinkSec) || 3.5, 'с', v => saveUiTheme({ chipPetBlinkSec: v }));

        const chipRxDetails = document.createElement('details');
        chipRxDetails.style.cssText = 'border:1px solid rgba(255,255,255,0.12);border-radius:8px;padding:5px 7px;background:rgba(2,6,23,0.35);';
        const chipRxSum = document.createElement('summary');
        chipRxSum.textContent = '🎛 Точні реакції Чіпа на дії';
        chipRxSum.style.cssText = 'cursor:pointer;font-size:11px;font-weight:700;color:#93c5fd;user-select:none;';
        const chipRxBody = document.createElement('div');
        chipRxBody.style.cssText = 'display:grid;grid-template-columns:1fr 1fr;gap:4px 8px;margin-top:6px;font-size:11px;';
        const curRx = { captions: true, name: true, keyword: true, game: true, settings: true, tg: true, ...(cur.chipReactions || {}) };
        [
          ['captions', 'Субтитри / мовлення'],
          ['name', 'Виклик на ім’я'],
          ['keyword', 'Тести / ключові'],
          ['game', 'Ігри / шпаргалка'],
          ['settings', 'Налаштування'],
          ['tg', 'Команди Telegram']
        ].forEach(([rk, rlbl]) => {
          const lr = document.createElement('label');
          lr.style.cssText = 'display:flex;align-items:center;gap:5px;cursor:pointer;color:#e2e8f0;';
          const ck = document.createElement('input');
          ck.type = 'checkbox';
          ck.checked = curRx[rk] !== false;
          ck.addEventListener('change', () => {
            const latest = loadUiTheme();
            const nx = { captions: true, name: true, keyword: true, game: true, settings: true, tg: true, ...(latest.chipReactions || {}) };
            nx[rk] = ck.checked;
            saveUiTheme({ chipReactions: nx });
          });
          lr.append(ck, document.createTextNode(rlbl));
          chipRxBody.appendChild(lr);
        });
        chipRxDetails.append(chipRxSum, chipRxBody);

        thBody.append(
          sScale, sOp, sBr, cornerRow, bgRow,
          chipPetSep, tgChipPet.el, tgChipBlink.el, tgChipShake.el, sChipBlink, sChipSize, chipCornerRow, chipRxDetails,
          stSep,
          tgImg.el, stImgRow, sStSize, sStOp, sStX, sStY,
          tgAnim.el, stAnimRow, sAnSize, sAnOp, sAnX, sAnY,
          curPcDetails
        );
        thDetails.append(thSummary, thBody);
        return thDetails;
      })(), advKeysDetails
    );
    const widePcRow = document.createElement('div');
    widePcRow.className = 'mm-span-full';
    widePcRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:10px;border:1px solid rgba(56,189,248,0.28);background:rgba(14,165,233,0.08);cursor:pointer;user-select:none;';
    const widePcLbl = document.createElement('span');
    widePcLbl.textContent = '💻 Широкий інтерфейс (ПК / планшет — 2 колонки)';
    widePcLbl.style.cssText = 'font-size:12px;font-weight:700;color:#e0f2fe;flex:1;';
    const widePcTrack = document.createElement('button');
    widePcTrack.type = 'button';
    widePcTrack.setAttribute('role', 'switch');
    widePcTrack.style.cssText = 'position:relative;width:40px;height:22px;border-radius:999px;border:1px solid rgba(255,255,255,0.25);padding:0;cursor:pointer;transition:background .18s ease,border-color .18s ease;flex-shrink:0;';
    const widePcThumb = document.createElement('span');
    widePcThumb.style.cssText = 'position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .18s ease;box-shadow:0 1px 3px rgba(0,0,0,0.45);pointer-events:none;';
    widePcTrack.appendChild(widePcThumb);
    let widePcOn = Boolean(loadUiTheme().widePcUi);
    const syncWidePcUi = (val, emit = false) => {
      widePcOn = Boolean(val);
      widePcTrack.setAttribute('aria-checked', String(widePcOn));
      widePcTrack.style.background = widePcOn ? 'rgba(14,165,233,0.92)' : 'rgba(148,163,184,0.28)';
      widePcTrack.style.borderColor = widePcOn ? 'rgba(56,189,248,0.98)' : 'rgba(255,255,255,0.22)';
      widePcThumb.style.transform = widePcOn ? 'translateX(18px)' : 'translateX(0)';
      if (emit) saveUiTheme({ widePcUi: widePcOn });
    };
    syncWidePcUi(widePcOn, false);
    const flipWidePc = () => syncWidePcUi(!widePcOn, true);
    widePcTrack.addEventListener('click', ev => { ev.stopPropagation(); flipWidePc(); });
    widePcRow.addEventListener('click', flipWidePc);
    widePcRow.append(widePcLbl, widePcTrack);

    settingsCard.append(widePcRow, settingsActions);

    // === Settings Hub v5.0.0: 6 clean tabs + live search + Top/Left nav switcher ===
    (() => {
      const NAV_KEY = 'meetmate_settings_nav_mode_v1';
      const getNavMode = () => {
        try {
          const v = (typeof GM_getValue === 'function') ? GM_getValue(NAV_KEY, '') : localStorage.getItem(NAV_KEY);
          return v === 'side' ? 'side' : 'top';
        } catch (_) { return 'top'; }
      };
      const setNavMode = (mode) => {
        const m = mode === 'side' ? 'side' : 'top';
        try {
          if (typeof GM_setValue === 'function') GM_setValue(NAV_KEY, m);
          try { localStorage.setItem(NAV_KEY, m); } catch (_) {}
        } catch (_) {}
        return m;
      };

      // Locate appearance <details> that was appended via IIFE
      const thDetailsEl = [...settingsCard.querySelectorAll('details')].find(d => {
        const s = d.querySelector('summary');
        return s && /Зовнішній вигляд/i.test(s.textContent || '');
      }) || null;

      // Expand key single-level accordions so users can explore cleanly
      for (const det of [thDetailsEl, hkDetails, extrasDetails]) {
        if (det && det.tagName === 'DETAILS') det.open = true;
      }

      // Build Hub wrapper
      const hub = document.createElement('div');
      hub.className = 'mm-span-full mm-s-hub';
      hub.style.cssText = 'display:flex;flex-direction:column;gap:8px;width:100%;min-height:0;';

      // Top bar: Search + Nav layout toggle (Top Tabs / Left Sidebar)
      const topBar = document.createElement('div');
      topBar.style.cssText = 'display:flex;align-items:center;gap:6px;flex-wrap:wrap;';

      const searchInput = document.createElement('input');
      searchInput.type = 'search';
      searchInput.placeholder = '🔍 Пошук налаштувань (шрифт, гіф, мік, клавіші…)';
      searchInput.style.cssText = 'flex:1;min-width:170px;padding:7px 10px;border-radius:9px;border:1px solid rgba(148,163,184,0.28);background:rgba(15,23,42,0.85);color:#f1f5f9;font-size:12px;outline:none;';

      const navSwitch = document.createElement('div');
      navSwitch.style.cssText = 'display:flex;gap:3px;padding:2px;border-radius:9px;background:rgba(15,23,42,0.75);border:1px solid rgba(148,163,184,0.22);';
      const btnTop = document.createElement('button');
      btnTop.type = 'button';
      btnTop.textContent = '⬒ Зверху';
      btnTop.title = 'Горизонтальні вкладки зверху';
      const btnSide = document.createElement('button');
      btnSide.type = 'button';
      btnSide.textContent = '◧ Зліва';
      btnSide.title = 'Бокове меню зліва';
      for (const b of [btnTop, btnSide]) {
        b.style.cssText = 'border:none;border-radius:7px;padding:5px 8px;font-size:11px;font-weight:700;cursor:pointer;color:#94a3b8;background:transparent;';
      }
      navSwitch.append(btnTop, btnSide);
      topBar.append(searchInput, navSwitch);

      // Layout shell holding Nav + Content
      const shell = document.createElement('div');
      shell.style.cssText = 'display:flex;gap:10px;width:100%;min-height:0;';

      const nav = document.createElement('div');
      nav.className = 'mm-s-nav';
      const content = document.createElement('div');
      content.className = 'mm-s-content';
      content.style.cssText = 'flex:1;min-width:0;display:flex;flex-direction:column;gap:8px;max-height:58vh;overflow-y:auto;padding-right:2px;';

      const tabDefs = [
        ['general', '⚡ Основне'],
        ['look', '🎨 Вигляд'],
        ['chip', '🤖 Чіп і Ігри'],
        ['keys', '⌨ Клавіші'],
        ['sched', '📅 Розклад'],
        ['sys', '🔧 Система']
      ];
      const panes = {};
      const tabBtns = {};

      for (const [id, label] of tabDefs) {
        const pane = document.createElement('div');
        pane.dataset.tab = id;
        pane.style.cssText = 'display:none;flex-direction:column;gap:8px;';
        panes[id] = pane;
        content.appendChild(pane);

        const tb = document.createElement('button');
        tb.type = 'button';
        tb.textContent = label;
        tb.dataset.tab = id;
        tb.style.cssText = 'border:1px solid rgba(148,163,184,0.2);border-radius:8px;padding:6px 10px;font-size:11.5px;font-weight:700;cursor:pointer;color:#cbd5e1;background:rgba(15,23,42,0.65);text-align:left;white-space:nowrap;';
        tabBtns[id] = tb;
        nav.appendChild(tb);
      }

      // Move existing elements (preserves all listeners & saved bindings!)
      const moveTo = (tabId, ...els) => {
        const pane = panes[tabId];
        for (const el of els) {
          if (el && el.nodeType === 1) {
            el.dataset.mmTab = tabId;
            pane.appendChild(el);
          }
        }
      };

      // Make proPanel transparent/headless since its cards are distributed by category
      proPanel.style.display = 'none';

      moveTo('general',
        fAppName.wrap, modeSwitchWrap, cardIslandModes,
        fName.wrap, fTriggers.wrap, autoTrigBtn,
        fSilence.wrap, fLobby.wrap, autoLeaveRow, pcModeRow, widePcRow
      );
      moveTo('look', skinRow, cardStyle, cardLayout, thDetailsEl);
      moveTo('chip', cardChip, extrasDetails, cardTrail);
      moveTo('keys', hkDetails, cardHkOverlay);

      // Schedule quick card inside Розклад tab
      const schedJumpCard = document.createElement('div');
      schedJumpCard.style.cssText = 'display:flex;flex-direction:column;gap:8px;padding:12px;border-radius:10px;border:1px solid rgba(56,189,248,0.25);background:rgba(15,23,42,0.6);font-size:12px;';
      const schedJumpTitle = document.createElement('div');
      schedJumpTitle.style.cssText = 'font-weight:700;color:#e0f2fe;';
      schedJumpTitle.textContent = '📅 Редактор розкладу, фото та тижні A / B';
      const schedJumpText = document.createElement('div');
      schedJumpText.style.cssText = 'opacity:.82;line-height:1.4;';
      schedJumpText.textContent = 'Відкрий повний редактор, щоб розпізнати фото розкладу через AI, налаштувати чергування тижнів A/B або імпортувати JSON/TXT/ICS.';
      const schedJumpBtn = document.createElement('button');
      schedJumpBtn.type = 'button';
      schedJumpBtn.className = 'quick-btn';
      schedJumpBtn.textContent = '📅 Відкрити розклад';
      schedJumpBtn.style.cssText = 'padding:8px 12px;font-weight:700;';
      schedJumpBtn.addEventListener('click', () => {
        settingsModal.classList.remove('open');
        if (typeof openScheduleModal === 'function') openScheduleModal();
        else if (typeof schedModal !== 'undefined' && schedModal) schedModal.classList.add('open');
      });
      schedJumpCard.append(schedJumpTitle, schedJumpText, schedJumpBtn);
      moveTo('sched', schedJumpCard);

      const expCard = makeProCard('Експорт тижневого конспекту', expRow);
      moveTo('sys',
        fCloudUrl.wrap, fPairCode.wrap, pairBtn, revokeBtn,
        expCard, cardLogic, cardVad, cardSnd, cardProf, advKeysDetails
      );

      // Apply Top vs Left sidebar navigation layout
      let currentTab = 'general';
      const applyNavLayout = (mode) => {
        const isSide = mode === 'side';
        btnTop.style.background = !isSide ? 'rgba(59,130,246,0.38)' : 'transparent';
        btnTop.style.color = !isSide ? '#eff6ff' : '#94a3b8';
        btnSide.style.background = isSide ? 'rgba(59,130,246,0.38)' : 'transparent';
        btnSide.style.color = isSide ? '#eff6ff' : '#94a3b8';
        if (isSide) {
          shell.style.flexDirection = 'row';
          nav.style.cssText = 'display:flex;flex-direction:column;gap:5px;min-width:128px;max-width:138px;flex-shrink:0;overflow-y:auto;';
          Object.values(tabBtns).forEach(b => { b.style.textAlign = 'left'; b.style.width = '100%'; });
        } else {
          shell.style.flexDirection = 'column';
          nav.style.cssText = 'display:flex;flex-direction:row;gap:5px;overflow-x:auto;padding-bottom:3px;flex-shrink:0;';
          Object.values(tabBtns).forEach(b => { b.style.textAlign = 'center'; b.style.width = 'auto'; });
        }
      };

      const selectTab = (tabId) => {
        currentTab = tabId;
        const searching = Boolean(searchInput.value.trim());
        for (const [id, pane] of Object.entries(panes)) {
          pane.style.display = searching ? 'flex' : (id === tabId ? 'flex' : 'none');
        }
        for (const [id, tb] of Object.entries(tabBtns)) {
          const active = !searching && id === tabId;
          tb.style.background = active ? 'rgba(14,165,233,0.34)' : 'rgba(15,23,42,0.65)';
          tb.style.borderColor = active ? '#38bdf8' : 'rgba(148,163,184,0.2)';
          tb.style.color = active ? '#f0f9ff' : '#cbd5e1';
        }
      };

      // Live search across ALL tabs simultaneously
      const applySearch = () => {
        const q = searchInput.value.trim().toLocaleLowerCase('uk-UA');
        if (!q) {
          for (const pane of Object.values(panes)) {
            for (const child of [...pane.children]) child.style.display = '';
          }
          selectTab(currentTab);
          return;
        }
        for (const pane of Object.values(panes)) {
          pane.style.display = 'flex';
          for (const child of [...pane.children]) {
            const txt = (child.textContent || '').toLocaleLowerCase('uk-UA');
            child.style.display = txt.includes(q) ? '' : 'none';
          }
        }
        for (const tb of Object.values(tabBtns)) {
          tb.style.background = 'rgba(15,23,42,0.45)';
          tb.style.borderColor = 'rgba(148,163,184,0.14)';
          tb.style.color = '#64748b';
        }
      };

      searchInput.addEventListener('input', applySearch);
      btnTop.addEventListener('click', () => applyNavLayout(setNavMode('top')));
      btnSide.addEventListener('click', () => applyNavLayout(setNavMode('side')));
      for (const [id, tb] of Object.entries(tabBtns)) {
        tb.addEventListener('click', () => {
          searchInput.value = '';
          applySearch();
          selectTab(id);
        });
      }

      // Override applySettingsModeUi so switching Simple/Advanced doesn't re-show empty proPanel wrapper
      modeSimpleBtn.addEventListener('click', () => { proPanel.style.display = 'none'; });
      modeAdvBtn.addEventListener('click', () => { proPanel.style.display = 'none'; });

      // Ensure settingsCard spans cleanly and keeps header + hub + footer actions pinned
      shell.append(nav, content);
      hub.append(topBar, shell);
      settingsCard.insertBefore(hub, settingsActions);
      applyNavLayout(getNavMode());
      selectTab('general');
      settingsCard.style.setProperty('background', 'rgba(11, 16, 28, 0.96)', 'important');
      settingsCard.style.setProperty('color', '#f1f5f9', 'important');
      settingsCard.style.setProperty('display', 'flex', 'important');
      settingsCard.style.setProperty('flex-direction', 'column', 'important');
      settingsCard.style.setProperty('gap', '10px', 'important');
      settingsCard.style.setProperty('opacity', '1', 'important');
      settingsCard.style.setProperty('border', '1px solid rgba(148, 163, 184, 0.30)', 'important');
      settingsCard.style.setProperty('box-shadow', '0 20px 60px rgba(0, 0, 0, 0.65)', 'important');
      settingsCard.style.setProperty('max-width', '760px', 'important');
      settingsCard.style.setProperty('width', 'min(94vw, 760px)', 'important');
      settingsCard.style.setProperty('max-height', '88vh', 'important');
      STATE.pcModeRowEl = pcModeRow;
      STATE.settingsSearchInput = searchInput;
      STATE.settingsTabBtns = tabBtns;
      STATE.navTopBtn = btnTop;
      STATE.navSideBtn = btnSide;
      setTimeout(() => applyDeviceAndLangProfile(), 60);
    })();

    settingsModal.appendChild(settingsCard);

    const schedModal = document.createElement('div');
    schedModal.className = 'settings-modal';
    const schedCard = document.createElement('div');
    schedCard.className = 'sched-card';
    const schedTitle = document.createElement('div');
    schedTitle.className = 'settings-title';
    schedTitle.textContent = `📅 Посилання і розклад (${CONFIG.APP_NAME || 'MeetMate'})`;

    const linksLabel = document.createElement('div');
    linksLabel.className = 'settings-field';
    const linksLabelTxt = document.createElement('span');
    linksLabelTxt.textContent = 'Блокнот посилань (назва зверху, посилання знизу):';
    const linksArea = document.createElement('textarea');
    linksArea.className = 'sched-textarea';
    linksArea.placeholder = 'Приклад:\nМатематика\nhttps://meet.google.com/xxx-xxxx-xxx';
    linksLabel.append(linksLabelTxt, linksArea);

    const linksBtns = document.createElement('div');
    linksBtns.className = 'sched-row';
    const pasteLinksBtn = document.createElement('button');
    pasteLinksBtn.textContent = '📋 Вставити';
    pasteLinksBtn.title = 'Вставити посилання прямо з буфера (з Telegram / Viber / нотаток)';
    pasteLinksBtn.addEventListener('click', async () => {
      try {
        const clip = await navigator.clipboard.readText();
        if (!clip || !clip.trim()) {
          schedStatus.textContent = 'Буфер обміну порожній — скопіюй список посилань';
          return;
        }
        linksArea.value = (linksArea.value.trim() ? linksArea.value.trim() + '\n' : '') + clip.trim();
        const found = parseSubjectLinksText(linksArea.value).size;
        schedStatus.textContent = `Вставлено з буфера! Знайдено предметів з посиланнями: ${found}`;
      } catch (_) {
        schedStatus.textContent = 'Браузер не дав доступ до буфера — встав вручну в поле вище (Ctrl+V / довгий тап)';
        linksArea.focus();
      }
    });

    const autoLinkBtn = document.createElement('button');
    autoLinkBtn.textContent = '🔗 Підставити у розклад';
    autoLinkBtn.title = 'Автоматично підставити посилання з Блокнота у всі уроки нижче';
    autoLinkBtn.addEventListener('click', () => {
      const map = parseSubjectLinksText(linksArea.value || '');
      if (!map.size) {
        schedStatus.textContent = 'Спочатку встав посилання у «Блокнот» вище';
        return;
      }
      let matched = 0;
      const updated = (schedArea.value || '').split(/\r?\n/).map(line => {
        const trimmed = line.trim();
        if (!trimmed || /https?:\/\//i.test(trimmed)) return line;
        const parts = trimmed.split('|').map(s => s.trim());
        if (parts.length < 2) return line;
        const subj = parts[1];
        const url = findSubjectLink(map, subj);
        if (url) {
          matched++;
          return `${parts[0]} | ${subj} | ${url}`;
        }
        return line;
      });
      schedArea.value = updated.join('\n');
      schedStatus.textContent = `🔗 Підставлено посилань: ${matched}. Перевір і натисни «Зберегти розклад».`;
    });

    const importLinksBtn = document.createElement('button');
    importLinksBtn.textContent = '📄 Імпорт .txt';
    const exportLinksBtn = document.createElement('button');
    exportLinksBtn.textContent = '💾 Зберегти .txt';
    const linksFileInput = document.createElement('input');
    linksFileInput.type = 'file';
    linksFileInput.accept = '.txt,text/plain';
    linksFileInput.style.display = 'none';
    const pullTgLinksBtn = document.createElement('button');
    pullTgLinksBtn.textContent = '☁ Підтягнути з TG';
    pullTgLinksBtn.title = 'Завантажити всі посилання на уроки, які ти скинув у Telegram-бота';
    pullTgLinksBtn.addEventListener('click', async () => {
      if (typeof isCloudMode !== 'function' || !isCloudMode()) {
        schedStatus.textContent = 'Спочатку підключи код прив’язки у Налаштування → Система';
        return;
      }
      schedStatus.textContent = 'Завантажую посилання з Telegram…';
      try {
        const res = await cloudPost('/api/getLinks', {}, 8000);
        const list = (res && res.ok && Array.isArray(res.links)) ? res.links : [];
        if (!list.length) {
          schedStatus.textContent = 'У боті поки немає посилань. Просто скинь їх у чат бота!';
          return;
        }
        linksArea.value = list.map(it => `${it.subject || 'Урок'}\n${it.url}`).join('\n');
        // Auto-match immediately into schedArea if lessons are already there
        const map = parseSubjectLinksText(linksArea.value);
        let matched = 0;
        if ((schedArea.value || '').trim()) {
          schedArea.value = schedArea.value.split(/\r?\n/).map(line => {
            const tr = line.trim();
            if (!tr || /https?:\/\//i.test(tr)) return line;
            const parts = tr.split('|').map(s => s.trim());
            if (parts.length < 2) return line;
            const u = findSubjectLink(map, parts[1]);
            if (u) { matched++; return `${parts[0]} | ${parts[1]} | ${u}`; }
            return line;
          }).join('\n');
        }
        schedStatus.textContent = `☁ Підтягнуто посилань: ${list.length}` + (matched ? ` · авто-підставлено в уроки: ${matched}` : '') + '.';
      } catch (_) {
        schedStatus.textContent = 'Не вдалося завантажити посилання з Telegram';
      }
    });

    linksBtns.append(pullTgLinksBtn, pasteLinksBtn, autoLinkBtn, importLinksBtn, exportLinksBtn, linksFileInput);

    const schedLabel = document.createElement('div');
    schedLabel.className = 'settings-field';
    const schedLabelTxt = document.createElement('span');
    schedLabelTxt.textContent = 'Розклад (день[A/B] початок-кінець | предмет | посилання):';
    const schedArea = document.createElement('textarea');
    schedArea.className = 'sched-textarea';
    schedArea.style.minHeight = '145px';
    schedArea.placeholder = 'Приклад: 1 08:30-09:15 | Математика | https://meet.google.com/xxx-xxxx-xxx';
    const schedHint = document.createElement('div');
    schedHint.className = 'sched-hint';
    schedHint.textContent = 'Дні: 1=Пн, 2=Вт, 3=Ср, 4=Чт, 5=Пт. Для чергування тижнів можна 3A або 3B. Якщо посилання не вказано в рядку, воно підтягнеться з Блокнота вище за назвою предмета.';
    schedLabel.append(schedLabelTxt, schedArea, schedHint);

    const weekAnchorRow = document.createElement('div');
    weekAnchorRow.className = 'sched-row';
    const weekAnchorLabel = document.createElement('span');
    weekAnchorLabel.textContent = 'Опорний тиждень:';
    weekAnchorLabel.style.fontSize = '12px';
    const weekAnchorDate = document.createElement('input');
    weekAnchorDate.type = 'date';
    weekAnchorDate.value = CONFIG.WEEK_ANCHOR_DATE || '2026-12-14';
    const weekAnchorType = document.createElement('select');
    [['A','Це тиждень A'],['B','Це тиждень B']].forEach(([v,t]) => {
      const option = document.createElement('option'); option.value = v; option.textContent = t;
      weekAnchorType.appendChild(option);
    });
    weekAnchorType.value = CONFIG.WEEK_ANCHOR_TYPE || 'A';
    const weekAnchorHint = document.createElement('div');
    weekAnchorHint.className = 'sched-hint';
    weekAnchorHint.textContent = 'Вкажи дату понеділка, який належить до обраного типу тижня. Це налаштування потрібне лише для уроків із позначками A/B.';
    weekAnchorRow.append(weekAnchorLabel, weekAnchorDate, weekAnchorType);

    const addRow = document.createElement('div');
    addRow.className = 'sched-row';
    const addDay = document.createElement('select');
    [['1','Пн'],['2','Вт'],['3','Ср'],['4','Чт'],['5','Пт']].forEach(([v,t]) => {
      const o = document.createElement('option'); o.value = v; o.textContent = t; addDay.appendChild(o);
    });
    const addWeek = document.createElement('select');
    [['','Щотижня'],['A','Тижд. A'],['B','Тижд. B']].forEach(([v,t]) => {
      const o = document.createElement('option'); o.value = v; o.textContent = t; addWeek.appendChild(o);
    });
    const addStart = document.createElement('input');
    addStart.type = 'time'; addStart.value = '08:30';
    const addEnd = document.createElement('input');
    addEnd.type = 'time'; addEnd.value = '09:15';
    const addSubj = document.createElement('input');
    addSubj.type = 'text'; addSubj.placeholder = 'Предмет'; addSubj.style.flex = '1'; addSubj.style.minWidth = '110px';
    const addBtn = document.createElement('button');
    addBtn.textContent = '+ Додати';
    addRow.append(addDay, addWeek, addStart, addEnd, addSubj, addBtn);

    const importBtns = document.createElement('div');
    importBtns.className = 'sched-row';
    const photoSchedBtn = document.createElement('button');
    photoSchedBtn.textContent = '📷 З фото розкладу (Gemini)';
    const fileSchedBtn = document.createElement('button');
    fileSchedBtn.textContent = '📂 Імпорт JSON/TXT';
    const resetSchedBtn = document.createElement('button');
    resetSchedBtn.textContent = '🗑 Очистити все';
    const photoSchedInput = document.createElement('input');
    photoSchedInput.type = 'file';
    photoSchedInput.accept = 'image/*';
    photoSchedInput.style.display = 'none';
    const fileSchedInput = document.createElement('input');
    fileSchedInput.type = 'file';
    fileSchedInput.accept = '.txt,.json,text/plain,application/json';
    fileSchedInput.style.display = 'none';
    importBtns.append(photoSchedBtn, fileSchedBtn, resetSchedBtn, photoSchedInput, fileSchedInput);

    const schedStatus = document.createElement('div');
    schedStatus.className = 'sched-status';

    const schedActions = document.createElement('div');
    schedActions.className = 'settings-actions';
    const cancelSchedBtn = document.createElement('button');
    cancelSchedBtn.textContent = 'Закрити';
    const syncNowBtn = document.createElement('button');
    syncNowBtn.type = 'button';
    syncNowBtn.textContent = '☁️ У Telegram';
    syncNowBtn.title = 'Синхронізувати розклад у Telegram-бот прямо зараз';
    syncNowBtn.addEventListener('click', async () => {
      syncNowBtn.textContent = '⏳…';
      const ok = await syncScheduleToCloud(true);
      syncNowBtn.textContent = ok ? '✅ Синхр.!' : '❌ Помилка';
      schedStatus.textContent = ok ? '✅ Усі уроки відправлено в Telegram-бот (працює 24/7)!' : '❌ Не вдалося синхронізувати — перевір Cloud підключення.';
      setTimeout(() => { syncNowBtn.textContent = '☁️ У Telegram'; }, 2500);
    });
    const saveSchedBtn = document.createElement('button');
    saveSchedBtn.className = 'on';
    saveSchedBtn.textContent = 'Зберегти розклад';
    schedActions.append(syncNowBtn, cancelSchedBtn, saveSchedBtn);

    const otBox = document.createElement('div');
    otBox.style.cssText = 'border:1px solid rgba(250,204,21,0.35);border-radius:10px;padding:8px;background:rgba(250,204,21,0.06);display:flex;flex-direction:column;gap:6px;';
    const otLbl = document.createElement('div');
    otLbl.style.cssText = 'font-size:12px;font-weight:700;color:#fde047;';
    otLbl.textContent = '⚡ Одноразовий урок (сам видалиться завтра)';
    const otRow = document.createElement('div');
    otRow.className = 'sched-row';
    const otSubj = document.createElement('input');
    otSubj.placeholder = 'Назва (необов.)';
    otSubj.style.flex = '1';
    const otTime = document.createElement('input');
    otTime.type = 'time';
    otTime.value = (() => { const d = new Date(); return `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`; })();
    const otUrl = document.createElement('input');
    otUrl.placeholder = 'https://meet.google.com/xxx-xxxx-xxx';
    otUrl.style.flex = '2';
    const otAddBtn = document.createElement('button');
    otAddBtn.type = 'button';
    otAddBtn.textContent = '+ На сьогодні';
    const otList = document.createElement('div');
    otList.style.cssText = 'font-size:11.5px;color:#cbd5e1;';
    const renderOtList = () => {
      while (otList.firstChild) otList.removeChild(otList.firstChild);
      const items = loadOneTimeLessons();
      if (!items.length) {
        otList.textContent = 'Одноразових уроків немає.';
        return;
      }
      items.forEach((x, idx) => {
        const r = document.createElement('div');
        r.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;padding:3px 6px;margin-top:3px;border-radius:7px;background:rgba(255,255,255,0.06);';
        const info = document.createElement('span');
        info.textContent = `${x.start} • ${x.subject}`;
        const del = document.createElement('button');
        del.type = 'button';
        del.textContent = '🗑';
        del.title = 'Видалити разовий урок';
        del.style.cssText = 'border:0;background:rgba(239,68,68,0.28);color:#fecaca;border-radius:6px;padding:2px 6px;cursor:pointer;font-size:11px;';
        del.addEventListener('click', () => {
          const cur = loadOneTimeLessons();
          cur.splice(idx, 1);
          saveOneTimeLessons(cur);
          renderOtList();
        });
        r.append(info, del);
        otList.appendChild(r);
      });
    };
    renderOtList();
    otAddBtn.addEventListener('click', () => {
      const u = otUrl.value.trim();
      const t = otTime.value.trim();
      if (!isValidMeetUrl(u) || !/^\d{2}:\d{2}$/.test(t)) {
        schedStatus.textContent = 'Введи коректний час і посилання Google Meet.';
        return;
      }
      const list = loadOneTimeLessons();
      list.push({ date: getTodayKey(), start: t, subject: otSubj.value.trim() || 'Разовий урок', url: u });
      saveOneTimeLessons(list);
      otUrl.value = '';
      otSubj.value = '';
      renderOtList();
      schedStatus.textContent = '✅ Додано одноразовий урок — видалиться сам!';
      void syncScheduleToCloud(true);
    });
    otRow.append(otSubj, otTime, otUrl, otAddBtn);
    otBox.append(otLbl, otRow, otList);

    const visualSchedBox = document.createElement('div');
    visualSchedBox.style.cssText = 'border:1px solid rgba(255,255,255,0.14);border-radius:10px;padding:8px;background:rgba(255,255,255,0.03);display:flex;flex-direction:column;gap:6px;';
    const dayPills = document.createElement('div');
    dayPills.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;';
    const visualList = document.createElement('div');
    visualList.style.cssText = 'max-height:190px;overflow:auto;display:flex;flex-direction:column;gap:4px;';
    const dayLabels = { 0: 'Всі', 1: 'Пн', 2: 'Вт', 3: 'Ср', 4: 'Чт', 5: 'Пт', 6: 'Сб', 7: 'Нд' };
    let activeDayFilter = 0;

    const renderVisualSched = () => {
      while (visualList.firstChild) visualList.removeChild(visualList.firstChild);
      const parsed = (CONFIG.LESSON_SCHEDULE || []).map((item, idx) => ({ item, idx }));
      const filtered = parsed.filter(({ item }) => !activeDayFilter || Number(item.day) === activeDayFilter);
      filtered.sort((a, b) => (Number(a.item.day) - Number(b.item.day)) || String(a.item.start || '').localeCompare(String(b.item.start || '')));
      if (!filtered.length) {
        const empty = document.createElement('div');
        empty.style.cssText = 'font-size:11.5px;color:#94a3b8;padding:4px;';
        empty.textContent = 'На цей день уроків поки немає.';
        visualList.appendChild(empty);
        return;
      }
      for (const { item, idx } of filtered) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;gap:6px;padding:4px 6px;border-radius:7px;background:rgba(15,23,42,0.75);border:1px solid rgba(255,255,255,0.08);font-size:11.5px;';
        const timeTag = document.createElement('span');
        timeTag.style.cssText = 'color:#93c5fd;font-weight:700;min-width:56px;';
        timeTag.textContent = `${dayLabels[Number(item.day)] || '?'} ${item.start || ''}`;
        const subj = document.createElement('span');
        subj.style.cssText = 'flex:1;color:#f8fafc;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
        const wk = item.week === 'A' || item.week === 'B' ? ` [${item.week}]` : '';
        subj.textContent = `${item.subject || 'Урок'}${wk}`;
        const openBtn = document.createElement('button');
        openBtn.type = 'button';
        openBtn.textContent = '🔗';
        openBtn.title = 'Відкрити посилання';
        openBtn.style.cssText = 'border:0;background:rgba(59,130,246,0.28);color:#bfdbfe;border-radius:6px;padding:2px 6px;cursor:pointer;font-size:11px;';
        openBtn.addEventListener('click', () => { if (item.url) window.open(item.url, '_blank'); });
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.textContent = '🗑';
        delBtn.title = 'Видалити урок';
        delBtn.style.cssText = 'border:0;background:rgba(239,68,68,0.28);color:#fecaca;border-radius:6px;padding:2px 6px;cursor:pointer;font-size:11px;';
        delBtn.addEventListener('click', () => {
          CONFIG.LESSON_SCHEDULE.splice(idx, 1);
          try {
            if (typeof saveUserSettings === 'function') {
              const s = typeof loadUserSettings === 'function' ? loadUserSettings() : {};
              s.LESSON_SCHEDULE = CONFIG.LESSON_SCHEDULE;
              saveUserSettings(s);
            }
          } catch (_) {}
          try { if (typeof schedArea !== 'undefined' && typeof scheduleToText === 'function') schedArea.value = scheduleToText(CONFIG.LESSON_SCHEDULE); } catch (_) {}
          renderVisualSched();
          schedStatus.textContent = '🗑 Урок видалено з розкладу.';
        });
        row.append(timeTag, subj, openBtn, delBtn);
        visualList.appendChild(row);
      }
    };

    const pillBtns = [];
    for (const d of [0, 1, 2, 3, 4, 5, 6, 7]) {
      const pb = document.createElement('button');
      pb.type = 'button';
      pb.textContent = dayLabels[d];
      pb.style.cssText = 'border:1px solid rgba(255,255,255,0.18);border-radius:99px;padding:2px 9px;font-size:11px;font-weight:700;cursor:pointer;background:' + (d === 0 ? '#3b82f6' : 'rgba(255,255,255,0.08)') + ';color:#fff;';
      pb.addEventListener('click', () => {
        activeDayFilter = d;
        pillBtns.forEach((b, i) => { b.style.background = i === d ? '#3b82f6' : 'rgba(255,255,255,0.08)'; });
        renderVisualSched();
      });
      pillBtns.push(pb);
      dayPills.appendChild(pb);
    }
    visualSchedBox.append(dayPills, visualList);
    renderVisualSched();

    const rawSchedDetails = document.createElement('details');
    rawSchedDetails.style.cssText = 'border:1px solid rgba(255,255,255,0.14);border-radius:10px;padding:8px;background:rgba(255,255,255,0.02);';
    const rawSchedSummary = document.createElement('summary');
    rawSchedSummary.textContent = '📝 Масове редагування (текст / імпорт .txt / фото)';
    rawSchedSummary.style.cssText = 'cursor:pointer;font-size:12px;font-weight:700;color:#cbd5e1;user-select:none;';
    const rawSchedBody = document.createElement('div');
    rawSchedBody.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-top:8px;';
    rawSchedBody.append(linksLabel, linksBtns, schedLabel, weekAnchorRow, weekAnchorHint, importBtns);
    rawSchedDetails.append(rawSchedSummary, rawSchedBody);

    const icsDetails = document.createElement('details');
    icsDetails.style.cssText = 'border:1px solid rgba(59,130,246,0.35);border-radius:10px;padding:8px;background:rgba(59,130,246,0.06);';
    const icsSummary = document.createElement('summary');
    icsSummary.textContent = '📆 Імпорт з Google Календаря (.ics без пароля)';
    icsSummary.style.cssText = 'cursor:pointer;font-size:12px;font-weight:700;color:#93c5fd;user-select:none;';
    const icsBody = document.createElement('div');
    icsBody.style.cssText = 'display:flex;flex-direction:column;gap:6px;margin-top:8px;';

    const icsHint = document.createElement('div');
    icsHint.style.cssText = 'font-size:11px;color:#cbd5e1;';
    icsHint.textContent = 'Google Календар → Налаштування → Інтегрувати календар → Секретна адреса iCal (або завантаж файл .ics). Пароль НЕ потрібен.';

    const icsUrlRow = document.createElement('div');
    icsUrlRow.className = 'sched-row';
    const icsUrlInp = document.createElement('input');
    icsUrlInp.placeholder = 'https://calendar.google.com/calendar/ical/.../basic.ics';
    icsUrlInp.style.flex = '1';
    const icsFetchBtn = document.createElement('button');
    icsFetchBtn.type = 'button';
    icsFetchBtn.textContent = 'Читати';
    icsUrlRow.append(icsUrlInp, icsFetchBtn);

    const icsFileLbl = document.createElement('label');
    icsFileLbl.textContent = '📂 Або вибрати файл .ics';
    icsFileLbl.style.cssText = 'text-align:center;border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.08);padding:5px;border-radius:8px;cursor:pointer;font-size:11.5px;font-weight:700;';
    const icsFileInp = document.createElement('input');
    icsFileInp.type = 'file'; icsFileInp.accept = '.ics,text/calendar'; icsFileInp.style.display = 'none';
    icsFileLbl.appendChild(icsFileInp);

    const icsList = document.createElement('div');
    icsList.style.cssText = 'max-height:150px;overflow:auto;display:flex;flex-direction:column;gap:4px;';
    const icsApplyBtn = document.createElement('button');
    icsApplyBtn.type = 'button';
    icsApplyBtn.textContent = '✅ Додати вибрані в розклад';
    icsApplyBtn.style.display = 'none';
    icsApplyBtn.style.background = '#16a34a';

    let parsedIcsItems = [];
    const renderIcsChoices = items => {
      parsedIcsItems = items;
      while (icsList.firstChild) icsList.removeChild(icsList.firstChild);
      if (!items.length) {
        const empty = document.createElement('div');
        empty.style.cssText = 'font-size:11.5px;color:#fca5a5;';
        empty.textContent = 'Подій із посиланнями meet.google.com не знайдено.';
        icsList.appendChild(empty);
        icsApplyBtn.style.display = 'none';
        return;
      }
      items.forEach((ev, idx) => {
        const row = document.createElement('label');
        row.style.cssText = 'display:flex;align-items:center;gap:6px;font-size:11.5px;background:rgba(15,23,42,0.7);padding:4px 6px;border-radius:6px;cursor:pointer;';
        const cb = document.createElement('input');
        cb.type = 'checkbox'; cb.checked = true; cb.dataset.idx = String(idx);
        const span = document.createElement('span');
        span.textContent = `${dayLabels[ev.day] || '?'} ${ev.start} — ${ev.subject}`;
        row.append(cb, span);
        icsList.appendChild(row);
      });
      icsApplyBtn.style.display = 'block';
    };

    icsFetchBtn.addEventListener('click', async () => {
      const url = icsUrlInp.value.trim();
      if (!/^https:\/\//i.test(url)) {
        schedStatus.textContent = 'Встав коректне https:// посилання на .ics.';
        return;
      }
      schedStatus.textContent = 'Завантажую календар…';
      try {
        const res = await gmRequest({ method: 'GET', url, timeout: 15000 });
        renderIcsChoices(parseIcsMeetEvents(res.responseText || ''));
        schedStatus.textContent = `Знайдено ${parsedIcsItems.length} подій із Meet — вибери потрібні!`;
      } catch (e) {
        schedStatus.textContent = 'Не вдалося завантажити .ics (спробуй експортувати файл).';
      }
    });

    icsFileInp.addEventListener('change', async ev => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      const text = await file.text();
      renderIcsChoices(parseIcsMeetEvents(text));
      schedStatus.textContent = `Із файлу знайдено ${parsedIcsItems.length} подій із Meet!`;
    });

    icsApplyBtn.addEventListener('click', () => {
      const checked = [...icsList.querySelectorAll('input[type="checkbox"]:checked')];
      let added = 0;
      for (const cb of checked) {
        const ev = parsedIcsItems[Number(cb.dataset.idx)];
        if (!ev) continue;
        const dup = (CONFIG.LESSON_SCHEDULE || []).some(x => Number(x.day) === ev.day && x.start === ev.start && x.url === ev.url);
        if (!dup) {
          CONFIG.LESSON_SCHEDULE.push(ev);
          added++;
        }
      }
      try {
        if (typeof saveUserSettings === 'function') {
          const s = typeof loadUserSettings === 'function' ? loadUserSettings() : {};
          s.LESSON_SCHEDULE = CONFIG.LESSON_SCHEDULE;
          saveUserSettings(s);
        }
      } catch (_) {}
      renderVisualSched();
      schedStatus.textContent = `✅ Додано ${added} уроків із Google Календаря!`;
      void syncScheduleToCloud(true);
    });

    icsBody.append(icsHint, icsUrlRow, icsFileLbl, icsList, icsApplyBtn);
    icsDetails.append(icsSummary, icsBody);

    schedCard.append(
      schedTitle, otBox, icsDetails, visualSchedBox, addRow, rawSchedDetails, schedStatus, schedActions
    );
    schedModal.appendChild(schedCard);

    shadow.append(style, quickIsland, panel, settingsModal, schedModal);
    mountTarget.appendChild(host);

    STATE.panel = host;
    makeDraggable(host, head, 'panelPos');
    setTimeout(() => applyUiTheme(), 0);
    STATE.statusText = statusEl;
    STATE.statusDot = dot;
    STATE.quickIsland = quickIsland;
    STATE.quickToggleBtn = quickToggleBtn;
    STATE.quickCamBtn = quickCamBtn;
    STATE.quickMicBtn = quickMicBtn;
    STATE.titleEl = title;
    STATE.settingsTitleEl = settingsTitle;
    STATE.schedTitleEl = schedTitle;

    quickToggleBtn.addEventListener('click', () => {
      STATE.quickIslandOpen = !STATE.quickIslandOpen;
      quickIsland.classList.toggle('open', STATE.quickIslandOpen);
      quickToggleBtn.classList.toggle('on', STATE.quickIslandOpen);
      syncQuickIslandButtons();
    });
    quickCamBtn.addEventListener('click', () => {
      const btn = findCameraControlButton();
      if (btn) {
        btn.click();
        window.setTimeout(syncQuickIslandButtons, 180);
      } else {
        setStatus('Кнопку камери не знайдено', 'waiting');
      }
    });
    quickMicBtn.addEventListener('click', () => {
      const btn = findMicControlButton();
      if (btn) {
        btn.click();
        window.setTimeout(syncQuickIslandButtons, 180);
      } else {
        setStatus('Кнопку мікрофона не знайдено', 'waiting');
      }
    });
    quickChatBtn.addEventListener('click', async () => {
      const ok = await ensureMeetChatOpen();
      setStatus(ok ? 'Чат відкрито' : 'Кнопку чату не знайдено', ok ? 'active' : 'waiting');
    });
    quickSettingsBtn.addEventListener('click', () => {
      fAppName.input.value = CONFIG.APP_NAME || 'MeetMate';
      fCloudUrl.input.value = CONFIG.CLOUD_URL || '';
      pairBtn.textContent = CONFIG.CLOUD_TOKEN ? '🔗 Cloud підключено ✅ (оновити)' : '🔗 Підключити через код';
      fBot.input.value = CONFIG.BOT_TOKEN || '';
      fChat.input.value = CONFIG.CHAT_ID || '';
      fGem.input.value = CONFIG.GEMINI_API_KEY || '';
      fOpenRouter.input.value = CONFIG.OPENROUTER_API_KEY || '';
      fGroq.input.value = CONFIG.GROQ_API_KEY || '';
      fName.input.value = CONFIG.PARTICIPANT_NAME || '';
      fTriggers.input.value = (CONFIG.NAME_TRIGGERS || []).join(', ');
      fSilence.input.value = String(CONFIG.SILENCE_ALERT_MIN ?? 4);
      fLobby.input.value = String(CONFIG.LOBBY_TIMEOUT_MIN ?? 12);
      fAutoLeave.checked = Boolean(CONFIG.AUTO_LEAVE_AT_END);
      fPcMode.checked = Boolean(CONFIG.PC_MODE);
      settingsModal.classList.add('open');
    });
    pairBtn.addEventListener('click', async () => {
      const base = fCloudUrl.input.value.trim().replace(/\/+$/, '');
      const code6 = fPairCode.input.value.replace(/\D/g, '');
      if (!/^https:\/\//i.test(base)) {
        setStatus('Вкажи https:// адресу Cloud Worker', 'error');
        return;
      }
      const rawInputCode = String(fPairCode.input.value || '').trim().toUpperCase();
      const smartMatch = rawInputCode.match(/^([UR])([AW])-?(\d{6})$/);
      const sendCode = smartMatch ? `${smartMatch[1]}${smartMatch[2]}-${smartMatch[3]}` : code6;
      if (!smartMatch && code6.length !== 6) {
        setStatus(CONFIG.APP_LANG === 'ru' ? 'Введи код от бота (напр. UA-123456 или 6 цифр)' : 'Введи код від бота (напр. UA-123456 або 6 цифр)', 'waiting');
        return;
      }
      pairBtn.disabled = true;
      pairBtn.textContent = '⏳ Підключаю…';
      try {
        const res = await gmRequest({
          method: 'POST',
          url: `${base}/api/pair`,
          headers: { 'Content-Type': 'application/json' },
          data: JSON.stringify({ code: sendCode })
        });
        const data = JSON.parse(res.responseText || '{}');
        if (res.status >= 200 && res.status < 300 && data.ok && data.token) {
          CONFIG.CLOUD_URL = base;
          CONFIG.CLOUD_TOKEN = data.token;
          const savePatch = { CLOUD_URL: base, CLOUD_TOKEN: data.token };
          if (smartMatch) {
            CONFIG.APP_LANG = smartMatch[1] === 'R' ? 'ru' : 'uk';
            CONFIG.DEVICE_TYPE = smartMatch[2] === 'A' ? 'android' : 'pc';
            savePatch.APP_LANG = CONFIG.APP_LANG;
            savePatch.DEVICE_TYPE = CONFIG.DEVICE_TYPE;
          }
          saveSettingsObject(savePatch);
          if (typeof applyDeviceAndLangProfile === 'function') applyDeviceAndLangProfile();
          fPairCode.input.value = '';
          pairBtn.textContent = '🔗 Cloud підключено ✅ (оновити)';
          setStatus('Cloud підключено — ключі не потрібні ✅', 'active');
        } else {
          setStatus(data.error || 'Помилка коду прив’язки', 'error');
          pairBtn.textContent = '🔗 Підключити через код';
        }
      } catch (err) {
        setStatus('Не вдалося з’єднатися з Cloud Worker', 'error');
        pairBtn.textContent = '🔗 Підключити через код';
      } finally {
        pairBtn.disabled = false;
      }
    });
    autoTrigBtn.addEventListener('click', async () => {
      const nameVal = fName.input.value.trim();
      if (!nameVal) {
        setStatus("Спочатку впиши ім'я та прізвище", 'waiting');
        return;
      }
      autoTrigBtn.disabled = true;
      autoTrigBtn.textContent = '⏳ Генерую варіації…';

      if (fGem.input.value.trim()) CONFIG.GEMINI_API_KEY = fGem.input.value.trim();
      if (fOpenRouter.input.value.trim()) CONFIG.OPENROUTER_API_KEY = fOpenRouter.input.value.trim();
      if (fGroq.input.value.trim()) CONFIG.GROQ_API_KEY = fGroq.input.value.trim();
      try {
        const generated = await generateAiTriggersForName(nameVal);
        fTriggers.input.value = generated.join(', ');
        setStatus(`Згенеровано варіацій: ${generated.length}`, 'active');
      } finally {
        autoTrigBtn.disabled = false;
        autoTrigBtn.textContent = '✨ Автопідбір варіацій імені (ІІ)';
      }
    });
    cancelSetBtn.addEventListener('click', () => {
      settingsModal.classList.remove('open');
    });
    settingsModal.addEventListener('click', e => {
      if (e.target === settingsModal) settingsModal.classList.remove('open');
    });
    saveSetBtn.addEventListener('click', async () => {
      const newName = fName.input.value.trim() || CONFIG.PARTICIPANT_NAME;
      const nameChanged = newName && newName !== CONFIG.PARTICIPANT_NAME;
      let triggers = fTriggers.input.value.split(',').map(s => s.trim()).filter(Boolean);
      const appName = fAppName.input.value.trim() || 'MeetMate';
      if (fGem.input.value.trim()) CONFIG.GEMINI_API_KEY = fGem.input.value.trim();
      if (fOpenRouter.input.value.trim()) CONFIG.OPENROUTER_API_KEY = fOpenRouter.input.value.trim();
      if (fGroq.input.value.trim()) CONFIG.GROQ_API_KEY = fGroq.input.value.trim();
      if (newName && (!triggers.length || nameChanged)) {
        saveSetBtn.disabled = true;
        saveSetBtn.textContent = 'Генерую…';
        triggers = await generateAiTriggersForName(newName);
        fTriggers.input.value = triggers.join(', ');
        saveSetBtn.disabled = false;
        saveSetBtn.textContent = 'Зберегти';
      }
      const data = {
        APP_NAME: appName,
        CLOUD_URL: fCloudUrl.input.value.trim().replace(/\/+$/, ''),
        CLOUD_TOKEN: CONFIG.CLOUD_TOKEN || '',
        BOT_TOKEN: fBot.input.value.trim(),
        CHAT_ID: fChat.input.value.trim(),
        GEMINI_API_KEY: fGem.input.value.trim(),
        OPENROUTER_API_KEY: fOpenRouter.input.value.trim(),
        GROQ_API_KEY: fGroq.input.value.trim(),
        PARTICIPANT_NAME: newName,
        NAME_TRIGGERS: triggers,
        SILENCE_ALERT_MIN: Math.max(0, Number(fSilence.input.value) || 0),
        LOBBY_TIMEOUT_MIN: Math.max(1, Number(fLobby.input.value) || 12),
        AUTO_LEAVE_AT_END: Boolean(fAutoLeave.checked),
        PC_MODE: Boolean(fPcMode.checked)
      };
      Object.assign(CONFIG, data);
      if (STATE.titleEl) STATE.titleEl.textContent = CONFIG.APP_NAME;
      if (STATE.settingsTitleEl) STATE.settingsTitleEl.textContent = `Налаштування ${CONFIG.APP_NAME}`;
      if (STATE.schedTitleEl) STATE.schedTitleEl.textContent = `📅 Посилання і розклад (${CONFIG.APP_NAME})`;
      saveSettingsObject(data);
      settingsModal.classList.remove('open');
      CONFIG.PC_MODE = Boolean(fPcMode.checked);
      if (STATE.whisperBtn) STATE.whisperBtn.style.display = CONFIG.PC_MODE ? '' : 'none';
      if (!CONFIG.PC_MODE && STATE.whisperActive) stopWhisperTabListener();
      setStatus('Налаштування збережено', 'active');
      try { setChipPetMood('ok', 1800, 'settings'); } catch (_) {}
    });

    openSchedBtn.addEventListener('click', () => {
      linksArea.value = extractSubjectLinksText(CONFIG.LESSON_SCHEDULE);
      schedArea.value = formatScheduleEditorText(CONFIG.LESSON_SCHEDULE);
      weekAnchorDate.value = CONFIG.WEEK_ANCHOR_DATE || '2026-12-14';
      weekAnchorType.value = CONFIG.WEEK_ANCHOR_TYPE || 'A';
      schedStatus.textContent = `Уроків у розкладі: ${(CONFIG.LESSON_SCHEDULE || []).length}`;
      schedModal.classList.add('open');
    });
    cancelSchedBtn.addEventListener('click', () => {
      schedModal.classList.remove('open');
    });
    schedModal.addEventListener('click', e => {
      if (e.target === schedModal) schedModal.classList.remove('open');
    });

    importLinksBtn.addEventListener('click', () => linksFileInput.click());
    linksFileInput.addEventListener('change', async () => {
      const file = linksFileInput.files && linksFileInput.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        linksArea.value = text.trim();
        const found = parseSubjectLinksText(text).size;
        schedStatus.textContent = `Імпортовано посилань: ${found}`;
      } catch (_) {
        schedStatus.textContent = 'Не вдалося прочитати .txt файл';
      }
      linksFileInput.value = '';
    });
    exportLinksBtn.addEventListener('click', () => {
      const content = linksArea.value.trim() || extractSubjectLinksText(CONFIG.LESSON_SCHEDULE);
      downloadTextFile('meet_links.txt', content);
      schedStatus.textContent = 'Файл meet_links.txt збережено';
    });

    addBtn.addEventListener('click', () => {
      const subj = addSubj.value.trim();
      const s = addStart.value || '08:30';
      const e = addEnd.value || '09:15';
      if (!subj) {
        schedStatus.textContent = 'Впиши назву предмета';
        return;
      }
      const linksMap = parseSubjectLinksText(linksArea.value);
      const url = linksMap.get(subj) || '';
      const line = `${addDay.value}${addWeek.value} ${s}-${e} | ${subj}${url ? ' | ' + url : ''}`;
      schedArea.value = (schedArea.value.trim() ? schedArea.value.trim() + '\n' : '') + line;
      addSubj.value = '';
      schedStatus.textContent = url ? `Додано: ${subj}` : `Додано: ${subj} (перевір посилання в Блокноті)`;
    });

    fileSchedBtn.addEventListener('click', () => fileSchedInput.click());
    fileSchedInput.addEventListener('change', async () => {
      const file = fileSchedInput.files && fileSchedInput.files[0];
      if (!file) return;
      try {
        const raw = (await file.text()).trim();
        if (raw.startsWith('[')) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            schedArea.value = formatScheduleEditorText(parsed);
            if (!linksArea.value.trim()) linksArea.value = extractSubjectLinksText(parsed);
            schedStatus.textContent = `Завантажено уроків із JSON: ${parsed.length}`;
          }
        } else {
          schedArea.value = raw;
          schedStatus.textContent = 'Текст розкладу завантажено — натисни «Зберегти розклад»';
        }
      } catch (_) {
        schedStatus.textContent = 'Помилка читання файлу розкладу';
      }
      fileSchedInput.value = '';
    });

    photoSchedBtn.addEventListener('click', () => photoSchedInput.click());
    photoSchedInput.addEventListener('change', async () => {
      const file = photoSchedInput.files && photoSchedInput.files[0];
      if (!file) return;
      if (!hasAnyAiAccess()) {
        schedStatus.textContent = 'Спочатку підключи Cloud-код у налаштуваннях або впиши GEMINI_API_KEY';
        photoSchedInput.value = '';
        return;
      }
      schedStatus.textContent = 'Розпізнаю розклад з фото через Gemini…';
      try {
        const img = await compressImageFileForAi(file, 1400, 0.78);
        if (!img.base64) {
          schedStatus.textContent = 'Не вдалося прочитати фото';
          photoSchedInput.value = '';
          return;
        }
        const linksText = linksArea.value.trim() || extractSubjectLinksText(CONFIG.LESSON_SCHEDULE);
        const prompt = [
          'Розпізнай шкільний розклад з цього фото.',
          'Поверни ТІЛЬКИ рядки у форматі (по одному уроку на рядок, без заголовків, без ``` і без пояснень):',
          'ДЕНЬ ПОЧАТОК-КІНЕЦЬ | ПРЕДМЕТ | ПОСИЛАННЯ',
          'Де ДЕНЬ: 1=Пн, 2=Вт, 3=Ср, 4=Чт, 5=Пт. Таблиця може бути під кутом або з об’єднаними клітинками — читай уважно кожний рядок і стовпець!',
          'Якщо в одній клітинці написано два уроки через A:/B: (або А:/В:, А:/Б:, чисельник/знаменник, верхній/нижній) — ОБОВ’ЯЗКОВО розбий на ДВА окремих рядки: напр. 3A 14:25-15:10 | Технології та 3B 14:25-15:10 | Др. і театр!',
          'Час пиши через двокрапку (напр. 08.30 -> 08:30) ЛИШЕ якщо він чітко видно на фото. НІКОЛИ не вигадуй час, тривалість або день. Якщо час не видно — пропусти цей урок і вкажи його в окремому списку NEEDS_MANUAL_CHECK після рядків.',
          'Підбери ПОСИЛАННЯ зі списку нижче за назвою предмета:',
          linksText || '(список посилань порожній)',
          'Використовуй лише точні посилання зі списку. Не підбирай і не створюй URL самостійно. Якщо предмет або час не вдається впевнено прочитати — не додавай урок.'
        ].join('\n');
        const reply = await askGemini(prompt, img, { thinkingLevel: 'low', maxOutputTokens: 2000, timeout: 30000 });
        if (reply) {
          const matchedLines = normalizePhotoScheduleLines(reply);
          schedArea.value = matchedLines.join('\n');
          const withLinks = parseScheduleEditorText(schedArea.value, parseSubjectLinksText(linksText)).length;
          if (matchedLines.length > 0 && withLinks === 0) {
            schedStatus.textContent = `Розпізнано уроків: ${matchedLines.length} (без посилань). Додай посилання у «Блокнот» вище і натисни «Зберегти розклад»!`;
          } else {
            schedStatus.textContent = `Розпізнано уроків: ${matchedLines.length} (готово з посиланням: ${withLinks}). Перевір і натисни «Зберегти розклад».`;
          }
        } else {
          schedStatus.textContent = 'Gemini не зміг розпізнати фото';
        }
      } catch (_) {
        schedStatus.textContent = 'Помилка обробки фото';
      }
      photoSchedInput.value = '';
    });

    resetSchedBtn.addEventListener('click', () => {
      CONFIG.LESSON_SCHEDULE = [];
      linksArea.value = '';
      schedArea.value = '';
      saveSettingsObject({ LESSON_SCHEDULE: [] });
      schedStatus.textContent = 'Розклад і посилання очищено';
    });

    saveSchedBtn.addEventListener('click', () => {
      const linksMap = parseSubjectLinksText(linksArea.value);
      const parsed = parseScheduleEditorText(schedArea.value, linksMap);
      if (!parsed.length) {
        schedStatus.textContent = 'Не знайдено валідних уроків. Перевір формат, час і посилання meet.google.com.';
        return;
      }
      const anchorParts = String(weekAnchorDate.value || '').split('-').map(Number);
      const anchorCheck = anchorParts.length === 3 ? new Date(anchorParts[0], anchorParts[1] - 1, anchorParts[2]) : null;
      if (!anchorCheck || !/^\d{4}-\d{2}-\d{2}$/.test(weekAnchorDate.value) ||
          anchorCheck.getFullYear() !== anchorParts[0] || anchorCheck.getMonth() !== anchorParts[1] - 1 || anchorCheck.getDate() !== anchorParts[2]) {
        schedStatus.textContent = 'Вкажи коректну опорну дату тижня A/B.';
        return;
      }
      CONFIG.LESSON_SCHEDULE = parsed;
      CONFIG.WEEK_ANCHOR_DATE = weekAnchorDate.value;
      CONFIG.WEEK_ANCHOR_TYPE = weekAnchorType.value === 'B' ? 'B' : 'A';
      saveSettingsObject({ LESSON_SCHEDULE: parsed, WEEK_ANCHOR_DATE: CONFIG.WEEK_ANCHOR_DATE, WEEK_ANCHOR_TYPE: CONFIG.WEEK_ANCHOR_TYPE });
      schedStatus.textContent = `Збережено уроків: ${parsed.length}`;
      setStatus(`Розклад оновлено (${parsed.length} уроків)`, 'active');
      window.setTimeout(() => schedModal.classList.remove('open'), 600);
    });
    quickLeaveBtn.addEventListener('click', () => {
      leaveCallAndReset('🚪 Вийшов із Google Meet з панелі швидкого керування.');
    });

    tgBtn.addEventListener('click', async () => {
      const ok = await sendTelegram(`✅ Тестове повідомлення: ${CONFIG.APP_NAME || 'MeetMate'} підключений.`);
      setStatus(ok ? 'Telegram підключений' : 'Помилка Telegram — перевір ключі', ok ? 'active' : 'error');
    });
    aiBtn.addEventListener('click', async () => {
      setStatus('Перевіряю Gemini…', 'waiting');
      const result = await askGemini('Скажи одним коротким реченням українською: Gemini API працює.');
      if (result) setStatus('AI підключений і відповідає ✅', 'active');
    });
    summaryBtn.addEventListener('click', async () => {
      await generateAndSendLessonSummary({ manual: true });
    });
    clearBtn.addEventListener('click', () => {
      STATE.buffer = [];
      STATE.lessonTranscript = [];
      STATE.recentLines.clear();
      setStatus('Буфер очищено', 'neutral');
    });
  }

  function gmRequest(options) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest !== 'function') {
        reject(new Error('GM_xmlhttpRequest недоступний. Перевір @grant у Tampermonkey.'));
        return;
      }
      GM_xmlhttpRequest({
        timeout: 18000,
        ...options,
        onload: response => resolve(response),
        onerror: () => reject(new Error('Мережева помилка')),
        ontimeout: () => reject(new Error('Час очікування запиту вичерпано'))
      });
    });
  }

  function isCloudMode() {
    return Boolean(CONFIG.CLOUD_URL && CONFIG.CLOUD_TOKEN);
  }

  function hasAnyAiAccess() {
    return isCloudMode() || Boolean(CONFIG.GEMINI_API_KEY || CONFIG.OPENROUTER_API_KEY || CONFIG.GROQ_API_KEY);
  }

  async function cloudPost(path, body, timeout = 25000) {
    const res = await gmRequest({
      method: 'POST',
      timeout,
      url: `${CONFIG.CLOUD_URL.replace(/\/+$/, '')}${path}`,
      headers: {
        'Content-Type': 'application/json',
        'X-MeetMate-Token': CONFIG.CLOUD_TOKEN
      },
      data: JSON.stringify(body || {})
    });
    const data = JSON.parse(res.responseText || '{}');
    if (res.status === 401) {
      CONFIG.CLOUD_TOKEN = '';
      saveSettingsObject({ CLOUD_TOKEN: '' });
      setStatus(CONFIG.APP_LANG === 'ru'
        ? '🔒 Сессия завершена — введи новый код (/code) в Настройки → Система'
        : '🔒 Сесія завершена — введи новий код (/code) у Налаштування → Система', 'alert');
      const err = new Error('Сесія завершена (401)');
      err.status = 401;
      throw err;
    }
    if (res.status < 200 || res.status >= 300 || data.ok === false) {
      const err = new Error(data.error || `Cloud HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  async function sendTelegram(message, extra = {}) {
    if (!CONFIG.SEND_TO_TELEGRAM) return true;
    if (isCloudMode()) {
      try {
        const res = await cloudPost('/api/send', { text: String(message || '').slice(0, 3900), extra }, 15000);
        return res.result || true;
      } catch (err) {
        console.warn('[MeetMate] Cloud send:', err);
        setStatus(`Cloud TG: ${err.message}`, 'error');
        return null;
      }
    }
    if (!CONFIG.BOT_TOKEN || !CONFIG.CHAT_ID) {
      setStatus('Заповни BOT_TOKEN і CHAT_ID', 'error');
      return null;
    }

    const url = `https://api.telegram.org/bot${CONFIG.BOT_TOKEN}/sendMessage`;
    const text = String(message || '').slice(0, 3900);
    try {
      const response = await gmRequest({
        method: 'POST',
        url,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify({ chat_id: CONFIG.CHAT_ID, text, ...extra })
      });
      if (response.status < 200 || response.status >= 300) {
        throw new Error(`Telegram HTTP ${response.status}`);
      }
      const payload = JSON.parse(response.responseText || '{}');
      if (payload.ok !== true) throw new Error(payload.description || 'Telegram повернув ok=false');
      return payload.result || true;
    } catch (error) {
      console.warn('[MeetMate] Telegram:', error);
      setStatus(`Telegram: ${error.message}`, 'error');
      return null;
    }
  }

  async function sendTelegramPhoto(imageData, caption = '') {
    if (!CONFIG.SEND_TO_TELEGRAM) return false;
    if (isCloudMode()) {
      if (!imageData || !imageData.base64) return false;
      try {
        const res = await cloudPost('/api/sendPhoto', {
          base64: imageData.base64,
          mimeType: imageData.mimeType || 'image/jpeg',
          caption: caption || ''
        }, 20000);
        return Boolean(res.ok);
      } catch (_) {
        return false;
      }
    }
    if (!CONFIG.BOT_TOKEN || !CONFIG.CHAT_ID) return false;
    if (!imageData || !imageData.base64) return false;
    try {
      const byteString = atob(imageData.base64);
      const bytes = new Uint8Array(byteString.length);
      for (let i = 0; i < byteString.length; i++) bytes[i] = byteString.charCodeAt(i);
      const blob = new Blob([bytes], { type: imageData.mimeType || 'image/jpeg' });

      const form = new FormData();
      form.append('chat_id', CONFIG.CHAT_ID);
      form.append('photo', blob, 'meet_screen.jpg');
      if (caption) form.append('caption', String(caption).slice(0, 1000));

      const response = await gmRequest({
        method: 'POST',
        url: `https://api.telegram.org/bot${CONFIG.BOT_TOKEN}/sendPhoto`,
        data: form
      });
      return response.status >= 200 && response.status < 300;
    } catch (error) {
      console.warn('Telegram sendPhoto:', error);
      return false;
    }
  }

  async function answerCallbackQuery(callbackQueryId, text = '') {
    if (!CONFIG.BOT_TOKEN || !callbackQueryId) return;
    try {
      await gmRequest({
        method: 'POST',
        url: `https://api.telegram.org/bot${CONFIG.BOT_TOKEN}/answerCallbackQuery`,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify({ callback_query_id: callbackQueryId, text })
      });
    } catch (_) {}
  }

  function stripOuterQuotes(value) {
    const s = String(value || '').trim();
    if ((s.startsWith('"') && s.endsWith('"')) ||
        (s.startsWith("'") && s.endsWith("'")) ||
        (s.startsWith('«') && s.endsWith('»'))) {
      return s.slice(1, -1).trim();
    }
    return s;
  }

  async function handleTelegramTextCommand(rawText) {
    const text = normalizeText(rawText);
    if (!text) return;

    if (STATE.awaitingRollCallEdit && !text.startsWith('/')) {
      STATE.awaitingRollCallEdit = false;
      STATE.pendingRollCallText = '';
      STATE.pendingRollCallMsgId = 0;
      const ok = await sendDirectChatMessage(text);
      if (ok) {
        setStatus(`Перекличка: відправив «${text.slice(0, 24)}»`, 'active');
        await sendTelegram(`💬 Відправив у чат Meet:\n«${text}»`);
      } else {
        await sendTelegram('❌ Не вдалося знайти поле чату в Google Meet.');
      }
      return;
    }

    const agentMatch = /^\/(?:ии|ші|ai|агент)\s+([\s\S]+)$/i.exec(text);
    if (agentMatch && agentMatch[1]) {
      const instruction = agentMatch[1].trim();
      const lp = loadLangPrefs();
      const chatLangName = lp.chatLang === 'ru' ? 'російською' : 'українською';
      const prompt = [
        `Учень дав доручення під час уроку в Google Meet: "${instruction}"`,
        `Мова повідомлення для чату Meet: ${chatLangName}.`,
        'Передай у chatDraft ТОЧНО той сенс, який попросив учень (НІЧОГО не вигадуй від себе!).',
        'Поверни ТІЛЬКИ валідний JSON без Markdown у такому форматі:',
        '{"mic":"keep","cam":"keep","raiseHand":false,"openChat":false,"captions":"keep","sendSummary":false,"leave":false,"chatDraft":"","note":"1 коротке речення українською що зробив"}',
        'Правила для полів: mic/cam/captions = "on" | "off" | "keep". Якщо не просили — залишай "keep" або false.'
      ].join('\n');
      try {
        const raw = await askGemini(prompt, null, {
          fast: true,
          thinkingLevel: 'low',
          maxOutputTokens: 260,
          timeout: 6500,
          systemInstruction: 'Ти диспетчер дій у Google Meet. Відповідай ВИКЛЮЧНО одним JSON-об’єктом без ``` та зайвого тексту.'
        });
        const jsonM = /\{[\s\S]*\}/.exec(String(raw || ''));
        const plan = jsonM ? JSON.parse(jsonM[0]) : null;
        if (!plan) {
          await sendTelegram('⚠️ ШІ не зміг розібрати план — спробуй сформулювати коротше.');
          return;
        }

        const done = [];
        // Мікрофон (тільки якщо стан відрізняється від бажаного!)
        if (plan.mic === 'on' || plan.mic === 'off') {
          const { btn, muted } = getMicButtonState();
          if (btn) {
            if ((plan.mic === 'on' && muted === true) || (plan.mic === 'off' && muted === false) || muted === null) {
              btn.click();
              done.push(plan.mic === 'on' ? 'увімкнув мікрофон 🎙' : 'вимкнув мікрофон 🔇');
            }
          }
        }
        // Камера (тільки якщо стан відрізняється від бажаного!)
        if (plan.cam === 'on' || plan.cam === 'off') {
          const cBtn = findCameraControlButton();
          if (cBtn) {
            const cLabel = normalizeText(cBtn.getAttribute('aria-label') || cBtn.title || '').toLocaleLowerCase('uk-UA');
            const cMutedAttr = cBtn.getAttribute('data-is-muted');
            let camOff = null;
            if (cMutedAttr === 'true') camOff = true;
            else if (cMutedAttr === 'false') camOff = false;
            else if (/увімкнути камеру|включить камеру|turn on camera/.test(cLabel)) camOff = true;
            else if (/вимкнути камеру|выключить камеру|turn off camera/.test(cLabel)) camOff = false;
            if ((plan.cam === 'on' && camOff === true) || (plan.cam === 'off' && camOff === false) || camOff === null) {
              cBtn.click();
              done.push(plan.cam === 'on' ? 'увімкнув камеру 📹' : 'вимкнув камеру 🚫');
            }
          }
        }
        // Рука
        if (plan.raiseHand) {
          const hb = findButtonByLabel(/підняти руку|raise hand|поднять руку/i);
          if (hb && hb.getAttribute('aria-pressed') !== 'true') {
            hb.click();
            done.push('підняв руку ✋');
          }
        }
        // Субтитри
        if (plan.captions === 'on' || plan.captions === 'off') {
          const capBtn = findCaptionsButton();
          if (capBtn) {
            capBtn.click();
            done.push(plan.captions === 'on' ? 'увімкнув субтитри 💬' : 'вимкнув субтитри');
          }
        }
        // Відкрити чат
        if (plan.openChat) {
          await ensureMeetChatOpen();
          done.push('відкрив чат 💬');
        }
        // Конспект
        if (plan.sendSummary) {
          runBg(() => handleTelegramTextCommand('/конспект'));
          done.push('запустив конспект 📚');
        }

        const statusLine = done.length ? `✅ Виконав: ${done.join(', ')}\n` : '';
        const draft = String(plan.chatDraft || '').trim();
        if (draft) {
          STATE.replyDraftSeq = (STATE.replyDraftSeq || 0) + 1;
          const draftId = String(STATE.replyDraftSeq);
          STATE.replyDrafts.set(draftId, draft);
          STATE.pendingRollCallText = draft;
          STATE.pendingRollCallCreatedAt = NOW();
          await sendTelegram(
            `🤖 ${statusLine}${plan.note ? plan.note + '\n\n' : ''}📝 Чернетка в чат Meet:\n«${draft}»`,
            {
              reply_markup: {
                inline_keyboard: [
                  [
                    { text: '✅ Відправити', callback_data: `rc_send:${draftId}` },
                    { text: '❌ Не надсилати', callback_data: `rc_skip:${draftId}` }
                  ],
                  [{ text: '✏️ Змінити текст', callback_data: `rc_edit:${draftId}` }]
                ]
              }
            }
          );
        } else {
          await sendTelegram(`🤖 ${statusLine}${plan.note || 'Готово!'}`);
        }

        if (plan.leave) {
          await leaveCallAndReset('🚪 Вийшов із Google Meet за командою /ші.');
        }
      } catch (e) {
        await sendTelegram('❌ Помилка /ші: ' + String(e.message || e));
      }
      return;
    }

    const joinSlash = /^\/(?:join|підключ[а-яіїєґ]*|подключ[а-яіїєґ]*)(?:\s+(.+))?$/i.exec(text);
    if (joinSlash) {
      await handleJoinLessonRequest(joinSlash[1] || '');
      return;
    }

    if (/^\/(?:lang|мова|язык)(?:\s|$)/i.test(text)) {
      await sendTelegram('🌐 Налаштування мови (натисни кнопку, щоб перемкнути):', { reply_markup: getLangKeyboard() });
      return;
    }

    if (!text.startsWith('/')) {
      const lp = loadLangPrefs();
      const allowUk = lp.cmdLang === 'both' || lp.cmdLang === 'uk';
      const allowRu = lp.cmdLang === 'both' || lp.cmdLang === 'ru';

      const joinNat = /(?:подключи(?:с[ья]|ть)|підключ(?:ис[ья]|ити|іть)|зайди|підєднайс[яь]|присоединис[ья]|открой\s+урок|відкрий\s+урок)\s+(?:к|на|до|в|у)?\s*(?:урок[уа]?\s+)?([\p{L}\p{N}\s]+)$/iu.exec(text);
      if (joinNat && joinNat[1] && !/^(?:чат|меню|админ|адмін|микро|мікро)/i.test(joinNat[1].trim())) {
        await handleJoinLessonRequest(joinNat[1].trim());
        return;
      }

      const sayRe = /(?:^|\s)(?:напиши|скажи|отправь|відправ|передай|напечатай|надрукуй|черкни)(?:\s+(?:в|у)\s+(?:чат|мит|міт|meet))?(?:\s*,?\s*(?:що|что|:))?\s+([\s\S]+)$/i;
      const sayM = sayRe.exec(text);
      if (sayM && sayM[1] && !/^(?:конспект|дз|домашк|меню|помощь|допомог|експорт|экспорт|файл)/i.test(sayM[1].trim())) {
        const rawBody = stripOuterQuotes(sayM[1].trim());
        const finalBody = await translateIfNeededForChat(rawBody);
        const ok = await sendDirectChatMessage(finalBody);
        await sendTelegram(ok ? `💬 Написав у чат Meet:\n«${finalBody}»` : '❌ Не вдалося знайти поле чату Meet.');
        return;
      }

      if (/(?:меню|команд[иы]|помощ|допомог|що ти вмієш|что ты умеешь)/i.test(text) && !/адмін|админ/i.test(text)) {
        await handleTelegramTextCommand('/menu');
        return;
      }

      if (/(?:мова|язык|поменяй язык|зміни мову)/i.test(text)) {
        await sendTelegram('🌐 Налаштування мови (натисни кнопку, щоб перемкнути):', { reply_markup: getLangKeyboard() });
        return;
      }

      if (/(?:подними|підніми|опусти|руку|рука)/i.test(text)) {
        await handleTelegramTextCommand('/рука');
        return;
      }

      if (/(?:відкрий|открой|покажи).{0,10}чат/i.test(text)) {
        await handleTelegramTextCommand('/openchat');
        return;
      }

      if (/(?:експорт|экспорт|скачати|скачать|скинь\s+файл|отправь\s+файл|вигрузи|выгрузи)/i.test(text)) {
        const fmt = /\bmd\b|markdown/i.test(text) ? 'md' : (/\btxt\b|текст/i.test(text) ? 'txt' : 'html');
        await sendTelegramDocument(fmt);
        return;
      }

      if (/(?:конспект|підсумок|підсумки|итог|итоги|саммари|резюме|запиши\s+урок|сделай\s+конспект|зроби\s+конспект)/i.test(text)) {
        const isWeek = (allowUk && /тиждень|тижня|усі|всі/i.test(text)) || (allowRu && /недел|все/i.test(text));
        await handleTelegramTextCommand(isWeek ? '/week' : '/конспект');
        return;
      }

      if (/(?:що\s+було|что\s+было|пропустив|пропустил|про\s+що\s+мова|о\s+ч[её]м\s+речь|перескаж|перекаж|вкратце|коротко)/i.test(text)) {
        await handleTelegramTextCommand('/recap');
        return;
      }

      if (/(?:\bдз\b|д\/з|домашк|домашн[єе]|що\s+задали|что\s+задали)/i.test(text)) {
        await handleTelegramTextCommand('/hw');
        return;
      }

      if (/(?:екран|экран|виріши|реши|розв.?яж|підкажи|подскажи|помоги\s+с\s+задач|допоможи\s+з\s+задач)/i.test(text)) {
        await handleTelegramTextCommand('/ask');
        return;
      }

      if (/(?:вийди|выйди|покинь|закрий\s+урок|закрой\s+урок|вимкни\s+урок|выключи\s+урок|виходь|уходи|выходи|выход|вихід|закончи|закінчи|ливай)/i.test(text)) {
        await handleTelegramTextCommand('/leave');
        return;
      }
      const cleanNat = text.toLowerCase().replace(/[!?.…,;:]+$/g, '').trim();
      if (/(?:статус|состояние|стан|как\s+там|як\s+там|що\s+на\s+уроц|что\s+на\s+урок|ти\s+тут|ты\s+тут|працюєш|работаешь|живой|живий)/i.test(cleanNat)) {
        await handleTelegramTextCommand('/status');
        return;
      }
      if (/(?:останні|последние|субтитр|що\s+казали|что\s+говорили|що\s+сказав|что\s+сказал|текст\s+урок|що\s+було\s+в\s+чаті)/i.test(cleanNat)) {
        await handleTelegramTextCommand('/last');
        return;
      }
      if (/(?:діагностик|диагностик|самоперевірк|самопроверк|проверь\s+все|перевір\s+усе|проверь\s+скрипт|перевір\s+скрипт|\bлог[и]?\b|\bтест\b)/i.test(cleanNat)) {
        await handleTelegramTextCommand('/diag');
        return;
      }
      if (/(?:пауза|на\s+паузу|стоп\s+розклад|стоп\s+расписание|останови\s+расписание|зупини\s+розклад|выключи\s+расписание|вимкни\s+розклад)/i.test(cleanNat)) {
        await handleTelegramTextCommand('/pause');
        return;
      }
      if (/(?:віднови|продовж|возобнови|продолжи|зніми\s+паузу|сними\s+паузу|включи\s+розклад|увімкни\s+розклад|включи\s+расписание)/i.test(cleanNat)) {
        await handleTelegramTextCommand('/resume');
        return;
      }
    }

    const lower = text.toLocaleLowerCase('uk-UA');

    if (/^\/?(?:openchat|відкрити\s+чат|открыть\s+чат|чат|chat)$/i.test(text)) {
      const input = await ensureMeetChatOpen();
      if (input) {
        setStatus('Відкрив чат у Meet', 'active');
        await sendTelegram('💬 Відкрив чат у Google Meet.');
      } else {
        await sendTelegram('❌ Не знайшов кнопку чату в Meet / Zoom.');
      }
      return;
    }

    if (/^\/?(?:напиши|написати|say)$/i.test(text)) {
      await sendTelegram('✏️ Напиши текст після команди, наприклад:\n/say вибачте, мікро не працює');
      return;
    }
    const writeMatch = /^\/?(?:напиши|написати|чат|chat|say)\s+([\s\S]+)$/i.exec(text);
    if (writeMatch) {
      const msgToSend = stripOuterQuotes(writeMatch[1]);
      if (!msgToSend) {
        await sendTelegram('⚠️ Напиши текст після команди, наприклад: /напиши вибачте, мікро не працює');
        return;
      }
      const ok = await sendDirectChatMessage(msgToSend);
      if (ok) {
        setStatus(`Написав у чат Meet: ${msgToSend.slice(0, 28)}`, 'active');
        await sendTelegram(`💬 Написав у чат Meet:\n«${msgToSend}»`);
      } else {
        await sendTelegram('❌ Не вдалося знайти поле чату в Google Meet.');
      }
      return;
    }

    const cleanCmd = stripOuterQuotes(text.replace(/^\/+/, '').trim());
    if (/^(?:выйд[иі]|выйти|вийд[иі]|вийти|leave|exit)(?:\s+(?:с|із|з)\s+(?:урока|уроку|конференц[иії]|міта|meet))?$/i.test(cleanCmd)) {
      await leaveCallAndReset('🚪 Вийшов із Google Meet за твоєю командою в Telegram.');
      return;
    }

    if (/^(?:рука|hand|підніми\s+руку|подними\s+руку)$/i.test(cleanCmd)) {
      const raiseBtn = findButtonByLabel(/підняти руку|raise hand|поднять руку/i);
      if (raiseBtn) {
        raiseBtn.click();
        await sendTelegram('✋ Підняв руку в Google Meet.');
        return;
      }
      const lowerBtn = findButtonByLabel(/опустити руку|lower hand|опустить руку/i);
      if (lowerBtn) {
        lowerBtn.click();
        await sendTelegram('👇 Опустив руку в Google Meet.');
        return;
      }
      await sendTelegram('❌ Кнопку руки не знайдено.');
      return;
    }
    if (/^(?:опусти|опусти\s+руку|опустити\s+руку|lower)$/i.test(cleanCmd)) {
      const lowerBtn = findButtonByLabel(/опустити руку|lower hand|опустить руку/i);
      if (lowerBtn) {
        lowerBtn.click();
        await sendTelegram('👇 Опустив руку в Google Meet.');
      } else {
        await sendTelegram('ℹ️ Рука і так опущена.');
      }
      return;
    }

    if (/^(?:конспект|summary)$/i.test(cleanCmd)) {
      await sendTelegram('⏳ Готую конспект…');
      const ok = await generateAndSendLessonSummary({ manual: true });
      if (!ok) await sendTelegram('⚠️ Поки замало даних для конспекту.');
      return;
    }

    if (/^(?:last|останні|субтитри)$/i.test(cleanCmd)) {
      const lines = STATE.buffer.slice(-10).map((item, idx) => `${idx + 1}. ${item.text}`).join('\n');
      await sendTelegram(lines ? `📝 Останні субтитри:\n${lines}` : '📝 Субтитрів поки немає.');
      return;
    }

    if (/^(?:hw|дз|домашка)$/i.test(cleanCmd)) {
      await sendTelegram(formatDailyHomeworkMessage());
      return;
    }

    if (/^(?:week|тиждень|неделя|notes|конспекти)$/i.test(cleanCmd)) {
      const text = formatWeeklyNotesText();
      const chunkSize = 3700;
      for (let i = 0; i < text.length; i += chunkSize) {
        await sendTelegram(text.slice(i, i + chunkSize));
      }
      return;
    }

    const onceMatch = /^\/?once\s+(\d{1,2}:\d{2})\s+(https:\/\/meet\.google\.com\/[a-z0-9-]+)(?:\s+(.+))?$/i.exec(text);
    if (onceMatch) {
      const hhmm = onceMatch[1].padStart(5, '0');
      const mUrl = onceMatch[2];
      const subj = (onceMatch[3] || 'Разовий урок').trim();
      const list = loadOneTimeLessons();
      list.push({ date: getTodayKey(), start: hhmm, subject: subj, url: mUrl });
      saveOneTimeLessons(list);
      await sendTelegram(`⚡ Додав одноразовий урок на сьогодні:\n${subj} — о ${hhmm}\n${mUrl}\n(Видалиться сам завтра!)`);
      return;
    }

    if (/^(?:diag|log|лог|діагностика|диагностика)$/i.test(cleanCmd)) {
      await sendTelegram(formatDiagMessage());
      return;
    }

    const askMatch = /^\/?(?:ask|реши|виріши|розвяжи|розв'яжи|екран)(?:\s+([\s\S]+))?$/i.exec(text);
    if (askMatch) {
      if (!isInActiveCall()) {
        await sendTelegram('⚠️ Команда /ask працює лише під час активного уроку в Meet / Zoom.');
        return;
      }
      if (!CONFIG.SEND_TO_GEMINI || !hasAnyAiAccess()) {
        await sendTelegram('⚠️ Не заповнений GEMINI_API_KEY.');
        return;
      }
      const userHint = stripOuterQuotes(askMatch[1] || '');
      const frame = capturePresentationFrame({ maxWidth: 1600, quality: 0.88 });
      const recent = STATE.buffer.slice(-CONFIG.BUFFER_SIZE).map(item => item.text).join('\n');
      if (!frame && !recent) {
        await sendTelegram('⚠️ Немає ані скріну екрана, ані субтитрів.');
        return;
      }
      await sendTelegram('🧠 Аналізую екран і субтитри…');
      const prompt = [
        'Подивись на скріншот екрана вчителя та останні репліки субтитрів.',
        userHint ? `Додатковий запит учня: ${userHint}` : 'Виконай або поясни завдання, яке зараз показано на екрані.',
        'Дай чітку, зрозумілу відповідь українською мовою (спочатку короткий результат/відповідь, потім коротке пояснення кроків).',
        '',
        'Останні субтитри:',
        recent || '(субтитрів немає)'
      ].join('\n');
      const answer = await askGemini(prompt, frame, { thinkingLevel: 'medium', maxOutputTokens: 900, timeout: 22000 });
      await sendTelegram(answer ? `🧠 Відповідь з екрана:\n\n${cleanReadableText(answer)}` : '❌ AI не зміг розпізнати завдання.');
      return;
    }

    // 4e. Що було за останні 5-10 хвилин: /recap
    if (/^(?:recap|пропустил|пропустив|що_було|дайджест)$/i.test(cleanCmd)) {
      if (!isInActiveCall()) {
        await sendTelegram('⚠️ Команда /recap працює лише під час активного уроку в Meet / Zoom.');
        return;
      }
      if (!CONFIG.SEND_TO_GEMINI || !hasAnyAiAccess()) {
        await sendTelegram('⚠️ Не заповнений GEMINI_API_KEY.');
        return;
      }
      const recent = STATE.lessonTranscript.slice(-35).join('\n').slice(-3500);
      const frame = capturePresentationFrame({ maxWidth: 1280, quality: 0.8 });
      if (!recent && !frame) {
        await sendTelegram('ℹ️ Поки немає субтитрів або кадру для дайджесту.');
        return;
      }
      await sendTelegram('⏱ Готую короткий огляд останніх хвилин…');
      const prompt = [
        'Коротко (3–5 маркованих пунктів українською) підсумуй, що відбувалося на уроці за останні 5–10 хвилин:',
        '• яку тему або задачу зараз розбирають',
        '• чи оголошували оцінки, тест, Д/з або чи викликали когось.',
        '',
        'Останні субтитри:',
        recent || '(немає)'
      ].join('\n');
      const recap = await askGemini(prompt, frame, { thinkingLevel: 'low', maxOutputTokens: 450, timeout: 15000 });
      await sendTelegram(recap ? `⏱ Останні хвилини уроку:\n\n${cleanReadableText(recap)}` : '❌ Не вдалося сформувати дайджест.');
      return;
    }

    // 4f. Пауза розкладу: /pause [always] та /resume
    if (/^(?:pause|пауза)(?:\s+(always|назавжди))?$/i.test(cleanCmd)) {
      const isAlways = /\s+(always|назавжди)$/i.test(cleanCmd);
      setSchedulePause(isAlways ? 'always' : 'today');
      await sendTelegram(
        isAlways
          ? '⏸ Авто-вхід за розкладом поставлено на паузу (до команди /resume).'
          : '⏸ Авто-вхід за розкладом поставлено на паузу до кінця сьогоднішнього дня (або до /resume).'
      );
      return;
    }
    if (/^(?:resume|відновити|продовжити|старт)$/i.test(cleanCmd)) {
      setSchedulePause('');
      await sendTelegram('▶️ Розклад знову активний.');
      return;
    }

    // 5. Статус (показує учасників, останні 5 рядків, скрін екрана та що зараз на уроці)
    if (/^(?:mystats|weekstats|мій тиждень|мой тиждень|моя статистика|статистика тижня|моя неделя|итоги недели)$/i.test(cleanCmd)) {
      await sendTelegram(formatWeeklyShareCard());
      return;
    }

    const awayTimedMatch = cleanCmd.match(/^(?:away|afk|відійшов|отошел|отошёл)(?:\s+(\d{1,3}))?$/i);
    if (awayTimedMatch) {
      const mins = awayTimedMatch[1] ? Math.min(180, Math.max(1, parseInt(awayTimedMatch[1], 10))) : 0;
      if (STATE._awayTimerId) { clearTimeout(STATE._awayTimerId); STATE._awayTimerId = null; }
      if (mins > 0) {
        STATE._awayTimerId = setTimeout(() => {
          STATE._awayTimerId = null;
          if (STATE.awayMode) {
            void sendTelegram(`⏰ ${mins} хв минуло — повертаєшся на урок? (Напиши /back, щоб зняти режим «відійшов».)`);
          }
        }, mins * 60 * 1000);
      }
      STATE.awayMode = true;
      await sendTelegram(mins > 0 ? `🚶 Режим «відійшов» увімкнено на ${mins} хв — нагадаю, коли час вийде!` : '🚶 Режим «відійшов» увімкнено. Напиши /back, коли повернешся.');
      return;
    }

    if (false) {
      STATE.awayMode = true;
      try { ensureMicAndCameraOff(true); } catch (_) {}
      setStatus('🚨 Режим «Відійшов» — камера/мікро ВИМК, сповіщення в TG активне', 'alert');
      return;
    }
    if (/^(?:back|повернувся|вернулся|на\s+місці|на\s+месте)$/i.test(cleanCmd)) {
      STATE.awayMode = false;
      if (STATE._awayTimerId) { clearTimeout(STATE._awayTimerId); STATE._awayTimerId = null; }
      setStatus('🟢 Повернувся — звичайний режим', 'active');
      return;
    }
    if (/^(?:статус(?:\s+урок[ау])?|status)[!?.…]*$/i.test(cleanCmd)) {
      const lesson = getCurrentScheduledLesson();
      const count = getParticipantCount();
      const lastLines = STATE.buffer.slice(-5).map(item => `  ${item.text}`).join('\n') || '  (поки немає)';
      const screenFrame = capturePresentationFrame();

      await sendTelegram([
        `📊 Статус ${CONFIG.APP_NAME || 'MeetMate'}:`,
        `• Урок: ${lesson ? lesson.subject : 'поза розкладом'}`,
        `• Учасників: ${count !== null ? count : 'невідомо'}`,
        `• Субтитри: ${STATE.captionsRoot ? 'активні' : 'очікуються'} (${STATE.lessonTranscript.length} рядків)`,
        `• Стан: ${STATE.status}`,
        '',
        '💬 Останні 5 реплік:',
        lastLines
      ].join('\n'));

      if (screenFrame) {
        await sendTelegramPhoto(screenFrame, '🖥 Зараз на екрані в Meet');
      }

      if (CONFIG.SEND_TO_GEMINI && (CONFIG.GEMINI_API_KEY || CONFIG.OPENROUTER_API_KEY || CONFIG.GROQ_API_KEY) && (STATE.buffer.length || screenFrame)) {
        const nowContext = STATE.buffer.slice(-10).map(item => item.text).join('\n');
        const whatNow = await askGemini(
          [
            'Опиши в 1–2 простих реченнях українською, що саме зараз відбувається на уроці (пояснюють презентацію, розбирають задачу, обговорюють тему, перекличка тощо).',
            'Субтитри:',
            nowContext || '(немає)'
          ].join('\n\n'),
          screenFrame,
          { thinkingLevel: 'low', maxOutputTokens: 180, timeout: 9000 }
        );
        if (whatNow) {
          await sendTelegram(`👀 Зараз на уроці:\n${whatNow}`);
        }
      }
      return;
    }

    // 6. Довідка / меню кнопок
    if (/^(?:помощь|допомога|help|start|меню|menu)$/i.test(cleanCmd)) {
      await sendTelegram(
        [
          `🤖 Команди ${CONFIG.APP_NAME || 'MeetMate'}:`,
          '• /ask [текст] — вирішити задачу з екрана',
          '• /recap — що було за останні 5–10 хв',
          '• /say <текст> — відправити в чат Meet',
          '• /openchat — відкрити чат Meet',
          '• /hand — підняти/опустити руку',
          '• /summary — конспект зараз',
          '• /hw — зібране Д/з за сьогодні',
          '• /diag — діагностика і лог подій',
          '• /pause / /resume — пауза розкладу',
          '• /status — стан уроку | /leave — вийти'
        ].join('\n'),
        {
          reply_markup: {
            inline_keyboard: [
              [
                { text: '🧠 Вирішити з екрана', callback_data: 'ask_screen' },
                { text: '⏱ Що було щойно', callback_data: 'recap_now' }
              ],
              [
                { text: '💬 Відкрити чат', callback_data: 'open_chat' },
                { text: '✋ Рука', callback_data: 'toggle_hand' }
              ],
              [
                { text: '📚 Конспект', callback_data: 'summary_now' },
                { text: '📝 Д/з', callback_data: 'hw_now' }
              ],
              [
                { text: '🚀 До уроку', callback_data: 'open_join_menu' },
                { text: '🌐 Мова / Язык', callback_data: 'open_lang_menu' }
              ],
              [
                { text: '🚪 Вийти з уроку', callback_data: 'leave_call_now' }
              ]
            ]
          }
        }
      );
    }
  }

  async function registerTelegramCommands() {
    if (STATE.tgCommandsRegistered || !CONFIG.BOT_TOKEN) return;
    STATE.tgCommandsRegistered = true;
    try {
      await gmRequest({
        method: 'POST',
        url: `https://api.telegram.org/bot${CONFIG.BOT_TOKEN}/setMyCommands`,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify({
          commands: [
            { command: 'ask', description: 'Вирішити задачу з екрана' },
            { command: 'recap', description: 'Що було за останні 5–10 хв' },
            { command: 'say', description: 'Написати в чат Meet (/say текст)' },
            { command: 'openchat', description: 'Відкрити чат у Meet' },
            { command: 'leave', description: 'Вийти з уроку' },
            { command: 'hand', description: 'Підняти або опустити руку' },
            { command: 'summary', description: 'Зробити конспект зараз' },
            { command: 'status', description: 'Статус уроку' },
            { command: 'last', description: 'Останні 10 рядків субтитрів' },
            { command: 'hw', description: 'Домашнє завдання за сьогодні' },
            { command: 'diag', description: 'Діагностика і лог подій' },
            { command: 'pause', description: 'Пауза розкладу (/resume щоб відновити)' },
            { command: 'resume', description: 'Відновити розклад' },
            { command: 'menu', description: 'Показати кнопки керування' }
          ]
        })
      });
    } catch (_) {}
  }

  async function pollTelegramCommands() {
    if (!CONFIG.TELEGRAM_REMOTE_CONTROL || STATE.leftCallTriggered || STATE.tgPollingBusy) return;
    if (isCloudMode()) {
      const inCall = isInActiveCall();
      const isHome = location.pathname === '/' || location.pathname === '';
      if (!inCall && !isHome) return;
      const now = NOW();
      const hasPendingButtons = Boolean(STATE.pendingRollCallText) && (NOW() - (STATE.pendingRollCallCreatedAt || 0) < 90000);
      const pollInterval = hasPendingButtons ? 900 : (inCall ? Math.min(CONFIG.TG_POLL_INTERVAL_MS || 2200, 1800) : Math.max(CONFIG.TG_POLL_INTERVAL_MS || 2200, 6000));
      if (now - STATE.lastTgPollAt < pollInterval) return;
      STATE.lastTgPollAt = now;
      STATE.tgPollingBusy = true;
      try {
        const data = await cloudPost('/api/poll', {}, 10000);
        const events = Array.isArray(data.events) ? data.events : [];
        const runBg = fn => Promise.resolve().then(fn).catch(err => console.warn('[MeetMate] BG task:', err));
        const isSlowCmd = txt => /^\/(?:конспект|summary|recap|що\s+було|ask|питання|hw|дз)(?:\s|$)/i.test(String(txt || '').trim());
        for (const ev of events) {
          if (ev.type === 'message' && typeof ev.text === 'string') {
            const msgText = ev.text;
            if (isSlowCmd(msgText)) {
              runBg(() => handleTelegramTextCommand(msgText));
            } else {
              await handleTelegramTextCommand(msgText);
              if (STATE.leftCallTriggered) return;
            }
          } else if (ev.type === 'callback_query') {
            const cq = ev;
            if (cq.data === 'leave_call' || cq.data === 'leave_call_now') {
              await leaveCallAndReset('🚪 Вийшов із Google Meet за кнопкою в Telegram.');
              return;
            } else if (cq.data === 'toggle_hand') {
              runBg(() => handleTelegramTextCommand('/рука'));
            } else if (cq.data === 'open_chat') {
              runBg(() => handleTelegramTextCommand('/openchat'));
            } else if (cq.data === 'summary_now') {
              runBg(() => handleTelegramTextCommand('/конспект'));
            } else if (cq.data === 'hw_now') {
              runBg(() => handleTelegramTextCommand('/hw'));
            } else if (cq.data === 'open_join_menu') {
              runBg(() => handleJoinLessonRequest(''));
            } else if (typeof cq.data === 'string' && /^join_idx:(\d+)$/.test(cq.data)) {
              const idx = Number(cq.data.split(':')[1]);
              const chosen = Array.isArray(STATE.joinChoices) ? STATE.joinChoices[idx] : null;
              if (chosen && chosen.url) {
                await sendTelegram(`🚀 Підключаюсь до «${chosen.subject}»…`);
                window.location.assign(chosen.url);
              } else {
                await sendTelegram('⚠️ Список застарів — натисни «🚀 До уроку» ще раз.');
              }
            } else if (cq.data === 'open_lang_menu') {
              await sendTelegram('🌐 Налаштування мови (натисни кнопку, щоб перемкнути):', { reply_markup: getLangKeyboard() });
            } else if (cq.data === 'lang_chat_toggle') {
              const cur = loadLangPrefs();
              const next = saveLangPrefs({ chatLang: cur.chatLang === 'uk' ? 'ru' : 'uk' });
              await sendTelegram(`✅ Мову повідомлень у чат Meet змінено на: ${next.chatLang === 'uk' ? '🇺🇦 УКР' : '🇷🇺 РУС'}`, { reply_markup: getLangKeyboard() });
            } else if (cq.data === 'lang_cmd_toggle') {
              const cur = loadLangPrefs();
              const order = { both: 'uk', uk: 'ru', ru: 'both' };
              const next = saveLangPrefs({ cmdLang: order[cur.cmdLang] || 'both' });
              const lbl = next.cmdLang === 'uk' ? '🇺🇦 УКР' : (next.cmdLang === 'ru' ? '🇷🇺 РУС' : '🇺🇦+🇷🇺');
              await sendTelegram(`✅ Мову команд змінено на: ${lbl}`, { reply_markup: getLangKeyboard() });
            } else if (cq.data === 'exp_html' || cq.data === 'exp_md' || cq.data === 'exp_txt') {
              const fmt = cq.data.slice(4);
              runBg(() => sendTelegramDocument(fmt));
            } else if (cq.data === 'ask_screen') {
              runBg(() => handleTelegramTextCommand('/ask'));
            } else if (cq.data === 'recap_now') {
              runBg(() => handleTelegramTextCommand('/recap'));
            } else if (typeof cq.data === 'string' && /^(rc_send|rc_skip|rc_edit)(?::(\d+))?$/.test(cq.data)) {
              const m = cq.data.match(/^(rc_send|rc_skip|rc_edit)(?::(\d+))?$/);
              const action = m[1];
              const draftId = m[2] || '';
              const btnKey = draftId ? `d:${draftId}` : Number(cq.message_id || cq.message?.message_id || 0);
              if (btnKey && STATE.actedRollCallMsgIds.has(btnKey)) continue;
              if (action === 'rc_send') {
                const p = (draftId && STATE.replyDrafts.get(draftId)) || STATE.pendingRollCallText;
                if (!p) continue;
                if (draftId) STATE.replyDrafts.delete(draftId);
                STATE.pendingRollCallText = '';
                STATE.pendingRollCallCreatedAt = 0;
                STATE.awaitingRollCallEdit = false;
                if (btnKey) STATE.actedRollCallMsgIds.add(btnKey);
                const ok = await sendDirectChatMessage(p);
                await sendTelegram(ok ? `💬 Відправив у чат Meet:\n«${p}»` : '❌ Не вдалося знайти поле чату.');
              } else if (action === 'rc_skip') {
                if (draftId && !STATE.replyDrafts.has(draftId)) continue;
                if (!draftId && !STATE.pendingRollCallText && !STATE.awaitingRollCallEdit) continue;
                if (draftId) STATE.replyDrafts.delete(draftId);
                STATE.pendingRollCallText = '';
                STATE.pendingRollCallCreatedAt = 0;
                STATE.awaitingRollCallEdit = false;
                if (btnKey) STATE.actedRollCallMsgIds.add(btnKey);
                await sendTelegram('🚫 Добре, нічого не відправляв у чат Meet.');
              } else if (action === 'rc_edit') {
                if (draftId && !STATE.replyDrafts.has(draftId)) continue;
                STATE.awaitingRollCallEdit = true;
                if (draftId) STATE.replyDrafts.delete(draftId);
                if (btnKey) STATE.actedRollCallMsgIds.add(btnKey);
                await sendTelegram('✏️ Напиши текст, який треба відправити в чат Meet (без /):');
              }
            }
          }
        }
      } catch (err) {
        console.warn('[MeetMate] Cloud poll:', err);
      } finally {
        STATE.tgPollingBusy = false;
      }
      return;
    }
    if (!CONFIG.BOT_TOKEN || !CONFIG.CHAT_ID) return;
    const inCall = isInActiveCall();
    const isHome = location.pathname === '/' || location.pathname === '';
    if (!inCall && !isHome) return;

    const now = NOW();
    const pollInterval = inCall ? CONFIG.TG_POLL_INTERVAL_MS : Math.max(CONFIG.TG_POLL_INTERVAL_MS, 8000);
    if (now - STATE.lastTgPollAt < pollInterval) return;
    STATE.lastTgPollAt = now;
    STATE.tgPollingBusy = true;

    try {
      const requestBody = STATE.tgInitialized
        ? {
            offset: STATE.tgOffset,
            limit: 20,
            timeout: 0,
            allowed_updates: ['message', 'callback_query']
          }
        : {
            offset: -1,
            limit: 1,
            timeout: 0,
            allowed_updates: ['message', 'callback_query']
          };

      const response = await gmRequest({
        method: 'POST',
        url: `https://api.telegram.org/bot${CONFIG.BOT_TOKEN}/getUpdates`,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify(requestBody)
      });
      if (response.status < 200 || response.status >= 300) return;
      const payload = JSON.parse(response.responseText || '{}');
      if (payload.ok !== true || !Array.isArray(payload.result)) return;

      // При першому запуску на сторінці просто фіксуємо останній update_id, щоб не виконати старі команди.
      if (!STATE.tgInitialized) {
        STATE.tgInitialized = true;
        registerTelegramCommands();
        if (payload.result.length) {
          const last = payload.result[payload.result.length - 1];
          if (typeof last.update_id === 'number') STATE.tgOffset = last.update_id + 1;
        }
        return;
      }

      for (const update of payload.result) {
        if (typeof update.update_id === 'number') {
          STATE.tgOffset = Math.max(STATE.tgOffset, update.update_id + 1);
        }

        const msg = update.message;
        if (msg && String(msg.chat?.id || '') === String(CONFIG.CHAT_ID) && typeof msg.text === 'string') {
          await handleTelegramTextCommand(msg.text);
          if (STATE.leftCallTriggered) return;
        }

        const cq = update.callback_query;
        if (!cq || String(cq.message?.chat?.id || '') !== String(CONFIG.CHAT_ID)) continue;

        if (cq.data === 'leave_call' || cq.data === 'leave_call_now') {
          const validDropBtn = cq.data === 'leave_call_now' ||
            (STATE.dropAlertMessageId && cq.message?.message_id === STATE.dropAlertMessageId);
          if (validDropBtn) {
            await answerCallbackQuery(cq.id, 'Виходжу з уроку…');
            await leaveCallAndReset('🚪 Вийшов із Google Meet за кнопкою в Telegram.');
            return;
          }
          await answerCallbackQuery(cq.id, 'Ця кнопка вже неактуальна');
        } else if (cq.data === 'toggle_hand') {
          await answerCallbackQuery(cq.id, 'Перемикаю руку…');
          await handleTelegramTextCommand('/рука');
        } else if (cq.data === 'open_chat') {
          await answerCallbackQuery(cq.id, 'Відкриваю чат…');
          await handleTelegramTextCommand('/openchat');
        } else if (cq.data === 'summary_now') {
          await answerCallbackQuery(cq.id, 'Готую конспект…');
          await handleTelegramTextCommand('/конспект');
        } else if (cq.data === 'ask_screen') {
          await answerCallbackQuery(cq.id, 'Аналізую екран…');
          await handleTelegramTextCommand('/ask');
        } else if (cq.data === 'recap_now') {
          await answerCallbackQuery(cq.id, 'Готую дайджест…');
          await handleTelegramTextCommand('/recap');
        } else if (cq.data === 'rc_send') {
          const phrase = STATE.pendingRollCallText;
          STATE.pendingRollCallText = '';
          STATE.awaitingRollCallEdit = false;
          STATE.pendingRollCallMsgId = 0;
          if (!phrase) {
            await answerCallbackQuery(cq.id, 'Це повідомлення вже неактуальне');
          } else {
            await answerCallbackQuery(cq.id, 'Відправляю в чат…');
            const ok = await sendDirectChatMessage(phrase);
            if (ok) {
              setStatus(`Перекличка: відправив «${phrase}»`, 'active');
              await sendTelegram(`💬 Відправив у чат Meet:\n«${phrase}»`);
            } else {
              await sendTelegram('❌ Не вдалося знайти поле чату в Google Meet.');
            }
          }
        } else if (cq.data === 'rc_skip') {
          STATE.pendingRollCallText = '';
          STATE.awaitingRollCallEdit = false;
          STATE.pendingRollCallMsgId = 0;
          await answerCallbackQuery(cq.id, 'Скасовано');
          await sendTelegram('🚫 Добре, нічого не відправляв у чат Meet.');
        } else if (cq.data === 'rc_edit') {
          STATE.awaitingRollCallEdit = true;
          await answerCallbackQuery(cq.id, 'Напиши свій текст у Telegram');
          await sendTelegram('✏️ Напиши текст, який треба відправити в чат Meet (звичайним повідомленням, без /):');
        }
      }
    } catch (error) {
      console.warn('[MeetMate] Telegram poll:', error);
    } finally {
      STATE.tgPollingBusy = false;
    }
  }

  function extractInteractionText(payload) {
    if (!payload || typeof payload !== 'object') return '';
    if (typeof payload.output_text === 'string' && payload.output_text.trim()) {
      return payload.output_text.trim();
    }

    const chunks = [];
    const output = Array.isArray(payload.steps) ? payload.steps : (Array.isArray(payload.output) ? payload.output : []);
    for (const item of output) {
      if (!item || typeof item !== 'object') continue;
      if (typeof item.text === 'string' && item.text.trim()) chunks.push(item.text.trim());
      if (typeof item.output_text === 'string' && item.output_text.trim()) chunks.push(item.output_text.trim());
      if (Array.isArray(item.content)) {
        for (const part of item.content) {
          if (part && typeof part.text === 'string' && part.text.trim()) chunks.push(part.text.trim());
        }
      }
    }
    return [...new Set(chunks)].join('\n').trim();
  }

  function formatAiErrorShort(err) {
    const code = err && err.status ? String(err.status) : '';
    const msg = String(err && err.message ? err.message : '').toLowerCase();
    if (code === '429' || /quota|rate|limit/i.test(msg)) return '429 ліміт';
    if (code === '401' || code === '403' || /api key|permission|unauth/i.test(msg)) return `${code || '403'} ключ`;
    if (code === '503' || /overloaded|unavailable|high demand/i.test(msg)) return '503 перегруз';
    if (/timeout|очікування/i.test(msg)) return 'таймаут';
    return code ? `HTTP ${code}` : (err && err.message ? err.message.slice(0, 32) : 'помилка');
  }

  function isModelCoolingDown(key) {
    const until = STATE.modelCooldowns.get(key) || 0;
    if (until > NOW()) return true;
    if (until) STATE.modelCooldowns.delete(key);
    return false;
  }

  function cooldownModel(key, ms) {
    STATE.modelCooldowns.set(key, NOW() + ms);
  }

  async function askOpenAiCompatible(endpoint, apiKey, modelName, input, imageData = null, options = {}, providerLabel = 'OpenRouter') {
    const maxChars = options.maxPromptChars || CONFIG.MAX_CONTEXT_CHARS;
    const promptText = String(input || '').slice(0, maxChars);
    const imageList = Array.isArray(imageData)
      ? imageData.filter(img => img && img.base64)
      : (imageData && imageData.base64 ? [imageData] : []);

    const sysText = options.systemInstruction || [
      'Ти — помічник учня під час онлайн-уроку в школі. Пиши простою, живою українською мовою, без складних зворотів.',
      'Дай коротку, готову до озвучення відповідь (1–2 прості речення), без вступів на кшталт «Ось відповідь».'
    ].join(' ');

    const userContent = (providerLabel === 'OpenRouter' && imageList.length)
      ? [
          { type: 'text', text: promptText },
          ...imageList.map(img => ({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType || 'image/jpeg'};base64,${img.base64}` }
          }))
        ]
      : promptText;

    const body = {
      model: modelName,
      messages: [
        { role: 'system', content: sysText },
        { role: 'user', content: userContent }
      ],
      max_tokens: options.maxOutputTokens || 512,
      temperature: 0.3
    };

    const headers = {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    };
    if (providerLabel === 'OpenRouter') {
      headers['HTTP-Referer'] = 'https://meet.google.com/';
      headers['X-Title'] = 'Meet UA Helper';
    }

    const response = await gmRequest({
      method: 'POST',
      timeout: options.timeout || 14000,
      url: endpoint,
      headers,
      data: JSON.stringify(body)
    });
    if (response.status < 200 || response.status >= 300) {
      let details = `${providerLabel} HTTP ${response.status}`;
      try {
        const err = JSON.parse(response.responseText || '{}');
        details = err?.error?.message || details;
      } catch (_) {}
      const err = new Error(details);
      err.status = response.status;
      throw err;
    }
    const payload = JSON.parse(response.responseText || '{}');
    const text = String(payload?.choices?.[0]?.message?.content || '').trim();
    if (!text) throw new Error(`${providerLabel} повернув порожню відповідь`);
    return text;
  }

  async function askGeminiWithModel(modelName, input, imageData = null, options = {}) {
    const endpoint = 'https://generativelanguage.googleapis.com/v1beta/interactions';
    const maxChars = options.maxPromptChars || CONFIG.MAX_CONTEXT_CHARS;
    const promptText = String(input || '').slice(0, maxChars);
    const imageList = Array.isArray(imageData)
      ? imageData.filter(img => img && img.base64)
      : (imageData && imageData.base64 ? [imageData] : []);

    const inputPayload = imageList.length
      ? [
          { type: 'text', text: promptText },
          ...imageList.map(img => ({
            type: 'image',
            data: img.base64,
            mime_type: img.mimeType || 'image/jpeg'
          }))
        ]
      : promptText;

    const defaultInstruction = [
      'Ти — помічник учня під час онлайн-уроку в школі. Пиши простою, живою українською мовою, без складних зворотів.',
      'Уважно проаналізуй останні репліки субтитрів і, якщо доданий скріншот екрана/презентації вчителя, прочитай із нього завдання, формулу чи рисунок.',
      'Дай коротку, готову до озвучення відповідь (1–2 прості речення), щоб учень міг миттєво відповісти вчителю.',
      'Не додавай вступів на кшталт «Ось відповідь». Видай лише сам текст відповіді.'
    ].join(' ');

    const body = {
      model: modelName,
      input: inputPayload,
      store: false,
      generation_config: {
        ...(!/2\.5/.test(modelName) ? { thinking_level: options.thinkingLevel || 'low' } : {}),
        max_output_tokens: options.maxOutputTokens || 240
      },
      system_instruction: options.systemInstruction || defaultInstruction
    };

    const response = await gmRequest({
      method: 'POST',
      timeout: options.timeout || 10000,
      url: endpoint,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': CONFIG.GEMINI_API_KEY
      },
      data: JSON.stringify(body)
    });
    if (response.status < 200 || response.status >= 300) {
      let details = `Gemini HTTP ${response.status}`;
      try {
        const err = JSON.parse(response.responseText || '{}');
        details = err?.error?.message || details;
      } catch (_) {}
      const err = new Error(details);
      err.status = response.status;
      throw err;
    }
    const payload = JSON.parse(response.responseText || '{}');
    const text = extractInteractionText(payload);
    if (!text) throw new Error('Gemini повернув порожню відповідь або невідомий формат');
    return text;
  }

  async function askGemini(input, imageData = null, options = {}) {
    if (!CONFIG.SEND_TO_GEMINI) return '';
    if (isCloudMode()) {
      try {
        const imgs = Array.isArray(imageData)
          ? imageData.filter(img => img && img.base64)
          : (imageData && imageData.base64 ? [imageData] : []);
        const res = await cloudPost('/api/ai', {
          prompt: String(input || '').slice(0, options.maxPromptChars || 20000),
          images: imgs,
          options: {
            fast: Boolean(options.fast || options.thinkingLevel === 'low' && (options.maxOutputTokens || 512) <= 260),
            thinkingLevel: options.thinkingLevel || 'low',
            maxOutputTokens: options.maxOutputTokens || 512,
            systemInstruction: options.systemInstruction || ''
          }
        }, imgs.length > 0 ? Math.max(options.timeout || 22000, 25000) : (options.fast ? Math.min(options.timeout || 8000, 10000) : Math.max(options.timeout || 15000, 18000)));
        STATE.lastAiMeta = {
          provider: String(res.provider || '?'),
          ms: Number(res.ms || 0),
          skipped: Array.isArray(res.skipped) ? res.skipped : []
        };
        return String(res.text || '').trim();
      } catch (err) {
        console.warn('[MeetMate] Cloud AI:', err);
        setStatus(`Cloud AI: ${formatAiErrorShort(err)}`, 'error');
        return '';
      }
    }
    const hasGemini = Boolean(CONFIG.GEMINI_API_KEY);
    const hasOpenRouter = Boolean(CONFIG.OPENROUTER_API_KEY);
    const hasGroq = Boolean(CONFIG.GROQ_API_KEY);
    if (!hasGemini && !hasOpenRouter && !hasGroq) {
      setStatus('Заповни GEMINI_API_KEY / OPENROUTER / GROQ', 'error');
      return '';
    }

    let lastError = null;
    const isBan = typeof location !== 'undefined' && document.title && false;

    if (hasGemini) {
      const models = [...new Set([CONFIG.GEMINI_MODEL, ...(CONFIG.GEMINI_FALLBACK_MODELS || [])].filter(Boolean))];
      for (let i = 0; i < models.length; i++) {
        const modelName = models[i];
        const cdKey = `gemini:${modelName}`;
        if (isModelCoolingDown(cdKey)) continue;
        try {
          return await askGeminiWithModel(modelName, input, imageData, options);
        } catch (error) {
          lastError = error;
          const status = error?.status || 0;
          const msg = String(error?.message || '').toLowerCase();
          console.warn(`AI Gemini (${modelName}):`, error);
          pushDiagLog(`Gemini ${modelName}: ${formatAiErrorShort(error)}`);
          if (status === 401 || status === 403 || /api key not valid/i.test(msg)) {
            cooldownModel(cdKey, 5 * 60 * 1000);
            break;
          } else if (status === 404 || /not found|not supported/i.test(msg)) {
            cooldownModel(cdKey, 15 * 60 * 1000);
          } else if (status === 429 || status === 503 || /high demand|overloaded|unavailable|quota|rate|try again|timeout/i.test(msg)) {
            cooldownModel(cdKey, 3 * 60 * 1000);
          }
          setStatus(`AI: ${modelName} (${formatAiErrorShort(error)}) — резерв…`, 'waiting');
        }
      }
    }

    if (hasOpenRouter && !isModelCoolingDown('openrouter:free')) {
      try {
        setStatus('Перемикаюсь на OpenRouter…', 'waiting');
        return await askOpenAiCompatible(
          'https://openrouter.ai/api/v1/chat/completions',
          CONFIG.OPENROUTER_API_KEY,
          CONFIG.OPENROUTER_MODEL || 'openrouter/free',
          input,
          imageData,
          { ...options, timeout: Math.max(options.timeout || 14000, 18000) },
          'OpenRouter'
        );
      } catch (error) {
        lastError = error;
        console.warn('AI OpenRouter:', error);
        if (error?.status === 429 || error?.status === 503) cooldownModel('openrouter:free', 2 * 60 * 1000);
      }
    }

    if (hasGroq && !isModelCoolingDown('groq:default')) {
      try {
        setStatus('Перемикаюсь на Groq…', 'waiting');
        return await askOpenAiCompatible(
          'https://api.groq.com/openai/v1/chat/completions',
          CONFIG.GROQ_API_KEY,
          CONFIG.GROQ_MODEL || 'openai/gpt-oss-120b',
          input,
          null,
          { ...options, timeout: Math.min(options.timeout || 12000, 14000) },
          'Groq'
        );
      } catch (error) {
        lastError = error;
        console.warn('AI Groq:', error);
        if (error?.status === 429 || error?.status === 503) cooldownModel('groq:default', 2 * 60 * 1000);
      }
    }

    setStatus(`AI помилка: ${formatAiErrorShort(lastError)}`, 'error');
    return '';
  }

  function isMeetUiNoiseLine(line) {
    const lower = line.toLocaleLowerCase('uk-UA');
    if (/(?:domain_disabled|more_vert|devices|front_hand|mic_off|videocam_off|call_end|closed_caption|person_add|chat_bubble|організатор зустрічі|інші дії|ви не можете ввімкнути мікрофон|вимкнути мікрофон користувача|ще немає повідомлень чату|перекласти повідомлення|субтитри в реальному часі|опустити всі руки|\(ви\))/i.test(lower)) {
      return true;
    }
    if (/^(?:відвідувач|дозволити|відхилити|опустити|\(ви\)|you)$/i.test(lower)) {
      return true;
    }
    const ownRaw = normalizeText(CONFIG.PARTICIPANT_NAME || '').toLocaleLowerCase('uk-UA');
    if (ownRaw && lower === ownRaw) return true;
    const ownWords = ownRaw ? ownRaw.split(/[^\p{L}]+/u).filter(w => w.length >= 2).map(normalizePhoneticUk) : [];
    const lineWordsForOwn = lower.split(/[^\p{L}]+/u).filter(w => w.length >= 2).map(normalizePhoneticUk);

    if (ownWords.length >= 2 && lineWordsForOwn.length === ownWords.length) {
      const a = [...ownWords].sort().join('|');
      const b = [...lineWordsForOwn].sort().join('|');
      if (a === b) return true;
    }
    return false;
  }

  function addCaptionLine(rawLine) {
    let line = normalizeText(rawLine);
    if (!line || line.length < 2 || isMeetUiNoiseLine(line)) return;
    if (line.length > 500) line = line.slice(-500);

    const key = line.toLocaleLowerCase('uk-UA');
    const timestamp = NOW();
    const previous = STATE.recentLines.get(key);

    if (STATE.processedCaptionKeys.has(key)) return;
    if (previous && timestamp - previous < 15 * 60 * 1000) return;
    STATE.processedCaptionKeys.add(key);
    if (STATE.processedCaptionKeys.size > 1200) {
      const oldestKey = STATE.processedCaptionKeys.values().next().value;
      if (oldestKey !== undefined) STATE.processedCaptionKeys.delete(oldestKey);
    }
    STATE.recentLines.set(key, timestamp);

    for (const [oldKey, oldTime] of STATE.recentLines) {
      if (timestamp - oldTime > CONFIG.DUPLICATE_MEMORY_SEC * 1000) STATE.recentLines.delete(oldKey);
    }

    STATE.lastCaptionAt = timestamp;
    STATE.silenceAlertSent = false;

    const lastBuf = STATE.buffer.length ? STATE.buffer[STATE.buffer.length - 1] : null;
    const lastLower = lastBuf ? lastBuf.text.toLocaleLowerCase('uk-UA') : '';
    const wordOverlapHigh = (a, b) => {
      const wa = a.split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 2);
      const wb = b.split(/[^\p{L}\p{N}]+/u).filter(w => w.length >= 2);
      if (wa.length < 4 || wb.length < 4) return false;
      const setA = new Set(wa);
      const setB = new Set(wb);
      let shared = 0;
      for (const w of setA) if (setB.has(w)) shared++;
      return (shared / Math.min(setA.size, setB.size)) >= 0.55;
    };
    const isProgressiveUpdate = lastBuf && (timestamp - lastBuf.time < 22000) && (
      key.startsWith(lastLower) ||
      lastLower.startsWith(key) ||
      (lastLower.length >= 16 && key.includes(lastLower)) ||
      isSimilarTriggerLine(lastLower, key) ||
      wordOverlapHigh(lastLower, key)
    );

    if (isProgressiveUpdate) {
      if (key.length >= lastLower.length) {
        lastBuf.text = line;
        lastBuf.time = timestamp;
        if (STATE.lessonTranscript.length) STATE.lessonTranscript[STATE.lessonTranscript.length - 1] = line;
      }
    } else {
      STATE.buffer.push({ text: line, time: timestamp });
      if (STATE.buffer.length > CONFIG.BUFFER_SIZE) STATE.buffer.shift();
      STATE.lessonTranscript.push(line);
      if (STATE.lessonTranscript.length > 600) STATE.lessonTranscript.shift();
    }
    console.debug('[MeetMate] Caption:', line);
    try { setChipPetMood(/^ви(?![\p{L}])/iu.test(line) ? 'talk' : 'listen', 2400, 'captions'); } catch (_) {}

    const prevBufLine = STATE.buffer.length >= 2 ? STATE.buffer[STATE.buffer.length - 2].text : '';
    const matches = getMatches(line);
    if (!matches.names.length && prevBufLine) {
      const pairMatches = getMatches(`${prevBufLine} ${line}`);
      if (pairMatches.names.length) matches.names = pairMatches.names;
    }

    const nameRecentlyCalled = STATE.lastNameTriggerAt && (timestamp - STATE.lastNameTriggerAt < 25000);
    const isFollowupQuestion = !matches.names.length && nameRecentlyCalled && (
      matches.prepare.length > 0 ||
      /\?|скільки\s+буде|виріши|розв.?яж|поясни|відповідай|відповідь/i.test(line)
    );
    if (matches.names.length || matches.keywords.length) {
      handleTrigger(line, matches);
    } else if (isFollowupQuestion) {
      handleTrigger(line, { ...matches, names: ['(продовження після імені)'], _followup: true });
    } else if (matches.prepare.length) {
      startPrepareAnswer(matches.prepare.join(', '));
      void aiJudgeAmbiguousCall(line);
    } else if (/(?:^|[^\p{L}])(?:ля|мож(?:е|н)?|ти\s+тут|на\s+місці|скажи|відпові)(?=$|[^\p{L}])/iu.test(line)) {
      void aiJudgeAmbiguousCall(line);
    }

  }

  const GOODBYE_REGEX = /(до\s*побачення|допобачення|до\s*зустрічі|всього\s*(?:най)?кращого|гарного\s*дня|гарних\s*вихідних|урок\s*закінчено|можете\s*бути\s*вільні)/i;

  function checkGoodbyeSnapshot(lines) {
    if (!CONFIG.AUTO_LEAVE_ON_GOODBYE || STATE.leftCallTriggered || !isInActiveCall()) return;
    const timestamp = NOW();
    const cutoff = timestamp - CONFIG.GOODBYE_WINDOW_SEC * 1000;
    const matchingLines = lines.filter(l => !isMeetUiNoiseLine(l) && GOODBYE_REGEX.test(l.toLocaleLowerCase('uk-UA')));
    const currentCount = matchingLines.length;

    if (currentCount > STATE.lastGoodbyeSnapshotCount) {
      const added = currentCount - STATE.lastGoodbyeSnapshotCount;
      for (let i = 0; i < added; i++) {
        STATE.goodbyeHits.push(timestamp);
        const rawMatch = matchingLines[matchingLines.length - 1 - i] || `gb-${timestamp}-${i}`;
        const speaker = /^([^:：]{2,48})[:：]\s*/.exec(rawMatch);
        const spKey = speaker ? speaker[1].trim().toLocaleLowerCase('uk-UA') : `slot-${timestamp}-${i}`;
        STATE.goodbyeSpeakers.set(spKey, timestamp);
      }
    }
    STATE.lastGoodbyeSnapshotCount = currentCount;

    STATE.goodbyeHits = STATE.goodbyeHits.filter(t => t >= cutoff);
    for (const [speakerKey, hitTime] of STATE.goodbyeSpeakers) {
      if (hitTime < cutoff) STATE.goodbyeSpeakers.delete(speakerKey);
    }

    if (STATE.goodbyeHits.length >= CONFIG.GOODBYE_MIN_HITS) {
      leaveCallAndReset(`👋 Зафіксовано ${STATE.goodbyeHits.length} окремих прощань — вийшов із Google Meet.`);
    }
  }

  function readCaptionSnapshot(root) {
    if (!root || STATE.whisperActive) return;
    const raw = (root.innerText || root.textContent || '').replace(/\r/g, '');
    const lines = raw.split(/\n+/).map(normalizeText).filter(Boolean).slice(-20);
    for (const line of lines) addCaptionLine(line);
    checkGoodbyeSnapshot(lines);
  }

  function isHelperOrControlElement(element) {
    if (!element) return true;
    if (element.id === 'meet-ua-helper-host' || element.closest('#meet-ua-helper-host')) return true;
    if (element.tagName === 'BUTTON' || element.getAttribute('role') === 'button') return true;
    return false;
  }

  function collectZoomDocs() {
    const docs = [document];
    const seen = new Set([document]);
    const walk = (root) => {
      let nodes = [];
      try { nodes = [...root.querySelectorAll('*')]; } catch (_) { return; }
      for (const n of nodes) {
        if (n.shadowRoot && !seen.has(n.shadowRoot)) {
          seen.add(n.shadowRoot);
          docs.push(n.shadowRoot);
          walk(n.shadowRoot);
        }
        if (n.tagName === 'IFRAME') {
          try {
            const idoc = n.contentDocument;
            if (idoc && !seen.has(idoc)) {
              seen.add(idoc);
              docs.push(idoc);
              walk(idoc);
            }
          } catch (_) {}
        }
      }
    };
    walk(document);
    return docs;
  }

  function findZoomCaptionsRoot() {
    const selectors = [
      '.live-transcription-subtitle__box',
      '.closed-caption-display',
      '.transcript-list',
      '[class*="live-transcription-subtitle"]',
      '[class*="closed-caption"]',
      '[class*="caption-window"]',
      '[class*="caption-box"]',
      '[class*="subtitle-box"]',
      '[class*="caption-container"]',
      '[class*="captions-container"]',
      '[data-testid*="caption" i]',
      '[aria-label*="live transcript" i]',
      '[aria-label*="caption" i]',
      '[aria-label*="субтитр" i]',
      '[aria-label*="титр" i]'
    ];
    const docs = collectZoomDocs();
    for (const doc of docs) {
      for (const sel of selectors) {
        let list = [];
        try { list = [...doc.querySelectorAll(sel)]; } catch (_) { continue; }
        const el = list.find(node => {
          if (isHelperOrControlElement(node)) return false;
          if (node.closest && node.closest('[role="dialog"], [role="alertdialog"], #meet-ua-helper-host')) return false;
          const r = node.getBoundingClientRect();
          if (r.width < 80 || r.height < 16 || r.height > 320) return false;
          const txt = normalizeText(node.innerText || '');
          return txt.length >= 2 && !/(?:задать язык субтитров|язык субтитров|мова субтитрів|ознакомьтесь с продуктами|повысить план|admin center)/i.test(txt);
        });
        if (el) return el;
      }
    }
    // Structural fallback for Zoom Workplace Web floating caption bubble (box with gear/settings icon + live speech text)
    const vh = window.innerHeight || 800;
    for (const doc of docs) {
      let candidates = [];
      try { candidates = [...doc.querySelectorAll('div, section, aside')]; } catch (_) { continue; }
      const hit = candidates.find(node => {
        if (isHelperOrControlElement(node)) return false;
        if (node.closest && node.closest('[role="dialog"], [role="alertdialog"], header, nav, #meet-ua-helper-host')) return false;
        const r = node.getBoundingClientRect();
        if (r.width < 200 || r.width > 900 || r.height < 42 || r.height > 230) return false;
        // Floating caption bubble sits in the upper or lower band, not covering the whole screen
        if (r.top > vh * 0.25 && r.bottom < vh * 0.72) return false;
        const txt = normalizeText(node.innerText || '');
        if (txt.length < 3 || txt.length > 600) return false;
        if (/(?:участник|пригласить|повысить план|admin center|download|ознакомьтесь|zoom workplace|моих заметок|my notes|язык субтитров|мова субтитрів)/i.test(txt)) return false;
        const hasGear = Boolean(node.querySelector('button[aria-label*="настро" i], button[aria-label*="setting" i], button[aria-label*="caption" i], button[aria-label*="субтитр" i], button[aria-label*="more" i], button[aria-label*="параметр" i], svg[class*="setting" i]'));
        const isLive = node.getAttribute('aria-live') === 'polite' || node.getAttribute('aria-live') === 'assertive';
        return hasGear || isLive;
      });
      if (hit) return hit;
    }
    return null;
  }

  function findCaptionsRoot() {
    if (IS_ZOOM) return findZoomCaptionsRoot();
    const hasLeaveInside = el => !!el.querySelector('button[aria-label*="залишити" i], button[aria-label*="leave" i], button[aria-label*="завершити" i]');
    const isSidePanel = el => {
      const txt = normalizeText(el.innerText || '').toLocaleLowerCase('uk-UA');
      return /(?:організатор зустрічі|ще немає повідомлень чату|учасників на зустрічі|вимкнути мікрофон користувача|дозволити учасникам надсилати)/i.test(txt);
    };

    const labeledSelectors = [
      '[role="region"][aria-label*="caption" i]',
      '[role="region"][aria-label*="subtitle" i]',
      '[role="region"][aria-label*="субтитр" i]',
      '[aria-label*="субтитр" i][role="region"]',
      '[aria-label*="субтитр" i]',
      '[aria-label*="captions" i]',
      '[aria-label*="титр" i]',
      '.a4cQT',
      '[jsname="YSxPC"]'
    ];
    for (const selector of labeledSelectors) {
      const candidates = [...document.querySelectorAll(selector)];
      const found = candidates.find(el => {
        if (isHelperOrControlElement(el) || hasLeaveInside(el) || isSidePanel(el)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width >= 100 && rect.height >= 20;
      });
      if (found) return found;
    }

    const regions = [...document.querySelectorAll('[role="region"], [aria-live="polite"], [aria-live="assertive"], [jsname="tgaKEf"], [jsname="r4nke"]')];
    const vh = window.innerHeight || 800;
    const candidate = regions.find(el => {
      if (isHelperOrControlElement(el) || hasLeaveInside(el) || isSidePanel(el)) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width < 100 || rect.height < 20) return false;
      if (rect.top < vh * 0.32 || rect.bottom > vh - 10) return false;

      const btnCount = el.querySelectorAll('button,[role="button"]').length;
      if (btnCount >= 6) return false;
      const text = normalizeText(el.innerText || el.textContent || '');
      return text.length > 0;
    });
    if (candidate) return candidate;

    const captionImgs = [...document.querySelectorAll('img')].filter(img => {
      if (img.closest('#meet-ua-helper-host')) return false;
      const rect = img.getBoundingClientRect();
      return rect.width >= 14 && rect.width <= 56 && rect.height >= 14 && rect.height <= 56 &&
        rect.top > vh * 0.42 && rect.bottom < vh - 40;
    });
    for (const img of captionImgs) {
      let box = img.parentElement;
      for (let i = 0; i < 5 && box && box.parentElement; i++) {
        if (hasLeaveInside(box) || isSidePanel(box)) break;
        const rect = box.getBoundingClientRect();
        const text = normalizeText(box.innerText || '');
        if (rect.width > 160 && rect.height >= 24 && rect.height < vh * 0.45 && text.length >= 4 && box.querySelectorAll('button,[role="button"]').length < 6) {
          return box;
        }
        box = box.parentElement;
      }
    }

    return null;
  }

  function attachCaptionObserver(root) {
    if (!root || root === STATE.captionsRoot) return;
    if (STATE.captionsObserver) STATE.captionsObserver.disconnect();

    STATE.captionsRoot = root;
    STATE.captionsObserver = new MutationObserver(() => readCaptionSnapshot(root));
    STATE.captionsObserver.observe(root, {
      childList: true,
      subtree: true,
      characterData: true
    });
    readCaptionSnapshot(root);
    pushDiagLog('Субтитри підключено');
    setStatus('Субтитри знайдено — очікую фрази', 'active');
  }

  function findMeetChatInput() {
    if (IS_ZOOM) {
      const zVis = el => !!(el && !el.disabled && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
      const zDirect = [...document.querySelectorAll('textarea.chat-box__chat-textarea, [class*="chat-rtf-box"] [contenteditable="true"], div.ProseMirror[contenteditable="true"], [class*="chat-box"] textarea')].find(zVis);
      if (zDirect) return zDirect;
    }
    const isVis = el => !!(el && !el.disabled && (el.offsetWidth || el.offsetHeight || el.getClientRects().length));
    const direct = document.querySelector('textarea[name="chatTextInput"], textarea[data-tooltip*="чат" i], textarea[data-tooltip*="chat" i]');
    if (isVis(direct)) return direct;

    const selectors = [
      'textarea[aria-label]',
      '[contenteditable="true"][role="textbox"]',
      '[role="textbox"][contenteditable="true"]',
      'input[aria-label]'
    ];
    const candidates = selectors.flatMap(selector => [...document.querySelectorAll(selector)]);
    const labeled = candidates.find(element => {
      if (!isVis(element)) return false;
      const label = normalizeText(`${element.getAttribute('aria-label') || ''} ${element.getAttribute('data-placeholder') || ''} ${element.getAttribute('placeholder') || ''}`).toLocaleLowerCase('uk-UA');
      return /(message|повідом|сообщ|чат|chat|надісл|отправ|send|введіть|введите)/i.test(label);
    });
    if (labeled) return labeled;

    // Fallback: будь-яка видима textarea в бічній панелі Meet
    const fallback = [...document.querySelectorAll('aside textarea, [role="complementary"] textarea, [data-panel-id] textarea, textarea')].find(isVis);
    return fallback || null;
  }

  async function ensureMeetChatOpen() {
    let input = findMeetChatInput();
    if (input) return input;

    const chatBtn = (IS_ZOOM ? document.querySelector('.footer-chat-button, button[aria-label*="open the chat" i], button[aria-label*="chat panel" i]') : null) || findButtonByLabel(/chat with everyone|чат з усіма|чат со всеми|відкрити чат|open chat|чат/i);
    if (!chatBtn) return null;

    chatBtn.click();
    for (let i = 0; i < 12; i++) {
      await SLEEP(250);
      input = findMeetChatInput();
      if (input) return input;
    }
    return null;
  }

  async function postReplyToMeetChat(reply) {
    const text = normalizeText(reply).slice(0, CONFIG.AI_REPLY_MAX_CHARS);
    if (!text || text === STATE.lastPostedReply) return false;
    const input = await ensureMeetChatOpen();
    if (!input) {
      setStatus('Відповідь готова, але поле чату Meet не знайдено', 'waiting');
      return false;
    }

    input.focus();
    if (input.isContentEditable) {
      input.textContent = text;
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    } else {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set;
      if (setter) setter.call(input, text);
      else input.value = text;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }

    if (CONFIG.AUTO_POST_AI_REPLY_TO_MEET_CHAT) {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
      STATE.lastPostedReply = text;
      setStatus('AI-відповідь відправлена в чат Meet', 'active');
    } else {
      setStatus('Відповідь вставлена в чат Meet — перевір і натисни Enter', 'active');
    }
    return true;
  }

  function getTodayKey() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function loadDailyHomework() {
    try {
      const raw = localStorage.getItem('meetmate_daily_hw_' + getTodayKey());
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  function saveHomeworkFromSummary(subject, summaryText) {
    if (!summaryText) return;
    const match = /🏠\s*Д\/з:?\s*([\s\S]*?)(?=\n[📌📐📝💡]|$)/i.exec(cleanReadableText(summaryText));
    if (!match) return;
    const hwText = normalizeText(match[1].replace(/^[-•*]\s*/, ''));
    if (!hwText || /(не\s+оголошувал|не\s+задавал|не\s+було|немає|відсутн|не\s+згадувал)/i.test(hwText)) return;

    const list = loadDailyHomework();
    const exists = list.some(item => item.subject === subject && item.hw === hwText);
    if (exists) return;
    const time = new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
    list.push({ subject, hw: hwText, time });
    try {
      localStorage.setItem('meetmate_daily_hw_' + getTodayKey(), JSON.stringify(list.slice(-15)));
    } catch (_) {}
  }

  const HW_EXTRACT_RE = /(?:домашн[єеи]|д\/з|\bдз\b|завдання|задание|наступний урок|на следующий урок|вивчити|выучить|параграф|вправ[аиу]|упражнени|контрольн|самостійн|самостоятельн|тест|дедлайн|здати|сдать)/i;

  function formatDailyHomeworkMessage() {
    const items = [];
    const seen = new Set();
    const pushItem = (label) => {
      const clean = normalizeText(String(label || '')).slice(0, 180);
      if (!clean || clean.length < 5) return;
      const key = clean.toLocaleLowerCase('uk-UA').slice(0, 60);
      if (seen.has(key)) return;
      seen.add(key);
      items.push(clean);
    };

    // 1. Existing explicitly saved daily homework
    const saved = loadDailyHomework();
    for (const item of saved) {
      pushItem(`${item.subject || 'Урок'}${item.time ? ` (${item.time})` : ''}: ${item.hw}`);
    }

    // 2. Scan today's weekly notes for homework/tests/deadlines
    try {
      const wn = loadWeeklyNotes();
      const todayKey = getTodayKey();
      const subjects = (wn && wn.subjects && typeof wn.subjects === 'object') ? wn.subjects : {};
      for (const [subj, entries] of Object.entries(subjects)) {
        if (!Array.isArray(entries)) continue;
        for (const e of entries) {
          if (!e || (e.date && e.date !== todayKey)) continue;
          const lines = String(e.summary || e.text || '').split(/\n+/);
          for (const line of lines) {
            if (HW_EXTRACT_RE.test(line)) pushItem(`${subj}: ${line.replace(/^[-•*☐✅\s]+/, '')}`);
          }
        }
      }
    } catch (_) {}

    // 3. Scan current live call transcript
    const tr = Array.isArray(STATE.lessonTranscript) ? STATE.lessonTranscript : [];
    for (const entry of tr) {
      const txt = typeof entry === 'string' ? entry : (entry && entry.text) || '';
      if (HW_EXTRACT_RE.test(txt)) pushItem(`Поточний урок: ${txt}`);
    }

    if (!items.length) return '🏠 За сьогодні домашніх завдань і дедлайнів поки не зафіксовано.';
    return [
      `🏠 Чекліст Д/з та дедлайнів за сьогодні (${items.length}):`,
      ...items.slice(0, 20).map(it => `☐ ${it}`)
    ].join('\n');
  }

  function computeFrameFingerprint(video) {
    try {
      const c = document.createElement('canvas');
      c.width = 16;
      c.height = 9;
      const ctx = c.getContext('2d');
      if (!ctx) return '';
      ctx.drawImage(video, 0, 0, 16, 9);
      const data = ctx.getImageData(0, 0, 16, 9).data;
      let hash = '';
      for (let i = 0; i < data.length; i += 16) {
        const lum = Math.round((data[i] + data[i + 1] + data[i + 2]) / 48);
        hash += lum.toString(16);
      }
      return hash;
    } catch (_) {
      return '';
    }
  }

  function maybeCaptureSlideForSummary() {
    if (!CONFIG.AUTO_SEND_LESSON_SUMMARY && !forceOnLeave) return;
    if (!manual && !forceOnLeave && !isInActiveCall()) return;
    const now = NOW();
    if (now - STATE.lastSlideCaptureAt < CONFIG.SLIDE_CAPTURE_INTERVAL_SEC * 1000) return;
    STATE.lastSlideCaptureAt = now;

    try {
      const videos = [...document.querySelectorAll('video')].filter(video => {
        if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) return false;
        const rect = video.getBoundingClientRect();
        return rect.width >= 200 && rect.height >= 120;
      });
      if (!videos.length) return;
      videos.sort((a, b) => {
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return (rb.width * rb.height) - (ra.width * ra.height);
      });
      const target = videos[0];
      const fp = computeFrameFingerprint(target);
      if (fp && fp === STATE.lastSlideHash) return;

      const frame = capturePresentationFrame({ maxWidth: 1024, quality: 0.76 });
      if (!frame) return;
      STATE.lastSlideHash = fp || String(frame.base64.length);
      STATE.slideFrames.push(frame);
      if (STATE.slideFrames.length > CONFIG.MAX_SLIDE_FRAMES) STATE.slideFrames.shift();
    } catch (_) {}
  }

  async function checkSilenceAndDisconnect() {
    if (!isInActiveCall() || STATE.leftCallTriggered) return;

    if (CONFIG.DISCONNECT_DETECTOR && !STATE.disconnectAlertSent) {
      const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-live="assertive"]')];
      const disconnectEl = dialogs.find(el => {
        if (el.closest('#meet-ua-helper-host')) return false;
        const txt = normalizeText(el.innerText || '');
        return /(ви втратили з.?єднання|втрачено з.?єднання|зустріч завершено|you left the meeting|lost your connection|meeting has ended)/i.test(txt);
      });
      if (disconnectEl) {
        STATE.disconnectAlertSent = true;
        setStatus('Втрачено з’єднання або дзвінок завершено', 'error');
        await sendTelegram('⚠️ Увага: схоже, в Google Meet втрачено з’єднання або зустріч завершилась.');
      }
    }

    if (CONFIG.SILENCE_ALERT_MIN > 0 && STATE.lastCaptionAt && !STATE.silenceAlertSent) {
      if (NOW() - STATE.lastCaptionAt >= CONFIG.SILENCE_ALERT_MIN * 60 * 1000) {
        STATE.silenceAlertSent = true;
        setStatus(`Тиша в Meet > ${CONFIG.SILENCE_ALERT_MIN} хв`, 'waiting');
        await sendTelegram(`🔇 У Google Meet тиша вже ${CONFIG.SILENCE_ALERT_MIN} хв (немає нових субтитрів) — перевір, чи не завис урок.`);
      }
    }
  }

  function collectMediaSourcesDeep(root, stats, out = []) {
    if (!root || typeof root.querySelectorAll !== 'function') return out;
    const nodes = root.querySelectorAll('video, canvas, img');
    for (const el of nodes) {
      if (!el || (el.closest && el.closest('#meet-ua-helper-host'))) continue;
      if (el.tagName === 'VIDEO') {
        stats.v++;
        if (el.readyState >= 1 && el.videoWidth > 0 && el.videoHeight > 0) {
          const r = el.getBoundingClientRect();
          if (r.width >= 180 && r.height >= 110) out.push(el);
        }
      } else if (el.tagName === 'CANVAS') {
        stats.c++;
        if (el.width >= 180 && el.height >= 110) {
          const r = el.getBoundingClientRect();
          if (r.width >= 180 && r.height >= 110) out.push(el);
        }
      } else if (el.tagName === 'IMG') {
        const r = el.getBoundingClientRect();
        if (el.complete && el.naturalWidth >= 420 && el.naturalHeight >= 260 && r.width >= 320 && r.height >= 200) {
          stats.i++;
          out.push(el);
        }
      }
    }
    const allEls = root.querySelectorAll('*');
    for (const el of allEls) {
      if (el.id === 'meet-ua-helper-host') continue;
      if (el.shadowRoot) {
        stats.sr++;
        collectMediaSourcesDeep(el.shadowRoot, stats, out);
      }
      if (el.tagName === 'IFRAME') {
        stats.ifr++;
        try {
          if (el.contentDocument) collectMediaSourcesDeep(el.contentDocument, stats, out);
        } catch (_) {
          stats.xifr++;
        }
      }
    }
    return out;
  }

  function capturePresentationFrame({ maxWidth = 720, quality = 0.60 } = {}) {
    STATE._lastCaptureErr = '';
    if (!CONFIG.CAPTURE_SCREEN_FOR_GEMINI) { STATE._lastCaptureErr = 'вимкнено в налаштуваннях'; return null; }
    try {
      // Search deep across Shadow DOM and same-origin iframes (Zoom Web Client!)
      const stats = { v: 0, c: 0, i: 0, sr: 0, ifr: 0, xifr: 0 };
      const sources = collectMediaSourcesDeep(document, stats);
      if (!sources.length) {
        STATE._lastCaptureErr = `немає video/canvas (v:${stats.v} c:${stats.c} i:${stats.i} sr:${stats.sr} if:${stats.ifr}/${stats.xifr})`;
        return null;
      }

      // Prefer VIDEO & CANVAS over large IMG snapshots
      sources.sort((a, b) => {
        const rank = el => el.tagName === 'IMG' ? 0 : 1;
        if (rank(b) !== rank(a)) return rank(b) - rank(a);
        const ra = a.getBoundingClientRect();
        const rb = b.getBoundingClientRect();
        return (rb.width * rb.height) - (ra.width * ra.height);
      });
      const target = sources[0];
      const srcW = target.tagName === 'VIDEO' ? target.videoWidth : (target.tagName === 'IMG' ? target.naturalWidth : target.width);
      const srcH = target.tagName === 'VIDEO' ? target.videoHeight : (target.tagName === 'IMG' ? target.naturalHeight : target.height);
      const scale = srcW > maxWidth ? maxWidth / srcW : 1;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(srcW * scale));
      canvas.height = Math.max(1, Math.round(srcH * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(target, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const base64 = dataUrl.split(',')[1] || '';
      if (!base64) return null;
      return { base64, mimeType: 'image/jpeg', width: canvas.width, height: canvas.height, kind: target.tagName };
    } catch (error) {
      STATE._lastCaptureErr = (error && error.name === 'SecurityError') ? 'canvas заблокований (CORS)' : 'помилка захоплення';
      console.warn('[MeetMate] Screen capture:', error);
      return null;
    }
  }

  async function sendDirectChatMessage(text) {
    const clean = normalizeText(text);
    if (!clean) return false;
    const input = await ensureMeetChatOpen();
    if (!input) return false;

    setStatus('Відправляю в чат…', 'active');

    input.focus();
    if (input.isContentEditable) {
      input.textContent = clean;
      input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: clean }));
    } else {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')?.set;
      if (setter) setter.call(input, clean);
      else input.value = clean;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    await SLEEP(200);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true }));
    return true;
  }

  const ROLLCALL_TASK_OR_QUESTION_RE = /(\?|до\s+дошки|відпові|поясни|скажи|назви|прочитай|розв|задач|приклад|формул|теорем|тест|самостійн|контрольн|слайд|рисунок|питання|думаєш|зрозумів|зрозуміла|готовий|готова|виходь|підкажи|розкажи|дивись|відкрий|запиши|зроби|порахуй|перевір|включи|увімкни|вимкни|мікрофон|камеру|екран|чат|\b(?:що|як|чому|куди|звідки|скільки|котрий|котра|котрі|який|яка|які)\b)/i;

  function isRollCallContext(matches, recentLines) {
    if (!CONFIG.AUTO_HANDLE_ROLLCALL || !matches.names.length) return false;
    const lines = Array.isArray(recentLines) ? recentLines : [String(recentLines || '')];
    if (!lines.length) return false;

    const currentLine = normalizeText(lines[lines.length - 1] || '').toLocaleLowerCase('uk-UA');
    if (!currentLine) return false;

    const realTaskRe = /(скільки|задач|приклад|рівнян|доs+дошк|поясни|прочитай|перепиши|виріши|розв.?яж|тест|контрольн|самостійн|лабораторн|практичн|класрум|classroom|всеосвіт)/i;
    const directAttendanceCheck = /(ти\s+тут|ти\s+є|ты\s+тут|ты\s+здесь|на\s+місці|на\s+месте|присутн(?:ій|я|і|ий)?|є\s+тут|тут\?|є\?|ти\s+на\s+зв['’]?язку|мене\s+чуєш|чуєш\s+мене)/i.test(currentLine);
    if (directAttendanceCheck && currentLine.length <= 70 && !realTaskRe.test(currentLine)) {
      return true;
    }

    // Поточна репліка з твоїм ім'ям має бути короткою (як виклик за списком), без довгих пояснень чи звернень.
    if (currentLine.length > 42) return false;

    const recentThree = normalizeText(lines.slice(-3).join(' ')).toLocaleLowerCase('uk-UA');
    if (ROLLCALL_TASK_OR_QUESTION_RE.test(recentThree)) return false;

    const lowerJoined = normalizeText(lines.join(' ')).toLocaleLowerCase('uk-UA');
    const explicitRollCall = /(перекличк|відмічаємось|відмітимось|відмічу\s+присутн|перевіряємо\s+присутн|кого\s+немає\s+сьогодні|присутні\s+на\s+уроці|відсутні\s+сьогодні)/i.test(lowerJoined);
    if (explicitRollCall) return true;

    const standaloneReplies = lines.slice(0, -1).filter(item => {
      const t = normalizeText(item).toLocaleLowerCase('uk-UA').replace(/[.!,]+$/g, '').trim();
      if (!t || t.length > 18) return false;
      return /^(?:є|е|э|я\s+є|тут|я\s+тут|присутн(?:ій|я|і|ий)?|немає|нема|відсутн(?:ій|я|і|ий)?|плюс|\+)$/i.test(t);
    }).length;

    return standaloneReplies >= 3;
  }

  async function handleRollCall(line, recentContext) {
    const timestamp = NOW();
    if (timestamp - STATE.lastRollCallAt < CONFIG.ROLLCALL_COOLDOWN_SEC * 1000) {
      await sendTelegram(`🔔 Знову назвали твоє ім'я/прізвище:\n${recentContext || line}`);
      return;
    }

    const isDirectHere = /(ти\s+тут|ти\s+є|ты\s+тут|на\s+місці|на\s+месте|присутн(?:ій|я|і|ий)?|тут\?|є\?)/i.test(line || '');
    const realTaskOnlyRe = /(скільки|задач|приклад|рівнян|до\s+дошк|поясни|прочитай|перепиши|виріши|розв.?яж|тест|контрольн|самостійн|лабораторн|практичн|класрум|classroom|всеосвіт)/i;
    setStatus(isDirectHere ? 'Перекличка — піднімаю руку…' : 'Схоже на перекличку — перевіряю…', 'waiting');
    await SLEEP(isDirectHere ? 600 : 1800);
    const freshLines = STATE.buffer.slice(-4).map(item => item.text);
    const freshTail = normalizeText(freshLines.join(' ')).toLocaleLowerCase('uk-UA');
    if (isDirectHere ? realTaskOnlyRe.test(freshTail) : ROLLCALL_TASK_OR_QUESTION_RE.test(freshTail)) {
      setStatus('Перекличку скасовано — це запитання', 'alert');
      await sendTelegram(`🔔 Назвали твоє ім'я (перекличку скасовано, схоже на запитання):\n${freshLines.join('\n') || line}`);
      return;
    }

    STATE.lastRollCallAt = NOW();
    STATE.lastTriggerAt = NOW();

    const actions = [];
    if (CONFIG.ROLLCALL_RAISE_HAND) {
      const raiseBtn = findButtonByLabel(/підняти руку|raise hand|поднять руку/i);
      if (raiseBtn && raiseBtn.getAttribute('aria-pressed') !== 'true') {
        raiseBtn.click();
        actions.push('підняв руку');
        window.setTimeout(() => {
          const lowerBtn = findButtonByLabel(/опустити руку|lower hand|опустить руку/i);
          if (lowerBtn) lowerBtn.click();
        }, CONFIG.ROLLCALL_LOWER_HAND_AFTER_SEC * 1000);
      }
    }

    const actionSummary = actions.length ? actions.join(' і ') : 'зафіксував перекличку';
    setStatus(`Перекличка: ${actionSummary}`, 'alert');

    if (CONFIG.ROLLCALL_SEND_CHAT) {
      const phrases = Array.isArray(CONFIG.ROLLCALL_CHAT_PHRASES) && CONFIG.ROLLCALL_CHAT_PHRASES.length
        ? CONFIG.ROLLCALL_CHAT_PHRASES
        : ['Є'];
      const phrase = phrases[Math.floor(Math.random() * phrases.length)];
      STATE.pendingRollCallText = phrase;
      STATE.awaitingRollCallEdit = false;
      const sent = await sendTelegram(
        `✋ Перекличка в Google Meet (${actionSummary}).\nХочу написати в чат:\n«${phrase}»\n\nФрагмент:\n${recentContext || line}`,
        {
          reply_markup: {
            inline_keyboard: [
              [
                { text: '✅ Відправ', callback_data: 'rc_send' },
                { text: '❌ Не відправляй', callback_data: 'rc_skip' }
              ],
              [
                { text: '✏️ Змінити', callback_data: 'rc_edit' }
              ]
            ]
          }
        }
      );
      if (sent && typeof sent === 'object' && sent.message_id) {
        STATE.pendingRollCallMsgId = sent.message_id;
      }
    } else {
      await sendTelegram(`✋ Перекличка в Google Meet — ${actionSummary}.\n\nФрагмент:\n${recentContext || line}`);
    }
  }

  function startPrepareAnswer(reason) {
    const now = NOW();
    if (STATE.prepareInProgress || STATE.replyInProgress) return;
    if (STATE.preparedAt && (now - STATE.preparedAt) < CONFIG.PREPARE_WINDOW_SEC * 1000) return;

    STATE.preparedAt = now;
    STATE.preparedReason = reason;
    STATE.preparedFrame = capturePresentationFrame();
    STATE.preparedReply = '';
    setStatus(`Готую відповідь (${reason}) — чекаю ім'я`, 'waiting');

    if (!CONFIG.SEND_TO_GEMINI || !hasAnyAiAccess()) return;
    const context = STATE.buffer.map(item => item.text).join('\n').slice(-CONFIG.MAX_CONTEXT_CHARS);
    const frame = STATE.preparedFrame;
    const prepPrompt = [
      'Вчитель зараз викликає учня або ставить запитання (' + reason + ').',
      'Проаналізуй останні репліки вчителя' + (frame ? ' та скріншот екрана/презентації в Meet.' : '.'),
      'Дай миттєву, максимально коротку відповідь простими словами (1–2 речення), щоб учень міг одразу сказати вголос.',
      'Контекст субтитрів:',
      context
    ].join('\n\n');

    STATE.prepareInProgress = true;
    const promise = askGemini(prepPrompt, frame, {
      thinkingLevel: 'low',
      maxOutputTokens: 240,
      timeout: 9000
    }).then(reply => {
      if (reply && NOW() - now <= CONFIG.PREPARE_WINDOW_SEC * 1000) STATE.preparedReply = reply.slice(0, CONFIG.AI_REPLY_MAX_CHARS);
      return STATE.preparedReply;
    }).catch(() => '').finally(() => {
      STATE.prepareInProgress = false;
    });
    STATE.preparedPromise = promise;
  }

  function loadHotkeys() {
    try {
      const raw = (typeof GM_getValue === 'function') ? GM_getValue('meetmate_hotkeys', '') : localStorage.getItem('meetmate_hotkeys');
      if (raw) {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (parsed && typeof parsed === 'object') {
          CONFIG.HOTKEYS = { ...CONFIG.HOTKEYS, ...parsed };
        }
      }
    } catch (_) {}
  }
  function saveHotkeys(obj) {
    CONFIG.HOTKEYS = { ...CONFIG.HOTKEYS, ...obj };
    try {
      const str = JSON.stringify(CONFIG.HOTKEYS);
      if (typeof GM_setValue === 'function') GM_setValue('meetmate_hotkeys', str);
      const ov = document.getElementById('meetmate-hotkeys-overlay');
      if (ov) renderHotkeysOverlayContent(ov);
      else localStorage.setItem('meetmate_hotkeys', str);
    } catch (_) {}
  }
  function eventToCombo(ev) {
    const k = ev.key;
    if (!k || ['Control', 'Shift', 'Alt', 'Meta'].includes(k)) return '';
    const parts = [];
    if (ev.ctrlKey) parts.push('Ctrl');
    if (ev.altKey) parts.push('Alt');
    if (ev.shiftKey) parts.push('Shift');
    if (!parts.length) return '';
    let keyLabel = '';
    if (ev.code && /^Key([A-Z])$/.test(ev.code)) keyLabel = ev.code.slice(3);
    else if (ev.code && /^Digit([0-9])$/.test(ev.code)) keyLabel = ev.code.slice(5);
    else keyLabel = k.length === 1 ? k.toUpperCase() : k;
    parts.push(keyLabel);
    return parts.join('+');
  }
  loadHotkeys();

  if (!window.__meetmateHotkeysBound) {
    window.__meetmateHotkeysBound = true;
    document.addEventListener('keydown', ev => {
      const tag = (ev.target && ev.target.tagName) ? ev.target.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || (ev.target && ev.target.isContentEditable)) return;
      const combo = eventToCombo(ev);
      if (!combo) return;
      const hk = CONFIG.HOTKEYS || {};
      const match = k => hk[k] && combo.toLowerCase() === String(hk[k]).toLowerCase();
      if (match('hud')) {
        ev.preventDefault();
        if (typeof runQuickHudSolveNext === 'function') runQuickHudSolveNext();
      } else if (match('explain')) {
        ev.preventDefault();
        if (typeof runQuickHudExplain === 'function') runQuickHudExplain();
      } else if (match('mic')) {
        ev.preventDefault();
        const mb = typeof findMicControlButton === 'function' ? findMicControlButton() : null;
        if (mb) mb.click();
      } else if (match('cam')) {
        ev.preventDefault();
        const cb = typeof findCameraControlButton === 'function' ? findCameraControlButton() : null;
        if (cb) cb.click();
      } else if (match('chat')) {
        ev.preventDefault();
        if (typeof ensureMeetChatOpen === 'function') ensureMeetChatOpen();
      } else if (match('hand')) {
        ev.preventDefault();
        const hb = typeof findButtonByLabel === 'function' ? findButtonByLabel(/підняти руку|опустити руку|raise hand|lower hand|поднять руку|опустить руку/i) : null;
        if (hb) hb.click();
      } else if (match('captions')) {
        ev.preventDefault();
        const cap = typeof findCaptionsButton === 'function' ? findCaptionsButton() : null;
        if (cap) cap.click();
      } else if (match('summary')) {
        ev.preventDefault();
        if (typeof handleTelegramTextCommand === 'function') void handleTelegramTextCommand('/конспект');
      } else if (match('sim')) {
        ev.preventDefault();
        if (typeof openSilentSimulator === 'function') openSilentSimulator();
      } else if (match('help')) {
        ev.preventDefault();
        toggleHotkeysOverlay();
      } else if (match('leave')) {
        ev.preventDefault();
        if (typeof leaveCallAndReset === 'function') void leaveCallAndReset('🚪 Вийшов із Google Meet за гарячою клавішею.');
      }
    });
  }

  function getMicButtonState() {
    const btn = findMicControlButton();
    if (!btn) return { btn: null, muted: null };
    const pressed = btn.getAttribute('aria-pressed');
    const isMutedAttr = btn.getAttribute('data-is-muted');
    const label = normalizeText(btn.getAttribute('aria-label') || btn.title || '').toLocaleLowerCase('uk-UA');
    let muted = null;
    if (isMutedAttr === 'true') muted = true;
    else if (isMutedAttr === 'false') muted = false;
    else if (/увімкнути мікрофон|включить микрофон|turn on microphone/.test(label)) muted = true;
    else if (/вимкнути мікрофон|выключить микрофон|turn off microphone/.test(label)) muted = false;
    else if (pressed === 'true') muted = true;
    else if (pressed === 'false') muted = false;
    return { btn, muted };
  }

  function updateQuickHudMicUi(hud) {
    if (!hud) return;
    const micBtn = hud.querySelector('#mm-hud-mic');
    if (!micBtn) return;
    const { btn, muted } = getMicButtonState();
    if (!btn) {
      micBtn.textContent = '🎙 Мікро';
      micBtn.style.background = 'rgba(255,255,255,0.12)';
      return;
    }
    if (muted === true) {
      micBtn.textContent = '🔇 Мікро ВИМК';
      micBtn.style.background = 'rgba(220,38,38,0.68)';
    } else if (muted === false) {
      micBtn.textContent = '🎙 Мікро УВІМК';
      micBtn.style.background = 'rgba(22,163,74,0.68)';
    } else {
      micBtn.textContent = '🎙 Мікро';
      micBtn.style.background = 'rgba(255,255,255,0.16)';
    }
  }

  function ensureQuickHud() {
    let hud = document.getElementById('meetmate-quick-hud');
    if (hud) return hud;
    hud = document.createElement('div');
    hud.id = 'meetmate-quick-hud';
    hud.style.cssText = [
      'position:fixed',
      'top:14px',
      'left:14px',
      'z-index:2147483646',
      'width:min(390px, calc(100vw - 28px))',
      'max-height:72vh',
      'overflow:auto',
      'background:rgba(15, 20, 30, 0.78)',
      'backdrop-filter:blur(12px)',
      '-webkit-backdrop-filter:blur(12px)',
      'color:#f8fafc',
      'border:1px solid rgba(255,255,255,0.22)',
      'border-radius:14px',
      'padding:10px 12px',
      'box-shadow:0 12px 32px rgba(0,0,0,0.45)',
      'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif',
      'font-size:13.5px',
      'line-height:1.42',
      'display:none'
    ].join(';');

    const header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:center;gap:6px;margin-bottom:8px;';

    const titleWrap = document.createElement('div');
    titleWrap.style.cssText = 'font-weight:700;font-size:13px;letter-spacing:0.2px;flex:1;color:#fde047;';
    titleWrap.append(document.createTextNode('⚡ MeetMate '));
    const srcSpan = document.createElement('span');
    srcSpan.id = 'mm-hud-src';
    srcSpan.style.cssText = 'font-weight:500;font-size:11px;color:#cbd5e1;margin-left:4px;';
    titleWrap.appendChild(srcSpan);

    const micBtn = document.createElement('button');
    micBtn.id = 'mm-hud-mic';
    micBtn.type = 'button';
    micBtn.style.cssText = 'border:1px solid rgba(255,255,255,0.25);background:rgba(255,255,255,0.14);color:#fff;border-radius:8px;padding:4px 8px;font-size:11.5px;font-weight:600;cursor:pointer;';
    micBtn.textContent = '🎙 Мікро';

    const closeBtn = document.createElement('button');
    closeBtn.id = 'mm-hud-close';
    closeBtn.type = 'button';
    closeBtn.title = 'Закрити';
    closeBtn.style.cssText = 'border:1px solid rgba(255,255,255,0.25);background:rgba(255,255,255,0.12);color:#fff;border-radius:8px;padding:4px 8px;font-size:12px;font-weight:700;cursor:pointer;';
    closeBtn.textContent = '✕';

    header.append(titleWrap, micBtn, closeBtn);

    const fastBox = document.createElement('div');
    fastBox.id = 'mm-hud-fast';
    fastBox.style.cssText = 'font-size:14.5px;font-weight:600;color:#ffffff;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.12);border-radius:10px;padding:8px 10px;white-space:pre-wrap;';

    const detailBox = document.createElement('div');
    detailBox.id = 'mm-hud-detail';
    detailBox.style.cssText = 'margin-top:7px;font-size:12.5px;color:#e2e8f0;white-space:pre-wrap;display:none;';

    const footer = document.createElement('div');
    footer.style.cssText = 'display:flex;gap:6px;margin-top:9px;';

    const explainBtn = document.createElement('button');
    explainBtn.id = 'mm-hud-explain';
    explainBtn.type = 'button';
    explainBtn.style.cssText = 'flex:1;border:1px solid rgba(96,165,250,0.45);background:rgba(37,99,235,0.55);color:#fff;border-radius:8px;padding:6px 8px;font-size:12px;font-weight:600;cursor:pointer;';
    explainBtn.textContent = '💡 Поясни';

    const nextBtn = document.createElement('button');
    nextBtn.id = 'mm-hud-next';
    nextBtn.type = 'button';
    nextBtn.style.cssText = 'flex:1;border:1px solid rgba(74,222,128,0.45);background:rgba(22,163,74,0.55);color:#fff;border-radius:8px;padding:6px 8px;font-size:12px;font-weight:600;cursor:pointer;';
    nextBtn.textContent = '➡️ Виріши далі';

    footer.append(explainBtn, nextBtn);
    hud.append(header, fastBox, detailBox, footer);
    makeDraggable(hud, header, 'hudPos');

    document.body.appendChild(hud);

    hud.querySelector('#mm-hud-close').addEventListener('click', () => {
      hud.style.display = 'none';
    });
    hud.querySelector('#mm-hud-mic').addEventListener('click', () => {
      const { btn } = getMicButtonState();
      if (btn) {
        btn.click();
        setTimeout(() => updateQuickHudMicUi(hud), 150);
      } else {
        setStatus('Кнопку мікрофона не знайдено', 'error');
      }
    });
    hud.querySelector('#mm-hud-explain').addEventListener('click', () => {
      runQuickHudExplain();
    });
    hud.querySelector('#mm-hud-next').addEventListener('click', () => {
      runQuickHudSolveNext();
    });

    return hud;
  }

  async function runFullLiveSelfTest(statusEl) {
    const out = [];
    let pass = 0, fail = 0, warn = 0;
    const rec = (ok, label, detail = '', isWarn = false) => {
      const tag = ok ? '✅ PASS' : (isWarn ? '⚠️ WARN' : '❌ FAIL');
      if (ok) pass++; else if (isWarn) warn++; else fail++;
      out.push(`${tag} ${label}${detail ? ' — ' + detail : ''}`);
      if (statusEl) statusEl.textContent = `Перевіряю… PASS:${pass} FAIL:${fail} WARN:${warn}`;
    };

    try {

      const inCall = isInActiveCall();
      rec(inCall, '1. Дзвінок Meet', inCall ? 'активний' : 'поза дзвінком', !inCall);
      rec(Boolean(findMicControlButton()), '2. Кнопка мікрофона', findMicControlButton() ? 'знайдено' : 'немає', !inCall);
      rec(Boolean(findCameraControlButton()), '3. Кнопка камери', findCameraControlButton() ? 'знайдено' : 'немає', !inCall);
      rec(Boolean(findCaptionsButton()), '4. Кнопка субтитрів', findCaptionsButton() ? 'знайдено' : 'немає', !inCall);
      rec(Boolean(STATE.captionsRoot), '5. Контейнер субтитрів', STATE.captionsRoot ? 'підключено' : 'очікує першу фразу', !inCall);

      try {
        showQuickHud({ sourceLabel: 'Самотест', fastText: '✅ HUD працює (без innerHTML)', detailText: '' });
        const hudEl = document.getElementById('meetmate-quick-hud');
        rec(Boolean(hudEl && hudEl.style.display === 'block'), '6. Панель Quick-Answer HUD', 'відкрито чисто');
        setTimeout(() => { if (hudEl) hudEl.style.display = 'none'; }, 1800);
      } catch (e) {
        rec(false, '6. Панель Quick-Answer HUD', String(e.message || e));
      }

      const m1 = getMatches('Ілля відповідай');
      const m2 = getMatches('можерин ти тут');
      const m3 = getMatches('ля відповідай');
      const fp1 = getMatches('це завдання для всіх');
      const fp2 = getMatches('може це буде завтра');
      const fp3 = getMatches('співаємо ноту ля разом');
      rec(
        m1.names.length > 0 && m2.names.length > 0 && m3.names.length > 0 && !fp1.names.length && !fp2.names.length && !fp3.names.length,
        '7. Фонетика + захист від хибних',
        `hit=${m1.names.length}/${m2.names.length}/${m3.names.length}, fp=${fp1.names.length + fp2.names.length + fp3.names.length}`
      );

      const nOk = isMeetUiNoiseLine('Організатор зустрічі') &&
        isMeetUiNoiseLine('Ще немає повідомлень чату') &&
        isMeetUiNoiseLine('Ilya Mozzherin') &&
        !isMeetUiNoiseLine('Ілля Мозжерін відповідай');
      rec(nOk, '8. Фільтр шуму панелі Meet', nOk ? 'чисто' : 'помилка фільтра');

      const rcOk = isRollCallContext({ names: ['Ілля'] }, ['Ілля, ти тут?']) &&
        !isRollCallContext({ names: ['Ілля'] }, ['Ілля, скільки буде 2 * 3?']);
      rec(rcOk, '9. Перекличка («ти тут?»)', rcOk ? 'OK' : 'помилка');

      const k1 = getMatches('сьогодні контроль на робота').keywords;
      const k2 = getMatches('самостійна робота').keywords;
      const k3 = getMatches('зайди в classroom зроби тест').keywords;
      rec(k1.length > 0 && k2.length === 1 && k3.length >= 2, '10. Ключові слова + розриви', `к/р=${k1.length}, с/р=${k2.length}, cls+test=${k3.length}`);

      const spOk = isSimilarTriggerLine('тест скільки буде два', 'тест скільки буде два помножити') &&
        !isSimilarTriggerLine('контрольна з математики', 'доброго ранку відкрийте зошити');
      const cl = cleanReadableText('**Відповідь:** \\frac{6}{3} = 2');
      rec(spOk && !cl.includes('**'), '11. Анти-спам + очищення тексту', `spam=${spOk}`);

      const hk = CONFIG.HOTKEYS || {};
      const allLatin = ['hud', 'mic', 'chat', 'hand'].every(k => hk[k] && !/[а-яА-ЯіїєґІЇЄҐ]/.test(hk[k]));
      rec(allLatin, '12. Гарячі клавіші (латиниця)', `HUD=${hk.hud} MIC=${hk.mic} CHAT=${hk.chat} HAND=${hk.hand}`);

      try {
        const backup = loadOneTimeLessons();
        saveOneTimeLessons([
          { date: '2020-01-01', start: '09:00', subject: 'OLD', url: 'https://meet.google.com/aaa-bbbb-ccc' },
          ...backup
        ]);
        const after = loadOneTimeLessons();
        const cleanedOld = !after.some(x => x.date === '2020-01-01');
        saveOneTimeLessons(backup);
        rec(cleanedOld, '13. Одноразові уроки + автовидалення', cleanedOld ? 'OK' : 'старий не видалився');
      } catch (e) {
        rec(false, '13. Одноразові уроки', String(e.message || e));
      }

      try {
        const wt = typeof getCurrentWeekType === 'function' ? getCurrentWeekType(new Date()) : '?';
        const schedLen = Array.isArray(CONFIG.LESSON_SCHEDULE) ? CONFIG.LESSON_SCHEDULE.length : 0;
        rec(wt === 'A' || wt === 'B', '14. Розклад і тиждень A/B', `тиждень=${wt}, уроків=${schedLen}`);
      } catch (e) {
        rec(false, '14. Розклад і тиждень A/B', String(e.message || e));
      }

      const urlOk = isValidMeetUrl('https://meet.google.com/abc-defg-hij') && !isValidMeetUrl('https://evil.example.com/abc');
      rec(urlOk, '15. Валідація посилань Meet', urlOk ? 'OK' : 'пропустило чужий URL');

      const hwMsg = formatDailyHomeworkMessage();
      rec(typeof hwMsg === 'string' && hwMsg.length > 5, '16. Форматер Д/з (/hw)', hwMsg.slice(0, 38));

      try {
        STATE.replyDrafts.set('t1', 'A');
        STATE.replyDrafts.set('t2', 'B');
        const draftOk = STATE.replyDrafts.get('t1') === 'A' && STATE.replyDrafts.get('t2') === 'B';
        STATE.replyDrafts.delete('t1');
        STATE.replyDrafts.delete('t2');
        rec(draftOk, '17. Незалежні чернетки кнопок', draftOk ? 'OK' : 'перезапис!');
      } catch (e) {
        rec(false, '17. Незалежні чернетки кнопок', String(e.message || e));
      }

      try {
        const testVal = String(Date.now());
        if (typeof GM_setValue === 'function' && typeof GM_getValue === 'function') {
          GM_setValue('mm_selftest_kv', testVal);
          rec(GM_getValue('mm_selftest_kv', '') === testVal, '18. Пам’ять Tampermonkey (GM)', 'читання/запис OK');
        } else {
          rec(false, '18. Пам’ять Tampermonkey (GM)', 'GM_* недоступний', true);
        }
      } catch (e) {
        rec(false, '18. Пам’ять Tampermonkey (GM)', String(e.message || e));
      }

      const jCnt = Number((() => { try { return localStorage.getItem('mm_judge_cnt_' + getTodayKey()) || '0'; } catch (_) { return '0'; } })());
      rec(jCnt < 35, '19. Ліміт ШІ-арбітра (захист Groq)', `${jCnt}/35 викликів сьогодні`, jCnt >= 35);

      const chatInp = findMeetChatInput();
      rec(Boolean(chatInp), '20. Поле чату Meet', chatInp ? 'знайдено' : 'чат зараз закритий (ок)', true);

      if (isCloudMode()) {
        const t0 = performance.now();
        try {
          const r = await gmRequest({ method: 'GET', url: `${CONFIG.CLOUD_URL.replace(/\/+$/, '')}/health`, timeout: 8000 });
          const ms = Math.round(performance.now() - t0);
          const d = JSON.parse(r.responseText || '{}');
          rec(Boolean(d.ok) && d.security === 'hardened', '21. Worker /health + безпека', `${ms} мс | sec=${d.security || 'old'} | ${JSON.stringify(d.providers || {})}`);
        } catch (e) {
          rec(false, '21. Worker /health', String(e.message || e));
        }
      } else {
        rec(false, '21. Worker /health', 'Cloud Mode не підключено', true);
      }

      if (CONFIG.SEND_TO_GEMINI && (isCloudMode() || hasAnyAiAccess())) {
        const t0 = performance.now();
        const ans = await askGemini('Скільки буде 2 * 3? Відповідай 1 коротким реченням.', null, {
          fast: true,
          thinkingLevel: 'low',
          maxOutputTokens: 60,
          timeout: 8000
        });
        const ms = Math.round(performance.now() - t0);
        const tag = formatAiDebugTag() || '?';
        rec(Boolean(ans), '22. Живий ШІ (fast-path)', ans ? `${ms} мс | ${tag} | «${cleanReadableText(ans).slice(0, 45)}»` : 'порожня відповідь / таймаут');
      } else {
        rec(false, '22. Живий ШІ', 'немає доступу до ШІ', true);
      }

      try {
        const mkBtn = (label, mutedAttr) => {
          const b = document.createElement('button');
          if (label) b.setAttribute('aria-label', label);
          if (mutedAttr !== undefined) b.setAttribute('data-is-muted', mutedAttr);
          return b;
        };
        const offRe = /(вимкнути|turn off|выключить|отключить)/i;
        const okCam =
          isControlButtonOn(mkBtn('Выключить камеру'), offRe) === true &&
          isControlButtonOn(mkBtn('Включить камеру'), offRe) === false &&
          isControlButtonOn(mkBtn('Вимкнути камеру'), offRe) === true &&
          isControlButtonOn(mkBtn('Turn on camera'), offRe) === false &&
          isControlButtonOn(mkBtn('Camera', 'true'), offRe) === false &&
          isControlButtonOn(mkBtn('Camera', 'false'), offRe) === true;
        rec(okCam, '23. Стан камери/мікро (UK/RU/EN)', okCam ? '6/6 OK' : 'збій розпізнавання');
      } catch (e) {
        rec(false, '23. Стан камери/мікро (UK/RU/EN)', String(e.message || e));
      }

      try {
        const host = document.getElementById('meet-ua-helper-host');
        const selfBtn = findButtonByLabel(/тихий симулятор|повна автоперевірка/i);
        rec(!selfBtn, '24. Захист від кліку по своєму пульту', host ? (selfBtn ? 'зачепив пульт!' : 'ізольовано OK') : 'пульт не створено');
      } catch (e) {
        rec(false, '24. Захист від кліку по своєму пульту', String(e.message || e));
      }

      try {
        const leaveBtn = findLeaveButton();
        rec(Boolean(leaveBtn), '25. Кнопка виходу з уроку', `${leaveBtn ? 'знайдено' : 'поза дзвінком'} | AUTO_JOIN=${CONFIG.AUTO_JOIN ? 'ВКЛ' : 'ВИМК'}`, !inCall);
      } catch (e) {
        rec(false, '25. Кнопка виходу з уроку', String(e.message || e));
      }

      try {
        const wk = getIsoWeekKey(new Date());
        const notes = loadWeeklyNotes();
        const wkOk = /^\d{4}-W\d{2}$/.test(String(wk)) && notes && typeof notes === 'object';
        const subjCount = Array.isArray(notes) ? notes.length : Object.keys(notes || {}).length;
        rec(wkOk, '26. Тижневий архів конспектів', `${wk} | записів/предметів: ${subjCount}`);
      } catch (e) {
        rec(false, '26. Тижневий архів конспектів', String(e.message || e));
      }

      try {
        const sampleIcs = [
          'BEGIN:VCALENDAR',
          'BEGIN:VEVENT',
          'SUMMARY:Алгебра тест',
          'DTSTART:20261221T090000',
          'DTEND:20261221T094500',
          'DESCRIPTION:https://meet.google.com/abc-defg-hij',
          'END:VEVENT',
          'END:VCALENDAR'
        ].join('\r\n');
        const parsed = parseIcsMeetEvents(sampleIcs);
        rec(Array.isArray(parsed) && parsed.length === 1 && /abc-defg-hij/.test(parsed[0].url || ''), '27. Парсер Google Calendar (.ics)', `знайдено=${Array.isArray(parsed) ? parsed.length : 0}`);
      } catch (e) {
        rec(false, '27. Парсер Google Calendar (.ics)', String(e.message || e));
      }

      try {
        const cloudUrlOk = typeof CONFIG.CLOUD_URL === 'string' && CONFIG.CLOUD_URL.startsWith('https://');
        const hasToken = Boolean(CONFIG.CLOUD_TOKEN);
        rec(cloudUrlOk && hasToken, '28. Хмарна синхронізація розкладу', hasToken ? 'токен є, sync готовий' : 'токен не прив’язано', !hasToken);
      } catch (e) {
        rec(false, '28. Хмарна синхронізація розкладу', String(e.message || e));
      }

      try {
        const hkEntries = Object.entries(CONFIG.HOTKEYS || {}).filter(([, v]) => Boolean(v));
        const vals = hkEntries.map(([, v]) => String(v).toLowerCase());
        const uniq = new Set(vals);
        const noCyr = vals.every(v => !/[а-яіїєґ]/i.test(v));
        rec(hkEntries.length >= 4 && uniq.size === vals.length && noCyr, '29. Гарячі клавіші (дублі + розкладка)', `${hkEntries.length} шт | дублів=${vals.length - uniq.size}`);
      } catch (e) {
        rec(false, '29. Гарячі клавіші (дублі + розкладка)', String(e.message || e));
      }

      try {
        const lsKey = 'mm_selftest_ls';
        localStorage.setItem(lsKey, 'ok');
        const lsOk = localStorage.getItem(lsKey) === 'ok';
        localStorage.removeItem(lsKey);
        rec(lsOk, '30. LocalStorage браузера', lsOk ? 'читання/запис OK' : 'заблоковано');
      } catch (e) {
        rec(false, '30. LocalStorage браузера', String(e.message || e));
      }

      try {
        const pollMs = Number(CONFIG.TG_POLL_INTERVAL_MS || 0);
        const tLen = Array.isArray(STATE.lessonTranscript) ? STATE.lessonTranscript.length : 0;
        const sLen = Array.isArray(STATE.slideFrames) ? STATE.slideFrames.length : 0;
        rec(pollMs > 0 && pollMs <= 5000, '31. Черга Telegram + буфер уроку', `poll=${pollMs}мс | субтитрів=${tLen} | слайдів=${sLen}`);
      } catch (e) {
        rec(false, '31. Черга Telegram + буфер уроку', String(e.message || e));
      }

      try {
        const panelOk = Boolean(STATE.panel && document.body.contains(document.getElementById('meet-ua-helper-host')));
        rec(panelOk, '32. Основний пульт MeetMate (DOM)', panelOk ? 'вмонтовано, без помилок' : 'пульт не знайдено');
      } catch (e) {
        rec(false, '32. Основний пульт MeetMate (DOM)', String(e.message || e));
      }

      try {
        const pc = getParticipantCount();
        rec(pc === null || (Number.isInteger(pc) && pc >= 1 && pc <= 500), '33. Лічильник учасників', pc === null ? 'не видно (поза дзвінком)' : `учасників: ${pc}`, pc === null && !inCall);
      } catch (e) {
        rec(false, '33. Лічильник учасників', String(e.message || e));
      }

      try {
        const ccBtn = findCaptionsButton();
        const ccRoot = findCaptionsRoot();
        rec(Boolean(ccBtn || ccRoot), '34. CC + контейнер субтитрів', `кнопка=${Boolean(ccBtn)} | root=${Boolean(ccRoot)}`, !inCall);
      } catch (e) {
        rec(false, '34. CC + контейнер субтитрів', String(e.message || e));
      }

      try {
        const lobbyOk = !inCall || !STATE.lobbyEnteredAt;
        rec(lobbyOk, '35. Захист від хибного таймауту лобі', lobbyOk ? `lobbyEnteredAt=${STATE.lobbyEnteredAt || 0}` : 'таймер активний у дзвінку!');
      } catch (e) {
        rec(false, '35. Захист від хибного таймауту лобі', String(e.message || e));
      }

      try {
        const curLesson = getCurrentScheduledLesson();
        rec(true, '36. Поточний урок за розкладом', curLesson ? `${curLesson.subject}` : 'поза розкладом');
      } catch (e) {
        rec(false, '36. Поточний урок за розкладом', String(e.message || e));
      }

      try {
        const chatBtn = findButtonByLabel(/chat|чат|повідомлення|сообщения|chat with everyone/i);
        rec(Boolean(chatBtn), '37. Кнопка відкриття чату Meet', chatBtn ? 'знайдено' : 'немає / поза дзвінком', !inCall);
      } catch (e) {
        rec(false, '37. Кнопка відкриття чату Meet', String(e.message || e));
      }

      try {
        const host = document.getElementById('meet-ua-helper-host');
        const ignored = !host || isHelperOrControlElement(host);
        rec(ignored, '38. Ігнор пульта в субтитрах', ignored ? 'OK' : 'пульт може текти в субтитри!');
      } catch (e) {
        rec(false, '38. Ігнор пульта в субтитрах', String(e.message || e));
      }

      try {
        const tr = latinToCyrillicPhonetic('Ilya');
        rec(typeof tr === 'string' && tr.length >= 3, '39. Транслітерація (лат→кир)', `Ilya → ${tr}`);
      } catch (e) {
        rec(false, '39. Транслітерація (лат→кир)', String(e.message || e));
      }

      try {
        const tm = timeToMinutes('09:30');
        const wm = lessonMatchesDayAndWeek({ day: 1, week: 'ALL' }, 1, 'A') && !lessonMatchesDayAndWeek({ day: 2, week: 'A' }, 1, 'A');
        rec(tm === 570 && wm, '40. Математика розкладу (час + A/B)', `09:30=${tm} хв, week=${wm}`);
      } catch (e) {
        rec(false, '40. Математика розкладу', String(e.message || e));
      }

      try {
        const vids = [...document.querySelectorAll('video')];
        const readyVids = vids.filter(v => v.readyState >= 2 && v.videoWidth > 0).length;
        rec(true, '41. Відеопотоки / слайди', `video=${vids.length}, готових=${readyVids}`);
      } catch (e) {
        rec(false, '41. Відеопотоки / слайди', String(e.message || e));
      }

      try {
        const paused = isSchedulePaused();
        rec(typeof paused === 'boolean', '42. Стан паузи розкладу', paused ? 'на паузі' : 'активний');
      } catch (e) {
        rec(false, '42. Стан паузи розкладу', String(e.message || e));
      }

      try {
        rec(typeof saveTranscriptBackup === 'function' && typeof clearTranscriptBackup === 'function', '43. Резерв субтитрів (анти-краш)', 'OK');
      } catch (e) {
        rec(false, '43. Резерв субтитрів (анти-краш)', String(e.message || e));
      }

      try {
        const cdOk = Number(CONFIG.COOLDOWN_SEC) > 0 && Number(CONFIG.COOLDOWN_SEC) <= 60 && Number(CONFIG.DUPLICATE_MEMORY_SEC) > 0;
        rec(cdOk, '44. Швидкість анти-спаму (cooldown)', `cd=${CONFIG.COOLDOWN_SEC}с | dup=${CONFIG.DUPLICATE_MEMORY_SEC}с`);
      } catch (e) {
        rec(false, '44. Швидкість анти-спаму', String(e.message || e));
      }

      try {
        const t0 = performance.now();
        findLeaveButton();
        findMicControlButton();
        findCameraControlButton();
        findCaptionsButton();
        findMeetChatInput();
        const scanMs = Math.round((performance.now() - t0) * 10) / 10;
        rec(scanMs < 40, '45. Швидкість DOM-сканування', `${scanMs} мс (ліміт <40 мс)`, scanMs >= 40);
      } catch (e) {
        rec(false, '45. Швидкість DOM-сканування', String(e.message || e));
      }

      const report = [
        `🧪 Повна автоперевірка ${CONFIG.APP_NAME || 'MeetMate'} (v2.4.0 — 45 пунктів)`,
        `Підсумок: ✅ ${pass} | ❌ ${fail} | ⚠️ ${warn}`,
        '',
        ...out
      ].join('\n');

      const tgOk = await sendTelegram(report);
      if (statusEl) {
        statusEl.textContent = tgOk
          ? `Готово! ✅ ${pass} | ❌ ${fail} | ⚠️ ${warn} — повний звіт (45 п.) надіслано в Telegram.`
          : `Готово (✅ ${pass} | ❌ ${fail} | ⚠️ ${warn}), але Telegram не відповів.`;
      }
      setStatus(`Автотест: ${pass} OK / ${fail} FAIL`, fail ? 'alert' : 'active');
    } catch (err) {
      if (statusEl) statusEl.textContent = 'Помилка тесту: ' + (err.message || err);
    }
  }

  function openSilentSimulator() {
    let modal = document.getElementById('meetmate-sim-modal');
    if (modal) {
      modal.style.display = 'flex';
      const inp = modal.querySelector('#mm-sim-input');
      if (inp) inp.focus();
      return;
    }
    modal = document.createElement('div');
    modal.id = 'meetmate-sim-modal';
    modal.style.cssText = 'position:fixed;inset:0;z-index:2147483647;background:rgba(0,0,0,0.55);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;';

    const card = document.createElement('div');
    card.style.cssText = 'width:min(440px,100%);background:#0f172a;color:#f8fafc;border:1px solid rgba(255,255,255,0.2);border-radius:14px;padding:14px;box-shadow:0 16px 40px rgba(0,0,0,0.5);';

    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;font-size:14px;color:#fde047;';
    title.textContent = '🧪 Тихий симулятор (без мікрофона)';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '✕';
    closeBtn.style.cssText = 'border:1px solid rgba(255,255,255,0.2);background:rgba(255,255,255,0.1);color:#fff;border-radius:8px;padding:3px 8px;cursor:pointer;font-weight:700;';
    closeBtn.addEventListener('click', () => { modal.style.display = 'none'; });
    head.append(title, closeBtn);

    const hint = document.createElement('div');
    hint.style.cssText = 'font-size:12px;color:#94a3b8;margin-bottom:8px;';
    hint.textContent = 'Введи будь-яку фразу або натисни повну автоперевірку (22 тести → звіт у Telegram).';

    const input = document.createElement('input');
    input.id = 'mm-sim-input';
    input.type = 'text';
    input.placeholder = 'Напр.: Ілля, скільки буде 2 * 3?';
    input.style.cssText = 'width:100%;box-sizing:border-box;padding:9px 10px;border-radius:10px;border:1px solid #334155;background:#1e293b;color:#fff;font-size:13.5px;margin-bottom:8px;';

    const presetsWrap = document.createElement('div');
    presetsWrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;';
    const presets = [
      'Ілля, ти тут?',
      'можерин, скільки буде 2 * 3?',
      'Відповідай, скільки буде корінь з 9?',
      'Сьогодні контрольна робота в classroom',
      'ля відповідай'
    ];
    const runPhrase = phrase => {
      const clean = normalizeText(phrase);
      if (!clean) return;
      input.value = clean;
      modal.style.display = 'none';
      STATE.processedCaptionKeys.delete(clean.toLocaleLowerCase('uk-UA'));
      STATE.recentLines.delete(clean.toLocaleLowerCase('uk-UA'));
      pushDiagLog(`SIM: ${clean.slice(0, 60)}`);
      addCaptionLine(clean);
    };
    for (const p of presets) {
      const pb = document.createElement('button');
      pb.type = 'button';
      pb.textContent = p;
      pb.style.cssText = 'border:1px solid #334155;background:#1e293b;color:#e2e8f0;border-radius:8px;padding:4px 8px;font-size:11.5px;cursor:pointer;';
      pb.addEventListener('click', () => runPhrase(p));
      presetsWrap.appendChild(pb);
    }

    const sendBtn = document.createElement('button');
    sendBtn.type = 'button';
    sendBtn.textContent = '▶ Прогнати фразу';
    sendBtn.style.cssText = 'width:100%;border:0;background:#22c55e;color:#052e16;border-radius:10px;padding:9px;font-weight:800;font-size:13.5px;cursor:pointer;';
    sendBtn.addEventListener('click', () => runPhrase(input.value));
    input.addEventListener('keydown', ev => {
      if (ev.key === 'Enter') runPhrase(input.value);
      if (ev.key === 'Escape') modal.style.display = 'none';
    });

    const fullBtn = document.createElement('button');
    fullBtn.type = 'button';
    fullBtn.textContent = '🚀 Повна автоперевірка ВСЬОГО → в Telegram';
    fullBtn.style.cssText = 'width:100%;margin-top:8px;border:0;background:#3b82f6;color:#fff;border-radius:10px;padding:9px;font-weight:800;font-size:13px;cursor:pointer;';
    const testStatus = document.createElement('div');
    testStatus.style.cssText = 'margin-top:6px;font-size:11.5px;color:#cbd5e1;white-space:pre-wrap;';
    fullBtn.addEventListener('click', () => {
      fullBtn.disabled = true;
      testStatus.textContent = 'Запускаю всі 22 перевірки…';
      runFullLiveSelfTest(testStatus).finally(() => { fullBtn.disabled = false; });
    });

    card.append(head, hint, input, presetsWrap, sendBtn, fullBtn, testStatus);
    modal.appendChild(card);
    modal.addEventListener('click', ev => { if (ev.target === modal) modal.style.display = 'none'; });
    document.body.appendChild(modal);
    input.focus();
  }

  const DEFAULT_UI_THEME = {
    collapsed: false,
    scale: 100,
    opacity: 90,
    brightness: 100,
    corner: 'br',
    bgImage: '',
    panelPos: null,
    hudPos: null,
    stickerImg: '',
    stickerImgEnabled: true,
    stickerImgSize: 120,
    stickerImgOpacity: 85,
    stickerImgX: 2,
    stickerImgY: 2,
    stickerKind: '',
    stickerAnimEnabled: true,
    stickerAnimSize: 150,
    stickerAnimOpacity: 90,
    stickerAnimX: 2,
    stickerAnimY: 95,
    stickerSize: 120,
    stickerOpacity: 85,
    stickerX: 2,
    stickerY: 2,
    cursorEnabled: false,
    cursorStyle: 'chip',
    cursorSize: 28,
    cursorHideNative: true,
    cursorHasCustom: false,
    cursorUrl: '',
    settingsMode: 'simple',
    blurPx: 6,
    radiusPx: 14,
    accentColor: '#38bdf8',
    vadThreshold: 0.015,
    vadSilenceMs: 650,
    vadMaxChunkSec: 12,
    showQuickExport: true,
    alertSoundEnabled: true,
    alertSoundType: 'pixel',
    alertSoundVolume: 45,
    cursorTrailEnabled: false,
    cursorTrailEffect: 'dots',
    cursorTrailColor: '#38bdf8',
    cursorTrailIntervalMs: 22,
    cursorTrailDurationMs: 420,
    cursorTrailSizePx: 8,
    borderWidthPx: 1,
    glowStrength: 35,
    fontFamilyPreset: 'default',
    cooldownSec: 12,
    rollcallCooldownSec: 180,
    customFontName: '',
    cursorForceMouse: false,
    widePcUi: false,
    uiWideWidthPx: 760,
    uiGapPx: 6,
    uiPadPx: 12,
    uiWideCols: 2,
    masyaEnabled: true,
    masyaSize: 116,
    masyaCorner: 'bl',
    chipPetEnabled: false,
    chipPetSize: 88,
    chipPetCorner: 'tl',
    showCheatBtn: true,
    showGamesBtn: true,
    gameScalePct: 100,
    gameOpacityPct: 95,
    gameAutoHideOnCall: true,
    enabledGames: { g2048: true, snake: true, ttt: true, pong: true, mines: true, react: true },
    chipPetBlink: true,
    chipPetShake: true,
    chipPetBlinkSec: 3.5,
    chipReactions: { captions: true, name: true, keyword: true, game: true, settings: true, tg: true },
    gameInputMode: 'auto',
    uiSkin: '1'
  };
  function loadUiTheme() {
    try {
      const raw = (typeof GM_getValue === 'function') ? GM_getValue('meetmate_ui_theme', '') : localStorage.getItem('meetmate_ui_theme');
      if (raw) {
        const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (p && typeof p === 'object') return { ...DEFAULT_UI_THEME, ...p };
      }
    } catch (_) {}
    return { ...DEFAULT_UI_THEME };
  }
  function saveUiTheme(patch) {
    const next = { ...loadUiTheme(), ...patch };
    try {
      const s = JSON.stringify(next);
      if (typeof GM_setValue === 'function') GM_setValue('meetmate_ui_theme', s);
      else localStorage.setItem('meetmate_ui_theme', s);
    } catch (_) {}
    applyUiTheme(next);
    return next;
  }
  function makeDraggable(targetEl, handleEl, posKey) {
    if (!targetEl || !handleEl || handleEl.dataset.mmDragBound) return;
    handleEl.dataset.mmDragBound = '1';
    handleEl.style.cursor = 'grab';
    handleEl.style.touchAction = 'none';

    let dragging = false, startX = 0, startY = 0, origL = 0, origT = 0;
    handleEl.addEventListener('pointerdown', ev => {
      if (ev.target && ev.target.closest && ev.target.closest('button,input,select,a')) return;
      dragging = true;
      const rect = targetEl.getBoundingClientRect();
      startX = ev.clientX;
      startY = ev.clientY;
      origL = rect.left;
      origT = rect.top;
      targetEl.style.right = 'auto';
      targetEl.style.bottom = 'auto';
      targetEl.style.left = `${Math.max(4, origL)}px`;
      targetEl.style.top = `${Math.max(4, origT)}px`;
      handleEl.style.cursor = 'grabbing';
      try { handleEl.setPointerCapture(ev.pointerId); } catch (_) {}
    });
    handleEl.addEventListener('pointermove', ev => {
      if (!dragging) return;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      const maxL = Math.max(4, window.innerWidth - 60);
      const maxT = Math.max(4, window.innerHeight - 40);
      const nextL = Math.max(4, Math.min(maxL, Math.round(origL + dx)));
      const nextT = Math.max(4, Math.min(maxT, Math.round(origT + dy)));
      targetEl.style.left = `${nextL}px`;
      targetEl.style.top = `${nextT}px`;
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      handleEl.style.cursor = 'grab';
      const left = Math.round(parseFloat(targetEl.style.left) || 14);
      const top = Math.round(parseFloat(targetEl.style.top) || 14);
      saveUiTheme({ [posKey]: { left, top } });
    };
    handleEl.addEventListener('pointerup', endDrag);
    handleEl.addEventListener('pointercancel', endDrag);
  }

  function parseIcsDateToLocal(raw) {
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/i.exec(String(raw || '').trim());
    if (!m) return null;
    if (m[7]) {
      return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0)));
    }
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] || 0));
  }

  function parseIcsMeetEvents(icsText) {

    const unfolded = String(icsText || '').replace(/\r?\n[ \t]/g, '');
    const blocks = unfolded.split(/BEGIN:VEVENT/i).slice(1);
    const dayMap = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };
    const meetRe = /https:\/\/meet\.google\.com\/[a-z]{3}-[a-z]{4}-[a-z]{3}/i;
    const seen = new Set();
    const results = [];

    for (const rawBlock of blocks) {
      const block = rawBlock.split(/END:VEVENT/i)[0] || '';
      const lines = block.split(/\r?\n/);
      let summary = '', dtstart = '', dtend = '', rrule = '', meetUrl = '';
      for (const ln of lines) {
        const idx = ln.indexOf(':');
        if (idx === -1) continue;
        const keyPart = ln.slice(0, idx).toUpperCase();
        const val = ln.slice(idx + 1).trim();
        const baseKey = keyPart.split(';')[0];
        if (baseKey === 'SUMMARY') summary = val.replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\n/gi, ' ').trim();
        else if (baseKey === 'DTSTART') dtstart = val;
        else if (baseKey === 'DTEND') dtend = val;
        else if (baseKey === 'RRULE') rrule = val.toUpperCase();
        else if (baseKey === 'X-GOOGLE-CONFERENCE' || baseKey === 'LOCATION' || baseKey === 'DESCRIPTION') {
          if (!meetUrl) {
            const um = meetRe.exec(val);
            if (um) meetUrl = um[0];
          }
        }
      }
      if (!meetUrl || !dtstart) continue;
      const startDate = parseIcsDateToLocal(dtstart);
      if (!startDate || Number.isNaN(startDate.getTime())) continue;
      const endDate = dtend ? parseIcsDateToLocal(dtend) : new Date(startDate.getTime() + 45 * 60000);
      const startStr = `${String(startDate.getHours()).padStart(2, '0')}:${String(startDate.getMinutes()).padStart(2, '0')}`;
      const endStr = `${String(endDate.getHours()).padStart(2, '0')}:${String(endDate.getMinutes()).padStart(2, '0')}`;

      let days = [];
      const byDayM = /BYDAY=([A-Z,]+)/.exec(rrule);
      if (byDayM) {
        days = byDayM[1].split(',').map(c => dayMap[c.slice(-2)]).filter(Boolean);
      }
      if (!days.length) {
        const jsDay = startDate.getDay();
        days = [jsDay === 0 ? 7 : jsDay];
      }
      const subject = summary || 'Урок Meet';
      for (const day of days) {
        const sig = `${day}|${startStr}|${meetUrl}|${subject.toLowerCase()}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        results.push({ day, start: startStr, end: endStr, subject, url: meetUrl, week: 'ALL' });
      }
    }
    return results.sort((a, b) => (a.day - b.day) || a.start.localeCompare(b.start));
  }

  function openStickerDb() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
      const req = indexedDB.open('meetmate_media_db', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
    });
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(r.error || new Error('FileReader error'));
      r.readAsDataURL(blob);
    });
  }

  function dataUrlToBlob(dataUrl, fallbackMime = 'application/octet-stream') {
    const parts = String(dataUrl || '').split(',');
    if (parts.length < 2) return null;
    const m = parts[0].match(/data:([^;]+)/i);
    const mime = m ? m[1] : fallbackMime;
    const bin = atob(parts[1]);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }

  async function stickerDbPut(blob, kind, mime) {
    try {
      if (typeof GM_setValue === 'function' && blob && blob.size <= 4 * 1024 * 1024) {
        const dataUrl = await blobToDataUrl(blob);
        GM_setValue('meetmate_shared_sticker_anim', JSON.stringify({ dataUrl, kind, mime: mime || blob.type || '', updatedAt: Date.now() }));
      }
    } catch (_) {}
    const db = await openStickerDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put({ blob, kind, mime, updatedAt: Date.now() }, 'corner_sticker');
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB write error'));
    });
  }

  async function stickerDbGet() {
    if (STATE._stickerObjectUrl && STATE._stickerLoaded) return null;
    try {
      if (typeof GM_getValue === 'function') {
        const raw = GM_getValue('meetmate_shared_sticker_anim', '');
        if (raw) {
          const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
          if (parsed && parsed.dataUrl) {
            const blob = dataUrlToBlob(parsed.dataUrl, parsed.mime);
            if (blob) return { blob, kind: parsed.kind || 'image', mime: parsed.mime || blob.type, updatedAt: parsed.updatedAt || 0, shared: true };
          }
        }
      }
    } catch (_) {}
    const db = await openStickerDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get('corner_sticker');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error('IndexedDB read error'));
    });
  }

  async function stickerDbClear() {
    try {
      if (typeof GM_setValue === 'function') GM_setValue('meetmate_shared_sticker_anim', '');
    } catch (_) {}
    const db = await openStickerDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').delete('corner_sticker');
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB delete error'));
    });
  }

  function applyCornerSticker(t) {
    const legacy = document.getElementById('meetmate-corner-sticker');
    if (legacy) legacy.remove();

    const makeCss = (sz, op, x, y) => [
      'position:fixed',
      `left:${x}%`,
      `top:${y}%`,
      `transform:translate(-${x}%,-${y}%)`,
      `width:${sz}px`,
      'height:auto',
      'max-width:60vw',
      'max-height:60vh',
      `opacity:${op}`,
      'z-index:2147483640',
      'pointer-events:none',
      'user-select:none',
      '-webkit-user-select:none',
      '-webkit-user-drag:none',
      'border-radius:8px',
      'object-fit:contain',
      'background:transparent'
    ].join(';');

    // Layer 1: Static mini-image (#meetmate-corner-img)
    const imgEl = document.getElementById('meetmate-corner-img');
    const showImg = Boolean(t && t.stickerImg && t.stickerImgEnabled !== false);
    if (!showImg) {
      if (imgEl) imgEl.remove();
    } else {
      let el = imgEl;
      if (!el) {
        el = document.createElement('img');
        el.id = 'meetmate-corner-img';
        el.alt = '';
        el.setAttribute('aria-hidden', 'true');
        document.body.appendChild(el);
      }
      if (el.src !== t.stickerImg) el.src = t.stickerImg;
      const sz = Math.max(40, Math.min(420, Number(t.stickerImgSize || t.stickerSize) || 120));
      const op = Math.max(10, Math.min(100, Number(t.stickerImgOpacity || t.stickerOpacity) || 85)) / 100;
      const xRaw = Number.isFinite(Number(t.stickerImgX)) ? Number(t.stickerImgX) : Number(t.stickerX);
      const yRaw = Number.isFinite(Number(t.stickerImgY)) ? Number(t.stickerImgY) : Number(t.stickerY);
      const x = Math.max(0, Math.min(100, Number.isFinite(xRaw) ? xRaw : 2));
      const y = Math.max(0, Math.min(100, Number.isFinite(yRaw) ? yRaw : 2));
      el.style.cssText = makeCss(sz, op, x, y);
    }

    // Layer 2: Animated GIF/WebP or looping MP4/WebM (#meetmate-corner-anim)
    const animEl = document.getElementById('meetmate-corner-anim');
    const showAnim = Boolean(t && t.stickerKind && t.stickerAnimEnabled !== false);
    if (!showAnim) {
      if (animEl) animEl.remove();
    } else {
      const mediaKind = t.stickerKind === 'video' ? 'video' : 'image';
      if (STATE._stickerObjectUrl && STATE._stickerMediaKind === mediaKind) {
        const wantTag = mediaKind === 'video' ? 'VIDEO' : 'IMG';
        let el = animEl;
        if (el && el.tagName !== wantTag) {
          el.remove();
          el = null;
        }
        if (!el) {
          el = document.createElement(wantTag === 'VIDEO' ? 'video' : 'img');
          el.id = 'meetmate-corner-anim';
          el.setAttribute('aria-hidden', 'true');
          if (wantTag === 'VIDEO') {
            el.muted = true;
            el.defaultMuted = true;
            el.loop = true;
            el.autoplay = true;
            el.playsInline = true;
            el.disablePictureInPicture = true;
            el.setAttribute('muted', '');
            el.setAttribute('loop', '');
            el.setAttribute('autoplay', '');
            el.setAttribute('playsinline', '');
          } else {
            el.alt = '';
          }
          document.body.appendChild(el);
        }
        if (el.src !== STATE._stickerObjectUrl) {
          el.src = STATE._stickerObjectUrl;
          if (wantTag === 'VIDEO') el.play().catch(() => {});
        } else if (wantTag === 'VIDEO' && el.paused) {
          el.play().catch(() => {});
        }
        const sz = Math.max(40, Math.min(420, Number(t.stickerAnimSize) || 150));
        const op = Math.max(10, Math.min(100, Number(t.stickerAnimOpacity) || 90)) / 100;
        const x = Math.max(0, Math.min(100, Number.isFinite(Number(t.stickerAnimX)) ? Number(t.stickerAnimX) : 2));
        const y = Math.max(0, Math.min(100, Number.isFinite(Number(t.stickerAnimY)) ? Number(t.stickerAnimY) : 95));
        el.style.cssText = makeCss(sz, op, x, y);
      } else if (!STATE._stickerLoading) {
        STATE._stickerLoading = true;
        stickerDbGet().then(rec => {
          STATE._stickerLoading = false;
          if (!rec || !rec.blob) return;
          if (STATE._stickerObjectUrl) {
            try { URL.revokeObjectURL(STATE._stickerObjectUrl); } catch (_) {}
          }
          STATE._stickerObjectUrl = URL.createObjectURL(rec.blob);
          STATE._stickerMediaKind = rec.kind === 'video' ? 'video' : 'image';
          STATE._stickerLoaded = true;
          applyCornerSticker(loadUiTheme());
        }).catch(() => { STATE._stickerLoading = false; });
      }
    }
  }

  async function cursorDbPut(blob, mime) {
    const db = await openStickerDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put({ blob, mime, updatedAt: Date.now() }, 'custom_cursor');
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB write error'));
    });
  }

  async function cursorDbGet() {
    const db = await openStickerDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get('custom_cursor');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error('IndexedDB read error'));
    });
  }

  async function cursorDbClear() {
    const db = await openStickerDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').delete('custom_cursor');
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB delete error'));
    });
  }

  function createBuiltinCursorSvg(styleName) {
    const NS = 'http://www.w3.org/2000/svg';
    const mk = (tag, attrs = {}) => {
      const n = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
      return n;
    };
    const svg = mk('svg', { width: '100%', height: '100%', style: 'display:block;overflow:visible;' });
    if (styleName === 'dot') {
      svg.setAttribute('viewBox', '0 0 32 32');
      svg.append(
        mk('circle', { cx: 16, cy: 16, r: 10, fill: 'none', stroke: '#38bdf8', 'stroke-width': 2, opacity: 0.85 }),
        mk('circle', { cx: 16, cy: 16, r: 3.5, fill: '#22d3ee' })
      );
      return svg;
    }
    if (styleName === 'crosshair') {
      svg.setAttribute('viewBox', '0 0 32 32');
      svg.append(
        mk('path', { d: 'M16 3v9M16 20v9M3 16h9M20 16h9', stroke: '#22d3ee', 'stroke-width': 2.2, 'stroke-linecap': 'round' }),
        mk('circle', { cx: 16, cy: 16, r: 2.2, fill: '#f8fafc' })
      );
      return svg;
    }
    if (styleName === 'pixel') {
      svg.setAttribute('viewBox', '0 0 16 16');
      svg.setAttribute('shape-rendering', 'crispEdges');
      svg.append(
        mk('path', { d: 'M1 1h2v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1H7v1H6v1H5v1H4v1H2v-2H1V1z', fill: '#0f172a' }),
        mk('path', { d: 'M2 2h1v1h1v1h1v1h1v1h1v1h1v1h1v1H6v1H5v1H4v1H3v-1H2V2z', fill: '#22d3ee' }),
        mk('rect', { x: 2, y: 2, width: 1, height: 8, fill: '#a5f3fc' })
      );
      return svg;
    }
    svg.setAttribute('viewBox', '0 0 28 28');
    svg.append(
      mk('path', { d: 'M3 2L22 13L13.5 15.2L10.2 24L3 2Z', fill: '#0f172a', stroke: '#22d3ee', 'stroke-width': 2, 'stroke-linejoin': 'round' }),
      mk('path', { d: 'M6.5 6.8L16.5 12.6L11.8 13.8L9.9 18.8L6.5 6.8Z', fill: '#0ea5e9', opacity: 0.9 }),
      mk('circle', { cx: 10.2, cy: 12.5, r: 1.5, fill: '#d97706' })
    );
    return svg;
  }

  function applyCustomCursor(t) {
    const existing = document.getElementById('meetmate-custom-cursor');
    const styleEl = document.getElementById('meetmate-custom-cursor-style');
    if (!t || !t.cursorEnabled) {
      if (existing) existing.remove();
      if (styleEl) styleEl.remove();
      STATE._cursorEnabled = false;
      STATE._cursorIsMouse = false;
      return;
    }

    STATE._cursorEnabled = true;
    STATE._cursorForceMouse = Boolean(t.cursorForceMouse);
    if (STATE._cursorForceMouse) STATE._cursorIsMouse = true;
    const preset = t.cursorStyle || 'chip';
    const sz = Math.max(16, Math.min(64, Number(t.cursorSize) || 28));
    const centered = preset === 'dot' || preset === 'crosshair';
    const hideNative = t.cursorHideNative !== false;

    let el = existing;
    if (!el) {
      el = document.createElement('div');
      el.id = 'meetmate-custom-cursor';
      el.setAttribute('aria-hidden', 'true');
      document.documentElement.appendChild(el);
    }
    el.style.cssText = [
      'position:fixed',
      'left:0',
      'top:0',
      `width:${sz}px`,
      `height:${sz}px`,
      'pointer-events:none',
      'user-select:none',
      '-webkit-user-select:none',
      'z-index:2147483647',
      'will-change:transform,opacity',
      'opacity:0',
      'transition:opacity 0.12s ease',
      'filter:drop-shadow(0 0 6px rgba(34,211,238,0.45))',
      'transform:translate3d(-999px,-999px,0)'
    ].join(';');

    const remoteUrl = (t.cursorUrl && /^https:\/\//i.test(t.cursorUrl)) ? t.cursorUrl.trim() : '';
    const renderKey = `${preset}:${Boolean(t.cursorHasCustom)}:${STATE._cursorObjectUrl || ''}:${remoteUrl}`;
    if (el.dataset.renderKey !== renderKey) {
      el.dataset.renderKey = renderKey;
      if (preset === 'custom' && remoteUrl) {
        el.replaceChildren();
        const img = document.createElement('img');
        img.referrerPolicy = 'no-referrer';
        img.decoding = 'async';
        img.src = remoteUrl;
        img.alt = '';
        img.style.cssText = 'width:100%;height:100%;object-fit:contain;display:block;pointer-events:none;';
        el.appendChild(img);
      } else if (preset === 'custom' && t.cursorHasCustom) {
        if (STATE._cursorObjectUrl) {
          el.replaceChildren();
          const img = document.createElement('img');
          img.src = STATE._cursorObjectUrl;
          img.alt = '';
          img.style.cssText = 'width:100%;height:100%;object-fit:contain;display:block;pointer-events:none;';
          el.appendChild(img);
        } else if (!STATE._cursorLoading) {
          STATE._cursorLoading = true;
          cursorDbGet().then(rec => {
            STATE._cursorLoading = false;
            if (!rec || !rec.blob) return;
            if (STATE._cursorObjectUrl) {
              try { URL.revokeObjectURL(STATE._cursorObjectUrl); } catch (_) {}
            }
            STATE._cursorObjectUrl = URL.createObjectURL(rec.blob);
            applyCustomCursor(loadUiTheme());
          }).catch(() => { STATE._cursorLoading = false; });
        }
      } else {
        el.replaceChildren(createBuiltinCursorSvg(preset === 'custom' ? 'chip' : preset));
      }
    }

    const updateHideNativeStyle = show => {
      let st = document.getElementById('meetmate-custom-cursor-style');
      if (show && hideNative) {
        if (!st) {
          st = document.createElement('style');
          st.id = 'meetmate-custom-cursor-style';
          document.head.appendChild(st);
        }
        st.textContent = 'html, body, body * { cursor: none !important; }';
      } else if (st) {
        st.remove();
      }
    };

    STATE._cursorMeta = { sz, centered, updateHideNativeStyle };

    if (!window.__mmCustomCursorBound) {
      window.__mmCustomCursorBound = true;
      let lastX = -999;
      let lastY = -999;
      let pressed = false;

      const drawPos = () => {
        const node = document.getElementById('meetmate-custom-cursor');
        const meta = STATE._cursorMeta;
        if (!node || !meta || !STATE._cursorEnabled || !STATE._cursorIsMouse) {
          if (node) node.style.opacity = '0';
          if (meta) meta.updateHideNativeStyle(false);
          return;
        }
        const ox = meta.centered ? meta.sz / 2 : 2;
        const oy = meta.centered ? meta.sz / 2 : 2;
        const sc = pressed ? 0.84 : 1;
        node.style.opacity = '1';
        node.style.transform = `translate3d(${lastX - ox}px, ${lastY - oy}px, 0) scale(${sc})`;
        meta.updateHideNativeStyle(true);
      };

      const bumpDbg = () => {};
      const onMouseMoveLike = (x, y, force = false) => {
        if (!STATE._cursorEnabled) return;
        if (!force && !loadUiTheme().cursorForceMouse) {
          // still show on hover
        }
        STATE._cursorIsMouse = true;
        lastX = x;
        lastY = y;
        drawPos();
      };

      const attachHover = (target, evName, key, checkTouch) => {
        target.addEventListener(evName, e => {
          bumpDbg(key);
          const forceMouse = Boolean(STATE._cursorForceMouse);
          if (checkTouch && !forceMouse && e.pointerType === 'touch') {
            if (Date.now() - (STATE._lastTouchTs || 0) < 800) {
              STATE._cursorIsMouse = false;
              drawPos();
              return;
            }
          }
          if (typeof e.clientX === 'number' && typeof e.clientY === 'number') {
            onMouseMoveLike(e.clientX, e.clientY, forceMouse);
          }
        }, { passive: true, capture: true });
      };

      attachHover(document, 'mousemove', 'mv', false);
      attachHover(document, 'pointermove', 'pm', true);
      attachHover(document, 'pointerrawupdate', 'pr', true);
      attachHover(document, 'mouseover', 'mo', false);
      attachHover(document, 'pointerover', 'po', true);

      window.addEventListener('pointerdown', e => {
        if (!STATE._cursorEnabled) return;
        if (e.pointerType === 'touch') {
          STATE._lastTouchTs = Date.now();
          STATE._cursorIsMouse = false;
          drawPos();
          return;
        }
        pressed = true;
        onMouseMoveLike(e.clientX, e.clientY);
      }, { passive: true, capture: true });

      window.addEventListener('pointerup', () => {
        pressed = false;
        drawPos();
      }, { passive: true, capture: true });

      window.addEventListener('touchstart', () => {
        STATE._lastTouchTs = Date.now();
        STATE._cursorIsMouse = false;
        drawPos();
      }, { passive: true, capture: true });

      document.addEventListener('mouseleave', () => {
        const node = document.getElementById('meetmate-custom-cursor');
        if (node) node.style.opacity = '0';
      });
      window.addEventListener('blur', () => {
        const node = document.getElementById('meetmate-custom-cursor');
        if (node) node.style.opacity = '0';
      });
    }

    if (STATE._cursorIsMouse) updateHideNativeStyle(true);
    else updateHideNativeStyle(false);
  }

  async function fontDbPut(arrayBuffer, name) {
    const db = await openStickerDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put({ buffer: arrayBuffer, name, updatedAt: Date.now() }, 'custom_font');
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB write error'));
    });
  }

  async function fontDbGet() {
    const db = await openStickerDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readonly');
      const req = tx.objectStore('kv').get('custom_font');
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error('IndexedDB read error'));
    });
  }

  async function fontDbClear() {
    const db = await openStickerDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').delete('custom_font');
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('IndexedDB delete error'));
    });
  }

  async function loadCustomFontFromBuffer(buf) {
    if (typeof FontFace === 'undefined' || !buf) return false;
    const face = new FontFace('MeetMateCustomFont', buf);
    const loaded = await face.load();
    document.fonts.add(loaded);
    STATE._customFontLoaded = true;
    return true;
  }

  function playAlertSound(forceType) {
    const t = loadUiTheme();
    if (!forceType && t.alertSoundEnabled === false) return;
    const type = forceType || t.alertSoundType || 'pixel';
    if (type === 'off') return;
    const vol = Math.max(0.03, Math.min(1, (Number.isFinite(Number(t.alertSoundVolume)) ? Number(t.alertSoundVolume) : 45) / 100)) * 0.25;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = STATE._alertAudioCtx || (STATE._alertAudioCtx = new AC());
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const now = ctx.currentTime;
    const tone = (freq, start, dur, wave = 'sine', gainMult = 1) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = wave;
      osc.frequency.setValueAtTime(freq, now + start);
      gain.gain.setValueAtTime(0.0001, now + start);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, vol * gainMult), now + start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur + 0.02);
    };
    if (type === 'chime') {
      tone(659.25, 0, 0.28, 'sine', 1);
      tone(987.77, 0.08, 0.34, 'triangle', 0.8);
    } else if (type === 'soft') {
      tone(440, 0, 0.14, 'sine', 0.7);
      tone(554.37, 0.07, 0.16, 'sine', 0.5);
    } else if (type === 'radar') {
      tone(880, 0, 0.11, 'sine', 0.9);
      tone(880, 0.16, 0.14, 'sine', 0.9);
    } else {
      // pixel retro chirp
      tone(587.33, 0, 0.08, 'square', 0.45);
      tone(880, 0.07, 0.12, 'square', 0.45);
    }
  }

  function spawnCursorTrail(x, y) {
    const t = STATE._trailCfg;
    if (!t || !t.enabled) return;
    const now = performance.now();
    const minInt = Math.max(18, Math.min(90, Number(t.intervalMs) || 28));
    if (now - (STATE._lastTrailTs || 0) < minInt) return;
    if ((STATE._activeTrailCount || 0) >= 18) return;
    STATE._lastTrailTs = now;

    const color = /^#[0-9a-f]{6}$/i.test(String(t.color || '')) ? t.color : '#38bdf8';
    const fx = t.effect || 'dots';
    const sz = Math.max(4, Math.min(24, Number(t.sizePx) || 8));
    const dur = Math.max(180, Math.min(1200, Number(t.durationMs) || 420));
    const half = sz / 2;
    const el = document.createElement('div');
    el.setAttribute('aria-hidden', 'true');
    STATE._activeTrailCount = (STATE._activeTrailCount || 0) + 1;
    const done = () => { el.remove(); STATE._activeTrailCount = Math.max(0, (STATE._activeTrailCount || 1) - 1); };

    if (fx === 'ring') {
      el.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${sz + 4}px;height:${sz + 4}px;margin:-${(sz + 4) / 2}px 0 0 -${(sz + 4) / 2}px;border-radius:50%;border:2px solid ${color};pointer-events:none;z-index:2147483645;`;
      document.documentElement.appendChild(el);
      el.animate([{ transform: 'scale(0.6)', opacity: 0.9 }, { transform: 'scale(2.8)', opacity: 0 }], { duration: dur, easing: 'ease-out' }).onfinish = done;
    } else if (fx === 'sparks') {
      const dx = (Math.random() - 0.5) * (sz * 4.5);
      const dy = (Math.random() - 0.5) * (sz * 4.5);
      const p = Math.max(3, sz * 0.7);
      el.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${p}px;height:${p}px;margin:-${p / 2}px 0 0 -${p / 2}px;border-radius:1px;background:${color};box-shadow:0 0 ${sz}px ${color};pointer-events:none;z-index:2147483645;`;
      document.documentElement.appendChild(el);
      el.animate([{ transform: 'translate(0,0) rotate(0deg) scale(1)', opacity: 1 }, { transform: `translate(${dx}px,${dy}px) rotate(135deg) scale(0.2)`, opacity: 0 }], { duration: dur, easing: 'ease-out' }).onfinish = done;
    } else if (fx === 'neon') {
      const n = sz * 1.8;
      el.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${n}px;height:${n}px;margin:-${n / 2}px 0 0 -${n / 2}px;border-radius:50%;background:${color};filter:blur(${Math.max(3, Math.round(sz * 0.6))}px);pointer-events:none;z-index:2147483645;`;
      document.documentElement.appendChild(el);
      el.animate([{ transform: 'scale(1)', opacity: 0.78 }, { transform: 'scale(0.2)', opacity: 0 }], { duration: dur, easing: 'ease-out' }).onfinish = done;
    } else {
      el.style.cssText = `position:fixed;left:${x}px;top:${y}px;width:${sz}px;height:${sz}px;margin:-${half}px 0 0 -${half}px;border-radius:50%;background:${color};box-shadow:0 0 ${Math.max(4, sz)}px ${color}99;pointer-events:none;z-index:2147483645;`;
      document.documentElement.appendChild(el);
      el.animate([{ transform: 'scale(1)', opacity: 0.9 }, { transform: 'scale(0.15)', opacity: 0 }], { duration: dur, easing: 'ease-out' }).onfinish = done;
    }
  }

  function applyUiTheme(theme = loadUiTheme()) {
    try { applyCornerSticker(theme); } catch (_) {}
    try { applyChipPet(theme); } catch (_) {}
    try {
      if (STATE.panel && STATE.panel.shadowRoot) {
        const sr = STATE.panel.shadowRoot;
        const gb = sr.getElementById('mm-quick-games-btn');
        const cb = sr.getElementById('mm-quick-cheat-btn');
        const er = sr.getElementById('mm-quick-extras-row');
        const showG = theme.showGamesBtn !== false;
        const showC = theme.showCheatBtn !== false;
        if (gb) gb.style.display = showG ? '' : 'none';
        if (cb) cb.style.display = showC ? '' : 'none';
        if (er) er.style.display = (showG || showC) ? 'flex' : 'none';
      }
      const gWin = document.getElementById('meetmate-boss-game');
      if (gWin) {
        const sc = Math.max(75, Math.min(150, Number(theme.gameScalePct) || 100)) / 100;
        const op = Math.max(40, Math.min(100, Number(theme.gameOpacityPct) || 95)) / 100;
        gWin.style.transform = `scale(${sc})`;
        gWin.style.transformOrigin = 'top left';
        gWin.style.opacity = String(op);
      }
    } catch (_) {}
    try { applyCustomCursor(theme); } catch (_) {}
    STATE._trailCfg = {
      enabled: Boolean(theme && theme.cursorTrailEnabled),
      effect: (theme && theme.cursorTrailEffect) || 'dots',
      color: (theme && theme.cursorTrailColor) || '#38bdf8',
      intervalMs: Number(theme && theme.cursorTrailIntervalMs) || 22,
      durationMs: Number(theme && theme.cursorTrailDurationMs) || 420,
      sizePx: Number(theme && theme.cursorTrailSizePx) || 8
    };
    if (!window.__mmCursorTrailBound) {
      window.__mmCursorTrailBound = true;
      const fireTrail = e => {
        if (!STATE._cursorForceMouse && e.pointerType === 'touch' && Date.now() - (STATE._lastTouchTs || 0) < 800) return;
        if (typeof e.clientX === 'number' && typeof e.clientY === 'number') {
          spawnCursorTrail(e.clientX, e.clientY);
        }
      };
      ['mousemove', 'pointermove', 'pointerrawupdate', 'mouseover', 'pointerover'].forEach(ev => {
        document.addEventListener(ev, fireTrail, { passive: true, capture: true });
      });
    }
    try {
      const blur = Math.max(0, Math.min(24, Number.isFinite(Number(theme.blurPx)) ? Number(theme.blurPx) : 12));
      const rad = Math.max(6, Math.min(26, Number.isFinite(Number(theme.radiusPx)) ? Number(theme.radiusPx) : 14));
      const acc = /^#[0-9a-f]{6}$/i.test(String(theme.accentColor || '')) ? theme.accentColor : '#38bdf8';
      const rootEl = STATE.panel && STATE.panel.shadowRoot ? STATE.panel.shadowRoot.host : document.documentElement;
      if (rootEl && rootEl.style) {
        rootEl.style.setProperty('--mm-blur', `${blur}px`);
        rootEl.style.setProperty('--mm-radius', `${rad}px`);
        rootEl.style.setProperty('--mm-accent', acc);
      }
      if (STATE.panel && STATE.panel.shadowRoot) {
        const sr = STATE.panel.shadowRoot;
        let dynSt = sr.getElementById('mm-pro-theme-vars');
        if (!dynSt) {
          dynSt = document.createElement('style');
          dynSt.id = 'mm-pro-theme-vars';
          sr.appendChild(dynSt);
        }
        const bw = Math.max(0, Math.min(4, Number.isFinite(Number(theme.borderWidthPx)) ? Number(theme.borderWidthPx) : 1));
        const glow = Math.max(0, Math.min(100, Number.isFinite(Number(theme.glowStrength)) ? Number(theme.glowStrength) : 35)) / 100;
        const glowPx = Math.round(glow * 26);
        if (theme.fontFamilyPreset === 'custom' && theme.customFontName && !STATE._customFontLoaded && !STATE._customFontLoading) {
          STATE._customFontLoading = true;
          fontDbGet().then(rec => {
            STATE._customFontLoading = false;
            if (rec && rec.buffer) {
              loadCustomFontFromBuffer(rec.buffer).then(() => applyUiTheme(loadUiTheme())).catch(() => {});
            }
          }).catch(() => { STATE._customFontLoading = false; });
        }
        const gFontLinks = {
          jetbrains: 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:ital,wght@0,400..800;1,400..800&display=swap',
          inter: 'https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap',
          space: 'https://fonts.googleapis.com/css2?family=Space+Grotesk:wght@400;500;600;700&display=swap',
          rubik: 'https://fonts.googleapis.com/css2?family=Rubik:wght@400;500;600;700;800&display=swap',
          press: 'https://fonts.googleapis.com/css2?family=Press+Start+2P&display=swap'
        };
        const chosenFont = theme.fontFamilyPreset || 'default';
        if (gFontLinks[chosenFont]) {
          const linkId = `mm-gfont-${chosenFont}`;
          if (!document.getElementById(linkId)) {
            const lk = document.createElement('link');
            lk.id = linkId;
            lk.rel = 'stylesheet';
            lk.href = gFontLinks[chosenFont];
            document.head.appendChild(lk);
          }
        }
        const fontMap = {
          jetbrains: '"JetBrains Mono", ui-monospace, SFMono-Regular, monospace',
          inter: '"Inter", system-ui, -apple-system, sans-serif',
          space: '"Space Grotesk", "Inter", system-ui, sans-serif',
          rubik: '"Rubik", system-ui, sans-serif',
          press: '"Press Start 2P", ui-monospace, monospace',
          mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
          rounded: '"Trebuchet MS", "Nunito", ui-rounded, system-ui, sans-serif',
          compact: 'system-ui, -apple-system, sans-serif',
          custom: STATE._customFontLoaded ? '"MeetMateCustomFont", system-ui, sans-serif' : '',
          default: ''
        };
        const ff = fontMap[theme.fontFamilyPreset || 'default'] || '';
        dynSt.textContent = `
          .panel, .settings-card, .sched-card, .hud {
            ${blur > 0 ? `backdrop-filter: blur(${blur}px) !important; -webkit-backdrop-filter: blur(${blur}px) !important;` : 'backdrop-filter: none !important; -webkit-backdrop-filter: none !important;'}
            border-radius: ${rad}px !important;
            border-width: ${bw}px !important;
            ${glowPx > 0 ? `box-shadow: 0 8px 32px rgba(0,0,0,0.45), 0 0 ${glowPx}px ${acc}44 !important;` : ''}
            ${ff ? `font-family: ${ff} !important;` : ''}
          }
          .quick-btn:hover, .btn:hover { border-color: ${acc} !important; }
          ${String(theme.uiSkin || '1') === '2' ? `
          .panel, .quick-island, .settings-card, .sched-card, .hud {
            background: #090c12 !important;
            border: 1px solid rgba(255,255,255,0.09) !important;
            box-shadow: 0 24px 60px rgba(0,0,0,0.78) !important;
            border-radius: 14px !important;
          }
          .mm-pro-panel {
            background: transparent !important;
            border: none !important;
            padding: 0 !important;
            gap: 10px !important;
          }
          .mm-pro-card {
            background: #111620 !important;
            border: 1px solid rgba(255,255,255,0.08) !important;
            border-left: 3px solid ${acc} !important;
            border-radius: 12px !important;
            padding: 12px 13px !important;
            box-shadow: 0 6px 20px rgba(0,0,0,0.35) !important;
          }
          .quick-btn, .btn, button {
            background: #161d2b !important;
            border: 1px solid rgba(255,255,255,0.10) !important;
            border-radius: 8px !important;
            font-weight: 600 !important;
            transition: transform .12s ease, border-color .15s ease, background .15s ease !important;
          }
          .quick-btn:hover, .btn:hover, button:hover {
            background: #1e283b !important;
            border-color: ${acc} !important;
          }
          .quick-btn:active, .btn:active { transform: scale(0.97) !important; }
          .settings-title {
            padding-bottom: 8px !important;
            border-bottom: 1px solid rgba(255,255,255,0.09) !important;
            font-size: 14px !important;
            font-weight: 800 !important;
            color: #f8fafc !important;
          }
          ` : ''}
          ${theme.settingsMode === 'advanced' ? '' : '.mm-pc-cursor-only { display: none !important; }'}
          ${theme.widePcUi ? `
          .settings-card {
            width: min(94vw, ${Math.max(620, Math.min(1060, Number(theme.uiWideWidthPx) || 760))}px) !important;
            max-width: ${Math.max(620, Math.min(1060, Number(theme.uiWideWidthPx) || 760))}px !important;
            max-height: 88vh !important;
            padding: ${Math.max(6, Math.min(24, Number.isFinite(Number(theme.uiPadPx)) ? Number(theme.uiPadPx) : 12))}px !important;
            display: grid !important;
            grid-template-columns: repeat(${Math.max(1, Math.min(3, Number(theme.uiWideCols) || 2))}, minmax(0, 1fr)) !important;
            gap: ${Math.max(2, Math.min(20, Number.isFinite(Number(theme.uiGapPx)) ? Number(theme.uiGapPx) : 6))}px ${Math.max(4, Math.min(24, (Number.isFinite(Number(theme.uiGapPx)) ? Number(theme.uiGapPx) : 6) + 4))}px !important;
            align-items: start !important;
          }
          .settings-card > .mm-span-full,
          .mm-pro-panel > .mm-span-full {
            grid-column: 1 / -1 !important;
          }
          .settings-card > .mm-pro-panel[style*="display: flex"] {
            display: grid !important;
            grid-template-columns: repeat(${Math.max(1, Math.min(3, Number(theme.uiWideCols) || 2))}, minmax(0, 1fr)) !important;
            gap: ${Math.max(2, Math.min(20, Number.isFinite(Number(theme.uiGapPx)) ? Number(theme.uiGapPx) : 6))}px ${Math.max(4, Math.min(24, (Number.isFinite(Number(theme.uiGapPx)) ? Number(theme.uiGapPx) : 6) + 4))}px !important;
            align-items: start !important;
          }
          @media (max-width: 640px) {
            .settings-card,
            .settings-card > .mm-pro-panel[style*="display: flex"] {
              grid-template-columns: 1fr !important;
            }
          }
          ` : ''}
        `;
      }
    } catch (_) {}
    const scale = Math.max(65, Math.min(135, Number(theme.scale) || 100)) / 100;
    const op = Math.max(25, Math.min(100, Number(theme.opacity) || 90)) / 100;
    const br = Math.max(40, Math.min(130, Number(theme.brightness) || 100)) / 100;
    const c = theme.corner || 'br';

    const host = STATE.panel;
    if (host) {
      if (theme.panelPos && Number.isFinite(theme.panelPos.left) && Number.isFinite(theme.panelPos.top)) {
        host.style.left = `${Math.max(4, Math.min(window.innerWidth - 60, theme.panelPos.left))}px`;
        host.style.top = `${Math.max(4, Math.min(window.innerHeight - 40, theme.panelPos.top))}px`;
        host.style.right = 'auto';
        host.style.bottom = 'auto';
      } else {
        host.style.top = (c === 'tr' || c === 'tl') ? '14px' : 'auto';
        host.style.bottom = (c === 'br' || c === 'bl') ? '14px' : 'auto';
        host.style.left = (c === 'tl' || c === 'bl') ? '14px' : 'auto';
        host.style.right = (c === 'tr' || c === 'br') ? '14px' : 'auto';
      }
      const panelEl = host.shadowRoot ? host.shadowRoot.querySelector('.panel') : null;
      const islandEl = host.shadowRoot ? host.shadowRoot.querySelector('.quick-island') : null;
      const origin = `${(c === 'tl' || c === 'bl') ? 'left' : 'right'} ${(c === 'tr' || c === 'tl') ? 'top' : 'bottom'}`;
      if (panelEl) {
        panelEl.style.transformOrigin = origin;
        panelEl.style.transform = `scale(${scale})`;
        panelEl.style.opacity = String(op);
        panelEl.style.filter = `brightness(${br})`;
        panelEl.style.display = theme.collapsed ? 'none' : '';
        if (theme.bgImage) {
          panelEl.style.backgroundImage = `linear-gradient(rgba(15,23,42,0.58), rgba(15,23,42,0.68)), url(${theme.bgImage})`;
          panelEl.style.backgroundSize = 'cover';
          panelEl.style.backgroundPosition = 'center';
        } else {
          panelEl.style.backgroundImage = '';
        }
      }
      if (islandEl) {
        islandEl.style.transformOrigin = origin;
        islandEl.style.transform = `scale(${scale})`;
        islandEl.style.opacity = String(op);
        if (theme.collapsed) islandEl.style.display = 'none';
      }

      let mini = host.shadowRoot ? host.shadowRoot.querySelector('#mm-mini-pill') : null;
      if (theme.collapsed) {
        if (!mini && host.shadowRoot) {
          mini = document.createElement('button');
          mini.id = 'mm-mini-pill';
          mini.type = 'button';
          mini.textContent = 'M';
          mini.title = 'Показати MeetMate';
          mini.style.cssText = 'position:fixed;bottom:14px;right:14px;width:36px;height:36px;border-radius:99px;border:1px solid rgba(255,255,255,0.28);background:rgba(15,23,42,0.72);color:#fde047;font-weight:800;font-size:15px;cursor:pointer;backdrop-filter:blur(8px);z-index:2147483647;box-shadow:0 4px 14px rgba(0,0,0,0.4);';
          mini.style.top = (c === 'tr' || c === 'tl') ? '14px' : 'auto';
          mini.style.bottom = (c === 'br' || c === 'bl') ? '14px' : 'auto';
          mini.style.left = (c === 'tl' || c === 'bl') ? '14px' : 'auto';
          mini.style.right = (c === 'tr' || c === 'br') ? '14px' : 'auto';
          mini.addEventListener('click', () => saveUiTheme({ collapsed: false }));
          host.shadowRoot.appendChild(mini);
        } else if (mini) {
          mini.style.display = 'block';
          mini.style.top = (c === 'tr' || c === 'tl') ? '14px' : 'auto';
          mini.style.bottom = (c === 'br' || c === 'bl') ? '14px' : 'auto';
          mini.style.left = (c === 'tl' || c === 'bl') ? '14px' : 'auto';
          mini.style.right = (c === 'tr' || c === 'br') ? '14px' : 'auto';
        }
      } else if (mini) {
        mini.style.display = 'none';
      }
    }

    const hud = document.getElementById('meetmate-quick-hud');
    if (hud) {
      if (theme.hudPos && Number.isFinite(theme.hudPos.left) && Number.isFinite(theme.hudPos.top)) {
        hud.style.left = `${Math.max(4, Math.min(window.innerWidth - 60, theme.hudPos.left))}px`;
        hud.style.top = `${Math.max(4, Math.min(window.innerHeight - 40, theme.hudPos.top))}px`;
        hud.style.right = 'auto';
        hud.style.bottom = 'auto';
      }
      hud.style.transformOrigin = 'top left';
      hud.style.transform = `scale(${scale})`;
      hud.style.opacity = String(op);
      hud.style.filter = `brightness(${br})`;
      if (theme.bgImage) {
        hud.style.backgroundImage = `linear-gradient(rgba(15,20,30,0.62), rgba(15,20,30,0.74)), url(${theme.bgImage})`;
        hud.style.backgroundSize = 'cover';
        hud.style.backgroundPosition = 'center';
      } else {
        hud.style.backgroundImage = '';
      }
    }
  }

  function showQuickHud({ fastText = '', detailText = '', sourceLabel = '' } = {}) {
    try {
      const hud = ensureQuickHud();
      hud.style.display = 'block';
      applyUiTheme();
      const srcEl = hud.querySelector('#mm-hud-src');
      const fastEl = hud.querySelector('#mm-hud-fast');
      const detailEl = hud.querySelector('#mm-hud-detail');
      if (sourceLabel !== undefined && srcEl) srcEl.textContent = sourceLabel;
      if (fastText !== '' && fastEl) fastEl.textContent = fastText;
      if (detailText !== '') {
        detailEl.textContent = detailText;
        detailEl.style.display = 'block';
      }
      updateQuickHudMicUi(hud);
    } catch (err) {
      console.warn('[MeetMate] HUD error:', err);
    }
  }

  async function runQuickHudExplain() {
    const freshContext = STATE.buffer.slice(-8).map(i => i.text).join('\n').slice(-CONFIG.MAX_CONTEXT_CHARS).trim();
    const frame = await Promise.resolve(capturePresentationFrame()).catch(() => null);
    if (!frame && !freshContext) {
      showQuickHud({
        sourceLabel: `Немає даних (${STATE._lastCaptureErr || 'порожньо'})`,
        detailText: 'Не бачу ані трансляції екрана, ані субтитрів. Відкрий дзвінок або дочекайся репліки.'
      });
      return;
    }
    showQuickHud({
      sourceLabel: frame ? `📸 Екран (${frame.kind} ${frame.width}×${frame.height})${freshContext ? ' + субтитри' : ''}` : `📝 Лише субтитри (${STATE._lastCaptureErr || 'екран не знайдено'})`,
      detailText: '⏳ Готую пояснення…'
    });
    const prompt = [
      'Поясни простими словами, як розв’язати це завдання крок за кроком (3–5 коротких речень).',
      frame ? 'ОБОВ’ЯЗКОВО перевір скріншот екрана: чи є там будь-яке завдання, приклад, питання або тест (А/Б/В/Г/Д). Якщо завдання є на екрані — розв’язуй і пояснюй саме його (навіть якщо субтитри порожні або про інше). Якщо субтитри доповнюють екран — використовуй обидва джерела.' : '',
      'Контекст субтитрів:',
      freshContext
    ].filter(Boolean).join('\n\n');
    const explanation = await askGemini(prompt, frame, {
      thinkingLevel: 'low',
      maxOutputTokens: 360,
      timeout: 12000,
      systemInstruction: 'Ти терплячий репетитор. Пиши коротко, без вступів, лише зрозумілі кроки українською. БЕЗ LaTeX (не пиши \\( \\), $, _). Використовуй прості символи Unicode: λ, Δ, ρ, ×, ², Q₁, Q₂.'
    });
    if (explanation) {
      const clean = cleanReadableText(explanation);
      showQuickHud({ detailText: '📖 ' + clean });
      setStatus('HUD: пояснення готово', 'active');
      if (CONFIG.SEND_AI_REPLY_TO_TELEGRAM) {
        await sendTelegram(`📖 Пояснення:\n${clean}`);
      }
    } else {
      showQuickHud({ detailText: 'Не вдалося отримати пояснення — спробуй ще раз.' });
    }
  }

  async function runQuickHudSolveNext() {
    const freshContext = STATE.buffer.slice(-8).map(i => i.text).join('\n').slice(-CONFIG.MAX_CONTEXT_CHARS).trim();
    const frame = await Promise.resolve(capturePresentationFrame()).catch(() => null);
    if (!frame && !freshContext) {
      showQuickHud({
        sourceLabel: `Немає даних (${STATE._lastCaptureErr || 'порожньо'})`,
        fastText: 'Не бачу ані трансляції екрана, ані субтитрів.',
        detailText: ''
      });
      return;
    }
    showQuickHud({
      sourceLabel: frame ? `📸 Екран (${frame.kind} ${frame.width}×${frame.height})${freshContext ? ' + субтитри' : ''}` : `📝 Лише субтитри (${STATE._lastCaptureErr || 'екран не знайдено'})`,
      fastText: '⚡ Вирішую наступний приклад…',
      detailText: ''
    });
    const hud = ensureQuickHud();
    const detailEl = hud.querySelector('#mm-hud-detail');
    if (detailEl) { detailEl.textContent = ''; detailEl.style.display = 'none'; }

    const unifiedPrompt = [
      frame ? 'ОБОВ’ЯЗКОВО перевір скріншот екрана на наявність будь-яких завдань, графіків, прикладів, запитань або тестів (А/Б/В/Г/Д). Якщо завдання видно на екрані — розв’язуй саме його (навіть якщо субтитри порожні або про інше). Якщо на екрані завдань немає — відповідай за субтитрами.' : '',
      'Формат відповіді (СТРОГО, БЕЗ LaTeX, лише символи Unicode типу λ, Δ, ×, ², Q₁, Q₂):',
      'ПОЯСНЕННЯ: 2–3 короткі кроки, як розв’язати задачу / прочитати графік (спочатку ОБЧИСЛИ й перевір числа, НЕ хапай першу цифру з субтитрів!).',
      'ВІДПОВІДЬ: 1 рядок із короткою дією та точною відповіддю (наприклад: «196 − 92 = 104 с → В (104 с)»).',
      freshContext ? `Останні субтитри:\n${freshContext}` : ''
    ].filter(Boolean).join('\n\n');

    const reply = await askGemini(unifiedPrompt, frame, {
      thinkingLevel: 'low',
      maxOutputTokens: 380,
      timeout: 22000,
      systemInstruction: 'Ти уважний репетитор. Спочатку виконай короткий розрахунок у ПОЯСНЕННЯ, і лише потім виведи точну ВІДПОВІДЬ. БЕЗ Markdown і БЕЗ LaTeX.'
    });

    if (!reply) {
      showQuickHud({ fastText: 'Не вдалося вирішити — спробуй ще раз.' });
      return;
    }

    const cleaned = cleanReadableText(reply);
    const ansMatch = cleaned.match(/ВІДПОВІДЬ\s*:\s*([^\n]+)/i);
    const expMatch = cleaned.match(/ПОЯСНЕННЯ\s*:\s*([\s\S]*?)(?=ВІДПОВІДЬ\s*:|$)/i);
    const pretty = (ansMatch ? ansMatch[1].trim() : cleaned.split('\n').filter(Boolean).slice(-1)[0] || cleaned).slice(0, CONFIG.AI_REPLY_MAX_CHARS);
    const cleanDetail = expMatch ? expMatch[1].trim() : '';

    showQuickHud({
      fastText: pretty,
      detailText: cleanDetail && cleanDetail !== pretty ? ('📖 ' + cleanDetail) : ''
    });
    setStatus('HUD: відповідь готова', 'active');

    if (CONFIG.SEND_AI_REPLY_TO_TELEGRAM) {
      STATE.replyDraftSeq = (STATE.replyDraftSeq || 0) + 1;
      const draftId = String(STATE.replyDraftSeq);
      STATE.replyDrafts.set(draftId, pretty);
      STATE.pendingRollCallText = pretty;
      STATE.pendingRollCallCreatedAt = NOW();
      await sendTelegram(`⚡ Швидка відповідь (далі):\n${pretty}`, {
        reply_markup: {
          inline_keyboard: [
            [
              { text: '✅ Відправити', callback_data: `rc_send:${draftId}` },
              { text: '❌ Не надсилати', callback_data: `rc_skip:${draftId}` }
            ],
            [{ text: '✏️ Змінити текст', callback_data: `rc_edit:${draftId}` }]
          ]
        }
      });
      if (cleanDetail && cleanDetail !== pretty) {
        await sendTelegram(`📖 Детальніше:\n${cleanDetail}`);
      }
    }
  }

  function formatAiDebugTag() {
    if (!CONFIG.SHOW_AI_DEBUG || !STATE.lastAiMeta) return '';
    const m = STATE.lastAiMeta;
    const sec = m.ms ? `${(m.ms / 1000).toFixed(1)}с` : '';
    const skip = m.skipped && m.skipped.length ? ` | проп.: ${m.skipped.slice(0, 2).join(', ')}` : '';
    return `${m.provider}${sec ? ' · ' + sec : ''}${skip}`;
  }

  async function aiJudgeAmbiguousCall(latestLine) {
    const now = NOW();
    if (!CONFIG.SEND_TO_GEMINI || !isCloudMode()) return;
    if (now - (STATE.lastJudgeAt || 0) < 20000) return;
    try {
      const jk = 'mm_judge_cnt_' + getTodayKey();
      const jc = Number(localStorage.getItem(jk) || '0');
      if (jc >= 35) return;
      localStorage.setItem(jk, String(jc + 1));
    } catch (_) {}
    if (STATE.lastNameTriggerAt && now - STATE.lastNameTriggerAt < 10000) return;
    STATE.lastJudgeAt = now;
    const recent = STATE.buffer.slice(-3).map(i => i.text).join('\n');
    const target = [CONFIG.PARTICIPANT_NAME, ...(CONFIG.NAME_TRIGGERS || [])].filter(Boolean).join(', ');
    if (!target) return;
    const prompt = [
      `Учень: ${target}.`,
      'Останні репліки субтитрів Google Meet (можуть містити помилки розпізнавання!):',
      recent || latestLine,
      'Чи звертається вчитель прямо зараз до цього учня (або просить його відповісти / відмітитись)?',
      'Відповідай ЛИШЕ одним словом: YES або NO.'
    ].join('\n');
    try {
      const verdict = await askGemini(prompt, null, {
        fast: true,
        thinkingLevel: 'low',
        maxOutputTokens: 12,
        timeout: 4000,
        systemInstruction: 'Ти миттєвий бінарний фільтр. Відповідай ТІЛЬКИ YES або NO без пояснень.'
      });
      if (/^\s*YES\b/i.test(String(verdict || ''))) {
        pushDiagLog(`ШІ-арбітр підтвердив виклик (${formatAiDebugTag()})`);
        handleTrigger(latestLine, { names: ['(ШІ-арбітр)'], keywords: [], prepare: [], _followup: true });
      }
    } catch (_) {}
  }

  async function handleTrigger(line, matches) {
    const _awayCdOk = (NOW() - (STATE._lastAwayAlertAt || 0)) >= 20000;
    if (STATE.awayMode && _awayCdOk && matches && matches.names && matches.names.length > 0 && matches.names.some(n => String(n || '').trim().length >= 3)) {
      STATE._lastAwayAlertAt = NOW();
      const excuse = 'вибачте, на хвилину відійшов, мікро підглючує, зараз повернусь';
      const draftId = `aw_${Date.now()}`;
      STATE.replyDrafts.set(draftId, excuse);
      void sendTelegram(
        `🚨🚨🚨 ТЕРМІНОВО! Тебе покликали (режим «Відійшов»)!\nФраза: «${String(line || '').slice(0, 180)}»\nРуку НЕ піднімав — обирай дію:`,
        {
          reply_markup: {
            inline_keyboard: [
              [
                { text: '✅ Надіслати відмазку', callback_data: `rc_send:${draftId}` },
                { text: '❌ Не надсилати', callback_data: `rc_skip:${draftId}` }
              ],
              [
                { text: '✋ Підняти руку', callback_data: 'toggle_hand' }
              ]
            ]
          }
        }
      );
    }
    const timestamp = NOW();
    const eventTimestamp = timestamp;
    const SPAM_STOP_TRIGGERS = new Set(['ля', 'лі', 'лю', 'для', 'на', 'не', 'ні', 'та', 'до', 'по', 'це', 'чи', 'ну', 'ой', 'ей', 'як', 'ми', 'ви', 'ти', 'он', 'да', 'ок', 'я', 'а', 'і', 'о']);
    const cleanNames = (matches.names || []).filter(n => {
      const norm = String(n || '').toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, '');
      return norm.length >= 3 && !SPAM_STOP_TRIGGERS.has(norm);
    });
    matches = { ...matches, names: cleanNames };
    const hasName = matches.names.length > 0;
    const hasKeyword = matches.keywords.length > 0;
    const signature = [...matches.names, ...matches.keywords].sort().join('|');
    if (!hasName && !hasKeyword) return;
    const URGENT_EXAM_RE = /(тест|тестик|тестуван|самостійн|самостоятельн|контрольн|лабораторн|лабораторк|діагностичн|підсумков|перевірочн|класрум|classroom|с\/р|к\/р)/i;
    const isUrgentExam = matches.keywords.some(k => URGENT_EXAM_RE.test(k));
    if (hasName) {
      try { playAlertSound(); } catch (_) {}
      try { hideBossOverlaysInstant(); setChipPetMood('panic', 12000, 'name'); } catch (_) {}
      const isFollowup = Boolean(matches._followup);
      const sinceName = timestamp - STATE.lastNameTriggerAt;
      const lineAddedNewInfo = isFollowup || isUrgentExam || /\?|відповідай|ти тут|зайди|зроби|скільки/i.test(line);
      const hardCdMs = Math.max(10000, (Number(CONFIG.COOLDOWN_SEC) || 12) * 1000);
      STATE.triggerSendTimestamps = (STATE.triggerSendTimestamps || []).filter(ts => timestamp - ts < 60000);
      if (STATE.triggerSendTimestamps.length >= 3) {
        pushDiagLog('Анти-спам: ліміт 3 тригери за хвилину');
        return;
      }
      if (!isFollowup && sinceName < hardCdMs) return;
      if (!isFollowup && sinceName < 60000 && isSimilarTriggerLine(STATE.lastTriggeredNameLine, line)) return;
      STATE.triggerSendTimestamps.push(timestamp);
      STATE.lastNameTriggerAt = timestamp;
      STATE.lastTriggeredNameLine = line;
      bumpWeeklyStat('calls');
      pushDiagLog(isFollowup ? 'Питання після імені (автопідхоплення)' : `Тригер імені: ${matches.names.join(', ')}`);
    } else if (isUrgentExam) {
      try { setChipPetMood('alert', 10000, 'keyword'); } catch (_) {}
      const freshKeywords = matches.keywords.filter(k => {
        const last = STATE.keywordLastFired.get(k) || 0;
        return timestamp - last >= 15000;
      });
      if (!freshKeywords.length) return;
      if (timestamp - STATE.lastUrgentKeywordAt < 3000) return;
      STATE.lastUrgentKeywordAt = timestamp;
      for (const k of freshKeywords) STATE.keywordLastFired.set(k, timestamp);
      pushDiagLog(`Екзаменаційне слово: ${freshKeywords.join(', ')}`);
    } else {
      const freshKeywords = matches.keywords.filter(k => {
        const last = STATE.keywordLastFired.get(k) || 0;
        return timestamp - last >= CONFIG.DUPLICATE_MEMORY_SEC * 1000;
      });
      if (!freshKeywords.length) return;
      if (timestamp - STATE.lastTriggerAt < CONFIG.COOLDOWN_SEC * 1000) return;
      for (const k of freshKeywords) STATE.keywordLastFired.set(k, timestamp);
    }

    STATE.lastTriggerAt = timestamp;
    STATE.lastTriggerSignature = signature;
    setStatus(`Збіг: ${[...matches.names, ...matches.keywords].join(', ')}`, 'alert');
    if (hasName) {
      showQuickHud({
        sourceLabel: 'Слухаю питання…',
        fastText: '⚡ Виклик зафіксовано — готую швидку відповідь…',
        detailText: ''
      });
    }

    const hasPreparedContext = hasName && STATE.preparedAt && ((timestamp - STATE.preparedAt) <= CONFIG.PREPARE_WINDOW_SEC * 1000);
    const preparedReasonNote = hasPreparedContext ? STATE.preparedReason : '';
    const preCapturedFrame = hasPreparedContext ? STATE.preparedFrame : null;
    const claimedPreparedReply = hasPreparedContext ? STATE.preparedReply : '';
    const claimedPreparedPromise = hasPreparedContext ? STATE.preparedPromise : null;
    if (hasPreparedContext) {
      STATE.preparedAt = 0;
      STATE.preparedReason = '';
      STATE.preparedFrame = null;
      STATE.preparedReply = '';
      STATE.preparedPromise = null;
    }

    const recentLines = STATE.buffer.slice(-6).map(item => item.text);
    if (!hasPreparedContext && isRollCallContext(matches, recentLines)) {
      await handleRollCall(line, recentLines.slice(-4).join('\n'));
      return;
    }

    const context = STATE.buffer.map(item => item.text).join('\n').slice(-CONFIG.MAX_CONTEXT_CHARS);
    const localTime = new Date().toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
    const lessonObj = getCurrentScheduledLesson();
    const subjectTag = lessonObj ? ` (${lessonObj.subject})` : '';
    const matchText = [
      ...matches.names.map(value => `ім'я/прізвище: ${value}`),
      ...matches.keywords.map(value => `ключове слово: ${value}`),
      ...(preparedReasonNote ? [`контекст: ${preparedReasonNote}`] : [])
    ].join('; ');

    const urgentHeader = hasName
      ? `🚨🚨🚨 ТЕБЕ КЛИЧУТЬ${subjectTag.toUpperCase()}! 🚨🚨🚨`
      : `⚠️ УВАГА НА УРОЦІ${subjectTag.toUpperCase()}!`;

    const notice = [
      urgentHeader,
      `⏰ ${localTime} | ${matchText}`,
      '',
      '💬 Останні субтитри:',
      context || line
    ].join('\n');

    const noticePromise = CONFIG.SEND_RAW_CONTEXT_TO_TELEGRAM
      ? sendTelegram(notice)
      : sendTelegram(`${urgentHeader} (${localTime}) — ${matchText}.`);

    if (!hasName) {
      setStatus(`Навчальна подія: ${matches.keywords.join(', ')}`, 'alert');
      await noticePromise;
      return;
    }

    if (!CONFIG.SEND_TO_GEMINI || !hasAnyAiAccess() || STATE.replyInProgress) return;
    STATE.replyInProgress = true;
    try {
      if (!claimedPreparedReply && !claimedPreparedPromise) {
        await SLEEP(650);
      }
      const freshContext = STATE.buffer.map(item => item.text).join('\n').slice(-CONFIG.MAX_CONTEXT_CHARS) || context || line;
      const screenFrame = capturePresentationFrame() || preCapturedFrame;
      const fastPrompt = [
        'Проаналізуй' + (screenFrame ? ' ПРИКРІПЛЕНИЙ СКРІНШОТ ЕКРАНА/ТРАНСЛЯЦІЇ та' : '') + ' останні репліки вчителя.',
        screenFrame ? 'ВАЖЛИВО: Якщо на екрані видно тест, питання або варіанти А/Б/В/Г/Д — спочатку чітко назви правильну літеру/відповідь з екрана, а потім 1 коротке речення чому.' : 'Дай максимально коротку відповідь простими словами (1–2 речення), щоб учень міг одразу сказати вголос.',
        'Контекст субтитрів:',
        freshContext
      ].join('\n\n');

      showQuickHud({
        sourceLabel: screenFrame ? 'Екран + субтитри' : 'Субтитри',
        fastText: '⚡ Готую швидку відповідь…',
        detailText: ''
      });
      const _hudElInit = document.getElementById('meetmate-quick-hud');
      if (_hudElInit) {
        const _d = _hudElInit.querySelector('#mm-hud-detail');
        if (_d) { _d.textContent = ''; _d.style.display = 'none'; }
      }

      const canUsePrepared = !screenFrame && (claimedPreparedReply || claimedPreparedPromise);
      const fastSourcePromise = canUsePrepared
        ? (claimedPreparedReply
            ? Promise.resolve(claimedPreparedReply)
            : claimedPreparedPromise.then(pre => pre || askGemini(fastPrompt, null, {
                thinkingLevel: 'low',
                maxOutputTokens: 220,
                timeout: 8000
              })))
        : askGemini(fastPrompt, screenFrame, {
            thinkingLevel: 'low',
            maxOutputTokens: 240,
            timeout: 11000
          });

      const fastTask = fastSourcePromise.then(async reply => {
        if (!reply || NOW() - eventTimestamp > 45000) return;
        if (screenFrame && /беззмістовн|немає конкретного питання|не зрозумів питання/i.test(reply)) {
          // retry once with full vision instruction? keep warning clear
          showQuickHud({ fastText: '⏳ Аналізую тест на екрані…', sourceLabel: '📸 Екран' });
        }
        const cleanReply = reply.slice(0, CONFIG.AI_REPLY_MAX_CHARS);
        const _aiTag = formatAiDebugTag();
        showQuickHud({ fastText: cleanReadableText(cleanReply), sourceLabel: screenFrame ? (`📸 Екран` + (_aiTag ? ` · ${_aiTag}` : '')) : (_aiTag || 'Субтитри') });
        if (CONFIG.SEND_AI_REPLY_TO_TELEGRAM) {
          const prettyReply = cleanReadableText(cleanReply);
          STATE.replyDraftSeq = (STATE.replyDraftSeq || 0) + 1;
          const draftId = String(STATE.replyDraftSeq);
          STATE.replyDrafts.set(draftId, prettyReply);
          if (STATE.replyDrafts.size > 30) {
            const oldestDraft = STATE.replyDrafts.keys().next().value;
            if (oldestDraft !== undefined) STATE.replyDrafts.delete(oldestDraft);
          }
          STATE.pendingRollCallText = prettyReply;
          STATE.pendingRollCallCreatedAt = NOW();
          STATE.awaitingRollCallEdit = false;
          await sendTelegram(
            `${_aiTag ? `⚡ Швидка відповідь (${_aiTag}):` : "⚡ Швидка відповідь:"}\n${prettyReply}`,
            {
              reply_markup: {
                inline_keyboard: [
                  [
                    { text: '✅ Відправити', callback_data: `rc_send:${draftId}` },
                    { text: '❌ Не надсилати', callback_data: `rc_skip:${draftId}` }
                  ],
                  [
                    { text: '✏️ Змінити текст', callback_data: `rc_edit:${draftId}` }
                  ]
                ]
              }
            }
          );
        }
        await postReplyToMeetChat(cleanReply);
        if (!CONFIG.AUTO_POST_AI_REPLY_TO_MEET_CHAT) {
          setStatus('Швидка відповідь надіслана в Telegram', 'active');
        }
      });

      const tasks = [fastTask];
      if (CONFIG.SEND_DETAILED_FOLLOWUP_REPLY && CONFIG.SEND_AI_REPLY_TO_TELEGRAM) {
        const detailedPrompt = [
          'Проаналізуй останні репліки вчителя' + (screenFrame ? ' та прикріплений скріншот екрана/презентації в Meet.' : '.'),
          'Поясни простими словами, як саме отримати правильну відповідь або розв’язати завдання крок за кроком (4–6 коротких речень, без зайвої води), щоб учень міг упевнено пояснити вчителю, якщо перепитають.',
          'Контекст субтитрів:',
          freshContext
        ].join('\n\n');

        const detailedTask = askGemini(detailedPrompt, screenFrame, {
          thinkingLevel: 'medium',
          maxOutputTokens: 700,
          timeout: 18000,
          systemInstruction: [
            'Ти — терплячий репетитор, який підказує учню прямо під час уроку простими людськими словами.',
            'Розклади пояснення по поличках: спочатку короткий висновок, потім 2–4 прості кроки чому так (за формулами/даними зі скріншота, якщо він є).',
            'Не пиши вступів на кшталт «Ось детальне пояснення». Лише сама суть.'
          ].join(' ')
        }).then(async detailed => {
          if (!detailed || NOW() - eventTimestamp > 60000) return;
          const _cleanDet = cleanReadableText(detailed).slice(0, 1800);
          showQuickHud({ detailText: '📖 ' + _cleanDet });
          await sendTelegram(`📖 Детальніше (простими словами):\n${_cleanDet}`);
        });
        tasks.push(detailedTask);
      }

      await Promise.allSettled(tasks);
    } finally {
      await noticePromise;
      STATE.replyInProgress = false;
    }
  }

  function findLeaveButton() {
    if (IS_ZOOM) {
      const zLeave = document.querySelector('.leave-meeting-options__btn, button.footer__leave-btn, button[aria-label*="leave" i], button[aria-label*="вийти" i], button[aria-label*="выйти" i], button[aria-label*="покинуть" i]');
      if (zLeave && !zLeave.closest('#meet-ua-helper-host')) return zLeave;
    }
    return findButtonByLabel(/leave call|залишити дзвінок|залишити зустріч|залишити виклик|вийти з дзвінка|вийти з зустрічі|завершити виклик|завершити дзвінок|покинуть встречу|покинуть видеовстречу|покинуть звонок|выйти из встречи|выйти из звонка|завершить видеовстречу|завершить звонок|завершить вызов|отключиться/i);
  }

  function isInActiveCall() {
    if (IS_ZOOM) {
      if (findLeaveButton()) return true;
      if (document.querySelector('#wc-footer, .footer__btns-container, #wc-container-left, .video-avatar__avatar, .meeting-client')) return true;
      if (document.querySelector('.join-dialog, .preview-meeting-info')) return false;
      return false;
    }
    if (findLeaveButton()) return true;
    if (STATE.captionsRoot && document.body.contains(STATE.captionsRoot)) return true;
    if (document.querySelector('[data-participant-id]')) return true;

    return !!findButtonByLabel(/підняти руку|опустити руку|поднять руку|опустить руку|raise hand|lower hand|увімкнути субтитри|вимкнути субтитри|включить субтитры|выключить субтитры|субтитри|субтитры|captions/i);
  }

  function isCaptionButtonOn(btn) {
    if (!btn) return false;
    if (btn.getAttribute('aria-pressed') === 'true' || btn.getAttribute('aria-checked') === 'true') return true;
    const label = normalizeText(`${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''} ${btn.innerText || ''}`).toLocaleLowerCase('uk-UA');
    return /^(вимкнути|turn off|disable|отключить|сховати|hide|закрити|close|выкл)/i.test(label) &&
      /(субтитр|caption|subtitle|титр|транскрипт|transcript)/i.test(label);
  }

  function findCaptionsTurnOffButton() {
    const buttons = [...document.querySelectorAll('button,[role="button"]')];
    return buttons.find(button => {
      if (button.disabled || button.closest('#meet-ua-helper-host')) return false;
      return isCaptionButtonOn(button);
    }) || null;
  }

  function findCaptionsButton() {
    if (IS_ZOOM) {
      const zCc = [...document.querySelectorAll('button,[role="button"]')].find(b => {
        if (b.disabled || b.closest('#meet-ua-helper-host')) return false;
        const lbl = normalizeText(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.innerText || ''}`).toLocaleLowerCase('uk-UA');
        return /(show captions|captions|closed caption|live transcript|субтитр|транскрипт)/i.test(lbl) && !/(hide captions|сховати|скрыть|settings|налаштування|настройки)/i.test(lbl);
      });
      if (zCc) return zCc;
    }
    const buttons = [...document.querySelectorAll('button,[role="button"]')];
    return buttons.find(button => {
      if (button.disabled || button.closest('#meet-ua-helper-host')) return false;
      const label = normalizeText(`${button.getAttribute('aria-label') || ''} ${button.getAttribute('title') || ''} ${button.innerText || ''}`).toLocaleLowerCase('uk-UA');
      const matchesCaption = /(субтитр|caption|subtitle|титр)/i.test(label);
      const isSettingsOrLang = /(налаштування|настройки|settings|мова|language|переклад|translate|колір|розмір шрифту)/i.test(label);
      const startsWithTurnOff = /^(вимкнути|turn off|disable|отключить|сховати|hide|закрити|close)/i.test(label);
      return matchesCaption && !isSettingsOrLang && !startsWithTurnOff;
    }) || null;
  }

  async function maybeEnableCaptions() {
    if (!CONFIG.AUTO_ENABLE_CAPTIONS || STATE.captionsEnableBusy || STATE.captionsConfirmedOn || !isInActiveCall()) return;

    const existingRoot = findCaptionsRoot();
    if (existingRoot) {
      STATE.captionsConfirmedOn = true;
      return;
    }
    // Never toggle captions OFF if Meet/Zoom already shows an active "Turn off captions" button!
    if (findCaptionsTurnOffButton()) {
      STATE.captionsConfirmedOn = true;
      setStatus('Субтитри вже увімкнені — очікую фрази', 'active');
      return;
    }
    // Cap retries so UI never gets stuck looping or flickering on "Перевіряю..."
    if ((STATE.captionsAttemptCount || 0) >= 4) {
      return;
    }
    // Never poke Meet's captions button while Meet's Settings dialog is already open
    if (!IS_ZOOM) {
      const dlg = document.querySelector('[role="dialog"]');
      if (dlg && /налаштування|мова зустрічі|настройки субтитров|captions/i.test(dlg.textContent || '')) {
        return;
      }
    }

    let target = findCaptionsButton();
    if (IS_ZOOM && !target) {
      const zRoot = document.querySelector('#wc-footer, .footer__btns-container') || document;
      const moreBtn = [...zRoot.querySelectorAll('button,[role="button"]')].find(b => {
        if (b.disabled || b.closest('#meet-ua-helper-host')) return false;
        const lbl = normalizeText(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.innerText || ''}`).toLocaleLowerCase('uk-UA');
        return /(?<!\p{L})(more|подробнее|більше|ещё|еще|more meeting controls)(?!\p{L})/iu.test(lbl);
      });
      if (moreBtn && NOW() - (STATE._lastZoomMoreTryAt || 0) > 8000) {
        STATE._lastZoomMoreTryAt = NOW();
        moreBtn.click();
        await SLEEP(450);
        target = findCaptionsButton() || [...document.querySelectorAll('[role="menuitem"], [role="option"], .dropdown-menu button, .dropdown-menu a, .more-button__dropdown-menu button, .more-button__dropdown-menu a, li[role="menuitem"]')].find(el => {
          if (el.closest('#meet-ua-helper-host')) return false;
          const lbl = normalizeText(`${el.getAttribute('aria-label') || ''} ${el.innerText || el.textContent || ''}`).toLocaleLowerCase('uk-UA');
          return /(show captions|captions|closed caption|live transcript|субтитр|транскрипт)/i.test(lbl) && !/(hide|сховати|скрыть|settings|налаштуван|настройк|computer audio|звук комп)/i.test(lbl);
        }) || null;
      }
    }
    if (target && isCaptionButtonOn(target)) {
      STATE.captionsConfirmedOn = true;
      setStatus('Субтитри вже увімкнені — очікую фрази', 'active');
      return;
    }

    const now = NOW();
    const waitMs = target ? Math.max(2500, CONFIG.CAPTIONS_CHECK_INTERVAL_SEC * 1000) : 1200;
    if (now - STATE.lastCaptionsAttemptAt < waitMs) return;
    STATE.lastCaptionsAttemptAt = now;
    STATE.captionsAttemptCount = (STATE.captionsAttemptCount || 0) + 1;

    STATE.captionsEnableBusy = true;
    try {
      if (target) {
        const targetLabel = normalizeText(`${target.getAttribute('aria-label') || ''} ${target.innerText || ''}`).toLocaleLowerCase('uk-UA');
        const isDirectCcBtn = /(увімкнути субтитри|вимкнути субтитри|turn on captions|turn off captions|включить субтитры|выключить субтитры|closed captions|субтитри)/i.test(targetLabel);
        target.click();
        await SLEEP(350);
        if (isDirectCcBtn || isCaptionButtonOn(target) || findCaptionsTurnOffButton() || findCaptionsRoot()) {
          STATE.captionsConfirmedOn = true;
          setStatus('Субтитри увімкнено — очікую мовлення', 'active');
          return;
        }

        const menuItems = [...document.querySelectorAll('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], button, li')];
        const captionItem = menuItems.find(item => {
          if (item === target || (isHelperOrControlElement(item) && item.closest('#meet-ua-helper-host'))) return false;
          const text = normalizeText(`${item.getAttribute('aria-label') || ''} ${item.innerText || ''}`).toLocaleLowerCase('uk-UA');
          return /(увімкнути субтитри|субтитри в реальному часі|turn on captions|live captions|включить субтитры)/i.test(text) &&
            !/(перекласти|translate)/i.test(text);
        });

        if (captionItem) {
          const itemText = normalizeText(`${captionItem.getAttribute('aria-label') || ''} ${captionItem.innerText || ''}`).toLocaleLowerCase('uk-UA');
          const alreadyOn = captionItem.getAttribute('aria-checked') === 'true' ||
            captionItem.getAttribute('aria-pressed') === 'true' ||
            /субтитри в реальному часі|✓|✔/i.test(itemText);

          if (alreadyOn) {
            document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true }));
            STATE.captionsConfirmedOn = true;
            setStatus('Субтитри вже увімкнені', 'active');
          } else {
            captionItem.click();
            await SLEEP(250);
            STATE.captionsConfirmedOn = true;
            setStatus('Субтитри увімкнено — очікую мовлення', 'active');
          }
          return;
        }

        setStatus(IS_ZOOM ? 'Перевір субтитри у Zoom (кнопка натиснута)' : 'Перевір субтитри у Meet (кнопка натиснута)', 'waiting');
        return;
      }

      if (document.activeElement && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', keyCode: 67, which: 67, bubbles: true }));
        document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'c', code: 'KeyC', keyCode: 67, which: 67, bubbles: true }));
      }
    } finally {
      STATE.captionsEnableBusy = false;
    }
  }

  function getParticipantCount() {
    const peopleBtn = findButtonByLabel(/show everyone|учасник|показати всіх|люди|people|показать всех|осіб/i);
    if (peopleBtn) {
      const candidates = [
        peopleBtn.getAttribute('aria-label') || '',
        peopleBtn.innerText || '',
        peopleBtn.parentElement ? peopleBtn.parentElement.innerText : ''
      ];
      for (const raw of candidates) {
        const match = /\b(\d{1,3})\b/.exec(normalizeText(raw));
        if (match) {
          const n = Number(match[1]);
          if (n >= 1 && n <= 500) return n;
        }
      }
    }

    const extraEl = [...document.querySelectorAll('[aria-label*="учасник" i], [aria-label*="осіб" i], [aria-label*="people" i], [aria-label*="participant" i]')].find(el => !el.closest('#meet-ua-helper-host'));
    if (extraEl) {
      const match = /\b(\d{1,3})\b/.exec(normalizeText(`${extraEl.getAttribute('aria-label') || ''} ${extraEl.innerText || ''}`));
      if (match) {
        const n = Number(match[1]);
        if (n >= 1 && n <= 500) return n;
      }
    }

    const vw = window.innerWidth || 1000;
    const topBadges = [...document.querySelectorAll('button, [role="button"], span, div')];
    for (const el of topBadges) {
      if (el.closest('#meet-ua-helper-host')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 14 || rect.width > 160 || rect.height < 14 || rect.height > 60) continue;
      if (rect.top < 0 || rect.top > 120 || rect.left < vw * 0.6) continue;
      const txt = normalizeText(el.innerText || '');
      if (/^\d{1,3}$/.test(txt)) {
        const n = Number(txt);
        if (n >= 1 && n <= 500) return n;
      }
    }
    return null;
  }

  function getCurrentScheduledLesson() {
    if (!CONFIG.SCHEDULE_ENABLED) return null;
    const now = new Date();
    const day = now.getDay() === 0 ? 7 : now.getDay();
    const weekType = getCurrentWeekType(now);
    const current = now.getHours() * 60 + now.getMinutes();
    const todayKey = getTodayKey();
    const oneTimeHit = loadOneTimeLessons().find(item => {
      if (item.date !== todayKey) return false;
      const start = timeToMinutes(item.start);
      return Number.isFinite(start) && current >= start - CONFIG.OPEN_BEFORE_MINUTES &&
        current < start + CONFIG.OPEN_AFTER_MINUTES;
    });
    if (oneTimeHit) return oneTimeHit;
    return CONFIG.LESSON_SCHEDULE.find(item => {
      if (!lessonMatchesDayAndWeek(item, day, weekType) || !location.href.startsWith(item.url)) return false;
      const start = timeToMinutes(item.start);
      const end = timeToMinutes(item.end);
      return Number.isFinite(start) && Number.isFinite(end) &&
        current >= start - CONFIG.OPEN_BEFORE_MINUTES && current <= end + 10;
    }) || null;
  }

  async function generateAndSendLessonSummary({ manual = false, forceOnLeave = false, preCapturedFrame = null } = {}) {
    if (STATE.summaryInProgress) return false;
    if (!CONFIG.SEND_TO_GEMINI || !hasAnyAiAccess()) {
      if (manual) setStatus('Не заповнений GEMINI_API_KEY', 'error');
      return false;
    }

    const transcript = STATE.lessonTranscript.join('\n').slice(-CONFIG.MAX_SUMMARY_TRANSCRIPT_CHARS);
    const currentFrame = preCapturedFrame || capturePresentationFrame();
    const allSlides = [...STATE.slideFrames];
    if (currentFrame) allSlides.push(currentFrame);
    const framesToSend = allSlides.slice(-CONFIG.MAX_SLIDE_FRAMES);

    if (!manual && STATE.lessonTranscript.length < 3 && !framesToSend.length) return false;
    if (manual && !transcript && !framesToSend.length) {
      setStatus('Немає субтитрів чи слайдів для конспекту', 'waiting');
      return false;
    }

    STATE.summaryInProgress = true;
    if (manual) setStatus('Готую конспект уроку…', 'waiting');

    try {
      const lesson = getCurrentScheduledLesson();
      const subjectLabel = lesson ? lesson.subject : 'Google Meet';
      const prompt = [
        `Склади змістовний, але зрозумілий конспект уроку (${subjectLabel}) для учня за субтитрами` + (framesToSend.length ? ` та ${framesToSend.length} збереженими слайдами/кадрами дошки.` : '.'),
        'Обов’язково перенеси важливі тези, визначення та формули прямо зі слайдів презентації (якщо вони на картинках), а не лише з розмови.',
        'Структура (українською, простими словами, без води):',
        '📌 Тема уроку',
        '📐 Усі важливі формули, правила та визначення (списком)',
        '📝 Ключові приклади та хід розв’язання з уроку',
        '💡 На що вчитель звернув особливу увагу / підказки',
        '🏠 Д/з: якщо згадувалось у мовленні або на слайді (якщо не було — напиши «Не оголошувалось»).',
        '',
        'Субтитри уроку:',
        transcript || '(Субтитрів майже не було — спирайся на слайди/екран)'
      ].join('\n');

      const summary = await askGemini(prompt, framesToSend, {
        thinkingLevel: 'medium',
        maxOutputTokens: 2200,
        maxPromptChars: CONFIG.MAX_SUMMARY_TRANSCRIPT_CHARS + 2500,
        timeout: 40000,
        systemInstruction: [
          'Ти — відмінник і досвідчений репетитор, який пише цілісний, зв’язний і дуже зрозумілий конспект уроку українською мовою.',
          'Головне — ЦІЛІСНІСТЬ: поєднуй думки в логічні короткі абзаци з плавними переходами, а не в рвані уривки слів. Чітко структуруй: 1) 📌 Тема та головна суть (2 речення), 2) 📖 Просте пояснення (як і ЧОМУ це працює), 3) 📐 Формули, правила, визначення, 4) ✏️ Розв’язані приклади крок за кроком, 5) ⭐ На що звернув увагу вчитель, 6) 🏠 Д/з.',
          'БЕЗ Markdown (жодних **, *, #, __) та LaTeX (жодних $, \\frac, \\cdot, \\approx) — формули пиши звичайними символами (a/b, ×, ≈, √, ²). Нічого не вигадуй, спирайся лише на субтитри й слайди.'
        ].join(' ')
      });

      if (summary) {
        STATE.summarySentForCall = true;
        saveHomeworkFromSummary(subjectLabel, summary);
        saveWeeklyNote(subjectLabel, summary);
        await sendTelegram(
          `📚 Конспект уроку (${subjectLabel}):\n\n${cleanReadableText(summary).slice(0, 3700)}`,
          {
            reply_markup: {
              inline_keyboard: [[
                { text: '📄 HTML', callback_data: 'exp_html' },
                { text: '📝 .MD', callback_data: 'exp_md' },
                { text: '📃 .TXT', callback_data: 'exp_txt' }
              ]]
            }
          }
        );
        if (manual) setStatus('Конспект надіслано в Telegram', 'active');
        return true;
      }
      return false;
    } finally {
      STATE.summaryInProgress = false;
    }
  }

  async function maybeSendScheduledEndSummary() {
    if (!CONFIG.AUTO_SEND_LESSON_SUMMARY || !CONFIG.SUMMARY_AT_SCHEDULED_END || !CONFIG.SCHEDULE_ENABLED) return;
    if (STATE.summaryInProgress) return;
    if (NOW() - STATE.lastSummaryAttemptAt < 60000) return;

    const now = new Date();
    const day = now.getDay() === 0 ? 7 : now.getDay();
    const weekType = getCurrentWeekType(now);
    const current = now.getHours() * 60 + now.getMinutes();

    const endingLesson = CONFIG.LESSON_SCHEDULE.find(item => {
      if (!lessonMatchesDayAndWeek(item, day, weekType) || !location.href.startsWith(item.url)) return false;
      const end = timeToMinutes(item.end);
      return Number.isFinite(end) && current >= end && current <= end + 10;
    });
    if (!endingLesson) return;

    const key = `${now.getFullYear()}-${now.getMonth()+1}-${now.getDate()}-${endingLesson.day}-${endingLesson.end}`;
    if (STATE.summaryLastKey === key) return;
    STATE.lastSummaryAttemptAt = NOW();
    const ok = await generateAndSendLessonSummary();
    if (ok) STATE.summaryLastKey = key;
  }

  async function leaveCallAndReset(reasonText) {
    if (STATE.leftCallTriggered) return;
    STATE.leftCallTriggered = true;
    try {
      const curLesson = typeof getUpcomingLesson === 'function' ? getUpcomingLesson() : null;
      if (curLesson) markScheduleLessonHandled(getScheduleLessonKey(curLesson));
    } catch (_) {}
    setStatus('Вимикаю камеру/мікрофон і виходжу…', 'alert');
    try { ensureMicAndCameraOff(true); } catch (_) {}

    const hasSummaryMaterial = STATE.lessonTranscript.length >= 1 || STATE.slideFrames.length >= 1 || STATE.buffer.length >= 1;
    if (CONFIG.AUTO_SEND_LESSON_SUMMARY && CONFIG.SUMMARY_ON_LEAVE && !STATE.summarySentForCall && hasSummaryMaterial) {
      const finalFrame = capturePresentationFrame();
      try {
        await Promise.race([
          (async () => {
            let waitMs = 0;
            while (STATE.summaryInProgress && waitMs < 8000) {
              await SLEEP(300);
              waitMs += 300;
            }
            if (!STATE.summarySentForCall) {
              await generateAndSendLessonSummary({ forceOnLeave: true, preCapturedFrame: finalFrame });
            }
          })(),
          SLEEP(18000)
        ]);
      } catch (_) {}
    }

    try { ensureMicAndCameraOff(true); } catch (_) {}
    const leaveBtn = findLeaveButton();
    if (leaveBtn) leaveBtn.click();

    clearTranscriptBackup();
    try {
      await Promise.race([sendTelegram(reasonText), SLEEP(2500)]);
    } catch (_) {}
    await SLEEP(600);

    window.location.assign('https://meet.google.com/');
  }

  async function notifyParticipantsDrop(count) {
    if (STATE.dropAlertSent) return;
    STATE.dropAlertSent = true;
    setStatus(`Людей стало мало (${count}/${STATE.peakParticipants}) — надіслав у TG`, 'alert');

    const sent = await sendTelegram(
      `⚠️ У Google Meet різко поменшало людей: залишилось ${count} (було ${STATE.peakParticipants}).\nСхоже на тривогу або кінець уроку.`,
      {
        reply_markup: {
          inline_keyboard: [[{ text: '🚪 Вийти з уроку', callback_data: 'leave_call' }]]
        }
      }
    );
    if (sent && typeof sent === 'object' && sent.message_id) {
      STATE.dropAlertMessageId = sent.message_id;
    }
  }

  function checkAutoLeave() {
    if (STATE.leftCallTriggered || !isInActiveCall()) return;
    maybeSendScheduledEndSummary();

    if (CONFIG.DROP_ACTION !== 'off') {
      const count = getParticipantCount();
      if (count !== null) {
        if (count > STATE.peakParticipants) STATE.peakParticipants = count;
        if (count >= CONFIG.MIN_PEAK_PARTICIPANTS) STATE.dropAlertSent = false;

        if (STATE.peakParticipants >= CONFIG.MIN_PEAK_PARTICIPANTS && count <= CONFIG.LEAVE_WHEN_PARTICIPANTS_AT_MOST) {
          if (!STATE.lowParticipantsSince) {
            STATE.lowParticipantsSince = NOW();
          } else if (NOW() - STATE.lowParticipantsSince >= CONFIG.DROP_CONFIRM_SEC * 1000) {
            if (STATE.goodbyeSpeakers.size >= 2 || STATE.goodbyeHits.length >= 3) {
              leaveCallAndReset(`👋 Кількість учасників різко зменшилась до ${count}, одночасно зафіксовано кілька прощань — завершую урок.`);
              return;
            }
            if (CONFIG.DROP_ACTION === 'auto') {
              leaveCallAndReset(`🚪 Вийшов із Google Meet: учасників стало ${count} (було ${STATE.peakParticipants}) — схоже на тривогу або кінець уроку.`);
              return;
            }
            if (CONFIG.DROP_ACTION === 'notify' && !STATE.dropAlertSent) {
              notifyParticipantsDrop(count);
            }
          }
        } else {
          STATE.lowParticipantsSince = 0;
        }

        // Always exit empty room if everyone else left (peak >= 2, now <= 1 for 50s)
        if (STATE.peakParticipants >= 2 && count <= 1) {
          if (!STATE._aloneSince) STATE._aloneSince = NOW();
          else if (NOW() - STATE._aloneSince >= 50 * 1000) {
            STATE._aloneSince = 0;
            leaveCallAndReset('🚪 Усі вийшли (залишився лише ти) — закрив урок і позначив його пройденим.');
            return;
          }
        } else {
          STATE._aloneSince = 0;
        }
      }
    }

    if (CONFIG.AUTO_LEAVE_AT_END && CONFIG.SCHEDULE_ENABLED) {
      const now = new Date();
      const day = now.getDay() === 0 ? 7 : now.getDay();
      const weekType = getCurrentWeekType(now);
      const current = now.getHours() * 60 + now.getMinutes();

      const finishedLesson = CONFIG.LESSON_SCHEDULE.find(item => {
        if (!lessonMatchesDayAndWeek(item, day, weekType)) return false;
        if (!location.href.startsWith(item.url)) return false;
        const end = timeToMinutes(item.end);
        return Number.isFinite(end) && current >= end + Math.max(CONFIG.LEAVE_AFTER_END_MINUTES, CONFIG.SCHEDULE_END_GRACE_MIN) && current <= end + 15;
      });

      if (finishedLesson) {
        const hasPairedNext = CONFIG.LESSON_SCHEDULE.some(item => {
          if (!lessonMatchesDayAndWeek(item, day, weekType) || item.url !== finishedLesson.url) return false;
          const nextStart = timeToMinutes(item.start);
          const prevEnd = timeToMinutes(finishedLesson.end);
          return Number.isFinite(nextStart) && nextStart > prevEnd && nextStart - prevEnd <= 25;
        });

        if (hasPairedNext) {
          const pKey = `${day}-${finishedLesson.end}`;
          if (STATE.pairedNoticeKey !== pKey) {
            STATE.pairedNoticeKey = pKey;
            STATE.summarySentForCall = false;
            sendTelegram(
              `⏸ Перша частина пари «${finishedLesson.subject}» закінчилась — залишаюсь на другу половину (якщо у вас перерва, вийду сам при виході класу або натисни кнопку нижче).`,
              {
                reply_markup: {
                  inline_keyboard: [[{ text: '🚪 Вийти на перерву', callback_data: 'leave_call' }]]
                }
              }
            );
          }
        } else {
          const hasMoreToday = CONFIG.LESSON_SCHEDULE.some(item => {
            if (!lessonMatchesDayAndWeek(item, day, weekType)) return false;
            const s = timeToMinutes(item.start);
            return Number.isFinite(s) && s > timeToMinutes(finishedLesson.end);
          });
          leaveCallAndReset(
            `🚪 Урок «${finishedLesson.subject}» закінчився за розкладом — вийшов із дзвінка.` +
            (!hasMoreToday ? `\n\n${formatDailyHomeworkMessage()}` : '')
          );
        }
      }
    }
  }

  function timeToMinutes(value) {
    const match = /^(\d{2}):(\d{2})$/.exec(String(value || ''));
    if (!match) return NaN;
    const h = Number(match[1]), m = Number(match[2]);
    return h <= 23 && m <= 59 ? h * 60 + m : NaN;
  }

  function getCurrentWeekType(now = new Date()) {
    const parts = String(CONFIG.WEEK_ANCHOR_DATE || '2026-12-14').split('-').map(Number);
    const anchorDate = new Date(parts[0], parts[1] - 1, parts[2]);
    const anchorMonday = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate());
    anchorMonday.setDate(anchorMonday.getDate() - ((anchorMonday.getDay() + 6) % 7));
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const thisMonday = new Date(today);
    thisMonday.setDate(thisMonday.getDate() - ((thisMonday.getDay() + 6) % 7));
    const weekIndex = Math.round((thisMonday - anchorMonday) / 604800000);
    const anchorType = CONFIG.WEEK_ANCHOR_TYPE === 'B' ? 'B' : 'A';
    return Math.abs(weekIndex % 2) === 0 ? anchorType : (anchorType === 'A' ? 'B' : 'A');
  }

  function lessonMatchesDayAndWeek(item, day, weekType) {
    return item.day === day && (!item.week || String(item.week).toUpperCase() === 'ALL' || item.week === weekType);
  }

  function getIsoWeekKey(d = new Date()) {

    const shifted = new Date(d.getTime() - 6 * 3600 * 1000);
    const utc = new Date(Date.UTC(shifted.getFullYear(), shifted.getMonth(), shifted.getDate()));
    const dayNum = utc.getUTCDay() || 7;
    utc.setUTCDate(utc.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
    const weekNo = Math.ceil((((utc - yearStart) / 86400000) + 1) / 7);
    return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
  }

  function loadWeeklyNotes() {
    try {
      const curWeek = getIsoWeekKey();
      const raw = (typeof GM_getValue === 'function') ? GM_getValue('meetmate_weekly_notes', '') : localStorage.getItem('meetmate_weekly_notes');
      const data = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
      if (!data || data.weekKey !== curWeek || typeof data.subjects !== 'object') {

        const fresh = { weekKey: curWeek, subjects: {}, digestSent: false };
        saveWeeklyNotes(fresh);
        return fresh;
      }
      return data;
    } catch (_) {
      return { weekKey: getIsoWeekKey(), subjects: {}, digestSent: false };
    }
  }

  function saveWeeklyNotes(data) {
    try {
      const s = JSON.stringify(data);
      if (typeof GM_setValue === 'function') GM_setValue('meetmate_weekly_notes', s);
      else localStorage.setItem('meetmate_weekly_notes', s);
    } catch (_) {}
  }

  function saveWeeklyNote(subjectLabel, summaryText) {
    const clean = cleanReadableText(summaryText || '').trim();
    if (!clean || clean.length < 15) return;
    const store = loadWeeklyNotes();
    const subj = String(subjectLabel || 'Загальний урок').trim() || 'Загальний урок';
    if (!Array.isArray(store.subjects[subj])) store.subjects[subj] = [];
    const now = new Date();
    const dateStr = now.toLocaleDateString('uk-UA', { weekday: 'short', day: '2-digit', month: '2-digit' });
    const timeStr = now.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
    store.subjects[subj].push({ date: dateStr, time: timeStr, text: clean.slice(0, 6000) });
    if (store.subjects[subj].length > 15) store.subjects[subj] = store.subjects[subj].slice(-15);
    saveWeeklyNotes(store);
  }

  function formatWeeklyNotesText(store = loadWeeklyNotes()) {
    const entries = Object.entries(store.subjects || {}).filter(([, arr]) => Array.isArray(arr) && arr.length);
    if (!entries.length) return '📚 За цей тиждень конспектів поки немає.';
    const out = [`📚 Конспекти за тиждень (${store.weekKey})`, ''];
    for (const [subj, items] of entries) {
      out.push(`═══ ${subj} (${items.length}) ═══`);
      for (const it of items) {
        out.push(`— ${it.date} ${it.time} —`);
        out.push(it.text);
        out.push('');
      }
    }
    return out.join('\n').trim();
  }

  function formatWeeklyNotesMarkdown(store = loadWeeklyNotes()) {
    const entries = Object.entries(store.subjects || {}).filter(([, arr]) => Array.isArray(arr) && arr.length);
    const out = [`# Конспекти MeetMate (${store.weekKey})`, ''];
    if (!entries.length) return out.concat('Поки порожньо.').join('\n');
    for (const [subj, items] of entries) {
      out.push(`## ${subj}`);
      for (const it of items) {
        out.push(`### ${it.date} · ${it.time}`);
        out.push(it.text);
        out.push('');
      }
    }
    return out.join('\n');
  }

  function escapeHtmlForExport(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function formatWeeklyNotesHtml(store = loadWeeklyNotes()) {
    const entries = Object.entries(store.subjects || {}).filter(([, arr]) => Array.isArray(arr) && arr.length);
    const sections = entries.length
      ? entries.map(([subj, items]) => `
        <section class="subj">
          <h2>${escapeHtmlForExport(subj)} <span>(${items.length})</span></h2>
          ${items.map(it => `<article class="lesson"><div class="meta">${escapeHtmlForExport(it.date)} · ${escapeHtmlForExport(it.time)}</div><pre>${escapeHtmlForExport(it.text)}</pre></article>`).join('')}
        </section>`).join('')
      : '<p>За цей тиждень конспектів поки немає.</p>';
    return `<!doctype html><html lang="uk"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Конспекти MeetMate ${escapeHtmlForExport(store.weekKey)}</title><style>body{margin:0;padding:24px;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f8fafc;color:#0f172a;line-height:1.55}.wrap{max-width:860px;margin:0 auto}h1{margin:0 0 6px;font-size:26px}.sub{color:#64748b;margin-bottom:20px;font-size:14px}.subj{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:18px;margin-bottom:16px;box-shadow:0 2px 10px rgba(0,0,0,0.04)}h2{margin:0 0 12px;font-size:20px;color:#1d4ed8}h2 span{font-size:14px;color:#64748b;font-weight:500}.lesson{border-top:1px solid #f1f5f9;padding-top:12px;margin-top:12px}.lesson:first-of-type{border-top:0;padding-top:0;margin-top:0}.meta{font-size:12px;font-weight:700;color:#475569;margin-bottom:6px}pre{margin:0;white-space:pre-wrap;font-family:inherit;font-size:14.5px}</style></head><body><div class="wrap"><h1>📚 Конспекти за тиждень</h1><div class="sub">Тиждень: ${escapeHtmlForExport(store.weekKey)} • Зібрано MeetMate</div>${sections}</div></body></html>`;
  }

  function downloadWeeklyNotes(format = 'html') {
    const store = loadWeeklyNotes();
    let content = '', mime = 'text/plain;charset=utf-8', ext = 'txt';
    if (format === 'html') { content = formatWeeklyNotesHtml(store); mime = 'text/html;charset=utf-8'; ext = 'html'; }
    else if (format === 'md') { content = formatWeeklyNotesMarkdown(store); mime = 'text/markdown;charset=utf-8'; ext = 'md'; }
    else { content = formatWeeklyNotesText(store); }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `meetmate_notes_${store.weekKey}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function getUniqueScheduledLessons() {
    const all = [...loadOneTimeLessons(), ...(CONFIG.LESSON_SCHEDULE || [])];
    const seen = new Set();
    const out = [];
    for (const item of all) {
      if (!item || !item.url || !isValidMeetUrl(item.url)) continue;
      const subj = String(item.subject || 'Урок').trim();
      const key = `${subj.toLocaleLowerCase('uk-UA')}|${item.url}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ subject: subj, url: item.url });
    }
    return out;
  }

  async function syncScheduleToCloud(force = false) {
    if (!isCloudMode()) return false;
    const now = NOW();
    if (!force && STATE.lastSchedSyncAt && now - STATE.lastSchedSyncAt < 5 * 60 * 1000) return false;
    STATE.lastSchedSyncAt = now;
    try {
      const all = [...loadOneTimeLessons(), ...(CONFIG.LESSON_SCHEDULE || [])].filter(it => it && it.url && isValidMeetUrl(it.url));
      if (!all.length) return false;
      const lessons = all.slice(0, 80).map(it => ({
        subject: String(it.subject || 'Урок').trim().slice(0, 60),
        url: String(it.url).trim(),
        day: Number(it.day || 0),
        start: String(it.start || ''),
        end: String(it.end || ''),
        week: (it.week === 'A' || it.week === 'B') ? it.week : 'ALL',
        date: String(it.date || '')
      }));
      const res = await cloudPost('/api/syncSchedule', { lessons }, 10000);
      return Boolean(res && res.ok);
    } catch (_) {
      return false;
    }
  }

  function findMatchingLessonsByQuery(rawQuery) {
    const q = String(rawQuery || '').toLocaleLowerCase('uk-UA').replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
    if (!q) return [];
    const aliases = [
      { test: /(матеш|матем|мат\b)/i, targets: ['алгебр', 'геометр', 'матем'] },
      { test: /(алгебр)/i, targets: ['алгебр'] },
      { test: /(геометр)/i, targets: ['геометр'] },
      { test: /(укр\s*(?:літ|лит)|українськ[а-яіїєґ]*\s*літ)/i, targets: ['українська літ', 'укр. літ', 'укр літ'] },
      { test: /(укр\s*(?:яз|мов)|укра[їи]н|мов[аиіу])/i, targets: ['українська мов', 'укр. мов', 'укр мов'], exclude: ['істор'] },
      { test: /(англ|ингл|інгл|english)/i, targets: ['англ', 'english'] },
      { test: /(істор|истор)/i, targets: ['істор'] },
      { test: /(фіз|физ)/i, targets: ['фіз'] },
      { test: /(хім|хим)/i, targets: ['хім'] },
      { test: /(біол|биол)/i, targets: ['біол'] },
      { test: /(геогр)/i, targets: ['геогр'] },
      { test: /(інформ|информ)/i, targets: ['інформ'] },
      { test: /(літер|литер|литр)/i, targets: ['літер'] },
      { test: /(зарубіж|зарубеж)/i, targets: ['зарубіж'] },
      { test: /(фізк|физк)/i, targets: ['фізич', 'фізк'] },
      { test: /(мистец|искус)/i, targets: ['мистец'] },
      { test: /(інжен|технол|труд)/i, targets: ['технол'] },
      { test: /(прав)/i, targets: ['прав'] }
    ];
    let targetStems = [q];
    let excludeStems = [];
    for (const a of aliases) {
      if (a.test.test(q)) {
        targetStems = a.targets;
        excludeStems = a.exclude || [];
        break;
      }
    }
    const lessons = getUniqueScheduledLessons();
    return lessons.filter(l => {
      const s = l.subject.toLocaleLowerCase('uk-UA');
      if (excludeStems.some(ex => s.includes(ex))) return false;
      return targetStems.some(st => s.includes(st)) || s.includes(q);
    });
  }

  async function handleJoinLessonRequest(rawQuery) {
    const q = String(rawQuery || '').trim();
    const hits = q ? findMatchingLessonsByQuery(q) : getUniqueScheduledLessons();
    if (!hits.length) {
      const all = getUniqueScheduledLessons();
      if (!all.length) {
        await sendTelegram('❌ У розкладі поки немає жодного уроку з посиланням Meet.');
        return;
      }
      await sendTelegram(`❓ Не знайшов «${q}» у розкладі. Ось доступні уроки:`, {
        reply_markup: { inline_keyboard: buildJoinKeyboardRows(all) }
      });
      return;
    }
    if (hits.length === 1) {
      const target = hits[0];
      await sendTelegram(`🚀 Підключаюсь до «${target.subject}»…`);
      setStatus(`Відкриваю: ${target.subject}`, 'alert');
      window.location.assign(target.url);
      return;
    }
    await sendTelegram(`🔎 Знайшов кілька варіантів для «${q || 'підключення'}» — обери потрібний:`, {
      reply_markup: { inline_keyboard: buildJoinKeyboardRows(hits) }
    });
  }

  function buildJoinKeyboardRows(lessons) {
    STATE.joinChoices = lessons.slice(0, 16);
    const rows = [];
    for (let i = 0; i < STATE.joinChoices.length; i += 2) {
      const row = [{ text: `🚀 ${STATE.joinChoices[i].subject.slice(0, 24)}`, callback_data: `join_idx:${i}` }];
      if (STATE.joinChoices[i + 1]) {
        row.push({ text: `🚀 ${STATE.joinChoices[i + 1].subject.slice(0, 24)}`, callback_data: `join_idx:${i + 1}` });
      }
      rows.push(row);
    }
    return rows;
  }

  function loadLangPrefs() {
    try {
      const raw = (typeof GM_getValue === 'function') ? GM_getValue('meetmate_lang_prefs', '') : localStorage.getItem('meetmate_lang_prefs');
      if (raw) {
        const p = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return {
          chatLang: p.chatLang === 'ru' ? 'ru' : 'uk',
          cmdLang: p.cmdLang === 'ru' ? 'ru' : (p.cmdLang === 'uk' ? 'uk' : 'both')
        };
      }
    } catch (_) {}
    return { chatLang: 'uk', cmdLang: 'both' };
  }
  function saveLangPrefs(patch) {
    const next = { ...loadLangPrefs(), ...patch };
    try {
      const s = JSON.stringify(next);
      if (typeof GM_setValue === 'function') GM_setValue('meetmate_lang_prefs', s);
      else localStorage.setItem('meetmate_lang_prefs', s);
    } catch (_) {}
    return next;
  }
  function getLangKeyboard() {
    const p = loadLangPrefs();
    const chatLabel = p.chatLang === 'uk' ? '💬 В чат: 🇺🇦 УКР' : '💬 В чат: 🇷🇺 РУС';
    const cmdLabel = p.cmdLang === 'uk' ? '⌨️ Команди: 🇺🇦 УКР' : (p.cmdLang === 'ru' ? '⌨️ Команди: 🇷🇺 РУС' : '⌨️ Команди: 🇺🇦+🇷🇺');
    return {
      inline_keyboard: [[
        { text: chatLabel, callback_data: 'lang_chat_toggle' },
        { text: cmdLabel, callback_data: 'lang_cmd_toggle' }
      ]]
    };
  }
  async function translateIfNeededForChat(text) {
    const p = loadLangPrefs();
    const clean = String(text || '').trim();
    if (!clean) return '';

    const looksRu = /[ыэёъ]/i.test(clean) || /\b(?:у меня|проблемы|привет|спасибо|сейчас|извините|не работает|микрофон|подождите|секунду|хорошо|понял|здесь|тут я)\b/i.test(clean);
    const looksUk = /[іїєґ]/i.test(clean) || /\b(?:у мене|проблеми|привіт|дякую|зараз|вибачте|не працює|мікро|зачекайте|секунду|добре|зрозумів)\b/i.test(clean);
    const needTranslate = (p.chatLang === 'uk' && looksRu) || (p.chatLang === 'ru' && looksUk);
    if (!needTranslate) return clean;
    const targetName = p.chatLang === 'uk' ? 'українську' : 'російську';
    try {
      const tr = await askGemini(`Переклади коротке повідомлення для шкільного чату на ${targetName} мову. Відповідай ЛИШЕ перекладом без лапок і коментарів:\n${clean}`, null, {
        fast: true,
        thinkingLevel: 'low',
        maxOutputTokens: 120,
        timeout: 4500,
        systemInstruction: 'Ти миттєвий перекладач. Повертай ТІЛЬКИ готовий переклад.'
      });
      return tr ? stripOuterQuotes(tr.trim()) : clean;
    } catch (_) {
      return clean;
    }
  }

  async function sendTelegramDocument(format = 'html') {
    const store = loadWeeklyNotes();
    let content = '', mime = 'text/plain;charset=utf-8', ext = 'txt';
    if (format === 'html') { content = formatWeeklyNotesHtml(store); mime = 'text/html;charset=utf-8'; ext = 'html'; }
    else if (format === 'md') { content = formatWeeklyNotesMarkdown(store); mime = 'text/markdown;charset=utf-8'; ext = 'md'; }
    else { content = formatWeeklyNotesText(store); }
    const filename = `meetmate_notes_${store.weekKey}.${ext}`;
    const caption = `📚 Конспекти за тиждень (${store.weekKey})`;

    if (isCloudMode()) {
      try {
        const res = await cloudPost('/api/sendDocument', { filename, content, caption }, 15000);
        return Boolean(res && res.ok);
      } catch (err) {
        console.warn('[MeetMate] Cloud sendDocument:', err);
        return false;
      }
    }
    if (!CONFIG.BOT_TOKEN || !CONFIG.CHAT_ID) return false;
    try {
      const fd = new FormData();
      fd.append('chat_id', String(CONFIG.CHAT_ID));
      fd.append('document', new Blob([content], { type: mime }), filename);
      fd.append('caption', caption);
      const r = await fetch(`https://api.telegram.org/bot${CONFIG.BOT_TOKEN}/sendDocument`, { method: 'POST', body: fd });
      const d = await r.json().catch(() => ({}));
      return Boolean(d.ok);
    } catch (_) { return false; }
  }

  async function maybeSendSundayWeeklyDigest() {
    const now = new Date();

    if (now.getDay() !== 0 || now.getHours() < 19) return;
    const store = loadWeeklyNotes();
    if (store.digestSent) return;
    const hasAny = Object.values(store.subjects || {}).some(arr => Array.isArray(arr) && arr.length > 0);
    if (!hasAny) return;
    store.digestSent = true;
    saveWeeklyNotes(store);
    const text = formatWeeklyNotesText(store);
    const chunkSize = 3700;
    for (let i = 0; i < text.length; i += chunkSize) {
      await sendTelegram(text.slice(i, i + chunkSize));
    }
  }

  function loadOneTimeLessons() {
    try {
      const raw = (typeof GM_getValue === 'function') ? GM_getValue('meetmate_onetime', '') : localStorage.getItem('meetmate_onetime');
      const list = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : [];
      if (!Array.isArray(list)) return [];
      const today = getTodayKey();
      const fresh = list.filter(it => it && it.date && it.date >= today && it.url && it.start);
      if (fresh.length !== list.length) saveOneTimeLessons(fresh);
      return fresh;
    } catch (_) { return []; }
  }
  function saveOneTimeLessons(list) {
    try {
      const s = JSON.stringify(list || []);
      if (typeof GM_setValue === 'function') GM_setValue('meetmate_onetime', s);
      else localStorage.setItem('meetmate_onetime', s);
    } catch (_) {}
  }

  function getUpcomingLesson(now = new Date()) {
    if (!CONFIG.SCHEDULE_ENABLED) return null;
    const day = now.getDay() === 0 ? 7 : now.getDay();
    const weekType = getCurrentWeekType(now);
    const current = now.getHours() * 60 + now.getMinutes();
    return CONFIG.LESSON_SCHEDULE.find(item => {
      if (!lessonMatchesDayAndWeek(item, day, weekType)) return false;
      const start = timeToMinutes(item.start);
      return Number.isFinite(start) && current >= start - CONFIG.OPEN_BEFORE_MINUTES &&
        current < start + CONFIG.OPEN_AFTER_MINUTES;
    }) || null;
  }



  function isSchedulePaused() {
    try {
      const val = window.localStorage ? (localStorage.getItem(CONFIG.PAUSE_STORAGE_KEY) || '') : '';
      if (!val) return false;
      if (val === 'always') return true;
      if (val === `today:${getTodayKey()}`) return true;
      localStorage.removeItem(CONFIG.PAUSE_STORAGE_KEY);
      return false;
    } catch (_) {
      return false;
    }
  }

  function setSchedulePause(mode) {
    try {
      if (!window.localStorage) return;
      if (!mode) {
        localStorage.removeItem(CONFIG.PAUSE_STORAGE_KEY);
      } else if (mode === 'always') {
        localStorage.setItem(CONFIG.PAUSE_STORAGE_KEY, 'always');
      } else {
        localStorage.setItem(CONFIG.PAUSE_STORAGE_KEY, `today:${getTodayKey()}`);
      }
    } catch (_) {}
  }

  function scanMeetChatLinks() {
    if (!CONFIG.MEET_CHAT_LINK_FORWARDER || !isInActiveCall()) return;
    const now = NOW();
    if (now - STATE.lastChatLinkScanAt < 2500) return;
    STATE.lastChatLinkScanAt = now;

    try {
      const chatNodes = [...document.querySelectorAll('[data-message-text], [data-sender-name], [jsname="xySENc"], [aria-label*="Повідомлення" i], [aria-label*="Чат" i], [aria-label*="Chat" i]')];
      if (!chatNodes.length) return;
      const scope = chatNodes;
      const links = new Set();
      for (const node of scope) {
        if (!node || (node.closest && node.closest('#meet-ua-helper-host'))) continue;
        node.querySelectorAll('a[href^="http"]').forEach(a => links.add(a));
      }
      for (const a of links) {
        if (a.closest('#meet-ua-helper-host')) continue;
        const href = String(a.href || '').trim();
        if (!href || /^https:\/\/(?:support\.google\.com|policies\.google\.com|accounts\.google\.com)/i.test(href)) continue;
        if (STATE.seenChatLinks.has(href)) continue;
        STATE.seenChatLinks.add(href);
        const msgBox = a.closest('[data-message-text], [data-sender-name], [role="listitem"]') || a.parentElement;
        const msgText = normalizeText(msgBox ? msgBox.innerText : a.textContent).slice(0, 300);
        sendTelegram(`🔗 Нове посилання в чаті Meet:\n${msgText ? msgText + '\n' : ''}${href}`);
      }
    } catch (_) {}
  }

  function checkLobbyTimeout() {
    if (!CONFIG.AUTO_JOIN || isSchedulePaused() || isInActiveCall() || STATE.lobbyTimeoutHandled) return;
    if (!/^\/[a-z]{3}-[a-z]{4}-[a-z]{3}/i.test(location.pathname)) return;
    const bodyText = normalizeText(document.body ? document.body.innerText : '').toLocaleLowerCase('uk-UA');

    const inLobbyText = /(зачекайте, скоро вас приєднають|попросили приєднатися|asking to join|you'll join the call when someone lets you in|ожидание организатора|скоро вас впустят|подождите, скоро вас подключат)/i.test(bodyText);
    if (!inLobbyText || document.querySelector('[data-participant-id]') || findLeaveButton()) {
      STATE.lobbyEnteredAt = 0;
      return;
    }
    if (!STATE.lobbyEnteredAt) {
      STATE.lobbyEnteredAt = NOW();
      return;
    }
    const limitMs = Math.max(1, Number(CONFIG.LOBBY_TIMEOUT_MIN) || 12) * 60 * 1000;
    if (NOW() - STATE.lobbyEnteredAt >= limitMs) {
      STATE.lobbyTimeoutHandled = true;
      setStatus('Таймаут лобі — повертаюсь на головну Meet', 'alert');
      sendTelegram(`⏳ У лобі Meet вже ${CONFIG.LOBBY_TIMEOUT_MIN} хв без входу — схоже, урок скасували або вчитель не пускає. Повертаюсь на головну Meet.`);
      window.setTimeout(() => {
        window.location.assign('https://meet.google.com/');
      }, 1500);
    }
  }

  const SCHEDULE_HANDLED_STORAGE_KEY = 'meetmate_schedule_handled_keys_v1';

  function getScheduleLessonKey(lesson, now = new Date()) {
    return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${lesson.day}-${lesson.start}`;
  }

  function normalizeMeetingRoomId(url) {
    const raw = String(url || '').toLowerCase();
    const m = raw.match(/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})/);
    if (m) return `meet:${m[1]}`;
    const z = raw.match(/zoom\.us\/(?:j|wc|wc\/join)\/(\d{6,})/);
    if (z) return `zoom:${z[1]}`;
    return raw.split('?')[0].replace(/\/+$/, '');
  }

  function readHandledScheduleKeys() {
    try {
      const raw = (typeof GM_getValue === 'function')
        ? GM_getValue(SCHEDULE_HANDLED_STORAGE_KEY, '[]')
        : localStorage.getItem(SCHEDULE_HANDLED_STORAGE_KEY);
      const arr = Array.isArray(raw) ? raw : JSON.parse(raw || '[]');
      return Array.isArray(arr) ? arr.filter(x => typeof x === 'string') : [];
    } catch (_) {
      return [];
    }
  }

  function hasScheduleLessonBeenHandled(key) {
    if (STATE.scheduleLastOpenKey === key) return true;
    return readHandledScheduleKeys().includes(key);
  }

  function markScheduleLessonHandled(key) {
    if (!key) return;
    STATE.scheduleLastOpenKey = key;
    try {
      const keys = readHandledScheduleKeys();
      if (!keys.includes(key)) {
        keys.push(key);
        const trimmed = keys.slice(-40);
        const serialized = JSON.stringify(trimmed);
        if (typeof GM_setValue === 'function') GM_setValue(SCHEDULE_HANDLED_STORAGE_KEY, serialized);
        try { localStorage.setItem(SCHEDULE_HANDLED_STORAGE_KEY, serialized); } catch (_) {}
      }
    } catch (_) {}
  }

  function maybeOpenScheduledLesson() {
    if (isSchedulePaused()) {
      if (location.pathname === '/' || location.pathname === '') setStatus('⏸ Розклад на паузі', 'waiting');
      return;
    }
    const lesson = getUpcomingLesson();
    if (!lesson) return;
    const key = getScheduleLessonKey(lesson);
    const sameRoom = normalizeMeetingRoomId(location.href) === normalizeMeetingRoomId(lesson.url);
    if (sameRoom) {
      // Already in (or returning from) this lesson — persist so leaving to landing won't re-open it!
      markScheduleLessonHandled(key);
      return;
    }
    if (hasScheduleLessonBeenHandled(key)) return;
    markScheduleLessonHandled(key);
    setStatus(`Відкриваю: ${lesson.subject}`, 'alert');
    window.location.assign(lesson.url);
  }

  function findControlButton(includePattern, excludePattern) {
    return [...document.querySelectorAll('button,[role="button"]')].find(element => {
      if (element.disabled || element.closest('#meet-ua-helper-host')) return false;
      const label = normalizeText([
        element.getAttribute('aria-label') || '',
        element.getAttribute('title') || '',
        element.innerText || ''
      ].join(' ')).toLocaleLowerCase('uk-UA');
      return includePattern.test(label) && !(excludePattern && excludePattern.test(label));
    }) || null;
  }

  const ARROW_OR_SETTINGS_RE = /(?<!\p{L})(?:налаштування|настройки|параметри|параметры|settings|options|menu|меню|додатков|дополнительн|more|arrow|chevron|caret|dropdown|popup|select a|вибрати|выбрать|audio options|video options|фон|фона|фонів|background|ефект|effect|компьютер|комп'ютер|computer|expand|open audio|open video)(?!\p{L})/iu;

  function isRealZoomToggleButton(b) {
    if (!b || b.disabled || b.closest('#meet-ua-helper-host')) return false;
    if (b.closest('[role="menu"], .dropdown-menu, .zmu-paper, .footer-button__menu, [class*="dropdown"], [class*="popover"]')) return false;
    if (b.getAttribute('aria-haspopup') === 'true' || b.getAttribute('aria-haspopup') === 'menu' || b.hasAttribute('aria-expanded')) return false;
    const cls = String(b.className || '').toLowerCase();
    if (/more|arrow|caret|chevron|menu|drop|expand|opt|setting/.test(cls)) return false;
    const lbl = `${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.innerText || ''}`;
    if (ARROW_OR_SETTINGS_RE.test(lbl)) return false;
    const rect = b.getBoundingClientRect ? b.getBoundingClientRect() : null;
    if (rect && rect.width > 0 && rect.width < 38) return false; // skip tiny ^ chevron arrow button!
    return true;
  }

  const OTHER_PARTICIPANT_RE = /(користувача|учасника|participant|для всіх|for everyone|всіх учасників|усіх)/i;

  function isRealMeetToggleButton(b) {
    if (!b || b.disabled || b.closest('#meet-ua-helper-host')) return false;
    if (b.closest('[role="menu"], [role="dialog"], [class*="popover"]')) return false;
    if (b.getAttribute('aria-haspopup') === 'menu' || b.getAttribute('aria-haspopup') === 'true') return false;
    if (b.hasAttribute('aria-expanded') && b.getAttribute('data-is-muted') === null) return false;
    const lbl = normalizeText(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.innerText || ''}`).toLocaleLowerCase('uk-UA');
    if (ARROW_OR_SETTINGS_RE.test(lbl) || OTHER_PARTICIPANT_RE.test(lbl)) return false;
    const rect = b.getBoundingClientRect ? b.getBoundingClientRect() : null;
    if (rect && rect.width > 0 && rect.width < 34) return false; // skip ^ chevron arrow next to mic/cam
    return true;
  }

  function findMeetToggleControl(includePattern) {
    const all = [...document.querySelectorAll('button,[role="button"]')].filter(isRealMeetToggleButton);
    // Prefer canonical Meet bottom-bar buttons that carry data-is-muted
    const withMuted = all.find(el => {
      if (el.getAttribute('data-is-muted') === null) return false;
      const lbl = normalizeText(`${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.innerText || ''}`).toLocaleLowerCase('uk-UA');
      return includePattern.test(lbl);
    });
    if (withMuted) return withMuted;
    return all.find(el => {
      const lbl = normalizeText(`${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${el.innerText || ''}`).toLocaleLowerCase('uk-UA');
      return includePattern.test(lbl);
    }) || null;
  }

  function findMicControlButton() {
    if (IS_ZOOM) {
      const zRoot = document.querySelector('#wc-footer, .footer__btns-container') || document;
      const allBtns = [...zRoot.querySelectorAll('button.join-audio-container__btn, button[class*="join-audio"], button[aria-label], button[title]')];
      const zMic = allBtns.find(b => {
        if (!isRealZoomToggleButton(b)) return false;
        if (b.classList && b.classList.contains('join-audio-container__btn')) return true;
        const lbl = normalizeText(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.innerText || ''}`).toLocaleLowerCase('uk-UA');
        return /(mute my microphone|unmute my microphone|mute my audio|unmute my audio|\bmute\b|\bunmute\b|выключить звук|включить звук|выкл\.? звук|вкл\.? звук|выключить микрофон|включить микрофон|выкл\.? микрофон|вкл\.? микрофон|вимкнути звук|увімкнути звук|вимк\.? звук|увімк\.? звук|вимкнути мікрофон|увімкнути мікрофон|вимк\.? мікрофон|увімк\.? мікрофон)/i.test(lbl);
      });
      return zMic || null;
    }
    return findMeetToggleControl(
      /(turn on microphone|turn off microphone|увімкнути мікрофон|вимкнути мікрофон|увімк\.? мікрофон|вимк\.? мікрофон|включить микрофон|выключить микрофон|отключить микрофон|mute microphone|unmute microphone|ctrl\s*\+\s*d)/i
    );
  }

  function findCameraControlButton() {
    if (IS_ZOOM) {
      const zRoot = document.querySelector('#wc-footer, .footer__btns-container') || document;
      const allBtns = [...zRoot.querySelectorAll('button.send-video-container__btn, button[class*="send-video"], button[aria-label], button[title]')];
      const zCam = allBtns.find(b => {
        if (!isRealZoomToggleButton(b)) return false;
        if (b.classList && b.classList.contains('send-video-container__btn')) return true;
        const lbl = normalizeText(`${b.getAttribute('aria-label') || ''} ${b.getAttribute('title') || ''} ${b.innerText || ''}`).toLocaleLowerCase('uk-UA');
        return /(start my video|stop my video|start video|stop video|остановить видео|включить видео|выключить видео|выкл\.? видео|вкл\.? видео|зупинити відео|увімкнути відео|вимкнути відео|вимк\.? відео|увімк\.? відео)/i.test(lbl);
      });
      return zCam || null;
    }
    return findMeetToggleControl(
      /(turn on camera|turn off camera|увімкнути камеру|вимкнути камеру|увімк\.? камеру|вимк\.? камеру|включить камеру|выключить камеру|отключить камеру|turn on video|turn off video|ctrl\s*\+\s*e)/i
    );
  }

  function isControlButtonOn(btn, turnOffPattern) {
    if (!btn) return null;
    if (btn.getAttribute('data-is-muted') === 'false') return true;
    if (btn.getAttribute('data-is-muted') === 'true') return false;
    const label = normalizeText(`${btn.getAttribute('aria-label') || ''} ${btn.getAttribute('title') || ''} ${btn.innerText || ''}`).toLocaleLowerCase('uk-UA');
    if (/\bunmute\b|увімкнути|увімк\.|включить|вкл\.|start my video|start video|turn on/i.test(label)) return false;
    if (/\bstop my video\b|\bstop video\b|зупинити відео|остановить видео|выкл\.|вимк\./i.test(label)) return true;
    if (turnOffPattern.test(label)) return true;
    return false;
  }

  function syncQuickIslandButtons() {
    if (!STATE.quickIslandOpen) return;
    if (STATE.quickCamBtn) {
      const camBtn = findCameraControlButton();
      const camOn = isControlButtonOn(camBtn, /(вимкнути|turn off|выключить)/i);
      STATE.quickCamBtn.textContent = camOn === null ? 'Камера' : (camOn ? 'Камера: ВКЛ' : 'Камера: ВИМК');
      STATE.quickCamBtn.classList.toggle('on', camOn === true);
      STATE.quickCamBtn.classList.toggle('off', camOn === false);
    }
    if (STATE.quickMicBtn) {
      const micBtn = findMicControlButton();
      const micOn = isControlButtonOn(micBtn, /(вимкнути|turn off|выключить|mute)/i);
      STATE.quickMicBtn.textContent = micOn === null ? 'Мікрофон' : (micOn ? 'Мікрофон: ВКЛ' : 'Мікрофон: ВИМК');
      STATE.quickMicBtn.classList.toggle('on', micOn === true);
      STATE.quickMicBtn.classList.toggle('off', micOn === false);
    }
  }

  function findButtonByLabel(pattern) {
    return [...document.querySelectorAll('button,[role="button"]')].find(element => {
      if (element.closest('#meet-ua-helper-host')) return false;
      const label = normalizeText([
        element.getAttribute('aria-label') || '',
        element.getAttribute('title') || '',
        element.innerText || ''
      ].join(' ')).toLocaleLowerCase('uk-UA');
      return pattern.test(label) && !element.disabled;
    }) || null;
  }

  function ensureMicAndCameraOff(forceBoth = false) {
    let clicked = false;
    if (forceBoth || CONFIG.AUTO_MUTE_MIC_BEFORE_JOIN) {
      const micBtn = findMicControlButton();
      const micOn = micBtn ? isControlButtonOn(micBtn, /(вимкнути|turn off|выключить|отключить|mute)/i) : false;
      if (micBtn && micOn) {
        micBtn.click();
        clicked = true;
      }
    }
    if (forceBoth || CONFIG.AUTO_TURN_CAMERA_OFF_BEFORE_JOIN) {
      const camBtn = findCameraControlButton();
      const camOn = camBtn ? isControlButtonOn(camBtn, /(вимкнути|turn off|выключить|отключить)/i) : false;
      if (camBtn && camOn) {
        camBtn.click();
        clicked = true;
      }
    }
    return clicked;
  }

  function ensureParticipantName() {
    const fields = [...document.querySelectorAll('input,textarea,[contenteditable="true"]')];
    const field = fields.find(element => {
      const label = normalizeText(`${element.getAttribute('aria-label') || ''} ${element.getAttribute('placeholder') || ''}`).toLocaleLowerCase('uk-UA');
      return /(your name|ім.?я|ваше имя|name)/i.test(label) && !element.disabled;
    });
    if (!field) return;
    const current = normalizeText(field.value || field.textContent || '');
    if (current === CONFIG.PARTICIPANT_NAME) return;
    field.focus();
    if (field.isContentEditable) {
      field.textContent = CONFIG.PARTICIPANT_NAME;
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: CONFIG.PARTICIPANT_NAME }));
    } else {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set;
      if (setter) setter.call(field, CONFIG.PARTICIPANT_NAME);
      else field.value = CONFIG.PARTICIPANT_NAME;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function maybeJoinMeeting() {
    if (!CONFIG.AUTO_JOIN || STATE.joinedForCurrentPage || isSchedulePaused()) return;
    if (isInActiveCall()) {
      STATE.joinedForCurrentPage = true;
      if (!STATE._postJoinMuteDone) {
        STATE._postJoinMuteDone = true;
        setTimeout(() => { try { ensureMicAndCameraOff(); } catch (_) {} }, 900);
        setTimeout(() => { try { ensureMicAndCameraOff(); } catch (_) {} }, 2200);
      }
      return;
    }
    const now = NOW();
    if (now - STATE.prejoinAttemptAt < 750) return;
    STATE.prejoinAttemptAt = now;

    ensureParticipantName();
    if (ensureMicAndCameraOff()) {
      STATE.muteCheckTicks = (STATE.muteCheckTicks || 0) + 1;
      setStatus('Вимикаю мікрофон і камеру…', 'waiting');
      return;
    }
    const camNow = findCameraControlButton();
    const camStillOn = camNow ? isControlButtonOn(camNow, /(вимкнути|turn off|выключить|отключить)/i) : false;
    if (CONFIG.AUTO_TURN_CAMERA_OFF_BEFORE_JOIN && camStillOn && (STATE.muteCheckTicks || 0) < 5) {
      STATE.muteCheckTicks = (STATE.muteCheckTicks || 0) + 1;
      return;
    }

    let target = null;
    if (IS_ZOOM) {
      // On us04web.zoom.us/j/... always prefer "Join from browser" instead of "Launch Desktop App"
      const zoomCandidates = [...document.querySelectorAll('a, button, [role="button"]')].filter(el => !el.closest('#meet-ua-helper-host'));
      target = zoomCandidates.find(el => {
        const t = normalizeText(`${el.getAttribute('aria-label') || ''} ${el.innerText || ''}`).toLocaleLowerCase('uk-UA');
        return /(присоединиться\s+в\s+браузере|приєднатися\s+в\s+браузері|приєднатися\s+через\s+браузер|join\s+from\s+(?:your\s+)?browser|join\s+via\s+browser)/i.test(t);
      }) || zoomCandidates.find(el => {
        const t = normalizeText(`${el.getAttribute('aria-label') || ''} ${el.innerText || ''}`).toLocaleLowerCase('uk-UA');
        if (/(через\s+приложение|через\s+додаток|launch\s+meeting|desktop\s+app|установи|загрузит)/i.test(t)) return false;
        return /^(присоединиться|приєднатися|join|войти)$/i.test(t);
      });
    } else {
      target = findButtonByLabel(/join now|ask to join|приєднатися|долучитися|войти|присоединиться|попросити приєднатися/i);
    }
    if (target) {
      target.click();
      STATE.joinedForCurrentPage = true;
      setStatus(IS_ZOOM ? 'Входжу в Zoom через браузер…' : 'Надсилаю запит на вхід у Meet…', 'active');
    }
  }

  function isZoomOuterShellWithIframe() {
    if (!IS_ZOOM || window.self !== window.top) return false;
    return Boolean(document.querySelector('iframe#webclient, iframe[name="webclient"], iframe[src*="/wc/"]'));
  }

  function hideMeetMateInOuterZoomShell() {
    const host = document.getElementById('meet-ua-helper-host');
    if (host) host.style.display = 'none';
    for (const id of ['meetmate-corner-img', 'meetmate-corner-anim', 'meetmate-chip-pet', 'meetmate-masya-pet', 'meetmate-hotkeys-overlay']) {
      const el = document.getElementById(id);
      if (el) el.style.display = 'none';
    }
  }

  function discoverMeetElements() {
    if (isZoomOuterShellWithIframe()) {
      hideMeetMateInOuterZoomShell();
      return;
    }
    if (!STATE.panel) buildPanel();
    void syncScheduleToCloud(false);
    void syncSkippedLessonsFromCloud();
    updateQuietModeState();
    maybeOpenScheduledLesson();

    const recDialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')];
    for (const dlg of recDialogs) {
      const dTxt = (dlg.innerText || '').toLocaleLowerCase('uk-UA');
      if (/(записывается|записується|being recorded)/i.test(dTxt)) {
        const okBtn = [...dlg.querySelectorAll('button')].find(b => /^(присоединиться|приєднатися|join|ок|ok|зрозуміло|понятно)$/i.test((b.innerText || '').trim()));
        if (okBtn) okBtn.click();
      }
      if (IS_ZOOM && /(язык\s+субтитров|мова\s+субтитрів|caption\s+language|speaking\s+language)/i.test(dTxt)) {
        const saveBtn = [...dlg.querySelectorAll('button')].find(b => /^(сохранить|зберегти|save|ok|ок|применить|застосувати)$/i.test((b.innerText || '').trim()));
        if (saveBtn) {
          saveBtn.click();
          STATE.captionsConfirmedOn = true;
          setStatus('Субтитри Zoom увімкнено — очікую мовлення', 'active');
        }
      }
    }

    if (!isInActiveCall()) {
      STATE._postJoinMuteDone = false;
      STATE.captionsAttemptCount = 0;
      maybeJoinMeeting();
      checkLobbyTimeout();
      pollTelegramCommands();
      return;
    }
    STATE.lobbyEnteredAt = 0;
    STATE.lobbyTimeoutHandled = false;

    if (!STATE._postJoinMuteDone && (CONFIG.AUTO_MUTE_MIC_BEFORE_JOIN || CONFIG.AUTO_TURN_CAMERA_OFF_BEFORE_JOIN)) {
      STATE._postJoinMuteDone = true;
      try { ensureMicAndCameraOff(); } catch (_) {}
      for (const delay of [800, 2000, 3500, 5500, 8000]) {
        setTimeout(() => { try { ensureMicAndCameraOff(); } catch (_) {} }, delay);
      }
    }

    maybeEnableCaptions();
    runSelfCheckIfNeeded();
    saveTranscriptBackup(false);
    void maybeSendSundayWeeklyDigest();
    checkAutoLeave();
    pollTelegramCommands();
    syncQuickIslandButtons();
    maybeCaptureSlideForSummary();
    scanMeetChatLinks();
    checkSilenceAndDisconnect();

    if (STATE.captionsRoot && STATE.lastCaptionAt && (NOW() - STATE.lastCaptionAt > 30000)) {
      const freshRoot = findCaptionsRoot();
      if (freshRoot && freshRoot !== STATE.captionsRoot) {
        STATE.captionsRoot = null;
        if (STATE.captionsObserver) STATE.captionsObserver.disconnect();
        STATE.captionsObserver = null;
      }
    }

    const root = findCaptionsRoot();
    if (root) {
      attachCaptionObserver(root);
      readCaptionSnapshot(root);
    } else if (!STATE.captionsRoot && !STATE.captionsEnableBusy) {
      setStatus(IS_ZOOM ? 'Zoom: субтитри не знайдено (перевір CC або дозвіл організатора)' : 'Субтитри не знайдено — увімкни їх у Meet', 'waiting');
    }
  }

  function buildWhisperPromptHint() {
    const parts = ['Онлайн-урок (Google Meet / Zoom).'];
    if (CONFIG.PARTICIPANT_NAME) parts.push(`Учень: ${CONFIG.PARTICIPANT_NAME}.`);
    const trigs = Array.isArray(CONFIG.NAME_TRIGGERS) ? CONFIG.NAME_TRIGGERS.filter(Boolean).slice(0, 6) : [];
    if (trigs.length) parts.push(`Ім’я/прізвище: ${trigs.join(', ')}.`);
    parts.push('Терміни: контрольна, самостійна, перекличка, тест, домашнє завдання.');
    return parts.join(' ').slice(0, 380);
  }

  function isWhisperHallucination(text) {
    const t = normalizeText(text || '').toLocaleLowerCase('uk-UA');
    if (!t || t.length < 2) return true;
    if (/^[.\s,!?…-]+$/.test(t)) return true;
    return /^(?:дякую за перегляд|субтитри зроблено|редактор субтитрів|підписуйтесь на канал|продолжение следует|спасибо за просмотр|подпишитесь на канал|редактор субтитров|субтитры создавал|thank you for watching|thanks for watching|subscribe to)/i.test(t);
  }

  function updateWhisperBtnUi(phase = '') {
    const btn = STATE.whisperBtn || document.getElementById('mm-whisper-btn');
    if (!btn) return;
    btn.style.display = CONFIG.PC_MODE ? '' : 'none';
    if (!STATE.whisperActive) {
      btn.textContent = '🎙 Слухати';
      btn.classList.remove('on');
      return;
    }
    btn.classList.add('on');
    if (phase === 'speech') btn.textContent = '🔴 Чути мову…';
    else if (phase === 'sending') btn.textContent = '⏳ Розпізнаю…';
    else btn.textContent = '🟢 Слухаю (тиша)';
  }

  function stopWhisperTabListener(silent = false) {
    STATE.whisperActive = false;
    STATE.whisperPhase = '';
    if (STATE.whisperVadTimer) {
      window.clearInterval(STATE.whisperVadTimer);
      STATE.whisperVadTimer = null;
    }
    if (STATE.whisperTimer) {
      window.clearInterval(STATE.whisperTimer);
      STATE.whisperTimer = null;
    }
    try {
      if (STATE.whisperRecorder && STATE.whisperRecorder.state !== 'inactive') {
        STATE.whisperRecorder.stop();
      }
    } catch (_) {}
    STATE.whisperRecorder = null;
    if (STATE.whisperAudioCtx) {
      try { void STATE.whisperAudioCtx.close(); } catch (_) {}
      STATE.whisperAudioCtx = null;
    }
    STATE.whisperAnalyser = null;
    if (STATE.whisperStream) {
      try { STATE.whisperStream.getTracks().forEach(t => t.stop()); } catch (_) {}
      STATE.whisperStream = null;
    }
    updateWhisperBtnUi('');
    if (!silent) {
      const sent = STATE.whisperSentCount || 0;
      const skip = STATE.whisperSkippedSilence || 0;
      setStatus(`Whisper зупинено (фрази: ${sent}, тиші пропущено: ${skip})`, 'waiting');
    }
  }

  async function sendWhisperChunk(blob, durationMs = 0) {
    if (!blob || blob.size < 3500 || durationMs < 400) return;
    if (!CONFIG.CLOUD_URL || !CONFIG.CLOUD_TOKEN) return;
    STATE.whisperSentCount = (STATE.whisperSentCount || 0) + 1;
    updateWhisperBtnUi('sending');
    try {
      const form = new FormData();
      form.append('file', blob, 'chunk.webm');
      form.append('language', 'uk');
      form.append('prompt', buildWhisperPromptHint());
      const res = await fetch(`${CONFIG.CLOUD_URL.replace(/\/+$/, '')}/api/transcribe`, {
        method: 'POST',
        headers: { 'X-MeetMate-Token': CONFIG.CLOUD_TOKEN },
        body: form,
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => ({}));
      const txt = normalizeText(data.text || '');
      if (isWhisperHallucination(txt)) return;
      STATE.lastCaptionAt = NOW();
      addCaptionLine(txt);
    } catch (_) {
    } finally {
      if (STATE.whisperActive) updateWhisperBtnUi('idle');
    }
  }

  async function startWhisperTabListener() {
    if (!CONFIG.CLOUD_URL || !CONFIG.CLOUD_TOKEN) {
      setStatus('Спочатку прив’яжи Telegram-бот (код у Налаштуваннях)', 'error');
      return;
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getDisplayMedia !== 'function') {
      setStatus('Захоплення звуку вкладки не підтримується на цьому пристрої', 'error');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      });
      const audioTracks = stream.getAudioTracks();
      if (!audioTracks.length) {
        stream.getTracks().forEach(t => t.stop());
        setStatus('⚠️ Постав галочку «Поділитися звуком вкладки»!', 'alert');
        return;
      }
      stream.getVideoTracks().forEach(t => t.stop());
      const audioOnlyStream = new MediaStream(audioTracks);
      STATE.whisperStream = audioOnlyStream;
      STATE.whisperActive = true;
      STATE.whisperSentCount = 0;
      STATE.whisperSkippedSilence = 0;
      updateWhisperBtnUi('idle');
      setStatus('🎙 Розумний Whisper (VAD): пропускає тишу, не ріже слова…', 'active');

      audioTracks[0].addEventListener('ended', () => {
        const wasActive = Boolean(STATE.whisperActive);
        stopWhisperTabListener();
        if (wasActive && isInActiveCall()) {
          const msg = CONFIG.APP_LANG === 'ru'
            ? '⚠️ Захват звука (Whisper) оборвался — поток вкладки пропал. Переключился обратно на субтитры.'
            : '⚠️ Захоплення звуку (Whisper) обірвалося — потік вкладки зник. Перемкнувся назад на субтитри.';
          setStatus(msg, 'alert');
          try { if (typeof sendTelegram === 'function') void sendTelegram(msg); } catch (_) {}
        }
      }, { once: true });

      const mimePref = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus'].find(
        m => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)
      ) || '';

      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      const audioCtx = new AudioCtx();
      const source = audioCtx.createMediaStreamSource(audioOnlyStream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      STATE.whisperAudioCtx = audioCtx;
      STATE.whisperAnalyser = analyser;
      const pcmBuf = new Float32Array(analyser.fftSize);

      const _vadTheme = loadUiTheme();
      const SPEECH_RMS_THRESHOLD = Math.max(0.005, Math.min(0.045, Number(_vadTheme.vadThreshold) || 0.015));
      const SILENCE_SPLIT_MS = Math.max(300, Math.min(1500, Number(_vadTheme.vadSilenceMs) || 650));
      const MIN_SPEECH_MS = 450;
      const MAX_SEGMENT_MS = Math.max(6, Math.min(20, Number(_vadTheme.vadMaxChunkSec) || 12)) * 1000;

      let recording = false;
      let segStartAt = 0;
      let lastVoiceAt = 0;
      let sawVoice = false;
      let chunks = [];

      const finishSegment = (shouldSend) => {
        const rec = STATE.whisperRecorder;
        if (!rec || rec.state === 'inactive') {
          recording = false;
          return;
        }
        const dur = NOW() - segStartAt;
        rec.onstop = () => {
          const blob = new Blob(chunks, { type: mimePref || 'audio/webm' });
          chunks = [];
          if (shouldSend && sawVoice && dur >= MIN_SPEECH_MS) {
            void sendWhisperChunk(blob, dur);
          } else {
            STATE.whisperSkippedSilence = (STATE.whisperSkippedSilence || 0) + 1;
            if (STATE.whisperActive) updateWhisperBtnUi('idle');
          }
        };
        recording = false;
        sawVoice = false;
        try { rec.stop(); } catch (_) {}
      };

      const startSegment = () => {
        if (!STATE.whisperActive || !STATE.whisperStream || recording) return;
        let rec;
        try {
          rec = mimePref
            ? new MediaRecorder(STATE.whisperStream, { mimeType: mimePref })
            : new MediaRecorder(STATE.whisperStream);
        } catch (_) {
          stopWhisperTabListener();
          return;
        }
        chunks = [];
        STATE.whisperRecorder = rec;
        rec.ondataavailable = ev => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
        segStartAt = NOW();
        lastVoiceAt = segStartAt;
        sawVoice = true;
        recording = true;
        updateWhisperBtnUi('speech');
        rec.start(250);
      };

      STATE.whisperVadTimer = window.setInterval(() => {
        if (!STATE.whisperActive || !STATE.whisperAnalyser) return;
        STATE.whisperAnalyser.getFloatTimeDomainData(pcmBuf);
        let sumSq = 0;
        for (let i = 0; i < pcmBuf.length; i++) sumSq += pcmBuf[i] * pcmBuf[i];
        const rms = Math.sqrt(sumSq / pcmBuf.length);
        const now = NOW();

        if (rms >= SPEECH_RMS_THRESHOLD) {
          lastVoiceAt = now;
          if (!recording) {
            startSegment();
          } else if (now - segStartAt >= MAX_SEGMENT_MS) {
            finishSegment(true);
            startSegment();
          }
        } else if (recording) {
          if (now - lastVoiceAt >= SILENCE_SPLIT_MS) {
            finishSegment(now - segStartAt >= MIN_SPEECH_MS);
          }
        }
      }, 100);
    } catch (_) {
      STATE.whisperActive = false;
      updateWhisperBtnUi('');
      setStatus('Whisper скасовано або немає доступу', 'waiting');
    }
  }

  // =========================================================================
  // v4.0.0: Reactive Chip Pet + Boss Game 2048 + Secret Cheat Sheet
  // (100% Trusted Types safe — zero .innerHTML, shared via GM_setValue!)
  // =========================================================================
  function createChipPetSvg(mood, screenOff = false) {
    const NS = 'http://www.w3.org/2000/svg';
    const mk = (tag, attrs = {}) => {
      const n = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
      return n;
    };
    const svg = mk('svg', { viewBox: '0 0 80 80', width: '100%', height: '100%', style: 'display:block;overflow:visible;' });
    // Subtle copper pins
    for (let i = 0; i < 4; i++) {
      const p = 24 + i * 10;
      svg.append(
        mk('rect', { x: p, y: 8, width: 4, height: 8, rx: 1, fill: '#b47b4e' }),
        mk('rect', { x: p, y: 60, width: 4, height: 8, rx: 1, fill: '#b47b4e' }),
        mk('rect', { x: 8, y: p, width: 8, height: 4, rx: 1, fill: '#b47b4e' }),
        mk('rect', { x: 64, y: p, width: 8, height: 4, rx: 1, fill: '#b47b4e' })
      );
    }
    const borderCol = screenOff ? '#1e293b' : (mood === 'panic' ? '#f43f5e' : (mood === 'alert' ? '#f59e0b' : (mood === 'ok' ? '#10b981' : (mood === 'talk' ? '#38bdf8' : '#22d3ee'))));
    const screenFill = screenOff ? '#060c14' : '#0b1929';
    svg.append(
      mk('rect', { x: 15, y: 15, width: 50, height: 46, rx: 8, fill: '#0e7490', stroke: '#0f172a', 'stroke-width': 2.5 }),
      mk('rect', { x: 22, y: 22, width: 36, height: 32, rx: 5, fill: screenFill, stroke: borderCol, 'stroke-width': 1.8 })
    );
    if (screenOff) {
      // Genuine display-off blink frame!
      svg.append(mk('line', { x1: 28, y1: 38, x2: 52, y2: 38, stroke: '#1e3a5f', 'stroke-width': 1.4, 'stroke-linecap': 'round' }));
      return svg;
    }
    if (mood === 'sleep') {
      svg.append(
        mk('path', { d: 'M29 36 L36 36 M44 36 L51 36', stroke: '#67e8f9', 'stroke-width': 2.5, 'stroke-linecap': 'round' }),
        mk('path', { d: 'M36 44 L44 44', stroke: '#67e8f9', 'stroke-width': 2, 'stroke-linecap': 'round' })
      );
      const z = mk('text', { x: 58, y: 14, fill: '#93c5fd', 'font-size': 12, 'font-weight': 800, 'font-family': 'monospace' });
      z.textContent = 'zZ';
      svg.appendChild(z);
    } else if (mood === 'panic') {
      svg.append(
        mk('circle', { cx: 33, cy: 35, r: 4.5, fill: '#fda4af' }),
        mk('circle', { cx: 47, cy: 35, r: 4.5, fill: '#fda4af' }),
        mk('circle', { cx: 33, cy: 35, r: 2, fill: '#0b1929' }),
        mk('circle', { cx: 47, cy: 35, r: 2, fill: '#0b1929' }),
        mk('rect', { x: 34, y: 44, width: 12, height: 6, rx: 3, fill: '#fda4af' })
      );
      const bang = mk('text', { x: 60, y: 16, fill: '#fb7185', 'font-size': 18, 'font-weight': 900, 'font-family': 'sans-serif' });
      bang.textContent = '!';
      svg.appendChild(bang);
    } else if (mood === 'alert') {
      svg.append(
        mk('path', { d: 'M28 32 L37 35 M52 32 L43 35', stroke: '#fbbf24', 'stroke-width': 2.5, 'stroke-linecap': 'round' }),
        mk('rect', { x: 30, y: 36, width: 6, height: 4, rx: 1, fill: '#fde68a' }),
        mk('rect', { x: 44, y: 36, width: 6, height: 4, rx: 1, fill: '#fde68a' }),
        mk('path', { d: 'M35 46 L45 45', stroke: '#fde68a', 'stroke-width': 2, 'stroke-linecap': 'round' })
      );
      const q = mk('text', { x: 60, y: 16, fill: '#fbbf24', 'font-size': 15, 'font-weight': 900, 'font-family': 'sans-serif' });
      q.textContent = '?';
      svg.appendChild(q);
    } else if (mood === 'ok') {
      svg.append(
        mk('path', { d: 'M30 38 L37 45 L51 30', stroke: '#34d399', 'stroke-width': 3.5, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' })
      );
    } else if (mood === 'talk' || mood === 'listen') {
      const col = mood === 'talk' ? '#38bdf8' : '#a78bfa';
      const bars = mood === 'talk' ? [12, 20, 14, 22, 10] : [8, 16, 10, 18, 8];
      bars.forEach((h, i) => {
        svg.append(mk('rect', { x: 27 + i * 5.8, y: 38 - h / 2, width: 3.6, height: h, rx: 1.5, fill: col }));
      });
    } else {
      // chill
      svg.append(
        mk('rect', { x: 30, y: 33, width: 5, height: 5, rx: 1.5, fill: '#22d3ee' }),
        mk('rect', { x: 45, y: 33, width: 5, height: 5, rx: 1.5, fill: '#22d3ee' }),
        mk('path', { d: 'M33 44 Q40 49 47 44', stroke: '#22d3ee', 'stroke-width': 2.3, 'stroke-linecap': 'round', fill: 'none' })
      );
    }
    return svg;
  }

  function setChipPetMood(mood, tempMs = 0, reactionKey = '') {
    const t = loadUiTheme();
    if (reactionKey) {
      const rx = { captions: true, name: true, keyword: true, game: true, settings: true, tg: true, ...(t.chipReactions || {}) };
      if (rx[reactionKey] === false) return;
    }
    STATE._chipMood = mood;
    if (tempMs > 0) STATE._chipMoodUntil = NOW() + tempMs;
    else if (mood === 'chill' || mood === 'sleep') STATE._chipMoodUntil = 0;
    try { applyChipPet(t); } catch (_) {}
    try {
      if (typeof setMasyaMood === 'function') {
        if (mood === 'panic' || mood === 'alert') setMasyaMood('alert', tempMs || 10000);
        else if (mood === 'ok') setMasyaMood('happy', tempMs || 2800);
        else if (mood === 'sleep') setMasyaMood('sleep', 0);
        else if (mood === 'error') setMasyaMood('error', tempMs || 6000);
      }
    } catch (_) {}
  }

  function applyChipPet(t = loadUiTheme()) {
    const existing = document.getElementById('meetmate-chip-pet');
    if (!t || !t.chipPetEnabled) {
      if (existing) existing.remove();
      if (STATE._chipBlinkTimer) { clearInterval(STATE._chipBlinkTimer); STATE._chipBlinkTimer = null; }
      return;
    }
    let el = existing;
    if (!el) {
      el = document.createElement('div');
      el.id = 'meetmate-chip-pet';
      el.setAttribute('aria-hidden', 'true');
      document.body.appendChild(el);
    }
    const sz = Math.max(56, Math.min(160, Number(t.chipPetSize) || 88));
    const corner = t.chipPetCorner || 'tl';
    const posCss = corner === 'tr' ? 'top:16px;right:16px;' : (corner === 'bl' ? 'bottom:16px;left:16px;' : 'top:16px;left:16px;');
    const now = NOW();
    let mood = STATE._chipMood || 'chill';
    if (STATE._chipMoodUntil && now > STATE._chipMoodUntil) {
      mood = 'chill'; STATE._chipMood = 'chill'; STATE._chipMoodUntil = 0;
    } else if (!STATE._chipMoodUntil && STATE.lastCaptionAt && (now - STATE.lastCaptionAt > 90000)) {
      mood = 'sleep';
    }
    const shake = (mood === 'panic' && t.chipPetShake !== false) ? 'translateX(3px)' : 'none';
    el.style.cssText = `position:fixed;${posCss}width:${sz}px;height:${sz}px;z-index:2147483641;pointer-events:none;user-select:none;filter:drop-shadow(0 4px 10px rgba(0,0,0,0.45));transform:${shake};transition:transform .12s ease;`;
    if (el.dataset.mood !== mood) {
      el.dataset.mood = mood;
      el.replaceChildren(createChipPetSvg(mood, false));
    }
    if (STATE._chipBlinkTimer) { clearInterval(STATE._chipBlinkTimer); STATE._chipBlinkTimer = null; }
    if (t.chipPetBlink !== false) {
      const ivMs = Math.max(2000, Math.min(7000, (Number(t.chipPetBlinkSec) || 3.5) * 1000));
      STATE._chipBlinkTimer = setInterval(() => {
        const curT = loadUiTheme();
        const node = document.getElementById('meetmate-chip-pet');
        if (!node || !curT.chipPetEnabled || curT.chipPetBlink === false) return;
        if (typeof node.animate === 'function') {
          node.animate(
            [{ opacity: 1 }, { opacity: 0.42 }, { opacity: 1 }],
            { duration: 220, easing: 'ease-in-out' }
          );
        }
      }, ivMs);
    }
  }

  function makeFloatingDraggable(win, handle) {
    let dragging = false, sx = 0, sy = 0, ox = 0, oy = 0;
    handle.style.cursor = 'move';
    handle.style.touchAction = 'none';
    const onMove = e => {
      if (!dragging) return;
      if (e.cancelable) e.preventDefault();
      const nx = Math.max(4, Math.min(window.innerWidth - 60, ox + (e.clientX - sx)));
      const ny = Math.max(4, Math.min(window.innerHeight - 40, oy + (e.clientY - sy)));
      win.style.left = `${nx}px`;
      win.style.top = `${ny}px`;
    };
    const onUp = () => {
      dragging = false;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    handle.addEventListener('pointerdown', e => {
      if (e.target && e.target.tagName === 'BUTTON') return;
      if (e.cancelable) e.preventDefault();
      dragging = true;
      const r = win.getBoundingClientRect();
      sx = e.clientX; sy = e.clientY; ox = r.left; oy = r.top;
      win.style.bottom = 'auto'; win.style.right = 'auto';
      win.style.left = `${ox}px`; win.style.top = `${oy}px`;
      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    });
  }

  function hideBossOverlaysInstant() {
    const t = loadUiTheme();
    if (t.gameAutoHideOnCall === false) return;
    const g = document.getElementById('meetmate-boss-game');
    if (g && g.style.display !== 'none') {
      g.style.display = 'none';
      const pill = document.getElementById('meetmate-game-pill');
      if (pill) pill.style.display = 'flex';
    }
    const pk = document.getElementById('meetmate-games-picker');
    if (pk) pk.style.display = 'none';
  }

  function ensureGameMiniPill() {
    let pill = document.getElementById('meetmate-game-pill');
    if (pill) return pill;
    pill = document.createElement('button');
    pill.id = 'meetmate-game-pill';
    pill.type = 'button';
    pill.textContent = '🎮';
    pill.title = 'Розгорнути гру';
    pill.style.cssText = 'display:none;position:fixed;bottom:14px;left:14px;width:36px;height:36px;border-radius:99px;border:1px solid rgba(56,189,248,0.6);background:rgba(15,23,42,0.88);color:#7dd3fc;font-size:16px;align-items:center;justify-content:center;cursor:pointer;z-index:2147483646;box-shadow:0 4px 14px rgba(0,0,0,0.45);';
    pill.addEventListener('click', () => {
      const g = document.getElementById('meetmate-boss-game');
      if (g) g.style.display = 'flex';
      pill.style.display = 'none';
    });
    document.body.appendChild(pill);
    return pill;
  }

  function toggleGamesPicker() {
    let pk = document.getElementById('meetmate-games-picker');
    if (pk) {
      pk.style.display = pk.style.display === 'none' ? 'flex' : 'none';
      return;
    }
    pk = document.createElement('div');
    pk.id = 'meetmate-games-picker';
    // Position cleanly to the LEFT of Пульт so it NEVER overlaps!
    let leftPx = Math.max(12, window.innerWidth - 430);
    let topPx = Math.max(60, window.innerHeight - 360);
    try {
      const qi = STATE.panel && STATE.panel.shadowRoot ? STATE.panel.shadowRoot.querySelector('.quick-island') : null;
      if (qi) {
        const r = qi.getBoundingClientRect();
        if (r.width > 0) {
          leftPx = Math.max(10, r.left - 224);
          topPx = Math.max(16, Math.min(window.innerHeight - 280, r.top));
        }
      }
    } catch (_) {}
    pk.style.cssText = `position:fixed;left:${leftPx}px;top:${topPx}px;width:214px;padding:10px;border-radius:12px;background:rgba(15,23,42,0.95);border:1px solid rgba(56,189,248,0.5);box-shadow:0 12px 32px rgba(0,0,0,0.6);color:#f8fafc;z-index:2147483647;display:flex;flex-direction:column;gap:6px;font-family:system-ui,sans-serif;`;
    const hdr = document.createElement('div');
    hdr.style.cssText = 'display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:800;color:#7dd3fc;';
    hdr.appendChild(Object.assign(document.createElement('span'), { textContent: '⠿ Обери гру' }));
    const cls = document.createElement('button');
    cls.type = 'button'; cls.textContent = '✕';
    cls.style.cssText = 'border:none;background:rgba(244,63,94,0.22);color:#fecdd3;border-radius:6px;width:22px;height:22px;cursor:pointer;font-weight:800;';
    cls.addEventListener('click', () => { pk.style.display = 'none'; });
    hdr.appendChild(cls);
    pk.appendChild(hdr);
    makeFloatingDraggable(pk, hdr);

    const enabled = { g2048: true, snake: true, ttt: true, pong: true, mines: true, react: true, ...(loadUiTheme().enabledGames || {}) };
    const list = [
      ['g2048', '🎮 2048'],
      ['snake', '🐍 Змійка (Nokia)'],
      ['ttt', '❌⭕ Хрестики-нулики (HARD)'],
      ['pong', '🏓 Пінг-Понг'],
      ['mines', '💣 Сапер (7×7)'],
      ['react', '⚡ Реакція (мс)']
    ].filter(([k]) => enabled[k] !== false);

    if (!list.length) {
      const empty = document.createElement('div');
      empty.textContent = 'Увімкни ігри в Просунутих налаштуваннях';
      empty.style.cssText = 'font-size:11px;color:#94a3b8;';
      pk.appendChild(empty);
    } else {
      list.forEach(([key, label]) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.style.cssText = 'text-align:left;padding:7px 9px;border-radius:8px;border:1px solid rgba(56,189,248,0.3);background:rgba(56,189,248,0.12);color:#f8fafc;font-size:12px;font-weight:700;cursor:pointer;';
        b.addEventListener('click', () => { pk.style.display = 'none'; openGameWindow(key); });
        pk.appendChild(b);
      });
    }
    document.body.appendChild(pk);
  }

  function openGameWindow(kind = 'g2048') {
    const old = document.getElementById('meetmate-boss-game');
    if (old) {
      if (old._cleanup) try { old._cleanup(); } catch (_) {}
      old.remove();
    }
    const pill = ensureGameMiniPill();
    pill.style.display = 'none';

    const t = loadUiTheme();
    const sc = Math.max(75, Math.min(150, Number(t.gameScalePct) || 100)) / 100;
    const op = Math.max(40, Math.min(100, Number(t.gameOpacityPct) || 95)) / 100;

    const win = document.createElement('div');
    win.id = 'meetmate-boss-game';
    win.style.cssText = `position:fixed;top:76px;left:24px;width:244px;padding:10px;border-radius:12px;background:rgba(15,23,42,0.94);border:1px solid rgba(56,189,248,0.48);box-shadow:0 12px 32px rgba(0,0,0,0.55);color:#f8fafc;z-index:2147483646;display:flex;flex-direction:column;gap:7px;font-family:system-ui,sans-serif;user-select:none;transform:scale(${sc});transform-origin:top left;opacity:${op};`;

    const hdr = document.createElement('div');
    hdr.style.cssText = 'display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:800;color:#7dd3fc;gap:6px;';
    const scoreLbl = document.createElement('span');
    scoreLbl.textContent = '🎮 Гра';
    const btns = document.createElement('div');
    btns.style.cssText = 'display:flex;gap:4px;';
    const minBtn = document.createElement('button');
    minBtn.type = 'button'; minBtn.textContent = '—'; minBtn.title = 'Згорнути (зберегти гру)';
    minBtn.style.cssText = 'border:none;background:rgba(56,189,248,0.22);color:#e0f2fe;border-radius:6px;width:22px;height:22px;cursor:pointer;font-weight:900;';
    minBtn.addEventListener('click', () => { win.style.display = 'none'; pill.style.display = 'flex'; });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button'; closeBtn.textContent = '✕'; closeBtn.title = 'Закрити';
    closeBtn.style.cssText = 'border:none;background:rgba(244,63,94,0.25);color:#fecdd3;border-radius:6px;width:22px;height:22px;cursor:pointer;font-weight:800;';
    closeBtn.addEventListener('click', () => {
      if (win._cleanup) try { win._cleanup(); } catch (_) {}
      win.remove();
      pill.style.display = 'none';
    });
    btns.append(minBtn, closeBtn);
    hdr.append(scoreLbl, btns);
    win.appendChild(hdr);
    makeFloatingDraggable(win, hdr);

    const bodyBox = document.createElement('div');
    bodyBox.style.cssText = 'display:flex;flex-direction:column;gap:6px;';
    win.appendChild(bodyBox);

    if (kind === 'snake') {
      const cv = document.createElement('canvas');
      cv.width = 208; cv.height = 208;
      cv.style.cssText = 'width:100%;height:auto;border-radius:8px;background:#020617;border:1px solid rgba(34,211,238,0.25);';
      const ctx = cv.getContext('2d');
      const grid = 13, cell = 16;
      let snake = [{ x: 6, y: 6 }, { x: 5, y: 6 }], dir = { x: 1, y: 0 }, nextDir = { x: 1, y: 0 };
      let food = { x: 9, y: 6 }, scVal = 0;
      const putFood = () => { food = { x: Math.floor(Math.random() * grid), y: Math.floor(Math.random() * grid) }; };
      const resetSnake = () => { snake = [{ x: 6, y: 6 }, { x: 5, y: 6 }]; dir = { x: 1, y: 0 }; nextDir = { x: 1, y: 0 }; scVal = 0; putFood(); };
      const paint = () => {
        if (!ctx) return;
        ctx.fillStyle = '#020617'; ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.fillStyle = '#f43f5e'; ctx.fillRect(food.x * cell + 2, food.y * cell + 2, cell - 4, cell - 4);
        snake.forEach((p, idx) => { ctx.fillStyle = idx === 0 ? '#22d3ee' : '#0891b2'; ctx.fillRect(p.x * cell + 1, p.y * cell + 1, cell - 2, cell - 2); });
        scoreLbl.textContent = `🐍 Змійка · ${scVal}`;
      };
      const timer = setInterval(() => {
        if (win.style.display === 'none') return;
        dir = nextDir;
        const head = { x: (snake[0].x + dir.x + grid) % grid, y: (snake[0].y + dir.y + grid) % grid };
        if (snake.some(s => s.x === head.x && s.y === head.y)) { resetSnake(); paint(); return; }
        snake.unshift(head);
        if (head.x === food.x && head.y === food.y) { scVal++; putFood(); } else snake.pop();
        paint();
      }, 165);
      const setD = (x, y) => { if (dir.x === -x && dir.y === -y) return; nextDir = { x, y }; };
      const onKey = e => {
        if (win.style.display === 'none') return;
        const tag = String(e.target && e.target.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (e.key === 'ArrowLeft' || e.key === 'a') { e.preventDefault(); setD(-1, 0); }
        else if (e.key === 'ArrowRight' || e.key === 'd') { e.preventDefault(); setD(1, 0); }
        else if (e.key === 'ArrowUp' || e.key === 'w') { e.preventDefault(); setD(0, -1); }
        else if (e.key === 'ArrowDown' || e.key === 's') { e.preventDefault(); setD(0, 1); }
      };
      document.addEventListener('keydown', onKey);
      win._cleanup = () => { clearInterval(timer); document.removeEventListener('keydown', onKey); };
      const pad = document.createElement('div');
      pad.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:4px;';
      [['←', -1, 0], ['↑', 0, -1], ['↓', 0, 1], ['→', 1, 0]].forEach(([lbl, dx, dy]) => {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = lbl;
        b.style.cssText = 'padding:6px 0;border-radius:6px;border:1px solid rgba(255,255,255,0.2);background:rgba(56,189,248,0.16);color:#f8fafc;font-weight:800;cursor:pointer;';
        b.addEventListener('click', () => setD(dx, dy));
        pad.appendChild(b);
      });
      paint();
      bodyBox.append(cv, pad);
    } else if (kind === 'ttt') {
      // Unbeatable Minimax Tic-Tac-Toe AI!
      let cells = Array(9).fill(''), over = false;
      scoreLbl.textContent = '❌⭕ Хрестики-нулики (HARD)';
      const statusEl = document.createElement('div');
      statusEl.style.cssText = 'font-size:11px;color:#cbd5e1;text-align:center;';
      statusEl.textContent = 'Твій хід (X) — бот не прощає помилок!';
      const gridEl = document.createElement('div');
      gridEl.style.cssText = 'display:grid;grid-template-columns:repeat(3,1fr);gap:5px;';
      const wins = [[0,1,2],[3,4,5],[6,7,8],[0,3,6],[1,4,7],[2,5,8],[0,4,8],[2,4,6]];
      const winner = b => { for (const [a,c,d] of wins) if (b[a] && b[a]===b[c] && b[a]===b[d]) return b[a]; return b.includes('') ? '' : 'draw'; };
      const minimax = (b, isMax) => {
        const w = winner(b);
        if (w === 'O') return 10;
        if (w === 'X') return -10;
        if (w === 'draw') return 0;
        let best = isMax ? -99 : 99;
        for (let i = 0; i < 9; i++) {
          if (b[i]) continue;
          b[i] = isMax ? 'O' : 'X';
          const sc = minimax(b, !isMax);
          b[i] = '';
          best = isMax ? Math.max(best, sc) : Math.min(best, sc);
        }
        return best;
      };
      const bestBotMove = b => {
        let bestSc = -99, mv = -1;
        for (let i = 0; i < 9; i++) {
          if (b[i]) continue;
          b[i] = 'O';
          const sc = minimax(b, false);
          b[i] = '';
          if (sc > bestSc) { bestSc = sc; mv = i; }
        }
        return mv;
      };
      const drawTtt = () => {
        gridEl.replaceChildren(...cells.map((v, i) => {
          const btn = document.createElement('button');
          btn.type = 'button'; btn.textContent = v;
          btn.style.cssText = `height:56px;border-radius:8px;border:1px solid rgba(255,255,255,0.18);background:#1e293b;color:${v==='X'?'#38bdf8':'#fb7185'};font-size:22px;font-weight:900;cursor:pointer;`;
          btn.addEventListener('click', () => {
            if (over || cells[i]) return;
            cells[i] = 'X';
            let w = winner(cells);
            if (!w) {
              const mv = bestBotMove(cells);
              if (mv >= 0) cells[mv] = 'O';
              w = winner(cells);
            }
            if (w === 'X') { statusEl.textContent = '🎉 Неймовірно — ти обіграв!'; over = true; }
            else if (w === 'O') { statusEl.textContent = '🤖 Бот переміг!'; over = true; }
            else if (w === 'draw') { statusEl.textContent = '🤝 Нічия (достойно!)'; over = true; }
            drawTtt();
          });
          return btn;
        }));
      };
      const rst = document.createElement('button');
      rst.type = 'button'; rst.textContent = '↺ Спочатку';
      rst.style.cssText = 'padding:5px;border-radius:6px;border:1px solid rgba(255,255,255,0.18);background:rgba(255,255,255,0.06);color:#cbd5e1;font-size:11px;cursor:pointer;';
      rst.addEventListener('click', () => { cells = Array(9).fill(''); over = false; statusEl.textContent = 'Твій хід (X)'; drawTtt(); });
      drawTtt();
      bodyBox.append(statusEl, gridEl, rst);
    } else if (kind === 'pong') {
      const cv = document.createElement('canvas');
      cv.width = 216; cv.height = 170;
      cv.style.cssText = 'width:100%;height:auto;border-radius:8px;background:#020617;border:1px solid rgba(34,211,238,0.25);touch-action:none;';
      const ctx = cv.getContext('2d');
      let py = 65, by = 65, bx = 108, bcy = 85, vx = 3.1, vy = 2.2, ps = 0, bs = 0;
      const moveP = e => {
        const r = cv.getBoundingClientRect();
        py = Math.max(0, Math.min(cv.height - 40, ((e.clientY - r.top) / (r.height || 1)) * cv.height - 20));
      };
      cv.addEventListener('pointermove', moveP);
      cv.addEventListener('pointerdown', moveP);
      const timer = setInterval(() => {
        if (win.style.display === 'none' || !ctx) return;
        bx += vx; bcy += vy;
        if (bcy < 5 || bcy > cv.height - 5) vy = -vy;
        by += ((bcy - 20) - by) * 0.16; // sharper bot tracking!
        by = Math.max(0, Math.min(cv.height - 40, by));
        if (bx < 14 && bcy >= py && bcy <= py + 40) { vx = Math.min(5.2, Math.abs(vx) * 1.04); vy += ((bcy - (py + 20)) / 20) * 1.1; }
        if (bx > cv.width - 14 && bcy >= by && bcy <= by + 40) { vx = -Math.min(5.2, Math.abs(vx) * 1.04); }
        if (bx < 0) { bs++; bx = cv.width / 2; bcy = cv.height / 2; vx = 3.1; vy = 2.2; }
        if (bx > cv.width) { ps++; bx = cv.width / 2; bcy = cv.height / 2; vx = -3.1; vy = 2.2; }
        ctx.fillStyle = '#020617'; ctx.fillRect(0, 0, cv.width, cv.height);
        ctx.fillStyle = '#22d3ee'; ctx.fillRect(6, py, 6, 40);
        ctx.fillStyle = '#fb7185'; ctx.fillRect(cv.width - 12, by, 6, 40);
        ctx.fillStyle = '#f8fafc'; ctx.beginPath(); ctx.arc(bx, bcy, 4.5, 0, Math.PI * 2); ctx.fill();
        scoreLbl.textContent = `🏓 ${ps} : ${bs}`;
      }, 22);
      win._cleanup = () => clearInterval(timer);
      const hint = document.createElement('div');
      hint.textContent = 'Води пальцем/мишкою по полю';
      hint.style.cssText = 'font-size:10.5px;color:#94a3b8;text-align:center;';
      bodyBox.append(cv, hint);
    } else if (kind === 'mines') {
      const N = 7, MINES = 8;
      let mines = new Set(), open = new Set(), dead = false;
      scoreLbl.textContent = `💣 Сапер · ${MINES}`;
      const gridEl = document.createElement('div');
      gridEl.style.cssText = 'display:grid;grid-template-columns:repeat(7,1fr);gap:3px;';
      const initMines = () => {
        mines = new Set(); open = new Set(); dead = false;
        while (mines.size < MINES) mines.add(Math.floor(Math.random() * N * N));
      };
      const adj = idx => {
        const r = Math.floor(idx / N), c = idx % N;
        let cnt = 0;
        for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
          const nr = r + dr, nc = c + dc;
          if (nr >= 0 && nr < N && nc >= 0 && nc < N && mines.has(nr * N + nc)) cnt++;
        }
        return cnt;
      };
      const reveal = idx => {
        if (open.has(idx)) return;
        open.add(idx);
        if (adj(idx) === 0) {
          const r = Math.floor(idx / N), c = idx % N;
          for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
            const nr = r + dr, nc = c + dc;
            if (nr >= 0 && nr < N && nc >= 0 && nc < N) reveal(nr * N + nc);
          }
        }
      };
      const drawMines = () => {
        const won = open.size === N * N - MINES && !dead;
        if (dead) scoreLbl.textContent = '💥 БУМ!';
        else if (won) scoreLbl.textContent = '🎉 Перемога!';
        else scoreLbl.textContent = `💣 Сапер · ${N * N - MINES - open.size}`;
        gridEl.replaceChildren(...Array.from({ length: N * N }, (_, i) => {
          const b = document.createElement('button');
          b.type = 'button';
          const isOpen = open.has(i) || (dead && mines.has(i));
          const cnt = adj(i);
          b.textContent = isOpen ? (mines.has(i) ? '💣' : (cnt || '')) : '';
          b.style.cssText = `height:28px;border-radius:4px;border:1px solid rgba(255,255,255,0.14);background:${isOpen ? (mines.has(i) ? '#9f1239' : '#0f172a') : '#334155'};color:${cnt === 1 ? '#38bdf8' : (cnt === 2 ? '#34d399' : '#fbbf24')};font-size:12px;font-weight:800;cursor:pointer;padding:0;`;
          b.addEventListener('click', () => {
            if (dead || won || open.has(i)) return;
            if (mines.has(i)) { dead = true; drawMines(); return; }
            reveal(i); drawMines();
          });
          return b;
        }));
      };
      const rst = document.createElement('button');
      rst.type = 'button'; rst.textContent = '↺ Нове поле';
      rst.style.cssText = 'padding:5px;border-radius:6px;border:1px solid rgba(255,255,255,0.18);background:rgba(255,255,255,0.06);color:#cbd5e1;font-size:11px;cursor:pointer;';
      rst.addEventListener('click', () => { initMines(); drawMines(); });
      initMines(); drawMines();
      bodyBox.append(gridEl, rst);
    } else if (kind === 'react') {
      let state = 'idle', startTs = 0, timer = null, best = 9999;
      scoreLbl.textContent = '⚡ Реакція';
      const pad = document.createElement('button');
      pad.type = 'button';
      pad.style.cssText = 'height:140px;border-radius:10px;border:none;font-size:14px;font-weight:800;color:#fff;cursor:pointer;background:#1e3a8a;padding:12px;';
      pad.textContent = 'Натисни, щоб почати';
      pad.addEventListener('click', () => {
        if (state === 'idle') {
          state = 'wait';
          pad.style.background = '#b91c1c';
          pad.textContent = 'Чекай зелений...';
          timer = setTimeout(() => {
            state = 'go';
            startTs = performance.now();
            pad.style.background = '#16a34a';
            pad.textContent = 'ТИСНИ!';
          }, 1200 + Math.random() * 2400);
        } else if (state === 'wait') {
          clearTimeout(timer); state = 'idle';
          pad.style.background = '#d97706';
          pad.textContent = 'Рано! Спробуй ще';
        } else if (state === 'go') {
          const ms = Math.round(performance.now() - startTs);
          if (ms < best) best = ms;
          state = 'idle';
          pad.style.background = '#0284c7';
          pad.textContent = `${ms} мс! (рекорд: ${best} мс)`;
          scoreLbl.textContent = `⚡ Реакція · ${best} мс`;
        }
      });
      win._cleanup = () => { if (timer) clearTimeout(timer); };
      bodyBox.appendChild(pad);
    } else {
      // Classic 2048
      const gridEl = document.createElement('div');
      gridEl.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:4px;background:rgba(2,6,23,0.75);padding:5px;border-radius:8px;';
      let board = Array(16).fill(0), score = 0;
      const tileColors = {
        0: ['#1e293b', '#64748b'], 2: ['#334155', '#f8fafc'], 4: ['#0e7490', '#ecfeff'],
        8: ['#0284c7', '#fff'], 16: ['#2563eb', '#fff'], 32: ['#7c3aed', '#fff'],
        64: ['#c026d3', '#fff'], 128: ['#db2777', '#fff'], 256: ['#ea580c', '#fff'],
        512: ['#d97706', '#fff'], 1024: ['#16a34a', '#fff'], 2048: ['#eab308', '#0f172a']
      };
      const spawn = () => {
        const empty = []; board.forEach((v, i) => { if (v === 0) empty.push(i); });
        if (empty.length) board[empty[Math.floor(Math.random() * empty.length)]] = Math.random() < 0.9 ? 2 : 4;
      };
      const draw = () => {
        scoreLbl.textContent = `🎮 2048 · ${score}`;
        gridEl.replaceChildren(...board.map(v => {
          const c = document.createElement('div');
          const [bg, fg] = tileColors[v] || ['#eab308', '#0f172a'];
          c.textContent = v ? String(v) : '';
          c.style.cssText = `height:44px;border-radius:6px;background:${bg};color:${fg};display:flex;align-items:center;justify-content:center;font-weight:800;font-size:${v >= 1024 ? 12 : 15}px;`;
          return c;
        }));
      };
      const slideLine = arr => {
        const nz = arr.filter(Boolean), out = [];
        for (let i = 0; i < nz.length; i++) {
          if (nz[i] === nz[i + 1]) { const val = nz[i] * 2; score += val; out.push(val); i++; }
          else out.push(nz[i]);
        }
        while (out.length < 4) out.push(0);
        return out;
      };
      const move = dir => {
        const before = board.join(',');
        if (dir === 'left' || dir === 'right') {
          for (let r = 0; r < 4; r++) {
            let row = board.slice(r * 4, r * 4 + 4);
            if (dir === 'right') row.reverse();
            row = slideLine(row);
            if (dir === 'right') row.reverse();
            for (let c = 0; c < 4; c++) board[r * 4 + c] = row[c];
          }
        } else {
          for (let c = 0; c < 4; c++) {
            let col = [board[c], board[c + 4], board[c + 8], board[c + 12]];
            if (dir === 'down') col.reverse();
            col = slideLine(col);
            if (dir === 'down') col.reverse();
            for (let r = 0; r < 4; r++) board[r * 4 + c] = col[r];
          }
        }
        if (board.join(',') !== before) { spawn(); draw(); }
      };
      const pad = document.createElement('div');
      pad.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:4px;';
      [['left', '←'], ['up', '↑'], ['down', '↓'], ['right', '→']].forEach(([d, lbl]) => {
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = lbl;
        b.style.cssText = 'padding:6px 0;border-radius:6px;border:1px solid rgba(255,255,255,0.2);background:rgba(56,189,248,0.16);color:#f8fafc;font-weight:800;cursor:pointer;';
        b.addEventListener('click', () => move(d));
        pad.appendChild(b);
      });
      const rstBtn = document.createElement('button');
      rstBtn.type = 'button'; rstBtn.textContent = '↺ Нова гра';
      rstBtn.style.cssText = 'padding:4px;border-radius:6px;border:1px solid rgba(255,255,255,0.18);background:rgba(255,255,255,0.06);color:#cbd5e1;font-size:11px;cursor:pointer;';
      rstBtn.addEventListener('click', () => { board = Array(16).fill(0); score = 0; spawn(); spawn(); draw(); });
      const onKey = e => {
        if (win.style.display === 'none') return;
        const tag = String(e.target && e.target.tagName || '').toUpperCase();
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        const map = { ArrowLeft: 'left', a: 'left', ArrowRight: 'right', d: 'right', ArrowUp: 'up', w: 'up', ArrowDown: 'down', s: 'down' };
        if (map[e.key]) { e.preventDefault(); move(map[e.key]); }
      };
      document.addEventListener('keydown', onKey);
      win._cleanup = () => document.removeEventListener('keydown', onKey);
      spawn(); spawn(); draw();
      bodyBox.append(gridEl, pad, rstBtn);
    }

    try { setChipPetMood('talk', 4000, 'game'); } catch (_) {}
    document.body.appendChild(win);
  }

  function toggleBossGame() {
    openGameWindow('g2048');
  }

  function toggleCheatSheet() {
    let win = document.getElementById('meetmate-cheat-sheet');
    if (win) {
      win.style.display = win.style.display === 'none' ? 'flex' : 'none';
      return;
    }
    win = document.createElement('div');
    win.id = 'meetmate-cheat-sheet';
    win.style.cssText = 'position:fixed;bottom:84px;left:24px;width:320px;height:270px;min-width:220px;min-height:190px;max-width:90vw;max-height:85vh;resize:both;overflow:hidden;padding:10px;border-radius:12px;background:rgba(15,23,42,0.92);border:1px solid rgba(56,189,248,0.45);box-shadow:0 12px 32px rgba(0,0,0,0.55);color:#f8fafc;z-index:2147483646;display:flex;flex-direction:column;gap:6px;font-family:system-ui,sans-serif;';

    const hdr = document.createElement('div');
    hdr.style.cssText = 'display:flex;align-items:center;justify-content:space-between;font-size:12px;font-weight:800;color:#7dd3fc;flex-shrink:0;';
    const title = document.createElement('span');
    title.textContent = '📝 Шпаргалка (тягни за шапку / кут)';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button'; closeBtn.textContent = '✕';
    closeBtn.style.cssText = 'border:none;background:rgba(244,63,94,0.25);color:#fecdd3;border-radius:6px;width:22px;height:22px;cursor:pointer;font-weight:800;flex-shrink:0;';
    closeBtn.addEventListener('click', () => { win.style.display = 'none'; });
    hdr.append(title, closeBtn);
    makeFloatingDraggable(win, hdr);

    const searchInp = document.createElement('input');
    searchInp.type = 'search';
    searchInp.placeholder = '🔍 Пошук по рядках...';
    searchInp.style.cssText = 'font-size:11.5px;padding:5px 7px;border-radius:7px;border:1px solid rgba(255,255,255,0.18);background:rgba(2,6,23,0.75);color:#f8fafc;flex-shrink:0;';

    const area = document.createElement('textarea');
    area.placeholder = 'Формули, дати, відповіді...\nЗберігається автоматично для Meet і Zoom.';
    area.style.cssText = 'flex:1;width:100%;font-size:12px;line-height:1.45;padding:7px;border-radius:7px;border:1px solid rgba(255,255,255,0.18);background:rgba(2,6,23,0.72);color:#e2e8f0;resize:none;box-sizing:border-box;';
    try {
      const _cheatInfo = getActiveCheatStorageKey();
      const _readCheat = k => (typeof GM_getValue === 'function') ? String(GM_getValue(k, '') || '') : (localStorage.getItem(k) || '');
      area.value = _readCheat(_cheatInfo.key) || (_cheatInfo.key !== 'meetmate_cheat_notes' ? _readCheat('meetmate_cheat_notes') : '');
      area.placeholder = `📝 Шпора (${_cheatInfo.label}) — автоматично перемикається під поточний урок!`;
    } catch (_) {}
    area.addEventListener('input', () => {
      try {
        const _ck = getActiveCheatStorageKey().key;
        if (typeof GM_setValue === 'function') GM_setValue(_ck, area.value);
        else localStorage.setItem(_ck, area.value);
      } catch (_) {}
    });

    const resBox = document.createElement('div');
    resBox.style.cssText = 'display:none;max-height:70px;overflow-y:auto;font-size:11px;color:#a5f3fc;background:rgba(14,165,233,0.12);padding:4px 6px;border-radius:6px;white-space:pre-wrap;flex-shrink:0;';
    searchInp.addEventListener('input', () => {
      const q = searchInp.value.trim().toLowerCase();
      if (!q) { resBox.style.display = 'none'; return; }
      const hits = area.value.split('\n').filter(l => l.toLowerCase().includes(q));
      resBox.style.display = 'block';
      resBox.textContent = hits.length ? hits.slice(0, 8).join('\n') : 'Нічого не знайдено';
    });

    const opSlider = document.createElement('input');
    opSlider.type = 'range'; opSlider.min = '25'; opSlider.max = '100'; opSlider.value = '92';
    opSlider.style.cssText = 'width:100%;flex-shrink:0;';
    opSlider.title = 'Прозорість шпаргалки';
    opSlider.addEventListener('input', () => { win.style.opacity = String(Number(opSlider.value) / 100); });

    try { setChipPetMood('listen', 3500, 'game'); } catch (_) {}
    win.append(hdr, searchInp, resBox, area, opSlider);
    document.body.appendChild(win);
  }

  function init() {
    if (STATE.initialized) return;
    // Avoid double-mounting panels on Meet helper iframes or Zoom's outer wrapper shell
    if (!IS_ZOOM && window.self !== window.top) return;
    if (IS_ZOOM && window.self === window.top) {
      const hasMeetingIframe = Boolean(document.querySelector('iframe#webclient, iframe[src*="/wc/"], iframe.pwa-webclient__iframe'));
      if (hasMeetingIframe) {
        STATE.initialized = true;
        return;
      }
    }
    if (document.getElementById('meet-ua-helper-host')) {
      STATE.initialized = true;
      return;
    }
    STATE.initialized = true;
    try {
      buildPanel();
    } catch (error) {
      console.warn('[MeetMate] Panel error:', error);
    }
    document.addEventListener('click', event => {
      if (!event.isTrusted || STATE.leftCallTriggered) return;
      const targetBtn = event.target && event.target.closest ? event.target.closest('button,[role="button"]') : null;
      if (!targetBtn || targetBtn.closest('#meet-ua-helper-host')) return;
      const leaveBtn = findLeaveButton();
      if (leaveBtn && targetBtn === leaveBtn && CONFIG.AUTO_SEND_LESSON_SUMMARY && CONFIG.SUMMARY_ON_LEAVE && !STATE.summarySentForCall && (STATE.lessonTranscript.length >= 3 || STATE.slideFrames.length >= 1)) {
        event.preventDefault();
        event.stopPropagation();
        leaveCallAndReset('🚪 Ти натиснув вихід — конспект надіслано, вийшов із Google Meet.');
      } else if (leaveBtn && targetBtn === leaveBtn) {
        try { ensureMicAndCameraOff(true); } catch (_) {}
      }
    }, true);

    discoverMeetElements();

    window.setInterval(() => {
      if (STATE.captionsRoot && !STATE.captionsRoot.isConnected) {
        STATE.captionsRoot = null;
        if (STATE.captionsObserver) STATE.captionsObserver.disconnect();
        STATE.captionsObserver = null;
      }
      discoverMeetElements();
    }, 900);
    setStatus('Готовий — очікую субтитри', 'waiting');
  }


  // === MASYA (МАСЯ) — Living Companion v5.4.0 (25 WebP sprites, retro crisp frames + body physics) ===
  const MASYA_SPRITES = {"alert": "data:image/webp;base64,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", "blink_1": "data:image/webp;base64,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", "blink_2": "data:image/webp;base64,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", "bored": "data:image/webp;base64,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", "drag": "data:image/webp;base64,UklGRtAbAABXRUJQVlA4WAoAAAAQAAAAaAAAswAAQUxQSDcKAAABsIbtn2E52u9f1Wcmms3MxE7Wtm3bthWubdu2bdu2YzsZbGbO6ar/78Pk3dPdVe/3iJgAFFkAGCMCY0RQWqoOnTfri/U23GDjgehoBJEUMcYAgAHQZcBdc8ZsdM+iB85pbWle9MJ2+/RtMIDEwgLJS08MrMHSg4a9PY1s4X+eMPakpWohwYlIglM/2W7J9RZw8ssHtswaT3qlOqrTjs6RldbhfWGCEouOtc9Snfeei1VPKv+z9yTHLQ3pIEGIAUy/wUsPvKFcYUf1XlWZqXr+vJIVwCBEAeo3OGPq9FnT21lIP+94W2PQuaZ4Bg3DLmORK7wFwMB71ocpmEHdm5p671VVi+H1tZ22OapybY21xTLY42uqsvDzbqkxKLaRkfPpWHT3z0cHAVj9UkihbmqqsOiqN++7UkOfEdOGwxRI0PNd+qJ1bPtnKo+FSHHE9r+EyuLrtJntH6wHCAoqQII96Vl85TnL9eoEQXGNlXXfUw2A3p8AY1HYzt0BnE/HENVPPBKFNdjjjw2H7jvXMUzPeaf0tkVJaq9ZWGa4nvytDlIIwNZu/9uvC6mBqM4+tIRirgkAa23yI30onNfLSBEE77178kFHjW1luMrvO8EUAGi8di5JakDqLu4qUgRg19uvv+yh9nConD8AxUgA9LhXfUjj+ksxYJNOC6kM13NiH9hiAPaA79SHQy0/WYuCJqZhkmpAJF9cMSkGcC89g/Zc0BOSn8VWr1AZtLJ5j0RQhP0mpQxtwZIoAgRLLqAGReX0BmONFGCFGaGx6bMuAGAlJ4sbmTJo5e+XPXbHMWs3ApB85AYNbsY2y2ww6qp7r1u7FvngCgZGz78sgD77XXzyCiYPaXibPrS277paa4Ck77qSg8UDdAxbeccQwEIs8rVyc0tgqvMffOHEEsQAYnIwFriOaVCev9sVz7vjaMAgRyvAsJE/ew1K2TQMWO7821aHkayMAPtdfd8VX9OHpHQXNZoEWP2agwWSiQBy6E0X7tqI7f5WDUfZuh0ASILaow62yFJgtrzt7PUB1OANunCo7okGEQACbHt0d5GqBIOOP3cQYG0tdmp2GhJ5ixUBIBZbrgRTFbqctS1gDAw6PUbPcFW/PWy7PUQEAASZlrrBCgTY8sHRK7zmXTCODwMHH4vFQCQLwAACHPbo0sBzDIes/LEqNi4hTwFEkhvOBEqlNd9QFw754zkwuQCwuOUkJAZY4XenATmm7/WA5GIxajisoPubyrC9+3qA5GKw8flIIKi//rvPX6KGo1x0PHIV6XFDTxF0XOOmz0Lq+NlKMNkZrL0BDACRJbZd+XuGnc7fFDa7jgIAFnuddNkkDas8RBLkKQIAgl6/KANXHQNIHosXLDv6C+fDovLmXUXyqzu95ysanONLMPlh5SfoGVrr8MQgbyMH/0DH4CobIj+L++gYns4+rGTyElni5EUaHJVNd4nkBIvBc1WDY8qnYXMSdHuZnuGr+2ED5Gtw+1gqY6gc/92WMHnI5bMiQceXhonkAIMhH6uPgbo7GiDIM8Fq06gx8LorSshTMOhrKiOoWt5JbB5inpzBSDqeW1PKA/aQ3xamcaBfsBVMHoLlRlUiofxgBTE5GFM/nRoHVrgvbHaCTjdSGc198mmcQx8H5Ud3rQ6THaTLER/SR8H5wyDI0QCn/qKR4Km2lIPBMT+RyhiqG7szbA72jlaqMooVjoBF9sY8z5SRTJuPzsNYXKQuEilPKBlkLQkanmqiRmMn2MyAzV5lPNPKp2vDZmOw4vOzmGo0yLmbSEaCZd/0ThlL/8itG8IgYwGepo9GeUlAkHWCY5o847mmscja4oA2xrN8by+RrIzdfhp9LFS5DgyythjOlNHg4/1FshJZ/0PnY6H69yAYZG3wHR0jqRy3bG2CHJ4YW4mF52+CPG3pUOcjQba9vM0gm12CEXTR6Lg0TEYG209SjYa6RVf3tZKRxTH0jAdb9kPmFkfTxaPjk3vWmqx2bvVRcSz/fCZMFsZs9Jf6mDDl+N0kE8FzTBlTdS2bwaJ6QeOrTRWNi/57ehcr1QHdb5rNyCr9SGQCrHHQ1/QxodcJJyNTAzxBFxUqy3++mEgGZu1J1Lgw5Z/7lFC9xfH0jKv6ubtBMjnWx4bOX11rMwBqt2mixoVed0ZJqjNYuUmjw/0TQKoq4Ty2O40LdcqXm/dG1WKWuo4xbv9+FakGBkNfe3AcNS7qlVMGQKqAsaj5jj4upHr9akBVMLLEz/Gh57Q6VIc+06jRoZYvrMtgQGuUqJtVJei852/UCM1evqqO79JrfGYMyuQ9OsZnWgYWJy2ktsWHG1SX4L5yy0Vr/6gaFd92bf/qgG79+5VwI1NqPJTtA5BxYk6eVWZEdephXUwWIiIGd7F9WjQ03QDZG2z2yOiR9HHwHF9vJCOxZslDX/yjmXH0bsKOBtmKABjJaHpyF9hMrACdlh5wv6uoRqHCT7ZoMJIJMLT36KbprYyk4zebIuOuV7z6b0uF0VR+uzVqJAtjev1LJVU1DppO2BIlZGkEuLBZPaNZ4RiUkKUAmx/wUjvjqfxtR2Oz2fJ6hqoVzaRS3hMWGZravUnvfQjKP4czS8eDrEGGRtZZQMcwlROHrPWr91pFmU8lRrKowYapaig6eQAuYRv1P6hr5/sDRFC9WKz6vSpDYdNgs9JrnOU86TukSj6zESyqFov6676kMlDVhbfVA0s9sudddI7eec/0sfsHwyLLXV8lPcNU9fwpgQiAxg/ICST1iXMBGFRtMPKnuXSewTr+XA+BWIuG515Z9+EvfnkGMFZQvcXDDFc5bzb92O4QABAstlZsgkwFy+/8wjgXiOcXx83mnTWCxYqxxhoIcmy4qoUahv4i54xbGmZxixdkbtD7KnqG6fg8ujUmKKjBsk+zwjDVj91dUFgpdb+bZQaa8iUkkKIYPK8VBur58RaJoKhiNvibPpRyejMSFLdxHD3D3c+YAnX6KxT1fO/4ekiBdppFDYOpXg9BgZefq54hqmtJObNepEBbMUzPXwY8suCHbijSwJHHf0dfPC3fg57LDDIo9qrjtHiufF93i6InyXA6Ft3rwT0hYqRYFkdqAFwPFsU/ZLrXgjnV4V0tAryAKYu/GUwIZ2nR9KEmt538P1C3wQbrdoGEcAEL5rkNApUDZqdaqMr9S9okDItrWazyYBiEaeTEL2eoFohrSChATekGpkVRtj3cCxJMgpPaXHHKdRAEK7bbDd4VwVMdv+olAcHiQqZFoI7+rG0QBCHJLr9XNDffPP4ADFvRImyLXZnSay5lXt4AQfAiPYZXHHNMXYV3D4SFmNBgkLzOz2aqes3CK8m3hsAiilbWeXaN11nm/1Sqc9pBST7x2NMNMIjoSOXv07zz6kklSaV6to//ohcAQTTFWJz15LpjudhmLrjvkskk2fZMzzprDOIqQL/f/vpt4tQp96200fKCR9paf9litZ6AILrWJnUl29C3wQAwdoVNNloVgBHEEQBWUDggchEAANBGAJ0BKmkAtAA+iTaWR6UioiEu1cxwoBEJYwhwAYD+u7DRq90vUT/hd4Fzx+mhegB0mX9r/6vpEdQBwmP9a88fiZ+08LfLr8J9vuWr1X3Df5Xnb4I8BH2Z50UP7SP0EfZ76z35Wsr4K9gP+Y/2j07/zPig+e+wF/MP7v/1v8B7sX9r/7f8l59Pzn/Kf+P/O/AF/Lv6z/zv797XPs1/ar2U/2CcL7GtTyxNfx9DdasxfICBh3H755Lt0IoMMoVYUuqLq4Tz3LyO/zg1tajcOcX8m1p4TfwXHT8UlXpFGdxG4vDkSw2MxmhJs9OmQuYPZ5Lr9cgHsOd+Kv6YI7WAtAFPZQg1j1NnZJkzpDuJdRwUcaGvvUiTuD+XjU2A3/WUXZ0v683wPJWNttnnh4jbn1/jAF26O2/WzxGUA/77sXq/U/ujn3byRL3+5d6VpuWkf2FKb74DAQNiytv0mdkrUK/CTRcweZoPy2dF5ZXsJOuGYP7DwcMEq0uu2ygYAAhNMjqcQCNytfsoK6rwHWgiE7heHqOETNira2EobJwcMiVvoybcirlPoorhZSWECMW2lT/DXMzh3l6J3oMpVGEbBDLmkQ97NfI5hG4ABU9GpRWZ01FlXc1paLg0DzQU45oCIF60LUPzlPlKzxOeayw5J/ibUZD43x8ghzK5FIMPDPnxaf1Pz5C8bL0j9dSJattk1rzEBPwIt4dXzchITx8CQQH7B04xoDcQfpED4DZaKjp+XJOHbPHh9j+fdR2DCo1IAP7kJfxj7ga+r/N/DNDgtb98pV291WOjEcVMBi7P5CVO+cvbVvcQFrRIj24XAhZ211HelfvegGJP/JKNmDqkPQSEm3QRaxkcox+eMg5fGXeqJtZbLXTDK0bnpdojLOkw/bUWDQmKr9+h4F6afL7Li4Wo7gql9vTJhWg+cO1Q3p/4niYXZ7Rtnaud8rpNHUejh1V+1/hB+JeQmhVe0e5/cdL065Mw6Rn3ZE4QRNtGt9/wf9D9r/bHUD4+K6THkJMUa50Z7HN2JWJ5bk3qkoi+3kxpfHTtusDyPFINppqlXjsCN45qtmZrA0X+2OO5PcBAf3LapAeZUFNvuQB2MKqpRKx/vdhQWTRxPO8WWPp3Z6nbkyDtCX68YOE+gqiPoOkoH17ujoQgp4CMuexV0awEQ9kJRLBA23q9rXKMYPBdqk4EXxICG8OPqTXcyuwTQUwx4fwoFvHR6XE0oE6Ssf/MVEzLGksvHDtmkic5nbSt6LbthC8Vj5zLfkMKgEq/o6OwnF5+eDQKd9WGGDtoTMRZOGp93mFkuIBNSvfx1dE/61IAlEhoMrwKMUjTrNrRm79+Gsv6vprqTkdmQ6KvLBepBtYmhoHRcLX9vgq4ekAT0UmFPi0d92PZLYjHWUwYhhvgO2DGhi6MbEDv9QHk8FlkkUFP31UU/vE6S7qOAkSqDccy4UU0kINimruhvEE+Owml6TALT1oqWpYxpGDOdbqIESctq5yPpaqOcOIXeH/1HuoxGQXLBsbDRGuDt3hGXSHeP6UploJdD2KCyTTjP1sFpzLu83oInhA448WI8M5pAZ38HwCXkKfmqNFV9/kFoVif1lBlbS9VLoAQ/KEb39wYQXzAW6cwo0tEtvIMa4k2NEFsbZrznawSxONmD9DyLDq2hk/TiyCImOxJOtJ1x/lvEZTU3834/Qw6Ci3vstoW89z5i77ZGtI4YIqywZtrz8cJP3JaLxazOmN6RBMbfiDqQRdXnLdxhpI02//cRRwRpBkSZBT2JcyXPtUKeljp+Y0F4NE78WLQ+rnegREhcquHlRbAH5tOwrqWr+rSQPX78Jtdat7XwqEzpWZE27r73IbU3oBVDfxG/li+PO/Be7TRQFglBHaxXnmxRK5Dahaz9FbapPpO3oXuBKJOM9uKaBQcVEXIaqJNZ3uYOCalwqv6AuKjqZIevb3IoIa8CZE8Al4EUhc4m2TzIL7Na4fDdvwQq1NJsuuCQ5ZGQpaV3+a8ZjbPhWj+fAUIMuXmq1XDGCCF2aN1+Mt1886ORJ34AlpVsiSbLKA1n3NQ1vkJ5OYRPCguC+Dv3v7y+nvR/Nz+t1fKuIC5JR6/c7dmYfnsDcIG2sbu/smI9Ti1rvt7DP6UifqXQfC4HzTt1vuYRGh3sjpDRY8qk/Kd3DV6vXPJVIC/16JnKL0cocfCaKwXAeGZB60Pfzxwp81DGidbgjszCK50b2Eu0gf/lQVsRwTj0xF5DiQZdE9gBTL4qOxl6Og0oKYwDvipLlZVGws12G3uWxWmaEn935WIjUDOF/iZ4Ra3MCtPNwOsWbN9rW2Q0aBty03qbbkQ5aYhxNkhmSkmQtKw804KnH4630WV5zmJA5XicGLrKB7pNrX3f7vnALBYAQsITBwZB+wiGlUl8LQDMvIIMRYbNPeGDgUwFaS5vVH54ycW16e0S+YMIZG883Azgm80eA482P66gtIfGzQPsbjdmGsDUQ4W6/HuJqCgtRYdamMnALX+42Y2il/KaArqKYFWKlnwLGdD4vdud7pc2iE4DWu9ySWeUzRZXNjDIQ9wdSEBp3VDQkvnufR3LVWfLkRUPAoV6mKFX5wZPxB1Y/TuAFAMmleEie8Ohx60NFn76cf5OX6uksH6Bl2auVOPpDo+OeNFEcEsS6sv2THU3o159QTHje15mAKqzjhFlfwFjKxEugSqO7+7kl/kFjkQDgMx7IwGa4oC2i2FdLyVx9VBYY387WgY+o5GVBZgMkNhmdFqATvyLVWYCqlpytsw+ow8GcabD2kpB1T9UU/E5RMTPmd5cED+RiTd9Z60sYF15YMH8whD7ghqiHyut/W5pCLZe08sK7pmPeAriKAhhpieowp+HL3FTdTAcCWovB5sH48DmsdPgAriiu2u7Atgl9HOtttnp066n3mo/Oga3JH+HCWA6Qo6DjZyxAVRNxbLtNWMK+HagjGvEwBwy3RM/gNpahdQfe4tJa3iCa/iik2M1CK7f3PmMUQLcdNTnMWUbPvcHS88XthkPV1ANkNo8VjtuBlV7qLmtjWO5Ahn6+nfWe+LqaAB2zrvYh7OHjHZLCV8jcvw/TU73X6S2uN7IQW9t3FmRZFMHsT3gMM9vDtDYfAfkzC5H1XGOYIVPiDQZYmaZq5Hh/iFLGaE2RbApOA6tNCfGw+JPrejuggKhuMKoNJySDcr266QqfSunyp1EBcaLxhx4ySxoE9WLump8hHkqTj0KtI/SyGNR+VXVkCWz2e6pjxFE3japLCp8GE9VFrQMM5QHNUqcWgZ/x1iPRF5E5KQL+8vBVJrYBTCswevdJ6HRO0TIiB6XfQI4jexTQzQS0qzmXPuifaWoBQ/g6PJEUbN4E43gt8F0AaMbramaByXkh9C3HyjN9Bw2xis0glrZOXh8MXOm06cbVgNvoNGwY5JUcv9+CBu7tXzTvg8hTvczroEXcN7ujxH19dZZB/Zhtvh5QZVx3M6qQfPbig61SPWaiPtzzplV+0Zp3L3E5rxf0SSzs8UCsXPUCg8BXce61vmJ8NaH/krf/8oD/+TYf/8k5B98PXlfbHtt1cYZ3qQcDj/UY7w+D30oau6zqrGWC6X1nSqxrbsmdhICBEK6FEK9L1mgFCQ2lcXYxgbvu6o+DMWZZCsMvoUSuK4sAI9no9VJWsPmfCzxMuVyMMDglRYLqC3vFme+NJvLVlYh6jbaS/cRbO0K7OZdlbDLq4jYYXUdjwwlyxtX/jp4pUPnDBByqCdKqCuUSf/S4/+fnfRLBoTB+qIFAAzAjfYGEFKX7Cq+glYOuP5/1CyPrmhA6GQG5OXOJMmmFxWfs/9J8A3fxiTtd9fUIH47WvSLhWYcITNv2Bmoo3/Pqyq1I+ECav+h9aK5AkGFr1atHLoZkZaKeRp1CwGkyama3aV26PoypYeNfgmxjfaYS8DXkEU4BXVK/Uy0wm1atl4IpHTYVuWpE6/rd88u/Vsw78OjyYNQtiXWpHw9y5zWilVXqTNeLXl5WB7+anTeJ86BcQ68srfIriq/QqQKCQ1eSTnpKviY7fll/qO41IU5M2/ZWArBpPvj5Jn77M9I0Tkdzi6bQVPvYtJWjVdOYa1AnOgMvdEW3aYngP+6s7BWgg4hdwLfrlxQnGnwY1jLrXcAY8wqA5r7IBaBIiyuJ1m2VS74uh4/OHRqGE1IhVS0qkxn3a/RB3PlQ+2TCq/mGBf04V3ebwrJnkTwfQt3M0eCbg7fL3v0vvqKQ0g6EQ7/llvmB05baEq9yPleq7obNrqrZyj8Y80ajliGggUG0BiV99FNxP2TO1E/ITEedYEO98VyAPaiQ/4g3ztPl37+4MQWuNlLj1zerkZxR3xQDZT21vwwxiO2ZINS2zkfCpORFje8SzlP7MhNPEvNF8TqEcEdShAXCuR3rUHhtgdJD1AeaKwAnWQi3O79Jl0QQAUn4wjn9qujAHgxAm3E5pp/5DBspWehUHttDT7YWTlzSrImg0k84UjI9Tx6cO9Ykt/uTFN4DPXtDRr3GUa9NA8EkuwAFS9D/4J//gb1vigdUV/+UG/4sxuhGTQIiy/jGOk9Mw/TMM6kgFHqY1YZsfalfY4nzLD/XSiacWLPZCu8hYRxt0Du2N/PWQkeiGPUS67v/ML1Y3vYMSVViunC1dloV5kxDxC0UTeuYRToUSw3W9UZgM9AnjphzcfcwpccHm/2oQ79Q8t17UX8s1bOri94L5Z/cWWmb77DYfHOdMYYb4QwzCl8etG5gWXzm+ghsAfttaEg4rzLlY+IxQdaEShbs9irrWN75X3wgI52QPPIut6AOC6RxBDkpOtBPAxaHHTMPL6hrRHi4U4xku2dRWF6MH4o/Dxr2lf0yKpuhjh0KjmqcgoJxvi5zzN5XQ4cfBTB6xgaAvqNa0esOvxG2Dioz1iCsev+YS8KEgp7TEPaCb8hSVW5lNlW0OxFX2cIeYOlxN5oEW4cmPFxTIUei1NISRxLAwYfhNBxvyDcjZk7sJo8HwnCriB9gor0kv0O+wiQ6hXnAfD4VtC+qvuSj0eMUvvd1aGGQGFw6jGP/H6kVAFzNLZrfcmlb2+BmDCDsGaGcad51YYcOSlqNg5nWhY7Cow2uCZflhUmn/z6m8BN8z/BBD1AXm6Kpgk4KkJx3ZX32m+m1DYshlZNXOzrPZ+yB9LjsdRn17deo236usezKNZGlBsNl6wC+8nqbXCvqcIJD7Bzi0mE5yRfF3PMuQXyM5XknZN9vcGcXBHyyiy4NcPMNcT7Fqzh/ylavugBBPoTW2vWQwlRXEFHlkfH+PHqukURADsoT89UWnniW8u/s9/XWubKMCFunYZiE3TmCMInZRv3x5U8koHjcjEGC58krphbvH++fqJEYgremyRnfwdhFW21YeKfnedDs1iEW+QMmQmsOIQ/YQei9hmd7NiAj2ILwM/I0e4cFQI8Ody1vxY5u/KP//1Tj/+qJP//U2k9pJA2IVPtzRdfkczf6Jm8UbXWknaELKI/V2gS9EY8C5KbYOTfYnC0w4KJgiokeDzK8IueS2F3YBzFknuFUUQ/o4ImwL6j7rWd59V1ngbd1aUtS9R53qMybv4GcIjgD2UjfvifEJjzjfNG4O8yqLvumpec3V30dOG2ulwTPnndYJQrvcgKmh/2yqpaWShj4i9hLg+JeYMh4W2wEeHvxyrgOqtiriEazLtjJwARSN30LFS9L2lpTvAJL5JQsvpvwvBhO1qoXUlOB9IdT8r9/aAi+lBrCFwp+mQZqRwZvk3IOl6lDuPSp5oZGxaTHQOdBIl/Ju/LXsC7/IZqVn5uFSmuHyNfsvGqXKpqNEc8hG9gZEZQpj0hpvpwo7HrGaR5iusUU/TW+10YSaxDqIoxyZcxlwe1iFmfFSYcTISnwDT/UXxkdZ1SufEqYaifp0fmy2Gp5jk3f+PI/+UVMFg1aD2lY5h/7Avx/2LWsa28y4n8x8QAAAAAAAA", "eco": "data:image/webp;base64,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", "error": "data:image/webp;base64,UklGRtQoAABXRUJQVlA4WAoAAAAQAAAAnAAAswAAQUxQSGUNAAABsIbtvyHJ2e9/Tk0P1ka4VrBK8iaL2LbtbGzbtm3vxt43trO242RmsjM73X3O//ehe7p7qk7354iYAJRdyQWAmpGjcscMQAUp+U1N5z0b/q6vr/+n8cu1u1ebysBaY0TEGGw2/3fmd4sXboNqa6015c0a4OiPP/jwg49v3uJHUvOT/Gk75I1sGTNI3Xb/POY2LaZTtqppPn3Bow/c//AkQMqWYMNTSTrvnCM9C/aOuXP33AZSpgQdZjGTVeaqsliXzbqssmEtSEgEkELbxuBkl2Ybq0vP2Q42acbmBSAQg0KtldIZXPC717YiPc8RkyBjjTFo1Rp0ANp17JC/YzUAY0pl7Ut0jGG2+QbYZIiIILfPFuMmjJ+wEYB1Fp+96cJl+Zcsf3ezTWoBKY0BHtJ4cAqiRAgArD1+4OD17qCSbDlozAb/Z6aZhaYzZ/VbGyIlEPQ5+gv6WOizCUFtu3a1r7GhkRmvXr2SpCd9gUo2NXzVG0aKEtv/asY0y2fiJTbXiIz4esa0X/7zpDK/eq9UZaGqpP9zEsQUA3zHjMbDcUqMTBQh/0kzFzOvKttWSX95ClKQMet92MTY+vRtsBILUwVgpzdfnDx5yuTFpHrvGUf1vHZNkUIsdqTGR5n+rDdMm9koAibeetXXzO+V8W3h/rAFGNl0iosRlXykJ6SNDIB1r/iMpMurjLNzexZkcREd46yeG1tTOmOttdjssH2fI53zTKDj3q1Jzpk+XmT6t+NgSyQWuUNmkcwqk+m4p8knyDmbcXM8r0RigGF77LLb7tM06zyT6rgPjBgjBilJhp5VGgFG7vQuc5UJVj9rhwi5I+7vgCgJPLsUYuy6QyfTe++cMtFZPo5e640Y/r85R4pEONuHQID1/lqZVmXyvX9q3w/+W9m4YksILM5l7PyZxYn0fGUFg/r1ev3FGojpfh59zHhRcRbrk6qB8O6e0RsMBgQALHZkNl4tb2wLU4TBzt+2eIbS87NT1geAbbeBiOm9Z4tqfNRxOAyKtB0uZJZBTX/y+acf/XyKGAC4mPH15CN9jBQh8sh/GQZU/ZJXPvzgvU93hQEgFtfTx0TZ+EQKgmIwhS4kXqd1Q65BrpVN6OKh+uu5sIKial7ToNDzrvVNZA3yYQsXE8crUYOiDR7Meg0KHb+oiwxa25oxdf4KE5XidZdlYL17CbAmj6DfFb+ojwXvRUmmMrjKpsf7oNBnmdG2U/1wRzGl2OKs36hhyf1u6ukweWx0+nzm923heCwilPYr+tCoI+9tBRYH/vuvqirbNNuwr7ElqRoyNzxUt0+1QatS02kbkvRfpX1h6lw+n9V/R1tBKQ2epmNwHY9CqjUAqdFjN9hwTO0zTPsCPEl1ueS0YVUo1hoAFhtPUx8e5ce7AdKaIP8GD7NA5bxzrm5h7lPnHgApCoBA7NPMMsDK+juqUWAVDnzpiRfPx6APP/uvlfQPF6Pq+scefvSRR9cBDIrt9/zGALb4/2/KIHvywxtFWsEpi0n+eyhQ+7W2ZDKZFl3cA5FBfmtQ9Jp3TP/y8y/+YbA1w9lGJEdqxq1g2mXYsEWNXWvIoNwh/SwAk1dQ0lMeeXvqW48upobJ6/dHGgEAg/X+dp6kz64cjLhKDXIPm0cfJsfnu0WtDP1DlaSycSCsyS9tlLvGxXc7KgPt+CFyTZVdL0tH0jsOhUE8ux9+wlHPkD//SQ2U6vLDUyIGQO1ZvzPrHflUd0hMRs5ZsWz+zDuqn6cLFD3/7g2D/S+79AxMmkey6W4DQUxth44dO/eovmGVZ7B0XnukdllO8nDs/sOn390JI4i14HO6YCl/3wk9/2Qmm+b2yI0E8RURY9u/p+Gi53T0WKJeHbeRKjGCmFtze9oxZF9Vd5vlvKb/2RwW8be4jyFTLhps+r9HVz++WpBA2fET9UH7qTfQb9xGYw2SKPZzeoZcuaONkFQBftCwMfvHxUhZa5IgqB23hIFzfBwRkmlqdktnGXRl46ThVTYZFkcw9Mrs/gCMSYLBhPtvn0UN24x7X7x1AmASkPdpupBleQkOPuv5t89GIq3pP0M1ZI5PdwUmHn7uS6vDxC+qvYCOQVfublJA3U7tIbEzGJNWhj3rd5XIWCRRTI/zGDpyJxgRsRI/iyOYDpvymem/blEHMUigxZGeYXc8ude4Z34+H4kU9Jy441v0YQOGbn321O1h4pf3LrqAef9ZNwvgqA/3hE2ApO7+SzVk/LMdrBWMXAuSAESf0zPYnl9uec41HQxgkVD7TiatwaJv3sWePAACGEmCoOPvDLnjJCRZUH3JPfcuoAZL90F1gvJPpQsV3ckpVEmSqqLO0+mD5XlWLRItaP9jwJjhu5cOgSQHqB47mS5Y9OS+sEmKcJNvCZZ3N27XC5Io8wCD7fgDkm5x6dfHLqMGSbXhkQFGEgVYtFtOH6Tc3WATBqm7KKsaJs18eChswixWX8lQez6NKGEGLzO93Ifpn69OgU2Y4IVpp9xFFyDlkr4QJN9i94+8hofKfWEDgKjTJXQBoltyOmzyLMZRGeIsn0aUOJHuJ6fpNUD66HiYxEU4gVllgD13RYTECwYfvemX779NH5osL0KVJC7vsIFfhYe+cRJsAMRGGOGowVE2XIpU8gCDTZoDRM/6Y1GVPIP+n6cZYsf5RyEEG5IaIjr+c2SdJA2o23CDWdQA0ZEDYRIHXN7iGWDlXbu2R+IFdTMZJMdrASPJEosh765kkFWbLumNxB/5JwO+dM+ukUmQ7dPzKWaCpUp/EJJrsNbc+Y3KgDv96YIuVZKYQQy9kr+fCpMMQY9Hb5xLDRl9s54Pm4zcoXM0aMqf+tVEkpTI3MEsg64td41EJAmx9ml1YSO58GJAEmAiWzdlJTV0WerdG8LED8DwJiqD77M8TmzcBIddftAUepbBbHZ/RMbGSpD6meXS8ZwOiLmgZgbTvjzQ66drj9tV4gTYvb5kuSD5b7q+GyROgi43qpYNcnFdvEznY3/wZUP/+fZsizgb8wipLJOeL7aHiRUwmRmWTedO6Y0Yi1lz2Jv05YNs+m5wlcknIm0FvFjfzHKq1N/WggEQRQBMZERESmXabfk7y6wqp45CFAE48IN9kN8YIyUwuJ3UMkM6HmiA1LGnfsYz1j7v+denvHkeABgpwUP0LLtN3A0jjnmMpJv2M3N/GTt6w/Yo5erDjqMvL8qpY4ev/x7ps0oy63KbG1fdsu4aIsUIOpxTbqjpAU+4tHMkqZ6tZ9IPImWKSJkb6Fh2l6+kskhVrx+f0AWwpiDc85fX8kMqS9mw8t2J/0PB9phlVJZfZcmzjcf3h+QzMo5UVo5KKk8Sm8/iSO9YUWp2xVbIJ9LlKFaazfuv0w6SY3F5S1YrDNY3Tao1+a5TVqBNd8HkuY3Lfqs01LPpXBjAYL+n+x5PV1mQWX44zCLv/qs8K06nH0UiQBUOZCXCjyMBxPZ9rBKhb3yrK2CwAZUV6e+9YLDBMxlfifwzfVZ3WExiJapcMb63hcWxXPwXtdKg51tGxGDrVwZcxmzF4fgRIMi9oAJRXXF9dwCRmfSX14qDSo7KwVXMsALRv4fnuVQzWoHwj4F5LtQsK5GmIQAsbuVfv1ArDTJzRBUA+1P6iLvpKg5lw2gAOOMM3FeBkH8MywHsPVp5NK/8o1uOrcajrDQ8507cqSYHFmcs9VpZKOdWodUIt2QzlcaKbWqktUdZaXou7Yn8Bnuf+yx9hbGgtdwjma0wFhaSspMqjgWFRDjWVRpLCjudqyqLzI89CjAY+SiplYPXb/tbaQ2C2mv/ZuXouLwrCoEF5lArBOXinfepRsFSt9myCmIBirTYnI6VoueCWiNFbM2Mhs+5ODi3irfComBBlxOb6ZwGzTnStZn35KJtBsAUlnvMdFKdcxoo58nJr9E51VJpLjn5iStRQolw4HNPtZCkD49zLktOfryTvYckNce7ovJOva8zYKQ4wAK46pmnHlvBrHcaEu9J8vUbq1CFzo98sOJvqlJJ730e57KezDQ3/bEqPQGRtSitGAMAB84gSZ8/EVqQOu/IN5998cmOMAYiMHXrz1B6zn6dpPfet5Bk2n06on+3oUNqjaANjTFV2PX7797/g61qAui9987nJcml99QCEINcA6DLHY2reEu7z39aSJJ3PPX25Okkb0M8xda0w8Wzp8+eO2fmfEeSXlW1GFX1rkSumYUueeONqbsissaidRGkho4cs7qpq91m9ozps7cCMPie2x84XKwxMciVKFVVVVNrh/zq0hnHXFWv6r2qV1Xm9SVxvOT+/7/z7pR333333bem7gsAEYoV5ApgUlVVKWtthFiLoNWajcaPH7/ZawvnzFnBwnXRrEUPPshiVVXJN0egYGOMoHgx1gpEBK2KtdbEJlcAgSCv7dip3cbLF8z+beFV0xqWzZ63fOmXvdp3Qe9pK51zWiBJNs/rBysiRvKj7SUnsSYXAGS1nt3W6oU+I1br1mONPn0ASKrL+yy8pbFh1UtdU4IyKyKCvAatigiAEVtvtu3XDf/U19fX/1v/72HD11u/L8q0ETECY4yIMQa5AgD9xowclXdkCgBMQAAAVlA4IEgbAACwZgCdASqdALQAPok2lUelIqIhLZc9cKARCWJEdyBVCnzb7Zzk+u/WsTSEXZK9Om4E8x/7Ver1+QHvc9AD9setV/tHqAfrp1qP9j/9H7Ye1lmnf9787vir+Q8KfKl7u90/7zzWusfNn+bfjT+N6BeBvzB1CPyz+af7r0u/r+843X/X/8L1CPaH6x/zf8Z43f+h6gfZb2Af5X/Wf+l5V3i1/hf9b7Av85/vH/h/y35b/Sn/cf+T/R/mT7g/zj/M/+P/N/AL/Lf6v/y/757aHs//Zv2Tv2O/87n39wfMnn3n818Ell7g5GjNTAxQXc0jYDIp59Dilarsm/iFVLJCGHxBy7dn+0vHM4r8ElR1OerpnEe4+Ti1pHXgmQtiVVo52S2nUhvSO6uibLh/QeSCkzzWplPtN8bQqvfETbx4YEhIzboOBKuEWTvJfPp2LyVkdRP49E9BukBZgTT7RfUQwo2U/6n/up/Gvy4J0BSnWnr2n8Bc1JBqWZ990wcyLOc1VO7ETeQCRH3W/WK0X+xkIPVY/eNDBP+XlcQiVGM73GCfptyvKCUUV4fPlRp8osdkwt8dQMOGqI9U36VwatwUjC60aqB5g2/OB6SgCjbFQw5/Vbm4p3znvlmBGkPPJwfrFrjTve52/ae10xF3q0I7kvylA3Z+NAXq9JOdKJjibXcCRGb0FBtR5q95/QjoBU+qzNQSprnqvzeDRmeOAd1aqb0leDBGbjqRsd/r4mqZa716d0ZEpPUlohTU4cV1bRuq0EswAjoGi/39Fqni/pDQBrZzKl5ciy3xNc8LHi9oq+NiZbHmu+QQdGKTq/3cAScnyVPJE5lGheG3/Iku+6XJlr94l8mZp3q0QMC7e1oAzZaZkLWJ3XSNpB02YCs46NqNGgHpzXZFM6GLDjim7EGOab7NmVhamnTjOewwVh/T4qwKsui+w8el1BdcqriBG4qVMVhCMOyJUZ4HJvhQyqDpXs9BCfdF7DScXlNsx6tHRhMT1qywepuiWH4r5SYBDkz5TULptu6we6QXZo8Q1M4NRn7G82kWcNRiW1bvKarIPTBCbJX/g0PaEBGkLR4zGdYgT0XxKPh4P5zzBY1fEnphIAD+/gbTN3AKInzK2xmqBBb2+1VFjQqKcxH+vtoQhxT424BXuIArdKhrKyi+q5DZd1WLmXwpEEHOpE+/eTSDvfamcT0uMcDsMunxC0URQc4at/hq3zAI/PavOaOWMDE6bb4BXd1gRZBsAx+GeBPHGkMi++IIZcfYMDCxfW/vIHoIZaPmw+PtEuWrLBLsXuiiY/g8KnP/UoXU57jYjIOTo59DzneWYzX8XSIvcVGqLbu6I80zhEVOxf82xiUP86/+s4xQz4Sf7sXuNvypkCHMdKCIslb+X3QOk91tei4jCBEQV3jZSoSzOWCe1NhvQn1PIazyVPX5aNsrgZbgFvzolorSpNZwwXBkAUEZXOXGjMAlj2YH5V/DYYCcnLA2Sywrx4+5dgymTHEVdqVXjXIEi/RH4si4vn/6U5efCOt6bqOJzDe5I1mdN+7yWgV4hFd61rw83moCipXC/OVkF2aw1ujDdjU/CSmW7nVz1Wi/3/TjSHngGZ6atdqpxay/+Vfc///jYj1WXXTxYQBT+VKuNWjE2OZD5iIcdURKONtS0waYB/0B7bWQK/Q7YIzOUlIUrVcVovWj79CZZdFg4xrMS5IGjvL2VsLVUEyGteB1afWdb8HhWFkDhrDQzmf/5ZYLtG3Um8uBR76umVZrtqTnCfEbdit4kkz7vOU2KsEG1ZNKf3XXE7YfE3dvS6ysje+lFSFSDO62zHp/6S6+juBV0h2n+fL1bZqurw4Z9VzW68wvyxAz9sTWRC9SKKaPwIj2S9kvzbWBXBxxW4tmhpQkV/+9pPg8ykBtzwNeKFUaf+btUbWrj78FtGbEdUt4FGyPNvEg1Xwjg15dqGJm8ZMluhthnzr9k4CkC8h7IUOdkDN62+meNtTY1Gx7Q/KaP/hO4fYSecoORh+JvagHSID4rJ1x/MTICLBPn+leLLSUBmpTzcJE5OmNrqsJgN9HGdaKguZCgwfdCa+kxec+evjZCo5iZDO939m+50vb8ey2pO+N1ZIjs+Nqj8/4W/zzyS81GubY7vUb8q+hA+DhblQaHXW4R6c8SgVfib4mQ+teTEoilAld+ZvHZ7Jt8WMkvz1Y+WZXGaNSoqOVQ1QTJ0Olq1nfb+/NNt+rbrWwZuHbwmy+ziEdtLCFrQpAlEMRpgKc7lDBjDoim17xQlf9D7AeDLSz8i3P7l/eq38DvmIaQv+OPNtqmxsNk870EMDhMUlxyihpiR7jtpEAJ7DyH+HYYodviOoYegkhuLV0P1XC2lH0zLdnEMk9Ekx2VRFWefbjwDro7tHkX01ynKq2X/w0SuSZm2XRVsmCT0gQ4hVrgAStcaVaWqKhed3hm7lO+dzr3PezhuJxKHaE50oqDPHugUWulbEiRp6AUMso1v/WE1vio7up4GgrMwWkmswKJPuR4bvz6uDk9ap/BygOc+uICovy9W7vUGoWECfesBy/MEJzZDaIIbFa6rAA4Z3YftM/ZDnzWGaI1Jo0DxnTSegD1npME0edhZoExiYj4iLDn+yQdMHbcFXysI0r5bqtmr38/vuT2snC2D4NADE49xuDhE11KJ20TnVLGTOrbsCx98HxYlLwu8ekX33C/gvcwNIe9/W5zztbM6knUn/z0ofylxSWqUGSCpogkJCFpY4RjSGmVJXVh5v5RtM2I+JQMELHZheH/K2/IoabtX47iAjSp/q4OOkS/mcX5HsEmDz9aqXzr9ukE0/EJp/KjYcaw+gfVdTA7R5F0v5kC3BqtjRDhD/rPBjOsR0RW/aCGXPEwI/6zA0Mf97DRqm3i9Q7k/edFGW3HC228ORTqQb9S+WlwLGmvlk++YSXNrqd7Qu85YYjOnZuZ14VHeEoFpzYw/BmcN3r2PkniNQJvxQx9SoKjNghvuKS7nSzMcVRgyDbxtXsm8M3D1/PAXziST4AEtDpmE0BLO4YP48YHv0Ipl+HcLPA2pInenz/auaNNYMbHHvQrBoeUeMGj2WSiV7n27TeNG1TiJB6nSjXgJZPTfKABgv6musa3lqvLFw7HimsASui5KsljQZMRvhkeb8RsqXpHyLASU0BCy4X6JqaI5HJHWOF8XJx8zJot18EFhnOWSr+ROwYl0s7Yk+vKqaRa5ExHWnXN1G2KMzLl2G/VimOJRtUqI66RaHs6PnKmnCXlS4q99rR8n8ZoFc5649/uz+65BsmQMlCu3OTsOmWqMnG26rLA62ckCoS1a1Acc9XrJUa89dOhwi8Velz7aZQOm50UG4qaKU6xA+6xXqymzxjOpHdIrCnVsSemviV3KH7sqNIrPdlHXId5csNyW864m1kFmSUQFa7LvnxMJfAITc7BQiyOdTd0T22oJ2bnEO/mPz4LOpRrPlU7gaYAeYbJ5DqzJmabXPCiCwLsOnvRgpNIARpyTH90EzrW27Nq8JDfp7iDbmhgCP4aWx7CprB0GZbgLkD/W55bNa5XXiB1P6vom8g1Y7FYAzc70+BTXeyoCYnAxlWoKLgzpN++O86W6CJiJ3QMP2/ywIyTstPmmCUqGg1Cd2g05kmV0JCnOJAezO4gwsBrZqZogsrD86gHhV3HUTuC4AKoogoyNXX7FIjJZPYdmxtzPAqnragp+AvGzWagKd7Glf0KLMH2dy2JUAaRj/VtVdPqzcR5zIP1lGf1BanH5c33X96W59BZjqO9i6jrOOMF76SbhU6ROEthPiZJbwGmDW8EUgvYyW3CDTsdJDWkhl8qq8jLzF7dSpdOW+e5LWWSbL2fyi7m7JL2MN8N7hJxng1DSvrJujOL0mVLxMhHgXd29oJX1PniXY2NVTNpkwEB/OE87EaZPLUww90ByUCqvY05+dx1/qELKEH0B2Nfrz/xujDtaTzrew6k7xgz0b7JvC517n9O+3VwxqFef8qkTmFqNPUKJLbAwVjUyNXGc51tCWtmIh+pXgnsBHwfFgocwKnVEAqxhyx6XVdBolvE2jBrKE02TqVsW1Ef9Pz2AEjO305MN36VMHGPZg6MsuVZS+aybntIrQPQOAXvYxcjmV2v2OqAFOKwugpaung93uwXzGWy7tNpveoyBzCHfxhn6Vv2eUe12yzv+/KQbm2BAhQa7+qfwPoTE2keAjavHAhE5OSAUFW4lh1vZbenk9f3xlhknUTs1/SnpOA4gbql7P9v5XcibKXD8KJlJQ/mWP1MDLcwzKEAjbLqwp4cgwtPq5orj2swmxHaTcgFsYbByp2APqMuGrWWAAD/vanN4/7v5o8PxrihYx7jYZ6QtlpAu4iNUdFbn6YRIuhdjC5DuPzIWJOn+gVArKhl+/yl5M+6Mz5kvx1Eg9N/PqHpnw8hDHoOeu4JEM1aQl3AX668qXj4ZApMsLR8ZjIbJzzD0gR6GIyiFef5BtM6+vQt3vJsSh88Z5C222E+au+D7zkM/AU3mrUCNQIqVv3hPMUtvy3+LV6Zf+bBwAALli8tBzPX39lVxYLqfYh69Xm0a+gSMMH18R02Rp84SW+WOoQgRZW70Zm9M2Hov3L64uR+/AhynFixZnfJTatnKILIz5sBXnXv6z+HYqLgRs+SGP3qYKrVoDyh5M8MuV2MJ3UIrJxfwfEU0rjsrfcuDRXdywubKrCH8Fy5JnnDEZ8CFyKXIPAIS+ZkkY9tzbhs4aVJG3C4Nn4Tmv2ouPHVvgjUvFMJS2eObCJzzoOFnQTkuIRgISuyXK/C8dZRk2Exklu8JV+iMMPSeGBeyDO7mqbZxp0pFB/VipIFLWZF42G+cVQluwyZo5Ky/hO3vV9lCHxsjeA7mwbqlz5VJW/ClOlRbKYX7urIDE7vERlv+x9JrdTW27akB7gKwk71G2Kxizm3UCuD1jtRn4yRol7pSZholdy8iCBjKHLNMXzi3iz/QKqYG1U4uE+S1QwevQYkr/1As9F+C5lhV+aQuIxw9BqEEwjIBMYWKYAZbvegTbgZ1hBcEjn+Ib94JHYkPgslIncXePqS/dm1HFdnZaaDxHvRjqaup8P6dGJC7PcvbZlx+Sn3IoGHKdDaRMdxc58uijzY/ztIquzzf7bH3hQ/jsO5Z7lsm57I6BqHc/yRPvjfAB7Dks4mvRcngq4oK7FjKraWJbpE6ZQNi+SrDNJHbghqM+QAYv6u07XyJv5HV05cO3KfZW/Bbxj+NKWFFxrj57UYllad84qtsrAMiF+b88oMp5/ZcK+T2e6GKHQXdnS9TF0dhltnEmUZYTxQ9F+fD5f1ZtbNgUiX8TO29XLITZyB69QB4jKplGnj3DJKP2eNIQT5OEZsjHIB1AKNFJI7eYeCYfftWfj4F7eUwIXftrBWEy96Laxpw6+Scn8YzEXVmSIUkB4k0CSyQFp6/qWSdbvDFN67fNOqAmaFBmZzy8phrZXtpKPTLND3xLX59jqtzULAX5VacEgHiYRnOv9rQhxC9NPDSonhIrNaCsltjFEYVEUfhoQdYXW61Bu5MIgaljuwUJiidaW50SFyADJ8GegbsqokOYEz6MDv66JKVo1MyGwFabyuEa+pVYU04/p5onP78pyvx5gYFn8SDnSyiVLW8niHCAz79V7h2lzRv4vJMGPgwBSOPCGeyiaLoyz4BdM0dMIRS3dC0JnW0nXM3Gz0b9P1SGBV00K3OjhL833bSw/LBK6PVPpB8Woh3Y7IjDXEDlqTeMUs8QgKqWUmoVe95v36jDHOUBN/yqXmHnzkZoIgoKYs7uiPbwIY5ZHfNqjdeHNsnhGSwZRMNt9n5O2fnWnWt9ibvHTmWe7HBi8yAkIjopCS3sYOUci8wCpS8W0n8KKAU7E8hddCv43AX5U4dqoyXz5Ivyqb31d1XExTzHy7yEpsTMXxX3tsheKBEANLR3zbwyf4KCkAgRFmgrAP4sZfSXPnCz2aUtgJqp4oTb8tRVXYvj5yC09cjA7JXInqGsgVEijpxus375xNYaBcCinhYucXlQWC78I1i5PPlV7Xy8xWjYbcNVYJXXKNY0fmubATA6FdF6qFA9IzIELbAatIqAR6i8EwwWrd4SSB3Ey3TOKnSU6clAjL76YKarzvQhe0meerDKNhJsxWWocVADaLJvfseRTbIJn2QklkWnbG63KTQX1VVTr3nt0g1sNFMY5dnLUIvvSoZAsXTqAjoiTppusgLvqD54VTvz+xPPW9bCmpor9FFa3vdmF+vdf0zX5GOm3UBi0KRBU+IsUg/tdcrG7z3DxGNYDcRlI7IsIqI10ZfOiHwFwnkqMXsHdQ6ZjSe9QZ0mZux0zIZvXaV4lOAlRFr4T86/PjmzEi78li13BOZLXwHD0kxsKrbRZh5I0jpbFqhfcIzJ+jVCm4ScOYAKn7qivXssLu5sIANAsybj7QIHlea69X4uwzjocm8hS9rOGMlwC5B1B3S4cRc5jKH16Nuejrk6Z9ZAA8/MAWR22MMC1WDKkhbqoskiAp3QqC/s9uf0pTmqHcrj6YYqEW/VV0k2aYRKMWeXCFyr6D1z6NuVWT3AyzbO7AFaiPyZWR6yZjoE9xFPcOEcjcbNXnLixOOvNzzvF9uetNgdJhr77HHa35a4eORqjTqVdtssJKyuPVF0vUQm1qSxhtJ71FP2uBDt6l2r4G/80PX0tXot/O98Q6OQ+GfMThAdFrWBUYqHiFTAc34KsuO2tdi46b5Nt/JQ73sYxNUk8Gsn2ndVSmOK3VsUQbhaCdqCLOq/i+KgPwTwBuZ6ooecPLsWncSlzeprvwGE5qUJ795fox/MECdtZ4t7uNFWn1DokvGTuCcpPJltyABI+xUB6UqusRAdQ/49V9wTG6baJYGc59RpE1HCtKWLfW7PBC9Vr0rpCumPsMj/Zece6ur5VFy/e2rXago11fLz7YyO09k4sxQSoEZ6bFXtIB97WZ0yVXsSLt9/Hlu6RPblgq2lvo+5BNzKVh5yxTN4bDmxGzLgFD2aMyYxIStCmwQTbGe+FWA73c3ZsIb+cpys7jKqKN3avo2Y41HqN0sTnU4RzL25QdcYxDbFJGyQ0RQbenr23sACTsLKwf7Sz1Jdyba5wtp3mlknY5fDKrWoebIxFd+JX9jKWl7PDf1U59YFepiMSPp+dz/GtyNJyz6zbBeabghNSDK0fw7vBGiT/DqJ53LiQXpy9jBoGrHHWsbsKlIw3A2t86lC+4ghyDs2LFr9HytoXBrj2rCnFj3fA1Ly5vxRFD2E4j/zReP9dOGHcqG0B7ElVh0q6fcNQ2twausIdPihWBWXoITHWZbwTwkxHhVZpN9pQJXKRdoIZvNuUOcAKMV5EKd7NCdkqFyhd7anXhATNeEvt9+9kK9775e4jYDfOLm3wxO0rbXOOzk0Nwsc/nNcV9I5/dE/kRVen+Bt/NUdW+V/78zaBs69gTLFE5IB+2NV8wi92w9mqt1Q3mX6FnKqMfO1BGPKeBYzA/9xNj5sa4xvN75aFFezJvFo0dmUZhNQuIV8bdWPcufWDi4fUwELbbK/RVefSTHZZaIeyJNyx1SiePOFZPchUZvceb7wpJK59YuM5Ii/guuzmLF/CQ8B9FNqNozj2y9cjKJm5Im6R124Kpks6KI4RGcSQ7ssixJeCHw3+JjRFyhHdeA0fL0KyiQdrZJESuUdB1HyYP+QK2sjaDmb8hrYS4XWx7RKQuYuoCCDvXpR1K3ZxTyzzZglQd1yywE2BY3vCaDg8GSA3siNjsSwj0hNN801T79wygxkWs3+0doazivZzuV3XYg6R1TqJ2SPUoD9KYWStZrZFGiiU+rhcwHO90jQukYuq3tGvKxIs6Rf6EtzahBTqLOhYkkoi4eZDPVU/Pc03+iAIWSpKKQ1bhWxEnVDKlOSZTJy+v3ftGIhWdbNdq8euCUoDpDNv40pYhuYMyh2JYUs5fnYDr4rzbwAOOwC6ZlXbQGEnW+Rh6QeBX22/AvOVkDzFidr9PVGOKDf5q87BVoOxzKpFvW0RrFR28XG/GwUDdgZ/fDP/4j30jfW/jwOnleCmTSaSQAWErK1/MOz+9RRqDrnT+YNNuIEYTWfX4U8P7BNo4QCzYE9lxxhIeTfATQvxCy8tkpIkbdns4zJm/4Tb74x4Tn5BGxNHoSrikRZu8+o1kWYlB/O06mNsZUyM8I5JkzecJc2c7DbjQlfI3kjiwTHlhbzFmWmINHvbEpf7O8hzAk+Y5pwyBmGAbng9BklWaSgkImZr3uKGmDOqpXrY+yt0E9lslr/4IyVwmxzLfftyIOCN5u+pmXsrIavOl2YEwtoLLMfaeZIPQdJJceNF8L7aF6stvH2yI0wr81E9z7MZnoEJ1EDgN3rtLmpVFzzFJgM1zY0hPY8r5YhxC0tZdQCN1V5Q6MlBT5d7t6tT7NG3nza03Rh711OHiRFX9obCQdfXA6B4RmElxNq5iVC+/8sFFC/zvHocNJ8AMSH3pvCBwXRy9fVT0PlsZZmAlQjJd0PqFyA6qVvyCGolbmiAomNF5kCk/62W4wxFmOM1ETJM5rNWFKJVxo4FLLX9TH9HOTGluR1sqZ++kdeyLXGHjsFPp6/P8Dylal8FhHgF5kp+cE2DH4Yea8mzQSlBHeW10ZfY1q4e1s36yCNayb3RcDuy0Jurt7QmR3rrpkO6eFJoAzbhqB0TFwyG347XHeUI8HC1fNqkvv9WauPQIzSGn4BUQveFs8eZYVoqldCLr7SqKRbX5nRot5iToBT7u/ADx02Lqq2tz6G5BAlkvNKL/ZUsm8sf9bWBIcDxEpo/lUKvbPY7FVWCi8b86UJ03+T9bUKkfiF7svimWsXHEMx0d31JifavxxFkFJL0Gr/pDZCq1FclaZETxbzaVaiaYYvuYvnUZkywoR8ksE6wlm3md1gKb90nwotoqyB2YzMLaRoun0t/oAjiX3TpGKdzfjYibiXJYdmbTf21+qwWSVSF40Om5MXluCTLUFNM6Cz6BBSnC1WXDp7koXPvi+kv+Y/+Zf15++8Zg1QXCl11ukONYFmzrhaw8+XhhlVujAye6LLzL8NFT6YHqTgp37gRzyzjkp2SAZv9m8C0uOZQcEoUPeRBuPUQG2a09j3zBV9iGaek9uvA9Doz+aH74fIRMdjoE9v7TQdyn7jEsfc0SWinik2Mz0qyGg2GGAnYMVx8RSRJp1YBY609JX/yjvzoepfNwfANE5NPj9xV4jd0FSe0IaJ/xH9uEqokq569qBmz8VVpoIkHsLduv0WilkcYf+PIf5R8SE3y71S+vv+UJWe5VQDXycvM3HLC28kOoLyvyPgAwiiIAAA=", "happy": "data:image/webp;base64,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", "idle": "data:image/webp;base64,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", "jump_1": "data:image/webp;base64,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", "jump_2": "data:image/webp;base64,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", "laser": "data:image/webp;base64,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", "loaf_1": "data:image/webp;base64,UklGRkwbAABXRUJQVlA4WAoAAAAQAAAAswAAeQAAQUxQSFkIAAAB8EZb2zFJ2rZt+3Gcyapm2Xbbtm3bLLVt2y603V2ui23btstIn8e+bz8iMjIz4ozjd0RMALJYnHMOeR3EOUSqT5IkqUq2vuqSyy694jTkHvnErddOXhmCOHWJT5D/LOY9Yb1BQwdOI6k7D0pWHjbAJz46cg95bNKUKVPvfze0hJBay7JFixY1hhDSxUvGTqz7qQvi0vvEb3bCsUd/wfaf9wFbJh+7m/MC56JAkDudJNO82oqZWT4jjeRbAARwTqTsoeL4s8+e8Kmmwdj+pmTQv556fj33wNOroryLiHNdxvzNIn7sgGU8pWf/lXwZy/vSvIaQplYUFgIZgv06fyxc2XJDR44cOfxNKotZSSOf2aNGpCwJqr6uW7p8aYOx6E25bFUk5SjxV3/XzJK1xq/2R1KGPO6qazYzKw2SP10DSJkRqd3t1Lvn01iyKZsPqYKUFVeB1RqYGks5aFM/78T7siGoeumrFpa6hukop4mscUpg6Rv/OL7/yoftXVMWxAPXsEVLjww8YF/+0wtSBoCDXvg8GLPQwuc/h+97ZJ04513PzR5jpv7SWzIu7wFpfdDMUOWPnZFp4jsPG7TXnK+Zqca/jxzkEsku4KDmZUpappCB5wFwGeWw/h0vGy0oMzbVo9Z4sBckmxIczWxWPnAjTx2UUQ6bTp/yJi17SP7VZM/CZ1LuxjdZJhkDX8wqQY/5VGayBXs+m8TL0Kl1atnEwBel0mePAHsuZHYHPoMMdhgy8V9Ms0vts6EnH18NyRg5iDRmuHKm/dUlW8StPOubNDDTjbp0CFymoOofGjM+sH64r/DeZYVg8OZX/0bLOGNdL+R675LEu5JL/DNsVGZ//bX333/vpFOQX0pMgKeYsmx+ud/5c+8577BtUdqCEfu8ZqEshFxl3i8HiJMSqug5icpyqiGkQVt++vTTL6at6LxzJeCx7W/LzcpK4c+gND0OZJk21ZRfjR4xcmTnxBeboNc2tzGUo7whDS06AiVYvd6j1LJF0njL4duv7L0Uk0jfBTSWdSN1NABXRADeo5Y3hmDvzHnjSPiiSXyvy/6mlbn8L60DVyzAIEahhiY+XVMhHee898nZt9/fZDFAUpt/6APXMSKC3N8Zj8aW/XqJdAiAc2c998ILi9M0GsiW5hud75Cabl1eZ3SmvAmuAzwuXPrX0pCGEBfBHlt7BZH2kip/HeM0NG0O1y7iHIBR35nGCPWuYRDAOdcGAKOnPvl6YKyehEQc2ijoucFa5zNaw/x71wKAEeuM9oUkODs0WQgaJcZfd3JIartctYR1q0IKuYjKeG389afvvvruV3LuebWFOGx+39+0aGl13gNDICjUIfmWGi9Bnz5sly1XBypEChCc+nIdIzZwWhe0VWSFAXOoMUNywZThQwYNHNB/YHU+4NhF9YFxa+TCBQsW1NU1n5sj6D7je8avMfeXT745NsdhdKDGD7lgYeO8deDQ6omv06LH+PxNO4yoFpE8K246pUEZv8afu0OQ12H15Yxi4x/9pDXZNbVI+n1kATiNsdz4zeHw+Vb5HzWSAi9DAsBjo3lNjOVUz/T5dmQ8pzwdPs/mfzZEk9pH40QAiK+ayxBJDHwtX/Xqr1GjSWcnDvCyVWPKaA6cDQAOW1HjSfn2zj0guPSjFsZ0M8+GxzvUqArhLHic/ppaVPEc5z02ZIir0+Cly4vUmDJ+OFbwKJVRrfw/MCsNcRXCNOC/jCxyGnDTr2lU2cEb9oOg+/vUmHquH0Rcly+iKnAreI8dGBjRqpf2ch7bxBUDz4fHttF1ZXxpQ+MJsWVcusu6neGxTUjjiTYRADx2IC2a1B7PEXTd62NqLJlx0lpVAgCPLg+xRH7/eTgEgFTUbryIFkX1Szh7lW16A4DD6os1hpTjeu20DvIn2JtRbNwAgDjJEVnlyE9pGWCpZpvyDiQOhU5mC63kMl9t+VAUkvizlMYSN/vr6pc0WIZZqFu3IEjF2lPtz5KbX3UUMz3l4r6QQpDgFE5daqXFpoHH/PnZX7RsSnnO4IkvrtQGcb222C9lCSs/2GRDv0LvtWaaZpPa/9dFu/bd8yUNJRP4MiCofJ+BGZ3yYlfVNvHAQ0xJtZIwNn0wGOjyLVVVs0ibeB6StgE+WWta2hJYomoLh0LcqOGXMKuvGSWuPSDoNIkN+3yXWimQLcPgAOz0+bvfpmmaarbo5+8Ph0P7egw9YDuM+Z7NQYvLQvjnzdNWgcA5EWzHXDPLDGNDHySC9hYADtvMIWlmRWEh18hDBK066XfVVVfd/B5Jy5sNA0TQ/i7xSLD5nZM+YV7T9rEC8s874eiBSFppdew/vyxm8ZoG7RCr64+OyOsBHLToz2UaAmlBNUfVCqBqyG0JL59w+qknnXE82ihJkvjafj12mzdv3rwFDSGoWgepkQzafoEcCNdRcBVuhZGDDiD58olLWWBoJcxj6/cjr/dSUIFDcsey45XTt9zqfLa/8setqlG0d8/+1wkYN3fuh8tUF78593eG3FT/2GTqnBkzZ86cOf3f432l996jPUWcIHfYjJkz536jIVi7afNHJwH9Z/23SUPQNmlIw/vXoUjFOQEAB0iv38gfBlb0uY35l3RBsbpcAQTHk6SqagjBCtOQculaqPAeA5pJUttKknuiskhyRUQgAhwwfvxBAHDMhLFjx46dcESlFNhB+UUc+p82duyJyvyh0JTkJ8dWi0Cwysnjxp8+g22dddr4sf1Eiqh1QV5xKPGuH331xZcfXnl5Iwv+8KmXj4BDgXt+/emXhX721VEoWe+9BwDfaimI9z6pqamp9cCNj110+WWtXtIVgEd+772vrK0pvLbKey+lka3eo43eCYoeAFZQOCDMEgAAsE8AnQEqtAB6AD6JOJhIJSMioSwVXMigEQlAGZF77X3yfGJXgwr7Ivp+3GHiwf2b2mfOm31X0AOlh8pXNQP7r+HfuK8nfzPhr5Wfh/t5y+Gs/8Tz98P+AR7E/2fiL8GGzPoKezH17/c/3vyOdbzwv7AX84/sHjX+Ob9v/1XsBfy7+y/9b7t/pW/sP/d/nPQH+b/5b/y/6j4Bf5j/X/+v/hvbX9qH7Oeyp+2LiTOCZ6OD40sWX45GVFlLl7Enkdog5hubinkTcWe0vH9hq0i11UPTngf3UozqQTK5jLZwgxx4ZSXioRlNitsFTttheJpRZxC9lA8HUdF7HP6q+sIBCtPn8xBpkycV6gvICMPYXQhRg3Q+dBaXDHr9sMV4+59dXEJTIdeXS50Gs0tE8lI64jdEetDlojtM3adfS/lA3Uif85NA3shhEhstUTk2oheJnVbHOdRyKDdvi/J0PTpH5BdEDWtmcJhvmCZjluPX4F1BO4uxeNuCfvKBLPglXF8um5S0V4Pyn1dy19UTnz7m64+ecV1dpjx/y6ISJgralo97GLNMbR1lHZGVF5GGtE4/Mr+olTgSGjWnT/TgTZEf4jbbwGAS952XwNhGPVsNMUnc5vGFDoUlIrENir6dCU2Wh3u6ij8OrcwShLvwqUOMbdIyv9lsCenNGrKxehWIw5lu5eSx7proPaFJEsVvpXG1oVbKSwphIrCtaBgXQuzP+o0HMrtNorx1s+kiwg5elxqoLQ/IiK72RAiyfIYtm5xtLpTRAuUMbPj2Q94xTJwZkPSj0/7SW0/h2weTjtHnp8tGf26mvhIgkxmto4gxJEVz+1AnrUu33hETBI+w9aMLBPY6LUqOwAD+/bToNP/HEU2URHzWcIHpbj4ZVKdprtauVJNHNIv2GdP0ExRh7eXhbxI+qkcsNtaQGOJJtz7oabd86C7vFpmErzaEr37+APnnLY6vyfOluTPAFKOIRZHTs4H6eBXnNEGR3tGvPUfVdW4BRW/hGwzciNDUxT12sH8MxKFmF/Ysdj3u6d138/NzaKqOD83swl00QYCGMVEv+kun/Wq+RYXcHYr1BS9H8l2b7y4RrT9b/c8NsRUkGNRESkBi2VEp5X9kWrVw0V50ZlKN7dfPr0v5FAXMif+INQjZy/+5Wn5aST0LAQreFjzBUkJlR2nZUgdeqL2vnKJgy/e3n4wd8nHfg/HaQnIcS3kh8QgCu8hhRTQWjFpiLamm51jdeSCIbPxkTfe/izGO0IvrrbNTOF9rYCtKemDXO4jai2fFJf4W792ZfIaw9KqadKKy1J5n0Few3P7z5zSLdqHnQRzPMQDr8v46tOm2WY90fkvNgYECb4H5ujRxMtWi2TJf5q0zjYIAAFMOPx2tcHTpNUg4TU04vvElP4ON60OARHq6mhJSmw1mf/gkCyiTVwJFKI+xy49fqDAxB+Va49TFhI/cA6msmuVIt9IGgOx+8i7ehuBaBLxEOZzwIfIzQ70jV+242DOQxFwsk/PBd8qNJRUh2djd+d+wGjrd3Hd/iR/dk5V6VxExdq+bO4GfobIAkNw1kEn40etg8D++WtvcG/izU88zE6R4chNuTyzm++mnsbM3X2FhhUrBso5WZ/xFwu5KvrtykPsJN4l+fL/wfF9Nopa4APnmVytu8rBWtEfY/nokrAyXkKLC9VHfn7i5ZxHmw9XFAsxmBH7naqvhAPJrAAtIzBJs+U1Brgvkiil3D8NTEOP8U55+dXaBh1yghuC2nkrW4K+OifeOQMjiVHNpOAAKgCvkmWmKCZ8jQVgOwfIkc8IJE2vzOtDI1PAJd36dyUHTQWwOZvq7YktBbimBXeaeR6HysHQ1U5CDmX0swCsXRnR089uM3Ys1iKOqQfoEiCzzpBYEVu2ug7CkskEf7iV1cBT7Z7Y2vNvZkcu7BA20oQx5TYP5BsJ2AX614B01W/aVmbkTKqgcAjGAF7FvManIdsCe7sLDKaVcUm3E1bamgeZFuVpHS8DrAig012yJYxfZSqqL8CrhYm+q2j/d3I9j+WA8bhWUMWP5xL0VDF2ETTZylWr5KismNhT3S0DayP+7llKSsUTv4oKNsdyQaBc4w5umkZFgiijlse8ItmPgJr9rZMyl7q4BPq8oodNn48vXL7zE1m9WohP1A+0iuTO/JPzVLh1OzBSbQ31pJc25fVHPhonQ4+wN82wl0b6A9v0Fk7Y0QswDpUI91APAXeeq9docXNfPnRXHYfGZFh95+hcVFQJ2Ch8cHD5guY5a4p6Ir3VtfSX7XvcSU9vBhGa7ZhtaN0UvjyLLhsGpEdDnjcSMEaDQ/FbJwJS6sDgNv+Q1M23F3Wn0vmg03RT9QVhZih1rh/qt7uC1Z4QI18IBD6O6d7DJEoX5U9uVmbTDcQprj7oN4QNiEkc9O4GqIsy9h5uobyl4s9YFj/kFmfeA/HMPjuS2OXZh3siAkhHQOPflsq52oxQwtpCqE4SCPdNHasAlqtZ/ogVSESEabm/VuwrHkbfdXeQtI+rh4dRR1DzarBtLwHbwUTn4aCA12iylEsnB8bnEEZao8bfNx0e1Pn6zqDy/R2vk1w5IrvjsoGs1JTXae63ARBvvQwmj0RaQBz1v13Fdf4IwCrj40uYX2RlZT+C8UagJLijE2VZ5yRKMVYzXhunIDv1RMtezY3/hYblTbksXrqiFWUjmqTG59PWyvq3ZIStST/vCaI05CEuOMG4ZnogFvR7XjKgxiYVe96yQ6GMEAxzw2JPiM4dJMBVTGzqMJWTh/vV6BPmMQsgePuCoQonGDM+iiffw9JP0obsVar2sBSiBq3yb4iexnIP5YKZT4MpHRU2eZH11XN/98W7Y6bxvAPZbrRxHe3cKbGKmfOfKFg8tNNht16rPzgoaknG6/Q0RRk+Z1JqATDSzkUOWkQPNQcSDSF1XY3HQR0AG6Qc79nbUhDv7b64cfREGI0d8Llr/KgDSTtJVkPaTwtyc7HOIGyFqIZLmLzz3FcNaXLx62jxvFDyVCocZ43ZqADHzPbGcXrmYbW9tP3ODRjteHTvaYz5elxlKIBilyogE8WtqDqMX/tEAxJ5OTl6/f9Kzx9PRP8z24mFX0rEqA9l1txoQMoG3ewt3t0Yw+VzZqf7NdZI0hc+hMaDo3FvPYAVaqjKBbVva2XE6KFIDbGsInj/jNLySi7NhwZbka8ksIv863cuVbwuzQ4aBR9hvDWmNte+6qu06kPa3VY0LtvNj4CVetLE2Gf0WVn3H9wdQjubHcKV3SIrNB792WXDYd4NKCRGaDTE96Axd78OBxuPU+dP8NPTS39dzy2y/GbI5sbkefsrDxRHtn/VjgcVfBLdbKBG0FmwWQn56Z9comUqRwu4G64OOST+3LKna0QukbgkSMvPlQcYwR5h34o41seIONOlUDi9UEkWa6wQH6P4JYHP/KnF4GVL30ztdoo+FZxRzIUzvjXDaXgUM7R65yKmj8HKAWnNmd9VvjaorMwtZ0pH24n41FLqPIpN3W3XYXkKpyqoeNNGYxHjCtjwaWzm04BRZyp+teb35gmGJAllsMsLl3KRjCMJH13YWL4M9FRKYCDrEsYK4lI+C913vOap8hTN9FJ39B9sUpZdPiNONlBddpdVQHJ6bpqWkPZP5OvA+JSDP42lmDvdkPKVgHSLswLZLvphg6RieFbwowJI9MvXiODMQ2GpovKyrNgQ9nEkKSW5wzIrTEiITEvUkNFbt0rsODGR11yIH1zINZKh3F0FYZDpkLeCnFuMYa3Dw4iaPGtSgCzHtpX0sulDVAx/UhM9DNEJ8wgIqYmAyKufAmHud09GalGcmz9RjaKuVKMlh194Ecq6cSI3u7Q9sDInSvpN8Y/LDkYD3m+yfW+YfB3ANLhx6nzTJ/6pXshYuzMjOVATYy4oGklQArUJO0Ic9LbCPBqQY0HfYFko9+nZ3519/ugFj5dpsI3uJv5MiaRXv/RarkxRSRtMrtIeOtuc/9qQFGbrWkaUgQ3CUyNsxnneneZ+v78dLQeCHmf6XL7pOfKlL3BrbWvxqdARID2T/+vhy8ktK4l3AKjl0DU6v+fi7C+8c5f0uDhn2Hjll6sJ306wYJo2KvzlW3qu5AjynV1ip6OuTTXGc0TQKk53bZjJhVJPo4ATlJDjxIhFQfs/dau6gFXpixxngsqtHrkMJImiFv4CKlrIIULdk/oxVY0ST/uNxlGi/f/QOEmGFunwpytPX8CkqNO5c7hF/WUSHNzKXI4pZkt4zEBlhKbP5M86/O6tkexoD/IERNr6qOM5qqYyrX9GPRsCloP3PDGvDJoJlPKZSRCdzkeD2NXE0nouJaC/xT7hDQ6ps+XritKB9LsWg/gtbCDmyT03E8wL/7fxghxBW4HbjMuHenwfZa1oSVLTJ42c5GCah+6TTZzzD9McYuGnxymsYXOPpNGPcQ3oM0Yfdn5ikFl97zVQMHyiYFP4u+RhvxTQfvqUihH/2ZniVON+4AonhF47OoqGoZCH6a4vHZjhrCAe5yJAq632DcHlSVxO5bRN9xGIuyranH5fBqCVPjmJEvMW1lGPlVc9Ulo+WvQqtOboze224pEysaVQllMuHgIbeviX5kTami4U8rQoSVb25Q3sJv/GDUh0BmweOMh9//9tRl1oglaqb5wwWSf9rW7I/2JuVDz2GUfsnPBPyFlYFPkZ+Di4ItcCIEjNTmhMOx0uJk6IjVZoAh9WvJoXuMUO1p47EDG/CLd1W/8Q4hRduZZY5tdxVeX4i2s6I3OZlZXYVSCZ47P0s3wc8v7eSruNzwuF4NDRl+7T89UEccyryygq1n9P/BnBmnspDJRrVOQtbNKo+Oh5CQJ+Rw8U0uGTI6P/e8zHi0TSE6lMkICNpMsmZqP/dN1i2BtJykvPgUVfIkGev2iUB83UFU9qd8R5Zkj53ixy9aYvQdGQrYBKPtpjIQ8D/8VCnK6RT9J8JgDL0rVCKWvt54fmQQ2XjzQInBS1oxNjRHINr93k9aVMHN1V/JJHAY8dyyUaa14tvB6gmYwz+GiqABp+wTH6+ilXo9gJPwoQXygeb7/ZrFQZy9kCRvcJp11s2Z/8Sm6WE+h7QwUBlqql+3qmiPvgN2dSrmad2Gnf3ANg9YFMrbHnv2MNK4ov+Ug5R/Qnl5vfKaNXpOxJinfpcmqZJZj5gO0FIhML+skfig0KBRIAdwvGseT1h6tHX4FRdeIjK/wynAveJkXP9Ta5ApZeIFmNnCFoXq2+H3Ffcn2odOZGzrfBG2tS9/26VYCI3eaV/3uA27rUSdFfLMaYLPyPw8f8wwuJUWQmNzn0OFM0XywTepj5iY/Pw3VAWeQWftCUEXY7gvbXPuCKB+Mb2Iz3wsn6qekdCWJcs+Srgbh9wM2W0bW0whUCh+oHGYLBTEso6YbP39TsvycA8QGErj4E/skDCMIoqn+2EJyF83CP6d0YIRFY/nfnVUHBz9LD3FlUxMxyz/98ZGHWd0/HRmAVP2ORWcj2few9BU9WpKTmek6bg+ZC+HbxPwe7rzC3P6Eb/RGu4BP4RNRl7qeAP8DjGyOKBdW7jKz7QSN4YDkxpm3U0IEG/j4/9aDae+V2xwcDEvw+S8zFACPxcUh6bcrKm0DrSUC2eLQpAb49VHOzFXNWfIR7iZduFss+02F06CYP1OAeI4JM69mizaSJh08f7R2++gIinvlsSqAyCU7megRHqkzQttOHCjqDoctCWhnCjoWIstTMDfo1l6QnHkFZrgXnTRsKhi8vtLdZys4hIaDbI6O2ndT3330rsVfBOvIZ0WGyygyXhB8v9qE47x868xynd7MBMBUUt5MJ4f6bGZ801tF5nua3aSsGQabJUDfv9eLsgesnHV140q+5QnqNESUXBrALoEU+6/NU2HdnWUUgTmfVCx/Pnh+wvypyJbMUYI6Pm8M6TPTulc7pgtdc/gvcVnRE/eXhiDzP1w0nu3XlfmTHkEUEnXoQ1NmCojIKZicKRQ341Lhb6VhWY6i81s9/Cx7ixX8bUyyHyvSWQUHjN/OraD12JiMUSlHV23/662ZtdQBwkRxbddGFOOn8E6nmZLxf1rInttUKoKPGY4P6/XBZBBY6Vooui3Xp/HCA+EbYmhbSVKNbhUEEbDKrgV23j9kRt4svchRzohpjWNXQh2PrCK0gQsYouZWvayqKTzrfprWAO1BEKK9EDRyui3iBwy9qZndCPpRQgyNXlduCcY/0N9I7meUno4ffepZDLrSltL9AdY6uN0W+6EoVcI7OGETh8K1NX98bgw2a0hMxC52d0AI/XJe7rD6BP9Hjj7vm+YhQBz/K+FIIUuOtIDEz/mgfJZ7bTECy78UGr+AqgqjtS+GpM+dib8Ne1aaoIC2uy7gmI/o+7snplKIy9XnVz6UszW4D6GMOz9f0/4v+5rTzb5wAAAAAA", "loaf_2": "data:image/webp;base64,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", "milk": "data:image/webp;base64,UklGRlYlAABXRUJQVlA4WAoAAAAQAAAAsAAAswAAQUxQSEEMAAABsIb/n2Kn1e8/swd3SN1LBangVaTu7obVvWjd3ZW6+8Wu1JG6u0Cxi3sSnJJkZ/6/FyfJ2Zw9O68jYgKQvdY22a1LrZ277mwju2PXrmXWAmKtIEDFGGCbxZUVlZWVleWrJwH4YvXqIYBBvgQIgL2vGu9Z58pnxgxeTE4acQhkzxHD94AJDbGt+h06g6TWyXxVclpfjCIvkZwJCRGJcAVVnWPd6pwj6R037vGBc9Om9IcNiPwLflPHhN10Jcmpe0JCQaJGHdr2cVQ2qFbz8WaNJBCAJ2b9vXKTZ/Ke+a78KwORyGaeyLa3r2KR6g2bCQKwEYaT3msxqOcR2HXIyU1FskwiXFpZrSzWmpW9B/KfHWGyDDjpB3oWrXLePLdx+gDYDGvecT4di1hJOt7UzEpWWTxUvUlZ1N6TLv4hB8mst+lY/Mrq/i2yysiAMZtSQMYbBsHWJpItQNlJm6gp8BxcV8ZGuY4LqEyj19ui2hp1bBdJdlicvjpWplI5tyUEsDi9atqWsIBYkwEiQ76nZ1rWP7cdBBGGcsPbh8EAgMkAfEfHtCrZ1zQxgg7dv+PkgyKUDe0HKXWCaAZ9erR6X9Q+ZBI/Bo7m9N5GShxEXlsea3r8/vuN6gkjOfTh551k/9/c7JYlDzZ6hqlV+m5jeV/OwphOn/u/2pnmc1aXoeQb9H9kITUdVL3hm7jivxAIWq2r2A65ipozm5Q8GOBDupTke04XgUjZuhU7IXdZZU3nkmdw4dRVTK9Trz8DEJSt8T90Aqb9s3vJs5hKnyLS8/ctGgsQ7T+TvdHo76os+CRl1HhpbxgIvvXdkJuRAQZ3/L46jn2KSD0sZ2DMD9oN+GtT6YOg7XKmvGb+g7AG37MPuq+s6pwBpvGQa88fS5+imO/n/bBqB7zBS5uVvlp3fSldfnze7IXAsM9aIxNz0f/pmSZONI0N+h0ogLXZIBhX4VXT9B8AAgAiyEhrRtLR+fS8csCbRyBnAGSGYOsTj7iPqXWcOIbv7WQEWdv11Z9V00G6qiqORpQtYqzgdtZ4TQfpdFjWADCNd/+K6XUcnkGwOOPTybOoqqnQa7IIBo3MqaxxTGPMGzIJRtBizy6d3qcWnddp/U0mAQIgd+FGarHFvBs52EyCNDInag2LPuaIQyZfD5NJiHAyVbXYHMf+lzP6QkqZ1F2YwW53LmbR5cecGyGz3121ocY5LS71XmeUMGtyreps3cgYI/n1kKhdp14vsPg9Z5YkY621AHrNrX3OwmFIuMvF542nDwCDWq97dALrfn2vbqe89/5/J51jcsYAJt9aC2C4i4vt7xIj1lqDkc/f8sTgo0hq3dXr1zuSvA0CRBHqNE2i+1h0C3MlRQBgm6mOZFzjnWf9nXN+wZTPv/gP0KlXj57d99kRYrDH/TG1mDT+ly0VYqzNoezkc44cRjrnWKiqsu5Rw8qZ/xAsDLZbVVSOPyCS0mBQ9s1E2/RZknRKUrWAOtU550l6Ve+Xj28lsvXhr9MX1UcohWIja7a6i1UDn1LvVdngzilJ+pqvmgMD4w0sZs+vjjx1S0jKBPkDWUNSWcSeH3TaYuumF1GLqtbLYdMlaPHi+HN6z6hROs/iXj9rzqInd5ulvri02l2cMpGOt5LTxtIznfMv/5ZFRsdL0iQCa25jdUx6plHVM4UpAxBhhMZUz7RqrMXnL06BGCt5tqwswtEfq2emel5efBYAjDGy1ZwZO2IKHbM1vmlbkeIyEXZ96akdAez9HfX7z1epZkxVNxgUtYEc8gA57aOPP/yFGX1YVFwWPV8kY8d8T3qv2aLcOBTFK9baCDu8wRpPeuecZwYrV5x0w/kRpDhq3epLxsz22PPPpg0mxhhjZbNDBxy6/7N0zHrvvmnSYHVeQ0dXxez3+nWD2baddt11t52fLPdeGYKefzdtoAiXcFMc15BKagCoLrrIInkxxpqTp6iS9Mow9PoxIMnV+isdQ9Lzx8ZIWIwxW++0/eAfVnuGpHLe6UYSEQsA36+tjBmYMe9F4mWvjv3XepJOw8Lzh3ePgilMZKsDriRJVYboFbCF5TDCx845ZYjGvCqBCKcu8p6Bqn5sZ0hBOOw9OobrfrAoUKLOc+kYquoXdhMpwGDPylgZqt5/v50ICrRNT3QMV8f3YFGgxalrAsbp/T2sFCCm46PUYPHkXjAo0OIpjRmqyi/Obm2ksJfpAkW5evSOSNBg8OxYw4T85/WXn2kDqUtsHiI8TBcq+dvD1AVInjFHv7kpVHzVrNfbQ2oT7HBnKyMALPpuogaJ1vBeWNRpcDRHIhdFOTSdR2WIKjcO3d5IPWTP2eXHAsB1H69joK74oiUM6hlhJJfdeuNNo5YxUF3NERIZ1FtaPfMP812QeH69dzNBgYLm17KqukYZqBtm7gopAAZbHfQeleE6/WqYAiBAl1NP/JM+SHy8iS/D1sdCjIkaAc9uUgaoKsnLtxWpx85z9kf+3d9sUIbpH+Ne3QYG9dz285Wfdd3xrI/XM0w3LKk4DYCg3u0nL2L+iqdG0YeG55cdO7aOIkH9LTqPG/fOO4+2aXl/eCiXoyEbf09leKw5bwsrCYgxxpq2ld4HB+l5AWwC+QL8iy5E/KTjRRIRaXP4T/QBwpjvwSRi0DmmMkR9cq2PqlEGqHLRzcdAEhDB+I3KIPHrT4FFMp/XVAUJHR9plAgEHTs+xjhEqBX/bgJJAILLpqkPE67qaZIxU+gYpupW9DImCWw2jT5MSN8TCQga9ZlGDZWaSSfDFmSwzVoqQzXm44iSWB8w5AMJAI17XFlNDROdN/eGRID/0TNElRuPbt8MhYu0OW85NUhIXdEHpjCDbgxY7ZlI68Hqw6V6YJmRQiyuZKzhEuvdiAobvoEB6/lQYRDTc0VljQaKL19zcwIANtttIzVElEu7bNUCSQrkmN/VB8nCdkjY2G2/Y5hUbgWbiEiLRfQMUvfgTsYk02qxj713Gh7KwYgSgZnOQHXVZ8EWJJHF/bMrps9bsvi/5dTQUA5JAv2++/zxA6VF65b4jT4sVDeM2UmkAEG7Bz769+EAIHLmUnoNCs9FzSAo0DQdWX4NEBkRYAarGZYaz9pCChHs8Pv2iAwA2a3/HHLDMhcOjv/quKtBohYQQasVfOrC4Z32WksNBc+feyEZAQxw3e8TegPocBuVwVjDe8QmAgi2fGPVFQLTOHc/qwKCvBUJCbb9cnE3GINGuIkBuWnOrCuTamTGrtwFEWDRa/byG2fQB4Hnl+1bN0GyFpd92QURYDGgYtz+eDAQVMv3hElGpOdfJyMCDPZa+zBgd+j3CzUAqDxaomQsBo2FBQS5Ga/D5AS3rvMMQc8jYJPJNwCi5i8u3dJY2JGrqUHAhfvBJCYALE7d2BeRjfqspmcAqlvXFwYNKbLdly8iAu53VcoAVA7bpTmkQQyOc1uI6TBoPYPQV7kHYdCwgg7HiMg51DAgOcVEDZRv7TVLXBCoTrz7kbNgGkxsDs8yZgh69kaRmgu/8D4EXNWS/UzOFINgHj0zXlWVrN4rMihKwY8+8/L/eeXhFpBi+ZVZ5r33unbpsoofULyCn3xp865har2uaYe2rSNbRLNZ2kivyfn4xtPOOv2cXVDcItdPUy1h/oYRpCbGtXsgX0SkiGAxmq6U7Yybf1GfiDr/6p4trbVWUOTW3spq50qVbugmeJDVzsW+Pi5fdcMWSKdg25OrSXXOlx7vf921kZhOR80gSeddvves9bGD+zYykor8a8a8zZLs+AtqHfbemPHzWHf86pgX3nt9b6RYDJAb/8OXv7mSw28HGgHEAsDRP3/1bf7XP7yNWq1JD2AjA2CnCmqK1PsC1PuNq4bAIt/aKEJ9bRTZSJB2E5mu1akiqa7eJCd0aGmklnwx9USJFNnyY5cezz8GXbqO9f7lrIt6odQbbFNBTYvz44ALn3zk0ToffupkAFLyZNtK59ISc5KNUKC1BiVfmgxYTJ8Oz+8PgNj6G2TkZT/FPg2+Zt6ZMMjkHIZTvdciU08OlhyyWWzH039lCn8YuAMko/IfnPtHOVWLRT3/+WvOXchysbaR3KWernZNzLtaSX4bRdZKhtXavuuAF1mnJs3a/zzv8L0RiP0/+2jSpEmffLmJSf//k0mTJn302UgEoohB7Y0+X11emWTFqlNRuzUmCACIrX2nrp27JNm5S2tbq0E2AgBWUDgg7hgAADBkAJ0BKrEAtAA+iTiXSCUjIqEs9Gy4oBEJSI7kH5cHQ8zz8tzf+unYQXwDnZh9Ne4a55b1B/33fbvQA/WDrU/3Z9I7//9YBwv39c/Ef3OeRH7vw18vns33D5ob2/4W/gf4H0+8T/mVqF/kX9N/1nom/M98htP+f/7vqC+0/1z/Z+HjrDeEvYA/VH04/3Xidei+wF/Nv7x/3P8t/efhN/rv/V/nfPv+cf5D/1f474Bf5X/Xf+t/h/8178Xsp/bL2Q/1//7qce2/httsNo2yP1kSgeipU3VFnpRK33bpLgepXxYgfcPBJcLrbcT7hmAYihUhpefMFzJ5A2+FmjENNtIMfsPgfNFRpuXgUrOZ1hqICxH3MgA1i/YLIJLioeU6C7r5sUr/JZv45tdceC2EjZ5hlog/al98xOyHvmmJyba5qCT0cHGFAPlWdPCX5EPsh9irSez51feag/7hQBPy78Ny1SvfnoLhEFzQxm+3UOJhJSEgwaFspBRk/gMxntPGNuklVECIItJS3j8y3wrGcSCzRLZ78R1wHgCZY3FB8K/2QEt43mXCI2o5/mvzp0UEk23/bnjNd95wQtPHZJtXMAJ351ZCzNM7PoHeC4m4YtZTSomOTUsIcr8yuG+Jg/iQXY0rqe22g7pLZIqYv9vAjA1ZmSeuulnBbclf5fYM264O64CmnmuZsi5WRsqy8cFvTadS5ERO64JIqlVIVANDYkIXIeK9QYvedVFcvjfyfmJKTi0nyCld/sVlg3+uHRp7Ol/zg5wCBnPzgyj1PcZJYN2b9yAL5wmCo7U3Z8XbAOpmfvtzvfUBkYQFU+96p+YUm0e/xn5aFCdo2vgXvGGmTonQLlSUcB1Ymi3Nl4BtzNBnyVaVjZZEKAWsz8L5DLFMXmK8ZmdFMHqKRo7mNEfLspcFee/jmQe2a9IKyBonvd4ydPf7LoVwEGvqDy1j7V2mP/iIW3jp1M0wiMgwVcrwc1Or0i3Ki8Y90OqT36iqwzhO6tLVBLgnHF4NO9Om7d9W14/UTuEVGlaCXD6u1Dlo9f38H55X43x+EZ4QKjnwFYyAsQO2ji0oaDB3AAD+/K0QDS1F1B68kJFIN8e16D2k76Oec/v7vcIgnARBKBBlBYuwkWn5xqU+t4p9ad/0qeJUuSUDv58AsIhcTWsuhWM3RtiT6RG3rj46r1gFnIPy8OKwgEee78EPY53WRZxRoqSZ349sEOEaNjtV+Uy+LfSbGCnUadqmbN++qgG5aP+c4KNYFzzhAuSWgwyGe1pFJrRhLJTic7Ov8uGUD9qsbkDavKLecyifQ0Agcqfltr+TihsVGRkd+c1hgnEGf/mup4XcbQMKr8uwi1fNXs0GNbt65jbhTv67Ta9FZVqa3C7ILKV3jd8qShmD3vU0RBjVo0yPmZ4BxDxZ/aJ1cjxXmJ/lpHVITm4R/UFD84t8h0JLOUgighTU4xnr9ogoNTmLrx+QZv/JL0eJbUoLnyLSLnf9+DHO1nZ9gERNd24mwUDQrfEcL/EzWOPPE4iPlyEs33dJqkw/UQ1slOAaFQhZxHUZlmmd+zuNnuv6n7YtBVUhOYbSdinMgq7Nv6UerE1y1r7HOecbGagEIYDmQsGzgBfiqqfCpqv5l8n9/UonzhV2dLXLnKNRNVZfFP8nRV2ZOWTU3QgRGUVqaUBhK7YaFh+yVO6BKtvam7RALx9gGpO4piCl+8bJundiaLPM/FdU4KRKHu4/p1J36RgUuyCPPyUl3QFRsp08vBMvqFRwtT8LqYrGDoU4Xep9fTt7uq30WaPAOGELssPn+GT9DpMo+MTycnpvoz1AGMIkAAdKufz+edWVd4Vm0nUfwBJ6bLkFEuKo6vR4s5ngQL7HVkVoOJMGhhb4KrbtkHKH5jlthHLsNx8Sl17Ix3xBED6pvMN8whvNV+lSIPYPcpbuS5mOEAYA3h7SJUgWlNiz6P+VaWdjY+EnmcUAsWBjLvm67J4opQx/IOZJLE1kgGF06uXzLpKuURgI2PwAgLrg/PrVos1QqysnBd35Zvtpe14sHz38kbIaR9a9WLRrllq+QkRxtLe7in5/e8kua5MTKOnIhZp05668pnJgVccln7aYOhjfQujk2mwIjTOKAzGI7QGO3yDDDejfUv5Nae76P/BY+PCGdshI5QNZuAT2M527nS6cnQMCFLuyIw4uIGr/q7ICFvaLMJRrwqE3DpGizUsoGiX1lrdzGYlZF7NmORrFGRD6QXpAbHL2FSb7MU9BDzYHpjHCFaqXSYhNXMDaHwKNcn+jmpnTzTLiTbFUwqIQD9Ju8l/ZJOup+dNkvuYpzkV6h91lfqumRQGHqjRc6vvyL5Zag5eAEIWqC+gps/+D0Qlk8pBteMNDPNJE8K78ntf3WDKQFALt6UJnm3KhPseFKT/OxMek4yNzerT3vNqqhOkaURUymag4vq5/IjJT7Dib5rWd9TtIqXjDTFTe++vAegVtpwKtc/7WaMYfDWwg22D/yawzbzZUyHEIm/FAmlhdNfMXrGE1IDrV5e+i6v64UtuJdUgvqh44gywf1Ouj+sufiRiykXY9wWVWcyFLctweNgBMD/CP6GUYFAwjPniIndQoqN8MW7ow2n6FyoGiSv6GFet9Qg/AX3XdKnEdMAk3xIct55fYvtIyWwIvmWOMRvsbVJVLwBBVV+W5j9wAUhnT+AUx2EX/gBMGgM6ouZe5ehT2ckj/u3Yhlm6cnvQhEsgUEB+2J5i2xHZVmlRgga2aJxi34uHdLwy38/Dq7Ya2qXxsTs/a+keO10BozHtWjDpoyPqbO+AJOAxn65Y0uuaN/9rc2Cesg8oJG8l8mYRZs/8SxIcxNdjU02vMSMA62g2XaqVkoi+XJ2jL4K6J2u8UDckAwhchIw/P+WSgb4SsibfhFZBiC03MzkPib9CmFBEMFqlfOy3lGnatJ/XlRt0k05WWZsfQ+HsIArBMG3iuWaMglzppHTcEK0wM9E7EMJsXiYx7tkVBkUreeCENZ2CmdYJpe54WX2XfWTmIDjYR3vA7pR28osPxxD80eQ7foodHYlxGvOw5tL/uGbjxvJvkO3d81C6/m+Z8g0L2qEMfYb9RrmpJjr97RcMz03PgpT36VWd2ZFPWqVzyJgbeFicftbFq0VXi6mO+H4EMDeCU/44gJ16IPXFTau9boBIgjI7qpRwse7SasphZQs0A8h/cJnqx+FSnTaJGgO9VXTVsg//lpxcWJ+hpdHdjHq3PurXqkFTrtZFhuSzv1i8/NoAjxu352sDDOEnG+AOK+T3Vjd+iOxvrwyMOU+WhKxilw9ccE9jV2a4n+s5KSoTYx9Nz5ZPRUkNx2we8DXfLzzhVHSAAMnB9X46b3/BhTNNBBpf8R2bMXSZMPX8ARTUuMr+qlJFqB6MPZpYc0fIE9Bt/GMFB90KweZEt49SfvgQ2D69aBLIlMiwaNSlqDGwQGDosBxcePkrwQ56Yh4F0IKrBEuQSfQ/W2i1d98lcCOp8QALAxg7Uo3Gkm0lqpf3959P0tZNPhHzRuG6gO4tInoRLUX1SHND3Tei2R9Nz+TDpQ/hx3hRxD9iM9bvEEAo8qnhke7MOgKZ8zNXFVJEh8vLxN6Bgw4NeWcFqcH8RKr9yJjel/9Q9e6p4r8uEZvI7jNrcOhMG+bBgnmc6jIzcmyjRkdOSl2zv1C7TueiZET1JT0ROnBBJmTPlM/rXZplCQbczHVkhLQLPjOMWMVprE7HlPT2LC2OGUvAasd32RLBW4DVuSYm5i33DTmIYB2QTvhvWrMbBrouljlGjzPeOTxcxfmU6+6Ccb6FmzaTpyD4feLMiy7Ng6tkOHW9/9c4kMGgWrZwUEfcwArvjVGwdGucZAewgNOFsvCUdq7OY1LqBQqndHC1uIX2yrU3m5fFySg1nFfE0FhIcvHs0DcqEHm4asQUe/OpRBcjLv0dk7zSusQHeVhSOpQrpMQHU8PgmRdb0vjTMgpliFzPxZ88SHPouY28q1NU42e62a2d6wW5nx05uIynKyDQSjBwBoylGfD01XxUhdCCJT1M60s86ngHbQrNvG8ugtjZB20gRoMiBtUrbmSY8pxA4tWjP6LDWn62k+cnakd5fnZoXZrqex/dxb/eM3VQ9wUKIV8q32u8pM+c60moSF9RrarPQ4QCI4z00ZJX2CxXSQSnaW+jq57aLs+2pA9wLpnRhd0/iOgm+gBYCezBVbQxxvnzbigMpjYoEyKvD9IpFQEbaRBuT45NT2E+GEB2+pSf+dRvt0fWXN/kgKixP5CtVcBlzSzUAP5NPd2O1zIna1J7K4zKOz2R8P7jDXZ7XLnTvZhpq95fWwdTmMoiLcaestKk36rp0TmbqbHSV91HT/fC/hd8idpm/wUca4eILHjR3tw2WM1raTjBnBxEcrmFZd8z30cPRPc6ATJTBPZq3xbDnMSHefpDwKsy11doD9VJaUZpkOKteXXIbXFxIsqm3/KkoYS3mwYowPN6W/ZH1D0CC5mFjOmj+3Yz0YfZW2XELMzjSEI0bnQR64a4rC5WtKXaDPcvriNknm3JRwWcaQ+CerqK2VjY0b1PW5YWRVo5hmny3FNDTzJAG3+XOHoo6Bq3QcNLJQCv0PyhnjanlaUHNyCT1hYkzyO1PvSD5R/KnEt3lb4q0NgdDgrgsKPN1Gw2B36FAsv7GNMgbyjOVltiRJeOZIwlPYUb4H8hRJKhc/HxAnqpGcOMb+6l+5AXBCRC6SeGHO/nqVclb1iHzMxU5smEqsMBcKMTZdxLEKl4b0dzqB7+JvTROBPsOg3B+3s0aJYcDfTP4Yqv7PleEgeT+dAW3WBdHWv91fTqogqyUCu3jX+FXfBCd+vmEWXR61XNtSDhn8h7y8jT6BW/1JrPtk30oqths3QMT0HrKdpL2kYYtB9HRRiybXtUfm2yvRnYpuZsIN80FWEzPozbszsO4Vwk6AMmnbNc/xLlgquwoYrYpl66ESYQ4Vd+Bir1T2zKmMY9XluSZOnKgNuYorFR0BIp3Q9hyANSDKtAXYtcUi7n1EdGmKwgVJjcMwYrJB7IkZusLPZhcR5VnnoNL1+eakF9APN9xXyrTQ9Ilk4yt4CSO46ihf+Y0SeruG4u6IfZJuMBs1w/yH9sNzroAvbmeUNzgmYxHD64aDcwucEKcwP4ylVZRDL93SVlHrqcWIS+9K7l0EzQKWhJL1W+jfMHH8Tt9eX2VTsQ3xtGTAjeXmhfTU685eZq1RFESAFbcr3xnp+O5BbMsgozyx+mXefEarh7aGOKi6N3Vg3Ruse/EhTvVgH6QLYKPpuk7SHUeVDP7M1F542rsskLDrcDwP/6cIWkP+dVVxItBtNeRUDnBXDjZ5nhsn7ewr2XruqPUbXUccIYiDnchqii8J1Nr0QBqCoepa/5dmAIh+X44U7mu21zJWtG71+wm3YuyYVMJ3QSmhU4HcvdxvwUz84mxST+ad8eDkCE+IF9DZieIvBoe7cyG0bxidPQW8SnYtTLEjKiqeP6iX4a0Qjl8V5G6UHmq3gphVGyM6fmMYmJ6qRmzDBj0IRXq9kU988eQH5uK4HwJHjiOdHSU70JjejcdNpoLdNerRgHhM5xGNnG+F/m1fPfFKvZXElM36dtKHPzP4qVnLRGBWfvpBpEGM5fQ8rKE5MDHQiVukqnPScNLGeBpdG7VTY1SpB4QzP8lNUaifROU2Xj6SnAeAexAztGvW0lTwUO2wBIavhOyoxrhEO7BTKmULGDDKO4m1hC3i4MTnjueoNYyZNiMjDkoumAsodmqaSzwbvKb1quw4fcRVXEaj6QvZqDadSG9CxmOKkaICdKxLTFdt+M9Y+TFnYkS97GEwFJLIvN1nSDYk0is5GEzsnYuit/eVAhXMXBQ6f7K3bETWVEfW73SJXTJzXxlAtN/er/Tr4CLK1LlFumD26Ft9gCOPMvSFVc1o61SdyF+4P95R69V8HsQ7Jr3VY3yGOtghn+DvfZFs0enlOOg63j9iZOov+DBme6z1m74yrWdmAijB2cxNeQzQR/pWPfYtk43D71xOK9EB0Juq+yy87nALk/ojYD1yJSIj5vorEyuX3hl2w/hmigo8AL6XZnKgr8IQTWcv4myakmHhhDkZxM+xzwZOG+3RRP6F57XMWBsvau9c4NkPUaN2A5lK5XxZrTlfuzihhsFJlH85f7HjDd/Wgmw4bmVI9lT9I2tcr8bbfoP08bKZfzFB3EqIU+l/K+PP3cq0PPVkvkM+NakMIlVqd+v55sWEhFTzvkMKGyMTI6z0bWsi5RjGCzARWMkPeVP9rjvhpOLmyum5f55bo0shdhQ2zzFd7yc+5Wm1XMyzYKNIvtUSXENm7yDSlBner1q12tL9g2QowXxnCfTOa3eEIfpLRhv/MWJ93CdJkTwNqEanas9M7Y8QV2v8uFU4/Rpi4ZtM/FHAhx+xVeogrzM315ErJZYq+5AYCDCxqVJ2OGSm/nRIjHtMV1Q59/BS6VjPGbACZxx3EwxzvNbMe8CYyUkxPPmeBqIQnfVYUGIO+ILMHKT6yVbdZBaY66mTMYitRW5FQVXMOny90/UlM5Z3nonye3F7cmMnxq0RYkUyl0iq36AczoHN+D5sbtfxM0YxIeevWGvCqowzKzm2UmyLW4vBI83nRl+6lPUC8ACm1+SxPFSuADoxNGh6Q761ORflx8owMS/1h/SRC00E4U6n583v3wv1HfMwedVqmqnnCuTqBqZ8pkPhhOI6QXUOWxCqOqXYeERU/oC0nxNTUP/1INovzb95RB0nxU84TOH2ud/uPl6pfXoG9zi69rQ+KvOuJe5ST2aSwZy3Aq5PnY9psh94qUWQJ1glA4E/XMVkTxZhGg3zBZOAHaF369+q+ndQNyb+otrB32I2OVuJ9DDCRxSgGfo8AsSO3Exi34Dpakp4+Tjshf6igYaWpAcgF920m6trhrqaGdu5+8Jl21nt8xWozBQ4Azv9WQ/G8HJlrYDUJhhJeWJ59gp8kePtMVlVEV7bpaicuEkDmC9xpkGEBFa+y18rDYyAKCtSkj1wz2020VmzxWhfiC6ctj1qaNmt3ePSr729+kNcAQlfg8FqAVcYh5ONQj/ZkdeO+1s6igsm8yRGCkn+HzTY0Z/cjW2fwerdpuFRU5nevmDRwH2xol1Ckmo633u1lp/ToLdEJlHR8Je1+CfOBvj2LAiCbXHCrFRjVw2QchJHwtGQHwqz+eNTsEXMnhftXd5FB2GjRC0A7nRL7LZCYSi3RPycJNaBn0bts3hkmpJYHawwpFMv+o3QMs8W98hE2OB6lbtOSKrLJDDoAClULy/0IxrZv6vWjdu+U3+sUlT3+5OsC/HhdWfNlXS+CCL0YJi58hxwyYg/t6yFOrEidurR5VWDrh0ZQRUKKDQEKqA4cR5XPNBehzryOulJlIN543jYd6tfTlA0INMJ0CXSTprxEc3Qz+l90pwbILWKMdkaqIig4v8Zy9whJ/no+3nyGufhMzow1TBA8Dvj/zcL/qayazMZI2c0sXHMhwC0cfUiLUXUXH/bsREoC+wdYpJl0lg4eHvGdwzv5ak4w+AAZkzITYYXC1GlkXM94PPgk4uhycEiqtLTcevvF5Fb4UemWdsOvxhISFKjHeLqE3cz03cLw3srfBjhVcZM4934Jq3vwdU+hPKaTMeciwXL/5WORXw9HY0PyX8vAoLeJvPiGr6UVkXYzBtSyTnedBufwPrgdhZKlxHQLg4A8yFrLUqNTCP1WE0fVuk6yrLXseQQ+kx+8v2urt17ueJlqWAKsQXobaDQSsYTHLwiBLre5Zfg/Gqhggj6ppOyjgR5LCbpGTeoZkOv/iJ3AzCjTPZGCrgdUYAv98WhzyNqjK4eVtEpYlalD7uzjZFDLX22ylQnurIY4kdYNsO76NiW+5HK1OmmXrNaieB9UO/RhsWlcENYWunO+ATibWGRl1wRiP0gtuhf2VUS+OuNvrZauLKdxAKT4bHFRBNuIsh8sk6mzgCdkflIDqOAoSb3n7MULimqnOAyUg3nrPbEZS6WVFCFCjS2fGBGpbG9ma4CgJ1/xDf/qzNj/ZapV5p0WTjU66jaeVp6bAviKeiDdqE2vPWr4KYMuut2X5c9NXsp0uFNYYSS0/wSl2vWzgImeSbafwwQ5PMhOxjlJRtd6kEmKbQP899RtLHeKb3itCwiH5eBFXqcQSMG/TCbStQ/broUy+PlxDvPjgjWJ7XVL3L9NdZKHiOIBzSJJodsK3Fzl7iMBfUIx9QNsDHPXZhFujy7upBQqRLX9+hHT+qxJ+RCeBsNJOAerCTUPQPCdL+EKkuPZEsnsZHTsmboUTE11/Ncechr64H9MCM+XuVOKdkrn//pdP/9LAf/+lCDnjBI4OuoF0TB0CuHG7Rqf7F6HeYbChJBpepX7aU78r/N+d59Jpc2iBfIBvHiyQyFMdmznGfxE0o4kXSZ9sdRLQcON6bzQgen9bvxzPEqS4efkbjRhq4p6hgtED1YnkueLmzJuP2fde3qCu53fHPX/vj86FfAAAAAAA=", "play_ball": "data:image/webp;base64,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", "purr": "data:image/webp;base64,UklGRtIrAABXRUJQVlA4WAoAAAAQAAAApgAAswAAQUxQSMUQAAAB8IZt2zI50bbtx3Fe1XHruOEagYUM4YYo7q6D653cg7szgowg48Hd4jfuGg+S4BAPHXeX7rrO89h/lKSqrqvrd0RMABIuACAC9DqgN6pYQcs+fZtDMpesXbPutIxWK4LasZs3j+ygd8Qkt50HV52IZN6kkZOviy1Y4PKB0KpE8azFZoGxGcnAk+CqEpEZ5kka85odX7V8w5yCwR9Tpag8tbWYmPc3d1JFqNMCIjKDcQGL1x6NCNWp4pYt9PmyvFwjVI+CgbcMFskHxR8XMzaSga92ESnKuUgBUakYcc5JeojUTOc0aAFEOHQh6Wk2qxsEuVFeh1wFEDlIFEnZFLkCQCQFNHI1n/kZzTIZzQdFu+sWMcv13aCAc5Ei/7DXxh0eoe1eHYEIALRMDjsPO/mS5hCkogK4Z0NstwKQfFDgwIe59SioOgWAa+/74x//eN85C8llE84eaT8OPwxNb/5TZ0SAqJRK0Pttkre0gqBpU9GECfrfdfN8xvzh+uG9ofkgEfSyo+AcgIvvuuVvzB/imPSe5LorLiDH7Y6MApDSiLT7jLHFfDAT3bu07iW4RKmcu46kMXfFcaL5ABVAgeFPPUWSPs4NJC2QtJjcnm3grKuBHrvUQEriMCLOkgx2wzueDI8i0RHe47bYSFq8nY/AFQJqoLu/GEiL45hFG0maJxkzfvKiOSseyUDEOee0uAgvMWZuPWmBvCtKksrAj+JsMNJn/ajeKoUkQtd/riO9Z6mNZCC3k7yzJkIJI4zMZzQjfZjTEpIcCNoPHjyHMesOGdQUgoICHPQBzRvLbJ4WYnsM7Y854ohj9o8ip4Uc7t3mc2gkGfhli0TBAThuri0/HYCioKLbw5toxgo00rj+81n0MScDgBQAMp/R5+QNNrtVsiBO8WmYqeoEBVV6/0QaK9os8NObbr+0K6SA4BUriv+oQXJVVSFo9hWnN1cAovlwCGNjBVsIJI0kVx6MSF0e6TydPp8FTlYkVpCrUPzu5yvhkKsCCDp+GJhE8z67cEgrFHQ4cWuwnEB+21olGaoO8ujol/tDAbQAAEHtHkDknO68npaE3OV1y154+tRmAgAOl9Ibg3HNf1oJkqkAWnxI8oteohAIgAhPrT2sIwB0nJmc/Ic5BwCCS2kxw+zjHBIiOOvz169h8PV8CBEgyPMAt//84kXdena9KDlmFsczdobmUVwTc9Ff2wKCRKoMXETSk3H4U07BaBJJbtiwdhMTHbLvnKBOAIjg2ZE9AREkM8JTrPdGMuYDxQj23MxszFS8Fw65DoAIkhrhCWZJMtgnPUUKAeg1MZBmlrQsR3Vq7gQARAXJjXBjNniSnv+BQ7GCjoe9sJDGxNvautcAQeIVf8oy9oFzdlYpChnU/HVLYCr6q9uKJA4OR8wg4/BPKIp2OGgCUzIYF/RAlDgo2v/hPU5wEYoWdJ5GnxI0z5+PhyYOCjQ/ZW9IUYJu7wfP9AycdYxIolwURSIRAEGxguZvMjBNY87QHdIov5RNRJwivzgFRFWdc6qq8nLWW5pYsNugO1KxgtyjzjvrvF0h2OFXzYypGuy9fVSKEhxy/tnnnHPO2b/tJlIWQYedu1/+zFaS90oEQNBu8JBBF93x/JSJn3waaExZzzGiRTl8yPxXQMsh6PLN0rrALMmbkaM44vvvvlu4fPGieatoTFuz+CrsyOv54qV9oaUT7DmTeZf+tP6zXUQAQKJMxonW4Lcb4tSh56ttRIp7e8t7H330wYzAoXClUxzJEDj7ntu6y2ieB5dTUKXH97TUYcxn4IqQSD6eCgiO4oPNFOU4eHP2ooHdAWBUOLs4QZO3aUyjF7UIEcXH0xDVuBN4BlwZ4GrusYOBKIp0HM8pTnEfA1PpDmQKCKLWeH+aAjiUF5Ynwi08QiMocC3PLirSh3zW0shszsGieRT7Tvl2wpov0f3V977g+eX6A0eKKg7o8yDPKSSqihEMTGXPq+FyVHp9Q5Jv7z2XJC8qkw7jbKcYtrU+8Lw8og5As37Pm6WUvyyfw++43TfY+D9we7YhnFUeBb6cA5wak7HlA9Czz5vLv2NaB15V6Ap6kkffRu/5VBOH0oti/74zF7bD2JC1mGfBQdCm39/mLhk/bGLW0imEL/cTyRHt8PTmDRvPRsfRm7eMrIWUA3eSntdhJI38qI0TEfd03ccD+rvf+JBOoYH3IYO8guYH7N8Lglb9+rWDoPTqrmEIsd2AA7/dtOn7fSAAdO8MAGl73XpaGpFT+znNBwEAhQCAoPSCLissMMvbgWadu7aBIL+oQ6vvzZjC8SvfXIwIhUVVAYiqoCzdV/k49vUnSwYAFHlFIG7v/zemsdkz+7pmWkTFtniPpN0NhYgIiszgQvpUYuBXuwIiUlmC1k+MHTccEXZUcdCHPqQTY0589CTkF62UgoIdFXT9hYFpnSUXjf30fggqWlRVsaOKvsvjBqZ1YG7dcxBB6/0zkAopWqSIPiuZ1oHjz/p+3rzXW2QA1f9uvUJc5RUr2POOy2bT0sjCuv5R25ZNAGgGo3kTmkiFCZp3KpR7eIMxleNwFhwgokDvOeGtNoBUWM24dUOg+cTtNpUhlcxfCScCAIed8jI97zllJ0glOW3yLU+VjORxeJ0p7fluWyeA4MEsaQzkr8eJVowosN8Cuw+A5nv216XpRM9bxAHALOYYyZvhKgYYNHQSbfv5Q7tCAECa/c8cWirFdglyZMB/xq+h8cfXb6gVqRRp9Z+GbCAtbvj6ICgAxTP0TGULM453EfIO2+wX/AYVrOjDvEbybkSAwyNbG2JLJcb8FyCAOsFr4VY4JxUj0vTPE6ZtpXHeZyN2guRMYHr7zfe1VgWgeIN/QIRK/0tsP/ZEfsWtn3x87xyGNAo0jgZczkUfD4JWlnPS6it/Omqc5AAQ7LU5WBrRx998//leiJBMQcufea44FFTtNo6BKbxuOvn3XSfNOAIRoCIAVFUrSNzjX/eFFopwBQNTOGy/oN/R3YEHVw+AQ14HAFoxO+5w7MItlkKeXwDQCLc2nAnNURwy6LDdoQpohYhKMUD0+Fqz9LFtrzd1ClEc/+sREEBwZT05vy8QRZDKKF6wyySjMXWNWw6AAwCH06a3hyiOaqCPOaPdpV98dSU0AXsaU3nt5FX7QgFA0ToDRHieWVrY/r6RPBmVL+70RZtSKNSf+cKqHlAAUAAQjDVP0mjB89c9KslFkhPhqO/NUoec12XytBonACAAHJ5kDgNptunAilEnAAQATnybxpQ1Llu5srb5/GsQ5eQKui+zwLwW1vSqFAVw9lU9oKi5ej2NqePnnbJPBjtvHgZXAMCkApblRVohgp0HnU2+1tGhXcyYaXwVIsWQ7/dQKaRdlzKQDOQtkVSGypELGPx2/i8id/jIBlra1H9cd5o6OIz5AFoETlsXzGJuuVWkQhzGs8HoeRVq0HGWGVM2hLtaCADJZN67Aa4AHIYzJqedBCeolFfYECzM7qc44lca09ZzOhwAKI67BFpIXPMXuPzaDohQqSJ7TSC38y+Q0zcxMG0tG+YfKAIAguIFtdcPABSVK2h/3XxO6VSDm/wGprDnk3A5UAWgIpoDARAJKlmBvYf3QgR3/iSzdDEufXAD7yyQK1CFuEgAcYoKFwdA0ebUz0Jgytj6gQNO3AlSSHHmRx+dCwCCRGqUkRO/Zgp7foCiVQbUkZsGHHF6O0gigAxuyDZY6pht/UfnSItwuJcNnmuNDzVzyVBtcd53TB9y2+bPnCvqj/Q0WmxHwyUCeJGBKRys7mQUqzhvfTAaPc9IhLg9xtBbGhnXP3haW+cKIMK79DQflvaBJsBhJgPT+zAUqXLGGnrSzoEiid1e3GKWUhavuPikoa4AHO4n100dAEXlO/m/lWuyTG8j13SH5IPD6wuGNIcggRFGWGCax9lFXYsAapoADpUviprdJlpIsUB/mAqKFkHlC9Dl3cUxU337Q0BxggSKZm76xTPV/bp74ZB0UdxNWkizwLf3gCZOax63ODDdLSw6GJKwCP9io7h+N2iyVC54fSkt/bhv0pDBHetC2tmW2ec1ESTb4fYsjeke+NVeSLrolWsZmPbeHoJLlkiH9fRM/cDPd0WiBfJJHNgIBta1FUmQuoO20BoDC5v7wSVHpM0qMzaKZov3hSYGGFZvbCQ9/91WJSEi59Zbo0HyOrhkCJrMp7HRXLnlyqRAoql+W2NhfKhrc0Fiu+wxnaFxoDUchQSISE6ER7cFNhZkf7gKE+SKKDCVvpEw/jJ+N2iFAc2aNhcAl788n9ZIBE6qgaCypf2/l8xd8veee+78LRvV41o4qRx1kbZbSJJh9do122NrRBo2PouocvK+uC4EY6Nr3HYlMhWiOPWN1998Y9QSGmlmjQsDV18EVxlO3mVjHrjqHJFKkAgXLMvGsbdGijEXRCKVgOjAFWZstI1zz4ai7JrBFV+upLERD2v/2SySckXo/+Fi0tiYGzkOrkyKfd4jvbFxD6H+NkhZVPpPY4Ox0TfG50HKkcHD9KwG6xumSFki3LZ5VWj8jJsf6OVQVmnR55ls40fjdw5SDtXWHwarAhg4qa9K6UTdBBqrwsCPoCUTkUdDqBIs3nAWXKnUPUwzVomBn7cQKY1ir20WWDVa/ZlaGpFO7/vAKoJ17SClcPgvA6uJLaV73LZWEYHPHeBQUpE9TviUVjUY1/QRLQkyuLjes3o0zusGKYXD5VvNqooVTUuieuoKGquKdSe5UkQYySyrSuOm9pAdEtfxLfNVRlhZCofb6Vltrq4tgTQfW3VsWrG8FNh7K62qMC44bD+HHZczt1l1Qc8XoSVovZCB1cZ4LcU+a2hVxxiUYpelntWGH1mS2g1sqDb4bkma/mPMBIaqYsOrZ5YEwPv01UTwfaAoobr+8yxUFRzqXCkijKNnlYGSOLxi1YXV94OW5lVWE4GT91RB1WNZeweCEr1STZB8w5VsTBXhl/y6dm+UbEQcQnXQsIXTO+6GUou0mcqq0GzNvV/dCUjpMIW/bK0C6PkQIIqSK14MVy+iNX7Bfj5WFaUXdB88dHM1wJjj4cqQu0uVEF4uk7rWI7NVgZULip29WRXA/y8XtNnDDKRZOtiOmJUo7JiFVdeUD53qzEhaClig96EI8yxxoPdWlPkGPgiHcovuX8/41zr6pJknG0j6kN+TW7Z7K0GwD0n6UNgb+UBLh0rsv4Czhi5mbMkxHzw5f9CAKy98n4V/vGifu+mDFRfM887aSy9fyGK3XXdRO0glKAbdeArOW0CG4PNYJVkIFkhy7EkHAUC3U44/Iff4U3sD7UeQDMUayYmtABx48vEn5D/+pEMBCCrSAYiw27RtJIMnSTPLsZDPLMcCLY+FnGC5zF30xvtj9gKcOodinQPunb2AxdrPs95tCnUOxasTVKiLHFSim2b9MJk071eRZLBAejOzQJpZID0ZzALpQzDmXfbTLz9/dzIcECkASOTyRwqIosV+3035ctbPuT/NGtW2VQ1y1RWNChegtl2Hx0d68sqhqzc2kJzwFvM2bCLJvzzNeiPJZXNIcu66TRvXbxneun1tK4iooLQCtKppVtsub20TpKIIci9/dmx/9N33T4sXLHmk45En/rh6Ud3R+3+5asGSc1oe32/E0mULl1zV5rTvliwYvFefXr36tAQARRlFULSIpAAgIs4BgAOi9rXtWwKo3at9B6DN7rXtmwLIdNqptkNToGWHWkVeERGUV4pGIgEAVlA4IOYaAABQZQCdASqnALQAPok2lkelIqIhLNgtKKARCWYAzfkVejJIEi5uJG+Bn2Y/Th/afUA/TLqCeYD9qPV39Kv9x9QD+kf5H0yPY7/tf/S9gDy4f3D+Cn+v/8P93/gI/ZP/8+wB6AHC7/0b8QPc/4//qPyS87/NN8G9vOWN1x4uPzP/K4k/mbqC+xvOsie9EfvP+d6iPtP9Y/4fiJawfhL2Af57/UvTn/ceKR+H/1fsAfzj+xf9T/Pe6t/cf/b/L+fr88/0H/v/1fwB/zD+s/8v/De2X///dB+3nskfsd/3XLEq5pMZBsaoPnZgp1L/xD+oO5jds26cR6toOSh1U6Tp9z4caLPMv6qpYOFm6ChfuC4q2ic1PjZ/4U/se0pN+EreE7ZfrB2ERsgH7OOsfZhOKawfAThWy8tjwLc78QfcM40fwTGPQHiwZn9GxbF8Mqozyl7EuKTODbNggWSTAw/Oz347r9aMLgyBGktlMw0/U35xiFS3JDSzPU9X7IRbxm8u1O0aacOgyj7i1SnlMsLckfqwfR+wP/4Hl2KrVASvY6iKsdHxtbQmTJxqwYKThP9U7b05LrnHUMqJXcHGa+a2/a9DicsFc89g7JE4krJ0p5+5Bf51kzfCFeQgbKBoIF0ySHjFL2931L96KMsoKsfW66owzrCJYIGtE4gsqn0FueycsaX54k4MybDvnvL36njTj5XnxOliQK+1gHck+JSa5WE0gUbIxSIwOwiwNDs0mgaNeoZdf+A1oNn9EB5GKxF5+fsCjPmAJtwrx4FH0oFNLzaqsOkyjm0bB9dIklu4I2FWmQQVKIQZxoeYYETj3nV4+wkULuqCJARD/Qv3Yf6DheZjY2ajbLKR5GNf8qtbJWfWgTUz5TpsSaIY+jMuvTgd6HSFWF6HNL2S/6SRur53/zAqldzgGPm/y2I2N6yz1VL2Zg1M2K6J0wloVpaOoHUEI4fZy2C40UNubTll4D3LvWciKNLyxZ6JbTgM2WeZs9Mul3BDpmRG882BdQeIwLjXukuUyqqV7OJR/5vKpXKM7t1h5MvD8uKikO8Hh2Sd+rXc4AwPuiEbMB0SbxBOabJBxpBhcYAA/v4G0Dxtvdwe+UNSzt/SpmuU9L7g4lZNvvEtfbygqe16xRMvE+p5hQmdQ685w3pHp2QBgBHWLMlM4ptANNOuWQXb2J5spGD183FtPvZfOlupid3z19vm0FvdsiQLZCA/oHQgnApVsI7UJGdsZEI5PYxnRkp7omlxm+Ei95BHdysKGVizL3q1c1GKotjFKntLnsa5Rp6uYyXkZ44JWDFcIyFpMRK+U1wH96cIS7wtMUNviDQwOQfNoM8IsGqXpMY+fqS52ShJ+OV282kYVgl5Ac+wEevbtfQrzQy0QDq/MBxrg/u/uav8uOOWlR8vAMqnf6VAZDDOcwZWSW2shCMrk6V1pHwMYTAemhrWWX073MNNegw28WlW0wKcZitbttcAymwchcVRmQZTy0Sl739tlt8tssJo3S5zXtKADj5Tr5CO7IIViIkh1yKPs3GU8ctEDxPBH/UPK/o0Suuojh4o/6UIQzD1vnnZeyaT/RqNEdpsfCGv6G2fwjfBoKFm3xMjmzNEtctztAWBKiKxPArD6hqq2Xe2cFgkwmO98nYIIkz0r6V6i8x294xkI1FPu1Ynb+VB593OouCZlHz/vgTKSAQIarhuW2o+CG1EEf9W8cMX2BQ2aHFkh49iulV2aiahPMYMiMs+Pi5BRiEKmXoXK/phyBXrK25HxknKXVQeDy6A2XFPu9tfxXuineob1zQj7wh52B4olEOz5P9nsBwLm/yPnwSB+exdQXZikPbWUqfOwGENYg8QfnMJaGuA0JTe3vkoIDfVb7XOuTJgrnZP+sYHsJiqm1eTImsDIVnAEVaH0uLWug75ViyGdo/l6jlUwhh7D8EU5Jg2h+Gvlg5y5juR4a4x7eRIM0cezZJKaY6GPja7HcrxImGnf0jbK4Iq9PT6muMO8k4mF5vm7bmXqyENTaojp5T6Ro5WUchjAWZ1bb2xsjECqYQyPN6ku0oWu/NYuOpCgA8z6dswsTKazAMoyhKpbr1AOUxf1WTZqlMoYi7WqC5b3e8vrWM4VdQnXio+ZOsGOCDZiRzq4dJc/XctcjCXOLJvV9JIF39T3MyYN1Cjjppj1r2FsFobFNnC51vNuYdEEAAQczAM/6XAX+6M9QIwGdlcL/VUyvI4nP0PbNkIQrnculkpfavAQRpVRLm+yESYDhqljPWnKr9BHHdBqAG426orfthMg2qbML5xn23oj2cfsNkWMo6reaKmWo+9ZEWyy6n3M8SyX+kzNy6BQeOvl/JyuGWrEdwST5xnbG5bIw592KS4VG8hcSXARG20kjq5mCg0yvdlBb+Gs/nWsdlPT6TfPfCJyrRXEL4O+HjRwRDUDeucZqJWdFPvGKSaL0EeB/lw/YFVV8Ooqgh0bkqgGAuam8DgkJkL8EwW8rpBA4cJSqL5RBtvuzXTpYX0k4N2Q3EbKAB2Ho4bNAL7gfs2gqhmCjcrEvnEW9WbG2Uk/9MBU62UBM0NumVeb9d5lbtVS/NjUf/681BQufcbl4I24YZWY6fbygxVjk4EDFDEtyjjZquD4kWRKmUbaa64lzlNMWFVa7VAGVKjsz+LPAYUkDVnWNXKHlbqQcqq4R4ucMAij14vqvZ+e0xDpHlhxdd+8lYo6kF6s2zq6V67OqiEHVzlKiXfyDSUYc5fk3YKwKI658twA1JBBbTKJSv9AdlWmXIXmwqCOWThDo6wqWxw4o7xhw3ToGcmOW3PFit/QhIgZFw8ZEeiLWMNyrxzE60ItNmsgfpc0aQP3IV8Gl4ypx08uoOLiQ60VYmqRBsjwGGCrldz9I6L9Cy7TyOI2TtW/N2bUyN5iBuwZZnQt7afeX+aual0GDwJcYtg6mSbrGMFQepcQdEJnLdbU2F4bVLfgUDMZ6FFLTlIEhhERNHi2JB5vcJ6tTMVMlRHrxu19+Yw/u8c2MHYp3IosRFKX3dzg541uWN8LlmyyR/UrNrEg7qAldZ0GXnRo0cyEXhHjEt3v/V2TluqNvGRBl2OHGHw3nCTELLdUm/vA/sGY5vN3vQZfhLmef08RGQf14fvvL+mJ735+ttqYOtK+GBOSw/KEutpbJQAB3FvuMcpoeL0kBJexovm1QWfzTEFJLFt4JdHhFehanKAVa5HqXuRoRbupxICeh02eZwpmtlvbZaY+BSlO9cY/+7TKBARSYZtrAslqkHfRUE3NhgC0KLhpBNwv6cgrGEVQqzpVm3v5Dyj+eEIqtux6AvWm6BuyR5MUJTncTshM+AevO6hH0q/qSkOznzhheEZaGOcPVPnIYZ5Jj+Ha8U0PtI8vvgL8guDmM/aazO/izUOAeqQpiuqRMkTJtTVGFJT+IzdPsLANhk0egwZqhVjH366WBeWR6zRg2gYMxjZga9ip+2B4XPrFUnRA/qFisU22XT8XJmAVFsuk7JIz0YHg55Hu+6p3UaveNJ1F8Lre5+g4XHucu9rH8rNd8eFUrFwOlqBzT/QLHu//yTh3XoOdHfJ8b0rsSihTNstO4I5oyK0NlOLytQCl91uJmrvlZH/VljMYjODMyx/ob2oW+B6mp01Iug2td+sXPfKMljZOEm/62Xcoo39GrfLIeN0BFhCz3vjkf+2T5Swh86lnz8Y1LgFelON81DYPs3d4Vt/yT3tw4up3Il+LfxYd+aS0Kfw8IBsLdVvxbceXepHXnJrhnbwOzRLK/+QgGXf9gL4cfW53QbhXI0jkVfJTyKTMv7X9IjyqZaqU6h6AxurmSBdNgAYPfbQj9Tgn3Bx7NsmPe6bsuc/xec+G861o4G0tAx2zIjZquAiBzAA0oA+V8ybUTIUB8QAY62ECLOUO3GsSgKo0ChsgZytmUKGwPNpC1eKY5IzwLBEhy6bFJt6SLcBuE4teT4mmZLnfOdT5WbdYMmMSKPHVVEL3yvrOiPhymE5qvXVm020cEnwrvTBDnObdS/LOzKlvp09BSMLUFOal5GwKamN7OoxOJNnzp6q9mHbQjFCklL20KLjm32HBb3wUXKvhWcwQ7pGrXAXh+gPisfbcWKT931wdKTJTEzTjcSQ4ekCctwQmDgZcmn7IK5j43t21gxf8vF6D9+2UHU940fr4R9Tfsz20B01hQ80eOAozvSViJ/zOMRRT+oRYqDCTh3aPR/UuoFqhTZVCvYMUWE5Q4CySeZxewdiTEjCdCx3F2lgHtwMfulKW13+pMv//79P9Rn8KZ2CJ+ouBLPlb/HQMnKhO2Vo/pWvHQFcJVv2yK3N5x8v53wB6+WiVp0pBMtPzlMjerfN+N5ndGl0HCwkXKlDQ+1ChyGBud8xMa2eJBgOv4b3o00aQcwq7gyANh3KVloCQR4YYOKW+aQrLuGEcTAQyHHu4XGVoXLD1eJV+XAdRdze86P4ST7w3HvRJu9WSN7gqWpxZNWuso3nIcB4lf98XkQL0HEK60xIlAJRQeYUK26iMohBiOb0utBDhZz42fMrsC2MC7AdjMaj5YUk3KWrnEtiUCLzonDt/8AofjYjEh+UFRcZNvoCselTD38r4bBDgGXKdhadQWy05YvQ6/EOMK4DggK8qRQN7Kq1Ww2CdBQy4rX6MUUkQoaGW+rnhO7bz0S9cDq89ujgULLYp3Sp7ThlMPVoReHewA+l7p1FUTLn5m2GhuZsL35su70oapguOkRASVtEy6wO3HxUSopRAjKW0yquwZAfgle/ozyZseZEVUps88JRX1V/GZqczFlI3zCy4k7vPe7LXYZnSGSoVF1f4tTmQSPUBSBFbnLDa/h+UcMMElHtUFDMdxzaS0S7ETEgD4bBn7J5UQh3Fuc66GxxVXeVFdJS7IcfFz/VUkMN24UGe/s2XqoajsR9/qYPZrX7AJTsRFnGib+y3hQY3P4GZajSwft8jXq08ho6aq92oRDeTrXG+WxBskrCelyFwEtO3FwQiDqjzgosrHpQSiC3w8a15kVaSE/wEzFl88l6llYnaCHhlkND3mXP1a1D5TVTCio31ghVENmS1E1q+3/0tWDuJ5LghyW31aKMSlpMX/ad9zmPbEvvmee2dzetCtmwYU43/odFYFhb2hxmYHt84H8bCfjL/5XalTfNeNVb9btCakJm/IfOa0GRRfzerpMT59nKyM3FAR284U9eoeQ/y7wv2RfjGS+rIaTWRb6sf+9Hy5osdCxq9AISktbXv/zJG5SznnlazzUZEfmpvUPoNYpENvuqkzRlaHWs4khgZ4jThuUOniXAtv0nlF5i/WqMmSJyhkLFH292wAsnUIhd5K6FL025yDRkLoC5Npd0ZosBg39ReWV8NhRiovPqTqNf4fEznBqeqdh54uVtox15ZUtws8q+AiunDiezXkqGgRT5/APDVstBLY6ZW9w8/fgp4uGm+pV44z+g3Hzeq+Luyabhvjj2iGYPfaHIzkog25f1X8MRgr5VP21RPJWoQarJkWb+PKrSSWmZUrunz1/IsTYRgDg+Cz7IpqfF6kHy3W9U5KRpRKcv+aA1X1Kxdy5bKOkakZHeIRJlFCckPcGHYb5kXW+OQqIYa4ho0G6/fIOSx8Du2QZZOq31YVlO5BbhnXd4jIDoI1nD9QNYJJPj1Qj323/TeYcEJRdD/5RxARv+vhnBHiyXNISYT5vk6EBZvTQ3obv3mopR97+YHirFSHNt+7zKiFNpIPS/99gdfUNurn4Iw2tVeYfiEMEfHoE0cI56J3QsuQ0kKzdNdrhlels1eAu/QNTh0LA3CbPzF9f7UtETIXELFTMTJ8+aWJ+R8Z8/zd6XKXu2lq3aegoL7t/DfddCIgqi/3+jfQK7KAqs6KtH/xy4HWhS7yrtJUysTkv5bf64onh31gUyTuzgx/OzzLPTG3QAcjvvAmUZLA0rdqK+XRsA13cT/4tODHcU1ZyUEyfVBMkp2UL3Q+N6AdrBL5w6kY01aKIX9U+3A+zcYFUzUkr5gTDidtU1c19ubJxoFAi1n8cFiTWRll/frMNya14G2kUlsspbJMjESHCya3/boMbEs5YiH+mlXAvtBehbPgH80wNlTTbGFUGxgqR4lRbTj2S5i9ypKGh9AziIbMD4ihes+7G/yJatfb42NIJx0eqCtwWDpNeHNsJa2zd9Y0Fdd1nmLhu6L6OjNbOsMXy6NwBw+beanlNtvd+RKLp7xfvUHBeAeFWdi7Pxl3FzmVBf0bG1/Itzvnt7v61r8L43+qKecdX1jAAi6TZCpvRi7QaKplem/qNWHhz1T/mh8tpnRl0WiPXBv4ugHVwPbAWXdzjRX6VRyILGJTbS6/CoDptOjmYFsNzF+gmjr6Cx06ZSz13Wy//U9WdubdHrbCOKLUfnRMmfSi/BiHoTZj6Qb9diAPGPcNTwWAVVy0VIivzAESKY/Rpjl/3n0vvEu9rIG/wwczeAe9mqq33hL3exHrDlyKr3SDe327vWFutnMHWUmzTyVF0/qF/1NAAjDk0+AlN3m6SlfppjG2NYyz1RelgiMjPab+Mby//+QyqJ+BgUbDQ5UJbkbfkUXwOkfoYow5/d3SEqhGfDUBPM0bCX4Sn/qLqD7H3AkL75UsyBWZRvFo8LFAJxSZ8meWVSKkHlS3pj42mVa3sWRgwx0GHLz2QpZPUiiC6BZePAx8SZpXEYnpJs6z5d7gxKZThTyFB3I6aqBbLODfRhti1vIQHDDISQM+dL10N4MTtdyD51hXB6ymI83slcXZJLy6Gd7iq2jpi8PNKqPVxnoidIjtiiuCtw2Yti90PgCL1ebxxqmMt3wzU5cF6ASX4LA7im86XzJE/MhA4D5XicCoFhBQ1JZ4QHpbNjnXGeMwFExI91QzYcvf1DoVfXvc6Gf7g7UGTAu4jbNq0FJOzHizPMw2xRjRmEuD1998H9tzBeVWwV8l1Zwoxvr2hbIhBMaF8C4wCQnjt8Y6CHmVHgDPuViW4/IbBPOeyoKRRZeDCWZLsrKgwIJQv3GnpxYRnqjVE+BXTu3azSlvsQA7BUcMIn2a/jYeN3v/F4ed2W0KmDLbptpjN3vMLo9RenkmP+mdqnrHCTrFSWUWOMUIJ4qN+mlbbNfmEaMeZ7ho0UDXhEpxQwLhZT0UTKlGbHYlT/+SON8SGMV6zznx+6UK6NM43oCxvLzSmIYkPa91doLwG2X8NQU2xbC1lFeEPkBjIldrxqlmkilST6tSuUBeLVGd/IGUj784K+f9TE2732qYjOBgVfjkX9BtjtjfEWi5YYIZaQHOzCozzAMOFOzGwDSwUHz1bf17RyuLBrnoWYhM94cp/og6oaI6V0bIhsw1y8TFCzv3Gattt1J5Rdbvl3etvQF5VzPE7eVKNBW6OKJ8hfXxvC0A7tIiFV20P+WHvL5rnsZh+4BnNShm26aMfSZfzPHr1JnmO+SUFQ3nyxZw3r1ZhG5+93Pjx3F9NKq6H/uH84pfXHRpn9aZNh4WfFAg/sfqMxU4Wxkt/vWhN7/5xEkKz6ME0dP3WWjluYkXsCP/lXU6X4N6nyFvx+b4+dk6AyCh1ABYVVzBUJyFR1yxb3oF0vbRl0Bf8dCuykqJ9MDoXtyMyavCZUVVdf3luUFQ2CQnt5TnjR2khWAcaOVPraCxU157JXje6iAgkg6Ty0Gij+Qu6R8jpIBNr++PpPUE7PkpnMTK8DTmgQlOvOp0MEghlOZ3N9XTlHWokE4mOzrb1Fbc7CbM3zDpuTrex4vwLlWlIC41horK0SDS3Sed8op3rrzikya4g35vQGNZKNWsdGzeN/l4TjWAgVTTN28gOqoRn1vIFXMossDIMGloIgrheIJLzrfZ78CrVpoDUnU6E0OFTvXetcecX/sJa3MLHoWVWKXNMUXekIVepAYevqy04m74gYN61u/WA/dfd602fzOVUoW3NOQUHfCk9LvMJNqEqPBooqgcwSm0t83NKNvtPWnApwh25/+MK5bAi0S5zupVLmXjDVL5pL4HOreVZSmFD3wbqm0MF1fozgzKyTed7PqFrABfd3g/PhgZqL+ctAi0SCk3FN5IskA/2mvBuPD3VDLPKnIQ5fTyzM/3nLtIdJc733TF9ran9M/EalwgCiH7JZUQ1kxi9qQXTwFytGFZF+hMOEmexX5qE4fbEXjXp4ADNMyPw8st5DjHrHdRx232rIUd5kGEdnCuTA5JhTeIftvdd38UH5tXto2yW6/GIUD/LfJ9CC3pEomGQ1BTB/oOrrsn98YiFxZmWYbitI7eZG79kuQPUY5o7v5HBXLH+FPrKOu/5dsD3OH28y+tddB4Zn8y6qwW3RG/k67IsN4UUZTtGOlnqhWeq2CmsK7YsQJKCOK4+ZMGdO6EGQjwzvZMcsYhkRYIK3HyEMa8LJcCzquNH5v4xc6tr7DQP88aoIpMjgeXCrKM3vwIFfRB2X3+KsJnL7ZRo0mfreMYxbvWWgGebXS3g76bnNQ/1NjQATBaFHo4R6CN/hReaEigzFyYrMdK9f7iOX+N/OodHljCanH95qefY0irjL77f5odeIO8vfjs3Jvx+iKx9Udr+372Qp+yF32yuZPgVEwMvT4yQOpbeYKcDB2v4Nc6omk/REXXk1QpN395+Go1hoG2PSnOuMHAcF4l2vdOLYNBhVjRn5+tfet/wplUgo0gb0Eye4AtLTQbTum/efvYXX652V1bH3oHNYWuuoOh41Y+0w0J6Vn5lAFI/LUmlYjSz4pNu/5z7OiOnygas1SifsYNH7uePMgOj6CYboOkPlgN8YRtH9s7RJ5+Aum5pLW5Psp5P7OZ9detE/jStdGlob73K9AFlPLkN23nD/LOvB1dsqAWWKv6WV5UPO3hddp88AFPIZlI4ZT5kA4kBSqOzIBn+/AY27zfrlQ41QKDWDNa57VkviKVfJpU2TsrRXfM+R4h588xGxvyX7lYz8UATqN/UbLgU8CLWGlveNLDXkMz/3xQYvbV/uSFwg/FDXQG8RlmH9Nwfqwl82E+Ex9cGCpD8nxV9/2DMeZgELA3ZFQF5aqA/0yhMCCpfzX0GLtWAL9W7FZ8AZpKpct3sm1m3nqnFkghlpQr1tm3fVcBUtnfWPu0dCmmw7CgFSlrx/9fhbraYXmocoF+ZJlgfidkDT5zq9n4xKIah0HdcuOpbEUisJTm4HAYpSuHDvSIMAkHNm9VF+y///27IA4BgAAAAA", "sleep": "data:image/webp;base64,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", "stretch": "data:image/webp;base64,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", "tail": "data:image/webp;base64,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", "think": "data:image/webp;base64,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", "wash": "data:image/webp;base64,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", "wave_1": "data:image/webp;base64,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", "wave_2": "data:image/webp;base64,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", "wave_3": "data:image/webp;base64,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"};
  const MASYA_POS_KEY = 'meetmate_masya_pos_v1';

  function injectMasyaStyles() {
    if (document.getElementById('masya-companion-style')) return;
    const st = document.createElement('style');
    st.id = 'masya-companion-style';
    st.textContent = [
      '#meetmate-masya-pet{position:fixed;z-index:2147483640;display:flex;align-items:flex-end;justify-content:center;cursor:grab;user-select:none;touch-action:none;filter:drop-shadow(0 6px 12px rgba(0,0,0,0.4));pointer-events:auto}',
      '#meetmate-masya-pet:active{cursor:grabbing}',
      '#meetmate-masya-pet img{width:auto;height:auto;max-width:100%;max-height:100%;pointer-events:none;transform-origin:bottom center;display:block}',
      '.ms-breathe{animation:msBreathe 4.6s ease-in-out infinite}',
      '.ms-sleep{animation:msSleep 5.8s ease-in-out infinite}',
      '.ms-wave{animation:msWave .72s ease-in-out infinite}',
      '.ms-jump{animation:msJump .68s cubic-bezier(.3,.0,.2,1) infinite}',
      '.ms-alert{animation:msAlert .42s cubic-bezier(.22,1.5,.36,1)}',
      '.ms-purr{animation:msPurr .9s ease-in-out infinite}',
      '@keyframes msBreathe{0%,100%{transform:scaleY(1) translateY(0)}50%{transform:scaleY(1.024) translateY(-1px)}}',
      '@keyframes msSleep{0%,100%{transform:scale(1,1)}50%{transform:scale(1.025,.985)}}',
      '@keyframes msWave{0%,100%{transform:rotate(-2.2deg) translateY(0)}50%{transform:rotate(2.2deg) translateY(-2px)}}',
      '@keyframes msJump{0%,100%{transform:translateY(0) scale(1.04,.96)}50%{transform:translateY(-14px) scale(.97,1.04)}}',
      '@keyframes msAlert{0%{transform:scale(.9,1.08) translateY(4px)}55%{transform:scale(1.07,.95) translateY(-8px)}100%{transform:scale(1,1) translateY(0)}}',
      '@keyframes msPurr{0%,100%{transform:scaleY(1) translateY(0)}50%{transform:scaleY(1.035) translateY(-2px)}}'
    ].join('');
    document.head.appendChild(st);
  }

  function masyaClearTimers() {
    if (STATE._masyaSeqTimer) { clearTimeout(STATE._masyaSeqTimer); STATE._masyaSeqTimer = null; }
    if (STATE._masyaBlinkTimer) { clearTimeout(STATE._masyaBlinkTimer); STATE._masyaBlinkTimer = null; }
    if (STATE._masyaLifeTimer) { clearTimeout(STATE._masyaLifeTimer); STATE._masyaLifeTimer = null; }
    if (STATE._masyaTempTimer) { clearTimeout(STATE._masyaTempTimer); STATE._masyaTempTimer = null; }
  }

  function masyaShowFrame(name, animCls = 'ms-breathe') {
    const img = STATE._masyaImg;
    if (!img || !MASYA_SPRITES[name]) return;
    if (img.dataset.frame !== name) {
      img.src = MASYA_SPRITES[name];
      img.dataset.frame = name;
    }
    if (animCls !== null && img.className !== animCls) {
      img.className = '';
      if (animCls === 'ms-alert') void img.offsetWidth;
      img.className = animCls;
    }
  }

  function masyaPlaySeq(steps, onDone) {
    if (STATE._masyaSeqTimer) { clearTimeout(STATE._masyaSeqTimer); STATE._masyaSeqTimer = null; }
    if (STATE._masyaBlinkTimer) { clearTimeout(STATE._masyaBlinkTimer); STATE._masyaBlinkTimer = null; }
    let i = 0;
    const step = () => {
      if (i >= steps.length) { if (onDone) onDone(); return; }
      const [fr, ms, cls] = steps[i++];
      masyaShowFrame(fr, cls || 'ms-breathe');
      STATE._masyaSeqTimer = setTimeout(step, ms);
    };
    step();
  }

  function masyaStartIdleBlink() {
    if (STATE._masyaSeqTimer) { clearTimeout(STATE._masyaSeqTimer); STATE._masyaSeqTimer = null; }
    if (STATE._masyaBlinkTimer) { clearTimeout(STATE._masyaBlinkTimer); STATE._masyaBlinkTimer = null; }
    masyaShowFrame('blink_1', 'ms-breathe');
    const loop = () => {
      STATE._masyaBlinkTimer = setTimeout(() => {
        if (STATE._masyaDragging || CONFIG.ECO_MODE) return;
        masyaShowFrame('blink_2', 'ms-breathe');
        STATE._masyaBlinkTimer = setTimeout(() => {
          masyaShowFrame('blink_1', 'ms-breathe');
          loop();
        }, 190);
      }, 3200 + Math.random() * 2800);
    };
    loop();
  }

  function masyaPlanLife(cur) {
    if (STATE._masyaLifeTimer) { clearTimeout(STATE._masyaLifeTimer); STATE._masyaLifeTimer = null; }
    if (CONFIG.ECO_MODE || STATE._masyaDragging) return;
    let waitMs = 20000;
    let next = 'idle';
    if (cur === 'wave' || cur === 'stretch' || cur === 'idle') {
      waitMs = 20000 + Math.random() * 14000;
      const r = Math.random();
      if (r < 0.30) next = 'wash';
      else if (r < 0.56) next = 'bored';
      else if (r < 0.72) next = 'tail';
      else if (r < 0.85) next = 'milk';
      else if (r < 0.93) next = 'laser';
      else next = 'jump';
    } else if (cur === 'bored') {
      waitMs = 13000 + Math.random() * 8000;
      next = 'loaf';
    } else if (cur === 'loaf') {
      waitMs = 18000 + Math.random() * 14000;
      next = 'sleep';
    } else if (cur === 'sleep') {
      waitMs = 38000 + Math.random() * 26000;
      next = 'stretch';
    } else {
      waitMs = 8000 + Math.random() * 5000;
      next = 'idle';
    }
    STATE._masyaLifeTimer = setTimeout(() => {
      if (!STATE._masyaDragging && !CONFIG.ECO_MODE && !STATE._masyaTempTimer) setMasyaMood(next, 0);
    }, waitMs);
  }

  function setMasyaMood(mood, tempMs = 0) {
    const t = loadUiTheme();
    if (t.masyaEnabled === false) return;
    if (!STATE._masyaImg) applyMasyaPet(t);
    if (!STATE._masyaImg) return;
    if (STATE._masyaTempTimer && tempMs > 0) { clearTimeout(STATE._masyaTempTimer); STATE._masyaTempTimer = null; }
    if (CONFIG.ECO_MODE && mood !== 'alert' && mood !== 'eco' && mood !== 'drag') mood = 'eco';

    if (mood === 'wave') {
      masyaPlaySeq([
        ['wave_1', 260, 'ms-wave'], ['wave_2', 240, 'ms-wave'], ['wave_3', 240, 'ms-wave'],
        ['wave_2', 240, 'ms-wave'], ['wave_3', 240, 'ms-wave'], ['wave_2', 240, 'ms-wave'],
        ['wave_1', 320, 'ms-breathe']
      ], () => { masyaStartIdleBlink(); masyaPlanLife('wave'); });
    } else if (mood === 'idle') {
      masyaStartIdleBlink();
      masyaPlanLife('idle');
    } else if (mood === 'alert') {
      masyaClearTimers();
      masyaShowFrame('alert', 'ms-alert');
    } else if (mood === 'think') {
      masyaClearTimers();
      masyaShowFrame('think', 'ms-breathe');
    } else if (mood === 'happy') {
      masyaClearTimers();
      masyaShowFrame('happy', 'ms-purr');
    } else if (mood === 'purr') {
      masyaClearTimers();
      masyaShowFrame('purr', 'ms-purr');
    } else if (mood === 'eco') {
      masyaClearTimers();
      masyaShowFrame('eco', 'ms-sleep');
    } else if (mood === 'sleep') {
      masyaClearTimers();
      masyaShowFrame('sleep', 'ms-sleep');
      masyaPlanLife('sleep');
    } else if (mood === 'loaf') {
      masyaPlaySeq([['loaf_1', 550, 'ms-breathe'], ['loaf_2', 500, 'ms-sleep']], () => masyaPlanLife('loaf'));
    } else if (mood === 'stretch') {
      masyaPlaySeq([['stretch', 3600, 'ms-breathe']], () => { masyaStartIdleBlink(); masyaPlanLife('stretch'); });
    } else if (mood === 'wash') {
      masyaClearTimers(); masyaShowFrame('wash', 'ms-breathe'); masyaPlanLife('wash');
    } else if (mood === 'tail') {
      masyaClearTimers(); masyaShowFrame('tail', 'ms-breathe'); masyaPlanLife('tail');
    } else if (mood === 'milk') {
      masyaClearTimers(); masyaShowFrame('milk', 'ms-breathe'); masyaPlanLife('milk');
    } else if (mood === 'bored') {
      masyaClearTimers(); masyaShowFrame('bored', 'ms-sleep'); masyaPlanLife('bored');
    } else if (mood === 'laser') {
      masyaClearTimers(); masyaShowFrame('laser', 'ms-breathe'); masyaPlanLife('laser');
    } else if (mood === 'jump') {
      masyaPlaySeq([
        ['jump_1', 340, 'ms-jump'], ['jump_2', 340, 'ms-jump'],
        ['jump_1', 340, 'ms-jump'], ['jump_2', 340, 'ms-jump'],
        ['jump_1', 320, 'ms-breathe']
      ], () => { masyaStartIdleBlink(); masyaPlanLife('jump'); });
    } else if (mood === 'error') {
      masyaClearTimers(); masyaShowFrame('error', 'ms-alert');
    } else if (mood === 'drag') {
      masyaClearTimers(); masyaShowFrame('drag', '');
    }

    if (tempMs > 0) {
      STATE._masyaTempTimer = setTimeout(() => {
        STATE._masyaTempTimer = null;
        if (CONFIG.ECO_MODE) setMasyaMood('eco', 0);
        else setMasyaMood('idle', 0);
      }, tempMs);
    }
  }

  function applyMasyaPet(t = loadUiTheme()) {
    const existing = document.getElementById('meetmate-masya-pet');
    if (t.masyaEnabled === false) {
      masyaClearTimers();
      if (existing) existing.remove();
      STATE._masyaImg = null;
      return;
    }
    if (isZoomOuterShellWithIframe && isZoomOuterShellWithIframe()) {
      if (existing) existing.style.display = 'none';
      return;
    }
    injectMasyaStyles();
    const size = Math.max(72, Math.min(180, Number(t.masyaSize) || 116));
    let el = existing;
    if (!el) {
      el = document.createElement('div');
      el.id = 'meetmate-masya-pet';
      el.title = 'Мася (клік — погладити, потягнути — перемістити)';
      const img = document.createElement('img');
      img.alt = 'Masya';
      el.appendChild(img);
      STATE._masyaImg = img;
      // Preload sprites silently
      Object.values(MASYA_SPRITES).forEach(u => { const p = new Image(); p.src = u; });

      // Saved position or default bottom-left
      let savedPos = null;
      try {
        const raw = (typeof GM_getValue === 'function') ? GM_getValue(MASYA_POS_KEY, '') : localStorage.getItem(MASYA_POS_KEY);
        if (raw) savedPos = JSON.parse(raw);
      } catch (_) {}
      if (savedPos && Number.isFinite(savedPos.left) && Number.isFinite(savedPos.top)) {
        el.style.left = Math.max(0, Math.min(window.innerWidth - size, savedPos.left)) + 'px';
        el.style.top = Math.max(0, Math.min(window.innerHeight - size, savedPos.top)) + 'px';
      } else {
        el.style.left = '14px';
        el.style.bottom = '14px';
      }

      let moved = false, ox = 0, oy = 0;
      el.addEventListener('pointerdown', e => {
        STATE._masyaDragging = true; moved = false;
        const r = el.getBoundingClientRect();
        ox = e.clientX - r.left; oy = e.clientY - r.top;
        el.setPointerCapture(e.pointerId);
      });
      el.addEventListener('pointermove', e => {
        if (!STATE._masyaDragging) return;
        moved = true;
        el.style.bottom = 'auto'; el.style.right = 'auto';
        const lx = Math.max(0, Math.min(window.innerWidth - size, e.clientX - ox));
        const ty = Math.max(0, Math.min(window.innerHeight - size, e.clientY - oy));
        el.style.left = lx + 'px'; el.style.top = ty + 'px';
        setMasyaMood('drag', 0);
      });
      el.addEventListener('pointerup', () => {
        if (!STATE._masyaDragging) return;
        STATE._masyaDragging = false;
        if (!moved) {
          setMasyaMood('purr', 2800);
        } else {
          const r = el.getBoundingClientRect();
          const data = JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) });
          try { if (typeof GM_setValue === 'function') GM_setValue(MASYA_POS_KEY, data); } catch (_) {}
          try { localStorage.setItem(MASYA_POS_KEY, data); } catch (_) {}
          setMasyaMood(CONFIG.ECO_MODE ? 'eco' : 'idle', 0);
        }
      });

      document.body.appendChild(el);
      setMasyaMood(CONFIG.ECO_MODE ? 'eco' : 'wave', 0);
    } else {
      el.style.display = 'flex';
    }
    el.style.width = size + 'px';
    el.style.height = size + 'px';
  }

  setTimeout(() => { try { applyMasyaPet(); } catch (_) {} }, 1400);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();