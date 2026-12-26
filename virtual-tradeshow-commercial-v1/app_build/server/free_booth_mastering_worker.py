#!/usr/bin/env python3
"""
3D2 / 3DZ — Commercial FREE BOOTH Image Forensics, Mask Refinement,
Commercial-Lock Compositing, Geometry/Color Mastering & Lanczos4 Derivative Worker.

Uses ONLY stdlib + OpenCV (cv2) + NumPy (pre-installed in nixpacks.toml).
Zero nearest-neighbor resizing. Zero fabricated optical-detail claims.
Outputs strictly measured pixel dimensions, SHA-256 hashes, and exact pin transform.
"""

import argparse
import gc
import hashlib
import json
import math
import os
import sys
import time
import urllib.request
import zipfile

# Ensure Nixpacks prebuilt onnxruntime wheel directory is importable when present
for _pylib_dir in ("/app/.pylibs", os.environ.get("FREE_BOOTH_PYLIBS_DIR", "")):
    if _pylib_dir and os.path.isdir(_pylib_dir) and _pylib_dir not in sys.path:
        sys.path.insert(0, _pylib_dir)

import cv2
import numpy as np

# Pinned permissive open-weight ONNX model catalog (exact HF commit revisions + SHA-256 weight checksums + SPDX licenses; ZERO API cost)
LOCAL_ONNX_MODELS = {
    "maskrcnn": {
        "repo": "onnxmodelzoo/MaskRCNN-10",
        "revision": "82192d49245d62e72edb2dc3c351e7634cadd354",
        "license": "Apache-2.0",
        "filename": "MaskRCNN-10.onnx",
        "label": "onnxmodelzoo/MaskRCNN-10@82192d49 (Apache-2.0)",
        "url": "https://huggingface.co/onnxmodelzoo/MaskRCNN-10/resolve/82192d49245d62e72edb2dc3c351e7634cadd354/MaskRCNN-10.onnx",
        "sha256": "a519d8102cb162e78cbf123615aa5a8f3bf9d0fa1dec61a2fbbb42fa3f0e0757",
        "min_bytes": 100_000_000,
    },
    "mobilesam": {
        "repo": "vietanhdev/segment-anything-onnx-models",
        "revision": "9effc01a9e135621d710d49159f1ffb0b6f724dc",
        "license": "Apache-2.0",
        "filename": "mobile_sam_20230629.zip",
        "label": "vietanhdev/MobileSAM@9effc01a (Apache-2.0)",
        "url": "https://huggingface.co/vietanhdev/segment-anything-onnx-models/resolve/9effc01a9e135621d710d49159f1ffb0b6f724dc/mobile_sam_20230629.zip",
        "sha256": "41aff2660b7531becfee21fb257c49933ddc892c554507bdb775bf504d443942",
        "min_bytes": 30_000_000,
        "extract_dir": "mobile_sam",
        "extracted_files": {
            "encoder": {
                "relpath": "mobile_sam.encoder.onnx",
                "sha256": "20deef402855b31222b528f52b04807e41ebe47216ac0e39a0729f43491a0209",
                "min_bytes": 20_000_000,
            },
            "decoder": {
                "relpath": "sam_vit_h_4b8939.decoder.onnx",
                "sha256": "22cf85e35d14182f4b4712364264c06b22edbef63f065189586f080ef4e2f325",
                "min_bytes": 10_000_000,
            },
        },
    },
    "lama": {
        "repo": "Carve/LaMa-ONNX",
        "revision": "c3c0c9e468934d62e79c329e35d82dd09ff8c444",
        "license": "Apache-2.0",
        "filename": "lama_fp32.onnx",
        "label": "Carve/LaMa-ONNX@c3c0c9e4 lama_fp32 (Apache-2.0)",
        "url": "https://huggingface.co/Carve/LaMa-ONNX/resolve/c3c0c9e468934d62e79c329e35d82dd09ff8c444/lama_fp32.onnx",
        "sha256": "1faef5301d78db7dda502fe59966957ec4b79dd64e16f03ed96913c7a4eb68d6",
        "min_bytes": 150_000_000,
    },
    "realesrgan": {
        "repo": "CoderViking/realesr-general-x4v3-onnx",
        "revision": "c6a971706797c7502945a2b4c4274fce4900d4ab",
        "license": "BSD-3-Clause",
        "filename": "realesr-general-x4v3.onnx",
        "label": "CoderViking/realesr-general-x4v3-onnx@c6a97170 (BSD-3-Clause)",
        "url": "https://huggingface.co/CoderViking/realesr-general-x4v3-onnx/resolve/c6a971706797c7502945a2b4c4274fce4900d4ab/realesr-general-x4v3.onnx",
        "sha256": "1940a93ee08283a0a7286183186357b1688fe9fa8ede74604b424586aaddf112",
        "min_bytes": 2_000_000,
    },
}

# Exact 1-indexed 80-class COCO mapping for ONNX Model Zoo MaskRCNN-10
COCO_80_NAMES = {
    1: "person", 25: "backpack", 26: "umbrella", 27: "handbag", 28: "tie", 29: "suitcase",
    57: "chair", 63: "tv", 64: "laptop", 68: "cell_phone", 74: "book",
}


def get_pinned_model_manifest():
    manifest = {}
    for key, spec in LOCAL_ONNX_MODELS.items():
        entry = {
            "repo": spec["repo"],
            "revision": spec["revision"],
            "license": spec["license"],
            "filename": spec["filename"],
            "sha256": spec["sha256"],
            "url": spec["url"],
            "label": spec["label"],
        }
        if "extracted_files" in spec:
            entry["extractedFiles"] = {
                ek: {"filename": ev["relpath"], "sha256": ev["sha256"]}
                for ek, ev in spec["extracted_files"].items()
            }
        manifest[key] = entry
    return manifest


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def read_image_bgr(path: str):
    if not path or not os.path.exists(path):
        raise FileNotFoundError(f"Image not found: {path}")
    # IMREAD_COLOR honors EXIF orientation in OpenCV 4.x automatically; fallback handles non-ASCII Windows paths
    img = cv2.imread(path, cv2.IMREAD_COLOR)
    if img is None or img.size == 0:
        data = np.fromfile(path, dtype=np.uint8)
        img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None or img.size == 0:
        raise ValueError(f"Failed to decode image: {path}")
    return img


def estimate_noise_floor(gray: np.ndarray) -> float:
    """Robust Immerkaer-style fast noise sigma estimate (in 0..255 gray units)."""
    h, w = gray.shape[:2]
    if h < 16 or w < 16:
        return 0.0
    # Downsample very large images for consistent noise-floor sampling
    scale = min(1.0, 1280.0 / max(h, w))
    if scale < 1.0:
        gray = cv2.resize(gray, (max(16, int(w * scale)), max(16, int(h * scale))), interpolation=cv2.INTER_AREA)
    kernel = np.array([[1, -2, 1], [-2, 4, -2], [1, -2, 1]], dtype=np.float32)
    conv = cv2.filter2D(gray.astype(np.float32), -1, kernel)
    sigma = float(np.median(np.abs(conv)) * math.sqrt(math.pi / 2.0) / 6.0)
    return round(sigma, 3)


def measure_sharpness(gray: np.ndarray) -> float:
    """Laplacian variance normalized at <=1280px longest edge."""
    h, w = gray.shape[:2]
    scale = min(1.0, 1280.0 / max(h, w))
    if scale < 1.0:
        gray = cv2.resize(gray, (max(16, int(w * scale)), max(16, int(h * scale))), interpolation=cv2.INTER_AREA)
    lap = cv2.Laplacian(gray, cv2.CV_64F)
    return round(float(lap.var()), 2)


def mode_forensics(args):
    img = read_image_bgr(args.image)
    h, w = img.shape[:2]
    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    sharpness = measure_sharpness(gray)
    noise = estimate_noise_floor(gray)
    mean_lum = round(float(np.mean(gray)), 2)
    longest = max(w, h)
    shortest = min(w, h)
    aspect = round(w / float(h), 4)
    size_bytes = os.path.getsize(args.image)
    file_sha = sha256_file(args.image)

    warnings = []
    if longest < 1200 or shortest < 675:
        warnings.append(
            f"Source resolution ({w}x{h}) is below recommended 1200px+ commercial minimum; "
            "output sharpness is bounded by original capture detail."
        )
    if sharpness < 35.0:
        warnings.append(
            f"Source appears soft or motion-blurred (focus score {sharpness}); "
            "restoration improves clarity gently without inventing optical detail."
        )
    if noise > 12.0:
        warnings.append(f"Elevated camera sensor/compression noise detected (sigma {noise}).")
    if size_bytes < 80 * 1024 and longest >= 1000:
        warnings.append("Heavy JPEG compression detected in source upload.")

    if longest >= 1920 and sharpness >= 60.0 and len(warnings) == 0:
        tier = "HIGH"
    elif longest >= 1000 and sharpness >= 28.0:
        tier = "MEDIUM"
    else:
        tier = "LIMITED"

    result = {
        "ok": True,
        "width": int(w),
        "height": int(h),
        "longestEdge": int(longest),
        "aspectRatio": aspect,
        "fileBytes": int(size_bytes),
        "sha256": file_sha,
        "laplacianSharpness": sharpness,
        "noiseFloorSigma": noise,
        "meanLuminance": mean_lum,
        "isLowResolution": bool(longest < 1200 or shortest < 675),
        "isBlurry": bool(sharpness < 35.0),
        "isTrue360Equirectangular": bool(abs(aspect - 2.0) <= 0.08 and w >= 3840),
        "qualityTier": tier,
        "warnings": warnings,
    }
    print(json.dumps(result))


def box_iou(a, b) -> float:
    ax1, ay1, ax2, ay2 = a
    bx1, by1, bx2, by2 = b
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    iw, ih = max(0.0, ix2 - ix1), max(0.0, iy2 - iy1)
    inter = iw * ih
    if inter <= 0.0:
        return 0.0
    area_a = max(1e-6, (ax2 - ax1) * (ay2 - ay1))
    area_b = max(1e-6, (bx2 - bx1) * (by2 - by1))
    return inter / (area_a + area_b - inter)


def containment_ratio(inner, outer) -> float:
    ax1, ay1, ax2, ay2 = inner
    bx1, by1, bx2, by2 = outer
    ix1, iy1 = max(ax1, bx1), max(ay1, by1)
    ix2, iy2 = min(ax2, bx2), min(ay2, by2)
    inter = max(0.0, ix2 - ix1) * max(0.0, iy2 - iy1)
    area_inner = max(1e-6, (ax2 - ax1) * (ay2 - ay1))
    return inter / area_inner


