const { Telegraf } = require('telegraf');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

const bot = new Telegraf('7943249993:AAGVxlx7pRRpNP8QK6RinQdq5T02e_AoQBU');

// ===== ADMIN USER IDS =====
const ADMIN_IDS = ['6312194526']; // Ganti dengan Telegram ID admin

// ===== JSON DATABASE PATHS =====
const DB_PATHS = {
  users: 'data/users.json',
  stats: 'data/stats.json',
  config: 'data/config.json',
  blocked: 'data/blocked_users.json',
  user_limits: 'data/user_limits.json',
  daily_stats: 'data/daily_stats.json',
  error_logs: 'data/error_logs.json',
  api_status: 'data/api_status.json',
  bins: 'data/bins.json'
};

// ===== DEFAULT JSON STRUCTURES =====
const DEFAULT_DATA = {
  users: {},
  stats: {
    total_users: 0,
    total_cards_generated: 0,
    total_requests: 0,
    daily_active_users: 0,
    api_calls_today: 0,
    bot_started: new Date().toISOString()
  },
  config: {
    max_cards_per_request: 50,
    delay_between_requests: 1,
    maintenance_mode: false,
    announcement: "🤖 Card Generator Bot - Support all custom formats!",
    rate_limit_per_minute: 10,
    admin_ids: ADMIN_IDS
  },
  blocked: [],
  user_limits: {},
  daily_stats: {},
  error_logs: [],
  api_status: {
    binlist_net: { status: 'unknown', last_check: null },
    freebinchecker: { status: 'unknown', last_check: null }
  },
  bins: {}
};

// ===== JSON DATABASE FUNCTIONS =====
function ensureDataDir() {
  if (!fs.existsSync('data')) {
    fs.mkdirSync('data');
    console.log('📁 Created data directory');
  }
}

function loadJSON(filePath, defaultData = {}) {
  try {
    if (!fs.existsSync(filePath)) {
      fs.writeFileSync(filePath, JSON.stringify(defaultData, null, 2));
      console.log(`📄 Created ${filePath} with default data`);
      return defaultData;
    }
    const data = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    console.error(`Error loading ${filePath}:`, error);
    return defaultData;
  }
}

function saveJSON(filePath, data) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
    return true;
  } catch (error) {
    console.error(`Error saving ${filePath}:`, error);
    return false;
  }
}

function initializeDatabase() {
  ensureDataDir();
  
  // Initialize all JSON files
  Object.keys(DB_PATHS).forEach(key => {
    const filePath = DB_PATHS[key];
    const defaultData = DEFAULT_DATA[key];
    loadJSON(filePath, defaultData);
  });
  
  console.log('🗄️ Database initialized');
}

function logError(error, context = '') {
  const errorLogs = loadJSON(DB_PATHS.error_logs, []);
  errorLogs.push({
    timestamp: new Date().toISOString(),
    context: context,
    error: error.message || error,
    stack: error.stack || ''
  });
  
  // Keep only last 100 errors
  if (errorLogs.length > 100) {
    errorLogs.splice(0, errorLogs.length - 100);
  }
  
  saveJSON(DB_PATHS.error_logs, errorLogs);
}

function updateUserStats(userId, username, action = 'request') {
  const users = loadJSON(DB_PATHS.users, {});
  const now = new Date().toISOString();
  
  if (!users[userId]) {
    users[userId] = {
      user_id: userId,
      username: username || 'Unknown',
      first_seen: now,
      total_requests: 0,
      total_cards_generated: 0,
      last_active: now,
      blocked: false
    };
  }
  
  users[userId].last_active = now;
  users[userId].username = username || users[userId].username;
  
  if (action === 'request') {
    users[userId].total_requests++;
  } else if (action === 'cards') {
    users[userId].total_cards_generated++;
  }
  
  saveJSON(DB_PATHS.users, users);
}

function updateGlobalStats(action, count = 1) {
  const stats = loadJSON(DB_PATHS.stats, DEFAULT_DATA.stats);
  
  switch (action) {
    case 'request':
      stats.total_requests += count;
      break;
    case 'cards':
      stats.total_cards_generated += count;
      break;
    case 'api_call':
      stats.api_calls_today += count;
      break;
  }
  
  // Update total users
  const users = loadJSON(DB_PATHS.users, {});
  stats.total_users = Object.keys(users).length;
  
  // Update daily active users (last 24 hours)
  const oneDayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);
  stats.daily_active_users = Object.values(users).filter(user => 
    new Date(user.last_active) > oneDayAgo
  ).length;
  
  saveJSON(DB_PATHS.stats, stats);
}

