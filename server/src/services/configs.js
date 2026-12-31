// Config mong muốn của từng khu (SPEC 6.8, 9.2): lưu DB, publish retained.
import { DEFAULT_CONFIG, SENSOR_ZONES, topics, validateConfig } from '../../../shared/contract.js';
import { Point } from '../models/index.js';
import bus from '../bus.js';

let publish = () => {};

export function setPublisher(fn) {  // [Role 3] Nhận hàm gửi MQTT từ mqtt.js
  publish = fn;
}

function publishConfig(zone, cfg) {  // [Role 3] Gửi ngưỡng xuống ESP32 (retained, QoS 1)
  publish(topics.config(zone), JSON.stringify(cfg), { qos: 1, retain: true });
}

/** Cập nhật config từ dashboard. Ném lỗi 400 nếu không hợp lệ. */
export async function updateConfig(zone, body) {  // [Role 3] ĐỔI NGƯỠNG: kiểm tra, tăng phiên bản, lưu, gửi xuống
  if (!SENSOR_ZONES.includes(zone)) throw Object.assign(new Error('zone không có cấu hình'), { status: 400 });
  const reason = validateConfig(body, { requireVersion: false });
  if (reason) throw Object.assign(new Error(`config không hợp lệ: ${reason}`), { status: 400, reason });

  const point = await Point.findOne({ zone });
  const cfg_ver = (point?.config?.cfg_ver || 0) + 1;
  const cfg = { cfg_ver };
  for (const k of Object.keys(DEFAULT_CONFIG)) cfg[k] = body[k];

  point.config = cfg;
  await point.save();
  publishConfig(zone, cfg);
  bus.emit('point', point.toObject());
  return cfg;
}

/** Publish lại config của mọi khu (mỗi lần server kết nối MQTT). */
export async function publishAllConfigs() {  // [Role 3] Gửi lại ngưỡng mọi khu khi server vừa nối MQTT
  const points = await Point.find({ zone: { $in: SENSOR_ZONES } }).lean();
  for (const p of points) if (p.config) publishConfig(p.zone, p.config);
}
