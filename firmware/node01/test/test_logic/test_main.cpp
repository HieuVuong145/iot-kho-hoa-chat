// Kiểm thử lib/logic trên máy tính: pio test -e native
// Cùng kịch bản với tools/sim/logic.test.js để hai bản logic không lệch nhau.
#include <math.h>
#include <string.h>
#include <unity.h>

#include "logic.h"

using namespace hz;

static const ZoneConfig CFG{1, 1200, 1800, 150, 40.0f, 70.0f, 2000, 30};
static Alerts alerts;

static Duration dur(int32_t v) {
  Duration d;
  d.present = true;
  d.value = v;
  return d;
}
static const Duration NO_DUR;

// Khu đã hết làm nóng, đang NORMAL; trả thời điểm hiện tại.
static uint32_t readyZone(ZoneLogic& z) {
  uint32_t now = 0;
  for (; now <= 1000; now += SAMPLE_MS) {
    alerts.clear();
    z.onGasSample(600, now, alerts);
  }
  TEST_ASSERT_EQUAL(Level::Normal, z.level());
  return now;
}

// n mẫu cùng giá trị; gom alert vào `all`.
static uint32_t feed(ZoneLogic& z, int raw, int n, uint32_t now, Alerts* all = nullptr) {
  for (int i = 0; i < n; i++) {
    now += SAMPLE_MS;
    alerts.clear();
    z.onGasSample(raw, now, alerts);
    if (all)
      for (int k = 0; k < alerts.n; k++) all->add(alerts.items[k]);
  }
  return now;
}

static bool hasType(const Alerts& a, const char* type, const char* prev = nullptr) {
  for (int i = 0; i < a.n; i++) {
    if (strcmp(a.items[i].type, type) == 0 && (!prev || (a.items[i].prev && strcmp(a.items[i].prev, prev) == 0))) return true;
  }
  return false;
}

void setUp() { alerts.clear(); }
void tearDown() {}

void test_warmup_ignores_gas() {
  ZoneLogic z(CFG, 1000, 0);
  Alerts all;
  feed(z, 3000, 5, 0, &all);
  TEST_ASSERT_EQUAL(Level::Warmup, z.level());
  TEST_ASSERT_EQUAL(0, all.n);
  TEST_ASSERT_FALSE(z.fan(500).on);
}

void test_alarm_after_two_samples() {
  ZoneLogic z(CFG, 1000, 0);
  uint32_t now = readyZone(z);
  Alerts all;
  uint32_t t = feed(z, 4000, 3, now, &all);
  TEST_ASSERT_EQUAL(Level::Alarm, z.level());
  TEST_ASSERT_TRUE(t - now <= 500);
  TEST_ASSERT_TRUE(hasType(all, "gas_alarm"));
  FanDecision f = z.fan(t);
  TEST_ASSERT_TRUE(f.on);
  TEST_ASSERT_EQUAL(FanReason::Alarm, f.reason);
}

void test_warn_needs_five_samples() {
  ZoneLogic z(CFG, 1000, 0);
  uint32_t now = readyZone(z);
  now = feed(z, 1500, 4, now);
  now = feed(z, 600, 10, now);
  TEST_ASSERT_EQUAL(Level::Normal, z.level());
  Alerts all;
  feed(z, 1500, 10, now, &all);
  TEST_ASSERT_EQUAL(Level::Warn, z.level());
  TEST_ASSERT_TRUE(hasType(all, "gas_warn", "normal"));
}

void test_hysteresis_and_purge() {
  ZoneLogic z(CFG, 1000, 0);
  uint32_t now = readyZone(z);
  now = feed(z, 4000, 10, now);
  TEST_ASSERT_EQUAL(Level::Alarm, z.level());
  now = feed(z, 1700, 50, now);
  TEST_ASSERT_EQUAL(Level::Alarm, z.level());
  now = feed(z, 1000, 25, now);
  TEST_ASSERT_EQUAL(Level::Alarm, z.level());
  Alerts all;
  now = feed(z, 1000, 15, now, &all);
  TEST_ASSERT_EQUAL(Level::Warn, z.level());
  TEST_ASSERT_TRUE(hasType(all, "gas_warn", "alarm"));
  all.clear();
  now = feed(z, 1000, 35, now, &all);
  TEST_ASSERT_EQUAL(Level::Normal, z.level());
  TEST_ASSERT_TRUE(hasType(all, "gas_clear"));
  TEST_ASSERT_EQUAL(FanReason::Purge, z.fan(now).reason);
  z.tick(now + 30000);
  TEST_ASSERT_FALSE(z.fan(now + 30000).on);
}

