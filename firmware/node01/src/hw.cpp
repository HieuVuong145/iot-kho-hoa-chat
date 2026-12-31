#include "hw.h"

#include <DHT.h>
#include <driver/gpio.h>

#include "config.h"

// Giá trị mặc định cho config.h cũ chưa có các dòng này.
#ifndef PIN_PIR
#define PIN_PIR 22
#endif
#ifndef ENABLE_DOOR_SERVO
#define ENABLE_DOOR_SERVO 0
#endif
#ifndef PIN_SERVO
#define PIN_SERVO 13
#endif
#ifndef DOOR_CLOSED_DEG
#define DOOR_CLOSED_DEG 0
#endif
#ifndef DOOR_OPEN_DEG
#define DOOR_OPEN_DEG 90
#endif

#if ENABLE_DOOR_SERVO
// Servo SG90: xung 50 Hz, 0,5 ms (0°) đến 2,4 ms (180°). PWM bằng LEDC 16 bit.
static const uint8_t SERVO_CH = 4;
static const uint32_t SERVO_HZ = 50;
static const uint8_t SERVO_BITS = 16;
static int doorDeg = -1;

static void servoWriteDeg(int deg) {  // [Role 2] Quay servo tới góc (tùy chọn, mô hình hiện không lắp)
  const uint32_t us = 500 + (uint32_t)deg * (2400 - 500) / 180;
  const uint32_t duty = us * ((1u << SERVO_BITS) - 1) / (1000000 / SERVO_HZ);
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcWrite(PIN_SERVO, duty);
#else
  ledcWrite(SERVO_CH, duty);
#endif
}
#endif

static DHT dhtSensors[2] = {DHT(PIN_DHT_A, DHT11), DHT(PIN_DHT_B, DHT11)};
static const uint8_t MQ2_PINS[2] = {PIN_MQ2_A, PIN_MQ2_B};
static const uint8_t RELAY_PINS[2] = {PIN_RELAY_A, PIN_RELAY_B};

static inline uint8_t relayLevel(bool on) { return (on == (bool)RELAY_ACTIVE_HIGH) ? HIGH : LOW; }  // [Role 2] Đổi bật/tắt thành mức điện áp đúng loại relay
static inline uint8_t buzzerLevel(bool on) { return (on == (bool)BUZZER_ACTIVE_HIGH) ? HIGH : LOW; }  // [Role 2] Đổi bật/tắt thành mức điện áp đúng loại còi

void hwInit() {  // [Role 2] Cấu hình chân: ghi mức tắt trước để quạt không giật lúc khởi động
  // Ghi mức "tắt" trước rồi mới chuyển sang OUTPUT, để relay không đóng thoáng qua lúc khởi động.
  for (uint8_t pin : RELAY_PINS) {
    digitalWrite(pin, relayLevel(false));
    pinMode(pin, OUTPUT);
    digitalWrite(pin, relayLevel(false));
  }
  digitalWrite(PIN_BUZZER, buzzerLevel(false));
  pinMode(PIN_BUZZER, OUTPUT);
  digitalWrite(PIN_BUZZER, buzzerLevel(false));
  // Còi 5 V nối thẳng GPIO: tăng dòng ra tối đa (~40 mA) để kêu to hơn (SPEC 4.3).
  gpio_set_drive_capability((gpio_num_t)PIN_BUZZER, GPIO_DRIVE_CAP_3);

  pinMode(PIN_LED_RED, OUTPUT);
  pinMode(PIN_LED_GREEN, OUTPUT);
  writeLeds(false, false);

  pinMode(PIN_BUTTON, INPUT_PULLUP);
  pinMode(PIN_BUTTON_ALT, INPUT_PULLUP);
  pinMode(PIN_PIR, INPUT_PULLDOWN);  // chưa cắm PIR thì không tự kích

  analogReadResolution(12);
  for (uint8_t pin : MQ2_PINS) analogSetPinAttenuation(pin, ADC_11db);

  for (DHT& d : dhtSensors) d.begin();

#if ENABLE_DOOR_SERVO
#if ESP_ARDUINO_VERSION_MAJOR >= 3
  ledcAttach(PIN_SERVO, SERVO_HZ, SERVO_BITS);
#else
  ledcSetup(SERVO_CH, SERVO_HZ, SERVO_BITS);
  ledcAttachPin(PIN_SERVO, SERVO_CH);
#endif
  writeDoor(false);  // khởi động luôn đóng cửa
#endif
}

void writeDoor(bool open) {  // [Role 2] Mở/đóng cửa bằng servo; không có servo thì chỉ dùng đèn xanh
#if !ENABLE_DOOR_SERVO
  (void)open;  // không có servo: trạng thái cửa chỉ thể hiện bằng đèn xanh
#else
  const int deg = open ? DOOR_OPEN_DEG : DOOR_CLOSED_DEG;
  if (deg == doorDeg) return;
  doorDeg = deg;
  servoWriteDeg(deg);
#endif
}

int readGasRaw(int zone) { return analogRead(MQ2_PINS[zone]); }  // [Role 2] Đọc gas MQ-2: giá trị ADC 0-4095, không phải ppm

bool readDht(int zone, float& t, float& h) {  // [Role 2] Đọc nhiệt độ, độ ẩm từ DHT11; trả false nếu đọc lỗi
  h = dhtSensors[zone].readHumidity();
  t = dhtSensors[zone].readTemperature();
  return !(isnan(t) || isnan(h));
}

bool readPir() { return digitalRead(PIN_PIR) == HIGH; }  // [Role 2] Đọc cảm biến chuyển động PIR

void writeFan(int zone, bool on) { digitalWrite(RELAY_PINS[zone], relayLevel(on)); }  // [Role 2] BẬT/TẮT QUẠT: ghi ra chân relay

void writeBuzzer(bool on) { digitalWrite(PIN_BUZZER, buzzerLevel(on)); }  // [Role 2] Bật/tắt còi

void writeLeds(bool red, bool green) {  // [Role 2] Bật/tắt đèn đỏ, đèn xanh ở cổng
  digitalWrite(PIN_LED_RED, red ? HIGH : LOW);
  digitalWrite(PIN_LED_GREEN, green ? HIGH : LOW);
}

bool buttonPressed(uint32_t now) {  // [Role 2] Đọc nút cổng, chống rung 50 ms, chỉ báo một lần mỗi lần nhấn
  static bool stable = false;      // true = đang nhấn
  static bool lastRaw = false;
  static uint32_t changedAt = 0;
  const bool raw = digitalRead(PIN_BUTTON) == LOW || digitalRead(PIN_BUTTON_ALT) == LOW;
  if (raw != lastRaw) {
    lastRaw = raw;
    changedAt = now;
  }
  if (raw != stable && now - changedAt >= 50) {
    stable = raw;
    return stable;  // chỉ báo cạnh nhấn xuống
  }
  return false;
}
