# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798600500

## Current Gate & SHA Lineage
- Phase: **Round 124 — P0 Targeted Closure Receipt Submitted (`ROUND124_TARGETED_CLOSURE_RECEIPT_SUBMITTED_AWAITING_CHATGPT_REGATE`)** (`#8175858424` + `#8206677242`)
- Deployed Isolated Preview SHA (`3d2r-dark-minimal-flow-preview`, deployment `6f93f309-93d4-4e6e-af2a-1c470d09af41` `[SUCCESS]`): **`88a6dc8dd4355493ee29300f7fab91bf8475ef1d`**
- Prior Round 124 Code SHA: `6678dbaa2131c178b140e3cec8f0ca588cdcd0f1` (deployment `b33cd921-28ee-483d-b670-319bd8b0d098`, evidence `8a674cb785db80c2be9f52f594b40a1bad461063`)
- Prior V4 Baseline SHA: `940effa74cfc599bd5abd90c3c732b633f974c38` (deployment `119bba53-7adc-42ab-9e58-6c2048fe64d4`)
- Frozen Production SHA (`v-show-commercial-v1`, deployment `9279f94d-248a-4d2c-9adb-3d3a9ae13ed8` `[SUCCESS]`, PROTECTED/FROZEN): **`ab7c13f62aee54ab6f55dd4ffae08857db695949`**
- Audit Authority Cursor: `8206677242`
- Automated Regression Suite: **`87/87 PASS`, `0 FAIL`** (incl. new `C1`–`C3` deterministic client race/UI tests + `T1`–`T6` Round 124 tests + Node V5–V7/R119–R123 + `18/18` canonical Python pytest + `5/5` `app_build` Python pytest + `3/3` fixtures)

## Verified Rollback Anchor (Local + Remote)
- Ref: `refs/tags/restore/round123-p0-baseline-20261005`
- Annotated Tag Object SHA: `84f41b87d3b9e635406289dedc15b25e1dd3fc03`
- Verified Target Commit SHA: `4181d1464221b9ed63d7de6450a97bb98ab814b0`

## Round 124 Targeted Closure Fixes (`88a6dc8dd4355493ee29300f7fab91bf8475ef1d`, 3 Mirrors Synced)
1. **Stale-Load Race Guards (`client/index.html`)**: Fixed `initPhotoImmersiveThree()` (stale `{ ok:false, stale:true }` propagation without touching shared banner/overlay/toast/diagnostics), `switchActiveBoothTexture()`, `showBoothViewerRecoveryOverlay()` retry/original handlers, and `completeBoothTransitionAndVerifyFirstFrame()`.
2. **Awaited & Rolled-Back Original ↔ Cleaned Switch (`client/index.html`)**: `toggleFreeBoothOriginalCleaned()` uses monotonic `__FREE_BOOTH_SWITCH_TOKEN__`, awaits actual `switchActiveBoothTexture` decode/upload/non-black verification BEFORE committing `activeProjectData`, badge, button & toast, and best-effort rolls back the server pointer on texture failure. UI binds strictly to actually displayed version (`resolveDisplayedBoothVersion` + `classifyBoothAssetUrl` + `shortUrlHash`).
3. **UI Consistency & Sub-Timing Observability (`client/index.html`, `server/test_diagnostics.js`)**:
   - Eliminated duplicate `(HTTP 403) (HTTP 403)` suffix via `formatBoothLoadErrorMessage()`.
   - `renderFreeBoothQualityBar()` separates generated-quality record from current display failure (`DISPLAY FAILED · Retry Image`, `ORIGINAL FALLBACK · Master Unavailable`).
   - Added exact sub-timings (`headersLatencyMs`, `blobReadMs`, `decodeMs`, `uploadRenderMs`) and distinct `HIGH_RES_UPGRADED` / `VERSION_SWITCH_VERIFIED` / `VERSION_SWITCH_FAILED` events.
   - Reduced anisotropy cap from `16` to `8` for software/mobile GPU friendliness.
4. **Deterministic Client Race & UI Tests (`test/run_round124_client_race_tests.js`)**: `C1` cross-project delayed A->B (both A success & A failure), `C2` same-project rapid Original<->Cleaned switches + failed-switch rollback, `C3` HTTP suffix & display-failure/fallback badge separation -> `3/3 PASS`.

## Live & Sandbox Verification Summary
- **Live Preview Same-Flow Clean Browser UI (`prj-free-5a2d3c30`, `tds_0bbca3829670b6f164`)**: Portal sign-in -> `/` real central `4000×2250` file input -> `Next` -> `16% DETECTING BYSTANDERS` (no premature READY) -> `FIRST_FRAME` (`61.8s`) -> `4K (3840×2160)` upgrade (`69.4s`, `nonBlackRatio=0.9965`) -> Original↔Cleaned no-reload switch (`meanAbsDiff=6.075/6.075`, visibly distinct bystanders removed/restored, exact toasts/badges).
- **Local Sandbox Fresh Guest 6-Digit OTP UI Flows (`88a6dc8`, zero auth bypass / zero Resend cost)**:
  - `F1` (`autoPromoteVerifiedBooth`): `4000×2250` attach -> `Next` -> real 6-box `.otp-digit` UI entry -> `#btn-verify-otp` -> `OWNER_EDITOR`, `My Booths`, `3840×2160 · 4K CLEANED MASTER`, `nonBlackRatio=0.9965`.
  - `F2` (OTP verified first -> `POST /api/free-funnel/preview`): `OWNER_EDITOR`, `My Booths`, `3840×2160 · 4K CLEANED MASTER`, `nonBlackRatio=0.9965` (`headersLatencyMs=122ms`, `blobReadMs=17ms`, `decodeMs=17ms`, `uploadRenderMs=1867ms`).
- **Live Preview Part 2 (Refresh Persistence, Failure Matrix & Diagnostics)**:
  - Real `401/403/404/200`, `?projectId=` refresh persistence (`ORIGINAL` persisted across reload), simulated all-403 UI (`DISPLAY FAILED` badge + NO duplicate suffix), corrupt->original fallback (`isOriginalFallback=true`), `TIMEOUT`, `2D Safe View` fallback, GPU downscale (`1024px`), offline->online `SYNCED`, Desktop `tds_8569483b6878369ea1` (`21 ev`, `DELETE->404`), Mobile Android Chrome EMULATED (`nonBlack=0.9983`, `REC · 5 ev · SYNCED`, `DELETE->404`), Mobile iPhone Safari EMULATED (`nonBlack=0.9983`, `REC · SYNCED (0 queued)`, `DELETE->404`).
- **Honest Non-Verified / Disclosures**:
  - Real physical Android Chrome / iOS Safari (WebKit) devices: **NOT_RUN** (emulated headless Chromium only).
  - Native Android / iOS Test Apps: **NOT_RUN — NO NATIVE APP SOURCE IN REPOSITORY**.
  - Preview uses ephemeral container disk (`volumeMounts: []`); uploaded test booths do not persist across Preview redeploys.
  - `ENV_SNAPSHOT.meta.buildSha` stays `[REDACTED_HEX]` via client fail-closed redactor (`summary.build.gitCommit` preserves `88a6dc8dd4355493ee29300f7fab91bf8475ef1d`).
  - Production (`v-show-commercial-v1`, `ab7c13f62aee54ab6f55dd4ffae08857db695949`) remains strictly frozen and fail-closed (`/api/test-diag/config` -> `404`, `/test-diagnostics.js` contains zero recorder code).
