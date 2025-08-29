// email-monitor-bot.js
// ——— Perbaikan HTML sanitizer, normalisasi email, pagination inbox, kontrol interval, export data ———

const { Telegraf, Markup } = require('telegraf');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

// === KONFIG ===
// (Saran) pakai ENV: BOT_TOKEN dari process.env.BOT_TOKEN
const BOT_TOKEN = process.env.BOT_TOKEN || '7833437304:AAFxr4MoaThoSWTmGV8zFK115uxmttBrIVw';
const bot = new Telegraf(BOT_TOKEN);

const API_BASE = 'https://api.expressmail.app';
const DATA_FILE = path.join(__dirname, 'emails.json');

// === STATE ===
let createdEmails = [];
let monitoringInterval = null;
let lastCheckTime = null;
let availableDomains = [];
let sentEmails = new Set();
let monitoringIntervalSeconds = 30;
let receivedEmails = [];
let isChecking = false;                  // cegah overlap check
const userStates = new Map();            // state per-user
const emailAddressCache = new Map();     // cache resolve 'to'

// throttling
let lastSaveTime = 0;
let pendingChanges = false;
const SAVE_THROTTLE_MS = 3000;
const DOMAIN_RELOAD_THROTTLE_MS = 60000;
let lastDomainLoadTime = 0;

// === UTIL: TELEGRAM-SAFE HTML ===
const TG_MAX = 4096;
function escapeHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}
function decodeBasicEntities(s) {
  // decode basic entities supaya teks hasil strip HTML kebaca normal
  return String(s)
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}
function htmlToText(htmlish) {
  if (!htmlish) return '';
  let s = String(htmlish);
  // buang script/style
  s = s.replace(/<script[\s\S]*?<\/script>/gi, '');
  s = s.replace(/<style[\s\S]*?<\/style>/gi, '');
  // ganti pemisah paragraf ke newline
  s = s.replace(/<(?:br|hr)\s*\/?>/gi, '\n');
  s = s.replace(/<\/p>/gi, '\n');
  s = s.replace(/<\/div>/gi, '\n');
  // buang semua tag
  s = s.replace(/<[^>]+>/g, '');
  // decode entity dasar
  s = decodeBasicEntities(s);
  // rapikan whitespace
  s = s.replace(/\r/g, '').replace(/\t/g, ' ').replace(/\u00A0/g, ' ');
  s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return s;
}
function linkifyAndEscapeForTelegram(text) {
  // 1) escape semuanya
  let safe = escapeHtml(text);

  // 2) autolink URL (http/https)
  // match URL (tanpa trailing tanda baca umum)
  const urlRe = /https?:\/\/[^\s<>"']+/g;
  safe = safe.replace(urlRe, (url) => {
    const trimmed = url.replace(/[),.;:!?]+$/g, '');
    const domainMatch = trimmed.match(/^https?:\/\/([^\/]+)/i);
    const label = domainMatch ? domainMatch[1].slice(0, 60) : 'link';
    return `<a href="${trimmed}">${escapeHtml(label)}</a>`;
  });

  return safe;
}
function safeEmailBodyToTelegram(content, maxLen = 2000) {
  const plain = htmlToText(content);
  let linked = linkifyAndEscapeForTelegram(plain);
  if (linked.length > maxLen) {
    linked = linked.slice(0, maxLen) + '...\n\n&#128196; Pesan dipotong (terlalu panjang)';
  }
  return linked;
}

// === UTIL: EMAIL NORMALIZATION ===
function extractFirstEmail(str) {
  if (!str) return null;
  // perbaiki @@ ganda dahulu
  let s = String(str).replace(/@{2,}/g, '@');

  // ambil pola first RFC-like email di mana pun (dalam <>, dsb.)
  const re = /([a-zA-Z0-9._%+-]{1,256})@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/;
  const m = s.match(re);
  if (!m) return null;
  const local = m[1];
  const domain = m[2].toLowerCase();
  return `${local}@${domain}`;
}
function normalizeEmail(input) {
  if (!input) return null;

  // object {address|email|name}
  if (typeof input === 'object' && !Array.isArray(input)) {
    return (
      extractFirstEmail(input.address) ||
      extractFirstEmail(input.email) ||
      extractFirstEmail(input.name) ||
      null
    );
  }

  // array → coba satu-satu
  if (Array.isArray(input) && input.length) {
    for (const it of input) {
      const got = typeof it === 'string' ? extractFirstEmail(it) : normalizeEmail(it);
      if (got) return got;
    }
    return null;
  }

  // string biasa
  if (typeof input === 'string') return extractFirstEmail(input);

  return null;
}

function getActualEmailAddress(emailData, createdEmailsList) {
  const key = JSON.stringify(emailData.to ?? '');
  if (emailAddressCache.has(key)) return emailAddressCache.get(key);

  let target =
    normalizeEmail(emailData.to) ||
    // fallback via token mapping
    (emailData.token
      ? (createdEmailsList.find((e) => e.token === emailData.token) || {}).email
      : null) ||
    (createdEmailsList[0] ? createdEmailsList[0].email : null) ||
    null;

  emailAddressCache.set(key, target);
  return target;
}

