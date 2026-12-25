#!/usr/bin/env python3
"""
Deterministic Round 122 Synthetic Perspective Fixture Restorer & Verifier.

Reproduces scratch/test_frames/{cand_01.jpg, cand_wrap_01.jpg, cand_06.jpg}
deterministically from the canonical equirectangular panorama asset:
  /assets/demo/dna-showcase/pano360/node0_360_panorama_4k_opt.jpg
  (SHA-256: bbb37511be4fcc0875127d7b65d53dc14ab0c2a4ed02f47a21a403ebb050f12a)

Matches PanoramicBoothViewer Three.js optical frame (rotation.y = -pi/2 -> baseYaw=270 deg,
DEFAULT_FOV = 55 deg) with deterministic handheld return pose perturbation on cand_wrap_01.jpg.

Usage:
  python scripts/restore_round122_fixtures.py --restore --verify
  python scripts/restore_round122_fixtures.py --verify
  python scripts/restore_round122_fixtures.py --update-manifest --verify
"""

import argparse
import hashlib
import json
import math
import sys
from pathlib import Path

import cv2
import numpy as np

REPO_ROOT = Path(__file__).resolve().parent.parent
SOURCE_REL_PATH = "/assets/demo/dna-showcase/pano360/node0_360_panorama_4k_opt.jpg"
SOURCE_DISK_PATH = (
    REPO_ROOT
    / "virtual-tradeshow-commercial-v1"
    / "app_build"
    / "client"
    / "assets"
    / "demo"
    / "dna-showcase"
    / "pano360"
    / "node0_360_panorama_4k_opt.jpg"
)
EXPECTED_SOURCE_SHA256 = (
    "bbb37511be4fcc0875127d7b65d53dc14ab0c2a4ed02f47a21a403ebb050f12a"
)
OUTPUT_DIR = REPO_ROOT / "scratch" / "test_frames"
MANIFEST_PATH = OUTPUT_DIR / "MANIFEST.json"

ORIGINAL_SUPERSEDED_SHAS = {
    "cand_01.jpg": "006f2952544dd03335a97960bd3a712c65c44d98596f0bb9877e2787de8b64c3",
    "cand_wrap_01.jpg": "9aac5b87ec65ef3e566224b345071caef9e998d04554c50dcf2529d573ba5469",
    "cand_06.jpg": "a210ac2028166801d40eaf305be220e86a003fd9879770d7e7babede056eff51",
}

DEFAULT_WIDTH = 1920
DEFAULT_HEIGHT = 1080
DEFAULT_BASE_YAW_DEG = 270.0  # Matches PanoramicBoothViewer sphere rotation.y = -pi/2
DEFAULT_VFOV_DEG = 55.0       # Matches PanoramicBoothViewer DEFAULT_FOV = 55
DEFAULT_JPEG_QUALITY = 92
DEFAULT_WRAP_DELTA_YAW_DEG = 2.5
DEFAULT_WRAP_PITCH_DEG = 0.5
DEFAULT_WRAP_ROLL_DEG = 0.5


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def equirect_to_perspective(
    equirect_bgr: np.ndarray,
    yaw_deg: float,
    pitch_deg: float,
    roll_deg: float,
    out_w: int = DEFAULT_WIDTH,
    out_h: int = DEFAULT_HEIGHT,
    vfov_deg: float = DEFAULT_VFOV_DEG,
) -> np.ndarray:
    """Deterministic pinhole perspective projection from equirectangular panorama."""
    eq_h, eq_w = equirect_bgr.shape[:2]

    f = (out_h / 2.0) / math.tan(math.radians(vfov_deg / 2.0))
    cx = (out_w - 1) / 2.0
    cy = (out_h - 1) / 2.0

    u = (np.arange(out_w, dtype=np.float64) - cx) / f
    v = (cy - np.arange(out_h, dtype=np.float64)) / f
    uu, vv = np.meshgrid(u, v)
    zz = np.ones_like(uu)

    norm = np.sqrt(uu * uu + vv * vv + zz * zz)
    x = uu / norm
    y = vv / norm
    z = zz / norm

    if roll_deg != 0.0:
        r_rad = math.radians(roll_deg)
        cr, sr = math.cos(r_rad), math.sin(r_rad)
        x, y = cr * x - sr * y, sr * x + cr * y
    if pitch_deg != 0.0:
        p_rad = math.radians(pitch_deg)
        cp, sp = math.cos(p_rad), math.sin(p_rad)
        y, z = cp * y - sp * z, sp * y + cp * z

    y_rad = math.radians(yaw_deg)
    cyaw, syaw = math.cos(y_rad), math.sin(y_rad)
    xw = cyaw * x + syaw * z
    yw = y
    zw = -syaw * x + cyaw * z

    lon = np.arctan2(xw, zw)
    lat = np.arcsin(np.clip(yw, -1.0, 1.0))

    map_x = ((lon / (2.0 * math.pi) + 0.5) * eq_w).astype(np.float32) % float(eq_w)
    map_y = ((0.5 - lat / math.pi) * (eq_h - 1)).astype(np.float32)

    return cv2.remap(
        equirect_bgr,
        map_x,
        map_y,
        interpolation=cv2.INTER_LINEAR,
        borderMode=cv2.BORDER_WRAP,
    )


