// Bot Telegram (SPEC 9.4): nhận lệnh từ chat được phép, gửi cảnh báo theo mức.
import fs from 'node:fs';
import path from 'node:path';
import TelegramBot from 'node-telegram-bot-api';
import { Alert, Device, Point } from './models/index.js';
import { ackAlert } from './services/alerts.js';
import { sendCommand } from './services/commands.js';
import { alertText, commandResultText, statusText } from './services/messages.js';
import config from './config.js';
import bus from './bus.js';

const WARNING_DEDUPE_MS = 60_000;
const QUIET_INFO = new Set(['gas_clear', 'device_online']);
const lastSent = new Map(); // `${zone}:${type}` → ms

let bot = null;

const HELP = [
  'Lệnh:',
  '/status – tình trạng các khu',
  '/fan khuA on [phút] – bật quạt (mặc định 10 phút)',
  '/fan khuA off [phút] – tắt quạt',
  '/auto khuA – quạt về tự động',
  '/silence [phút] – tắt tiếng còi báo động',
  '/check – kiểm tra cổng bằng camera',
  '/pir on|off – bật/tắt tự kiểm tra khi có người tới cổng',
  '/alerts – 5 sự cố gần nhất',
].join('\n');

function allowed(chatId) {  // [Role 3] Chỉ cho phép chat id có trong danh sách
  return config.telegramChatIds.includes(String(chatId));
}

async function sendToAll(text, opts = {}) {  // [Role 3] Gửi tin chữ tới mọi chat được phép
  for (const id of config.telegramChatIds) {
    try {
      await bot.sendMessage(id, text, opts);
    } catch (e) {
      console.error(`[telegram] Không gửi được tới ${id}:`, e.message);
    }
  }
}

async function sendPhotoToAll(file, caption, opts = {}) {  // [Role 3] Gửi ảnh tới mọi chat được phép
  for (const id of config.telegramChatIds) {
    try {
      await bot.sendPhoto(id, fs.createReadStream(file), { caption, ...opts }, { contentType: 'image/jpeg' });
    } catch (e) {
      console.error(`[telegram] Không gửi được ảnh tới ${id}:`, e.message);
    }
  }
}

// Chính sách gửi (SPEC 9.4).
async function onAlert(a) {  // [Role 3] GỬI CẢNH BÁO: nghiêm trọng gửi ngay, cảnh báo giống nhau cách 60 giây
  const text = alertText(a);
  if (a.severity === 'critical') {
    const buttons = [[{ text: '✔️ Đã biết', callback_data: `ack:${a.alert_id}` }]];
    if (a.type === 'gas_alarm') buttons[0].push({ text: '🔕 Tắt tiếng còi', callback_data: 'silence' });
    return sendToAll(text, { reply_markup: { inline_keyboard: buttons } });
  }
  if (a.severity === 'warning') {
    const key = `${a.zone}:${a.type}`;
    const prev = lastSent.get(key) || 0;
    if (Date.now() - prev < WARNING_DEDUPE_MS) return;
    lastSent.set(key, Date.now());
    const img = a.img ? path.join(config.publicDir, a.img) : null;
    if (img && fs.existsSync(img)) return sendPhotoToAll(img, text);
    return sendToAll(text);
  }
  if (QUIET_INFO.has(a.type)) return sendToAll(text, { disable_notification: true });
}

function parseMinutes(arg) {  // [Role 3] Đổi số phút người dùng gõ thành giây
  if (arg === undefined) return undefined;
  const n = Number(arg);
  return Number.isInteger(n) && n > 0 ? n * 60 : null;
}

const ZONE_ALIASES = { khua: 'khuA', a: 'khuA', khub: 'khuB', b: 'khuB' };
const parseZone = (s) => ZONE_ALIASES[String(s || '').toLowerCase()];  // [Role 3] Hiểu tên khu: khuA, a, khuB, b

