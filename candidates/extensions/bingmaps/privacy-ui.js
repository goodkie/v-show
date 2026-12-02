/**
 * privacy-ui.js — XPIDER Privacy Residential IP Relay UI Controller
 * Ported from XPIDER AutoForm Sender Pro for Bing Maps Business Finder (v1.2.0)
 *
 * Manages:
 * - Compact Privacy Readiness HUD, Live Egress IP Monitor & Residential Switch
 * - Settings Privacy Gateway Panel (Transport Mode, Fail-Closed, Relay Companion,
 *   Node Pool, Managed Proxy, External VPN Monitor, 5-Row Egress IP Card, Decodo Usage)
 * - Fail-Closed Pre-Start Enforcement Gate & Privacy Block Modal
 */
(function () {
  'use strict';

  function sendBgMessage(payload, timeoutMs = 12000) {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.sendMessage) {
        return resolve({ success: false, error: 'CHROME_RUNTIME_UNAVAILABLE' });
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({ success: false, error: 'BG_MESSAGE_TIMEOUT' });
        }
      }, timeoutMs);
      try {
        chrome.runtime.sendMessage(payload, (res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (chrome.runtime.lastError) {
            return resolve({ success: false, error: chrome.runtime.lastError.message });
          }
          resolve(res || { success: false, error: 'EMPTY_RESPONSE' });
        });
      } catch (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ success: false, error: err.message });
        }
      }
    });
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let lastEgressData = null;
  let lastKnownResidentialSelected = null;
  let isReconciling = false;
  let lastReconcileTs = 0;
  let pendingStartCallback = null;
  let pendingStageLabel = '';

  const DEFAULT_BING_EXT_ID = 'pklbchfpmnlhiboaalfccngnlginjcfb';

  async function triggerRegistrarBatDownload(btnEl) {
    const fb = document.getElementById('priv-relay-registrar-feedback');
    const prevText = btnEl ? btnEl.textContent : '';
    if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ 생성 중...'; }
    const extId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || DEFAULT_BING_EXT_ID;
    const res = await sendBgMessage({ action: 'DOWNLOAD_PRIVACY_RELAY_REGISTRAR', extensionId: extId });
    if (btnEl) { btnEl.disabled = false; btnEl.textContent = prevText; }

    if (res && res.success && res.batContent) {
      try {
        const filename = res.filename || 'XPIDER_BingMaps_Register_Privacy_Relay.bat';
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
        fb.textContent = '✅ XPIDER_BingMaps_Register_Privacy_Relay.bat 다운로드 완료! 파일을 1회 더블클릭 실행 후 [상태 확인]을 누르세요.';
      }
    } else if (fb) {
      fb.style.display = 'block';
      fb.style.color = '#fca5a5';
      fb.textContent = `❌ 등록 파일 생성 실패: ${(res && res.error) || 'UNKNOWN'}`;
    }
  }

  async function copyRegistrarPowerShellCmd(btnEl) {
    const fb = document.getElementById('priv-relay-registrar-feedback');
    const extId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || DEFAULT_BING_EXT_ID;
    const res = await sendBgMessage({ action: 'DOWNLOAD_PRIVACY_RELAY_REGISTRAR', extensionId: extId, mode: 'copy_only' });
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

  function updateRelayAuthHint(showAuthError) {
    const hintBox = document.getElementById('priv-relay-auth-hint');
    const originEl = document.getElementById('priv-relay-ext-origin');
    const copyBtn = document.getElementById('priv-relay-copy-origin-btn');
    const dlBtn = document.getElementById('priv-relay-download-registrar-btn');
    const copyPsBtn = document.getElementById('priv-relay-copy-ps-btn');
    if (!hintBox) return;

    const extId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) ? chrome.runtime.id : DEFAULT_BING_EXT_ID;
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
      dlBtn.onclick = () => triggerRegistrarBatDownload(dlBtn);
    }
    if (copyPsBtn && !copyPsBtn._bound) {
      copyPsBtn._bound = true;
      copyPsBtn.onclick = () => copyRegistrarPowerShellCmd(copyPsBtn);
    }
    hintBox.style.display = showAuthError ? 'block' : 'none';
  }

  function openPrivacySettings() {
    const settingsScreen = document.getElementById('settingsScreen');
    if (settingsScreen) {
      settingsScreen.classList.remove('hidden');
      const group = document.getElementById('privacy-gateway-group');
      if (group) {
        setTimeout(() => group.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      }
    }
  }

  function setResidentialFeedback(kind, msg) {
    const box = document.getElementById('residential-toggle-feedback');
    if (!box) return;
    if (!msg) {
      box.style.display = 'none';
      box.textContent = '';
      return;
    }
    box.style.display = 'block';
    box.style.background = kind === 'error'
      ? 'rgba(239,68,68,0.16)'
      : (kind === 'warn' ? 'rgba(245,158,11,0.16)' : 'rgba(34,197,94,0.14)');
    box.style.border = '1px solid ' + (kind === 'error' ? '#ef4444' : (kind === 'warn' ? '#f59e0b' : '#22c55e'));
    box.style.color = kind === 'error' ? '#fca5a5' : (kind === 'warn' ? '#fde047' : '#86efac');
    box.textContent = msg;
  }

  function updatePrivacyCardUI(pf) {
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

    const mode = pf.mode || '';
    let transportLabel = 'BLOCKED';
    let transportColor = '#f87171';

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

    if (elTr) { elTr.textContent = transportLabel; elTr.style.color = transportColor; }
    if (elEn) {
      if (pf.ready) {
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
      const isProtected = pf.ipv6Protection === 'PROTECTED'
        || pf.ipv6Protection === 'VERIFIED_IPV6_DISABLED_AND_PROXY_BLOCKED'
        || pf.ipv6Protection === 'IPV6_ROUTE_ACTIVE_BLOCKED_AT_PROXY';
      elIp.textContent = isProtected ? 'PROTECTED' : (pf.ipv6Protection || 'UNKNOWN');
      elIp.style.color = isProtected ? '#4ade80' : '#94a3b8';
    }
    if (elLc) elLc.textContent = pf.lastCheck ? new Date(pf.lastCheck).toLocaleTimeString() : 'Never';

    const reasonStr = String(pf.failureReason || '');
    if (pf.ready) {
      updateRelayAuthHint(false);
    } else if (reasonStr.includes('UNAUTHORIZED') || reasonStr.includes('401') || reasonStr.includes('TOKEN') || reasonStr.includes('NATIVE')) {
      updateRelayAuthHint(true);
    }
  }

  function renderResidentialControlState(data) {
    if (!data) return;
    const decodo = data.decodoResidential || {};
    const selected = Boolean(data.residentialProxySelected);
    lastKnownResidentialSelected = selected;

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

    if (relayAuthRequired) updateRelayAuthHint(true);
    else if (localReady) updateRelayAuthHint(false);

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

    if (badgeMain) { badgeMain.textContent = label; badgeMain.style.color = color; }
    if (badgeCompact) { badgeCompact.textContent = label.replace('RESIDENTIAL: ', ''); badgeCompact.style.color = color; }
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
      setResidentialFeedback('error', msg407);
    }
  }

  function renderDecodoUsageUI(usage) {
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
          usage.expiresAt ? `Expiry: ${String(usage.expiresAt).slice(0, 10)}` : null,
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
        metaEl.textContent = usage.koreanReason || '잔여 트래픽을 확인할 수 없습니다.';
      }
      if (compactPill) {
        compactPill.textContent = usage.status === 'API_KEY_NOT_CONFIGURED' ? 'API키 미등록' : '잔여: 미확인';
        compactPill.style.color = '#94a3b8';
      }
    }
  }

  function updateEgressIpMonitorUI(data) {
    if (!data) return;
    lastEgressData = data;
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
    const isDegraded = routeStatus !== 'VERIFIED'
      || bExit.status === 'COMPANION_PROBE_ONLY'
      || bExit.status === 'CANARY_FAILED'
      || bExit.status === 'PROXY_NOT_ENFORCED'
      || bExit.status === 'DO_NODE_ONLY_NOT_DECODO';
    const isBlocked = bExit.status === 'BLOCKED_HTTP_407' || decodo.status === 'BLOCKED_HTTP_407' || decodo.status === 'AUTH_FAILED';
    const decodoStatusStr = String(decodo.status || '');
    const decodoIsGood = decodoStatusStr.startsWith('CONNECTED') || decodoStatusStr === 'IN_USE';
    const decodoInactive = !decodoStatusStr || ['NOT_SELECTED', 'OFF_BY_OWNER', 'NOT_CONFIGURED', 'UNCONFIGURED'].includes(decodoStatusStr);
    const decodoSelectedUnverified = !decodoInactive && !decodoIsGood && !isBlocked;

    if (dot) {
      if (isBlocked) dot.style.background = '#ef4444';
      else if (decodoSelectedUnverified) dot.style.background = '#eab308';
      else if (isRouteVerified) dot.style.background = '#22c55e';
      else if (isDegraded) dot.style.background = '#eab308';
      else dot.style.background = '#94a3b8';
    }
    if (routeLabel) {
      routeLabel.textContent = 'ROUTE: ' + route;
      routeLabel.style.color = isRouteVerified ? '#38bdf8' : (isBlocked ? '#f87171' : '#cbd5e1');
    }
    if (ipVal) {
      ipVal.textContent = showExact
        ? (bExit.observedIp || data.activeRoute?.egressIp || '...')
        : (bExit.observedIpMasked || data.activeRoute?.egressIpMasked || '...');
    }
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
      rBrowserStatus.style.color = bExit.status === 'BROWSER_VERIFIED' ? '#22c55e'
        : (bExit.status === 'COMPANION_PROBE_ONLY' ? '#eab308'
          : (bExit.status === 'BLOCKED_HTTP_407' ? '#ef4444' : '#94a3b8'));
    }
    if (rBrowserIp) rBrowserIp.textContent = showExact ? (bExit.observedIp || 'UNKNOWN') : (bExit.observedIpMasked || 'UNKNOWN');
    if (rBrowserSource) rBrowserSource.textContent = 'source: ' + (bExit.source || 'NONE');

    const rDecodoStatus = document.getElementById('row-decodo-status');
    const rDecodoIp = document.getElementById('row-decodo-ip');
    const rDecodoSource = document.getElementById('row-decodo-source');
    if (rDecodoStatus) {
      rDecodoStatus.textContent = decodo.status || 'NOT_CONFIGURED';
      rDecodoStatus.style.color = decodoIsGood ? '#22c55e'
        : (decodoStatusStr.includes('407') || decodo.status === 'AUTH_FAILED' ? '#ef4444'
          : (decodoSelectedUnverified ? '#eab308' : '#94a3b8'));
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

    renderResidentialControlState(data);
    if (data.decodoUsage) renderDecodoUsageUI(data.decodoUsage);
  }

  async function refreshPrivacyHud() {
    const pill = document.getElementById('privacy-ready-pill');
    const overrideBanner = document.getElementById('privacy-override-indicator');
    const quickConnectBtn = document.getElementById('privacy-quick-connect-btn');

    if (quickConnectBtn && !quickConnectBtn._bound) {
      quickConnectBtn._bound = true;
      quickConnectBtn.onclick = () => triggerRegistrarBatDownload(quickConnectBtn);
    }

    const res = await sendBgMessage({ action: 'GET_PRIVACY_GATEWAY_STATE', reconcile: false });
    if (!res || !res.success || !res.state) {
      if (pill) { pill.textContent = '🛡️ 보안 연결 필요'; pill.style.color = '#f87171'; }
      if (quickConnectBtn) quickConnectBtn.style.display = 'block';
      return;
    }
    const st = res.state;
    if (overrideBanner) {
      overrideBanner.classList.toggle('hidden', !st.runScopedDirectPrivacy);
    }
    if (pill) {
      if (st.runScopedDirectPrivacy) {
        pill.textContent = '⚡ 보안 임시 해제 (이번 실행만)';
        pill.style.color = '#fde047';
        if (quickConnectBtn) quickConnectBtn.style.display = 'none';
      } else if (!st.enabled || (!st.failClosed && st.mode === 'DIRECT')) {
        pill.textContent = st.failClosed ? '🛡️ 보안 꺼짐 (수집 차단)' : '🛡️ 보안 꺼짐 (직접 연결)';
        pill.style.color = st.failClosed ? '#f87171' : '#38bdf8';
        if (quickConnectBtn) quickConnectBtn.style.display = 'none';
      } else if (st.isGateReady) {
        pill.textContent = '🛡️ 보안 연결됨 (보호 중)';
        pill.style.color = '#22c55e';
        if (quickConnectBtn) quickConnectBtn.style.display = 'none';
      } else if (st.lastPreflight?.verifying || st.lastPreflight?.provisional) {
        pill.textContent = '🛡️ 보안 확인 중...';
        pill.style.color = '#38bdf8';
      } else {
        const reason = String(st.failureReason || 'RELAY_OFFLINE');
        const needsAuth = reason.includes('UNAUTHORIZED') || reason.includes('401') || reason.includes('TOKEN') || reason.includes('NATIVE');
        pill.textContent = needsAuth ? '🛡️ 최초 1회 연결 필요' : '🛡️ 보안 연결 대기 (오프라인)';
        pill.style.color = needsAuth ? '#fbbf24' : '#f87171';
        if (quickConnectBtn) quickConnectBtn.style.display = needsAuth ? 'block' : 'none';
      }
    }
    if (st.lastPreflight) updatePrivacyCardUI(st.lastPreflight);
    if (st.egressMonitor) updateEgressIpMonitorUI(st.egressMonitor);
  }

  function updateRelayStatusUI(statusObj, errorReason = null) {
    const badge = document.getElementById('priv-relay-daemon-badge');
    const nodeDisp = document.getElementById('priv-relay-active-node-display');
    const fpDisp = document.getElementById('priv-relay-fingerprint-display');
    if (statusObj) {
      if (badge) {
        if (statusObj.relayReady) {
          badge.textContent = 'ONLINE / READY';
          badge.style.color = '#4ade80';
          badge.style.background = 'rgba(34, 197, 94, 0.18)';
          badge.style.border = '1px solid #22c55e';
        } else {
          badge.textContent = statusObj.totalNodes === 0 ? 'ONLINE / NO NODES' : 'STANDBY';
          badge.style.color = '#fde047';
          badge.style.background = 'rgba(234, 179, 8, 0.2)';
          badge.style.border = '1px solid #eab308';
        }
      }
      updateRelayAuthHint(false);
      if (nodeDisp) nodeDisp.textContent = statusObj.selectedEgressId || 'None';
      if (fpDisp) {
        fpDisp.textContent = statusObj.egressFingerprint
          ? `sha256:${String(statusObj.egressFingerprint).slice(0, 14)}...`
          : (statusObj.residentialProxy?.observedIpMasked || 'Standby');
      }
    } else {
      const isUnauth = errorReason === 'HTTP_401' || errorReason === 'HTTP_401_UNAUTHORIZED' || errorReason === 'TOKEN_DESYNC_401' || errorReason === 'PRIVACY_RELAY_UNAUTHORIZED' || String(errorReason || '').includes('401') || String(errorReason || '').includes('UNAUTHORIZED');
      if (badge) {
        badge.textContent = isUnauth ? 'UNAUTH (401)' : (errorReason ? `OFFLINE (${errorReason})` : 'OFFLINE');
        badge.style.color = isUnauth ? '#fbbf24' : '#f87171';
        badge.style.background = isUnauth ? 'rgba(245, 158, 11, 0.2)' : 'rgba(239, 68, 68, 0.2)';
        badge.style.border = isUnauth ? '1px solid #f59e0b' : '1px solid #ef4444';
      }
      updateRelayAuthHint(isUnauth);
      if (nodeDisp) nodeDisp.textContent = '—';
      if (fpDisp) fpDisp.textContent = errorReason || 'Offline';
    }
  }

  async function refreshRelayStatus() {
    const res = await sendBgMessage({ action: 'QUERY_PRIVACY_RELAY_STATUS' });
    if (res && res.success && res.result && res.result.status) {
      updateRelayStatusUI(res.result.status);
    } else {
      updateRelayStatusUI(null, (res && (res.failureReason || res.error)) || 'OFFLINE');
    }
  }

  async function fetchAndRenderDiagnostics(overrideStatus = null) {
    const extIdEl = document.getElementById('priv-diag-ext-id');
    const nhEl = document.getElementById('priv-diag-native-host');
    const buildEl = document.getElementById('priv-diag-companion-build');
    const portEl = document.getElementById('priv-diag-port-health');
    const tokenEl = document.getElementById('priv-diag-auth-token');
    const poolEl = document.getElementById('priv-diag-pool-state');
    const faultEl = document.getElementById('priv-diag-failure-reason');

    const res = await sendBgMessage({ action: 'QUERY_PRIVACY_RELAY_DIAGNOSTICS' });
    if (!res || !res.success || !res.report) {
      if (faultEl) faultEl.textContent = res?.error || 'DIAG_FAILED';
      return;
    }
    const r = res.report;
    if (extIdEl) extIdEl.textContent = r.extensionId || 'unknown';
    if (nhEl) {
      if (r.nativeHost && r.nativeHost.success !== false && !r.nativeHost.error) {
        nhEl.textContent = 'OK (Authorized)';
        nhEl.style.color = '#4ade80';
      } else {
        nhEl.textContent = r.nativeHost?.error || 'Unavailable';
        nhEl.style.color = '#f87171';
      }
    }
    if (buildEl) {
      buildEl.textContent = r.port18989Health?.data?.companionBuildId || r.port18989Health?.data?.version || '—';
    }
    if (portEl) {
      portEl.textContent = r.port18989Health?.ok
        ? `OK (PID ${r.port18989Health.data?.pid || '?'}, relayReady=${r.port18989Health.data?.relayReady})`
        : (r.port18989Health?.error || 'OFFLINE');
      portEl.style.color = r.port18989Health?.ok ? '#4ade80' : '#f87171';
    }
    if (tokenEl) {
      tokenEl.textContent = r.hasTokenInMemory ? 'Loaded (Memory-Only)' : (r.statusAuth?.ok ? 'Verified' : 'Missing');
      tokenEl.style.color = (r.hasTokenInMemory || r.statusAuth?.ok) ? '#4ade80' : '#fde047';
    }
    if (poolEl) {
      poolEl.textContent = r.port18989Health?.data?.selectedEgressId || '—';
    }
    if (faultEl) {
      const fault = overrideStatus || r.failureReason || (r.statusAuth?.ok ? 'NONE (HEALTHY)' : 'CHECK_AUTH');
      faultEl.textContent = fault;
      faultEl.style.color = (fault === 'NONE (HEALTHY)' || fault === 'OPERATIONAL') ? '#4ade80' : '#f87171';
    }
  }

  function renderRelayNodesList(nodes = [], activeNodeId = null) {
    const container = document.getElementById('priv-relay-node-list-container');
    const countEl = document.getElementById('priv-relay-node-count');
    if (countEl) countEl.textContent = String(nodes.length);
    if (!container) return;
    if (!nodes.length) {
      container.innerHTML = '<div class="privacy-muted-center">No egress nodes configured.</div>';
      return;
    }
    container.innerHTML = nodes.map((n) => {
      const isActive = n.id === activeNodeId;
      const healthColor = n.lastHealth === 'HEALTHY' ? '#34d399' : (n.lastHealth === 'UNHEALTHY' ? '#f87171' : '#94a3b8');
      return `
        <div style="display:flex;justify-content:space-between;align-items:center;padding:3px 4px;border-bottom:1px solid #1e293b;background:${isActive ? 'rgba(56,189,248,0.1)' : 'transparent'};">
          <div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:240px;">
            ${isActive ? '<span style="color:#34d399;font-weight:700;margin-right:4px;">● ACTIVE</span>' : ''}
            <span style="color:#38bdf8;font-weight:600;">${escapeHtml(n.id)}</span>
            <span style="color:#94a3b8;font-size:8.5px;">[${escapeHtml(n.type)}] ${escapeHtml(n.host)}:${escapeHtml(n.port)}</span>
            <span style="color:${healthColor};font-size:8.5px;">[${escapeHtml(n.lastHealth || 'UNKNOWN')}]</span>
          </div>
          <button type="button" class="priv-remove-node-btn pbtn pbtn-danger pbtn-xs" data-node-id="${escapeHtml(n.id)}">Del</button>
        </div>`;
    }).join('');

    container.querySelectorAll('.priv-remove-node-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const nodeId = btn.getAttribute('data-node-id');
        if (!nodeId) return;
        await sendBgMessage({ action: 'REMOVE_PRIVACY_RELAY_NODE', nodeId });
        refreshRelayNodes();
        refreshRelayStatus();
      });
    });
  }

  async function refreshRelayNodes() {
    const res = await sendBgMessage({ action: 'GET_PRIVACY_RELAY_NODES' });
    if (res && res.success && res.result && Array.isArray(res.result.nodes)) {
      renderRelayNodesList(res.result.nodes, res.result.activeNodeId);
    }
  }

  async function triggerCheckLiveEgressIp(btnElement = null, force = true) {
    if (btnElement) {
      btnElement.disabled = true;
      btnElement.textContent = 'Checking...';
    }
    const res = await sendBgMessage({ action: 'CHECK_LIVE_EGRESS_IP', force }, 15000);
    if (btnElement) {
      btnElement.disabled = false;
      btnElement.textContent = btnElement.id === 'egress-check-ip-btn' ? 'IP 확인' : '🔄 Check IP';
    }
    if (res && res.success && res.egressMonitor) {
      updateEgressIpMonitorUI(res.egressMonitor);
    }
    refreshPrivacyHud();
  }

  async function reconcilePrivacyReadiness(force = false) {
    const now = Date.now();
    if (isReconciling || (!force && now - lastReconcileTs < 4000)) return;
    isReconciling = true;
    lastReconcileTs = now;
    try {
      const res = await sendBgMessage({ action: 'RUN_PRIVACY_PREFLIGHT', options: { autoStart: false } }, 12000);
      if (res && res.success && res.preflight) {
        updatePrivacyCardUI(res.preflight);
      }
      await refreshPrivacyHud();
    } finally {
      isReconciling = false;
    }
  }

  async function handleResidentialToggleChange(targetEnabled) {
    const tMain = document.getElementById('residential-proxy-toggle');
    const tCompact = document.getElementById('residential-proxy-toggle-compact');
    const prevState = lastKnownResidentialSelected;
    if (tMain) { tMain.disabled = true; tMain.checked = targetEnabled; }
    if (tCompact) { tCompact.disabled = true; tCompact.checked = targetEnabled; }
    setResidentialFeedback('warn', targetEnabled
      ? '⏳ Decodo 주거용 프록시 ON 전환 및 인증/출구 IP 검증 중...'
      : '⏳ Decodo 주거용 프록시 OFF 전환(자격증명 보존) 및 DigitalOcean 보호 릴레이 검증 중...');

    const res = await sendBgMessage({ action: 'TOGGLE_RESIDENTIAL_PROXY', enabled: targetEnabled, verifyNow: true }, 20000);
    if (tMain) tMain.disabled = false;
    if (tCompact) tCompact.disabled = false;

    if (!res || !res.success) {
      const rollbackVal = prevState !== null ? prevState : !targetEnabled;
      if (tMain) tMain.checked = rollbackVal;
      if (tCompact) tCompact.checked = rollbackVal;
      setResidentialFeedback('error', `❌ 전환 실패(${res?.error || 'COMPANION_OFFLINE'}) — 이전 상태(${rollbackVal ? 'ON' : 'OFF'})로 복원되었습니다.`);
      return;
    }
    if (res.egressMonitor) updateEgressIpMonitorUI(res.egressMonitor);
    else triggerCheckLiveEgressIp(null, true);
    if (res.preflight) updatePrivacyCardUI(res.preflight);
    refreshPrivacyHud();

    const pauseNote = res.pausedActiveCampaign ? ' [진행 중 Stage 2가 안전하게 일시정지됨]' : '';
    if (!res.residentialProxySelected) {
      const okProt = Boolean(res.verification && res.verification.verified);
      setResidentialFeedback(okProt ? 'ok' : 'error', okProt
        ? `✅ Residential OFF 적용 완료(자격증명 보존). 검증된 보호 릴레이(DigitalOcean)로 라우팅됩니다.${pauseNote}`
        : `⛔ Residential OFF 적용됨. 단, 검증된 보호 릴레이가 없어 PRIVACY: BLOCKED 상태 유지(직접 연결 금지).${pauseNote}`);
    } else {
      const okRes = Boolean(res.verification && res.verification.verified);
      setResidentialFeedback(okRes ? 'ok' : 'error', okRes
        ? `✅ Residential ON 검증 완료 (Decodo 주거용 출구 IP 확인).${pauseNote}`
        : `⛔ Residential ON 전환되었으나 검증 차단(${res.verification?.status || res.verification?.reason || 'UNVERIFIED'}).${pauseNote}`);
    }
  }

  async function refreshDecodoUsage(forceRefresh = true) {
    const btn = document.getElementById('decodo-usage-refresh-btn');
    if (btn) { btn.disabled = true; btn.textContent = '조회 중...'; }
    const res = await sendBgMessage({ action: 'GET_DECODO_USAGE', refresh: forceRefresh, fetch: true }, 15000);
    if (btn) { btn.disabled = false; btn.textContent = '🔄 잔여 조회'; }
    if (res && res.usage) {
      renderDecodoUsageUI(res.usage);
    } else {
      renderDecodoUsageUI({
        status: 'USAGE_UNAVAILABLE',
        isLive: false,
        koreanReason: `컴패니언 조회 실패: ${res?.error || res?.reason || 'OFFLINE'}`
      });
    }
  }

  function showPrivacyBlockModal(reason, stageLabel = '', onProceedCallback = null) {
    pendingStartCallback = onProceedCallback;
    pendingStageLabel = stageLabel || 'Collection';

    const overlay = document.getElementById('privacy-block-modal-overlay');
    const msgEl = document.getElementById('privacy-block-modal-msg');
    const codeEl = document.getElementById('privacy-block-reason-code');
    const hintEl = document.getElementById('privacy-block-hint');
    if (!overlay) return;

    const reasonStr = String(reason || 'PRIVACY_GATE_NOT_READY');
    if (msgEl) {
      msgEl.textContent = `[${pendingStageLabel}] 보호된 Privacy Relay/Proxy 경로가 검증되지 않아 Fail-Closed 정책으로 시작이 차단되었습니다.`;
    }
    if (codeEl) codeEl.textContent = `REASON: ${reasonStr}`;

    const needsAuth = reasonStr.includes('401') || reasonStr.includes('UNAUTHORIZED') || reasonStr.includes('TOKEN') || reasonStr.includes('FORBIDDEN') || reasonStr.includes('NATIVE_HOST');
    const regBatModalBtn = document.getElementById('privacy-block-action-register-bat');
    if (regBatModalBtn) {
      regBatModalBtn.style.display = needsAuth ? 'block' : 'none';
      regBatModalBtn.onclick = () => triggerRegistrarBatDownload(regBatModalBtn);
    }

    if (hintEl) {
      if (needsAuth) {
        hintEl.classList.remove('hidden');
        hintEl.textContent = '💡 최초 1회 연결 필요: 아래 [🔑 1클릭 보안 연결 파일 받기 (.bat)]을 눌러 받은 파일을 1회 더블클릭 실행한 뒤 Retry Preflight를 클릭하세요.';
      } else if (reasonStr.includes('407')) {
        hintEl.classList.remove('hidden');
        hintEl.textContent = '💡 Decodo HTTP 407 차단: 잔여 트래픽/인증 정보를 확인하거나 상단 레지던셜 IP 스위치를 OFF로 전환해 DigitalOcean 보호 릴레이를 사용하세요.';
      } else {
        hintEl.classList.add('hidden');
      }
    }
    overlay.classList.remove('hidden');
  }

  function hidePrivacyBlockModal() {
    const overlay = document.getElementById('privacy-block-modal-overlay');
    if (overlay) overlay.classList.add('hidden');
  }

  /**
   * Fail-Closed Pre-Start Enforcement Gate called before Stage 1, Stage 2, and AutoCruiser Pro
   */
  async function ensurePrivacyBeforeStart(stageLabel, onProceed) {
    const cfgRes = await sendBgMessage({ action: 'GET_PRIVACY_CONFIG' });
    if (!cfgRes || !cfgRes.success || !cfgRes.config) {
      // Fallback if PrivacyGateway unavailable
      if (typeof onProceed === 'function') onProceed();
      return true;
    }

    if (cfgRes.runScopedDirectPrivacy) {
      if (typeof onProceed === 'function') onProceed();
      return true;
    }

    const cfg = cfgRes.config;
    if (!cfg.enabled && !cfg.failClosed) {
      if (typeof onProceed === 'function') onProceed();
      return true;
    }

    if (cfg.transportMode === 'DIRECT' && !cfg.failClosed) {
      if (typeof onProceed === 'function') onProceed();
      return true;
    }

    // Layer 2 Enforcement: Ensure enforced proxy/relay + authoritative preflight
    const prepRes = await sendBgMessage({ action: 'ENSURE_ENFORCED_PRIVACY_FOR_START' }, 15000);
    const prep = prepRes && prepRes.result ? prepRes.result : null;
    if (prep && prep.ready) {
      await refreshPrivacyHud();
      if (typeof onProceed === 'function') onProceed();
      return true;
    }

    const failReason = (prep && (prep.failureReason || prep.reason)) || (prepRes && prepRes.error) || 'PRIVACY_GATE_NOT_READY';
    await refreshPrivacyHud();
    showPrivacyBlockModal(failReason, stageLabel, onProceed);
    return false;
  }

  async function savePrivacyPartialConfig(patch) {
    const res = await sendBgMessage({ action: 'GET_PRIVACY_CONFIG' });
    const current = (res && res.config) ? res.config : {};
    const merged = Object.assign({}, current, patch);
    await sendBgMessage({ action: 'SET_PRIVACY_CONFIG', config: merged });
    await reconcilePrivacyReadiness(true);
  }

  async function hydratePrivacySettings() {
    const res = await sendBgMessage({ action: 'GET_PRIVACY_CONFIG' });
    if (!res || !res.success || !res.config) return;
    const cfg = res.config;

    const gwToggle = document.getElementById('privacy-gateway-toggle');
    const modeSelect = document.getElementById('privacy-transport-mode-select');
    const fcToggle = document.getElementById('privacy-fail-closed-toggle');
    const keepToggle = document.getElementById('privacy-keep-relay-enforced-toggle');
    const relayModeSel = document.getElementById('privacy-relay-mode-select');
    const pHost = document.getElementById('privacy-proxy-host');
    const pPort = document.getElementById('privacy-proxy-port');
    const pUser = document.getElementById('privacy-proxy-user');
    const pPass = document.getElementById('privacy-proxy-pass');
    const pRem = document.getElementById('privacy-proxy-remember-pass');
    const vpnCheck = document.getElementById('privacy-vpn-confirm-checkbox');

    if (gwToggle) gwToggle.checked = cfg.enabled !== false;
    if (fcToggle) fcToggle.checked = cfg.failClosed !== false;
    if (keepToggle) keepToggle.checked = cfg.keepPrivacyRelayEnforcedBetweenCampaigns !== false;
    if (modeSelect) {
      const raw = cfg.transportMode || 'PRIVACY_RELAY';
      modeSelect.value = raw === 'SYSTEM_VPN' ? 'EXTERNAL_VPN_MONITOR' : raw;
      updateTransportVisibility(modeSelect.value);
    }
    if (relayModeSel) relayModeSel.value = cfg.relayRotationMode || 'FIXED';
    if (pHost) pHost.value = cfg.proxyHost || '';
    if (pPort) pPort.value = cfg.proxyPort || 1080;
    if (pUser) pUser.value = cfg.proxyUsername || '';
    if (pPass) pPass.value = cfg.proxyPassword || '';
    if (pRem) pRem.checked = Boolean(cfg.rememberPassword);
    if (vpnCheck) vpnCheck.checked = Boolean(cfg.systemVpnConfirmed);
    updateVpnBadge(Boolean(cfg.systemVpnConfirmed));

    if (res.lastPreflight) updatePrivacyCardUI(res.lastPreflight);
  }

  function updateTransportVisibility(modeVal) {
    const isProxy = modeVal === 'SOCKS5' || modeVal === 'HTTPS_PROXY';
    const isVpn = modeVal === 'EXTERNAL_VPN_MONITOR' || modeVal === 'SYSTEM_VPN';
    const isRelay = modeVal === 'PRIVACY_RELAY';
    const proxyBox = document.getElementById('privacy-proxy-config-fields');
    const vpnBox = document.getElementById('privacy-system-vpn-fields');
    const relayBox = document.getElementById('privacy-relay-config-fields');
    if (proxyBox) proxyBox.style.display = isProxy ? 'flex' : 'none';
    if (vpnBox) vpnBox.style.display = isVpn ? 'flex' : 'none';
    if (relayBox) relayBox.style.display = isRelay ? 'flex' : 'none';
  }

  function updateVpnBadge(confirmed) {
    const badge = document.getElementById('privacy-vpn-status-badge');
    if (!badge) return;
    badge.textContent = confirmed ? 'VPN OBSERVED (MONITOR ONLY)' : 'NOT CONFIRMED';
    badge.style.color = confirmed ? '#fde047' : '#f87171';
    badge.style.borderColor = confirmed ? '#eab308' : '#ef4444';
  }

  function bindEvents() {
    const closeTopBtn = document.getElementById('closeSettingsTopBtn');
    const settingsScreen = document.getElementById('settingsScreen');
    if (closeTopBtn && settingsScreen) {
      closeTopBtn.addEventListener('click', () => settingsScreen.classList.add('hidden'));
    }

    const openPrivBtn = document.getElementById('open-privacy-settings-btn');
    if (openPrivBtn) openPrivBtn.addEventListener('click', openPrivacySettings);

    const clearOverrideBtn = document.getElementById('privacy-clear-override-btn');
    if (clearOverrideBtn) {
      clearOverrideBtn.addEventListener('click', async () => {
        await sendBgMessage({ action: 'SET_RUN_SCOPED_DIRECT_PRIVACY', enabled: false });
        await refreshPrivacyHud();
      });
    }

    // Master Privacy Gateway toggles
    const gwToggle = document.getElementById('privacy-gateway-toggle');
    if (gwToggle) {
      gwToggle.addEventListener('change', () => savePrivacyPartialConfig({ enabled: gwToggle.checked }));
    }
    const fcToggle = document.getElementById('privacy-fail-closed-toggle');
    if (fcToggle) {
      fcToggle.addEventListener('change', () => savePrivacyPartialConfig({ failClosed: fcToggle.checked }));
    }
    const keepToggle = document.getElementById('privacy-keep-relay-enforced-toggle');
    if (keepToggle) {
      keepToggle.addEventListener('change', () => savePrivacyPartialConfig({ keepPrivacyRelayEnforcedBetweenCampaigns: keepToggle.checked }));
    }
    const modeSelect = document.getElementById('privacy-transport-mode-select');
    if (modeSelect) {
      modeSelect.addEventListener('change', async () => {
        updateTransportVisibility(modeSelect.value);
        const patch = { transportMode: modeSelect.value };
        if (modeSelect.value !== 'EXTERNAL_VPN_MONITOR') {
          patch.systemVpnConfirmed = false;
          updateVpnBadge(false);
        }
        await savePrivacyPartialConfig(patch);
      });
    }

    // Managed proxy inputs
    const saveProxyFields = () => {
      const host = (document.getElementById('privacy-proxy-host')?.value || '').trim();
      const port = parseInt(document.getElementById('privacy-proxy-port')?.value || '1080', 10) || 1080;
      const username = (document.getElementById('privacy-proxy-user')?.value || '').trim();
      const password = document.getElementById('privacy-proxy-pass')?.value || '';
      const rememberPassword = Boolean(document.getElementById('privacy-proxy-remember-pass')?.checked);
      savePrivacyPartialConfig({ proxyHost: host, proxyPort: port, proxyUsername: username, proxyPassword: password, rememberPassword });
    };
    ['privacy-proxy-host', 'privacy-proxy-port', 'privacy-proxy-user', 'privacy-proxy-pass', 'privacy-proxy-remember-pass'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('change', saveProxyFields);
    });

    // External VPN verify / revoke
    const vpnVerifyBtn = document.getElementById('privacy-vpn-verify-btn');
    if (vpnVerifyBtn) {
      vpnVerifyBtn.addEventListener('click', async () => {
        const res = await sendBgMessage({ action: 'VERIFY_SYSTEM_VPN' });
        updateVpnBadge(Boolean(res && res.success));
        if (res && res.preflight) updatePrivacyCardUI(res.preflight);
        refreshPrivacyHud();
      });
    }
    const vpnRevokeBtn = document.getElementById('privacy-vpn-revoke-btn');
    if (vpnRevokeBtn) {
      vpnRevokeBtn.addEventListener('click', async () => {
        const res = await sendBgMessage({ action: 'REVOKE_SYSTEM_VPN' });
        updateVpnBadge(false);
        const ck = document.getElementById('privacy-vpn-confirm-checkbox');
        if (ck) ck.checked = false;
        if (res && res.preflight) updatePrivacyCardUI(res.preflight);
        refreshPrivacyHud();
      });
    }

    // Relay Companion controls
    const relayModeSel = document.getElementById('privacy-relay-mode-select');
    if (relayModeSel) {
      relayModeSel.addEventListener('change', async () => {
        await sendBgMessage({ action: 'SET_PRIVACY_RELAY_MODE', rotationMode: relayModeSel.value });
        refreshRelayStatus();
      });
    }

    const rotateBtn = document.getElementById('priv-relay-rotate-btn');
    if (rotateBtn) {
      rotateBtn.addEventListener('click', async () => {
        rotateBtn.disabled = true;
        rotateBtn.textContent = '⏳ Rotating...';
        await sendBgMessage({ action: 'ROTATE_PRIVACY_RELAY', reason: 'OWNER_MANUAL_CLICK' });
        rotateBtn.disabled = false;
        rotateBtn.textContent = '🔄 Rotate Egress';
        refreshRelayStatus();
        refreshRelayNodes();
        triggerCheckLiveEgressIp(null, true);
      });
    }

    const repairBtn = document.getElementById('priv-relay-repair-btn');
    if (repairBtn) {
      repairBtn.addEventListener('click', async () => {
        repairBtn.disabled = true;
        repairBtn.textContent = '⚡ Starting...';
        const diagBox = document.getElementById('priv-relay-diagnostics-box');
        if (diagBox) diagBox.style.display = 'flex';
        const res = await sendBgMessage({ action: 'START_PRIVACY_RELAY_NATIVE' });
        if (!res || !res.success) {
          updateRelayStatusUI(null, res?.failureReason || res?.error || 'NATIVE_HOST_ERROR');
          await fetchAndRenderDiagnostics(res?.failureReason || res?.error);
          repairBtn.disabled = false;
          repairBtn.textContent = '⚡ Start / Repair';
          return;
        }
        for (let i = 0; i < 6; i++) {
          await new Promise((r) => setTimeout(r, 800));
          const stRes = await sendBgMessage({ action: 'QUERY_PRIVACY_RELAY_STATUS' });
          if (stRes && stRes.success && stRes.result && stRes.result.status) {
            updateRelayStatusUI(stRes.result.status);
            break;
          }
        }
        repairBtn.disabled = false;
        repairBtn.textContent = '⚡ Start / Repair';
        await refreshRelayNodes();
        await fetchAndRenderDiagnostics();
        await reconcilePrivacyReadiness(true);
        await triggerCheckLiveEgressIp(null, true);
      });
    }

    const diagToggle = document.getElementById('priv-relay-diag-toggle-btn');
    const diagBox = document.getElementById('priv-relay-diagnostics-box');
    if (diagToggle && diagBox) {
      diagToggle.addEventListener('click', () => {
        const isHidden = diagBox.style.display === 'none';
        diagBox.style.display = isHidden ? 'flex' : 'none';
        if (isHidden) fetchAndRenderDiagnostics();
      });
    }
    const diagRefresh = document.getElementById('priv-relay-diag-refresh-btn');
    if (diagRefresh) diagRefresh.addEventListener('click', () => fetchAndRenderDiagnostics());

    // Node pool add form
    const toggleAddBtn = document.getElementById('priv-relay-toggle-add-btn');
    const addForm = document.getElementById('priv-relay-add-form');
    const cancelNodeBtn = document.getElementById('priv-node-cancel-btn');
    const saveNodeBtn = document.getElementById('priv-node-save-btn');
    const nodeMsg = document.getElementById('priv-node-status-msg');
    if (toggleAddBtn && addForm) {
      toggleAddBtn.addEventListener('click', () => {
        const hidden = addForm.style.display === 'none';
        addForm.style.display = hidden ? 'flex' : 'none';
        toggleAddBtn.textContent = hidden ? '✖ Close' : '➕ Add Node';
      });
    }
    if (cancelNodeBtn && addForm) {
      cancelNodeBtn.addEventListener('click', () => {
        addForm.style.display = 'none';
        if (toggleAddBtn) toggleAddBtn.textContent = '➕ Add Node';
      });
    }
    if (saveNodeBtn) {
      saveNodeBtn.addEventListener('click', async () => {
        const host = (document.getElementById('priv-node-host')?.value || '').trim();
        const port = parseInt(document.getElementById('priv-node-port')?.value || '0', 10);
        if (!host || !port || port < 1 || port > 65535) {
          if (nodeMsg) {
            nodeMsg.style.display = 'block';
            nodeMsg.style.color = '#fca5a5';
            nodeMsg.textContent = '❌ 유효한 Host와 Port(1~65535)를 입력하세요.';
          }
          return;
        }
        saveNodeBtn.disabled = true;
        const payload = {
          type: document.getElementById('priv-node-type')?.value || 'HTTP_PROXY',
          name: (document.getElementById('priv-node-name')?.value || '').trim(),
          host,
          port,
          username: (document.getElementById('priv-node-user')?.value || '').trim(),
          password: document.getElementById('priv-node-pass')?.value || '',
          enabled: true
        };
        const addRes = await sendBgMessage({ action: 'ADD_PRIVACY_RELAY_NODE', nodeData: payload });
        saveNodeBtn.disabled = false;
        if (addRes && addRes.success && addRes.result && addRes.result.success) {
          if (addRes.result.node && addRes.result.node.id) {
            await sendBgMessage({ action: 'SELECT_PRIVACY_RELAY_EGRESS', egressId: addRes.result.node.id });
          }
          if (nodeMsg) {
            nodeMsg.style.display = 'block';
            nodeMsg.style.color = '#86efac';
            nodeMsg.textContent = '✅ 노드가 추가 및 활성화되었습니다.';
          }
          ['priv-node-host', 'priv-node-port', 'priv-node-user', 'priv-node-pass', 'priv-node-name'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.value = '';
          });
          refreshRelayNodes();
          refreshRelayStatus();
        } else if (nodeMsg) {
          nodeMsg.style.display = 'block';
          nodeMsg.style.color = '#fca5a5';
          nodeMsg.textContent = `❌ 저장 실패: ${addRes?.error || addRes?.result?.reason || 'ERROR'}`;
        }
      });
    }

    // Preflight, 1-Click Registrar & Restore buttons
    const regBatBtn = document.getElementById('priv-relay-register-bat-btn');
    if (regBatBtn) {
      regBatBtn.addEventListener('click', () => triggerRegistrarBatDownload(regBatBtn));
    }
    const quickConnBtn = document.getElementById('privacy-quick-connect-btn');
    if (quickConnBtn && !quickConnBtn._bound) {
      quickConnBtn._bound = true;
      quickConnBtn.addEventListener('click', () => triggerRegistrarBatDownload(quickConnBtn));
    }
    const preflightBtn = document.getElementById('priv-run-preflight-btn');
    if (preflightBtn) {
      preflightBtn.addEventListener('click', async () => {
        preflightBtn.disabled = true;
        preflightBtn.textContent = '⏳ 확인 중...';
        await reconcilePrivacyReadiness(true);
        await refreshRelayStatus();
        await triggerCheckLiveEgressIp(null, true);
        preflightBtn.disabled = false;
        preflightBtn.textContent = '🔄 상태 확인';
      });
    }
    const restoreBtn = document.getElementById('priv-restore-settings-btn');
    if (restoreBtn) {
      restoreBtn.addEventListener('click', async () => {
        restoreBtn.disabled = true;
        await sendBgMessage({ action: 'RESTORE_PRIVACY_SETTINGS' });
        restoreBtn.disabled = false;
        await refreshPrivacyHud();
      });
    }

    // Egress IP Monitor & Masked toggle
    const toggleIpVisibility = () => {
      const current = localStorage.getItem('xpider_show_exact_ip') === 'true';
      localStorage.setItem('xpider_show_exact_ip', (!current).toString());
      if (lastEgressData) updateEgressIpMonitorUI(lastEgressData);
    };
    const toggleBtn1 = document.getElementById('egress-ip-toggle-btn');
    const toggleBtn2 = document.getElementById('egress-table-toggle-ip-btn');
    const checkBtn1 = document.getElementById('egress-check-ip-btn');
    const checkBtn2 = document.getElementById('egress-table-refresh-btn');
    if (toggleBtn1) toggleBtn1.addEventListener('click', toggleIpVisibility);
    if (toggleBtn2) toggleBtn2.addEventListener('click', toggleIpVisibility);
    if (checkBtn1) checkBtn1.addEventListener('click', () => triggerCheckLiveEgressIp(checkBtn1, true));
    if (checkBtn2) checkBtn2.addEventListener('click', () => triggerCheckLiveEgressIp(checkBtn2, true));

    // Independent Residential Proxy Toggle (Main + Compact)
    const tMain = document.getElementById('residential-proxy-toggle');
    const tCompact = document.getElementById('residential-proxy-toggle-compact');
    if (tMain) tMain.addEventListener('change', () => handleResidentialToggleChange(Boolean(tMain.checked)));
    if (tCompact) tCompact.addEventListener('change', () => handleResidentialToggleChange(Boolean(tCompact.checked)));

    // Decodo Traffic Usage & DPAPI Key controls
    const usageRefBtn = document.getElementById('decodo-usage-refresh-btn');
    const saveKeyBtn = document.getElementById('decodo-api-key-save-btn');
    const delKeyBtn = document.getElementById('decodo-api-key-delete-btn');
    const keyInput = document.getElementById('decodo-api-key-input');
    const keyStatus = document.getElementById('decodo-api-key-status');
    if (usageRefBtn) usageRefBtn.addEventListener('click', () => refreshDecodoUsage(true));
    if (saveKeyBtn && keyInput) {
      saveKeyBtn.addEventListener('click', async () => {
        const val = (keyInput.value || '').trim();
        if (!val || val.length < 12) {
          if (keyStatus) { keyStatus.style.color = '#fca5a5'; keyStatus.textContent = '⚠️ 유효한 Decodo Public API 키를 입력하세요 (12자 이상).'; }
          return;
        }
        saveKeyBtn.disabled = true;
        const res = await sendBgMessage({ action: 'SAVE_DECODO_API_KEY', apiKey: val });
        saveKeyBtn.disabled = false;
        keyInput.value = '';
        if (res && res.success) {
          if (keyStatus) { keyStatus.style.color = '#86efac'; keyStatus.textContent = '✅ DPAPI 암호화 저장 완료. 잔여 트래픽을 조회합니다...'; }
          refreshDecodoUsage(true);
        } else if (keyStatus) {
          keyStatus.style.color = '#fca5a5';
          keyStatus.textContent = `❌ 저장 실패: ${res?.error || res?.reason || 'ERROR'}`;
        }
      });
    }
    if (delKeyBtn) {
      delKeyBtn.addEventListener('click', async () => {
        delKeyBtn.disabled = true;
        const res = await sendBgMessage({ action: 'DELETE_DECODO_API_KEY' });
        delKeyBtn.disabled = false;
        if (keyInput) keyInput.value = '';
        if (res && res.success) {
          if (keyStatus) { keyStatus.style.color = '#fde047'; keyStatus.textContent = '🗑️ 저장된 Decodo Public API 키가 삭제되었습니다.'; }
          if (res.usage) renderDecodoUsageUI(res.usage);
        }
      });
    }

    // Privacy Block Modal actions
    const modalRepairBtn = document.getElementById('privacy-block-action-repair');
    const modalRetryBtn = document.getElementById('privacy-block-action-retry');
    const modalSettingsBtn = document.getElementById('privacy-block-action-settings');
    const modalOverrideBtn = document.getElementById('privacy-block-action-override');
    const modalCancelBtn = document.getElementById('privacy-block-action-cancel');

    if (modalRepairBtn) {
      modalRepairBtn.addEventListener('click', async () => {
        modalRepairBtn.disabled = true;
        modalRepairBtn.textContent = '⚡ Starting Relay...';
        await sendBgMessage({ action: 'START_PRIVACY_RELAY_NATIVE' });
        await new Promise((r) => setTimeout(r, 1200));
        const prep = await sendBgMessage({ action: 'ENSURE_ENFORCED_PRIVACY_FOR_START' }, 15000);
        modalRepairBtn.disabled = false;
        modalRepairBtn.textContent = '⚡ Start / Repair Relay';
        await refreshPrivacyHud();
        await triggerCheckLiveEgressIp(null, true);
        if (prep && prep.result && prep.result.ready) {
          const cb = pendingStartCallback;
          pendingStartCallback = null;
          hidePrivacyBlockModal();
          if (typeof cb === 'function') cb();
        } else {
          const r = prep?.result?.failureReason || prep?.result?.reason || prep?.error || 'RELAY_STILL_OFFLINE';
          showPrivacyBlockModal(r, pendingStageLabel, pendingStartCallback);
        }
      });
    }

    if (modalRetryBtn) {
      modalRetryBtn.addEventListener('click', async () => {
        modalRetryBtn.disabled = true;
        modalRetryBtn.textContent = '🔄 Verifying...';
        const prep = await sendBgMessage({ action: 'ENSURE_ENFORCED_PRIVACY_FOR_START' }, 15000);
        modalRetryBtn.disabled = false;
        modalRetryBtn.textContent = '🔄 Retry Preflight';
        await refreshPrivacyHud();
        await triggerCheckLiveEgressIp(null, true);
        if (prep && prep.result && prep.result.ready) {
          const cb = pendingStartCallback;
          pendingStartCallback = null;
          hidePrivacyBlockModal();
          if (typeof cb === 'function') cb();
        } else {
          const r = prep?.result?.failureReason || prep?.result?.reason || prep?.error || 'PREFLIGHT_FAILED';
          showPrivacyBlockModal(r, pendingStageLabel, pendingStartCallback);
        }
      });
    }

    if (modalSettingsBtn) {
      modalSettingsBtn.addEventListener('click', () => {
        hidePrivacyBlockModal();
        openPrivacySettings();
      });
    }

    if (modalOverrideBtn) {
      modalOverrideBtn.addEventListener('click', async () => {
        await sendBgMessage({ action: 'SET_RUN_SCOPED_DIRECT_PRIVACY', enabled: true });
        await refreshPrivacyHud();
        const cb = pendingStartCallback;
        pendingStartCallback = null;
        hidePrivacyBlockModal();
        if (typeof cb === 'function') cb();
      });
    }

    if (modalCancelBtn) {
      modalCancelBtn.addEventListener('click', () => {
        pendingStartCallback = null;
        hidePrivacyBlockModal();
      });
    }

    // Listen for background fail-closed block events
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
      chrome.runtime.onMessage.addListener((msg) => {
        if (msg && msg.action === 'PRIVACY_GATEWAY_BLOCKED') {
          refreshPrivacyHud();
          showPrivacyBlockModal(msg.reason, msg.context || 'Active Session', null);
        }
      });
    }
  }

  async function refreshAll() {
    await hydratePrivacySettings();
    await refreshRelayStatus();
    await refreshRelayNodes();
    await reconcilePrivacyReadiness(false);
    await triggerCheckLiveEgressIp(null, false);
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindEvents();
    setTimeout(refreshAll, 300);
  });

  window.xpiderPrivacyUI = {
    ensurePrivacyBeforeStart,
    showPrivacyBlockModal,
    hidePrivacyBlockModal,
    refreshAll,
    refreshPrivacyHud,
    openPrivacySettings
  };
})();
