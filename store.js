import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { Telegraf, Markup, session } from 'telegraf';
import { nanoid } from 'nanoid';

/* ========= ENV & CONST ========= */
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR   = path.join(__dirname, 'data');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const EXPORT_DIR = path.join(DATA_DIR, 'exports');
const ACC_DIR    = path.join(DATA_DIR, 'accounts');

const FILES = {
  products: path.join(DATA_DIR, 'products.json'),
  orders:   path.join(DATA_DIR, 'orders.json'),
  users:    path.join(DATA_DIR, 'users.json'),
  logs:     path.join(DATA_DIR, 'admin_logs.json'),
  vouchers: path.join(DATA_DIR, 'vouchers.json'),
  bans:     path.join(DATA_DIR, 'bans.json')
};

const TOKEN = process.env.BOT_TOKEN || '';
const ADMIN_IDS = String(process.env.ADMIN_ID || '6312194526')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean);

if (!TOKEN) {
  console.error('❌ BOT_TOKEN belum diisi di .env');
  process.exit(1);
}

const PARSE_MODE = 'Markdown';
const ts = () => new Date().toISOString().replace(/[:.]/g, '-');

/* ========= FS HELPERS ========= */
function ensureDir(d) { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); }
function ensureFile(f, def) { if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(def, null, 2)); }
function readJSON(f) { return JSON.parse(fs.readFileSync(f, 'utf8')); }
function writeJSON(f, data) { fs.writeFileSync(f, JSON.stringify(data, null, 2)); }
function readArray(f) { try { const d = JSON.parse(fs.readFileSync(f, 'utf8')); return Array.isArray(d) ? d : []; } catch { return []; } }

ensureDir(DATA_DIR);
ensureDir(BACKUP_DIR);
ensureDir(EXPORT_DIR);
ensureDir(ACC_DIR);
ensureFile(FILES.products, []);
ensureFile(FILES.orders,   []);
ensureFile(FILES.users,    []);
ensureFile(FILES.logs,     []);
ensureFile(FILES.vouchers, []);
ensureFile(FILES.bans,     []);

// migrasi aman (kalau file bukan array -> jadikan [])
(function migrateIfNeeded(){
  for (const f of Object.values(FILES)) {
    try {
      const json = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (!Array.isArray(json)) writeJSON(f, []);
    } catch { writeJSON(f, []); }
  }
})();

/* ========= SEED SAMPLE (once) ========= */
(function seedIfEmpty() {
  const products = readArray(FILES.products);
  if (products.length === 0) {
    const now = Date.now();
    const templateDelivery = "Produk: {{title}}\n{{account}}\n\nRules:\n- Jangan ganti password 24 jam pertama.\n- Garansi 7 hari (bukti video).\n- Hubungi admin bila ada kendala.";
    const sample = [
      { id: nanoid(10), title: 'Netflix Private 1 Profil', categories: ['premium'], price: 15000, stock: 10, sold: 0, promoPct: 20, ratingAvg: 0, ratingCount: 0, highlight: ['Private','Garansi 7 hari'], published: true, archived: false, sortIndex: 0, createdAt: now, templateDelivery },
      { id: nanoid(10), title: 'Spotify Premium',          categories: ['premium'], price: 12000, stock: 20, sold: 0, promoPct:  0, ratingAvg: 0, ratingCount: 0, highlight: ['All device'],       published: true, archived: false, sortIndex: 1, createdAt: now, templateDelivery },
      { id: nanoid(10), title: 'MLBB Starlight',           categories: ['topup'],   price: 75000, stock:  5, sold: 0, promoPct: 10, ratingAvg: 0, ratingCount: 0, highlight: ['Proses cepat'],    published: true, archived: false, sortIndex: 2, createdAt: now, templateDelivery }
    ];
    writeJSON(FILES.products, sample);
    console.log('🌱 Seed sample products ditambahkan.');
  }
})();

/* ========= DOMAIN UTILS ========= */
const isAdmin = (ctx) => ADMIN_IDS.includes(String(ctx.from?.id || ''));
const isBanned = (userId) => readArray(FILES.bans).includes(String(userId));
const shortID = (id) => id.slice(0, 6).toUpperCase();
const priceAfterPromo = (p, voucher = null) => {
  let base = p.price;
  if (p.promoPct) base = Math.max(0, Math.round(base * (100 - p.promoPct) / 100));
  if (voucher) {
    if (voucher.type === 'percent') base = Math.max(0, Math.round(base * (100 - voucher.value) / 100));
    if (voucher.type === 'amount')  base = Math.max(0, base - voucher.value);
  }
  return base;
};
function logAdmin(action, meta = {}) {
  const logs = readArray(FILES.logs);
  logs.push({ id: nanoid(10), ts: Date.now(), action, meta });
  writeJSON(FILES.logs, logs);
}
const paginate = (arr, page = 1, per = 6) => {
  const total = arr.length, pages = Math.max(1, Math.ceil(total / per));
  const p = Math.min(Math.max(1, page), pages), start = (p - 1) * per;
  return { items: arr.slice(start, start + per), page: p, pages, total };
};
const listCategories = (products) => {
  const set = new Set();
  products.filter(p => p.published && !p.archived).forEach(p => (p.categories||[]).forEach(c => set.add(c)));
  return Array.from(set);
};

/* ========= ACCOUNTS POOL ========= */
const accFile = (productId) => path.join(ACC_DIR, `accounts_${productId}.json`);
function ensureAccFile(productId) { ensureFile(accFile(productId), []); }
function readAcc(productId) { ensureAccFile(productId); return readArray(accFile(productId)); }
function writeAcc(productId, rows) { ensureAccFile(productId); writeJSON(accFile(productId), rows); }

// parse 1 baris "email|password|dll"
function parseAccountLine(line) { return line.split('|').map(s => s.trim()).filter(Boolean); }
// tampil rapi "email:", "password:", "field3:", ...
function prettyAccount(tokens) {
  const labels = ['email','password','field3','field4','field5','field6','field7','field8'];
  return tokens.map((v,i)=> `• *${labels[i]||`field${i+1}`}*: \`${v}\``).join('\n');
}
function getAccount(productId, accountId) {
  const rows = readAcc(productId);
  return rows.find(a => a.id === accountId) || null;
}
function reserveOneAccount(productId, orderId) {
  const rows = readAcc(productId);
  const idx = rows.findIndex(a => a.status === 'available');
  if (idx === -1) return null;
  rows[idx].status = 'reserved';
  rows[idx].reservedByOrderId = orderId;
  rows[idx].reservedAt = Date.now();
  writeAcc(productId, rows);
  return rows[idx];
}
function releaseReserved(productId, orderId) {
  const rows = readAcc(productId);
  const idx = rows.findIndex(a => a.status === 'reserved' && a.reservedByOrderId === orderId);
  if (idx !== -1) {
    rows[idx].status = 'available';
    rows[idx].reservedByOrderId = null;
    rows[idx].reservedAt = null;
    writeAcc(productId, rows);
  }
}
function markDelivered(productId, orderId, userId, accountId) {
  const rows = readAcc(productId);
  const idx = rows.findIndex(a => a.id === accountId);
  if (idx !== -1) {
    rows[idx].status = 'delivered';
    rows[idx].deliveredToUserId = String(userId);
    rows[idx].deliveredAt = Date.now();
    rows[idx].reservedByOrderId = orderId;
    writeAcc(productId, rows);
  }
}

/* ========= BOT SETUP ========= */
const bot = new Telegraf(TOKEN);
bot.use(session({ defaultSession: () => ({}) }));

async function replaceWithNew(ctx, text, extra) {
  try {
    const msg = ctx.update.callback_query?.message;
    if (msg) await ctx.deleteMessage(msg.message_id);
  } catch {}
  return ctx.reply(text, { parse_mode: PARSE_MODE, ...(extra||{}) });
}

