/**
 * X PIDER History Store & Ledger Module (v2.0)
 * 
 * Implements:
 * 1. P2A-2: Strict Separation of ImportRow, Target, Attempt, and ResetEvent
 * 2. P2A-3: Suppression, Intentional Resend, Selective & Global Reset with Lock Guards
 * 3. P2A-4: Tenant-Preserving Target Normalization and Raw URL Retention
 * 4. P2A-5: RFC-4180 & Spreadsheet-Safe CSV Export Engine
 * 5. F1 & F4: Durable Backing Store Persistence and Strict Case-Sensitive Identity Isolation
 */

(function(root) {
    'use strict';

    class HistoryStore {
        constructor(storageAdapter = null) {
            this.storage = storageAdapter || (typeof chrome !== 'undefined' && chrome.storage ? chrome.storage.local : null);
            this.importRows = [];    // ImportRow[]
            this.targets = new Map(); // targetIdentity -> Target
            this.attempts = [];       // Attempt[]
            this.resetEvents = [];    // ResetEvent[]
            this.currentGeneration = 1;
            this.activeCampaignRunId = null;
        }

        _createDefaultOutcomeEvidence() {
            return {
                submitAttempted: false,
                submitEventSeen: false,
                physicalClickDispatched: false,
                networkCommitObserved: false,
                networkStatus: null,
                successNodeVisibleTransition: false,
                successTextTransition: false,
                ariaLiveSuccessTransition: false,
                formReset: false,
                formHidden: false,
                formReplaced: false,
                buttonSuccessState: false,
                thankYouUrlTransition: false,
                frameworkSuccessState: false,
                validationErrorTransition: false,
                serverErrorTransition: false,
                captchaRejected: false,
                confirmationStrength: 'NONE',
                evidenceTimestamp: Date.now()
            };
        }

        classifyFailure(terminalStatus, reasonCode = '', evidence = {}) {
            if (terminalStatus !== 'FAILURE') return null;
            const r = String(reasonCode || '').toUpperCase();
            if (r.includes('CAPTCHA') || (evidence && evidence.captchaRejected) || r.includes('SECURITY') || r.includes('CLOUDFLARE') || r.includes('BOT_DETECTED') || r.includes('WAF') || (evidence && evidence.wafVendor)) {
                return 'SECURITY_BLOCKED';
            }
            if (r.includes('VALIDATION') || (evidence && evidence.validationErrorTransition) || (evidence && evidence.validationErrorsCount > 0)) {
                return 'SUBMISSION_REJECTED';
            }
            if (r.includes('SERVER_ERROR') || (evidence && evidence.serverErrorTransition) || (evidence && typeof evidence.networkStatus === 'number' && evidence.networkStatus >= 400)) {
                return 'SUBMISSION_REJECTED';
            }
            if (r.includes('NO_ELIGIBLE') || r.includes('NO_FORM') || r.includes('DISCOVERY_EXHAUSTED') || r.includes('EXHAUST') || r.includes('NOT_FOUND')) {
                return 'DISCOVERY_EXHAUSTED';
            }
            if (r.includes('PRE_SUBMIT') || r.includes('CLICK_NO_EFFECT') || r.includes('INTERRUPTED_PREPARING') || r.includes('NO_SUBMIT_BUTTON') || r.includes('INPUT_FILL_FAILED')) {
                return 'PRE_SUBMIT';
            }
            return 'RUNTIME_ERROR';
        }

        /**
         * F1 & R3: Persist all history structures to backing storage
         */
        async persist() {
            if (!this.storage || typeof this.storage.set !== 'function') return;
            const data = {
                xpider_history_rows: this.importRows,
                xpider_history_targets: Array.from(this.targets.entries()),
                xpider_history_attempts: this.attempts,
                xpider_history_resets: this.resetEvents,
                xpider_history_generation: this.currentGeneration,
                xpider_active_campaign_run_id: this.activeCampaignRunId,
                xpider_history_saved_at: Date.now()
            };
            await new Promise((resolve, reject) => {
                try {
                    let called = false;
                    const res = this.storage.set(data, () => {
                        if (called) return;
                        called = true;
                        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.lastError) {
                            return reject(chrome.runtime.lastError);
                        }
                        resolve();
                    });
                    if (res && typeof res.then === 'function') {
                        res.then(() => {
                            if (!called) { called = true; resolve(); }
                        }).catch(reject);
                    }
                } catch (e) {
                    reject(e);
                }
            });
        }

        /**
         * F1: Rehydrate history structures from backing storage
         */
        async load() {
            if (!this.storage || typeof this.storage.get !== 'function') return;
            const data = await new Promise((resolve) => {
                try {
                    let called = false;
                    const res = this.storage.get([
                        'xpider_history_rows',
                        'xpider_history_targets',
                        'xpider_history_attempts',
                        'xpider_history_resets',
                        'xpider_history_generation',
                        'xpider_active_campaign_run_id'
                    ], (out) => {
                        if (called) return;
                        called = true;
                        resolve(out);
                    });
                    if (res && typeof res.then === 'function') {
                        res.then((out) => {
                            if (!called) { called = true; resolve(out); }
                        }).catch(() => resolve({}));
                    }
                } catch (e) {
                    resolve({});
                }
            });

            if (data) {
                if (Array.isArray(data.xpider_history_rows)) this.importRows = data.xpider_history_rows;
                if (Array.isArray(data.xpider_history_targets)) this.targets = new Map(data.xpider_history_targets);
                if (Array.isArray(data.xpider_history_attempts)) this.attempts = data.xpider_history_attempts;
                if (Array.isArray(data.xpider_history_resets)) this.resetEvents = data.xpider_history_resets;
                if (data.xpider_active_campaign_run_id) this.activeCampaignRunId = data.xpider_active_campaign_run_id;

                // [Point 1: Restore persisted generation BEFORE migration/backfill]
                if (Number.isInteger(data.xpider_history_generation) && data.xpider_history_generation > 0) {
                    this.currentGeneration = data.xpider_history_generation;
                }

                // [Point 2: Attribute attempts without generation/runId and persist durably]
                let migrationChangedCount = 0;
                for (const att of this.attempts) {
                    if (att.generation === undefined && att.generationId === undefined) {
                        att.generation = this.currentGeneration || 1;
                        att.generationId = this.currentGeneration || 1;
                        migrationChangedCount++;
                    }
                }
                if (this.activeCampaignRunId) {
                    const backfilled = this.backfillLegacyRunId(this.activeCampaignRunId);
                    migrationChangedCount += backfilled;
                }

                if (migrationChangedCount > 0 && !this._isPersistingMigration) {
                    this._isPersistingMigration = true;
                    try {
                        await this.persist();
                    } finally {
                        this._isPersistingMigration = false;
                    }
                }
            }
        }

        /**
         * R6.9A Migration: Deterministically backfill legacy attempts in active generation with runId
         */
        backfillLegacyRunId(runId) {
            if (!runId) return 0;
            let count = 0;
            for (const att of this.attempts) {
                if (!att.campaignRunId) {
                    const gen = att.generation !== undefined ? att.generation : att.generationId;
                    if (gen === undefined || gen === this.currentGeneration) {
                        att.campaignRunId = runId;
                        count++;
                    }
                }
            }
            return count;
        }

        /**
         * P2A-4 & F4: Tenant-preserving canonical identity normalization
         * Scheme and hostname are lowercase; path and query parameters preserve case sensitivity!
         */
        normalizeTargetIdentity(rawUrl) {
            if (!rawUrl || typeof rawUrl !== 'string') return '';
            try {
                let u = rawUrl.trim();
                if (!u.startsWith('http://') && !u.startsWith('https://')) {
                    if (!u.includes('.') || u.includes(' ') || u.includes('\n')) {
                        return '';
                    }
                    u = 'https://' + u;
                }
                const parsed = new URL(u);
                let hostname = parsed.hostname.toLowerCase();
                if (!hostname || !hostname.includes('.')) {
                    return '';
                }
                if (hostname.startsWith('www.')) hostname = hostname.substring(4);
                const protocol = 'https:';

                // Preserve exact case-sensitive path segments
                let pathname = parsed.pathname.replace(/\/+$/, '');
                if (pathname === '') pathname = '/';

                // Strip strictly marketing tracking parameters; preserve ref, tokens, and app queries with case intact
                const searchParams = new URLSearchParams(parsed.search);
                const trackingKeys = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'fbclid', 'gclid', '_ga', 'mc_cid', 'mc_eid'];
                for (const k of trackingKeys) {
                    searchParams.delete(k);
                }
                const queryString = searchParams.toString() ? '?' + searchParams.toString() : '';

                // Scheme and Hostname lowercase; pathname and query preserve original case!
                return `${protocol}//${hostname}${pathname}${queryString}`;
            } catch (e) {
                return rawUrl.trim();
            }
        }

        /**
         * [F7/P2A-2] Ingest source rows from file import.
         * @param {string[]} rawInputs - Exact raw strings for each source row (including non-URLs)
         * @param {string|null} importId - Optional import batch identifier
         * @param {number[]|null} sourceRowNumbers - Optional explicit 1-based row numbers from parser (actual file line numbers)
         */
        async ingestImportRows(rawInputs = [], importId = null, sourceRowNumbers = null, targetIdentities = null) {
            const batchImportId = importId || `imp_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
            const createdRows = [];

            for (let i = 0; i < rawInputs.length; i++) {
                const raw = rawInputs[i];
                // [F7] Use provided file line number, or fall back to 1-based ordinal
                const actualRowNumber = (Array.isArray(sourceRowNumbers) && sourceRowNumbers[i] != null)
                    ? sourceRowNumbers[i]
                    : i + 1;
                const rowId = `row_${batchImportId}_${actualRowNumber}`;

                // [F7] Use explicit target identity if provided by parser pass, else normalize raw input
                const providedIdentity = (Array.isArray(targetIdentities) && targetIdentities[i] !== undefined)
                    ? targetIdentities[i]
                    : null;
                const identity = providedIdentity ? this.normalizeTargetIdentity(providedIdentity) : this.normalizeTargetIdentity(raw);
                const isValid = !!identity && identity.startsWith('http');

                const row = {
                    rowId,
                    sourceRowId: actualRowNumber,   // [F7] actual file line number / logical record number
                    importId: batchImportId,
                    campaignRunId: batchImportId,
                    rawInputUrl: raw,
                    targetIdentity: isValid ? identity : null, // [F7] link preserved source row to extracted target identity
                    status: isValid ? 'PENDING' : 'INVALID_INPUT',
                    attemptId: null,
                    createdAt: Date.now()
                };

                this.importRows.push(row);
                createdRows.push(row);

                if (isValid && !this.targets.has(identity)) {
                    this.targets.set(identity, {
                        targetIdentity: identity,
                        rawSampleUrl: raw,
                        isSuppressed: false,
                        suppressionReason: null,
                        effectiveGeneration: 1,
                        lastAttemptId: null,
                        updatedTs: Date.now()
                    });
                }
            }

            await this.persist();
            return { importId: batchImportId, rows: createdRows };
        }

        /**
         * [Issue #6 R6.9G.10.3.7.1.4.5 P0 IDEMPOTENCY FIX]
         * Prepare a clean, isolated Owner Functional Test Run.
         * 1. Preserves public history and targets.
         * 2. Unsuppresses the approved test fixtures.
         * 3. Clears any prior test attempts on those test fixtures from this test run scope.
         * 4. Cleans up prior owner_test_ rows from importRows so tests don't accumulate.
         * 5. Ingests exactly the test fixtures under ownerTestRunId.
         */
        async prepareOwnerTestRun(fixtures = [], runId = null) {
            const ownerTestRunId = runId || `owner_test_run_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
            this.activeCampaignRunId = ownerTestRunId;

            const fixtureList = Array.isArray(fixtures) && fixtures.length > 0 ? fixtures : [
                'http://127.0.0.1:8088/contact-standard.html',
                'http://127.0.0.1:8088/contact-dropdown-checkbox.html',
                'http://127.0.0.1:8088/contact-numeric.html',
                'http://127.0.0.1:8088/subscribe-no-message.html',
                'http://127.0.0.1:8088/reservation-no-message.html',
                'http://127.0.0.1:8088/no-contact-page.html',
                'http://127.0.0.1:8088/index.html'
            ];

            const fixtureIdentities = new Set();
            for (const f of fixtureList) {
                fixtureIdentities.add(f);
                const norm = this.normalizeTargetIdentity(f);
                if (norm) fixtureIdentities.add(norm);
            }

            // 1. Unsuppress approved loopback test fixtures
            for (const fixUrl of fixtureList) {
                const norm = this.normalizeTargetIdentity(fixUrl) || fixUrl;
                const target = this.targets.get(norm) || this.targets.get(fixUrl);
                if (target) {
                    target.isSuppressed = false;
                    target.suppressionReason = null;
                    target.lastAttemptId = null;
                    target.effectiveGeneration = this.currentGeneration;
                }
            }

            // 2. Remove prior attempts that belong to owner_test_ runs OR match the test fixtures
            this.attempts = this.attempts.filter(a => {
                if (a.campaignRunId && a.campaignRunId.startsWith('owner_test_')) return false;
                const aNorm = this.normalizeTargetIdentity(a.targetIdentity) || a.targetIdentity;
                if (fixtureIdentities.has(aNorm) || fixtureIdentities.has(a.targetIdentity)) return false;
                return true;
            });

            // 3. Remove prior owner_test_ import rows and rows matching test fixtures so they don't accumulate
            this.importRows = this.importRows.filter(r => {
                if (r.importId && r.importId.startsWith('owner_test_')) return false;
                if (r.campaignRunId && r.campaignRunId.startsWith('owner_test_')) return false;
                const rNorm = this.normalizeTargetIdentity(r.targetIdentity || r.rawInputUrl) || r.rawInputUrl;
                if (fixtureIdentities.has(rNorm) || fixtureIdentities.has(r.rawInputUrl)) return false;
                return true;
            });

            // 4. Ingest the test fixtures cleanly into importRows
            const sourceRowNumbers = fixtureList.map((_, i) => i + 1);
            await this.ingestImportRows(fixtureList, ownerTestRunId, sourceRowNumbers, fixtureList);

            await this.persist();

            // 5. Invariant check: ensure zero suppression / prior attempt intersection
            let staleCount = 0;
            const staleIdentities = [];
            for (const fixUrl of fixtureList) {
                const norm = this.normalizeTargetIdentity(fixUrl) || fixUrl;
                const isSupp = this.isSuppressed(norm);
                const hasPrior = this.hasPriorAttempt(norm);
                if (isSupp || hasPrior) {
                    staleCount++;
                    staleIdentities.push(norm);
                }
            }

            return {
                campaignRunId: ownerTestRunId,
                fixturesCount: fixtureList.length,
                requestedCount: fixtureList.length,
                executableCount: fixtureList.length - staleCount,
                staleCount,
                staleIdentities
            };
        }

        /**
         * Clean up test run scope on restore
         */
        async cleanupOwnerTestRun(previousRunId = null) {
            this.activeCampaignRunId = previousRunId || null;
            this.attempts = this.attempts.filter(a => !(a.campaignRunId && a.campaignRunId.startsWith('owner_test_')));
            this.importRows = this.importRows.filter(r => !(r.importId && r.importId.startsWith('owner_test_')) && !(r.campaignRunId && r.campaignRunId.startsWith('owner_test_')));
            await this.persist();
            return { success: true };
        }

        /**
         * [RC27] Tenant-safe site deduplication key.
         * - Loopback (127.0.0.1/localhost) & shared multi-tenant hosts (wixsite, sites.google, linktr.ee, etc.):
         *   uses full canonical URL so distinct tenants and local test fixtures NEVER collide.
         * - Dedicated single-business domains (e.g. example.com, www.example.com/contact):
         *   uses normalized root hostname (`host:<hostname>`) so homepage + /contact + www/http variants
         *   of the same business are detected as duplicates and never registered twice.
         */
        getSiteDedupeKey(rawUrl) {
            const norm = this.normalizeTargetIdentity(rawUrl);
            if (!norm) return '';
            try {
                const parsed = new URL(norm);
                const host = (parsed.hostname || '').toLowerCase();
                if (!host) return `url:${norm}`;
                const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
                const multiTenantSuffixes = [
                    'wixsite.com', 'sites.google.com', 'docs.google.com', 'forms.gle',
                    'github.io', 'gitlab.io', 'netlify.app', 'vercel.app', 'pages.dev',
                    'blogspot.com', 'wordpress.com', 'squarespace.com', 'myshopify.com',
                    'shopify.com', 'weebly.com', 'godaddysites.com', 'carrd.co',
                    'linktr.ee', 'jotform.com', 'typeform.com', 'tally.so', 'airtable.com',
                    'tumblr.com', 'medium.com', 'substack.com', 'facebook.com',
                    'instagram.com', 'linkedin.com', 'yelp.com', 'google.com'
                ];
                const isMultiTenant = isLoopback || multiTenantSuffixes.some(s => host === s || host.endsWith('.' + s));
                if (isMultiTenant) {
                    return `url:${norm}`;
                }
                return `host:${host}`;
            } catch (_) {
                return `url:${norm}`;
            }
        }

        /**
         * P2A-3: Check if a target identity is suppressed for the active generation
         */
        isSuppressed(targetIdentity) {
            const norm = this.normalizeTargetIdentity(targetIdentity) || targetIdentity;
            const target = this.targets.get(norm) || this.targets.get(targetIdentity);
            if (!target) return false;
            if (!target.isSuppressed) return false;
            // Suppressed if target's effective generation has not been reset past current generation
            return target.effectiveGeneration <= this.currentGeneration;
        }

        /**
         * [RC27] Authoritative Anti-Double-Registration & Duplicate Check
         * Checks BOTH exact canonical URL and tenant-safe business hostname across targets + attempts
         * (including targetIdentity, sourceUrl, contactPageUrl, formPageUrl, submittedFromUrl).
         * Respects applySelectiveReset / applyGlobalReset generations so explicitly reset targets can be re-sent.
         */
        checkDuplicateOrSuppressed(rawUrl, options = {}) {
            const normId = this.normalizeTargetIdentity(rawUrl) || (rawUrl || '').trim();
            const siteKey = this.getSiteDedupeKey(rawUrl);
            const retryExcludingSuccess = Boolean(options.retryExcludingSuccess);
            const skipPreviouslyAttempted = retryExcludingSuccess ? false : (options.skipPreviouslyAttempted !== false);
            const matchBySiteHost = Boolean(siteKey && siteKey.startsWith('host:'));
            const curGen = this.currentGeneration || 1;

            if (!normId) {
                return { blocked: false, reason: null, matchType: null, normalizedId: normId, siteKey };
            }

            // Helper: was this specific target explicitly released via selective reset?
            const exactTarget = this.targets.get(normId) || this.targets.get(rawUrl);
            const exactReleasedBySelectiveReset = Boolean(
                exactTarget && !exactTarget.isSuppressed && Number(exactTarget.effectiveGeneration) > curGen
            );

            // 1. Exact canonical target suppression (CONFIRMED_SUCCESS; plus DELIVERY_UNKNOWN unless retryExcludingSuccess)
            if (this.isSuppressed(normId)) {
                const isDeliveryUnknownSup = exactTarget?.suppressionReason === 'DELIVERY_UNKNOWN';
                if (!retryExcludingSuccess || !isDeliveryUnknownSup) {
                    return {
                        blocked: true,
                        reason: isDeliveryUnknownSup
                            ? 'ALREADY_DELIVERY_UNKNOWN_SUPPRESSED'
                            : 'ALREADY_REGISTERED_SUPPRESSED',
                        matchType: 'EXACT_SUPPRESSED',
                        matchedTargetIdentity: normId,
                        normalizedId: normId,
                        siteKey
                    };
                }
            }

            // 2. Same-business-site suppression across targets (e.g. site.com/ succeeded -> site.com/contact blocked)
            if (matchBySiteHost && !exactReleasedBySelectiveReset) {
                for (const [identity, tgt] of this.targets.entries()) {
                    if (!tgt || !tgt.isSuppressed) continue;
                    if (tgt.effectiveGeneration > curGen) continue;
                    if (retryExcludingSuccess && tgt.suppressionReason === 'DELIVERY_UNKNOWN') continue;
                    if (this.getSiteDedupeKey(identity) === siteKey) {
                        return {
                            blocked: true,
                            reason: tgt.suppressionReason === 'DELIVERY_UNKNOWN'
                                ? 'SAME_SITE_DELIVERY_UNKNOWN_SUPPRESSED'
                                : 'SAME_SITE_ALREADY_REGISTERED',
                            matchType: 'SITE_HOST_SUPPRESSED',
                            matchedTargetIdentity: identity,
                            normalizedId: normId,
                            siteKey
                        };
                    }
                }
            }

            // 3. Durable attempts check
            //    - Standard mode: always block CONFIRMED_SUCCESS / DELIVERY_UNKNOWN / SUBMIT_PENDING in current gen,
            //      plus FAILURE / PREPARING when skipPreviouslyAttempted is enabled.
            //    - retryExcludingSuccess mode: strictly block ONLY CONFIRMED_SUCCESS / SUCCESS (exact & same-site),
            //      so FAILURE / TIMEOUT / DELIVERY_UNKNOWN / SKIPPED / PREPARING targets can be retried cleanly.
            const registeredStatuses = retryExcludingSuccess
                ? ['CONFIRMED_SUCCESS', 'SUCCESS']
                : ['CONFIRMED_SUCCESS', 'SUCCESS', 'DELIVERY_UNKNOWN', 'SUBMIT_PENDING'];
            const attemptedStatuses = options.statuses || [
                'PREPARING', 'SUBMIT_PENDING', 'CONFIRMED_SUCCESS', 'SUCCESS', 'FAILURE', 'DELIVERY_UNKNOWN'
            ];

            for (const att of this.attempts) {
                if (!att) continue;
                if (att.status === 'INVALID_INPUT' || att.reasonCode === 'INVALID_INPUT') continue;
                const attGen = att.generation !== undefined ? att.generation : (att.generationId !== undefined ? att.generationId : curGen);
                // Respect global reset (applyGlobalReset increments currentGeneration)
                if (attGen < curGen) continue;

                const attNorm = this.normalizeTargetIdentity(att.targetIdentity) || att.targetIdentity;
                const isExactMatch = (attNorm === normId || att.targetIdentity === rawUrl);
                let isSiteMatch = false;
                if (!isExactMatch && matchBySiteHost) {
                    const candidateUrls = [
                        att.targetIdentity,
                        att.sourceUrl,
                        att.contactPageUrl,
                        att.formPageUrl,
                        att.submittedFromUrl
                    ];
                    for (const cu of candidateUrls) {
                        if (cu && this.getSiteDedupeKey(cu) === siteKey) {
                            isSiteMatch = true;
                            break;
                        }
                    }
                }
                if (!isExactMatch && !isSiteMatch) continue;
                if (exactReleasedBySelectiveReset) continue;

                // Respect selective reset on the matched target as well
                const matchedTgt = this.targets.get(attNorm);
                if (matchedTgt && !matchedTgt.isSuppressed && Number(matchedTgt.effectiveGeneration) > curGen) {
                    continue;
                }

                if (registeredStatuses.includes(att.status)) {
                    return {
                        blocked: true,
                        reason: att.status === 'DELIVERY_UNKNOWN'
                            ? 'ALREADY_DELIVERY_UNKNOWN'
                            : (att.status === 'SUBMIT_PENDING' ? 'SUBMIT_ALREADY_PENDING' : 'ALREADY_REGISTERED_SUCCESS'),
                        matchType: isExactMatch ? 'EXACT_REGISTERED' : 'SITE_HOST_REGISTERED',
                        matchedTargetIdentity: attNorm,
                        matchedAttemptId: att.attemptId,
                        normalizedId: normId,
                        siteKey
                    };
                }

                if (skipPreviouslyAttempted && attemptedStatuses.includes(att.status)) {
                    return {
                        blocked: true,
                        reason: 'PREVIOUSLY_ATTEMPTED',
                        matchType: isExactMatch ? 'EXACT_ATTEMPTED' : 'SITE_HOST_ATTEMPTED',
                        matchedTargetIdentity: attNorm,
                        matchedAttemptId: att.attemptId,
                        normalizedId: normId,
                        siteKey
                    };
                }
            }

            return { blocked: false, reason: null, matchType: null, normalizedId: normId, siteKey };
        }

        /**
         * [Phase 2B+ / Reliability R1] Check if a target has a durable prior execution attempt.
         * Counts: PREPARING, SUBMIT_PENDING, CONFIRMED_SUCCESS, FAILURE, DELIVERY_UNKNOWN.
         * Does NOT count: import-only rows, INVALID_INPUT with zero actual attempt.
         */
        hasPriorAttempt(targetIdentity, options = {}) {
            if (!targetIdentity) return false;
            const normId = this.normalizeTargetIdentity(targetIdentity) || targetIdentity;
            const allowedStatuses = options.statuses || [
                'PREPARING', 'SUBMIT_PENDING', 'CONFIRMED_SUCCESS', 'FAILURE', 'DELIVERY_UNKNOWN'
            ];
            return this.attempts.some(att => {
                if (att.targetIdentity !== normId && att.targetIdentity !== targetIdentity) return false;
                if (att.status === 'INVALID_INPUT' || att.reasonCode === 'INVALID_INPUT') return false;
                return allowedStatuses.includes(att.status);
            });
        }

        /**
         * P2A-2: Record an actual execution attempt.
         * @param {string|object} targetOrDesc - Raw URL string OR descriptor object {targetIdentity, ...}
         * @param {object} [opts] - Optional override: { outcome, reason }
         */
        async recordAttempt(targetOrDesc, opts = {}) {
            // Accept either a raw URL string or a full descriptor object
            let descriptor;
            if (typeof targetOrDesc === 'string') {
                const identity = this.normalizeTargetIdentity(targetOrDesc);
                descriptor = {
                    targetIdentity: identity || targetOrDesc,
                    sourceUrl: targetOrDesc,
                    sessionId: opts.sessionId || null,
                    templateId: opts.templateId || null,
                    templateVersion: opts.templateVersion || 1,
                    targetToken: opts.targetToken || null,
                    campaignRunId: opts.campaignRunId || undefined,
                    generation: opts.generation !== undefined ? opts.generation : undefined,
                    generationId: opts.generationId || opts.generation || undefined,
                    importId: opts.importId || null,
                    status: opts.status || (opts.outcome ? (opts.outcome === 'SUCCESS' ? 'CONFIRMED_SUCCESS' : 'FAILURE') : 'PREPARING'),
                    reasonCode: opts.reason || opts.reasonCode || 'PREPARING',
                    failureClass: opts.failureClass || null,
                    contactPageUrl: opts.contactPageUrl || null,
                    formPageUrl: opts.formPageUrl || null,
                    selectedCandidateUrl: opts.selectedCandidateUrl || null,
                    submittedFromUrl: opts.submittedFromUrl || null,
                    resultUrl: opts.resultUrl || null,
                    contactDiscoverySource: opts.contactDiscoverySource || null,
                    contactDiscoveryConfidence: opts.contactDiscoveryConfidence,
                    emailsFound: opts.emailsFound
                };
            } else {
                descriptor = targetOrDesc;
            }

            const targetIdentity = descriptor.targetIdentity || (descriptor.targetUrl ? this.normalizeTargetIdentity(descriptor.targetUrl) : '') || descriptor.targetUrl || '';
            const { sessionId, templateId, templateVersion, status, reasonCode, timing = {}, evidence = {} } = descriptor;
            const attemptId = `att_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;

            const sourceUrl = descriptor.sourceUrl || (typeof targetOrDesc === 'string' ? targetOrDesc : targetIdentity);
            let sourceHostname = '';
            try { sourceHostname = new URL(sourceUrl).hostname; } catch (_) { sourceHostname = targetIdentity; }

            const contactPageUrl = descriptor.contactPageUrl || null;
            let contactPageHostname = '';
            if (contactPageUrl) {
                try { contactPageHostname = new URL(contactPageUrl).hostname; } catch (_) { contactPageHostname = ''; }
            }

            const startedAt = timing.intentTime || Date.now();
            const attemptGen = descriptor.generation ?? opts.generation ?? this.currentGeneration;
            const attemptGenId = descriptor.generationId ?? descriptor.generation ?? opts.generationId ?? opts.generation ?? this.currentGeneration;
            const attempt = {
                attemptId,
                targetIdentity,
                sessionId,
                templateId,
                templateVersion: templateVersion || 1,
                targetToken: descriptor.targetToken || null,
                campaignRunId: descriptor.campaignRunId ?? opts.campaignRunId ?? this.activeCampaignRunId ?? 'run_default',
                generation: attemptGen,
                generationId: attemptGenId,
                importId: descriptor.importId || opts.importId || null,
                status: status || 'DELIVERY_UNKNOWN',
                reasonCode: reasonCode || 'UNKNOWN',
                failureClass: descriptor.failureClass || null,
                sourceUrl,
                sourceHostname,
                selectedCandidateUrl: descriptor.selectedCandidateUrl || null,
                contactPageUrl,
                contactPageHostname,
                contactDiscoverySource: descriptor.contactDiscoverySource || null,
                contactDiscoveryConfidence: descriptor.contactDiscoveryConfidence !== undefined ? descriptor.contactDiscoveryConfidence : 1.0,
                formPageUrl: descriptor.formPageUrl || null,
                submittedFromUrl: descriptor.submittedFromUrl || null,
                resultUrl: descriptor.resultUrl || null,
                receiptId: descriptor.receiptId || null,
                externalFormUrl: descriptor.externalFormUrl || null,
                formDetectionStatus: descriptor.formDetectionStatus || 'NOT_FOUND',
                autofillStatus: descriptor.autofillStatus || 'N_A',
                submissionStatus: descriptor.submissionStatus || status || 'PREPARING',
                captchaStatus: descriptor.captchaStatus || 'NONE',
                ownerManualConfirmed: !!descriptor.ownerManualConfirmed,
                isPreSubmitLocked: false,
                emailsFound: descriptor.emailsFound || 0,
                privacyMode: descriptor.privacyMode ?? opts.privacyMode ?? null,
                privacyTransport: descriptor.privacyTransport ?? opts.privacyTransport ?? null,
                privacyGatePassed: descriptor.privacyGatePassed !== undefined ? descriptor.privacyGatePassed : (opts.privacyGatePassed !== undefined ? opts.privacyGatePassed : true),
                privacyGateCheckedAt: descriptor.privacyGateCheckedAt || opts.privacyGateCheckedAt || null,
                privacyFailureReason: descriptor.privacyFailureReason || opts.privacyFailureReason || null,
                startedAt: startedAt,
                settledAt: null,
                timing: {
                    intentTime: startedAt,
                    finalizedTime: timing.finalizedTime || null,
                    durationMs: timing.durationMs || 0
                },
                evidence: evidence || {},
                outcomeEvidence: descriptor.outcomeEvidence || (opts.outcomeEvidence ? { ...this._createDefaultOutcomeEvidence(), ...opts.outcomeEvidence } : this._createDefaultOutcomeEvidence()),
                createdAt: Date.now()
            };

            this.attempts.push(attempt);

            // Ensure target record exists
            if (!this.targets.has(targetIdentity)) {
                this.targets.set(targetIdentity, {
                    targetIdentity,
                    rawSampleUrl: typeof targetOrDesc === 'string' ? targetOrDesc : targetIdentity,
                    isSuppressed: false,
                    suppressionReason: null,
                    effectiveGeneration: attemptGen,
                    lastAttemptId: null,
                    updatedTs: Date.now()
                });
            }

            // Update Target durable suppression state
            const target = this.targets.get(targetIdentity);
            if (target) {
                const preservePriorSuppressed = target.isSuppressed && (status === 'SKIPPED' || status === 'HISTORY_SKIPPED');
                if (!preservePriorSuppressed) {
                    target.lastAttemptId = attemptId;
                }
                target.updatedTs = Date.now();
                // Both CONFIRMED_SUCCESS and DELIVERY_UNKNOWN trigger suppression
                if (status === 'CONFIRMED_SUCCESS' || status === 'DELIVERY_UNKNOWN') {
                    target.isSuppressed = true;
                    target.suppressionReason = status;
                    target.effectiveGeneration = attemptGen;
                }
            }

            // Link attempt back to corresponding ImportRows
            let linked = false;
            for (const row of this.importRows) {
                const matchesRun = descriptor.campaignRunId ? (row.importId === descriptor.campaignRunId || row.campaignRunId === descriptor.campaignRunId) : true;
                if (matchesRun && row.targetIdentity === targetIdentity && !row.attemptId) {
                    row.attemptId = attemptId;
                    row.status = status;
                    linked = true;
                    break;
                }
            }
            if (!linked) {
                for (const row of this.importRows) {
                    if (row.targetIdentity === targetIdentity && !row.attemptId) {
                        row.attemptId = attemptId;
                        row.status = status;
                        break;
                    }
                }
            }

            // Do NOT persist here when status is PENDING_INTENT — caller will persist after
            if (status !== 'PENDING_INTENT') {
                await this.persist();
            }
            return { attemptId, attempt };
        }

        /**
         * [Section J & Hotfix R2] Update attempt contact page info with targetToken validation
         */
        updateAttemptContact(attemptId, contactInfo = {}, targetToken = null) {
            const attempt = this.attempts.find(a => a.attemptId === attemptId);
            if (!attempt) return false;

            // Attempt-scoped history write guard
            const incomingToken = targetToken || contactInfo.targetToken;
            if (attempt.targetToken && incomingToken && attempt.targetToken !== incomingToken) {
                console.warn(`[HistoryStore] HISTORY_STALE_DISCOVERY_WRITE_BLOCKED attemptId=${attemptId}`);
                return false;
            }

            if (incomingToken && !attempt.targetToken) {
                attempt.targetToken = incomingToken;
            }

            if (contactInfo.selectedCandidateUrl) {
                attempt.selectedCandidateUrl = contactInfo.selectedCandidateUrl;
            }

            if (contactInfo.committedContactUrl) {
                attempt.committedContactUrl = contactInfo.committedContactUrl;
                attempt.contactPageUrl = contactInfo.committedContactUrl;
                try {
                    attempt.contactPageHostname = new URL(contactInfo.committedContactUrl).hostname || '';
                } catch (_) {}
            }
            if (contactInfo.committedFormUrl) {
                attempt.committedFormUrl = contactInfo.committedFormUrl;
                attempt.formPageUrl = contactInfo.committedFormUrl;
            }

            // Only update contactPageUrl/formPageUrl if not locked before submit
            if (!attempt.isPreSubmitLocked) {
                if (contactInfo.contactPageUrl) {
                    try {
                        const parsed = new URL(contactInfo.contactPageUrl);
                        const isRoot = parsed.pathname === '/' || parsed.pathname === '';
                        // Do not overwrite committed contact URL or specific URL with root
                        if (!attempt.committedContactUrl && !(isRoot && attempt.contactPageUrl && !attempt.contactPageUrl.endsWith('/'))) {
                            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                                attempt.contactPageUrl = contactInfo.contactPageUrl;
                                attempt.contactPageHostname = parsed.hostname || '';
                            }
                        }
                    } catch (_) {}
                }
                if (contactInfo.formPageUrl) {
                    try {
                        const parsed = new URL(contactInfo.formPageUrl);
                        const isRoot = parsed.pathname === '/' || parsed.pathname === '';
                        if (!attempt.committedFormUrl && !(isRoot && attempt.formPageUrl && !attempt.formPageUrl.endsWith('/'))) {
                            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                                attempt.formPageUrl = contactInfo.formPageUrl;
                            }
                        }
                    } catch (_) {}
                }
            }

            // Lock pre-submit URLs if requested (applied after assigning URLs)
            if (contactInfo.lockPreSubmitUrls) {
                attempt.isPreSubmitLocked = true;
                if (contactInfo.submittedFromUrl) {
                    attempt.submittedFromUrl = contactInfo.submittedFromUrl;
                }
            }

            if (contactInfo.submittedFromUrl && !attempt.submittedFromUrl) {
                attempt.submittedFromUrl = contactInfo.submittedFromUrl;
            }
            if (contactInfo.resultUrl) {
                attempt.resultUrl = contactInfo.resultUrl;
            }
            if (contactInfo.externalFormUrl) attempt.externalFormUrl = contactInfo.externalFormUrl;
            if (contactInfo.formDetectionStatus) attempt.formDetectionStatus = contactInfo.formDetectionStatus;
            if (contactInfo.autofillStatus) attempt.autofillStatus = contactInfo.autofillStatus;
            if (contactInfo.captchaStatus) attempt.captchaStatus = contactInfo.captchaStatus;
            if (contactInfo.contactDiscoverySource) attempt.contactDiscoverySource = contactInfo.contactDiscoverySource;
            if (contactInfo.contactDiscoveryConfidence !== undefined) attempt.contactDiscoveryConfidence = contactInfo.contactDiscoveryConfidence;
            if (contactInfo.emailsFound !== undefined) attempt.emailsFound = contactInfo.emailsFound;
            if (contactInfo.privacyMode !== undefined) attempt.privacyMode = contactInfo.privacyMode;
            if (contactInfo.privacyTransport !== undefined) attempt.privacyTransport = contactInfo.privacyTransport;
            if (contactInfo.privacyGatePassed !== undefined) attempt.privacyGatePassed = contactInfo.privacyGatePassed;
            if (contactInfo.privacyGateCheckedAt !== undefined) attempt.privacyGateCheckedAt = contactInfo.privacyGateCheckedAt;
            if (contactInfo.privacyFailureReason !== undefined) attempt.privacyFailureReason = contactInfo.privacyFailureReason;
            return true;
        }

        /**
         * R6.9A: Canonical terminal statuses
         */
        normalizeTerminalStatus(status, reason) {
            const s = String(status || '').toUpperCase();
            const r = String(reason || '').toUpperCase();
            // [R6.9A Acceptance Directive] Non-inquiry forms (login, newsletter, booking, search, etc.)
            // are NOT delivery failures. They are canonically classified as SKIPPED.
            if (s.startsWith('NON_INQUIRY') || s.includes('NON_INQUIRY') || r.startsWith('NON_INQUIRY') || r.includes('NON_INQUIRY') || s === 'SKIPPED' || s === 'HISTORY_SKIPPED' || r === 'SKIPPED' || r.includes('SKIPPED') || s === 'EXPECTED_FAIL_PASS' || r.includes('EXPECTED_FAIL_PASS') || s === 'WOULD_SUBMIT' || r === 'WOULD_SUBMIT' || r.includes('WOULD_SUBMIT')) {
                return 'SKIPPED';
            }
            if (s === 'CONFIRMED_SUCCESS' || s === 'SUCCESS' || s === 'CONFIRMED_SUCCESS_COMPOSITE') return 'CONFIRMED_SUCCESS';
            if (s === 'DELIVERY_UNKNOWN' || s === 'UNKNOWN') return 'DELIVERY_UNKNOWN';
            if (s === 'TIMEOUT_LOCAL' || s === 'TIMEOUT') return 'TIMEOUT_LOCAL';
            if (s === 'TIMEOUT_GLOBAL') return 'TIMEOUT_GLOBAL';
            if (s === 'PREPARING' || s === 'REQUEUED' || s === 'IN_PROGRESS' || s === 'PENDING') return 'NON_TERMINAL';
            if (s === 'PAUSED_UNKNOWN' || s === 'INTERRUPTED' || s === 'PAUSED') return 'PAUSED_UNKNOWN';
            return 'FAILURE';
        }

        isTerminalStatus(status) {
            if (!status) return false;
            const s = String(status).toUpperCase();
            return [
                'CONFIRMED_SUCCESS', 'SUCCESS', 'CONFIRMED_SUCCESS_COMPOSITE',
                'DELIVERY_UNKNOWN', 'UNKNOWN',
                'TIMEOUT_LOCAL', 'TIMEOUT_GLOBAL', 'TIMEOUT',
                'FAILURE', 'FAILED',
                'SKIPPED', 'HISTORY_SKIPPED', 'WOULD_SUBMIT',
                'PAUSED_UNKNOWN', 'INTERRUPTED', 'PAUSED'
            ].includes(s);
        }

        /**
         * R6.9A Section 4: Single Atomic Settlement Path
         * @param {string} attemptId - ID of attempt to settle
         * @param {string} terminalStatus - Canonical status: CONFIRMED_SUCCESS, DELIVERY_UNKNOWN, FAILURE, TIMEOUT_LOCAL, TIMEOUT_GLOBAL, SKIPPED, PAUSED_UNKNOWN
         * @param {string} reason - Detailed reason string
         * @param {object} evidence - Structured outcomeEvidence fields
         * @param {object} extra - Additional metadata (urls, token, etc.)
         */
        async settleCanonicalAttempt(attemptId, terminalStatus, reason, evidence = {}, extra = {}) {
            const attempt = this.attempts.find(a => a.attemptId === attemptId);
            if (!attempt) return { settled: false, reason: 'ATTEMPT_NOT_FOUND' };

            // Attempt-scoped token check
            if (extra.targetToken && attempt.targetToken && attempt.targetToken !== extra.targetToken) {
                console.warn(`[HistoryStore] HISTORY_STALE_DISCOVERY_WRITE_BLOCKED settleCanonicalAttempt attemptId=${attemptId}`);
                return { settled: false, reason: 'HISTORY_STALE_DISCOVERY_WRITE_BLOCKED' };
            }

            const canonicalStatus = this.normalizeTerminalStatus(terminalStatus, reason);

            // [Point 4: Terminal Immutability Guard]
            if (this.isTerminalStatus(attempt.status)) {
                if (attempt.status === canonicalStatus) {
                    // Idempotent re-settlement: return existing record without modifying counters/timestamps
                    return { settled: true, attemptId, status: attempt.status, attempt, idempotent: true };
                }
                console.warn(`[SETTLEMENT_REJECTED] attemptId=${attemptId} priorStatus=${attempt.status} rejectedStatus=${canonicalStatus} reason=TERMINAL_ALREADY_SETTLED`);
                return {
                    settled: false,
                    reason: 'TERMINAL_ALREADY_SETTLED',
                    attemptId,
                    priorStatus: attempt.status,
                    rejectedStatus: canonicalStatus,
                    attempt
                };
            }
            const now = Date.now();
            const reasonCode = reason || (canonicalStatus === 'CONFIRMED_SUCCESS' ? 'SUCCESS_CONFIRMED' : canonicalStatus);

            attempt.status = canonicalStatus;
            attempt.reasonCode = reasonCode;
            attempt.settledAt = now;
            attempt.timing.finalizedTime = now;
            const startTime = attempt.startedAt || attempt.timing.intentTime || attempt.createdAt || now;
            attempt.timing.durationMs = Math.max(0, now - startTime);

            // Merge structured outcomeEvidence
            if (!attempt.outcomeEvidence) {
                attempt.outcomeEvidence = this._createDefaultOutcomeEvidence();
            }
            if (evidence && typeof evidence === 'object') {
                Object.assign(attempt.outcomeEvidence, evidence);
                attempt.outcomeEvidence.evidenceTimestamp = now;
            }

            // Failure classification
            if (canonicalStatus === 'FAILURE') {
                attempt.failureClass = extra.failureClass || this.classifyFailure(canonicalStatus, reasonCode, attempt.outcomeEvidence);
            } else {
                attempt.failureClass = null;
            }

            if (extra) {
                if (extra.receiptId) attempt.receiptId = extra.receiptId;
                else if (evidence && evidence.receiptId) attempt.receiptId = evidence.receiptId;
                if (extra.resultUrl) attempt.resultUrl = extra.resultUrl;
                if (extra.selectedCandidateUrl && !attempt.selectedCandidateUrl) attempt.selectedCandidateUrl = extra.selectedCandidateUrl;
                if (extra.submittedFromUrl && !attempt.submittedFromUrl) attempt.submittedFromUrl = extra.submittedFromUrl;
                if (extra.committedContactUrl) {
                    attempt.committedContactUrl = extra.committedContactUrl;
                    attempt.contactPageUrl = extra.committedContactUrl;
                    try { attempt.contactPageHostname = new URL(extra.committedContactUrl).hostname || ''; } catch (_) {}
                }
                if (extra.committedFormUrl) {
                    attempt.committedFormUrl = extra.committedFormUrl;
                    attempt.formPageUrl = extra.committedFormUrl;
                }
                if (attempt.committedContactUrl) attempt.contactPageUrl = attempt.committedContactUrl;
                if (attempt.committedFormUrl) attempt.formPageUrl = attempt.committedFormUrl;

                if (!attempt.isPreSubmitLocked) {
                    if (extra.contactPageUrl && !attempt.contactPageUrl) {
                        try {
                            const parsed = new URL(extra.contactPageUrl);
                            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                                attempt.contactPageUrl = extra.contactPageUrl;
                                attempt.contactPageHostname = parsed.hostname || '';
                            }
                        } catch (_) {}
                    }
                    if (extra.formPageUrl && !attempt.formPageUrl) {
                        try {
                            const parsed = new URL(extra.formPageUrl);
                            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                                attempt.formPageUrl = extra.formPageUrl;
                                attempt.formPageHostname = parsed.hostname || '';
                            }
                        } catch (_) {}
                    }
                    if (!attempt.contactPageUrl && canonicalStatus === 'CONFIRMED_SUCCESS' && attempt.selectedCandidateUrl) {
                        try {
                            const parsed = new URL(attempt.selectedCandidateUrl);
                            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                                attempt.contactPageUrl = attempt.selectedCandidateUrl;
                                attempt.contactPageHostname = parsed.hostname || '';
                            }
                        } catch (_) {}
                    }
                }
                if (extra.contactDiscoverySource && !attempt.contactDiscoverySource) {
                    attempt.contactDiscoverySource = extra.contactDiscoverySource;
                }
                if (extra.externalFormUrl) attempt.externalFormUrl = extra.externalFormUrl;
                if (extra.formDetectionStatus) attempt.formDetectionStatus = extra.formDetectionStatus;
                if (extra.autofillStatus) attempt.autofillStatus = extra.autofillStatus;
                if (extra.submissionStatus) attempt.submissionStatus = extra.submissionStatus;
                else if (extra.ownerManualConfirmed) attempt.submissionStatus = 'OWNER_MANUAL_CONFIRMED';
                else attempt.submissionStatus = canonicalStatus;
                if (extra.captchaStatus) attempt.captchaStatus = extra.captchaStatus;
                if (extra.ownerManualConfirmed !== undefined) attempt.ownerManualConfirmed = !!extra.ownerManualConfirmed;
                if (extra.emailsFound !== undefined) attempt.emailsFound = extra.emailsFound;
                if (extra.confirmationStrength) attempt.confirmationStrength = extra.confirmationStrength;
            }

            // Update suppression state on target
            const target = this.targets.get(attempt.targetIdentity);
            if (target) {
                const preservePriorSuppressed = target.isSuppressed && canonicalStatus === 'SKIPPED';
                if (!preservePriorSuppressed) {
                    target.lastAttemptId = attemptId;
                }
                target.updatedTs = now;
                const effGen = attempt.generation ?? this.currentGeneration;
                if (canonicalStatus === 'CONFIRMED_SUCCESS' || canonicalStatus === 'DELIVERY_UNKNOWN') {
                    target.isSuppressed = true;
                    target.suppressionReason = canonicalStatus;
                    target.effectiveGeneration = effGen;
                } else if (canonicalStatus === 'FAILURE') {
                    target.isSuppressed = false;
                } else if (canonicalStatus === 'SKIPPED' && extra.suppressTarget && !target.isSuppressed) {
                    target.isSuppressed = true;
                    target.suppressionReason = 'SKIPPED';
                    target.effectiveGeneration = effGen;
                }
            }

            // Update linked import rows
            const targetIdentity = attempt.targetIdentity || (target ? target.targetIdentity : null);
            for (const row of this.importRows) {
                if (row.attemptId === attemptId || (targetIdentity && row.targetIdentity === targetIdentity && (row.campaignRunId === attempt.campaignRunId || row.importId === attempt.campaignRunId || (attempt.campaignRunId && attempt.campaignRunId.startsWith('owner_test_') && ((row.campaignRunId && row.campaignRunId.startsWith('owner_test_')) || (row.importId && row.importId.startsWith('owner_test_'))))))) {
                    row.status = canonicalStatus;
                    if (!row.attemptId) row.attemptId = attemptId;
                }
            }

            await this.persist();
            return { settled: true, attemptId, status: canonicalStatus, attempt };
        }

        /**
         * R6.9A Addendum 5: Completely purge an attempt and its linked target/import rows
         * Guarantees zero synthetic artifact/state residue.
         */
        async purgeAttempt(attemptId, purgeTargetIfLast = true) {
            const idx = this.attempts.findIndex(a => a.attemptId === attemptId);
            let targetIdentity = null;
            if (idx !== -1) {
                targetIdentity = this.attempts[idx].targetIdentity;
                this.attempts.splice(idx, 1);
            }

            if (targetIdentity && purgeTargetIfLast) {
                const remaining = this.attempts.filter(a => a.targetIdentity === targetIdentity);
                if (remaining.length === 0) {
                    this.targets.delete(targetIdentity);
                } else {
                    const last = remaining[remaining.length - 1];
                    const target = this.targets.get(targetIdentity);
                    if (target) {
                        target.lastAttemptId = last.attemptId;
                        target.updatedTs = Date.now();
                        target.isSuppressed = (last.status === 'CONFIRMED_SUCCESS' || last.status === 'DELIVERY_UNKNOWN');
                        target.suppressionReason = target.isSuppressed ? last.status : null;
                        target.effectiveGeneration = last.generation ?? this.currentGeneration;
                    }
                }
            }

            // Unlink from any import rows
            for (const row of this.importRows) {
                if (row.attemptId === attemptId) {
                    row.attemptId = null;
                    row.status = null;
                }
            }

            await this.persist();
            return { purged: true, attemptId, targetIdentity };
        }

        /**
         * F8 & R6.9A: Backward-compatible settlement delegating to settleCanonicalAttempt.
         */
        async settleAttempt(attemptId, isSuccess, reason, extra = {}) {
            let terminalStatus;
            if (extra && extra.canonicalStatus) {
                terminalStatus = extra.canonicalStatus;
            } else if (reason === 'DELIVERY_UNKNOWN' || (extra && extra.isDeliveryUnknown)) {
                terminalStatus = 'DELIVERY_UNKNOWN';
            } else if (reason === 'INTERRUPTED_PAUSE' || reason === 'PAUSED_UNKNOWN') {
                terminalStatus = 'PAUSED_UNKNOWN';
            } else if (isSuccess) {
                terminalStatus = 'CONFIRMED_SUCCESS';
            } else {
                terminalStatus = 'FAILURE';
            }
            const evidence = extra.evidence || extra.outcomeEvidence || {};
            return await this.settleCanonicalAttempt(attemptId, terminalStatus, reason, evidence, extra);
        }

        /**
         * R6.9A Section 5: Authoritative Ledger Statistics
         * Scopes: 'currentGeneration' (default), 'currentRun', 'allHistory'
         */
        getLedgerStats(scope = 'currentGeneration', campaignRunId = null) {
            const targetRunId = campaignRunId || this.activeCampaignRunId;
            let scopedAttempts = this.attempts;

            if (scope === 'currentRun') {
                if (targetRunId) {
                    scopedAttempts = this.attempts.filter(a => a.campaignRunId === targetRunId);
                } else {
                    scopedAttempts = []; // [R6.9F] Never fall back to currentGeneration when currentRun is requested
                }
            } else if (scope === 'allHistory') {
                scopedAttempts = this.attempts;
            } else {
                scope = 'currentGeneration';
                scopedAttempts = this.attempts.filter(a => (a.generation === this.currentGeneration || a.generationId === this.currentGeneration || (!a.generation && !a.generationId)));
            }

            let success = 0;
            let failure = 0;
            let unknown = 0;
            let timeoutLocal = 0;
            let timeoutGlobal = 0;
            let skipped = 0;
            let paused = 0;
            const failureBreakdown = {};

            for (const att of scopedAttempts) {
                const s = this.normalizeTerminalStatus(att.status);
                if (s === 'NON_TERMINAL') continue;
                if (s === 'CONFIRMED_SUCCESS') {
                    success++;
                } else if (s === 'DELIVERY_UNKNOWN') {
                    unknown++;
                } else if (s === 'FAILURE') {
                    failure++;
                    const r = att.reasonCode || 'UNKNOWN_FAILURE';
                    failureBreakdown[r] = (failureBreakdown[r] || 0) + 1;
                } else if (s === 'TIMEOUT_LOCAL') {
                    timeoutLocal++;
                } else if (s === 'TIMEOUT_GLOBAL') {
                    timeoutGlobal++;
                } else if (s === 'SKIPPED') {
                    skipped++;
                } else if (s === 'PAUSED_UNKNOWN') {
                    paused++;
                }
            }

            const timeout = timeoutLocal + timeoutGlobal;
            const completed = success + failure + unknown + timeout + skipped + paused;
            const totalStarted = scopedAttempts.length;

            // Scoped ImportRow counts
            let scopedRows = this.importRows;
            if (scope === 'currentRun') {
                if (targetRunId) {
                    scopedRows = this.importRows.filter(r => r.importId === targetRunId || r.campaignRunId === targetRunId);
                    if (scopedRows.length === 0 && targetRunId.startsWith('owner_test_run_')) {
                        scopedRows = this.importRows.filter(r => r.campaignRunId && r.campaignRunId.startsWith('owner_test_run_'));
                    }
                } else {
                    scopedRows = [];
                }
            } else if (scope === 'currentGeneration') {
                scopedRows = this.importRows.filter(r => (r.generation === this.currentGeneration || r.generationId === this.currentGeneration || (!r.generation && !r.generationId)));
            }

            const totalImportRows = scopedRows.length;
            const pending = scopedRows.filter(r => r.status === 'PENDING').length;
            const invalid = scopedRows.filter(r => r.status === 'INVALID_INPUT').length;

            const logStr = `[LEDGER_STATS] scope=${scope} success=${success} failure=${failure} unknown=${unknown} timeout=${timeout} skipped=${skipped}`;

            return {
                scope,
                campaignRunId: targetRunId,
                totalStarted,
                totalImportRows,
                pending,
                invalid,
                success,
                failure,
                unknown,
                timeout,
                timeoutLocal,
                timeoutGlobal,
                skipped,
                paused,
                completed,
                failureBreakdown,
                logStr
            };
        }

        /**
         * R6.9A Section 10: Operator Visual Reconciliation
         * Mutates the SAME attempt atomically without creating a second attempt or double-counting.
         */
        async reconcileAttemptVisual(attemptId, newStatus, extra = {}) {
            if (newStatus !== 'CONFIRMED_SUCCESS' && newStatus !== 'FAILURE') {
                throw new Error(`Invalid visual reconciliation status: ${newStatus}`);
            }
            const attempt = this.attempts.find(a => a.attemptId === attemptId);
            if (!attempt) return { success: false, reconciled: false, reason: 'ATTEMPT_NOT_FOUND' };

            const priorStatus = attempt.status;
            attempt.priorStatus = priorStatus;
            attempt.status = newStatus;
            attempt.confirmationStrength = 'OWNER_VISUAL';
            attempt.reviewedAt = Date.now();
            if (!attempt.outcomeEvidence) {
                attempt.outcomeEvidence = this._createDefaultOutcomeEvidence();
            }
            attempt.outcomeEvidence.confirmationStrength = 'OWNER_VISUAL';
            attempt.outcomeEvidence.evidenceTimestamp = Date.now();

            if (newStatus === 'CONFIRMED_SUCCESS') {
                attempt.reasonCode = extra.reason || 'OWNER_VISUALLY_CONFIRMED';
                attempt.failureClass = null;
            } else {
                attempt.reasonCode = extra.reason || 'OWNER_VISUALLY_REJECTED';
                attempt.failureClass = extra.failureClass || 'SUBMISSION_REJECTED';
            }

            const target = this.targets.get(attempt.targetIdentity);
            if (target) {
                target.lastAttemptId = attemptId;
                target.updatedTs = Date.now();
                if (newStatus === 'CONFIRMED_SUCCESS') {
                    target.isSuppressed = true;
                    target.suppressionReason = 'CONFIRMED_SUCCESS';
                    target.effectiveGeneration = this.currentGeneration;
                } else {
                    target.isSuppressed = false;
                }
            }

            for (const row of this.importRows) {
                if (row.attemptId === attemptId) {
                    row.status = newStatus;
                }
            }

            await this.persist();
            return { success: true, reconciled: true, attemptId, priorStatus, status: newStatus, attempt };
        }

        /**
         * R6.9A Section 6: Startup Migration & Counter Reconciliation
         * Overwrites stale counters cache with ledger-derived numbers (LEDGER_WINS).
         * Does not erase valid historical attempts.
         */
        async reconcileLegacyCounters(scope = 'currentGeneration') {
            await this.load();
            if (this.activeCampaignRunId) {
                this.backfillLegacyRunId(this.activeCampaignRunId);
            }
            const stats = this.getLedgerStats(scope);
            let legacySuccess = 0;
            if (this.storage && typeof this.storage.get === 'function') {
                const stored = await new Promise(r => {
                    this.storage.get(['xpider_campaign_counters_v1', 'xpider_success'], r);
                });
                legacySuccess = (stored && stored.xpider_campaign_counters_v1 && stored.xpider_campaign_counters_v1.success !== undefined)
                    ? stored.xpider_campaign_counters_v1.success
                    : ((stored && stored.xpider_success) || 0);
            }
            console.log(`[COUNTER_RECONCILE] legacySuccess=${legacySuccess} ledgerSuccess=${stats.success} action=LEDGER_WINS`);

            if (this.storage && typeof this.storage.set === 'function') {
                await new Promise(r => {
                    this.storage.set({
                        xpider_success: stats.success,
                        xpider_campaign_counters_v1: {
                            total: stats.totalStarted,
                            success: stats.success,
                            failed: stats.failure,
                            deliveryUnknown: stats.unknown,
                            timeout: stats.timeout,
                            skipped: stats.skipped,
                            paused: stats.paused,
                            completed: stats.completed,
                            remaining: 0,
                            failureBreakdown: stats.failureBreakdown
                        }
                    }, r);
                });
            }
            return { success: true, reconciled: true, legacySuccess, ledgerSuccess: stats.success, action: 'LEDGER_WINS', stats };
        }

        /**
         * P2A-3: Reset selected target identities
         */
        async applySelectiveReset(targetIdentities = []) {
            const targetList = Array.isArray(targetIdentities) ? targetIdentities : [targetIdentities];
            const affected = [];

            for (const rawId of targetList) {
                const norm = this.normalizeTargetIdentity(rawId);
                const target = this.targets.get(norm);
                if (target) {
                    target.isSuppressed = false;
                    target.effectiveGeneration = this.currentGeneration + 1; // Release suppression for current run
                    affected.push(norm);
                }
            }

            const resetEvent = {
                resetId: `rst_sel_${Date.now()}`,
                type: 'SELECTED',
                affectedTargets: affected,
                generation: this.currentGeneration,
                timestamp: Date.now()
            };
            this.resetEvents.push(resetEvent);

            await this.persist();
            return { success: true, affectedCount: affected.length, resetEvent };
        }

        /**
         * P2A-3: Reset all targets (Advances global generation, preserves historic audit rows)
         */
        async applyGlobalReset(activeSubmitLocksCount = 0) {
            if (activeSubmitLocksCount > 0) {
                throw new Error("CANNOT_RESET_WITH_ACTIVE_SUBMIT_LOCK: Active submission in flight.");
            }

            this.currentGeneration++;
            for (const [, target] of this.targets) {
                target.isSuppressed = false;
            }

            const resetEvent = {
                resetId: `rst_all_${Date.now()}`,
                type: 'ALL',
                newGeneration: this.currentGeneration,
                timestamp: Date.now()
            };
            this.resetEvents.push(resetEvent);

            await this.persist();
            return { success: true, newGeneration: this.currentGeneration, resetEvent };
        }

        /**
         * P2A-5 & Phase 2B (Correction 2): RFC-4180 and Spreadsheet-Safe CSV Generator
         * Includes additive TemplateId and TemplateVersion metadata columns.
         */
        exportToCsv(options = {}) {
            const safeFormula = options.safeFormula !== false; // Default true
            const exportScope = options.exportScope || options.scope || 'currentGeneration';
            const headers = [
                "SourceRowId",
                "RawInputUrl",
                "TargetIdentity",
                "ImportId",
                "Status",
                "ReasonCode",
                "AttemptId",
                "Generation",
                "DurationMs",
                "Timestamp",
                "TemplateId",
                "TemplateVersion"
            ];

            const escapeCell = (val) => {
                if (val === null || val === undefined) return '""';
                let str = String(val);

                // Formula injection protection for spreadsheet view
                if (safeFormula && /^[=+\-@\t\r]/.test(str)) {
                    str = "'" + str;
                }

                if (str.includes('"') || str.includes(',') || str.includes('\n') || str.includes('\r')) {
                    str = '"' + str.replace(/"/g, '""') + '"';
                } else {
                    str = '"' + str + '"';
                }
                return str;
            };

            const lines = [headers.map(escapeCell).join(",")];

            if (this.importRows && this.importRows.length > 0) {
                // Join ImportRows with Attempts to guarantee 1:1 original row preservation
                for (const row of this.importRows) {
                    const attempt = this.attempts.find(a => a.attemptId === row.attemptId);
                    
                    if (exportScope === 'currentRun') {
                        const runId = options.campaignRunId || this.activeCampaignRunId;
                        if (runId && attempt && attempt.campaignRunId && attempt.campaignRunId !== runId) continue;
                    } else if (exportScope === 'currentGeneration') {
                        const gen = attempt ? (attempt.generation !== undefined ? attempt.generation : attempt.generationId) : this.currentGeneration;
                        if (gen !== undefined && gen !== this.currentGeneration) continue;
                    }

                    const rowLine = [
                        row.sourceRowId,
                        row.rawInputUrl,
                        row.targetIdentity,
                        row.importId,
                        row.status,
                        attempt ? attempt.reasonCode : (row.status === "INVALID_INPUT" ? "INVALID_INPUT" : "NOT_ATTEMPTED"),
                        row.attemptId || "",
                        attempt ? (attempt.generationId !== undefined ? attempt.generationId : attempt.generation) : this.currentGeneration,
                        attempt ? attempt.timing.durationMs : 0,
                        attempt ? new Date(attempt.createdAt).toISOString() : new Date(row.createdAt).toISOString(),
                        attempt ? (attempt.templateId || "") : "",
                        attempt ? (attempt.templateVersion || "") : ""
                    ];
                    lines.push(rowLine.map(escapeCell).join(","));
                }
            } else if (this.attempts && this.attempts.length > 0) {
                let scopedAttempts = this.attempts;
                if (exportScope === 'currentRun') {
                    const runId = options.campaignRunId || this.activeCampaignRunId;
                    if (runId) {
                        const matched = this.attempts.filter(a => a.campaignRunId === runId);
                        if (matched.length > 0) scopedAttempts = matched;
                    }
                } else if (exportScope === 'currentGeneration') {
                    scopedAttempts = this.attempts.filter(a => (a.generation === this.currentGeneration || a.generationId === this.currentGeneration || (!a.generation && !a.generationId)));
                }

                let rowIdx = 1;
                for (const attempt of scopedAttempts) {
                    const rowLine = [
                        rowIdx++,
                        attempt.sourceUrl || attempt.targetIdentity || "",
                        attempt.targetIdentity || "",
                        "legacy_import",
                        attempt.status,
                        attempt.reasonCode || "NONE",
                        attempt.attemptId || "",
                        attempt.generationId !== undefined ? attempt.generationId : (attempt.generation || this.currentGeneration),
                        attempt.timing ? attempt.timing.durationMs : 0,
                        attempt.createdAt ? new Date(attempt.createdAt).toISOString() : new Date().toISOString(),
                        attempt.templateId || "",
                        attempt.templateVersion || ""
                    ];
                    lines.push(rowLine.map(escapeCell).join(","));
                }
            }

            return lines.join("\r\n");
        }

        /**
         * [Section K] Google Sheets RFC-4180 CSV Export Engine (16 Standard Columns)
         */
        exportGoogleSheetsCsv(options = {}) {
            const exportScope = options.exportScope || options.scope || 'currentGeneration';
            const filterOptions = Object.assign({ status: 'ALL', search: '', limit: 100000, exportScope }, options);
            const records = options.records || this.getFilteredRecords(filterOptions).records;
            const headers = [
                "Status",
                "Reason",
                "SourceURL",
                "ContactPageURL",
                "FormPageURL",
                "SourceHostname",
                "ContactPageHostname",
                "ContactDiscoverySource",
                "StartedAt",
                "CompletedAt",
                "DurationMs",
                "TemplateId",
                "TemplateVersion",
                "EmailsFound",
                "AttemptId",
                "SessionId"
            ];

            const escapeCell = (val) => {
                if (val === null || val === undefined) return '""';
                let str = String(val);

                // Formula injection protection for spreadsheets
                if (/^[=+\-@\t\r]/.test(str)) {
                    str = "'" + str;
                }

                if (str.includes('"') || str.includes(',') || str.includes('\n') || str.includes('\r')) {
                    str = '"' + str.replace(/"/g, '""') + '"';
                } else {
                    str = '"' + str + '"';
                }
                return str;
            };

            const lines = [headers.map(escapeCell).join(",")];

            for (const r of records) {
                const rowLine = [
                    r.status || "",
                    r.reasonCode || "",
                    r.sourceUrl || r.rawUrl || r.targetIdentity || "",
                    r.contactPageUrl || r.selectedCandidateUrl || "",
                    r.formPageUrl || "",
                    r.sourceHostname || "",
                    r.contactPageHostname || "",
                    r.contactDiscoverySource || "",
                    r.startedAt || (r.timestamp ? new Date(r.timestamp).toISOString() : ""),
                    r.completedAt || "",
                    r.durationMs !== undefined ? r.durationMs : 0,
                    r.templateId || "",
                    r.templateVersion || "",
                    r.emailsFound !== undefined ? r.emailsFound : 0,
                    r.attemptId || "",
                    r.sessionId || ""
                ];
                lines.push(rowLine.map(escapeCell).join(","));
            }

            return lines.join("\r\n");
        }

        exportCsv(options = {}) {
            return this.exportToCsv(options);
        }

        /**
         * Phase 2B & Section J/K: Query ledger records with filtering, searching, and pagination.
         * @param {object} options
         * @param {string} [options.status='ALL'] - Filter by status
         * @param {string} [options.search=''] - Substring filter for domain/URL/reason
         * @param {number} [options.limit=50] - Number of records to return
         * @param {number} [options.offset=0] - Offset for pagination
         */
        getFilteredRecords(options = {}) {
            const { status = 'ALL', search = '', limit = 50, offset = 0 } = options;

            const records = [];
            const representedAttemptIds = new Set();

            if (this.importRows && this.importRows.length > 0) {
                for (const row of this.importRows) {
                    const target = row.targetIdentity ? this.targets.get(row.targetIdentity) : null;
                    let effectiveAttemptId = row.attemptId || null;
                    let isUnexecutedDuplicateRow = false;
                    if (!effectiveAttemptId && target && target.lastAttemptId) {
                        if (!representedAttemptIds.has(target.lastAttemptId)) {
                            effectiveAttemptId = target.lastAttemptId;
                        } else {
                            // [RC27] Do NOT double-count an already-represented attempt on a duplicate re-uploaded row
                            isUnexecutedDuplicateRow = true;
                        }
                    }
                    if (effectiveAttemptId) {
                        representedAttemptIds.add(effectiveAttemptId);
                    }
                    const attempt = effectiveAttemptId ? this.attempts.find(a => a.attemptId === effectiveAttemptId) : null;
                    const isSuppressed = row.targetIdentity ? this.isSuppressed(row.targetIdentity) : false;

                    const sourceUrl = (attempt && attempt.sourceUrl) ? attempt.sourceUrl : (row.rawInputUrl || row.targetIdentity);
                    let sourceHostname = (attempt && attempt.sourceHostname) ? attempt.sourceHostname : '';
                    if (!sourceHostname && sourceUrl) {
                        try { sourceHostname = new URL(sourceUrl).hostname; } catch (_) { sourceHostname = row.targetIdentity; }
                    }

                    const effectiveStatus = attempt
                        ? attempt.status
                        : (isUnexecutedDuplicateRow ? 'SKIPPED' : row.status);
                    const effectiveReason = attempt
                        ? attempt.reasonCode
                        : (isUnexecutedDuplicateRow
                            ? 'DUPLICATE_ALREADY_IN_HISTORY'
                            : (row.status === 'INVALID_INPUT' ? 'INVALID_INPUT' : 'PENDING'));

                    records.push({
                        id: row.rowId,
                        sourceRowId: row.sourceRowId,
                        rawUrl: row.rawInputUrl,
                        sourceUrl,
                        sourceHostname,
                        contactPageUrl: attempt ? (attempt.contactPageUrl || '') : '',
                        contactPageHostname: attempt ? (attempt.contactPageHostname || '') : '',
                        selectedCandidateUrl: attempt ? (attempt.selectedCandidateUrl || '') : '',
                        submittedFromUrl: attempt ? (attempt.submittedFromUrl || '') : '',
                        resultUrl: attempt ? (attempt.resultUrl || '') : '',
                        contactDiscoverySource: attempt ? (attempt.contactDiscoverySource || '') : '',
                        formPageUrl: attempt ? (attempt.formPageUrl || '') : '',
                        externalFormUrl: attempt ? (attempt.externalFormUrl || '') : '',
                        formDetectionStatus: attempt ? (attempt.formDetectionStatus || (attempt.formPageUrl ? 'FOUND' : 'NOT_FOUND')) : 'NOT_FOUND',
                        autofillStatus: attempt ? (attempt.autofillStatus || 'N_A') : 'N_A',
                        submissionStatus: attempt ? (attempt.submissionStatus || attempt.status) : (effectiveStatus || 'PENDING'),
                        captchaStatus: attempt ? (attempt.captchaStatus || 'NONE') : 'NONE',
                        ownerManualConfirmed: attempt ? !!attempt.ownerManualConfirmed : false,
                        emailsFound: attempt ? (attempt.emailsFound !== undefined ? attempt.emailsFound : 0) : 0,
                        targetIdentity: row.targetIdentity,
                        status: effectiveStatus,
                        reasonCode: effectiveReason,
                        attemptId: effectiveAttemptId,
                        sessionId: attempt ? (attempt.sessionId || '') : '',
                        isSuppressed,
                        suppressionReason: target ? target.suppressionReason : null,
                        campaignRunId: attempt ? (attempt.campaignRunId || null) : (row.campaignRunId || null),
                        generationId: attempt ? attempt.generationId : this.currentGeneration,
                        templateId: attempt ? (attempt.templateId || null) : null,
                        templateVersion: attempt ? (attempt.templateVersion || null) : null,
                        durationMs: attempt ? attempt.timing.durationMs : 0,
                        startedAt: attempt ? new Date(attempt.timing.intentTime || attempt.createdAt).toISOString() : new Date(row.createdAt).toISOString(),
                        completedAt: (attempt && attempt.timing && attempt.timing.finalizedTime) ? new Date(attempt.timing.finalizedTime).toISOString() : '',
                        timestamp: attempt ? attempt.createdAt : row.createdAt
                    });
                }

                // [RC27] Also include any accumulated attempts not linked to an importRow (e.g. Single URL Entry, Saved List, Retry Failed)
                if (this.attempts && this.attempts.length > 0) {
                    let extraRowIdx = records.length + 1;
                    for (const attempt of this.attempts) {
                        if (!attempt || !attempt.attemptId || representedAttemptIds.has(attempt.attemptId)) continue;
                        representedAttemptIds.add(attempt.attemptId);
                        const isSuppressed = attempt.targetIdentity ? this.isSuppressed(attempt.targetIdentity) : false;
                        const target = attempt.targetIdentity ? this.targets.get(attempt.targetIdentity) : null;
                        const sourceUrl = attempt.sourceUrl || attempt.targetIdentity || '';
                        let sourceHostname = attempt.sourceHostname || '';
                        if (!sourceHostname && sourceUrl) {
                            try { sourceHostname = new URL(sourceUrl).hostname; } catch (_) { sourceHostname = attempt.targetIdentity || ''; }
                        }
                        records.push({
                            id: attempt.attemptId,
                            sourceRowId: extraRowIdx++,
                            rawUrl: sourceUrl,
                            sourceUrl,
                            sourceHostname,
                            contactPageUrl: attempt.contactPageUrl || '',
                            contactPageHostname: attempt.contactPageHostname || '',
                            selectedCandidateUrl: attempt.selectedCandidateUrl || '',
                            submittedFromUrl: attempt.submittedFromUrl || '',
                            resultUrl: attempt.resultUrl || '',
                            contactDiscoverySource: attempt.contactDiscoverySource || '',
                            formPageUrl: attempt.formPageUrl || '',
                            externalFormUrl: attempt.externalFormUrl || '',
                            formDetectionStatus: attempt.formDetectionStatus || (attempt.formPageUrl ? 'FOUND' : 'NOT_FOUND'),
                            autofillStatus: attempt.autofillStatus || 'N_A',
                            submissionStatus: attempt.submissionStatus || attempt.status,
                            captchaStatus: attempt.captchaStatus || 'NONE',
                            ownerManualConfirmed: !!attempt.ownerManualConfirmed,
                            emailsFound: attempt.emailsFound !== undefined ? attempt.emailsFound : 0,
                            targetIdentity: attempt.targetIdentity || sourceUrl,
                            status: attempt.status,
                            reasonCode: attempt.reasonCode || 'NONE',
                            attemptId: attempt.attemptId,
                            sessionId: attempt.sessionId || '',
                            isSuppressed,
                            suppressionReason: target ? target.suppressionReason : null,
                            campaignRunId: attempt.campaignRunId || null,
                            generationId: attempt.generationId !== undefined ? attempt.generationId : (attempt.generation || this.currentGeneration),
                            templateId: attempt.templateId || null,
                            templateVersion: attempt.templateVersion || null,
                            durationMs: attempt.timing ? attempt.timing.durationMs : 0,
                            startedAt: attempt.timing && attempt.timing.intentTime ? new Date(attempt.timing.intentTime).toISOString() : (attempt.createdAt ? new Date(attempt.createdAt).toISOString() : new Date().toISOString()),
                            completedAt: attempt.timing && attempt.timing.finalizedTime ? new Date(attempt.timing.finalizedTime).toISOString() : '',
                            timestamp: attempt.createdAt || Date.now()
                        });
                    }
                }
            } else if (this.targets && this.targets.size > 0) {
                let rowIdx = 1;
                for (const [identity, target] of this.targets.entries()) {
                    const attempt = target.lastAttemptId ? this.attempts.find(a => a.attemptId === target.lastAttemptId) : null;
                    const isSuppressed = this.isSuppressed(identity);
                    const sourceUrl = (attempt && attempt.sourceUrl) ? attempt.sourceUrl : (target.rawSampleUrl || identity);
                    let sourceHostname = (attempt && attempt.sourceHostname) ? attempt.sourceHostname : '';
                    if (!sourceHostname && sourceUrl) {
                        try { sourceHostname = new URL(sourceUrl).hostname; } catch (_) { sourceHostname = identity; }
                    }

                    records.push({
                        id: `tgt_${rowIdx}`,
                        sourceRowId: rowIdx++,
                        rawUrl: target.rawSampleUrl || identity,
                        sourceUrl,
                        sourceHostname,
                        contactPageUrl: attempt ? (attempt.contactPageUrl || '') : '',
                        contactPageHostname: attempt ? (attempt.contactPageHostname || '') : '',
                        selectedCandidateUrl: attempt ? (attempt.selectedCandidateUrl || '') : '',
                        submittedFromUrl: attempt ? (attempt.submittedFromUrl || '') : '',
                        resultUrl: attempt ? (attempt.resultUrl || '') : '',
                        contactDiscoverySource: attempt ? (attempt.contactDiscoverySource || '') : '',
                        formPageUrl: attempt ? (attempt.formPageUrl || '') : '',
                        externalFormUrl: attempt ? (attempt.externalFormUrl || '') : '',
                        formDetectionStatus: attempt ? (attempt.formDetectionStatus || (attempt.formPageUrl ? 'FOUND' : 'NOT_FOUND')) : 'NOT_FOUND',
                        autofillStatus: attempt ? (attempt.autofillStatus || 'N_A') : 'N_A',
                        submissionStatus: attempt ? (attempt.submissionStatus || attempt.status) : (isSuppressed ? 'SUPPRESSED' : 'READY'),
                        captchaStatus: attempt ? (attempt.captchaStatus || 'NONE') : 'NONE',
                        ownerManualConfirmed: attempt ? !!attempt.ownerManualConfirmed : false,
                        emailsFound: attempt ? (attempt.emailsFound !== undefined ? attempt.emailsFound : 0) : 0,
                        targetIdentity: identity,
                        status: attempt ? attempt.status : (isSuppressed ? 'SUPPRESSED' : 'READY'),
                        reasonCode: attempt ? attempt.reasonCode : 'NONE',
                        attemptId: target.lastAttemptId,
                        sessionId: attempt ? (attempt.sessionId || '') : '',
                        isSuppressed,
                        suppressionReason: target.suppressionReason,
                        campaignRunId: attempt ? (attempt.campaignRunId || null) : null,
                        generationId: attempt ? attempt.generationId : target.effectiveGeneration,
                        templateId: attempt ? (attempt.templateId || null) : null,
                        templateVersion: attempt ? (attempt.templateVersion || null) : null,
                        durationMs: attempt ? attempt.timing.durationMs : 0,
                        startedAt: attempt ? new Date(attempt.timing.intentTime || attempt.createdAt).toISOString() : new Date(target.updatedTs || Date.now()).toISOString(),
                        completedAt: (attempt && attempt.timing && attempt.timing.finalizedTime) ? new Date(attempt.timing.finalizedTime).toISOString() : '',
                        timestamp: target.updatedTs || Date.now()
                    });
                }
            } else if (this.attempts && this.attempts.length > 0) {
                let rowIdx = 1;
                for (const attempt of this.attempts) {
                    const isSuppressed = attempt.targetIdentity ? this.isSuppressed(attempt.targetIdentity) : false;
                    const sourceUrl = attempt.sourceUrl || attempt.targetIdentity || '';
                    let sourceHostname = attempt.sourceHostname || '';
                    if (!sourceHostname && sourceUrl) {
                        try { sourceHostname = new URL(sourceUrl).hostname; } catch (_) { sourceHostname = attempt.targetIdentity || ''; }
                    }

                    records.push({
                        id: attempt.attemptId || `att_${rowIdx}`,
                        sourceRowId: rowIdx++,
                        rawUrl: sourceUrl,
                        sourceUrl,
                        sourceHostname,
                        contactPageUrl: attempt.contactPageUrl || '',
                        contactPageHostname: attempt.contactPageHostname || '',
                        selectedCandidateUrl: attempt.selectedCandidateUrl || '',
                        submittedFromUrl: attempt.submittedFromUrl || '',
                        resultUrl: attempt.resultUrl || '',
                        contactDiscoverySource: attempt.contactDiscoverySource || '',
                        formPageUrl: attempt.formPageUrl || '',
                        externalFormUrl: attempt.externalFormUrl || '',
                        formDetectionStatus: attempt.formDetectionStatus || (attempt.formPageUrl ? 'FOUND' : 'NOT_FOUND'),
                        autofillStatus: attempt.autofillStatus || 'N_A',
                        submissionStatus: attempt.submissionStatus || attempt.status,
                        captchaStatus: attempt.captchaStatus || 'NONE',
                        ownerManualConfirmed: !!attempt.ownerManualConfirmed,
                        emailsFound: attempt.emailsFound !== undefined ? attempt.emailsFound : 0,
                        targetIdentity: attempt.targetIdentity || sourceUrl,
                        status: attempt.status,
                        reasonCode: attempt.reasonCode || 'NONE',
                        attemptId: attempt.attemptId,
                        sessionId: attempt.sessionId || '',
                        isSuppressed,
                        suppressionReason: null,
                        campaignRunId: attempt.campaignRunId || null,
                        generationId: attempt.generationId !== undefined ? attempt.generationId : (attempt.generation || this.currentGeneration),
                        templateId: attempt.templateId || null,
                        templateVersion: attempt.templateVersion || null,
                        durationMs: attempt.timing ? attempt.timing.durationMs : 0,
                        startedAt: attempt.timing && attempt.timing.intentTime ? new Date(attempt.timing.intentTime).toISOString() : (attempt.createdAt ? new Date(attempt.createdAt).toISOString() : new Date().toISOString()),
                        completedAt: attempt.timing && attempt.timing.finalizedTime ? new Date(attempt.timing.finalizedTime).toISOString() : '',
                        timestamp: attempt.createdAt || Date.now()
                    });
                }
            }

            if (options.exportScope || options.scope) {
                const s = options.exportScope || options.scope;
                if (s === 'currentRun') {
                    const runId = options.campaignRunId || this.activeCampaignRunId;
                    if (runId) {
                        const matched = records.filter(r => r.campaignRunId === runId);
                        if (matched.length > 0) {
                            records.length = 0;
                            records.push(...matched);
                        }
                    }
                } else if (s === 'currentGeneration') {
                    const matched = records.filter(r => (r.generationId === this.currentGeneration || !r.generationId));
                    records.length = 0;
                    records.push(...matched);
                }
            }

            let filtered = records;
            if (status && status !== 'ALL') {
                const s = status.toUpperCase();
                if (s === 'SUPPRESSED') {
                    filtered = filtered.filter(r => r.isSuppressed);
                } else if (s === 'SUCCESS' || s === 'CONFIRMED_SUCCESS') {
                    filtered = filtered.filter(r => r.status === 'CONFIRMED_SUCCESS');
                } else if (s === 'DELIVERY_UNKNOWN' || s === 'UNKNOWN') {
                    filtered = filtered.filter(r => r.status === 'DELIVERY_UNKNOWN');
                } else if (s === 'FAILED' || s === 'FAILURE') {
                    filtered = filtered.filter(r => r.status === 'FAILURE');
                } else if (s === 'INVALID' || s === 'INVALID_INPUT') {
                    filtered = filtered.filter(r => r.status === 'INVALID_INPUT');
                } else if (s === 'PREPARING') {
                    filtered = filtered.filter(r => r.status === 'PREPARING' || r.reasonCode === 'PREPARING');
                } else if (s === 'SUBMIT_PENDING') {
                    filtered = filtered.filter(r => r.status === 'SUBMIT_PENDING' || r.status === 'PENDING_INTENT');
                } else if (s === 'TIMEOUT' || s === 'TIMEOUT_LOCAL' || s === 'TIMEOUT_GLOBAL') {
                    filtered = filtered.filter(r => r.status === 'TIMEOUT_LOCAL' || r.status === 'TIMEOUT_GLOBAL' || r.status === 'TIMEOUT');
                } else if (s === 'SKIPPED' || s === 'HISTORY_SKIPPED') {
                    filtered = filtered.filter(r => r.status === 'SKIPPED' || r.reasonCode === 'HISTORY_SKIPPED' || r.reasonCode === 'ALREADY_ATTEMPTED' || (r.reasonCode && r.reasonCode.includes('SKIPPED')));
                } else if (s === 'INTERRUPTED' || s === 'STALE_PREPARING' || s === 'PAUSED_UNKNOWN') {
                    filtered = filtered.filter(r => r.status === 'INTERRUPTED' || r.status === 'PAUSED_UNKNOWN' || r.reasonCode === 'INTERRUPTED_PAUSE' || r.reasonCode === 'STALE_PREPARING');
                } else {
                    filtered = filtered.filter(r => r.status === s);
                }
            }

            if (search && search.trim()) {
                const q = search.trim().toLowerCase();
                filtered = filtered.filter(r => {
                    return (r.rawUrl && r.rawUrl.toLowerCase().includes(q)) ||
                           (r.sourceUrl && r.sourceUrl.toLowerCase().includes(q)) ||
                           (r.contactPageUrl && r.contactPageUrl.toLowerCase().includes(q)) ||
                           (r.targetIdentity && r.targetIdentity.toLowerCase().includes(q)) ||
                           (r.reasonCode && r.reasonCode.toLowerCase().includes(q));
                });
            }

            const totalCount = filtered.length;
            const paginated = filtered.slice(offset, offset + limit);

            return {
                totalCount,
                offset,
                limit,
                records: paginated
            };
        }

        /**
         * Phase 2B (Correction 1): Query retryable failed target identities without mutating suppression or generation.
         * Returns distinct target identities whose last attempt was FAILURE and are not suppressed.
         */
        getRetryableFailedIdentities() {
            const failedSet = new Set();
            const lastAttemptMap = new Map();
            for (const attempt of this.attempts) {
                lastAttemptMap.set(attempt.targetIdentity, attempt);
            }
            for (const [identity, attempt] of lastAttemptMap.entries()) {
                if (attempt.status === 'FAILURE') {
                    if (!this.isSuppressed(identity)) {
                        failedSet.add(identity);
                    }
                }
            }
            return Array.from(failedSet);
        }

        getFailedTargetIdentities() {
            return this.getRetryableFailedIdentities();
        }

        /**
         * [RC49] Build deduplicated retry queue excluding all CONFIRMED_SUCCESS targets (exact & same-site host).
         * Includes FAILURE, TIMEOUT_LOCAL/TIMEOUT_GLOBAL, DELIVERY_UNKNOWN, SKIPPED, and unattempted REMAINING URLs
         * according to includeBuckets (all enabled by default).
         */
        buildRetryQueueExcludingSuccess(extraCandidateUrls = [], options = {}) {
            const curGen = this.currentGeneration || 1;
            const requestedScope = options.scope || 'auto';
            const targetRunId = options.campaignRunId || this.activeCampaignRunId || null;
            const bucketsOpt = options.includeBuckets && typeof options.includeBuckets === 'object'
                ? options.includeBuckets
                : {};
            const includeBuckets = {
                failure: bucketsOpt.failure !== false,
                timeout: bucketsOpt.timeout !== false,
                unknown: bucketsOpt.unknown !== false,
                skipped: bucketsOpt.skipped !== false,
                remaining: bucketsOpt.remaining !== false
            };

            const toCleanUrl = (raw) => {
                if (!raw) return '';
                const s = String(typeof raw === 'string' ? raw : (raw.url || raw.sourceUrl || raw.rawUrl || raw.targetIdentity || '')).trim();
                if (!s) return '';
                return /^https?:\/\//i.test(s) ? s : `https://${s}`;
            };

            const isTargetSelectivelyReleased = (normId) => {
                const t = normId ? this.targets.get(normId) : null;
                return Boolean(t && !t.isSuppressed && Number(t.effectiveGeneration) > curGen);
            };

            // 1. Collect ALL CONFIRMED_SUCCESS identities and site-hosts in currentGeneration (fail-safe exclusion)
            const successNorms = new Set();
            const successSiteKeys = new Set();
            const recordSuccessIdentity = (u) => {
                if (!u) return;
                const norm = this.normalizeTargetIdentity(u) || String(u).trim();
                if (!norm || isTargetSelectivelyReleased(norm)) return;
                successNorms.add(norm);
                const sk = this.getSiteDedupeKey(u);
                if (sk && sk.startsWith('host:')) successSiteKeys.add(sk);
            };

            for (const [identity, tgt] of this.targets.entries()) {
                if (!tgt || !tgt.isSuppressed) continue;
                if (Number(tgt.effectiveGeneration) > curGen) continue;
                if (tgt.suppressionReason === 'DELIVERY_UNKNOWN') continue;
                recordSuccessIdentity(identity);
            }
            for (const att of this.attempts) {
                if (!att) continue;
                const attGen = att.generation !== undefined ? att.generation : (att.generationId !== undefined ? att.generationId : curGen);
                if (attGen < curGen) continue;
                const normStatus = this.normalizeTerminalStatus(att.status);
                if (normStatus === 'CONFIRMED_SUCCESS') {
                    const attNorm = this.normalizeTargetIdentity(att.targetIdentity || att.sourceUrl) || att.targetIdentity;
                    if (!isTargetSelectivelyReleased(attNorm)) {
                        recordSuccessIdentity(att.targetIdentity);
                        if (att.sourceUrl) recordSuccessIdentity(att.sourceUrl);
                        if (att.contactPageUrl) recordSuccessIdentity(att.contactPageUrl);
                        if (att.formPageUrl) recordSuccessIdentity(att.formPageUrl);
                    }
                }
            }

            const isExcludedSuccess = (rawUrl) => {
                const norm = this.normalizeTargetIdentity(rawUrl) || String(rawUrl || '').trim();
                if (!norm) return false;
                if (isTargetSelectivelyReleased(norm)) return false;
                if (successNorms.has(norm)) return true;
                const sk = this.getSiteDedupeKey(rawUrl);
                if (sk && sk.startsWith('host:') && successSiteKeys.has(sk)) return true;
                return false;
            };

            // 2. Resolve scope: prefer currentRun if it has attempts/rows, else currentGeneration
            let scopedAttempts = [];
            let scopedRows = [];
            let resolvedScope = 'currentGeneration';
            const runAttempts = targetRunId
                ? this.attempts.filter(a => a && a.campaignRunId === targetRunId)
                : [];
            const runRows = targetRunId
                ? this.importRows.filter(r => r && (r.importId === targetRunId || r.campaignRunId === targetRunId))
                : [];

            if (requestedScope === 'currentRun' || (requestedScope === 'auto' && (runAttempts.length > 0 || runRows.length > 0))) {
                resolvedScope = 'currentRun';
                scopedAttempts = runAttempts;
                scopedRows = runRows;
            } else {
                resolvedScope = 'currentGeneration';
                scopedAttempts = this.attempts.filter(a => a && (a.generation === curGen || a.generationId === curGen || (!a.generation && !a.generationId)));
                scopedRows = this.importRows.filter(r => r && (r.generation === curGen || r.generationId === curGen || (!r.generation && !r.generationId)));
            }

            // 3. Latest attempt per normalized identity in scope
            const latestByNorm = new Map();
            for (const att of scopedAttempts) {
                if (!att) continue;
                if (att.status === 'INVALID_INPUT' || att.reasonCode === 'INVALID_INPUT') continue;
                const candidateUrl = toCleanUrl(att.sourceUrl || att.rawUrl || att.targetIdentity);
                const norm = this.normalizeTargetIdentity(att.targetIdentity || candidateUrl) || candidateUrl;
                if (!norm) continue;
                latestByNorm.set(norm, { attempt: att, url: candidateUrl });
            }

            const bucketMap = {
                failure: [],
                timeout: [],
                unknown: [],
                skipped: [],
                remaining: []
            };
            const seenNorms = new Set();
            const seenSiteKeys = new Set();
            const excludedSuccessNorms = new Set();

            const tryEnqueue = (rawUrl, bucket) => {
                const cleanUrl = toCleanUrl(rawUrl);
                if (!cleanUrl) return;
                const norm = this.normalizeTargetIdentity(cleanUrl) || cleanUrl;
                const sk = this.getSiteDedupeKey(cleanUrl);
                if (isExcludedSuccess(cleanUrl)) {
                    excludedSuccessNorms.add(norm);
                    return;
                }
                if (seenNorms.has(norm)) return;
                if (sk && sk.startsWith('host:') && seenSiteKeys.has(sk)) return;
                seenNorms.add(norm);
                if (sk && sk.startsWith('host:')) seenSiteKeys.add(sk);
                if (bucketMap[bucket]) {
                    bucketMap[bucket].push(cleanUrl);
                }
            };

            // Classify attempts from latestByNorm
            for (const [norm, entry] of latestByNorm.entries()) {
                const s = this.normalizeTerminalStatus(entry.attempt.status);
                if (s === 'CONFIRMED_SUCCESS') {
                    excludedSuccessNorms.add(norm);
                    continue;
                }
                if (s === 'FAILURE') {
                    tryEnqueue(entry.url, 'failure');
                } else if (s === 'TIMEOUT_LOCAL' || s === 'TIMEOUT_GLOBAL') {
                    tryEnqueue(entry.url, 'timeout');
                } else if (s === 'DELIVERY_UNKNOWN') {
                    tryEnqueue(entry.url, 'unknown');
                } else if (s === 'SKIPPED') {
                    tryEnqueue(entry.url, 'skipped');
                } else {
                    // PAUSED_UNKNOWN, NON_TERMINAL, PREPARING, etc.
                    tryEnqueue(entry.url, 'remaining');
                }
            }

            // Include unattempted/pending importRows in scope
            for (const row of scopedRows) {
                if (!row || row.status === 'INVALID_INPUT') continue;
                const u = toCleanUrl(row.rawUrl || row.sourceUrl || row.targetIdentity);
                if (!u) continue;
                tryEnqueue(u, 'remaining');
            }

            // Include any extra candidate URLs (e.g., loaded queue / paused checkpoint remainingQueue)
            for (const extra of (Array.isArray(extraCandidateUrls) ? extraCandidateUrls : [])) {
                const u = toCleanUrl(extra);
                if (!u) continue;
                tryEnqueue(u, 'remaining');
            }

            const retryUrls = [];
            const selectedBreakdown = { failure: 0, timeout: 0, unknown: 0, skipped: 0, remaining: 0 };
            for (const bucketKey of ['remaining', 'failure', 'timeout', 'unknown', 'skipped']) {
                if (includeBuckets[bucketKey]) {
                    retryUrls.push(...bucketMap[bucketKey]);
                    selectedBreakdown[bucketKey] = bucketMap[bucketKey].length;
                }
            }

            return {
                scope: resolvedScope,
                campaignRunId: targetRunId,
                excludedSuccessCount: excludedSuccessNorms.size,
                totalSuccessInGeneration: successNorms.size,
                retryCount: retryUrls.length,
                retryUrls,
                includeBuckets,
                breakdown: {
                    failure: bucketMap.failure.length,
                    timeout: bucketMap.timeout.length,
                    unknown: bucketMap.unknown.length,
                    skipped: bucketMap.skipped.length,
                    remaining: bucketMap.remaining.length
                },
                selectedBreakdown,
                totalCandidates: excludedSuccessNorms.size +
                    bucketMap.failure.length +
                    bucketMap.timeout.length +
                    bucketMap.unknown.length +
                    bucketMap.skipped.length +
                    bucketMap.remaining.length
            };
        }

        /**
         * [Issue #6 R4.1] Authoritative Clear: physically empty all rows, targets, attempts, resets, and storage keys
         */
        async clearAll() {
            this.importRows = [];
            this.targets.clear();
            this.attempts = [];
            this.resetEvents = [];
            this.currentGeneration = 1;
            if (this.storage && typeof this.storage.remove === 'function') {
                await new Promise((resolve) => {
                    this.storage.remove([
                        'xpider_history_rows',
                        'xpider_history_targets',
                        'xpider_history_attempts',
                        'xpider_history_resets',
                        'xpider_history_generation',
                        'xpider_history_saved_at',
                        'xpider_suppressions'
                    ], () => resolve());
                });
            }
            return { success: true, count: 0 };
        }
    }

    // Universal Export
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { HistoryStore };
    }
    if (typeof root !== 'undefined') {
        root.HistoryStore = HistoryStore;
    }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof self !== 'undefined' ? self : this));
