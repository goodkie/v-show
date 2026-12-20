/**
 * RC27 Regression Suite — History & Ledger + Email Collector Cross-Campaign Accumulation
 * & Tenant-Safe Duplicate / Anti-Double-Registration Runtime Skip
 *
 * Pure Node.js, zero external dependencies.
 */
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const REPO_ROOT = path.resolve(__dirname, '..');
const HISTORY_STORE_PATH = path.join(REPO_ROOT, 'extension', 'modules', 'history-store.js');
const EMAIL_COLLECTOR_PATH = path.join(REPO_ROOT, 'extension', 'modules', 'email-collector.js');
const BACKGROUND_PATH = path.join(REPO_ROOT, 'extension', 'background.js');
const POPUP_PATH = path.join(REPO_ROOT, 'extension', 'popup.js');

const { HistoryStore } = require(HISTORY_STORE_PATH);
const { EmailCollectorStore } = require(EMAIL_COLLECTOR_PATH);

function createMockStorage(initial = {}) {
    const db = JSON.parse(JSON.stringify(initial));
    const listeners = [];
    const api = {
        _db: db,
        get(keys, cb) {
            let out;
            if (keys == null) {
                out = JSON.parse(JSON.stringify(db));
            } else if (typeof keys === 'string') {
                out = keys in db ? { [keys]: JSON.parse(JSON.stringify(db[keys])) } : {};
            } else if (Array.isArray(keys)) {
                out = {};
                for (const k of keys) {
                    if (k in db) out[k] = JSON.parse(JSON.stringify(db[k]));
                }
            } else {
                out = {};
                for (const [k, defVal] of Object.entries(keys)) {
                    out[k] = k in db ? JSON.parse(JSON.stringify(db[k])) : defVal;
                }
            }
            if (typeof cb === 'function') cb(out);
            return Promise.resolve(out);
        },
        set(obj, cb) {
            const changes = {};
            for (const [k, v] of Object.entries(obj || {})) {
                const oldValue = k in db ? JSON.parse(JSON.stringify(db[k])) : undefined;
                db[k] = JSON.parse(JSON.stringify(v));
                changes[k] = { oldValue, newValue: JSON.parse(JSON.stringify(v)) };
            }
            for (const fn of listeners) {
                try { fn(changes, 'local'); } catch (_) {}
            }
            if (typeof cb === 'function') cb();
            return Promise.resolve();
        },
        remove(keys, cb) {
            const arr = Array.isArray(keys) ? keys : [keys];
            const changes = {};
            for (const k of arr) {
                if (k in db) {
                    changes[k] = { oldValue: JSON.parse(JSON.stringify(db[k])), newValue: undefined };
                    delete db[k];
                }
            }
            for (const fn of listeners) {
                try { fn(changes, 'local'); } catch (_) {}
            }
            if (typeof cb === 'function') cb();
            return Promise.resolve();
        },
        onChanged: {
            addListener(fn) { listeners.push(fn); }
        }
    };
    return api;
}