void test_fan_off_rejected_and_override_expiry() {
  ZoneLogic z(CFG, 1000, 0);
  uint32_t now = readyZone(z);
  now = feed(z, 4000, 10, now);
  TEST_ASSERT_EQUAL_STRING("alarm_active", z.commandFan(false, NO_DUR, now).reason);
  TEST_ASSERT_TRUE(z.commandFan(true, dur(60), now).ok);
  now = feed(z, 600, 80, now);
  TEST_ASSERT_EQUAL(Level::Normal, z.level());
  TEST_ASSERT_EQUAL_STRING("purge_active", z.commandFan(false, dur(60), now).reason);
  uint32_t after = now + 31000;
  z.tick(after);
  TEST_ASSERT_TRUE(z.manual(after));
  TEST_ASSERT_EQUAL(FanReason::Manual, z.fan(after).reason);
  TEST_ASSERT_TRUE(z.fan(after).on);
  z.tick(now + 61000);
  TEST_ASSERT_FALSE(z.manual(now + 61000));
}

void test_override_validation_and_auto() {
  ZoneLogic z(CFG, 1000, 0);
  uint32_t now = readyZone(z);
  TEST_ASSERT_EQUAL_STRING("bad_value", z.commandFan(true, dur(5), now).reason);
  Duration frac = dur(60);
  frac.integer = false;
  TEST_ASSERT_EQUAL_STRING("bad_value", z.commandFan(true, frac, now).reason);
  TEST_ASSERT_TRUE(z.commandFan(true, NO_DUR, now).ok);
  TEST_ASSERT_EQUAL(600, z.overrideSeconds(now));
  z.commandMode(true);
  TEST_ASSERT_FALSE(z.manual(now));
  TEST_ASSERT_FALSE(z.fan(now).on);
}

void test_mq2_fault_and_recovery() {
  ZoneLogic z(CFG, 1000, 0);
  uint32_t now = readyZone(z);
  now = feed(z, 0, 45, now);
  TEST_ASSERT_EQUAL(Level::Normal, z.level());
  Alerts all;
  now = feed(z, 0, 20, now, &all);
  TEST_ASSERT_EQUAL(Level::Fault, z.level());
  TEST_ASSERT_EQUAL(Mq2::Error, z.mq2());
  TEST_ASSERT_TRUE(hasType(all, "sensor_error"));
  TEST_ASSERT_EQUAL(FanReason::Fault, z.fan(now).reason);
  all.clear();
  now = feed(z, 600, 60, now, &all);
  TEST_ASSERT_EQUAL(Level::Warmup, z.level());
  TEST_ASSERT_TRUE(hasType(all, "sensor_ok"));
}

void test_mq2_clean_air_low_raw_is_not_fault() {
  // Không khí sạch qua cầu chia áp có khi chỉ đọc 50–60: không được báo tuột dây (lỗi gặp 16/12)
  ZoneLogic z(CFG, 1000, 0);
  uint32_t now = readyZone(z);
  Alerts all;
  now = feed(z, 47, 100, now, &all);
  TEST_ASSERT_EQUAL(Level::Normal, z.level());
  TEST_ASSERT_FALSE(hasType(all, "sensor_error"));
}

