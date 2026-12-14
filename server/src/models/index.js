// Các collection MongoDB (SPEC 9.1).
import mongoose from 'mongoose';

const { Schema, model } = mongoose;
const Mixed = Schema.Types.Mixed;
const opts = { versionKey: false, minimize: false };

export const Point = model('Point', new Schema({
  zone: { type: String, unique: true, required: true },
  node_id: String,
  ten_hien_thi: String,
  sensors: [String],
  config: { type: Mixed, default: null },   // bản mong muốn, có cfg_ver
  state: { type: Mixed, default: null },    // bản state mới nhất node báo
  last: { type: Mixed, default: null },     // telemetry mới nhất
  last_at: Date,
  stale: { type: Boolean, default: false },
}, opts));

export const Device = model('Device', new Schema({
  node_id: { type: String, unique: true, required: true },
  loai: { type: String, enum: ['sensor', 'camera'] },
  online: { type: Boolean, default: false },
  last_seen: Date,
  info: { type: Mixed, default: null },
  sys_state: { type: Mixed, default: null }, // state cấp node (còi), chỉ node01
}, opts));

const telemetrySchema = new Schema({
  zone: String,
  node_id: String,
  seq: Number,
  uptime_ms: Number,
  t: Number,
  h: Number,
  gas_raw: Number,
  gas_level: String,
  rssi: Number,
  ts: { type: Date, default: Date.now },
}, opts);
telemetrySchema.index({ zone: 1, ts: -1 });
telemetrySchema.index({ ts: 1 }, { expireAfterSeconds: 7 * 24 * 3600 });
export const Telemetry = model('Telemetry', telemetrySchema);

const alertSchema = new Schema({
  alert_id: { type: String, unique: true, required: true },
  zone: String,
  node_id: String,
  type: String,
  severity: { type: String, enum: ['info', 'warning', 'critical'] },
  value: Mixed,
  threshold: Mixed,
  prev: String,
  reason: String,
  event_id: String,
  img: String,
  origin: { type: String, enum: ['device', 'server'] },
  queued: { type: Boolean, default: false },
  ts: { type: Date, default: Date.now },
  ack_by: String,
  ack_at: Date,
}, opts);
alertSchema.index({ ts: -1 });
export const Alert = model('Alert', alertSchema);

export const Command = model('Command', new Schema({
  cmd_id: { type: String, unique: true, required: true },
  zone: String,
  action: String,
  value: Mixed,
  duration_s: Number,
  source: { type: String, enum: ['dashboard', 'telegram'] },
  status: { type: String, enum: ['pending', 'ok', 'rejected', 'timeout'], default: 'pending' },
  reason: String,
  event_id: String,
  sent_at: { type: Date, default: Date.now },
  acked_at: Date,
}, opts));

const visionSchema = new Schema({
  event_id: { type: String, index: true },
  source: String,
  ppe: Boolean,
  bright_ratio: Number,
  threshold: Number,
  latency_ms: Number,
  img: String,
  error: String,
  ts: { type: Date, default: Date.now },
}, opts);
visionSchema.index({ ts: -1 });
export const VisionEvent = model('VisionEvent', visionSchema);

const gateSchema = new Schema({
  event_id: { type: String, unique: true, required: true },
  source: String,
  result: { type: String, enum: ['granted', 'denied'] },
  reason: String,
  latency_ms: Number,
  img: String,
  zones: [String], // khu chưa an toàn khi reason = zone_unsafe
  queued: { type: Boolean, default: false },
  ts: { type: Date, default: Date.now },
}, opts);
gateSchema.index({ ts: -1 });
export const GateEvent = model('GateEvent', gateSchema);
