# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798177400

## Current Gate & SHA Lineage
- Phase: Round 123 V6 Final Security Boundary Closure (Findings A–D — Submitted for ChatGPT Gate Review)
- Gate: **HOLD** (Directive `#8056684162` `ROUND123-VIEWER-REPAIR-V6` submitted; awaiting ChatGPT audit verdict; do not self-accept)
- Audit Authority Cursor: `8056684162`
- Starting HEAD (pre-V4): `b47ac0352e0cec894c1d5fd54ff61cde37ff774f`
- Prior V5 Code SHA: `f45d60512d6d1502d5a7b60a0767b33dd21fdc58`
- Prior V5 Evidence SHA: `ff9999af26b228aa09b9c125f1ed84bfc6ba31e8`
- V6 Code & Deployed Preview SHA (`3d2r-dark-minimal-flow-preview`, deployment `5f90a799-8ad2-41d9-a85c-a60d8f123e05` `[SUCCESS]`): `0c02e2a71436ed8e79cfe9bfac25714af54a3736`
- Live Preview `/api/build-info` Verified SHA: `0c02e2a71436ed8e79cfe9bfac25714af54a3736` (`Python 3.13.7`, `OpenCV 4.12.0`)
- V6 Evidence Commit SHA: Recorded in Issue #4 V6 Receipt (commit directly above `0c02e2a71436ed8e79cfe9bfac25714af54a3736`; contains ONLY live Preview `c12_3_p0_evidence/*` artifacts, `.oca/*` docs, and test-only CDP runner fix; zero runtime code diff from deployed Preview SHA)
- Deployed Production SHA (`v-show-commercial-v1`, PROTECTED/FROZEN): `ab7c13f62aee54ab6f55dd4ffae08857db695949`

## Verified Rollback Anchor (Independently Confirmed)
- Ref: `refs/tags/restore/round123-p0-baseline-20261005`
- Annotated Tag Object SHA: `84f41b87d3b9e635406289dedc15b25e1dd3fc03`
- Verified Target Commit SHA: `4181d1464221b9ed63d7de6450a97bb98ab814b0`

## Directive #8056684162 (V6 Final Security Boundary Closure A–D) Summary (Awaiting ChatGPT Gate)
1. **Finding A — Resource ID Validation & Canonical Path/Symlink Containment**:
   - Added shared helpers `assertSafeResourceId`, `assertNoSymlinkInChain`, `resolveContainedChildPath`, `resolveContainedSessionFile`, `writeFileSafelyNoSymlink` (`server/index.js:L190-325`) and hardened `getGuidedCaptureStoragePaths`.
   - Enforced upfront ID validation, canonical containment, and symlink rejection (`lstatSync` + `O_NOFOLLOW`) across `candidate-frame`, `finalize-capture`, `keyframes` (atomic upfront validation before disk I/O), `panorama/start` (removed arbitrary client `f.file`, validated manifest/keyframes/candidatePool inside owned session), and QA `candidate-file`.
2. **Finding B — Legacy Account Claim Hardening**:
   - Hardened `POST /api/free-funnel/projects/:id/claim-account` (`server/index.js:L4040`) and `db.claimFreePreviewProject` + `db.issueFreePreviewClaimProof` (`server/db.js:L7033-7210`).
   - Requires verified authenticated customer identity (`401`/`403`) + project ownership or single-use server-bound SHA-256 claim proof (`403`), blocks foreign/already-claimed/demo projects (`403`/`409`), blocks arbitrary org relinking (`403`), consumes single-use proof atomically, and returns restricted sanitized fields only while preserving OTP and portal login.
3. **Finding C — Private Asset Byte-Level Isolation, Allowlisted Static Root & Explicit Public-Field Allowlist**:
   - Replaced unguarded `/uploads` static mount with policy-enforcing `serveGuardedUploadAsset` (`server/index.js:L1026-1190`): private/draft/unpublished/revoked/unclassified uploads fail closed (`401` unauth, `403` foreign, `Cache-Control: private, no-store`, `Cross-Origin-Resource-Policy: same-origin`), while authorized owners authenticate seamlessly via `Authorization: Bearer` or `HttpOnly; SameSite=Lax` `vshow_session` cookie (with same-origin `img.crossOrigin` omitted in `client/index.html`) and intentionally published / public demo (`prj-free-b0c6f3ea`) assets remain readable.
   - `unpublishBooth` (`db.js:L10689`) clears `isPublished = false` so unpublishing immediately revokes byte-level and API public access.
   - Removed broad `express.static('..')` static root and replaced with allowlisted `CLIENT_STATIC_ROOT` (`server/index.js:L1531`) + contained `/assets` + QA-gated `/api/debug/*` & `/api/internal/soi-forensics` + SPA catch-all 404 for `/server/*`, `/data/*`, and non-HTML file extensions.
   - Replaced shallow denylist in `sanitizePublicProject` (`server/index.js:L7554`) with explicit public-field allowlisting.
4. **Finding D — Server-Authoritative Panorama Identity**:
   - Linked `candidate.jobId = jobId` on panorama save and hardened `POST /api/projects/:id/tour/apply` (`server/index.js:L12202`) to enforce strict mutual `job <-> candidate` ownership/association and resolve canonical `activePanoramaVersionId` + `activePanoramaAssetUrl` exclusively from server-owned records, failing closed (`400`/`403`/`404`/`409`) with zero persisted mutation on any spoof or mismatch.
5. **Verification & Full Regression (True Unmasked Exit Codes)**:
   - Canonical Sync **8/3/3/3**, Round 122 Fixture Verify **3/3**, V6 Security Boundary Suite **4/4**, V5 Security Suite **7/7**, Round 123 **4/4**, Round 122 **13/13**, Round 121 **6/6**, Round 119 **7/7**, Python Panorama **18/18**, Live Deployed Preview V6 CDP E2E **100% PASS** (34 negative live security checks + real `/portal` UI auth + private `/uploads` `401`/`403`/`200` + `HttpOnly` cookie decode + full-reload reopen + spoofed apply `409` rejection).

## Protected Scope (Freeze Rules)
- Production (`v-show-commercial-v1`, `ab7c13f62aee54ab6f55dd4ffae08857db695949`), `master`, PR #5, remote rollback tag, P2R13, and Round 101 Stage 2 frozen track remain untouched.
- Existing Capture/Yaw/BRIEF/Levelness pipeline (`handleOrientation`, `VisualLoopDetector`, `extractCandidateFrame`, `evaluateClosure`, `levelStatus`) strictly untouched. Zero Owner task until security gate closes.
