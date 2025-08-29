const { Telegraf, Markup } = require('telegraf');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

// ========================================
// CONFIGURATION
// ========================================
const BOT_TOKEN = '7943249993:AAGVxlx7pRRpNP8QK6RinQdq5T02e_AoQBU';
const ADMIN_ID = '6312194526';
const DB_FILE = path.join(__dirname, 'passwords.json');
const ENCRYPTION_KEY = crypto.scryptSync('MySecretPassword', 'salt', 32);
const SESSION_TIMEOUT = 30 * 60 * 1000; // 30 menit dalam milliseconds

// ========================================
// INITIALIZE BOT
// ========================================
const bot = new Telegraf(BOT_TOKEN);

// ========================================
// DATABASE FUNCTIONS
// ========================================
class Database {
    constructor() {
        this.initDatabase();
    }

    initDatabase() {
        if (!fs.existsSync(DB_FILE)) {
            const initialData = {
                users: {},
                settings: {
                    session_timeout: 1800,
                    max_passwords_per_user: 1000,
                    password_history_limit: 5
                }
            };
            fs.writeFileSync(DB_FILE, JSON.stringify(initialData, null, 2));
        }
    }

    loadData() {
        try {
            const data = fs.readFileSync(DB_FILE, 'utf8');
            return JSON.parse(data);
        } catch (error) {
            console.error('Error loading database:', error);
            return { users: {}, settings: {} };
        }
    }

    saveData(data) {
        try {
            fs.writeFileSync(DB_FILE, JSON.stringify(data, null, 2));
            return true;
        } catch (error) {
            console.error('Error saving database:', error);
            return false;
        }
    }

    getUserData(userId) {
        const data = this.loadData();
        if (!data.users[userId]) {
            data.users[userId] = {
                master_password: null,
                session_active: false,
                last_activity: null,
                passwords: {}
            };
            this.saveData(data);
        }
        return data.users[userId];
    }

    updateUserData(userId, userData) {
        const data = this.loadData();
        data.users[userId] = userData;
        return this.saveData(data);
    }
}

// ========================================
// ENCRYPTION FUNCTIONS (FIXED)
// ========================================
class Encryption {
    static encrypt(text, key = ENCRYPTION_KEY) {
        try {
            const algorithm = 'aes-256-cbc';
            const iv = crypto.randomBytes(16);
            const cipher = crypto.createCipheriv(algorithm, Buffer.from(key), iv);
            
            let encrypted = cipher.update(text, 'utf8', 'hex');
            encrypted += cipher.final('hex');
            
            return iv.toString('hex') + ':' + encrypted;
        } catch (error) {
            console.error('Encryption error:', error);
            return null;
        }
    }

    static decrypt(encryptedText, key = ENCRYPTION_KEY) {
        try {
            const algorithm = 'aes-256-cbc';
            const textParts = encryptedText.split(':');
            const iv = Buffer.from(textParts.shift(), 'hex');
            const encrypted = textParts.join(':');
            
            const decipher = crypto.createDecipheriv(algorithm, Buffer.from(key), iv);
            let decrypted = decipher.update(encrypted, 'hex', 'utf8');
            decrypted += decipher.final('utf8');
            
            return decrypted;
        } catch (error) {
            console.error('Decryption error:', error);
            return null;
        }
    }

    static hashPassword(password, salt = null) {
        if (!salt) salt = crypto.randomBytes(16).toString('hex');
        const hash = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
        return { hash: salt + ':' + hash, salt };
    }

    static verifyPassword(password, storedHash) {
        try {
            const [salt, hash] = storedHash.split(':');
            const verifyHash = crypto.pbkdf2Sync(password, salt, 100000, 64, 'sha512').toString('hex');
            return hash === verifyHash;
        } catch (error) {
            return false;
        }
    }
}

// ========================================
// UTILITY FUNCTIONS
// ========================================
class Utils {
    static generatePassword(length = 16) {
        const charset = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*()_+-=[]{}|;:,.<>?';
        let password = '';
        for (let i = 0; i < length; i++) {
            password += charset.charAt(Math.floor(Math.random() * charset.length));
        }
        return password;
    }

