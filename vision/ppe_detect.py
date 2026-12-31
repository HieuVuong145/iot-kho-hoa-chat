"""Phát hiện dải phản quang bằng lọc HSV (SPEC mục 8).

Hàm thuần: ảnh → kết quả, không MQTT, không HTTP, nên chạy offline được để chỉnh ngưỡng.

Dùng như thư viện:
    from ppe_detect import Params, detect, annotate

Dùng như CLI để chỉnh ngưỡng và tính độ chính xác:
    python ppe_detect.py samples/*.jpg
    python ppe_detect.py samples/*.jpg --s-max 50 --v-min 230 --save out/
Tên file chứa "noppe" là ảnh không có phản quang, chứa "ppe" là ảnh có.
"""

from __future__ import annotations

import argparse
import os
import sys
from dataclasses import dataclass
from pathlib import Path

import cv2
import numpy as np


@dataclass(frozen=True)
class Params:  # [Role 4] Các ngưỡng lọc màu và vùng ảnh cần xét
    s_max: int = 60                # độ bão hòa tối đa (màu trắng/bạc của dải phản quang)
    v_min: int = 220               # độ sáng tối thiểu
    ratio_threshold: float = 0.02  # tỉ lệ điểm sáng trong ROI để coi là có phản quang
    roi: tuple[float, float, float, float] = (0.25, 0.2, 0.75, 0.8)  # x1, y1, x2, y2 theo tỉ lệ

    @staticmethod
    def from_env() -> "Params":  # [Role 4] Đọc ngưỡng từ file .env
        roi = tuple(float(v) for v in os.getenv("ROI", "0.25,0.2,0.75,0.8").split(","))
        if len(roi) != 4 or not (0 <= roi[0] < roi[2] <= 1 and 0 <= roi[1] < roi[3] <= 1):
            raise ValueError(f"ROI không hợp lệ: {roi}")
        return Params(
            s_max=int(os.getenv("S_MAX", "60")),
            v_min=int(os.getenv("V_MIN", "220")),
            ratio_threshold=float(os.getenv("RATIO_THRESHOLD", "0.02")),
            roi=roi,  # type: ignore[arg-type]
        )


@dataclass
class Result:  # [Role 4] Kết quả: đạt hay không, tỉ lệ điểm sáng
    ppe: bool
    bright_ratio: float
    roi_rect: tuple[int, int, int, int]  # x1, y1, x2, y2 theo pixel
    mask: np.ndarray                     # mask cỡ ROI, 0/255


_KERNEL = np.ones((3, 3), np.uint8)


def roi_rect(shape: tuple[int, ...], roi: tuple[float, float, float, float]) -> tuple[int, int, int, int]:  # [Role 4] Đổi vùng cần xét từ tỉ lệ sang điểm ảnh
    h, w = shape[:2]
    x1, y1, x2, y2 = roi
    return int(x1 * w), int(y1 * h), int(x2 * w), int(y2 * h)


def detect(img_bgr: np.ndarray, params: Params = Params()) -> Result:  # [Role 4] TÌM DẢI PHẢN QUANG: lọc điểm rất sáng, ít màu rồi tính tỉ lệ
    """Cắt ROI → HSV → mask S ≤ S_MAX và V ≥ V_MIN → morphology open 3×3 → tỉ lệ điểm sáng."""
    if img_bgr is None or img_bgr.size == 0:
        raise ValueError("Ảnh rỗng")
    x1, y1, x2, y2 = roi_rect(img_bgr.shape, params.roi)
    roi = img_bgr[y1:y2, x1:x2]
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    mask = cv2.inRange(hsv, (0, 0, params.v_min), (180, params.s_max, 255))
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, _KERNEL)
    ratio = float(np.count_nonzero(mask)) / float(mask.size)
    return Result(ppe=ratio >= params.ratio_threshold, bright_ratio=ratio, roi_rect=(x1, y1, x2, y2), mask=mask)


def annotate(img_bgr: np.ndarray, result: Result, params: Params = Params()) -> np.ndarray:  # [Role 4] Vẽ khung và tô vàng vùng được tính lên ảnh
    """Vẽ khung ROI (xanh = có phản quang, đỏ = không) và tô vàng các điểm được tính."""
    out = img_bgr.copy()
    x1, y1, x2, y2 = result.roi_rect
    region = out[y1:y2, x1:x2]
    overlay = region.copy()
    overlay[result.mask > 0] = (0, 215, 255)
    cv2.addWeighted(overlay, 0.6, region, 0.4, 0, dst=region)
    color = (60, 180, 60) if result.ppe else (60, 60, 220)
    cv2.rectangle(out, (x1, y1), (x2 - 1, y2 - 1), color, 2)
    label = f"{'PPE OK' if result.ppe else 'NO PPE'}  ratio={result.bright_ratio:.3f} / {params.ratio_threshold}"
    cv2.rectangle(out, (0, 0), (out.shape[1], 26), (0, 0, 0), -1)
    cv2.putText(out, label, (8, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.55, color, 1, cv2.LINE_AA)
    return out


def expected_from_name(path: Path) -> bool | None:  # [Role 4] Đoán nhãn đúng từ tên ảnh mẫu
    name = path.stem.lower()
    if "noppe" in name:
        return False
    if "ppe" in name:
        return True
    return None


def main(argv: list[str]) -> int:  # [Role 4] Chạy thử trên ảnh mẫu để chọn ngưỡng
    ap = argparse.ArgumentParser(description="Chạy phát hiện phản quang trên ảnh mẫu")
    ap.add_argument("images", nargs="+", type=Path)
    ap.add_argument("--s-max", type=int)
    ap.add_argument("--v-min", type=int)
    ap.add_argument("--ratio", type=float, help="RATIO_THRESHOLD")
    ap.add_argument("--save", type=Path, help="thư mục lưu ảnh đã vẽ")
    args = ap.parse_args(argv)

    base = Params.from_env()
    params = Params(
        s_max=args.s_max if args.s_max is not None else base.s_max,
        v_min=args.v_min if args.v_min is not None else base.v_min,
        ratio_threshold=args.ratio if args.ratio is not None else base.ratio_threshold,
        roi=base.roi,
    )
    print(f"S_MAX={params.s_max} V_MIN={params.v_min} RATIO_THRESHOLD={params.ratio_threshold} ROI={params.roi}")
    if args.save:
        args.save.mkdir(parents=True, exist_ok=True)

    tp = tn = fp = fn = 0
    for path in args.images:
        img = cv2.imread(str(path))
        if img is None:
            print(f"{path}: không đọc được ảnh")
            continue
        r = detect(img, params)
        exp = expected_from_name(path)
        mark = ""
        if exp is not None:
            ok = exp == r.ppe
            mark = "đúng" if ok else "SAI"
            if exp and r.ppe:
                tp += 1
            elif exp and not r.ppe:
                fn += 1
            elif not exp and r.ppe:
                fp += 1
            else:
                tn += 1
        print(f"{path.name:32s} ratio={r.bright_ratio:.4f}  {'có' if r.ppe else 'không':5s} {mark}")
        if args.save:
            cv2.imwrite(str(args.save / path.name), annotate(img, r, params))

    total = tp + tn + fp + fn
    if total:
        print()
        print(f"Độ chính xác: {(tp + tn) / total:.1%} ({tp + tn}/{total})")
        print("Ma trận nhầm lẫn (hàng = thực tế, cột = dự đoán):")
        print("               có PPE  không PPE")
        print(f"  có PPE      {tp:7d}  {fn:9d}")
        print(f"  không PPE   {fp:7d}  {tn:9d}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
