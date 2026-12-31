// node01: 2 khu đo + cổng (SPEC mục 6).
// loop() chạy trên core 1: đọc cảm biến → máy trạng thái → ghi GPIO → xử lý bản tin.
// Mạng chạy riêng trên core 0 (net.cpp), nên mất mạng không làm chậm phản ứng an toàn.
#include <Arduino.h>
#include <ArduinoJson.h>
#include <WiFi.h>
#include <esp_task_wdt.h>

#include "config.h"
#include "hw.h"
#include "logic.h"
#include "net.h"
#include "storage.h"

using namespace hz;

constexpr int NUM_ZONES = 2;
static const char* ZONE_IDS[NUM_ZONES] = {"khuA", "khuB"};
static const char* ZONE_NAMES[NUM_ZONES] = {"Khu A", "Khu B"};
static const char* STATE_ZONES[4] = {"khuA", "khuB", "cong", "sys"};

static ZoneLogic* zones[NUM_ZONES];
static BuzzerArbiter buzzer;
static GateLogic gate;
static MotionTrigger* pir;

static uint32_t bootCount = 0;
static uint32_t alertN = 0, gateN = 0;
static uint32_t seq[NUM_ZONES] = {0};
static uint32_t lastTelemetry[NUM_ZONES] = {0};
static uint32_t lastSample = 0, lastDht = 0, lastHeartbeat = 0, lastStateCheck = 0;
static int dhtTurn = 0;
static uint32_t seenGeneration = 0;
static bool wasConnected = false;
static bool rebootPending = false;
static uint32_t rebootAt = 0;
static String lastStateSig[4];
static String rejectedConfig[NUM_ZONES];
static bool lastPins[6] = {false};

// Alert và gate đệm khi mất MQTT (SPEC 6.9): tối đa 20, mất bản cũ nhất.
struct Pending {
  char topic[NET_TOPIC_LEN];
  String payload;  // JSON chưa có "queued"
};
static Pending outboxBuf[20];
static int outboxHead = 0, outboxCount = 0;

// 8 ack gần nhất để trả lại khi lệnh bị giao trùng.
struct AckCache {
  String cmdId;
  String topic;
  String payload;
};
static AckCache acks[8];
static int ackNext = 0;

// ---------------------------------------------------------------------------
// Tiện ích
// ---------------------------------------------------------------------------
static String topicFor(const char* zone, const char* type) {  // [Role 1] Ghép tên topic: hazmat/{khu}/node01/{loại}
  return String("hazmat/") + zone + "/" NODE_ID "/" + type;
}

static const char* resetReason() {  // [Role 1] Đổi mã lý do khởi động lại thành chữ (mất điện, watchdog...)
  switch (esp_reset_reason()) {
    case ESP_RST_POWERON: return "power_on";
    case ESP_RST_SW: return "software";
    case ESP_RST_PANIC: return "panic";
    case ESP_RST_INT_WDT:
    case ESP_RST_TASK_WDT:
    case ESP_RST_WDT: return "watchdog";
    case ESP_RST_BROWNOUT: return "brownout";
    case ESP_RST_DEEPSLEEP: return "deepsleep";
    case ESP_RST_EXT: return "external";
    default: return "unknown";
  }
}

// Hồ sơ mặc định từng khu, giống ZONE_DEFAULT_CONFIG trong shared/contract.js (SPEC 6.8a).
static ZoneConfig defaultConfig(int zone) {  // [Role 1] Ngưỡng mặc định của từng khu khi flash chưa lưu gì
  if (zone == 0)
    return ZoneConfig{0, DEF_A_GAS_WARN, DEF_A_GAS_ALARM, DEF_GAS_HYST, (float)DEF_A_T_MAX, (float)DEF_A_H_MAX,
                      DEF_INTERVAL_MS, DEF_A_PURGE_S};
  return ZoneConfig{0, DEF_B_GAS_WARN, DEF_B_GAS_ALARM, DEF_GAS_HYST, (float)DEF_B_T_MAX, (float)DEF_B_H_MAX,
                    DEF_INTERVAL_MS, DEF_B_PURGE_S};
}

