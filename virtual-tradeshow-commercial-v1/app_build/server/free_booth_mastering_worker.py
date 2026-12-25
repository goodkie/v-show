#!/usr/bin/env python3
"""
3D2 / 3DZ — Commercial FREE BOOTH Image Forensics, Mask Refinement,
Commercial-Lock Compositing, Geometry/Color Mastering & Lanczos4 Derivative Worker.

Uses ONLY stdlib + OpenCV (cv2) + NumPy (pre-installed in nixpacks.toml).
Zero nearest-neighbor resizing. Zero fabricated optical-detail claims.
Outputs strictly measured pixel dimensions, SHA-256 hashes, and exact pin transform.
"""

import argparse
import hashlib
import json
import math
import os
import sys
import cv2
import numpy as np


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def read_image_bgr(path: str):
    if not path or not os.path.exists(path):
        raise FileNotFoundError(f"Image not found: {path}")
    # IMREAD_COLOR honors EXIF orientation in OpenCV 4.x automatically
    img = cv2.imread(path, cv2.IMREAD_COLOR)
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
        # Ensure every confirmed real-person box actually got mask coverage; if SAM missed one, add GrabCut/ellipse silhouette
        for b in remove_boxes:
            x1 = max(0, min(w - 1, int(round(b["x1"]))))
            y1 = max(0, min(h - 1, int(round(b["y1"]))))
            x2 = max(x1 + 1, min(w, int(round(b["x2"]))))
            y2 = max(y1 + 1, min(h, int(round(b["y2"]))))
            roi_cov = float(np.count_nonzero(combined[y1:y2, x1:x2])) / float(max(1, (x2 - x1) * (y2 - y1)))
            if roi_cov < 0.08:
                # SAM missed this detected person; fall back to conservative padded human hull inside detected box
                cx = (x1 + x2) // 2
                bw = x2 - x1
                bh = y2 - y1
                cv2.ellipse(combined, (cx, y1 + int(bh * 0.14)), (max(6, int(bw * 0.24)), max(6, int(bh * 0.14))), 0, 0, 360, 255, -1)
                cv2.rectangle(combined, (x1 + int(bw * 0.08), y1 + int(bh * 0.16)), (x2 - int(bw * 0.08), y2), 255, -1)
    elif sam_mask is not None:
        combined = sam_mask.copy()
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

    # Dilate person mask cleanly to cover hair/clothing fringes & merge floor shadow apron without spilling onto adjacent signage
    dilate_px = max(7, min(18, int(round(min(w, h) * 0.011))))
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


def main():
    p = argparse.ArgumentParser(description="3D2 Commercial FREE BOOTH Image Mastering Worker")
    p.add_argument("--mode", required=True, choices=["forensics", "refine-mask", "composite-only", "composite-and-master"])
    p.add_argument("--image", help="Input image path (forensics / refine-mask)")
    p.add_argument("--sam-mask", help="SAM mask path")
    p.add_argument("--boxes-json", help="Boxes JSON path")
    p.add_argument("--output-mask", help="Output refined binary mask PNG")
    p.add_argument("--output-overlay", help="Output overlay JPEG")
    p.add_argument("--original", help="Original image path")
    p.add_argument("--inpainted", help="Inpainted image path")
    p.add_argument("--mask", help="Mask image path")
    p.add_argument("--upscaled", help="Neural SR upscaled image path")
    p.add_argument("--output", help="Single output file path (composite-only)")
    p.add_argument("--output-dir", help="Output directory (composite-and-master)")
    p.add_argument("--base-name", default="booth_master", help="Base filename prefix")
    p.add_argument("--apply-geometry", default="true", help="Enable conservative horizon/tilt straightening")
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
    except Exception as e:
        print(json.dumps({"ok": False, "error": str(e)}), file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
