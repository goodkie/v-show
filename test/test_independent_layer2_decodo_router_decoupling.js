#!/usr/bin/env node
/**
 * RC29 Regression Suite — Router/DigitalOcean-Independent Layer-2 Decodo Residential Gate
 *
 * Proves Layer-2 Decodo (or any configured HTTP(S) residential proxy) operates 100% independently
 * even when:
 *  - Layer-1 DigitalOcean node is removed (pool.nodes = []), expired, or unreachable
 *  - Hardware router (GL.iNet GL-SFT1200) switches VPN gateway IP / rotates residential IP
 * While preserving strict Fail-Closed guarantees if Decodo itself fails (HTTP 407, unreachable, stale > 90s).
 *
 * Pure Node.js, zero external dependencies, zero live external network requests.
 */
'use strict';

// Isolate tests from host %LOCALAPPDATA%\XPIDER_Privacy_Relay\.local_credentials.json
process.env.XPIDER_DISABLE_GLOBAL_CRED_STORE = '1';

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { PrivacyRelayService } = require(path.join(ROOT, 'companion', 'privacy-relay-service.js'));
const PrivacyGateway = require(path.join(ROOT, 'extension', 'modules', 'privacy-gateway.js'));

const results = [];
async function runTest(name, fn) {
  try {
    await fn();
    results.push({ name, pass: true });
    console.log(`✅ PASS: ${name}`);
  } catch (err) {
    results.push({ name, pass: false, error: err.message });
    console.error(`❌ FAIL: ${name}\n   ${err && err.stack ? err.stack : err}`);
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

function verifiedDecodo(ip = '73.178.206.83') {
  return {
    status: 'EGRESS_VERIFIED',
    detail: 'OK',
    observedIp: ip,
    observedIpMasked: ip.split('.').slice(0, 2).join('.') + '.*.*',
    residentialVerified: true,
    sendAllowed: true,
    dnsProtection: 'VERIFIED_REMOTE_PROXY_CONNECT',
    ipv6Protection: 'VERIFIED_IPV6_DISABLED_AND_PROXY_BLOCKED',
    checkedAt: new Date().toISOString()
  };
}

function failed407Decodo() {
  return {
    status: 'AUTH_FAILED',
    detail: 'HTTP_407',
    upstreamError: 'Proxy Authentication Required (407)',
    observedIp: null,
    observedIpMasked: null,
    residentialVerified: false,
    sendAllowed: false,
    dnsProtection: 'VERIFIED_REMOTE_PROXY_CONNECT',
    ipv6Protection: 'VERIFIED_IPV6_DISABLED_AND_PROXY_BLOCKED',
    checkedAt: new Date().toISOString()
  };
}

async function createEphemeralRelay({ nodes = [], residentialProxySelected = true, username = 'sp_user', passwordRef = 'dpapi:mock-cred', probeFn = null, doVerifyFn = null } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider-rc29-layer2-'));
  const ctrlPort = await getFreePort();
  const proxyPort = await getFreePort();
  const cfgPath = path.join(tmpDir, 'egress_pool_config.json');
  const tokPath = path.join(tmpDir, '.control_token');
  const token = 'rc29_test_token_abcdef0123456789';

  fs.writeFileSync(cfgPath, JSON.stringify({
    version: '1.0.3',
    rotationMode: 'FIXED',
    healthCheckTimeoutMs: 2000,
    healthTtlMs: 60000,
    selectedEgressId: nodes[0] ? nodes[0].id : null,
    residentialProxySelected,
    residentialDisabledByOwner: !residentialProxySelected,
    residentialProxyConfig: {
      id: 'residential-upstream-primary',
      host: 'gate.decodo.com',
      port: 7000,
      type: 'HTTP_PROXY',
      username,
      credentialRef: passwordRef
    },
    nodes
  }, null, 2));

  const relay = new PrivacyRelayService({
    controlPort: ctrlPort,
    proxyPort,
    configFile: cfgPath,
    tokenFile: tokPath,
    controlToken: token,
    companionDir: tmpDir,
    disableAutoMigration: true,
    enableContinuousHealthMonitor: false,
    reconnectBaseBackoffMs: 40,
    reconnectMaxBackoffMs: 80
  });
  relay.residentialProxyPassword = passwordRef;
  relay.measureDnsAndIpv6Protection = async () => {
    relay.lastMeasuredDnsProtection = 'VERIFIED_REMOTE_PROXY_CONNECT';
    relay.lastMeasuredIpv6Protection = 'VERIFIED_IPV6_DISABLED_AND_PROXY_BLOCKED';
    return { dnsProtection: relay.lastMeasuredDnsProtection, ipv6Protection: relay.lastMeasuredIpv6Protection };
  };
  relay.verifyNodeEgress = doVerifyFn || (async (node) => {
    node.lastHealth = 'UNHEALTHY';
    node.lastVerifiedAt = 0;
    return { verified: false, reason: 'DO_OFFLINE_AFTER_ROUTER_SWITCH' };
  });
  relay.probeResidentialUpstream = probeFn || (async () => {
    relay.residentialProxyState = verifiedDecodo();
    return relay.residentialProxyState;
  });

  return {
    relay, tmpDir, ctrlPort, proxyPort, token, cfgPath,
    cleanup: async () => {
      try { await relay.stop(); } catch (_) {}
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    }
  };
}

(async () => {
  // ── TEST 1: Independent Layer-2 Decodo Startup With ZERO DigitalOcean Nodes ──
  await runTest('1. Layer-2 Decodo boots READY with ZERO DigitalOcean nodes (pool.nodes=[])', async () => {
    const env = await createEphemeralRelay({ nodes: [], residentialProxySelected: true });
    try {
      await env.relay.start();
      const health = await fetch(`http://127.0.0.1:${env.ctrlPort}/health`).then(r => r.json());
      const status = await fetch(`http://127.0.0.1:${env.ctrlPort}/status`, {
        headers: { Authorization: `Bearer ${env.token}` }
      }).then(r => r.json());

      assert.strictEqual(health.relayReady, true, 'Health relayReady MUST be true with verified Decodo and zero DO nodes');
      assert.strictEqual(health.independentResidentialMode, true);
      assert.strictEqual(health.residentialAuthMode, 'USERNAME_PASSWORD');
      assert.strictEqual(health.selectedEgressId, 'residential-upstream-primary');

      assert.strictEqual(status.relayReady, true);
      assert.strictEqual(status.health, 'HEALTHY', 'Status health must be HEALTHY, NOT NO_NODES');
      assert.strictEqual(status.selectedEgressId, 'residential-upstream-primary');
      assert.strictEqual(status.independentResidentialMode, true);
      assert.strictEqual(status.egressIpMonitor.activeRoute.route, 'DECODO_INDEPENDENT');
    } finally {
      await env.cleanup();
    }
  });

  // ── TEST 2: DigitalOcean Dies / Router Switches Gateway -> Decodo Stays READY & Tunnels Intact ──
  await runTest('2. DigitalOcean failure & refreshActiveNodeHealth do NOT disrupt independent Layer-2 Decodo', async () => {
    let decodoRefreshes = 0;
    const doNode = { id: 'do-egress-old', host: '143.198.40.33', port: 8443, type: 'HTTPS_PROXY', active: true };
    const env = await createEphemeralRelay({
      nodes: [doNode],
      residentialProxySelected: true,
      probeFn: async () => {
        decodoRefreshes++;
        env.relay.residentialProxyState = verifiedDecodo('98.114.55.12');
        return env.relay.residentialProxyState;
      }
    });
    try {
      await env.relay.start();
      const before = decodoRefreshes;
      // Add mock active Decodo tunnel to prove DO failure never destroys it
      let tunnelDestroyed = false;
      env.relay.activeTunnelSockets.add({ destroy: () => { tunnelDestroyed = true; } });

      // Simulate Layer-1 DO node failing after router switched away from DO
      await env.relay.handleActiveFailure('DO_NODE_UNREACHABLE_AFTER_ROUTER_CHANGE');
      assert.strictEqual(tunnelDestroyed, false, 'DO node failure must NEVER destroy active Decodo tunnels');
      assert.strictEqual(env.relay.getStatus().relayReady, true, 'Decodo must remain READY when DO fails');

      // Continuous health monitor refreshes Decodo directly without depending on DO
      const refRes = await env.relay.refreshActiveNodeHealth();
      assert.strictEqual(refRes.verified, true);
      assert.strictEqual(refRes.independentResidential, true);
      assert.strictEqual(decodoRefreshes, before + 1);
      assert.strictEqual(env.relay.getStatus().relayReady, true);
    } finally {
      await env.cleanup();
    }
  });

  // ── TEST 3: Toggle Decodo ON When DO Is Absent/Dead Immediately Promotes READY ──
  await runTest('3. Toggling Layer-2 Decodo ON promotes relayReady=true even when DO node is absent or offline', async () => {
    const env = await createEphemeralRelay({ nodes: [], residentialProxySelected: false });
    try {
      await env.relay.start();
      assert.strictEqual(env.relay.getStatus().relayReady, false, 'With Decodo OFF and 0 DO nodes, must stay fail-closed');

      const tog = await fetch(`http://127.0.0.1:${env.ctrlPort}/residential-proxy/toggle`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, verifyNow: true })
      }).then(r => r.json());

      assert.strictEqual(tog.success, true);
      assert.strictEqual(tog.verification.verified, true);
      assert.strictEqual(tog.status.relayReady, true, 'Toggling Decodo ON must promote relayReady=true without DO node');
      assert.strictEqual(tog.status.independentResidentialMode, true);
      assert.strictEqual(tog.status.health, 'HEALTHY');
    } finally {
      await env.cleanup();
    }
  });

  // ── TEST 4: Fail-Closed When Decodo Fails (HTTP 407 or Stale > 90s) + IP-Whitelist Warning Mode ──
  await runTest('4. Strict Fail-Closed when Decodo returns HTTP 407 or goes stale (>90s) + accurate IP_WHITELIST_ONLY telemetry', async () => {
    let return407 = true;
    const env = await createEphemeralRelay({
      nodes: [],
      residentialProxySelected: true,
      username: '',
      passwordRef: '',
      probeFn: async () => {
        env.relay.residentialProxyState = return407 ? failed407Decodo() : verifiedDecodo();
        return env.relay.residentialProxyState;
      }
    });
    try {
      await env.relay.start();
      const st407 = env.relay.getStatus();
      assert.strictEqual(st407.relayReady, false, 'Must fail closed on Decodo HTTP 407');
      assert.strictEqual(st407.residentialAuthMode, 'IP_WHITELIST_ONLY', 'Must warn when no username/password is configured');

      // Now verify stale (>90s) detection
      return407 = false;
      await env.relay.refreshActiveNodeHealth();
      assert.strictEqual(env.relay.getStatus().relayReady, true);
      env.relay.residentialProxyState.checkedAt = new Date(Date.now() - 120000).toISOString();
      assert.strictEqual(env.relay.getStatus().relayReady, false, 'Stale Decodo (>90s) MUST fail closed');
    } finally {
      await env.cleanup();
    }
  });

  // ── TEST 5: Auto-Heal After Brief Router WireGuard IP Rotation Drop ──
  await runTest('5. Layer-2 Decodo auto-heals back to READY after brief router VPN IP rotation blip', async () => {
    let probeCalls = 0;
    const env = await createEphemeralRelay({
      nodes: [],
      residentialProxySelected: true,
      probeFn: async () => {
        probeCalls++;
        if (probeCalls === 1) {
          env.relay.residentialProxyState = {
            status: 'PROXY_UNREACHABLE',
            detail: 'ECONNRESET',
            sendAllowed: false,
            checkedAt: new Date().toISOString()
          };
        } else {
          env.relay.residentialProxyState = verifiedDecodo('71.202.44.91');
        }
        return env.relay.residentialProxyState;
      }
    });
    try {
      await env.relay.start();
      assert.strictEqual(env.relay.getStatus().relayReady, false, 'Initially degraded during rotation blip');
      await new Promise(r => setTimeout(r, 140));
      assert.ok(probeCalls >= 2, 'Self-healing reconnect must retry independent residential probe');
      assert.strictEqual(env.relay.getStatus().relayReady, true, 'Must auto-heal back to READY without DO node');
    } finally {
      await env.cleanup();
    }
  });

  // ── TEST 6: PrivacyGateway.verifyAuthoritativeEgressEnforcement Passes Without DO Node ──
  await runTest('6. Extension PrivacyGateway.verifyAuthoritativeEgressEnforcement accepts independent Layer-2 Decodo without DO node', async () => {
    const pg = new PrivacyGateway.PrivacyGatewayEngine();
    pg.config.enabled = true;
    pg.config.failClosed = true;
    pg.config.transportMode = PrivacyGateway.PRIVACY_MODES.PRIVACY_RELAY;
    pg.queryRelayStatus = async () => ({
      success: true,
      status: {
        relayReady: true,
        health: 'HEALTHY',
        selectedEgressId: 'residential-upstream-primary',
        independentResidentialMode: true,
        residentialProxySelected: true,
        residentialProxy: verifiedDecodo('73.178.206.83'),
        egressFingerprint: 'abc123def4567890'
      }
    });
    pg.probeProxyCanary = async () => ({ success: true, status: 200, observedIp: '73.178.206.83' });

    const res = await pg.verifyAuthoritativeEgressEnforcement('CAMPAIGN_SEND');
    assert.strictEqual(res.ready, true, `Expected ready=true, got ${JSON.stringify(res)}`);
    assert.strictEqual(res.independentResidentialMode, true);
    assert.strictEqual(res.egressId, 'residential-upstream-primary');
  });

  // ── TEST 7: POST /residential-proxy/configure DPAPI Save + UI/Script Readiness ──
  await runTest('7. POST /residential-proxy/configure encrypts password via DPAPI, promotes READY, and extension UI + router kit exist', async () => {
    const env = await createEphemeralRelay({ nodes: [], residentialProxySelected: false, username: '', passwordRef: '' });
    try {
      await env.relay.start();
      const secretPass = 'Decodo_Super_Secret_Pass_2026!';
      const cfgRes = await fetch(`http://127.0.0.1:${env.ctrlPort}/residential-proxy/configure`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          selected: true,
          runProbe: true,
          host: 'gate.decodo.com',
          port: 7000,
          type: 'HTTP_PROXY',
          username: 'sp_independent_user',
          password: secretPass
        })
      }).then(r => r.json());

      assert.strictEqual(cfgRes.success, true);
      assert.strictEqual(cfgRes.residentialAuthMode, 'USERNAME_PASSWORD');
      assert.strictEqual(cfgRes.independentResidentialMode, true);
      assert.strictEqual(cfgRes.status.relayReady, true);
      assert.ok(!JSON.stringify(cfgRes).includes(secretPass), 'Plaintext password must NEVER appear in response JSON');
      const diskCfg = fs.readFileSync(env.cfgPath, 'utf8');
      assert.ok(!diskCfg.includes(secretPass), 'Plaintext password must NEVER appear in egress_pool_config.json');
    } finally {
      await env.cleanup();
    }

    const popupHtml = fs.readFileSync(path.join(ROOT, 'extension', 'popup.html'), 'utf8');
    const popupJs = fs.readFileSync(path.join(ROOT, 'extension', 'popup.js'), 'utf8');
    const bgJs = fs.readFileSync(path.join(ROOT, 'extension', 'background.js'), 'utf8');
    assert.ok(popupHtml.includes('id="res-cfg-save-btn"') && popupHtml.includes('id="res-status-auth-mode"'));
    assert.ok(popupJs.includes("action: 'CONFIGURE_RESIDENTIAL_PROXY'"));
    assert.ok(bgJs.includes("case 'CONFIGURE_RESIDENTIAL_PROXY':"));
    assert.ok(fs.existsSync(path.join(ROOT, 'docs', 'GL_SFT1200_RESIDENTIAL_ROUTER_SETUP_GUIDE.md')));
    assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'gl_sft1200_wireguard_template.conf')));
    assert.ok(fs.existsSync(path.join(ROOT, 'scripts', 'configure_independent_decodo.ps1')));
  });

  const passed = results.filter(r => r.pass).length;
  console.log(`\n════════════════════════════════════════════════════════════`);
  console.log(`RC29 Independent Layer-2 Decodo Summary: ${passed}/${results.length} PASS`);
  console.log(`════════════════════════════════════════════════════════════`);
  if (passed !== results.length) process.exit(1);
})();
