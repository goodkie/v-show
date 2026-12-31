# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- Review Candidate Branch (PR #32, non-deploying): fix/issue4-round125-live-drag-fresh-otp
- State Rev: 1798676200

## Current Gate & SHA Lineage
- Phase: **Round 125-Q2-RETRY — OTP Retry State Machine, Reconciliation, Late-Response Guards, Skipped-Removal Labels & Zero-Clip Center Overscan Published on PR #32 (`ROUND125_Q2_RETRY_PUBLISHED_AWAITING_CHATGPT_REVIEW`)**
- Review Candidate Remote Branch (`PR #32`, `fix/issue4-round125-live-drag-fresh-otp`, non-deploying): fast-forward lineage `cd5209e1` -> `8a5bff09` -> `e0ea8007` -> `e82ccfc7` -> latest commit (strictly non-deploying)
- Live Isolated Preview SHA (`3d2r-dark-minimal-flow-preview`, deployment `842f6af7-17f4-4f93-9f68-ec8121dc88eb` `[SUCCESS]`, PRESERVED / UNCHANGED): **`b7b1aaa262fe514e2d0fbce9d284368d969bac82`**
- Frozen Production SHA (`v-show-commercial-v1`, deployment `9279f94d-248a-4d2c-9adb-3d3a9ae13ed8` `[SUCCESS]`, PROTECTED / FROZEN): **`ab7c13f62aee54ab6f55dd4ffae08857db695949`**
- Audit Authority Cursor: `8238834109`

## Round 125-Q2-RETRY Fixes (`#8238834109`)
1. **Explicit Outcomes & Challenge State Machine (`client/index.html`, 3 Mirrors Synced)**:
   - Replaced premature `completedKey` lock in `onVerificationSuccess` with explicit `window.__VSHOW_OTP_CHALLENGE_STATE__` (`epoch`, `phase: IDLE|PENDING|PROJECT_CREATED|RENDER_FAILED|COMPLETED`, `inFlight`, `activeKey`, `completedKey`, `createdProjectData`).
   - `completeBoothTransitionAndVerifyFirstFrame` and `executeBoothGeneration` now return explicit typed outcome objects (`COMPLETED`, `PRE_CREATE_FAILED`, `EXPIRED_CHALLENGE`, `PROJECT_CREATED_RENDER_FAILED`, `AMBIGUOUS_TIMEOUT`, `PROJECT_EXISTS_CONFLICT`, `STALE`) — never swallowing errors or returning `undefined`.
   - `completedKey` is set **ONLY** after verified `COMPLETED` outcome; definite pre-create failures allow safe retry on the same challenge.
   - Ambiguous timeouts / lost responses reconcile existing server project via `reconcileExistingBoothAfterAmbiguousError` (`poll-status` / `/api/customer/booths`) before allowing recreation.
   - First-frame render failures (`PROJECT_CREATED_RENDER_FAILED`) retain `createdProjectData` so retry recovers the viewer directly without recreating or charging.
   - Expired challenges clear stale tokens and enable visible `#btn-resend-otp` (`REQUEST FRESH CODE`) inside `#inline-verify-panel`.
   - Epoch + secret guards ignore late `handleVerifyOtpClick`, `handleCheckVerificationStatus`, and `poll-status` responses arriving after resend or change-email; async `onVerificationSuccess` callbacks are awaited cleanly.
   - Added deterministic standalone Node regression suite `test/run_round125_q2_retry_tests.js` (**7/7 PASS**: `R1–R7`).
2. **Truthful Skipped-Removal Labels & Dynamic Zero-Clip Center Overscan**:
   - When `peopleRemoval.status === 'DISABLED_BY_USER' || peopleRemoval.requested === false`, UI displays **`3840×1985 · 4K MASTER (PEOPLE KEPT)`** (`#res-indicator`), **`Master (Removal Skipped)`** (`#fbqStatusBadge`), and **`Showing … master (people kept)`** — never falsely displaying `"CLEANED MASTER"`.
   - Dynamic overscan (`computeDynamic3dOverscan`): **`1.000`** at default `(0°, 0°)` center (**100% of `APEX OPTICS · BOOTH 218` unclipped**, pixel-aligned with `2D FLAT`) ramping smoothly to `1.075` at `±7.5°` orbit (`1.0515` at held `-4.94°` drag).

## Pending / `NOT_RUN`
- Full neural LaMa bystander removal E2E on live host (`NOT_RUN` until exercised).
- Physical mobile hardware (Android Chrome / iOS Safari) UAT (`NOT_RUN`).
- Native Android / iOS apps (`NOT_RUN` — no native source in repository).
- Preferred hosting option once approved: separate temporary isolated candidate service after Owner cost authorization (keeping existing Preview `b7b1aaa2`, landing preview, and Production `ab7c13f6` untouched).
