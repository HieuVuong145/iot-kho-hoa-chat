"""Dịch vụ vision (SPEC mục 8).

- Nhận lệnh chụp trên hazmat/cong/cam01/cmd, xử lý tuần tự (camera chỉ chụp được một ảnh một lúc).
- Lấy ảnh từ ESP32-CAM (CameraWebServer), phát hiện phản quang, lưu ảnh đã vẽ vào SNAP_DIR.
- Trả kết quả trên hazmat/cong/cam01/vision, giữ nguyên event_id và source của lệnh.
- Ping camera mỗi 3 s; publish hazmat/sys/cam01/status (retained) khi đổi trạng thái.

Chạy:  python vision_service.py   (đọc cấu hình từ vision/.env)
"""

from __future__ import annotations

import json
import logging
import os
import queue
import signal
import socket
import threading
import time
from pathlib import Path

import cv2
import numpy as np
import paho.mqtt.client as mqtt
import requests
from dotenv import load_dotenv

from ppe_detect import Params, annotate, detect

HERE = Path(__file__).resolve().parent
load_dotenv(HERE / ".env")

MQTT_HOST = os.getenv("MQTT_HOST", "localhost")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
MQTT_USER = os.getenv("MQTT_USER") or None
MQTT_PASS = os.getenv("MQTT_PASS") or None
CAM_HOST = os.getenv("CAM_HOST", "auto")
# Cỡ ảnh đặt lại mỗi khi camera online (camera quên sau khi khởi động lại). Trống = giữ mặc định của firmware (VGA).
# 5 = QVGA 320×240: nhẹ hơn 4 lần, dùng khi Wi-Fi ở chỗ đặt CAM yếu; đủ để lọc dải phản quang.
CAM_FRAMESIZE = os.getenv("CAM_FRAMESIZE", "").strip()  # "auto": dò bằng broadcast UDP (xem discover_cam)
SNAP_DIR = (HERE / os.getenv("SNAP_DIR", "../server/public/snaps")).resolve()
PARAMS = Params.from_env()

TOPIC_CMD = "hazmat/cong/cam01/cmd"
TOPIC_VISION = "hazmat/cong/cam01/vision"
TOPIC_STATUS = "hazmat/sys/cam01/status"

CAPTURE_TIMEOUT_S = 2  # một lần thử; ảnh 320×240 thường về trong 0,4–0,9 s
CAPTURE_BUDGET_S = 4.2  # tổng thời gian cho mọi lần thử chụp; node01 chờ kết quả tối đa 5 s
PING_INTERVAL_S = 3
PING_TIMEOUT_S = 2
PING_FAILS_OFFLINE = 2

logging.basicConfig(level=logging.INFO, format="%(asctime)s [vision] %(message)s", datefmt="%H:%M:%S")
log = logging.getLogger("vision")

jobs: "queue.Queue[dict]" = queue.Queue(maxsize=10)
camera_lock = threading.Lock()  # không ping trong lúc đang chụp
stop = threading.Event()
cam_online: bool | None = None  # None = chưa biết


DISCOVERY_PORT = 47884
cam_host: str | None = None if CAM_HOST == "auto" else CAM_HOST


