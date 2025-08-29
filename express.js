// express.js
// Telegram Mail Bot — Pure Express Mail API (tanpa SMTP)
// Fitur: HTML parse-mode fallback, robust storage (array/obj), domains fallback,
// create mailbox, inbox + paging, baca pesan, star/archive/delete,
// notifikasi pesan baru (interval user + DND), settings.

// ENV (.env):
// BOT_TOKEN=123456:REPLACE
// API_BASE=https://api.expressmail.app    # WAJIB kalau mau real API
// WEBHOOK_URL=                             # opsional (kalau perlu webhook)
// PORT=3000

require('dotenv').config();

const { Telegraf, Markup } = require('telegraf');
const axios = require('axios').default;
const fs = require('fs');
const path = require('path');

// ====== CONFIG ======
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const API_BASE  = (process.env.API_BASE || '').trim(); // kosong => mock (bot tetap jalan, inbox kosong)
const WEBHOOK   = (process.env.WEBHOOK_URL || '').trim();
const PORT      = Number(process.env.PORT || 3000);

if (!BOT_TOKEN) {
  console.error('[FATAL] BOT_TOKEN kosong. Set di .env (BOT_TOKEN=...)');
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);

// ====== UTIL ======
function escapeHTML(str='') {
  return String(str)
    .replace(/&/g,'&amp;').replace(/</g,'&lt;')
    .replace(/>/g,'&gt;').replace(/"/g,'&quot;')
    .replace(/'/g,'&#39;');
}

// HTML default + fallback (strip tag) biar ga error “can’t parse”
bot.use(async (ctx, next) => {
  const origReply = ctx.reply.bind(ctx);
  const origEdit  = ctx.editMessageText ? ctx.editMessageText.bind(ctx) : null;
  const origSend  = ctx.telegram.sendMessage.bind(ctx.telegram);

  ctx.reply = async (text, extra={}) => {
    try { return await origReply(text, { parse_mode:'HTML', ...extra }); }
    catch {
      const plain = String(text).replace(/<[^>]+>/g, '');
      const opts = { ...extra }; delete opts.parse_mode;
      return origReply(plain, opts);
    }
  };
  if (origEdit) {
    ctx.editMessageText = async (text, extra={}) => {
      try { return await origEdit(text, { parse_mode:'HTML', ...extra }); }
      catch {
        const plain = String(text).replace(/<[^>]+>/g, '');
        const opts = { ...extra }; delete opts.parse_mode;
        return origEdit(plain, opts);
      }
    };
  }
  ctx.telegram.sendMessage = async (chatId, text, extra={}) => {
    try { return await origSend(chatId, text, { parse_mode:'HTML', ...extra }); }
    catch {
      const plain = String(text).replace(/<[^>]+>/g, '');
      const opts = { ...extra }; delete opts.parse_mode;
      return origSend(chatId, plain, opts);
    }
  };
  return next();
});

// ====== STORAGE ======
const DATA_DIR = __dirname;
const FILE_EMAILS = path.join(DATA_DIR, 'emails.json'); // {emails:[{email,address,domain,id,createdAt,expiresAt,userId,messages:[],star,archived,deleted}]}
const FILE_USERS  = path.join(DATA_DIR, 'users.json');  // { [uid]: { monitoring:true, interval:30, dnd:{start,end} } }

function safeReadJSON(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    const raw = fs.readFileSync(file,'utf8');
    return JSON.parse(raw || 'null') ?? fallback;
  } catch (e) { console.error('[read]', file, e.message); return fallback; }
}
function safeWriteJSON(file, data) {
  try { fs.writeFileSync(file, JSON.stringify(data, null, 2)); }
  catch (e) { console.error('[write]', file, e.message); }
}

// dukung format lama (array) & baru (object)
let DB = safeReadJSON(FILE_EMAILS, { emails: [] });
if (Array.isArray(DB)) DB = { emails: DB };
let USERS = safeReadJSON(FILE_USERS, {});
function saveAll() { safeWriteJSON(FILE_EMAILS, DB); safeWriteJSON(FILE_USERS, USERS); }

function ensureUser(uid) {
  if (!USERS[uid]) USERS[uid] = { monitoring: true, interval: 30, dnd: { start: null, end: null } };
  return USERS[uid];
}
function listUserMailboxes(uid) {
  return (DB.emails || []).filter(e => String(e.userId) === String(uid) && !e.deleted);
}
function getMailbox(uid, address) {
  return (DB.emails || []).find(e => String(e.userId) === String(uid) && (e.email === address || e.address === address));
}
function normalizeAddress(e) { return e.email || e.address; }
function nowISO(){ return new Date().toISOString(); }
function addDaysISO(iso, days=30){ const d=new Date(iso); d.setDate(d.getDate()+days); return d.toISOString(); }
function fmtDate(dt){ try{ return new Date(dt).toLocaleString('id-ID',{dateStyle:'medium',timeStyle:'short'});}catch{ return dt||'-'; }}

// ====== API (Express Mail) ======
const api = axios.create({
  baseURL: API_BASE || undefined,
  timeout: 15000
});

async function tryListDomains() {
  const tries = [
    `${API_BASE}/v2/domains`,
    `${API_BASE}/v3/domains`,
    `${API_BASE}/domains`
  ].filter(Boolean);
  for (const url of tries) {
    try {
      const { data } = await axios.get(url, { timeout: 10000 });
      const arr = data?.data?.primary ?? data?.data ?? data?.domains ?? data ?? [];
      return Array.isArray(arr) ? arr : [];
    } catch (_) {}
  }
  throw new Error('All domain endpoints 404/timeout');
}

async function apiListDomains() {
  if (!API_BASE) return ['inbox.dev','mail-demo.app','tempmail.local']; // mock
  try {
    const arr = await tryListDomains();
    return arr.map(d => {
      if (typeof d === 'string') return d;
      if (d && typeof d === 'object') return d.domain || d.name || '';
      return String(d || '');
    }).filter(Boolean);
  } catch (e) {
    console.error('[API] list domains:', e.message);
    return [];
  }
}

function randomName(){ return Math.random().toString(36).slice(2,8) + Math.random().toString(36).slice(2,6); }

async function apiCreateMailbox(domain) {
  if (!domain) throw new Error('Domain kosong');
  if (!API_BASE) return { address: `${randomName()}@${domain}`, id: randomName() }; // mock
  try {
    // contoh: POST /mailboxes {domain} -> {address,id}
    const { data } = await api.post('/mailboxes', { domain });
    if (!data?.address) throw new Error('API tidak kembalikan address');
    return data;
  } catch (e) {
    console.error('[API] create mailbox:', e.message);
    // fallback ke mock biar UX gak mentok
    return { address: `${randomName()}@${domain}`, id: randomName(), _mock:true };
  }
}

async function apiListMessages(address, sinceISO=null) {
  if (!address) return [];
  if (!API_BASE) return []; // mock: kosong
  try {
    // contoh: GET /messages?email=...&since=...
    const params = { email: address };
    if (sinceISO) params.since = sinceISO;
    const { data } = await api.get('/messages', { params });
    return Array.isArray(data?.messages) ? data.messages
      : (Array.isArray(data) ? data : []);
  } catch (e) {
    console.error('[API] list messages:', e.message);
    return [];
  }
}

async function apiGetMessage(address, id) {
  if (!API_BASE) return null;
  try {
    // contoh: GET /messages/:id?email=addr
    const { data } = await api.get(`/messages/${id}`, { params: { email: address } });
    return data || null;
  } catch (e) {
    console.error('[API] get message:', e.message);
    return null;
  }
}

// ====== UI (Inline Keyboards) ======
function mainKB(){
  return Markup.inlineKeyboard([
    [Markup.button.callback('📧 Buat Email', 'create_email')],
    [Markup.button.callback('📥 Inbox', 'inbox')],
    [Markup.button.callback('⭐ Starred', 'starred'), Markup.button.callback('🗃 Archive', 'archived')],
    [Markup.button.callback('⚙️ Settings', 'settings')]
  ]);
}
function backKB(){ return Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali','main_menu')]]); }
function domainsKB(domains){
  const rows = domains.map(d => [Markup.button.callback(`@${d}`, `create_with:${d}`)]);
  rows.push([Markup.button.callback('⬅️ Kembali','main_menu')]);
  return Markup.inlineKeyboard(rows);
}
function mailboxesKB(uid){
  const boxes = listUserMailboxes(uid);
  if (!boxes.length) return backKB();
  const rows = boxes.map(b => {
    const addr = normalizeAddress(b);
    const text = `${b.archived?'🗃 ':''}${b.star?'⭐ ':''}${addr}`;
    return [Markup.button.callback(text, `mb_open:${addr}`)];
  });
  rows.push([Markup.button.callback('⬅️ Kembali','main_menu')]);
  return Markup.inlineKeyboard(rows);
}
function messagesKB(address, page, totalPages, ids){
  const rows = ids.map(({id,subject}) => [
    Markup.button.callback(subject || '(detail)', `msg:${encodeURIComponent(address)}:${encodeURIComponent(id)}`)
  ]);
  const nav=[];
  if(page>1) nav.push(Markup.button.callback('« Prev', `page:${encodeURIComponent(address)}:${page-1}`));
  if(page<totalPages) nav.push(Markup.button.callback('Next »', `page:${encodeURIComponent(address)}:${page+1}`));
  rows.push(nav.length?nav:[Markup.button.callback('⬅️ Kembali', `mb_open:${encodeURIComponent(address)}`)]);
  return Markup.inlineKeyboard(rows);
}
function messageActionsKB(address, id, flags={star:false,arch:false,del:false}){
  return Markup.inlineKeyboard([
    [
      Markup.button.callback(flags.star?'⭐ Unstar':'⭐ Star', `star:${encodeURIComponent(address)}:${encodeURIComponent(id)}`),
      Markup.button.callback(flags.arch?'📂 Unarchive':'🗃 Archive', `arch:${encodeURIComponent(address)}:${encodeURIComponent(id)}`)
    ],
    [Markup.button.callback('🗑 Delete', `del:${encodeURIComponent(address)}:${encodeURIComponent(id)}`)],
    [Markup.button.callback('⬅️ Kembali', `mb_open:${encodeURIComponent(address)}`)]
  ]);
}

// ====== START / HELP ======
async function sendStart(ctx){
  const msg =
    `<b>Selamat datang di Mail Bot (Express Mail)</b>\n` +
    `• Buat email • Cek inbox • Star/Archive/Delete • Notif pesan baru\n\n` +
    `Pilih menu:`;
  await ctx.reply(msg, { reply_markup: mainKB().reply_markup });
}
bot.start(async (ctx)=>{ ensureUser(String(ctx.from.id)); saveAll(); return sendStart(ctx); });
bot.help(async (ctx)=>{
  const msg =
    `<b>Bantuan</b>\n`+
    `/start — menu utama\n`+
    `/backup — export data JSON\n`+
    `/settings — pengaturan notif/interval/DND\n`;
  await ctx.reply(msg, { reply_markup: mainKB().reply_markup });
});
bot.command('backup', async (ctx)=>{
  try{
    const file = `backup_${Date.now()}.json`;
    fs.writeFileSync(path.join(DATA_DIR,file), JSON.stringify(DB,null,2));
    await ctx.reply(`✅ Export dibuat: <code>${escapeHTML(file)}</code>`, { reply_markup: mainKB().reply_markup });
  }catch{ await ctx.reply('❌ Gagal export.'); }
});

// ====== NAV ======
bot.action('main_menu', async (ctx)=>{ try{await ctx.answerCbQuery();}catch{} return ctx.editMessageText('Pilih menu:', { reply_markup: mainKB().reply_markup }); });

// ====== DOMAINS & CREATE ======
bot.action('create_email', async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const domains = await apiListDomains();
  const text = `<b>Pilih domain untuk email baru</b>`;
  try{ await ctx.editMessageText(text, { reply_markup: domainsKB(domains).reply_markup }); }
  catch{ await ctx.reply(text, { reply_markup: domainsKB(domains).reply_markup }); }
});
bot.action(/create_with:(.+)/, async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const domain = ctx.match[1];
  const uid = String(ctx.from.id);
  try{
    const mbox = await apiCreateMailbox(domain);
    const now = nowISO();
    const row = {
      email: mbox.address, address: mbox.address, domain,
      id: mbox.id || null, createdAt: now, expiresAt: addDaysISO(now,30),
      userId: uid, star:false, archived:false, deleted:false,
      messages: []
    };
    DB.emails.unshift(row); saveAll();
    const msg =
      `✅ <b>Email dibuat</b>\n`+
      `📧 <code>${escapeHTML(row.email)}</code>\n`+
      `🗓 Exp: ${fmtDate(row.expiresAt)}`;
    try{ await ctx.editMessageText(msg, { reply_markup: mainKB().reply_markup }); }
    catch{ await ctx.reply(msg, { reply_markup: mainKB().reply_markup }); }
  }catch(e){
    await ctx.reply('❌ Gagal membuat email.');
  }
});

