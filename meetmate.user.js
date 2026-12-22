/**
 * MeetMate Cloud Relay — Cloudflare Worker (Hardened Security Edition)
 *
 * Bindings required in Cloudflare Dashboard:
 *   - KV Namespace binding name: MEETMATE_KV
 *
 * Environment Variables / Secrets required:
 *   - BOT_TOKEN            (from @BotFather)
 *   - TG_WEBHOOK_SECRET    (random secret string for Telegram webhook verification — REQUIRED)
 *   - ADMIN_CHAT_ID        (optional, your personal Telegram chat ID for owner-only /admin panel)
 *   - GEMINI_API_KEY       (optional, from Google AI Studio)
 *   - OPENROUTER_API_KEY   (optional, from https://openrouter.ai)
 *   - GROQ_API_KEY         (optional, from https://console.groq.com)
 *
 * Endpoints:
 *   GET  /health
 *   POST /tg/webhook
 *   POST /api/pair        { code: "123456" }
 *   POST /api/revoke      {}
 *   POST /api/send        { text, extra }   (extra strictly whitelisted; chat_id/text immutable)
 *   POST /api/sendPhoto   { base64, mimeType, caption }
 *   POST /api/poll        {}
 *   POST /api/transcribe  multipart/form-data { file, language, prompt }
 *   POST /api/ai          { prompt, images, options }
 *   CRON scheduled()      30 5 * * 1-5  (07:30 Kyiv Mon–Fri morning schedule digest)
 */

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-MeetMate-Token',
};

const GEMINI_MODELS = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
  'gemini-4-hydrogen',
];

const SESSION_TTL_SEC = 90 * 24 * 60 * 60; // 90 days
const PAIR_CODE_TTL_SEC = 15 * 60;         // 15 minutes
const PAIR_MAX_FAILS_PER_CODE = 5;
const PAIR_MAX_TRIES_PER_IP_MIN = 8;
const CODE_MAX_PER_CHAT_10MIN = 5;
const REPORT_DRAFT_TTL_SEC = 30 * 60;      // 30 minutes
const REPORT_MAX_TEXTS = 15;
const REPORT_MAX_PHOTOS = 10;
const REPORT_MAX_PER_HOUR = 5;

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_AUDIO_MIMES = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav', 'audio/x-m4a', '']);
const MAX_PHOTO_BASE64_CHARS = 5_500_000;  // ~4 MB binary
const MAX_AI_IMAGE_BASE64_CHARS = 2_800_000; // ~2 MB per image
const MAX_AI_TOTAL_BASE64_CHARS = 6_000_000; // ~4.5 MB total
const MAX_AUDIO_BYTES = 10 * 1024 * 1024;  // 10 MB

const modelCooldowns = new Map();
function isCooling(key) { return (modelCooldowns.get(key) || 0) > Date.now(); }
function setCool(key, ms) { modelCooldowns.set(key, Date.now() + ms); }

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS_HEADERS },
  });
}

// Rejection sampling eliminates modulo bias (b % 10).
function randomDigits(len = 6) {
  let out = '';
  const buf = new Uint8Array(16);
  while (out.length < len) {
    crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && out.length < len; i++) {
      if (buf[i] < 250) out += String(buf[i] % 10);
    }
  }
  return out;
}

function randomToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function sanitizeTelegramExtra(extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return {};
  const safe = {};
  if (typeof extra.parse_mode === 'string' && ['HTML', 'Markdown', 'MarkdownV2'].includes(extra.parse_mode)) {
    safe.parse_mode = extra.parse_mode;
  }
  if (extra.reply_markup && typeof extra.reply_markup === 'object' && !Array.isArray(extra.reply_markup)) {
    safe.reply_markup = extra.reply_markup;
  }
  if (typeof extra.disable_notification === 'boolean') {
    safe.disable_notification = extra.disable_notification;
  }
  if (typeof extra.disable_web_page_preview === 'boolean') {
    safe.disable_web_page_preview = extra.disable_web_page_preview;
  }
  if (Number.isInteger(extra.reply_to_message_id) && extra.reply_to_message_id > 0) {
    safe.reply_to_message_id = extra.reply_to_message_id;
  }
  return safe;
}

function getClientIp(request) {
  return (request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown')
    .split(',')[0]
    .trim()
    .slice(0, 64);
}

async function tgCall(env, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

async function tgSendPhoto(env, chatId, base64, mimeType = 'image/jpeg', caption = '') {
  const binStr = atob(base64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
  const blob = new Blob([bytes], { type: mimeType });
  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('photo', blob, 'meet_screen.jpg');
  if (caption) form.append('caption', String(caption).slice(0, 1000));
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`, {
    method: 'POST',
    body: form,
  });
  return res.json();
}

async function getAuthSession(request, env) {
  const token = (request.headers.get('X-MeetMate-Token') || '').trim();
  if (!token || !/^[0-9a-f]{48}$/.test(token)) return null;
  const raw = await env.MEETMATE_KV.get(`tok:${token}`);
  if (!raw) return null;
  try {
    const data = JSON.parse(raw);
    if (!data || !data.chatId) return null;
    if (data.expiresAt && Date.now() > Number(data.expiresAt)) {
      await env.MEETMATE_KV.delete(`tok:${token}`);
      return null;
    }
    return { token, chatId: String(data.chatId) };
  } catch {
    return null;
  }
}

async function checkRateLimit(env, id, bucket = 'ai', maxPerWindow = 12, windowSec = 60) {
  const slot = Math.floor(Date.now() / (windowSec * 1000));
  const key = `rl:${bucket}:${id}:${slot}`;
  const current = Number((await env.MEETMATE_KV.get(key)) || '0');
  if (current >= maxPerWindow) return false;
  await env.MEETMATE_KV.put(key, String(current + 1), { expirationTtl: windowSec * 2 });
  return true;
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

async function callGemini(env, modelName, prompt, images, options) {
  const inputPayload = images.length
    ? [
        { type: 'text', text: prompt },
        ...images.map(img => ({
          type: 'image',
          data: img.base64,
          mime_type: img.mimeType || 'image/jpeg',
        })),
      ]
    : prompt;

  const body = {
    model: modelName,
    input: inputPayload,
    store: false,
    generation_config: {
      ...(!/2\.5/.test(modelName) ? { thinking_level: options.thinkingLevel || 'low' } : {}),
      max_output_tokens: options.maxOutputTokens || 512,
    },
    system_instruction:
      options.systemInstruction ||
      'Ти — помічник учня під час онлайн-уроку. Пиши простою українською мовою без Markdown та LaTeX.',
  };

  const ac = new AbortController();
  const timeoutMs = options.fast ? 5000 : 14000;
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let res;
  try {
    res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': env.GEMINI_API_KEY,
      },
      body: JSON.stringify(body),
      signal: ac.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`Gemini ${modelName} HTTP ${res.status}`);
  const data = await res.json();
  const text = extractInteractionText(data);
  if (!text) throw new Error('Gemini empty response');
  return text;
}

async function callOpenAiCompat(url, apiKey, modelName, prompt, images, options, isOpenRouter) {
  const userContent =
    isOpenRouter && images.length
      ? [
          { type: 'text', text: prompt },
          ...images.map(img => ({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType || 'image/jpeg'};base64,${img.base64}` },
          })),
        ]
      : prompt;

  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
  if (isOpenRouter) {
    headers['HTTP-Referer'] = 'https://meet.google.com/';
    headers['X-Title'] = 'MeetMate Cloud';
  }

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), options.fast ? 5000 : 14000);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: modelName,
        messages: [
          { role: 'system', content: options.systemInstruction || 'Відповідай простою українською без Markdown та LaTeX.' },
          { role: 'user', content: userContent },
        ],
        max_tokens: isOpenRouter ? (options.maxOutputTokens || 512) : Math.max(options.maxOutputTokens || 512, 256),
        ...(isOpenRouter ? {} : { reasoning_effort: 'low' }),
        temperature: 0.3,
      }),
      signal: ac.signal,
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error(`${isOpenRouter ? 'OpenRouter' : 'Groq'} HTTP ${res.status}`);
  const data = await res.json();
  const text = String(data?.choices?.[0]?.message?.content || '').trim();
  if (!text) throw new Error('Empty AI response');
  return text;
}

async function enqueueEvent(env, chatId, eventObj) {
  const key = `q:${chatId}`;
  const raw = await env.MEETMATE_KV.get(key);
  let list = [];
  if (raw) {
    try { list = JSON.parse(raw); } catch { list = []; }
  }
  if (!Array.isArray(list)) list = [];
  list.push({ ...eventObj, ts: Date.now() });
  if (list.length > 30) list = list.slice(-30);
  await env.MEETMATE_KV.put(key, JSON.stringify(list), { expirationTtl: 3600 });
}


// =========================================================================
// Owner-Only Admin Helpers (protected by env.ADMIN_CHAT_ID — never in client!)
// =========================================================================
function isAdminChat(env, chatId) {
  const adminId = String(env.ADMIN_CHAT_ID || '').trim();
  return Boolean(adminId) && String(chatId) === adminId;
}

async function getSysConfig(env) {
  const raw = await env.MEETMATE_KV.get('sys:config');
  const def = { paused: false, regOpen: true, maxUsers: 15, banned: [] };
  if (!raw) return def;
  try {
    const p = JSON.parse(raw);
    return {
      paused: Boolean(p.paused),
      regOpen: p.regOpen !== false,
      maxUsers: Number.isFinite(Number(p.maxUsers)) ? Number(p.maxUsers) : 15,
      banned: Array.isArray(p.banned) ? p.banned.map(String) : [],
    };
  } catch {
    return def;
  }
}

async function saveSysConfig(env, cfg) {
  await env.MEETMATE_KV.put('sys:config', JSON.stringify(cfg));
}

async function trackUserActivity(env, chatId, meta = {}) {
  const cid = String(chatId);
  const raw = await env.MEETMATE_KV.get('sys:users');
  let map = {};
  if (raw) { try { map = JSON.parse(raw); } catch { map = {}; } }
  const now = Date.now();
  const prev = map[cid] || {};
  const newUsername = typeof meta.username === 'string' && meta.username ? meta.username : (prev.username || '');
  const newFirstName = typeof meta.firstName === 'string' && meta.firstName ? meta.firstName : (prev.firstName || '');
  const newRegistered = Boolean(prev.registered || meta.registered);
  const newActivated = Boolean(prev.activated || meta.activated);
  const metaChanged =
    newUsername !== (prev.username || '') ||
    newFirstName !== (prev.firstName || '') ||
    newRegistered !== Boolean(prev.registered) ||
    newActivated !== Boolean(prev.activated);
  // Only write KV if new user, profile/status changed, or last seen > 5 min ago (saves KV write quota!)
  if (!prev.firstSeen || metaChanged || now - Number(prev.lastSeen || 0) > 5 * 60 * 1000) {
    map[cid] = {
      firstSeen: prev.firstSeen || now,
      lastSeen: now,
      username: newUsername,
      firstName: newFirstName,
      registered: newRegistered,
      activated: newActivated,
    };
    await env.MEETMATE_KV.put('sys:users', JSON.stringify(map));
  }
  return map;
}

async function getUsersMap(env) {
  const raw = await env.MEETMATE_KV.get('sys:users');
  if (!raw) return {};
  try { return JSON.parse(raw) || {}; } catch { return {}; }
}

async function bumpDailyStat(env, field) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `stat:${day}`;
  const raw = await env.MEETMATE_KV.get(key);
  let s = { ai: 0, stt: 0 };
  if (raw) { try { s = JSON.parse(raw); } catch {} }
  s[field] = Number(s[field] || 0) + 1;
  await env.MEETMATE_KV.put(key, JSON.stringify(s), { expirationTtl: 7 * 86400 });
}

async function buildAdminStatsText(env) {
  const cfg = await getSysConfig(env);
  const users = await getUsersMap(env);
  const ids = Object.keys(users);
  const now = Date.now();
  const active15m = ids.filter(id => now - Number(users[id]?.lastSeen || 0) <= 15 * 60 * 1000).length;
  const active24h = ids.filter(id => now - Number(users[id]?.lastSeen || 0) <= 24 * 3600 * 1000).length;
  const day = new Date().toISOString().slice(0, 10);
  let daily = { ai: 0, stt: 0 };
  try { const r = await env.MEETMATE_KV.get(`stat:${day}`); if (r) daily = JSON.parse(r); } catch {}
  return [
    '🛠 Адмін-панель MeetMate',
    `Стан сервера: ${cfg.paused ? '⏸ ПАУЗА (блокує ШІ/STT)' : '🟢 ПРАЦЮЄ'}`,
    `Нові реєстрації: ${cfg.regOpen ? '🔓 ВІДКРИТІ' : '🔒 ЗАКРИТІ'} (ліміт: ${cfg.maxUsers})`,
    `Учасників всього: ${ids.length}`,
    `Онлайн (15 хв): ${active15m} | За 24 год: ${active24h}`,
    `Запитів сьогодні: AI=${daily.ai || 0} | Whisper=${daily.stt || 0}`,
    `Забанено: ${cfg.banned.length}`,
    `Моделей у cooldown: ${modelCooldowns.size}`,
    '',
    'Команди: /reports • /fixed <id> [текст] • /ban <id> • /unban <id> • /limit <N> • /broadcast <текст>'
  ].join('\n');
}

async function recordAnalytics(env, eventName, meta = {}) {
  const day = new Date().toISOString().slice(0, 10);
  const key = `ana:${day}`;
  let data = { hours: {}, feats: {}, aiCount: 0, aiSumMs: 0, slowCount: 0, fallbackCount: 0, errCount: 0 };
  try {
    const raw = await env.MEETMATE_KV.get(key);
    if (raw) data = { ...data, ...JSON.parse(raw) };
  } catch {}
  data.hours = data.hours || {};
  data.feats = data.feats || {};

  // Kyiv approximate hour (UTC+2)
  const kyivHour = String((new Date().getUTCHours() + 2) % 24).padStart(2, '0');
  data.hours[kyivHour] = Number(data.hours[kyivHour] || 0) + 1;
  data.feats[eventName] = Number(data.feats[eventName] || 0) + 1;

  if (typeof meta.ms === 'number' && meta.ms > 0) {
    data.aiCount = Number(data.aiCount || 0) + 1;
    data.aiSumMs = Number(data.aiSumMs || 0) + Math.round(meta.ms);
    if (meta.ms > 3000) data.slowCount = Number(data.slowCount || 0) + 1;
  }
  if (meta.fallback) data.fallbackCount = Number(data.fallbackCount || 0) + 1;
  if (meta.error) data.errCount = Number(data.errCount || 0) + 1;

  await env.MEETMATE_KV.put(key, JSON.stringify(data), { expirationTtl: 14 * 86400 });
}

async function buildAnalyticsText(env) {
  const day = new Date().toISOString().slice(0, 10);
  let d = null;
  try { const raw = await env.MEETMATE_KV.get(`ana:${day}`); if (raw) d = JSON.parse(raw); } catch {}
  if (!d) return '📈 Аналітика за сьогодні поки порожня — ще не було запитів.';

  const hoursArr = Object.entries(d.hours || {}).sort((a, b) => b[1] - a[1]);
  const topHours = hoursArr.slice(0, 3).map(([h, c]) => `${h}:00 (${c})`).join(', ') || '—';
  const feats = d.feats || {};
  const avgMs = d.aiCount ? Math.round(d.aiSumMs / d.aiCount) : 0;

  return [
    `📈 Анонімна аналітика (${day}, Київ)`,
    '',
    `🔥 Пікові години: ${topHours}`,
    '',
    '⚙️ Популярні функції:',
    `• AI швидкі: ${feats.ai_fast || 0}`,
    `• AI детальні/конспекти: ${feats.ai_normal || 0}`,
    `• Whisper (STT): ${feats.stt || 0}`,
    `• Повідомлення TG: ${feats.tg_send || 0}`,
    `• Скріншоти TG: ${feats.tg_photo || 0}`,
    `• Баг-репорти: ${feats.bug_report || 0}`,
    `• Ідеї користувачів: ${feats.ideas || 0}`,
    '',
    '⏱ Продуктивність ШІ:',
    `• Середня відповідь: ${avgMs} мс`,
    `• Повільних (>3 с): ${d.slowCount || 0}`,
    `• Резервних переключень: ${d.fallbackCount || 0}`,
    `• Помилок: ${d.errCount || 0}`,
    '',
    ...(await buildOnboardingStatsLines(env)),
    '',
    '🔒 Тільки лічильники — без текстів уроків, фото чи аудіо.'
  ].join('\n');
}

const PUBLIC_BOT_COMMANDS = [
  { command: 'menu', description: 'Показати кнопки керування' },
  { command: 'ai', description: 'ШІ-агент Meet (/ai або /ші задача)' },
  { command: 'join', description: 'Підключитися до уроку (посилання 24/7)' },
  { command: 'today', description: 'Розклад на сьогодні' },
  { command: 'ask', description: 'Вирішити задачу з екрана' },
  { command: 'recap', description: 'Що було за останні 5-10 хв' },
  { command: 'say', description: 'Написати в чат Meet (/say текст)' },
  { command: 'openchat', description: 'Відкрити чат у Meet' },
  { command: 'hand', description: 'Підняти або опустити руку' },
  { command: 'summary', description: 'Зробити конспект зараз' },
  { command: 'week', description: 'Усі конспекти за тиждень' },
  { command: 'hw', description: 'Домашнє завдання за сьогодні' },
  { command: 'last', description: 'Останні 10 рядків субтитрів' },
  { command: 'status', description: 'Статус уроку' },
  { command: 'once', description: 'Разовий урок (/once ГГ:ХХ URL назва)' },
  { command: 'pause', description: 'Пауза розкладу' },
  { command: 'resume', description: 'Відновити розклад' },
  { command: 'leave', description: 'Вийти з уроку' },
  { command: 'diag', description: 'Самодіагностика / лог' },
  { command: 'code', description: 'Отримати 6-значний код прив’язки' },
  { command: 'report', description: 'Баг-репорт із текстом та фото' },
  { command: 'style', description: 'Стиль повідомлень у чаті (людяність/пунктуація)' },
  { command: 'away', description: 'Режим «Відійшов» (камера/мікро ВИМК + гучне сповіщення в TG)' },
  { command: 'back', description: 'Повернутися (вимкнути режим «Відійшов»)' },
  { command: 'idea', description: 'Запропонувати свою ідею для MeetMate' },
  { command: 'help', description: 'Допомога, усі команди та приховані фішки' },
  { command: 'cancel', description: 'Скасувати поточний баг-репорт / ідею' },
];