function isAdmin(userId) {
  const config = loadJSON(DB_PATHS.config, DEFAULT_DATA.config);
  return config.admin_ids.includes(userId.toString());
}

function isBlocked(userId) {
  const blocked = loadJSON(DB_PATHS.blocked, []);
  return blocked.includes(userId.toString());
}

function getUserLimit(userId) {
  const limits = loadJSON(DB_PATHS.user_limits, {});
  const config = loadJSON(DB_PATHS.config, DEFAULT_DATA.config);
  return limits[userId] || config.max_cards_per_request;
}

// ===== CARD GENERATION FUNCTIONS =====
function generateLuhn(partial) {
  if (partial.length !== 15) {
    console.log(`Warning: Partial length is ${partial.length}, expected 15`);
  }
  
  function calculateLuhnSum(number) {
    let sum = 0;
    let isEven = false;
    
    for (let i = number.length - 1; i >= 0; i--) {
      let digit = parseInt(number[i]);
      
      if (isEven) {
        digit *= 2;
        if (digit > 9) {
          digit -= 9;
        }
      }
      
      sum += digit;
      isEven = !isEven;
    }
    
    return sum;
  }
  
  for (let checkDigit = 0; checkDigit < 10; checkDigit++) {
    const candidate = partial + checkDigit;
    if (calculateLuhnSum(candidate) % 10 === 0) {
      return candidate;
    }
  }
  
  return partial + '0';
}

function generateCard(bin) {
  const targetLength = 16;
  let cardNumber = bin;
  
  while (cardNumber.length < targetLength - 1) {
    cardNumber += Math.floor(Math.random() * 10);
  }
  
  if (cardNumber.length > targetLength - 1) {
    cardNumber = cardNumber.substring(0, targetLength - 1);
  }
  
  return generateLuhn(cardNumber);
}

async function lookupBIN(bin) {
  updateGlobalStats('api_call');
  
  try {
    const response = await axios.get(`https://lookup.binlist.net/${bin}`, {
      headers: {
        'Accept-Version': '3',
        'User-Agent': 'Mozilla/5.0 (compatible; BINBot/1.0)'
      },
      timeout: 10000
    });

    const data = response.data;
    
    // Update API status
    const apiStatus = loadJSON(DB_PATHS.api_status, DEFAULT_DATA.api_status);
    apiStatus.binlist_net = { status: 'online', last_check: new Date().toISOString() };
    saveJSON(DB_PATHS.api_status, apiStatus);
    
    return {
      success: true,
      bin: bin,
      scheme: data.scheme?.toUpperCase() || 'UNKNOWN',
      type: data.type?.toUpperCase() || 'UNKNOWN',
      brand: data.brand || 'Unknown',
      country: data.country?.name || 'Unknown',
      countryCode: data.country?.alpha2 || 'XX',
      flag: data.country?.emoji || '🏳️',
      currency: data.country?.currency || 'XXX',
      bank: data.bank?.name || 'Unknown Bank',
      bankUrl: data.bank?.url || '',
      bankPhone: data.bank?.phone || '',
      bankCity: data.bank?.city || '',
      prepaid: data.prepaid,
      length: data.number?.length || 16
    };
    
  } catch (error) {
    // Update API status
    const apiStatus = loadJSON(DB_PATHS.api_status, DEFAULT_DATA.api_status);
    apiStatus.binlist_net = { status: 'offline', last_check: new Date().toISOString() };
    
    try {
      const fallbackResponse = await axios.get(`https://api.freebinchecker.com/bin/${bin}`, {
        timeout: 10000
      });

      const data = fallbackResponse.data;
      
      if (data.valid) {
        apiStatus.freebinchecker = { status: 'online', last_check: new Date().toISOString() };
        saveJSON(DB_PATHS.api_status, apiStatus);
        
        return {
          success: true,
          bin: bin,
          scheme: data.card?.scheme?.toUpperCase() || 'UNKNOWN',
          type: data.card?.type?.toUpperCase() || 'UNKNOWN',
          brand: data.card?.scheme || 'Unknown',
          country: data.country?.name || 'Unknown',
          countryCode: data.country?.['alpha 2 code'] || 'XX',
          flag: getCountryFlag(data.country?.['alpha 2 code']),
          currency: data.country?.currency || 'XXX',
          currencyName: data.country?.['currency name'] || 'Unknown',
          bank: data.issuer?.name || 'Unknown Bank',
          bankUrl: data.issuer?.url || '',
          bankPhone: data.issuer?.tel || '',
          prepaid: data.card?.prepaid,
          length: parseInt(data.card?.length) || 16
        };
      }
    } catch (fallbackError) {
      apiStatus.freebinchecker = { status: 'offline', last_check: new Date().toISOString() };
      saveJSON(DB_PATHS.api_status, apiStatus);
      
      logError(fallbackError, 'BIN Lookup Fallback');
      
      return {
        success: false,
        bin: bin,
        scheme: 'UNKNOWN',
        type: 'UNKNOWN',
        brand: 'Unknown',
        country: 'Unknown',
        countryCode: 'XX',
        flag: '🏳️',
        currency: 'XXX',
        bank: 'Unknown Bank'
      };
    }
  }
}

