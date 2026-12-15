// Logic quyết định của node01 (SPEC 6.3–6.8), viết thuần: không MQTT, không đồng hồ.
// Mọi hàm nhận `now` (ms) từ bên ngoài để test được. Firmware C++ trong
// firmware/node01/lib/logic phải cho cùng kết quả với file này.

import { DEFAULT_CONFIG, LIMITS, pickDuration, validateConfig, pickConfig } from '../../shared/contract.js';

export const SAMPLE_MS = 100;        // chu kỳ lấy mẫu MQ-2
export const MA_SAMPLES = 5;         // trung bình trượt
export const WARN_SAMPLES = 5;       // số mẫu liên tiếp để vào WARN
export const ALARM_SAMPLES = 2;      // số mẫu liên tiếp để vào ALARM
export const CLEAR_HOLD_MS = 3000;   // dưới ngưỡng liên tục bao lâu thì hạ mức
export const FAULT_RAW = 50;         // raw dưới mức này coi như tuột dây
export const FAULT_HOLD_MS = 5000;
export const DHT_FAIL_LIMIT = 5;
export const TEMP_HYST = 1;
export const HUM_HYST = 3;          // độ ẩm phải xuống dưới h_max − 3 % mới hết cảnh báo
export const GATE_TIMEOUT_MS = 5000;
export const GATE_RESULT_MS = 5000;
export const GATE_BEEP_MS = 2000;
export const PIR_WARMUP_MS = 60000;   // HC-SR501 cần khoảng 1 phút sau khi cấp điện
export const PIR_CONFIRM_MS = 300;    // mức cao liên tục bao lâu mới tính là có người
export const PIR_COOLDOWN_MS = 5000;  // nghỉ sau mỗi lượt kiểm tra cổng

const ok = (extra = {}) => ({ ok: true, ...extra });
const fail = (reason) => ({ ok: false, reason });

// ---------------------------------------------------------------------------
// Một khu đo: máy trạng thái gas, nhiệt độ, lỗi cảm biến, bảng quyết định quạt
// ---------------------------------------------------------------------------
export class ZoneLogic {
  constructor(zone, { config = { ...DEFAULT_CONFIG, cfg_ver: 0 }, warmupMs = 60000, now = 0 } = {}) {
    this.zone = zone;
    this.config = { ...config };
    this.warmupMs = warmupMs;

    this.level = 'warmup';       // warmup | normal | warn | alarm | fault
    this.mq2 = 'warmup';         // ok | warmup | error
    this.warmupUntil = now + warmupMs;
    this.window = [];
    this.gas = null;
    this.warnCount = 0;
    this.alarmCount = 0;
    this.belowSince = null;
    this.lowSince = null;
    this.recoverSince = null;
    this.purgeUntil = 0;
    this.override = null;        // { fan: 0|1, until }

    this.t = null;
    this.h = null;
    this.dht = 'ok';
    this.dhtFails = 0;
    this.tempHigh = false;
    this.humidHigh = false;
  }

