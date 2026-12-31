// Kết nối broker và định tuyến bản tin theo topic (SPEC 9.2).
import mqtt from 'mqtt';
import { CAM_ID, NODE_ID, SENSOR_ZONES, parseTopic } from '../../shared/contract.js';
import { Device, GateEvent, Point, Telemetry, VisionEvent } from './models/index.js';
import { createServerAlert, saveDeviceAlert } from './services/alerts.js';
import { handleAck, setPublisher as setCmdPublisher } from './services/commands.js';
import { publishAllConfigs, setPublisher as setCfgPublisher } from './services/configs.js';
import { noteTelemetry } from './services/monitor.js';
import config from './config.js';
import bus from './bus.js';

let client = null;
export const mqttState = { connected: false };

const DEVICE_NAMES = { [NODE_ID]: 'node01', [CAM_ID]: 'Camera cổng' };
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);  // [Role 3] Chỉ nhận số hợp lệ, còn lại là null

export function publish(topic, payload, opts = {}) {  // [Role 3] Gửi một bản tin MQTT xuống thiết bị
  if (!client?.connected) throw Object.assign(new Error('Server chưa kết nối MQTT'), { status: 503 });
  client.publish(topic, payload, opts);
}

export function startMqtt() {  // [Role 3] Kết nối broker và đăng ký nhận mọi topic hazmat/#
  client = mqtt.connect(config.mqttUrl, {
    clientId: 'server',
    username: config.mqttUser,
    password: config.mqttPass,
    clean: true,
    keepalive: 10,
    reconnectPeriod: 2000,
  });
  setCmdPublisher(publish);
  setCfgPublisher(publish);

  client.on('connect', async () => {
    mqttState.connected = true;
    console.log(`[mqtt] Đã kết nối ${config.mqttUrl}`);
    bus.emit('server_status', { mqtt: true });
    client.subscribe('hazmat/#', { qos: 1 });
    try {
      await publishAllConfigs();
    } catch (e) {
      console.error('[mqtt] Không publish được config:', e.message);
    }
  });
  client.on('close', () => {
    if (mqttState.connected) {
      console.log('[mqtt] Mất kết nối, đang thử lại…');
      bus.emit('server_status', { mqtt: false });
    }
    mqttState.connected = false;
  });
  client.on('error', (e) => console.error('[mqtt]', e.message));
  // Xử lý lần lượt theo thứ tự đến: ví dụ `vision` phải lưu xong trước khi `gate`
  // cùng event_id tìm ảnh của nó.
  let chain = Promise.resolve();
  client.on('message', (topic, buf) => {
    const text = buf.toString();
    chain = chain
      .then(() => route(topic, text))
      .catch((e) => console.error(`[mqtt] Lỗi xử lý ${topic}:`, e.message));
  });
  return client;
}

async function route(topic, text) {  // [Role 3] PHÂN LOẠI BẢN TIN theo topic rồi gọi đúng hàm
  const p = parseTopic(topic);
  if (!p) return;
  const { zone, node, type } = p;

  // Bản tin do server hoặc node gửi đi: không tự xử lý.
  if (type === 'cmd' || type === 'config') return;

  // status là chuỗi thuần, không phải JSON.
  if (type === 'status') return onStatus(node, text.trim());

  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    console.warn(`[mqtt] Bỏ qua JSON hỏng trên ${topic}`);
    return;
  }
  if (!msg || typeof msg !== 'object') return;

  if (node === NODE_ID) {
    switch (type) {
      case 'telemetry': return SENSOR_ZONES.includes(zone) && onTelemetry(zone, msg);
      case 'state': return onState(zone, msg);
      case 'alert': return saveDeviceAlert(zone, msg);
      case 'ack': return handleAck(zone, msg);
      case 'info': return onInfo(msg);
      case 'gate': return onGate(msg);
    }
  } else if (node === CAM_ID && type === 'vision') {
    return onVision(msg);
  }
}

async function onStatus(node, text) {  // [Role 3] Thiết bị online/offline: lưu và tạo cảnh báo khi đổi
  if (text !== 'online' && text !== 'offline') return;
  const online = text === 'online';
  const before = await Device.findOneAndUpdate(
    { node_id: node },
    { online, last_seen: new Date() },
    { upsert: true, new: false },
  ).lean();
  const changed = !before || before.online !== online;
  bus.emit('device_status', { node_id: node, online, last_seen: new Date() });
  if (!changed) return;
  console.log(`[mqtt] ${node} ${text}`);
  await createServerAlert({
    zone: 'sys',
    node_id: node,
    type: online ? 'device_online' : 'device_offline',
    severity: online ? 'info' : 'critical',
    value: node,
    reason: `${DEVICE_NAMES[node] || node} ${online ? 'đã kết nối lại' : 'mất kết nối'}`,
  });
}

