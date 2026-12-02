# XPIDER Privacy Gateway Suite — Owner UAT Kit 안내서 (P0-Hardened / OWNER_UAT_HOLD)

- **현재 게이트 상태:** **`OWNER_UAT_HOLD` / `RELEASE_HOLD`** (운영 배포 승인 전; `COMPANION_ISOLATION_NOT_PROVEN`)
- **후보 빌드 커밋 SHA:** `06d9832eb2a77524155ce228b1af6dbcaaf9cb0e` (`candidate/xpider-privacy-gateway-suite-phase1a-20261202`)
- **사전 검증된 지원 브라우저 (단독):** **Chrome for Testing `v152.0.7977.42`** (SHA-256 `b3b221d637b5b6a745c51cac1d22a618e7da5e67202be52695999886720c7d56`). 표준 Google Chrome 자동 대체 및 수동 로드 안내를 제거했습니다.
- **OS 실행 정책 준수:** `START_OWNER_UAT.cmd` / `CLEANUP_OWNER_UAT.cmd`는 `-ExecutionPolicy Bypass`를 사용하지 않습니다. OS 정책이 실행을 막으면 `BLOCKED_POLICY`로 중단합니다.

---

## 1. 적용된 P0/P1 안전 가드 (수정 명령 0건)
1. **Reparse Point / Junction / Symlink 거부:** UAT 루트, 모든 상위 조상 경로, 후보 ZIP, 브라우저 바이너리, 로그, 세션 하위 트리에 Junction/Symlink가 있으면 즉시 `REPARSE_POINT_REJECTED`로 중단합니다.
2. **단일 Writer 배타적 잠금 (`.uat_launcher.lock`):** 동시 launch/cleanup 경합 시 즉시 `LOCK_CONTENTION_CONCURRENT_OPERATION`으로 Fail-Closed 중단합니다.
3. **프로세스 열거 Fail-Closed:** `Get-CimInstance` 실패/모호함 또는 기존 UAT Chrome 세션 감지 시 압축 해제 전에 즉시 중단합니다.
4. **고유 Nonce 세션 격리 및 소유 폴더 전용 정리:** 매 실행마다 새 `sessions\sess_<ts>_<nonce>\` 폴더와 `.xpider_uat_session_owner.json`을 생성하며, `CLEANUP_OWNER_UAT.cmd`는 소유 마커가 검증된 세션 폴더만 삭제합니다 (미추적 폴더, `logs\`, `BUG_REPORT_TEMPLATE.csv`는 보존).
5. **ZIP 추출 전 안전 검사:** 추출 직전 SHA-256 재검증, 경로 탈출(`..`/절대경로/드라이브), 중복 항목, 심볼릭 링크 항목, 루트 `manifest.json` 및 고정 확장 ID를 검증합니다.
6. **Option `[5]` 영구 비활성화:** 다중 확장 충돌 시나리오는 포트 상태와 무관하게 무조건 차단(`OPTION_5_PERMANENTLY_DISABLED_FOR_UI_KIT`)됩니다.
7. **Startup Safety Fail-Closed (`COMPANION_ISOLATION_NOT_PROVEN`):**
   - 4개 확장의 Service Worker 부팅 시 자동 `ensureRelayActive` / `runPreflight` / `sendNativeMessage('com.xpider.privacy_relay')` 호출이 확인되었습니다.
   - 운영 Companion(`127.0.0.1:18988/18989`)이나 HKCU Native Messaging을 건드리지 않는 사전 승인 격리 샌드박스가 증명되기 전까지, 런처는 브라우저 실행 직전에 **`COMPANION_ISOLATION_NOT_PROVEN`**으로 안전 차단합니다.

---

## 2. 현재 허용된 명령 vs 차단된 명령
- **허용 (읽기/정리 전용):**
  - `START_OWNER_UAT.cmd -Action preflight` — 5개 ZIP SHA-256, 승인 브라우저 바이너리, 경로/락/프로세스 사전 점검
  - `CLEANUP_OWNER_UAT.cmd` — 소유 마커가 있는 임시 세션 폴더만 안전 정리 (`logs\`·`BUG_REPORT_TEMPLATE.csv` 보존)
- **차단 (`OWNER_UAT_HOLD`):**
  - `[1]`~`[4]`, `[6]` 확장 실행 → `COMPANION_ISOLATION_NOT_PROVEN`으로 Fail-Closed 차단
  - `[5]` 다중 확장 충돌 → `OPTION_5_PERMANENTLY_DISABLED_FOR_UI_KIT`으로 무조건 차단
  - 실제 보호 출구 IP(Decodo/DigitalOcean) E2E → `REAL_EGRESS_UNKNOWN` / `RELEASE_HOLD`

---

## 3. 롤백
- `CLEANUP_OWNER_UAT.cmd` 실행 또는 `E:\vivpr\ai\XPIDER_PRIVACY_GATEWAY_SUITE_OWNER_UAT_20261202\` 폴더 삭제.
- Windows 레지스트리, 운영 Companion, 메인 Chrome 프로필, `security-token.json`은 전혀 변경되지 않았습니다.
