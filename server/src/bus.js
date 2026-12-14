// Kênh sự kiện nội bộ: mqtt/services phát, Socket.IO và Telegram lắng nghe.
// Tên sự kiện trùng tên sự kiện Socket.IO gửi xuống dashboard:
//   telemetry, state, alert, cmd_status, device_status, device_info, vision, gate, point
import { EventEmitter } from 'node:events';

const bus = new EventEmitter();
bus.setMaxListeners(50);

export default bus;
