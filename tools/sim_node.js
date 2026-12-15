#!/usr/bin/env node
// Giả lập node01 + cam01 theo SPEC mục 12, dùng đúng hợp đồng MQTT mục 5
// và logic mục 6 (tools/sim/logic.js).
//
//   node sim_node.js                 giả lập node01 (cần dịch vụ vision thật)
//   node sim_node.js --no-vision     giả lập node01 + đóng vai vision
//   node sim_node.js --vision-only   chỉ đóng vai vision (khi test node01 thật)
//
// Tùy chọn: --url mqtt://host:port  --user U --pass P  --warmup <giây>

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import mqtt from 'mqtt';
import { ZONE_DEFAULT_CONFIG, SENSOR_ZONES, CMD_ZONES, ZONE_NAMES, NODE_ID, topics, parseTopic } from '../shared/contract.js';
import { ZoneLogic, BuzzerArbiter, GateLogic, MotionTrigger, SAMPLE_MS } from './sim/logic.js';

// ---------------------------------------------------------------------------
// Tham số dòng lệnh
// ---------------------------------------------------------------------------
const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};

const MQTT_URL = opt('--url', process.env.MQTT_URL || 'mqtt://localhost:1883');
const MQTT_USER = opt('--user', process.env.MQTT_USER || undefined);
const MQTT_PASS = opt('--pass', process.env.MQTT_PASS || undefined);
const WARMUP_MS = Number(opt('--warmup', '60')) * 1000;
const RUN_NODE = !flag('--vision-only');
const RUN_VISION = flag('--no-vision') || flag('--vision-only');

const STATE_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '.sim_state.json');

// ---------------------------------------------------------------------------
// Tiện ích
// ---------------------------------------------------------------------------
const t0 = Date.now();
const now = () => Date.now() - t0; // "millis()" của node giả lập
const clock = () => new Date().toTimeString().slice(0, 8) + '.' + String(Date.now() % 1000).padStart(3, '0');
const log = (who, msg) => console.log(`${clock()} [${who}] ${msg}`);
const rand = (a, b) => a + Math.random() * (b - a);

// "NVS" của node giả lập: số lần khởi động + config đã áp dụng.
function loadStore() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return { boot: 0, config: {} };
  }
}
function saveStore(store) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(store, null, 2));
}

// ---------------------------------------------------------------------------
// Môi trường vật lý giả lập: gas và nhiệt độ mỗi khu
// ---------------------------------------------------------------------------
class Environment {
  constructor() {
    this.zones = {};
    for (const z of SENSOR_ZONES) {
      this.zones[z] = { base: rand(560, 660), spike: null, mq2Unplugged: false, dhtUnplugged: false, heat: null, humid: null };
    }
    this.personUntil = 0;
  }

  // Một người đứng trước cổng trong holdMs (chân OUT của HC-SR501 lên cao).
  personAtGate(holdMs = 4000) {
    this.personUntil = Date.now() + holdMs;
  }

  pirRaw() {
    return Date.now() < this.personUntil;
  }

  // Xịt gas: tăng lên target trong 1 s, giữ đến hết holdMs, giảm trong 3 s.
  spray(zone, target, holdMs = 20000) {
    const t = Date.now();
    this.zones[zone].spike = { target, start: t, end: t + holdMs };
  }

  heat(zone, temp, holdMs = 20000) {
    this.zones[zone].heat = { temp, end: Date.now() + holdMs };
  }

  // Hà hơi vào DHT11: độ ẩm lên `h` % trong holdMs.
  breathe(zone, h, holdMs = 20000) {
    this.zones[zone].humid = { h, end: Date.now() + holdMs };
  }

