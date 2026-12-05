# XPIDER Multi-Extension Cooperative Privacy Proxy Guide (`XPIDER_COOP_PROXY_V1`)

동일한 Chrome 브라우저 프로필에 **프라이버시 프록시 ON/OFF 기능을 가진 여러 확장 프로그램**(XPIDER AutoForm Sender Pro + 다른 4개 확장)을 함께 설치·운영할 때, `⚠️ 다른 Chrome 확장 프로그램이 프록시를 제어 중입니다!` (`controlled_by_other_extensions`) 충돌을 **완전히 해소**하기 위한 공용 규격 및 타 확장 프로그램 수정 가이드입니다.

---

## 1. 왜 충돌이 발생했는가? (근본 원인 3가지)

Chrome의 `chrome.proxy.settings` API는 프로필 단위로 **가장 나중에 설치/활성화된 확장 프로그램이 우선순위 스택 최상단을 차지**합니다.

1. **`set({ value: { mode: 'direct' } })` 의 함정 (최대 원인!)**
   - 프록시를 끌 때 `chrome.proxy.settings.set({ value: { mode: 'direct' }, scope: 'regular' })` 를 호출하면, Chrome은 프록시 소유권을 **반환하지 않고** `mode: 'direct'` 설정을 영구 점유합니다.
   - 그 결과 **프록시가 꺼져 있는데도** 먼저 설치된 다른 4개 확장 프로그램에는 영구적으로 `levelOfControl === 'controlled_by_other_extensions'` 오류가 발생해 **`🔒 프록시 연결`이 차단**됩니다.
2. **동일 로컬 Privacy Relay (`127.0.0.1:18988`) 오탐 충돌**
   - 확장 B가 이미 공용 `127.0.0.1:18988` 프록시를 정상 적용 중일 때, 확장 A는 `levelOfControl === 'controlled_by_other_extensions'`만 보고 `value`를 확인하지 않아 정상 공유 상태까지 빨간 충돌 오류로 차단했습니다.
3. **확장 간 프록시 해제 협조 프로토콜 부재**
   - Chrome 보안 모델상 확장 A가 확장 B의 `chrome.proxy.settings`를 직접 지울 수 없으므로, 사용자가 확장 A에서 `프록시 연결/끊기`를 눌렀을 때 확장 B에게 안전하게 `clear()`를 요청할 채널이 없었습니다.

---

## 2. 다른 4개 확장 프로그램에 반드시 적용할 4가지 수정 사항

### 수정 ① [필수] 프록시 끊기 · 중지 · 복원 · 부팅 유휴 시 `set({ mode: 'direct' })` 금지 → `clear()` 사용
**Before (충돌 유발 코드 — 반드시 제거):**
```js
// ❌ 절대 금지: 프록시를 꺼도 Chrome 소유권을 영구 점유하여 다른 4개 확장을 차단함!
chrome.proxy.settings.set({ value: { mode: 'direct' }, scope: 'regular' }, cb);
```

**After (충돌 없는 표준 코드):**
```js
// ✅ 필수: 확장 자신의 프록시 레이어만 스택에서 제거하여 Chrome 기본/직접 연결 복구 + 타 확장 즉시 제어 가능
chrome.proxy.settings.clear({ scope: 'regular' }, cb);

// (chrome.privacy 설정을 쓰는 경우 동일하게 clear() 사용)
chrome.privacy?.network?.webRTCIPHandlingPolicy?.clear({ scope: 'regular' }, () => {});
chrome.privacy?.network?.networkPredictionEnabled?.clear({ scope: 'regular' }, () => {});
```
- **적용 위치**: `DISCONNECT` 핸들러, `restoreOriginalSettings()`, 서비스 워커 부팅 시 프록시 OFF 상태일 때.
- **효과**: 이 한 가지만 5개 확장 모두에 적용해도, 유휴/해제 상태에서 **소유권 잠금이 0건**이 되어 어느 확장에서든 자유롭게 `🔒 프록시 연결` / `🔌 프록시 끊기` 전환이 가능합니다.