/* ========= UI MAKERS ========= */
const KB = {
  home: () => Markup.inlineKeyboard([
    [Markup.button.callback('🛍️ Katalog', 'menu:catalog'), Markup.button.callback('🧾 Riwayat', 'menu:history')],
    [Markup.button.callback('🔎 Cari', 'menu:search')]
  ]),
  backHome: () => Markup.inlineKeyboard([[Markup.button.callback('⬅️ Menu', 'menu:home')]])
};
function categoriesKeyboard(cats) {
  if (!cats.length) return Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', 'menu:home')]]);
  const btns = cats.map(c => Markup.button.callback(`#${c}`, `cat:${c}:1`));
  const rows = [];
  for (let i = 0; i < btns.length; i += 3) rows.push(btns.slice(i, i + 3));
  rows.push([Markup.button.callback('📋 Semua Produk', 'catalog:1')]);
  rows.push([Markup.button.callback('⬅️ Kembali', 'menu:home')]);
  return Markup.inlineKeyboard(rows);
}
function catalogKeyboard(list, page, pages, cat = null) {
  const rows = list.map(p => [Markup.button.callback(`${p.title} • Rp${priceAfterPromo(p).toLocaleString('id-ID')}`, `p:${p.id}`)]);
  if (pages > 1) {
    const base = cat ? `cat:${cat}` : 'catalog';
    rows.push([
      Markup.button.callback('⏮️', `${base}:1`),
      Markup.button.callback('◀️', `${base}:${Math.max(1, page - 1)}`),
      Markup.button.callback(`${page}/${pages}`, 'noop'),
      Markup.button.callback('▶️', `${base}:${Math.min(pages, page + 1)}`),
      Markup.button.callback('⏭️', `${base}:${pages}`)
    ]);
  }
  rows.push([Markup.button.callback('⬅️ Kembali', 'menu:catalog')]);
  return Markup.inlineKeyboard(rows);
}
function productDetailText(p, voucher = null) {
  const base = `Rp${p.price.toLocaleString('id-ID')}`;
  const final = priceAfterPromo(p, voucher);
  const promoLine = (p.promoPct || voucher) ? `\n• Harga akhir: **Rp${final.toLocaleString('id-ID')}**` : '';
  const rating = p.ratingCount ? `${p.ratingAvg.toFixed(2)} (${p.ratingCount} ulasan)` : 'Belum ada rating';
  const hl = p.highlight?.length ? p.highlight.map(h => `- ${h}`).join('\n') : '-';
  const cats = p.categories?.length ? p.categories.map(c => `#${c}`).join(', ') : '-';
  return `🧾 *${p.title}*
Kategori: ${cats}
Harga: ${base}${p.promoPct ? ` (promo -${p.promoPct}%)` : ''}${promoLine}
Stok: ${p.stock} | Terjual: ${p.sold}
Rating: ${rating}

*Highlight:*
${hl}`;
}
function productKeyboard(p, hasVoucher = false) {
  return Markup.inlineKeyboard([
    [Markup.button.callback('🛒 Beli', `buy:${p.id}`)],
    [Markup.button.callback(hasVoucher ? '🎟️ Ganti Voucher' : '🎟️ Pakai Voucher', `voucher:${p.id}`)],
    [Markup.button.callback('⬅️ Kembali', 'menu:catalog')]
  ]);
}

/* ========= USER FLOW ========= */
bot.start(async (ctx) => {
  if (isBanned(ctx.from.id)) return ctx.reply('Akun kamu diblokir dari toko.', { parse_mode: PARSE_MODE });
  const name = ctx.from?.first_name || 'teman';
  await ctx.reply(`Halo ${name}! Selamat datang di Digital Store.`, { parse_mode: PARSE_MODE, ...KB.home() });
});
bot.action('menu:home', (ctx) => replaceWithNew(ctx, 'Menu utama:', KB.home()));

bot.action('menu:catalog', async (ctx) => {
  const products = readArray(FILES.products).filter(p => p.published && !p.archived);
  if (!products.length) return replaceWithNew(ctx, 'Katalog kosong.', KB.backHome());
  const cats = listCategories(products);
  await replaceWithNew(ctx, 'Pilih kategori atau lihat semua produk:', categoriesKeyboard(cats));
  const sorted = products.slice().sort((a,b)=> a.sortIndex - b.sortIndex || b.createdAt - a.createdAt);
  const { items, page, pages } = paginate(sorted, 1, 6);
  return ctx.reply('Semua produk:', { parse_mode: PARSE_MODE, ...catalogKeyboard(items, page, pages) });
});

bot.action(/catalog:(\d+)/, (ctx) => {
  const page = Number(ctx.match[1] || 1);
  const products = readArray(FILES.products).filter(p => p.published && !p.archived)
    .sort((a,b)=> a.sortIndex - b.sortIndex || b.createdAt - a.createdAt);
  const { items, pages } = paginate(products, page, 6);
  return replaceWithNew(ctx, 'Semua produk:', catalogKeyboard(items, page, pages));
});

bot.action(/cat:([^:]+):(\d+)/, (ctx) => {
  const cat = ctx.match[1];
  const page = Number(ctx.match[2] || 1);
  const products = readArray(FILES.products).filter(p => p.published && !p.archived && (p.categories||[]).includes(cat))
    .sort((a,b)=> a.sortIndex - b.sortIndex || b.createdAt - a.createdAt);
  if (!products.length) return replaceWithNew(ctx, `Belum ada produk di #${cat}.`, KB.backHome());
  const { items, pages } = paginate(products, page, 6);
  return replaceWithNew(ctx, `Kategori #${cat}:`, catalogKeyboard(items, page, pages, cat));
});

bot.action(/p:([A-Za-z0-9\-_]+)/, (ctx) => {
  const id = ctx.match[1];
  const p = readArray(FILES.products).find(x => x.id === id && x.published && !x.archived);
  if (!p) return replaceWithNew(ctx, 'Produk tidak ditemukan.', KB.backHome());
  const v = ctx.session?.voucher?.[id] || null;
  return replaceWithNew(ctx, productDetailText(p, v), { parse_mode: PARSE_MODE, ...productKeyboard(p, !!v) });
});

// Voucher
bot.action(/voucher:([A-Za-z0-9\-_]+)/, (ctx) => {
  const id = ctx.match[1];
  const p = readArray(FILES.products).find(x => x.id === id);
  if (!p) return replaceWithNew(ctx, 'Produk tidak ditemukan.', KB.backHome());
  ctx.session.awaitVoucher = id;
  return replaceWithNew(ctx, 'Kirim kode voucher (atau ketik "batal").', KB.backHome());
});
bot.on('text', (ctx, next) => {
  // Search
  if (ctx.session?.waitSearch) {
    ctx.session.waitSearch = false;
    const q = ctx.message.text.trim().toLowerCase();
    const products = readArray(FILES.products).filter(p =>
      p.published && !p.archived && (p.title.toLowerCase().includes(q) || (p.categories||[]).some(c => c.toLowerCase().includes(q)))
    );
    if (!products.length) return ctx.reply('Tidak ada hasil.', { parse_mode: PARSE_MODE, ...KB.home() });
    const rows = products.slice(0, 20).map(p => [Markup.button.callback(`${p.title} • Rp${priceAfterPromo(p).toLocaleString('id-ID')}`, `p:${p.id}`)]);
    rows.push([Markup.button.callback('⬅️ Menu', 'menu:home')]);
    return ctx.reply(`Hasil untuk: *${q}*`, { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard(rows) });
  }
  // Voucher apply
  if (ctx.session?.awaitVoucher) {
    const pid = ctx.session.awaitVoucher; ctx.session.awaitVoucher = null;
    const code = ctx.message.text.trim();
    if (/^batal$/i.test(code)) return ctx.reply('Batal pakai voucher.', { parse_mode: PARSE_MODE, ...KB.home() });
    const vouchers = readArray(FILES.vouchers);
    const v = vouchers.find(v => v.code.toUpperCase() === code.toUpperCase());
    if (!v) return ctx.reply('Voucher tidak valid.', { parse_mode: PARSE_MODE, ...KB.home() });
    if (v.maxUses && v.usedCount >= v.maxUses) return ctx.reply('Voucher habis kuota.', { parse_mode: PARSE_MODE, ...KB.home() });
    ctx.session.voucher = ctx.session.voucher || {};
    ctx.session.voucher[pid] = { code: v.code, type: v.type, value: v.value };
    return ctx.reply(`Voucher diterapkan: ${v.code}`, { parse_mode: PARSE_MODE, ...KB.home() });
  }
  return next();
});
bot.action('menu:search', (ctx) => { ctx.session.waitSearch = true; return replaceWithNew(ctx, 'Kirim kata kunci (mis: `netflix`)', KB.backHome()); });

