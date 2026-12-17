'use strict';
/**
 * RC46 Regression Suite: Production Email Queue Resilience, Checkpoint Auto-Resume,
 * Graceful Shutdown Drain, Update-During-Send Guard, ActiveBgPromise Cleanup & Truthful UI State.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { EmailTestSidecar } = require('../companion/email-test-sidecar');

function httpReq(port, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(data), raw: data }); }
        catch (_) { resolve({ status: res.statusCode, json: null, raw: data }); }
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

function makeCompleteDns() {
  return async (h) => {
    if (h === 'vivpr.pro') return [['v=spf1 include:amazonses.com ~all']];
    if (h === 'send.vivpr.pro') return [['v=spf1 include:amazonses.com ~all']];
    if (h === 'resend._domainkey.vivpr.pro') return [['p=MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC1234567890abcdef']];
    if (h === '_dmarc.vivpr.pro') return [['v=DMARC1; p=quarantine; rua=mailto:dmarc@vivpr.pro']];
    return [];
  };
}

function makeMockLiveFetch({ sentList, delayMs = 0, onSend = null }) {
  return async (url, init = {}) => {
    const u = String(url);
    if (u.includes('/api/sync/suppressions')) {
      return { ok: true, status: 200, json: async () => ({ ok: true, suppressions: [] }) };
    }
    if (u.includes('/api/sync/tokens')) {
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    if (u.includes('api.resend.com/emails')) {
      if (delayMs > 0) await new Promise(r => setTimeout(r, delayMs));
      const payload = JSON.parse(init.body || '{}');
      const to = Array.isArray(payload.to) ? payload.to[0] : payload.to;
      const key = init.headers?.['Idempotency-Key'] || '';
      const entry = { to, idempotencyKey: key, subject: payload.subject };
      sentList.push(entry);
      if (typeof onSend === 'function') await onSend(entry, sentList.length);
      return { ok: true, status: 200, json: async () => ({ id: `re_msg_${sentList.length}_${to}` }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };
}

async function waitFor(predicate, timeoutMs = 6000, stepMs = 30) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return true;
    await new Promise(r => setTimeout(r, stepMs));
  }
  return false;
}

function setupLiveStateDir(stateDir) {
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, '.unsubscribe_config.json'), JSON.stringify({
    publicBaseUrl: 'https://unsubscribe.vivpr.pro',
    verifiedAt: new Date().toISOString()
  }));
  fs.writeFileSync(path.join(stateDir, '.unsubscribe_sync_token'), 'sync_tok_test_value_1234567890abcdef\n');
}

(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_queue_resil_'));
  let pass = 0;
  async function run(name, fn) { await fn(); pass++; console.log('PASS ' + name); }

  try {
    await run('1_GRACEFUL_SHUTDOWN_CHECKPOINTS_WITHOUT_SECRETS_AND_AUTO_RESUMES_ZERO_DUPLICATES', async () => {
      const stateDir = path.join(tmpDir, 'case1');
      setupLiveStateDir(stateDir);
      const sentList = [];
      let sc1 = null;
      let sc2 = null;

      try {
        sc1 = new EmailTestSidecar({
          trustedTestMode: true,
          port: 20141,
          stateDir,
          apiKeyOverride: 're_super_secret_must_never_leak_9999',
          dnsResolver: makeCompleteDns(),
          autoResumeDelayMs: 30,
          autoResumeSyncFetchImpl: makeMockLiveFetch({ sentList })
        });
        await sc1.start();

        sc1.pipeline.importAndPersistRecipients({
          csvText: 'a1@example.com,Alice\na2@example.com,Bob\na3@example.com,Carol\na4@example.com,Dave\na5@example.com,Eve\n',
          campaignId: 'camp_resil_auto_1',
          consentAttested: true,
          messageKind: 'service'
        });

        // Start background live run; after 2 emails are sent, request graceful shutdown (simulating update/restart)
        let stopTriggered = false;
        const startOut = await sc1.pipeline.startQueueBackground({
          mode: 'LIVE_PRODUCTION',
          subject: 'Resilience Test Subject',
          html: '<p>Hello world</p>',
          text: 'Hello world',
          senderDisplayName: 'XPIDER Test',
          baseUrl: 'https://unsubscribe.vivpr.pro',
          hasResendKey: true,
          apiKey: 're_super_secret_must_never_leak_9999',
          syncToken: 'sync_tok_test_value_1234567890abcdef',
          ownerExplicitApproval: true,
          publicUnsubscribeHttpsVerified: true,
          syncFetchImpl: makeMockLiveFetch({
            sentList,
            delayMs: 25,
            onSend: async (_entry, count) => {
              if (count === 2 && !stopTriggered) {
                stopTriggered = true;
                sc1.pipeline.requestGracefulPauseForShutdown();
              }
            }
          })
        });
        assert.equal(startOut.ok, true);
        assert.equal(startOut.status, 'STARTED');

        const drained = await sc1.pipeline.waitForIdle(4000);
        assert.equal(drained, true, 'Sidecar should drain cleanly');
        assert.equal(sentList.length, 2, 'Exactly 2 emails should be sent before graceful pause');
        assert.equal(sc1.pipeline.queue.stopped, false, 'Graceful shutdown must NOT mark stopped=true');
        assert.equal(sc1.pipeline._activeBgPromise, null, '_activeBgPromise must be cleared in finally');

        // Verify checkpoint file exists and contains ZERO secrets
        const cpPath = path.join(stateDir, '.email_production_run_checkpoint.json');
        assert.equal(fs.existsSync(cpPath), true, 'Checkpoint file must persist across graceful shutdown');
        const cpRaw = fs.readFileSync(cpPath, 'utf8');
        assert.equal(cpRaw.includes('re_super_secret_must_never_leak_9999'), false, 'Checkpoint must NEVER store apiKey');
        assert.equal(cpRaw.includes('sync_tok_test_value_1234567890abcdef'), false, 'Checkpoint must NEVER store syncToken');

        await sc1.stop();
        sc1 = null;

        // Boot fresh Sidecar instance -> must AUTO-RESUME within 30-min window and deliver remaining 3 with ZERO duplicates
        sc2 = new EmailTestSidecar({
          trustedTestMode: true,
          port: 20142,
          stateDir,
          apiKeyOverride: 're_super_secret_must_never_leak_9999',
          dnsResolver: makeCompleteDns(),
          autoResumeDelayMs: 40,
          autoResumeSyncFetchImpl: makeMockLiveFetch({ sentList, delayMs: 10 })
        });
        await sc2.start();

        const finished = await waitFor(() => !sc2.pipeline._queueRunning && sc2.pipeline.summarizeQueue().counts.PENDING === 0, 5000);
        assert.equal(finished, true, 'New sidecar must auto-resume and finish all remaining emails');
        assert.equal(sentList.length, 5, 'Total sends across restart must be exactly 5 (zero duplicates!)');
        const uniqueRecipients = new Set(sentList.map(x => x.to));
        assert.equal(uniqueRecipients.size, 5, 'All 5 distinct recipients delivered exactly once');
        assert.equal(sc2.pipeline.lastAutoResumeStatus?.resumed, true);
        assert.equal(sc2.pipeline.lastAutoResumeStatus?.trigger, 'AUTO_RESUME_ON_START');
        assert.equal(fs.existsSync(cpPath), false, 'Checkpoint must be removed once campaign finishes');
        assert.equal(sc2.pipeline._activeBgPromise, null, '_activeBgPromise must be null after completion');

        // Also verify Grand Reset succeeds after completed background run (regression for stale _activeBgPromise bug)
        const resetOut = sc2.grandResetAllHistory({ confirmGrandReset: true });
        assert.equal(resetOut.ok, true, 'Grand Reset must succeed after background run finishes');
      } finally {
        if (sc1) await sc1.stop();
        if (sc2) await sc2.stop();
      }
    });

    await run('2_STALE_INTERRUPTION_REPORTS_INTERRUPTED_NO_SURPRISE_SEND_AND_MANUAL_RESUME_WORKS', async () => {
      const stateDir = path.join(tmpDir, 'case2');
      setupLiveStateDir(stateDir);
      const sentList = [];
      let sc1 = null;
      let sc2 = null;

      try {
        sc1 = new EmailTestSidecar({
          trustedTestMode: true,
          port: 20143,
          stateDir,
          apiKeyOverride: 're_stale_test_key_12345678',
          dnsResolver: makeCompleteDns(),
          disableAutoResumeOnStart: true
        });
        await sc1.start();

        sc1.pipeline.importAndPersistRecipients({
          csvText: 's1@example.com,S1\ns2@example.com,S2\ns3@example.com,S3\n',
          campaignId: 'camp_stale_1',
          consentAttested: true,
          messageKind: 'service'
        });

        let paused = false;
        await sc1.pipeline.startQueueBackground({
          mode: 'LIVE_PRODUCTION',
          subject: 'Stale Checkpoint Subject',
          html: '<p>Stale test</p>',
          text: 'Stale test',
          baseUrl: 'https://unsubscribe.vivpr.pro',
          hasResendKey: true,
          apiKey: 're_stale_test_key_12345678',
          syncToken: 'sync_tok_test_value_1234567890abcdef',
          ownerExplicitApproval: true,
          publicUnsubscribeHttpsVerified: true,
          syncFetchImpl: makeMockLiveFetch({
            sentList,
            delayMs: 15,
            onSend: async (_e, count) => {
              if (count === 1 && !paused) {
                paused = true;
                sc1.pipeline.requestGracefulPauseForShutdown();
              }
            }
          })
        });
        await sc1.pipeline.waitForIdle(3000);
        assert.equal(sentList.length, 1);
        await sc1.stop();
        sc1 = null;

        // Backdate queue + checkpoint timestamps by 2 hours to simulate overnight PC sleep
        const twoHoursAgo = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
        const qPath = path.join(stateDir, '.email_production_queue.json');
        const qJson = JSON.parse(fs.readFileSync(qPath, 'utf8'));
        qJson.startedAt = twoHoursAgo;
        for (const e of qJson.entries) e.updatedAt = twoHoursAgo;
        fs.writeFileSync(qPath, JSON.stringify(qJson, null, 2));

        const cpPath = path.join(stateDir, '.email_production_run_checkpoint.json');
        const cpJson = JSON.parse(fs.readFileSync(cpPath, 'utf8'));
        cpJson.savedAt = twoHoursAgo;
        cpJson.lastHeartbeatAt = twoHoursAgo;
        fs.writeFileSync(cpPath, JSON.stringify(cpJson, null, 2));

        // Boot sc2 -> must NOT surprise-send (>30 min old), MUST report workerState=INTERRUPTED
        sc2 = new EmailTestSidecar({
          trustedTestMode: true,
          port: 20144,
          stateDir,
          apiKeyOverride: 're_stale_test_key_12345678',
          dnsResolver: makeCompleteDns(),
          autoResumeDelayMs: 30,
          autoResumeSyncFetchImpl: makeMockLiveFetch({ sentList, delayMs: 10 })
        });
        await sc2.start();
        await new Promise(r => setTimeout(r, 120));
        assert.equal(sentList.length, 1, 'Stale interruption (>30m) must NOT auto-send on boot');

        const progResp = await httpReq(20144, 'GET', '/email/campaigns/camp_stale_1/progress?sync=0', {
          Authorization: `Bearer ${sc2.token}`
        });
        assert.equal(progResp.status, 200);
        assert.equal(progResp.json.queueRunning, false);
        assert.equal(progResp.json.workerState, 'INTERRUPTED');
        assert.equal(progResp.json.interrupted, true);
        assert.equal(progResp.json.resumableFromCheckpoint, true);
        assert.equal(progResp.json.remainingToSubmit, 2);
        assert.equal(progResp.json.apiAccepted, 1);

        // Now trigger explicit manual resume via HTTP POST /email/production/queue/resume
        const resResp = await httpReq(20144, 'POST', '/email/production/queue/resume', {
          Authorization: `Bearer ${sc2.token}`,
          'Content-Type': 'application/json'
        }, {});
        assert.equal(resResp.status, 202);
        assert.equal(resResp.json.ok, true);
        assert.equal(resResp.json.status, 'STARTED');

        const done = await waitFor(() => !sc2.pipeline._queueRunning && sc2.pipeline.summarizeQueue().counts.PENDING === 0, 5000);
        assert.equal(done, true);
        assert.equal(sentList.length, 3, 'Manual resume should deliver remaining 2 emails with zero duplicates');
        assert.equal(new Set(sentList.map(x => x.to)).size, 3);
      } finally {
        if (sc1) await sc1.stop();
        if (sc2) await sc2.stop();
      }
    });

    await run('3_USER_STOP_CLEARS_CHECKPOINT_AND_PREVENTS_AUTO_RESUME', async () => {
      const stateDir = path.join(tmpDir, 'case3');
      setupLiveStateDir(stateDir);
      const sentList = [];
      let sc1 = null;
      let sc2 = null;

      try {
        sc1 = new EmailTestSidecar({
          trustedTestMode: true,
          port: 20145,
          stateDir,
          apiKeyOverride: 're_stop_test_key_12345678',
          dnsResolver: makeCompleteDns(),
          disableAutoResumeOnStart: true
        });
        await sc1.start();

        sc1.pipeline.importAndPersistRecipients({
          csvText: 'u1@example.com,U1\nu2@example.com,U2\nu3@example.com,U3\n',
          campaignId: 'camp_user_stop_1',
          consentAttested: true,
          messageKind: 'service'
        });

        await sc1.pipeline.startQueueBackground({
          mode: 'LIVE_PRODUCTION',
          subject: 'Stop Test',
          html: '<p>Stop test</p>',
          text: 'Stop test',
          baseUrl: 'https://unsubscribe.vivpr.pro',
          hasResendKey: true,
          apiKey: 're_stop_test_key_12345678',
          syncToken: 'sync_tok_test_value_1234567890abcdef',
          ownerExplicitApproval: true,
          publicUnsubscribeHttpsVerified: true,
          syncFetchImpl: makeMockLiveFetch({
            sentList,
            delayMs: 25,
            onSend: async (_e, count) => {
              if (count === 1) sc1.pipeline.stopQueue();
            }
          })
        });
        await sc1.pipeline.waitForIdle(3000);
        assert.equal(sentList.length, 1);
        assert.equal(sc1.pipeline.queue.stopped, true);
        assert.equal(fs.existsSync(path.join(stateDir, '.email_production_run_checkpoint.json')), false, 'stopQueue must remove checkpoint');
        await sc1.stop();
        sc1 = null;

        sc2 = new EmailTestSidecar({
          trustedTestMode: true,
          port: 20146,
          stateDir,
          apiKeyOverride: 're_stop_test_key_12345678',
          dnsResolver: makeCompleteDns(),
          autoResumeDelayMs: 30,
          autoResumeSyncFetchImpl: makeMockLiveFetch({ sentList })
        });
        await sc2.start();
        await new Promise(r => setTimeout(r, 120));
        assert.equal(sentList.length, 1, 'User-stopped queue must NEVER auto-resume on restart');
        const insp = sc2.pipeline.inspectInterruptedRun();
        assert.equal(insp.workerState, 'STOPPED');
        assert.equal(insp.interrupted, false);
      } finally {
        if (sc1) await sc1.stop();
        if (sc2) await sc2.stop();
      }
    });

    await run('4_APP_UPDATE_INSTALL_BLOCKED_FAIL_CLOSED_DURING_ACTIVE_EMAIL_SEND', async () => {
      const stateDir = path.join(tmpDir, 'case4');
      setupLiveStateDir(stateDir);
      const sentList = [];
      let releaseSend = null;
      const sendGate = new Promise(r => { releaseSend = r; });

      const sc = new EmailTestSidecar({
        trustedTestMode: true,
        port: 20147,
        stateDir,
        apiKeyOverride: 're_upd_block_key_12345678',
        dnsResolver: makeCompleteDns(),
        disableAutoResumeOnStart: true
      });
      await sc.start();
      try {
        sc.pipeline.importAndPersistRecipients({
          csvText: 'b1@example.com,B1\nb2@example.com,B2\n',
          campaignId: 'camp_upd_guard_1',
          consentAttested: true,
          messageKind: 'service'
        });

        await sc.pipeline.startQueueBackground({
          mode: 'LIVE_PRODUCTION',
          subject: 'Update Guard Test',
          html: '<p>Guard</p>',
          text: 'Guard',
          baseUrl: 'https://unsubscribe.vivpr.pro',
          hasResendKey: true,
          apiKey: 're_upd_block_key_12345678',
          syncToken: 'sync_tok_test_value_1234567890abcdef',
          ownerExplicitApproval: true,
          publicUnsubscribeHttpsVerified: true,
          syncFetchImpl: makeMockLiveFetch({
            sentList,
            onSend: async (_e, count) => {
              if (count === 1) await sendGate;
            }
          })
        });

        const running = await waitFor(() => sc.pipeline._queueRunning && sentList.length >= 1, 3000);
        assert.equal(running, true);

        const updResp = await httpReq(20147, 'POST', '/app/update/install', {
          Authorization: `Bearer ${sc.token}`,
          'Content-Type': 'application/json'
        }, { confirmInstall: true });
        assert.equal(updResp.status, 409, 'Update install during active send must return 409');
        assert.equal(updResp.json.ok, false);
        assert.equal(updResp.json.reason, 'UPDATE_BLOCKED_ACTIVE_EMAIL_SEND');

        releaseSend();
        await sc.pipeline.waitForIdle(4000);
      } finally {
        releaseSend();
        await sc.stop();
      }
    });

    await run('5_PACKAGED_MODE_REJECTS_AUTO_RESUME_TEST_INJECTION_OPTIONS', async () => {
      assert.throws(() => new EmailTestSidecar({ disableAutoResumeOnStart: true }), /PACKAGED_MODE_TEST_INJECTION_REJECTED/);
      assert.throws(() => new EmailTestSidecar({ autoResumeSyncFetchImpl: () => {} }), /PACKAGED_MODE_TEST_INJECTION_REJECTED/);
    });

    await run('6_STUDIO_UI_TRUTHFUL_WORKER_STATE_AND_RESUME_BUTTON_STATIC_CHECK', async () => {
      const studioJs = fs.readFileSync(path.join(__dirname, '..', 'extension', 'email-studio', 'email-template-studio.js'), 'utf8');
      const studioHtml = fs.readFileSync(path.join(__dirname, '..', 'extension', 'email-studio', 'index.html'), 'utf8');
      const bgJs = fs.readFileSync(path.join(__dirname, '..', 'extension', 'background.js'), 'utf8');

      assert.equal(studioHtml.includes('id="btnProdResume"'), true, 'HTML must include btnProdResume');
      assert.equal(bgJs.includes("RESUME_EMAIL_PRODUCTION_QUEUE: '/email/production/queue/resume'"), true, 'background.js must map RESUME_EMAIL_PRODUCTION_QUEUE');
      assert.equal(studioJs.includes('resolveTruthfulWorkerState'), true, 'Studio must use resolveTruthfulWorkerState');
      assert.equal(studioJs.includes("workerState === 'INTERRUPTED'"), true, 'Studio must handle INTERRUPTED state');
      assert.equal(studioJs.includes("d.finishedAt ? 'FINISHED' : 'ACTIVE'"), false, 'Zombie ACTIVE ternary must be completely removed');
      assert.equal(studioJs.includes('RESUME_EMAIL_PRODUCTION_QUEUE'), true, 'Studio must wire RESUME_EMAIL_PRODUCTION_QUEUE');
    });

    await run('7_RC53_RESEND_MONITOR_AUTO_RECONCILE_ANTI_STARVATION_AND_SINCE_SYNC', async () => {
      // 1. Packaged mode must reject new RC53 monitor test-injection options fail-closed
      assert.throws(() => new EmailTestSidecar({ analyticsReconcileFetchImpl: () => {} }), /PACKAGED_MODE_TEST_INJECTION_REJECTED/);
      assert.throws(() => new EmailTestSidecar({ disableBackgroundMonitor: true }), /PACKAGED_MODE_TEST_INJECTION_REJECTED/);

      const { CampaignAnalyticsEngine } = require('../companion/email-campaign-analytics');
      const stateDir = path.join(tmpDir, 'case7_rc53');
      fs.mkdirSync(stateDir, { recursive: true });

      // 2. Round-robin anti-starvation + opened-implies-delivered + HTTP 429 graceful backoff
      const queueFile = path.join(stateDir, '.email_production_queue.json');
      const nowIso = new Date(Date.now() - 120000).toISOString();
      fs.writeFileSync(queueFile, JSON.stringify({
        campaignId: 'camp_rc53',
        startedAt: nowIso,
        finishedAt: nowIso,
        entries: [
          { email: 'a1@example.com', status: 'ACCEPTED', providerMessageId: 'msg_delay_1', updatedAt: nowIso },
          { email: 'a2@example.com', status: 'ACCEPTED', providerMessageId: 'msg_delay_2', updatedAt: nowIso },
          { email: 'a3@example.com', status: 'ACCEPTED', providerMessageId: 'msg_deliv_3', updatedAt: nowIso },
          { email: 'a4@example.com', status: 'ACCEPTED', providerMessageId: 'msg_deliv_4', updatedAt: nowIso },
          { email: 'a5@example.com', status: 'ACCEPTED', providerMessageId: 'msg_open_5', updatedAt: nowIso }
        ]
      }, null, 2));

      const eng = new CampaignAnalyticsEngine({ stateDir, trustedTestMode: true });
      const fetchedIds = [];
      let inject429Once = false;
      const mockResendFetch = async (url) => {
        const id = decodeURIComponent(String(url).split('/').pop());
        if (inject429Once) {
          inject429Once = false;
          return { ok: false, status: 429, headers: { get: (k) => (k.toLowerCase() === 'retry-after' ? '1' : null) } };
        }
        fetchedIds.push(id);
        const map = {
          msg_delay_1: 'delivery_delayed',
          msg_delay_2: 'delivery_delayed',
          msg_deliv_3: 'delivered',
          msg_deliv_4: 'delivered',
          msg_open_5: 'opened'
        };
        return { ok: true, status: 200, json: async () => ({ id, last_event: map[id] || 'sent', created_at: nowIso }) };
      };

      // Chunk 1 (limit=2): checks msg_delay_1 & msg_delay_2 (non-terminal -> enters cooldown)
      const c1 = await eng.reconcileWithResendApi({ apiKey: 're_test_123', campaignId: 'camp_rc53', limit: 2, fetchImpl: mockResendFetch, retryCooldownMs: 600000 });
      assert.equal(c1.ok, true);
      assert.equal(c1.checked, 2);
      assert.deepEqual(fetchedIds.slice(0, 2), ['msg_delay_1', 'msg_delay_2']);

      // Chunk 2 (limit=2): MUST NOT starve on msg_delay_1/2; MUST advance to msg_deliv_3 & msg_deliv_4!
      const c2 = await eng.reconcileWithResendApi({ apiKey: 're_test_123', campaignId: 'camp_rc53', limit: 2, fetchImpl: mockResendFetch, retryCooldownMs: 600000 });
      assert.equal(c2.ok, true);
      assert.equal(c2.checked, 2);
      assert.equal(c2.updated, 2);
      assert.deepEqual(fetchedIds.slice(2, 4), ['msg_deliv_3', 'msg_deliv_4']);

      // Chunk 3 with simulated HTTP 429 first -> cleanly backs off without consuming msg_open_5 cooldown
      inject429Once = true;
      const c429 = await eng.reconcileWithResendApi({ apiKey: 're_test_123', campaignId: 'camp_rc53', limit: 2, fetchImpl: mockResendFetch, retryCooldownMs: 600000 });
      assert.equal(c429.rateLimited, true);
      eng.autoReconcileState.rateLimitedUntil = 0; // expire backoff

      // Chunk 4: reaches msg_open_5 ('opened') -> records BOTH email.delivered AND email.opened!
      const c3 = await eng.reconcileWithResendApi({ apiKey: 're_test_123', campaignId: 'camp_rc53', limit: 2, fetchImpl: mockResendFetch, retryCooldownMs: 600000 });
      assert.equal(c3.ok, true);
      assert.equal(c3.checked, 1);
      assert.equal(c3.updatedByType['email.delivered'], 1);
      assert.equal(c3.updatedByType['email.opened'], 1);
      const progAfter = eng.getCampaignProgress('camp_rc53');
      assert.equal(progAfter.delivered, 3, 'msg_deliv_3, msg_deliv_4, and msg_open_5 must all count as delivered');
      assert.equal(progAfter.openedUnique, 1, 'msg_open_5 must count as openedUnique');
      assert.equal(progAfter.deliveryPending, 2, 'Only the 2 delivery_delayed entries remain pending');

      // 3. Incremental ?since= remote webhook sync after initial full window
      const syncUrls = [];
      const mockSyncFetch = async (u) => {
        syncUrls.push(String(u));
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            events: [{ event_id: 'evt_sync_1', type: 'email.delivered', email_id: 'msg_delay_1', recipient_hashes: [], created_at: '2026-12-17T20:00:00.000Z', received_at: '2026-12-17T20:00:01.000Z' }]
          })
        };
      };
      await eng.syncRemoteEvents({ baseUrl: 'https://unsubscribe.vivpr.pro', syncToken: 'tok_test_1234567890', fetchImpl: mockSyncFetch });
      await eng.syncRemoteEvents({ baseUrl: 'https://unsubscribe.vivpr.pro', syncToken: 'tok_test_1234567890', fetchImpl: mockSyncFetch });
      assert.equal(syncUrls[0].includes('since='), false, 'Initial sync must pull full 2000-event window');
      assert.equal(syncUrls[1].includes('since='), true, 'Subsequent sync must use incremental ?since= cursor');

      // 4. Live loopback Sidecar background monitor loop automatically reconciles pending emails with ZERO manual Backfill clicks!
      const liveDir = path.join(tmpDir, 'case7_live_sidecar');
      fs.mkdirSync(liveDir, { recursive: true });
      fs.writeFileSync(path.join(liveDir, '.email_production_queue.json'), JSON.stringify({
        campaignId: 'default',
        startedAt: nowIso,
        finishedAt: nowIso,
        entries: [
          { email: 'auto1@example.com', status: 'ACCEPTED', providerMessageId: 'msg_auto_1', updatedAt: nowIso },
          { email: 'auto2@example.com', status: 'ACCEPTED', providerMessageId: 'msg_auto_2', updatedAt: nowIso },
          { email: 'auto3@example.com', status: 'ACCEPTED', providerMessageId: 'msg_auto_3', updatedAt: nowIso }
        ]
      }, null, 2));
      const scAuto = new EmailTestSidecar({
        trustedTestMode: true,
        port: 20149,
        stateDir: liveDir,
        apiKeyOverride: 're_auto_reconcile_key_123456',
        disableAutoResumeOnStart: true,
        backgroundMonitorIntervalMs: 80,
        analyticsReconcileFetchImpl: async (url) => {
          const id = decodeURIComponent(String(url).split('/').pop());
          return { ok: true, status: 200, json: async () => ({ id, last_event: 'delivered', created_at: nowIso }) };
        }
      });
      await scAuto.start();
      try {
        const drained = await waitFor(async () => {
          const pr = await httpReq(20149, 'GET', '/email/campaigns/default/progress?sync=0', { Authorization: `Bearer ${scAuto.token}` });
          return pr.status === 200 && pr.json && pr.json.delivered === 3 && pr.json.deliveryPending === 0;
        }, 4000);
        assert.equal(drained, true, 'Sidecar background monitor must automatically reconcile all 3 pending deliveries without manual Backfill click');
      } finally {
        await scAuto.stop();
      }

      // 5. Studio UI static checks for re-entrancy guard & auto-poll continuity
      const studioJs = fs.readFileSync(path.join(__dirname, '..', 'extension', 'email-studio', 'email-template-studio.js'), 'utf8');
      assert.equal(studioJs.includes('progressRefreshInFlight'), true, 'Studio must guard refreshCampaignProgress against overlapping polls');
      assert.equal(studioJs.includes('ensureLivePollRunning'), true, 'Studio must keep live polling alive while deliveryPending > 0');
      assert.equal(studioJs.includes('autoReconcile'), true, 'Studio must render live auto-reconcile progress');
    });

    console.log(`ALL ${pass} QUEUE RESILIENCE TESTS PASSED`);
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
})().catch(err => {
  console.error('QUEUE RESILIENCE TEST FAILED:', err);
  process.exit(1);
});