static int zoneIndex(const char* zone) {  // [Role 1] Đổi tên khu thành số: khuA = 0, khuB = 1, không có = -1
  for (int i = 0; i < NUM_ZONES; i++)
    if (strcmp(zone, ZONE_IDS[i]) == 0) return i;
  return -1;
}

static void publishJson(const String& topic, JsonDocument& doc, bool retained, uint8_t qos) {  // [Role 1] Đổi JSON thành chuỗi rồi đưa vào hàng đợi gửi MQTT
  String out;
  serializeJson(doc, out);
  netPublish(topic.c_str(), out.c_str(), retained, qos);
}

// alert/gate: QoS 1, đệm khi mất mạng rồi gửi bù với queued:true.
static void sendReliable(const String& topic, JsonDocument& doc) {  // [Role 1] Gửi bản tin quan trọng (QoS 1); mất mạng thì lưu tạm tối đa 20 bản
  if (netConnected()) {
    doc["queued"] = false;
    String out;
    serializeJson(doc, out);
    if (netPublish(topic.c_str(), out.c_str(), false, 1)) return;
  }
  doc.remove("queued");
  Pending& p = outboxBuf[(outboxHead + outboxCount) % 20];
  if (outboxCount == 20) outboxHead = (outboxHead + 1) % 20;
  else outboxCount++;
  strlcpy(p.topic, topic.c_str(), sizeof(p.topic));
  p.payload = "";
  serializeJson(doc, p.payload);
}

static void flushOutbox() {  // [Role 1] Có mạng lại: gửi bù các bản tin đã lưu tạm
  if (outboxCount) Serial.printf("[node] Gửi bù %d bản tin đã đệm\n", outboxCount);
  while (outboxCount) {
    Pending& p = outboxBuf[outboxHead];
    JsonDocument doc;
    deserializeJson(doc, p.payload);
    doc["queued"] = true;
    String out;
    serializeJson(doc, out);
    if (!netPublish(p.topic, out.c_str(), false, 1)) return;
    outboxHead = (outboxHead + 1) % 20;
    outboxCount--;
  }
}

// ---------------------------------------------------------------------------
// Bản tin gửi đi
// ---------------------------------------------------------------------------
static void sendAlert(const char* zone, const Alert& a, const char* reason = nullptr) {  // [Role 1] Gửi một cảnh báo của khu lên server
  JsonDocument doc;
  char id[40];
  snprintf(id, sizeof(id), NODE_ID "-%lu-%lu", (unsigned long)bootCount, (unsigned long)++alertN);
  doc["alert_id"] = id;
  doc["node"] = NODE_ID;
  doc["zone"] = zone;
  doc["type"] = a.type;
  doc["severity"] = a.severity;
  if (a.valueStr) doc["value"] = a.valueStr;
  else if (a.hasValue) doc["value"] = a.value;
  else doc["value"] = nullptr;
  if (a.hasThreshold) doc["threshold"] = a.threshold;
  else doc["threshold"] = nullptr;
  if (a.prev) doc["prev"] = a.prev;
  if (reason) doc["reason"] = reason;
  doc["uptime_ms"] = millis();
  Serial.printf("[node] Cảnh báo %s: %s\n", zone, a.type);
  sendReliable(topicFor(zone, "alert"), doc);
}

