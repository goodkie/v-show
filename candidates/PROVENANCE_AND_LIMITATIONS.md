# XPIDER Privacy Gateway Suite — Sanitized Candidate Provenance & Limitations

**Status:** `UNSIGNED CANDIDATE` / `RELEASE HOLD` (Pending Independent ChatGPT Audit & Live Owner UAT)  
**Target Branch:** `candidate/xpider-privacy-gateway-suite-phase1a-20261202`

## 1. Suite Scope & Fixed Extension IDs (Single Source of Truth)
| Product | Candidate Source Path | Version | Fixed Chrome Extension ID |
|---|---|---|---|
| **XPIDER AutoForm Sender Pro** | `extension/` | `7.0.0` (manifest) | `ldlijlaccfeelfdhgnjbibniocefckjj` |
| **GMaps Business Finder** | `candidates/extensions/gmaps/` | `1.1.63` | `cpfhndadffgodcbbckeanecgmcflelji` |
| **Bing Maps Business Finder** | `candidates/extensions/bingmaps/` | `1.2.1` | `pklbchfpmnlhiboaalfccngnlginjcfb` |
| **Local Business Data Crawler Pro** | `candidates/extensions/localbusiness/` | `1.2.61` | `jaapjbjgkmmghkacgpebbjjhhknopaop` |
| **Shared Privacy Relay Companion** | `companion/` | Phase-1A/1B hardened | All 4 fixed IDs allowlisted |

All 4 extensions share the byte-identical hardened `modules/privacy-gateway.js` from `extension/modules/privacy-gateway.js`.

## 2. Secret & Runtime Exclusion Policy
- `security-token.json`, `.control_token`, `.dpapi`, `.env`, logs, CSV exports, and user Chrome profiles are **strictly excluded from Git**.
- Local-only `UNSIGNED CANDIDATE` ZIPs built outside Git may inject each extension's local `security-token.json` from the owner's read-only dev directory without modifying or committing it.

## 3. Documented MVP Operational Constraint (Proxy Ownership)
Because `chrome.proxy.settings` is a browser-profile-wide singleton:
- Installing all 4 XPIDER extensions simultaneously in one Chrome profile is supported.
- **Only ONE active XPIDER collector extension may enforce `chrome.proxy.settings` per Chrome profile at a time.**
- If another extension currently owns `chrome.proxy.settings` (`levelOfControl === 'controlled_by_other_extensions'`), the non-owning extension fails closed with `PROXY_OWNED_BY_OTHER_EXTENSION`, NEVER reports `VERIFIED`, NEVER falls back to `DIRECT`, and NEVER calls `chrome.proxy.settings.clear()` / `.set()` to clobber the owning extension.
- For true simultaneous multi-extension collection, run each collector in a separate Chrome profile or wait for a future Phase-2 Companion Proxy Coordinator.

## 4. Rollback Plan (Zero-Impact Candidate-Only)
No live host files (`C:\Users\oPus\AppData\Local\XPIDER\App\companion`), Windows Registry entries, or live Chrome profiles are modified by building these candidates.
- To discard the Git candidate branch/worktree:
  ```powershell
  git worktree remove E:\vivpr\ai\v-show-p1a-privacy-suite
  git branch -D candidate/xpider-privacy-gateway-suite-phase1a-20261202
  ```
- To roll back a local candidate test in Chrome: remove the unpacked/candidate extension from the test profile and keep the original live `C:\Users\oPus\AppData\Local\XPIDER\App\companion\privacy-relay-service.js` untouched.
