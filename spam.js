// bot.js
// Telegraf load-test (aman) — hanya kirim ke chat pemicu, bukan ke user lain.
// Jalankan: BOT_TOKEN=123:ABC node bot.js
import 'dotenv/config'; // <== ini buat load .env otomatis
import { Telegraf } from 'telegraf';

const BOT_TOKEN = process.env.BOT_TOKEN;
if (!BOT_TOKEN) {
  console.error('Set BOT_TOKEN env dulu.');
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);

// Konstanta keamanan
const MAX_COUNT = 1000000;          // batasi jumlah agar aman (tidak 1jt)
const MIN_DELAY_MS = 50;        // delay minimal agar tidak agresif
const MAX_DELAY_MS = 10_000;    // delay maksimal dari input
const PARALLEL = 10;             // paralel aman; dinaikkan >> risiko FloodWait
const TASKS = new Map();        // chatId -> { cancel: boolean, sent: number, total: number, running: number }

function sleep(ms) {
  return new Promise(res => setTimeout(res, ms));
}

async function sendWithFloodHandling(ctx, text) {
  while (true) {
    try {
      await ctx.reply(text, { disable_notification: true });
      return;
    } catch (err) {
      // Telegraf/Telegram error 429: Flood control
      const e = err?.response;
      const retry = e?.parameters?.retry_after;
      if (e?.error_code === 429 && retry) {
        await sleep((retry + 1) * 1000);
        continue;
      }
      // Error lain: lempar ke atas agar dicatat & lanjut
      throw err;
    }
  }
}

bot.start(ctx => ctx.reply('Halo! Pakai /test teks|jumlah|delay_ms (hanya di chat ini), /cancel, /status'));

bot.command('status', async (ctx) => {
  const id = ctx.chat.id;
  const task = TASKS.get(id);
  if (!task) return ctx.reply('Tidak ada tugas berjalan.');
  return ctx.reply(`Status: ${task.sent}/${task.total} terkirim. Sedang berjalan: ${task.running}`);
});

bot.command('cancel', async (ctx) => {
  const id = ctx.chat.id;
  const task = TASKS.get(id);
  if (!task) return ctx.reply('Tidak ada tugas untuk dibatalkan.');
  task.cancel = true;
  return ctx.reply('Tugas dibatalkan. Menunggu batch yang sedang berjalan selesai.');
});

bot.command('test', async (ctx) => {
  const id = ctx.chat.id;

  // Cegah tumpang tindih
  if (TASKS.get(id)?.running > 0) {
    return ctx.reply('Masih ada tugas berjalan. /cancel dulu atau tunggu selesai.');
  }

  // Parse argumen
  const raw = ctx.message.text.replace(/^\/test(@\w+)?\s*/i, '');
  const [textRaw, countRaw, delayRaw] = raw.split('|').map(s => (s ?? '').trim());

  if (!textRaw || !countRaw || !delayRaw) {
    return ctx.reply('Format salah. Contoh: /test Halo|100|200');
  }

  let count = Number(countRaw);
  let delay = Number(delayRaw);

  if (!Number.isFinite(count) || count <= 0) return ctx.reply('Jumlah harus angka > 0.');
  if (!Number.isFinite(delay) || delay < 0) return ctx.reply('Delay harus angka >= 0.');

  // Terapkan batas aman
  if (count > MAX_COUNT) count = MAX_COUNT;
  if (delay < MIN_DELAY_MS) delay = MIN_DELAY_MS;
  if (delay > MAX_DELAY_MS) delay = MAX_DELAY_MS;

  TASKS.set(id, { cancel: false, sent: 0, total: count, running: 0 });

  await ctx.reply(`Mulai test di chat ini.\nTeks: "${textRaw}"\nJumlah: ${count}\nDelay: ~${delay}ms\nParalel: ${PARALLEL}\nGunakan /status untuk cek dan /cancel untuk berhenti.`);

  // Producer-Consumer sederhana dengan paralelisme terbatas
  const task = TASKS.get(id);

  // Generator indeks
  let nextIndex = 0;
  const next = () => (nextIndex < count ? nextIndex++ : null);

  const worker = async () => {
    task.running++;
    try {
      while (true) {
        if (task.cancel) break;
        const idx = next();
        if (idx === null) break;

        // kirim
        try {
          await sendWithFloodHandling(ctx, textRaw);
          task.sent++;
        } catch (e) {
          // Catat error dan lanjut
          console.warn('Send error:', e?.response?.description || e?.message || e);
          // jeda kecil supaya tidak tight loop pada error
          await sleep(500);
        }

        // jeda antar pesan (delay dasar; FloodWait ditangani di sendWithFloodHandling)
        if (delay > 0) await sleep(delay);
      }
    } finally {
      task.running--;
    }
  };

  // Jalankan worker paralel
  const workers = Array.from({ length: PARALLEL }, () => worker());
  await Promise.all(workers);

  const finalTask = TASKS.get(id);
  await ctx.reply(`Selesai. Terkirim: ${finalTask.sent}/${finalTask.total}${finalTask.cancel ? ' (dibatalkan)' : ''}.`);
  TASKS.delete(id);
});

bot.catch((err, ctx) => {
  console.error('Bot error:', err);
  ctx?.reply?.('Terjadi error tak terduga.');
});

bot.launch().then(() => {
  console.log('Bot berjalan.');
});

// Graceful stop (opsional untuk hosting yang benar)
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
