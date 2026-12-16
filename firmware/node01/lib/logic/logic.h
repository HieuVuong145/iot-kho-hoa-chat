// Logic quyết định của node01 (SPEC 6.3–6.8), C++ thuần: không Arduino, không GPIO,
// không millis(). Mọi hàm nhận `now` (ms) từ ngoài nên chạy được unit test trên máy
// (pio test -e native). Bản tham chiếu: tools/sim/logic.js — hai bản phải cho cùng kết quả.
#pragma once

#include <math.h>
#include <stdint.h>

namespace hz {

constexpr uint32_t SAMPLE_MS = 100;       // chu kỳ lấy mẫu MQ-2
constexpr int MA_SAMPLES = 5;             // trung bình trượt
constexpr int WARN_SAMPLES = 5;           // số mẫu liên tiếp để vào WARN
constexpr int ALARM_SAMPLES = 2;          // số mẫu liên tiếp để vào ALARM
constexpr uint32_t CLEAR_HOLD_MS = 3000;  // dưới ngưỡng liên tục bao lâu thì hạ mức
constexpr int FAULT_RAW = 20;             // raw dưới mức này coi như tuột dây (tuột AO qua cầu chia áp đọc ~0; không khí sạch có khi chỉ 50–60)
constexpr uint32_t FAULT_HOLD_MS = 5000;
constexpr int DHT_FAIL_LIMIT = 5;
constexpr float TEMP_HYST = 1.0f;
constexpr float HUM_HYST = 3.0f;  // độ ẩm phải xuống dưới h_max − 3 % mới hết cảnh báo
constexpr uint32_t GATE_TIMEOUT_MS = 5000;
constexpr uint32_t GATE_RESULT_MS = 5000;
constexpr uint32_t GATE_BEEP_MS = 2000;
constexpr uint32_t PIR_WARMUP_MS = 60000;   // HC-SR501 cần khoảng 1 phút sau khi cấp điện
constexpr uint32_t PIR_CONFIRM_MS = 300;    // mức cao liên tục bao lâu mới tính là có người
constexpr uint32_t PIR_COOLDOWN_MS = 5000;  // nghỉ sau mỗi lượt kiểm tra cổng

// Giới hạn tham số lệnh (giây), SPEC 5.5.
struct Limit {
  int32_t def, min, max;
};
constexpr Limit FAN_LIMIT{600, 30, 3600};
constexpr Limit SILENCE_LIMIT{300, 30, 1800};
constexpr Limit BUZZER_TEST_LIMIT{3, 1, 5};
constexpr Limit GATE_LED_LIMIT{5, 1, 10};
constexpr Limit DOOR_LIMIT{5, 1, 10};

// Thời lượng trong lệnh: present=false → mặc định. Trả false nếu sai.
struct Duration {
  bool present = false;
  bool integer = true;
  int32_t value = 0;
};
bool pickDuration(const Duration& d, const Limit& l, int32_t& out);

// So sánh thời gian an toàn khi millis() quay vòng (sau 49 ngày).
inline bool reached(uint32_t now, uint32_t t) { return (int32_t)(now - t) >= 0; }

struct Result {
  bool ok;
  const char* reason;  // nullptr khi ok
};
inline Result okResult() { return {true, nullptr}; }
inline Result failResult(const char* r) { return {false, r}; }

// ---------------------------------------------------------------------------
// Config (SPEC 6.8)
// ---------------------------------------------------------------------------
struct ZoneConfig {
  int32_t cfg_ver;
  int32_t gas_warn;
  int32_t gas_alarm;
  int32_t gas_hyst;
  float t_max;
  float h_max;  // 0 = không cảnh báo độ ẩm
  int32_t interval_ms;
  int32_t purge_s;
};
// nullptr nếu hợp lệ, ngược lại là lý do (giống shared/contract.js).
const char* validateConfig(const ZoneConfig& c);

// ---------------------------------------------------------------------------
// Cảnh báo phát sinh trong một bước
// ---------------------------------------------------------------------------
struct Alert {
  const char* type = nullptr;
  const char* severity = nullptr;
  bool hasValue = false;
  float value = 0;
  const char* valueStr = nullptr;  // "mq2" / "dht"
  bool hasThreshold = false;
  float threshold = 0;
  const char* prev = nullptr;
};

struct Alerts {
  static constexpr int CAP = 4;
  Alert items[CAP];
  int n = 0;
  void add(const Alert& a) {
    if (n < CAP) items[n++] = a;
  }
  void clear() { n = 0; }
};

// ---------------------------------------------------------------------------
// Một khu đo
// ---------------------------------------------------------------------------
enum class Level { Warmup, Normal, Warn, Alarm, Fault };
enum class Mq2 { Ok, Warmup, Error };
enum class FanReason { Alarm, Purge, Manual, Fault, Auto };

const char* levelName(Level l);
const char* mq2Name(Mq2 m);
const char* fanReasonName(FanReason r);

struct FanDecision {
  bool on;
  FanReason reason;
};

struct ConfigResult {
  bool ok;
  bool changed;
  const char* reason;
};

class ZoneLogic {
 public:
  ZoneLogic(const ZoneConfig& cfg, uint32_t warmupMs, uint32_t now);

