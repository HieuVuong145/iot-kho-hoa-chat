// Lưu và phát cảnh báo (SPEC 5.4, 9.2).
import { randomUUID } from 'node:crypto';
import { Alert } from '../models/index.js';
import bus from '../bus.js';
import { alertText } from './messages.js';

/** Thêm câu tiếng Việt để dashboard hiển thị (Telegram dùng cùng hàm). */
export const withText = (a) => ({ ...a, text: alertText(a) });  // [Role 3] Thêm câu tiếng Việt vào cảnh báo

const FIELDS = ['zone', 'node_id', 'type', 'severity', 'value', 'threshold', 'prev', 'reason', 'event_id', 'img', 'queued'];

function pick(src) {  // [Role 3] Chỉ giữ các trường cần lưu
  const out = {};
  for (const k of FIELDS) if (src[k] !== undefined) out[k] = src[k];
  return out;
}

/** Cảnh báo từ thiết bị: upsert theo alert_id (QoS 1 có thể giao trùng). */
export async function saveDeviceAlert(zone, msg) {  // [Role 3] Lưu cảnh báo do ESP32 gửi, bỏ bản trùng
  if (!msg?.alert_id || !msg.type) return null;
  const doc = { ...pick({ ...msg, node_id: msg.node }), zone, origin: 'device', ts: new Date() };
  const res = await Alert.findOneAndUpdate(
    { alert_id: msg.alert_id },
    { $setOnInsert: doc },
    { upsert: true, new: true, includeResultMetadata: true },
  );
  if (res.lastErrorObject?.updatedExisting) return null; // bản trùng
  const alert = withText(res.value.toObject());
  bus.emit('alert', alert);
  return alert;
}

/** Cảnh báo do server sinh ra (offline, dữ liệu cũ, vi phạm cổng). */
export async function createServerAlert(fields) {  // [Role 3] Tạo cảnh báo do server phát hiện (offline, mất số đo...)
  const alert = await Alert.create({
    ...pick(fields),
    alert_id: `srv-${randomUUID().slice(0, 8)}`,
    origin: 'server',
    ts: new Date(),
  });
  const obj = withText(alert.toObject());
  bus.emit('alert', obj);
  return obj;
}

/** Người dùng xác nhận đã biết. Trả null nếu không có cảnh báo đó. */
export async function ackAlert(alertId, by) {  // [Role 3] Người dùng xác nhận đã biết
  const alert = await Alert.findOneAndUpdate(
    { alert_id: alertId, ack_at: null },
    { ack_by: by, ack_at: new Date() },
    { new: true },
  );
  if (alert) bus.emit('alert_ack', withText(alert.toObject()));
  if (alert) return withText(alert.toObject());
  const existing = await Alert.findOne({ alert_id: alertId }).lean();
  return existing ? withText(existing) : null;
}
