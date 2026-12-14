// Phần cứng node01: cảm biến, relay, còi, LED, nút (SPEC 4.2, 4.3).
#pragma once

#include <Arduino.h>

void hwInit();

int readGasRaw(int zone);                       // 0..4095
bool readDht(int zone, float& t, float& h);     // false khi đọc lỗi (t, h = NAN)

void writeFan(int zone, bool on);
void writeBuzzer(bool on);
void writeLeds(bool red, bool green);
void writeDoor(bool open);  // servo: góc mở / góc đóng

// Nút có chống dội 50 ms; trả true đúng một lần mỗi lần nhấn.
bool buttonPressed(uint32_t now);

// Mức chân OUT của HC-SR501 (true = có chuyển động).
bool readPir();
