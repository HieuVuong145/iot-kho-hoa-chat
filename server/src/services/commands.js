// Gửi lệnh xuống node01 và chờ ack (SPEC 9.2). Dùng chung cho REST và Telegram.
import { randomUUID } from 'node:crypto';
import { CMD_ZONES, NODE_ID, topics } from '../../../shared/contract.js';
import { Command, Device } from '../models/index.js';
import config from '../config.js';
import bus from '../bus.js';

const pending = new Map(); // cmd_id → { resolve, timer }
let publish = () => { throw new Error('MQTT chưa sẵn sàng'); };

export function setPublisher(fn) {  // [Role 3] Nhận hàm gửi MQTT từ mqtt.js
  publish = fn;
}

/**
 * Gửi lệnh; trả về bản ghi command khi có ack hoặc hết thời gian.
 * status: ok | rejected | timeout. Node offline → rejected với reason device_offline.
 */
export async function sendCommand({ zone, action, value, duration_s, source = 'dashboard' }) {  // [Role 3] GỬI LỆNH XUỐNG ESP32: tạo cmd_id, gửi MQTT, chờ ack (web và Telegram dùng chung)
  if (!CMD_ZONES.includes(zone)) throw Object.assign(new Error('zone không hợp lệ'), { status: 400 });
  if (typeof action !== 'string' || !action) throw Object.assign(new Error('thiếu action'), { status: 400 });
  if (duration_s !== undefined && duration_s !== null && !Number.isInteger(duration_s)) {
    throw Object.assign(new Error('duration_s phải là số nguyên'), { status: 400 });
  }

  const cmd_id = randomUUID();
  const base = { cmd_id, zone, action, value, duration_s, source };

  const node = await Device.findOne({ node_id: NODE_ID }).lean();
  if (!node?.online) {
    const doc = await Command.create({ ...base, status: 'rejected', reason: 'device_offline', acked_at: new Date() });
    bus.emit('cmd_status', doc.toObject());
    return doc.toObject();
  }

  const doc = await Command.create({ ...base, status: 'pending' });
  bus.emit('cmd_status', doc.toObject());

  const payload = { cmd_id, action };
  if (value !== undefined && value !== null) payload.value = value;
  if (duration_s !== undefined && duration_s !== null) payload.duration_s = duration_s;
  payload.source = source;

  return new Promise((resolve) => {
    const timer = setTimeout(async () => {
      pending.delete(cmd_id);
      const updated = await Command.findOneAndUpdate(
        { cmd_id, status: 'pending' },
        { status: 'timeout', reason: 'timeout' },
        { new: true },
      ).lean();
      const final = updated || (await Command.findOne({ cmd_id }).lean());
      bus.emit('cmd_status', final);
      resolve(final);
    }, config.ackTimeoutMs);
    pending.set(cmd_id, { resolve, timer });
    publish(topics.cmd(zone), JSON.stringify(payload), { qos: 1 });
  });
}

/** Xử lý ack từ node. Ack đến muộn (sau timeout) vẫn cập nhật trạng thái thật. */
export async function handleAck(zone, ack) {  // [Role 3] NHẬN ACK TỪ ESP32: khớp cmd_id rồi trả kết quả
  if (!ack?.cmd_id) return;
  const update = {
    status: ack.ok ? 'ok' : 'rejected',
    acked_at: new Date(),
  };
  if (!ack.ok) update.reason = ack.reason || 'unknown';
  if (ack.event_id) update.event_id = ack.event_id;
  const doc = await Command.findOneAndUpdate({ cmd_id: ack.cmd_id }, update, { new: true }).lean();
  if (!doc) return; // lệnh không do server này gửi (ví dụ gửi tay bằng mosquitto_pub)
  const p = pending.get(ack.cmd_id);
  if (p) {
    clearTimeout(p.timer);
    pending.delete(ack.cmd_id);
    p.resolve(doc);
  }
  bus.emit('cmd_status', doc);
}
