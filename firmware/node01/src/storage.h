// Lưu NVS: số lần khởi động và config từng khu (SPEC 6.8).
#pragma once

#include "logic.h"

uint32_t storageNextBoot();                         // tăng và trả số lần khởi động
bool storageLoadConfig(int zone, hz::ZoneConfig& out);
void storageSaveConfig(int zone, const hz::ZoneConfig& cfg);
bool storageLoadPirEnabled();                       // mặc định bật
void storageSavePirEnabled(bool on);