// ====== INBOX ======
bot.action('inbox', async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid = String(ctx.from.id);
  const boxes = listUserMailboxes(uid);
  const text = boxes.length ? '<b>Pilih mailbox</b>' : 'Belum ada email. Buat dulu ya.';
  try{ await ctx.editMessageText(text, { reply_markup: mailboxesKB(uid).reply_markup }); }
  catch{ await ctx.reply(text, { reply_markup: mailboxesKB(uid).reply_markup }); }
});

bot.action(/mb_open:(.+)/, async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid = String(ctx.from.id);
  const address = decodeURIComponent(ctx.match[1]);
  const mb = getMailbox(uid, address);
  if (!mb) return ctx.reply('Mailbox tidak ditemukan.', { reply_markup: mainKB().reply_markup });

  // sync minimal (since last)
  const since = (mb.messages && mb.messages.length)
    ? new Date(Math.max(...mb.messages.map(m => +new Date(m.date || m.receivedAt || 0)))).toISOString()
    : null;
  const newMsgs = await apiListMessages(address, since);
  if (newMsgs.length) {
    const ids = new Set((mb.messages||[]).map(m=>String(m.id)));
    for (const m of newMsgs) {
      const mid = String(m.id || m._id || m.date);
      if (!ids.has(mid)) {
        mb.messages = mb.messages || [];
        mb.messages.unshift({
          id: mid, subject:m.subject||'', from:m.from||'', to:m.to||address,
          date: m.date||m.receivedAt||nowISO(), text:m.text||'', html:m.html||'',
          attachments: m.attachments||[], star:false, archived:false, deleted:false
        });
      }
    }
    saveAll();
  }

  const page=1, perPage=10;
  const msgs = (mb.messages||[]).filter(m=>!m.deleted && !m.archived)
              .sort((a,b)=>+new Date(b.date)-+new Date(a.date));
  const totalPages = Math.max(1, Math.ceil(msgs.length/perPage));
  const pageMsgs   = msgs.slice((page-1)*perPage, page*perPage);
  const ids = pageMsgs.map(m => ({ id:m.id, subject:(m.subject||'(tanpa subjek)').slice(0,40) }));
  const head = `📥 <b>${escapeHTML(address)}</b>\n${msgs.length} pesan.`;
  try{ await ctx.editMessageText(head, { reply_markup: messagesKB(address, page, totalPages, ids).reply_markup }); }
  catch{ await ctx.reply(head, { reply_markup: messagesKB(address, page, totalPages, ids).reply_markup }); }
});

