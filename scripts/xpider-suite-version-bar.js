/**
 * XPIDER All-5 Suite Unified Top Version & Safe Update Bar (MV3 CSP-Safe, Non-Destructive)
 *
 * Injected into staged sibling extensions (GMaps, BingMaps, Crawler, BizFinder Pro) at build time.
 * - Zero inline JS / zero eval / zero external network calls on panel load (reads local suite-meta.json + manifest.json).
 * - On explicit operator click ("🔄 업데이트 확인"), delegates to AutoForm Master Hub
 *   (`ldlijlaccfeelfdhgnjbibniocefckjj`) -> local Email Sidecar -> GitHub `goodkie/v-show/releases`
 *   with Fail-Closed SHA-256 verification and explicit confirmation before install.
 */
(function () {
  'use strict';
  if (typeof document === 'undefined') return;

  const MASTER_EXT_ID = 'ldlijlaccfeelfdhgnjbibniocefckjj';
  const PROTOCOL = 'XPIDER_COOP_PROXY_V1';
  const DEFAULT_RELEASES_URL = 'https://github.com/goodkie/v-show/releases';
  const GITHUB_RELEASES_API = 'https://api.github.com/repos/goodkie/v-show/releases?per_page=15';

  async function checkGithubDirectReadOnlyFallback(loadedCommitShort, timeoutMs) {
    if (typeof fetch !== 'function') return null;
    const ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs || 7000) : null;
    try {
      const resp = await fetch(GITHUB_RELEASES_API, {
        method: 'GET',
        headers: { Accept: 'application/vnd.github+json' },
        ...(ctrl ? { signal: ctrl.signal } : {})
      });
      if (!resp || !resp.ok) return null;
      const releases = await resp.json();
      if (!Array.isArray(releases)) return null;
      let latest = null;
      for (const rel of releases) {
        if (!rel || rel.draft === true) continue;
        const assets = Array.isArray(rel.assets) ? rel.assets : [];
        const setupAsset = assets.find(a => a && /^XPIDER_V[0-9.]+_SETUP_[0-9a-f]{7,12}\.exe$/i.test(String(a.name || '')));
        if (!setupAsset) continue;
        const shaAsset = assets.find(a => a && /^XPIDER_V[0-9.]+_[0-9a-f]{7,12}\.sha256\.txt$/i.test(String(a.name || ''))) || null;
        const m1 = String(setupAsset.name || '').match(/^XPIDER_V[0-9.]+_SETUP_([0-9a-f]{7,12})\.exe$/i);
        const m2 = String(rel.tag_name || '').match(/-([0-9a-f]{7,12})$/i);
        const commitShort = ((m1 && m1[1]) || (m2 && m2[1]) || '').toLowerCase().slice(0, 8);
        latest = {
          tagName: String(rel.tag_name || ''),
          title: String(rel.name || rel.tag_name || ''),
          publishedAt: String(rel.published_at || rel.created_at || ''),
          prerelease: Boolean(rel.prerelease),
          commitShort,
          htmlUrl: String(rel.html_url || DEFAULT_RELEASES_URL),
          setupAsset: {
            name: String(setupAsset.name),
            size: Number(setupAsset.size || 0),
            downloadUrl: String(setupAsset.browser_download_url || '')
          },
          shaAsset: shaAsset ? {
            name: String(shaAsset.name),
            size: Number(shaAsset.size || 0),
            downloadUrl: String(shaAsset.browser_download_url || '')
          } : null
        };
        break;
      }
      if (!latest) return null;
      const curSha = String(loadedCommitShort || '').trim().toLowerCase().slice(0, 8);
      const alreadyUpToDate = Boolean(curSha && latest.commitShort && curSha === latest.commitShort);
      return {
        ok: true,
        repo: 'goodkie/v-show',
        current: { packageVersion: '7.1.0', commitShort: curSha },
        latest,
        updateAvailable: !alreadyUpToDate,
        alreadyUpToDate,
        checkSource: 'sibling_github_direct_fallback',
        localInstallerUnavailable: true
      };
    } catch (_) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function sendToMaster(msg, timeoutMs) {
    return new Promise((resolve) => {
      if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendMessage !== 'function') {
        return resolve({ ok: false, error: 'CHROME_RUNTIME_UNAVAILABLE' });
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve({ ok: false, error: 'MASTER_TIMEOUT' });
        }
      }, timeoutMs || 22000);
      try {
        chrome.runtime.sendMessage(MASTER_EXT_ID, msg, (res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (chrome.runtime && chrome.runtime.lastError) {
            return resolve({
              ok: false,
              masterUnavailable: true,
              error: chrome.runtime.lastError.message || 'MASTER_UNAVAILABLE'
            });
          }
          resolve(res || { ok: false, error: 'EMPTY_MASTER_RESPONSE' });
        });
      } catch (err) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, masterUnavailable: true, error: (err && err.message) || 'SEND_ERROR' });
        }
      }
    });
  }

  function formatShortAppName(meta, manifest) {
    if (meta && meta.appShortName) return String(meta.appShortName);
    const raw = String((manifest && manifest.name) || 'XPIDER App');
    if (/gmaps/i.test(raw)) return 'GMaps';
    if (/bing/i.test(raw)) return 'BingMaps';
    if (/crawler/i.test(raw)) return 'Crawler';
    if (/bizfinder/i.test(raw)) return 'BizFinder';
    return raw.slice(0, 18);
  }

  function mountVersionBar() {
    if (!document.body || document.getElementById('xpider-suite-version-bar')) return;

    const manifest = (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function')
      ? (chrome.runtime.getManifest() || {})
      : {};
    const appVer = String(manifest.version || '1.0.0');

    const root = document.createElement('div');
    root.id = 'xpider-suite-version-bar';
    root.setAttribute('aria-label', 'XPIDER 버전 및 업데이트');
    root.style.boxSizing = 'border-box';
    root.style.width = '100%';
    root.style.padding = '7px 10px';
    root.style.marginBottom = '8px';
    root.style.background = 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)';
    root.style.borderBottom = '1px solid rgba(56, 189, 248, 0.45)';
    root.style.color = '#e2e8f0';
    root.style.fontFamily = "'Segoe UI', system-ui, -apple-system, sans-serif";
    root.style.fontSize = '11.5px';
    root.style.lineHeight = '1.35';
    root.style.zIndex = '9999';

    const topRow = document.createElement('div');
    topRow.style.display = 'flex';
    topRow.style.alignItems = 'center';
    topRow.style.justifyContent = 'space-between';
    topRow.style.flexWrap = 'wrap';
    topRow.style.gap = '6px';

    const pill = document.createElement('span');
    pill.id = 'xpider-suite-version-pill';
    pill.style.display = 'inline-flex';
    pill.style.alignItems = 'center';
    pill.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
    pill.style.fontSize = '11px';
    pill.style.fontWeight = '700';
    pill.style.color = '#e0f2fe';
    pill.style.background = 'rgba(14, 165, 233, 0.2)';
    pill.style.border = '1px solid rgba(56, 189, 248, 0.45)';
    pill.style.borderRadius = '999px';
    pill.style.padding = '2px 8px';
    pill.style.maxWidth = '100%';
    pill.style.overflow = 'hidden';
    pill.style.textOverflow = 'ellipsis';
    pill.style.whiteSpace = 'nowrap';
    pill.textContent = `📦 ${formatShortAppName(null, manifest)} v${appVer}`;

    const checkBtn = document.createElement('button');
    checkBtn.id = 'xpider-suite-check-update-btn';
    checkBtn.type = 'button';
    checkBtn.textContent = '🔄 업데이트 확인';
    checkBtn.title = 'GitHub 공식 릴리스(goodkie/v-show)에서 XPIDER 최신 버전 확인';
    checkBtn.style.background = 'linear-gradient(135deg, #0284c7, #2563eb)';
    checkBtn.style.color = '#ffffff';
    checkBtn.style.border = '1px solid rgba(147, 197, 253, 0.65)';
    checkBtn.style.borderRadius = '6px';
    checkBtn.style.padding = '3px 9px';
    checkBtn.style.fontSize = '11px';
    checkBtn.style.fontWeight = '700';
    checkBtn.style.cursor = 'pointer';
    checkBtn.style.whiteSpace = 'nowrap';

    topRow.appendChild(pill);
    topRow.appendChild(checkBtn);
    root.appendChild(topRow);

    // [RC45] AutoCruiser Pro Accidental-Tab Auto-Close Guard Bridge & Live Toggle Pill (GMaps & BingMaps)
    const appRoleRaw = String((typeof globalThis !== 'undefined' && globalThis.__XPIDER_SUITE_META && globalThis.__XPIDER_SUITE_META.appRole) || '').toLowerCase();
    const isCruiserApp = appRoleRaw === 'gmaps' || appRoleRaw === 'bingmaps' || /gmaps|bing/i.test(String(manifest.name || ''));
    if (isCruiserApp && typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
      const guardRow = document.createElement('div');
      guardRow.id = 'xpider-cruiser-tab-guard-row';
      guardRow.style.display = 'flex';
      guardRow.style.alignItems = 'center';
      guardRow.style.justifyContent = 'space-between';
      guardRow.style.gap = '6px';
      guardRow.style.marginTop = '5px';

      const guardBadge = document.createElement('button');
      guardBadge.id = 'xpider-cruiser-tab-guard-btn';
      guardBadge.type = 'button';
      guardBadge.title = 'AutoCruiser Pro 작동 중 실수로 열린 외부 탭을 자동으로 닫고 지도 탭으로 복귀합니다 (클릭하여 ON/OFF 전환)';
      guardBadge.style.display = 'inline-flex';
      guardBadge.style.alignItems = 'center';
      guardBadge.style.gap = '4px';
      guardBadge.style.padding = '2px 8px';
      guardBadge.style.borderRadius = '999px';
      guardBadge.style.fontSize = '10.5px';
      guardBadge.style.fontWeight = '700';
      guardBadge.style.cursor = 'pointer';
      guardBadge.style.border = '1px solid rgba(52, 211, 153, 0.5)';
      guardBadge.style.background = 'rgba(6, 78, 59, 0.45)';
      guardBadge.style.color = '#a7f3d0';
      guardBadge.textContent = '🛡️ 크루저 탭 자동닫기: ON';

      guardRow.appendChild(guardBadge);
      root.appendChild(guardRow);

      let guardUiState = { active: false, enabled: true, closedCount: 0 };
      const renderGuardBadge = (st) => {
        if (st && typeof st === 'object') {
          guardUiState = {
            active: Boolean(st.active),
            enabled: st.enabled !== false,
            closedCount: Number(st.closedCount) || 0
          };
        }
        if (!guardUiState.enabled) {
          guardBadge.style.background = 'rgba(71, 85, 105, 0.45)';
          guardBadge.style.borderColor = 'rgba(148, 163, 184, 0.45)';
          guardBadge.style.color = '#cbd5e1';
          guardBadge.textContent = '🛡️ 크루저 탭 자동닫기: OFF';
        } else if (guardUiState.active) {
          guardBadge.style.background = 'rgba(5, 150, 105, 0.55)';
          guardBadge.style.borderColor = 'rgba(110, 231, 183, 0.85)';
          guardBadge.style.color = '#ecfdf5';
          guardBadge.textContent = `🛡️ 탭 자동닫기 활성 (닫음 ${guardUiState.closedCount}건)`;
        } else {
          guardBadge.style.background = 'rgba(6, 78, 59, 0.45)';
          guardBadge.style.borderColor = 'rgba(52, 211, 153, 0.5)';
          guardBadge.style.color = '#a7f3d0';
          guardBadge.textContent = guardUiState.closedCount > 0
            ? `🛡️ 크루저 탭 자동닫기: ON (누적 ${guardUiState.closedCount}건)`
            : '🛡️ 크루저 탭 자동닫기: ON';
        }
      };

      const notifyGuard = (payload) => {
        try {
          chrome.runtime.sendMessage(payload, (res) => {
            if (chrome.runtime && chrome.runtime.lastError) return;
            if (res && res.state) renderGuardBadge(res.state);
          });
        } catch (_) {}
      };

      guardBadge.addEventListener('click', () => {
        notifyGuard({ action: 'XPIDER_CRUISER_TAB_GUARD_SET_ENABLED', enabled: !guardUiState.enabled });
      });

      // Listen to sidepanel xpiderSendMessage postMessage mirror (works for BOTH BingMaps & GMaps at t=0ms)
      window.addEventListener('message', (ev) => {
        if (!ev || ev.source !== window || !ev.data || ev.data.type !== 'XPIDER_INVOKE' || ev.data.channel !== 'xpider-ext-send-message') return;
        const args = ev.data.args || {};
        const act = args.message && args.message.action;
        if (act === 'startCruiser') {
          notifyGuard({ action: 'XPIDER_CRUISER_TAB_GUARD_STATE', active: true, tabId: args.tabId, source: 'sidepanel_startCruiser' });
        } else if (act === 'stopCruiser' || act === 'stopScraping' || act === 'stop' || act === 'clearData') {
          notifyGuard({ action: 'XPIDER_CRUISER_TAB_GUARD_STATE', active: false, source: `sidepanel_${act}` });
        }
      });

      if (chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
        chrome.runtime.onMessage.addListener((msg) => {
          if (msg && msg.action === 'XPIDER_CRUISER_TAB_GUARD_UPDATE' && msg.state) {
            renderGuardBadge(msg.state);
          }
        });
      }

      notifyGuard({ action: 'XPIDER_CRUISER_TAB_GUARD_GET_STATUS' });

      // [RC59] Side Panel "⚠️ 장애물 발견" Pause Popup Card (GMaps & BingMaps synced with map-page modal)
      const obsCard = document.createElement('div');
      obsCard.id = 'xpider-sidepanel-obstacle-popup';
      obsCard.setAttribute('role', 'alert');
      obsCard.style.display = 'none';
      obsCard.style.marginTop = '7px';
      obsCard.style.padding = '9px 10px';
      obsCard.style.borderRadius = '8px';
      obsCard.style.background = 'linear-gradient(135deg, rgba(120, 53, 15, 0.92), rgba(69, 26, 3, 0.94))';
      obsCard.style.border = '1.5px solid #f59e0b';
      obsCard.style.color = '#fef3c7';
      obsCard.style.fontSize = '11px';
      obsCard.style.lineHeight = '1.45';

      const obsTitle = document.createElement('div');
      obsTitle.style.fontWeight = '800';
      obsTitle.style.fontSize = '12px';
      obsTitle.style.color = '#fde68a';
      obsTitle.style.marginBottom = '4px';
      obsTitle.textContent = '⚠️ 장애물 발견 — 탐색 일시 정지';

      const obsBody = document.createElement('div');
      obsBody.id = 'xpider-sidepanel-obstacle-msg';
      obsBody.style.marginBottom = '7px';
      obsBody.style.whiteSpace = 'pre-wrap';
      obsBody.textContent = '3회 연속 회피 탐색에서 리드를 찾지 못해 탐색을 일시 정지했습니다. 지도를 새 지역으로 이동한 뒤 [▶ 탐색 재개]를 누르세요.';

      const obsBtnRow = document.createElement('div');
      obsBtnRow.style.display = 'flex';
      obsBtnRow.style.gap = '6px';
      obsBtnRow.style.flexWrap = 'wrap';

      const obsResumeBtn = document.createElement('button');
      obsResumeBtn.id = 'xpider-sidepanel-obstacle-resume-btn';
      obsResumeBtn.type = 'button';
      obsResumeBtn.textContent = '▶ 탐색 재개';
      obsResumeBtn.style.background = 'linear-gradient(135deg, #059669, #10b981)';
      obsResumeBtn.style.color = '#ffffff';
      obsResumeBtn.style.border = '1px solid rgba(110, 231, 183, 0.75)';
      obsResumeBtn.style.borderRadius = '6px';
      obsResumeBtn.style.padding = '4px 10px';
      obsResumeBtn.style.fontSize = '11px';
      obsResumeBtn.style.fontWeight = '800';
      obsResumeBtn.style.cursor = 'pointer';

      const obsStopBtn = document.createElement('button');
      obsStopBtn.id = 'xpider-sidepanel-obstacle-stop-btn';
      obsStopBtn.type = 'button';
      obsStopBtn.textContent = '⏹ 탐색 종료';
      obsStopBtn.style.background = 'rgba(153, 27, 27, 0.72)';
      obsStopBtn.style.color = '#fecaca';
      obsStopBtn.style.border = '1px solid rgba(248, 113, 113, 0.6)';
      obsStopBtn.style.borderRadius = '6px';
      obsStopBtn.style.padding = '4px 9px';
      obsStopBtn.style.fontSize = '11px';
      obsStopBtn.style.fontWeight = '700';
      obsStopBtn.style.cursor = 'pointer';

      obsBtnRow.appendChild(obsResumeBtn);
      obsBtnRow.appendChild(obsStopBtn);
      obsCard.appendChild(obsTitle);
      obsCard.appendChild(obsBody);
      obsCard.appendChild(obsBtnRow);
      root.appendChild(obsCard);

      const dispatchToActiveMapTab = (actionName) => {
        try {
          if (chrome && chrome.tabs && typeof chrome.tabs.query === 'function') {
            chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
              const t = tabs && tabs[0];
              if (t && t.id && chrome.tabs.sendMessage) {
                chrome.tabs.sendMessage(t.id, { action: actionName }, () => { void (chrome.runtime && chrome.runtime.lastError); });
              }
            });
          }
        } catch (_) {}
        try {
          window.postMessage({
            type: 'XPIDER_INVOKE',
            channel: 'xpider-ext-send-message',
            args: { tabId: 999999, message: { action: actionName } }
          }, '*');
        } catch (_) {}
      };

      obsResumeBtn.addEventListener('click', () => {
        obsCard.style.display = 'none';
        dispatchToActiveMapTab('resumeCruiser');
      });
      obsStopBtn.addEventListener('click', () => {
        obsCard.style.display = 'none';
        dispatchToActiveMapTab('stopCruiser');
      });

      const handleCruiserObstaclePayload = (d) => {
        if (!d || typeof d !== 'object') return;
        if (d.obstaclePaused === true) {
          if (d.obstacleTitle) obsTitle.textContent = `${String(d.obstacleTitle)} — 탐색 일시 정지`;
          if (d.obstacleMessage) {
            obsBody.textContent = `${String(d.obstacleMessage)}\n• 수집된 리드(${Number(d.newLeads) || 0}건) 보존됨 — 지도를 이동한 뒤 [▶ 탐색 재개]를 누르세요.`;
          }
          obsCard.style.display = 'block';
        } else if (d.obstaclePaused === false || d.finished === true) {
          obsCard.style.display = 'none';
        }
      };

      if (chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === 'function') {
        chrome.runtime.onMessage.addListener((msg) => {
          if (msg && msg.action === 'cruiserUpdate' && msg.data) {
            handleCruiserObstaclePayload(msg.data);
          } else if (msg && msg.action === 'cruiserStopped') {
            obsCard.style.display = 'none';
          }
        });
      }
      window.addEventListener('message', (ev) => {
        if (!ev || !ev.data) return;
        if (ev.data.type === 'XPIDER_INVOKE' && ev.data.channel === 'xpider-ext-send-message') {
          const act = ev.data.args && ev.data.args.message && ev.data.args.message.action;
          if (act === 'startCruiser' || act === 'stopCruiser' || act === 'resumeCruiser') {
            obsCard.style.display = 'none';
          }
        }
        if (ev.data.action === 'cruiserUpdate' && ev.data.data) {
          handleCruiserObstaclePayload(ev.data.data);
        }
      });
    }

    const panel = document.createElement('div');
    panel.id = 'xpider-suite-update-panel';
    panel.setAttribute('aria-live', 'polite');
    panel.style.display = 'none';
    panel.style.marginTop = '7px';
    panel.style.padding = '8px 9px';
    panel.style.borderRadius = '6px';
    panel.style.background = 'rgba(15, 23, 42, 0.9)';
    panel.style.border = '1px solid rgba(56, 189, 248, 0.4)';
    panel.style.color = '#e2e8f0';
    panel.style.fontSize = '11px';
    panel.style.lineHeight = '1.45';

    const statusEl = document.createElement('div');
    statusEl.id = 'xpider-suite-update-status';
    statusEl.style.whiteSpace = 'pre-wrap';
    statusEl.style.wordBreak = 'break-word';
    statusEl.style.marginBottom = '6px';
    statusEl.textContent = 'GitHub 공식 릴리스 확인 대기 중...';

    const actionsRow = document.createElement('div');
    actionsRow.style.display = 'flex';
    actionsRow.style.alignItems = 'center';
    actionsRow.style.flexWrap = 'wrap';
    actionsRow.style.gap = '6px';

    const installBtn = document.createElement('button');
    installBtn.id = 'xpider-suite-install-update-btn';
    installBtn.type = 'button';
    installBtn.textContent = '⬇️ 최신 버전 설치';
    installBtn.style.display = 'none';
    installBtn.style.background = 'linear-gradient(135deg, #16a34a, #15803d)';
    installBtn.style.color = '#ffffff';
    installBtn.style.border = '1px solid rgba(134, 239, 172, 0.6)';
    installBtn.style.borderRadius = '5px';
    installBtn.style.padding = '4px 9px';
    installBtn.style.fontSize = '11px';
    installBtn.style.fontWeight = '700';
    installBtn.style.cursor = 'pointer';

    const releaseLink = document.createElement('a');
    releaseLink.id = 'xpider-suite-release-link';
    releaseLink.href = DEFAULT_RELEASES_URL;
    releaseLink.target = '_blank';
    releaseLink.rel = 'noopener noreferrer';
    releaseLink.textContent = '🔗 GitHub 릴리스';
    releaseLink.style.color = '#7dd3fc';
    releaseLink.style.textDecoration = 'none';
    releaseLink.style.fontSize = '11px';
    releaseLink.style.fontWeight = '600';
    releaseLink.style.padding = '3px 7px';
    releaseLink.style.borderRadius = '5px';
    releaseLink.style.border = '1px solid rgba(125, 211, 252, 0.35)';
    releaseLink.style.background = 'rgba(14, 165, 233, 0.14)';

    const closeBtn = document.createElement('button');
    closeBtn.id = 'xpider-suite-close-update-btn';
    closeBtn.type = 'button';
    closeBtn.textContent = '✖';
    closeBtn.title = '닫기';
    closeBtn.style.marginLeft = 'auto';
    closeBtn.style.background = 'rgba(148, 163, 184, 0.16)';
    closeBtn.style.color = '#cbd5e1';
    closeBtn.style.border = '1px solid rgba(148, 163, 184, 0.3)';
    closeBtn.style.borderRadius = '5px';
    closeBtn.style.padding = '2px 7px';
    closeBtn.style.fontSize = '10.5px';
    closeBtn.style.cursor = 'pointer';

    actionsRow.appendChild(installBtn);
    actionsRow.appendChild(releaseLink);
    actionsRow.appendChild(closeBtn);
    panel.appendChild(statusEl);
    panel.appendChild(actionsRow);
    root.appendChild(panel);

    document.body.insertBefore(root, document.body.firstChild);

    let suiteMeta = null;
    let lastChecked = null;

    const applyPill = (meta, liveCommitShort) => {
      const shortName = formatShortAppName(meta, manifest);
      const ver = String((meta && meta.appVersion) || appVer);
      const suiteVer = String((meta && meta.suiteVersion) || 'v7.1.0');
      const sha = String(liveCommitShort || (meta && meta.commitShort) || '').trim();
      pill.textContent = `📦 ${shortName} v${ver} · Suite ${suiteVer}${sha ? ` (${sha})` : ''}`;
      pill.title = `${manifest.name || shortName} v${ver} | XPIDER Suite ${suiteVer}${sha ? ` (${sha})` : ''}${meta && meta.builtAtUtc ? ` | Built: ${meta.builtAtUtc}` : ''}`;
    };

    // Hydrate synchronously from build-stamped __XPIDER_SUITE_META (zero network, zero flicker)
    if (typeof globalThis !== 'undefined' && globalThis.__XPIDER_SUITE_META && typeof globalThis.__XPIDER_SUITE_META === 'object') {
      suiteMeta = globalThis.__XPIDER_SUITE_META;
      applyPill(suiteMeta, '');
    } else if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function' && typeof fetch === 'function') {
      fetch(chrome.runtime.getURL('suite-meta.json'), { cache: 'no-store' })
        .then(r => (r && r.ok ? r.json() : null))
        .then(meta => {
          if (meta && typeof meta === 'object') {
            suiteMeta = meta;
            applyPill(meta, '');
          }
        })
        .catch(() => {});
    }

    const setPanelTone = (tone) => {
      if (tone === 'ok') {
        panel.style.background = 'rgba(6, 78, 59, 0.42)';
        panel.style.borderColor = 'rgba(16, 185, 129, 0.65)';
      } else if (tone === 'update') {
        panel.style.background = 'rgba(120, 53, 15, 0.38)';
        panel.style.borderColor = 'rgba(245, 158, 11, 0.72)';
      } else if (tone === 'err') {
        panel.style.background = 'rgba(127, 29, 29, 0.42)';
        panel.style.borderColor = 'rgba(248, 113, 113, 0.68)';
      } else {
        panel.style.background = 'rgba(15, 23, 42, 0.9)';
        panel.style.borderColor = 'rgba(56, 189, 248, 0.4)';
      }
    };

    closeBtn.addEventListener('click', () => {
      panel.style.display = 'none';
    });

    checkBtn.addEventListener('click', async () => {
      panel.style.display = 'block';
      setPanelTone('');
      checkBtn.disabled = true;
      checkBtn.textContent = '⏳ 확인 중...';
      installBtn.style.display = 'none';
      statusEl.textContent = '⏳ AutoForm Master → GitHub 공식 릴리스(goodkie/v-show)에서 최신 버전을 확인하는 중...';

      try {
        const loadedShaHint = (suiteMeta && suiteMeta.commitShort) ? String(suiteMeta.commitShort).trim().toLowerCase() : '';
        let res = await sendToMaster({
          action: 'XPIDER_COOP_CHECK_UPDATE',
          protocol: PROTOCOL,
          sidecarPort: 18990,
          loadedCommitShort: loadedShaHint
        }, 32000);

        let masterFailReason = '';
        if (!res || !res.ok) {
          masterFailReason = (res && (res.message || res.reason || res.error)) || 'MASTER_UNAVAILABLE';
          const directFallback = await checkGithubDirectReadOnlyFallback(loadedShaHint, 7000);
          if (directFallback && directFallback.ok) {
            res = { ...directFallback, masterFallbackReason: masterFailReason };
          }
        }

        if (!res || !res.ok) {
          setPanelTone('err');
          if (res && res.masterUnavailable) {
            statusEl.textContent = 'ℹ️ 업데이트 자동 확인은 XPIDER AutoForm Master 확장이 활성화되어 있어야 합니다.\n• AutoForm 확장을 켠 뒤 다시 시도하거나 [🔗 GitHub 릴리스] 링크에서 직접 확인하세요.';
          } else {
            const errCode = (res && (res.message || res.reason || res.error)) || 'SIDECAR_OR_NETWORK_ERROR';
            const hint = errCode === 'MASTER_TIMEOUT'
              ? '• AutoForm Master 확장이 응답 지연 중입니다. chrome://extensions에서 AutoForm 새로고침(🔄) 후 다시 클릭하거나 [🔗 GitHub 릴리스]를 열어 확인하세요.'
              : '• 로컬 Companion(18989/18990) 연결을 확인하거나 [🔗 GitHub 릴리스]를 열어 확인하세요.';
            statusEl.textContent = `❌ 업데이트 확인 실패: ${errCode}\n${hint}`;
          }
          return;
        }

        lastChecked = res;
        if (res.current && res.current.commitShort) {
          applyPill(suiteMeta, res.current.commitShort);
        }
        const curSha = (res.current && res.current.commitShort) || (suiteMeta && suiteMeta.commitShort) || '알 수 없음';
        const curVer = (res.current && res.current.packageVersion) || '7.1.0';
        const lat = res.latest || {};
        const sizeMb = (lat.setupAsset && lat.setupAsset.size) ? `${(lat.setupAsset.size / (1024 * 1024)).toFixed(1)} MB` : '';
        const pubDate = lat.publishedAt ? String(lat.publishedAt).slice(0, 10) : '-';

        if (lat.htmlUrl && /^https:\/\/github\.com\/goodkie\/v-show\//i.test(lat.htmlUrl)) {
          releaseLink.href = lat.htmlUrl;
        }

        const loadedSha = (suiteMeta && suiteMeta.commitShort) ? String(suiteMeta.commitShort).trim().toLowerCase() : '';
        const latestSha = (lat.commitShort || '').trim().toLowerCase();
        const needsChromeReloadOnly = Boolean(res.alreadyUpToDate && loadedSha && latestSha && loadedSha !== latestSha);
        const directNote = res.localInstallerUnavailable
          ? `\n• 참고: GitHub 직접 조회로 확인됨(${res.masterFallbackReason || '로컬 Companion 대기 중'}) — 원클릭 설치가 안 되면 chrome://extensions에서 AutoForm 새로고침(🔄) 후 재시도하거나 [🔗 GitHub 릴리스]에서 설치기를 실행하세요.`
          : '';

        if (needsChromeReloadOnly) {
          setPanelTone('update');
          statusEl.textContent = `✅ 최신 XPIDER 5종 스위트(${lat.tagName || latestSha})가 이미 PC에 설치되어 있습니다!\n• 현재 탭 로드 버전: ${loadedSha} → PC 설치 버전: ${curSha}\n• chrome://extensions 에서 이 확장의 새로고침(🔄)을 누르면 즉시 반영됩니다.`;
          installBtn.textContent = '🔁 5종 스위트 전체 재설치';
          installBtn.style.display = 'inline-block';
        } else if (res.alreadyUpToDate) {
          setPanelTone('ok');
          statusEl.textContent = `✅ 현재 최신 XPIDER 5종 스위트 버전입니다!\n• 설치 버전: v${curVer} (${curSha})\n• GitHub 최신: ${lat.tagName || '-'} (${pubDate})${directNote}`;
          installBtn.textContent = '🔁 5종 스위트 최신 버전 재설치';
          installBtn.style.display = 'inline-block';
        } else {
          setPanelTone('update');
          statusEl.textContent = `🆕 새 XPIDER 5종 스위트 업데이트가 있습니다!\n• 현재: v${curVer} (${curSha}) → 최신: ${lat.tagName || '-'}\n• 파일: ${(lat.setupAsset && lat.setupAsset.name) || '-'}${sizeMb ? ` (${sizeMb})` : ''} · ${pubDate}\n• 5종 앱 전체(폼·구·빙·서·페) + Sidecar/Relay를 SHA-256 검증 후 안전 설치하며 기존 API 키·OAuth·프록시 계정은 100% 보존됩니다.${directNote}`;
          installBtn.textContent = `⬇️ ${lat.tagName || '최신 버전'} 5종 전체 안전 설치`;
          installBtn.style.display = 'inline-block';
        }
      } catch (err) {
        setPanelTone('err');
        statusEl.textContent = `❌ 업데이트 확인 오류: ${(err && err.message) || String(err)}`;
      } finally {
        checkBtn.disabled = false;
        checkBtn.textContent = '🔄 업데이트 확인';
      }
    });

    installBtn.addEventListener('click', async () => {
      const targetTag = (lastChecked && lastChecked.latest && lastChecked.latest.tagName) || '';
      const assetName = (lastChecked && lastChecked.latest && lastChecked.latest.setupAsset && lastChecked.latest.setupAsset.name) || 'XPIDER_V7.1.0_SETUP.exe';
      const confirmMsg = `GitHub 공식 릴리스(${targetTag || '최신'})의 ${assetName} 파일을 다운로드하고 SHA-256 검증 후 XPIDER 5종 스위트 전체(폼·구·빙·서·페 + Sidecar/Relay)를 업데이트할까요?\n\n• 기존 개인 설정·API 키·Gmail OAuth·프록시 계정은 100% 보존됩니다.\n• 설치 완료 후 chrome://extensions에서 각 확장의 새로고침(🔄)을 눌러 반영하세요.`;
      if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(confirmMsg)) return;

      installBtn.disabled = true;
      setPanelTone('');
      statusEl.textContent = `⏳ ${assetName} 백그라운드 다운로드를 시작하는 중...`;

      try {
        const res = await sendToMaster({
          action: 'XPIDER_COOP_INSTALL_UPDATE',
          protocol: PROTOCOL,
          confirmInstall: true,
          tagName: targetTag,
          launchSilent: true,
          asyncMode: true,
          sidecarPort: 18990
        }, 35000);

        if (!res || !res.ok) {
          setPanelTone('err');
          statusEl.textContent = `❌ 업데이트 설치 실패: ${(res && (res.message || res.reason || res.error)) || 'INSTALL_FAILED'}`;
          return;
        }

        // [RC61] Async background download + live % progress polling (zero SIDECAR_TIMEOUT on slow connections!)
        if (res.asyncJob === true || res.status === 'INSTALL_JOB_STARTED' || res.status === 'INSTALL_JOB_IN_PROGRESS') {
          const hostingTier = String(res.updaterTier || '').trim();
          const pollStartAt = Date.now();
          let consecutivePollFail = 0;
          let lastPhase = (res.job && res.job.phase) || 'STARTING';
          let lastVerifiedSha = '';

          const formatJobProgress = (st) => {
            const pct = Number(st.percent || 0);
            const dlMb = st.downloadedBytes > 0 ? (st.downloadedBytes / (1024 * 1024)).toFixed(1) : '0.0';
            const totMb = st.totalBytes > 0 ? (st.totalBytes / (1024 * 1024)).toFixed(1) : '';
            const spd = st.speedKBps > 0 ? ` · ${st.speedKBps} KB/s` : '';
            if (st.phase === 'DOWNLOADING' && totMb) {
              return `⏳ ${st.assetName || assetName} 다운로드 중... ${pct}% (${dlMb} / ${totMb} MB${spd})\n• 백그라운드 스트리밍 다운로드 진행 중 (느린 회선에서도 타임아웃 없이 완료됩니다)`;
            }
            return `⏳ ${st.message || `${assetName} 다운로드 및 SHA-256 무결성 검증 중...`}`;
          };

          if (res.job) statusEl.textContent = formatJobProgress(res.job);

          while (Date.now() - pollStartAt < 930000) {
            await new Promise((r) => setTimeout(r, 1200));
            const st = await sendToMaster({
              action: 'XPIDER_COOP_GET_INSTALL_STATUS',
              protocol: PROTOCOL,
              preferredTier: hostingTier,
              sidecarPort: 18990
            }, 12000);

            if (!st || !st.handledByMaster || st.httpStatus === 0) {
              consecutivePollFail++;
              if ((lastPhase === 'LAUNCHING_INSTALLER' || lastPhase === 'VERIFYING_SHA256') && consecutivePollFail >= 2) {
                setPanelTone('ok');
                statusEl.textContent = `✅ 최신 버전 설치기가 실행되어 로컬 서비스를 재시작하는 중입니다!\n${lastVerifiedSha ? `• SHA-256 검증: ${lastVerifiedSha.slice(0, 24)}...\n` : ''}• 약 5초 후 chrome://extensions에서 XPIDER 확장의 새로고침(↻)을 눌러 반영하세요.`;
                return;
              }
              if (consecutivePollFail >= 8) {
                setPanelTone('err');
                statusEl.textContent = `❌ 업데이트 진행 상태 조회 실패: ${(st && (st.error || st.reason)) || 'COMPANION_DISCONNECTED'}`;
                return;
              }
              continue;
            }
            consecutivePollFail = 0;
            if (st.phase) lastPhase = st.phase;
            if (st.verifiedSha256) lastVerifiedSha = String(st.verifiedSha256);

            if (st.inProgress === true) {
              statusEl.textContent = formatJobProgress(st);
              continue;
            }
            if (st.ok && (st.phase === 'INSTALLER_LAUNCHED' || st.status === 'INSTALLER_LAUNCHED' || st.phase === 'VERIFIED_DRY_RUN')) {
              setPanelTone('ok');
              statusEl.textContent = `✅ ${st.message || '최신 버전 설치를 시작했습니다!'}\n• SHA-256 검증: ${String(st.verifiedSha256 || '').slice(0, 24)}...\n• 약 5초 후 chrome://extensions에서 XPIDER 확장의 새로고침(↻)을 눌러 반영하세요.`;
              return;
            }
            setPanelTone('err');
            statusEl.textContent = `❌ 업데이트 설치 실패: ${st.message || st.reason || st.error || 'INSTALL_FAILED'}`;
            return;
          }
          setPanelTone('err');
          statusEl.textContent = '❌ 업데이트 다운로드가 15분을 초과했습니다. 네트워크 상태를 확인하거나 [🔗 GitHub 릴리스]에서 직접 설치하세요.';
          return;
        }

        // Synchronous legacy fallback response
        setPanelTone('ok');
        statusEl.textContent = `✅ ${res.message || '최신 버전 설치를 시작했습니다!'}\n• SHA-256 검증: ${String(res.verifiedSha256 || '').slice(0, 24)}...\n• 약 5초 후 chrome://extensions에서 XPIDER 확장의 새로고침(↻)을 눌러 반영하세요.`;
      } catch (err) {
        setPanelTone('err');
        statusEl.textContent = `❌ 업데이트 설치 오류: ${(err && err.message) || String(err)}`;
      } finally {
        installBtn.disabled = false;
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mountVersionBar);
  } else {
    mountVersionBar();
  }
})();
