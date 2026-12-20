'use strict';
/**
 * RC47 Regression Suite: 2nd-Layer Residential Multi-Provider Selector
 * (Decodo · StarVPN · Evomi · IPRoyal · Custom) + RFC 1928/1929 SOCKS5 + HTTP/HTTPS.
 * Strictly local loopback (127.0.0.1), zero external network, zero host credential mutation.
 */
const assert = require('node:assert/strict');
const net = require('node:net');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

process.env.XPIDER_DISABLE_GLOBAL_CRED_STORE = '1';

const residentialAdapter = require('../companion/residential-proxy-adapter');
const { PrivacyRelayService } = require('../companion/privacy-relay-service');

/** Minimal RFC 1928 + RFC 1929 SOCKS5 loopback proxy server for deterministic testing. */
function startMockSocks5Server({ expectedUser, expectedPass, requireAuth = true }) {
  return new Promise((resolve, reject) => {
    const stats = { connections: 0, authOk: 0, authFail: 0, tunnels: 0, targets: [] };
    const server = net.createServer((client) => {
      stats.connections++;
      let stage = 'GREETING';
      let buf = Buffer.alloc(0);
      let upstream = null;

      const onData = (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (true) {
          if (stage === 'GREETING') {
            if (buf.length < 2) return;
            const ver = buf[0];
            const nmethods = buf[1];
            if (buf.length < 2 + nmethods) return;
            const methods = Array.from(buf.subarray(2, 2 + nmethods));
            buf = buf.subarray(2 + nmethods);
            if (ver !== 0x05) { client.destroy(); return; }
            if (requireAuth) {
              if (!methods.includes(0x02)) {
                client.write(Buffer.from([0x05, 0xFF]));
                client.end();
                return;
              }
              client.write(Buffer.from([0x05, 0x02]));
              stage = 'AUTH';
              continue;
            }
            client.write(Buffer.from([0x05, 0x00]));
            stage = 'CONNECT';
            continue;
          }

          if (stage === 'AUTH') {
            if (buf.length < 2) return;
            const ulen = buf[1];
            if (buf.length < 2 + ulen + 1) return;
            const plen = buf[2 + ulen];
            if (buf.length < 2 + ulen + 1 + plen) return;
            const user = buf.subarray(2, 2 + ulen).toString('utf8');
            const pass = buf.subarray(3 + ulen, 3 + ulen + plen).toString('utf8');
            buf = buf.subarray(3 + ulen + plen);
            if (user === expectedUser && pass === expectedPass) {
              stats.authOk++;
              client.write(Buffer.from([0x01, 0x00]));
              stage = 'CONNECT';
              continue;
            }
            stats.authFail++;
            client.write(Buffer.from([0x01, 0x01]));
            client.end();
            return;
          }

          if (stage === 'CONNECT') {
            if (buf.length < 4) return;
            const atyp = buf[3];
            let host = '';
            let needed = 0;
            if (atyp === 0x01) {
              needed = 4 + 4 + 2;
              if (buf.length < needed) return;
              host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`;
            } else if (atyp === 0x03) {
              if (buf.length < 5) return;
              const hlen = buf[4];
              needed = 4 + 1 + hlen + 2;
              if (buf.length < needed) return;
              host = buf.subarray(5, 5 + hlen).toString('utf8');
            } else {
              client.write(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]));
              client.end();
              return;
            }
            const port = buf.readUInt16BE(needed - 2);
            const rest = buf.subarray(needed);
            buf = Buffer.alloc(0);
            stage = 'TUNNEL';
            client.removeListener('data', onData);
            stats.targets.push({ host, port });

            // Map synthetic domain 'mock-target.local' to 127.0.0.1 to prove remote DNS ATYP=0x03 works
            const dialHost = host === 'mock-target.local' ? '127.0.0.1' : host;
            upstream = net.connect({ host: dialHost, port }, () => {
              stats.tunnels++;
              client.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]));
              if (rest.length > 0) upstream.write(rest);
              upstream.pipe(client);
              client.pipe(upstream);
            });
            upstream.on('error', () => {
              try { client.write(Buffer.from([0x05, 0x05, 0x00, 0x01, 0, 0, 0, 0, 0, 0])); } catch (_) { }
              client.destroy();
            });
            client.on('error', () => { try { upstream && upstream.destroy(); } catch (_) { } });
            return;
          }
        }
      };

      client.on('data', onData);
      client.on('error', () => { try { upstream && upstream.destroy(); } catch (_) { } });
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        stats,
        close: () => new Promise(r => server.close(() => r()))
      });
    });
  });
}

function startMockHttpOrigin() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`ORIGIN_OK:${req.method}:${req.url}`);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => new Promise(r => server.close(() => r()))
      });
    });
  });
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
    s.on('error', reject);
  });
}

function httpJson(port, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: urlPath, headers }, (res) => {
      let raw = '';
      res.on('data', c => raw += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, json: JSON.parse(raw), raw }); }
        catch (_) { resolve({ status: res.statusCode, json: null, raw }); }
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

(async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xpider_rc47_s5_'));
  let pass = 0;
  async function run(name, fn) { await fn(); pass++; console.log('PASS ' + name); }

  const origin = await startMockHttpOrigin();
  const socks5 = await startMockSocks5Server({ expectedUser: 'star_user', expectedPass: 'star_pass_99' });

  try {
    await run('1_ADAPTER_VALIDATES_HTTP_HTTPS_SOCKS5_AND_PROVIDER_PRESETS', async () => {
      assert.equal(residentialAdapter.validateConfig({ host: 'us.starvpn.com', port: 1080, type: 'SOCKS5_PROXY' }).ok, true);
      assert.equal(residentialAdapter.validateConfig({ host: 'us.starvpn.com', port: 1080, protocol: 'socks5' }).normalizedType, 'SOCKS5_PROXY');
      assert.equal(residentialAdapter.validateConfig({ host: 'core-residential.evomi.com', port: 1000, type: 'HTTP_PROXY' }).ok, true);
      assert.equal(residentialAdapter.validateConfig({ host: 'geo.iproyal.com', port: 12321, type: 'HTTPS_PROXY' }).ok, true);
      assert.equal(residentialAdapter.validateConfig({ host: 'x.com', port: 1080, type: 'FTP_PROXY' }).ok, false);
      assert.equal(residentialAdapter.normalizeProviderId('', 'us.starvpn.com'), 'starvpn');
      assert.equal(residentialAdapter.normalizeProviderId('', 'core-residential.evomi.com'), 'evomi');
      assert.equal(residentialAdapter.normalizeProviderId('', 'geo.iproyal.com'), 'iproyal');
      assert.equal(residentialAdapter.normalizeProviderId('', 'us.decodo.com'), 'decodo');
      assert.equal(residentialAdapter.normalizeProviderId('starvpn', '127.0.0.1'), 'starvpn');
    });

    await run('2_SOCKS5_AUTH_SUCCESS_TUNNEL_AND_FAIL_CLOSED_ON_BAD_PASSWORD', async () => {
      const cfg = { host: '127.0.0.1', port: socks5.port, type: 'SOCKS5_PROXY', username: 'star_user' };

      // Wrong password must fail-closed AUTH_FAILED
      const bad = await residentialAdapter.connectViaProxy(cfg, 'wrong_pass', { host: 'mock-target.local', port: origin.port }, 4000);
      assert.equal(bad.status, 'AUTH_FAILED');
      assert.equal(bad.detail, 'SOCKS5_AUTH_FAILED');
      assert.equal(socks5.stats.authFail, 1);

      // IPv6 literal must fail-closed
      const v6 = await residentialAdapter.connectViaProxy(cfg, 'star_pass_99', { host: '2606:4700:4700::1111', port: 443 }, 4000);
      assert.equal(v6.status, 'PROXY_UNREACHABLE');
      assert.equal(v6.detail, 'IPV6_LITERAL_BLOCKED');

      // Valid password connects via remote domain name (ATYP=0x03) and exchanges live HTTP data
      const ok = await residentialAdapter.connectViaProxy(cfg, 'star_pass_99', { host: 'mock-target.local', port: origin.port }, 4000);
      assert.equal(ok.status, 'PROXY_READY');
      assert.ok(ok.socket);
      const body = await new Promise((resolve, reject) => {
        let out = '';
        ok.socket.on('data', d => out += d.toString());
        ok.socket.on('end', () => resolve(out));
        ok.socket.on('error', reject);
        ok.socket.write('GET /socks5-ping HTTP/1.1\r\nHost: mock-target.local\r\nConnection: close\r\n\r\n');
      });
      assert.ok(body.includes('ORIGIN_OK:GET:/socks5-ping'), 'Expected tunneled HTTP response via SOCKS5');

      // Probe via SOCKS5 returns EGRESS_VERIFIED when observe returns non-direct IP
      const pr = await residentialAdapter.probe(cfg, {
        password: 'star_pass_99',
        target: { host: 'mock-target.local', port: origin.port },
        observe: async (sock) => { sock.destroy(); return '198.51.100.77'; },
        directIp: '203.0.113.5',
        verifyProtectionAndProvenance: false
      });
      assert.equal(pr.status, 'EGRESS_VERIFIED');
      assert.equal(pr.sendAllowed, true);
      assert.equal(pr.observedIp, '198.51.100.77');
    });

    await run('3_RELAY_MULTIPROVIDER_PROFILES_SWITCH_AND_LIVE_SOCKS5_HTTP_CONNECT_FORWARDING', async () => {
      const compDir = path.join(tmpDir, 'relay_mp');
      fs.mkdirSync(compDir, { recursive: true });
      const cfgPath = path.join(compDir, 'egress_pool_config.json');
      fs.writeFileSync(cfgPath, JSON.stringify({
        version: '1.0.3',
        nodes: [],
        physicalGate: { enabled: false },
        residentialProxySelected: false
      }, null, 2));

      const freeControlPort = await getFreePort();
      const freeProxyPort = await getFreePort();
      const svc = new PrivacyRelayService({
        controlPort: freeControlPort,
        proxyPort: freeProxyPort,
        configFile: cfgPath,
        disableAutoMigration: true,
        skipStartupResidentialProbe: true,
        skipWatchdog: true
      });
      await svc.start();
      const cPort = freeControlPort;
      const pPort = freeProxyPort;
      const authHdr = { Authorization: `Bearer ${svc.controlToken}`, 'Content-Type': 'application/json' };

      try {
        // 1. Save Decodo HTTP profile
        const rDec = await httpJson(cPort, 'POST', '/residential-proxy/configure', authHdr, {
          provider: 'decodo',
          selected: true,
          runProbe: false,
          config: { host: 'us.decodo.com', port: 10001, type: 'HTTP_PROXY', username: 'dec_user' },
          password: 'ENV:TEST_DECODO_PASS'
        });
        assert.equal(rDec.status, 200);
        assert.equal(rDec.json.activeResidentialProvider, 'decodo');

        // 2. Save StarVPN SOCKS5 profile (must NOT wipe Decodo profile!)
        const rStar = await httpJson(cPort, 'POST', '/residential-proxy/configure', authHdr, {
          provider: 'starvpn',
          selected: true,
          runProbe: false,
          config: { host: '127.0.0.1', port: socks5.port, type: 'SOCKS5_PROXY', username: 'star_user' },
          password: 'ENV:TEST_STARVPN_PASS'
        });
        assert.equal(rStar.status, 200);
        assert.equal(rStar.json.activeResidentialProvider, 'starvpn');
        assert.equal(rStar.json.residentialProfiles.decodo.configured, true);
        assert.equal(rStar.json.residentialProfiles.decodo.host, 'us.decodo.com');
        assert.equal(rStar.json.residentialProfiles.starvpn.configured, true);
        assert.equal(rStar.json.residentialProfiles.starvpn.type, 'SOCKS5_PROXY');

        // Verify zero plaintext password leaks in egress_pool_config.json
        const savedPoolRaw = fs.readFileSync(cfgPath, 'utf8');
        assert.equal(savedPoolRaw.includes('TEST_DECODO_PASS'), false, 'egress_pool_config must never contain credential refs');
        assert.equal(savedPoolRaw.includes('TEST_STARVPN_PASS'), false, 'egress_pool_config must never contain credential refs');

        // 3. Switch back to Decodo in 1 click -> restores Decodo config & credentials cleanly
        const rSw1 = await httpJson(cPort, 'POST', '/residential-proxy/switch-provider', authHdr, {
          provider: 'decodo',
          runProbe: false
        });
        assert.equal(rSw1.status, 200);
        assert.equal(rSw1.json.activeResidentialProvider, 'decodo');
        assert.equal(rSw1.json.status.residentialEndpoint.host, 'us.decodo.com');
        assert.equal(rSw1.json.status.residentialEndpoint.type, 'HTTP_PROXY');

        // 4. Switch to unconfigured iproyal -> 400 PROVIDER_NOT_CONFIGURED
        const rUn = await httpJson(cPort, 'POST', '/residential-proxy/switch-provider', authHdr, {
          provider: 'iproyal',
          runProbe: false
        });
        assert.equal(rUn.status, 400);
        assert.equal(rUn.json.reason, 'PROVIDER_NOT_CONFIGURED');

        // 5. Switch back to StarVPN SOCKS5 with real password env var, mark verified, and test live HTTP + CONNECT forwarding through local 18988 proxy!
        process.env.TEST_STARVPN_PASS = 'star_pass_99';
        const rSw2 = await httpJson(cPort, 'POST', '/residential-proxy/switch-provider', authHdr, {
          provider: 'starvpn',
          runProbe: false
        });
        assert.equal(rSw2.status, 200);
        assert.equal(rSw2.json.activeResidentialProvider, 'starvpn');
        svc.residentialProxyState = residentialAdapter.status('EGRESS_VERIFIED', 'OK', '198.51.100.88', { activePort: socks5.port });
        svc.relayReady = true;

        // 5a. Plain HTTP request via local proxy -> SOCKS5 -> mock origin
        const httpResp = await new Promise((resolve, reject) => {
          const req = http.request({
            host: '127.0.0.1',
            port: pPort,
            method: 'GET',
            path: `http://mock-target.local:${origin.port}/via-relay-http`,
            headers: { Host: `mock-target.local:${origin.port}` }
          }, (res) => {
            let d = '';
            res.on('data', c => d += c);
            res.on('end', () => resolve({ status: res.statusCode, body: d }));
          });
          req.on('error', reject);
          req.end();
        });
        assert.equal(httpResp.status, 200);
        assert.equal(httpResp.body, 'ORIGIN_OK:GET:/via-relay-http');

        // 5b. HTTP CONNECT tunnel via local proxy -> SOCKS5 -> mock origin
        const connBody = await new Promise((resolve, reject) => {
          const s = net.connect(pPort, '127.0.0.1', () => {
            s.write(`CONNECT mock-target.local:${origin.port} HTTP/1.1\r\nHost: mock-target.local:${origin.port}\r\n\r\n`);
          });
          let headDone = false;
          let buf = '';
          s.on('data', (chunk) => {
            buf += chunk.toString();
            if (!headDone && buf.includes('\r\n\r\n')) {
              headDone = true;
              assert.ok(buf.startsWith('HTTP/1.1 200'), `Expected 200 Connection Established, got: ${buf}`);
              buf = '';
              s.write(`GET /via-relay-connect HTTP/1.1\r\nHost: mock-target.local:${origin.port}\r\nConnection: close\r\n\r\n`);
            }
          });
          s.on('end', () => resolve(buf));
          s.on('error', reject);
        });
        assert.ok(connBody.includes('ORIGIN_OK:GET:/via-relay-connect'), 'CONNECT tunnel over SOCKS5 must deliver response');

        // 5c. Verify getStatus() reflects STARVPN route classification & provider metadata
        const stResp = await httpJson(cPort, 'GET', '/status', authHdr);
        assert.equal(stResp.status, 200);
        assert.equal(stResp.json.activeResidentialProvider, 'starvpn');
        assert.equal(stResp.json.egressIpMonitor.activeRoute.route, 'STARVPN_INDEPENDENT');
        assert.equal(stResp.json.residentialEndpoint.type, 'SOCKS5_PROXY');
      } finally {
        delete process.env.TEST_STARVPN_PASS;
        await svc.stop();
      }
    });

    await run('4_EXTENSION_UI_AND_GATEWAY_MULTIPROVIDER_STATIC_WIRING', async () => {
      const root = path.resolve(__dirname, '..');
      const popupHtml = fs.readFileSync(path.join(root, 'extension', 'popup.html'), 'utf8');
      const popupJs = fs.readFileSync(path.join(root, 'extension', 'popup.js'), 'utf8');
      const pgJs = fs.readFileSync(path.join(root, 'extension', 'modules', 'privacy-gateway.js'), 'utf8');
      const bgJs = fs.readFileSync(path.join(root, 'extension', 'background.js'), 'utf8');

      for (const id of ['res-provider-quick-select', 'res-provider-switch-btn', 'res-cfg-provider', 'res-cfg-protocol', 'non-decodo-provider-card']) {
        assert.ok(popupHtml.includes(`id="${id}"`), `popup.html missing #${id}`);
      }
      for (const p of ['decodo', 'starvpn', 'evomi', 'iproyal', 'custom']) {
        assert.ok(popupHtml.includes(`value="${p}"`), `popup.html missing provider option ${p}`);
      }
      assert.ok(popupHtml.includes('value="SOCKS5_PROXY"'), 'popup.html missing SOCKS5_PROXY option');
      assert.ok(popupJs.includes('SWITCH_RESIDENTIAL_PROVIDER'), 'popup.js missing SWITCH_RESIDENTIAL_PROVIDER');
      assert.ok(pgJs.includes("'/residential-proxy/switch-provider'"), 'privacy-gateway.js missing switch-provider endpoint');
      assert.ok(pgJs.includes('SOCKS5_PROXY'), 'privacy-gateway.js missing SOCKS5_PROXY pass-through');
      assert.ok(bgJs.includes("case 'SWITCH_RESIDENTIAL_PROVIDER'"), 'background.js missing SWITCH_RESIDENTIAL_PROVIDER handler');
    });

    await run('5_RC48_HTTP_402_QUOTA_CLASSIFICATION_AND_NETWORK_RECOVERY_UI_SYNC', async () => {
      // 5a. Real loopback HTTP proxy returning HTTP 402 Payment Required (e.g., Evomi trial/quota exhaustion)
      const srv402 = net.createServer((sock) => {
        sock.once('data', () => {
          sock.end('HTTP/1.1 402 Payment Required\r\nX-Error-Message: Trial bandwidth exhausted\r\nContent-Length: 0\r\n\r\n');
        });
      });
      await new Promise((r) => srv402.listen(0, '127.0.0.1', r));
      const port402 = srv402.address().port;
      try {
        const res402 = await residentialAdapter.connectViaProxy(
          { host: '127.0.0.1', port: port402, type: 'HTTP_PROXY', username: 'evomi_user' },
          'evomi_pass',
          { host: 'cloudflare.com', port: 443 },
          5000
        );
        assert.equal(res402.status, 'AUTH_FAILED', 'HTTP 402 must map to AUTH_FAILED (not PROXY_UNREACHABLE)');
        assert.equal(res402.detail, 'HTTP_402');
        assert.ok(String(res402.upstreamError || '').includes('Trial bandwidth exhausted'));

        // Verify PrivacyRelayService.getStatus() classifies HTTP_402 as TRAFFIC_EXHAUSTED + BLOCKED_HTTP_402
        const compDir402 = path.join(tmpDir, 'relay_402');
        fs.mkdirSync(compDir402, { recursive: true });
        const cfgPath402 = path.join(compDir402, 'egress_pool_config.json');
        fs.writeFileSync(cfgPath402, JSON.stringify({
          version: '1.0.3',
          nodes: [],
          physicalGate: { enabled: false },
          residentialProxySelected: true,
          activeResidentialProvider: 'evomi',
          residentialProxyConfig: { id: 'residential-provider-evomi', provider: 'evomi', host: '127.0.0.1', port: port402, type: 'HTTP_PROXY', username: 'evomi_user' }
        }, null, 2));
        const svc402 = new PrivacyRelayService({
          controlPort: await getFreePort(),
          proxyPort: await getFreePort(),
          configFile: cfgPath402,
          disableAutoMigration: true,
          skipStartupResidentialProbe: true,
          skipWatchdog: true
        });
        svc402.residentialProxyState = {
          status: 'AUTH_FAILED',
          detail: 'HTTP_402',
          upstreamError: 'Trial bandwidth exhausted',
          sendAllowed: false,
          checkedAt: new Date().toISOString()
        };
        const st402 = svc402.getStatus();
        assert.equal(st402.http407Classification, 'TRAFFIC_EXHAUSTED');
        assert.equal(st402.egressIpMonitor.decodoResidential.status, 'BLOCKED_HTTP_402');
        assert.ok(st402.residentialStatusLabel.includes('HTTP_402'));
      } finally {
        await new Promise((r) => srv402.close(r));
      }

      // 5b. Verify RC48 network-recovery HUD sync & single-target tunnel guard in background.js & popup.js
      const root = path.resolve(__dirname, '..');
      const bgJs = fs.readFileSync(path.join(root, 'extension', 'background.js'), 'utf8');
      const popupJs = fs.readFileSync(path.join(root, 'extension', 'popup.js'), 'utf8');
      assert.ok(bgJs.includes('isNetworkDegraded: Boolean(campaignState.isNetworkDegraded)'), 'background.js must include isNetworkDegraded in UPDATE_STATS/GET_STATE');
      assert.ok(bgJs.includes('treating as single-target site error (no campaign-wide recovery freeze)'), 'background.js must verify local relay health before freezing on ERR_TUNNEL_CONNECTION_FAILED');
      assert.ok(bgJs.includes('wasDegradedAtSettlement'), 'background.js settlement cleanup must broadcast NETWORK_RECOVERY_COMPLETED when clearing degraded state');
      assert.ok(popupJs.includes("typeof data.isNetworkDegraded === 'boolean'"), 'popup.js updateRealTimeStatus must reconcile window.isNetworkRecovery from authoritative background state');
      assert.ok(popupJs.includes("decStatus === 'BLOCKED_HTTP_402'"), 'popup.js must render HTTP_402 quota exhaustion clearly');
    });

    console.log(`ALL ${pass} RC47/RC48 MULTIPROVIDER + SOCKS5 + RECOVERY TESTS PASSED`);
  } finally {
    await socks5.close();
    await origin.close();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
  }
})().catch((err) => {
  console.error('RC47 MULTIPROVIDER SOCKS5 TEST FAILED:', err);
  process.exit(1);
});
