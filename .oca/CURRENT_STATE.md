# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798179400

## Current Gate & SHA Lineage
- Phase: Round 123 V7 Asset Ownership Provenance Closure (Submitted for ChatGPT Gate Review)
- Gate: **HOLD** (Directive `#8057588930` `ROUND123-VIEWER-REPAIR-V7` submitted; awaiting ChatGPT audit verdict; do not self-accept)
- Audit Authority Cursor: `8057588930`
- Starting HEAD (pre-V4): `b47ac0352e0cec894c1d5fd54ff61cde37ff774f`
- Prior V6 Code SHA: `0c02e2a71436ed8e79cfe9bfac25714af54a3736`
- Prior V6 Evidence SHA: `b8fbf289fe7a3337e6a4382da1a828daf7949f60`
- V7 Code & Deployed Preview SHA (`3d2r-dark-minimal-flow-preview`, deployment `f968106d-9518-4c7e-8515-d399ec4a111d` `[SUCCESS]`): `64cb44784fefdf1c8893b6d9c1e4824edc570c93`
- Live Preview `/api/build-info` Verified SHA: `64cb44784fefdf1c8893b6d9c1e4824edc570c93` (`Python 3.13.7`, `OpenCV 4.12.0`)
- V7 Evidence Commit SHA: Recorded in Issue #4 V7 Receipt (commit directly above `64cb44784fefdf1c8893b6d9c1e4824edc570c93`; contains ONLY live Preview `c12_3_p0_evidence/*` artifacts and `.oca/*` docs; zero runtime code diff from deployed Preview SHA)
- Deployed Production SHA (`v-show-commercial-v1`, PROTECTED/FROZEN): `ab7c13f62aee54ab6f55dd4ffae08857db695949`

## Verified Rollback Anchor (Independently Confirmed)
- Ref: `refs/tags/restore/round123-p0-baseline-20261005`
- Annotated Tag Object SHA: `84f41b87d3b9e635406289dedc15b25e1dd3fc03`
- Verified Target Commit SHA: `4181d1464221b9ed63d7de6450a97bb98ab814b0`

## Directive #8057588930 (V7 Asset Ownership Closure Only) Summary (Awaiting ChatGPT Gate)
1. **Immutable Server-Issued Asset Provenance as Sole Authority**:
   - Hardened `db.registerUploadAsset` (`db.js:L13996`): mints canonical `assetId` and strictly prevents ownership reassignment across projects/accounts or retroactive promotion to `isPublicDemo` (`409 ASSET_OWNERSHIP_IMMUTABLE`, `403 INVALID_DEMO_ASSET_ASSIGNMENT`).
   - Replaced writable-URL scanning in `resolveUploadAssetOwnershipAndPolicy` (`server/index.js:L1028-1188`) with `getAuthoritativeUploadProvenance`: immutable `db.uploadAssets` ledger is sole authority (narrow pre-V7 fallback restricted to unambiguous server-minted `spatialCandidates`/`panoramaJobs` only; unregistered legacy files fail closed).
   - Writable metadata (viewpoints, products, project `photoUrl`, tours, demo metadata) NEVER establishes ownership or expands `/uploads/*` read permissions. Public access allowed ONLY for assets genuinely minted for `prj-free-b0c6f3ea` (`isPublicDemo: true`) or affirmatively published by their actual authoritative owner project (immediately revoked on `unpublishBooth`).
2. **Mutation Reference Validation & Immutable Viewpoint/Tour Identity**:
   - Added shared `assertReferencedUploadAssetOwnedByProject` (`server/index.js:L1094`) enforced across `POST/PUT /api/projects/:id/tour/viewpoints*`, `POST/PUT /api/projects/:id/products*`, `POST /api/free-funnel/projects/:id/pinpoints`, `POST /api/projects/:id/upgrade-experience`, and `POST /api/free-funnel/generate` (rejects foreign, revoked, or unregistered `/uploads/*` refs with `403` before DB mutation).
   - Enforced immutable viewpoint `id`/`tourId`/`projectId` and explicit mutable-field allowlisting in `db.updateViewpoint` (`db.js:L14529`), `db.createViewpoint` (`db.js:L14469`, `409` on colliding `id`), and `db.updateTour` (`db.js:L14438`).
   - Registered server-created uploads in `db.registerUploadAsset` across panorama, logo, media, product, pinpoint, and free-funnel upload endpoints.
3. **Verification & Full Regression (True Unmasked Exit Codes)**:
   - Canonical Sync **8/3/3/3** (zero diff on `client/index.html` & `portal.html`), Round 122 Fixture Verify **3/3**, **V7 Asset Ownership Suite 4/4**, V6 Security **4/4**, V5 Security **7/7**, Round 123 **4/4**, Round 122 **13/13**, Round 121 **6/6**, Round 119 **7/7**, Python Panorama **18/18**, Live Deployed Preview V7 CDP E2E **100% PASS** (36 live negative checks including `foreignViewpointAssetRefStatus: 403` & `foreignPrivateAssetAfterRefStatus: 403`, real `/portal` UI sign-in, private texture `HttpOnly` cookie decode & full-reload reopen).

## Protected Scope (Freeze Rules)
- Production (`v-show-commercial-v1`, `ab7c13f62aee54ab6f55dd4ffae08857db695949`), `master`, PR #5, remote rollback tag, P2R13, and Round 101 Stage 2 frozen track remain untouched.
- Existing Capture/Yaw/BRIEF/Levelness pipeline (`handleOrientation`, `VisualLoopDetector`, `extractCandidateFrame`, `evaluateClosure`, `levelStatus`) strictly untouched. Zero Owner task until security gate closes.