    static checkPasswordStrength(password) {
        let score = 0;
        let feedback = [];

        if (password.length >= 8) score += 1;
        else feedback.push('Minimal 8 karakter');

        if (/[a-z]/.test(password)) score += 1;
        else feedback.push('Perlu huruf kecil');

        if (/[A-Z]/.test(password)) score += 1;
        else feedback.push('Perlu huruf besar');

        if (/\d/.test(password)) score += 1;
        else feedback.push('Perlu angka');

        if (/[^A-Za-z0-9]/.test(password)) score += 1;
        else feedback.push('Perlu simbol');

        const strength = ['Sangat Lemah', 'Lemah', 'Sedang', 'Kuat', 'Sangat Kuat'];
        return {
            score,
            strength: strength[score] || 'Sangat Lemah',
            feedback: feedback.join(', ')
        };
    }

    static formatEntry(entry, showPassword = false) {
        let text = `🔐 **Entry Details**\n\n`;
        
        if (entry.nama) text += `📋 **Nama:** ${entry.nama}\n`;
        if (entry.situs) text += `🌐 **Situs:** ${entry.situs}\n`;
        if (entry.username) text += `👤 **Username:** \`${entry.username}\`\n`;
        if (entry.email) text += `📧 **Email:** ${entry.email}\n`;
        
        if (showPassword && entry.password) {
            const decryptedPassword = Encryption.decrypt(entry.password);
            text += `🔑 **Password:** \`${decryptedPassword || 'Error decrypting'}\`\n`;
        } else if (entry.password) {
            text += `🔑 **Password:** \`••••••••••••\`\n`;
        }

        if (entry.tag) text += `🏷️ **Tag:** ${entry.tag}\n`;
        if (entry.notes) text += `📝 **Notes:** ${entry.notes}\n`;
        if (entry.category) text += `📂 **Category:** ${entry.category}\n`;
        if (entry.favorite) text += `⭐ **Favorit:** ${entry.favorite ? 'Ya' : 'Tidak'}\n`;
        if (entry.created_at) text += `📅 **Dibuat:** ${new Date(entry.created_at).toLocaleDateString('id-ID')}\n`;
        if (entry.access_count) text += `📊 **Diakses:** ${entry.access_count}x\n`;

        return text;
    }

    static generateEntryId() {
        return 'entry_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
    }
}

// ========================================
// AUTHENTICATION MIDDLEWARE
// ========================================
const db = new Database();

function isAdmin(ctx) {
    return ctx.from.id.toString() === ADMIN_ID;
}

function requireAuth(ctx, next) {
    if (!isAdmin(ctx)) {
        return ctx.reply('❌ Akses ditolak! Hanya admin yang dapat menggunakan bot ini.');
    }

    const userData = db.getUserData(ctx.from.id.toString());
    
    if (!userData.master_password) {
        return ctx.reply('🔐 Silahkan setup master password terlebih dahulu dengan /setmaster');
    }

    if (!userData.session_active) {
        return ctx.reply('🔒 Silahkan login terlebih dahulu dengan /login <master_password>');
    }

    // Check session timeout
    const now = Date.now();
    const lastActivity = new Date(userData.last_activity).getTime();
    
    if (now - lastActivity > SESSION_TIMEOUT) {
        userData.session_active = false;
        db.updateUserData(ctx.from.id.toString(), userData);
        return ctx.reply('⏰ Session expired! Silahkan login kembali dengan /login');
    }

    // Update last activity
    userData.last_activity = new Date().toISOString();
    db.updateUserData(ctx.from.id.toString(), userData);

    return next();
}

// ========================================
// BOT COMMANDS
// ========================================

// Start Command
bot.start((ctx) => {
    if (!isAdmin(ctx)) {
        return ctx.reply('❌ Bot ini hanya untuk admin.');
    }

    const welcomeMessage = `🤖 **Password Manager Bot**\n\n` +
        `Selamat datang! Bot ini akan membantu Anda mengelola password dengan aman.\n\n` +
        `**Setup Awal:**\n` +
        `1. Set master password: /setmaster <password>\n` +
        `2. Login: /login <password>\n` +
        `3. Mulai simpan password: /save\n\n` +
        `Ketik /help untuk melihat semua perintah.`;

    ctx.reply(welcomeMessage, { parse_mode: 'Markdown' });
});