---

### 수정 ② [필수] `controlled_by_other_extensions`를 3가지 상태로 정확히 분류 (`SHARED_XPIDER_RELAY` 공존)
`chrome.proxy.settings.get({ incognito: false }, details => ...)` 결과를 단순 `levelOfControl === 'controlled_by_other_extensions'` 불리언으로 처리하지 말고, **`details.value`를 반드시 검사**하여 아래 3가지로 분기합니다:

| 상태 (`ownershipStatus`) | 판별 조건 (`levelOfControl === 'controlled_by_other_extensions'`) | 동작 정책 (Fail-Closed 유지) |
|---|---|---|
| **`SHARED_XPIDER_RELAY`** | `value.mode === 'fixed_servers'` **AND** `singleProxy.host`가 `127.0.0.1`/`localhost` **AND** `port === 18988` **AND** `18989` 제어 포트 우회 규칙 정상 | **충돌 아님!** 라이브 Companion `127.0.0.1:18989/health` (`relayReady: true`) + 출구 IP 검증 통과 시 **`🔗 공유 프록시 연결됨`** 으로 정상 작동 (타 확장과 동시 사용 가능). |
| **`OTHER_EXTENSION_DIRECT_LOCK`** | `value.mode === 'direct'` 또는 `value.mode === 'system'` | **Disconnect 시**: 이미 DIRECT이므로 정상 해제 완료 안내.<br>**Connect 시**: 아래 수정 ③ 협조 해제 요청 후 재시도 → 미업데이트 확장이 끝내 해제하지 않으면 *"타 확장이 `set({mode:'direct'})` 잠금 보유 중"* 으로 정확한 안내 출력 (Fail-Closed 유지). |
| **`CONFLICT_FOREIGN_PROXY`** | 그 외 외부 프록시(`host:port`) 또는 알 수 없는 `pac_script` | **진짜 외부 VPN/프록시 충돌!** 엄격히 Fail-Closed 차단 및 충돌 호스트/모드 표시. |

> 참고 구현 함수: `extension/modules/privacy-gateway.js` → `PrivacyGateway.classifyBrowserProxyDetails(details, { relayHost: '127.0.0.1', relayProxyPort: 18988, relayControlPort: 18989 })`

---

### 수정 ③ [권장] 확장 간 즉시 프록시 반환 협조 리스너 (`XPIDER_COOP_PROXY_V1`)
다른 확장에서 `🔒 프록시 연결` (구버전 direct 잠금 해제) 또는 `🔌 프록시 끊기`를 눌렀을 때, Chrome의 `chrome.runtime.onMessageExternal`로 즉시 `clear()`에 협조합니다.

