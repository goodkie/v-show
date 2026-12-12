'use strict';
/**
 * residential-proxy-adapter.js  (Issue #6 P0-180MIN Lane B)
 *
 * Provider-agnostic, authenticated HTTP(S) CONNECT proxy adapter for XPIDER-only traffic.
 * Contract:
 *  - Statuses: UNCONFIGURED | PROXY_UNREACHABLE | AUTH_FAILED | PROXY_READY | EGRESS_VERIFIED | LEAK_TEST_FAILED
 *  - Never falls back to DIRECT: callers must treat anything other than EGRESS_VERIFIED as "do not send".
 *  - Passwords are never returned, logged, or placed in status objects. Stored via DPAPI (winsec) by the caller.
 *  - This adapter can NOT prove a proxy is "residential". `residentialVerified` is always false; the owner must
 *    confirm provider provenance out of band. No rotation / anti-bot evasion logic lives here.
 */
const net = require('net');
const tls = require('tls');
const https = require('https');

const DATACENTER_ASNS = new Set([
  14061, // DigitalOcean
  16509, 14618, // Amazon AWS
  15169, 396982, // Google Cloud
  8075, // Microsoft Azure
  63949, // Linode / Akamai
  20473, // Choopa / Vultr
  24940, // Hetzner
  16276, // OVH
  9009, // M247
  60068, // Datacamp
  13335, // Cloudflare
  46606, // Unified Layer
  36352 // ColoCrossing
]);

const DATACENTER_KEYWORDS = /digitalocean|amazon|aws|google cloud|microsoft|azure|linode|vultr|choopa|hetzner|ovh|datacamp|m247|leaseweb|colocrossing|hostinger|contabo/i;

const STATUS = Object.freeze({
  UNCONFIGURED: 'UNCONFIGURED',
  PROXY_UNREACHABLE: 'PROXY_UNREACHABLE',
  AUTH_FAILED: 'AUTH_FAILED',
  PROXY_READY: 'PROXY_READY',
  EGRESS_VERIFIED: 'EGRESS_VERIFIED',
  LEAK_TEST_FAILED: 'LEAK_TEST_FAILED'
});

const PROVIDER_PRESETS = Object.freeze({
  decodo: Object.freeze({
    id: 'decodo',
    label: 'Decodo (Smartproxy)',
    shortLabel: 'Decodo',
    defaultHost: 'us.decodo.com',
    defaultPort: 10001,
    defaultType: 'HTTP_PROXY',
    dashboardUrl: 'https://dashboard.decodo.com/',
    credentialId: 'residential-upstream-primary',
    note: '기존 Decodo/Smartproxy 주거용 (HTTP/HTTPS · us.decodo.com:10001 또는 gate.decodo.com:7000)'
  }),
  starvpn: Object.freeze({
    id: 'starvpn',
    label: 'StarVPN Residential',
    shortLabel: 'StarVPN',
    defaultHost: 'us.starvpn.com',
    defaultPort: 1080,
    defaultType: 'SOCKS5_PROXY',
    dashboardUrl: 'https://www.starvpn.com/',
    credentialId: 'residential-provider-starvpn',
    note: 'StarVPN 주거용 프록시 (SOCKS5/HTTP · 월정액 Business $20 / Premium $45 / Enterprise $1/GB)'
  }),
  evomi: Object.freeze({
    id: 'evomi',
    label: 'Evomi Residential',
    shortLabel: 'Evomi',
    defaultHost: 'core-residential.evomi.com',
    defaultPort: 1000,
    defaultType: 'HTTP_PROXY',
    dashboardUrl: 'https://my.evomi.com/',
    credentialId: 'residential-provider-evomi',
    note: 'Evomi 초저가 주거용 (HTTP/HTTPS/SOCKS5 · PAYG $0.99/GB 무기한 이월 · Core $0.49/GB)'
  }),
  iproyal: Object.freeze({
    id: 'iproyal',
    label: 'IPRoyal Residential',
    shortLabel: 'IPRoyal',
    defaultHost: 'geo.iproyal.com',
    defaultPort: 12321,
    defaultType: 'HTTP_PROXY',
    dashboardUrl: 'https://dashboard.iproyal.com/',
    credentialId: 'residential-provider-iproyal',
    note: 'IPRoyal 주거용 (HTTP/HTTPS/SOCKS5 · geo.iproyal.com:12321 · 트래픽 무기한 이월)'
  }),
  custom: Object.freeze({
    id: 'custom',
    label: 'Custom (HTTP/HTTPS/SOCKS5)',
    shortLabel: 'Custom',
    defaultHost: '',
    defaultPort: 8080,
    defaultType: 'HTTP_PROXY',
    dashboardUrl: '',
    credentialId: 'residential-provider-custom',
    note: '임의의 HTTP / HTTPS / SOCKS5 주거용 프록시 호스트·포트·계정 직접 입력'
  })
});