  // Một mẫu MQ-2 (mỗi SAMPLE_MS). Trả danh sách alert phát sinh.
  onGasSample(raw, now) {
    const events = [];
    this.window.push(raw);
    if (this.window.length > MA_SAMPLES) this.window.shift();
    const avg = Math.round(this.window.reduce((a, b) => a + b, 0) / this.window.length);
    this.gas = avg;

    if (this.mq2 === 'error') {
      if (avg >= FAULT_RAW) {
        this.recoverSince ??= now;
        if (now - this.recoverSince >= FAULT_HOLD_MS) {
          this.recoverSince = null;
          this.mq2 = 'warmup';
          this.warmupUntil = now + this.warmupMs;
          this._setLevel('warmup', now, events, false);
          events.push(this._alert('sensor_ok', 'info', { value: 'mq2' }));
        }
      } else {
        this.recoverSince = null;
      }
      return events;
    }

    if (avg < FAULT_RAW) {
      this.lowSince ??= now;
      if (now - this.lowSince >= FAULT_HOLD_MS) {
        this.lowSince = null;
        this.mq2 = 'error';
        this.warnCount = 0;
        this.alarmCount = 0;
        this._setLevel('fault', now, events, false);
        events.push(this._alert('sensor_error', 'warning', { value: 'mq2' }));
        return events;
      }
    } else {
      this.lowSince = null;
    }

    if (this.level === 'warmup') {
      if (now < this.warmupUntil) return events;
      this.mq2 = 'ok';
      this._setLevel('normal', now, events, false);
    }

    const c = this.config;
    this.alarmCount = avg >= c.gas_alarm ? this.alarmCount + 1 : 0;
    this.warnCount = avg >= c.gas_warn ? this.warnCount + 1 : 0;

    if (this.level !== 'alarm' && this.alarmCount >= ALARM_SAMPLES) {
      this._setLevel('alarm', now, events, true);
    } else if (this.level === 'normal' && this.warnCount >= WARN_SAMPLES) {
      this._setLevel('warn', now, events, true);
    } else if (this.level === 'alarm' || this.level === 'warn') {
      const limit = (this.level === 'alarm' ? c.gas_alarm : c.gas_warn) - c.gas_hyst;
      if (avg < limit) {
        this.belowSince ??= now;
        if (now - this.belowSince >= CLEAR_HOLD_MS) {
          this._setLevel(this.level === 'alarm' ? 'warn' : 'normal', now, events, true);
        }
      } else {
        this.belowSince = null;
      }
    }
    return events;
  }

  // Một lần đọc DHT11 (mỗi 2 s). t/h = null hoặc NaN khi đọc lỗi.
  onDht(t, h, now) {
    const events = [];
    const bad = t == null || h == null || Number.isNaN(t) || Number.isNaN(h);
    if (bad) {
      this.dhtFails += 1;
      if (this.dhtFails >= DHT_FAIL_LIMIT && this.dht === 'ok') {
        this.dht = 'error';
        events.push(this._alert('sensor_error', 'warning', { value: 'dht' }));
      }
      return events;
    }
    this.dhtFails = 0;
    if (this.dht === 'error') {
      this.dht = 'ok';
      events.push(this._alert('sensor_ok', 'info', { value: 'dht' }));
    }
    this.t = t;
    this.h = h;
    const tMax = this.config.t_max;
    if (!this.tempHigh && t > tMax) {
      this.tempHigh = true;
      events.push(this._alert('temp_high', 'warning', { value: t, threshold: tMax }));
    } else if (this.tempHigh && t < tMax - TEMP_HYST) {
      this.tempHigh = false;
      events.push(this._alert('temp_clear', 'info', { value: t, threshold: tMax }));
    }
    // Độ ẩm (h_max = 0: tắt). Tắt ngưỡng khi đang cao thì hạ cờ, không phát alert.
    const hMax = this.config.h_max || 0;
    if (!hMax) {
      this.humidHigh = false;
    } else if (!this.humidHigh && h > hMax) {
      this.humidHigh = true;
      events.push(this._alert('humid_high', 'warning', { value: h, threshold: hMax }));
    } else if (this.humidHigh && h < hMax - HUM_HYST) {
      this.humidHigh = false;
      events.push(this._alert('humid_clear', 'info', { value: h, threshold: hMax }));
    }
    return events;
  }

  // Gọi mỗi vòng lặp: hết hạn ghi đè tay.
  tick(now) {
    if (this.override && now >= this.override.until) this.override = null;
  }

  // Bảng quyết định quạt (SPEC 6.5): xét từ trên xuống.
  // Cho người vào được không (SPEC 6.7b).
  entrySafe(now) {
    if (['alarm', 'fault', 'warmup'].includes(this.level)) return false;
    return !(this.purgeUntil > now);
  }

  fan(now) {
    if (this.level === 'alarm') return { fan: 1, reason: 'alarm' };
    if (this.purgeUntil > now) return { fan: 1, reason: 'purge' };
    if (this._overrideActive(now)) return { fan: this.override.fan, reason: 'manual' };
    if (this.level === 'fault') return { fan: 1, reason: 'fault' };
    if (this.level === 'warn' || this.tempHigh || this.humidHigh) return { fan: 1, reason: 'auto' };
    return { fan: 0, reason: 'auto' };
  }