async function getReportsList(env) {
  const raw = await env.MEETMATE_KV.get('sys:reports');
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function saveReportsList(env, list) {
  const trimmed = Array.isArray(list) ? list.slice(-50) : [];
  await env.MEETMATE_KV.put('sys:reports', JSON.stringify(trimmed));
}

function getAdminReportActionKeyboard(reportId) {
  return {
    inline_keyboard: [
      [
        { text: `✅ Виправлено (#${reportId})`, callback_data: `adm_rpt_fix:${reportId}` },
        { text: `👀 В роботі (#${reportId})`, callback_data: `adm_rpt_wip:${reportId}` }
      ],
      [
        { text: `❌ Відхилити (#${reportId})`, callback_data: `adm_rpt_rej:${reportId}` }
      ]
    ]
  };
}

function buildOpenReportsView(list) {
  const active = list.filter(r => r && r.status !== 'fixed' && r.status !== 'rejected').slice(-15).reverse();
  if (!active.length) {
    return {
      text: '🐞 Відкритих баг-репортів немає — усе виправлено! ✅',
      reply_markup: { inline_keyboard: [[{ text: '⬅️ Назад в адмін-панель', callback_data: 'adm_stats' }]] },
    };
  }
  const lines = ['🐞 Відкриті баг-репорти (натисни, щоб змінити статус):', ''];
  const rows = [];
  for (const r of active) {
    const st = r.status === 'wip' ? '👀' : '🆕';
    const prev = String(r.preview || '(без тексту)').slice(0, 32);
    lines.push(`${st} #${r.id} • ${r.who}: ${prev} [фото: ${r.photoCount || 0}]`);
    rows.push([{ text: `${st} #${r.id} — ${prev.slice(0, 26)}`, callback_data: `adm_rpt_open:${r.id}` }]);
  }
  rows.push([{ text: '⬅️ Назад в адмін-панель', callback_data: 'adm_stats' }]);
  lines.push('', 'Або з коментарем: /fixed <номер> <текст>');
  return { text: lines.join('\n'), reply_markup: { inline_keyboard: rows } };
}

async function resolveBugReport(env, reportId, status, customNote = '') {
  const list = await getReportsList(env);
  const idx = list.findIndex(r => Number(r.id) === Number(reportId));
  if (idx === -1) return { ok: false, error: `Репорт #${reportId} не знайдено.` };
  const r = list[idx];
  r.status = status;
  r.updatedAt = Date.now();
  await saveReportsList(env, list);

  const preview = r.preview ? ` («${String(r.preview).slice(0, 80)}»)` : '';
  let userMsg = '';
  if (status === 'fixed') {
    userMsg = `✅ Твій баг-репорт #${r.id}${preview} виправлено!` +
      (customNote ? `\n\nКоментар розробника: ${customNote}` : '') +
      '\n\nОнови скрипт / перевір роботу. Дякую за допомогу!';
  } else if (status === 'wip') {
    userMsg = `👀 Твій баг-репорт #${r.id}${preview} взято в роботу!` +
      (customNote ? `\nКоментар: ${customNote}` : '\nЯк виправлю — одразу повідомлю.');
  } else {
    userMsg = `ℹ️ По твоєму баг-репорту #${r.id}${preview}:` +
      (customNote ? ` ${customNote}` : ' зараз відхилено (не баг або неможливо відтворити).');
  }

  const sendRes = await tgCall(env, 'sendMessage', {
    chat_id: r.chatId,
    text: userMsg,
  }).catch(() => null);

  return {
    ok: true,
    report: r,
    notified: Boolean(sendRes && sendRes.ok),
  };
}

async function runAdminBotSelfTest(env, adminChatId) {
  const out = [];
  let pass = 0, fail = 0, warn = 0;
  const rec = (ok, label, detail = '', isWarn = false) => {
    const tag = ok ? '✅' : (isWarn ? '⚠️' : '❌');
    if (ok) pass++; else if (isWarn) warn++; else fail++;
    out.push(`${tag} ${label}${detail ? ' — ' + detail : ''}`);
  };

  // 1. Secrets presence (never prints values!)
  const secList = ['BOT_TOKEN', 'TG_WEBHOOK_SECRET', 'ADMIN_CHAT_ID'];
  const missingSec = secList.filter(k => !env[k]);
  rec(!missingSec.length, '1. Секрети (core)', missingSec.length ? 'немає: ' + missingSec.join(',') : 'усі задані');

  // 2. AI keys presence
  const aiAvail = [
    env.GEMINI_API_KEY ? 'gemini' : '',
    env.OPENROUTER_API_KEY ? 'openrouter' : '',
    env.GROQ_API_KEY ? 'groq' : '',
  ].filter(Boolean);
  rec(aiAvail.length > 0, '2. Ключі ШІ', aiAvail.length ? aiAvail.join(', ') : 'жодного', !aiAvail.length);

  // 3. KV round-trip
  try {
    const k = 'adm:selftest:tmp';
    const v = String(Date.now());
    await env.MEETMATE_KV.put(k, v, { expirationTtl: 60 });
    const got = await env.MEETMATE_KV.get(k);
    await env.MEETMATE_KV.delete(k);
    rec(got === v, '3. KV читання/запис/видалення', got === v ? 'OK' : 'mismatch');
  } catch (e) {
    rec(false, '3. KV читання/запис', String(e.message || e));
  }

  // 4. sys:config
  try {
    const cfg = await getSysConfig(env);
    rec(typeof cfg.paused === 'boolean' && Array.isArray(cfg.banned), '4. sys:config', `paused=${cfg.paused} reg=${cfg.regOpen} max=${cfg.maxUsers}`);
  } catch (e) {
    rec(false, '4. sys:config', String(e.message || e));
  }

  // 5. sys:users
  try {
    const users = await getUsersMap(env);
    rec(typeof users === 'object' && users !== null, '5. sys:users', `учасників: ${Object.keys(users).length}`);
  } catch (e) {
    rec(false, '5. sys:users', String(e.message || e));
  }

  // 6. sys:reports
  try {
    const list = await getReportsList(env);
    const openN = list.filter(r => r && r.status !== 'fixed' && r.status !== 'rejected').length;
    rec(Array.isArray(list), '6. sys:reports', `всього: ${list.length}, відкритих: ${openN}`);
  } catch (e) {
    rec(false, '6. sys:reports', String(e.message || e));
  }

  // 7. Admin synced schedule + formatTodayScheduleMessage
  try {
    const rawSched = await env.MEETMATE_KV.get(`sched:${adminChatId}`);
    let lessons = [];
    if (rawSched) { try { lessons = JSON.parse(rawSched); } catch {} }
    const msg = formatTodayScheduleMessage(lessons);
    rec(lessons.length > 0 && msg.length > 10, '7. Розклад (/today)', lessons.length ? `уроків у KV: ${lessons.length}` : 'ще не синхронізовано', !lessons.length);
  } catch (e) {
    rec(false, '7. Розклад (/today)', String(e.message || e));
  }

  // 8. findCloudLessons slang aliases
  const sampleLessons = [
    { subject: 'Алгебра', url: 'https://meet.google.com/aaa-bbbb-ccc' },
    { subject: 'Геометрія', url: 'https://meet.google.com/ddd-eeee-fff' },
    { subject: 'Українська мова', url: 'https://meet.google.com/ggg-hhhh-iii' },
    { subject: 'Історія України', url: 'https://meet.google.com/jjj-kkkk-lll' },
    { subject: 'Англійська мова', url: 'https://meet.google.com/mmm-nnnn-ooo' },
  ];
  const mMath = findCloudLessons(sampleLessons, 'матеша');
  const mUkr = findCloudLessons(sampleLessons, 'укр языку');
  const mEng = findCloudLessons(sampleLessons, 'ингл');
  const aliasOk = mMath.length === 2 && mUkr.length === 1 && mUkr[0].subject === 'Українська мова' && mEng.length === 1;
  rec(aliasOk, '8. Пошук уроків (сленг + exclude)', `мат=${mMath.length}, укр=${mUkr.length}, англ=${mEng.length}`);

  // 9. buildUrlJoinKeyboard
  const jKb = buildUrlJoinKeyboard(sampleLessons);
  rec(Array.isArray(jKb.inline_keyboard) && jKb.inline_keyboard.length > 0, '9. Кнопки URL (/join)', `рядів: ${jKb.inline_keyboard.length}`);

  // 10. getServerMainMenuKeyboard (includes srv_today!)
  const mKb = getServerMainMenuKeyboard();
  const mDatas = (mKb.inline_keyboard || []).flat().map(b => b.callback_data);
  const menuOk = mDatas.includes('srv_today') && mDatas.includes('srv_join_menu') && mDatas.includes('hw_now');
  rec(menuOk, '10. Кнопки /menu', `кнопок: ${mDatas.length} | today=${mDatas.includes('srv_today')}`);

  // 11. PUBLIC_BOT_COMMANDS integrity (zero admin leak!)
  const badCmds = PUBLIC_BOT_COMMANDS.filter(c => !/^[a-z0-9_]{1,32}$/.test(c.command) || ['admin', 'ban', 'unban', 'limit', 'broadcast', 'reports', 'fixed', 'admtest'].includes(c.command));
  rec(!badCmds.length && PUBLIC_BOT_COMMANDS.length >= 20, '11. Меню команд (безпека)', `${PUBLIC_BOT_COMMANDS.length} шт, витоків=${badCmds.length}`);

  // 12. Admin keyboard integrity
  const aKb = getAdminKeyboard({ paused: false, regOpen: true });
  const aDatas = (aKb.inline_keyboard || []).flat().map(b => b.callback_data);
  const admOk = aDatas.every(d => d && d.startsWith('adm_')) && aDatas.includes('adm_selftest') && aDatas.includes('adm_reports') && aDatas.includes('adm_sync_cmds');
  rec(admOk, '12. Кнопки /admin', `кнопок: ${aDatas.length}`);

  // 13. Report keyboard integrity
  const rKb = getReportKeyboard();
  const rDatas = (rKb.inline_keyboard || []).flat().map(b => b.callback_data);
  rec(rDatas.includes('rpt_send') && rDatas.includes('rpt_cancel'), '13. Кнопки /report', rDatas.join(', '));

  // 14. sanitizeTelegramExtra security
  const san = sanitizeTelegramExtra({ chat_id: 'evil', text: 'hacked', parse_mode: 'HTML', extra_bad: 1 });
  rec(!('chat_id' in san) && !('text' in san) && !('extra_bad' in san) && san.parse_mode === 'HTML', '14. Фільтр sanitizeTelegramExtra', 'ін’єкцію заблоковано');

  // 15. randomDigits(6)
  const digits = [1, 2, 3, 4, 5].map(() => randomDigits(6));
  rec(digits.every(d => /^\d{6}$/.test(d)), '15. Генератор кодів (6 цифр)', '5/5 OK');

  // 16. randomToken()
  const tok = randomToken();
  rec(/^[0-9a-f]{48}$/.test(tok), '16. Генератор токенів (48 hex)', `len=${tok.length}`);

  // 17. getKyivNow()
  const kn = getKyivNow();
  rec(kn instanceof Date && Number.isFinite(kn.getTime()), '17. Час Києва (Cron)', kn.toISOString().slice(0, 16).replace('T', ' '));

  // 18. buildAnalyticsText()
  try {
    const at = await buildAnalyticsText(env);
    rec(typeof at === 'string' && at.length > 10, '18. Аналітика (render)', 'OK');
  } catch (e) {
    rec(false, '18. Аналітика (render)', String(e.message || e));
  }

  // 19. Live Telegram getMe
  try {
    const t0 = Date.now();
    const me = await tgCall(env, 'getMe', {});
    rec(Boolean(me && me.ok), '19. Telegram getMe', me?.ok ? `@${me.result?.username || '?'} (${Date.now() - t0} мс)` : (me?.description || 'error'));
  } catch (e) {
    rec(false, '19. Telegram getMe', String(e.message || e));
  }

  // 20. Live Telegram getWebhookInfo
  try {
    const wh = await tgCall(env, 'getWebhookInfo', {});
    const info = wh?.result || {};
    const hasErr = Boolean(info.last_error_message);
    rec(Boolean(wh?.ok && info.url) && !hasErr, '20. Webhook стан', info.url ? `pending=${info.pending_update_count || 0}${hasErr ? ' ERR:' + String(info.last_error_message).slice(0, 35) : ''}` : 'URL не задано', hasErr);
  } catch (e) {
    rec(false, '20. Webhook стан', String(e.message || e));
  }

  // 21. Live Groq fast-path probe
  if (env.GROQ_API_KEY) {
    try {
      const t0 = Date.now();
      const ans = await callOpenAiCompat(
        'https://api.groq.com/openai/v1/chat/completions',
        env.GROQ_API_KEY,
        'openai/gpt-oss-120b',
        'Відповідай одним словом: OK',
        [],
        { fast: true, maxOutputTokens: 256 },
        false
      );
      rec(Boolean(ans), '21. Groq fast-path (live)', `${Date.now() - t0} мс | «${ans.slice(0, 20)}»`);
    } catch (e) {
      rec(false, '21. Groq fast-path (live)', String(e.message || e).slice(0, 50), true);
    }
  } else {
    rec(false, '21. Groq fast-path', 'GROQ_API_KEY не задано', true);
  }

  // 22. Cooldown cache state
  rec(true, '22. Кеш cooldown моделей', `активних: ${modelCooldowns.size}`);

  return [
    '🧪 Самоперевірка бота MeetMate (Admin — 22 п.)',
    `Підсумок: ✅ ${pass} | ❌ ${fail} | ⚠️ ${warn}`,
    '',
    ...out,
  ].join('\n');
}

async function broadcastToAllUsers(env, textBody, buttonObj = null) {
  const users = await getUsersMap(env);
  const cfg = await getSysConfig(env);
  let sent = 0, failed = 0;
  for (const uid of Object.keys(users)) {
    if (cfg.banned.includes(uid)) continue;
    const payload = {
      chat_id: uid,
      text: textBody,
      ...(buttonObj ? { reply_markup: buttonObj } : {}),
    };
    const r = await tgCall(env, 'sendMessage', payload).catch(() => null);
    if (r && r.ok) sent++;
    else failed++;
  }
  return { sent, failed };
}

async function checkAndNotifyNewVersion(env, manual = false) {
  const ghRes = await fetch(RAW_SCRIPT_URL, { headers: { 'Cache-Control': 'no-cache' } }).catch(() => null);
  if (!ghRes || !ghRes.ok) return { ok: false, error: 'Не вдалося прочитати версію з GitHub' };
  const headText = (await ghRes.text()).slice(0, 1200);
  const m = /@version\s+([0-9]+(?:\.[0-9]+)+)/i.exec(headText);
  if (!m) return { ok: false, error: 'Не знайдено @version у meetmate.user.js' };
  const remoteVer = m[1];
  const lastVer = (await env.MEETMATE_KV.get('sys:last_version')) || '';

  if (!manual && !lastVer) {
    // First seed without spamming users
    await env.MEETMATE_KV.put('sys:last_version', remoteVer);
    return { ok: true, seeded: true, version: remoteVer, sent: 0 };
  }
  if (!manual && remoteVer === lastVer) {
    return { ok: true, unchanged: true, version: remoteVer, sent: 0 };
  }

  await env.MEETMATE_KV.put('sys:last_version', remoteVer);
  const users = await getUsersMap(env);
  const cfg = await getSysConfig(env);
  let sent = 0, failed = 0;
  for (const uid of Object.keys(users)) {
    if (cfg.banned.includes(uid)) continue;
    const prefs = await getUserPrefs(env, uid);
    const ru = prefs.uiLang === 'ru';
    const txt = ru
      ? `🚀 Вышло обновление MeetMate v${remoteVer}!\n\nTampermonkey обновит скрипт автоматически, или нажми кнопку ниже, чтобы обновить прямо сейчас.`
      : `🚀 Вийшло оновлення MeetMate v${remoteVer}!\n\nTampermonkey оновить скрипт автоматично, або натисни кнопку нижче, щоб оновити прямо зараз.`;
    const r = await tgCall(env, 'sendMessage', {
      chat_id: uid,
      text: txt,
      reply_markup: {
        inline_keyboard: [[{ text: ru ? '⚡ Обновить в 1 клик' : '⚡ Оновити в 1 клік', url: WORKER_INSTALL_URL }]]
      }
    }).catch(() => null);
    if (r && r.ok) sent++;
    else failed++;
  }
  return { ok: true, version: remoteVer, prev: lastVer || '—', sent, failed };
}

const GITHUB_COMMITS_URL = 'https://api.github.com/repos/illyamozzh-droid/meetmate/commits?per_page=6';

async function fetchLatestVersionAndCommits() {
  const ghRes = await fetch(RAW_SCRIPT_URL, { headers: { 'Cache-Control': 'no-cache' } }).catch(() => null);
  if (!ghRes || !ghRes.ok) return { ok: false, error: 'Не вдалося прочитати версію з GitHub' };
  const headText = (await ghRes.text()).slice(0, 1200);
  const m = /@version\s+([0-9]+(?:\.[0-9]+)+)/i.exec(headText);
  const version = m ? m[1] : '?';

  let commits = [];
  try {
    const cRes = await fetch(GITHUB_COMMITS_URL, {
      headers: { 'User-Agent': 'MeetMate-Worker/1.0', Accept: 'application/vnd.github+json' },
    });
    if (cRes.ok) {
      const arr = await cRes.json();
      if (Array.isArray(arr)) {
        commits = arr
          .map(c => String(c?.commit?.message || '').split('\n')[0].trim().slice(0, 90))
          .filter(Boolean)
          .slice(0, 6);
      }
    }
  } catch {}
  return { ok: true, version, commits };
}

function buildUpdatePickerView(draft) {
  const selected = new Set(Array.isArray(draft.selected) ? draft.selected : []);
  const lines = [
    `🚀 Оновлення MeetMate v${draft.version}`,
    'Обери галочками, що саме додати у сповіщення для всіх:',
    '',
  ];
  const rows = [];
  if (Array.isArray(draft.commits) && draft.commits.length) {
    draft.commits.forEach((msg, idx) => {
      const on = selected.has(idx);
      lines.push(`${on ? '✅' : '⬜'} ${idx + 1}. ${msg}`);
      rows.push([{ text: `${on ? '✅' : '⬜'} ${msg.slice(0, 34)}`, callback_data: `adm_upd_tog:${idx}` }]);
    });
  } else {
    lines.push('ℹ️ Список комітів GitHub порожній — надішлемо просто повідомлення про нову версію.');
  }
  rows.push([{ text: '✨ Простими словами (ШІ) + Надіслати', callback_data: 'adm_upd_send_ai' }]);
  rows.push([
    { text: '📨 Надіслати як є', callback_data: 'adm_upd_send_raw' },
    { text: '❌ Скасувати', callback_data: 'adm_upd_cancel' },
  ]);
  return { text: lines.join('\n').slice(0, 3900), reply_markup: { inline_keyboard: rows } };
}

async function simplifyChangelog(env, items, targetLang) {
  const fallback = items.map(x => `• ${x}`).join('\n');
  if (!items.length) return '';
  if (!env.GROQ_API_KEY) return fallback;
  const langLabel = targetLang === 'ru' ? 'русском языке' : 'українською мовою';
  const prompt = [
    `Перепиши ці пункти оновлення програми MeetMate простими словами для школярів (${langLabel}).`,
    'Без технічного жаргону, без назв функцій/файлів і без Markdown (жодних ** чи #).',
    'Кожен пункт — 1 короткий рядок із маркером «• ». Тільки список, без вступу.',
    '',
    items.map(x => `- ${x}`).join('\n'),
  ].join('\n');
  try {
    const txt = await callOpenAiCompat(
      'https://api.groq.com/openai/v1/chat/completions',
      env.GROQ_API_KEY,
      'openai/gpt-oss-120b',
      prompt,
      [],
      { fast: true, maxOutputTokens: 320, systemInstruction: 'Пиши максимально просто, коротко і по-людськи.' },
      false
    );
    return txt ? txt.trim().slice(0, 900) : fallback;
  } catch {
    return fallback;
  }
}

async function sendUpdateBroadcastWithNotes(env, draft, useAi) {
  const selected = Array.isArray(draft.selected) ? draft.selected : [];
  const chosenItems = selected
    .map(i => draft.commits?.[i])
    .filter(Boolean);

  await env.MEETMATE_KV.put('sys:last_version', draft.version);
  const ukNotes = useAi && chosenItems.length
    ? await simplifyChangelog(env, chosenItems, 'uk')
    : chosenItems.map(x => `• ${x}`).join('\n');
  const ruNotes = useAi && chosenItems.length
    ? await simplifyChangelog(env, chosenItems, 'ru')
    : chosenItems.map(x => `• ${x}`).join('\n');

  const users = await getUsersMap(env);
  const cfg = await getSysConfig(env);
  let sent = 0, failed = 0;
  for (const uid of Object.keys(users)) {
    if (cfg.banned.includes(uid)) continue;
    const prefs = await getUserPrefs(env, uid);
    const ru = prefs.uiLang === 'ru';
    const notes = ru ? ruNotes : ukNotes;
    const text = (ru
      ? `🚀 Вышло обновление MeetMate v${draft.version}!`
      : `🚀 Вийшло оновлення MeetMate v${draft.version}!`) +
      (notes ? `\n\n${ru ? 'Что нового:' : 'Що нового:'}\n${notes}` : '') +
      (ru ? '\n\nTampermonkey обновит автоматически, или жми кнопку ниже.' : '\n\nTampermonkey оновить автоматично, або тисни кнопку нижче.');
    const r = await tgCall(env, 'sendMessage', {
      chat_id: uid,
      text,
      reply_markup: { inline_keyboard: [[{ text: ru ? '⚡ Обновить в 1 клик' : '⚡ Оновити в 1 клік', url: WORKER_INSTALL_URL }]] },
    }).catch(() => null);
    if (r && r.ok) sent++;
    else failed++;
  }
  return { ok: true, version: draft.version, sent, failed, count: chosenItems.length };
}

async function notifyAdminIfNewVersion(env) {
  const adminId = String(env.ADMIN_CHAT_ID || '').trim();
  if (!adminId) return { ok: false };
  const info = await fetchLatestVersionAndCommits();
  if (!info.ok) return info;
  const lastVer = (await env.MEETMATE_KV.get('sys:last_version')) || '';
  if (!lastVer) {
    await env.MEETMATE_KV.put('sys:last_version', info.version);
    return { ok: true, seeded: true };
  }
  if (info.version === lastVer) return { ok: true, unchanged: true };
  await env.MEETMATE_KV.put('sys:last_version', info.version);
  await tgCall(env, 'sendMessage', {
    chat_id: adminId,
    text: `🚀 На GitHub з’явилася нова версія MeetMate v${info.version} (була v${lastVer})!\nНатисни кнопку нижче, щоб обрати пункти й розіслати людям.`,
    reply_markup: {
      inline_keyboard: [[{ text: '🚀 Обрати пункти і сповістити всіх', callback_data: 'adm_notify_update' }]]
    },
  }).catch(() => {});
  return { ok: true, pingedAdmin: true, version: info.version };
}

const GITHUB_CONTENTS_URL = 'https://api.github.com/repos/illyamozzh-droid/meetmate/contents/meetmate.user.js';

function utf8ToBase64Safe(str) {
  const bytes = new TextEncoder().encode(String(str || ''));
  let bin = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

async function publishScriptToGitHub(env, contentText, commitMsg = '') {
  const token = String(env.GITHUB_TOKEN || '').trim();
  if (!token) return { ok: false, error: 'Не додано секрет GITHUB_TOKEN у Cloudflare Workers.' };
  const text = String(contentText || '');
  if (text.length < 10000 || !text.includes('// ==UserScript==') || !text.includes('// ==/UserScript==')) {
    return { ok: false, error: 'Файл не схожий на повний meetmate.user.js (відсутній ==UserScript== або занадто короткий).' };
  }
  const vMatch = text.match(/@version\s+([0-9][0-9A-Za-z._-]*)/);
  if (!vMatch) return { ok: false, error: 'У файлі не знайдено @version.' };
  const version = vMatch[1];
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'User-Agent': 'MeetMate-Worker/1.0',
    'Content-Type': 'application/json',
  };
  let sha = '';
  try {
    const getRes = await fetch(GITHUB_CONTENTS_URL, { headers });
    if (getRes.ok) {
      const meta = await getRes.json();
      sha = String(meta?.sha || '');
    } else if (getRes.status !== 404) {
      const errTxt = await getRes.text();
      return { ok: false, error: `GitHub GET ${getRes.status}: ${errTxt.slice(0, 180)}` };
    }
  } catch (e) {
    return { ok: false, error: `Помилка читання GitHub: ${e.message || e}` };
  }
  const message = String(commitMsg || '').trim() || `Update meetmate.user.js to v${version}`;
  const putBody = {
    message: message.slice(0, 200),
    content: utf8ToBase64Safe(text),
    branch: 'main',
    ...(sha ? { sha } : {}),
  };
  try {
    const putRes = await fetch(GITHUB_CONTENTS_URL, {
      method: 'PUT',
      headers,
      body: JSON.stringify(putBody),
    });
    if (!putRes.ok) {
      const errTxt = await putRes.text();
      return { ok: false, error: `GitHub PUT ${putRes.status}: ${errTxt.slice(0, 200)}` };
    }
    const data = await putRes.json();
    const commitUrl = data?.commit?.html_url || 'https://github.com/illyamozzh-droid/meetmate';
    return { ok: true, version, commitUrl, sha: data?.content?.sha || '' };
  } catch (e) {
    return { ok: false, error: `Помилка запису в GitHub: ${e.message || e}` };
  }
}

async function fetchTelegramDocumentText(env, fileId) {
  const fRes = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`);
  if (!fRes.ok) throw new Error(`getFile HTTP ${fRes.status}`);
  const fData = await fRes.json();
  const filePath = fData?.result?.file_path;
  if (!filePath) throw new Error('Telegram не повернув file_path');
  const dlRes = await fetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${filePath}`);
  if (!dlRes.ok) throw new Error(`download HTTP ${dlRes.status}`);
  return await dlRes.text();
}