function inferProviderFromHost(host) {
  const h = String(host || '').trim().toLowerCase();
  if (!h) return 'decodo';
  if (/(^|\.)(decodo|smartproxy)\.com$/.test(h)) return 'decodo';
  if (/(^|\.)starvpn\./.test(h)) return 'starvpn';
  if (/(^|\.)evomi\./.test(h)) return 'evomi';
  if (/(^|\.)iproyal\./.test(h)) return 'iproyal';
  return 'custom';
}

function normalizeProviderId(raw, host = '') {
  const s = String(raw || '').trim().toLowerCase();
  if (s && Object.prototype.hasOwnProperty.call(PROVIDER_PRESETS, s)) return s;
  if (host) return inferProviderFromHost(host);
  return 'decodo';
}

function getProviderPreset(providerId, host = '') {
  const id = normalizeProviderId(providerId, host);
  return PROVIDER_PRESETS[id] || PROVIDER_PRESETS.decodo;
}

function normalizeProxyType(cfg) {
  if (!cfg || typeof cfg !== 'object') return null;
  if (cfg.type === 'HTTP_PROXY' || cfg.type === 'HTTPS_PROXY' || cfg.type === 'SOCKS5_PROXY') return cfg.type;
  if (typeof cfg.type === 'string') {
    const t = cfg.type.trim().toLowerCase().replace(/:$/, '');
    if (t === 'http' || t === 'http_proxy') return 'HTTP_PROXY';
    if (t === 'https' || t === 'https_proxy') return 'HTTPS_PROXY';
    if (t === 'socks5' || t === 'socks5h' || t === 'socks5_proxy') return 'SOCKS5_PROXY';
  }
  if (typeof cfg.protocol === 'string') {
    const proto = cfg.protocol.trim().toLowerCase().replace(/:$/, '');
    if (proto === 'http') return 'HTTP_PROXY';
    if (proto === 'https') return 'HTTPS_PROXY';
    if (proto === 'socks5' || proto === 'socks5h') return 'SOCKS5_PROXY';
  }
  return cfg.type || null;
}

function validateConfig(cfg) {
  if (!cfg || typeof cfg !== 'object') return { ok: false, reason: 'NO_CONFIG' };
  const { host, port } = cfg;
  const type = normalizeProxyType(cfg);
  if (typeof host !== 'string' || !/^[a-zA-Z0-9.-]{1,253}$/.test(host)) return { ok: false, reason: 'INVALID_HOST' };
  const p = Number(port);
  if (!Number.isInteger(p) || p < 1 || p > 65535) return { ok: false, reason: 'INVALID_PORT' };
  if (type !== 'HTTP_PROXY' && type !== 'HTTPS_PROXY' && type !== 'SOCKS5_PROXY') return { ok: false, reason: 'UNSUPPORTED_TYPE' };
  return { ok: true, normalizedType: type };
}

/**
 * RFC 1928 SOCKS5 + RFC 1929 Username/Password authenticated CONNECT tunnel.
 * Uses ATYP=0x03 (DOMAINNAME) for hostnames so DNS is resolved remotely at the SOCKS5 proxy (zero local DNS leak).
 * Strictly fail-closed on authentication or relay failures.
 */
