# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798603500

## Current Gate & SHA Lineage
- Phase: **Round 125 — Single-Photo Real 3D Depth-Parallax, AI Depth Map, Horizon Leveling & Optimal 3D Distance (`ROUND125_SUBMITTED_AWAITING_CHATGPT_REVIEW`)**
- Deployed Isolated Preview SHA (`3d2r-dark-minimal-flow-preview`, deployment `842f6af7-17f4-4f93-9f68-ec8121dc88eb` `[SUCCESS]`): **`b7b1aaa262fe514e2d0fbce9d284368d969bac82`**
- Prior Round 125 v1 SHA (replaced after visual tearing tune): `06323f2f7e48b565f9630d449310077d892faef4` (deployment `017c234c-70ca-447a-acff-faf98bcb5b32`)
- Prior Round 124 Closure SHA (`#8208244690` accepted for Web Owner UAT): `88a6dc8dd4355493ee29300f7fab91bf8475ef1d` (deployment `6f93f309-93d4-4e6e-af2a-1c470d09af41`, evidence `feb7075ec2e4b21554084bb7686a79b96eac3acd`)
- Frozen Production SHA (`v-show-commercial-v1`, deployment `9279f94d-248a-4d2c-9adb-3d3a9ae13ed8` `[SUCCESS]`, PROTECTED/FROZEN): **`ab7c13f62aee54ab6f55dd4ffae08857db695949`**
- Audit Authority Cursor: `8208244690`

## Round 125 Deliverables (`b7b1aaa262fe514e2d0fbce9d284368d969bac82`, 3 Mirrors Synced)
1. **Horizon Leveling & Exact Inscribed Crop (`server/free_booth_mastering_worker.py`)**:
   - Combined vertical + horizontal architectural consensus (`0.30°..8.0°` range), fixed vertical angle sign (`atan2(-dx, dy)` matching OpenCV y-down `getRotationMatrix2D`), fixed `largest_rotated_rect()` trigonometry (zero black corners).
   - Verified on `+4.2°` tilted `4000×2250` booth: detected **`+3.783°`**, leveled to **`3874×1996`**, local residual **`0.0°`** (`23` supporting lines).
2. **Pinned AI Monocular Depth Map (`Depth-Anything-V2-Small`, Apache-2.0, $0 cost)**:
   - Model: `onnx-community/depth-anything-v2-small@4472b7362082ad9968fee890ca0f1e5aca36b93d` (`onnx/model.onnx`, SHA-256 `afb6a5c28f3b6bf1618c6e43f02073ef9dfdc70e937502d51603e57b0a1df10c`).
   - Edge-preserving fast guided filter + bilateral refinement -> `1024×528` PNG (`1,111 ms` on live Preview!).
   - Honest fallback `STRUCTURAL_ESTIMATED` when ONNX disabled/unavailable.
   - V7 ledger protection verified live: unauth `401`, owner `200`.
3. **Cinema-Tuned Single-Photo 3D Depth-Parallax WebGL Viewer (`client/index.html`)**:
   - High-density `PlaneGeometry(160×90 desktop / 96×54 mobile)` + custom GLSL `ShaderMaterial` (`LinearEncoding` preserving 100% authentic sRGB colors, 5-tap vertex depth smoothing, S-curve depth shaping, border taper eliminating ceiling/signage tearing, subtle ±3.5% tactile relief shading).
   - Optimal 3D distance (`optimalCameraZFactor: 0.96..1.06`), `optimalDepthScale: 0.055..0.115` (capped `0.145`), `maxParallaxDeg: 7.5°`.
   - 3D-anchored product pins (`sampleSpatial3dZAtUV`) moving with genuine foreground/midground/background parallax (`z: +4.88 / +1.62 / -2.95`, `pinShift=12px`).
   - Controls: `3D AI · LVL` / `3D EST` badge, `3D ON / 2D` toggle, `Subtle / Normal / Strong`, `Reset 3D`, smooth auto-sway (respects `prefers-reduced-motion`, stops on interaction).
   - True 360° panorama (`PANORAMIC_IMMERSIVE` / `SPHERE_360`), `2D Safe View · WebGL Fallback`, V5–V7 security, and Diagnostics strictly preserved.

## Live Preview Proof (`prj-free-3199bd40`, `842f6af7-17f4-4f93-9f68-ec8121dc88eb`)
- **Tilt Correction**: `+4.2°` input -> **`+3.783°`** applied (`3874×1996`, `20` bystanders removed, `3840×1978` cleaned master).
- **AI Depth**: `DEPTH_ANYTHING_V2_SMALL`, `1024×528` (`1,111 ms`), `depthV7Isolation: { unauth: 401, owner: 200 }`.
- **3D Parallax Pixel Displacement**: `L-C = 33.133`, `R-C = 32.572`, `L-R = 45.333`, `pinShift = 12px` (`z: +4.88 / +1.62 / -2.95`).
- **2D Flat Toggle**: Verified (`nonBlackRatio=0.9923`, clean instant revert).
- **Automated Regressions**: `D1–D4` (`4/4`) + `C1–C3` (`3/3`) + prior suites **`0 FAIL`**.
- **Minor Honest Disclosures**: At extreme `±7°` orbit corners `nonBlackRatio=0.9344/0.936` shows slight frame-edge margin (`~6%`); occluded foreground logo/bystander inpainting quality (noted in Owner's private screenshot) remains a separate follow-up item; native Android/iOS and real physical mobile devices remain `NOT_RUN`.
