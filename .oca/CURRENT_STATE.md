# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798268200

## Current Gate & SHA Lineage
- Phase: **Round 123 — FREE BOOTH Commercial Quality P0 Visual Closure V3 (Product-Preservation & Final-Master Audit) Verified on Isolated Preview** (`#8082888420`)
- Engineering / Security / Mobile Clean Full-View / Pinned SR / 360° Gates: **PASS** (prior acceptances preserved; ZERO diff on `client/index.html`, V5–V7 security, or 360° capture/yaw/BRIEF/levelness)
- Commercial Image Quality Gate: **HOLD — Awaiting ChatGPT Visual Closure V3 Audit Verdict**
- Overall Release Gate: **HOLD** (Production strictly FROZEN)
- Audit Authority Cursor: `8082888420`
- Starting HEAD (pre-V4): `b47ac0352e0cec894c1d5fd54ff61cde37ff774f`
- Prior V7 Code SHA (Rollback-Ready): `64cb44784fefdf1c8893b6d9c1e4824edc570c93` (Deployment `f968106d-9518-4c7e-8515-d399ec4a111d`)
- Prior V2 Code SHA: `54184daa20477d73d12cb551cdcbbef3994b7c51` (Deployment `5d2363d7-aa7e-4ae2-af6b-52230ddd19ff`)
- Deployed Isolated Preview V3 Candidate SHA (`3d2r-dark-minimal-flow-preview`, deployment `c8c47c7b-ddd9-4c61-9e5d-59c7ebe2c954` `[SUCCESS]`): **`26dbd4fd1f62503389edd25be1329e0f8aaeae45`**
- Deployed Production SHA (`v-show-commercial-v1`, PROTECTED/FROZEN): **`ab7c13f62aee54ab6f55dd4ffae08857db695949`**

## Verified Rollback Anchor (Independently Confirmed)
- Ref: `refs/tags/restore/round123-p0-baseline-20261005`
- Annotated Tag Object SHA: `84f41b87d3b9e635406289dedc15b25e1dd3fc03`
- Verified Target Commit SHA: `4181d1464221b9ed63d7de6450a97bb98ab814b0`

## Directive #8082888420 (Visual Closure V3) Delivery Summary
1. **Eliminated `audit_reconstruction_quality()` Small-Region (`<0.8%`) & Pre-SR Blind Spots**:
   - Replaced pre-SR audit with Stage-5 **`audit_final_master_quality()`** executed **AFTER Stage 3 (RealESRGAN 4× SR) + Stage 4 (OpenCV Geometry/Color Mastering)** on the saved final delivered master aligned via exact forward `pinTransform`, covering ALL actually altered pixels (Pass 1 body + floor pass + Pass 2 refinement + dilation/feathering) down to `0.05%` frame area (`min_px = max(120, 0.05% frame)`).
   - Evaluates `fgBoundaryEdgeRetention` (3×3 Sobel at `dist >= 2px` outside mask, normalized by global unmasked `globalEdgeScale`), `fgBoundaryCorr` (pointwise border correlation at `dist 1..4px`), and `fgOverlapPx` against the protected foreground shield. Any degraded foreground product/robot/logo boundary deterministically triggers amber **`PRODUCT_BOUNDARY_REVIEW_RECOMMENDED`** (`COMPLETED_REVIEW_RECOMMENDED`), NEVER green `COMMERCIAL_CLEAN`.
   - **Calibration proof against V2 failure**: Running V3 `audit_final_master_quality()` on V2's known-broken DOBOT 4K final master (`v2_live_dobot_master.jpg`) deterministically flags the exact `0.58%` left region (`fgBoundaryCorr=0.9881`) -> **`PRODUCT_BOUNDARY_REVIEW_RECOMMENDED`** (`flagged=1`), whereas V3's live DOBOT 4K final master passes **`COMMERCIAL_CLEAN`** (`flagged=0`, `reg#1 area=0.52%`, `fgBoundaryEdgeRetention=1.017`, `fgBoundaryCorr=0.9921`, `fgOverlapPx=0`).
2. **Protected Visible Foreground Products, Robot Arms, Counters & Logos**:
   - Added `_is_occluded_behind_foreground_fixture()` so waist-up/seated bystanders standing behind a foreground cabinet, display table, reception counter, or cobot arm NEVER receive a floor contact-shadow ellipse (`_build_floor_masks` root cause of V2 DOBOT left defect eliminated).
   - Added `_make_no_downward_kernel(dil_px)` (`0px` downward dilation, `+5..6px` upward/left/right) for behind-fixture occluded bystanders & held handheld items, plus `_segment_foreground_objects_touching_people()` (MobileSAM foreground product/cabinet/laptop/plant shield carved strictly outside raw target silhouettes `+2px`), `_expand_gripping_hand_around_held_item()` (captures gripping fingers on held tablets/phones without touching desks/plants), and strict inside-mask zero-bleed LaMa compositing (`alpha[comp_bin == 0] = 0`, `alpha[fg_protect > 127] = 0`).
