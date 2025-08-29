const { Telegraf, Markup } = require('telegraf');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

const BOT_TOKEN = '7833437304:AAFxr4MoaThoSWTmGV8zFK115uxmttBrIVw';
const bot = new Telegraf(BOT_TOKEN);

// File untuk menyimpan data
const DATA_FILE = path.join(__dirname, 'emails.json');

// Storage untuk email yang dibuat
let createdEmails = [];
let monitoringInterval = null;
let lastCheckTime = null;
let availableDomains = [];
let sentEmails = new Set();
let monitoringIntervalSeconds = 30;
let receivedEmails = [];

// Base URL API
const API_BASE = 'https://api.expressmail.app';

// State management untuk user sessions
const userStates = new Map();

// Logging optimization
let lastSaveTime = 0;
let pendingChanges = false;
const SAVE_THROTTLE_MS = 3000;
const DOMAIN_RELOAD_THROTTLE_MS = 60000;
let lastDomainLoadTime = 0;

// Cache untuk email address yang sudah di-resolve
const emailAddressCache = new Map();

// ===========================================
// HELPER FUNCTIONS
// ===========================================

function formatEmailField(field) {
    if (typeof field === 'object' && field !== null) {
        return field.address || field.name || field.email || 'Tidak diketahui';
    } else if (typeof field === 'string') {
        return field;
    } else {
        return 'Tidak diketahui';
    }
}

function formatDate(dateString) {
    try {
        const date = new Date(dateString);
        return date.toLocaleString('id-ID', {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
        });
    } catch (error) {
        return dateString || 'Tidak diketahui';
    }
}

function formatDateOnly(dateString) {
    try {
        const date = new Date(dateString);
        return date.toLocaleDateString('id-ID', {
            year: 'numeric',
            month: 'long',
            day: 'numeric'
        });
    } catch (error) {
        return dateString || 'Tidak diketahui';
    }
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
    const diffTime = expiry - now;
    const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
    return diffDays;
}

function generateEmailId(emailData) {
    const to = formatEmailField(emailData.to);
    const from = formatEmailField(emailData.from);
    const subject = emailData.subject || '';
    const date = emailData.date || '';
    return `${to}_${from}_${subject}_${date}`.replace(/[^a-zA-Z0-9]/g, '_');
}

// PERBAIKAN: Fungsi untuk mendapatkan alamat email dengan caching dan minimal logging
function getActualEmailAddress(emailData, createdEmailsList) {
    // Buat cache key dari email data
    const cacheKey = JSON.stringify(emailData.to);
    
    // Cek cache terlebih dahulu
    if (emailAddressCache.has(cacheKey)) {
        return emailAddressCache.get(cacheKey);
    }
    
    let targetEmail = null;
    
    if (emailData.to) {
        if (typeof emailData.to === 'string') {
            targetEmail = emailData.to;
        } else if (emailData.to.address) {
            targetEmail = emailData.to.address;
        } else if (emailData.to.email) {
            targetEmail = emailData.to.email;
        } else if (Array.isArray(emailData.to) && emailData.to.length > 0) {
            const firstTo = emailData.to[0];
            if (typeof firstTo === 'string') {
                targetEmail = firstTo;
            } else if (firstTo.address) {
                targetEmail = firstTo.address;
            } else if (firstTo.email) {
                targetEmail = firstTo.email;
            }
        }
    }
    
    // Fallback: coba cocokkan dengan token
    if (!targetEmail && emailData.token) {
        const matchedEmail = createdEmailsList.find(email => email.token === emailData.token);
        if (matchedEmail) {
            targetEmail = matchedEmail.email;
        }
    }
    
    // Fallback final
    if (!targetEmail) {
        targetEmail = createdEmailsList.length > 0 ? createdEmailsList[0].email : 'Tidak diketahui';
    }
    
    // Simpan ke cache
    emailAddressCache.set(cacheKey, targetEmail);
    
    return targetEmail;
}

// Fungsi untuk membersihkan dan mempersingkat konten email
function cleanEmailContent(content) {
    if (!content) return 'Pesan kosong';
    
    const MAX_LENGTH = 2000;
    const urlPattern = /https?:\/\/[^\s<>"']+/g;
    
    let cleaned = content.replace(urlPattern, (url) => {
        url = url.replace(/[.,;:!?)]$/, '');
        const domainMatch = url.match(/https?:\/\/([^\/]+)/);
        const domain = domainMatch ? domainMatch[1] : 'link';
        let displayText = domain;
        if (displayText.length > 30) {
            displayText = displayText.substring(0, 27) + '...';
        }
        return `<a href="${url}">${displayText}</a>`;
    });
    
    cleaned = cleaned
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
    
    cleaned = cleaned.replace(/\s+/g, ' ').trim();
    
    if (cleaned.length > MAX_LENGTH) {
        cleaned = cleaned.substring(0, MAX_LENGTH) + '...\n\n[📄 Pesan dipotong karena terlalu panjang]';
    }
    
    return cleaned;
}

function formatEmailSummary(emailData) {
    const to = getActualEmailAddress(emailData, createdEmails);
    const from = formatEmailField(emailData.from);
    const subject = emailData.subject || 'Tanpa Subjek';
    const date = formatDate(emailData.date);
    
    return `📧 <b>${subject}</b>\n` +
           `👤 <code>${from}</code> → <code>${to}</code>\n` +
           `📅 <i>${date}</i>`;
}

// ===========================================
// FIXED DATA MANAGEMENT
// ===========================================

