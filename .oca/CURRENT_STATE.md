# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798218600

## Current Gate & SHA Lineage
- Phase: Round 123 V7 — **Owner Physical Device Smoke Ready** (Security Hold Lifted per `#8058969458`; zero new dev round)
- Engineering Gate: **PASS** (accepted in `#8058969458`)
- Security Gate (defined Round 123 V5–V7 boundaries): **PASS — HOLD LIFTED** (accepted in `#8058969458`)
- Overall Release Gate: **HOLD** (awaiting Owner physical device smoke report & separate explicit Owner promotion approval)
- Audit Authority Cursor: `8058969458`
- Starting HEAD (pre-V4): `b47ac0352e0cec894c1d5fd54ff61cde37ff774f`
- Prior V6 Code SHA: `0c02e2a71436ed8e79cfe9bfac25714af54a3736`
- Prior V6 Evidence SHA: `b8fbf289fe7a3337e6a4382da1a828daf7949f60`
- Pinned V7 Code & Deployed Preview SHA (`3d2r-dark-minimal-flow-preview`, deployment `f968106d-9518-4c7e-8515-d399ec4a111d` `[SUCCESS]`): `64cb44784fefdf1c8893b6d9c1e4824edc570c93`
- V7 Evidence Commit SHA: `14b7577472cf642e89eae0777adc2d104d53ef40` (5-file OCA/evidence commit; zero runtime/test diff from `64cb44784fefdf1c8893b6d9c1e4824edc570c93`)
- OCA Owner-Smoke-Ready Cursor Commit: `.oca/*` docs only (zero runtime/test code diff; Preview deployment pinned untouched at `64cb44784fefdf1c8893b6d9c1e4824edc570c93`)
- Deployed Production SHA (`v-show-commercial-v1`, PROTECTED/FROZEN): `ab7c13f62aee54ab6f55dd4ffae08857db695949`

## Verified Rollback Anchor (Independently Confirmed)
- Ref: `refs/tags/restore/round123-p0-baseline-20261005`
- Annotated Tag Object SHA: `84f41b87d3b9e635406289dedc15b25e1dd3fc03`
- Verified Target Commit SHA: `4181d1464221b9ed63d7de6450a97bb98ab814b0`

## Directive #8058969458 (Owner Smoke Preparation Only — Verified Ready)
1. **Exact Preview V7 Deployment Retained Untouched**:
   - Live Preview `/api/build-info` verified pinned at `64cb44784fefdf1c8893b6d9c1e4824edc570c93` (Deployment `f968106d-9518-4c7e-8515-d399ec4a111d` `[SUCCESS]`).
   - Live Production `/api/build-info` verified frozen at `ab7c13f62aee54ab6f55dd4ffae08857db695949`.
   - Zero code modifications, zero redeployments, zero new dev rounds.
2. **Authorized, Isolated Owner UAT Booth Prepared & Verified on Live Preview**:
   - Account ID: `acc-9fcb4714` (ordinary `FREE BOOTH` entitlement, `isInternalQa: false`; zero privileged/QA escalation; credentials delivered exclusively via private direct operator channel — never published in GitHub or git).
   - Booth ID: `prj-free-6e7325c8` (`Round 123 Owner UAT — LLST42 Retained`, private `DRAFT`, `isPublished: false`).
   - Retained Physical Source Frames: `virtual-tradeshow-commercial-v1/production_artifacts/mobile_runtime_inspector/LLST42/candidates/C001.jpg..C008.jpg` (8 retained Samsung Galaxy S23 Ultra physical frames — zero camera recapture).
   - Capture Session ID: `sess_owner_uat_r123_143263`
   - Persisted Server-Authoritative Panorama:
     - Job ID: `job-pano-1798218151720-bf0fj` (`READY`)
     - Candidate ID: `cand-panorama-1798218151755`
     - Version ID: `pano-ver-cand-panorama-1798218151755`
     - Asset Path: `/uploads/cand-panorama-1798218151755_native.jpg` (`3368×1087`)
   - Resumable Step 7 wizard-state persisted (`step: 7`, `viewpoints[0].panoramaUrl = /uploads/cand-panorama-1798218151755_native.jpg`) + applied Official Viewer tour (`activePanoramaVersionId = pano-ver-cand-panorama-1798218151755`).
3. **Pre-Handoff Live Verification Passed**:
   - Security boundaries verified on `prj-free-6e7325c8`: anonymous GET (`401` across upload/project/wizard-state/job), cross-tenant Probe B GET (`403` across upload/project/wizard-state/job), authenticated owner GET (`200`).
   - Real headless Chrome mobile CDP flow verified: organic `/portal` Password UI sign-in -> **Open Editor** (`/?projectId=prj-free-6e7325c8`) decodes `3368×1087` non-black WebGL panorama -> **`360° Tour Wizard`** button & direct Step 7 URL (`/?projectId=prj-free-6e7325c8&mode=booth-tour-wizard&step=7&ri=0`) both resume Step 7 with exact `3368×1087` stitched panorama (no recapture, no demo fallback) -> Landscape `801×344` containment (`466×262`, zero horizontal overflow), drag (`yaw 0 → -0.56 rad`, `pitch 0 → -0.1125 rad`), two-touch pinch (`FOV 55° → 30°`), portrait return & hard reload restoring `pano-ver-cand-panorama-1798218151755`.

## Protected Scope (Freeze Rules)
- Production (`v-show-commercial-v1`, `ab7c13f62aee54ab6f55dd4ffae08857db695949`), `master`, PR #5, remote rollback tag, P2R13, and Round 101 Stage 2 frozen track remain untouched.
- Existing Capture/Yaw/BRIEF/Levelness pipeline (`handleOrientation`, `VisualLoopDetector`, `extractCandidateFrame`, `evaluateClosure`, `levelStatus`) strictly untouched.
- Production promotion remains gated behind Owner smoke PASS + ChatGPT final acceptance + separate explicit Owner promotion approval (including legacy unregistered asset migration/rollback confirmation prior to Production rollout).