  gasRaw(zone) {
    const z = this.zones[zone];
    if (z.mq2Unplugged) return Math.round(rand(0, 10));
    let v = z.base + rand(-25, 25);
    const s = z.spike;
    if (s) {
      const t = Date.now();
      const extra = s.target - z.base;
      if (t < s.start + 1000) v += extra * ((t - s.start) / 1000);
      else if (t < s.end) v += extra;
      else if (t < s.end + 3000) v += extra * (1 - (t - s.end) / 3000);
      else z.spike = null;
    }
    return Math.max(0, Math.min(4095, Math.round(v)));
  }

  dht(zone) {
    const z = this.zones[zone];
    if (z.dhtUnplugged) return { t: NaN, h: NaN };
    if (z.heat && Date.now() > z.heat.end) z.heat = null;
    if (z.humid && Date.now() > z.humid.end) z.humid = null;
    const base = z.heat ? z.heat.temp : 27.5 + Math.sin(Date.now() / 60000);
    const hBase = z.humid ? z.humid.h : 60;
    return { t: Math.round((base + rand(-0.2, 0.2)) * 10) / 10, h: Math.round((hBase + rand(-2, 2)) * 10) / 10 };
  }
}

// ---------------------------------------------------------------------------
// node01 giả lập
// ---------------------------------------------------------------------------
class SimNode {
  constructor(env) {
    this.env = env;
    this.store = loadStore();
    this.resetReason = 'power_on';
    this.client = null;
    this.connected = false;
    this.offlineUntil = 0;
    this.lastConnectTry = 0;
    this.boot();
  }

  // Tương đương setup() sau mỗi lần khởi động.
  boot() {
    this.store.boot += 1;
    saveStore(this.store);
    const t = now();
    this.zones = {};
    for (const z of SENSOR_ZONES) {
      const config = this.store.config[z] || { ...ZONE_DEFAULT_CONFIG[z], cfg_ver: 0 };
      this.zones[z] = new ZoneLogic(z, { config, warmupMs: WARMUP_MS, now: t });
    }
    this.buzzer = new BuzzerArbiter();
    this.gate = new GateLogic({ camOnline: false });
    this.pir = new MotionTrigger({ enabled: this.store.pir ?? true, warmupMs: WARMUP_MS, now: t });
    this.seq = Object.fromEntries(SENSOR_ZONES.map((z) => [z, 0]));
    this.lastTelemetry = Object.fromEntries(SENSOR_ZONES.map((z) => [z, t]));
    this.lastDht = 0;
    this.lastHeartbeat = t;
    this.lastPublished = {};
    this.alertN = 0;
    this.gateN = 0;
    this.outbox = [];          // alert/gate đệm khi mất MQTT (tối đa 20)
    this.rejectedConfig = {};  // zone → config sai đã báo (tránh báo lặp)
    this.recentAcks = new Map(); // cmd_id → ack (8 lệnh gần nhất)
    this.pins = {};
    log('node01', `Khởi động lần ${this.store.boot} (${this.resetReason}), làm nóng MQ-2 ${WARMUP_MS / 1000} s`);
  }

  // ---- Kết nối MQTT (thử lại mỗi 5 s, không tự động) ----
  connect() {
    this.lastConnectTry = Date.now();
    if (this.client) {
      this.client.removeAllListeners();
      this.client.on('error', () => {});
      this.client.end(true);
    }
    this.client = mqtt.connect(MQTT_URL, {
      clientId: NODE_ID,
      username: MQTT_USER,
      password: MQTT_PASS,
      clean: true,
      keepalive: 5,
      connectTimeout: 2000,
      reconnectPeriod: 0,
      queueQoSZero: false,
      will: { topic: topics.status(), payload: 'offline', qos: 1, retain: true },
    });
    this.client.on('connect', () => this.onConnect());
    this.client.on('message', (topic, buf) => this.onMessage(topic, buf));
    this.client.on('close', () => {
      if (this.connected) log('node01', 'Mất kết nối MQTT');
      this.connected = false;
      // Không có MQTT thì không gửi được lệnh chụp: cổng từ chối ngay thay vì chờ 5 s.
      this.gate.camOnline = false;
    });
    this.client.on('error', (err) => log('node01', `Lỗi MQTT: ${err.message}`));
  }

