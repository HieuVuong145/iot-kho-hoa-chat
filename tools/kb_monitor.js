// Theo dõi MQTT trong lúc chạy kịch bản kiểm thử (SPEC 13.2) và tính số liệu cho báo cáo.
//
//   cd tools && node kb_monitor.js            # MQTT_URL mặc định mqtt://localhost:1883
//   MQTT_URL=mqtt://user:pass@localhost:1883 node kb_monitor.js
//
// In ra từng sự kiện đáng chú ý ngay khi xảy ra; Ctrl+C in bảng tổng kết.
// Mọi bản tin được ghi vào tools/logs/kb-<thời gian>.jsonl để tính lại sau.
//
// Đo được qua MQTT (giờ của máy chạy script, không phải giờ trên ESP32):
//   KB1  mất gói telemetry theo seq; thời gian từ bản tin cuối của node01 đến khi broker báo offline
//   KB2  thời gian từ dấu hiệu vượt ngưỡng đầu tiên (alert gas hoặc telemetry) đến khi state báo quạt bật / còi bật
//   KB3  độ trễ cmd → ack theo cmd_id
//   KB4  độ trễ lệnh chụp → kết quả vision, và latency_ms node tự đo trong bản tin gate
//   KB5  thời gian từ số đo hợp lệ cuối đến alert sensor_error (cận trên của thời gian phát hiện lỗi)
//   KB6  số lần khởi động (boot) và heap trong info
// Không đo được ở đây: thời gian tới dashboard và Telegram (bấm giờ tay).

