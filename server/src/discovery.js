// Dò broker trong mạng LAN. Nhiều router gia đình chặn multicast nên mDNS (.local) không dùng được;
// broadcast UDP thì router nào cũng cho qua. node01 (MQTT_HOST "auto") phát "hazmat?" tới UDP 47883,
// server trả "hazmat-broker <cổng MQTT>", node01 lấy IP người trả lời làm địa chỉ broker.
// Chỉ bật khi Mosquitto chạy cùng máy với server (MQTT_URL là localhost).
import dgram from 'node:dgram';
import config from './config.js';

export const DISCOVERY_PORT = 47883;

export function startDiscovery() {  // [Role 3] Trả lời ESP32 khi nó dò địa chỉ broker bằng UDP
  const url = new URL(config.mqttUrl);
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname)) {
    console.log('[discovery] Broker không chạy trên máy này: tắt trả lời dò broker');
    return;
  }
  const reply = Buffer.from(`hazmat-broker ${url.port || 1883}`);
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('message', (msg, rinfo) => {
    if (msg.toString().trim() !== 'hazmat?') return;
    sock.send(reply, rinfo.port, rinfo.address);
  });
  sock.on('error', (e) => console.warn(`[discovery] ${e.message}`));
  sock.bind(DISCOVERY_PORT, () => console.log(`[discovery] Trả lời dò broker trên UDP ${DISCOVERY_PORT}`));
}