function getAdminKeyboard(cfg) {
  return {
    inline_keyboard: [
      [
        { text: '📊 Статистика', callback_data: 'adm_stats' },
        { text: cfg.paused ? '▶️ Запустити сервер' : '⏸ Пауза сервера', callback_data: 'adm_toggle_pause' }
      ],
      [
        { text: '🔄 Скинути кеш', callback_data: 'adm_flush_cache' },
        { text: cfg.regOpen ? '🔒 Закрити реєстр.' : '🔓 Відкрити реєстр.', callback_data: 'adm_toggle_reg' }
      ],
      [
        { text: '🚫 Чорний список', callback_data: 'adm_bans' },
        { text: '👥 Список ID', callback_data: 'adm_users' }
      ],
      [
        { text: '📈 Аналітика', callback_data: 'adm_analytics' },
        { text: '🐞 Репорти', callback_data: 'adm_reports' },
        { text: '💡 Ідеї', callback_data: 'adm_ideas' }
      ],
      [
        { text: '📢 Написати всім', callback_data: 'adm_broadcast' },
        { text: '🚀 Сповістити про обнову', callback_data: 'adm_notify_update' }
      ],
      [
        { text: '📤 Залити код (GitHub)', callback_data: 'adm_publish_help' }
      ],
      [
        { text: '🧪 Тест бота (22 п.)', callback_data: 'adm_selftest' },
        { text: '🔄 Оновити меню команд', callback_data: 'adm_sync_cmds' }
      ]
    ]
  };
}


// =========================================================================
// Cloud Schedule Sync -> 24/7 instant /join & /menu (even with Edge closed!)
// =========================================================================
function findCloudLessons(lessons, rawQuery) {
  const seen = new Set();
  const unique = [];
  for (const l of (Array.isArray(lessons) ? lessons : [])) {
    if (!l || !l.url || !/^https:\/\/meet\.google\.com\/[a-z0-9-]+/i.test(String(l.url))) continue;
    const subj = String(l.subject || 'Урок').trim().slice(0, 60);
    const key = `${subj.toLowerCase()}|${l.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push({ subject: subj, url: String(l.url) });
  }
  const q = String(rawQuery || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  if (!q) return unique;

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
    { test: /(прав)/i, targets: ['прав'] },
  ];
  let targets = [q];
  let excludes = [];
  for (const a of aliases) {
    if (a.test.test(q)) { targets = a.targets; excludes = a.exclude || []; break; }
  }
  return unique.filter(l => {
    const s = l.subject.toLowerCase();
    if (excludes.some(ex => s.includes(ex))) return false;
    return targets.some(t => s.includes(t)) || s.includes(q);
  });
}

function buildUrlJoinKeyboard(lessons) {
  const list = lessons.slice(0, 16);
  const rows = [];
  for (let i = 0; i < list.length; i += 2) {
    const row = [{ text: `🚀 ${list[i].subject.slice(0, 22)}`, url: list[i].url }];
    if (list[i + 1]) row.push({ text: `🚀 ${list[i + 1].subject.slice(0, 22)}`, url: list[i + 1].url });
    rows.push(row);
  }
  return { inline_keyboard: rows };
}


function getKyivNow() {
  return new Date(Date.now() + 2 * 3600 * 1000);
}

function formatTodayScheduleMessage(lessons) {
  const kyiv = getKyivNow();
  const isoDay = kyiv.getUTCDay() === 0 ? 7 : kyiv.getUTCDay();
  const yyyy = kyiv.getUTCFullYear();
  const mm = String(kyiv.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(kyiv.getUTCDate()).padStart(2, '0');
  const todayKey = `${yyyy}-${mm}-${dd}`;
  const dayNames = { 1: 'Понеділок', 2: 'Вівторок', 3: 'Середа', 4: 'Четвер', 5: 'П’ятниця', 6: 'Субота', 7: 'Неділя' };

  const todays = (Array.isArray(lessons) ? lessons : []).filter(l => {
    if (!l || !l.url) return false;
    if (l.date) return l.date === todayKey;
    return Number(l.day) === isoDay;
  });
  todays.sort((a, b) => String(a.start || '99:99').localeCompare(String(b.start || '99:99')));

  if (!todays.length) {
    return `🌅 Доброго ранку! (${dayNames[isoDay]}, ${dd}.${mm})\nСьогодні уроків у розкладі немає — відпочивай!`;
  }
  const lines = [`🌅 Розклад на сьогодні (${dayNames[isoDay]}, ${dd}.${mm}):`, ''];
  for (const l of todays) {
    const t = l.start ? (l.end ? `${l.start}–${l.end}` : l.start) : '•';
    const wk = l.date ? ' [разовий]' : (l.week === 'A' || l.week === 'B' ? ` [${l.week}]` : '');
    lines.push(`${t} — ${l.subject || 'Урок'}${wk}`);
  }
  return lines.join('\n');
}

async function sendMorningDigests(env) {
  const users = await getUsersMap(env);
  const cfg = await getSysConfig(env);
  let sent = 0;
  for (const chatId of Object.keys(users)) {
    if (cfg.banned.includes(chatId)) continue;
    const rawSched = await env.MEETMATE_KV.get(`sched:${chatId}`);
    if (!rawSched) continue;
    let lessons = [];
    try { lessons = JSON.parse(rawSched); } catch { continue; }
    if (!Array.isArray(lessons) || !lessons.length) continue;
    const msgText = formatTodayScheduleMessage(lessons);
    const todayButtons = findCloudLessons(
      lessons.filter(l => {
        const kyiv = getKyivNow();
        const isoDay = kyiv.getUTCDay() === 0 ? 7 : kyiv.getUTCDay();
        const todayKey = `${kyiv.getUTCFullYear()}-${String(kyiv.getUTCMonth() + 1).padStart(2, '0')}-${String(kyiv.getUTCDate()).padStart(2, '0')}`;
        return l.date ? l.date === todayKey : Number(l.day) === isoDay;
      }),
      ''
    );
    const res = await tgCall(env, 'sendMessage', {
      chat_id: chatId,
      text: msgText,
      ...(todayButtons.length ? { reply_markup: buildUrlJoinKeyboard(todayButtons) } : {}),
    }).catch(() => null);
    if (res && res.ok) sent++;
  }
  return sent;
}

const GITHUB_INSTALL_URL = 'https://github.com/illyamozzh-droid/meetmate';
const RAW_SCRIPT_URL = 'https://raw.githubusercontent.com/illyamozzh-droid/meetmate/main/meetmate.user.js';
const WORKER_INSTALL_URL = 'https://meetmate-relay.illyamozzh.workers.dev/install/meetmate.user.js';
const TAMPERMONKEY_URL = 'https://www.tampermonkey.net/';

function defaultUserPrefs() {
  return {
    uiLang: 'uk',        // 'uk' | 'ru'
    chatLang: 'uk',      // 'uk' | 'ru'
    device: '',          // 'android' | 'windows' | ''
    chatStyle: {
      mode: 'human',     // 'human' | 'neutral' | 'formal'
      lowercase: true,
      noPeriod: true,
      casual: false,
    },
  };
}

async function getUserPrefs(env, chatId) {
  const raw = await env.MEETMATE_KV.get(`prefs:${chatId}`);
  const def = defaultUserPrefs();
  if (!raw) return def;
  try {
    const p = JSON.parse(raw);
    return {
      uiLang: p.uiLang === 'ru' ? 'ru' : 'uk',
      chatLang: p.chatLang === 'ru' ? 'ru' : 'uk',
      device: p.device === 'android' || p.device === 'windows' ? p.device : '',
      chatStyle: {
        mode: ['human', 'neutral', 'formal'].includes(p.chatStyle?.mode) ? p.chatStyle.mode : 'human',
        lowercase: p.chatStyle?.lowercase !== false,
        noPeriod: p.chatStyle?.noPeriod !== false,
        casual: Boolean(p.chatStyle?.casual),
      },
    };
  } catch {
    return def;
  }
}

async function saveUserPrefs(env, chatId, prefs) {
  await env.MEETMATE_KV.put(`prefs:${chatId}`, JSON.stringify(prefs));
}

async function buildOnboardingStatsLines(env) {
  const users = await getUsersMap(env);
  const ids = Object.keys(users);
  let uiUk = 0, uiRu = 0, chUk = 0, chRu = 0, devAnd = 0, devWin = 0;
  for (const id of ids.slice(0, 60)) {
    const pr = await getUserPrefs(env, id);
    if (pr.uiLang === 'ru') uiRu++; else uiUk++;
    if (pr.chatLang === 'ru') chRu++; else chUk++;
    if (pr.device === 'android') devAnd++;
    else if (pr.device === 'windows') devWin++;
  }
  return [
    '📊 Вибір користувачів (онбординг):',
    `• Мова бота: 🇺🇦 ${uiUk} | 🇷🇺 ${uiRu}`,
    `• Мова чату: 🇺🇦 ${chUk} | 🇷🇺 ${chRu}`,
    `• Пристрій: Android ${devAnd} | Windows ${devWin}`,
  ];
}

function getChatStyleKeyboard(prefs) {
  const s = prefs.chatStyle;
  const ru = prefs.uiLang === 'ru';
  const modeTxt = s.mode === 'human'
    ? (ru ? '🧑 Живой' : '🧑 Живий')
    : (s.mode === 'formal' ? (ru ? '🤖 Строгий' : '🤖 Строгий') : (ru ? '🙂 Нейтральный' : '🙂 Нейтральний'));
  return {
    inline_keyboard: [
      [{ text: (ru ? 'Стиль: ' : 'Стиль: ') + modeTxt, callback_data: 'cst_mode' }],
      [
        { text: `${s.lowercase ? '✅' : '⬜'} ${ru ? 'с маленькой буквы' : 'з малої літери'}`, callback_data: 'cst_lower' },
        { text: `${s.noPeriod ? '✅' : '⬜'} ${ru ? 'без точки' : 'без крапки'}`, callback_data: 'cst_noper' }
      ],
      [
        { text: `${s.casual ? '✅' : '⬜'} ${ru ? 'живые сокращения/мелкие опечатки' : 'живі скорочення/дрібні описки'}`, callback_data: 'cst_casual' }
      ],
      [
        { text: ru ? '🔄 Сменить язык/устройство' : '🔄 Змінити мову/пристрій', callback_data: 'ob_restart' }
      ]
    ]
  };
}

function buildPostPairGuide(lang) {
  if (lang === 'ru') {
    return [
      '🎉 Готово! MeetMate успешно подключён — API-ключи не нужны.',
      '',
      'Как это работает простыми словами:',
      '1. Открываешь урок в браузере (Google Meet или тестовый Zoom Web).',
      '2. Скрипт читает живые субтитры и, если назвали твоё имя / тест / перекличку, сразу стучит сюда в Telegram.',
      '3. Прямо отсюда можно управлять уроком: поднять руку, написать в чат, спросить решение с экрана или сделать конспект.',
      '',
      'Главные команды:',
      '• /today — расписание на сегодня',
      '• /join — прямые ссылки на уроки',
      '• /ai — ИИ-агент (например: «подними руку и напиши что я тут»)',
      '• /ask — решить задачу с экрана',
      '• /recap — что было за последние 5–10 минут',
      '• /summary — конспект урока и Д/З',
      '• /report — скинуть баг с текстом и скриншотом',
      '• /style — тонкая настройка стиля сообщений в чате',
      '',
      'Нажми /menu, чтобы открыть кнопки управления.'
    ].join('\n');
  }
  return [
    '🎉 Готово! MeetMate успішно підключено — API-ключі не потрібні.',
    '',
    'Як це працює простими словами:',
    '1. Відкриваєш урок у браузері (Google Meet або тестовий Zoom Web).',
    '2. Скрипт читає живі субтитри й, якщо назвали твоє ім’я / тест / перекличку, одразу стукає сюди в Telegram.',
    '3. Прямо звідси можна керувати уроком: підняти руку, написати в чат, запитати розв’язок з екрана або зробити конспект.',
    '',
    'Головні команди:',
    '• /today — розклад на сьогодні',
    '• /join — прямі посилання на уроки',
    '• /ai — ШІ-агент (наприклад: «підніми руку і напиши що я тут»)',
    '• /ask — вирішити задачу з екрана',
    '• /recap — що було за останні 5–10 хвилин',
    '• /summary — конспект уроку й Д/З',
    '• /report — скинути баг із текстом і скріншотом',
    '• /style — тонке налаштування стилю повідомлень у чаті',
    '',
    'Натисни /menu, щоб відкрити кнопки керування.'
  ].join('\n');
}

function buildHelpText(lang) {
  if (lang === 'ru') {
    return [
      '❓ Помощь и все возможности MeetMate',
      '',
      '💡 Как это работает простыми словами:',
      'MeetMate — это скрипт в браузере (Google Meet или бета Zoom Web), связанный с этим Telegram-ботом через наш сервер.',
      'Он читает живые субтитры (а на ПК в режиме «ПК-мод» — прямо звук вкладки через Whisper, даже без субтитров).',
      'Как только тебя позвали или сказали про тест — за секунду приходит сигнал сюда. А все твои команды бот отправляет обратно во вкладку урока.',
      '',
      '📌 Команды (можно писать словами без «/»):',
      '• /away («отошёл», «афк», «на минуту») — экстренный режим: выключает камеру и микро, при вызове громко трубит в Telegram и готовит отмазку в чат (руку сам НЕ поднимает)',
      '• /back («вернулся», «я тут», «на месте») — выключить режим «Отошёл»',
      '• /today («расписание», «пары») — уроки на сегодня 24/7',
      '• /join («ссылки», «подключи алгебру») — прямые кнопки входа',
      '• /ai («ии подними руку и напиши...») — ИИ-агент Meet/Zoom',
      '• /ask («экран», «реши») — решить задачу со слайда',
      '• /recap («что было», «пропустил») — пересказ последних минут',
      '• /say («напиши ...») — отправить сообщение в чат (с подтверждением)',
      '• /hand («подними/опусти руку») — рука в Meet/Zoom',
      '• /openchat («открой чат») — открыть панель чата',
      '• /summary («конспект») / /week («за неделю») — конспекты уроков',
      '• /hw («дз», «что задали») — домашка за сегодня',
      '• /last («субтитры», «что сказали») — последние строки речи',
      '• /status («статус урока», «ты тут») — состояние звонка',
      '• /pause / /resume — пауза и возврат расписания',
      '• /once ГГ:ХХ URL Название — разовый урок',
      '• /style («стиль чата») — живой стиль, регистр, без точки',
      '• /leave («выйди») — выйти из урока',
      '• /code («дай код») — код привязки | «дай файл» — установка',
      '• /report («баг», «репорт») — баг-репорт с фото (пришлём статус!)',
      '• /idea («идея», «предложение») — предложить свою идею',
      '',
      '🔥 Неочевидные фишки MeetMate:',
      '• Команды понимают обычный текст на RU и UK — без «/» и с «!»',
      '• ПК-мод (в Налаштування): кнопка «🎙 Слухати» на базе Whisper (VAD) — пропускает тишину и работает в Zoom даже без субтитров!',
      '• В /style можно включить перевод на выбранный язык + человеческий стиль (с маленькой буквы, без точки, мелкие описки)',
      '• Под каждым конспектом есть кнопки экспорта в HTML / MD / TXT',
      '• Импорт расписания прямо из Google Calendar (.ics) без пароля',
      '• Панель и Quick-Answer HUD можно перетаскивать пальцем/мышкой, менять размер, прозрачность, фон и 10 горячих клавиш (работают на любой раскладке)',
      '• Когда разработчик чинит твой /report, бот сам присылает уведомление!'
    ].join('\n');
  }
  return [
    '❓ Допомога та всі можливості MeetMate',
    '',
    '💡 Як це працює простими словами:',
    'MeetMate — це скрипт у браузері (Google Meet або бета Zoom Web), пов’язаний із цим Telegram-ботом через наш сервер.',
    'Він читає живі субтитри (а на ПК у «ПК-мод» — прямо звук вкладки через Whisper, навіть без субтитрів).',
    'Щойно тебе покликали або сказали про тест — за секунду прилітає сигнал сюди. А всі твої команди бот відправляє назад у вкладку уроку.',
    '',
    '📌 Команди (можна писати словами без «/»):',
    '• /away («відійшов», «афк», «на хвилину») — екстрений режим: вимикає камеру й мікро, при виклику гучно сповіщає в Telegram і готує відмазку в чат (руку сам НЕ піднімає)',
    '• /back («повернувся», «я тут», «на місці») — вимкнути режим «Відійшов»',
    '• /today («розклад», «пари») — уроки на сьогодні 24/7',
    '• /join («посилання», «підключи алгебру») — прямі кнопки входу',
    '• /ai («ші підніми руку і напиши...») — ШІ-агент Meet/Zoom',
    '• /ask («екран», «виріши») — вирішити задачу зі слайда',
    '• /recap («що було», «пропустив») — переказ останніх хвилин',
    '• /say («напиши ...») — надіслати текст у чат (з підтвердженням)',
    '• /hand («підніми/опусти руку») — рука в Meet/Zoom',
    '• /openchat («відкрий чат») — відкрити панель чату',
    '• /summary («конспект») / /week («за тиждень») — конспекти уроків',
    '• /hw («дз», «що задали») — домашка за сьогодні',
    '• /last («субтитри», «що казали») — останні рядки мовлення',
    '• /status («статус уроку», «ти тут») — стан дзвінка',
    '• /pause / /resume — пауза та відновлення розкладу',
    '• /once ГГ:ХХ URL Назва — разовий урок',
    '• /style («стиль чату») — живий стиль, регістр, без крапки',
    '• /leave («вийди») — вийти з уроку',
    '• /code («дай код») — код прив’язки | «дай файл» — встановлення',
    '• /report («баг», «репорт») — баг-репорт із фото (прийде статус!)',
    '• /idea («ідея», «пропозиція») — запропонувати свою ідею',
    '',
    '🔥 Неочевидні фішки MeetMate:',
    '• Команди розуміють звичайний текст українською та російською — без «/» і з «!»',
    '• ПК-мод (у Налаштуваннях): кнопка «🎙 Слухати» на базі Whisper (VAD) — пропускає тишу й працює в Zoom навіть без субтитрів!',
    '• У /style можна увімкнути переклад на обрану мову + людський стиль (з малої літери, без крапки, дрібні описки)',
    '• Під кожним конспектом є кнопки експорту в HTML / MD / TXT',
    '• Імпорт розкладу прямо з Google Calendar (.ics) без пароля',
    '• Панель і Quick-Answer HUD можна перетягувати, змінювати розмір, прозорість, фон і 10 гарячих клавіш (працюють на будь-якій розкладці)',
    '• Коли розробник виправляє твій /report, бот сам надсилає сповіщення!'
  ].join('\n');
}

function getIdeaKeyboard(lang) {
  const ru = lang === 'ru';
  return {
    inline_keyboard: [
      [
        { text: ru ? '✅ Отправить идею' : '✅ Надіслати ідею', callback_data: 'idea_send' },
        { text: ru ? '❌ Отмена' : '❌ Скасувати', callback_data: 'idea_cancel' }
      ]
    ]
  };
}

function getAdminIdeaActionKeyboard(ideaId) {
  return {
    inline_keyboard: [
      [
        { text: `✅ Зроблено (#${ideaId})`, callback_data: `adm_idea_done:${ideaId}` },
        { text: `💬 Відповісти (#${ideaId})`, callback_data: `adm_idea_reply:${ideaId}` }
      ],
      [
        { text: `❌ Відхилено (#${ideaId})`, callback_data: `adm_idea_rej:${ideaId}` }
      ]
    ]
  };
}