import mqtt from 'mqtt';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MQTT_URL = process.env.MQTT_URL || 'mqtt://localhost:1883';
const here = path.dirname(fileURLToPath(import.meta.url));
const logDir = path.join(here, 'logs');
fs.mkdirSync(logDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const logPath = path.join(logDir, `kb-${stamp}.jsonl`);
const log = fs.createWriteStream(logPath, { flags: 'a' });

const t0 = Date.now();
const clock = (t = Date.now()) => new Date(t).toLocaleTimeString('vi-VN', { hour12: false });
const say = (msg) => console.log(`${clock()}  ${msg}`);

// ---- số liệu gom được ----
const tele = {};          // zone -> {first, last, got, gaps, resets, interval:[...], lastAt}
const pendingCmd = new Map();   // cmd_id -> {t, topic, action}
const ackMs = [];         // {ms, action, ok}
const capT = new Map();   // event_id -> t lệnh chụp
const visionMs = [];      // độ trễ cam01/cmd → vision
const gateMs = [];        // latency_ms do node đo
const gates = [];         // {result, reason, source}
const overSince = {};     // zone -> t telemetry đầu tiên ở warn/alarm
const fanState = {};      // zone -> 0/1
let buzzer = 0;
const reactMs = [];       // {zone, what, ms}
const lastValid = {};     // `${zone}:${sensor}` -> t telemetry cuối còn số đo
const faultMs = [];       // {zone, sensor, ms}
let lastFromNode = 0;
const offlineMs = [];
const boots = [];         // {boot, reset_reason, heap, t}
const heaps = [];

const stats = (arr) => {
  if (!arr.length) return '—';
  const s = [...arr].sort((a, b) => a - b);
  const avg = s.reduce((a, b) => a + b, 0) / s.length;
  return `n=${s.length}, trung bình ${avg.toFixed(0)} ms, nhỏ nhất ${s[0]} ms, lớn nhất ${s[s.length - 1]} ms`;
};

const client = mqtt.connect(MQTT_URL, { clientId: `kb-monitor-${process.pid}`, clean: true, reconnectPeriod: 2000 });
client.on('connect', () => {
  say(`Đã nối ${MQTT_URL}. Ghi log vào ${path.relative(process.cwd(), logPath)}. Ctrl+C để tổng kết.`);
  client.subscribe('hazmat/#', { qos: 1 });
});
client.on('error', (e) => say(`Lỗi MQTT: ${e.message}`));

client.on('message', (topic, buf, packet) => {
  const now = Date.now();
  const raw = buf.toString();
  let p = raw;
  try { p = JSON.parse(raw); } catch { /* status là chuỗi thuần */ }
  log.write(JSON.stringify({ t: now, topic, retain: packet.retain, p }) + '\n');
  if (packet.retain) {
    if (topic === 'hazmat/sys/node01/info' && p && typeof p === 'object') onInfo(p, now, true);
    return;  // bản tin giữ lại từ trước: không dùng để đo thời gian
  }
  const [, zone, node, type] = topic.split('/');
  if (node === 'node01' && !(zone === 'sys' && type === 'status')) lastFromNode = now;

  if (type === 'telemetry') onTelemetry(zone, p, now);
  else if (type === 'state') onState(zone, p, now);
  else if (type === 'alert') onAlert(zone, p, now);
  else if (type === 'cmd' && node === 'node01') {
    if (p && p.cmd_id) pendingCmd.set(p.cmd_id, { t: now, topic, action: p.action });
  } else if (type === 'ack') {
    const c = p && pendingCmd.get(p.cmd_id);
    if (c) {
      pendingCmd.delete(p.cmd_id);
      const ms = now - c.t;
      ackMs.push({ ms, action: c.action, ok: p.ok });
      say(`[KB3] ${zone} ${c.action}: ack ${p.ok ? 'OK' : 'từ chối (' + p.reason + ')'} sau ${ms} ms`);
    }
  } else if (topic === 'hazmat/cong/cam01/cmd' && p && p.event_id) capT.set(p.event_id, now);
  else if (topic === 'hazmat/cong/cam01/vision' && p && p.event_id) {
    const t = capT.get(p.event_id);
    if (t) { visionMs.push(now - t); capT.delete(p.event_id); }
    say(`[KB4] vision ${p.event_id}: ppe=${p.ppe} tỉ lệ ${p.bright_ratio} ${p.error ? 'lỗi ' + p.error : ''}${t ? `, ${now - t} ms từ lệnh chụp` : ''}`);
  } else if (type === 'gate' && p) {
    gates.push({ result: p.result, reason: p.reason, source: p.source });
    if (typeof p.latency_ms === 'number') gateMs.push(p.latency_ms);
    say(`[KB4] cổng ${p.event_id} (${p.source}): ${p.result} / ${p.reason}, node đo ${p.latency_ms} ms`);
  } else if (topic === 'hazmat/sys/node01/status' || topic === 'hazmat/sys/cam01/status') {
    const who = topic.includes('cam01') ? 'cam01' : 'node01';
    if (raw === 'offline' && who === 'node01' && lastFromNode) {
      const ms = now - lastFromNode;
      offlineMs.push(ms);
      say(`[KB1] node01 OFFLINE, ${(ms / 1000).toFixed(1)} s sau bản tin cuối của node`);
    } else say(`[KB1] ${who} ${raw.toUpperCase()}`);
  } else if (topic === 'hazmat/sys/node01/info' && p && typeof p === 'object') onInfo(p, now, false);
});

function onTelemetry(zone, p, now) {
  if (!p || typeof p.seq !== 'number') return;
  const z = (tele[zone] ??= { first: p.seq, last: p.seq - 1, got: 0, gaps: 0, resets: 0, lastAt: 0, iv: [] });
  if (p.seq <= z.last) { z.resets++; z.first = p.seq; z.last = p.seq - 1; say(`[KB6] ${zone}: seq quay về ${p.seq} (node khởi động lại?)`); }
  if (p.seq > z.last + 1) { z.gaps += p.seq - z.last - 1; }
  if (z.lastAt) z.iv.push(now - z.lastAt);
  z.last = p.seq; z.got++; z.lastAt = now;

  const over = p.gas_level === 'warn' || p.gas_level === 'alarm';
  if (over) startClock(zone, now, `telemetry gas ${p.gas_raw} (${p.gas_level})`);
  if (p.gas_level === 'normal') overSince[zone] = 0;

  for (const [sensor, v] of [['mq2', p.gas_raw], ['dht', p.t]]) {
    if (v !== null && v !== undefined) lastValid[`${zone}:${sensor}`] = now;
  }
}

// Bấm giờ KB2 từ dấu hiệu vượt ngưỡng đến trước: telemetry hoặc alert gas.
function startClock(zone, now, why) {
  if (overSince[zone]) return;
  overSince[zone] = now;
  say(`[KB2] ${zone}: ${why}, bắt đầu bấm giờ${fanState[zone] ? ' (quạt đang bật sẵn)' : ''}`);
}

function onState(zone, p, now) {
  if (!p || typeof p !== 'object') return;
  if (zone === 'sys' && 'buzzer' in p) {
    if (p.buzzer && !buzzer) {
      const zs = p.alarm_zones || [];
      let timed = false;
      for (const z of zs) if (overSince[z]) { const ms = now - overSince[z]; reactMs.push({ zone: z, what: 'còi', ms }); timed = true; say(`[KB2] ${z}: còi bật sau ${ms} ms`); }
      if (!timed) say(`[còi] bật (${p.buzzer_reason})`);
    }
    buzzer = p.buzzer;
    return;
  }
  if ('fan' in p) {
    if (p.fan && !fanState[zone]) {
      const since = overSince[zone];
      if (since) { const ms = now - since; reactMs.push({ zone, what: 'quạt', ms }); say(`[KB2] ${zone}: quạt bật (${p.fan_reason}) sau ${ms} ms`); }
      else say(`[quạt] ${zone} bật (${p.fan_reason})`);
    } else if (!p.fan && fanState[zone]) say(`[quạt] ${zone} tắt`);
    fanState[zone] = p.fan;
  }
}

function onAlert(zone, p, now) {
  if (!p) return;
  say(`[alert] ${zone} ${p.type} ${p.value ?? ''}${p.queued ? ' (gửi bù)' : ''}`);
  if (p.type === 'gas_warn' || p.type === 'gas_alarm') startClock(zone, now, `alert ${p.type} ${p.value}`);
  if (p.type === 'gas_clear') overSince[zone] = 0;
  if (p.type === 'sensor_error') {
    const k = `${zone}:${p.value}`;
    if (lastValid[k]) { const ms = now - lastValid[k]; faultMs.push({ zone, sensor: p.value, ms }); say(`[KB5] ${zone} ${p.value}: báo lỗi, chậm nhất ${ms} ms sau số đo hợp lệ cuối`); }
  }
}

function onInfo(p, now, retained) {
  const prev = boots[boots.length - 1];
  if (!prev || prev.boot !== p.boot) {
    boots.push({ boot: p.boot, reset_reason: p.reset_reason, t: now });
    say(`[KB6] info: boot ${p.boot}, lý do ${p.reset_reason}, heap ${p.heap}${retained ? ' (bản giữ lại)' : ''}`);
  }
  if (typeof p.heap === 'number') heaps.push(p.heap);
}

function summary() {
  const mins = (Date.now() - t0) / 60000;
  console.log(`\n===== Tổng kết sau ${mins.toFixed(1)} phút (log: ${logPath}) =====`);
  console.log('KB1 · telemetry:');
  for (const [zone, z] of Object.entries(tele)) {
    const exp = z.got + z.gaps;
    const ivAvg = z.iv.length ? (z.iv.reduce((a, b) => a + b, 0) / z.iv.length / 1000).toFixed(2) : '—';
    console.log(`  ${zone}: nhận ${z.got}/${exp}, mất ${z.gaps} (${exp ? ((100 * z.gaps) / exp).toFixed(2) : 0} %), chu kỳ trung bình ${ivAvg} s, khởi động lại ${z.resets}`);
  }
  console.log(`  node01 offline sau bản tin cuối: ${offlineMs.length ? offlineMs.map((m) => (m / 1000).toFixed(1) + ' s').join(', ') : '—'}`);
  console.log(`KB2 · phản ứng khi vượt ngưỡng (từ alert hoặc telemetry vượt ngưỡng đầu tiên): ${reactMs.length ? reactMs.map((r) => `${r.zone} ${r.what} ${r.ms} ms`).join('; ') : '—'}`);
  console.log(`KB3 · cmd → ack: ${stats(ackMs.map((a) => a.ms))}; bị từ chối ${ackMs.filter((a) => !a.ok).length}; chưa có ack ${pendingCmd.size}`);
  const ok = gates.filter((g) => g.result === 'granted').length;
  console.log(`KB4 · ${gates.length} lượt cổng (cho vào ${ok}, từ chối ${gates.length - ok}); node đo: ${stats(gateMs)}; lệnh chụp → vision: ${stats(visionMs)}`);
  console.log(`KB5 · báo lỗi cảm biến (cận trên, từ số đo hợp lệ cuối): ${faultMs.length ? faultMs.map((f) => `${f.zone} ${f.sensor} ${f.ms} ms`).join('; ') : '—'}`);
  const hs = heaps.length ? `heap ${Math.min(...heaps)}–${Math.max(...heaps)}` : 'chưa có info';
  console.log(`KB6 · boot: ${boots.map((b) => `${b.boot} (${b.reset_reason})`).join(' → ') || '—'}; ${hs}`);
  console.log('Lưu ý: KB2 đo từ telemetry (chu kỳ 2 s) nên sai số tới 1 chu kỳ; thời gian tới dashboard và Telegram phải bấm giờ tay.');
}

process.on('SIGINT', () => { summary(); log.end(); client.end(true, () => process.exit(0)); });
