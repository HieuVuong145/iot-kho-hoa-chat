#include "logic.h"

#include <string.h>

namespace hz {

bool pickDuration(const Duration& d, const Limit& l, int32_t& out) {  // [Role 1] Lấy thời lượng lệnh: thiếu thì dùng mặc định, ngoài giới hạn thì báo sai
  if (!d.present) {
    out = l.def;
    return true;
  }
  if (!d.integer || d.value < l.min || d.value > l.max) return false;
  out = d.value;
  return true;
}

const char* validateConfig(const ZoneConfig& c) {  // [Role 1] Kiểm tra cấu hình ngưỡng có hợp lý không
  if (c.cfg_ver <= 0) return "bad_cfg_ver";
  if (!(c.gas_hyst > 0 && c.gas_hyst < c.gas_warn)) return "bad_gas_hyst";
  if (!(c.gas_warn < c.gas_alarm)) return "warn_not_below_alarm";
  if (c.gas_alarm > 4095) return "gas_alarm_over_4095";
  if (!(c.t_max > 0 && c.t_max <= 80)) return "bad_t_max";
  if (!(c.h_max == 0 || (c.h_max >= 20 && c.h_max <= 95))) return "bad_h_max";
  if (c.interval_ms < 500 || c.interval_ms > 60000) return "bad_interval_ms";
  if (c.purge_s < 0 || c.purge_s > 600) return "bad_purge_s";
  return nullptr;
}

const char* levelName(Level l) {  // [Role 1] Đổi mức gas thành chữ để gửi đi
  switch (l) {
    case Level::Warmup: return "warmup";
    case Level::Normal: return "normal";
    case Level::Warn: return "warn";
    case Level::Alarm: return "alarm";
    case Level::Fault: return "fault";
  }
  return "?";
}

const char* mq2Name(Mq2 m) {  // [Role 1] Đổi trạng thái MQ-2 thành chữ
  switch (m) {
    case Mq2::Ok: return "ok";
    case Mq2::Warmup: return "warmup";
    case Mq2::Error: return "error";
  }
  return "?";
}

const char* fanReasonName(FanReason r) {  // [Role 1] Đổi lý do quạt chạy thành chữ
  switch (r) {
    case FanReason::Alarm: return "alarm";
    case FanReason::Purge: return "purge";
    case FanReason::Manual: return "manual";
    case FanReason::Fault: return "fault";
    case FanReason::Auto: return "auto";
  }
  return "?";
}

// ---------------------------------------------------------------------------
// ZoneLogic
// ---------------------------------------------------------------------------
static Alert makeAlert(const char* type, const char* severity) {  // [Role 1] Tạo một cảnh báo với loại và mức độ
  Alert a;
  a.type = type;
  a.severity = severity;
  return a;
}

ZoneLogic::ZoneLogic(const ZoneConfig& cfg, uint32_t warmupMs, uint32_t now)
    : cfg_(cfg), warmupMs_(warmupMs), warmupUntil_(now + warmupMs) {}

void ZoneLogic::onGasSample(int raw, uint32_t now, Alerts& out) {  // [Role 1] LOGIC GAS: trung bình 5 mẫu, xét lỗi dây, cảnh báo, báo động
  window_[windowIdx_] = raw;
  windowIdx_ = (windowIdx_ + 1) % MA_SAMPLES;
  if (windowCount_ < MA_SAMPLES) windowCount_++;
  long sum = 0;
  for (int i = 0; i < windowCount_; i++) sum += window_[i];
  const int avg = (int)((sum * 2 + windowCount_) / (2 * windowCount_));  // làm tròn như Math.round
  gas_ = avg;

  if (mq2_ == Mq2::Error) {
    if (avg >= FAULT_RAW) {
      if (!recoverActive_) {
        recoverActive_ = true;
        recoverSince_ = now;
      }
      if (now - recoverSince_ >= FAULT_HOLD_MS) {
        recoverActive_ = false;
        mq2_ = Mq2::Warmup;
        warmupUntil_ = now + warmupMs_;
        setLevel(Level::Warmup, now, out, false);
        Alert a = makeAlert("sensor_ok", "info");
        a.valueStr = "mq2";
        out.add(a);
      }
    } else {
      recoverActive_ = false;
    }
    return;
  }

  if (avg < FAULT_RAW) {
    if (!lowActive_) {
      lowActive_ = true;
      lowSince_ = now;
    }
    if (now - lowSince_ >= FAULT_HOLD_MS) {
      lowActive_ = false;
      mq2_ = Mq2::Error;
      warnCount_ = 0;
      alarmCount_ = 0;
      setLevel(Level::Fault, now, out, false);
      Alert a = makeAlert("sensor_error", "warning");
      a.valueStr = "mq2";
      out.add(a);
      return;
    }
  } else {
    lowActive_ = false;
  }

  if (level_ == Level::Warmup) {
    if (!reached(now, warmupUntil_)) return;
    mq2_ = Mq2::Ok;
    setLevel(Level::Normal, now, out, false);
  }

  alarmCount_ = avg >= cfg_.gas_alarm ? alarmCount_ + 1 : 0;
  warnCount_ = avg >= cfg_.gas_warn ? warnCount_ + 1 : 0;

  if (level_ != Level::Alarm && alarmCount_ >= ALARM_SAMPLES) {
    setLevel(Level::Alarm, now, out, true);
  } else if (level_ == Level::Normal && warnCount_ >= WARN_SAMPLES) {
    setLevel(Level::Warn, now, out, true);
  } else if (level_ == Level::Alarm || level_ == Level::Warn) {
    const int limit = (level_ == Level::Alarm ? cfg_.gas_alarm : cfg_.gas_warn) - cfg_.gas_hyst;
    if (avg < limit) {
      if (!belowActive_) {
        belowActive_ = true;
        belowSince_ = now;
      }
      if (now - belowSince_ >= CLEAR_HOLD_MS) {
        setLevel(level_ == Level::Alarm ? Level::Warn : Level::Normal, now, out, true);
      }
    } else {
      belowActive_ = false;
    }
  }
}

void ZoneLogic::setLevel(Level next, uint32_t now, Alerts& out, bool gasAlert) {  // [Role 1] Đổi mức gas, tạo cảnh báo, bắt đầu thông gió khi hết báo động
  const Level prev = level_;
  if (prev == next) return;
  level_ = next;
  belowActive_ = false;
  if (prev == Level::Alarm) {
    purgeActive_ = true;
    purgeUntil_ = now + (uint32_t)cfg_.purge_s * 1000;
  }
  if (next == Level::Alarm) purgeActive_ = false;
  if (!gasAlert) return;

  Alert a;
  a.hasValue = true;
  a.value = gas_;
  a.hasThreshold = true;
  a.prev = levelName(prev);
  if (next == Level::Alarm) {
    a.type = "gas_alarm";
    a.severity = "critical";
    a.threshold = cfg_.gas_alarm;
  } else if (next == Level::Warn) {
    a.type = "gas_warn";
    a.severity = "warning";
    a.threshold = cfg_.gas_warn;
  } else if (next == Level::Normal) {
    a.type = "gas_clear";
    a.severity = "info";
    a.threshold = cfg_.gas_warn;
  } else {
    return;
  }
  out.add(a);
}

void ZoneLogic::onDht(float t, float h, uint32_t now, Alerts& out) {  // [Role 1] LOGIC NHIỆT ĐỘ, ĐỘ ẨM: so với ngưỡng, ghi nhớ đang cao hay không
  (void)now;
  if (isnan(t) || isnan(h)) {
    dhtFails_++;
    if (dhtFails_ >= DHT_FAIL_LIMIT && dhtOk_) {
      dhtOk_ = false;
      Alert a = makeAlert("sensor_error", "warning");
      a.valueStr = "dht";
      out.add(a);
    }
    return;
  }
  dhtFails_ = 0;
  if (!dhtOk_) {
    dhtOk_ = true;
    Alert a = makeAlert("sensor_ok", "info");
    a.valueStr = "dht";
    out.add(a);
  }
  t_ = t;
  h_ = h;
  if (!tempHigh_ && t > cfg_.t_max) {
    tempHigh_ = true;
    Alert a = makeAlert("temp_high", "warning");
    a.hasValue = a.hasThreshold = true;
    a.value = t;
    a.threshold = cfg_.t_max;
    out.add(a);
  } else if (tempHigh_ && t < cfg_.t_max - TEMP_HYST) {
    tempHigh_ = false;
    Alert a = makeAlert("temp_clear", "info");
    a.hasValue = a.hasThreshold = true;
    a.value = t;
    a.threshold = cfg_.t_max;
    out.add(a);
  }
  // Độ ẩm (h_max = 0: tắt). Tắt ngưỡng khi đang cao thì hạ cờ, không phát alert.
  if (cfg_.h_max <= 0) {
    humidHigh_ = false;
  } else if (!humidHigh_ && h > cfg_.h_max) {
    humidHigh_ = true;
    Alert a = makeAlert("humid_high", "warning");
    a.hasValue = a.hasThreshold = true;
    a.value = h;
    a.threshold = cfg_.h_max;
    out.add(a);
  } else if (humidHigh_ && h < cfg_.h_max - HUM_HYST) {
    humidHigh_ = false;
    Alert a = makeAlert("humid_clear", "info");
    a.hasValue = a.hasThreshold = true;
    a.value = h;
    a.threshold = cfg_.h_max;
    out.add(a);
  }
}

void ZoneLogic::tick(uint32_t now) {  // [Role 1] Hết giờ thì bỏ lệnh tay và dừng thông gió
  if (overrideActive_ && reached(now, overrideUntil_)) overrideActive_ = false;
  if (purgeActive_ && reached(now, purgeUntil_)) purgeActive_ = false;
}

bool ZoneLogic::manual(uint32_t now) const { return overrideActive_ && !reached(now, overrideUntil_); }  // [Role 1] Lệnh bật/tắt quạt bằng tay còn hiệu lực không

int32_t ZoneLogic::overrideSeconds(uint32_t now) const {  // [Role 1] Lệnh tay còn bao nhiêu giây
  if (!manual(now)) return 0;
  return (int32_t)((overrideUntil_ - now + 999) / 1000);
}

bool ZoneLogic::entrySafe(uint32_t now) const {  // [Role 1] Khu này có an toàn để cho người vào không
  if (level_ == Level::Alarm || level_ == Level::Fault || level_ == Level::Warmup) return false;
  return !(purgeActive_ && !reached(now, purgeUntil_));
}

FanDecision ZoneLogic::fan(uint32_t now) const {  // [Role 1] QUYẾT ĐỊNH QUẠT: báo động > thông gió > lệnh tay > lỗi cảm biến > tự động
  if (level_ == Level::Alarm) return {true, FanReason::Alarm};
  if (purgeActive_ && !reached(now, purgeUntil_)) return {true, FanReason::Purge};
  if (manual(now)) return {overrideOn_, FanReason::Manual};
  if (level_ == Level::Fault) return {true, FanReason::Fault};
  if (level_ == Level::Warn || tempHigh_ || humidHigh_) return {true, FanReason::Auto};
  return {false, FanReason::Auto};
}

Result ZoneLogic::commandFan(bool on, const Duration& d, uint32_t now) {  // [Role 1] Nhận lệnh bật/tắt quạt; từ chối tắt khi báo động hoặc thông gió
  int32_t seconds;
  if (!pickDuration(d, FAN_LIMIT, seconds)) return failResult("bad_value");
  if (!on) {
    if (level_ == Level::Alarm) return failResult("alarm_active");
    if (purgeActive_ && !reached(now, purgeUntil_)) return failResult("purge_active");
  }
  overrideActive_ = true;
  overrideOn_ = on;
  overrideUntil_ = now + (uint32_t)seconds * 1000;
  return okResult();
}

Result ZoneLogic::commandMode(bool autoMode) {  // [Role 1] Đưa quạt về chế độ tự động
  if (!autoMode) return failResult("bad_value");
  overrideActive_ = false;
  return okResult();
}

ConfigResult ZoneLogic::applyConfig(const ZoneConfig& c) {  // [Role 1] Áp dụng ngưỡng mới nếu hợp lệ và khác phiên bản
  const char* reason = validateConfig(c);
  if (reason) return {false, false, reason};
  if (c.cfg_ver == cfg_.cfg_ver) return {true, false, nullptr};
  cfg_ = c;
  return {true, true, nullptr};
}

// ---------------------------------------------------------------------------
// BuzzerArbiter
// ---------------------------------------------------------------------------
const char* buzzerReasonName(BuzzerReason r) {  // [Role 1] Đổi lý do còi kêu thành chữ
  switch (r) {
    case BuzzerReason::Alarm: return "alarm";
    case BuzzerReason::Gate: return "gate";
    case BuzzerReason::Test: return "test";
    default: return nullptr;
  }
}

void BuzzerArbiter::updateAlarms(const bool* alarm, int count) {  // [Role 1] Cập nhật khu nào đang báo động; khu mới báo động thì còi kêu lại
  if (count > MAX_ZONES) count = MAX_ZONES;
  bool any = false;
  for (int i = 0; i < count; i++) {
    if (alarm[i] && !alarm_[i]) silenced_ = false;  // khu mới vào ALARM: kêu lại
    alarm_[i] = alarm[i];
    any = any || alarm[i];
  }
  count_ = count;
  if (!any) silenced_ = false;
}

bool BuzzerArbiter::alarmAny() const {  // [Role 1] Có khu nào đang báo động không
  for (int i = 0; i < count_; i++)
    if (alarm_[i]) return true;
  return false;
}

Result BuzzerArbiter::commandSilence(const Duration& d, uint32_t now) {  // [Role 1] Tắt tiếng còi một thời gian, quạt vẫn chạy
  if (!alarmAny()) return failResult("no_alarm");
  int32_t seconds;
  if (!pickDuration(d, SILENCE_LIMIT, seconds)) return failResult("bad_value");
  silenced_ = true;
  silencedUntil_ = now + (uint32_t)seconds * 1000;
  return okResult();
}

Result BuzzerArbiter::commandTest(const Duration& d, uint32_t now) {  // [Role 1] Kêu thử còi
  int32_t seconds;
  if (!pickDuration(d, BUZZER_TEST_LIMIT, seconds)) return failResult("bad_value");
  testActive_ = true;
  testStart_ = now;
  testUntil_ = now + (uint32_t)seconds * 1000;
  return okResult();
}

void BuzzerArbiter::gateDenied(uint32_t now) {  // [Role 4] Còi kêu 3 tiếng khi cổng từ chối
  gateActive_ = true;
  gateStart_ = now;
}

BuzzerReason BuzzerArbiter::reason(uint32_t now) const {  // [Role 1] Chọn lý do kêu: báo động > cổng từ chối > kêu thử
  const bool silencedNow = silenced_ && !reached(now, silencedUntil_);
  if (alarmAny() && !silencedNow) return BuzzerReason::Alarm;
  if (gateActive_ && now - gateStart_ < GATE_BEEP_MS) return BuzzerReason::Gate;
  if (testActive_ && !reached(now, testUntil_)) return BuzzerReason::Test;
  return BuzzerReason::None;
}

bool BuzzerArbiter::pin(uint32_t now) const {  // [Role 1] Còi đang kêu hay im tại thời điểm này, tạo nhịp kêu
  switch (reason(now)) {
    case BuzzerReason::Alarm: return now % 1000 < 500;
    case BuzzerReason::Gate: {
      const uint32_t t = now - gateStart_;
      return t < 1000 && t % 400 < 200;
    }
    case BuzzerReason::Test: return (now - testStart_) % 500 < 250;
    default: return false;
  }
}

int32_t BuzzerArbiter::silencedSeconds(uint32_t now) const {  // [Role 1] Còn tắt tiếng bao nhiêu giây
  if (!alarmAny() || !silenced_ || reached(now, silencedUntil_)) return 0;
  return (int32_t)((silencedUntil_ - now + 999) / 1000);
}

// ---------------------------------------------------------------------------
// GateLogic
// ---------------------------------------------------------------------------
const char* gateStateName(GateState s) {  // [Role 4] Đổi trạng thái cổng thành chữ
  switch (s) {
    case GateState::Idle: return "idle";
    case GateState::Checking: return "checking";
    case GateState::Granted: return "granted";
    case GateState::Denied: return "denied";
  }
  return "?";
}

const char* gateLedName(GateLed l) {  // [Role 4] Đổi màu đèn cổng thành chữ
  switch (l) {
    case GateLed::Off: return "off";
    case GateLed::Green: return "green";
    case GateLed::Red: return "red";
    case GateLed::RedBlink: return "red_blink";
  }
  return "?";
}

static void copyId(char* dst, const char* src) {  // [Role 4] Chép mã lượt vào cổng
  strncpy(dst, src ? src : "", EVENT_ID_LEN - 1);
  dst[EVENT_ID_LEN - 1] = '\0';
}

GateRequestResult GateLogic::request(const char* source, const char* eventId, uint32_t now) {  // [Role 4] CÓ NGƯỜI XIN VÀO: kiểm tra kho và camera trước, rồi mới cho chụp
  GateRequestResult r{false, "gate_busy", GateEvent()};
  if (state_ != GateState::Idle) return r;
  copyId(eventId_, eventId);
  source_ = source;
  startedAt_ = now;
  manualActive_ = false;
  doorTest_ = false;
  r.ok = true;
  r.reason = nullptr;
  // Kho chưa an toàn thì không cần chụp: mặc gì cũng không được vào.
  if (unsafeMask) {
    r.event = finish("denied", "zone_unsafe", now);
    return r;
  }
  if (!camOnline) {
    r.event = finish("denied", "cam_error", now);
    return r;
  }
  state_ = GateState::Checking;
  r.event.kind = GateEvent::Capture;
  copyId(r.event.eventId, eventId_);
  r.event.source = source_;
  return r;
}

GateEvent GateLogic::onVision(const char* eventId, bool ppe, const char* error, uint32_t now) {  // [Role 4] NHẬN KẾT QUẢ ẢNH: đúng mã, có phản quang, kho còn an toàn thì cho vào
  if (state_ != GateState::Checking || !eventId || strcmp(eventId, eventId_) != 0) return GateEvent();
  if (error) return finish("denied", "cam_error", now);
  if (!ppe) return finish("denied", "no_ppe", now);
  // Kiểm tra lại: gas có thể vừa tăng trong lúc chụp.
  if (unsafeMask) return finish("denied", "zone_unsafe", now);
  return finish("granted", "ppe_ok", now);
}

GateEvent GateLogic::tick(uint32_t now) {  // [Role 4] Quá 5 giây không có kết quả thì từ chối; hết giờ thì về trạng thái chờ
  if (state_ == GateState::Checking && now - startedAt_ >= GATE_TIMEOUT_MS) {
    return finish("denied", "timeout", now);
  }
  if ((state_ == GateState::Granted || state_ == GateState::Denied) && reached(now, until_)) {
    state_ = GateState::Idle;
    source_ = nullptr;
  }
  if (manualActive_ && reached(now, manualUntil_)) manualActive_ = false;
  if (doorTest_ && reached(now, doorTestUntil_)) doorTest_ = false;
  return GateEvent();
}

Result GateLogic::commandLed(const char* value, const Duration& d, uint32_t now) {  // [Role 4] Bật thử đèn cổng theo lệnh
  if (state_ != GateState::Idle) return failResult("gate_busy");
  GateLed color;
  if (value && strcmp(value, "green") == 0) color = GateLed::Green;
  else if (value && strcmp(value, "red") == 0) color = GateLed::Red;
  else if (value && strcmp(value, "off") == 0) color = GateLed::Off;
  else return failResult("bad_value");
  int32_t seconds;
  if (!pickDuration(d, GATE_LED_LIMIT, seconds)) return failResult("bad_value");
  manualActive_ = color != GateLed::Off;
  manualColor_ = color;
  manualUntil_ = now + (uint32_t)seconds * 1000;
  return okResult();
}

GateLed GateLogic::led(uint32_t now) const {  // [Role 4] Chọn màu đèn: đang kiểm tra nhấp nháy đỏ, đạt xanh, từ chối đỏ
  switch (state_) {
    case GateState::Checking: return GateLed::RedBlink;
    case GateState::Granted: return GateLed::Green;
    case GateState::Denied: return GateLed::Red;
    default: break;
  }
  if (doorTest_ && !reached(now, doorTestUntil_)) return GateLed::Green;  // đèn xanh = cửa mở khóa
  if (manualActive_ && !reached(now, manualUntil_)) return manualColor_;
  return GateLed::Off;
}

bool GateLogic::redPin(uint32_t now) const {  // [Role 4] Đèn đỏ có sáng lúc này không, gồm cả nhấp nháy
  const GateLed l = led(now);
  return l == GateLed::Red || (l == GateLed::RedBlink && now % 500 < 250);
}

bool GateLogic::greenPin(uint32_t now) const { return led(now) == GateLed::Green; }  // [Role 4] Đèn xanh có sáng lúc này không

bool GateLogic::doorOpen(uint32_t now) const {  // [Role 4] Cửa có đang mở khóa không
  return state_ == GateState::Granted || (doorTest_ && !reached(now, doorTestUntil_));
}

Result GateLogic::commandDoor(const char* value, const Duration& d, uint32_t now) {  // [Role 4] Mở khóa thử theo lệnh; kho không an toàn thì từ chối
  if (value && strcmp(value, "close") == 0) {
    doorTest_ = false;
    return okResult();
  }
  if (!value || strcmp(value, "open") != 0) return failResult("bad_value");
  if (state_ != GateState::Idle) return failResult("gate_busy");
  if (unsafeMask) return failResult("zone_unsafe");  // liên động áp dụng cả khi thử cửa
  int32_t seconds;
  if (!pickDuration(d, DOOR_LIMIT, seconds)) return failResult("bad_value");
  doorTest_ = true;
  doorTestUntil_ = now + (uint32_t)seconds * 1000;
  return okResult();
}

GateEvent GateLogic::finish(const char* result, const char* reason, uint32_t now) {  // [Role 4] Chốt kết quả một lượt vào cổng và tạo sự kiện để gửi đi
  state_ = strcmp(result, "granted") == 0 ? GateState::Granted : GateState::Denied;
  until_ = now + GATE_RESULT_MS;
  GateEvent e;
  e.kind = GateEvent::Result;
  copyId(e.eventId, eventId_);
  e.source = source_;
  e.result = result;
  e.reason = reason;
  e.latencyMs = now - startedAt_;
  e.unsafeMask = unsafeMask;
  return e;
}

// ---------------------------------------------------------------------------
// MotionTrigger
// ---------------------------------------------------------------------------
const char* pirStatusName(PirStatus s) {  // [Role 4] Đổi trạng thái PIR thành chữ
  switch (s) {
    case PirStatus::Off: return "off";
    case PirStatus::Warmup: return "warmup";
    case PirStatus::On: return "on";
  }
  return "?";
}

MotionTrigger::MotionTrigger(bool enabled, uint32_t warmupMs, uint32_t now)
    : enabled_(enabled), warmupUntil_(now + warmupMs) {}

bool MotionTrigger::update(bool raw, bool gateIdle, uint32_t now) {  // [Role 4] Lọc tín hiệu PIR: chờ làm nóng, giữ đủ 300 ms, có thời gian nghỉ
  if (raw != raw_) {
    raw_ = raw;
    rawSince_ = now;
  }
  // Mỗi lần cổng quay về IDLE (dù lượt trước do nút, dashboard hay PIR) thì nghỉ một lúc.
  if (gateIdle && !wasIdle_) {
    cooldown_ = true;
    cooldownUntil_ = now + PIR_COOLDOWN_MS;
  }
  wasIdle_ = gateIdle;

  if (!reached(now, warmupUntil_)) {
    motion_ = false;
    armed_ = false;
    return false;
  }
  // Sau làm nóng phải thấy mức thấp một lần, tránh tự kích khi chân đang cao sẵn.
  if (!raw_) armed_ = true;
  const bool m = armed_ && raw_ && now - rawSince_ >= PIR_CONFIRM_MS;
  const bool rising = m && !motion_;
  motion_ = m;

  if (!rising || !enabled_ || !gateIdle) return false;
  if (cooldown_ && !reached(now, cooldownUntil_)) return false;
  cooldown_ = false;
  return true;
}

Result MotionTrigger::command(const char* value) {  // [Role 4] Bật/tắt tự kiểm tra bằng PIR
  if (value && strcmp(value, "on") == 0) enabled_ = true;
  else if (value && strcmp(value, "off") == 0) enabled_ = false;
  else return failResult("bad_value");
  return okResult();
}

PirStatus MotionTrigger::status(uint32_t now) const {  // [Role 4] PIR đang bật, tắt hay đang làm nóng
  if (!enabled_) return PirStatus::Off;
  if (!reached(now, warmupUntil_)) return PirStatus::Warmup;
  return PirStatus::On;
}

}  // namespace hz