void test_dht_errors_and_temperature() {
  ZoneLogic z(CFG, 1000, 0);
  uint32_t now = readyZone(z);
  for (int i = 0; i < 4; i++) {
    alerts.clear();
    z.onDht(NAN, NAN, now, alerts);
    TEST_ASSERT_EQUAL(0, alerts.n);
  }
  alerts.clear();
  z.onDht(NAN, NAN, now, alerts);
  TEST_ASSERT_EQUAL_STRING("sensor_error", alerts.items[0].type);
  TEST_ASSERT_FALSE(z.dhtOk());
  alerts.clear();
  z.onDht(30, 60, now, alerts);
  TEST_ASSERT_EQUAL_STRING("sensor_ok", alerts.items[0].type);
  alerts.clear();
  z.onDht(41, 60, now, alerts);
  TEST_ASSERT_EQUAL_STRING("temp_high", alerts.items[0].type);
  TEST_ASSERT_TRUE(z.fan(now).on);
  alerts.clear();
  z.onDht(39.5f, 60, now, alerts);
  TEST_ASSERT_EQUAL(0, alerts.n);
  z.onDht(38.9f, 60, now, alerts);
  TEST_ASSERT_EQUAL_STRING("temp_clear", alerts.items[0].type);
}

void test_humidity_threshold() {
  ZoneLogic z(CFG, 1000, 0);
  uint32_t now = readyZone(z);
  alerts.clear();
  z.onDht(30, 70, now, alerts);
  TEST_ASSERT_EQUAL(0, alerts.n);
  z.onDht(30, 75, now, alerts);
  TEST_ASSERT_EQUAL_STRING("humid_high", alerts.items[0].type);
  TEST_ASSERT_TRUE(z.humidHigh());
  TEST_ASSERT_TRUE(z.fan(now).on);
  alerts.clear();
  z.onDht(30, 68, now, alerts);
  TEST_ASSERT_EQUAL(0, alerts.n);
  z.onDht(30, 66.5f, now, alerts);
  TEST_ASSERT_EQUAL_STRING("humid_clear", alerts.items[0].type);
  TEST_ASSERT_FALSE(z.fan(now).on);
  ZoneConfig off = CFG;
  off.cfg_ver = 2;
  off.h_max = 0;
  TEST_ASSERT_TRUE(z.applyConfig(off).changed);
  alerts.clear();
  z.onDht(30, 99, now, alerts);
  TEST_ASSERT_EQUAL(0, alerts.n);
  ZoneConfig bad = CFG;
  bad.cfg_ver = 3;
  bad.h_max = 10;
  TEST_ASSERT_EQUAL_STRING("bad_h_max", z.applyConfig(bad).reason);
}

void test_config_validation() {
  ZoneLogic z(CFG, 1000, 0);
  ZoneConfig bad = CFG;
  bad.cfg_ver = 2;
  bad.gas_warn = 2000;
  TEST_ASSERT_EQUAL_STRING("warn_not_below_alarm", z.applyConfig(bad).reason);
  ConfigResult same = z.applyConfig(CFG);
  TEST_ASSERT_TRUE(same.ok);
  TEST_ASSERT_FALSE(same.changed);
  ZoneConfig next = CFG;
  next.cfg_ver = 2;
  next.gas_alarm = 2500;
  TEST_ASSERT_TRUE(z.applyConfig(next).changed);
  TEST_ASSERT_EQUAL(2500, z.config().gas_alarm);
}

void test_buzzer_silence_rearm() {
  BuzzerArbiter b;
  bool none[2] = {false, false}, a[2] = {true, false}, ab[2] = {true, true};
  b.updateAlarms(none, 2);
  TEST_ASSERT_EQUAL_STRING("no_alarm", b.commandSilence(NO_DUR, 0).reason);
  b.updateAlarms(a, 2);
  TEST_ASSERT_EQUAL(BuzzerReason::Alarm, b.reason(0));
  TEST_ASSERT_TRUE(b.commandSilence(dur(60), 0).ok);
  TEST_ASSERT_EQUAL(BuzzerReason::None, b.reason(1000));
  TEST_ASSERT_EQUAL(59, b.silencedSeconds(1000));
  b.updateAlarms(a, 2);
  TEST_ASSERT_EQUAL(BuzzerReason::None, b.reason(2000));
  b.updateAlarms(ab, 2);
  TEST_ASSERT_EQUAL(BuzzerReason::Alarm, b.reason(3000));
  b.updateAlarms(none, 2);
  TEST_ASSERT_EQUAL(BuzzerReason::None, b.reason(4000));
}

