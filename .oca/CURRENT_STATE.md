# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798252400

## Current Gate & SHA Lineage
- Phase: **Round 123 — FREE BOOTH Commercial Quality P0 Visual Closure V2 Verified on Isolated Preview** (`#8081111234`)
- Engineering Gate (V1–V7): **PASS** (prior acceptance preserved)
- Security Gate (V5–V7 boundaries): **PASS — HOLD LIFTED** (prior acceptance preserved; re-verified on `54184daa20477d73d12cb551cdcbbef3994b7c51`)
- Commercial Image Quality Gate: **HOLD — Awaiting ChatGPT Visual Closure V2 Audit Verdict** (candidate verified on isolated Preview)
- Overall Release Gate: **HOLD** (Production strictly FROZEN)
- Audit Authority Cursor: `8081111234`
- Starting HEAD (pre-V4): `b47ac0352e0cec894c1d5fd54ff61cde37ff774f`
- Prior V7 Code SHA (Rollback-Ready): `64cb44784fefdf1c8893b6d9c1e4824edc570c93` (Deployment `f968106d-9518-4c7e-8515-d399ec4a111d`)
- Deployed Isolated Preview Candidate SHA (`3d2r-dark-minimal-flow-preview`, deployment `5d2363d7-aa7e-4ae2-af6b-52230ddd19ff` `[SUCCESS]`): **`54184daa20477d73d12cb551cdcbbef3994b7c51`**
- Deployed Production SHA (`v-show-commercial-v1`, PROTECTED/FROZEN): **`ab7c13f62aee54ab6f55dd4ffae08857db695949`**

## Verified Rollback Anchor (Independently Confirmed)
- Ref: `refs/tags/restore/round123-p0-baseline-20261005`
- Annotated Tag Object SHA: `84f41b87d3b9e635406289dedc15b25e1dd3fc03`
- Verified Target Commit SHA: `4181d1464221b9ed63d7de6450a97bb98ab814b0`

## Directive #8081111234 (Visual Closure V2) Delivery Summary
1. **Deliverable A — Precision Silhouette Segmentation, Floor-First Decoupled Inpainting, Pinned SHA-256 ONNX Catalog & Genuine Visual Quality Gate**:
   - Upgraded `LOCAL_ONNX` (`$0.00` external API spend / `0` customer tokens) with **4 pinned open-weight ONNX models** (exact 40-char HF commit SHAs, 64-char SHA-256 weight verification failing closed on mismatch, explicit SPDX licenses, zero floating `/resolve/main/` URLs):
     - `onnxmodelzoo/MaskRCNN-10@82192d49245d62e72edb2dc3c351e7634cadd354` (`Apache-2.0`, SHA-256 `a519d810...`)
     - `vietanhdev/segment-anything-onnx-models@9effc01a9e135621d710d49159f1ffb0b6f724dc` (`Apache-2.0`, MobileSAM zip SHA-256 `41aff266...`; encoder `20deef40...`, decoder `22cf85e3...`)
     - `Carve/LaMa-ONNX@c3c0c9e468934d62e79c329e35d82dd09ff8c444` (`Apache-2.0`, SHA-256 `1faef530...`)
     - `CoderViking/realesr-general-x4v3-onnx@c6a971706797c7502945a2b4c4274fce4900d4ab` (`BSD-3-Clause`, SHA-256 `1940a93e...`)
   - Fixed V1 mask defects: MobileSAM positive interior + negative border/corner anchors + tight `19×19` support guard; dark two-tone carried-bag base expansion (`_expand_dark_bag_base` removes floating black tote bottom); decoupled Stage A floor-reflection-first concrete cleaning + Stage B separated bystander groups (never merges across booth fixtures like the right rack/wood slats or far-left curtain).
   - Implemented genuine quantitative `audit_reconstruction_quality()` (`occludedFixtureEdgeDensity`, `seamGradientRatio`, `interiorSharpnessRatio`, `interiorLuminanceStd`) so detector `remainingCount === 0` is NEVER equated with `COMMERCIAL_CLEAN`: heavy foreground fixture occlusion is honestly flagged (`UNCERTAIN_OCCLUSION_REVIEW_RECOMMENDED` / `COMPLETED_REVIEW_RECOMMENDED` + amber UI review badge + preserved original + retry).
