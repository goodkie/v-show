# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798298500

## Current Gate & SHA Lineage
- Phase: **Round 123 — V4 Visual Closure PASS / OWNER UAT AUTHORIZED (`OWNER_UAT_PENDING`)** (`#8094862618`)
- Commercial-Quality Workflow Engineering / Visual Closure Gate (on submitted fixtures): **PASS** (`#8094862618`; NOT unconditional commercial image quality for every photo, NOT Owner acceptance, NOT Production promotion)
- Engineering / Security (V5–V7) / Mobile Clean Full-View / Pinned SR / 360° / V3 Product-Preservation Gates: **PASS**
- Owner Device UAT Gate: **`OWNER_UAT_PENDING`** (Desktop + Actual Phone UAT on locked isolated Preview)
- Production Release Gate: **HOLD — Separate Gate** (Production strictly **FROZEN**; requires explicit Owner actual-device PASS/acceptance, resolved blocking findings, exact SHA/runtime parity, rollback readiness, security/data continuity, and explicit Owner authorization)
- Audit Authority Cursor: `8094862618`
- Starting HEAD (pre-V4): `b47ac0352e0cec894c1d5fd54ff61cde37ff774f`
- Prior V7 Code SHA (Rollback-Ready): `64cb44784fefdf1c8893b6d9c1e4824edc570c93` (Deployment `f968106d-9518-4c7e-8515-d399ec4a111d`)
- Prior V2 Code SHA: `54184daa20477d73d12cb551cdcbbef3994b7c51` (Deployment `5d2363d7-aa7e-4ae2-af6b-52230ddd19ff`)
- Prior V3 Code SHA (Product Preservation Accepted): `26dbd4fd1f62503389edd25be1329e0f8aaeae45` (Deployment `c8c47c7b-ddd9-4c61-9e5d-59c7ebe2c954`, Evidence `84d940a2c1fb537732bd50d334c67bc707fcb9a1`)
- V4 Evidence Commit SHA: `99ad5e5b2c99301706403dbae38896754aa3c07f`
- Locked Isolated Preview V4 Candidate SHA (`3d2r-dark-minimal-flow-preview`, deployment `119bba53-7adc-42ab-9e58-6c2048fe64d4` `[SUCCESS]`, zero redeploys): **`940effa74cfc599bd5abd90c3c732b633f974c38`**
- Frozen Production SHA (`v-show-commercial-v1`, deployment `9279f94d-248a-4d2c-9adb-3d3a9ae13ed8` `[SUCCESS]`, PROTECTED/FROZEN): **`ab7c13f62aee54ab6f55dd4ffae08857db695949`**

## Verified Rollback Anchor (Independently Confirmed Local + Remote)
- Ref: `refs/tags/restore/round123-p0-baseline-20261005`
- Annotated Tag Object SHA: `84f41b87d3b9e635406289dedc15b25e1dd3fc03`
- Verified Target Commit SHA: `4181d1464221b9ed63d7de6450a97bb98ab814b0`

## Directive #8094862618 (V4 Closure PASS / Secure Owner UAT Handoff) Lock Verification
1. **Runtime & Rollback Lock (Live Re-Verified, Zero Redeploys, Zero Code/Config Changes)**:
   - Isolated Preview `/api/build-info` confirmed `940effa74cfc599bd5abd90c3c732b633f974c38` on deployment `119bba53-7adc-42ab-9e58-6c2048fe64d4` `[SUCCESS]`.
   - Frozen Production `/api/build-info` confirmed `ab7c13f62aee54ab6f55dd4ffae08857db695949` on deployment `9279f94d-248a-4d2c-9adb-3d3a9ae13ed8` `[SUCCESS]`.
   - Local & remote rollback tag `refs/tags/restore/round123-p0-baseline-20261005` verified identical (`84f41b87d3b9e635406289dedc15b25e1dd3fc03` -> `4181d1464221b9ed63d7de6450a97bb98ab814b0`).
2. **Private Owner UAT Booths Re-Verified Live (Read-Only Check on Final Deployment `119bba53-7adc-42ab-9e58-6c2048fe64d4`)**:
   - Portal Route: `https://3d2r-dark-minimal-flow-preview-production.up.railway.app/portal` (`HTTP 200`).
   - **LLST42 Genuine 360° Booth (`prj-free-48bab271`, `3368×1087` from retained 8 frames, no recapture needed)**:
     - Route: `https://3d2r-dark-minimal-flow-preview-production.up.railway.app/?projectId=prj-free-48bab271` (`HTTP 200` owner).
     - Entitlement: ordinary `FREE` (`isInternalQa=false`), `publishStatus=DRAFT`, `isPublished=false`, `viewerMode=PANORAMIC_IMMERSIVE`.
     - Live isolation re-verified: owner metadata `200` / stitched asset `200`; unauthenticated metadata `403` / stitched asset `401`; cross-owner metadata `403` / stitched asset `403`.
   - **DOBOT V4 Single-Photo FREE BOOTH (`prj-free-de12e1a1`, `4096×3072` clean master, `1702×1276` retained original, `3` pins, `0` tokens)**:
     - Route: `https://3d2r-dark-minimal-flow-preview-production.up.railway.app/?projectId=prj-free-de12e1a1` (`HTTP 200` owner).
     - Entitlement: ordinary `FREE` (`isInternalQa=false`), `publishStatus=DRAFT`, `isPublished=false`, `qualityStatus=COMPLETED_CLEAN`, `verdict=COMMERCIAL_CLEAN`, `finalMasterResidualCheck.passed=true`, `tokensCharged=0`.
     - Live isolation re-verified: owner metadata `200` / master `200` / 4K `200` / original `200`; unauthenticated metadata `403` / master `401` / original `401`; cross-owner metadata `403` / master `403` / original `403`.
3. **Secure Credential Delivery**:
   - Test credentials for the two isolated private Preview accounts are delivered strictly out-of-band through the Owner's direct local session/scratch channel (NEVER in GitHub, git commits, or repo artifacts). Owner may also sign in with their own ordinary FREE account on `/portal` to test a fresh authorized booth upload.
4. **Honest Quality Scope Notice Preserved**:
   - APEX & NOVA amber `REVIEW_RECOMMENDED` results are NOT represented as visually pristine or publish-ready commercial masters; any larger or repeatable defect observed by Owner during UAT is actionable and will be isolated as a scoped fix.

## Protected Scope (Freeze Rules)
- Locked Preview deployment `119bba53-7adc-42ab-9e58-6c2048fe64d4` (`940effa74cfc599bd5abd90c3c732b633f974c38`), Production (`v-show-commercial-v1`, `ab7c13f62aee54ab6f55dd4ffae08857db695949`), `master`, PR #5, remote rollback tag, P2R13, Round 101 Stage 2 frozen track, `client/index.html` Mobile Clean Full-View UI, V5–V7 security, and 360° Capture/Yaw/BRIEF/Levelness strictly untouched.