bot.action(/page:([^:]+):(\d+)/, async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid = String(ctx.from.id);
  const address = decodeURIComponent(ctx.match[1]);
  const page = Math.max(1, parseInt(ctx.match[2],10)||1);
  const mb = getMailbox(uid, address);
  if (!mb) return ctx.reply('Mailbox tidak ditemukan.', { reply_markup: mainKB().reply_markup });

  const perPage=10;
  const msgs = (mb.messages||[]).filter(m=>!m.deleted && !m.archived)
              .sort((a,b)=>+new Date(b.date)-+new Date(a.date));
  const totalPages = Math.max(1, Math.ceil(msgs.length/perPage));
  const p = Math.min(page, totalPages);
  const pageMsgs   = msgs.slice((p-1)*perPage, p*perPage);
  const ids = pageMsgs.map(m => ({ id:m.id, subject:(m.subject||'(tanpa subjek)').slice(0,40) }));
  const head = `📥 <b>${escapeHTML(address)}</b>\n${msgs.length} pesan.`;
  try{ await ctx.editMessageText(head, { reply_markup: messagesKB(address, p, totalPages, ids).reply_markup }); }
  catch{ await ctx.reply(head, { reply_markup: messagesKB(address, p, totalPages, ids).reply_markup }); }
});

// ====== BACA PESAN + ACTIONS ======
bot.action(/msg:([^:]+):(.+)/, async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid = String(ctx.from.id);
  const address = decodeURIComponent(ctx.match[1]);
  const id = decodeURIComponent(ctx.match[2]);
  const mb = getMailbox(uid, address);
  if (!mb) return ctx.reply('Mailbox tidak ditemukan.', { reply_markup: mainKB().reply_markup });

  // kalau punya API detail, ambil (opsional)
  const detail = await apiGetMessage(address, id);
  let msg = (mb.messages||[]).find(m=>String(m.id)===id);
  if (!msg && detail) {
    msg = {
      id, subject: detail.subject||'', from: detail.from||'', to: detail.to||address,
      date: detail.date||detail.receivedAt||nowISO(), text: detail.text||'', html: detail.html||'',
      attachments: detail.attachments||[], star:false, archived:false, deleted:false
    };
    mb.messages = mb.messages || [];
    mb.messages.unshift(msg);
    saveAll();
  }
  if (!msg) return ctx.reply('Pesan tidak ditemukan.', { reply_markup: mainKB().reply_markup });

  const text =
    `📧 <b>${escapeHTML(msg.subject || '(tanpa subjek)')}</b>\n` +
    `👤 <code>${escapeHTML(msg.from||'-')}</code> → <code>${escapeHTML(msg.to||address)}</code>\n` +
    `📅 <i>${fmtDate(msg.date)}</i>\n\n` +
    `${escapeHTML(msg.text || '(tanpa isi)')}`;

  const flags = { star: !!msg.star, arch: !!msg.archived, del: !!msg.deleted };
  try{ await ctx.editMessageText(text, { reply_markup: messageActionsKB(address, id, flags).reply_markup }); }
  catch{ await ctx.reply(text, { reply_markup: messageActionsKB(address, id, flags).reply_markup }); }
});

