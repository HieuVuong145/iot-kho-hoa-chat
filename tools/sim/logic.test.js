// Kiểm thử logic node01 theo SPEC 6.4–6.8. Chạy: npm test (trong tools/)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ZoneLogic, BuzzerArbiter, GateLogic, MotionTrigger, SAMPLE_MS } from './logic.js';

const CFG = { cfg_ver: 1, gas_warn: 1200, gas_alarm: 1800, gas_hyst: 150, t_max: 40, h_max: 70, interval_ms: 2000, purge_s: 30 };

// Tạo khu đã hết làm nóng, đang NORMAL ở thời điểm trả về.
function readyZone() {
  const z = new ZoneLogic('khuA', { config: CFG, warmupMs: 1000, now: 0 });
  let now = 0;
  for (; now <= 1000; now += SAMPLE_MS) z.onGasSample(600, now);
  assert.equal(z.level, 'normal');
  return { z, now };
}

// Đưa n mẫu cùng giá trị, trả { now, events }.
function feed(z, raw, n, start) {
  let now = start;
  const events = [];
  for (let i = 0; i < n; i++) {
    now += SAMPLE_MS;
    events.push(...z.onGasSample(raw, now));
  }
  return { now, events };
}

test('làm nóng: bỏ qua gas trong thời gian warmup', () => {
  const z = new ZoneLogic('khuA', { config: CFG, warmupMs: 1000, now: 0 });
  const { events } = feed(z, 3000, 5, 0);
  assert.equal(z.level, 'warmup');
  assert.equal(events.length, 0);
  assert.deepEqual(z.fan(500), { fan: 0, reason: 'auto' });
});

test('vào ALARM sau 2 mẫu liên tiếp vượt ngưỡng, quạt bật', () => {
  const { z, now } = readyZone();
  // trung bình trượt 5 mẫu: cần vài mẫu để trung bình vượt 1800
  const { events, now: t } = feed(z, 4000, 3, now);
  assert.equal(z.level, 'alarm');
  assert.ok(t - now <= 500, 'phải vào ALARM trong 0,5 s');
  assert.equal(events.at(-1).type, 'gas_alarm');
  assert.equal(events.at(-1).severity, 'critical');
  assert.deepEqual(z.fan(t), { fan: 1, reason: 'alarm' });
});

test('vào WARN cần 5 mẫu liên tiếp, nhiễu 1 mẫu không gây WARN', () => {
  const { z, now } = readyZone();
  let r = feed(z, 1500, 4, now);
  r = feed(z, 600, 10, r.now);
  assert.equal(z.level, 'normal');
  r = feed(z, 1500, 10, r.now);
  assert.equal(z.level, 'warn');
  assert.ok(r.events.some((e) => e.type === 'gas_warn' && e.prev === 'normal'));
});

test('trễ: hạ mức chỉ khi dưới ngưỡng − hyst liên tục 3 s, rồi thông gió purge_s', () => {
  const { z, now } = readyZone();
  let r = feed(z, 4000, 10, now);
  assert.equal(z.level, 'alarm');
  // 1700 > 1800 − 150 → vẫn ALARM
  r = feed(z, 1700, 50, r.now);
  assert.equal(z.level, 'alarm');
  // xuống 1000: sau ≥ 3 s mới về WARN
  r = feed(z, 1000, 25, r.now);
  assert.equal(z.level, 'alarm');
  r = feed(z, 1000, 15, r.now);
  assert.equal(z.level, 'warn');
  assert.ok(r.events.some((e) => e.type === 'gas_warn' && e.prev === 'alarm'));
  // 1000 < 1200 − 150 → thêm 3 s về NORMAL
  r = feed(z, 1000, 35, r.now);
  assert.equal(z.level, 'normal');
  assert.ok(r.events.some((e) => e.type === 'gas_clear'));
  // vẫn trong purge 30 s tính từ lúc rời ALARM
  assert.deepEqual(z.fan(r.now), { fan: 1, reason: 'purge' });
  assert.deepEqual(z.fan(r.now + 30000), { fan: 0, reason: 'auto' });
});