  // Lệnh `fan` (SPEC 5.5).
  commandFan(value, durationS, now) {
    if (value !== 'on' && value !== 'off') return fail('bad_value');
    const d = pickDuration(durationS, LIMITS.fan);
    if (d === null) return fail('bad_value');
    if (value === 'off') {
      if (this.level === 'alarm') return fail('alarm_active');
      if (this.purgeUntil > now) return fail('purge_active');
    }
    this.override = { fan: value === 'on' ? 1 : 0, until: now + d * 1000 };
    return ok();
  }

  // Lệnh `mode` (chỉ nhận AUTO).
  commandMode(value) {
    if (value !== 'AUTO') return fail('bad_value');
    this.override = null;
    return ok();
  }

  // Áp dụng config (SPEC 6.8). changed=false khi cfg_ver trùng bản đang dùng.
  applyConfig(cfg) {
    const reason = validateConfig(cfg);
    if (reason) return fail(reason);
    if (cfg.cfg_ver === this.config.cfg_ver) return ok({ changed: false });
    this.config = pickConfig(cfg);
    return ok({ changed: true });
  }

  state(now) {
    const { fan, reason } = this.fan(now);
    const manual = this._overrideActive(now);
    return {
      zone: this.zone,
      level: this.level,
      fan,
      fan_reason: reason,
      mode: manual ? 'MANUAL' : 'AUTO',
      override_s: manual ? Math.ceil((this.override.until - now) / 1000) : 0,
      temp_high: this.tempHigh,
      humid_high: this.humidHigh,
      dht: this.dht,
      mq2: this.mq2,
      cfg_ver: this.config.cfg_ver,
    };
  }

  telemetry() {
    return {
      t: this.dht === 'error' ? null : this.t,
      h: this.dht === 'error' ? null : this.h,
      gas_raw: this.mq2 === 'error' ? null : this.gas,
      gas_level: this.level,
    };
  }

  _overrideActive(now) {
    return this.override !== null && now < this.override.until;
  }

  _setLevel(next, now, events, gasAlert) {
    const prev = this.level;
    if (prev === next) return;
    this.level = next;
    this.belowSince = null;
    if (prev === 'alarm') this.purgeUntil = now + this.config.purge_s * 1000;
    if (next === 'alarm') this.purgeUntil = 0;
    if (!gasAlert) return;
    const c = this.config;
    if (next === 'alarm') events.push(this._alert('gas_alarm', 'critical', { value: this.gas, threshold: c.gas_alarm, prev }));
    else if (next === 'warn') events.push(this._alert('gas_warn', 'warning', { value: this.gas, threshold: c.gas_warn, prev }));
    else if (next === 'normal') events.push(this._alert('gas_clear', 'info', { value: this.gas, threshold: c.gas_warn, prev }));
  }

  _alert(type, severity, extra) {
    return { zone: this.zone, type, severity, value: null, threshold: null, ...extra };
  }
}

// ---------------------------------------------------------------------------
// Bộ phân xử còi dùng chung (SPEC 6.6)
// ---------------------------------------------------------------------------
export class BuzzerArbiter {
  constructor() {
    this.alarmZones = new Set();
    this.silencedUntil = 0;
    this.gateStart = 0;
    this.gateUntil = 0;
    this.testStart = 0;
    this.testUntil = 0;
  }

  // Cập nhật danh sách khu đang ALARM. Có khu mới vào ALARM thì hủy silence.
  updateAlarms(zones) {
    const next = new Set(zones);
    for (const z of next) if (!this.alarmZones.has(z)) this.silencedUntil = 0;
    if (next.size === 0) this.silencedUntil = 0;
    this.alarmZones = next;
  }

  commandSilence(durationS, now) {
    if (this.alarmZones.size === 0) return fail('no_alarm');
    const d = pickDuration(durationS, LIMITS.silence);
    if (d === null) return fail('bad_value');
    this.silencedUntil = now + d * 1000;
    return ok();
  }

  commandTest(value, durationS, now) {
    if (value !== 'test') return fail('bad_value');
    const d = pickDuration(durationS, LIMITS.buzzerTest);
    if (d === null) return fail('bad_value');
    this.testStart = now;
    this.testUntil = now + d * 1000;
    return ok();
  }