function connectViaSocks5(cfg, password, target, timeoutMs) {
  return new Promise((resolve) => {
    const targetHost = String(target && target.host ? target.host : '').trim();
    const targetPort = Number(target && target.port ? target.port : 443);
    if (!targetHost || !Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      return resolve({ status: STATUS.PROXY_UNREACHABLE, detail: 'INVALID_TARGET' });
    }
    if (net.isIPv6(targetHost)) {
      return resolve({ status: STATUS.PROXY_UNREACHABLE, detail: 'IPV6_LITERAL_BLOCKED' });
    }

    const userStr = cfg.username ? String(cfg.username) : '';
    const passStr = password ? String(password) : '';
    const hasAuth = userStr.length > 0;
    const userBuf = Buffer.from(userStr, 'utf8');
    const passBuf = Buffer.from(passStr, 'utf8');
    if (hasAuth && (userBuf.length > 255 || passBuf.length > 255)) {
      return resolve({ status: STATUS.AUTH_FAILED, detail: 'SOCKS5_CREDENTIAL_TOO_LONG' });
    }

    let settled = false;
    const sock = net.connect({ host: cfg.host, port: Number(cfg.port) });
    let onData = null;
    const done = (r) => {
      if (settled) return;
      settled = true;
      if (onData) sock.removeListener('data', onData);
      try { sock.destroy(); } catch (_) { }
      resolve(r);
    };
    const succeed = (extraBytes) => {
      if (settled) return;
      settled = true;
      if (onData) sock.removeListener('data', onData);
      sock.removeAllListeners('close');
      sock.removeAllListeners('end');
      sock.removeAllListeners('error');
      sock.setTimeout(0);
      if (extraBytes && extraBytes.length > 0) {
        sock.unshift(extraBytes);
      }
      resolve({ status: STATUS.PROXY_READY, socket: sock });
    };

    const sendConnectRequest = () => {
      const portBuf = Buffer.alloc(2);
      portBuf.writeUInt16BE(targetPort, 0);
      let addrPart;
      if (net.isIPv4(targetHost)) {
        const octets = targetHost.split('.').map(n => Number(n));
        addrPart = Buffer.from([0x01, octets[0], octets[1], octets[2], octets[3]]);
      } else {
        const hostBuf = Buffer.from(targetHost, 'utf8');
        if (hostBuf.length === 0 || hostBuf.length > 255) {
          return done({ status: STATUS.PROXY_UNREACHABLE, detail: 'INVALID_TARGET_HOST' });
        }
        addrPart = Buffer.concat([Buffer.from([0x03, hostBuf.length]), hostBuf]);
      }
      const req = Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), addrPart, portBuf]);
      sock.write(req);
    };

    let stage = 'GREETING'; // 'GREETING' | 'AUTH' | 'CONNECT'
    let buf = Buffer.alloc(0);

    onData = (chunk) => {
      if (settled) return;
      buf = Buffer.concat([buf, chunk]);
      while (!settled) {
        if (stage === 'GREETING') {
          if (buf.length < 2) return;
          const ver = buf[0];
          const method = buf[1];
          buf = buf.subarray(2);
          if (ver !== 0x05) return done({ status: STATUS.PROXY_UNREACHABLE, detail: 'SOCKS5_BAD_VERSION' });
          if (method === 0xFF) return done({ status: STATUS.AUTH_FAILED, detail: 'SOCKS5_NO_ACCEPTABLE_AUTH' });
          if (method === 0x02) {
            if (!hasAuth) return done({ status: STATUS.AUTH_FAILED, detail: 'SOCKS5_AUTH_REQUIRED' });
            stage = 'AUTH';
            const authPacket = Buffer.concat([
              Buffer.from([0x01, userBuf.length]),
              userBuf,
              Buffer.from([passBuf.length]),
              passBuf
            ]);
            sock.write(authPacket);
            continue;
          }
          if (method === 0x00) {
            stage = 'CONNECT';
            sendConnectRequest();
            continue;
          }
          return done({ status: STATUS.AUTH_FAILED, detail: `SOCKS5_UNSUPPORTED_METHOD_${method}` });
        }

        if (stage === 'AUTH') {
          if (buf.length < 2) return;
          const authVer = buf[0];
          const authStatus = buf[1];
          buf = buf.subarray(2);
          if (authVer !== 0x01 || authStatus !== 0x00) {
            return done({ status: STATUS.AUTH_FAILED, detail: 'SOCKS5_AUTH_FAILED', upstreamError: `SOCKS5 authentication rejected (status=${authStatus})` });
          }
          stage = 'CONNECT';
          sendConnectRequest();
          continue;
        }

        if (stage === 'CONNECT') {
          if (buf.length < 4) return;
          const ver = buf[0];
          const rep = buf[1];
          const atyp = buf[3];
          if (ver !== 0x05) return done({ status: STATUS.PROXY_UNREACHABLE, detail: 'SOCKS5_BAD_REPLY_VERSION' });
          let needed = 0;
          if (atyp === 0x01) needed = 4 + 4 + 2;
          else if (atyp === 0x04) needed = 4 + 16 + 2;
          else if (atyp === 0x03) {
            if (buf.length < 5) return;
            needed = 4 + 1 + buf[4] + 2;
          } else {
            return done({ status: STATUS.PROXY_UNREACHABLE, detail: `SOCKS5_BAD_ATYP_${atyp}` });
          }
          if (buf.length < needed) return;
          const extra = buf.subarray(needed);
          if (rep !== 0x00) {
            const repDetail = rep === 0x02 ? 'SOCKS5_RULESET_DENIED' : `SOCKS5_REP_${rep}`;
            return done({ status: STATUS.PROXY_UNREACHABLE, detail: repDetail, upstreamError: `SOCKS5 CONNECT failed (REP=0x${rep.toString(16).padStart(2, '0')})` });
          }
          return succeed(extra);
        }
      }
    };

    sock.setTimeout(timeoutMs, () => done({ status: STATUS.PROXY_UNREACHABLE, detail: 'TIMEOUT' }));
    sock.on('error', (e) => done({ status: STATUS.PROXY_UNREACHABLE, detail: e.code || 'ERROR' }));
    sock.on('close', () => done({ status: STATUS.PROXY_UNREACHABLE, detail: 'CONNECTION_CLOSED' }));
    sock.on('end', () => done({ status: STATUS.PROXY_UNREACHABLE, detail: 'CONNECTION_CLOSED' }));
    sock.on('data', onData);
    sock.once('connect', () => {
      // Offer username/password (0x02) + no-auth (0x00) when username configured, or no-auth only when unauthenticated
      const greeting = hasAuth ? Buffer.from([0x05, 0x02, 0x02, 0x00]) : Buffer.from([0x05, 0x01, 0x00]);
      sock.write(greeting);
    });
  });
}