bot.action('menu:history', (ctx) => {
  const orders = readArray(FILES.orders).filter(o => String(o.userId) === String(ctx.from.id))
    .sort((a,b)=>b.ts-a.ts).slice(0, 15);
  if (!orders.length) return replaceWithNew(ctx, 'Belum ada histori.', KB.backHome());
  const lines = orders.map(o => `• [${new Date(o.ts).toLocaleString('id-ID')}] ${o.title} — Rp${o.finalPrice.toLocaleString('id-ID')} — ${o.status} (ID:${shortID(o.id)})`);
  return replaceWithNew(ctx, `🧾 *Histori Pembelian*\n${lines.join('\n')}`, KB.backHome());
});

// Beli (reserve akun + buat order)
bot.action(/buy:([A-Za-z0-9\-_]+)/, async (ctx) => {
  if (isBanned(ctx.from.id)) return replaceWithNew(ctx, 'Akun kamu diblokir dari toko.', KB.backHome());
  const id = ctx.match[1];
  const products = readArray(FILES.products);
  const i = products.findIndex(x => x.id === id && x.published && !x.archived);
  if (i === -1) return replaceWithNew(ctx, 'Produk tidak tersedia.', KB.backHome());
  const p = products[i];
  if (p.stock <= 0) return replaceWithNew(ctx, 'Stok habis.', KB.backHome());

  const vMap = ctx.session?.voucher || {};
  const v = vMap[id] || null;
  const finalPrice = priceAfterPromo(p, v);

  // update stok produk
  products[i].stock -= 1; products[i].sold += 1; writeJSON(FILES.products, products);

  // reserve & buat order
  const orderId = nanoid(10);
  const reservedAcc = reserveOneAccount(p.id, orderId);

  const orders = readArray(FILES.orders);
  orders.push({
    id: orderId, userId: String(ctx.from.id), username: ctx.from.username || null,
    productId: p.id, title: p.title, basePrice: p.price, voucher: v ? v.code : null,
    finalPrice, status: 'new', ts: Date.now(), rated: false, rating: null, notes: '',
    delivery: { type: 'auto', accountId: reservedAcc?.id || null }
  });
  writeJSON(FILES.orders, orders);

  // user record
  const users = readArray(FILES.users);
  const uidx = users.findIndex(u => u.userId === String(ctx.from.id));
  if (uidx === -1) users.push({ userId: String(ctx.from.id), username: ctx.from.username || null, orders: [orderId], createdAt: Date.now(), totalSpent: finalPrice });
  else { users[uidx].orders.push(orderId); users[uidx].username = ctx.from.username || users[uidx].username; users[uidx].totalSpent = (users[uidx].totalSpent||0) + finalPrice; }
  writeJSON(FILES.users, users);

  if (v) { delete vMap[id]; ctx.session.voucher = vMap; }

  // notif admin
  try { await ctx.telegram.sendMessage(ADMIN_IDS[0], `🆕 Order: ${p.title}\nHarga: Rp${finalPrice.toLocaleString('id-ID')}\nUser: @${ctx.from.username || ctx.from.id}\nID: ${orderId}`, { parse_mode: PARSE_MODE }); } catch {}
  if (p.stock <= 2) { try { await ctx.telegram.sendMessage(ADMIN_IDS[0], `⚠️ Stok menipis: ${p.title} (${p.stock})`, { parse_mode: PARSE_MODE }); } catch {} }

  return replaceWithNew(ctx, `✅ Order *${p.title}* berhasil.\nID: \`${orderId}\`\nHarga: *Rp${finalPrice.toLocaleString('id-ID')}*\nStatus: *new*`, KB.backHome());
});

/* ========= RATING ========= */
bot.action(/rate:([A-Za-z0-9\-_]+):([1-5])/, (ctx) => {
  const orderId = ctx.match[1], val = Number(ctx.match[2]);
  const orders = readArray(FILES.orders);
  const i = orders.findIndex(o => o.id === orderId && String(o.userId) === String(ctx.from.id));
  if (i === -1) return replaceWithNew(ctx, 'Order tidak ditemukan.', KB.backHome());
  if (orders[i].status !== 'done') return replaceWithNew(ctx, 'Rating hanya untuk order selesai.', KB.backHome());
  if (orders[i].rated) return replaceWithNew(ctx, 'Order sudah dirating.', KB.backHome());
  orders[i].rated = true; orders[i].rating = val; writeJSON(FILES.orders, orders);

  const products = readArray(FILES.products);
  const pidx = products.findIndex(p => p.id === orders[i].productId);
  if (pidx !== -1) {
    const rated = orders.filter(o => o.productId === products[pidx].id && o.rated).map(o => o.rating);
    const avg = rated.length ? (rated.reduce((a,b)=>a+b,0) / rated.length) : 0;
    products[pidx].ratingAvg = avg; products[pidx].ratingCount = rated.length; writeJSON(FILES.products, products);
  }
  return replaceWithNew(ctx, `Terima kasih! Rating kamu: ${'⭐'.repeat(val)}`, KB.backHome());
});

/* ========= ADMIN PANEL ========= */
function stats() {
  const products = readArray(FILES.products);
  const orders = readArray(FILES.orders);
  const users  = readArray(FILES.users);
  const top = products.slice().sort((a,b)=>b.sold-a.sold)[0] || null;
  const byStatus = orders.reduce((a,o)=>(a[o.status]=(a[o.status]||0)+1,a),{new:0,processing:0,done:0,canceled:0});
  const revenue = orders.filter(o=>o.status==='done').reduce((s,o)=>s+o.finalPrice,0);
  return { products: products.length, published: products.filter(p=>p.published && !p.archived).length, archived: products.filter(p=>p.archived).length, orders: orders.length, users: users.length, top, byStatus, revenue };
}
bot.command('admin', (ctx) => {
  if (!isAdmin(ctx)) return;
  const s = stats();
  return ctx.reply(`👑 *Admin Panel*
Produk: ${s.products} (published: ${s.published}, archived: ${s.archived})
Orders: ${s.orders} (new:${s.byStatus.new}, proc:${s.byStatus.processing}, done:${s.byStatus.done}, cancel:${s.byStatus.canceled})
Users: ${s.users}
Top seller: ${s.top ? `${s.top.title} (${s.top.sold})` : '-'}
Pendapatan (done): Rp${s.revenue.toLocaleString('id-ID')}
`, {
    parse_mode: PARSE_MODE,
    ...Markup.inlineKeyboard([
      [Markup.button.callback('📦 Produk', 'adm:products'), Markup.button.callback('🧾 Orders', 'adm:orders:new:1')],
      [Markup.button.callback('👥 Users', 'adm:users:1'), Markup.button.callback('🎟️ Voucher', 'adm:vouchers')],
      [Markup.button.callback('📊 Laporan', 'adm:reports'), Markup.button.callback('🗂️ Backup/Export', 'adm:backup')],
      [Markup.button.callback('➕ Manual Order', 'adm:createorder')],
      [Markup.button.callback('🚫 Ban', 'adm:ban'), Markup.button.callback('✅ Unban', 'adm:unban')],
      [Markup.button.callback('⬅️ Tutup', 'menu:home')]
    ])
  });
});
bot.action('admin:back', (ctx) => isAdmin(ctx) && replaceWithNew(ctx, 'Kembali ke Admin. Ketik /admin untuk refresh.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Tutup', 'menu:home')]])));