3. **Targeted NOVA Polish + Honest `REVIEW_RECOMMENDED` Retention**:
   - Stage A floor-first inpainting hides raised shoes (`shoe_band`) in LaMa's mask while compositing strictly inside `refl` (components connected to contact shadow only), cleaning NOVA's left aisle & right glossy concrete floor while retaining honest amber **`UNCERTAIN_OCCLUSION_REVIEW_RECOMMENDED`** (`COMPLETED_REVIEW_RECOMMENDED`, 3 flagged regions).
4. **3-Fixture Live Ordinary `FREE BOOTH` Preview E2E (`26dbd4fd1f62503389edd25be1329e0f8aaeae45`, `0` tokens, `isInternalQa=false`)**:
   - **Fixture 1 (`NOVA` original, `1344×756`, SHA-256 `0bcb081c...`)**: `prj-free-ca860888` -> AI detected `10` / removed `10` / remaining `0` / preserved media `1`, `4096×2232` master (`27.7s`, tilt `1.373°` aligned), **`COMPLETED_REVIEW_RECOMMENDED`** (`UNCERTAIN_OCCLUSION_REVIEW_RECOMMENDED`, `auditedOnFinalMaster=true`, `flagged=3`, reversible original & pin UV restoration verified).
   - **Fixture 2 (`DOBOT‘s-booth-at-iREX-2022.jpg`, `1702×1276`, SHA-256 `f3d8d364...`)**: `prj-free-c36e323e` -> AI detected `6` / removed `6` / remaining `0`, `4096×3072` master (`36.4s`), **`COMPLETED_CLEAN`** (`COMMERCIAL_CLEAN`, `auditedOnFinalMaster=true`, `flagged=0`, `fgOverlapPx=0`; 200% crops confirm foreground cobot arms, rotary joints, `"DOBOT"` cabinet/logos & display tables 100% preserved).
   - **Fixture 3 (`APEX OPTICS · BOOTH 218` synthetic authorized seated/obstructed booth, `1344×756`, SHA-256 `eb02dd5b...`, zero private Owner imagery)**: `prj-free-ef5cb6e3` -> AI detected `10` / removed `10` / remaining `0` (`refPasses=1`), `4096×2304` master (`31.7s`), **`COMPLETED_CLEAN`** (`COMMERCIAL_CLEAN`, `auditedOnFinalMaster=true`, `flagged=0`, `fgOverlapPx=0`; seated staff + tablet + aisle visitor removed while `"APEX"` counter, laptop, potted ficus plant, brochure stand & glass optics showcase remain razor-sharp; honest visual note: two partial figures in the adjacent neighboring booth at the extreme far-right margin stayed untouched).
   - V7 `401/403/200` across ALL 3 fixtures + `409 PANORAMIC_360_PROTECTED` + Mobile Clean Full-View (`631×344`, `0` pin overlaps) + AI-unavailable & low-res honesty verified live.
5. **Expanded Regression Suite (`77/77 PASS`, `0 FAIL`)**:
   - Added output-based Test 6 in `test/run_round123_free_booth_quality_tests.js` (`6/6 PASS`) proving small-region (`0.46%` < legacy `0.8%` blind spot) final-master audit catches a degraded foreground cabinet/robot edge as amber (`PRODUCT_BOUNDARY_REVIEW_RECOMMENDED`) and passes an intact preserved boundary as green (`COMMERCIAL_CLEAN`), plus direct unit verification of `_make_no_downward_kernel` polarity.
   - Retained full baseline: `V7` (`4/4`), `V6` (`4/4`), `V5` (`7/7`), `R123_VIEWER_HANDOFF` (`4/4`), `R122_CLOSURE` (`13/13`), `R121` (`6/6`), `R119` (`7/7`), canonical Python (`18/18`), `app_build` Python (`5/5`), fixtures (`3/3`).
6. **Private Owner UAT Handoff Hydrated & Verified on Final V3 Preview Deployment (`c8c47c7b-ddd9-4c61-9e5d-59c7ebe2c954`, zero subsequent redeploys)**:
   - LLST42 8-frame 360° UAT booth (`prj-free-e590efc8`, `3368×1087`, `PRIVATE_DRAFT`, `401` unauth) + ordinary single-photo FREE BOOTH (`prj-free-7c96bbf6`, DOBOT V3 `4096×3072`, `COMPLETED_CLEAN`, `0` tokens, `PRIVATE_DRAFT`, `401` unauth) verified end-to-end across `/portal` login -> open -> hard reload -> logout -> re-login with zero `RI DIAG` HUD. Private creds strictly in local scratch (`OWNER_ACTION: NONE`).

## Protected Scope (Freeze Rules)
- Production (`v-show-commercial-v1`, `ab7c13f62aee54ab6f55dd4ffae08857db695949`), `master`, PR #5, remote rollback tag, P2R13, Round 101 Stage 2 frozen track, `client/index.html` Mobile Clean Full-View UI, V5–V7 security, and 360° Capture/Yaw/BRIEF/Levelness strictly untouched.