  onConnect() {
    this.connected = true;
    log('node01', `Đã kết nối ${MQTT_URL}`);
    const c = this.client;
    c.publish(topics.status(), 'online', { qos: 1, retain: true });
    c.publish(topics.info(), JSON.stringify(this.info()), { qos: 1, retain: true });
    this.lastPublished = {};
    this.publishStates(true);
    c.subscribe([`hazmat/+/${NODE_ID}/cmd`, `hazmat/+/${NODE_ID}/config`, topics.vision(), topics.status('cam01')], { qos: 1 });
    if (this.outbox.length) {
      log('node01', `Gửi bù ${this.outbox.length} bản tin đã đệm`);
      for (const m of this.outbox.splice(0)) c.publish(m.topic, JSON.stringify({ ...m.payload, queued: true }), { qos: 1 });
    }
  }

  // Ngắt kết nối không sạch (broker sẽ phát LWT), kết nối lại sau ms.
  dropConnection(ms) {
    this.offlineUntil = Date.now() + ms;
    if (this.client?.stream) this.client.stream.destroy();
    this.connected = false;
    this.gate.camOnline = false;
    log('node01', `Ngắt mạng giả lập ${ms / 1000} s`);
  }

  info() {
    return {
      fw: 'sim-1.3.0',
      ip: '127.0.0.1',
      mac: '02:00:00:00:00:01',
      boot: this.store.boot,
      reset_reason: this.resetReason,
      heap: 180000 + Math.round(rand(-2000, 2000)),
    };
  }

  // ---- Vòng lặp chính, mỗi SAMPLE_MS ----
  loop() {
    const t = now();

    // 1. Đọc cảm biến
    const alerts = [];
    for (const z of SENSOR_ZONES) alerts.push(...this.zones[z].onGasSample(this.env.gasRaw(z), t));
    if (t - this.lastDht >= 2000) {
      this.lastDht = t;
      for (const z of SENSOR_ZONES) {
        const { t: temp, h } = this.env.dht(z);
        alerts.push(...this.zones[z].onDht(temp, h, t));
      }
    }

    // Liên động cổng (SPEC 6.7b): khu nào chưa an toàn thì không mở cửa.
    this.gate.unsafeZones = SENSOR_ZONES.filter((z) => !this.zones[z].entrySafe(t));

    if (this.pir.update(this.env.pirRaw(), this.gate.state === 'idle', t)) {
      log('node01', 'Cảm biến chuyển động: có người ở cổng, tự kiểm tra');
      const r = this.gate.request('pir', this.nextEventId(), t);
      if (r.ok) this.handleGateEvents(r.events, t);
    }

    // 2. Cập nhật máy trạng thái
    for (const z of SENSOR_ZONES) this.zones[z].tick(t);
    this.handleGateEvents(this.gate.tick(t), t);
    this.buzzer.updateAlarms(SENSOR_ZONES.filter((z) => this.zones[z].level === 'alarm'));
    for (const a of alerts) this.sendAlert(a);

    // 3. Đầu ra (giả lập GPIO): chỉ log khi đổi
    this.writePins(t);

    // 4. Mạng
    if (!this.connected && !this.client?.connected && Date.now() >= this.offlineUntil && Date.now() - this.lastConnectTry >= 5000) {
      this.connect();
    }
    if (this.connected) {
      for (const z of SENSOR_ZONES) {
        if (t - this.lastTelemetry[z] >= this.zones[z].config.interval_ms) {
          this.lastTelemetry[z] = t;
          this.sendTelemetry(z);
        }
      }
      const heartbeat = t - this.lastHeartbeat >= 60000;
      if (heartbeat) this.lastHeartbeat = t;
      this.publishStates(heartbeat);
    }
  }