  void onGasSample(int raw, uint32_t now, Alerts& out);
  void onDht(float t, float h, uint32_t now, Alerts& out);  // NaN khi đọc lỗi
  void tick(uint32_t now);

  FanDecision fan(uint32_t now) const;
  Result commandFan(bool on, const Duration& d, uint32_t now);
  Result commandMode(bool autoMode);
  ConfigResult applyConfig(const ZoneConfig& c);

  bool manual(uint32_t now) const;
  int32_t overrideSeconds(uint32_t now) const;
  // Cho người vào được không (SPEC 6.7b): không báo động, không đang thông gió sau báo động,
  // MQ-2 đã làm nóng xong và không lỗi.
  bool entrySafe(uint32_t now) const;

  Level level() const { return level_; }
  Mq2 mq2() const { return mq2_; }
  bool dhtOk() const { return dhtOk_; }
  bool tempHigh() const { return tempHigh_; }
  bool humidHigh() const { return humidHigh_; }
  int gas() const { return gas_; }
  float t() const { return t_; }
  float h() const { return h_; }
  const ZoneConfig& config() const { return cfg_; }

 private:
  void setLevel(Level next, uint32_t now, Alerts& out, bool gasAlert);

  ZoneConfig cfg_;
  uint32_t warmupMs_;
  Level level_ = Level::Warmup;
  Mq2 mq2_ = Mq2::Warmup;
  uint32_t warmupUntil_;
  int window_[MA_SAMPLES] = {0};
  int windowCount_ = 0;
  int windowIdx_ = 0;
  int gas_ = -1;
  int warnCount_ = 0;
  int alarmCount_ = 0;
  bool belowActive_ = false;
  uint32_t belowSince_ = 0;
  bool lowActive_ = false;
  uint32_t lowSince_ = 0;
  bool recoverActive_ = false;
  uint32_t recoverSince_ = 0;
  bool purgeActive_ = false;
  uint32_t purgeUntil_ = 0;
  bool overrideActive_ = false;
  bool overrideOn_ = false;
  uint32_t overrideUntil_ = 0;
  float t_ = NAN;
  float h_ = NAN;
  bool dhtOk_ = true;
  int dhtFails_ = 0;
  bool tempHigh_ = false;
  bool humidHigh_ = false;
};

// ---------------------------------------------------------------------------
// Bộ phân xử còi dùng chung (SPEC 6.6)
// ---------------------------------------------------------------------------
enum class BuzzerReason { None, Alarm, Gate, Test };
const char* buzzerReasonName(BuzzerReason r);  // nullptr khi None

class BuzzerArbiter {
 public:
  static constexpr int MAX_ZONES = 4;
  // alarm[i] = khu i đang ALARM.
  void updateAlarms(const bool* alarm, int count);
  Result commandSilence(const Duration& d, uint32_t now);
  Result commandTest(const Duration& d, uint32_t now);
  void gateDenied(uint32_t now);
  BuzzerReason reason(uint32_t now) const;
  bool pin(uint32_t now) const;
  int32_t silencedSeconds(uint32_t now) const;
  bool alarmAny() const;
  bool zoneInAlarm(int i) const { return alarm_[i]; }