test('tắt quạt bị từ chối khi ALARM và khi đang purge; ghi đè hết hạn về AUTO', () => {
  const { z, now } = readyZone();
  let r = feed(z, 4000, 10, now);
  assert.deepEqual(z.commandFan('off', undefined, r.now), { ok: false, reason: 'alarm_active' });
  assert.equal(z.commandFan('on', 60, r.now).ok, true);
  r = feed(z, 600, 80, r.now);
  assert.equal(z.level, 'normal');
  assert.deepEqual(z.commandFan('off', 60, r.now), { ok: false, reason: 'purge_active' });
  // sau purge: ghi đè 'on' còn hạn nên quạt vẫn bật, chế độ MANUAL
  const after = r.now + 31000;
  z.tick(after);
  assert.equal(z.state(after).mode, 'MANUAL');
  assert.deepEqual(z.fan(after), { fan: 1, reason: 'manual' });
  z.tick(r.now + 61000);
  assert.equal(z.state(r.now + 61000).mode, 'AUTO');
});

test('ghi đè tay: tham số sai bị từ chối, mode AUTO hủy ghi đè', () => {
  const { z, now } = readyZone();
  assert.deepEqual(z.commandFan('on', 5, now), { ok: false, reason: 'bad_value' });
  assert.deepEqual(z.commandFan('maybe', 60, now), { ok: false, reason: 'bad_value' });
  assert.equal(z.commandFan('on', undefined, now).ok, true);
  assert.equal(z.state(now).override_s, 600);
  z.commandMode('AUTO');
  assert.equal(z.state(now).mode, 'AUTO');
  assert.equal(z.fan(now).fan, 0);
});

test('tuột dây MQ-2: FAULT sau 5 s, quạt bật fail-safe, phục hồi thì làm nóng lại', () => {
  const { z, now } = readyZone();
  let r = feed(z, 0, 45, now);
  assert.equal(z.level, 'normal');
  r = feed(z, 0, 20, r.now);
  assert.equal(z.level, 'fault');
  assert.equal(z.mq2, 'error');
  assert.ok(r.events.some((e) => e.type === 'sensor_error' && e.value === 'mq2'));
  assert.deepEqual(z.fan(r.now), { fan: 1, reason: 'fault' });
  assert.equal(z.telemetry().gas_raw, null);
  r = feed(z, 600, 60, r.now);
  assert.equal(z.level, 'warmup');
  assert.ok(r.events.some((e) => e.type === 'sensor_ok'));
});

test('DHT11: 5 lần lỗi liên tiếp mới báo lỗi; nhiệt độ có trễ 1 °C', () => {
  const { z, now } = readyZone();
  for (let i = 0; i < 4; i++) assert.equal(z.onDht(NaN, NaN, now).length, 0);
  assert.equal(z.onDht(null, null, now)[0].type, 'sensor_error');
  assert.equal(z.telemetry().t, null);
  assert.equal(z.onDht(30, 60, now)[0].type, 'sensor_ok');
  assert.equal(z.onDht(41, 60, now)[0].type, 'temp_high');
  assert.deepEqual(z.fan(now), { fan: 1, reason: 'auto' });
  assert.equal(z.onDht(39.5, 60, now).length, 0);
  assert.equal(z.onDht(38.9, 60, now)[0].type, 'temp_clear');
});

test('độ ẩm: vượt h_max thì bật quạt, trễ 3 %; h_max = 0 thì tắt', () => {
  const { z, now } = readyZone();
  assert.equal(z.onDht(30, 70, now).length, 0);
  assert.equal(z.onDht(30, 75, now)[0].type, 'humid_high');
  assert.deepEqual(z.fan(now), { fan: 1, reason: 'auto' });
  assert.equal(z.state(now).humid_high, true);
  assert.equal(z.onDht(30, 68, now).length, 0);
  assert.equal(z.onDht(30, 66.5, now)[0].type, 'humid_clear');
  assert.deepEqual(z.fan(now), { fan: 0, reason: 'auto' });
  assert.deepEqual(z.applyConfig({ ...CFG, cfg_ver: 2, h_max: 0 }), { ok: true, changed: true });
  assert.equal(z.onDht(30, 99, now).length, 0);
  assert.equal(z.applyConfig({ ...CFG, cfg_ver: 3, h_max: 10 }).reason, 'bad_h_max');
});

test('config: sai thì giữ bản cũ, trùng cfg_ver thì không đổi', () => {
  const { z } = readyZone();
  assert.equal(z.applyConfig({ ...CFG, cfg_ver: 2, gas_warn: 2000 }).reason, 'warn_not_below_alarm');
  assert.equal(z.applyConfig({ cfg_ver: 2 }).ok, false);
  assert.deepEqual(z.applyConfig(CFG), { ok: true, changed: false });
  assert.deepEqual(z.applyConfig({ ...CFG, cfg_ver: 2, gas_alarm: 2500 }), { ok: true, changed: true });
  assert.equal(z.config.gas_alarm, 2500);
});