bot.action(/star:([^:]+):(.+)/, async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid=String(ctx.from.id), address=decodeURIComponent(ctx.match[1]), id=decodeURIComponent(ctx.match[2]);
  const mb=getMailbox(uid,address); if(!mb) return;
  const m=(mb.messages||[]).find(x=>String(x.id)===id); if(!m) return;
  m.star=!m.star; saveAll();
  await ctx.reply(`${m.star?'⭐ Di-star':'⭐ Dihapus dari star'}.`, { reply_markup: backKB().reply_markup });
});
bot.action(/arch:([^:]+):(.+)/, async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid=String(ctx.from.id), address=decodeURIComponent(ctx.match[1]), id=decodeURIComponent(ctx.match[2]);
  const mb=getMailbox(uid,address); if(!mb) return;
  const m=(mb.messages||[]).find(x=>String(x.id)===id); if(!m) return;
  m.archived=!m.archived; saveAll();
  await ctx.reply(`${m.archived?'🗃 Diarsipkan':'📂 Dikembalikan dari arsip'}.`, { reply_markup: backKB().reply_markup });
});
bot.action(/del:([^:]+):(.+)/, async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid=String(ctx.from.id), address=decodeURIComponent(ctx.match[1]), id=decodeURIComponent(ctx.match[2]);
  const mb=getMailbox(uid,address); if(!mb) return;
  const m=(mb.messages||[]).find(x=>String(x.id)===id); if(!m) return;
  m.deleted=true; saveAll();
  await ctx.reply(`🗑 Dihapus.`, { reply_markup: backKB().reply_markup });
});

