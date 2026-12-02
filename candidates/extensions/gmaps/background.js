// ─── XPIDER EXCLUSIVE SECURE LOCK (Background SW) ──────────────────────────
let isHostVerified = false;
let isExtensionLocked = false;
let hostVerificationError = null;

function _activateDeterministicSecureLock(reason) {
  isHostVerified = false;
  isExtensionLocked = true;
  hostVerificationError = reason || 'INVALID_OR_MISSING_SECURITY_TOKEN';
  console.error('[SECURITY] XPIDER SECURE LOCK ACTIVE (fail-closed, non-crashing):', hostVerificationError);
}

const hostVerificationPromise = (async function _initSecureLock() {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
      const tokenUrl = chrome.runtime.getURL('security-token.json');
      const response = await fetch(tokenUrl);
      if (!response || !response.ok) {
        _activateDeterministicSecureLock('SECURITY_TOKEN_HTTP_' + (response ? response.status : 'ERROR'));
        return false;
      }
      const data = await response.json();
      if (data && data.token === 'XPIDER_SECURE_SESSION_v4_17_5') {
        isHostVerified = true;
        isExtensionLocked = false;
        hostVerificationError = null;
        console.log('[SECURITY] XPIDER Host Verified via Internal Extension Token.');
        return true;
      }
      _activateDeterministicSecureLock('SECURITY_TOKEN_MISMATCH');
      return false;
    }
    _activateDeterministicSecureLock('CHROME_RUNTIME_UNAVAILABLE');
    return false;
  } catch (err) {
    _activateDeterministicSecureLock('SECURITY_TOKEN_LOAD_FAILED');
    return false;
  }
})();

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message && message.action === 'xpider-check-security-status') {
      hostVerificationPromise
        .then((verified) => {
          sendResponse({ verified: Boolean(verified), locked: Boolean(isExtensionLocked), reason: hostVerificationError });
        })
        .catch(() => {
          sendResponse({ verified: false, locked: true, reason: 'SECURITY_VERIFICATION_ERROR' });
        });
      return true;
    }
  });
}
// ─── END XPIDER EXCLUSIVE SECURE LOCK ──────────────────────────────────────

// background.js - GMaps Business Finder: Stage 2 Discovery Engine (Extension-Native)
// [v4.17.0] XPIDER DevLog Bridge 패치 적용됨

// ── XPIDER DEV LOG BRIDGE ─────────────────────────────────────────────────
(function() {
  const _EXT_NAME = 'Ext[GoogleMapsCrawler]';
  const _xDL = (lvl, msg, ex) => {
    try {
      chrome.runtime.sendMessage({
        _xpider_devlog: true, level: lvl,
        source: _EXT_NAME, msg: String(msg).substring(0, 2048), extra: ex || undefined
      }).catch(() => {});
    } catch(_) {}
  };
  ['log','warn','error','debug','info'].forEach(m => {
    const _o = console[m].bind(console);
    console[m] = (...a) => {
      _o(...a);
      const lvlMap = { log:'INFO', warn:'WARN', error:'ERROR', debug:'DEBUG', info:'INFO' };
      _xDL(lvlMap[m] || 'INFO', a.map(x => typeof x === 'object' ? JSON.stringify(x) : String(x)).join(' '));
    };
  });
  self.addEventListener && self.addEventListener('error', (e) => _xDL('ERROR', `[Uncaught] ${e.message} at ${e.filename}:${e.lineno}`));
  self.addEventListener && self.addEventListener('unhandledrejection', (e) => _xDL('ERROR', `[UnhandledRejection] ${e.reason}`));
  self.__xDL = _xDL;
})();
// ── END DEV LOG BRIDGE ───────────────────────────────────────────────────
try {
  importScripts('business_filters.js');
} catch (e) {
  console.error("Worker import failed:", e);
}
try {
  importScripts('modules/privacy-gateway.js');
} catch (e) {
  console.error("[PRIVACY_GATE] privacy-gateway.js import failed:", e);
}

// ─── [R6.9G.9.4] Proxy Authentication Handler with Bounded Retries (MV3 asyncBlocking) ───
const proxyAuthAttempts = new Map(); // reqKey -> { count: number, timestamp: number }
let isProxyAuthHandlerRegistered = false;
if (typeof chrome !== 'undefined' && chrome.webRequest && chrome.webRequest.onAuthRequired) {
  try {
    chrome.webRequest.onAuthRequired.addListener(
      (details, asyncCallback) => {
        if (!details || !details.isProxy) {
          if (typeof asyncCallback === 'function') asyncCallback({});
          return {};
        }

        const reqKey = details.requestId || `${details.challenger?.host}:${details.challenger?.port}:${details.url || ''}`;
        const now = Date.now();
        const attemptEntry = proxyAuthAttempts.get(reqKey) || { count: 0, timestamp: now };
        attemptEntry.count += 1;
        attemptEntry.timestamp = now;
        proxyAuthAttempts.set(reqKey, attemptEntry);

        if (proxyAuthAttempts.size > 200) {
          for (const [k, v] of proxyAuthAttempts.entries()) {
            if (now - v.timestamp > 60000) proxyAuthAttempts.delete(k);
          }
        }

        if (attemptEntry.count > 2) {
          console.warn(`[PRIVACY_GATE] [PROXY_AUTH_REJECTED] Bounded retry limit reached (attempts=${attemptEntry.count}) for ${reqKey}, canceling fail-closed.`);
          if (typeof asyncCallback === 'function') { asyncCallback({ cancel: true }); return; }
          return { cancel: true };
        }

        try {
          const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
          if (!pg) {
            if (typeof asyncCallback === 'function') { asyncCallback({ cancel: true }); return; }
            return { cancel: true };
          }
          const creds = pg.getProxyAuthCredentials(details.challenger);
          if (creds && creds.username && creds.password) {
            const auth = { authCredentials: { username: creds.username, password: creds.password } };
            if (typeof asyncCallback === 'function') { asyncCallback(auth); return; }
            return auth;
          } else {
            console.warn('[PRIVACY_GATE] [PROXY_AUTH_REJECTED] No matching scoped proxy credentials, canceling fail-closed.');
            if (typeof asyncCallback === 'function') { asyncCallback({ cancel: true }); return; }
            return { cancel: true };
          }
        } catch (err) {
          console.warn('[PRIVACY_GATE] [PROXY_AUTH_REJECTED] Proxy onAuthRequired error:', err);
          if (typeof asyncCallback === 'function') { asyncCallback({ cancel: true }); return; }
          return { cancel: true };
        }
      },
      { urls: ['<all_urls>'] },
      ['asyncBlocking']
    );
    isProxyAuthHandlerRegistered = true;
    console.log('[PRIVACY_GATE] Proxy onAuthRequired asyncBlocking listener registered.');
  } catch (e) {
    isProxyAuthHandlerRegistered = false;
    console.warn('[PRIVACY_GATE] Failed to register onAuthRequired listener:', e);
  }
}
if (typeof self !== 'undefined') self.isProxyAuthHandlerRegistered = isProxyAuthHandlerRegistered;
if (typeof globalThis !== 'undefined') globalThis.isProxyAuthHandlerRegistered = isProxyAuthHandlerRegistered;

let scrapedData = [];
let isScrapingActive = false;
let isFindingEmails = false;
let isCancelled = false;
let isPaused = false;
let isHardBlocked = false;
let isPausedByCaptcha = false;
let isSolvingCaptcha = false;
let runScopedDirectPrivacy = false;
let isNetworkDegraded = false;
let stage2Epoch = 0; // [v1.1.63] Monotonic fence for concurrent stop/clear/restart
const activeStage2TabIds = new Set();
let _storageWriteChain = Promise.resolve();

