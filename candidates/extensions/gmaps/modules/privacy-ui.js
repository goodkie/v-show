// modules/privacy-ui.js
// XPIDER Privacy Gateway & Residential IP Relay UI Controller for GMaps Business Finder
// Ported faithfully from XPIDER AutoForm Sender Pro (v7.1.0)

(function () {
  let _isPrivacyReconciling = false;
  let _lastPrivacyReconciliationTs = 0;
  let _lastEgressData = null;
  let _lastKnownResidentialSelected = null;
  let _runScopedDirectOverride = false;
  let _liveStatusPollTimer = null;

  function _log(msg, level = 'info') {
    const fn = level === 'error' ? console.error : (level === 'warn' ? console.warn : console.log);
    fn(`[PRIVACY_UI] ${msg}`);
  }

  function _escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function _sendBg(payload) {
    return new Promise((resolve) => {
      try {
        if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
          return resolve({ success: false, error: 'RUNTIME_UNAVAILABLE' });
        }
        chrome.runtime.sendMessage(payload, (res) => {
          if (chrome.runtime.lastError) {
            return resolve({ success: false, error: chrome.runtime.lastError.message });
          }
          resolve(res || { success: false, error: 'EMPTY_RESPONSE' });
        });
      } catch (err) {
        resolve({ success: false, error: err.message });
      }
    });
  }

  function _openModal(el) {
    if (!el) return;
    el.classList.remove('hidden');
    el.style.display = 'flex';
  }

  function _closeModal(el) {
    if (!el) return;
    el.classList.add('hidden');
    el.style.display = 'none';
  }

  function _openPrivacySettingsSection(targetId = 'privacy-gateway-group') {
    const settingsScreen = document.getElementById('settingsScreen');
    if (settingsScreen) settingsScreen.classList.remove('hidden');
    const sec = document.getElementById(targetId) || document.getElementById('privacy-gateway-group');
    if (sec) {
      sec.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  // ─── Physical Router Gate UI Renderer ────────────────────────────────────
  function _updatePhysicalGateUI(gateState) {
    if (!gateState) return;
    const elToggle = document.getElementById('physical-gate-toggle');
    const elReady = document.getElementById('phys-gate-ready');
    const elRouter = document.getElementById('phys-router-id');
    const elOpal = document.getElementById('phys-opal-path');
    const elVpn = document.getElementById('phys-vpn-tunnel');
    const elKill = document.getElementById('phys-kill-switch');
    const elProxy = document.getElementById('phys-private-proxy');
    const elTransportBind = document.getElementById('phys-transport-bind');
    const elIdentityGroup = document.getElementById('phys-identity-group');
    const elEgress = document.getElementById('phys-egress-fp');
    const elBypass = document.getElementById('phys-bypass-blocked');
    const elReasons = document.getElementById('phys-gate-reasons');

    if (elToggle && typeof gateState.enabled === 'boolean') elToggle.checked = gateState.enabled;

    if (elReady) {
      if (!gateState.enabled) {
        elReady.textContent = 'DISABLED';
        elReady.style.color = '#94a3b8';
      } else if (gateState.ready) {
        elReady.textContent = 'READY (ENFORCED)';
        elReady.style.color = '#4ade80';
      } else {
        elReady.textContent = 'BLOCKED (FAIL-CLOSED)';
        elReady.style.color = '#ef4444';
      }
    }
    if (elRouter) {
      elRouter.textContent = gateState.routerIdentityPass ? 'PASS (VERIFIED)' : 'FAIL';
      elRouter.style.color = gateState.routerIdentityPass ? '#4ade80' : '#ef4444';
    }
    if (elOpal) {
      elOpal.textContent = gateState.opalPathPass ? 'PASS (DEFAULT GW)' : 'FAIL';
      elOpal.style.color = gateState.opalPathPass ? '#4ade80' : '#ef4444';
    }
    if (elVpn) {
      elVpn.textContent = gateState.tunnelPass ? `UP (${gateState.vpnProtocol || 'VPN'})` : 'DOWN';
      elVpn.style.color = gateState.tunnelPass ? '#4ade80' : '#ef4444';
    }
    if (elKill) {
      elKill.textContent = gateState.killSwitchPass ? 'ENFORCED' : 'NOT ENFORCED';
      elKill.style.color = gateState.killSwitchPass ? '#4ade80' : '#ef4444';
    }
    if (elProxy) {
      elProxy.textContent = gateState.privateProxyPass ? 'PASS (PRIVATE RFC1918)' : 'FAIL';
      elProxy.style.color = gateState.privateProxyPass ? '#4ade80' : '#ef4444';
    }
    if (elTransportBind) {
      elTransportBind.textContent = gateState.transportBinding || 'NONE';
      elTransportBind.style.color = gateState.transportBindingPass ? '#4ade80' : (gateState.transportBinding ? '#ef4444' : '#94a3b8');
    }
    if (elIdentityGroup) {
      const groupVal = gateState.egressIdentityGroup || gateState.pinnedEgressIdentityGroup || 'NONE';
      elIdentityGroup.textContent = groupVal;
      elIdentityGroup.style.color = (groupVal !== 'NONE') ? '#38bdf8' : '#94a3b8';
    }
    if (elEgress) {
      if (!gateState.expectedEgressFingerprint && !gateState.pinnedEgressFingerprint) {
        elEgress.textContent = 'UNVERIFIED';
        elEgress.style.color = '#94a3b8';
      } else if (gateState.egressFingerprintPass) {
        elEgress.textContent = gateState.observedEgressFingerprint || 'PASS';
        elEgress.style.color = '#4ade80';
      } else {
        elEgress.textContent = 'FAIL';
        elEgress.style.color = '#ef4444';
      }
    }
    if (elBypass) {
      elBypass.textContent = gateState.directBypassBlocked ? 'BLOCKED' : 'LEAK_DETECTED';
      elBypass.style.color = gateState.directBypassBlocked ? '#4ade80' : '#ef4444';
    }
    if (elReasons) {
      const reasons = (gateState.reasons && gateState.reasons.length > 0) ? gateState.reasons.join(', ') : 'NONE';
      elReasons.textContent = reasons;
      elReasons.style.color = (reasons === 'NONE' || gateState.ready) ? '#4ade80' : '#ef4444';
    }
  }

  async function _triggerRegistrarBatDownload(btnEl) {
    const fb = document.getElementById('priv-relay-registrar-feedback');
    const prevText = btnEl ? btnEl.textContent : '';
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ 생성 중...'; }
    const extId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || 'cpfhndadffgodcbbckeanecgmcflelji';
    const res = await _sendBg({ action: 'DOWNLOAD_PRIVACY_RELAY_REGISTRAR', extensionId: extId });
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = prevText; }

    if (res && res.success && res.batContent) {
      try {
        const filename = res.filename || 'XPIDER_GMaps_Register_Privacy_Relay.bat';
        const blob = new Blob([res.batContent], { type: 'text/plain;charset=utf-8' });
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = blobUrl;
        a.download = filename;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
      } catch (_) {}
      if (fb) {
        fb.style.display = 'block';
        fb.style.color = '#86efac';
        fb.textContent = '✅ XPIDER_GMaps_Register_Privacy_Relay.bat 다운로드 완료! 파일을 1회 더블클릭 실행 후 [상태 확인]을 누르세요.';
      }
    } else if (fb) {
      fb.style.display = 'block';
      fb.style.color = '#fca5a5';
      fb.textContent = `❌ 등록 파일 생성 실패: ${(res && res.error) || 'UNKNOWN'}`;
    }
  }

  async function _copyRegistrarPowerShellCmd(btnEl) {
    const fb = document.getElementById('priv-relay-registrar-feedback');
    const extId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || 'cpfhndadffgodcbbckeanecgmcflelji';
    const res = await _sendBg({ action: 'DOWNLOAD_PRIVACY_RELAY_REGISTRAR', extensionId: extId, mode: 'copy_only' });
    if (res && res.success && res.oneLinePsCmd) {
      try {
        await navigator.clipboard?.writeText(res.oneLinePsCmd);
        if (btnEl) {
          const orig = btnEl.textContent;
          btnEl.textContent = '✅ 복사됨!';
          setTimeout(() => { btnEl.textContent = orig; }, 1800);
        }
        if (fb) {
          fb.style.display = 'block';
          fb.style.color = '#38bdf8';
          fb.textContent = '📋 PowerShell 명령 복사 완료! Win+R 또는 PowerShell에 붙여넣고 Enter를 누르세요.';
        }
      } catch (_) {
        prompt('Copy and run in Win+R / PowerShell:', res.oneLinePsCmd);
      }
    }
  }

  function _updateRelayAuthHint(showAuthError) {
    const hintBox = document.getElementById('priv-relay-auth-hint');
    const originEl = document.getElementById('priv-relay-ext-origin');
    const copyBtn = document.getElementById('priv-relay-copy-origin-btn');
    const dlBtn = document.getElementById('priv-relay-download-registrar-btn');
    const copyPsBtn = document.getElementById('priv-relay-copy-ps-btn');
    if (!hintBox) return;

    const extId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) ? chrome.runtime.id : 'cpfhndadffgodcbbckeanecgmcflelji';
    const originStr = `chrome-extension://${extId}/`;
    if (originEl) originEl.textContent = originStr;
    if (copyBtn && !copyBtn._bound) {
      copyBtn._bound = true;
      copyBtn.onclick = () => {
        try {
          navigator.clipboard?.writeText(originStr);
          copyBtn.textContent = '복사됨!';
          setTimeout(() => { copyBtn.textContent = 'Origin 복사'; }, 1500);
        } catch (_) {
          prompt('Copy Extension Origin:', originStr);
        }
      };
    }
    if (dlBtn && !dlBtn._bound) {
      dlBtn._bound = true;
      dlBtn.onclick = () => _triggerRegistrarBatDownload(dlBtn);
    }
    if (copyPsBtn && !copyPsBtn._bound) {
      copyPsBtn._bound = true;
      copyPsBtn.onclick = () => _copyRegistrarPowerShellCmd(copyPsBtn);
    }
    hintBox.style.display = showAuthError ? 'block' : 'none';
  }

  // ─── Privacy Status Card Renderer ────────────────────────────────────────
  function _updatePrivacyCardUI(pf) {
    if (!pf) return;
    const elEn = document.getElementById('priv-card-enabled');
    const elTr = document.getElementById('priv-card-transport');
    const elFc = document.getElementById('priv-card-fail-closed');
    const elWb = document.getElementById('priv-card-webrtc');
    const elFb = document.getElementById('priv-card-fallback');
    const elEg = document.getElementById('priv-card-egress');
    const elDn = document.getElementById('priv-card-dns');
    const elIp = document.getElementById('priv-card-ipv6');
    const elLc = document.getElementById('priv-card-last-check');

    let transportLabel = 'BLOCKED';
    let transportColor = '#f87171';
    const mode = pf.mode || '';

    if (mode === 'EXTERNAL_VPN_MONITOR' || mode === 'SYSTEM_VPN') {
      transportLabel = 'EXTERNAL VPN MONITORED (not enforced)';
      transportColor = '#fde047';
    } else if (mode === 'SOCKS5' || mode === 'HTTPS_PROXY') {
      transportLabel = pf.ready ? 'MANAGED PROXY ENFORCED' : 'MANAGED PROXY (UNVERIFIED)';
      transportColor = pf.ready ? '#4ade80' : '#f87171';
    } else if (mode === 'PRIVACY_RELAY') {
      transportLabel = pf.ready ? 'PRIVACY RELAY ENFORCED' : 'PRIVACY RELAY (OFFLINE/UNVERIFIED)';
      transportColor = pf.ready ? '#4ade80' : '#f87171';
    } else if (mode === 'DIRECT') {
      transportLabel = 'DIRECT (PRIVACY OFF)';
      transportColor = '#94a3b8';
    }

    const isProvisional = Boolean(pf.provisional || pf.verifying);

    if (elTr) {
      elTr.textContent = isProvisional ? 'VERIFYING READINESS...' : transportLabel;
      elTr.style.color = isProvisional ? '#38bdf8' : transportColor;
    }

    if (elEn) {
      if (isProvisional) {
        elEn.textContent = 'VERIFYING...';
        elEn.style.color = '#38bdf8';
      } else if (pf.ready) {
        elEn.textContent = 'ON (READY)';
        elEn.style.color = '#4ade80';
      } else if (mode === 'EXTERNAL_VPN_MONITOR' || mode === 'SYSTEM_VPN') {
        elEn.textContent = pf.failClosed ? 'BLOCKED — TRANSPORT NOT ENFORCED' : 'MONITORED ONLY';
        elEn.style.color = pf.failClosed ? '#f87171' : '#fde047';
      } else {
        elEn.textContent = pf.failureReason ? `BLOCKED (${pf.failureReason})` : 'NOT READY';
        elEn.style.color = '#f87171';
      }
    }

    if (elFc) elFc.textContent = pf.failClosed ? 'ON' : 'OFF';
    if (elWb) {
      elWb.textContent = pf.webrtcGuard || 'UNKNOWN';
      elWb.style.color = pf.webrtcGuard === 'PASS' ? '#4ade80' : '#f87171';
    }
    if (elFb) {
      elFb.textContent = pf.directFallbackBlocked || 'UNKNOWN';
      elFb.style.color = pf.directFallbackBlocked === 'BLOCKED' ? '#4ade80' : (pf.directFallbackBlocked === 'UNVERIFIED' ? '#fde047' : '#f87171');
    }
    if (elEg) {
      elEg.textContent = pf.egressCheck || 'UNKNOWN';
      elEg.style.color = pf.egressCheck === 'PASS' ? '#4ade80' : (pf.egressCheck === 'FAIL' ? '#f87171' : '#fde047');
    }
    if (elDn) {
      const isPass = pf.dnsPrivacy === 'PASS' || pf.dnsPrivacy === 'VERIFIED_REMOTE_PROXY_CONNECT';
      elDn.textContent = isPass ? 'PASS' : (pf.dnsPrivacy || 'UNKNOWN');
      elDn.style.color = isPass ? '#4ade80' : '#94a3b8';
    }
    if (elIp) {
      const isProt = pf.ipv6Protection === 'PROTECTED' || pf.ipv6Protection === 'VERIFIED_IPV6_DISABLED_AND_PROXY_BLOCKED' || pf.ipv6Protection === 'IPV6_ROUTE_ACTIVE_BLOCKED_AT_PROXY';
      elIp.textContent = isProt ? 'PROTECTED' : (pf.ipv6Protection || 'UNKNOWN');
      elIp.style.color = isProt ? '#4ade80' : '#94a3b8';
    }
    if (elLc) elLc.textContent = pf.lastCheck ? new Date(pf.lastCheck).toLocaleTimeString() : 'Never';

    const reasonStr = String(pf.failureReason || '');
    if (pf.ready) {
      _updateRelayAuthHint(false);
    } else if (reasonStr.includes('UNAUTHORIZED') || reasonStr.includes('401') || reasonStr.includes('TOKEN')) {
      _updateRelayAuthHint(true);
    }

    if (typeof window.checkAndRefreshPrivacyReadinessHUD === 'function') {
      window.checkAndRefreshPrivacyReadinessHUD();
    }
  }

  // ─── Residential Proxy Feedback & State Renderer ─────────────────────────
  function _setResidentialFeedback(kind, msg) {
    const box = document.getElementById('residential-toggle-feedback');
    if (!box) return;
    if (!msg) {
      box.style.display = 'none';
      box.textContent = '';
      return;
    }
    box.style.display = 'block';
    box.style.background = kind === 'error' ? 'rgba(239,68,68,0.16)' : (kind === 'warn' ? 'rgba(245,158,11,0.16)' : 'rgba(34,197,94,0.14)');
    box.style.border = '1px solid ' + (kind === 'error' ? '#ef4444' : (kind === 'warn' ? '#f59e0b' : '#22c55e'));
    box.style.color = kind === 'error' ? '#fca5a5' : (kind === 'warn' ? '#fde047' : '#86efac');
    box.textContent = msg;
  }

  function _renderDecodoUsageUI(usage) {
    const sumEl = document.getElementById('decodo-usage-summary');
    const barWrap = document.getElementById('decodo-usage-bar-wrap');
    const barEl = document.getElementById('decodo-usage-bar');
    const metaEl = document.getElementById('decodo-usage-meta');
    const compactPill = document.getElementById('decodo-usage-pill-compact');
    const dashLink = document.getElementById('decodo-dashboard-link');
    if (!usage) return;
    if (dashLink && usage.dashboardUrl) dashLink.href = usage.dashboardUrl;

    if (usage.isLive && Number.isFinite(usage.planTrafficGb) && Number.isFinite(usage.remainingTrafficGb)) {
      const pct = Number(usage.remainingPct || 0);
      const planStr = Number(usage.planTrafficGb).toFixed(2);
      const usedStr = Number(usage.usedTrafficGb || 0).toFixed(2);
      const remStr = Number(usage.remainingTrafficGb).toFixed(2);
      const warnPrefix = usage.status === 'TRAFFIC_EXHAUSTED'
        ? '⚠️ [TRAFFIC EXHAUSTED] '
        : (usage.status === 'PLAN_EXPIRED' ? '⚠️ [PLAN EXPIRED] ' : '');
      if (sumEl) {
        sumEl.style.color = usage.remainingTrafficGb <= 0 || usage.status === 'PLAN_EXPIRED' ? '#fca5a5' : '#86efac';
        sumEl.textContent = `${warnPrefix}Plan: ${planStr} GB | Used: ${usedStr} GB | Remaining: ${remStr} GB (${pct.toFixed(1)}%)`;
      }
      if (barWrap && barEl) {
        barWrap.style.display = 'block';
        barEl.style.width = `${Math.max(0, Math.min(100, pct))}%`;
        barEl.style.background = pct <= 5 ? '#ef4444' : (pct <= 20 ? '#f59e0b' : '#22c55e');
      }
      if (metaEl) {
        const parts = [
          `Source: ${usage.source || 'Decodo API'}`,
          usage.scope ? `Scope: ${usage.scope}` : null,
          usage.expiresAt ? `Expiry: ${String(usage.expiresAt).slice(0, 10)}` : null,
          usage.resetAt ? `Reset: ${String(usage.resetAt).slice(0, 10)}` : null,
          usage.lastUpdatedAt ? `Updated: ${new Date(usage.lastUpdatedAt).toLocaleTimeString()}` : null
        ].filter(Boolean);
        metaEl.textContent = parts.join(' · ');
      }
      if (compactPill) {
        compactPill.textContent = `잔여: ${remStr}GB (${pct.toFixed(0)}%)`;
        compactPill.style.color = usage.remainingTrafficGb <= 0 ? '#ef4444' : '#86efac';
      }
    } else {
      const statusTag = usage.status === 'API_KEY_NOT_CONFIGURED' ? 'API KEY NEEDED' : (usage.status || 'USAGE_UNAVAILABLE');
      if (sumEl) {
        sumEl.style.color = (usage.status === 'AUTH_INVALID' || usage.status === 'RATE_LIMITED') ? '#fca5a5' : '#cbd5e1';
        sumEl.textContent = `USAGE UNAVAILABLE (${statusTag})`;
      }
      if (barWrap) barWrap.style.display = 'none';
      if (metaEl) {
        const lastOk = usage.lastSuccessAt ? ` (마지막 성공: ${new Date(usage.lastSuccessAt).toLocaleTimeString()})` : '';
        metaEl.textContent = (usage.koreanReason || '잔여 트래픽을 확인할 수 없습니다.') + lastOk;
      }
      if (compactPill) {
        compactPill.textContent = usage.status === 'API_KEY_NOT_CONFIGURED' ? 'API키 미등록' : '잔여: 미확인';
        compactPill.style.color = '#94a3b8';
      }
    }
  }

  function _renderResidentialControlState(data) {
    if (!data) return;
    const decodo = data.decodoResidential || {};
    const selected = Boolean(data.residentialProxySelected);
    _lastKnownResidentialSelected = selected;

    const tMain = document.getElementById('residential-proxy-toggle');
    const tCompact = document.getElementById('residential-proxy-toggle-compact');
    const onOffTxt = document.getElementById('residential-toggle-onoff-text');
    const badgeMain = document.getElementById('residential-proxy-state-badge');
    const badgeCompact = document.getElementById('residential-proxy-badge-compact');
    const localRelayEl = document.getElementById('res-status-local-relay');
    const protEgressEl = document.getElementById('res-status-protected-egress');

    if (tMain && !tMain.disabled) tMain.checked = selected;
    if (tCompact && !tCompact.disabled) tCompact.checked = selected;
    if (onOffTxt) {
      onOffTxt.textContent = selected ? 'ON' : 'OFF';
      onOffTxt.style.color = selected ? '#a78bfa' : '#94a3b8';
    }

    const decStatus = String(decodo.status || '');
    const is407 = decStatus === 'BLOCKED_HTTP_407' || decStatus === 'AUTH_FAILED' || decStatus.includes('407');
    const isResVerified = selected && (decStatus.startsWith('CONNECTED') || decStatus === 'IN_USE');
    const localReady = Boolean(data.localRelayReady ?? data.relayReady);
    const relayAuthRequired = Boolean(data.relayAuthRequired || data.activeRoute?.status === 'AUTH_REQUIRED');
    const relayForbiddenOrigin = Boolean(data.relayForbiddenOrigin || data.activeRoute?.status === 'FORBIDDEN_ORIGIN');
    const proxyOwnershipConflict = Boolean(data.proxyOwnershipConflict || data.activeRoute?.status === 'OWNERSHIP_CONFLICT');
    const protVerified = localReady && !proxyOwnershipConflict && !relayForbiddenOrigin && Boolean(data.protectedEgressVerified);

    if (relayAuthRequired) _updateRelayAuthHint(true);
    else if (localReady) _updateRelayAuthHint(false);

    let label = data.residentialStatusLabel;
    let color = '#94a3b8';
    if (proxyOwnershipConflict) {
      label = 'PROXY OWNED BY OTHER EXTENSION';
      color = '#ef4444';
    } else if (!localReady && relayForbiddenOrigin) {
      label = 'RESIDENTIAL: FORBIDDEN (403)';
      color = '#ef4444';
    } else if (!localReady && relayAuthRequired) {
      label = 'RESIDENTIAL: UNAUTH (401)';
      color = '#fbbf24';
    } else if (!selected) {
      label = protVerified ? 'RESIDENTIAL: OFF · PROTECTED EGRESS' : 'RESIDENTIAL: OFF · PRIVACY BLOCKED';
      color = protVerified ? '#38bdf8' : '#ef4444';
    } else if (isResVerified) {
      label = 'RESIDENTIAL: ON · VERIFIED';
      color = '#22c55e';
    } else if (is407) {
      const cls407 = data.http407Classification === 'TRAFFIC_EXHAUSTED' ? 'TRAFFIC EXHAUSTED' : 'HTTP_407';
      label = `RESIDENTIAL: ON · BLOCKED (${cls407})`;
      color = '#ef4444';
    } else {
      label = `RESIDENTIAL: ON · BLOCKED (${decStatus || 'UNVERIFIED'})`;
      color = '#eab308';
    }

    if (badgeMain) {
      badgeMain.textContent = label;
      badgeMain.style.color = color;
    }
    if (badgeCompact) {
      badgeCompact.textContent = label.replace('RESIDENTIAL: ', '');
      badgeCompact.style.color = color;
    }
    if (localRelayEl) {
      localRelayEl.textContent = localReady
        ? 'LOCAL RELAY: READY'
        : (relayForbiddenOrigin
            ? 'LOCAL RELAY: FORBIDDEN (403)'
            : (relayAuthRequired ? 'LOCAL RELAY: UNAUTH (401)' : 'LOCAL RELAY: BLOCKED/OFFLINE'));
      localRelayEl.style.color = localReady ? '#22c55e' : (relayAuthRequired ? '#fbbf24' : '#ef4444');
    }
    if (protEgressEl) {
      protEgressEl.textContent = protVerified
        ? 'PROTECTED EGRESS: VERIFIED'
        : (proxyOwnershipConflict
            ? 'PROTECTED EGRESS: PROXY CONFLICT'
            : (relayForbiddenOrigin
                ? 'PROTECTED EGRESS: FORBIDDEN (403)'
                : (relayAuthRequired ? 'PROTECTED EGRESS: UNVERIFIED' : 'PROTECTED EGRESS: BLOCKED')));
      protEgressEl.style.color = protVerified ? '#22c55e' : (relayAuthRequired ? '#fbbf24' : '#f87171');
    }
    if (selected && is407) {
      const msg407 = data.http407Classification === 'TRAFFIC_EXHAUSTED'
        ? '⛔ Decodo HTTP 407 (트래픽 소진 확인됨): 플랜 충전 또는 Residential OFF(DigitalOcean 보호 릴레이 전환)가 필요합니다.'
        : '⛔ Decodo HTTP 407 (인증 오류 또는 한도 확인 필요): 자격증명·잔여량을 확인하거나 Residential OFF로 보호 릴레이 전환하세요.';
      _setResidentialFeedback('error', msg407);
    }
  }

  // ─── Live Egress IP Monitor (Compact + 5-Row Settings Table) ─────────────
  window.updateEgressIpMonitorUI = function (data) {
    if (!data) return;
    _lastEgressData = data;
    const showExact = localStorage.getItem('xpider_show_exact_ip') === 'true';

    const dot = document.getElementById('egress-status-dot');
    const routeLabel = document.getElementById('egress-route-label');
    const ipVal = document.getElementById('egress-ip-val');
    const toggleBtn = document.getElementById('egress-ip-toggle-btn');

    const route = data.activeRoute?.route || 'UNKNOWN';
    const routeStatus = data.activeRoute?.status || 'UNKNOWN';
    const bExit = data.browserExit || {};
    const decodo = data.decodoResidential || {};
    const dOcean = data.digitalOcean || {};
    const rawIsp = data.rawIspWan || {};

    const isRouteVerified = routeStatus === 'VERIFIED' && bExit.status === 'BROWSER_VERIFIED';
    const isDegraded = routeStatus !== 'VERIFIED' || bExit.status === 'COMPANION_PROBE_ONLY' || bExit.status === 'CANARY_FAILED' || bExit.status === 'PROXY_NOT_ENFORCED' || bExit.status === 'DO_NODE_ONLY_NOT_DECODO';
    const isBlocked = bExit.status === 'BLOCKED_HTTP_407' || decodo.status === 'BLOCKED_HTTP_407' || decodo.status === 'AUTH_FAILED';
    const decodoStatusStr = String(decodo.status || '');
    const decodoIsGood = decodoStatusStr.startsWith('CONNECTED') || decodoStatusStr === 'IN_USE';
    const decodoInactive = !decodoStatusStr || ['NOT_SELECTED', 'OFF_BY_OWNER', 'NOT_CONFIGURED', 'UNCONFIGURED'].includes(decodoStatusStr);
    const decodoSelectedUnverified = !decodoInactive && !decodoIsGood && !isBlocked;

    if (dot) {
      if (isBlocked) {
        dot.style.background = '#ef4444';
        dot.title = 'Route blocked / 407 error';
      } else if (decodoSelectedUnverified) {
        dot.style.background = '#eab308';
        dot.title = 'Decodo selected but upstream not freshly verified';
      } else if (isRouteVerified) {
        dot.style.background = '#22c55e';
        dot.title = 'Route verified';
      } else if (isDegraded) {
        dot.style.background = '#eab308';
        dot.title = 'Route degraded / unverified';
      } else {
        dot.style.background = '#94a3b8';
        dot.title = 'Route unknown';
      }
    }

    if (routeLabel) {
      routeLabel.textContent = 'ROUTE: ' + route;
      routeLabel.style.color = isRouteVerified ? '#38bdf8' : (isBlocked ? '#f87171' : '#cbd5e1');
    }

    const activeDisplayIp = showExact
      ? (bExit.observedIp || data.activeRoute?.egressIp || '...')
      : (bExit.observedIpMasked || data.activeRoute?.egressIpMasked || '...');
    if (ipVal) ipVal.textContent = activeDisplayIp;

    if (toggleBtn) {
      toggleBtn.textContent = showExact ? '🔒' : '👁️';
      toggleBtn.title = showExact ? 'Mask exact IPs' : 'Show exact IPs';
    }

    const tableToggleBtn = document.getElementById('egress-table-toggle-ip-btn');
    if (tableToggleBtn) tableToggleBtn.textContent = showExact ? '🔒 Mask IPs' : '👁️ Show Exact';

    const rBrowserStatus = document.getElementById('row-browser-status');
    const rBrowserIp = document.getElementById('row-browser-ip');
    const rBrowserSource = document.getElementById('row-browser-source');
    if (rBrowserStatus) {
      rBrowserStatus.textContent = bExit.status || 'UNKNOWN';
      rBrowserStatus.style.color = bExit.status === 'BROWSER_VERIFIED' ? '#22c55e' : (bExit.status === 'COMPANION_PROBE_ONLY' ? '#eab308' : (bExit.status === 'BLOCKED_HTTP_407' ? '#ef4444' : '#94a3b8'));
    }
    if (rBrowserIp) rBrowserIp.textContent = showExact ? (bExit.observedIp || 'UNKNOWN') : (bExit.observedIpMasked || 'UNKNOWN');
    if (rBrowserSource) rBrowserSource.textContent = 'source: ' + (bExit.source || 'NONE');

    const rDecodoStatus = document.getElementById('row-decodo-status');
    const rDecodoIp = document.getElementById('row-decodo-ip');
    const rDecodoSource = document.getElementById('row-decodo-source');
    if (rDecodoStatus) {
      rDecodoStatus.textContent = decodo.status || 'NOT_CONFIGURED';
      rDecodoStatus.style.color = decodoIsGood ? '#22c55e' : (String(decodo.status).includes('407') || decodo.status === 'AUTH_FAILED' ? '#ef4444' : (decodoSelectedUnverified ? '#eab308' : '#94a3b8'));
    }
    if (rDecodoIp) rDecodoIp.textContent = showExact ? (decodo.observedIp || 'NONE') : (decodo.observedIpMasked || 'NONE');
    if (rDecodoSource) rDecodoSource.textContent = 'source: ' + (decodo.source || 'UPSTREAM_PROBE') + (decodo.inUse ? ' (IN USE)' : '');

    const rDoStatus = document.getElementById('row-do-status');
    const rDoIp = document.getElementById('row-do-ip');
    const rDoSource = document.getElementById('row-do-source');
    if (rDoStatus) {
      rDoStatus.textContent = dOcean.status || 'CONFIGURED';
      rDoStatus.style.color = dOcean.status === 'HEALTHY' ? '#22c55e' : '#94a3b8';
    }
    if (rDoIp) rDoIp.textContent = showExact ? (dOcean.configuredIp || 'NONE') : (dOcean.configuredIpMasked || 'NONE');
    if (rDoSource) rDoSource.textContent = 'source: ' + (dOcean.source || 'NODE_CONFIG');

    const rIspStatus = document.getElementById('row-isp-status');
    if (rIspStatus) rIspStatus.textContent = rawIsp.status || 'UNKNOWN / NOT SAFELY MEASURED';

    const rRouteVal = document.getElementById('row-route-val');
    const rRouteStatus = document.getElementById('row-route-status');
    const rRouteChecked = document.getElementById('row-route-checked');
    if (rRouteVal) {
      rRouteVal.textContent = route;
      rRouteVal.style.color = isRouteVerified ? '#38bdf8' : '#94a3b8';
    }
    if (rRouteStatus) {
      rRouteStatus.textContent = routeStatus;
      rRouteStatus.style.color = isRouteVerified ? '#22c55e' : (isBlocked ? '#ef4444' : '#eab308');
    }
    if (rRouteChecked) {
      rRouteChecked.textContent = data.activeRoute?.checkedAt ? new Date(data.activeRoute.checkedAt).toLocaleTimeString() : 'Never';
    }

    _renderResidentialControlState(data);
    if (data.decodoUsage) _renderDecodoUsageUI(data.decodoUsage);
  };

  // ─── Readiness HUD & Reconciliation ──────────────────────────────────────
  window.checkAndRefreshPrivacyReadinessHUD = async function () {
    try {
      const privPill = document.getElementById('privacy-ready-pill');
      if (!privPill) return;
      const st = await chrome.storage.local.get(['xpider_privacy_config', 'xpider_run_scoped_direct_privacy']);
      const privCfg = st.xpider_privacy_config || {};
      const isStrict = privCfg.failClosed !== false;
      const isDirectOverride = Boolean(_runScopedDirectOverride || st.xpider_run_scoped_direct_privacy);

      const ind = document.getElementById('privacy-override-indicator');
      if (ind) {
        ind.style.display = isDirectOverride ? 'flex' : 'none';
        ind.classList.toggle('hidden', !isDirectOverride);
      }

      const quickConnectBtn = document.getElementById('privacy-quick-connect-btn');
      if (quickConnectBtn && !quickConnectBtn._bound) {
        quickConnectBtn._bound = true;
        quickConnectBtn.onclick = () => _triggerRegistrarBatDownload(quickConnectBtn);
      }

      if (isDirectOverride) {
        privPill.textContent = '⚡ 보안 임시 해제 (이번 실행만)';
        privPill.style.color = '#fde047';
        if (quickConnectBtn) quickConnectBtn.style.display = 'none';
        return;
      }

      if (privCfg.enabled === false || (!isStrict && privCfg.transportMode === 'DIRECT')) {
        privPill.textContent = '🛡️ 보안 꺼짐 (직접 연결)';
        privPill.style.color = '#38bdf8';
        if (quickConnectBtn) quickConnectBtn.style.display = 'none';
        return;
      }

      const res = await _sendBg({ action: 'GET_PRIVACY_GATEWAY_STATE' });
      if (!res || !res.success) {
        privPill.textContent = '🛡️ 보안 연결 필요';
        privPill.style.color = '#f87171';
        if (quickConnectBtn) quickConnectBtn.style.display = 'block';
        return;
      }
      if (res.state?.egressMonitor) {
        window.updateEgressIpMonitorUI(res.state.egressMonitor);
      }
      if (res.state?.isGateReady) {
        privPill.textContent = '🛡️ 보안 연결됨 (보호 중)';
        privPill.style.color = '#22c55e';
        if (quickConnectBtn) quickConnectBtn.style.display = 'none';
      } else if (res.state?.lastPreflight?.verifying || res.state?.lastPreflight?.provisional) {
        privPill.textContent = '🛡️ 보안 확인 중...';
        privPill.style.color = '#38bdf8';
      } else {
        const reason = String(res.state?.failureReason || 'RELAY_OFFLINE');
        const needsAuth = reason.includes('UNAUTHORIZED') || reason.includes('401') || reason.includes('TOKEN') || reason.includes('NATIVE');
        privPill.textContent = needsAuth ? '🛡️ 최초 1회 연결 필요' : '🛡️ 보안 연결 대기 (오프라인)';
        privPill.style.color = needsAuth ? '#fbbf24' : '#f87171';
        if (quickConnectBtn) quickConnectBtn.style.display = needsAuth ? 'block' : 'none';
      }
    } catch (_) {}
  };

  window.reconcilePrivacyReadiness = async function (options = {}) {
    const force = Boolean(options.force);
    const now = Date.now();
    if (_isPrivacyReconciling) return;
    if (!force && (now - _lastPrivacyReconciliationTs < 4000)) return;

    _isPrivacyReconciling = true;
    _lastPrivacyReconciliationTs = now;

    try {
      const privData = await chrome.storage.local.get(['xpider_privacy_config']);
      const privCfg = privData.xpider_privacy_config || {};
      const isStrict = privCfg.failClosed !== false;
      const transportMode = privCfg.transportMode || 'PRIVACY_RELAY';

      if (privCfg.enabled === false || !isStrict) {
        await window.checkAndRefreshPrivacyReadinessHUD();
        return;
      }

      if (transportMode === 'PRIVACY_RELAY') {
        const preflightRes = await Promise.race([
          _sendBg({ action: 'RUN_PRIVACY_PREFLIGHT', options: { autoStart: false } }),
          new Promise((resolve) => setTimeout(() => resolve({ success: false, error: 'PREFLIGHT_TIMEOUT' }), 4500))
        ]);

        if (preflightRes && preflightRes.success && preflightRes.preflight) {
          _updatePrivacyCardUI(preflightRes.preflight);
        } else {
          const failReason = preflightRes?.preflight?.failureReason || preflightRes?.error || 'RELAY_NOT_READY';
          _updatePrivacyCardUI(preflightRes?.preflight || {
            ready: false,
            mode: 'PRIVACY_RELAY',
            failClosed: true,
            webrtcGuard: 'PASS',
            directFallbackBlocked: 'BLOCKED',
            egressCheck: 'FAIL',
            lastCheck: new Date().toISOString(),
            failureReason: failReason
          });
        }
        await window.checkAndRefreshPrivacyReadinessHUD();
      }
    } catch (err) {
      _log(`Reconcile error: ${err.message}`, 'warn');
    } finally {
      _isPrivacyReconciling = false;
    }
  };

  // ─── Actionable Privacy Block Decision Modal & Fail-Closed Action Gate ───
  window.showPrivacyBlockDecisionModal = function (data = {}) {
    const { reason, userMessage, actionSection, onRetry, onOverride } = data;
    const modal = document.getElementById('privacy-block-modal-overlay');
    if (!modal) {
      alert(`🛡️ PRIVACY GATE BLOCKED START\n\n${userMessage || reason}\n\nReason: ${reason}`);
      return;
    }

    const msgEl = document.getElementById('privacy-block-modal-msg');
    if (msgEl) msgEl.textContent = userMessage || 'Strict Privacy is ON, but no healthy enforced transport was verified.';
    const codeEl = document.getElementById('privacy-block-reason-code');
    if (codeEl) codeEl.textContent = `Reason Code: ${reason || 'PRIVACY_START_BLOCKED'}`;

    const btnRegBat = document.getElementById('privacy-block-action-register-bat');
    const btnSetup = document.getElementById('privacy-block-action-setup-egress');
    const btnOverride = document.getElementById('privacy-block-action-override');
    const btnRetry = document.getElementById('privacy-block-action-retry');
    const btnSettings = document.getElementById('privacy-block-action-settings');
    const btnCancel = document.getElementById('privacy-block-action-cancel');

    if (btnRegBat) {
      const rStr = String(reason || '');
      const showReg = rStr.includes('UNAUTHORIZED') || rStr.includes('401') || rStr.includes('NATIVE_HOST') || rStr.includes('TOKEN');
      btnRegBat.style.display = showReg ? 'block' : 'none';
      btnRegBat.onclick = () => _triggerRegistrarBatDownload(btnRegBat);
    }

    if (btnSetup) {
      btnSetup.onclick = () => {
        _closeModal(modal);
        if (typeof window.openPrivateEgressWizard === 'function') window.openPrivateEgressWizard();
      };
    }

    if (btnOverride) {
      btnOverride.onclick = async () => {
        _closeModal(modal);
        _runScopedDirectOverride = true;
        await _sendBg({ action: 'SET_RUN_SCOPED_DIRECT_PRIVACY', enabled: true });
        await window.checkAndRefreshPrivacyReadinessHUD();
        if (typeof onOverride === 'function') onOverride();
      };
    }

    if (btnRetry) {
      btnRetry.onclick = async () => {
        _closeModal(modal);
        if (typeof onRetry === 'function') onRetry();
      };
    }

    if (btnSettings) {
      btnSettings.onclick = () => {
        _closeModal(modal);
        _openPrivacySettingsSection(actionSection || 'privacy-gateway-group');
      };
    }

    if (btnCancel) {
      btnCancel.onclick = () => _closeModal(modal);
    }

    _openModal(modal);
  };

  window.clearRunScopedPrivacyOverride = async function () {
    _runScopedDirectOverride = false;
    await _sendBg({ action: 'SET_RUN_SCOPED_DIRECT_PRIVACY', enabled: false });
    try {
      const st = await chrome.storage.local.get(['xpider_privacy_config']);
      const cfg = st.xpider_privacy_config || {};
      if (cfg.keepPrivacyRelayEnforcedBetweenCampaigns === false) {
        await _sendBg({ action: 'RESTORE_PRIVACY_SETTINGS' });
      }
    } catch (_) {}
    await window.checkAndRefreshPrivacyReadinessHUD();
  };

  /**
   * Authoritative Fail-Closed Privacy Gate before starting Stage 1, Stage 2, or AutoCruiser Pro.
   */
  window.ensurePrivacyBeforeAction = async function (context, onProceed) {
    try {
      const st = await chrome.storage.local.get(['xpider_privacy_config', 'xpider_run_scoped_direct_privacy']);
      const cfg = st.xpider_privacy_config || {};
      const enabled = cfg.enabled !== false;
      const failClosed = cfg.failClosed !== false;
      const transportMode = cfg.transportMode || 'PRIVACY_RELAY';

      if (_runScopedDirectOverride || st.xpider_run_scoped_direct_privacy) {
        return onProceed();
      }

      if (!enabled && !failClosed) {
        return onProceed();
      }
      if (!failClosed && transportMode === 'DIRECT') {
        return onProceed();
      }

      // Layer 1: Ensure enforced transport (auto-starts companion if PRIVACY_RELAY & applies proxy + WebRTC guard)
      const prep = await _sendBg({ action: 'ENSURE_ENFORCED_PRIVACY_FOR_START', options: { context } });
      const prepRes = prep && prep.success && prep.result ? prep.result : null;

      if (prepRes && prepRes.ready) {
        // Layer 2: Authoritative contemporaneous egress enforcement check
        const assertRes = await _sendBg({ action: 'ASSERT_PRIVACY_TRANSPORT_READY', context });
        if (assertRes && assertRes.ready) {
          await window.checkAndRefreshPrivacyReadinessHUD();
          return onProceed();
        }
        const assertReason = (assertRes && assertRes.reason) || 'PRIVACY_TRANSPORT_NOT_VERIFIED';
        window.showPrivacyBlockDecisionModal({
          reason: assertReason,
          userMessage: `Fail-Closed Privacy Gate blocked "${context}" because protected egress could not be verified.`,
          onRetry: () => window.ensurePrivacyBeforeAction(context, onProceed),
          onOverride: () => onProceed()
        });
        return;
      }

      const failReason = (prepRes && (prepRes.failureReason || prepRes.reason)) || (prep && prep.error) || 'PRIVACY_RELAY_OFFLINE';
      let userMessage = 'Strict Fail-Closed Privacy is active, but Privacy Relay / protected transport is not ready.';
      if (String(failReason).includes('407')) {
        userMessage = 'Decodo Residential Proxy returned HTTP 407 (Auth / Traffic Exhausted). Top up traffic or switch Residential OFF to use DigitalOcean protected relay.';
      } else if (String(failReason).includes('PHYSICAL_GATE')) {
        userMessage = 'Physical Router Security Gate failed verification. Verify your Opal router VPN & kill switch.';
      } else if (String(failReason).includes('NO_EGRESS_NODES') || String(failReason).includes('NO_NODES')) {
        userMessage = 'Privacy Relay Companion is running, but no egress nodes are configured yet. Launch Setup Wizard or add a proxy node.';
      } else if (String(failReason).includes('EXTERNAL_VPN') || String(failReason).includes('NOT_ENFORCED')) {
        userMessage = 'External VPN Monitor cannot enforce browser routing in Strict Fail-Closed mode. Select Privacy Relay or Managed Proxy.';
      }

      await window.checkAndRefreshPrivacyReadinessHUD();
      window.showPrivacyBlockDecisionModal({
        reason: failReason,
        userMessage,
        onRetry: () => window.ensurePrivacyBeforeAction(context, onProceed),
        onOverride: () => onProceed()
      });
    } catch (err) {
      window.showPrivacyBlockDecisionModal({
        reason: err.message || 'PRIVACY_GATE_EXCEPTION',
        userMessage: 'Unexpected error while verifying Privacy Gateway.',
        onRetry: () => window.ensurePrivacyBeforeAction(context, onProceed),
        onOverride: () => onProceed()
      });
    }
  };

  // ─── Collect & Save Privacy Gateway Config from Settings UI ──────────────
  window.savePrivacyGatewayFromSettings = async function () {
    const privToggle = document.getElementById('privacy-gateway-toggle');
    const privModeSelect = document.getElementById('privacy-transport-mode-select');
    const privFailClosedToggle = document.getElementById('privacy-fail-closed-toggle');
    const privKeepRelayToggle = document.getElementById('privacy-keep-relay-enforced-toggle');
    const privHostEl = document.getElementById('privacy-proxy-host');
    const privPortEl = document.getElementById('privacy-proxy-port');
    const privUserEl = document.getElementById('privacy-proxy-user');
    const privPassEl = document.getElementById('privacy-proxy-pass');
    const privRememberEl = document.getElementById('privacy-proxy-remember-pass');
    const privVpnCheckbox = document.getElementById('privacy-vpn-confirm-checkbox');
    const privVpnBadge = document.getElementById('privacy-vpn-status-badge');
    const privRelayModeEl = document.getElementById('privacy-relay-mode-select');
    const privPhysGateToggle = document.getElementById('physical-gate-toggle');

    const modeVal = privModeSelect ? privModeSelect.value : 'PRIVACY_RELAY';
    const isVpnConfirmed = Boolean((privVpnBadge && privVpnBadge.textContent.includes('CONFIRMED')) || (privVpnCheckbox && privVpnCheckbox.checked));

    const privacyConfig = {
      enabled: privToggle ? privToggle.checked : true,
      transportMode: modeVal,
      failClosed: privFailClosedToggle ? privFailClosedToggle.checked : true,
      keepPrivacyRelayEnforcedBetweenCampaigns: privKeepRelayToggle ? privKeepRelayToggle.checked : true,
      systemVpnConfirmed: (modeVal === 'SYSTEM_VPN' || modeVal === 'EXTERNAL_VPN_MONITOR') ? isVpnConfirmed : false,
      proxyHost: privHostEl ? privHostEl.value.trim() : '',
      proxyPort: privPortEl ? (parseInt(privPortEl.value, 10) || 1080) : 1080,
      proxyUsername: privUserEl ? privUserEl.value.trim() : '',
      proxyPassword: privPassEl ? privPassEl.value : '',
      rememberPassword: privRememberEl ? privRememberEl.checked : false,
      relayHost: '127.0.0.1',
      relayProxyPort: 18988,
      relayControlPort: 18989,
      relayRotationMode: privRelayModeEl ? privRelayModeEl.value : 'FIXED',
      physicalGateEnabled: privPhysGateToggle ? privPhysGateToggle.checked : false
    };

    await _sendBg({ action: 'SET_PRIVACY_CONFIG', config: privacyConfig });
    const pfRes = await _sendBg({ action: 'RUN_PRIVACY_PREFLIGHT' });
    if (pfRes && pfRes.preflight) _updatePrivacyCardUI(pfRes.preflight);
    await window.checkAndRefreshPrivacyReadinessHUD();
    return privacyConfig;
  };

  // ─── Initialize All Privacy UI Controls on DOMContentLoaded ──────────────
  document.addEventListener('DOMContentLoaded', async () => {
    const closeTopBtn = document.getElementById('closeSettingsTopBtn');
    const settingsScreen = document.getElementById('settingsScreen');
    if (closeTopBtn && settingsScreen) {
      closeTopBtn.onclick = () => settingsScreen.classList.add('hidden');
    }

    const quickPrivacyBtn = document.getElementById('privacy-open-settings-quick-btn');
    if (quickPrivacyBtn) {
      quickPrivacyBtn.onclick = () => _openPrivacySettingsSection('privacy-gateway-group');
    }

    // Hydrate stored privacy config
    let privCfg = {};
    try {
      const data = await chrome.storage.local.get(['xpider_privacy_config']);
      privCfg = data.xpider_privacy_config || {};
    } catch (_) {}

    const privToggle = document.getElementById('privacy-gateway-toggle');
    const privFailClosedToggle = document.getElementById('privacy-fail-closed-toggle');
    const privKeepRelayToggle = document.getElementById('privacy-keep-relay-enforced-toggle');
    const privModeSelect = document.getElementById('privacy-transport-mode-select');
    const vpnSection = document.getElementById('privacy-system-vpn-fields');
    const vpnCheckbox = document.getElementById('privacy-vpn-confirm-checkbox');
    const vpnBadge = document.getElementById('privacy-vpn-status-badge');
    const vpnVerifyBtn = document.getElementById('privacy-vpn-verify-btn');
    const vpnRevokeBtn = document.getElementById('privacy-vpn-revoke-btn');

    if (privToggle) privToggle.checked = privCfg.enabled !== undefined ? !!privCfg.enabled : true;
    if (privFailClosedToggle) privFailClosedToggle.checked = privCfg.failClosed !== undefined ? !!privCfg.failClosed : true;
    if (privKeepRelayToggle) privKeepRelayToggle.checked = privCfg.keepPrivacyRelayEnforcedBetweenCampaigns !== false;

    const privHostEl = document.getElementById('privacy-proxy-host');
    const privPortEl = document.getElementById('privacy-proxy-port');
    const privUserEl = document.getElementById('privacy-proxy-user');
    const privPassEl = document.getElementById('privacy-proxy-pass');
    const privRememberEl = document.getElementById('privacy-proxy-remember-pass');
    if (privHostEl) privHostEl.value = privCfg.proxyHost || '';
    if (privPortEl) privPortEl.value = privCfg.proxyPort || 1080;
    if (privUserEl) privUserEl.value = privCfg.proxyUsername || '';
    if (privPassEl) privPassEl.value = privCfg.proxyPassword || '';
    if (privRememberEl) privRememberEl.checked = !!privCfg.rememberPassword;

    const updateVpnStatusBadge = (confirmed) => {
      if (!vpnBadge) return;
      if (confirmed) {
        vpnBadge.textContent = 'VPN OBSERVED: CONFIRMED';
        vpnBadge.style.color = '#34d399';
        vpnBadge.style.background = 'rgba(16, 185, 129, 0.2)';
        vpnBadge.style.border = '1px solid #10b981';
        if (vpnCheckbox) vpnCheckbox.checked = true;
      } else {
        vpnBadge.textContent = 'NOT CONFIRMED';
        vpnBadge.style.color = '#f87171';
        vpnBadge.style.background = 'rgba(239, 68, 68, 0.2)';
        vpnBadge.style.border = '1px solid #ef4444';
        if (vpnCheckbox) vpnCheckbox.checked = false;
      }
    };
    updateVpnStatusBadge(!!privCfg.systemVpnConfirmed);

    if (privModeSelect) {
      const rawMode = privCfg.transportMode || 'PRIVACY_RELAY';
      privModeSelect.value = (rawMode === 'SYSTEM_VPN') ? 'EXTERNAL_VPN_MONITOR' : rawMode;
      const updateTransportVisibility = () => {
        const v = privModeSelect.value;
        const isProxy = v === 'SOCKS5' || v === 'HTTPS_PROXY';
        const isVpn = v === 'EXTERNAL_VPN_MONITOR' || v === 'SYSTEM_VPN';
        const isRelay = v === 'PRIVACY_RELAY';
        const fields = document.getElementById('privacy-proxy-config-fields');
        const relayFields = document.getElementById('privacy-relay-config-fields');
        if (fields) fields.style.display = isProxy ? 'block' : 'none';
        if (vpnSection) vpnSection.style.display = isVpn ? 'block' : 'none';
        if (relayFields) relayFields.style.display = isRelay ? 'block' : 'none';
      };
      privModeSelect.addEventListener('change', async () => {
        updateTransportVisibility();
        if (privModeSelect.value !== 'EXTERNAL_VPN_MONITOR' && privModeSelect.value !== 'SYSTEM_VPN') {
          updateVpnStatusBadge(false);
        }
        await window.savePrivacyGatewayFromSettings();
      });
      updateTransportVisibility();
    }

    // Immediate sync when master toggles change
    [privToggle, privFailClosedToggle, privKeepRelayToggle].forEach((el) => {
      if (el) el.addEventListener('change', () => window.savePrivacyGatewayFromSettings());
    });

    // ── Live Egress IP Check & Mask Toggle ────────────────────────────────
    const triggerCheckLiveEgressIp = async (btnElement, force = true) => {
      if (btnElement) {
        btnElement.disabled = true;
        btnElement.textContent = '확인 중...';
      }
      const res = await _sendBg({ action: 'CHECK_LIVE_EGRESS_IP', force });
      if (btnElement) {
        btnElement.disabled = false;
        btnElement.textContent = btnElement.id === 'egress-check-ip-btn' ? 'IP 확인' : '🔄 Check IP';
      }
      if (res && res.success && res.egressMonitor) {
        window.updateEgressIpMonitorUI(res.egressMonitor);
      }
    };

    const toggleIpVisibility = () => {
      const current = localStorage.getItem('xpider_show_exact_ip') === 'true';
      localStorage.setItem('xpider_show_exact_ip', (!current).toString());
      if (_lastEgressData) window.updateEgressIpMonitorUI(_lastEgressData);
    };

    const toggleBtn1 = document.getElementById('egress-ip-toggle-btn');
    const toggleBtn2 = document.getElementById('egress-table-toggle-ip-btn');
    const checkBtn1 = document.getElementById('egress-check-ip-btn');
    const checkBtn2 = document.getElementById('egress-table-refresh-btn');
    if (toggleBtn1) toggleBtn1.onclick = toggleIpVisibility;
    if (toggleBtn2) toggleBtn2.onclick = toggleIpVisibility;
    if (checkBtn1) checkBtn1.onclick = () => triggerCheckLiveEgressIp(checkBtn1, true);
    if (checkBtn2) checkBtn2.onclick = () => triggerCheckLiveEgressIp(checkBtn2, true);

    // ── Independent Decodo Residential Proxies Toggle & Traffic Balance ───
    const handleResidentialToggleChange = async (targetEnabled) => {
      const tMain = document.getElementById('residential-proxy-toggle');
      const tCompact = document.getElementById('residential-proxy-toggle-compact');
      const prevState = _lastKnownResidentialSelected;
      if (tMain) { tMain.disabled = true; tMain.checked = targetEnabled; }
      if (tCompact) { tCompact.disabled = true; tCompact.checked = targetEnabled; }
      _setResidentialFeedback('warn', targetEnabled
        ? '⏳ Decodo 주거용 프록시 ON 전환 및 인증/출구 IP 검증 중...'
        : '⏳ Decodo 주거용 프록시 OFF 전환(자격증명 보존) 및 DigitalOcean 보호 릴레이 검증 중...');

      const res = await _sendBg({ action: 'TOGGLE_RESIDENTIAL_PROXY', enabled: targetEnabled, verifyNow: true });
      if (tMain) tMain.disabled = false;
      if (tCompact) tCompact.disabled = false;

      if (!res || !res.success) {
        const rollbackVal = prevState !== null ? prevState : !targetEnabled;
        if (tMain) tMain.checked = rollbackVal;
        if (tCompact) tCompact.checked = rollbackVal;
        _setResidentialFeedback('error', `❌ 전환 실패(${res?.error || 'COMPANION_OFFLINE'}) — 이전 상태(${rollbackVal ? 'ON' : 'OFF'})로 복원되었습니다.`);
        return;
      }

      if (res.egressMonitor) {
        window.updateEgressIpMonitorUI(res.egressMonitor);
      } else {
        await triggerCheckLiveEgressIp(null, true);
      }
      if (res.preflight) _updatePrivacyCardUI(res.preflight);
      await window.checkAndRefreshPrivacyReadinessHUD();

      const pauseNote = res.pausedActiveCampaign ? ' [진행 중 수집 작업이 안전하게 중지되었습니다 — 수동 재시작 필요]' : '';
      if (!res.residentialProxySelected) {
        const okProt = Boolean(res.verification && res.verification.verified);
        _setResidentialFeedback(okProt ? 'ok' : 'error', okProt
          ? `✅ Residential OFF 적용 완료(자격증명 보존). 검증된 보호 릴레이(DigitalOcean)로 라우팅됩니다.${pauseNote}`
          : `⛔ Residential OFF 적용됨. 검증된 보호 릴레이가 없어 PRIVACY: BLOCKED 상태를 유지합니다(직접 연결 금지).${pauseNote}`);
      } else {
        const okRes = Boolean(res.verification && res.verification.verified);
        _setResidentialFeedback(okRes ? 'ok' : 'error', okRes
          ? `✅ Residential ON 검증 완료 (Decodo 주거용 출구 IP 및 누출 차단 확인).${pauseNote}`
          : `⛔ Residential ON 전환되었으나 검증 차단(${res.verification?.status || res.verification?.reason || 'UNVERIFIED'}) — 수집 시작이 차단 유지됩니다.${pauseNote}`);
      }
    };

    const refreshDecodoUsage = async (forceRefresh = true) => {
      const btn = document.getElementById('decodo-usage-refresh-btn');
      if (btn) { btn.disabled = true; btn.textContent = '조회 중...'; }
      const res = await _sendBg({ action: 'GET_DECODO_USAGE', refresh: forceRefresh, fetch: true });
      if (btn) { btn.disabled = false; btn.textContent = '🔄 잔여 조회'; }
      if (res && res.usage) {
        _renderDecodoUsageUI(res.usage);
      } else {
        _renderDecodoUsageUI({ status: 'USAGE_UNAVAILABLE', isLive: false, koreanReason: `컴패니언 조회 실패: ${res?.error || res?.reason || 'OFFLINE'}` });
      }
    };

    const tMain = document.getElementById('residential-proxy-toggle');
    const tCompact = document.getElementById('residential-proxy-toggle-compact');
    const refUsageBtn = document.getElementById('decodo-usage-refresh-btn');
    const saveKeyBtn = document.getElementById('decodo-api-key-save-btn');
    const delKeyBtn = document.getElementById('decodo-api-key-delete-btn');
    const keyInput = document.getElementById('decodo-api-key-input');
    const keyStatus = document.getElementById('decodo-api-key-status');

    if (tMain) tMain.onchange = () => handleResidentialToggleChange(Boolean(tMain.checked));
    if (tCompact) tCompact.onchange = () => handleResidentialToggleChange(Boolean(tCompact.checked));
    if (refUsageBtn) refUsageBtn.onclick = () => refreshDecodoUsage(true);

    if (saveKeyBtn && keyInput) {
      saveKeyBtn.onclick = async () => {
        const val = (keyInput.value || '').trim();
        if (!val || val.length < 12) {
          if (keyStatus) { keyStatus.style.color = '#fca5a5'; keyStatus.textContent = '⚠️ 유효한 Decodo Public API 키를 입력하세요 (12자 이상).'; }
          return;
        }
        saveKeyBtn.disabled = true;
        const res = await _sendBg({ action: 'SAVE_DECODO_API_KEY', apiKey: val });
        saveKeyBtn.disabled = false;
        keyInput.value = '';
        if (res && res.success) {
          if (keyStatus) { keyStatus.style.color = '#86efac'; keyStatus.textContent = `✅ DPAPI 암호화 저장 완료 (${res.storage || 'DPAPI'}). 잔여 트래픽을 조회합니다...`; }
          await refreshDecodoUsage(true);
        } else {
          if (keyStatus) { keyStatus.style.color = '#fca5a5'; keyStatus.textContent = `❌ 저장 실패: ${res?.error || res?.reason || 'ERROR'}`; }
        }
      };
    }

    if (delKeyBtn) {
      delKeyBtn.onclick = async () => {
        delKeyBtn.disabled = true;
        const res = await _sendBg({ action: 'DELETE_DECODO_API_KEY' });
        delKeyBtn.disabled = false;
        if (keyInput) keyInput.value = '';
        if (res && res.success) {
          if (keyStatus) { keyStatus.style.color = '#fde047'; keyStatus.textContent = '🗑️ 저장된 Decodo Public API 키가 삭제되었습니다.'; }
          if (res.usage) _renderDecodoUsageUI(res.usage);
        }
      };
    }

    // ── Privacy Relay Companion Status, Rotation, Repair, Diagnostics & Nodes ──
    const relayModeSelect = document.getElementById('privacy-relay-mode-select');
    const relayDaemonBadge = document.getElementById('priv-relay-daemon-badge');
    const relayNodeDisplay = document.getElementById('priv-relay-active-node-display');
    const relayFpDisplay = document.getElementById('priv-relay-fingerprint-display');
    const relayRotateBtn = document.getElementById('priv-relay-rotate-btn');
    const relayRepairBtn = document.getElementById('priv-relay-repair-btn');
    const relayDiagToggleBtn = document.getElementById('priv-relay-diag-toggle-btn');
    const relayDiagBox = document.getElementById('priv-relay-diagnostics-box');
    const relayDiagRefreshBtn = document.getElementById('priv-relay-diag-refresh-btn');
    const privDiagHost = document.getElementById('priv-diag-native-host');
    const privDiagBuild = document.getElementById('priv-diag-companion-build');
    const privDiagHealth = document.getElementById('priv-diag-port-health');
    const privDiagToken = document.getElementById('priv-diag-auth-token');
    const privDiagPool = document.getElementById('priv-diag-pool-state');
    const privDiagFailure = document.getElementById('priv-diag-failure-reason');

    const fetchAndRenderDiagnostics = async (failureHint = null) => {
      const res = await _sendBg({ action: 'QUERY_PRIVACY_RELAY_DIAGNOSTICS' });
      if (!res || !res.report) return;
      const r = res.report;
      const nh = r.nativeHost || {};
      const ph = r.port18989Health || {};
      if (privDiagHost) privDiagHost.textContent = nh.nativeHostPath || nh.error || 'Not registered / unavailable';
      if (privDiagBuild) privDiagBuild.textContent = nh.companionBuildId || (ph.data && ph.data.companionBuildId) || 'Unknown';
      if (privDiagHealth) privDiagHealth.textContent = ph.ok ? `HTTP 200 OK (PID: ${ph.data?.pid || 'active'})` : (ph.error || `HTTP ${ph.status || 'UNREACHABLE'}`);
      const isDesync = Boolean(r.tokenDesync || (r.statusAuth && r.statusAuth.status === 401) || nh.tokenDesync);
      if (privDiagToken) {
        if (isDesync) {
          privDiagToken.textContent = 'REJECTED (401 / TOKEN_DESYNC)';
          privDiagToken.style.color = '#f87171';
        } else if (r.hasTokenInMemory && r.statusAuth && r.statusAuth.ok) {
          privDiagToken.textContent = 'AUTHENTICATED (Memory)';
          privDiagToken.style.color = '#4ade80';
        } else if (r.hasTokenInMemory) {
          privDiagToken.textContent = 'In Memory (Pending)';
          privDiagToken.style.color = '#fde047';
        } else {
          privDiagToken.textContent = nh.hasControlToken ? 'Present in package' : 'MISSING';
          privDiagToken.style.color = nh.hasControlToken ? '#fde047' : '#f87171';
        }
      }
      if (privDiagPool) {
        privDiagPool.textContent = nh.poolConfigExists ? `${nh.poolNodesCount} Node(s) [Active: ${nh.selectedEgressId || 'none'}]` : 'egress_pool_config.json missing';
      }
      if (privDiagFailure) {
        let fail = failureHint;
        if (!fail) {
          if (isDesync) fail = 'TOKEN_DESYNC_401';
          else if (!ph.ok) fail = 'PORT_18989_OFFLINE';
          else if (!r.hasTokenInMemory && !nh.hasControlToken) fail = 'AUTH_TOKEN_MISSING';
          else fail = nh.failureReason || 'HEALTHY';
        }
        privDiagFailure.textContent = fail;
        privDiagFailure.style.color = (fail === 'HEALTHY' || fail === 'OPERATIONAL') ? '#4ade80' : '#f87171';
      }
    };

    if (relayDiagToggleBtn && relayDiagBox) {
      relayDiagToggleBtn.onclick = () => {
        const isHidden = relayDiagBox.style.display === 'none';
        relayDiagBox.style.display = isHidden ? 'block' : 'none';
        if (isHidden) fetchAndRenderDiagnostics();
      };
    }
    const relayRegBatBtn = document.getElementById('priv-relay-register-bat-btn');
    if (relayRegBatBtn) {
      relayRegBatBtn.onclick = () => _triggerRegistrarBatDownload(relayRegBatBtn);
    }
    if (relayDiagRefreshBtn) relayDiagRefreshBtn.onclick = () => fetchAndRenderDiagnostics();

    const updateRelayStatusUI = (statusData, failureReason = null) => {
      if (relayDaemonBadge) {
        if (!statusData) {
          const isUnauth = failureReason === 'HTTP_401' || failureReason === 'HTTP_401_UNAUTHORIZED' || failureReason === 'TOKEN_DESYNC_401' || failureReason === 'PRIVACY_RELAY_UNAUTHORIZED';
          relayDaemonBadge.textContent = isUnauth ? 'UNAUTH (401)' : 'OFFLINE';
          relayDaemonBadge.style.color = isUnauth ? '#fbbf24' : '#f87171';
          relayDaemonBadge.style.background = isUnauth ? 'rgba(245, 158, 11, 0.2)' : 'rgba(239, 68, 68, 0.2)';
          relayDaemonBadge.style.border = isUnauth ? '1px solid #f59e0b' : '1px solid #ef4444';
          _updateRelayAuthHint(isUnauth);
        } else if (statusData.relayReady) {
          relayDaemonBadge.textContent = 'ONLINE / READY';
          relayDaemonBadge.style.color = '#34d399';
          relayDaemonBadge.style.background = 'rgba(16, 185, 129, 0.2)';
          relayDaemonBadge.style.border = '1px solid #10b981';
          _updateRelayAuthHint(false);
        } else if (statusData.totalNodes === 0 || !statusData.selectedEgressId) {
          relayDaemonBadge.textContent = 'ONLINE / NO NODES';
          relayDaemonBadge.style.color = '#fde047';
          relayDaemonBadge.style.background = 'rgba(234, 179, 8, 0.2)';
          relayDaemonBadge.style.border = '1px solid #eab308';
          _updateRelayAuthHint(false);
        } else {
          relayDaemonBadge.textContent = 'ONLINE / UNVERIFIED';
          relayDaemonBadge.style.color = '#fde047';
          relayDaemonBadge.style.background = 'rgba(234, 179, 8, 0.2)';
          relayDaemonBadge.style.border = '1px solid #eab308';
          _updateRelayAuthHint(false);
        }
      }
      if (relayNodeDisplay) relayNodeDisplay.textContent = (statusData && statusData.selectedEgressId) ? statusData.selectedEgressId : '—';
      if (relayFpDisplay) {
        relayFpDisplay.textContent = (statusData && statusData.egressFingerprint)
          ? 'sha256:' + statusData.egressFingerprint
          : ((statusData && statusData.totalNodes > 0) ? 'Not verified' : 'Offline');
      }
      if (relayModeSelect && statusData && statusData.rotationMode) relayModeSelect.value = statusData.rotationMode;
      if (relayRotateBtn) relayRotateBtn.disabled = !(statusData && statusData.relayReady && statusData.totalNodes > 0);
      if (statusData && statusData.egressIpMonitor) window.updateEgressIpMonitorUI(statusData.egressIpMonitor);
      window.checkAndRefreshPrivacyReadinessHUD();
    };

    const refreshRelayStatus = async () => {
      const res = await _sendBg({ action: 'QUERY_PRIVACY_RELAY_STATUS' });
      if (res && res.success && res.result && res.result.status) {
        updateRelayStatusUI(res.result.status);
        if (res.result.status.relayReady) {
          const curCard = document.getElementById('priv-card-enabled')?.textContent;
          if (!curCard || !curCard.includes('ON (READY)')) {
            window.reconcilePrivacyReadiness({ reason: 'RELAY_READY_TRANSITION' });
          }
        }
        return res.result.status;
      } else {
        updateRelayStatusUI(null, res?.failureReason || res?.result?.reason || 'OFFLINE');
        return null;
      }
    };

    const relayNodeCountEl = document.getElementById('priv-relay-node-count');
    const relayNodeListContainer = document.getElementById('priv-relay-node-list-container');

    const renderRelayNodesList = (nodes = [], activeNodeId = null) => {
      if (!relayNodeListContainer) return;
      if (relayNodeCountEl) relayNodeCountEl.textContent = String(nodes.length);
      if (!nodes || nodes.length === 0) {
        relayNodeListContainer.innerHTML = '<div style="color: #64748b; text-align: center; padding: 6px;">No egress nodes configured.</div>';
        return;
      }
      relayNodeListContainer.innerHTML = nodes.map((n) => {
        const isActive = n.id === activeNodeId;
        const activeBadge = isActive ? '<span style="color: #34d399; font-weight: 700; margin-right: 4px;">● ACTIVE</span>' : '';
        const healthColor = n.lastHealth === 'HEALTHY' ? '#34d399' : (n.lastHealth === 'UNHEALTHY' ? '#f87171' : '#94a3b8');
        const safeId = _escapeHtml(n.id);
        return `
          <div style="display: flex; justify-content: space-between; align-items: center; padding: 3px 4px; border-bottom: 1px solid #1e293b; background: ${isActive ? 'rgba(56, 189, 248, 0.1)' : 'transparent'};">
            <div style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 220px;">
              ${activeBadge}
              <span style="color: #38bdf8; font-weight: 600;">${safeId}</span>
              <span style="color: #94a3b8; font-size: 9px;">[${_escapeHtml(n.type)}] ${_escapeHtml(n.host)}:${_escapeHtml(n.port)}</span>
              <span style="color: ${healthColor}; font-size: 9px; font-weight: 600;">[${_escapeHtml(n.lastHealth || 'UNKNOWN')}]</span>
            </div>
            <button type="button" class="priv-remove-node-btn" data-node-id="${safeId}" style="background: rgba(239, 68, 68, 0.2); border: 1px solid #ef4444; color: #f87171; border-radius: 3px; font-size: 8px; padding: 1px 4px; cursor: pointer;">Del</button>
          </div>`;
      }).join('');

      relayNodeListContainer.querySelectorAll('.priv-remove-node-btn').forEach((btn) => {
        btn.onclick = async () => {
          const nodeId = btn.getAttribute('data-node-id');
          if (!nodeId) return;
          const res = await _sendBg({ action: 'REMOVE_PRIVACY_RELAY_NODE', nodeId });
          if (res && res.success) {
            await refreshRelayNodes();
            await refreshRelayStatus();
          }
        };
      });
    };

    const refreshRelayNodes = async () => {
      const res = await _sendBg({ action: 'GET_PRIVACY_RELAY_NODES' });
      if (res && res.success && res.result && res.result.nodes) {
        renderRelayNodesList(res.result.nodes, res.result.activeNodeId);
      }
    };

    if (relayModeSelect) {
      relayModeSelect.value = privCfg.relayRotationMode || 'FIXED';
      relayModeSelect.onchange = async () => {
        await _sendBg({ action: 'SET_PRIVACY_RELAY_MODE', rotationMode: relayModeSelect.value });
        await refreshRelayStatus();
      };
    }

    if (relayRotateBtn) {
      relayRotateBtn.onclick = async () => {
        relayRotateBtn.disabled = true;
        relayRotateBtn.textContent = '⏳ Rotating...';
        await _sendBg({ action: 'ROTATE_PRIVACY_RELAY', reason: 'OWNER_MANUAL_CLICK' });
        relayRotateBtn.disabled = false;
        relayRotateBtn.textContent = '🔄 Rotate Egress';
        await refreshRelayStatus();
        await refreshRelayNodes();
      };
    }

    if (relayRepairBtn) {
      relayRepairBtn.onclick = async () => {
        relayRepairBtn.disabled = true;
        relayRepairBtn.textContent = '⚡ Starting...';
        if (relayDiagBox) {
          relayDiagBox.style.display = 'block';
          fetchAndRenderDiagnostics('STARTING...');
        }
        const res = await _sendBg({ action: 'START_PRIVACY_RELAY_NATIVE' });
        if (!res || !res.success) {
          const reason = res?.failureReason || res?.error || 'NATIVE_HOST_NOT_INSTALLED';
          updateRelayStatusUI(null, reason);
          fetchAndRenderDiagnostics(reason);
          relayRepairBtn.disabled = false;
          relayRepairBtn.textContent = '⚡ Start / Repair';
          return;
        }
        let attempts = 0;
        const pollTimer = setInterval(async () => {
          attempts++;
          const st = await refreshRelayStatus();
          if (st) {
            clearInterval(pollTimer);
            await refreshRelayNodes();
            fetchAndRenderDiagnostics(st.relayReady ? 'OPERATIONAL' : 'ONLINE_STANDBY');
            relayRepairBtn.disabled = false;
            relayRepairBtn.textContent = '⚡ Start / Repair';
          } else if (attempts >= 8) {
            clearInterval(pollTimer);
            fetchAndRenderDiagnostics('TIMEOUT_8S');
            relayRepairBtn.disabled = false;
            relayRepairBtn.textContent = '⚡ Start / Repair';
          }
        }, 1000);
      };
    }

    // Add Manual Node Form
    const relayToggleAddBtn = document.getElementById('priv-relay-toggle-add-btn');
    const relayAddForm = document.getElementById('priv-relay-add-form');
    const nodeCancelBtn = document.getElementById('priv-node-cancel-btn');
    const nodeSaveBtn = document.getElementById('priv-node-save-btn');
    const nodeStatusMsgEl = document.getElementById('priv-node-status-msg');

    const showNodeStatus = (msg, isError = false) => {
      if (!nodeStatusMsgEl) return;
      nodeStatusMsgEl.style.display = 'block';
      nodeStatusMsgEl.textContent = msg;
      nodeStatusMsgEl.style.color = isError ? '#f87171' : '#34d399';
      nodeStatusMsgEl.style.background = isError ? 'rgba(239, 68, 68, 0.2)' : 'rgba(16, 185, 129, 0.2)';
      nodeStatusMsgEl.style.border = isError ? '1px solid #ef4444' : '1px solid #10b981';
    };

    if (relayToggleAddBtn && relayAddForm) {
      relayToggleAddBtn.onclick = () => {
        const isHidden = relayAddForm.style.display === 'none';
        relayAddForm.style.display = isHidden ? 'block' : 'none';
        relayToggleAddBtn.textContent = isHidden ? '✖ Close' : '➕ Add Node';
        if (nodeStatusMsgEl) nodeStatusMsgEl.style.display = 'none';
      };
    }
    if (nodeCancelBtn && relayAddForm) {
      nodeCancelBtn.onclick = () => {
        relayAddForm.style.display = 'none';
        if (relayToggleAddBtn) relayToggleAddBtn.textContent = '➕ Add Node';
      };
    }
    if (nodeSaveBtn) {
      nodeSaveBtn.onclick = async () => {
        const pType = document.getElementById('priv-node-type')?.value || 'HTTP_PROXY';
        const pHost = (document.getElementById('priv-node-host')?.value || '').trim();
        const pPort = parseInt(document.getElementById('priv-node-port')?.value || '0', 10);
        if (!pHost) return showNodeStatus('❌ Please enter a proxy host.', true);
        if (!pPort || pPort < 1 || pPort > 65535) return showNodeStatus('❌ Please enter a valid port (1-65535).', true);

        const nodePayload = {
          type: pType,
          host: pHost,
          port: pPort,
          name: (document.getElementById('priv-node-name')?.value || '').trim(),
          username: (document.getElementById('priv-node-user')?.value || '').trim(),
          password: document.getElementById('priv-node-pass')?.value || '',
          transportBinding: document.getElementById('priv-node-transport-binding')?.value || null,
          egressIdentityGroup: (document.getElementById('priv-node-identity-group')?.value || '').trim() || null,
          enabled: true
        };

        nodeSaveBtn.disabled = true;
        nodeSaveBtn.textContent = '⏳ Saving...';
        showNodeStatus('⏳ Saving node to Companion pool...', false);
        const res = await _sendBg({ action: 'ADD_PRIVACY_RELAY_NODE', nodeData: nodePayload });
        if (res && res.success && res.result && res.result.success) {
          const addedNode = res.result.node;
          showNodeStatus('⏳ Probing canary & activating node...', false);
          const selRes = await _sendBg({ action: 'SELECT_PRIVACY_RELAY_EGRESS', egressId: addedNode.id });
          nodeSaveBtn.disabled = false;
          nodeSaveBtn.textContent = '💾 Save Node';
          ['priv-node-host', 'priv-node-port', 'priv-node-user', 'priv-node-pass', 'priv-node-name'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.value = '';
          });
          if (selRes && selRes.success && selRes.result && selRes.result.success) {
            showNodeStatus(`✅ Node saved & ACTIVE!`, false);
            if (nodePayload.transportBinding) {
              await _sendBg({
                action: 'ENROLL_PHYSICAL_EGRESS',
                data: { nodeId: addedNode.id, transportBinding: nodePayload.transportBinding, egressIdentityGroup: nodePayload.egressIdentityGroup }
              });
            }
            await refreshRelayNodes();
            await refreshRelayStatus();
            setTimeout(() => {
              if (relayAddForm) relayAddForm.style.display = 'none';
              if (relayToggleAddBtn) relayToggleAddBtn.textContent = '➕ Add Node';
            }, 1200);
          } else {
            showNodeStatus(`⚠️ Saved, but canary probe failed: ${selRes?.result?.reason || selRes?.error || 'FAILED'}`, true);
            await refreshRelayNodes();
            await refreshRelayStatus();
          }
        } else {
          nodeSaveBtn.disabled = false;
          nodeSaveBtn.textContent = '💾 Save Node';
          showNodeStatus(`❌ ${res?.result?.reason || res?.error || 'Failed to save node'}`, true);
        }
      };
    }

    // ── External VPN Monitor Verify / Revoke ──────────────────────────────
    if (vpnVerifyBtn) {
      vpnVerifyBtn.onclick = async () => {
        vpnVerifyBtn.disabled = true;
        vpnVerifyBtn.textContent = '⏳ Verifying...';
        if (vpnCheckbox) vpnCheckbox.checked = true;
        const res = await _sendBg({ action: 'VERIFY_SYSTEM_VPN' });
        vpnVerifyBtn.disabled = false;
        vpnVerifyBtn.textContent = 'Verify External VPN';
        const ok = Boolean(res && res.success && res.preflight && res.preflight.ready === true);
        updateVpnStatusBadge(ok);
        if (res && res.preflight) _updatePrivacyCardUI(res.preflight);
        if (!ok) {
          alert(`🛡️ PRIVACY GATEWAY FAIL-CLOSED\n\nExternal VPN verification failed:\n${res?.preflight?.failureReason || res?.error || 'PREFLIGHT_FAILED'}`);
        }
      };
    }
    if (vpnRevokeBtn) {
      vpnRevokeBtn.onclick = async () => {
        updateVpnStatusBadge(false);
        const res = await _sendBg({ action: 'REVOKE_SYSTEM_VPN' });
        if (res && res.preflight) _updatePrivacyCardUI(res.preflight);
      };
    }

    // ── Privacy Preflight Button ──────────────────────────────────────────
    const preflightBtn = document.getElementById('priv-run-preflight-btn');
    if (preflightBtn) {
      preflightBtn.onclick = async () => {
        preflightBtn.disabled = true;
        preflightBtn.textContent = '⏳ 확인 중...';
        const res = await _sendBg({ action: 'RUN_PRIVACY_PREFLIGHT' });
        if (res && res.preflight) _updatePrivacyCardUI(res.preflight);
        await refreshRelayStatus();
        await window.checkAndRefreshPrivacyReadinessHUD();
        preflightBtn.disabled = false;
        preflightBtn.textContent = '🔄 상태 확인';
      };
    }

    // ── Physical Router Security Gate Controls ────────────────────────────
    const physToggle = document.getElementById('physical-gate-toggle');
    if (physToggle) {
      physToggle.checked = Boolean(privCfg.physicalGateEnabled);
      physToggle.onchange = async () => {
        const res = await _sendBg({ action: 'SET_PHYSICAL_GATE_ENABLED', enabled: physToggle.checked });
        if (res && res.result && res.result.status) _updatePhysicalGateUI(res.result.status);
      };
    }
    const physVerifyBtn = document.getElementById('phys-gate-verify-btn');
    if (physVerifyBtn) {
      physVerifyBtn.onclick = async () => {
        physVerifyBtn.disabled = true;
        physVerifyBtn.textContent = '⏳...';
        const res = await _sendBg({ action: 'VERIFY_PHYSICAL_GATE' });
        if (res && res.result && res.result.status) _updatePhysicalGateUI(res.result.status);
        physVerifyBtn.disabled = false;
        physVerifyBtn.textContent = '✓ Re-Verify';
      };
    }
    const physPairBtn = document.getElementById('phys-gate-pair-btn');
    if (physPairBtn) {
      physPairBtn.onclick = async () => {
        const ip = prompt('Enter GL.iNet Opal IP address:', '192.168.8.1');
        if (!ip) return;
        const transport = prompt('Pairing transport ("ssh" or "http"):', 'ssh') || 'ssh';
        const sshPort = parseInt(prompt('SSH port:', '22') || '22', 10) || 22;
        const sshUser = prompt('SSH username:', 'root') || 'root';
        const agentToken = prompt('Optional Router Attestation Token:', '') || null;
        const res = await _sendBg({ action: 'PAIR_PHYSICAL_ROUTER', data: { routerIp: ip.trim(), transport: transport.trim(), sshPort, sshUser: sshUser.trim(), agentToken } });
        if (res?.result?.status) _updatePhysicalGateUI(res.result.status);
        alert(res?.result?.success ? '✅ Opal Router paired and verified!' : `❌ Pairing failed: ${res?.result?.attestation?.reason || res?.error || 'FAILED'}`);
      };
    }
    const physKeyBtn = document.getElementById('phys-gate-key-btn');
    if (physKeyBtn) {
      physKeyBtn.onclick = async () => {
        let keyRes = await _sendBg({ action: 'GET_PHYSICAL_ROUTER_PUBLIC_KEY' });
        if (!keyRes?.result?.publicKey) {
          keyRes = await _sendBg({ action: 'GENERATE_PHYSICAL_ROUTER_KEY', algorithm: 'ed25519' });
        }
        if (keyRes?.result?.publicKey) {
          const cmd = keyRes.result.installCommand || `echo "${keyRes.result.publicKey}" >> /etc/dropbear/authorized_keys`;
          prompt('Copy and run on your GL.iNet Opal terminal:', cmd);
        } else {
          alert('❌ Failed to retrieve/generate SSH key.');
        }
      };
    }
    const physEnrollBtn = document.getElementById('phys-gate-enroll-btn');
    if (physEnrollBtn) {
      physEnrollBtn.onclick = async () => {
        const group = prompt('Enter Egress Identity Group (e.g. VPS-PRIMARY-1):', 'VPS-PRIMARY-1');
        if (!group) return;
        const binding = prompt('Enter Transport Binding (OPAL_WG or OPAL_OVPN):', 'OPAL_WG') || 'OPAL_WG';
        const res = await _sendBg({ action: 'ENROLL_PHYSICAL_EGRESS', data: { egressIdentityGroup: group.trim(), transportBinding: binding.trim() } });
        if (res?.result?.success) {
          alert(`✅ Fixed Egress Enrolled! Pinned FP: sha256:${res.result.pinnedFingerprint}`);
          const pgRes = await _sendBg({ action: 'QUERY_PHYSICAL_GATE' });
          if (pgRes?.result?.status) _updatePhysicalGateUI(pgRes.result.status);
        } else {
          alert(`❌ Enrollment failed: ${res?.result?.reason || res?.error || 'FAILED'}`);
        }
      };
    }
    const physResetBtn = document.getElementById('phys-gate-reset-trust-btn');
    if (physResetBtn) {
      physResetBtn.onclick = async () => {
        if (!confirm('Invalidate all enrolled physical egress nodes?')) return;
        if (prompt('Type "RESET" to confirm destructive trust reset:') !== 'RESET') return;
        const res = await _sendBg({ action: 'RESET_PHYSICAL_EGRESS_TRUST' });
        if (res?.result?.success) {
          alert('✅ Physical egress trust anchor reset.');
          const pgRes = await _sendBg({ action: 'QUERY_PHYSICAL_GATE' });
          if (pgRes?.result?.status) _updatePhysicalGateUI(pgRes.result.status);
          await refreshRelayNodes();
          await refreshRelayStatus();
        } else {
          alert(`❌ Reset failed: ${res?.result?.reason || res?.error || 'FAILED'}`);
        }
      };
    }

    // ── One-Click Private Egress Setup Wizard (DigitalOcean) ──────────────
    const initPrivateEgressWizard = () => {
      const modal = document.getElementById('private-egress-modal-overlay');
      if (!modal) return;
      const closeBtn = document.getElementById('wizard-close-btn');
      const toggleAdvBtn = document.getElementById('wizard-toggle-advanced-btn');
      const advPane = document.getElementById('wizard-advanced-pane');
      const tierSelect = document.getElementById('wizard-tier-select');
      const regionSelect = document.getElementById('wizard-region-select');
      const tokenInput = document.getElementById('wizard-do-token');
      const verifyBtn = document.getElementById('wizard-verify-btn');
      const stepBContainer = document.getElementById('wizard-step-b-container');
      const authCheck = document.getElementById('wizard-auth-check');
      const authLabel = document.getElementById('wizard-auth-label');
      const createBtn = document.getElementById('wizard-create-btn');
      const destroyBtn = document.getElementById('wizard-destroy-btn');
      const recoveryBanner = document.getElementById('wizard-recovery-banner');
      const recoveryDetails = document.getElementById('wizard-recovery-details');
      const recoveryCleanupBtn = document.getElementById('wizard-recovery-cleanup-btn');
      const activeBanner = document.getElementById('wizard-active-banner');
      const activeDetails = document.getElementById('wizard-active-details');
      const activeKeepBtn = document.getElementById('wizard-active-keep-btn');
      const activeRepairBtn = document.getElementById('wizard-active-repair-btn');
      const activeDestroyBtn = document.getElementById('wizard-active-destroy-btn');
      const settingsRepairBtn = document.getElementById('priv-relay-repair-egress-btn');
      const openWizardBtn = document.getElementById('priv-relay-open-wizard-btn');
      const progressHud = document.getElementById('wizard-progress-hud');
      const progressTitle = document.getElementById('wizard-progress-title');
      const progressPercent = document.getElementById('wizard-progress-percent');
      const progressBar = document.getElementById('wizard-progress-bar');
      const stageList = document.getElementById('wizard-stage-list');
      const planCard = document.getElementById('wizard-plan-card');

      let verifiedPlan = null;
      let verifiedPriceStr = '$6.00/MO';

      const STAGES_META = [
        '1/8 VPS CONNECTION', '2/8 SERVER PREP', '3/8 TLS', '4/8 PRIVATE PROXY',
        '5/8 FIREWALL', '6/8 LOCAL RELAY REGISTRATION', '7/8 EGRESS VERIFICATION', '8/8 STRICT PRIVACY READY'
      ];

      const renderInitialStages = () => {
        if (!stageList) return;
        stageList.innerHTML = STAGES_META.map((stg, i) => `
          <div style="display: flex; justify-content: space-between; color: ${i === 0 ? '#38bdf8' : '#64748b'};">
            <span>${stg}</span><span id="stg-badge-${i + 1}">${i === 0 ? 'WORKING' : 'PENDING'}</span>
          </div>`).join('');
      };

      const updateStageStatus = (step, status) => {
        const badge = document.getElementById(`stg-badge-${step}`);
        if (!badge) return;
        badge.textContent = status;
        const c = status === 'PASS' ? '#4ade80' : (status === 'FAIL' ? '#f87171' : '#38bdf8');
        badge.style.color = c;
        if (badge.parentElement) badge.parentElement.style.color = c;
      };

      const checkWizardRecoveryState = async () => {
        const bRes = await _sendBg({ action: 'GET_COMPANION_BUILD_STATUS' });
        const compBuildSpan = document.getElementById('wizard-companion-build-id');
        if (compBuildSpan) {
          compBuildSpan.textContent = (bRes && bRes.success && bRes.companionBuildId) ? bRes.companionBuildId : 'NOT RUNNING';
          compBuildSpan.style.color = (bRes && bRes.success && bRes.companionBuildId) ? '#4ade80' : '#f87171';
        }
        const res = await _sendBg({ action: 'GET_RECOVERY_STATUS' });
        const recovery = res?.recovery || res?.result?.recovery || null;
        if (!recovery) {
          if (recoveryBanner) recoveryBanner.style.display = 'none';
          if (activeBanner) activeBanner.style.display = 'none';
          return;
        }
        if (recovery.recoveryRequired) {
          if (recoveryBanner) recoveryBanner.style.display = 'block';
          if (activeBanner) activeBanner.style.display = 'none';
          if (recoveryDetails) {
            recoveryDetails.innerHTML = [
              `Tag: ${recovery.transactionTag || 'N/A'}`,
              `Stage: ${recovery.stage || 'INTERRUPTED'}`,
              recovery.dropletId ? `Droplet ID: ${recovery.dropletId}` : null
            ].filter(Boolean).join('<br>');
          }
        } else if (recovery.status === 'ACTIVE' || recovery.activeNode) {
          if (recoveryBanner) recoveryBanner.style.display = 'none';
          if (activeBanner) activeBanner.style.display = 'block';
          const node = recovery.activeNode || recovery;
          if (activeDetails) {
            activeDetails.innerHTML = `Droplet ID: ${node.dropletId || 'N/A'}<br>Public IP: ${node.publicIp || 'N/A'}<br>Tier: ${node.tier || 'N/A'} | Region: ${(node.region || 'NYC3').toUpperCase()}`;
          }
          const st = await refreshRelayStatus();
          const ind = document.getElementById('wizard-active-live-indicator');
          if (ind) {
            ind.innerHTML = (st && st.relayReady)
              ? '🟢 <b>LIVE STATUS: HEALTHY</b> — Forwarding active.'
              : '⚠️ <b>LIVE STATUS: DEGRADED / OFFLINE</b>';
          }
        } else {
          if (recoveryBanner) recoveryBanner.style.display = 'none';
          if (activeBanner) activeBanner.style.display = 'none';
        }
      };

      window.openPrivateEgressWizard = () => {
        if (settingsScreen) settingsScreen.classList.add('hidden');
        _closeModal(document.getElementById('privacy-block-modal-overlay'));
        _openModal(modal);
        if (progressHud) progressHud.style.display = 'none';
        if (tokenInput) tokenInput.value = '';
        verifiedPlan = null;
        if (stepBContainer) { stepBContainer.style.opacity = '0.5'; stepBContainer.style.pointerEvents = 'none'; }
        if (authCheck) { authCheck.checked = false; authCheck.disabled = true; }
        if (createBtn) createBtn.disabled = true;
        checkWizardRecoveryState();
      };

      if (openWizardBtn) openWizardBtn.onclick = () => window.openPrivateEgressWizard();
      if (closeBtn) closeBtn.onclick = () => _closeModal(modal);
      if (activeKeepBtn) activeKeepBtn.onclick = () => _closeModal(modal);
      if (toggleAdvBtn && advPane) toggleAdvBtn.onclick = () => { advPane.style.display = advPane.style.display === 'none' ? 'block' : 'none'; };
      if (authCheck) authCheck.onchange = () => { if (createBtn) createBtn.disabled = !authCheck.checked || !verifiedPlan; };

      if (verifyBtn) {
        verifyBtn.onclick = async () => {
          const token = (tokenInput?.value || '').trim();
          if (!token) return alert('Please enter your DigitalOcean API token.');
          verifyBtn.disabled = true;
          verifyBtn.textContent = '⏳ Verifying provider catalog...';
          const res = await _sendBg({
            action: 'VERIFY_PRIVATE_EGRESS_PLAN',
            payload: { token, tier: tierSelect?.value || 'ULTRA_ECONOMY', region: regionSelect?.value || 'nyc3' }
          });
          verifyBtn.disabled = false;
          verifyBtn.textContent = '🔍 STEP A: VERIFY PLAN & PRICE (Zero Cloud Creation)';
          if (res?.success && res?.result?.valid) {
            verifiedPlan = res.result;
            const mCost = Number(verifiedPlan.monthlyCostUsd || 6);
            verifiedPriceStr = `$${mCost.toFixed(2)}/MO`;
            if (planCard) {
              planCard.innerHTML = `
                <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
                  <span style="font-size:10px;font-weight:700;color:#4ade80;">✅ PLAN & PRICE CONFIRMED</span>
                  <span style="font-size:12px;font-weight:700;color:#4ade80;">$${mCost.toFixed(2)}/mo</span>
                </div>
                <div style="font-size:10px;color:#cbd5e1;">Size: ${verifiedPlan.size} • Account: ${verifiedPlan.accountEmail || 'Verified'}</div>`;
            }
            if (authLabel) authLabel.textContent = `I authorize creating 1 DigitalOcean server at $${mCost.toFixed(2)}/mo and cloud firewall.`;
            if (authCheck) { authCheck.disabled = false; authCheck.checked = false; }
            if (createBtn) { createBtn.disabled = true; createBtn.textContent = `⚡ STEP B: CREATE PRIVATE EGRESS — ${verifiedPriceStr}`; }
            if (stepBContainer) { stepBContainer.style.opacity = '1'; stepBContainer.style.pointerEvents = 'auto'; }
          } else {
            verifiedPlan = null;
            alert(`Plan verification failed:\n${res?.result?.reason || res?.result?.error || res?.error || 'VERIFY_FAILED'}`);
          }
        };
      }

      if (createBtn) {
        createBtn.onclick = async () => {
          const token = (tokenInput?.value || '').trim();
          if (!token || !verifiedPlan || !authCheck?.checked) return;
          createBtn.disabled = true;
          createBtn.textContent = '⏳ Provisioning...';
          if (progressHud) progressHud.style.display = 'block';
          renderInitialStages();

          const pollTimer = setInterval(async () => {
            const pRes = await _sendBg({ action: 'GET_PROVISION_PROGRESS' });
            const events = pRes?.result?.provisioning?.events || [];
            events.forEach((ev) => {
              updateStageStatus(ev.step, ev.status);
              const pct = Math.round((ev.step / 8) * 100);
              if (progressBar) progressBar.style.width = `${pct}%`;
              if (progressPercent) progressPercent.textContent = `${pct}%`;
              if (progressTitle) progressTitle.textContent = ev.title;
            });
          }, 900);

          const res = await _sendBg({
            action: 'PROVISION_PRIVATE_EGRESS',
            payload: { token, tier: tierSelect?.value || 'ULTRA_ECONOMY', region: regionSelect?.value || 'nyc3', verifiedQuote: verifiedPlan }
          });
          clearInterval(pollTimer);
          createBtn.disabled = false;
          createBtn.textContent = `⚡ STEP B: CREATE PRIVATE EGRESS — ${verifiedPriceStr}`;
          if (tokenInput) tokenInput.value = '';

          if (!res?.success || !res?.result?.success) {
            updateStageStatus(8, 'FAIL');
            alert(`Provisioning failed: ${res?.result?.reason || res?.error || 'FAILED'}`);
            checkWizardRecoveryState();
            return;
          }

          await refreshRelayNodes();
          await refreshRelayStatus();
          const pfRes = await _sendBg({ action: 'RUN_PRIVACY_PREFLIGHT' });
          if (pfRes?.preflight) _updatePrivacyCardUI(pfRes.preflight);
          for (let s = 1; s <= 8; s++) updateStageStatus(s, 'PASS');
          if (progressBar) progressBar.style.width = '100%';
          if (progressPercent) progressPercent.textContent = '100%';
          if (progressTitle) progressTitle.textContent = '8/8 STRICT PRIVACY READY';
          alert(`✅ Private Egress deployed & verified!\nIP: ${res.result.publicIp}`);
          checkWizardRecoveryState();
        };
      }

      const executeRepair = async (tokenOverride = null) => {
        const token = tokenOverride || (tokenInput?.value || '').trim();
        const res = await _sendBg({ action: 'REPAIR_EXISTING_PRIVATE_EGRESS', payload: { token: token || null } });
        const d = res?.result || res || {};
        if (d.code === 'REMOTE_PROVIDER_AUTH_REQUIRED' || d.error === 'MISSING_API_TOKEN') {
          const inp = prompt('DigitalOcean API token required for cloud repair:');
          if (inp && inp.trim()) return executeRepair(inp.trim());
          return;
        }
        if (res?.success && d.success) {
          alert(`✅ Private Egress Repaired!\nIP: ${d.publicIp || 'Active'}`);
          await refreshRelayNodes();
          await refreshRelayStatus();
          await window.checkAndRefreshPrivacyReadinessHUD();
        } else {
          alert(`❌ Repair failed: ${d.reason || d.code || res?.error || 'FAILED'}`);
        }
      };

      const executeDestroy = async () => {
        if (!confirm('⚠️ Permanently destroy your XPIDER Private Egress server and firewall?')) return;
        const token = (tokenInput?.value || '').trim() || prompt('Enter DigitalOcean API token to authorize teardown:');
        if (!token) return;
        const res = await _sendBg({ action: 'DESTROY_PRIVATE_EGRESS', payload: { token } });
        if (res?.success && res?.result?.success) {
          alert('✅ Private Egress destroyed.');
          await refreshRelayNodes();
          await refreshRelayStatus();
          await window.checkAndRefreshPrivacyReadinessHUD();
          checkWizardRecoveryState();
        } else {
          alert(`❌ Destroy failed: ${res?.result?.reason || res?.error || 'FAILED'}`);
        }
      };

      if (settingsRepairBtn) settingsRepairBtn.onclick = () => executeRepair();
      if (activeRepairBtn) activeRepairBtn.onclick = () => executeRepair();
      if (destroyBtn) destroyBtn.onclick = () => executeDestroy();
      if (activeDestroyBtn) activeDestroyBtn.onclick = () => executeDestroy();
      if (recoveryCleanupBtn) recoveryCleanupBtn.onclick = () => executeDestroy();
    };
    initPrivateEgressWizard();

    // ── Initial Hydration Calls ───────────────────────────────────────────
    const pgCfgRes = await _sendBg({ action: 'GET_PRIVACY_CONFIG' });
    if (pgCfgRes && pgCfgRes.lastPreflight) _updatePrivacyCardUI(pgCfgRes.lastPreflight);

    const physRes = await _sendBg({ action: 'QUERY_PHYSICAL_GATE' });
    if (physRes?.result?.status) _updatePhysicalGateUI(physRes.result.status);

    refreshRelayStatus();
    refreshRelayNodes();
    setTimeout(() => window.reconcilePrivacyReadiness({ reason: 'SIDEPANEL_INIT' }), 250);
    setTimeout(() => triggerCheckLiveEgressIp(null, false), 600);
    setTimeout(() => window.checkAndRefreshPrivacyReadinessHUD(), 400);

    // Periodic lightweight HUD sync (10s)
    if (_liveStatusPollTimer) clearInterval(_liveStatusPollTimer);
    _liveStatusPollTimer = setInterval(() => {
      window.checkAndRefreshPrivacyReadinessHUD();
    }, 10000);
  });
})();
