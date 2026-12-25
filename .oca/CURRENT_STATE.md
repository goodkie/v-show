# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798174600

## Current Gate & SHA Lineage
- Phase: Round 123 V5 Security Closure, Auth Hardening, Ownership Isolation & Expanded E2E (Submitted for ChatGPT Gate Review)
- Gate: **HOLD** (Directive `#8055389535` `ROUND123-VIEWER-REPAIR-V5` submitted; awaiting ChatGPT audit verdict; do not self-accept)
- Audit Authority Cursor: `8055389535`
- Starting HEAD (pre-V4): `b47ac0352e0cec894c1d5fd54ff61cde37ff774f`
- Prior V4 Evidence SHA: `75baab32c41f122afee2b1be210b62928488bf5b`
- V5 Code & Deployed Preview SHA (`3d2r-dark-minimal-flow-preview`, deployment `658199e7-54ce-4bd5-976b-45813d31fe3e` `[SUCCESS]`): `f45d60512d6d1502d5a7b60a0767b33dd21fdc58`
- Live Preview `/api/build-info` Verified SHA: `f45d60512d6d1502d5a7b60a0767b33dd21fdc58` (`Python 3.13.7`, `OpenCV 4.12.0`)
- V5 Evidence Commit SHA: Recorded in Issue #4 V5 Receipt (commit directly above `f45d60512d6d1502d5a7b60a0767b33dd21fdc58`; contains ONLY live Preview `c12_3_p0_evidence/*` artifacts and `.oca/*` docs; zero runtime code diff from deployed Preview SHA)
- Deployed Production SHA (`v-show-commercial-v1`, PROTECTED/FROZEN): `ab7c13f62aee54ab6f55dd4ffae08857db695949`

## Verified Rollback Anchor (Independently Confirmed)
- Ref: `refs/tags/restore/round123-p0-baseline-20261005`
- Annotated Tag Object SHA: `84f41b87d3b9e635406289dedc15b25e1dd3fc03`
- Verified Target Commit SHA: `4181d1464221b9ed63d7de6450a97bb98ab814b0` (`2026-10-05T08:23:28Z`, `test(round122): add real Chrome browser export smoke check on Preview via CDP`)

## Directive #8055389535 (V5 Security Closure) Completion Summary (Awaiting ChatGPT Gate)
1. **Verified Email Ownership & Removal of All Auth/OTP/Dev Bypasses**:
   - Removed ALL hardcoded/universal OTP and dev bypasses (`'123456'`, `'internal_dev_pass'`, unauthenticated `isInternalQaEmail` auto-session in `/api/customer/auth/send-otp`, `dev_bypass_token`, `token.includes('internal'|'test')`).
   - Hardened `POST /api/customer/auth/register` & `db.enrollPasswordAccount` (requires verified OTP proof or matching authenticated verified owner session; blocks existing passwordless account takeover with `409`; blocks privileged email pre-registration/login with `403`; enforces atomic duplicate/concurrency guard; grants ordinary `FREE BOOTH` entitlement only).
   - Hardened `POST /api/customer/auth/verify-otp` with constant-time code comparison and 5-attempt lockout; kept official OTP/magic-link portal flow functional as primary default and added clean `/portal` email+password login UI (`#btnAuthModePassword`, `#formPasswordLogin`).
2. **Gated Isolated Preview QA Provisioning**:
   - Added `POST /api/internal-qa/preview-tenants/provision`: fail-closed `404` unless `PREVIEW_QA_PROVISIONING_ENABLED=true` and `PREVIEW_QA_PROVISION_SECRET` configured; constant-time `x-preview-qa-secret` enforcement (`403`); restricts strictly to synthetic `@vshow-qa.invalid` accounts with ordinary `FREE BOOTH` entitlement (`maxBooths: 1`, `publish` blocked `403`). Configured ONLY on isolated Preview service `7c449d16-6765-4006-81d5-d75b1b19ddab` (never Production).
3. **Fail-Closed Ownership & Session Binding Across All Routes**:
   - Enforced fail-closed project/account/session ownership on capture-pool read, legacy keyframes, candidate-frame, finalize-capture, panorama start/job/candidate/apply, draft tour read/write/viewpoints/connections/apply, wizard-state, free-funnel project read, capture-session create/verify, spatial start/jobs/candidates/apply/discard, and internal QA endpoints.
   - Bound `guided_capture/<sessionId>/session_owner.json` to `{ captureSessionId, projectId, accountId, isPublicDemo }`.
   - Separated intentionally published public tour/project reads (sanitized public fields only) from private draft/capture data (`401`/`403`) while preserving ONLY the isolated demo sandbox (`prj-free-b0c6f3ea`).
   - Removed legacy runtime writes into repo `production_artifacts/` directories.
4. **Canonical Runtime Sync**:
   - Synced and verified SHA-256 across 8× `index.html`, 3× `portal.html`, 3× `server/index.js`, and 3× `server/db.js`.
5. **Isolated Preview Deploy & Expanded Live V5 CDP E2E**:
   - Deployed `f45d60512d6d1502d5a7b60a0767b33dd21fdc58` ONLY to `3d2r-dark-minimal-flow-preview`.
   - Live Preview V5 CDP E2E verified **100% PASS**: public hardening & 24 negative 400/401/403 checks, real `/portal` browser UI sign-in (`seededLocalStorageUsed=false`), natural Step 7 auto-mount + trusted Step 7 `[Landscape]` button (`PREVIEW_STEP7`), natural Steps 7→12→View Live Booth, Official Portrait & Landscape strict containment (`466x262` at `y=75..337 <= 344`), trusted drag + true two-touch pinch (`FOV 55→30`), ordinary user-driven full-reload reopen (`/?projectId=<A>&ri=0`, `directRemountUsed=false`) restoring persisted server version, actionable load error + retry recovery, and real server-rejected generation error (`404 CAPTURE_SESSION_NOT_FOUND`) wizard UI. Zero credentials/tokens/secrets in published evidence.
6. **Full Regression Suite**:
   - Canonical Sync **8/3/3/3**, Round 122 Fixture Verify **3/3**, V5 Security Regression **7/7**, Round 123 Viewer Handoff **4/4**, Round 122 Closure **13/13**, Round 121 **6/6**, Round 119 **7/7**, Python Panorama **18/18**, Live Preview V5 CDP E2E **100% PASS**.

## Protected Scope (Freeze Rules)
- Production (`v-show-commercial-v1`, `ab7c13f62aee54ab6f55dd4ffae08857db695949`), `master`, PR #5, remote rollback tag, P2R13, and Round 101 Stage 2 frozen track remain untouched.
- Existing Capture/Yaw/BRIEF/Levelness pipeline (`handleOrientation`, `VisualLoopDetector`, `extractCandidateFrame`, `evaluateClosure`, `levelStatus`) strictly untouched. Zero Owner recapture requested.