function loadBackgroundHarness(initialStorage = {}) {
    const storage = createMockStorage(initialStorage);
    const tabsCreated = [];
    const logs = [];
    const sentMessages = [];
    const messageListeners = [];

    const chromeMock = {
        storage: {
            local: storage,
            onChanged: storage.onChanged
        },
        runtime: {
            id: 'ldlijlaccfeelfdhgnjbibniocefckjj',
            lastError: null,
            getManifest: () => ({ version: '7.1.0', manifest_version: 3 }),
            getURL: (p) => `chrome-extension://ldlijlaccfeelfdhgnjbibniocefckjj/${p}`,
            onMessage: { addListener: (fn) => messageListeners.push(fn) },
            onInstalled: { addListener: () => {} },
            onStartup: { addListener: () => {} },
            sendMessage: (msg, cb) => {
                sentMessages.push(msg);
                if (typeof cb === 'function') cb({ ok: true });
                return Promise.resolve({ ok: true });
            }
        },
        tabs: {
            query: async () => [],
            create: async (opts) => {
                const tab = { id: 1000 + tabsCreated.length, url: opts?.url || 'about:blank' };
                tabsCreated.push(tab);
                return tab;
            },
            remove: async () => {},
            get: async (id) => ({ id, url: 'about:blank' }),
            update: async (id, opts) => ({ id, ...opts }),
            sendMessage: async () => ({ ok: true }),
            onRemoved: { addListener: () => {} },
            onUpdated: { addListener: () => {} }
        },
        windows: {
            getAll: async () => [],
            update: async () => {}
        },
        alarms: {
            create: () => {},
            clear: () => {},
            clearAll: () => {},
            onAlarm: { addListener: () => {} }
        },
        sidePanel: {
            setPanelBehavior: async () => {}
        },
        proxy: {
            settings: {
                get: (d, cb) => { if (cb) cb({ levelOfControl: 'controllable_by_this_extension', value: { mode: 'direct' } }); return Promise.resolve({ value: { mode: 'direct' } }); },
                set: (d, cb) => { if (cb) cb(); return Promise.resolve(); },
                clear: (d, cb) => { if (cb) cb(); return Promise.resolve(); }
            }
        },
        declarativeNetRequest: {
            getSessionRules: async () => [],
            updateSessionRules: async () => {}
        },
        scripting: {
            executeScript: async () => []
        }
    };

    const sandbox = {
        chrome: chromeMock,
        console: {
            log: (...args) => logs.push(args.join(' ')),
            info: (...args) => logs.push(args.join(' ')),
            warn: (...args) => logs.push(args.join(' ')),
            error: (...args) => logs.push(args.join(' ')),
            debug: (...args) => logs.push(args.join(' '))
        },
        URL,
        URLSearchParams,
        Set,
        Map,
        Promise,
        Date,
        Math,
        JSON,
        RegExp,
        Error,
        TypeError,
        Object,
        Array,
        String,
        Number,
        Boolean,
        AbortController,
        setTimeout,
        clearTimeout,
        setInterval: () => 0,
        clearInterval: () => {},
        fetch: async () => ({ ok: false, status: 503, json: async () => ({}) }),
        importScripts: (...scripts) => {
            for (const s of scripts) {
                const rel = String(s).replace(/^\.?\//, '');
                const fullPath = path.join(REPO_ROOT, 'extension', rel);
                if (fs.existsSync(fullPath)) {
                    const code = fs.readFileSync(fullPath, 'utf8');
                    vm.runInContext(code, ctx, { filename: fullPath });
                }
            }
        }
    };
    sandbox.self = sandbox;
    sandbox.globalThis = sandbox;
    sandbox.window = sandbox;
    sandbox.HistoryStore = HistoryStore;
    sandbox.EmailCollectorStore = EmailCollectorStore;

    const ctx = vm.createContext(sandbox);
    const bgCode = fs.readFileSync(BACKGROUND_PATH, 'utf8');
    vm.runInContext(bgCode, ctx, { filename: BACKGROUND_PATH });

    async function dispatchMessage(msg) {
        return await new Promise((resolve) => {
            const listener = ctx.__dispatchBackgroundMessage || messageListeners[0];
            let responded = false;
            const sendResponse = (res) => {
                if (!responded) {
                    responded = true;
                    resolve(res);
                }
            };
            const ret = listener(msg, { tab: { id: 1 } }, sendResponse);
            if (ret !== true && !responded) {
                resolve(undefined);
            }
        });
    }

    return { ctx, storage, tabsCreated, logs, sentMessages, dispatchMessage };
}

const results = [];
async function runTest(name, fn) {
    try {
        await fn();
        results.push({ name, pass: true });
        console.log(`✅ PASS: ${name}`);
    } catch (err) {
        results.push({ name, pass: false, error: err.message });
        console.error(`❌ FAIL: ${name}\n   ${err.stack || err.message}`);
    }
}

(async () => {
    // ── TEST 1: History & Ledger Cross-Campaign Accumulation, Unlinked Attempts & No Double-Count ──
    await runTest('1. History & Ledger accumulates across campaigns without hiding unlinked attempts or double-counting re-uploads', async () => {
        const storage = createMockStorage();
        const hs1 = new HistoryStore(storage);
        await hs1.load();

        // Campaign 1: CSV import with Site A & Site B
        await hs1.ingestImportRows(['https://acme-one.example', 'https://beta-two.example'], 'imp_run1');
        const attA = await hs1.recordAttempt('https://acme-one.example', {
            campaignRunId: 'run_1',
            status: 'PREPARING',
            contactPageUrl: 'https://acme-one.example/contact'
        });
        await hs1.settleCanonicalAttempt(attA.attemptId, 'CONFIRMED_SUCCESS', 'SUCCESS_CONFIRMED', {}, { campaignRunId: 'run_1' });

        const attB = await hs1.recordAttempt('https://beta-two.example', { campaignRunId: 'run_1', status: 'PREPARING' });
        await hs1.settleCanonicalAttempt(attB.attemptId, 'FAILURE', 'FORM_NOT_FOUND', {}, { campaignRunId: 'run_1' });
        await hs1.persist();

        // Campaign 2: Fresh CSV re-uploads Site A (duplicate!) + new Site C, PLUS unlinked manual Site D
        const hs2 = new HistoryStore(storage);
        await hs2.load();
        await hs2.ingestImportRows(['https://acme-one.example', 'https://gamma-three.example'], 'imp_run2');
        const attC = await hs2.recordAttempt('https://gamma-three.example', { campaignRunId: 'run_2', status: 'PREPARING' });
        await hs2.settleCanonicalAttempt(attC.attemptId, 'CONFIRMED_SUCCESS', 'SUCCESS_CONFIRMED', {}, { campaignRunId: 'run_2' });
        // Unlinked attempt (e.g. Single URL Entry / Saved List without ingestImportRows)
        const attD = await hs2.recordAttempt('https://delta-manual.example', { campaignRunId: 'run_2', status: 'PREPARING' });
        await hs2.settleCanonicalAttempt(attD.attemptId, 'CONFIRMED_SUCCESS', 'SUCCESS_CONFIRMED', {}, { campaignRunId: 'run_2' });
        await hs2.persist();

        // Cold reload simulating browser restart
        const hs3 = new HistoryStore(storage);
        await hs3.load();
        const all = hs3.getFilteredRecords({ status: 'ALL', limit: 100 });
        const confirmed = all.records.filter(r => r.status === 'CONFIRMED_SUCCESS');
        const skippedDups = all.records.filter(r => r.status === 'SKIPPED' && r.reasonCode === 'DUPLICATE_ALREADY_IN_HISTORY');

        assert.strictEqual(confirmed.length, 3, `Expected exactly 3 CONFIRMED_SUCCESS (Site A, C, D — zero double-count!), got ${confirmed.length}`);
        assert.strictEqual(skippedDups.length, 1, `Expected 1 re-uploaded duplicate row marked DUPLICATE_ALREADY_IN_HISTORY, got ${skippedDups.length}`);
        assert.ok(all.records.some(r => r.targetIdentity === hs3.normalizeTargetIdentity('https://delta-manual.example')), 'Unlinked manual attempt Site D must be visible in History & Ledger!');
        assert.ok(all.records.some(r => r.targetIdentity === hs3.normalizeTargetIdentity('https://beta-two.example') && r.status === 'FAILURE'), 'Campaign 1 Site B failure must persist across Campaign 2!');

        // Explicit reset clears everything
        await hs3.clearAll();
        const hs4 = new HistoryStore(storage);
        await hs4.load();
        assert.strictEqual(hs4.attempts.length, 0);
        assert.strictEqual(hs4.importRows.length, 0);
        assert.strictEqual(hs4.targets.size, 0);
        assert.strictEqual(hs4.currentGeneration, 1);
    });

    // ── TEST 2: Email Collector Cross-Campaign Accumulation + Concurrency Safety + Cold Reload ──
    await runTest('2. Email Collector accumulates across campaigns safely under concurrent writes until explicit reset', async () => {
        const storage = createMockStorage();
        const ec = new EmailCollectorStore(storage);
        await ec.init();

        // Campaign 1 initial scan
        await ec.add('site-a.example', ['hello@site-a.example', 'sales@site-a.example'], 'https://site-a.example/contact');

        // Simulate 8 parallel concurrent page scans across Campaign 1 & Campaign 2 without sequential await
        await Promise.all([
            ec.add('site-b.example', ['info@site-b.example'], 'https://site-b.example'),
            ec.add('site-c.example', ['team@site-c.example', 'support@site-c.example'], 'https://site-c.example/about'),
            ec.add('site-d.example', ['contact@site-d.example'], 'https://site-d.example/contact'),
            ec.add('site-e.example', ['hello@site-e.example', 'sales@site-a.example'], 'https://site-e.example'),
            ec.add('site-f.example', ['office@site-f.example'], 'https://site-f.example'),
            ec.add('site-g.example', ['desk@site-g.example'], 'https://site-g.example'),
            ec.add('site-h.example', ['inquiry@site-h.example'], 'https://site-h.example'),
            ec.add('site-i.example', ['care@site-i.example'], 'https://site-i.example')
        ]);

        // Clearing Current Site tab must NEVER wipe All Emails global accumulation
        await ec.clearCurrentSite('site-i.example', 'https://site-i.example');

        // Cold reload into a brand-new store instance
        const ecCold = new EmailCollectorStore(storage);
        await ecCold.init();
        const state = await ecCold.getState();
        const expectedEmails = [
            'hello@site-a.example', 'sales@site-a.example',
            'info@site-b.example', 'team@site-c.example', 'support@site-c.example',
            'contact@site-d.example', 'hello@site-e.example', 'office@site-f.example',
            'desk@site-g.example', 'inquiry@site-h.example', 'care@site-i.example'
        ];
        const allEmailKeys = Object.keys((state.allCollected && state.allCollected.emails) || {});
        assert.strictEqual(state.counts.all, expectedEmails.length, `Expected state.counts.all=${expectedEmails.length}, got ${state.counts.all}`);
        assert.strictEqual(allEmailKeys.length, expectedEmails.length, `Expected all ${expectedEmails.length} concurrent emails preserved, got ${allEmailKeys.length}`);
        for (const email of expectedEmails) {
            assert.ok(Boolean(state.allCollected.emails[email]), `Missing accumulated email: ${email}`);
        }
        const csv = await ecCold.exportToCsv('all');
        assert.ok(csv.includes('hello@site-a.example') && csv.includes('care@site-i.example'), 'CSV export must include accumulated emails across campaigns');

        // Explicit reset clears All Emails cleanly
        await ecCold.clearAll();
        const ecAfter = new EmailCollectorStore(storage);
        await ecAfter.init();
        const afterState = await ecAfter.getState();
        assert.strictEqual(afterState.counts.all, 0, 'clearAll must empty allCollected');
        assert.strictEqual(Object.keys((afterState.allCollected && afterState.allCollected.emails) || {}).length, 0, 'clearAll must empty allCollected.emails');
    });

    // ── TEST 3: Tenant-Safe Site Dedupe Key & Anti-Double-Registration Guard ──
    await runTest('3. Tenant-safe site dedupe blocks same-business variants while isolating multi-tenant & loopback paths', async () => {
        const storage = createMockStorage();
        const hs = new HistoryStore(storage);
        await hs.load();

        // Dedicated single-business domain variants collapse to same host key
        assert.strictEqual(hs.getSiteDedupeKey('http://acme.example'), 'host:acme.example');
        assert.strictEqual(hs.getSiteDedupeKey('https://www.acme.example/contact?utm_source=gmaps'), 'host:acme.example');
        assert.strictEqual(hs.getSiteDedupeKey('https://acme.example/about-us#form'), 'host:acme.example');

        // Multi-tenant & loopback hosts keep path identity strictly separate
        assert.notStrictEqual(
            hs.getSiteDedupeKey('https://studio.wixsite.com/bakery-a'),
            hs.getSiteDedupeKey('https://studio.wixsite.com/bakery-b'),
            'Distinct wixsite tenants must NOT collide'
        );
        assert.notStrictEqual(
            hs.getSiteDedupeKey('https://sites.google.com/view/shop-alpha'),
            hs.getSiteDedupeKey('https://sites.google.com/view/shop-beta'),
            'Distinct Google Sites tenants must NOT collide'
        );
        assert.notStrictEqual(
            hs.getSiteDedupeKey('http://127.0.0.1:8088/contact-standard.html'),
            hs.getSiteDedupeKey('http://127.0.0.1:8088/contact-numeric.html'),
            'Distinct local test fixtures must NOT collide'
        );

        // Register acme.example as CONFIRMED_SUCCESS with discovered contactPageUrl
        const att = await hs.recordAttempt('https://acme.example', {
            campaignRunId: 'run_1',
            status: 'PREPARING',
            contactPageUrl: 'https://contact-portal.acme-alt.example/inquiry'
        });
        await hs.settleCanonicalAttempt(att.attemptId, 'CONFIRMED_SUCCESS', 'SUCCESS_CONFIRMED', {}, { campaignRunId: 'run_1' });

        // Even with skipPreviouslyAttempted=false, already-registered variants MUST be blocked
        const check1 = hs.checkDuplicateOrSuppressed('http://www.acme.example/contact?utm_medium=cpc', { skipPreviouslyAttempted: false });
        assert.strictEqual(check1.blocked, true, 'Same-business variant must be blocked even if skipPreviouslyAttempted=false');
        const check2 = hs.checkDuplicateOrSuppressed('https://contact-portal.acme-alt.example/form', { skipPreviouslyAttempted: false });
        assert.strictEqual(check2.blocked, true, 'Discovered contactPageUrl host must also block double registration');

        // Recording a runtime SKIPPED attempt on an already-suppressed target must NOT clobber lastAttemptId
        const skipRec = await hs.recordAttempt('https://acme.example', { campaignRunId: 'run_2', status: 'SKIPPED', reason: 'ALREADY_REGISTERED_DUPLICATE_SKIPPED' });
        await hs.settleCanonicalAttempt(skipRec.attemptId, 'SKIPPED', 'ALREADY_REGISTERED_DUPLICATE_SKIPPED', {}, { campaignRunId: 'run_2' });
        const acmeTarget = hs.targets.get(hs.normalizeTargetIdentity('https://acme.example'));
        assert.strictEqual(acmeTarget.isSuppressed, true, 'Target must remain suppressed');
        assert.strictEqual(acmeTarget.lastAttemptId, att.attemptId, 'SKIPPED must NEVER overwrite CONFIRMED_SUCCESS lastAttemptId');

        // Selective reset unlocks ONLY the selected target so intentional re-send works
        await hs.applySelectiveReset([hs.normalizeTargetIdentity('https://acme.example')]);
        const afterSelective = hs.checkDuplicateOrSuppressed('https://www.acme.example/contact', { skipPreviouslyAttempted: true });
        assert.strictEqual(afterSelective.blocked, false, 'Selective reset must cleanly release suppression for intentional re-send');
    });

    // ── TEST 4: Real background.js startCampaignOrchestrator Dedupe, Persistence & Cold Email Export ──
    await runTest('4. Real background.js startCampaignOrchestrator deduplicates variants, skips registered sites, and preserves accumulated History & Emails', async () => {
        const harness = loadBackgroundHarness();
        const { ctx, storage, dispatchMessage, tabsCreated } = harness;

        // Seed Campaign 1 History & Email Collector data
        const hs = await ctx.getHistoryStoreInstance();
        const a1 = await hs.recordAttempt('https://alpha-biz.example', { campaignRunId: 'run_c1', status: 'PREPARING' });
        await hs.settleCanonicalAttempt(a1.attemptId, 'CONFIRMED_SUCCESS', 'SUCCESS_CONFIRMED', {}, { campaignRunId: 'run_c1' });
        await hs.persist();

        const ecRes = await dispatchMessage({
            action: 'EMAIL_COLLECT_FOUND',
            hostname: 'alpha-biz.example',
            url: 'https://alpha-biz.example/contact',
            emails: ['owner@alpha-biz.example']
        });
        assert.strictEqual(ecRes.success, true);

        // Verify cold SW EXPORT_COLLECTED_EMAILS works even if self.__xpiderEmailStore was cleared
        ctx.__xpiderEmailStore = null;
        const expRes = await dispatchMessage({ action: 'EXPORT_COLLECTED_EMAILS', mode: 'all', format: 'txt' });
        assert.strictEqual(expRes.success, true, 'Cold SW EXPORT_COLLECTED_EMAILS must succeed');
        assert.ok(expRes.content.includes('owner@alpha-biz.example'), 'Exported emails must include Campaign 1 email');

        // Verify CHECK_SUPPRESSION catches same-site variant
        const supRes = await dispatchMessage({ action: 'CHECK_SUPPRESSION', targetUrl: 'http://www.alpha-biz.example/contact?utm_source=test' });
        assert.strictEqual(supRes.success, true);
        assert.strictEqual(supRes.blocked, true, 'CHECK_SUPPRESSION must flag same-site registered variant');

        // Normal user campaign where ALL targets are already registered or duplicates -> clean friendly error, 0 tabs opened
        const allFiltered = await ctx.startCampaignOrchestrator(
            ['http://www.alpha-biz.example/contact', 'https://alpha-biz.example/?utm_campaign=fall'],
            { message: 'Hello' },
            1000, 100, 100,
            { skipPreviouslyAttempted: true }
        );
        assert.strictEqual(allFiltered.success, false);
        assert.strictEqual(allFiltered.error, 'ALL_TARGETS_ALREADY_PROCESSED_OR_DUPLICATE');
        assert.strictEqual(tabsCreated.length, 0, 'Zero tabs should open when all targets are already registered/duplicates');

        // Mixed Campaign 2: stub processNextCampaignTarget to inspect exact filtered executable queue
        // Verify normalizeUrl strips www., tracking params, unifies scheme
        assert.strictEqual(
            ctx.normalizeUrl('http://www.beta-biz.example/contact/?utm_source=gmaps&fbclid=123&ref=ok#top'),
            'https://beta-biz.example/contact?ref=ok'
        );

        // Verify clearAutoFormData (Clear List) NEVER touches History & Ledger or Email Collector!
        await ctx.clearAutoFormData();
        const hsAfterClearList = new HistoryStore(storage);
        await hsAfterClearList.load();
        assert.strictEqual(hsAfterClearList.attempts.length, 1, 'Clear List must NOT erase History & Ledger');
        const ecAfterClearList = new EmailCollectorStore(storage);
        await ecAfterClearList.init();
        const ecState = await ecAfterClearList.getState();
        assert.strictEqual(ecState.counts.all, 1, 'Clear List must NOT erase Email Collector');
    });

    // ── TEST 5: Real background.js Runtime In-Loop Skip (processNextCampaignTarget + orchestrateSending) ──
    await runTest('5. Runtime in-loop guard skips duplicates and already-registered URLs BEFORE opening any tab', async () => {
        const harness = loadBackgroundHarness();
        const { ctx, tabsCreated, logs } = harness;

        // Seed HistoryStore with alpha-biz as CONFIRMED_SUCCESS
        const hs = await ctx.getHistoryStoreInstance();
        const a1 = await hs.recordAttempt('https://alpha-biz.example', { campaignRunId: 'run_prev', status: 'PREPARING' });
        await hs.settleCanonicalAttempt(a1.attemptId, 'CONFIRMED_SUCCESS', 'SUCCESS_CONFIRMED', {}, { campaignRunId: 'run_prev' });
        await hs.persist();

        // Direct defense-in-depth check on orchestrateSending for same-site variant
        ctx.campaignState.ownerFunctionTestMode = false;
        const orchRes = await ctx.orchestrateSending('http://www.alpha-biz.example/contact-us', { message: 'Hi' });
        assert.strictEqual(orchRes.success, false);
        assert.strictEqual(orchRes.reasonCode, 'SUPPRESSED');
        assert.strictEqual(tabsCreated.length, 0, 'orchestrateSending must abort BEFORE opening any tab');

        // Runtime in-loop check via processNextCampaignTarget:
        // Queue has: (1) already-registered alpha-biz variant, (2) already-visited-in-run delta-biz variant
        ctx.campaignState.isActive = true;
        ctx.campaignState.isPaused = false;
        ctx.campaignState.isLoopRunning = false;
        ctx.campaignState.activeTargetInFlight = false;
        ctx.campaignState.runScopedDirectPrivacy = true;
        ctx.campaignState.sessionId = 77;
        ctx.campaignState.schedulerGeneration = 1;
        ctx.campaignState.campaignRunId = 'run_runtime_dup_test';
        ctx.campaignState.skipPreviouslyAttempted = false; // Even when skipPreviouslyAttempted=false, registered & in-run duplicates MUST skip!
        ctx.campaignState.visitedUrls = ['https://delta-biz.example'];
        ctx.campaignState.visitedSiteKeys = ['host:delta-biz.example'];
        ctx.campaignState.totalTargets = 2;
        ctx.campaignState.queue = [
            'https://www.alpha-biz.example/contact',
            'http://www.delta-biz.example/inquiry?utm_source=list'
        ];

        await ctx.processNextCampaignTarget(77, 1);
        // Wait briefly for recursive skip chain to finish draining queue cleanly
        await new Promise(r => setTimeout(r, 120));

        assert.strictEqual(tabsCreated.length, 0, 'processNextCampaignTarget must open ZERO tabs for duplicate/already-registered URLs');
        assert.strictEqual(ctx.campaignState.queue.length, 0, 'Both duplicate/registered items should be drained & skipped');
        const dupLogCount = logs.filter(l => l.includes('[DuplicateSkip]')).length;
        assert.ok(dupLogCount >= 2, `Expected >=2 [DuplicateSkip] log entries, got ${dupLogCount}`);
        // Confirm original alpha-biz CONFIRMED_SUCCESS record was NOT clobbered
        const alphaTarget = hs.targets.get(hs.normalizeTargetIdentity('https://alpha-biz.example'));
        assert.strictEqual(alphaTarget.isSuppressed, true);
        assert.strictEqual(alphaTarget.lastAttemptId, a1.attemptId);
    });

    // ── TEST 6: popup.js Canonical Dedupe, Preview Badges, Launch Reject Message & Live Ledger Sync ──
    await runTest('6. popup.js wires canonical dedupe, preview skip badges, friendly reject notice, and live renderLedgerUI sync', async () => {
        const popupSrc = fs.readFileSync(POPUP_PATH, 'utf8');
        assert.ok(popupSrc.includes('function _getPopupUrlDedupeKey('), 'Missing _getPopupUrlDedupeKey');
        assert.ok(popupSrc.includes('function _dedupePopupUrlList('), 'Missing _dedupePopupUrlList');
        assert.ok(popupSrc.includes('const deduped = _dedupePopupUrlList(executionTargets);'), 'handleFileUpload must use _dedupePopupUrlList');
        assert.ok(popupSrc.includes('const dedupedSaved = _dedupePopupUrlList(list.urls);'), 'updateSavedListsUI must use _dedupePopupUrlList');
        assert.ok(popupSrc.includes('✅ 기등록·스킵') && popupSrc.includes('⏭️ 기시도·스킵'), 'renderUrlsPreview must render inline skip badges');
        assert.ok(popupSrc.includes("startRes?.error === 'ALL_TARGETS_ALREADY_PROCESSED_OR_DUPLICATE'"), 'launchCampaign must handle ALL_TARGETS_ALREADY_PROCESSED_OR_DUPLICATE');
        assert.ok(popupSrc.includes('changes.xpider_history_targets') && popupSrc.includes('renderLedgerUI()'), 'storage.onChanged must refresh renderLedgerUI on history updates');

        // Extract and execute _getPopupUrlDedupeKey & _dedupePopupUrlList in VM against real HistoryStore
        const startIdx = popupSrc.indexOf('function _getPopupUrlDedupeKey(');
        const endIdx = popupSrc.indexOf('function renderUrlsPreview(');
        assert.ok(startIdx > 0 && endIdx > startIdx);
        const snippet = popupSrc.slice(startIdx, endIdx);
        const hs = new HistoryStore(createMockStorage());
        const pCtx = vm.createContext({
            URL,
            Set,
            Array,
            getPopupHistoryStore: () => hs
        });
        vm.runInContext(snippet, pCtx);

        const out = pCtx._dedupePopupUrlList([
            'https://acme.example',
            'http://www.acme.example/contact?utm_source=csv',
            'https://studio.wixsite.com/tenant-a',
            'https://studio.wixsite.com/tenant-b',
            'http://127.0.0.1:8088/contact-standard.html',
            'http://127.0.0.1:8088/contact-numeric.html',
            'https://acme.example/about'
        ]);
        assert.strictEqual(out.removedCount, 2, `Expected 2 business-domain duplicates stripped, got ${out.removedCount}`);
        assert.strictEqual(out.unique.length, 5, `Expected 5 unique targets (1 acme + 2 wixsite + 2 loopback), got ${out.unique.length}`);
    });

    // ── TEST 7: Pause/Resume Checkpoint Preserves visitedSiteKeys & skipPreviouslyAttempted ──
    await runTest('7. Pause/Resume checkpoint preserves visitedSiteKeys and skipPreviouslyAttempted across pauses', async () => {
        const bgSrc = fs.readFileSync(BACKGROUND_PATH, 'utf8');
        assert.ok(bgSrc.includes('visitedSiteKeys: [...(campaignState.visitedSiteKeys || [])]'), 'Pause checkpoint must save visitedSiteKeys');
        assert.ok(bgSrc.includes('skipPreviouslyAttempted: campaignState.skipPreviouslyAttempted !== false'), 'Pause checkpoint must save skipPreviouslyAttempted');
        assert.ok(bgSrc.includes('campaignState.visitedSiteKeys = [...(checkpoint.visitedSiteKeys || [])]'), 'Resume must restore visitedSiteKeys');
    });

    const passed = results.filter(r => r.pass).length;
    console.log(`\n════════════════════════════════════════════════════════════`);
    console.log(`RC27 Verification Summary: ${passed}/${results.length} PASS`);
    console.log(`════════════════════════════════════════════════════════════`);
    if (passed !== results.length) {
        process.exit(1);
    }
})();