// Help Command
bot.command('help', (ctx) => {
    if (!isAdmin(ctx)) return;

    const helpMessage = `📚 **Daftar Perintah Password Manager**\n\n` +
        `**🔐 Authentication:**\n` +
        `/start - Mulai bot\n` +
        `/setmaster <password> - Set master password\n` +
        `/login <password> - Login ke sistem\n` +
        `/logout - Logout dari session\n` +
        `/changemaster <old> <new> - Ganti master password\n\n` +
        
        `**💾 Password Management:**\n` +
        `/save - Simpan password baru (interactive)\n` +
        `/quicksave <password> - Simpan password cepat\n` +
        `/get <id> - Ambil password\n` +
        `/list - Daftar semua password\n` +
        `/search <keyword> - Cari password\n` +
        `/delete <id> - Hapus password\n` +
        `/edit <id> - Edit password\n\n` +
        
        `**🛠️ Utilities:**\n` +
        `/generate [length] - Generate password kuat\n` +
        `/check <password> - Cek kekuatan password\n` +
        `/stats - Statistik penggunaan\n` +
        `/backup - Backup data\n` +
        `/clearall - Hapus semua data\n\n` +
        
        `**📂 Categories:**\n` +
        `email, social, banking, work, entertainment, other`;

    ctx.reply(helpMessage, { parse_mode: 'Markdown' });
});

// Set Master Password
bot.command('setmaster', (ctx) => {
    if (!isAdmin(ctx)) return;

    const args = ctx.message.text.split(' ').slice(1);
    
    if (args.length === 0) {
        return ctx.reply('❌ Usage: /setmaster <master_password>\n\nContoh: /setmaster MySecurePassword123!');
    }

    const masterPassword = args.join(' ');
    const userData = db.getUserData(ctx.from.id.toString());

    if (userData.master_password) {
        return ctx.reply('⚠️ Master password sudah ada! Gunakan /changemaster untuk mengubah.');
    }

    const hashedPassword = Encryption.hashPassword(masterPassword);
    userData.master_password = hashedPassword.hash;
    
    if (db.updateUserData(ctx.from.id.toString(), userData)) {
        ctx.reply('✅ Master password berhasil diset! Sekarang Anda bisa /login');
    } else {
        ctx.reply('❌ Error menyimpan master password');
    }
});

// Login
bot.command('login', (ctx) => {
    if (!isAdmin(ctx)) return;

    const args = ctx.message.text.split(' ').slice(1);
    
    if (args.length === 0) {
        return ctx.reply('❌ Usage: /login <master_password>');
    }

    const password = args.join(' ');
    const userData = db.getUserData(ctx.from.id.toString());

    if (!userData.master_password) {
        return ctx.reply('❌ Master password belum diset! Gunakan /setmaster terlebih dahulu.');
    }

    if (Encryption.verifyPassword(password, userData.master_password)) {
        userData.session_active = true;
        userData.last_activity = new Date().toISOString();
        
        if (db.updateUserData(ctx.from.id.toString(), userData)) {
            ctx.reply('✅ Login berhasil! Session aktif selama 30 menit.');
        } else {
            ctx.reply('❌ Error updating session');
        }
    } else {
        ctx.reply('❌ Master password salah!');
    }
});

// Logout
bot.command('logout', requireAuth, (ctx) => {
    const userData = db.getUserData(ctx.from.id.toString());
    userData.session_active = false;
    userData.last_activity = null;
    
    if (db.updateUserData(ctx.from.id.toString(), userData)) {
        ctx.reply('✅ Logout berhasil!');
    } else {
        ctx.reply('❌ Error during logout');
    }
});

// Save Password (Interactive)
bot.command('save', requireAuth, (ctx) => {
    ctx.reply('🔐 **Tambah Password Baru**\n\nSilahkan kirim data dalam format:\n\n' +
        '`nama|situs|username|email|password|tag|notes|category`\n\n' +
        'Field yang tidak diisi bisa dikosongkan atau tulis "skip"\n\n' +
        '**Contoh:**\n' +
        '`Gmail Kerja|gmail.com|myuser|user@gmail.com|mypass123|work,email|Akun kerja|email`\n\n' +
        'Atau gunakan /quicksave <password> untuk simpan cepat',
        { parse_mode: 'Markdown' });
});