function _closeActiveStage2Tabs() {
  for (const tid of Array.from(activeStage2TabIds)) {
    activeStage2TabIds.delete(tid);
    try { chrome.tabs.remove(tid).catch(() => {}); } catch (_) {}
  }
}

// Initialize
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
});

chrome.storage.local.get(['scrapedData', 'emailCheckActive'], (result) => {
  if (result && Array.isArray(result.scrapedData)) scrapedData = result.scrapedData;
  // [v1.1.63] Cold SW restart hygiene: no Stage 2 loop survives SW termination; clear stale active flag while preserving scrapedData
  if (result && result.emailCheckActive) {
    chrome.storage.local.set({ emailCheckActive: false }).catch(() => {});
  }
});

// ─── 메시지 핸들러 (Stage 2 트리거 포함) ────────────────────────────
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  console.log('[BACKGROUND.JS] Received message:', request.action, request);

  if (request.action === 'foundBusiness') {
    handleNewLead(request.data, Boolean(request.xpiderHostManaged));
    sendResponse({ status: 'ok', count: scrapedData.length });
    return true;
  }

  if (request.action === 'startScraping') {
    isScrapingActive = true;
    isNetworkDegraded = false;
  }

  if (request.action === 'stopScraping') {
    isScrapingActive = false;
    runScopedDirectPrivacy = false;
    chrome.storage.local.set({ xpider_run_scoped_direct_privacy: false }).catch(() => {});
  }

  // [v1.1.63] Stage 2 Trigger: Standalone Chrome Fail-Closed Execution + XPIDER Host Opt-Out Preservation
  if (request.action === 'startEmailCheck') {
    if (request.xpiderHostManaged === true) {
      sendLog('[BG] startEmailCheck received — delegated to main.js XPIDER engine.');
      sendResponse({ status: 'delegated' });
      return true;
    }
    (async () => {
      if (isFindingEmails) {
        sendResponse({ status: 'busy' });
        return;
      }
      const privCheck = await assertPrivacyTransportReady('STAGE2_START');
      if (!privCheck || !privCheck.ready) {
        await chrome.storage.local.set({ emailCheckActive: false }).catch(() => {});
        const reason = (privCheck && privCheck.reason) || 'PRIVACY_GATE_NOT_READY';
        sendLog(`🚫 [PRIVACY_GATE_BLOCK] Stage 2 start blocked: ${reason}`);
        chrome.runtime.sendMessage({ action: 'emailCheckStatus', blockedByPrivacy: true, reason, finished: true }).catch(() => {});
        sendResponse({ status: 'blocked_privacy', reason });
        return;
      }
      const myEpoch = ++stage2Epoch;
      startDeepSearch(request.hl || 'en', myEpoch).catch((err) => {
        console.error('[BG-STAGE2] Unhandled startDeepSearch error:', err);
        isFindingEmails = false;
        chrome.storage.local.set({ emailCheckActive: false }).catch(() => {});
      });
      sendResponse({ status: 'started', privacyMode: privCheck.mode || null });
    })().catch((err) => sendResponse({ status: 'error', error: err.message }));
    return true;
  }

  if (request.action === 'stopEmailCheck') {
    stage2Epoch++;
    isFindingEmails = false;
    isCancelled = true;
    runScopedDirectPrivacy = false;
    _closeActiveStage2Tabs();
    chrome.storage.local.set({ emailCheckActive: false, xpider_run_scoped_direct_privacy: false }).catch(() => {});
    sendLog('🛑 Discovery cancelled by user.');
    sendResponse({ status: 'cancelled' });
    return true;
  }

  // Captcha & Solver Actions (DISABLED - delegated to UltraSolver Pro)
  /*
  if (request.action === 'PERFORM_TRANSCRIPTION') {
      handleTranscription(request.audioData, request.url, sendResponse);
      return true; // async
  }
  if (request.action === 'CAPTCHA_LOG') {
      sendLog(request.message);
  }
  if (request.action === 'RESOLVE_HARD_BLOCK') {
      if (request.choice === 'wait') {
          // Logic for starting wait countdown
      }
  }
  */

  if (request.action === 'clearData') {
      stage2Epoch++;
      scrapedData = [];
      isFindingEmails = false;
      isCancelled = true;
      isPaused = false;
      _closeActiveStage2Tabs();
      const keysToRemove = ['scrapedData', 'scrapingActive', 'emailCheckActive', 'cruiserActive', 'processedUrls', 'emailProgress'];
      chrome.storage.local.remove(keysToRemove, () => {
          chrome.storage.local.set({ scrapedData: [] });
      });
      sendLog("🧹 데이터 및 캐시 완전 삭제 완료.");
      sendResponse({ status: 'cleared' });
      return true;
  }

  if (request.action === 'OPEN_XPIDER_VPN') {
      try {
          chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
              if (tabs && tabs[0] && tabs[0].id) {
                  chrome.scripting.executeScript({
                      target: { tabId: tabs[0].id },
                      world: 'MAIN',
                      func: () => {
                          window.postMessage({
                              type: 'XPIDER_INVOKE',
                              channel: 'open-xpider-vpn-panel',
                              args: {},
                              id: 'bg-vpn-' + Date.now()
                          }, '*');
                      }
                  }).catch(() => {});
              }
          });
      } catch(e) {}
      return { status: 'relayed' };
  }
});

// ─── [v1.1.63] 신규 업체 추가 — Standalone Chrome storage 영속화 + XPIDER 위임 호환 ───
function handleNewLead(lead, xpiderHostManaged = false) {
  if (!lead || typeof lead !== 'object') return;
  const exists = scrapedData.find(b => (lead.placeId && b.placeId === lead.placeId) || (b.name === lead.name && b.url === lead.url));
  if (exists) return;
  scrapedData.push({
    ...lead,
    id: lead.id || (Date.now() + Math.random().toString(36).substr(2, 9)),
    email: lead.email || 'Pending Stage 2',
    status: lead.status || 'captured'
  });
  if (!xpiderHostManaged) {
    updateStorage();
  } else {
    console.log('[BACKGROUND.JS] handleNewLead: delegated to main.js, local count:', scrapedData.length);
  }
}

function updateStorage(xpiderHostManaged = false) {
  const snapshot = Array.isArray(scrapedData) ? scrapedData.map(item => ({ ...item })) : [];
  if (!xpiderHostManaged && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
    _storageWriteChain = _storageWriteChain.then(async () => {
      try {
        await chrome.storage.local.set({ scrapedData: snapshot });
      } catch (err) {
        console.warn('[BACKGROUND.JS] updateStorage persist error:', err && err.message);
      }
    });
  }
  chrome.runtime.sendMessage({ action: 'dataUpdated', data: snapshot }).catch(() => {});
}

async function sendLog(msg) {
  console.log(`[BG-STAGE2] ${msg}`);
  chrome.runtime.sendMessage({ action: 'log', message: msg }).catch(() => {});
}

