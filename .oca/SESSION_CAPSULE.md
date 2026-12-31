# OCA SESSION CAPSULE

PROTOCOL: OCA-DEV-1.4
PROJECT_ID: goodkie/v-show:issue4
PROJECT_NAME: 3D2 Panorama Fast Track
WORKSPACE_ROOT: E:\vivpr\show\v-show-stage2-fast-track
AUTHORITY_SOURCE: https://github.com/goodkie/v-show/issues/4
ACTIVE_BRANCH: fix/panorama-capture-rotation-repair-round119
REVIEW_PR_BRANCH: fix/issue4-round125-live-drag-fresh-otp
STATE_REV: 1798680100
AUTHORITY_CURSOR: 8246161818
LAST_ACCEPTED_GATE: ROUND125_LOCAL_OTP_HANDOFF_PUBLISHED (Preserved live running 7a950e81 Owner UAT server/Chrome/photo/REC session without restart; opened live foreground Sandbox OTP Helper window on Owner PC for expired-code resend & manual entry; separated challengeIssued from live provider emailDispatched in server/mailer.js and server/index.js; blocked local-only sandbox routes on hosted/production services via isLocalLoopbackSandboxAllowed; updated initial & resend client UI in index.html with explicit LOCAL SANDBOX VERIFICATION notice when emailDispatched:false while keeping diagnostics free of OTP/links/PII; verified O1-O5 5/5 + R1-R12 12/12 + drag_and_otp + D1-D4 + C1-C3 + T1-T6; pushed ONLY to non-deploying PR #32; existing previews and Production strictly untouched)
STARTING_HEAD: 7a950e81438710fb90e7c5f6954ff7007cd39ea3
PR32_BASE_SHA: 8a5bff090ac29e9cca4288d5b1dd97a0957af31f
DEPLOYED_PREVIEW_SHA: b7b1aaa262fe514e2d0fbce9d284368d969bac82
DEPLOYED_PREVIEW_DEPLOYMENT_ID: 842f6af7-17f4-4f93-9f68-ec8121dc88eb
DEPLOYED_PRODUCTION_SHA: ab7c13f62aee54ab6f55dd4ffae08857db695949
DEPLOYED_PRODUCTION_DEPLOYMENT_ID: 9279f94d-248a-4d2c-9adb-3d3a9ae13ed8
ROLLBACK_ANCHOR_REF: refs/tags/restore/round123-p0-baseline-20261005
ROLLBACK_ANCHOR_TAG_SHA: 84f41b87d3b9e635406289dedc15b25e1dd3fc03
ROLLBACK_ANCHOR_COMMIT_SHA: 4181d1464221b9ed63d7de6450a97bb98ab814b0
NEXT_ACTION: Await Owner local UAT completion on running 7a950e81 session and ChatGPT review of PR #32 (ROUND125-LOCAL-OTP); next code task is Image Quality Review crops + upscaled-vs-native-4K label fix from #8240053504.
BLOCKERS: IMAGE_QUALITY_CROPS_REVIEW_OPEN; REMOTE_HOST_SMOKE_NOT_RUN; PHYSICAL_MOBILE_NOT_RUN; NATIVE_APPS_NOT_IN_REPO; CANDIDATE_HOSTING_COST_AUTH_PENDING
OWNER_ACTION: CLICK_RESEND_CODE_IN_CHROME_AND_ENTER_NEW_6DIGIT_CODE_FROM_FOREGROUND_SANDBOX_HELPER
RUNTIME_TARGET: Local Loopback Owner UAT (http://127.0.0.1:9350/ running 7a950e81 untouched); Existing Preview (b7b1aaa2) & Production (ab7c13f6) strictly untouched
EVIDENCE_REF: test/run_round125_local_otp_delivery_tests.js