static void buildState(int which, JsonObject d, uint32_t now) {  // [Role 1] Gom trạng thái hiện tại (quạt, mức gas, còi, cổng) vào JSON
  if (which < NUM_ZONES) {
    ZoneLogic& z = *zones[which];
    const FanDecision f = z.fan(now);
    d["zone"] = ZONE_IDS[which];
    d["level"] = levelName(z.level());
    d["fan"] = f.on ? 1 : 0;
    d["fan_reason"] = fanReasonName(f.reason);
    d["mode"] = z.manual(now) ? "MANUAL" : "AUTO";
    d["override_s"] = z.overrideSeconds(now);
    d["temp_high"] = z.tempHigh();
    d["humid_high"] = z.humidHigh();
    d["dht"] = z.dhtOk() ? "ok" : "error";
    d["mq2"] = mq2Name(z.mq2());
    d["cfg_ver"] = z.config().cfg_ver;
  } else if (which == 2) {
    d["gate"] = gateStateName(gate.state());
    if (gate.eventId()) d["event_id"] = gate.eventId();
    else d["event_id"] = nullptr;
    d["led"] = gateLedName(gate.led(now));
    d["cam"] = gate.camOnline ? "online" : "offline";
    d["door"] = gate.doorOpen(now) ? "open" : "closed";
    d["safe"] = gate.unsafeMask == 0;
    JsonArray unsafe = d["unsafe_zones"].to<JsonArray>();
    for (int i = 0; i < NUM_ZONES; i++)
      if (gate.unsafeMask & (1 << i)) unsafe.add(ZONE_IDS[i]);
    d["pir"] = pirStatusName(pir->status(now));
    d["motion"] = pir->motion() ? 1 : 0;
  } else {
    const char* reason = buzzerReasonName(buzzer.reason(now));
    d["buzzer"] = reason ? 1 : 0;
    if (reason) d["buzzer_reason"] = reason;
    else d["buzzer_reason"] = nullptr;
    d["silenced_s"] = buzzer.silencedSeconds(now);
    JsonArray arr = d["alarm_zones"].to<JsonArray>();
    for (int i = 0; i < NUM_ZONES; i++)
      if (buzzer.zoneInAlarm(i)) arr.add(ZONE_IDS[i]);
  }
}

// Publish state khi đổi (bỏ qua override_s, silenced_s) hoặc khi force (SPEC 6.9).
static void publishStates(bool force) {  // [Role 1] Gửi trạng thái lên server khi có thay đổi hoặc khi bị yêu cầu
  if (!netConnected()) return;
  const uint32_t now = millis();
  for (int i = 0; i < 4; i++) {
    JsonDocument d;
    buildState(i, d.to<JsonObject>(), now);
    JsonDocument key;
    key.set(d);
    key.remove("override_s");
    key.remove("silenced_s");
    String sig;
    serializeJson(key, sig);
    if (force || sig != lastStateSig[i]) {
      lastStateSig[i] = sig;
      publishJson(topicFor(STATE_ZONES[i], "state"), d, true, 1);
    }
  }
}

static void publishInfo() {  // [Role 1] Gửi thông tin thiết bị: phiên bản, IP, lý do khởi động lại
  JsonDocument d;
  d["fw"] = FW_VERSION;
  d["ip"] = WiFi.localIP().toString();
  d["mac"] = WiFi.macAddress();
  d["boot"] = bootCount;
  d["reset_reason"] = resetReason();
  d["heap"] = ESP.getFreeHeap();
  publishJson("hazmat/sys/" NODE_ID "/info", d, true, 1);
}

static void sendTelemetry(int i) {  // [Role 1] HÀM GỬI SỐ ĐO LÊN SERVER: nhiệt độ, độ ẩm, gas của một khu, qua MQTT
  ZoneLogic& z = *zones[i];
  JsonDocument d;
  d["node"] = NODE_ID;
  d["zone"] = ZONE_IDS[i];
  d["seq"] = ++seq[i];
  d["uptime_ms"] = millis();
  if (z.dhtOk() && !isnan(z.t())) {
    d["t"] = serialized(String(z.t(), 1));
    d["h"] = serialized(String(z.h(), 0));
  } else {
    d["t"] = nullptr;
    d["h"] = nullptr;
  }
  if (z.mq2() == Mq2::Error) d["gas_raw"] = nullptr;
  else d["gas_raw"] = z.gas();
  d["gas_level"] = levelName(z.level());
  d["rssi"] = WiFi.RSSI();
  publishJson(topicFor(ZONE_IDS[i], "telemetry"), d, false, 0);
  Serial.printf("[%s] t=%.1f h=%.0f gas=%d %s quạt=%d\n", ZONE_IDS[i], z.t(), z.h(), z.gas(), levelName(z.level()),
                z.fan(millis()).on);
}