void test_buzzer_gate_pattern() {
  BuzzerArbiter b;
  b.gateDenied(0);
  const uint32_t t[] = {0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1500};
  const bool expect[] = {1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0};
  for (int i = 0; i < 12; i++) TEST_ASSERT_EQUAL(expect[i], b.pin(t[i]));
  bool a[1] = {true};
  b.updateAlarms(a, 1);
  TEST_ASSERT_EQUAL(BuzzerReason::Alarm, b.reason(100));
}

void test_gate_flows() {
  GateLogic g;
  g.camOnline = true;
  GateRequestResult r = g.request("button", "g-1-1", 0);
  TEST_ASSERT_EQUAL(GateEvent::Capture, r.event.kind);
  TEST_ASSERT_EQUAL(GateLed::RedBlink, g.led(0));
  TEST_ASSERT_EQUAL_STRING("gate_busy", g.request("dashboard", "g-1-2", 100).reason);
  TEST_ASSERT_EQUAL(GateEvent::None, g.onVision("khac", true, nullptr, 200).kind);
  GateEvent e = g.onVision("g-1-1", true, nullptr, 800);
  TEST_ASSERT_EQUAL_STRING("granted", e.result);
  TEST_ASSERT_EQUAL_STRING("ppe_ok", e.reason);
  TEST_ASSERT_EQUAL(800, e.latencyMs);
  TEST_ASSERT_EQUAL(GateLed::Green, g.led(900));
  g.tick(5800);
  TEST_ASSERT_EQUAL(GateState::Idle, g.state());

  g.request("telegram", "g-1-3", 10000);
  TEST_ASSERT_EQUAL_STRING("no_ppe", g.onVision("g-1-3", false, nullptr, 10500).reason);
  g.tick(15500);

  g.request("button", "g-1-4", 20000);
  TEST_ASSERT_EQUAL(GateEvent::None, g.tick(24900).kind);
  TEST_ASSERT_EQUAL_STRING("timeout", g.tick(25000).reason);
  g.tick(30000);

  g.request("button", "g-1-5", 40000);
  TEST_ASSERT_EQUAL_STRING("cam_error", g.onVision("g-1-5", false, "cam_unreachable", 41000).reason);
  g.tick(46000);

  g.camOnline = false;
  r = g.request("button", "g-1-6", 50000);
  TEST_ASSERT_TRUE(r.ok);
  TEST_ASSERT_EQUAL_STRING("cam_error", r.event.reason);
  TEST_ASSERT_EQUAL(GateState::Denied, g.state());
}

void test_gate_led_only_when_idle() {
  GateLogic g;
  g.camOnline = true;
  TEST_ASSERT_TRUE(g.commandLed("green", dur(2), 0).ok);
  TEST_ASSERT_EQUAL(GateLed::Green, g.led(1000));
  g.tick(2000);
  TEST_ASSERT_EQUAL(GateLed::Off, g.led(2000));
  g.request("button", "g-1-1", 3000);
  TEST_ASSERT_EQUAL_STRING("gate_busy", g.commandLed("red", dur(2), 3100).reason);
}

void test_millis_wraparound() {
  // Ghi đè tay đặt ngay trước khi millis() quay vòng vẫn hết hạn đúng.
  ZoneLogic z(CFG, 0, 0xFFFFF000u);
  const uint32_t now = 0xFFFFF000u;
  TEST_ASSERT_TRUE(z.commandFan(true, dur(30), now).ok);
  TEST_ASSERT_TRUE(z.manual(now + 29000));
  TEST_ASSERT_FALSE(z.manual(now + 30000));
}

// Chạy PIR từ t0 đến t1 (bước 50 ms) với mức raw cố định; trả số lần kích.
static int runPir(MotionTrigger& m, bool raw, bool idle, uint32_t t0, uint32_t t1) {
  int n = 0;
  for (uint32_t t = t0; t < t1; t += 50) n += m.update(raw, idle, t) ? 1 : 0;
  return n;
}

