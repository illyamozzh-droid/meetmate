// ==UserScript==
// @name         Masya (Meet/Zoom)
// @namespace    https://github.com/illyamozzh-droid/meetmate
// @version      5.9.3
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
    ['clear', 'Очистити'],
    ['settings', '⚙️ Налаштування']
  ];

  const ISLAND_PRESETS = {
    '1': {
      mic: 'main', cam: 'main', leave: 'main', chat: 'main', summary: 'main', hud: 'main',
      quick: 'more', tg: 'more', ai: 'more', sim: 'more', eco: 'more', clear: 'more', settings: 'more'
    },
    '2': {
      mic: 'hide', cam: 'hide', leave: 'hide', chat: 'hide',
      tg: 'main', ai: 'main', summary: 'main', quick: 'main',
      hud: 'main', eco: 'main', sim: 'main', clear: 'main', settings: 'hide'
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
      ? ['mic', 'cam', 'leave', 'chat', 'summary', 'hud', 'settings', 'quick', 'tg', 'ai', 'eco', 'sim', 'clear']
      : ['tg', 'ai', 'summary', 'quick', 'hud', 'eco', 'sim', 'clear', 'settings', 'mic', 'cam', 'leave', 'chat'];
    const mainNodes = [];
    const moreNodes = [];
    const quickNodes = [];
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
      } else if (place === 'quick' && id !== 'quick') {
        btn.style.display = '';
        quickNodes.push(btn);
      } else {
        btn.style.display = 'none';
      }
    }

    // Populate floating Пульт cleanly without duplicating island buttons!
    const qi = STATE.quickIslandEl;
    if (qi) {
      const grip = STATE.quickDragGrip;
      const fixed = (STATE.quickFixedBtns || []).filter(Boolean);
      const calls = (STATE.quickCallBtns || []).filter(Boolean);
      const head = grip ? [grip] : [];
      if (cfg.mode === '3') {
        if (quickNodes.length > 0) {
          if (map.quick && !mainNodes.includes(map.quick) && !moreNodes.includes(map.quick)) {
            map.quick.style.display = '';
            mainNodes.unshift(map.quick);
          }
          calls.forEach(c => { c.style.display = 'none'; });
          fixed.forEach(f => { f.style.display = ''; });
          qi.replaceChildren(...head, ...quickNodes);
        } else {
          if (map.quick) map.quick.style.display = 'none';
          qi.classList.remove('open');
          qi.replaceChildren(...head, ...fixed);
        }
      } else if (cfg.mode === '1') {
        // Mode 1 already has mic/cam/leave/chat on island -> Пульт holds Налаштування + Ігри/Шпора (no dupes!)
        if (map.quick && !mainNodes.includes(map.quick)) {
          map.quick.style.display = '';
          mainNodes.unshift(map.quick);
        }
        calls.forEach(c => { c.style.display = 'none'; });
        fixed.forEach(f => { f.style.display = ''; });
        qi.replaceChildren(...head, ...fixed);
      } else {
        // Mode 2 hides call buttons on island -> full call controls inside Пульт
        calls.forEach(c => { c.style.display = ''; });
        fixed.forEach(f => { f.style.display = ''; });
        qi.replaceChildren(...head, ...calls, ...fixed);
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
        chip: mmLang('🎮 Ігри', '🎮 Игры'),
        join: mmLang('🚀 Вхід', '🚀 Вход'),
        masya: mmLang('🐾 Компаньйон', '🐾 Компаньон'),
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
    AUTO_OPEN_CHAT_ON_JOIN: false,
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
      if (typeof saved.AUTO_JOIN === 'boolean') CONFIG.AUTO_JOIN = saved.AUTO_JOIN;
      if (typeof saved.AUTO_MUTE_MIC_BEFORE_JOIN === 'boolean') CONFIG.AUTO_MUTE_MIC_BEFORE_JOIN = saved.AUTO_MUTE_MIC_BEFORE_JOIN;
      if (typeof saved.AUTO_TURN_CAMERA_OFF_BEFORE_JOIN === 'boolean') CONFIG.AUTO_TURN_CAMERA_OFF_BEFORE_JOIN = saved.AUTO_TURN_CAMERA_OFF_BEFORE_JOIN;
      if (typeof saved.AUTO_ENABLE_CAPTIONS === 'boolean') CONFIG.AUTO_ENABLE_CAPTIONS = saved.AUTO_ENABLE_CAPTIONS;
      if (typeof saved.AUTO_OPEN_CHAT_ON_JOIN === 'boolean') CONFIG.AUTO_OPEN_CHAT_ON_JOIN = saved.AUTO_OPEN_CHAT_ON_JOIN;
      if (Number.isFinite(Number(saved.OPEN_BEFORE_MINUTES)) && Number(saved.OPEN_BEFORE_MINUTES) >= 0 && Number(saved.OPEN_BEFORE_MINUTES) <= 30) CONFIG.OPEN_BEFORE_MINUTES = Math.round(Number(saved.OPEN_BEFORE_MINUTES));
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
    if (!STATE.lessonTranscript.length) return;
    if (!force && !isInActiveCall()) return;
    const now = NOW();
    if (!force && now - (STATE.lastBackupAt || 0) < 10000) return;
    STATE.lastBackupAt = now;
    try {
      const key = getCallBackupKey();
      const payload = JSON.stringify({
        ts: now,
        lines: STATE.lessonTranscript.slice(-400),
        buffer: (STATE.buffer || []).slice(-30),
      });
      try { localStorage.setItem(key, payload); } catch (_) {}
      try { if (typeof GM_setValue === 'function') GM_setValue(key, payload); } catch (_) {}
      // Sync transcript to Cloudflare KV every 45s (or immediately on unload/leave!) so /summary works even after closing Meet!
      if (isCloudMode() && CONFIG.CLOUD_TOKEN && (force || now - (STATE._lastCloudTxSyncAt || 0) >= 45000)) {
        STATE._lastCloudTxSyncAt = now;
        const _curL = (typeof getUpcomingLesson === 'function') ? getUpcomingLesson() : null;
        const _subj = (_curL && _curL.subject) || '';
        fetch(`${CONFIG.CLOUD_URL}/api/saveTranscript`, {
          method: 'POST',
          keepalive: true,
          headers: { 'Content-Type': 'application/json', 'X-MeetMate-Token': CONFIG.CLOUD_TOKEN },
          body: JSON.stringify({ lines: STATE.lessonTranscript.slice(-250), subject: _subj }),
        }).catch(() => {});
      }
    } catch (_) {}
  }

  function restoreTranscriptBackupIfAny() {
    if (STATE._backupRestoredForPage) return;
    try {
      const key = getCallBackupKey();
      let raw = '';
      try { if (typeof GM_getValue === 'function') raw = GM_getValue(key, '') || ''; } catch (_) {}
      if (!raw) {
        try { raw = localStorage.getItem(key) || ''; } catch (_) {}
      }
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.lines) || !parsed.lines.length) return;
      if (NOW() - Number(parsed.ts || 0) >= 180 * 60 * 1000) return;
      STATE._backupRestoredForPage = true;
      // MERGE saved lines before any new lines captured during reload (never abort just because 1 line arrived first!)
      const existing = Array.isArray(STATE.lessonTranscript) ? STATE.lessonTranscript : [];
      const seen = new Set(parsed.lines.map(x => String(x || '').trim()));
      const tail = existing.filter(x => !seen.has(String(x || '').trim()));
      STATE.lessonTranscript = [...parsed.lines, ...tail].slice(-400);
      // Also restore recent STATE.buffer so HUD & /last & /ask work immediately after reload!
      if (Array.isArray(parsed.buffer) && parsed.buffer.length && (!STATE.buffer || STATE.buffer.length < 3)) {
        const bSeen = new Set((STATE.buffer || []).map(i => String((i && i.text) || '').trim()));
        const restoredBuf = parsed.buffer.filter(i => i && i.text && !bSeen.has(String(i.text).trim()));
        STATE.buffer = [...restoredBuf, ...(STATE.buffer || [])].slice(-30);
      }
      pushDiagLog(`Відновлено ${STATE.lessonTranscript.length} рядків із бекапу`);
      setStatus(`♻️ Відновлено транскрипт (${STATE.lessonTranscript.length} ряд.)`, 'active');
    } catch (_) {}
  }

  function clearTranscriptBackup() {
    const key = getCallBackupKey();
    STATE._backupRestoredForPage = false;
    try { localStorage.removeItem(key); } catch (_) {}
    try { if (typeof GM_setValue === 'function') GM_setValue(key, ''); } catch (_) {}
  }

  // Flush transcript immediately on refresh / tab close / background switch!
  try {
    window.addEventListener('pagehide', () => saveTranscriptBackup(true));
    window.addEventListener('beforeunload', () => saveTranscriptBackup(true));
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') saveTranscriptBackup(true);
    });
  } catch (_) {}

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

  const CALLOUT_CUE_RE = /(\?|(?<!\p{L})(ти тут|ты тут|ти є|ты есть|відповідай|отвечай|відповідь|ответ|прочитай|читай|скажи|назви|назови|будь ласка|пожалуйста|давай|включи|увімкни|мікро|микро|камеру|не чути|не слышно|слышно|підключись|подключись|що скажеш|что скажешь|до дошки|к доске|далі|дальше|перевір|проверь|продовжуй|продолжай|твій|твоя|твоє|твой|твоё|слухаєш|слушаешь|де ти|где ты|зараз|сейчас|хто|кто|приклади|номер|завдання|задание|готов|готова|реши|покажи|повтори|твоя очередь|твоя черга|следующий|наступний|are you here|are you there|your turn|go ahead|please read|read please|answer|speak|tell us|can you hear|unmute|turn on mic|turn on camera|next one|what do you think|continue|ready|please|jsi tady|jste tady|jseš tady|přečti|čti|odpověz|řekni|prosím|pokračuj|další|zkus|můžeš|slyšíš|zapni mikrofon|zapni kameru|co myslíš|připraven|připravena|tvoje řada|vaše řada)(?!\p{L}))/iu;

  function normalizeAsrPhonetic(raw) {
    let s = String(raw || '').toLocaleLowerCase('uk-UA').trim();
    if (!s) return '';
    // Pre-map Czech / Polish / European diacritics BEFORE NFD stripping so sounds survive!
    s = s
      .replace(/ž/g, 'ж').replace(/š/g, 'ш').replace(/č/g, 'ч').replace(/ř/g, 'р')
      .replace(/ď/g, 'д').replace(/ť/g, 'т').replace(/ň/g, 'н').replace(/ě/g, 'е')
      .replace(/ů/g, 'у').replace(/ł/g, 'л').replace(/ß/g, 'с');
    // Strip remaining combining diacritics (á, é, í, ý, ú, ä, ö, ü, ó, ñ, etc.)
    s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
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
    const islandSettingsBtn = document.createElement('button');
    islandSettingsBtn.id = 'mm-island-settings';
    islandSettingsBtn.textContent = '⚙️ Налаштування';
    islandSettingsBtn.addEventListener('click', () => {
      try { if (typeof settingsModal !== 'undefined' && settingsModal) settingsModal.classList.add('open'); } catch (_) {}
      try { if (typeof quickSettingsBtn !== 'undefined' && quickSettingsBtn) quickSettingsBtn.click(); } catch (_) {}
    });
    STATE.islandBtnMap = {
      mic: islandMicBtn, cam: islandCamBtn, leave: islandLeaveBtn, chat: islandChatBtn,
      tg: tgBtn, ai: aiBtn, summary: summaryBtn, quick: quickToggleBtn,
      hud: hudBtn, eco: ecoBtn, sim: simTestBtn, clear: clearBtn, settings: islandSettingsBtn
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
    STATE.quickIslandEl = quickIsland;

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
    STATE.quickDragGrip = quickDragGrip;
    STATE.quickCallBtns = [quickCamBtn, quickMicBtn, quickChatBtn, quickLeaveBtn];
    STATE.quickFixedBtns = [quickSettingsBtn, quickExtrasRow];
    applyIslandLayout();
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
      (() => { const h = document.createElement('div'); h.textContent = '🐾 Налаштування компаньйона'; h.style.cssText = 'font-size:11.5px;font-weight:700;color:#7dd3fc;'; return h; })(),
      makeSimpleSw('Увімкнути компаньйона', curInitTheme.masyaEnabled !== false, v => { saveUiTheme({ masyaEnabled: v }); try { applyMasyaPet(); } catch (_) {} }),
      makeProSlider('Розмір компаньйона', 72, 220, 4, Number(curInitTheme.masyaSize) || 124, 'px', v => { saveUiTheme({ masyaSize: v }); try { applyMasyaPet(); } catch (_) {} }).el,
      (() => {
        const cr = document.createElement('div');
        cr.style.cssText = 'display:flex;gap:4px;';
        [['tl', '↖ Лів-верх'], ['tr', '↗ Прав-верх'], ['bl', '↙ Лів-низ']].forEach(([k, lbl]) => {
          const cb = document.createElement('button');
          cb.type = 'button'; cb.className = 'quick-btn';
          cb.style.cssText = 'flex:1;padding:4px 5px;font-size:11px;';
          cb.textContent = lbl;
          cb.addEventListener('click', () => { saveUiTheme({ masyaCorner: k, masyaEnabled: true }); try { if (typeof GM_setValue === 'function') GM_setValue(MASYA_POS_KEY, ''); localStorage.removeItem(MASYA_POS_KEY); const el = document.getElementById('meetmate-masya-pet'); if (el) { el.style.left = el.style.right = el.style.top = el.style.bottom = ''; if (k.includes('l')) el.style.left='14px'; else el.style.right='14px'; if (k.includes('t')) el.style.top='14px'; else el.style.bottom='14px'; } applyMasyaPet(); } catch (_) {} });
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
    modeHint.textContent = '1 — основні без дублів · 2 — розширений + Пульт дзвінка · 3 — свій набір (Основний / Ще / Пульт / Приховати; порожні ховаються)';

    const curLayoutInit = loadIslandLayout();
    for (const [id, label] of ISLAND_BUTTON_DEFS) {
      const r = document.createElement('div');
      r.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px;';
      const lbl = document.createElement('span');
      lbl.textContent = label;
      const sel = document.createElement('select');
      sel.style.cssText = 'font-size:11px;padding:2px 6px;border-radius:6px;background:rgba(15,23,42,0.85);color:#e2e8f0;border:1px solid rgba(255,255,255,0.18);';
      const optsList = id === 'quick'
        ? [['main', 'Основний'], ['more', 'У «Ще»'], ['hide', 'Приховати']]
        : [['main', 'Основний'], ['more', 'У «Ще»'], ['quick', 'У «Пульт»'], ['hide', 'Приховати']];
      for (const [val, txt] of optsList) {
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
        chipPetSep.textContent = '🐾 Мася (додатково — реакції на урок)';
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
        ['join', '🚀 Вхід'],
        ['masya', '🐾 Компаньйон'],
        ['look', '🎨 Вигляд'],
        ['chip', '🎮 Ігри'],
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
      moveTo('chip', extrasDetails, cardTrail);
      // === Join Settings Tab (defaults match current live config!) ===
      const joinLeadRow = document.createElement('div');
      joinLeadRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;';
      const joinLeadLbl = document.createElement('span');
      joinLeadLbl.textContent = 'За скільки хвилин до уроку підключатись';
      const joinLeadInp = document.createElement('input');
      joinLeadInp.type = 'number'; joinLeadInp.min = '0'; joinLeadInp.max = '30'; joinLeadInp.step = '1';
      joinLeadInp.value = String(Number.isFinite(Number(CONFIG.OPEN_BEFORE_MINUTES)) ? Number(CONFIG.OPEN_BEFORE_MINUTES) : 1);
      joinLeadInp.style.cssText = 'width:68px;padding:5px 8px;border-radius:8px;border:1px solid rgba(148,163,184,0.3);background:rgba(15,23,42,0.85);color:#f1f5f9;font-size:12px;text-align:center;';
      joinLeadInp.addEventListener('change', () => {
        const v = Math.max(0, Math.min(30, Math.round(Number(joinLeadInp.value) || 0)));
        joinLeadInp.value = String(v);
        CONFIG.OPEN_BEFORE_MINUTES = v;
        saveSettingsObject({ OPEN_BEFORE_MINUTES: v });
      });
      joinLeadRow.append(joinLeadLbl, joinLeadInp);

      const capWarn = document.createElement('div');
      capWarn.style.cssText = 'font-size:11px;line-height:1.38;padding:7px 9px;border-radius:8px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.32);color:#fde68a;';
      capWarn.textContent = '⚠️ На Android без субтитрів розпізнавання голосу й тригери не працюватимуть (у мобільному браузері немає захоплення звуку вкладки).';

      const joinCard = makeProCard(
        '🚀 Автопідключення до уроку',
        makeSimpleSw('Автоматично входити на урок (Auto-Join)', CONFIG.AUTO_JOIN !== false, v => {
          CONFIG.AUTO_JOIN = v; saveSettingsObject({ AUTO_JOIN: v });
        }),
        joinLeadRow
      );
      const joinMediaCard = makeProCard(
        '🎛 Дії одразу при вході',
        makeSimpleSw('Вимикати мікрофон при вході', CONFIG.AUTO_MUTE_MIC_BEFORE_JOIN !== false, v => {
          CONFIG.AUTO_MUTE_MIC_BEFORE_JOIN = v; saveSettingsObject({ AUTO_MUTE_MIC_BEFORE_JOIN: v });
        }),
        makeSimpleSw('Вимикати камеру при вході', CONFIG.AUTO_TURN_CAMERA_OFF_BEFORE_JOIN !== false, v => {
          CONFIG.AUTO_TURN_CAMERA_OFF_BEFORE_JOIN = v; saveSettingsObject({ AUTO_TURN_CAMERA_OFF_BEFORE_JOIN: v });
        }),
        makeSimpleSw('Автоматично вмикати субтитри', CONFIG.AUTO_ENABLE_CAPTIONS !== false, v => {
          CONFIG.AUTO_ENABLE_CAPTIONS = v;
          if (!v) STATE.captionsConfirmedOn = false;
          saveSettingsObject({ AUTO_ENABLE_CAPTIONS: v });
        }),
        capWarn,
        makeSimpleSw('Відкривати чат одразу при вході', Boolean(CONFIG.AUTO_OPEN_CHAT_ON_JOIN), v => {
          CONFIG.AUTO_OPEN_CHAT_ON_JOIN = v; saveSettingsObject({ AUTO_OPEN_CHAT_ON_JOIN: v });
        })
      );
      moveTo('join', joinCard, joinMediaCard);

      const compStudioIntro = document.createElement('div');
      compStudioIntro.style.cssText = 'font-size:11.5px;opacity:.84;line-height:1.4;padding:8px 10px;border-radius:10px;background:rgba(56,189,248,0.08);border:1px solid rgba(56,189,248,0.22);color:#e0f2fe;';
      compStudioIntro.textContent = '🐾 Персональний живий компаньйон у кутку екрана. Можна залишити стандартний пак, перейменувати, завантажити свій пак (.json / посилання) або замінити будь-який кадр окремо.';

      const compNameRow = document.createElement('div');
      compNameRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;';
      const compNameLbl = document.createElement('span'); compNameLbl.textContent = 'Ім’я компаньйона';
      const compNameInp = document.createElement('input');
      compNameInp.type = 'text';
      compNameInp.placeholder = 'Напр., Котик, Піксель…';
      compNameInp.value = String(curInitTheme.companionName || 'Мася');
      compNameInp.style.cssText = 'flex:1;max-width:170px;padding:5px 8px;border-radius:8px;border:1px solid rgba(148,163,184,0.3);background:rgba(15,23,42,0.85);color:#f1f5f9;font-size:12px;';
      compNameInp.addEventListener('change', () => {
        saveUiTheme({ companionName: compNameInp.value.trim() || 'Компаньйон' });
        refreshCompanionTitle();
      });
      compNameRow.append(compNameLbl, compNameInp);

      const compTempoRow = document.createElement('div');
      compTempoRow.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;margin-top:6px;';
      const compTempoLbl = document.createElement('span'); compTempoLbl.textContent = 'Ритм поведінки';
      const compTempoSel = document.createElement('select');
      compTempoSel.style.cssText = 'padding:4px 8px;border-radius:8px;border:1px solid rgba(148,163,184,0.3);background:rgba(15,23,42,0.85);color:#f1f5f9;font-size:11.5px;';
      for (const [val, txt] of [['calm', '😴 Спокійний (як кішка)'], ['relaxed', '🌿 Помірний'], ['lively', '⚡ Живий']]) {
        const o = document.createElement('option'); o.value = val; o.textContent = txt;
        if ((curInitTheme.companionTempo || 'calm') === val) o.selected = true;
        compTempoSel.appendChild(o);
      }
      compTempoSel.addEventListener('change', () => {
        saveUiTheme({ companionTempo: compTempoSel.value });
        try { masyaPlanLife('idle'); } catch (_) {}
      });
      compTempoRow.append(compTempoLbl, compTempoSel);

      const compTestRow = document.createElement('div');
      compTestRow.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;';
      const mkCompBtn = (txt, fn) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'quick-btn';
        b.style.cssText = 'flex:1;min-width:95px;padding:6px 8px;font-size:11.5px;';
        b.textContent = txt; b.addEventListener('click', fn); return b;
      };
      compTestRow.append(
        mkCompBtn('👋 Привіт', () => { try { setMasyaMood('wave', 0); } catch (_) {} }),
        mkCompBtn('❗ Тригер (!)', () => { try { setMasyaMood('alert', 4500); } catch (_) {} }),
        mkCompBtn('😴 Сон', () => { try { setMasyaMood('sleep', 0); } catch (_) {} }),
        mkCompBtn('💡 Вчиться', () => { try { setMasyaMood('study', 0); } catch (_) {} }),
        mkCompBtn('💗 Бувай', () => { try { setMasyaMood('bye', 0); } catch (_) {} }),
        mkCompBtn('👀 Озирається', () => { try { setMasyaMood('look', 0); } catch (_) {} }),
        mkCompBtn('🍞 Мне плед', () => { try { setMasyaMood('knead', 0); } catch (_) {} }),
        mkCompBtn('📦 Коробка', () => { try { setMasyaMood('box', 0); } catch (_) {} }),
        mkCompBtn('🚶 Гуляє', () => { try { setMasyaMood('walk', 0); } catch (_) {} }),
        mkCompBtn('😲 Здивувалась', () => { try { setMasyaMood('startle', 0); } catch (_) {} }),
        mkCompBtn('🐾 Чухає вушко', () => { try { setMasyaMood('scratch', 0); } catch (_) {} }),
        mkCompBtn('⚽ М’ячик', () => { try { setMasyaMood('ball', 0); } catch (_) {} }),
        mkCompBtn('🦋 Метелик', () => { try { setMasyaMood('fly', 0); } catch (_) {} }),
        mkCompBtn('🥱 Клює носом', () => { try { setMasyaMood('nod', 0); } catch (_) {} }),
        mkCompBtn('🎀 Пір’ячко', () => { try { setMasyaMood('wand', 0); } catch (_) {} }),
        mkCompBtn('🐭 Мишка', () => { try { setMasyaMood('mouse', 0); } catch (_) {} }),
        mkCompBtn('🛏 Лежанка', () => { try { setMasyaMood('bed', 0); } catch (_) {} }),
        mkCompBtn('↺ Позиція', () => {
          try {
            if (typeof GM_setValue === 'function') GM_setValue(MASYA_POS_KEY, '');
            localStorage.removeItem(MASYA_POS_KEY);
            const el = document.getElementById('meetmate-masya-pet');
            if (el) { el.style.top = el.style.right = ''; el.style.left = '14px'; el.style.bottom = '14px'; }
            applyMasyaPet();
          } catch (_) {}
        })
      );

      // Pack Import / Export (JSON file or URL!)
      const packStatus = document.createElement('div');
      packStatus.style.cssText = 'font-size:11px;opacity:.78;min-height:14px;';
      const packInput = document.createElement('input');
      packInput.type = 'file'; packInput.accept = '.json,application/json'; packInput.style.display = 'none';
      packInput.addEventListener('change', async () => {
        const f = packInput.files && packInput.files[0]; if (!f) return;
        try {
          const obj = JSON.parse(await f.text());
          const frames = obj && obj.frames && typeof obj.frames === 'object' ? obj.frames : obj;
          let count = 0;
          for (const [k, v] of Object.entries(frames)) {
            if (typeof v === 'string' && v.startsWith('data:image/')) {
              await saveCustomCompanionFrame(k, v); count++;
            }
          }
          if (obj && typeof obj.name === 'string' && obj.name.trim()) {
            saveUiTheme({ companionName: obj.name.trim() });
            compNameInp.value = obj.name.trim();
            refreshCompanionTitle();
          }
          packStatus.textContent = `✅ Імпортовано кадрів: ${count}`;
          setMasyaMood('wave', 0);
        } catch (e) { packStatus.textContent = '❌ Помилка JSON-паку'; }
        packInput.value = '';
      });

      const packUrlInp = document.createElement('input');
      packUrlInp.type = 'url'; packUrlInp.placeholder = 'https://.../companion-pack.json';
      packUrlInp.style.cssText = 'width:100%;padding:6px 8px;border-radius:8px;border:1px solid rgba(148,163,184,0.28);background:rgba(15,23,42,0.85);color:#f1f5f9;font-size:11.5px;margin-top:6px;';

      const packRow = document.createElement('div');
      packRow.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;margin-top:6px;';
      packRow.append(
        mkCompBtn('📥 Імпорт JSON', () => packInput.click()),
        mkCompBtn('🌐 З URL', async () => {
          const u = packUrlInp.value.trim(); if (!u) return;
          packStatus.textContent = '⏳ Завантажую пак…';
          try {
            const res = await fetch(u); if (!res.ok) throw new Error('HTTP ' + res.status);
            const obj = await res.json();
            const frames = obj && obj.frames && typeof obj.frames === 'object' ? obj.frames : obj;
            let count = 0;
            for (const [k, v] of Object.entries(frames)) {
              if (typeof v === 'string' && v.startsWith('data:image/')) {
                await saveCustomCompanionFrame(k, v); count++;
              }
            }
            if (obj && typeof obj.name === 'string' && obj.name.trim()) {
              saveUiTheme({ companionName: obj.name.trim() });
              compNameInp.value = obj.name.trim();
              refreshCompanionTitle();
            }
            packStatus.textContent = `✅ Завантажено кадрів: ${count}`;
            setMasyaMood('wave', 0);
          } catch (e) { packStatus.textContent = '❌ Не вдалося завантажити з URL'; }
        }),
        mkCompBtn('📤 Експорт JSON', () => {
          const nm = String(loadUiTheme().companionName || 'Компаньйон').trim() || 'companion';
          const merged = { ...MASYA_SPRITES, ...(STATE._customCompanionFrames || {}) };
          const blob = new Blob([JSON.stringify({ name: nm, version: 1, frames: merged })], { type: 'application/json' });
          const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
          a.download = `${nm.toLowerCase().replace(/[^a-z0-9а-яіїєґ_-]+/gi, '_')}_pack.json`;
          a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1500);
          packStatus.textContent = '📤 Пак експортовано у .json';
        }),
        mkCompBtn('🗑 Скинути все', async () => {
          await clearAllCustomCompanionFrames();
          saveUiTheme({ companionName: 'Мася', companionTempo: 'calm' });
          compNameInp.value = 'Мася'; compTempoSel.value = 'calm';
          refreshCompanionTitle(); setMasyaMood('idle', 0);
          packStatus.textContent = '♻️ Повернуто стандартний пак';
        })
      );
      const compPackCard = makeProCard('📦 Імпорт / експорт паку (з файлу або інтернету)', packUrlInp, packRow, packStatus, packInput);

      // Per-frame uploader (PNG / WebP / GIF)
      const framesDetails = document.createElement('details');
      framesDetails.style.cssText = 'border:1px solid rgba(255,255,255,0.14);border-radius:10px;padding:8px 10px;background:rgba(255,255,255,0.03);';
      const framesSummary = document.createElement('summary');
      framesSummary.textContent = '🎞 Покадрова заміна (PNG / WebP / GIF)';
      framesSummary.style.cssText = 'cursor:pointer;font-size:12px;font-weight:700;color:#e0f2fe;';
      const framesList = document.createElement('div');
      framesList.style.cssText = 'display:flex;flex-direction:column;gap:5px;margin-top:8px;';
      const FRAME_LABELS = [
        ['idle','Спокійно (idle)'], ['blink_1','Моргання 1'], ['blink_2','Моргання 2'],
        ['wave_1','Привіт 1'], ['wave_2','Привіт 2'], ['wave_3','Привіт 3'],
        ['alert','Тригер (!)'], ['think','Думає (?)'], ['sleep','Сон (zZz)'],
        ['bored','Нудьгує (...)'], ['loaf_1','Лягає 1'], ['loaf_2','Буханка 2'],
        ['stretch','Потягується'], ['wash','Вмивається'], ['tail','Хвостик'],
        ['milk','Молочко'], ['laser','Лазер'], ['jump_1','Стрибок 1'], ['jump_2','Стрибок 2'],
        ['play_ball','Клубок'], ['happy','Радий'], ['purr','Мурчить'],
        ['bye_1','Бувай 1'], ['bye_2','Бувай 2 (❤️)'], ['nap_1','Дрімає 1'], ['nap_2','Дрімає 2 (zZz)'], ['study_1','Конспект 1'], ['study_2','Ідея 2 (💡)'], ['wash_1','Вмивається 1'], ['wash_2','Вмивається 2'], ['look_l','Дивиться вліво'], ['look_r','Дивиться вправо'], ['walk_1','Крок 1'], ['walk_2','Крок 2'], ['knead_1','Мне плед 1'], ['knead_2','Мне плед 2'], ['box_1','Коробка (ховається)'], ['box_2','Коробка (вистрибує)'], ['startle_1','Здивувалась 1'], ['startle_2','Здивувалась 2'], ['scratch_1','Чухає вушко 1'], ['scratch_2','Чухає вушко 2'], ['ball_1','Катає м’ячик 1'], ['ball_2','Катає м’ячик 2'], ['fly_1','Метелик 1'], ['fly_2','Метелик 2'], ['nod_1','Клює носом 1'], ['nod_2','Прокинулась 2'], ['eco','Еко (плед)'], ['error','Помилка (!?)'], ['drag','Перетягування']
      ];
      for (const [key, label] of FRAME_LABELS) {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:11.5px;';
        const lbl = document.createElement('span'); lbl.textContent = label; lbl.style.flex = '1';
        const finp = document.createElement('input');
        finp.type = 'file'; finp.accept = 'image/*'; finp.style.display = 'none';
        finp.addEventListener('change', () => {
          const f = finp.files && finp.files[0]; if (!f) return;
          const rd = new FileReader();
          rd.onload = async () => {
            await saveCustomCompanionFrame(key, String(rd.result || ''));
            packStatus.textContent = `✅ Оновлено кадр: ${label}`;
            if (STATE._masyaImg) { STATE._masyaImg.dataset.frame = ''; masyaShowFrame(key, 'ms-breathe'); }
          };
          rd.readAsDataURL(f); finp.value = '';
        });
        const up = document.createElement('button');
        up.type = 'button'; up.className = 'quick-btn';
        up.style.cssText = 'padding:3px 8px;font-size:11px;width:auto;';
        up.textContent = 'Завантажити';
        up.addEventListener('click', () => finp.click());
        const rst = document.createElement('button');
        rst.type = 'button'; rst.className = 'quick-btn';
        rst.style.cssText = 'padding:3px 7px;font-size:11px;width:auto;';
        rst.textContent = '↺'; rst.title = 'Скинути цей кадр';
        rst.addEventListener('click', async () => {
          await deleteCustomCompanionFrame(key);
          packStatus.textContent = `♻️ Скинуто кадр: ${label}`;
        });
        row.append(lbl, up, rst, finp);
        framesList.appendChild(row);
      }
      framesDetails.append(framesSummary, framesList);

      const compToysBarRow = makeSimpleSw('🧸 Плаваючий острівець іграшок', Boolean(curInitTheme.companionToysBar), v => { saveUiTheme({ companionToysBar: v }); try { applyMasyaToysBar(); } catch (_) {} });
      const compIdentityCard = makeProCard('✏️ Ім’я та характер', compNameRow, compTempoRow, compToysBarRow, compTestRow);
      moveTo('masya', compStudioIntro, cardChip, compIdentityCard, compPackCard, framesDetails);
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
    const url = `${CONFIG.CLOUD_URL.replace(/\/+$/, '')}${path}`;
    const payload = JSON.stringify(body || {});
    let lastErr = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      let res;
      try {
        res = await gmRequest({
          method: 'POST',
          timeout,
          url,
          headers: {
            'Content-Type': 'application/json',
            'X-MeetMate-Token': CONFIG.CLOUD_TOKEN
          },
          data: payload
        });
      } catch (netErr) {
        lastErr = netErr;
        if (attempt === 0) { await new Promise(r => setTimeout(r, 900)); continue; }
        throw netErr;
      }
      const rawTxt = String(res.responseText || '').trim();
      const isHtml = /^\s*</.test(rawTxt);
      let data = {};
      if (!isHtml && rawTxt) {
        try {
          data = JSON.parse(rawTxt);
        } catch (_) {
          data = { _parseError: true };
        }
      }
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
      const isTransient = isHtml || data._parseError || res.status === 0 || res.status === 502 || res.status === 503 || res.status === 504 || (res.status >= 520 && res.status <= 524);
      if (isTransient && attempt === 0) {
        await new Promise(r => setTimeout(r, 900));
        continue;
      }
      if (isHtml || data._parseError) {
        const msg = CONFIG.APP_LANG === 'ru'
          ? `Cloud HTTP ${res.status || '?'} (временный HTML-сбой/таймаут сервера)`
          : `Cloud HTTP ${res.status || '?'} (тимчасовий HTML-збій/таймаут сервера)`;
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }
      if (res.status < 200 || res.status >= 300 || data.ok === false) {
        const err = new Error(data.error || `Cloud HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return data;
    }
    throw lastErr || new Error('Cloud request failed');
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
    const hasLeaveInside = el => !!el.querySelector('button[aria-label*="залишити" i], button[aria-label*="leave" i], button[aria-label*="завершити" i], button[aria-label*="покинуть" i], button[aria-label*="выйти" i], button[aria-label*="opustit" i]');
    const isSidePanel = el => {
      const txt = normalizeText(el.innerText || '').toLocaleLowerCase('uk-UA');
      return /(?:організатор зустрічі|ще немає повідомлень чату|учасників на зустрічі|вимкнути мікрофон користувача|дозволити учасникам надсилати|организатор встречи|пока нет сообщений в чате|участников на встрече|отключить микрофон пользователя)/i.test(txt);
    };

    const isBannerNoise = el => {
      const txt = normalizeText(el.innerText || el.textContent || '').toLocaleLowerCase('uk-UA');
      return /(?:щоб вийти з повноекранного|to exit full screen|чтобы выйти из полноэкранного|проводится показ с аннотациями|ви показуєте екран|вы показываете экран)/i.test(txt);
    };
    const labeledSelectors = [
      '[role="region"][aria-label*="caption" i]',
      '[role="region"][aria-label*="subtitle" i]',
      '[role="region"][aria-label*="субтитр" i]',
      '[role="region"][aria-label*="titulk" i]',
      '[aria-label*="субтитр" i][role="region"]',
      '[aria-label*="субтитр" i]',
      '[aria-label*="titulk" i]',
      '[aria-label*="captions" i]',
      '[aria-label*="титр" i]',
      '.a4cQT',
      '[jsname="YSxPC"]',
      '.nMcdL',
      '.iOzk7',
      '.TBMuR'
    ];
    for (const selector of labeledSelectors) {
      const candidates = [...document.querySelectorAll(selector)].filter(el => {
        if (isHelperOrControlElement(el) || hasLeaveInside(el) || isSidePanel(el) || isBannerNoise(el)) return false;
        const rect = el.getBoundingClientRect();
        return rect.width >= 120 && rect.height >= 20;
      });
      if (candidates.length) {
        // Pick the container with the MOST live caption text (never an empty/tiny toast!)
        candidates.sort((a, b) => ((b.innerText || '').length - (a.innerText || '').length));
        return candidates[0];
      }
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
    fastBox.style.cssText = 'font-size:14px;font-weight:600;color:#ffffff;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.12);border-radius:10px;padding:8px 10px;white-space:pre-wrap;line-height:1.38;max-height:145px;overflow-y:auto;-webkit-overflow-scrolling:touch;';

    const detailBox = document.createElement('div');
    detailBox.id = 'mm-hud-detail';
    detailBox.style.cssText = 'margin-top:7px;font-size:12.5px;color:#e2e8f0;white-space:pre-wrap;line-height:1.45;max-height:220px;overflow-y:auto;-webkit-overflow-scrolling:touch;padding-right:4px;border-top:1px solid rgba(255,255,255,0.1);padding-top:6px;display:none;';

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
    nextBtn.textContent = '➡️ Далі';

    const allBtn = document.createElement('button');
    allBtn.id = 'mm-hud-all';
    allBtn.type = 'button';
    allBtn.style.cssText = 'flex:1;border:1px solid rgba(192,132,252,0.5);background:rgba(126,34,206,0.55);color:#fff;border-radius:8px;padding:6px 8px;font-size:12px;font-weight:600;cursor:pointer;';
    allBtn.textContent = '📋 Все';

    const resetBtn = document.createElement('button');
    resetBtn.id = 'mm-hud-reset';
    resetBtn.type = 'button';
    resetBtn.title = 'Скинути лічильник завдань на цьому слайді';
    resetBtn.style.cssText = 'flex:0 0 auto;border:1px solid rgba(148,163,184,0.35);background:rgba(51,65,85,0.65);color:#e2e8f0;border-radius:8px;padding:6px 9px;font-size:12px;font-weight:700;cursor:pointer;';
    resetBtn.textContent = '↺';

    footer.append(explainBtn, nextBtn, allBtn, resetBtn);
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
    hud.querySelector('#mm-hud-all').addEventListener('click', () => {
      runQuickHudSolveAll();
    });
    hud.querySelector('#mm-hud-reset').addEventListener('click', () => {
      STATE._hudSolvedHistory = [];
      STATE._hudLastVisualGrid = null;
      STATE._hudLastSolveAt = 0;
      showQuickHud({ sourceLabel: '↺ Лічильник скинуто', fastText: 'Готовий почати з першого пункту.' });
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
    masyaSize: 124,
    masyaCorner: 'bl',
    companionName: 'Мася',
    companionTempo: 'calm',
    companionToysBar: false,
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
    const _trLines = (STATE.buffer.length ? STATE.buffer.slice(-16) : (STATE.lessonTranscript || []).slice(-16));
    const freshContext = _trLines.map(i => (typeof i === 'string' ? i : i.text) || '').filter(Boolean).join('\n').slice(-Math.max(CONFIG.MAX_CONTEXT_CHARS || 1200, 1800)).trim();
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

  async function runQuickHudSolveAll() {
    try { const _r = findCaptionsRoot(); if (_r) readCaptionSnapshot(_r); } catch (_) {}
    const _trLines = (STATE.buffer.length ? STATE.buffer.slice(-20) : (STATE.lessonTranscript || []).slice(-20));
    const freshContext = _trLines.map(i => (typeof i === 'string' ? i : i.text) || '').filter(Boolean).join('\n').slice(-2600).trim();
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
      sourceLabel: frame
        ? `📋 Вирішую все (${frame.kind} ${frame.width}×${frame.height}${freshContext ? ' + субтитри' : ''})`
        : '📋 Вирішую все (субтитри)',
      fastText: '⏳ Збираю відповіді на всі завдання…',
      detailText: ''
    });
    const hud = ensureQuickHud();
    const detailEl = hud.querySelector('#mm-hud-detail');
    if (detailEl) { detailEl.textContent = ''; detailEl.style.display = 'none'; }

    const prompt = [
      'УВАЖНО проаналізуй РАЗОМ скріншот екрана І останні субтитри (якщо це аудіювання / порожня таблиця — ОБОВ’ЯЗКОВО бери відповіді із субтитрів!).',
      'Дай відповіді на ВСІ видимі завдання, пропуски (1), (2), (3)... або рядки таблиці.',
      'Формат (СТРОГО, БЕЗ LaTeX, лише символи Unicode):',
      'ВІДПОВІДІ:',
      '1. ...',
      '2. ...',
      'ПОЯСНЕННЯ:',
      '1. коротке пояснення',
      '2. коротке пояснення',
      freshContext ? `Останні субтитри:\n${freshContext}` : ''
    ].filter(Boolean).join('\n\n');

    const reply = await askGemini(prompt, frame, {
      thinkingLevel: 'low',
      maxOutputTokens: 900,
      timeout: 28000,
      systemInstruction: 'Ти уважний репетитор. Використовуй одночасно і зображення, і субтитри. БЕЗ Markdown і БЕЗ LaTeX.'
    });

    if (!reply) {
      showQuickHud({ fastText: 'Не вдалося вирішити все — спробуй ще раз.' });
      return;
    }

    const cleaned = cleanReadableText(reply);
    const ansMatch = cleaned.match(/ВІДПОВІДІ\s*:\s*([\s\S]*?)(?=ПОЯСНЕННЯ\s*:|$)/i);
    const expMatch = cleaned.match(/ПОЯСНЕННЯ\s*:\s*([\s\S]*)$/i);
    const fastTxt = (ansMatch ? ansMatch[1].trim() : cleaned.slice(0, 500));
    const detTxt = (expMatch ? expMatch[1].trim() : '');
    STATE._hudSolvedHistory = []; STATE._hudLastVisualGrid = null; STATE._hudLastSolveAt = 0;
    showQuickHud({
      sourceLabel: frame ? `📋 Усі відповіді (${frame.kind}${freshContext ? ' + субтитри' : ''})` : '📋 Усі відповіді (субтитри)',
      fastText: fastTxt,
      detailText: detTxt
    });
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
    // Real visual change detection (8x8 brightness grid hash) + 2-min TTL so stale answers NEVER stick on a new task!
    let visualGrid = null;
    if (frame && frame.dataUrl) {
      try {
        const tmpImg = new Image();
        await new Promise((res, rej) => {
          tmpImg.onload = res; tmpImg.onerror = rej;
          tmpImg.src = frame.dataUrl;
        });
        const cv = document.createElement('canvas');
        cv.width = 8; cv.height = 8;
        const ctx = cv.getContext('2d');
        ctx.drawImage(tmpImg, 0, 0, 8, 8);
        const px = ctx.getImageData(0, 0, 8, 8).data;
        visualGrid = [];
        for (let i = 0; i < px.length; i += 4) {
          visualGrid.push(Math.round(px[i] * 0.299 + px[i+1] * 0.587 + px[i+2] * 0.114));
        }
      } catch (_) {}
    }
    let slideChanged = false;
    if (!STATE._hudLastSolveAt || (NOW() - STATE._hudLastSolveAt > 120000)) {
      slideChanged = true;
    } else if (visualGrid && Array.isArray(STATE._hudLastVisualGrid) && STATE._hudLastVisualGrid.length === 64) {
      let diff = 0;
      for (let i = 0; i < 64; i++) diff += Math.abs(visualGrid[i] - STATE._hudLastVisualGrid[i]);
      if (diff / 64 > 7) slideChanged = true; // slide scrolled, new task, or new page!
    } else if (!visualGrid && STATE._hudLastTxtSig !== freshContext.slice(0, 120)) {
      slideChanged = true;
    }
    if (slideChanged) {
      STATE._hudSolvedHistory = [];
    }
    STATE._hudLastSolveAt = NOW();
    STATE._hudLastVisualGrid = visualGrid;
    STATE._hudLastTxtSig = freshContext.slice(0, 120);

    const prevSolved = Array.isArray(STATE._hudSolvedHistory) ? STATE._hudSolvedHistory : [];
    const stepNo = prevSolved.length + 1;
    const prevListBlock = prevSolved.length
      ? 'Можливі вже вирішені пункти (використовуй ЛИШЕ якщо на поточному скріншоті САМЕ ТА САМА задача; якщо на екрані вже ІНШЕ завдання або інший текст — ПОВНІСТЮ ІГНОРУЙ цей список і вирішуй нове завдання з пункту 1!):\n' + prevSolved.map((s, i) => `${i + 1}. ${s}`).join('\n')
      : '';

    showQuickHud({
      sourceLabel: frame
        ? `📸 Екран (${frame.kind} ${frame.width}×${frame.height}${stepNo > 1 ? ` · крок ${stepNo}` : ''})${freshContext ? ' + субтитри' : ''}`
        : `📝 Лише субтитри (${STATE._lastCaptureErr || 'екран не знайдено'})`,
      fastText: stepNo > 1 ? `⚡ Вирішую пункт ${stepNo}…` : '⚡ Вирішую наступний приклад…',
      detailText: ''
    });
    const hud = ensureQuickHud();
    const detailEl = hud.querySelector('#mm-hud-detail');
    if (detailEl) { detailEl.textContent = ''; detailEl.style.display = 'none'; }

    const unifiedPrompt = [
      frame ? 'УВАЖНО аналізуй РАЗОМ скріншот екрана І останні субтитри! Якщо таблиця/завдання на екрані порожня або йде аудіювання / вчитель читає текст — ОБОВ’ЯЗКОВО бери факти та відповіді із СУБТИТРІВ! Не вигадуй відповіді, яких немає ані на екрані, ані в субтитрах.' : '',
      prevListBlock,
      'Формат відповіді (СТРОГО, БЕЗ LaTeX, лише символи Unicode типу λ, Δ, ×, ², Q₁, Q₂):',
      'ПОЯСНЕННЯ: 2–3 короткі кроки, як розв’язати САМЕ ЦЕЙ наступний пункт (спочатку ОБЧИСЛИ й перевір, НЕ хапай першу цифру з субтитрів!).',
      'ВІДПОВІДЬ: 1 рядок із номером пункту/пропуску та точною відповіддю (наприклад: «(2) → dvoulůžkové pokoje» або «196 − 92 = 104 с → В (104 с)»).',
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
    if (pretty) {
      if (!Array.isArray(STATE._hudSolvedHistory)) STATE._hudSolvedHistory = [];
      STATE._hudSolvedHistory.push(pretty);
      if (STATE._hudSolvedHistory.length > 15) STATE._hudSolvedHistory = STATE._hudSolvedHistory.slice(-15);
    }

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
      if (/надіслав клавішу|очікую|не знайдено|перевір субтитри/i.test(STATE.status || '')) {
        setStatus('Субтитри увімкнено — очікую мовлення', 'active');
      }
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
    // Give Meet/Zoom 3s after entering the call to mount the real CC button state (prevents double-toggle!)
    if (!STATE._callEnteredForCapAt) STATE._callEnteredForCapAt = now;
    if (now - STATE._callEnteredForCapAt < 3000) return;
    // Wait longer after clicking CC or pressing hotkey 'c' so captions have time to appear
    const waitMs = target ? Math.max(6000, CONFIG.CAPTIONS_CHECK_INTERVAL_SEC * 1000) : 6000;
    if (now - STATE.lastCaptionsAttemptAt < waitMs) return;
    if (STATE._captionHotkeySent && !target) return;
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

      if (!STATE._captionHotkeySent && !IS_ZOOM && document.activeElement && !/INPUT|TEXTAREA/.test(document.activeElement.tagName)) {
        STATE._captionHotkeySent = true;
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', code: 'KeyC', keyCode: 67, which: 67, bubbles: true }));
        document.body.dispatchEvent(new KeyboardEvent('keyup', { key: 'c', code: 'KeyC', keyCode: 67, which: 67, bubbles: true }));
        setStatus('Субтитри: надіслав клавішу C…', 'waiting');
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
    try { if (typeof setMasyaMood === 'function') setMasyaMood('bye', 2600); } catch (_) {}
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
        return /(start my video|stop my video|start video|stop video|остановить\s+(?:видео|просмотр|передачу|п|в)|включить видео|выключить видео|выкл\.? видео|вкл\.? видео|зупинити\s+(?:відео|перегляд|передачу|в|п)|увімкнути відео|вимкнути відео|вимк\.? відео|увімк\.? відео)/i.test(lbl);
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
    if (/\bstop my video\b|\bstop video\b|зупинити\s+(?:відео|перегляд|передачу|в|п)|остановить\s+(?:видео|просмотр|передачу|п|в)|выкл\.|вимк\./i.test(label)) return true;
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
      const camOn = camBtn ? isControlButtonOn(camBtn, /(вимкнути|turn off|выключить|отключить|остановить|зупинити|stop)/i) : false;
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
    const _ticks = STATE.muteCheckTicks || 0;
    if (_ticks < 4 && ensureMicAndCameraOff()) {
      STATE.muteCheckTicks = _ticks + 1;
      setStatus('Вимикаю мікрофон і камеру…', 'waiting');
      return;
    }
    const camNow = findCameraControlButton();
    const camStillOn = camNow ? isControlButtonOn(camNow, /(вимкнути|turn off|выключить|отключить|остановить|зупинити|stop)/i) : false;
    if (CONFIG.AUTO_TURN_CAMERA_OFF_BEFORE_JOIN && camStillOn && (STATE.muteCheckTicks || 0) < 4) {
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
    for (const id of ['meetmate-corner-img', 'meetmate-corner-anim', 'meetmate-chip-pet', 'meetmate-masya-pet', 'meetmate-masya-toys-bar', 'meetmate-masya-play-layer', 'meetmate-masya-toy-dot', 'meetmate-hotkeys-overlay']) {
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
    if (CONFIG.AUTO_OPEN_CHAT_ON_JOIN && !STATE._postJoinChatOpened) {
      STATE._postJoinChatOpened = true;
      setTimeout(() => {
        try {
          const cb = findChatButton();
          if (cb) cb.click();
        } catch (_) {}
      }, 2600);
    }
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
  const MASYA_SPRITES = {};
  const DEFAULT_COMPANION_PACK_URL = 'https://raw.githubusercontent.com/illyamozzh-droid/meetmate/main/masya_pack.json';
  const DEFAULT_COMPANION_PACK_VER = 4;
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

  const COMPANION_IDB_NAME = 'meetmate_companion_db_v1';
  const COMPANION_IDB_STORE = 'frames';
  STATE._customCompanionFrames = STATE._customCompanionFrames || {};

  function openCompanionDb() {
    return new Promise((resolve, reject) => {
      try {
        const req = indexedDB.open(COMPANION_IDB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(COMPANION_IDB_STORE)) db.createObjectStore(COMPANION_IDB_STORE);
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      } catch (e) { reject(e); }
    });
  }

  async function loadCustomCompanionFrames() {
    try {
      const db = await openCompanionDb();
      await new Promise(resolve => {
        const tx = db.transaction(COMPANION_IDB_STORE, 'readonly');
        const st = tx.objectStore(COMPANION_IDB_STORE);
        const req = st.openCursor();
        req.onsuccess = e => {
          const cur = e.target.result;
          if (cur) {
            STATE._customCompanionFrames[cur.key] = cur.value;
            cur.continue();
          } else resolve();
        };
        req.onerror = () => resolve();
      });
      // Auto-fetch default HD pack from GitHub ONCE into IndexedDB (keeps userscript super lightweight!)
      const hasAny = Object.keys(STATE._customCompanionFrames).length > 0;
      const savedVer = Number((typeof GM_getValue === 'function' ? GM_getValue('meetmate_comp_pack_ver', 0) : localStorage.getItem('meetmate_comp_pack_ver')) || 0);
      if ((!hasAny || savedVer < DEFAULT_COMPANION_PACK_VER) && !STATE._defaultPackFetching) {
        STATE._defaultPackFetching = true;
        try {
          const resp = await fetch(DEFAULT_COMPANION_PACK_URL, { cache: 'no-cache' });
          if (resp && resp.ok) {
            const obj = await resp.json();
            const frames = obj && obj.frames && typeof obj.frames === 'object' ? obj.frames : {};
            const db2 = await openCompanionDb();
            await new Promise(resolve => {
              const tx = db2.transaction(COMPANION_IDB_STORE, 'readwrite');
              const st = tx.objectStore(COMPANION_IDB_STORE);
              for (const [k, v] of Object.entries(frames)) {
                if (typeof v === 'string' && v.startsWith('data:image/') && !STATE._customCompanionFrames[k]) {
                  STATE._customCompanionFrames[k] = v;
                  st.put(v, k);
                }
              }
              tx.oncomplete = resolve; tx.onerror = resolve;
            });
            try { if (typeof GM_setValue === 'function') GM_setValue('meetmate_comp_pack_ver', DEFAULT_COMPANION_PACK_VER); } catch (_) {}
            try { localStorage.setItem('meetmate_comp_pack_ver', String(DEFAULT_COMPANION_PACK_VER)); } catch (_) {}
          }
        } catch (_) {} finally {
          STATE._defaultPackFetching = false;
        }
      }
      if (STATE._masyaImg) {
        const f = STATE._masyaImg.dataset.frame || 'idle';
        const srcUrl = getCompanionFrameUrl(f);
        if (srcUrl) STATE._masyaImg.src = srcUrl;
      }
    } catch (_) {}
  }

  async function saveCustomCompanionFrame(key, dataUrl) {
    STATE._customCompanionFrames[key] = dataUrl;
    const db = await openCompanionDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(COMPANION_IDB_STORE, 'readwrite');
      tx.objectStore(COMPANION_IDB_STORE).put(dataUrl, key);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  async function deleteCustomCompanionFrame(key) {
    delete STATE._customCompanionFrames[key];
    const db = await openCompanionDb();
    await new Promise(resolve => {
      const tx = db.transaction(COMPANION_IDB_STORE, 'readwrite');
      tx.objectStore(COMPANION_IDB_STORE).delete(key);
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
  }

  async function clearAllCustomCompanionFrames() {
    STATE._customCompanionFrames = {};
    const db = await openCompanionDb();
    await new Promise(resolve => {
      const tx = db.transaction(COMPANION_IDB_STORE, 'readwrite');
      tx.objectStore(COMPANION_IDB_STORE).clear();
      tx.oncomplete = resolve;
      tx.onerror = resolve;
    });
  }

  function getCompanionFrameUrl(name) {
    if (STATE._customCompanionFrames && STATE._customCompanionFrames[name]) return STATE._customCompanionFrames[name];
    return MASYA_SPRITES[name] || STATE._customCompanionFrames.idle || MASYA_SPRITES.idle || '';
  }

  function refreshCompanionTitle() {
    const el = document.getElementById('meetmate-masya-pet');
    const t = loadUiTheme();
    const nm = String(t.companionName || 'Мася').trim() || 'Компаньйон';
    if (el) el.title = `${nm} (клік — погладити, потягнути — перемістити)`;
  }

  function masyaShowFrame(name, animCls = 'ms-breathe') {
    const img = STATE._masyaImg;
    const url = getCompanionFrameUrl(name);
    if (!img || !url) return;
    if (img.dataset.frame !== name || img.src !== url) {
      img.src = url;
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
    const _tm = loadUiTheme().companionTempo || 'calm';
    const _mult = _tm === 'lively' ? 0.25 : (_tm === 'relaxed' ? 0.55 : 1);
    if (cur === 'wave' || cur === 'stretch' || cur === 'idle') {
      // Calm = real cat rests peacefully sitting for 3–5 minutes!
      waitMs = (180000 + Math.random() * 120000) * _mult;
      const r = Math.random();
      if (r < 0.16) next = 'loaf';
      else if (r < 0.25) next = 'bed';
      else if (r < 0.33) next = 'bored';
      else if (r < 0.41) next = 'wash';
      else if (r < 0.48) next = 'look';
      else if (r < 0.56) next = 'knead';
      else if (r < 0.63) next = 'box';
      else if (r < 0.68) next = 'scratch';
      else if (r < 0.72) next = 'nod';
      else if (r < 0.78) next = 'wand';
      else if (r < 0.84) next = 'mouse';
      else if (r < 0.88) next = 'fly';
      else if (r < 0.92) next = 'ball';
      else if (r < 0.94) next = 'tail';
      else if (r < 0.96) next = 'milk';
      else if (r < 0.975) next = 'laser';
      else if (r < 0.99) next = 'walk';
      else next = 'jump';
    } else if (cur === 'bored') {
      waitMs = (120000 + Math.random() * 60000) * _mult;
      next = 'loaf';
    } else if (cur === 'loaf') {
      waitMs = (180000 + Math.random() * 120000) * _mult;
      next = 'sleep';
    } else if (cur === 'sleep') {
      // Peaceful long cat nap: 8–15 minutes!
      waitMs = (480000 + Math.random() * 420000) * _mult;
      next = 'stretch';
    } else if (cur === 'wash') {
      waitMs = 24000 + Math.random() * 14000;
      next = 'idle';
    } else {
      waitMs = 18000 + Math.random() * 10000;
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
      const _napLoop = () => {
        masyaShowFrame('nap_1', 'ms-sleep');
        STATE._masyaSeqTimer = setTimeout(() => {
          masyaShowFrame('nap_2', 'ms-sleep');
          STATE._masyaSeqTimer = setTimeout(_napLoop, 2200);
        }, 2200);
      };
      _napLoop();
      masyaPlanLife('sleep');
    } else if (mood === 'loaf') {
      masyaPlaySeq([['loaf_1', 550, 'ms-breathe'], ['loaf_2', 500, 'ms-sleep']], () => masyaPlanLife('loaf'));
    } else if (mood === 'stretch') {
      masyaPlaySeq([['stretch', 3600, 'ms-breathe']], () => { masyaStartIdleBlink(); masyaPlanLife('stretch'); });
    } else if (mood === 'wash') {
      const _ws = []; for (let i = 0; i < 10; i++) _ws.push(['wash_1', 620, 'ms-breathe'], ['wash_2', 620, 'ms-breathe']);
      masyaPlaySeq(_ws, () => masyaPlanLife('wash'));
    } else if (mood === 'tail') {
      masyaPlaySeq([['tail', 10500, 'ms-breathe']], () => { masyaStartIdleBlink(); masyaPlanLife('tail'); });
    } else if (mood === 'milk') {
      masyaPlaySeq([['milk', 11000, 'ms-purr']], () => { masyaStartIdleBlink(); masyaPlanLife('milk'); });
    } else if (mood === 'bored') {
      masyaClearTimers(); masyaShowFrame('bored', 'ms-sleep'); masyaPlanLife('bored');
    } else if (mood === 'laser') {
      masyaPlaySeq([['laser', 12000, 'ms-alert']], () => { masyaStartIdleBlink(); masyaPlanLife('laser'); });
    } else if (mood === 'jump') {
      const _js = []; for (let i = 0; i < 12; i++) _js.push(['jump_1', 420, 'ms-jump'], ['jump_2', 420, 'ms-jump']);
      _js.push(['jump_1', 360, 'ms-breathe']);
      masyaPlaySeq(_js, () => { masyaStartIdleBlink(); masyaPlanLife('jump'); });
    } else if (mood === 'look') {
      masyaPlaySeq([
        ['look_l', 1800, 'ms-breathe'], ['look_r', 1800, 'ms-breathe'],
        ['look_l', 1500, 'ms-breathe'], ['look_r', 1500, 'ms-breathe'],
      ], () => { masyaStartIdleBlink(); masyaPlanLife('look'); });
    } else if (mood === 'knead') {
      const _ks = []; for (let i = 0; i < 12; i++) _ks.push(['knead_1', 520, 'ms-purr'], ['knead_2', 520, 'ms-purr']);
      masyaPlaySeq(_ks, () => { masyaStartIdleBlink(); masyaPlanLife('knead'); });
    } else if (mood === 'box') {
      masyaPlaySeq([
        ['box_1', 2600, 'ms-breathe'], ['box_2', 1900, 'ms-jump'],
        ['box_1', 2800, 'ms-breathe'], ['box_2', 2200, 'ms-breathe'],
        ['box_1', 2400, 'ms-breathe'], ['box_2', 2100, 'ms-purr'],
      ], () => { masyaStartIdleBlink(); masyaPlanLife('box'); });
    } else if (mood === 'startle') {
      masyaPlaySeq([
        ['startle_1', 750, 'ms-alert'], ['startle_2', 2200, 'ms-breathe'],
      ], () => { masyaStartIdleBlink(); });
    } else if (mood === 'walk') {
      const petEl = document.getElementById('meetmate-masya-pet');
      const startLeft = petEl ? petEl.getBoundingClientRect().left : 14;
      const stepPx = 10;
      const dir = (startLeft > window.innerWidth * 0.55) ? -1 : 1;
      let curL = startLeft;
      let stepsDone = 0;
      const totalSteps = 16;
      if (petEl) { petEl.style.right = 'auto'; petEl.style.left = Math.round(curL) + 'px'; }
      const _walkTick = () => {
        if (!petEl || STATE._masyaDragging || CONFIG.ECO_MODE || stepsDone >= totalSteps) {
          if (STATE._masyaImg) STATE._masyaImg.style.transform = '';
          masyaStartIdleBlink(); masyaPlanLife('walk'); return;
        }
        curL = Math.max(8, Math.min(window.innerWidth - 130, curL + dir * stepPx));
        petEl.style.left = Math.round(curL) + 'px';
        masyaShowFrame(stepsDone % 2 === 0 ? 'walk_1' : 'walk_2', 'ms-breathe');
        if (STATE._masyaImg) STATE._masyaImg.style.transform = dir < 0 ? 'scaleX(-1)' : '';
        stepsDone++;
        STATE._masyaSeqTimer = setTimeout(_walkTick, 380);
      };
      masyaClearTimers();
      _walkTick();
    } else if (mood === 'scratch') {
      const _ss = []; for (let i = 0; i < 14; i++) _ss.push(['scratch_1', 360, 'ms-breathe'], ['scratch_2', 360, 'ms-breathe']);
      masyaPlaySeq(_ss, () => { masyaStartIdleBlink(); masyaPlanLife('scratch'); });
    } else if (mood === 'ball') {
      const _bs = []; for (let i = 0; i < 14; i++) _bs.push(['ball_1', 420, 'ms-breathe'], ['ball_2', 420, 'ms-breathe']);
      masyaPlaySeq(_bs, () => { masyaStartIdleBlink(); masyaPlanLife('ball'); });
    } else if (mood === 'fly') {
      const _fs = []; for (let i = 0; i < 8; i++) _fs.push(['fly_1', 750, 'ms-breathe'], ['fly_2', 650, 'ms-jump']);
      masyaPlaySeq(_fs, () => { masyaStartIdleBlink(); masyaPlanLife('fly'); });
    } else if (mood === 'nod') {
      masyaPlaySeq([
        ['nod_1', 2100, 'ms-sleep'], ['nod_2', 850, 'ms-alert'],
        ['nod_1', 2200, 'ms-sleep'], ['nod_2', 850, 'ms-alert'],
        ['nod_1', 2300, 'ms-sleep'], ['nod_2', 900, 'ms-alert'],
      ], () => { masyaStartIdleBlink(); masyaPlanLife('nod'); });
    } else if (mood === 'wand') {
      masyaPlaySeq([
        ['wand_1', 900, 'ms-breathe'], ['wand_2', 850, 'ms-breathe'],
        ['wand_5', 950, 'ms-alert'], ['wand_6', 900, 'ms-jump'],
        ['wand_3', 900, 'ms-jump'], ['wand_7', 950, 'ms-jump'],
        ['wand_4', 1200, 'ms-purr'], ['wand_8', 1300, 'ms-purr'],
        ['wand_1', 900, 'ms-breathe'], ['wand_6', 900, 'ms-jump'],
        ['wand_3', 950, 'ms-jump'], ['wand_8', 1400, 'ms-purr'],
      ], () => { masyaStartIdleBlink(); masyaPlanLife('wand'); });
    } else if (mood === 'mouse') {
      masyaPlaySeq([
        ['mouse_1', 1000, 'ms-alert'], ['mouse_5', 950, 'ms-alert'],
        ['mouse_7', 900, 'ms-jump'], ['mouse_2', 900, 'ms-jump'],
        ['mouse_6', 950, 'ms-jump'], ['mouse_3', 1300, 'ms-purr'],
        ['mouse_4', 1200, 'ms-purr'], ['mouse_7', 900, 'ms-jump'],
        ['mouse_3', 1200, 'ms-purr'], ['mouse_8', 2200, 'ms-sleep'],
      ], () => { masyaStartIdleBlink(); masyaPlanLife('mouse'); });
    } else if (mood === 'bed') {
      masyaPlaySeq([
        ['bed_1', 1600, 'ms-breathe'], ['bed_5', 1400, 'ms-breathe'],
        ['bed_6', 1800, 'ms-purr'], ['bed_2', 1600, 'ms-breathe'],
        ['bed_7', 1900, 'ms-sleep'], ['bed_4', 2200, 'ms-purr'],
        ['bed_3', 2600, 'ms-sleep'], ['bed_8', 2800, 'ms-sleep'],
      ], () => { masyaStartIdleBlink(); masyaPlanLife('bed'); });
    } else if (mood === 'error') {
      masyaClearTimers(); masyaShowFrame('error', 'ms-alert');
    } else if (mood === 'bye') {
      masyaPlaySeq([
        ['bye_1', 420, 'ms-wave'], ['bye_2', 420, 'ms-wave'],
        ['bye_1', 420, 'ms-wave'], ['bye_2', 600, 'ms-purr'],
      ], () => {});
    } else if (mood === 'study') {
      masyaPlaySeq([
        ['study_1', 1200, 'ms-breathe'], ['study_2', 1100, 'ms-purr'],
      ], () => { if (!CONFIG.ECO_MODE) masyaStartIdleBlink(); });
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
      const _tb = document.getElementById('meetmate-masya-toys-bar');
      if (_tb) _tb.remove();
      STATE._masyaImg = null;
      return;
    }
    if (isZoomOuterShellWithIframe && isZoomOuterShellWithIframe()) {
      if (existing) existing.style.display = 'none';
      return;
    }
    injectMasyaStyles();
    const size = Math.max(72, Math.min(220, Number(t.masyaSize) || 124));
    let el = existing;
    if (!el) {
      el = document.createElement('div');
      el.id = 'meetmate-masya-pet';
      el.title = `${String(t.companionName || 'Мася').trim() || 'Компаньйон'} (клік — погладити, потягнути — перемістити)`;
      const img = document.createElement('img');
      img.alt = 'Masya';
      el.appendChild(img);
      STATE._masyaImg = img;
      // Preload sprites silently
      void loadCustomCompanionFrames(); Object.values(MASYA_SPRITES).forEach(u => { const p = new Image(); p.src = u; });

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
          if (STATE._activeToy === 'bed') {
            const seq = ['bed_1', 'bed_6', 'bed_2', 'bed_4', 'bed_7', 'bed_3', 'bed_8'];
            STATE._bedStep = ((STATE._bedStep || 0) + 1) % seq.length;
            const f = seq[STATE._bedStep];
            masyaShowFrame(f, (f === 'bed_3' || f === 'bed_8') ? 'ms-sleep' : 'ms-purr');
          } else {
            setMasyaMood('purr', 3500);
          }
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

  const MASYA_TOYS_POS_KEY = 'meetmate_masya_toys_pos_v1';

  function masyaStopToyPlay() {
    STATE._activeToy = '';
    STATE._bedStep = 0;
    const layer = document.getElementById('meetmate-masya-play-layer');
    if (layer) layer.remove();
    const dot = document.getElementById('meetmate-masya-toy-dot');
    if (dot) dot.remove();
    if (STATE._masyaImg) STATE._masyaImg.style.transform = '';
    const bar = document.getElementById('meetmate-masya-toys-bar');
    if (bar) {
      bar.querySelectorAll('button[data-toy]').forEach(btn => {
        btn.style.outline = '';
        btn.style.background = 'rgba(30,41,59,0.78)';
      });
      const exitBtn = bar.querySelector('button[data-toy-exit]');
      if (exitBtn) exitBtn.style.display = 'none';
    }
  }

  function masyaMovePetTo(targetLeft, targetTop, durationMs = 420) {
    const petEl = document.getElementById('meetmate-masya-pet');
    if (!petEl) return;
    const r = petEl.getBoundingClientRect();
    const w = r.width || 124, h = r.height || 124;
    const lx = Math.max(4, Math.min(window.innerWidth - w - 4, targetLeft));
    const ty = Math.max(4, Math.min(window.innerHeight - h - 4, targetTop));
    petEl.style.bottom = 'auto';
    petEl.style.right = 'auto';
    petEl.style.transition = `left ${durationMs}ms cubic-bezier(.22,1,.36,1), top ${durationMs}ms cubic-bezier(.22,1,.36,1)`;
    petEl.style.left = Math.round(lx) + 'px';
    petEl.style.top = Math.round(ty) + 'px';
    setTimeout(() => { if (petEl) petEl.style.transition = ''; }, durationMs + 40);
  }

  function masyaReactToToyTap(toy, tx, ty) {
    const petEl = document.getElementById('meetmate-masya-pet');
    if (!petEl) return;
    const r = petEl.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const dx = tx - cx;
    const dy = ty - cy;
    const dist = Math.hypot(dx, dy);

    // Move floating toy target icon to where user tapped
    let dot = document.getElementById('meetmate-masya-toy-dot');
    if (!dot) {
      dot = document.createElement('div');
      dot.id = 'meetmate-masya-toy-dot';
      dot.style.cssText = 'position:fixed;z-index:2147483639;pointer-events:none;font-size:26px;transform:translate(-50%,-50%);transition:left .18s ease-out,top .18s ease-out;filter:drop-shadow(0 2px 6px rgba(0,0,0,0.45));';
      document.body.appendChild(dot);
    }
    if (toy === 'laser') {
      dot.textContent = '';
      dot.style.width = '14px';
      dot.style.height = '14px';
      dot.style.borderRadius = '50%';
      dot.style.background = '#ff2a2a';
      dot.style.boxShadow = '0 0 12px 4px rgba(255,42,42,0.85)';
    } else {
      dot.style.width = dot.style.height = dot.style.borderRadius = dot.style.background = dot.style.boxShadow = '';
      dot.textContent = toy === 'wand' ? '🎀' : (toy === 'mouse' ? '🐭' : (toy === 'ball' ? '⚽' : ''));
    }
    dot.style.left = Math.round(tx) + 'px';
    dot.style.top = Math.round(ty) + 'px';

    // Flip sprite to face the tap (most right-facing sprites flip cleanly for left taps)
    if (STATE._masyaImg) {
      if (dx < -25) STATE._masyaImg.style.transform = 'scaleX(-1)';
      else if (dx > 25) STATE._masyaImg.style.transform = '';
    }

    masyaClearTimers();

    if (toy === 'wand') {
      if (dist < 95) {
        // Caught & hugging the ribbon!
        const catchFrames = ['wand_4', 'wand_8', 'wand_7'];
        const f = catchFrames[(STATE._toyCycle = ((STATE._toyCycle || 0) + 1) % catchFrames.length)];
        masyaShowFrame(f, 'ms-purr');
      } else if (dy < -75 && Math.abs(dx) < 150) {
        // Reaching straight UP toward the ribbon!
        const upF = (Math.random() < 0.5) ? 'wand_6' : 'wand_1';
        masyaShowFrame(upF, 'ms-jump');
      } else if (dy > 45 && dist > 120) {
        // Low crouch ambush -> then pounce!
        masyaShowFrame('wand_5', 'ms-alert');
        STATE._masyaSeqTimer = setTimeout(() => {
          masyaShowFrame('wand_3', 'ms-jump');
          masyaMovePetTo(r.left + dx * 0.55, r.top + dy * 0.45, 420);
        }, 420);
      } else {
        // Joyful leaping chase toward the side!
        masyaShowFrame('wand_3', 'ms-jump');
        masyaMovePetTo(r.left + dx * 0.62, r.top + dy * 0.52, 420);
        STATE._masyaSeqTimer = setTimeout(() => {
          masyaShowFrame(Math.abs(dy) < 60 ? 'wand_2' : 'wand_1', 'ms-breathe');
        }, 520);
      }
    } else if (toy === 'mouse') {
      if (dist < 95) {
        const catchFrames = ['mouse_3', 'mouse_4', 'mouse_8'];
        const f = catchFrames[(STATE._toyCycle = ((STATE._toyCycle || 0) + 1) % catchFrames.length)];
        masyaShowFrame(f, f === 'mouse_8' ? 'ms-sleep' : 'ms-purr');
      } else if (dy < -70) {
        masyaShowFrame(Math.random() < 0.5 ? 'mouse_2' : 'mouse_6', 'ms-jump');
      } else if (dist > 150) {
        // Stalk crouch -> pounce across!
        masyaShowFrame(Math.random() < 0.5 ? 'mouse_1' : 'mouse_5', 'ms-alert');
        STATE._masyaSeqTimer = setTimeout(() => {
          masyaShowFrame('mouse_7', 'ms-jump');
          masyaMovePetTo(r.left + dx * 0.68, r.top + dy * 0.55, 400);
        }, 380);
      } else {
        masyaShowFrame('mouse_7', 'ms-jump');
        masyaMovePetTo(r.left + dx * 0.62, r.top + dy * 0.52, 380);
      }
    } else if (toy === 'ball') {
      masyaShowFrame(dist < 100 ? 'ball_1' : 'ball_2', 'ms-jump');
      masyaMovePetTo(r.left + dx * 0.72, r.top + dy * 0.58, 440);
      STATE._masyaSeqTimer = setTimeout(() => { masyaShowFrame('ball_1', 'ms-breathe'); }, 480);
    } else if (toy === 'laser') {
      masyaShowFrame('laser', 'ms-alert');
      if (dist > 90) {
        masyaMovePetTo(r.left + dx * 0.78, r.top + dy * 0.65, 360);
      }
    }
  }

  function masyaStartToyPlay(toy) {
    if (STATE._activeToy === toy) {
      masyaStopToyPlay();
      setMasyaMood(CONFIG.ECO_MODE ? 'eco' : 'idle', 0);
      return;
    }
    masyaStopToyPlay();
    STATE._activeToy = toy;

    const bar = document.getElementById('meetmate-masya-toys-bar');
    if (bar) {
      bar.querySelectorAll('button[data-toy]').forEach(btn => {
        const active = btn.dataset.toy === toy;
        btn.style.outline = active ? '2px solid #f472b6' : '';
        btn.style.background = active ? 'rgba(244,114,182,0.32)' : 'rgba(30,41,59,0.78)';
      });
      const exitBtn = bar.querySelector('button[data-toy-exit]');
      if (exitBtn) exitBtn.style.display = 'flex';
    }

    if (toy === 'bed') {
      // Cozy interactive bed: each tap cycles bed reactions
      masyaClearTimers();
      const seq = ['bed_1', 'bed_6', 'bed_2', 'bed_4', 'bed_7', 'bed_3', 'bed_8'];
      STATE._bedStep = 0;
      masyaShowFrame(seq[0], 'ms-purr');
      // Don't block full screen for bed mode; tapping Masya herself cycles poses!
      return;
    }

    if (toy === 'knead' || toy === 'box' || toy === 'milk' || toy === 'purr') {
      setMasyaMood(toy, toy === 'purr' ? 6000 : 0);
      masyaStopToyPlay();
      return;
    }

    // Create interactive tap/play layer (only active while toy is picked!)
    const layer = document.createElement('div');
    layer.id = 'meetmate-masya-play-layer';
    layer.style.cssText = 'position:fixed;inset:0;z-index:2147483635;cursor:crosshair;background:transparent;touch-action:none;';
    layer.addEventListener('pointerdown', e => {
      if (e.target.closest && e.target.closest('#meetmate-masya-toys-bar')) return;
      e.preventDefault();
      e.stopPropagation();
      masyaReactToToyTap(toy, e.clientX, e.clientY);
    });
    // Also allow gentle drag/sweep for laser & wand!
    let sweeping = false;
    layer.addEventListener('pointerdown', () => { sweeping = true; });
    layer.addEventListener('pointerup', () => { sweeping = false; });
    layer.addEventListener('pointercancel', () => { sweeping = false; });
    let lastSweep = 0;
    layer.addEventListener('pointermove', e => {
      if (!sweeping && toy !== 'laser') return;
      const now = Date.now();
      if (now - lastSweep < 140) return;
      lastSweep = now;
      masyaReactToToyTap(toy, e.clientX, e.clientY);
    });
    document.body.appendChild(layer);

    // Show ready pose immediately
    masyaClearTimers();
    if (toy === 'wand') masyaShowFrame('wand_5', 'ms-alert');
    else if (toy === 'mouse') masyaShowFrame('mouse_1', 'ms-alert');
    else if (toy === 'ball') masyaShowFrame('ball_1', 'ms-breathe');
    else if (toy === 'laser') masyaShowFrame('laser', 'ms-alert');
  }

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && STATE._activeToy) {
      masyaStopToyPlay();
      setMasyaMood(CONFIG.ECO_MODE ? 'eco' : 'idle', 0);
    }
  });

  function applyMasyaToysBar(t = loadUiTheme()) {
    const existing = document.getElementById('meetmate-masya-toys-bar');
    if (t.masyaEnabled === false || !t.companionToysBar) {
      masyaStopToyPlay();
      if (existing) existing.remove();
      return;
    }
    if (isZoomOuterShellWithIframe && isZoomOuterShellWithIframe()) {
      masyaStopToyPlay();
      if (existing) existing.style.display = 'none';
      return;
    }
    let bar = existing;
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'meetmate-masya-toys-bar';
      bar.style.cssText = 'position:fixed;z-index:2147483642;display:flex;align-items:center;gap:4px;padding:4px 7px;border-radius:999px;background:rgba(15,23,42,0.86);backdrop-filter:blur(8px);border:1px solid rgba(148,163,184,0.32);box-shadow:0 6px 20px rgba(0,0,0,0.4);user-select:none;touch-action:none;';
      const grip = document.createElement('span');
      grip.textContent = '⋮';
      grip.title = 'Потягнути';
      grip.style.cssText = 'cursor:grab;padding:0 3px;color:rgba(226,232,240,0.55);font-size:14px;line-height:1;';
      bar.appendChild(grip);

      const toys = [
        ['wand', '🎀', 'Пір’ячко (тапай по екрану!)'],
        ['mouse', '🐭', 'Мишка (тапай по екрану!)'],
        ['ball', '⚽', 'М’ячик (кидай по екрану!)'],
        ['laser', '🔴', 'Лазер (водь по екрану!)'],
        ['bed', '🛏', 'Лежанка (тапай по Масі!)'],
        ['milk', '🥛', 'Молочко'],
        ['knead', '🍞', 'Плед'],
        ['box', '📦', 'Коробка'],
        ['purr', '💗', 'Погладити'],
      ];
      for (const [id, emo, title] of toys) {
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.toy = id;
        b.textContent = emo;
        b.title = title;
        b.style.cssText = 'border:none;background:rgba(30,41,59,0.78);color:#fff;width:30px;height:30px;border-radius:50%;cursor:pointer;font-size:15px;display:flex;align-items:center;justify-content:center;padding:0;transition:transform .12s,background .12s;';
        b.addEventListener('pointerenter', () => { b.style.transform = 'scale(1.14)'; });
        b.addEventListener('pointerleave', () => { b.style.transform = ''; });
        b.addEventListener('click', ev => { ev.stopPropagation(); try { masyaStartToyPlay(id); } catch (_) {} });
        bar.appendChild(b);
      }

      const exitBtn = document.createElement('button');
      exitBtn.type = 'button';
      exitBtn.dataset.toyExit = '1';
      exitBtn.textContent = '✕';
      exitBtn.title = 'Вийти з гри (Esc)';
      exitBtn.style.cssText = 'display:none;border:none;background:rgba(239,68,68,0.85);color:#fff;width:26px;height:26px;border-radius:50%;cursor:pointer;font-size:12px;font-weight:700;align-items:center;justify-content:center;padding:0;margin-left:2px;';
      exitBtn.addEventListener('click', ev => {
        ev.stopPropagation();
        masyaStopToyPlay();
        setMasyaMood(CONFIG.ECO_MODE ? 'eco' : 'idle', 0);
      });
      bar.appendChild(exitBtn);

      let saved = null;
      try {
        const raw = (typeof GM_getValue === 'function') ? GM_getValue(MASYA_TOYS_POS_KEY, '') : localStorage.getItem(MASYA_TOYS_POS_KEY);
        if (raw) saved = JSON.parse(raw);
      } catch (_) {}
      if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
        bar.style.left = Math.max(4, Math.min(window.innerWidth - 310, saved.left)) + 'px';
        bar.style.top = Math.max(4, Math.min(window.innerHeight - 44, saved.top)) + 'px';
      } else {
        bar.style.left = '150px';
        bar.style.bottom = '18px';
      }

      let dragging = false, ox = 0, oy = 0;
      grip.addEventListener('pointerdown', e => {
        dragging = true;
        const r = bar.getBoundingClientRect();
        ox = e.clientX - r.left; oy = e.clientY - r.top;
        grip.setPointerCapture(e.pointerId);
      });
      grip.addEventListener('pointermove', e => {
        if (!dragging) return;
        bar.style.bottom = 'auto'; bar.style.right = 'auto';
        bar.style.left = Math.max(4, Math.min(window.innerWidth - 310, e.clientX - ox)) + 'px';
        bar.style.top = Math.max(4, Math.min(window.innerHeight - 44, e.clientY - oy)) + 'px';
      });
      grip.addEventListener('pointerup', () => {
        if (!dragging) return;
        dragging = false;
        const r = bar.getBoundingClientRect();
        const data = JSON.stringify({ left: Math.round(r.left), top: Math.round(r.top) });
        try { if (typeof GM_setValue === 'function') GM_setValue(MASYA_TOYS_POS_KEY, data); } catch (_) {}
        try { localStorage.setItem(MASYA_TOYS_POS_KEY, data); } catch (_) {}
      });

      document.body.appendChild(bar);
    } else {
      bar.style.display = 'flex';
    }
  }

  setTimeout(() => { try { applyMasyaPet(); applyMasyaToysBar(); } catch (_) {} }, 1400);

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();