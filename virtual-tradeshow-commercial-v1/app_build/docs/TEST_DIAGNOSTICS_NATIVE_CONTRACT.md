# V-Show TEST DIAGNOSTICS CENTER — Shared Native Instrumentation Contract (`vshow.testdiag.v1`)

> **Status**: Web (Desktop Web & Mobile Web) **IMPLEMENTED & VERIFIED** in isolated Preview/local test builds.
> **Native Android / iOS Status**: **`NOT_RUN — NO NATIVE APP SOURCE IN REPOSITORY`** (exact blocker: zero `build.gradle`, `build.gradle.kts`, `AndroidManifest.xml`, `Info.plist`, `Podfile`, `capacitor.config.*`, `pubspec.yaml`, or `*.xcodeproj` files exist in `E:\vivpr\show\v-show-stage2-fast-track`).
> This document defines the exact shared wire protocol, security/privacy guardrails, and bridge contract required when an internal debug/test Android or iOS app wrapper is created or linked in the future.

---

## 1. Strict Fail-Closed Activation (Zero Production Telemetry)
Every native test build MUST enforce **all** of the following before initializing the recorder or sending any request:

1. **Compile-Time Guard**:
   - **Android**: `BuildConfig.DEBUG && BuildConfig.TEST_DIAGNOSTICS_ENABLED` (never set `true` in `release` variant; ProGuard/R8 strips debug HUD).
   - **iOS**: `#if DEBUG && TEST_DIAGNOSTICS_ENABLED` (never compiled into `Release` / App Store / TestFlight production archives).
2. **Server-Side Gate (Authoritative)**:
   - Backend responds `404 API_ROUTE_NOT_FOUND` on all `/api/test-diag/*` routes unless:
     - `TEST_DIAGNOSTICS_ENABLED === "true"`
     - `TEST_DIAGNOSTICS_ENVIRONMENT` is `"ISOLATED_PREVIEW"` or `"LOCAL_TEST"`
     - Service is **NOT** `v-show-commercial-v1` and `PRODUCTION_RELEASE_BUILD !== "true"`
     - Request host is **NOT** `v-show-commercial-v1-production.up.railway.app` or `*.3dz.site`
     - `TEST_DIAGNOSTICS_SECRET` and `TEST_DIAGNOSTICS_ENROLL_CODE` are provisioned.
3. **Explicit Tester Enrollment**:
   - Tester enters out-of-band enrollment code (never hardcoded in app binary or committed to Git) via `POST /api/test-diag/enroll`.
   - Server issues a signed, expiring `enrollToken` (24h). Tester taps **Start Test Recording** to create a `testSessionId` (`tds_<18 hex>`) and `sessionToken` (24h).

---

## 2. Shared REST API Endpoints
| Method | Route | Auth Header | Purpose |
|---|---|---|---|
| `GET` | `/api/test-diag/config` | None (404 when disabled) | Confirm environment & limits (`schema`, `environment`, `retentionDays`, `maxBatch`). |
| `POST` | `/api/test-diag/enroll` | Body `{ code }` | Exchange out-of-band test enrollment code for `enrollToken`. |
| `POST` | `/api/test-diag/session/start` | `x-test-diag-enroll` | Start session; body `{ kind, os, browser, emulated, viewport }`. Returns `testSessionId` + `sessionToken`. |
| `POST` | `/api/test-diag/batch` | `x-test-diag-token` | Upload bounded batch (`<= 200` events) `{ testSessionId, events[] }`. Idempotent dedup by `(seq, source)`. Returns `ackSeqs[]`. |
| `GET` | `/api/test-diag/session/:id` | `x-test-diag-token` or QA secret | Fetch sanitized `summary` + recent events (`?sinceSeq=`). |
| `GET` | `/api/test-diag/session/:id/export` | `x-test-diag-token` or QA secret | Export sanitized `json` (default), `ndjson`, or `text` summary. |
| `POST` | `/api/test-diag/session/:id/report` | `x-test-diag-token` or QA secret | `confirm: false` returns sanitized preview; `confirm: true` posts ONLY sanitized summary via server-side credential (never client GitHub token). |
| `DELETE` | `/api/test-diag/session/:id` | `x-test-diag-token` or QA secret | Delete session logs immediately on server (client also wipes local queue). |

### Correlation Headers on App Requests (During Active Recording Only)
Attach only when `recording == true` and targeting the same isolated test origin:
- `x-test-diag-session`: `<testSessionId>`
- `x-test-diag-token`: `<sessionToken>`
- `x-test-diag-trace`: `<traceId>` (`trc_<8 hex>`)

Server middleware verifies `sessionToken` cryptographically and logs correlated `SERVER/HTTP_REQUEST` events with `requestId` (`X-Request-Id`), route template, HTTP status, and latency.

---