  writePins(t) {
    const pins = {
      fanA: this.zones.khuA.fan(t).fan === 1,
      fanB: this.zones.khuB.fan(t).fan === 1,
      buzzer: this.buzzer.reason(t) !== null,
      led: this.gate.led(t),
      door: this.gate.doorOpen(t) ? 'MỞ' : 'đóng',
    };
    for (const [k, v] of Object.entries(pins)) {
      if (this.pins[k] !== v) {
        const label = { fanA: 'Quạt A', fanB: 'Quạt B', buzzer: 'Còi', led: 'Đèn cổng', door: 'Cửa' }[k];
        log('gpio', `${label}: ${typeof v === 'boolean' ? (v ? 'BẬT' : 'tắt') : v}`);
        this.pins[k] = v;
      }
    }
  }

  // ---- Publish ----
  sendTelemetry(zone) {
    this.seq[zone] += 1;
    const payload = {
      node: NODE_ID,
      zone,
      seq: this.seq[zone],
      uptime_ms: now(),
      ...this.zones[zone].telemetry(),
      rssi: Math.round(rand(-65, -50)),
    };
    this.client.publish(topics.telemetry(zone), JSON.stringify(payload), { qos: 0 });
  }

  stateOf(zone, t = now()) {
    if (zone === 'sys') return this.buzzer.state(t);
    if (zone === 'cong') return { ...this.gate.snapshot(t), pir: this.pir.status(t), motion: this.pir.motion ? 1 : 0 };
    return this.zones[zone].state(t);
  }

  // Publish state khi đổi (bỏ qua override_s, silenced_s) hoặc khi force.
  publishStates(force = false) {
    if (!this.connected) return;
    const t = now();
    for (const zone of [...SENSOR_ZONES, 'cong', 'sys']) {
      const s = this.stateOf(zone, t);
      const { override_s, silenced_s, ...key } = s;
      const sig = JSON.stringify(key);
      if (force || this.lastPublished[zone] !== sig) {
        this.lastPublished[zone] = sig;
        this.client.publish(topics.state(zone), JSON.stringify(s), { qos: 1, retain: true });
      }
    }
  }

  // alert và gate: QoS 1, đệm khi mất mạng.
  sendReliable(topic, payload) {
    if (this.connected) {
      this.client.publish(topic, JSON.stringify({ ...payload, queued: false }), { qos: 1 });
    } else {
      this.outbox.push({ topic, payload });
      if (this.outbox.length > 20) this.outbox.shift();
    }
  }

  sendAlert(a) {
    this.alertN += 1;
    const payload = {
      alert_id: `${NODE_ID}-${this.store.boot}-${this.alertN}`,
      node: NODE_ID,
      zone: a.zone,
      type: a.type,
      severity: a.severity,
      value: a.value,
      threshold: a.threshold,
      ...(a.prev ? { prev: a.prev } : {}),
      ...(a.reason ? { reason: a.reason } : {}),
      uptime_ms: now(),
    };
    log('node01', `Cảnh báo ${ZONE_NAMES[a.zone]}: ${a.type}${a.value != null ? ` (${a.value})` : ''}`);
    this.sendReliable(topics.alert(a.zone), payload);
  }

  handleGateEvents(events, t) {
    for (const e of events) {
      if (e.kind === 'capture') {
        if (this.connected) {
          this.client.publish(topics.camCmd(), JSON.stringify({ event_id: e.event_id, action: 'capture', source: e.source }), { qos: 1 });
        }
        log('node01', `Cổng: đang kiểm tra ${e.event_id} (${e.source})`);
      } else if (e.kind === 'gate') {
        const { kind, ...payload } = e;
        if (e.result === 'denied') this.buzzer.gateDenied(t);
        log('node01', `Cổng: ${e.result === 'granted' ? 'CẤP PHÉP' : 'TỪ CHỐI'} ${e.event_id} (${e.reason}, ${e.latency_ms} ms)`);
        this.sendReliable(topics.gate(), payload);
      }
    }
  }

