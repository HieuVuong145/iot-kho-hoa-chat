// Mạng chạy trong task FreeRTOS riêng (core 0): Wi-Fi, MQTT, thử lại mỗi 5 s.
// Lệnh connect() có thể chặn vài giây khi broker không phản hồi; tách task để
// logic an toàn trong loop() (core 1) không bao giờ phải chờ mạng.
// Giao tiếp với loop() qua hai hàng đợi: inbox (bản tin nhận) và outbox (bản tin gửi).
#pragma once

#include <Arduino.h>

constexpr size_t NET_TOPIC_LEN = 64;
constexpr size_t NET_PAYLOAD_LEN = 640;

struct NetMessage {
  char topic[NET_TOPIC_LEN];
  char payload[NET_PAYLOAD_LEN];
  bool retained;
  uint8_t qos;
};

void netBegin();

bool netConnected();
uint32_t netGeneration();  // tăng mỗi lần kết nối MQTT thành công

// Đưa bản tin vào hàng đợi gửi. false nếu mất kết nối hoặc hàng đợi đầy.
bool netPublish(const char* topic, const char* payload, bool retained, uint8_t qos);

// Lấy một bản tin đã nhận (không chờ). false nếu không có.
bool netReceive(NetMessage& out);
