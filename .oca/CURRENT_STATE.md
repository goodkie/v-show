# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798246600

## Current Gate & SHA Lineage
- Phase: **Round 123 — FREE BOOTH Commercial Quality P0 Candidate Verified on Isolated Preview** (`#8073118704`)
- Engineering Gate (V1–V7): **PASS** (prior acceptance preserved)
- Security Gate (V5–V7 boundaries): **PASS — HOLD LIFTED** (prior acceptance preserved; re-verified on `3def06be9750c0abddfd5731fbe03d8be8f727e8`)
- Commercial Image Quality Gate: **HOLD — Awaiting ChatGPT Audit Verdict** (candidate verified on isolated Preview)
- Overall Release Gate: **HOLD** (Production strictly FROZEN)
- Audit Authority Cursor: `8073118704`
- Starting HEAD (pre-V4): `b47ac0352e0cec894c1d5fd54ff61cde37ff774f`
- Prior V7 Code SHA (Rollback-Ready): `64cb44784fefdf1c8893b6d9c1e4824edc570c93` (Deployment `f968106d-9518-4c7e-8515-d399ec4a111d`)
- Deployed Isolated Preview Candidate SHA (`3d2r-dark-minimal-flow-preview`, deployment `c28be8ab-aba5-45af-b5a0-a8dfe2beb925` `[SUCCESS]`): **`3def06be9750c0abddfd5731fbe03d8be8f727e8`**
- Deployed Production SHA (`v-show-commercial-v1`, PROTECTED/FROZEN): **`ab7c13f62aee54ab6f55dd4ffae08857db695949`**

## Verified Rollback Anchor (Independently Confirmed)
- Ref: `refs/tags/restore/round123-p0-baseline-20261005`
- Annotated Tag Object SHA: `84f41b87d3b9e635406289dedc15b25e1dd3fc03`
- Verified Target Commit SHA: `4181d1464221b9ed63d7de6450a97bb98ab814b0`

## Directive #8073118704 Closure Summary (Candidate Ready for Audit)
1. **Confirmed Root Causes Separated & Eliminated**:
   - Spherical warping (`THREE.SphereGeometry` at `50°–60°` FOV) forced `~5×` magnification of single rectilinear photos, creating narrow framing and amplifying sensor/JPEG moire -> Replaced with image/texture-first `RECTILINEAR_WIDE` (`THREE.PlaneGeometry`, `THREE.NoToneMapping`, `THREE.LinearMipmapLinearFilter` typo fix, cookie-safe `loadBoothImageElement`, `OrbitControls.update()` guard in `studioAnimate`, clean chrome with zero fake 360° copy).
   - Broken nearest-neighbor fallback (`Math.floor` 3× luminance copy + nearest-neighbor resize falsely labeled `16K` / `BICUBIC_LANCZOS_INTERPOLATION`) -> Replaced with genuine open-weight neural SR (`realesr-general-x4v3` BSD-3-Clause) + OpenCV color-anchored Lanczos4/INTER_AREA multi-resolution derivatives (`master`/`desktop4k`/`standard2k`/`mobile1080p`, never upscaling above master, honest quality warnings on low-res/blur).
   - No-op bystander removal (`POST /api/free-funnel/preview` ignored `removePeople`; server `/booth-3d/remove-people` and `ai_enhanced_booth.js` ran `fs.copyFileSync`; 25-token `Enhance Booth` paywall) -> Automatic `0`-token baseline cleanup built into `FREE BOOTH` generation + owner-authorized one-click reprocess from retained immutable original + reversible `View Original` / `Select Version` toggle + exact affine pin coordinate transform & restoration.
   - `RI DIAG` HUD auto-mounted on Preview hostname -> Changed to strict explicit opt-in (`?ri=1` / `?riDebug=1`).
2. **Zero-Cost Built-In Commercial ONNX Engine (`LOCAL_ONNX`, `$0.00/booth`, zero new paid subscriptions)**:
   - Permissive open-weight stack running natively inside the 8GB Railway container via Nixpacks prebuilt `onnxruntime 1.32.0` + `opencv-4.12.0`:
     - `onnxmodelzoo/MaskRCNN-10` (Apache-2.0): COCO 80-class person + carried bag/backpack/suitcase instance segmentation + `tv=63` / wall-frame printed-person & mannequin protection.
     - `Carve/LaMa-ONNX lama_fp32` (Apache-2.0): native-resolution context-cropped Fourier-convolution inpainting composited strictly inside feathered person masks (100% original booth pixels preserved outside mask) + post-removal verification & targeted Pass 2 deterministic refinement.
     - `CoderViking/realesr-general-x4v3-onnx` (BSD-3-Clause): tiled 4× photographic super-resolution (`1344×756` -> `5376×3024` native -> color-anchored `4096×2240` master / `3840×2100` 4K / `2560×1400` 2K / `1920×1050` 1080p).
   - Note: Owner's existing `REPLICATE_API_TOKEN` hit `402 Insufficient Credit` during early benchmarking; built-in `LOCAL_ONNX` removes per-booth API cost, eliminates `402`/`429` outages, and runs ~2–4× faster (`17.7s` warm on Railway Preview). Replicate remains supported as an optional cloud tier when credited (`FREE_BOOTH_PREFER_CLOUD_AI=true`).
3. **Live Isolated Preview Verification (`3def06be9750c0abddfd5731fbe03d8be8f727e8`, `c28be8ab-aba5-45af-b5a0-a8dfe2beb925`)**:
   - Ordinary `FREE BOOTH` (`isInternalQa=false`, `0` tokens): `prj-free-09f8ea93` -> `COMPLETED_CLEAN`, `PEOPLE_REMOVED_VERIFIED`, `8/8` bystanders + `2` carried items removed, `0` remaining, `1` wall poster engineer preserved, `sharpness 374.53 -> 808.41`, `4096×2240` master / `3840×2100` decoded desktop texture, `17.69s` latency.
   - Pins transformed `(0.515, 0.585) -> (0.5162, 0.5887)` under `1.211°` straighten and restored to exact `(0.515, 0.585)` on Revert-to-Original.
   - Edge checks: `PROVIDER_UNAVAILABLE` fail-closed honesty (`0` tokens, honest `480px` width), low-res `480×270` explicit warnings, one-click reprocess from retained original.
   - Security & 360° protection: V7 `401`/`403`/`200` on all original & derived assets and mutations; genuine 360° stitched LLST42 booth (`3368×1087`) protected with `409 PANORAMIC_360_PROTECTED`.
   - Real Chrome CDP screenshots (`free_booth_before_after_fullres_crops.jpg`, `free_booth_live_desktop_wide.png`, `free_booth_live_mobile_landscape.png`, `free_booth_live_mobile_portrait.png`): zero `RI DIAG` HUD, zero dot/grid/moire, aligned pins, zero fake 360° chrome, genuine hard-reload persistence.
   - All local suites (`FREE_BOOTH_QUALITY_P0`, `V7`, `V6`, `V5`, `R123_VIEWER_HANDOFF`, `R122_CLOSURE`, `R121`, `R119`, `Fixture Verify`, `app_build Python pytest`) PASS (`EXIT=0`).

## Protected Scope (Freeze Rules)
- Production (`v-show-commercial-v1`, `ab7c13f62aee54ab6f55dd4ffae08857db695949`), `master`, PR #5, remote rollback tag, P2R13, and Round 101 Stage 2 frozen track remain strictly untouched.
- Capture/Yaw/BRIEF/Levelness pipeline and `PanoramicBoothViewer` strictly untouched.
