# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798292300

## Current Gate & SHA Lineage
- Phase: **Round 123 — FREE BOOTH Commercial Quality P0 Visual Closure V4 (Residual-Person & Edge Coverage Closure) Verified on Isolated Preview** (`#8087297902`)
- Engineering / Security / Mobile Clean Full-View / Pinned SR / 360° / V3 Product-Preservation Gates: **PASS** (prior acceptances preserved; ZERO diff on `client/index.html`, V5–V7 security, or 360° capture/yaw/BRIEF/levelness)
- Commercial Image Quality Gate: **HOLD — Awaiting ChatGPT Visual Closure V4 Audit Verdict**
- Overall Release Gate: **HOLD** (Production strictly FROZEN)
- Audit Authority Cursor: `8087297902`
- Starting HEAD (pre-V4): `b47ac0352e0cec894c1d5fd54ff61cde37ff774f`
- Prior V7 Code SHA (Rollback-Ready): `64cb44784fefdf1c8893b6d9c1e4824edc570c93` (Deployment `f968106d-9518-4c7e-8515-d399ec4a111d`)
- Prior V2 Code SHA: `54184daa20477d73d12cb551cdcbbef3994b7c51` (Deployment `5d2363d7-aa7e-4ae2-af6b-52230ddd19ff`)
- Prior V3 Code SHA (Product Preservation Accepted): `26dbd4fd1f62503389edd25be1329e0f8aaeae45` (Deployment `c8c47c7b-ddd9-4c61-9e5d-59c7ebe2c954`, Evidence `84d940a2c1fb537732bd50d334c67bc707fcb9a1`)
- Deployed Isolated Preview V4 Candidate SHA (`3d2r-dark-minimal-flow-preview`, deployment `119bba53-7adc-42ab-9e58-6c2048fe64d4` `[SUCCESS]`): **`940effa74cfc599bd5abd90c3c732b633f974c38`**
- Deployed Production SHA (`v-show-commercial-v1`, PROTECTED/FROZEN): **`ab7c13f62aee54ab6f55dd4ffae08857db695949`**

## Verified Rollback Anchor (Independently Confirmed)
- Ref: `refs/tags/restore/round123-p0-baseline-20261005`
- Annotated Tag Object SHA: `84f41b87d3b9e635406289dedc15b25e1dd3fc03`
- Verified Target Commit SHA: `4181d1464221b9ed63d7de6450a97bb98ab814b0`

## Directive #8087297902 (Visual Closure V4 — Residual-Person & Edge Coverage) Delivery Summary
1. **Root Cause Eliminated — `MaskRCNN-10.onnx` `x > 1280` RPN Anchor Cliff & Small Distant Aisle Coverage**:
   - Diagnosed exact V3 APEX far-right miss (`x = 1278..1343`): ONNX Model Zoo `MaskRCNN-10.onnx` clips RPN proposals past `nw ≈ 1280px` when `16:9` `1344×756` inputs resize to `1333×750` (dropping right-edge visitors to `conf ~ 0.18`).
   - Updated `_run_maskrcnn_local()` (`max_side=1216.0` + `pad_px=32` neutral border padding) and added `_run_maskrcnn_fullframe_with_tiles()` scanning overlapping padded horizontal tiles (`0..64%` and `36%..100%`, `+48px` neutral border pad) with per-class IoU NMS, lifting APEX far-right people from `0.18` -> `0.9941` & `0.9535` and distant aisle visitors from `0.57` -> `0.7684`.
   - Lowered minimum person area ratio from `0.00035` -> `0.00012` for distant aisle figures, tightened `_detect_wall_frames()` to strictly interior upper-wall frames (`x > 12`, `x+bw < w-12`, `y+bh < 0.65*H`, `area <= 0.22`, `rect_fill >= 0.78`) so edge booths never exclude live people while interior framed posters (`NOVA`) remain protected, and added `12px` left/right frame-edge mask snapping + multi-person (`members >= 2`) gap closing + dark-base seated-tablet cleanup strictly outside `fg_protect`.
2. **Stage 5B Full-Frame Final-Master Residual-Person Verification (`_verify_final_master_residual_people()` + `_apply_final_master_residual_gate()`)**:
   - Executes **ON THE ACTUAL SAVED FINAL DELIVERED MASTER** across 100% of the frame (full-frame + padded left/right overlapping tiles, including previously unmodified regions & frame edges).
   - If ANY confirmed live person remains (`confirmedResidualCount > 0`), deterministically sets `verificationPassed=False`, `remainingCount >= confirmedResidualCount`, `peopleRemoval.status=PARTIAL_REMOVAL_RETRY_AVAILABLE`, `overallVerdict=PARTIAL_REMOVAL_REVIEW_NEEDED`, and `status=COMPLETED_REVIEW_RECOMMENDED` (amber review badge in API + UI; NEVER green `COMMERCIAL_CLEAN` or `remainingCount: 0`).
   - **Dual Calibration Proofs (Live Verified)**:
     - Calibration A (V2 broken DOBOT 4K final master): Stage 5A flags `PRODUCT_BOUNDARY_REVIEW_RECOMMENDED` (`flagged=1`).
     - Calibration B (V3 broken APEX 4K final master): Stage 5B catches exact far-right `x > 1280` people (`passed=false`, `confirmedResidualCount=2` at `x=1277..1320` conf `0.9918` and `x=1316..1342` conf `0.9327`).