 private:
  bool alarm_[MAX_ZONES] = {false};
  int count_ = 0;
  bool silenced_ = false;
  uint32_t silencedUntil_ = 0;
  bool gateActive_ = false;
  uint32_t gateStart_ = 0;
  bool testActive_ = false;
  uint32_t testStart_ = 0;
  uint32_t testUntil_ = 0;
};

// ---------------------------------------------------------------------------
// Máy trạng thái cổng (SPEC 6.7)
// ---------------------------------------------------------------------------
enum class GateState { Idle, Checking, Granted, Denied };
enum class GateLed { Off, Green, Red, RedBlink };
const char* gateStateName(GateState s);
const char* gateLedName(GateLed l);

constexpr int EVENT_ID_LEN = 24;

struct GateEvent {
  enum Kind { None, Capture, Result } kind = None;
  char eventId[EVENT_ID_LEN] = {0};
  const char* source = nullptr;
  const char* result = nullptr;  // granted | denied
  const char* reason = nullptr;  // ppe_ok | no_ppe | timeout | cam_error | zone_unsafe
  uint32_t latencyMs = 0;
  uint8_t unsafeMask = 0;        // bit i = khu i chưa an toàn (khi reason = zone_unsafe)
};

struct GateRequestResult {
  bool ok;
  const char* reason;
  GateEvent event;
};

class GateLogic {
 public:
  bool camOnline = false;
  uint8_t unsafeMask = 0;  // cập nhật mỗi vòng lặp từ ZoneLogic::entrySafe

  // source phải là chuỗi tồn tại suốt chương trình ("button", "dashboard", "telegram").
  GateRequestResult request(const char* source, const char* eventId, uint32_t now);
  // error = nullptr khi không có lỗi.
  GateEvent onVision(const char* eventId, bool ppe, const char* error, uint32_t now);
  GateEvent tick(uint32_t now);
  Result commandLed(const char* value, const Duration& d, uint32_t now);
  Result commandDoor(const char* value, const Duration& d, uint32_t now);  // thử cửa: open | close

  GateState state() const { return state_; }
  const char* eventId() const { return state_ == GateState::Idle ? nullptr : eventId_; }
  GateLed led(uint32_t now) const;
  bool redPin(uint32_t now) const;
  bool greenPin(uint32_t now) const;
  bool doorOpen(uint32_t now) const;

 private:
  GateEvent finish(const char* result, const char* reason, uint32_t now);

  GateState state_ = GateState::Idle;
  char eventId_[EVENT_ID_LEN] = {0};
  const char* source_ = nullptr;
  uint32_t startedAt_ = 0;
  uint32_t until_ = 0;
  bool manualActive_ = false;
  GateLed manualColor_ = GateLed::Off;
  uint32_t manualUntil_ = 0;
  bool doorTest_ = false;
  uint32_t doorTestUntil_ = 0;
};

// ---------------------------------------------------------------------------
// Cảm biến chuyển động ở cổng (SPEC 6.7a)
// ---------------------------------------------------------------------------
enum class PirStatus { Off, Warmup, On };
const char* pirStatusName(PirStatus s);

class MotionTrigger {
 public:
  MotionTrigger(bool enabled, uint32_t warmupMs, uint32_t now);

  // Gọi mỗi vòng lặp với mức chân PIR và việc cổng đang rảnh.
  // Trả true khi phải yêu cầu kiểm tra cổng (source "pir").
  bool update(bool raw, bool gateIdle, uint32_t now);
  Result command(const char* value);  // "on" | "off"

  bool enabled() const { return enabled_; }
  bool motion() const { return motion_; }
  PirStatus status(uint32_t now) const;

 private:
  bool enabled_;
  uint32_t warmupUntil_;
  bool raw_ = false;
  uint32_t rawSince_ = 0;
  bool armed_ = false;  // đã thấy mức thấp sau làm nóng
  bool motion_ = false;
  bool wasIdle_ = true;
  bool cooldown_ = false;
  uint32_t cooldownUntil_ = 0;
};

}  // namespace hz
