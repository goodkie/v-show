# OCA SESSION CAPSULE

PROTOCOL: OCA-DEV-1.4
PROJECT_ID: goodkie/v-show:issue4
PROJECT_NAME: 3D2 Panorama Fast Track
WORKSPACE_ROOT: E:\vivpr\show\v-show-stage2-fast-track
AUTHORITY_SOURCE: https://github.com/goodkie/v-show/issues/4
ACTIVE_BRANCH: fix/panorama-capture-rotation-repair-round119
STATE_REV: 1798603500
AUTHORITY_CURSOR: 8208244690
LAST_ACCEPTED_GATE: ROUND125_SINGLE_PHOTO_3D_DEPTH_AND_LEVELING_SUBMITTED_AWAITING_CHATGPT_REVIEW (Owner requested real 3D effect, max quality, horizon leveling & optimal 3D distance on single photos; implemented Apache-2.0 Depth-Anything-V2-Small ONNX @4472b736 + guided filter 1024px depth map, fixed vertical+horizontal horizon leveling sign bug (+4.2° -> +3.783° on live Preview / 0.0° residual locally), optimal 3D framing metadata, cinema-tuned Three.js ShaderMaterial 3D depth-parallax viewer with 3D-anchored pins & 3D ON/2D FLAT/Strength/Reset controls, V7 depth asset protection 401/200; deployed ONLY to isolated Preview b7b1aaa262fe514e2d0fbce9d284368d969bac82 / deployment 842f6af7-17f4-4f93-9f68-ec8121dc88eb; Production strictly FROZEN at ab7c13f62aee54ab6f55dd4ffae08857db695949)
STARTING_HEAD: feb7075ec2e4b21554084bb7686a79b96eac3acd
PRIOR_R124_CLOSURE_CODE_SHA: 88a6dc8dd4355493ee29300f7fab91bf8475ef1d
PRIOR_R124_CLOSURE_DEPLOYMENT_ID: 6f93f309-93d4-4e6e-af2a-1c470d09af41
PRIOR_R124_CLOSURE_EVIDENCE_SHA: feb7075ec2e4b21554084bb7686a79b96eac3acd
R125_CODE_SHA: b7b1aaa262fe514e2d0fbce9d284368d969bac82
DEPLOYED_PREVIEW_SHA: b7b1aaa262fe514e2d0fbce9d284368d969bac82
DEPLOYED_PREVIEW_DEPLOYMENT_ID: 842f6af7-17f4-4f93-9f68-ec8121dc88eb
DEPLOYED_PRODUCTION_SHA: ab7c13f62aee54ab6f55dd4ffae08857db695949
DEPLOYED_PRODUCTION_DEPLOYMENT_ID: 9279f94d-248a-4d2c-9adb-3d3a9ae13ed8
ROLLBACK_ANCHOR_REF: refs/tags/restore/round123-p0-baseline-20261005
ROLLBACK_ANCHOR_TAG_SHA: 84f41b87d3b9e635406289dedc15b25e1dd3fc03
ROLLBACK_ANCHOR_COMMIT_SHA: 4181d1464221b9ed63d7de6450a97bb98ab814b0
NEXT_ACTION: Wait for ChatGPT Round 125 review & Owner visual/physical UAT feedback on isolated Preview b7b1aaa262fe514e2d0fbce9d284368d969bac82 (deployment 842f6af7-17f4-4f93-9f68-ec8121dc88eb). Separate follow-up noted for occluded-logo bystander inpainting edge quality. Do NOT touch Production.
BLOCKERS: NATIVE_APPS_NOT_IN_REPO; REAL_MOBILE_DEVICE_PENDING; PREVIEW_EPHEMERAL_DISK
OWNER_ACTION: OWNER_UAT_READY_ON_PREVIEW (test single-photo 3D Depth-Parallax & horizon leveling on isolated Preview; private credentials/diag enroll code stored strictly in local scratch, zero secrets in GitHub)
RUNTIME_TARGET: Isolated Preview (https://3d2r-dark-minimal-flow-preview-production.up.railway.app)
EVIDENCE_REF: virtual-tradeshow-commercial-v1/production_artifacts/round125_3d_depth_evidence/round125_live_preview_3d_evidence.json
