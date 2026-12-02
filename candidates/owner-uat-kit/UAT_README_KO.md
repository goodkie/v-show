# XPIDER Privacy Gateway Suite — Owner 초기 실기기 검증(UAT) 안내서

- **상태:** `UNSIGNED CANDIDATE` / **`RELEASE HOLD`** (운영 배포 승인 전, 격리 UI 검증 전용)
- **후보 빌드 커밋 SHA:** `06d9832eb2a77524155ce228b1af6dbcaaf9cb0e` (`candidate/xpider-privacy-gateway-suite-phase1a-20261202`)
- **지원 브라우저:**
  - **원클릭 자동 로드 (기본값):** 로컬 설치된 **Chrome for Testing (`v152.0.7977.42`)** — `--load-extension` CLI 자동 로드 공식 지원.
  - **표준 Google Chrome (`v158.0.8127.89`) 참고:** Chrome 137+ 보안 정책으로 `--load-extension`이 비활성화되어 있어, 표준 Chrome에서는 격리 프로필 실행 후 `chrome://extensions/`에서 개발자 모드 → "압축해제된 확장 프로그램을 로드합니다"로 수동 로드해야 합니다.
- **격리 원칙 (수정 명령 0건):** Windows 레지스트리, 메인 Chrome 프로필, 실행 중인 운영 Companion(`127.0.0.1:18988/18989`), `security-token.json` 원본을 **전혀 수정하지 않습니다.**

---

## 1. 안전 실행 가능(`SAFE UI-ONLY`) vs 자동 차단(`BLOCKED`) 구분

| 메뉴 | 항목 | 상태 | 설명 |
|---|---|---|---|
| 자동 | 5개 후보 ZIP SHA-256 · `manifest.json` 루트 · 고정 ID 검증 | **SAFE** | 런처 시작 시 자동 실행, 불일치 시 즉시 중단 |
| `[1]` | AutoForm Sender Pro (`v7.0.0`) UI 단독 로드 | **SAFE (UI-ONLY)** | 버전·ID·초기 화면 확인 전용 (**운영 Companion 실행 중 Connect/Rotate/캠페인 시작 클릭 금지**) |
| `[2]` | GMaps Business Finder (`v1.1.63`) UI 단독 로드 | **SAFE (UI-ONLY)** | 버전·ID·초기 `NOT_VERIFIED` / `FORBIDDEN (403)` 정직 표시 확인 (실제 제출/발송 금지) |
| `[3]` | Bing Maps Business Finder (`v1.2.1`) UI 단독 로드 | **SAFE (UI-ONLY)** | 버전·ID·초기 `NOT_VERIFIED` / `FORBIDDEN (403)` 정직 표시 확인 (실제 제출/발송 금지) |
| `[4]` | Local Business Data Crawler Pro (`v1.2.61`) UI 단독 로드 | **SAFE (UI-ONLY)** | 버전·ID·초기 `NOT_VERIFIED` / `FORBIDDEN (403)` 정직 표시 확인 (실제 제출/발송 금지) |
| `[6]` | 보안 토큰 누락 음성 테스트 (GMaps 토큰 제거) | **SAFE** | 50ms 크래시 루프/자동 삭제 없이 `[SECURITY LOCK — FAIL-CLOSED]` 표시 확인 |
| `[5]` | 2개 확장 프록시 소유권 충돌 테스트 (AutoForm + GMaps) | **`BLOCKED`** | 운영 Companion이 `18988/18989`에서 실행 중이면 런처가 자동 차단(`LIVE_COMPANION_ACTIVE_ON_18988_18989`) |
| N/A | 다중-Origin 후보 Companion & 실제 보호 출구 IP(Decodo/DO) E2E | **`BLOCKED / HOLD`** | `COMPANION_LIVE_UAT_BLOCKED` — 별도 Companion 스테이징/배포 승인 전 차단 |

---

## 2. 원클릭 실행 방법

1. 로컬 UAT 폴더(`E:\vivpr\ai\XPIDER_PRIVACY_GATEWAY_SUITE_OWNER_UAT_20261202\`)에서 **`START_OWNER_UAT.cmd`** 를 더블클릭합니다.
2. 5개 후보 ZIP SHA-256, Chrome for Testing 바이너리, 운영 `18988/18989` 포트 상태가 자동 점검됩니다.
3. 메뉴에서 **1개 확장씩** `[1]` → `[2]` → `[3]` → `[4]` → `[6]` 순서로 선택합니다.
4. 새 격리 Chrome for Testing 창이 `chrome://extensions/`로 열립니다:
   - 고정 확장 ID와 버전을 확인합니다.
   - 툴바에서 팝업/사이드패널을 열어 초기 상태가 거짓 `VERIFIED`가 아닌지 확인합니다.
   - `[6]`에서는 사이드패널을 열어 `[SECURITY LOCK — FAIL-CLOSED]` 배너가 크래시 루프나 자동 삭제 없이 표시되는지 확인합니다.
5. **절대 금지:** 실제 외부 사이트 폼 제출/이메일 발송, 실제 고객 데이터 입력, 메인 Chrome 프로필로 확장 설치, `[1]`에서 운영 Companion 제어(Connect/Rotate/캠페인 시작).
6. 테스트가 끝나면 격리 브라우저 창을 닫습니다 (`logs\uat_sessions.log`에 시작/종료 시각 기록).

---

## 3. 버그 기록 방법 (`BUG_REPORT_TEMPLATE.csv`)

- 발견된 문제는 건너뛰지 말고 **`BUG_REPORT_TEMPLATE.csv`** 에 `XP-UAT-001`, `XP-UAT-002` 순서로 기록해 주세요 (`UAT-001`~`UAT-030` 매핑).
- 우선순위: `P0`(프라이버시/보안/메인 프로필 영향), `P1`(실행/핵심 흐름 차단), `P2`(부분 기능 오류), `P3`(UI/문구).
- **비밀값 마스킹:** 스크린샷·로그에 토큰 값, API 키, 로컬 사용자명, 개인 브라우징 기록, 고객 연락처가 노출되지 않도록 가려 주세요.

---

## 4. 정리 및 롤백 (원클릭)

- **`CLEANUP_OWNER_UAT.cmd`** 더블클릭 → 임시 프로필(`profiles\`)과 임시 압축해제 폴더(`unpacked_candidates\`)만 안전 경로 검증 후 삭제 (`logs\`와 `BUG_REPORT_TEMPLATE.csv`는 보존).
- 전체 롤백 시 위 UAT 폴더와 후보 ZIP 폴더(`E:\vivpr\ai\XPIDER_PRIVACY_GATEWAY_SUITE_CANDIDATES_20261202\`)만 삭제하면 되며, 운영 환경은 전혀 변경되지 않았습니다.
