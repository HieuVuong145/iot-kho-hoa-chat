// Điểm vào server: MongoDB → seed → HTTP + Socket.IO → MQTT → giám sát → Telegram.
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import { Server as SocketServer } from 'socket.io';
import config from './config.js';
import bus from './bus.js';
import { seed } from './seed.js';
import api from './routes/api.js';
import { startMqtt } from './mqtt.js';
import { startMonitor } from './services/monitor.js';
import { startTelegram } from './telegram.js';
import { startDiscovery } from './discovery.js';

const SOCKET_EVENTS = [
  'telemetry', 'state', 'alert', 'alert_ack', 'cmd_status', 'device_status',
  'device_info', 'vision', 'gate', 'point', 'server_status',
];

async function main() {  // [Role 3] KHỞI ĐỘNG SERVER: MongoDB, web, Socket.IO, MQTT, Telegram
  await mongoose.connect(config.mongoUrl, { serverSelectionTimeoutMS: 5000 });
  console.log(`[db] Đã kết nối ${config.mongoUrl}`);
  await seed();

  const app = express();
  app.use(cookieParser(config.sessionSecret));
  app.use('/api', api);
  app.use(express.static(config.publicDir));
  app.use('/shared', express.static(path.join(config.rootDir, '..', 'shared')));
  app.use('/vendor', express.static(path.join(config.rootDir, 'node_modules', 'chart.js', 'dist')));

  const server = http.createServer(app);
  const io = new SocketServer(server);
  for (const ev of SOCKET_EVENTS) bus.on(ev, (data) => io.emit(ev, data));

  await new Promise((resolve) => server.listen(config.port, resolve));
  console.log(`[http] Dashboard: http://localhost:${config.port}`);
  if (!config.adminPassword) console.warn('[http] ADMIN_PASSWORD trống: không cần đăng nhập (chỉ dùng khi phát triển)');

  startMqtt();
  startDiscovery();
  startMonitor();
  startTelegram();
}

main().catch((e) => {
  console.error('Không khởi động được server:', e.message);
  process.exit(1);
});
