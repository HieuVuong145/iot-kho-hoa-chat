// Bộ giám sát (SPEC 9.2): khu có node online nhưng quá 3 × interval_ms không có
// telemetry → stale + cảnh báo data_stale. Chạy mỗi 5 s.
import { NODE_ID, SENSOR_ZONES, ZONE_NAMES } from '../../../shared/contract.js';
import { Device, Point } from '../models/index.js';
import { createServerAlert } from './alerts.js';
import bus from '../bus.js';

const lastSeen = {}; // zone → ms, tính từ lúc server chạy (tránh báo nhầm khi vừa khởi động)
const startedAt = Date.now();

export function noteTelemetry(zone) {  // [Role 3] Ghi nhớ lúc nhận số đo gần nhất
  lastSeen[zone] = Date.now();
}

async function check() {  // [Role 3] Khu nào quá 3 chu kỳ không có số đo thì cảnh báo
  const node = await Device.findOne({ node_id: NODE_ID }).lean();
  if (!node?.online) return; // offline đã có cảnh báo device_offline
  const points = await Point.find({ zone: { $in: SENSOR_ZONES } });
  for (const p of points) {
    const interval = p.config?.interval_ms || 2000;
    const since = lastSeen[p.zone] ?? startedAt;
    const silentMs = Date.now() - since;
    const stale = silentMs > 3 * interval;
    if (stale && !p.stale) {
      p.stale = true;
      await p.save();
      bus.emit('point', p.toObject());
      await createServerAlert({
        zone: p.zone,
        node_id: NODE_ID,
        type: 'data_stale',
        severity: 'warning',
        value: Math.round(silentMs / 1000),
        reason: `${ZONE_NAMES[p.zone]} không có số đo ${Math.round(silentMs / 1000)} s`,
      });
    }
  }
}

export function startMonitor() {  // [Role 3] Chạy kiểm tra mỗi 5 giây
  const timer = setInterval(() => check().catch((e) => console.error('[monitor]', e.message)), 5000);
  timer.unref();
}