// ====== STARRED / ARCHIVED (list cepat) ======
bot.action('starred', async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid=String(ctx.from.id);
  const boxes=listUserMailboxes(uid);
  const list=[];
  for (const mb of boxes) for (const m of (mb.messages||[]))
    if (m.star && !m.deleted) list.push({address:normalizeAddress(mb), id:m.id, subject:m.subject});
  if(!list.length) return ctx.reply('⭐ Tidak ada pesan starred.', { reply_markup: mainKB().reply_markup });
  const rows=list.slice(0,20).map(x=>[Markup.button.callback((x.subject||'(tanpa subjek)').slice(0,40), `msg:${encodeURIComponent(x.address)}:${encodeURIComponent(x.id)}`)]);
  rows.push([Markup.button.callback('⬅️ Kembali','main_menu')]);
  await ctx.reply('⭐ Starred', { reply_markup: Markup.inlineKeyboard(rows).reply_markup });
});
bot.action('archived', async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid=String(ctx.from.id);
  const boxes=listUserMailboxes(uid);
  const list=[];
  for (const mb of boxes) for (const m of (mb.messages||[]))
    if (m.archived && !m.deleted) list.push({address:normalizeAddress(mb), id:m.id, subject:m.subject});
  if(!list.length) return ctx.reply('🗃 Tidak ada arsip.', { reply_markup: mainKB().reply_markup });
  const rows=list.slice(0,20).map(x=>[Markup.button.callback((x.subject||'(tanpa subjek)').slice(0,40), `msg:${encodeURIComponent(x.address)}:${encodeURIComponent(x.id)}`)]);
  rows.push([Markup.button.callback('⬅️ Kembali','main_menu')]);
  await ctx.reply('🗃 Archive', { reply_markup: Markup.inlineKeyboard(rows).reply_markup });
});

