#include "net.h"

#include <ESPmDNS.h>
#include <MQTT.h>
#include <WiFi.h>
#include <WiFiUdp.h>
#include <esp_task_wdt.h>

#include "config.h"

static WiFiClient wifiClient;
static MQTTClient mqtt(1024);
static QueueHandle_t inbox;
static QueueHandle_t outbox;
static volatile bool connectedFlag = false;
static volatile uint32_t generation = 0;

static const char* TOPIC_STATUS = "hazmat/sys/" NODE_ID "/status";

bool netConnected() { return connectedFlag; }  // [Role 1] Đang kết nối MQTT hay không
uint32_t netGeneration() { return generation; }  // [Role 1] Đếm số lần kết nối lại, để biết lúc nào cần gửi bù

bool netPublish(const char* topic, const char* payload, bool retained, uint8_t qos) {  // [Role 1] Đưa bản tin vào hàng đợi gửi, không chờ mạng
  if (!connectedFlag) return false;
  static NetMessage m;  // chỉ gọi từ loop(): dùng biến tĩnh để không tốn stack
  strlcpy(m.topic, topic, sizeof(m.topic));
  if (strlcpy(m.payload, payload, sizeof(m.payload)) >= sizeof(m.payload)) {
    Serial.printf("[net] Bản tin quá dài, bỏ: %s\n", topic);
    return false;
  }
  m.retained = retained;
  m.qos = qos;
  return xQueueSend(outbox, &m, 0) == pdTRUE;
}

bool netReceive(NetMessage& out) { return xQueueReceive(inbox, &out, 0) == pdTRUE; }  // [Role 1] Lấy một bản tin đã nhận ra khỏi hàng đợi

// Gọi trong mqtt.loop() (task mạng): chỉ chép vào hàng đợi, không publish ở đây.
static void onMessage(MQTTClient*, char topic[], char bytes[], int length) {  // [Role 1] ĐƯỢC GỌI KHI CÓ BẢN TIN MQTT TỚI: chỉ chép vào hàng đợi
  static NetMessage m;
  strlcpy(m.topic, topic, sizeof(m.topic));
  const int n = length < (int)sizeof(m.payload) - 1 ? length : (int)sizeof(m.payload) - 1;
  memcpy(m.payload, bytes, n);
  m.payload[n] = '\0';
  if (xQueueSend(inbox, &m, 0) != pdTRUE) Serial.println("[net] Hàng đợi nhận đầy, bỏ bản tin");
}

// MQTT_HOST "auto": phát broadcast UDP "hazmat?" (cổng 47883), server trên laptop trả lời
// "hazmat-broker <cổng>"; IP người trả lời là broker. Router chặn multicast vẫn cho broadcast qua.
static bool discoverBroker(IPAddress& ip, uint16_t& port) {  // [Role 1] Dò địa chỉ broker bằng UDP broadcast, cổng 47883
  WiFiUDP udp;
  if (!udp.begin(47885)) return false;
  bool found = false;
  for (int attempt = 0; attempt < 3 && !found; attempt++) {
    udp.beginPacket(IPAddress(255, 255, 255, 255), 47883);
    udp.print("hazmat?");
    udp.endPacket();
    const uint32_t t = millis();
    while (!found && millis() - t < 600) {
      if (udp.parsePacket()) {
        char buf[48];
        const int n = udp.read(buf, sizeof(buf) - 1);
        buf[n > 0 ? n : 0] = '\0';
        int p = 0;
        if (sscanf(buf, "hazmat-broker %d", &p) == 1 && p > 0 && p < 65536) {
          ip = udp.remoteIP();
          port = (uint16_t)p;
          found = true;
        }
      }
      delay(10);
    }
  }
  udp.stop();
  return found;
}

// Tìm broker trước mỗi lần kết nối, nên laptop đổi IP (DHCP, đổi mạng) không cần nạp lại firmware.
//  - "auto": dò bằng broadcast (ở trên);
//  - "ten-may.local": mDNS (chỉ chạy khi router không chặn multicast);
//  - IP: dùng thẳng.
static bool resolveBroker() {  // [Role 1] Xác định địa chỉ broker: tự dò, tên máy hoặc IP cố định
  static const char* host = MQTT_HOST;
  static const size_t len = strlen(host);
  static IPAddress last;
  if (strcmp(host, "auto") == 0) {
    IPAddress ip;
    uint16_t port = MQTT_PORT;
    const bool ok = discoverBroker(ip, port);
    esp_task_wdt_reset();
    if (!ok) {
      Serial.println("[net] Không dò thấy broker (server trên laptop chưa chạy hoặc khác mạng?)");
      return false;
    }
    if (ip != last) {
      last = ip;
      Serial.printf("[net] Dò thấy broker %s:%u\n", ip.toString().c_str(), port);
    }
    mqtt.setHost(ip.toString().c_str(), port);  // dạng chuỗi: thư viện ưu tiên tên máy nếu đã có
    return true;
  }
  if (len <= 6 || strcmp(host + len - 6, ".local") != 0) return true;  // IP cố định: dùng thẳng
  static bool mdnsStarted = false;
  if (!mdnsStarted) mdnsStarted = MDNS.begin(NODE_ID);
  char name[64];
  strlcpy(name, host, len - 6 + 1 < sizeof(name) ? len - 6 + 1 : sizeof(name));
  const IPAddress ip = MDNS.queryHost(name, 2000);
  esp_task_wdt_reset();
  if (ip == IPAddress(0, 0, 0, 0)) {
    Serial.printf("[net] Không tìm thấy %s (laptop chưa bật hoặc khác mạng?)\n", host);
    return false;
  }
  if (ip != last) {
    last = ip;
    Serial.printf("[net] %s = %s\n", host, ip.toString().c_str());
  }
  mqtt.setHost(ip.toString().c_str(), MQTT_PORT);
  return true;
}

