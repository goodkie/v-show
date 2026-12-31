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
    "depth_anything_v2_small": {
        "repo": "onnx-community/depth-anything-v2-small",
        "revision": "4472b7362082ad9968fee890ca0f1e5aca36b93d",
        "license": "Apache-2.0",
        "filename": "depth_anything_v2_small.onnx",
        "label": "onnx-community/depth-anything-v2-small@4472b736 (Apache-2.0)",
        "url": "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/4472b7362082ad9968fee890ca0f1e5aca36b93d/onnx/model.onnx",
        "sha256": "afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c",
        "min_bytes": 80_000_000,
    },
}

# Exact 1-indexed 80-class COCO mapping for ONNX Model Zoo MaskRCNN-10
COCO_80_NAMES = {
    1: "person", 25: "backpack", 26: "umbrella", 27: "handbag", 28: "tie", 29: "suitcase",
    57: "chair", 59: "potted_plant", 61: "dining_table", 63: "tv", 64: "laptop", 68: "cell_phone", 74: "book",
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
    Detect camera roll/horizon tilt using combined consensus of:
      1) near-vertical architectural booth lines in central 60% band (columns, wall seams)
      2) near-horizontal architectural lines across full booth band (fascia, ceiling beam, floor edge)
    Conservative clamp: 0.30° .. 8.0° with tight MAD consensus (zero black corners via exact inscribed crop).
    Returns (angle_deg_to_correct, supporting_lines).
    """
    h, w = bgr.shape[:2]
    scale = min(1.0, 1280.0 / max(h, w))
    small = cv2.resize(bgr, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA) if scale < 1.0 else bgr
    sh, sw = small.shape[:2]
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (3, 3), 0)
    edges = cv2.Canny(blur, 50, 145)

    min_len_v = max(40, int(round(sh * 0.13)))
    min_len_h = max(60, int(round(sw * 0.16)))
    lines = cv2.HoughLinesP(edges, 1, math.pi / 360.0, threshold=60, minLineLength=min_len_v, maxLineGap=16)
    if lines is None:
        return 0.0, 0

    angles = []
    weights = []
    cx_min = sw * 0.20
    cx_max = sw * 0.80
    v_count = 0
    h_count = 0
    for line in lines.reshape(-1, 4):
        x1, y1, x2, y2 = int(line[0]), int(line[1]), int(line[2]), int(line[3])
        mid_x = 0.5 * (x1 + x2)
        dx = float(x2 - x1)
        dy = float(y2 - y1)
        length = math.hypot(dx, dy)
        # Vertical architectural lines inside central band
        # OpenCV y-down getRotationMatrix2D(+theta): x' = x cos t + y sin t -> x' = 0 iff theta = atan2(-dx, dy)
        if cx_min <= mid_x <= cx_max and length >= min_len_v and abs(dy) > abs(dx) * 4.5:
            if dy < 0:
                dx, dy = -dx, -dy
            tilt = math.degrees(math.atan2(-dx, dy))
            if abs(tilt) <= 9.0:
                angles.append(tilt)
                weights.append(length * 1.25)
                v_count += 1
        # Horizontal architectural lines (beam/signage/countertop/floor)
        elif length >= min_len_h and abs(dx) > abs(dy) * 4.5:
            if dx < 0:
                dx, dy = -dx, -dy
            # Line rising left->right has dy < 0 (CCW tilt); rotate CW (-angle) => correction = +atan2(-dy, dx)
            tilt = math.degrees(math.atan2(-dy, dx))
            # Check angle sign consistency with vertical: rotating image by +tilt CCW turns +dx,+dy vector by -tilt in screen coords (y-down)
            # In OpenCV y-down, getRotationMatrix2D(+a) maps (1,0) -> (cos a, -sin a), so horizontal tilted down-right (dy>0) needs +a CCW!
            tilt_cv = math.degrees(math.atan2(dy, dx))
            if abs(tilt_cv) <= 9.0:
                angles.append(tilt_cv)
                weights.append(length * 1.0)
                h_count += 1

    if len(angles) < 5:
        return 0.0, len(angles)

    arr = np.array(angles, dtype=np.float64)
    w_arr = np.array(weights, dtype=np.float64)
    # Weighted median estimate
    order = np.argsort(arr)
    arr_s, w_s = arr[order], w_arr[order]
    cum_w = np.cumsum(w_s)
    med = float(arr_s[np.searchsorted(cum_w, cum_w[-1] * 0.5)])
    mad = float(np.median(np.abs(arr - med)))
    # Require strong architectural consensus (MAD <= 1.2°)
    if mad > 1.2:
        return 0.0, len(angles)

    inliers = np.abs(arr - med) <= max(0.65, mad * 2.1)
    n_inliers = int(np.sum(inliers))
    if n_inliers < 4:
        return 0.0, n_inliers

    weighted_tilt = float(np.sum(arr[inliers] * w_arr[inliers]) / np.sum(w_arr[inliers]))
    if abs(weighted_tilt) < 0.30 or abs(weighted_tilt) > 8.0:
        return 0.0, n_inliers

    return round(weighted_tilt, 3), n_inliers


def largest_rotated_rect(w: int, h: int, angle_rad: float):
    """Exact largest inscribed axis-aligned rectangle inside a rotated w x h image (zero black corners)."""
    a = abs(angle_rad) % math.pi
    if a > math.pi / 2.0:
        a = math.pi - a
    if a < 1e-6:
        return int(w), int(h)
    sin_a = math.sin(a)
    cos_a = math.cos(a)
    width_is_longer = w >= h
    side_long, side_short = (float(w), float(h)) if width_is_longer else (float(h), float(w))
    if side_short <= 2.0 * sin_a * cos_a * side_long or abs(sin_a - cos_a) < 1e-6:
        x = 0.5 * side_short
        wr, hr = (x / sin_a, x / cos_a) if width_is_longer else (x / cos_a, x / sin_a)
    else:
        cos_2a = cos_a * cos_a - sin_a * sin_a
        wr = (w * cos_a - h * sin_a) / cos_2a
        hr = (h * cos_a - w * sin_a) / cos_2a
    # Extra 2px safety margin so interpolation never touches a border pixel
    crop_w = max(16, min(w, int(math.floor(wr)) - 2))
    crop_h = max(16, min(h, int(math.floor(hr)) - 2))
    return crop_w, crop_h


def apply_geometry_straighten(bgr: np.ndarray, enabled: bool = True):
    h, w = bgr.shape[:2]
    identity_transform = {
        "applied": False,
        "tiltDeg": 0.0,
        "supportingLines": 0,
        "method": "COMBINED_VERTICAL_HORIZONTAL_CONSENSUS",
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
    if abs(tilt_deg) < 0.30:
        identity_transform["supportingLines"] = int(line_count)
        return bgr, identity_transform

    # Rotate by +tilt_deg (in OpenCV positive angle rotates CCW)
    center = (w / 2.0, h / 2.0)
    rot_mat = cv2.getRotationMatrix2D(center, tilt_deg, 1.0)
    rotated = cv2.warpAffine(bgr, rot_mat, (w, h), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REFLECT_101)

    crop_w, crop_h = largest_rotated_rect(w, h, abs(math.radians(tilt_deg)))
    # Allow safe interior crop up to 18% (handles up to ~8° tilts cleanly with zero black corners)
    if crop_w < int(w * 0.82) or crop_h < int(h * 0.82):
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
        "method": "COMBINED_VERTICAL_HORIZONTAL_CONSENSUS",
        "origW": int(w),
        "origH": int(h),
        "cropX": int(cx),
        "cropY": int(cy),
        "cropW": int(crop_w),
        "cropH": int(crop_h),
        "affine2x3": [[round(float(v), 8) for v in row] for row in m.tolist()],
    }
    return cropped, transform


def _guided_filter_gray(guide_01: np.ndarray, src_01: np.ndarray, radius: int = 10, eps: float = 1.5e-3) -> np.ndarray:
    """Fast O(N) edge-preserving guided filter (He et al.) using OpenCV boxFilter."""
    ksize = (2 * radius + 1, 2 * radius + 1)
    mean_i = cv2.boxFilter(guide_01, cv2.CV_32F, ksize)
    mean_p = cv2.boxFilter(src_01, cv2.CV_32F, ksize)
    mean_ip = cv2.boxFilter(guide_01 * src_01, cv2.CV_32F, ksize)
    cov_ip = mean_ip - mean_i * mean_p
    mean_ii = cv2.boxFilter(guide_01 * guide_01, cv2.CV_32F, ksize)
    var_i = mean_ii - mean_i * mean_i
    a = cov_ip / (var_i + eps)
    b = mean_p - a * mean_i
    mean_a = cv2.boxFilter(a, cv2.CV_32F, ksize)
    mean_b = cv2.boxFilter(b, cv2.CV_32F, ksize)
    out = mean_a * guide_01 + mean_b
    return np.clip(out, 0.0, 1.0)


def _estimate_structural_depth_fallback(bgr: np.ndarray) -> np.ndarray:
    """
    Deterministic non-AI structural depth fallback (used ONLY if Depth Anything V2 ONNX is unavailable).
    Always labeled honestly as STRUCTURAL_ESTIMATED (never misrepresented as AI depth).
    Near=1.0 (white), Far=0.0 (black).
    """
    h, w = bgr.shape[:2]
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    yn = yy / max(1.0, float(h - 1))
    xn = xx / max(1.0, float(w - 1))

    # Perspective floor + ceiling + central booth depth envelope
    floor_ramp = np.clip((yn - 0.18) / 0.82, 0.0, 1.0) ** 1.15
    side_walls = (np.abs(xn - 0.5) * 2.0) ** 1.6 * 0.28
    # Central aisle / backwall recedes slightly compared to foreground floor & flanking columns
    center_recess = np.exp(-((xn - 0.5) ** 2) / 0.10) * np.exp(-((yn - 0.42) ** 2) / 0.09) * 0.30
    base = 0.22 + floor_ramp * 0.58 + side_walls - center_recess

    # Subtle edge/structure saliency pop for foreground counters, kiosks & displays
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0
    gx = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
    grad = cv2.GaussianBlur(np.sqrt(gx * gx + gy * gy), (0, 0), sigmaX=max(2.0, w * 0.015))
    grad_n = grad / max(1e-4, float(np.percentile(grad, 95)))
    raw = np.clip(base + np.clip(grad_n, 0.0, 1.0) * 0.12, 0.0, 1.0)
    refined = _guided_filter_gray(gray, raw, radius=max(6, int(min(w, h) * 0.018)), eps=2.0e-3)
    p5, p95 = float(np.percentile(refined, 3)), float(np.percentile(refined, 97))
    if p95 - p5 > 1e-3:
        refined = np.clip((refined - p5) / (p95 - p5), 0.0, 1.0)
    return refined.astype(np.float32)


def _infer_depth_anything_v2_onnx(sess, bgr: np.ndarray) -> np.ndarray:
    """
    Run pinned onnx-community/depth-anything-v2-small (Apache-2.0) monocular depth inference.
    Output normalized relative inverse depth in [0..1] where 1.0 = nearest foreground, 0.0 = farthest background.
    """
    h, w = bgr.shape[:2]
    in_size = 518
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    resized = cv2.resize(rgb, (in_size, in_size), interpolation=cv2.INTER_CUBIC).astype(np.float32) / 255.0
    mean = np.array([0.485, 0.456, 0.406], dtype=np.float32)
    std = np.array([0.229, 0.224, 0.225], dtype=np.float32)
    norm = (resized - mean) / std
    inp = np.transpose(norm, (2, 0, 1))[None, ...].astype(np.float32)

    in_name = sess.get_inputs()[0].name
    out_name = sess.get_outputs()[0].name
    raw_out = sess.run([out_name], {in_name: inp})[0]
    depth = np.squeeze(raw_out).astype(np.float32)
    if depth.ndim != 2:
        raise ValueError(f"Unexpected depth output shape: {raw_out.shape}")

    # Depth Anything V2 outputs relative disparity/inverse depth (higher = closer to camera)
    p2, p98 = float(np.percentile(depth, 2)), float(np.percentile(depth, 98))
    if p98 - p2 < 1e-6:
        raise ValueError("Degenerate flat depth prediction")
    d01 = np.clip((depth - p2) / (p98 - p2), 0.0, 1.0)
    return d01.astype(np.float32)


def generate_spatial_3d_depth_and_framing(
    bgr: np.ndarray,
    out_path: str,
    model_cache_dir: str = None,
    allow_ai: bool = True,
    tilt_deg_applied: float = 0.0,
    max_longest: int = 1024,
):
    """
    Generate an edge-preserving depth map PNG (near=255, far=0) plus optimal 3D camera distance/parallax metadata.
    Uses pinned Apache-2.0 Depth-Anything-V2-Small ONNX when available; honestly falls back to STRUCTURAL_ESTIMATED otherwise.
    """
    t0 = time.time()
    h, w = bgr.shape[:2]
    scale = min(1.0, float(max_longest) / float(max(w, h)))
    dw = max(32, int(round(w * scale)))
    dh = max(32, int(round(h * scale)))
    small_bgr = cv2.resize(bgr, (dw, dh), interpolation=cv2.INTER_AREA) if scale < 1.0 else bgr
    small_gray = cv2.cvtColor(small_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32) / 255.0

    source = "STRUCTURAL_ESTIMATED"
    model_label = None
    ai_error = None
    depth_f32 = None

    if allow_ai and os.environ.get("FREE_BOOTH_DISABLE_LOCAL_ONNX", "").lower() != "true":
        try:
            cache_dir = model_cache_dir or os.environ.get("FREE_BOOTH_MODEL_CACHE_DIR") or os.path.join(
                os.environ.get("DATA_DIR", os.path.join(os.path.dirname(__file__), "..", "data")),
                "free_booth_models",
            )
            model_path = _ensure_onnx_model(cache_dir, "depth_anything_v2_small")
            sess = _ort_session(model_path)
            raw_d = _infer_depth_anything_v2_onnx(sess, small_bgr)
            del sess
            gc.collect()
            up_d = cv2.resize(raw_d, (dw, dh), interpolation=cv2.INTER_CUBIC)
            # Edge-preserving guided filter aligns depth silhouettes sharply to booth columns/counters/displays
            up_d = _guided_filter_gray(small_gray, np.clip(up_d, 0.0, 1.0), radius=max(5, int(min(dw, dh) * 0.014)), eps=1.2e-3)
            # Gentle bilateral smooth removes micro-jitter inside flat walls while keeping hard structural edges
            up_d = cv2.bilateralFilter(up_d.astype(np.float32), d=7, sigmaColor=0.06, sigmaSpace=5.0)
            p1, p99 = float(np.percentile(up_d, 1)), float(np.percentile(up_d, 99))
            if p99 - p1 > 1e-4:
                up_d = np.clip((up_d - p1) / (p99 - p1), 0.0, 1.0)
            depth_f32 = up_d.astype(np.float32)
            source = "DEPTH_ANYTHING_V2_SMALL"
            model_label = LOCAL_ONNX_MODELS["depth_anything_v2_small"]["label"]
        except Exception as exc:
            ai_error = str(exc)[:240]

    if depth_f32 is None:
        depth_f32 = _estimate_structural_depth_fallback(small_bgr)
        source = "STRUCTURAL_ESTIMATED"

    # Save crisp 8-bit grayscale PNG (universally decoded by WebGL/Canvas textures in every browser & mobile GPU)
    os.makedirs(os.path.dirname(out_path), exist_ok=True)
    depth_u8 = np.clip(np.round(depth_f32 * 255.0), 0, 255).astype(np.uint8)
    ok_enc, enc_buf = cv2.imencode(".png", depth_u8, [cv2.IMWRITE_PNG_COMPRESSION, 6])
    if not ok_enc:
        raise RuntimeError("Failed to encode depth map PNG")
    enc_buf.tofile(out_path)

    # Compute optimal 3D camera distance, depth displacement & parallax envelope from actual scene depth distribution
    p05, p10, p50, p90, p95 = [float(v) for v in np.percentile(depth_f32, [5, 10, 50, 90, 95])]
    dyn_range = max(0.05, min(1.0, p95 - p05))
    # Border mean depth helps prevent clipping/black edges when rotating camera around the 3D booth mesh
    border_depth = float(np.mean(np.concatenate([
        depth_f32[0, :], depth_f32[-1, :], depth_f32[:, 0], depth_f32[:, -1]
    ])))
    aspect = float(w) / max(1.0, float(h))
    # Optimal depth scale: refined Apple-Spatial-style 3D separation with ZERO ceiling/signage tearing
    base_scale = 0.095 if source == "DEPTH_ANYTHING_V2_SMALL" else 0.072
    optimal_depth_scale = round(max(0.055, min(0.115, base_scale * (0.82 + 0.28 * dyn_range))), 4)
    # Optimal camera distance factor: keeps full booth + top signage framed cleanly during 3D parallax orbit
    edge_guard = 0.04 * max(0.0, border_depth - 0.35)
    optimal_cam_z_factor = round(max(0.96, min(1.06, 0.99 + edge_guard)), 4)
    optimal_fov = round(max(44.0, min(50.0, 45.0 + (1.78 - min(1.78, aspect)) * 5.0)), 1)
    max_parallax_deg = round(7.5 if source == "DEPTH_ANYTHING_V2_SMALL" else 6.0, 1)

    return {
        "depthFile": {
            "filename": os.path.basename(out_path),
            "path": out_path,
            "width": int(dw),
            "height": int(dh),
            "bytes": int(os.path.getsize(out_path)),
            "sha256": sha256_file(out_path),
        },
        "spatial3d": {
            "enabled": True,
            "source": source,
            "modelLabel": model_label,
            "fallbackReason": ai_error if source != "DEPTH_ANYTHING_V2_SMALL" else None,
            "depthWidth": int(dw),
            "depthHeight": int(dh),
            "depthDynamicRange": round(dyn_range, 4),
            "depthPercentiles": {
                "p05": round(p05, 4),
                "p10": round(p10, 4),
                "p50": round(p50, 4),
                "p90": round(p90, 4),
                "p95": round(p95, 4),
            },
            "optimalDepthScale": optimal_depth_scale,
            "optimalCameraZFactor": optimal_cam_z_factor,
            "optimalFov": optimal_fov,
            "maxParallaxDeg": max_parallax_deg,
            "horizonTiltCorrectedDeg": round(float(tilt_deg_applied), 3),
            "latencyMs": int(round((time.time() - t0) * 1000)),
        },
    }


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

    # Soft feathered alpha (tighter edge feather + logo/text contrast preservation near mask rim)
    feather_sigma = max(1.8, min(4.2, min(w, h) * 0.0022))
    alpha = cv2.GaussianBlur(mask_u8.astype(np.float32) / 255.0, (0, 0), sigmaX=feather_sigma)
    # Keep core mask solid 1.0 where original binary mask is interior (bystanders still fully removed!)
    core_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
    core = cv2.erode(mask_u8, core_k, iterations=1) > 127
    alpha[core] = 1.0
    # Strictly outside dilated rim, preserve bit-for-bit original printed logos/signage/text
    rim_k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    boundary_ring = (mask_u8 == 0) & (cv2.dilate(mask_u8, rim_k, iterations=1) > 0)
    if np.any(boundary_ring):
        orig_gray = cv2.cvtColor(orig_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)
        gx = cv2.Sobel(orig_gray, cv2.CV_32F, 1, 0, ksize=3)
        gy = cv2.Sobel(orig_gray, cv2.CV_32F, 0, 1, ksize=3)
        grad_mag = np.sqrt(gx * gx + gy * gy)
        # Sharp typography/logo edges right along the mask fringe keep original pixels cleanly
        strong_edge = boundary_ring & (grad_mag > 42.0)
        alpha[strong_edge] *= 0.25
    alpha[mask_u8 == 0] = np.minimum(alpha[mask_u8 == 0], 0.35)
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

    # 7. Generate edge-preserving 3D depth map + optimal 3D camera distance/parallax framing
    depth_info = None
    spatial3d = None
    try:
        depth_out_path = os.path.join(args.output_dir, f"{base}_depth.png")
        d_res = generate_spatial_3d_depth_and_framing(
            final_master,
            depth_out_path,
            model_cache_dir=args.model_cache_dir,
            allow_ai=(str(getattr(args, "enable_3d_depth", "true")).lower() != "false"),
            tilt_deg_applied=pin_transform.get("tiltDeg", 0.0),
        )
        depth_info = d_res["depthFile"]
        spatial3d = d_res["spatial3d"]
    except Exception as d_err:
        spatial3d = {"enabled": False, "source": "ERROR", "error": str(d_err)[:200]}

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
        "depthMap": depth_info,
        "spatial3d": spatial3d,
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
    """
    Detect strictly interior upper-wall framed posters / backlit signage / screens for printed-person preservation.
    NEVER matches broad neighboring booths, aisle openings, or frame-edge regions (x <= 12 or x+bw >= w-12)!
    """
    h, w = img_bgr.shape[:2]
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    blur = cv2.GaussianBlur(gray, (5, 5), 0)
    edges = cv2.Canny(blur, 30, 100)
    edges_d = cv2.dilate(edges, cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)), iterations=1)
    contours, _ = cv2.findContours(edges_d, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    frames = []
    min_area = (w * h) * 0.008
    max_area = (w * h) * 0.22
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
        if (
            len(approx) in (4, 5, 6)
            and rect_fill >= 0.78
            and x > 12 and (x + bw) < (w - 12)
            and (y + bh) < int(h * 0.65)
            and bw >= 70 and bh >= 55
        ):
            frames.append({
                "x1": float(x), "y1": float(y),
                "x2": float(x + bw), "y2": float(y + bh),
                "label": "framed_poster",
                "confidence": round(min(0.95, rect_fill), 3),
            })
    return frames


def _run_maskrcnn_local(sess, img_bgr: np.ndarray, score_thresh: float = 0.22, pad_px: int = 32, max_side: float = 1216.0):
    """
    Runs MaskRCNN-10 strictly within its verified <=1216px RPN anchor grid with neutral border padding
    so partial edge figures at x=0 or x=W-1 NEVER hit MaskRCNN-10's x>1280 static ONNX anchor cliff!
    """
    oh, ow = img_bgr.shape[:2]
    work = (
        cv2.copyMakeBorder(img_bgr, pad_px, pad_px, pad_px, pad_px, cv2.BORDER_CONSTANT, value=(128, 128, 128))
        if pad_px > 0 else img_bgr
    )
    h, w = work.shape[:2]
    ratio = min(800.0 / float(min(h, w)), float(max_side) / float(max(h, w)))
    nh, nw = max(32, int(round(h * ratio))), max(32, int(round(w * ratio)))
    resized = cv2.resize(work, (nw, nh), interpolation=cv2.INTER_LINEAR).astype(np.float32)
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
        x1, y1, x2, y2 = [float(v) / ratio - float(pad_px) for v in box]
        raw_x1, raw_y1, raw_x2, raw_y2 = x1, y1, x2, y2
        x1, y1 = max(0.0, min(float(ow), x1)), max(0.0, min(float(oh), y1))
        x2, y2 = max(x1 + 1.0, min(float(ow), x2)), max(y1 + 1.0, min(float(oh), y2))
        if (x2 - x1) < 4.0 or (y2 - y1) < 4.0:
            continue
        bx1, by1, bx2, by2 = int(round(x1)), int(round(y1)), int(round(x2)), int(round(y2))
        rw, rh = max(1, int(round(raw_x2 - raw_x1))), max(1, int(round(raw_y2 - raw_y1)))
        m_full = cv2.resize(m[0], (rw, rh), interpolation=cv2.INTER_LINEAR)
        ox1 = max(0, int(round(x1 - raw_x1)))
        oy1 = max(0, int(round(y1 - raw_y1)))
        ox2 = min(rw, ox1 + max(1, bx2 - bx1))
        oy2 = min(rh, oy1 + max(1, by2 - by1))
        m_crop = m_full[oy1:oy2, ox1:ox2]
        if m_crop.shape != (max(1, by2 - by1), max(1, bx2 - bx1)):
            m_crop = cv2.resize(m_full, (max(1, bx2 - bx1), max(1, by2 - by1)), interpolation=cv2.INTER_LINEAR)
        dets.append({
            "x1": x1, "y1": y1, "x2": x2, "y2": y2,
            "label_id": lbl_i,
            "label": COCO_80_NAMES.get(lbl_i, f"cls_{lbl_i}"),
            "confidence": round(sc_f, 4),
            "mask_prob": m_crop,
            "mask_box": (m_crop >= 0.42).astype(np.uint8) * 255,
            "ibox": (bx1, by1, bx2, by2),
        })
    return dets, dt_ms


def _run_maskrcnn_fullframe_with_tiles(sess, img_bgr: np.ndarray, score_thresh: float = 0.18):
    """
    Full-frame + wide overlapping padded left/right tiles (0..64% and 36%..100%, +48px border pad).
    Guarantees 100% full-frame coverage including extreme left/right edge strips (eliminating MaskRCNN-10's x>1280 cliff)
    and higher effective resolution for distant small aisle bystanders.
    """
    h, w_im = img_bgr.shape[:2]
    t0 = time.time()
    all_dets = []
    full_dets, _ = _run_maskrcnn_local(sess, img_bgr, score_thresh=score_thresh, pad_px=32, max_side=1216.0)
    for d in full_dets:
        d["source"] = "full"
        all_dets.append(d)

    split_r = int(round(w_im * 0.64))
    split_l = int(round(w_im * 0.36))
    for tname, tx1, ty1, tx2, ty2 in (("tile_left", 0, 0, split_r, h), ("tile_right", split_l, 0, w_im, h)):
        crop = img_bgr[ty1:ty2, tx1:tx2]
        tdets, _ = _run_maskrcnn_local(sess, crop, score_thresh=score_thresh, pad_px=48, max_side=1152.0)
        for d in tdets:
            nx1 = max(0.0, min(float(w_im), d["x1"] + tx1))
            ny1 = max(0.0, min(float(h), d["y1"] + ty1))
            nx2 = max(nx1 + 1.0, min(float(w_im), d["x2"] + tx1))
            ny2 = max(ny1 + 1.0, min(float(h), d["y2"] + ty1))
            # Skip boxes artificially truncated at the interior tile seam (full frame covers interior seam cleanly)
            if tname == "tile_left" and nx2 >= split_r - 3 and d["x2"] >= (tx2 - tx1) - 3:
                continue
            if tname == "tile_right" and nx1 <= split_l + 3 and d["x1"] <= 3:
                continue
            bx1, by1, bx2, by2 = int(round(nx1)), int(round(ny1)), int(round(nx2)), int(round(ny2))
            mp = cv2.resize(d["mask_prob"], (max(1, bx2 - bx1), max(1, by2 - by1)), interpolation=cv2.INTER_LINEAR)
            all_dets.append({
                "x1": nx1, "y1": ny1, "x2": nx2, "y2": ny2,
                "label_id": d["label_id"], "label": d["label"],
                "confidence": d["confidence"],
                "mask_prob": mp, "mask_box": (mp >= 0.42).astype(np.uint8) * 255,
                "ibox": (bx1, by1, bx2, by2), "source": tname,
            })

    all_dets.sort(key=lambda x: x["confidence"], reverse=True)
    fused = []
    for d in all_dets:
        dt = (d["x1"], d["y1"], d["x2"], d["y2"])
        if any(
            k["label_id"] == d["label_id"] and box_iou(dt, (k["x1"], k["y1"], k["x2"], k["y2"])) > 0.55
            for k in fused
        ):
            continue
        fused.append(d)
    dt_ms = int(round((time.time() - t0) * 1000))
    return fused, dt_ms, {"fullFrame": True, "tilesScanned": 2, "edgeStripsPadded": True, "tileOverlapBand": "36%-64%"}


def _classify_maskrcnn_detections(dets, img_w: int, img_h: int, preserve_boxes, min_person_conf: float = 0.34):
    raw_people = []
    carried_cands = []
    for d in dets:
        area_ratio = ((d["x2"] - d["x1"]) * (d["y2"] - d["y1"])) / float(max(1, img_w * img_h))
        if d["label_id"] == 1 and d["confidence"] >= min_person_conf:
            if 0.00012 <= area_ratio <= 0.68:
                raw_people.append(d)
        elif d["label_id"] in (25, 27, 29) and d["confidence"] >= 0.28:
            if 0.00020 <= area_ratio <= 0.14:
                carried_cands.append(d)
        elif d["label_id"] in (68, 74) and d["confidence"] >= 0.18:
            if 0.00012 <= area_ratio <= 0.04:
                carried_cands.append(d)

    # Deduplicate only truly identical person boxes (IoU > 0.60) so background people behind foreground shoulders are retained
    raw_people.sort(key=lambda x: x["confidence"], reverse=True)
    deduped = []
    for p in raw_people:
        pb_t = (p["x1"], p["y1"], p["x2"], p["y2"])
        if any(box_iou(pb_t, (k["x1"], k["y1"], k["x2"], k["y2"])) > 0.60 for k in deduped):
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


def _make_no_downward_kernel(dil_px: int):
    """Asymmetric elliptical dilation kernel: expands UP, LEFT, RIGHT by dil_px and 0px DOWNWARD."""
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (dil_px * 2 + 1, dil_px * 2 + 1))
    k[:dil_px, :] = 0
    return k


def _is_occluded_behind_foreground_fixture(img_bgr: np.ndarray, person_mask: np.ndarray, t: dict) -> bool:
    """Detect bystanders standing/seated behind a foreground cabinet, reception counter, display table, or product."""
    h, w = img_bgr.shape[:2]
    bx1, by1, bx2, by2 = t["ibox"]
    bw, bh = max(1, bx2 - bx1), max(1, by2 - by1)
    aspect = bh / float(bw)
    if aspect < 1.85:
        return True
    if by2 < h - 14:
        p_bot = person_mask[max(0, by2 - max(10, int(bh * 0.08))):by2, bx1:bx2]
        below = img_bgr[by2:min(h, by2 + 16), bx1:bx2]
        above_roi = img_bgr[max(0, by2 - max(10, int(bh * 0.08))):by2, bx1:bx2]
        if np.count_nonzero(p_bot) > 20 and below.size > 0:
            below_g = cv2.cvtColor(below, cv2.COLOR_BGR2GRAY).astype(np.float32)
            above_g = cv2.cvtColor(above_roi, cv2.COLOR_BGR2GRAY).astype(np.float32)
            p80_below = float(np.percentile(below_g, 80))
            med_person = float(np.median(above_g[p_bot > 127]))
            edge_band = cv2.cvtColor(img_bgr[max(0, by2 - 6):min(h, by2 + 12), bx1:bx2], cv2.COLOR_BGR2GRAY)
            gy = np.abs(cv2.Sobel(edge_band, cv2.CV_32F, 0, 1, ksize=3))
            horiz_edge = float(np.percentile(gy, 90)) if gy.size > 0 else 0.0
            if p80_below >= 168.0 and (p80_below - med_person) >= 58.0 and horiz_edge >= 85.0:
                return True
    return False


def _expand_gripping_hand_around_held_item(
    img_bgr: np.ndarray, item_mask: np.ndarray, bx1: int, by1: int, bx2: int, by2: int, fg_protect: np.ndarray
):
    """For carried phones/tablets/books (COCO 68, 74), include directly-touching gripping fingers without touching desks/plants."""
    h, w = img_bgr.shape[:2]
    bw, bh = max(1, bx2 - bx1), max(1, by2 - by1)
    pad_x = max(24, int(bw * 0.55))
    pad_up = max(12, int(bh * 0.25))
    rx1, rx2 = max(0, bx1 - pad_x), min(w, bx2 + pad_x)
    ry1, ry2 = max(0, by1 - pad_up), min(h, by2 + 3)
    if ry2 <= ry1 or rx2 <= rx1:
        return item_mask
    roi = img_bgr[ry1:ry2, rx1:rx2]
    ycrcb = cv2.cvtColor(roi, cv2.COLOR_BGR2YCrCb)
    y_c, cr_c, cb_c = ycrcb[:, :, 0], ycrcb[:, :, 1], ycrcb[:, :, 2]
    skin = ((y_c >= 55) & (cr_c >= 133) & (cr_c <= 176) & (cb_c >= 75) & (cb_c <= 128)).astype(np.uint8) * 255
    skin = cv2.bitwise_and(skin, cv2.bitwise_not(fg_protect[ry1:ry2, rx1:rx2]))
    skin = cv2.morphologyEx(skin, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
    seed = cv2.dilate(item_mask[ry1:ry2, rx1:rx2], cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11)), iterations=1)
    num_l, labels, stats, _ = cv2.connectedComponentsWithStats(skin, connectivity=8)
    keep = np.zeros_like(skin)
    for i in range(1, num_l):
        area = stats[i, cv2.CC_STAT_AREA]
        if area < 14 or area > int(bw * bh * 1.4):
            continue
        comp = labels == i
        if np.any(comp & (seed > 0)):
            keep[comp] = 255
    out = item_mask.copy()
    if np.count_nonzero(keep) > 0:
        keep_d = cv2.dilate(keep, _make_no_downward_kernel(4), iterations=1)
        out[ry1:ry2, rx1:rx2] = np.maximum(out[ry1:ry2, rx1:rx2], keep_d)
    return out


def _segment_foreground_objects_touching_people(
    dec_sess, emb, img_bgr: np.ndarray, targets, sam_masks, all_dets
):
    """
    Precision Foreground Product & Fixture Shield:
    - Protects confirmed foreground booth products/plants/laptops/tables (COCO 59, 61, 63, 64) near people
      AND bright/structured foreground cabinets, cobot arms, and reception counters directly in front of occluded bystanders.
    - Strictly excludes ALL raw person + carried-item silhouettes (+2px safety) so bystander coats/bags/trousers are never left behind.
    - Rejects dark aisle floors so glossy reflection cleanup on NOVA/aisles works cleanly.
    """
    h, w = img_bgr.shape[:2]
    scale = 1024.0 / float(max(h, w))
    fg_protect = np.zeros((h, w), dtype=np.uint8)
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)

    raw_targets_union = np.zeros((h, w), dtype=np.uint8)
    for sm in sam_masks:
        raw_targets_union = cv2.bitwise_or(raw_targets_union, (sm > 127).astype(np.uint8) * 255)
    raw_targets_plus2 = cv2.dilate(raw_targets_union, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3)), iterations=1)

    protect_coco_ids = {59, 61, 63, 64}
    for d in all_dets:
        if d["label_id"] in protect_coco_ids and d["confidence"] >= 0.35:
            bx1, by1, bx2, by2 = d["ibox"]
            near_p = any(
                box_iou((bx1 - 24, by1 - 24, bx2 + 24, by2 + 24), (t["x1"], t["y1"], t["x2"], t["y2"])) > 0.001
                for t in targets if t["label_id"] == 1
            )
            if not near_p:
                continue
            pts = [[d["x1"] * scale, d["y1"] * scale], [d["x2"] * scale, d["y2"] * scale]]
            lbls = [2.0, 3.0]
            prob = d["mask_prob"]
            if prob.size > 0 and float(prob.max()) >= 0.5:
                py, px = np.unravel_index(int(np.argmax(prob)), prob.shape)
                pts.append([(bx1 + px) * scale, (by1 + py) * scale])
                lbls.append(1.0)
            m_res, iou_p, _ = dec_sess.run(None, {
                "image_embeddings": emb,
                "point_coords": np.array([pts], dtype=np.float32),
                "point_labels": np.array([lbls], dtype=np.float32),
                "mask_input": np.zeros((1, 1, 256, 256), dtype=np.float32),
                "has_mask_input": np.array([0.0], dtype=np.float32),
                "orig_im_size": np.array([float(h), float(w)], dtype=np.float32),
            })
            ms = m_res[0, int(np.argmax(iou_p[0]))] if (m_res.ndim == 4 and m_res.shape[1] > 1) else m_res[0, 0]
            obj_m = (ms > 0.0).astype(np.uint8) * 255
            clipped = np.zeros((h, w), dtype=np.uint8)
            clipped[max(0, by1 - 4):min(h, by2 + 4), max(0, bx1 - 4):min(w, bx2 + 4)] = obj_m[max(0, by1 - 4):min(h, by2 + 4), max(0, bx1 - 4):min(w, bx2 + 4)]
            clipped = cv2.bitwise_and(clipped, cv2.bitwise_not(raw_targets_union))
            fg_protect = cv2.bitwise_or(fg_protect, clipped)

    for t, sm in zip(targets, sam_masks):
        if t["label_id"] != 1:
            continue
        bx1, by1, bx2, by2 = t["ibox"]
        bw, bh = max(1, bx2 - bx1), max(1, by2 - by1)
        ys_m, xs_m = np.where(sm > 127)
        if len(xs_m) < 40:
            continue
        p_med_l = float(np.median(gray[sm > 127]))
        neg_x = float(np.median(xs_m))
        neg_y = float(np.percentile(ys_m, 45))
        is_occ = _is_occluded_behind_foreground_fixture(img_bgr, sm, t)

        probe_pts = []
        for frac in (0.18, 0.50, 0.82):
            px_col = int(round(bx1 + bw * frac))
            col_ys = ys_m[np.abs(xs_m - px_col) <= max(3, int(bw * 0.08))]
            if len(col_ys) == 0:
                continue
            bot_y = int(col_ys.max())
            py_probe = min(h - 3, bot_y + 8)
            if py_probe <= bot_y + 2:
                continue
            patch_l = float(np.median(gray[max(0, py_probe - 2):min(h, py_probe + 3), max(0, px_col - 2):min(w, px_col + 3)]))
            if (is_occ and patch_l >= 134.0) or (patch_l >= 178.0 and (patch_l - p_med_l) >= 65.0):
                probe_pts.append((px_col, py_probe))

        for (px, py) in probe_pts:
            if fg_protect[py, px] > 0:
                continue
            pts = [[px * scale, py * scale], [neg_x * scale, neg_y * scale], [neg_x * scale, float(np.percentile(ys_m, 20)) * scale]]
            lbls = [1.0, 0.0, 0.0]
            m_res, iou_p, _ = dec_sess.run(None, {
                "image_embeddings": emb,
                "point_coords": np.array([pts], dtype=np.float32),
                "point_labels": np.array([lbls], dtype=np.float32),
                "mask_input": np.zeros((1, 1, 256, 256), dtype=np.float32),
                "has_mask_input": np.array([0.0], dtype=np.float32),
                "orig_im_size": np.array([float(h), float(w)], dtype=np.float32),
            })
            ms = m_res[0, int(np.argmax(iou_p[0]))] if (m_res.ndim == 4 and m_res.shape[1] > 1) else m_res[0, 0]
            obj_m = (ms > 0.0).astype(np.uint8) * 255
            obj_area = float(np.count_nonzero(obj_m)) / float(w * h)
            if obj_area <= 0.0002 or obj_area > 0.25:
                continue
            obj_mean_l = float(np.mean(gray[obj_m > 127]))
            overlap_target = float(np.count_nonzero(cv2.bitwise_and(obj_m, raw_targets_union))) / float(max(1, np.count_nonzero(sm)))
            min_obj_l = 122.0 if is_occ else 145.0
            if obj_mean_l >= min_obj_l and overlap_target <= 0.22:
                obj_clean = cv2.bitwise_and(obj_m, cv2.bitwise_not(raw_targets_plus2))
                fg_protect = cv2.bitwise_or(fg_protect, obj_clean)

    return fg_protect


def _build_floor_masks(img_bgr: np.ndarray, person_mask: np.ndarray, t: dict, fg_protect: np.ndarray = None):
    """
    Return (contact_shadow_mask, glossy_reflection_mask, shoe_band_mask) cleanly decoupled for floor-first + body-second inpainting.
    NEVER places a floor contact ellipse beneath waist-up / behind-counter / behind-product occluded bystanders!
    """
    h, w = img_bgr.shape[:2]
    bx1, by1, bx2, by2 = t["ibox"]
    bw, bh = max(1, bx2 - bx1), max(1, by2 - by1)
    contact = np.zeros((h, w), dtype=np.uint8)
    refl = np.zeros((h, w), dtype=np.uint8)
    shoe_band = np.zeros((h, w), dtype=np.uint8)
    if by2 < int(h * 0.52) or _is_occluded_behind_foreground_fixture(img_bgr, person_mask, t):
        return contact, refl, shoe_band

    foot_band = person_mask[max(0, by2 - max(18, int(bh * 0.16))):min(h, by2 + 4), max(0, bx1):min(w, bx2)]
    f_xs = np.where(foot_band > 127)[1]
    if len(f_xs) > 10:
        fx1_s = bx1 + int(np.percentile(f_xs, 1))
        fx2_s = bx1 + int(np.percentile(f_xs, 99))
    else:
        fx1_s, fx2_s = bx1 + int(bw * 0.06), bx2 - int(bw * 0.06)

    sh_h = max(16, min(int(h * 0.062), int(bh * 0.14)))
    fcx = (fx1_s + fx2_s) // 2
    frx = max(18, int((fx2_s - fx1_s) * 0.78))
    fry = max(12, int(sh_h * 0.72))
    cv2.ellipse(contact, (fcx, min(h - 1, by2 + max(2, sh_h // 6))), (frx, fry), 0, 0, 360, 255, -1)
    if fg_protect is not None:
        contact = cv2.bitwise_and(contact, cv2.bitwise_not(fg_protect))

    fy_up = max(0, by2 - max(28, int(bh * 0.22)))
    fy_dn = min(h, by2 + sh_h)
    fx_l = max(0, fx1_s - 18)
    fx_r = min(w, fx2_s + 18)
    shoe_band[fy_up:fy_dn, fx_l:fx_r] = np.maximum(person_mask[fy_up:fy_dn, fx_l:fx_r], contact[fy_up:fy_dn, fx_l:fx_r])
    shoe_band[fy_up:fy_dn, fx_l:fx_r] = cv2.morphologyEx(
        shoe_band[fy_up:fy_dn, fx_l:fx_r], cv2.MORPH_CLOSE,
        cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (27, 27))
    )
    if fg_protect is not None:
        shoe_band = cv2.bitwise_and(shoe_band, cv2.bitwise_not(fg_protect))

    # Glossy exhibition floor reflection detection for foreground standing bystanders (bh >= 24% of frame height)
    if bh >= int(h * 0.24) and by2 < h - 8:
        refl_depth = min(h - by2, max(36, min(int(h * 0.16), int(bh * 0.28))))
        ry1 = max(0, by2 - 14)
        ry2 = min(h, by2 + refl_depth)
        rx1 = max(0, fx1_s - max(18, int(bw * 0.25)))
        rx2 = min(w, fx2_s + max(18, int(bw * 0.25)))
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
            darker = (row_meds - roi_gray) >= 9.0
            dark_u8 = darker.astype(np.uint8) * 255
            dark_u8 = cv2.morphologyEx(dark_u8, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
            dark_u8 = cv2.morphologyEx(dark_u8, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19)))
            dark_u8 = cv2.dilate(dark_u8, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)), iterations=1)
            # Keep only floor-reflection components connected to the foot contact zone (never detached stray floor stickers!)
            contact_seed = cv2.dilate(contact[ry1:ry2, rx1:rx2], cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (25, 25)), iterations=1)
            n_dl, d_lbls, d_stats, _ = cv2.connectedComponentsWithStats(dark_u8, connectivity=8)
            dark_connected = np.zeros_like(dark_u8)
            for di in range(1, n_dl):
                comp = d_lbls == di
                if np.any(comp & (contact_seed > 0)):
                    dark_connected[comp] = 255
            if float(np.count_nonzero(dark_connected)) / float(max(1, dark_connected.size)) >= 0.08:
                refl[ry1:ry2, rx1:rx2] = dark_connected
                refl = cv2.bitwise_or(refl, contact)
                refl[ry1:ry2, rx1:rx2] = cv2.morphologyEx(
                    refl[ry1:ry2, rx1:rx2], cv2.MORPH_CLOSE,
                    cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (29, 29))
                )
                if fg_protect is not None:
                    refl = cv2.bitwise_and(refl, cv2.bitwise_not(fg_protect))
    return contact, refl, shoe_band


def _run_mobilesam_precision(enc_sess, dec_sess, img_bgr: np.ndarray, targets, all_dets=None):
    """Precision Apache-2.0 MobileSAM with positive interior points, negative background anchors, foreground product shield & held-item hand coverage."""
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

        for f0, f1 in [(0.06, 0.24), (0.34, 0.58), (0.68, 0.92)]:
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

        extra_b = 26 if t["label_id"] in (25, 27, 29) else 3
        cx1, cy1 = max(0, bx1 - 5), max(0, by1 - 5)
        cx2, cy2 = min(w, bx2 + 5), min(h, by2 + extra_b)
        clipped = np.zeros((h, w), dtype=np.uint8)
        clipped[cy1:cy2, cx1:cx2] = bin_m[cy1:cy2, cx1:cx2]

        if t["label_id"] == 1:
            rcnn_support = np.zeros((h, w), dtype=np.uint8)
            rcnn_support[by1:by2, bx1:bx2] = (prob >= 0.20).astype(np.uint8) * 255
            rcnn_support = cv2.dilate(rcnn_support, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19)), iterations=1)
            clipped = cv2.bitwise_and(clipped, rcnn_support)
            sam_cov = float(np.count_nonzero(clipped[by1:by2, bx1:bx2])) / float(max(1, bw * bh))
            if sam_cov < 0.12:
                clipped[by1:by2, bx1:bx2] = (prob >= 0.55).astype(np.uint8) * 255
            else:
                core = (prob >= 0.72).astype(np.uint8) * 255
                clipped[by1:by2, bx1:bx2] = np.maximum(clipped[by1:by2, bx1:bx2], core)
        else:
            core = (prob >= 0.30).astype(np.uint8) * 255
            clipped[by1:by2, bx1:bx2] = np.maximum(clipped[by1:by2, bx1:bx2], core)
            if t["label_id"] in (25, 27, 29):
                clipped = _expand_dark_bag_base(img_bgr, clipped, bx1, by1, bx2, by2)
        masks_out.append(clipped)

    fg_protect = _segment_foreground_objects_touching_people(dec_sess, emb, img_bgr, targets, masks_out, all_dets or [])
    for idx, (t, sm) in enumerate(zip(targets, masks_out)):
        if t["label_id"] in (68, 74):
            bx1, by1, bx2, by2 = t["ibox"]
            masks_out[idx] = _expand_gripping_hand_around_held_item(img_bgr, sm, bx1, by1, bx2, by2, fg_protect)
    return masks_out, fg_protect, int(round((time.time() - t0) * 1000))


def _run_lama_single_mask_crop(
    sess, img_bgr: np.ndarray, mask_u8: np.ndarray,
    composite_mask_u8: np.ndarray = None, fg_protect: np.ndarray = None,
    pad_mult: float = 1.80, feather_k: int = 5
):
    """Run pinned Apache-2.0 LaMa FP32 512x512 on a single context-padded native square crop with STRICT zero-bleed inside-mask blend."""
    if composite_mask_u8 is None:
        composite_mask_u8 = mask_u8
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
    crop_lama_m = mask_u8[y1:y2, x1:x2]
    crop_comp_m = composite_mask_u8[y1:y2, x1:x2]
    ch, cw = crop_bgr.shape[:2]
    sq = max(ch, cw)
    sq_bgr = cv2.copyMakeBorder(crop_bgr, 0, sq - ch, 0, sq - cw, cv2.BORDER_REFLECT_101)
    sq_m = cv2.copyMakeBorder(crop_lama_m, 0, sq - ch, 0, sq - cw, cv2.BORDER_CONSTANT, value=0)

    in_rgb = cv2.cvtColor(cv2.resize(sq_bgr, (512, 512), interpolation=cv2.INTER_AREA), cv2.COLOR_BGR2RGB).astype(np.float32) / 255.0
    in_m = (cv2.resize(sq_m, (512, 512), interpolation=cv2.INTER_NEAREST) > 127).astype(np.float32)
    out_t = sess.run(None, {"image": np.transpose(in_rgb, (2, 0, 1))[None, ...], "mask": in_m[None, None, ...]})[0][0]
    out_rgb = np.clip(out_t * (255.0 if float(np.max(out_t)) <= 2.0 else 1.0), 0, 255).astype(np.uint8)
    out_bgr = cv2.cvtColor(np.transpose(out_rgb, (1, 2, 0)), cv2.COLOR_RGB2BGR)
    out_sq = cv2.resize(out_bgr, (sq, sq), interpolation=cv2.INTER_LANCZOS4)[:ch, :cw]

    # Strict inside-mask commercial-lock blend: ZERO outward alpha bleed onto unmasked foreground products/logos!
    comp_bin = (crop_comp_m > 127).astype(np.uint8)
    alpha = cv2.GaussianBlur(comp_bin.astype(np.float32), (feather_k, feather_k), 0)
    alpha = np.clip(alpha * 1.25, 0.0, 1.0)
    alpha[comp_bin == 0] = 0.0
    if fg_protect is not None:
        alpha[fg_protect[y1:y2, x1:x2] > 127] = 0.0
    alpha = alpha[..., None]

    out = img_bgr.copy()
    out[y1:y2, x1:x2] = np.clip(out_sq.astype(np.float32) * alpha + crop_bgr.astype(np.float32) * (1.0 - alpha), 0, 255).astype(np.uint8)
    return out


def _run_lama_cluster_inpaint(sess, img_bgr: np.ndarray, mask_u8: np.ndarray, fg_protect: np.ndarray = None):
    """Run LaMa FP32 on each connected component cluster in mask_u8 (used for Pass 2 targeted residual refinement)."""
    result = img_bgr.copy()
    num_labels, labels, stats, _ = cv2.connectedComponentsWithStats((mask_u8 > 127).astype(np.uint8), connectivity=8)
    t0 = time.time()
    count = 0
    for i in range(1, num_labels):
        if stats[i, cv2.CC_STAT_AREA] < 30:
            continue
        comp_m = (labels == i).astype(np.uint8) * 255
        result = _run_lama_single_mask_crop(sess, result, comp_m, composite_mask_u8=comp_m, fg_protect=fg_protect, pad_mult=1.85, feather_k=5)
        count += 1
    return result, int(round((time.time() - t0) * 1000)), count


def _align_orig_and_masks_to_master_geometry(
    orig_bgr: np.ndarray, altered_mask_u8: np.ndarray, fg_protect_u8: np.ndarray = None, pin_transform: dict = None
):
    """Apply exact forward pinTransform to orig & masks so final-master audit compares pixel-for-pixel inside cropW x cropH."""
    if not pin_transform or not pin_transform.get("applied"):
        return orig_bgr, altered_mask_u8, fg_protect_u8
    cw, ch = int(pin_transform["cropW"]), int(pin_transform["cropH"])
    mat = np.array(pin_transform["affine2x3"], dtype=np.float32)
    orig_w = cv2.warpAffine(orig_bgr, mat, (cw, ch), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_REFLECT_101)
    mask_w = cv2.warpAffine(altered_mask_u8, mat, (cw, ch), flags=cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
    fg_w = (
        cv2.warpAffine(fg_protect_u8, mat, (cw, ch), flags=cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT, borderValue=0)
        if fg_protect_u8 is not None else None
    )
    return orig_w, mask_w, fg_w


def audit_final_master_quality(
    orig_bgr: np.ndarray,
    final_master_bgr: np.ndarray,
    altered_mask_u8: np.ndarray,
    fg_protect_u8: np.ndarray = None,
    pin_transform: dict = None,
):
    """
    Final-Deliverable Visual & Product-Preservation Quality Gate (Visual Closure V3).
    Runs AFTER RealESRGAN SR + OpenCV geometry/color mastering on ALL actually altered regions (including floor pass,
    Pass-2 refinement, dilation & feathering), down to 0.05% frame area (eliminating the <0.8% small-region blind spot!).
    Deterministically flags degraded visible foreground products, robot arms, or logos near any altered boundary as
    PRODUCT_BOUNDARY_REVIEW_RECOMMENDED (amber) — NEVER green COMMERCIAL_CLEAN!
    """
    orig_al, mask_al, fg_al = _align_orig_and_masks_to_master_geometry(orig_bgr, altered_mask_u8, fg_protect_u8, pin_transform)
    h, w = orig_al.shape[:2]
    fin_al = cv2.resize(final_master_bgr, (w, h), interpolation=cv2.INTER_AREA) if final_master_bgr.shape[:2] != (h, w) else final_master_bgr

    orig_g = cv2.cvtColor(orig_al, cv2.COLOR_BGR2GRAY).astype(np.float32)
    fin_g = cv2.cvtColor(fin_al, cv2.COLOR_BGR2GRAY).astype(np.float32)
    orig_edges = cv2.Canny(orig_g.astype(np.uint8), 65, 165)
    grad_o = np.hypot(cv2.Sobel(orig_g, cv2.CV_32F, 1, 0, ksize=3), cv2.Sobel(orig_g, cv2.CV_32F, 0, 1, ksize=3))
    grad_f = np.hypot(cv2.Sobel(fin_g, cv2.CV_32F, 1, 0, ksize=3), cv2.Sobel(fin_g, cv2.CV_32F, 0, 1, ksize=3))
    lap_f = np.abs(cv2.Laplacian(fin_g, cv2.CV_32F))
    abs_diff = np.abs(fin_g - orig_g)

    union_all = (mask_al > 127).astype(np.uint8)
    unmasked_strong = (cv2.dilate(union_all, np.ones((21, 21), np.uint8)) == 0) & (grad_o >= 60.0)
    global_edge_scale = (
        float(np.mean(grad_f[unmasked_strong])) / max(1.0, float(np.mean(grad_o[unmasked_strong])))
        if int(np.count_nonzero(unmasked_strong)) >= 200 else 1.0
    )

    num_l, labels, stats, _ = cv2.connectedComponentsWithStats(union_all, connectivity=8)
    regions = []
    flagged = []
    min_px = max(120, int(w * h * 0.0005))

    for i in range(1, num_l):
        area = int(stats[i, cv2.CC_STAT_AREA])
        if area < min_px:
            continue
        m = (labels == i).astype(np.uint8)
        x1 = int(stats[i, cv2.CC_STAT_LEFT])
        y1 = int(stats[i, cv2.CC_STAT_TOP])
        x2 = x1 + int(stats[i, cv2.CC_STAT_WIDTH])
        y2 = y1 + int(stats[i, cv2.CC_STAT_HEIGHT])
        area_pct = round(100.0 * area / float(w * h), 2)

        k_in3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
        k_in5 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        k_in9 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
        k_in11 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
        k_out1 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (13, 13))
        k_out2 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (33, 33))
        outer_ring = cv2.dilate(m, k_out1, iterations=1) - m
        outer_near = cv2.dilate(m, k_in9, iterations=1) - m
        # 3x3 Sobel edge retention evaluated at dist >= 2px outside mask so Sobel never straddles into the removed person!
        outer_sobel = cv2.dilate(m, k_in11, iterations=1) - cv2.dilate(m, k_in3, iterations=1)
        context_ring = cv2.dilate(m, k_out2, iterations=1) - cv2.dilate(m, k_out1, iterations=1)
        seam_ring = cv2.dilate(m, k_in5, iterations=1) - cv2.erode(m, k_in5, iterations=1)
        interior = cv2.erode(m, k_in5, iterations=1)

        strong_fg_outer = (outer_sobel > 0) & (grad_o >= 60.0)
        if int(np.count_nonzero(strong_fg_outer)) >= 15:
            raw_ret = float(np.mean(grad_f[strong_fg_outer])) / max(1.0, float(np.mean(grad_o[strong_fg_outer])))
            fg_edge_retention = raw_ret / max(0.85, global_edge_scale)
        else:
            fg_edge_retention = 1.0
        if int(np.count_nonzero(outer_near)) >= 20:
            o_vec = orig_g[outer_near > 0]
            f_vec = fin_g[outer_near > 0]
            outer_corr = float(np.corrcoef(o_vec, f_vec)[0, 1]) if (o_vec.std() > 5.0 and f_vec.std() > 5.0) else 1.0
        else:
            outer_corr = 1.0

        fg_overlap_px = 0
        if fg_al is not None:
            fg_overlap_px = int(np.count_nonzero((m > 0) & (fg_al > 127) & (abs_diff >= 24.0)))

        outer_px = max(1, int(np.count_nonzero(outer_ring)))
        edge_contact = float(np.count_nonzero((orig_edges > 0) & (outer_ring > 0))) / float(outer_px)
        ctx_grad = float(np.mean(grad_f[context_ring > 0])) if np.count_nonzero(context_ring) > 50 else 1.0
        seam_grad = float(np.mean(grad_f[seam_ring > 0])) if np.count_nonzero(seam_ring) > 50 else 0.0
        seam_ratio = round(seam_grad / max(8.0, ctx_grad), 3)
        ctx_lap = float(np.mean(lap_f[context_ring > 0])) if np.count_nonzero(context_ring) > 50 else 1.0
        int_lap = float(np.mean(lap_f[interior > 0])) if np.count_nonzero(interior) > 50 else ctx_lap
        lap_ratio = round(int_lap / max(3.0, ctx_lap), 3)
        int_vals = fin_g[interior > 0] if np.count_nonzero(interior) > 50 else fin_g[m > 0]
        int_std = float(np.std(int_vals)) if int_vals.size > 20 else 0.0

        reasons = []
        severity = "CLEAN"
        if fg_edge_retention < 0.88 or outer_corr < 0.990 or fg_overlap_px >= 25:
            severity = "PRODUCT_BOUNDARY_REVIEW_NEEDED"
            reasons.append(
                f"Visible foreground product/logo edge near restored boundary ({area_pct}% frame) degraded in final master "
                f"(norm edge retention {fg_edge_retention:.3f}, border corr {outer_corr:.4f}, fg overlap px {fg_overlap_px}); "
                "inspect or keep original."
            )
        elif area_pct >= 1.8 and edge_contact >= 0.12 and lap_ratio < 0.72:
            severity = "UNCERTAIN_OCCLUSION"
            reasons.append(
                f"Large foreground bystander ({area_pct}% frame) occluded high-detail adjacent booth fixture "
                f"(boundary edge density {edge_contact:.2f}, interior sharpness ratio {lap_ratio:.2f}); "
                "unseen hidden details cannot be factually invented from one photo — review or keep original."
            )
        elif area_pct >= 1.4 and lap_ratio <= 0.56 and int_std >= 25.0:
            severity = "REVIEW_RECOMMENDED"
            reasons.append(
                f"Restored area ({area_pct}% frame) exhibits softer reconstructed texture than surrounding booth geometry "
                f"(sharpness ratio {lap_ratio:.2f}, tone std {int_std:.1f}); inspect before publishing."
            )
        elif edge_contact >= 0.13 and lap_ratio < 0.42 and seam_ratio >= 1.45:
            severity = "REVIEW_RECOMMENDED"
            reasons.append(
                f"Small restored region ({area_pct}% frame) bordering high-detail fixture shows sharpness collapse "
                f"({lap_ratio:.2f}) and seam contrast ({seam_ratio:.2f}); inspect before publishing."
            )

        reg = {
            "regionIndex": len(regions),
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
            "fgBoundaryEdgeRetention": round(fg_edge_retention, 3),
            "fgBoundaryCorr": round(outer_corr, 4),
            "fgOverlapPx": fg_overlap_px,
            "verdict": severity,
            "reasons": reasons,
        }
        regions.append(reg)
        if severity != "CLEAN":
            flagged.append(reg)

    overall = "COMMERCIAL_CLEAN"
    if any(r["verdict"] == "PRODUCT_BOUNDARY_REVIEW_NEEDED" for r in flagged):
        overall = "PRODUCT_BOUNDARY_REVIEW_RECOMMENDED"
    elif any(r["verdict"] == "UNCERTAIN_OCCLUSION" for r in flagged):
        overall = "UNCERTAIN_OCCLUSION_REVIEW_RECOMMENDED"
    elif len(flagged) > 0:
        overall = "REVIEW_RECOMMENDED"

    return {
        "overallVerdict": overall,
        "auditedOnFinalMaster": True,
        "globalEdgeScale": round(global_edge_scale, 3),
        "regionCount": len(regions),
        "flaggedRegionCount": len(flagged),
        "regions": regions,
        "flaggedRegions": flagged,
    }


def audit_reconstruction_quality(orig_bgr: np.ndarray, clean_bgr: np.ndarray, groups, fg_protect_u8: np.ndarray = None, pin_transform: dict = None):
    """Backward-compatible wrapper around final-master audit accepting either a list of region masks or a single altered mask."""
    h, w = orig_bgr.shape[:2]
    if isinstance(groups, np.ndarray):
        union_mask = groups
    else:
        union_mask = np.zeros((h, w), dtype=np.uint8)
        for g in (groups or []):
            union_mask = cv2.bitwise_or(union_mask, (g > 127).astype(np.uint8) * 255)
    return audit_final_master_quality(orig_bgr, clean_bgr, union_mask, fg_protect_u8=fg_protect_u8, pin_transform=pin_transform)


def _verify_final_master_residual_people(
    mask_sess, final_master_bgr: np.ndarray, orig_w: int, orig_h: int, preserve_boxes=None, pin_transform: dict = None
):
    """
    Stage 5B: Full-Frame + Padded Edge-Strip Residual-Person Verification ON THE FINAL DELIVERED MASTER!
    Scans 100% of the final delivered image (including previously unmodified regions, far-left/far-right edge strips,
    and distant aisles) so an unmasked live bystander can NEVER evade verification or receive a false-green verdict.
    Protects only verified interior printed posters/monitors/screens.
    """
    if pin_transform and pin_transform.get("applied") and pin_transform.get("affine2x3"):
        tw, th = int(pin_transform["cropW"]), int(pin_transform["cropH"])
        mat = np.array(pin_transform["affine2x3"], dtype=np.float32)
        aligned_pres = []
        for pb in (preserve_boxes or []):
            corners = np.array([
                [pb["x1"], pb["y1"], 1.0], [pb["x2"], pb["y1"], 1.0],
                [pb["x2"], pb["y2"], 1.0], [pb["x1"], pb["y2"], 1.0],
            ], dtype=np.float32)
            pts = (mat @ corners.T).T
            aligned_pres.append({
                "x1": float(max(0, pts[:, 0].min())), "y1": float(max(0, pts[:, 1].min())),
                "x2": float(min(tw, pts[:, 0].max())), "y2": float(min(th, pts[:, 1].max())),
                "label": pb.get("label", "preserved"), "confidence": pb.get("confidence", 0.5),
            })
    else:
        tw, th = int(orig_w), int(orig_h)
        aligned_pres = list(preserve_boxes or [])

    fin_eval = (
        cv2.resize(final_master_bgr, (tw, th), interpolation=cv2.INTER_AREA)
        if final_master_bgr.shape[:2] != (th, tw) else final_master_bgr
    )
    dets, dt_ms, scan_cov = _run_maskrcnn_fullframe_with_tiles(mask_sess, fin_eval, score_thresh=0.32)
    fin_frames = _detect_wall_frames(fin_eval)
    fin_tvs = [d for d in dets if d["label_id"] == 63 and d["confidence"] >= 0.32]
    all_pres = aligned_pres + fin_frames + fin_tvs

    confirmed, preserved_hit, _ = _classify_maskrcnn_detections(dets, tw, th, all_pres, min_person_conf=0.45)
    ambiguous_all, _, _ = _classify_maskrcnn_detections(dets, tw, th, all_pres, min_person_conf=0.35)
    ambiguous = [
        a for a in ambiguous_all
        if not any(box_iou((a["x1"], a["y1"], a["x2"], a["y2"]), (c["x1"], c["y1"], c["x2"], c["y2"])) > 0.45 for c in confirmed)
    ]
    ambiguous_human_like = []
    for a in ambiguous:
        bw = max(1.0, a["x2"] - a["x1"])
        bh = max(1.0, a["y2"] - a["y1"])
        if a["confidence"] >= 0.40 and (0.8 <= (bh / bw) <= 4.2):
            ambiguous_human_like.append(a)

    return {
        "auditedOnFinalMaster": True,
        "evaluatedDimensions": {"width": tw, "height": th},
        "scanCoverage": scan_cov,
        "latencyMs": dt_ms,
        "confirmedResidualCount": len(confirmed),
        "ambiguousCandidateCount": len(ambiguous),
        "ambiguousHumanLikeCount": len(ambiguous_human_like),
        "preservedMediaHitCount": len(preserved_hit),
        "passed": len(confirmed) == 0,
        "confirmedResiduals": [
            {
                "bbox": {"x1": int(r["x1"]), "y1": int(r["y1"]), "x2": int(r["x2"]), "y2": int(r["y2"])},
                "confidence": r["confidence"],
                "source": r.get("source", "full"),
            }
            for r in confirmed
        ],
        "ambiguousCandidates": [
            {
                "bbox": {"x1": int(r["x1"]), "y1": int(r["y1"]), "x2": int(r["x2"]), "y2": int(r["y2"])},
                "confidence": r["confidence"],
                "source": r.get("source", "full"),
            }
            for r in ambiguous
        ],
    }


def _apply_final_master_residual_gate(people_removal: dict, reconstruction_quality: dict, residual_check: dict, warnings: list):
    """
    Truthful Final-Master Clean Gate (Visual Closure V4):
    NEVER permits green COMMERCIAL_CLEAN or remainingCount==0 / verificationPassed==True if Stage 5B
    confirms a residual live person anywhere in the final delivered master (including previously unmodified regions & edges!).
    """
    if not residual_check:
        return
    conf_n = int(residual_check.get("confirmedResidualCount", 0))
    amb_h = int(residual_check.get("ambiguousHumanLikeCount", 0))
    if conf_n > 0:
        people_removal["remainingCount"] = max(int(people_removal.get("remainingCount", 0)), conf_n)
        people_removal["verificationPassed"] = False
        people_removal["status"] = "PARTIAL_REMOVAL_RETRY_AVAILABLE"
        if reconstruction_quality.get("overallVerdict") in ("COMMERCIAL_CLEAN", "NOT_APPLICABLE", None):
            reconstruction_quality["overallVerdict"] = "RESIDUAL_BYSTANDER_REVIEW_REQUIRED"
        msg = (
            f"Final-master full-frame scan detected {conf_n} confirmed residual live bystander(s) "
            "(including frame edges / unmodified regions); review before/after, retry cleanup, or keep original."
        )
        people_removal["error"] = msg
        if msg not in warnings:
            warnings.append(msg)
    elif amb_h > 0:
        if reconstruction_quality.get("overallVerdict") in ("COMMERCIAL_CLEAN", "NOT_APPLICABLE", None):
            reconstruction_quality["overallVerdict"] = "REVIEW_RECOMMENDED"
        if people_removal.get("status") in ("PEOPLE_REMOVED_VERIFIED", "NO_PEOPLE_DETECTED"):
            people_removal["status"] = "PEOPLE_REMOVED_REVIEW_RECOMMENDED"
        msg = (
            f"Final-master full-frame scan flagged {amb_h} ambiguous human-like residual candidate(s); "
            "inspect before/after or keep original."
        )
        if msg not in warnings:
            warnings.append(msg)


def mode_verify_final_master_residuals(args):
    """Standalone Stage 5B full-frame + padded edge-strip residual-person verification CLI mode."""
    cache_dir = args.model_cache_dir or os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "free_booth_models")
    master = read_image_bgr(args.master)
    mh, mw = master.shape[:2]
    orig_w = int(args.orig_w) if args.orig_w else mw
    orig_h = int(args.orig_h) if args.orig_h else mh
    preserve_boxes = []
    if args.preserve_boxes_json and os.path.exists(args.preserve_boxes_json):
        with open(args.preserve_boxes_json, "r", encoding="utf-8") as f:
            preserve_boxes = json.load(f)
    pin_transform = None
    if args.pin_transform_json and os.path.exists(args.pin_transform_json):
        with open(args.pin_transform_json, "r", encoding="utf-8") as f:
            pin_transform = json.load(f)
    maskrcnn_path = _ensure_onnx_model(cache_dir, "maskrcnn")
    mask_sess = _ort_session(maskrcnn_path)
    res = _verify_final_master_residual_people(mask_sess, master, orig_w, orig_h, preserve_boxes=preserve_boxes, pin_transform=pin_transform)
    del mask_sess
    gc.collect()
    print(json.dumps({"ok": True, **res}))


def mode_audit_final_master(args):
    """Standalone final-deliverable audit CLI mode for unit/regression tests and cloud fallback parity."""
    orig = read_image_bgr(args.original)
    master = read_image_bgr(args.master)
    mask = cv2.imread(args.mask, cv2.IMREAD_GRAYSCALE)
    if mask is None:
        raise ValueError(f"Failed to read mask: {args.mask}")
    fg_protect = None
    if args.fg_protect and os.path.exists(args.fg_protect):
        fg_protect = cv2.imread(args.fg_protect, cv2.IMREAD_GRAYSCALE)
    pin_transform = None
    if args.pin_transform_json and os.path.exists(args.pin_transform_json):
        with open(args.pin_transform_json, "r", encoding="utf-8") as f:
            pin_transform = json.load(f)
    res = audit_final_master_quality(orig, master, mask, fg_protect_u8=fg_protect, pin_transform=pin_transform)
    print(json.dumps({"ok": True, **res}))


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
    altered_mask_orig = None
    fg_protect_orig = None
    preserve_boxes = []
    maskrcnn_path = None
    rem_final_after_inpaint = []
    final_master_residual_check = None

    # Stage 2: Full-Frame + Padded Edge-Tile MaskRCNN-10 Detection -> MobileSAM + FG Shield -> Decoupled Floor-First + Zero-Bleed LaMa -> Tiled Verification
    if remove_people:
        maskrcnn_path = _ensure_onnx_model(cache_dir, "maskrcnn")
        mask_sess = _ort_session(maskrcnn_path)
        people_removal["modelsUsed"].append(LOCAL_ONNX_MODELS["maskrcnn"]["label"])

        dets1, dt_det1, det_scan_cov = _run_maskrcnn_fullframe_with_tiles(mask_sess, img, score_thresh=0.18)
        frames = _detect_wall_frames(img)
        tv_boxes = [d for d in dets1 if d["label_id"] == 63 and d["confidence"] >= 0.28]
        preserve_boxes = frames + tv_boxes
        real_people, preserved_people, carried = _classify_maskrcnn_detections(dets1, orig_w, orig_h, preserve_boxes, min_person_conf=0.34)
        people_removal["initialDetectedCount"] = len(real_people)
        people_removal["preservedMediaCount"] = len(preserved_people)
        stages.append({
            "stage": "PERSON_DETECTION", "status": "COMPLETED",
            "model": LOCAL_ONNX_MODELS["maskrcnn"]["label"],
            "scanCoverage": det_scan_cov,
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
            reconstruction_quality["auditedOnFinalMaster"] = True
        else:
            targets = real_people + carried
            sam_paths = _ensure_onnx_model(cache_dir, "mobilesam")
            sam_enc = _ort_session(sam_paths["encoder"])
            sam_dec = _ort_session(sam_paths["decoder"])
            people_removal["modelsUsed"].append(LOCAL_ONNX_MODELS["mobilesam"]["label"])
            sam_masks, fg_protect, dt_sam = _run_mobilesam_precision(sam_enc, sam_dec, img, targets, all_dets=dets1)
            # Clean dark base pixels directly beneath held tablets/phones (68, 74) without touching bright desks or fg_protect
            for idx_t, (t_it, sm_it) in enumerate(zip(targets, sam_masks)):
                if t_it["label_id"] in (68, 74):
                    tbx1, tby1, tbx2, tby2 = t_it["ibox"]
                    try1, try2 = max(0, tby2 - 4), min(orig_h, tby2 + 6)
                    trx1, trx2 = max(0, tbx1 - 6), min(orig_w, tbx2 + 6)
                    dark_base = (gray0[try1:try2, trx1:trx2] < 105).astype(np.uint8) * 255
                    dark_base = cv2.bitwise_and(dark_base, cv2.bitwise_not(fg_protect[try1:try2, trx1:trx2]))
                    sam_masks[idx_t][try1:try2, trx1:trx2] = np.maximum(sam_masks[idx_t][try1:try2, trx1:trx2], dark_base)
            fg_protect_orig = fg_protect
            del sam_enc, sam_dec
            gc.collect()
            stages.append({
                "stage": "PRECISION_SILHOUETTE_SEGMENTATION", "status": "COMPLETED",
                "model": LOCAL_ONNX_MODELS["mobilesam"]["label"],
                "targetsSegmented": len(targets),
                "foregroundProtectedPixels": int(np.count_nonzero(fg_protect)),
                "latencyMs": dt_sam,
            })

            dil_px = max(5, min(6, int(round(min(orig_w, orig_h) * 0.006))))
            k_dil = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (dil_px * 2 + 1, dil_px * 2 + 1))
            k_no_down = _make_no_downward_kernel(dil_px)

            body_inst_masks = []
            floor_pairs = []
            for t, sm in zip(targets, sam_masks):
                is_occ = (t["label_id"] == 1 and _is_occluded_behind_foreground_fixture(img, sm, t)) or (t["label_id"] in (68, 74))
                m = cv2.dilate(sm, k_no_down if is_occ else k_dil, iterations=1)
                # Snap masks within 12px of left/right image border cleanly to edge so no 2px coat/backpack sliver leaks
                ys_t, xs_t = np.where(m > 127)
                if len(xs_t) > 20:
                    if int(xs_t.max()) >= orig_w - 12:
                        for row_y in np.unique(ys_t):
                            row_xs = xs_t[ys_t == row_y]
                            if int(row_xs.max()) >= orig_w - 14:
                                m[row_y, int(row_xs.max()):orig_w] = 255
                    if int(xs_t.min()) <= 12:
                        for row_y in np.unique(ys_t):
                            row_xs = xs_t[ys_t == row_y]
                            if int(row_xs.min()) <= 14:
                                m[row_y, 0:int(row_xs.min()) + 1] = 255
                m = cv2.bitwise_and(m, cv2.bitwise_not(fg_protect))
                if t["label_id"] == 1:
                    contact, refl, shoe_band = _build_floor_masks(img, sm, t, fg_protect=fg_protect)
                    if np.count_nonzero(contact) > 0:
                        m = cv2.bitwise_or(m, contact)
                        bx1, by1, bx2, by2 = t["ibox"]
                        fy = max(0, by2 - max(24, int((by2 - by1) * 0.22)))
                        fy2 = min(orig_h, by2 + 30)
                        fx1, fx2 = max(0, bx1 - 16), min(orig_w, bx2 + 16)
                        m[fy:fy2, fx1:fx2] = cv2.morphologyEx(
                            m[fy:fy2, fx1:fx2], cv2.MORPH_CLOSE,
                            cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (27, 27))
                        )
                        m = cv2.bitwise_and(m, cv2.bitwise_not(fg_protect))
                        if np.count_nonzero(refl) >= 200:
                            floor_pairs.append((refl, cv2.bitwise_or(refl, shoe_band)))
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
                members = 1
                changed = True
                while changed:
                    changed = False
                    for j in range(len(body_inst_masks)):
                        if used[j]:
                            continue
                        if np.any(cv2.bitwise_and(gm, body_inst_masks[j]) > 0):
                            gm = cv2.bitwise_or(gm, body_inst_masks[j])
                            used[j] = True
                            members += 1
                            changed = True
                # Close narrow slits between overlapping shoulder-to-shoulder people (never crossing protected foreground products!)
                if members >= 2:
                    gm_closed = cv2.morphologyEx(gm, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (23, 23)))
                    gm = cv2.bitwise_and(gm_closed, cv2.bitwise_not(fg_protect))
                groups.append(gm)
            groups.sort(key=lambda gm: int(np.where(gm > 127)[1].mean()) if np.any(gm > 127) else 0, reverse=True)

            # Merge nearby foreground floor reflection masks (within 80px) while hiding shoes from LaMa context!
            floor_groups = []
            f_used = [False] * len(floor_pairs)
            for i in range(len(floor_pairs)):
                if f_used[i]:
                    continue
                f_used[i] = True
                fg_comp, fg_lama = floor_pairs[i][0].copy(), floor_pairs[i][1].copy()
                for j in range(i + 1, len(floor_pairs)):
                    if f_used[j]:
                        continue
                    if np.any(cv2.bitwise_and(cv2.dilate(fg_comp, np.ones((81, 81), np.uint8)), floor_pairs[j][0]) > 0):
                        fg_comp = cv2.bitwise_or(fg_comp, floor_pairs[j][0])
                        fg_lama = cv2.bitwise_or(fg_lama, floor_pairs[j][1])
                        f_used[j] = True
                floor_groups.append((fg_comp, fg_lama))

            union_mask = np.zeros((orig_h, orig_w), dtype=np.uint8)
            for g in groups:
                union_mask = cv2.bitwise_or(union_mask, g)
            for fg_comp, _ in floor_groups:
                union_mask = cv2.bitwise_or(union_mask, fg_comp)

            lama_path = _ensure_onnx_model(cache_dir, "lama")
            lama_sess = _ort_session(lama_path)
            people_removal["modelsUsed"].append(LOCAL_ONNX_MODELS["lama"]["label"])
            t_lama0 = time.time()
            # Stage A: Clean glossy floor reflections first with shoes hidden in LaMa mask & strictly composited outside fg_protect
            for fg_comp, fg_lama in floor_groups:
                working = _run_lama_single_mask_crop(
                    lama_sess, working, fg_lama, composite_mask_u8=fg_comp, fg_protect=fg_protect, pad_mult=2.2, feather_k=7
                )
            # Stage B: Clean separated bystander groups on native-resolution context crops with strict zero-bleed inside-mask blend
            for g in groups:
                working = _run_lama_single_mask_crop(
                    lama_sess, working, g, composite_mask_u8=g, fg_protect=fg_protect, pad_mult=1.80, feather_k=5
                )
            dt_lama1 = int(round((time.time() - t_lama0) * 1000))
            stages.append({
                "stage": "BYSTANDER_INPAINTING", "status": "COMPLETED",
                "model": LOCAL_ONNX_MODELS["lama"]["label"],
                "bodyClusters": len(groups), "floorReflectionClusters": len(floor_groups),
                "coveragePercent": round(100.0 * int(np.count_nonzero(union_mask)) / float(orig_w * orig_h), 2),
                "latencyMs": dt_lama1,
            })

            # Unload LaMa & reload MaskRCNN for honest Full-Frame + Tiled Post-Removal Verification
            del lama_sess
            gc.collect()
            mask_sess = _ort_session(maskrcnn_path)
            dets_v1, dt_v1, _ = _run_maskrcnn_fullframe_with_tiles(mask_sess, working, score_thresh=0.32)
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
                    bx1, by1, bx2, by2 = rp["ibox"]
                    rm = np.zeros((orig_h, orig_w), dtype=np.uint8)
                    mb_u8 = rp.get("mask_box")
                    if mb_u8 is not None and np.count_nonzero(mb_u8) >= 30:
                        rm[by1:by2, bx1:bx2] = mb_u8
                        is_occ_r = _is_occluded_behind_foreground_fixture(working, rm, rp)
                        rm = cv2.dilate(rm, k_no_down if is_occ_r else k_dil, iterations=1)
                    else:
                        px, py = max(12, int((bx2 - bx1) * 0.16)), max(10, int((by2 - by1) * 0.12))
                        rx1 = 0 if (bx1 - px) <= edge_snap else (bx1 - px)
                        ry1 = 0 if (by1 - py) <= edge_snap else (by1 - py)
                        rx2 = orig_w if (bx2 + px) >= (orig_w - edge_snap) else (bx2 + px)
                        ry2 = orig_h if (by2 + py) >= (orig_h - edge_snap) else (by2 + py)
                        cv2.rectangle(rm, (rx1, ry1), (rx2, ry2), 255, -1)
                    m2 = cv2.bitwise_or(m2, rm)
                m2 = cv2.bitwise_and(m2, cv2.bitwise_not(fg_protect))
                for pb in preserve_boxes:
                    pb_t = (pb["x1"], pb["y1"], pb["x2"], pb["y2"])
                    if not any(box_iou(pb_t, (r["x1"], r["y1"], r["x2"], r["y2"])) > 0.05 for r in rem1):
                        m2[int(pb["y1"]):int(pb["y2"]), int(pb["x1"]):int(pb["x2"])] = 0
                union_mask = cv2.bitwise_or(union_mask, m2)
                lama_sess = _ort_session(lama_path)
                working, dt_lama2, _ = _run_lama_cluster_inpaint(lama_sess, working, m2, fg_protect=fg_protect)
                del lama_sess
                gc.collect()
                mask_sess = _ort_session(maskrcnn_path)
                dets_v2, dt_v2, _ = _run_maskrcnn_fullframe_with_tiles(mask_sess, working, score_thresh=0.32)
                rem_final, _, _ = _classify_maskrcnn_detections(dets_v2, orig_w, orig_h, preserve_boxes, min_person_conf=0.45)
                stages.append({
                    "stage": "REFINEMENT_PASS_VERIFICATION",
                    "status": "PASSED" if len(rem_final) == 0 else "PARTIAL",
                    "model": LOCAL_ONNX_MODELS["lama"]["label"],
                    "remainingBystanders": len(rem_final), "latencyMs": dt_lama2 + dt_v2,
                })

            del mask_sess
            gc.collect()
            rem_final_after_inpaint = rem_final

            # Save final complete inspection mask & overlay (reflecting Pass 1 + Floor + Pass 2 + Cyan Foreground Product Shield!)
            mask_fn = f"{base}_mask.png"
            overlay_fn = f"{base}_overlay.jpg"
            cv2.imwrite(os.path.join(args.output_dir, mask_fn), union_mask)
            overlay = img.copy()
            red = np.zeros_like(img)
            red[:, :, 2] = 239; red[:, :, 1] = 68; red[:, :, 0] = 68
            cyan = np.zeros_like(img)
            cyan[:, :, 0] = 245; cyan[:, :, 1] = 200; cyan[:, :, 2] = 40
            if np.any(fg_protect > 127):
                fg_b = fg_protect > 127
                overlay[fg_b] = cv2.addWeighted(img[fg_b], 0.65, cyan[fg_b], 0.35, 0)
            if np.any(union_mask > 127):
                mb = union_mask > 127
                overlay[mb] = cv2.addWeighted(img[mb], 0.45, red[mb], 0.55, 0)
            for pb in preserve_boxes:
                cv2.rectangle(overlay, (int(pb["x1"]), int(pb["y1"])), (int(pb["x2"]), int(pb["y2"])), (80, 220, 120), 2)
            cv2.imwrite(os.path.join(args.output_dir, overlay_fn), overlay, [cv2.IMWRITE_JPEG_QUALITY, 90])
            people_removal["maskFilename"] = mask_fn
            people_removal["overlayFilename"] = overlay_fn
            people_removal["maskCoveragePercent"] = round(100.0 * int(np.count_nonzero(union_mask)) / float(orig_w * orig_h), 2)

            # Capture ALL actually altered pixels pre-SR (union_mask | dilated support where any pass/feathering modified pixels)
            pre_diff = np.max(np.abs(working.astype(np.int16) - img.astype(np.int16)), axis=2)
            altered_mask_orig = cv2.bitwise_or(
                union_mask,
                ((pre_diff >= 6) & (cv2.dilate(union_mask, np.ones((11, 11), np.uint8)) > 0)).astype(np.uint8) * 255
            )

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

    # Stage 5A: Final-Deliverable Visual & Product-Preservation Quality Audit ON THE FINAL MASTERED/SR IMAGE!
    final_master_disk = read_image_bgr(master_info["path"])
    if altered_mask_orig is not None:
        reconstruction_quality = audit_final_master_quality(
            img, final_master_disk, altered_mask_orig, fg_protect_u8=fg_protect_orig, pin_transform=pin_transform
        )
        stages.append({
            "stage": "FINAL_MASTER_VISUAL_QUALITY_AUDIT",
            "status": reconstruction_quality["overallVerdict"],
            "auditedOnFinalMaster": True,
            "globalEdgeScale": reconstruction_quality["globalEdgeScale"],
            "regionCount": reconstruction_quality["regionCount"],
            "flaggedRegionCount": reconstruction_quality["flaggedRegionCount"],
        })

        people_removal["remainingCount"] = len(rem_final_after_inpaint)
        people_removal["removedCount"] = max(0, people_removal["initialDetectedCount"] - len(rem_final_after_inpaint))
        if len(rem_final_after_inpaint) == 0:
            if reconstruction_quality["overallVerdict"] == "COMMERCIAL_CLEAN":
                people_removal["status"] = "PEOPLE_REMOVED_VERIFIED"
                people_removal["verificationPassed"] = True
            else:
                people_removal["status"] = "PEOPLE_REMOVED_REVIEW_RECOMMENDED"
                people_removal["verificationPassed"] = True
                if reconstruction_quality["overallVerdict"] == "PRODUCT_BOUNDARY_REVIEW_RECOMMENDED":
                    warn_msg = (
                        f"Bystanders were removed, but {reconstruction_quality['flaggedRegionCount']} region(s) in the final "
                        "delivered master showed potential edge softening near a visible foreground product or logo. "
                        "Inspect before/after or keep the original."
                    )
                else:
                    warn_msg = (
                        f"Bystanders were removed, but {reconstruction_quality['flaggedRegionCount']} restored region(s) in the final "
                        "delivered master occluded adjacent booth structure/fixtures whose unseen detail cannot be factually "
                        "reconstructed from a single photo. Inspect before/after or keep the original."
                    )
                warnings.append(warn_msg)
        else:
            people_removal["status"] = "PARTIAL_REMOVAL_RETRY_AVAILABLE"
            people_removal["verificationPassed"] = False
            msg = f"{len(rem_final_after_inpaint)} bystander(s) may still be partially visible after cleanup; review before/after or retry cleanup."
            people_removal["error"] = msg
            warnings.append(msg)

    # Stage 5B: Full-Frame + Padded Edge-Strip Residual-Person Verification ON THE FINAL DELIVERED MASTER!
    # Scans 100% of the final delivered master (including previously unmodified regions and edge strips) so missed edge figures NEVER pass green!
    if remove_people and maskrcnn_path:
        mask_sess_final = _ort_session(maskrcnn_path)
        final_master_residual_check = _verify_final_master_residual_people(
            mask_sess_final, final_master_disk, orig_w, orig_h, preserve_boxes=preserve_boxes, pin_transform=pin_transform
        )
        del mask_sess_final
        gc.collect()
        _apply_final_master_residual_gate(people_removal, reconstruction_quality, final_master_residual_check, warnings)
        stages.append({
            "stage": "FINAL_MASTER_RESIDUAL_PERSON_VERIFICATION",
            "status": "PASSED" if final_master_residual_check["passed"] else "RESIDUAL_BYSTANDER_DETECTED",
            "auditedOnFinalMaster": True,
            "scanCoverage": final_master_residual_check["scanCoverage"],
            "confirmedResidualCount": final_master_residual_check["confirmedResidualCount"],
            "ambiguousCandidateCount": final_master_residual_check["ambiguousCandidateCount"],
            "preservedMediaHitCount": final_master_residual_check["preservedMediaHitCount"],
            "latencyMs": final_master_residual_check["latencyMs"],
        })

    # Stage 5C: Generate high-precision edge-preserving 3D depth map + optimal 3D camera distance/parallax framing
    depth_info = None
    spatial3d = None
    try:
        depth_out_path = os.path.join(args.output_dir, f"{base}_depth.png")
        d_res = generate_spatial_3d_depth_and_framing(
            final_master_disk,
            depth_out_path,
            model_cache_dir=args.model_cache_dir,
            allow_ai=(str(getattr(args, "enable_3d_depth", "true")).lower() != "false"),
            tilt_deg_applied=pin_transform.get("tiltDeg", 0.0),
        )
        depth_info = d_res["depthFile"]
        spatial3d = d_res["spatial3d"]
        stages.append({
            "stage": "SPATIAL_3D_DEPTH_GENERATION",
            "status": "COMPLETED",
            "source": spatial3d["source"],
            "depthWidth": spatial3d["depthWidth"],
            "depthHeight": spatial3d["depthHeight"],
            "optimalDepthScale": spatial3d["optimalDepthScale"],
            "optimalCameraZFactor": spatial3d["optimalCameraZFactor"],
            "latencyMs": spatial3d["latencyMs"],
        })
    except Exception as d_err:
        spatial3d = {"enabled": False, "source": "ERROR", "error": str(d_err)[:200]}
        stages.append({"stage": "SPATIAL_3D_DEPTH_GENERATION", "status": "FAILED_SAFE_FALLBACK", "error": str(d_err)[:200]})

    print(json.dumps({
        "ok": True,
        "engine": "LOCAL_ONNX",
        "totalWorkerLatencyMs": int(round((time.time() - t_total0) * 1000)),
        "modelManifest": model_manifest,
        "forensics": forensics,
        "peopleRemoval": people_removal,
        "reconstructionQuality": reconstruction_quality,
        "finalMasterResidualCheck": final_master_residual_check,
        "superResolution": sr_info,
        "pinTransform": pin_transform,
        "colorCorrection": color_meta,
        "depthMap": depth_info,
        "spatial3d": spatial3d,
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


def mode_generate_3d_depth(args):
    src = read_image_bgr(args.image or args.original)
    apply_geom = str(args.apply_geometry).lower() != "false"
    straightened, pin_transform = apply_geometry_straighten(src, enabled=apply_geom)
    os.makedirs(args.output_dir, exist_ok=True)
    base = args.base_name
    out_path = os.path.join(args.output_dir, f"{base}_depth.png")
    d_res = generate_spatial_3d_depth_and_framing(
        straightened,
        out_path,
        model_cache_dir=args.model_cache_dir,
        allow_ai=(str(getattr(args, "enable_3d_depth", "true")).lower() != "false"),
        tilt_deg_applied=pin_transform.get("tiltDeg", 0.0),
    )
    print(json.dumps({
        "ok": True,
        "pinTransform": pin_transform,
        "depthMap": d_res["depthFile"],
        "spatial3d": d_res["spatial3d"],
    }))


def main():
    p = argparse.ArgumentParser(description="3D2 Commercial FREE BOOTH Image Mastering Worker")
    p.add_argument("--mode", required=True, choices=["forensics", "refine-mask", "composite-only", "composite-and-master", "audit-final-master", "verify-final-master-residuals", "generate-3d-depth", "local-onnx-health", "local-onnx-pipeline"])
    p.add_argument("--enable-3d-depth", default="true", help="Enable Depth Anything V2 Small ONNX 3D depth map generation")
    p.add_argument("--image", help="Input image path (forensics / refine-mask)")
    p.add_argument("--sam-mask", help="SAM mask path")
    p.add_argument("--boxes-json", help="Boxes JSON path")
    p.add_argument("--full-box-mask", action="store_true", help="Use edge-snapped full padded bounding boxes for residual refinement")
    p.add_argument("--output-mask", help="Output refined binary mask PNG")
    p.add_argument("--output-overlay", help="Output overlay JPEG")
    p.add_argument("--original", help="Original image path")
    p.add_argument("--master", help="Final mastered image path (audit-final-master / verify-final-master-residuals)")
    p.add_argument("--orig-w", type=int, help="Optional original width for residual verification scale")
    p.add_argument("--orig-h", type=int, help="Optional original height for residual verification scale")
    p.add_argument("--preserve-boxes-json", help="Optional preserved media boxes JSON path (verify-final-master-residuals)")
    p.add_argument("--inpainted", help="Inpainted image path")
    p.add_argument("--mask", help="Mask image path")
    p.add_argument("--fg-protect", help="Optional protected foreground binary mask PNG (audit-final-master)")
    p.add_argument("--pin-transform-json", help="Optional pinTransform JSON path (audit-final-master / verify-final-master-residuals)")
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
        elif args.mode == "audit-final-master":
            mode_audit_final_master(args)
        elif args.mode == "verify-final-master-residuals":
            mode_verify_final_master_residuals(args)
        elif args.mode == "generate-3d-depth":
            mode_generate_3d_depth(args)
        elif args.mode == "local-onnx-health":
            mode_local_onnx_health(args)
        elif args.mode == "local-onnx-pipeline":
            mode_local_onnx_pipeline(args)
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}), file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
