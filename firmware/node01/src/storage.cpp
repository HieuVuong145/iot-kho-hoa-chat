#include "storage.h"

#include <Preferences.h>

static const char* NAMESPACES[2] = {"cfg_khuA", "cfg_khuB"};
static const uint32_t CFG_MAGIC = 0x485A4332;  // "HZC2" (thêm h_max): đổi khi cấu trúc ZoneConfig đổi

struct StoredConfig {
  uint32_t magic;
  hz::ZoneConfig cfg;
};

uint32_t storageNextBoot() {  // [Role 1] Đếm số lần khởi động, lưu trong flash
  Preferences p;
  p.begin("node", false);
  const uint32_t boot = p.getUInt("boot", 0) + 1;
  p.putUInt("boot", boot);
  p.end();
  return boot;
}

bool storageLoadConfig(int zone, hz::ZoneConfig& out) {  // [Role 1] Đọc ngưỡng đã lưu; hỏng hoặc chưa có thì trả false
  Preferences p;
  p.begin(NAMESPACES[zone], true);
  StoredConfig s;
  const size_t n = p.getBytes("cfg", &s, sizeof(s));
  p.end();
  if (n != sizeof(s) || s.magic != CFG_MAGIC || hz::validateConfig(s.cfg) != nullptr) return false;
  out = s.cfg;
  return true;
}

void storageSaveConfig(int zone, const hz::ZoneConfig& cfg) {  // [Role 1] Lưu ngưỡng vào flash (NVS), mất điện vẫn còn
  Preferences p;
  p.begin(NAMESPACES[zone], false);
  StoredConfig s{CFG_MAGIC, cfg};
  p.putBytes("cfg", &s, sizeof(s));
  p.end();
}

bool storageLoadPirEnabled() {  // [Role 1] Đọc cài đặt bật/tắt PIR
  Preferences p;
  p.begin("node", true);
  const bool on = p.getBool("pir", true);
  p.end();
  return on;
}

void storageSavePirEnabled(bool on) {  // [Role 1] Lưu cài đặt bật/tắt PIR
  Preferences p;
  p.begin("node", false);
  p.putBool("pir", on);
  p.end();
}