static bool connectMqtt() {  // [Role 1] Kết nối broker, đặt Last Will, đăng ký topic lệnh và cấu hình
  if (!resolveBroker()) return false;
  mqtt.setWill(TOPIC_STATUS, "offline", true, 1);
  const char* user = strlen(MQTT_USER) ? MQTT_USER : nullptr;
  const char* pass = strlen(MQTT_PASS) ? MQTT_PASS : nullptr;
  if (!mqtt.connect(NODE_ID, user, pass)) {
    Serial.printf("[net] Kết nối MQTT thất bại (lỗi %d, mã %d)\n", (int)mqtt.lastError(), (int)mqtt.returnCode());
    return false;
  }
  // Mỗi bước có thể chờ tới 5 s khi Wi-Fi nghẽn: báo watchdog (10 s) giữa các bước.
  static const char* const subs[] = {"hazmat/+/" NODE_ID "/cmd", "hazmat/+/" NODE_ID "/config",
                                     "hazmat/cong/cam01/vision", "hazmat/sys/cam01/status"};
  esp_task_wdt_reset();
  bool ok = mqtt.publish(TOPIC_STATUS, "online", true, 1);
  for (size_t i = 0; ok && i < sizeof(subs) / sizeof(subs[0]); i++) {
    esp_task_wdt_reset();
    ok = mqtt.subscribe(subs[i], 1);
  }
  if (!ok) {
    Serial.printf("[net] Nối MQTT dở dang (lỗi %d), thử lại\n", (int)mqtt.lastError());
    mqtt.disconnect();
    return false;
  }
  Serial.printf("[net] Đã kết nối MQTT (%s)\n", MQTT_HOST);
  return true;
}

static void netTask(void*) {  // [Role 1] Tác vụ mạng chạy riêng ở lõi 0: giữ Wi-Fi, MQTT, gửi hàng đợi
  esp_task_wdt_add(nullptr);
  uint32_t lastTry = 0;
  bool wifiWasUp = false;
  static NetMessage m;

  uint32_t wifiRetryAt = millis() + 10000;

  for (;;) {
    esp_task_wdt_reset();
    const bool wifiUp = WiFi.status() == WL_CONNECTED;
    // Core 2.x chỉ tự nối lại với vài mã lỗi (vd. không tự thử lại sau lỗi 15 "hết giờ bắt tay"):
    // chưa vào được Wi-Fi thì tự gọi lại WiFi.begin() mỗi 10 s.
    if (wifiUp) {
      wifiRetryAt = millis() + 10000;
    } else if ((int32_t)(millis() - wifiRetryAt) >= 0) {
      wifiRetryAt = millis() + 10000;
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASS);
    }
    if (wifiUp != wifiWasUp) {
      wifiWasUp = wifiUp;
      if (wifiUp) Serial.printf("[net] Wi-Fi OK, IP %s, RSSI %d dBm\n", WiFi.localIP().toString().c_str(), WiFi.RSSI());
      else Serial.println("[net] Mất Wi-Fi");
    }

    if (mqtt.connected()) {
      mqtt.loop();
      while (xQueueReceive(outbox, &m, 0) == pdTRUE) {
        esp_task_wdt_reset();
        if (!mqtt.publish(m.topic, m.payload, strlen(m.payload), m.retained, m.qos)) {
          Serial.printf("[net] Gửi lỗi %s (lỗi %d)\n", m.topic, (int)mqtt.lastError());
          break;
        }
      }
    }

    const bool up = mqtt.connected();
    if (!up && connectedFlag) {
      connectedFlag = false;
      xQueueReset(outbox);
      Serial.printf("[net] Mất kết nối MQTT (lỗi %d)\n", (int)mqtt.lastError());
    }
    if (!up && wifiUp && millis() - lastTry >= 5000) {
      lastTry = millis();
      if (connectMqtt()) {
        generation = generation + 1;
        connectedFlag = true;
      }
    }
    vTaskDelay(pdMS_TO_TICKS(10));
  }
}

void netBegin() {  // [Role 1] Khởi động phần mạng: hàng đợi, Wi-Fi, MQTT, tạo tác vụ ở lõi 0
  inbox = xQueueCreate(8, sizeof(NetMessage));
  outbox = xQueueCreate(24, sizeof(NetMessage));

  // In lý do rớt/không vào được Wi-Fi (tối đa 1 lần/10 s) để dễ dò lỗi lúc lắp.
  // 15/204 = sai mật khẩu, 201 = không thấy mạng (sai tên, 5 GHz, quá xa), 2/202 = router từ chối
  WiFi.onEvent([](WiFiEvent_t, WiFiEventInfo_t info) {
    static uint32_t last = 0;
    if (last && millis() - last < 10000) return;
    last = millis();
    Serial.printf("[net] Chưa vào được Wi-Fi \"%s\" (lý do %d)\n", WIFI_SSID, info.wifi_sta_disconnected.reason);
  }, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.setSleep(false);  // giảm trễ nhận lệnh
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  mqtt.begin(MQTT_HOST, MQTT_PORT, wifiClient);
  mqtt.setOptions(5, true, 5000);  // keepalive 5 s, clean session, chờ ack tối đa 5 s (Wi-Fi 2.4G đông có lúc trễ > 2 s)
  mqtt.onMessageAdvanced(onMessage);

  xTaskCreatePinnedToCore(netTask, "net", 8192, nullptr, 1, nullptr, 0);
}