async function handleCommand(msg) {  // [Role 3] NHẬN LỆNH TỪ TELEGRAM: /status, /fan, /auto, /silence, /check...
  const chatId = msg.chat.id;
  const [rawCmd, ...args] = msg.text.trim().split(/\s+/);
  const cmd = rawCmd.split('@')[0].toLowerCase();
  const reply = (text, opts) => bot.sendMessage(chatId, text, opts);
  if (!allowed(chatId)) {
    // Chat lạ: chỉ cho biết chat id để quản trị thêm vào TELEGRAM_CHAT_IDS, không nhận lệnh.
    if (cmd === '/start') return reply(`Chat id của bạn: ${chatId}\nNhờ quản trị thêm vào TELEGRAM_CHAT_IDS để dùng bot.`);
    return;
  }

  switch (cmd) {
    case '/start':
    case '/help':
      return reply(`Hệ thống giám sát kho hóa chất.\nChat id: ${chatId}\n\n${HELP}`);

    case '/status': {
      const [points, devices] = await Promise.all([Point.find().lean(), Device.find().lean()]);
      return reply(statusText(points, devices), { parse_mode: 'Markdown' });
    }

    case '/fan': {
      const zone = parseZone(args[0]);
      const value = (args[1] || '').toLowerCase();
      const duration = parseMinutes(args[2]);
      if (!zone || !['on', 'off'].includes(value) || duration === null) return reply('Cú pháp: /fan khuA on [phút]');
      const r = await sendCommand({ zone, action: 'fan', value, duration_s: duration, source: 'telegram' });
      return reply(commandResultText(r, `Quạt ${zone === 'khuA' ? 'Khu A' : 'Khu B'} ${value === 'on' ? 'bật' : 'tắt'}.`));
    }

    case '/auto': {
      const zone = parseZone(args[0]);
      if (!zone) return reply('Cú pháp: /auto khuA');
      const r = await sendCommand({ zone, action: 'mode', value: 'AUTO', source: 'telegram' });
      return reply(commandResultText(r, 'Quạt về chế độ tự động.'));
    }

    case '/silence': {
      const duration = parseMinutes(args[0]);
      if (duration === null) return reply('Cú pháp: /silence [phút]');
      const r = await sendCommand({ zone: 'sys', action: 'silence', duration_s: duration, source: 'telegram' });
      return reply(commandResultText(r, 'Đã tắt tiếng còi. Quạt vẫn chạy.'));
    }

    case '/check': {
      const r = await sendCommand({ zone: 'cong', action: 'gate_check', source: 'telegram' });
      return reply(commandResultText(r, 'Đang kiểm tra cổng, kết quả sẽ gửi sau.'));
    }

    case '/pir': {
      const value = (args[0] || '').toLowerCase();
      if (!['on', 'off'].includes(value)) return reply('Cú pháp: /pir on hoặc /pir off');
      const r = await sendCommand({ zone: 'cong', action: 'pir', value, source: 'telegram' });
      return reply(commandResultText(r, value === 'on' ? 'Đã bật tự kiểm tra khi có người tới cổng.' : 'Đã tắt tự kiểm tra; cổng chỉ kiểm tra khi bấm nút.'));
    }

    case '/alerts': {
      const list = await Alert.find().sort({ ts: -1 }).limit(5).lean();
      if (!list.length) return reply('Chưa có sự cố.');
      const fmt = (d) => new Date(d).toLocaleTimeString('vi-VN', { hour12: false });
      return reply(list.map((a) => `${fmt(a.ts)} ${alertText(a)}${a.ack_at ? ' ✔️' : ''}`).join('\n'));
    }

    default:
      return reply(HELP);
  }
}

async function handleCallback(q) {  // [Role 3] Xử lý nút bấm dưới tin nhắn: Đã biết, Tắt tiếng còi
  if (!allowed(q.message?.chat.id)) return bot.answerCallbackQuery(q.id);
  const who = q.from.username ? `@${q.from.username}` : q.from.first_name;
  if (q.data.startsWith('ack:')) {
    await ackAlert(q.data.slice(4), `telegram:${who}`);
    await bot.answerCallbackQuery(q.id, { text: 'Đã ghi nhận' });
    return bot.editMessageReplyMarkup({ inline_keyboard: [] }, { chat_id: q.message.chat.id, message_id: q.message.message_id });
  }
  if (q.data === 'silence') {
    const r = await sendCommand({ zone: 'sys', action: 'silence', source: 'telegram' });
    return bot.answerCallbackQuery(q.id, { text: commandResultText(r, 'Đã tắt tiếng còi 5 phút') });
  }
  return bot.answerCallbackQuery(q.id);
}

export function startTelegram() {  // [Role 3] Khởi động bot, nhận tin bằng long polling
  if (!config.telegramToken) {
    console.log('[telegram] Chưa có TELEGRAM_TOKEN: tắt bot');
    return;
  }
  bot = new TelegramBot(config.telegramToken, { polling: true });
  bot.on('polling_error', (e) => console.error('[telegram]', e.code || e.message));
  bot.on('message', (msg) => {
    if (!msg.text?.startsWith('/')) return;
    handleCommand(msg).catch((e) => console.error('[telegram] Lỗi lệnh:', e.message));
  });
  bot.on('callback_query', (q) => handleCallback(q).catch((e) => console.error('[telegram] Lỗi nút:', e.message)));
  bus.on('alert', (a) => onAlert(a).catch((e) => console.error('[telegram]', e.message)));
  if (!config.telegramChatIds.length) {
    console.warn('[telegram] TELEGRAM_CHAT_IDS trống: nhắn /start cho bot để xem chat id rồi điền vào .env');
  }
  console.log(`[telegram] Bot đang chạy, gửi tới ${config.telegramChatIds.length} chat`);
}