```js
const XPIDER_COOP_PROXY_PROTOCOL = 'XPIDER_COOP_PROXY_V1';
const XPIDER_COOP_EXT_ID_REGEX = /^[a-p]{32}$/;

// 1) 수신 측 (각 확장의 background.js 에 1회 등록)
chrome.runtime.onMessageExternal.addListener((request, sender, sendResponse) => {
  if (!request || (request.action !== 'XPIDER_COOP_PROXY_RELEASE' && request.action !== 'XPIDER_COOP_PROXY_PING')) {
    return false;
  }
  const senderId = sender?.id || '';
  if (!XPIDER_COOP_EXT_ID_REGEX.test(senderId) || senderId === chrome.runtime.id) {
    sendResponse({ ok: false, released: false, error: 'UNAUTHORIZED_SENDER' });
    return false;
  }
  if (request.action === 'XPIDER_COOP_PROXY_PING') {
    sendResponse({ ok: true, protocol: XPIDER_COOP_PROXY_PROTOCOL, extensionId: chrome.runtime.id });
    return false;
  }
  (async () => {
    const reason = String(request.reason || 'PEER_REQUEST');
    // 작업(크롤링/캠페인) 실행 중이면 CLAIM_RELAY는 거절하고, USER_DISCONNECT는 안전 일시정지 후 해제
    if (isActiveJobRunning() && reason === 'CLAIM_RELAY') {
      return sendResponse({ ok: true, released: false, reason: 'ACTIVE_CAMPAIGN_IN_PROGRESS' });
    }
    if (isActiveJobRunning() && reason === 'USER_DISCONNECT') {
      await pauseActiveJobSafely();
    }
    await new Promise((r) => chrome.proxy.settings.clear({ scope: 'regular' }, r));
    if (reason === 'USER_DISCONNECT') {
      await markLocalProxyDisconnectedByOwner(); // 워치독이 다시 127.0.0.1:18988을 덮어쓰지 않도록 표시
    }
    sendResponse({ ok: true, released: true, protocol: XPIDER_COOP_PROXY_PROTOCOL, extensionId: chrome.runtime.id });
  })();
  return true;
});

// 2) 송신 측 (프록시 끊기 또는 OTHER_EXTENSION_DIRECT_LOCK 감지 시 피어 확장들에게 전송)
// 대상 피어 ID: 기본 스위트 ID 목록 + Companion GET http://127.0.0.1:18989/proxy-coordination/state 의 knownPeerIds
chrome.runtime.sendMessage(peerExtId, {
  action: 'XPIDER_COOP_PROXY_RELEASE',
  protocol: XPIDER_COOP_PROXY_PROTOCOL,
  requesterExtensionId: chrome.runtime.id,
  reason: 'USER_DISCONNECT' // 또는 'CLAIM_RELAY'
}, () => { void chrome.runtime.lastError; });
```

---

### 수정 ④ [권장] 공용 Companion (`127.0.0.1:18989`) 멀티-오리진 CORS & 피어 등록
- `companion/privacy-relay-service.js`는 이제 기본 4개 공식 스위트 ID(`ldlijlaccfeelfdhgnjbibniocefckjj`, `cpfhndadffgodcbbckeanecgmcflelji`, `pklbchfpmnlhiboaalfccngnlginjcfb`, `jaapjbjgkmmghkacgpebbjjhhknopaop`) + 환경변수 `XPIDER_ALLOWED_EXT_IDS` (32자 `[a-p]` 정확 일치 검증, 와일드카드·웹 오리진 금지)를 지원합니다.
- 5번째 확장이 있는 경우, Companion 실행 환경변수 `XPIDER_ALLOWED_EXT_IDS`에 해당 32자 확장 ID를 쉼표로 추가하면 `403 FORBIDDEN_ORIGIN` 없이 동일 제어 API와 `/proxy-coordination/state`·`/proxy-coordination/intent`를 즉시 공유할 수 있습니다.
- 모든 확장의 `bypassList`에는 항상 `'<-loopback>'` **뒤에** `127.0.0.1:18989`, `127.0.0.1:18990`, `127.0.0.1:8088`을 배치하여 로컬 제어 포트·Email Sidecar 자기 가로채기(HTTP 502)를 방지하세요.

---

## 3. 적용 확인 체크리스트 (다른 4개 확장용)
- [ ] 프록시 끊기/복원/부팅 유휴 코드에서 `chrome.proxy.settings.set({ value: { mode: 'direct' } })`가 **0건**이고 모두 `chrome.proxy.settings.clear({ scope: 'regular' })`를 사용하는가?
- [ ] `controlled_by_other_extensions`일 때 `value.rules.singleProxy === 127.0.0.1:18988` + 제어 포트 우회 확인 시 **`SHARED_XPIDER_RELAY`** 로 충돌 없이 통과하는가?
- [ ] 외부 프록시(`CONFLICT_FOREIGN_PROXY`) 및 `direct` 잠금(`OTHER_EXTENSION_DIRECT_LOCK`) 상태에서는 여전히 **Fail-Closed 차단**을 유지하는가?
- [ ] `chrome.runtime.onMessageExternal`에서 `XPIDER_COOP_PROXY_RELEASE` 수신 시 즉시 `chrome.proxy.settings.clear({ scope: 'regular' })`로 응답하는가?
