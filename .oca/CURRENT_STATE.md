# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798520000

## Current Gate & SHA Lineage
- Phase: **Round 124 — P0 Fresh Central Photo Black Viewer Fix + Pre-Release TEST DIAGNOSTICS CENTER (`ROUND124_RECEIPT_SUBMITTED_AWAITING_CHATGPT_APPROVAL`)** (`#8101171375`)
- Prior Accepted Gate: Round 123 V4 Visual Closure PASS (`#8094862618`)
- Round 124 Automated Tests: **`84/84 PASS`, `0 FAIL`** (incl. `6/6` new Round 124 tests `T1`–`T6`, Node V5–V7/R119–R123 suites, `18/18` canonical Python pytest, `5/5` `app_build` Python pytest, `3/3` fixture verification)
- Production Release Gate: **HOLD — FROZEN** (`v-show-commercial-v1` strictly frozen at `ab7c13f62aee54ab6f55dd4ffae08857db695949`; diagnostics endpoint `404` & zero recorder code)
- Audit Authority Cursor: `8101171375`
- Starting HEAD (pre-R124, V4 Candidate): `940effa74cfc599bd5abd90c3c732b633f974c38` (Deployment `119bba53-7adc-42ab-9e58-6c2048fe64d4`)
- Prior V7 Code SHA (Rollback-Ready): `64cb44784fefdf1c8893b6d9c1e4824edc570c93` (Deployment `f968106d-9518-4c7e-8515-d399ec4a111d`)
- Prior V2 Code SHA: `54184daa20477d73d12cb551cdcbbef3994b7c51` (Deployment `5d2363d7-aa7e-4ae2-af6b-52230ddd19ff`)
- Prior V3 Code SHA: `26dbd4fd1f62503389edd25be1329e0f8aaeae45` (Deployment `c8c47c7b-ddd9-4c61-9e5d-59c7ebe2c954`, Evidence `84d940a2c1fb537732bd50d334c67bc707fcb9a1`)
- V4 Evidence Commit SHA: `99ad5e5b2c99301706403dbae38896754aa3c07f`
- Round 124 Code SHA (`3d2r-dark-minimal-flow-preview`, deployment `b33cd921-28ee-483d-b670-319bd8b0d098` `[SUCCESS]`): **`6678dbaa2131c178b140e3cec8f0ca588cdcd0f1`**
- Frozen Production SHA (`v-show-commercial-v1`, deployment `9279f94d-248a-4d2c-9adb-3d3a9ae13ed8` `[SUCCESS]`, PROTECTED/FROZEN): **`ab7c13f62aee54ab6f55dd4ffae08857db695949`**

## Verified Rollback Anchor (Local + Remote)
- Ref: `refs/tags/restore/round123-p0-baseline-20261005`
- Annotated Tag Object SHA: `84f41b87d3b9e635406289dedc15b25e1dd3fc03`
- Verified Target Commit SHA: `4181d1464221b9ed63d7de6450a97bb98ab814b0`

## Round 124 Root Causes (Reproduced Live Before Fix on `940effa7`)
1. `POST /api/free-funnel/preview` called `db.findOrCreateAccountByEmail(emailForAcc, { businessName })` **without `verifiedEmailProof: true`**, leaving `account.emailVerified=false`. V7 `verifyEditAccess()` denied the new owner's own freshly created images (`GET /uploads/booth_free_master_*_{2k,4k,master}.jpg -> 403`).
2. `autoPromoteVerifiedBooth()` (fresh OTP verify with upfront photo) never created/verified an account, never issued `vshow_session`, never called `registerUploadAsset()`, and never ran auto-mastering -> `GET /uploads/capture-*.jpg -> 401`.
3. `executeBoothGeneration()` / `renderStudioBooth()` did not await `checkViewerAuth()`, declared `READY` from a timer before verifying first frame, did not engage `rectilinear-wide-mode` early, and silently swallowed texture load failures -> pitch-black canvas (`nonBlackRatio=0`) with `"Sign In"` navbar & legacy 360° controls.
4. Additional security hardening: closed client/server dev verification bypasses (`validateCryptographicVerificationToken` HMAC + `timingSafeEqual`), added per-tab `pollSecret` on `emailVerifications`, and gated `/api/free-funnel/email/latest-link` to non-production/sandbox.

