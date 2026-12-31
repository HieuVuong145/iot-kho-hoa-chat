// Tạo dữ liệu ban đầu nếu chưa có (SPEC 9.1). Không ghi đè config đã chỉnh.
import { ZONE_DEFAULT_CONFIG, ZONE_NAMES, NODE_ID, CAM_ID } from '../../shared/contract.js';
import { Point, Device } from './models/index.js';

export async function seed() {  // [Role 3] Tạo dữ liệu ban đầu cho hai khu và cổng nếu chưa có
  const points = [
    { zone: 'khuA', sensors: ['dht11', 'mq2'], config: { cfg_ver: 1, ...ZONE_DEFAULT_CONFIG.khuA } },
    { zone: 'khuB', sensors: ['dht11', 'mq2'], config: { cfg_ver: 1, ...ZONE_DEFAULT_CONFIG.khuB } },
    { zone: 'cong', sensors: ['button', 'pir', 'camera'], config: null },
  ];
  for (const p of points) {
    await Point.updateOne(
      { zone: p.zone },
      { $setOnInsert: { ...p, node_id: NODE_ID, ten_hien_thi: ZONE_NAMES[p.zone] } },
      { upsert: true },
    );
  }
  // Config tạo trước khi có hồ sơ 2 khu (chưa có h_max): thay bằng hồ sơ mặc định của khu, tăng cfg_ver.
  for (const zone of Object.keys(ZONE_DEFAULT_CONFIG)) {
    const point = await Point.findOne({ zone });
    if (point?.config && !('h_max' in point.config)) {
      point.config = { cfg_ver: (point.config.cfg_ver || 0) + 1, ...ZONE_DEFAULT_CONFIG[zone] };
      await point.save();
      console.log(`[seed] ${ZONE_NAMES[zone]}: chuyển sang hồ sơ mặc định (config v${point.config.cfg_ver})`);
    }
  }
  await Device.updateOne({ node_id: NODE_ID }, { $setOnInsert: { loai: 'sensor' } }, { upsert: true });
  await Device.updateOne({ node_id: CAM_ID }, { $setOnInsert: { loai: 'camera' } }, { upsert: true });
}
