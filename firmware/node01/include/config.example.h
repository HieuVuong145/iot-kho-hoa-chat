// Sao chép thành config.h rồi điền thông tin thật. config.h không được commit.
#pragma once

#define FW_VERSION "1.3.1"
#define NODE_ID "node01"

// ---- Wi-Fi (2.4 GHz) ----
#define WIFI_SSID "DIEN_TEN_WIFI"
#define WIFI_PASS "DIEN_PASSWORD_WIFI"

// ---- MQTT ----
#define MQTT_HOST "auto"  // "auto": tự dò laptop chạy server (UDP broadcast); hoặc IP cố định, hoặc "ten-may.local"
#define MQTT_PORT 1883
#define MQTT_USER ""              // để trống khi broker cho phép anonymous
#define MQTT_PASS ""

// ---- Chân cắm (SPEC 4.2) ----
#define PIN_DHT_A 4
#define PIN_DHT_B 23
#define PIN_MQ2_A 34
#define PIN_MQ2_B 35
#define PIN_RELAY_A 26
#define PIN_RELAY_B 25
#define PIN_BUZZER 27
#define PIN_LED_RED 33
#define PIN_LED_GREEN 32
#define PIN_BUTTON 19
#define PIN_BUTTON_ALT 0  // nút BOOT, dự phòng
#define PIN_PIR 22        // HC-SR501 OUT (ra 3,3 V); không cắm thì đọc mức thấp

// Cửa: mặc định không có servo, đèn xanh báo "mở khóa". Có servo SG90 thì đặt 1
// (dây cam vào GPIO13) và chỉnh 2 góc cho khớp cách gắn servo vào cửa.
#define ENABLE_DOOR_SERVO 0
#define PIN_SERVO 13
#define DOOR_CLOSED_DEG 0
#define DOOR_OPEN_DEG 90

// ---- Mức tích cực ----
#define RELAY_ACTIVE_HIGH 1   // đặt jumper relay ở H (xem SPEC 4.3)
#define BUZZER_ACTIVE_HIGH 1  // còi 2 chân: 1; module 3 chân kích mức thấp: 0

// ---- Config mặc định khi NVS chưa có (cfg_ver = 0), giống ZONE_DEFAULT_CONFIG trong shared/contract.js ----
#define DEF_GAS_HYST 150
#define DEF_INTERVAL_MS 2000
// Khu A: chất dễ cháy (ngưỡng gas, nhiệt độ chặt hơn; không cảnh báo độ ẩm)
#define DEF_A_GAS_WARN 1000
#define DEF_A_GAS_ALARM 1500
#define DEF_A_T_MAX 35
#define DEF_A_H_MAX 0
#define DEF_A_PURGE_S 60
// Khu B: chất kỵ ẩm (độ ẩm vượt DEF_B_H_MAX % thì cảnh báo và bật quạt)
#define DEF_B_GAS_WARN 1200
#define DEF_B_GAS_ALARM 1800
#define DEF_B_T_MAX 40
#define DEF_B_H_MAX 70
#define DEF_B_PURGE_S 30

#define WARMUP_MS 60000