3. **3-Fixture Live Ordinary `FREE BOOTH` Preview E2E (`940effa74cfc599bd5abd90c3c732b633f974c38`, `0` tokens, `isInternalQa=false`)**:
   - **Fixture 1 (`APEX OPTICS · BOOTH 218` synthetic authorized fixture, `1344×756`, SHA-256 `eb02dd5b...`, zero private Owner imagery)**: `prj-free-c6dfea0e` -> AI detector count `17` / removed `17` / remaining `0` (`refPasses=1`), `4096×2304` master (`33.9s`), **`finalMasterResidualCheck: passed=true, confirmed=0, ambiguous=0`**, **`COMPLETED_REVIEW_RECOMMENDED`** (`REVIEW_RECOMMENDED`, `flagged=1` on occluded neighboring/right-edge reconstruction — ZERO false-green, ZERO visible people across full frame `x=0..1344`, foreground `"APEX"` counter, laptop, brochure stand, potted ficus plant & glass optics showcase 100% crisp).
   - **Fixture 2 (`DOBOT‘s-booth-at-iREX-2022.jpg`, `1702×1276`, SHA-256 `f3d8d364...`)**: `prj-free-74e44f1d` -> AI detector count `8` / removed `8` / remaining `0`, `4096×3072` master (`23.2s`), **`finalMasterResidualCheck: passed=true, confirmed=0, ambiguous=0`**, **`COMPLETED_CLEAN`** (`COMMERCIAL_CLEAN`, `flagged=0`, `fgOverlapPx=0`; 200% crops confirm cobot arms, rotary joints, `"DOBOT"` cabinet/logos & tables 100% preserved).
   - **Fixture 3 (`NOVA` original, `1344×756`, SHA-256 `0bcb081c...`)**: `prj-free-8208a805` -> AI detector count `10` / removed `10` / remaining `0` / preserved media `1`, `4096×2237` master (`27.4s`, tilt `1.314°`), **`finalMasterResidualCheck: passed=true, confirmed=0, ambiguous=0, preservedMediaHitCount=1`**, **`COMPLETED_REVIEW_RECOMMENDED`** (`PRODUCT_BOUNDARY_REVIEW_RECOMMENDED`, `flagged=4`, printed wall engineer portrait preserved, reversible original & pin UV restoration verified; honest disclosure: minor brown shoe-sole remnant on right carpet border next to occluded rack leg).
   - V7 `401/403/200` across ALL 3 fixtures + `409 PANORAMIC_360_PROTECTED` + Mobile Clean Full-View (`630×344`, `0` pin overlaps) + AI-unavailable & low-res honesty verified live.
4. **Expanded Regression Suite (`78/78 PASS`, `0 FAIL`)**:
   - Added output-based **Test 7** in `test/run_round123_free_booth_quality_tests.js` (`7/7 PASS`, `neuralPixelVerified=true`) running real ONNX `MaskRCNN-10` Stage-5B verification on a `1344×756` image with a real cropped visitor pasted at `x = 1276..1344` + framed wall poster portrait at `x = 270..500`, proving `passed=false` with far-right edge person present, `passed=true` (`preservedMediaHitCount >= 1`) with only framed wall poster remaining, and verifying deterministic `_apply_final_master_residual_gate`, interior `_detect_wall_frames`, and `0.00012` small-person assertions.
   - Retained full baseline: `V7` (`4/4`), `V6` (`4/4`), `V5` (`7/7`), `R123_VIEWER_HANDOFF` (`4/4`), `R122_CLOSURE` (`13/13`), `R121` (`6/6`), `R119` (`7/7`), canonical Python (`18/18`), `app_build` Python (`5/5`), fixtures (`3/3`).
5. **Private Owner UAT Handoff Hydrated & Verified on Final V4 Preview Deployment (`119bba53-7adc-42ab-9e58-6c2048fe64d4`, zero subsequent redeploys)**:
   - LLST42 8-frame 360° UAT booth (`prj-free-48bab271`, `3368×1087`, `PRIVATE_DRAFT`, `401` unauth) + ordinary single-photo FREE BOOTH (`prj-free-de12e1a1`, DOBOT V4 `4096×3072`, `COMPLETED_CLEAN`, `COMMERCIAL_CLEAN`, `finalMasterResidualPassed=true`, `0` tokens, `PRIVATE_DRAFT`, `401` unauth) verified end-to-end across `/portal` login -> open -> hard reload -> logout -> re-login with zero `RI DIAG` HUD. Private creds strictly in local scratch (`OWNER_ACTION: NONE`).

## Protected Scope (Freeze Rules)
- Production (`v-show-commercial-v1`, `ab7c13f62aee54ab6f55dd4ffae08857db695949`), `master`, PR #5, remote rollback tag, P2R13, Round 101 Stage 2 frozen track, `client/index.html` Mobile Clean Full-View UI, V5–V7 security, and 360° Capture/Yaw/BRIEF/Levelness strictly untouched.