// ─── CAPTCHA 핸들러 (DISABLED - delegated to UltraSolver Pro) ──────────────────
/*
async function handleTranscription(audioData, audioUrl, sendResponse) {
    const keys = await chrome.storage.local.get(['xpider_stt_api_key', 'witKey', 'audioSttKey', 'captchaMethod']);
    const activeKey = keys.xpider_stt_api_key || keys.witKey || keys.audioSttKey || '';
    try {
        const text = await CAPTCHA_SOLVER.transcribeAudio(audioUrl, { audioSttKey: activeKey }, audioData);
        sendResponse({ text });
    } catch (err) {
        sendResponse({ error: err.message });
    }
}

async function checkLockdown(tabId) {
    if (isSolvingCaptcha) return;
    try {
        const tab = await chrome.tabs.get(tabId);
        if (tab.url && tab.url.includes('/sorry/')) {
            sendLog("🚫 CAPTCHA Detected! Attempting to solve...");
            await solveCaptcha(tabId);
        }
    } catch (e) {}
}

async function solveCaptcha(tabId) {
    if (isSolvingCaptcha) return;
    isSolvingCaptcha = true;
    try {
        const keys = await chrome.storage.local.get(['captchaMethod', 'witKey']);
        // Only audio bypass with Wit.ai is supported now
        if (keys.witKey) {
            await CAPTCHA_SOLVER.solveAudioBypass(tabId);
        }
        await new Promise(r => setTimeout(r, 5000));
    } catch (e) {
        sendLog(`❌ Solver error: ${e.message}`);
    } finally {
        isSolvingCaptcha = false;
    }
}
*/

async function createOffscreen() {
  if (await chrome.offscreen.hasDocument()) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['WORKERS'],
    justification: 'OCR and Audio support'
  });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === 'START_NATIVE_STT') {
    createOffscreen().then(() => {
      chrome.runtime.sendMessage({ ...request, action: 'START_NATIVE_STT' });
    });
    return true;
  }
  if (request.action === 'CHECK_OCEAN') {
    checkIfOcean(sender.tab.windowId).then(isOcean => {
        sendResponse({ isOcean: isOcean });
    });
    return true;
  }
});

async function checkIfOcean(windowId) {
    return new Promise(async (resolve) => {
        try {
            await createOffscreen();
            const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality: 50 });
            const reqId = Date.now().toString();
            const listener = (m) => {
                if (m.action === 'SEA_RESULT' && m.requestId === reqId) {
                    chrome.runtime.onMessage.removeListener(listener);
                    resolve(m.isOcean);
                }
            };
            chrome.runtime.onMessage.addListener(listener);
            chrome.runtime.sendMessage({ action: 'ANALYZE_SEA_SCREENSHOT', dataUrl, requestId: reqId });
            setTimeout(() => { chrome.runtime.onMessage.removeListener(listener); resolve(false); }, 3000);
        } catch (e) {
            resolve(false);
        }
    });
}

// ─── CRAWL 요청-응답 브리지 (chrome.tabs.create 대신 main.js에 위임) ──────
// XPIDER에서 extension background는 chrome.tabs.create를 사용할 수 없음.
// 대신 main.js의 BrowserWindow 크롤 서비스에 CRAWL_URL 요청을 보냄.
const pendingCrawls = new Map();

chrome.runtime.onMessage.addListener((request) => {
    if (request.action === 'CRAWL_RESULT' && request.requestId) {
        const resolve = pendingCrawls.get(request.requestId);
        if (resolve) {
            resolve(request.result || {});
            pendingCrawls.delete(request.requestId);
        }
    }
});

async function scanPageInBrowser(targetUrl, waitMs = 5000, myEpoch = stage2Epoch) {
    if (isCancelled || !isFindingEmails || myEpoch !== stage2Epoch) {
        return { cancelled: true };
    }
    const privCheck = await assertPrivacyTransportReady('STAGE2_CRAWL');
    if (!privCheck || !privCheck.ready) {
        const reason = (privCheck && privCheck.reason) || 'PRIVACY_GATE_NOT_READY';
        sendLog(`🚫 [PRIVACY_GATE_BLOCK] Blocked crawl of ${targetUrl}: ${reason}`);
        return { blockedByPrivacy: true, reason };
    }
    if (isCancelled || !isFindingEmails || myEpoch !== stage2Epoch) {
        return { cancelled: true };
    }

    // [v1.1.63] Standalone MV3 background-tab DOM extraction (strictly fail-closed, guaranteed tab cleanup)
    let tabId = null;
    try {
        const tab = await chrome.tabs.create({ url: targetUrl, active: false });
        if (!tab || !tab.id) return {};
        tabId = tab.id;
        activeStage2TabIds.add(tabId);

        // Wait for tab load completion or bounded timeout, aborting early on cancel
        await new Promise((resolve) => {
            let settled = false;
            const done = () => {
                if (settled) return;
                settled = true;
                try { chrome.tabs.onUpdated.removeListener(onUpd); } catch (_) {}
                clearInterval(cancelPoll);
                clearTimeout(loadTimer);
                resolve();
            };
            const onUpd = (updatedId, info) => {
                if (updatedId === tabId && info && info.status === 'complete') {
                    setTimeout(done, 250);
                }
            };
            const cancelPoll = setInterval(() => {
                if (isCancelled || !isFindingEmails || myEpoch !== stage2Epoch) done();
            }, 150);
            const loadTimer = setTimeout(done, Math.max(1500, Math.min(waitMs, 15000)));
            chrome.tabs.onUpdated.addListener(onUpd);
        });

        if (isCancelled || !isFindingEmails || myEpoch !== stage2Epoch) {
            return { cancelled: true };
        }

        const execRes = await chrome.scripting.executeScript({
            target: { tabId },
            func: () => {
                const emailSet = new Set();
                const socialSet = new Set();
                const contactSet = new Set();
                let phone = null;

                const emailRx = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
                const bodyText = (document.body && document.body.innerText) ? document.body.innerText : '';
                (bodyText.match(emailRx) || []).forEach(e => emailSet.add(e.trim().toLowerCase()));

                const links = Array.from(document.querySelectorAll('a[href]'));
                for (const a of links) {
                    const href = (a.getAttribute('href') || '').trim();
                    if (!href) continue;
                    if (href.toLowerCase().startsWith('mailto:')) {
                        const raw = href.slice(7).split('?')[0].trim().toLowerCase();
                        if (raw && emailRx.test(raw)) emailSet.add(raw);
                    } else if (href.toLowerCase().startsWith('tel:') && !phone) {
                        phone = href.slice(4).trim();
                    } else {
                        try {
                            const abs = new URL(href, window.location.href).href;
                            if (/facebook\.com|instagram\.com|linkedin\.com|twitter\.com|x\.com|youtube\.com|tiktok\.com/i.test(abs)) {
                                socialSet.add(abs);
                            } else if (abs.startsWith(window.location.origin) && /contact|about|impressum|support/i.test(abs)) {
                                if (abs !== window.location.href) contactSet.add(abs);
                            }
                        } catch (_) {}
                    }
                }
                return {
                    emails: Array.from(emailSet).join(', '),
                    phone,
                    address: null,
                    socials: Array.from(socialSet).slice(0, 10),
                    contactLinks: Array.from(contactSet).slice(0, 3)
                };
            }
        });
        return (execRes && execRes[0] && execRes[0].result) ? execRes[0].result : {};
    } catch (err) {
        console.warn('[BG-STAGE2] scanPageInBrowser error:', err && err.message);
        return {};
    } finally {
        if (tabId !== null) {
            activeStage2TabIds.delete(tabId);
            try { await chrome.tabs.remove(tabId); } catch (_) {}
        }
    }
}