/* --- Produk list --- */
bot.action('adm:products', (ctx) => {
  if (!isAdmin(ctx)) return;
  const products = readArray(FILES.products).sort((a,b)=> a.sortIndex - b.sortIndex || b.createdAt - a.createdAt);
  if (!products.length) return replaceWithNew(ctx, 'Belum ada produk.', Markup.inlineKeyboard([[Markup.button.callback('➕ Tambah', 'adm:add')],[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
  const rows = products.slice(0, 25).map(p => [Markup.button.callback(`${p.archived?'📦':''}${p.published?'🟢':'⚪'} ${p.title} (${p.stock})`, `adm:p:${p.id}`)]);
  rows.push([Markup.button.callback('➕ Tambah', 'adm:add'), Markup.button.callback('⬅️ Admin', 'admin:back')]);
  return replaceWithNew(ctx, 'Daftar produk:', Markup.inlineKeyboard(rows));
});

/* --- Produk detail & actions --- */
bot.action(/adm:p:([A-Za-z0-9\-_]+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const id = ctx.match[1];
  const p = readArray(FILES.products).find(x => x.id === id);
  if (!p) return replaceWithNew(ctx, 'Produk tidak ditemukan.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Produk', 'adm:products')]]));
  const txt = productDetailText(p) + `

ID: \`${p.id}\`
Status: ${p.published ? 'Published' : 'Draft'}${p.archived ? ' (Archived)' : ''}
SortIndex: ${p.sortIndex}
`;
  return replaceWithNew(ctx, txt, Markup.inlineKeyboard([
    [Markup.button.callback(p.published?'Unpublish':'Publish', `adm:toggle:${p.id}`), Markup.button.callback(p.archived?'Unarchive':'Archive', `adm:archive:${p.id}`), Markup.button.callback('Duplicate', `adm:dup:${p.id}`)],
    [Markup.button.callback('Judul', `adm:edit:title:${p.id}`), Markup.button.callback('Harga', `adm:edit:price:${p.id}`), Markup.button.callback('Promo%', `adm:edit:promoPct:${p.id}`)],
    [Markup.button.callback('Stok', `adm:edit:stock:${p.id}`), Markup.button.callback('Kategori', `adm:edit:cats:${p.id}`), Markup.button.callback('Sort', `adm:edit:sort:${p.id}`)],
    [Markup.button.callback('Highlight', `adm:edit:hl:${p.id}`), Markup.button.callback('📝 Template', `adm:edit:tpl:${p.id}`)],
    [Markup.button.callback('📦 Akun Stok', `adm:acc:${p.id}`)],
    [Markup.button.callback('🗑️ Hapus', `adm:del:${p.id}`)],
    [Markup.button.callback('⬅️ Kembali', 'adm:products')]
  ]));
});
bot.action(/adm:toggle:([A-Za-z0-9\-_]+)/, (ctx) => { if (!isAdmin(ctx)) return;
  const id = ctx.match[1]; const products = readArray(FILES.products);
  const i = products.findIndex(p => p.id === id); if (i === -1) return replaceWithNew(ctx, 'Produk tidak ditemukan.', KB.backHome());
  products[i].published = !products[i].published; writeJSON(FILES.products, products);
  logAdmin('toggle_publish', { id, to: products[i].published });
  return replaceWithNew(ctx, `Publish: ${products[i].published}`, Markup.inlineKeyboard([[Markup.button.callback('⬅️ Produk', 'adm:products')]]));
});
bot.action(/adm:archive:([A-Za-z0-9\-_]+)/, (ctx) => { if (!isAdmin(ctx)) return;
  const id = ctx.match[1]; const products = readArray(FILES.products);
  const i = products.findIndex(p => p.id === id); if (i === -1) return replaceWithNew(ctx, 'Produk tidak ditemukan.', KB.backHome());
  products[i].archived = !products[i].archived; writeJSON(FILES.products, products);
  logAdmin('toggle_archive', { id, to: products[i].archived });
  return replaceWithNew(ctx, `Archived: ${products[i].archived}`, Markup.inlineKeyboard([[Markup.button.callback('⬅️ Produk', 'adm:products')]]));
});
bot.action(/adm:dup:([A-Za-z0-9\-_]+)/, (ctx) => { if (!isAdmin(ctx)) return;
  const id = ctx.match[1]; const products = readArray(FILES.products);
  const p = products.find(x => x.id === id); if (!p) return replaceWithNew(ctx, 'Produk tidak ditemukan.', KB.backHome());
  const copy = { ...p, id: nanoid(10), title: p.title + ' (copy)', createdAt: Date.now(), sold: 0, ratingAvg: 0, ratingCount: 0 };
  products.push(copy); writeJSON(FILES.products, products); logAdmin('duplicate_product', { from: id, to: copy.id });
  return replaceWithNew(ctx, `Produk digandakan: ${copy.title}`, Markup.inlineKeyboard([[Markup.button.callback('⬅️ Produk', 'adm:products')]]));
});

// edit fields
function askField(ctx, field, prompt, id) {
  ctx.session.awaitEdit = { id, field };
  return replaceWithNew(ctx, prompt, Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', 'adm:products')]]));
}
bot.action(/adm:edit:(title|price|promoPct|stock|cats|sort|hl|tpl):([A-Za-z0-9\-_]+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const field = ctx.match[1], id = ctx.match[2];
  const prompts = {
    title: 'Masukkan judul baru:',
    price: 'Masukkan harga baru (angka):',
    promoPct:'Masukkan promo% (0-100):',
    stock: 'Masukkan stok baru (>=0):',
    cats:  'Masukkan kategori dipisah koma (mis: premium,topup):',
    sort:  'Masukkan sortIndex (angka kecil muncul duluan):',
    hl:    'Masukkan highlight dipisah baris (kirim teks multi-baris).',
    tpl:   'Kirim template delivery baru.\nGunakan placeholder: {{title}} dan {{account}}'
  };
  return askField(ctx, field, prompts[field], id);
});
bot.on('text', (ctx, next) => {
  if (isAdmin(ctx) && ctx.session?.awaitEdit) {
    const { id, field } = ctx.session.awaitEdit;
    const products = readArray(FILES.products);
    const i = products.findIndex(p => p.id === id);
    if (i === -1) { ctx.session.awaitEdit = null; return ctx.reply('Produk tidak ditemukan. /admin', { parse_mode: PARSE_MODE }); }
    const raw = ctx.message.text;

    if (field === 'title') products[i].title = raw.trim();
    if (field === 'price') { const v = Number(raw); if (Number.isNaN(v) || v < 0) return ctx.reply('Harga tidak valid.', { parse_mode: PARSE_MODE }); products[i].price = Math.round(v); }
    if (field === 'promoPct') { const v = Number(raw); if (Number.isNaN(v) || v < 0 || v > 100) return ctx.reply('Promo% 0–100.', { parse_mode: PARSE_MODE }); products[i].promoPct = Math.round(v); }
    if (field === 'stock') { const v = Number(raw); if (Number.isNaN(v) || v < 0) return ctx.reply('Stok >= 0.', { parse_mode: PARSE_MODE }); products[i].stock = Math.round(v); }
    if (field === 'cats')  products[i].categories = raw.split(',').map(s=>s.trim()).filter(Boolean);
    if (field === 'sort')  { const v = Number(raw); if (Number.isNaN(v)) return ctx.reply('sortIndex harus angka.', { parse_mode: PARSE_MODE }); products[i].sortIndex = Math.round(v); }
    if (field === 'hl')    products[i].highlight = raw.split('\n').map(s=>s.trim()).filter(Boolean);
    if (field === 'tpl')   products[i].templateDelivery = raw;

    writeJSON(FILES.products, products);
    logAdmin('edit_field', { id, field, to: products[i][field] });
    ctx.session.awaitEdit = null;
    return ctx.reply('OK, disimpan.', { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Produk', 'adm:products')]]) });
  }
  return next();
});
bot.action(/adm:del:([A-Za-z0-9\-_]+)/, (ctx) => { if (!isAdmin(ctx)) return;
  const id = ctx.match[1]; let products = readArray(FILES.products);
  if (!products.find(p=>p.id===id)) return replaceWithNew(ctx, 'Produk tidak ditemukan.', KB.backHome());
  products = products.filter(p => p.id !== id); writeJSON(FILES.products, products); logAdmin('delete_product', { id });
  return replaceWithNew(ctx, 'Produk dihapus.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Produk', 'adm:products')]]));
});