function getCountryFlag(countryCode) {
  const flagMap = {
    'US': '🇺🇸', 'ID': '🇮🇩', 'GB': '🇬🇧', 'CA': '🇨🇦', 'AU': '🇦🇺',
    'DE': '🇩🇪', 'FR': '🇫🇷', 'JP': '🇯🇵', 'KR': '🇰🇷', 'CN': '🇨🇳',
    'IN': '🇮🇳', 'BR': '🇧🇷', 'RU': '🇷🇺', 'SG': '🇸🇬', 'MY': '🇲🇾',
    'TH': '🇹🇭', 'PH': '🇵🇭', 'VN': '🇻🇳', 'MX': '🇲🇽', 'IT': '🇮🇹',
    'ES': '🇪🇸', 'NL': '🇳🇱', 'CH': '🇨🇭', 'SE': '🇸🇪', 'NO': '🇳🇴'
  };
  return flagMap[countryCode] || '🏳️';
}

function generateCustomCard(input) {
  const parts = input.split('|');
  
  if (parts.length < 2) {
    return null;
  }
  
  let cardNumber = parts[0] || '';
  let month = parts[1] || '';
  let year = parts[2] || '';
  let cvv = parts[3] || '';
  
  const targetLength = 16;
  
  if (cardNumber.includes('x')) {
    cardNumber = cardNumber.replace(/x/g, () => Math.floor(Math.random() * 10));
  }
  
  if (cardNumber.length < targetLength - 1) {
    const needed = (targetLength - 1) - cardNumber.length;
    for (let i = 0; i < needed; i++) {
      cardNumber += Math.floor(Math.random() * 10);
    }
  } else if (cardNumber.length > targetLength - 1) {
    cardNumber = cardNumber.substring(0, targetLength - 1);
  }
  
  cardNumber = generateLuhn(cardNumber);
  
  if (month.includes('x')) {
    month = month.replace(/x/g, () => Math.floor(Math.random() * 10));
    const monthNum = parseInt(month);
    if (monthNum < 1 || monthNum > 12) {
      month = String(Math.floor(Math.random() * 12) + 1).padStart(2, '0');
    } else {
      month = String(monthNum).padStart(2, '0');
    }
  } else if (month === '' || !month) {
    month = String(Math.floor(Math.random() * 12) + 1).padStart(2, '0');
  }
  
  if (year.includes('x')) {
    year = year.replace(/x/g, () => Math.floor(Math.random() * 10));
    if (year.length === 2) {
      const currentCentury = Math.floor(new Date().getFullYear() / 100) * 100;
      year = currentCentury + parseInt(year);
    }
    const currentYear = new Date().getFullYear();
    if (parseInt(year) < currentYear) {
      year = String(currentYear + Math.floor(Math.random() * 8) + 1);
    }
  } else if (year === '' || !year) {
    const currentYear = new Date().getFullYear();
    year = String(currentYear + Math.floor(Math.random() * 8) + 1);
  }
  
  if (cvv.includes('x')) {
    cvv = cvv.replace(/x/g, () => Math.floor(Math.random() * 10));
    if (cvv.length < 3) {
      cvv = cvv.padStart(3, '0');
    } else if (cvv.length > 3) {
      cvv = cvv.substring(0, 3);
    }
  } else if (cvv === '' || !cvv) {
    cvv = String(Math.floor(Math.random() * 900) + 100);
  }
  
  return {
    cardNumber,
    month,
    year,
    cvv
  };
}

function validateCardLength(card) {
  if (card.cardNumber.length !== 16) {
    console.error(`Invalid card length: ${card.cardNumber.length} for ${card.cardNumber}`);
    if (card.cardNumber.length < 16) {
      while (card.cardNumber.length < 15) {
        card.cardNumber += Math.floor(Math.random() * 10);
      }
      card.cardNumber = generateLuhn(card.cardNumber.substring(0, 15));
    } else if (card.cardNumber.length > 16) {
      card.cardNumber = generateLuhn(card.cardNumber.substring(0, 15));
    }
  }
  return card;
}