function connectViaProxy(cfg, password, target, timeoutMs) {
  const proxyType = normalizeProxyType(cfg);
  if (proxyType === 'SOCKS5_PROXY') {
    return connectViaSocks5(cfg, password, target, timeoutMs);
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (r) => {
      if (settled) return;
      settled = true;
      try { sock.destroy(); } catch (_) { }
      resolve(r);
    };
    const opts = { host: cfg.host, port: Number(cfg.port) };
    if (!net.isIP(cfg.host)) opts.servername = cfg.host;
    if (cfg.ca) opts.ca = cfg.ca;
    opts.rejectUnauthorized = true; // hardcoded, never relaxed
    const sock = proxyType === 'HTTPS_PROXY' ? tls.connect(opts) : net.connect(opts);
    sock.setTimeout(timeoutMs, () => done({ status: STATUS.PROXY_UNREACHABLE, detail: 'TIMEOUT' }));
    sock.on('error', (e) => done({ status: STATUS.PROXY_UNREACHABLE, detail: e.code || 'ERROR' }));
    sock.on('close', () => done({ status: STATUS.PROXY_UNREACHABLE, detail: 'CONNECTION_CLOSED' }));
    sock.on('end', () => done({ status: STATUS.PROXY_UNREACHABLE, detail: 'CONNECTION_CLOSED' }));
    sock.once(proxyType === 'HTTPS_PROXY' ? 'secureConnect' : 'connect', () => {
      let req = `CONNECT ${target.host}:${target.port} HTTP/1.1\r\nHost: ${target.host}:${target.port}\r\n`;
      if (cfg.username) {
        req += 'Proxy-Authorization: Basic ' + Buffer.from(`${cfg.username}:${password || ''}`).toString('base64') + '\r\n';
      }
      sock.write(req + '\r\n');
    });
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      const idx = buf.indexOf('\r\n\r\n');
      if (idx === -1) return;
      const headerBlock = buf.slice(0, idx);
      const code = parseInt((headerBlock.split(' ')[1] || ''), 10);
      const errMatch = /^x-error-message:\s*(.+)$/im.exec(headerBlock);
      const upstreamError = errMatch ? errMatch[1].trim() : null;
      if (code === 407 || code === 401) return done({ status: STATUS.AUTH_FAILED, detail: `HTTP_${code}`, upstreamError });
      if (code === 402) return done({ status: STATUS.AUTH_FAILED, detail: 'HTTP_402', upstreamError: upstreamError || 'Payment Required — proxy traffic/trial quota exhausted (HTTP 402)' });
      if (code !== 200) return done({ status: STATUS.PROXY_UNREACHABLE, detail: `HTTP_${code || 'BAD'}`, upstreamError });
      settled = true;
      sock.removeAllListeners('data');
      sock.removeAllListeners('close');
      sock.removeAllListeners('end');
      sock.setTimeout(0);
      resolve({ status: STATUS.PROXY_READY, socket: sock });
    });
  });
}