## 3. Shared Event Schema (`vshow.testdiag.v1`)
```json
{
  "schema": "vshow.testdiag.v1",
  "seq": 12,
  "tUtc": "2026-12-27T05:00:00.123Z",
  "tMonoMs": 4182,
  "traceId": "trc_a1b2c3d4",
  "category": "ASSET_FETCH",
  "name": "ASSET_HTTP_RESPONSE",
  "severity": "WARN",
  "result": "FAIL",
  "durationMs": 142,
  "projectRef": "p_9f8e7d6c5b",
  "assetVersionRef": "v_1a2b3c4d5e",
  "http": {
    "method": "GET",
    "routeTemplate": "/uploads/:asset",
    "status": 403,
    "latencyMs": 142,
    "requestId": "req-abc123def456"
  },
  "meta": {
    "maxTextureSize": 4096,
    "naturalWidth": 4000,
    "naturalHeight": 2250
  },
  "source": "CLIENT"
}
```
- **Allowed `kind`**: `DESKTOP_WEB`, `MOBILE_WEB`, `ANDROID_NATIVE`, `IOS_NATIVE` (plus `emulated: true|false` to distinguish real device vs emulator/simulator).
- **Allowed `category`**: `SESSION`, `ROUTE`, `CONTROL`, `UPLOAD`, `AUTH`, `PROCESS`, `HTTP`, `ASSET_FETCH`, `DECODE`, `RENDER`, `VIEWER`, `NETWORK`, `LIFECYCLE`, `ERROR`, `ENV`, `SERVER`, `SYNC`, `REPORT`.
- **Allowed `severity`**: `DEBUG`, `INFO`, `WARN`, `ERROR`, `CRITICAL`.
- **Allowed `result`**: `OK`, `FAIL`, `PENDING`, `DEGRADED`, `SKIPPED`, `INFO`.

---

## 4. Native Store, Lifecycle & WebView Bridge Requirements
- **Durable Local Queue**:
  - **Android**: Encrypted SharedPreferences / Room + SQLCipher (or Android Keystore-wrapped file queue) inside app-private `noBackupFilesDir`.
  - **iOS**: SQLite / File Protection `NSFileProtectionCompleteUntilFirstUserAuthentication` in `Application Support`, excluded from iCloud backup (`isExcludedFromBackup = true`), session token in Keychain.
- **Native Lifecycle & Crash Events** (map to `LIFECYCLE` / `ERROR`):
  - Android: `Activity.onStart/onStop/onDestroy`, `onLowMemory`, `onTrimMemory`, `Thread.UncaughtExceptionHandler` (sanitized stack frames only), WebView `onRenderProcessGone`.
  - iOS: `UIApplication` foreground/background/willTerminate/didReceiveMemoryWarning, `NSSetUncaughtExceptionHandler` (sanitized frames only), `WKWebView.webViewWebContentProcessDidTerminate`.
- **Optional WebView JS Bridge**:
  - Web client uses `window.__VSHOW_TEST_DIAG__.record(category, name, opts)`.
  - Native host exposes a read-only allowlisted bridge message `{ type: "vshow_testdiag_event", event }` validated identically on the native side before queuing.

---

## 5. Mandatory Redaction & Allowlist Rules (Enforced Client AND Server)
**NEVER** record or transmit:
- Passwords, auth tokens, bearer tokens, session cookies, OTPs, magic links, enrollment codes
- Email addresses, phone numbers, IP addresses, GPS/location, payment/card details
- Raw query strings, full URLs with params, request/response bodies, HTTP headers
- Keystrokes, typed form input values, contents of other apps
- Raw photos, image bytes, base64 data URLs, screenshots (screenshots are manual explicit consent only, never auto-uploaded)

All `meta` objects are strictly filtered against `SENSITIVE_KEY_RE` and capped at 40 keys / depth 2 / 120 chars per string. Raw `projectId` and `assetVersionId` are HMAC-pseudonymized (`p_<10 hex>`, `v_<10 hex>`) before storage/export.

---

## 6. Test Requirements Before Claiming Native `PASS`
When a native Android or iOS internal test build becomes available, run and report separately (real device vs emulator/simulator):
1. Fail-closed verification: release/production build contains zero diagnostics UI and receives `404` from `/api/test-diag/*`.
2. Full P0 upload-to-first-frame trace correlated across native bridge, WebView, and server `requestId`.
3. Injected `401` / `403` / `404` / WebGL failure visible in Live Monitor and sanitized JSON export.
4. Airplane-mode offline queue -> app kill/relaunch -> reconnect sync delivery with zero duplicates.
5. Synthetic sentinel secret/PII redaction check (`0` leaks in local queue, server store, and exported report).
6. Stop Recording + Delete Logs wipes both local encrypted queue and server session (`404` on reload).
