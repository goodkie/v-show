# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- Review Candidate Branch (PR #32, non-deploying): fix/issue4-round125-live-drag-fresh-otp
- State Rev: 1798680100

## Current Gate & SHA Lineage
- Phase: **Round 125-LOCAL-OTP — Owner Local UAT Unblocked (Live Foreground Sandbox OTP Helper Preserving Running 7a950e81 Server/Chrome) + Honest Sandbox vs Live Email Delivery Truth Pushed on Non-Deploying PR #32 (`ROUND125_LOCAL_OTP_HANDOFF_PUBLISHED`)**
- Running Owner Local UAT Process (PRESERVED UNRESTARTED): `127.0.0.1:9350` loopback-only at `7a950e81438710fb90e7c5f6954ff7007cd39ea3` (`PID 15676`), enrolled Desktop Chrome (`PID 21072`, `REC · SYNCED`), foreground local Sandbox OTP Helper (`PID 25368`).
- Review Candidate Remote Branch (`PR #32`, `fix/issue4-round125-live-drag-fresh-otp`, non-deploying): fast-forward lineage `cd5209e1` -> `8a5bff09` -> `e0ea8007` -> `e82ccfc7` -> `de960c33` -> `7a950e81` -> latest commit (strictly non-deploying)
- Live Isolated Preview SHA (`3d2r-dark-minimal-flow-preview`, deployment `842f6af7-17f4-4f93-9f68-ec8121dc88eb` `[SUCCESS]`, PRESERVED / UNCHANGED): **`b7b1aaa262fe514e2d0fbce9d284368d969bac82`**
- Frozen Production SHA (`v-show-commercial-v1`, deployment `9279f94d-248a-4d2c-9adb-3d3a9ae13ed8` `[SUCCESS]`, PROTECTED / FROZEN): **`ab7c13f62aee54ab6f55dd4ffae08857db695949`**
- Audit Authority Cursor: `8246161818`

## Round 125-LOCAL-OTP Fixes (`#8246161818`)
1. **Immediate Owner PC Unblock (Zero Restart / Zero Session Loss)**:
   - Preserved running `127.0.0.1:9350` server, enrolled Desktop Chrome tab, uploaded photo, and active diagnostics session without restarting or changing email provider.
   - Launched live auto-refreshing foreground local Sandbox OTP Helper window on Owner PC showing expiry status, one-click `RESEND CODE` guidance, and automatic display of the new 6-digit code for manual entry (zero auto-verification; zero secrets/codes/emails posted to GitHub).
2. **PR #32 Follow-Up — Honest Sandbox vs Live Provider Acceptance (`server/mailer.js`, `server/index.js`, `client/index.html`, all mirrors synced)**:
   - Separated challenge issuance (`challengeIssued: true`) from live provider acceptance (`emailDispatched: true` ONLY on `RESEND`/`SENDGRID` `PROVIDER_ACCEPTED`; strictly `emailDispatched: false, deliveryMode: 'LOCAL_SANDBOX', deliveryStatus: 'LOCAL_SANDBOX_ONLY', sandboxOnly: true` for `DEV_SANDBOX`).
   - Removed silent non-production fallback swallowing on provider rejection (configured provider failures now return `503 EMAIL_DELIVERY_REJECTED` cleanly); local sandbox magic links use local loopback base instead of Production domain.
   - Hardened `isLocalLoopbackSandboxAllowed(req)` so `/api/free-funnel/email/latest-link` and sandbox mode fail closed (`404` / `503`) on ANY hosted environment (`RAILWAY_*`, `VERCEL`, `RENDER`, `FLY_APP_NAME`), non-loopback `Host` header, or `NODE_ENV=production` even if `DEV_SANDBOX_ALLOW=1` is set.
   - Updated `#inline-verify-panel` initial & resend UI (`LOCAL SANDBOX VERIFICATION`, explicit `#otp-sandbox-notice` banner stating no external email was sent with safe local lookup instructions vs `CHECK YOUR EMAIL` when live provider accepts).
   - Diagnostics `OTP_DISPATCH_RESULT` logs only safe non-sensitive enums/booleans (zero OTP, links, email, or `pollSecret`).
   - Added deterministic suite `test/run_round125_local_otp_delivery_tests.js` (**5/5 PASS**: `O1–O5`) alongside `R1–R12` (12/12), `drag_and_otp`, `D1–D4`, `C1–C3`, `T1–T6`.

## Pending / `NOT_RUN`
- Owner local UAT completion on running `7a950e81` session (`127.0.0.1:9350`).
- Open Image Quality Review from `#8240053504` (same-coordinate native-resolution original/mask/cleaned crops with pins hidden + upscaled vs native-4K resolution label fix).
- Remote live-host smoke test & separate temporary Railway candidate service (pending Owner cost authorization).
- Physical mobile hardware (Android Chrome / iOS Safari) & native Android/iOS apps (`NOT_RUN`).