// ─── STAGE 2: 수집 오케스트레이터 ────────────────────────────────────
async function startDeepSearch(hl = 'en', myEpoch = stage2Epoch) {
    if (isFindingEmails) {
        sendLog('⚠️ Discovery Engine already running. Ignoring start request.');
        return;
    }
    isFindingEmails = true;
    isCancelled = false;
    await chrome.storage.local.set({ emailCheckActive: true }).catch(() => {});

    sendLog('🚀 Discovery Engine Started.');

    // 최신 데이터를 Storage에서 로드 (Clear Data 후 stale 방지)
    const stored = await chrome.storage.local.get(['scrapedData']);
    if (stored.scrapedData && Array.isArray(stored.scrapedData) && stored.scrapedData.length >= scrapedData.length) {
        scrapedData = stored.scrapedData;
    }

    const leadsToProcess = scrapedData.filter(b =>
        b.status === 'captured' || b.email === 'Pending Stage 2' || !b.status
    );

    sendLog(`📋 Found ${leadsToProcess.length} leads to process.`);

    if (leadsToProcess.length === 0) {
        sendLog('📭 No leads to process. Stage 2 aborted.');
        isFindingEmails = false;
        await chrome.storage.local.set({ emailCheckActive: false }).catch(() => {});
        chrome.runtime.sendMessage({ action: 'emailCheckStatus', total: 0, current: 0, finished: true }).catch(() => {});
        return;
    }

    chrome.runtime.sendMessage({ action: 'emailCheckStatus', total: leadsToProcess.length, current: 0 }).catch(() => {});

    let processedCount = 0;
    let haltedByPrivacyReason = null;
    for (const lead of leadsToProcess) {
        if (isCancelled || !isFindingEmails || myEpoch !== stage2Epoch) {
            sendLog('🛑 Discovery cancelled by user.');
            break;
        }
        processedCount++;
        sendLog(`🔎 [${processedCount}/${leadsToProcess.length}] Processing: ${lead.name}`);

        try {
            let targetUrl = (lead.website && lead.website !== 'N/A') ? lead.website : null;

            if (!targetUrl || targetUrl.includes('google.com')) {
                sendLog(`⏭️ Skipping "${lead.name}" — no valid website URL on lead.`);
                lead.email = 'No Website';
                lead.status = 'complete';
                updateStorage();
                continue;
            }

            // ── STEP 2: 홈페이지 로드 → 콘택트 링크 수집 ──
            chrome.runtime.sendMessage({
                action: 'emailCheckStatus',
                total: leadsToProcess.length, current: processedCount,
                stage: 2, statusText: `Opening site: ${lead.name}`
            }).catch(() => {});
            sendLog(`🌐 [STEP 2] Loading homepage: ${targetUrl}`);

            const homeScan = await scanPageInBrowser(targetUrl, 4000, myEpoch);
            if (homeScan && homeScan.blockedByPrivacy) {
                haltedByPrivacyReason = homeScan.reason || 'PRIVACY_GATE_NOT_READY';
                break;
            }
            if (homeScan && homeScan.cancelled) break;

            const homeEmailCount = homeScan.emails ? homeScan.emails.split(',').filter(e => e.trim()).length : 0;
            sendLog(`📊 Homepage: Emails(${homeEmailCount}), ContactLinks(${(homeScan.contactLinks||[]).length}), Socials(${(homeScan.socials||[]).length})`);

            let finalEmails = homeScan.emails ? homeScan.emails.split(', ').filter(e => e) : [];
            let finalPhone = homeScan.phone || null;
            let finalAddress = homeScan.address || null;
            let finalSocials = [...(homeScan.socials || [])];

            // ── STEP 3: 콘택트 페이지 순차 방문 ──
            const contactLinks = [...new Set(homeScan.contactLinks || [])].slice(0, 3);
            if (contactLinks.length > 0) {
                sendLog(`📞 [STEP 3] Found ${contactLinks.length} contact page(s). Visiting...`);
                for (const contactUrl of contactLinks) {
                    if (isCancelled || !isFindingEmails || myEpoch !== stage2Epoch) break;
                    sendLog(`  → Scanning contact page: ${contactUrl}`);
                    chrome.runtime.sendMessage({
                        action: 'emailCheckStatus',
                        total: leadsToProcess.length, current: processedCount,
                        stage: 3, statusText: `Contact page: ${lead.name}`
                    }).catch(() => {});

                    const contactScan = await scanPageInBrowser(contactUrl, 3500, myEpoch);
                    if (contactScan && contactScan.blockedByPrivacy) {
                        haltedByPrivacyReason = contactScan.reason || 'PRIVACY_GATE_NOT_READY';
                        break;
                    }
                    if (contactScan && contactScan.cancelled) break;

                    if (contactScan.emails) {
                        const newEmails = contactScan.emails.split(', ').filter(e => e);
                        finalEmails = [...new Set([...finalEmails, ...newEmails])];
                    }
                    if (!finalPhone && contactScan.phone) finalPhone = contactScan.phone;
                    if (!finalAddress && contactScan.address) finalAddress = contactScan.address;
                    if (contactScan.socials && contactScan.socials.length > 0) {
                        finalSocials = [...new Set([...finalSocials, ...contactScan.socials])];
                    }
                    sendLog(`  📈 Contact results: Emails(${finalEmails.length}), Phone(${finalPhone?'✓':'✗'}), Address(${finalAddress?'✓':'✗'}), Socials(${finalSocials.length})`);
                }
            } else {
                sendLog(`ℹ️ [STEP 3] No contact page links found on homepage.`);
            }

            if (haltedByPrivacyReason || isCancelled || !isFindingEmails || myEpoch !== stage2Epoch) {
                break;
            }

            // ── STEP 4: 수집 결과를 lead에 저장 ──
            const uniqueEmails = [...new Set(finalEmails)].filter(e => e).join(', ');
            lead.email = uniqueEmails || 'Not Found';
            if (uniqueEmails) sendLog(`📧 Found Emails: ${uniqueEmails}`);

            if (finalPhone && (!lead.phone || lead.phone === 'N/A')) {
                lead.phone = finalPhone;
                sendLog(`📞 Found Phone: ${finalPhone}`);
            }
            if (finalAddress && (!lead.address || lead.address === 'N/A')) {
                lead.address = finalAddress;
                sendLog(`📍 Found Address: ${finalAddress}`);
            }
            if (finalSocials.length > 0) {
                const existingSocials = lead.social ? lead.social.split(', ') : [];
                lead.social = [...new Set([...existingSocials, ...finalSocials])].join(', ');
                sendLog(`🔗 Found Socials: ${lead.social}`);
            }

            lead.status = 'complete';
            updateStorage();
            chrome.runtime.sendMessage({
                action: 'emailCheckStatus',
                total: leadsToProcess.length, current: processedCount
            }).catch(() => {});
            sendLog(`✅ [DONE] ${lead.name} → Next lead...`);

        } catch (err) {
            sendLog(`⚠️ Error processing "${lead.name}": ${err.message}`);
        }

        // ── STEP 5: 다음 업체로 이동 ──
        await new Promise(r => setTimeout(r, 300));
    }

    if (myEpoch === stage2Epoch) {
        isFindingEmails = false;
        await chrome.storage.local.set({ emailCheckActive: false }).catch(() => {});
    }
    sendLog(haltedByPrivacyReason ? `🚫 Discovery halted fail-closed: ${haltedByPrivacyReason}` : '🏁 Discovery Engine Finished.');
    chrome.runtime.sendMessage({
        action: 'emailCheckStatus',
        total: leadsToProcess.length,
        current: processedCount,
        blockedByPrivacy: Boolean(haltedByPrivacyReason),
        reason: haltedByPrivacyReason || undefined,
        finished: true
    }).catch(() => {});
}