async function generateMultipleCards(input, count) {
  const cards = [];
  
  for (let i = 0; i < count; i++) {
    let result;
    
    if (input.includes('|')) {
      result = generateCustomCard(input);
    } else {
      const cardNumber = generateCard(input);
      const month = String(Math.floor(Math.random() * 12) + 1).padStart(2, '0');
      const currentYear = new Date().getFullYear();
      const year = String(currentYear + Math.floor(Math.random() * 8) + 1);
      const cvv = String(Math.floor(Math.random() * 900) + 100);
      
      result = { cardNumber, month, year, cvv };
    }
    
    if (result) {
      result = validateCardLength(result);
      cards.push(result);
    }
  }
  
  return cards;
}

function formatBINInfo(binInfo) {
  if (!binInfo.success) {
    return `
❌ <b>BIN Information Not Found</b>

🔍 <b>BIN:</b> <code>${binInfo.bin}</code>
⚠️ Data not available in database
    `;
  }

  return `
📊 <b>BIN Information</b>

🏦 <b>BIN:</b> <code>${binInfo.bin}</code>
💳 <b>Scheme:</b> ${binInfo.scheme}
🎯 <b>Type:</b> ${binInfo.type}
🏷️ <b>Brand:</b> ${binInfo.brand || 'Unknown'}

🌍 <b>Country:</b> ${binInfo.flag} ${binInfo.country}
💰 <b>Currency:</b> ${binInfo.currency}
🏢 <b>Bank:</b> ${binInfo.bank}
${binInfo.bankCity ? `🏙️ <b>City:</b> ${binInfo.bankCity}` : ''}
${binInfo.bankPhone ? `📞 <b>Phone:</b> ${binInfo.bankPhone}` : ''}
${binInfo.prepaid !== null ? `\n💳 ${binInfo.prepaid ? 'Prepaid' : 'Not Prepaid'}` : ''}
  `;
}

function formatMultipleCardsWithBIN(cards, binInfo) {
  const cardsText = cards.map(card => {
    return `<code>${card.cardNumber}|${card.month}|${card.year}|${card.cvv}</code>`;
  }).join('\n');

  return `${formatBINInfo(binInfo)}

💳 <b>Generated Cards:</b>
${cardsText}`;
}

// ===== BOT COMMANDS =====

// Command /start
bot.start((ctx) => {
  const userId = ctx.from.id;
  const username = ctx.from.username;
  
  // Check if maintenance mode
  const config = loadJSON(DB_PATHS.config, DEFAULT_DATA.config);
  if (config.maintenance_mode && !isAdmin(userId)) {
    return ctx.replyWithHTML(`
🔧 <b>Bot sedang dalam maintenance</b>

Silakan coba lagi nanti.
    `);
  }
  
  // Check if blocked
  if (isBlocked(userId)) {
    return ctx.replyWithHTML(`
🚫 <b>Akses Ditolak</b>

Akun Anda telah diblokir dari menggunakan bot ini.
    `);
  }
  
  updateUserStats(userId, username);
  updateGlobalStats('request');
  
  const welcomeMessage = `
${config.announcement}

📖 Gunakan /help untuk melihat panduan lengkap.
🎯 Contoh: <code>/gen 4027665890</code>
🔢 Generate multiple: <code>/gen 4027665890 10</code>
🔍 Fitur BIN Lookup otomatis dengan info bank, negara, dan mata uang!

✨ <b>Support All Custom Formats seperti Namsogen!</b>
  `;
  
  ctx.replyWithHTML(welcomeMessage);
});

// Command /help
bot.help((ctx) => {
  const userId = ctx.from.id;
  updateUserStats(userId, ctx.from.username);
  
  const helpMessage = `
📚 <b>Panduan Penggunaan - Support All Formats!</b>

🔹 <b>Generate Basic:</b>
<code>/gen 4027665890</code> - BIN only
<code>/gen 4027665890 10</code> - Multiple cards

🔹 <b>Full Custom Format:</b>
<code>/gen 4027665890|12|2030|123</code> - Exact values
<code>/gen 4027665890|xx|xxxx|xxx</code> - All random

🔹 <b>Mixed Custom (Like Namsogen):</b>
<code>/gen 4027665890|12|203x|xxx</code> - Year 203 + 1 random
<code>/gen 40276658xx|1x|20xx|xxx</code> - BIN + 2 random, month 1 + 1 random
<code>/gen 4027xxxxxxxx|xx|xxxx|xxx</code> - BIN + 8 random digits
<code>/gen 402766589x|0x|202x|x9x</code> - Mix anywhere!

📝 <b>Format Rules:</b>
• <code>x</code> = Replace dengan digit random (0-9)
• Bisa digunakan di mana saja: BIN, month, year, CVV
• <code>12|203x</code> = month 12, year 203 + 1 digit random
• <code>1x|20xx</code> = month 1 + 1 digit, year 20 + 2 digit random

🌟 <b>Examples yang Supported:</b>
• <code>/gen 4027665890|12|203x</code>
• <code>/gen 40276658xx|xx|xxxx|xxx</code>
• <code>/gen 4111111111111x|1x|202x|xxx</code>
• <code>/gen 5555xxxxxxxxxxxx|xx|xxxx|xxx</code>

🔍 <b>BIN Lookup Features:</b>
• 🏦 Bank information
• 🌍 Country + flag emoji
• 💰 Currency info
• 💳 Card type & brand

✨ <b>Maksimal:</b> 50 cards per request
📱 <b>Output:</b> Ready to copy format!
  `;
  
  ctx.replyWithHTML(helpMessage);
});