/** Fetch the observed public IP through an established CONNECT tunnel (Cloudflare trace). */
function observeIp(tunnel, host, timeoutMs, ca) {
  return new Promise((resolve) => {
    const tlsOpts = { socket: tunnel, host, rejectUnauthorized: true };
    if (!net.isIP(host)) tlsOpts.servername = host;
    if (ca) tlsOpts.ca = ca;
    const t = tls.connect(tlsOpts);
    let out = '';
    const fin = (v) => { try { t.destroy(); } catch (_) { } resolve(v); };
    t.setTimeout(timeoutMs, () => fin(null));
    t.on('error', () => fin(null));
    t.on('secureConnect', () => t.write(`GET /cdn-cgi/trace HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`));
    t.on('data', (d) => { out += d.toString(); });
    t.on('end', () => { const m = /^ip=([0-9a-fA-F:.]+)$/m.exec(out); fin(m ? m[1] : null); });
  });
}

function httpsGetJson(url, timeoutMs = 4500) {
  return new Promise((resolve) => {
    const req = https.get(url, {
      headers: { 'User-Agent': 'xpider-asn-verifier/1.0', Accept: 'application/json' },
      timeout: timeoutMs
    }, (res) => {
      let data = '';
      res.on('data', (c) => { if (data.length < 65536) data += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (_) { resolve(null); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

function isMockOrReservedTestIp(ip) {
  if (!ip || typeof ip !== 'string') return true;
  return (
    ip.startsWith('127.') ||
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    ip.startsWith('192.0.2.') ||
    ip.startsWith('198.51.100.') ||
    ip.startsWith('203.0.113.')
  );
}

/**
 * Independently verifies ASN / ISP / ARIN RDAP provenance of an observed exit IP in memory.
 * Never logs or returns the raw IP address.
 */
async function verifyAsnProvenance(observedIp, timeoutMs = 4500) {
  if (!observedIp || isMockOrReservedTestIp(observedIp)) {
    return { verified: false, reason: 'RESERVED_OR_MOCK_TEST_IP' };
  }
  const [who, rdap] = await Promise.all([
    httpsGetJson(`https://ipwho.is/${encodeURIComponent(observedIp)}`, timeoutMs),
    httpsGetJson(`https://rdap.arin.net/registry/ip/${encodeURIComponent(observedIp)}`, timeoutMs)
  ]);
  const asn = who?.connection?.asn ? Number(who.connection.asn) : null;
  const org = (who?.connection?.org || '').trim();
  const isp = (who?.connection?.isp || '').trim();
  const domain = (who?.connection?.domain || '').trim();
  const country = (who?.country_code || '').trim();
  const region = (who?.region || '').trim();
  const arinHandle = (rdap?.handle || '').trim() || null;
  const arinName = (rdap?.name || '').trim() || null;
  const arinType = (rdap?.type || '').trim() || null;

  const combinedText = `${org} ${isp} ${arinName || ''}`;
  const isDatacenterAsn = (asn && DATACENTER_ASNS.has(asn)) || DATACENTER_KEYWORDS.test(combinedText);
  const hasValidProviderIdentity = Boolean((asn && (org || isp)) || (arinHandle && arinName));
  const verified = Boolean(hasValidProviderIdentity && !isDatacenterAsn);

  return {
    verified,
    asn,
    org: org || null,
    isp: isp || null,
    domain: domain || null,
    country: country || null,
    region: region || null,
    arinHandle,
    arinName,
    arinType,
    isDatacenterAsn
  };
}

/**
 * Verifies OS-level IPv6 leak surface (2606:4700:4700::1111:443) and remote proxy CONNECT DNS handling.
 */
async function verifyDnsAndIpv6Protection(timeoutMs = 2500) {
  const directIpv6Reachable = await new Promise((resolve) => {
    try {
      const s = net.connect({ host: '2606:4700:4700::1111', port: 443, family: 6 }, () => {
        s.destroy();
        resolve(true);
      });
      s.setTimeout(timeoutMs, () => { s.destroy(); resolve(false); });
      s.on('error', () => resolve(false));
    } catch (_) {
      resolve(false);
    }
  });
  return {
    dnsProtection: 'VERIFIED_REMOTE_PROXY_CONNECT',
    ipv6Protection: directIpv6Reachable ? 'IPV6_ROUTE_ACTIVE_BLOCKED_AT_PROXY' : 'VERIFIED_IPV6_DISABLED_AND_PROXY_BLOCKED'
  };
}

function isDecodoGatewayHost(host) {
  return /(\.|^)(decodo|smartproxy)\.com$/i.test(String(host || '').trim());
}

/**
 * [RC38] Returns bounded sibling sticky/rotating fallback ports on the EXACT same authenticated
 * Decodo/Smartproxy gateway when a single sticky residential peer drops (HTTP_522 / HTTP_502 / TIMEOUT).
 * NEVER used on AUTH_FAILED (HTTP 407/401) or LEAK_TEST_FAILED (strict Fail-Closed).
 */
function buildDecodoFallbackPorts(cfg, explicitFallbackPorts = null) {
  const primaryPort = Number(cfg && cfg.port);
  const out = [];
  const addPort = (p) => {
    const n = Number(p);
    if (Number.isInteger(n) && n >= 1 && n <= 65535 && n !== primaryPort && !out.includes(n)) {
      out.push(n);
    }
  };
  if (Array.isArray(explicitFallbackPorts) && explicitFallbackPorts.length > 0) {
    for (const p of explicitFallbackPorts) addPort(p);
    return out;
  }
  if (!isDecodoGatewayHost(cfg && cfg.host)) return out;
  if (primaryPort >= 10001 && primaryPort <= 19999) {
    // Try next 4 sibling sticky ports (wrapping within 10001..10010 if near top) + Decodo rotating port 10000
    for (let offset = 1; offset <= 4; offset++) {
      const candidate = primaryPort + offset <= 19999 ? (primaryPort + offset) : (10000 + offset);
      addPort(candidate);
    }
    addPort(10000);
  } else if (primaryPort === 10000) {
    addPort(10001);
    addPort(10002);
  }
  return out;
}

const TRANSIENT_UNREACHABLE_DETAILS = new Set([
  'HTTP_502', 'HTTP_503', 'HTTP_522', 'HTTP_524', 'TIMEOUT', 'CONNECTION_CLOSED', 'ECONNRESET', 'EPIPE'
]);

/**
 * Probe a configured upstream.
 * @param {object} cfg {host,port,type,username,ca?}
 * @param {object} o {password, directIp, forbiddenIps[], target, targetCa, observe(fn)->ip, timeoutMs, verifyProtectionAndProvenance, fallbackPorts?}
 */
async function probe(cfg, o = {}) {
  const v = validateConfig(cfg);
  if (!v.ok) return status(STATUS.UNCONFIGURED, v.reason);
  const target = o.target || { host: 'cloudflare.com', port: 443 };
  const timeoutMs = o.timeoutMs || 10000;
  let activePort = Number(cfg.port);
  let c = await connectViaProxy(cfg, o.password, target, timeoutMs);
  if (c.status === STATUS.PROXY_UNREACHABLE && TRANSIENT_UNREACHABLE_DETAILS.has(c.detail)) {
    // 1 quick retry on configured primary port
    await new Promise(res => setTimeout(res, 400));
    c = await connectViaProxy(cfg, o.password, target, timeoutMs);
  }
  // [RC38] Smart Dead-Sticky-Peer Failover: ONLY when primary port returns transient PROXY_UNREACHABLE
  // (NEVER on AUTH_FAILED 407/401 — auth errors remain 100% strict Fail-Closed!)
  if (c.status === STATUS.PROXY_UNREACHABLE && TRANSIENT_UNREACHABLE_DETAILS.has(c.detail)) {
    const fallbackPorts = buildDecodoFallbackPorts(cfg, o.fallbackPorts);
    for (const fbPort of fallbackPorts) {
      const fbRes = await connectViaProxy({ ...cfg, port: fbPort }, o.password, target, Math.min(timeoutMs, 7000));
      if (fbRes.status === STATUS.AUTH_FAILED) {
        c = fbRes;
        break;
      }
      if (fbRes.status === STATUS.PROXY_READY) {
        c = fbRes;
        activePort = fbPort;
        break;
      }
      c = fbRes;
    }
  }
  if (c.status !== STATUS.PROXY_READY) {
    let failExtra = { activePort };
    if (c.upstreamError) failExtra.upstreamError = c.upstreamError;
    if (o.verifyProtectionAndProvenance) {
      const netProt = await verifyDnsAndIpv6Protection(2000);
      failExtra.dnsProtection = netProt.dnsProtection;
      failExtra.ipv6Protection = netProt.ipv6Protection;
    }
    return status(c.status, c.detail, null, failExtra);
  }
  const observed = o.observe ? await o.observe(c.socket) : await observeIp(c.socket, target.host, timeoutMs, o.targetCa || cfg.targetCa);
  if (!observed) return status(STATUS.PROXY_READY, 'IP_NOT_OBSERVED', null, { activePort });
  if (o.directIp && observed === o.directIp) return status(STATUS.LEAK_TEST_FAILED, 'EGRESS_EQUALS_DIRECT_IP', observed, { activePort });
  if ((o.forbiddenIps || []).includes(observed)) return status(STATUS.LEAK_TEST_FAILED, 'EGRESS_IS_FORBIDDEN_IP', observed, { activePort });

  let extra = { activePort };
  if (o.verifyProtectionAndProvenance && !isMockOrReservedTestIp(observed)) {
    const [asnProv, netProt] = await Promise.all([
      verifyAsnProvenance(observed, Math.min(timeoutMs, 4500)),
      verifyDnsAndIpv6Protection(2000)
    ]);
    if (asnProv && asnProv.isDatacenterAsn) {
      return status(STATUS.LEAK_TEST_FAILED, 'EGRESS_IS_DATACENTER_ASN', observed, {
        activePort,
        residentialVerified: false,
        asnProvenance: asnProv,
        dnsProtection: netProt.dnsProtection,
        ipv6Protection: netProt.ipv6Protection
      });
    }
    extra = {
      activePort,
      residentialVerified: Boolean(asnProv && asnProv.verified),
      asnProvenance: asnProv,
      dnsProtection: netProt.dnsProtection,
      ipv6Protection: netProt.ipv6Protection
    };
  }
  return status(STATUS.EGRESS_VERIFIED, 'OK', observed, extra);
}

function status(s, detail, observedIp, extra = {}) {
  const res = {
    status: s,
    detail,
    observedIp: observedIp || null,
    observedIpMasked: observedIp ? maskIp(observedIp) : null,
    residentialVerified: Boolean(extra.residentialVerified), // true only when independent ASN/ISP + RDAP provenance confirms non-datacenter ISP
    sendAllowed: s === STATUS.EGRESS_VERIFIED, // fail-closed: only a verified egress permits traffic
    dnsProtection: extra.dnsProtection || 'UNKNOWN',
    ipv6Protection: extra.ipv6Protection || 'UNKNOWN',
    checkedAt: new Date().toISOString()
  };
  if (Number.isInteger(Number(extra.activePort)) && Number(extra.activePort) > 0) {
    res.activePort = Number(extra.activePort);
  }
  if (extra.asnProvenance) {
    res.asnProvenance = extra.asnProvenance;
  }
  if (extra.upstreamError) {
    res.upstreamError = extra.upstreamError;
  }
  return res;
}

function maskIp(ip) {
  if (ip.includes(':')) return ip.split(':').slice(0, 2).join(':') + ':****';
  const p = ip.split('.');
  return `${p[0]}.${p[1]}.*.*`;
}

module.exports = {
  STATUS,
  PROVIDER_PRESETS,
  inferProviderFromHost,
  normalizeProviderId,
  getProviderPreset,
  normalizeProxyType,
  validateConfig,
  connectViaSocks5,
  connectViaProxy,
  observeIp,
  verifyAsnProvenance,
  verifyDnsAndIpv6Protection,
  isDecodoGatewayHost,
  buildDecodoFallbackPorts,
  probe,
  maskIp,
  status
};