// === UTIL LAIN ===
function formatEmailField(field) {
  if (!field) return 'Tidak diketahui';
  const norm = normalizeEmail(field);
  if (norm) return norm;
  if (typeof field === 'object') {
    return field.name || field.address || field.email || 'Tidak diketahui';
  }
  if (typeof field === 'string') return field.trim();
  return 'Tidak diketahui';
}
function formatDate(dateString) {
  try {
    const d = new Date(dateString);
    if (isNaN(d)) return dateString || 'Tidak diketahui';
    return d.toLocaleString('id-ID', { year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch { return dateString || 'Tidak diketahui'; }
}
function formatDateOnly(dateString) {
  try {
    const d = new Date(dateString);
    if (isNaN(d)) return dateString || 'Tidak diketahui';
    return d.toLocaleDateString('id-ID', { year: 'numeric', month: 'long', day: 'numeric' });
  } catch { return dateString || 'Tidak diketahui'; }
}
function calculateExpiryDate(createdDate) {
  const created = new Date(createdDate);
  const expiry = new Date(created);
  expiry.setDate(expiry.getDate() + 30);
  return expiry;
}
function getRemainingDays(expiryDate) {
  const now = new Date();
  const expiry = new Date(expiryDate);
  const diff = expiry - now;
  return Math.ceil(diff / (1000 * 60 * 60 * 24));
}
function generateEmailId(emailData) {
  const to = getActualEmailAddress(emailData, createdEmails) || 'unknown';
  const from = normalizeEmail(emailData.from) || formatEmailField(emailData.from);
  const subject = (emailData.subject || '').slice(0, 200);
  const date = emailData.date || '';
  const raw = `${to}|${from}|${subject}|${date}`;
  return raw.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 120);
}

// === DATA ===
function loadData() {
  try {
    if (fs.existsSync(DATA_FILE)) {
      const data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      createdEmails = data.emails || [];
      lastCheckTime = data.lastCheckTime ? new Date(data.lastCheckTime) : null;
      sentEmails = new Set(data.sentEmails || []);
      receivedEmails = data.receivedEmails || [];
      monitoringIntervalSeconds = data.monitoringIntervalSeconds || 30;
      console.log(`📂 Data dimuat: ${createdEmails.length} email, ${receivedEmails.length} inbox`);
    } else {
      saveDataNow();
      console.log('📂 File data baru dibuat');
    }
  } catch (e) {
    console.error('❌ Error loading data:', e);
    createdEmails = [];
    lastCheckTime = null;
    sentEmails = new Set();
    receivedEmails = [];
  }
}
function saveData() {
  pendingChanges = true;
  const now = Date.now();
  if (now - lastSaveTime < SAVE_THROTTLE_MS) return;
  saveDataNow();
}
function saveDataNow() {
  try {
    const data = {
      emails: createdEmails,
      lastCheckTime: lastCheckTime ? lastCheckTime.toISOString() : null,
      sentEmails: Array.from(sentEmails),
      receivedEmails,
      monitoringIntervalSeconds,
      savedAt: new Date().toISOString(),
    };
    fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
    lastSaveTime = Date.now();
    pendingChanges = false;
  } catch (e) {
    console.error('❌ Error saving data:', e);
  }
}
async function loadDomains() {
  const now = Date.now();
  if (now - lastDomainLoadTime < DOMAIN_RELOAD_THROTTLE_MS && availableDomains.length > 0) return true;
  try {
    const res = await axios.get(`${API_BASE}/v2/domains`);
    availableDomains = res?.data?.data?.primary || [];
    lastDomainLoadTime = now;
    console.log(`🌐 ${availableDomains.length} domain tersedia`);
    return true;
  } catch (e) {
    console.error('❌ Error loading domains:', e?.response?.data || e.message);
    return false;
  }
}
loadData();
loadDomains();

// === KEYBOARDS ===
const mainMenuKeyboard = () =>
  Markup.inlineKeyboard([
    [Markup.button.callback('📧 Lihat Email', 'view_emails'), Markup.button.callback('➕ Buat Email', 'create_email')],
    [Markup.button.callback('📨 Inbox', 'view_inbox'), Markup.button.callback('👁️ Monitor', 'toggle_monitor')],
    [Markup.button.callback('🌐 Domain', 'view_domains'), Markup.button.callback('📊 Status', 'show_status')],
    [Markup.button.callback('🔄 Backup', 'backup_data'), Markup.button.callback('🗑️ Clear', 'clear_all')],
    [Markup.button.callback('⚙️ Settings', 'settings'), Markup.button.callback('❓ Help', 'show_help')],
  ]);

const backToMainKeyboard = () => Markup.inlineKeyboard([[Markup.button.callback('🏠 Menu Utama', 'main_menu')]]);

// === FORMAT ===
function formatMainMenu() {
  const monitorStatus = monitoringInterval ? '🟢 Aktif' : '🔴 Nonaktif';
  return `<b>🤖 Email Monitor Bot</b>\n\n` +
    `<b>📊 Status:</b>\n` +
    `• Email tersimpan: <b>${createdEmails.length}</b>\n` +
    `• Email diterima: <b>${receivedEmails.length}</b>\n` +
    `• Monitor: <b>${monitorStatus}</b>\n` +
    `• Interval: <b>${monitoringIntervalSeconds} detik</b>\n` +
    `• Domain tersedia: <b>${availableDomains.length}</b>\n` +
    `• Last check: <i>${lastCheckTime ? lastCheckTime.toLocaleString('id-ID') : 'Belum pernah'}</i>\n\n` +
    `<i>Pilih menu di bawah untuk melanjutkan:</i>`;
}

function formatEmailSummary(emailData) {
  const to = getActualEmailAddress(emailData, createdEmails) || 'Tidak diketahui';
  const from = formatEmailField(emailData.from);
  const subject = emailData.subject || 'Tanpa Subjek';
  const date = formatDate(emailData.date);
  return `📧 <b>${escapeHtml(subject)}</b>\n` +
         `👤 <code>${escapeHtml(from)}</code> → <code>${escapeHtml(to)}</code>\n` +
         `📅 <i>${escapeHtml(date)}</i>`;
}

function formatNewEmail(emailData) {
  const to = getActualEmailAddress(emailData, createdEmails) || 'Tidak diketahui';
  const from = formatEmailField(emailData.from);
  const subject = emailData.subject || 'Tanpa Subjek';
  const date = formatDate(emailData.date);
  const body = safeEmailBodyToTelegram(emailData.body || emailData.text || emailData.html || '');
  const base = `<b>📬 Email Baru Masuk!</b>\n\n` +
               `<b>Kepada:</b> <code>${escapeHtml(to)}</code>\n` +
               `<b>Dari:</b> <code>${escapeHtml(from)}</code>\n` +
               `<b>Subjek:</b> <b>${escapeHtml(subject)}</b>\n` +
               `<b>Tanggal:</b> <i>${escapeHtml(date)}</i>\n\n` +
               `<b>Isi Pesan:</b>\n<blockquote>`;
  const maxBody = Math.max(200, Math.min(3500, TG_MAX - base.length - 20));
  const bodyCut = body.length > maxBody ? body.slice(0, maxBody) + '...\n\n&#128196; Pesan dipotong' : body;
  return base + bodyCut + '</blockquote>';
}

function formatEmailDetail(emailData) {
  const to = getActualEmailAddress(emailData, createdEmails) || 'Tidak diketahui';
  const from = formatEmailField(emailData.from);
  const subject = emailData.subject || 'Tanpa Subjek';
  const date = formatDate(emailData.date);
  const body = safeEmailBodyToTelegram(emailData.body || emailData.text || emailData.html || '');
  return `<b>📧 Detail Email</b>\n\n` +
         `<b>Kepada:</b> <code>${escapeHtml(to)}</code>\n` +
         `<b>Dari:</b> <code>${escapeHtml(from)}</code>\n` +
         `<b>Subjek:</b> <b>${escapeHtml(subject)}</b>\n` +
         `<b>Tanggal:</b> <i>${escapeHtml(date)}</i>\n\n` +
         `<b>Isi Pesan:</b>\n<blockquote>${body}</blockquote>`;
}

// === SAFE SEND/EDIT WRAPPERS ===
async function safeReplyHTML(ctx, html, extra = {}) {
  try {
    return await ctx.reply(html.slice(0, TG_MAX), { parse_mode: 'HTML', ...extra });
  } catch (e) {
    if (e?.response?.error_code === 400 && /parse/i.test(e?.response?.description || '')) {
      const plain = htmlToText(html).slice(0, TG_MAX);
      return await ctx.reply(plain, extra);
    }
    throw e;
  }
}
async function safeEditHTML(ctx, html, extra = {}) {
  try {
    return await ctx.editMessageText(html.slice(0, TG_MAX), { parse_mode: 'HTML', ...extra });
  } catch (e) {
    const desc = e?.response?.description || '';
    if (e?.response?.error_code === 400 && (desc.includes('not modified') || /parse/i.test(desc))) {
      // fallback ke plain atau diamkan jika not modified
      if (desc.includes('not modified')) return null;
      const plain = htmlToText(html).slice(0, TG_MAX);
      return await ctx.editMessageText(plain, extra);
    }
    throw e;
  }
}

// === COMMANDS: START/HELP ===
bot.start(async (ctx) => {
  try {
    await safeReplyHTML(ctx, formatMainMenu(), { reply_markup: mainMenuKeyboard().reply_markup });
  } catch (e) { console.error(e); }
});
bot.help(async (ctx) => {
  try {
    await safeReplyHTML(ctx, formatMainMenu(), { reply_markup: mainMenuKeyboard().reply_markup });
  } catch (e) { console.error(e); }
});

// === ACTIONS: MENU UTAMA ===
bot.action('main_menu', async (ctx) => {
  try {
    await safeEditHTML(ctx, formatMainMenu(), { reply_markup: mainMenuKeyboard().reply_markup });
    await ctx.answerCbQuery();
  } catch (e) { console.error('main_menu', e); await ctx.answerCbQuery('❌ Error'); }
});

// === VIEW EMAILS ===
bot.action('view_emails', async (ctx) => {
    try {
    let message, keyboard;
    if (createdEmails.length === 0) {
      message = '<b>📭 Tidak ada email tersimpan</b>\n\nKlik "Buat Email" untuk membuat email baru';
      keyboard = Markup.inlineKeyboard([
        [Markup.button.callback('➕ Buat Email', 'create_email')],
        [Markup.button.callback('🏠 Menu Utama', 'main_menu')],
      ]);
    } else {
      const PAGE = 0;
      const EMAILS_PAGE_SIZE = 10;
      const pageCount = Math.max(1, Math.ceil(createdEmails.length / EMAILS_PAGE_SIZE));
      const start = PAGE * EMAILS_PAGE_SIZE;
      const chunk = createdEmails.slice(start, start + EMAILS_PAGE_SIZE);

      message = `<b>📧 Daftar Email Tersimpan (${createdEmails.length})</b>\n\n`;
      chunk.forEach((email, i) => {
        const idx = start + i;
        const createdDate = email.createdAt ? formatDateOnly(email.createdAt) : 'Unknown';
        const expiryDate = email.expiryDate ? new Date(email.expiryDate) : null;
        const remainingDays = expiryDate ? getRemainingDays(expiryDate) : null;
        const inboxCount = receivedEmails.filter(e => (getActualEmailAddress(e, createdEmails) || '') === email.email).length;

        let expiryStatus = '';
        if (expiryDate) {
          if (remainingDays > 7) expiryStatus = `🟢 ${remainingDays} hari lagi`;
          else if (remainingDays > 0) expiryStatus = `🟡 ${remainingDays} hari lagi`;
          else expiryStatus = `🔴 Expired`;
        }

        message += `<b>${idx + 1}.</b> <code>${escapeHtml(email.email)}</code>\n`;
        message += `<i>Dibuat:</i> ${createdDate} | <i>Inbox:</i> ${inboxCount} email\n`;
        if (expiryStatus) message += `<i>Status:</i> ${expiryStatus}\n`;
        message += `\n`;
      });

      const navRow = [
        Markup.button.callback('⏮️', `view_emails:p0`),
        Markup.button.callback('◀️', `view_emails:p${Math.max(0, 0)}`),
        Markup.button.callback(`1 / ${pageCount}`, 'noop'),
        Markup.button.callback('▶️', `view_emails:p${Math.min(pageCount - 1, 1)}`),
        Markup.button.callback('⏭️', `view_emails:p${pageCount - 1}`),
      ];

      keyboard = Markup.inlineKeyboard([
        navRow,
        [Markup.button.callback('📨 Lihat Inbox', 'view_inbox'), Markup.button.callback('➕ Buat Baru', 'create_email')],
        [Markup.button.callback('🏠 Menu Utama', 'main_menu')],
      ]);
    }

    await safeEditHTML(ctx, message, { reply_markup: keyboard.reply_markup });
    await ctx.answerCbQuery();
  } catch (e) {
    console.error('view_emails', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});

// ——— VIEW EMAILS (PAGINATION) ———
bot.action(/view_emails:p(\d+)/, async (ctx) => {
  try {
    const PAGE = Math.max(0, parseInt(ctx.match[1] || '0', 10));
    if (createdEmails.length === 0) {
      return safeEditHTML(ctx,
        '<b>📭 Tidak ada email tersimpan</b>\n\nKlik "Buat Email" untuk membuat email baru',
        { reply_markup: Markup.inlineKeyboard([[Markup.button.callback('➕ Buat Email', 'create_email')],[Markup.button.callback('🏠 Menu Utama', 'main_menu')]]).reply_markup }
      );
    }
    const EMAILS_PAGE_SIZE = 10;
    const pageCount = Math.max(1, Math.ceil(createdEmails.length / EMAILS_PAGE_SIZE));
    const page = Math.min(PAGE, pageCount - 1);
    const start = page * EMAILS_PAGE_SIZE;
    const chunk = createdEmails.slice(start, start + EMAILS_PAGE_SIZE);

    let message = `<b>📧 Daftar Email Tersimpan (${createdEmails.length})</b>\n\n`;
    chunk.forEach((email, i) => {
      const idx = start + i;
      const createdDate = email.createdAt ? formatDateOnly(email.createdAt) : 'Unknown';
      const expiryDate = email.expiryDate ? new Date(email.expiryDate) : null;
      const remainingDays = expiryDate ? getRemainingDays(expiryDate) : null;
      const inboxCount = receivedEmails.filter(e => (getActualEmailAddress(e, createdEmails) || '') === email.email).length;

      let expiryStatus = '';
      if (expiryDate) {
        if (remainingDays > 7) expiryStatus = `🟢 ${remainingDays} hari lagi`;
        else if (remainingDays > 0) expiryStatus = `🟡 ${remainingDays} hari lagi`;
        else expiryStatus = `🔴 Expired`;
      }

      message += `<b>${idx + 1}.</b> <code>${escapeHtml(email.email)}</code>\n`;
      message += `<i>Dibuat:</i> ${createdDate} | <i>Inbox:</i> ${inboxCount} email\n`;
      if (expiryStatus) message += `<i>Status:</i> ${expiryStatus}\n`;
      message += `\n`;
    });

    const navRow = [
      Markup.button.callback('⏮️', `view_emails:p0`),
      Markup.button.callback('◀️', `view_emails:p${Math.max(0, page - 1)}`),
      Markup.button.callback(`${page + 1} / ${pageCount}`, 'noop'),
      Markup.button.callback('▶️', `view_emails:p${Math.min(pageCount - 1, page + 1)}`),
      Markup.button.callback('⏭️', `view_emails:p${pageCount - 1}`),
    ];

    const keyboard = Markup.inlineKeyboard([
      navRow,
      [Markup.button.callback('📨 Lihat Inbox', 'view_inbox'), Markup.button.callback('➕ Buat Baru', 'create_email')],
      [Markup.button.callback('🏠 Menu Utama', 'main_menu')],
    ]);

    await safeEditHTML(ctx, message, { reply_markup: keyboard.reply_markup });
    await ctx.answerCbQuery();
  } catch (e) {
    console.error('view_emails:p', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});

// ——— VIEW INBOX: pilih email ———
bot.action('view_inbox', async (ctx) => {
  try {
    if (createdEmails.length === 0) {
      await safeEditHTML(
        ctx,
        '<b>📭 Tidak ada email tersimpan</b>\n\nBuat email terlebih dahulu',
        { reply_markup: Markup.inlineKeyboard([[Markup.button.callback('➕ Buat Email', 'create_email')],[Markup.button.callback('🏠 Menu Utama', 'main_menu')]]).reply_markup }
      );
      return void (await ctx.answerCbQuery());
    }

    let message = `<b>📨 Pilih Email untuk Melihat Inbox</b>\n\n`;
    const buttons = [];
    createdEmails.forEach((email, index) => {
      const inboxCount = receivedEmails.filter(e => (getActualEmailAddress(e, createdEmails) || '') === email.email).length;
      const label = `${index + 1}. ${email.email.length > 28 ? (email.email.slice(0, 25) + '...') : email.email} (${inboxCount})`;
      message += `<b>${index + 1}.</b> <code>${escapeHtml(email.email)}</code> — <i>${inboxCount} email</i>\n`;
      buttons.push([Markup.button.callback(label, `open_inbox:${index}:p0`)]);
    });

    buttons.push([Markup.button.callback('🔄 Refresh', 'view_inbox')]);
    buttons.push([Markup.button.callback('🏠 Menu Utama', 'main_menu')]);

    await safeEditHTML(ctx, message, { reply_markup: Markup.inlineKeyboard(buttons).reply_markup });
    await ctx.answerCbQuery();
  } catch (e) {
    console.error('view_inbox', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});

// ——— OPEN INBOX (pagination per email) ———
bot.action(/open_inbox:(\d+):p(\d+)/, async (ctx) => {
  try {
    const emailIndex = parseInt(ctx.match[1], 10);
    const page = Math.max(0, parseInt(ctx.match[2], 10) || 0);
    const INBOX_PAGE_SIZE = 10;

    const selectedEmail = createdEmails[emailIndex];
    if (!selectedEmail) {
      await ctx.answerCbQuery('❌ Email tidak valid');
      return;
    }

    const emails = receivedEmails.filter(e => (getActualEmailAddress(e, createdEmails) || '') === selectedEmail.email);
    const total = emails.length;

    if (total === 0) {
      return void (await safeEditHTML(
        ctx,
        `<b>📭 Inbox Kosong</b>\n\n<b>Email:</b> <code>${escapeHtml(selectedEmail.email)}</code>\n<i>Belum ada email masuk</i>`,
        { reply_markup: Markup.inlineKeyboard([[Markup.button.callback('🔄 Refresh', `open_inbox:${emailIndex}:p0`)],[Markup.button.callback('📨 Pilih Email Lain', 'view_inbox')],[Markup.button.callback('🏠 Menu Utama', 'main_menu')]]).reply_markup }
      ));
    }

    const pageCount = Math.max(1, Math.ceil(total / INBOX_PAGE_SIZE));
    const curPage = Math.min(page, pageCount - 1);
    const start = curPage * INBOX_PAGE_SIZE;
    const chunk = emails.slice(start, start + INBOX_PAGE_SIZE);

    let msg = `<b>📨 Inbox: ${escapeHtml(selectedEmail.email)}</b>\n\n<b>📧 ${total} email diterima</b>\n<i>Halaman ${curPage + 1}/${pageCount} • ${new Date().toLocaleString('id-ID')}</i>\n\n`;

    const buttons = [];
    chunk.forEach((email, i) => {
      const idx = start + i;
      const from = formatEmailField(email.from);
      const subject = email.subject || 'Tanpa Subjek';
      const date = formatDate(email.date);
      msg += `<b>${idx + 1}.</b> <b>${escapeHtml(subject)}</b>\n<i>Dari:</i> <code>${escapeHtml(from)}</code>\n<i>Tanggal:</i> ${escapeHtml(date)}\n\n`;
      const shortLabel = `${idx + 1}. ${subject.length > 28 ? subject.slice(0, 25) + '...' : subject}`;
      buttons.push([Markup.button.callback(shortLabel, `email_detail:${emailIndex}:${idx}:p${curPage}`)]);
    });

    const navRow = [
      Markup.button.callback('⏮️', `open_inbox:${emailIndex}:p0`),
      Markup.button.callback('◀️', `open_inbox:${emailIndex}:p${Math.max(0, curPage - 1)}`),
      Markup.button.callback(`${curPage + 1} / ${pageCount}`, 'noop'),
      Markup.button.callback('▶️', `open_inbox:${emailIndex}:p${Math.min(pageCount - 1, curPage + 1)}`),
      Markup.button.callback('⏭️', `open_inbox:${emailIndex}:p${pageCount - 1}`),
    ];

    buttons.push(navRow);
    buttons.push([Markup.button.callback('📨 Pilih Email Lain', 'view_inbox')]);
    buttons.push([Markup.button.callback('🏠 Menu Utama', 'main_menu')]);

    await safeEditHTML(ctx, msg, { reply_markup: Markup.inlineKeyboard(buttons).reply_markup });
    await ctx.answerCbQuery();
  } catch (e) {
    console.error('open_inbox', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});

// ——— EMAIL DETAIL ———
bot.action(/email_detail:(\d+):(\d+):p(\d+)/, async (ctx) => {
  try {
    const emailIndex = parseInt(ctx.match[1], 10);
    const globalMsgIndex = parseInt(ctx.match[2], 10);
    const page = parseInt(ctx.match[3], 10) || 0;

    const selectedEmail = createdEmails[emailIndex];
    if (!selectedEmail) return void (await ctx.answerCbQuery('❌ Email tidak valid'));

    const emails = receivedEmails.filter(e => (getActualEmailAddress(e, createdEmails) || '') === selectedEmail.email);
    const selectedMessage = emails[globalMsgIndex];
    if (!selectedMessage) return void (await ctx.answerCbQuery('❌ Pesan tidak valid'));

    const message = formatEmailDetail(selectedMessage);
    await safeEditHTML(ctx, message, {
      reply_markup: Markup.inlineKeyboard([
        [Markup.button.callback('⬅️ Kembali', `open_inbox:${emailIndex}:p${page}`)],
        [Markup.button.callback('📨 Pilih Email Lain', 'view_inbox')],
        [Markup.button.callback('🏠 Menu Utama', 'main_menu')],
      ]).reply_markup
    });
    await ctx.answerCbQuery();
  } catch (e) {
    console.error('email_detail', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});

// ——— CREATE EMAIL ———
bot.action('create_email', async (ctx) => {
  try {
    await ctx.answerCbQuery('🔍 Memuat domain...');
    const ok = await loadDomains();
    if (!ok || availableDomains.length === 0) {
      return void (await safeEditHTML(ctx, '<b>❌ Gagal memuat domain</b>\n\nSilakan coba lagi nanti', { reply_markup: backToMainKeyboard().reply_markup }));
    }

    let message = `<b>➕ Buat Email Baru</b>\n\n<i>Pilih domain yang diinginkan:</i>\n\n`;
    const rows = [];
    for (let i = 0; i < Math.min(availableDomains.length, 12); i += 2) {
      const d1 = availableDomains[i], d2 = availableDomains[i + 1];
      const row = [Markup.button.callback(d1.domain, `select_domain:${i}`)];
      if (d2) row.push(Markup.button.callback(d2.domain, `select_domain:${i + 1}`));
      rows.push(row);
    }
    rows.push([Markup.button.callback('🔄 Refresh', 'view_domains'), Markup.button.callback('🏠 Menu Utama', 'main_menu')]);

    await safeEditHTML(ctx, message, { reply_markup: Markup.inlineKeyboard(rows).reply_markup });
  } catch (e) {
    console.error('create_email', e);
    await safeEditHTML(ctx, '<b>❌ Terjadi kesalahan</b>\n\nSilakan coba lagi', { reply_markup: backToMainKeyboard().reply_markup });
  }
});

// ——— VIEW DOMAINS ———
bot.action('view_domains', async (ctx) => {
  try {
    await ctx.answerCbQuery('🔍 Memuat domain...');
    const ok = await loadDomains();
    if (!ok) return void (await safeEditHTML(ctx, '<b>❌ Gagal memuat domain</b>\n\nSilakan coba lagi nanti', { reply_markup: backToMainKeyboard().reply_markup }));

    let message = `<b>🌐 Domain Tersedia (${availableDomains.length})</b>\n\n`;
    availableDomains.slice(0, 20).forEach((d, i) => {
      const premium = d.isPremium ? ' 💎' : '';
      message += `<b>${i + 1}.</b> <code>${escapeHtml(d.domain)}</code>${premium}\n`;
    });
    if (availableDomains.length > 20) message += `\n<i>... dan ${availableDomains.length - 20} domain lainnya</i>`;

    await safeEditHTML(ctx, message, {
      reply_markup: Markup.inlineKeyboard([
        [Markup.button.callback('➕ Buat Email', 'create_email')],
        [Markup.button.callback('🔄 Refresh', 'view_domains'), Markup.button.callback('🏠 Menu Utama', 'main_menu')],
      ]).reply_markup
    });
  } catch (e) {
    console.error('view_domains', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});

// ——— SELECT DOMAIN ———
bot.action(/select_domain:(\d+)/, async (ctx) => {
  try {
    const idx = parseInt(ctx.match[1], 10);
    const domain = availableDomains[idx];
    if (!domain) return void (await ctx.answerCbQuery('❌ Domain tidak valid'));

    userStates.set(ctx.from.id, { action: 'waiting_username', domain: domain.domain });

    const message = `<b>✏️ Masukkan Username</b>\n\n` +
      `<b>Domain:</b> <code>${escapeHtml(domain.domain)}</code>\n\n` +
      `<i>Ketik username (3-20 huruf/angka/-/_ tanpa spasi)</i>\n` +
      `<i>Contoh: john, user123, my_email</i>`;
    await safeEditHTML(ctx, message, {
      reply_markup: Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', 'create_email')]]).reply_markup
    });
    await ctx.answerCbQuery(`Domain ${domain.domain} dipilih`);
  } catch (e) {
    console.error('select_domain', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});

// ——— TOGGLE MONITOR ———
bot.action('toggle_monitor', async (ctx) => {
  try {
    if (createdEmails.length === 0) {
      await safeEditHTML(ctx, '<b>❌ Tidak ada email untuk dimonitor</b>\n\nBuat email terlebih dahulu', {
        reply_markup: Markup.inlineKeyboard([[Markup.button.callback('➕ Buat Email', 'create_email')],[Markup.button.callback('🏠 Menu Utama', 'main_menu')]]).reply_markup
      });
      return void (await ctx.answerCbQuery());
    }

    let message;
    if (monitoringInterval) {
      clearInterval(monitoringInterval);
      monitoringInterval = null;
      message = '<b>⏹️ Monitoring dihentikan</b>\n\n<i>Email tidak akan dipantau lagi</i>';
      console.log('⏹️ Monitoring dihentikan');
    } else {
      lastCheckTime = new Date();
      saveData();
      const chatId = ctx.chat.id;
      monitoringInterval = setInterval(async () => { await checkNewEmails(chatId); }, monitoringIntervalSeconds * 1000);
      message = `<b>▶️ Monitoring dimulai</b>\n\n<i>Cek tiap ${monitoringIntervalSeconds} detik</i>\n` +
        `<b>Email dimonitor:</b> ${createdEmails.length}\n<b>Anti-duplicate:</b> ✅`;
      console.log(`▶️ Monitoring dimulai untuk ${createdEmails.length} email`);
    }

    await safeEditHTML(ctx, message, { reply_markup: backToMainKeyboard().reply_markup });
    await ctx.answerCbQuery();
  } catch (e) {
    console.error('toggle_monitor', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});

// ——— STATUS ———
bot.action('show_status', async (ctx) => {
  try {
    const monitorStatus = monitoringInterval ? '🟢 Aktif' : '🔴 Nonaktif';
    const fileSize = fs.existsSync(DATA_FILE) ? (fs.statSync(DATA_FILE).size / 1024).toFixed(2) : '0';
    const uptime = process.uptime();
    const memoryUsage = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2);

    const msg = `<b>📊 Status Detail Bot</b>\n\n` +
      `<b>📧 Email:</b>\n` +
      `• Tersimpan: <b>${createdEmails.length}</b>\n` +
      `• Diterima: <b>${receivedEmails.length}</b>\n` +
      `• Monitoring: <b>${monitorStatus}</b>\n` +
      `• Interval: <b>${monitoringIntervalSeconds} detik</b>\n` +
      `• Sent dedup: <b>${sentEmails.size}</b>\n\n` +
      `<b>🌐 Domain:</b> <b>${availableDomains.length}</b>\n\n` +
      `<b>💾 Data:</b>\n` +
      `• File: <b>${fileSize} KB</b>\n` +
      `• Cache TO: <b>${emailAddressCache.size}</b>\n` +
      `• Last check: <i>${lastCheckTime ? lastCheckTime.toLocaleString('id-ID') : 'Belum pernah'}</i>\n\n` +
      `<b>🤖 System:</b>\n` +
      `• Uptime: <i>${Math.floor(uptime)} detik</i>\n` +
      `• Mem: <i>${memoryUsage} MB</i>\n` +
      `• Node: <i>${process.version}</i>`;

    await safeEditHTML(ctx, msg, {
      reply_markup: Markup.inlineKeyboard([
        [Markup.button.callback('🔄 Refresh', 'show_status')],
        [Markup.button.callback('🏠 Menu Utama', 'main_menu')],
      ]).reply_markup
    });
    await ctx.answerCbQuery();
  } catch (e) {
    console.error('show_status', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});

// ——— BACKUP / EXPORT ———
bot.action('backup_data', async (ctx) => {
  try {
    await ctx.answerCbQuery('🔄 Membuat backup...');
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFile = path.join(__dirname, `emails_backup_${ts}.json`);

    const payload = {
      emails: createdEmails,
      lastCheckTime: lastCheckTime ? lastCheckTime.toISOString() : null,
      sentEmails: Array.from(sentEmails),
      receivedEmails,
      monitoringIntervalSeconds,
      savedAt: new Date().toISOString(),
    };
    fs.writeFileSync(backupFile, JSON.stringify(payload, null, 2), 'utf8');

    await safeEditHTML(ctx,
      `<b>🔄 Backup berhasil dibuat!</b>\n\n` +
      `• Email tersimpan: <b>${createdEmails.length}</b>\n` +
      `• Email diterima: <b>${receivedEmails.length}</b>\n` +
      `• Sent dedup: <b>${sentEmails.size}</b>\n` +
      `• File: <code>${escapeHtml(path.basename(backupFile))}</code>`,
      { reply_markup: Markup.inlineKeyboard([[Markup.button.callback('🏠 Menu Utama', 'main_menu')]]).reply_markup }
    );

    try {
      await ctx.replyWithDocument({ source: backupFile, filename: path.basename(backupFile) });
    } catch (e2) {
      console.error('send backup file', e2);
    }
  } catch (e) {
    console.error('backup_data', e);
    await safeEditHTML(ctx, '<b>❌ Gagal membuat backup</b>\n\nSilakan coba lagi', { reply_markup: backToMainKeyboard().reply_markup });
  }
});

// ——— CLEAR ———
bot.action('clear_all', async (ctx) => {
  try {
    if (createdEmails.length === 0 && receivedEmails.length === 0) {
      await safeEditHTML(ctx, '<b>📭 Tidak ada data untuk dihapus</b>', { reply_markup: backToMainKeyboard().reply_markup });
      return void (await ctx.answerCbQuery());
    }

    const msg = `<b>⚠️ Konfirmasi Hapus</b>\n\n<i>Yakin ingin menghapus semua data?</i>\n\n` +
      `<b>📋 Akan dihapus:</b>\n` +
      `• Email tersimpan: ${createdEmails.length}\n` +
      `• Email diterima: ${receivedEmails.length}\n` +
      `• Sent history: ${sentEmails.size}\n\n` +
      `<i>⚠️ Tidak bisa dibatalkan!</i>`;
    await safeEditHTML(ctx, msg, {
      reply_markup: Markup.inlineKeyboard([
        [Markup.button.callback('✅ Ya, Hapus', 'confirm_clear'), Markup.button.callback('❌ Batal', 'main_menu')],
      ]).reply_markup
    });
    await ctx.answerCbQuery();
  } catch (e) {
    console.error('clear_all', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});

bot.action('confirm_clear', async (ctx) => {
  try {
    await ctx.answerCbQuery('🗑️ Menghapus data...');
    const ts = new Date().toISOString().replace(/[:.]/g, '-');
    const backupFile = path.join(__dirname, `emails_backup_before_clear_${ts}.json`);
    if (fs.existsSync(DATA_FILE)) fs.copyFileSync(DATA_FILE, backupFile);

    const delEmail = createdEmails.length;
    const delRecv = receivedEmails.length;
    const delSent = sentEmails.size;

    createdEmails = [];
    receivedEmails = [];
    sentEmails.clear();
    lastCheckTime = null;
    emailAddressCache.clear();
    if (monitoringInterval) { clearInterval(monitoringInterval); monitoringInterval = null; }
    saveDataNow();

    const msg = `<b>🗑️ Semua data dihapus</b>\n\n` +
      `• Email tersimpan: <b>${delEmail}</b>\n` +
      `• Email diterima: <b>${delRecv}</b>\n` +
      `• Sent history: <b>${delSent}</b>\n\n` +
      `• Backup: ✅ <code>${escapeHtml(path.basename(backupFile))}</code>\n` +
      `• Monitoring: ⏹️ Dihentikan`;
    await safeEditHTML(ctx, msg, { reply_markup: backToMainKeyboard().reply_markup });
  } catch (e) {
    console.error('confirm_clear', e);
    await safeEditHTML(ctx, '<b>❌ Gagal menghapus data</b>\n\nSilakan coba lagi', { reply_markup: backToMainKeyboard().reply_markup });
  }
});

// ——— SETTINGS (interval & export cepat) ———
function settingsView() {
  const monitorStatus = monitoringInterval ? '🟢 Aktif' : '🔴 Nonaktif';
  return `<b>⚙️ Settings</b>\n\n` +
    `• Monitoring: <b>${monitorStatus}</b>\n` +
    `• Interval cek: <b>${monitoringIntervalSeconds} detik</b>\n\n` +
    `<i>Gunakan tombol untuk ubah interval / export data</i>`;
}
bot.action('settings', async (ctx) => {
  try {
    const kb = Markup.inlineKeyboard([
      [Markup.button.callback('➖ -5s', 'interval_dec'), Markup.button.callback('➕ +5s', 'interval_inc')],
      [Markup.button.callback('⌨️ Set Custom', 'interval_custom')],
      [Markup.button.callback('📤 Export Data', 'backup_data'), Markup.button.callback('🔁 Reload Domain', 'view_domains')],
      [Markup.button.callback('🏠 Menu Utama', 'main_menu')],
    ]);
    await safeEditHTML(ctx, settingsView(), { reply_markup: kb.reply_markup });
    await ctx.answerCbQuery();
  } catch (e) {
    console.error('settings', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});
bot.action('interval_dec', async (ctx) => {
  monitoringIntervalSeconds = Math.max(5, monitoringIntervalSeconds - 5);
  saveData();
  await safeEditHTML(ctx, settingsView(), { reply_markup: Markup.inlineKeyboard([
    [Markup.button.callback('➖ -5s', 'interval_dec'), Markup.button.callback('➕ +5s', 'interval_inc')],
    [Markup.button.callback('⌨️ Set Custom', 'interval_custom')],
    [Markup.button.callback('📤 Export Data', 'backup_data'), Markup.button.callback('🔁 Reload Domain', 'view_domains')],
    [Markup.button.callback('🏠 Menu Utama', 'main_menu')],
  ]).reply_markup });
  await ctx.answerCbQuery('⏱️ Interval diperbarui');
});
bot.action('interval_inc', async (ctx) => {
  monitoringIntervalSeconds = Math.min(600, monitoringIntervalSeconds + 5);
  saveData();
  await safeEditHTML(ctx, settingsView(), { reply_markup: Markup.inlineKeyboard([
    [Markup.button.callback('➖ -5s', 'interval_dec'), Markup.button.callback('➕ +5s', 'interval_inc')],
    [Markup.button.callback('⌨️ Set Custom', 'interval_custom')],
    [Markup.button.callback('📤 Export Data', 'backup_data'), Markup.button.callback('🔁 Reload Domain', 'view_domains')],
    [Markup.button.callback('🏠 Menu Utama', 'main_menu')],
  ]).reply_markup });
  await ctx.answerCbQuery('⏱️ Interval diperbarui');
});
bot.action('interval_custom', async (ctx) => {
  try {
    userStates.set(ctx.from.id, { action: 'waiting_interval' });
    await safeEditHTML(ctx, '<b>⌨️ Masukkan interval (detik)</b>\n\n<i>Minimal 5, maksimal 600</i>', {
      reply_markup: Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', 'settings')]]).reply_markup
    });
    await ctx.answerCbQuery();
  } catch (e) {
    console.error('interval_custom', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});

// ——— HELP ———
bot.action('show_help', async (ctx) => {
  try {
    const message = `<b>❓ Panduan</b>\n\n` +
      `• <b>Buat Email</b>: pilih domain → ketik username\n` +
      `• <b>Monitor</b>: cek otomatis email baru\n` +
      `• <b>Inbox</b>: lihat email per akun (pagination)\n` +
      `• <b>Settings</b>: ubah interval & export data\n\n` +
      `<b>Keamanan</b>\n` +
      `• HTML di-sanitasi & link di-autolink aman\n` +
      `• Normalisasi email (fix @@ ganda, dsb.)\n` +
      `• Anti-duplicate notifikasi via hash ID\n`;
    await safeEditHTML(ctx, message, { reply_markup: backToMainKeyboard().reply_markup });
    await ctx.answerCbQuery();
  } catch (e) {
    console.error('show_help', e);
    await ctx.answerCbQuery('❌ Terjadi kesalahan');
  }
});

// ——— TEXT HANDLER (username / custom interval) ———
bot.on('text', async (ctx) => {
  try {
    const st = userStates.get(ctx.from.id);
    if (!st) {
      return void (await safeReplyHTML(ctx, formatMainMenu(), { reply_markup: mainMenuKeyboard().reply_markup }));
    }

    // set custom interval
    if (st.action === 'waiting_interval') {
      const val = parseInt((ctx.message.text || '').trim(), 10);
      if (!Number.isFinite(val) || val < 5 || val > 600) {
        return void (await safeReplyHTML(ctx, '<b>❌ Interval tidak valid</b>\n\n<i>Masukkan angka 5–600</i>', { reply_markup: Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', 'settings')]]).reply_markup }));
      }
      monitoringIntervalSeconds = val;
      saveData();
      userStates.delete(ctx.from.id);
      return void (await safeReplyHTML(ctx, `✅ Interval diset ke <b>${val} detik</b>`, { parse_mode: 'HTML' }));
    }

    // create email: username
    if (st.action === 'waiting_username') {
      const username = (ctx.message.text || '').trim();
      if (!/^[a-zA-Z0-9_-]{3,20}$/.test(username)) {
        return void (await safeReplyHTML(ctx,
          '<b>❌ Username tidak valid!</b>\n\n' +
          '• 3-20 karakter\n• Huruf/angka/-/_\n• Tanpa spasi/karakter khusus'
        ));
      }

      const loading = await safeReplyHTML(ctx, '<b>⚡ Membuat email...</b>');
      try {
        const res = await axios.post(`${API_BASE}/v2/mailbox/create`, { username, domain: st.domain });
        const emailData = res?.data?.data;
        const now = new Date();
        const expiry = calculateExpiryDate(now);

        emailData.createdAt = now.toISOString();
        emailData.expiryDate = expiry.toISOString();
        emailData.createdBy = ctx.from.id;

        createdEmails.push(emailData);
        saveData();
        userStates.delete(ctx.from.id);

        const remDays = getRemainingDays(expiry);
        const success = `<b>✅ Email berhasil dibuat!</b>\n\n` +
          `<b>📧 Email:</b> <code>${escapeHtml(emailData.email)}</code>\n` +
          `<b>🔑 Token:</b> <code>${escapeHtml(emailData.token)}</code>\n` +
          `<b>📅 Dibuat:</b> <i>${escapeHtml(formatDate(now))}</i>\n` +
          `<b>⏰ Berlaku hingga:</b> <i>${escapeHtml(formatDate(expiry))}</i>\n` +
          `<b>🕒 Sisa waktu:</b> <i>${remDays} hari</i>`;
        await ctx.telegram.editMessageText(ctx.chat.id, loading.message_id, undefined, success, {
          parse_mode: 'HTML',
          reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('👁️ Monitor', 'toggle_monitor'), Markup.button.callback('📧 Lihat Email', 'view_emails')],
            [Markup.button.callback('📨 Lihat Inbox', 'view_inbox'), Markup.button.callback('🏠 Menu Utama', 'main_menu')],
          ]).reply_markup
        });
      } catch (e) {
        console.error('create mailbox', e?.response?.data || e.message);
        userStates.delete(ctx.from.id);
        await ctx.telegram.editMessageText(ctx.chat.id, loading.message_id, undefined,
          '<b>❌ Gagal membuat email</b>\n\n<i>Coba lagi atau pilih domain lain</i>'
          , { parse_mode: 'HTML', reply_markup: Markup.inlineKeyboard([[Markup.button.callback('🔄 Coba Lagi', 'create_email')],[Markup.button.callback('🏠 Menu Utama', 'main_menu')]]).reply_markup });
      }
      return;
    }

    // default: kembali ke menu
    await safeReplyHTML(ctx, formatMainMenu(), { reply_markup: mainMenuKeyboard().reply_markup });
  } catch (e) {
    console.error('text handler', e);
    await ctx.reply('❌ Terjadi kesalahan');
  }
});

// ——— EMAIL CHECKER (dedup + overlap guard) ———
async function checkNewEmails(chatId) {
  if (createdEmails.length === 0) return;
  if (isChecking) return; // cegah overlap
  isChecking = true;

  try {
    const tokens = createdEmails.map(e => e.token).filter(Boolean);
    if (tokens.length === 0) return;

    const res = await axios.post(`${API_BASE}/v3/emails`, { tokens });
    const emails = res?.data?.data || [];
    let newCount = 0;

    for (const email of emails) {
      const id = generateEmailId(email);
      if (sentEmails.has(id)) continue;

      sentEmails.add(id);
      email.receivedAt = new Date().toISOString();
      receivedEmails.push(email);

      try {
        const msg = formatNewEmail(email);
        await bot.telegram.sendMessage(chatId, msg.slice(0, TG_MAX), {
          parse_mode: 'HTML',
          reply_markup: Markup.inlineKeyboard([
            [Markup.button.callback('📨 Lihat Inbox', 'view_inbox')],
            [Markup.button.callback('📧 Lihat Semua Email', 'view_emails')],
            [Markup.button.callback('🏠 Menu Utama', 'main_menu')],
          ]).reply_markup
        });
        newCount++;
      } catch (e) {
        const desc = e?.response?.description || '';
        console.error('send notif', desc);
        if (e?.response?.error_code === 400 && /message is too long/i.test(desc)) {
          const shortMsg = formatEmailSummary(email);
          await bot.telegram.sendMessage(chatId, shortMsg.slice(0, TG_MAX), {
            parse_mode: 'HTML',
            reply_markup: Markup.inlineKeyboard([
              [Markup.button.callback('📨 Lihat Inbox', 'view_inbox')],
              [Markup.button.callback('📧 Lihat Detail', 'view_emails')],
              [Markup.button.callback('🏠 Menu Utama', 'main_menu')],
            ]).reply_markup
          });
          newCount++;
        }
      }
    }

    if (newCount > 0) saveData();
    lastCheckTime = new Date();
  } catch (e) {
    console.error('checkNewEmails', e?.response?.data || e.message);
    // jika error API 400, coba restart interval
    if (e?.response?.status === 400) {
      if (monitoringInterval) {
        clearInterval(monitoringInterval);
        monitoringInterval = null;
      }
      setTimeout(() => {
        if (createdEmails.length > 0) {
          const anyChat = chatId;
          monitoringInterval = setInterval(async () => { await checkNewEmails(anyChat); }, monitoringIntervalSeconds * 1000);
          console.log('✅ Monitoring restarted');
        }
      }, 5000);
    }
  } finally {
    isChecking = false;
  }
}

// ——— ERROR HANDLER ———
bot.catch(async (err, ctx) => {
  console.error('Bot error:', err);
  try {
    if (ctx?.reply) {
      await safeReplyHTML(ctx,
        '<b>❌ Terjadi kesalahan</b>\n\n<i>Silakan coba lagi atau restart bot</i>',
        { reply_markup: backToMainKeyboard().reply_markup }
      );
    }
  } catch {}
});

// ——— GRACEFUL SHUTDOWN ———
process.once('SIGINT', () => {
  console.log('🛑 SIGINT: saving data & stopping...');
  saveDataNow();
  if (monitoringInterval) clearInterval(monitoringInterval);
  bot.stop('SIGINT');
});
process.once('SIGTERM', () => {
  console.log('🛑 SIGTERM: saving data & stopping...');
  saveDataNow();
  if (monitoringInterval) clearInterval(monitoringInterval);
  bot.stop('SIGTERM');
});

// ——— AUTO SAVE ———
setInterval(() => { if (pendingChanges) saveDataNow(); }, 30000);

// ——— LAUNCH ———
bot.launch().then(() => {
  console.log('🤖 Bot berjalan!');
  console.log(`📂 Data file: ${DATA_FILE}`);
  console.log(`📧 Email tersimpan: ${createdEmails.length}`);
  console.log(`📨 Email diterima: ${receivedEmails.length}`);
  console.log(`🌐 Domain tersedia: ${availableDomains.length}`);
  console.log('✅ HTML sanitizer & normalizer aktif • Pagination inbox aktif • Settings & export siap');
});