def verify_source() -> None:
    if not SOURCE_DISK_PATH.exists():
        raise FileNotFoundError(f"Canonical source panorama missing: {SOURCE_DISK_PATH}")
    actual = sha256_file(SOURCE_DISK_PATH)
    if actual != EXPECTED_SOURCE_SHA256:
        raise ValueError(
            f"Canonical source panorama SHA-256 mismatch: expected {EXPECTED_SOURCE_SHA256}, got {actual}"
        )


def generate_fixtures(
    base_yaw_deg: float = DEFAULT_BASE_YAW_DEG,
    vfov_deg: float = DEFAULT_VFOV_DEG,
    jpeg_quality: int = DEFAULT_JPEG_QUALITY,
    wrap_delta_yaw_deg: float = DEFAULT_WRAP_DELTA_YAW_DEG,
    wrap_pitch_deg: float = DEFAULT_WRAP_PITCH_DEG,
    wrap_roll_deg: float = DEFAULT_WRAP_ROLL_DEG,
    update_manifest: bool = False,
) -> list:
    verify_source()
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)

    equirect = cv2.imread(str(SOURCE_DISK_PATH), cv2.IMREAD_COLOR)
    if equirect is None:
        raise RuntimeError(f"Failed to decode source panorama: {SOURCE_DISK_PATH}")

    specs = [
        {
            "fileName": "cand_01.jpg",
            "worldYawDeg": base_yaw_deg,
            "simulatedYawDeg": 0.0,
            "simulatedPitchDeg": 0.0,
            "simulatedRollDeg": 0.0,
            "role": "Initial start reference view (#1)",
        },
        {
            "fileName": "cand_wrap_01.jpg",
            "worldYawDeg": base_yaw_deg + wrap_delta_yaw_deg,
            "simulatedYawDeg": 360.0 + wrap_delta_yaw_deg,
            "simulatedPitchDeg": wrap_pitch_deg,
            "simulatedRollDeg": wrap_roll_deg,
            "role": "Loop closure return candidate after 360° rotation",
        },
        {
            "fileName": "cand_06.jpg",
            "worldYawDeg": base_yaw_deg + 180.0,
            "simulatedYawDeg": 180.0,
            "simulatedPitchDeg": 0.0,
            "simulatedRollDeg": 0.0,
            "role": "180° opposite scene negative fixture",
        },
    ]

    entries = []
    for spec in specs:
        img = equirect_to_perspective(
            equirect,
            yaw_deg=spec["worldYawDeg"],
            pitch_deg=spec["simulatedPitchDeg"],
            roll_deg=spec["simulatedRollDeg"],
            out_w=DEFAULT_WIDTH,
            out_h=DEFAULT_HEIGHT,
            vfov_deg=vfov_deg,
        )
        out_path = OUTPUT_DIR / spec["fileName"]
        ok, enc = cv2.imencode(
            ".jpg",
            img,
            [int(cv2.IMWRITE_JPEG_QUALITY), int(jpeg_quality)],
        )
        if not ok:
            raise RuntimeError(f"Failed to JPEG-encode {spec['fileName']}")
        out_path.write_bytes(enc.tobytes())

        digest = sha256_file(out_path)
        size_bytes = out_path.stat().st_size
        entries.append(
            {
                "fileName": spec["fileName"],
                "fileSizeBytes": size_bytes,
                "sha256": digest,
                "supersedesOriginalSha256": ORIGINAL_SUPERSEDED_SHAS[spec["fileName"]],
                "dimensions": f"{DEFAULT_WIDTH}x{DEFAULT_HEIGHT}",
                "simulatedYawDeg": spec["simulatedYawDeg"],
                "simulatedPitchDeg": spec["simulatedPitchDeg"],
                "simulatedRollDeg": spec["simulatedRollDeg"],
                "worldAzimuthDeg": spec["worldYawDeg"],
                "verticalFovDeg": vfov_deg,
                "jpegQuality": jpeg_quality,
                "role": spec["role"],
                "isPhysicalPhoneCapture": False,
                "isSyntheticPerspectiveProjection": True,
            }
        )

    if update_manifest:
        manifest = {
            "manifestVersion": "1.0.0",
            "reproductionRevision": "1.0.1-deterministic-repro",
            "generatedAt": "2026-12-25T02:15:00Z",
            "description": (
                "Provenance, hashes, and capture metadata for Round 122 synthetic perspective "
                "test fixtures (deterministically reproduced from canonical equirectangular "
                "source after verifying original untracked scratch JPEGs were absent from Git "
                "and authorized local backups)."
            ),
            "sourceAsset": {
                "relPath": SOURCE_REL_PATH,
                "sha256": EXPECTED_SOURCE_SHA256,
                "dimensions": "4096x2048",
                "format": "FULL_SPHERE_EQUIRECTANGULAR",
            },
            "reproduction": {
                "script": "scripts/restore_round122_fixtures.py",
                "command": "python scripts/restore_round122_fixtures.py --restore --verify",
                "projectionModel": "PINHOLE_EQUIRECTANGULAR_REMAP_LINEAR",
                "outputDimensions": f"{DEFAULT_WIDTH}x{DEFAULT_HEIGHT}",
                "baseAzimuthDeg": base_yaw_deg,
                "verticalFovDeg": vfov_deg,
                "jpegQuality": jpeg_quality,
                "wrapDeltaPoseDeg": {
                    "yaw": wrap_delta_yaw_deg,
                    "pitch": wrap_pitch_deg,
                    "roll": wrap_roll_deg,
                },
                "originalBackupAudit": (
                    "Searched E:\\vivpr\\ai\\v-show, v-show-stage2-fast-track, v-show-backups, "
                    "and v-show-stage1-review; original untracked scratch/test_frames/*.jpg absent "
                    "because *.jpg is gitignored."
                ),
            },
            "generationMethod": (
                "Deterministic pinhole perspective projection via OpenCV remap from canonical "
                "dna-showcase equirectangular panorama asset matching PanoramicBoothViewer "
                "(baseAzimuth=270 deg, vFOV=55 deg). Explicitly disclosed as synthetic "
                "perspective optical test fixtures, NOT physical Samsung Galaxy S23 Ultra dumps."
            ),
            "fixtures": entries,
        }
        MANIFEST_PATH.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    return entries