test('còi: silence tắt tiếng, khu mới vào ALARM thì kêu lại', () => {
  const b = new BuzzerArbiter();
  assert.deepEqual(b.commandSilence(undefined, 0), { ok: false, reason: 'no_alarm' });
  b.updateAlarms(['khuA']);
  assert.equal(b.reason(0), 'alarm');
  assert.equal(b.commandSilence(60, 0).ok, true);
  assert.equal(b.reason(1000), null);
  assert.equal(b.state(1000).silenced_s, 59);
  b.updateAlarms(['khuA']);
  assert.equal(b.reason(2000), null);
  b.updateAlarms(['khuA', 'khuB']);
  assert.equal(b.reason(3000), 'alarm');
  b.updateAlarms([]);
  assert.equal(b.state(4000).buzzer, 0);
});

test('còi: báo động ưu tiên hơn còi cổng; còi cổng kêu 3 tiếng trong 1 s', () => {
  const b = new BuzzerArbiter();
  b.gateDenied(0);
  const beeps = [0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1500].map((t) => b.pin(t));
  assert.deepEqual(beeps, [true, true, false, false, true, true, false, false, true, true, false, false]);
  b.updateAlarms(['khuA']);
  assert.equal(b.reason(100), 'alarm');
});

test('cổng: cấp phép, từ chối, quá thời gian, bận, camera offline', () => {
  const g = new GateLogic({ camOnline: true });
  let r = g.request('button', 'g-1-1', 0);
  assert.equal(r.events[0].kind, 'capture');
  assert.equal(g.led(0), 'red_blink');
  assert.deepEqual(g.request('dashboard', 'g-1-2', 100), { ok: false, reason: 'gate_busy', events: [] });
  assert.equal(g.onVision({ event_id: 'khac', ppe: true }, 200).length, 0);
  let ev = g.onVision({ event_id: 'g-1-1', ppe: true, error: null }, 800);
  assert.deepEqual([ev[0].result, ev[0].reason, ev[0].latency_ms], ['granted', 'ppe_ok', 800]);
  assert.equal(g.led(900), 'green');
  g.tick(5800);
  assert.equal(g.state, 'idle');

  g.request('telegram', 'g-1-3', 10000);
  ev = g.onVision({ event_id: 'g-1-3', ppe: false, error: null }, 10500);
  assert.equal(ev[0].reason, 'no_ppe');
  g.tick(15500);

  g.request('button', 'g-1-4', 20000);
  assert.equal(g.tick(24900).length, 0);
  assert.equal(g.tick(25000)[0].reason, 'timeout');
  g.tick(30000);

  g.request('button', 'g-1-5', 40000);
  ev = g.onVision({ event_id: 'g-1-5', ppe: false, error: 'cam_unreachable' }, 41000);
  assert.equal(ev[0].reason, 'cam_error');
  g.tick(46000);

  g.camOnline = false;
  r = g.request('button', 'g-1-6', 50000);
  assert.equal(r.ok, true);
  assert.equal(r.events[0].reason, 'cam_error');
  assert.equal(g.state, 'denied');
});

test('cổng: thử đèn chỉ khi rảnh', () => {
  const g = new GateLogic({ camOnline: true });
  assert.equal(g.commandLed('green', 2, 0).ok, true);
  assert.equal(g.led(1000), 'green');
  g.tick(2000);
  assert.equal(g.led(2000), 'off');
  g.request('button', 'g-1-1', 3000);
  assert.deepEqual(g.commandLed('red', 2, 3100), { ok: false, reason: 'gate_busy' });
});

// Chạy PIR từ t0 đến t1 (bước 50 ms) với mức raw cố định; trả số lần kích.
function runPir(m, raw, idle, t0, t1) {
  let n = 0;
  for (let t = t0; t < t1; t += 50) n += m.update(raw, idle, t) ? 1 : 0;
  return n;
}

test('PIR: làm nóng, xác nhận 300 ms, kích theo cạnh', () => {
  const m = new MotionTrigger({ enabled: true, warmupMs: 1000, now: 0 });
  assert.equal(runPir(m, true, true, 0, 2000), 0);
  assert.equal(m.status(2000), 'on');
  assert.equal(m.motion, false);
  assert.equal(runPir(m, false, true, 2000, 2500), 0);
  assert.equal(runPir(m, true, true, 2500, 2700), 0);   // xung nhiễu 200 ms
  assert.equal(runPir(m, false, true, 2700, 3000), 0);
  assert.equal(runPir(m, true, true, 3000, 6000), 1);
  assert.equal(m.motion, true);
  assert.equal(runPir(m, false, true, 6000, 6500), 0);
  assert.equal(m.motion, false);
  assert.equal(runPir(m, true, true, 6500, 7500), 1);
});

