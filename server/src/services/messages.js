// Câu chữ tiếng Việt cho cảnh báo và trạng thái (Telegram; dashboard có bản riêng).
import { REASON_VI, ZONE_NAMES } from '../../../shared/contract.js';

const zn = (z) => ZONE_NAMES[z] || z;  // [Role 3] Tên khu tiếng Việt
const SENSOR_VI = { mq2: 'MQ-2 (gas)', dht: 'DHT11 (nhiệt độ, độ ẩm)' };
const GATE_REASON_VI = { no_ppe: 'không thấy dải phản quang', timeout: 'camera không trả kết quả kịp', cam_error: 'lỗi camera', zone_unsafe: 'kho chưa an toàn' };
const SOURCE_VI = { button: 'nút bấm', pir: 'cảm biến chuyển động', dashboard: 'dashboard', telegram: 'Telegram' };
const PIR_VI = { on: 'bật', off: 'tắt', warmup: 'đang khởi động' };
const LEVEL_VI = { normal: 'bình thường', warn: 'cảnh báo', alarm: 'BÁO ĐỘNG', warmup: 'đang làm nóng', fault: 'lỗi cảm biến' };
const FAN_REASON_VI = { alarm: 'báo động', purge: 'thông gió sau báo động', manual: 'bật tay', fault: 'an toàn khi lỗi cảm biến', auto: 'tự động' };

export function alertText(a) {  // [Role 3] Soạn câu cảnh báo tiếng Việt
  switch (a.type) {
    case 'gas_alarm':
      return `🔴 ${zn(a.zone)}: gas ${a.value} vượt ngưỡng báo động ${a.threshold}. Quạt và còi đã bật.`;
    case 'gas_warn':
      return a.prev === 'alarm'
        ? `🟠 ${zn(a.zone)}: gas giảm về mức cảnh báo (${a.value}). Quạt vẫn chạy.`
        : `🟠 ${zn(a.zone)}: gas ${a.value} vượt ngưỡng cảnh báo ${a.threshold}.`;
    case 'gas_clear':
      return `🟢 ${zn(a.zone)}: gas đã về bình thường (${a.value}).`;
    case 'temp_high':
      return `🌡️ ${zn(a.zone)}: nhiệt độ ${a.value} °C vượt ngưỡng ${a.threshold} °C.`;
    case 'temp_clear':
      return `🟢 ${zn(a.zone)}: nhiệt độ đã về dưới ngưỡng (${a.value} °C).`;
    case 'humid_high':
      return `💧 ${zn(a.zone)}: độ ẩm ${a.value} % vượt ngưỡng ${a.threshold} %. Quạt đã bật để thông gió.`;
    case 'humid_clear':
      return `🟢 ${zn(a.zone)}: độ ẩm đã về dưới ngưỡng (${a.value} %).`;
    case 'sensor_error':
      return `⚠️ ${zn(a.zone)}: lỗi cảm biến ${SENSOR_VI[a.value] || a.value}.${a.value === 'mq2' ? ' Quạt đã bật để an toàn.' : ''}`;
    case 'sensor_ok':
      return `🟢 ${zn(a.zone)}: cảm biến ${SENSOR_VI[a.value] || a.value} hoạt động lại.`;
    case 'config_rejected':
      return `⚠️ ${zn(a.zone)}: thiết bị từ chối cấu hình mới (${a.reason}).`;
    case 'device_offline':
      return `🔴 ${a.reason || `${a.value} mất kết nối`}.`;
    case 'device_online':
      return `🟢 ${a.reason || `${a.value} đã kết nối lại`}.`;
    case 'data_stale':
      return `⚠️ ${zn(a.zone)}: không nhận được số đo ${a.value} s.`;
    case 'ppe_violation':
      return `🚫 Cổng: người vào không có dải phản quang (từ ${SOURCE_VI[a.reason] || a.reason}).`;
    case 'entry_blocked': {
      const zones = String(a.value || '').split(',').filter(Boolean).map(zn).join(', ');
      return `🚪 Cổng: không mở cửa vì kho chưa an toàn${zones ? ` (${zones})` : ''} (từ ${SOURCE_VI[a.reason] || a.reason}).`;
    }
    case 'gate_error':
      return `⚠️ Cổng: không kiểm tra được, ${GATE_REASON_VI[a.value] || a.value}. Đã từ chối cho vào.`;
    default:
      return `ℹ️ ${zn(a.zone)}: ${a.type}`;
  }
}

export function reasonText(reason) {  // [Role 3] Đổi mã lý do từ chối thành câu tiếng Việt
  return REASON_VI[reason] || reason;
}

/** Tóm tắt cho lệnh /status. */
export function statusText(points, devices) {  // [Role 3] Soạn câu trả lời cho /status
  const dev = Object.fromEntries(devices.map((d) => [d.node_id, d]));
  const lines = [];
  const on = (d) => (d?.online ? '🟢 online' : '🔴 offline');
  lines.push(`node01: ${on(dev.node01)} · camera: ${on(dev.cam01)}`);
  const sys = dev.node01?.sys_state;
  if (sys?.buzzer) lines.push('🔔 Còi đang kêu');
  else if (sys?.silenced_s) lines.push(`🔕 Còi đang tắt tiếng (${sys.silenced_s} s)`);
  const gate = points.find((x) => x.zone === 'cong')?.state;
  if (gate?.door) {
    const unsafe = (gate.unsafe_zones || []).map(zn).join(', ');
    lines.push(`Cửa: ${gate.door === 'open' ? 'MỞ KHÓA' : 'đã khóa'} · Kho: ${gate.safe ? 'an toàn' : `chưa an toàn (${unsafe})`}`);
  }
  if (gate?.pir) lines.push(`Cổng: tự kiểm tra khi có người ${PIR_VI[gate.pir] || gate.pir}${gate.motion ? ' · đang có người' : ''}`);
  for (const p of points.filter((x) => x.zone !== 'cong')) {
    const s = p.state || {};
    const l = p.last || {};
    const fmt = (v, u) => (v === null || v === undefined ? '—' : `${v}${u}`);
    lines.push('');
    lines.push(`*${zn(p.zone)}*${p.stale ? ' (dữ liệu cũ)' : ''}`);
    lines.push(`Mức: ${LEVEL_VI[s.level] || '—'}`);
    lines.push(`Nhiệt độ ${fmt(l.t, ' °C')} · Độ ẩm ${fmt(l.h, ' %')} · Gas ${fmt(l.gas_raw, '')}`);
    const fanReason = FAN_REASON_VI[s.fan_reason] || '';
    const left = s.mode === 'MANUAL' && s.override_s ? `, còn ${Math.ceil(s.override_s / 60)} phút` : '';
    lines.push(`Quạt: ${s.fan ? 'BẬT' : 'tắt'}${s.fan || s.mode === 'MANUAL' ? ` (${fanReason}${left})` : ''}`);
  }
  return lines.join('\n');
}

export function commandResultText(cmd, okText) {  // [Role 3] Soạn câu báo kết quả của lệnh
  if (cmd.status === 'ok') return `✅ ${okText}`;
  if (cmd.status === 'timeout') return '⌛ Thiết bị không phản hồi.';
  return `❌ Bị từ chối: ${reasonText(cmd.reason)}.`;
}