void test_pir_warmup_confirm_and_edge() {
  MotionTrigger m(true, 1000, 0);
  // Đang làm nóng: chân cao cũng không kích, rồi hết làm nóng mà chân vẫn cao: chưa kích.
  TEST_ASSERT_EQUAL(0, runPir(m, true, true, 0, 2000));
  TEST_ASSERT_EQUAL_STRING("on", pirStatusName(m.status(2000)));
  TEST_ASSERT_FALSE(m.motion());
  TEST_ASSERT_EQUAL(0, runPir(m, false, true, 2000, 2500));
  // Xung ngắn 200 ms (nhiễu) không tính.
  TEST_ASSERT_EQUAL(0, runPir(m, true, true, 2500, 2700));
  TEST_ASSERT_EQUAL(0, runPir(m, false, true, 2700, 3000));
  // Cao liên tục ≥ 300 ms: kích đúng 1 lần dù vẫn cao.
  TEST_ASSERT_EQUAL(1, runPir(m, true, true, 3000, 6000));
  TEST_ASSERT_TRUE(m.motion());
  TEST_ASSERT_EQUAL(0, runPir(m, false, true, 6000, 6500));
  TEST_ASSERT_FALSE(m.motion());
  TEST_ASSERT_EQUAL(1, runPir(m, true, true, 6500, 7500));
}

void test_pir_busy_cooldown_and_disable() {
  MotionTrigger m(true, 0, 0);
  runPir(m, false, true, 0, 200);
  // Cổng đang bận: bỏ cạnh này.
  TEST_ASSERT_EQUAL(0, runPir(m, true, false, 200, 1000));
  // Cổng về IDLE lúc 1000 → nghỉ tới 6000; người mới tới lúc 2000 không kích.
  TEST_ASSERT_EQUAL(0, runPir(m, false, true, 1000, 2000));
  TEST_ASSERT_EQUAL(0, runPir(m, true, true, 2000, 3000));
  TEST_ASSERT_EQUAL(0, runPir(m, false, true, 3000, 6000));
  TEST_ASSERT_EQUAL(1, runPir(m, true, true, 6000, 7000));
  // Tắt PIR: vẫn báo motion nhưng không kích.
  TEST_ASSERT_TRUE(m.command("off").ok);
  TEST_ASSERT_FALSE(m.command("maybe").ok);
  TEST_ASSERT_EQUAL_STRING("off", pirStatusName(m.status(7000)));
  runPir(m, false, true, 7000, 7500);
  TEST_ASSERT_EQUAL(0, runPir(m, true, true, 7500, 8500));
  TEST_ASSERT_TRUE(m.motion());
}

void test_entry_safe_follows_alarm_and_purge() {
  ZoneLogic z(CFG, 1000, 0);
  TEST_ASSERT_FALSE(z.entrySafe(0));  // MQ-2 đang làm nóng
  uint32_t now = readyZone(z);
  TEST_ASSERT_TRUE(z.entrySafe(now));
  for (int i = 0; i < 10; i++, now += SAMPLE_MS) {
    alerts.clear();
    z.onGasSample(2500, now, alerts);
  }
  TEST_ASSERT_EQUAL(Level::Alarm, z.level());
  TEST_ASSERT_FALSE(z.entrySafe(now));
  // Hết gas: rời ALARM nhưng còn thông gió purge_s = 30 s thì vẫn chưa an toàn.
  while (z.level() == Level::Alarm) {
    alerts.clear();
    z.onGasSample(600, now, alerts);
    z.tick(now);
    now += SAMPLE_MS;
  }
  const uint32_t left = now;
  TEST_ASSERT_FALSE(z.entrySafe(left));
  for (; now < left + 30000; now += SAMPLE_MS) {
    alerts.clear();
    z.onGasSample(600, now, alerts);
    z.tick(now);
  }
  TEST_ASSERT_TRUE(z.entrySafe(now));
}

