// Đọc cấu hình từ server/.env (SPEC mục 9).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
dotenv.config({ path: path.join(root, '.env'), quiet: true });

const env = process.env;

export default {
  port: Number(env.PORT || 3000),
  mongoUrl: env.MONGO_URL || 'mongodb://localhost:27017/hazmat',
  mqttUrl: env.MQTT_URL || 'mqtt://localhost:1883',
  mqttUser: env.MQTT_USER || undefined,
  mqttPass: env.MQTT_PASS || undefined,
  telegramToken: env.TELEGRAM_TOKEN || '',
  telegramChatIds: (env.TELEGRAM_CHAT_IDS || '').split(',').map((s) => s.trim()).filter(Boolean),
  ackTimeoutMs: Number(env.ACK_TIMEOUT_MS || 3000),
  adminPassword: env.ADMIN_PASSWORD || '',
  sessionSecret: env.SESSION_SECRET || 'dev-secret-doi-trong-env',
  rootDir: root,
  publicDir: path.join(root, 'public'),
  snapDir: path.join(root, 'public', 'snaps'),
};