static void handleGateEvent(const GateEvent& e, uint32_t now) {  // [Role 4] Xử lý sự kiện cổng: ra lệnh chụp, hoặc gửi kết quả cho vào / từ chối
  if (e.kind == GateEvent::Capture) {
    JsonDocument d;
    d["event_id"] = e.eventId;
    d["action"] = "capture";
    d["source"] = e.source;
    publishJson("hazmat/cong/cam01/cmd", d, false, 1);
    Serial.printf("[cổng] Đang kiểm tra %s (%s)\n", e.eventId, e.source);
  } else if (e.kind == GateEvent::Result) {
    if (strcmp(e.result, "denied") == 0) buzzer.gateDenied(now);
    JsonDocument d;
    d["event_id"] = e.eventId;
    d["source"] = e.source;
    d["result"] = e.result;
    d["reason"] = e.reason;
    d["latency_ms"] = e.latencyMs;
    if (strcmp(e.reason, "zone_unsafe") == 0) {
      JsonArray zs = d["zones"].to<JsonArray>();
      for (int i = 0; i < NUM_ZONES; i++)
        if (e.unsafeMask & (1 << i)) zs.add(ZONE_IDS[i]);
    }
    Serial.printf("[cổng] %s %s (%s, %lu ms)\n", e.result, e.eventId, e.reason, (unsigned long)e.latencyMs);
    sendReliable("hazmat/cong/" NODE_ID "/gate", d);
  }
}

static void nextEventId(char* out) {  // [Role 4] Tạo mã riêng cho mỗi lượt vào cổng
  snprintf(out, EVENT_ID_LEN, "g-%lu-%lu", (unsigned long)bootCount, (unsigned long)++gateN);
}

// ---------------------------------------------------------------------------
// Bản tin nhận
// ---------------------------------------------------------------------------
static Duration readDuration(JsonDocument& doc) {  // [Role 1] Đọc thời lượng (giây) trong lệnh, ví dụ bật quạt 600 giây
  Duration d;
  JsonVariant v = doc["duration_s"];
  if (v.isNull()) return d;
  d.present = true;
  d.integer = v.is<int>();
  d.value = d.integer ? v.as<int>() : 0;
  return d;
}

static void onCommand(const char* zone, const char* text) {  // [Role 1] HÀM NHẬN LỆNH TỪ SERVER: đọc lệnh, thực hiện, gửi ack
  JsonDocument doc;
  if (deserializeJson(doc, text)) {
    Serial.printf("[node] Bỏ qua lệnh JSON hỏng (%s)\n", zone);
    return;
  }
  const char* cmdId = doc["cmd_id"];
  if (!cmdId) {
    Serial.println("[node] Bỏ qua lệnh thiếu cmd_id");
    return;
  }
  for (const AckCache& a : acks) {
    if (a.cmdId == cmdId) {
      Serial.printf("[node] Lệnh trùng %s: gửi lại ack cũ\n", cmdId);
      netPublish(a.topic.c_str(), a.payload.c_str(), false, 1);
      return;
    }
  }

  const uint32_t now = millis();
  const char* action = doc["action"] | "";
  const char* value = doc["value"] | "";
  const Duration dur = readDuration(doc);
  Result r = failResult("unknown_action");
  char eventId[EVENT_ID_LEN] = {0};
  int stateIdx = 3;

  const int zi = zoneIndex(zone);
  if (zi >= 0) {
    stateIdx = zi;
    if (strcmp(action, "fan") == 0) {
      if (strcmp(value, "on") == 0 || strcmp(value, "off") == 0) r = zones[zi]->commandFan(strcmp(value, "on") == 0, dur, now);
      else r = failResult("bad_value");
    } else if (strcmp(action, "mode") == 0) {
      r = zones[zi]->commandMode(strcmp(value, "AUTO") == 0);
    }
  } else if (strcmp(zone, "sys") == 0) {
    stateIdx = 3;
    if (strcmp(action, "silence") == 0) r = buzzer.commandSilence(dur, now);
    else if (strcmp(action, "buzzer") == 0) r = strcmp(value, "test") == 0 ? buzzer.commandTest(dur, now) : failResult("bad_value");
    else if (strcmp(action, "reboot") == 0) {
      r = okResult();
      rebootPending = true;
      rebootAt = now + 1000;
    }
  } else if (strcmp(zone, "cong") == 0) {
    stateIdx = 2;
    if (strcmp(action, "gate_check") == 0) {
      const char* src = doc["source"] | "";
      const char* source = strcmp(src, "telegram") == 0 ? "telegram" : "dashboard";
      nextEventId(eventId);
      GateRequestResult g = gate.request(source, eventId, now);
      r = g.ok ? okResult() : failResult(g.reason);
      if (g.ok) handleGateEvent(g.event, now);
      else eventId[0] = '\0';
    } else if (strcmp(action, "gate_led") == 0) {
      r = gate.commandLed(value, dur, now);
    } else if (strcmp(action, "door") == 0) {
      r = gate.commandDoor(value, dur, now);
    } else if (strcmp(action, "pir") == 0) {
      r = pir->command(value);
      if (r.ok) storageSavePirEnabled(pir->enabled());
    }
  } else {
    return;  // zone lạ
  }

  JsonDocument ack;
  ack["cmd_id"] = cmdId;
  ack["ok"] = r.ok;
  if (!r.ok) ack["reason"] = r.reason;
  if (eventId[0]) ack["event_id"] = eventId;
  buildState(stateIdx, ack["state"].to<JsonObject>(), now);
  String out;
  serializeJson(ack, out);
  const String topic = topicFor(zone, "ack");
  netPublish(topic.c_str(), out.c_str(), false, 1);
  acks[ackNext] = {String(cmdId), topic, out};
  ackNext = (ackNext + 1) % 8;
  Serial.printf("[node] Lệnh %s/%s %s → %s\n", zone, action, value, r.ok ? "OK" : r.reason);
}

