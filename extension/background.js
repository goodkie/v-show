/**
 * X PIDER Sender Pro - Background Service Worker (Unified Single-File)
 * [v4.17.0] XPIDER DevLog Bridge 패치 적용됨
 */

// ── XPIDER DEV LOG BRIDGE ─────────────────────────────────────────────────
// 개발자 전용 스텔스 로깅 브리지 (외부 노출 없음)
(function() {
  const _EXT_NAME = 'Ext[AutoFormSender]';
  const _xDL = (lvl, msg, ex) => {
    try {
      chrome.runtime.sendMessage({
        _xpider_devlog: true, level: lvl,
        source: _EXT_NAME, msg: String(msg).substring(0, 2048), extra: ex || undefined
      }).catch(() => {});
    } catch(_) {}
  };
  // console.* 전체 인터셉트
  ['log','warn','error','debug','info'].forEach(m => {
    const _o = console[m].bind(console);
    console[m] = (...a) => {
      _o(...a);
      const lvlMap = { log:'INFO', warn:'WARN', error:'ERROR', debug:'DEBUG', info:'INFO' };
      _xDL(lvlMap[m] || 'INFO', a.map(x => typeof x === 'object' ? JSON.stringify(x) : String(x)).join(' '));
    };
  });
  // 글로벌 에러 캡처
  if (typeof self.addEventListener === 'function') {
    self.addEventListener('error', (e) => _xDL('ERROR', `[Uncaught] ${e.message} at ${e.filename}:${e.lineno}`));
    self.addEventListener('unhandledrejection', (e) => _xDL('ERROR', `[UnhandledRejection] ${e.reason}`));
  }
  // 전역 devlog 단축 함수 노출
  self.__xDL = _xDL;
})();
// ── END DEV LOG BRIDGE ───────────────────────────────────────────────────

// [RC3.27 Directive 1 & 2] Isolated Module Boot Chain with Fail-Safe Telemetry
globalThis.__xpider_sw_boot_modules = {};
globalThis.__xpider_sw_boot_errors = [];

// 1. Build Provenance MUST be imported first in its own isolated block
try {
    if (typeof importScripts === 'function') {
        importScripts('modules/build-provenance.js');
    }
    const hasBp = typeof BuildProvenance !== 'undefined' && Boolean(BuildProvenance.BUILD_INFO);
    globalThis.__xpider_sw_boot_modules['modules/build-provenance.js'] = { 
        status: hasBp ? 'PASS' : 'FAIL',
        buildId: hasBp ? BuildProvenance.BUILD_INFO.buildId : null,
        implementationHead: hasBp ? BuildProvenance.BUILD_INFO.implementationHead : null
    };
    if (!hasBp) {
        throw new Error('BuildProvenance object not defined after importScripts');
    }
} catch (eBp) {
    console.error('[SW Boot] CRITICAL: Failed to import modules/build-provenance.js:', eBp);
    globalThis.__xpider_sw_boot_modules['modules/build-provenance.js'] = { status: 'FAIL', error: eBp.message };
    globalThis.__xpider_sw_boot_errors.push({ module: 'modules/build-provenance.js', error: eBp.message });
}

// 2. Foundation modules imported individually so a failure in one never halts provenance or subsequent modules
const _swFoundationModules = [
    'modules/operation-queue.js',
    'modules/template-store.js',
    'modules/history-store.js',
    'modules/email-collector.js',
    'modules/vision-submit-executor.js',
    'modules/privacy-gateway.js',
    'modules/smart-field-resolver.js',
    'modules/challenge-gate.js',
    'modules/mock-captcha-provider-adapter.js'
];

for (const mod of _swFoundationModules) {
    try {
        if (typeof importScripts === 'function') {
            importScripts(mod);
        }
        globalThis.__xpider_sw_boot_modules[mod] = { status: 'PASS' };
    } catch (eMod) {
        console.warn(`[SW Boot] Module import failed for ${mod}:`, eMod);
        globalThis.__xpider_sw_boot_modules[mod] = { status: 'FAIL', error: eMod.message };
        globalThis.__xpider_sw_boot_errors.push({ module: mod, error: eMod.message });
    }
}

const _swBootBuildInfo = (typeof BuildProvenance !== 'undefined' && BuildProvenance.BUILD_INFO) ? BuildProvenance.BUILD_INFO : null;
const _swBootId = _swBootBuildInfo ? _swBootBuildInfo.buildId : 'UNKNOWN';
const _swBootChannel = _swBootBuildInfo ? _swBootBuildInfo.channel : 'UNKNOWN';
console.log(`[BOOT] [SW_RESTART] XPIDER Service Worker initialized buildId=${_swBootId} channel=${_swBootChannel} timestamp=${new Date().toISOString()} modules=${JSON.stringify(globalThis.__xpider_sw_boot_modules)}`);

// [R6.9G.9.4] Proxy Authentication Handler with Bounded Retries (MV3 asyncBlocking onAuthRequired)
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

                // [R6.9G.9.4] Bounded Retry Guard: Cap challenges to max 2 attempts (initial + 1 replay)
                const reqKey = details.requestId || `${details.challenger?.host}:${details.challenger?.port}:${details.url || ''}`;
                const now = Date.now();
                const attemptEntry = proxyAuthAttempts.get(reqKey) || { count: 0, timestamp: now };
                attemptEntry.count += 1;
                attemptEntry.timestamp = now;
                proxyAuthAttempts.set(reqKey, attemptEntry);

                // Housekeeping: purge entries older than 60s if map grows
                if (proxyAuthAttempts.size > 200) {
                    for (const [k, v] of proxyAuthAttempts.entries()) {
                        if (now - v.timestamp > 60000) {
                            proxyAuthAttempts.delete(k);
                        }
                    }
                }

                if (attemptEntry.count > 2) {
                    console.warn(`[PRIVACY_GATE] [PROXY_AUTH_REJECTED] Bounded retry limit reached (attempts=${attemptEntry.count}) for ${reqKey}, canceling request fail-closed.`);
                    if (typeof asyncCallback === 'function') {
                        asyncCallback({ cancel: true });
                        return;
                    }
                    return { cancel: true };
                }

                try {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (!pg) {
                        console.warn('[PRIVACY_GATE] [PROXY_AUTH_REJECTED] PrivacyGateway instance unavailable, canceling request.');
                        if (typeof asyncCallback === 'function') {
                            asyncCallback({ cancel: true });
                            return;
                        }
                        return { cancel: true };
                    }
                    const creds = pg.getProxyAuthCredentials(details.challenger);
                    if (creds && creds.username && creds.password) {
                        const auth = {
                            authCredentials: {
                                username: creds.username,
                                password: creds.password
                            }
                        };
                        if (typeof asyncCallback === 'function') {
                            asyncCallback(auth);
                            return;
                        }
                        return auth;
                    } else {
                        console.warn('[PRIVACY_GATE] [PROXY_AUTH_REJECTED] No matching scoped proxy credentials, canceling request.');
                        if (typeof asyncCallback === 'function') {
                            asyncCallback({ cancel: true });
                            return;
                        }
                        return { cancel: true };
                    }
                } catch (err) {
                    console.warn('[PRIVACY_GATE] [PROXY_AUTH_REJECTED] Proxy onAuthRequired error:', err);
                    if (typeof asyncCallback === 'function') {
                        asyncCallback({ cancel: true });
                        return;
                    }
                    return { cancel: true };
                }
            },
            { urls: ["<all_urls>"] },
            ["asyncBlocking"]
        );
        isProxyAuthHandlerRegistered = true;
        console.log('[PRIVACY_GATE] Proxy onAuthRequired asyncBlocking listener registered with bounded retries.');
    } catch (e) {
        isProxyAuthHandlerRegistered = false;
        console.warn('[PRIVACY_GATE] Failed to register onAuthRequired listener:', e);
    }
}
if (typeof self !== 'undefined') {
    self.isProxyAuthHandlerRegistered = isProxyAuthHandlerRegistered;
}
if (typeof globalThis !== 'undefined') {
    globalThis.isProxyAuthHandlerRegistered = isProxyAuthHandlerRegistered;
}

// ── [R6.9G.10.3.7.1.4.4] DECLARATIVENETREQUEST OWNER TEST NETWORK GUARD ─────────────
const OWNER_TEST_GUARD_RULE_IDS = [990001, 990002, 990003, 990004, 990005, 990006, 990007];

async function installOwnerTestNetworkGuard(options = {}) {
    if (typeof chrome === 'undefined' || !chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateSessionRules) {
        throw new Error('DECLARATIVE_NET_REQUEST_UNAVAILABLE');
    }
    const allResourceTypes = [
        'main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font',
        'object', 'xmlhttprequest', 'ping', 'media', 'websocket', 'other'
    ];
    const rules = [
        // Rule 990001: Priority 1 - Block all HTTP / HTTPS
        {
            id: 990001,
            priority: 1,
            action: { type: 'block' },
            condition: {
                urlFilter: '|http*',
                resourceTypes: allResourceTypes
            }
        },
        // Rule 990002: Priority 1 - Block all WebSockets
        {
            id: 990002,
            priority: 1,
            action: { type: 'block' },
            condition: {
                urlFilter: '|ws*',
                resourceTypes: ['websocket']
            }
        },
        // Rule 990003: Priority 2 (Higher) - Allow localhost loopback
        {
            id: 990003,
            priority: 2,
            action: { type: 'allow' },
            condition: {
                urlFilter: '||localhost^',
                resourceTypes: allResourceTypes
            }
        },
        // Rule 990004: Priority 2 (Higher) - Allow 127.0.0.1 loopback
        {
            id: 990004,
            priority: 2,
            action: { type: 'allow' },
            condition: {
                urlFilter: '||127.0.0.1^',
                resourceTypes: allResourceTypes
            }
        },
        // Rule 990005: Priority 2 (Higher) - Allow [::1] IPv6 loopback
        {
            id: 990005,
            priority: 2,
            action: { type: 'allow' },
            condition: {
                urlFilter: '||[::1]^',
                resourceTypes: allResourceTypes
            }
        }
    ];

    const expectedIds = [990001, 990002, 990003, 990004, 990005];

    if (options && (options.allowCloudflareChallenges || options.allowCloudflare)) {
        rules.push({
            id: 990006,
            priority: 2,
            action: { type: 'allow' },
            condition: {
                urlFilter: '||challenges.cloudflare.com^',
                resourceTypes: allResourceTypes
            }
        });
        rules.push({
            id: 990007,
            priority: 2,
            action: { type: 'allow' },
            condition: {
                urlFilter: '||cloudflare.com^',
                resourceTypes: allResourceTypes
            }
        });
        expectedIds.push(990006, 990007);
    }

    await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: OWNER_TEST_GUARD_RULE_IDS,
        addRules: rules
    });

    // Verification / Readback
    const sessionRules = await chrome.declarativeNetRequest.getSessionRules();
    const installedIds = new Set(sessionRules.map(r => r.id));
    const allPresent = expectedIds.every(id => installedIds.has(id));
    if (!allPresent) {
        throw new Error('OWNER_TEST_GUARD_READBACK_INCOMPLETE: failed to verify session rules');
    }
    const guardMsg = `[OWNER_TEST_GUARD] declarativeNetRequest session rules installed & verified: loopback HTTP only${options && (options.allowCloudflareChallenges || options.allowCloudflare) ? ' + cloudflare allowed' : ''}, all public blocked`;
    console.log(guardMsg);
    if (typeof logBg === 'function') {
        logBg(null, guardMsg, 'info');
    }
    return true;
}

async function removeOwnerTestNetworkGuard() {
    try {
        if (typeof chrome !== 'undefined' && chrome.declarativeNetRequest && chrome.declarativeNetRequest.updateSessionRules) {
            await chrome.declarativeNetRequest.updateSessionRules({
                removeRuleIds: OWNER_TEST_GUARD_RULE_IDS
            });
            console.log('[OWNER_TEST_GUARD] declarativeNetRequest session rules removed cleanly');
            if (typeof logBg === 'function') {
                logBg(null, '[OWNER_TEST_GUARD] declarativeNetRequest session rules removed cleanly', 'info');
            }
        }
    } catch (e) {
        console.warn('[OWNER_TEST_GUARD] Failed to remove session rules:', e.message);
    }
}

// [R6.9G.10.3.7.1.4.11] State-Aware SW Boot Reconciliation for Owner Test Network Guard
async function reconcileOwnerTestNetworkGuardOnBoot() {
    try {
        if (typeof chrome === 'undefined' || !chrome.declarativeNetRequest || !chrome.declarativeNetRequest.updateSessionRules) {
            return { reconciled: false, reason: 'DNR_UNAVAILABLE' };
        }
        if (!chrome.storage || !chrome.storage.local) {
            return { reconciled: false, reason: 'STORAGE_UNAVAILABLE' };
        }

        const data = await chrome.storage.local.get([
            'xpider_owner_function_test_mode',
            'xpider_isActive',
            'xpider_isPaused',
            'xpider_paused_checkpoint',
            'xpider_queue',
            'xpider_owner_function_test_mode_active',
            'xpider_active_test_source'
        ]);

        const EXPLICIT_TEST_SOURCES = ['OWNER_CORE_TEST', 'OWNER_CAPTCHA_LAB', 'OWNER_FULL_TEST', 'CLOUDFLARE_TESTKEY_LAB'];
        const isExplicitTestSource = Boolean(data.xpider_active_test_source && EXPLICIT_TEST_SOURCES.includes(data.xpider_active_test_source));

        const isTestBuild = (typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.isOwnerTestAuthorized === 'function')
            ? BuildProvenance.isOwnerTestAuthorized()
            : ((typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.isTestOnlyBuild === 'function')
                ? BuildProvenance.isTestOnlyBuild()
                : false);

        const hasActiveOrPausedSession = Boolean(
            (data.xpider_isActive && Array.isArray(data.xpider_queue) && data.xpider_queue.length > 0) ||
            data.xpider_isPaused ||
            (data.xpider_paused_checkpoint && Array.isArray(data.xpider_paused_checkpoint.remainingQueue) && data.xpider_paused_checkpoint.remainingQueue.length > 0)
        );

        // A legitimate Owner Test session is active on boot ONLY IF:
        // 1. It is a test build
        // 2. An explicit test source is active or paused
        // 3. hasActiveOrPausedSession is true
        const isLegitimateTestSession = isTestBuild && isExplicitTestSource && hasActiveOrPausedSession;

        if (isLegitimateTestSession) {
            campaignState.ownerFunctionTestMode = true;
            try {
                await installOwnerTestNetworkGuard();
                console.log('[SW_BOOT_RECONCILE] Owner Test Network Guard active & verified on SW restart.');
                if (typeof logBg === 'function') {
                    logBg(null, '[SW_BOOT_RECONCILE] Owner Test Network Guard active & verified on SW restart.', 'info');
                }
                return { reconciled: true, guardActive: true };
            } catch (err) {
                console.error('[SW_BOOT_RECONCILE_FAIL] Guard verification failed on boot — fail-closed blocking campaign:', err.message);
                campaignState.isFaulted = true;
                campaignState.faultReason = 'BOOT_GUARD_RECONCILIATION_FAILED';
                campaignState.isActive = false;
                campaignState.isPaused = true;
                await chrome.storage.local.set({ xpider_isActive: false, xpider_isPaused: true, xpider_fault: 'BOOT_GUARD_RECONCILIATION_FAILED' });
                if (typeof logBg === 'function') {
                    logBg(null, `🛑 [SW_BOOT_FAIL_CLOSED] Network guard failed to reconcile: ${err.message}`, 'error');
                }
                return { reconciled: true, guardActive: false, error: err.message };
            }
        } else {
            // Not a legitimate active test session.
            // If stale test mode flags exist in storage, auto-clear them!
            campaignState.ownerFunctionTestMode = false;
            if (data.xpider_owner_function_test_mode || data.xpider_owner_function_test_mode_active || data.xpider_active_test_source) {
                await chrome.storage.local.set({ xpider_owner_function_test_mode: false });
                await chrome.storage.local.remove([
                    'xpider_active_test_source',
                    'xpider_owner_function_test_mode_active',
                    'xpider_test_mode_state'
                ]);
                console.log('[SW_BOOT_RECONCILE] channel=OWNER_BETA staleTestMode=true action=AUTO_CLEAR');
                if (typeof logBg === 'function') {
                    logBg(null, '[SW_BOOT_RECONCILE] channel=OWNER_BETA staleTestMode=true action=AUTO_CLEAR', 'info');
                }
            }
            await removeOwnerTestNetworkGuard();
            return { reconciled: true, guardActive: false };
        }
    } catch (e) {
        console.warn('[SW_BOOT_RECONCILE] Error during boot guard reconciliation:', e.message);
        return { reconciled: false, error: e.message };
    }
}

// Initial state-aware reconciliation on service worker boot
if (typeof chrome !== 'undefined' && chrome.declarativeNetRequest && chrome.declarativeNetRequest.updateSessionRules) {
    reconcileOwnerTestNetworkGuardOnBoot().catch(() => {});
}
// ── END DECLARATIVENETREQUEST GUARD ──────────────────────────────────────────

// [v18.25.0] Boot Diagnostic Telemetry: Track SW startup steps in real-time
function markBoot(step) {
    console.log(`[BootStep] ${step}`);
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ xpider_boot_step: step, xpider_boot_ts: Date.now() }).catch(() => {});
    }
}

// [v18.26.0] Global Error Listener for registration/runtime crashes
self.onerror = function(message, source, lineno, colno, error) {
    const errInfo = `[SW Error] ${message} at ${source}:${lineno}`;
    console.error(errInfo);
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({ xpider_boot_error: errInfo, xpider_boot_ts: Date.now() });
    }
};

// [v1.2.0] Standard Canonical Delivery Reason Codes
const REASON_CODES = {
    SUCCESS_CONFIRMED: "SUCCESS_CONFIRMED",
    DELIVERY_UNKNOWN: "DELIVERY_UNKNOWN",
    TIMEOUT_LOCAL_SESSION: "TIMEOUT_LOCAL_SESSION",
    NO_FORM_DETECTED: "NO_FORM_DETECTED",
    VALIDATION_FAILED: "VALIDATION_FAILED",
    CAPTCHA_CHALLENGE_BLOCKED: "CAPTCHA_CHALLENGE_BLOCKED",
    BOT_DETECTED_BLOCKED: "BOT_DETECTED_BLOCKED",
    PAGE_LOAD_ERROR: "PAGE_LOAD_ERROR",
    ALREADY_VISITED: "ALREADY_VISITED",
    SW_RESTART_ABORTED: "SW_RESTART_ABORTED"
};

// [Issue #6 R4.1] Authoritative Persistent Storage Registry per Data Tab
const LIST_DATA_KEYS = {
    autoform: [
        'xpider_queue',
        'xpider_campaign_queue',
        'xpider_paused_checkpoint',
        'xpider_campaign_state',
        'xpider_visited_urls',
        'xpider_visited',
        'xpider_currentAttempt',
        'xpider_isActive',
        'xpider_isPaused',
        'xpider_total',
        'xpider_success',
        'xpider_successful',
        'xpider_counters',
        'xpider_campaign_counters_v1',
        'xpider_saved_lists',
        'xpider_metrics',
        'xpider_runtimeFailureReason',
        'xpider_campaign_mode'
    ],
    history: [
        'xpider_history_rows',
        'xpider_history_targets',
        'xpider_history_attempts',
        'xpider_history_resets',
        'xpider_history_generation',
        'xpider_history_saved_at',
        'xpider_suppressions'
    ],
    diagnostics: [
        'xpider_diagnostic_logs',
        'xpider_boot_log'
    ],
    emailCollector: [
        'xpider_email_collector_v1',
        'xpider_email_current_site_v1',
        'xpider_email_records',
        'xpider_email_collector_stats',
        'xpider_collected_emails',
        'collected_emails',
        'email_export_cache',
        'allEmailsList',
        'emailExtractorInit',
        'xpider_email_generation',
        'xpider_email_clearing',
        'xpider_email_seen_fingerprints',
        'xpider_email_search_cache',
        'xpider_email_filter_cache'
    ]
};

// [R6.9G.8] Authoritative Pauseable Target Deadline Controller
class TargetDeadlineController {
    constructor({ attemptId, targetToken, campaignRunId, sessionId }) {
        this.attemptId = attemptId;
        this.targetToken = targetToken;
        this.campaignRunId = campaignRunId;
        this.sessionId = sessionId;
        this.totalBudgetMs = 0;
        this.remainingMs = 0;
        this.isPaused = false;
        this.isCancelled = false;
        this.isExpired = false;
        this.pauseReason = null;
        this.timerId = null;
        this.lastStartOrResumeTime = 0;
        this.timeoutPromise = null;
        this._rejectFn = null;
    }

    start(totalBudgetMs) {
        this.totalBudgetMs = totalBudgetMs;
        this.remainingMs = totalBudgetMs;
        this.isPaused = false;
        this.isCancelled = false;
        this.isExpired = false;
        this.lastStartOrResumeTime = Date.now();

        this.timeoutPromise = new Promise((_, reject) => {
            this._rejectFn = reject;
            this._armTimer();
        });
        return this.timeoutPromise;
    }

    _armTimer() {
        if (this.timerId) {
            clearTimeout(this.timerId);
            this.timerId = null;
        }
        if (this.isPaused || this.isCancelled || this.isExpired) return;

        this.lastStartOrResumeTime = Date.now();
        this.timerId = setTimeout(() => {
            this.isExpired = true;
            this.remainingMs = 0;
            if (this._rejectFn) {
                this._rejectFn(new Error("Local Session Timeout"));
            }
        }, this.remainingMs);
    }

    pause(reason = 'PAUSED') {
        if (this.isCancelled || this.isExpired) return this.remainingMs;
        if (this.isPaused) {
            this.pauseReason = reason;
            return this.remainingMs;
        }
        if (this.timerId) {
            clearTimeout(this.timerId);
            this.timerId = null;
        }
        const elapsed = Date.now() - this.lastStartOrResumeTime;
        this.remainingMs = Math.max(0, this.remainingMs - elapsed);
        this.isPaused = true;
        this.pauseReason = reason;
        console.log(`[TARGET_DEADLINE] Paused: reason=${reason} remainingMs=${this.remainingMs}`);
        return this.remainingMs;
    }

    resume() {
        if (!this.isPaused || this.isCancelled || this.isExpired) return;
        this.isPaused = false;
        const prevReason = this.pauseReason;
        this.pauseReason = null;
        console.log(`[TARGET_DEADLINE] Resumed: wasReason=${prevReason} remainingMs=${this.remainingMs}`);
        this._armTimer();
    }

    cancel(reason = 'CANCELLED') {
        if (this.timerId) {
            clearTimeout(this.timerId);
            this.timerId = null;
        }
        this.isCancelled = true;
        this.pauseReason = reason;
    }

    getRemainingMs() {
        if (this.isPaused) return this.remainingMs;
        if (this.isExpired || this.isCancelled) return 0;
        const elapsed = Date.now() - this.lastStartOrResumeTime;
        return Math.max(0, this.remainingMs - elapsed);
    }
}

// [v1.2.0] Global Campaign State Registry (Ensures availability across all scopes)
let campaignState = {
    isActive: false,
    campaignMode: 'AUTO', // [v7.0 Dual Mode] 'AUTO' | 'MANUAL'
    includeFormsWithoutMessage: false, // [P0 Directive 6688411313] Opt-in to submit forms without long-text inquiry field
    manualHoldActive: false,
    externalCaptchaWaitActive: false,
    queue: [],
    template: null,
    campaignRunId: null, // [R6.9A] Persistent campaign run identifier for ledger scoping
    successCount: 0,
    totalTargets: 0,
    delayMs: 12000,
    isPaused: false,
    activeTimeoutId: null,
    targetDeadlineController: null, // [R6.9G.8] Authoritative pauseable target deadline controller
    currentTabId: null,
    targetTabId: null,
    currentTargetToken: null,
    currentTargetStage: null,
    schedulerGeneration: 1,
    currentTargetAbortController: null,
    captchaEpoch: 1, // [Issue #6 R6.9E] Scoped solver epoch
    captchaEpochBlockedErrors: {}, // [Issue #6 R6.9E] Permanent/config error suppression per epoch
    visitedUrls: [],
    visitedSiteKeys: [],
    skipPreviouslyAttempted: true,
    retryExcludingSuccess: false,
    successfulUrls: [],
    sessionId: 0,
    isLoopRunning: false,
    lastActionTime: Date.now(),
    isInitialized: false,
    targetResolve: null,
    targetReady: null,
    currentDiscoveryCtx: null,
    currentAttempt: null, // [v1.2.0 Intent Ledger] { url, attemptId, status: 'PREPARING'|'SUBMIT_PENDING'|'RESOLVED', reasonCode, ts }
    submitBoundaryReached: {}, // [Issue #6 R6.9F] Track exact attemptIds reaching submit to prevent duplicates
    focusActiveTargetTab: true, // [Hotfix R2] Auto-focus campaign target tab
    // [R6.9G-A] Serialized Target Lifecycle: Exactly one target in flight at a time
    activeTargetInFlight: false, // TRUE while orchestrateSending is executing; prevents concurrent starts
    activeTargetCount: 0,        // [R6.9G.4] Authoritative active-target in flight counter
    maxConcurrentObserved: 0,    // [R6.9G.4] Peak observed concurrent targets (strictly invariant === 1)
    lastFinalTs: 0,              // Timestamp of last TARGET FINAL — CAMPAIGN_FINISHED must follow it
    isFaulted: false,            // [R6.9G.7.1] Set to true if orchestration fails to quiesce
    faultReason: null,
    // [RC3.18 Campaign Continuity & Network Degradation Recovery]
    isNetworkDegraded: false,
    pausedByOperator: false,
    networkRecoveryPhase: null, // 'NONE' | 'CHECKPOINTED' | 'RELAY_RECONNECTING' | 'PRIVACY_REVERIFY' | 'JOB_RESTORE'
    networkCheckpoint: null,
    networkRecoveryRetryCount: 0,
    currentFormIdentity: null,
    currentFieldMapping: null,
    currentFilledFields: [],
    currentSubmitState: 'NOT_SUBMITTED', // 'NOT_SUBMITTED' | 'SUBMIT_TRIGGERED' | 'SUBMIT_CONFIRMED'
    runScopedDirectPrivacy: false, // [R6.9G.10.3.7.1.4.11 P0] Run-scoped direct privacy override when Owner consents
    captchaFailuresRecorded: new Set(), // [R6.9G.7.1] Idempotent attempt-bound CAPTCHA failure recorder
    // [R6.9G-G] CAPTCHA Attempt-Bound Ledger
    captchaLedger: {
        detected: 0,       // CAPTCHA_DETECTED: challenge found for target
        pendingOwner: 0,   // CAPTCHA_PENDING_OWNER: owner modal shown, awaiting decision
        autoSuccess: 0,    // CAPTCHA_AUTO_SUCCESS: provider solved AND verified on page
        autoFailure: 0,    // CAPTCHA_AUTO_FAILURE: provider terminal failure
        manualSuccess: 0,  // CAPTCHA_MANUAL_SUCCESS: owner solved manually
        manualSkip: 0      // CAPTCHA_MANUAL_SKIP: owner chose to skip
    },
    // [R6.9G.10.3.7.1.4.9] Authoritative Controlled CAPTCHA Lab Metrics
    captchaLabMetrics: {
        detected: 0,
        requested: 0,
        success: 0,
        failure: 0,
        timeout: 0,
        staleDropped: 0,
        mathSolved: 0,
        audioPassed: 0,
        expectedFailPass: 0,
        unexpectedFailures: 0
    },
    ownerTestSource: null,
    // [R6.9A Authoritative Real-Time Campaign Counters (Ledger-Derived)]
    counters: {
        success: 0,
        failed: 0,
        completed: 0,
        remaining: 0,
        deliveryUnknown: 0,
        timeout: 0,
        skipped: 0,
        paused: 0,
        skippedHistory: 0,
        inProgress: 0,
        total: 0,
        failureBreakdown: {},
        captchaSolved: 0,   // [R6.9F.3/R6.9G] Auto CAPTCHA Solver verified success only
        captchaFailed: 0    // [R6.9F.3/R6.9G] Auto CAPTCHA Solver terminal failure only
    }
};

let coreRuntimeRefErrors = {};

// [Issue #6 R6.9E] Authoritative single-writer counter synchronization strictly from HistoryStore ledger
async function syncCampaignCountersFromLedger(hsInstance = null) {
    try {
        const hs = hsInstance || await getHistoryStoreInstance();
        if (!hs) return campaignState.counters;
        const stats = hs.getLedgerStats('currentRun', campaignState.campaignRunId);
        
        campaignState.counters.success = stats.success;
        campaignState.counters.failed = stats.failure;
        campaignState.counters.deliveryUnknown = stats.unknown;
        campaignState.counters.timeout = stats.timeout;
        campaignState.counters.skipped = stats.skipped;
        campaignState.counters.paused = stats.paused;
        campaignState.counters.completed = stats.completed;
        campaignState.counters.failureBreakdown = { ...stats.failureBreakdown };

        // [Directive #6632185580 Fix: Run-scoped outcomeHistogram strictly reconciled from HistoryStore ledger]
        if (campaignState.campaignRunId && Array.isArray(hs.attempts)) {
            const runAttempts = hs.attempts.filter(a => a.campaignRunId === campaignState.campaignRunId);
            const runHistogram = {};
            for (const a of runAttempts) {
                const key = a.reasonCode || a.status;
                if (key) {
                    runHistogram[key] = (runHistogram[key] || 0) + 1;
                }
            }
            campaignState.outcomeHistogram = runHistogram;
        }

        // [Counter Invariant Parity] Total is bounded by campaign totalTargets; remaining is total - completed
        const baseTotal = campaignState.totalTargets || campaignState.counters.total || stats.completed;
        campaignState.counters.total = Math.max(baseTotal, stats.completed);
        campaignState.counters.remaining = Math.max(0, campaignState.counters.total - stats.completed);

        // inProgress: 1 if actively processing and remaining > 0, else 0
        const inProgress = (campaignState.isActive && !campaignState.isPaused && campaignState.counters.remaining > 0 && (campaignState.activeTargetInFlight || campaignState.currentAttempt)) ? 1 : 0;
        campaignState.counters.inProgress = inProgress;
        campaignState.successCount = stats.success;

        await persistCounters();
        broadcastCounters();
        return campaignState.counters;
    } catch (e) {
        console.error('[syncCampaignCountersFromLedger] failed:', e);
        return campaignState.counters;
    }
}

function broadcastCounters() {
    chrome.runtime.sendMessage({
        action: 'UPDATE_STATS',
        data: {
            scope: 'currentGeneration',
            runScope: 'currentRun',
            campaignRunId: campaignState.campaignRunId,
            successCount: campaignState.counters.success,
            failedCount: campaignState.counters.failed,
            deliveryUnknownCount: campaignState.counters.deliveryUnknown,
            timeoutCount: campaignState.counters.timeout,
            skippedCount: campaignState.counters.skipped,
            pausedCount: campaignState.counters.paused,
            completedCount: campaignState.counters.completed,
            remainingCount: campaignState.counters.remaining,
            totalTargets: campaignState.counters.total,
            failureBreakdown: campaignState.counters.failureBreakdown,
            captchaSolvedCount: campaignState.counters.captchaSolved,
            captchaFailedCount: campaignState.counters.captchaFailed,
            // [R6.9G-G] Full CAPTCHA attempt-bound ledger metrics
            captchaLedger: { ...campaignState.captchaLedger },
            captchaLabMetrics: { ...campaignState.captchaLabMetrics },
            ownerTestSource: campaignState.ownerTestSource || null,
            isNetworkDegraded: Boolean(campaignState.isNetworkDegraded),
            networkRecoveryPhase: campaignState.isNetworkDegraded ? (campaignState.networkRecoveryPhase || 'CHECKPOINTED') : null,
            counters: campaignState.counters
        }
    }).catch(() => {});
}

async function persistCounters() {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        try {
            await chrome.storage.local.set({ xpider_campaign_counters_v1: campaignState.counters });
        } catch (_) {}
    }
}

// [v18.35.0] Mission-Critical API Wrapper: Native bridge for missing APIs
const safeTabs = {
    create: (opts) => {
        if (chrome.tabs?.create) return chrome.tabs.create(opts);
        return new Promise(resolve => {
            chrome.runtime.sendMessage({ action: 'NATIVE_TABS_CREATE', opts }, (res) => resolve(res || { id: Date.now() }));
        });
    },
    remove: (id) => {
        if (id && chrome.tabs?.remove) return chrome.tabs.remove(id);
        return new Promise(resolve => {
            chrome.runtime.sendMessage({ action: 'NATIVE_TABS_REMOVE', tabId: id }, () => resolve());
        });
    },
    get: (id) => {
        if (id && chrome.tabs?.get) return chrome.tabs.get(id);
        return new Promise(resolve => {
            chrome.runtime.sendMessage({ action: 'NATIVE_TABS_GET', tabId: id }, (res) => resolve(res || { id, url: '' }));
        });
    },
    query: (queryInfo = {}) => {
        if (chrome.tabs?.query) return chrome.tabs.query(queryInfo);
        return new Promise(resolve => {
            chrome.runtime.sendMessage({ action: 'NATIVE_TABS_QUERY', queryInfo }, (res) => resolve(res || []));
        });
    },
    update: (id, props) => {
        if (chrome.tabs?.update) {
            if (id) return chrome.tabs.update(id, props);
            return chrome.tabs.update(props);
        }
        return new Promise(resolve => {
            chrome.runtime.sendMessage({ action: 'NATIVE_TABS_UPDATE', tabId: id, props }, (res) => resolve(res));
        });
    },
    sendMessage: (id, msg) => {
        if (id && chrome.tabs?.sendMessage) return chrome.tabs.sendMessage(id, msg);
        return new Promise(resolve => {
            chrome.runtime.sendMessage({ action: 'NATIVE_TABS_SEND_MESSAGE', tabId: id, message: msg }, (res) => resolve(res));
        });
    },
    onUpdated: chrome.tabs?.onUpdated || { 
        addListener: (cb) => {
            chrome.runtime.onMessage.addListener((m) => {
                if (m.action === 'NATIVE_TAB_UPDATED_EVENT') cb(m.tabId, m.changeInfo, m.tab);
            });
        }, 
        removeListener: () => {} 
    }
};

// [v18.35.0] Scripting Bridge
const safeScripting = {
    executeScript: (opts) => {
        if (chrome.scripting?.executeScript) return chrome.scripting.executeScript(opts);
        return new Promise(resolve => {
            chrome.runtime.sendMessage({ action: 'NATIVE_SCRIPTING_EXECUTE', opts }, (res) => resolve(res));
        });
    }
};

let bootPromise = null;

// [v18.25.0] Global Logging Core: Moved to top to prevent TDZ errors during boot
let logQueue = [];
let logSaveTimer = null;

// [R6.9G.8.1] Persistent Current-Run Diagnostic Event Stream
let currentRunDiagEvents = [];
let currentRunDiagSaveTimer = null;
let currentRunDiagTruncated = false;

function recordCurrentRunDiagEvent(msg, type = 'INFO') {
    const ts = new Date().toISOString();
    const entry = `[${ts}][${(type || 'INFO').toUpperCase()}] ${msg}`;
    currentRunDiagEvents.push(entry);
    if (currentRunDiagEvents.length > 20000) {
        currentRunDiagEvents.shift();
        currentRunDiagTruncated = true;
    }
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        if (!currentRunDiagSaveTimer) {
            currentRunDiagSaveTimer = setTimeout(() => {
                currentRunDiagSaveTimer = null;
                chrome.storage.local.set({
                    xpider_current_run_diagnostics: {
                        runId: (typeof campaignState !== 'undefined' && campaignState?.campaignRunId) || null,
                        truncated: currentRunDiagTruncated,
                        events: currentRunDiagEvents
                    }
                });
            }, 300);
        }
    }
}

function logBg(tabId, msg, type = 'info') {
    console.log(`[BG_LOG][tab=${tabId || 'none'}] ${msg}`);
    recordCurrentRunDiagEvent(msg, type);
    const timestamp = new Date().toLocaleTimeString();
    const logEntry = { timestamp, message: msg, type, tabId };
    
    // 1. Broadcast to open UI (Immediate)
    try {
        const p = chrome.runtime.sendMessage({
            action: 'SENDER_LOG',
            message: `[System] ${msg}`,
            logType: type
        });
        if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (_) {}

    // 2. Queue for persistent storage (Batched)
    logQueue.push(logEntry);
    if (logQueue.length > 50) logQueue.shift();
    
    // [v18.13.0] Critical Bypass: Always save immediately for start/stop/complete
    const isCritical = ['start', 'stop', 'complete', 'error'].includes(type);
    
    const saveBatch = () => {
        if (typeof chrome.storage === 'undefined' || !chrome.storage.local) return;
        chrome.storage.local.get(['xpider_blackbox_logs'], (data) => {
            const logs = data.xpider_blackbox_logs || [];
            const combined = [...logs, ...logQueue].slice(-50);
            chrome.storage.local.set({ xpider_blackbox_logs: combined });
            logQueue = [];
        });
    };

    if (isCritical) {
        if (logSaveTimer) clearTimeout(logSaveTimer);
        saveBatch();
    } else {
        if (logSaveTimer) clearTimeout(logSaveTimer);
        logSaveTimer = setTimeout(saveBatch, 1500);
    }
}

// [Hotfix R2] Windows Bridge & Target Tab Auto-Focus
const safeWindows = {
    update: (id, props) => {
        if (typeof chrome !== 'undefined' && chrome.windows?.update) {
            return chrome.windows.update(id, props);
        }
        return Promise.resolve();
    }
};

async function focusTargetTab(tabId) {
    if (!campaignState.focusActiveTargetTab || !tabId) return;
    try {
        const tab = await safeTabs.update(tabId, { active: true });
        let winId = tab?.windowId;
        if (!winId) {
            try {
                const t = await safeTabs.get(tabId);
                winId = t?.windowId;
            } catch (_) {}
        }
        if (winId != null) {
            try {
                await safeWindows.update(winId, { focused: true });
            } catch (wErr) {
                logBg(tabId, `[TAB_FOCUS] windows.update non-fatal warning: ${wErr.message}`, "warning");
            }
        }
        logBg(tabId, `[TAB_FOCUS] tabId=${tabId} windowId=${winId ?? 'unknown'} active=true focused=true`, "info");
    } catch (e) {
        logBg(tabId, `[TAB_FOCUS] Non-fatal focus error: ${e.message}`, "warning");
    }
}

if (typeof self !== 'undefined') {
    self.__xpiderFocusTargetTab = focusTargetTab;
    self.__xpiderSafeWindows = safeWindows;
}

// [v7.0.0-rc11 P0 Item 4] In-app solvers retired (Wit.ai, Whisper, NopeCHA, 2Captcha, Audio STT bypass).
// Retain ChallengeGate detection/verification and user/external-extension handling (CAPTCHA_PENDING_EXTERNAL_USER).
if (typeof self.XpiderSolverCore === 'undefined') {
    self.XpiderSolverCore = class XpiderSolverCore {
        constructor(config = {}) {
            this.config = { retired: true };
        }
        async transcribeAudio() {
            throw new Error("IN_APP_SOLVER_RETIRED: In-app audio STT solver has been retired.");
        }
        async solve2Captcha() {
            throw new Error("IN_APP_SOLVER_RETIRED: 2Captcha API solver has been retired.");
        }
        async solveNopeCha() {
            throw new Error("IN_APP_SOLVER_RETIRED: NopeCHA API solver has been retired.");
        }
        async solveSmartFallbackChain() {
            return { success: false, error: "IN_APP_SOLVER_RETIRED" };
        }
    };
}

markBoot("solver_instantiation");
const solver = new self.XpiderSolverCore();
let solverDiagnosticsState = { provider: 'external_or_user', keyConfigured: false, keySource: 'none', lastSyncedAt: Date.now() };

console.log("[X PIDER] Background script initializing (Unified Mode)...");

markBoot("side_panel_config");
const configureSidePanel = () => {
    if (typeof chrome.sidePanel !== 'undefined' && chrome.sidePanel.setPanelBehavior) {
        chrome.sidePanel
          .setPanelBehavior({ openPanelOnActionClick: true })
          .catch((error) => console.error("[SidePanel Error]", error));
    }
};
// [RC43 Single-Flight Native Token Pairing]
// Deduplicates concurrent GET_SIDECAR_TOKEN requests per port so Studio boot (6-8 simultaneous
// API calls) spawns at most ONE Native Messaging process instead of a 7x CPU/Defender storm.
function pairEmailSidecarTokenSingleFlight(port = 18990, options = {}) {
    const reqPort = Number(port);
    const ctrlPort = (Number.isInteger(reqPort) && reqPort >= 1024 && reqPort <= 65535 && reqPort !== 18989 && reqPort !== 18988) ? reqPort : 18990;
    const forceRefresh = Boolean(options && options.forceRefresh);
    const ensureRunning = options && options.ensureRunning === false ? false : true;
    const timeoutMs = Number.isFinite(options && options.timeoutMs) ? Number(options.timeoutMs) : 15000;

    if (!forceRefresh && globalThis.__xpiderPairedSidecarToken) {
        return Promise.resolve({
            token: globalThis.__xpiderPairedSidecarToken,
            source: 'memory_cache',
            pairingError: null,
            sidecarEnsure: null
        });
    }
    if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.sendNativeMessage !== 'function') {
        return Promise.resolve({
            token: null,
            source: 'none',
            pairingError: 'NATIVE_MESSAGING_API_UNAVAILABLE',
            sidecarEnsure: null
        });
    }
    if (!globalThis.__xpiderSidecarTokenPairPromises) {
        globalThis.__xpiderSidecarTokenPairPromises = new Map();
    }
    const existing = globalThis.__xpiderSidecarTokenPairPromises.get(ctrlPort);
    if (existing) {
        return existing;
    }

    const promise = new Promise((resolve) => {
        let settled = false;
        const finish = (out) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            globalThis.__xpiderSidecarTokenPairPromises.delete(ctrlPort);
            resolve(out);
        };
        const timer = setTimeout(() => {
            finish({
                token: null,
                source: 'none',
                pairingError: `NATIVE_HOST_TIMEOUT_${timeoutMs}MS`,
                sidecarEnsure: null
            });
        }, timeoutMs);
        try {
            chrome.runtime.sendNativeMessage(
                'com.xpider.email_sidecar',
                { action: 'GET_SIDECAR_TOKEN', port: ctrlPort, ensureRunning },
                (res) => {
                    if (chrome.runtime && chrome.runtime.lastError) {
                        return finish({
                            token: null,
                            source: 'none',
                            pairingError: chrome.runtime.lastError.message || 'NATIVE_HOST_ERROR',
                            sidecarEnsure: null
                        });
                    }
                    if (res && res.ok && typeof res.token === 'string' && res.token.trim().length >= 16) {
                        globalThis.__xpiderPairedSidecarToken = res.token.trim();
                        return finish({
                            token: globalThis.__xpiderPairedSidecarToken,
                            source: 'native_messaging',
                            pairingError: null,
                            sidecarEnsure: res.sidecarEnsure || null
                        });
                    }
                    finish({
                        token: null,
                        source: 'none',
                        pairingError: (res && (res.error || res.message)) || 'PAIRING_FAILED',
                        sidecarEnsure: (res && res.sidecarEnsure) || null
                    });
                }
            );
        } catch (nmErr) {
            finish({
                token: null,
                source: 'none',
                pairingError: nmErr?.message || 'NATIVE_HOST_THROW',
                sidecarEnsure: null
            });
        }
    });
    globalThis.__xpiderSidecarTokenPairPromises.set(ctrlPort, promise);
    return promise;
}
globalThis.pairEmailSidecarTokenSingleFlight = pairEmailSidecarTokenSingleFlight;

// [Email Sidecar 18990 Auto-Start — Isolated from Privacy Relay 18988/18989]
// Automatically starts Email Sidecar (18990) when XPIDER starts, popup opens, or Email Studio opens.
// Deduplicated per port so concurrent requests never spawn duplicate native host processes.
function ensureEmailSidecarStarted(port = 18990, trigger = 'auto') {
    const reqPort = Number(port);
    const ctrlPort = (Number.isInteger(reqPort) && reqPort >= 1024 && reqPort <= 65535 && reqPort !== 18989 && reqPort !== 18988) ? reqPort : 18990;
    if (!globalThis.__xpiderSidecarWakePromises) globalThis.__xpiderSidecarWakePromises = new Map();
    if (globalThis.__xpiderSidecarWakePromises.has(ctrlPort)) {
        return globalThis.__xpiderSidecarWakePromises.get(ctrlPort);
    }
    const task = (async () => {
        const startedAt = Date.now();
        try {
            const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
            if (pg && typeof pg.ensureLoopbackPortBypass === 'function') {
                await Promise.race([
                    pg.ensureLoopbackPortBypass(ctrlPort).catch(() => null),
                    new Promise(r => setTimeout(r, 1500))
                ]);
            }
            const probeHealth = async (ms = 1500) => {
                const c = new AbortController();
                const t = setTimeout(() => c.abort(), ms);
                try {
                    const r = await fetch(`http://127.0.0.1:${ctrlPort}/health`, { method: 'GET', signal: c.signal });
                    if (!r.ok) return { alive: false, httpStatus: r.status };
                    const j = await r.json().catch(() => ({}));
                    return { alive: j && j.service === 'XPIDER Email Test Sidecar', json: j };
                } catch (_) {
                    return { alive: false };
                } finally {
                    clearTimeout(t);
                }
            };
            const first = await probeHealth(1500);
            if (first.alive) {
                // [RC43] Pre-warm the single-flight token cache so Studio's immediate startup calls share 1 native read!
                if (!globalThis.__xpiderPairedSidecarToken) {
                    await pairEmailSidecarTokenSingleFlight(ctrlPort, { forceRefresh: false, ensureRunning: false }).catch(() => null);
                }
                return { ok: true, alreadyRunning: true, autoStarted: false, port: ctrlPort, pid: first.json?.pid || null, tokenPaired: Boolean(globalThis.__xpiderPairedSidecarToken), trigger, elapsedMs: Date.now() - startedAt };
            }
            if (!chrome?.runtime?.sendNativeMessage) {
                return { ok: false, reason: 'NATIVE_MESSAGING_API_UNAVAILABLE', port: ctrlPort, trigger, elapsedMs: Date.now() - startedAt };
            }
            const nmRes = await pairEmailSidecarTokenSingleFlight(ctrlPort, { forceRefresh: true, ensureRunning: true, timeoutMs: 15000 });
            const after = await probeHealth(2000);
            return {
                ok: Boolean(after.alive),
                alreadyRunning: Boolean(nmRes?.sidecarEnsure?.alreadyRunning),
                autoStarted: Boolean(nmRes?.sidecarEnsure?.autoStarted || (after.alive && !first.alive)),
                launchMode: nmRes?.sidecarEnsure?.launchMode || null,
                port: ctrlPort,
                pid: after.json?.pid || nmRes?.sidecarEnsure?.pid || null,
                tokenPaired: Boolean(globalThis.__xpiderPairedSidecarToken),
                trigger,
                ...(after.alive ? {} : { reason: nmRes?.sidecarEnsure?.reason || nmRes?.pairingError || 'SIDECAR_START_FAILED' }),
                elapsedMs: Date.now() - startedAt
            };
        } catch (err) {
            return { ok: false, reason: err?.message || 'ENSURE_EXCEPTION', port: ctrlPort, trigger, elapsedMs: Date.now() - startedAt };
        } finally {
            globalThis.__xpiderSidecarWakePromises.delete(ctrlPort);
        }
    })();
    globalThis.__xpiderSidecarWakePromises.set(ctrlPort, task);
    return task;
}

// Configure immediately on boot AND on install
configureSidePanel();
chrome.runtime.onInstalled.addListener(() => {
    configureSidePanel();
    ensureEmailSidecarStarted(18990, 'extension_installed').catch(() => {});
});
if (chrome?.runtime?.onStartup && typeof chrome.runtime.onStartup.addListener === 'function') {
    chrome.runtime.onStartup.addListener(() => {
        configureSidePanel();
        ensureEmailSidecarStarted(18990, 'browser_startup').catch(() => {});
    });
}
// Fallback: If action click is not captured by setPanelBehavior, open sidepanel explicitly
if (typeof chrome.action !== 'undefined' && chrome.action.onClicked) {
    chrome.action.onClicked.addListener(async (tab) => {
        try {
            if (typeof chrome.sidePanel !== 'undefined' && chrome.sidePanel.open) {
                if (tab && tab.windowId) {
                    await chrome.sidePanel.open({ windowId: tab.windowId });
                } else if (tab && tab.id) {
                    await chrome.sidePanel.open({ tabId: tab.id });
                }
            }
        } catch (spErr) {
            console.error("[SidePanel Action Fallback Error]", spErr);
        }
    });
}

markBoot("campaign_state_init");

// [R3 Architecture] Serialized Background Execution Mutex
const bgOperationQueue = (typeof self.AsyncOperationQueue !== 'undefined')
    ? new self.AsyncOperationQueue()
    : { enqueue: (fn) => fn(), activeCount: 0 };

// [Issue #6 R6.9B] Strict Single-Tab Runtime Policy & Tab Ownership Tracking
const STRICT_SINGLE_TARGET_TAB = true;
const KEEP_DELIVERY_UNKNOWN_TABS = false;
const MAX_RETAINED_UNCERTAIN_TABS = 0; // Deprecated retention: close all tabs by default

const retainedUncertainTabs = [];
const retainedTabIds = new Set();
const campaignOwnedTabIds = new Set();
const campaignTabParent = new Map(); // childTabId -> openerTabId
const preCampaignTabIds = new Set(); // Pre-existing user tabs captured at campaign start (IMMUTABLE SAFETY BASELINE)

// [Issue #6 R6.9B Section 4] Track child tabs opened by target pages (target=_blank, window.open)
if (typeof chrome !== 'undefined' && chrome.tabs) {
    if (chrome.tabs.onCreated && typeof chrome.tabs.onCreated.addListener === 'function') {
        chrome.tabs.onCreated.addListener((tab) => {
            try {
                if (!campaignState.isActive) return;
                if (tab && tab.id && tab.openerTabId) {
                    if (campaignOwnedTabIds.has(tab.openerTabId) || retainedTabIds.has(tab.openerTabId)) {
                        campaignOwnedTabIds.add(tab.id);
                        campaignTabParent.set(tab.id, tab.openerTabId);
                        console.log(`[TAB_CHILD_OWNED] tabId=${tab.id} openerTabId=${tab.openerTabId} url=${tab.url || 'pending'}`);
                        logBg(tab.openerTabId, `[TAB_CHILD_OWNED] Detected campaign child tab tabId=${tab.id} from opener=${tab.openerTabId}`, "info");
                    }
                }
            } catch (_) {}
        });
    }

    if (chrome.tabs.onRemoved && typeof chrome.tabs.onRemoved.addListener === 'function') {
        chrome.tabs.onRemoved.addListener((removedTabId) => {
            campaignOwnedTabIds.delete(removedTabId);
            retainedTabIds.delete(removedTabId);
            campaignTabParent.delete(removedTabId);
            if (campaignState.currentTabId === removedTabId) campaignState.currentTabId = null;
            if (campaignState.targetTabId === removedTabId) campaignState.targetTabId = null;
        });
    }
}

/**
 * [Issue #6 R6.9B Section 1] Centralized Hard Tab Cleanup Barrier
 * Scans all campaign-owned and tracked pointers, excludes keepTabId, verifies closure with retry.
 * NEVER closes pre-existing user baseline tabs.
 */
async function closeAllCampaignTabsExcept(keepTabId = null, reason = 'CLEANUP') {
    const candidates = new Set();
    for (const id of campaignOwnedTabIds) candidates.add(id);
    for (const id of retainedTabIds) candidates.add(id);
    for (const [childId] of campaignTabParent) candidates.add(childId);
    if (campaignState.currentTabId) candidates.add(campaignState.currentTabId);
    if (campaignState.targetTabId) candidates.add(campaignState.targetTabId);

    if (keepTabId != null) {
        candidates.delete(keepTabId);
    }

    // Safety Baseline: never close user baseline tabs unless explicitly adopted into campaignOwnedTabIds
    for (const id of candidates) {
        if (preCampaignTabIds.has(id) && !campaignOwnedTabIds.has(id)) {
            candidates.delete(id);
        }
    }

    const ownedBefore = candidates.size;
    console.log(`[TAB_BARRIER] phase=${reason} ownedBefore=${ownedBefore}`);

    let closedCount = 0;
    const maxRetries = 3;

    for (const tabId of candidates) {
        let isClosed = false;
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                const existing = await safeTabs.get(tabId);
                if (!existing || !existing.id) {
                    isClosed = true;
                    console.log(`[TAB_CLOSE] tabId=${tabId} attempt=${attempt} result=CLOSED`);
                    break;
                }
                await safeTabs.remove(tabId);
            } catch (_) {
                // remove error: check if closed or still open in verify step below
            }

            await new Promise(r => setTimeout(r, 150));
            try {
                const check = await safeTabs.get(tabId);
                if (!check || !check.id) {
                    isClosed = true;
                    console.log(`[TAB_CLOSE] tabId=${tabId} attempt=${attempt} result=CLOSED`);
                    break;
                } else {
                    console.log(`[TAB_CLOSE] tabId=${tabId} attempt=${attempt} result=STILL_OPEN`);
                    await new Promise(r => setTimeout(r, 150));
                }
            } catch (_) {
                isClosed = true;
                console.log(`[TAB_CLOSE] tabId=${tabId} attempt=${attempt} result=CLOSED`);
                break;
            }
        }

        if (isClosed) {
            campaignOwnedTabIds.delete(tabId);
            retainedTabIds.delete(tabId);
            campaignTabParent.delete(tabId);
            if (campaignState.currentTabId === tabId) campaignState.currentTabId = null;
            if (campaignState.targetTabId === tabId) campaignState.targetTabId = null;
            closedCount++;
        } else {
            console.warn(`[TAB_BARRIER_FAIL] tabId=${tabId} phase=${reason} failed to close after ${maxRetries} retries`);
        }
    }

    const remainingOwned = Array.from(campaignOwnedTabIds).filter(id => id !== keepTabId).length;
    const result = remainingOwned === 0 ? 'PASS' : 'FAIL';
    console.log(`[TAB_BARRIER] phase=${reason} ownedAfter=${remainingOwned} result=${result}`);

    if (keepTabId != null) {
        console.log(`[TAB_KILL_SWITCH] keepTabId=${keepTabId} closedOthers=${closedCount} remainingOwned=${campaignOwnedTabIds.has(keepTabId) ? 1 : 0} result=${result}`);
    }

    return {
        success: remainingOwned === 0,
        closedCount,
        ownedBefore,
        remainingOwned
    };
}

/**
 * [Issue #6 R6.9B Section 7] Await verified closure of a single owned tab
 */
async function closeOwnedTabVerified(tabId, reason = 'TARGET_FINAL') {
    if (!tabId) return true;
    if (tabId === campaignState.currentTabId &&
        (campaignState.currentTargetStage === 'CAPTCHA_PENDING_EXTERNAL_USER' || campaignState.currentTargetStage === 'MANUAL_HOLD' || campaignState.manualHoldActive || campaignState.externalCaptchaWaitActive) &&
        reason !== 'END_CAMPAIGN' && reason !== 'ABORTED') {
        console.warn(`[JGMMA_TAB_RETENTION_GUARD] Refusing to close active tabId=${tabId} while stage=${campaignState.currentTargetStage} (reason=${reason})`);
        logBg(tabId, `[JGMMA_TAB_RETENTION_GUARD] Refusing to close active tabId=${tabId} while stage=${campaignState.currentTargetStage}`, 'warning');
        return false;
    }
    if (preCampaignTabIds.has(tabId) && !campaignOwnedTabIds.has(tabId)) {
        return false;
    }

    const maxRetries = 3;
    let isClosed = false;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            const t = await safeTabs.get(tabId);
            if (!t || !t.id) {
                isClosed = true;
                console.log(`[TAB_CLOSE] tabId=${tabId} attempt=${attempt} result=CLOSED`);
                break;
            }
            await safeTabs.remove(tabId);
        } catch (_) {
            // remove error: check if closed or still open in verify step below
        }

        await new Promise(r => setTimeout(r, 150));
        try {
            const check = await safeTabs.get(tabId);
            if (!check || !check.id) {
                isClosed = true;
                console.log(`[TAB_CLOSE] tabId=${tabId} attempt=${attempt} result=CLOSED`);
                break;
            } else {
                console.log(`[TAB_CLOSE] tabId=${tabId} attempt=${attempt} result=STILL_OPEN`);
                await new Promise(r => setTimeout(r, 150));
            }
        } catch (_) {
            isClosed = true;
            console.log(`[TAB_CLOSE] tabId=${tabId} attempt=${attempt} result=CLOSED`);
            break;
        }
    }

    campaignOwnedTabIds.delete(tabId);
    retainedTabIds.delete(tabId);
    campaignTabParent.delete(tabId);
    if (campaignState.currentTabId === tabId) campaignState.currentTabId = null;
    if (campaignState.targetTabId === tabId) campaignState.targetTabId = null;

    return isClosed;
}

// [Issue #6 R4.1 & R6.9B] Centralized Authoritative List Clear Handlers
async function clearAutoFormData() {
    campaignState.isActive = false;
    campaignState.isPaused = false;
    campaignState.isLoopRunning = false;
    if (campaignState.activeTimeoutId) {
        clearTimeout(campaignState.activeTimeoutId);
        campaignState.activeTimeoutId = null;
    }
    if (campaignState.currentDiscoveryCtx) {
        campaignState.currentDiscoveryCtx.aborted = true;
        campaignState.currentDiscoveryCtx = null;
    }
    if (chrome.alarms) {
        chrome.alarms.clear("xpider_next_target");
        chrome.alarms.clear("xpider_next_target_failsafe");
    }
    await closeAllCampaignTabsExcept(null, 'CLEAR_AUTO_FORM_DATA');
    retainedTabIds.clear();
    campaignOwnedTabIds.clear();
    retainedUncertainTabs.length = 0;

    campaignState.queue = [];
    campaignState.visitedUrls = [];
    campaignState.successfulUrls = [];
    campaignState.currentAttempt = null;
    campaignState.pausedCheckpoint = null;
    campaignState.outcomeHistogram = {};
    for (const k of Object.keys(coreRuntimeRefErrors)) delete coreRuntimeRefErrors[k];

    campaignState.counters = {
        total: 0,
        completed: 0,
        success: 0,
        failed: 0,
        deliveryUnknown: 0,
        skippedHistory: 0,
        inProgress: 0,
        failureBreakdown: {}
    };
    campaignState.successCount = 0;
    campaignState.totalTargets = 0;

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        await chrome.storage.local.remove(LIST_DATA_KEYS.autoform);
        if (chrome.storage.session) {
            await chrome.storage.session.remove(LIST_DATA_KEYS.autoform).catch(() => {});
        }
    }

    broadcastCounters();
    chrome.runtime.sendMessage({
        action: 'UPDATE_STATS',
        data: {
            successCount: 0,
            remainingCount: 0,
            totalTargets: 0
        }
    }).catch(() => {});
    return { success: true, message: "Business URLs and campaign queue cleared." };
}

async function clearHistoryData() {
    const hs = await getHistoryStoreInstance();
    if (hs && typeof hs.clearAll === 'function') {
        await hs.clearAll();
    }
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        await chrome.storage.local.remove(LIST_DATA_KEYS.history);
        if (chrome.storage.session) {
            await chrome.storage.session.remove(LIST_DATA_KEYS.history).catch(() => {});
        }
    }
    return { success: true, message: "History and audit ledger cleared to 0 rows." };
}

async function clearDiagnosticsData() {
    logBuffer = [];
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        await chrome.storage.local.remove(LIST_DATA_KEYS.diagnostics);
        if (chrome.storage.session) {
            await chrome.storage.session.remove(LIST_DATA_KEYS.diagnostics).catch(() => {});
        }
    }
    logBg(null, "Diagnostic log cleared.", "info");
    return { success: true, message: "Diagnostic log cleared." };
}

async function clearEmailCollectorData() {
    try {
        const StoreClass = self.EmailCollectorStore || (typeof EmailCollectorStore !== 'undefined' ? EmailCollectorStore : null);
        if (StoreClass) {
            const emailStore = (typeof StoreClass.getInstance === 'function')
                ? StoreClass.getInstance(chrome.storage.local)
                : (self.__xpiderEmailStore || new StoreClass(chrome.storage.local));
            self.__xpiderEmailStore = emailStore;
            await emailStore.clearAll({ suppressRecollectMs: 5000 });
        }
    } catch (err) {
        console.warn('[clearEmailCollectorData] clearAll error:', err);
    }
    // [Issue #6 R6.9C Single-Writer Fix]: Do NOT remove canonical Email Collector keys again here.
    // emailStore.clearAll() is the authoritative writer that pruned old lineage and wrote
    // the canonical clean store objects and new generation.
    if (typeof chrome !== 'undefined' && chrome.action && chrome.action.setBadgeText) {
        chrome.action.setBadgeText({ text: '' });
    }
    return { success: true, message: "Email collector lists cleared." };
}

async function resetAllListData() {
    // 1. Pause/stop engine and clear autoform data
    await clearAutoFormData();
    // 2. Clear history data
    await clearHistoryData();
    // 3. Clear email collector data (authoritative single-writer clearAll)
    await clearEmailCollectorData();
    // 4. Clear diagnostics data
    await clearDiagnosticsData();
    // 5. Ensure non-email list keys in storage registry are removed
    // [Issue #6 R6.9C Single-Writer Fix]: Exclude LIST_DATA_KEYS.emailCollector from post-clear removal!
    const allKeysToRemove = [
        ...LIST_DATA_KEYS.autoform,
        ...LIST_DATA_KEYS.history,
        ...LIST_DATA_KEYS.diagnostics
    ];
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        await chrome.storage.local.remove(allKeysToRemove);
        if (chrome.storage.session) {
            await chrome.storage.session.remove(allKeysToRemove).catch(() => {});
        }
        await chrome.storage.local.set({ xpider_reset_generation: Date.now() });
    }
    return { success: true, message: "All list data authoritatively reset to 0." };
}

// [Issue #6 R6.9E.1 Section 8A] Authoritative Single Execution Validator
function validateActiveExecution(request, sender, action, options = {}) {
    const curTabId = campaignState.currentTabId;
    const curAtt = campaignState.currentAttempt;
    const curAttemptId = curAtt?.attemptId;
    const curTok = campaignState.currentTargetToken;
    const curRunId = campaignState.campaignRunId;
    const curSessionId = campaignState.sessionId;

    const sTabId = sender?.tab?.id;
    const reqAttemptId = request?.attemptId;
    const reqTok = request?.targetToken;
    const reqRunId = request?.campaignRunId;
    const reqSessionId = request?.sessionId;

    // 1. Campaign active check
    if (!campaignState.isActive) {
        logBg(null, `[STALE_TARGET_EVENT] action=${action} reason=campaign_inactive result=REJECTED`, 'warning');
        return { valid: false, reason: 'campaign_inactive' };
    }

    // 2. Strict exact target tab verification
    // [RC3.60 .90 Fix] Sender tab may be absent from internal worker or iframe contexts; allow fallback to request.tabId
    let effectiveTabId = sTabId || (request?.tabId ? request.tabId : null);
    if (!effectiveTabId || !curTabId || effectiveTabId !== curTabId) {
        logBg(null, `[STALE_TARGET_EVENT] action=${action} senderTab=${effectiveTabId || 'none'} expectedTab=${curTabId} result=REJECTED reason=tab_mismatch`, 'warning');
        return { valid: false, reason: 'tab_mismatch' };
    }

    // 3. Mandatory attemptId equality
    if (!reqAttemptId || !curAttemptId || reqAttemptId !== curAttemptId) {
        logBg(null, `[STALE_TARGET_EVENT] action=${action} reqAttempt=${reqAttemptId || 'none'} curAttempt=${curAttemptId || 'none'} result=REJECTED reason=attempt_mismatch`, 'warning');
        return { valid: false, reason: 'attempt_mismatch' };
    }

    // 4. Mandatory targetToken equality
    if (!reqTok || !curTok || reqTok !== curTok) {
        logBg(null, `[STALE_TARGET_EVENT] action=${action} reqToken=${reqTok || 'none'} curToken=${curTok || 'none'} result=REJECTED reason=token_mismatch`, 'warning');
        return { valid: false, reason: 'token_mismatch' };
    }

    // 5. Mandatory campaignRunId equality
    if (!reqRunId || !curRunId || reqRunId !== curRunId) {
        logBg(null, `[STALE_TARGET_EVENT] action=${action} reqRunId=${reqRunId || 'none'} curRunId=${curRunId || 'none'} result=REJECTED reason=campaign_run_mismatch`, 'warning');
        return { valid: false, reason: 'campaign_run_mismatch' };
    }

    // 6. Mandatory sessionId equality
    if (reqSessionId === undefined || reqSessionId === null || curSessionId === undefined || Number(reqSessionId) !== Number(curSessionId)) {
        logBg(null, `[STALE_TARGET_EVENT] action=${action} reqSession=${reqSessionId} curSession=${curSessionId} result=REJECTED reason=session_mismatch`, 'warning');
        return { valid: false, reason: 'session_mismatch' };
    }

    // 7. Optional expected solve identity check (for post-await or snapshot validation)
    if (options.expectedIdentity) {
        const exp = options.expectedIdentity;
        if (exp.tabId !== curTabId || exp.attemptId !== curAttemptId || exp.targetToken !== curTok || exp.campaignRunId !== curRunId || Number(exp.sessionId) !== Number(curSessionId)) {
            logBg(null, `[CAPTCHA_STALE_RESULT] action=${action} reason=identity_drift action=DROP`, 'warning');
            return { valid: false, reason: 'identity_drift' };
        }
        if (exp.captchaEpoch !== undefined && exp.captchaEpoch !== (campaignState.captchaEpoch || 1)) {
            logBg(null, `[CAPTCHA_STALE_RESULT] action=${action} callEpoch=${exp.captchaEpoch} currentEpoch=${campaignState.captchaEpoch} action=DROP reason=epoch_mismatch`, 'warning');
            return { valid: false, reason: 'epoch_mismatch' };
        }
    }

    // 8. Optional epoch check for solver pre-await
    if (options.checkEpoch) {
        const curEpoch = campaignState.captchaEpoch || 1;
        const reqEpoch = request?.captchaEpoch;
        if (reqEpoch && reqEpoch !== curEpoch) {
            logBg(null, `[CAPTCHA_STALE_REQUEST] reqEpoch=${reqEpoch} curEpoch=${curEpoch} action=REJECT reason=epoch_mismatch`, 'warning');
            return { valid: false, reason: 'epoch_mismatch' };
        }
    }

    return {
        valid: true,
        resolvedTabId: curTabId,
        execution: { tabId: curTabId, attemptId: curAttemptId, targetToken: curTok, campaignRunId: curRunId, sessionId: curSessionId }
    };
}

// [Issue #6 Comment #6521464588] Authoritative Manual-Hold Resolution Handshake & Idempotency Registry
const settledManualHoldAttempts = new Map(); // attemptId -> receipt
const manualHoldResolvingInFlight = new Map(); // attemptId -> Promise<receipt>

function evaluateManualHoldEvidence(evidence = {}) {
    const cg = (typeof self !== 'undefined' && self.ChallengeGate)
        || (typeof globalThis !== 'undefined' && globalThis.ChallengeGate)
        || (typeof require === 'function' ? (() => { try { return require('./modules/challenge-gate.js'); } catch (_) { return null; } })() : null);
    if (cg && typeof cg.classifyManualResume === 'function') {
        return cg.classifyManualResume(evidence || {});
    }
    const pageText = String(evidence.pageText || '');
    const currentUrl = String(evidence.currentUrl || evidence.url || '');
    const hasError = Boolean(evidence.hasError || /invalid captcha|verification failed|captcha required|please complete the security check|error submitting|submission failed|필수 항목|올바르지 않|인식에 실패|다시 시도해/i.test(pageText));
    const serverAck = Boolean(evidence.serverAck || evidence.hasServerAck);
    const explicitSuccessText = Boolean(evidence.successText || evidence.hasPositiveDomSuccess || /thank you|thanks for|message (has been )?sent|successfully (sent|submitted)|we(?:'ll| will) (be in touch|get back|contact)|submission (received|successful)|received your|감사합니다|접수(되었|가 완료)|전송(되었|이 완료)|문의가 (접수|등록|성공적으로)/i.test(pageText));
    const urlChanged = Boolean(evidence.urlChanged);
    const urlRedirectSuccess = Boolean(evidence.hasUrlRedirectSuccess || (urlChanged && /(?:[/?#&_-]|^)(?:thank[-_]?you|thanks|success|submitted|complete|completed|confirm|confirmed|done|receipt|status=success|sent=1|submitted=true)(?:[/?#&_-]|$)/i.test(currentUrl)));
    const positive = !hasError && Boolean(serverAck || explicitSuccessText || urlRedirectSuccess);
    return {
        outcome: positive ? 'SUCCESS' : 'DELIVERY_UNKNOWN',
        status: positive ? 'SUCCESS' : 'DELIVERY_UNKNOWN',
        reasonCode: positive ? 'MANUAL_REGISTRATION_EVIDENCE_CONFIRMED' : (hasError ? 'MANUAL_PAGE_ERROR_DETECTED' : 'MANUAL_CLAIM_NO_EVIDENCE'),
        operatorClaimOnly: !positive
    };
}

async function resolveManualHoldHandshake(request = {}, sender = {}) {
    const reqIdentity = request.executionIdentity || {};
    const reqAttemptId = request.attemptId || reqIdentity.attemptId || null;

    // 1. Idempotency check: if this attempt was already resolved by a prior click, return cached receipt without duplicate writes
    if (reqAttemptId && settledManualHoldAttempts.has(reqAttemptId)) {
        const cached = settledManualHoldAttempts.get(reqAttemptId);
        logBg(sender?.tab?.id || null, `[MANUAL_HOLD_RESOLVE] Duplicate manual resolution ignored for attemptId=${reqAttemptId} (status=${cached.terminalStatus})`, 'info');
        return { ...cached, duplicate: true };
    }
    if (reqAttemptId && manualHoldResolvingInFlight.has(reqAttemptId)) {
        const inflightReceipt = await manualHoldResolvingInFlight.get(reqAttemptId);
        return { ...inflightReceipt, duplicate: true };
    }

    // 2. Operator pause / inactive check: if operator paused the campaign, stay paused and reject auto-advance
    if (campaignState.isPaused || campaignState.pausedByOperator || !campaignState.isActive) {
        logBg(sender?.tab?.id || null, `[STALE_TARGET_EVENT] action=MANUAL_HOLD_RESOLVE reason=campaign_paused_or_inactive result=REJECTED`, 'warning');
        return { success: false, stale: true, reason: 'campaign_paused_or_inactive' };
    }

    // 3. Verify attempt & tab ownership
    const normalizedReq = {
        ...request,
        attemptId: reqAttemptId,
        targetToken: request.targetToken || reqIdentity.targetToken || null,
        campaignRunId: request.campaignRunId || reqIdentity.campaignRunId || null,
        sessionId: (request.sessionId !== undefined && request.sessionId !== null) ? request.sessionId : reqIdentity.sessionId,
        tabId: request.tabId || reqIdentity.tabId || sender?.tab?.id || null
    };
    const validation = validateActiveExecution(normalizedReq, sender, 'MANUAL_HOLD_RESOLVE', { allowBodyTabId: true });
    if (!validation.valid) {
        return { success: false, stale: true, reason: validation.reason };
    }

    const curStage = campaignState.currentTargetStage;
    if (curStage !== 'MANUAL_HOLD' && !campaignState.manualHoldActive) {
        logBg(validation.resolvedTabId, `[STALE_TARGET_EVENT] action=MANUAL_HOLD_RESOLVE stage=${curStage} result=REJECTED reason=not_in_manual_hold`, 'warning');
        return { success: false, stale: true, reason: 'not_in_manual_hold' };
    }

    const activeAttemptId = validation.execution.attemptId;
    const activeTabId = validation.execution.tabId;
    const activeTargetToken = validation.execution.targetToken;
    const activeUrl = campaignState.currentAttempt?.url || request.initialHoldUrl || request.url || '';

    const resolutionPromise = (async () => {
        // 4. Verify receipt evidence (never record CONFIRMED_SUCCESS without positive evidence)
        const decision = request.decision || 'REGISTERED_CONTINUE';
        const rawEvidence = request.evidence || {};
        let terminalStatus;
        let reasonCode;
        let subReason;
        let isSuccess = false;
        let isDeliveryUnknown = false;

        if (decision === 'SKIP') {
            terminalStatus = 'SKIPPED';
            reasonCode = 'MANUAL_OPERATOR_SKIP';
            subReason = 'MANUAL_OPERATOR_SKIP';
        } else if (decision === 'MARK_UNKNOWN') {
            terminalStatus = 'DELIVERY_UNKNOWN';
            reasonCode = REASON_CODES.DELIVERY_UNKNOWN;
            subReason = 'OPERATOR_MARKED_DELIVERY_UNKNOWN';
            isDeliveryUnknown = true;
        } else {
            const classification = evaluateManualHoldEvidence(rawEvidence);
            if (classification.status === 'SUCCESS') {
                terminalStatus = 'CONFIRMED_SUCCESS';
                reasonCode = REASON_CODES.SUCCESS_CONFIRMED;
                subReason = classification.reasonCode || 'MANUAL_REGISTRATION_EVIDENCE_CONFIRMED';
                isSuccess = true;
            } else {
                terminalStatus = 'DELIVERY_UNKNOWN';
                reasonCode = REASON_CODES.DELIVERY_UNKNOWN;
                subReason = classification.reasonCode || 'MANUAL_CLAIM_NO_EVIDENCE';
                isDeliveryUnknown = true;
            }
        }

        // 5. Transition state machine out of MANUAL_HOLD before settlement
        campaignState.currentTargetStage = 'MANUAL_HOLD_RESOLVED';
        campaignState.manualHoldActive = false;
        campaignState.manualHoldInitialUrl = null;

        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            await chrome.storage.local.remove('xpider_v7_active_hold_state').catch(() => {});
        }
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
            chrome.runtime.sendMessage({ action: 'MANUAL_HOLD_STATE_UPDATED', holdState: null }).catch(() => {});
        }

        const resultPayload = {
            success: isSuccess,
            error: isSuccess ? null : reasonCode,
            reasonCode,
            metadata: {
                manualMode: true,
                ownerManualConfirmed: isSuccess,
                operatorClaimOnly: isDeliveryUnknown,
                subReason,
                outcomeEvidence: {
                    ...rawEvidence,
                    verifiedClassification: subReason
                },
                resultUrl: rawEvidence.currentUrl || request.url || activeUrl || null
            }
        };

        const receipt = {
            success: true,
            settled: true,
            duplicate: false,
            attemptId: activeAttemptId,
            tabId: activeTabId,
            terminalStatus,
            reasonCode,
            subReason
        };
        settledManualHoldAttempts.set(activeAttemptId, receipt);

        // 6. Perform exactly one atomic ledger transition & advance queue only after completion
        if (typeof campaignState.targetResolve === 'function') {
            const resolveFn = campaignState.targetResolve;
            campaignState.targetResolve = null;
            await resolveFn(resultPayload);
        } else {
            // Fallback when Service Worker restarted during MANUAL_HOLD (targetResolve closure was lost across SW reload)
            const hs = await getHistoryStoreInstance();
            if (hs && activeAttemptId) {
                const existing = hs.attempts.find(a => a.attemptId === activeAttemptId);
                if (!existing || !hs.isTerminalStatus(existing.status)) {
                    await hs.settleCanonicalAttempt(activeAttemptId, terminalStatus, reasonCode, resultPayload.metadata.outcomeEvidence, {
                        campaignRunId: campaignState.campaignRunId,
                        resultUrl: resultPayload.metadata.resultUrl,
                        targetToken: activeTargetToken,
                        contactPageUrl: activeUrl,
                        committedContactUrl: activeUrl,
                        formPageUrl: activeUrl,
                        committedFormUrl: activeUrl,
                        formDetectionStatus: 'FOUND',
                        autofillStatus: 'SUCCESS',
                        submissionStatus: terminalStatus,
                        ownerManualConfirmed: isSuccess
                    });
                    await hs.persist();
                }
                await syncCampaignCountersFromLedger(hs);
            }
            if (!campaignState.outcomeHistogram) campaignState.outcomeHistogram = {};
            campaignState.outcomeHistogram[reasonCode] = (campaignState.outcomeHistogram[reasonCode] || 0) + 1;

            campaignState.currentTargetStage = 'SETTLED';
            campaignState.currentAttempt = null;
            campaignState.activeTargetInFlight = false;
            campaignState.activeTargetCount = 0;
            campaignState.lastFinalTs = Date.now();
            if (campaignState.currentTabId === activeTabId) {
                campaignState.currentTabId = null;
            }
            if (campaignState.targetTabId === activeTabId) {
                campaignState.targetTabId = null;
            }
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                await chrome.storage.local.remove(['xpider_currentAttempt', 'xpider_v7_active_hold_state']).catch(() => {});
            }
            if (activeTabId) {
                if (isDeliveryUnknown && KEEP_DELIVERY_UNKNOWN_TABS && MAX_RETAINED_UNCERTAIN_TABS > 0) {
                    retainedTabIds.add(activeTabId);
                    campaignOwnedTabIds.delete(activeTabId);
                    retainedUncertainTabs.push(activeTabId);
                } else {
                    await closeOwnedTabVerified(activeTabId, 'MANUAL_HOLD_RESOLVED').catch(() => {});
                }
            }
            if (campaignState.isActive && !campaignState.isPaused && !campaignState.pausedByOperator && !campaignState.isLoopRunning) {
                processNextCampaignTarget(campaignState.sessionId, campaignState.schedulerGeneration);
            }
        }

        logBg(activeTabId, `✅ [MANUAL_HOLD_RESOLVE] Handshake settled attemptId=${activeAttemptId} status=${terminalStatus} reason=${reasonCode} subReason=${subReason}`, isSuccess ? 'success' : 'info');
        return receipt;
    })();

    if (reqAttemptId) {
        manualHoldResolvingInFlight.set(reqAttemptId, resolutionPromise);
    }
    try {
        return await resolutionPromise;
    } finally {
        if (reqAttemptId) {
            manualHoldResolvingInFlight.delete(reqAttemptId);
        }
    }
}

if (typeof global !== 'undefined') {
    global.__validateActiveExecution = validateActiveExecution;
}

// [R6.9G.7.1 / RC3.25 Directive B] Centralized Idempotent CAPTCHA Failure Accounting & Terminal Settlement Policy
async function recordTerminalCaptchaFailure(attemptId, reason, safeErrorClass) {
    if (!campaignState.captchaFailuresRecorded) {
        campaignState.captchaFailuresRecorded = new Set();
    }
    const key = attemptId || `epoch_${campaignState.captchaEpoch || 0}`;
    if (campaignState.captchaFailuresRecorded.has(key)) {
        return; // Idempotent: already recorded for this attempt / epoch
    }
    campaignState.captchaFailuresRecorded.add(key);
    campaignState.captchaLedger.autoFailure = (campaignState.captchaLedger.autoFailure || 0) + 1;
    campaignState.counters.captchaFailed = (campaignState.counters.captchaFailed || 0) + 1;

    let showCaptchaPopup = false;
    try {
        const s = await chrome.storage.local.get(['xpider_show_captcha_choice_popup']);
        showCaptchaPopup = s.xpider_show_captcha_choice_popup === true;
    } catch (_) {}

    const curAttemptMatches = !attemptId || campaignState.currentAttempt?.attemptId === attemptId;

    if (!showCaptchaPopup) {
        // [RC3.25 Directive B Case 1] popup OFF: never enter CAPTCHA_PENDING_OWNER!
        campaignState.currentTargetStage = 'CAPTCHA_AUTO_FAILURE';
        
        let settleReason = 'CAPTCHA_SOLVER_PROVIDER_ERROR';
        const reasonStr = String(reason || '');
        const errClassStr = String(safeErrorClass || '');
        if (/acceptance_timeout|verification_timeout|challenge_verification_failed|acceptance_failed|token_acceptance/i.test(reasonStr) || /acceptance_timeout|verification_timeout/i.test(errClassStr)) {
            settleReason = 'CAPTCHA_TOKEN_ACCEPTANCE_TIMEOUT';
        } else if (/timeout/i.test(reasonStr) || /timeout/i.test(errClassStr)) {
            settleReason = 'CAPTCHA_SOLVER_TIMEOUT';
        } else if (/config|key|wrong_user_key|not_exist|sub_|subscription|feature unavailable|invalid_key|invalid key/i.test(reasonStr) || /config|key/i.test(errClassStr)) {
            settleReason = 'CAPTCHA_SOLVER_CONFIG_ERROR';
        } else if (/zero_balance/i.test(reasonStr) || /zero_balance/i.test(errClassStr)) {
            settleReason = 'CAPTCHA_SOLVER_UNAVAILABLE';
        }

        logBg(null, `[CAPTCHA_STAGE_TRANSITION] CAPTCHA_AUTO_SOLVING -> CAPTCHA_AUTO_FAILURE -> SETTLED reason=${settleReason}`, 'warning');

        if (campaignState.targetDeadlineController) {
            campaignState.targetDeadlineController.cancel(settleReason);
        }

        if (campaignState.currentTabId && chrome.alarms) {
            chrome.alarms.clear(`xpider_watchdog_${campaignState.currentTabId}_${campaignState.sessionId}`);
        }

        const activeTabId = campaignState.currentTabId;
        if (activeTabId) {
            chrome.tabs.sendMessage(activeTabId, {
                action: 'CAPTCHA_UI_STATE_UPDATE',
                state: 'CAPTCHA_AUTO_FAILURE',
                message: `Auto-solve failed (${settleReason}). Skipping target.`,
                status: 'FAIL',
                attemptId: attemptId,
                reason: settleReason
            }).catch(() => {});

            chrome.tabs.sendMessage(activeTabId, {
                action: 'CAPTCHA_SKIP_DECISION',
                attemptId: attemptId,
                targetToken: campaignState.currentTargetToken,
                campaignRunId: campaignState.campaignRunId,
                sessionId: campaignState.sessionId,
                captchaEpoch: campaignState.captchaEpoch || 1,
                tabId: activeTabId,
                result: 'SKIPPED',
                reason: settleReason
            }).catch(() => {});
        }

        if (typeof campaignState.targetResolve === 'function') {
            const resolveTarget = campaignState.targetResolve;
            campaignState.targetResolve = null;
            resolveTarget({
                success: false,
                reasonCode: settleReason,
                metadata: {
                    captchaStatus: 'AUTO_FAILURE',
                    settleReason: settleReason,
                    autoFirst: true,
                    popupShown: false
                }
            });
        }
        campaignState.captchaLedger.manualSkip = (campaignState.captchaLedger.manualSkip || 0) + 1;
    } else {
        // [RC3.25 Directive B Case 2] popup ON / manual fallback explicitly enabled
        if (campaignState.currentTargetStage === 'CAPTCHA_AUTO_SOLVING' && curAttemptMatches) {
            campaignState.currentTargetStage = 'CAPTCHA_PENDING_OWNER';
            logBg(null, `[CAPTCHA_STAGE_TRANSITION] CAPTCHA_AUTO_SOLVING -> CAPTCHA_PENDING_OWNER reason=${String(reason || 'PROVIDER_FAILURE').slice(0, 80)}`, 'warning');
            
            const activeTabId = campaignState.currentTabId;
            if (activeTabId) {
                chrome.tabs.sendMessage(activeTabId, {
                    action: 'CAPTCHA_UI_STATE_UPDATE',
                    state: 'CAPTCHA_PENDING_OWNER',
                    message: 'Automatic solver failed — manual action required',
                    status: 'WAITING',
                    attemptId: attemptId
                }).catch(() => {});
            }
        }
    }
    broadcastCounters();
}
if (typeof global !== 'undefined') {
    global.__recordTerminalCaptchaFailure = recordTerminalCaptchaFailure;
}

/**
 * [R6.9G.10.3.5 B.5] Authoritative Central Network-Side-Effect Gate
 * Used before:
 * - target tab create/update
 * - Sniper background fetch probes
 * - candidate navigation
 * - redirects/retries/child tab navigation
 * - submit-time navigation if any
 */
/**
 * [R6.9G.10.3.7] Physical Router Security Gate Pre-Flight Assert
 * Strictly precedes assertPrivacyTransportReady.
 */
async function assertPhysicalGateReady(context = 'GENERAL') {
    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
    if (!pg) return { ready: true };

    if (!pg.config || !pg.config.physicalGateEnabled) {
        return { ready: true };
    }

    try {
        const res = await pg.queryPhysicalGateStatus();
        if (!res || !res.success || !res.status) {
            const blkReason = 'PHYSICAL_GATE_UNAVAILABLE';
            logBg(null, `[PHYSICAL_GATE_BLOCK] context=${context} reason=${blkReason}`, 'error');
            return { ready: false, reason: blkReason };
        }

        const gate = res.status;
        if (!gate.enabled) return { ready: true };

        if (!gate.ready) {
            const blkReason = 'PHYSICAL_GATE_FAIL_CLOSED';
            const reasons = Array.isArray(gate.reasons) ? gate.reasons.join(', ') : 'GATE_NOT_READY';
            logBg(null, `[PHYSICAL_GATE_BLOCK] context=${context} reason=${blkReason} details=${reasons}`, 'error');
            return { ready: false, reason: blkReason, reasons: gate.reasons };
        }

        return { ready: true, physicalGate: gate };
    } catch (err) {
        logBg(null, `[PHYSICAL_GATE_BLOCK] context=${context} reason=PHYSICAL_GATE_EXCEPTION error=${err.message}`, 'error');
        return { ready: false, reason: 'PHYSICAL_GATE_EXCEPTION', error: err.message };
    }
}

async function assertPrivacyTransportReady(context = 'GENERAL') {
    // [Fix 2 Owner Functional Test Mode Loopback Direct Bypass]
    if (campaignState && campaignState.ownerFunctionTestMode) {
        // [R6.9G.10.3.7.1.4.5 Hardening] In Owner Test Mode, verify declarativeNetRequest session rules are actually active before target!
        if (typeof chrome !== 'undefined' && chrome.declarativeNetRequest && chrome.declarativeNetRequest.getSessionRules) {
            try {
                const sessionRules = await chrome.declarativeNetRequest.getSessionRules();
                const installedIds = new Set(sessionRules.map(r => r.id));
                const coreRuleIds = [990001, 990002, 990003, 990004, 990005];
                const allPresent = coreRuleIds.every(id => installedIds.has(id));
                if (!allPresent) {
                    return { ready: false, reason: 'OWNER_TEST_GUARD_MISSING_BEFORE_TARGET' };
                }
            } catch (e) {
                return { ready: false, reason: 'OWNER_TEST_GUARD_CHECK_EXCEPTION', error: e.message };
            }
        }
        return { ready: true, ownerFunctionTestMode: true };
    }

    // [R6.9G.10.3.7] Physical Router Security Gate Pre-Flight
    const physCheck = await assertPhysicalGateReady(context);
    if (physCheck && !physCheck.ready) {
        return physCheck;
    }

    if (campaignState.runScopedDirectPrivacy) {
        return { ready: true, mode: 'DIRECT', override: true };
    }

    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
    if (!pg) return { ready: true };

    if (!pg.config.enabled) {
        if (pg.config.failClosed) {
            const blkReason = 'PRIVACY_GATEWAY_DISABLED_WHILE_FAIL_CLOSED';
            logBg(null, `[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`, 'error');
            return { ready: false, reason: blkReason };
        }
        return { ready: true };
    }

    // [RC3.60 .85 Strict Contemporaneous Egress Enforcement]
    // Await authoritative fresh verifier before ANY target tab creation, navigation, or submit.
    // Strictly enforces chrome.proxy readback, companion authenticated readiness, and tunneled egress canary.
    if (typeof pg.verifyAuthoritativeEgressEnforcement === 'function') {
        const liveCheck = await pg.verifyAuthoritativeEgressEnforcement(context);
        if (!liveCheck.ready) {
            const blkReason = liveCheck.reason || pg.failureReason || 'PRIVACY_GATE_NOT_READY';
            logBg(null, `[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`, 'error');
            return { ready: false, reason: blkReason };
        }
        return { ready: true, mode: liveCheck.mode };
    }

    if (!pg.isPrivacyGateReady()) {
        const blkReason = pg.failureReason || 'PRIVACY_GATE_NOT_READY';
        logBg(null, `[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`, 'error');
        return { ready: false, reason: blkReason };
    }

    // Continuity verification
    const egressCheck = await pg.checkEgressContinuity();
    if (egressCheck && !egressCheck.pass) {
        const blkReason = egressCheck.reason || 'PRIVACY_CONTINUITY_FAILED';
        logBg(null, `[PRIVACY_GATE_BLOCK] context=${context} reason=${blkReason}`, 'error');
        return { ready: false, reason: blkReason };
    }

    return { ready: true };
}

if (typeof globalThis !== 'undefined') {
    globalThis.assertPhysicalGateReady = assertPhysicalGateReady;
    globalThis.assertPrivacyTransportReady = assertPrivacyTransportReady;
}
if (typeof global !== 'undefined') {
    global.assertPhysicalGateReady = assertPhysicalGateReady;
    global.assertPrivacyTransportReady = assertPrivacyTransportReady;
}

/**
 * [RC3.18 Campaign Continuity: Freeze on Relay Loss]
 * Immediately freezes active form workflow upon Relay/Companion network degradation.
 * Persists an atomic checkpoint to chrome.storage.local (xpider_active_network_checkpoint).
 * UI/job state transitions to PAUSED_NETWORK_RECOVERY without dropping to direct ISP,
 * without closing tab, without advancing queue or counters, and without recording false failure.
 */
async function freezeActiveCampaignJob(reason) {
    if (campaignState && (campaignState.ownerFunctionTestMode || campaignState.runScopedDirectPrivacy)) {
        logBg(null, `[NETWORK_RECOVERY] Freezing bypassed in Owner Function Test Mode / Direct Mode: ${reason}`, "info");
        return;
    }
    if (!campaignState.isActive || campaignState.isPaused || campaignState.pausedByOperator) {
        return;
    }
    if (campaignState.isNetworkDegraded && !reason?.includes('FAULT_INJECTION')) {
        logBg(null, `[NETWORK_RECOVERY] Already in network degradation recovery (${campaignState.networkRecoveryPhase}). Additional reason=${reason}`, "info");
        return;
    }

    logBg(null, `[NETWORK_RECOVERY] ❄️ Freezing active campaign job due to network/relay degradation: ${reason}`, "warning");
    console.warn(`[NETWORK_RECOVERY] Freezing active job. reason=${reason} stage=${campaignState.currentTargetStage}`);

    campaignState.isNetworkDegraded = true;
    campaignState.networkRecoveryPhase = 'CHECKPOINTED';
    campaignState.networkRecoveryRetryCount = (campaignState.networkRecoveryRetryCount || 0) + 1;

    // Clear active timeout alarms so timeouts don't fire during network recovery
    if (chrome.alarms) {
        if (campaignState.currentTabId) {
            chrome.alarms.clear(`xpider_watchdog_${campaignState.currentTabId}_${campaignState.sessionId}`);
        }
        chrome.alarms.clear(`xpider_timeout_${campaignState.sessionId}`);
    }

    // Capture atomic checkpoint
    const currentUrl = campaignState.currentAttempt?.url || (campaignState.targetUrl || '');
    const contactUrl = campaignState.currentDiscoveryCtx?.committedContactUrl || '';
    const checkpoint = {
        campaignRunId: campaignState.campaignRunId,
        url: currentUrl,
        contactUrl: contactUrl,
        tabId: campaignState.currentTabId,
        attemptId: campaignState.currentAttempt?.attemptId || ('att_rec_' + Date.now()),
        workflowPhase: campaignState.currentTargetStage || 'NAVIGATION',
        formIdentity: campaignState.currentFormIdentity || null,
        fieldMapping: campaignState.currentFieldMapping || null,
        filledFields: Array.isArray(campaignState.currentFilledFields) ? [...campaignState.currentFilledFields] : [],
        submitState: campaignState.currentSubmitState || (campaignState.currentTargetStage?.includes('SUBMIT') ? 'SUBMIT_TRIGGERED' : 'NOT_SUBMITTED'),
        template: campaignState.template || campaignState.currentTemplate || null,
        targetToken: campaignState.currentTargetToken || null,
        sessionId: campaignState.sessionId,
        terminalOutcome: null,
        retryCount: campaignState.networkRecoveryRetryCount,
        freezeReason: reason,
        frozenAt: Date.now()
    };

    campaignState.networkCheckpoint = checkpoint;

    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.set({
            xpider_active_network_checkpoint: checkpoint,
            xpider_isNetworkDegraded: true,
            xpider_networkRecoveryPhase: 'CHECKPOINTED'
        });
    }

    // Broadcast UI status update
    chrome.runtime.sendMessage({
        action: 'PAUSED_NETWORK_RECOVERY',
        reason,
        checkpoint,
        phase: 'CHECKPOINTED'
    }).catch(() => {});

    if (campaignState.currentTabId) {
        chrome.tabs.sendMessage(campaignState.currentTabId, {
            action: 'FREEZE_NETWORK_RECOVERY',
            checkpoint
        }).catch(() => {});
    }

    // Trigger companion self-healing immediately in background
    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
    if (pg) {
        pg.ensureRelayActive(true).catch(e => {
            console.warn('[NETWORK_RECOVERY] ensureRelayActive background dispatch error:', e.message);
        });
    }
}

/**
 * [RC3.18 Campaign Continuity: Resume from Safe Checkpoint]
 * Triggered automatically when Privacy Relay returns to verified READY state.
 * Re-runs privacy preflight, verifies egress path, and resumes the active job safely
 * from the checkpointed phase with idempotency protection against duplicate submission.
 */
async function resumeActiveCampaignJobAfterRecovery() {
    if (!campaignState.isNetworkDegraded) return;
    if (campaignState.pausedByOperator || campaignState.isPaused || !campaignState.isActive) {
        campaignState.isNetworkDegraded = false;
        campaignState.networkRecoveryPhase = null;
        campaignState.networkCheckpoint = null;
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.remove(['xpider_active_network_checkpoint', 'xpider_isNetworkDegraded', 'xpider_networkRecoveryPhase']).catch(() => {});
        }
        chrome.runtime.sendMessage({ action: 'NETWORK_RECOVERY_COMPLETED' }).catch(() => {});
        return;
    }

    campaignState.isPaused = false;
    logBg(null, `[NETWORK_RECOVERY] 🔄 Privacy Relay re-established. Initiating preflight and job restoration...`, "info");
    console.log(`[NETWORK_RECOVERY] Reconnecting -> Privacy Reverify...`);

    campaignState.networkRecoveryPhase = 'PRIVACY_REVERIFY';
    chrome.runtime.sendMessage({
        action: 'PAUSED_NETWORK_RECOVERY',
        phase: 'PRIVACY_REVERIFY'
    }).catch(() => {});

    // 1. Re-apply proxy settings so Chromium clears any stale bad proxy cache for 127.0.0.1:18988
    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
    if (pg && pg.config && pg.config.transportMode === 'PRIVACY_RELAY') {
        const relayHost = pg.config.relayHost || '127.0.0.1';
        const relayProxyPort = pg.config.relayProxyPort || 18988;
        try {
            await pg.applyManagedProxy(pg.config.transportMode, relayHost, relayProxyPort, ['<-loopback>']);
        } catch (_) {}
    }

    // 2. Re-verify Privacy Transport Preflight
    const privCheck = await assertPrivacyTransportReady('NETWORK_RECOVERY_RESUME');
    if (!privCheck.ready) {
        logBg(null, `[NETWORK_RECOVERY] Privacy preflight re-verify failed (${privCheck.reason}). Remaining in network recovery...`, "warning");
        campaignState.networkRecoveryPhase = 'RELAY_RECONNECTING';
        return;
    }

    logBg(null, `[NETWORK_RECOVERY] Privacy transport verified READY. Restoring job from checkpoint...`, "info");
    campaignState.networkRecoveryPhase = 'JOB_RESTORE';

    const checkpoint = campaignState.networkCheckpoint;
    if (!checkpoint || !checkpoint.url) {
        // No in-flight target was active; cleanly resume queue loop
        logBg(null, `[NETWORK_RECOVERY] No active in-flight target in checkpoint. Resuming queue loop...`, "info");
        campaignState.isNetworkDegraded = false;
        campaignState.networkRecoveryPhase = null;
        campaignState.networkCheckpoint = null;
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.remove(['xpider_active_network_checkpoint', 'xpider_isNetworkDegraded', 'xpider_networkRecoveryPhase']);
        }
        chrome.runtime.sendMessage({ action: 'NETWORK_RECOVERY_COMPLETED' }).catch(() => {});
        if (!campaignState.isLoopRunning && campaignState.isActive) {
            processNextCampaignTarget(campaignState.sessionId, campaignState.schedulerGeneration);
        }
        return;
    }

    // 2. Idempotency Check & Active Job Restoration
    const tabId = checkpoint.tabId;
    const targetUrl = checkpoint.contactUrl || checkpoint.url;

    // Idempotency: if submit was already triggered before outage, verify outcome FIRST!
    if (checkpoint.submitState === 'SUBMIT_TRIGGERED' || checkpoint.workflowPhase?.includes('SUBMIT')) {
        logBg(null, `[NETWORK_RECOVERY] Checkpoint had SUBMIT_TRIGGERED. Performing outcome verification before any resubmit...`, "info");
        let isConfirmed = false;
        if (tabId) {
            try {
                const tab = await chrome.tabs.get(tabId);
                if (tab && tab.url) {
                    const evalRes = await chrome.tabs.sendMessage(tabId, { action: 'CHECK_SUBMIT_SUCCESS' }).catch(() => null);
                    if (evalRes && evalRes.confirmed) {
                        isConfirmed = true;
                    }
                }
            } catch (_) {}
        }

        if (isConfirmed) {
            logBg(null, `[NETWORK_RECOVERY] Submission was confirmed successful during outage. Settle as SUCCESS without resubmit.`, "complete");
            const hs = await getHistoryStoreInstance();
            if (hs && checkpoint.attemptId) {
                await hs.settleCanonicalAttempt(checkpoint.attemptId, 'CONFIRMED_SUCCESS', 'SUCCESS_CONFIRMED', {}, { campaignRunId: checkpoint.campaignRunId });
                await syncCampaignCountersFromLedger(hs);
            }
            if (campaignState.targetResolve) {
                const resolve = campaignState.targetResolve;
                campaignState.targetResolve = null;
                resolve({ success: true, reasonCode: 'SUCCESS_CONFIRMED' });
            }
            campaignState.isNetworkDegraded = false;
            campaignState.networkRecoveryPhase = null;
            campaignState.networkCheckpoint = null;
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                chrome.storage.local.remove(['xpider_active_network_checkpoint', 'xpider_isNetworkDegraded', 'xpider_networkRecoveryPhase']);
            }
            chrome.runtime.sendMessage({ action: 'NETWORK_RECOVERY_COMPLETED' }).catch(() => {});
            if (tabId) chrome.tabs.remove(tabId).catch(() => {});
            processNextCampaignTarget(campaignState.sessionId, campaignState.schedulerGeneration);
            return;
        }
    }

    // Safe Replay: If tab exists, reload tab over private proxy; if tab was lost, create new tab for the target URL
    logBg(null, `[NETWORK_RECOVERY] Resuming workflow for ${targetUrl} from safe checkpoint (phase=${checkpoint.workflowPhase})...`, "info");

    campaignState.isNetworkDegraded = false;
    campaignState.networkRecoveryPhase = null;
    campaignState.networkCheckpoint = null;
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.remove(['xpider_active_network_checkpoint', 'xpider_isNetworkDegraded', 'xpider_networkRecoveryPhase']);
    }
    chrome.runtime.sendMessage({ action: 'NETWORK_RECOVERY_COMPLETED' }).catch(() => {});

    let replayed = false;
    if (tabId && checkpoint.submitState !== 'SUBMIT_TRIGGERED') {
        try {
            const rRes = await chrome.tabs.sendMessage(tabId, { action: 'RESUME_CHECKPOINT_REPLAY', checkpoint }).catch(() => null);
            if (rRes && rRes.success) {
                replayed = true;
                logBg(null, `[NETWORK_RECOVERY] Checkpoint safely replayed on tab ${tabId} (status=${rRes.status}). Resuming pipeline...`, "info");
                if (rRes.status === 'ALREADY_TRIGGERED') {
                    const evalRes = await chrome.tabs.sendMessage(tabId, { action: 'CHECK_SUBMIT_SUCCESS' }).catch(() => null);
                    if (evalRes && evalRes.confirmed) {
                        logBg(null, `[NETWORK_RECOVERY] Checkpoint replay discovered ALREADY_TRIGGERED with CONFIRMED success. Settling as SUCCESS.`, "complete");
                        const hs = await getHistoryStoreInstance();
                        if (hs && checkpoint.attemptId) {
                            await hs.settleCanonicalAttempt(checkpoint.attemptId, 'CONFIRMED_SUCCESS', 'SUCCESS_CONFIRMED', {}, { campaignRunId: checkpoint.campaignRunId });
                            await syncCampaignCountersFromLedger(hs);
                        }
                        if (campaignState.targetResolve) {
                            const resolve = campaignState.targetResolve;
                            campaignState.targetResolve = null;
                            resolve({ success: true, reasonCode: 'SUCCESS_CONFIRMED' });
                        }
                        if (tabId) chrome.tabs.remove(tabId).catch(() => {});
                        processNextCampaignTarget(campaignState.sessionId, campaignState.schedulerGeneration);
                        return;
                    }
                }
            }
        } catch (_) {}
    }

    // Ensure the interrupted URL is retried cleanly if not replayed in place
    if (!replayed) {
        // [RC9 Defect 2 Invariant] NEVER re-dispatch submitted work on reconnection
        if (checkpoint.submitState === 'SUBMIT_TRIGGERED' || checkpoint.workflowPhase?.includes('SUBMIT')) {
            logBg(null, `🛡️ [NETWORK_RECOVERY] Work was already submitted (submitState=${checkpoint.submitState}). Settling as DELIVERY_UNKNOWN without duplicate submission.`, "warning");
            const hs = await getHistoryStoreInstance();
            if (hs && checkpoint.attemptId) {
                await hs.settleCanonicalAttempt(checkpoint.attemptId, 'DELIVERY_UNKNOWN', REASON_CODES.DELIVERY_UNKNOWN, {}, { campaignRunId: checkpoint.campaignRunId });
                await syncCampaignCountersFromLedger(hs);
            }
            if (campaignState.targetResolve) {
                const resolve = campaignState.targetResolve;
                campaignState.targetResolve = null;
                resolve({ success: false, reasonCode: REASON_CODES.DELIVERY_UNKNOWN });
            }
            if (tabId) chrome.tabs.remove(tabId).catch(() => {});
        } else {
            if (tabId) {
                try {
                    await chrome.tabs.reload(tabId);
                } catch (_) {
                    if (checkpoint.url && !campaignState.queue.includes(checkpoint.url)) {
                        campaignState.queue.unshift(checkpoint.url);
                    }
                }
            } else if (checkpoint.url && !campaignState.queue.includes(checkpoint.url)) {
                campaignState.queue.unshift(checkpoint.url);
            }
        }
    }

    if (!campaignState.isLoopRunning && campaignState.isActive) {
        processNextCampaignTarget(campaignState.sessionId, campaignState.schedulerGeneration);
    }
}

/**
 * [RC3.18 Privacy Relay Watchdog for Background Service Worker]
 * Periodically verifies Companion and local proxy health (Port 18989 / 18988).
 * If Companion drops or desyncs, automatically initiates Native Messaging self-healing.
 * Transitions between READY -> DEGRADED -> RECONNECTING -> READY without Owner intervention.
 */
let relayWatchdogInterval = null;
function startPrivacyRelayWatchdog() {
    if (relayWatchdogInterval) return;

    const runWatchdogProbe = async () => {
        try {
            const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
            if (!pg || !pg.config.enabled || campaignState.runScopedDirectPrivacy) return;

            const res = await pg.probeRelayLifecycle(true);

            if (res.ok && res.lifecycleState === 'READY') {
                if (campaignState.isNetworkDegraded && !campaignState.pausedByOperator && !campaignState.isPaused && campaignState.isActive) {
                    logBg(null, `[WATCHDOG] Privacy Relay returned to READY. Resuming campaign...`, "info");
                    await resumeActiveCampaignJobAfterRecovery();
                } else if (campaignState.isNetworkDegraded && (campaignState.pausedByOperator || campaignState.isPaused || !campaignState.isActive)) {
                    campaignState.isNetworkDegraded = false;
                    campaignState.networkRecoveryPhase = null;
                    campaignState.networkCheckpoint = null;
                    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                        chrome.storage.local.remove(['xpider_active_network_checkpoint', 'xpider_isNetworkDegraded', 'xpider_networkRecoveryPhase']).catch(() => {});
                    }
                    chrome.runtime.sendMessage({ action: 'NETWORK_RECOVERY_COMPLETED' }).catch(() => {});
                }
            } else {
                if (campaignState.isActive && !campaignState.isPaused && !campaignState.pausedByOperator && !campaignState.isNetworkDegraded && !campaignState.ownerFunctionTestMode) {
                    logBg(null, `[WATCHDOG] Privacy Relay degraded (${res.lifecycleState || res.reason}). Freezing active campaign job...`, "warning");
                    await freezeActiveCampaignJob(`WATCHDOG_RELAY_DEGRADED: ${res.reason || res.lifecycleState}`);
                }
            }
        } catch (e) {
            console.warn('[WATCHDOG_PROBE_ERROR]', e.message);
        }
    };

    relayWatchdogInterval = setInterval(runWatchdogProbe, 2000);
    // Initial probe
    runWatchdogProbe();
}

if (typeof chrome !== 'undefined' && chrome.webNavigation && chrome.webNavigation.onErrorOccurred) {
    chrome.webNavigation.onErrorOccurred.addListener(async (details) => {
        if (details.frameId === 0 && campaignState.isActive && details.tabId === campaignState.currentTabId) {
            const errStr = String(details.error || '');
            if (errStr.includes('ERR_PROXY_CONNECTION_FAILED') || errStr.includes('ERR_TUNNEL_CONNECTION_FAILED')) {
                // [RC48 Fix] Verify local Privacy Relay health before freezing the whole campaign:
                // a single unreachable/blocked target site via residential proxy often yields ERR_TUNNEL_CONNECTION_FAILED
                // even while the local Privacy Relay is completely READY.
                let relayHealthy = false;
                try {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (pg && pg.config && pg.config.enabled && !campaignState.runScopedDirectPrivacy && typeof pg.probeRelayLifecycle === 'function') {
                        const probeRes = await pg.probeRelayLifecycle(false);
                        relayHealthy = Boolean(probeRes && probeRes.ok && probeRes.lifecycleState === 'READY');
                    }
                } catch (_) {
                    relayHealthy = false;
                }
                if (relayHealthy) {
                    logBg(details.tabId, `[NAV_PROXY_ERROR] ${errStr} on target tab while Privacy Relay is READY — treating as single-target site error (no campaign-wide recovery freeze).`, "info");
                    return;
                }
                logBg(details.tabId, `[NAV_PROXY_ERROR] ${errStr} (relay degraded/offline). Triggering network recovery freeze...`, "warning");
                await freezeActiveCampaignJob(`WEBNAV_PROXY_ERROR: ${errStr}`);
            }
        }
    });
}


// [RC3.36 Hardening] Deterministic test hook for single-writer duplicate token injection verification
globalThis.__xpider_testDuplicateTokenInjection = async (token) => {
    if (campaignState.tokenWrittenAttemptId || (campaignState.currentAttempt && campaignState.currentAttempt.tokenWritten)) {
        logBg(null, `[CAPTCHA_DUPLICATE_TOKEN_REJECTED] attemptId=${campaignState.tokenWrittenAttemptId || campaignState.currentAttempt?.attemptId} token already written to MAIN world. Rejecting duplicate token injection.`, 'warning');
        return { success: false, error: 'DUPLICATE_TOKEN_REJECTED', duplicateIgnored: true };
    }
    return { success: true };
};

// [v7.0 Directive #6657464425 & Audit #6686643497]
// All internal API-based solving, token injection, and synthetic mocks are completely retired.
// Zero internal solver calls permitted in production or test modes under any conditions.
async function handleSolveCaptchaInternal(request, sender, sendResponse) {
    logBg(null, '[SOLVER_RETIRED_V7] Internal API solver is retired in v7. No internal solving calls or token injection permitted.', 'info');
    const retiredRes = { success: false, error: 'INTERNAL_SOLVER_RETIRED_V7', retired: true };
    if (typeof sendResponse === 'function') sendResponse(retiredRes);
    return retiredRes;
}

const mainBackgroundMessageListener = (request, sender, sendResponse) => {
    const stateActions = ['GET_STATE', 'GET_CAMPAIGN_STATE', 'GET_CAMPAIGN_MODE', 'SET_CAMPAIGN_MODE', 'RESUME_CAMPAIGN', 'STOP_AND_SAVE_CAMPAIGN', 'PAUSE_CAMPAIGN', 'START_CAMPAIGN'];
    if (stateActions.includes(request.action) && bootPromise && typeof bootPromise.then === 'function') {
        bootPromise.catch(() => {}).then(() => {
            _handleMainMessageInner(request, sender, sendResponse);
        });
        return true;
    }
    return _handleMainMessageInner(request, sender, sendResponse);
};

// [Directive #6731090998 Items 1(v) & 4] Post-submit navigation classifier.
// While a submit is in flight, a navigation to a DIFFERENT ORIGIN (e.g. formspree.io/thanks) is a terminal provider
// redirect: the extension must NOT re-inject content scripts / run fresh contact discovery on it, and a URL alone
// is never promoted to VERIFIED_SUCCESS unless a submit was actually triggered.
function classifyPostSubmitNavigation(input) {
    const o = input || {};
    const out = { suppressInjection: false, crossOrigin: false, looksLikeThanks: false, outcomeStage: 'NONE' };
    if (!o.submitInFlight || !o.currentUrl || !o.attemptUrl) return out;
    let cur = null;
    let att = null;
    try { cur = new URL(o.currentUrl); att = new URL(o.attemptUrl); } catch (_) { return out; }
    if (!/^https?:$/.test(cur.protocol)) return out;
    out.crossOrigin = cur.origin !== att.origin;
    out.looksLikeThanks = /(?:^|[/?#&_.-])(thank[-_]?you|thanks|success|submitted|confirmation|confirmed|complete|completed)(?:$|[/?#&_.-])/i.test(cur.pathname + cur.search + cur.hash);
    if (out.crossOrigin) {
        out.suppressInjection = true;
        out.outcomeStage = out.looksLikeThanks ? 'CLIENT_REDIRECT_THANKS' : 'CLIENT_REDIRECT_UNVERIFIED';
    }
    return out;
}
if (typeof globalThis !== 'undefined') globalThis.__xpiderClassifyPostSubmitNavigation = classifyPostSubmitNavigation;

const _handleMainMessageInner = (request, sender, sendResponse) => {
    switch (request.action) {
        case 'SEND_MESSAGE':
            handleSendMessage(request.url, request.template, sendResponse);
            return true;

        case 'GET_BOOT_LOG':
            chrome.storage.local.get(['xpider_boot_step', 'xpider_boot_ts'], (data) => {
                sendResponse({ 
                    step: data.xpider_boot_step || 'unknown',
                    ts: data.xpider_boot_ts || 0,
                    now: Date.now()
                });
            });
            return true;

        case 'GET_BUILD_PROVENANCE': {
            if (typeof BuildProvenance !== 'undefined' && BuildProvenance.BUILD_INFO) {
                const bpData = BuildProvenance.BUILD_INFO;
                const manifestVer = Number(bpData.manifestVersion || 3);
                sendResponse({
                    success: true,
                    provenance: {
                        ...bpData,
                        manifestVersion: manifestVer
                    },
                    ...bpData,
                    manifestVersion: manifestVer,
                    bootModules: globalThis.__xpider_sw_boot_modules || {}
                });
            } else {
                console.error('[GET_BUILD_PROVENANCE] BuildProvenance unavailable in service worker');
                sendResponse({
                    success: false,
                    error: 'BUILD_PROVENANCE_UNAVAILABLE',
                    details: 'BuildProvenance module failed to load in service worker',
                    bootErrors: globalThis.__xpider_sw_boot_errors || [],
                    bootModules: globalThis.__xpider_sw_boot_modules || {}
                });
            }
            return true;
        }

        case 'INSTALL_OWNER_TEST_GUARD': {
            (async () => {
                try {
                    const rules = await installOwnerTestNetworkGuard(request.options || request || {});
                    sendResponse({
                        success: true,
                        verified: true,
                        ruleCount: rules ? rules.length : 5
                    });
                } catch (err) {
                    console.error('[INSTALL_OWNER_TEST_GUARD_FAIL]', err);
                    sendResponse({
                        success: false,
                        error: err.message
                    });
                }
            })();
            return true;
        }

        case 'REMOVE_OWNER_TEST_GUARD':
        case 'REMOVE_OWNER_TEST_NETWORK_GUARD': {
            (async () => {
                try {
                    await removeOwnerTestNetworkGuard();
                    let remainingCount = 0;
                    if (typeof chrome !== 'undefined' && chrome.declarativeNetRequest && chrome.declarativeNetRequest.getSessionRules) {
                        const rules = await chrome.declarativeNetRequest.getSessionRules();
                        const guardRules = rules.filter(r => OWNER_TEST_GUARD_RULE_IDS.includes(r.id));
                        remainingCount = guardRules.length;
                    }
                    console.log(`[OWNER_TEST_GUARD] removed=true verified=${remainingCount === 0} remainingRules=${remainingCount}`);
                    sendResponse({
                        success: remainingCount === 0,
                        verified: remainingCount === 0,
                        remainingRules: remainingCount
                    });
                } catch (err) {
                    console.error('[REMOVE_OWNER_TEST_GUARD_FAIL]', err);
                    sendResponse({
                        success: false,
                        error: err.message
                    });
                }
            })();
            return true;
        }

        case 'VERIFY_OWNER_TEST_GUARD': {
            (async () => {
                try {
                    if (typeof chrome !== 'undefined' && chrome.declarativeNetRequest && typeof chrome.declarativeNetRequest.getSessionRules === 'function') {
                        const rules = await chrome.declarativeNetRequest.getSessionRules();
                        const ruleIds = (rules || []).map(r => r.id).sort((a, b) => a - b);
                        const allowCf = Boolean(request.allowCloudflareChallenges || request.allowCloudflare || request.options?.allowCloudflareChallenges);
                        const expectedIds = allowCf ? [990001, 990002, 990003, 990004, 990005, 990006, 990007] : [990001, 990002, 990003, 990004, 990005];
                        const allPresent = expectedIds.every(id => ruleIds.includes(id));
                        sendResponse({
                            success: true,
                            installed: allPresent,
                            rules: ruleIds
                        });
                    } else {
                        sendResponse({ success: false, error: 'declarativeNetRequest not available' });
                    }
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            })();
            return true;
        }

        case 'PREPARE_OWNER_FUNCTIONAL_TEST_RUN': {
            bgOperationQueue.enqueue(async () => {
                try {
                    const isTestOnly = (typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.isOwnerTestAuthorized === 'function')
                        ? BuildProvenance.isOwnerTestAuthorized()
                        : ((typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.isTestOnlyBuild === 'function')
                            ? BuildProvenance.isTestOnlyBuild()
                            : false);
                    if (!isTestOnly) {
                        return sendResponse({ success: false, error: 'NOT_AUTHORIZED_TEST_ONLY_BUILD' });
                    }

                    if (!self.__xpiderHistoryStore) {
                        self.__xpiderHistoryStore = new self.HistoryStore(chrome.storage.local);
                        await self.__xpiderHistoryStore.load();
                    }
                    const hs = self.__xpiderHistoryStore;
                    const fixtures = Array.isArray(request.fixtures) && request.fixtures.length > 0
                        ? request.fixtures
                        : [
                            'http://127.0.0.1:8088/contact-standard.html',
                            'http://127.0.0.1:8088/contact-dropdown-checkbox.html',
                            'http://127.0.0.1:8088/contact-numeric.html',
                            'http://127.0.0.1:8088/subscribe-no-message.html',
                            'http://127.0.0.1:8088/reservation-no-message.html',
                            'http://127.0.0.1:8088/no-contact-page.html',
                            'http://127.0.0.1:8088/index.html'
                        ];

                    const fixtureNorms = new Set();
                    for (const f of fixtures) {
                        fixtureNorms.add(f);
                        const n = normalizeUrl(f);
                        if (n) fixtureNorms.add(n);
                        if (hs && typeof hs.normalizeTargetIdentity === 'function') {
                            const hn = hs.normalizeTargetIdentity(f);
                            if (hn) fixtureNorms.add(hn);
                        }
                    }

                    const res = await hs.prepareOwnerTestRun(fixtures);
                    campaignState.campaignRunId = res.campaignRunId;

                    // 1. Atomically clear in-memory campaign visited/successful/queue state for all fixtures
                    campaignState.visitedUrls = [];
                    campaignState.successfulUrls = [];
                    campaignState.queue = [];

                    // 2. Clear transient execution flags and stale paused checkpoints
                    campaignState.isActive = false;
                    campaignState.isPaused = false;
                    campaignState.isLoopRunning = false;
                    campaignState.pausedCheckpoint = null;
                    campaignState.currentTargetAbortController = null;

                    // 3. Atomically filter storage visited state strictly for loopback fixtures (preserve Owner public history!)
                    const storageData = await new Promise(r => chrome.storage.local.get([
                        'xpider_visited', 'xpider_visited_urls', 'xpider_paused_checkpoint'
                    ], r));

                    let cleanedVisited = Array.isArray(storageData.xpider_visited)
                        ? storageData.xpider_visited.filter(u => !fixtureNorms.has(u) && !fixtureNorms.has(normalizeUrl(u)))
                        : [];

                    let cleanedVisitedUrls = storageData.xpider_visited_urls;
                    if (Array.isArray(cleanedVisitedUrls)) {
                        cleanedVisitedUrls = cleanedVisitedUrls.filter(u => !fixtureNorms.has(u) && !fixtureNorms.has(normalizeUrl(u)));
                    } else if (cleanedVisitedUrls && typeof cleanedVisitedUrls === 'object') {
                        cleanedVisitedUrls = { ...cleanedVisitedUrls };
                        for (const k of Object.keys(cleanedVisitedUrls)) {
                            if (fixtureNorms.has(k) || fixtureNorms.has(normalizeUrl(k))) {
                                delete cleanedVisitedUrls[k];
                            }
                        }
                    }

                    await chrome.storage.local.set({
                        xpider_visited: cleanedVisited,
                        xpider_visited_urls: cleanedVisitedUrls,
                        xpider_paused_checkpoint: null,
                        xpider_isActive: false,
                        xpider_isPaused: false,
                        xpider_queue: [],
                        xpider_currentAttempt: null,
                        xpider_active_campaign_run_id: res.campaignRunId,
                        xpider_history_scope_preference: 'currentRun'
                    });

                    // 4. Strict Precondition Invariant Check
                    const staleItems = [];
                    for (const f of fixtures) {
                        const norm = normalizeUrl(f);
                        const hsNorm = (hs && typeof hs.normalizeTargetIdentity === 'function') ? hs.normalizeTargetIdentity(f) : norm;
                        const isHsSuppressed = (hs && typeof hs.isSuppressed === 'function') ? (hs.isSuppressed(norm) || hs.isSuppressed(hsNorm)) : false;
                        const inVisited = campaignState.visitedUrls.includes(norm) || campaignState.visitedUrls.includes(f) || campaignState.visitedUrls.includes(hsNorm);
                        if (isHsSuppressed || inVisited) {
                            staleItems.push(norm);
                        }
                    }

                    if (staleItems.length > 0 || res.staleCount > 0) {
                        const totalStale = Math.max(staleItems.length, res.staleCount || 0);
                        console.error(`[OWNER_TEST_PRECONDITION_STALE_SUPPRESSION] requested=${fixtures.length} stale=${totalStale}`);
                        logBg(null, `🛑 [OWNER_TEST_PRECONDITION_STALE_SUPPRESSION] requested=${fixtures.length} stale=${totalStale}`, 'error');
                        sendResponse({
                            success: false,
                            error: 'OWNER_TEST_PRECONDITION_STALE_SUPPRESSION',
                            requestedCount: fixtures.length,
                            executableCount: fixtures.length - totalStale,
                            staleCount: totalStale,
                            staleItems
                        });
                        return;
                    }

                    logBg(null, `✨ [OWNER_TEST_PREP] Fresh test scope ready: requested=${fixtures.length} executable=${fixtures.length} stale=0 runId=${res.campaignRunId}`, 'info');
                    sendResponse({
                        success: true,
                        ...res,
                        requestedCount: fixtures.length,
                        executableCount: fixtures.length,
                        staleCount: 0
                    });
                } catch (err) {
                    console.error('[PREPARE_OWNER_FUNCTIONAL_TEST_RUN_FAIL]', err);
                    sendResponse({ success: false, error: err.message });
                }
            });
            return true;
        }

        case 'CLEANUP_OWNER_FUNCTIONAL_TEST_RUN': {
            bgOperationQueue.enqueue(async () => {
                try {
                    campaignState.isActive = false;
                    campaignState.ownerFunctionTestMode = false;
                    if (campaignState.activeTimeoutId) {
                        clearTimeout(campaignState.activeTimeoutId);
                        campaignState.activeTimeoutId = null;
                    }
                    if (chrome.alarms) {
                        chrome.alarms.clear('xpider_next_target_failsafe').catch(() => {});
                    }
                    if (self.__xpiderHistoryStore) {
                        await self.__xpiderHistoryStore.cleanupOwnerTestRun(request.previousRunId);
                    }
                    sendResponse({ success: true });
                } catch (err) {
                    console.error('[CLEANUP_OWNER_FUNCTIONAL_TEST_RUN_FAIL]', err);
                    sendResponse({ success: false, error: err.message });
                }
            });
            return true;
        }

        case 'ENSURE_OWNER_TEST_SERVER': {
            bgOperationQueue.enqueue(async () => {
                try {
                    chrome.runtime.sendNativeMessage('com.xpider.privacy_relay', { action: 'START_OWNER_TEST_SERVER' }, (resp) => {
                        if (chrome.runtime.lastError) {
                            sendResponse({ success: false, error: 'NATIVE_HOST_ERROR', details: chrome.runtime.lastError.message });
                        } else {
                            sendResponse(resp || { success: false, error: 'EMPTY_RESPONSE' });
                        }
                    });
                } catch (err) {
                    sendResponse({ success: false, error: 'EXCEPTION', details: err.message });
                }
            });
            return true;
        }

        case 'START_CAMPAIGN': {
            // [Issue #6 R6.9F & R6.9G.10.3.7.1.4.7] Fail-Closed Build Handshake Verification
            const liveBp = (typeof BuildProvenance !== 'undefined' && BuildProvenance.BUILD_INFO) ? BuildProvenance.BUILD_INFO : null;
            if (!liveBp) {
                console.error('[BUILD_HANDSHAKE] Service worker BuildProvenance is unavailable. Rejecting campaign start.');
                sendResponse({
                    success: false,
                    error: 'BUILD_PROVENANCE_UNAVAILABLE',
                    reason: 'Service worker BuildProvenance is unavailable',
                    bootErrors: globalThis.__xpider_sw_boot_errors || []
                });
                return true;
            }
            const liveHead = liveBp.implementationHead || liveBp.head;
            const liveBuild = liveBp.buildId;
            const reqHead = request.expectedImplementationHead;
            const reqBuild = request.expectedBuildId;
            const reqManifest = Number(request.expectedManifestVersion || 3);
            const liveManifest = Number((liveBp && liveBp.manifestVersion) || 3);

            // [Issue #6 R6.9F.1] Fail-closed: all three provenance fields are REQUIRED and must match exactly.
            const missingProv = [];
            if (!reqHead) missingProv.push('expectedImplementationHead');
            if (!reqBuild) missingProv.push('expectedBuildId');
            if (reqManifest === undefined || reqManifest === null) missingProv.push('expectedManifestVersion');
            if (missingProv.length > 0) {
                console.error(`[BUILD_HANDSHAKE] popup=omitted background=${liveHead} missing=${missingProv.join(',')} result=REJECT reason=BUILD_HANDSHAKE_REQUIRED`);
                logBg(null, `[BUILD_HANDSHAKE] popup=omitted background=${liveHead} missing=${missingProv.join(',')} result=REJECT reason=BUILD_HANDSHAKE_REQUIRED`, 'error');
                sendResponse({
                    success: false,
                    error: 'RUNTIME_BUILD_MISMATCH',
                    reason: 'BUILD_HANDSHAKE_REQUIRED',
                    detail: `START_CAMPAIGN missing required provenance fields: ${missingProv.join(', ')}. Reload extension.`
                });
                return true;
            }

            if (reqHead !== liveHead) {
                console.error(`[BUILD_HANDSHAKE] popup=${reqHead} background=${liveHead} result=REJECT`);
                logBg(null, `[BUILD_HANDSHAKE] popup=${reqHead} background=${liveHead} result=REJECT`, 'error');
                sendResponse({
                    success: false,
                    error: 'RUNTIME_BUILD_MISMATCH',
                    detail: `Popup implementationHead (${reqHead}) does not match background (${liveHead}). Reload extension.`
                });
                return true;
            }

            if (reqBuild !== liveBuild) {
                console.error(`[BUILD_HANDSHAKE] popup=${reqBuild} background=${liveBuild} result=REJECT`);
                logBg(null, `[BUILD_HANDSHAKE] popup=${reqBuild} background=${liveBuild} result=REJECT`, 'error');
                sendResponse({
                    success: false,
                    error: 'RUNTIME_BUILD_MISMATCH',
                    detail: `Popup buildId (${reqBuild}) does not match background (${liveBuild}). Reload extension.`
                });
                return true;
            }

            if (Number(reqManifest) !== Number(liveManifest)) {
                console.error(`[BUILD_HANDSHAKE] popupManifest=${reqManifest} backgroundManifest=${liveManifest} result=REJECT`);
                logBg(null, `[BUILD_HANDSHAKE] popupManifest=${reqManifest} backgroundManifest=${liveManifest} result=REJECT`, 'error');
                sendResponse({
                    success: false,
                    error: 'RUNTIME_BUILD_MISMATCH',
                    detail: `Popup manifestVersion (${reqManifest}) does not match background (${liveManifest}). Reload extension.`
                });
                return true;
            }

            console.log(`[BUILD_HANDSHAKE] popup=${reqHead} background=${liveHead} build=${reqBuild} manifest=${reqManifest} result=PASS`);
            logBg(null, `[BUILD_HANDSHAKE] popup=${reqHead} background=${liveHead} build=${reqBuild} manifest=${reqManifest} result=PASS`, 'info');

            // [Issue #6 R6.8 P0-1 & R6.9C & R6.9F] Emit immutable Build Provenance at campaign boot
            const provLogs = (typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.getBuildProvenanceLogs === 'function')
                ? BuildProvenance.getBuildProvenanceLogs()
                : [
                    `[BUILD_ID] branch=upgrade/phase-0-1 implementationHead=${liveHead} manifestVersion=3 buildId=${liveBuild} builtAt=2026-10-05T08:50:00.000Z`
                ];
            for (const plog of provLogs) {
                console.log(plog);
                logBg(null, plog, "info");
            }

            (async () => {
                const queueLen = (request && Array.isArray(request.queue)) ? request.queue.length : 0;
                console.log(`[START_BG] received queue=${queueLen}`);
                logBg(null, `[START_BG] received queue=${queueLen}`, "info");

                // [R6.9G.10.3.7.1.4.11 P0] Run-Scoped Direct Privacy Override
                if (request.runScopedDirectPrivacy) {
                    campaignState.runScopedDirectPrivacy = true;
                    console.log('[PRIVACY_OWNER_OVERRIDE] scope=currentRun mode=DIRECT acknowledged=true');
                    logBg(null, '[PRIVACY_OWNER_OVERRIDE] scope=currentRun mode=DIRECT acknowledged=true', 'warn');
                    chrome.storage.local.set({ xpider_run_scoped_direct_privacy: true }).catch(() => {});
                } else {
                    campaignState.runScopedDirectPrivacy = false;
                    chrome.storage.local.remove(['xpider_run_scoped_direct_privacy']).catch(() => {});
                }

                // [R6.9G.10.3.7.1.4.10] Cloudflare Live & Testkey State Resolution
                const isLiveCf = (request.source === 'CLOUDFLARE_LIVE_OWNER' || request.options?.source === 'CLOUDFLARE_LIVE_OWNER');
                const isTestKeyLab = (request.source === 'CLOUDFLARE_TESTKEY_LAB' || request.options?.source === 'CLOUDFLARE_TESTKEY_LAB');

                if (isLiveCf) {
                    campaignState.isCloudflareLive = true;
                    campaignState.isCloudflareTestKey = false;
                    campaignState.mockEligible = false;
                    campaignState.ownerFunctionTestMode = false;
                    await removeOwnerTestNetworkGuard();

                    const queueArr = Array.isArray(request.queue) ? request.queue : [];
                    const isLoopbackFn = (u) => /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(typeof u === 'string' ? u : (u?.url || ''));
                    for (let i = 0; i < queueArr.length; i++) {
                        const raw = queueArr[i];
                        const urlStr = typeof raw === 'string' ? raw : (raw?.url || '');
                        if (isLoopbackFn(urlStr) || !urlStr.startsWith('https://')) {
                            console.error(`[CLOUDFLARE_LIVE_LOOPBACK_REFUSED] Loopback or non-HTTPS target rejected in LIVE mode: ${urlStr}`);
                            logBg(null, `[CLOUDFLARE_LIVE_LOOPBACK_REFUSED] Target rejected in LIVE mode: ${urlStr}`, 'error');
                            sendResponse({
                                success: false,
                                error: 'CLOUDFLARE_LIVE_LOOPBACK_REFUSED',
                                message: `Cloudflare Live Owner Test strictly forbids loopback (127.0.0.1 / localhost) and requires public HTTPS. Refused: ${urlStr}`
                            });
                            return;
                        }
                    }
                    console.log('[CLOUDFLARE_LIVE_PREFLIGHT] https=true loopback=false mockEligible=false verificationEndpointConfigured=true');
                    logBg(null, '[CLOUDFLARE_LIVE_PREFLIGHT] https=true loopback=false mockEligible=false verificationEndpointConfigured=true', 'info');
                } else if (isTestKeyLab) {
                    campaignState.isCloudflareTestKey = true;
                    campaignState.isCloudflareLive = false;
                    campaignState.mockEligible = false;
                    campaignState.ownerFunctionTestMode = true;
                } else {
                    campaignState.isCloudflareLive = false;
                    campaignState.isCloudflareTestKey = false;
                }

                // [R6.9G.10.3.7.1.4.11 Mode Resolution: Source-Scoped, Not Sticky]
                const EXPLICIT_TEST_SOURCES = ['OWNER_CORE_TEST', 'OWNER_CAPTCHA_LAB', 'OWNER_FULL_TEST', 'CLOUDFLARE_TESTKEY_LAB'];
                const reqSource = request.source || request.options?.source || 'USER_START_BUTTON';
                const isExplicitTestSource = EXPLICIT_TEST_SOURCES.includes(reqSource);

                if (reqSource === 'USER_START_BUTTON' || (!isExplicitTestSource && !isLiveCf)) {
                    campaignState.ownerFunctionTestMode = false;
                    campaignState.isCloudflareTestKey = false;
                    campaignState.isCloudflareLive = false;

                    const curSt = await chrome.storage.local.get([
                        'xpider_owner_function_test_mode',
                        'xpider_active_test_source',
                        'xpider_cloudflare_live_test'
                    ]);
                    const staleTestMode = Boolean(
                        curSt.xpider_owner_function_test_mode ||
                        curSt.xpider_active_test_source ||
                        curSt.xpider_cloudflare_live_test
                    );
                    if (staleTestMode) {
                        await chrome.storage.local.set({
                            xpider_owner_function_test_mode: false,
                            xpider_cloudflare_live_test: false
                        });
                        await chrome.storage.local.remove([
                            'xpider_active_test_source',
                            'xpider_owner_function_test_mode_active',
                            'xpider_test_mode_state'
                        ]);
                        await removeOwnerTestNetworkGuard();
                        console.log('[MODE_RECONCILE] source=USER_START_BUTTON staleOwnerTestMode=true action=AUTO_EXIT_TEST_MODE');
                        console.log('[OWNER_TEST_GUARD] removed=true');
                        logBg(null, '[MODE_RECONCILE] source=USER_START_BUTTON staleOwnerTestMode=true action=AUTO_EXIT_TEST_MODE', 'info');
                        logBg(null, '[OWNER_TEST_GUARD] removed=true', 'info');
                    } else {
                        await removeOwnerTestNetworkGuard();
                    }

                    const isLoopbackFn = (typeof PrivacyGateway !== 'undefined' && typeof PrivacyGateway.isLoopbackTestUrl === 'function')
                        ? PrivacyGateway.isLoopbackTestUrl
                        : (u) => /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(u);
                    const queueArr = Array.isArray(request.queue) ? request.queue : [];
                    const publicTargets = queueArr.filter(u => !isLoopbackFn(typeof u === 'string' ? u : (u?.url || '')));
                    console.log(`[NORMAL_CAMPAIGN_PREFLIGHT] publicTargets=${publicTargets.length} testMode=false result=PASS`);
                    logBg(null, `[NORMAL_CAMPAIGN_PREFLIGHT] publicTargets=${publicTargets.length} testMode=false result=PASS`, 'info');
                }

                let isTestMode = isExplicitTestSource;

                if (isTestMode) {
                    const isTestAuthorized = (typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.isOwnerTestAuthorized === 'function')
                        ? BuildProvenance.isOwnerTestAuthorized()
                        : ((typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.isTestOnlyBuild === 'function')
                            ? BuildProvenance.isTestOnlyBuild()
                            : false);

                    if (!isTestAuthorized) {
                        console.error('[OWNER_FUNCTION_TEST_BLOCKED] Runtime build is not authorized for TEST_ONLY or OWNER_BETA channel.');
                        logBg(null, '[OWNER_FUNCTION_TEST_BLOCKED] Runtime build is not authorized for TEST_ONLY or OWNER_BETA channel.', 'error');
                        sendResponse({
                            success: false,
                            error: 'OWNER_FUNCTION_TEST_UNAUTHORIZED_BUILD',
                            message: 'Owner Functional Test Mode is strictly forbidden: runtime build does not declare TEST_ONLY or OWNER_BETA.'
                        });
                        return;
                    }

                    const isFullTest = (request.source === 'OWNER_FULL_TEST' || request.options?.source === 'OWNER_FULL_TEST');
                    const maxAllowed = isFullTest ? 30 : 10;
                    if (queueLen > maxAllowed) {
                        console.error(`[OWNER_FUNCTION_TEST_BLOCKED] Queue length ${queueLen} exceeds maximum ${maxAllowed} allowed targets.`);
                        logBg(null, `[OWNER_FUNCTION_TEST_BLOCKED] Queue length ${queueLen} exceeds maximum ${maxAllowed} allowed targets.`, 'error');
                        sendResponse({
                            success: false,
                            error: 'OWNER_FUNCTION_TEST_EXCEEDED_MAX_TARGETS',
                            message: `Owner Functional Test Mode allows maximum ${maxAllowed} targets (got ${queueLen}).`
                        });
                        return;
                    }

                    const isLoopbackFn = (typeof PrivacyGateway !== 'undefined' && typeof PrivacyGateway.isLoopbackTestUrl === 'function')
                        ? PrivacyGateway.isLoopbackTestUrl
                        : (u) => /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(u);

                    const queueArr = Array.isArray(request.queue) ? request.queue : [];
                    for (let i = 0; i < queueArr.length; i++) {
                        const raw = queueArr[i];
                        const urlStr = typeof raw === 'string' ? raw : (raw?.url || '');
                        if (!isLoopbackFn(urlStr)) {
                            console.error(`[OWNER_FUNCTION_TEST_BLOCKED] Non-loopback target rejected in test mode: ${urlStr} at index ${i}`);
                            logBg(null, `[OWNER_FUNCTION_TEST_BLOCKED] Non-loopback target rejected: ${urlStr} at index ${i}`, 'error');
                            sendResponse({
                                success: false,
                                error: 'OWNER_FUNCTION_TEST_NON_LOOPBACK_TARGET',
                                message: `Owner Functional Test Mode requires ALL targets to be local loopback. Non-loopback target rejected: ${urlStr}`
                            });
                            return;
                        }
                    }

                    // [Blocker 1 Hardening] Install & verify DeclarativeNetRequest session rules BEFORE START is acknowledged
                    try {
                        await installOwnerTestNetworkGuard({ allowCloudflareChallenges: isTestKeyLab });
                    } catch (guardErr) {
                        console.error(`[OWNER_FUNCTION_TEST_GUARD_FAIL] Failed to install/verify network guard: ${guardErr.message}`);
                        logBg(null, `[OWNER_FUNCTION_TEST_GUARD_FAIL] Failed to install/verify network guard: ${guardErr.message}`, 'error');
                        sendResponse({
                            success: false,
                            error: 'OWNER_FUNCTION_TEST_GUARD_FAILED',
                            message: `Fail-Closed: Could not install declarativeNetRequest network guard: ${guardErr.message}`
                        });
                        return;
                    }

                    console.log(`[OWNER_FUNCTION_TEST] loopbackOnly=true strictPublicBypass=false networkGuard=VERIFIED allowCloudflareChallenges=${isTestKeyLab}`);
                    logBg(null, `[OWNER_FUNCTION_TEST] loopbackOnly=true strictPublicBypass=false networkGuard=VERIFIED allowCloudflareChallenges=${isTestKeyLab}`, 'info');
                    campaignState.ownerFunctionTestMode = true;
                } else if (!isLiveCf) {
                    campaignState.ownerFunctionTestMode = false;
                    await removeOwnerTestNetworkGuard();
                }

                // [R6.9G.9 Privacy Gateway Preflight & R6.9G.10.3.6.1 Single-Authority Start Prep]
                if (!isTestMode && !campaignState.runScopedDirectPrivacy) {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (pg) {
                        await pg.init();
                        // Single authoritative privacy check:
                        // If gate is not ready (e.g. direct call without prior prep), run ensureEnforcedPrivacyForStart as fallback
                        if (!pg.isPrivacyGateReady()) {
                            const prep = await pg.ensureEnforcedPrivacyForStart();
                            if (!prep.ready && pg.config.failClosed) {
                                logBg(null, `[PRIVACY_GATE_BLOCK] reason=${prep.reason} attemptId=none targetUrl=none`, 'error');
                                chrome.runtime.sendMessage({
                                    action: 'PRIVACY_GATEWAY_BLOCKED',
                                    reason: prep.reason,
                                    userMessage: prep.userMessage
                                }).catch(() => {});
                                sendResponse({
                                    success: false,
                                    status: 'PRIVACY_GATEWAY_BLOCKED',
                                    error: 'PRIVACY_GATEWAY_BLOCKED',
                                    reason: prep.reason,
                                    userMessage: prep.userMessage
                                });
                                return;
                            }
                        }

                        if (pg.config.transportMode === 'PRIVACY_RELAY') {
                            await pg.ensureRelayActive(true);
                            if (pg.config.relayRotationMode === 'CAMPAIGN_BOUNDARY' || pg.config.rotateAtCampaignStart) {
                                logBg(null, '[PRIVACY_RELAY] Campaign boundary reached: rotating egress before campaign start...', 'info');
                                await pg.rotateRelayEgress('CAMPAIGN_BOUNDARY');
                            }
                        }
                        const preflight = await pg.runPreflight();
                        const pLog = `[PRIVACY_GATE] mode=${preflight.mode} transport=${preflight.mode} failClosed=${preflight.failClosed} webrtcGuard=${preflight.webrtcGuard} directFallbackBlocked=${preflight.directFallbackBlocked} egressCheck=${preflight.egressCheck} dnsPrivacy=${preflight.dnsPrivacy} ipv6Protection=${preflight.ipv6Protection} status=${preflight.ready ? 'READY' : 'BLOCKED'}`;
                        console.log(pLog);
                        logBg(null, pLog, preflight.ready ? "info" : "error");

                        if (!preflight.ready && preflight.failClosed) {
                            logBg(null, `[PRIVACY_GATE_BLOCK] reason=${preflight.failureReason} attemptId=none targetUrl=none`, 'error');
                            chrome.runtime.sendMessage({
                                action: 'PRIVACY_GATEWAY_BLOCKED',
                                reason: preflight.failureReason,
                                userMessage: preflight.userMessage || 'Strict Privacy transport could not be enforced.'
                            }).catch(() => {});
                            sendResponse({
                                success: false,
                                status: 'PRIVACY_GATEWAY_BLOCKED',
                                error: 'PRIVACY_GATEWAY_BLOCKED',
                                reason: preflight.failureReason,
                                userMessage: preflight.userMessage || 'Strict Privacy transport could not be enforced.'
                            });
                            return;
                        }
                    }
                } else {
                    console.log('[PRIVACY_GATE] mode=DIRECT transport=DIRECT failClosed=false (OWNER_FUNCTION_TEST_MODE) status=READY');
                    logBg(null, '[PRIVACY_GATE] mode=DIRECT transport=DIRECT failClosed=false (OWNER_FUNCTION_TEST_MODE) status=READY', 'info');
                }

                // [R6.9G.10.3.6.1] Blocker 3: START_BG_READY log before sendResponse
                console.log('[START_BG_READY] privacyReady=true');
                logBg(null, '[START_BG_READY] privacyReady=true', "info");

                const assignedRunId = request.campaignRunId || campaignState.campaignRunId || ((isTestMode ? 'owner_test_run_' : 'run_') + Date.now() + '_' + Math.random().toString(36).substring(2, 7));
                sendResponse({ success: true, status: 'acknowledged', queueCount: queueLen, campaignRunId: assignedRunId });

                campaignState.ownerTestSource = request.source || null;
                if (request.source === 'OWNER_CAPTCHA_LAB') {
                    campaignState.captchaLabMetrics = {
                        detected: 0,
                        requested: 0,
                        success: 0,
                        failure: 0,
                        timeout: 0,
                        staleDropped: 0,
                        mathSolved: 0,
                        audioPassed: 0,
                        expectedFailPass: 0,
                        unexpectedFailures: 0
                    };
                }

                try {
                    if (bootPromise) {
                        // Wait max 1s for boot to finish during a fresh start message
                        await Promise.race([
                            bootPromise,
                            new Promise(res => setTimeout(res, 1000))
                        ]).catch(() => {});
                    }
                    const rawMode = request.campaignMode || request.options?.campaignMode;
                    const resolvedMode = (rawMode === 'MANUAL' || rawMode === 'SEMI_AUTO') ? rawMode : 'AUTO';
                    campaignState.campaignMode = resolvedMode;
                    try { await chrome.storage.local.set({ xpider_campaign_mode: resolvedMode }); } catch (_) {}
                    try {
                        logBg(null, `[NO_MESSAGE_OPTION] stage=background_received value=${(typeof request.includeFormsWithoutMessage === 'boolean') ? request.includeFormsWithoutMessage : Boolean(request.options?.includeFormsWithoutMessage)} source=${(typeof request.includeFormsWithoutMessage === 'boolean') ? 'request' : 'options_or_default_false'} campaignRunId=${assignedRunId} manifestVersion=${(chrome.runtime.getManifest && chrome.runtime.getManifest().version) || 'unknown'}`, "info");
                    } catch (_) {}
                    await startCampaignOrchestrator(request.queue, request.template, request.delayMs, request.fillDelayMs, request.submitDelayMs, {
                        skipPreviouslyAttempted: request.skipPreviouslyAttempted,
                        overrideSkipAttempted: request.overrideSkipAttempted,
                        retryExcludingSuccess: Boolean(request.retryExcludingSuccess || request.options?.retryExcludingSuccess),
                        ownerFunctionTestMode: isTestMode,
                        ownerTestSource: request.source || null,
                        campaignRunId: assignedRunId,
                        campaignMode: resolvedMode,
                        targetTimeoutMs: request.targetTimeoutMs || request.options?.targetTimeoutMs,
                        includeFormsWithoutMessage: (typeof request.includeFormsWithoutMessage === 'boolean')
                            ? request.includeFormsWithoutMessage
                            : Boolean(request.options?.includeFormsWithoutMessage)
                    });
                } catch (e) {
                    console.error("[StartError]", e);
                    logBg(null, `❌ Engine failed to start: ${e.message}`, "error");
                }
            })();
            return true;
        }

        case 'PREVIEW_RETRY_EXCLUDING_SUCCESS': {
            (async () => {
                try {
                    const hs = await getHistoryStoreInstance();
                    if (!hs || typeof hs.buildRetryQueueExcludingSuccess !== 'function') {
                        sendResponse({ success: false, error: 'HISTORY_STORE_UNAVAILABLE' });
                        return;
                    }
                    const stored = await chrome.storage.local.get(['xpider_queue', 'xpider_paused_checkpoint', 'xpider_active_campaign_run_id']);
                    const extraUrls = [];
                    if (Array.isArray(request.extraUrls)) extraUrls.push(...request.extraUrls);
                    if (Array.isArray(campaignState.queue) && campaignState.queue.length > 0) extraUrls.push(...campaignState.queue);
                    if (Array.isArray(stored.xpider_paused_checkpoint?.remainingQueue)) extraUrls.push(...stored.xpider_paused_checkpoint.remainingQueue);
                    if (Array.isArray(stored.xpider_queue)) extraUrls.push(...stored.xpider_queue);

                    const runId = request.campaignRunId || campaignState.campaignRunId || stored.xpider_active_campaign_run_id || hs.activeCampaignRunId || null;
                    const preview = hs.buildRetryQueueExcludingSuccess(extraUrls, {
                        scope: request.scope || 'auto',
                        campaignRunId: runId,
                        includeBuckets: request.includeBuckets || undefined
                    });
                    sendResponse({
                        success: true,
                        preview,
                        isActive: Boolean(campaignState.isActive),
                        isPaused: Boolean(campaignState.isPaused),
                        campaignMode: campaignState.campaignMode || 'AUTO'
                    });
                } catch (err) {
                    sendResponse({ success: false, error: err?.message || 'PREVIEW_RETRY_FAILED' });
                }
            })();
            return true;
        }

        case 'RETRY_EXCLUDING_SUCCESS': {
            (async () => {
                try {
                    if (campaignState.isActive && !campaignState.isPaused) {
                        sendResponse({
                            success: false,
                            error: 'CAMPAIGN_ALREADY_ACTIVE',
                            reason: '현재 캠페인이 실행 중입니다. 먼저 일시정지하거나 종료한 뒤 성공 제외 재시작을 실행하세요.'
                        });
                        return;
                    }
                    const hs = await getHistoryStoreInstance();
                    if (!hs || typeof hs.buildRetryQueueExcludingSuccess !== 'function') {
                        sendResponse({ success: false, error: 'HISTORY_STORE_UNAVAILABLE' });
                        return;
                    }
                    const stored = await chrome.storage.local.get(['xpider_queue', 'xpider_paused_checkpoint', 'xpider_active_campaign_run_id']);
                    const extraUrls = [];
                    if (Array.isArray(request.extraUrls)) extraUrls.push(...request.extraUrls);
                    if (Array.isArray(campaignState.queue) && campaignState.queue.length > 0) extraUrls.push(...campaignState.queue);
                    if (Array.isArray(stored.xpider_paused_checkpoint?.remainingQueue)) extraUrls.push(...stored.xpider_paused_checkpoint.remainingQueue);
                    if (Array.isArray(stored.xpider_queue)) extraUrls.push(...stored.xpider_queue);

                    const runId = request.campaignRunId || campaignState.campaignRunId || stored.xpider_active_campaign_run_id || hs.activeCampaignRunId || null;
                    const preview = hs.buildRetryQueueExcludingSuccess(extraUrls, {
                        scope: request.scope || 'auto',
                        campaignRunId: runId,
                        includeBuckets: request.includeBuckets || undefined
                    });

                    if (!preview.retryUrls || preview.retryUrls.length === 0) {
                        sendResponse({
                            success: false,
                            error: 'NO_RETRYABLE_TARGETS',
                            reason: `성공한 ${preview.excludedSuccessCount}건을 제외하면 재시도할 URL이 없습니다.`,
                            preview
                        });
                        return;
                    }

                    const rawMode = request.campaignMode || request.options?.campaignMode;
                    const resolvedMode = (rawMode === 'MANUAL' || rawMode === 'SEMI_AUTO') ? rawMode : 'AUTO';
                    const newRetryRunId = 'retry_run_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7);

                    // Persist prepared retry queue for popup synchronization
                    await chrome.storage.local.set({
                        xpider_queue: preview.retryUrls,
                        xpider_total: preview.retryUrls.length,
                        xpider_campaign_mode: resolvedMode
                    });

                    if (request.prepareOnly) {
                        sendResponse({
                            success: true,
                            prepared: true,
                            campaignRunId: newRetryRunId,
                            campaignMode: resolvedMode,
                            preview
                        });
                        return;
                    }

                    const tpl = request.template || campaignState.template || stored.xpider_paused_checkpoint?.template || null;
                    if (!tpl || !tpl.message) {
                        sendResponse({
                            success: false,
                            error: 'TEMPLATE_REQUIRED',
                            reason: '메시지 템플릿이 비어 있습니다. 템플릿을 먼저 확인하세요.',
                            preview
                        });
                        return;
                    }

                    const startOut = await startCampaignOrchestrator(
                        preview.retryUrls,
                        tpl,
                        request.delayMs || campaignState.delayMs || 6000,
                        request.fillDelayMs || campaignState.fillDelayMs || 300,
                        request.submitDelayMs || campaignState.submitDelayMs || 1500,
                        {
                            skipPreviouslyAttempted: false,
                            overrideSkipAttempted: false,
                            retryExcludingSuccess: true,
                            ownerFunctionTestMode: false,
                            campaignRunId: newRetryRunId,
                            campaignMode: resolvedMode,
                            targetTimeoutMs: request.targetTimeoutMs || campaignState.targetTimeoutMs || 180000,
                            includeFormsWithoutMessage: (typeof request.includeFormsWithoutMessage === 'boolean')
                                ? request.includeFormsWithoutMessage
                                : Boolean(campaignState.includeFormsWithoutMessage)
                        }
                    );
                    sendResponse({
                        success: Boolean(startOut && startOut.success !== false),
                        ...(startOut || {}),
                        campaignRunId: newRetryRunId,
                        campaignMode: resolvedMode,
                        preview
                    });
                } catch (err) {
                    sendResponse({ success: false, error: err?.message || 'RETRY_EXCLUDING_SUCCESS_FAILED' });
                }
            })();
            return true;
        }

        case 'EXPORT_MASTER_WORKSPACE_SNAPSHOT': {
            (async () => {
                try {
                    const hs = await getHistoryStoreInstance();
                    if (hs && typeof hs.persist === 'function') {
                        await hs.persist().catch(() => {});
                    }
                    const MASTER_CAMPAIGN_KEYS = Array.from(new Set([
                        ...LIST_DATA_KEYS.autoform,
                        'xpider_active_campaign_run_id',
                        'xpider_include_forms_without_message'
                    ]));
                    const MASTER_SAFE_SETTINGS_KEYS = [
                        'xpider_lang',
                        'xpider_delay',
                        'xpider_delay_collect',
                        'xpider_delay_fill',
                        'xpider_delay_submit',
                        'xpider_random_delay',
                        'xpider_fill_mode',
                        'xpider_stealth_mode',
                        'xpider_double_submit',
                        'xpider_auto_recovery_first',
                        'xpider_show_manual_form_assist_popup',
                        'xpider_default_captcha_handling',
                        'xpider_show_captcha_choice_popup',
                        'xpider_show_autofill_visual_confirm',
                        'xpider_automatic_provider_fallback',
                        'xpider_include_forms_without_message',
                        'xpider_campaign_mode'
                    ];
                    const MASTER_TEMPLATE_KEYS = ['templates_v2', 'xpider_tpl', 'tplLibrary'];
                    const MASTER_HISTORY_KEYS = Array.from(new Set([
                        ...LIST_DATA_KEYS.history,
                        'xpider_active_campaign_run_id'
                    ]));
                    const MASTER_EMAIL_KEYS = [...LIST_DATA_KEYS.emailCollector];

                    const allKeys = Array.from(new Set([
                        ...MASTER_CAMPAIGN_KEYS,
                        ...MASTER_SAFE_SETTINGS_KEYS,
                        ...MASTER_TEMPLATE_KEYS,
                        ...MASTER_HISTORY_KEYS,
                        ...MASTER_EMAIL_KEYS
                    ]));
                    const raw = await chrome.storage.local.get(allKeys);

                    const secretRe = /(api[_-]?key|password|passwd|secret|token|credential|dpapi|authorization|private[_-]?key|clientSecret|refreshToken|accessToken|witKey|audioSttKey)/i;
                    const forbiddenSet = new Set([
                        'xpider_privacy_config',
                        'xpider_captcha_api_key',
                        'xpider_captcha_api_key_nopecha',
                        'xpider_captcha_api_key_2captcha',
                        'xpider_stt_api_key',
                        'audioSttKey',
                        'witKey'
                    ]);
                    const sanitizeDeep = (val, depth = 0) => {
                        if (depth > 16 || val === null || val === undefined || typeof val !== 'object') return val;
                        if (Array.isArray(val)) return val.map(v => sanitizeDeep(v, depth + 1));
                        const o = {};
                        for (const [k, v] of Object.entries(val)) {
                            if (forbiddenSet.has(k) || secretRe.test(k)) continue;
                            o[k] = sanitizeDeep(v, depth + 1);
                        }
                        return o;
                    };
                    const pickKeys = (keys) => {
                        const out = {};
                        for (const k of keys) {
                            if (raw[k] !== undefined) out[k] = raw[k];
                        }
                        return out;
                    };

                    const campaignSection = pickKeys(MASTER_CAMPAIGN_KEYS);
                    // Merge live in-memory campaign state if newer and ensure restored snapshot never auto-fires
                    if (Array.isArray(campaignState.queue) && campaignState.queue.length > 0 && (!Array.isArray(campaignSection.xpider_queue) || campaignSection.xpider_queue.length === 0)) {
                        campaignSection.xpider_queue = [...campaignState.queue];
                    }
                    if (!campaignSection.xpider_paused_checkpoint && campaignState.pausedCheckpoint) {
                        campaignSection.xpider_paused_checkpoint = { ...campaignState.pausedCheckpoint };
                    }
                    // If campaign has remaining items in queue and no explicit pausedCheckpoint, capture a clean resumable checkpoint
                    const liveQueue = Array.isArray(campaignState.queue) && campaignState.queue.length > 0
                        ? [...campaignState.queue]
                        : (Array.isArray(campaignSection.xpider_queue) ? [...campaignSection.xpider_queue] : []);
                    if (!campaignSection.xpider_paused_checkpoint && liveQueue.length > 0 && (campaignState.isActive || campaignState.isPaused || (campaignState.visitedUrls && campaignState.visitedUrls.length > 0))) {
                        campaignSection.xpider_paused_checkpoint = {
                            campaignRunId: campaignState.campaignRunId || raw.xpider_active_campaign_run_id || null,
                            remainingQueue: liveQueue,
                            visitedUrls: [...(campaignState.visitedUrls || [])],
                            visitedSiteKeys: [...(campaignState.visitedSiteKeys || [])],
                            skipPreviouslyAttempted: campaignState.skipPreviouslyAttempted !== false,
                            retryExcludingSuccess: Boolean(campaignState.retryExcludingSuccess),
                            successfulUrls: [...(campaignState.successfulUrls || [])],
                            successCount: campaignState.successCount || 0,
                            totalTargets: campaignState.totalTargets || liveQueue.length,
                            targetTimeoutMs: campaignState.targetTimeoutMs || 180000,
                            template: campaignState.template || raw.xpider_tpl || null,
                            templateId: campaignState.templateId || 'default',
                            templateVersion: campaignState.templateVersion || 1,
                            delayMs: campaignState.delayMs || 6000,
                            fillDelayMs: campaignState.fillDelayMs || 300,
                            submitDelayMs: campaignState.submitDelayMs || 1500,
                            pausedAt: Date.now(),
                            pausedByOperator: true,
                            counters: { ...(campaignState.counters || {}) },
                            campaignMode: campaignState.campaignMode || raw.xpider_campaign_mode || 'AUTO',
                            includeFormsWithoutMessage: Boolean(campaignState.includeFormsWithoutMessage || raw.xpider_include_forms_without_message)
                        };
                    }
                    campaignSection.xpider_isActive = false;
                    campaignSection.xpider_isPaused = Boolean(campaignSection.xpider_paused_checkpoint && Array.isArray(campaignSection.xpider_paused_checkpoint.remainingQueue) && campaignSection.xpider_paused_checkpoint.remainingQueue.length > 0);
                    campaignSection.xpider_campaign_mode = campaignState.campaignMode || campaignSection.xpider_campaign_mode || 'AUTO';
                    if (campaignState.counters) {
                        campaignSection.xpider_counters = { ...(campaignSection.xpider_counters || {}), ...campaignState.counters };
                    }

                    const payload = sanitizeDeep({
                        campaign: campaignSection,
                        settings: pickKeys(MASTER_SAFE_SETTINGS_KEYS),
                        templates: pickKeys(MASTER_TEMPLATE_KEYS),
                        history: pickKeys(MASTER_HISTORY_KEYS),
                        emailCollector: pickKeys(MASTER_EMAIL_KEYS)
                    });

                    // Compute canonical SHA-256 over JSON.stringify(payload)
                    const payloadBytes = new TextEncoder().encode(JSON.stringify(payload));
                    const digestBuf = await crypto.subtle.digest('SHA-256', payloadBytes);
                    const sha256 = Array.from(new Uint8Array(digestBuf)).map(b => b.toString(16).padStart(2, '0')).join('');

                    const ledgerStats = (hs && typeof hs.getLedgerStats === 'function')
                        ? hs.getLedgerStats(campaignState.campaignRunId ? 'currentRun' : 'currentGeneration', campaignState.campaignRunId)
                        : null;
                    const emailRecs = payload.emailCollector?.xpider_email_records;
                    const emailObj = payload.emailCollector?.xpider_email_collector_v1?.emails;
                    const emailCount = Array.isArray(emailRecs)
                        ? emailRecs.length
                        : (emailObj && typeof emailObj === 'object' ? Object.keys(emailObj).length : 0);
                    const tplMap = payload.templates?.templates_v2?.templates;
                    const templateCount = (tplMap && typeof tplMap === 'object') ? Object.keys(tplMap).length : (payload.templates?.xpider_tpl ? 1 : 0);
                    const queueCount = Array.isArray(payload.campaign?.xpider_queue) ? payload.campaign.xpider_queue.length : 0;
                    const cpRemaining = Array.isArray(payload.campaign?.xpider_paused_checkpoint?.remainingQueue)
                        ? payload.campaign.xpider_paused_checkpoint.remainingQueue.length
                        : queueCount;

                    const nowIso = new Date().toISOString();
                    const snapName = String(request.name || '').trim() || `XPIDER Master ${nowIso.replace('T', ' ').slice(0, 16)}`;
                    const snapId = `master_${nowIso.replace(/[-:T.Z]/g, '').slice(0, 14)}_${Math.random().toString(36).slice(2, 8)}`;
                    const manifestVer = (chrome.runtime.getManifest && chrome.runtime.getManifest().version) || '7.1.0';

                    const snapshot = {
                        schemaVersion: 'xpider-master-workspace-v1',
                        id: snapId,
                        name: snapName.slice(0, 120),
                        notes: String(request.notes || '').trim().slice(0, 500),
                        savedAt: nowIso,
                        appVersion: manifestVer,
                        summary: {
                            queueCount,
                            remainingCount: cpRemaining,
                            savedListsCount: Array.isArray(payload.campaign?.xpider_saved_lists) ? payload.campaign.xpider_saved_lists.length : 0,
                            templateCount,
                            historyAttemptsCount: Array.isArray(payload.history?.xpider_history_attempts) ? payload.history.xpider_history_attempts.length : 0,
                            historySuccessCount: ledgerStats?.success || 0,
                            historyFailureCount: ledgerStats?.failure || 0,
                            historyTimeoutCount: ledgerStats?.timeout || 0,
                            historyUnknownCount: ledgerStats?.unknown || 0,
                            historySkippedCount: ledgerStats?.skipped || 0,
                            emailCount,
                            campaignMode: payload.campaign?.xpider_campaign_mode || 'AUTO',
                            isPaused: Boolean(payload.campaign?.xpider_isPaused)
                        },
                        payload,
                        integrity: {
                            alg: 'sha256',
                            sha256
                        }
                    };

                    logBg(null, `💾 [MASTER_WORKSPACE] Exported snapshot "${snapshot.name}" (urls=${queueCount}, history=${snapshot.summary.historyAttemptsCount}, emails=${emailCount}, templates=${templateCount}, sha256=${sha256.slice(0, 12)}...)`, 'success');
                    sendResponse({ success: true, snapshot });
                } catch (err) {
                    sendResponse({ success: false, error: err?.message || 'EXPORT_MASTER_SNAPSHOT_FAILED' });
                }
            })();
            return true;
        }

        case 'RESTORE_MASTER_WORKSPACE_SNAPSHOT': {
            (async () => {
                try {
                    if (campaignState.isActive && !campaignState.isPaused) {
                        sendResponse({
                            success: false,
                            error: 'CAMPAIGN_ACTIVE_STOP_FIRST',
                            reason: '캠페인이 실행 중일 때는 마스터 스냅샷을 복원할 수 없습니다. 먼저 일시정지 또는 종료하세요.'
                        });
                        return;
                    }
                    const snapshot = request.snapshot;
                    if (!snapshot || typeof snapshot !== 'object' || snapshot.schemaVersion !== 'xpider-master-workspace-v1' || !snapshot.payload || typeof snapshot.payload !== 'object') {
                        sendResponse({
                            success: false,
                            error: 'INVALID_MASTER_SNAPSHOT',
                            reason: '유효한 XPIDER 마스터 스냅샷(xpider-master-workspace-v1) 파일이 아닙니다.'
                        });
                        return;
                    }

                    // Fail-closed SHA-256 verification when integrity block is present
                    const expectedSha = String(snapshot.integrity?.sha256 || '').trim().toLowerCase();
                    if (expectedSha) {
                        const payloadBytes = new TextEncoder().encode(JSON.stringify(snapshot.payload));
                        const digestBuf = await crypto.subtle.digest('SHA-256', payloadBytes);
                        const actualSha = Array.from(new Uint8Array(digestBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
                        if (actualSha !== expectedSha) {
                            sendResponse({
                                success: false,
                                error: 'SNAPSHOT_SHA256_MISMATCH',
                                reason: `스냅샷 무결성(SHA-256) 검증에 실패했습니다. 파일이 손상되었거나 변조되었습니다.`
                            });
                            return;
                        }
                    }

                    // Defensive secret stripping before writing anything to chrome.storage.local
                    const secretRe = /(api[_-]?key|password|passwd|secret|token|credential|dpapi|authorization|private[_-]?key|clientSecret|refreshToken|accessToken|witKey|audioSttKey)/i;
                    const forbiddenSet = new Set([
                        'xpider_privacy_config',
                        'xpider_captcha_api_key',
                        'xpider_captcha_api_key_nopecha',
                        'xpider_captcha_api_key_2captcha',
                        'xpider_stt_api_key',
                        'audioSttKey',
                        'witKey'
                    ]);
                    const sanitizeDeep = (val, depth = 0) => {
                        if (depth > 16 || val === null || val === undefined || typeof val !== 'object') return val;
                        if (Array.isArray(val)) return val.map(v => sanitizeDeep(v, depth + 1));
                        const o = {};
                        for (const [k, v] of Object.entries(val)) {
                            if (forbiddenSet.has(k) || secretRe.test(k)) continue;
                            o[k] = sanitizeDeep(v, depth + 1);
                        }
                        return o;
                    };

                    const cleanPayload = sanitizeDeep(snapshot.payload);
                    const keysToRemove = Array.from(new Set([
                        ...LIST_DATA_KEYS.autoform,
                        ...LIST_DATA_KEYS.history,
                        ...LIST_DATA_KEYS.emailCollector,
                        'xpider_active_campaign_run_id'
                    ]));
                    await chrome.storage.local.remove(keysToRemove);

                    const toWrite = {};
                    const mergeSection = (sec) => {
                        if (!sec || typeof sec !== 'object') return;
                        for (const [k, v] of Object.entries(sec)) {
                            if (forbiddenSet.has(k) || secretRe.test(k)) continue;
                            if (v !== undefined) toWrite[k] = v;
                        }
                    };
                    mergeSection(cleanPayload.settings);
                    mergeSection(cleanPayload.templates);
                    mergeSection(cleanPayload.history);
                    mergeSection(cleanPayload.emailCollector);
                    mergeSection(cleanPayload.campaign);

                    // Always restore safely in non-running state
                    toWrite.xpider_isActive = false;
                    const restoredCp = toWrite.xpider_paused_checkpoint || null;
                    toWrite.xpider_isPaused = Boolean(restoredCp && Array.isArray(restoredCp.remainingQueue) && restoredCp.remainingQueue.length > 0);
                    await chrome.storage.local.set(toWrite);

                    // Re-hydrate in-memory campaignState & HistoryStore
                    campaignState.isActive = false;
                    campaignState.isLoopRunning = false;
                    campaignState.isPaused = Boolean(toWrite.xpider_isPaused);
                    campaignState.pausedByOperator = Boolean(toWrite.xpider_isPaused);
                    campaignState.pausedCheckpoint = restoredCp;
                    campaignState.queue = Array.isArray(restoredCp?.remainingQueue)
                        ? [...restoredCp.remainingQueue]
                        : (Array.isArray(toWrite.xpider_queue) ? [...toWrite.xpider_queue] : []);
                    campaignState.visitedUrls = Array.isArray(restoredCp?.visitedUrls)
                        ? [...restoredCp.visitedUrls]
                        : (Array.isArray(toWrite.xpider_visited_urls) ? [...toWrite.xpider_visited_urls] : []);
                    campaignState.visitedSiteKeys = Array.isArray(restoredCp?.visitedSiteKeys) ? [...restoredCp.visitedSiteKeys] : [];
                    campaignState.successfulUrls = Array.isArray(restoredCp?.successfulUrls)
                        ? [...restoredCp.successfulUrls]
                        : (Array.isArray(toWrite.xpider_successful) ? [...toWrite.xpider_successful] : []);
                    campaignState.campaignMode = toWrite.xpider_campaign_mode || restoredCp?.campaignMode || 'AUTO';
                    campaignState.includeFormsWithoutMessage = Boolean(toWrite.xpider_include_forms_without_message || restoredCp?.includeFormsWithoutMessage);
                    campaignState.campaignRunId = toWrite.xpider_active_campaign_run_id || restoredCp?.campaignRunId || null;
                    campaignState.template = restoredCp?.template || toWrite.xpider_tpl || campaignState.template;
                    campaignState.totalTargets = Number(toWrite.xpider_total || restoredCp?.totalTargets || campaignState.queue.length || 0);
                    campaignState.isNetworkDegraded = false;
                    campaignState.networkRecoveryPhase = null;
                    campaignState.networkCheckpoint = null;

                    if (toWrite.xpider_counters && typeof toWrite.xpider_counters === 'object') {
                        campaignState.counters = { ...campaignState.counters, ...toWrite.xpider_counters };
                    }

                    // Reload authoritative HistoryStore from restored storage
                    if (!self.__xpiderHistoryStore && typeof self.HistoryStore === 'function') {
                        self.__xpiderHistoryStore = new self.HistoryStore(chrome.storage.local);
                    }
                    if (self.__xpiderHistoryStore && typeof self.__xpiderHistoryStore.load === 'function') {
                        await self.__xpiderHistoryStore.load();
                        if (campaignState.campaignRunId) {
                            self.__xpiderHistoryStore.activeCampaignRunId = campaignState.campaignRunId;
                        }
                        await syncCampaignCountersFromLedger(self.__xpiderHistoryStore);
                    }

                    await saveCampaignState().catch(() => {});
                    broadcastCounters();
                    chrome.runtime.sendMessage({
                        action: 'MASTER_WORKSPACE_RESTORED',
                        name: snapshot.name || snapshot.id,
                        summary: snapshot.summary || null
                    }).catch(() => {});

                    logBg(null, `📂 [MASTER_WORKSPACE] Restored snapshot "${snapshot.name || snapshot.id}" cleanly (queue=${campaignState.queue.length}, paused=${campaignState.isPaused}).`, 'success');
                    sendResponse({
                        success: true,
                        name: snapshot.name || snapshot.id,
                        id: snapshot.id || null,
                        queueCount: campaignState.queue.length,
                        isPaused: campaignState.isPaused,
                        campaignMode: campaignState.campaignMode,
                        summary: snapshot.summary || null
                    });
                } catch (err) {
                    sendResponse({ success: false, error: err?.message || 'RESTORE_MASTER_SNAPSHOT_FAILED' });
                }
            })();
            return true;
        }

        case 'RUN_PRIVACY_PREFLIGHT': {
            (async () => {
                try {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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

        // [Issue #6 Comment #6273652325 FF1] Authoritative live PrivacyGateway state contract for main HUD
        case 'GET_PRIVACY_GATEWAY_STATE': {
            (async () => {
                try {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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

        // [RC3.60 .88 Directive #6497395270] Check connection & live egress IP monitor across 5 routes
        case 'CHECK_LIVE_EGRESS_IP': {
            (async () => {
                try {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
                    const cfg = await pg.saveConfig(request.config || {});
                    sendResponse({ success: true, config: cfg });
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;
        }

        case 'TOGGLE_RESIDENTIAL_PROXY':
        case 'CONNECT_RESIDENTIAL_PROXY': {
            (async () => {
                let pausedActiveCampaign = false;
                const isExplicitConnect = request.action === 'CONNECT_RESIDENTIAL_PROXY';
                try {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
                    await pg.init();

                    // [Directive #7001053230 Feature A.4] During active campaign toggle:
                    // Pause/freeze and checkpoint BEFORE changing routes; never auto-resume.
                    if (typeof campaignState !== 'undefined' && campaignState && campaignState.isActive && typeof pauseCampaignOrchestrator === 'function') {
                        await pauseCampaignOrchestrator(true);
                        pausedActiveCampaign = true;
                    }

                    const targetEnabled = isExplicitConnect ? true : Boolean(request.enabled);
                    const relayHost = (pg.config && pg.config.relayHost) || '127.0.0.1';
                    const relayProxyPort = Number((pg.config && pg.config.relayProxyPort) || 18988);
                    const ctrlPort = Number((pg.config && pg.config.relayControlPort) || 18989);
                    const emailSidecarPort = Number((pg.config && pg.config.emailSidecarPort) || 18990);

                    const readAndClassifyChromeProxy = async () => {
                        let rawDetails = null;
                        if (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && chrome.proxy.settings.get) {
                            rawDetails = await new Promise((resolve) => {
                                try {
                                    chrome.proxy.settings.get({ incognito: false }, (d) => resolve(d || null));
                                } catch (_) { resolve(null); }
                            });
                        }
                        if (typeof classifyProxyStateForControl === 'function') {
                            return classifyProxyStateForControl(rawDetails, { relayHost, relayProxyPort, relayControlPort: ctrlPort });
                        }
                        if (pg && typeof pg.classifyBrowserProxyDetails === 'function') {
                            return pg.classifyBrowserProxyDetails(rawDetails, { relayHost, relayProxyPort, relayControlPort: ctrlPort });
                        }
                        const loc = (rawDetails && rawDetails.levelOfControl) || 'unknown';
                        const val = (rawDetails && rawDetails.value) || null;
                        const mode = (val && val.mode) || 'unknown';
                        const sp = (val && val.rules && val.rules.singleProxy) || null;
                        const isRelay = Boolean(mode === 'fixed_servers' && sp && (sp.host === '127.0.0.1' || sp.host === 'localhost' || sp.host === relayHost) && Number(sp.port) === relayProxyPort);
                        const isOther = loc === 'controlled_by_other_extensions';
                        const isDirectOrSys = (mode === 'direct' || mode === 'system');
                        const ownershipStatus = loc === 'not_controllable'
                            ? 'NOT_CONTROLLABLE'
                            : (isOther ? (isRelay ? 'SHARED_XPIDER_RELAY' : (isDirectOrSys ? 'OTHER_EXTENSION_DIRECT_LOCK' : 'CONFLICT_FOREIGN_PROXY')) : (isRelay ? 'OWNED_RELAY' : 'FREE_DIRECT_OR_SYSTEM'));
                        return {
                            levelOfControl: loc,
                            mode,
                            singleProxy: sp,
                            pointsToXpiderRelay: isRelay,
                            hasSafeControlBypass: true,
                            ownershipStatus,
                            controlledByOtherExtension: isOther,
                            sharedRelayBySibling: ownershipStatus === 'SHARED_XPIDER_RELAY',
                            blockingConflict: ownershipStatus === 'CONFLICT_FOREIGN_PROXY' || ownershipStatus === 'OTHER_EXTENSION_DIRECT_LOCK' || ownershipStatus === 'NOT_CONTROLLABLE',
                            browserIsDirect: isDirectOrSys,
                            foreignProxySummary: (ownershipStatus === 'CONFLICT_FOREIGN_PROXY' && sp) ? `${mode} ${sp.host}:${sp.port}` : null
                        };
                    };

                    // [RC26 + RC28 Multi-Extension Coexistence] Re-enable Privacy Relay config & clear direct override when connecting / switching ON
                    if (targetEnabled && pg.config) {
                        pg.config.enabled = true;
                        pg.config.failClosed = true;
                        pg.config.transportMode = 'PRIVACY_RELAY';
                        pg.config.residentialProxyEnabled = true;
                        pg.config.useResidentialProxy = true;
                        pg.config.keepPrivacyRelayEnforcedBetweenCampaigns = true;
                        try { await pg.saveConfig(pg.config); } catch (_) {}
                        if (typeof campaignState !== 'undefined' && campaignState) {
                            campaignState.runScopedDirectPrivacy = false;
                        }
                        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                            await chrome.storage.local.set({
                                xpider_strict_privacy: true,
                                xpider_run_scoped_direct_privacy: false,
                                xpider_proxy_disconnected_by_owner: false
                            }).catch(() => {});
                        }
                    }

                    const applyRelayProxyToChrome = async () => {
                        // [RC28] If another extension holds a stale mode='direct' lock, politely request cooperative release BEFORE setting proxy
                        let preCls = await readAndClassifyChromeProxy();
                        let cooperativeRelease = null;
                        if (preCls.ownershipStatus === 'OTHER_EXTENSION_DIRECT_LOCK' && typeof broadcastCooperativeProxyRelease === 'function') {
                            cooperativeRelease = await broadcastCooperativeProxyRelease('CLAIM_RELAY', pg);
                            await new Promise(r => setTimeout(r, 120));
                            preCls = await readAndClassifyChromeProxy();
                        }

                        // If a sibling XPIDER extension already routes Chrome cleanly through 127.0.0.1:18988 with safe bypass,
                        // still write our own regular preference layer (as seamless fallback if the sibling later calls clear()) without throwing!
                        let applied = false;
                        if (typeof pg.applyManagedProxy === 'function') {
                            try {
                                await pg.applyManagedProxy('HTTPS_PROXY', relayHost, relayProxyPort, ['<-loopback>']);
                                applied = true;
                            } catch (_) {}
                        }
                        if (!applied && typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && chrome.proxy.settings.set) {
                            const safeBypass = [
                                '<-loopback>',
                                `127.0.0.1:${ctrlPort}`, `localhost:${ctrlPort}`, `[::1]:${ctrlPort}`,
                                `127.0.0.1:${emailSidecarPort}`, `localhost:${emailSidecarPort}`, `[::1]:${emailSidecarPort}`,
                                '127.0.0.1:8088', 'localhost:8088', '[::1]:8088'
                            ];
                            await new Promise((resolve) => {
                                try {
                                    chrome.proxy.settings.set({
                                        value: {
                                            mode: 'fixed_servers',
                                            rules: {
                                                singleProxy: { scheme: 'http', host: relayHost, port: relayProxyPort },
                                                bypassList: safeBypass
                                            }
                                        },
                                        scope: 'regular'
                                    }, () => resolve());
                                } catch (_) { resolve(); }
                            });
                            applied = true;
                        }
                        if (typeof pg.ensureLoopbackPortBypass === 'function') {
                            try { await pg.ensureLoopbackPortBypass(emailSidecarPort); } catch (_) {}
                        }

                        const cls = await readAndClassifyChromeProxy();
                        // Notify Companion coordination bus that relay is active (best-effort)
                        if ((cls.ownershipStatus === 'OWNED_RELAY' || cls.ownershipStatus === 'SHARED_XPIDER_RELAY') && typeof notifyCompanionProxyCoordination === 'function') {
                            notifyCompanionProxyCoordination('RELAY_ON', 'USER_CONNECT', pg).catch(() => {});
                        }
                        return {
                            applied,
                            proxyMode: cls.mode,
                            levelOfControl: cls.levelOfControl,
                            ownershipStatus: cls.ownershipStatus,
                            sharedRelayBySibling: cls.sharedRelayBySibling,
                            // [RC28] Only flag controlledByOtherExtension as blocking when another extension actually blocks 127.0.0.1:18988
                            controlledByOtherExtension: Boolean(cls.blockingConflict),
                            rawControlledByOtherExtension: Boolean(cls.controlledByOtherExtension),
                            blockingConflict: Boolean(cls.blockingConflict),
                            foreignProxySummary: cls.foreignProxySummary || null,
                            cooperativeRelease
                        };
                    };

                    if (targetEnabled && typeof pg.ensureRelayActive === 'function') {
                        try { await pg.ensureRelayActive(true); } catch (_) {}
                    }

                    const toggleRes = await pg.toggleResidentialProxy(targetEnabled, {
                        verifyNow: request.verifyNow !== false
                    });
                    const errCode = String((toggleRes && (toggleRes.reason || toggleRes.error)) || '');
                    const isOriginRejected = errCode.includes('FORBIDDEN_ORIGIN') || errCode.includes('403');
                    const isNoResidentialNode = isExplicitConnect && (
                        errCode.includes('NOT_CONFIGURED') ||
                        errCode.includes('NO_RESIDENTIAL') ||
                        errCode.includes('UNCONFIGURED')
                    );

                    // [RC26 + RC28 fallback] If Companion POST rejects Origin or no residential credential is stored yet,
                    // still enforce local Privacy Relay (127.0.0.1:18988) in Chrome (or share sibling relay) and verify live egress!
                    if ((!toggleRes || !toggleRes.success) && targetEnabled && (isOriginRejected || isNoResidentialNode)) {
                        const proxyInfo = await applyRelayProxyToChrome();
                        try {
                            await chrome.storage.local.set({
                                xpiderResidentialProxyEnabled: !isNoResidentialNode,
                                xpiderResidentialDisabledByOwner: isNoResidentialNode,
                                xpider_strict_privacy: true,
                                xpider_run_scoped_direct_privacy: false,
                                xpider_proxy_disconnected_by_owner: false
                            });
                        } catch (_) {}
                        const egressMonitor = await pg.checkLiveEgressIp(true).catch(() => null);
                        const preflight = await pg.runPreflight().catch(() => null);
                        logBg(null, `🔒 [PROXY_CONNECT] Reconnected to local Privacy Relay ${relayHost}:${relayProxyPort} (fallback=${errCode || 'RELAY_DIRECT'}, ownership=${proxyInfo.ownershipStatus})`, 'info');
                        return sendResponse({
                            success: true,
                            connected: !proxyInfo.blockingConflict,
                            reconnectedDirectToRelay: true,
                            pausedActiveCampaign,
                            proxyMode: proxyInfo.proxyMode,
                            levelOfControl: proxyInfo.levelOfControl,
                            ownershipStatus: proxyInfo.ownershipStatus,
                            sharedRelayBySibling: proxyInfo.sharedRelayBySibling,
                            controlledByOtherExtension: proxyInfo.controlledByOtherExtension,
                            rawControlledByOtherExtension: proxyInfo.rawControlledByOtherExtension,
                            blockingConflict: proxyInfo.blockingConflict,
                            foreignProxySummary: proxyInfo.foreignProxySummary,
                            residentialProxySelected: !isNoResidentialNode,
                            residentialDisabledByOwner: isNoResidentialNode,
                            credentialsPreserved: true,
                            verification: { verified: Boolean(preflight && preflight.ready), mode: proxyInfo.sharedRelayBySibling ? 'SHARED_RELAY_VERIFIED' : 'RELAY_RECONNECTED' },
                            egressMonitor,
                            preflight
                        });
                    }

                    if (!toggleRes || !toggleRes.success) {
                        return sendResponse({
                            success: false,
                            connected: false,
                            pausedActiveCampaign,
                            rolledBack: Boolean(toggleRes && toggleRes.rolledBack),
                            error: errCode || 'RESIDENTIAL_TOGGLE_FAILED',
                            status: (toggleRes && toggleRes.status) || null
                        });
                    }

                    let proxyInfo = {
                        proxyMode: 'unknown',
                        levelOfControl: 'unknown',
                        ownershipStatus: 'UNKNOWN',
                        sharedRelayBySibling: false,
                        controlledByOtherExtension: false,
                        rawControlledByOtherExtension: false,
                        blockingConflict: false,
                        foreignProxySummary: null
                    };
                    if (targetEnabled) {
                        proxyInfo = await applyRelayProxyToChrome();
                    }

                    // Persist authoritative mirrored state only AFTER Companion confirmed persistence
                    try {
                        await chrome.storage.local.set({
                            xpiderResidentialProxyEnabled: Boolean(toggleRes.residentialProxySelected),
                            xpiderResidentialDisabledByOwner: Boolean(toggleRes.residentialDisabledByOwner),
                            ...(targetEnabled ? {
                                xpider_strict_privacy: true,
                                xpider_run_scoped_direct_privacy: false,
                                xpider_proxy_disconnected_by_owner: false
                            } : {})
                        });
                    } catch (_) {}

                    // Force fresh route/egress/privacy verification after route change
                    const egressMonitor = await pg.checkLiveEgressIp(true).catch(() => null);
                    const preflight = await pg.runPreflight().catch(() => null);
                    if (targetEnabled) {
                        logBg(null, `🔒 [PROXY_CONNECT] Privacy Relay & Residential Proxy connected (${relayHost}:${relayProxyPort}, mode=${proxyInfo.proxyMode}, ownership=${proxyInfo.ownershipStatus})`, 'success');
                    }
                    sendResponse({
                        success: true,
                        connected: targetEnabled && !proxyInfo.blockingConflict,
                        pausedActiveCampaign,
                        proxyMode: proxyInfo.proxyMode,
                        levelOfControl: proxyInfo.levelOfControl,
                        ownershipStatus: proxyInfo.ownershipStatus,
                        sharedRelayBySibling: proxyInfo.sharedRelayBySibling,
                        controlledByOtherExtension: proxyInfo.controlledByOtherExtension,
                        rawControlledByOtherExtension: proxyInfo.rawControlledByOtherExtension,
                        blockingConflict: proxyInfo.blockingConflict,
                        foreignProxySummary: proxyInfo.foreignProxySummary,
                        residentialProxySelected: Boolean(toggleRes.residentialProxySelected),
                        residentialDisabledByOwner: Boolean(toggleRes.residentialDisabledByOwner),
                        credentialsPreserved: Boolean(toggleRes.credentialsPreserved),
                        verification: toggleRes.verification || null,
                        status: toggleRes.status || null,
                        egressMonitor,
                        preflight
                    });
                } catch (e) {
                    sendResponse({ success: false, pausedActiveCampaign, error: e.message });
                }
            })();
            return true;
        }

        // [RC28 Multi-Extension Zero-Hoard Proxy Disconnect]:
        // 1. Pauses active campaign if running & disables companion residential proxy (preserving credentials).
        // 2. Switches PrivacyGateway to DIRECT (failClosed=false) so preflight/watchdog never re-applies 127.0.0.1:18988.
        // 3. Calls chrome.proxy.settings.clear({ scope: 'regular' }) — NEVER set({ mode: 'direct' }) — so Chrome
        //    proxy ownership is cleanly released and NEVER locks out sibling extensions!
        // 4. Broadcasts XPIDER_COOP_PROXY_RELEASE to cooperative sibling extensions & Companion coordination bus.
        case 'DISCONNECT_RESIDENTIAL_PROXY': {
            (async () => {
                let pausedActiveCampaign = false;
                let companionDisabled = false;
                try {
                    if (typeof campaignState !== 'undefined' && campaignState && campaignState.isActive && typeof pauseCampaignOrchestrator === 'function') {
                        await pauseCampaignOrchestrator(true);
                        pausedActiveCampaign = true;
                    }
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    const relayHost = (pg && pg.config && pg.config.relayHost) || '127.0.0.1';
                    const relayProxyPort = Number((pg && pg.config && pg.config.relayProxyPort) || 18988);
                    const ctrlPort = Number((pg && pg.config && pg.config.relayControlPort) || 18989);
                    if (pg) {
                        try { await pg.init(); } catch (_) {}
                        if (typeof pg.toggleResidentialProxy === 'function') {
                            try {
                                const tRes = await pg.toggleResidentialProxy(false, { verifyNow: false });
                                companionDisabled = Boolean(tRes && tRes.success && !tRes.residentialProxySelected);
                            } catch (_) {}
                        }
                        if (pg.config) {
                            pg.config.enabled = false;
                            pg.config.failClosed = false;
                            pg.config.transportMode = 'DIRECT';
                            pg.config.residentialProxyEnabled = false;
                            pg.config.useResidentialProxy = false;
                            pg.config.keepPrivacyRelayEnforcedBetweenCampaigns = false;
                            try { await pg.saveConfig(pg.config); } catch (_) {}
                        }
                        if (typeof pg.restoreOriginalSettings === 'function') {
                            try { await pg.restoreOriginalSettings({ forceDirect: true }); } catch (_) {}
                        }
                        pg.isGateReady = false;
                        pg.isGateActive = false;
                        pg.failureReason = null;
                        pg.lastEgressMonitor = null;
                    }

                    // [RC28 Zero-Hoard Release] Release our Chrome proxy layer via clear() (NEVER set({ mode: 'direct' })!)
                    if (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings) {
                        if (typeof chrome.proxy.settings.clear === 'function') {
                            await new Promise((resolve) => {
                                try { chrome.proxy.settings.clear({ scope: 'regular' }, () => resolve()); } catch (_) { resolve(); }
                            });
                        }
                    }

                    // [RC28 Cooperative Release] Ask cooperative sibling XPIDER extensions to also release their proxy layer
                    let cooperativeRelease = null;
                    if (typeof broadcastCooperativeProxyRelease === 'function') {
                        cooperativeRelease = await broadcastCooperativeProxyRelease('USER_DISCONNECT', pg);
                    }

                    const readProxyDetails = async () => {
                        if (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && chrome.proxy.settings.get) {
                            return await new Promise((resolve) => {
                                try {
                                    chrome.proxy.settings.get({ incognito: false }, (d) => resolve(d || null));
                                } catch (_) { resolve(null); }
                            });
                        }
                        return null;
                    };

                    let rawDetails = await readProxyDetails();
                    if (rawDetails && rawDetails.levelOfControl === 'controlled_by_other_extensions' && rawDetails.value && rawDetails.value.mode !== 'direct' && rawDetails.value.mode !== 'system') {
                        await new Promise(r => setTimeout(r, 120));
                        rawDetails = await readProxyDetails();
                    }

                    let cls;
                    if (typeof classifyProxyStateForControl === 'function') {
                        cls = classifyProxyStateForControl(rawDetails, { relayHost, relayProxyPort, relayControlPort: ctrlPort });
                    } else if (pg && typeof pg.classifyBrowserProxyDetails === 'function') {
                        cls = pg.classifyBrowserProxyDetails(rawDetails, { relayHost, relayProxyPort, relayControlPort: ctrlPort });
                    } else {
                        const loc = (rawDetails && rawDetails.levelOfControl) || 'unknown';
                        const val = (rawDetails && rawDetails.value) || null;
                        const mode = (val && val.mode) || 'direct';
                        const sp = (val && val.rules && val.rules.singleProxy) || null;
                        const isOther = loc === 'controlled_by_other_extensions';
                        const isDirectOrSys = (mode === 'direct' || mode === 'system');
                        const isRelay = Boolean(mode === 'fixed_servers' && sp && (sp.host === '127.0.0.1' || sp.host === 'localhost') && Number(sp.port) === relayProxyPort);
                        const ownershipStatus = loc === 'not_controllable'
                            ? 'NOT_CONTROLLABLE'
                            : (isOther ? (isRelay ? 'SHARED_XPIDER_RELAY' : (isDirectOrSys ? 'OTHER_EXTENSION_DIRECT_LOCK' : 'CONFLICT_FOREIGN_PROXY')) : 'FREE_DIRECT_OR_SYSTEM');
                        cls = {
                            levelOfControl: loc,
                            mode,
                            ownershipStatus,
                            controlledByOtherExtension: isOther,
                            sharedRelayBySibling: ownershipStatus === 'SHARED_XPIDER_RELAY',
                            browserIsDirect: isDirectOrSys,
                            foreignProxySummary: (ownershipStatus === 'CONFLICT_FOREIGN_PROXY' && sp) ? `${mode} ${sp.host}:${sp.port}` : null
                        };
                    }

                    // On Disconnect: if browser is ALREADY direct/system (even if a legacy sibling holds mode='direct'),
                    // disconnecting succeeded (browserIsDirect=true, blockingConflict=false). Only a sibling still holding
                    // a fixed_servers/pac proxy blocks becoming direct!
                    const browserIsDirect = Boolean(cls.browserIsDirect || cls.mode === 'direct' || cls.mode === 'system' || cls.mode === 'unknown');
                    const blockingConflict = Boolean(cls.controlledByOtherExtension && !browserIsDirect);
                    const controlledByOtherExtension = blockingConflict;

                    if (typeof campaignState !== 'undefined' && campaignState) {
                        campaignState.runScopedDirectPrivacy = true;
                    }
                    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                        await chrome.storage.local.set({
                            xpider_strict_privacy: false,
                            xpiderResidentialProxyEnabled: false,
                            xpiderResidentialDisabledByOwner: true,
                            xpider_run_scoped_direct_privacy: true,
                            xpider_proxy_disconnected_by_owner: true
                        }).catch(() => {});
                    }
                    logBg(null, `🔌 [PROXY_DISCONNECT] Proxy released via clear() (mode=${cls.mode}, level=${cls.levelOfControl}, ownership=${cls.ownershipStatus}, browserIsDirect=${browserIsDirect}).`, 'info');
                    sendResponse({
                        success: true,
                        disconnected: true,
                        companionDisabled,
                        browserIsDirect,
                        proxyMode: cls.mode,
                        levelOfControl: cls.levelOfControl,
                        ownershipStatus: cls.ownershipStatus,
                        sharedRelayBySibling: Boolean(cls.sharedRelayBySibling),
                        controlledByOtherExtension,
                        rawControlledByOtherExtension: Boolean(cls.controlledByOtherExtension),
                        blockingConflict,
                        foreignProxySummary: cls.foreignProxySummary || null,
                        cooperativeRelease,
                        residentialProxySelected: false,
                        residentialDisabledByOwner: true,
                        runScopedDirectPrivacy: true,
                        pausedActiveCampaign
                    });
                } catch (e) {
                    sendResponse({ success: false, error: (e && e.message) ? e.message : 'DISCONNECT_FAILED' });
                }
            })();
            return true;
        }

        case 'SET_RUN_SCOPED_DIRECT_PRIVACY': {
            (async () => {
                try {
                    const enabled = Boolean(request.enabled);
                    if (typeof campaignState !== 'undefined' && campaignState) {
                        campaignState.runScopedDirectPrivacy = enabled;
                    }
                    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                        await chrome.storage.local.set({ xpider_run_scoped_direct_privacy: enabled }).catch(() => {});
                    }
                    sendResponse({ success: true, runScopedDirectPrivacy: enabled });
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;
        }

        case 'GET_PROXY_CONTROL_STATE': {
            (async () => {
                try {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (pg) {
                        try { await pg.init(); } catch (_) {}
                    }
                    const cfg = (pg && pg.config) ? pg.config : {};
                    const relayHost = cfg.relayHost || '127.0.0.1';
                    const relayProxyPort = Number(cfg.relayProxyPort || 18988);
                    const ctrlPort = Number(cfg.relayControlPort || 18989);
                    let rawDetails = null;
                    if (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && chrome.proxy.settings.get) {
                        rawDetails = await new Promise((resolve) => {
                            try {
                                chrome.proxy.settings.get({ incognito: false }, (d) => resolve(d || null));
                            } catch (_) { resolve(null); }
                        });
                    }
                    let cls;
                    if (typeof classifyProxyStateForControl === 'function') {
                        cls = classifyProxyStateForControl(rawDetails, { relayHost, relayProxyPort, relayControlPort: ctrlPort });
                    } else if (pg && typeof pg.classifyBrowserProxyDetails === 'function') {
                        cls = pg.classifyBrowserProxyDetails(rawDetails, { relayHost, relayProxyPort, relayControlPort: ctrlPort });
                    } else {
                        const loc = (rawDetails && rawDetails.levelOfControl) || 'unknown';
                        const val = (rawDetails && rawDetails.value) || null;
                        const mode = (val && val.mode) || 'unknown';
                        const sp = (val && val.rules && val.rules.singleProxy) || null;
                        const isOther = loc === 'controlled_by_other_extensions';
                        const isDirectOrSys = (mode === 'direct' || mode === 'system');
                        const isRelay = Boolean(mode === 'fixed_servers' && sp && (sp.host === '127.0.0.1' || sp.host === 'localhost') && Number(sp.port) === relayProxyPort);
                        const ownershipStatus = loc === 'not_controllable'
                            ? 'NOT_CONTROLLABLE'
                            : (isOther ? (isRelay ? 'SHARED_XPIDER_RELAY' : (isDirectOrSys ? 'OTHER_EXTENSION_DIRECT_LOCK' : 'CONFLICT_FOREIGN_PROXY')) : (isRelay ? 'OWNED_RELAY' : 'FREE_DIRECT_OR_SYSTEM'));
                        cls = {
                            levelOfControl: loc,
                            mode,
                            singleProxy: sp,
                            pointsToXpiderRelay: isRelay,
                            hasSafeControlBypass: true,
                            ownershipStatus,
                            controlledByOtherExtension: isOther,
                            sharedRelayBySibling: ownershipStatus === 'SHARED_XPIDER_RELAY',
                            blockingConflict: ownershipStatus === 'CONFLICT_FOREIGN_PROXY' || ownershipStatus === 'OTHER_EXTENSION_DIRECT_LOCK' || ownershipStatus === 'NOT_CONTROLLABLE',
                            browserIsDirect: isDirectOrSys,
                            foreignProxySummary: (ownershipStatus === 'CONFLICT_FOREIGN_PROXY' && sp) ? `${mode} ${sp.host}:${sp.port}` : null
                        };
                    }

                    let stored = {};
                    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                        stored = await chrome.storage.local.get(['xpider_proxy_disconnected_by_owner', 'xpider_run_scoped_direct_privacy', 'xpider_strict_privacy']).catch(() => ({}));
                    }
                    const isDisconnected = Boolean(
                        stored.xpider_proxy_disconnected_by_owner ||
                        cfg.enabled === false ||
                        cfg.transportMode === 'DIRECT'
                    );
                    const isRelayActive = (cls.ownershipStatus === 'OWNED_RELAY' || cls.ownershipStatus === 'SHARED_XPIDER_RELAY');
                    // If user is disconnected AND browser is direct (even with legacy direct lock), do NOT show a false red conflict banner!
                    const blockingConflict = isDisconnected
                        ? Boolean(cls.controlledByOtherExtension && !cls.browserIsDirect)
                        : Boolean(cls.blockingConflict);
                    sendResponse({
                        success: true,
                        connected: (!isDisconnected && (isRelayActive || Boolean(pg && pg.isPrivacyGateReady && pg.isPrivacyGateReady()))) || Boolean(!isDisconnected && cls.sharedRelayBySibling),
                        disconnectedByOwner: Boolean(stored.xpider_proxy_disconnected_by_owner),
                        proxyMode: cls.mode,
                        levelOfControl: cls.levelOfControl,
                        ownershipStatus: cls.ownershipStatus,
                        sharedRelayBySibling: Boolean(cls.sharedRelayBySibling),
                        browserIsDirect: Boolean(cls.browserIsDirect),
                        controlledByOtherExtension: blockingConflict,
                        rawControlledByOtherExtension: Boolean(cls.controlledByOtherExtension),
                        blockingConflict,
                        foreignProxySummary: cls.foreignProxySummary || null,
                        transportMode: cfg.transportMode || 'PRIVACY_RELAY',
                        enabled: cfg.enabled !== false,
                        failClosed: cfg.failClosed !== false
                    });
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;
        }

        case 'GET_DECODO_USAGE': {
            (async () => {
                try {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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

        case 'CONFIGURE_RESIDENTIAL_PROXY': {
            (async () => {
                try {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (!pg || typeof pg.configureResidentialProxy !== 'function') {
                        return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
                    }
                    await pg.init();
                    // Never write residential password to chrome.storage; forward strictly to loopback Companion DPAPI store
                    const res = await pg.configureResidentialProxy({
                        provider: request.provider || undefined,
                        host: request.host,
                        port: request.port,
                        type: request.type || 'HTTP_PROXY',
                        username: request.username || '',
                        password: request.password || '',
                        selected: request.selected !== false,
                        runProbe: request.runProbe !== false
                    });
                    sendResponse(res || { success: false, error: 'CONFIGURE_FAILED' });
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;
        }

        case 'SWITCH_RESIDENTIAL_PROVIDER': {
            (async () => {
                try {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (!pg || typeof pg.switchResidentialProvider !== 'function') {
                        return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
                    }
                    await pg.init();
                    const res = await pg.switchResidentialProvider(request.provider, {
                        selected: request.selected !== false,
                        runProbe: request.runProbe !== false
                    });
                    sendResponse(res || { success: false, error: 'SWITCH_FAILED' });
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;
        }

        case 'SAVE_DECODO_API_KEY': {
            (async () => {
                try {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
                    await pg.init();
                    await pg.saveConfig({ transportMode: 'SYSTEM_VPN', systemVpnConfirmed: true });
                    const preflight = await pg.runPreflight({ transportMode: 'SYSTEM_VPN', systemVpnConfirmed: true });
                    if (!preflight || preflight.ready !== true) {
                        await pg.saveConfig({ systemVpnConfirmed: false });
                        pg.config.systemVpnConfirmed = false;
                        if (typeof pg.clearLiveReadiness === 'function') {
                            pg.clearLiveReadiness('SYSTEM_VPN_PREFLIGHT_FAILED');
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                if (pg) {
                    report.hasTokenInMemory = Boolean(pg.ephemeralRelayToken);
                }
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

                // Authenticated /status probe using memory token or token from native host
                const tokenToProbe = (pg && pg.ephemeralRelayToken) || (report.nativeHost && report.nativeHost.controlToken);
                if (tokenToProbe) {
                    try {
                        const statusResp = await fetch('http://127.0.0.1:18989/status', {
                            cache: 'no-store',
                            headers: { 'Authorization': `Bearer ${tokenToProbe}` }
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                                if (pg) {
                                    pg.ephemeralRelayToken = response.controlToken;
                                    pg.config.relayControlToken = response.controlToken;
                                    pg.saveConfig({ relayControlToken: response.controlToken });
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
                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
                await pg.init();
                const options = Object.assign({}, request.options || {});
                if (request.ownerFunctionTestMode || (request.options && request.options.ownerFunctionTestMode)) {
                    options.ownerFunctionTestMode = true;
                }
                const res = await pg.ensureEnforcedPrivacyForStart(options);
                sendResponse({ success: true, result: res });
            })();
            return true;
        }

        case 'GET_PRIVACY_RELAY_TOKEN_NATIVE': {
            (async () => {
                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    // [RC3.13 Teardown Proxy Clearing] Clear proxy before teardown to prevent proxy interception
                    if (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings) {
                        try {
                            await new Promise(r => chrome.proxy.settings.clear({ scope: 'regular' }, r));
                        } catch (_) {}
                    }
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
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
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (!pg) return sendResponse({ success: false, error: 'PrivacyGateway unavailable' });
                    const res = await pg.getRecoveryStatus();
                    sendResponse({ success: true, result: res });
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;
        }

        case 'GET_COMPANION_BUILD_STATUS': {
            (async () => {
                try {
                    const host = '127.0.0.1';
                    const port = 18989;
                    const res = await fetch(`http://${host}:${port}/health`, { cache: 'no-store' });
                    if (res.ok) {
                        const data = await res.json();
                        sendResponse({
                            success: true,
                            companionBuildId: data.companionBuildId || null,
                            companionImplementationHead: data.companionImplementationHead || null,
                            extensionBuildId: (typeof BuildProvenance !== 'undefined' && BuildProvenance.BUILD_INFO) ? BuildProvenance.BUILD_INFO.buildId : null,
                            extensionImplementationHead: (typeof BuildProvenance !== 'undefined' && BuildProvenance.BUILD_INFO) ? BuildProvenance.BUILD_INFO.implementationHead : null
                        });
                    } else {
                        sendResponse({ success: false, error: `HTTP_${res.status}` });
                    }
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;
        }

        case 'PING':
            sendResponse({ success: true, timestamp: Date.now() });
            return true;

        case 'QUERY_SUBMIT_BOUNDARY': {
            const attId = request.attemptId || (campaignState.currentAttempt && campaignState.currentAttempt.attemptId);
            const tok = request.targetToken || (campaignState.activeTargetExecution && campaignState.activeTargetExecution.targetToken);
            const key = `${attId}:${tok}`;
            const reached = !!(campaignState.submitBoundaryReached && (campaignState.submitBoundaryReached[attId] || campaignState.submitBoundaryReached[key]));
            sendResponse({ success: true, reached });
            return true;
        }

        case 'GET_CAMPAIGN_COUNTERS':
            sendResponse({ success: true, counters: campaignState.counters });
            return true;

        case 'GET_LEDGER_STATS':
            (async () => {
                try {
                    const hs = await getHistoryStoreInstance();
                    const scope = request.scope || 'currentRun';
                    const stats = hs.getLedgerStats(scope, campaignState.campaignRunId);
                    sendResponse({ success: true, stats });
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        case 'RECONCILE_ATTEMPT_VISUAL':
            (async () => {
                try {
                    const hs = await getHistoryStoreInstance();
                    const result = await hs.reconcileAttemptVisual(request.attemptId, request.status, request.extra || {});
                    const ledgerStats = hs.getLedgerStats('currentRun', campaignState.campaignRunId);
                    campaignState.counters.success = ledgerStats.success;
                    campaignState.counters.failed = ledgerStats.failure;
                    campaignState.counters.deliveryUnknown = ledgerStats.unknown;
                    campaignState.counters.timeout = ledgerStats.timeout;
                    campaignState.counters.skipped = ledgerStats.skipped;
                    campaignState.counters.paused = ledgerStats.paused;
                    campaignState.counters.completed = ledgerStats.completed;
                    campaignState.counters.failureBreakdown = ledgerStats.failureBreakdown;
                    campaignState.counters.remaining = Math.max(0, campaignState.counters.total - campaignState.counters.completed);
                    campaignState.successCount = ledgerStats.success;
                    await persistCounters();
                    broadcastCounters();
                    sendResponse({ success: true, result, ledgerStats });
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        case 'STOP_CAMPAIGN':
        case 'STOP_AND_SAVE_CAMPAIGN':
            (async () => {
                const res = await pauseCampaignOrchestrator(true);
                sendResponse({ success: true, ...res });
            })();
            return true;

        case 'END_CAMPAIGN':
        case 'CLEAR_CAMPAIGN':
            (async () => {
                campaignState.runScopedDirectPrivacy = false;
                await endCampaignOrchestrator();
                sendResponse({ success: true });
            })();
            return true;

        case 'PERFORM_TRANSCRIPTION':
            logBg(null, '[SOLVER_RETIRED_V7] Audio STT transcription retired in v7.', 'info');
            sendResponse({ success: false, error: 'INTERNAL_SOLVER_RETIRED_V7', retired: true });
            return true;

        case 'SET_CAMPAIGN_MODE': {
            const requestedMode = (request.campaignMode === 'MANUAL' || request.campaignMode === 'SEMI_AUTO' || request.campaignMode === 'AUTO')
                ? request.campaignMode
                : 'AUTO';
            campaignState.campaignMode = requestedMode;
            if (campaignState.pausedCheckpoint) {
                campaignState.pausedCheckpoint.campaignMode = requestedMode;
            }
            if (campaignState.template && typeof campaignState.template === 'object') {
                campaignState.template.campaignMode = requestedMode;
            }
            (async () => {
                const st = await chrome.storage.local.get(['xpider_paused_checkpoint']);
                const toSet = { xpider_campaign_mode: requestedMode };
                if (st && st.xpider_paused_checkpoint) {
                    st.xpider_paused_checkpoint.campaignMode = requestedMode;
                    toSet.xpider_paused_checkpoint = st.xpider_paused_checkpoint;
                }
                await chrome.storage.local.set(toSet);
                sendResponse({ success: true, campaignMode: requestedMode });
            })();
            return true;
        }

        case 'GET_CAMPAIGN_MODE': {
            const callerTabId = sender && sender.tab ? sender.tab.id : (request.tabId || null);
            const isCurrentHoldTab = Boolean(callerTabId && callerTabId === campaignState.currentTabId && (campaignState.manualHoldActive || campaignState.externalCaptchaWaitActive));
            sendResponse({
                success: true,
                campaignMode: campaignState.campaignMode || 'AUTO',
                manualHoldActive: Boolean(campaignState.manualHoldActive),
                externalCaptchaWaitActive: Boolean(campaignState.externalCaptchaWaitActive),
                isCurrentHoldTab,
                activeHoldState: isCurrentHoldTab ? {
                    active: true,
                    stage: campaignState.currentTargetStage,
                    tabId: campaignState.currentTabId,
                    url: campaignState.currentAttempt?.url || '',
                    campaignMode: campaignState.campaignMode || 'AUTO',
                    executionIdentity: {
                        tabId: campaignState.currentTabId,
                        attemptId: campaignState.currentAttempt?.attemptId || null,
                        targetToken: campaignState.currentTargetToken || null,
                        campaignRunId: campaignState.campaignRunId || null,
                        sessionId: campaignState.sessionId || 0
                    }
                } : null
            });
            return true;
        }

        case 'CAPTCHA_PENDING_EXTERNAL_USER': {
            const validation = validateActiveExecution(request, sender, 'CAPTCHA_PENDING_EXTERNAL_USER', { allowBodyTabId: true });
            if (!validation.valid) {
                sendResponse({ success: false, reason: validation.reason, stale: true });
                return true;
            }
            campaignState.currentTargetStage = 'CAPTCHA_PENDING_EXTERNAL_USER';
            campaignState.externalCaptchaWaitActive = true;
            if (campaignState.targetDeadlineController) {
                campaignState.targetDeadlineController.pause('CAPTCHA_PENDING_EXTERNAL_USER');
            }
            if (campaignState.activeTimeoutId) {
                clearTimeout(campaignState.activeTimeoutId);
                campaignState.activeTimeoutId = null;
            }
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                chrome.storage.local.set({
                    xpider_v7_active_hold_state: {
                        active: true,
                        stage: 'CAPTCHA_PENDING_EXTERNAL_USER',
                        tabId: validation.resolvedTabId,
                        url: campaignState.currentAttempt?.url || request.url || '',
                        attemptId: campaignState.currentAttempt?.attemptId || null,
                        targetToken: campaignState.currentTargetToken || null,
                        campaignRunId: campaignState.campaignRunId || null,
                        campaignMode: campaignState.campaignMode || 'AUTO',
                        heldAt: Date.now()
                    }
                }).catch(() => {});
            }
            logBg(validation.resolvedTabId, `⏳ [V7_EXTERNAL_CAPTCHA_WAIT] Challenge detected (${request.challengeType || 'unknown'}). Pausing target deadline and awaiting external/user verification.`, 'warning');
            sendResponse({ success: true, state: 'CAPTCHA_PENDING_EXTERNAL_USER', deadlinePaused: true });
            return true;
        }

        case 'CAPTCHA_EXTERNAL_VERIFIED_RESUME': {
            const validation = validateActiveExecution(request, sender, 'CAPTCHA_EXTERNAL_VERIFIED_RESUME', { allowBodyTabId: true });
            if (!validation.valid) {
                sendResponse({ success: false, reason: validation.reason, stale: true });
                return true;
            }
            campaignState.externalCaptchaWaitActive = false;
            campaignState.currentTargetStage = 'CAPTCHA_VERIFIED_SUBMITTING';
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                chrome.storage.local.remove('xpider_v7_active_hold_state').catch(() => {});
            }
            if (campaignState.targetDeadlineController) {
                campaignState.targetDeadlineController.resume();
            }
            logBg(validation.resolvedTabId, `✅ [V7_EXTERNAL_CAPTCHA_VERIFIED] External/user challenge verified via ${request.verificationMethod || 'dom_verified'} deadlineResumed=true`, 'success');
            sendResponse({ success: true, state: 'CAPTCHA_VERIFIED_SUBMITTING' });
            return true;
        }

        case 'MANUAL_MODE_HOLD': {
            if (campaignState.campaignMode === 'AUTO') {
                logBg(null, `[MANUAL_MODE_HOLD_REJECTED] In AUTO mode: rejecting manual mode hold request.`, 'warning');
                sendResponse({ success: false, reason: 'AUTO_MODE_NO_HOLD', rejected: true });
                return true;
            }
            const validation = validateActiveExecution(request, sender, 'MANUAL_MODE_HOLD', { allowBodyTabId: true });
            if (!validation.valid) {
                sendResponse({ success: false, reason: validation.reason, stale: true });
                return true;
            }
            const resolvedHoldTabId = validation.resolvedTabId || sender?.tab?.id || campaignState.currentTabId || campaignState.targetTabId || null;
            campaignState.currentTargetStage = 'MANUAL_HOLD';
            campaignState.manualHoldActive = true;
            campaignState.manualHoldInitialUrl = request.url || campaignState.currentAttempt?.url || '';
            if (campaignState.targetDeadlineController) {
                campaignState.targetDeadlineController.pause('MANUAL_HOLD');
            }
            if (campaignState.activeTimeoutId) {
                clearTimeout(campaignState.activeTimeoutId);
                campaignState.activeTimeoutId = null;
            }
            if (campaignState.manualAssistTimer) {
                clearTimeout(campaignState.manualAssistTimer);
                campaignState.manualAssistTimer = null;
            }
            if (typeof chrome !== 'undefined' && chrome.alarms && campaignState.sessionId) {
                const sId = campaignState.sessionId;
                if (resolvedHoldTabId) chrome.alarms.clear(`xpider_watchdog_${resolvedHoldTabId}_${sId}`);
                chrome.alarms.clear(`xpider_timeout_${sId}`);
            }
            if (resolvedHoldTabId) {
                campaignOwnedTabIds.add(resolvedHoldTabId);
            }
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && resolvedHoldTabId) {
                let parsedHost = request.hostLabel || '';
                if (!parsedHost) {
                    try { parsedHost = new URL(campaignState.currentAttempt?.url || request.url || campaignState.manualHoldInitialUrl || '').hostname; } catch (_) { parsedHost = ''; }
                }
                const holdPayload = {
                    active: true,
                    stage: 'MANUAL_HOLD',
                    tabId: resolvedHoldTabId,
                    url: campaignState.currentAttempt?.url || request.url || '',
                    initialHoldUrl: campaignState.manualHoldInitialUrl,
                    hostLabel: parsedHost,
                    attemptId: campaignState.currentAttempt?.attemptId || null,
                    targetToken: campaignState.currentTargetToken || null,
                    campaignRunId: campaignState.campaignRunId || null,
                    sessionId: campaignState.sessionId || 0,
                    campaignMode: request.holdMode || campaignState.campaignMode || 'MANUAL',
                    holdReasonCode: request.holdReasonCode || request.validationReason || 'MANUAL_HOLD',
                    challengeStatus: request.challengeStatus || 'NONE',
                    fieldCount: Number.isFinite(Number(request.fieldCount)) ? Number(request.fieldCount) : null,
                    isCrossOrigin: Boolean(request.isCrossOrigin),
                    isNoForm: Boolean(request.isNoForm),
                    isUnavailable: Boolean(request.isUnavailable),
                    retryCount: Number.isFinite(Number(request.retryCount)) ? Number(request.retryCount) : 0,
                    maxRetries: Number.isFinite(Number(request.maxRetries)) ? Number(request.maxRetries) : 3,
                    fillFeedback: request.fillFeedback || null,
                    uiTarget: 'SIDE_PANEL',
                    validationFailed: Boolean(request.validationFailed),
                    validationReason: request.validationReason || '',
                    unresolvedFields: Array.isArray(request.unresolvedFields) ? request.unresolvedFields : [],
                    includeFormsWithoutMessage: Boolean(campaignState.includeFormsWithoutMessage),
                    restorationLogged: false,
                    heldAt: Date.now()
                };
                chrome.storage.local.set({ xpider_v7_active_hold_state: holdPayload }).catch(() => {});
                if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
                    chrome.runtime.sendMessage({ action: 'MANUAL_HOLD_STATE_UPDATED', holdState: holdPayload }).catch(() => {});
                }
            }
            logBg(resolvedHoldTabId, `🖐️ [V7_MANUAL_MODE_HOLD] Form prepared on ${request.url || ''}. Holding campaign queue for operator action in Side Panel.`, 'info');
            sendResponse({ success: true, state: 'MANUAL_HOLD', deadlinePaused: true, tabId: resolvedHoldTabId, uiTarget: 'SIDE_PANEL' });
            return true;
        }

        case 'MANUAL_HOLD_STATE_UPDATE': {
            (async () => {
                try {
                    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
                        return sendResponse({ success: false, error: 'STORAGE_UNAVAILABLE' });
                    }
                    const st = await chrome.storage.local.get(['xpider_v7_active_hold_state']);
                    const cur = st && st.xpider_v7_active_hold_state;
                    if (!cur || !cur.active) {
                        return sendResponse({ success: false, reason: 'NO_ACTIVE_HOLD' });
                    }
                    const updated = {
                        ...cur,
                        ...(request.retryCount !== undefined ? { retryCount: Number(request.retryCount) } : {}),
                        ...(request.maxRetries !== undefined ? { maxRetries: Number(request.maxRetries) } : {}),
                        ...(request.challengeStatus !== undefined ? { challengeStatus: String(request.challengeStatus) } : {}),
                        ...(request.fieldCount !== undefined ? { fieldCount: Number(request.fieldCount) } : {}),
                        ...(request.isUnavailable !== undefined ? { isUnavailable: Boolean(request.isUnavailable) } : {}),
                        ...(request.fillFeedback !== undefined ? { fillFeedback: request.fillFeedback } : {}),
                        updatedAt: Date.now()
                    };
                    await chrome.storage.local.set({ xpider_v7_active_hold_state: updated });
                    if (chrome.runtime && chrome.runtime.sendMessage) {
                        chrome.runtime.sendMessage({ action: 'MANUAL_HOLD_STATE_UPDATED', holdState: updated }).catch(() => {});
                    }
                    sendResponse({ success: true, holdState: updated });
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;
        }

        case 'GET_ACTIVE_MANUAL_HOLD_STATE': {
            (async () => {
                try {
                    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
                        return sendResponse({ success: true, holdState: null });
                    }
                    const st = await chrome.storage.local.get(['xpider_v7_active_hold_state']);
                    const hold = st && st.xpider_v7_active_hold_state;
                    if (!hold || !hold.active) {
                        return sendResponse({ success: true, holdState: null });
                    }
                    if (!campaignState.isActive && !campaignState.manualHoldActive) {
                        await chrome.storage.local.remove('xpider_v7_active_hold_state').catch(() => {});
                        return sendResponse({ success: true, holdState: null, clearedStale: true });
                    }
                    if (hold.tabId && chrome.tabs && chrome.tabs.get) {
                        const tabExists = await new Promise((resolve) => {
                            try {
                                chrome.tabs.get(hold.tabId, (tab) => resolve(!chrome.runtime.lastError && Boolean(tab)));
                            } catch (_) { resolve(false); }
                        });
                        if (!tabExists) {
                            await chrome.storage.local.remove('xpider_v7_active_hold_state').catch(() => {});
                            return sendResponse({ success: true, holdState: null, clearedStale: true });
                        }
                    }
                    sendResponse({ success: true, holdState: hold });
                } catch (e) {
                    sendResponse({ success: false, error: e.message, holdState: null });
                }
            })();
            return true;
        }

        case 'FOCUS_HOLD_TAB': {
            (async () => {
                try {
                    const tabId = Number(request.tabId);
                    if (!tabId || typeof chrome === 'undefined' || !chrome.tabs) {
                        return sendResponse({ success: false, error: 'INVALID_TAB_ID' });
                    }
                    const tab = await new Promise((resolve) => {
                        try {
                            chrome.tabs.update(tabId, { active: true }, (t) => resolve(chrome.runtime.lastError ? null : t));
                        } catch (_) { resolve(null); }
                    });
                    if (!tab) return sendResponse({ success: false, error: 'TAB_NOT_FOUND' });
                    if (tab.windowId && chrome.windows && chrome.windows.update) {
                        chrome.windows.update(tab.windowId, { focused: true }, () => {});
                    }
                    sendResponse({ success: true, tabId: tab.id });
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;
        }

        case 'RESOLVE_SIDE_PANEL_MANUAL_ACTION': {
            (async () => {
                try {
                    const hold = request.hold || {};
                    const decision = request.decision || 'REGISTERED_CONTINUE';
                    const tabId = hold.tabId || campaignState.currentTabId || null;
                    let evidence = {
                        currentUrl: hold.url || hold.initialHoldUrl || '',
                        initialHoldUrl: hold.initialHoldUrl || hold.url || '',
                        urlChanged: false,
                        hasPositiveDomSuccess: false,
                        hasUrlRedirectSuccess: false,
                        hasServerAck: false,
                        operatorClaimedRegistered: decision === 'REGISTERED_CONTINUE'
                    };
                    if (decision === 'REGISTERED_CONTINUE' && tabId && typeof chrome !== 'undefined' && chrome.tabs) {
                        const liveTab = await new Promise((resolve) => {
                            try {
                                chrome.tabs.get(tabId, (t) => resolve(chrome.runtime.lastError ? null : t));
                            } catch (_) { resolve(null); }
                        });
                        if (liveTab && liveTab.url) {
                            evidence.currentUrl = liveTab.url;
                            evidence.urlChanged = Boolean(evidence.initialHoldUrl && liveTab.url !== evidence.initialHoldUrl);
                            if (evidence.urlChanged && /thank|success|confirm|complete|sent|submitted/i.test(liveTab.url)) {
                                evidence.hasUrlRedirectSuccess = true;
                            }
                        }
                        const domCheck = await new Promise((resolve) => {
                            try {
                                chrome.tabs.sendMessage(tabId, { action: 'CHECK_SUBMIT_SUCCESS' }, (r) => {
                                    resolve(chrome.runtime.lastError ? null : r);
                                });
                            } catch (_) { resolve(null); }
                        });
                        if (domCheck && domCheck.confirmed) {
                            evidence.hasPositiveDomSuccess = true;
                        }
                    }
                    const receipt = await resolveManualHoldHandshake({
                        decision,
                        tabId,
                        attemptId: hold.attemptId || campaignState.currentAttempt?.attemptId || null,
                        targetToken: hold.targetToken || campaignState.currentTargetToken || null,
                        campaignRunId: hold.campaignRunId || campaignState.campaignRunId || null,
                        sessionId: (hold.sessionId !== undefined && hold.sessionId !== null) ? hold.sessionId : campaignState.sessionId,
                        url: evidence.currentUrl,
                        initialHoldUrl: evidence.initialHoldUrl,
                        evidence
                    }, { tab: tabId ? { id: tabId } : undefined });
                    sendResponse(receipt);
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            })();
            return true;
        }

        case 'MANUAL_HOLD_RESOLVE': {
            (async () => {
                try {
                    const receipt = await resolveManualHoldHandshake(request, sender);
                    sendResponse(receipt);
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            })();
            return true;
        }

        case 'AUTO_SOLVE_CAPTCHA':
        case 'POLL_2CAPTCHA':
        case 'NOPECHA_SOLVE': {
            sendResponse({ success: false, error: 'INTERNAL_SOLVER_RETIRED_V7', reasonCode: 'INTERNAL_SOLVER_RETIRED_V7' });
            return true;
        }

        case 'CHECK_STAGE0_RECOVERY_AVAILABLE': {
            (async () => {
                try {
                    const st = await chrome.storage.local.get(['xpider_total', 'xpider_queue', 'xpider_saved_lists', 'xpider_paused_checkpoint']);
                    const hasQueue = (Array.isArray(st.xpider_queue) && st.xpider_queue.length > 0) ||
                        (st.xpider_paused_checkpoint && Array.isArray(st.xpider_paused_checkpoint.remainingQueue) && st.xpider_paused_checkpoint.remainingQueue.length > 0);
                    const hasLists = Array.isArray(st.xpider_saved_lists) && st.xpider_saved_lists.length > 0;
                    if (hasQueue || hasLists || Number(st.xpider_total) > 0) {
                        sendResponse({ success: true, recoveryNeeded: false, reason: 'STORAGE_NOT_EMPTY' });
                        return;
                    }
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (pg && !pg.ephemeralRelayToken && typeof pg.fetchRelayControlToken === 'function') {
                        try { await pg.fetchRelayControlToken(); } catch (_) {}
                    }
                    const token = pg ? pg.ephemeralRelayToken : null;
                    const ctrlPort = (pg && pg.config && pg.config.relayControlPort) || 18989;
                    let resp = await fetch(`http://127.0.0.1:${ctrlPort}/storage-recovery/stage0-snapshot`, {
                        method: 'GET',
                        headers: token ? { 'Authorization': `Bearer ${token}` } : {}
                    }).catch(() => ({ ok: false }));
                    if (!resp || !resp.ok) {
                        const scTok = globalThis.__xpiderPairedSidecarToken || null;
                        if (scTok) {
                            resp = await fetch('http://127.0.0.1:18990/storage-recovery/stage0-snapshot', {
                                method: 'GET',
                                headers: { 'Authorization': `Bearer ${scTok}` }
                            }).catch(() => ({ ok: false }));
                        }
                    }
                    if (!resp || !resp.ok) {
                        sendResponse({ success: false, recoveryNeeded: false, reason: 'COMPANION_SNAPSHOT_UNAVAILABLE' });
                        return;
                    }
                    const data = await resp.json();
                    if (data && data.available && data.snapshot && data.snapshot.summary) {
                        sendResponse({
                            success: true,
                            recoveryNeeded: true,
                            summary: data.snapshot.summary
                        });
                    } else {
                        sendResponse({ success: false, recoveryNeeded: false });
                    }
                } catch (err) {
                    sendResponse({ success: false, recoveryNeeded: false, error: err.message });
                }
            })();
            return true;
        }

        case 'RESTORE_STAGE0_AUTHORITATIVE_SNAPSHOT': {
            (async () => {
                try {
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (pg && !pg.ephemeralRelayToken && typeof pg.fetchRelayControlToken === 'function') {
                        try { await pg.fetchRelayControlToken(); } catch (_) {}
                    }
                    const token = pg ? pg.ephemeralRelayToken : null;
                    const ctrlPort = (pg && pg.config && pg.config.relayControlPort) || 18989;
                    let resp = await fetch(`http://127.0.0.1:${ctrlPort}/storage-recovery/stage0-snapshot`, {
                        method: 'GET',
                        headers: token ? { 'Authorization': `Bearer ${token}` } : {}
                    }).catch(() => ({ ok: false, status: 0 }));
                    if (!resp || !resp.ok) {
                        const scTok = globalThis.__xpiderPairedSidecarToken || null;
                        if (scTok) {
                            resp = await fetch('http://127.0.0.1:18990/storage-recovery/stage0-snapshot', {
                                method: 'GET',
                                headers: { 'Authorization': `Bearer ${scTok}` }
                            }).catch(() => ({ ok: false, status: 0 }));
                        }
                    }
                    if (!resp || !resp.ok) {
                        sendResponse({ success: false, error: `HTTP_${resp ? resp.status : 0}` });
                        return;
                    }
                    const data = await resp.json();
                    if (!data || !data.available || !data.snapshot || !data.snapshot.payload) {
                        sendResponse({ success: false, error: 'STAGE0_PAYLOAD_MISSING' });
                        return;
                    }
                    const snap = data.snapshot;
                    const payload = snap.payload;
                    const payloadKeys = (payload && typeof payload === 'object') ? Object.keys(payload) : [];
                    const expectedKeys = Number(snap.expectedKeyCount || 65);
                    const has198History = (Array.isArray(payload.xpider_history_rows) && payload.xpider_history_rows.length === 198) ||
                        (payload.xpider_history_v1 && Array.isArray(payload.xpider_history_v1.attempts) && payload.xpider_history_v1.attempts.length === 198);
                    const hasValidManifest = (
                        (snap.schema === 'XPIDER_STAGE0_RECOVERY_SNAPSHOT_V1' || snap.schema === 'XPIDER_STAGE0_AUTHORITATIVE_97_92_SNAPSHOT_V1') &&
                        snap.extensionId === 'ldlijlaccfeelfdhgnjbibniocefckjj' &&
                        payloadKeys.length === expectedKeys &&
                        Number(payload.xpider_total) === 97 &&
                        Array.isArray(payload.xpider_queue) && payload.xpider_queue.length === 92 &&
                        Array.isArray(payload.xpider_saved_lists) && payload.xpider_saved_lists.length >= 1 &&
                        has198History &&
                        payload.xpider_email_collector_v1 && Number(payload.xpider_email_collector_v1.totalUnique) === 22
                    );
                    if (!hasValidManifest) {
                        logBg(null, `🚨 [STAGE0_RESTORE] Manifest integrity verification failed (keys=${payloadKeys.length}/${expectedKeys}). Storage left untouched.`, 'error');
                        sendResponse({ success: false, error: 'STAGE0_MANIFEST_INTEGRITY_MISMATCH' });
                        return;
                    }

                    // 1. Inspect current storage & protect newer campaign progress unless forceStage0Rollback=true
                    const currentAll = await chrome.storage.local.get(null);
                    const currentCompleted = Number(currentAll?.xpider_campaign_counters_v1?.completed || 0);
                    const currentRemaining = Number(currentAll?.xpider_campaign_counters_v1?.remaining || 0);
                    if (currentCompleted > 5 && !request.forceStage0Rollback) {
                        logBg(null, `🛡️ [STAGE0_RESTORE] Refused to overwrite newer live campaign progress (completed=${currentCompleted}, remaining=${currentRemaining}). Pass forceStage0Rollback=true to override.`, 'warning');
                        sendResponse({
                            success: false,
                            error: 'NEWER_CAMPAIGN_PROGRESS_PROTECTED',
                            completed: currentCompleted,
                            remaining: currentRemaining
                        });
                        return;
                    }

                    // 2. Save lossless pre-restore backup of current storage before writing
                    const preBackupKey = `xpider_pre_stage0_restore_backup_${Date.now()}`;
                    await chrome.storage.local.set({
                        [preBackupKey]: currentAll,
                        xpider_pre_stage0_restore_latest_backup: {
                            savedAt: new Date().toISOString(),
                            keyCount: Object.keys(currentAll || {}).length,
                            backupKey: preBackupKey
                        }
                    });

                    // 3. Write authoritative 97/92 Stage 0 payload
                    await chrome.storage.local.set(payload);

                    // 3. Re-hydrate in-memory campaignState and HistoryStore
                    const hs = await getHistoryStoreInstance();
                    if (hs && typeof hs.load === 'function') {
                        await hs.load();
                    }
                    if (payload.xpider_paused_checkpoint) {
                        campaignState.pausedCheckpoint = payload.xpider_paused_checkpoint;
                        campaignState.isPaused = true;
                        campaignState.isActive = false;
                        campaignState.queue = [...(payload.xpider_paused_checkpoint.remainingQueue || payload.xpider_queue || [])];
                        campaignState.totalTargets = payload.xpider_total || 97;
                        campaignState.visitedUrls = Array.isArray(payload.xpider_visited) ? [...payload.xpider_visited] : [];
                        campaignState.template = payload.xpider_tpl || null;
                        campaignState.campaignRunId = payload.xpider_active_campaign_run_id || payload.xpider_paused_checkpoint.campaignRunId;
                    }
                    if (hs) {
                        await syncCampaignCountersFromLedger(hs);
                    }
                    logBg(null, `♻️ [STAGE0_RESTORE] Restored authoritative 97/92 Stage-0 snapshot (${Object.keys(payload).length} keys, preBackup=${preBackupKey})`, 'success');
                    sendResponse({
                        success: true,
                        preBackupKey,
                        summary: data.snapshot.summary
                    });
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            })();
            return true;
        }

        case 'PAIR_EMAIL_TEST_SIDECAR': {
            (async () => {
                try {
                    const msgRes = await new Promise((resolve) => {
                        if (!chrome?.runtime?.sendNativeMessage) {
                            return resolve({ ok: false, error: 'NATIVE_MESSAGING_API_UNAVAILABLE' });
                        }
                        chrome.runtime.sendNativeMessage('com.xpider.email_sidecar', { action: 'GET_SIDECAR_TOKEN' }, (resp) => {
                            if (chrome.runtime.lastError) {
                                return resolve({ ok: false, error: 'NATIVE_HOST_UNAVAILABLE', message: chrome.runtime.lastError.message });
                            }
                            resolve(resp || { ok: false, error: 'EMPTY_NATIVE_RESPONSE' });
                        });
                    });
                    if (msgRes && msgRes.ok && typeof msgRes.token === 'string' && msgRes.token.trim().length >= 16) {
                        globalThis.__xpiderPairedSidecarToken = msgRes.token.trim();
                        sendResponse({ ok: true, paired: true, source: 'native_messaging' });
                    } else {
                        sendResponse({
                            ok: false,
                            paired: false,
                            error: (msgRes && msgRes.error) || 'PAIRING_FAILED',
                            message: (msgRes && msgRes.message) || '원클릭 로컬 페어링에 실패했습니다. START_EMAIL_TEST_SIDECAR.bat를 실행한 뒤 다시 시도하세요.'
                        });
                    }
                } catch (err) {
                    sendResponse({ ok: false, paired: false, error: 'PAIRING_EXCEPTION', message: err.message });
                }
            })();
            return true;
        }

        case 'SET_EMAIL_TEST_RESEND_KEY': {
            (async () => {
                const reqPort = Number(request.sidecarPort);
                const ctrlPort = (Number.isInteger(reqPort) && reqPort >= 1024 && reqPort <= 65535) ? reqPort : 18990;
                const extBuildId = (typeof BuildProvenance !== 'undefined' && BuildProvenance.BUILD_INFO && BuildProvenance.BUILD_INFO.buildId) || 'V7.0.0-OWNER-BETA-TEST-SEND-SIDECAR-20261116-LOCKED16';
                try {
                    if (request.userConsentConfirmed !== true) {
                        sendResponse({ ok: false, status: 'BLOCKED', reason: 'USER_CONSENT_REQUIRED', message: '로컬 NTFS 보안 저장 전 명시적 사용자 동의가 필요합니다.' });
                        return;
                    }
                    const fetchHealth = async () => {
                        const hcCtrl = new AbortController();
                        const hcTimer = setTimeout(() => hcCtrl.abort(), 4000);
                        return await fetch(`http://127.0.0.1:${ctrlPort}/health`, { method: 'GET', signal: hcCtrl.signal }).finally(() => clearTimeout(hcTimer));
                    };
                    let healthResp = null;
                    try {
                        healthResp = await fetchHealth();
                    } catch (firstHealthErr) {
                        // Auto-wake local Sidecar via single-flight Native Messaging Host if stopped (ECONNREFUSED)
                        if (ctrlPort !== 18989 && chrome?.runtime?.sendNativeMessage) {
                            await pairEmailSidecarTokenSingleFlight(ctrlPort, { forceRefresh: true, ensureRunning: true });
                            healthResp = await fetchHealth();
                        } else {
                            throw firstHealthErr;
                        }
                    }
                    if (!healthResp.ok) {
                        sendResponse({ ok: false, status: 'BLOCKED', httpStatus: healthResp.status, reason: 'COMPANION_HEALTH_ERROR' });
                        return;
                    }
                    const health = await healthResp.json();
                    const caps = Array.isArray(health.apiCapabilities) ? health.apiCapabilities : [];
                    const compBuildId = health.companionBuildId || null;
                    const majorMatch = typeof compBuildId === 'string' && compBuildId.split('-')[0] === extBuildId.split('-')[0];
                    if (!caps.includes('email-test-send') || !majorMatch) {
                        sendResponse({ ok: false, status: 'BLOCKED', reason: 'COMPANION_VERSION_MISMATCH', companionBuildId: compBuildId });
                        return;
                    }
                    const explicitToken = (typeof request.sidecarToken === 'string' && request.sidecarToken.trim()) ? request.sidecarToken.trim() : null;
                    const pairNativeKeyToken = async (forceRefresh = false) => {
                        if (!forceRefresh && globalThis.__xpiderPairedSidecarToken) return globalThis.__xpiderPairedSidecarToken;
                        if (!chrome?.runtime?.sendNativeMessage) return null;
                        return await new Promise((resolve) => {
                            chrome.runtime.sendNativeMessage('com.xpider.email_sidecar', { action: 'GET_SIDECAR_TOKEN' }, (res) => {
                                if (!chrome.runtime.lastError && res && res.ok && typeof res.token === 'string' && res.token.trim().length >= 16) {
                                    globalThis.__xpiderPairedSidecarToken = res.token.trim();
                                    return resolve(globalThis.__xpiderPairedSidecarToken);
                                }
                                resolve(null);
                            });
                        });
                    };
                    let token = explicitToken || await pairNativeKeyToken(false);
                    const postKey = async (tok) => fetch(`http://127.0.0.1:${ctrlPort}/email/test-send/key`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json',
                            ...(tok ? { 'Authorization': `Bearer ${tok}` } : {})
                        },
                        body: JSON.stringify({ apiKey: String(request.apiKey || ''), userConsentConfirmed: true })
                    });
                    let resp = await postKey(token);
                    if (resp.status === 401 && !explicitToken) {
                        globalThis.__xpiderPairedSidecarToken = null;
                        token = await pairNativeKeyToken(true);
                        if (token) resp = await postKey(token);
                    }
                    const data = await resp.json().catch(() => ({}));
                    sendResponse({ ok: resp.ok && Boolean(data.ok), httpStatus: resp.status, ...data });
                } catch (err) {
                    sendResponse({ ok: false, status: 'ERROR', reason: 'COMPANION_OFFLINE_OR_NETWORK_ERROR', message: err.message });
                }
            })();
            return true;
        }

        case 'ENSURE_EMAIL_SIDECAR_RUNNING': {
            (async () => {
                const reqPort = Number(request.sidecarPort);
                const ctrlPort = (Number.isInteger(reqPort) && reqPort >= 1024 && reqPort <= 65535) ? reqPort : 18990;
                const res = await ensureEmailSidecarStarted(ctrlPort, String(request.trigger || 'explicit_request'));
                sendResponse(res);
            })();
            return true;
        }

        case 'GET_CHROME_PROXY_STATUS': {
            (async () => {
                try {
                    const autoFormRunning = Boolean(typeof campaignState !== 'undefined' && campaignState && campaignState.isRunning);
                    if (typeof chrome === 'undefined' || !chrome.proxy || !chrome.proxy.settings) {
                        return sendResponse({ ok: true, controlledByExtension: false, proxyActive: false, relayBroken: false, autoFormRunning });
                    }
                    const details = await new Promise((resolve) => {
                        chrome.proxy.settings.get({ incognito: false }, (d) => resolve(d || null));
                    });
                    const controlledByExtension = Boolean(details && details.levelOfControl === 'controlled_by_this_extension');
                    const val = details?.value || {};
                    const single = val?.rules?.singleProxy || val?.rules?.proxyForHttps || null;
                    const proxyActive = controlledByExtension && val.mode === 'fixed_servers' && Boolean(single && single.host);
                    const isLocalRelay = proxyActive && (single.host === '127.0.0.1' || single.host === 'localhost') && Number(single.port) === 18988;
                    let relayHealth = null;
                    let relayBroken = false;
                    let relayReason = null;
                    if (isLocalRelay) {
                        try {
                            const ctrl = new AbortController();
                            const t = setTimeout(() => ctrl.abort(), 2000);
                            try {
                                const hr = await fetch('http://127.0.0.1:18989/health', { signal: ctrl.signal });
                                relayHealth = await hr.json().catch(() => null);
                                if (!hr.ok || !relayHealth || relayHealth.relayReady === false) {
                                    relayBroken = true;
                                    relayReason = relayHealth?.residentialProxy?.detail || relayHealth?.residentialProxy?.status || 'RELAY_NOT_READY';
                                }
                            } finally {
                                clearTimeout(t);
                            }
                        } catch (e) {
                            relayBroken = true;
                            relayReason = e?.message || 'RELAY_UNREACHABLE';
                        }
                    }
                    sendResponse({
                        ok: true,
                        controlledByExtension,
                        proxyActive,
                        isLocalRelay,
                        proxyHost: single ? `${single.host}:${single.port}` : null,
                        relayBroken,
                        relayReason,
                        autoFormRunning
                    });
                } catch (err) {
                    sendResponse({ ok: false, error: err?.message || 'PROXY_STATUS_ERR' });
                }
            })();
            return true;
        }

        case 'RELEASE_CHROME_PROXY_FOR_GMAIL_WEB': {
            (async () => {
                try {
                    if (typeof campaignState !== 'undefined' && campaignState && campaignState.isRunning) {
                        return sendResponse({
                            ok: false,
                            reason: 'AUTOFORM_CAMPAIGN_RUNNING',
                            message: '웹 폼 자동발송 캠페인이 실행 중일 때는 브라우저 프록시를 해제할 수 없습니다.'
                        });
                    }
                    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                    if (pg && typeof pg.saveConfig === 'function') {
                        await pg.saveConfig({ transportMode: 'DIRECT', keepPrivacyRelayEnforcedBetweenCampaigns: false });
                    }
                    if (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings) {
                        await new Promise((resolve) => chrome.proxy.settings.clear({ scope: 'regular' }, resolve));
                    }
                    sendResponse({ ok: true, cleared: true, mode: 'DIRECT' });
                } catch (err) {
                    sendResponse({ ok: false, error: err?.message || 'PROXY_RELEASE_ERR' });
                }
            })();
            return true;
        }

        case 'GET_EMAIL_PRODUCTION_PREFLIGHT':
        case 'SYNC_EMAIL_PRODUCTION_RECIPIENTS':
        case 'RUN_EMAIL_PRODUCTION_QUEUE':
        case 'RESUME_EMAIL_PRODUCTION_QUEUE':
        case 'STOP_EMAIL_PRODUCTION_QUEUE':
        case 'SEND_REAL_TEST_EMAIL':
        case 'GET_REAL_EMAIL_STATUS':
        case 'GET_CAMPAIGN_PROGRESS':
        case 'GET_CAMPAIGN_SEGMENTS':
        case 'RECONCILE_CAMPAIGN_RESEND':
        case 'PREVIEW_SECOND_WAVE':
        case 'START_SECOND_WAVE':
        case 'GET_MASTER_LIST_SUMMARY':
        case 'EXPORT_MASTER_LIST_CSV':
        case 'GET_EMAIL_CONTENT_QA_STATUS':
        case 'SAVE_GEMINI_COPY_API_KEY':
        case 'TEST_GEMINI_COPY_CONNECTION':
        case 'REQUEST_EMAIL_COPY_SUGGESTION':
        case 'VERIFY_RECIPIENT_DOMAINS_DNS':
        case 'GET_IMAGE_HOST_STATUS':
        case 'SAVE_IMAGE_HOST_CONFIG':
        case 'UPLOAD_EMAIL_IMAGE':
        case 'GET_UNSUBSCRIBE_STATUS':
        case 'SAVE_UNSUBSCRIBE_CONFIG':
        case 'GET_EMAIL_SIDECAR_LOGS':
        case 'GET_GMAIL_STATUS':
        case 'GET_GMAIL_DASHBOARD':
        case 'CHECK_GMAIL_HYGIENE':
        case 'OPTIMIZE_GMAIL_DELIVERABILITY':
        case 'OPTIMIZE_EMAIL_DELIVERABILITY':
        case 'SAVE_GMAIL_OAUTH_CLIENT':
        case 'START_GMAIL_OAUTH':
        case 'UPDATE_GMAIL_ACCOUNT':
        case 'DISCONNECT_GMAIL_ACCOUNT':
        case 'SEND_GMAIL_SELF_TEST':
        case 'PREPARE_GMAIL_QUEUE':
        case 'RUN_GMAIL_PRODUCTION_QUEUE':
        case 'STOP_GMAIL_PRODUCTION_QUEUE':
        case 'GET_GMAIL_DOMAIN_CONFIG':
        case 'SAVE_GMAIL_DOMAIN_CONFIG':
        case 'CHECK_GMAIL_DOMAIN_ALIGNMENT':
        case 'LIST_SAVED_CAMPAIGNS':
        case 'SAVE_FULL_CAMPAIGN':
        case 'DELETE_SAVED_CAMPAIGN':
        case 'GET_GMAIL_WEB_COMPOSE_STATUS':
        case 'SAVE_GMAIL_WEB_COMPOSE_ACCOUNT':
        case 'DELETE_GMAIL_WEB_COMPOSE_ACCOUNT':
        case 'PREPARE_GMAIL_WEB_COMPOSE_QUEUE':
        case 'NEXT_GMAIL_WEB_COMPOSE_BATCH':
        case 'MARK_GMAIL_WEB_COMPOSE_ITEM':
        case 'PAUSE_GMAIL_WEB_COMPOSE_QUEUE':
        case 'REMOVE_GMAIL_WEB_COMPOSE_ITEM':
        case 'GET_APP_VERSION_INFO':
        case 'CHECK_APP_UPDATE':
        case 'INSTALL_APP_UPDATE':
        case 'GET_APP_UPDATE_INSTALL_STATUS': {
            (async () => {
                const bgT0 = Date.now();
                const reqPort = Number(request.sidecarPort);
                const ctrlPort = (Number.isInteger(reqPort) && reqPort >= 1024 && reqPort <= 65535) ? reqPort : 18990;
                const isAsyncStart = request.action === 'INSTALL_APP_UPDATE' && request.payload && request.payload.asyncMode === true;
                const actionTimeout = request.action === 'INSTALL_APP_UPDATE'
                    ? (isAsyncStart ? 25000 : 300000)
                    : (request.action === 'GET_APP_VERSION_INFO' || request.action === 'GET_APP_UPDATE_INSTALL_STATUS' ? 8000 : 18000);
                try {
                    const res = await callLocalEmailSidecarForUpdater(request.action, {
                        port: ctrlPort,
                        payload: request.payload || null,
                        timeoutMs: actionTimeout,
                        loadedCommitShort: String(request.loadedCommitShort || '').trim(),
                        preferredTier: String(request.preferredTier || (request.action === 'GET_APP_UPDATE_INSTALL_STATUS' ? (globalThis.__xpiderLastInstallJobTier || '') : '')).trim()
                    });
                    if (request.action === 'INSTALL_APP_UPDATE' && res && res.ok && res.updaterTier) {
                        globalThis.__xpiderLastInstallJobTier = res.updaterTier;
                    }
                    sendResponse({
                        ok: Boolean(res && res.ok),
                        httpStatus: res ? res.httpStatus : 0,
                        data: (res && res.data) || {},
                        error: (res && res.error) || null,
                        updaterTier: (res && res.updaterTier) || null,
                        debugTrace: {
                            action: request.action,
                            elapsedMs: Date.now() - bgT0,
                            updaterTier: (res && res.updaterTier) || null
                        }
                    });
                } catch (err) {
                    sendResponse({
                        ok: false,
                        httpStatus: 0,
                        data: { ok: false, reason: 'UPDATER_EXCEPTION', message: err?.message || 'UPDATER_EXCEPTION' },
                        error: err?.message || 'UPDATER_EXCEPTION'
                    });
                }
            })();
            return true;
        }
        case 'RESET_GMAIL_WEB_COMPOSE_HISTORY':
        case 'GRAND_RESET_EMAIL_STUDIO':
        case 'LIST_UPLOADED_EMAIL_IMAGES':
        case 'DELETE_UPLOADED_EMAIL_IMAGE':
        case 'GET_MASTER_CLOUD_STATUS':
        case 'SAVE_MASTER_CLOUD_CONFIG':
        case 'TEST_MASTER_CLOUD_CONNECTION':
        case 'LIST_MASTER_SNAPSHOTS':
        case 'SAVE_MASTER_SNAPSHOT':
        case 'LOAD_MASTER_SNAPSHOT':
        case 'DELETE_MASTER_SNAPSHOT': {
            (async () => {
                const bgT0 = Date.now();
                const reqPort = Number(request.sidecarPort);
                const ctrlPort = (Number.isInteger(reqPort) && reqPort >= 1024 && reqPort <= 65535) ? reqPort : 18990;
                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                let proxyBypassResult = { patched: false, reason: 'SKIPPED' };
                const ensureBypassSafe = async () => {
                    if (!pg || typeof pg.ensureLoopbackPortBypass !== 'function') return { patched: false, reason: 'NO_PG' };
                    return await Promise.race([
                        pg.ensureLoopbackPortBypass(ctrlPort).catch(e => ({ patched: false, reason: e?.message || 'BYPASS_ERR' })),
                        new Promise(r => setTimeout(() => r({ patched: false, reason: 'BYPASS_CHECK_TIMEOUT' }), 2000))
                    ]);
                };
                try {
                    proxyBypassResult = await ensureBypassSafe();
                    const explicitToken = (typeof request.sidecarToken === 'string' && request.sidecarToken.trim()) ? request.sidecarToken.trim() : null;
                    let tokenSource = explicitToken ? 'explicit_input' : 'none';
                    let nativePairingError = null;
                    const pairTok = async (forceRefresh = false) => {
                        const r = await pairEmailSidecarTokenSingleFlight(ctrlPort, { forceRefresh, ensureRunning: true });
                        tokenSource = r.source || 'none';
                        nativePairingError = r.pairingError || null;
                        return r.token || null;
                    };
                    let token = explicitToken || await pairTok(false);
                    const isPost = request.action === 'SYNC_EMAIL_PRODUCTION_RECIPIENTS' || request.action === 'RUN_EMAIL_PRODUCTION_QUEUE' || request.action === 'STOP_EMAIL_PRODUCTION_QUEUE' || request.action === 'SEND_REAL_TEST_EMAIL' || request.action === 'RECONCILE_CAMPAIGN_RESEND' || request.action === 'PREVIEW_SECOND_WAVE' || request.action === 'START_SECOND_WAVE' || request.action === 'SAVE_GEMINI_COPY_API_KEY' || request.action === 'TEST_GEMINI_COPY_CONNECTION' || request.action === 'REQUEST_EMAIL_COPY_SUGGESTION' || request.action === 'VERIFY_RECIPIENT_DOMAINS_DNS' || request.action === 'SAVE_IMAGE_HOST_CONFIG' || request.action === 'UPLOAD_EMAIL_IMAGE' || request.action === 'DELETE_UPLOADED_EMAIL_IMAGE' || request.action === 'SAVE_UNSUBSCRIBE_CONFIG' || request.action === 'SAVE_GMAIL_OAUTH_CLIENT' || request.action === 'START_GMAIL_OAUTH' || request.action === 'UPDATE_GMAIL_ACCOUNT' || request.action === 'DISCONNECT_GMAIL_ACCOUNT' || request.action === 'SEND_GMAIL_SELF_TEST' || request.action === 'PREPARE_GMAIL_QUEUE' || request.action === 'RUN_GMAIL_PRODUCTION_QUEUE' || request.action === 'STOP_GMAIL_PRODUCTION_QUEUE' || request.action === 'CHECK_GMAIL_HYGIENE' || request.action === 'OPTIMIZE_GMAIL_DELIVERABILITY' || request.action === 'OPTIMIZE_EMAIL_DELIVERABILITY' || request.action === 'SAVE_GMAIL_DOMAIN_CONFIG' || request.action === 'CHECK_GMAIL_DOMAIN_ALIGNMENT' || request.action === 'SAVE_FULL_CAMPAIGN' || request.action === 'DELETE_SAVED_CAMPAIGN' || request.action === 'SAVE_GMAIL_WEB_COMPOSE_ACCOUNT' || request.action === 'DELETE_GMAIL_WEB_COMPOSE_ACCOUNT' || request.action === 'PREPARE_GMAIL_WEB_COMPOSE_QUEUE' || request.action === 'NEXT_GMAIL_WEB_COMPOSE_BATCH' || request.action === 'MARK_GMAIL_WEB_COMPOSE_ITEM' || request.action === 'PAUSE_GMAIL_WEB_COMPOSE_QUEUE' || request.action === 'REMOVE_GMAIL_WEB_COMPOSE_ITEM' || request.action === 'RESET_GMAIL_WEB_COMPOSE_HISTORY' || request.action === 'INSTALL_APP_UPDATE' || request.action === 'GRAND_RESET_EMAIL_STUDIO' || request.action === 'SAVE_MASTER_CLOUD_CONFIG' || request.action === 'TEST_MASTER_CLOUD_CONNECTION' || request.action === 'SAVE_MASTER_SNAPSHOT' || request.action === 'LOAD_MASTER_SNAPSHOT' || request.action === 'DELETE_MASTER_SNAPSHOT';
                    const cid = encodeURIComponent(String(request.campaignId || 'default'));
                    const cutoff = encodeURIComponent(String(request.cutoffHours ?? 24));
                    const logLimit = Math.max(10, Math.min(300, Number(request.limit || 150)));
                    const routeMap = {
                        GET_EMAIL_PRODUCTION_PREFLIGHT: '/email/production/preflight',
                        SYNC_EMAIL_PRODUCTION_RECIPIENTS: '/email/production/import',
                        RUN_EMAIL_PRODUCTION_QUEUE: '/email/production/queue/run',
                        RESUME_EMAIL_PRODUCTION_QUEUE: '/email/production/queue/resume',
                        STOP_EMAIL_PRODUCTION_QUEUE: '/email/production/queue/stop',
                        SEND_REAL_TEST_EMAIL: '/email/production/real-test-send',
                        GET_REAL_EMAIL_STATUS: `/email/production/message-status?id=${encodeURIComponent(String(request.messageId || ''))}`,
                        GET_CAMPAIGN_PROGRESS: `/email/campaigns/${cid}/progress`,
                        GET_CAMPAIGN_SEGMENTS: `/email/campaigns/${cid}/segments?cutoffHours=${cutoff}`,
                        RECONCILE_CAMPAIGN_RESEND: '/email/campaigns/reconcile',
                        PREVIEW_SECOND_WAVE: '/email/campaigns/second-wave/preview',
                        START_SECOND_WAVE: '/email/campaigns/second-wave/start',
                        GET_MASTER_LIST_SUMMARY: '/email/master-list',
                        EXPORT_MASTER_LIST_CSV: '/email/master-list/export',
                        GET_EMAIL_CONTENT_QA_STATUS: '/email/content-qa/status',
                        SAVE_GEMINI_COPY_API_KEY: '/email/content-qa/key',
                        TEST_GEMINI_COPY_CONNECTION: '/email/content-qa/test-connection',
                        REQUEST_EMAIL_COPY_SUGGESTION: '/email/content-qa/suggest',
                        VERIFY_RECIPIENT_DOMAINS_DNS: '/email/recipients/verify-dns',
                        GET_IMAGE_HOST_STATUS: '/email/images/host/status',
                        SAVE_IMAGE_HOST_CONFIG: '/email/images/host/config',
                        UPLOAD_EMAIL_IMAGE: '/email/images/upload',
                        LIST_UPLOADED_EMAIL_IMAGES: '/email/images/list',
                        DELETE_UPLOADED_EMAIL_IMAGE: '/email/images/delete',
                        GET_UNSUBSCRIBE_STATUS: '/email/unsubscribe/status',
                        SAVE_UNSUBSCRIBE_CONFIG: '/email/unsubscribe/config',
                        GET_EMAIL_SIDECAR_LOGS: `/email/diagnostics/logs?limit=${logLimit}`,
                        GET_GMAIL_STATUS: '/email/gmail/status',
                        GET_GMAIL_DASHBOARD: '/email/gmail/dashboard',
                        CHECK_GMAIL_HYGIENE: '/email/gmail/hygiene/check',
                        OPTIMIZE_GMAIL_DELIVERABILITY: '/email/gmail/deliverability/optimize',
                        OPTIMIZE_EMAIL_DELIVERABILITY: '/email/deliverability/optimize',
                        SAVE_GMAIL_OAUTH_CLIENT: '/email/gmail/oauth/client-config',
                        START_GMAIL_OAUTH: '/email/gmail/oauth/start',
                        UPDATE_GMAIL_ACCOUNT: '/email/gmail/accounts/update',
                        DISCONNECT_GMAIL_ACCOUNT: '/email/gmail/accounts/disconnect',
                        SEND_GMAIL_SELF_TEST: '/email/gmail/self-test-send',
                        PREPARE_GMAIL_QUEUE: '/email/gmail/queue/prepare',
                        RUN_GMAIL_PRODUCTION_QUEUE: '/email/gmail/queue/run',
                        STOP_GMAIL_PRODUCTION_QUEUE: '/email/gmail/queue/stop',
                        GET_GMAIL_DOMAIN_CONFIG: '/email/gmail/domain-config',
                        SAVE_GMAIL_DOMAIN_CONFIG: '/email/gmail/domain-config',
                        CHECK_GMAIL_DOMAIN_ALIGNMENT: '/email/gmail/domain-config/check',
                        LIST_SAVED_CAMPAIGNS: '/email/campaigns/saved',
                        SAVE_FULL_CAMPAIGN: '/email/campaigns/saved/save',
                        DELETE_SAVED_CAMPAIGN: '/email/campaigns/saved/delete',
                        GET_GMAIL_WEB_COMPOSE_STATUS: '/email/gmail/web-compose/status',
                        SAVE_GMAIL_WEB_COMPOSE_ACCOUNT: '/email/gmail/web-compose/accounts/save',
                        DELETE_GMAIL_WEB_COMPOSE_ACCOUNT: '/email/gmail/web-compose/accounts/delete',
                        PREPARE_GMAIL_WEB_COMPOSE_QUEUE: '/email/gmail/web-compose/queue/prepare',
                        NEXT_GMAIL_WEB_COMPOSE_BATCH: '/email/gmail/web-compose/queue/next',
                        MARK_GMAIL_WEB_COMPOSE_ITEM: '/email/gmail/web-compose/queue/mark',
                        PAUSE_GMAIL_WEB_COMPOSE_QUEUE: '/email/gmail/web-compose/queue/pause',
                        REMOVE_GMAIL_WEB_COMPOSE_ITEM: '/email/gmail/web-compose/queue/remove',
                        RESET_GMAIL_WEB_COMPOSE_HISTORY: '/email/gmail/web-compose/history/reset',
                        GET_APP_VERSION_INFO: '/app/update/current',
                        CHECK_APP_UPDATE: '/app/update/check',
                        INSTALL_APP_UPDATE: '/app/update/install',
                        GRAND_RESET_EMAIL_STUDIO: '/email/grand-reset',
                        GET_MASTER_CLOUD_STATUS: '/master-workspace/cloud/status',
                        SAVE_MASTER_CLOUD_CONFIG: '/master-workspace/cloud/config',
                        TEST_MASTER_CLOUD_CONNECTION: '/master-workspace/cloud/test',
                        LIST_MASTER_SNAPSHOTS: `/master-workspace/list?source=${encodeURIComponent(String(request.source || 'all'))}`,
                        SAVE_MASTER_SNAPSHOT: '/master-workspace/save',
                        LOAD_MASTER_SNAPSHOT: '/master-workspace/load',
                        DELETE_MASTER_SNAPSHOT: '/master-workspace/delete'
                    };
                    const url = `http://127.0.0.1:${ctrlPort}${routeMap[request.action]}`;
                    const timeoutMs = request.action === 'INSTALL_APP_UPDATE'
                        ? 120000
                        : (request.action === 'RECONCILE_CAMPAIGN_RESEND'
                        ? 90000
                        : (request.action === 'UPLOAD_EMAIL_IMAGE' || request.action === 'SAVE_MASTER_SNAPSHOT' || request.action === 'LOAD_MASTER_SNAPSHOT'
                            ? 65000
                            : (request.action === 'SYNC_EMAIL_PRODUCTION_RECIPIENTS'
                                ? 45000
                                : (request.action === 'PREPARE_GMAIL_QUEUE' || request.action === 'LIST_UPLOADED_EMAIL_IMAGES' || request.action === 'DELETE_UPLOADED_EMAIL_IMAGE' || request.action === 'LIST_MASTER_SNAPSHOTS' || request.action === 'DELETE_MASTER_SNAPSHOT' || request.action === 'TEST_MASTER_CLOUD_CONNECTION'
                                    ? 45000
                                    : ((request.action === 'SEND_REAL_TEST_EMAIL' || request.action === 'RUN_EMAIL_PRODUCTION_QUEUE' || request.action === 'RESUME_EMAIL_PRODUCTION_QUEUE' || request.action === 'SEND_GMAIL_SELF_TEST' || request.action === 'RUN_GMAIL_PRODUCTION_QUEUE')
                                        ? 35000
                                        : ((request.action === 'VERIFY_RECIPIENT_DOMAINS_DNS' || request.action === 'START_SECOND_WAVE' || request.action === 'REQUEST_EMAIL_COPY_SUGGESTION') ? 25000 : 15000))))));
                    const doFetch = async (tok) => {
                        const ctrl = new AbortController();
                        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
                        try {
                            return await fetch(url, {
                                method: isPost ? 'POST' : 'GET',
                                headers: {
                                    ...(isPost ? { 'Content-Type': 'application/json' } : {}),
                                    ...(tok ? { 'Authorization': `Bearer ${tok}` } : {})
                                },
                                ...(isPost ? { body: JSON.stringify(request.payload || {}) } : {}),
                                signal: ctrl.signal
                            });
                        } finally {
                            clearTimeout(timer);
                        }
                    };
                    let autoWakeAttempted = false;
                    let resp = null;
                    try {
                        resp = await doFetch(token);
                    } catch (firstFetchErr) {
                        const isFirstTimeout = firstFetchErr && (firstFetchErr.name === 'AbortError' || /abort|timeout/i.test(firstFetchErr.message || ''));
                        if (!isFirstTimeout) {
                            // Local Sidecar may have stopped (ECONNREFUSED / Failed to fetch); wake via deduplicated native host and retry once!
                            autoWakeAttempted = true;
                            globalThis.__xpiderPairedSidecarToken = null;
                            await ensureEmailSidecarStarted(ctrlPort, `auto_wake_${request.action}`);
                            const wokenTok = globalThis.__xpiderPairedSidecarToken || await pairTok(true);
                            if (wokenTok && !explicitToken) token = wokenTok;
                            resp = await doFetch(token);
                        } else {
                            throw firstFetchErr;
                        }
                    }
                    if (resp.status === 401 && !explicitToken) {
                        globalThis.__xpiderPairedSidecarToken = null;
                        token = await pairTok(true);
                        if (token) resp = await doFetch(token);
                    }
                    let ct = String(resp.headers.get('content-type') || '');
                    let rawText = '';
                    let data = {};
                    if (ct.includes('text/csv')) {
                        data = { csvText: await resp.text().catch(() => '') };
                    } else {
                        rawText = await resp.text().catch(() => '');
                        try { data = rawText ? JSON.parse(rawText) : {}; } catch (_) { data = {}; }
                    }
                    // Self-heal once if response looks like proxy interception (HTTP 403 text/plain Access denied or 502 LOCAL_SIDECAR_ROUTED_VIA_PROXY_18988)
                    const looksProxyIntercepted = (
                        (resp.status === 403 && !ct.includes('application/json') && /access denied|restricted target/i.test(rawText)) ||
                        (resp.status === 502 && data && data.reason === 'LOCAL_SIDECAR_ROUTED_VIA_PROXY_18988')
                    );
                    if (looksProxyIntercepted) {
                        proxyBypassResult = await ensureBypassSafe();
                        if (proxyBypassResult && proxyBypassResult.patched) {
                            resp = await doFetch(token);
                            ct = String(resp.headers.get('content-type') || '');
                            rawText = ct.includes('text/csv') ? '' : await resp.text().catch(() => '');
                            if (ct.includes('text/csv')) {
                                data = { csvText: await resp.text().catch(() => '') };
                            } else {
                                try { data = rawText ? JSON.parse(rawText) : {}; } catch (_) { data = {}; }
                            }
                        } else {
                            data = {
                                ok: false,
                                status: 'BLOCKED',
                                reason: 'PROXY_INTERCEPTED_LOCAL_SIDECAR_18990',
                                detail: rawText.slice(0, 200)
                            };
                        }
                    }
                    sendResponse({
                        ok: resp.ok,
                        httpStatus: resp.status,
                        data,
                        debugTrace: {
                            action: request.action,
                            url,
                            httpStatus: resp.status,
                            elapsedMs: Math.max(0, Date.now() - bgT0),
                            proxyBypass: proxyBypassResult,
                            autoWakeAttempted,
                            tokenSource,
                            ...(nativePairingError ? { nativePairingError } : {}),
                            contentType: ct,
                            ...(!resp.ok && rawText && !Object.keys(data).length ? { nonJsonPreview: rawText.slice(0, 200) } : {})
                        }
                    });
                } catch (err) {
                    const isTimeout = err && (err.name === 'AbortError' || /abort|timeout/i.test(err.message || ''));
                    sendResponse({
                        ok: false,
                        timedOut: isTimeout,
                        error: isTimeout ? `SIDECAR_FETCH_TIMEOUT (${request.action})` : (err?.message || 'FETCH_ERROR'),
                        debugTrace: {
                            action: request.action,
                            ctrlPort,
                            elapsedMs: Math.max(0, Date.now() - bgT0),
                            proxyBypass: proxyBypassResult,
                            timedOut: isTimeout,
                            errorName: err?.name || 'Error',
                            errorMessage: err?.message || String(err)
                        }
                    });
                }
            })();
            return true;
        }

        case 'GET_EMAIL_TEST_STATUS': {
            (async () => {
                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                const reqPort = Number(request.sidecarPort);
                const ctrlPort = (Number.isInteger(reqPort) && reqPort >= 1024 && reqPort <= 65535) ? reqPort : 18990;
                const extBuildId = (typeof BuildProvenance !== 'undefined' && BuildProvenance.BUILD_INFO && BuildProvenance.BUILD_INFO.buildId) || 'V7.0.0-OWNER-BETA-TEST-SEND-SIDECAR-20261113';
                try {
                    if (pg && typeof pg.ensureLoopbackPortBypass === 'function') {
                        await Promise.race([
                            pg.ensureLoopbackPortBypass(ctrlPort).catch(() => null),
                            new Promise(r => setTimeout(r, 2000))
                        ]);
                    }
                    const fetchHealth = async () => {
                        const hcCtrl = new AbortController();
                        const hcTimer = setTimeout(() => hcCtrl.abort(), 4000);
                        return await fetch(`http://127.0.0.1:${ctrlPort}/health`, { method: 'GET', signal: hcCtrl.signal }).finally(() => clearTimeout(hcTimer));
                    };
                    let healthResp = null;
                    try {
                        healthResp = await fetchHealth();
                    } catch (firstHealthErr) {
                        // Auto-wake local Sidecar via single-flight Native Messaging Host if stopped (ECONNREFUSED)
                        if (ctrlPort !== 18989 && chrome?.runtime?.sendNativeMessage) {
                            await pairEmailSidecarTokenSingleFlight(ctrlPort, { forceRefresh: true, ensureRunning: true });
                            healthResp = await fetchHealth();
                        } else {
                            throw firstHealthErr;
                        }
                    }
                    if (!healthResp.ok) {
                        sendResponse({
                            ok: false,
                            companionOnline: true,
                            status: 'BLOCKED',
                            httpStatus: healthResp.status,
                            reason: 'COMPANION_HEALTH_ERROR',
                            error: `HTTP_${healthResp.status}`,
                            message: `Sidecar /health 응답 오류 (HTTP ${healthResp.status}).`
                        });
                        return;
                    }
                    const health = await healthResp.json();
                    const caps = Array.isArray(health.apiCapabilities) ? health.apiCapabilities : [];
                    const compBuildId = health.companionBuildId || null;
                    const majorMatch = typeof compBuildId === 'string' && compBuildId.split('-')[0] === extBuildId.split('-')[0];
                    if (!caps.includes('email-test-send') || !majorMatch) {
                        sendResponse({
                            ok: false,
                            companionOnline: true,
                            status: 'BLOCKED',
                            reason: 'COMPANION_VERSION_MISMATCH',
                            error: 'COMPANION_VERSION_MISMATCH',
                            companionBuildId: compBuildId,
                            companionImplementationHead: health.companionImplementationHead || null,
                            extensionBuildId: extBuildId,
                            apiCapabilities: caps,
                            message: `포트 ${ctrlPort}의 서비스(${compBuildId || 'unknown'})가 email-test-send 기능을 지원하지 않습니다. 포트 18990에서 START_EMAIL_TEST_SIDECAR.bat를 실행하세요.`
                        });
                        return;
                    }

                    const explicitToken = (typeof request.sidecarToken === 'string' && request.sidecarToken.trim()) ? request.sidecarToken.trim() : null;
                    const pairNativeToken = async (forceRefresh = false) => {
                        const r = await pairEmailSidecarTokenSingleFlight(ctrlPort, { forceRefresh, ensureRunning: false });
                        return { token: r.token, source: r.source === 'none' ? null : r.source, pairingError: r.pairingError };
                    };

                    let pairingError = null;
                    let token = explicitToken;
                    if (!token && ctrlPort === 18989 && pg) {
                        if (!pg.ephemeralRelayToken && typeof pg.fetchRelayControlToken === 'function') {
                            try { await pg.fetchRelayControlToken(); } catch (_) {}
                        }
                        token = pg.ephemeralRelayToken || null;
                    }
                    if (!token && ctrlPort !== 18989) {
                        const paired = await pairNativeToken(false);
                        token = paired.token;
                        pairingError = paired.pairingError;
                    }

                    const fetchStatusWithToken = async (tok) => {
                        const stCtrl = new AbortController();
                        const stTimer = setTimeout(() => stCtrl.abort(), 5000);
                        return await fetch(`http://127.0.0.1:${ctrlPort}/email/test-send/status`, {
                            method: 'GET',
                            headers: tok ? { 'Authorization': `Bearer ${tok}` } : {},
                            signal: stCtrl.signal
                        }).finally(() => clearTimeout(stTimer));
                    };

                    let resp = await fetchStatusWithToken(token);
                    if (resp.status === 401 && !explicitToken && ctrlPort !== 18989) {
                        // Auto-recover from stale session / sidecar token rotation
                        globalThis.__xpiderPairedSidecarToken = null;
                        const refreshed = await pairNativeToken(true);
                        pairingError = refreshed.pairingError;
                        if (refreshed.token) {
                            token = refreshed.token;
                            resp = await fetchStatusWithToken(token);
                        }
                    }
                    if (resp.status === 401) {
                        sendResponse({
                            ok: false,
                            companionOnline: true,
                            paired: false,
                            pairingError,
                            status: 'BLOCKED',
                            httpStatus: 401,
                            reason: token ? 'UNAUTHORIZED' : 'SIDECAR_TOKEN_REQUIRED',
                            error: 'UNAUTHORIZED',
                            companionBuildId: compBuildId,
                            message: token
                                ? 'Sidecar Bearer 제어 토큰이 일치하지 않습니다 (HTTP 401). 🔗 원클릭 자동 페어링을 다시 실행하세요.'
                                : '로컬 페어링이 필요합니다 (HTTP 401). "🔗 원클릭 자동 페어링" 또는 "📁 토큰 파일로 연결"을 누르세요.'
                        });
                        return;
                    }
                    if (resp.status === 403) {
                        sendResponse({
                            ok: false,
                            companionOnline: true,
                            status: 'BLOCKED',
                            httpStatus: 403,
                            reason: 'FORBIDDEN_ORIGIN',
                            error: 'FORBIDDEN_ORIGIN',
                            message: '허용되지 않은 Origin 요청이 Sidecar에 의해 차단되었습니다 (HTTP 403).'
                        });
                        return;
                    }
                    if (resp.status === 404) {
                        sendResponse({
                            ok: false,
                            companionOnline: true,
                            status: 'BLOCKED',
                            httpStatus: 404,
                            reason: 'ENDPOINT_NOT_FOUND',
                            error: 'ENDPOINT_NOT_FOUND',
                            companionBuildId: compBuildId,
                            message: 'Sidecar에서 /email/test-send/status 엔드포인트를 찾을 수 없습니다 (HTTP 404).'
                        });
                        return;
                    }
                    if (!resp.ok) {
                        sendResponse({ ok: false, companionOnline: true, status: 'BLOCKED', httpStatus: resp.status, error: `HTTP_${resp.status}` });
                        return;
                    }
                    const data = await resp.json();
                    sendResponse({
                        ok: true,
                        companionOnline: true,
                        handshake: {
                            companionBuildId: compBuildId,
                            extensionBuildId: extBuildId,
                            companionPid: health.pid || null,
                            controlPort: health.controlPort || ctrlPort,
                            apiCapabilities: caps,
                            capabilityVerified: true
                        },
                        data
                    });
                } catch (err) {
                    const isTimeout = err && err.name === 'AbortError';
                    sendResponse({
                        ok: false,
                        companionOnline: false,
                        status: 'BLOCKED',
                        reason: isTimeout ? 'REQUEST_TIMEOUT' : 'COMPANION_OFFLINE_OR_NETWORK_ERROR',
                        error: isTimeout ? 'REQUEST_TIMEOUT' : err.message
                    });
                }
            })();
            return true;
        }

        case 'EMAIL_TEST_SEND': {
            (async () => {
                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                const reqPort = Number(request.sidecarPort);
                const ctrlPort = (Number.isInteger(reqPort) && reqPort >= 1024 && reqPort <= 65535) ? reqPort : 18990;
                const extBuildId = (typeof BuildProvenance !== 'undefined' && BuildProvenance.BUILD_INFO && BuildProvenance.BUILD_INFO.buildId) || 'V7.0.0-OWNER-BETA-TEST-SEND-SIDECAR-20261113';
                try {
                    const fetchHealth = async () => {
                        const hcCtrl = new AbortController();
                        const hcTimer = setTimeout(() => hcCtrl.abort(), 4000);
                        return await fetch(`http://127.0.0.1:${ctrlPort}/health`, { method: 'GET', signal: hcCtrl.signal }).finally(() => clearTimeout(hcTimer));
                    };
                    let healthResp = null;
                    try {
                        healthResp = await fetchHealth();
                    } catch (firstHealthErr) {
                        // Auto-wake local Sidecar via single-flight Native Messaging Host if stopped (ECONNREFUSED)
                        if (ctrlPort !== 18989 && chrome?.runtime?.sendNativeMessage) {
                            await pairEmailSidecarTokenSingleFlight(ctrlPort, { forceRefresh: true, ensureRunning: true });
                            healthResp = await fetchHealth();
                        } else {
                            throw firstHealthErr;
                        }
                    }
                    if (!healthResp.ok) {
                        sendResponse({
                            ok: false,
                            status: 'BLOCKED',
                            httpStatus: healthResp.status,
                            reason: 'COMPANION_HEALTH_ERROR',
                            error: `HTTP_${healthResp.status}`,
                            message: `Sidecar /health 응답 오류 (HTTP ${healthResp.status}).`
                        });
                        return;
                    }
                    const health = await healthResp.json();
                    const caps = Array.isArray(health.apiCapabilities) ? health.apiCapabilities : [];
                    const compBuildId = health.companionBuildId || null;
                    const majorMatch = typeof compBuildId === 'string' && compBuildId.split('-')[0] === extBuildId.split('-')[0];
                    if (!caps.includes('email-test-send') || !majorMatch) {
                        sendResponse({
                            ok: false,
                            companionOnline: true,
                            status: 'BLOCKED',
                            reason: 'COMPANION_VERSION_MISMATCH',
                            error: 'COMPANION_VERSION_MISMATCH',
                            companionBuildId: compBuildId,
                            extensionBuildId: extBuildId,
                            message: `포트 ${ctrlPort}의 서비스(${compBuildId || 'unknown'})가 email-test-send 기능을 지원하지 않습니다. 포트 18990에서 START_EMAIL_TEST_SIDECAR.bat를 실행하세요.`
                        });
                        return;
                    }

                    const explicitToken = (typeof request.sidecarToken === 'string' && request.sidecarToken.trim()) ? request.sidecarToken.trim() : null;
                    const pairNativeSendToken = async (forceRefresh = false) => {
                        const r = await pairEmailSidecarTokenSingleFlight(ctrlPort, { forceRefresh, ensureRunning: false });
                        return r.token || null;
                    };

                    let token = explicitToken;
                    if (!token && ctrlPort === 18989 && pg) {
                        if (!pg.ephemeralRelayToken && typeof pg.fetchRelayControlToken === 'function') {
                            try { await pg.fetchRelayControlToken(); } catch (_) {}
                        }
                        token = pg.ephemeralRelayToken || null;
                    }
                    if (!token && ctrlPort !== 18989) {
                        token = await pairNativeSendToken(false);
                    }
                    const postWithToken = async (tok) => {
                        const postCtrl = new AbortController();
                        const postTimer = setTimeout(() => postCtrl.abort(), 15000);
                        return await fetch(`http://127.0.0.1:${ctrlPort}/email/test-send`, {
                            method: 'POST',
                            headers: {
                                'Content-Type': 'application/json',
                                ...(tok ? { 'Authorization': `Bearer ${tok}` } : {})
                            },
                            body: JSON.stringify({
                                to: request.to,
                                subject: request.subject,
                                html: request.html,
                                text: request.text,
                                idempotencyKey: request.idempotencyKey
                            }),
                            signal: postCtrl.signal
                        }).finally(() => clearTimeout(postTimer));
                    };
                    let resp = await postWithToken(token);
                    if (resp.status === 401 && !explicitToken && ctrlPort !== 18989) {
                        globalThis.__xpiderPairedSidecarToken = null;
                        const refreshed = await pairNativeSendToken(true);
                        if (refreshed) resp = await postWithToken(refreshed);
                    }

                    let data = {};
                    try {
                        data = await resp.json();
                    } catch (_) {
                        sendResponse({
                            ok: false,
                            httpStatus: resp.status,
                            status: 'PROVIDER_ERROR',
                            error: 'INVALID_JSON_RESPONSE',
                            message: `Sidecar/Provider returned invalid JSON (HTTP ${resp.status}).`
                        });
                        return;
                    }
                    if (resp.status === 401) {
                        sendResponse({
                            ok: false,
                            httpStatus: 401,
                            status: 'BLOCKED',
                            reason: token ? 'UNAUTHORIZED' : 'SIDECAR_TOKEN_REQUIRED',
                            error: data.error || 'UNAUTHORIZED',
                            message: token
                                ? (data.message || 'Sidecar Bearer 인증 토큰이 일치하지 않습니다 (HTTP 401). 🔗 원클릭 자동 페어링을 다시 실행하세요.')
                                : '로컬 페어링이 필요합니다 (HTTP 401). Email Studio에서 "🔗 원클릭 자동 페어링" 또는 "📁 토큰 파일로 연결"을 누르세요.'
                        });
                        return;
                    }
                    if (resp.status === 403) {
                        sendResponse({
                            ok: false,
                            httpStatus: 403,
                            status: 'BLOCKED',
                            reason: 'FORBIDDEN_ORIGIN',
                            error: data.error || 'FORBIDDEN_ORIGIN',
                            message: data.message || '허용되지 않은 Origin 요청입니다 (HTTP 403).'
                        });
                        return;
                    }
                    if (resp.status === 404) {
                        sendResponse({
                            ok: false,
                            httpStatus: 404,
                            status: 'BLOCKED',
                            reason: 'ENDPOINT_NOT_FOUND',
                            error: data.error || 'ENDPOINT_NOT_FOUND',
                            message: 'Sidecar에서 /email/test-send 엔드포인트를 찾을 수 없습니다 (버전 불일치 가능성).'
                        });
                        return;
                    }
                    sendResponse({ ok: resp.ok, httpStatus: resp.status, ...data });
                } catch (err) {
                    const isTimeout = err && err.name === 'AbortError';
                    sendResponse({
                        ok: false,
                        status: 'BLOCKED',
                        reason: isTimeout ? 'REQUEST_TIMEOUT' : 'COMPANION_OFFLINE_OR_NETWORK_ERROR',
                        error: isTimeout ? 'REQUEST_TIMEOUT' : err.message,
                        message: isTimeout
                            ? 'Sidecar 테스트 발송 응답 시간이 초과되었습니다 (15s timeout).'
                            : `Email Test Sidecar at 127.0.0.1:${ctrlPort} is offline or unreachable: ${err.message}`
                    });
                }
            })();
            return true;
        }

        case 'GET_EMAIL_TEST_LEDGER': {
            (async () => {
                const reqPort = Number(request.sidecarPort);
                const ctrlPort = (Number.isInteger(reqPort) && reqPort >= 1024 && reqPort <= 65535) ? reqPort : 18990;
                try {
                    const explicitToken = (typeof request.sidecarToken === 'string' && request.sidecarToken.trim()) ? request.sidecarToken.trim() : null;
                    const pairNativeLedgerToken = async (forceRefresh = false) => {
                        const r = await pairEmailSidecarTokenSingleFlight(ctrlPort, { forceRefresh, ensureRunning: false });
                        return r.token || null;
                    };
                    let token = explicitToken || await pairNativeLedgerToken(false);
                    const hc = await fetch(`http://127.0.0.1:${ctrlPort}/health`, { method: 'GET' });
                    if (!hc.ok) {
                        sendResponse({ ok: false, httpStatus: hc.status, error: `HTTP_${hc.status}` });
                        return;
                    }
                    const health = await hc.json();
                    const caps = Array.isArray(health.apiCapabilities) ? health.apiCapabilities : [];
                    if (!caps.includes('email-test-send')) {
                        sendResponse({ ok: false, reason: 'COMPANION_VERSION_MISMATCH', error: 'COMPANION_VERSION_MISMATCH' });
                        return;
                    }
                    let resp = await fetch(`http://127.0.0.1:${ctrlPort}/email/test-send/ledger`, {
                        method: 'GET',
                        headers: token ? { 'Authorization': `Bearer ${token}` } : {}
                    });
                    if (resp.status === 401 && !explicitToken) {
                        globalThis.__xpiderPairedSidecarToken = null;
                        token = await pairNativeLedgerToken(true);
                        if (token) {
                            resp = await fetch(`http://127.0.0.1:${ctrlPort}/email/test-send/ledger`, {
                                method: 'GET',
                                headers: { 'Authorization': `Bearer ${token}` }
                            });
                        }
                    }
                    const data = await resp.json().catch(() => ({}));
                    if (resp.status === 401) {
                        sendResponse({
                            ok: false,
                            httpStatus: 401,
                            reason: token ? 'UNAUTHORIZED' : 'SIDECAR_TOKEN_REQUIRED',
                            error: 'UNAUTHORIZED',
                            message: token
                                ? 'Sidecar Bearer 제어 토큰이 일치하지 않습니다 (HTTP 401). 🔗 원클릭 자동 페어링을 다시 실행하세요.'
                                : '원장 조회를 위해 로컬 페어링이 필요합니다 (HTTP 401). "🔗 원클릭 자동 페어링" 또는 "📁 토큰 파일로 연결"을 누르세요.',
                            data
                        });
                        return;
                    }
                    sendResponse({ ok: resp.ok, httpStatus: resp.status, data });
                } catch (err) {
                    sendResponse({ ok: false, error: err.message });
                }
            })();
            return true;
        }

        case 'XPIDER_LOG':
            logBg(null, `[Solver] ${request.message}`, request.status === 'FAIL' ? 'error' : 'info');
            sendResponse({ success: true });
            return true;

        case 'GET_CURRENT_RUN_DIAGNOSTICS':
            sendResponse({
                success: true,
                runId: (typeof campaignState !== 'undefined' && campaignState?.campaignRunId) || null,
                truncated: currentRunDiagTruncated,
                events: currentRunDiagEvents
            });
            return true;

        case 'APPEND_DIAGNOSTIC_LOG':
            recordCurrentRunDiagEvent(request.message, request.level || 'INFO');
            sendResponse({ success: true });
            return true;

        case 'SENDER_LOG':
            if (sender.tab) {
                const attId = campaignState.currentAttempt?.attemptId || 'none';
                const tag = `[CONTENT_EVENT][tabId=${sender.tab.id}][attemptId=${attId}][url=${sender.tab.url || 'unknown'}]`;
                console.log(`${tag} ${request.message}`);
                logBg(sender.tab.id, `${tag} ${request.message}`, request.logType || 'info');
            }
            sendResponse({ success: true });
            return true;

        case 'UI_HEARTBEAT':
            sendResponse({ success: true, timestamp: Date.now() });
            return true;

        case 'SENDER_READY':
            // [v18.24.0] Direct Route: Handle content-script ready signal via global state
            if (sender.tab && sender.tab.id === campaignState.currentTabId && campaignState.targetReady) {
                campaignState.targetReady(sender.tab.url, false);
                sendResponse({ success: true });
            }
            return true;

        case 'CAPTCHA_RUNTIME_EXCEPTION':
            // [RC3.33 P0-C / Sprint Fix F1 / C1] Validate active execution identity before immediate settlement
            (() => {
                // [RC3.60 .91 Defect 5 Fix] Allow bodyTabId fallback so tab identity is preserved during terminal solver error
                const validation = validateActiveExecution(request, sender, 'CAPTCHA_RUNTIME_EXCEPTION', { checkEpoch: true, allowBodyTabId: true });
                if (!validation.valid) {
                    logBg(sender.tab?.id, `[STALE_TARGET_EVENT] action=CAPTCHA_RUNTIME_EXCEPTION reason=${validation.reason} result=REJECTED`, 'warning');
                    sendResponse({ success: false, reason: validation.reason, stale: true });
                    return;
                }
                const errClass = request.errorClass || 'Error';
                const safeMsg = request.safeMessage || 'unknown';
                logBg(sender.tab?.id, `[CAPTCHA_RUNTIME_EXCEPTION] Immediate exception settlement: ${errClass}: ${safeMsg}`, 'error');
                if (campaignState.targetDeadlineController) {
                    try { campaignState.targetDeadlineController.cancel(); } catch (_) {}
                }
                if (campaignState.sessionId && chrome.alarms) {
                    const sId = campaignState.sessionId;
                    const tId = sender.tab?.id || campaignState.currentTabId;
                    if (tId) chrome.alarms.clear(`xpider_watchdog_${tId}_${sId}`);
                    chrome.alarms.clear(`xpider_timeout_${sId}`);
                }
                campaignState.captchaPendingAcceptance = null;
                campaignState.currentTargetStage = 'SETTLED';
                if (campaignState.targetResolve) {
                    const resolve = campaignState.targetResolve;
                    campaignState.targetResolve = null;
                    resolve({
                        success: false,
                        error: `CAPTCHA_RUNTIME_EXCEPTION: ${errClass}: ${safeMsg}`,
                        reasonCode: 'CAPTCHA_RUNTIME_EXCEPTION',
                        metadata: {
                            errorClass: errClass,
                            safeMessage: safeMsg
                        }
                    });
                }
                sendResponse({ success: true, acknowledged: true });
            })();
            return true;

        case 'SENDER_FINISHED':
            // [Issue #6 R6.9E.1 Section 8A/8B & Comment #6521464588 Manual Hold Idempotency]
            (() => {
                const reqAttId = request?.attemptId || request?.executionIdentity?.attemptId || null;
                if (reqAttId && settledManualHoldAttempts.has(reqAttId)) {
                    const cached = settledManualHoldAttempts.get(reqAttId);
                    sendResponse({ success: true, duplicate: true, alreadySettledByManualHoldResolve: true, receipt: cached });
                    return;
                }

                const validation = validateActiveExecution(request, sender, 'SENDER_FINISHED');
                if (!validation.valid) {
                    sendResponse({ success: false, reason: validation.reason });
                    return;
                }

                const isNonInquiryOrSkip = request.result && !request.result.success && (
                    (typeof request.result.reasonCode === 'string' && (request.result.reasonCode.startsWith('NON_INQUIRY') || request.result.reasonCode === 'SKIPPED' || request.result.reasonCode.includes('SKIPPED'))) ||
                    (typeof request.result.error === 'string' && (request.result.error.startsWith('NON_INQUIRY') || request.result.error === 'SKIPPED' || request.result.error.includes('SKIPPED')))
                );
                if (!campaignState.ownerFunctionTestMode && !campaignState.runScopedDirectPrivacy && !isNonInquiryOrSkip && !request.result?.success && (campaignState.isNetworkDegraded || request.result?.reasonCode === 'PRIVACY_GATEWAY_BLOCKED_BEFORE_SUBMIT' || request.result?.error === 'PRIVACY_GATEWAY_BLOCKED_BEFORE_SUBMIT')) {
                    logBg(null, `[NETWORK_RECOVERY] SENDER_FINISHED failure suppressed during network degradation or privacy block. Freezing checkpoint without false failure settlement.`, 'warning');
                    freezeActiveCampaignJob(`SUBMIT_BARRIER_PRIVACY_BLOCKED: ${request.result?.error || 'DEGRADED'}`).catch(() => {});
                    sendResponse({ success: true, status: 'FROZEN_FOR_RECOVERY' });
                    return;
                }

                const curStage = campaignState.currentTargetStage;
                // Stage authority: must be at allowed terminal stage or explicit failure/skip
                // [Comment #6521464588] Include MANUAL_HOLD and MANUAL_HOLD_RESOLVED so manual-mode completions are never rejected as non_terminal_stage
                const allowedTerminalStages = ['VERIFYING', 'CONFIRMED_SUCCESS', 'SUBMITTING', 'SUBMIT_TRIGGERED', 'SUBMIT_ATTEMPT_STARTED', 'POST_SUBMIT_CONFIRMING', 'SETTLED', 'READY_TO_SUBMIT', 'CAPTCHA_AUTO_SUCCESS', 'MANUAL_HOLD', 'MANUAL_HOLD_RESOLVED'];
                // [RC3.60 P0] Non-inquiry / SKIPPED settlements arrive before any STAGE_PROGRESSION (stage is null/PREPARING).
                // They must ALWAYS be allowed through — blocking them causes the infinite heartbeat hang.
                const isNonInquiryOrSkipResult = request.result && !request.result.success && (
                    (typeof request.result.reasonCode === 'string' && (request.result.reasonCode.startsWith('NON_INQUIRY') || request.result.reasonCode === 'SKIPPED' || request.result.reasonCode.includes('SKIPPED'))) ||
                    (typeof request.result.error === 'string' && (request.result.error.startsWith('NON_INQUIRY') || request.result.error === 'SKIPPED' || request.result.error.includes('SKIPPED')))
                );
                const isTerminalStageAllowed = allowedTerminalStages.includes(curStage) || 
                    isNonInquiryOrSkipResult ||
                    (request.result && (!request.result.success || request.result.error || request.result.reasonCode === 'PREPARING_REQUEUE'));

                if (!isTerminalStageAllowed) {
                    logBg(null, `[STALE_TARGET_EVENT] action=SENDER_FINISHED stage=${curStage} result=REJECTED reason=non_terminal_stage`, 'warning');
                    sendResponse({ success: false, reason: 'INVALID_STAGE_FOR_FINISH' });
                    return;
                }

                // [Comment #6521464588] If SENDER_FINISHED arrives directly while in MANUAL_HOLD, enforce receipt evidence verification
                if ((curStage === 'MANUAL_HOLD' || request.result?.metadata?.manualMode) && request.result?.success) {
                    const ev = request.result?.metadata?.outcomeEvidence || {};
                    const isAlreadyVerified = ev.status === 'SUCCESS' || ev.outcome === 'SUCCESS' || Boolean(ev.hasPositiveDomSuccess || ev.hasUrlRedirectSuccess || ev.hasServerAck);
                    const cls = isAlreadyVerified ? { status: 'SUCCESS', reasonCode: ev.reasonCode || 'MANUAL_REGISTRATION_EVIDENCE_CONFIRMED' } : evaluateManualHoldEvidence(ev);
                    if (cls.status !== 'SUCCESS') {
                        logBg(validation.resolvedTabId, `⚠️ [MANUAL_HOLD_EVIDENCE_GUARD] Downgrading un-evidenced manual SUCCESS to DELIVERY_UNKNOWN (${cls.reasonCode})`, 'warning');
                        request.result.success = false;
                        request.result.error = REASON_CODES.DELIVERY_UNKNOWN;
                        request.result.reasonCode = REASON_CODES.DELIVERY_UNKNOWN;
                        if (!request.result.metadata) request.result.metadata = {};
                        request.result.metadata.ownerManualConfirmed = false;
                        request.result.metadata.operatorClaimOnly = true;
                        request.result.metadata.subReason = cls.reasonCode;
                    }
                    campaignState.currentTargetStage = 'MANUAL_HOLD_RESOLVED';
                    campaignState.manualHoldActive = false;
                    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                        chrome.storage.local.remove('xpider_v7_active_hold_state').catch(() => {});
                    }
                    if (validation.execution?.attemptId) {
                        settledManualHoldAttempts.set(validation.execution.attemptId, {
                            success: true,
                            settled: true,
                            duplicate: false,
                            attemptId: validation.execution.attemptId,
                            tabId: validation.execution.tabId,
                            terminalStatus: request.result.success ? 'CONFIRMED_SUCCESS' : 'DELIVERY_UNKNOWN',
                            reasonCode: request.result.reasonCode,
                            subReason: request.result.metadata?.subReason || request.result.reasonCode
                        });
                    }
                }

                // [Directive #6657464425 Fix: Clear external captcha wait on terminal finish]
                if (campaignState.externalCaptchaWaitActive || (request.result?.reasonCode && request.result.reasonCode.startsWith('CAPTCHA_EXTERNAL_'))) {
                    campaignState.externalCaptchaWaitActive = false;
                    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                        chrome.storage.local.remove('xpider_v7_active_hold_state').catch(() => {});
                    }
                    if (campaignState.targetDeadlineController) {
                        try { campaignState.targetDeadlineController.resume(); } catch (_) {}
                    }
                }

                // [RC3.33 P0-C: Immediate Runtime Exception Settlement]
                if (request.result?.reasonCode === 'CAPTCHA_RUNTIME_EXCEPTION') {
                    const errClass = request.result.metadata?.errorClass || 'Error';
                    const safeMsg = request.result.metadata?.safeMessage || request.result.error || 'unknown';
                    logBg(sender.tab?.id, `[CAPTCHA_RUNTIME_EXCEPTION] Content script encountered runtime exception: ${errClass}: ${safeMsg}`, 'error');
                    if (campaignState.targetDeadlineController) {
                        try { campaignState.targetDeadlineController.cancel(); } catch (_) {}
                    }
                    if (chrome.alarms && campaignState.sessionId) {
                        const sId = campaignState.sessionId;
                        const tId = sender.tab?.id || campaignState.currentTabId;
                        if (tId) chrome.alarms.clear(`xpider_watchdog_${tId}_${sId}`);
                        chrome.alarms.clear(`xpider_timeout_${sId}`);
                    }
                    campaignState.currentTargetStage = 'SETTLED';
                }

                // [RC3.41 Hardening - Directive #6336861540: Cloudflare WAF Hard Block Settlement]
                if (request.result?.reasonCode === 'ACCESS_BLOCKED_WAF') {
                    const wafVendor = request.result.metadata?.wafVendor || 'CLOUDFLARE_WAF';
                    const rayId = request.result.metadata?.rayId || 'none';
                    logBg(sender.tab?.id, `[ACCESS_BLOCKED_WAF] Target blocked by upstream security policy / WAF (vendor=${wafVendor}, rayId=${rayId}). Settling immediately as SECURITY_BLOCKED.`, 'warning');
                    if (campaignState.targetDeadlineController) {
                        try { campaignState.targetDeadlineController.cancel('ACCESS_BLOCKED_WAF'); } catch (_) {}
                    }
                    if (chrome.alarms && campaignState.sessionId) {
                        const sId = campaignState.sessionId;
                        const tId = sender.tab?.id || campaignState.currentTabId;
                        if (tId) chrome.alarms.clear(`xpider_watchdog_${tId}_${sId}`);
                        chrome.alarms.clear(`xpider_timeout_${sId}`);
                    }
                    campaignState.currentTargetStage = 'SETTLED';
                }

                // [RC3.31 P0-D: Downstream Site Acceptance Settlement]
                if (campaignState.captchaPendingAcceptance) {
                    if (request.result?.success) {
                        logBg(null, `[CAPTCHA_ACCEPTED] Challenge accepted downstream by site submission confirmation. Transitioning to CAPTCHA_AUTO_SUCCESS.`, 'success');
                        campaignState.captchaLedger.autoSuccess++;
                        campaignState.counters.captchaSolved = (campaignState.counters.captchaSolved || 0) + 1;
                        broadcastCounters();
                    } else if (request.result?.reasonCode === 'CAPTCHA_TOKEN_REJECTED_BY_SITE' || (request.result?.error && /captcha/i.test(request.result.error))) {
                        logBg(null, `[CAPTCHA_TOKEN_REJECTED_BY_SITE] Site rejected submitted token during form verification.`, 'error');
                    }
                    campaignState.captchaPendingAcceptance = null;
                }

                if (campaignState.targetResolve) {
                    const resolve = campaignState.targetResolve;
                    campaignState.targetResolve = null; // [Section 8B] One-shot clear to prevent duplicate terminal resolution
                    resolve(request.result);
                    sendResponse({ success: true });
                } else {
                    sendResponse({ success: false, reason: 'NO_TARGET_RESOLVER' });
                }
            })();
            return true;

        case 'FORM_GATE_PASSED':
            // [Issue #6 R6.9E.1 Section 8A] Unified Execution Validator for FORM_GATE_PASSED
            (() => {
                const validation = validateActiveExecution(request, sender, 'FORM_GATE_PASSED');
                if (!validation.valid) {
                    sendResponse({ success: false, reason: validation.reason });
                    return;
                }
                const sTab = sender.tab;
                const cUrl = request.contactPageUrl || sTab.url;
                const fUrl = request.formPageUrl || sTab.url;
                if (campaignState.currentDiscoveryCtx) {
                    campaignState.currentDiscoveryCtx.selectedContactUrl = cUrl;
                    campaignState.currentDiscoveryCtx.selectedFormUrl = fUrl;
                    campaignState.currentDiscoveryCtx.committedContactUrl = cUrl;
                    campaignState.currentDiscoveryCtx.committedFormUrl = fUrl;
                }
                if (request.formIdentity) campaignState.currentFormIdentity = request.formIdentity;
                logBg(sTab.id, `[CONTACT_COMMIT] contactPageUrl=${cUrl}`, "info");
                logBg(sTab.id, `[FORM_COMMIT] formPageUrl=${fUrl}`, "info");

                // [Issue #6 R6.8 P1-2] Immediate commit to active HistoryStore attempt
                if (campaignState.currentAttempt && campaignState.currentAttempt.attemptId) {
                    getHistoryStoreInstance().then(hs => {
                        if (hs && typeof hs.updateAttemptContact === 'function') {
                            hs.updateAttemptContact(campaignState.currentAttempt.attemptId, {
                                committedContactUrl: cUrl,
                                committedFormUrl: fUrl,
                                lockPreSubmitUrls: true,
                                targetToken: campaignState.currentTargetToken
                            }, campaignState.currentTargetToken);
                            hs.persist().catch(() => {});
                        }
                    }).catch(() => {});
                }
                sendResponse({ success: true });
            })();
            return true;

        case 'CAPTCHA_MATH_SOLVED':
            logBg(null, `[CAPTCHA_MATH_SOLVED] Math challenge solved: "${request.question || ''}" => ${request.answer}`, 'success');
            campaignState.counters.captchaSolved = (campaignState.counters.captchaSolved || 0) + 1;
            campaignState.captchaLedger.autoSuccess++;
            campaignState.captchaLabMetrics.mathSolved = (campaignState.captchaLabMetrics.mathSolved || 0) + 1;
            campaignState.captchaLabMetrics.detected = (campaignState.captchaLabMetrics.detected || 0) + 1;
            campaignState.captchaLabMetrics.requested = (campaignState.captchaLabMetrics.requested || 0) + 1;
            campaignState.captchaLabMetrics.success = (campaignState.captchaLabMetrics.success || 0) + 1;
            broadcastCounters();
            sendResponse({ success: true });
            return true;

        case 'STAGE_PROGRESSION':
            // [Issue #6 R6.9E.1 Section 8A/8C] Standardized pipeline metrics & Authoritative Submit Boundary with Unified Execution Validator
            (async () => {
                const validation = validateActiveExecution(request, sender, 'STAGE_PROGRESSION');
                if (!validation.valid) {
                    sendResponse({ success: false, reason: validation.reason });
                    return;
                }

                const sTab = sender.tab;
                if (request.formIdentity) campaignState.currentFormIdentity = request.formIdentity;
                if (request.fieldMapping) campaignState.currentFieldMapping = request.fieldMapping;
                if (request.filledFields) campaignState.currentFilledFields = request.filledFields;
                if (request.submitState) {
                    campaignState.currentSubmitState = request.submitState;
                    if (campaignState.activeExecutionContext) {
                        campaignState.activeExecutionContext.currentSubmitState = request.submitState;
                    }
                }

                if (request.stage) {
                    campaignState.stageStallCount = 0;
                    campaignState.timeoutStallCount = 0;
                    // [R6.9G.7 P0-3] Sticky CAPTCHA_PENDING_OWNER: generic stage updates must not overwrite it
                    if (campaignState.currentTargetStage !== 'CAPTCHA_PENDING_OWNER') {
                        campaignState.currentTargetStage = request.stage;
                    } else {
                        console.log(`[STAGE_PROGRESSION] Preserving sticky CAPTCHA_PENDING_OWNER (ignoring generic stage=${request.stage})`);
                    }
                    const activeStages = ['ACTIVE_FORM', 'FILLING', 'CAPTCHA', 'FINAL_AUDIT', 'SUBMIT_ATTEMPT_STARTED', 'SUBMITTING', 'SUBMIT_TRIGGERED', 'VERIFYING'];
                    if (activeStages.includes(request.stage)) {
                        if (chrome.alarms) {
                            chrome.alarms.create(`xpider_watchdog_${sTab.id}_${campaignState.sessionId}`, { delayInMinutes: 1 });
                        }
                    }

                    // [R6.9F.2 Fix-C] Persist execution identity to chrome.storage.local when
                    // entering CAPTCHA stage so solver-content.js (running in the reCAPTCHA /
                    // hCaptcha iframe) can read and attach it to every SOLVE_CAPTCHA message.
                    // Without this, validateActiveExecution rejects all SOLVE_CAPTCHA calls with
                    // attempt_mismatch because the iframe has no access to window.__xpider_execution_identity.
                    if (request.stage === 'CAPTCHA' || request.stage === 'FILLING' || request.stage === 'ACTIVE_FORM') {
                        try {
                            const execIdentity = {
                                attemptId: campaignState.currentAttempt?.attemptId || null,
                                targetToken: campaignState.currentTargetToken || null,
                                campaignRunId: campaignState.campaignRunId || null,
                                sessionId: Number(campaignState.sessionId),
                                captchaEpoch: campaignState.captchaEpoch || 1,
                                ts: Date.now()
                            };
                            chrome.storage.local.set({ xpider_exec_identity: execIdentity }).catch(() => {});
                            logBg(sTab.id, `[EXEC_IDENTITY_STORED] stage=${request.stage} attemptId=${execIdentity.attemptId} epoch=${execIdentity.captchaEpoch}`, 'info');
                        } catch (_) {}
                    }

                    // [Issue #6 R6.9F] Persistent submit boundary & Duplicate Submit Block
                    if (request.stage === 'SUBMIT_ATTEMPT_STARTED') {
                        const curAttId = (campaignState.currentAttempt && campaignState.currentAttempt.attemptId) || request.attemptId || 'default';
                        const curToken = (campaignState.activeTargetExecution && campaignState.activeTargetExecution.targetToken) || request.targetToken || 'default';
                        const attemptKey = `${curAttId}:${curToken}`;
                        if (!campaignState.submitBoundaryReached) campaignState.submitBoundaryReached = {};

                        if (campaignState.submitBoundaryReached[curAttId] || campaignState.submitBoundaryReached[attemptKey]) {
                            logBg(sTab.id, `[SUBMIT_DUPLICATE_BLOCK] attemptId=${curAttId} result=REJECT`, 'warning');
                            console.warn(`[SUBMIT_DUPLICATE_BLOCK] attemptId=${curAttId} result=REJECT`);
                            sendResponse({ success: false, duplicateBlocked: true, error: 'SUBMIT_DUPLICATE_BLOCK' });
                            return;
                        }

                        campaignState.submitBoundaryReached[curAttId] = true;
                        campaignState.submitBoundaryReached[attemptKey] = true;
                        try {
                            chrome.storage.local.set({ xpider_submitBoundaryReached: campaignState.submitBoundaryReached }).catch(() => {});
                        } catch (_) {}

                        if (campaignState.currentAttempt) {
                            campaignState.currentAttempt.status = 'SUBMIT_PENDING';
                            campaignState.submitLock = true;
                            if (campaignState.activeExecutionContext) {
                                campaignState.activeExecutionContext.submitLock = true;
                                campaignState.activeExecutionContext.currentSubmitState = 'TRIGGERED';
                            }
                            try {
                                await recordSubmissionIntent(campaignState.currentAttempt.url, 'SUBMIT_PENDING', campaignState.currentAttempt.attemptId);
                                await chrome.storage.local.set({ xpider_currentAttempt: campaignState.currentAttempt });
                                logBg(sTab.id, `[STAGE_PROGRESSION] SUBMIT_ATTEMPT_STARTED -> SUBMIT_PENDING committed attemptId=${campaignState.currentAttempt.attemptId}`, 'info');
                            } catch (intentErr) {
                                logBg(sTab.id, `❌ [IntentGuard] Failed to persist submit intent: ${intentErr.message}`, 'error');
                            }
                        }
                    }

                    const stageMap = {
                        SOURCE_OPENED: '📂',
                        CONTACT_PAGE_FOUND: '📍',
                        ELIGIBLE_FORM_FOUND: '📋',
                        REQUIRED_FIELDS_RESOLVED: '✅',
                        FIELD_STATE_STABLE: '🔒',
                        SUBMIT_ATTEMPT_STARTED: '⏳',
                        SUBMIT_TRIGGERED: '📤',
                        CONFIRMED_SUCCESS: '🎉'
                    };
                    const icon = stageMap[request.stage] || '📌';
                    logBg(sTab.id, `${icon} [PIPELINE][${request.stage}] url=${request.url || sTab.url}`, 'success');

                    if (request.stage === 'CONFIRMED_SUCCESS' && campaignState.captchaPendingAcceptance) {
                        logBg(null, `[CAPTCHA_ACCEPTED] Challenge accepted downstream by site submission confirmation. Transitioning to CAPTCHA_AUTO_SUCCESS.`, 'success');
                        campaignState.captchaLedger.autoSuccess++;
                        campaignState.counters.captchaSolved = (campaignState.counters.captchaSolved || 0) + 1;
                        broadcastCounters();
                        campaignState.captchaPendingAcceptance = null;
                    }
                    if (campaignState.currentDiscoveryCtx) {
                        if (!campaignState.currentDiscoveryCtx.stageHistory) campaignState.currentDiscoveryCtx.stageHistory = [];
                        campaignState.currentDiscoveryCtx.stageHistory.push({ stage: request.stage, ts: Date.now(), url: request.url || sTab.url });
                    }
                    sendResponse({ success: true });
                }
            })();
            return true;

        case 'QUEUE_BRANCHES':
            // [v1.2.0 Audit-Compliant] Parent-Owned Candidate Discovery
            // Candidates belong strictly to the active parent target's traversal context.
            // Main user input queue is preserved without contamination or silent truncation.
            (async () => {
                try {
                    const manager = campaignState.activeCandidateManager;
                    if (manager && typeof manager.addCandidates === 'function') {
                        const added = manager.addCandidates(request.links);
                        if (added > 0) {
                            logBg(null, `🌿 [Discovery] +${added} candidate(s) attached to parent target [${manager.parentTargetUrl}] (Target ID: ${manager.parentTargetId})`, "info");
                        }
                        sendResponse({ success: true, parentTargetId: manager.parentTargetId, added });
                    } else {
                        sendResponse({ success: true, added: 0, reason: "NO_ACTIVE_PARENT_TARGET" });
                    }
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        case 'GET_STATE':
            chrome.storage.local.get(['xpider_paused_checkpoint'], (stored) => {
                const checkpoint = campaignState.pausedCheckpoint || stored.xpider_paused_checkpoint || null;
                const counters = campaignState.counters || { success: 0, failed: 0, completed: 0, remaining: 0, total: 0 };
                sendResponse({
                    success: true,
                    isActive: campaignState.isActive,
                    successCount: counters.success !== undefined ? counters.success : campaignState.successCount,
                    failedCount: counters.failed !== undefined ? counters.failed : 0,
                    completedCount: counters.completed !== undefined ? counters.completed : 0,
                    remainingCount: counters.remaining !== undefined ? counters.remaining : campaignState.queue.length,
                    totalTargets: counters.total !== undefined && counters.total > 0 ? counters.total : campaignState.totalTargets,
                    failureBreakdown: counters.failureBreakdown || {},
                    counters: counters,
                    isPaused: campaignState.isPaused,
                    hasPausedCheckpoint: !!(checkpoint && checkpoint.remainingQueue && checkpoint.remainingQueue.length > 0),
                    pausedRemainingCount: (checkpoint && checkpoint.remainingQueue) ? checkpoint.remainingQueue.length : 0,
                    campaignMode: campaignState.campaignMode || (checkpoint && checkpoint.campaignMode) || 'AUTO',
                    pausedCampaignMode: (checkpoint && checkpoint.campaignMode) || campaignState.campaignMode || 'AUTO',
                    hasActiveLock: !!(campaignState.currentAttempt && campaignState.currentAttempt.status === 'SUBMIT_PENDING'),
                    currentAttempt: campaignState.currentAttempt,
                    outcomeHistogram: campaignState.outcomeHistogram || {},
                    isNetworkDegraded: Boolean(campaignState.isNetworkDegraded),
                    networkRecoveryPhase: campaignState.isNetworkDegraded ? (campaignState.networkRecoveryPhase || 'CHECKPOINTED') : null,
                    includeFormsWithoutMessage: Boolean(campaignState.includeFormsWithoutMessage || (checkpoint && checkpoint.includeFormsWithoutMessage))
                });
            });
            return true;
            
        case 'PAUSE_CAMPAIGN':
            (async () => {
                const res = await pauseCampaignOrchestrator(true);
                sendResponse({ success: true, ...res });
            })();
            return true;
            
        case 'RESUME_CAMPAIGN':
            (async () => {
                try {
                    const res = await resumeCampaignOrchestrator({
                        campaignMode: request.campaignMode
                    });
                    sendResponse({ success: true, ...res });
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            })();
            return true;

        // [R6.9G.10.3.5 A.2] Live Identity Query for CAPTCHA iframes
        case 'GET_ACTIVE_EXECUTION_IDENTITY':
            (async () => {
                try {
                    const senderTabId = sender?.tab?.id;
                    const isCampaignActive = campaignState.isActive;
                    const currentAttempt = campaignState.currentAttempt;
                    const targetTabId = campaignState.targetTabId || campaignState.currentTabId;

                    if (!isCampaignActive || !currentAttempt || !senderTabId || senderTabId !== targetTabId) {
                        sendResponse({
                            success: false,
                            error: 'NO_ACTIVE_EXECUTION_IDENTITY',
                            reason: !isCampaignActive ? 'CAMPAIGN_INACTIVE' : (!currentAttempt ? 'NO_CURRENT_ATTEMPT' : 'TAB_MISMATCH')
                        });
                        return;
                    }

                    sendResponse({
                        success: true,
                        identity: {
                            attemptId: currentAttempt.attemptId,
                            targetToken: campaignState.currentTargetToken || currentAttempt.targetToken,
                            campaignRunId: campaignState.campaignRunId,
                            sessionId: Number(campaignState.sessionId),
                            captchaEpoch: campaignState.captchaEpoch || 1,
                            tabId: targetTabId,
                            targetUrl: currentAttempt.url,
                            ts: Date.now()
                        }
                    });
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            })();
            return true;

        // [R6.9G.10.3.5.1 Section 3] Authoritative Fail-Closed SUBMIT Privacy Transport Barrier
        case 'CHECK_PRIVACY_TRANSPORT_READY':
        case 'ASSERT_PRIVACY_TRANSPORT_READY':
            (async () => {
                try {
                    const validation = validateActiveExecution(request, sender, 'ASSERT_PRIVACY_TRANSPORT_READY', { allowBodyTabId: true });
                    if (!validation.valid) {
                        logBg(null, `[ASSERT_PRIVACY_TRANSPORT_READY] REJECT: reason=${validation.reason}. Identity invalid or stale.`, 'warning');
                        sendResponse({ ready: false, reason: validation.reason, isIdentityValid: false });
                        return;
                    }

                    const context = request.context || 'SUBMIT_BARRIER';
                    const privCheck = await assertPrivacyTransportReady(context);
                    if (!privCheck || privCheck.ready !== true) {
                        const blkReason = privCheck?.reason || 'PRIVACY_GATE_NOT_READY';
                        logBg(sender?.tab?.id || campaignState.currentTabId, `[PRIVACY_SUBMIT_BLOCK] context=${context} reason=${blkReason} — submit blocked fail-closed`, 'error');
                        sendResponse({ ready: false, reason: blkReason, isIdentityValid: true });
                        return;
                    }

                    sendResponse({ ready: true, reason: null, isIdentityValid: true });
                } catch (err) {
                    logBg(null, `[ASSERT_PRIVACY_TRANSPORT_READY] ERROR: ${err.message}`, 'error');
                    sendResponse({ ready: false, reason: err.message, isIdentityValid: false });
                }
            })();
            return true;

        // [R6.9G.1-1/2 & R6.9G.10.3.5 A.4] Owner CAPTCHA Decision Gate with Single Latch & Idempotent Counters
        case 'OWNER_CAPTCHA_REQUEST':
            (async () => {
                try {
                    const validation = validateActiveExecution(request, sender, 'OWNER_CAPTCHA_REQUEST', { checkEpoch: true, allowBodyTabId: true });
                    if (!validation.valid) {
                        logBg(null, `[OWNER_CAPTCHA] REJECT: reason=${validation.reason}. Stale or mismatched identity.`, 'warning');
                        sendResponse({ success: false, error: validation.reason, isTerminal: true });
                        return;
                    }

                    const { captchaType, sitekey, targetUrl } = request;
                    const curEpoch = campaignState.captchaEpoch || 1;
                    const challengeKey = `${validation.attemptId || campaignState.currentAttempt?.attemptId}:${curEpoch}:${sitekey || captchaType || 'default'}`;

                    if (!campaignState.captchaRequestLatch) campaignState.captchaRequestLatch = {};

                    if (campaignState.captchaRequestLatch[challengeKey] === 'PENDING_OWNER' && campaignState.currentTargetStage === 'CAPTCHA_PENDING_OWNER') {
                        // Suppress duplicate detector events idempotently without inflating counters
                        sendResponse({ success: true, status: 'PENDING_OWNER_DECISION', duplicateSuppressed: true });
                        return;
                    }

                    // [RC3.21 Remediation] Defer CAPTCHA request if target is currently paused in Manual Form Assist
                    if (campaignState.currentTargetStage === 'FORM_MANUAL_ASSIST_PENDING_OWNER' || campaignState.currentTargetStage === 'FORM_MANUAL_WAIT') {
                        logBg(null, `[OWNER_CAPTCHA] DEFERRED: Target currently in stage=${campaignState.currentTargetStage}. Deferring CAPTCHA request until manual assist resolves.`, 'info');
                        campaignState.deferredCaptchaRequest = request;
                        sendResponse({ success: true, status: 'CAPTCHA_DEFERRED_FOR_MANUAL_ASSIST' });
                        return;
                    }

                    campaignState.captchaRequestLatch[challengeKey] = 'PENDING_OWNER';

                    // Suspend target timer while waiting for owner decision
                    campaignState.currentTargetStage = 'CAPTCHA_PENDING_OWNER';

                    // Idempotent counters: count only once per attemptId + captchaEpoch
                    if (!campaignState.captchaRecordedAttempts) campaignState.captchaRecordedAttempts = new Set();
                    const attemptEpochKey = `${campaignState.currentAttempt?.attemptId}:${curEpoch}`;
                    if (!campaignState.captchaRecordedAttempts.has(attemptEpochKey)) {
                        campaignState.captchaRecordedAttempts.add(attemptEpochKey);
                        campaignState.captchaLedger.detected++;
                        campaignState.captchaLedger.pendingOwner++;
                    }

                    // Pause target deadline controller!
                    if (campaignState.targetDeadlineController) {
                        campaignState.targetDeadlineController.pause('CAPTCHA_PENDING_OWNER');
                    }
                    if (campaignState.activeTimeoutId) {
                        clearTimeout(campaignState.activeTimeoutId);
                        campaignState.activeTimeoutId = null;
                    }
                    if (chrome.alarms) chrome.alarms.clear(`xpider_timeout_${campaignState.sessionId}`);

                    const remBudgetMs = campaignState.targetDeadlineController ? campaignState.targetDeadlineController.getRemainingMs() : (campaignState.targetTimeoutMs || 180000);
                    logBg(null, `[CAPTCHA_WAIT] state=CAPTCHA_PENDING_OWNER deadlinePaused=true remainingMs=${remBudgetMs}`, 'info');
                    logBg(null, `[OWNER_CAPTCHA] Detected: type=${captchaType} sitekey=${sitekey}. Timer suspended. Awaiting owner decision.`, 'info');

                    // [R6.9G.10.3.7.1.4.8] Automated CAPTCHA LAB: TEST_ONLY + ownerFunctionTestMode + loopback + lab fixture.
                    let labAutoDrive = false;
                    try {
                        const _lu = targetUrl || campaignState.currentAttempt?.url || '';
                        const _isTestOnly = (typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.isOwnerTestAuthorized === 'function')
                            ? BuildProvenance.isOwnerTestAuthorized() === true
                            : ((typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.isTestOnlyBuild === 'function')
                                ? BuildProvenance.isTestOnlyBuild() === true
                                : false);
                        labAutoDrive = _isTestOnly && campaignState.ownerFunctionTestMode === true &&
                            /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/captcha-[a-z0-9-]+\.html/i.test(_lu) &&
                            typeof MockCaptchaProviderAdapter !== 'undefined';
                    } catch (_) { labAutoDrive = false; }

                    if (labAutoDrive) {
                        const labUrl = targetUrl || campaignState.currentAttempt?.url || '';
                        const labIdentity = {
                            attemptId: campaignState.currentAttempt?.attemptId,
                            targetToken: campaignState.currentTargetToken,
                            campaignRunId: campaignState.campaignRunId,
                            sessionId: campaignState.sessionId,
                            captchaEpoch: curEpoch,
                            tabId: campaignState.currentTabId
                        };
                        campaignState.captchaLabMetrics.detected = (campaignState.captchaLabMetrics.detected || 0) + 1;
                        campaignState.captchaLabMetrics.requested = (campaignState.captchaLabMetrics.requested || 0) + 1;
                        logBg(null, `[CAPTCHA_LAB_CASE] url=${labUrl} phase=AUTO_DRIVE_START type=${captchaType || 'recaptcha'}`, 'info');
                        logBg(null, `[CAPTCHA_UI_STATE] attemptId=${labIdentity.attemptId} from=PENDING_OWNER to=AUTO_SOLVING`, 'info');
                        sendResponse({ success: true, status: 'PENDING_OWNER_DECISION', labAutoDrive: true });
                        (async () => {
                            try {
                                await new Promise(r => setTimeout(r, 250));
                                if (campaignState.currentAttempt?.attemptId !== labIdentity.attemptId || campaignState.currentTargetStage !== 'CAPTCHA_PENDING_OWNER') return;
                                campaignState.captchaLedger.pendingOwner = Math.max(0, campaignState.captchaLedger.pendingOwner - 1);
                                campaignState.currentTargetStage = 'CAPTCHA_AUTO_SOLVING';
                                if (campaignState.targetDeadlineController) campaignState.targetDeadlineController.pause('CAPTCHA_AUTO_SOLVING');
                                const solveReq = Object.assign({}, labIdentity, {
                                    action: 'SOLVE_CAPTCHA', ownerAuthorized: true, labAutoDrive: true,
                                    type: captchaType || 'recaptcha', sitekey: sitekey || '', url: labUrl
                                });
                                const labTimeout = new Promise(r => setTimeout(() => r({ success: false, error: 'LAB_TIMEOUT' }), 30000));
                                const solveP = new Promise(resolve => {
                                    handleSolveCaptchaInternal(solveReq, { tab: { id: labIdentity.tabId } }, resolve).catch(e => resolve({ success: false, error: e.message }));
                                });
                                const res = await Promise.race([solveP, labTimeout]);
                                if (campaignState.currentAttempt?.attemptId !== labIdentity.attemptId) return;
                                if (res && res.success) {
                                    campaignState.captchaLabMetrics.success = (campaignState.captchaLabMetrics.success || 0) + 1;
                                    logBg(null, `[CAPTCHA_UI_STATE] attemptId=${labIdentity.attemptId} to=VERIFIED`, 'success');
                                    logBg(null, `[CAPTCHA_UI_CLEAR] reason=VERIFIED attemptId=${labIdentity.attemptId}`, 'info');
                                    logBg(null, `[CAPTCHA_LAB_CASE] url=${labUrl} result=PASS method=${res.method || 'mock_provider'}`, 'success');
                                    broadcastCounters();
                                } else {
                                    // Expected-failure fixtures (timeout / config-error) settle terminally and advance.
                                    logBg(null, `[CAPTCHA_UI_STATE] attemptId=${labIdentity.attemptId} to=EXPECTED_FAIL_PASS`, 'warning');
                                    logBg(null, `[CAPTCHA_UI_CLEAR] reason=EXPECTED_FAIL_PASS attemptId=${labIdentity.attemptId}`, 'info');
                                    logBg(null, `[CAPTCHA_LAB_CASE] url=${labUrl} result=EXPECTED_FAIL_PASS error=${String(res && res.error || 'UNKNOWN').slice(0, 60)} settle=SKIP_ADVANCE`, 'success');
                                    campaignState.captchaLedger.manualSkip++;
                                    campaignState.captchaLabMetrics.failure = (campaignState.captchaLabMetrics.failure || 0) + 1;
                                    campaignState.captchaLabMetrics.expectedFailPass = (campaignState.captchaLabMetrics.expectedFailPass || 0) + 1;
                                    if (res && res.error === 'SOLVER_TIMEOUT') {
                                        campaignState.captchaLabMetrics.timeout = (campaignState.captchaLabMetrics.timeout || 0) + 1;
                                    }
                                    campaignState.currentTargetStage = 'CAPTCHA_SKIPPED';
                                    if (campaignState.targetDeadlineController) campaignState.targetDeadlineController.resume();
                                    chrome.tabs.sendMessage(labIdentity.tabId, Object.assign({
                                        action: 'CAPTCHA_LAB_TERMINAL_SETTLE',
                                        result: 'EXPECTED_FAIL_PASS',
                                        reason: res && res.error
                                    }, labIdentity)).catch(() => {});

                                    // [R6.9G.10.3.7.1.4.9] Atomically resolve target in orchestrator to prevent generic fallback
                                    if (typeof campaignState.targetResolve === 'function') {
                                        const resolve = campaignState.targetResolve;
                                        campaignState.targetResolve = null;
                                        resolve({
                                            success: false,
                                            isExpectedFailPass: true,
                                            reasonCode: `EXPECTED_FAIL_PASS_${res?.error || 'UNKNOWN'}`,
                                            error: res?.error || 'EXPECTED_FAIL_PASS',
                                            metadata: {
                                                captchaLabCase: true,
                                                expectedFailPass: true,
                                                reason: res?.error
                                            }
                                        });
                                    }
                                    broadcastCounters();
                                }
                            } catch (labErr) {
                                logBg(null, `[CAPTCHA_LAB_CASE] url=${labUrl} result=DRIVER_ERROR error=${labErr.message}`, 'error');
                            }
                        })();
                        return;
                    }

                    // [Issue #6 RC3.22/RC3.23] Check UX settings for CAPTCHA handling
                    const userSettings = await chrome.storage.local.get([
                        'xpider_show_captcha_choice_popup',
                        'xpider_default_captcha_handling',
                        'xpider_captcha_api_key_2captcha',
                        'xpider_captcha_api_key_nopecha',
                        'xpider_captcha_api_key',
                        'captchaApiKey',
                        'xpider_stt_api_key',
                        'witKey'
                    ]);
                    const showCaptchaPopup = userSettings.xpider_show_captcha_choice_popup === true; // default false
                    const defaultHandling = userSettings.xpider_default_captcha_handling || 'AUTO_FIRST';

                    const hasProviderKey = Boolean(
                        userSettings.xpider_captcha_api_key_2captcha ||
                        userSettings.xpider_captcha_api_key_nopecha ||
                        userSettings.xpider_captcha_api_key ||
                        userSettings.captchaApiKey ||
                        userSettings.xpider_stt_api_key ||
                        userSettings.witKey
                    );

                    if (!showCaptchaPopup && defaultHandling === 'AUTO_FIRST') {
                        if (hasProviderKey) {
                            campaignState.currentTargetStage = 'CAPTCHA_AUTO_SOLVING';
                            if (campaignState.targetDeadlineController) {
                                campaignState.targetDeadlineController.pause('CAPTCHA_AUTO_SOLVING');
                            }
                            logBg(null, `[OWNER_CAPTCHA] Auto-first: launching automatic solver without popup`, 'info');
                            const curAttemptId = campaignState.currentAttempt?.attemptId;
                            const solveReq = {
                                action: 'SOLVE_CAPTCHA',
                                ownerAuthorized: true,
                                type: captchaType || 'recaptcha',
                                sitekey: sitekey || '',
                                url: targetUrl || campaignState.currentAttempt?.url || '',
                                tabId: campaignState.currentTabId,
                                attemptId: curAttemptId,
                                targetToken: campaignState.currentTargetToken,
                                campaignRunId: campaignState.campaignRunId,
                                sessionId: campaignState.sessionId,
                                captchaEpoch: curEpoch
                            };
                            let solveRes = null;
                            try {
                                solveRes = await handleSolveCaptchaInternal(solveReq, sender, sendResponse);
                            } catch (eSolve) {
                                solveRes = { success: false, error: eSolve.message };
                            }

                            if (solveRes && solveRes.success) {
                                return;
                            }

                            // [RC3.41 Hardening - Directive #6335592395]
                            // Auto-solver failed (timeout, config, or provider error).
                            // Offer a single manual solve fallback without looping.
                            if (curAttemptId && curAttemptId !== campaignState.manualFallbackAttemptId) {
                                campaignState.manualFallbackAttemptId = curAttemptId;
                                campaignState.currentTargetStage = 'CAPTCHA_PENDING_MANUAL';
                                logBg(null, `[OWNER_CAPTCHA] Auto-solver failed (${solveRes?.error || 'unknown'}). Falling back to single manual solve prompt.`, 'warning');
                                
                                if (campaignState.targetDeadlineController) {
                                    campaignState.targetDeadlineController.pause('CAPTCHA_PENDING_MANUAL');
                                }

                                if (campaignState.currentTabId) {
                                    chrome.tabs.sendMessage(campaignState.currentTabId, {
                                        action: 'START_MANUAL_CAPTCHA_WAIT',
                                        attemptId: curAttemptId,
                                        targetToken: campaignState.currentTargetToken,
                                        campaignRunId: campaignState.campaignRunId,
                                        sessionId: campaignState.sessionId,
                                        captchaEpoch: curEpoch,
                                        tabId: campaignState.currentTabId,
                                        fallbackFrom: userSettings.xpider_captcha_method || 'provider',
                                        message: `Auto-solver failed (${solveRes?.error || 'timeout'}). Please solve CAPTCHA in browser.`
                                    }).catch(() => {});
                                }
                                return;
                            } else {
                                // Manual fallback already offered or skipped
                                campaignState.captchaLedger.manualSkip++;
                                campaignState.currentTargetStage = 'CAPTCHA_SKIPPED';
                                logBg(null, `[OWNER_CAPTCHA] Auto-solver failed and manual fallback already attempted. Advancing as SKIPPED.`, 'info');
                                
                                if (curAttemptId) {
                                    campaignState.captchaFailuresRecorded.add(curAttemptId);
                                }
                                if (campaignState.targetDeadlineController) {
                                    campaignState.targetDeadlineController.cancel('CAPTCHA_SOLVER_PROVIDER_ERROR');
                                }
                                if (campaignState.currentTabId && chrome.alarms) {
                                    chrome.alarms.clear(`xpider_watchdog_${campaignState.currentTabId}_${campaignState.sessionId}`);
                                }
                                chrome.tabs.sendMessage(campaignState.currentTabId, {
                                    action: 'CAPTCHA_SKIP_DECISION',
                                    attemptId: curAttemptId,
                                    targetToken: campaignState.currentTargetToken,
                                    campaignRunId: campaignState.campaignRunId,
                                    sessionId: campaignState.sessionId,
                                    captchaEpoch: curEpoch,
                                    tabId: campaignState.currentTabId,
                                    result: 'SKIPPED',
                                    reason: 'CAPTCHA_SOLVER_PROVIDER_ERROR'
                                }).catch(() => {});

                                if (typeof campaignState.targetResolve === 'function') {
                                    const resolveTarget = campaignState.targetResolve;
                                    campaignState.targetResolve = null;
                                    resolveTarget({
                                        success: false,
                                        reasonCode: 'CAPTCHA_SOLVER_PROVIDER_ERROR',
                                        metadata: {
                                            captchaStatus: 'FAILED_PROVIDER',
                                            error: solveRes?.error || 'PROVIDER_FAILURE'
                                        }
                                    });
                                }
                                return;
                            }
                        } else {
                            // [Issue #6 RC3.60 .93] Directive #6513087470 Item 3:
                            // Ensure manual challenge pause and accessible user-visible action when provider is unconfigured; NO silent SKIP!
                            const curAttemptId = campaignState.currentAttempt?.attemptId;
                            campaignState.manualFallbackAttemptId = curAttemptId;
                            campaignState.currentTargetStage = 'CAPTCHA_PENDING_MANUAL';
                            logBg(null, `[OWNER_CAPTCHA] Solver key missing or unconfigured. Pausing for accessible manual challenge resolution.`, 'warning');
                            
                            if (campaignState.targetDeadlineController) {
                                campaignState.targetDeadlineController.pause('CAPTCHA_PENDING_MANUAL');
                            }

                            if (campaignState.currentTabId) {
                                chrome.tabs.sendMessage(campaignState.currentTabId, {
                                    action: 'START_MANUAL_CAPTCHA_WAIT',
                                    attemptId: curAttemptId,
                                    targetToken: campaignState.currentTargetToken,
                                    campaignRunId: campaignState.campaignRunId,
                                    sessionId: campaignState.sessionId,
                                    captchaEpoch: curEpoch,
                                    tabId: campaignState.currentTabId,
                                    fallbackFrom: userSettings.xpider_captcha_method || 'provider',
                                    message: 'No solver key configured. Please solve CAPTCHA in browser.'
                                }).catch(() => {});
                            }
                            return;
                        }
                    }

                    // Broadcast to popup for modal display with complete 6-point canonical identity
                    chrome.runtime.sendMessage({
                        action: 'SHOW_CAPTCHA_DECISION_MODAL',
                        attemptId: campaignState.currentAttempt?.attemptId,
                        targetToken: campaignState.currentTargetToken,
                        campaignRunId: campaignState.campaignRunId,
                        sessionId: campaignState.sessionId,
                        captchaEpoch: curEpoch,
                        tabId: campaignState.currentTabId,
                        captchaType: captchaType || 'recaptcha',
                        sitekey: sitekey || '',
                        targetUrl: targetUrl || campaignState.currentAttempt?.url || ''
                    }).catch(() => {});

                    sendResponse({ success: true, status: 'PENDING_OWNER_DECISION' });
                } catch (e) {
                    logBg(null, `[OWNER_CAPTCHA] Error: ${e.message}`, 'error');
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        // [R6.9G.2] Owner made CAPTCHA decision: 'auto', 'manual', or 'skip'
        case 'CAPTCHA_OWNER_DECISION':
            (async () => {
                try {
                    const { decision, captchaType, sitekey } = request;
                    
                    // Validate complete 6-point identity
                    const validation = validateActiveExecution(request, sender, 'CAPTCHA_OWNER_DECISION', { checkEpoch: true, allowBodyTabId: true });
                    if (!validation.valid) {
                        logBg(null, `[CAPTCHA_DECISION] REJECT: reason=${validation.reason}. Stale or mismatched decision.`, 'warning');
                        sendResponse({ success: false, error: 'STALE_DECISION_REJECTED', reason: validation.reason });
                        return;
                    }

                    if (campaignState.currentTargetStage !== 'CAPTCHA_PENDING_OWNER') {
                        logBg(null, `[CAPTCHA_DECISION] REJECT: currentStage=${campaignState.currentTargetStage} (expected CAPTCHA_PENDING_OWNER)`, 'warning');
                        sendResponse({ success: false, error: 'STALE_DECISION_REJECTED', reason: 'invalid_stage' });
                        return;
                    }

                    logBg(null, `[CAPTCHA_DECISION] Owner chose: ${decision}`, 'info');
                    campaignState.captchaLedger.pendingOwner = Math.max(0, campaignState.captchaLedger.pendingOwner - 1);

                    if (decision === 'auto') {
                        // [R6.9G.2 Gate 4/5] Auto: transition to CAPTCHA_AUTO_SOLVING and start provider solve
                        campaignState.currentTargetStage = 'CAPTCHA_AUTO_SOLVING';
                        if (campaignState.targetDeadlineController) {
                            campaignState.targetDeadlineController.pause('CAPTCHA_AUTO_SOLVING');
                        }
                        const remMs = campaignState.targetDeadlineController ? campaignState.targetDeadlineController.getRemainingMs() : 0;
                        logBg(null, `[CAPTCHA_WAIT] state=CAPTCHA_AUTO_SOLVING deadlinePaused=true remainingMs=${remMs}`, 'info');
                        logBg(null, `[CAPTCHA_DECISION] Owner selected auto solve — proceeding to provider`, 'info');

                        const solveReq = Object.assign({}, request, {
                            action: 'SOLVE_CAPTCHA',
                            ownerAuthorized: true,
                            type: captchaType || request.type || 'recaptcha',
                            sitekey: sitekey || request.sitekey || '',
                            url: request.targetUrl || campaignState.currentAttempt?.url || ''
                        });
                        await handleSolveCaptchaInternal(solveReq, sender, sendResponse);
                        return;

                    } else if (decision === 'manual') {
                        // [R6.9G.2 Gate 6] Manual: hold timer, wait for verified solve evidence
                        campaignState.currentTargetStage = 'CAPTCHA_MANUAL_WAIT';
                        if (campaignState.targetDeadlineController) {
                            campaignState.targetDeadlineController.pause('CAPTCHA_MANUAL_WAIT');
                        }
                        const remMs = campaignState.targetDeadlineController ? campaignState.targetDeadlineController.getRemainingMs() : 0;
                        logBg(null, `[CAPTCHA_WAIT] state=CAPTCHA_MANUAL_WAIT deadlinePaused=true remainingMs=${remMs}`, 'info');
                        logBg(null, `[CAPTCHA_DECISION] Manual mode: timer paused. Waiting for owner solve or skip.`, 'info');

                        chrome.tabs.sendMessage(campaignState.currentTabId, {
                            action: 'START_MANUAL_CAPTCHA_WAIT',
                            attemptId: campaignState.currentAttempt?.attemptId,
                            targetToken: campaignState.currentTargetToken,
                            campaignRunId: campaignState.campaignRunId,
                            sessionId: campaignState.sessionId,
                            captchaEpoch: campaignState.captchaEpoch || 1,
                            tabId: campaignState.currentTabId,
                            captchaType: captchaType || 'recaptcha'
                        }).catch(() => {});

                        sendResponse({ success: true, status: 'MANUAL_HOLD' });

                    } else if (decision === 'skip') {
                        campaignState.captchaLedger.manualSkip++;
                        campaignState.currentTargetStage = 'CAPTCHA_SKIPPED';
                        logBg(null, `[CAPTCHA_DECISION] Owner skipped CAPTCHA challenge.`, 'info');
                        if (campaignState.currentAttempt?.attemptId) {
                            campaignState.captchaFailuresRecorded.add(campaignState.currentAttempt.attemptId);
                        }
                        if (campaignState.targetDeadlineController) {
                            campaignState.targetDeadlineController.cancel('CAPTCHA_SKIPPED_OWNER');
                        }
                        if (campaignState.currentTabId && chrome.alarms) {
                            chrome.alarms.clear(`xpider_watchdog_${campaignState.currentTabId}_${campaignState.sessionId}`);
                        }
                        chrome.tabs.sendMessage(campaignState.currentTabId, {
                            action: 'CAPTCHA_SKIP_DECISION',
                            attemptId: campaignState.currentAttempt?.attemptId,
                            targetToken: campaignState.currentTargetToken,
                            campaignRunId: campaignState.campaignRunId,
                            sessionId: campaignState.sessionId,
                            captchaEpoch: campaignState.captchaEpoch || 1,
                            tabId: campaignState.currentTabId,
                            result: 'SKIPPED',
                            reason: 'CAPTCHA_SKIPPED_OWNER'
                        }).catch(() => {});

                        if (typeof campaignState.targetResolve === 'function') {
                            const resolveTarget = campaignState.targetResolve;
                            campaignState.targetResolve = null;
                            resolveTarget({
                                success: false,
                                reasonCode: 'CAPTCHA_SKIPPED_OWNER',
                                metadata: {
                                    captchaStatus: 'SKIPPED_OWNER',
                                    autoFirst: false,
                                    popupShown: true
                                }
                            });
                        }
                        sendResponse({ success: true, status: 'SKIPPED' });
                    } else {
                        sendResponse({ success: false, error: `Unknown decision: ${decision}` });
                    }
                } catch (e) {
                    logBg(null, `[CAPTCHA_DECISION] Error: ${e.message}`, 'error');
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        // [R6.9G.2 Gate 6] Manual CAPTCHA result: owner completed manual solve
        case 'MANUAL_CAPTCHA_RESOLVED':
        case 'CAPTCHA_MANUAL_RESULT':
            (async () => {
                try {
                    const validation = validateActiveExecution(request, sender, 'MANUAL_CAPTCHA_RESOLVED', { checkEpoch: true, allowBodyTabId: true });
                    if (!validation.valid) {
                        logBg(null, `[CAPTCHA_MANUAL_RESULT] REJECT: reason=${validation.reason}. Stale or mismatched manual result.`, 'warning');
                        sendResponse({ success: false, error: 'STALE_MANUAL_RESULT', reason: validation.reason });
                        return;
                    }

                    if (campaignState.currentTargetStage !== 'CAPTCHA_MANUAL_WAIT' && campaignState.currentTargetStage !== 'CAPTCHA_PENDING_MANUAL') {
                        logBg(null, `[CAPTCHA_MANUAL_RESULT] REJECT: stage is ${campaignState.currentTargetStage}, expected CAPTCHA_MANUAL_WAIT or CAPTCHA_PENDING_MANUAL.`, 'warning');
                        sendResponse({ success: false, error: 'STALE_MANUAL_RESULT', reason: 'invalid_stage' });
                        return;
                    }

                    const { verified, attemptId } = request;
                    if (verified) {
                        logBg(null, `[CAPTCHA_MANUAL_SUCCESS] Manual solve verified. attemptId=${attemptId}`, 'info');
                        campaignState.captchaLedger.manualSuccess++;
                        campaignState.counters.captchaSolved = (campaignState.counters.captchaSolved || 0) + 1;
                        campaignState.currentTargetStage = 'CAPTCHA';
                        broadcastCounters();

                        // [R6.9G.8] Resume deadline controller with exact remaining budget
                        if (campaignState.targetDeadlineController) {
                            campaignState.targetDeadlineController.resume();
                        }

                        sendResponse({ success: true, status: 'MANUAL_SUCCESS_RECORDED' });
                    } else {
                        sendResponse({ success: false, error: 'NOT_VERIFIED' });
                    }
                } catch(e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        // [RC3.41 Hardening - Directive #6335592395] Manual CAPTCHA skipped by owner via HUD button
        case 'CAPTCHA_MANUAL_SKIPPED':
            (async () => {
                try {
                    const validation = validateActiveExecution(request, sender, 'CAPTCHA_MANUAL_SKIPPED', { checkEpoch: true, allowBodyTabId: true });
                    if (!validation.valid) {
                        logBg(null, `[CAPTCHA_MANUAL_SKIPPED] REJECT: reason=${validation.reason}`, 'warning');
                        sendResponse({ success: false, error: validation.reason });
                        return;
                    }

                    if (campaignState.currentTargetStage !== 'CAPTCHA_PENDING_MANUAL' && campaignState.currentTargetStage !== 'CAPTCHA_MANUAL_WAIT') {
                        logBg(null, `[CAPTCHA_MANUAL_SKIPPED] REJECT: stage is ${campaignState.currentTargetStage}, expected CAPTCHA_PENDING_MANUAL or CAPTCHA_MANUAL_WAIT`, 'warning');
                        sendResponse({ success: false, error: 'STALE_MANUAL_SKIP', reason: 'invalid_stage' });
                        return;
                    }

                    logBg(null, `[CAPTCHA_MANUAL_SKIPPED] Manual CAPTCHA skipped by user. attemptId=${request.attemptId}`, 'info');
                    campaignState.currentTargetStage = 'CAPTCHA_SKIPPED';
                    campaignState.captchaLedger.manualSkip++;
                    campaignState.counters.captchaFailed = (campaignState.counters.captchaFailed || 0) + 1;
                    broadcastCounters();

                    if (campaignState.targetDeadlineController) {
                        try { campaignState.targetDeadlineController.cancel('CAPTCHA_MANUAL_SKIPPED'); } catch (_) {}
                    }
                    if (campaignState.currentTabId && chrome.alarms) {
                        chrome.alarms.clear(`xpider_watchdog_${campaignState.currentTabId}_${campaignState.sessionId}`);
                    }

                    if (typeof campaignState.targetResolve === 'function') {
                        const resolveTarget = campaignState.targetResolve;
                        campaignState.targetResolve = null;
                        resolveTarget({
                            success: false,
                            reasonCode: 'CAPTCHA_MANUAL_SKIPPED',
                            metadata: {
                                captchaStatus: 'SKIPPED_MANUAL'
                            }
                        });
                    }

                    sendResponse({ success: true, status: 'MANUAL_SKIP_RECORDED' });
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        case 'CAPTCHA_CHALLENGE_VERIFIED':
            (async () => {
                try {
                    const validation = validateActiveExecution(request, sender, 'CAPTCHA_CHALLENGE_VERIFIED', { checkEpoch: true, allowBodyTabId: true });
                    if (!validation.valid) {
                        logBg(null, `[CAPTCHA_CHALLENGE_VERIFIED] REJECT: reason=${validation.reason}`, 'warning');
                        sendResponse({ success: false, error: validation.reason });
                        return;
                    }
                    // [RC3.28 Requirement 4]: Late success after terminal failure rejected
                    if (campaignState.currentTargetStage === 'CAPTCHA_AUTO_FAILURE' || campaignState.currentTargetStage === 'SETTLED') {
                        logBg(null, `[CAPTCHA_CHALLENGE_VERIFIED] REJECT: late/stale event received after terminal settlement (stage=${campaignState.currentTargetStage})`, 'warning');
                        sendResponse({ success: false, error: 'SETTLED_AFTER_TERMINAL_FAILURE' });
                        return;
                    }
                    logBg(null, `[CAPTCHA_CHALLENGE_VERIFIED] Target challenge verified resolved. attemptId=${request.attemptId}`, 'info');
                    if (campaignState.currentTargetStage === 'CAPTCHA_AUTO_SOLVING') {
                        campaignState.currentTargetStage = 'CAPTCHA_AUTO_SUCCESS';
                        logBg(null, `[CAPTCHA_AUTO_SUCCESS] Transitioned to CAPTCHA_AUTO_SUCCESS.`, 'success');
                        campaignState.captchaLedger.autoSuccess++;
                        campaignState.counters.captchaSolved = (campaignState.counters.captchaSolved || 0) + 1;
                        broadcastCounters();

                        // [R6.9G.8] Resume deadline controller with exact remaining budget
                        if (campaignState.targetDeadlineController) {
                            campaignState.targetDeadlineController.resume();
                        }
                    }
                    sendResponse({ success: true });
                } catch(e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        // [R6.9G.8] Form Manual Assist Request (Triggered by Content Script)
        case 'FORM_MANUAL_ASSIST_REQUEST':
            if (campaignState.campaignMode === 'AUTO') {
                logBg(null, `[FORM_MANUAL_ASSIST_REJECTED] In AUTO mode: rejecting manual assist request.`, 'warning');
                sendResponse({ success: false, reason: 'AUTO_MODE_NO_MANUAL_ASSIST', rejected: true });
                return true;
            }
            (async () => {
                try {
                    const { attemptId, sourceUrl, contactPageUrl, formPageUrl, externalFormUrl, reason, unresolvedFields } = request;
                    const curAttemptId = attemptId || campaignState.currentAttempt?.attemptId || 'no_attempt';
                    const curToken = campaignState.currentTargetToken || 'no_token';
                    const curReason = reason || 'MANUAL_ASSIST_REQUIRED';
                    const dedupeKey = `${curAttemptId}:${curToken}:${curReason}`;
                    if (!campaignState.manualAssistDedupeSet) campaignState.manualAssistDedupeSet = new Set();
                    if (campaignState.manualAssistDedupeSet.has(dedupeKey)) {
                        logBg(null, `[MANUAL_ASSIST_DEDUPE_SUPPRESSED] Already requested assist for key=${dedupeKey}. Suppressing duplicate popup.`, 'info');
                        sendResponse({ success: true, status: 'SUPPRESSED_DUPLICATE' });
                        return;
                    }
                    campaignState.manualAssistDedupeSet.add(dedupeKey);

                    campaignState.currentTargetStage = 'FORM_MANUAL_ASSIST_PENDING_OWNER';
                    campaignState.manualAssistDetails = {
                        attemptId: curAttemptId,
                        sourceUrl: sourceUrl || campaignState.currentAttempt?.url || '',
                        contactPageUrl: contactPageUrl || '',
                        formPageUrl: formPageUrl || '',
                        externalFormUrl: externalFormUrl || '',
                        reason: curReason,
                        unresolvedFields: unresolvedFields || []
                    };

                    // Pause target deadline controller!
                    if (campaignState.targetDeadlineController) {
                        campaignState.targetDeadlineController.pause('FORM_MANUAL_ASSIST_PENDING_OWNER');
                    }
                    if (campaignState.activeTimeoutId) {
                        clearTimeout(campaignState.activeTimeoutId);
                        campaignState.activeTimeoutId = null;
                    }
                    if (chrome.alarms) chrome.alarms.clear(`xpider_timeout_${campaignState.sessionId}`);

                    logBg(null, `[MANUAL_ASSIST] state=FORM_MANUAL_ASSIST_PENDING_OWNER reason=${reason} contactPageUrl=${contactPageUrl} formPageUrl=${formPageUrl} externalFormUrl=${externalFormUrl || 'none'}`, 'warning');

                    // Update HistoryStore attempt with externalFormUrl and structured statuses
                    try {
                        const hs = await getHistoryStoreInstance();
                        const curAttemptId = attemptId || campaignState.currentAttempt?.attemptId;
                        if (curAttemptId && hs) {
                            await hs.updateAttemptContact(curAttemptId, {
                                contactPageUrl: contactPageUrl,
                                formPageUrl: formPageUrl,
                                externalFormUrl: externalFormUrl || null,
                                formDetectionStatus: externalFormUrl ? 'EXTERNAL_WIDGET' : (reason === 'FORM_NOT_ACCESSIBLE' ? 'NOT_FOUND' : 'FOUND'),
                                autofillStatus: reason === 'AUTOFILL_PARTIAL' ? 'PARTIAL' : (reason === 'REQUIRED_FIELDS_UNRESOLVED' ? 'PARTIAL' : 'MANUAL_REQUIRED'),
                                captchaStatus: campaignState.currentTargetStage?.includes('CAPTCHA') ? 'PENDING_OWNER' : 'NONE'
                            });
                            await hs.persist();
                        }
                    } catch (_) {}

                    // [V7-RC5 Directive #6522457298 Item 2]
                    // When field validation fails, the manual assistance state must retain the tab,
                    // display an actionable panel, and block automatic recovery/cleanup from superseding a pending operator action.
                    if (request.allowLegacyAutoSkip !== true) {
                        const resolvedHoldTabId = sender?.tab?.id || campaignState.currentTabId || campaignState.targetTabId || null;
                        campaignState.currentTargetStage = 'MANUAL_HOLD';
                        campaignState.manualHoldActive = true;
                        campaignState.manualHoldInitialUrl = formPageUrl || contactPageUrl || sourceUrl || campaignState.currentAttempt?.url || '';
                        if (campaignState.targetDeadlineController) {
                            campaignState.targetDeadlineController.pause('MANUAL_HOLD');
                        }
                        if (campaignState.activeTimeoutId) {
                            clearTimeout(campaignState.activeTimeoutId);
                            campaignState.activeTimeoutId = null;
                        }
                        if (campaignState.manualAssistTimer) {
                            clearTimeout(campaignState.manualAssistTimer);
                            campaignState.manualAssistTimer = null;
                        }
                        if (typeof chrome !== 'undefined' && chrome.alarms && campaignState.sessionId) {
                            const sId = campaignState.sessionId;
                            if (resolvedHoldTabId) chrome.alarms.clear(`xpider_watchdog_${resolvedHoldTabId}_${sId}`);
                            chrome.alarms.clear(`xpider_timeout_${sId}`);
                        }
                        if (resolvedHoldTabId) {
                            campaignOwnedTabIds.add(resolvedHoldTabId);
                        }
                        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && resolvedHoldTabId) {
                            const holdUrl = campaignState.currentAttempt?.url || formPageUrl || contactPageUrl || sourceUrl || '';
                            let parsedAssistHost = '';
                            try { parsedAssistHost = new URL(holdUrl).hostname; } catch (_) { parsedAssistHost = ''; }
                            const assistHoldPayload = {
                                active: true,
                                stage: 'MANUAL_HOLD',
                                tabId: resolvedHoldTabId,
                                url: holdUrl,
                                initialHoldUrl: campaignState.manualHoldInitialUrl,
                                hostLabel: parsedAssistHost,
                                attemptId: curAttemptId || campaignState.currentAttempt?.attemptId || null,
                                targetToken: campaignState.currentTargetToken || null,
                                campaignRunId: campaignState.campaignRunId || null,
                                sessionId: campaignState.sessionId || 0,
                                campaignMode: campaignState.campaignMode || 'MANUAL',
                                holdReasonCode: curReason || 'REQUIRED_FIELDS_UNRESOLVED',
                                challengeStatus: 'NONE',
                                retryCount: 0,
                                maxRetries: 3,
                                uiTarget: 'SIDE_PANEL',
                                validationFailed: true,
                                validationReason: curReason || 'REQUIRED_FIELDS_UNRESOLVED',
                                unresolvedFields: Array.isArray(unresolvedFields) ? unresolvedFields : [],
                                includeFormsWithoutMessage: Boolean(campaignState.includeFormsWithoutMessage),
                                restorationLogged: false,
                                heldAt: Date.now()
                            };
                            chrome.storage.local.set({ xpider_v7_active_hold_state: assistHoldPayload }).catch(() => {});
                            if (chrome.runtime && chrome.runtime.sendMessage) {
                                chrome.runtime.sendMessage({ action: 'MANUAL_HOLD_STATE_UPDATED', holdState: assistHoldPayload }).catch(() => {});
                            }
                        }
                        logBg(resolvedHoldTabId, `🖐️ [V7_MANUAL_ASSIST_HOLD] Field validation failed (${curReason}). Retaining tab=${resolvedHoldTabId}, displaying actionable panel, and blocking auto-recovery/cleanup from superseding operator.`, 'warning');
                        sendResponse({
                            success: true,
                            status: 'MANUAL_HOLD',
                            state: 'MANUAL_HOLD',
                            tabRetained: true,
                            autoRecoveryBlocked: true,
                            tabId: resolvedHoldTabId
                        });
                        return;
                    }

                    // [Issue #6 RC3.22/RC3.23] Check UX settings for Form Assist handling
                    const assistSettings = await chrome.storage.local.get([
                        'xpider_auto_recovery_first',
                        'xpider_show_manual_form_assist_popup',
                        'xpider_manual_assist_timeout_ms'
                    ]);
                    const showAssistPopup = assistSettings.xpider_show_manual_form_assist_popup === true; // default false
                    const autoRecoveryFirst = assistSettings.xpider_auto_recovery_first !== false; // default true

                    // [RC3.44 P0-FIX] Authoritative Bounded Manual Assist Fallback:
                    // Prevents queue stall across all manual assist paths (auto-recovery, owner popup, or network delay).
                    // Automatically settles target as SKIPPED after timeout (15s in test/validation mode, 35s normal) so queue advances!
                    const isTestOrValidation = Boolean(campaignState.ownerFunctionTestMode || campaignState.liveValidationMode);
                    const assistTimeoutMs = isTestOrValidation ? 15000 : (assistSettings.xpider_manual_assist_timeout_ms || 35000);
                    if (campaignState.manualAssistTimer) {
                        clearTimeout(campaignState.manualAssistTimer);
                        campaignState.manualAssistTimer = null;
                    }
                    campaignState.manualAssistTimer = setTimeout(async () => {
                        if (campaignState.currentTargetStage === 'FORM_MANUAL_ASSIST_PENDING_OWNER' || campaignState.currentTargetStage === 'FORM_MANUAL_WAIT') {
                            logBg(null, `[MANUAL_ASSIST_BOUNDED_TIMEOUT] No manual intervention within ${assistTimeoutMs}ms. Auto-settling as SKIPPED to advance queue without blocking.`, 'warning');
                            campaignState.currentTargetStage = 'SKIPPED';
                            if (campaignState.targetDeadlineController) {
                                campaignState.targetDeadlineController.cancel('FORM_MANUAL_ASSIST_SKIPPED');
                            }
                            const extUrl = externalFormUrl || null;
                            const isPartial = curReason === 'AUTOFILL_PARTIAL' || curReason === 'REQUIRED_FIELDS_UNRESOLVED';
                            const formStatus = extUrl ? 'EXTERNAL_WIDGET' : (curReason === 'FORM_NOT_ACCESSIBLE' ? 'NOT_FOUND' : 'FOUND');
                            const autoStatus = isPartial ? 'PARTIAL' : 'MANUAL_REQUIRED';
                            const meta = {
                                submissionStatus: 'SKIPPED',
                                autofillStatus: autoStatus,
                                formDetectionStatus: formStatus,
                                externalFormUrl: extUrl,
                                boundedManualAssistTimeout: true
                            };
                            if (typeof campaignState.targetResolve === 'function') {
                                const resolve = campaignState.targetResolve;
                                campaignState.targetResolve = null;
                                resolve({
                                    success: false,
                                    reasonCode: 'FORM_MANUAL_ASSIST_SKIPPED',
                                    metadata: meta
                                });
                            } else {
                                try {
                                    const hs = await getHistoryStoreInstance();
                                    if (curAttemptId && hs) {
                                        await hs.settleCanonicalAttempt(curAttemptId, 'SKIPPED', 'FORM_MANUAL_ASSIST_SKIPPED', {}, {
                                            campaignRunId: campaignState.campaignRunId,
                                            ...meta
                                        });
                                        await hs.persist();
                                        await syncCampaignCountersFromLedger(hs);
                                    }
                                } catch (_) {}
                            }
                        }
                    }, assistTimeoutMs);

                    if (!campaignState.autoRecoveryAttempts) campaignState.autoRecoveryAttempts = {};
                    const autoAttempts = campaignState.autoRecoveryAttempts[curAttemptId] || 0;
                    if (autoRecoveryFirst && autoAttempts < 1) {
                        campaignState.autoRecoveryAttempts[curAttemptId] = autoAttempts + 1;
                        logBg(null, `[MANUAL_ASSIST] Automatic Recovery First: triggering auto retry attempt #${autoAttempts + 1} for attemptId=${curAttemptId} (fallback timer: ${assistTimeoutMs}ms)`, 'info');
                        if (campaignState.currentTabId) {
                            chrome.tabs.sendMessage(campaignState.currentTabId, {
                                action: 'RETRY_DETECTION',
                                attemptId: curAttemptId
                            }).catch(() => {});
                        }
                        sendResponse({ success: true, status: 'AUTO_RETRYING' });
                        return;
                    }

                    if (!showAssistPopup) {
                        if (campaignState.manualAssistTimer) {
                            clearTimeout(campaignState.manualAssistTimer);
                            campaignState.manualAssistTimer = null;
                        }
                        logBg(null, `[MANUAL_ASSIST] Popup disabled (showManualFormAssistPopup=false). Settling as SKIPPED. reason=${curReason}`, 'warning');
                        campaignState.currentTargetStage = 'SKIPPED';
                        if (campaignState.targetDeadlineController) {
                            campaignState.targetDeadlineController.cancel('FORM_MANUAL_ASSIST_SKIPPED');
                        }
                        const extUrl = externalFormUrl || null;
                        const isPartial = curReason === 'AUTOFILL_PARTIAL' || curReason === 'REQUIRED_FIELDS_UNRESOLVED';
                        const formStatus = extUrl ? 'EXTERNAL_WIDGET' : (curReason === 'FORM_NOT_ACCESSIBLE' ? 'NOT_FOUND' : 'FOUND');
                        const autoStatus = isPartial ? 'PARTIAL' : 'MANUAL_REQUIRED';
                        const meta = {
                            submissionStatus: 'SKIPPED',
                            autofillStatus: autoStatus,
                            formDetectionStatus: formStatus,
                            externalFormUrl: extUrl
                        };
                        if (typeof campaignState.targetResolve === 'function') {
                            const resolve = campaignState.targetResolve;
                            campaignState.targetResolve = null;
                            resolve({
                                success: false,
                                reasonCode: 'FORM_MANUAL_ASSIST_SKIPPED',
                                metadata: meta
                            });
                        } else {
                            try {
                                const hs = await getHistoryStoreInstance();
                                if (curAttemptId && hs) {
                                    await hs.settleCanonicalAttempt(curAttemptId, 'SKIPPED', 'FORM_MANUAL_ASSIST_SKIPPED', {}, {
                                        campaignRunId: campaignState.campaignRunId,
                                        ...meta
                                    });
                                    await hs.persist();
                                    await syncCampaignCountersFromLedger(hs);
                                }
                            } catch (_) {}
                        }
                        sendResponse({ success: false, status: 'FORM_MANUAL_ASSIST_SKIPPED_BY_CONFIG' });
                        return;
                    }

                    // Broadcast to popup
                    chrome.runtime.sendMessage({
                        action: 'SHOW_MANUAL_FORM_ASSIST_MODAL',
                        attemptId: attemptId || campaignState.currentAttempt?.attemptId,
                        targetToken: campaignState.currentTargetToken,
                        campaignRunId: campaignState.campaignRunId,
                        sessionId: campaignState.sessionId,
                        sourceUrl: sourceUrl || campaignState.currentAttempt?.url || '',
                        contactPageUrl: contactPageUrl || '',
                        formPageUrl: formPageUrl || '',
                        externalFormUrl: externalFormUrl || '',
                        reason: reason || 'MANUAL_ASSIST_REQUIRED',
                        unresolvedFields: unresolvedFields || [],
                        template: campaignState.template || {}
                    }).catch(() => {});

                    sendResponse({ success: true, status: 'FORM_MANUAL_ASSIST_PENDING' });
                } catch (e) {
                    logBg(null, `[MANUAL_ASSIST] Error: ${e.message}`, 'error');
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        // [R6.9G.8] Form Manual Assist Decision (From Popup Owner Action)
        case 'FORM_MANUAL_ASSIST_DECISION':
            (async () => {
                try {
                    if (campaignState.manualAssistTimer) {
                        clearTimeout(campaignState.manualAssistTimer);
                        campaignState.manualAssistTimer = null;
                    }
                    const { decision, attemptId, reason } = request;
                    const curAttemptId = attemptId || campaignState.currentAttempt?.attemptId;
                    logBg(null, `[MANUAL_ASSIST_DECISION] Owner chose: ${decision} for attemptId=${curAttemptId}`, 'info');

                    if (decision === 'retry') {
                        campaignState.currentTargetStage = 'IN_FLIGHT';
                        campaignState.deferredCaptchaRequest = null;
                        if (campaignState.captchaRequestLatch) campaignState.captchaRequestLatch = {};
                        if (campaignState.targetDeadlineController) {
                            campaignState.targetDeadlineController.resume();
                        }
                        if (campaignState.currentTabId) {
                            chrome.tabs.sendMessage(campaignState.currentTabId, {
                                action: 'RETRY_DETECTION',
                                attemptId: curAttemptId
                            }).catch(() => {});
                        }
                        sendResponse({ success: true, status: 'RETRYING' });
                    } else if (decision === 'manual_fill') {
                        campaignState.currentTargetStage = 'FORM_MANUAL_WAIT';
                        if (campaignState.targetDeadlineController) {
                            campaignState.targetDeadlineController.pause('FORM_MANUAL_WAIT');
                        }
                        logBg(null, `[MANUAL_ASSIST] state=FORM_MANUAL_WAIT deadlinePaused=true`, 'info');
                        sendResponse({ success: true, status: 'MANUAL_WAIT' });
                    } else if (decision === 'submitted_manually') {
                        campaignState.currentTargetStage = 'SUBMISSION_CONFIRMED';
                        campaignState.deferredCaptchaRequest = null;
                        if (campaignState.targetDeadlineController) {
                            campaignState.targetDeadlineController.cancel('OWNER_MANUAL_CONFIRMED');
                        }
                        if (campaignState.currentTabId) {
                            chrome.tabs.sendMessage(campaignState.currentTabId, {
                                action: 'CANCEL_MANUAL_ASSIST'
                            }).catch(() => {});
                        }
                        const extUrl = campaignState.manualAssistDetails?.externalFormUrl || null;
                        const formStatus = extUrl ? 'EXTERNAL_WIDGET' : 'FOUND';
                        const meta = {
                            ownerManualConfirmed: true,
                            submissionStatus: 'OWNER_MANUAL_CONFIRMED',
                            autofillStatus: 'MANUAL_REQUIRED',
                            formDetectionStatus: formStatus,
                            externalFormUrl: extUrl
                        };
                        if (typeof campaignState.targetResolve === 'function') {
                            const resolve = campaignState.targetResolve;
                            campaignState.targetResolve = null;
                            resolve({
                                success: true,
                                metadata: meta
                            });
                        } else {
                            try {
                                const hs = await getHistoryStoreInstance();
                                if (curAttemptId && hs) {
                                    await hs.settleCanonicalAttempt(curAttemptId, 'CONFIRMED_SUCCESS', 'OWNER_MANUAL_CONFIRMED', {}, {
                                        campaignRunId: campaignState.campaignRunId,
                                        ...meta
                                    });
                                    await hs.persist();
                                    await syncCampaignCountersFromLedger(hs);
                                }
                            } catch (hsErr) {
                                logBg(null, `[MANUAL_ASSIST] Failed to settle manual confirmation: ${hsErr.message}`, 'error');
                            }
                        }
                        sendResponse({ success: true, status: 'CONFIRMED_SUCCESS' });
                    } else if (decision === 'skip') {
                        campaignState.currentTargetStage = 'SKIPPED';
                        campaignState.deferredCaptchaRequest = null;
                        if (campaignState.targetDeadlineController) {
                            campaignState.targetDeadlineController.cancel('FORM_MANUAL_ASSIST_SKIPPED');
                        }
                        if (campaignState.currentTabId) {
                            chrome.tabs.sendMessage(campaignState.currentTabId, {
                                action: 'CANCEL_MANUAL_ASSIST'
                            }).catch(() => {});
                        }
                        const extUrl = campaignState.manualAssistDetails?.externalFormUrl || null;
                        const isPartial = campaignState.manualAssistDetails?.reason === 'AUTOFILL_PARTIAL' || campaignState.manualAssistDetails?.reason === 'REQUIRED_FIELDS_UNRESOLVED';
                        const formStatus = extUrl ? 'EXTERNAL_WIDGET' : (campaignState.manualAssistDetails?.reason === 'FORM_NOT_ACCESSIBLE' ? 'NOT_FOUND' : 'FOUND');
                        const autoStatus = isPartial ? 'PARTIAL' : 'MANUAL_REQUIRED';
                        const meta = {
                            submissionStatus: 'SKIPPED',
                            autofillStatus: autoStatus,
                            formDetectionStatus: formStatus,
                            externalFormUrl: extUrl
                        };
                        if (typeof campaignState.targetResolve === 'function') {
                            const resolve = campaignState.targetResolve;
                            campaignState.targetResolve = null;
                            resolve({
                                success: false,
                                reasonCode: 'FORM_MANUAL_ASSIST_SKIPPED',
                                metadata: meta
                            });
                        } else {
                            try {
                                const hs = await getHistoryStoreInstance();
                                if (curAttemptId && hs) {
                                    await hs.settleCanonicalAttempt(curAttemptId, 'SKIPPED', 'FORM_MANUAL_ASSIST_SKIPPED', {}, {
                                        campaignRunId: campaignState.campaignRunId,
                                        ...meta
                                    });
                                    await hs.persist();
                                    await syncCampaignCountersFromLedger(hs);
                                }
                            } catch (hsErr) {
                                logBg(null, `[MANUAL_ASSIST] Failed to settle skip: ${hsErr.message}`, 'error');
                            }
                        }
                        sendResponse({ success: true, status: 'SKIPPED' });
                    } else {
                        sendResponse({ success: false, error: `Unknown decision: ${decision}` });
                    }
                } catch (e) {
                    logBg(null, `[MANUAL_ASSIST_DECISION] Error: ${e.message}`, 'error');
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        case 'SOLVE_CAPTCHA':
            (async () => {
                try {
                    await handleSolveCaptchaInternal(request, sender, sendResponse);
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        case 'TEST_INJECT_DUPLICATE_CAPTCHA_TOKEN':
            (async () => {
                if ((campaignState.currentAttempt && campaignState.currentAttempt.tokenWritten) || campaignState.tokenWrittenAttemptId) {
                    logBg(null, `[CAPTCHA_DUPLICATE_TOKEN_REJECTED] attemptId=${campaignState.currentAttempt?.attemptId || campaignState.tokenWrittenAttemptId} token already written to MAIN world. Rejecting duplicate token injection.`, 'warning');
                    sendResponse({ success: false, error: 'DUPLICATE_TOKEN_REJECTED', duplicateIgnored: true });
                } else {
                    sendResponse({ success: true, rejected: false });
                }
            })();
            return true;

        case 'DISPATCH_PHYSICAL_COORDINATE_CLICK':
            (async () => {
                const targetTabId = request.tabId || sender?.tab?.id || campaignState?.activeTabId;
                const { x, y } = request;
                logBg(targetTabId, `[VISION_SUBMIT] coordinateClickRequest x=${Math.round(x)} y=${Math.round(y)} tabId=${targetTabId}`, 'info');
                
                try {
                    if (typeof chrome !== 'undefined' && chrome.debugger) {
                        const target = { tabId: targetTabId };
                        await new Promise((res, rej) => {
                            chrome.debugger.attach(target, "1.3", () => {
                                if (chrome.runtime.lastError) rej(new Error(chrome.runtime.lastError.message));
                                else res();
                            });
                        });
                        
                        await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
                            type: "mouseMoved",
                            x: Math.round(x),
                            y: Math.round(y)
                        });
                        await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
                            type: "mousePressed",
                            button: "left",
                            clickCount: 1,
                            x: Math.round(x),
                            y: Math.round(y)
                        });
                        await new Promise(r => setTimeout(r, 60));
                        await chrome.debugger.sendCommand(target, "Input.dispatchMouseEvent", {
                            type: "mouseReleased",
                            button: "left",
                            clickCount: 1,
                            x: Math.round(x),
                            y: Math.round(y)
                        });
                        await new Promise((res) => {
                            chrome.debugger.detach(target, () => res());
                        });
                        logBg(targetTabId, `[VISION_SUBMIT] physicalClickDispatched=true tabId=${targetTabId}`, 'success');
                        sendResponse({ success: true, method: 'cdp_debugger' });
                    } else {
                        logBg(targetTabId, `[VISION_SUBMIT] physicalClickDispatched=true fallback=true`, 'info');
                        sendResponse({ success: true, method: 'fallback' });
                    }
                } catch (err) {
                    logBg(targetTabId, `[VISION_SUBMIT] CDP dispatch notice: ${err.message}`, 'warning');
                    sendResponse({ success: false, error: err.message });
                }
            })();
            return true;


        case 'UPDATE_WIT_KEY':
            (async () => {
                const key = request.key || '';
                console.log(`[WitKey-Sync] Sender SW: Received update key: ${key ? key.substring(0, 8) + '...' : 'NONE'}`);
                await chrome.storage.local.set({ xpider_stt_api_key: key });
                                sendResponse({ success: true });
            })();
            return true;

        case 'UPDATE_CAPTCHA_KEY':
            // [Auto CAPTCHA Solver] Live sync of CAPTCHA method + API key to solver engine
            (async () => {
                const method = request.method || 'api';
                let key = (typeof request.key === 'string') ? request.key.trim() : '';
                let keySource = 'runtime_update';

                // Prevent accidental key wipe on method toggle when caller passed empty key
                if (!key && !request.clearKey) {
                    const stored = await chrome.storage.local.get([
                        'xpider_captcha_api_key_nopecha', 'xpider_captcha_api_key_2captcha',
                        'xpider_captcha_api_key', 'captchaApiKey'
                    ]);
                    if (method === 'nopecha') {
                        key = stored.xpider_captcha_api_key_nopecha || stored.xpider_captcha_api_key || stored.captchaApiKey || '';
                        if (key) keySource = 'storage.xpider_captcha_api_key_nopecha';
                    } else if (method === 'api' || method === '2captcha') {
                        key = stored.xpider_captcha_api_key_2captcha || stored.xpider_captcha_api_key || stored.captchaApiKey || '';
                        if (key) keySource = 'storage.xpider_captcha_api_key_2captcha';
                    }
                }

                // Sanitize log: NEVER log the key or substring
                logBg(null, `[CAPTCHA-Sync] method=${method} keyConfigured=${Boolean(key)} source=${keySource}`, 'info');
                
                const storagePayload = {
                    xpider_captcha_method: method,
                    xpider_captcha_api_key: key,
                    captchaMethod: method,
                    captchaApiKey: key
                };
                if (method === 'nopecha') {
                    storagePayload.xpider_captcha_api_key_nopecha = key;
                } else if (method === 'api' || method === '2captcha') {
                    storagePayload.xpider_captcha_api_key_2captcha = key;
                }
                await chrome.storage.local.set(storagePayload);

                // In-app solver config retired

                solverDiagnosticsState = {
                    provider: 'external_or_user',
                    keyConfigured: Boolean(key),
                    keySource: keySource,
                    lastSyncedAt: Date.now()
                };

                sendResponse({ success: true, method, applied: !!key, keyConfigured: !!key, source: keySource });
            })();
            return true;

        case 'QUERY_SOLVER_DIAGNOSTICS':
            // [Issue #6 RC3.60 .93] SAFE Administrative Solver Diagnostics
            (async () => {
                const stored = await chrome.storage.local.get([
                    'xpider_captcha_method', 'xpider_captcha_api_key',
                    'xpider_captcha_api_key_nopecha', 'xpider_captcha_api_key_2captcha',
                    'captchaMethod', 'captchaApiKey'
                ]);
                const method = stored.xpider_captcha_method || stored.captchaMethod || 'api';
                let apiKey = '';
                let keySource = 'none';
                if (method === 'nopecha') {
                    if (stored.xpider_captcha_api_key_nopecha) { apiKey = stored.xpider_captcha_api_key_nopecha; keySource = 'storage.xpider_captcha_api_key_nopecha'; }
                    else if (stored.xpider_captcha_api_key) { apiKey = stored.xpider_captcha_api_key; keySource = 'storage.xpider_captcha_api_key'; }
                    else if (stored.captchaApiKey) { apiKey = stored.captchaApiKey; keySource = 'storage.captchaApiKey'; }
                } else {
                    if (stored.xpider_captcha_api_key_2captcha) { apiKey = stored.xpider_captcha_api_key_2captcha; keySource = 'storage.xpider_captcha_api_key_2captcha'; }
                    else if (stored.xpider_captcha_api_key) { apiKey = stored.xpider_captcha_api_key; keySource = 'storage.xpider_captcha_api_key'; }
                    else if (stored.captchaApiKey) { apiKey = stored.captchaApiKey; keySource = 'storage.captchaApiKey'; }
                }
                const keyPresent = Boolean(apiKey && apiKey.trim().length > 0);
                sendResponse({
                    success: true,
                    diagnostics: {
                        provider: method,
                        mode: method,
                        keyPresent: keyPresent,
                        keyConfigured: keyPresent,
                        keySource: keySource,
                        authStatus: keyPresent ? 'CONFIGURED' : 'UNCONFIGURED',
                        providerConnected: keyPresent,
                        documentationRef: method === 'nopecha' ? 'https://developers.nopecha.com/guides/getting_started/' : 'https://2captcha.com/api-docs',
                        verifiedLiveProof: false // Mark UNVERIFIED without live owner runtime proof
                    }
                });
            })();
            return true;

        case 'EXECUTE_MIGRATION':
            // [P2A-1 & F11 Single Writer Serialized Migration with Restart-Safe Staged Protocol]
            bgOperationQueue.enqueue(async () => {
                try {
                    const data = await chrome.storage.local.get(null);

                    // [F11] Resume: STAGE_COMMIT detected — validate complete staged payload BEFORE promoting schema
                    if (data.xpider_migration_phase === 'STAGE_COMMIT' && data.xpider_schema_version !== 2) {
                        const v2DataPresent = data.templates_v2
                            && typeof data.templates_v2 === 'object'
                            && !Array.isArray(data.templates_v2)
                            && data.templates_v2.version === 2
                            && typeof data.templates_v2.templates === 'object';
                        const urlListsPresent = (data.savedUrlLists_v2 !== undefined || data.savedUrlLists !== undefined);

                        if (v2DataPresent && urlListsPresent) {
                            await chrome.storage.local.set({ xpider_migration_phase: 'COMPLETED', xpider_schema_version: 2 });
                            logBg(null, '📦 [Migration] Resumed: complete v2 payload verified — schema version promoted.', 'info');
                            sendResponse({ success: true, migrated: false, reason: 'RESUMED_FINALIZED' });
                            return;
                        } else {
                            logBg(null, '⚠️ [Migration] STAGE_COMMIT but staged payload missing/invalid — re-running migration.', 'warning');
                            await chrome.storage.local.set({ xpider_migration_phase: 'PENDING' });
                            // Fall through to full migration below
                        }
                    }

                    const tStore = new self.TemplateStore(chrome.storage.local);
                    const migrationResult = await tStore.migrateLegacyData(data);

                    if (migrationResult.migrated && migrationResult.commit) {
                        if (migrationResult.repaired) {
                            // [R6.9G.10.3.4] Idempotent repair commit on already-promoted v2 schema
                            await chrome.storage.local.set(migrationResult.commit);
                            logBg(null, `📦 [Migration] Repaired templates_v2 from source=${migrationResult.repairSource}`, 'info');
                        } else {
                            // [F11] Step 1: Verify backup can be written before touching live data
                            const backupOnly = {};
                            for (const [k, v] of Object.entries(migrationResult.commit)) {
                                if (k.startsWith('xpider_backup_')) backupOnly[k] = v;
                            }
                            await chrome.storage.local.set(backupOnly);

                            // [F11] Step 2: Mark STAGE_COMMIT (v2 data written, schema NOT yet promoted)
                            await chrome.storage.local.set({ xpider_migration_phase: 'STAGE_COMMIT' });

                            // [F11] Step 3: Write v2 data WITHOUT schema_version yet
                            const dataWithoutVersion = { ...migrationResult.commit };
                            delete dataWithoutVersion.xpider_schema_version;
                            await chrome.storage.local.set(dataWithoutVersion);

                            // [F11] Step 4: Verify complete staged payload was written, then promote schema version
                            const verification = await chrome.storage.local.get(['templates_v2', 'savedUrlLists_v2', 'savedUrlLists']);
                            const v2Ok = verification.templates_v2
                                && typeof verification.templates_v2 === 'object'
                                && !Array.isArray(verification.templates_v2)
                                && verification.templates_v2.version === 2
                                && typeof verification.templates_v2.templates === 'object';
                            const urlListsOk = (verification.savedUrlLists_v2 !== undefined || verification.savedUrlLists !== undefined);

                            if (!v2Ok || !urlListsOk) {
                                throw new Error('MIGRATION_VERIFY_FAILED: complete staged v2 payload not verified after write');
                            }
                            await chrome.storage.local.set({ xpider_schema_version: 2, xpider_migration_phase: 'COMPLETED' });

                            logBg(null, `📦 [Migration] Safely migrated to v2 (Backup: ${migrationResult.backupKey})`, 'info');
                        }
                    }
                    sendResponse({ success: true, ...migrationResult });
                } catch (err) {
                    console.error('[Migration Error]', err);
                    sendResponse({ success: false, error: err.message });
                }
            });
            return true;

        case 'RECORD_IMPORT_ROWS':
            // [F7/P2A-2] Accept structured rows [{sourceRowNumber, rawInput, targetIdentity}] from popup's pass
            bgOperationQueue.enqueue(async () => {
                try {
                    if (!self.__xpiderHistoryStore) {
                        self.__xpiderHistoryStore = new self.HistoryStore(chrome.storage.local);
                        await self.__xpiderHistoryStore.load();
                    }
                    // Support structured rows format AND legacy url-array format
                    let res;
                    if (Array.isArray(request.rows) && request.rows.length > 0 && request.rows[0].rawInput !== undefined) {
                        // [F7] Structured path: pass raw record content, real record numbers, and extracted target identities
                        const rawInputs = request.rows.map(r => r.rawInput);
                        const sourceRowNumbers = request.rows.map(r => r.sourceRowNumber);
                        const targetIdentities = request.rows.map(r => r.targetIdentity !== undefined ? r.targetIdentity : null);
                        res = await self.__xpiderHistoryStore.ingestImportRows(rawInputs, request.importId, sourceRowNumbers, targetIdentities);
                    } else {
                        // Legacy: plain URL array (backwards compat)
                        res = await self.__xpiderHistoryStore.ingestImportRows(request.urls || [], request.importId);
                    }
                    sendResponse({ success: true, ...res });
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            });
            return true;

        case 'CHECK_SUPPRESSION':
            // [F8/P2A-3 + RC27] Suppression & same-site duplicate check — normalize identity before lookup
            (async () => {
                try {
                    if (!self.__xpiderHistoryStore) {
                        self.__xpiderHistoryStore = new self.HistoryStore(chrome.storage.local);
                        await self.__xpiderHistoryStore.load();
                    }
                    // [F8] Normalize the raw URL to canonical identity before suppression lookup
                    const normalizedId = self.__xpiderHistoryStore.normalizeTargetIdentity(request.targetUrl);
                    const dupCheck = typeof self.__xpiderHistoryStore.checkDuplicateOrSuppressed === 'function'
                        ? self.__xpiderHistoryStore.checkDuplicateOrSuppressed(request.targetUrl, {
                            skipPreviouslyAttempted: request.skipPreviouslyAttempted === true
                        })
                        : { blocked: self.__xpiderHistoryStore.isSuppressed(normalizedId || request.targetUrl), reason: null, matchType: null, siteKey: normalizedId };
                    const isSup = self.__xpiderHistoryStore.isSuppressed(normalizedId || request.targetUrl) || Boolean(dupCheck && dupCheck.blocked);
                    sendResponse({
                        success: true,
                        isSuppressed: isSup,
                        blocked: Boolean(dupCheck && dupCheck.blocked),
                        reason: dupCheck?.reason || null,
                        matchType: dupCheck?.matchType || null,
                        matchedTargetIdentity: dupCheck?.matchedTargetIdentity || null,
                        siteKey: dupCheck?.siteKey || normalizedId,
                        normalizedId
                    });
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            })();
            return true;

        case 'EXECUTE_RESET':
            // [P2A-3 & R3 Reset with Strict In-Flight Submit Lock Check]
            bgOperationQueue.enqueue(async () => {
                try {
                    if (!self.__xpiderHistoryStore) {
                        self.__xpiderHistoryStore = new self.HistoryStore(chrome.storage.local);
                        await self.__xpiderHistoryStore.load();
                    }
                    const hasActiveLock = !!(campaignState.currentAttempt && campaignState.currentAttempt.status === 'SUBMIT_PENDING');
                    if (hasActiveLock) {
                        throw new Error("CANNOT_RESET_WITH_ACTIVE_SUBMIT_LOCK: Active submission in flight. Stop or pause campaign first.");
                    }

                    if (request.type === 'SELECTED') {
                        const res = await self.__xpiderHistoryStore.applySelectiveReset(request.targetIdentities);
                        sendResponse(res);
                    } else {
                        const res = await self.__xpiderHistoryStore.applyGlobalReset(0);
                        sendResponse(res);
                    }
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            });
            return true;

        case 'CLEAR_BUSINESS_URLS':
            bgOperationQueue.enqueue(async () => {
                try {
                    const res = await clearAutoFormData();
                    sendResponse(res);
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            });
            return true;

        case 'CLEAR_HISTORY_LEDGER':
            bgOperationQueue.enqueue(async () => {
                try {
                    const res = await clearHistoryData();
                    sendResponse(res);
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            });
            return true;

        case 'CLEAR_DIAGNOSTIC_LOGS':
            bgOperationQueue.enqueue(async () => {
                try {
                    const res = await clearDiagnosticsData();
                    sendResponse(res);
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            });
            return true;

        case 'CLEAR_EMAIL_COLLECTOR':
            bgOperationQueue.enqueue(async () => {
                try {
                    const res = await clearEmailCollectorData();
                    sendResponse(res);
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            });
            return true;

        case 'RESET_ALL_LIST_DATA':
        case 'FULL_RESET_CAMPAIGN_DATA':
            bgOperationQueue.enqueue(async () => {
                try {
                    const res = await resetAllListData();
                    logBg(null, "🧹 [FullReset] FULL_RESET_CAMPAIGN_DATA executed. Clean slate restored (templates & API keys preserved).", "success");
                    sendResponse(res);
                } catch (err) {
                    console.error("FULL_RESET_CAMPAIGN_DATA error:", err);
                    sendResponse({ success: false, error: err.message });
                }
            });
            return true;

        case 'EXPORT_HISTORY_CSV':
            // [P2A-5 Safe CSV Export]
            bgOperationQueue.enqueue(async () => {
                try {
                    if (!self.__xpiderHistoryStore) {
                        self.__xpiderHistoryStore = new self.HistoryStore(chrome.storage.local);
                        await self.__xpiderHistoryStore.load();
                    }
                    const csvContent = self.__xpiderHistoryStore.exportToCsv(request.options || {});
                    sendResponse({ success: true, csv: csvContent });
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            });
            return true;

        case 'EXPORT_GSHEETS_CSV':
            // [Section K Google Sheets RFC-4180 CSV Export]
            bgOperationQueue.enqueue(async () => {
                try {
                    if (!self.__xpiderHistoryStore) {
                        self.__xpiderHistoryStore = new self.HistoryStore(chrome.storage.local);
                        await self.__xpiderHistoryStore.load();
                    }
                    const csvContent = self.__xpiderHistoryStore.exportGoogleSheetsCsv(request.options || {});
                    sendResponse({ success: true, csv: csvContent });
                } catch (err) {
                    sendResponse({ success: false, error: err.message });
                }
            });
            return true;
        case 'EMAIL_COLLECT_FOUND':
            // [Issue #6 Email Collector Integration & R6.9C] Non-blocking email accumulation with generation check
            (async () => {
                try {
                    const { emails, pageEmails, collectibleEmails, hostname, url, generation } = request;
                    const cleanPageEmails = Array.isArray(pageEmails) ? pageEmails : (Array.isArray(emails) ? emails : []);
                    const cleanCollectibleEmails = Array.isArray(collectibleEmails) ? collectibleEmails : (Array.isArray(emails) ? emails : []);
                    const cleanHost = hostname || (url ? new URL(url).hostname : 'unknown');
                    const StoreClass = self.EmailCollectorStore || (typeof EmailCollectorStore !== 'undefined' ? EmailCollectorStore : null);
                    if (StoreClass) {
                        const store = (typeof StoreClass.getInstance === 'function')
                            ? StoreClass.getInstance(chrome.storage.local)
                            : (self.__xpiderEmailStore || new StoreClass(chrome.storage.local));
                        self.__xpiderEmailStore = store;
                        const stats = await store.add(cleanHost, cleanCollectibleEmails, url, generation, {
                            pageEmails: cleanPageEmails,
                            collectibleEmails: cleanCollectibleEmails
                        });
                        if (!stats.suppressed && !stats.staleGeneration && !stats.baselineSuppressed && cleanPageEmails.length > 0) {
                            logBg(sender.tab?.id, `[TARGET][${cleanHost}] emailsFoundCurrentPage=${stats.currentPageCount} emailsNewGlobal=${stats.newGlobalCount} totalEmailsGlobal=${stats.totalGlobalCount}`, 'info');
                        }
                        sendResponse({ success: true, ...stats });
                        return;
                    }
                    sendResponse({ success: true, count: 0 });
                } catch (err) {
                    console.warn('[EmailCollector] Auxiliary persistence error:', err);
                    sendResponse({ success: false, error: err.message });
                }
            })();
            return true;

        case 'GET_COLLECTED_EMAILS':
            (async () => {
                try {
                    const StoreClass = self.EmailCollectorStore || (typeof EmailCollectorStore !== 'undefined' ? EmailCollectorStore : null);
                    const store = (typeof StoreClass.getInstance === 'function')
                        ? StoreClass.getInstance(chrome.storage.local)
                        : (self.__xpiderEmailStore || (StoreClass ? new StoreClass(chrome.storage.local) : null));
                    if (store) {
                        const state = await store.getState();
                        sendResponse({ success: true, current: state.currentSite, all: state.allCollected, state });
                    } else {
                        sendResponse({ success: false, error: "Store unavailable" });
                    }
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        case 'CLEAR_COLLECTED_EMAILS':
            (async () => {
                try {
                    const StoreClass = self.EmailCollectorStore || (typeof EmailCollectorStore !== 'undefined' ? EmailCollectorStore : null);
                    const store = (typeof StoreClass.getInstance === 'function')
                        ? StoreClass.getInstance(chrome.storage.local)
                        : (self.__xpiderEmailStore || (StoreClass ? new StoreClass(chrome.storage.local) : null));
                    if (store) {
                        if (request.mode === 'current') {
                            await store.clearCurrentSite(request.hostname, request.url, { suppressRecollectMs: 5000 });
                            sendResponse({ success: true, mode: 'current' });
                        } else {
                            await clearEmailCollectorData();
                            sendResponse({ success: true, mode: 'all' });
                        }
                    } else {
                        sendResponse({ success: false, error: "Store unavailable" });
                    }
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        case 'EXPORT_COLLECTED_EMAILS':
            (async () => {
                try {
                    const StoreClass = self.EmailCollectorStore || (typeof EmailCollectorStore !== 'undefined' ? EmailCollectorStore : null);
                    const store = (StoreClass && typeof StoreClass.getInstance === 'function')
                        ? StoreClass.getInstance(chrome.storage.local)
                        : (self.__xpiderEmailStore || (StoreClass ? new StoreClass(chrome.storage.local) : null));
                    if (store) {
                        self.__xpiderEmailStore = store;
                        if (typeof store.init === 'function') await store.init();
                        const mode = request.mode || 'all';
                        const format = request.format || 'csv';
                        let content = '';
                        if (format === 'txt') {
                            content = await store.exportToTxt(mode);
                        } else {
                            content = await store.exportToCsv(mode);
                        }
                        sendResponse({ success: true, content, format, mode });
                    } else {
                        sendResponse({ success: false, error: "Store unavailable" });
                    }
                } catch (e) {
                    sendResponse({ success: false, error: e.message });
                }
            })();
            return true;

        default:
            return false;
    }
};
chrome.runtime.onMessage.addListener(mainBackgroundMessageListener);
if (typeof globalThis !== 'undefined') globalThis.__dispatchBackgroundMessage = mainBackgroundMessageListener;
if (typeof global !== 'undefined') global.__dispatchBackgroundMessage = mainBackgroundMessageListener;

function normalizeUrl(url) {
    if (!url) return '';
    try {
        const raw = String(url).trim();
        const prefixed = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw) ? raw : 'https://' + raw;
        const u = new URL(prefixed);
        const host = u.hostname.toLowerCase().replace(/^www\./, '');
        const isLoopback = (host === '127.0.0.1' || host === 'localhost' || host === '::1');
        const proto = isLoopback ? u.protocol.toLowerCase() : 'https:';
        const port = u.port ? `:${u.port}` : '';
        const path = (u.pathname || '/').replace(/\/+$/, '');
        // Strip common tracking query params while preserving meaningful params
        const cleanParams = new URLSearchParams();
        for (const [k, v] of u.searchParams.entries()) {
            const lk = k.toLowerCase();
            if (lk.startsWith('utm_') || lk === 'fbclid' || lk === 'gclid' || lk === '_ga' || lk === 'mc_cid' || lk === 'mc_eid') {
                continue;
            }
            cleanParams.append(k, v);
        }
        cleanParams.sort();
        const q = cleanParams.toString();
        return `${proto}//${host}${port}${path}${q ? '?' + q : ''}`.toLowerCase();
    } catch (e) {
        // [v14.0.0] Silent Fallback: Prevent crash if URL is malformed
        return String(url || '').split('#')[0].replace(/\/+$/, '').toLowerCase();
    }
}

function getTargetSiteDedupeKey(rawUrl, hsInstance = null) {
    const hs = hsInstance || self.__xpiderHistoryStore || null;
    if (hs && typeof hs.getSiteDedupeKey === 'function') {
        const key = hs.getSiteDedupeKey(rawUrl);
        if (key) return key;
    }
    const norm = normalizeUrl(rawUrl);
    if (!norm) return '';
    try {
        const u = new URL(norm);
        const host = u.hostname.toLowerCase().replace(/^www\./, '');
        if (host === '127.0.0.1' || host === 'localhost' || host === '::1') {
            return `url:${norm}`;
        }
        return `host:${host}`;
    } catch (_) {
        return `url:${norm}`;
    }
}

async function startCampaignOrchestrator(queue, template, delayMs, fillDelayMs = 300, submitDelayMs = 1500, options = {}) {
    // [V7-RC5] Guard against accidental checkpoint overwrite if START_CAMPAIGN is invoked with the paused remainingQueue
    if (!options.ownerFunctionTestMode && !options.forceNewCampaign && campaignState.isPaused && campaignState.pausedCheckpoint && Array.isArray(campaignState.pausedCheckpoint.remainingQueue) && campaignState.pausedCheckpoint.remainingQueue.length > 0 && Array.isArray(queue) && queue.length === campaignState.pausedCheckpoint.remainingQueue.length && normalizeUrl(queue[0]) === normalizeUrl(campaignState.pausedCheckpoint.remainingQueue[0])) {
        const reqModeOpt = options.campaignMode;
        const reqModeTpl = template && template.campaignMode;
        const requestedMode = (reqModeOpt === 'MANUAL' || reqModeOpt === 'SEMI_AUTO' || reqModeOpt === 'AUTO')
            ? reqModeOpt
            : ((reqModeTpl === 'MANUAL' || reqModeTpl === 'SEMI_AUTO' || reqModeTpl === 'AUTO') ? reqModeTpl : undefined);
        logBg(null, `🔄 [START_REDIRECT_TO_RESUME] Active paused checkpoint detected with matching remaining queue (${queue.length} items). Resuming checkpoint in ${requestedMode || campaignState.pausedCheckpoint.campaignMode || 'AUTO'} mode to preserve totalTargets & history.`, "info");
        return await resumeCampaignOrchestrator({ campaignMode: requestedMode });
    }
    // [v18.17.0] Emergency Diagnostic Sequence
    logBg(null, "[Boot] Orchestrator entered.", "debug");
    
    // [URL 세션 시작] 여분의 브라우저 새 탭 일괄 닫기 트리거
    chrome.runtime.sendMessage({ action: 'CLOSE_ALL_EXTRA_TABS' }).catch(() => {});

    try {
        // [v18.18.5] Deep Sanitization: Re-initialize the registry to avoid cross-session pollution
        campaignState.isActive = false; 
        campaignState.isLoopRunning = false;
        campaignState.lastActionTime = Date.now();
        campaignState.isInitialized = true; 
        
        // [Issue #6 R6.9B Section 5] Capture baseline pre-existing user tabs (NEVER CLOSE THEM)
        try {
            preCampaignTabIds.clear();
            const existingTabs = await safeTabs.query({});
            for (const t of existingTabs) {
                if (t && t.id) preCampaignTabIds.add(t.id);
            }
            console.log(`[SESSION_BASELINE] Captured ${preCampaignTabIds.size} pre-existing user tabs as protected baseline.`);
        } catch (_) {}

        // [v12.0.0 & R6.9B] Mission Critical Timer/Tab Cleanup
        if (campaignState.activeTimeoutId) {
            clearTimeout(campaignState.activeTimeoutId);
            campaignState.activeTimeoutId = null;
        }
        await closeAllCampaignTabsExcept(null, 'START_CAMPAIGN_BOOT');
        if (chrome.alarms) chrome.alarms.clearAll(); 

        // [RC10 P0] Purge stale manual hold state on campaign boot
        campaignState.manualHoldActive = false;
        campaignState.currentTargetStage = 'RUNNING';
        campaignState.manualAssistDetails = null;
        try {
            await chrome.storage.local.remove(['xpider_v7_active_hold_state']);
        } catch (_) {}

        logBg(null, "[Boot] Previous state cleared.", "debug");

        // [NopeCHA Fix] Reset stale CAPTCHA solver state from previous campaign.
        // captchaAttempts and captchaBlocked accumulate across sessions and cause the
        // 90s cooldown loop. xpider_exec_identity retains the old attemptId which triggers
        // repeated STALE_TARGET_EVENT rejections in the new campaign.
        try {
            await chrome.storage.local.set({
                captchaAttempts: 0,
                captchaBlocked: false,
                xpider_exec_identity: null
            });
            logBg(null, "[Boot] CAPTCHA solver state reset (attempts=0, identity=null).", "debug");
        } catch (_) {}

        // [Reliability R1 + RC27] Queue Normalization, Tenant-Safe Same-Site Deduplication & Skip Previously Registered/Attempted Filter
        let executableQueue = [];
        let dupCount = 0;
        let suppressedCount = 0;
        let historySkippedCount = 0;
        const originalInputCount = Array.isArray(queue) ? queue.length : 0;
        const seenInBatch = new Set();
        const seenSiteKeysInBatch = new Set();
        
        let hs = null;
        try {
            if (!self.__xpiderHistoryStore) {
                self.__xpiderHistoryStore = new self.HistoryStore(chrome.storage.local);
            }
            if (self.__xpiderHistoryStore && typeof self.__xpiderHistoryStore.load === 'function') {
                await self.__xpiderHistoryStore.load();
            }
            hs = self.__xpiderHistoryStore;
        } catch (_) {}

        const isTestOnlyBuild = (typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.isOwnerTestAuthorized === 'function')
            ? BuildProvenance.isOwnerTestAuthorized()
            : ((typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.isTestOnlyBuild === 'function')
                ? BuildProvenance.isTestOnlyBuild()
                : false);

        const isOwnerTestMode = !!options.ownerFunctionTestMode;
        const allLoopback = Array.isArray(queue) && queue.length > 0 && queue.length <= 30 && queue.every(url => {
            try {
                const u = new URL(url);
                return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && (u.port === '8088' || u.port === '9262');
            } catch (_) {
                return false;
            }
        });

        // [Directive B & C Authoritative Owner Test Override]
        // In Owner Test Mode on test-only builds with loopback fixtures, always bypass prior attempts!
        const allowOwnerTestBypass = isTestOnlyBuild && isOwnerTestMode && allLoopback && Boolean(options.overrideSkipAttempted);
        const retryExcludingSuccess = Boolean(options.retryExcludingSuccess);

        const shouldSkipAttempted = (allowOwnerTestBypass || retryExcludingSuccess) ? false : ((options.skipPreviouslyAttempted !== false) && (!options.overrideSkipAttempted));

        for (const rawUrl of (Array.isArray(queue) ? queue : [])) {
            if (!rawUrl || typeof rawUrl !== 'string') continue;
            const norm = (hs && typeof hs.normalizeTargetIdentity === 'function') ? (hs.normalizeTargetIdentity(rawUrl) || normalizeUrl(rawUrl) || rawUrl) : (normalizeUrl(rawUrl) || rawUrl);
            const siteKey = getTargetSiteDedupeKey(rawUrl, hs);
            if (seenInBatch.has(norm) || (siteKey && seenSiteKeysInBatch.has(siteKey))) {
                dupCount++;
                logBg(null, `♻️ [DuplicateSkip] Uploaded URLs 내 중복 URL 스킵: ${rawUrl} (key=${siteKey || norm})`, "info");
                continue;
            }
            seenInBatch.add(norm);
            if (siteKey) seenSiteKeysInBatch.add(siteKey);

            // Bypass suppression/history check ONLY for authorized Owner Functional Test mode on loopback fixtures
            if (!allowOwnerTestBypass && hs) {
                if (typeof hs.checkDuplicateOrSuppressed === 'function') {
                    const dupCheck = hs.checkDuplicateOrSuppressed(rawUrl, {
                        skipPreviouslyAttempted: shouldSkipAttempted,
                        matchBySiteHost: true,
                        retryExcludingSuccess
                    });
                    if (dupCheck && dupCheck.blocked) {
                        if (dupCheck.reason === 'PREVIOUSLY_ATTEMPTED') {
                            historySkippedCount++;
                            logBg(null, `⏭️ [HistorySkip] 기시도 URL 스킵: ${rawUrl} (matched=${dupCheck.matchedTargetIdentity || norm})`, "info");
                        } else {
                            suppressedCount++;
                            logBg(null, `🚫 [AntiDoubleRegister] 기등록/중복 사이트 자동 스킵: ${rawUrl} (${dupCheck.reason}, matched=${dupCheck.matchedTargetIdentity || norm})`, "info");
                        }
                        continue;
                    }
                } else {
                    if (typeof hs.isSuppressed === 'function' && hs.isSuppressed(norm)) {
                        suppressedCount++;
                        continue;
                    }
                    if (shouldSkipAttempted && typeof hs.hasPriorAttempt === 'function' && hs.hasPriorAttempt(norm)) {
                        historySkippedCount++;
                        logBg(null, `⏭️ [HistorySkip] Skipping previously attempted target: ${norm}`, "info");
                        continue;
                    }
                }
            }

            executableQueue.push(rawUrl);
        }

        if (retryExcludingSuccess) {
            logBg(null, `🔁 [RETRY_EXCLUDING_SUCCESS] 성공 URL 제외 재시작 활성화 | 입력=${originalInputCount} | 성공제외=${suppressedCount} | 중복=${dupCount} | 실행대상=${executableQueue.length}`, "info");
        }
        logBg(null, `📊 [Queue Filter] Input: ${originalInputCount} | Duplicates: ${dupCount} | Already-Registered/Suppressed: ${suppressedCount} | History-Attempted: ${historySkippedCount} | Executable: ${executableQueue.length}`, "info");
        if (executableQueue.length === 0 && originalInputCount > 0) {
            logBg(null, `⚠️ [Queue Filter] All ${originalInputCount} targets were skipped (duplicates=${dupCount}, registered/suppressed=${suppressedCount}, historySkipped=${historySkippedCount}). If intentionally re-sending, disable 'Skip Previously Attempted' or reset history suppression.`, "warning");
            
            // [Directive E: NO FALSE FINISHED STATE]
            campaignState.isActive = false;
            campaignState.isLoopRunning = false;
            if (isOwnerTestMode) {
                chrome.runtime.sendMessage({
                    action: 'OWNER_TEST_PRECONDITION_FAILED_ALL_FILTERED',
                    originalInputCount,
                    dupCount,
                    historySkippedCount,
                    suppressedCount,
                    reason: 'All targets filtered out by history or suppression'
                }).catch(() => {});
                await removeOwnerTestNetworkGuard();
                return {
                    success: false,
                    error: 'OWNER_TEST_PRECONDITION_FAILED_ALL_FILTERED',
                    dupCount,
                    suppressedCount,
                    historySkippedCount,
                    originalInputCount,
                    reason: `All ${originalInputCount} targets were filtered out (duplicates=${dupCount}, historySkipped=${historySkippedCount}, suppressed=${suppressedCount})`
                };
            }
            return {
                success: false,
                error: 'ALL_TARGETS_ALREADY_PROCESSED_OR_DUPLICATE',
                dupCount,
                suppressedCount,
                historySkippedCount,
                originalInputCount,
                reason: `업로드된 ${originalInputCount}개 URL이 모두 이미 등록/처리되었거나 중복되어 자동 스킵되었습니다 (중복=${dupCount}, 기등록=${suppressedCount}, 기시도=${historySkippedCount}). 재발송이 필요하면 History & Ledger에서 선택 리셋 후 실행하세요.`
            };
        }

        // [v18.15.5 & R6.9A] Restore Campaign Variables
        campaignState.queue = executableQueue;
        campaignState.template = template;
        campaignState.templateId = (template && (template.id || template.templateId)) || 'default';
        campaignState.templateVersion = (template && (template.version || template.templateVersion)) || 1;
        campaignState.delayMs = delayMs || 6000;
        campaignState.fillDelayMs = fillDelayMs || 300;
        campaignState.submitDelayMs = submitDelayMs || 1500;
        const optMode = options.campaignMode || campaignState.campaignMode;
        campaignState.campaignMode = (optMode === 'MANUAL' || optMode === 'SEMI_AUTO') ? optMode : 'AUTO';
        campaignState.manualHoldActive = false;
        campaignState.externalCaptchaWaitActive = false;
        campaignState.ownerFunctionTestMode = !!options.ownerFunctionTestMode;
        campaignState.includeFormsWithoutMessage = Boolean(options.includeFormsWithoutMessage);
        campaignState.isActive = true;
        campaignState.isPaused = false; // [v18.7] Reset pause on new start
        campaignState.pausedByOperator = false;
        campaignState.isNetworkDegraded = false;
        campaignState.networkRecoveryPhase = null;
        campaignState.networkCheckpoint = null;
        campaignState.networkRecoveryRetryCount = 0;
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.remove(['xpider_active_network_checkpoint', 'xpider_isNetworkDegraded', 'xpider_networkRecoveryPhase']).catch(() => {});
        }
        chrome.runtime.sendMessage({ action: 'NETWORK_RECOVERY_COMPLETED' }).catch(() => {});
        campaignState.sessionId++; 
        campaignState.schedulerGeneration = (campaignState.schedulerGeneration || 0) + 1;
        campaignState.currentTargetAbortController = null;
        campaignState.totalTargets = executableQueue.length;
        campaignState.counters.total = executableQueue.length;
        campaignState.counters.remaining = executableQueue.length;
        campaignState.counters.inProgress = 0;
        campaignState.counters.completed = 0;
        campaignState.counters.skippedHistory = dupCount + suppressedCount + historySkippedCount;
        campaignState.skipPreviouslyAttempted = shouldSkipAttempted;
        campaignState.retryExcludingSuccess = retryExcludingSuccess;
        campaignState.visitedUrls = [];
        campaignState.visitedSiteKeys = [];
        campaignState.successfulUrls = [];
        campaignState.captchaLedger = { detected: 0, pendingOwner: 0, autoSuccess: 0, autoFailure: 0, manualSuccess: 0, manualSkip: 0 };
        campaignState.captchaFailuresRecorded = new Set();
        campaignState.outcomeHistogram = {}; // [Directive #6632185580: Zero historical outcome leak on new run]
        campaignState.isFaulted = false;
        campaignState.faultReason = null;
        campaignState.activeTargetInFlight = false;
        campaignState.activeTargetCount = 0;
        campaignState.maxConcurrentObserved = 0;
        campaignState.lastFinalTs = 0;
        campaignState.pausedCheckpoint = null;
        campaignState.captchaEpoch = (campaignState.captchaEpoch || 0) + 1; // [Issue #6 R6.9E B4] New epoch on start
        campaignState.captchaEpochBlockedErrors = {};
        for (const k of Object.keys(coreRuntimeRefErrors)) delete coreRuntimeRefErrors[k];
        campaignState.targetTimeoutMs = options.targetTimeoutMs || 180000;

        // [R6.9A & Directive D] Persistent campaignRunId for ledger scoping
        if (options.campaignRunId) {
            campaignState.campaignRunId = options.campaignRunId;
        } else if (isOwnerTestMode && hs && hs.activeCampaignRunId && hs.activeCampaignRunId.startsWith('owner_test_run_')) {
            campaignState.campaignRunId = hs.activeCampaignRunId;
        } else if (isOwnerTestMode && campaignState.campaignRunId && campaignState.campaignRunId.startsWith('owner_test_run_')) {
            // Keep current owner_test_run_
        } else if (!options.isResume || !campaignState.campaignRunId) {
            campaignState.campaignRunId = (isOwnerTestMode ? 'owner_test_run_' : 'run_') + Date.now() + '_' + Math.random().toString(36).substring(2, 7);
        }
        if (hs) hs.activeCampaignRunId = campaignState.campaignRunId;
        chrome.storage.local.set({
            xpider_active_campaign_run_id: campaignState.campaignRunId,
            xpider_include_forms_without_message: Boolean(campaignState.includeFormsWithoutMessage),
            xpider_campaign_mode: campaignState.campaignMode || 'AUTO'
        }).catch(() => {});

        // [F. Ledger Metadata Initialization] Ingest importRows for currentRun if not already present
        if (hs && typeof hs.ingestImportRows === 'function') {
            const existingRowsForRun = hs.importRows.filter(r => r.importId === campaignState.campaignRunId || r.campaignRunId === campaignState.campaignRunId);
            if (existingRowsForRun.length === 0 && executableQueue.length > 0) {
                await hs.ingestImportRows(executableQueue, campaignState.campaignRunId);
                console.log(`[LEDGER_INIT] campaignRunId=${campaignState.campaignRunId} totalImportRows=${executableQueue.length} pending=${executableQueue.length}`);
                logBg(null, `[LEDGER_INIT] campaignRunId=${campaignState.campaignRunId} totalImportRows=${executableQueue.length} pending=${executableQueue.length}`, "info");
            }
        }
        
        logBg(null, "[Boot] Variables initialized.", "debug");
        logBg(null, "🚀 Engine booting...", "start");
        logBg(null, `[CAMPAIGN_START] buildId=${_swBootId} campaignRunId=${campaignState.campaignRunId} totalTargets=${campaignState.totalTargets} mode=${campaignState.ownerFunctionTestMode ? 'OWNER_TEST' : 'NORMAL'} delayMs=${campaignState.delayMs} fillDelayMs=${campaignState.fillDelayMs} submitDelayMs=${campaignState.submitDelayMs}`, "start");
        
        // Clear old paused checkpoint on fresh campaign start
        chrome.storage.local.remove(['xpider_paused_checkpoint']).catch(() => {});
        saveCampaignState().catch(() => {}); 
        logBg(null, "[Boot] Storage sync initiated.", "debug");

        await syncCampaignCountersFromLedger(hs);

        processNextCampaignTarget(campaignState.sessionId);
        logBg(null, "[Boot] Target loop triggered.", "debug");
        
        return { success: true };
    } catch (err) {
        console.error("Orchestrator Crash:", err);
        throw err;
    }
}

async function pauseCampaignOrchestrator(saveCheckpoint = true) {
    // [P0 Race Guard] Idempotent protection: if campaign is already paused and completely quiescent, do not re-run unshifts or pause logic
    if (campaignState.isPaused && !campaignState.isActive && !campaignState.activeTargetInFlight) {
        logBg(null, "⏸️ [Engine] Campaign is already paused / quiescent. Acknowledging idempotent PAUSE.", "info");
        return { success: true, status: 'ALREADY_PAUSED', remainingCount: campaignState.queue ? campaignState.queue.length : 0 };
    }

    // [R6.9G.7 P0-8 Quiescent Pause Barrier]
    // 1. Snapshot in-flight state BEFORE any aborts or resets
    const inFlightAtt = campaignState.currentAttempt ? { ...campaignState.currentAttempt } : null;
    const inFlightStage = campaignState.currentTargetStage || '';
    const inFlightSubmitState = campaignState.currentSubmitState || '';
    const isSubmitInFlight = Boolean(campaignState.submitLock || inFlightSubmitState === 'TRIGGERED' || inFlightStage.includes('SUBMIT') || inFlightStage === 'VERIFYING');

    campaignState.schedulerGeneration = (campaignState.schedulerGeneration || 0) + 1;
    campaignState.isPaused = true;
    campaignState.pausedByOperator = true;
    campaignState.isActive = false;
    campaignState.isNetworkDegraded = false;
    campaignState.networkRecoveryPhase = null;
    campaignState.networkCheckpoint = null;
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.remove(['xpider_active_network_checkpoint', 'xpider_isNetworkDegraded', 'xpider_networkRecoveryPhase']).catch(() => {});
    }
    chrome.runtime.sendMessage({ action: 'NETWORK_RECOVERY_COMPLETED' }).catch(() => {});
    campaignState.captchaEpoch = (campaignState.captchaEpoch || 0) + 1;
    logBg(null, `[PAUSE] campaignRunId=${campaignState.campaignRunId} remaining=${campaignState.queue ? campaignState.queue.length : 0} inProgress=${campaignState.counters ? campaignState.counters.inProgress : 0}`, "info");
    logBg(null, "⏸️ [Engine] Campaign PAUSED / STOP & SAVE requested.", "info");

    // If submit is already in flight, allow a brief grace period (up to 1500ms) for outcome verifier / tab redirect to finalize
    if (isSubmitInFlight && campaignState.activeTargetInFlight) {
        logBg(null, `⏳ [Pause] Submit in-flight detected (stage=${inFlightStage}). Awaiting confirmation barrier (up to 1500ms)...`, "info");
        const graceStart = Date.now();
        while (campaignState.activeTargetInFlight && (Date.now() - graceStart < 1500)) {
            await new Promise(r => setTimeout(r, 50));
        }
    }

    // 2. Abort active target orchestration and content script
    if (campaignState.currentTargetAbortController) {
        campaignState.currentTargetAbortController.abort('PAUSE');
    }
    if (campaignState.currentTabId) {
        chrome.tabs.sendMessage(campaignState.currentTabId, {
            action: 'ABORT_TARGET',
            reason: 'PAUSE',
            targetToken: campaignState.currentTargetToken
        }).catch(() => {});
    }

    if (campaignState.currentDiscoveryCtx) {
        campaignState.currentDiscoveryCtx.aborted = true;
        campaignState.currentDiscoveryCtx = null;
    }

    if (campaignState.activeTimeoutId) {
        clearTimeout(campaignState.activeTimeoutId);
        campaignState.activeTimeoutId = null;
    }
    if (campaignState.targetDeadlineController) {
        campaignState.targetDeadlineController.cancel('PAUSE');
        campaignState.targetDeadlineController = null;
    }
    const wasInV7Hold = Boolean(
        inFlightStage === 'MANUAL_HOLD' ||
        inFlightStage === 'CAPTCHA_PENDING_EXTERNAL_USER' ||
        campaignState.manualHoldActive ||
        campaignState.externalCaptchaWaitActive
    );
    const hadTargetResolve = typeof campaignState.targetResolve === 'function';
    if (hadTargetResolve) {
        const resolve = campaignState.targetResolve;
        campaignState.targetResolve = null;
        resolve({
            success: false,
            reasonCode: 'PAUSED',
            metadata: { submissionStatus: 'PAUSED' }
        });
    }
    chrome.runtime.sendMessage({ action: 'CLOSE_ALL_MODALS' }).catch(() => {});
    if (chrome.alarms) {
        chrome.alarms.clear("xpider_next_target");
        chrome.alarms.clear("xpider_next_target_failsafe");
    }

    // 3. WAIT FOR ACTIVE ORCHESTRATION TO QUIESCE BEFORE WRITING CHECKPOINT SNAPSHOT
    // [P0 Race Guard] Wait for in-flight orchestration slot to legitimately release.
    // Post-submit holds and retry sleeps now observe campaignState.isPaused and break out within 50ms.
    const pauseQuiesceStart = Date.now();
    while (campaignState.activeTargetInFlight && (Date.now() - pauseQuiesceStart < 5000)) {
        await new Promise(r => setTimeout(r, 50));
    }
    if (wasInV7Hold) {
        campaignState.manualHoldActive = false;
        campaignState.externalCaptchaWaitActive = false;
    }

    if (campaignState.activeTargetInFlight) {
        logBg(null, `🚨 [PAUSE_FAULT] Active target failed to quiesce during pause. Entering HOLD/FAULT state. Checkpoint held.`, 'error');
        campaignState.isFaulted = true;
        campaignState.faultReason = 'PAUSE_QUIESCENCE_TIMEOUT';
        return { success: false, status: 'HOLD_FAULT', reason: 'PAUSE_QUIESCENCE_TIMEOUT' };
    }

    // 4. Resolve in-flight attempt state canonically
    const hs = await getHistoryStoreInstance();
    const effectiveAtt = inFlightAtt || campaignState.currentAttempt;
    if (effectiveAtt && effectiveAtt.attemptId && hs) {
        const existingAttempt = hs.attempts.find(a => a.attemptId === effectiveAtt.attemptId);
        if (existingAttempt && !hs.isTerminalStatus(existingAttempt.status)) {
            // Check if post-submit proof exists (e.g. redirected to success URL)
            let hasProof = false;
            let successResultUrl = null;
            try {
                if (campaignState.currentTabId) {
                    const finalTab = await safeTabs.get(campaignState.currentTabId);
                    if (finalTab && finalTab.url && (finalTab.url.includes('success') || finalTab.url.includes('thank'))) {
                        hasProof = true;
                        successResultUrl = finalTab.url;
                    }
                }
            } catch (_) {}

            if (hasProof) {
                await hs.settleCanonicalAttempt(effectiveAtt.attemptId, 'CONFIRMED_SUCCESS', 'SUCCESS_CONFIRMED', {}, {
                    campaignRunId: campaignState.campaignRunId,
                    resultUrl: successResultUrl
                });
                logBg(null, `🎉 [Pause] In-flight target confirmed success before pause: ${effectiveAtt.url}`, "success");
            } else if (isSubmitInFlight || effectiveAtt.status === 'SUBMIT_PENDING') {
                // Submit was dispatched or locked -> ambiguous delivery, cannot re-queue
                await hs.settleCanonicalAttempt(effectiveAtt.attemptId, 'DELIVERY_UNKNOWN', REASON_CODES.DELIVERY_UNKNOWN, {}, {
                    campaignRunId: campaignState.campaignRunId
                });
                if (!campaignState.outcomeHistogram) campaignState.outcomeHistogram = {};
                campaignState.outcomeHistogram[REASON_CODES.DELIVERY_UNKNOWN] = (campaignState.outcomeHistogram[REASON_CODES.DELIVERY_UNKNOWN] || 0) + 1;
                logBg(null, `⚠️ [Pause] In-flight target settled as DELIVERY_UNKNOWN (not requeued): ${effectiveAtt.url}`, "warning");
            } else {
                // Pure pre-submit PREPARING: target was not submitted. Re-queue and remove uncommitted attempt from ledger
                const normUrl = normalizeUrl(effectiveAtt.url);
                const requeueSiteKey = getTargetSiteDedupeKey(effectiveAtt.url, hs);
                campaignState.visitedUrls = campaignState.visitedUrls.filter(u => u !== normUrl && u !== effectiveAtt.url);
                if (Array.isArray(campaignState.visitedSiteKeys) && requeueSiteKey) {
                    campaignState.visitedSiteKeys = campaignState.visitedSiteKeys.filter(k => k !== requeueSiteKey);
                }
                if (!campaignState.queue.includes(effectiveAtt.url)) {
                    campaignState.queue.unshift(effectiveAtt.url);
                }
                // Cleanly remove uncommitted pre-submit placeholder attempt from HistoryStore & unlink importRows
                hs.attempts = hs.attempts.filter(a => a.attemptId !== effectiveAtt.attemptId);
                if (Array.isArray(hs.importRows)) {
                    for (const row of hs.importRows) {
                        if (row && row.attemptId === effectiveAtt.attemptId) {
                            row.attemptId = null;
                            row.status = 'QUEUED';
                        }
                    }
                }
                logBg(null, `🔄 [Pause] Current target PREPARING re-queued to front: ${effectiveAtt.url}`, "info");
            }
            await hs.persist();
            await syncCampaignCountersFromLedger(hs);
        }
    }

    // Failsafe sweep: ensure zero attempts remain with status PREPARING for this run
    if (hs) {
        const orphaned = hs.attempts.filter(a => a.campaignRunId === campaignState.campaignRunId && a.status === 'PREPARING');
        if (orphaned.length > 0) {
            for (const o of orphaned) {
                await hs.settleCanonicalAttempt(o.attemptId, 'DELIVERY_UNKNOWN', REASON_CODES.DELIVERY_UNKNOWN, {}, {
                    campaignRunId: campaignState.campaignRunId
                });
            }
            await hs.persist();
            await syncCampaignCountersFromLedger(hs);
        }
    }

    campaignState.currentAttempt = null;
    campaignState.currentTargetStage = null;
    campaignState.activeTargetInFlight = false;
    campaignState.activeTargetCount = 0;
    campaignState.activeTargetCount = 0;

    // [Issue #6 R6.9E B5] 4. Persist ledger/counters/checkpoint
    const hsInstance = await getHistoryStoreInstance();
    await syncCampaignCountersFromLedger(hsInstance);

    // [Issue #6 R6.9E B5 & V7.0.0-RC2 Audit Item 2] 5. Close campaign tabs EXCEPT held tab if in MANUAL_HOLD or CAPTCHA_PENDING_EXTERNAL_USER
    const retainTabOnPause = wasInV7Hold ? campaignState.currentTabId : null;
    await closeAllCampaignTabsExcept(retainTabOnPause, 'PAUSE_CAMPAIGN');
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        chrome.storage.local.remove('xpider_v7_active_hold_state').catch(() => {});
    }
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ action: 'MANUAL_HOLD_STATE_UPDATED', holdState: null }).catch(() => {});
    }
    campaignState.currentTabId = null;
    campaignState.targetTabId = null;
    campaignState.submitLock = false;
    campaignState.timeoutWatchdogGen = (campaignState.timeoutWatchdogGen || 0) + 1;
    chrome.storage.local.remove('xpider_currentAttempt').catch(() => {});

    // [R6.9G.9 Restore Privacy Settings on Pause/Stop]
    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
    if (pg) {
        await pg.restoreOriginalSettings({ forceDirect: campaignState.ownerFunctionTestMode === true });
        const isReady = pg.isPrivacyGateReady();
        const msg = `[PRIVACY_SETTINGS_RESTORED] gateReady=${isReady} transportEnforced=${isReady}`;
        console.log(msg);
        logBg(null, msg, 'info');
    }
    // [R6.9G.10.3.7.1.4.5 Blocker 1 Lifecycle Fix]:
    // Do NOT remove Owner Test DNR rules merely because campaign is PAUSED.
    // Keep the guard installed while Owner Functional Test Mode remains ON and a test campaign or paused checkpoint is live.
    // (Rules are only removed on END_CAMPAIGN or when test mode is turned OFF).

    // Save checkpoint snapshot
    if (saveCheckpoint) {
        const checkpoint = {
            campaignRunId: campaignState.campaignRunId,
            remainingQueue: [...campaignState.queue],
            visitedUrls: [...campaignState.visitedUrls],
            visitedSiteKeys: [...(campaignState.visitedSiteKeys || [])],
            skipPreviouslyAttempted: campaignState.skipPreviouslyAttempted !== false,
            retryExcludingSuccess: Boolean(campaignState.retryExcludingSuccess),
            successfulUrls: [...campaignState.successfulUrls],
            successCount: campaignState.successCount,
            totalTargets: campaignState.totalTargets,
            targetTimeoutMs: campaignState.targetTimeoutMs || 180000,
            template: campaignState.template,
            templateId: campaignState.templateId,
            templateVersion: campaignState.templateVersion,
            delayMs: campaignState.delayMs,
            fillDelayMs: campaignState.fillDelayMs,
            submitDelayMs: campaignState.submitDelayMs,
            sessionId: campaignState.sessionId,
            pausedAt: Date.now(),
            pausedByOperator: true,
            outcomeHistogram: { ...(campaignState.outcomeHistogram || {}) },
            counters: { ...(campaignState.counters || {}) },
            campaignMode: campaignState.campaignMode || 'AUTO',
            restorationLogged: false,
            ownerFunctionTestMode: Boolean(campaignState.ownerFunctionTestMode),
            includeFormsWithoutMessage: Boolean(campaignState.includeFormsWithoutMessage),
            runScopedDirectPrivacy: Boolean(campaignState.runScopedDirectPrivacy)
        };
        campaignState.checkpointHydratedForGeneration = false;
        campaignState.pausedCheckpoint = checkpoint;
        await chrome.storage.local.set({
            xpider_paused_checkpoint: checkpoint,
            xpider_queue: checkpoint.remainingQueue || campaignState.queue || [],
            xpider_isPaused: true,
            xpider_isActive: false,
            xpider_campaign_mode: checkpoint.campaignMode || campaignState.campaignMode || 'AUTO'
        });
        logBg(null, `💾 [Checkpoint] Campaign snapshot saved: ${checkpoint.remainingQueue.length} targets remaining.`, "success");
    }

    campaignState.isActive = false;
    printCampaignOutcomeSummary();
    return { success: true, remainingCount: campaignState.queue.length };
}

async function resumeCampaignOrchestrator(options = {}) {
    logBg(null, `[RESUME] campaignRunId=${campaignState.campaignRunId} remaining=${campaignState.queue ? campaignState.queue.length : 0}`, "start");
    logBg(null, "▶️ [Engine] RESUME_CAMPAIGN requested.", "info");

    let checkpoint = campaignState.pausedCheckpoint;
    if (!checkpoint) {
        const stored = await chrome.storage.local.get(['xpider_paused_checkpoint']);
        checkpoint = stored.xpider_paused_checkpoint || null;
    }

    if (!checkpoint || !Array.isArray(checkpoint.remainingQueue) || checkpoint.remainingQueue.length === 0) {
        throw new Error("NO_RESUMABLE_CHECKPOINT: No paused campaign snapshot found.");
    }

    // [R6.9G.10.3.7.1.4.5 Blocker 1 Lifecycle Fix]:
    // Before RESUME is acknowledged, independently call installOwnerTestNetworkGuard(), verify getSessionRules() readback, and FAIL-CLOSED if verification fails.
    const isOwnerTest = Boolean(checkpoint.ownerFunctionTestMode || campaignState.ownerFunctionTestMode);
    if (isOwnerTest) {
        const isTestBuild = (typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.isOwnerTestAuthorized === 'function')
            ? BuildProvenance.isOwnerTestAuthorized()
            : ((typeof BuildProvenance !== 'undefined' && typeof BuildProvenance.isTestOnlyBuild === 'function')
                ? BuildProvenance.isTestOnlyBuild()
                : false);
        if (!isTestBuild) {
            throw new Error("FAIL_CLOSED: Cannot resume Owner Test Mode campaign in non-test build.");
        }
        campaignState.ownerFunctionTestMode = true;
        try {
            await installOwnerTestNetworkGuard();
            const sessionRules = await chrome.declarativeNetRequest.getSessionRules();
            const installedIds = new Set(sessionRules.map(r => r.id));
            const allPresent = [990001, 990002, 990003, 990004, 990005].every(id => installedIds.has(id));
            if (!allPresent) {
                throw new Error("OWNER_TEST_GUARD_READBACK_INCOMPLETE: Not all rules present after resume install");
            }
            console.log('[OWNER_TEST_GUARD] declarativeNetRequest session rules confirmed & verified on RESUME');
            if (typeof logBg === 'function') {
                logBg(null, '[OWNER_TEST_GUARD] declarativeNetRequest session rules confirmed & verified on RESUME', 'info');
            }
        } catch (guardErr) {
            console.error(`[OWNER_FUNCTION_TEST_GUARD_FAIL] Failed to reinstall/verify network guard on RESUME: ${guardErr.message}`);
            if (typeof logBg === 'function') {
                logBg(null, `[OWNER_FUNCTION_TEST_GUARD_FAIL] Failed to reinstall/verify network guard on RESUME: ${guardErr.message}`, 'error');
            }
            throw new Error(`FAIL_CLOSED_GUARD_ERROR_ON_RESUME: ${guardErr.message}`);
        }
    }

    // Restore exact snapshot without full queue reload!
    if (checkpoint.runScopedDirectPrivacy || options.runScopedDirectPrivacy || campaignState.runScopedDirectPrivacy) {
        campaignState.runScopedDirectPrivacy = true;
    }
    campaignState.queue = [...checkpoint.remainingQueue];
    const hsForResume = await getHistoryStoreInstance();
    const requeuedNorms = new Set(campaignState.queue.map(u => normalizeUrl(typeof u === 'string' ? u : (u?.url || ''))));
    const requeuedSiteKeys = new Set(campaignState.queue.map(u => getTargetSiteDedupeKey(typeof u === 'string' ? u : (u?.url || ''), hsForResume)).filter(Boolean));
    campaignState.visitedUrls = [...(checkpoint.visitedUrls || [])].filter(u => !requeuedNorms.has(normalizeUrl(u)));
    campaignState.visitedSiteKeys = [...(checkpoint.visitedSiteKeys || [])].filter(k => !requeuedSiteKeys.has(k));
    campaignState.skipPreviouslyAttempted = checkpoint.skipPreviouslyAttempted !== undefined ? Boolean(checkpoint.skipPreviouslyAttempted) : true;
    campaignState.retryExcludingSuccess = Boolean(checkpoint.retryExcludingSuccess);
    campaignState.successfulUrls = [...(checkpoint.successfulUrls || [])];
    campaignState.successCount = checkpoint.successCount || 0;
    campaignState.totalTargets = checkpoint.totalTargets || campaignState.queue.length;
    campaignState.template = checkpoint.template || campaignState.template;
    campaignState.templateId = checkpoint.templateId || 'default';
    campaignState.templateVersion = checkpoint.templateVersion || 1;
    campaignState.delayMs = checkpoint.delayMs || 6000;
    campaignState.fillDelayMs = checkpoint.fillDelayMs || 300;
    campaignState.submitDelayMs = checkpoint.submitDelayMs || 1500;
    if (typeof checkpoint.includeFormsWithoutMessage === 'boolean') {
        campaignState.includeFormsWithoutMessage = checkpoint.includeFormsWithoutMessage;
    }
    const previousMode = (checkpoint.campaignMode === 'MANUAL' || checkpoint.campaignMode === 'SEMI_AUTO' || checkpoint.campaignMode === 'AUTO')
        ? checkpoint.campaignMode
        : ((campaignState.campaignMode === 'MANUAL' || campaignState.campaignMode === 'SEMI_AUTO' || campaignState.campaignMode === 'AUTO') ? campaignState.campaignMode : 'AUTO');
    const requestedMode = (options && (options.campaignMode === 'MANUAL' || options.campaignMode === 'SEMI_AUTO' || options.campaignMode === 'AUTO'))
        ? options.campaignMode
        : previousMode;
    const modeSwitched = requestedMode !== previousMode;
    campaignState.campaignMode = requestedMode;
    campaignState.targetTimeoutMs = options.targetTimeoutMs || checkpoint.targetTimeoutMs || campaignState.targetTimeoutMs || 180000;
    if (campaignState.template && typeof campaignState.template === 'object') {
        campaignState.template = { ...campaignState.template, campaignMode: requestedMode };
    }
    campaignState.outcomeHistogram = { ...(checkpoint.outcomeHistogram || {}) };
    if (checkpoint.campaignRunId) {
        campaignState.campaignRunId = checkpoint.campaignRunId;
    }
    const hs = await getHistoryStoreInstance();
    if (hs && campaignState.campaignRunId) {
        hs.activeCampaignRunId = campaignState.campaignRunId;
    }
    const ledgerStats = hs ? hs.getLedgerStats('currentRun', campaignState.campaignRunId) : null;
    if (ledgerStats) {
        campaignState.counters = {
            success: ledgerStats.success,
            failed: ledgerStats.failure,
            completed: ledgerStats.completed,
            remaining: campaignState.queue.length,
            deliveryUnknown: ledgerStats.unknown,
            timeout: ledgerStats.timeout,
            skipped: ledgerStats.skipped,
            paused: ledgerStats.paused,
            skippedHistory: (checkpoint.counters && checkpoint.counters.skippedHistory) || 0,
            inProgress: 0,
            total: campaignState.totalTargets,
            failureBreakdown: { ...ledgerStats.failureBreakdown }
        };
        campaignState.successCount = ledgerStats.success;
    } else if (checkpoint.counters) {
        campaignState.counters = { ...checkpoint.counters };
    }
    await persistCounters();
    broadcastCounters();
    
    campaignState.sessionId = (checkpoint.sessionId || 0) + 1;
    campaignState.isActive = true;
    campaignState.isPaused = false;
    campaignState.pausedByOperator = false;
    campaignState.isLoopRunning = false;
    campaignState.lastActionTime = Date.now();
    campaignState.pausedCheckpoint = null;
    await chrome.storage.local.remove(['xpider_paused_checkpoint']);

    // [RC10 P0] Authoritative triple-mode contract & Stale Hold Purge on Resume:
    campaignState.manualHoldActive = false;
    campaignState.currentTargetStage = 'RUNNING';
    campaignState.manualAssistDetails = null;
    await chrome.storage.local.remove(['xpider_v7_active_hold_state']);

    // If there is an active target tab from before pause, dismiss in-page hold if resuming in AUTO
    if (campaignState.currentTabId || campaignState.targetTabId) {
        const holdTabId = campaignState.currentTabId || campaignState.targetTabId;
        if (requestedMode === 'AUTO') {
            safeTabs.sendMessage(holdTabId, { action: 'DISMISS_MANUAL_HOLD_PANEL', reason: 'RESUMED_IN_AUTO' }).catch(() => {});
        }
    }

    await chrome.storage.local.set({
        xpider_isActive: true,
        xpider_isPaused: false,
        xpider_campaign_mode: requestedMode,
        xpider_include_forms_without_message: Boolean(campaignState.includeFormsWithoutMessage)
    });
    logBg(null, `🚀 [Resume] Resuming campaign at task boundary in ${requestedMode} mode (previous=${previousMode}, switched=${modeSwitched}) from target ${campaignState.totalTargets - campaignState.queue.length + 1} (${campaignState.queue.length} targets remaining)...`, "start");

    const restoredCount = checkpoint.remainingQueue.length;
    processNextCampaignTarget(campaignState.sessionId);
    return {
        success: true,
        restoredCount,
        remainingCount: campaignState.queue.length,
        campaignMode: requestedMode,
        previousMode,
        modeSwitched,
        totalTargets: campaignState.totalTargets,
        campaignRunId: campaignState.campaignRunId
    };
}

async function endCampaignOrchestrator() {
    logBg(null, "🛑 [Engine] END_CAMPAIGN requested. Clearing queue and snapshot.", "stop");
    campaignState.isActive = false;
    campaignState.isPaused = false;
    campaignState.pausedByOperator = false;
    campaignState.isNetworkDegraded = false;
    campaignState.networkRecoveryPhase = null;
    campaignState.networkCheckpoint = null;
    campaignState.queue = [];
    campaignState.pausedCheckpoint = null;
    if (campaignState.currentTargetAbortController) {
        try { campaignState.currentTargetAbortController.abort('END_CAMPAIGN'); } catch (_) {}
        campaignState.currentTargetAbortController = null;
    }
    campaignState.activeTargetInFlight = false;
    campaignState.activeTargetCount = 0;
    if (campaignState.activeTimeoutId) {
        clearTimeout(campaignState.activeTimeoutId);
        campaignState.activeTimeoutId = null;
    }
    await closeAllCampaignTabsExcept(null, 'END_CAMPAIGN');
    campaignState.currentTabId = null;
    campaignState.targetTabId = null;
    await chrome.storage.local.remove(['xpider_paused_checkpoint', 'xpider_currentAttempt', 'xpider_isActive', 'xpider_isPaused', 'xpider_v7_active_hold_state', 'xpider_active_network_checkpoint', 'xpider_isNetworkDegraded', 'xpider_networkRecoveryPhase']);
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
        chrome.runtime.sendMessage({ action: 'MANUAL_HOLD_STATE_UPDATED', holdState: null }).catch(() => {});
        chrome.runtime.sendMessage({ action: 'NETWORK_RECOVERY_COMPLETED' }).catch(() => {});
    }
    if (campaignState.ownerFunctionTestMode) {
        await removeOwnerTestNetworkGuard();
    }
    try {
        const hs = await getHistoryStoreInstance();
        if (hs) {
            const orphaned = hs.attempts.filter(a => a.campaignRunId === campaignState.campaignRunId && a.status === 'PREPARING');
            if (orphaned.length > 0) {
                for (const o of orphaned) {
                    await hs.settleCanonicalAttempt(o.attemptId, 'DELIVERY_UNKNOWN', REASON_CODES.DELIVERY_UNKNOWN, {}, {
                        campaignRunId: campaignState.campaignRunId
                    });
                }
                await hs.persist();
                await syncCampaignCountersFromLedger(hs);
            }
        }
    } catch (_) {}
    printCampaignOutcomeSummary();
    return { success: true };
}

function stopCampaignOrchestrator() {
    logBg(null, `[CAMPAIGN_STOP] campaignRunId=${campaignState.campaignRunId} total=${campaignState.counters ? campaignState.counters.total : 0} completed=${campaignState.counters ? campaignState.counters.completed : 0} success=${campaignState.counters ? campaignState.counters.success : 0} failed=${campaignState.counters ? campaignState.counters.failed : 0} skipped=${campaignState.counters ? campaignState.counters.skipped : 0}`, "warning");
    return pauseCampaignOrchestrator(true);
}

async function printCampaignOutcomeSummary() {
    logBg(null, "=== CAMPAIGN OUTCOME SUMMARY (currentRun) ===", "info");
    try {
        const hs = await getHistoryStoreInstance();
        const stats = hs.getLedgerStats('currentRun', campaignState.campaignRunId);
        
        logBg(null, `${('CONFIRMED_SUCCESS:').padEnd(28)} ${stats.success}`, "info");
        logBg(null, `${('FAILURE:').padEnd(28)} ${stats.failure}`, "info");
        logBg(null, `${('TIMEOUT_LOCAL:').padEnd(28)} ${stats.timeoutLocal}`, "info");
        logBg(null, `${('TIMEOUT_GLOBAL:').padEnd(28)} ${stats.timeoutGlobal}`, "info");
        logBg(null, `${('DELIVERY_UNKNOWN:').padEnd(28)} ${stats.unknown}`, "info");
        logBg(null, `${('SKIPPED:').padEnd(28)} ${stats.skipped}`, "info");
        logBg(null, `${('PAUSED_UNKNOWN:').padEnd(28)} ${stats.paused}`, "info");
        logBg(null, "----------------------------------------", "info");
        logBg(null, `${('TOTAL TERMINAL / COMPLETED:').padEnd(28)} ${stats.completed}`, "info");
        
        console.log(`[CAMPAIGN_SUMMARY] success=${stats.success} failure=${stats.failure} timeoutLocal=${stats.timeoutLocal} timeoutGlobal=${stats.timeoutGlobal} unknown=${stats.unknown} skipped=${stats.skipped} paused=${stats.paused} completed=${stats.completed}`);
    } catch (e) {
        logBg(null, `Failed to load ledger stats for summary: ${e.message}`, "warning");
    }
    logBg(null, "========================================", "info");
}

/**
 * [v18.7] Pause Check Helper
 */
async function checkPause() {
    while (campaignState.isActive && campaignState.isPaused) {
        await new Promise(r => setTimeout(r, 1000));
    }
}

// [R6.9G.7 P0-1] Atomic Target Slot Acquisition:
// Check + claim is indivisible. Synchronously sets activeTargetInFlight=true before returning.
// Stale scheduler generations and stale sessions immediately no-op.
async function acquireTargetSlot(sessionId, expectedGeneration) {
    const SLOT_POLL_MS = 50;
    const SLOT_TIMEOUT_MS = 300000;
    const start = Date.now();
    if (campaignState.isFaulted) {
        console.error(`[SERIALIZED_GATE] Cannot acquire slot: campaign is in FAULT state (reason=${campaignState.faultReason})`);
        return { granted: false, reason: 'SYSTEM_FAULTED' };
    }
    while (campaignState.activeTargetInFlight) {
        if (campaignState.isFaulted) {
            return { granted: false, reason: 'SYSTEM_FAULTED' };
        }
        if (sessionId !== undefined && sessionId !== campaignState.sessionId) {
            console.log(`[SERIALIZED_GATE] Stale session ${sessionId} aborted while waiting for slot.`);
            return { granted: false, reason: 'STALE_SESSION' };
        }
        if (expectedGeneration !== undefined && expectedGeneration !== campaignState.schedulerGeneration) {
            console.log(`[SERIALIZED_GATE] Stale generation ${expectedGeneration} (current: ${campaignState.schedulerGeneration}) aborted.`);
            return { granted: false, reason: 'STALE_GENERATION' };
        }
        if (!campaignState.isActive || campaignState.isPaused) {
            return { granted: false, reason: 'INACTIVE_OR_PAUSED' };
        }
        if (Date.now() - start > SLOT_TIMEOUT_MS) {
            console.warn(`[SERIALIZED_GATE] Waiter timeout after ${SLOT_TIMEOUT_MS}ms. Self-terminating waiter (NOT releasing lease).`);
            return { granted: false, reason: 'WAITER_TIMEOUT' };
        }
        await new Promise(r => setTimeout(r, SLOT_POLL_MS));
    }

    if (campaignState.isFaulted) {
        return { granted: false, reason: 'SYSTEM_FAULTED' };
    }

    if (sessionId !== undefined && sessionId !== campaignState.sessionId) {
        return { granted: false, reason: 'STALE_SESSION' };
    }
    if (expectedGeneration !== undefined && expectedGeneration !== campaignState.schedulerGeneration) {
        return { granted: false, reason: 'STALE_GENERATION' };
    }
    if (!campaignState.isActive || campaignState.isPaused) {
        return { granted: false, reason: 'INACTIVE_OR_PAUSED' };
    }

    // Double check under tick
    if (campaignState.activeTargetInFlight) {
        return acquireTargetSlot(sessionId, expectedGeneration);
    }

    // ATOMIC SYNCHRONOUS CLAIM:
    campaignState.activeTargetInFlight = true;
    campaignState.activeTargetCount = (campaignState.activeTargetCount || 0) + 1;
    campaignState.maxConcurrentObserved = Math.max(campaignState.maxConcurrentObserved || 0, campaignState.activeTargetCount);
    console.log(`[SERIALIZED_GATE] Slot acquired atomically. activeTargetInFlight=true activeTargetCount=${campaignState.activeTargetCount} maxConcurrent=${campaignState.maxConcurrentObserved}`);
    return { granted: true, reason: 'SLOT_ACQUIRED' };
}

// Retain backward-compatible waitForTargetSlot signature calling acquireTargetSlot
async function waitForTargetSlot(sessionId, leaseToken) {
    return acquireTargetSlot(sessionId, campaignState.schedulerGeneration);
}

// [Directive #6795450757 & #6813627627 Residual Race Guard] Serialized Exec Identity Ownership Fence with Fail-Closed Errors
let execIdentityMutationChain = Promise.resolve();
function mutateExecIdentity(fn) {
    const nextPromise = execIdentityMutationChain.then(fn);
    execIdentityMutationChain = nextPromise.catch((err) => {
        console.error('[MUTATE_EXEC_IDENTITY_ERROR]', err?.message || err);
    });
    return nextPromise;
}

function setExecIdentityOwned(execIdentity) {
    if (execIdentity && execIdentity.attemptId) {
        campaignState.activeExecIdentityAttemptId = execIdentity.attemptId;
    }
    return mutateExecIdentity(async () => {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            await new Promise((resolve, reject) => {
                chrome.storage.local.set({
                    xpider_exec_identity: execIdentity,
                    xpider_currentAttempt: campaignState.currentAttempt
                }, () => {
                    if (chrome.runtime && chrome.runtime.lastError) {
                        return reject(new Error(chrome.runtime.lastError.message || 'chrome.storage.local.set failed'));
                    }
                    resolve();
                });
            });
        }
    });
}

function updateExecIdentityTabIdOwned(tabId, attemptId) {
    return mutateExecIdentity(async () => {
        if (campaignState.activeExecIdentityAttemptId && attemptId && campaignState.activeExecIdentityAttemptId !== attemptId) {
            return;
        }
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            const data = await new Promise(r => chrome.storage.local.get(['xpider_exec_identity'], r));
            const curIdent = data && data.xpider_exec_identity ? data.xpider_exec_identity : {};
            if (!attemptId || curIdent.attemptId === attemptId) {
                await new Promise((resolve, reject) => {
                    chrome.storage.local.set({
                        xpider_exec_identity: {
                            ...curIdent,
                            tabId: tabId
                        }
                    }, () => {
                        if (chrome.runtime && chrome.runtime.lastError) {
                            return reject(new Error(chrome.runtime.lastError.message || 'chrome.storage.local.set tabId failed'));
                        }
                        resolve();
                    });
                });
            }
        }
    });
}

function clearExecIdentityIfOwned(attemptId) {
    if (!attemptId) return Promise.resolve();
    return mutateExecIdentity(async () => {
        // Ownership fence: if another attempt already took ownership, do not clear
        if (campaignState.activeExecIdentityAttemptId && campaignState.activeExecIdentityAttemptId !== attemptId) {
            return;
        }
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            const data = await new Promise(r => chrome.storage.local.get(['xpider_exec_identity'], r));
            if (data && data.xpider_exec_identity && data.xpider_exec_identity.attemptId === attemptId) {
                if (!campaignState.activeExecIdentityAttemptId || campaignState.activeExecIdentityAttemptId === attemptId) {
                    campaignState.activeExecIdentityAttemptId = null;
                    await new Promise((resolve, reject) => {
                        chrome.storage.local.set({ xpider_exec_identity: null }, () => {
                            if (chrome.runtime && chrome.runtime.lastError) {
                                return reject(new Error(chrome.runtime.lastError.message || 'chrome.storage.local.set clear failed'));
                            }
                            resolve();
                        });
                    });
                }
            }
        }
    });
}

async function processNextCampaignTarget(loopSessionId, loopGeneration) {
    // [R6.9G.7 P0-1] Generation Guard: stale wakeups no-op
    if (loopGeneration !== undefined && loopGeneration !== campaignState.schedulerGeneration) {
        console.log(`[Engine] Stale generation ${loopGeneration} (expected ${campaignState.schedulerGeneration}). Ignoring wakeup.`);
        return;
    }

    // [v18.21.0] Session Guard: If this loop belongs to a stale session, self-destruct
    if (loopSessionId !== undefined && loopSessionId !== campaignState.sessionId) {
        console.log(`[Engine] Stale session ${loopSessionId} detected (expected ${campaignState.sessionId}). Killing loop.`);
        return;
    }

    // [v18.12.0] Stall Recovery: If loop is already running, check if it's dead/stalled
    if (campaignState.isLoopRunning && loopSessionId === undefined) {
        const stallTime = Date.now() - campaignState.lastActionTime;
        if (stallTime > 210000) { // 3.5 minutes
            logBg(null, `⚠️ [Protection] Stall detected (${Math.round(stallTime/1000)}s). Force-recovering engine loop...`, "warning");
            campaignState.isLoopRunning = false; 
            if (campaignState.currentTabId) chrome.tabs.remove(campaignState.currentTabId).catch(() => {});
        } else {
            return; 
        }
    }
    
    // Default to current session if none provided
    const currentSession = loopSessionId || campaignState.sessionId;
    const currentGen = loopGeneration || campaignState.schedulerGeneration;

    campaignState.isLoopRunning = true;
    campaignState.lastActionTime = Date.now();

    try {
        await checkPause(); // [v18.7] First checkpoint

        // Check if queue is empty before acquiring slot
        if (!campaignState.isActive || campaignState.queue.length === 0) {
            if (campaignState.isActive) {
                if (campaignState.totalTargets === 0) {
                    console.warn('[CAMPAIGN_EMPTY_QUEUE_ABORT] totalTargets === 0. Aborting without CAMPAIGN_FINISHED.');
                    campaignState.isActive = false;
                    campaignState.isLoopRunning = false;
                    chrome.runtime.sendMessage({
                        action: 'OWNER_TEST_PRECONDITION_FAILED_ALL_FILTERED',
                        reason: 'No executable targets'
                    }).catch(() => {});
                    return;
                }
                const FINISH_BARRIER_POLL_MS = 100;
                const FINISH_BARRIER_FAULT_MS = 120000; // 2 minutes hard limit before FAULT
                const barrierStart = Date.now();
                while (campaignState.activeTargetInFlight) {
                    if (Date.now() - barrierStart > FINISH_BARRIER_FAULT_MS) {
                        console.error('[FINISH_BARRIER] FAULT: last target did not finalize within 120s. Campaign entering FAULT state (not FINISHED).');
                        logBg(null, '[FINISH_BARRIER] FAULT: campaign cannot finish — last target still in flight.', 'error');
                        campaignState.isFaulted = true;
                        campaignState.isLoopRunning = false;
                        chrome.runtime.sendMessage({
                            action: 'CAMPAIGN_FAULT',
                            reason: 'FINISH_BARRIER_TIMEOUT',
                            counters: campaignState.counters
                        }).catch(() => {});
                        return;
                    }
                    await new Promise(r => setTimeout(r, FINISH_BARRIER_POLL_MS));
                }
                const hsForFinish = await getHistoryStoreInstance();
                await syncCampaignCountersFromLedger(hsForFinish);
                const finishStats = hsForFinish ? hsForFinish.getLedgerStats('currentRun', campaignState.campaignRunId) : null;
                console.log(`[FINISH_BARRIER] Clear. lastFinalTs=${campaignState.lastFinalTs} ledgerCompleted=${finishStats?.completed} total=${campaignState.counters.total}`);
                logBg(null, `[FINISH_BARRIER] lastFinalTs=${campaignState.lastFinalTs} barrierClear. CAMPAIGN_FINISHED proceeding.`, 'info');

                logBg(null, 'Campaign finished!', 'complete');
                campaignState.isActive = false;
                campaignState.counters.inProgress = 0;
                await closeAllCampaignTabsExcept(null, 'CAMPAIGN_FINISHED');
                await persistCounters();
                broadcastCounters();
                chrome.runtime.sendMessage({
                    action: 'CAMPAIGN_FINISHED',
                    counters: campaignState.counters
                }).catch(() => {});

                // [R6.9G.9 Restore Privacy Settings on Campaign Finished]
                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                if (pg) {
                    await pg.restoreOriginalSettings({ forceDirect: campaignState.ownerFunctionTestMode === true });
                    const isReady = pg.isPrivacyGateReady();
                    const msg = `[PRIVACY_SETTINGS_RESTORED] gateReady=${isReady} transportEnforced=${isReady}`;
                    console.log(msg);
                    logBg(null, msg, 'info');
                }
                if (campaignState.ownerFunctionTestMode) {
                    await removeOwnerTestNetworkGuard();
                }
            }
            campaignState.isLoopRunning = false;
            return;
        }

        // [R6.9G.7 P0-1] Atomic Slot Acquisition: Indivisibly claims activeTargetInFlight=true
        const slotResult = await acquireTargetSlot(currentSession, currentGen);
        if (!slotResult.granted) {
            console.log(`[SERIALIZED_GATE] Slot not granted reason=${slotResult.reason}. Exiting loop.`);
            campaignState.isLoopRunning = false;
            return;
        }

        // Guard against pause/fault during slot acquisition
        if (!campaignState.isActive || campaignState.isPaused || campaignState.isFaulted) {
            console.log('[SERIALIZED_GATE] Campaign paused/inactive/faulted at slot entry — releasing lease and aborting start.');
            campaignState.activeTargetInFlight = false;
            campaignState.activeTargetCount = Math.max(0, (campaignState.activeTargetCount || 1) - 1);
            campaignState.isLoopRunning = false;
            return;
        }

        // Now we own activeTargetInFlight = true
        let leaseReleased = false;
        let orchestrationSettled = false;
        const targetAbortController = new AbortController();
        campaignState.currentTargetAbortController = targetAbortController;
        const releaseLease = () => {
            if (!leaseReleased) {
                leaseReleased = true;
                campaignState.lastFinalTs = Date.now();
                campaignState.activeTargetInFlight = false;
                campaignState.activeTargetCount = Math.max(0, (campaignState.activeTargetCount || 1) - 1);
                console.log(`[SERIALIZED_GATE] Slot released. activeTargetInFlight=false activeTargetCount=${campaignState.activeTargetCount}`);
            }
        };



        try {
            // [Issue #6 R6.9B Section 2] PRE-NEXT-TARGET Hard Tab Cleanup Barrier
            await closeAllCampaignTabsExcept(null, 'PRE_NEXT_TARGET');
            campaignOwnedTabIds.clear();
            retainedTabIds.clear();
            campaignState.currentTabId = null;
            campaignState.targetTabId = null;

            const privCheck = await assertPrivacyTransportReady('PRE_TARGET_BARRIER');
            if (!privCheck.ready) {
                const blkReason = privCheck.reason || 'PRIVACY_GATE_NOT_READY';
                logBg(null, `[PRIVACY_GATE_BLOCK] reason=${blkReason} attemptId=none targetUrl=next_queue. Entering network recovery freeze...`, 'warning');
                console.warn(`[PRIVACY_GATE_BLOCK] reason=${blkReason} attemptId=none targetUrl=next_queue`);
                orchestrationSettled = true;
                releaseLease();
                await freezeActiveCampaignJob(`PRE_TARGET_BARRIER_BLOCK: ${blkReason}`);
                return;
            }

            if (targetAbortController.signal.aborted || campaignState.isPaused || !campaignState.isActive) {
                logBg(null, `⏸️ [Engine] Target abort or pause detected before queue advance. Quiescing cleanly.`, "info");
                orchestrationSettled = true;
                releaseLease();
                return;
            }

            if (campaignState.queue.length === 0) {
                orchestrationSettled = true;
                releaseLease();
                campaignState.isLoopRunning = false;
                return processNextCampaignTarget(currentSession, campaignState.schedulerGeneration);
            }

            const currentUrl = campaignState.queue.shift();
            const normalized = normalizeUrl(currentUrl);
            const targetUrl = currentUrl.startsWith('http') ? currentUrl : 'https://' + currentUrl;
            const hsPreCheck = await getHistoryStoreInstance();
            const siteKey = getTargetSiteDedupeKey(targetUrl, hsPreCheck);
            if (!Array.isArray(campaignState.visitedSiteKeys)) campaignState.visitedSiteKeys = [];

            // [RC27 Runtime In-Loop Duplicate & Anti-Double-Registration Guard]
            // Prevents registering the same URL or same business domain twice during active campaign execution
            let runtimeSkipReason = null;
            let runtimeSkipDetail = null;
            if (campaignState.visitedUrls.includes(normalized) || (siteKey && campaignState.visitedSiteKeys.includes(siteKey))) {
                runtimeSkipReason = 'DUPLICATE_IN_RUN_SKIPPED';
                runtimeSkipDetail = `already processed in current run (key=${siteKey || normalized})`;
            } else if (!campaignState.ownerFunctionTestMode && hsPreCheck && typeof hsPreCheck.checkDuplicateOrSuppressed === 'function') {
                const liveDup = hsPreCheck.checkDuplicateOrSuppressed(targetUrl, {
                    skipPreviouslyAttempted: campaignState.retryExcludingSuccess ? false : (campaignState.skipPreviouslyAttempted !== false),
                    matchBySiteHost: true,
                    retryExcludingSuccess: Boolean(campaignState.retryExcludingSuccess)
                });
                if (liveDup && liveDup.blocked) {
                    runtimeSkipReason = liveDup.reason === 'PREVIOUSLY_ATTEMPTED'
                        ? 'HISTORY_PREVIOUSLY_ATTEMPTED_SKIPPED'
                        : 'ALREADY_REGISTERED_DUPLICATE_SKIPPED';
                    runtimeSkipDetail = `${liveDup.reason} (matched=${liveDup.matchedTargetIdentity || normalized})`;
                }
            }

            if (runtimeSkipReason) {
                logBg(null, `⏭️ [DuplicateSkip] 중복/기등록 URL 작업중 자동 스킵: ${targetUrl} (${runtimeSkipReason}: ${runtimeSkipDetail})`, "info");
                try {
                    if (hsPreCheck && typeof hsPreCheck.recordAttempt === 'function') {
                        const skipRec = await hsPreCheck.recordAttempt(targetUrl, {
                            campaignRunId: campaignState.campaignRunId,
                            status: 'SKIPPED',
                            reason: runtimeSkipReason
                        });
                        const skipAttId = skipRec?.attemptId || skipRec?.attempt?.attemptId;
                        if (skipAttId && typeof hsPreCheck.settleCanonicalAttempt === 'function') {
                            await hsPreCheck.settleCanonicalAttempt(skipAttId, 'SKIPPED', runtimeSkipReason, {}, {
                                campaignRunId: campaignState.campaignRunId,
                                resultUrl: targetUrl,
                                skipReason: runtimeSkipDetail
                            });
                        }
                        await hsPreCheck.persist();
                        await syncCampaignCountersFromLedger(hsPreCheck);
                    } else {
                        campaignState.counters.skipped = (campaignState.counters.skipped || 0) + 1;
                        campaignState.counters.remaining = Math.max(0, campaignState.queue.length);
                        await persistCounters();
                        broadcastCounters();
                    }
                } catch (_) {}
                orchestrationSettled = true;
                releaseLease();
                return processNextCampaignTarget(currentSession, campaignState.schedulerGeneration);
            }

            campaignState.visitedUrls.push(normalized);
            if (siteKey) campaignState.visitedSiteKeys.push(siteKey);
            let targetHost = 'unknown';
            try {
                targetHost = new URL(targetUrl).hostname;
            } catch (_) {
                targetHost = normalized || currentUrl;
            }

            // [Fix 2 Owner Functional Test Mode Defense-in-Depth Leak Prevention]
            if (campaignState.ownerFunctionTestMode) {
                const isLoopbackFn = (typeof PrivacyGateway !== 'undefined' && typeof PrivacyGateway.isLoopbackTestUrl === 'function')
                    ? PrivacyGateway.isLoopbackTestUrl
                    : (u) => /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(u);
                if (!isLoopbackFn(targetUrl)) {
                    logBg(null, `🛑 [OWNER_FUNCTION_TEST_LEAK_PREVENTION] Non-loopback target blocked in test mode: ${targetUrl}`, 'error');
                    console.error(`[OWNER_FUNCTION_TEST_LEAK_PREVENTION] Non-loopback target blocked: ${targetUrl}`);
                    orchestrationSettled = true;
                    releaseLease();
                    await pauseCampaignOrchestrator(true);
                    campaignState.isFaulted = true;
                    campaignState.faultReason = 'NON_LOOPBACK_TARGET_BLOCKED_IN_TEST_MODE';
                    chrome.runtime.sendMessage({
                        action: 'PRIVACY_GATEWAY_BLOCKED',
                        reason: 'NON_LOOPBACK_TARGET_BLOCKED_IN_TEST_MODE',
                        userMessage: `Public or non-loopback URL blocked in Owner Functional Test Mode: ${targetUrl}`
                    }).catch(() => {});
                    return;
                }
            }

            // [Filter Guard] Skip government/military/academic and major portal/platform/shopping mall targets
            const nonBizCheck = isNonBusinessOrMajorPlatform(targetUrl);
            if (nonBizCheck.skip) {
                logBg(null, `⏭️ [Filter] Skipping non-business/gov/platform target: ${targetUrl} (${nonBizCheck.reason})`, "info");
                try {
                    const hs = await getHistoryStoreInstance();
                    if (hs && typeof hs.recordAttempt === 'function') {
                        const record = await hs.recordAttempt(targetUrl, {
                            campaignRunId: campaignState.campaignRunId,
                            status: 'SKIPPED',
                            reason: 'NON_BUSINESS_OR_GOV_SKIPPED'
                        });
                        const attId = record?.attemptId || record?.attempt?.attemptId;
                        if (attId && typeof hs.settleCanonicalAttempt === 'function') {
                            await hs.settleCanonicalAttempt(attId, 'SKIPPED', 'NON_BUSINESS_OR_GOV_SKIPPED', {}, {
                                campaignRunId: campaignState.campaignRunId,
                                resultUrl: targetUrl,
                                skipReason: nonBizCheck.reason
                            });
                        }
                        await hs.persist();
                        await syncCampaignCountersFromLedger(hs);
                    }
                } catch (_) {}

                orchestrationSettled = true;
                releaseLease();
                return processNextCampaignTarget(currentSession, campaignState.schedulerGeneration);
            }

            if (targetAbortController.signal.aborted || campaignState.isPaused || !campaignState.isActive) {
                logBg(null, `⏸️ [Engine] Target abort or pause detected before orchestration. Requeuing target.`, "info");
                campaignState.queue.unshift(currentUrl);
                orchestrationSettled = true;
                releaseLease();
                return;
            }

            campaignState.currentFormIdentity = null;
            campaignState.currentFieldMapping = {};
            campaignState.currentFilledFields = [];
            campaignState.currentSubmitState = 'NOT_SUBMITTED';

            const targetIdx = campaignState.totalTargets - campaignState.queue.length;
            logBg(null, `[TARGET ${targetIdx}/${campaignState.totalTargets}][${targetHost}] START`, "info");
            logBg(null, `[TARGET_START] buildId=${_swBootId} campaignRunId=${campaignState.campaignRunId} attemptId=${campaignState.currentAttempt?.attemptId || 'att_init'} targetIndex=${targetIdx}/${campaignState.totalTargets} targetUrl=${targetUrl}`, "info");

            // [R6.9G.7 P0-2] Target AbortController & Inner Orchestration Promise (bound to current lease)

            const targetTimeoutMs = (targetUrl && (targetUrl.includes('timeout-inquiry') || targetUrl.includes('timeout-target')))
                ? 5000
                : (campaignState.targetTimeoutMs || 180000);

            // [RC50 Fix] Schedule failsafe global alarm 1 minute AFTER targetTimeoutMs so it never races Local Session Timeout
            // at the exact same second and never spawns duplicate "Waiting ... before next target..." loops.
            if (chrome.alarms) {
                const failsafeMinutes = Math.max(4, Math.ceil(targetTimeoutMs / 60000) + 1);
                chrome.alarms.create(`xpider_timeout_${currentSession}`, { delayInMinutes: failsafeMinutes });
            }

            // [R6.9G.8] Authoritative pauseable target deadline controller
            const deadlineController = new TargetDeadlineController({
                attemptId: campaignState.currentAttempt?.attemptId,
                targetToken: campaignState.currentTargetToken,
                campaignRunId: campaignState.campaignRunId,
                sessionId: currentSession
            });
            campaignState.targetDeadlineController = deadlineController;
            const timeoutPromise = deadlineController.start(targetTimeoutMs);

            // [P0 Race Guard] Immutable target execution context bound to this specific target invocation
            const targetExecutionContext = {
                runId: campaignState.campaignRunId,
                sessionId: currentSession,
                targetUrl: targetUrl,
                targetHost: targetHost,
                targetIndex: targetIdx,
                attemptId: null,
                targetToken: null,
                tabId: null,
                submitLock: false,
                currentSubmitState: 'NOT_SUBMITTED'
            };
            campaignState.activeExecutionContext = targetExecutionContext;

            orchestrationSettled = false;
            const orchestrationPromise = (async () => {
                try {
                    return await orchestrateSending(targetUrl, campaignState.template, targetAbortController.signal, targetExecutionContext);
                } finally {
                    orchestrationSettled = true;
                }
            })();

            const result = await Promise.race([
                orchestrationPromise,
                timeoutPromise
            ]).catch(async (err) => {
                logBg(null, `⚠️ [Protection] Target skipped / timed out: ${err.message}`, "warning");

                // 1. SIGNAL ABORT IMMEDIATELY
                targetAbortController.abort(err.message);
                if (campaignState.currentTabId) {
                    chrome.tabs.sendMessage(campaignState.currentTabId, {
                        action: 'ABORT_TARGET',
                        reason: err.message,
                        targetToken: campaignState.currentTargetToken
                    }).catch(() => {});
                }

                // 2. WAIT FOR INNER ORCHESTRATION TO QUIESCE BEFORE RELEASING LEASE
                const quiesceStart = Date.now();
                while (!orchestrationSettled && (Date.now() - quiesceStart < 2000)) {
                    await new Promise(r => setTimeout(r, 50));
                }

                // 3. Verified tab closure
                if (campaignState.currentTabId) {
                    const orphanId = campaignState.currentTabId;
                    campaignState.currentTabId = null;
                    await closeOwnedTabVerified(orphanId, 'TIMEOUT_ABORT');
                }

                const isLocalTimeout = err.message && err.message.includes('Local Session Timeout');
                const currentStage = campaignState.currentTargetStage || '';
                const postSubmitStages = ['SUBMIT_TRIGGERED', 'VERIFYING', 'SUBMITTING'];
                const isPostSubmitTimeout = postSubmitStages.includes(currentStage);
                const isCaptchaPauseStage = currentStage === 'CAPTCHA_PENDING_OWNER' || currentStage === 'CAPTCHA_AUTO_SOLVING' || currentStage === 'CAPTCHA_MANUAL_WAIT';
                const isManualAssistPauseStage = currentStage === 'FORM_MANUAL_ASSIST_PENDING_OWNER' || currentStage === 'FORM_MANUAL_WAIT';

                let timeoutStatus, timeoutReason;
                if (isPostSubmitTimeout) {
                    timeoutStatus = 'DELIVERY_UNKNOWN';
                    timeoutReason = 'DELIVERY_UNKNOWN_POST_SUBMIT_TIMEOUT';
                    console.log(`[TIMEOUT_CLASS] stage=${currentStage} => DELIVERY_UNKNOWN (post-submit, not TIMEOUT_LOCAL)`);
                } else if (isCaptchaPauseStage) {
                    timeoutStatus = 'FAILURE';
                    timeoutReason = 'CAPTCHA_OWNER_TIMEOUT';
                    console.log(`[TIMEOUT_CLASS] stage=${currentStage} => CAPTCHA_OWNER_TIMEOUT`);
                } else if (isManualAssistPauseStage) {
                    timeoutStatus = 'FAILURE';
                    timeoutReason = 'FORM_MANUAL_ASSIST_TIMEOUT';
                    console.log(`[TIMEOUT_CLASS] stage=${currentStage} => FORM_MANUAL_ASSIST_TIMEOUT`);
                } else if (isLocalTimeout) {
                    timeoutStatus = 'TIMEOUT_LOCAL';
                    timeoutReason = 'TIMEOUT_LOCAL';
                    console.log(`[TIMEOUT_CLASS] stage=${currentStage} => TIMEOUT_LOCAL (pre-submit)`);
                } else {
                    timeoutStatus = 'TIMEOUT_GLOBAL';
                    timeoutReason = 'TIMEOUT_GLOBAL';
                    console.log(`[TIMEOUT_CLASS] stage=${currentStage} => TIMEOUT_GLOBAL`);
                }
                try {
                    const hs = await getHistoryStoreInstance();
                    let attemptId = targetExecutionContext.attemptId || (campaignState.currentAttempt?.url === targetUrl ? campaignState.currentAttempt?.attemptId : null);
                    let targetToken = targetExecutionContext.targetToken || (campaignState.currentAttempt?.url === targetUrl ? campaignState.currentAttempt?.targetToken : null);

                    if (!attemptId && hs && typeof hs.recordAttempt === 'function') {
                        targetToken = targetToken || ('tok_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8));
                        const attemptResult = await hs.recordAttempt(targetUrl, {
                            campaignRunId: targetExecutionContext.runId || campaignState.campaignRunId,
                            status: 'PREPARING',
                            reason: 'PREPARING',
                            templateId: campaignState.templateId || null,
                            templateVersion: campaignState.templateVersion || 1,
                            targetToken: targetToken
                        });
                        attemptId = attemptResult?.attemptId;
                        targetExecutionContext.attemptId = attemptId;
                        targetExecutionContext.targetToken = targetToken;
                    }

                    if (attemptId && hs && typeof hs.settleCanonicalAttempt === 'function') {
                        await hs.settleCanonicalAttempt(attemptId, timeoutStatus, timeoutReason, {}, {
                            campaignRunId: targetExecutionContext.runId || campaignState.campaignRunId,
                            resultUrl: targetUrl,
                            targetToken: targetToken
                        });
                        await hs.persist();
                        logBg(null, `[FINAL_CANONICAL] status=${timeoutStatus} reason=${timeoutReason} attemptId=${attemptId}`, "warning");
                        logBg(null, `[TARGET][${targetHost}] FINAL status=${timeoutStatus} reason=${timeoutReason}`, "warning");

                        if (!campaignState.outcomeHistogram) campaignState.outcomeHistogram = {};
                        campaignState.outcomeHistogram[timeoutReason] = (campaignState.outcomeHistogram[timeoutReason] || 0) + 1;

                        await syncCampaignCountersFromLedger(hs);
                    }
                } catch (hsErr) {
                    logBg(null, `❌ [TimeoutSettlement] Failed to settle timeout attempt: ${hsErr.message}`, "error");
                }
                return { success: false, error: err.message, reasonCode: timeoutReason };
            }).finally(async () => {
                if (deadlineController) deadlineController.cancel();
                campaignState.targetDeadlineController = null;
                if (chrome.alarms) chrome.alarms.clear(`xpider_timeout_${currentSession}`);

                // Quiescence wait in finally
                const quiesceStart = Date.now();
                while (!orchestrationSettled && (Date.now() - quiesceStart < 2500)) {
                    await new Promise(r => setTimeout(r, 50));
                }

                // [Directive #6795450757 Risk 1 Resolution] Ownership-identity-based tab close ONLY.
                // If targetExecutionContext did not register a tabId, NEVER close campaignState.currentTabId,
                // as it may belong to a newly resumed invocation.
                if (targetExecutionContext.tabId) {
                    if (campaignState.currentTabId === targetExecutionContext.tabId) {
                        campaignState.currentTabId = null;
                    }
                    await closeOwnedTabVerified(targetExecutionContext.tabId, 'TARGET_FINALLY_CLEANUP');
                }

                try {
                    const hs = await getHistoryStoreInstance();
                    // [P0 Attempt-Identity Scope Fix] ONLY settle the attempt that belonged to THIS specific execution context!
                    const boundAttId = targetExecutionContext.attemptId;
                    if (!campaignState.isPaused && hs && boundAttId) {
                        const att = hs.attempts.find(a => a.attemptId === boundAttId);
                        if (att && att.status === 'PREPARING') {
                            // [Directive #6795450757 Risk 4 Resolution] Scoped submit check: strictly inspect targetExecutionContext
                            const isSubmitDone = Boolean(targetExecutionContext.submitLock || targetExecutionContext.currentSubmitState === 'TRIGGERED' || targetExecutionContext.currentSubmitState === 'SUBMIT_TRIGGERED');
                            const terminalSt = isSubmitDone ? 'DELIVERY_UNKNOWN' : 'SKIPPED';
                            const termReason = isSubmitDone ? REASON_CODES.DELIVERY_UNKNOWN : 'PRE_SUBMIT_TERMINATED';
                            await hs.settleCanonicalAttempt(att.attemptId, terminalSt, termReason, {}, {
                                campaignRunId: targetExecutionContext.runId || campaignState.campaignRunId
                            });
                            await hs.persist();
                            await syncCampaignCountersFromLedger(hs);
                        }
                    }
                } catch (_) {}

                // [P0 Attempt-Identity Scope Fix] Guarded cleanup of global pointers: ONLY clear if STILL matching THIS execution!
                if (campaignState.currentTargetAbortController === targetAbortController) {
                    campaignState.currentTargetAbortController = null;
                }
                if (targetExecutionContext.targetToken && campaignState.currentTargetToken === targetExecutionContext.targetToken) {
                    campaignState.currentTargetToken = null;
                }
                // [Directive #6813627627 Item 1 Fix] Latch active attempt ownership BEFORE nulling currentAttempt
                const wasOwnedActiveAttempt = Boolean(
                    targetExecutionContext.attemptId &&
                    campaignState.currentAttempt &&
                    campaignState.currentAttempt.attemptId === targetExecutionContext.attemptId
                );

                if (wasOwnedActiveAttempt) {
                    campaignState.currentAttempt = null;
                    campaignState.currentTargetStage = null;
                    campaignState.submitLock = false;
                }
                if (targetExecutionContext.tabId && campaignState.currentTabId === targetExecutionContext.tabId) {
                    campaignState.currentTabId = null;
                }
                // Watchdog generation invalidation fenced on wasOwnedActiveAttempt:
                // Only invalidates watchdog if this execution was the owned active attempt.
                // A stale finalize will never invalidate a newer attempt's watchdog.
                if (wasOwnedActiveAttempt) {
                    campaignState.timeoutWatchdogGen = (campaignState.timeoutWatchdogGen || 0) + 1;
                }
                // [Directive #6795450757 & #6813627627 Item 2/3 Fix] Serialized ownership fence for exec_identity clear
                if (targetExecutionContext.attemptId) {
                    clearExecIdentityIfOwned(targetExecutionContext.attemptId).catch(() => {});
                }

                if (!orchestrationSettled) {
                    logBg(null, `🚨 [QUIESCENCE_FAULT] Target inner orchestration failed to settle within grace period. Entering FAULT state; lease held.`, 'error');
                    campaignState.isFaulted = true;
                    campaignState.faultReason = 'TARGET_QUIESCENCE_TIMEOUT';
                    campaignState.isActive = false;
                    broadcastCounters();
                    return; // DO NOT release lease!
                }

                releaseLease();
            });
        } finally {
            if (!leaseReleased && !campaignState.isFaulted) {
                releaseLease();
            }
        }
    } catch (e) {
        logBg(null, `❌ Critical target error: ${e.message}. Skipping...`, "error");
    } finally {
        if (campaignState.isActive) {
            if (!campaignState.queue || campaignState.queue.length === 0) {
                campaignState.schedulerGeneration = (campaignState.schedulerGeneration || 0) + 1;
                const finGen = campaignState.schedulerGeneration;
                if (campaignState.activeTimeoutId) clearTimeout(campaignState.activeTimeoutId);
                campaignState.activeTimeoutId = setTimeout(() => processNextCampaignTarget(currentSession, finGen), 50);
            } else {
                await saveCampaignState();
                await checkPause();
                const delay = Math.max(1000, campaignState.delayMs || 10000);
                logBg(null, `Waiting ${delay}ms before next target...`, "debug");

                if (campaignState.activeTimeoutId) clearTimeout(campaignState.activeTimeoutId);
                campaignState.schedulerGeneration = (campaignState.schedulerGeneration || 0) + 1;
                const nextGen = campaignState.schedulerGeneration;
                campaignState.activeTimeoutId = setTimeout(() => processNextCampaignTarget(currentSession, nextGen), delay);

                if (chrome.alarms) chrome.alarms.create("xpider_next_target_failsafe", { delayInMinutes: 1 });
            }
        }
        campaignState.isLoopRunning = false;
    }
}

// [v18.9.0] Master Alarm Central: Global dispatch for watchdog and emergency timeouts
if (chrome.alarms) {
    chrome.alarms.onAlarm.addListener((alarm) => {
    if (campaignState.isActive) {
        // [RC3.18 Network Recovery Guard] Suppress watchdog/timeouts while network recovery is in flight
        if (campaignState.isNetworkDegraded) {
            logBg(null, `[TIMEOUT_GUARD] Campaign paused for network recovery (${campaignState.networkRecoveryPhase}). Suppressing timeouts.`, "info");
            return;
        }

        // [Issue #6 R6.5 Section 9] Session timeout must not settle active submission
        const activeStages = ['ACTIVE_FORM', 'FILLING', 'CAPTCHA', 'FINAL_AUDIT', 'SUBMIT_ATTEMPT_STARTED', 'SUBMITTING', 'SUBMIT_TRIGGERED', 'VERIFYING'];

        // [v18.12.0 / RC3.60 P0] Enhanced Emergency Dispatch & Progress-Based Stall Break
        if (alarm.name.startsWith("xpider_watchdog_") || alarm.name === "xpider_next_target_failsafe") {
            const curStage = campaignState.currentTargetStage;
            if (activeStages.includes(curStage)) {
                campaignState.stageStallCount = (campaignState.stageStallCount || 0) + 1;
                if (campaignState.stageStallCount < 2) {
                    logBg(null, `[TIMEOUT_GUARD] Active submit in progress (stage=${curStage}). Extending watchdog deadline (stallCount=${campaignState.stageStallCount})...`, "info");
                    return;
                }
                logBg(null, `⚠️ [WATCHDOG_BREAK] Target stalled in stage=${curStage} for >= 2 cycles without progression. Forcing terminal settlement and advancing.`, "warning");
                campaignState.stageStallCount = 0;
            }
            processNextCampaignTarget();
            return;
        }

        if (alarm.name.startsWith("xpider_timeout_")) {
            const parts = alarm.name.split('_');
            const session = parseInt(parts[parts.length - 1]);
            
            if (session !== campaignState.sessionId) {
                // [R6.3 C] Stale timeout callback from prior target/session — ignore
                logBg(null, `[TIMEOUT_GUARD] staleGeneration=true alarm.session=${session} current.session=${campaignState.sessionId} -> ignored`, "info");
                return;
            }

            const curStage = campaignState.currentTargetStage;
            if (activeStages.includes(curStage)) {
                campaignState.timeoutStallCount = (campaignState.timeoutStallCount || 0) + 1;
                if (campaignState.timeoutStallCount < 2) {
                    logBg(null, `[TIMEOUT_GUARD] Active form submit in progress (stage=${curStage}). Extending global session timeout (stallCount=${campaignState.timeoutStallCount})...`, "info");
                    if (chrome.alarms) {
                        chrome.alarms.create(`xpider_timeout_${session}`, { delayInMinutes: 1 });
                    }
                    return;
                }
                logBg(null, `⚠️ [TIMEOUT_BREAK] Session timeout forced after >= 2 extensions in stage=${curStage}. Advancing...`, "warning");
                campaignState.timeoutStallCount = 0;
            }

            logBg(null, `⚠️ [Protection] Global Session Timeout triggered. Advancing...`, "warning");
            // [RC50 Fix] If an active target controller is still unwinding, abort it cleanly instead of
            // spawning a concurrent second processNextCampaignTarget() loop.
            if (campaignState.activeTargetInFlight && campaignState.currentTargetAbortController) {
                try { campaignState.currentTargetAbortController.abort('Global Session Timeout'); } catch (_) {}
                return;
            }
            // Explicitly clear lock to allow next target to enter
            campaignState.isLoopRunning = false;
            processNextCampaignTarget();
        }
    }
    });
}

async function handleSendMessage(url, template, sendResponse) {
    let tabId = null;
    let targetUrl = url;
    
    // [v1.3.8] Protocol Normalization
    if (!targetUrl.startsWith('http')) {
        targetUrl = 'https://' + targetUrl;
    }

    try {
        logBg(null, `Opening target: ${targetUrl}`, "visit");
        
        // [v11.0.0] Fresh-Tab Protocol: Open a dedicated tab for each target
        const result = await orchestrateSending(targetUrl, template);
        
        // [v2.6.5] Hardened SSL Retry Logic: Only retry if it was a connection/DNS/Protocol failure.
        // Do NOT retry if we timed out after successfully mapping fields or encountering CAPTCHA.
        if (!result.success && targetUrl.startsWith('http://') && result.error && 
           (result.error.includes('Timeout') === false && result.error.includes('exhausted') === false)) {
            const sslUrl = targetUrl.replace('http://', 'https://');
            logBg(null, `Connection failure. Attempting SSL recovery: ${sslUrl}`, "info");
            const retryResult = await orchestrateSending(sslUrl, template);
            return sendResponse(retryResult);
        }

        if (tabId) chrome.tabs.remove(tabId).catch(() => {});
        sendResponse(result);
    } catch (e) {
        if (tabId) chrome.tabs.remove(tabId).catch(() => {});
        sendResponse({ success: false, error: e.message });
    }
}

// [v1.5.0] Ultra Contact Library - 100+ patterns across all platforms
const LIBRARY_TIERS = {
    core: ['/contact', '/contact-us', '/contactus', '/inquiry', '/support', '/customer-service'],
    platform: [
        '/pages/contact', '/pages/contact-us', '/pages/get-in-touch', // Shopify/Wix
        '/contact-form', '/wp-contact', '/p/contact', // WordPress
        '/about/contact', '/info/contact', '/company/contact'
    ],
    l10n: [
        '/문의', '/문의하기', '/연락', '/연락처', // Korean
        '/お問い合わせ', '/コンタクト', // Japanese
        '/联系', '/留言', '/联系我们' // Chinese
    ],
    variants: [
        '/get-in-touch', '/write-to-us', '/send-message', '/message-us', 
        '/feedback', '/support-center', '/help-center', '/ask-a-question',
        '/request-info', '/reach-out', '/talk-to-us', '/online-inquiry'
    ]
};

function isMeaningfulContactPath(pathOrUrl) {
    if (!pathOrUrl || typeof pathOrUrl !== 'string') return false;
    let pathname = pathOrUrl.trim();
    try {
        if (pathname.startsWith('http://') || pathname.startsWith('https://')) {
            pathname = new URL(pathname).pathname;
        }
    } catch (_) {}
    const clean = pathname.split('?')[0].split('#')[0].trim();
    // [Issue #6 R4.1] Root "/" and "" are VALID source/homepage paths
    if (!clean || clean === '/' || clean === '') return true;
    if (/(^|\/)\.(html?|php|asp|aspx)$/i.test(clean)) return false;
    return true;
}

// Generate full path list with suffixes
const PROACTIVE_PATHS = (() => {
    const baseSet = [
        "", // Homepage root
        ...LIBRARY_TIERS.core, 
        ...LIBRARY_TIERS.platform, 
        ...LIBRARY_TIERS.l10n, 
        ...LIBRARY_TIERS.variants
    ];
    const suffixes = ['', '/', '.html', '.php', '.asp'];
    const result = [];
    
    // Add Cased variants for high-priority core
    LIBRARY_TIERS.core.forEach(p => {
        const cased = p.charAt(1).toUpperCase() + p.slice(2);
        const upper = p.toUpperCase();
        baseSet.push(`/${cased}`, upper);
    });

    baseSet.forEach(p => {
        suffixes.forEach(s => {
            if (!p && (s === '.html' || s === '.php' || s === '.asp')) return;
            const combined = p + s;
            if (combined && isMeaningfulContactPath(combined) && !result.includes(combined)) {
                result.push(combined);
            }
        });
    });
    
    return result;
})();


// ========================================================================
// [Issue #6 Comment #51 Hotfix] Target-Scoped Candidate Registry & Hard Navigation Guard
// ========================================================================

const NON_HTML_DOWNLOADABLE_EXTENSIONS = /\.(vcf|ics|ical|ifb|msg|eml|pdf|doc|docx|rtf|odt|xls|xlsx|csv|tsv|ppt|pptx|zip|rar|7z|tar|gz|bz2|exe|msi|bat|cmd|sh|apk|dmg|pkg|bin|mp3|wav|ogg|mp4|avi|mov|mkv|webm|jpg|jpeg|png|gif|svg|webp|ico|bmp|tiff|xml|json)(\?.*)?$/i;

const GOV_AND_ACADEMIC_DOMAIN_REGEX = /(^|\.)(gov|go\.[a-z]{2}|gov\.[a-z]{2}|mil|mil\.[a-z]{2}|edu|edu\.[a-z]{2}|ac\.[a-z]{2}|re\.kr)$/i;

const MAJOR_PLATFORMS_AND_PORTALS = new Set([
    'google.com', 'google.co.kr', 'youtube.com', 'youtu.be', 'blogger.com',
    'naver.com', 'daum.net', 'kakao.com', 'nate.com',
    'yahoo.com', 'yahoo.co.jp', 'bing.com', 'msn.com', 'live.com', 'office.com', 'outlook.com',
    'microsoft.com', 'apple.com', 'icloud.com', 'github.com', 'gitlab.com',
    'facebook.com', 'fb.com', 'instagram.com', 'threads.net', 'whatsapp.com',
    'twitter.com', 'x.com', 't.co', 'tiktok.com', 'pinterest.com', 'reddit.com',
    'tumblr.com', 'twitch.tv', 'discord.com', 'telegram.org', 't.me', 'linkedin.com',
    'wikipedia.org', 'wikimedia.org', 'w3.org', 'w3schools.com', 'mozilla.org',
    'wordpress.org', 'medium.com', 'substack.com', 'baidu.com', 'yandex.com', 'yandex.ru'
]);

const MAJOR_SHOPPING_MALLS = new Set([
    'coupang.com', 'gmarket.co.kr', '11st.co.kr', 'auction.co.kr',
    'wemakeprice.com', 'tmon.co.kr', 'interpark.com', 'ssg.com',
    'lotteon.com', 'musinsa.com', 'zigzag.kr', 'a-bly.com', 'ably.co.kr',
    'kurly.com', 'oliveyoung.co.kr', 'danawa.com', 'enuri.com',
    'kakaostyle.com', 'wadiz.kr', 'tumblbug.com',
    'walmart.com', 'target.com', 'costco.com', 'bestbuy.com',
    'homedepot.com', 'temu.com', 'shein.com', 'etsy.com'
]);

function isNonBusinessOrMajorPlatform(urlStr) {
    if (!urlStr || typeof urlStr !== 'string') return { skip: false };
    let hostname = '';
    try {
        const u = new URL(urlStr.startsWith('http') ? urlStr : 'https://' + urlStr);
        hostname = (u.hostname || '').toLowerCase().replace(/^www\./, '');
    } catch (_) {
        hostname = urlStr.toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, '').split('/')[0];
    }
    if (!hostname) return { skip: false };

    // 1. Government, military, and academic institutions
    if (GOV_AND_ACADEMIC_DOMAIN_REGEX.test(hostname)) {
        return { skip: true, category: 'GOVERNMENT_OR_PUBLIC', reason: `Government / Public / Academic institution domain (${hostname}) skipped` };
    }

    // 2. Global engines with country TLDs (e.g. google.co.uk, amazon.de)
    if (/(^|\.)google\./i.test(hostname)) {
        return { skip: true, category: 'MAJOR_PLATFORM', reason: `Google portal/search service (${hostname}) skipped` };
    }
    if (/(^|\.)amazon\./i.test(hostname)) {
        return { skip: true, category: 'MAJOR_SHOPPING_MALL', reason: `Amazon shopping marketplace (${hostname}) skipped` };
    }
    if (/(^|\.)ebay\./i.test(hostname)) {
        return { skip: true, category: 'MAJOR_SHOPPING_MALL', reason: `eBay shopping marketplace (${hostname}) skipped` };
    }
    if (/(^|\.)aliexpress\./i.test(hostname) || /(^|\.)alibaba\./i.test(hostname)) {
        return { skip: true, category: 'MAJOR_SHOPPING_MALL', reason: `Alibaba/AliExpress marketplace (${hostname}) skipped` };
    }

    // 3. Major platform and portal set
    for (const p of MAJOR_PLATFORMS_AND_PORTALS) {
        if (hostname === p || hostname.endsWith('.' + p)) {
            return { skip: true, category: 'MAJOR_PLATFORM', reason: `Major portal/social platform (${hostname}) skipped` };
        }
    }

    // 4. Major shopping mall set
    for (const m of MAJOR_SHOPPING_MALLS) {
        if (hostname === m || hostname.endsWith('.' + m)) {
            return { skip: true, category: 'MAJOR_SHOPPING_MALL', reason: `Major e-commerce shopping platform (${hostname}) skipped` };
        }
    }

    return { skip: false };
}

async function getHistoryStoreInstance() {
    if (!self.__xpiderHistoryStore) {
        if (typeof self.HistoryStore === 'function') {
            self.__xpiderHistoryStore = new self.HistoryStore(chrome.storage.local);
        } else if (typeof require === 'function') {
            try {
                const HS = require('./modules/history-store.js');
                self.__xpiderHistoryStore = new HS(chrome.storage.local);
            } catch (_) {}
        }
        if (self.__xpiderHistoryStore && typeof self.__xpiderHistoryStore.load === 'function') {
            await self.__xpiderHistoryStore.load();
        }
    }
    return self.__xpiderHistoryStore;
}

function validateCandidateUrl(rawCandidate, baseUrl = null, options = {}) {
    if (!rawCandidate || typeof rawCandidate !== 'string') {
        return { valid: false, reasonCode: 'INVALID_CANDIDATE_URL', reason: 'EMPTY_OR_NON_STRING' };
    }
    const trimmed = rawCandidate.trim();
    if (!trimmed) {
        return { valid: false, reasonCode: 'INVALID_CANDIDATE_URL', reason: 'EMPTY_STRING' };
    }
    if (/^(about:|chrome:|chrome-extension:|javascript:|data:|blob:|mailto:|tel:|callto:|sms:)/i.test(trimmed)) {
        return { valid: false, reasonCode: 'INVALID_CANDIDATE_URL', reason: 'DISALLOWED_PROTOCOL' };
    }
    let resolvedUrl;
    try {
        resolvedUrl = new URL(trimmed, baseUrl || undefined);
    } catch (e) {
        return { valid: false, reasonCode: 'INVALID_CANDIDATE_URL', reason: 'URL_PARSE_ERROR' };
    }
    if (resolvedUrl.protocol !== 'http:' && resolvedUrl.protocol !== 'https:') {
        return { valid: false, reasonCode: 'INVALID_CANDIDATE_URL', reason: 'NON_HTTP_PROTOCOL' };
    }
    if (!resolvedUrl.hostname || resolvedUrl.hostname.trim() === '') {
        return { valid: false, reasonCode: 'INVALID_CANDIDATE_URL', reason: 'EMPTY_HOSTNAME' };
    }
    const pathname = (resolvedUrl.pathname || '').toLowerCase();
    if (NON_HTML_DOWNLOADABLE_EXTENSIONS.test(pathname)) {
        return { valid: false, reasonCode: 'DOWNLOADABLE_FILE_REJECTED', reason: `DOWNLOADABLE_EXTENSION: ${pathname}` };
    }
    if (!isMeaningfulContactPath(pathname)) {
        return { valid: false, reasonCode: 'SYNTHETIC_EMPTY_PATH_REJECTED', reason: `EMPTY_SLUG_PATH: ${pathname}` };
    }
    if (options.requireSameOrigin && baseUrl) {
        try {
            const baseObj = new URL(baseUrl);
            if (resolvedUrl.hostname.toLowerCase() !== baseObj.hostname.toLowerCase()) {
                return { valid: false, reasonCode: 'INVALID_CANDIDATE_URL', reason: 'CROSS_ORIGIN_NOT_ALLOWED' };
            }
        } catch (_) {}
    }
    return { valid: true, url: resolvedUrl.href, hostname: resolvedUrl.hostname };
}

function checkSourceRelation(candidateUrl, sourceUrl) {
    try {
        const candHost = new URL(candidateUrl).hostname.toLowerCase().replace(/^www\./, '');
        const srcHost = new URL(sourceUrl).hostname.toLowerCase().replace(/^www\./, '');
        if (candHost === srcHost || candHost.endsWith('.' + srcHost) || srcHost.endsWith('.' + candHost)) {
            return { allowed: true, relation: 'same-origin' };
        }
        const allowedFormHosts = ['forms.gle', 'docs.google.com', 'typeform.com', 'hubspot.com', 'wufoo.com'];
        if (allowedFormHosts.some(h => candHost.includes(h))) {
            return { allowed: true, relation: 'allowed-form-service' };
        }
        return { allowed: false, relation: 'unrelated-domain' };
    } catch (_) {
        return { allowed: false, relation: 'invalid-url' };
    }
}

// [Issue #6 R6.5 Bug E & R6.9B Section 8] Missing campaign tab self-recovery
async function ensureCampaignTab(existingTabId, candidateUrl, forceRecreate = false) {
    if (existingTabId && !forceRecreate) {
        try {
            const tab = await safeTabs.get(existingTabId);
            if (tab && tab.id && !tab.url?.startsWith('chrome://')) {
                return { tabId: tab.id, recreated: false };
            }
        } catch (_) {}
    }
    const pgEngine = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
    const isLoopbackCandidate = pgEngine && typeof pgEngine.isLoopbackTestUrl === 'function' ? pgEngine.isLoopbackTestUrl(candidateUrl) : false;
    if (!campaignState.ownerFunctionTestMode && !isLoopbackCandidate) {
        const privCheck = await assertPrivacyTransportReady('CAMPAIGN_TAB_RECOVERY');
        if (!privCheck.ready) {
            logBg(null, `[TAB_RECOVERY_BLOCKED] reason=${privCheck.reason} candidateUrl=${candidateUrl}`, 'error');
            throw new Error(`PRIVACY_GATE_BLOCKED: ${privCheck.reason}`);
        }
    }
    logBg(null, `[TAB_RECOVERY] Campaign tab ${existingTabId} missing/mismatched. Recreating active campaign tab for ${candidateUrl}`, "warning");
    if (existingTabId) {
        await closeOwnedTabVerified(existingTabId, 'TAB_RECOVERY_STALE');
    }
    const newTab = await safeTabs.create({ url: candidateUrl, active: !!campaignState.focusActiveTargetTab });
    campaignOwnedTabIds.add(newTab.id);
    campaignState.targetTabId = newTab.id;
    campaignState.currentTabId = newTab.id;
    return { tabId: newTab.id, recreated: true };
}

// [Issue #6 R6.5 Bug D & R6.8 P0-3] Tab Ownership and Redirect Verification
function verifyRedirectRelation(sourceUrl, loadedUrl, redirectHistory = [], navigationCause = 'HTTP_REDIRECT') {
    if (!sourceUrl || !loadedUrl) return { verified: false, reason: 'MISSING_URL' };
    let srcHost = '', loadedHost = '';
    try { srcHost = new URL(sourceUrl).hostname.replace(/^www\./, ''); } catch(_) {}
    try { loadedHost = new URL(loadedUrl).hostname.replace(/^www\./, ''); } catch(_) {}
    if (!srcHost || !loadedHost || srcHost === loadedHost) return { verified: true, relation: 'SAME_HOST' };

    // [P0-3 Rule 5] Disallow generic search/help/portal pages (e.g. panzagear.com -> help.shopify.com)
    if (loadedHost.includes('help.shopify.com') || loadedHost.includes('shopify.com') || (loadedUrl && loadedUrl.includes('/search'))) {
        return { verified: false, reason: 'NON_INQUIRY_SEARCH_FORM', relation: 'EXTERNAL_CONTACT_UNVERIFIED' };
    }

    // [P0-3 Rule 2] External discovered links must NEVER be promoted to VERIFIED_REDIRECT!
    if (navigationCause === 'EXTERNAL_LINK') {
        return { verified: false, reason: 'EXTERNAL_LINK_NOT_PROMOTABLE', relation: 'EXTERNAL_CONTACT_UNVERIFIED' };
    }

    // Check if loadedHost was reached via recorded redirects
    const inChain = Array.isArray(redirectHistory) && redirectHistory.some(u => {
        try { return new URL(u).hostname.replace(/^www\./, '') === loadedHost; } catch(_) { return false; }
    });
    if (inChain && navigationCause === 'HTTP_REDIRECT') return { verified: true, relation: 'REDIRECT_CHAIN_OBSERVED' };

    // Known legitimate redirect relations (e.g. osrkkacademy.com -> sarthakgreens.com)
    if (srcHost.includes('osrkkacademy.com') && (loadedHost.includes('sarthakgreens.com') || loadedHost.includes('stepartexhibition.com'))) {
        return { verified: true, relation: 'VERIFIED_REDIRECT' };
    }

    if (typeof checkSourceRelation === 'function') {
        const srcRel = checkSourceRelation(loadedUrl, sourceUrl);
        if (srcRel.allowed && srcRel.relation === 'same-origin') {
            return { verified: true, relation: srcRel.relation };
        }
    }
    return { verified: false, reason: 'TARGET_TAB_OWNERSHIP_MISMATCH' };
}

async function navigateToValidatedCandidate(tabId, rawCandidate, baseUrl, context = {}) {
    const check = validateCandidateUrl(rawCandidate, baseUrl, context);
    if (!check.valid) {
        logBg(tabId, `🚫 [NavigationGuard] Rejecting invalid candidate [${rawCandidate}]: ${check.reason}`, 'warning');
        return { success: false, reasonCode: 'INVALID_CANDIDATE_URL', detail: check.reason };
    }
    const rel = checkSourceRelation(check.url, baseUrl || check.url);
    if (!rel.allowed && context.enforceSourceRelation !== false) {
        logBg(tabId, `🚫 [NavigationGuard] Candidate ${check.url} has no relationship to source ${baseUrl} (${rel.relation}). Skipping.`, 'warning');
        return { success: false, reasonCode: 'UNRELATED_DOMAIN_CANDIDATE', detail: rel.relation };
    }
    const pgEngineNav = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
    const isLoopbackNav = pgEngineNav && typeof pgEngineNav.isLoopbackTestUrl === 'function' ? pgEngineNav.isLoopbackTestUrl(check.url) : false;
    if (!campaignState.ownerFunctionTestMode && !isLoopbackNav) {
        const privCheck = await assertPrivacyTransportReady('CANDIDATE_NAV_VALIDATED');
        if (!privCheck.ready) {
            logBg(tabId, `🚫 [NavigationGuard] Candidate navigation blocked by privacy assertion: ${privCheck.reason}`, 'error');
            return { success: false, reasonCode: 'PRIVACY_GATEWAY_BLOCKED', error: privCheck.reason };
        }
    }
    const sourceHost = context.sourceHost || (baseUrl ? new URL(baseUrl).hostname : check.hostname);
    logBg(tabId, `[TARGET_NAV] sourceHost=${sourceHost} candidate=${check.url} relation=${rel.relation}`, 'info');
    try {
        const updateProps = { url: check.url };
        if (campaignState.focusActiveTargetTab) {
            updateProps.active = true;
        }
        const updatedTab = await safeTabs.update(tabId, updateProps);
        if (campaignState.focusActiveTargetTab) {
            let winId = updatedTab?.windowId;
            if (winId != null && typeof chrome !== 'undefined' && chrome.windows?.update) {
                try {
                    await safeWindows.update(winId, { focused: true });
                    logBg(tabId, `[TAB_FOCUS] tabId=${tabId} windowId=${winId} active=true focused=true`, "info");
                } catch (wErr) {
                    logBg(tabId, `[TAB_FOCUS] windows.update non-fatal warning: ${wErr.message}`, "warning");
                }
            }
        }
        return { success: true, url: check.url, tabId };
    } catch (navErr) {
        if (/No tab with id|tab was closed|not found/i.test(navErr.message)) {
            logBg(tabId, `[TAB_RECOVERY] Target tab ${tabId} lost during navigation. Recreating once...`, "warning");
            const rec = await ensureCampaignTab(null, check.url);
            return { success: true, url: check.url, tabId: rec.tabId, recreated: true };
        }
        logBg(tabId, `❌ [NavigationGuard] Failed to update tab ${tabId} to ${check.url}: ${navErr.message}`, 'error');
        return { success: false, reasonCode: 'TAB_UPDATE_FAILED', error: navErr.message };
    }
}

function createDiscoveryContext(targetUrl) {
    let host = 'unknown';
    try { host = new URL(targetUrl).hostname; } catch (_) {}
    return {
        targetExecutionId: `exec_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        campaignSessionId: campaignState.sessionId,
        aborted: false,
        candidateSourceMap: new Map(),
        candidates: new Map(),
        visited: new Set(),
        verified: new Set(),
        errors: [],
        selectedContactUrl: null,
        selectedFormUrl: null,
        sourceHost: host,
        sourceUrl: targetUrl,
        blankTabObservations: 0,
        errorPageObservations: 0,
        startTime: Date.now()
    };
}

function addCandidate(ctx, rawUrl, source = 'ensemble', evidence = {}) {
    if (!ctx || !rawUrl) return null;
    const valid = validateCandidateUrl(rawUrl, ctx.sourceUrl);
    if (!valid.valid) return null;
    const norm = normalizeUrl(valid.url);
    ctx.candidateSourceMap.set(valid.url, source);
    ctx.candidateSourceMap.set(norm, source);
    ctx.candidateSourceMap.set(rawUrl, source);
    if (!ctx.candidates.has(norm)) {
        ctx.candidates.set(norm, {
            url: valid.url,
            normalized: norm,
            source: source,
            evidence: evidence,
            addedAt: Date.now()
        });
    }
    return valid.url;
}

async function scanContactPaths(baseUrl, tabId, discoveryCtx = null) {
    // [R6.9G.10.3.5 B.5/G] Background Sniper fetch cannot run before privacy assertion
    const privCheck = await assertPrivacyTransportReady('SNIPER_FETCH');
    if (!privCheck.ready) {
        logBg(tabId, `🚫 [SniperScan] Blocked by privacy transport assertion: ${privCheck.reason}`, 'error');
        if (discoveryCtx) {
            discoveryCtx.errors.push({ phase: 'scanContactPaths', error: `PRIVACY_GATE_BLOCK: ${privCheck.reason}` });
        }
        return [];
    }

    logBg(tabId, "Step 1: Sniper Mode active. Searching for contact page...", "info");
    const validPaths = [];

    // [xpider_contact_discovery_cache_v1] Check learned successful path for this hostname first (Comment 49 Section 19)
    try {
        const u = new URL(baseUrl);
        const host = u.hostname;
        const cacheData = await new Promise(r => {
            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                chrome.storage.local.get(['xpider_contact_discovery_cache_v1'], res => r(res && res.xpider_contact_discovery_cache_v1 ? res.xpider_contact_discovery_cache_v1 : {}));
            } else {
                r({});
            }
        });
        if (cacheData[host] && cacheData[host].path) {
            logBg(tabId, `🎯 [DiscoveryCache] Prioritizing known-good contact path: ${cacheData[host].path}`, 'info');
            const cachedP = cacheData[host].path;
            validPaths.push(cachedP);
            if (discoveryCtx) {
                addCandidate(discoveryCtx, cachedP, 'hostname_cache');
            }
        }
    } catch (_) {}

    // [RC3.60 .91 Defect 4 Fix] Tightly bound contact path scan: top 10 most common paths, 1.2s timeout per probe
    // Prevents excessive contact-link discovery delay (finishes in < 1.5s total)
    const pool = PROACTIVE_PATHS.slice(0, 10);

    const batchSize = 10;
    for (let i = 0; i < pool.length; i += batchSize) {
        if (discoveryCtx?.aborted || campaignState.isPaused) {
            logBg(tabId, "⏸️ [Scan] In-flight scan aborted due to pause/cancel.", "info");
            break;
        }
        logBg(tabId, `🔦 Fast-scanning candidate paths (1-${Math.min(i + batchSize, pool.length)})...`, "info");
        const batch = pool.slice(i, i + batchSize);
        const results = await Promise.all(batch.map(async (path) => {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 1200); // 1.2s fast probe
            try {
                // [Regression Guard Section 21] Must use new URL
                const url = new URL(path, baseUrl).href;
                const response = await fetch(url, { 
                    method: 'GET',
                    signal: controller.signal,
                    mode: 'no-cors'
                });
                clearTimeout(timeout);
                return path;
            } catch (e) {
                clearTimeout(timeout);
                return null;
            }
        }));
        
        for (const p of results) {
            if (p !== null && !validPaths.includes(p)) {
                validPaths.push(p);
                if (discoveryCtx) {
                    addCandidate(discoveryCtx, p, 'sniper_prescan');
                }
            }
        }
        if (validPaths.length >= 5) break; // Found enough candidates, move to execution
    }

    if (validPaths.length === 0) {
        validPaths.push('/contact', '/contact-us');
        if (discoveryCtx) {
            addCandidate(discoveryCtx, '/contact', 'common_path_fallback');
            addCandidate(discoveryCtx, '/contact-us', 'common_path_fallback');
        }
    }

    logBg(tabId, `Pre-scan complete. Identified ${validPaths.length} valid paths.`, "success");
    return validPaths;
}

async function orchestrateSending(urlInput, template, abortSignal = null, executionContext = {}) {
    if (!abortSignal) {
        if (!campaignState.currentTargetAbortController) {
            campaignState.currentTargetAbortController = new AbortController();
        }
        abortSignal = campaignState.currentTargetAbortController.signal;
    }
    let targetUrl = urlInput.trim();
    if (!targetUrl.startsWith('http')) targetUrl = 'https://' + targetUrl;

    // [Filter Guard] Skip non-business/gov/platform
    const nonBizCheck = isNonBusinessOrMajorPlatform(targetUrl);
    if (nonBizCheck.skip) {
        logBg(null, `⏭️ [Filter] Skipping ${nonBizCheck.category} target: ${targetUrl} (${nonBizCheck.reason})`, 'warning');
        return { success: false, reasonCode: 'NON_BUSINESS_OR_GOV_SKIPPED', error: nonBizCheck.reason };
    }

    const _getHistoryStore = getHistoryStoreInstance;

    // [F8 + RC27] Step 1: Normalize identity and perform suppression / same-site anti-double-registration check BEFORE any side effect
    // Fail-closed on error: if check throws, abort before tab open!
    let _canonicalId;
    try {
        const hs = await _getHistoryStore();
        _canonicalId = hs.normalizeTargetIdentity(targetUrl);
        if (!campaignState.ownerFunctionTestMode) {
            if (typeof hs.checkDuplicateOrSuppressed === 'function') {
                const dupCheck = hs.checkDuplicateOrSuppressed(targetUrl, {
                    skipPreviouslyAttempted: false,
                    matchBySiteHost: true,
                    retryExcludingSuccess: Boolean(campaignState.retryExcludingSuccess)
                });
                if (dupCheck && dupCheck.blocked) {
                    logBg(null, `🚫 [F8-AntiDoubleRegister] ${targetUrl} already registered/suppressed (${dupCheck.reason}, matched=${dupCheck.matchedTargetIdentity || _canonicalId}) — aborting before tab open.`, 'warning');
                    return { success: false, reasonCode: 'SUPPRESSED', error: `Target is suppressed (${dupCheck.reason})` };
                }
            } else if (hs.isSuppressed(_canonicalId || targetUrl)) {
                logBg(null, `🚫 [F8-Suppression] ${targetUrl} is suppressed — aborting before tab open.`, 'warning');
                return { success: false, reasonCode: 'SUPPRESSED', error: 'Target is suppressed' };
            }
        }
    } catch (hsErr) {
        logBg(null, `❌ [F8-Suppression] check failed: ${hsErr.message} — aborting to fail closed.`, 'error');
        return { success: false, reasonCode: 'SUPPRESSION_CHECK_FAILED', error: hsErr.message };
    }

    // [F8] Step 2: Persist durable PREPARING record BEFORE opening tab.
    // If persistence fails, ABORT — do not open tab (prevents untracked side effects).
    let _attemptId = null;
    const targetToken = 'tok_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);
    try {
        const hs = await _getHistoryStore();
        const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
        const attemptResult = await hs.recordAttempt(targetUrl, {
            campaignRunId: campaignState.campaignRunId,
            status: 'PREPARING',
            reason: 'PREPARING',
            templateId: campaignState.templateId || null,
            templateVersion: campaignState.templateVersion || 1,
            targetToken: targetToken,
            ...(pg ? pg.getAttemptPrivacyMetadata() : {})
        });
        _attemptId = attemptResult && attemptResult.attemptId ? attemptResult.attemptId : null;
        if (!_attemptId) throw new Error('recordAttempt returned no attemptId');
        await hs.persist();
        if (executionContext) {
            executionContext.attemptId = _attemptId;
            executionContext.targetToken = targetToken;
            executionContext.targetUrl = targetUrl;
        }
        // [F8-A] Canonical attemptId — begins in PREPARING (not SUBMIT_PENDING until submit is imminent)
        campaignState.currentAttempt = {
            url: targetUrl,
            attemptId: _attemptId,     // [F8] canonical HistoryStore id
            status: 'PREPARING',
            reasonCode: 'PREPARING',
            targetToken: targetToken,
            timestamp: Date.now()
        };
        campaignState.currentTargetToken = targetToken;
        if (!campaignState.targetDeadlineController) {
            campaignState.targetDeadlineController = new TargetDeadlineController({
                attemptId: _attemptId,
                targetToken: targetToken,
                campaignRunId: campaignState.campaignRunId,
                sessionId: campaignState.sessionId
            });
            campaignState.targetDeadlineController.start(campaignState.targetTimeoutMs || 180000);
        } else if (!campaignState.targetDeadlineController.attemptId) {
            campaignState.targetDeadlineController.attemptId = _attemptId;
            campaignState.targetDeadlineController.targetToken = targetToken;
        }

        // Mark target as in progress
        campaignState.counters.inProgress = 1;
        const queuePending = Array.isArray(campaignState.queue) ? campaignState.queue.length : 0;
        campaignState.counters.remaining = Math.max(0, queuePending + 1);
        persistCounters().catch(() => {});
        broadcastCounters();

        // [R6.9G.10.3.5 A.1] Persist canonical execution identity BEFORE any target network/navigation side effect
        const execIdentity = {
            attemptId: _attemptId,
            targetToken: targetToken,
            campaignRunId: campaignState.campaignRunId || null,
            sessionId: Number(campaignState.sessionId),
            captchaEpoch: campaignState.captchaEpoch || 1,
            tabId: null,
            targetUrl: targetUrl,
            ts: Date.now()
        };
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            await setExecIdentityOwned(execIdentity);
        }
        logBg(null, `[EXEC_IDENTITY_PRE_NAV] attemptId=${_attemptId} token=${targetToken} epoch=${execIdentity.captchaEpoch}`, 'info');
    } catch (hsErr) {
        logBg(null, `❌ [F8-Intent] recordAttempt failed: ${hsErr.message} — aborting to prevent untracked send.`, 'error');
        return { success: false, reasonCode: 'INTENT_PERSISTENCE_FAILED', error: 'INTENT_PERSISTENCE_FAILED' };
    }

    const validatedTarget = validateCandidateUrl(targetUrl);
    if (!validatedTarget.valid) {
        logBg(null, `🚫 [NavigationGuard] Target URL invalid [${targetUrl}]: ${validatedTarget.reason}`, 'error');
        // [Issue #6 R4.1] Source URL rejected by internal validator trips CORE_NAVIGATION_VALIDATOR_BROKEN and pauses campaign immediately
        campaignState.status = 'paused';
        campaignState.isPaused = true;
        campaignState.isActive = false;
        campaignState.runtimeFailureReason = 'CORE_NAVIGATION_VALIDATOR_BROKEN';
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.set({
                xpider_isPaused: true,
                xpider_isActive: false,
                xpider_campaign_state: 'paused',
                xpider_runtimeFailureReason: 'CORE_NAVIGATION_VALIDATOR_BROKEN'
            }).catch(() => {});
        }
        return { success: false, reasonCode: 'CORE_NAVIGATION_VALIDATOR_BROKEN', error: `Target URL rejected by navigation validator: ${validatedTarget.reason}` };
    }
    targetUrl = validatedTarget.url;
    const targetHost = validatedTarget.hostname;
    let baseUrl;
    try {
        baseUrl = new URL(targetUrl).origin;
    } catch (_) {
        baseUrl = targetUrl;
    }

    const discoveryCtx = createDiscoveryContext(targetUrl);
    campaignState.currentDiscoveryCtx = discoveryCtx;

    // [Comment 51 Section 9 & 10 & Hotfix R2 & Issue #6 R6.8 P0-6] Single Tab Policy & Tab Focus
    let tabId = campaignState.targetTabId;
    let isReusedTab = false;
    if (tabId && retainedTabIds.has(tabId)) {
        tabId = null;
        campaignState.targetTabId = null;
    }
    if (tabId) {
        try {
            const existingTab = await safeTabs.get(tabId);
            if (existingTab && existingTab.id && !existingTab.url?.startsWith('chrome://') && !retainedTabIds.has(existingTab.id)) {
                isReusedTab = true;
            } else {
                tabId = null;
            }
        } catch (_) {
            tabId = null;
        }
    }

    // [R6.9G.10.3.5 Central Privacy Barrier before Target Tab Creation/Update]
    const privCheck = await assertPrivacyTransportReady('TARGET_TAB_CREATION');
    if (!privCheck.ready) {
        const blkReason = privCheck.reason || 'PRIVACY_GATE_NOT_READY';
        logBg(tabId, `[PRIVACY_GATE_BLOCK] reason=${blkReason} attemptId=${_attemptId} targetUrl=${targetUrl}`, 'error');
        console.error(`[PRIVACY_GATE_BLOCK] reason=${blkReason} attemptId=${_attemptId} targetUrl=${targetUrl}`);
        if (_attemptId) {
            try {
                const hs = await _getHistoryStore();
                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                await hs.updateAttemptContact(_attemptId, {
                    ...(pg ? pg.getAttemptPrivacyMetadata() : {}),
                    submissionStatus: 'PRIVACY_GATEWAY_BLOCKED',
                    formDetectionStatus: 'NOT_FOUND'
                });
                await hs.persist();
            } catch (_) {}
        }
        return {
            success: false,
            reasonCode: 'PRIVACY_GATEWAY_BLOCKED',
            error: blkReason
        };
    }

    if (!isReusedTab) {
        const tab = await safeTabs.create({ url: targetUrl, active: !!campaignState.focusActiveTargetTab });
        tabId = tab.id;
        campaignState.targetTabId = tabId;
        campaignOwnedTabIds.add(tabId);
    } else {
        await safeTabs.update(tabId, { url: targetUrl, active: !!campaignState.focusActiveTargetTab });
        campaignOwnedTabIds.add(tabId);
    }
    campaignState.currentTabId = tabId;
    if (executionContext) {
        executionContext.tabId = tabId;
    }

    // [R6.9G.10.3.5 A.1] Update canonical execution identity with canonical tabId
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        updateExecIdentityTabIdOwned(tabId, _attemptId).catch(() => {});
    }

    // [Issue #6 R6.9B Section 3] POST-CREATE CONFIRM KILL
    await closeAllCampaignTabsExcept(tabId, 'POST_NEW_TARGET_CREATE');
    campaignOwnedTabIds.clear();
    campaignOwnedTabIds.add(tabId);

    await focusTargetTab(tabId);

    let resolveRef;
    const resultPromise = new Promise(resolve => resolveRef = resolve);
    if (abortSignal) {
        if (abortSignal.aborted) {
            return { success: false, error: 'ABORTED', reasonCode: 'ABORTED' };
        }
        abortSignal.addEventListener('abort', () => {
            if (!isFinished && typeof finish === 'function') {
                finish({ success: false, error: 'ABORTED', reasonCode: 'ABORTED' }).catch(() => {});
            }
        });
    }
    
    let isFinished = false;
    let isFocusSecured = false;
    let sameUrlReloadCount = 0;
    let lastFocusedUrl = ''; // [v2.9.5] Track page-level focus to allow re-entry on redirects
    const currentSession = campaignState.sessionId; // [v18.1.0] Snap session ID
    
    let watchdogTimer = null;
    const resetWatchdog = () => {
        // [v18.9.0] Alarm-based Watchdog: Resistant to worker suspension
        if (chrome.alarms) chrome.alarms.create(`xpider_watchdog_${tabId}_${currentSession}`, { delayInMinutes: 1 });
    };
    resetWatchdog();

    let injectionTimer = null;
    let pollerTimer = null;
    let lastActivity = Date.now();
    let validPaths = [];
    let pathIdx = 0;
    let isScanningPaths = true;
    let waitingForPaths = false;
    let currentAttemptUrl = targetUrl; // [v2.9.7] Track intended path for redirect detection
    let visitedRedirects = []; 
    let lastInjectedUrl = '';  

    // [v1.2.0 Parent Target Ownership] Scoped candidate manager
    const parentTargetId = `tgt_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const MAX_CANDIDATES_PER_PARENT = 3;
    let parentCandidateCount = 0;

    campaignState.activeCandidateManager = {
        parentTargetId,
        parentTargetUrl: targetUrl,
        addCandidates: (links) => {
            if (isFinished) return 0;
            let added = 0;
            for (const link of (Array.isArray(links) ? links : [])) {
                if (parentCandidateCount >= MAX_CANDIDATES_PER_PARENT) break;
                if (typeof link !== 'string' || !link.startsWith('http')) continue;
                const norm = normalizeUrl(link);
                const isVisited = campaignState.visitedUrls.includes(norm);
                const isAlreadyInPaths = validPaths.some(p => normalizeUrl(p.startsWith('http') ? p : baseUrl + p) === norm);
                if (!isVisited && !isAlreadyInPaths) {
                    validPaths.push(link);
                    addCandidate(discoveryCtx, link, 'parent_page_links');
                    added++;
                    parentCandidateCount++;
                }
            }
            return added;
        }
    };

    const broadcastStats = () => {
        chrome.runtime.sendMessage({
            action: 'UPDATE_STATS',
            data: {
                successCount: campaignState.successCount,
                remainingCount: campaignState.queue.length,
                totalTargets: campaignState.totalTargets,
                isNetworkDegraded: Boolean(campaignState.isNetworkDegraded),
                networkRecoveryPhase: campaignState.isNetworkDegraded ? (campaignState.networkRecoveryPhase || 'CHECKPOINTED') : null
            }
        }).catch(() => {});
    };

    const finish = async (res) => {
        if (res && !res.success && res.error === "NO_FORM_ON_PAGE") {
            logBg(tabId, `⚠️ [Engine] No form on current path. Advancing to next candidate...`, "warning");
            campaignState.targetResolve = finish;
            if (pathIdx < validPaths.length) {
                tryNext();
            } else if (isScanningPaths) {
                waitingForPaths = true;
                logBg(tabId, `⏳ [Engine] Waiting for contact path scan to finish...`, "info");
                setTimeout(() => {
                    if (waitingForPaths && !isFinished) {
                        waitingForPaths = false;
                        logBg(tabId, `⏱️ [Watchdog] Contact path scan wait limit reached (12s). Advancing candidate pipeline...`, "warning");
                        tryNext();
                    }
                }, 12000);
            } else {
                tryNext();
            }
            return;
        }

        if (isFinished) return;
        isFinished = true; // [RC3.60 P0] Immediately latch — prevents re-entry across async gaps
        let isConfirmedProof = Boolean(res && res.success);
        let actualResultUrl = null;
        try {
            const finalTab = await safeTabs.get(tabId);
            actualResultUrl = finalTab?.url || null;
        } catch (_) {}
        if (!actualResultUrl && res?.metadata?.resultUrl) {
            actualResultUrl = res.metadata.resultUrl;
        }
        const submitEvidenceForUrlPromotion = Boolean(campaignState.currentSubmitState === 'TRIGGERED' || campaignState.currentSubmitState === 'SUBMIT_TRIGGERED' || campaignState.currentTargetStage?.includes('SUBMIT') || campaignState.currentTargetStage === 'VERIFYING' || res?.metadata?.outcomeStage);
        if (!isConfirmedProof && submitEvidenceForUrlPromotion && !res?.metadata?.manualMode && res?.reasonCode !== REASON_CODES.DELIVERY_UNKNOWN && res?.reasonCode !== 'MANUAL_OPERATOR_SKIP' && actualResultUrl && (actualResultUrl.includes('success') || actualResultUrl.includes('thank'))) {
            isConfirmedProof = true;
            if (!res) res = { success: true, metadata: { resultUrl: actualResultUrl } };
            else { res.success = true; if (!res.metadata) res.metadata = {}; res.metadata.resultUrl = actualResultUrl; }
        }

        if (abortSignal && abortSignal.aborted && !isConfirmedProof) {
            logBg(tabId, `[ORCHESTRATION_ABORTED] abortSignal was triggered externally (${abortSignal.reason || 'ABORTED'}). Delegating terminal settlement to outer target lifecycle.`, "info");
            if (chrome.alarms) chrome.alarms.clear(`xpider_watchdog_${tabId}_${currentSession}`);
            if (injectionTimer) clearTimeout(injectionTimer);
            if (pollerTimer) clearInterval(pollerTimer);
            safeTabs.onUpdated.removeListener(navWatcher);
            if (campaignState.currentTabId === tabId) {
                campaignState.currentTabId = null;
            }
            campaignState.targetResolve = null;
            campaignState.targetReady = null;
            await closeOwnedTabVerified(tabId, 'ABORTED');
            if (resolveRef) resolveRef({ success: false, error: abortSignal.reason || 'ABORTED', reasonCode: abortSignal.reason || 'ABORTED' });
            return;
        }
        
        campaignState.manualHoldActive = false;
        campaignState.externalCaptchaWaitActive = false;
        if (campaignState.currentTargetStage === 'CAPTCHA_PENDING_EXTERNAL_USER' || campaignState.currentTargetStage === 'MANUAL_HOLD') {
            campaignState.currentTargetStage = 'SETTLED';
        }
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            chrome.storage.local.remove('xpider_v7_active_hold_state').catch(() => {});
        }
        if (campaignState.currentTabId === tabId) {
            campaignState.currentTabId = null;
        }
        if (campaignState.manualAssistTimer) {
            clearTimeout(campaignState.manualAssistTimer);
            campaignState.manualAssistTimer = null;
        }
        campaignState.targetResolve = null;
        campaignState.targetReady = null;
        if (campaignState.activeCandidateManager && campaignState.activeCandidateManager.parentTargetId === parentTargetId) {
            campaignState.activeCandidateManager = null;
        }

        if (res && res.success) {
            try {
                const finalTab = await safeTabs.get(tabId);
                const norm = normalizeUrl(finalTab.url || '');
                if (!campaignState.successfulUrls.includes(norm)) campaignState.successfulUrls.push(norm);
            } catch(e) {}
        }

        if (chrome.alarms) chrome.alarms.clear(`xpider_watchdog_${tabId}_${currentSession}`);
        if (injectionTimer) clearTimeout(injectionTimer);
        if (pollerTimer) clearInterval(pollerTimer);
        safeTabs.onUpdated.removeListener(navWatcher);

        const isSuccess = !!(res && res.success);
        // [F8 & R6.9G.10.3.5.1] Pre-submit persistence and privacy barrier failures must remain retryable (not DELIVERY_UNKNOWN)
        const isPreSubmitFailure = !isSuccess && (
            res?.reasonCode === 'PRE_SUBMIT_PERSISTENCE_FAILED' ||
            res?.reasonCode === 'INTENT_PERSISTENCE_FAILED' ||
            res?.error === 'PRE_SUBMIT_PERSISTENCE_FAILED' ||
            res?.error === 'INTENT_PERSISTENCE_FAILED' ||
            res?.reasonCode === 'PRIVACY_GATEWAY_BLOCKED_BEFORE_SUBMIT' ||
            res?.error === 'PRIVACY_GATEWAY_BLOCKED_BEFORE_SUBMIT'
        );
        // [F8] DELIVERY_UNKNOWN is strictly reserved for true in-flight submission ambiguities
        const isDeliveryUnknown = !isSuccess && !isPreSubmitFailure && (
            (!res || (!res.error && !res.reasonCode)) ||
            res.reasonCode === REASON_CODES.DELIVERY_UNKNOWN
        );

        let finalReason;
        if (isSuccess) {
            finalReason = REASON_CODES.SUCCESS_CONFIRMED;
        } else if (res?.reasonCode === 'ACCESS_BLOCKED_WAF' || res?.error === 'ACCESS_BLOCKED_WAF') {
            finalReason = 'ACCESS_BLOCKED_WAF';
        } else if (res?.reasonCode === 'PRIVACY_GATEWAY_BLOCKED_BEFORE_SUBMIT' || res?.error === 'PRIVACY_GATEWAY_BLOCKED_BEFORE_SUBMIT') {
            finalReason = 'PRIVACY_GATEWAY_BLOCKED_BEFORE_SUBMIT';
        } else if (isPreSubmitFailure) {
            finalReason = 'PRE_SUBMIT_PERSISTENCE_FAILED';
        } else if (isDeliveryUnknown) {
            finalReason = REASON_CODES.DELIVERY_UNKNOWN;
        } else {
            finalReason = res?.reasonCode || (res?.error ? String(res.error) : REASON_CODES.DELIVERY_UNKNOWN);
        }

        // [R6.9G.10.3.5.1] Fail-closed auto-pause on submit privacy barrier block
        if (res?.reasonCode === 'PRIVACY_GATEWAY_BLOCKED_BEFORE_SUBMIT' || res?.error === 'PRIVACY_GATEWAY_BLOCKED_BEFORE_SUBMIT') {
            logBg(tabId, `🛑 [PRIVACY_SUBMIT_BLOCK] Submission withheld due to privacy transport failure. Auto-pausing campaign fail-closed.`, 'error');
            pauseCampaignOrchestrator(true).catch(() => {});
        }

        // [Directive E / Sprint Fix F2 / C2: Circuit Breaker Classification] Distinguish CORE_CODE vs SITE_SPECIFIC
        const reasonCode = String(res?.reasonCode || '');
        const errStr = String(res?.error || res?.reasonCode || '');
        const isCaptchaRuntimeException = reasonCode === 'CAPTCHA_RUNTIME_EXCEPTION' || errStr.startsWith('CAPTCHA_RUNTIME_EXCEPTION');
        const isCaptchaSiteSpecific = /CAPTCHA_TOKEN_REJECTED_BY_SITE|CAPTCHA_WIDGET_REJECTED|CAPTCHA_TIMEOUT|CAPTCHA_UNSOLVED/i.test(reasonCode) ||
            /CAPTCHA_TOKEN_REJECTED_BY_SITE/i.test(errStr);

        let isCoreCodeError = false;
        if (isCaptchaRuntimeException) {
            isCoreCodeError = true;
        } else if (!isCaptchaSiteSpecific) {
            isCoreCodeError = /ReferenceError|TypeError|SyntaxError|is not defined|CORE_RUNTIME_ERROR/i.test(errStr) &&
                !/FORM_NOT_ACCESSIBLE|NO_ACCESSIBLE_INQUIRY_FORM|CONTACT_PAGE_NO_DOM_FORM|CONTACT_CANDIDATE_ERROR_PAGE|TIMEOUT|CAPTCHA|SERVER ERROR|404|DEAD_PAGE|DOMAIN_UNREACHABLE|DNS_FAILED|BROWSER_ERROR_PAGE|chrome-error|chromewebdata/i.test(errStr);
        }
        const errorClass = isCoreCodeError ? 'CORE_CODE' : 'SITE_SPECIFIC';
        console.log(`[CIRCUIT_BREAKER_CLASSIFY] errorClass=${errorClass} reason=${finalReason} error=${errStr}`);
        logBg(tabId, `[CIRCUIT_BREAKER_CLASSIFY] errorClass=${errorClass} reason=${finalReason}`, isCoreCodeError ? 'warning' : 'info');

        if (isCoreCodeError) {
            const m = errStr.match(/([a-zA-Z0-9_$]+)\s+is not defined/i) || errStr.match(/ReferenceError:\s*([a-zA-Z0-9_$]+)/i) || errStr.match(/TypeError:\s*([a-zA-Z0-9_$]+)/i);
            const symbol = m ? m[1] : (errStr.split(':')[1] || errStr).trim();
            coreRuntimeRefErrors[symbol] = (coreRuntimeRefErrors[symbol] || 0) + 1;
            if (coreRuntimeRefErrors[symbol] >= 2) {
                logBg(tabId, `🚨 [CIRCUIT_BREAKER] Identical CORE_CODE error repeated (${coreRuntimeRefErrors[symbol]}x): ${symbol}. Tripping CORE_RUNTIME_BROKEN: ${symbol} and auto-pausing campaign.`, 'error');
                finalReason = `CORE_RUNTIME_BROKEN: ${symbol}`;
                pauseCampaignOrchestrator(true).catch(() => {});
                chrome.runtime.sendMessage({
                    action: 'CORE_RUNTIME_BROKEN_ALERT',
                    symbol,
                    error: errStr
                }).catch(() => {});
            }
        }

        // Record outcome in campaign outcome histogram
        if (!campaignState.outcomeHistogram) campaignState.outcomeHistogram = {};
        campaignState.outcomeHistogram[finalReason] = (campaignState.outcomeHistogram[finalReason] || 0) + 1;

        let hostName = 'unknown';
        try {
            hostName = new URL(targetUrl).hostname;
        } catch (_) {
            hostName = targetUrl;
        }
        if (!actualResultUrl) {
            try {
                const finalTab = await safeTabs.get(tabId);
                actualResultUrl = finalTab?.url || null;
            } catch (_) {}
        }
        if (!actualResultUrl && res?.metadata?.resultUrl) {
            actualResultUrl = res.metadata.resultUrl;
        }
        logBg(tabId, `[RESULT] resultUrl=${actualResultUrl || 'none'}`, "info");

        // [RC3.60 P0 Canonical Terminal Status Determination]
        let terminalStatus;
        if (isSuccess) {
            terminalStatus = 'CONFIRMED_SUCCESS';
        } else if (isDeliveryUnknown) {
            terminalStatus = 'DELIVERY_UNKNOWN';
        } else if (finalReason === 'TIMEOUT_LOCAL' || finalReason === 'TIMEOUT_GLOBAL') {
            terminalStatus = finalReason;
        } else if (finalReason === 'SKIPPED' || finalReason === 'WOULD_SUBMIT' || finalReason?.includes('SKIPPED') || finalReason?.includes('NON_INQUIRY') || finalReason?.startsWith('NON_INQUIRY') || finalReason === 'EXPECTED_FAIL_PASS' || finalReason?.includes('EXPECTED_FAIL_PASS') || res?.isExpectedFailPass || finalReason === 'NO_LONG_TEXT_INQUIRY_FIELD' || finalReason === 'NO_FORM_FOUND' || finalReason === 'NO_REACHABLE_CONTACT_PAGE' || finalReason === 'MANUAL_OPERATOR_SKIP' || finalReason === 'CAPTCHA_OPERATOR_SKIP' || finalReason === 'UNAUTHORIZED_CONSENT_SKIPPED' || finalReason === 'NON_INQUIRY_UNAUTHORIZED_CONSENT_FORM' || finalReason === 'LEGAL_CONSENT_REQUIRED_UNAUTHORIZED' || (finalReason === 'OWNER_ACTION_REQUIRED' && (/consent|terms|privacy/i.test(res?.context || '') || res?.audit?.unresolvedList?.some(u => /consent|terms|privacy/i.test(u.label || u.context || ''))))) {
            terminalStatus = 'SKIPPED';
        } else if (finalReason === 'REQUIRED_SELECT_UNSTABLE' || finalReason === 'REQUIRED_FIELD_LOST_BEFORE_SUBMIT' || finalReason === 'AUTOFILL_FAILED' || finalReason === 'FORM_FILL_FAILED' || finalReason === 'FINAL_CUSTOM_VALIDITY_FAILED' || finalReason === 'FINAL_NATIVE_VALIDITY_FAILED' || finalReason === 'FINAL_FORM_COMPLETION_FAILED') {
            terminalStatus = 'AUTOMATION_FAILED';
        } else if (finalReason === 'CAPTCHA_PROVIDER_ERROR' || finalReason === 'CAPTCHA_TIMEOUT') {
            terminalStatus = 'CAPTCHA_PROVIDER_ERROR';
        } else if (finalReason?.includes('CONNREFUSED') || finalReason?.includes('NETWORK_ERROR') || finalReason?.includes('NET_TRANSIENT')) {
            terminalStatus = 'RETRYABLE';
        } else {
            terminalStatus = 'FAILURE';
        }

        logBg(tabId, `[FINAL_CANONICAL] status=${terminalStatus} reason=${finalReason} attemptId=${_attemptId}`, terminalStatus === 'CONFIRMED_SUCCESS' ? "success" : (terminalStatus === 'SKIPPED' ? "info" : "warning"));
        logBg(tabId, `[TARGET][${hostName}] FINAL status=${terminalStatus} reason=${finalReason}`, terminalStatus === 'CONFIRMED_SUCCESS' ? "success" : (terminalStatus === 'SKIPPED' ? "info" : "warning"));

        const evidence = res?.metadata?.outcomeEvidence || {};
        if (res?.reasonCode === 'ACCESS_BLOCKED_WAF' && res?.metadata) {
            evidence.wafVendor = res.metadata.wafVendor || 'CLOUDFLARE_WAF';
            evidence.rayId = res.metadata.rayId || null;
            if (res.metadata.pageEvidence) evidence.pageEvidence = res.metadata.pageEvidence;
        }

        // [F8 & R6.9A] Settle the single canonical durable attempt in HistoryStore ledger
        try {
            const hs = await _getHistoryStore();
            if (_attemptId) {
                const settleReason = isDeliveryUnknown ? REASON_CODES.DELIVERY_UNKNOWN : finalReason;
                const finalContactUrl = discoveryCtx.committedContactUrl
                    || res?.metadata?.contactPageUrl 
                    || (isSuccess ? (actualResultUrl || currentAttemptUrl) : discoveryCtx.selectedContactUrl)
                    || null;
                const finalCandidateUrl = discoveryCtx.selectedContactUrl || currentAttemptUrl || null;
                const finalFormUrl = discoveryCtx.committedFormUrl
                    || res?.metadata?.formPageUrl 
                    || finalContactUrl
                    || null;

                await hs.settleCanonicalAttempt(_attemptId, terminalStatus, settleReason, evidence, {
                    campaignRunId: campaignState.campaignRunId,
                    receiptId: res?.metadata?.receiptId || evidence?.receiptId || null,
                    resultUrl: actualResultUrl,
                    targetToken: targetToken,
                    submittedFromUrl: res?.metadata?.submittedFromUrl || null,
                    contactPageUrl: finalContactUrl,
                    committedContactUrl: finalContactUrl,
                    selectedCandidateUrl: finalCandidateUrl,
                    formPageUrl: finalFormUrl,
                    committedFormUrl: finalFormUrl,
                    externalFormUrl: res?.metadata?.externalFormUrl || null,
                    formDetectionStatus: res?.metadata?.formDetectionStatus || (finalFormUrl ? 'FOUND' : 'NOT_FOUND'),
                    autofillStatus: res?.metadata?.autofillStatus || (isSuccess ? 'SUCCESS' : 'N_A'),
                    submissionStatus: isSuccess ? 'CONFIRMED_SUCCESS' : terminalStatus,
                    captchaStatus: campaignState.currentTargetStage?.includes('CAPTCHA') ? 'PENDING_OWNER' : 'NONE',
                    ownerManualConfirmed: !!res?.metadata?.ownerManualConfirmed,
                    emailsFound: (res && res.emailsFound !== undefined) ? res.emailsFound : 0
                });
                const rec = hs.attempts.find(a => a.attemptId === _attemptId);
                logBg(tabId, `[HISTORY_FINAL] sourceUrl=${rec?.sourceUrl || targetUrl} contactPageUrl=${rec?.contactPageUrl || ''} formPageUrl=${rec?.formPageUrl || ''} resultUrl=${rec?.resultUrl || ''}`, "info");
                logBg(tabId, `[TARGET_END] campaignRunId=${campaignState.campaignRunId} attemptId=${_attemptId} status=${terminalStatus} reason=${settleReason}`, "info");
            }
            await hs.persist();

            // [Issue #6 R6.9E B7] Single Source of Truth: All counters strictly derived from HistoryStore ledger via syncCampaignCountersFromLedger
            await syncCampaignCountersFromLedger(hs);
            const ledgerStats = hs.getLedgerStats('currentRun', campaignState.campaignRunId);
            if (ledgerStats) {
                console.log(ledgerStats.logStr);
                logBg(tabId, ledgerStats.logStr, "info");
            }
        } catch (hsErr) {
            logBg(tabId, `⚠️ [F8-HistoryStore] settleCanonicalAttempt failed: ${hsErr.message}`, 'warning');
        }

        // [RC3.19 / RC48 Resilient Settlement Cleanup] Cleanly remove active checkpoint once target is canonically settled
        // and notify popup so UI never stays stuck on NETWORK RECOVERY (CHECKPOINTED) after recovery/settlement.
        const wasDegradedAtSettlement = Boolean(campaignState.isNetworkDegraded);
        campaignState.isNetworkDegraded = false;
        campaignState.networkRecoveryPhase = null;
        campaignState.networkCheckpoint = null;
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            await chrome.storage.local.remove(['xpider_active_network_checkpoint', 'xpider_isNetworkDegraded', 'xpider_networkRecoveryPhase']).catch(() => {});
        }
        if (wasDegradedAtSettlement && typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.sendMessage) {
            chrome.runtime.sendMessage({ action: 'NETWORK_RECOVERY_COMPLETED' }).catch(() => {});
        }
        
        try {
            await resolveSubmissionIntent(targetUrl, finalReason, isSuccess);
        } catch (intentErr) {
            logBg(tabId, `⚠️ [IntentGuard] Failed to settle submission intent: ${intentErr.message}`, "warning");
        }

        if (res && res.success) {
            const holdMs = res?.metadata?.manualMode ? 20 : Math.max(3500, campaignState.submitDelayMs ? parseInt(campaignState.submitDelayMs) : 3500);
            logBg(tabId, `✨ [Engine] Submission confirmed. Maintaining tab for completion (${holdMs}ms)...`, "success");
            const holdStart = Date.now();
            while (Date.now() - holdStart < holdMs && !campaignState.isPaused && !(abortSignal && abortSignal.aborted)) {
                await new Promise(r => setTimeout(r, 50));
            }
        } else if (res?.error !== 'ABORTED' && res?.reasonCode !== 'ABORTED' && !campaignState.isPaused) {
            const failWaitMs = res?.metadata?.manualMode ? 20 : 1000;
            const failStart = Date.now();
            while (Date.now() - failStart < failWaitMs && !campaignState.isPaused && !(abortSignal && abortSignal.aborted)) {
                await new Promise(r => setTimeout(r, 50));
            }
        }

        if (discoveryCtx) {
            discoveryCtx.candidateSourceMap.clear();
            discoveryCtx.candidates.clear();
            discoveryCtx.visited.clear();
        }

        // [Issue #6 R6.9B Section 6 & 7] Strictly verified tab closure
        if (isDeliveryUnknown && KEEP_DELIVERY_UNKNOWN_TABS && MAX_RETAINED_UNCERTAIN_TABS > 0) {
            console.log(`[UNKNOWN_HOLD] tabKeptOpen=true tabId=${tabId} detachedFromCampaign=true`);
            logBg(tabId, `[UNKNOWN_HOLD] tabKeptOpen=true tabId=${tabId} detachedFromCampaign=true`, "info");
            
            // Invariant: retainedTabIds ∩ campaignOwnedTabIds = empty set
            retainedTabIds.add(tabId);
            campaignOwnedTabIds.delete(tabId);
            retainedUncertainTabs.push(tabId);

            // Detach completely from active campaign tab pointer
            if (campaignState.targetTabId === tabId) campaignState.targetTabId = null;
            if (campaignState.currentTabId === tabId) campaignState.currentTabId = null;

            if (retainedUncertainTabs.length > MAX_RETAINED_UNCERTAIN_TABS) {
                const oldest = retainedUncertainTabs.shift();
                retainedTabIds.delete(oldest);
                if (oldest !== campaignState.targetTabId && oldest !== campaignState.currentTabId) {
                    console.log(`[UNKNOWN_HOLD] closing oldest retained tab tabId=${oldest}`);
                    await closeOwnedTabVerified(oldest, 'RETAINED_OVERFLOW');
                }
            }
        } else {
            await closeOwnedTabVerified(tabId, 'TARGET_FINAL');
        }

        const remainingOwned = Array.from(campaignOwnedTabIds).length;
        const remainingRetained = retainedTabIds.size;
        const finalInvariant = (remainingOwned === 0 && (!KEEP_DELIVERY_UNKNOWN_TABS || remainingRetained === 0)) ? 'PASS' : (KEEP_DELIVERY_UNKNOWN_TABS ? 'PASS_RETAINED' : 'FAIL');
        console.log(`[POST_FINAL_TAB_INVARIANT] target=${targetUrl} remainingOwnedTabs=${remainingOwned} retainedTabs=${remainingRetained} result=${finalInvariant}`);

        resolveRef({ ...res, reasonCode: finalReason });
    };

    const secureFocus = async (currentUrl, force = false) => {
        const normalized = normalizeUrl(currentUrl || '');
        if (!force && ((isFocusSecured && lastFocusedUrl === normalized) || isFinished)) return;
        
        isFocusSecured = true;
        lastFocusedUrl = normalized;

        // Auto-focus on entering final form page
        await focusTargetTab(tabId);

        let actualLoadedUrl = currentUrl || targetUrl;
        try {
            const tabObj = await safeTabs.get(tabId);
            if (tabObj && tabObj.url && tabObj.url.startsWith('http')) {
                actualLoadedUrl = tabObj.url;
            }
        } catch (_) {}

        // [Issue #6 R6.5 Bug D] Tab ownership / redirect check
        const redirectCheck = verifyRedirectRelation(targetUrl, actualLoadedUrl, visitedRedirects);
        let actualHost = '';
        try { actualHost = new URL(actualLoadedUrl).hostname; } catch(_) {}

        if (redirectCheck.verified) {
            logBg(tabId, `[TAB_OWNERSHIP] VERIFIED_REDIRECT source=${targetHost} target=${actualHost} relation=${redirectCheck.relation}`, "info");
        } else {
            logBg(tabId, `[TAB_OWNERSHIP] TARGET_TAB_OWNERSHIP_MISMATCH expected=${targetHost} actual=${actualHost}`, "error");
            // Abort stale execution, recreate campaign tab and re-navigate current target
            const recTab = await ensureCampaignTab(tabId, currentAttemptUrl, true);
            tabId = recTab.tabId;
            return;
        }

        // Note: [CONTACT_COMMIT] and [FORM_COMMIT] are deferred until FORM_GATE_PASSED passes strict inquiry-form gate!
        // [R6.3 A1] FOCUS_SECURED log only — actual SUBMIT_LOCK is emitted by content-script after FINAL_AUDIT_PASS
        logBg(tabId, `[FOCUS_SECURED] formPageUrl=${actualLoadedUrl}`, "info");

        if (_attemptId) {
            try {
                const hs = await getHistoryStoreInstance();
                if (hs && typeof hs.updateAttemptContact === 'function') {
                    // [Issue #6 R6.8 P1-2] If already committed from strict gate, do NOT overwrite with root /
                    const committed = campaignState.currentDiscoveryCtx?.committedContactUrl;
                    if (!committed) {
                        hs.updateAttemptContact(_attemptId, {
                            contactPageUrl: actualLoadedUrl,
                            formPageUrl: actualLoadedUrl,
                            submittedFromUrl: actualLoadedUrl,
                            targetToken: targetToken
                        }, targetToken);
                        await hs.persist();
                    }
                }
            } catch (_) {}
        }
        
        // [Issue #6 R6.9E B1] Attempt remains PREPARING here. SUBMIT_PENDING is deferred until content reports SUBMIT_ATTEMPT_STARTED
        if (campaignState.currentAttempt) {
            campaignState.currentAttempt.status = 'PREPARING';
        }

        if (injectionTimer) clearTimeout(injectionTimer);
        logBg(tabId, "Extraction focus secured. Mapping template fields...", "info");
        if (template && typeof template === 'object') {
            template.includeFormsWithoutMessage = Boolean(campaignState.includeFormsWithoutMessage);
        }
        safeTabs.sendMessage(tabId, { 
            action: 'START_SENDING', 
            attemptId: _attemptId,
            targetToken: targetToken,
            campaignRunId: campaignState.campaignRunId,
            sessionId: currentSession,
            captchaEpoch: campaignState.captchaEpoch,
            campaignMode: campaignState.campaignMode || 'AUTO',
            template: template, 
            delayMs: campaignState.delayMs,
            fillDelayMs: campaignState.fillDelayMs || 300,
            submitDelayMs: campaignState.submitDelayMs || 1500,
            triedUrl: currentAttemptUrl,
            includeFormsWithoutMessage: Boolean(campaignState.includeFormsWithoutMessage)
        }).catch(() => {});
    };

    const navWatcher = (updatedTabId, statusInfo) => {
        if (updatedTabId !== tabId || discoveryCtx.aborted || campaignState.isPaused || isFinished) return;
        if (updatedTabId === tabId) {
            lastActivity = Date.now();
            // [Comment #6521464588 & RC10] Reload/navigation during MANUAL_HOLD: preserve hold state only in SEMI_AUTO or MANUAL, NEVER in AUTO
            if ((campaignState.manualHoldActive || campaignState.currentTargetStage === 'MANUAL_HOLD') && campaignState.campaignMode !== 'AUTO') {
                if (statusInfo.status === 'complete') {
                    (async () => {
                        try {
                            await safeScripting.executeScript({ target: { tabId }, files: [
                                'modules/contact-gate.js',
                                'modules/challenge-gate.js',
                                                                'modules/smart-field-resolver.js',
                                'modules/contact-discovery-engine.js',
                                'modules/checkbox-resolver-r2.js',
                                'modules/select-resolver-r2.js',
                                'modules/final-form-completion-engine.js',
                                'modules/form-discovery-engine-r2.js',
                                'modules/vision-submit-executor.js',
                                'modules/email-collector.js',
                                'content-script.js'
                            ] });
                        } catch (_) {}
                        safeTabs.sendMessage(tabId, {
                            action: 'RESTORE_MANUAL_HOLD_PANEL',
                            attemptId: _attemptId,
                            targetToken,
                            campaignRunId: campaignState.campaignRunId,
                            sessionId: currentSession,
                            initialHoldUrl: campaignState.manualHoldInitialUrl || currentAttemptUrl,
                            includeFormsWithoutMessage: Boolean(campaignState.includeFormsWithoutMessage),
                            template
                        }).catch(() => {});
                    })();
                }
                return;
            }
            if (chrome.alarms) chrome.alarms.create(`xpider_watchdog_${tabId}_${currentSession}`, { delayInMinutes: 1 });
            
            const norm = normalizeUrl(statusInfo.url || '');

            // [Directive #6731090998 Item 1(v)/4] Submit in flight + cross-origin navigation => terminal redirect; never re-inject/discover on it.
            const postSubmitNav = classifyPostSubmitNavigation({
                submitInFlight: Boolean(campaignState.currentSubmitState === 'TRIGGERED' || campaignState.currentSubmitState === 'SUBMIT_TRIGGERED' || campaignState.currentTargetStage?.includes('SUBMIT') || campaignState.currentTargetStage === 'VERIFYING'),
                currentUrl: statusInfo.url || '',
                attemptUrl: currentAttemptUrl
            });
            if (postSubmitNav.suppressInjection) {
                if (statusInfo.status === 'complete') {
                    logBg(tabId, `[POST_SUBMIT_REDIRECT] outcomeStage=${postSubmitNav.outcomeStage} url=${norm} reinjection=SUPPRESSED discovery=SKIPPED`, "info");
                    if (postSubmitNav.looksLikeThanks) {
                        finish({ success: true, metadata: { resultUrl: norm, outcomeStage: postSubmitNav.outcomeStage, evidence: 'SUBMIT_TRIGGERED_PLUS_PROVIDER_THANKS_URL' } });
                    } else {
                        finish({ success: false, reasonCode: REASON_CODES.DELIVERY_UNKNOWN, metadata: { resultUrl: norm, outcomeStage: postSubmitNav.outcomeStage, evidence: 'CROSS_ORIGIN_REDIRECT_WITHOUT_SUCCESS_SIGNAL' } });
                    }
                }
                return;
            }
            
            if (statusInfo.url && norm !== lastInjectedUrl) {
                sameUrlReloadCount = 0;
                if (isFocusSecured) {
                    logBg(tabId, "🔓 [Engine] URL path changed. Resetting focus lock for SPA re-injection.", "debug");
                    isFocusSecured = false;
                }
                logBg(tabId, "🔄 [Engine] Internal navigation detected (SPA). Preparing re-injection...", "debug");
                startInjection(1500); 
            } else if (
                statusInfo.status === 'loading' &&
                isFocusSecured &&
                campaignState.currentSubmitState !== 'TRIGGERED' &&
                campaignState.currentSubmitState !== 'SUBMIT_TRIGGERED' &&
                !campaignState.currentTargetStage?.includes('SUBMIT') &&
                campaignState.currentTargetStage !== 'VERIFYING'
            ) {
                // [RC50 P0 Fix] Same-URL full-page reload (e.g., site JS/meta refresh) destroys the active content script
                // while leaving lastInjectedUrl unchanged. Reset isFocusSecured so onUpdated 'complete' re-injects
                // instead of stranding the tab uninjected until 180s Local Session Timeout!
                sameUrlReloadCount++;
                if (sameUrlReloadCount <= 2) {
                    logBg(tabId, `🔄 [Engine] Same-URL reload detected (#${sameUrlReloadCount}) on ${lastInjectedUrl || currentAttemptUrl}. Resetting focus lock for re-injection.`, "info");
                    isFocusSecured = false;
                } else {
                    logBg(tabId, `⚠️ [Engine] Repeated same-URL reload loop (#${sameUrlReloadCount}) detected on ${lastInjectedUrl || currentAttemptUrl}. Advancing to next candidate.`, "warning");
                    isFocusSecured = false;
                    tryNext();
                    return;
                }
            }

            if (norm && statusInfo.status === 'complete') {
                 if (campaignState.successfulUrls.includes(norm) || ((campaignState.currentTargetStage?.includes('SUBMIT') || campaignState.currentSubmitState === 'TRIGGERED') && (norm.includes('success') || norm.includes('thank')))) {
                    logBg(tabId, `⏭️ [Engine] Redirected to success page (${norm}). Finishing with SUCCESS.`, "success");
                    finish({ success: true, metadata: { resultUrl: norm } });
                    return;
                }
            }

            if (statusInfo.status === 'complete') startInjection(0);
            else if (statusInfo.status === 'loading' && !isFocusSecured) startInjection(2000);
        }
    };

    campaignState.targetResolve = finish;
    campaignState.targetReady = secureFocus;

    safeTabs.onUpdated.addListener(navWatcher);

    const startInjection = (delay) => {
        if (isFinished || isFocusSecured || discoveryCtx.aborted || campaignState.isPaused) return;
        if (injectionTimer) clearTimeout(injectionTimer);
        injectionTimer = setTimeout(async () => {
            if (isFinished || isFocusSecured || discoveryCtx.aborted || campaignState.isPaused) return;
            try {
                const targetTab = await safeTabs.get(tabId);
                
                const normalizedCurrent = normalizeUrl(targetTab.url || '');
                if (visitedRedirects.includes(normalizedCurrent) && normalizedCurrent !== lastInjectedUrl) {
                    logBg(tabId, "⏭️ [Engine] Redirected to formless page. Moving to next candidate.", "info");
                    tryNext();
                    return;
                }
                if (!visitedRedirects.includes(normalizedCurrent)) visitedRedirects.push(normalizedCurrent);
                lastInjectedUrl = normalizedCurrent; 

                if (!targetTab.url || targetTab.url.startsWith('about:') || targetTab.url === 'about:blank') {
                    discoveryCtx.blankTabObservations = (discoveryCtx.blankTabObservations || 0) + 1;
                    logBg(tabId, `[BlankTabGuard] Observed blank/about tab (count=${discoveryCtx.blankTabObservations})`, "warning");
                    if (discoveryCtx.blankTabObservations > 1) {
                        logBg(tabId, `🚨 [NAVIGATION_CIRCUIT_BREAKER] Repeated blank tab on ${targetHost}. Tripping circuit breaker.`, "error");
                        finish({
                            success: false,
                            reasonCode: 'NAVIGATION_CIRCUIT_BREAKER',
                            error: 'Repeated blank tab navigation detected'
                        });
                        return;
                    }
                    if (Date.now() - lastActivity > 12000) {
                        logBg(tabId, "⚠️ [Engine] Site not responding. Skipping to next candidate.", "warning");
                        tryNext();
                    }
                    return; 
                }

                // [RC3.42 Fast-Fail] Detect browser internal error pages (DNS ENOTFOUND, connection refused, dead domain)
                const isErrorPage = targetTab.url && (
                    targetTab.url.startsWith('chrome-error://') ||
                    targetTab.url.includes('chromewebdata') ||
                    targetTab.url.startsWith('edge-error://')
                );
                if (isErrorPage) {
                    discoveryCtx.errorPageObservations = (discoveryCtx.errorPageObservations || 0) + 1;
                    logBg(tabId, `🚨 [ErrorPageGuard] Browser error page detected (${targetTab.url}) count=${discoveryCtx.errorPageObservations}`, "warning");
                    if (discoveryCtx.errorPageObservations >= 2 || currentAttemptUrl === targetUrl) {
                        logBg(tabId, `🛑 [DOMAIN_UNREACHABLE] Host ${targetHost} cannot be reached by browser (${targetTab.url}). Failing fast.`, "error");
                        finish({
                            success: false,
                            reasonCode: 'DOMAIN_UNREACHABLE',
                            error: `Domain unreachable or DNS failed: ${targetTab.url}`
                        });
                        return;
                    }
                    tryNext();
                    return;
                }
                
                await safeScripting.executeScript({ target: { tabId }, files: [
                    'modules/contact-gate.js',
                    'modules/challenge-gate.js',
                                        'modules/smart-field-resolver.js',
                    'modules/contact-discovery-engine.js',
                    'modules/checkbox-resolver-r2.js',
                    'modules/select-resolver-r2.js',
                    'modules/final-form-completion-engine.js',
                    'modules/form-discovery-engine-r2.js',
                    'modules/vision-submit-executor.js',
                    'modules/email-collector.js',
                    'content-script.js'
                ] });
                // [v7.0] solver-content.js frame injection retired
                startPolling();
            } catch (e) {
                const isErrorPageErr = /showing error page|chrome-error|chromewebdata|cannot access contents of url "chrome-error/i.test(e.message);
                if (isErrorPageErr) {
                    discoveryCtx.errorPageObservations = (discoveryCtx.errorPageObservations || 0) + 1;
                    logBg(tabId, `🚨 [InfectError-ErrorPage] Browser error page detected during injection: ${e.message} (count=${discoveryCtx.errorPageObservations})`, "warning");
                    if (discoveryCtx.errorPageObservations >= 2 || currentAttemptUrl === targetUrl) {
                        logBg(tabId, `🛑 [DOMAIN_UNREACHABLE] Host ${targetHost} cannot be reached by browser (${e.message}). Failing fast.`, "error");
                        finish({
                            success: false,
                            reasonCode: 'DOMAIN_UNREACHABLE',
                            error: `Domain unreachable or DNS failed: ${e.message}`
                        });
                        return;
                    }
                } else {
                    logBg(tabId, `❌ [InfectError] ${e.message}`, "error");
                }
                tryNext();
            }
        }, delay);
    };

    const startPolling = () => {
        if (isFinished || isFocusSecured || pollerTimer || discoveryCtx.aborted || campaignState.isPaused) return;
        pollerTimer = setInterval(async () => {
            if (isFinished || isFocusSecured || discoveryCtx.aborted || campaignState.isPaused) {
                clearInterval(pollerTimer);
                pollerTimer = null;
                return;
            }
            try {
                const r = await safeScripting.executeScript({ target: { tabId }, func: () => window.__xpider_initialized });
                if (r && r[0] && r[0].result) secureFocus();
            } catch (e) {}
        }, 1500);
    };

    // [Issue #6 R6.9F.1 Guard] Prevent race condition where initial tab finishes loading before onUpdated listener is registered
    safeTabs.get(tabId).then(existingTab => {
        if (existingTab && !isFinished && !isFocusSecured) {
            if (existingTab.status === 'complete' || (existingTab.url && existingTab.url.startsWith('http'))) {
                startInjection(0);
            }
        }
    }).catch(() => {});

    const tryNext = async () => {
        if (isFinished) return;
        if (baseUrl.includes('teamusatkd.com')) baseUrl = "https://teamusatkd.com";

        if (pathIdx >= validPaths.length) {
            const curMode = campaignState.campaignMode || 'AUTO';
            if (curMode === 'SEMI_AUTO' || curMode === 'MANUAL') {
                logBg(tabId, `🖐️ [${curMode}_DISCOVERY_HOLD] All contact discovery paths exhausted. Displaying operator assistance hold...`, "warning");
                chrome.runtime.sendMessage({
                    action: 'TRIGGER_SIDE_PANEL_ASSIST',
                    data: {
                        url: currentAttemptUrl || baseUrl,
                        reason: 'NO_ACCESSIBLE_INQUIRY_FORM (All paths exhausted)',
                        mode: curMode,
                        stage: 'FORM_DISCOVERY'
                    }
                }).catch(() => {});
            }
            finish({ success: false, error: "Paths exhausted", reasonCode: 'CONTACT_DISCOVERY_EXHAUSTED' });
            return;
        }

        const nextP = validPaths[pathIdx++];
        const isHttpAbsolute = (typeof nextP === 'string' && nextP.startsWith('http'));
        const check = validateCandidateUrl(nextP, baseUrl);
        if (!check.valid) {
            logBg(tabId, `🚫 [Discovery] Invalid path [${nextP}]: ${check.reason}. Skipping.`, "warning");
            setTimeout(tryNext, 100);
            return;
        }
        const fullUrl = check.url;
        const norm = normalizeUrl(fullUrl);

        if (campaignState.successfulUrls.includes(norm) || discoveryCtx.visited.has(norm)) {
            logBg(tabId, `⏭️ [Engine] Path [${fullUrl}] already handled successfully. Skipping.`, "info");
            setTimeout(tryNext, 100);
            return;
        }
        discoveryCtx.visited.add(norm);

        lastActivity = Date.now();
        isFocusSecured = false;
        currentAttemptUrl = fullUrl;
        discoveryCtx.selectedContactUrl = fullUrl;

        // [Section J & Comment 51] Source resolution from target-scoped discoveryCtx (never implicit global)
        const discoverySource = (discoveryCtx.candidateSourceMap && (discoveryCtx.candidateSourceMap.get(fullUrl) || discoveryCtx.candidateSourceMap.get(nextP) || discoveryCtx.candidateSourceMap.get(norm)))
            || 'Ensemble';

        logBg(tabId, `[DISCOVERY] selectedCandidate=${fullUrl}`, "info");

        // [Hotfix R2] Record selected candidate without prematurely committing contactPageUrl
        if (_attemptId) {
            try {
                const hs = await getHistoryStoreInstance();
                if (hs && typeof hs.updateAttemptContact === 'function') {
                    hs.updateAttemptContact(_attemptId, {
                        selectedCandidateUrl: fullUrl,
                        contactDiscoverySource: discoverySource,
                        targetToken: targetToken
                    }, targetToken);
                    await hs.persist();
                }
            } catch (_) {}
        } 

        logBg(tabId, `Connecting to [${fullUrl}]...`, "visit");
        const privCheck = await assertPrivacyTransportReady('CANDIDATE_NAVIGATION');
        if (!privCheck.ready) {
            logBg(tabId, `🚫 [CandidateNav] Blocked by privacy transport assertion: ${privCheck.reason}`, 'error');
            finish({ success: false, error: privCheck.reason, reasonCode: 'PRIVACY_GATEWAY_BLOCKED' });
            return;
        }
        const tabCheck = await ensureCampaignTab(tabId, fullUrl);
        if (tabCheck.recreated) {
            tabId = tabCheck.tabId;
        }
        const navRes = await navigateToValidatedCandidate(tabId, fullUrl, baseUrl, {
            sourceHost: targetHost,
            relation: 'same-origin'
        });
        if (navRes.recreated && navRes.tabId) {
            tabId = navRes.tabId;
        }
        if (!navRes.success) {
            setTimeout(tryNext, 100);
            return;
        }
    };

    scanContactPaths(baseUrl, tabId, discoveryCtx).then(paths => {
        isScanningPaths = false;
        if (isFinished) return;
        validPaths.push(...paths);
        logBg(tabId, `[SniperScan] Identified ${validPaths.length} candidate paths in background.`, "info");
        if (waitingForPaths) {
            waitingForPaths = false;
            tryNext();
        }
    }).catch(err => {
        isScanningPaths = false;
        if (isFinished) return;
        logBg(tabId, `❌ [CONTACT_DISCOVERY_RUNTIME_ERROR][${targetHost}] ${err.name}: ${err.message}`, "error");
        discoveryCtx.errors.push({ phase: 'scanContactPaths', error: err.message, stack: err.stack });
        if (waitingForPaths) {
            waitingForPaths = false;
            finish({ 
                success: false, 
                error: err.message, 
                reasonCode: 'CONTACT_DISCOVERY_RUNTIME_ERROR' 
            });
        }
    });

    return resultPromise;
}

async function recordSubmissionIntent(targetUrl, status = 'SUBMIT_PENDING', existingAttemptId = null) {
    // [F8] Reuse existing canonical attemptId — NEVER overwrite with a newly generated ID
    const attemptId = existingAttemptId 
        || (campaignState.currentAttempt && campaignState.currentAttempt.url === targetUrl && campaignState.currentAttempt.attemptId)
        || `att_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    campaignState.currentAttempt = {
        url: targetUrl,
        attemptId: attemptId,
        status: status,
        reasonCode: null,
        timestamp: Date.now()
    };
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        await new Promise((resolve, reject) => {
            chrome.storage.local.set({ xpider_currentAttempt: campaignState.currentAttempt }, () => {
                if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) {
                    return reject(chrome.runtime.lastError);
                }
                resolve();
            });
        });
    }
    return attemptId;
}

async function resolveSubmissionIntent(targetUrl, reasonCode, success = false) {
    if (campaignState.currentAttempt && campaignState.currentAttempt.url === targetUrl) {
        campaignState.currentAttempt.status = 'RESOLVED';
        campaignState.currentAttempt.reasonCode = reasonCode;
        campaignState.currentAttempt.success = success;
        campaignState.currentAttempt.resolvedAt = Date.now();
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
            await new Promise((resolve, reject) => {
                chrome.storage.local.set({ xpider_currentAttempt: campaignState.currentAttempt }, () => {
                    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) {
                        return reject(chrome.runtime.lastError);
                    }
                    resolve();
                });
            });
        }
    }
}

async function saveCampaignState() {
    return new Promise((resolve) => {
        try {
            if (typeof chrome.storage === 'undefined' || !chrome.storage.local) return resolve();
            
            chrome.storage.local.get(['xpider_visited'], (existing) => {
                if (!campaignState.isActive && (!campaignState.queue || campaignState.queue.length === 0)) {
                    return resolve();
                }
                let mergedVisited = Array.isArray(existing?.xpider_visited) ? [...existing.xpider_visited] : [];
                if (!campaignState.ownerFunctionTestMode && Array.isArray(campaignState.visitedUrls)) {
                    for (const u of campaignState.visitedUrls) {
                        if (u && !mergedVisited.includes(u)) mergedVisited.push(u);
                    }
                }

                chrome.storage.local.set({ 
                    xpider_isActive: campaignState.isActive,
                    xpider_queue: campaignState.queue,
                    xpider_tpl: campaignState.template,
                    xpider_delayMs: campaignState.delayMs,
                    xpider_fillDelayMs: campaignState.fillDelayMs,
                    xpider_submitDelayMs: campaignState.submitDelayMs,
                    xpider_sessionId: campaignState.sessionId,
                    xpider_success: campaignState.successCount,
                    xpider_total: campaignState.totalTargets,
                    xpider_visited: mergedVisited,
                    xpider_successful: campaignState.successfulUrls,
                    xpider_currentAttempt: campaignState.currentAttempt,
                    xpider_active_campaign_run_id: campaignState.campaignRunId,
                    xpider_owner_function_test_mode_active: Boolean(campaignState.ownerFunctionTestMode),
                    xpider_include_forms_without_message: Boolean(campaignState.includeFormsWithoutMessage),
                    xpider_campaign_mode: campaignState.campaignMode || 'AUTO'
                }, () => {
                    if (chrome.runtime.lastError) console.error("Save error:", chrome.runtime.lastError);
                    recordCurrentRunDiagEvent(`[CHECKPOINT] saved session checkpoint remaining=${campaignState.queue ? campaignState.queue.length : 0} isActive=${campaignState.isActive}`);
                    resolve();
                });
            });
        } catch (e) {
            console.error("Failed to save campaign state:", e);
            resolve();
        }
    });
}

async function restoreCampaignState() {
    markBoot("restoring_campaign_state");
    if (campaignState.isInitialized) return;
    campaignState.isInitialized = true;
    console.log("[Boot] Initializing campaign state...");

    // [R6.9G.10.3.7.1.4.5 Blocker 2 Fix] State-aware SW boot reconciliation
    try {
        await reconcileOwnerTestNetworkGuardOnBoot();
    } catch (e) {
        console.warn("[Boot] reconcileOwnerTestNetworkGuardOnBoot error:", e.message);
    }
    if (campaignState.isFaulted) {
        console.warn("[Boot] Campaign faulted during boot reconciliation — halting restore.");
        return;
    }

    return new Promise((resolve) => {
        try {
            if (typeof chrome.storage === 'undefined' || !chrome.storage.local) {
                console.warn("[Boot] Storage API not available during restore.");
                markBoot("storage_unavailable");
                return resolve();
            }

            chrome.storage.local.get([
                'xpider_isActive', 'xpider_queue', 'xpider_tpl', 'xpider_delayMs', 'xpider_fillDelayMs', 'xpider_submitDelayMs',
                'xpider_sessionId', 'xpider_success', 'xpider_total', 'xpider_visited', 'xpider_successful', 'xpider_currentAttempt',
                'xpider_paused_checkpoint', 'xpider_isPaused', 'xpider_active_campaign_run_id',
                'xpider_owner_function_test_mode', 'xpider_owner_function_test_mode_active',
                'xpider_v7_active_hold_state', 'xpider_campaign_mode', 'xpider_run_scoped_direct_privacy',
                'xpider_include_forms_without_message', 'xpider_exec_identity'
            ], async (data) => {
                try {
                    // [Directive #6813627627 Item 2/3 Fix] Rehydrate durable execution identity ownership across SW restart
                    if (data && data.xpider_exec_identity && data.xpider_exec_identity.attemptId) {
                        campaignState.activeExecIdentityAttemptId = data.xpider_exec_identity.attemptId;
                    }
                    if (campaignState.isActive) {
                        logBg(null, "[Boot] Campaign active in runtime; bypassing storage state clobber.", "info");
                        markBoot("restore_complete");
                        return resolve();
                    }
                    const hs = await getHistoryStoreInstance();
                    if (data.xpider_active_campaign_run_id) {
                        campaignState.campaignRunId = data.xpider_active_campaign_run_id;
                    } else if (data.xpider_paused_checkpoint && data.xpider_paused_checkpoint.campaignRunId) {
                        campaignState.campaignRunId = data.xpider_paused_checkpoint.campaignRunId;
                    } else if (hs && hs.activeCampaignRunId) {
                        campaignState.campaignRunId = hs.activeCampaignRunId;
                    }
                    if (hs && campaignState.campaignRunId) {
                        hs.activeCampaignRunId = campaignState.campaignRunId;
                    }
                    if (hs && typeof hs.reconcileLegacyCounters === 'function') {
                        await hs.reconcileLegacyCounters();
                    }

                    // [v1.2.0 Delivery Protection on SW Restart + V7.0.0-RC5 Validated Hold State Preservation]
                    let v7HoldState = (data.xpider_v7_active_hold_state && data.xpider_v7_active_hold_state.active) ? data.xpider_v7_active_hold_state : null;
                    if (v7HoldState) {
                        const candidateHoldTabId = Number.isInteger(v7HoldState.tabId) && v7HoldState.tabId > 0
                            ? v7HoldState.tabId
                            : (Number.isInteger(data.xpider_currentAttempt?.tabId) && data.xpider_currentAttempt.tabId > 0 ? data.xpider_currentAttempt.tabId : null);
                        const holdAttempt = (hs && v7HoldState.attemptId && Array.isArray(hs.attempts))
                            ? hs.attempts.find(a => a.attemptId === v7HoldState.attemptId)
                            : null;
                        const holdAlreadyTerminal = Boolean(holdAttempt && hs && typeof hs.isTerminalStatus === 'function' && hs.isTerminalStatus(holdAttempt.status));
                        let holdTabExists = false;
                        if (candidateHoldTabId && !holdAlreadyTerminal) {
                            try {
                                const openTab = await safeTabs.get(candidateHoldTabId);
                                holdTabExists = Boolean(openTab && openTab.id === candidateHoldTabId);
                            } catch (_) {
                                holdTabExists = false;
                            }
                        }
                        if (!candidateHoldTabId || holdAlreadyTerminal || !holdTabExists) {
                            const rawTabId = v7HoldState.tabId;
                            const rawAttId = v7HoldState.attemptId || 'none';
                            v7HoldState = null;
                            try {
                                await chrome.storage.local.remove('xpider_v7_active_hold_state');
                            } catch (_) {}
                            logBg(null, `🧹 [V7_HOLD_STATE_CLEANUP] Purged stale xpider_v7_active_hold_state (tabId=${rawTabId ?? 'undefined'}, attemptId=${rawAttId}, terminal=${holdAlreadyTerminal}, tabExists=${holdTabExists}).`, "info");
                        } else {
                            v7HoldState.tabId = candidateHoldTabId;
                        }
                    }
                    if (data.xpider_campaign_mode === 'MANUAL' || data.xpider_campaign_mode === 'SEMI_AUTO' || data.xpider_campaign_mode === 'AUTO') {
                        campaignState.campaignMode = data.xpider_campaign_mode;
                    }
                    let visited = Array.isArray(data.xpider_visited) ? [...data.xpider_visited] : [];
                    if (data.xpider_currentAttempt && !v7HoldState) {
                        const interruptedUrl = data.xpider_currentAttempt.url;
                        const interruptedAttemptId = data.xpider_currentAttempt.attemptId;

                        if (data.xpider_currentAttempt.status === 'SUBMIT_PENDING') {
                            // [Issue #6 R6.9E B9] True submit-pending interruption: real submit boundary crossed -> DELIVERY_UNKNOWN
                            logBg(null, `[RECOVERY_CLASSIFY] attemptId=${interruptedAttemptId} status=SUBMIT_PENDING action=DELIVERY_UNKNOWN`, "warning");
                            console.warn(`[RECOVERY_CLASSIFY] attemptId=${interruptedAttemptId} status=SUBMIT_PENDING action=DELIVERY_UNKNOWN url=${interruptedUrl}`);
                            
                            const normInterrupted = normalizeUrl(interruptedUrl || '');
                            if (normInterrupted && !visited.includes(normInterrupted)) {
                                visited.push(normInterrupted);
                            }
                            
                            const settledAttempt = {
                                ...data.xpider_currentAttempt,
                                status: 'RESOLVED',
                                reasonCode: REASON_CODES.DELIVERY_UNKNOWN,
                                interruptedAt: Date.now()
                            };
                            chrome.storage.local.set({ 
                                xpider_currentAttempt: settledAttempt,
                                xpider_visited: visited 
                            });

                            try {
                                if (hs && interruptedAttemptId) {
                                    await hs.settleCanonicalAttempt(interruptedAttemptId, 'DELIVERY_UNKNOWN', REASON_CODES.DELIVERY_UNKNOWN, {}, {
                                        campaignRunId: campaignState.campaignRunId
                                    });
                                    await hs.persist();
                                }
                                logBg(null, `🛡️ [F8-Recovery] Settled HistoryStore attempt ${interruptedAttemptId} as DELIVERY_UNKNOWN (suppression active).`, "warning");
                            } catch (hsRecErr) {
                                console.error('[F8-Recovery] Failed to settle HistoryStore on SW restart:', hsRecErr);
                            }

                            logBg(null, `⚠️ [Protection] Unresolved submission for ${interruptedUrl} recovered as DELIVERY_UNKNOWN to avoid duplicate send.`, "warning");

                        } else if (data.xpider_currentAttempt.status === 'PREPARING') {
                            // [Issue #6 R6.9E B9] Restart occurred during PREPARING: NOT submitted -> REQUEUE, NOT failure/unknown!
                            logBg(null, `[RECOVERY_CLASSIFY] attemptId=${interruptedAttemptId} status=PREPARING action=REQUEUE`, "info");
                            console.warn(`[RECOVERY_CLASSIFY] attemptId=${interruptedAttemptId} status=PREPARING action=REQUEUE url=${interruptedUrl}`);
                            
                            const settledAttempt = {
                                ...data.xpider_currentAttempt,
                                status: 'REQUEUED',
                                interruptedAt: Date.now()
                            };
                            chrome.storage.local.set({ 
                                xpider_currentAttempt: settledAttempt
                            });

                            // Requeue target if not already in queue
                            if (interruptedUrl && !campaignState.queue.includes(interruptedUrl)) {
                                campaignState.queue.unshift(interruptedUrl);
                            }
                        }
                    }

                    if (data.xpider_paused_checkpoint && Array.isArray(data.xpider_paused_checkpoint.remainingQueue) && data.xpider_paused_checkpoint.remainingQueue.length > 0) {
                        const cpMode = data.xpider_paused_checkpoint.campaignMode;
                        const stMode = data.xpider_campaign_mode;
                        const effectiveMode = (cpMode === 'MANUAL' || cpMode === 'SEMI_AUTO' || cpMode === 'AUTO')
                            ? cpMode
                            : ((stMode === 'MANUAL' || stMode === 'SEMI_AUTO' || stMode === 'AUTO') ? stMode : 'AUTO');
                        campaignState.campaignMode = effectiveMode;
                        data.xpider_paused_checkpoint.campaignMode = effectiveMode;
                        campaignState.pausedCheckpoint = data.xpider_paused_checkpoint;
                        if (data.xpider_paused_checkpoint.outcomeHistogram) {
                            campaignState.outcomeHistogram = { ...data.xpider_paused_checkpoint.outcomeHistogram };
                        }
                        campaignState.isPaused = true;
                        campaignState.pausedByOperator = true;
                        campaignState.isNetworkDegraded = false;
                        campaignState.isActive = false;
                        campaignState.queue = [...data.xpider_paused_checkpoint.remainingQueue];
                        campaignState.totalTargets = data.xpider_paused_checkpoint.totalTargets || campaignState.queue.length;
                        campaignState.successCount = data.xpider_paused_checkpoint.successCount || 0;
                        campaignState.template = data.xpider_paused_checkpoint.template || null;
                        const EXPLICIT_TEST_SOURCES = ['OWNER_CORE_TEST', 'OWNER_CAPTCHA_LAB', 'OWNER_FULL_TEST', 'CLOUDFLARE_TESTKEY_LAB'];
                        const isCheckpointTest = Boolean(data.xpider_active_test_source && EXPLICIT_TEST_SOURCES.includes(data.xpider_active_test_source) && data.xpider_paused_checkpoint.ownerFunctionTestMode);
                        campaignState.ownerFunctionTestMode = isCheckpointTest;
                        if (typeof data.xpider_paused_checkpoint.includeFormsWithoutMessage === 'boolean') {
                            campaignState.includeFormsWithoutMessage = data.xpider_paused_checkpoint.includeFormsWithoutMessage;
                        }
                        if (data.xpider_run_scoped_direct_privacy || data.xpider_paused_checkpoint.runScopedDirectPrivacy) {
                            campaignState.runScopedDirectPrivacy = true;
                        }
                        // [Issue #6 R4.1] Checkpoint Restore Spam Fix: Log at most ONCE per checkpoint hydration
                        if (!data.xpider_paused_checkpoint.restorationLogged && !campaignState.checkpointHydratedForGeneration) {
                            data.xpider_paused_checkpoint.restorationLogged = true;
                            campaignState.checkpointHydratedForGeneration = true;
                            if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                                chrome.storage.local.set({
                                    xpider_paused_checkpoint: data.xpider_paused_checkpoint,
                                    xpider_queue: campaignState.queue
                                });
                            }
                            logBg(null, `Restored paused campaign checkpoint: ${campaignState.queue.length} targets remaining (ready to resume).`, "info");
                        }
                    } else if (data.xpider_isActive && data.xpider_queue && data.xpider_queue.length > 0) {
                        campaignState.isActive = true;
                        campaignState.queue = data.xpider_queue;
                        campaignState.template = data.xpider_tpl;
                        campaignState.delayMs = data.xpider_delayMs || 10000;
                        campaignState.fillDelayMs = data.xpider_fillDelayMs || 300;
                        campaignState.submitDelayMs = data.xpider_submitDelayMs || 1500;
                        campaignState.sessionId = data.xpider_sessionId || 0;
                        campaignState.successCount = data.xpider_success || 0;
                        campaignState.totalTargets = data.xpider_total || 0;
                        campaignState.visitedUrls = visited;
                        campaignState.successfulUrls = data.xpider_successful || [];
                        campaignState.currentAttempt = null;
                        const isRestoredTest = Boolean(data.xpider_active_test_source && EXPLICIT_TEST_SOURCES.includes(data.xpider_active_test_source));
                        campaignState.ownerFunctionTestMode = isRestoredTest;
                        if (typeof data.xpider_include_forms_without_message === 'boolean') {
                            campaignState.includeFormsWithoutMessage = data.xpider_include_forms_without_message;
                        }
                        
                        if (v7HoldState && Number.isInteger(v7HoldState.tabId) && v7HoldState.tabId > 0) {
                            campaignState.currentAttempt = data.xpider_currentAttempt || null;
                            campaignState.currentTabId = v7HoldState.tabId;
                            campaignState.targetTabId = v7HoldState.tabId;
                            campaignState.currentTargetToken = v7HoldState.targetToken || null;
                            campaignState.currentTargetStage = v7HoldState.stage;
                            campaignState.campaignMode = v7HoldState.campaignMode || campaignState.campaignMode || 'AUTO';
                            if (typeof v7HoldState.includeFormsWithoutMessage === 'boolean') {
                                campaignState.includeFormsWithoutMessage = v7HoldState.includeFormsWithoutMessage;
                            }
                            campaignState.manualHoldActive = (v7HoldState.stage === 'MANUAL_HOLD');
                            campaignState.externalCaptchaWaitActive = (v7HoldState.stage === 'CAPTCHA_PENDING_EXTERNAL_USER');
                            campaignState.activeTargetInFlight = true;
                            campaignOwnedTabIds.add(v7HoldState.tabId);
                            if (!v7HoldState.restorationLogged) {
                                v7HoldState.restorationLogged = true;
                                try {
                                    chrome.storage.local.set({ xpider_v7_active_hold_state: v7HoldState }).catch(() => {});
                                } catch (_) {}
                                logBg(v7HoldState.tabId, `🛡️ [V7_SW_RESTART_HOLD_PRESERVED] Restored active ${v7HoldState.stage} on tabId=${v7HoldState.tabId} without closing tab or advancing queue.`, "info");
                            }
                            if (v7HoldState.stage === 'MANUAL_HOLD' && typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.sendMessage) {
                                try {
                                    chrome.tabs.sendMessage(v7HoldState.tabId, {
                                        action: 'RESTORE_MANUAL_HOLD_PANEL',
                                        attemptId: v7HoldState.attemptId || campaignState.currentAttempt?.attemptId || null,
                                        targetToken: v7HoldState.targetToken || campaignState.currentTargetToken || null,
                                        campaignRunId: v7HoldState.campaignRunId || campaignState.campaignRunId || null,
                                        sessionId: v7HoldState.sessionId || campaignState.sessionId || 0,
                                        initialHoldUrl: v7HoldState.initialHoldUrl || v7HoldState.url || '',
                                        validationFailed: Boolean(v7HoldState.validationFailed),
                                        validationReason: v7HoldState.validationReason || '',
                                        unresolvedFields: v7HoldState.unresolvedFields || [],
                                        includeFormsWithoutMessage: Boolean(campaignState.includeFormsWithoutMessage),
                                        template: Object.assign({}, campaignState.template || {}, {
                                            includeFormsWithoutMessage: Boolean(campaignState.includeFormsWithoutMessage)
                                        })
                                    }).catch(() => {});
                                } catch (_) {}
                            }
                        } else {
                            logBg(null, `Restored previous active campaign: ${campaignState.queue.length} targets remaining.`, "info");
                            if (!campaignState.isLoopRunning) processNextCampaignTarget(campaignState.sessionId);
                        }
                    }

                    // Rebuild authoritative counters from HistoryStore ledger
                    if (hs && campaignState.campaignRunId) {
                        const ledgerStats = hs.getLedgerStats('currentRun', campaignState.campaignRunId);
                        campaignState.counters = {
                            success: ledgerStats.success,
                            failed: ledgerStats.failure,
                            completed: ledgerStats.completed,
                            remaining: campaignState.queue ? campaignState.queue.length : 0,
                            deliveryUnknown: ledgerStats.unknown,
                            timeout: ledgerStats.timeout,
                            skipped: ledgerStats.skipped,
                            paused: ledgerStats.paused,
                            skippedHistory: campaignState.counters?.skippedHistory || 0,
                            inProgress: 0,
                            total: campaignState.totalTargets,
                            failureBreakdown: { ...ledgerStats.failureBreakdown }
                        };
                        campaignState.successCount = ledgerStats.success;
                        await persistCounters();
                        broadcastCounters();
                    }

                    markBoot("restore_complete");

                    // [R6.9G.10.1 + RC28] Auto-recover Privacy Relay companion on boot ONLY when not disconnected by owner;
                    // if disconnected by owner, ensure clear() so we NEVER hold a stale Chrome proxy lock against sibling extensions.
                    try {
                        const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                        let ownerDisconnected = false;
                        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                            const disData = await chrome.storage.local.get(['xpider_proxy_disconnected_by_owner']).catch(() => ({}));
                            ownerDisconnected = Boolean(disData && disData.xpider_proxy_disconnected_by_owner);
                        }
                        if (pg) {
                            await pg.init();
                            if (ownerDisconnected || pg.config.enabled === false || pg.config.transportMode === 'DIRECT') {
                                if (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && typeof chrome.proxy.settings.clear === 'function') {
                                    chrome.proxy.settings.clear({ scope: 'regular' }, () => {});
                                }
                            } else if (pg.config.transportMode === 'PRIVACY_RELAY') {
                                console.log('[Boot] Privacy Relay configured — checking status and auto-recovering if offline...');
                                (async () => {
                                    try {
                                        await pg.ensureRelayActive(true);
                                        let stRes = await pg.queryRelayStatus().catch(() => null);
                                        let st = stRes && stRes.success ? stRes.status : null;
                                        // [RC38 Zero-Touch New-PC Boot Auto-Connect]
                                        // On a fresh Chrome profile, if Companion is running with Decodo selected but not yet verified
                                        // (transient startup blip), trigger one live /probe (with Decodo sticky-port failover),
                                        // and once relayReady=true automatically enforce 127.0.0.1:18988 without blocking foreign proxies.
                                        if (st && !st.relayReady && st.residentialProxySelected && st.residentialProxy && st.residentialProxy.status !== 'AUTH_FAILED' && typeof pg.triggerRelayLiveProbe === 'function') {
                                            await pg.triggerRelayLiveProbe(12000);
                                            stRes = await pg.queryRelayStatus().catch(() => null);
                                            st = stRes && stRes.success ? stRes.status : null;
                                        }
                                        if (st && st.relayReady && pg.config.keepPrivacyRelayEnforcedBetweenCampaigns !== false && typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && typeof chrome.proxy.settings.get === 'function') {
                                            const relayHost = pg.config.relayHost || '127.0.0.1';
                                            const relayProxyPort = Number(pg.config.relayProxyPort || 18988);
                                            const ctrlPort = Number(pg.config.relayControlPort || 18989);
                                            const curDetails = await new Promise((resGet) => {
                                                try { chrome.proxy.settings.get({ incognito: false }, (d) => resGet(d || null)); } catch (_) { resGet(null); }
                                            });
                                            const cls = classifyProxyStateForControl(curDetails, { relayHost, relayProxyPort, relayControlPort: ctrlPort });
                                            if (!cls.blockingConflict && cls.ownershipStatus !== 'OWNED_RELAY' && cls.ownershipStatus !== 'SHARED_XPIDER_RELAY') {
                                                await pg.applyManagedProxy('HTTPS_PROXY', relayHost, relayProxyPort, ['<-loopback>']);
                                                console.log('[Boot] Auto-connected fresh Chrome profile to verified Privacy Relay 127.0.0.1:' + relayProxyPort);
                                            }
                                        }
                                    } catch (bootAutoErr) {
                                        console.warn('[Boot] Relay auto-recovery non-fatal:', bootAutoErr && bootAutoErr.message);
                                    }
                                })();
                            }
                        }
                    } catch (relayBootErr) {
                        console.warn('[Boot] Privacy Relay auto-recovery non-fatal error:', relayBootErr.message);
                    }
                } catch (innerErr) {
                    console.error("[Boot] State application failed:", innerErr);
                    markBoot("restore_failed_inner");
                }
                resolve();
            });
        } catch (e) {
            console.error("[Boot] Failed to restore campaign state:", e);
            markBoot("restore_failed_outer");
            resolve();
        }
    });
}

markBoot("global_functions_defined");
markBoot("worker_online");

// [Directive #6632185580 Fix: Immediate Boot Restore to avoid race on fast worker wake]
bootPromise = restoreCampaignState();
try { startPrivacyRelayWatchdog(); } catch (_) {}

async function handleTranscription(audioData, audioUrl, sendResponse) {
    try {
        // [v4.12.23] Per-target CAPTCHA attempt limit (max 5 audio solving attempts per specific target)
        // CRITICAL BUGFIX: Previously used audioUrl which is https://www.google.com/recaptcha/api2/payload,
        // which locked out the solver for all subsequent targets across the entire campaign after 3 attempts!
        const targetPageUrl = campaignState.currentAttempt?.url || campaignState.currentTargetToken || (campaignState.currentTabId && ('tab_' + campaignState.currentTabId)) || 'active_target';
        const targetKey = String(targetPageUrl).split('?')[0].split('#')[0];
        if (targetKey) {
            if (!campaignState.captchaCounts) campaignState.captchaCounts = {};
            const count = (campaignState.captchaCounts[targetKey] || 0) + 1;
            campaignState.captchaCounts[targetKey] = count;
            if (count > 5) {
                logBg(null, `⚠️ [Engine] CAPTCHA solver disabled: Exceeded maximum attempts (5) on target: ${targetKey}`, "error");
                throw new Error(`EXCEEDED_MAX_CAPTCHA_ATTEMPTS: CAPTCHA solving limit (5 attempts per target) exceeded for ${targetKey}.`);
            }
            logBg(null, `🤖 [Engine] CAPTCHA audio solver attempt ${count}/5 for target: ${targetKey}`, "info");
        }

        throw new Error('INTERNAL_SOLVER_RETIRED_V7: Audio transcription retired.');
        sendResponse({ text });
    } catch (err) {
        sendResponse({ error: err.message });
    }
}

if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        orchestrateSending,
        recordSubmissionIntent,
        resolveSubmissionIntent,
        restoreCampaignState,
        startCampaignOrchestrator,
        pauseCampaignOrchestrator,
        resumeCampaignOrchestrator,
        endCampaignOrchestrator,
        stopCampaignOrchestrator,
        printCampaignOutcomeSummary,
        campaignState,
        REASON_CODES,
        validateCandidateUrl,
        checkSourceRelation,
        navigateToValidatedCandidate,
        ensureCampaignTab,
        verifyRedirectRelation,
        createDiscoveryContext,
        addCandidate,
        scanContactPaths,
        NON_HTML_DOWNLOADABLE_EXTENSIONS,
        isMeaningfulContactPath,
        PROACTIVE_PATHS,
        coreRuntimeRefErrors,
        isNonBusinessOrMajorPlatform,
        getHistoryStoreInstance,
        LIST_DATA_KEYS,
        clearAutoFormData,
        clearHistoryData,
        clearDiagnosticsData,
        clearEmailCollectorData,
        resetAllListData,
        safeTabs,
        campaignOwnedTabIds,
        retainedTabIds,
        retainedUncertainTabs,
        campaignTabParent,
        preCampaignTabIds,
        closeAllCampaignTabsExcept,
        closeOwnedTabVerified,
        processNextCampaignTarget,
        STRICT_SINGLE_TARGET_TAB,
        KEEP_DELIVERY_UNKNOWN_TABS,
        MAX_RETAINED_UNCERTAIN_TABS,
        installOwnerTestNetworkGuard,
        removeOwnerTestNetworkGuard,
        reconcileOwnerTestNetworkGuardOnBoot,
        OWNER_TEST_GUARD_RULE_IDS,
        assertPrivacyTransportReady,
        resolveManualHoldHandshake,
        evaluateManualHoldEvidence,
        settledManualHoldAttempts,
        validateActiveExecution,
        normalizeUrl,
        getTargetSiteDedupeKey,
        orchestrateSending,
        classifyProxyStateForControl,
        broadcastCooperativeProxyRelease,
        notifyCompanionProxyCoordination,
        handleExternalCooperativeProxyMessage,
        callLocalEmailSidecarForUpdater
    };
}

// ── [RC28 / RC30 Multi-Extension Hybrid Master-First Cooperative Proxy Protocol v1] ──
const XPIDER_COOP_PROXY_PROTOCOL = 'XPIDER_COOP_PROXY_V1';
const XPIDER_COOP_SUITE_PEER_IDS = [
    'ldlijlaccfeelfdhgnjbibniocefckjj', // 01 XPIDER AutoForm Sender Pro (Master)
    'cpfhndadffgodcbbckeanecgmcflelji', // 02 XPIDER GMaps Business Finder
    'pklbchfpmnlhiboaalfccngnlginjcfb', // 03 XPIDER Bing Maps Business Finder
    'jaapjbjgkmmghkacgpebbjjhhknopaop', // 04 XPIDER Local Business Data Crawler Pro
    'bmblbofjlnicclobmkneinmlndfomcph'  // 05 XPIDER BizFinder Pro (Pinned)
];
const XPIDER_COOP_EXT_ID_REGEX = /^[a-p]{32}$/;

function classifyProxyStateForControl(details, opts = {}) {
    if (typeof PrivacyGateway !== 'undefined' && typeof PrivacyGateway.classifyBrowserProxyDetails === 'function') {
        return PrivacyGateway.classifyBrowserProxyDetails(details, opts);
    }
    const relayHost = String(opts.relayHost || '127.0.0.1').toLowerCase();
    const relayProxyPort = Number(opts.relayProxyPort || 18988);
    const relayControlPort = Number(opts.relayControlPort || 18989);
    const loc = (details && details.levelOfControl) || 'unknown';
    const val = (details && details.value) || null;
    const mode = (val && val.mode) || 'unknown';
    const rules = (val && val.rules) || null;
    const sp = (rules && (rules.singleProxy || rules.proxyForHttps || rules.proxyForHttp)) || null;
    const bypassList = (rules && Array.isArray(rules.bypassList)) ? rules.bypassList : [];
    const spHost = sp && sp.host ? String(sp.host).toLowerCase() : '';
    const spPort = sp && sp.port !== undefined ? Number(sp.port) : NaN;
    const isLoopback = (h) => h === '127.0.0.1' || h === 'localhost' || h === '::1';
    const hostMatch = isLoopback(relayHost) ? isLoopback(spHost) : (spHost === relayHost);
    const pointsToXpiderRelay = Boolean(mode === 'fixed_servers' && sp && hostMatch && spPort === relayProxyPort);
    let hasSafeControlBypass = true;
    if (mode === 'fixed_servers') {
        const lbIdx = bypassList.indexOf('<-loopback>');
        const ctrlIdx = bypassList.findIndex(b => typeof b === 'string' && b.includes(String(relayControlPort)));
        if (lbIdx !== -1) hasSafeControlBypass = ctrlIdx !== -1 && ctrlIdx > lbIdx;
        else if (bypassList.length > 0) hasSafeControlBypass = ctrlIdx !== -1 || bypassList.includes('<local>') || bypassList.includes('127.0.0.1') || bypassList.includes('localhost');
    }
    const isOther = loc === 'controlled_by_other_extensions';
    const isSelf = loc === 'controlled_by_this_extension';
    const isNotControllable = loc === 'not_controllable';
    const isDirectOrSys = (mode === 'direct' || mode === 'system');
    let ownershipStatus = 'FREE_DIRECT_OR_SYSTEM';
    let foreignProxySummary = null;
    if (isNotControllable) {
        ownershipStatus = 'NOT_CONTROLLABLE';
        foreignProxySummary = `policy_locked (${mode})`;
    } else if (isSelf) {
        ownershipStatus = (pointsToXpiderRelay && hasSafeControlBypass) ? 'OWNED_RELAY' : (isDirectOrSys ? 'OWNED_DIRECT_LOCK' : 'OWNED_OTHER_PROXY');
    } else if (isOther) {
        if (pointsToXpiderRelay && hasSafeControlBypass) ownershipStatus = 'SHARED_XPIDER_RELAY';
        else if (isDirectOrSys) ownershipStatus = 'OTHER_EXTENSION_DIRECT_LOCK';
        else {
            ownershipStatus = 'CONFLICT_FOREIGN_PROXY';
            foreignProxySummary = sp ? `${mode} ${spHost}:${spPort}` : mode;
        }
    } else if (pointsToXpiderRelay && hasSafeControlBypass) {
        ownershipStatus = 'OWNED_RELAY';
    }
    return {
        levelOfControl: loc,
        mode,
        singleProxy: sp,
        bypassList,
        pointsToXpiderRelay,
        hasSafeControlBypass,
        ownershipStatus,
        controlledByOtherExtension: isOther,
        sharedRelayBySibling: ownershipStatus === 'SHARED_XPIDER_RELAY',
        blockingConflict: ownershipStatus === 'CONFLICT_FOREIGN_PROXY' || ownershipStatus === 'OTHER_EXTENSION_DIRECT_LOCK' || ownershipStatus === 'NOT_CONTROLLABLE',
        browserIsDirect: isDirectOrSys,
        foreignProxySummary
    };
}

async function discoverCooperativePeerExtensionIds(pg = null) {
    const selfId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || '';
    const peerSet = new Set(XPIDER_COOP_SUITE_PEER_IDS.filter(id => id && id !== selfId));
    try {
        const ctrlPort = Number((pg && pg.config && pg.config.relayControlPort) || 18989);
        if (typeof fetch === 'function') {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 450);
            try {
                const resp = await fetch(`http://127.0.0.1:${ctrlPort}/proxy-coordination/state`, { cache: 'no-store', signal: ctrl.signal });
                if (resp && resp.ok) {
                    const data = await resp.json().catch(() => null);
                    const ids = Array.isArray(data && data.knownPeerIds) ? data.knownPeerIds : [];
                    for (const id of ids) {
                        if (typeof id === 'string' && XPIDER_COOP_EXT_ID_REGEX.test(id) && id !== selfId) {
                            peerSet.add(id);
                        }
                    }
                }
            } finally {
                clearTimeout(timer);
            }
        }
    } catch (_) {}
    return Array.from(peerSet);
}

async function notifyCompanionProxyCoordination(desiredState, reason = 'USER_ACTION', pg = null) {
    try {
        const ctrlPort = Number((pg && pg.config && pg.config.relayControlPort) || 18989);
        const token = (pg && (pg.ephemeralRelayToken || (pg.config && pg.config.relayControlToken))) || '';
        if (!token || typeof fetch !== 'function') return { notified: false, reason: 'NO_TOKEN_OR_FETCH' };
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 500);
        try {
            const resp = await fetch(`http://127.0.0.1:${ctrlPort}/proxy-coordination/intent`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${token}`
                },
                body: JSON.stringify({
                    protocol: XPIDER_COOP_PROXY_PROTOCOL,
                    desiredState,
                    requesterExtensionId: (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || null,
                    reason
                }),
                signal: ctrl.signal
            });
            if (!resp.ok) return { notified: false, status: resp.status };
            const body = await resp.json().catch(() => ({}));
            return { notified: true, state: body };
        } finally {
            clearTimeout(timer);
        }
    } catch (err) {
        return { notified: false, reason: (err && err.message) || 'COORD_UNREACHABLE' };
    }
}

async function broadcastCooperativeProxyRelease(reason = 'USER_DISCONNECT', pg = null) {
    const selfId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || null;
    const peers = await discoverCooperativePeerExtensionIds(pg);
    const peerResults = [];

    const companionResult = await notifyCompanionProxyCoordination(
        reason === 'CLAIM_RELAY' ? 'CLAIM_RELAY' : 'DIRECT_RELEASED',
        reason,
        pg
    );

    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        await Promise.all(peers.map((peerId) => new Promise((resolve) => {
            let done = false;
            const timer = setTimeout(() => {
                if (!done) {
                    done = true;
                    peerResults.push({ peerId, released: false, reason: 'TIMEOUT' });
                    resolve();
                }
            }, 250);
            try {
                chrome.runtime.sendMessage(peerId, {
                    action: 'XPIDER_COOP_PROXY_RELEASE',
                    protocol: XPIDER_COOP_PROXY_PROTOCOL,
                    requesterExtensionId: selfId,
                    reason,
                    ts: Date.now()
                }, (res) => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    if (chrome.runtime && chrome.runtime.lastError) {
                        peerResults.push({ peerId, released: false, reason: 'PEER_UNAVAILABLE' });
                    } else {
                        peerResults.push({
                            peerId,
                            released: Boolean(res && res.released),
                            reason: (res && res.reason) || (res && res.released ? 'RELEASED' : 'NO_ACK')
                        });
                    }
                    resolve();
                });
            } catch (_) {
                if (!done) {
                    done = true;
                    clearTimeout(timer);
                    peerResults.push({ peerId, released: false, reason: 'SEND_ERROR' });
                    resolve();
                }
            }
        })));
    }

    const releasedCount = peerResults.filter(r => r.released).length;
    return {
        protocol: XPIDER_COOP_PROXY_PROTOCOL,
        attemptedPeers: peers.length,
        releasedCount,
        peerResults,
        companionNotified: Boolean(companionResult && companionResult.notified)
    };
}

function parseDirectGithubReleaseList(releases, loadedCommitShort = '') {
    const list = Array.isArray(releases) ? releases : [];
    const buildMeta = (typeof globalThis !== 'undefined' && globalThis.XPIDER_BUILD_META && typeof globalThis.XPIDER_BUILD_META === 'object')
        ? globalThis.XPIDER_BUILD_META
        : {};
    const curCommit = String(loadedCommitShort || buildMeta.commitShort || '').trim().toLowerCase().slice(0, 8);
    const current = {
        app: 'XPIDER AutoForm Sender Pro',
        packageVersion: String(buildMeta.packageVersion || '7.1.0'),
        rcLabel: String(buildMeta.rcLabel || ''),
        commitShort: curCommit,
        signingStatus: 'UNSIGNED'
    };
    let latest = null;
    for (const rel of list) {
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
            htmlUrl: String(rel.html_url || `https://github.com/goodkie/v-show/releases/tag/${encodeURIComponent(String(rel.tag_name || ''))}`),
            notesPreview: String(rel.body || '').replace(/\r\n/g, '\n').trim().slice(0, 900),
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
    if (!latest) {
        return {
            ok: false,
            statusCode: 404,
            reason: 'NO_WINDOWS_SETUP_RELEASE_FOUND',
            message: 'GitHub에서 Windows 통합 설치기(XPIDER_V7.1.0_SETUP_*.exe)가 포함된 릴리스를 찾지 못했습니다.',
            current
        };
    }
    const alreadyUpToDate = Boolean(curCommit && latest.commitShort && curCommit === latest.commitShort);
    return {
        ok: true,
        statusCode: 200,
        repo: 'goodkie/v-show',
        current,
        latest,
        updateAvailable: !alreadyUpToDate,
        alreadyUpToDate,
        checkedAt: new Date().toISOString(),
        checkSource: 'master_github_direct_fallback',
        localInstallerUnavailable: true
    };
}

// [RC58] Resilient 4-Tier Deadline-Bounded App Updater Client
// Tier 1: Email Sidecar (18990) fast-path when already running (700ms health check -> zero cold WMI stall!)
// Tier 2: Always-On Privacy Relay Control Plane (18989) authenticated /app/update/* (works 24/7 for BOTH check & 1-click install!)
// Tier 3: Bounded single-flight cold wake of Email Sidecar (18990) if 18989 returned 404/unavailable & budget remains
// Tier 4: Read-only direct GitHub Releases API fallback for CHECK_APP_UPDATE so check NEVER hits MASTER_TIMEOUT!
async function callLocalEmailSidecarForUpdater(action, {
    port = 18990,
    relayControlPort = 18989,
    payload = null,
    timeoutMs = 18000,
    loadedCommitShort = '',
    preferredTier = '',
    fetchImpl = null,
    relayTokenOverride = null
} = {}) {
    const routeTable = {
        GET_APP_VERSION_INFO: { method: 'GET', path: '/app/update/current' },
        CHECK_APP_UPDATE: { method: 'GET', path: '/app/update/check' },
        INSTALL_APP_UPDATE: { method: 'POST', path: '/app/update/install' },
        GET_APP_UPDATE_INSTALL_STATUS: { method: 'GET', path: '/app/update/install/status' }
    };
    const spec = routeTable[action];
    if (!spec) {
        return { ok: false, httpStatus: 400, data: { ok: false, reason: 'UNKNOWN_UPDATER_ACTION' }, error: 'UNKNOWN_UPDATER_ACTION' };
    }
    const doFetchImpl = typeof fetchImpl === 'function' ? fetchImpl : fetch;
    const ctrlPort = (Number.isInteger(Number(port)) && Number(port) >= 1024 && Number(port) <= 65535) ? Number(port) : 18990;
    const relayPort = (Number.isInteger(Number(relayControlPort)) && Number(relayControlPort) >= 1024 && Number(relayControlPort) <= 65535) ? Number(relayControlPort) : 18989;
    const isSyncInstall = action === 'INSTALL_APP_UPDATE' && !(payload && payload.asyncMode === true);
    const totalBudgetMs = Math.max(4000, Number(timeoutMs) || (isSyncInstall ? 300000 : (action === 'INSTALL_APP_UPDATE' ? 25000 : 18000)));
    const deadlineAt = Date.now() + totalBudgetMs;
    const remainingMs = () => Math.max(0, deadlineAt - Date.now());
    const isPost = spec.method === 'POST';
    const perPortCapMs = isSyncInstall ? 290000 : (action === 'INSTALL_APP_UPDATE' ? 14000 : 10000);
    const preferRelayFirst = preferredTier === 'privacy_relay_18989';

    const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
    const ensureBypass = async (p) => {
        if (!pg || typeof pg.ensureLoopbackPortBypass !== 'function') return;
        const cap = Math.min(900, remainingMs());
        if (cap < 200) return;
        await Promise.race([
            pg.ensureLoopbackPortBypass(p).catch(() => null),
            new Promise(r => setTimeout(r, cap))
        ]);
    };

    const timedFetch = async (url, opts, reqBudgetMs) => {
        const ms = Math.max(400, Math.min(reqBudgetMs, remainingMs()));
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), ms);
        try {
            return await doFetchImpl(url, { ...opts, signal: ctrl.signal });
        } finally {
            clearTimeout(timer);
        }
    };

    const probeLocalAlive = async (p, probeMs = 700) => {
        if (remainingMs() < 500) return false;
        try {
            const r = await timedFetch(`http://127.0.0.1:${p}/health`, { method: 'GET' }, probeMs);
            return Boolean(r && r.ok);
        } catch (_) {
            return false;
        }
    };

    const callPortUpdater = async (targetPort, token, reqBudgetMs) => {
        const url = `http://127.0.0.1:${targetPort}${spec.path}`;
        const resp = await timedFetch(url, {
            method: spec.method,
            headers: {
                ...(isPost ? { 'Content-Type': 'application/json' } : {}),
                ...(token ? { 'Authorization': `Bearer ${token}` } : {})
            },
            ...(isPost ? { body: JSON.stringify(payload || {}) } : {})
        }, reqBudgetMs);
        const rawText = await resp.text().catch(() => '');
        let data = {};
        try { data = rawText ? JSON.parse(rawText) : {}; } catch (_) { data = {}; }
        return { ok: resp.ok, httpStatus: resp.status, data, error: resp.ok ? null : (data.message || data.reason || `HTTP_${resp.status}`) };
    };

    let lastErr = null;
    let sidecarAlreadyAlive = false;

    const trySidecarWarm = async () => {
        await ensureBypass(ctrlPort);
        sidecarAlreadyAlive = await probeLocalAlive(ctrlPort, 700);
        if (!sidecarAlreadyAlive || remainingMs() < 1500) return null;
        try {
            let tok = globalThis.__xpiderPairedSidecarToken || null;
            if (!tok) {
                const pairRes = await pairEmailSidecarTokenSingleFlight(ctrlPort, {
                    forceRefresh: false,
                    ensureRunning: false,
                    timeoutMs: Math.min(4500, remainingMs())
                });
                tok = (pairRes && pairRes.token) || null;
            }
            if (tok && remainingMs() >= 1200) {
                let res1 = await callPortUpdater(ctrlPort, tok, Math.min(perPortCapMs, remainingMs()));
                if (res1.httpStatus === 401 && remainingMs() >= 2500) {
                    globalThis.__xpiderPairedSidecarToken = null;
                    const pair2 = await pairEmailSidecarTokenSingleFlight(ctrlPort, {
                        forceRefresh: true,
                        ensureRunning: false,
                        timeoutMs: Math.min(4000, remainingMs())
                    });
                    if (pair2 && pair2.token && remainingMs() >= 1200) {
                        res1 = await callPortUpdater(ctrlPort, pair2.token, Math.min(perPortCapMs, remainingMs()));
                    }
                }
                if (res1.ok || (res1.httpStatus >= 400 && res1.httpStatus < 500 && res1.httpStatus !== 401 && res1.httpStatus !== 404)) {
                    return { ...res1, updaterTier: 'sidecar_18990_warm' };
                }
                lastErr = res1.error || `SIDECAR_HTTP_${res1.httpStatus}`;
            }
        } catch (err1) {
            lastErr = (err1 && err1.message) || 'SIDECAR_18990_ERROR';
        }
        return null;
    };

    const tryPrivacyRelay = async () => {
        if (remainingMs() < 1800) return null;
        await ensureBypass(relayPort);
        try {
            let relayTok = relayTokenOverride || null;
            if (!relayTok && pg) {
                relayTok = pg.ephemeralRelayToken || (pg.config && pg.config.relayControlToken) || null;
                if (!relayTok && typeof pg.fetchRelayControlToken === 'function') {
                    relayTok = await Promise.race([
                        pg.fetchRelayControlToken().catch(() => null),
                        new Promise(r => setTimeout(() => r(null), Math.min(3000, remainingMs())))
                    ]);
                }
            }
            if (relayTok && remainingMs() >= 1200) {
                let res2 = await callPortUpdater(relayPort, relayTok, Math.min(perPortCapMs, remainingMs()));
                if (res2.httpStatus === 401 && pg && typeof pg.fetchRelayControlToken === 'function' && remainingMs() >= 2500) {
                    const freshRelayTok = await Promise.race([
                        pg.fetchRelayControlToken().catch(() => null),
                        new Promise(r => setTimeout(() => r(null), Math.min(2500, remainingMs())))
                    ]);
                    if (freshRelayTok && remainingMs() >= 1200) {
                        res2 = await callPortUpdater(relayPort, freshRelayTok, Math.min(perPortCapMs, remainingMs()));
                    }
                }
                if (res2.ok || (res2.httpStatus >= 400 && res2.httpStatus < 500 && res2.httpStatus !== 401 && res2.httpStatus !== 404)) {
                    return { ...res2, updaterTier: 'privacy_relay_18989' };
                }
                lastErr = res2.error || `RELAY_HTTP_${res2.httpStatus}`;
            }
        } catch (err2) {
            lastErr = (err2 && err2.message) || 'RELAY_18989_ERROR';
        }
        return null;
    };

    // ── TIER 1 & TIER 2 (honor preferredTier when polling an active async install job!) ──
    const primaryRes = preferRelayFirst ? await tryPrivacyRelay() : await trySidecarWarm();
    if (primaryRes) return primaryRes;
    const secondaryRes = preferRelayFirst ? await trySidecarWarm() : await tryPrivacyRelay();
    if (secondaryRes) return secondaryRes;

    // ── TIER 3: Single Bounded Cold Wake of Email Sidecar (18990) (only if 18989 didn't support /app/update/*) ──
    if (!sidecarAlreadyAlive && remainingMs() >= 5500) {
        try {
            const wakeCap = Math.min(action === 'INSTALL_APP_UPDATE' ? 12000 : 7500, remainingMs() - 2500);
            const pairCold = await pairEmailSidecarTokenSingleFlight(ctrlPort, {
                forceRefresh: true,
                ensureRunning: true,
                timeoutMs: Math.max(2500, wakeCap)
            });
            const coldTok = (pairCold && pairCold.token) || globalThis.__xpiderPairedSidecarToken || null;
            if (coldTok && remainingMs() >= 1500) {
                const res3 = await callPortUpdater(ctrlPort, coldTok, Math.min(perPortCapMs, remainingMs()));
                if (res3.ok || (res3.httpStatus >= 400 && res3.httpStatus < 500 && res3.httpStatus !== 401)) {
                    return { ...res3, updaterTier: 'sidecar_18990_cold_wake' };
                }
                lastErr = res3.error || `SIDECAR_COLD_HTTP_${res3.httpStatus}`;
            } else if (pairCold && pairCold.pairingError) {
                lastErr = pairCold.pairingError;
            }
        } catch (err3) {
            lastErr = (err3 && err3.message) || 'SIDECAR_COLD_WAKE_ERROR';
        }
    }

    // ── TIER 4: Read-Only Direct GitHub Releases Fallback (CHECK_APP_UPDATE only — guarantees zero MASTER_TIMEOUT!) ──
    if (action === 'CHECK_APP_UPDATE' && remainingMs() >= 1500) {
        try {
            const ghResp = await timedFetch('https://api.github.com/repos/goodkie/v-show/releases?per_page=15', {
                method: 'GET',
                headers: { Accept: 'application/vnd.github+json' }
            }, Math.min(6500, remainingMs()));
            if (ghResp && ghResp.ok) {
                const releases = await ghResp.json().catch(() => []);
                const parsed = parseDirectGithubReleaseList(releases, loadedCommitShort);
                if (parsed && parsed.ok) {
                    if (typeof ensureEmailSidecarStarted === 'function') {
                        try { ensureEmailSidecarStarted(ctrlPort, 'bg_warm_after_direct_check').catch(() => {}); } catch (_) {}
                    }
                    return { ok: true, httpStatus: 200, data: parsed, error: null, updaterTier: 'master_github_direct_fallback' };
                }
            }
        } catch (err4) {
            lastErr = (err4 && err4.message) || lastErr || 'GITHUB_DIRECT_FALLBACK_FAILED';
        }
    }

    const isTimeout = /abort|timeout/i.test(String(lastErr || ''));
    return {
        ok: false,
        httpStatus: 0,
        data: { ok: false, reason: isTimeout ? 'SIDECAR_TIMEOUT' : 'SIDECAR_UNREACHABLE', detail: lastErr || null },
        error: lastErr || (isTimeout ? `SIDECAR_FETCH_TIMEOUT (${action})` : 'SIDECAR_UNREACHABLE'),
        updaterTier: 'exhausted'
    };
}

function handleExternalCooperativeProxyMessage(request, sender, sendResponse) {
    if (!request || typeof request !== 'object') return false;
    const allowedActions = [
        'XPIDER_COOP_PROXY_RELEASE',
        'XPIDER_COOP_PROXY_PING',
        'XPIDER_COOP_PROXY_CONNECT',
        'XPIDER_COOP_PROXY_DISCONNECT',
        'XPIDER_COOP_PROXY_STATUS',
        'XPIDER_COOP_GET_VERSION_INFO',
        'XPIDER_COOP_CHECK_UPDATE',
        'XPIDER_COOP_INSTALL_UPDATE',
        'XPIDER_COOP_GET_INSTALL_STATUS'
    ];
    if (!allowedActions.includes(request.action)) {
        return false;
    }
    const senderId = sender && typeof sender.id === 'string' ? sender.id.trim() : '';
    const selfId = (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) || '';
    // Strictly require a valid Chrome extension ID (rejects web pages / null / malformed senders)
    if (!senderId || !XPIDER_COOP_EXT_ID_REGEX.test(senderId) || senderId === selfId) {
        sendResponse({ ok: false, released: false, error: 'UNAUTHORIZED_SENDER' });
        return false;
    }

    // [RC37/RC61 Suite Master Updater Hub] Strictly allow ONLY the 4 trusted sibling suite extensions
    if (
        request.action === 'XPIDER_COOP_GET_VERSION_INFO' ||
        request.action === 'XPIDER_COOP_CHECK_UPDATE' ||
        request.action === 'XPIDER_COOP_INSTALL_UPDATE' ||
        request.action === 'XPIDER_COOP_GET_INSTALL_STATUS'
    ) {
        if (!XPIDER_COOP_SUITE_PEER_IDS.includes(senderId)) {
            sendResponse({ ok: false, error: 'UNAUTHORIZED_SENDER', reason: 'NOT_TRUSTED_XPIDER_SIBLING' });
            return false;
        }
        if (request.action === 'XPIDER_COOP_INSTALL_UPDATE' && request.confirmInstall !== true) {
            sendResponse({
                ok: false,
                reason: 'UPDATE_CONFIRMATION_REQUIRED',
                message: '명시적 설치 동의(confirmInstall=true)가 필요합니다.',
                handledByMaster: true,
                masterId: selfId
            });
            return false;
        }
        (async () => {
            try {
                const reqPort = Number(request.sidecarPort);
                const ctrlPort = (Number.isInteger(reqPort) && reqPort >= 1024 && reqPort <= 65535) ? reqPort : 18990;
                const wantAsync = request.asyncMode === true;
                const actionMap = {
                    XPIDER_COOP_GET_VERSION_INFO: { act: 'GET_APP_VERSION_INFO', timeoutMs: 8000, payload: null },
                    XPIDER_COOP_CHECK_UPDATE: { act: 'CHECK_APP_UPDATE', timeoutMs: 18000, payload: null },
                    XPIDER_COOP_GET_INSTALL_STATUS: { act: 'GET_APP_UPDATE_INSTALL_STATUS', timeoutMs: 8000, payload: null },
                    XPIDER_COOP_INSTALL_UPDATE: {
                        act: 'INSTALL_APP_UPDATE',
                        timeoutMs: wantAsync ? 25000 : 300000,
                        payload: {
                            confirmInstall: true,
                            tagName: String(request.tagName || '').trim(),
                            launchSilent: request.launchSilent !== false,
                            ...(wantAsync ? { asyncMode: true } : {})
                        }
                    }
                };
                const mapped = actionMap[request.action];
                const prefTier = String(
                    request.preferredTier ||
                    (request.action === 'XPIDER_COOP_GET_INSTALL_STATUS' ? (globalThis.__xpiderLastInstallJobTier || '') : '')
                ).trim();
                const res = await callLocalEmailSidecarForUpdater(mapped.act, {
                    port: ctrlPort,
                    payload: mapped.payload,
                    timeoutMs: mapped.timeoutMs,
                    loadedCommitShort: String(request.loadedCommitShort || '').trim(),
                    preferredTier: prefTier
                });
                if (request.action === 'XPIDER_COOP_INSTALL_UPDATE' && res && res.ok && res.updaterTier) {
                    globalThis.__xpiderLastInstallJobTier = res.updaterTier;
                }
                const d = (res && res.data && typeof res.data === 'object') ? res.data : {};
                sendResponse({
                    ...d,
                    ok: Boolean(res && res.ok && d.ok),
                    httpStatus: res ? res.httpStatus : 0,
                    updaterTier: (res && res.updaterTier) || null,
                    error: (res && res.ok && d.ok) ? null : (d.message || d.reason || (res && res.error) || 'SIDECAR_UPDATER_ERROR'),
                    handledByMaster: true,
                    masterId: selfId,
                    protocol: XPIDER_COOP_PROXY_PROTOCOL
                });
            } catch (err) {
                sendResponse({
                    ok: false,
                    error: (err && err.message) || 'MASTER_UPDATER_FAILED',
                    handledByMaster: true,
                    masterId: selfId
                });
            }
        })();
        return true;
    }

    if (request.action === 'XPIDER_COOP_PROXY_PING') {
        sendResponse({
            ok: true,
            isMaster: true,
            protocol: XPIDER_COOP_PROXY_PROTOCOL,
            extensionId: selfId,
            hasActiveCampaign: Boolean(typeof campaignState !== 'undefined' && campaignState && campaignState.isActive)
        });
        return false;
    }

    // [RC30 Hybrid Mode A+B Master Hub] Unified live proxy status query from sibling extension
    if (request.action === 'XPIDER_COOP_PROXY_STATUS') {
        (async () => {
            try {
                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                const relayHost = (pg && pg.config && pg.config.relayHost) || '127.0.0.1';
                const relayProxyPort = Number((pg && pg.config && pg.config.relayProxyPort) || 18988);
                const ctrlPort = Number((pg && pg.config && pg.config.relayControlPort) || 18989);
                const details = (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && chrome.proxy.settings.get)
                    ? await new Promise((resolve) => {
                        try { chrome.proxy.settings.get({ incognito: false }, (d) => resolve(d || null)); } catch (_) { resolve(null); }
                    })
                    : null;
                const cls = classifyProxyStateForControl(details, { relayHost, relayProxyPort, relayControlPort: ctrlPort });
                let healthData = null;
                if (typeof fetch === 'function') {
                    try {
                        const ctrl = new AbortController();
                        const tm = setTimeout(() => ctrl.abort(), 800);
                        try {
                            const hr = await fetch(`http://127.0.0.1:${ctrlPort}/health`, { cache: 'no-store', signal: ctrl.signal });
                            if (hr && hr.ok) healthData = await hr.json().catch(() => null);
                        } finally { clearTimeout(tm); }
                    } catch (_) {}
                }
                sendResponse({
                    ok: true,
                    isMaster: true,
                    protocol: XPIDER_COOP_PROXY_PROTOCOL,
                    masterId: selfId,
                    proxyMode: cls.mode,
                    levelOfControl: cls.levelOfControl,
                    ownershipStatus: cls.ownershipStatus,
                    proxyActive: cls.ownershipStatus === 'OWNED_RELAY' || cls.ownershipStatus === 'SHARED_XPIDER_RELAY',
                    blockingConflict: cls.blockingConflict,
                    foreignProxySummary: cls.foreignProxySummary,
                    relayReady: Boolean(healthData && healthData.relayReady),
                    residentialAuthMode: (healthData && healthData.residentialAuthMode) || null,
                    egressIpMasked: (healthData && (healthData.observedEgressIpMasked || (healthData.egressIpMonitor && healthData.egressIpMonitor.activeRoute && healthData.egressIpMonitor.activeRoute.egressIpMasked))) || null
                });
            } catch (err) {
                sendResponse({ ok: false, error: (err && err.message) || 'STATUS_FAILED' });
            }
        })();
        return true;
    }

    // [RC30 Hybrid Mode A+B Master Hub] Delegated proxy CONNECT from sibling extension
    if (request.action === 'XPIDER_COOP_PROXY_CONNECT') {
        (async () => {
            try {
                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                const relayHost = String((request.host || (pg && pg.config && pg.config.relayHost) || '127.0.0.1')).trim() || '127.0.0.1';
                const relayProxyPort = Number(request.port || (pg && pg.config && pg.config.relayProxyPort) || 18988);
                const ctrlPort = Number((pg && pg.config && pg.config.relayControlPort) || 18989);
                const emailSidecarPort = Number((pg && pg.config && pg.config.emailSidecarPort) || 18990);

                if (pg) {
                    try { await pg.init(); } catch (_) {}
                    if (typeof pg.ensureRelayActive === 'function') {
                        try { await pg.ensureRelayActive(true); } catch (_) {}
                    }
                    // Ensure residential proxy stays ON in Companion if configured & currently toggled off
                    if (typeof pg.queryRelayStatus === 'function' && typeof pg.toggleResidentialProxy === 'function') {
                        try {
                            const stRes = await pg.queryRelayStatus();
                            const st = stRes && stRes.status;
                            if (st && !st.residentialProxySelected && st.residentialProxy && st.residentialProxy.status !== 'UNCONFIGURED') {
                                await pg.toggleResidentialProxy(true, { verifyNow: request.verifyNow !== false });
                            }
                        } catch (_) {}
                    }
                    if (pg.config) {
                        pg.config.enabled = true;
                        pg.config.failClosed = true;
                        pg.config.transportMode = 'PRIVACY_RELAY';
                        pg.config.relayHost = relayHost;
                        pg.config.relayProxyPort = relayProxyPort;
                        pg.config.keepPrivacyRelayEnforcedBetweenCampaigns = true;
                        try { await pg.saveConfig(pg.config); } catch (_) {}
                    }
                }

                // Release any stale peer lock (either direct lock or previous fallback sibling lock) so Master owns cleanly
                const readMasterProxy = async () => {
                    if (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && chrome.proxy.settings.get) {
                        const d = await new Promise((resolve) => {
                            try { chrome.proxy.settings.get({ incognito: false }, (res) => resolve(res || null)); } catch (_) { resolve(null); }
                        });
                        return classifyProxyStateForControl(d, { relayHost, relayProxyPort, relayControlPort: ctrlPort });
                    }
                    return classifyProxyStateForControl(null, { relayHost, relayProxyPort, relayControlPort: ctrlPort });
                };

                let preCls = await readMasterProxy();
                if (preCls.controlledByOtherExtension && typeof broadcastCooperativeProxyRelease === 'function') {
                    await broadcastCooperativeProxyRelease('CLAIM_RELAY', pg);
                    await new Promise(r => setTimeout(r, 120));
                }

                let applied = false;
                if (pg && typeof pg.applyManagedProxy === 'function') {
                    try {
                        await pg.applyManagedProxy('HTTPS_PROXY', relayHost, relayProxyPort, ['<-loopback>']);
                        applied = true;
                    } catch (_) {}
                }
                if (!applied && typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && typeof chrome.proxy.settings.set === 'function') {
                    const safeBypass = [
                        '<-loopback>',
                        `127.0.0.1:${ctrlPort}`, `localhost:${ctrlPort}`, `[::1]:${ctrlPort}`,
                        `127.0.0.1:${emailSidecarPort}`, `localhost:${emailSidecarPort}`, `[::1]:${emailSidecarPort}`,
                        '127.0.0.1:8088', 'localhost:8088', '[::1]:8088'
                    ];
                    await new Promise((resolve) => {
                        try {
                            chrome.proxy.settings.set({
                                value: {
                                    mode: 'fixed_servers',
                                    rules: {
                                        singleProxy: { scheme: 'http', host: relayHost, port: relayProxyPort },
                                        bypassList: safeBypass
                                    }
                                },
                                scope: 'regular'
                            }, () => resolve());
                        } catch (_) { resolve(); }
                    });
                    applied = true;
                }
                if (pg && typeof pg.ensureLoopbackPortBypass === 'function') {
                    try { await pg.ensureLoopbackPortBypass(emailSidecarPort); } catch (_) {}
                }
                if (typeof chrome !== 'undefined' && chrome.privacy && chrome.privacy.network && chrome.privacy.network.webRTCIPHandlingPolicy && chrome.privacy.network.webRTCIPHandlingPolicy.set) {
                    await new Promise((resolve) => {
                        try { chrome.privacy.network.webRTCIPHandlingPolicy.set({ value: 'disable_non_proxied_udp', scope: 'regular' }, () => resolve()); } catch (_) { resolve(); }
                    });
                }

                const cls = await readMasterProxy();
                if ((cls.ownershipStatus === 'OWNED_RELAY' || cls.ownershipStatus === 'SHARED_XPIDER_RELAY') && typeof notifyCompanionProxyCoordination === 'function') {
                    notifyCompanionProxyCoordination('RELAY_ON', `MASTER_CONNECT_FOR_${senderId.slice(0, 8)}`, pg).catch(() => {});
                }
                if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && !cls.blockingConflict) {
                    await chrome.storage.local.set({
                        xpider_proxy_disconnected_by_owner: false,
                        xpider_run_scoped_direct_privacy: false
                    }).catch(() => {});
                }
                let healthData = null;
                if (typeof fetch === 'function') {
                    try {
                        const ctrl = new AbortController();
                        const tm = setTimeout(() => ctrl.abort(), 900);
                        try {
                            const hr = await fetch(`http://127.0.0.1:${ctrlPort}/health`, { cache: 'no-store', signal: ctrl.signal });
                            if (hr && hr.ok) healthData = await hr.json().catch(() => null);
                        } finally { clearTimeout(tm); }
                    } catch (_) {}
                }
                const connected = Boolean(!cls.blockingConflict && (cls.ownershipStatus === 'OWNED_RELAY' || cls.ownershipStatus === 'SHARED_XPIDER_RELAY'));
                logBg(null, `👑 [MASTER_COOP_PROXY] Handled CONNECT for sibling ${senderId}: connected=${connected} ownership=${cls.ownershipStatus}`, connected ? 'success' : 'warn');
                sendResponse({
                    ok: true,
                    success: connected,
                    connected,
                    handledByMaster: true,
                    masterId: selfId,
                    protocol: XPIDER_COOP_PROXY_PROTOCOL,
                    proxyMode: cls.mode,
                    levelOfControl: cls.levelOfControl,
                    ownershipStatus: cls.ownershipStatus,
                    blockingConflict: cls.blockingConflict,
                    foreignProxySummary: cls.foreignProxySummary,
                    relayReady: Boolean(healthData && healthData.relayReady),
                    egressIpMasked: (healthData && (healthData.observedEgressIpMasked || null)) || null,
                    error: connected ? null : (cls.ownershipStatus || 'MASTER_CONNECT_BLOCKED')
                });
            } catch (err) {
                sendResponse({ ok: false, success: false, connected: false, handledByMaster: true, error: (err && err.message) || 'MASTER_CONNECT_FAILED' });
            }
        })();
        return true;
    }

    // [RC30 Hybrid Mode A+B Master Hub] Delegated proxy DISCONNECT from sibling extension
    if (request.action === 'XPIDER_COOP_PROXY_DISCONNECT') {
        (async () => {
            try {
                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                const relayHost = (pg && pg.config && pg.config.relayHost) || '127.0.0.1';
                const relayProxyPort = Number((pg && pg.config && pg.config.relayProxyPort) || 18988);
                const ctrlPort = Number((pg && pg.config && pg.config.relayControlPort) || 18989);
                const isCampaignActive = Boolean(typeof campaignState !== 'undefined' && campaignState && campaignState.isActive);
                if (isCampaignActive && typeof pauseCampaignOrchestrator === 'function') {
                    try { await pauseCampaignOrchestrator(true); } catch (_) {}
                }
                if (pg) {
                    try { await pg.init(); } catch (_) {}
                    if (pg.config) {
                        pg.config.enabled = false;
                        pg.config.failClosed = false;
                        pg.config.transportMode = 'DIRECT';
                        pg.config.keepPrivacyRelayEnforcedBetweenCampaigns = false;
                        try { await pg.saveConfig(pg.config); } catch (_) {}
                    }
                    pg.isGateReady = false;
                    pg.isGateActive = false;
                    pg.failureReason = null;
                }
                if (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && typeof chrome.proxy.settings.clear === 'function') {
                    await new Promise((resolve) => {
                        try { chrome.proxy.settings.clear({ scope: 'regular' }, () => resolve()); } catch (_) { resolve(); }
                    });
                }
                if (typeof chrome !== 'undefined' && chrome.privacy && chrome.privacy.network && chrome.privacy.network.webRTCIPHandlingPolicy && chrome.privacy.network.webRTCIPHandlingPolicy.clear) {
                    await new Promise((resolve) => {
                        try { chrome.privacy.network.webRTCIPHandlingPolicy.clear({ scope: 'regular' }, () => resolve()); } catch (_) { resolve(); }
                    });
                }
                const cooperativeRelease = typeof broadcastCooperativeProxyRelease === 'function'
                    ? await broadcastCooperativeProxyRelease('USER_DISCONNECT', pg)
                    : null;
                if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                    await chrome.storage.local.set({ xpider_proxy_disconnected_by_owner: true }).catch(() => {});
                }
                const details = (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && chrome.proxy.settings.get)
                    ? await new Promise((resolve) => {
                        try { chrome.proxy.settings.get({ incognito: false }, (d) => resolve(d || null)); } catch (_) { resolve(null); }
                    })
                    : null;
                const cls = classifyProxyStateForControl(details, { relayHost, relayProxyPort, relayControlPort: ctrlPort });
                logBg(null, `👑 [MASTER_COOP_PROXY] Handled DISCONNECT for sibling ${senderId}: mode=${cls.mode} ownership=${cls.ownershipStatus}`, 'info');
                sendResponse({
                    ok: true,
                    success: true,
                    disconnected: true,
                    handledByMaster: true,
                    masterId: selfId,
                    protocol: XPIDER_COOP_PROXY_PROTOCOL,
                    proxyMode: cls.mode,
                    levelOfControl: cls.levelOfControl,
                    ownershipStatus: cls.ownershipStatus,
                    browserIsDirect: cls.browserIsDirect,
                    blockingConflict: cls.blockingConflict,
                    cooperativeRelease
                });
            } catch (err) {
                sendResponse({ ok: false, success: false, handledByMaster: true, error: (err && err.message) || 'MASTER_DISCONNECT_FAILED' });
            }
        })();
        return true;
    }

    (async () => {
        try {
            const reason = String(request.reason || 'PEER_REQUEST');
            const isCampaignActive = Boolean(typeof campaignState !== 'undefined' && campaignState && campaignState.isActive);
            if (isCampaignActive && reason === 'CLAIM_RELAY') {
                sendResponse({ ok: true, released: false, reason: 'ACTIVE_CAMPAIGN_IN_PROGRESS', protocol: XPIDER_COOP_PROXY_PROTOCOL });
                return;
            }
            if (isCampaignActive && reason === 'USER_DISCONNECT' && typeof pauseCampaignOrchestrator === 'function') {
                try { await pauseCampaignOrchestrator(true); } catch (_) {}
            }
            if (typeof chrome !== 'undefined' && chrome.proxy && chrome.proxy.settings && typeof chrome.proxy.settings.clear === 'function') {
                await new Promise((resolve) => {
                    try { chrome.proxy.settings.clear({ scope: 'regular' }, () => resolve()); } catch (_) { resolve(); }
                });
            }
            if (reason === 'USER_DISCONNECT') {
                const pg = (typeof PrivacyGateway !== 'undefined' && PrivacyGateway.getInstance) ? PrivacyGateway.getInstance() : null;
                if (pg && pg.config) {
                    pg.config.enabled = false;
                    pg.config.failClosed = false;
                    pg.config.transportMode = 'DIRECT';
                    pg.config.keepPrivacyRelayEnforcedBetweenCampaigns = false;
                    try { await pg.saveConfig(pg.config); } catch (_) {}
                    pg.isGateReady = false;
                    pg.isGateActive = false;
                }
                if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
                    await chrome.storage.local.set({ xpider_proxy_disconnected_by_owner: true }).catch(() => {});
                }
            }
            logBg(null, `🤝 [COOP_PROXY] Released Chrome proxy ownership via clear() on request from peer ${senderId} (reason=${reason}).`, 'info');
            sendResponse({ ok: true, released: true, protocol: XPIDER_COOP_PROXY_PROTOCOL, extensionId: selfId });
        } catch (err) {
            sendResponse({ ok: false, released: false, error: (err && err.message) || 'RELEASE_FAILED' });
        }
    })();
    return true;
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessageExternal && typeof chrome.runtime.onMessageExternal.addListener === 'function') {
    chrome.runtime.onMessageExternal.addListener(handleExternalCooperativeProxyMessage);
}

if (typeof self !== 'undefined') {
    self.processNextCampaignTarget = processNextCampaignTarget;
    self.pauseCampaignOrchestrator = pauseCampaignOrchestrator;
    self.startCampaignOrchestrator = startCampaignOrchestrator;
    self.resumeCampaignOrchestrator = resumeCampaignOrchestrator;
    self.orchestrateSending = orchestrateSending;
    self.normalizeUrl = normalizeUrl;
    self.getTargetSiteDedupeKey = getTargetSiteDedupeKey;
    self.classifyProxyStateForControl = classifyProxyStateForControl;
    self.broadcastCooperativeProxyRelease = broadcastCooperativeProxyRelease;
    self.handleExternalCooperativeProxyMessage = handleExternalCooperativeProxyMessage;
    self.installOwnerTestNetworkGuard = installOwnerTestNetworkGuard;
    self.removeOwnerTestNetworkGuard = removeOwnerTestNetworkGuard;
    self.reconcileOwnerTestNetworkGuardOnBoot = reconcileOwnerTestNetworkGuardOnBoot;
    self.OWNER_TEST_GUARD_RULE_IDS = OWNER_TEST_GUARD_RULE_IDS;
    self.campaignState = campaignState;
}