// Command /gen
bot.command('gen', async (ctx) => {
  const userId = ctx.from.id;
  const username = ctx.from.username;
  
  // Check maintenance mode
  const config = loadJSON(DB_PATHS.config, DEFAULT_DATA.config);
  if (config.maintenance_mode && !isAdmin(userId)) {
    return ctx.replyWithHTML('🔧 Bot sedang dalam maintenance');
  }
  
  // Check if blocked
  if (isBlocked(userId)) {
    return ctx.replyWithHTML('🚫 Akses ditolak');
  }
  
  const args = ctx.message.text.split(' ').slice(1);
  
  if (args.length === 0) {
    return ctx.replyWithHTML(`
❌ <b>Input tidak valid!</b>

📖 Contoh penggunaan:
<code>/gen 4027665890</code> - BIN only
<code>/gen 4027665890 10</code> - Multiple cards
<code>/gen 4027665890|12|203x|xxx</code> - Custom format
<code>/gen 40276658xx|1x|20xx|xxx</code> - Mixed custom

Gunakan /help untuk panduan lengkap.
    `);
  }
  
  try {
    let input = args[0];
    let count = 1;
    
    if (args.length > 1) {
      const parsedCount = parseInt(args[1]);
      if (isNaN(parsedCount) || parsedCount < 1) {
        throw new Error('Jumlah harus berupa angka positif');
      }
      
      const userLimit = getUserLimit(userId);
      if (parsedCount > userLimit) {
        throw new Error(`Maksimal ${userLimit} cards per request untuk Anda`);
      }
      count = parsedCount;
    }

    let binForLookup = input;
    if (input.includes('|')) {
      binForLookup = input.split('|')[0];
    }
    
    let cleanBin = binForLookup.replace(/x/g, '');
    if (cleanBin.length < 6) {
      cleanBin = cleanBin.substring(0, Math.min(cleanBin.length, 8));
    } else {
      cleanBin = cleanBin.substring(0, 6);
    }

    const loadingMsg = await ctx.replyWithHTML('🔍 <b>Generating cards dan looking up BIN info...</b>');

    const binInfo = await lookupBIN(cleanBin);
    const cards = await generateMultipleCards(input, count);
    
    if (cards.length === 0) {
      throw new Error('Gagal generate cards');
    }

    await ctx.deleteMessage(loadingMsg.message_id).catch(() => {});
    
    // Update statistics
    updateUserStats(userId, username, 'request');
    updateUserStats(userId, username, 'cards');
    updateGlobalStats('request');
    updateGlobalStats('cards', cards.length);
    
    let responseMessage;
    
    if (count === 1) {
      const card = cards[0];
      responseMessage = `${formatBINInfo(binInfo)}

✅ <b>Card Generated Successfully!</b>

💳 <b>Generated Card:</b>
<code>${card.cardNumber}|${card.month}|${card.year}|${card.cvv}</code>

📋 <b>Formatted:</b>
<code>${card.cardNumber}</code>
<code>${card.month}/${card.year}</code>
<code>${card.cvv}</code>

<i>Tap untuk copy • Generated at ${new Date().toLocaleString('id-ID')}</i>
      `;
    } else {
      const formattedContent = formatMultipleCardsWithBIN(cards, binInfo);
      responseMessage = `${formattedContent}

✅ <b>${count} Cards Generated Successfully!</b>

📊 <b>Total:</b> ${cards.length} cards

<i>Tap untuk copy • Generated at ${new Date().toLocaleString('id-ID')}</i>
      `;
    }
    
    if (responseMessage.length > 4000) {
      const cardsPerMessage = 20;
      
      await ctx.replyWithHTML(formatBINInfo(binInfo));
      await ctx.replyWithHTML(`
✅ <b>${count} Cards Generated Successfully!</b>
📊 <b>Total:</b> ${cards.length} cards
📦 <b>Sending in parts...</b>
      `);
      
      for (let i = 0; i < cards.length; i += cardsPerMessage) {
        const chunk = cards.slice(i, i + cardsPerMessage);
        const formattedChunk = chunk.map(card => 
          `<code>${card.cardNumber}|${card.month}|${card.year}|${card.cvv}</code>`
        ).join('\n');
        
        await new Promise(resolve => setTimeout(resolve, 1000));
        await ctx.replyWithHTML(`
💳 <b>Cards ${i + 1}-${Math.min(i + cardsPerMessage, cards.length)}:</b>
${formattedChunk}
        `);
      }
    } else {
      await ctx.replyWithHTML(responseMessage);
    }
    
  } catch (error) {
    logError(error, 'Generate Command');
    await ctx.replyWithHTML(`
❌ <b>Error: ${error.message}</b>

🔍 Kemungkinan penyebab:
• BIN tidak valid (minimal 4-6 digit)
• Format custom salah
• Jumlah melebihi limit Anda

📖 Gunakan /help untuk panduan yang benar.
    `);
  }
});