// Quick Save
bot.command('quicksave', requireAuth, (ctx) => {
    const args = ctx.message.text.split(' ').slice(1);
    
    if (args.length === 0) {
        return ctx.reply('❌ Usage: /quicksave <password>');
    }

    const password = args.join(' ');
    const userData = db.getUserData(ctx.from.id.toString());
    const entryId = Utils.generateEntryId();
    
    const entry = {
        nama: '',
        situs: '',
        username: '',
        email: '',
        password: Encryption.encrypt(password),
        tag: '',
        notes: '',
        category: 'other',
        favorite: false,
        created_at: new Date().toISOString(),
        last_accessed: new Date().toISOString(),
        access_count: 0
    };

    userData.passwords[entryId] = entry;

    if (db.updateUserData(ctx.from.id.toString(), userData)) {
        ctx.reply(`✅ Password tersimpan dengan ID: \`${entryId}\`\n\nGunakan /edit ${entryId} untuk menambah detail`,
            { parse_mode: 'Markdown' });
    } else {
        ctx.reply('❌ Error menyimpan password');
    }
});

// Get Password
bot.command('get', requireAuth, (ctx) => {
    const args = ctx.message.text.split(' ').slice(1);
    
    if (args.length === 0) {
        return ctx.reply('❌ Usage: /get <entry_id>\n\nGunakan /list untuk melihat semua ID');
    }

    const entryId = args[0];
    const userData = db.getUserData(ctx.from.id.toString());
    const entry = userData.passwords[entryId];

    if (!entry) {
        return ctx.reply('❌ Entry tidak ditemukan!');
    }

    // Update access count
    entry.access_count = (entry.access_count || 0) + 1;
    entry.last_accessed = new Date().toISOString();
    db.updateUserData(ctx.from.id.toString(), userData);

    const formattedEntry = Utils.formatEntry(entry, true);
    ctx.reply(`**ID:** \`${entryId}\`\n\n${formattedEntry}`, { parse_mode: 'Markdown' });
});

// List Passwords
bot.command('list', requireAuth, (ctx) => {
    const userData = db.getUserData(ctx.from.id.toString());
    const passwords = userData.passwords;
    
    if (Object.keys(passwords).length === 0) {
        return ctx.reply('📭 Belum ada password tersimpan. Gunakan /save untuk menambah.');
    }

    let message = `📋 **Daftar Password (${Object.keys(passwords).length} entries)**\n\n`;
    
    Object.entries(passwords).forEach(([id, entry], index) => {
        const nama = entry.nama || 'Tanpa Nama';
        const category = entry.category || 'other';
        const favorite = entry.favorite ? '⭐' : '';
        
        message += `${index + 1}. \`${id}\` ${favorite}\n`;
        message += `   ${nama} • ${category}\n\n`;
    });

    message += '\n💡 Gunakan /get <ID> untuk detail lengkap';
    
    ctx.reply(message, { parse_mode: 'Markdown' });
});

// Search Passwords
bot.command('search', requireAuth, (ctx) => {
    const args = ctx.message.text.split(' ').slice(1);
    
    if (args.length === 0) {
        return ctx.reply('❌ Usage: /search <keyword>');
    }

    const keyword = args.join(' ').toLowerCase();
    const userData = db.getUserData(ctx.from.id.toString());
    const passwords = userData.passwords;
    
    const results = Object.entries(passwords).filter(([id, entry]) => {
        return (entry.nama && entry.nama.toLowerCase().includes(keyword)) ||
               (entry.situs && entry.situs.toLowerCase().includes(keyword)) ||
               (entry.username && entry.username.toLowerCase().includes(keyword)) ||
               (entry.email && entry.email.toLowerCase().includes(keyword)) ||
               (entry.tag && entry.tag.toLowerCase().includes(keyword)) ||
               (entry.category && entry.category.toLowerCase().includes(keyword));
    });

    if (results.length === 0) {
        return ctx.reply(`🔍 Tidak ada hasil untuk "${keyword}"`);
    }

    let message = `🔍 **Hasil Pencarian "${keyword}" (${results.length} found)**\n\n`;
    
    results.forEach(([id, entry], index) => {
        const nama = entry.nama || 'Tanpa Nama';
        const category = entry.category || 'other';
        const favorite = entry.favorite ? '⭐' : '';
        
        message += `${index + 1}. \`${id}\` ${favorite}\n`;
        message += `   ${nama} • ${category}\n\n`;
    });

    ctx.reply(message, { parse_mode: 'Markdown' });
});