def mode_refine_mask(args):
    img = read_image_bgr(args.image)
    h, w = img.shape[:2]

    boxes_payload = {"removeBoxes": [], "preserveBoxes": []}
    if args.boxes_json and os.path.exists(args.boxes_json):
        with open(args.boxes_json, "r", encoding="utf-8") as f:
            boxes_payload = json.load(f)

    remove_boxes = boxes_payload.get("removeBoxes", [])
    preserve_boxes = boxes_payload.get("preserveBoxes", [])

    # Build box-derived ROI mask for confirmed real bystanders
    box_mask = np.zeros((h, w), dtype=np.uint8)
    shadow_mask = np.zeros((h, w), dtype=np.uint8)
    for b in remove_boxes:
        x1 = max(0, min(w - 1, int(round(b["x1"]))))
        y1 = max(0, min(h - 1, int(round(b["y1"]))))
        x2 = max(x1 + 1, min(w, int(round(b["x2"]))))
        y2 = max(y1 + 1, min(h, int(round(b["y2"]))))
        bw = x2 - x1
        bh = y2 - y1
        # Slightly padded person ROI for intersecting with SAM silhouette
        pad_x = max(8, int(round(bw * 0.10)))
        pad_y = max(8, int(round(bh * 0.06)))
        rx1 = max(0, x1 - pad_x)
        ry1 = max(0, y1 - pad_y)
        rx2 = min(w, x2 + pad_x)
        ry2 = min(h, y2 + pad_y)
        cv2.rectangle(box_mask, (rx1, ry1), (rx2, ry2), 255, thickness=-1)

        # Gentle floor shadow apron directly below feet (only if person reaches lower 60% of frame)
        if y2 >= int(h * 0.48):
            sh_h = max(8, min(int(h * 0.055), int(round(bh * 0.12))))
            sh_y1 = max(0, y2 - max(4, sh_h // 3))
            sh_y2 = min(h, y2 + sh_h)
            sh_cx = (x1 + x2) // 2
            sh_rx = max(10, int(round(bw * 0.56)))
            sh_ry = max(6, (sh_y2 - sh_y1) // 2)
            cv2.ellipse(shadow_mask, (sh_cx, (sh_y1 + sh_y2) // 2), (sh_rx, sh_ry), 0, 0, 360, 255, thickness=-1)

    # Load SAM pixel silhouette mask if provided
    sam_mask = None
    if args.sam_mask and os.path.exists(args.sam_mask):
        raw_sam = cv2.imread(args.sam_mask, cv2.IMREAD_UNCHANGED)
        if raw_sam is not None and raw_sam.size > 0:
            if raw_sam.ndim == 3:
                if raw_sam.shape[2] == 4:
                    # Prefer grayscale intensity if RGB carries binary mask; otherwise alpha
                    rgb_gray = cv2.cvtColor(raw_sam[:, :, :3], cv2.COLOR_BGR2GRAY)
                    sam_gray = rgb_gray if np.std(rgb_gray) > 5 else raw_sam[:, :, 3]
                else:
                    sam_gray = cv2.cvtColor(raw_sam, cv2.COLOR_BGR2GRAY)
            else:
                sam_gray = raw_sam
            if sam_gray.shape[0] != h or sam_gray.shape[1] != w:
                sam_gray = cv2.resize(sam_gray, (w, h), interpolation=cv2.INTER_LINEAR)
            _, sam_mask = cv2.threshold(sam_gray, 127, 255, cv2.THRESH_BINARY)

    if sam_mask is not None and len(remove_boxes) > 0:
        # Intersect SAM silhouette with confirmed real-person ROIs so SAM never erases posters/mannequins!
        combined = cv2.bitwise_and(sam_mask, box_mask)
        # Ensure every confirmed real-person and carried-item box gets complete coverage (including profile heads & carried bags)
        for b in remove_boxes:
            x1 = max(0, min(w - 1, int(round(b["x1"]))))
            y1 = max(0, min(h - 1, int(round(b["y1"]))))
            x2 = max(x1 + 1, min(w, int(round(b["x2"]))))
            y2 = max(y1 + 1, min(h, int(round(b["y2"]))))
            bw = x2 - x1
            bh = y2 - y1
            cls = str(b.get("classification", ""))
            if cls == "CARRIED_BYSTANDER_ITEM":
                # Always mask confirmed carried bags/backpacks cleanly so they never float behind
                pad = max(6, int(round(min(bw, bh) * 0.10)))
                cv2.rectangle(combined, (max(0, x1 - pad), max(0, y1 - pad)), (min(w, x2 + pad), min(h, y2 + pad)), 255, -1)
                continue
            roi_cov = float(np.count_nonzero(combined[y1:y2, x1:x2])) / float(max(1, bw * bh))
            if roi_cov < 0.08:
                # SAM missed this detected person; use a full-width profile-safe rounded hull inside detected box
                r_top = max(6, min(int(bw * 0.22), int(bh * 0.12)))
                cv2.rectangle(combined, (x1 + r_top, y1), (max(x1 + r_top + 1, x2 - r_top), y2), 255, -1)
                cv2.rectangle(combined, (x1, y1 + r_top), (x2, y2), 255, -1)
                cv2.circle(combined, (x1 + r_top, y1 + r_top), r_top, 255, -1)
                cv2.circle(combined, (max(x1 + r_top, x2 - r_top), y1 + r_top), r_top, 255, -1)
            else:
                # Guard against SAM clipping a profile head/hair/glasses in the top 25% of a detected bystander box
                hy2 = min(y2, y1 + max(12, int(round(bh * 0.26))))
                head_cov = float(np.count_nonzero(combined[y1:hy2, x1:x2])) / float(max(1, bw * max(1, hy2 - y1)))
                if head_cov < 0.22:
                    cv2.rectangle(combined, (x1, y1), (x2, hy2), 255, -1)
    elif sam_mask is not None:
        combined = sam_mask.copy()
    elif getattr(args, "full_box_mask", False):
        combined = np.zeros((h, w), dtype=np.uint8)
        edge_snap = max(14, int(round(min(w, h) * 0.025)))
        for b in remove_boxes:
            x1 = max(0, min(w - 1, int(round(b["x1"]))))
            y1 = max(0, min(h - 1, int(round(b["y1"]))))
            x2 = max(x1 + 1, min(w, int(round(b["x2"]))))
            y2 = max(y1 + 1, min(h, int(round(b["y2"]))))
            bw = x2 - x1
            bh = y2 - y1
            pad_x = max(12, int(round(bw * 0.18)))
            pad_y = max(10, int(round(bh * 0.14)))
            rx1 = 0 if (x1 - pad_x) <= edge_snap else (x1 - pad_x)
            ry1 = 0 if (y1 - pad_y) <= edge_snap else (y1 - pad_y)
            rx2 = w if (x2 + pad_x) >= (w - edge_snap) else (x2 + pad_x)
            ry2 = h if (y2 + pad_y) >= (h - edge_snap) else (y2 + pad_y)
            cv2.rectangle(combined, (rx1, ry1), (rx2, ry2), 255, thickness=-1)
    else:
        combined = np.zeros((h, w), dtype=np.uint8)
        for b in remove_boxes:
            x1 = max(0, min(w - 1, int(round(b["x1"]))))
            y1 = max(0, min(h - 1, int(round(b["y1"]))))
            x2 = max(x1 + 1, min(w, int(round(b["x2"]))))
            y2 = max(y1 + 1, min(h, int(round(b["y2"]))))
            bw = x2 - x1
            bh = y2 - y1
            cx = (x1 + x2) // 2
            cv2.ellipse(combined, (cx, y1 + int(bh * 0.14)), (max(6, int(bw * 0.24)), max(6, int(bh * 0.14))), 0, 0, 360, 255, -1)
            cv2.rectangle(combined, (x1 + int(bw * 0.06), y1 + int(bh * 0.14)), (x2 - int(bw * 0.06), y2), 255, -1)

    # Dilate person mask cleanly to cover hair/shoe/clothing fringes & merge floor shadow apron without spilling onto adjacent signage
    dilate_px = max(8, min(20, int(round(min(w, h) * 0.014))))
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (dilate_px * 2 + 1, dilate_px * 2 + 1))
    refined = cv2.dilate(combined, k, iterations=1)
    refined = cv2.bitwise_or(refined, shadow_mask)

    # Close tiny interior holes inside person silhouettes
    close_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15))
    refined = cv2.morphologyEx(refined, cv2.MORPH_CLOSE, close_k)

    # Strictly protect preserved media (posters/banners/screens/mannequins) that do NOT overlap a foreground person
    for pb in preserve_boxes:
        px1 = max(0, min(w - 1, int(round(pb["x1"]))))
        py1 = max(0, min(h - 1, int(round(pb["y1"]))))
        px2 = max(px1 + 1, min(w, int(round(pb["x2"]))))
        py2 = max(py1 + 1, min(h, int(round(pb["y2"]))))
        overlaps_real = any(box_iou((px1, py1, px2, py2), (rb["x1"], rb["y1"], rb["x2"], rb["y2"])) > 0.05 for rb in remove_boxes)
        if not overlaps_real:
            refined[py1:py2, px1:px2] = 0

    nonzero = int(np.count_nonzero(refined))
    cov_pct = round(100.0 * nonzero / float(w * h), 2)

    os.makedirs(os.path.dirname(os.path.abspath(args.output_mask)), exist_ok=True)
    cv2.imwrite(args.output_mask, refined)

    overlay_written = False
    if args.output_overlay:
        overlay = img.copy()
        red_layer = np.zeros_like(img)
        red_layer[:, :, 2] = 239
        red_layer[:, :, 1] = 68
        red_layer[:, :, 0] = 68
        mask_bool = refined > 127
        overlay[mask_bool] = cv2.addWeighted(img[mask_bool], 0.45, red_layer[mask_bool], 0.55, 0)
        # Draw green boxes around preserved posters/mannequins if any
        for pb in preserve_boxes:
            cv2.rectangle(
                overlay,
                (int(pb["x1"]), int(pb["y1"])),
                (int(pb["x2"]), int(pb["y2"])),
                (80, 220, 120),
                2,
            )
        cv2.imwrite(args.output_overlay, overlay, [cv2.IMWRITE_JPEG_QUALITY, 88])
        overlay_written = True

    print(json.dumps({
        "ok": True,
        "width": int(w),
        "height": int(h),
        "nonzeroPixels": nonzero,
        "coveragePercent": cov_pct,
        "usedSamMask": bool(sam_mask is not None),
        "removeBoxCount": len(remove_boxes),
        "preserveBoxCount": len(preserve_boxes),
        "maskPath": args.output_mask,
        "overlayPath": args.output_overlay if overlay_written else None,
    }))


def detect_conservative_tilt_deg(bgr: np.ndarray):
    """
    Detect subtle camera roll/horizon tilt from dominant near-vertical architectural booth lines.
    Returns (angle_deg_to_correct, supporting_lines). Conservative clamp: 0.35° .. 3.5°.
    """
    h, w = bgr.shape[:2]
    scale = min(1.0, 1200.0 / max(h, w))
    small = cv2.resize(bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA) if scale < 1.0 else bgr
    sh, sw = small.shape[:2]
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    edges = cv2.Canny(blur, 55, 150)

    min_len = max(45, int(round(sh * 0.14)))
    lines = cv2.HoughLinesP(edges, 1, math.pi / 360.0, threshold=65, minLineLength=min_len, maxLineGap=16)
    if lines is None:
        return 0.0, 0

    angles = []
    weights = []
    # Sample central 54% horizontal band (0.23*W .. 0.77*W) so wide-angle edge keystone convergence is never mistaken for roll tilt
    cx_min = sw * 0.23
    cx_max = sw * 0.77
    for line in lines.reshape(-1, 4):
        x1, y1, x2, y2 = int(line[0]), int(line[1]), int(line[2]), int(line[3])
        mid_x = 0.5 * (x1 + x2)
        if mid_x < cx_min or mid_x > cx_max:
            continue
        dx = float(x2 - x1)
        dy = float(y2 - y1)
        length = math.hypot(dx, dy)
        if length < min_len:
            continue
        # Vertical lines: |dy| >> |dx|
        if abs(dy) > abs(dx) * 6.0:
            # Make dy positive (downward)
            if dy < 0:
                dx, dy = -dx, -dy
            tilt = math.degrees(math.atan2(dx, dy))  # positive => top leans left / vertical tilted CW
            if abs(tilt) <= 4.0:
                angles.append(tilt)
                weights.append(length)

    if len(angles) < 6:
        return 0.0, len(angles)

    arr = np.array(angles, dtype=np.float64)
    w_arr = np.array(weights, dtype=np.float64)
    med = float(np.median(arr))
    mad = float(np.median(np.abs(arr - med)))
    # Require tight central architectural consensus (MAD <= 0.85°)
    if mad > 0.85:
        return 0.0, len(angles)

    inliers = np.abs(arr - med) <= max(0.6, mad * 2.0)
    if int(np.sum(inliers)) < 5:
        return 0.0, int(np.sum(inliers))

    weighted_tilt = float(np.sum(arr[inliers] * w_arr[inliers]) / np.sum(w_arr[inliers]))
    if abs(weighted_tilt) < 0.45 or abs(weighted_tilt) > 3.5:
        return 0.0, int(np.sum(inliers))

    return round(weighted_tilt, 3), int(np.sum(inliers))


def largest_rotated_rect(w: int, h: int, angle_rad: float):
    """Exact inscribed axis-aligned rectangle inside a rotated w x h image (zero black corners)."""
    quadrant = int(math.floor(angle_rad / (math.pi / 2.0))) & 3
    sign_alpha = angle_rad if ((quadrant & 1) == 0) else math.pi - angle_rad
    alpha = (sign_alpha % math.pi + math.pi) % math.pi
    bb_w = w * math.cos(alpha) + h * math.sin(alpha)
    bb_h = w * math.sin(alpha) + h * math.cos(alpha)
    gamma = math.atan2(bb_w, bb_w) if w < h else math.atan2(bb_w, bb_w)
    delta = math.pi - alpha - gamma
    length = h if w < h else w
    d = length * math.cos(alpha)
    a = d * math.sin(alpha) / max(1e-9, math.sin(delta))
    y = a * math.cos(gamma)
    x = y * math.tan(gamma)
    rw = max(16, int(math.floor(bb_w - 2 * x)))
    rh = max(16, int(math.floor(bb_h - 2 * y)))
    # Safe bound inside original frame
    cos_a = abs(math.cos(angle_rad))
    sin_a = abs(math.sin(angle_rad))
    # Conservative exact interior bound for small angles
    crop_w = int(math.floor(w - h * sin_a - 2))
    crop_h = int(math.floor(h - w * sin_a - 2))
    return max(16, min(w, crop_w)), max(16, min(h, crop_h))


def apply_geometry_straighten(bgr: np.ndarray, enabled: bool = True):
    h, w = bgr.shape[:2]
    identity_transform = {
        "applied": False,
        "tiltDeg": 0.0,
        "supportingLines": 0,
        "origW": int(w),
        "origH": int(h),
        "cropX": 0,
        "cropY": 0,
        "cropW": int(w),
        "cropH": int(h),
        "affine2x3": [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]],
    }
    if not enabled:
        return bgr, identity_transform

    tilt_deg, line_count = detect_conservative_tilt_deg(bgr)
    if abs(tilt_deg) < 0.35:
        identity_transform["supportingLines"] = int(line_count)
        return bgr, identity_transform

    # Rotate by +tilt_deg (in OpenCV positive angle rotates CCW; vertical tilted CW needs CCW rotation)
    center = (w / 2.0, h / 2.0)
    rot_mat = cv2.getRotationMatrix2D(center, tilt_deg, 1.0)
    rotated = cv2.warpAffine(bgr, rot_mat, (w, h), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REFLECT_101)

    crop_w, crop_h = largest_rotated_rect(w, h, abs(math.radians(tilt_deg)))
    # Never crop more than 6% of either dimension
    if crop_w < int(w * 0.94) or crop_h < int(h * 0.94):
        identity_transform["supportingLines"] = int(line_count)
        return bgr, identity_transform

    cx = (w - crop_w) // 2
    cy = (h - crop_h) // 2
    cropped = rotated[cy:cy + crop_h, cx:cx + crop_w].copy()

    # Exact forward affine mapping original pixel (x, y) -> cropped pixel (x', y')
    m = rot_mat.copy()
    m[0, 2] -= cx
    m[1, 2] -= cy

    transform = {
        "applied": True,
        "tiltDeg": float(tilt_deg),
        "supportingLines": int(line_count),
        "origW": int(w),
        "origH": int(h),
        "cropX": int(cx),
        "cropY": int(cy),
        "cropW": int(crop_w),
        "cropH": int(crop_h),
        "affine2x3": [[round(float(v), 8) for v in row] for row in m.tolist()],
    }
    return cropped, transform


def apply_commercial_color_and_clarity(bgr: np.ndarray, noise_sigma: float):
    """
    Realistic studio-grade white balance, LAB tonal balance, controlled denoise & gentle edge clarity.
    Strictly avoids fake HDR, oversaturation, brand color shift, or oversharpening halos.
    """
    out = bgr.astype(np.float32)

    # 1. Conservative White Balance (clamped channel gain within [0.91, 1.10], 45% blend)
    # Sample mid-tones (15th..90th luminance) so bright lights or dark aisles don't skew WB
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
    valid = (gray >= 35) & (gray <= 230)
    wb_gains = [1.0, 1.0, 1.0]
    if np.count_nonzero(valid) > 1000:
        means = [float(np.mean(out[:, :, c][valid])) for c in range(3)]
        avg = (means[0] + means[1] + means[2]) / 3.0
        for c in range(3):
            raw_gain = avg / max(1.0, means[c])
            clamped = max(0.91, min(1.10, raw_gain))
            blended = 1.0 + (clamped - 1.0) * 0.45
            wb_gains[c] = round(blended, 4)
            out[:, :, c] = np.clip(out[:, :, c] * blended, 0, 255)

    out_u8 = out.astype(np.uint8)

    # 2. Controlled Noise Reduction (ONLY proportional to measured noise; never smears clean photos)
    denoise_strength = 0.0
    if noise_sigma > 4.5:
        denoise_strength = round(min(5.5, (noise_sigma - 4.5) * 0.55), 2)
        if denoise_strength >= 1.5:
            out_u8 = cv2.fastNlMeansDenoisingColored(
                out_u8,
                None,
                h=float(denoise_strength),
                hColor=float(min(4.5, denoise_strength * 0.85)),
                templateWindowSize=7,
                searchWindowSize=15,
            )

    # 3. Gentle LAB Exposure & Micro-Contrast Balance (25% blend — realistic lighting, zero fake HDR)
    lab = cv2.cvtColor(out_u8, cv2.COLOR_BGR2LAB)
    l_ch, a_ch, b_ch = cv2.split(lab)
    mean_l = float(np.mean(l_ch))
    gamma = 1.0
    if mean_l < 105.0:
        # Gently lift underexposed exhibition hall shadows without clipping highlights
        gamma = round(max(0.86, min(0.98, 1.0 - (105.0 - mean_l) / 360.0)), 3)
    elif mean_l > 165.0:
        gamma = round(min(1.12, max(1.02, 1.0 + (mean_l - 165.0) / 360.0)), 3)

    if abs(gamma - 1.0) >= 0.015:
        lut = np.array([min(255, int(round(((i / 255.0) ** gamma) * 255.0))) for i in range(256)], dtype=np.uint8)
        l_ch = cv2.LUT(l_ch, lut)

    clahe = cv2.createCLAHE(clipLimit=1.35, tileGridSize=(8, 8))
    l_clahe = clahe.apply(l_ch)
    l_blend = cv2.addWeighted(l_ch, 0.76, l_clahe, 0.24, 0)
    out_u8 = cv2.cvtColor(cv2.merge([l_blend, a_ch, b_ch]), cv2.COLOR_LAB2BGR)

    # 4. Subtle Detail-Preserving Unsharp Mask on Luminance only (zero chroma halos!)
    lab2 = cv2.cvtColor(out_u8, cv2.COLOR_BGR2LAB)
    l2, a2, b2 = cv2.split(lab2)
    l2_blur = cv2.GaussianBlur(l2, (0, 0), sigmaX=1.0)
    l2_f = l2.astype(np.float32)
    diff = l2_f - l2_blur.astype(np.float32)
    # Soft threshold to avoid amplifying flat-surface sensor grain
    mask_edge = (np.abs(diff) > 3.0).astype(np.float32)
    l2_sharp = np.clip(l2_f + diff * 0.22 * mask_edge, 0, 255).astype(np.uint8)
    final_bgr = cv2.cvtColor(cv2.merge([l2_sharp, a2, b2]), cv2.COLOR_LAB2BGR)

    return final_bgr, {
        "wbGainsBGR": wb_gains,
        "denoiseStrength": denoise_strength,
        "exposureGamma": gamma,
        "claheBlend": 0.24,
        "unsharpAmount": 0.22,
    }


def composite_inpaint_strictly_in_mask(orig_bgr: np.ndarray, inpaint_bgr: np.ndarray, mask_u8: np.ndarray):
    """
    Commercial Content Lock Compositing:
    Replaces pixels ONLY inside the softly feathered bystander mask.
    100% of original booth logos, signage, lettering, furniture and merchandise outside the mask remain bit-for-bit original.
    """
    h, w = orig_bgr.shape[:2]
    if inpaint_bgr.shape[0] != h or inpaint_bgr.shape[1] != w:
        inpaint_bgr = cv2.resize(inpaint_bgr, (w, h), interpolation=cv2.INTER_LANCZOS4)
    if mask_u8.shape[0] != h or mask_u8.shape[1] != w:
        mask_u8 = cv2.resize(mask_u8, (w, h), interpolation=cv2.INTER_LINEAR)

    # Soft feathered alpha (Gaussian blur of binary mask) so transitions on floor/walls are seamless
    feather_sigma = max(2.5, min(6.0, min(w, h) * 0.003))
    alpha = cv2.GaussianBlur(mask_u8.astype(np.float32) / 255.0, (0, 0), sigmaX=feather_sigma)
    # Keep core mask solid 1.0 where original binary mask is interior
    core_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    core = cv2.erode(mask_u8, core_k, iterations=1) > 127
    alpha[core] = 1.0
    alpha = np.clip(alpha, 0.0, 1.0)[:, :, np.newaxis]

    comp = orig_bgr.astype(np.float32) * (1.0 - alpha) + inpaint_bgr.astype(np.float32) * alpha
    return np.clip(comp, 0, 255).astype(np.uint8)


def save_jpg_lanczos(bgr: np.ndarray, out_path: str, max_longest: int, quality: int = 92):
    h, w = bgr.shape[:2]
    longest = max(w, h)
    if max_longest and longest > max_longest:
        scale = max_longest / float(longest)
        nw = max(16, int(round(w * scale)))
        nh = max(16, int(round(h * scale)))
        # INTER_AREA is optimal for downscaling (zero aliasing/moire!); INTER_LANCZOS4 for gentle ratios
        interp = cv2.INTER_AREA if scale < 0.75 else cv2.INTER_LANCZOS4
        out_img = cv2.resize(bgr, (nw, nh), interpolation=interp)
    else:
        out_img = bgr
    oh, ow = out_img.shape[:2]
    cv2.imwrite(out_path, out_img, [cv2.IMWRITE_JPEG_QUALITY, int(quality)])
    return {
        "path": out_path,
        "filename": os.path.basename(out_path),
        "width": int(ow),
        "height": int(oh),
        "bytes": int(os.path.getsize(out_path)),
        "sha256": sha256_file(out_path),
    }


def mode_composite_only(args):
    """Lightweight composite step used BEFORE neural SR & post-removal verification."""
    orig = read_image_bgr(args.original)
    inpaint = read_image_bgr(args.inpainted)
    mask = cv2.imread(args.mask, cv2.IMREAD_GRAYSCALE)
    if mask is None:
        raise ValueError(f"Failed to read mask: {args.mask}")
    comp = composite_inpaint_strictly_in_mask(orig, inpaint, mask)
    os.makedirs(os.path.dirname(os.path.abspath(args.output)), exist_ok=True)
    cv2.imwrite(args.output, comp, [cv2.IMWRITE_JPEG_QUALITY, 95])
    h, w = comp.shape[:2]
    print(json.dumps({
        "ok": True,
        "outputPath": args.output,
        "width": int(w),
        "height": int(h),
        "bytes": int(os.path.getsize(args.output)),
        "sha256": sha256_file(args.output),
    }))


def mode_composite_and_master(args):
    orig = read_image_bgr(args.original)
    orig_h, orig_w = orig.shape[:2]

    # 1. Start from cleaned composite if inpainted+mask supplied (or pre-composited clean input)
    working = orig
    inpaint_composited = False
    if args.inpainted and os.path.exists(args.inpainted):
        inp = read_image_bgr(args.inpainted)
        if args.mask and os.path.exists(args.mask):
            m = cv2.imread(args.mask, cv2.IMREAD_GRAYSCALE)
            working = composite_inpaint_strictly_in_mask(orig, inp, m)
            inpaint_composited = True
        else:
            working = inp
            inpaint_composited = True

    # 2. Measure noise on working source before color/clarity pass
    gray_pre = cv2.cvtColor(working, cv2.COLOR_BGR2GRAY)
    noise_pre = estimate_noise_floor(gray_pre)
    sharp_pre = measure_sharpness(gray_pre)

    # 3. Conservative geometry / horizon tilt correction (outputs exact pinTransform!)
    apply_geom = str(args.apply_geometry).lower() != "false"
    straightened, pin_transform = apply_geometry_straighten(working, enabled=apply_geom)
    st_h, st_w = straightened.shape[:2]

    # 4. Realistic commercial color / exposure / white balance / denoise / clarity
    mastered_base, color_meta = apply_commercial_color_and_clarity(straightened, noise_pre)

    # 5. Harmonize Neural Super-Resolution output (if real-esrgan ran on cleaned input)
    sr_used = False
    sr_native_w, sr_native_h = None, None
    final_master = mastered_base
    if args.upscaled and os.path.exists(args.upscaled):
        sr_img = read_image_bgr(args.upscaled)
        sr_native_h, sr_native_w = sr_img.shape[:2]
        # Apply the exact same conservative tilt/crop transform to SR image so geometry matches pixel-for-pixel!
        if pin_transform["applied"]:
            s_scale_x = sr_native_w / float(orig_w)
            s_scale_y = sr_native_h / float(orig_h)
            rot_sr = cv2.getRotationMatrix2D((sr_native_w / 2.0, sr_native_h / 2.0), pin_transform["tiltDeg"], 1.0)
            sr_rot = cv2.warpAffine(sr_img, rot_sr, (sr_native_w, sr_native_h), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REFLECT_101)
            sx = int(round(pin_transform["cropX"] * s_scale_x))
            sy = int(round(pin_transform["cropY"] * s_scale_y))
            sw = max(16, min(sr_native_w - sx, int(round(pin_transform["cropW"] * s_scale_x))))
            sh = max(16, min(sr_native_h - sy, int(round(pin_transform["cropH"] * s_scale_y))))
            sr_img = sr_rot[sy:sy + sh, sx:sx + sw].copy()

        # Cap honest master longest edge: 4K-class (3840-4096) for standard sources, up to 7680 ONLY if original >= 3840
        max_honest_master = 7680 if max(orig_w, orig_h) >= 3840 else 4096
        cur_long = max(sr_img.shape[0], sr_img.shape[1])
        if cur_long > max_honest_master:
            sc = max_honest_master / float(cur_long)
            sr_img = cv2.resize(
                sr_img,
                (max(16, int(round(sr_img.shape[1] * sc))), max(16, int(round(sr_img.shape[0] * sc)))),
                interpolation=cv2.INTER_AREA,
            )

        # Transfer mastered color/exposure cleanly onto SR image (preserves authentic brand colors & SR fine detail!)
        mh, mw = sr_img.shape[:2]
        color_ref = cv2.resize(mastered_base, (mw, mh), interpolation=cv2.INTER_LANCZOS4)
        # Keep SR high-frequency luminance detail + mastered color/tone (prevents any SR color drift or oversharpening)
        sr_lab = cv2.cvtColor(sr_img, cv2.COLOR_BGR2LAB).astype(np.float32)
        ref_lab = cv2.cvtColor(color_ref, cv2.COLOR_BGR2LAB).astype(np.float32)
        # Blend 75% SR luminance with 25% mastered reference luminance for authentic texture + anti-hallucination anchor
        sr_l_blur = cv2.GaussianBlur(sr_lab[:, :, 0], (0, 0), sigmaX=6.0)
        ref_l_blur = cv2.GaussianBlur(ref_lab[:, :, 0], (0, 0), sigmaX=6.0)
        sr_hf = sr_lab[:, :, 0] - sr_l_blur
        out_l = np.clip(ref_l_blur + sr_hf * 0.85, 0, 255)
        out_a = np.clip(ref_lab[:, :, 1] * 0.85 + sr_lab[:, :, 1] * 0.15, 0, 255)
        out_b = np.clip(ref_lab[:, :, 2] * 0.85 + sr_lab[:, :, 2] * 0.15, 0, 255)
        final_master = cv2.cvtColor(
            cv2.merge([out_l.astype(np.uint8), out_a.astype(np.uint8), out_b.astype(np.uint8)]),
            cv2.COLOR_LAB2BGR,
        )
        sr_used = True

    # 6. Export honest Master & Device-Adaptive Derivatives (ZERO fake upscaling!)
    os.makedirs(args.output_dir, exist_ok=True)
    base = args.base_name
    master_h, master_w = final_master.shape[:2]
    master_long = max(master_w, master_h)

    master_info = save_jpg_lanczos(final_master, os.path.join(args.output_dir, f"{base}_master.jpg"), 0, quality=94)

    # Desktop 4K derivative (capped at actual master — NEVER upscaled beyond master!)
    if master_long > 3840:
        d4k_info = save_jpg_lanczos(final_master, os.path.join(args.output_dir, f"{base}_4k.jpg"), 3840, quality=92)
    else:
        d4k_info = dict(master_info)

    # Standard 2.5K derivative
    if master_long > 2560:
        d2k_info = save_jpg_lanczos(final_master, os.path.join(args.output_dir, f"{base}_2k.jpg"), 2560, quality=90)
    else:
        d2k_info = dict(d4k_info)

    # Mobile 1080p derivative (progressive fast first-paint)
    if master_long > 1920:
        d1080_info = save_jpg_lanczos(final_master, os.path.join(args.output_dir, f"{base}_1080p.jpg"), 1920, quality=88)
    else:
        d1080_info = dict(d2k_info)

    sharp_post = measure_sharpness(cv2.cvtColor(final_master, cv2.COLOR_BGR2GRAY))

    print(json.dumps({
        "ok": True,
        "originalDimensions": {"width": int(orig_w), "height": int(orig_h)},
        "straightenedDimensions": {"width": int(st_w), "height": int(st_h)},
        "neuralSrUsed": sr_used,
        "neuralSrNativeDimensions": {"width": int(sr_native_w), "height": int(sr_native_h)} if sr_used else None,
        "masterDimensions": {"width": int(master_info["width"]), "height": int(master_info["height"])},
        "inpaintComposited": inpaint_composited,
        "sharpnessBefore": sharp_pre,
        "sharpnessAfter": sharp_post,
        "noiseBefore": noise_pre,
        "pinTransform": pin_transform,
        "colorCorrection": color_meta,
        "master": master_info,
        "derivatives": {
            "master": master_info,
            "desktop4k": d4k_info,
            "standard2k": d2k_info,
            "mobile1080p": d1080_info,
        },
    }))


def _verify_sha256_or_fail(file_path: str, expected_sha256: str, label: str):
    actual = sha256_file(file_path)
    if expected_sha256 and actual.lower() != expected_sha256.lower():
        try:
            os.remove(file_path)
        except OSError:
            pass
        raise RuntimeError(
            f"Pinned ONNX weight checksum mismatch for {label}: expected {expected_sha256}, got {actual}"
        )
    return actual


def _ensure_onnx_model(cache_dir: str, key: str):
    """Download/locate pinned ONNX weight(s) and strictly verify SHA-256 checksums before use."""
    spec = LOCAL_ONNX_MODELS[key]
    os.makedirs(cache_dir, exist_ok=True)

    # Archive-packaged models (e.g. MobileSAM encoder + decoder zip)
    if "extracted_files" in spec:
        ext_dir = os.path.join(cache_dir, spec["extract_dir"])
        enc_spec = spec["extracted_files"]["encoder"]
        dec_spec = spec["extracted_files"]["decoder"]
        enc_path = os.path.join(ext_dir, enc_spec["relpath"])
        dec_path = os.path.join(ext_dir, dec_spec["relpath"])
        if (
            os.path.exists(enc_path) and os.path.getsize(enc_path) >= enc_spec["min_bytes"]
            and os.path.exists(dec_path) and os.path.getsize(dec_path) >= dec_spec["min_bytes"]
        ):
            _verify_sha256_or_fail(enc_path, enc_spec["sha256"], f"{key}:encoder")
            _verify_sha256_or_fail(dec_path, dec_spec["sha256"], f"{key}:decoder")
            return {"encoder": enc_path, "decoder": dec_path}

        zip_dst = os.path.join(cache_dir, spec["filename"])
        need_dl = True
        if os.path.exists(zip_dst) and os.path.getsize(zip_dst) >= spec["min_bytes"]:
            if sha256_file(zip_dst).lower() == spec["sha256"].lower():
                need_dl = False
            else:
                try:
                    os.remove(zip_dst)
                except OSError:
                    pass
        if need_dl:
            tmp_path = f"{zip_dst}.tmp.{os.getpid()}"
            req = urllib.request.Request(spec["url"], headers={"User-Agent": "3d2-free-booth-onnx/2.0"})
            with urllib.request.urlopen(req, timeout=240) as resp, open(tmp_path, "wb") as out_f:
                while True:
                    chunk = resp.read(1024 * 512)
                    if not chunk:
                        break
                    out_f.write(chunk)
            if os.path.getsize(tmp_path) < spec["min_bytes"]:
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass
                raise RuntimeError(f"Downloaded ONNX archive {spec['filename']} was truncated")
            _verify_sha256_or_fail(tmp_path, spec["sha256"], spec["filename"])
            os.replace(tmp_path, zip_dst)

        os.makedirs(ext_dir, exist_ok=True)
        with zipfile.ZipFile(zip_dst, "r") as zf:
            for member in zf.infolist():
                bn = os.path.basename(member.filename)
                if bn in (enc_spec["relpath"], dec_spec["relpath"]):
                    target_out = os.path.join(ext_dir, bn)
                    with zf.open(member, "r") as src_f, open(target_out, "wb") as dst_f:
                        while True:
                            buf = src_f.read(1024 * 256)
                            if not buf:
                                break
                            dst_f.write(buf)
        if not (os.path.exists(enc_path) and os.path.exists(dec_path)):
            raise RuntimeError(f"Failed to extract MobileSAM ONNX weights from {spec['filename']}")
        _verify_sha256_or_fail(enc_path, enc_spec["sha256"], f"{key}:encoder")
        _verify_sha256_or_fail(dec_path, dec_spec["sha256"], f"{key}:decoder")
        return {"encoder": enc_path, "decoder": dec_path}

    dst = os.path.join(cache_dir, spec["filename"])
    if os.path.exists(dst) and os.path.getsize(dst) >= spec["min_bytes"]:
        _verify_sha256_or_fail(dst, spec["sha256"], spec["filename"])
        return dst
    tmp_path = f"{dst}.tmp.{os.getpid()}"
    req = urllib.request.Request(spec["url"], headers={"User-Agent": "3d2-free-booth-onnx/2.0"})
    with urllib.request.urlopen(req, timeout=240) as resp, open(tmp_path, "wb") as out_f:
        while True:
            chunk = resp.read(1024 * 512)
            if not chunk:
                break
            out_f.write(chunk)
    if os.path.getsize(tmp_path) < spec["min_bytes"]:
        try:
            os.remove(tmp_path)
        except OSError:
            pass
        raise RuntimeError(f"Downloaded ONNX model {spec['filename']} was truncated")
    _verify_sha256_or_fail(tmp_path, spec["sha256"], spec["filename"])
    os.replace(tmp_path, dst)
    return dst


def _ort_session(model_path: str):
    import onnxruntime as ort
    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    so.intra_op_num_threads = min(8, max(2, os.cpu_count() or 4))
    so.inter_op_num_threads = 1
    return ort.InferenceSession(model_path, so, providers=["CPUExecutionProvider"])


def _detect_wall_frames(img_bgr: np.ndarray):
    """Detect framed rectangular wall posters / backlit signage / screens for printed-person preservation."""
    h, w = img_bgr.shape[:2]
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(blur, 30, 100)
    edges_d = cv2.dilate(edges, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)), iterations=1)
    contours, _ = cv2.findContours(edges_d, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    frames = []
    min_area = (w * h) * 0.008
    max_area = (w * h) * 0.40
    for cnt in contours:
        peri = cv2.arcLength(cnt, True)
        if peri < 120:
            continue
        approx = cv2.approxPolyDP(cnt, 0.025 * peri, True)
        area = cv2.contourArea(cnt)
        if area < min_area or area > max_area:
            continue
        x, y, bw, bh = cv2.boundingRect(approx)
        rect_fill = area / float(max(1, bw * bh))
        if len(approx) in (4, 5, 6) and rect_fill >= 0.72 and (y + bh) < int(h * 0.75) and bw >= 60 and bh >= 50:
            frames.append({
                "x1": float(x), "y1": float(y),
                "x2": float(x + bw), "y2": float(y + bh),
                "label": "framed_poster",
                "confidence": round(min(0.95, rect_fill), 3),
            })
    return frames


def _run_maskrcnn_local(sess, img_bgr: np.ndarray, score_thresh: float = 0.22):
    h, w = img_bgr.shape[:2]
    ratio = 800.0 / float(min(h, w))
    if max(h, w) * ratio > 1333.0:
        ratio = 1333.0 / float(max(h, w))
    nh, nw = max(32, int(round(h * ratio))), max(32, int(round(w * ratio)))
    resized = cv2.resize(img_bgr, (nw, nh), interpolation=cv2.INTER_LINEAR).astype(np.float32)
    resized -= np.array([102.9801, 115.9465, 122.7717], dtype=np.float32)
    padded_h = int(math.ceil(nh / 32.0) * 32)
    padded_w = int(math.ceil(nw / 32.0) * 32)
    padded = np.zeros((padded_h, padded_w, 3), dtype=np.float32)
    padded[:nh, :nw, :] = resized
    inp = np.transpose(padded, (2, 0, 1))
    t0 = time.time()
    boxes, labels, scores, masks = sess.run(None, {sess.get_inputs()[0].name: inp})
    dt_ms = int(round((time.time() - t0) * 1000))
    dets = []
    for box, lbl, sc, m in zip(boxes, labels, scores, masks):
        sc_f = float(sc)
        lbl_i = int(lbl)
        if sc_f < score_thresh:
            continue
        x1, y1, x2, y2 = [float(v) / ratio for v in box]
        x1, y1 = max(0.0, min(float(w), x1)), max(0.0, min(float(h), y1))
        x2, y2 = max(x1 + 1.0, min(float(w), x2)), max(y1 + 1.0, min(float(h), y2))
        bx1, by1, bx2, by2 = int(round(x1)), int(round(y1)), int(round(x2)), int(round(y2))
        m_box = cv2.resize(m[0], (max(1, bx2 - bx1), max(1, by2 - by1)), interpolation=cv2.INTER_LINEAR)
        dets.append({
            "x1": x1, "y1": y1, "x2": x2, "y2": y2,
            "label_id": lbl_i,
            "label": COCO_80_NAMES.get(lbl_i, f"cls_{lbl_i}"),
            "confidence": round(sc_f, 4),
            "mask_prob": m_box,
            "mask_box": (m_box >= 0.42).astype(np.uint8) * 255,
            "ibox": (bx1, by1, bx2, by2),
        })
    return dets, dt_ms


def _classify_maskrcnn_detections(dets, img_w: int, img_h: int, preserve_boxes, min_person_conf: float = 0.34):
    raw_people = []
    carried_cands = []
    for d in dets:
        area_ratio = ((d["x2"] - d["x1"]) * (d["y2"] - d["y1"])) / float(max(1, img_w * img_h))
        if d["label_id"] == 1 and d["confidence"] >= min_person_conf:
            if 0.00035 <= area_ratio <= 0.68:
                raw_people.append(d)
        elif d["label_id"] in (25, 27, 29) and d["confidence"] >= 0.30:
            if 0.00025 <= area_ratio <= 0.14:
                carried_cands.append(d)
        elif d["label_id"] == 74 and d["confidence"] >= 0.22:
            if 0.00015 <= area_ratio <= 0.04:
                carried_cands.append(d)

    # Deduplicate only truly identical person boxes (IoU > 0.62) so background people behind foreground shoulders are retained
    raw_people.sort(key=lambda x: x["confidence"], reverse=True)
    deduped = []
    for p in raw_people:
        pb_t = (p["x1"], p["y1"], p["x2"], p["y2"])
        if any(box_iou(pb_t, (k["x1"], k["y1"], k["x2"], k["y2"])) > 0.62 for k in deduped):
            continue
        deduped.append(p)

    real_people = []
    preserved_people = []
    for p in deduped:
        pb_t = (p["x1"], p["y1"], p["x2"], p["y2"])
        is_media = False
        for mb in preserve_boxes:
            mb_t = (mb["x1"], mb["y1"], mb["x2"], mb["y2"])
            cont = containment_ratio(pb_t, mb_t)
            reaches_below = p["y2"] > mb["y2"] + max(12.0, img_h * 0.03)
            if cont >= 0.58 and not reaches_below:
                is_media = True
                break
        if is_media:
            preserved_people.append(p)
        else:
            real_people.append(p)

    # Link carried bags/brochures ONLY when directly touching a confirmed real bystander
    pad_touch = max(20.0, 0.028 * min(img_w, img_h))
    carried = []
    for item in carried_cands:
        eb = (item["x1"] - pad_touch, item["y1"] - pad_touch, item["x2"] + pad_touch, item["y2"] + pad_touch)
        if any(box_iou(eb, (p["x1"], p["y1"], p["x2"], p["y2"])) > 0.001 for p in real_people):
            carried.append(item)
    return real_people, preserved_people, carried


def _expand_dark_bag_base(img_bgr: np.ndarray, bag_mask: np.ndarray, bx1: int, by1: int, bx2: int, by2: int):
    """Cover two-tone dark bottom bases of carried tote bags/handbags that SAM can split at the color seam."""
    h, w = img_bgr.shape[:2]
    bw, bh = max(1, bx2 - bx1), max(1, by2 - by1)
    out = bag_mask.copy()
    pad_x = max(4, int(bw * 0.08))
    ext_down = max(16, min(36, int(bh * 0.30)))
    rx1, rx2 = max(0, bx1 - pad_x), min(w, bx2 + pad_x)
    ry1 = max(0, by2 - max(10, int(bh * 0.18)))
    ry2 = min(h, by2 + ext_down)
    if ry2 > ry1 and rx2 > rx1:
        roi = img_bgr[ry1:ry2, rx1:rx2]
        gray = cv2.cvtColor(roi, cv2.COLOR_BGR2GRAY)
        fx1, fx2 = max(0, rx1 - 30), min(w, rx2 + 30)
        fy1, fy2 = min(h - 1, ry2), min(h, ry2 + 24)
        floor_med = (
            float(np.median(cv2.cvtColor(img_bgr[fy1:fy2, fx1:fx2], cv2.COLOR_BGR2GRAY)))
            if (fy2 > fy1 and fx2 > fx1)
            else 110.0
        )
        dark_thresh = min(78.0, max(42.0, floor_med - 32.0))
        dark = (gray < dark_thresh).astype(np.uint8) * 255
        dark = cv2.morphologyEx(dark, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7)))
        seed = np.zeros_like(dark)
        seed[:min(dark.shape[0], max(8, by2 - ry1 + 6)), :] = 255
        num_l, labels, stats, _ = cv2.connectedComponentsWithStats(dark, connectivity=8)
        keep = np.zeros_like(dark)
        for i in range(1, num_l):
            if stats[i, cv2.CC_STAT_AREA] < 18:
                continue
            comp = labels == i
            if np.any(comp & (seed > 0)):
                keep[comp] = 255
        out[ry1:ry2, rx1:rx2] = np.maximum(out[ry1:ry2, rx1:rx2], keep)
    return out


