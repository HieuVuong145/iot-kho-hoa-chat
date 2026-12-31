// Hợp đồng MQTT dùng chung cho server và công cụ giả lập (SPEC mục 5).
// Firmware (C++) và vision (Python) phải giữ đúng các giá trị này.

export const ROOT = 'hazmat';
export const NODE_ID = 'node01';
export const CAM_ID = 'cam01';

export const SENSOR_ZONES = ['khuA', 'khuB'];
export const CMD_ZONES = ['khuA', 'khuB', 'cong', 'sys'];

export const ZONE_NAMES = { khuA: 'Khu A', khuB: 'Khu B', cong: 'Cổng', sys: 'Hệ thống' };

export const DEFAULT_CONFIG = Object.freeze({
  gas_warn: 1200,
  gas_alarm: 1800,
  gas_hyst: 150,
  t_max: 40,
  h_max: 0,           // độ ẩm tối đa (%); 0 = không cảnh báo độ ẩm
  interval_ms: 2000,
  purge_s: 30,
});

// Hồ sơ hai khu (SPEC 6.8a): mỗi khu chứa một loại hóa chất nên có ngưỡng riêng.
// Ngưỡng gas là số ADC, chốt lại sau khi hiệu chỉnh MQ-2 (SPEC 13.3).
export const ZONE_PROFILES = { khuA: 'Chất dễ cháy', khuB: 'Chất kỵ ẩm' };
export const ZONE_DEFAULT_CONFIG = Object.freeze({
  khuA: Object.freeze({ ...DEFAULT_CONFIG, gas_warn: 1000, gas_alarm: 1500, t_max: 35, h_max: 0, purge_s: 60 }),
  khuB: Object.freeze({ ...DEFAULT_CONFIG, h_max: 70 }),
});

export const CONFIG_KEYS = ['cfg_ver', ...Object.keys(DEFAULT_CONFIG)];

// Giới hạn tham số lệnh (SPEC 5.5): mặc định, nhỏ nhất, lớn nhất (giây).
export const LIMITS = Object.freeze({
  fan: { def: 600, min: 30, max: 3600 },
  silence: { def: 300, min: 30, max: 1800 },
  buzzerTest: { def: 3, min: 1, max: 5 },
  gateLed: { def: 5, min: 1, max: 10 },
  door: { def: 5, min: 1, max: 10 },
});

export const topics = {
  telemetry: (zone) => `${ROOT}/${zone}/${NODE_ID}/telemetry`,
  state: (zone) => `${ROOT}/${zone}/${NODE_ID}/state`,
  alert: (zone) => `${ROOT}/${zone}/${NODE_ID}/alert`,
  gate: () => `${ROOT}/cong/${NODE_ID}/gate`,
  cmd: (zone) => `${ROOT}/${zone}/${NODE_ID}/cmd`,
  ack: (zone) => `${ROOT}/${zone}/${NODE_ID}/ack`,
  config: (zone) => `${ROOT}/${zone}/${NODE_ID}/config`,
  status: (node = NODE_ID) => `${ROOT}/sys/${node}/status`,
  info: () => `${ROOT}/sys/${NODE_ID}/info`,
  camCmd: () => `${ROOT}/cong/${CAM_ID}/cmd`,
  vision: () => `${ROOT}/cong/${CAM_ID}/vision`,
};

/** Tách topic `hazmat/{zone}/{node}/{type}`; trả null nếu không đúng dạng. */
export function parseTopic(topic) {  // [Role 3] Tách topic thành khu, thiết bị, loại bản tin
  const parts = topic.split('/');
  if (parts.length !== 4 || parts[0] !== ROOT) return null;
  const [, zone, node, type] = parts;
  return { zone, node, type };
}

/** Lấy thời lượng lệnh: thiếu thì dùng mặc định, sai thì trả null. */
export function pickDuration(value, limit) {  // [Role 3] Lấy thời lượng lệnh, sai giới hạn thì trả null
  if (value === undefined || value === null) return limit.def;
  if (!Number.isInteger(value) || value < limit.min || value > limit.max) return null;
  return value;
}

/**
 * Kiểm tra config đầy đủ (SPEC 6.8). Trả null nếu hợp lệ, ngược lại là lý do.
 * requireVersion=false dùng cho body REST (server tự gán cfg_ver).
 */
export function validateConfig(cfg, { requireVersion = true } = {}) {  // [Role 3] Kiểm tra cấu hình ngưỡng
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return 'not_object';
  const keys = requireVersion ? CONFIG_KEYS : Object.keys(DEFAULT_CONFIG);
  for (const k of keys) {
    if (typeof cfg[k] !== 'number' || !Number.isFinite(cfg[k])) return `missing_${k}`;
  }
  if (requireVersion && (!Number.isInteger(cfg.cfg_ver) || cfg.cfg_ver <= 0)) return 'bad_cfg_ver';
  for (const k of ['gas_warn', 'gas_alarm', 'gas_hyst', 'interval_ms', 'purge_s']) {
    if (!Number.isInteger(cfg[k])) return `not_integer_${k}`;
  }
  if (!(cfg.gas_hyst > 0 && cfg.gas_hyst < cfg.gas_warn)) return 'bad_gas_hyst';
  if (!(cfg.gas_warn < cfg.gas_alarm)) return 'warn_not_below_alarm';
  if (cfg.gas_alarm > 4095) return 'gas_alarm_over_4095';
  if (!(cfg.t_max > 0 && cfg.t_max <= 80)) return 'bad_t_max';
  if (!(cfg.h_max === 0 || (cfg.h_max >= 20 && cfg.h_max <= 95))) return 'bad_h_max';
  if (cfg.interval_ms < 500 || cfg.interval_ms > 60000) return 'bad_interval_ms';
  if (cfg.purge_s < 0 || cfg.purge_s > 600) return 'bad_purge_s';
  return null;
}

/** Chỉ giữ các trường config hợp lệ (bỏ trường lạ). */
export function pickConfig(cfg) {  // [Role 3] Chỉ giữ các trường cấu hình hợp lệ
  const out = {};
  for (const k of CONFIG_KEYS) if (k in cfg) out[k] = cfg[k];
  return out;
}

// Diễn giải tiếng Việt cho người dùng (dashboard, Telegram).
export const REASON_VI = {
  alarm_active: 'khu đang báo động, không được tắt quạt',
  purge_active: 'đang thông gió sau báo động',
  no_alarm: 'không có báo động để tắt tiếng',
  gate_busy: 'cổng đang xử lý lượt khác',
  zone_unsafe: 'kho chưa an toàn, không mở cửa',
  unknown_action: 'lệnh không hỗ trợ',
  bad_value: 'giá trị không hợp lệ',
  device_offline: 'thiết bị đang offline',
  timeout: 'thiết bị không phản hồi',
};