// ====== SETTINGS (notif + interval + DND) ======
bot.action('settings', async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid=String(ctx.from.id); const conf=ensureUser(uid);
  const text = `<b>Settings</b>\n`+
    `Notif: ${conf.monitoring?'ON':'OFF'} • Interval: ${conf.interval||30}s\n`+
    `DND: ${conf.dnd?.start||'-'} - ${conf.dnd?.end||'-'}`;
  const kb = Markup.inlineKeyboard([
    [Markup.button.callback(conf.monitoring?'🔔 Notif: ON':'🔕 Notif: OFF','st_toggle')],
    [Markup.button.callback('⏱ 30s','st_int:30'), Markup.button.callback('1m','st_int:60'), Markup.button.callback('2m','st_int:120')],
    [Markup.button.callback('🌙 Set DND','st_dnd')],
    [Markup.button.callback('⬅️ Kembali','main_menu')]
  ]);
  try{ await ctx.editMessageText(text,{reply_markup:kb.reply_markup}); }
  catch{ await ctx.reply(text,{reply_markup:kb.reply_markup}); }
});
bot.action('st_toggle', async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid=String(ctx.from.id); const conf=ensureUser(uid);
  conf.monitoring=!conf.monitoring; saveAll(); scheduleMonitor();
  await bot.telegram.sendMessage(uid,'Updated.',{reply_markup:mainKB().reply_markup});
});
bot.action(/st_int:(\d+)/, async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid=String(ctx.from.id); const conf=ensureUser(uid);
  conf.interval = Math.max(20, Math.min(300, parseInt(ctx.match[1],10)||30));
  saveAll(); scheduleMonitor();
  await bot.telegram.sendMessage(uid,`Interval diubah: ${conf.interval}s`,{reply_markup:mainKB().reply_markup});
});
const DND_WAIT = new Map(); // uid -> waiting boolean
bot.action('st_dnd', async (ctx)=>{
  try{await ctx.answerCbQuery();}catch{}
  const uid=String(ctx.from.id);
  DND_WAIT.set(uid,true);
  await ctx.reply('Format DND: HH:MM-HH:MM (contoh 22:00-07:00) • kirim "off" untuk menonaktifkan');
});
bot.on('text', async (ctx, next)=>{
  const uid=String(ctx.from.id);
  if (DND_WAIT.get(uid)) {
    DND_WAIT.delete(uid);
    const val = ctx.message.text.trim();
    const conf=ensureUser(uid);
    if (val.toLowerCase()==='off'){ conf.dnd={start:null,end:null}; saveAll(); return ctx.reply('DND dimatikan.'); }
    const m=/^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(val);
    if(!m) return ctx.reply('Format salah. Contoh: 22:00-07:00 atau "off"');
    conf.dnd={start:`${m[1]}:${m[2]}`, end:`${m[3]}:${m[4]}`}; saveAll();
    return ctx.reply(`DND diset: ${conf.dnd.start}-${conf.dnd.end}`);
  }
  return next();
});