## Round 124 Deliverables & Live Preview Verification (`6678dbaa2131c178b140e3cec8f0ca588cdcd0f1`)
- **Unified Server Finalization (`server/index.js`, `server/db.js`)**: `finalizeFreeFunnelBoothForVerifiedEmail()` + `inspectUploadFileOnDisk()` shared by `POST /api/free-funnel/preview` & `autoPromoteVerifiedBooth()`; sets `emailVerified: true` strictly on cryptographic proof, issues `HttpOnly` `SameSite=Lax` `vshow_session`, registers original + derived assets in V7 ledger, runs FREE BOOTH auto-mastering (`0` tokens), returns `assetReadiness`.
- **Client Verified First-Frame & Recovery (`client/index.html`, `client/portal.html`)**: `completeBoothTransitionAndVerifyFirstFrame()` awaits `checkViewerAuth()`, sets `LOADING` state, engages `rectilinear-wide-mode` immediately for single-photo booths, explicit `fetch` with `15s` timeout & single `401/403` auth-refresh retry, MIME/byte/dimension checks, oversize GPU downscale to `maxTextureSize`, non-black canvas verification, labeled `2D Safe View · WebGL Fallback`, actionable recovery overlay (`Retry` / `Sign In`), variant-switch preservation, and stale async `loadToken` guard.
- **Pre-Release TEST DIAGNOSTICS CENTER (`server/test_diagnostics.js`, `server/test_diagnostics_client.js`, schema `vshow.testdiag.v1`)**:
  - Enabled **ONLY** on isolated Preview (`TEST_DIAGNOSTICS_ENABLED=true`, `TEST_DIAGNOSTICS_ENVIRONMENT=ISOLATED_PREVIEW`, 7-day retention).
  - Fail-closed `404` on Production (`/api/test-diag/config` -> `404`; `/test-diagnostics.js` -> legacy SPA HTML, zero recorder code).
  - Out-of-band enroll code, signed session token, IndexedDB offline buffer + retry/backoff + dedup, `X-Request-Id` server correlation, strict key allowlist + regex redaction (zero secrets/PII/tokens/images), Export JSON, Copy Error Report, Report to ChatGPT / Issue #4 (`PREVIEW_ONLY`), and Delete Logs & End Test (`404` post-delete).
- **Native Shared Contract**: `virtual-tradeshow-commercial-v1/app_build/docs/TEST_DIAGNOSTICS_NATIVE_CONTRACT.md` (zero native Android/iOS source files exist in repository).

## Platform Verification Matrix (Honest Status)
| Platform | Status | Notes |
| --- | --- | --- |
| Desktop Web (`1440x900`, Headless Chrome, SwiftShader WebGL) | **PASS** (emulated browser; real Owner desktop re-test pending) | `prj-free-6e00811b` (`4000x2250`, `0` tokens, `COMPLETED_CLEAN`, `18` removed), `nonBlackRatio=0.9969`, V7 `401/403/200`, failure matrix (`403` overlay, corrupt->original `0.9907`, `TIMEOUT` overlay, `2D Safe View` fallback, GPU downscale `1024px`), offline queue (`3->SYNCED`), `77` events (`0` dropped), `report PREVIEW_ONLY`, `DELETE -> 404` |
| Mobile Web — Android Chrome (`844x390`) | **PASS (EMULATED ONLY — real device pending)** | `nonBlackRatio=0.9985`, zero pitch-black, clean compact pins `1/2/3`, `Hide Pins` + `Landscape` visible |
| Mobile Web — iPhone Safari (`844x390`) | **PASS (EMULATED ONLY — real device pending)** | `nonBlackRatio=0.9985`, zero pitch-black, clean compact pins `1/2/3`, `Hide Pins` + `Landscape` visible |
| Android Native Test App | **NOT_RUN — NO NATIVE APP SOURCE IN REPOSITORY** | Shared contract delivered (`docs/TEST_DIAGNOSTICS_NATIVE_CONTRACT.md`) |
| iOS Native Test App | **NOT_RUN — NO NATIVE APP SOURCE IN REPOSITORY** | Shared contract delivered (`docs/TEST_DIAGNOSTICS_NATIVE_CONTRACT.md`) |

## Honest Minor Observations Noted
1. Duplicate string in simulated 403 overlay: `"Asset fetch failed (HTTP 403) (HTTP 403)."`; `fbqStatusBadge` retained prior valid status during forced 403 switch.
2. `buildSha` in `r124_sample_sanitized_diag_export.json` redacted to `[REDACTED_HEX]` by generic `>=32 hex` secret regex (fail-closed/safe).
3. Slow initial load (`index.html` `5.19MB` raw / `3.15MB` gzip) caused `20s` stalled-frame monitor to truthfully log `BLACK_OR_STALLED_FRAME (#7)` before `FIRST_FRAME (#9)` rendered `nonBlackRatio=0.994`.
4. Mobile emulated screenshots show `RETRYING (1 queued)` because the verification script deleted the test diagnostics session in step 4f before capturing mobile screenshots.

## Protected Scope (Freeze Rules)
- Production (`v-show-commercial-v1`, `ab7c13f62aee54ab6f55dd4ffae08857db695949`), `master`, PR #5, remote rollback tag, P2R13, Round 101 Stage 2 frozen track, Mobile Clean Full-View UI, V5–V7 security, and 360° Capture/Yaw/BRIEF/Levelness strictly untouched.
- Prior private Owner UAT booths preserved on Preview: LLST42 360° `prj-free-48bab271` (`3368x1087`) & DOBOT V4 `prj-free-de12e1a1` (`4096x3072`).
- Fresh Round 124 private booth `prj-free-6e00811b` credentials and Preview diagnostics enrollment code remain strictly in local private scratch (NEVER in GitHub).