  gateDenied(now) {
    this.gateStart = now;
    this.gateUntil = now + GATE_BEEP_MS;
  }

  reason(now) {
    if (this.alarmZones.size > 0 && now >= this.silencedUntil) return 'alarm';
    if (now < this.gateUntil) return 'gate';
    if (now < this.testUntil) return 'test';
    return null;
  }

  // Mức chân còi tại thời điểm now: alarm 1 Hz, gate 3 tiếng ngắn, test 2 Hz.
  pin(now) {
    switch (this.reason(now)) {
      case 'alarm': return now % 1000 < 500;
      case 'gate': { const t = now - this.gateStart; return t < 1000 && t % 400 < 200; }
      case 'test': return (now - this.testStart) % 500 < 250;
      default: return false;
    }
  }

  state(now) {
    const reason = this.reason(now);
    const silenced = this.alarmZones.size > 0 && this.silencedUntil > now;
    return {
      buzzer: reason ? 1 : 0,
      buzzer_reason: reason,
      silenced_s: silenced ? Math.ceil((this.silencedUntil - now) / 1000) : 0,
      alarm_zones: [...this.alarmZones].sort(),
    };
  }
}

// ---------------------------------------------------------------------------
// Máy trạng thái cổng (SPEC 6.7)
// ---------------------------------------------------------------------------
export class GateLogic {
  constructor({ camOnline = false } = {}) {
    this.state = 'idle';         // idle | checking | granted | denied
    this.eventId = null;
    this.source = null;
    this.startedAt = 0;
    this.until = 0;
    this.camOnline = camOnline;
    this.unsafeZones = [];       // cập nhật mỗi vòng lặp từ ZoneLogic.entrySafe
    this.manual = null;          // { color, until } khi thử đèn
    this.doorTestUntil = 0;      // thử cửa
  }

  // Yêu cầu kiểm tra (nút hoặc lệnh gate_check). Trả { ok, reason?, event_id?, events }.
  // events gồm { kind:'capture', ... } để gửi tới camera, hoặc { kind:'gate', ... } khi có kết quả ngay.
  request(source, eventId, now) {
    if (this.state !== 'idle') return { ...fail('gate_busy'), events: [] };
    this.eventId = eventId;
    this.source = source;
    this.startedAt = now;
    this.manual = null;
    this.doorTestUntil = 0;
    // Kho chưa an toàn thì không cần chụp: mặc gì cũng không được vào.
    if (this.unsafeZones.length) {
      return { ...ok({ event_id: eventId }), events: [this._finish('denied', 'zone_unsafe', now)] };
    }
    if (!this.camOnline) {
      return { ...ok({ event_id: eventId }), events: [this._finish('denied', 'cam_error', now)] };
    }
    this.state = 'checking';
    return { ...ok({ event_id: eventId }), events: [{ kind: 'capture', event_id: eventId, source }] };
  }

  onVision(msg, now) {
    if (this.state !== 'checking' || !msg || msg.event_id !== this.eventId) return [];
    if (msg.error) return [this._finish('denied', 'cam_error', now)];
    if (msg.ppe !== true) return [this._finish('denied', 'no_ppe', now)];
    // Kiểm tra lại: gas có thể vừa tăng trong lúc chụp.
    if (this.unsafeZones.length) return [this._finish('denied', 'zone_unsafe', now)];
    return [this._finish('granted', 'ppe_ok', now)];
  }

  tick(now) {
    if (this.state === 'checking' && now - this.startedAt >= GATE_TIMEOUT_MS) {
      return [this._finish('denied', 'timeout', now)];
    }
    if ((this.state === 'granted' || this.state === 'denied') && now >= this.until) {
      this.state = 'idle';
      this.eventId = null;
      this.source = null;
    }
    if (this.manual && now >= this.manual.until) this.manual = null;
    if (this.doorTestUntil && now >= this.doorTestUntil) this.doorTestUntil = 0;
    return [];
  }

