// REST API (SPEC 9.3).
import express, { Router } from 'express';
import { CAM_ID, SENSOR_ZONES, topics } from '../../../shared/contract.js';
import { Alert, Device, GateEvent, Point, Telemetry, VisionEvent } from '../models/index.js';
import { ackAlert, withText } from '../services/alerts.js';
import { sendCommand } from '../services/commands.js';
import { updateConfig } from '../services/configs.js';
import { authEnabled, isLoggedIn, login, logout, requireAuth } from '../auth.js';
import { mqttState, publish } from '../mqtt.js';
import mongoose from 'mongoose';

const router = Router();
router.use(express.json({ limit: '32kb' }));
const startedAt = Date.now();

const clampInt = (v, def, min, max) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : def;
};

function parseDate(v) {
  if (v === undefined || v === '') return null;
  const d = /^\d+$/.test(v) ? new Date(Number(v)) : new Date(v);
  if (Number.isNaN(d.getTime())) throw Object.assign(new Error(`thời gian không hợp lệ: ${v}`), { status: 400 });
  return d;
}

function timeRange(query) {
  const from = parseDate(query.from);
  const to = parseDate(query.to);
  if (!from && !to) return null;
  return { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
}

// ---- Trạng thái ----
router.get('/health', (_req, res) => {
  res.json({
    mqtt: mqttState.connected,
    mongo: mongoose.connection.readyState === 1,
    uptime_s: Math.round((Date.now() - startedAt) / 1000),
  });
});

router.get('/me', (req, res) => res.json({ logged_in: isLoggedIn(req), auth: authEnabled() }));
router.post('/login', login);
router.post('/logout', logout);

router.get('/points', async (_req, res) => {
  res.json(await Point.find().sort({ zone: 1 }).lean());
});

router.get('/devices', async (_req, res) => {
  res.json(await Device.find().sort({ node_id: 1 }).lean());
});

// ---- Lịch sử ----
router.get('/telemetry', async (req, res) => {
  const { zone } = req.query;
  if (!SENSOR_ZONES.includes(zone)) return res.status(400).json({ error: 'zone phải là khuA hoặc khuB' });
  const filter = { zone };
  const ts = timeRange(req.query);
  if (ts) filter.ts = ts;
  const limit = clampInt(req.query.limit, 500, 1, 5000);
  const rows = await Telemetry.find(filter).sort({ ts: -1 }).limit(limit).lean();
  res.json(rows.reverse());
});

router.get('/alerts', async (req, res) => {
  const filter = {};
  if (req.query.severity) filter.severity = req.query.severity;
  if (req.query.zone) filter.zone = req.query.zone;
  const limit = clampInt(req.query.limit, 50, 1, 500);
  const list = await Alert.find(filter).sort({ ts: -1 }).limit(limit).lean();
  res.json(list.map(withText));
});

router.get('/gate', async (req, res) => {
  const limit = clampInt(req.query.limit, 20, 1, 200);
  res.json(await GateEvent.find().sort({ ts: -1 }).limit(limit).lean());
});

router.get('/vision', async (req, res) => {
  const limit = clampInt(req.query.limit, 20, 1, 200);
  res.json(await VisionEvent.find().sort({ ts: -1 }).limit(limit).lean());
});

router.get('/export/telemetry.csv', async (req, res) => {
  const filter = {};
  if (req.query.zone) {
    if (!SENSOR_ZONES.includes(req.query.zone)) return res.status(400).json({ error: 'zone không hợp lệ' });
    filter.zone = req.query.zone;
  }
  const ts = timeRange(req.query);
  if (ts) filter.ts = ts;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="telemetry${req.query.zone ? '-' + req.query.zone : ''}.csv"`);
  res.write('﻿ts,zone,seq,t,h,gas_raw,gas_level,rssi\n');
  const cell = (v) => (v === null || v === undefined ? '' : v);
  for await (const r of Telemetry.find(filter).sort({ ts: 1 }).lean().cursor()) {
    res.write(`${r.ts.toISOString()},${r.zone},${cell(r.seq)},${cell(r.t)},${cell(r.h)},${cell(r.gas_raw)},${cell(r.gas_level)},${cell(r.rssi)}\n`);
  }
  res.end();
});

// ---- Ghi (cần đăng nhập) ----
router.post('/alerts/:alert_id/ack', requireAuth, async (req, res) => {
  const alert = await ackAlert(req.params.alert_id, 'dashboard');
  if (!alert) return res.status(404).json({ error: 'Không có cảnh báo này' });
  res.json(alert);
});

router.post('/points/:zone/config', requireAuth, async (req, res) => {
  const cfg = await updateConfig(req.params.zone, req.body);
  res.json(cfg);
});

router.post('/cmd', requireAuth, async (req, res) => {
  const { zone, action, value, duration_s } = req.body || {};
  const cmd = await sendCommand({ zone, action, value, duration_s, source: 'dashboard' });
  const code = cmd.reason === 'device_offline' ? 409 : cmd.status === 'timeout' ? 504 : 200;
  res.status(code).json(cmd);
});

// Chụp hiệu chỉnh: gửi thẳng tới camera, node01 bỏ qua vì không khớp event_id.
router.post('/vision/test', requireAuth, async (_req, res) => {
  const cam = await Device.findOne({ node_id: CAM_ID }).lean();
  if (!cam?.online) return res.status(409).json({ error: 'Camera đang offline' });
  const event_id = `t-${Date.now()}`;
  publish(topics.camCmd(), JSON.stringify({ event_id, action: 'capture', source: 'calibration' }), { qos: 1 });
  res.json({ event_id });
});

// ---- Lỗi ----
router.use((_req, res) => res.status(404).json({ error: 'Không có API này' }));
// eslint-disable-next-line no-unused-vars
router.use((err, _req, res, _next) => {
  const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status >= 500) console.error('[api]', err);
  res.status(status).json({ error: err.message || 'Lỗi server' });
});

export default router;