// Kiểm tra trường config theo đúng thứ tự shared/contract.js.
static const char* parseConfig(JsonDocument& doc, ZoneConfig& c) {  // [Role 1] Đọc và kiểm tra các trường của cấu hình ngưỡng mới
  static const char* KEYS[] = {"cfg_ver", "gas_warn", "gas_alarm", "gas_hyst", "t_max", "h_max", "interval_ms", "purge_s"};
  for (const char* k : KEYS)
    if (!doc[k].is<float>()) {
      static char reason[32];
      snprintf(reason, sizeof(reason), "missing_%s", k);
      return reason;
    }
  if (!doc["cfg_ver"].is<int>() || doc["cfg_ver"].as<int>() <= 0) return "bad_cfg_ver";
  static const char* INTS[] = {"gas_warn", "gas_alarm", "gas_hyst", "interval_ms", "purge_s"};
  for (const char* k : INTS)
    if (!doc[k].is<int>()) {
      static char reason[40];
      snprintf(reason, sizeof(reason), "not_integer_%s", k);
      return reason;
    }
  c.cfg_ver = doc["cfg_ver"];
  c.gas_warn = doc["gas_warn"];
  c.gas_alarm = doc["gas_alarm"];
  c.gas_hyst = doc["gas_hyst"];
  c.t_max = doc["t_max"];
  c.h_max = doc["h_max"];
  c.interval_ms = doc["interval_ms"];
  c.purge_s = doc["purge_s"];
  return validateConfig(c);
}

static void onConfig(const char* zone, const char* text) {  // [Role 1] Nhận ngưỡng mới từ server: kiểm tra, áp dụng, lưu vào flash
  const int zi = zoneIndex(zone);
  if (zi < 0) return;
  JsonDocument doc;
  ZoneConfig cfg;
  const char* reason = deserializeJson(doc, text) ? "bad_json" : parseConfig(doc, cfg);
  if (!reason) {
    const ConfigResult r = zones[zi]->applyConfig(cfg);
    reason = r.ok ? nullptr : r.reason;
    if (r.ok && r.changed) {
      storageSaveConfig(zi, cfg);
      Serial.printf("[node] %s: áp dụng config v%ld (warn %ld, alarm %ld)\n", ZONE_NAMES[zi], (long)cfg.cfg_ver,
                    (long)cfg.gas_warn, (long)cfg.gas_alarm);
    }
  }
  if (!reason) return;
  // Config là retained: mỗi bản sai chỉ báo một lần.
  if (rejectedConfig[zi] == text) return;
  rejectedConfig[zi] = text;
  Serial.printf("[node] %s: từ chối config (%s)\n", ZONE_NAMES[zi], reason);
  Alert a;
  a.type = "config_rejected";
  a.severity = "warning";
  sendAlert(zone, a, reason);
}