  // Bấm nút cổng (bỏ qua nếu cổng đang bận).
  pressButton() {
    const r = this.gate.request('button', this.nextEventId(), now());
    if (!r.ok) {
      log('node01', 'Nút cổng: bỏ qua vì cổng đang bận');
      return;
    }
    this.handleGateEvents(r.events, now());
  }

  nextEventId() {
    this.gateN += 1;
    return `g-${this.store.boot}-${this.gateN}`;
  }

  // ---- Nhận bản tin ----
  onMessage(topic, buf) {
    const p = parseTopic(topic);
    if (!p) return;
    const text = buf.toString();

    if (p.zone === 'sys' && p.node === 'cam01' && p.type === 'status') {
      this.gate.camOnline = text === 'online';
      log('node01', `Camera ${text}`);
      return;
    }

    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      log('node01', `Bỏ qua JSON hỏng trên ${topic}`);
      return;
    }

    if (p.node === 'cam01' && p.type === 'vision') {
      this.handleGateEvents(this.gate.onVision(msg, now()), now());
    } else if (p.node === NODE_ID && p.type === 'config') {
      this.onConfig(p.zone, msg);
    } else if (p.node === NODE_ID && p.type === 'cmd') {
      this.onCommand(p.zone, msg);
    }
    this.publishStates();
  }

  onConfig(zone, cfg) {
    const z = this.zones[zone];
    if (!z) return;
    const r = z.applyConfig(cfg);
    if (!r.ok) {
      // Config là retained: chỉ báo một lần cho mỗi bản sai, không báo lại sau mỗi lần kết nối.
      const sig = JSON.stringify(cfg);
      if (this.rejectedConfig[zone] === sig) return;
      this.rejectedConfig[zone] = sig;
      log('node01', `${ZONE_NAMES[zone]}: từ chối config (${r.reason})`);
      this.sendAlert({ zone, type: 'config_rejected', severity: 'warning', value: null, threshold: null, reason: r.reason });
      return;
    }
    if (r.changed) {
      this.store.config[zone] = z.config;
      saveStore(this.store);
      log('node01', `${ZONE_NAMES[zone]}: áp dụng config v${z.config.cfg_ver} (warn ${z.config.gas_warn}, alarm ${z.config.gas_alarm})`);
    }
  }

  onCommand(zone, cmd) {
    if (!CMD_ZONES.includes(zone)) return;
    if (!cmd || typeof cmd.cmd_id !== 'string') {
      log('node01', 'Bỏ qua lệnh thiếu cmd_id');
      return;
    }
    if (this.recentAcks.has(cmd.cmd_id)) {
      log('node01', `Lệnh trùng ${cmd.cmd_id}: gửi lại ack cũ`);
      this.client.publish(topics.ack(zone), this.recentAcks.get(cmd.cmd_id), { qos: 1 });
      return;
    }
    const t = now();
    let r;
    const { action, value, duration_s: d } = cmd;
    if (zone === 'khuA' || zone === 'khuB') {
      const z = this.zones[zone];
      if (action === 'fan') r = z.commandFan(value, d, t);
      else if (action === 'mode') r = z.commandMode(value);
    } else if (zone === 'sys') {
      if (action === 'silence') r = this.buzzer.commandSilence(d, t);
      else if (action === 'buzzer') r = this.buzzer.commandTest(value, d, t);
      else if (action === 'reboot') {
        r = { ok: true };
        setTimeout(() => this.reboot(), 1000);
      }
    } else if (zone === 'cong') {
      if (action === 'gate_check') {
        const source = ['dashboard', 'telegram'].includes(cmd.source) ? cmd.source : 'dashboard';
        const g = this.gate.request(source, this.nextEventId(), t);
        r = g.ok ? { ok: true, event_id: g.event_id } : { ok: false, reason: g.reason };
        if (g.ok) this.handleGateEvents(g.events, t);
      } else if (action === 'gate_led') r = this.gate.commandLed(value, d, t);
      else if (action === 'door') r = this.gate.commandDoor(value, d, t);
      else if (action === 'pir') {
        r = this.pir.command(value);
        if (r.ok) {
          this.store.pir = this.pir.enabled;
          saveStore(this.store);
        }
      }
    }
    r ??= { ok: false, reason: 'unknown_action' };

    const ack = JSON.stringify({ cmd_id: cmd.cmd_id, ...r, state: this.stateOf(zone, t) });
    this.recentAcks.set(cmd.cmd_id, ack);
    if (this.recentAcks.size > 8) this.recentAcks.delete(this.recentAcks.keys().next().value);
    this.client.publish(topics.ack(zone), ack, { qos: 1 });
    log('node01', `Lệnh ${zone}/${action} ${value ?? ''} → ${r.ok ? 'OK' : `từ chối (${r.reason})`}`);
  }

  reboot() {
    log('node01', 'Khởi động lại theo lệnh');
    if (this.client?.stream) this.client.stream.destroy();
    this.connected = false;
    this.resetReason = 'software';
    this.boot();
    this.offlineUntil = Date.now() + 2000;
  }

  start() {
    this.connect();
    setInterval(() => this.loop(), SAMPLE_MS);
  }
}