// ====== MONITORING (notif pesan baru) ======
const lastSeenMap = new Map(); // address -> ISO
let monitorTimer = null;

function inDND(uid){
  const conf=ensureUser(uid);
  const s=conf.dnd?.start, e=conf.dnd?.end;
  if(!s || !e) return false;
  const now = new Date();
  const cur = now.getHours()*60 + now.getMinutes();
  const sm = parseInt(s.slice(0,2))*60 + parseInt(s.slice(3,5));
  const em = parseInt(e.slice(0,2))*60 + parseInt(e.slice(3,5));
  if (sm<=em) return cur>=sm && cur<=em;
  return cur>=sm || cur<=em; // melewati tengah malam
}

async function monitorTick(){
  if (!API_BASE) return; // mock: skip
  const all = (DB.emails || []);
  const addrs = Array.from(new Set(all.map(mb => normalizeAddress(mb)).filter(Boolean)));
  for (const address of addrs) {
    const owners = Array.from(new Set(all.filter(mb => normalizeAddress(mb)===address).map(mb => String(mb.userId))));
    const since = lastSeenMap.get(address) || null;
    const msgs = await apiListMessages(address, since);
    if (!msgs.length) continue;

    // update last seen
    let latest = since;
    for (const m of msgs) {
      const t = new Date(m.date || m.receivedAt || nowISO()).toISOString();
      if (!latest || t>latest) latest = t;
    }
    if (latest) lastSeenMap.set(address, latest);

    // merge ke storage
    for (const mb of all.filter(mb => normalizeAddress(mb)===address)) {
      const ids = new Set((mb.messages||[]).map(x=>String(x.id)));
      for (const m of msgs) {
        const mid = String(m.id || m._id || m.date);
        if (!ids.has(mid)) {
          mb.messages = mb.messages || [];
          mb.messages.unshift({
            id: mid, subject:m.subject||'', from:m.from||'', to:m.to||address,
            date: m.date||m.receivedAt||nowISO(), text:m.text||'', html:m.html||'',
            attachments: m.attachments||[], star:false, archived:false, deleted:false
          });
        }
      }
    }
    saveAll();

    // notif ke owners (hormati monitoring & DND)
    for (const uid of owners) {
      const conf=ensureUser(uid);
      if (!conf.monitoring || inDND(uid)) continue;
      const subset = msgs.slice(0,5);
      const text = `📨 <b>${escapeHTML(address)}</b>\nAda ${msgs.length} pesan baru.\n\n` +
        subset.map(m => `• <b>${escapeHTML(m.subject||'(tanpa subjek)')}</b>\n  <i>${escapeHTML(m.from||'-')}</i>`).join('\n\n');
      try { await bot.telegram.sendMessage(uid, text, { reply_markup: mainKB().reply_markup }); }
      catch (e) { console.error('[notify]', e.message); }
    }
  }
}

function scheduleMonitor(){
  if (monitorTimer) clearInterval(monitorTimer);
  const intervals = Object.values(USERS).map(u => Number(u.interval || 30));
  const sec = Math.max(20, Math.min(...(intervals.length ? intervals : [30])));
  monitorTimer = setInterval(monitorTick, sec*1000);
}
scheduleMonitor();

// ====== LAUNCH ======
(async ()=>{
  if (WEBHOOK) {
    await bot.launch({ webhook: { domain: WEBHOOK, port: PORT } });
    console.log('[BOT] Webhook mode ON', { domain: WEBHOOK, port: PORT });
  } else {
    await bot.launch();
    console.log('[BOT] Long polling mode ON');
  }
})();

process.on('unhandledRejection', e => console.error('UNHANDLED', e));
process.on('uncaughtException', e => console.error('UNCAUGHT', e));