async function getIdeasList(env) {
  try {
    const raw = await env.MEETMATE_KV.get('sys:ideas');
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

async function saveIdeasList(env, list) {
  await env.MEETMATE_KV.put('sys:ideas', JSON.stringify((Array.isArray(list) ? list : []).slice(-50)));
}

function buildOpenIdeasView(list) {
  const active = list.filter(x => x && x.status !== 'done' && x.status !== 'rejected').slice(-15).reverse();
  if (!active.length) {
    return {
      text: '💡 Нових ідей поки немає — усі опрацьовано! ✅',
      reply_markup: { inline_keyboard: [[{ text: '⬅️ Назад в адмін-панель', callback_data: 'adm_stats' }]] },
    };
  }
  const lines = ['💡 Ідеї користувачів (натисни, щоб відповісти / змінити статус):', ''];
  const rows = [];
  for (const x of active) {
    const prev = String((x.texts && x.texts[0]) || '(лише фото)').slice(0, 32);
    lines.push(`• #${x.id} ${x.who}: ${prev}`);
    rows.push([{ text: `💡 #${x.id} — ${prev.slice(0, 26)}`, callback_data: `adm_idea_open:${x.id}` }]);
  }
  rows.push([{ text: '⬅️ Назад в адмін-панель', callback_data: 'adm_stats' }]);
  return { text: lines.join('\n'), reply_markup: { inline_keyboard: rows } };
}

async function resolveIdea(env, ideaId, status, replyText = '') {
  const list = await getIdeasList(env);
  const idx = list.findIndex(x => Number(x.id) === Number(ideaId));
  if (idx === -1) return { ok: false, error: `Ідею #${ideaId} не знайдено.` };
  const item = list[idx];
  if (status) item.status = status;
  item.updatedAt = Date.now();
  await saveIdeasList(env, list);

  const prefs = await getUserPrefs(env, item.chatId);
  const ru = prefs.uiLang === 'ru';
  const prevRaw = String((item.texts && item.texts[0]) || '').slice(0, 80);
  const prev = prevRaw ? ` («${prevRaw}»)` : '';

  let msg = '';
  if (status === 'done') {
    msg = ru
      ? `✅ Твою идею #${item.id}${prev} добавили в MeetMate! Обнови скрипт и проверь. Спасибо за крутое предложение!`
      : `✅ Твою ідею #${item.id}${prev} додано в MeetMate! Онови скрипт і перевір. Дякую за круту пропозицію!`;
  } else if (status === 'rejected') {
    msg = ru
      ? `ℹ️ По твоей идее #${item.id}${prev}: пока отклонено (возможно, вернёмся к ней позже). Спасибо, что делишься!`
      : `ℹ️ По твоїй ідеї #${item.id}${prev}: поки відхилено (можливо, повернемося до неї пізніше). Дякую, що ділишся!`;
  } else {
    msg = ru
      ? `💬 Ответ разработчика по твоей идее #${item.id}${prev}:\n\n${replyText}`
      : `💬 Відповідь розробника по твоїй ідеї #${item.id}${prev}:\n\n${replyText}`;
  }
  const sendRes = await tgCall(env, 'sendMessage', { chat_id: item.chatId, text: msg }).catch(() => null);
  return { ok: true, item, notified: Boolean(sendRes && sendRes.ok) };
}

async function deliverIdeaToAdmin(env, chatId, draft) {
  const adminId = String(env.ADMIN_CHAT_ID || '').trim();
  if (!adminId) return { ok: false, error: 'ADMIN_CHAT_ID is not configured' };

  const kyiv = getKyivNow();
  const stamp = `${String(kyiv.getUTCDate()).padStart(2, '0')}.${String(kyiv.getUTCMonth() + 1).padStart(2, '0')}.${kyiv.getUTCFullYear()} ${String(kyiv.getUTCHours()).padStart(2, '0')}:${String(kyiv.getUTCMinutes()).padStart(2, '0')}`;
  const who = [
    draft.username ? `@${draft.username}` : '',
    draft.firstName || '',
  ].filter(Boolean).join(' ') || 'без ніка';

  const texts = Array.isArray(draft.texts) ? draft.texts.filter(Boolean) : [];
  const photos = Array.isArray(draft.photos) ? draft.photos.filter(Boolean) : [];

  let list = [];
  try {
    const raw = await env.MEETMATE_KV.get('sys:ideas');
    if (raw) list = JSON.parse(raw);
    if (!Array.isArray(list)) list = [];
  } catch { list = []; }
  const nextId = list.length ? Math.max(...list.map(x => Number(x?.id) || 0)) + 1 : 1;
  list.push({ id: nextId, chatId: String(chatId), who, texts: texts.slice(0, 10), photoCount: photos.length, createdAt: stamp, status: 'open' });
  await env.MEETMATE_KV.put('sys:ideas', JSON.stringify(list.slice(-50)));

  const lines = [
    `💡 НОВА ІДЕЯ #${nextId} — MeetMate`,
    `Від: ${who} (ID: ${chatId})`,
    `Час (Київ): ${stamp}`,
    `Повідомлень: ${texts.length} | Фото: ${photos.length}`,
  ];
  if (texts.length) {
    lines.push('', 'Опис:', texts.map((t, i) => `${i + 1}. ${t}`).join('\n'));
  }
  const msgRes = await tgCall(env, 'sendMessage', {
    chat_id: adminId,
    text: lines.join('\n').slice(0, 4000),
    reply_markup: getAdminIdeaActionKeyboard(nextId),
  });
  if (!msgRes || !msgRes.ok) return { ok: false };

  if (photos.length === 1) {
    await tgCall(env, 'sendPhoto', { chat_id: adminId, photo: photos[0], caption: `📎 Фото до ідеї #${nextId} від ${who}` }).catch(() => {});
  } else if (photos.length > 1) {
    await tgCall(env, 'sendMediaGroup', {
      chat_id: adminId,
      media: photos.slice(0, 10).map((fid, idx) => ({ type: 'photo', media: fid, ...(idx === 0 ? { caption: `📎 Фото до ідеї #${nextId} від ${who}` } : {}) })),
    }).catch(() => {});
  }
  void recordAnalytics(env, 'ideas');
  return { ok: true, id: nextId, texts: texts.length, photos: photos.length };
}

function getReportKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '✅ Надіслати репорт', callback_data: 'rpt_send' },
        { text: '❌ Скасувати', callback_data: 'rpt_cancel' }
      ]
    ]
  };
}

async function deliverBugReport(env, chatId, draft) {
  const adminId = String(env.ADMIN_CHAT_ID || '').trim();
  if (!adminId) return { ok: false, error: 'ADMIN_CHAT_ID is not configured' };

  const kyiv = getKyivNow();
  const stamp = `${String(kyiv.getUTCDate()).padStart(2, '0')}.${String(kyiv.getUTCMonth() + 1).padStart(2, '0')}.${kyiv.getUTCFullYear()} ${String(kyiv.getUTCHours()).padStart(2, '0')}:${String(kyiv.getUTCMinutes()).padStart(2, '0')}`;
  const who = [
    draft.username ? `@${draft.username}` : '',
    draft.firstName || '',
  ].filter(Boolean).join(' ') || 'без ніка';

  const texts = Array.isArray(draft.texts) ? draft.texts.filter(Boolean) : [];
  const photos = Array.isArray(draft.photos) ? draft.photos.filter(Boolean) : [];

  const list = await getReportsList(env);
  const nextId = list.length ? Math.max(...list.map(x => Number(x?.id) || 0)) + 1 : 1;
  const preview = (texts[0] || '(лише фото)').slice(0, 120);
  list.push({
    id: nextId,
    chatId: String(chatId),
    who,
    preview,
    texts: texts.slice(0, 10),
    photoCount: photos.length,
    createdAt: stamp,
    status: 'open',
  });
  await saveReportsList(env, list);

  const headerLines = [
    `🐞 НОВИЙ БАГ-РЕПОРТ #${nextId} — MeetMate`,
    `Від: ${who} (ID: ${chatId})`,
    `Час (Київ): ${stamp}`,
    `Повідомлень: ${texts.length} | Фото: ${photos.length}`,
  ];
  if (texts.length) {
    headerLines.push('', 'Опис:', texts.map((t, i) => `${i + 1}. ${t}`).join('\n'));
  }

  const msgRes = await tgCall(env, 'sendMessage', {
    chat_id: adminId,
    text: headerLines.join('\n').slice(0, 4000),
    reply_markup: getAdminReportActionKeyboard(nextId),
  });
  if (!msgRes || !msgRes.ok) return { ok: false, error: 'Failed to send report text to admin' };

  if (photos.length === 1) {
    await tgCall(env, 'sendPhoto', {
      chat_id: adminId,
      photo: photos[0],
      caption: `📎 Скріншот до репорту від ${who}`,
    }).catch(() => {});
  } else if (photos.length > 1) {
    for (let i = 0; i < photos.length; i += 10) {
      const chunk = photos.slice(i, i + 10).map((fid, idx) => ({
        type: 'photo',
        media: fid,
        ...(i === 0 && idx === 0 ? { caption: `📎 Скріншоти до репорту від ${who}` } : {}),
      }));
      await tgCall(env, 'sendMediaGroup', {
        chat_id: adminId,
        media: chunk,
      }).catch(() => {});
    }
  }

  void recordAnalytics(env, 'bug_report');
  return { ok: true, id: nextId, texts: texts.length, photos: photos.length };
}

function getServerMainMenuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '📅 Розклад на сьогодні', callback_data: 'srv_today' },
        { text: '🚀 До уроку (посилання)', callback_data: 'srv_join_menu' }
      ],
      [
        { text: '🧠 Вирішити з екрана', callback_data: 'ask_screen' },
        { text: '⏱ Що було щойно', callback_data: 'recap_now' }
      ],
      [
        { text: '✋ Рука', callback_data: 'toggle_hand' },
        { text: '💬 Відкрити чат', callback_data: 'open_chat' }
      ],
      [
        { text: '📚 Конспект', callback_data: 'summary_now' },
        { text: '📝 Д/з', callback_data: 'hw_now' }
      ],
      [
        { text: '🌐 Мова / Язык', callback_data: 'open_lang_menu' },
        { text: '🚪 Вийти з уроку', callback_data: 'leave_call_now' }
      ],
      [
        { text: '🚨 Відійшов', callback_data: 'srv_away' },
        { text: '🟢 Повернувся', callback_data: 'srv_back' }
      ],
      [
        { text: '💡 Ідеї', callback_data: 'srv_idea' },
        { text: '❓ Допомога (/help)', callback_data: 'srv_help' }
      ]
    ]
  };
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/install/meetmate.user.js' && request.method === 'GET') {
      const ghRes = await fetch(RAW_SCRIPT_URL, { headers: { 'Cache-Control': 'no-cache' } }).catch(() => null);
      if (!ghRes || !ghRes.ok) {
        return new Response('// Could not fetch latest MeetMate script from GitHub', {
          status: 502,
          headers: { 'Content-Type': 'text/javascript; charset=utf-8', ...CORS_HEADERS },
        });
      }
      const scriptText = await ghRes.text();
      return new Response(scriptText, {
        status: 200,
        headers: {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=120',
          'Content-Disposition': 'inline; filename="meetmate.user.js"',
          ...CORS_HEADERS,
        },
      });
    }

    if (path === '/health') {
      return json({
        ok: true,
        security: 'hardened',
        providers: {
          gemini: Boolean(env.GEMINI_API_KEY),
          openrouter: Boolean(env.OPENROUTER_API_KEY),
          groq: Boolean(env.GROQ_API_KEY),
        },
      });
    }

    // Telegram Webhook (strict secret verification — fails closed if secret is unset)
    if (path === '/tg/webhook' && request.method === 'POST') {
      if (!env.TG_WEBHOOK_SECRET) {
        return json({ ok: false, error: 'TG_WEBHOOK_SECRET is not configured' }, 500);
      }
      const hdr = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
      if (hdr !== env.TG_WEBHOOK_SECRET) {
        return json({ ok: false, error: 'Unauthorized' }, 403);
      }

      const update = await request.json().catch(() => ({}));
      const msg = update.message;
      const cq = update.callback_query;

      const hasText = msg && typeof msg.text === 'string';
      const hasPhoto = msg && Array.isArray(msg.photo) && msg.photo.length > 0;
      if (msg && msg.chat && (hasText || hasPhoto)) {
        const chatId = String(msg.chat.id);
        const text = hasText ? msg.text.trim() : '';
        const caption = typeof msg.caption === 'string' ? msg.caption.trim() : '';
        if (msg.from) {
          void trackUserActivity(env, chatId, {
            username: msg.from.username || '',
            firstName: msg.from.first_name || '',
          });
        }

        // Bug report mode (/report -> text & photos -> /report to send)
        const reportKey = `report_draft:${chatId}`;
        const normCmd = hasText ? text.toLowerCase().replace(/^\/+/, '').replace(/[!?.…,;:]+$/g, '').trim() : '';
        const isReportCmd = hasText && (
          /^\/(?:report|bug)(?:@[a-z0-9_]+)?(?:\s+([\s\S]+))?$/i.exec(text) ||
          /^(?:репорт|баг[ -]?репорт|баг|помилка|ошибка|сообщить\s+об\s+ошибке|повідомити\s+про\s+помилку|нашел\s+баг|знайшов\s+баг)(?:\s+([\s\S]+))?$/i.exec(text.replace(/[!?.…]+$/g, '').trim())
        );
        const isCancelCmd = hasText && (/^\/(?:cancel|отмена|скасувати)(?:@[a-z0-9_]+)?$/i.test(text) || /^(?:отмена|відміна|скасувати|скасуй|отмени|отменить|стоп\s+репорт)$/i.test(normCmd));
        const isAdminBypass = isAdminChat(env, chatId) && hasText && (/^\/(?:admin|ban|unban|limit|broadcast|reports|fixed|admtest)\b/i.test(text) || /^(?:адмін|админ|адмінка|админка|панель|тест\s+бот[ау]?|проверь\s+бот[ау]?|перевір\s+бот[ау]?|репорти|репорты|список\s+репорт[іо]в|открытые\s+баги|відкриті\s+баги|виправлено|исправлено|пофиксил|пофіксив|бан|разбан|розбан|лимит|ліміт|рассылка|розсилка)\b/i.test(normCmd));

        const isIdeaCmd = hasText && (
          /^\/(?:idea|ideas|suggest|ідея|идея)(?:@[a-z0-9_]+)?(?:\s+([\s\S]+))?$/i.exec(text) ||
          /^(?:ідея|идея|ідеї|идеи|пропозиція|предложение|пожелание|побажання|фіча|фича|хочу\s+фічу|хочу\s+фичу)(?:\s+([\s\S]+))?$/i.exec(text.replace(/[!?.…]+$/g, '').trim())
        );
        const ideaKey = `idea_draft:${chatId}`;
        if (!isAdminBypass && (isIdeaCmd || hasPhoto || isCancelCmd || hasText)) {
          const rawIdea = await env.MEETMATE_KV.get(ideaKey);
          let iDraft = null;
          if (rawIdea) { try { iDraft = JSON.parse(rawIdea); } catch { iDraft = null; } }
          if (isIdeaCmd) {
            const prefs = await getUserPrefs(env, chatId);
            const ru = prefs.uiLang === 'ru';
            const inlineIdea = (isIdeaCmd[1] || '').trim().slice(0, 1500);
            if (iDraft) {
              if (inlineIdea) iDraft.texts.push(inlineIdea);
              if (!iDraft.texts.length && !iDraft.photos.length) {
                await env.MEETMATE_KV.delete(ideaKey);
                await tgCall(env, 'sendMessage', { chat_id: chatId, text: ru ? 'ℹ️ Идея пустая — режим отменён.' : 'ℹ️ Ідея порожня — режим скасовано.' });
                return json({ ok: true });
              }
              const res = await deliverIdeaToAdmin(env, chatId, iDraft);
              await env.MEETMATE_KV.delete(ideaKey);
              await tgCall(env, 'sendMessage', {
                chat_id: chatId,
                text: res.ok
                  ? (ru ? `💡 Спасибо! Идея #${res.id} отправлена разработчику!` : `💡 Дякую! Ідею #${res.id} надіслано розробнику!`)
                  : (ru ? '⚠️ Не удалось отправить идею.' : '⚠️ Не вдалося надіслати ідею.'),
              });
              return json({ ok: true });
            }
            const freshIdea = {
              startedAt: Date.now(),
              username: msg.from?.username || '',
              firstName: msg.from?.first_name || '',
              texts: inlineIdea ? [inlineIdea] : [],
              photos: [],
              lastMediaGroupId: '',
            };
            await env.MEETMATE_KV.put(ideaKey, JSON.stringify(freshIdea), { expirationTtl: REPORT_DRAFT_TTL_SEC });
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: inlineIdea
                ? (ru ? '💡 Режим идеи включён (текст добавлен!). Допиши/пришли фото или нажми кнопку ниже.' : '💡 Режим ідеї увімкнено (текст додано!). Допиши/скинь фото або натисни кнопку нижче.')
                : (ru ? '💡 Расскажи свою идею для MeetMate (можно текстом и со скринами).\nКогда закончишь — напиши /idea ещё раз или нажми кнопку ниже.' : '💡 Розкажи свою ідею для MeetMate (можна текстом і зі скрінами).\nКоли закінчиш — напиши /idea ще раз або натисни кнопку нижче.'),
              reply_markup: getIdeaKeyboard(prefs.uiLang),
            });
            return json({ ok: true });
          }
          if (iDraft) {
            const prefs = await getUserPrefs(env, chatId);
            const ru = prefs.uiLang === 'ru';
            if (isCancelCmd) {
              await env.MEETMATE_KV.delete(ideaKey);
              await tgCall(env, 'sendMessage', { chat_id: chatId, text: ru ? '❌ Отправка идеи отменена.' : '❌ Надсилання ідеї скасовано.' });
              return json({ ok: true });
            }
            iDraft.texts = Array.isArray(iDraft.texts) ? iDraft.texts : [];
            iDraft.photos = Array.isArray(iDraft.photos) ? iDraft.photos : [];
            if (hasPhoto) {
              const best = msg.photo[msg.photo.length - 1];
              if (best?.file_id && iDraft.photos.length < 10) iDraft.photos.push(best.file_id);
              if (caption) iDraft.texts.push(caption.slice(0, 1000));
              await env.MEETMATE_KV.put(ideaKey, JSON.stringify(iDraft), { expirationTtl: REPORT_DRAFT_TTL_SEC });
              await tgCall(env, 'sendMessage', {
                chat_id: chatId,
                text: ru ? `📸 Добавлено фото (текстов: ${iDraft.texts.length}, фото: ${iDraft.photos.length}).` : `📸 Додано фото (текстів: ${iDraft.texts.length}, фото: ${iDraft.photos.length}).`,
                reply_markup: getIdeaKeyboard(prefs.uiLang),
              });
              return json({ ok: true });
            }
            if (hasText) {
              iDraft.texts.push(text.slice(0, 1500));
              await env.MEETMATE_KV.put(ideaKey, JSON.stringify(iDraft), { expirationTtl: REPORT_DRAFT_TTL_SEC });
              await tgCall(env, 'sendMessage', {
                chat_id: chatId,
                text: ru ? `➕ Добавлено (текстов: ${iDraft.texts.length}, фото: ${iDraft.photos.length}).` : `➕ Додано (текстів: ${iDraft.texts.length}, фото: ${iDraft.photos.length}).`,
                reply_markup: getIdeaKeyboard(prefs.uiLang),
              });
              return json({ ok: true });
            }
          }
        }


        if (!isAdminBypass && (isReportCmd || hasPhoto || isCancelCmd || hasText)) {
          const rawDraft = await env.MEETMATE_KV.get(reportKey);
          let draft = null;
          if (rawDraft) {
            try { draft = JSON.parse(rawDraft); } catch { draft = null; }
          }

          if (isReportCmd) {
            const cfg = await getSysConfig(env);
            if (cfg.banned.includes(chatId) && !isAdminChat(env, chatId)) {
              return json({ ok: true });
            }
            const inlineText = (isReportCmd[1] || '').trim().slice(0, 1500);
            if (draft) {
              if (inlineText && draft.texts.length < REPORT_MAX_TEXTS) {
                draft.texts.push(inlineText);
              }
              if ((!draft.texts || !draft.texts.length) && (!draft.photos || !draft.photos.length)) {
                await env.MEETMATE_KV.delete(reportKey);
                await tgCall(env, 'sendMessage', {
                  chat_id: chatId,
                  text: 'ℹ️ Репорт порожній — режим баг-репорту скасовано.',
                });
                return json({ ok: true });
              }
              const allowed = isAdminChat(env, chatId) || await checkRateLimit(env, chatId, 'report', REPORT_MAX_PER_HOUR, 3600);
              if (!allowed) {
                await tgCall(env, 'sendMessage', {
                  chat_id: chatId,
                  text: '⏳ Забагато репортів за годину. Спробуй трохи пізніше.',
                });
                return json({ ok: true });
              }
              const res = await deliverBugReport(env, chatId, draft);
              await env.MEETMATE_KV.delete(reportKey);
              await tgCall(env, 'sendMessage', {
                chat_id: chatId,
                text: res.ok
                  ? `✅ Дякую! Репорт #${res.id} надіслано розробнику (текстів: ${res.texts}, фото: ${res.photos}). Коли виправлю — отримаєш повідомлення!`
                  : '⚠️ Не вдалося надіслати репорт (не налаштовано ADMIN_CHAT_ID).',
              });
              return json({ ok: true });
            }

            const newDraft = {
              startedAt: Date.now(),
              username: msg.from?.username || '',
              firstName: msg.from?.first_name || '',
              texts: inlineText ? [inlineText] : [],
              photos: [],
              lastMediaGroupId: '',
            };
            await env.MEETMATE_KV.put(reportKey, JSON.stringify(newDraft), { expirationTtl: REPORT_DRAFT_TTL_SEC });
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: inlineText
                ? '🐞 Режим баг-репорту увімкнено (текст вже додано!).\nДодай фото/деталі або напиши /report ще раз, щоб відправити.'
                : '🐞 Режим баг-репорту увімкнено!\nНадсилай опис проблеми та/або скріншоти (можна кількома повідомленнями).\n\nКоли закінчиш — напиши /report ще раз або натисни кнопку нижче.',
              reply_markup: getReportKeyboard(),
            });
            return json({ ok: true });
          }

          if (draft) {
            if (isCancelCmd) {
              await env.MEETMATE_KV.delete(reportKey);
              await tgCall(env, 'sendMessage', { chat_id: chatId, text: '❌ Баг-репорт скасовано.' });
              return json({ ok: true });
            }
            draft.texts = Array.isArray(draft.texts) ? draft.texts : [];
            draft.photos = Array.isArray(draft.photos) ? draft.photos : [];
            if (hasPhoto) {
              const bestPhoto = msg.photo[msg.photo.length - 1];
              if (bestPhoto && bestPhoto.file_id && draft.photos.length < REPORT_MAX_PHOTOS) {
                draft.photos.push(bestPhoto.file_id);
              }
              if (caption && draft.texts.length < REPORT_MAX_TEXTS) {
                draft.texts.push(caption.slice(0, 1000));
              }
              const mgId = msg.media_group_id ? String(msg.media_group_id) : '';
              const sameAlbum = mgId && draft.lastMediaGroupId === mgId;
              if (mgId) draft.lastMediaGroupId = mgId;
              await env.MEETMATE_KV.put(reportKey, JSON.stringify(draft), { expirationTtl: REPORT_DRAFT_TTL_SEC });
              if (!sameAlbum) {
                await tgCall(env, 'sendMessage', {
                  chat_id: chatId,
                  text: `📸 Додано фото (всього: текстів ${draft.texts.length}, фото ${draft.photos.length}).\nМожеш надіслати ще або написати /report для відправки.`,
                  reply_markup: getReportKeyboard(),
                });
              }
              return json({ ok: true });
            }
            if (hasText) {
              if (draft.texts.length < REPORT_MAX_TEXTS) {
                draft.texts.push(text.slice(0, 1500));
              }
              await env.MEETMATE_KV.put(reportKey, JSON.stringify(draft), { expirationTtl: REPORT_DRAFT_TTL_SEC });
              await tgCall(env, 'sendMessage', {
                chat_id: chatId,
                text: `➕ Додано текст (всього: текстів ${draft.texts.length}, фото ${draft.photos.length}).\nМожеш надіслати ще або написати /report для відправки.`,
                reply_markup: getReportKeyboard(),
              });
              return json({ ok: true });
            }
          } else if (hasPhoto) {
            return json({ ok: true });
          }
        }


        // Owner-only Admin commands (completely invisible to non-admins)
        if (isAdminChat(env, chatId)) {
          const doc = msg.document;
          if (doc && /meetmate\.user\.js$/i.test(String(doc.file_name || ''))) {
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: '⏳ Перевіряю та публікую meetmate.user.js на GitHub…' });
            try {
              const fileText = await fetchTelegramDocumentText(env, doc.file_id);
              const commitCaption = String(msg.caption || '').trim();
              const pub = await publishScriptToGitHub(env, fileText, commitCaption);
              if (pub.ok) {
                await tgCall(env, 'sendMessage', {
                  chat_id: chatId,
                  text: `✅ Опубліковано MeetMate v${pub.version} на GitHub!\n\n🔗 Коміт: ${pub.commitUrl}\n⚡ Перевстановити в 1 тап:\nhttps://meetmate-relay.illyamozzh.workers.dev/install/meetmate.user.js`,
                  reply_markup: { inline_keyboard: [[{ text: '🚀 Сповістити всіх про обнову', callback_data: 'adm_notify_update' }]] },
                });
              } else {
                await tgCall(env, 'sendMessage', { chat_id: chatId, text: `❌ Не вдалося опублікувати: ${pub.error}` });
              }
            } catch (e) {
              await tgCall(env, 'sendMessage', { chat_id: chatId, text: `❌ Помилка завантаження файлу: ${e.message || e}` });
            }
            return json({ ok: true });
          }
          if (/^\/?(?:publish|push|upload_code)$/i.test(text.trim()) || /^(?:залий\s+код|залей\s+код|загрузи\s+код|завантаж\s+код|опублікуй|опубликуй|пуш|онови\s+гітхаб|обнови\s+гитхаб|залить\s+на\s+гитхаб|залити\s+на\s+гітхаб)$/i.test(normCmd)) {
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: '📤 Кидай файл meetmate.user.js сюди прямо в чат (підпис до файлу стане текстом коміту). Сам перевірю і запушу на GitHub.',
            });
            return json({ ok: true });
          }
          const bcPendingKey = `adm_broadcast_pending:${chatId}`;
          const isBcPending = await env.MEETMATE_KV.get(bcPendingKey);
          if (isBcPending && hasText && !/^\/(?:admin|ban|unban|limit|broadcast|reports|fixed|admtest|ideas)\b/i.test(text)) {
            if (isCancelCmd) {
              await env.MEETMATE_KV.delete(bcPendingKey);
              await tgCall(env, 'sendMessage', { chat_id: chatId, text: '❌ Розсилку скасовано.' });
              return json({ ok: true });
            }
            await env.MEETMATE_KV.delete(bcPendingKey);
            const r = await broadcastToAllUsers(env, `📢 MeetMate:\n${text.slice(0, 1500)}`);
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: `📨 Надіслано: ${r.sent} | помилок: ${r.failed}.` });
            return json({ ok: true });
          }
          if (/^(?:написати\s+всім|написать\s+всем|розсилка|рассылка)$/i.test(normCmd)) {
            await env.MEETMATE_KV.put(bcPendingKey, '1', { expirationTtl: 900 });
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: '📢 Напиши повідомлення для ВСІХ користувачів одним текстом (або /cancel для скасування):' });
            return json({ ok: true });
          }
          if (/^(?:обнова|оновлення|сповістити\s+про\s+обнову|уведомить\s+об\s+обнове|разослать\s+обнову|розіслати\s+обнову)$/i.test(normCmd)) {
            const res = await checkAndNotifyNewVersion(env, true);
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: res.ok
                ? `🚀 Розіслано сповіщення про v${res.version} (було ${res.prev})! Надіслано: ${res.sent} | помилок: ${res.failed}.`
                : `⚠️ ${res.error}`,
            });
            return json({ ok: true });
          }
          const replyKey = `adm_idea_reply_target:${chatId}`;
          const pendingIdeaId = await env.MEETMATE_KV.get(replyKey);
          if (pendingIdeaId && hasText && !/^\/(?:admin|ban|unban|limit|broadcast|reports|fixed|admtest|ideas)\b/i.test(text)) {
            if (isCancelCmd) {
              await env.MEETMATE_KV.delete(replyKey);
              await tgCall(env, 'sendMessage', { chat_id: chatId, text: '❌ Відповідь на ідею скасовано.' });
              return json({ ok: true });
            }
            const res = await resolveIdea(env, Number(pendingIdeaId), null, text.slice(0, 1500));
            await env.MEETMATE_KV.delete(replyKey);
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: res.ok
                ? `✉️ Відповідь по ідеї #${pendingIdeaId} надіслано автору (${res.notified ? 'OK' : 'помилка доставки'}).`
                : `⚠️ ${res.error}`,
            });
            return json({ ok: true });
          }
          if (/^\/ideas(?:\s|$)/i.test(text) || /^(?:список\s+ідей|список\s+идей|нові\s+ідеї|новые\s+идеи|усі\s+ідеї|все\s+идеи)$/i.test(normCmd)) {
            const view = buildOpenIdeasView(await getIdeasList(env));
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: view.text, reply_markup: view.reply_markup });
            return json({ ok: true });
          }
          const ideaReplyM = /^(?:\/replyidea|відповісти|ответить)\s+#?(\d+)\s+([\s\S]+)$/i.exec(text);
          if (ideaReplyM) {
            const res = await resolveIdea(env, Number(ideaReplyM[1]), null, ideaReplyM[2].trim().slice(0, 1500));
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: res.ok ? `✉️ Відповідь по ідеї #${ideaReplyM[1]} надіслано (${res.notified ? 'OK' : 'помилка'}).` : `⚠️ ${res.error}`,
            });
            return json({ ok: true });
          }
          if (/(?:^\/admin(?:\s|$)|^(?:адмін|админ|адмінка|админка|панель|адмін\s+панель|админ\s+панель|статус\s+сервер[ау]?))/i.test(normCmd || text) && !/^(?:\/?(?:ban|unban|limit|broadcast|reports|fixed|admtest)|бан|разбан|розбан|лимит|ліміт|рассылка|розсилка|виправлено|исправлено|пофиксил|пофіксив)/i.test(text)) {
            const cfg = await getSysConfig(env);
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: await buildAdminStatsText(env),
              reply_markup: getAdminKeyboard(cfg),
            });
            return json({ ok: true });
          }
          const banM = /^(?:\/ban|бан|забанить|забанити)\s+(-?\d+)$/i.exec(text);
          if (banM) {
            const cfg = await getSysConfig(env);
            const targetId = banM[1];
            if (!cfg.banned.includes(targetId) && targetId !== String(env.ADMIN_CHAT_ID)) cfg.banned.push(targetId);
            await saveSysConfig(env, cfg);
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: `🚫 Забанено chatId: ${targetId}` });
            return json({ ok: true });
          }
          const unbanM = /^(?:\/unban|разбан|розбан|разбанить|розбанити)\s+(-?\d+)$/i.exec(text);
          if (unbanM) {
            const cfg = await getSysConfig(env);
            cfg.banned = cfg.banned.filter(id => id !== unbanM[1]);
            await saveSysConfig(env, cfg);
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: `✅ Розбанено chatId: ${unbanM[1]}` });
            return json({ ok: true });
          }
          const limM = /^(?:\/limit|лимит|ліміт)\s+(\d{1,4})$/i.exec(text);
          if (limM) {
            const cfg = await getSysConfig(env);
            cfg.maxUsers = Math.max(1, Number(limM[1]));
            await saveSysConfig(env, cfg);
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: `👥 Ліміт учасників встановлено: ${cfg.maxUsers}` });
            return json({ ok: true });
          }
          const bcM = /^(?:\/broadcast|рассылка|розсилка)\s+([\s\S]+)$/i.exec(text);
          if (bcM) {
            const users = await getUsersMap(env);
            const note = bcM[1].trim().slice(0, 1000);
            let sent = 0;
            for (const uid of Object.keys(users)) {
              const r = await tgCall(env, 'sendMessage', { chat_id: uid, text: `📢 MeetMate:\n${note}` }).catch(() => null);
              if (r && r.ok) sent++;
            }
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: `📨 Надіслано ${sent} учасникам.` });
            return json({ ok: true });
          }
          if (/^\/admtest(?:\s|$)/i.test(text) || /^(?:тест\s+бот[ау]?|проверь\s+бот[ау]?|перевір\s+бот[ау]?)$/i.test(normCmd)) {
            const reportTxt = await runAdminBotSelfTest(env, chatId);
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: reportTxt, reply_markup: getAdminKeyboard(await getSysConfig(env)) });
            return json({ ok: true });
          }
          if (/^\/(?:reports|репорти|репорты)(?:\s|$)/i.test(text) || /^(?:репорти|репорты|список\s+репорт[іо]в|открытые\s+баги|відкриті\s+баги)$/i.test(normCmd)) {
            const view = buildOpenReportsView(await getReportsList(env));
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: view.text, reply_markup: view.reply_markup });
            return json({ ok: true });
          }
          const fixM = /^(?:\/fixed|виправлено|исправлено|пофиксил|пофіксив|готово)\s+#?(\d+)(?:\s+([\s\S]+))?$/i.exec(text);
          if (fixM) {
            const rId = Number(fixM[1]);
            const note = (fixM[2] || '').trim().slice(0, 600);
            const res = await resolveBugReport(env, rId, 'fixed', note);
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: res.ok
                ? `✅ Репорт #${rId} позначено як ВИПРАВЛЕНИЙ. Сповіщення користувачу: ${res.notified ? 'надіслано' : 'не вдалося'}.`
                : `⚠️ ${res.error}`,
            });
            return json({ ok: true });
          }
        }

        if (/^\/start(?:\s|$)/i.test(text) || /^(?:старт|начать|почати|запуск|перезапуск|перезапустить|онбординг|онбордінг|змінити\s+мову|сменить\s+язык|вибір\s+мови|выбор\s+языка|пристрій|устройство)$/i.test(normCmd)) {
          const cfg = await getSysConfig(env);
          if (cfg.banned.includes(chatId)) return json({ ok: true });
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: '👋 Привіт! / Привет!\nОбери мову бота / Выбери язык бота:',
            reply_markup: {
              inline_keyboard: [[
                { text: '🇺🇦 Українська', callback_data: 'ob_lang:uk' },
                { text: '🇷🇺 Русский', callback_data: 'ob_lang:ru' }
              ]]
            }
          });
          return json({ ok: true });
        }

        if (/^(?:файл|скинь\s+файл|дай\s+файл|скачать|скачати|установить|встановити|установка|встановлення|скрипт|дай\s+скрипт|скинь\s+скрипт)$/i.test(normCmd)) {
          const prefs = await getUserPrefs(env, chatId);
          const ru = prefs.uiLang === 'ru';
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: ru ? '📦 Установка MeetMate (выбери удобный способ):' : '📦 Встановлення MeetMate (обери зручний спосіб):',
            reply_markup: {
              inline_keyboard: [
                [{ text: ru ? '⚡ Установить в 1 клик' : '⚡ Встановити в 1 клік', url: WORKER_INSTALL_URL }],
                [{ text: ru ? '📄 Скинуть файл скрипта сюда' : '📄 Скинути файл скрипта сюди', callback_data: 'ob_send_file' }],
                [{ text: ru ? '🧩 Поставить Tampermonkey' : '🧩 Поставити Tampermonkey', url: TAMPERMONKEY_URL }],
              ]
            }
          });
          return json({ ok: true });
        }

        if (/^\/(?:style|стиль)(?:\s|$)/i.test(text) || /^(?:стиль|стиль\s+чат[ау]|як\s+писати|как\s+писать|настрой\s+стиль|налаштуй\s+стиль|оформление|оформлення|тон|тон\s+чат[ау]|режим\s+чат[ау])$/i.test(normCmd)) {
          const prefs = await getUserPrefs(env, chatId);
          const ru = prefs.uiLang === 'ru';
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: ru
              ? '🎨 Настройка стиля сообщений в чате (как бот формулирует текст):'
              : '🎨 Налаштування стилю повідомлень у чаті (як бот формулює текст):',
            reply_markup: getChatStyleKeyboard(prefs),
          });
          return json({ ok: true });
        }

        if (/^\/(?:pair|code)(?:\s|$)/i.test(text) || /^(?:код|дай\s+код|нов[ийы]й\s+код|код\s+прив.?язки|прив.?язка|подключить|підключити|привязать|прив.?язати|підключення|подключение)$/i.test(normCmd)) {
          const cfg = await getSysConfig(env);
          if (cfg.banned.includes(chatId)) {
            return json({ ok: true });
          }
          const users = await getUsersMap(env);
          const isNewUser = !users[chatId];
          if (isNewUser && !isAdminChat(env, chatId)) {
            if (!cfg.regOpen) {
              await tgCall(env, 'sendMessage', { chat_id: chatId, text: '🔒 Зараз нові реєстрації тимчасово закриті (закритий тест).' });
              return json({ ok: true });
            }
            if (Object.keys(users).length >= cfg.maxUsers) {
              await tgCall(env, 'sendMessage', { chat_id: chatId, text: '⏳ Досягнуто ліміт тестувальників. Спробуй пізніше.' });
              return json({ ok: true });
            }
          }
          const allowed = await checkRateLimit(env, chatId, 'code', CODE_MAX_PER_CHAT_10MIN, 600);
          if (!allowed) {
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: '⏳ Забагато запитів на код. Спробуй через кілька хвилин.',
            }).catch(() => {});
            return json({ ok: true });
          }
          const code = randomDigits(6);
          const now = Date.now();
          await env.MEETMATE_KV.put(
            `code:${code}`,
            JSON.stringify({ chatId, createdAt: now, expiresAt: now + PAIR_CODE_TTL_SEC * 1000, fails: 0 }),
            { expirationTtl: PAIR_CODE_TTL_SEC }
          );
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text:
              `🔗 Твій код прив’язки MeetMate:\n\n${code}\n\n` +
              `Введи його в браузері (Пульт → ⚙️ Налаштування → «Код прив’язки») і натисни «Підключити».\n` +
              `Код одноразовий і діє 15 хвилин.`,
          });
          return json({ ok: true });
        }

        // 24/7 Server-side /today (morning schedule preview anytime!)
        if (/^\/today(?:\s|$)/i.test(text) || /^(?:розклад|расписание|розклад\s+на\s+сьогодні|расписание\s+на\s+сегодня|які\s+уроки|какие\s+уроки|що\s+сьогодні|что\s+сегодня|уроки|уроки\s+сьогодні|уроки\s+сегодня|уроки\s+на\s+сьогодні|уроки\s+на\s+сегодня|пари|пары|мій\s+графік|мой\s+график|графік|график)$/i.test(normCmd)) {
          const rawSched = await env.MEETMATE_KV.get(`sched:${chatId}`);
          let lessons = [];
          if (rawSched) { try { lessons = JSON.parse(rawSched); } catch {} }
          const kyiv = getKyivNow();
          const isoDay = kyiv.getUTCDay() === 0 ? 7 : kyiv.getUTCDay();
          const todayKey = `${kyiv.getUTCFullYear()}-${String(kyiv.getUTCMonth() + 1).padStart(2, '0')}-${String(kyiv.getUTCDate()).padStart(2, '0')}`;
          const todayHits = findCloudLessons(lessons.filter(l => l.date ? l.date === todayKey : Number(l.day) === isoDay), '');
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: lessons.length ? formatTodayScheduleMessage(lessons) : 'ℹ️ Розклад ще не синхронізовано — відкрий Meet 1 раз після оновлення.',
            ...(todayHits.length ? { reply_markup: buildUrlJoinKeyboard(todayHits) } : {}),
          });
          return json({ ok: true });
        }

        // 24/7 Server-side /menu (works even when Edge/Meet tab is closed!)
        if (/^\/(?:away|afk|відійшов|отошел)(?:@[a-z0-9_]+)?(?:\s|$)/i.test(text) || /^(?:відійшов|відійшла|відійти|отойду|отошёл|отошел|отошла|отойти|я\s+відійшов|я\s+відійшла|я\s+отошёл|я\s+отошел|на\s+хвилину|на\s+хвилинку|на\s+минуту|на\s+минутку|пішов|пошёл|пошел|афк|afk)$/i.test(normCmd)) {
          const prefs = await getUserPrefs(env, chatId);
          const ru = prefs.uiLang === 'ru';
          await enqueueEvent(env, chatId, { type: 'message', text: '/away' });
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: ru
              ? '🚨 Режим «Отошёл» передан в Meet/Zoom:\n• камера и микро выключаются\n• при вызове по имени громко трублю сюда и готовлю черновик в чат (руку сам НЕ поднимаю)\n\nКогда вернёшься — напиши /back или «вернулся».'
              : '🚨 Режим «Відійшов» передано в Meet/Zoom:\n• камера й мікро вимикаються\n• при виклику на ім’я гучно сповіщаю сюди й готую чернетку в чат (руку сам НЕ піднімаю)\n\nКоли повернешся — напиши /back або «повернувся».',
            reply_markup: { inline_keyboard: [[{ text: ru ? '🟢 Вернулся' : '🟢 Повернувся', callback_data: 'srv_back' }]] },
          });
          return json({ ok: true });
        }

        if (/^\/(?:back|повернувся|вернулся)(?:@[a-z0-9_]+)?(?:\s|$)/i.test(text) || /^(?:повернувся|повернулась|вернулся|вернулась|я\s+тут|я\s+повернувся|я\s+вернулся|на\s+місці|на\s+месте|прийшов|пришёл|пришел|бэк|бек|back)$/i.test(normCmd)) {
          const prefs = await getUserPrefs(env, chatId);
          const ru = prefs.uiLang === 'ru';
          await enqueueEvent(env, chatId, { type: 'message', text: '/back' });
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: ru ? '🟢 С возвращением! Режим «Отошёл» выключен.' : '🟢 З поверненням! Режим «Відійшов» вимкнено.',
          });
          return json({ ok: true });
        }

        if (/^\/(?:help|хелп|допомога|помощь)(?:@[a-z0-9_]+)?(?:\s|$)/i.test(text) || /^(?:help|хелп|допомога|помощь|інструкція|инструкция|підказка|подсказка|как\s+пользоваться|як\s+користуватись|можливості|возможности|фішки|фишки|секрети|секреты|що\s+вмієш|що\s+ти\s+вмієш|что\s+умеешь|что\s+ты\s+умеешь)$/i.test(normCmd)) {
          const prefs = await getUserPrefs(env, chatId);
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: buildHelpText(prefs.uiLang),
            reply_markup: getServerMainMenuKeyboard(),
          });
          return json({ ok: true });
        }

        if (/^\/(?:menu|меню)(?:\s|$)/i.test(text) || /^(?:меню|команд[иы]|кнопки|пульт|список\s+команд|що\s+можеш|что\s+можешь)$/i.test(normCmd)) {
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text:
              '🤖 Пульт MeetMate:\n' +
              '• «До уроку» / /join назва — прямі посилання (відкриває Meet одразу!)\n' +
              '• «напиши ...» — в чат Meet (працює у відкритому Meet)\n' +
              '• «конспект» / «тиждень» / «експорт» / «дз» / «що було» / «руку»\n' +
              '• /report — надіслати баг-репорт із текстом та фото',
            reply_markup: getServerMainMenuKeyboard(),
          });
          return json({ ok: true });
        }

        // 24/7 Server-side /join & "подключись/подключить к ..." / "зайди на ..."
        const joinSlash = /^\/(?:join|підключ[а-яіїєґ]*|подключ[а-яіїєґ]*)(?:\s+(.+))?$/i.exec(text);
        const joinNat = /(?:подключи(?:с[ья]|ть)|підключ(?:ис[ья]|ити|іть)|зайди|підєднайс[яь]|присоединис[ья]|открой\s+урок|відкрий\s+урок)\s+(?:к|на|до|в|у)?\s*(?:урок[уа]?\s+)?([\p{L}\p{N}\s]+)$/iu.exec(text);
        const joinShort = /^(?:посилання|ссылки|ссылка|посилання\s+на\s+урок[и]?|ссылка\s+на\s+урок[и]?|до\s+уроку|к\s+уроку|урок|список\s+урок[іо]в)$/i.test(normCmd);
        if (!/^\/(?:ии|ші|ai|агент)\b/i.test(text) && (joinSlash || joinShort || (joinNat && joinNat[1] && !/^(?:чат|меню|админ|адмін|микро|мікро)/i.test(joinNat[1].trim())))) {
          const query = (joinSlash ? (joinSlash[1] || '') : (joinShort ? '' : joinNat[1])).trim();
          const rawSched = await env.MEETMATE_KV.get(`sched:${chatId}`);
          let lessons = [];
          if (rawSched) { try { lessons = JSON.parse(rawSched); } catch {} }
          const hits = findCloudLessons(lessons, query);
          if (!lessons.length) {
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: 'ℹ️ Розклад ще не синхронізовано із сервером. Відкрий вкладку Google Meet 1 раз після оновлення до v1.8.4 — і всі посилання будуть тут 24/7!',
            });
          } else if (hits.length === 1) {
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: `🚀 Знайшов «${hits[0].subject}» — натисни кнопку нижче, щоб одразу перейти в Meet:`,
              reply_markup: buildUrlJoinKeyboard(hits),
            });
          } else if (hits.length > 1) {
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: `🔎 Кілька варіантів для «${query || 'підключення'}» — обери урок (відкриється одразу в Meet):`,
              reply_markup: buildUrlJoinKeyboard(hits),
            });
          } else {
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: `❓ Не знайшов «${query}». Ось усі твої уроки:`,
              reply_markup: buildUrlJoinKeyboard(findCloudLessons(lessons, '')),
            });
          }
          return json({ ok: true });
        }

        await enqueueEvent(env, chatId, { type: 'message', text });
        return json({ ok: true });
      }

      if (cq && cq.message && cq.message.chat) {
        const chatId = String(cq.message.chat.id);
        if (cq.from) {
          void trackUserActivity(env, chatId, {
            username: cq.from.username || '',
            firstName: cq.from.first_name || '',
          });
        }
        const cqData = String(cq.data || '');
        if (cqData === 'rpt_send' || cqData === 'rpt_cancel') {
          const reportKey = `report_draft:${chatId}`;
          const rawDraft = await env.MEETMATE_KV.get(reportKey);
          let draft = null;
          if (rawDraft) { try { draft = JSON.parse(rawDraft); } catch { draft = null; } }
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: cqData === 'rpt_cancel' ? 'Скасовано' : 'Надсилаю…' }).catch(() => {});
          if (cqData === 'rpt_cancel') {
            await env.MEETMATE_KV.delete(reportKey);
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: '❌ Баг-репорт скасовано.' }).catch(() => {});
            return json({ ok: true });
          }
          if (!draft || ((!draft.texts || !draft.texts.length) && (!draft.photos || !draft.photos.length))) {
            await env.MEETMATE_KV.delete(reportKey);
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: 'ℹ️ Репорт порожній або вже надіслано.' }).catch(() => {});
            return json({ ok: true });
          }
          const allowed = isAdminChat(env, chatId) || await checkRateLimit(env, chatId, 'report', REPORT_MAX_PER_HOUR, 3600);
          if (!allowed) {
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: '⏳ Забагато репортів за годину. Спробуй пізніше.' }).catch(() => {});
            return json({ ok: true });
          }
          const res = await deliverBugReport(env, chatId, draft);
          await env.MEETMATE_KV.delete(reportKey);
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: res.ok
              ? `✅ Дякую! Репорт #${res.id} надіслано розробнику (текстів: ${res.texts}, фото: ${res.photos}). Коли виправлю — отримаєш повідомлення!`
              : '⚠️ Не вдалося надіслати репорт (не налаштовано ADMIN_CHAT_ID).',
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData === 'ob_restart') {
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: '👋 Обери мову бота / Выбери язык бота:',
            reply_markup: {
              inline_keyboard: [[
                { text: '🇺🇦 Українська', callback_data: 'ob_lang:uk' },
                { text: '🇷🇺 Русский', callback_data: 'ob_lang:ru' }
              ]]
            }
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData.startsWith('ob_lang:')) {
          const lang = cqData.split(':')[1] === 'ru' ? 'ru' : 'uk';
          const prefs = await getUserPrefs(env, chatId);
          prefs.uiLang = lang;
          await saveUserPrefs(env, chatId, prefs);
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: lang === 'ru'
              ? '💬 На каком языке писать сообщения в чате урока? (даже если ты напишешь мне на другом языке — бот переведёт по-человечески):'
              : '💬 Якою мовою писати повідомлення в чаті уроку? (навіть якщо напишеш мені іншою мовою — бот перекладе по-людськи):',
            reply_markup: {
              inline_keyboard: [[
                { text: '🇺🇦 Українською', callback_data: 'ob_chat:uk' },
                { text: '🇷🇺 На русском', callback_data: 'ob_chat:ru' }
              ]]
            }
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData.startsWith('ob_chat:')) {
          const cLang = cqData.split(':')[1] === 'ru' ? 'ru' : 'uk';
          const prefs = await getUserPrefs(env, chatId);
          prefs.chatLang = cLang;
          await saveUserPrefs(env, chatId, prefs);
          const ru = prefs.uiLang === 'ru';
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: ru ? '📱 С какого устройства ты обычно занимаешься?' : '📱 З якого пристрою ти зазвичай займаєшся?',
            reply_markup: {
              inline_keyboard: [[
                { text: '🤖 Android (Edge)', callback_data: 'ob_dev:android' },
                { text: '💻 Windows (Edge/Chrome)', callback_data: 'ob_dev:windows' }
              ]]
            }
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData.startsWith('ob_dev:')) {
          const dev = cqData.split(':')[1] === 'android' ? 'android' : 'windows';
          const prefs = await getUserPrefs(env, chatId);
          prefs.device = dev;
          await saveUserPrefs(env, chatId, prefs);
          await trackUserActivity(env, chatId, { username: cq.from?.username || '', firstName: cq.from?.first_name || '', registered: true });
          const ru = prefs.uiLang === 'ru';

          const code = randomDigits(6);
          const now = Date.now();
          await env.MEETMATE_KV.put(
            `code:${code}`,
            JSON.stringify({ chatId, createdAt: now, expiresAt: now + PAIR_CODE_TTL_SEC * 1000, fails: 0 }),
            { expirationTtl: PAIR_CODE_TTL_SEC }
          );
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
          const devLabel = dev === 'android'
            ? (ru ? 'Android (браузер Edge)' : 'Android (браузер Edge)')
            : (ru ? 'Windows (Edge / Chrome)' : 'Windows (Edge / Chrome)');
          const msgTxt = ru
            ? `✅ Готово! Профиль: ${devLabel}\n\n` +
              `Установка в 3 простых шага (без поиска файлов на GitHub):\n` +
              `1. Если ещё нет — поставь Tampermonkey (кнопка ниже).\n` +
              `2. Нажми «⚡ Установить в 1 клик» — Tampermonkey сам откроет окно установки.\n` +
              `3. Открой Google Meet (или Zoom) → Пульт → ⚙️ Налаштування → «Код прив’язки» и введи этот код:\n\n` +
              `${code}\n\n` +
              `(Код действует 15 минут. После ввода я сразу пришлю короткую инструкцию!)`
            : `✅ Готово! Профіль: ${devLabel}\n\n` +
              `Встановлення у 3 прості кроки (без пошуку файлів на GitHub):\n` +
              `1. Якщо ще немає — постав Tampermonkey (кнопка нижче).\n` +
              `2. Натисни «⚡ Встановити в 1 клік» — Tampermonkey сам відкриє вікно встановлення.\n` +
              `3. Відкрий Google Meet (або Zoom) → Пульт → ⚙️ Налаштування → «Код прив’язки» і введи цей код:\n\n` +
              `${code}\n\n` +
              `(Код діє 15 хвилин. Після введення я одразу надішлю коротку інструкцію!)`;
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: msgTxt,
            reply_markup: {
              inline_keyboard: [
                [{ text: ru ? '⚡ Установить в 1 клик' : '⚡ Встановити в 1 клік', url: WORKER_INSTALL_URL }],
                [{ text: ru ? '📄 Скинуть файл скрипта сюда' : '📄 Скинути файл скрипта сюди', callback_data: 'ob_send_file' }],
                [{ text: ru ? '🧩 Поставить Tampermonkey' : '🧩 Поставити Tampermonkey', url: TAMPERMONKEY_URL }],
              ]
            }
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData === 'ob_send_file') {
          const prefs = await getUserPrefs(env, chatId);
          const ru = prefs.uiLang === 'ru';
          await tgCall(env, 'answerCallbackQuery', {
            callback_query_id: cq.id,
            text: ru ? 'Загружаю свежий файл…' : 'Завантажую свіжий файл…',
          }).catch(() => {});
          const ghRes = await fetch(RAW_SCRIPT_URL, { headers: { 'Cache-Control': 'no-cache' } }).catch(() => null);
          if (!ghRes || !ghRes.ok) {
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: ru ? '⚠️ Не удалось забрать файл. Попробуй кнопку «Установить в 1 клик».' : '⚠️ Не вдалося забрати файл. Спробуй кнопку «Встановити в 1 клік».',
            }).catch(() => {});
            return json({ ok: true });
          }
          const scriptText = await ghRes.text();
          const form = new FormData();
          form.append('chat_id', String(chatId));
          form.append('document', new Blob([scriptText], { type: 'text/javascript;charset=utf-8' }), 'meetmate.user.js');
          form.append('caption', ru
            ? '📦 Актуальный файл MeetMate. Открой его через Tampermonkey → «Создать новый скрипт» → вставь код и сохрани (или жми «Установить в 1 клик»).'
            : '📦 Актуальний файл MeetMate. Відкрий через Tampermonkey → «Створити новий скрипт» → встав код і збережи (або тисни «Встановити в 1 клік»).'
          );
          await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, {
            method: 'POST',
            body: form,
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData.startsWith('cst_')) {
          const prefs = await getUserPrefs(env, chatId);
          if (cqData === 'cst_mode') {
            prefs.chatStyle.mode = prefs.chatStyle.mode === 'human' ? 'neutral' : (prefs.chatStyle.mode === 'neutral' ? 'formal' : 'human');
          } else if (cqData === 'cst_lower') {
            prefs.chatStyle.lowercase = !prefs.chatStyle.lowercase;
          } else if (cqData === 'cst_noper') {
            prefs.chatStyle.noPeriod = !prefs.chatStyle.noPeriod;
          } else if (cqData === 'cst_casual') {
            prefs.chatStyle.casual = !prefs.chatStyle.casual;
          }
          await saveUserPrefs(env, chatId, prefs);
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
          const ru = prefs.uiLang === 'ru';
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: ru ? '✅ Стиль чата обновлён:' : '✅ Стиль чату оновлено:',
            reply_markup: getChatStyleKeyboard(prefs),
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData === 'srv_away' || cqData === 'srv_back') {
          const isAway = cqData === 'srv_away';
          const prefs = await getUserPrefs(env, chatId);
          const ru = prefs.uiLang === 'ru';
          await enqueueEvent(env, chatId, { type: 'message', text: isAway ? '/away' : '/back' });
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: isAway ? (ru ? 'Отошёл!' : 'Відійшов!') : (ru ? 'С возвращением!' : 'З поверненням!') }).catch(() => {});
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: isAway
              ? (ru ? '🚨 Режим «Отошёл» передан в Meet/Zoom (камера/микро ВЫКЛ, громкий сигнал в TG при вызове). Напиши /back, когда вернёшься.' : '🚨 Режим «Відійшов» передано в Meet/Zoom (камера/мікро ВИМК, гучний сигнал у TG при виклику). Напиши /back, коли повернешся.')
              : (ru ? '🟢 С возвращением! Режим «Отошёл» выключен.' : '🟢 З поверненням! Режим «Відійшов» вимкнено.'),
            ...(isAway ? { reply_markup: { inline_keyboard: [[{ text: ru ? '🟢 Вернулся' : '🟢 Повернувся', callback_data: 'srv_back' }]] } } : {}),
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData === 'srv_help') {
          const prefs = await getUserPrefs(env, chatId);
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: buildHelpText(prefs.uiLang),
            reply_markup: getServerMainMenuKeyboard(),
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData === 'srv_idea') {
          const prefs = await getUserPrefs(env, chatId);
          const ru = prefs.uiLang === 'ru';
          await env.MEETMATE_KV.put(`idea_draft:${chatId}`, JSON.stringify({
            startedAt: Date.now(),
            username: cq.from?.username || '',
            firstName: cq.from?.first_name || '',
            texts: [],
            photos: [],
            lastMediaGroupId: '',
          }), { expirationTtl: REPORT_DRAFT_TTL_SEC });
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: ru
              ? '💡 Расскажи свою идею для MeetMate (текстом или со скриншотами).\nКогда закончишь — напиши /idea ещё раз или нажми кнопку ниже.'
              : '💡 Розкажи свою ідею для MeetMate (текстом або зі скріншотами).\nКоли закінчиш — напиши /idea ще раз або натисни кнопку нижче.',
            reply_markup: getIdeaKeyboard(prefs.uiLang),
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData === 'idea_send' || cqData === 'idea_cancel') {
          const ideaKey = `idea_draft:${chatId}`;
          const prefs = await getUserPrefs(env, chatId);
          const ru = prefs.uiLang === 'ru';
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: cqData === 'idea_cancel' ? 'OK' : '…' }).catch(() => {});
          if (cqData === 'idea_cancel') {
            await env.MEETMATE_KV.delete(ideaKey);
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: ru ? '❌ Отправка идеи отменена.' : '❌ Надсилання ідеї скасовано.' }).catch(() => {});
            return json({ ok: true });
          }
          const raw = await env.MEETMATE_KV.get(ideaKey);
          let iDraft = null;
          if (raw) { try { iDraft = JSON.parse(raw); } catch {} }
          if (!iDraft || (!iDraft.texts?.length && !iDraft.photos?.length)) {
            await env.MEETMATE_KV.delete(ideaKey);
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: ru ? 'ℹ️ Идея пустая.' : 'ℹ️ Ідея порожня.' }).catch(() => {});
            return json({ ok: true });
          }
          const res = await deliverIdeaToAdmin(env, chatId, iDraft);
          await env.MEETMATE_KV.delete(ideaKey);
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: res.ok
              ? (ru ? `💡 Спасибо! Идея #${res.id} отправлена разработчику!` : `💡 Дякую! Ідею #${res.id} надіслано розробнику!`)
              : (ru ? '⚠️ Не удалось отправить идею.' : '⚠️ Не вдалося надіслати ідею.'),
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData === 'srv_today') {
          const rawSched = await env.MEETMATE_KV.get(`sched:${chatId}`);
          let lessons = [];
          if (rawSched) { try { lessons = JSON.parse(rawSched); } catch {} }
          const kyiv = getKyivNow();
          const isoDay = kyiv.getUTCDay() === 0 ? 7 : kyiv.getUTCDay();
          const todayKey = `${kyiv.getUTCFullYear()}-${String(kyiv.getUTCMonth() + 1).padStart(2, '0')}-${String(kyiv.getUTCDate()).padStart(2, '0')}`;
          const todayHits = findCloudLessons(lessons.filter(l => l.date ? l.date === todayKey : Number(l.day) === isoDay), '');
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: lessons.length ? formatTodayScheduleMessage(lessons) : 'ℹ️ Розклад ще не синхронізовано — відкрий Meet 1 раз після оновлення.',
            ...(todayHits.length ? { reply_markup: buildUrlJoinKeyboard(todayHits) } : {}),
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData === 'srv_join_menu') {
          const rawSched = await env.MEETMATE_KV.get(`sched:${chatId}`);
          let lessons = [];
          if (rawSched) { try { lessons = JSON.parse(rawSched); } catch {} }
          const unique = findCloudLessons(lessons, '');
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: unique.length ? '🚀 Обери урок (відкриється одразу в Meet):' : 'ℹ️ Відкрий вкладку Google Meet 1 раз після оновлення до v1.8.4, щоб синхронізувати розклад.',
            ...(unique.length ? { reply_markup: buildUrlJoinKeyboard(unique) } : {}),
          }).catch(() => {});
          return json({ ok: true });
        }
        if (cqData.startsWith('adm_')) {
          if (!isAdminChat(env, chatId)) {
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Немає доступу' }).catch(() => {});
            return json({ ok: true });
          }
          const cfg = await getSysConfig(env);
          let replyTxt = '';
          if (cqData === 'adm_toggle_pause') {
            cfg.paused = !cfg.paused;
            await saveSysConfig(env, cfg);
            replyTxt = cfg.paused ? '⏸ Сервер поставлено на паузу (вас це не блокує).' : '▶️ Сервер знову працює!';
          } else if (cqData === 'adm_toggle_reg') {
            cfg.regOpen = !cfg.regOpen;
            await saveSysConfig(env, cfg);
            replyTxt = cfg.regOpen ? '🔓 Нові реєстрації відкрито.' : '🔒 Нові реєстрації закрито.';
          } else if (cqData === 'adm_flush_cache') {
            modelCooldowns.clear();
            replyTxt = '🔄 Кеш cooldown-моделей скинуто! Конспекти й субтитри НЕ зачеплено.';
          } else if (cqData === 'adm_bans') {
            replyTxt = cfg.banned.length ? '🚫 Чорний список:\n' + cfg.banned.join('\n') : '🚫 Чорний список порожній.';
          } else if (cqData === 'adm_broadcast') {
            await env.MEETMATE_KV.put(`adm_broadcast_pending:${chatId}`, '1', { expirationTtl: 900 });
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Пиши текст' }).catch(() => {});
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: '📢 Напиши повідомлення для ВСІХ користувачів одним текстом (або /cancel для скасування):',
            }).catch(() => {});
            return json({ ok: true });
          } else if (cqData === 'adm_publish_help') {
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: '📤 Автопублікація на GitHub:\nПросто скинь файл meetmate.user.js прямо в цей чат (підпис = текст коміту).\n\nПеревірю ==UserScript== і @version та сам запушу в main.\n\nПотрібен секрет GITHUB_TOKEN у Cloudflare (fine-grained, Contents: Read & Write для репозиторію meetmate).',
            });
          } else if (cqData === 'adm_notify_update') {
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Читаю коміти GitHub…' }).catch(() => {});
            const info = await fetchLatestVersionAndCommits();
            if (!info.ok) {
              replyTxt = `⚠️ ${info.error}`;
            } else {
              const draft = { version: info.version, commits: info.commits, selected: info.commits.length ? [0] : [] };
              await env.MEETMATE_KV.put(`adm_upd_draft:${chatId}`, JSON.stringify(draft), { expirationTtl: 1800 });
              const view = buildUpdatePickerView(draft);
              await tgCall(env, 'sendMessage', { chat_id: chatId, text: view.text, reply_markup: view.reply_markup }).catch(() => {});
              return json({ ok: true });
            }
          } else if (cqData.startsWith('adm_upd_tog:')) {
            const idx = Number(cqData.split(':')[1]);
            const uKey = `adm_upd_draft:${chatId}`;
            const raw = await env.MEETMATE_KV.get(uKey);
            let draft = null;
            if (raw) { try { draft = JSON.parse(raw); } catch {} }
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
            if (!draft) { replyTxt = 'ℹ️ Чернетка застаріла — натисни «Сповістити про обнову» ще раз.'; }
            else {
              const s = new Set(Array.isArray(draft.selected) ? draft.selected : []);
              if (s.has(idx)) s.delete(idx); else s.add(idx);
              draft.selected = [...s].sort((a, b) => a - b);
              await env.MEETMATE_KV.put(uKey, JSON.stringify(draft), { expirationTtl: 1800 });
              const view = buildUpdatePickerView(draft);
              await tgCall(env, 'sendMessage', { chat_id: chatId, text: view.text, reply_markup: view.reply_markup }).catch(() => {});
              return json({ ok: true });
            }
          } else if (cqData === 'adm_upd_send_ai' || cqData === 'adm_upd_send_raw' || cqData === 'adm_upd_cancel') {
            const uKey = `adm_upd_draft:${chatId}`;
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: cqData === 'adm_upd_cancel' ? 'Скасовано' : 'Розсилаю…' }).catch(() => {});
            if (cqData === 'adm_upd_cancel') {
              await env.MEETMATE_KV.delete(uKey);
              replyTxt = '❌ Розсилку оновлення скасовано.';
            } else {
              const raw = await env.MEETMATE_KV.get(uKey);
              let draft = null;
              if (raw) { try { draft = JSON.parse(raw); } catch {} }
              if (!draft) { replyTxt = 'ℹ️ Чернетка застаріла — натисни «Сповістити про обнову» ще раз.'; }
              else {
                const res = await sendUpdateBroadcastWithNotes(env, draft, cqData === 'adm_upd_send_ai');
                await env.MEETMATE_KV.delete(uKey);
                replyTxt = `🚀 Оновлення v${res.version} розіслано! Пунктів: ${res.count} | Надіслано: ${res.sent} | помилок: ${res.failed}.`;
              }
            }
          } else if (cqData === 'adm_ideas') {
            const view = buildOpenIdeasView(await getIdeasList(env));
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: view.text, reply_markup: view.reply_markup }).catch(() => {});
            return json({ ok: true });
          } else if (cqData.startsWith('adm_idea_open:')) {
            const iId = Number(cqData.split(':')[1]);
            const list = await getIdeasList(env);
            const item = list.find(x => Number(x.id) === iId);
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
            if (!item) {
              await tgCall(env, 'sendMessage', { chat_id: chatId, text: `⚠️ Ідею #${iId} не знайдено.` }).catch(() => {});
              return json({ ok: true });
            }
            const detail = [
              `💡 Ідея #${item.id} (${item.status || 'open'})`,
              `Від: ${item.who} (ID: ${item.chatId})`,
              `Час: ${item.createdAt || '—'} | Фото: ${item.photoCount || 0}`,
              '',
              ...(Array.isArray(item.texts) && item.texts.length ? item.texts.map((t, i) => `${i + 1}. ${t}`) : ['(лише фото)']),
            ].join('\n').slice(0, 3900);
            await tgCall(env, 'sendMessage', { chat_id: chatId, text: detail, reply_markup: getAdminIdeaActionKeyboard(item.id) }).catch(() => {});
            return json({ ok: true });
          } else if (cqData.startsWith('adm_idea_reply:')) {
            const iId = Number(cqData.split(':')[1]);
            await env.MEETMATE_KV.put(`adm_idea_reply_target:${chatId}`, String(iId), { expirationTtl: 900 });
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Пиши відповідь' }).catch(() => {});
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: `💬 Напиши відповідь автору ідеї #${iId} одним повідомленням — я передам йому особисто.\nДля скасування напиши /cancel.`,
            }).catch(() => {});
            return json({ ok: true });
          } else if (/^adm_idea_(done|rej):\d+$/.test(cqData)) {
            const [act, idStr] = cqData.split(':');
            const iId = Number(idStr);
            const st = act === 'adm_idea_done' ? 'done' : 'rejected';
            const res = await resolveIdea(env, iId, st);
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: res.ok ? 'Оновлено!' : 'Не знайдено' }).catch(() => {});
            replyTxt = res.ok
              ? `✅ Ідея #${iId} → ${st === 'done' ? 'ЗРОБЛЕНО' : 'ВІДХИЛЕНО'}. Сповіщення автору: ${res.notified ? 'надіслано ✉️' : 'помилка ⚠️'}.`
              : `⚠️ ${res.error}`;
          } else if (cqData === 'adm_reports') {
            const view = buildOpenReportsView(await getReportsList(env));
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: view.text,
              reply_markup: view.reply_markup,
            }).catch(() => {});
            return json({ ok: true });
          } else if (cqData.startsWith('adm_rpt_open:')) {
            const rId = Number(cqData.split(':')[1]);
            const list = await getReportsList(env);
            const r = list.find(x => Number(x.id) === rId);
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
            if (!r) {
              await tgCall(env, 'sendMessage', { chat_id: chatId, text: `⚠️ Репорт #${rId} не знайдено.` }).catch(() => {});
              return json({ ok: true });
            }
            const detail = [
              `🐞 Баг-репорт #${r.id} (${r.status})`,
              `Від: ${r.who} (ID: ${r.chatId})`,
              `Час: ${r.createdAt || '—'} | Фото: ${r.photoCount || 0}`,
              '',
              ...(Array.isArray(r.texts) && r.texts.length ? r.texts.map((t, i) => `${i + 1}. ${t}`) : [r.preview || '(без тексту)']),
              '',
              `З коментарем: /fixed ${r.id} твій текст`,
            ].join('\n').slice(0, 3900);
            await tgCall(env, 'sendMessage', {
              chat_id: chatId,
              text: detail,
              reply_markup: getAdminReportActionKeyboard(r.id),
            }).catch(() => {});
            return json({ ok: true });
          } else if (/^adm_rpt_(fix|wip|rej):\d+$/.test(cqData)) {
            const [act, idStr] = cqData.split(':');
            const rId = Number(idStr);
            const st = act === 'adm_rpt_fix' ? 'fixed' : (act === 'adm_rpt_wip' ? 'wip' : 'rejected');
            const res = await resolveBugReport(env, rId, st);
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: res.ok ? 'Оновлено!' : 'Не знайдено' }).catch(() => {});
            const label = st === 'fixed' ? 'ВИПРАВЛЕНИЙ' : (st === 'wip' ? 'В РОБОТІ' : 'ВІДХИЛЕНИЙ');
            replyTxt = res.ok
              ? `✅ Репорт #${rId} → ${label}. Сповіщення користувачу: ${res.notified ? 'надіслано ✉️' : 'помилка відправки ⚠️'}.`
              : `⚠️ ${res.error}`;
          } else if (cqData === 'adm_selftest') {
            await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'Тестую…' }).catch(() => {});
            replyTxt = await runAdminBotSelfTest(env, chatId);
          } else if (cqData === 'adm_analytics') {
            replyTxt = await buildAnalyticsText(env);
          } else if (cqData === 'adm_sync_cmds') {
            const defRes = await tgCall(env, 'setMyCommands', {
              commands: PUBLIC_BOT_COMMANDS,
              scope: { type: 'default' },
            }).catch(() => null);
            const privRes = await tgCall(env, 'setMyCommands', {
              commands: PUBLIC_BOT_COMMANDS,
              scope: { type: 'all_private_chats' },
            }).catch(() => null);
            if (defRes && defRes.ok && privRes && privRes.ok) {
              replyTxt = `✅ Меню команд оновлено для ВСІХ користувачів (${PUBLIC_BOT_COMMANDS.length} команд)!\nПерезайди в чат бота, щоб Telegram підтягнув список.`;
            } else {
              const err = defRes?.description || privRes?.description || 'невідома помилка';
              replyTxt = `⚠️ Не вдалося оновити меню команд: ${err}`;
            }
          } else if (cqData === 'adm_users') {
            const users = await getUsersMap(env);
            let actN = 0, regN = 0, botN = 0;
            const lines = Object.entries(users).slice(0, 40).map(([id, u]) => {
              const mins = Math.round((Date.now() - Number(u?.lastSeen || 0)) / 60000);
              const handle = u?.username ? `@${u.username}` : '';
              const name = u?.firstName || '';
              const who = [handle, name].filter(Boolean).join(' ') || 'без ніка';
              let statusBadge = '⚪ Тільки бот';
              if (u?.activated) { statusBadge = '🟢 Активовано'; actN++; }
              else if (u?.registered) { statusBadge = '🟡 Зареєстровано'; regN++; }
              else { botN++; }
              return `• ${who} — ${id} (${mins} хв тому)\n  └ ${statusBadge}`;
            });
            replyTxt = lines.length
              ? `👥 Учасники (🟢 Активовано: ${actN} | 🟡 Зареєстровано: ${regN} | ⚪ Тільки бот: ${botN}):\n\n` + lines.join('\n')
              : 'Поки нікого немає.';
          }
          await tgCall(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: 'OK' }).catch(() => {});
          await tgCall(env, 'sendMessage', {
            chat_id: chatId,
            text: replyTxt || (await buildAdminStatsText(env)),
            reply_markup: getAdminKeyboard(cfg),
          }).catch(() => {});
          return json({ ok: true });
        }
        await enqueueEvent(env, chatId, {
          type: 'callback_query',
          id: cq.id,
          data: cq.data || '',
          message_id: cq.message.message_id || 0,
        });
        await tgCall(env, 'answerCallbackQuery', {
          callback_query_id: cq.id,
          text: 'Прийнято…',
        }).catch(() => {});
        return json({ ok: true });
      }

      return json({ ok: true });
    }

    // Exchange 6-digit pairing code for scoped expiring token (rate-limited by IP + per-code lockout)
    if (path === '/api/pair' && request.method === 'POST') {
      const ip = getClientIp(request);
      const ipAllowed = await checkRateLimit(env, ip, 'pair_ip', PAIR_MAX_TRIES_PER_IP_MIN, 60);
      if (!ipAllowed) {
        return json({ ok: false, error: 'Забагато спроб. Спробуй через хвилину.' }, 429);
      }

      const body = await request.json().catch(() => ({}));
      const code = String(body.code || '').trim();
      if (!/^\d{6}$/.test(code)) {
        return json({ ok: false, error: 'Код має містити рівно 6 цифр' }, 400);
      }

      const failKey = `codefail:${code}`;
      const raw = await env.MEETMATE_KV.get(`code:${code}`);
      if (!raw) {
        return json({ ok: false, error: 'Код не знайдено або він прострочений' }, 404);
      }

      let codeData = null;
      try { codeData = JSON.parse(raw); } catch { codeData = null; }
      if (!codeData || !codeData.chatId || (codeData.expiresAt && Date.now() > Number(codeData.expiresAt))) {
        await env.MEETMATE_KV.delete(`code:${code}`);
        return json({ ok: false, error: 'Код недійсний або прострочений' }, 404);
      }

      const fails = Number((await env.MEETMATE_KV.get(failKey)) || '0');
      if (fails >= PAIR_MAX_FAILS_PER_CODE) {
        await env.MEETMATE_KV.delete(`code:${code}`);
        return json({ ok: false, error: 'Забагато невдалих спроб — згенеруй новий код /code' }, 429);
      }

      // Immediately consume code (one-time use)
      await env.MEETMATE_KV.delete(`code:${code}`);
      await env.MEETMATE_KV.delete(failKey);

      const now = Date.now();
      const expiresAt = now + SESSION_TTL_SEC * 1000;
      const token = randomToken();
      await env.MEETMATE_KV.put(
        `tok:${token}`,
        JSON.stringify({ chatId: String(codeData.chatId), createdAt: now, expiresAt }),
        { expirationTtl: SESSION_TTL_SEC }
      );

      await trackUserActivity(env, codeData.chatId, { registered: true, activated: true });
      const pairPrefs = await getUserPrefs(env, codeData.chatId);
      await tgCall(env, 'sendMessage', {
        chat_id: codeData.chatId,
        text: buildPostPairGuide(pairPrefs.uiLang),
        reply_markup: getServerMainMenuKeyboard(),
      }).catch(() => {});

      return json({ ok: true, token, expiresAt });
    }

    // Authenticated endpoints
    const session = await getAuthSession(request, env);
    if (!session) {
      return json({ ok: false, error: 'Invalid or missing X-MeetMate-Token' }, 401);
    }

    const sysCfg = await getSysConfig(env);
    const callerIsAdmin = isAdminChat(env, session.chatId);
    if (!callerIsAdmin && sysCfg.banned.includes(session.chatId)) {
      return json({ ok: false, error: 'Access revoked' }, 403);
    }
    void trackUserActivity(env, session.chatId, { activated: true });

    if (path === '/api/getPrefs' && request.method === 'POST') {
      const prefs = await getUserPrefs(env, session.chatId);
      return json({ ok: true, prefs });
    }

    if (path === '/api/revoke' && request.method === 'POST') {
      await env.MEETMATE_KV.delete(`tok:${session.token}`);
      return json({ ok: true, revoked: true });
    }

    if (path === '/api/syncSchedule' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const rawList = Array.isArray(body.lessons) ? body.lessons.slice(0, 80) : [];
      const clean = [];
      for (const it of rawList) {
        if (!it || typeof it.url !== 'string') continue;
        if (!/^https:\/\/meet\.google\.com\/[a-z0-9-]+/i.test(it.url.trim())) continue;
        clean.push({
          subject: String(it.subject || 'Урок').trim().slice(0, 60),
          url: it.url.trim().slice(0, 140),
          day: Number.isInteger(Number(it.day)) ? Number(it.day) : 0,
          start: String(it.start || '').slice(0, 5),
          end: String(it.end || '').slice(0, 5),
          week: (it.week === 'A' || it.week === 'B') ? it.week : 'ALL',
          date: /^\d{4}-\d{2}-\d{2}$/.test(String(it.date || '')) ? String(it.date) : '',
        });
      }
      await env.MEETMATE_KV.put(`sched:${session.chatId}`, JSON.stringify(clean), { expirationTtl: 90 * 86400 });
      return json({ ok: true, count: clean.length });
    }

    if (path === '/api/send' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const text = String(body.text || '').slice(0, 3900);
      if (!text) return json({ ok: false, error: 'Empty text' }, 400);
      const safeExtra = sanitizeTelegramExtra(body.extra);
      const res = await tgCall(env, 'sendMessage', {
        ...safeExtra,
        chat_id: session.chatId,
        text,
      });
      void recordAnalytics(env, 'tg_send');
      return json({ ok: Boolean(res.ok), result: res.result || null });
    }

    if (path === '/api/sendPhoto' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const base64 = typeof body.base64 === 'string' ? body.base64 : '';
      if (!base64) return json({ ok: false, error: 'Missing base64' }, 400);
      if (base64.length > MAX_PHOTO_BASE64_CHARS) {
        return json({ ok: false, error: 'Photo exceeds max allowed size (~4 MB)' }, 413);
      }
      const mimeType = String(body.mimeType || 'image/jpeg').toLowerCase();
      if (!ALLOWED_IMAGE_MIMES.has(mimeType)) {
        return json({ ok: false, error: 'Unsupported image MIME type' }, 415);
      }
      void recordAnalytics(env, 'tg_photo');
      const res = await tgSendPhoto(env, session.chatId, base64, mimeType, body.caption || '');
      return json({ ok: Boolean(res.ok) });
    }

    if (path === '/api/sendDocument' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const content = typeof body.content === 'string' ? body.content : '';
      if (!content) return json({ ok: false, error: 'Empty document' }, 400);
      if (content.length > 1_000_000) return json({ ok: false, error: 'Document too large (max 1 MB)' }, 413);
      const rawName = String(body.filename || 'meetmate_notes.txt').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
      const safeName = /\.(html|md|txt)$/i.test(rawName) ? rawName : `${rawName}.txt`;
      const mimeType = safeName.endsWith('.html') ? 'text/html;charset=utf-8' : (safeName.endsWith('.md') ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8');
      const blob = new Blob([content], { type: mimeType });
      const form = new FormData();
      form.append('chat_id', String(session.chatId));
      form.append('document', blob, safeName);
      if (body.caption) form.append('caption', String(body.caption).slice(0, 1000));
      const tgRes = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, {
        method: 'POST',
        body: form,
      });
      const tgData = await tgRes.json().catch(() => ({}));
      void recordAnalytics(env, 'tg_doc');
      return json({ ok: Boolean(tgData.ok) });
    }

    if (path === '/api/poll' && request.method === 'POST') {
      const key = `q:${session.chatId}`;
      const raw = await env.MEETMATE_KV.get(key);
      if (!raw) return json({ ok: true, events: [] });
      await env.MEETMATE_KV.delete(key);
      let events = [];
      try { events = JSON.parse(raw); } catch { events = []; }
      return json({ ok: true, events: Array.isArray(events) ? events : [] });
    }

    if (path === '/api/transcribe' && request.method === 'POST') {
      if (sysCfg.paused && !callerIsAdmin) {
        return json({ ok: false, error: 'Сервер тимчасово на паузі' }, 503);
      }
      void bumpDailyStat(env, 'stt');
      void recordAnalytics(env, 'stt');
      const allowed = await checkRateLimit(env, session.chatId, 'stt', 24, 60);
      if (!allowed) return json({ ok: false, error: 'Rate limit exceeded (24/min)' }, 429);
      if (!env.GROQ_API_KEY) return json({ ok: false, error: 'GROQ_API_KEY not configured' }, 500);

      const form = await request.formData().catch(() => null);
      const audio = form ? form.get('file') : null;
      if (!audio || typeof audio === 'string') {
        return json({ ok: false, error: 'Missing audio file' }, 400);
      }
      if (audio.size > MAX_AUDIO_BYTES) {
        return json({ ok: false, error: 'Audio file exceeds max size (10 MB)' }, 413);
      }
      const audioMime = String(audio.type || '').split(';')[0].trim().toLowerCase();
      if (!ALLOWED_AUDIO_MIMES.has(audioMime)) {
        return json({ ok: false, error: `Unsupported audio MIME type: ${audioMime}` }, 415);
      }

      const groqForm = new FormData();
      groqForm.append('file', audio, audio.name || 'chunk.webm');
      groqForm.append('model', 'whisper-large-v3-turbo');
      groqForm.append('language', String(form.get('language') || 'uk'));
      groqForm.append('response_format', 'json');
      groqForm.append('temperature', '0');

      const promptHint = String(form.get('prompt') || '').slice(0, 400);
      if (promptHint) groqForm.append('prompt', promptHint);

      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 12000);
      try {
        const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${env.GROQ_API_KEY}` },
          body: groqForm,
          signal: ac.signal,
        });
        if (!res.ok) {
          const errTxt = await res.text().catch(() => '');
          return json({ ok: false, error: `Groq Whisper HTTP ${res.status}: ${errTxt.slice(0, 140)}` }, 502);
        }
        const data = await res.json();
        return json({ ok: true, text: String(data.text || '').trim(), provider: 'groq-whisper-v3-turbo' });
      } catch (err) {
        return json({ ok: false, error: String(err.message || err) }, 502);
      } finally {
        clearTimeout(timer);
      }
    }

    if (path === '/api/ai' && request.method === 'POST') {
      if (sysCfg.paused && !callerIsAdmin) {
        return json({ ok: false, error: 'Сервер тимчасово на паузі' }, 503);
      }
      void bumpDailyStat(env, 'ai');
      const allowed = await checkRateLimit(env, session.chatId, 'ai', 12, 60);
      if (!allowed) return json({ ok: false, error: 'Rate limit exceeded (12/min)' }, 429);

      const body = await request.json().catch(() => ({}));
      const prompt = String(body.prompt || '').slice(0, 24000);
      if (!prompt) return json({ ok: false, error: 'Empty prompt' }, 400);

      const rawImages = Array.isArray(body.images) ? body.images.slice(0, 6) : [];
      const images = [];
      let totalImgChars = 0;
      for (const img of rawImages) {
        if (!img || typeof img.base64 !== 'string' || !img.base64) continue;
        if (img.base64.length > MAX_AI_IMAGE_BASE64_CHARS) {
          return json({ ok: false, error: 'Image exceeds max allowed size (~2 MB per image)' }, 413);
        }
        const mime = String(img.mimeType || 'image/jpeg').toLowerCase();
        if (!ALLOWED_IMAGE_MIMES.has(mime)) {
          return json({ ok: false, error: 'Unsupported image MIME type' }, 415);
        }
        totalImgChars += img.base64.length;
        if (totalImgChars > MAX_AI_TOTAL_BASE64_CHARS) {
          return json({ ok: false, error: 'Total images payload exceeds max size' }, 413);
        }
        images.push({ base64: img.base64, mimeType: mime });
      }

      const options = body.options && typeof body.options === 'object' ? body.options : {};
      let lastErr = 'No AI provider configured';
      const isFast = Boolean(options.fast);
      const tStart = Date.now();
      const skipped = [];

      if (isFast && images.length === 0 && env.GROQ_API_KEY && !isCooling('groq')) {
        try {
          const text = await callOpenAiCompat(
            'https://api.groq.com/openai/v1/chat/completions',
            env.GROQ_API_KEY,
            'openai/gpt-oss-120b',
            prompt,
            [],
            options,
            false
          );
          const _ms = Date.now() - tStart; void recordAnalytics(env, 'ai_fast', { ms: _ms, fallback: skipped.length > 0 }); return json({ ok: true, text, provider: 'groq-fast', ms: _ms, skipped });
        } catch (err) {
          lastErr = err.message;
          skipped.push(`groq-fast:${String(err.message || 'err').slice(0, 32)}`);
          setCool('groq', 60 * 1000);
        }
      }

      if (env.GEMINI_API_KEY) {
        for (const modelName of GEMINI_MODELS) {
          const cdKey = `gemini:${modelName}`;
          if (isCooling(cdKey)) {
            skipped.push(`${modelName}:cd`);
            continue;
          }
          try {
            const text = await callGemini(env, modelName, prompt, images, options);
            const _ms = Date.now() - tStart; void recordAnalytics(env, isFast ? 'ai_fast' : 'ai_normal', { ms: _ms, fallback: skipped.length > 0 }); return json({ ok: true, text, provider: cdKey, ms: _ms, skipped });
          } catch (err) {
            lastErr = err.message;
            skipped.push(`${modelName}:${String(err.message || 'err').slice(0, 28)}`);
            if (/429|503|abort/i.test(String(err.message || ''))) {
              setCool(cdKey, 180 * 1000);
            } else {
              setCool(cdKey, 45 * 1000);
            }
          }
        }
      }

      if (env.OPENROUTER_API_KEY && !isCooling('openrouter')) {
        try {
          const text = await callOpenAiCompat(
            'https://openrouter.ai/api/v1/chat/completions',
            env.OPENROUTER_API_KEY,
            'openrouter/free',
            prompt,
            images,
            options,
            true
          );
          return json({ ok: true, text, provider: 'openrouter/free', ms: Date.now() - tStart, skipped });
        } catch (err) {
          lastErr = err.message;
          skipped.push(`openrouter:${String(err.message || 'err').slice(0, 28)}`);
          setCool('openrouter', 60 * 1000);
        }
      }

      if (env.GROQ_API_KEY && !isCooling('groq')) {
        try {
          const text = await callOpenAiCompat(
            'https://api.groq.com/openai/v1/chat/completions',
            env.GROQ_API_KEY,
            'openai/gpt-oss-120b',
            prompt,
            [],
            options,
            false
          );
          return json({ ok: true, text, provider: 'groq', ms: Date.now() - tStart, skipped });
        } catch (err) {
          lastErr = err.message;
          skipped.push(`groq:${String(err.message || 'err').slice(0, 28)}`);
          setCool('groq', 60 * 1000);
        }
      }

      const _ms = Date.now() - tStart; void recordAnalytics(env, isFast ? 'ai_fast' : 'ai_normal', { ms: _ms, fallback: skipped.length > 0, error: true }); return json({ ok: false, error: lastErr, ms: _ms, skipped }, 502);
    }

    return json({ ok: false, error: 'Not found' }, 404);
  },

  async scheduled(event, env, ctx) {
    const cron = String(event?.cron || '');
    if (cron.startsWith('0 4')) {
      ctx.waitUntil(notifyAdminIfNewVersion(env));
      return;
    }
    ctx.waitUntil(Promise.all([
      sendMorningDigests(env),
      notifyAdminIfNewVersion(env),
    ]));
  },
};