// ---------------------------------------------------------------------------
// Dịch vụ vision giả lập (thay cho vision/vision_service.py)
// ---------------------------------------------------------------------------
class SimVision {
  constructor() {
    this.camOnline = true;
    this.forced = null; // true | false | null (ngẫu nhiên)
  }

  start() {
    this.client = mqtt.connect(MQTT_URL, {
      clientId: 'vision',
      username: MQTT_USER,
      password: MQTT_PASS,
      clean: true,
      keepalive: 10,
      reconnectPeriod: 5000,
      will: { topic: topics.status('cam01'), payload: 'offline', qos: 1, retain: true },
    });
    this.client.on('connect', () => {
      log('vision', 'Đã kết nối');
      this.publishCamStatus();
      this.client.subscribe(topics.camCmd(), { qos: 1 });
    });
    this.client.on('message', (_topic, buf) => this.onCapture(buf));
    this.client.on('error', (err) => log('vision', `Lỗi MQTT: ${err.message}`));
  }

  publishCamStatus() {
    this.client.publish(topics.status('cam01'), this.camOnline ? 'online' : 'offline', { qos: 1, retain: true });
  }

  toggleCamera() {
    this.camOnline = !this.camOnline;
    log('vision', `Camera ${this.camOnline ? 'online' : 'offline'}`);
    this.publishCamStatus();
  }

  onCapture(buf) {
    let cmd;
    try {
      cmd = JSON.parse(buf.toString());
    } catch {
      return;
    }
    if (cmd.action !== 'capture') return;
    const started = Date.now();
    const delay = this.camOnline ? rand(300, 900) : 2000;
    setTimeout(() => {
      const ppe = this.forced ?? Math.random() < 0.7;
      this.forced = null;
      const ratio = ppe ? rand(0.025, 0.06) : rand(0, 0.012);
      const result = this.camOnline
        ? { ppe, bright_ratio: Math.round(ratio * 1000) / 1000, error: null }
        : { ppe: false, bright_ratio: 0, error: 'cam_unreachable' };
      const payload = {
        event_id: cmd.event_id,
        source: cmd.source,
        ...result,
        threshold: 0.02,
        latency_ms: Date.now() - started,
        img: null,
      };
      this.client.publish(topics.vision(), JSON.stringify(payload), { qos: 1 });
      log('vision', `${cmd.event_id}: ${result.error ?? (ppe ? 'có phản quang' : 'không phản quang')}`);
    }, delay);
  }
}

