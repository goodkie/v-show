// [v1.2.61] XPIDER Privacy Gateway & Residential IP Relay UI Controller
// Direct parity with XPIDER AutoForm Sender Pro v7.1.0 & GMaps Business Finder v1.1.62
(function () {
    'use strict';

    const DEFAULT_LOCALBIZ_EXT_ID = 'jaapjbjgkmmghkacgpebbjjhhknopaop';
    let showExactIps = localStorage.getItem('xpider_show_exact_ip') === 'true';
    let lastMonitorSnapshot = null;
    let lastRetryCallback = null;
    let lastKnownResidentialSelected = null;

    function sendBg(payload) {
        return new Promise((resolve) => {
            try {
                chrome.runtime.sendMessage(payload, (resp) => {
                    if (chrome.runtime.lastError) {
                        return resolve({ success: false, error: chrome.runtime.lastError.message });
                    }
                    resolve(resp || { success: false, error: 'EMPTY_RESPONSE' });
                });
            } catch (err) {
                resolve({ success: false, error: err.message });
            }
        });
    }

    function el(id) {
        return document.getElementById(id);
    }

    function formatIpDisplay(ip, masked) {
        if (!ip && !masked) return 'N/A';
        return showExactIps ? (ip || masked) : (masked || ip);
    }

    function setBadge(node, text, tone) {
        if (!node) return;
        node.textContent = text;
        const styles = {
            ok: { bg: 'rgba(34,197,94,0.18)', color: '#4ade80', border: '#22c55e' },
            warn: { bg: 'rgba(245,158,11,0.18)', color: '#fbbf24', border: '#f59e0b' },
            err: { bg: 'rgba(248,113,113,0.18)', color: '#f87171', border: '#ef4444' },
            info: { bg: 'rgba(56,189,248,0.18)', color: '#38bdf8', border: '#0284c7' },
            purple: { bg: 'rgba(167,139,250,0.18)', color: '#c4b5fd', border: '#8b5cf6' },
            muted: { bg: 'rgba(148,163,184,0.18)', color: '#94a3b8', border: '#475569' }
        };
        const st = styles[tone] || styles.muted;
        node.style.background = st.bg;
        node.style.color = st.color;
        if (node.style.border) node.style.borderColor = st.border;
    }

    async function triggerRegistrarBatDownload(btnEl) {
        const fb = el('priv-relay-registrar-feedback');
        const prevText = btnEl ? btnEl.textContent : '';
        if (btnEl) { btnEl.disabled = true; btnEl.textContent = '⏳ 생성 중...'; }
        const extId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || DEFAULT_LOCALBIZ_EXT_ID;
        const res = await sendBg({ action: 'DOWNLOAD_PRIVACY_RELAY_REGISTRAR', extensionId: extId });
        if (btnEl) { btnEl.disabled = false; btnEl.textContent = prevText; }

        if (res && res.success && res.batContent) {
            try {
                const filename = res.filename || 'XPIDER_LocalBusiness_Register_Privacy_Relay.bat';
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
            } catch (_) { }
            if (fb) {
                fb.style.display = 'block';
                fb.style.color = '#86efac';
                fb.textContent = '✅ XPIDER_LocalBusiness_Register_Privacy_Relay.bat 다운로드 완료! 파일을 1회 더블클릭 실행 후 [상태 확인]을 누르세요.';
            }
        } else if (fb) {
            fb.style.display = 'block';
            fb.style.color = '#fca5a5';
            fb.textContent = `❌ 등록 파일 생성 실패: ${(res && res.error) || 'UNKNOWN'}`;
        }
    }

    async function copyRegistrarPowerShellCmd(btnEl) {
        const fb = el('priv-relay-registrar-feedback');
        const extId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || DEFAULT_LOCALBIZ_EXT_ID;
        const res = await sendBg({ action: 'DOWNLOAD_PRIVACY_RELAY_REGISTRAR', extensionId: extId, mode: 'copy_only' });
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
        const hintBox = el('priv-relay-auth-hint');
        const originEl = el('priv-relay-ext-origin');
        const copyBtn = el('priv-relay-copy-origin-btn');
        const dlBtn = el('priv-relay-download-registrar-btn');
        const copyPsBtn = el('priv-relay-copy-ps-btn');
        if (!hintBox) return;

        const extId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) ? chrome.runtime.id : DEFAULT_LOCALBIZ_EXT_ID;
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

    function renderPreflightCard(cfg, pf, isReady) {
        const enabledEl = el('priv-card-enabled');
        const transportEl = el('priv-card-transport');
        const failClosedEl = el('priv-card-fail-closed');
        const webrtcEl = el('priv-card-webrtc');
        const fallbackEl = el('priv-card-fallback');
        const egressEl = el('priv-card-egress');
        const dnsEl = el('priv-card-dns');
        const ipv6El = el('priv-card-ipv6');
        const lastCheckEl = el('priv-card-last-check');
        const headerPill = el('priv-header-pill');
        const hudBadge = el('hud-privacy-badge');
        const quickConnectBtn = el('privacy-quick-connect-btn');

        const enabled = cfg ? Boolean(cfg.enabled) : true;
        const mode = (cfg && cfg.transportMode) || (pf && pf.transportMode) || 'PRIVACY_RELAY';
        const failClosed = cfg ? Boolean(cfg.failClosed) : true;
        const reasonStr = String((pf && pf.failureReason) || '');
        const needsAuth = reasonStr.includes('UNAUTHORIZED') || reasonStr.includes('401') || reasonStr.includes('TOKEN') || reasonStr.includes('NATIVE');

        if (enabledEl) {
            enabledEl.textContent = enabled ? 'ENABLED' : 'DISABLED';
            enabledEl.style.color = enabled ? '#4ade80' : '#f87171';
        }
        if (transportEl) {
            transportEl.textContent = mode;
            transportEl.style.color = mode === 'DIRECT' ? '#fbbf24' : '#38bdf8';
        }
        if (failClosedEl) {
            failClosedEl.textContent = failClosed ? 'ON (STRICT)' : 'OFF';
            failClosedEl.style.color = failClosed ? '#4ade80' : '#fbbf24';
        }
        if (webrtcEl) {
            const wOk = pf ? (pf.webrtcGuarded !== false && pf.webrtcStatus !== 'FAILED') : enabled;
            webrtcEl.textContent = wOk ? 'PASS (NON-PROXIED UDP BLOCKED)' : 'WARN';
            webrtcEl.style.color = wOk ? '#4ade80' : '#fbbf24';
        }
        if (fallbackEl) {
            fallbackEl.textContent = failClosed ? 'BLOCKED' : 'ALLOWED';
            fallbackEl.style.color = failClosed ? '#4ade80' : '#f87171';
        }
        if (egressEl) {
            if (isReady || (pf && pf.ready === true)) {
                egressEl.textContent = 'VERIFIED READY';
                egressEl.style.color = '#4ade80';
            } else if (pf && pf.failureReason) {
                egressEl.textContent = `BLOCKED (${pf.failureReason})`;
                egressEl.style.color = '#f87171';
            } else {
                egressEl.textContent = 'UNVERIFIED';
                egressEl.style.color = '#fbbf24';
            }
        }
        if (dnsEl) {
            const dnsVal = (pf && (pf.dnsPrivacy || pf.dnsProtection || (pf.relayStatus && pf.relayStatus.residentialProxy && pf.relayStatus.residentialProxy.dnsProtection))) || (isReady ? 'REMOTE_PROXY_CONNECT' : 'UNKNOWN');
            dnsEl.textContent = dnsVal;
            dnsEl.style.color = /VERIFIED|REMOTE|PASS/i.test(String(dnsVal)) ? '#4ade80' : '#94a3b8';
        }
        if (ipv6El) {
            const ipv6Val = (pf && (pf.ipv6Protection || (pf.relayStatus && pf.relayStatus.residentialProxy && pf.relayStatus.residentialProxy.ipv6Protection))) || 'UNKNOWN';
            ipv6El.textContent = ipv6Val;
            ipv6El.style.color = /VERIFIED|BLOCKED|DISABLED|PROTECTED/i.test(String(ipv6Val)) ? '#4ade80' : '#94a3b8';
        }
        if (lastCheckEl && pf && pf.lastCheck) {
            try {
                lastCheckEl.textContent = new Date(pf.lastCheck).toLocaleTimeString();
            } catch (_) {
                lastCheckEl.textContent = String(pf.lastCheck);
            }
        }

        if (!enabled || (!failClosed && mode === 'DIRECT')) {
            setBadge(headerPill, 'DIRECT / OFF', 'warn');
            if (hudBadge) { hudBadge.textContent = '🛡️ 보안 꺼짐 (직접 연결)'; hudBadge.style.color = '#38bdf8'; }
            if (quickConnectBtn) quickConnectBtn.style.display = 'none';
            updateRelayAuthHint(false);
        } else if (isReady || (pf && pf.ready === true)) {
            setBadge(headerPill, 'READY · FAIL-CLOSED', 'ok');
            if (hudBadge) { hudBadge.textContent = '🛡️ 보안 연결됨 (보호 중)'; hudBadge.style.color = '#22c55e'; }
            if (quickConnectBtn) quickConnectBtn.style.display = 'none';
            updateRelayAuthHint(false);
        } else {
            setBadge(headerPill, needsAuth ? 'UNAUTH (401)' : 'BLOCKED', needsAuth ? 'warn' : 'err');
            if (hudBadge) {
                hudBadge.textContent = needsAuth ? '🛡️ 최초 1회 연결 필요' : '🛡️ 보안 연결 대기 (오프라인)';
                hudBadge.style.color = needsAuth ? '#fbbf24' : '#f87171';
            }
            if (quickConnectBtn) quickConnectBtn.style.display = needsAuth ? 'block' : 'none';
            updateRelayAuthHint(needsAuth);
        }
    }

    function renderEgressMonitor(monitor) {
        if (!monitor) return;
        lastMonitorSnapshot = monitor;

        const b = monitor.browserExit || {};
        const d = monitor.decodoResidential || {};
        const doNode = monitor.digitalOcean || {};
        const isp = monitor.rawIspWan || {};
        const route = monitor.activeRoute || {};

        const localReady = Boolean(monitor.localRelayReady ?? monitor.relayReady);
        const relayAuthRequired = Boolean(monitor.relayAuthRequired || route.status === 'AUTH_REQUIRED');
        const relayForbiddenOrigin = Boolean(monitor.relayForbiddenOrigin || route.status === 'FORBIDDEN_ORIGIN');
        const proxyOwnershipConflict = Boolean(monitor.proxyOwnershipConflict || route.status === 'OWNERSHIP_CONFLICT');
        const protVerified = localReady && !proxyOwnershipConflict && !relayForbiddenOrigin && Boolean(monitor.protectedEgressVerified);
        const isRouteVerified = route.status === 'VERIFIED' && b.status === 'BROWSER_VERIFIED' && localReady && !proxyOwnershipConflict && !relayForbiddenOrigin;
        const isBlocked = proxyOwnershipConflict || relayForbiddenOrigin || b.status === 'BLOCKED_HTTP_407' || b.status === 'BLOCKED_HTTP_502' || d.status === 'BLOCKED_HTTP_407' || d.status === 'AUTH_FAILED';

        const dot = el('egress-status-dot');
        if (dot) {
            if (isBlocked) dot.style.background = '#ef4444';
            else if (relayAuthRequired) dot.style.background = '#fbbf24';
            else if (isRouteVerified) dot.style.background = '#22c55e';
            else dot.style.background = '#eab308';
        }

        if (relayAuthRequired) {
            updateRelayAuthHint(true);
            const quickConnectBtn = el('privacy-quick-connect-btn');
            if (quickConnectBtn) quickConnectBtn.style.display = 'block';
        } else if (localReady) {
            updateRelayAuthHint(false);
        }

        // Row 1: Browser Exit IP
        if (el('row-browser-status')) {
            el('row-browser-status').textContent = b.status || 'UNKNOWN';
            el('row-browser-status').style.color = b.status === 'BROWSER_VERIFIED' ? '#4ade80' : (b.status === 'PROXY_NOT_ENFORCED' || b.status === 'BLOCKED_HTTP_407' ? '#f87171' : '#fbbf24');
        }
        if (el('row-browser-ip')) {
            el('row-browser-ip').textContent = formatIpDisplay(b.observedIp, b.observedIpMasked);
        }
        if (el('row-browser-source')) {
            el('row-browser-source').textContent = `source: ${b.source || 'NONE'}`;
        }
        if (el('hud-exit-ip')) {
            const ipDisp = formatIpDisplay(b.observedIp, b.observedIpMasked);
            el('hud-exit-ip').textContent = `IP: ${ipDisp}`;
        }
        if (el('hud-ip-toggle-btn')) {
            el('hud-ip-toggle-btn').textContent = showExactIps ? '🔒' : '👁️';
        }
        if (el('egress-table-toggle-ip-btn')) {
            el('egress-table-toggle-ip-btn').textContent = showExactIps ? '🔒 Mask' : '👁️ Exact';
        }

        // Row 2: Decodo Residential Exit IP & Toggle
        const decStatusStr = String(d.status || '');
        const is407 = decStatusStr === 'BLOCKED_HTTP_407' || decStatusStr === 'AUTH_FAILED' || decStatusStr.includes('407');
        if (el('row-decodo-status')) {
            el('row-decodo-status').textContent = d.status || 'NOT_CONFIGURED';
            el('row-decodo-status').style.color = /CONNECTED|IN_USE|VERIFIED/i.test(decStatusStr) ? '#4ade80' : (/407|FAIL|ERROR|BLOCK/i.test(decStatusStr) ? '#f87171' : '#94a3b8');
        }
        if (el('row-decodo-ip')) {
            el('row-decodo-ip').textContent = formatIpDisplay(d.observedIp, d.observedIpMasked);
        }
        if (el('row-decodo-source')) {
            el('row-decodo-source').textContent = `source: ${d.source || 'UPSTREAM_PROBE'}${d.inUse ? ' (IN USE)' : ''}`;
        }

        const resSelected = Boolean(monitor.residentialProxySelected);
        lastKnownResidentialSelected = resSelected;
        const resToggle = el('residential-proxy-toggle');
        const resCompactToggle = el('residential-proxy-toggle-compact');
        if (resToggle && !resToggle.disabled) resToggle.checked = resSelected;
        if (resCompactToggle && !resCompactToggle.disabled) resCompactToggle.checked = resSelected;
        if (el('residential-toggle-onoff-text')) {
            el('residential-toggle-onoff-text').textContent = resSelected ? 'ON' : 'OFF';
            el('residential-toggle-onoff-text').style.color = resSelected ? '#a78bfa' : '#94a3b8';
        }

        let resLabel = '';
        let resTone = 'muted';
        if (proxyOwnershipConflict) {
            resLabel = 'PROXY CONFLICT';
            resTone = 'err';
        } else if (!localReady && relayForbiddenOrigin) {
            resLabel = 'FORBIDDEN (403)';
            resTone = 'err';
        } else if (!localReady && relayAuthRequired) {
            resLabel = 'UNAUTH (401)';
            resTone = 'warn';
        } else if (!resSelected) {
            resLabel = protVerified ? 'OFF · PROTECTED EGRESS' : 'OFF · PRIVACY BLOCKED';
            resTone = protVerified ? 'info' : 'err';
        } else if (/CONNECTED|IN_USE/i.test(decStatusStr)) {
            resLabel = 'ON · VERIFIED';
            resTone = 'ok';
        } else if (is407) {
            resLabel = monitor.http407Classification === 'TRAFFIC_EXHAUSTED' ? 'ON · TRAFFIC EXHAUSTED' : 'ON · BLOCKED (407)';
            resTone = 'err';
        } else {
            resLabel = `ON · ${decStatusStr || 'UNVERIFIED'}`;
            resTone = 'warn';
        }

        setBadge(el('residential-proxy-state-badge'), `RESIDENTIAL: ${resLabel}`, resTone);
        const hudResBadge = el('hud-residential-badge');
        if (hudResBadge) {
            hudResBadge.textContent = resLabel;
            hudResBadge.style.color = resTone === 'ok' ? '#22c55e' : (resTone === 'info' ? '#38bdf8' : (resTone === 'warn' ? '#fbbf24' : '#f87171'));
        }
        setBadge(
            el('res-status-local-relay'),
            localReady
                ? 'LOCAL RELAY: READY'
                : (relayForbiddenOrigin ? 'LOCAL RELAY: FORBIDDEN (403)' : (relayAuthRequired ? 'LOCAL RELAY: UNAUTH (401)' : 'LOCAL RELAY: OFFLINE')),
            localReady ? 'ok' : (relayAuthRequired ? 'warn' : 'err')
        );
        setBadge(
            el('res-status-protected-egress'),
            protVerified
                ? 'PROTECTED EGRESS: VERIFIED'
                : (proxyOwnershipConflict
                    ? 'PROTECTED EGRESS: PROXY CONFLICT'
                    : (relayForbiddenOrigin ? 'PROTECTED EGRESS: FORBIDDEN (403)' : (relayAuthRequired ? 'PROTECTED EGRESS: UNVERIFIED' : 'PROTECTED EGRESS: BLOCKED'))),
            protVerified ? 'ok' : (relayAuthRequired ? 'warn' : 'err')
        );

        // Row 3: DigitalOcean Egress IP
        if (el('row-do-status')) {
            el('row-do-status').textContent = doNode.status || 'CONFIGURED';
            el('row-do-status').style.color = doNode.status === 'HEALTHY' ? '#4ade80' : '#94a3b8';
        }
        if (el('row-do-ip')) el('row-do-ip').textContent = formatIpDisplay(doNode.configuredIp, doNode.configuredIpMasked);
        if (el('row-do-source')) el('row-do-source').textContent = `source: ${doNode.source || 'NODE_CONFIG'}`;

        // Row 4: Raw ISP WAN IP (always anti-leak)
        if (el('row-isp-status')) el('row-isp-status').textContent = isp.status || 'UNKNOWN / NOT SAFELY MEASURED';

        // Row 5: Active Route
        if (el('row-route-val')) el('row-route-val').textContent = route.route || 'UNKNOWN/PARTIALLY VERIFIED';
        if (el('row-route-status')) {
            el('row-route-status').textContent = route.status || 'DEGRADED';
            el('row-route-status').style.color = route.status === 'VERIFIED' ? '#4ade80' : (route.status === 'AUTH_REQUIRED' ? '#fbbf24' : '#f87171');
        }
        if (el('row-route-checked') && route.checkedAt) {
            try { el('row-route-checked').textContent = new Date(route.checkedAt).toLocaleTimeString(); } catch (_) { }
        }

        if (monitor.decodoUsage) {
            renderDecodoUsage(monitor.decodoUsage);
        }
    }

    function renderDecodoUsage(usage) {
        const sumEl = el('decodo-usage-summary');
        const barWrap = el('decodo-usage-bar-wrap');
        const bar = el('decodo-usage-bar');
        const metaEl = el('decodo-usage-meta');
        const compactPill = el('decodo-usage-pill-compact');
        const dashLink = el('decodo-dashboard-link');
        if (!usage) return;
        if (dashLink && usage.dashboardUrl) dashLink.href = usage.dashboardUrl;

        const planGb = Number.isFinite(usage.planTrafficGb) ? usage.planTrafficGb : (typeof usage.totalGb === 'number' ? usage.totalGb : NaN);
        const remGb = Number.isFinite(usage.remainingTrafficGb) ? usage.remainingTrafficGb : (typeof usage.remainingGb === 'number' ? usage.remainingGb : NaN);
        const usedGb = Number.isFinite(usage.usedTrafficGb) ? usage.usedTrafficGb : (typeof usage.usedGb === 'number' ? usage.usedGb : 0);

        if ((usage.isLive || Number.isFinite(planGb)) && Number.isFinite(planGb) && Number.isFinite(remGb)) {
            const pct = Number.isFinite(usage.remainingPct) ? Number(usage.remainingPct) : (planGb > 0 ? (remGb / planGb) * 100 : 0);
            if (sumEl) {
                sumEl.style.color = remGb <= 0 || usage.status === 'PLAN_EXPIRED' ? '#fca5a5' : '#86efac';
                sumEl.textContent = `Plan: ${planGb.toFixed(2)} GB | Used: ${usedGb.toFixed(2)} GB | Remaining: ${remGb.toFixed(2)} GB (${pct.toFixed(1)}%)`;
            }
            if (barWrap && bar) {
                barWrap.style.display = 'block';
                bar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
                bar.style.background = pct <= 5 ? '#ef4444' : (pct <= 20 ? '#f59e0b' : '#22c55e');
            }
            if (metaEl) {
                const ts = usage.lastUpdatedAt || usage.checkedAt;
                metaEl.textContent = [
                    usage.source ? `Source: ${usage.source}` : null,
                    ts ? `Updated: ${new Date(ts).toLocaleTimeString()}` : null
                ].filter(Boolean).join(' · ');
            }
            if (compactPill) {
                compactPill.textContent = `잔여: ${remGb.toFixed(2)}GB (${pct.toFixed(0)}%)`;
                compactPill.style.color = remGb <= 0 ? '#ef4444' : '#86efac';
            }
        } else {
            const statusTag = usage.status === 'API_KEY_NOT_CONFIGURED' || usage.configured === false ? 'API KEY NEEDED' : (usage.status || usage.error || 'USAGE_UNAVAILABLE');
            if (sumEl) {
                sumEl.style.color = '#cbd5e1';
                sumEl.textContent = `USAGE UNAVAILABLE (${statusTag})`;
            }
            if (barWrap) barWrap.style.display = 'none';
            if (metaEl) metaEl.textContent = usage.koreanReason || '잔여 트래픽을 확인할 수 없습니다.';
            if (compactPill) {
                compactPill.textContent = statusTag === 'API KEY NEEDED' ? 'API키 미등록' : '';
                compactPill.style.color = '#94a3b8';
            }
        }
    }

    async function checkDiagnosticsAndHint() {
        const hintEl = el('priv-diag-hint');
        const diagRes = await sendBg({ action: 'QUERY_PRIVACY_RELAY_DIAGNOSTICS' });
        const rep = diagRes && diagRes.report;
        if (!rep) return;

        if (rep.failureReason === 'NATIVE_HOST_ORIGIN_NOT_REGISTERED' || rep.failureReason === 'TOKEN_DESYNC_401' || rep.failureReason === 'AUTH_TOKEN_MISSING') {
            updateRelayAuthHint(true);
            const quickConnectBtn = el('privacy-quick-connect-btn');
            if (quickConnectBtn) quickConnectBtn.style.display = 'block';
            if (hintEl) {
                hintEl.style.display = 'block';
                hintEl.textContent = `🔑 최초 1회 연결 필요: 상단 [🔑 1클릭 연결 파일 (.bat)]을 눌러 받은 파일을 더블클릭 1회 실행한 뒤 [🔄 상태 확인]을 눌러 주세요.`;
            }
        } else if (rep.port18989Health && !rep.port18989Health.ok) {
            if (hintEl) {
                hintEl.style.display = 'block';
                hintEl.textContent = `⚠️ XPIDER Privacy Relay(127.0.0.1:18989) 미실행: Companion Privacy Relay 서비스가 실행 중이어야 릴레이 연결이 가능합니다.`;
            }
        } else if (hintEl) {
            hintEl.style.display = 'none';
            hintEl.textContent = '';
        }
    }

    async function refreshAll(forceIp = false) {
        const cfgRes = await sendBg({ action: 'GET_PRIVACY_CONFIG', reconcile: true });
        if (cfgRes && cfgRes.success && cfgRes.config) {
            const cfg = cfgRes.config;
            if (el('priv-gateway-enabled')) el('priv-gateway-enabled').checked = Boolean(cfg.enabled);
            if (el('priv-fail-closed')) el('priv-fail-closed').checked = Boolean(cfg.failClosed);
            if (el('priv-transport-mode')) el('priv-transport-mode').value = cfg.transportMode || 'PRIVACY_RELAY';
            if (el('priv-relay-rotation-mode')) el('priv-relay-rotation-mode').value = cfg.relayRotationMode || 'FIXED';
            if (el('physical-gate-toggle')) el('physical-gate-toggle').checked = Boolean(cfg.physicalGateEnabled);
            if (el('physical-gate-status')) el('physical-gate-status').textContent = cfg.physicalGateEnabled ? 'ON' : 'OFF';
            renderPreflightCard(cfg, cfgRes.lastPreflight, cfgRes.isGateReady);
            if (!cfgRes.isGateReady) {
                checkDiagnosticsAndHint().catch(() => { });
            } else if (el('priv-diag-hint')) {
                el('priv-diag-hint').style.display = 'none';
            }
        }

        const ipRes = await sendBg({ action: 'CHECK_LIVE_EGRESS_IP', force: forceIp });
        if (ipRes && ipRes.success && ipRes.egressMonitor) {
            renderEgressMonitor(ipRes.egressMonitor);
        }
    }

    async function handleResidentialToggleChange(targetEnabled) {
        const tMain = el('residential-proxy-toggle');
        const tCompact = el('residential-proxy-toggle-compact');
        const fb = el('residential-toggle-feedback');
        const prevState = lastKnownResidentialSelected;
        if (tMain) { tMain.disabled = true; tMain.checked = targetEnabled; }
        if (tCompact) { tCompact.disabled = true; tCompact.checked = targetEnabled; }
        if (fb) {
            fb.style.display = 'block';
            fb.style.background = 'rgba(56,189,248,0.12)';
            fb.style.color = '#7dd3fc';
            fb.textContent = targetEnabled
                ? '🔄 Decodo 주거용 프록시 활성화 및 출구 IP 검증 중...'
                : '🔄 Decodo 비활성화(자격증명 보존) 및 DigitalOcean 보호 릴레이 전환 중...';
        }

        const res = await sendBg({ action: 'TOGGLE_RESIDENTIAL_PROXY', enabled: targetEnabled, verifyNow: true });
        if (tMain) tMain.disabled = false;
        if (tCompact) tCompact.disabled = false;

        if (!res || !res.success) {
            const rollback = prevState !== null ? prevState : !targetEnabled;
            if (tMain) tMain.checked = rollback;
            if (tCompact) tCompact.checked = rollback;
            if (fb) {
                fb.style.display = 'block';
                fb.style.background = 'rgba(239,68,68,0.18)';
                fb.style.color = '#fca5a5';
                fb.textContent = `❌ 전환 실패${res && res.rolledBack ? ' (자동 롤백됨)' : ''}: ${(res && res.error) || 'UNKNOWN_ERROR'}`;
            }
            await checkDiagnosticsAndHint();
            return;
        }

        if (res.egressMonitor) renderEgressMonitor(res.egressMonitor);
        if (fb) {
            fb.style.display = 'block';
            fb.style.background = 'rgba(34,197,94,0.15)';
            fb.style.color = '#86efac';
            fb.textContent = targetEnabled
                ? '✅ Decodo 주거용 프록시(Residential IP) 활성화 및 검증 완료.'
                : '✅ Decodo 비활성화 완료 (자격증명 보존 · DigitalOcean 보호 릴레이 유지).';
        }
        await refreshAll(false);
    }

    function openPrivacySettings() {
        const overlay = el('settings-overlay');
        if (overlay) overlay.classList.remove('hidden');
        const sec = el('privacy-relay-section');
        if (sec && typeof sec.scrollIntoView === 'function') {
            setTimeout(() => sec.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
        }
    }

    function showPrivacyBlockModal(reason, preflight, retryCb) {
        lastRetryCallback = typeof retryCb === 'function' ? retryCb : null;
        const overlay = el('privacy-block-modal-overlay');
        const msgEl = el('privacy-block-modal-msg');
        const codeEl = el('privacy-block-reason-code');
        const regBatBtn = el('privacy-block-action-register-bat');
        if (!overlay) return;

        const detail = String((preflight && preflight.failureReason) || reason || 'PRIVACY_GATE_NOT_READY');
        const needsAuth = detail.includes('401') || detail.includes('UNAUTHORIZED') || detail.includes('TOKEN') || detail.includes('FORBIDDEN') || detail.includes('NATIVE');

        if (msgEl) {
            msgEl.textContent = needsAuth
                ? '최초 1회 보안 연결 등록이 필요합니다. 아래 [🔑 1클릭 보안 연결 파일 받기 (.bat)]를 눌러 실행한 뒤 다시 시도해 주세요.'
                : 'Privacy Residential IP Relay 사전 검증을 통과하지 못해 수집 시작이 안전하게 차단되었습니다(Fail-Closed). 직접 IP 노출을 방지하기 위해 우회 연결되지 않았습니다.';
        }
        if (codeEl) codeEl.textContent = `REASON: ${detail}`;
        if (regBatBtn) {
            regBatBtn.style.display = needsAuth ? 'block' : 'none';
            regBatBtn.onclick = () => triggerRegistrarBatDownload(regBatBtn);
        }
        overlay.classList.remove('hidden');
        checkDiagnosticsAndHint().catch(() => { });
    }

    function hidePrivacyBlockModal() {
        const overlay = el('privacy-block-modal-overlay');
        if (overlay) overlay.classList.add('hidden');
    }

    window.XpiderPrivacyUI = {
        refreshAll,
        showPrivacyBlockModal,
        hidePrivacyBlockModal,
        openPrivacySettings
    };

    document.addEventListener('DOMContentLoaded', () => {
        // Main HUD shortcuts
        el('privacy-quick-connect-btn')?.addEventListener('click', () => triggerRegistrarBatDownload(el('privacy-quick-connect-btn')));
        el('priv-relay-register-bat-btn')?.addEventListener('click', () => triggerRegistrarBatDownload(el('priv-relay-register-bat-btn')));

        const toggleIpVisibility = () => {
            showExactIps = !showExactIps;
            localStorage.setItem('xpider_show_exact_ip', String(showExactIps));
            if (lastMonitorSnapshot) renderEgressMonitor(lastMonitorSnapshot);
        };
        el('hud-ip-toggle-btn')?.addEventListener('click', toggleIpVisibility);
        el('egress-table-toggle-ip-btn')?.addEventListener('click', toggleIpVisibility);

        el('hud-check-ip-btn')?.addEventListener('click', async () => {
            const btn = el('hud-check-ip-btn');
            if (btn) { btn.disabled = true; btn.textContent = '확인 중...'; }
            await refreshAll(true);
            if (btn) { btn.disabled = false; btn.textContent = 'IP 확인'; }
        });

        el('hud-open-privacy-btn')?.addEventListener('click', () => {
            openPrivacySettings();
            refreshAll(false).catch(() => { });
        });

        // Privacy Config Toggles
        const savePrivacySettings = async () => {
            const patch = {
                enabled: el('priv-gateway-enabled') ? el('priv-gateway-enabled').checked : true,
                failClosed: el('priv-fail-closed') ? el('priv-fail-closed').checked : true,
                transportMode: el('priv-transport-mode') ? el('priv-transport-mode').value : 'PRIVACY_RELAY',
                relayRotationMode: el('priv-relay-rotation-mode') ? el('priv-relay-rotation-mode').value : 'FIXED'
            };
            await sendBg({ action: 'SET_PRIVACY_CONFIG', config: patch });
            await sendBg({ action: 'SET_PRIVACY_RELAY_MODE', rotationMode: patch.relayRotationMode });
            await refreshAll(true);
        };

        el('priv-gateway-enabled')?.addEventListener('change', savePrivacySettings);
        el('priv-fail-closed')?.addEventListener('change', savePrivacySettings);
        el('priv-transport-mode')?.addEventListener('change', savePrivacySettings);
        el('priv-relay-rotation-mode')?.addEventListener('change', savePrivacySettings);

        // Preflight / Rotate / Restore
        el('priv-run-preflight-btn')?.addEventListener('click', async () => {
            const btn = el('priv-run-preflight-btn');
            const orig = btn.textContent;
            btn.disabled = true;
            btn.textContent = '⏳ 확인 중...';
            const res = await sendBg({ action: 'RUN_PRIVACY_PREFLIGHT', options: { autoStart: true } });
            await refreshAll(true);
            if (!res || !res.preflight || !res.preflight.ready) {
                await checkDiagnosticsAndHint();
            }
            btn.textContent = orig;
            btn.disabled = false;
        });

        el('priv-rotate-ip-btn')?.addEventListener('click', async () => {
            const btn = el('priv-rotate-ip-btn');
            const orig = btn.textContent;
            btn.disabled = true;
            btn.textContent = '⏳ Rotating...';
            await sendBg({ action: 'ROTATE_PRIVACY_RELAY', reason: 'MANUAL' });
            await refreshAll(true);
            btn.textContent = orig;
            btn.disabled = false;
        });

        el('priv-restore-btn')?.addEventListener('click', async () => {
            await sendBg({ action: 'RESTORE_PRIVACY_SETTINGS' });
            await refreshAll(false);
        });

        el('egress-table-refresh-btn')?.addEventListener('click', async () => {
            const btn = el('egress-table-refresh-btn');
            if (btn) btn.disabled = true;
            await refreshAll(true);
            if (btn) btn.disabled = false;
        });

        // Independent Decodo Residential Proxies Toggle (Main + Compact synced)
        el('residential-proxy-toggle')?.addEventListener('change', (ev) => handleResidentialToggleChange(Boolean(ev.target.checked)));
        el('residential-proxy-toggle-compact')?.addEventListener('change', (ev) => handleResidentialToggleChange(Boolean(ev.target.checked)));

        // Decodo Usage Balance & DPAPI API Key
        el('decodo-usage-refresh-btn')?.addEventListener('click', async () => {
            const btn = el('decodo-usage-refresh-btn');
            if (btn) btn.disabled = true;
            const res = await sendBg({ action: 'GET_DECODO_USAGE', refresh: true, fetch: true });
            renderDecodoUsage(res && (res.usage || res));
            if (btn) btn.disabled = false;
        });

        el('decodo-api-key-save-btn')?.addEventListener('click', async () => {
            const inp = el('decodo-api-key-input');
            const st = el('decodo-api-key-status');
            const key = inp ? inp.value.trim() : '';
            if (!key) return;
            const res = await sendBg({ action: 'SAVE_DECODO_API_KEY', apiKey: key });
            if (inp) inp.value = '';
            if (st) st.textContent = res && res.success ? '✅ DPAPI 암호화 저장 완료.' : `❌ 저장 실패: ${(res && res.error) || 'ERROR'}`;
        });

        el('decodo-api-key-delete-btn')?.addEventListener('click', async () => {
            const st = el('decodo-api-key-status');
            const res = await sendBg({ action: 'DELETE_DECODO_API_KEY' });
            if (st) st.textContent = res && res.success ? '🗑️ 저장된 API 키 삭제 완료.' : `❌ 삭제 실패: ${(res && res.error) || 'ERROR'}`;
        });

        // Physical Router Security Gate
        el('physical-gate-toggle')?.addEventListener('change', async (ev) => {
            const enabled = Boolean(ev.target.checked);
            const res = await sendBg({ action: 'SET_PHYSICAL_GATE_ENABLED', enabled });
            if (el('physical-gate-status')) {
                el('physical-gate-status').textContent = (res && res.success) ? (enabled ? 'ENABLED' : 'OFF') : 'ERROR';
            }
            await refreshAll(false);
        });

        // Privacy Block Modal actions
        el('privacy-block-action-retry')?.addEventListener('click', async () => {
            const btn = el('privacy-block-action-retry');
            if (btn) btn.disabled = true;
            const res = await sendBg({ action: 'RUN_PRIVACY_PREFLIGHT', options: { autoStart: true } });
            await refreshAll(true);
            if (btn) btn.disabled = false;
            if (res && res.preflight && res.preflight.ready) {
                hidePrivacyBlockModal();
                if (lastRetryCallback) lastRetryCallback();
            } else if (el('privacy-block-reason-code')) {
                el('privacy-block-reason-code').textContent = `REASON: ${(res && res.preflight && res.preflight.failureReason) || (res && res.error) || 'PREFLIGHT_FAILED'}`;
            }
        });

        el('privacy-block-action-settings')?.addEventListener('click', () => {
            hidePrivacyBlockModal();
            openPrivacySettings();
        });

        el('privacy-block-action-override')?.addEventListener('click', () => {
            hidePrivacyBlockModal();
            window.__xpiderRunScopedDirectOnce = true;
            if (lastRetryCallback) lastRetryCallback();
        });

        el('privacy-block-action-cancel')?.addEventListener('click', hidePrivacyBlockModal);

        // Initial load
        refreshAll(false).catch(() => { });
    });
})();