// ============================================================================
// [XPIDER PRIVACY GATEWAY & RESIDENTIAL IP RELAY ENGINE]
// Ported faithfully from XPIDER AutoForm Sender Pro (v7.1.0)
// Fail-Closed Network Privacy: Privacy Relay (127.0.0.1:18988/18989),
// Decodo Residential IP Relay Toggle & Real Traffic Balance,
// DigitalOcean Private Egress Wizard, Managed Proxy, External VPN Monitor,
// Physical Router Security Gate, WebRTC Leak Guard, Live Egress IP Monitor.
// ============================================================================

const GMAPS_EXT_BUILD_ID = 'V7.1.0-GMAPS-PRIVACY-RELAY-1.1.63';

function _getPrivacyGateway() {
  return (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance)
    ? PrivacyGateway.getInstance()
    : null;
}

async function pauseActiveDiscoveryForPrivacy(reason = 'PRIVACY_GATE_DEGRADED') {
  const wasActive = isScrapingActive || isFindingEmails;
  stage2Epoch++;
  isScrapingActive = false;
  isFindingEmails = false;
  isCancelled = true;
  isNetworkDegraded = true;
  _closeActiveStage2Tabs();
  await chrome.storage.local.set({ emailCheckActive: false }).catch(() => {});

  try {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (tabs && tabs[0] && tabs[0].id) {
        chrome.tabs.sendMessage(tabs[0].id, { action: 'stopCruiser' }).catch(() => {});
        chrome.tabs.sendMessage(tabs[0].id, { action: 'stop' }).catch(() => {});
      }
    });
  } catch (_) {}

  try {
    chrome.runtime.sendMessage({
      action: 'PRIVACY_WATCHDOG_DEGRADED',
      reason,
      wasActive
    }).catch(() => {});
  } catch (_) {}

  sendLog(`🛑 [PRIVACY_FAIL_CLOSED] Active discovery paused fail-closed: ${reason}`);
  return wasActive;
}

async function assertPhysicalGateReady(context = 'GENERAL') {
  const pg = _getPrivacyGateway();
  if (!pg) return { ready: true };
  await pg.init();

  if (!pg.config || !pg.config.physicalGateEnabled) {
    return { ready: true };
  }

  try {
    const res = await pg.queryPhysicalGateStatus();
    if (!res || !res.success || !res.status) {
      const blkReason = 'PHYSICAL_GATE_UNAVAILABLE';
      sendLog(`[PHYSICAL_GATE_BLOCK] context=${context} reason=${blkReason}`);
      return { ready: false, reason: blkReason };
    }

    const gate = res.status;
    if (!gate.enabled) return { ready: true };

    if (!gate.ready) {
      const blkReason = 'PHYSICAL_GATE_FAIL_CLOSED';
      const reasons = Array.isArray(gate.reasons) ? gate.reasons.join(', ') : 'GATE_NOT_READY';
      sendLog(`[PHYSICAL_GATE_BLOCK] context=${context} reason=${blkReason} details=${reasons}`);
      return { ready: false, reason: blkReason, reasons: gate.reasons };
    }

    return { ready: true, physicalGate: gate };
  } catch (err) {
    sendLog(`[PHYSICAL_GATE_BLOCK] context=${context} reason=PHYSICAL_GATE_EXCEPTION error=${err.message}`);
    return { ready: false, reason: 'PHYSICAL_GATE_EXCEPTION', error: err.message };
  }
}

async function assertPrivacyTransportReady(context = 'GENERAL') {
  const physCheck = await assertPhysicalGateReady(context);
  if (physCheck && !physCheck.ready) {
    return physCheck;
  }

  if (runScopedDirectPrivacy) {
    return { ready: true, mode: 'DIRECT', override: true };
  }

  const pg = _getPrivacyGateway();
  if (!pg) return { ready: true };
  await pg.init();

  if (!pg.config.enabled) {
    if (pg.config.failClosed) {
      const blkReason = 'PRIVACY_GATEWAY_DISABLED_WHILE_FAIL_CLOSED';
      sendLog(`[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`);
      return { ready: false, reason: blkReason };
    }
    return { ready: true, mode: 'DIRECT' };
  }

  if (!pg.config.failClosed && pg.config.transportMode === 'DIRECT') {
    return { ready: true, mode: 'DIRECT' };
  }

  if (typeof pg.verifyAuthoritativeEgressEnforcement === 'function') {
    const liveCheck = await pg.verifyAuthoritativeEgressEnforcement(context);
    if (!liveCheck.ready) {
      const blkReason = liveCheck.reason || pg.failureReason || 'PRIVACY_GATE_NOT_READY';
      sendLog(`[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`);
      return { ready: false, reason: blkReason };
    }
    return { ready: true, mode: liveCheck.mode };
  }

  if (!pg.isPrivacyGateReady()) {
    const blkReason = pg.failureReason || 'PRIVACY_GATE_NOT_READY';
    sendLog(`[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`);
    return { ready: false, reason: blkReason };
  }

  const egressCheck = await pg.checkEgressContinuity();
  if (egressCheck && !egressCheck.pass) {
    const blkReason = egressCheck.reason || 'EGRESS_CONTINUITY_FAILED';
    sendLog(`[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`);
    return { ready: false, reason: blkReason };
  }

  return { ready: true, mode: pg.config.transportMode };
}

// ─── Privacy Relay Watchdog (2s lifecycle probe + fail-closed freeze) ────────
let relayWatchdogInterval = null;
function startPrivacyRelayWatchdog() {
  if (relayWatchdogInterval) return;

  const runWatchdogProbe = async () => {
    try {
      const pg = _getPrivacyGateway();
      if (!pg) return;
      await pg.init();
      if (!pg.config.enabled || runScopedDirectPrivacy) return;
      if (pg.config.transportMode !== 'PRIVACY_RELAY') return;

      const res = await pg.probeRelayLifecycle(true);

      if (res.ok && res.lifecycleState === 'READY') {
        if (isNetworkDegraded) {
          isNetworkDegraded = false;
          chrome.runtime.sendMessage({ action: 'PRIVACY_WATCHDOG_RECOVERED' }).catch(() => {});
        }
      } else {
        if ((isScrapingActive || isFindingEmails) && !isNetworkDegraded && pg.config.failClosed !== false) {
          await pauseActiveDiscoveryForPrivacy(`WATCHDOG_RELAY_DEGRADED: ${res.reason || res.lifecycleState}`);
        }
      }
    } catch (e) {
      console.warn('[WATCHDOG_PROBE_ERROR]', e.message);
    }
  };

  relayWatchdogInterval = setInterval(runWatchdogProbe, 2000);
  runWatchdogProbe();
}

// ─── WebNavigation Proxy Error Fail-Closed Guard ─────────────────────────────
if (typeof chrome !== 'undefined' && chrome.webNavigation && chrome.webNavigation.onErrorOccurred) {
  chrome.webNavigation.onErrorOccurred.addListener(async (details) => {
    if (details.frameId === 0 && (isScrapingActive || isFindingEmails) && !runScopedDirectPrivacy) {
      const errStr = String(details.error || '');
      if (errStr.includes('ERR_PROXY_CONNECTION_FAILED') || errStr.includes('ERR_TUNNEL_CONNECTION_FAILED')) {
        await pauseActiveDiscoveryForPrivacy(`WEBNAV_PROXY_ERROR: ${errStr}`);
      }
    }
  });
}

