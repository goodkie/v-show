# GL.iNet GL-SFT1200 (Opal) 1차 가정용 회전 IP 라우터 교체 & 2차 Decodo 독립 구동 가이드

## 1. 현재 구조 진단 결과 (왜 DigitalOcean이 비효율적이었고, 교체 시 무엇이 깨졌는가?)
1. **DigitalOcean 1차 게이트의 한계**: DigitalOcean은 고정된 데이터센터 IP(`ASN 14061`)여서 웹사이트·스팸 필터·방화벽이 즉시 데이터센터 VPN으로 식별합니다.
2. **2차 Decodo가 기존에 라우터/DO 변경 시 끊겼던 2가지 이유 (RC29에서 해결)**:
   - **코드 결합 문제 (RC29 수정 완료)**: 기존 `privacy-relay-service.js`는 2차 Decodo가 켜져 있어도 1차 DigitalOcean 노드가 정상(`isHealthValid`)이어야만 `relayReady: true`를 허용했고, DO 노드가 없거나 끊기면 Decodo 헬스체크까지 멈추었습니다. → **RC29부터 2차 Decodo가 켜져 있으면 1차 DigitalOcean 노드 유무/장애·라우터 IP 변경과 무관하게 완전 독립 작동**합니다 (단, Decodo 자체 실패·407·만료 시에는 여전히 엄격히 Fail-Closed 차단).
   - **Decodo 인증 방식 문제 (사용자 1회 설정 필요)**: 기존 설정은 `username`/`password`가 비어 있는 **IP 화이트리스트 전용** 상태였습니다. GL-SFT1200 라우터의 1차 VPN IP를 바꾸거나 회전시키면 화이트리스트가 불일치해 `HTTP 407`이 발생합니다. → **XPIDER 사이드 패널의 `🔐 2차 주거용 프록시 호스트 · 계정/비번 설정` 또는 `scripts/configure_independent_decodo.ps1`로 Decodo 계정/비밀번호(DPAPI 암호화)를 1회 등록**하면 라우터 IP가 매분 회전해도 2차 Decodo가 끊기지 않습니다.

---

## 2. GL.iNet GL-SFT1200 (Opal) 호환 — 가장 저렴한 가정용(주거용) 회전 IP 서비스 비교

> **하드웨어 특성**: `GL.iNet GL-SFT1200 (Opal)`은 웹 관리 페이지(`http://192.168.8.1`)에서 **WireGuard Client (권장 · 빠름 · Kill Switch 내장)**와 **OpenVPN Client**를 기본 지원합니다. SFT1200의 메모리/CPU 한계상 `redsocks`/`tun2socks` 수동 해킹보다 **네이티브 WireGuard `.conf` 파일**을 제공하는 주거용 서비스가 가장 안정적입니다.

| 순위 | 서비스 | 적용 계층 | 가격 (2025~2026 기준) | IP 성격 · 회전 방식 | GL-SFT1200 호환성 |
|---|---|---|---|---|---|
| **1순위 (최저가 무제한 1차 라우터)** | **Mysterium VPN** | **1차 GL-SFT1200 라우터 (WireGuard)** | 장기 약정 **월 \$2.29~\$4.99** / 월간 **\$9.99** (**데이터 무제한**) | 실제 P2P 가정용 주거 IP · 라우터 WireGuard 프로필 여러 개 등록해 전환 회전 | ⭐⭐⭐⭐⭐ 네이티브 WireGuard `.conf` 직접 다운로드 |
| **2순위 (자동 회전 1차 라우터)** | **StarVPN** (Rotating / Sticky Residential) | **1차 GL-SFT1200 라우터 (WireGuard)** | 기본 주거용 **월 \$8~\$20** / 회전 프록시 **\$1/GB** | 상용 광랜/브로드밴드 주거용 풀 · **단일 WireGuard `.conf` 유지한 채 대시보드/타이머로 자동 IP 회전** | ⭐⭐⭐⭐⭐ 네이티브 WireGuard `.conf` 공식 지원 |
| **3순위 (최저가 2차 회전 프록시 대체)** | **Evomi** / **Proxy-Cheap** / **IPRoyal** | **2차 XPIDER 프록시 (HTTP/HTTPS)** | Evomi **\$0.49/GB~** · Proxy-Cheap **\$0.78/GB~** · IPRoyal **\$1.75/GB (무제한 이월)** | 2차 브라우저 게이트에서 매 요청/세션별 가정용 IP 자동 회전 (기존 Decodo \$2/GB 대비 최대 75% 절감) | ⭐⭐⭐⭐⭐ XPIDER 사이드 패널에 호스트/포트/계정/비번만 입력하면 즉시 교체 |