  commandLed(value, durationS, now) {
    if (this.state !== 'idle') return fail('gate_busy');
    if (!['green', 'red', 'off'].includes(value)) return fail('bad_value');
    const d = pickDuration(durationS, LIMITS.gateLed);
    if (d === null) return fail('bad_value');
    this.manual = value === 'off' ? null : { color: value, until: now + d * 1000 };
    return ok();
  }

  commandDoor(value, durationS, now) {
    if (value === 'close') {
      this.doorTestUntil = 0;
      return ok();
    }
    if (value !== 'open') return fail('bad_value');
    if (this.state !== 'idle') return fail('gate_busy');
    if (this.unsafeZones.length) return fail('zone_unsafe');
    const d = pickDuration(durationS, LIMITS.door);
    if (d === null) return fail('bad_value');
    this.doorTestUntil = now + d * 1000;
    return ok();
  }

  doorOpen(now) {
    return this.state === 'granted' || this.doorTestUntil > now;
  }

  led(now) {
    if (this.state === 'checking') return 'red_blink';
    if (this.state === 'granted') return 'green';
    if (this.state === 'denied') return 'red';
    if (this.doorTestUntil > now) return 'green';  // đèn xanh = cửa mở khóa
    if (this.manual && now < this.manual.until) return this.manual.color;
    return 'off';
  }

  pins(now) {
    const led = this.led(now);
    return {
      red: led === 'red' || (led === 'red_blink' && now % 500 < 250),
      green: led === 'green',
    };
  }

  snapshot(now) {
    return {
      gate: this.state,
      event_id: this.state === 'idle' ? null : this.eventId,
      led: this.led(now),
      cam: this.camOnline ? 'online' : 'offline',
      door: this.doorOpen(now) ? 'open' : 'closed',
      safe: this.unsafeZones.length === 0,
      unsafe_zones: [...this.unsafeZones],
    };
  }

  _finish(result, reason, now) {
    this.state = result;
    this.until = now + GATE_RESULT_MS;
    return {
      kind: 'gate',
      event_id: this.eventId,
      source: this.source,
      result,
      reason,
      latency_ms: now - this.startedAt,
      ...(reason === 'zone_unsafe' ? { zones: [...this.unsafeZones] } : {}),
    };
  }
}

// ---------------------------------------------------------------------------
// Cảm biến chuyển động ở cổng (SPEC 6.7a)
// ---------------------------------------------------------------------------
export class MotionTrigger {
  constructor({ enabled = true, warmupMs = PIR_WARMUP_MS, now = 0 } = {}) {
    this.enabled = enabled;
    this.warmupUntil = now + warmupMs;
    this.raw = false;
    this.rawSince = 0;
    this.armed = false;     // đã thấy mức thấp sau làm nóng
    this.motion = false;
    this.wasIdle = true;
    this.cooldownUntil = null;
  }

  // Trả true khi phải yêu cầu kiểm tra cổng (source "pir").
  update(raw, gateIdle, now) {
    if (raw !== this.raw) {
      this.raw = raw;
      this.rawSince = now;
    }
    // Mỗi lần cổng quay về IDLE thì nghỉ một lúc, dù lượt trước do nguồn nào.
    if (gateIdle && !this.wasIdle) this.cooldownUntil = now + PIR_COOLDOWN_MS;
    this.wasIdle = gateIdle;

    if (now < this.warmupUntil) {
      this.motion = false;
      this.armed = false;
      return false;
    }
    // Sau làm nóng phải thấy mức thấp một lần, tránh tự kích khi chân đang cao sẵn.
    if (!this.raw) this.armed = true;
    const m = this.armed && this.raw && now - this.rawSince >= PIR_CONFIRM_MS;
    const rising = m && !this.motion;
    this.motion = m;

    if (!rising || !this.enabled || !gateIdle) return false;
    if (this.cooldownUntil !== null && now < this.cooldownUntil) return false;
    this.cooldownUntil = null;
    return true;
  }

  command(value) {
    if (value !== 'on' && value !== 'off') return fail('bad_value');
    this.enabled = value === 'on';
    return ok();
  }

  status(now) {
    if (!this.enabled) return 'off';
    return now < this.warmupUntil ? 'warmup' : 'on';
  }
}
