# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- Review Candidate Branch (PR #32, non-deploying): fix/issue4-round125-live-drag-fresh-otp
- State Rev: 1798678100

## Current Gate & SHA Lineage
- Phase: **Round 125-Q2-IDENTITY — Authenticated Challenge/Operation-to-Project Binding, Strict Nested-`data` ID Validation, Explicit 409 Conflict Choice, Ambiguous 5xx Pending Reconciliation & Local Full Neural `removePeople=true` Verified on PR #32 (`ROUND125_Q2_IDENTITY_PUBLISHED_AWAITING_CHATGPT_REVIEW`)**
- Review Candidate Remote Branch (`PR #32`, `fix/issue4-round125-live-drag-fresh-otp`, non-deploying): fast-forward lineage `cd5209e1` -> `8a5bff09` -> `e0ea8007` -> `e82ccfc7` -> `de960c33` -> latest commit (strictly non-deploying)
- Live Isolated Preview SHA (`3d2r-dark-minimal-flow-preview`, deployment `842f6af7-17f4-4f93-9f68-ec8121dc88eb` `[SUCCESS]`, PRESERVED / UNCHANGED): **`b7b1aaa262fe514e2d0fbce9d284368d969bac82`**
- Frozen Production SHA (`v-show-commercial-v1`, deployment `9279f94d-248a-4d2c-9adb-3d3a9ae13ed8` `[SUCCESS]`, PROTECTED / FROZEN): **`ab7c13f62aee54ab6f55dd4ffae08857db695949`**
- Audit Authority Cursor: `8239187127`

## Round 125-Q2-IDENTITY Fixes (`#8239187127`)
1. **Removed Name-Only Automatic Recovery & Added Authenticated Challenge/Operation-to-Project Binding (`server/db.js`, `server/index.js`, `client/index.html`, all mirrors synced)**:
   - Completely removed `/api/customer/booths` and `businessName` fallback from `reconcileExistingBoothAfterAmbiguousError`.
   - Added server-side `bindProjectToChallengeOrOperation` / `lookupProjectByChallengeOrOperation`, exact `pollSecret`-matched `checkEmailVerificationStatus(email, pollSecret, clientOperationId)`, and `POST /api/free-funnel/preview` single-flight + idempotent replay (`clientOperationId` / `X-Idempotency-Key` + `challengeId`), plus explicit `projectCreated: false, commitStage: 'PRE_CREATE'` on definite pre-create rejections vs `commitStage: 'POST_CREATE'` after commit.
   - Added `validateAuthorizedBoothPayload` (plus inline minimal-extraction fallbacks) validating EVERY top-level AND nested `data` project ID (`projectId`, `id`, `project.id`, `project.projectId`, `data.projectId`, `data.id`, `data.project.id`, `project.data.id`, `project.data.projectId`) plus `expectedProjectId` / `operationId` / `challengeId` before any viewer mutation.
   - Genuine HTTP `409` conflicts now enter `phase: 'CONFLICT'` and present the explicit duplicate / open-existing choice (`openDuplicateModal` / `handleDuplicateContinue` bound strictly to validated `existingProjectId`) without silently treating conflicts as newly created or touching the active viewer.
   - Unproved `5xx` server errors and lost responses enter `phase: 'AMBIGUOUS_PENDING'` with a visible Check Creation Status flow (`#btn-check-verify-status`) without blindly resubmitting `POST /api/free-funnel/preview`, supporting delayed reconciliation and viewer-only retry with strictly 1 project & 0 extra charges.
2. **Deterministic Suite Expanded (`R1–R12` 12/12 PASS) + Live Server Idempotency + Local Full Neural `removePeople=true` E2E (`PASS`, Zero Paid APIs)**:
   - `test/run_round125_q2_retry_tests.js`: **12/12 PASS (`R1–R12`)** covering ChatGPT's exact `R8` & `R9` wrong-project repros, `R10` ambiguous 502 + delayed reconciliation + two identically named booths + viewer-only retry, `R11` nested `data` ID mismatch rejection, and `R12` minimal-subset extract resilience + real `db.js` same-name binding.
   - Local full neural `removePeople=true` E2E (`REPLICATE_API_TOKEN=""`, cached Apache-2.0 / BSD-3-Clause ONNX weights: `maskrcnn`, `mobilesam`, `lama`, `realesrgan`, `depth_anything_v2_small`, 127.8s within 210s timeout) on synthetic fixture (`Nova Precision Robotics`): `provider: LOCAL_ONNX`, `removedCount: 10`, `finalMasterResidualCheck.passed: true` (`confirmedResidualCount: 0`, `preservedMediaHitCount: 1`), `DEPTH_ANYTHING_V2_SMALL` (`3D AI · LVL`), honest `3840×2095 · 4K CLEANED MASTER` label, held live mouse drag `yaw=-4.78°`.

## Pending / `NOT_RUN`
- Remote live-host smoke test & remote live-host full `removePeople=true` run (`NOT_RUN` — pending ChatGPT review & Owner cost authorization for a separate temporary isolated candidate service).
- Physical mobile hardware (Android Chrome / iOS Safari) UAT (`NOT_RUN`).
- Native Android / iOS apps (`NOT_RUN` — no native source in repository).
- Existing Preview (`b7b1aaa2`), `v-show-landing-preview` (`2845d6d7`), and Production (`ab7c13f6`) strictly untouched.
