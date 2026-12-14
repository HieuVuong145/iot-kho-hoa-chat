// Tạo dữ liệu ban đầu nếu chưa có (SPEC 9.1). Không ghi đè config đã chỉnh.
import { DEFAULT_CONFIG, ZONE_NAMES, NODE_ID, CAM_ID } from '../../shared/contract.js';
import { Point, Device } from './models/index.js';

export async function seed() {
  const points = [
    { zone: 'khuA', sensors: ['dht11', 'mq2'], config: { cfg_ver: 1, ...DEFAULT_CONFIG } },
    { zone: 'khuB', sensors: ['dht11', 'mq2'], config: { cfg_ver: 1, ...DEFAULT_CONFIG } },
    { zone: 'cong', sensors: ['button', 'pir', 'camera'], config: null },
  ];
  for (const p of points) {
    await Point.updateOne(
      { zone: p.zone },
      { $setOnInsert: { ...p, node_id: NODE_ID, ten_hien_thi: ZONE_NAMES[p.zone] } },
      { upsert: true },
    );
  }
  await Device.updateOne({ node_id: NODE_ID }, { $setOnInsert: { loai: 'sensor' } }, { upsert: true });
  await Device.updateOne({ node_id: CAM_ID }, { $setOnInsert: { loai: 'camera' } }, { upsert: true });
}