2. **Deliverable B — Maximum Mobile Wide Viewing + Clean Full-View Mode + Compact Non-Overlapping Pins**:
   - Reclaimed inline mobile landscape (`801×344`) from `466×255` -> **`538×294`** (`+33%` area) with auto-centering scroll framing.
   - Clicking `[Landscape]` on rectilinear booths enters true edge-to-edge **Clean Full-View Mode** (`100vw × 100dvh`, safe-area-inset aware, zero distortion/crop/fake 360°), reaching **`630×344`** (**100% viewport height**, **+82% image area** over V1) with image-first `Pins Hidden` default and a compact bottom-right corner toolbar (`[Pins (3)]`, `[+]`, `[-]`, `[Reset]`, `[× Exit]`) completely clear of top exhibitor signage.
   - Replaced giant colliding mobile `.hotspot-tag` pills with compact `26×26px` circular numbered badges (`0` pairwise overlaps on `344×801` portrait, `801×344` inline landscape, and Clean Full-View revealed pins) + desktop `[Hide Pins]` cleanly placed bottom-left with zero toolbar overlap.
   - Full Chrome CDP lifecycle verified: Enter Clean Full-View -> Reveal Pins -> Zoom -> Reset -> Exit -> Hard Reload.
3. **Deliverable C — Dual-Fixture Positive Live Ordinary `FREE BOOTH` E2E (`54184daa20477d73d12cb551cdcbbef3994b7c51`, `0` tokens, `isInternalQa=false`)**:
   - **Fixture 1 (`NOVA` original, `1344×756`, SHA-256 `0bcb081c...`)**: `prj-free-f2e702b5` -> `10/10` bystanders removed (`0` remaining, `1` wall poster engineer preserved), `4096×2238` master / `3840×2098` decoded desktop, `48.5s`, honestly flagged **`COMPLETED_REVIEW_RECOMMENDED`** (`UNCERTAIN_OCCLUSION_REVIEW_RECOMMENDED`, 3 flagged regions where foreground visitors occluded the right brochure rack & left neighboring booth; reversible Original toggle + pin UV restoration verified).
   - **Fixture 2 (`DOBOT‘s-booth-at-iREX-2022.jpg` real trade-show photo, `1702×1276`, SHA-256 `f3d8d364...`)**: `prj-free-ef875309` -> `6/6` bystanders behind complex cobot arms removed (`0` remaining), `4096×3072` master / `3840×2880` decoded desktop, `53.3s`, verified **`COMPLETED_CLEAN`** (`COMMERCIAL_CLEAN`, `0` flagged regions, every robot joint/logo/sign untouched).
   - Full native 100% crop grids + binary mask + red/green overlay + desktop/portrait/landscape/Clean-View screenshots committed in `virtual-tradeshow-commercial-v1/production_artifacts/c12_3_p0_evidence/`.
4. **Deliverable D — Canonical Regression & Integrity (`76/76 PASS`, `0 FAIL`)**:
   - Canonical `virtual-tradeshow-commercial-v1/server/test_*.py`: **`18/18 PASS`** (`EXIT=0`)
   - `virtual-tradeshow-commercial-v1/app_build/server/test_*.py`: **`5/5 PASS`** (`EXIT=0`)
   - `scripts/restore_round122_fixtures.py --verify`: **`3/3 VERIFIED`** (`EXIT=0`)
   - Scoped JS suites: `FREE_BOOTH_QUALITY` (`5/5`), `V7` (`4/4`), `V6` (`4/4`), `V5` (`7/7`), `R123_VIEWER_HANDOFF` (`4/4`), `R122_CLOSURE` (`13/13`), `R121` (`6/6`), `R119` (`7/7`).
   - V7 `401`/`403`/`200` isolation on NOVA + DOBOT + 360° assets and `409 PANORAMIC_360_PROTECTED` guard verified live on `54184daa...`.
5. **Deliverable E — Reproducible Private Owner UAT Handoff Hydrated on Final Isolated Preview (`5d2363d7-aa7e-4ae2-af6b-52230ddd19ff`)**:
   - Retained LLST42 8-frame 360° UAT booth (`prj-free-4140e5ec`, `3368×1087`, `FREE BOOTH`, `isInternalQa=false`, `PRIVATE_DRAFT`) + ordinary single-photo FREE BOOTH (`prj-free-5648a1bb`, DOBOT `4096×3072`, `COMPLETED_CLEAN`, `0` tokens, `PRIVATE_DRAFT`) hydrated and verified end-to-end across `/portal` login -> booth open -> hard reload -> logout -> re-login (`401` unauth, zero `RI DIAG`). Private creds held only in local scratch (`OWNER_ACTION: NONE` until ChatGPT Visual Closure V2 PASS).

## Protected Scope (Freeze Rules)
- Production (`v-show-commercial-v1`, `ab7c13f62aee54ab6f55dd4ffae08857db695949`), `master`, PR #5, remote rollback tag, P2R13, and Round 101 Stage 2 frozen track remain strictly untouched.
- Capture/Yaw/BRIEF/Levelness pipeline and `PanoramicBoothViewer` strictly untouched.