test('PIR: bỏ qua khi cổng bận, nghỉ sau lượt kiểm tra, tắt được', () => {
  const m = new MotionTrigger({ enabled: true, warmupMs: 0, now: 0 });
  runPir(m, false, true, 0, 200);
  assert.equal(runPir(m, true, false, 200, 1000), 0);
  assert.equal(runPir(m, false, true, 1000, 2000), 0);
  assert.equal(runPir(m, true, true, 2000, 3000), 0);   // còn trong 5 s nghỉ
  assert.equal(runPir(m, false, true, 3000, 6000), 0);
  assert.equal(runPir(m, true, true, 6000, 7000), 1);
  assert.deepEqual(m.command('off'), { ok: true });
  assert.deepEqual(m.command('maybe'), { ok: false, reason: 'bad_value' });
  assert.equal(m.status(7000), 'off');
  runPir(m, false, true, 7000, 7500);
  assert.equal(runPir(m, true, true, 7500, 8500), 0);
  assert.equal(m.motion, true);
});

test('an toàn để vào: làm nóng, báo động, thông gió sau báo động', () => {
  const z = new ZoneLogic('khuA', { config: CFG, warmupMs: 1000, now: 0 });
  assert.equal(z.entrySafe(0), false);
  let now = 0;
  for (; now <= 1000; now += SAMPLE_MS) z.onGasSample(600, now);
  assert.equal(z.entrySafe(now), true);
  for (let i = 0; i < 10; i++, now += SAMPLE_MS) z.onGasSample(2500, now);
  assert.equal(z.level, 'alarm');
  assert.equal(z.entrySafe(now), false);
  while (z.level === 'alarm') {
    z.onGasSample(600, now);
    z.tick(now);
    now += SAMPLE_MS;
  }
  const left = now;
  assert.equal(z.entrySafe(left), false);
  for (; now < left + 30000; now += SAMPLE_MS) {
    z.onGasSample(600, now);
    z.tick(now);
  }
  assert.equal(z.entrySafe(now), true);
});

test('cổng: liên động an toàn và cửa', () => {
  const g = new GateLogic({ camOnline: true });
  g.unsafeZones = ['khuA'];
  let r = g.request('pir', 'g-1-1', 0);
  assert.equal(r.events[0].kind, 'gate');
  assert.equal(r.events[0].reason, 'zone_unsafe');
  assert.deepEqual(r.events[0].zones, ['khuA']);
  assert.equal(g.doorOpen(100), false);
  g.tick(5000);

  g.unsafeZones = [];
  g.request('pir', 'g-1-2', 10000);
  g.unsafeZones = ['khuB'];
  let ev = g.onVision({ event_id: 'g-1-2', ppe: true, error: null }, 10600);
  assert.equal(ev[0].reason, 'zone_unsafe');
  assert.deepEqual(ev[0].zones, ['khuB']);
  g.tick(15600);

  g.unsafeZones = [];
  g.request('pir', 'g-1-3', 20000);
  g.unsafeZones = ['khuA'];
  ev = g.onVision({ event_id: 'g-1-3', ppe: false, error: null }, 20500);
  assert.equal(ev[0].reason, 'no_ppe');
  assert.equal('zones' in ev[0], false);
  g.tick(25500);

  g.unsafeZones = [];
  g.request('button', 'g-1-4', 30000);
  assert.equal(g.onVision({ event_id: 'g-1-4', ppe: true, error: null }, 30500)[0].result, 'granted');
  assert.equal(g.doorOpen(30600), true);
  assert.equal(g.snapshot(30600).door, 'open');
  g.tick(35500);
  assert.equal(g.doorOpen(35500), false);

  g.unsafeZones = ['khuA'];
  assert.deepEqual(g.commandDoor('open', undefined, 40000), { ok: false, reason: 'zone_unsafe' });
  g.unsafeZones = [];
  assert.deepEqual(g.commandDoor('open', 11, 40000), { ok: false, reason: 'bad_value' });
  assert.deepEqual(g.commandDoor('open', 2, 40000), { ok: true });
  assert.equal(g.doorOpen(41000), true);
  assert.equal(g.led(41000), 'green');
  g.tick(42000);
  assert.equal(g.led(42000), 'off');
  assert.equal(g.doorOpen(42000), false);
  g.commandDoor('open', undefined, 43000);
  g.commandDoor('close', undefined, 43500);
  assert.equal(g.doorOpen(43600), false);
});