// ─── Privacy Gateway & Residential IP Relay Message Handlers ─────────────────
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (!request || !request.action) return;

  switch (request.action) {
    case 'SET_RUN_SCOPED_DIRECT_PRIVACY': {
      runScopedDirectPrivacy = Boolean(request.enabled);
      chrome.storage.local.set({ xpider_run_scoped_direct_privacy: runScopedDirectPrivacy }).catch(() => {});
      sendResponse({ success: true, runScopedDirectPrivacy });
      return true;
    }

    case 'RUN_PRIVACY_PREFLIGHT': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          await pg.init();
          const preflight = await pg.runPreflight(request.options || {});
          sendResponse({ success: true, preflight });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'GET_PRIVACY_GATEWAY_STATE': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          await pg.init();
          if (request.reconcile && (!pg.lastPreflightResult || !pg.isPrivacyGateReady())) {
            try { await pg.runPreflight({ autoStart: false }); } catch (_) {}
          }
          const isGateReady = pg.isPrivacyGateReady();
          sendResponse({
            success: true,
            state: {
              isGateReady,
              mode: pg.config ? pg.config.transportMode : 'PRIVACY_RELAY',
              failureReason: pg.failureReason || (pg.lastPreflightResult ? pg.lastPreflightResult.failureReason : null),
              isGateActive: Boolean(pg.isGateActive),
              runScopedDirectPrivacy: Boolean(runScopedDirectPrivacy),
              lastPreflight: pg.lastPreflightResult,
              egressMonitor: pg.lastEgressMonitor || null
            }
          });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'CHECK_LIVE_EGRESS_IP': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          await pg.init();
          const egressMonitor = await pg.checkLiveEgressIp(Boolean(request.force));
          sendResponse({ success: true, egressMonitor });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'GET_PRIVACY_CONFIG': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          await pg.init();
          if (request.reconcile && (!pg.lastPreflightResult || !pg.isPrivacyGateReady())) {
            try { await pg.runPreflight({ autoStart: false }); } catch (_) {}
          }
          sendResponse({
            success: true,
            config: pg.config,
            isGateReady: pg.isPrivacyGateReady(),
            lastPreflight: pg.lastPreflightResult
          });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'SET_PRIVACY_CONFIG': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          await pg.init();
          const cfg = await pg.saveConfig(request.config || {});
          sendResponse({ success: true, config: cfg });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'TOGGLE_RESIDENTIAL_PROXY': {
      (async () => {
        let pausedActiveRun = false;
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          await pg.init();

          // Fail-closed route-change invariant: pause any active scraping/Stage 2 BEFORE changing routes; never auto-resume.
          if (isScrapingActive || isFindingEmails) {
            pausedActiveRun = await pauseActiveDiscoveryForPrivacy('RESIDENTIAL_PROXY_ROUTE_CHANGE');
          }

          const targetEnabled = Boolean(request.enabled);
          const toggleRes = await pg.toggleResidentialProxy(targetEnabled, {
            verifyNow: request.verifyNow !== false
          });
          if (!toggleRes || !toggleRes.success) {
            return sendResponse({
              success: false,
              pausedActiveCampaign: pausedActiveRun,
              rolledBack: Boolean(toggleRes && toggleRes.rolledBack),
              error: (toggleRes && (toggleRes.reason || toggleRes.error)) || 'RESIDENTIAL_TOGGLE_FAILED',
              status: (toggleRes && toggleRes.status) || null
            });
          }

          try {
            await chrome.storage.local.set({
              xpiderResidentialProxyEnabled: Boolean(toggleRes.residentialProxySelected),
              xpiderResidentialDisabledByOwner: Boolean(toggleRes.residentialDisabledByOwner)
            });
          } catch (_) {}

          const egressMonitor = await pg.checkLiveEgressIp(true).catch(() => null);
          const preflight = await pg.runPreflight().catch(() => null);
          sendResponse({
            success: true,
            pausedActiveCampaign: pausedActiveRun,
            residentialProxySelected: Boolean(toggleRes.residentialProxySelected),
            residentialDisabledByOwner: Boolean(toggleRes.residentialDisabledByOwner),
            credentialsPreserved: Boolean(toggleRes.credentialsPreserved),
            verification: toggleRes.verification || null,
            status: toggleRes.status || null,
            egressMonitor,
            preflight
          });
        } catch (e) {
          sendResponse({ success: false, pausedActiveCampaign: pausedActiveRun, error: e.message });
        }
      })();
      return true;
    }

    case 'GET_DECODO_USAGE': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          await pg.init();
          const res = await pg.getDecodoUsage({ refresh: Boolean(request.refresh), fetch: Boolean(request.fetch) });
          sendResponse(res || { success: false, error: 'EMPTY_RESPONSE' });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'SAVE_DECODO_API_KEY': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          await pg.init();
          // Never write API key to chrome.storage; forward strictly to loopback Companion DPAPI store
          const res = await pg.saveDecodoApiKey(request.apiKey);
          sendResponse(res || { success: false, error: 'SAVE_FAILED' });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'DELETE_DECODO_API_KEY': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          await pg.init();
          const res = await pg.deleteDecodoApiKey();
          sendResponse(res || { success: false, error: 'DELETE_FAILED' });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'RESTORE_PRIVACY_SETTINGS': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (pg) await pg.restoreOriginalSettings();
          sendResponse({ success: true });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'VERIFY_SYSTEM_VPN': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          await pg.init();
          await pg.saveConfig({ transportMode: 'SYSTEM_VPN', systemVpnConfirmed: true });
          const preflight = await pg.runPreflight({ transportMode: 'SYSTEM_VPN', systemVpnConfirmed: true });
          if (!preflight || preflight.ready !== true) {
            await pg.saveConfig({ systemVpnConfirmed: false });
            pg.config.systemVpnConfirmed = false;
            if (typeof pg.invalidateGateReadiness === 'function') {
              pg.invalidateGateReadiness('SYSTEM_VPN_PREFLIGHT_FAILED');
            } else {
              pg.isGateReady = false;
            }
            return sendResponse({
              success: false,
              preflight,
              error: (preflight && preflight.failureReason) || 'PREFLIGHT_VERIFICATION_FAILED'
            });
          }
          sendResponse({ success: true, preflight });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'REVOKE_SYSTEM_VPN': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          await pg.init();
          await pg.saveConfig({ transportMode: 'SYSTEM_VPN', systemVpnConfirmed: false });
          await pg.invalidateVpnConfirmation('OWNER_REVOKED');
          const preflight = await pg.runPreflight({ transportMode: 'SYSTEM_VPN', systemVpnConfirmed: false });
          sendResponse({ success: true, preflight });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'CHECK_EGRESS_CONTINUITY': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const continuity = await pg.checkEgressContinuity();
          sendResponse({ success: true, continuity });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'ROTATE_PRIVACY_RELAY': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.rotateRelayEgress(request.reason || 'MANUAL');
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'SELECT_PRIVACY_RELAY_EGRESS': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.selectRelayEgress(request.egressId);
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'SET_PRIVACY_RELAY_MODE': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.setRelayMode(request.rotationMode);
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'QUERY_PRIVACY_RELAY_STATUS': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable', failureReason: 'GATEWAY_UNAVAILABLE' });
          const res = await pg.queryRelayStatus();
          sendResponse({
            success: res.success,
            result: res,
            error: res.reason,
            failureReason: res.failureReason || res.reason
          });
        } catch (e) {
          sendResponse({ success: false, error: e.message, failureReason: 'EXCEPTION' });
        }
      })();
      return true;
    }

    case 'QUERY_PRIVACY_RELAY_DIAGNOSTICS': {
      (async () => {
        const report = {
          nativeHost: null,
          port18989Health: null,
          hasTokenInMemory: false,
          statusAuth: null,
          tokenDesync: false,
          failureReason: null
        };
        const pg = _getPrivacyGateway();
        if (pg) report.hasTokenInMemory = Boolean(pg.ephemeralRelayToken);

        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendNativeMessage) {
          try {
            const nativeDiag = await new Promise((resolve) => {
              chrome.runtime.sendNativeMessage('com.xpider.privacy_relay', { action: 'DIAGNOSTICS' }, (res) => {
                if (chrome.runtime.lastError) {
                  return resolve({ success: false, error: chrome.runtime.lastError.message });
                }
                resolve(res || { success: false, error: 'EMPTY_RESPONSE' });
              });
            });
            report.nativeHost = nativeDiag;
          } catch (err) {
            report.nativeHost = { success: false, error: err.message };
          }
        }

        try {
          const healthResp = await fetch('http://127.0.0.1:18989/health', { cache: 'no-store' });
          if (healthResp.ok) {
            report.port18989Health = { ok: true, status: healthResp.status, data: await healthResp.json() };
          } else {
            report.port18989Health = { ok: false, status: healthResp.status };
          }
        } catch (e) {
          report.port18989Health = { ok: false, error: e.message };
        }

        const tokenToProbe = (pg && pg.ephemeralRelayToken) || (report.nativeHost && report.nativeHost.controlToken);
        if (tokenToProbe) {
          try {
            const statusResp = await fetch('http://127.0.0.1:18989/status', {
              cache: 'no-store',
              headers: { Authorization: `Bearer ${tokenToProbe}` }
            });
            report.statusAuth = { ok: statusResp.ok, status: statusResp.status };
            if (statusResp.status === 401) {
              report.tokenDesync = true;
              report.failureReason = 'TOKEN_DESYNC_401';
            }
          } catch (err) {
            report.statusAuth = { ok: false, error: err.message };
          }
        } else if (report.port18989Health && report.port18989Health.ok) {
          report.failureReason = 'AUTH_TOKEN_MISSING';
        }
        sendResponse({ success: true, report });
      })();
      return true;
    }

    case 'QUERY_PHYSICAL_GATE': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.queryPhysicalGateStatus();
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'SET_PHYSICAL_GATE_ENABLED': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.setPhysicalGateEnabled(request.enabled);
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'VERIFY_PHYSICAL_GATE': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.verifyPhysicalGate();
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'PAIR_PHYSICAL_ROUTER': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.pairRouter(request.data || {});
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'GENERATE_PHYSICAL_ROUTER_KEY': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.generatePhysicalRouterKey(request.algorithm || 'ed25519');
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'GET_PHYSICAL_ROUTER_PUBLIC_KEY': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.getPhysicalRouterPublicKey();
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'ENROLL_PHYSICAL_EGRESS': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.enrollPhysicalEgress(request.data || {});
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'RESET_PHYSICAL_EGRESS_TRUST': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.resetPhysicalEgressTrust();
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'START_PRIVACY_RELAY_NATIVE': {
      (async () => {
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendNativeMessage) {
          try {
            chrome.runtime.sendNativeMessage('com.xpider.privacy_relay', { action: 'START' }, (response) => {
              if (chrome.runtime.lastError) {
                return sendResponse({ success: false, error: chrome.runtime.lastError.message, failureReason: 'NATIVE_HOST_NOT_REGISTERED' });
              }
              if (!response) {
                return sendResponse({ success: false, error: 'NO_RESPONSE_FROM_NATIVE_HOST', failureReason: 'NATIVE_HOST_EMPTY_RESPONSE' });
              }
              if (response.controlToken) {
                const pg = _getPrivacyGateway();
                if (pg) {
                  pg.ephemeralRelayToken = response.controlToken;
                }
              }
              if (response.success === false || response.isRunningNow === false) {
                return sendResponse({
                  success: false,
                  error: response.failureReason || (response.result && response.result.error) || 'START_FAILED',
                  failureReason: response.failureReason || 'START_FAILED',
                  response
                });
              }
              sendResponse({ success: true, response });
            });
            return;
          } catch (err) {
            return sendResponse({ success: false, error: err.message, failureReason: 'NATIVE_EXCEPTION' });
          }
        }
        sendResponse({ success: false, error: 'NATIVE_MESSAGING_UNSUPPORTED', failureReason: 'NATIVE_MESSAGING_UNSUPPORTED' });
      })();
      return true;
    }

    case 'ENSURE_ENFORCED_PRIVACY_FOR_START': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          await pg.init();
          const options = Object.assign({}, request.options || {});
          const res = await pg.ensureEnforcedPrivacyForStart(options);
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'GET_PRIVACY_RELAY_TOKEN_NATIVE': {
      (async () => {
        const pg = _getPrivacyGateway();
        if (pg) {
          const token = await pg.fetchRelayControlToken();
          sendResponse({ success: !!token, token });
        } else {
          sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
        }
      })();
      return true;
    }

    case 'GET_PRIVACY_RELAY_NODES': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.getRelayEgressNodes();
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'ADD_PRIVACY_RELAY_NODE': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.addRelayEgressNode(request.nodeData);
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'REMOVE_PRIVACY_RELAY_NODE': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.removeRelayEgressNode(request.nodeId);
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'VERIFY_PRIVATE_EGRESS_PLAN': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.verifyPrivateEgressPlan(request.payload || request.data || {});
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'PROVISION_PRIVATE_EGRESS': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.provisionPrivateEgress(request.payload || request.data || {});
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'GET_PROVISION_PROGRESS': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.getProvisionProgress();
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'DESTROY_PRIVATE_EGRESS': {
      (async () => {
        try {
          if (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings) {
            try { await new Promise(r => chrome.proxy.settings.clear({ scope: 'regular' }, r)); } catch (_) {}
          }
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.destroyPrivateEgress(request.payload || request.data || {});
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'REPAIR_EXISTING_PRIVATE_EGRESS':
    case 'REPAIR_PRIVATE_EGRESS': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.repairPrivateEgress(request.payload || request.data || {});
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'GET_EGRESS_TELEMETRY': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.getEgressTelemetry(Boolean(request.mock));
          sendResponse({ success: true, result: res });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'GET_RECOVERY_STATUS': {
      (async () => {
        try {
          const pg = _getPrivacyGateway();
          if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
          const res = await pg.getRecoveryStatus();
          sendResponse({ success: true, result: res, recovery: (res && (res.recovery || res)) || null });
        } catch (e) {
          sendResponse({ success: false, error: e.message });
        }
      })();
      return true;
    }

    case 'GET_COMPANION_BUILD_STATUS': {
      (async () => {
        try {
          const res = await fetch('http://127.0.0.1:18989/health', { cache: 'no-store' });
          if (res.ok) {
            const data = await res.json();
            sendResponse({
              success: true,
              companionBuildId: data.companionBuildId || null,
              companionImplementationHead: data.companionImplementationHead || null,
              extensionBuildId: GMAPS_EXT_BUILD_ID
            });
          } else {
            sendResponse({ success: false, error: `HTTP_${res.status}`, extensionBuildId: GMAPS_EXT_BUILD_ID });
          }
        } catch (e) {
          sendResponse({ success: false, error: e.message, extensionBuildId: GMAPS_EXT_BUILD_ID });
        }
      })();
      return true;
    }

    case 'CHECK_PRIVACY_TRANSPORT_READY':
    case 'ASSERT_PRIVACY_TRANSPORT_READY': {
      (async () => {
        try {
          const context = request.context || 'GMAPS_ACTION';
          const privCheck = await assertPrivacyTransportReady(context);
          if (!privCheck || privCheck.ready !== true) {
            const blkReason = (privCheck && privCheck.reason) || 'PRIVACY_GATE_NOT_READY';
            sendResponse({ ready: false, reason: blkReason });
            return;
          }
          sendResponse({ ready: true, reason: null, mode: privCheck.mode || null, override: Boolean(privCheck.override) });
        } catch (err) {
          sendResponse({ ready: false, reason: err.message });
        }
      })();
      return true;
    }

    case 'DOWNLOAD_PRIVACY_RELAY_REGISTRAR': {
      (async () => {
        try {
          const extId = (request.extensionId && /^[a-p]{32}$/.test(request.extensionId))
            ? request.extensionId
            : ((typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || 'cpfhndadffgodcbbckeanecgmcflelji');

          const psScript = [
            `$ErrorActionPreference = 'Stop'`,
            `$origin = 'chrome-extension://${extId}/'`,
            `Write-Host '============================================================' -ForegroundColor Cyan`,
            `Write-Host ' XPIDER GMaps Business Finder - Privacy Relay Origin Setup' -ForegroundColor Cyan`,
            `Write-Host " Extension ID: ${extId}" -ForegroundColor Cyan`,
            `Write-Host '============================================================' -ForegroundColor Cyan`,
            `$regPaths = @(`,
            `  'HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\com.xpider.privacy_relay',`,
            `  'HKCU:\\Software\\Microsoft\\Edge\\NativeMessagingHosts\\com.xpider.privacy_relay',`,
            `  'HKCU:\\Software\\Chromium\\NativeMessagingHosts\\com.xpider.privacy_relay',`,
            `  'HKCU:\\Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\com.xpider.privacy_relay',`,
            `  'HKCU:\\Software\\Vivaldi\\NativeMessagingHosts\\com.xpider.privacy_relay',`,
            `  'HKCU:\\Software\\Naver\\Naver Whale\\NativeMessagingHosts\\com.xpider.privacy_relay'`,
            `)`,
            `$manifestPaths = New-Object System.Collections.Generic.HashSet[string]`,
            `foreach ($rp in $regPaths) {`,
            `  if (Test-Path $rp) {`,
            `    $val = (Get-ItemProperty -Path $rp -ErrorAction SilentlyContinue).'(default)'`,
            `    if ($val -and (Test-Path $val)) { [void]$manifestPaths.Add($val) }`,
            `  }`,
            `}`,
            `$defaultManifest = Join-Path $env:LOCALAPPDATA 'XPIDER\\Sidecar\\native_host\\com.xpider.privacy_relay.json'`,
            `if (Test-Path $defaultManifest) { [void]$manifestPaths.Add($defaultManifest) }`,
            `if ($manifestPaths.Count -eq 0) {`,
            `  Write-Host '[ERROR] com.xpider.privacy_relay.json not found. Install/start XPIDER Companion first.' -ForegroundColor Red`,
            `  exit 1`,
            `}`,
            `$primary = $null`,
            `foreach ($mp in $manifestPaths) {`,
            `  if (-not $primary) { $primary = $mp }`,
            `  $json = Get-Content -Path $mp -Raw | ConvertFrom-Json`,
            `  $origins = @()`,
            `  if ($json.allowed_origins) { $origins = @($json.allowed_origins) }`,
            `  if ($origins -contains $origin) {`,
            `    Write-Host "[OK] Already registered in: $mp" -ForegroundColor Green`,
            `  } else {`,
            `    $origins += $origin`,
            `    $json.allowed_origins = $origins`,
            `    [System.IO.File]::WriteAllText($mp, ($json | ConvertTo-Json -Depth 5), [System.Text.UTF8Encoding]::new($false))`,
            `    Write-Host "[ADDED] Registered $origin into: $mp" -ForegroundColor Green`,
            `  }`,
            `}`,
            `foreach ($rp in $regPaths) {`,
            `  if (!(Test-Path $rp)) { New-Item -Path $rp -Force | Out-Null }`,
            `  Set-ItemProperty -Path $rp -Name '(default)' -Value $primary`,
            `}`,
            `Write-Host '[DONE] Registered across Chrome / Edge / Chromium / Brave / Vivaldi / Whale.' -ForegroundColor Green`,
            `Write-Host 'Now click [Run Privacy Preflight] in GMaps Business Finder.' -ForegroundColor Cyan`
          ].join('\r\n');

          let utf16Bin = '';
          for (let i = 0; i < psScript.length; i++) {
            const c = psScript.charCodeAt(i);
            utf16Bin += String.fromCharCode(c & 0xff, (c >> 8) & 0xff);
          }
          const encodedPs = btoa(utf16Bin);
          const oneLinePsCmd = `powershell -NoProfile -ExecutionPolicy Bypass -EncodedCommand ${encodedPs}`;
          const batContent = [
            '@echo off',
            'title XPIDER GMaps Privacy Relay Origin Setup',
            oneLinePsCmd,
            'echo.',
            'pause'
          ].join('\r\n') + '\r\n';

          if (request.mode === 'copy_only') {
            return sendResponse({ success: true, extensionId: extId, oneLinePsCmd, batContent });
          }

          const filename = 'XPIDER_GMaps_Register_Privacy_Relay.bat';
          _pendingRegistrarDownloadTs = Date.now();
          sendResponse({
            success: true,
            filename,
            extensionId: extId,
            batContent,
            oneLinePsCmd
          });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    default:
      return;
  }
});

// ─── Enforce exact .bat filename & auto-show in Explorer on completion ────────
let _pendingRegistrarDownloadTs = 0;
let _activeRegistrarDownloadId = null;
if (typeof chrome !== 'undefined' && chrome.downloads && chrome.downloads.onDeterminingFilename) {
  chrome.downloads.onDeterminingFilename.addListener((downloadItem, suggest) => {
    const recentTrigger = (Date.now() - _pendingRegistrarDownloadTs) < 15000;
    const isExtBlob = downloadItem.url && downloadItem.url.startsWith('blob:chrome-extension://');
    const isNamedRegistrar =
      (downloadItem.url && downloadItem.url.includes('XPIDER_GMaps_Register_Privacy_Relay')) ||
      (downloadItem.filename && downloadItem.filename.includes('XPIDER_GMaps_Register_Privacy_Relay'));
    if (isNamedRegistrar || (recentTrigger && isExtBlob)) {
      _activeRegistrarDownloadId = downloadItem.id;
      _pendingRegistrarDownloadTs = 0;
      suggest({ filename: 'XPIDER_GMaps_Register_Privacy_Relay.bat', conflictAction: 'overwrite' });
    }
  });
}
if (typeof chrome !== 'undefined' && chrome.downloads && chrome.downloads.onChanged) {
  chrome.downloads.onChanged.addListener((delta) => {
    if (delta && delta.id === _activeRegistrarDownloadId && delta.state && delta.state.current === 'complete') {
      const doneId = _activeRegistrarDownloadId;
      _activeRegistrarDownloadId = null;
      try { if (chrome.downloads.show) chrome.downloads.show(doneId); } catch (_) {}
    }
  });
}

// ─── Boot Auto-Recovery & Watchdog Startup ───────────────────────────────────
(async function _initPrivacyGatewayOnBoot() {
  try {
    const pg = _getPrivacyGateway();
    if (!pg) return;
    await pg.init();
    if (pg.config && pg.config.enabled && pg.config.transportMode === 'PRIVACY_RELAY') {
      console.log('[PRIVACY_GATE] Boot auto-recovery: ensuring Privacy Relay companion active...');
      pg.ensureRelayActive(true).catch(e => console.warn('[PRIVACY_GATE] Boot relay recovery non-fatal:', e.message));
    }
  } catch (err) {
    console.warn('[PRIVACY_GATE] Boot init non-fatal error:', err.message);
  }
  try { startPrivacyRelayWatchdog(); } catch (_) {}
})();