// Delete Password
bot.command('delete', requireAuth, (ctx) => {
    const args = ctx.message.text.split(' ').slice(1);
    
    if (args.length === 0) {
        return ctx.reply('❌ Usage: /delete <entry_id>');
    }

    const entryId = args[0];
    const userData = db.getUserData(ctx.from.id.toString());
    
    if (!userData.passwords[entryId]) {
        return ctx.reply('❌ Entry tidak ditemukan!');
    }

    delete userData.passwords[entryId];
    
    if (db.updateUserData(ctx.from.id.toString(), userData)) {
        ctx.reply(`✅ Entry \`${entryId}\` berhasil dihapus!`, { parse_mode: 'Markdown' });
    } else {
        ctx.reply('❌ Error menghapus entry');
    }
});

// Generate Password
bot.command('generate', requireAuth, (ctx) => {
    const args = ctx.message.text.split(' ').slice(1);
    const length = parseInt(args[0]) || 16;
    
    if (length < 6 || length > 50) {
        return ctx.reply('❌ Panjang password harus antara 6-50 karakter');
    }

    const password = Utils.generatePassword(length);
    const strength = Utils.checkPasswordStrength(password);
    
    ctx.reply(`🔑 **Password Generated**\n\n` +
        `**Password:** \`${password}\`\n` +
        `**Panjang:** ${length} karakter\n` +
        `**Kekuatan:** ${strength.strength}\n\n` +
        `💡 Gunakan /quicksave ${password} untuk menyimpan`,
        { parse_mode: 'Markdown' });
});

// Check Password Strength
bot.command('check', requireAuth, (ctx) => {
    const args = ctx.message.text.split(' ').slice(1);
    
    if (args.length === 0) {
        return ctx.reply('❌ Usage: /check <password>');
    }

    const password = args.join(' ');
    const strength = Utils.checkPasswordStrength(password);
    
    let strengthEmoji = '';
    switch (strength.score) {
        case 0: case 1: strengthEmoji = '🔴'; break;
        case 2: strengthEmoji = '🟡'; break;
        case 3: strengthEmoji = '🟠'; break;
        case 4: case 5: strengthEmoji = '🟢'; break;
    }

    ctx.reply(`🛡️ **Password Strength Check**\n\n` +
        `**Kekuatan:** ${strengthEmoji} ${strength.strength}\n` +
        `**Skor:** ${strength.score}/5\n` +
        `**Panjang:** ${password.length} karakter\n\n` +
        `${strength.feedback ? `**Saran:** ${strength.feedback}` : '✅ Password sudah kuat!'}`,
        { parse_mode: 'Markdown' });
});

// Stats
bot.command('stats', requireAuth, (ctx) => {
    const userData = db.getUserData(ctx.from.id.toString());
    const passwords = userData.passwords;
    
    const total = Object.keys(passwords).length;
    const favorites = Object.values(passwords).filter(p => p.favorite).length;
    
    const categories = {};
    Object.values(passwords).forEach(entry => {
        const cat = entry.category || 'other';
        categories[cat] = (categories[cat] || 0) + 1;
    });

    const mostAccessed = Object.entries(passwords)
        .sort(([,a], [,b]) => (b.access_count || 0) - (a.access_count || 0))
        .slice(0, 5);

    let message = `📊 **Statistik Password Manager**\n\n`;
    message += `**Total Password:** ${total}\n`;
    message += `**Favorit:** ${favorites}\n`;
    message += `**Session:** ${userData.session_active ? '🟢 Aktif' : '🔴 Tidak Aktif'}\n\n`;
    
    message += `**📂 Kategori:**\n`;
    Object.entries(categories).forEach(([cat, count]) => {
        message += `• ${cat}: ${count}\n`;
    });

    if (mostAccessed.length > 0) {
        message += `\n**🔥 Paling Sering Diakses:**\n`;
        mostAccessed.forEach(([id, entry], index) => {
            const nama = entry.nama || 'Tanpa Nama';
            const count = entry.access_count || 0;
            message += `${index + 1}. ${nama} (${count}x)\n`;
        });
    }

    ctx.reply(message, { parse_mode: 'Markdown' });
});