static void onVision(const char* text) {  // [Role 4] Nhận kết quả xử lý ảnh, chuyển cho logic cổng
  JsonDocument doc;
  if (deserializeJson(doc, text)) return;
  const char* eventId = doc["event_id"];
  const char* error = doc["error"].is<const char*>() ? doc["error"].as<const char*>() : nullptr;
  const uint32_t now = millis();
  handleGateEvent(gate.onVision(eventId, doc["ppe"] | false, error, now), now);
}

static void handleMessage(const NetMessage& m) {  // [Role 1] Nhìn topic để chuyển bản tin tới đúng hàm: lệnh, cấu hình hay camera
  // hazmat/{zone}/{node}/{type}
  char buf[NET_TOPIC_LEN];
  strlcpy(buf, m.topic, sizeof(buf));
  char* parts[4] = {nullptr};
  int n = 0;
  for (char* tok = strtok(buf, "/"); tok && n < 4; tok = strtok(nullptr, "/")) parts[n++] = tok;
  if (n != 4) return;
  const char *zone = parts[1], *node = parts[2], *type = parts[3];

  if (strcmp(node, "cam01") == 0) {
    if (strcmp(type, "status") == 0) {
      gate.camOnline = strcmp(m.payload, "online") == 0;
      Serial.printf("[cổng] Camera %s\n", m.payload);
    } else if (strcmp(type, "vision") == 0) {
      onVision(m.payload);
    }
  } else if (strcmp(node, NODE_ID) == 0) {
    if (strcmp(type, "cmd") == 0) onCommand(zone, m.payload);
    else if (strcmp(type, "config") == 0) onConfig(zone, m.payload);
  }
}

// ---------------------------------------------------------------------------
// setup / loop
// ---------------------------------------------------------------------------
void setup() {  // [Role 1] Chạy một lần lúc bật nguồn: chân, cấu hình đã lưu, watchdog, mạng
  hwInit();  // đầu tiên: đưa relay, còi về trạng thái tắt
  Serial.begin(115200);
  delay(100);

  bootCount = storageNextBoot();
  const uint32_t now = millis();
  for (int i = 0; i < NUM_ZONES; i++) {
    ZoneConfig cfg = defaultConfig(i);
    const bool stored = storageLoadConfig(i, cfg);
    zones[i] = new ZoneLogic(cfg, WARMUP_MS, now);
    Serial.printf("[node] %s: config %s v%ld\n", ZONE_NAMES[i], stored ? "NVS" : "mặc định", (long)cfg.cfg_ver);
  }
  pir = new MotionTrigger(storageLoadPirEnabled(), PIR_WARMUP_MS, now);
  Serial.printf("[node] %s fw %s, khởi động lần %lu (%s), làm nóng MQ-2 %d s\n", NODE_ID, FW_VERSION,
                (unsigned long)bootCount, resetReason(), WARMUP_MS / 1000);

#if ESP_IDF_VERSION_MAJOR >= 5
  esp_task_wdt_config_t wdt = {.timeout_ms = 10000, .idle_core_mask = 0, .trigger_panic = true};
  esp_task_wdt_reconfigure(&wdt);
#else
  esp_task_wdt_init(10, true);
#endif
  esp_task_wdt_add(nullptr);

  netBegin();
}