def discover_cam(tries: int = 4) -> str | None:  # [Role 4] Dò địa chỉ camera bằng UDP broadcast, cổng 47884
    """Phát "cam01?" tới UDP 47884 (broadcast), cam01 trả "cam01": lấy IP người trả lời.
    Router gia đình hay chặn multicast nên không dựa vào mDNS; broadcast thì luôn qua."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        s.settimeout(0.5)
        for _ in range(tries):
            try:
                s.sendto(b"cam01?", ("255.255.255.255", DISCOVERY_PORT))
                while True:
                    data, addr = s.recvfrom(64)
                    if data.strip() == b"cam01":
                        return addr[0]
            except OSError:  # gồm cả socket.timeout
                continue
    return None


def cam_url(path: str) -> str:  # [Role 4] Ghép địa chỉ HTTP của camera
    if not cam_host:
        raise requests.ConnectionError("chưa dò thấy camera")
    return f"http://{cam_host}{path}"


def set_flash(level: int) -> None:  # [Role 4] Bật/tắt đèn flash qua HTTP
    # Tắt đèn thì thử lại vài lần: lệnh tắt bị rớt (Wi-Fi chập chờn) sẽ để đèn sáng mãi,
    # ăn thêm ~0,2 A làm CAM thiếu nguồn và treo.
    for _ in range(1 if level else 3):
        try:
            requests.get(cam_url(f"/control?var=led_intensity&val={level}"), timeout=2)
            return
        except requests.RequestException:
            pass  # firmware không hỗ trợ đèn flash hoặc mạng rớt: chụp không flash / thử lại


def grab_image() -> np.ndarray:  # [Role 4] LẤY MỘT ẢNH từ camera: bật flash, GET /capture, tắt flash
    with camera_lock:
        set_flash(255)
        t0 = time.monotonic()
        try:
            # Wi-Fi yếu có khi đứt giữa ảnh: còn thời gian thì chụp lại một lần.
            while True:
                left = CAPTURE_BUDGET_S - (time.monotonic() - t0)
                try:
                    resp = requests.get(cam_url("/capture"), timeout=min(CAPTURE_TIMEOUT_S, max(left, 0.5)))
                    resp.raise_for_status()
                    break
                except requests.RequestException:
                    if CAPTURE_BUDGET_S - (time.monotonic() - t0) < 1.0:
                        raise
                    log.info("Chụp lỗi, thử lại")
        finally:
            set_flash(0)
    img = cv2.imdecode(np.frombuffer(resp.content, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("decode_failed")
    return img


def process(client: mqtt.Client, cmd: dict) -> None:  # [Role 4] XỬ LÝ MỘT LƯỢT: lấy ảnh, tìm phản quang, lưu ảnh, gửi kết quả MQTT
    started = cmd["_received"]
    event_id = str(cmd.get("event_id", ""))
    result: dict = {
        "event_id": event_id,
        "source": cmd.get("source"),
        "ppe": False,
        "bright_ratio": 0.0,
        "threshold": PARAMS.ratio_threshold,
        "img": None,
        "error": None,
    }
    try:
        img = grab_image()
        r = detect(img, PARAMS)
        SNAP_DIR.mkdir(parents=True, exist_ok=True)
        safe_id = "".join(c for c in event_id if c.isalnum() or c in "-_") or "snap"
        cv2.imwrite(str(SNAP_DIR / f"{safe_id}.jpg"), annotate(img, r, PARAMS), [cv2.IMWRITE_JPEG_QUALITY, 85])
        result.update(ppe=r.ppe, bright_ratio=round(r.bright_ratio, 4), img=f"snaps/{safe_id}.jpg")
    except ValueError:
        result["error"] = "decode_failed"
    except requests.RequestException as e:
        result["error"] = "cam_unreachable"
        log.warning("Không lấy được ảnh: %s", e)
    result["latency_ms"] = int((time.monotonic() - started) * 1000)
    client.publish(TOPIC_VISION, json.dumps(result), qos=1)
    if result["error"]:
        log.info("%s: lỗi %s (%d ms)", event_id, result["error"], result["latency_ms"])
    else:
        log.info("%s: %s, tỉ lệ %.4f (%d ms)", event_id, "có phản quang" if result["ppe"] else "KHÔNG phản quang",
                 result["bright_ratio"], result["latency_ms"])


def worker(client: mqtt.Client) -> None:  # [Role 4] Lấy lần lượt từng lệnh chụp ra xử lý
    while not stop.is_set():
        try:
            cmd = jobs.get(timeout=0.5)
        except queue.Empty:
            continue
        try:
            process(client, cmd)
        except Exception:  # không để một lỗi làm chết dịch vụ
            log.exception("Lỗi xử lý lệnh chụp")


def publish_status(client: mqtt.Client) -> None:  # [Role 4] Báo camera online/offline qua MQTT
    if cam_online is not None:
        client.publish(TOPIC_STATUS, "online" if cam_online else "offline", qos=1, retain=True)


def pinger(client: mqtt.Client) -> None:  # [Role 4] Kiểm tra camera mỗi 3 giây
    global cam_online, cam_host
    fails = 0
    while not stop.is_set():
        if CAM_HOST == "auto" and (cam_host is None or fails >= PING_FAILS_OFFLINE):
            found = discover_cam()
            if found and found != cam_host:
                log.info("Dò thấy camera ở %s", found)
            cam_host = found or cam_host
        with camera_lock:
            try:
                requests.get(cam_url("/status"), timeout=PING_TIMEOUT_S).raise_for_status()
                ok = True
            except requests.RequestException:
                ok = False
        fails = 0 if ok else fails + 1
        new_state = cam_online
        if ok:
            new_state = True
        elif fails >= PING_FAILS_OFFLINE:
            new_state = False
        if new_state != cam_online:
            cam_online = new_state
            if cam_online and CAM_FRAMESIZE:
                try:
                    requests.get(cam_url(f"/control?var=framesize&val={CAM_FRAMESIZE}"), timeout=PING_TIMEOUT_S)
                except requests.RequestException:
                    pass  # lần online sau sẽ đặt lại
            log.info("Camera %s (%s)", "online" if cam_online else "offline", cam_host or "chưa dò thấy")
            publish_status(client)
        stop.wait(PING_INTERVAL_S)


def on_connect(client: mqtt.Client, _userdata, _flags, reason_code, _props) -> None:  # [Role 4] Nối được MQTT thì đăng ký nhận lệnh chụp
    if reason_code.is_failure:
        log.error("Kết nối MQTT bị từ chối: %s", reason_code)
        return
    log.info("Đã kết nối MQTT %s:%d", MQTT_HOST, MQTT_PORT)
    client.subscribe(TOPIC_CMD, qos=1)
    publish_status(client)  # LWT có thể đã ghi "offline" khi mất kết nối trước đó


def on_message(_client: mqtt.Client, _userdata, msg: mqtt.MQTTMessage) -> None:  # [Role 4] NHẬN LỆNH CHỤP TỪ ESP32 qua MQTT, đưa vào hàng đợi
    try:
        cmd = json.loads(msg.payload)
    except ValueError:
        log.warning("Bỏ qua JSON hỏng")
        return
    if not isinstance(cmd, dict) or cmd.get("action") != "capture" or not cmd.get("event_id"):
        return
    cmd["_received"] = time.monotonic()
    try:
        jobs.put_nowait(cmd)
    except queue.Full:
        log.warning("Hàng đợi chụp đầy, bỏ %s", cmd.get("event_id"))


def main() -> None:  # [Role 4] Khởi động dịch vụ xử lý ảnh
    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="vision", clean_session=True)
    if MQTT_USER:
        client.username_pw_set(MQTT_USER, MQTT_PASS)
    client.will_set(TOPIC_STATUS, "offline", qos=1, retain=True)
    client.on_connect = on_connect
    client.on_message = on_message
    client.reconnect_delay_set(1, 5)

    log.info("Camera %s · ảnh lưu ở %s · S_MAX=%d V_MIN=%d RATIO=%.3f", CAM_HOST, SNAP_DIR,
             PARAMS.s_max, PARAMS.v_min, PARAMS.ratio_threshold)
    client.connect_async(MQTT_HOST, MQTT_PORT, keepalive=10)
    client.loop_start()

    threads = [threading.Thread(target=worker, args=(client,), daemon=True),
               threading.Thread(target=pinger, args=(client,), daemon=True)]
    for t in threads:
        t.start()

    signal.signal(signal.SIGTERM, lambda *_: stop.set())
    try:
        while not stop.is_set():
            stop.wait(1)
    except KeyboardInterrupt:
        stop.set()
    # Tắt chủ động: báo camera offline (LWT chỉ phát khi rớt mạng không sạch).
    client.publish(TOPIC_STATUS, "offline", qos=1, retain=True).wait_for_publish(2)
    client.loop_stop()
    client.disconnect()


if __name__ == "__main__":
    main()