def verify_manifest() -> None:
    verify_source()
    if not MANIFEST_PATH.exists():
        raise FileNotFoundError(f"Manifest missing: {MANIFEST_PATH}")
    manifest = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
    if manifest["sourceAsset"]["sha256"] != EXPECTED_SOURCE_SHA256:
        raise ValueError("Manifest sourceAsset.sha256 mismatch")
    for fix in manifest["fixtures"]:
        fp = OUTPUT_DIR / fix["fileName"]
        if not fp.exists():
            raise FileNotFoundError(f"Fixture file missing: {fp}")
        actual_sha = sha256_file(fp)
        actual_sz = fp.stat().st_size
        if actual_sha != fix["sha256"]:
            raise ValueError(
                f"SHA-256 mismatch for {fix['fileName']}: expected {fix['sha256']}, got {actual_sha}"
            )
        if actual_sz != fix["fileSizeBytes"]:
            raise ValueError(
                f"Size mismatch for {fix['fileName']}: expected {fix['fileSizeBytes']}, got {actual_sz}"
            )
        print(f"  [VERIFIED] {fix['fileName']} ({actual_sz} B, SHA256={actual_sha[:16]}...)")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--restore", action="store_true")
    parser.add_argument("--verify", action="store_true")
    parser.add_argument("--update-manifest", action="store_true")
    args = parser.parse_args()

    if not (args.restore or args.verify or args.update_manifest):
        args.restore = True
        args.verify = True

    if args.restore or args.update_manifest:
        base_yaw = DEFAULT_BASE_YAW_DEG
        vfov = DEFAULT_VFOV_DEG
        quality = DEFAULT_JPEG_QUALITY
        dyaw = DEFAULT_WRAP_DELTA_YAW_DEG
        dpitch = DEFAULT_WRAP_PITCH_DEG
        droll = DEFAULT_WRAP_ROLL_DEG
        if args.restore and not args.update_manifest and MANIFEST_PATH.exists():
            m = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
            rep = m.get("reproduction", {})
            base_yaw = float(rep.get("baseAzimuthDeg", base_yaw))
            vfov = float(rep.get("verticalFovDeg", vfov))
            quality = int(rep.get("jpegQuality", quality))
            pose = rep.get("wrapDeltaPoseDeg", {})
            dyaw = float(pose.get("yaw", dyaw))
            dpitch = float(pose.get("pitch", dpitch))
            droll = float(pose.get("roll", droll))
        entries = generate_fixtures(
            base_yaw_deg=base_yaw,
            vfov_deg=vfov,
            jpeg_quality=quality,
            wrap_delta_yaw_deg=dyaw,
            wrap_pitch_deg=dpitch,
            wrap_roll_deg=droll,
            update_manifest=args.update_manifest,
        )
        for e in entries:
            print(
                f"  [GENERATED] {e['fileName']} ({e['fileSizeBytes']} B, SHA256={e['sha256'][:16]}...)"
            )

    if args.verify:
        verify_manifest()
    return 0


if __name__ == "__main__":
    sys.exit(main())
