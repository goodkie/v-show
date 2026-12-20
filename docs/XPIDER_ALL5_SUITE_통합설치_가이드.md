# XPIDER 5종 통합 프록시 스위트 일괄 설치 가이드 (Hybrid Mode A+B)

이 패키지는 대표님의 **프록시 탑재 익스텐션 5종 전체**와 **공용 Privacy Relay (Decodo `Username + Password` DPAPI 자동 복원)**, **5종 일괄 Native Messaging 토큰 권한(`401` 영구 해결)**, **하이브리드 마스터-폴백 프록시 충돌 방지(`XPIDER_COOP_PROXY_V1`)**를 한 번에 설치합니다.

---

## 포함된 5종 익스텐션 (영구 고정 ID)

| 폴더명 (`%LOCALAPPDATA%\XPIDER\Extensions\`) | 익스텐션 이름 | 영구 고정 ID | 역할 |
| :--- | :--- | :--- | :--- |
| `01_XPIDER_AutoForm_Sender_Pro` | XPIDER AutoForm Sender Pro | `ldlijlaccfeelfdhgnjbibniocefckjj` | **프록시 마스터 허브 (Mode A)** |
| `02_XPIDER_GMaps_Business_Finder` | GMaps Business Finder (v1.1.74) | `cpfhndadffgodcbbckeanecgmcflelji` | 팔로워 + 안전 폴백 (Mode B) |
| `03_XPIDER_BingMaps_Business_Finder` | Bing Maps Business Finder (v1.2.1) | `pklbchfpmnlhiboaalfccngnlginjcfb` | 팔로워 + 안전 폴백 (Mode B) |
| `04_XPIDER_LocalBusiness_Data_Crawler` | Local Business Data Crawler (v1.2.68) | `jaapjbjgkmmghkacgpebbjjhhknopaop` | 팔로워 + 안전 폴백 (Mode B) |
| `05_XPIDER_BizFinder_Pro` | BizFinder Pro (v3.2.0) | `bmblbofjlnicclobmkneinmlndfomcph` | 팔로워 + 안전 폴백 (Mode B) |

---

## 1단계: 일괄 설치기 실행 (약 15초)

1. ZIP 압축을 푼 폴더에서 **`01_INSTALL_XPIDER_ALL5_SUITE.cmd`** (또는 `XPIDER_SUITE_ALL5_PERSONAL_LOCAL_ONLY_*.exe`)를 더블클릭합니다.
2. Windows SmartScreen 경고창(*"Windows의 PC 보호"*)이 뜨면 **`추가 정보`** → **`실행`** 클릭.
3. 설치 창에서 **`Install`** 클릭 → 아래 작업이 전부 자동으로 끝납니다:
   - `%LOCALAPPDATA%\XPIDER\App\`에 내장 Node.js + RC30 공용 Privacy Relay + Email Sidecar 설치
   - `%LOCALAPPDATA%\XPIDER\Extensions\01..05\`에 하이브리드 패치 완료된 **5종 익스텐션 일괄 배치**
   - **`com.xpider.privacy_relay.json`에 5종 고정 ID 전원 자동 등록** *(BingMaps·GMaps·Crawler의 `UNAUTH 401` 영구 해결 · `.bat` 별도 실행 불필요)*
   - **Decodo `Username + Password` + Resend·Gemini·Gmail OAuth 키**를 이 PC의 Windows DPAPI로 자동 재암호화 복원 *(새 PC에서 Decodo 재입력 불필요)*
4. 설치 완료 시 탐색기 창으로 **`%LOCALAPPDATA%\XPIDER\Extensions`** 폴더가 자동으로 열립니다.

---

## 2단계: Chrome에 5종 확장 프로그램 로드 (PC당 최초 1회)

> 기존에 구버전 폴더(예: `Dev_v1.1.60`, `v1.1.74`, `BizFinder_Pro_v3.2.0` 등)에서 불러둔 확장 카드가 있다면 **먼저 제거**해 중복 실행을 방지하세요.

1. Chrome 주소창에 `chrome://extensions` 입력 후 Enter.
2. 우측 상단 **`개발자 모드`** 스위치 **ON**.
3. 좌측 상단 **`압축해제된 확장 프로그램을 로드합니다`** 클릭 → 1단계에서 열린 `%LOCALAPPDATA%\XPIDER\Extensions\` 안의 폴더 5개를 차례로 로드합니다:
   - `01_XPIDER_AutoForm_Sender_Pro` *(권장: 가장 먼저 로드)*
   - `02_XPIDER_GMaps_Business_Finder`
   - `03_XPIDER_BingMaps_Business_Finder`
   - `04_XPIDER_LocalBusiness_Data_Crawler`
   - `05_XPIDER_BizFinder_Pro`
4. Chrome 우측 상단 퍼즐 아이콘(🧩)에서 자주 쓰는 확장들을 고정(📌)해 두세요.

*(※ 이후 새 버전이 나와 업데이트할 때는 1단계 설치기만 다시 실행하고 `chrome://extensions`에서 각 카드의 `↻` 새로고침만 누르면 됩니다!)*

---

## 3단계: 동작 원리 (충돌 0% · Hybrid Mode A+B)

- **평소 (AutoForm 활성화 상태 — Mode A 마스터 우선)**:
  - 5개 중 **어느 익스텐션에서 프록시 ON/OFF를 눌러도** AutoForm 마스터가 Chrome 프록시(`127.0.0.1:18988`)를 단독 제어합니다.
  - 나머지 4개 익스텐션은 공유 릴레이(`127.0.0.1:18988` + 살아있는 `18989/health`)를 자동 인식하므로 **`controlled_by_other_extensions` 충돌이 0%**입니다.
  - GMaps·BizFinder Pro의 기존 `mode: 'direct'` 잠금 호출도 자동으로 `clear()` + 마스터 일괄 해제로 전환됩니다.
- **AutoForm을 꺼둔 상태 (Mode B 안전 폴백)**:
  - AutoForm이 비활성화되어 있어도 나머지 4개 익스텐션끼리 `XPIDER_COOP_PROXY_RELEASE` + `clear()`로 충돌 없이 서로 양보하며 작동합니다.
- **외부 타사 프록시 확장 보호 (Fail-Closed)**:
  - XPIDER 스위트 외의 타사 VPN/프록시 확장이 프록시를 가로채면 즉시 감지해 Fail-Closed로 차단합니다.
