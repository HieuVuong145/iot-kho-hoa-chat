// cam01: ESP32-CAM AI-Thinker phục vụ ảnh qua HTTP cho dịch vụ vision (SPEC mục 7).
// Dựa trên ví dụ CameraWebServer của Arduino-ESP32 (Espressif, Apache 2.0). Khác bản gốc:
//  - chọn sẵn board AI-Thinker, Wi-Fi lấy từ include/wifi_config.h;
//  - ảnh VGA 640×480 (bản gốc hạ xuống QVGA 320×240);
//  - mất Wi-Fi quá 30 s thì tự khởi động lại;
//  - trả lời dò tìm: vision phát broadcast UDP "cam01?" tới cổng 47884, cam trả "cam01"
//    (router chặn multicast vẫn cho broadcast qua); kèm tên mDNS cam01.local cho mạng hỗ trợ.
// Endpoint dùng: /capture (JPEG), /status (ping), /control?var=led_intensity&val=0..255 (flash).
#include <ESPmDNS.h>
#include <WiFi.h>
#include <WiFiUdp.h>

#include "esp_camera.h"
#include "wifi_config.h"

#define CAMERA_MODEL_AI_THINKER
#include "camera_pins.h"

static WiFiUDP discovery;

void startCameraServer();
void setupLedFlash(int pin);

static uint32_t wifiLostAt = 0;

void setup() {  // [Role 4] Khởi động camera, vào Wi-Fi, mở máy chủ HTTP
  Serial.begin(115200);
  Serial.println();
  Serial.println("[cam01] Khởi động");

  camera_config_t config;
  config.ledc_channel = LEDC_CHANNEL_0;
  config.ledc_timer = LEDC_TIMER_0;
  config.pin_d0 = Y2_GPIO_NUM;
  config.pin_d1 = Y3_GPIO_NUM;
  config.pin_d2 = Y4_GPIO_NUM;
  config.pin_d3 = Y5_GPIO_NUM;
  config.pin_d4 = Y6_GPIO_NUM;
  config.pin_d5 = Y7_GPIO_NUM;
  config.pin_d6 = Y8_GPIO_NUM;
  config.pin_d7 = Y9_GPIO_NUM;
  config.pin_xclk = XCLK_GPIO_NUM;
  config.pin_pclk = PCLK_GPIO_NUM;
  config.pin_vsync = VSYNC_GPIO_NUM;
  config.pin_href = HREF_GPIO_NUM;
  config.pin_sccb_sda = SIOD_GPIO_NUM;
  config.pin_sccb_scl = SIOC_GPIO_NUM;
  config.pin_pwdn = PWDN_GPIO_NUM;
  config.pin_reset = RESET_GPIO_NUM;
  config.xclk_freq_hz = 20000000;
  config.pixel_format = PIXFORMAT_JPEG;
  config.frame_size = FRAMESIZE_UXGA;  // cấp bộ đệm lớn, đổi xuống VGA ở dưới
  config.fb_location = CAMERA_FB_IN_PSRAM;
  if (psramFound()) {
    config.jpeg_quality = 10;
    config.fb_count = 2;
    config.grab_mode = CAMERA_GRAB_LATEST;  // /capture luôn lấy khung mới nhất
  } else {
    config.frame_size = FRAMESIZE_SVGA;
    config.fb_location = CAMERA_FB_IN_DRAM;
    config.jpeg_quality = 12;
    config.fb_count = 1;
    config.grab_mode = CAMERA_GRAB_WHEN_EMPTY;
  }

  esp_err_t err = esp_camera_init(&config);
  if (err != ESP_OK) {
    // Thường do cáp camera lỏng hoặc nguồn yếu: chờ rồi thử lại từ đầu.
    Serial.printf("[cam01] Lỗi khởi tạo camera 0x%x, khởi động lại sau 5 s\n", err);
    delay(5000);
    ESP.restart();
  }

  sensor_t* s = esp_camera_sensor_get();
  if (s->id.PID == OV3660_PID) {
    s->set_vflip(s, 1);        // OV3660 lắp ngược trên module
    s->set_brightness(s, 1);
    s->set_saturation(s, -2);  // ảnh nhạt màu hơn: nhớ hiệu chỉnh ngưỡng vision (SPEC 7, 8)
  }
  s->set_framesize(s, FRAMESIZE_VGA);
  Serial.printf("[cam01] Cảm biến PID 0x%x, PSRAM %s, ảnh VGA 640x480\n", s->id.PID, psramFound() ? "có" : "KHÔNG");

#if defined(LED_GPIO_NUM)
  setupLedFlash(LED_GPIO_NUM);
#endif

  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.printf("[cam01] Đang nối Wi-Fi \"%s\"", WIFI_SSID);
  const uint32_t start = millis();
  while (WiFi.status() != WL_CONNECTED) {
    if (millis() - start > 30000) {
      Serial.println("\n[cam01] Không nối được Wi-Fi sau 30 s (sai tên/mật khẩu hoặc mạng 5 GHz?), khởi động lại");
      ESP.restart();
    }
    delay(500);
    Serial.print(".");
  }
  Serial.println();

  startCameraServer();
  if (MDNS.begin("cam01")) MDNS.addService("http", "tcp", 80);
  discovery.begin(47884);
  Serial.printf("[cam01] Sẵn sàng, IP %s (mở http://%s để xem thử; vision để CAM_HOST=auto sẽ tự tìm)\n",
                WiFi.localIP().toString().c_str(), WiFi.localIP().toString().c_str());
}

static void answerDiscovery() {  // [Role 4] Trả lời khi chương trình Python dò tìm camera bằng UDP
  if (!discovery.parsePacket()) return;
  char buf[16];
  const int n = discovery.read(buf, sizeof(buf) - 1);
  buf[n > 0 ? n : 0] = '\0';
  if (strcmp(buf, "cam01?") != 0) return;
  discovery.beginPacket(discovery.remoteIP(), discovery.remotePort());
  discovery.print("cam01");
  discovery.endPacket();
}

void loop() {  // [Role 4] Trả lời dò tìm và canh Wi-Fi; mất quá 30 giây thì khởi động lại
  // Máy chủ web chạy ở task riêng; ở đây trả lời dò tìm và canh Wi-Fi (mỗi 1 s).
  answerDiscovery();
  static uint32_t lastCheck = 0;
  if (millis() - lastCheck < 1000) {
    delay(20);
    return;
  }
  lastCheck = millis();
  if (WiFi.status() != WL_CONNECTED) {
    if (!wifiLostAt) {
      wifiLostAt = millis();
      Serial.println("[cam01] Mất Wi-Fi, đang chờ nối lại");
    } else if (millis() - wifiLostAt > 30000) {
      ESP.restart();
    }
  } else if (wifiLostAt) {
    wifiLostAt = 0;
    Serial.printf("[cam01] Đã nối lại Wi-Fi, IP %s\n", WiFi.localIP().toString().c_str());
  }
  static uint32_t lastRssi = 0;
  if (WiFi.status() == WL_CONNECTED && millis() - lastRssi > 10000) {
    lastRssi = millis();
    // > -67 dBm: tốt; -67..-75: tạm; < -75: yếu, ảnh sẽ về chậm hoặc đứt giữa chừng
    Serial.printf("[cam01] Wi-Fi RSSI %d dBm\n", WiFi.RSSI());
  }
}
