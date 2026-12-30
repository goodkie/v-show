# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- Review Candidate Branch (PR #32, non-deploying): fix/issue4-round125-live-drag-fresh-otp
- State Rev: 1798618200

## Current Gate & SHA Lineage
- Phase: **Round 125-Q2-P0 — PR #32 Review Candidate Published on Remote + Extra Local Verification Complete (`ROUND125_Q2_P0_PUBLISHED_AWAITING_CHATGPT_REVIEW`)**
- Review Candidate Remote Branch (`PR #32`, `fix/issue4-round125-live-drag-fresh-otp`, non-deploying): published fast-forward from `8a5bff090ac29e9cca4288d5b1dd97a0957af31f` -> `e0ea8007166ab80feeb49dfe8fa44cfd3cd711a6` -> latest commit (includes OTP single-flight server/client race fix + extra E2E evidence + OCA update)
- Live Isolated Preview SHA (`3d2r-dark-minimal-flow-preview`, deployment `842f6af7-17f4-4f93-9f68-ec8121dc88eb` `[SUCCESS]`, PRESERVED / UNCHANGED): **`b7b1aaa262fe514e2d0fbce9d284368d969bac82`**
- Frozen Production SHA (`v-show-commercial-v1`, deployment `9279f94d-248a-4d2c-9adb-3d3a9ae13ed8` `[SUCCESS]`, PROTECTED / FROZEN): **`ab7c13f62aee54ab6f55dd4ffae08857db695949`**
- Audit Authority Cursor: `8214267157`

## Round 125-Q2-P0 Deliverables Published to PR #32 Head (3 Mirrors Synced, Zero Deploy)
1. **PR #32 Live Drag, Unrestricted `SPHERE_360` & Fresh OTP Restored + Hardened**:
   - Fast-forward integrated `8a5bff09` + CRLF fix in `test/run_round125_drag_and_otp_tests.js`.
   - Caught & fixed real **OTP + poll simultaneous 409 race**: added server-side `autoPromoteInFlightMap` single-flight promise lock in `autoPromoteVerifiedBooth` (`server/index.js`), client single-flight lock (`__VSHOW_OTP_CHALLENGE_LOCK__`), pause-poll + double-submit guard in `handleVerifyOtpClick`, `removePeople` preference retention in `handleResendOtp`, and `lostpointercapture` guard in `PanoramicImmersiveRenderer`.
2. **Diagnostics Cold-Start Fix, POST Modal & Complete `VIEWER_SNAPSHOT`**:
   - Deferred 4 below-the-fold demo iframes (`data-src`, `loading="lazy"`, `IntersectionObserver`), `#vfr-video-player preload="none"`, immediate `#vshowTestDiagBootPill` (`TD STARTING…` / `TD FAILED`), Preview-only footer POST code-entry modal (zero secret in URL, absent on Production).
   - Comparable local `nav -> REC` timings (`/?testDiag=<code>&testDiagAutoStart=1`): cold `3,700ms` boot pill / `5,749ms` `REC` / `6,142ms` `SYNCED`; warm `1,439ms` boot pill / `1,442ms` `REC`.
   - Extended `VIEWER_SNAPSHOT` + `DRAG_START`/`DRAG_END` + safe `depthFallbackReason` verified surviving server sanitization & `Export JSON`.
3. **Geometry, Version-Bound AI Depth & HUD Fixes (`#8209548106`)**:
   - Fixed root-cause stripping of `depthMapUrl`/`depthMap`/`spatial3d`/`geometryCorrection` in `server/db.js` AND `client/index.html` (`getActiveBoothBackground`) -> `3D AI · LVL` verified end-to-end (`DEPTH_ANYTHING_V2_SMALL`, `depthFallbackReason: null`), `ORIGINAL` blocked from inheriting `CLEANED` depth, `_depth.png` V7 isolation `401 / 200 / cross-account 403`.
   - Exact pinhole-camera projection compensation (`perspScale = (fitZ - zOff) / fitZ`) + `overscanScale: 1.075` eliminates 3D center pillar/fascia distortion and `±7°` dark corners (`nonBlackLeft=1.00`, `nonBlackRight=0.99`).
   - Moved both `.viewer-controls-bar` and `#spatial3dControlBar` into `#spatial3dControlDock` above `#viewer-container` (`0px` signage overlap).
   - Tightened logo/text edge preservation in `composite_inpaint_strictly_in_mask` (`0.0` interior err, `0.006` logo outside-mask diff).
   - Clear homepage copy distinguishing `3-STATION 360° DEMO` vs single-photo depth-parallax.

## Pending / `NOT_RUN`
- Full neural LaMa bystander removal E2E on live Preview (deferred until deployment authorization).
- Physical mobile hardware (Android Chrome / iOS Safari) UAT.
- Native Android / iOS apps (no native source in repository).
- Ephemeral Preview preservation / isolated candidate hosting decision awaiting ChatGPT & Owner approval.