// Backup
bot.command('backup', requireAuth, (ctx) => {
    const userData = db.getUserData(ctx.from.id.toString());
    const backupData = {
        exported_at: new Date().toISOString(),
        version: '1.0',
        passwords: userData.passwords
    };
    
    const encryptedBackup = Encryption.encrypt(JSON.stringify(backupData, null, 2));
    
    if (!encryptedBackup) {
        return ctx.reply('❌ Error creating backup - encryption failed');
    }
    
    const filename = `backup_${Date.now()}.txt`;
    
    try {
        fs.writeFileSync(filename, encryptedBackup);
        
        ctx.replyWithDocument({ source: filename, filename }, {
            caption: '💾 **Backup Data Password**\n\nFile ini terenkripsi dan hanya bisa dibuka dengan bot ini.'
        }).then(() => {
            fs.unlinkSync(filename); // Hapus file temporary
        }).catch(() => {
            ctx.reply('❌ Error sending backup file');
            if (fs.existsSync(filename)) fs.unlinkSync(filename);
        });
    } catch (error) {
        ctx.reply('❌ Error creating backup file');
        console.error('Backup error:', error);
    }
});

// Clear All
bot.command('clearall', requireAuth, (ctx) => {
    ctx.reply('⚠️ **PERINGATAN!**\n\nAnda akan menghapus SEMUA password!\n\nKetik `CONFIRM DELETE ALL` untuk melanjutkan.',
        { parse_mode: 'Markdown' });
});

// Handle text messages for save and confirmations
bot.on('text', (ctx) => {
    if (!isAdmin(ctx) || ctx.message.text.startsWith('/')) return;

    const text = ctx.message.text;
    
    // Handle confirmation for clear all
    if (text === 'CONFIRM DELETE ALL') {
        const userData = db.getUserData(ctx.from.id.toString());
        if (!userData.session_active) {
            return ctx.reply('🔒 Silahkan login terlebih dahulu');
        }
        
        userData.passwords = {};
        if (db.updateUserData(ctx.from.id.toString(), userData)) {
            ctx.reply('✅ Semua password berhasil dihapus!');
        } else {
            ctx.reply('❌ Error menghapus data');
        }
        return;
    }

    // Handle save format: nama|situs|username|email|password|tag|notes|category
    if (text.includes('|')) {
        if (!isAdmin(ctx)) return;
        
        const userData = db.getUserData(ctx.from.id.toString());
        if (!userData.session_active) {
            return ctx.reply('🔒 Silahkan login terlebih dahulu');
        }

        const parts = text.split('|').map(p => p.trim());
        
        if (parts.length < 5) {
            return ctx.reply('❌ Format minimal: nama|situs|username|email|password\n\nLengkap: nama|situs|username|email|password|tag|notes|category');
        }

        const entryId = Utils.generateEntryId();
        
        const encryptedPassword = Encryption.encrypt(parts[4]);
        if (!encryptedPassword) {
            return ctx.reply('❌ Error encrypting password');
        }
        
        const entry = {
            nama: parts[0] === 'skip' ? '' : parts[0],
            situs: parts[1] === 'skip' ? '' : parts[1],
            username: parts[2] === 'skip' ? '' : parts[2],
            email: parts[3] === 'skip' ? '' : parts[3],
            password: encryptedPassword,
            tag: parts[5] === 'skip' ? '' : (parts[5] || ''),
            notes: parts[6] === 'skip' ? '' : (parts[6] || ''),
            category: parts[7] === 'skip' ? 'other' : (parts[7] || 'other'),
            favorite: false,
            created_at: new Date().toISOString(),
            last_accessed: new Date().toISOString(),
            access_count: 0
        };

        userData.passwords[entryId] = entry;

        if (db.updateUserData(ctx.from.id.toString(), userData)) {
            const formattedEntry = Utils.formatEntry(entry);
            ctx.reply(`✅ **Password berhasil disimpan!**\n\n**ID:** \`${entryId}\`\n\n${formattedEntry}`,
                { parse_mode: 'Markdown' });
        } else {
            ctx.reply('❌ Error menyimpan password');
        }
    }
});

// ========================================
// ERROR HANDLING
// ========================================
bot.catch((err, ctx) => {
    console.error('Bot error:', err);
    ctx.reply('❌ Terjadi error. Silahkan coba lagi atau hubungi admin.');
});

// ========================================
// BOT STARTUP
// ========================================
console.log('🤖 Password Manager Bot is starting...');
console.log(`👤 Admin ID: ${ADMIN_ID}`);
console.log(`📁 Database file: ${DB_FILE}`);

bot.launch().then(() => {
    console.log('✅ Bot started successfully!');
}).catch(err => {
    console.error('❌ Failed to start bot:', err);
});

// Enable graceful stop
process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));