// tambah produk cepat
bot.action('adm:add', (ctx) => { if (!isAdmin(ctx)) return;
  ctx.session.awaitAdd = true;
  return replaceWithNew(ctx,
    'Kirim data produk (1 baris):\n`judul | kategori1,kategori2 | harga | stok | promo% | highlight1,highlight2`',
    Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', 'adm:products')]])
  );
});
bot.on('text', (ctx, next) => {
  if (isAdmin(ctx) && ctx.session?.awaitAdd) {
    ctx.session.awaitAdd = false;
    const [title, cats, priceStr, stockStr, promoStr, hlStr=''] = ctx.message.text.split('|').map(s=>s.trim());
    if (!title || !cats || !priceStr || !stockStr || !promoStr) return ctx.reply('Format salah. Coba lagi.', { parse_mode: PARSE_MODE });
    const price = Math.max(0, Math.round(Number(priceStr)));
    const stock = Math.max(0, Math.round(Number(stockStr)));
    const promoPct = Math.min(100, Math.max(0, Math.round(Number(promoStr))));
    const categories = cats.split(',').map(s=>s.trim()).filter(Boolean);
    const highlight  = hlStr ? hlStr.split(',').map(s=>s.trim()).filter(Boolean) : [];
    const products = readArray(FILES.products);
    const p = { id: nanoid(10), title, categories, price, stock, sold: 0, promoPct, ratingAvg: 0, ratingCount: 0, highlight, published: true, archived: false, sortIndex: products.length, createdAt: Date.now(), templateDelivery: "Produk: {{title}}\n{{account}}\n\nRules:\n- Garansi 7 hari.\n- Jangan sebar data akun." };
    products.push(p); writeJSON(FILES.products, products); logAdmin('add_product', { id: p.id, title: p.title });
    return ctx.reply(`✅ Produk ditambah: ${p.title}`, { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Produk', 'adm:products')]]) });
  }
  return next();
});

/* --- Accounts UI di produk --- */
bot.action(/adm:acc:([A-Za-z0-9\-_]+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const pid = ctx.match[1];
  const rows = readAcc(pid);
  const total = rows.length;
  const available = rows.filter(a => a.status==='available').length;
  const reserved  = rows.filter(a => a.status==='reserved').length;
  const delivered = rows.filter(a => a.status==='delivered').length;

  const text = `📦 *Akun Stok*\nProductID: \`${pid}\`\nTotal: ${total} | Available: ${available} | Reserved: ${reserved} | Delivered: ${delivered}`;
  return replaceWithNew(ctx, text, Markup.inlineKeyboard([
    [Markup.button.callback('➕ Tambah (batch)', `adm:acc:add:${pid}`)],
    [Markup.button.callback('📋 List Available', `adm:acc:list:${pid}:avail`), Markup.button.callback('📋 List Semua', `adm:acc:list:${pid}:all`)],
    [Markup.button.callback('🗑️ Hapus by ID', `adm:acc:del:${pid}`)],
    [Markup.button.callback('⬅️ Produk', `adm:p:${pid}`)]
  ]));
});
bot.action(/adm:acc:add:([A-Za-z0-9\-_]+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const pid = ctx.match[1];
  ctx.session.awaitAccAdd = pid;
  return replaceWithNew(ctx,
    'Kirim akun **multiline**.\nFormat tiap baris: `email|password|field3|...`\nContoh:\n`a@mail.com|pass123`\n`b@mail.com|pass456|note`\n\nKetik "batal" untuk batal.',
    Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', `adm:acc:${pid}`)]])
  );
});
bot.on('text', (ctx, next) => {
  if (isAdmin(ctx) && ctx.session?.awaitAccAdd) {
    const pid = ctx.session.awaitAccAdd; ctx.session.awaitAccAdd = null;
    const raw = ctx.message.text.trim();
    if (/^batal$/i.test(raw)) return ctx.reply('Batal menambah akun.', { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', `adm:acc:${pid}`)]]) });
    const lines = raw.split('\n').map(s=>s.trim()).filter(Boolean);
    if (!lines.length) return ctx.reply('Tidak ada baris yang valid.', { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', `adm:acc:${pid}`)]]) });
    const list = readAcc(pid);
    lines.forEach(line => {
      const tokens = parseAccountLine(line);
      if (tokens.length) list.push({ id: nanoid(10), tokens, status: 'available', createdAt: Date.now() });
    });
    writeAcc(pid, list);
    logAdmin('accounts_add_batch', { productId: pid, count: lines.length });
    return ctx.reply(`Ditambahkan: ${lines.length} akun.`, { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', `adm:acc:${pid}`)]]) });
  }
  return next();
});
bot.action(/adm:acc:list:([A-Za-z0-9\-_]+):(avail|all)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const pid = ctx.match[1], mode = ctx.match[2];
  const rows = readAcc(pid).filter(a => mode==='all' ? true : a.status==='available').slice(0, 20);
  if (!rows.length) return replaceWithNew(ctx, 'Tidak ada data untuk ditampilkan.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', `adm:acc:${pid}`)]]));
  const lines = rows.map(a => `• \`${a.id}\` — ${a.status}${a.status==='delivered'?` → ${a.deliveredToUserId}`:''}`);
  return replaceWithNew(ctx, `Daftar (${mode}):\n${lines.join('\n')}`, Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', `adm:acc:${pid}`)]]));
});
bot.action(/adm:acc:del:([A-Za-z0-9\-_]+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const pid = ctx.match[1];
  ctx.session.awaitAccDel = pid;
  return replaceWithNew(ctx, 'Kirim **ID akun** yang mau dihapus (1 per pesan). Ketik "batal" untuk batal.', Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', `adm:acc:${pid}`)]]));
});
bot.on('text', (ctx, next) => {
  if (isAdmin(ctx) && ctx.session?.awaitAccDel) {
    const pid = ctx.session.awaitAccDel;
    const input = ctx.message.text.trim();
    if (/^batal$/i.test(input)) { ctx.session.awaitAccDel = null; return ctx.reply('Batal.', { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', `adm:acc:${pid}`)]]) }); }
    const list = readAcc(pid);
    const before = list.length;
    const idx = list.findIndex(a => a.id === input);
    if (idx === -1) return ctx.reply('ID tidak ditemukan.', { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', `adm:acc:${pid}`)]]) });
    list.splice(idx, 1);
    writeAcc(pid, list);
    logAdmin('accounts_delete_one', { productId: pid, accountId: input });
    return ctx.reply(`Dihapus 1 akun. Total sekarang: ${list.length} (sebelum ${before}).`, { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Kembali', `adm:acc:${pid}`)]]) });
  }
  return next();
});

/* --- Orders --- */
bot.action(/adm:orders:(new|processing|done|canceled):(\d+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const status = ctx.match[1], page = Number(ctx.match[2] || 1);
  const orders = readArray(FILES.orders).filter(o => o.status === status).sort((a,b)=>b.ts-a.ts);
  if (!orders.length) return replaceWithNew(ctx, `Tidak ada order (${status}).`, Markup.inlineKeyboard([
    [Markup.button.callback('new', 'adm:orders:new:1'), Markup.button.callback('processing', 'adm:orders:processing:1'), Markup.button.callback('done', 'adm:orders:done:1'), Markup.button.callback('canceled', 'adm:orders:canceled:1')],
    [Markup.button.callback('⬅️ Admin', 'admin:back')]
  ]));
  const { items, pages } = paginate(orders, page, 10);
  const lines = items.map(o => `• ${shortID(o.id)} — ${o.title} — Rp${o.finalPrice.toLocaleString('id-ID')} — @${o.username || o.userId} — ${new Date(o.ts).toLocaleString('id-ID')}`);
  return replaceWithNew(ctx, `🧾 *Orders* (${status})\n${lines.join('\n')}`, Markup.inlineKeyboard([
    [Markup.button.callback('new','adm:orders:new:1'),Markup.button.callback('processing','adm:orders:processing:1'),Markup.button.callback('done','adm:orders:done:1'),Markup.button.callback('canceled','adm:orders:canceled:1')],
    pages > 1 ? [Markup.button.callback('◀️', `adm:orders:${status}:${Math.max(1, page-1)}`), Markup.button.callback(`${page}/${pages}`, 'noop'), Markup.button.callback('▶️', `adm:orders:${status}:${Math.min(pages, page+1)}`)] : [],
    [Markup.button.callback('🔍 Cari Order', 'adm:order:search')],
    [Markup.button.callback('⬅️ Admin', 'admin:back')]
  ]));
});
bot.action('adm:order:search', (ctx) => { if (!isAdmin(ctx)) return;
  ctx.session.awaitOrderSearch = true;
  return replaceWithNew(ctx, 'Kirim ID (penuh/pendek) atau username:', Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', 'admin:back')]]));
});
bot.on('text', (ctx, next) => {
  if (isAdmin(ctx) && ctx.session?.awaitOrderSearch) {
    ctx.session.awaitOrderSearch = false;
    const q = ctx.message.text.trim().toLowerCase();
    const orders = readArray(FILES.orders).filter(o =>
      o.id.toLowerCase().includes(q) || shortID(o.id).toLowerCase().includes(q) || (o.username || '').toLowerCase().includes(q)
    ).slice(0, 20);
    if (!orders.length) return ctx.reply('Tidak ada hasil.', { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]) });
    const rows = orders.map(o => [Markup.button.callback(`${shortID(o.id)} — ${o.title} — ${o.status}`, `adm:o:${o.id}`)]);
    rows.push([Markup.button.callback('⬅️ Admin', 'admin:back')]);
    return ctx.reply('Hasil pencarian order:', { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard(rows) });
  }
  return next();
});
bot.action(/adm:o:([A-Za-z0-9\-_]+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const id = ctx.match[1];
  const o = readArray(FILES.orders).find(x => x.id === id);
  if (!o) return replaceWithNew(ctx, 'Order tidak ditemukan.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
  const text = `ID: \`${o.id}\`
User: @${o.username || o.userId}
Produk: ${o.title}
Harga: Rp${o.finalPrice.toLocaleString('id-ID')}
Voucher: ${o.voucher || '-'}
Status: *${o.status}*
Tanggal: ${new Date(o.ts).toLocaleString('id-ID')}
Catatan: ${o.notes || '-'}
${o.delivery?.accountId ? `Reserved Acc: \`${o.delivery.accountId}\`` : ''}`;
  return replaceWithNew(ctx, text, Markup.inlineKeyboard([
    [Markup.button.callback('➡️ processing', `adm:o:status:${o.id}:processing`), Markup.button.callback('✅ done', `adm:o:status:${o.id}:done`), Markup.button.callback('❌ cancel', `adm:o:status:${o.id}:canceled`)],
    [Markup.button.callback('📦 Deliver Manual', `adm:o:deliver:${o.id}`), Markup.button.callback('🔓 Release Reserve', `adm:o:release:${o.id}`)],
    [Markup.button.callback('✏️ Notes', `adm:o:notes:${o.id}`), Markup.button.callback('↩️ Refund Stock', `adm:o:restock:${o.id}`)],
    [Markup.button.callback('⬅️ Admin', 'admin:back')]
  ]));
});
bot.action(/adm:o:status:([A-Za-z0-9\-_]+):(new|processing|done|canceled)/, async (ctx) => {
  if (!isAdmin(ctx)) return;
  const id = ctx.match[1], to = ctx.match[2];
  const orders = readArray(FILES.orders);
  const i = orders.findIndex(o => o.id === id);
  if (i === -1) return replaceWithNew(ctx, 'Order tidak ditemukan.', KB.backHome());

  // update status
  orders[i].status = to;
  writeJSON(FILES.orders, orders);
  logAdmin('order_status', { id, to });

  const ord = orders[i];
  const product = readArray(FILES.products).find(p => p.id === ord.productId);

  // helpers
  const renderTemplate = (tpl, ctxObj) =>
    (tpl || '').replace(/{{\s*title\s*}}/g, ctxObj.title || '').replace(/{{\s*account\s*}}/g, ctxObj.account || '').trim();

  if (to === 'canceled') {
    releaseReserved(ord.productId, ord.id);
    logAdmin('release_reserved_on_cancel', { orderId: ord.id, productId: ord.productId });
  }

  if (to === 'processing') {
    // ensure reserved
    const list = readAcc(ord.productId);
    const hasRes = list.some(a => a.status === 'reserved' && a.reservedByOrderId === ord.id);
    if (!hasRes) reserveOneAccount(ord.productId, ord.id);
  }

  if (to === 'done') {
    // pastikan ada akun
    if (!ord.delivery) ord.delivery = { type: 'auto', accountId: null };
    if (!ord.delivery.accountId) {
      const r = reserveOneAccount(ord.productId, ord.id);
      if (r) { ord.delivery.accountId = r.id; writeJSON(FILES.orders, orders); }
    }

    if (!ord.delivery.accountId) {
      try { await bot.telegram.sendMessage(ADMIN_IDS[0], `⚠️ Tidak ada stok akun untuk order ${shortID(ord.id)} (${ord.title}). Deliver manual diperlukan.`, { parse_mode: PARSE_MODE }); } catch {}
    } else {
      const acc = getAccount(ord.productId, ord.delivery.accountId);
      if (acc) {
        const pretty = prettyAccount(acc.tokens || []);
        const tpl = (product?.templateDelivery) || "Produk: {{title}}\n{{account}}";
        const text = renderTemplate(tpl, { title: ord.title, account: pretty });

        try {
          await bot.telegram.sendMessage(ord.userId, text, { parse_mode: PARSE_MODE });
          markDelivered(ord.productId, ord.id, ord.userId, ord.delivery.accountId);
          logAdmin('auto_delivered', { orderId: ord.id, accountId: ord.delivery.accountId });
          // prompt rating
          try {
            await bot.telegram.sendMessage(
              ord.userId,
              `Order *${ord.title}* selesai.\nBeri rating?`,
              { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[1,2,3,4,5].map(n => Markup.button.callback('⭐'.repeat(n), `rate:${ord.id}:${n}`))]) }
            );
          } catch {}
        } catch (e) {
          logAdmin('deliver_failed', { orderId: ord.id, error: String(e?.message || e) });
          try { await bot.telegram.sendMessage(ADMIN_IDS[0], `⚠️ Gagal kirim delivery ke user untuk order ${shortID(ord.id)}. Alasan: ${e?.message || e}`, { parse_mode: PARSE_MODE }); } catch {}
        }
      }
    }
    writeJSON(FILES.orders, orders);
  }

  return replaceWithNew(ctx, `Status order diubah ke *${to}*.`, Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
});
bot.action(/adm:o:deliver:([A-Za-z0-9\-_]+)/, async (ctx) => {
  if (!isAdmin(ctx)) return;
  const orderId = ctx.match[1];
  const orders = readArray(FILES.orders);
  const i = orders.findIndex(o => o.id === orderId);
  if (i === -1) return replaceWithNew(ctx, 'Order tidak ditemukan.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]));

  const ord = orders[i];
  const product = readArray(FILES.products).find(p => p.id === ord.productId);
  if (!ord.delivery) ord.delivery = { type: 'auto', accountId: null };
  if (!ord.delivery.accountId) {
    const r = reserveOneAccount(ord.productId, ord.id);
    if (r) { ord.delivery.accountId = r.id; writeJSON(FILES.orders, orders); }
  }
  if (!ord.delivery.accountId) {
    return replaceWithNew(ctx, 'Stok akun kosong. Tambahkan akun dulu di halaman produk.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
  }
  const acc = getAccount(ord.productId, ord.delivery.accountId);
  const pretty = prettyAccount(acc.tokens || []);
  const tpl = (product?.templateDelivery) || "Produk: {{title}}\n{{account}}";
  const text = tpl.replace(/{{\s*title\s*}}/g, ord.title).replace(/{{\s*account\s*}}/g, pretty).trim();

  try {
    await bot.telegram.sendMessage(ord.userId, text, { parse_mode: PARSE_MODE });
    markDelivered(ord.productId, ord.id, ord.userId, ord.delivery.accountId);
    updateOrderStatus(orderId, 'done');
    logAdmin('manual_delivered', { orderId, accountId: ord.delivery.accountId });
    return replaceWithNew(ctx, '✅ Akun dikirim ke user & order ditandai *done*.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
  } catch (e) {
    logAdmin('deliver_failed', { orderId, error: String(e?.message || e) });
    return replaceWithNew(ctx, '⚠️ Gagal kirim ke user. Coba ulang nanti.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
  }
});
bot.action(/adm:o:release:([A-Za-z0-9\-_]+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const orderId = ctx.match[1];
  const orders = readArray(FILES.orders);
  const ord = orders.find(o => o.id === orderId);
  if (!ord) return replaceWithNew(ctx, 'Order tidak ditemukan.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
  releaseReserved(ord.productId, ord.id);
  logAdmin('release_reserved_manual', { orderId });
  return replaceWithNew(ctx, '✅ Reservasi akun dilepas (kembali available).', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
});
bot.action(/adm:o:restock:([A-Za-z0-9\-_]+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const id = ctx.match[1];
  const orders = readArray(FILES.orders);
  const o = orders.find(x => x.id === id);
  if (!o) return replaceWithNew(ctx, 'Order tidak ditemukan.', KB.backHome());
  const products = readArray(FILES.products);
  const i = products.findIndex(p => p.id === o.productId);
  if (i !== -1) {
    products[i].stock += 1;
    products[i].sold = Math.max(0, products[i].sold - 1);
    writeJSON(FILES.products, products);
    logAdmin('restock_from_order', { orderId: id, productId: o.productId });
  }
  return replaceWithNew(ctx, 'Stok dikembalikan +1.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
});
bot.action(/adm:o:notes:([A-Za-z0-9\-_]+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  ctx.session.awaitOrderNotes = ctx.match[1];
  return replaceWithNew(ctx, 'Kirim catatan untuk order ini:', Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', 'admin:back')]]));
});
bot.on('text', (ctx, next) => {
  if (isAdmin(ctx) && ctx.session?.awaitOrderNotes) {
    const id = ctx.session.awaitOrderNotes; ctx.session.awaitOrderNotes = null;
    const orders = readArray(FILES.orders);
    const i = orders.findIndex(o => o.id === id);
    if (i === -1) return ctx.reply('Order tidak ditemukan.', { parse_mode: PARSE_MODE });
    orders[i].notes = ctx.message.text.trim();
    writeJSON(FILES.orders, orders);
    logAdmin('order_notes', { id });
    return ctx.reply('Catatan disimpan.', { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]) });
  }
  return next();
});

/* --- Manual Order quick --- */
bot.action('adm:createorder', (ctx) => {
  if (!isAdmin(ctx)) return;
  ctx.session.awaitCreateOrder = true;
  return replaceWithNew(ctx,
    'Kirim data order (1 baris):\n`userId | productId | hargaOverride(opsional) | status(new|processing|done, opsional) | deliverNow(y/n, opsional)`\n\nContoh:\n`123456789 | PRODID | 15000 | done | y`',
    Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', 'admin:back')]])
  );
});
bot.on('text', async (ctx, next) => {
  if (isAdmin(ctx) && ctx.session?.awaitCreateOrder) {
    ctx.session.awaitCreateOrder = false;
    const [userIdRaw, productId, priceStr, statusRaw, deliverFlag] = ctx.message.text.split('|').map(s=>s.trim());
    if (!userIdRaw || !productId) return ctx.reply('Format tidak valid. Minimal isi `userId | productId`.', { parse_mode: PARSE_MODE });

    const userId = String(userIdRaw);
    const products = readArray(FILES.products);
    const p = products.find(pp => pp.id === productId);
    if (!p) return ctx.reply('productId tidak ditemukan.', { parse_mode: PARSE_MODE });
    if (p.stock <= 0) return ctx.reply('Stok produk kosong.', { parse_mode: PARSE_MODE });

    const priceOverride = priceStr ? Math.max(0, Math.round(Number(priceStr))) : null;
    const finalPrice = priceOverride ?? priceAfterPromo(p, null);
    const status = (statusRaw || 'new').toLowerCase();
    const orderId = nanoid(10);

    // stock adjust
    const idx = products.findIndex(pp => pp.id === productId);
    products[idx].stock -= 1; products[idx].sold += 1; writeJSON(FILES.products, products);

    const orders = readArray(FILES.orders);
    const order = {
      id: orderId, userId, username: null,
      productId: p.id, title: p.title, basePrice: p.price, voucher: null,
      finalPrice, status, ts: Date.now(), rated: false, rating: null, notes: '', delivery: { type: 'auto', accountId: null }
    };
    // reserve
    const r = reserveOneAccount(p.id, orderId);
    if (r) order.delivery.accountId = r.id;
    orders.push(order); writeJSON(FILES.orders, orders);

    // user record
    const users = readArray(FILES.users);
    const uidx = users.findIndex(u => u.userId === userId);
    if (uidx === -1) users.push({ userId, username: null, orders: [orderId], createdAt: Date.now(), totalSpent: finalPrice });
    else { users[uidx].orders.push(orderId); users[uidx].totalSpent = (users[uidx].totalSpent||0) + finalPrice; }
    writeJSON(FILES.users, users);

    // deliver?
    const wantDeliver = (deliverFlag || '').toLowerCase() === 'y' || status === 'done';
    if (wantDeliver) {
      if (!order.delivery.accountId) {
        const r2 = reserveOneAccount(p.id, orderId);
        if (r2) { order.delivery.accountId = r2.id; writeJSON(FILES.orders, orders); }
      }
      if (order.delivery.accountId) {
        const acc = getAccount(p.id, order.delivery.accountId);
        const pretty = prettyAccount(acc.tokens || []);
        const tpl = (p?.templateDelivery) || "Produk: {{title}}\n{{account}}";
        const text = tpl.replace(/{{\s*title\s*}}/g, order.title).replace(/{{\s*account\s*}}/g, pretty).trim();
        try { await bot.telegram.sendMessage(userId, text, { parse_mode: PARSE_MODE }); markDelivered(p.id, orderId, userId, order.delivery.accountId); if (status !== 'done') updateOrderStatus(orderId, 'done'); } catch {}
      }
    }

    try { await ctx.telegram.sendMessage(ADMIN_IDS[0], `🆕 Manual Order dibuat: \`${orderId}\` untuk user ${userId}`, { parse_mode: PARSE_MODE }); } catch {}
    return ctx.reply(`✅ Manual order dibuat.\nID: \`${orderId}\`\nStatus: *${wantDeliver ? 'done' : status}*`, { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]) });
  }
  return next();
});

/* --- Users & Ban --- */
bot.action(/adm:users:(\d+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const page = Number(ctx.match[1] || 1);
  const users = readArray(FILES.users).sort((a,b)=> (b.orders?.length||0) - (a.orders?.length||0));
  if (!users.length) return replaceWithNew(ctx, 'Belum ada user.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
  const per = 10;
  const start = (page-1)*per;
  const slice = users.slice(start, start+per);
  const pages = Math.max(1, Math.ceil(users.length/per));
  const rows = slice.map(u => [Markup.button.callback(`${u.username?('@'+u.username):u.userId} — ${u.orders?.length||0} order — Rp${(u.totalSpent||0).toLocaleString('id-ID')}`, `adm:u:${u.userId}`)]);
  if (pages > 1) rows.push([Markup.button.callback('◀️', `adm:users:${Math.max(1, page-1)}`), Markup.button.callback(`${page}/${pages}`, 'noop'), Markup.button.callback('▶️', `adm:users:${Math.min(pages, page+1)}`)]);
  rows.push([Markup.button.callback('⬅️ Admin', 'admin:back')]);
  return replaceWithNew(ctx, 'Daftar users:', Markup.inlineKeyboard(rows));
});
bot.action(/adm:u:([0-9]+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const id = ctx.match[1];
  const users = readArray(FILES.users);
  const u = users.find(x => x.userId === id);
  if (!u) return replaceWithNew(ctx, 'User tidak ditemukan.', Markup.inlineKeyboard([[Markup.button.callback('⬅️ Users', 'adm:users:1')]]));
  const orders = readArray(FILES.orders).filter(o => o.userId === id).sort((a,b)=>b.ts-a.ts).slice(0, 10);
  const lines = orders.map(o => `• ${shortID(o.id)} — ${o.title} — ${o.status}`);
  const banned = isBanned(id);
  const text = `👤 User: ${u.username ? '@'+u.username : u.userId}
Total order: ${u.orders?.length||0}
Total belanja: Rp${(u.totalSpent||0).toLocaleString('id-ID')}
Banned: ${banned ? 'Ya' : 'Tidak'}

Order terbaru:
${lines.join('\n') || '-'}
`;
  return replaceWithNew(ctx, text, Markup.inlineKeyboard([[Markup.button.callback(banned?'Unban':'Ban', `adm:toggleban:${id}`)],[Markup.button.callback('⬅️ Users', 'adm:users:1')]]));
});
bot.action(/adm:toggleban:([0-9]+)/, (ctx) => {
  if (!isAdmin(ctx)) return;
  const id = String(ctx.match[1]);
  let bans = readArray(FILES.bans);
  const idx = bans.indexOf(id);
  if (idx === -1) bans.push(id); else bans.splice(idx,1);
  writeJSON(FILES.bans, bans);
  logAdmin('toggle_ban', { userId: id, banned: bans.includes(id) });
  return replaceWithNew(ctx, `Ban status: ${bans.includes(id) ? 'Banned' : 'Unbanned'}`, Markup.inlineKeyboard([[Markup.button.callback('⬅️ Users', 'adm:users:1')]]));
});
bot.action('adm:ban',   (ctx) => { if (!isAdmin(ctx)) return; ctx.session.awaitBan = true;   return replaceWithNew(ctx, 'Kirim user ID untuk ban:', Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', 'admin:back')]])); });
bot.action('adm:unban', (ctx) => { if (!isAdmin(ctx)) return; ctx.session.awaitUnban = true; return replaceWithNew(ctx, 'Kirim user ID untuk unban:', Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', 'admin:back')]])); });
bot.on('text', (ctx, next) => {
  if (isAdmin(ctx) && ctx.session?.awaitBan)   { ctx.session.awaitBan=false;   const id = ctx.message.text.trim(); let bans = readArray(FILES.bans); if (!bans.includes(id)) bans.push(id); writeJSON(FILES.bans, bans); logAdmin('ban_user', { userId:id });   return ctx.reply(`User ${id} diban.`, { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]) }); }
  if (isAdmin(ctx) && ctx.session?.awaitUnban) { ctx.session.awaitUnban=false; const id = ctx.message.text.trim(); let bans = readArray(FILES.bans).filter(b=>b!==id); writeJSON(FILES.bans, bans); logAdmin('unban_user',{ userId:id }); return ctx.reply(`User ${id} di-unban.`, { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]) }); }
  return next();
});

/* --- Vouchers --- */
bot.action('adm:vouchers', (ctx) => {
  if (!isAdmin(ctx)) return;
  const vouchers = readArray(FILES.vouchers).slice(-50).reverse();
  const lines = vouchers.map(v => `• ${v.code} — ${v.type}:${v.value} — used ${v.usedCount||0}/${v.maxUses||'∞'}`);
  return replaceWithNew(ctx, `🎟️ *Vouchers*\n${lines.join('\n') || '-'}`, Markup.inlineKeyboard([[Markup.button.callback('➕ Tambah', 'adm:v:add'), Markup.button.callback('🗑️ Hapus', 'adm:v:del')],[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
});
bot.action('adm:v:add', (ctx) => { if (!isAdmin(ctx)) return; ctx.session.awaitAddVoucher = true; return replaceWithNew(ctx, 'Format: `CODE | percent|amount | value | maxUses(opsional)`\nContoh: `HEMAT10 | percent | 10 | 100`', Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', 'adm:vouchers')]]) ); });
bot.action('adm:v:del', (ctx) => { if (!isAdmin(ctx)) return; ctx.session.awaitDelVoucher = true; return replaceWithNew(ctx, 'Kirim CODE voucher yang mau dihapus:', Markup.inlineKeyboard([[Markup.button.callback('❌ Batal', 'adm:vouchers')]]) ); });
bot.on('text', (ctx, next) => {
  if (isAdmin(ctx) && ctx.session?.awaitAddVoucher) {
    ctx.session.awaitAddVoucher = false;
    const raw = ctx.message.text.trim();
    const [code, type, valueStr, maxUsesStr] = raw.split('|').map(s=>s.trim());
    if (!code || !type || !valueStr) return ctx.reply('Format salah.', { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]) });
    const value = Math.round(Number(valueStr)); const maxUses = maxUsesStr ? Math.round(Number(maxUsesStr)) : null;
    const vouchers = readArray(FILES.vouchers);
    if (vouchers.find(v=>v.code.toUpperCase()===code.toUpperCase())) return ctx.reply('Kode sudah ada.', { parse_mode: PARSE_MODE });
    vouchers.push({ code: code.toUpperCase(), type: type.toLowerCase(), value, maxUses, usedCount: 0, createdAt: Date.now() });
    writeJSON(FILES.vouchers, vouchers); logAdmin('add_voucher', { code });
    return ctx.reply('Voucher ditambah.', { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Vouchers', 'adm:vouchers')]]) });
  }
  if (isAdmin(ctx) && ctx.session?.awaitDelVoucher) {
    ctx.session.awaitDelVoucher = false;
    const code = ctx.message.text.trim().toUpperCase();
    let vouchers = readArray(FILES.vouchers);
    const before = vouchers.length; vouchers = vouchers.filter(v => v.code !== code);
    writeJSON(FILES.vouchers, vouchers); logAdmin('delete_voucher', { code });
    return ctx.reply(before === vouchers.length ? 'Kode tidak ditemukan.' : 'Voucher dihapus.', { parse_mode: PARSE_MODE, ...Markup.inlineKeyboard([[Markup.button.callback('⬅️ Vouchers', 'adm:vouchers')]]) });
  }
  return next();
});

/* --- Reports / Backup / Export --- */
bot.action('adm:reports', (ctx) => {
  if (!isAdmin(ctx)) return;
  const orders = readArray(FILES.orders);
  const byDay = {};
  orders.forEach(o => {
    const d = new Date(o.ts).toISOString().slice(0,10);
    byDay[d] = byDay[d] || { count: 0, revenue: 0 };
    byDay[d].count += 1;
    if (o.status === 'done') byDay[d].revenue += o.finalPrice;
  });
  const days = Object.entries(byDay).sort((a,b)=>a[0].localeCompare(b[0]));
  const lines = days.slice(-14).map(([d, v]) => `${d}: ${'▮'.repeat(Math.min(20, v.count))} (${v.count} orders, Rp${v.revenue.toLocaleString('id-ID')})`);
  return replaceWithNew(ctx, `📊 *Laporan 14 hari terakhir*\n${lines.join('\n') || '-'}`, Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
});
function toCSV(rows){ if(!rows.length) return ''; const h=Object.keys(rows[0]); const esc=v=>v==null?'':(/[",\n]/.test(String(v))?`"${String(v).replace(/"/g,'""')}"`:String(v)); return [h.join(','),...rows.map(r=>h.map(x=>esc(r[x])).join(','))].join('\n'); }
bot.action('adm:backup', (ctx) => isAdmin(ctx) && replaceWithNew(ctx, 'Backup & Export:', Markup.inlineKeyboard([[Markup.button.callback('🗂️ Backup JSON', 'adm:backup:run'), Markup.button.callback('📤 Export Orders CSV', 'adm:export:orders')],[Markup.button.callback('⬅️ Admin', 'admin:back')]])));
bot.action('adm:backup:run', (ctx) => {
  if (!isAdmin(ctx)) return;
  const dest = path.join(BACKUP_DIR, `backup-${ts()}`); ensureDir(dest);
  [FILES.products, FILES.orders, FILES.users, FILES.logs, FILES.vouchers, FILES.bans].forEach(f => fs.copyFileSync(f, path.join(dest, path.basename(f))));
  const accFiles = fs.readdirSync(ACC_DIR).filter(n => n.startsWith('accounts_'));
  accFiles.forEach(n => fs.copyFileSync(path.join(ACC_DIR, n), path.join(dest, n)));
  logAdmin('backup', { dest });
  return replaceWithNew(ctx, `Backup selesai: ${path.basename(dest)}`, Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]]));
});
bot.action('adm:export:orders', async (ctx) => {
  if (!isAdmin(ctx)) return;
  const orders = readArray(FILES.orders).map(o => ({ id:o.id,userId:o.userId,username:o.username||'',productId:o.productId,title:o.title,basePrice:o.basePrice,voucher:o.voucher||'',finalPrice:o.finalPrice,status:o.status,ts:new Date(o.ts).toISOString() }));
  const csv = toCSV(orders); const filePath = path.join(EXPORT_DIR, `orders-${ts()}.csv`); fs.writeFileSync(filePath, csv); logAdmin('export_orders_csv', { filePath });
  try { await ctx.replyWithDocument({ source: filePath }); } catch { await replaceWithNew(ctx, `Export dibuat: ${path.basename(filePath)} (cek folder exports/)`, Markup.inlineKeyboard([[Markup.button.callback('⬅️ Admin', 'admin:back')]])); }
});

/* --- NOOP & Launch --- */
bot.action('noop', (ctx) => ctx.answerCbQuery(''));

function updateOrderStatus(orderId, to) {
  const orders = readArray(FILES.orders);
  const i = orders.findIndex(o => o.id === orderId);
  if (i !== -1) { orders[i].status = to; writeJSON(FILES.orders, orders); }
}

/* Errors & run */
bot.catch((err) => console.error('Bot error', err));
bot.launch().then(() => {
  console.log('🤖 Bot running.');
  console.log('Admin IDs:', ADMIN_IDS.join(', '));
  console.log('Data dir:', DATA_DIR);
});
process.once('SIGINT',  () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