// ---------------------------------------------------------------------------
// Bàn phím
// ---------------------------------------------------------------------------
const HELP = `
Phím tắt:
  a / b   xịt gas mức báo động vào Khu A / Khu B (20 s)
  w       xịt gas mức cảnh báo vào Khu A (20 s)
  t       nhiệt độ Khu A lên 45 °C (20 s)
  u       hà hơi vào DHT11 Khu B: độ ẩm lên 85 % (20 s)
  f       bật/tắt lỗi MQ-2 Khu B (tuột dây)
  d       bật/tắt lỗi DHT11 Khu A
  p       bấm nút cổng
  m       có người đi tới cổng 4 s (cảm biến chuyển động)
  o       ngắt mạng không sạch 15 s (broker phát LWT)
  c       bật/tắt camera (khi đóng vai vision)
  g / n   lần chụp kế tiếp: có / không phản quang (khi đóng vai vision)
  h       trợ giúp      q   thoát
`;

function handleKey(key, node, vision, env) {
  const nodeOnly = (fn) => (node ? fn() : log('sim', 'Phím này cần giả lập node01'));
  const visionOnly = (fn) => (vision ? fn() : log('sim', 'Phím này cần --no-vision hoặc --vision-only'));
  switch (key) {
    case 'a': return nodeOnly(() => { env.spray('khuA', 2400); log('sim', 'Xịt gas Khu A (báo động)'); });
    case 'b': return nodeOnly(() => { env.spray('khuB', 2400); log('sim', 'Xịt gas Khu B (báo động)'); });
    case 'w': return nodeOnly(() => { env.spray('khuA', 1450); log('sim', 'Xịt gas Khu A (cảnh báo)'); });
    case 'u': return nodeOnly(() => { env.breathe('khuB', 85); log('sim', 'Độ ẩm Khu B lên 85 %'); });
    case 't': return nodeOnly(() => { env.heat('khuA', 45); log('sim', 'Khu A nóng lên 45 °C'); });
    case 'f': return nodeOnly(() => {
      const z = env.zones.khuB;
      z.mq2Unplugged = !z.mq2Unplugged;
      log('sim', `MQ-2 Khu B: ${z.mq2Unplugged ? 'tuột dây' : 'cắm lại'}`);
    });
    case 'd': return nodeOnly(() => {
      const z = env.zones.khuA;
      z.dhtUnplugged = !z.dhtUnplugged;
      log('sim', `DHT11 Khu A: ${z.dhtUnplugged ? 'tuột dây' : 'cắm lại'}`);
    });
    case 'p': return nodeOnly(() => node.pressButton());
    case 'm': return nodeOnly(() => { env.personAtGate(4000); log('sim', 'Có người đi tới cổng'); });
    case 'o': return nodeOnly(() => node.dropConnection(15000));
    case 'c': return visionOnly(() => vision.toggleCamera());
    case 'g': return visionOnly(() => { vision.forced = true; log('sim', 'Lần chụp tới: có phản quang'); });
    case 'n': return visionOnly(() => { vision.forced = false; log('sim', 'Lần chụp tới: không phản quang'); });
    case 'h': return console.log(HELP);
    case 'q': process.exit(0);
  }
}

function setupKeyboard(node, vision, env) {
  if (process.stdin.isTTY) {
    readline.emitKeypressEvents(process.stdin);
    process.stdin.setRawMode(true);
    process.stdin.on('keypress', (str, key) => {
      if (key?.ctrl && key.name === 'c') process.exit(0);
      if (str) handleKey(str.toLowerCase(), node, vision, env);
    });
  } else {
    // Không có TTY (chạy qua pipe/script): mỗi dòng là một chuỗi phím.
    readline.createInterface({ input: process.stdin }).on('line', (line) => {
      for (const ch of line.trim().toLowerCase()) handleKey(ch, node, vision, env);
    });
  }
}

// ---------------------------------------------------------------------------
const env = new Environment();
const node = RUN_NODE ? new SimNode(env) : null;
const vision = RUN_VISION ? new SimVision() : null;
vision?.start();
node?.start();
setupKeyboard(node, vision, env);
log('sim', `Broker ${MQTT_URL}; ${[node && 'node01', vision && 'vision'].filter(Boolean).join(' + ')}. Nhấn h để xem phím tắt.`);
