# CURRENT STATE

## Identity
- Protocol: OCA-DEV-1.4
- Project: goodkie/v-show:issue4
- Project Name: 3D2 Panorama Fast Track
- Workspace: E:\vivpr\show\v-show-stage2-fast-track
- Authority: https://github.com/goodkie/v-show/issues/4
- Branch: fix/panorama-capture-rotation-repair-round119
- State Rev: 1798169000

## Current Gate & SHA Lineage
- Phase: Round 123 Output Viewer Handoff, Containment, Auth & Trusted E2E Remediation v4 (Submitted for ChatGPT Gate Review)
- Gate: **HOLD** (Directive `#8052839848` `ROUND123-VIEWER-REPAIR-V4` submitted; awaiting ChatGPT audit verdict; do not self-accept)
- Audit Authority Cursor: `8052839848`
- Starting HEAD (pre-V4): `b47ac0352e0cec894c1d5fd54ff61cde37ff774f`
- Code & Deployed Preview SHA (`3d2r-dark-minimal-flow-preview`, deployment `8db56593-6ce7-48f5-ba88-0254bde68e5a` `[SUCCESS]`): `db9181dc463d7b97ea2a67c45340b585d5d74247`
- Live Preview `/api/build-info` Verified SHA: `db9181dc463d7b97ea2a67c45340b585d5d74247` (`Python 3.13.7`, `OpenCV 4.12.0`)
- Evidence Commit SHA: Recorded in Issue #4 V4 Receipt (commit directly above `db9181dc463d7b97ea2a67c45340b585d5d74247`; contains ONLY live Preview `c12_3_p0_evidence/*` artifacts and `.oca/*` docs; zero runtime code diff from deployed Preview SHA)
- Deployed Production SHA (`v-show-commercial-v1`, PROTECTED/FROZEN): `ab7c13f62aee54ab6f55dd4ffae08857db695949`

## Verified Rollback Anchor (Independently Confirmed)
- Ref: `refs/tags/restore/round123-p0-baseline-20261005`
- Annotated Tag Object SHA: `84f41b87d3b9e635406289dedc15b25e1dd3fc03`
- Verified Target Commit SHA: `4181d1464221b9ed63d7de6450a97bb98ab814b0` (`2026-10-05T08:23:28Z`, `test(round122): add real Chrome browser export smoke check on Preview via CDP`)
- Documentary Correction: Prior V3 OCA docs erroneously recorded `4181d146c82302e1a3ad49d793836371ff8217bb` (invalid GitHub ref); corrected without modifying the existing remote tag.

## Directive #8052839848 Completion Summary (Awaiting ChatGPT Gate)
1. **Workspace Migration**: Complete (`E:\vivpr\show\v-show-stage2-fast-track`, standalone clone with zero alternates; old workspaces/backups under `E:\vivpr\ai\*` and existing media under `E:\vivpr\show` untouched).
2. **Rollback Anchor Verification**: Complete (`4181d1464221b9ed63d7de6450a97bb98ab814b0` verified locally & via GitHub API).
3. **Round 122 Fixture Recovery**: Complete (`scripts/restore_round122_fixtures.py` + versioned `scratch/test_frames/MANIFEST.json` `1.0.1-deterministic-repro`; clean-clone `--restore --verify` verified; Round 122 unmodified suite **13/13 PASS**).
4. **UI/Viewer/Pinch/Auth Remediation**: Complete (all 8 canonical `index.html` copies synced `SHA256=f3a7dc19905873bd...`, all 3 deploy `server/index.js` copies synced `SHA256=eda9cfdfbcf06f9a...`).
5. **Isolated Preview Deploy & Live V4 CDP E2E**: Complete (deployed `db9181dc463d7b97ea2a67c45340b585d5d74247` ONLY to `3d2r-dark-minimal-flow-preview`; all 6 live Preview V4 CDP E2E steps PASS; zero credentials in evidence; Production untouched at `ab7c13f6...`).
6. **Full Regression Suite**: Complete — Round 123 **4/4**, Round 122 **13/13**, Round 121 **6/6**, Round 119 **7/7**, Python Panorama **18/18**, Live Preview V4 CDP E2E **6/6 (100%)**.

## Protected Scope (Freeze Rules)
- Production (`v-show-commercial-v1`, `ab7c13f6`), `master`, PR #5, P2R13, and Round 101 Stage 2 frozen track remain untouched.
- Existing Capture/Yaw/BRIEF/Levelness pipeline (`handleOrientation`, `VisualLoopDetector`, `extractCandidateFrame`, `evaluateClosure`, `levelStatus`) strictly untouched. Owner Capture PASS & Preview Display PASS preserved; zero Owner recapture requested.