void loop() {  // [Role 1] Vòng lặp chính: đọc cảm biến, quyết định, ghi chân, gửi và nhận bản tin
  esp_task_wdt_reset();
  const uint32_t now = millis();
  static Alerts alerts;

  // 1. Đọc cảm biến
  if (now - lastSample >= SAMPLE_MS) {
    lastSample = now;
    for (int i = 0; i < NUM_ZONES; i++) {
      alerts.clear();
      zones[i]->onGasSample(readGasRaw(i), now, alerts);
      for (int k = 0; k < alerts.n; k++) sendAlert(ZONE_IDS[i], alerts.items[k]);
    }
  }
  // DHT11 mỗi khu 2 s, hai khu lệch nhau 1 s để không chặn loop quá lâu một lần.
  if (now - lastDht >= 1000) {
    lastDht = now;
    float t, h;
    readDht(dhtTurn, t, h);
    alerts.clear();
    zones[dhtTurn]->onDht(t, h, now, alerts);
    for (int k = 0; k < alerts.n; k++) sendAlert(ZONE_IDS[dhtTurn], alerts.items[k]);
    dhtTurn = (dhtTurn + 1) % NUM_ZONES;
  }
  // Liên động cổng (SPEC 6.7b): khu nào chưa an toàn thì không mở cửa.
  uint8_t unsafeMask = 0;
  for (int i = 0; i < NUM_ZONES; i++)
    if (!zones[i]->entrySafe(now)) unsafeMask |= 1 << i;
  gate.unsafeMask = unsafeMask;

  if (buttonPressed(now)) {
    char eventId[EVENT_ID_LEN];
    nextEventId(eventId);
    GateRequestResult g = gate.request("button", eventId, now);
    if (g.ok) handleGateEvent(g.event, now);
    else Serial.println("[cổng] Nút: bỏ qua vì cổng đang bận");
  }
  if (pir->update(readPir(), gate.state() == GateState::Idle, now)) {
    char eventId[EVENT_ID_LEN];
    nextEventId(eventId);
    GateRequestResult g = gate.request("pir", eventId, now);
    if (g.ok) handleGateEvent(g.event, now);
  }

  // 2. Máy trạng thái
  bool alarm[NUM_ZONES];
  for (int i = 0; i < NUM_ZONES; i++) {
    zones[i]->tick(now);
    alarm[i] = zones[i]->level() == Level::Alarm;
  }
  buzzer.updateAlarms(alarm, NUM_ZONES);
  handleGateEvent(gate.tick(now), now);

  // 3. Ghi GPIO
  bool pins[6];
  for (int i = 0; i < NUM_ZONES; i++) pins[i] = zones[i]->fan(now).on;
  pins[2] = buzzer.pin(now);
  pins[3] = gate.redPin(now);
  pins[4] = gate.greenPin(now);
  pins[5] = gate.doorOpen(now);
  for (int i = 0; i < NUM_ZONES; i++) writeFan(i, pins[i]);
  writeBuzzer(pins[2]);
  writeLeds(pins[3], pins[4]);
  writeDoor(pins[5]);
  if (pins[5] != lastPins[5]) Serial.printf("[gpio] Cửa: %s\n", pins[5] ? "MỞ" : "đóng");
  lastPins[5] = pins[5];
  for (int i = 0; i < NUM_ZONES; i++) {
    if (pins[i] != lastPins[i]) Serial.printf("[gpio] Quạt %s: %s\n", ZONE_NAMES[i], pins[i] ? "BẬT" : "tắt");
    lastPins[i] = pins[i];
  }

  // 4. Mạng
  const bool connected = netConnected();
  if (!connected && wasConnected) gate.camOnline = false;  // không gửi được lệnh chụp
  wasConnected = connected;
  if (connected && netGeneration() != seenGeneration) {
    seenGeneration = netGeneration();
    publishInfo();
    publishStates(true);
    flushOutbox();
  }
  NetMessage msg;
  while (netReceive(msg)) handleMessage(msg);
  if (connected) {
    for (int i = 0; i < NUM_ZONES; i++) {
      if (now - lastTelemetry[i] >= (uint32_t)zones[i]->config().interval_ms) {
        lastTelemetry[i] = now;
        sendTelemetry(i);
      }
    }
    // So state mỗi 100 ms (đủ nhanh cho dashboard, không tốn CPU mỗi vòng lặp).
    if (now - lastStateCheck >= 100) {
      lastStateCheck = now;
      const bool heartbeat = now - lastHeartbeat >= 60000;
      if (heartbeat) lastHeartbeat = now;
      publishStates(heartbeat);
    }
  }

  if (rebootPending && reached(now, rebootAt)) {
    Serial.println("[node] Khởi động lại theo lệnh");
    Serial.flush();
    ESP.restart();
  }
  delay(2);
}