async function onInfo(msg) {  // [Role 3] Lưu thông tin thiết bị: phiên bản, IP
  await Device.updateOne({ node_id: NODE_ID }, { info: msg, last_seen: new Date() });
  bus.emit('device_info', { node_id: NODE_ID, info: msg });
}

async function onTelemetry(zone, msg) {  // [Role 3] HÀM NHẬN SỐ ĐO TỪ ESP32: lưu MongoDB rồi đẩy xuống web
  const row = {
    zone,
    node_id: NODE_ID,
    seq: num(msg.seq),
    uptime_ms: num(msg.uptime_ms),
    t: num(msg.t),
    h: num(msg.h),
    gas_raw: num(msg.gas_raw),
    gas_level: typeof msg.gas_level === 'string' ? msg.gas_level : null,
    rssi: num(msg.rssi),
    ts: new Date(),
  };
  await Telemetry.create(row);
  noteTelemetry(zone);
  const point = await Point.findOneAndUpdate(
    { zone },
    { last: row, last_at: row.ts, stale: false },
    { new: false },
  ).lean();
  bus.emit('telemetry', row);
  if (point?.stale) bus.emit('point', { ...point, stale: false, last: row, last_at: row.ts });
}

async function onState(zone, msg) {  // [Role 3] Lưu trạng thái thiết bị báo lên (quạt, còi, cổng)
  if (zone === 'sys') {
    await Device.updateOne({ node_id: NODE_ID }, { sys_state: msg });
  } else {
    await Point.updateOne({ zone }, { state: msg });
  }
  bus.emit('state', { zone, state: msg });
}

async function onVision(msg) {  // [Role 4] Lưu kết quả xử lý ảnh, gắn ảnh vào lượt vào cổng
  if (!msg.event_id) return;
  const doc = await VisionEvent.create({
    event_id: msg.event_id,
    source: msg.source,
    ppe: msg.ppe,
    bright_ratio: num(msg.bright_ratio),
    threshold: num(msg.threshold),
    latency_ms: num(msg.latency_ms),
    img: msg.img || null,
    error: msg.error || null,
    ts: new Date(),
  });
  // Gắn ảnh vào lượt cổng nếu bản tin gate đến trước.
  if (msg.img) await GateEvent.updateOne({ event_id: msg.event_id, img: null }, { img: msg.img });
  bus.emit('vision', doc.toObject());
}

async function onGate(msg) {  // [Role 4] Lưu kết quả cổng; bị từ chối thì tạo cảnh báo
  if (!msg.event_id || !['granted', 'denied'].includes(msg.result)) return;
  const vision = await VisionEvent.findOne({ event_id: msg.event_id }).sort({ ts: -1 }).lean();
  const res = await GateEvent.findOneAndUpdate(
    { event_id: msg.event_id },
    {
      $setOnInsert: {
        event_id: msg.event_id,
        source: msg.source,
        result: msg.result,
        reason: msg.reason,
        latency_ms: num(msg.latency_ms),
        img: vision?.img || null,
        zones: Array.isArray(msg.zones) ? msg.zones.filter((z) => SENSOR_ZONES.includes(z)) : [],
        queued: !!msg.queued,
        ts: new Date(),
      },
    },
    { upsert: true, new: true, includeResultMetadata: true },
  );
  if (res.lastErrorObject?.updatedExisting) return; // bản trùng
  const gate = res.value.toObject();
  bus.emit('gate', gate);

  if (gate.result === 'denied') {
    // no_ppe: vi phạm bảo hộ; zone_unsafe: liên động chặn cửa; còn lại: lỗi kiểm tra.
    const type = { no_ppe: 'ppe_violation', zone_unsafe: 'entry_blocked' }[gate.reason] || 'gate_error';
    await createServerAlert({
      zone: 'cong',
      node_id: NODE_ID,
      type,
      severity: 'warning',
      value: type === 'entry_blocked' ? gate.zones.join(',') : gate.reason,
      reason: gate.source,
      event_id: gate.event_id,
      img: gate.img,
      queued: gate.queued,
    });
  }
}