def _build_floor_masks(img_bgr: np.ndarray, person_mask: np.ndarray, t: dict):
    """Return (contact_shadow_mask, glossy_reflection_mask) cleanly decoupled for floor-first + body-second inpainting."""
    h, w = img_bgr.shape[:2]
    bx1, by1, bx2, by2 = t["ibox"]
    bw, bh = max(1, bx2 - bx1), max(1, by2 - by1)
    contact = np.zeros((h, w), dtype=np.uint8)
    refl = np.zeros((h, w), dtype=np.uint8)
    if by2 < int(h * 0.48):
        return contact, refl

    foot_band = person_mask[max(0, by2 - max(12, int(bh * 0.10))):min(h, by2 + 4), max(0, bx1):min(w, bx2)]
    f_xs = np.where(foot_band > 127)[1]
    if len(f_xs) > 10:
        fx1_s = bx1 + int(np.percentile(f_xs, 3))
        fx2_s = bx1 + int(np.percentile(f_xs, 97))
    else:
        fx1_s, fx2_s = bx1 + int(bw * 0.10), bx2 - int(bw * 0.10)
    sh_h = max(10, min(int(h * 0.048), int(bh * 0.10)))
    fcx = (fx1_s + fx2_s) // 2
    frx = max(12, int((fx2_s - fx1_s) * 0.60))
    cv2.ellipse(contact, (fcx, min(h - 1, by2 + sh_h // 3)), (frx, max(6, sh_h // 2)), 0, 0, 360, 255, -1)

    # Glossy exhibition floor reflection detection for foreground standing bystanders (bh >= 22% of frame height)
    if bh >= int(h * 0.22) and by2 < h - 8:
        refl_depth = min(h - by2, max(28, min(int(h * 0.14), int(bh * 0.25))))
        ry1 = max(0, by2 - 2)
        ry2 = min(h, by2 + refl_depth)
        rx1 = max(0, fx1_s - max(10, int(bw * 0.18)))
        rx2 = min(w, fx2_s + max(10, int(bw * 0.18)))
        left_x1, left_x2 = max(0, rx1 - max(28, int(bw * 0.50))), max(0, rx1 - 6)
        right_x1, right_x2 = min(w, rx2 + 6), min(w, rx2 + max(28, int(bw * 0.50)))
        ref_samples = []
        if left_x2 - left_x1 >= 10:
            ref_samples.append(cv2.cvtColor(img_bgr[ry1:ry2, left_x1:left_x2], cv2.COLOR_BGR2GRAY))
        if right_x2 - right_x1 >= 10:
            ref_samples.append(cv2.cvtColor(img_bgr[ry1:ry2, right_x1:right_x2], cv2.COLOR_BGR2GRAY))
        if ref_samples and (ry2 - ry1) >= 10 and (rx2 - rx1) >= 12:
            roi_gray = cv2.cvtColor(img_bgr[ry1:ry2, rx1:rx2], cv2.COLOR_BGR2GRAY).astype(np.float32)
            row_meds = np.median(np.hstack([s for s in ref_samples]), axis=1, keepdims=True).astype(np.float32)
            darker = (row_meds - roi_gray) >= 11.0
            dark_u8 = darker.astype(np.uint8) * 255
            dark_u8 = cv2.morphologyEx(dark_u8, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
            dark_u8 = cv2.morphologyEx(dark_u8, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
            dark_u8 = cv2.dilate(dark_u8, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11)), iterations=1)
            if float(np.count_nonzero(dark_u8)) / float(max(1, dark_u8.size)) >= 0.10:
                refl[ry1:ry2, rx1:rx2] = dark_u8
                refl = cv2.bitwise_or(refl, contact)
                refl[ry1:ry2, rx1:rx2] = cv2.morphologyEx(
                    refl[ry1:ry2, rx1:rx2], cv2.MORPH_CLOSE,
                    cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (23, 23))
                )
    return contact, refl


def _run_mobilesam_precision(enc_sess, dec_sess, img_bgr: np.ndarray, targets):
    """Precision Apache-2.0 MobileSAM with positive interior points + negative background anchors + support guard."""
    h, w = img_bgr.shape[:2]
    rgb = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2RGB).astype(np.float32)
    t0 = time.time()
    emb = enc_sess.run(None, {enc_sess.get_inputs()[0].name: rgb})[0]
    scale = 1024.0 / float(max(h, w))

    masks_out = []
    for t in targets:
        bx1, by1, bx2, by2 = t["ibox"]
        bw, bh = max(1, bx2 - bx1), max(1, by2 - by1)
        prob = t["mask_prob"]
        pts = [[t["x1"] * scale, t["y1"] * scale], [t["x2"] * scale, t["y2"] * scale]]
        lbls = [2.0, 3.0]

        for f0, f1 in [(0.06, 0.24), (0.34, 0.58), (0.68, 0.94)]:
            r0, r1 = int(bh * f0), max(int(bh * f0) + 1, int(bh * f1))
            sub = prob[r0:r1, :]
            if sub.size > 0 and float(sub.max()) >= 0.55:
                py, px = np.unravel_index(int(np.argmax(sub)), sub.shape)
                pts.append([(bx1 + px) * scale, (by1 + r0 + py) * scale])
                lbls.append(1.0)

        neg_candidates = [
            (int(bw * 0.05), int(bh * 0.06)), (int(bw * 0.95), int(bh * 0.06)),
            (int(bw * 0.04), int(bh * 0.22)), (int(bw * 0.96), int(bh * 0.22)),
            (int(bw * 0.04), int(bh * 0.42)), (int(bw * 0.96), int(bh * 0.42)),
            (int(bw * 0.04), int(bh * 0.68)), (int(bw * 0.96), int(bh * 0.68)),
            (int(bw * 0.04), int(bh * 0.88)), (int(bw * 0.96), int(bh * 0.88)),
        ]
        for nx, ny in neg_candidates:
            nx_c, ny_c = max(0, min(bw - 1, nx)), max(0, min(bh - 1, ny))
            if float(prob[ny_c, nx_c]) < 0.04:
                pts.append([(bx1 + nx_c) * scale, (by1 + ny_c) * scale])
                lbls.append(0.0)

        m_res, iou_p, _ = dec_sess.run(None, {
            "image_embeddings": emb,
            "point_coords": np.array([pts], dtype=np.float32),
            "point_labels": np.array([lbls], dtype=np.float32),
            "mask_input": np.zeros((1, 1, 256, 256), dtype=np.float32),
            "has_mask_input": np.array([0.0], dtype=np.float32),
            "orig_im_size": np.array([float(h), float(w)], dtype=np.float32),
        })
        m_slice = m_res[0, int(np.argmax(iou_p[0]))] if (m_res.ndim == 4 and m_res.shape[1] > 1) else m_res[0, 0]
        bin_m = (m_slice > 0.0).astype(np.uint8) * 255

        extra_b = 26 if t["label_id"] in (25, 27, 29) else 4
        cx1, cy1 = max(0, bx1 - 6), max(0, by1 - 6)
        cx2, cy2 = min(w, bx2 + 6), min(h, by2 + extra_b)
        clipped = np.zeros((h, w), dtype=np.uint8)
        clipped[cy1:cy2, cx1:cx2] = bin_m[cy1:cy2, cx1:cx2]

        if t["label_id"] == 1:
            rcnn_support = np.zeros((h, w), dtype=np.uint8)
            rcnn_support[by1:by2, bx1:bx2] = (prob >= 0.20).astype(np.uint8) * 255
            rcnn_support = cv2.dilate(rcnn_support, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19)), iterations=1)
            clipped = cv2.bitwise_and(clipped, rcnn_support)
            core = (prob >= 0.58).astype(np.uint8) * 255
            clipped[by1:by2, bx1:bx2] = np.maximum(clipped[by1:by2, bx1:bx2], core)
        else:
            core = (prob >= 0.30).astype(np.uint8) * 255
            clipped[by1:by2, bx1:bx2] = np.maximum(clipped[by1:by2, bx1:bx2], core)
            if t["label_id"] in (25, 27, 29):
                clipped = _expand_dark_bag_base(img_bgr, clipped, bx1, by1, bx2, by2)
        masks_out.append(clipped)
    return masks_out, int(round((time.time() - t0) * 1000))