### 실전 최고 가성비 2중 프라이버시 추천 조합
- **1차 하드웨어 게이트 (GL-SFT1200 라우터)**: **Mysterium VPN (월 \$2.29~\$4.99 무제한 가정용 WireGuard)** 또는 **StarVPN Rotating Residential (월 \$8~, 자동 회전)** + 라우터 **Kill Switch ON** → 집 ISP 원 IP 노출 원천 차단 & 데이터센터 VPN 탈출!
- **2차 브라우저 게이트 (XPIDER RC29 독립 계층)**: **Decodo (계정/비밀번호 인증)** 또는 초저가 **Evomi (\$0.49/GB)** / **IPRoyal (\$1.75/GB 이월)** → 1차 라우터 IP가 바뀌어도 독립 작동 + 이중 주거용 IP 보호!

---

## 3. 적용 절차 (준비 완료 — 서비스 가입 후 3분 완료)

### 단계 1. 먼저 2차 Decodo를 "계정/비밀번호 인증"으로 전환 (라우터 교체 전 필수!)
- **방법 A (UI)**: XPIDER 사이드 패널 → Settings → Privacy Gateway → **`🔐 2차 주거용 프록시 호스트 · 계정/비번 설정`** 열기 → Decodo 대시보드의 Endpoint(`gate.decodo.com:7000` 또는 `us.decodo.com:10001`), **Username**, **Password** 입력 → **`💾 저장 · 검증`** 클릭 (`AUTH: USER/PASS (라우터 IP 독립 ✅)` 확인).
- **방법 B (스크립트)**: `scripts/configure_independent_decodo.ps1` 실행 후 대화형 입력 (Windows DPAPI 자동 암호화).

### 단계 2. GL.iNet GL-SFT1200 (Opal) 라우터에 새 주거용 WireGuard 적용
1. 브라우저에서 **`http://192.168.8.1`** 접속 후 로그인.
2. 좌측 메뉴 **`VPN` → `WireGuard Client`** 이동 → 기존 DigitalOcean 프로필 연결 해제.
3. 가입한 **Mysterium VPN** 또는 **StarVPN** 대시보드에서 **Router WireGuard `.conf` 파일** 다운로드 (형식 참고: `scripts/gl_sft1200_wireguard_template.conf`).
4. GL-SFT1200 관리 화면에서 **`Add Manually` / 파일 업로드**로 `.conf` 등록 후 **`Connect`** 클릭.
5. **`VPN` → `VPN Dashboard` → `Global Options`**:
   - **`Block Non-VPN Traffic` (Kill Switch)**: **ON** (1차 터널 끊김 시 실제 집 IP 유출 원천 차단!)
   - **`Allow Access WAN`**: OFF (로컬 LAN만 허용)
6. **`NETWORK` → `DNS`**: `Override DNS Settings of All Clients` ON (VPN 터널 DNS 강제) 및 **`NETWORK` → `IPv6`**: **Disabled** 유지.

### 단계 3. 2중 게이트 독립 동작 최종 확인
- XPIDER 사이드 패널에서 **`🔒 프록시 연결`** 클릭:
  - 1차 GL-SFT1200 라우터가 새 가정용 VPN IP로 전환된 상태에서도, 2차 Decodo가 **`PROTECTED EGRESS: LAYER-2 INDEPENDENT`** 및 **`RESIDENTIAL: ON · VERIFIED`** 로 즉시 정상 작동합니다.
