# OCA SESSION CAPSULE

PROTOCOL: OCA-DEV-1.4
PROJECT_ID: goodkie/v-show:issue4
PROJECT_NAME: 3D2 Panorama Fast Track
WORKSPACE_ROOT: E:\vivpr\show\v-show-stage2-fast-track
AUTHORITY_SOURCE: https://github.com/goodkie/v-show/issues/4
ACTIVE_BRANCH: fix/panorama-capture-rotation-repair-round119
REVIEW_PR_BRANCH: fix/issue4-round125-live-drag-fresh-otp
STATE_REV: 1798678100
AUTHORITY_CURSOR: 8239187127
LAST_ACCEPTED_GATE: ROUND125_Q2_IDENTITY_PUBLISHED_AWAITING_CHATGPT_REVIEW (Removed name-only automatic recovery; added authenticated challenge/operation-to-project binding and server idempotent replay in db.js/server/index.js/client/index.html across all mirrors; enforced strict top-level and nested-data project ID validation before viewer mutation; converted 409 conflicts to explicit duplicate/open-existing choice bound to existingProjectId; treated unproved 5xx/timeouts as AMBIGUOUS_PENDING with visible Check Creation Status without blind re-POST; verified R1-R12 12/12 + drag_and_otp + D1-D4 + C1-C3 + T1-T6 + live HTTP idempotency + local full neural removePeople=true with cached open-weight ONNX models at $0 + all 3 Chrome E2E suites; pushed ONLY to non-deploying PR #32 head; existing previews and Production strictly untouched)
STARTING_HEAD: de960c33b1c8566237195407280e1d2ed58bdab0
PR32_BASE_SHA: 8a5bff090ac29e9cca4288d5b1dd97a0957af31f
DEPLOYED_PREVIEW_SHA: b7b1aaa262fe514e2d0fbce9d284368d969bac82
DEPLOYED_PREVIEW_DEPLOYMENT_ID: 842f6af7-17f4-4f93-9f68-ec8121dc88eb
DEPLOYED_PRODUCTION_SHA: ab7c13f62aee54ab6f55dd4ffae08857db695949
DEPLOYED_PRODUCTION_DEPLOYMENT_ID: 9279f94d-248a-4d2c-9adb-3d3a9ae13ed8
ROLLBACK_ANCHOR_REF: refs/tags/restore/round123-p0-baseline-20261005
ROLLBACK_ANCHOR_TAG_SHA: 84f41b87d3b9e635406289dedc15b25e1dd3fc03
ROLLBACK_ANCHOR_COMMIT_SHA: 4181d1464221b9ed63d7de6450a97bb98ab814b0
NEXT_ACTION: Await ChatGPT review of PR #32 (ROUND125-Q2-IDENTITY) and Owner cost authorization for a separate temporary isolated candidate service. Do NOT modify existing Preview, landing preview, or Production.
BLOCKERS: REMOTE_HOST_SMOKE_NOT_RUN; PHYSICAL_MOBILE_NOT_RUN; NATIVE_APPS_NOT_IN_REPO; CANDIDATE_HOSTING_COST_AUTH_PENDING
OWNER_ACTION: REVIEW_CHATGPT_GATE_AND_AUTHORIZE_TEMP_CANDIDATE_COST_WHEN_READY
RUNTIME_TARGET: Isolated Preview (https://3d2r-dark-minimal-flow-preview-production.up.railway.app — preserved unchanged at b7b1aaa2)
EVIDENCE_REF: virtual-tradeshow-commercial-v1/production_artifacts/round125_q2_p0_evidence/r125_q2_identity_and_remove_people_evidence.json