// ===== ADMIN COMMANDS =====

// Admin Stats
bot.command('adminstats', (ctx) => {
  if (!isAdmin(ctx.from.id)) {
    return ctx.reply('🚫 Admin only command');
  }
  
  const stats = loadJSON(DB_PATHS.stats, DEFAULT_DATA.stats);
  const users = loadJSON(DB_PATHS.users, {});
  const blocked = loadJSON(DB_PATHS.blocked, []);
  
  const totalUsers = Object.keys(users).length;
  const blockedCount = blocked.length;
  const activeUsers = Object.values(users).filter(user => 
    new Date(user.last_active) > new Date(Date.now() - 24 * 60 * 60 * 1000)
  ).length;
  
  const uptimeMs = Date.now() - new Date(stats.bot_started).getTime();
  const uptimeDays = Math.floor(uptimeMs / (1000 * 60 * 60 * 24));
  const uptimeHours = Math.floor((uptimeMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
  
  ctx.replyWithHTML(`
📊 <b>Bot Statistics</b>

👥 <b>Users:</b>
• Total Users: ${totalUsers}
• Active (24h): ${activeUsers}
• Blocked: ${blockedCount}

📊 <b>Usage:</b>
• Total Requests: ${stats.total_requests}
• Cards Generated: ${stats.total_cards_generated}
• API Calls Today: ${stats.api_calls_today}

⏰ <b>Uptime:</b>
• ${uptimeDays} days ${uptimeHours} hours
• Started: ${new Date(stats.bot_started).toLocaleString('id-ID')}
  `);
});

// Admin Block User
bot.command('adminblock', (ctx) => {
  if (!isAdmin(ctx.from.id)) {
    return ctx.reply('🚫 Admin only command');
  }
  
  const args = ctx.message.text.split(' ').slice(1);
  if (args.length === 0) {
    return ctx.reply('Usage: /adminblock <user_id>');
  }
  
  const targetUserId = args[0];
  const blocked = loadJSON(DB_PATHS.blocked, []);
  
  if (!blocked.includes(targetUserId)) {
    blocked.push(targetUserId);
    saveJSON(DB_PATHS.blocked, blocked);
  }
  
  // Update user record
  const users = loadJSON(DB_PATHS.users, {});
  if (users[targetUserId]) {
    users[targetUserId].blocked = true;
    saveJSON(DB_PATHS.users, users);
  }
  
  ctx.reply(`✅ User ${targetUserId} has been blocked`);
});

// Admin Unblock User
bot.command('adminunblock', (ctx) => {
  if (!isAdmin(ctx.from.id)) {
    return ctx.reply('🚫 Admin only command');
  }
  
  const args = ctx.message.text.split(' ').slice(1);
  if (args.length === 0) {
    return ctx.reply('Usage: /adminunblock <user_id>');
  }
  
  const targetUserId = args[0];
  let blocked = loadJSON(DB_PATHS.blocked, []);
  
  blocked = blocked.filter(id => id !== targetUserId);
  saveJSON(DB_PATHS.blocked, blocked);
  
  // Update user record
  const users = loadJSON(DB_PATHS.users, {});
  if (users[targetUserId]) {
    users[targetUserId].blocked = false;
    saveJSON(DB_PATHS.users, users);
  }
  
  ctx.reply(`✅ User ${targetUserId} has been unblocked`);
});

// Admin User Info
bot.command('adminuserinfo', (ctx) => {
  if (!isAdmin(ctx.from.id)) {
    return ctx.reply('🚫 Admin only command');
  }
  
  const args = ctx.message.text.split(' ').slice(1);
  if (args.length === 0) {
    return ctx.reply('Usage: /adminuserinfo <user_id>');
  }
  
  const targetUserId = args[0];
  const users = loadJSON(DB_PATHS.users, {});
  const user = users[targetUserId];
  
  if (!user) {
    return ctx.reply('❌ User not found');
  }
  
  const blocked = isBlocked(targetUserId);
  const limit = getUserLimit(targetUserId);
  
  ctx.replyWithHTML(`
👤 <b>User Information</b>

🆔 <b>User ID:</b> <code>${user.user_id}</code>
👤 <b>Username:</b> @${user.username}
📅 <b>First Seen:</b> ${new Date(user.first_seen).toLocaleString('id-ID')}
⏰ <b>Last Active:</b> ${new Date(user.last_active).toLocaleString('id-ID')}

📊 <b>Usage Stats:</b>
• Total Requests: ${user.total_requests}
• Cards Generated: ${user.total_cards_generated}
• Card Limit: ${limit}

🚫 <b>Status:</b> ${blocked ? '🔴 Blocked' : '🟢 Active'}
  `);
});

// Admin Broadcast
bot.command('adminbroadcast', async (ctx) => {
  if (!isAdmin(ctx.from.id)) {
    return ctx.reply('🚫 Admin only command');
  }
  
  const message = ctx.message.text.split(' ').slice(1).join(' ');
  if (!message) {
    return ctx.reply('Usage: /adminbroadcast <message>');
  }
  
  const users = loadJSON(DB_PATHS.users, {});
  const userIds = Object.keys(users);
  
  let successCount = 0;
  let failCount = 0;
  
  const statusMsg = await ctx.reply(`📡 Broadcasting to ${userIds.length} users...`);
  
  for (const userId of userIds) {
    try {
      await bot.telegram.sendMessage(userId, `📢 <b>Announcement</b>\n\n${message}`, {
        parse_mode: 'HTML'
      });
      successCount++;
      
      // Add delay to avoid rate limiting
      await new Promise(resolve => setTimeout(resolve, 100));
    } catch (error) {
      failCount++;
    }
  }
  
  ctx.telegram.editMessageText(
    statusMsg.chat.id,
    statusMsg.message_id,
    null,
    `✅ Broadcast completed!\n\n📤 Sent: ${successCount}\n❌ Failed: ${failCount}`
  );
});

// Admin Config
bot.command('adminconfig', (ctx) => {
  if (!isAdmin(ctx.from.id)) {
    return ctx.reply('🚫 Admin only command');
  }
  
  const config = loadJSON(DB_PATHS.config, DEFAULT_DATA.config);
  
  ctx.replyWithHTML(`
⚙️ <b>Bot Configuration</b>

📊 <b>Limits:</b>
• Max Cards per Request: ${config.max_cards_per_request}
• Rate Limit per Minute: ${config.rate_limit_per_minute}
• Request Delay: ${config.delay_between_requests}s

🔧 <b>Settings:</b>
• Maintenance Mode: ${config.maintenance_mode ? '🔴 ON' : '🟢 OFF'}

📢 <b>Announcement:</b>
${config.announcement}

👑 <b>Admins:</b> ${config.admin_ids.length} users
  `);
});

// Admin Set Max Cards
bot.command('adminsetmaxcards', (ctx) => {
  if (!isAdmin(ctx.from.id)) {
    return ctx.reply('🚫 Admin only command');
  }
  
  const args = ctx.message.text.split(' ').slice(1);
  if (args.length === 0) {
    return ctx.reply('Usage: /adminsetmaxcards <number>');
  }
  
  const maxCards = parseInt(args[0]);
  if (isNaN(maxCards) || maxCards < 1 || maxCards > 100) {
    return ctx.reply('❌ Invalid number. Must be between 1-100');
  }
  
  const config = loadJSON(DB_PATHS.config, DEFAULT_DATA.config);
  config.max_cards_per_request = maxCards;
  saveJSON(DB_PATHS.config, config);
  
  ctx.reply(`✅ Max cards per request set to ${maxCards}`);
});

// Admin Maintenance Mode
bot.command('adminmaintenance', (ctx) => {
  if (!isAdmin(ctx.from.id)) {
    return ctx.reply('🚫 Admin only command');
  }
  
  const config = loadJSON(DB_PATHS.config, DEFAULT_DATA.config);
  config.maintenance_mode = !config.maintenance_mode;
  saveJSON(DB_PATHS.config, config);
  
  ctx.reply(`✅ Maintenance mode ${config.maintenance_mode ? 'enabled' : 'disabled'}`);
});

// Admin Health Check
bot.command('adminhealth', (ctx) => {
  if (!isAdmin(ctx.from.id)) {
    return ctx.reply('🚫 Admin only command');
  }
  
  const apiStatus = loadJSON(DB_PATHS.api_status, DEFAULT_DATA.api_status);
  const stats = loadJSON(DB_PATHS.stats, DEFAULT_DATA.stats);
  const errorLogs = loadJSON(DB_PATHS.error_logs, []);
  
  const memoryUsage = process.memoryUsage();
  const uptime = process.uptime();
  
  const recentErrors = errorLogs.filter(log => 
    new Date(log.timestamp) > new Date(Date.now() - 60 * 60 * 1000)
  ).length;
  
  ctx.replyWithHTML(`
🏥 <b>Bot Health Status</b>

💾 <b>Memory Usage:</b>
• RSS: ${Math.round(memoryUsage.rss / 1024 / 1024)} MB
• Heap Used: ${Math.round(memoryUsage.heapUsed / 1024 / 1024)} MB

⏰ <b>Uptime:</b> ${Math.floor(uptime / 3600)}h ${Math.floor((uptime % 3600) / 60)}m

🌐 <b>API Status:</b>
• binlist.net: ${apiStatus.binlist_net.status === 'online' ? '🟢' : '🔴'} ${apiStatus.binlist_net.status}
• freebinchecker: ${apiStatus.freebinchecker.status === 'online' ? '🟢' : '🔴'} ${apiStatus.freebinchecker.status}

⚠️ <b>Errors (1h):</b> ${recentErrors}
📊 <b>API Calls Today:</b> ${stats.api_calls_today}
  `);
});

// Admin Error Logs
bot.command('adminlogs', (ctx) => {
  if (!isAdmin(ctx.from.id)) {
    return ctx.reply('🚫 Admin only command');
  }
  
  const errorLogs = loadJSON(DB_PATHS.error_logs, []);
  const recentLogs = errorLogs.slice(-10);
  
  if (recentLogs.length === 0) {
    return ctx.reply('✅ No recent errors');
  }
  
  let message = '📋 <b>Recent Error Logs</b>\n\n';
  
  recentLogs.forEach((log, index) => {
    message += `${index + 1}. <b>${log.context || 'Unknown'}</b>\n`;
    message += `   Time: ${new Date(log.timestamp).toLocaleString('id-ID')}\n`;
    message += `   Error: <code>${log.error}</code>\n\n`;
  });
  
  ctx.replyWithHTML(message);
});

// Handle pesan yang tidak dikenali
bot.on('message', (ctx) => {
  const userId = ctx.from.id;
  
  // Skip jika admin command
  if (ctx.message.text && ctx.message.text.startsWith('/admin')) {
    return;
  }
  
  updateUserStats(userId, ctx.from.username);
  
  ctx.replyWithHTML(`
🤔 <b>Perintah tidak dikenali</b>

📖 Gunakan /help untuk melihat perintah yang tersedia.
🎯 Generate + BIN info: <code>/gen 4027665890</code>
🔢 Generate multiple: <code>/gen 4027665890 10</code>
🎨 Custom format: <code>/gen 4027665890|12|203x|xxx</code>
  `);
});

// Error handling
bot.catch((err, ctx) => {
  console.error('Bot error:', err);
  logError(err, 'Bot Error Handler');
  
  if (ctx) {
    ctx.reply('❌ Terjadi kesalahan sistem. Silakan coba lagi.').catch(() => {});
  }
});

// Initialize database dan start bot
initializeDatabase();

bot.launch().then(() => {
  console.log('🤖 Card Generator Bot with Admin Panel started!');
  console.log('🔍 Using binlist.net & freebinchecker.com APIs');
  console.log('🆓 Completely free - no API keys required!');
  console.log('✨ Support all custom formats like Namsogen!');
  console.log('👑 Admin features enabled!');
  console.log('🗄️ JSON database auto-initialized!');
  console.log('📱 Bot ready to use!');
}).catch((err) => {
  console.error('❌ Failed to start bot:', err);
  logError(err, 'Bot Startup');
});

// Graceful shutdown
process.once('SIGINT', () => {
  console.log('🛑 Shutting down bot...');
  bot.stop('SIGINT');
});

process.once('SIGTERM', () => {
  console.log('🛑 Shutting down bot...');
  bot.stop('SIGTERM');
});
