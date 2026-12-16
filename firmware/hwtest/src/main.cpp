// Kiểm tra phần cứng node01 (chân theo SPEC 4.2, giống firmware/node01).
// Mỗi giây in một dòng trạng thái. Lệnh qua Serial:
//   r: bật/tắt đèn đỏ   g: bật/tắt đèn xanh   b: còi kêu 0,3 s
//   1: bật/tắt relay kênh 1 (quạt A)   2: relay kênh 2 (quạt B)   0: tắt hết
//   d: dò chân nào đang có tín hiệu mức cao (tìm dây OUT của DHT)
// Giữ nút cổng: đèn xanh sáng và còi kêu ngắn (tự kiểm, không cần máy tính).
#include <Arduino.h>
#include <DHT.h>

enum { P_DHT_A = 4, P_DHT_B = 23, P_MQ_A = 34, P_MQ_B = 35, P_RL1 = 26, P_RL2 = 25,
       P_BUZ = 27, P_RED = 33, P_GREEN = 32, P_BTN = 19, P_PIR = 22 };

DHT dhtA(P_DHT_A, DHT11), dhtB(P_DHT_B, DHT11);
bool red = false, green = false, rl1 = false, rl2 = false;
uint32_t buzzUntil = 0, lastPrint = 0;
bool lastBtn = false, lastPir = false;

static void apply(bool btn) {
  digitalWrite(P_RED, red);
  digitalWrite(P_GREEN, green || btn);
  digitalWrite(P_RL1, rl1);  // jumper relay ở H: mức cao = đóng
  digitalWrite(P_RL2, rl2);
  digitalWrite(P_BUZ, millis() < buzzUntil);
}

static void dhtText(DHT& d, char* out, size_t n) {
  float t = d.readTemperature(), h = d.readHumidity();
  if (isnan(t) || isnan(h)) snprintf(out, n, "LỖI");
  else snprintf(out, n, "%.1f°C %.0f%%", t, h);
}

// Dò dây: chân nào đang được kéo lên mức cao từ bên ngoài (vd. OUT của module DHT có điện).
static void scanPins() {
  static const int P[] = {2, 4, 5, 12, 13, 14, 15, 16, 17, 18, 21, 22, 23};
  Serial.print("[dò] chân ở mức CAO khi kéo xuống:");
  for (int p : P) { pinMode(p, INPUT_PULLDOWN); delay(3); if (digitalRead(p)) Serial.printf(" %d", p); }
  Serial.println(" (hết)");
  pinMode(P_PIR, INPUT_PULLDOWN);
  dhtA.begin();
  dhtB.begin();
}

// Gửi xung đánh thức DHT rồi đếm số cạnh xuống trong 8 ms: khoảng 41-42 là DHT trả đủ 40 bit.
static void probeDht(int pin, const char* name) {
  pinMode(pin, INPUT);
  delay(5);
  int idle = digitalRead(pin);
  pinMode(pin, OUTPUT);
  digitalWrite(pin, LOW);
  delay(20);
  pinMode(pin, INPUT_PULLUP);
  static uint32_t tt[160];
  static uint8_t lv[160];
  int n = 0, edges = 0;
  noInterrupts();
  uint32_t t0 = micros();
  int last = digitalRead(pin);
  while (micros() - t0 < 8000 && n < 160) {
    int v = digitalRead(pin);
    if (v != last) { tt[n] = micros() - t0; lv[n] = v; n++; if (!v) edges++; last = v; }
  }
  interrupts();
  Serial.printf("[thử DHT %s] chân %d lúc nghỉ: %s, số xung phản hồi: %d (%s)\n", name, pin, idle ? "CAO" : "thấp", edges,
                edges >= 40 ? "DHT trả lời đủ" : edges > 0 ? "trả lời dở dang" : "im lặng");
  if (n) {
    Serial.print("  độ dài mức cao (us):");
    for (int i = 0; i + 1 < n; i++) if (lv[i]) Serial.printf(" %lu", (unsigned long)(tt[i + 1] - tt[i]));
    Serial.println();
    // Giải mã 40 bit cuối: mức cao > 48 us là bit 1.
    uint32_t hi[100]; int m = 0;
    for (int i = 0; i + 1 < n && m < 100; i++) if (lv[i]) hi[m++] = tt[i + 1] - tt[i];
    if (m >= 41) {
      uint8_t d[5] = {0};
      for (int k = 0; k < 40; k++) d[k / 8] = (d[k / 8] << 1) | (hi[m - 40 + k] > 48);
      Serial.printf("  giải mã: %u %u %u %u tổng %u -> %s (độ ẩm %u%%, %u.%u°C)\n", d[0], d[1], d[2], d[3], d[4],
                    (uint8_t)(d[0] + d[1] + d[2] + d[3]) == d[4] ? "ĐÚNG" : "SAI", d[0], d[2], d[3]);
    }
  }
  if (pin == P_DHT_A) dhtA.begin(); else dhtB.begin();
}

void setup() {
  Serial.begin(115200);
  for (int p : {P_RL1, P_RL2, P_BUZ, P_RED, P_GREEN}) { digitalWrite(p, LOW); pinMode(p, OUTPUT); }
  gpio_set_drive_capability((gpio_num_t)P_BUZ, GPIO_DRIVE_CAP_3);
  pinMode(P_BTN, INPUT_PULLUP);
  pinMode(P_PIR, INPUT_PULLDOWN);
  analogReadResolution(12);
  analogSetPinAttenuation(P_MQ_A, ADC_11db);
  analogSetPinAttenuation(P_MQ_B, ADC_11db);
  dhtA.begin();
  dhtB.begin();
  delay(300);
  Serial.println("\n[hwtest] Sẵn sàng. Lệnh: r g b 1 2 0 d t");
}

void loop() {
  while (Serial.available()) {
    char c = Serial.read();
    if (c == 'r') red = !red;
    else if (c == 'g') green = !green;
    else if (c == 'b') buzzUntil = millis() + 300;
    else if (c == '1') rl1 = !rl1;
    else if (c == '2') rl2 = !rl2;
    else if (c == '0') { red = green = rl1 = rl2 = false; buzzUntil = 0; }
    else if (c == 'd') { scanPins(); continue; }
    else if (c == 't') { probeDht(P_DHT_A, "A"); probeDht(P_DHT_B, "B"); continue; }
    else continue;
    Serial.printf("[lệnh %c] đỏ=%d xanh=%d relay1=%d relay2=%d\n", c, red, green, rl1, rl2);
  }
  bool btn = digitalRead(P_BTN) == LOW, pir = digitalRead(P_PIR) == HIGH;
  if (btn && !lastBtn) { Serial.println("[nút] NHẤN"); buzzUntil = millis() + 80; }
  if (!btn && lastBtn) Serial.println("[nút] thả");
  if (pir != lastPir) Serial.printf("[PIR] %s\n", pir ? "CÓ chuyển động" : "hết");
  lastBtn = btn;
  lastPir = pir;
  apply(btn);

  if (millis() - lastPrint >= 2000) {
    lastPrint = millis();
    char a[24], b[24];
    dhtText(dhtA, a, sizeof a);
    dhtText(dhtB, b, sizeof b);
    Serial.printf("DHT A: %-12s DHT B: %-12s MQ-2 A: %4d  MQ-2 B: %4d  nút: %s  PIR: %d\n", a, b,
                  analogRead(P_MQ_A), analogRead(P_MQ_B), btn ? "nhấn" : "thả", pir);
  }
  delay(10);
}