function loadData() {
    try {
        if (fs.existsSync(DATA_FILE)) {
            const rawData = fs.readFileSync(DATA_FILE, 'utf8');
            const data = JSON.parse(rawData);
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
    } catch (error) {
        console.error('❌ Error loading data:', error);
        createdEmails = [];
        lastCheckTime = null;
        sentEmails = new Set();
        receivedEmails = [];
    }
}

function saveData() {
    pendingChanges = true;
    const now = Date.now();
    if (now - lastSaveTime < SAVE_THROTTLE_MS) {
        return;
    }
    saveDataNow();
}

function saveDataNow() {
    try {
        const data = {
            emails: createdEmails,
            lastCheckTime: lastCheckTime ? lastCheckTime.toISOString() : null,
            sentEmails: Array.from(sentEmails),
            receivedEmails: receivedEmails,
            monitoringIntervalSeconds: monitoringIntervalSeconds,
            savedAt: new Date().toISOString()
        };
        
        fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf8');
        lastSaveTime = Date.now();
        pendingChanges = false;
        
        // Minimal logging - hanya jika ada perubahan signifikan
        if (pendingChanges && (createdEmails.length > 0 || receivedEmails.length > 0)) {
            console.log(`💾 Data tersimpan: ${createdEmails.length} email, ${receivedEmails.length} inbox`);
        }
    } catch (error) {
        console.error('❌ Error saving data:', error);
    }
}

async function loadDomains() {
    const now = Date.now();
    if (now - lastDomainLoadTime < DOMAIN_RELOAD_THROTTLE_MS && availableDomains.length > 0) {
        return true;
    }
    
    try {
        const response = await axios.get(`${API_BASE}/v2/domains`);
        availableDomains = response.data.data.primary;
        lastDomainLoadTime = now;
        console.log(`🌐 ${availableDomains.length} domain tersedia`);
        return true;
    } catch (error) {
        console.error('❌ Error loading domains:', error);
        return false;
    }
}

// Initialize
loadData();
loadDomains();

// ===========================================
// INLINE KEYBOARDS
// ===========================================

const mainMenuKeyboard = () => {
    return Markup.inlineKeyboard([
        [
            Markup.button.callback('📧 Lihat Email', 'view_emails'),
            Markup.button.callback('➕ Buat Email', 'create_email')
        ],
        [
            Markup.button.callback('📨 Inbox', 'view_inbox'),
            Markup.button.callback('👁️ Monitor', 'toggle_monitor')
        ],
        [
            Markup.button.callback('🌐 Domain', 'view_domains'),
            Markup.button.callback('📊 Status', 'show_status')
        ],
        [
            Markup.button.callback('🔄 Backup', 'backup_data'),
            Markup.button.callback('🗑️ Clear', 'clear_all')
        ],
        [
            Markup.button.callback('❓ Help', 'show_help')
        ]
    ]);
};

const backToMainKeyboard = () => {
    return Markup.inlineKeyboard([
        [Markup.button.callback('🏠 Menu Utama', 'main_menu')]
    ]);
};

// ===========================================
// FORMAT FUNCTIONS
// ===========================================

function formatMainMenu() {
    const monitorStatus = monitoringInterval ? '🟢 Aktif' : '🔴 Nonaktif';
    
    return `<b>🤖 Email Monitor Bot</b>\n\n` +
           `<b>📊 Status Dashboard:</b>\n` +
           `• Email tersimpan: <b>${createdEmails.length}</b>\n` +
           `• Email diterima: <b>${receivedEmails.length}</b>\n` +
           `• Monitor: <b>${monitorStatus}</b>\n` +
           `• Interval: <b>${monitoringIntervalSeconds} detik</b>\n` +
           `• Domain tersedia: <b>${availableDomains.length}</b>\n` +
           `• Last check: <i>${lastCheckTime ? lastCheckTime.toLocaleString('id-ID') : 'Belum pernah'}</i>\n\n` +
           `<i>Pilih menu di bawah untuk melanjutkan:</i>`;
}

function formatNewEmail(emailData) {
    const to = getActualEmailAddress(emailData, createdEmails);
    const from = formatEmailField(emailData.from);
    const subject = emailData.subject || 'Tanpa Subjek';
    const date = formatDate(emailData.date);
    const body = cleanEmailContent(emailData.body || emailData.text || emailData.html || '');
    
    const baseMessage = `<b>📬 Email Baru Masuk!</b>\n\n` +
                       `<b>Kepada:</b> <code>${to}</code>\n` +
                       `<b>Dari:</b> <code>${from}</code>\n` +
                       `<b>Subjek:</b> <b>${subject}</b>\n` +
                       `<b>Tanggal:</b> <i>${date}</i>\n\n` +
                       `<b>Isi Pesan:</b>\n<blockquote>`;
    
    const maxBodyLength = 3500 - baseMessage.length - 50;
    
    let finalBody = body;
    if (finalBody.length > maxBodyLength) {
        finalBody = finalBody.substring(0, maxBodyLength) + '...\n\n[📄 Pesan dipotong]';
    }
    
    return baseMessage + finalBody + '</blockquote>';
}

function formatEmailDetail(emailData) {
    const to = getActualEmailAddress(emailData, createdEmails);
    const from = formatEmailField(emailData.from);
    const subject = emailData.subject || 'Tanpa Subjek';
    const date = formatDate(emailData.date);
    const body = cleanEmailContent(emailData.body || emailData.text || emailData.html || '');
    
    return `<b>📧 Detail Email</b>\n\n` +
           `<b>Kepada:</b> <code>${to}</code>\n` +
           `<b>Dari:</b> <code>${from}</code>\n` +
           `<b>Subjek:</b> <b>${subject}</b>\n` +
           `<b>Tanggal:</b> <i>${date}</i>\n\n` +
           `<b>Isi Pesan:</b>\n<blockquote>${body}</blockquote>`;
}

// ===========================================
// BOT COMMANDS
// ===========================================

bot.start(async (ctx) => {
    try {
        const message = formatMainMenu();
        await ctx.reply(message, {
            parse_mode: 'HTML',
            reply_markup: mainMenuKeyboard().reply_markup
        });
    } catch (error) {
        console.error('Error in start command:', error);
        await ctx.reply('❌ Terjadi kesalahan saat memulai bot');
    }
});

bot.help(async (ctx) => {
    try {
        const message = formatMainMenu();
        await ctx.reply(message, {
            parse_mode: 'HTML',
            reply_markup: mainMenuKeyboard().reply_markup
        });
    } catch (error) {
        console.error('Error in help command:', error);
        await ctx.reply('❌ Terjadi kesalahan');
    }
});

// ===========================================
// INLINE BUTTON HANDLERS
// ===========================================

// Main Menu Handler
bot.action('main_menu', async (ctx) => {
    try {
        const message = formatMainMenu();
        await ctx.editMessageText(message, {
            parse_mode: 'HTML',
            reply_markup: mainMenuKeyboard().reply_markup
        });
        await ctx.answerCbQuery();
    } catch (error) {
        console.error('Error in main_menu:', error);
        await ctx.answerCbQuery('❌ Terjadi kesalahan');
    }
});

// View Emails Handler
bot.action('view_emails', async (ctx) => {
    try {
        let message;
        let keyboard;
        
        if (createdEmails.length === 0) {
            message = '<b>📭 Tidak ada email tersimpan</b>\n\nKlik "Buat Email" untuk membuat email baru';
            keyboard = Markup.inlineKeyboard([
                [Markup.button.callback('➕ Buat Email', 'create_email')],
                [Markup.button.callback('🏠 Menu Utama', 'main_menu')]
            ]);
        } else {
            message = `<b>📧 Daftar Email Tersimpan (${createdEmails.length})</b>\n\n`;
            
            createdEmails.forEach((email, index) => {
                const createdDate = email.createdAt ? new Date(email.createdAt).toLocaleDateString('id-ID') : 'Unknown';
                const expiryDate = email.expiryDate ? new Date(email.expiryDate) : null;
                const remainingDays = expiryDate ? getRemainingDays(expiryDate) : 0;
                const inboxCount = receivedEmails.filter(e => getActualEmailAddress(e, createdEmails) === email.email).length;
                
                let expiryStatus = '';
                if (expiryDate) {
                    if (remainingDays > 7) {
                        expiryStatus = `🟢 ${remainingDays} hari lagi`;
                    } else if (remainingDays > 0) {
                        expiryStatus = `🟡 ${remainingDays} hari lagi`;
                    } else {
                        expiryStatus = `🔴 Expired`;
                    }
                }
                
                message += `<b>${index + 1}.</b> <code>${email.email}</code>\n`;
                message += `<i>Dibuat:</i> ${createdDate} | <i>Inbox:</i> ${inboxCount} email\n`;
                if (expiryStatus) {
                    message += `<i>Status:</i> ${expiryStatus}\n`;
                }
                message += `\n`;
            });
            
            keyboard = Markup.inlineKeyboard([
                [
                    Markup.button.callback('🔄 Refresh', 'view_emails'),
                    Markup.button.callback('➕ Buat Baru', 'create_email')
                ],
                [
                    Markup.button.callback('📨 Lihat Inbox', 'view_inbox'),
                    Markup.button.callback('🏠 Menu Utama', 'main_menu')
                ]
            ]);
        }
        
        await ctx.editMessageText(message, {
            parse_mode: 'HTML',
            reply_markup: keyboard.reply_markup
        });
        await ctx.answerCbQuery();
    } catch (error) {
        console.error('Error in view_emails:', error);
        await ctx.answerCbQuery('❌ Terjadi kesalahan');
    }
});

// View Inbox Handler
bot.action('view_inbox', async (ctx) => {
    try {
        if (createdEmails.length === 0) {
            await ctx.editMessageText(
                '<b>📭 Tidak ada email tersimpan</b>\n\nBuat email terlebih dahulu',
                {
                    parse_mode: 'HTML',
                    reply_markup: Markup.inlineKeyboard([
                        [Markup.button.callback('➕ Buat Email', 'create_email')],
                        [Markup.button.callback('🏠 Menu Utama', 'main_menu')]
                    ]).reply_markup
                }
            );
            await ctx.answerCbQuery();
            return;
        }
        
        let message = `<b>📨 Pilih Email untuk Melihat Inbox</b>\n\n`;
        
        const buttons = [];
        createdEmails.forEach((email, index) => {
            const inboxCount = receivedEmails.filter(e => getActualEmailAddress(e, createdEmails) === email.email).length;
            const emailShort = email.email.length > 25 ? email.email.substring(0, 22) + '...' : email.email;
            
            message += `<b>${index + 1}.</b> <code>${email.email}</code>\n`;
            message += `<i>📧 ${inboxCount} email diterima</i>\n\n`;
            
            buttons.push([Markup.button.callback(`${index + 1}. ${emailShort} (${inboxCount})`, `inbox_${index}`)]);
        });
        
        buttons.push([Markup.button.callback('🔄 Refresh', 'view_inbox')]);
        buttons.push([Markup.button.callback('🏠 Menu Utama', 'main_menu')]);
        
        await ctx.editMessageText(message, {
            parse_mode: 'HTML',
            reply_markup: Markup.inlineKeyboard(buttons).reply_markup
        });
        await ctx.answerCbQuery();
    } catch (error) {
        console.error('Error in view_inbox:', error);
        await ctx.answerCbQuery('❌ Terjadi kesalahan');
    }
});

// PERBAIKAN: Inbox Email Handler dengan error handling
bot.action(/inbox_(\d+)/, async (ctx) => {
    try {
        const emailIndex = parseInt(ctx.match[1]);
        const selectedEmail = createdEmails[emailIndex];
        
        if (!selectedEmail) {
            await ctx.answerCbQuery('❌ Email tidak valid');
            return;
        }
        
        const emailInbox = receivedEmails.filter(e => getActualEmailAddress(e, createdEmails) === selectedEmail.email);
        
        if (emailInbox.length === 0) {
            const emptyMessage = `<b>📭 Inbox Kosong</b>\n\n` +
                                `<b>Email:</b> <code>${selectedEmail.email}</code>\n` +
                                `<i>Belum ada email masuk</i>`;
            
            try {
                await ctx.editMessageText(emptyMessage, {
                    parse_mode: 'HTML',
                    reply_markup: Markup.inlineKeyboard([
                        [Markup.button.callback('🔄 Refresh', `inbox_${emailIndex}`)],
                        [Markup.button.callback('📨 Pilih Email Lain', 'view_inbox')],
                        [Markup.button.callback('🏠 Menu Utama', 'main_menu')]
                    ]).reply_markup
                });
            } catch (editError) {
                if (editError.response?.error_code === 400 && editError.response?.description?.includes('not modified')) {
                    // Message sudah sama, tidak perlu diubah
                    await ctx.answerCbQuery('📭 Inbox masih kosong');
                    return;
                }
                throw editError;
            }
            await ctx.answerCbQuery();
            return;
        }
        
        // Tambahkan timestamp untuk memaksa update message
        const timestamp = new Date().toLocaleString('id-ID');
        let message = `<b>📨 Inbox: ${selectedEmail.email}</b>\n\n`;
        message += `<b>📧 ${emailInbox.length} email diterima</b>\n`;
        message += `<i>Last update: ${timestamp}</i>\n\n`;
        
        const buttons = [];
        emailInbox.slice(0, 10).forEach((email, index) => {
            const from = formatEmailField(email.from);
            const subject = email.subject || 'Tanpa Subjek';
            const date = formatDate(email.date);
            
            message += `<b>${index + 1}.</b> <b>${subject}</b>\n`;
            message += `<i>Dari:</i> <code>${from}</code>\n`;
            message += `<i>Tanggal:</i> ${date}\n\n`;
            
            buttons.push([Markup.button.callback(`${index + 1}. ${subject.substring(0, 30)}...`, `email_${emailIndex}_${index}`)]);
        });
        
        if (emailInbox.length > 10) {
            message += `<i>... dan ${emailInbox.length - 10} email lainnya</i>`;
        }
        
        buttons.push([Markup.button.callback('🔄 Refresh', `inbox_${emailIndex}`)]);
        buttons.push([Markup.button.callback('📨 Pilih Email Lain', 'view_inbox')]);
        buttons.push([Markup.button.callback('🏠 Menu Utama', 'main_menu')]);
        
        try {
            await ctx.editMessageText(message, {
                parse_mode: 'HTML',
                reply_markup: Markup.inlineKeyboard(buttons).reply_markup
            });
        } catch (editError) {
            if (editError.response?.error_code === 400 && editError.response?.description?.includes('not modified')) {
                // Message sudah sama, tidak perlu diubah
                await ctx.answerCbQuery('📧 Inbox sudah up-to-date');
                return;
            }
            throw editError;
        }
        
        await ctx.answerCbQuery();
    } catch (error) {
        console.error('Error in inbox handler:', error);
        await ctx.answerCbQuery('❌ Terjadi kesalahan');
    }
});

// Email Detail Handler
bot.action(/email_(\d+)_(\d+)/, async (ctx) => {
    try {
        const emailIndex = parseInt(ctx.match[1]);
        const messageIndex = parseInt(ctx.match[2]);
        
        const selectedEmail = createdEmails[emailIndex];
        if (!selectedEmail) {
            await ctx.answerCbQuery('❌ Email tidak valid');
            return;
        }
        
        const emailInbox = receivedEmails.filter(e => getActualEmailAddress(e, createdEmails) === selectedEmail.email);
        const selectedMessage = emailInbox[messageIndex];
        
        if (!selectedMessage) {
            await ctx.answerCbQuery('❌ Pesan tidak valid');
            return;
        }
        
        const message = formatEmailDetail(selectedMessage);
        
        await ctx.editMessageText(message, {
            parse_mode: 'HTML',
            reply_markup: Markup.inlineKeyboard([
                [Markup.button.callback('📨 Kembali ke Inbox', `inbox_${emailIndex}`)],
                [Markup.button.callback('📧 Pilih Email Lain', 'view_inbox')],
                [Markup.button.callback('🏠 Menu Utama', 'main_menu')]
            ]).reply_markup
        });
        await ctx.answerCbQuery();
    } catch (error) {
        console.error('Error in email detail handler:', error);
        await ctx.answerCbQuery('❌ Terjadi kesalahan');
    }
});

// Create Email Handler
bot.action('create_email', async (ctx) => {
    try {
        await ctx.answerCbQuery('🔍 Memuat domain...');
        
        const loadSuccess = await loadDomains();
        if (!loadSuccess || availableDomains.length === 0) {
            await ctx.editMessageText(
                '<b>❌ Gagal memuat domain</b>\n\nSilakan coba lagi nanti',
                {
                    parse_mode: 'HTML',
                    reply_markup: backToMainKeyboard().reply_markup
                }
            );
            return;
        }
        
        let message = `<b>➕ Buat Email Baru</b>\n\n<i>Pilih domain yang diinginkan:</i>\n\n`;
        
        const buttons = [];
        for (let i = 0; i < availableDomains.length; i += 2) {
            const row = [];
            const domain1 = availableDomains[i];
            const domain2 = availableDomains[i + 1];
            
            row.push(Markup.button.callback(domain1.domain, `select_domain_${i}`));
            if (domain2) {
                row.push(Markup.button.callback(domain2.domain, `select_domain_${i + 1}`));
            }
            
            buttons.push(row);
            if (buttons.length >= 6) break;
        }
        
        buttons.push([
            Markup.button.callback('🔄 Refresh', 'view_domains'),
            Markup.button.callback('🏠 Menu Utama', 'main_menu')
        ]);
        
        await ctx.editMessageText(message, {
            parse_mode: 'HTML',
            reply_markup: Markup.inlineKeyboard(buttons).reply_markup
        });
        
    } catch (error) {
        console.error('Error in create_email:', error);
        await ctx.editMessageText(
            '<b>❌ Terjadi kesalahan</b>\n\nSilakan coba lagi',
            {
                parse_mode: 'HTML',
                reply_markup: backToMainKeyboard().reply_markup
            }
        );
    }
});

// View Domains Handler
bot.action('view_domains', async (ctx) => {
    try {
        await ctx.answerCbQuery('🔍 Memuat domain...');
        
        const loadSuccess = await loadDomains();
        if (!loadSuccess) {
            await ctx.editMessageText(
                '<b>❌ Gagal memuat domain</b>\n\nSilakan coba lagi nanti',
                {
                    parse_mode: 'HTML',
                    reply_markup: backToMainKeyboard().reply_markup
                }
            );
            return;
        }
        
        let message = `<b>🌐 Domain Tersedia (${availableDomains.length})</b>\n\n`;
        
        availableDomains.slice(0, 10).forEach((domain, index) => {
            const premiumBadge = domain.isPremium ? ' 💎' : '';
            message += `<b>${index + 1}.</b> <code>${domain.domain}</code>${premiumBadge}\n`;
        });
        
        if (availableDomains.length > 10) {
            message += `\n<i>... dan ${availableDomains.length - 10} domain lainnya</i>`;
        }
        
        await ctx.editMessageText(message, {
            parse_mode: 'HTML',
            reply_markup: Markup.inlineKeyboard([
                [Markup.button.callback('➕ Buat Email', 'create_email')],
                [
                    Markup.button.callback('🔄 Refresh', 'view_domains'),
                    Markup.button.callback('🏠 Menu Utama', 'main_menu')
                ]
            ]).reply_markup
        });
        
    } catch (error) {
        console.error('Error in view_domains:', error);
        await ctx.answerCbQuery('❌ Terjadi kesalahan');
    }
});

// Domain Selection Handler
bot.action(/select_domain_(\d+)/, async (ctx) => {
    try {
        const domainIndex = parseInt(ctx.match[1]);
        const domain = availableDomains[domainIndex];
        
        if (!domain) {
            await ctx.answerCbQuery('❌ Domain tidak valid');
            return;
        }
        
        userStates.set(ctx.from.id, {
            action: 'waiting_username',
            domain: domain.domain
        });
        
        const message = `<b>✏️ Masukkan Username</b>\n\n` +
                       `<b>Domain yang dipilih:</b> <code>${domain.domain}</code>\n\n` +
                       `<i>Ketik username yang diinginkan...</i>\n` +
                       `<i>Contoh: john, user123, myemail</i>\n\n` +
                       `<b>Rules:</b>\n` +
                       `• 3-20 karakter\n` +
                       `• Hanya huruf, angka, - dan _\n` +
                       `• Tanpa spasi`;
        
        await ctx.editMessageText(message, {
            parse_mode: 'HTML',
            reply_markup: Markup.inlineKeyboard([
                [Markup.button.callback('❌ Batal', 'create_email')]
            ]).reply_markup
        });
        
        await ctx.answerCbQuery(`Domain ${domain.domain} dipilih`);
    } catch (error) {
        console.error('Error in select_domain:', error);
        await ctx.answerCbQuery('❌ Terjadi kesalahan');
    }
});

// Toggle Monitor Handler
bot.action('toggle_monitor', async (ctx) => {
    try {
        if (createdEmails.length === 0) {
            await ctx.editMessageText(
                '<b>❌ Tidak ada email untuk dimonitor</b>\n\nBuat email terlebih dahulu',
                {
                    parse_mode: 'HTML',
                    reply_markup: Markup.inlineKeyboard([
                        [Markup.button.callback('➕ Buat Email', 'create_email')],
                        [Markup.button.callback('🏠 Menu Utama', 'main_menu')]
                    ]).reply_markup
                }
            );
            await ctx.answerCbQuery();
            return;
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
            
            monitoringInterval = setInterval(async () => {
                await checkNewEmails(ctx);
            }, monitoringIntervalSeconds * 1000);
            
            message = `<b>▶️ Monitoring dimulai</b>\n\n` +
                     `<i>Bot akan mengecek email baru setiap ${monitoringIntervalSeconds} detik</i>\n` +
                     `<b>Email yang dimonitor:</b> ${createdEmails.length}\n` +
                     `<b>Anti-duplicate:</b> ✅ Aktif`;
            
            console.log(`▶️ Monitoring dimulai untuk ${createdEmails.length} email`);
        }
        
        await ctx.editMessageText(message, {
            parse_mode: 'HTML',
            reply_markup: backToMainKeyboard().reply_markup
        });
        
        await ctx.answerCbQuery();
    } catch (error) {
        console.error('Error in toggle_monitor:', error);
        await ctx.answerCbQuery('❌ Terjadi kesalahan');
    }
});

// Backup Handler
bot.action('backup_data', async (ctx) => {
    try {
        await ctx.answerCbQuery('🔄 Membuat backup...');
        
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupFile = path.join(__dirname, `emails_backup_${timestamp}.json`);
        
        if (fs.existsSync(DATA_FILE)) {
            fs.copyFileSync(DATA_FILE, backupFile);
            
            const message = `<b>🔄 Backup berhasil dibuat!</b>\n\n` +
                           `<b>Data yang dibackup:</b>\n` +
                           `• Email tersimpan: <b>${createdEmails.length}</b>\n` +
                           `• Email diterima: <b>${receivedEmails.length}</b>\n` +
                           `• Sent emails: <b>${sentEmails.size}</b>\n` +
                           `• Waktu backup: <i>${new Date().toLocaleString('id-ID')}</i>\n` +
                           `• File: <code>${path.basename(backupFile)}</code>\n\n` +
                           `<i>Backup disimpan di folder bot</i>`;
            
            await ctx.editMessageText(message, {
                parse_mode: 'HTML',
                reply_markup: backToMainKeyboard().reply_markup
            });
            
            console.log(`🔄 Backup dibuat: ${path.basename(backupFile)}`);
        } else {
            await ctx.editMessageText(
                '<b>❌ Tidak ada data untuk dibackup</b>',
                {
                    parse_mode: 'HTML',
                    reply_markup: backToMainKeyboard().reply_markup
                }
            );
        }
        
    } catch (error) {
        console.error('Error in backup_data:', error);
        await ctx.editMessageText(
            '<b>❌ Gagal membuat backup</b>\n\nSilakan coba lagi',
            {
                parse_mode: 'HTML',
                reply_markup: backToMainKeyboard().reply_markup
            }
        );
    }
});

// Status Handler
bot.action('show_status', async (ctx) => {
    try {
        const monitorStatus = monitoringInterval ? '🟢 Aktif' : '🔴 Nonaktif';
        const fileSize = fs.existsSync(DATA_FILE) ? (fs.statSync(DATA_FILE).size / 1024).toFixed(2) : '0';
        const uptime = process.uptime();
        const memoryUsage = (process.memoryUsage().heapUsed / 1024 / 1024).toFixed(2);
        
        const message = `<b>📊 Status Detail Bot</b>\n\n` +
                       `<b>📧 Email Management:</b>\n` +
                       `• Email tersimpan: <b>${createdEmails.length}</b>\n` +
                       `• Email diterima: <b>${receivedEmails.length}</b>\n` +
                       `• Monitoring: <b>${monitorStatus}</b>\n` +
                       `• Interval: <b>${monitoringIntervalSeconds} detik</b>\n` +
                       `• Sent emails: <b>${sentEmails.size}</b>\n\n` +
                       `<b>🌐 Domain:</b>\n` +
                       `• Tersedia: <b>${availableDomains.length}</b>\n\n` +
                       `<b>💾 Data:</b>\n` +
                       `• File size: <b>${fileSize} KB</b>\n` +
                       `• Cache: <b>${emailAddressCache.size} entries</b>\n` +
                       `• Last check: <i>${lastCheckTime ? lastCheckTime.toLocaleString('id-ID') : 'Belum pernah'}</i>\n` +
                       `• Last save: <i>${new Date().toLocaleString('id-ID')}</i>\n\n` +
                       `<b>🤖 System:</b>\n` +
                       `• Uptime: <i>${Math.floor(uptime)} detik</i>\n` +
                       `• Memory: <i>${memoryUsage} MB</i>\n` +
                       `• Node.js: <i>${process.version}</i>`;
        
        await ctx.editMessageText(message, {
            parse_mode: 'HTML',
            reply_markup: Markup.inlineKeyboard([
                [Markup.button.callback('🔄 Refresh', 'show_status')],
                [Markup.button.callback('🏠 Menu Utama', 'main_menu')]
            ]).reply_markup
        });
        
        await ctx.answerCbQuery();
    } catch (error) {
        console.error('Error in show_status:', error);
        await ctx.answerCbQuery('❌ Terjadi kesalahan');
    }
});

// Clear Handler
bot.action('clear_all', async (ctx) => {
    try {
        if (createdEmails.length === 0 && receivedEmails.length === 0) {
            await ctx.editMessageText(
                '<b>📭 Tidak ada data untuk dihapus</b>',
                {
                    parse_mode: 'HTML',
                    reply_markup: backToMainKeyboard().reply_markup
                }
            );
            await ctx.answerCbQuery();
            return;
        }
        
        const message = `<b>⚠️ Konfirmasi Hapus</b>\n\n` +
                       `<i>Yakin ingin menghapus semua data?</i>\n\n` +
                       `<b>📋 Yang akan dihapus:</b>\n` +
                       `• Email tersimpan: ${createdEmails.length}\n` +
                       `• Email diterima: ${receivedEmails.length}\n` +
                       `• Sent history: ${sentEmails.size}\n\n` +
                       `<i>⚠️ Aksi ini tidak dapat dibatalkan!</i>`;
        
        await ctx.editMessageText(message, {
            parse_mode: 'HTML',
            reply_markup: Markup.inlineKeyboard([
                [
                    Markup.button.callback('✅ Ya, Hapus', 'confirm_clear'),
                    Markup.button.callback('❌ Batal', 'main_menu')
                ]
            ]).reply_markup
        });
        
        await ctx.answerCbQuery();
    } catch (error) {
        console.error('Error in clear_all:', error);
        await ctx.answerCbQuery('❌ Terjadi kesalahan');
    }
});

// Confirm Clear Handler
bot.action('confirm_clear', async (ctx) => {
    try {
        await ctx.answerCbQuery('🗑️ Menghapus data...');
        
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupFile = path.join(__dirname, `emails_backup_before_clear_${timestamp}.json`);
        
        if (fs.existsSync(DATA_FILE)) {
            fs.copyFileSync(DATA_FILE, backupFile);
        }
        
        const deletedEmailCount = createdEmails.length;
        const deletedReceivedCount = receivedEmails.length;
        const deletedSentCount = sentEmails.size;
        
        createdEmails = [];
        receivedEmails = [];
        sentEmails.clear();
        lastCheckTime = null;
        emailAddressCache.clear(); // Clear cache juga
        
        if (monitoringInterval) {
            clearInterval(monitoringInterval);
            monitoringInterval = null;
        }
        
        saveDataNow();
        
        const message = `<b>🗑️ Semua data telah dihapus!</b>\n\n` +
                       `<b>Yang dihapus:</b>\n` +
                       `• Email tersimpan: <b>${deletedEmailCount}</b>\n` +
                       `• Email diterima: <b>${deletedReceivedCount}</b>\n` +
                       `• Sent history: <b>${deletedSentCount}</b>\n\n` +
                       `<b>Status:</b>\n` +
                       `• Backup: ✅ Dibuat otomatis\n` +
                       `• Monitoring: ⏹️ Dihentikan\n` +
                       `• File: <code>${path.basename(backupFile)}</code>\n\n` +
                       `<i>Data dapat dipulihkan dari backup jika diperlukan</i>`;
        
        await ctx.editMessageText(message, {
            parse_mode: 'HTML',
            reply_markup: backToMainKeyboard().reply_markup
        });
        
        console.log(`🗑️ Data cleared: ${deletedEmailCount} emails, ${deletedReceivedCount} inbox`);
        
    } catch (error) {
        console.error('Error in confirm_clear:', error);
        await ctx.editMessageText(
            '<b>❌ Gagal menghapus data</b>\n\nSilakan coba lagi',
            {
                parse_mode: 'HTML',
                reply_markup: backToMainKeyboard().reply_markup
            }
        );
    }
});

// Help Handler
bot.action('show_help', async (ctx) => {
    try {
        const message = `<b>❓ Panduan Penggunaan</b>\n\n` +
                       `<b>🎯 Fitur Utama:</b>\n` +
                       `• <b>Buat Email:</b> Pilih domain → Input username\n` +
                       `• <b>Monitor:</b> Pantau email masuk otomatis\n` +
                       `• <b>Inbox:</b> Lihat email yang diterima per akun\n` +
                       `• <b>Backup:</b> Simpan data ke file backup\n` +
                       `• <b>Status:</b> Lihat informasi sistem\n\n` +
                       `<b>🔄 Cara Kerja:</b>\n` +
                       `1. Klik "Buat Email" untuk membuat email baru\n` +
                       `2. Pilih domain dari daftar yang tersedia\n` +
                       `3. Ketik username yang diinginkan\n` +
                       `4. Aktifkan monitoring untuk pantau inbox\n` +
                       `5. Gunakan "Inbox" untuk melihat email per akun\n\n` +
                       `<b>📨 Fitur Inbox:</b>\n` +
                       `• Lihat email yang diterima per akun\n` +
                       `• Pilih email untuk melihat detail\n` +
                       `• Navigasi mudah antar email\n\n` +
                       `<b>⏰ Expiry System:</b>\n` +
                       `• Email valid selama 30 hari\n` +
                       `• Status expiry ditampilkan real-time\n` +
                       `• Notifikasi countdown hari tersisa\n\n` +
                       `<b>💡 Tips:</b>\n` +
                       `• Email tersimpan otomatis dalam file JSON\n` +
                       `• Data tetap ada meskipun bot restart\n` +
                       `• Monitoring berjalan setiap ${monitoringIntervalSeconds} detik\n` +
                       `• Backup otomatis sebelum hapus data\n\n` +
                       `<b>📞 Support:</b>\n` +
                       `Jika ada masalah, restart bot atau hubungi admin`;
        
        await ctx.editMessageText(message, {
            parse_mode: 'HTML',
            reply_markup: backToMainKeyboard().reply_markup
        });
        
        await ctx.answerCbQuery();
    } catch (error) {
        console.error('Error in show_help:', error);
        await ctx.answerCbQuery('❌ Terjadi kesalahan');
    }
});

// ===========================================
// TEXT MESSAGE HANDLER WITH EXPIRY
// ===========================================

bot.on('text', async (ctx) => {
    try {
        const userId = ctx.from.id;
        const userState = userStates.get(userId);
        
        if (!userState) {
            const message = formatMainMenu();
            await ctx.reply(message, {
                parse_mode: 'HTML',
                reply_markup: mainMenuKeyboard().reply_markup
            });
            return;
        }
        
        if (userState.action === 'waiting_username') {
            const username = ctx.message.text.trim();
            
            if (!/^[a-zA-Z0-9_-]+$/.test(username) || username.length < 3 || username.length > 20) {
                await ctx.reply(
                    '<b>❌ Username tidak valid!</b>\n\n' +
                    '<i>Username harus:</i>\n' +
                    '• 3-20 karakter\n' +
                    '• Hanya huruf, angka, - dan _\n' +
                    '• Tanpa spasi atau karakter khusus\n\n' +
                    '<i>Silakan coba lagi...</i>',
                    { parse_mode: 'HTML' }
                );
                return;
            }
            
            const loadingMsg = await ctx.reply('<b>⚡ Membuat email...</b>', { parse_mode: 'HTML' });
            
            try {
                const response = await axios.post(`${API_BASE}/v2/mailbox/create`, {
                    username: username,
                    domain: userState.domain
                });
                
                const emailData = response.data.data;
                const now = new Date();
                const expiryDate = calculateExpiryDate(now);
                
                emailData.createdAt = now.toISOString();
                emailData.expiryDate = expiryDate.toISOString();
                emailData.createdBy = ctx.from.id;
                
                createdEmails.push(emailData);
                saveData();
                
                userStates.delete(userId);
                
                const remainingDays = getRemainingDays(expiryDate);
                
                const successMessage = `<b>✅ Email berhasil dibuat!</b>\n\n` +
                                      `<b>📧 Email:</b> <code>${emailData.email}</code>\n` +
                                      `<b>🔑 Token:</b> <code>${emailData.token}</code>\n` +
                                      `<b>📅 Dibuat:</b> <i>${formatDate(now)}</i>\n` +
                                      `<b>⏰ Berlaku hingga:</b> <i>${formatDate(expiryDate)}</i>\n` +
                                      `<b>🕒 Sisa waktu:</b> <i>${remainingDays} hari</i>\n\n` +
                                      `<b>💾 Status:</b> <i>Email tersimpan dalam database</i>\n` +
                                      `<b>🔔 Reminder:</b> <i>Email akan expired dalam 30 hari</i>`;
                
                await ctx.telegram.editMessageText(
                    ctx.chat.id, 
                    loadingMsg.message_id, 
                    null, 
                    successMessage, 
                    {
                        parse_mode: 'HTML',
                        reply_markup: Markup.inlineKeyboard([
                            [
                                Markup.button.callback('👁️ Mulai Monitor', 'toggle_monitor'),
                                Markup.button.callback('📧 Lihat Email', 'view_emails')
                            ],
                            [
                                Markup.button.callback('📨 Lihat Inbox', 'view_inbox'),
                                Markup.button.callback('🏠 Menu Utama', 'main_menu')
                            ]
                        ]).reply_markup
                    }
                );
                
                console.log(`✅ Email dibuat: ${emailData.email} (expires: ${formatDateOnly(expiryDate)})`);
                
            } catch (error) {
                console.error('Error creating email:', error);
                userStates.delete(userId);
                await ctx.telegram.editMessageText(
                    ctx.chat.id,
                    loadingMsg.message_id,
                    null,
                    '<b>❌ Gagal membuat email</b>\n\n<i>Silakan coba lagi atau pilih domain lain</i>',
                    {
                        parse_mode: 'HTML',
                        reply_markup: Markup.inlineKeyboard([
                            [Markup.button.callback('🔄 Coba Lagi', 'create_email')],
                            [Markup.button.callback('🏠 Menu Utama', 'main_menu')]
                        ]).reply_markup
                    }
                );
            }
        }
    } catch (error) {
        console.error('Error in text handler:', error);
        await ctx.reply('❌ Terjadi kesalahan');
    }
});

// ===========================================
// OPTIMIZED EMAIL CHECKING FUNCTION
// ===========================================

async function checkNewEmails(ctx) {
    if (createdEmails.length === 0) return;
    
    try {
        const tokens = createdEmails.map(email => email.token);
        
        const response = await axios.post(`${API_BASE}/v3/emails`, {
            tokens: tokens
        });
        
        const emails = response.data.data;
        
        if (emails && emails.length > 0) {
            let newEmailCount = 0;
            
            for (const email of emails) {
                const emailId = generateEmailId(email);
                
                if (!sentEmails.has(emailId)) {
                    sentEmails.add(emailId);
                    
                    email.receivedAt = new Date().toISOString();
                    receivedEmails.push(email);
                    
                    try {
                        const message = formatNewEmail(email);
                        await ctx.reply(message, {
                            parse_mode: 'HTML',
                            reply_markup: Markup.inlineKeyboard([
                                [Markup.button.callback('📨 Lihat Inbox', 'view_inbox')],
                                [Markup.button.callback('📧 Lihat Semua Email', 'view_emails')],
                                [Markup.button.callback('🏠 Menu Utama', 'main_menu')]
                            ]).reply_markup
                        });
                        
                        newEmailCount++;
                        
                    } catch (sendError) {
                        console.error('Error sending email notification:', sendError);
                        
                        if (sendError.response && sendError.response.error_code === 400 && 
                            sendError.response.description.includes('message is too long')) {
                            
                            try {
                                const shortMessage = formatEmailSummary(email);
                                await ctx.reply(shortMessage, {
                                    parse_mode: 'HTML',
                                    reply_markup: Markup.inlineKeyboard([
                                        [Markup.button.callback('📨 Lihat Inbox', 'view_inbox')],
                                        [Markup.button.callback('📧 Lihat Detail', 'view_emails')],
                                        [Markup.button.callback('🏠 Menu Utama', 'main_menu')]
                                    ]).reply_markup
                                });
                                
                                newEmailCount++;
                                
                            } catch (shortError) {
                                console.error('Error sending short email notification:', shortError);
                            }
                        }
                    }
                }
            }
            
            if (newEmailCount > 0) {
                console.log(`📧 ${newEmailCount} email baru diterima`);
                saveData();
            }
        }
        
        lastCheckTime = new Date();
        
    } catch (error) {
        console.error('Error checking emails:', error);
        
        if (error.response && error.response.status === 400) {
            console.log('🔄 Restarting monitoring due to API error...');
            
            if (monitoringInterval) {
                clearInterval(monitoringInterval);
                monitoringInterval = null;
            }
            
            setTimeout(() => {
                if (createdEmails.length > 0) {
                    monitoringInterval = setInterval(async () => {
                        await checkNewEmails(ctx);
                    }, monitoringIntervalSeconds * 1000);
                    
                    console.log('✅ Monitoring restarted');
                }
            }, 5000);
        }
    }
}

// ===========================================
// ERROR HANDLING & STARTUP
// ===========================================

bot.catch((err, ctx) => {
    console.error('Bot error:', err);
    if (ctx && ctx.reply) {
        ctx.reply(
            '<b>❌ Terjadi kesalahan</b>\n\n<i>Silakan coba lagi atau restart bot</i>',
            {
                parse_mode: 'HTML',
                reply_markup: backToMainKeyboard().reply_markup
            }
        );
    }
});

// Graceful shutdown
process.once('SIGINT', () => {
    console.log('🛑 Bot shutdown - saving data...');
    saveDataNow();
    if (monitoringInterval) {
        clearInterval(monitoringInterval);
    }
    bot.stop('SIGINT');
});

process.once('SIGTERM', () => {
    console.log('🛑 Bot shutdown - saving data...');
    saveDataNow();
    if (monitoringInterval) {
        clearInterval(monitoringInterval);
    }
    bot.stop('SIGTERM');
});

// Optimized auto save
setInterval(() => {
    if (pendingChanges) {
        saveDataNow();
    }
}, 30000);

// Launch bot
bot.launch().then(() => {
    console.log('🤖 Bot dengan Anti-Spam Logging berhasil dijalankan!');
    console.log(`📂 Data file: ${DATA_FILE}`);
    console.log(`📧 Email tersimpan: ${createdEmails.length}`);
    console.log(`📨 Email diterima: ${receivedEmails.length}`);
    console.log(`🌐 Domain tersedia: ${availableDomains.length}`);
    console.log('✅ Log spam prevention & error handling aktif');
});