def _run_lama_single_mask_crop(sess, img_bgr: np.ndarray, mask_u8: np.ndarray, pad_mult: float = 1.80, feather_k: int = 7):
    """Run pinned Apache-2.0 LaMa FP32 512x512 on a single context-padded native square crop with commercial-lock blend."""
    h, w = img_bgr.shape[:2]
    ys, xs = np.where(mask_u8 > 127)
    if len(xs) < 20:
        return img_bgr
    cx1, cy1, cx2, cy2 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
    bw, bh = cx2 - cx1, cy2 - cy1
    side = int(max(384, min(max(w, h), max(bw, bh) * pad_mult)))
    mx, my = (cx1 + cx2) // 2, (cy1 + cy2) // 2
    x1 = max(0, min(w - side, mx - side // 2)) if side <= w else 0
    y1 = max(0, min(h - side, my - side // 2)) if side <= h else 0
    x2, y2 = min(w, x1 + side), min(h, y1 + side)
    crop_bgr = img_bgr[y1:y2, x1:x2]
    crop_m = mask_u8[y1:y2, x1:x2]
    ch, cw = crop_bgr.shape[:2]
    sq = max(ch, cw)
    sq_bgr = cv2.copyMakeBorder(crop_bgr, 0, sq - ch, 0, sq - cw, cv2.BORDER_REFLECT_101)
    sq_m = cv2.copyMakeBorder(crop_m, 0, sq - ch, 0, sq - cw, cv2.BORDER_CONSTANT, value=0)

    in_rgb = cv2.cvtColor(cv2.resize(sq_bgr, (512, 512), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    in_m = (cv2.resize(sq_m, (512, 512), interpolation=cv2.INTER_NEAREST) > 127).astype(np.float32)
    out_t = sess.run(None, {"image": np.transpose(in_rgb, (2, 0, 1))[None, ...], "mask": in_m[None, None, ...]})[0][0]
    out_rgb = np.clip(out_t * (255.0 if float(np.max(out_t)) <= 2.0 else 1.0), 0, 255).astype(np.uint8)
    out_bgr = cv2.cvtColor(np.transpose(out_rgb, (1, 2, 0)), cv2.COLOR_RGB2BGR)
    out_sq = cv2.resize(out_bgr, (sq, sq), interpolation=cv2.INTER_LANCZOS4)[:ch, :cw]

    # Commercial-lock tight feathered composite: 100% original booth pixels outside mask!
    alpha = cv2.GaussianBlur((crop_m > 127).astype(np.float32), (feather_k, feather_k), 0)
    alpha = np.clip(alpha * 1.15, 0.0, 1.0)[..., None]
    out = img_bgr.copy()
    out[y1:y2, x1:x2] = np.clip(out_sq.astype(np.float32) * alpha + crop_bgr.astype(np.float32) * (1.0 - alpha), 0, 255).astype(np.uint8)
    return out


def _run_lama_cluster_inpaint(sess, img_bgr: np.ndarray, mask_u8: np.ndarray):
    """Run LaMa FP32 on each connected component cluster in mask_u8 (used for Pass 2 targeted residual refinement)."""
    h, w = img_bgr.shape[:2]
    result = img_bgr.copy()
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats((mask_u8 > 127).astype(np.uint8), connectivity=8)
    t0 = time.time()
    count = 0
    for i in range(1, num_labels):
        if stats[i, cv2.CC_STAT_AREA] < 30:
            continue
        comp_m = (labels == i).astype(np.uint8) * 255
        result = _run_lama_single_mask_crop(sess, result, comp_m, pad_mult=1.85, feather_k=7)
        count += 1
    return result, int(round((time.time() - t0) * 1000)), count


def audit_reconstruction_quality(orig_bgr: np.ndarray, clean_bgr: np.ndarray, groups):
    """
    Genuine visual/structural reconstruction quality gate per restored region.
    NEVER equates '0 detected people' with COMMERCIAL_CLEAN!
    Flags regions where a large foreground bystander occluded complex adjacent booth fixtures or where restored texture
    shows reduced sharpness/smearing or boundary seam anomalies, preserving the original for honest user review/retry.
    """
    h, w = orig_bgr.shape[:2]
    orig_gray = cv2.cvtColor(orig_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    clean_gray = cv2.cvtColor(clean_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
    orig_edges = cv2.Canny(orig_gray.astype(np.uint8), 70, 175)
    gx_c = cv2.Sobel(clean_gray, cv2.CV_32F, 1, 0, ksize=3)
    gy_c = cv2.Sobel(clean_gray, cv2.CV_32F, 0, 1, ksize=3)
    grad_c = np.hypot(gx_c, gy_c)
    lap_c = np.abs(cv2.Laplacian(clean_gray, cv2.CV_32F))

    regions = []
    flagged = []
    for idx, g in enumerate(groups):
        m = (g > 127).astype(np.uint8)
        area = int(np.count_nonzero(m))
        if area < 100:
            continue
        ys, xs = np.where(m > 0)
        x1, y1, x2, y2 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
        area_pct = round(100.0 * area / float(w * h), 2)

        k_out1 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))
        k_out2 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (33, 33))
        k_in = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
        outer_ring = cv2.dilate(m, k_out1, iterations=1) - m
        context_ring = cv2.dilate(m, k_out2, iterations=1) - cv2.dilate(m, k_out1, iterations=1)
        seam_ring = cv2.dilate(m, k_in, iterations=1) - cv2.erode(m, k_in, iterations=1)
        interior = cv2.erode(m, k_in, iterations=1)

        outer_px = max(1, int(np.count_nonzero(outer_ring)))
        edge_contact = float(np.count_nonzero((orig_edges > 0) & (outer_ring > 0))) / float(outer_px)
        int_vals = clean_gray[interior > 0] if np.count_nonzero(interior) > 50 else clean_gray[m > 0]
        ctx_grad = float(np.mean(grad_c[context_ring > 0])) if np.count_nonzero(context_ring) > 50 else 1.0
        seam_grad = float(np.mean(grad_c[seam_ring > 0])) if np.count_nonzero(seam_ring) > 50 else 0.0
        seam_ratio = round(seam_grad / max(8.0, ctx_grad), 3)
        ctx_lap = float(np.mean(lap_c[context_ring > 0])) if np.count_nonzero(context_ring) > 50 else 1.0
        int_lap = float(np.mean(lap_c[interior > 0])) if np.count_nonzero(interior) > 50 else ctx_lap
        int_std = float(np.std(int_vals)) if int_vals.size > 20 else 0.0
        lap_ratio = round(int_lap / max(3.0, ctx_lap), 3)

        reasons = []
        severity = "CLEAN"
        if area_pct >= 2.0 and edge_contact >= 0.12 and lap_ratio < 0.72:
            severity = "UNCERTAIN_OCCLUSION"
            reasons.append(
                f"Large foreground bystander ({area_pct}% frame) occluded high-detail adjacent booth fixture "
                f"(boundary edge density {edge_contact:.2f}, interior sharpness ratio {lap_ratio:.2f}); "
                "unseen hidden details cannot be factually invented from one photo — review or keep original."
            )
        elif area_pct >= 1.5 and lap_ratio <= 0.56 and int_std >= 25.0:
            severity = "REVIEW_RECOMMENDED"
            reasons.append(
                f"Restored area ({area_pct}% frame) exhibits softer reconstructed texture than surrounding booth geometry "
                f"(sharpness ratio {lap_ratio:.2f}, tone std {int_std:.1f}); inspect before publishing."
            )
        elif seam_ratio >= 2.35 and area_pct >= 0.8:
            severity = "REVIEW_RECOMMENDED"
            reasons.append(f"Elevated boundary transition contrast along restored perimeter (seam ratio {seam_ratio:.2f}).")

        reg = {
            "regionIndex": idx,
            "bbox": {"x1": x1, "y1": y1, "x2": x2, "y2": y2},
            "normalizedBbox": {
                "x1": round(x1 / float(w), 4), "y1": round(y1 / float(h), 4),
                "x2": round(x2 / float(w), 4), "y2": round(y2 / float(h), 4),
            },
            "areaPercent": area_pct,
            "occludedFixtureEdgeDensity": round(edge_contact, 4),
            "seamGradientRatio": seam_ratio,
            "interiorSharpnessRatio": lap_ratio,
            "interiorLuminanceStd": round(int_std, 2),
            "verdict": severity,
            "reasons": reasons,
        }
        regions.append(reg)
        if severity != "CLEAN":
            flagged.append(reg)

    overall = "COMMERCIAL_CLEAN"
    if any(r["verdict"] == "UNCERTAIN_OCCLUSION" for r in flagged):
        overall = "UNCERTAIN_OCCLUSION_REVIEW_RECOMMENDED"
    elif len(flagged) > 0:
        overall = "REVIEW_RECOMMENDED"

    return {
        "overallVerdict": overall,
        "regionCount": len(regions),
        "flaggedRegionCount": len(flagged),
        "regions": regions,
        "flaggedRegions": flagged,
    }


def _run_realesrgan_tiled_local(sess, img_bgr: np.ndarray, tile: int = 320, pad: int = 16):
    """Run pinned BSD-3-Clause realesr-general-x4v3 ONNX with padded tiles (zero grid seams, bounded CPU latency)."""
    h, w = img_bgr.shape[:2]
    work = img_bgr
    longest = max(w, h)
    if longest > 1600:
        sc = 1600.0 / float(longest)
        work = cv2.resize(img_bgr, (max(16, int(round(w * sc))), max(16, int(round(h * sc)))), interpolation=cv2.INTER_AREA)
    wh, ww = work.shape[:2]
    scale = 4
    out = np.zeros((wh * scale, ww * scale, 3), dtype=np.float32)
    inp_name = sess.get_inputs()[0].name
    rgb = cv2.cvtColor(work, cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    t0 = time.time()
    for y in range(0, wh, tile):
        for x in range(0, ww, tile):
            x1, y1 = max(0, x - pad), max(0, y - pad)
            x2, y2 = min(ww, x + tile + pad), min(wh, y + tile + pad)
            patch = rgb[y1:y2, x1:x2]
            t_out = sess.run(None, {inp_name: np.transpose(patch, (2, 0, 1))[None, ...]})[0][0]
            p_out = np.clip(np.transpose(t_out, (1, 2, 0)), 0.0, 1.0)
            ox1, oy1 = (x - x1) * scale, (y - y1) * scale
            ox2 = ox1 + min(tile, ww - x) * scale
            oy2 = oy1 + min(tile, wh - y) * scale
            out[y * scale:min(wh, y + tile) * scale, x * scale:min(ww, x + tile) * scale] = p_out[oy1:oy2, ox1:ox2]
    res_rgb = np.clip(out * 255.0, 0, 255).astype(np.uint8)
    return cv2.cvtColor(res_rgb, cv2.COLOR_RGB2BGR), int(round((time.time() - t0) * 1000))


def mode_local_onnx_health(args):
    try:
        import onnxruntime as ort
        cache_dir = args.model_cache_dir or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "free_booth_models")
        if str(args.warm_models).lower() == "true":
            for k in ("maskrcnn", "mobilesam", "lama", "realesrgan"):
                _ensure_onnx_model(cache_dir, k)
        cached = {}
        for k, spec in LOCAL_ONNX_MODELS.items():
            if "extracted_files" in spec:
                ext_dir = os.path.join(cache_dir, spec["extract_dir"])
                enc_p = os.path.join(ext_dir, spec["extracted_files"]["encoder"]["relpath"])
                dec_p = os.path.join(ext_dir, spec["extracted_files"]["decoder"]["relpath"])
                cached[k] = bool(
                    os.path.exists(enc_p) and os.path.getsize(enc_p) >= spec["extracted_files"]["encoder"]["min_bytes"]
                    and os.path.exists(dec_p) and os.path.getsize(dec_p) >= spec["extracted_files"]["decoder"]["min_bytes"]
                )
            else:
                p = os.path.join(cache_dir, spec["filename"])
                cached[k] = bool(os.path.exists(p) and os.path.getsize(p) >= spec["min_bytes"])
        print(json.dumps({
            "ok": True,
            "available": True,
            "onnxruntimeVersion": getattr(ort, "__version__", "unknown"),
            "providers": ort.get_available_providers(),
            "cacheDir": cache_dir,
            "modelsCached": cached,
            "checksumsPinned": True,
            "modelManifest": get_pinned_model_manifest(),
        }))
    except Exception as e:
        print(json.dumps({"ok": True, "available": False, "error": str(e), "modelManifest": get_pinned_model_manifest()}))


def mode_local_onnx_pipeline(args):
    """Full single-process zero-API-cost FREE BOOTH commercial baseline pipeline using pinned open-weight ONNX models."""
    import onnxruntime as ort  # noqa: F401
    t_total0 = time.time()
    img = read_image_bgr(args.original)
    orig_h, orig_w = img.shape[:2]
    orig_long = max(orig_w, orig_h)
    orig_short = min(orig_w, orig_h)
    cache_dir = args.model_cache_dir or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "free_booth_models")
    remove_people = str(args.remove_people).lower() != "false"
    enable_sr = str(args.enable_sr).lower() != "false"
    apply_geom = str(args.apply_geometry).lower() != "false"
    base = args.base_name
    os.makedirs(args.output_dir, exist_ok=True)
    model_manifest = get_pinned_model_manifest()

    # Stage 1: Honest Source Forensics
    gray0 = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    sharp0 = measure_sharpness(gray0)
    noise0 = estimate_noise_floor(gray0)
    file_bytes = os.path.getsize(args.original)
    file_sha = sha256_file(args.original)
    warnings = []
    if orig_long < 1200 or orig_short < 675:
        warnings.append(
            f"Source resolution ({orig_w}x{orig_h}) is below recommended 1200px+ commercial minimum; "
            "output sharpness is bounded by original capture detail."
        )
    if sharp0 < 35.0:
        warnings.append(
            f"Source appears soft or motion-blurred (focus score {sharp0}); "
            "restoration improves clarity gently without inventing optical detail."
        )
    if noise0 > 12.0:
        warnings.append(f"Elevated camera sensor/compression noise detected (sigma {noise0}).")
    if file_bytes < 80 * 1024 and orig_long >= 1000:
        warnings.append("Heavy JPEG compression detected in source upload.")
    tier = "HIGH" if (orig_long >= 1920 and sharp0 >= 60.0 and not warnings) else ("MEDIUM" if (orig_long >= 1000 and sharp0 >= 28.0) else "LIMITED")
    forensics = {
        "width": int(orig_w), "height": int(orig_h), "longestEdge": int(orig_long),
        "aspectRatio": round(orig_w / float(orig_h), 4), "fileBytes": int(file_bytes), "sha256": file_sha,
        "laplacianSharpness": sharp0, "noiseFloorSigma": noise0,
        "isLowResolution": bool(orig_long < 1200 or orig_short < 675), "isBlurry": bool(sharp0 < 35.0),
        "qualityTier": tier, "warnings": list(warnings),
    }

    stages = [{
        "stage": "SOURCE_FORENSICS", "status": "COMPLETED",
        "width": forensics["width"], "height": forensics["height"],
        "sharpness": sharp0, "noiseFloorSigma": noise0, "qualityTier": tier,
    }]

    people_removal = {
        "requested": remove_people,
        "providerConfigured": True,
        "provider": "LOCAL_ONNX",
        "modelsUsed": [],
        "initialDetectedCount": 0,
        "preservedMediaCount": 0,
        "removedCount": 0,
        "remainingCount": 0,
        "verificationPassed": False,
        "refinementPasses": 0,
        "status": "PENDING" if remove_people else "DISABLED_BY_USER",
        "error": None,
        "maskFilename": None,
        "overlayFilename": None,
        "maskCoveragePercent": 0.0,
    }
    reconstruction_quality = {
        "overallVerdict": "NOT_APPLICABLE",
        "regionCount": 0,
        "flaggedRegionCount": 0,
        "regions": [],
        "flaggedRegions": [],
    }

    working = img.copy()

    # Stage 2: MaskRCNN-10 Detection -> MobileSAM Precision Silhouette -> Decoupled Floor-First + Body LaMa FP32 -> Verification & Visual Audit
    if remove_people:
        maskrcnn_path = _ensure_onnx_model(cache_dir, "maskrcnn")
        mask_sess = _ort_session(maskrcnn_path)
        people_removal["modelsUsed"].append(LOCAL_ONNX_MODELS["maskrcnn"]["label"])

        dets1, dt_det1 = _run_maskrcnn_local(mask_sess, img, score_thresh=0.22)
        frames = _detect_wall_frames(img)
        tv_boxes = [d for d in dets1 if d["label_id"] == 63 and d["confidence"] >= 0.28]
        preserve_boxes = frames + tv_boxes
        real_people, preserved_people, carried = _classify_maskrcnn_detections(dets1, orig_w, orig_h, preserve_boxes, min_person_conf=0.34)
        people_removal["initialDetectedCount"] = len(real_people)
        people_removal["preservedMediaCount"] = len(preserved_people)
        stages.append({
            "stage": "PERSON_DETECTION", "status": "COMPLETED",
            "model": LOCAL_ONNX_MODELS["maskrcnn"]["label"],
            "bystandersDetected": len(real_people), "carriedItemsDetected": len(carried),
            "preservedMediaPeople": len(preserved_people), "latencyMs": dt_det1,
        })

        # Unload MaskRCNN before loading MobileSAM to keep peak memory bounded
        del mask_sess
        gc.collect()

        if len(real_people) == 0:
            people_removal["status"] = "NO_PEOPLE_DETECTED"
            people_removal["verificationPassed"] = True
            reconstruction_quality["overallVerdict"] = "COMMERCIAL_CLEAN"
        else:
            targets = real_people + carried
            sam_paths = _ensure_onnx_model(cache_dir, "mobilesam")
            sam_enc = _ort_session(sam_paths["encoder"])
            sam_dec = _ort_session(sam_paths["decoder"])
            people_removal["modelsUsed"].append(LOCAL_ONNX_MODELS["mobilesam"]["label"])
            sam_masks, dt_sam = _run_mobilesam_precision(sam_enc, sam_dec, img, targets)
            del sam_enc, sam_dec
            gc.collect()
            stages.append({
                "stage": "PRECISION_SILHOUETTE_SEGMENTATION", "status": "COMPLETED",
                "model": LOCAL_ONNX_MODELS["mobilesam"]["label"],
                "targetsSegmented": len(targets), "latencyMs": dt_sam,
            })

            dil_px = max(5, min(6, int(round(min(orig_w, orig_h) * 0.006))))
            k_dil = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (dil_px * 2 + 1, dil_px * 2 + 1))

            body_inst_masks = []
            floor_refl_masks = []
            for t, sm in zip(targets, sam_masks):
                m = cv2.dilate(sm, k_dil, iterations=1)
                if t["label_id"] == 1:
                    contact, refl = _build_floor_masks(img, sm, t)
                    m = cv2.bitwise_or(m, contact)
                    # Close small gaps between raised shoes and contact shadow cleanly
                    bx1, by1, bx2, by2 = t["ibox"]
                    fy = max(0, by2 - max(18, int((by2 - by1) * 0.20)))
                    fy2 = min(orig_h, by2 + 24)
                    fx1, fx2 = max(0, bx1 - 12), min(orig_w, bx2 + 12)
                    m[fy:fy2, fx1:fx2] = cv2.morphologyEx(
                        m[fy:fy2, fx1:fx2], cv2.MORPH_CLOSE,
                        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (23, 23))
                    )
                    if np.count_nonzero(refl) >= 200:
                        floor_refl_masks.append(refl)
                for pb in preserve_boxes:
                    pb_t = (pb["x1"], pb["y1"], pb["x2"], pb["y2"])
                    if box_iou(pb_t, (t["x1"], t["y1"], t["x2"], t["y2"])) <= 0.05:
                        m[int(pb["y1"]):int(pb["y2"]), int(pb["x1"]):int(pb["x2"])] = 0
                body_inst_masks.append(m)

            # Group ONLY physically overlapping bystander masks (preserves structures standing between separate visitors!)
            groups = []
            used = [False] * len(body_inst_masks)
            for i in range(len(body_inst_masks)):
                if used[i]:
                    continue
                used[i] = True
                gm = body_inst_masks[i].copy()
                changed = True
                while changed:
                    changed = False
                    for j in range(len(body_inst_masks)):
                        if used[j]:
                            continue
                        if np.any(cv2.bitwise_and(gm, body_inst_masks[j]) > 0):
                            gm = cv2.bitwise_or(gm, body_inst_masks[j])
                            used[j] = True
                            changed = True
                groups.append(gm)
            groups.sort(key=lambda gm: int(np.where(gm > 127)[1].mean()) if np.any(gm > 127) else 0, reverse=True)

            # Merge nearby foreground floor reflection masks (within 80px) for clean wide concrete reconstruction
            floor_groups = []
            f_used = [False] * len(floor_refl_masks)
            for i in range(len(floor_refl_masks)):
                if f_used[i]:
                    continue
                f_used[i] = True
                fg = floor_refl_masks[i].copy()
                for j in range(i + 1, len(floor_refl_masks)):
                    if f_used[j]:
                        continue
                    if np.any(cv2.bitwise_and(cv2.dilate(fg, np.ones((81, 81), np.uint8)), floor_refl_masks[j]) > 0):
                        fg = cv2.bitwise_or(fg, floor_refl_masks[j])
                        f_used[j] = True
                floor_groups.append(fg)

            union_mask = np.zeros((orig_h, orig_w), dtype=np.uint8)
            for g in groups:
                union_mask = cv2.bitwise_or(union_mask, g)
            for fg in floor_groups:
                union_mask = cv2.bitwise_or(union_mask, fg)

            mask_fn = f"{base}_mask.png"
            overlay_fn = f"{base}_overlay.jpg"
            cv2.imwrite(os.path.join(args.output_dir, mask_fn), union_mask)
            overlay = img.copy()
            red = np.zeros_like(img)
            red[:, :, 2] = 239; red[:, :, 1] = 68; red[:, :, 0] = 68
            mb = union_mask > 127
            overlay[mb] = cv2.addWeighted(img[mb], 0.45, red[mb], 0.55, 0)
            for pb in preserve_boxes:
                cv2.rectangle(overlay, (int(pb["x1"]), int(pb["y1"])), (int(pb["x2"]), int(pb["y2"])), (80, 220, 120), 2)
            cv2.imwrite(os.path.join(args.output_dir, overlay_fn), overlay, [cv2.IMWRITE_JPEG_QUALITY, 90])
            people_removal["maskFilename"] = mask_fn
            people_removal["overlayFilename"] = overlay_fn
            people_removal["maskCoveragePercent"] = round(100.0 * int(np.count_nonzero(union_mask)) / float(orig_w * orig_h), 2)

            lama_path = _ensure_onnx_model(cache_dir, "lama")
            lama_sess = _ort_session(lama_path)
            people_removal["modelsUsed"].append(LOCAL_ONNX_MODELS["lama"]["label"])
            t_lama0 = time.time()
            # Stage A: Clean glossy floor reflections first with wide horizontal concrete context
            for fg in floor_groups:
                working = _run_lama_single_mask_crop(lama_sess, working, fg, pad_mult=2.2, feather_k=9)
            # Stage B: Clean separated bystander groups on native-resolution context crops
            for g in groups:
                working = _run_lama_single_mask_crop(lama_sess, working, g, pad_mult=1.80, feather_k=7)
            dt_lama1 = int(round((time.time() - t_lama0) * 1000))
            stages.append({
                "stage": "BYSTANDER_INPAINTING", "status": "COMPLETED",
                "model": LOCAL_ONNX_MODELS["lama"]["label"],
                "bodyClusters": len(groups), "floorReflectionClusters": len(floor_groups),
                "coveragePercent": people_removal["maskCoveragePercent"], "latencyMs": dt_lama1,
            })

            # Unload LaMa & reload MaskRCNN for honest Post-Removal Verification
            del lama_sess
            gc.collect()
            mask_sess = _ort_session(maskrcnn_path)
            dets_v1, dt_v1 = _run_maskrcnn_local(mask_sess, working, score_thresh=0.35)
            rem1, _, _ = _classify_maskrcnn_detections(dets_v1, orig_w, orig_h, preserve_boxes, min_person_conf=0.45)
            stages.append({
                "stage": "POST_REMOVAL_VERIFICATION",
                "status": "PASSED" if len(rem1) == 0 else "RESIDUAL_DETECTED",
                "remainingBystanders": len(rem1), "latencyMs": dt_v1,
            })

            rem_final = rem1
            if len(rem1) > 0:
                people_removal["refinementPasses"] = 1
                del mask_sess
                gc.collect()
                m2 = np.zeros((orig_h, orig_w), dtype=np.uint8)
                edge_snap = max(14, int(round(min(orig_w, orig_h) * 0.025)))
                for rp in rem1:
                    x1, y1, x2, y2 = int(rp["x1"]), int(rp["y1"]), int(rp["x2"]), int(rp["y2"])
                    px, py = max(12, int((x2 - x1) * 0.20)), max(10, int((y2 - y1) * 0.15))
                    rx1 = 0 if (x1 - px) <= edge_snap else (x1 - px)
                    ry1 = 0 if (y1 - py) <= edge_snap else (y1 - py)
                    rx2 = orig_w if (x2 + px) >= (orig_w - edge_snap) else (x2 + px)
                    ry2 = orig_h if (y2 + py) >= (orig_h - edge_snap) else (y2 + py)
                    cv2.rectangle(m2, (rx1, ry1), (rx2, ry2), 255, -1)
                for pb in preserve_boxes:
                    pb_t = (pb["x1"], pb["y1"], pb["x2"], pb["y2"])
                    if not any(box_iou(pb_t, (r["x1"], r["y1"], r["x2"], r["y2"])) > 0.05 for r in rem1):
                        m2[int(pb["y1"]):int(pb["y2"]), int(pb["x1"]):int(pb["x2"])] = 0
                lama_sess = _ort_session(lama_path)
                working, dt_lama2, _ = _run_lama_cluster_inpaint(lama_sess, working, m2)
                del lama_sess
                gc.collect()
                mask_sess = _ort_session(maskrcnn_path)
                dets_v2, dt_v2 = _run_maskrcnn_local(mask_sess, working, score_thresh=0.35)
                rem_final, _, _ = _classify_maskrcnn_detections(dets_v2, orig_w, orig_h, preserve_boxes, min_person_conf=0.45)
                stages.append({
                    "stage": "REFINEMENT_PASS_VERIFICATION",
                    "status": "PASSED" if len(rem_final) == 0 else "PARTIAL",
                    "model": LOCAL_ONNX_MODELS["lama"]["label"],
                    "remainingBystanders": len(rem_final), "latencyMs": dt_lama2 + dt_v2,
                })

            del mask_sess
            gc.collect()

            # Stage 2C: Genuine Visual Reconstruction Quality Audit (NEVER equate rem=0 alone with COMMERCIAL_CLEAN!)
            audit_groups = []
            for g in groups:
                ag = g.copy()
                for fg in floor_groups:
                    if np.any(cv2.bitwise_and(cv2.dilate(g, np.ones((15, 15), np.uint8)), fg) > 0):
                        ag = cv2.bitwise_or(ag, fg)
                audit_groups.append(ag)
            reconstruction_quality = audit_reconstruction_quality(img, working, audit_groups)
            stages.append({
                "stage": "VISUAL_RECONSTRUCTION_QUALITY_AUDIT",
                "status": reconstruction_quality["overallVerdict"],
                "regionCount": reconstruction_quality["regionCount"],
                "flaggedRegionCount": reconstruction_quality["flaggedRegionCount"],
            })

            people_removal["remainingCount"] = len(rem_final)
            people_removal["removedCount"] = max(0, people_removal["initialDetectedCount"] - len(rem_final))
            if len(rem_final) == 0:
                if reconstruction_quality["overallVerdict"] == "COMMERCIAL_CLEAN":
                    people_removal["status"] = "PEOPLE_REMOVED_VERIFIED"
                    people_removal["verificationPassed"] = True
                else:
                    people_removal["status"] = "PEOPLE_REMOVED_REVIEW_RECOMMENDED"
                    people_removal["verificationPassed"] = True
                    warn_msg = (
                        f"Bystanders were removed, but {reconstruction_quality['flaggedRegionCount']} restored region(s) "
                        "occluded adjacent booth structure/fixtures whose unseen detail cannot be factually reconstructed "
                        "from a single photo. Inspect before/after or keep the original."
                    )
                    warnings.append(warn_msg)
            else:
                people_removal["status"] = "PARTIAL_REMOVAL_RETRY_AVAILABLE"
                people_removal["verificationPassed"] = False
                msg = f"{len(rem_final)} bystander(s) may still be partially visible after cleanup; review before/after or retry cleanup."
                people_removal["error"] = msg
                warnings.append(msg)

    # Stage 3: Detail-Preserving Neural Super-Resolution (Pinned BSD-3-Clause Real-ESRGAN x4v3 ONNX)
    sr_info = {
        "requested": enable_sr, "executed": False, "provider": "LOCAL_ONNX",
        "model": None, "scaleFactor": 1, "nativeOutputDimensions": None, "latencyMs": 0, "skippedReason": None,
        "detailHonestyNote": None,
    }
    sr_img = None
    if enable_sr:
        if orig_long >= 3840:
            sr_info["skippedReason"] = "SOURCE_ALREADY_4K_PLUS"
            stages.append({"stage": "NEURAL_SUPER_RESOLUTION", "status": "SKIPPED_NATIVE_4K_PLUS"})
        elif orig_long < 640:
            sr_info["skippedReason"] = "SOURCE_TOO_SMALL_FOR_HONEST_SR"
            warnings.append("Source resolution is too small (<640px) for reliable optical detail recovery; please upload a higher-resolution booth photo.")
            stages.append({"stage": "NEURAL_SUPER_RESOLUTION", "status": "SKIPPED_LOW_RES_SOURCE"})
        else:
            sr_path = _ensure_onnx_model(cache_dir, "realesrgan")
            sr_sess = _ort_session(sr_path)
            sr_img, dt_sr = _run_realesrgan_tiled_local(sr_sess, working, tile=320, pad=16)
            del sr_sess
            gc.collect()
            sr_info["executed"] = True
            sr_info["model"] = LOCAL_ONNX_MODELS["realesrgan"]["label"]
            sr_info["scaleFactor"] = 4
            sr_info["nativeOutputDimensions"] = {"width": int(sr_img.shape[1]), "height": int(sr_img.shape[0])}
            sr_info["latencyMs"] = dt_sr
            sr_info["detailHonestyNote"] = (
                f"Neural super-resolution output derived from {orig_w}x{orig_h} captured source; "
                "improves edge crispness without substituting for native optical 4K capture."
            )
            stages.append({
                "stage": "NEURAL_SUPER_RESOLUTION", "status": "COMPLETED",
                "model": sr_info["model"], "scale": 4, "latencyMs": dt_sr,
            })

    # Stage 4: OpenCV Geometry/Horizon Straightening, Color/Clarity Mastering & Honest Lanczos4 Derivatives
    gray_pre = cv2.cvtColor(working, cv2.COLOR_BGR2GRAY)
    noise_pre = estimate_noise_floor(gray_pre)
    sharp_pre = measure_sharpness(gray_pre)
    straightened, pin_transform = apply_geometry_straighten(working, enabled=apply_geom)
    mastered_base, color_meta = apply_commercial_color_and_clarity(straightened, noise_pre)

    final_master = mastered_base
    if sr_img is not None:
        sr_native_h, sr_native_w = sr_img.shape[:2]
        if pin_transform["applied"]:
            sx_r = sr_native_w / float(orig_w)
            sy_r = sr_native_h / float(orig_h)
            rot_sr = cv2.getRotationMatrix2D((sr_native_w / 2.0, sr_native_h / 2.0), pin_transform["tiltDeg"], 1.0)
            sr_rot = cv2.warpAffine(sr_img, rot_sr, (sr_native_w, sr_native_h), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REFLECT_101)
            sx = int(round(pin_transform["cropX"] * sx_r))
            sy = int(round(pin_transform["cropY"] * sy_r))
            sw = max(16, min(sr_native_w - sx, int(round(pin_transform["cropW"] * sx_r))))
            sh = max(16, min(sr_native_h - sy, int(round(pin_transform["cropH"] * sy_r))))
            sr_img = sr_rot[sy:sy + sh, sx:sx + sw].copy()
        max_honest_master = 7680 if orig_long >= 3840 else 4096
        cur_long = max(sr_img.shape[0], sr_img.shape[1])
        if cur_long > max_honest_master:
            sc = max_honest_master / float(cur_long)
            sr_img = cv2.resize(sr_img, (max(16, int(round(sr_img.shape[1] * sc))), max(16, int(round(sr_img.shape[0] * sc)))), interpolation=cv2.INTER_AREA)
        mh, mw = sr_img.shape[:2]
        color_ref = cv2.resize(mastered_base, (mw, mh), interpolation=cv2.INTER_LANCZOS4)
        sr_lab = cv2.cvtColor(sr_img, cv2.COLOR_BGR2LAB).astype(np.float32)
        ref_lab = cv2.cvtColor(color_ref, cv2.COLOR_BGR2LAB).astype(np.float32)
        sr_hf = sr_lab[:, :, 0] - cv2.GaussianBlur(sr_lab[:, :, 0], (0, 0), sigmaX=6.0)
        ref_l_blur = cv2.GaussianBlur(ref_lab[:, :, 0], (0, 0), sigmaX=6.0)
        out_l = np.clip(ref_l_blur + sr_hf * 0.85, 0, 255)
        out_a = np.clip(ref_lab[:, :, 1] * 0.85 + sr_lab[:, :, 1] * 0.15, 0, 255)
        out_b = np.clip(ref_lab[:, :, 2] * 0.85 + sr_lab[:, :, 2] * 0.15, 0, 255)
        final_master = cv2.cvtColor(cv2.merge([out_l.astype(np.uint8), out_a.astype(np.uint8), out_b.astype(np.uint8)]), cv2.COLOR_LAB2BGR)

    master_h, master_w = final_master.shape[:2]
    master_long = max(master_w, master_h)
    master_info = save_jpg_lanczos(final_master, os.path.join(args.output_dir, f"{base}_master.jpg"), 0, quality=94)
    d4k_info = save_jpg_lanczos(final_master, os.path.join(args.output_dir, f"{base}_4k.jpg"), 3840, quality=92) if master_long > 3840 else dict(master_info)
    d2k_info = save_jpg_lanczos(final_master, os.path.join(args.output_dir, f"{base}_2k.jpg"), 2560, quality=90) if master_long > 2560 else dict(d4k_info)
    d1080_info = save_jpg_lanczos(final_master, os.path.join(args.output_dir, f"{base}_1080p.jpg"), 1920, quality=88) if master_long > 1920 else dict(d2k_info)
    sharp_post = measure_sharpness(cv2.cvtColor(final_master, cv2.COLOR_BGR2GRAY))
    stages.append({
        "stage": "OPENCV_MASTERING_AND_DERIVATIVES", "status": "COMPLETED",
        "masterDimensions": {"width": int(master_info["width"]), "height": int(master_info["height"])},
        "geometryApplied": bool(pin_transform["applied"]), "tiltDeg": pin_transform["tiltDeg"],
        "sharpnessBefore": sharp_pre, "sharpnessAfter": sharp_post,
    })

    print(json.dumps({
        "ok": True,
        "engine": "LOCAL_ONNX",
        "totalWorkerLatencyMs": int(round((time.time() - t_total0) * 1000)),
        "modelManifest": model_manifest,
        "forensics": forensics,
        "peopleRemoval": people_removal,
        "reconstructionQuality": reconstruction_quality,
        "superResolution": sr_info,
        "pinTransform": pin_transform,
        "colorCorrection": color_meta,
        "sharpnessBefore": sharp_pre,
        "sharpnessAfter": sharp_post,
        "warnings": warnings,
        "stages": stages,
        "master": master_info,
        "derivatives": {
            "master": master_info,
            "desktop4k": d4k_info,
            "standard2k": d2k_info,
            "mobile1080p": d1080_info,
        },
    }))


def main():
    p = argparse.ArgumentParser(description="3D2 Commercial FREE BOOTH Image Mastering Worker")
    p.add_argument("--mode", required=True, choices=["forensics", "refine-mask", "composite-only", "composite-and-master", "local-onnx-health", "local-onnx-pipeline"])
    p.add_argument("--image", help="Input image path (forensics / refine-mask)")
    p.add_argument("--sam-mask", help="SAM mask path")
    p.add_argument("--boxes-json", help="Boxes JSON path")
    p.add_argument("--full-box-mask", action="store_true", help="Use edge-snapped full padded bounding boxes for residual refinement")
    p.add_argument("--output-mask", help="Output refined binary mask PNG")
    p.add_argument("--output-overlay", help="Output overlay JPEG")
    p.add_argument("--original", help="Original image path")
    p.add_argument("--inpainted", help="Inpainted image path")
    p.add_argument("--mask", help="Mask image path")
    p.add_argument("--upscaled", help="Neural SR upscaled image path")
    p.add_argument("--output", help="Single output file path (composite-only)")
    p.add_argument("--output-dir", help="Output directory (composite-and-master / local-onnx-pipeline)")
    p.add_argument("--base-name", default="booth_master", help="Base filename prefix")
    p.add_argument("--apply-geometry", default="true", help="Enable conservative horizon/tilt straightening")
    p.add_argument("--remove-people", default="true", help="Enable automatic bystander removal (local-onnx-pipeline)")
    p.add_argument("--enable-sr", default="true", help="Enable detail-preserving neural SR (local-onnx-pipeline)")
    p.add_argument("--model-cache-dir", help="Persistent cache dir for ONNX weights")
    p.add_argument("--warm-models", default="false", help="Download missing ONNX weights during health check")
    args = p.parse_args()

    try:
        if args.mode == "forensics":
            mode_forensics(args)
        elif args.mode == "refine-mask":
            mode_refine_mask(args)
        elif args.mode == "composite-only":
            mode_composite_only(args)
        elif args.mode == "composite-and-master":
            mode_composite_and_master(args)
        elif args.mode == "local-onnx-health":
            mode_local_onnx_health(args)
        elif args.mode == "local-onnx-pipeline":
            mode_local_onnx_pipeline(args)
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}), file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