void test_gate_interlock_and_door() {
  GateLogic g;
  g.camOnline = true;
  // Kho chưa an toàn: từ chối ngay, không chụp.
  g.unsafeMask = 0b01;
  GateRequestResult r = g.request("pir", "g-1-1", 0);
  TEST_ASSERT_TRUE(r.ok);
  TEST_ASSERT_EQUAL(GateEvent::Result, r.event.kind);
  TEST_ASSERT_EQUAL_STRING("zone_unsafe", r.event.reason);
  TEST_ASSERT_EQUAL(0b01, r.event.unsafeMask);
  TEST_ASSERT_FALSE(g.doorOpen(100));
  g.tick(5000);
  // An toàn lúc bắt đầu, gas tăng trong lúc chụp: vẫn từ chối dù có phản quang.
  g.unsafeMask = 0;
  g.request("pir", "g-1-2", 10000);
  g.unsafeMask = 0b10;
  GateEvent e = g.onVision("g-1-2", true, nullptr, 10600);
  TEST_ASSERT_EQUAL_STRING("zone_unsafe", e.reason);
  TEST_ASSERT_EQUAL(0b10, e.unsafeMask);
  g.tick(15600);
  // Không phản quang: báo no_ppe, dù kho trở lại chưa an toàn ngay sau lúc bắt đầu.
  g.unsafeMask = 0;
  g.request("pir", "g-1-3", 20000);
  g.unsafeMask = 0b01;
  TEST_ASSERT_EQUAL_STRING("no_ppe", g.onVision("g-1-3", false, nullptr, 20500).reason);
  g.tick(25500);
  // An toàn + có phản quang: cửa mở 5 s rồi đóng.
  g.unsafeMask = 0;
  g.request("button", "g-1-4", 30000);
  TEST_ASSERT_EQUAL_STRING("granted", g.onVision("g-1-4", true, nullptr, 30500).result);
  TEST_ASSERT_TRUE(g.doorOpen(30600));
  g.tick(35500);
  TEST_ASSERT_FALSE(g.doorOpen(35500));
  // Thử cửa: chỉ khi rảnh và an toàn.
  g.unsafeMask = 0b01;
  TEST_ASSERT_EQUAL_STRING("zone_unsafe", g.commandDoor("open", NO_DUR, 40000).reason);
  g.unsafeMask = 0;
  TEST_ASSERT_EQUAL_STRING("bad_value", g.commandDoor("open", dur(11), 40000).reason);
  TEST_ASSERT_TRUE(g.commandDoor("open", dur(2), 40000).ok);
  TEST_ASSERT_TRUE(g.doorOpen(41000));
  TEST_ASSERT_EQUAL(GateLed::Green, g.led(41000));  // không có servo thì đèn xanh báo mở khóa
  g.tick(42000);
  TEST_ASSERT_EQUAL(GateLed::Off, g.led(42000));
  TEST_ASSERT_FALSE(g.doorOpen(42000));
  TEST_ASSERT_TRUE(g.commandDoor("open", NO_DUR, 43000).ok);
  TEST_ASSERT_TRUE(g.commandDoor("close", NO_DUR, 43500).ok);
  TEST_ASSERT_FALSE(g.doorOpen(43600));
}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_warmup_ignores_gas);
  RUN_TEST(test_alarm_after_two_samples);
  RUN_TEST(test_warn_needs_five_samples);
  RUN_TEST(test_hysteresis_and_purge);
  RUN_TEST(test_fan_off_rejected_and_override_expiry);
  RUN_TEST(test_override_validation_and_auto);
  RUN_TEST(test_mq2_fault_and_recovery);
  RUN_TEST(test_mq2_clean_air_low_raw_is_not_fault);
  RUN_TEST(test_dht_errors_and_temperature);
  RUN_TEST(test_humidity_threshold);
  RUN_TEST(test_config_validation);
  RUN_TEST(test_buzzer_silence_rearm);
  RUN_TEST(test_buzzer_gate_pattern);
  RUN_TEST(test_gate_flows);
  RUN_TEST(test_gate_led_only_when_idle);
  RUN_TEST(test_millis_wraparound);
  RUN_TEST(test_pir_warmup_confirm_and_edge);
  RUN_TEST(test_pir_busy_cooldown_and_disable);
  RUN_TEST(test_entry_safe_follows_alarm_and_purge);
  RUN_TEST(test_gate_interlock_and_door);
  return UNITY_END();
}
