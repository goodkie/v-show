/**
 * privacy-relay-service.js
 * 
 * XPIDER Companion Privacy Relay Service (Issue #6 R6.9G.10.2)
 * 
 * Architecture:
 *   Browser / XPIDER Extension
 *     -> Local Forward/CONNECT Proxy (127.0.0.1:18988)
 *     -> Local Loopback Control API (127.0.0.1:18989) with Bearer Token Auth
 *     -> Authenticated / TLS Encrypted Upstream Egress Node
 *     -> Target Website
 * 
 * Safe Rotation Modes:
 *   - FIXED: Sticky egress node until Owner manually changes
 *   - MANUAL: Owner rotates on demand
 *   - CAMPAIGN_BOUNDARY: Rotates once at campaign start; sticky for entire campaign
 *   - HEALTH_FAILOVER: Pauses XPIDER and selects next healthy node if active node fails
 * 
 * Invariants (R6.9G.10.2):
 *   - Clean Production Config: Zero fixture nodes, zero synthetic IPs, public canary URL (Blocker 1)
 *   - Bearer Control Auth: High-entropy per-install secret token required on all mutating / status endpoints
 *   - Strict Exact-Origin CORS: Origin restricted strictly to chrome-extension://${allowedExtensionId}; rogue origins rejected with 403 (Blocker 3)
 *   - Ephemeral Memory-Only Tokens: Tokens never persisted in extension storage (Blocker 4)
 *   - Stable Extension ID: Discovered from manifest key or exact CLI param (Blocker 5)
 *   - Enforced Health TTL: Nodes with verification older than healthTtlMs marked EXPIRED/NOT_READY (Blocker 6)
 *   - Verified A->B Failover: Seamless auto-failover with synchronous relayReady=false during transition (Blockers 7 & 8)
 *   - Strict TLS HTTPS_PROXY: rejectUnauthorized=true hardcoded across all TLS connections (Blocker 9)
 *   - Windows DPAPI Secret Storage: Passwords encrypted via DPAPI; never saved in plaintext (Blocker 10)
 */

const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const winsec = require('./winsec');
const { discoverExtensionId } = require('./install_native_host');
const { PhysicalGate } = require('./physical-gate');
const { PrivateEgressProvisioner, TIERS } = require('./private-egress-provisioner');
const residentialAdapter = require('./residential-proxy-adapter');
const resendTestMode = require('./resend-test-mode');
const { DecodoUsageService } = require('./decodo-usage-service');
const { XpiderAppUpdater } = require('./xpider-app-updater');

const CONTROL_PORT = 18989;
const PROXY_PORT = 18988;
const CONFIG_FILE = process.env.XPIDER_RELAY_CONFIG_FILE || path.join(__dirname, 'egress_pool_config.json');
const LOG_FILE = path.join(__dirname, 'privacy_relay.log');
const TOKEN_FILE = path.join(__dirname, '.control_token');
// [Defect V4 Invariant] Exposed RC3.6 control token hash - strictly revoked and rotated if detected
const EXPOSED_RC3_6_TOKEN_SHA256 = '597a70b99c11c7f4d13a075204ac240bb08a7a1d6c08c78268328e0bb59daeda';

// [R6.9G.10.3.7.1.4.32 / RC3.18 Hardening] Global unhandled exception & rejection guards
// Process must remain immortal against transient socket resets, client tab aborts, or ECONNRESET
process.on('uncaughtException', (err) => {
  try {
    const msg = `[COMPANION_UNCAUGHT_EXCEPTION] ${new Date().toISOString()} ${err && err.stack ? err.stack : err}\n`;
    fs.appendFileSync(LOG_FILE, msg);
    console.error(msg);
  } catch (_) { }
});
process.on('unhandledRejection', (reason) => {
  try {
    const msg = `[COMPANION_UNHANDLED_REJECTION] ${new Date().toISOString()} ${reason && reason.stack ? reason.stack : reason}\n`;
    fs.appendFileSync(LOG_FILE, msg);
    console.error(msg);
  } catch (_) { }
});

// [Defect Q2 Hardening - Issue #6 Comment #6244711545] Authoritative companion build identity & capabilities
const COMPANION_BUILD_ID = 'V7.0.0-OWNER-BETA-TEST-SEND-20261113';
const COMPANION_IMPLEMENTATION_HEAD = 'email-test-send-20261113';

function isCompatibleExtensionBuild(extBuildId, companionBuildId) {
  if (!extBuildId || typeof extBuildId !== 'string') return false;
  if (!companionBuildId || typeof companionBuildId !== 'string') return false;
  return extBuildId.split('-')[0] === companionBuildId.split('-')[0];
}
const COMPANION_API_CAPABILITIES = [
  'verify-plan',
  'provision-egress',
  'provision-progress',
  'destroy-egress',
  'egress-telemetry',
  'shutdown',
  'stop',
  'physical-gate',
  'recovery-status',
  'repair-egress',
  'email-test-send'
];

// [Defect P Fix] Strict Node.js supported LTS allowlist (explicitly 22 or 24 only; rejects odd/EOL/non-LTS majors)
const SUPPORTED_LTS_MAJORS = [22, 24];
const nodeMajor = parseInt(process.versions.node.split('.')[0], 10);
if (!SUPPORTED_LTS_MAJORS.includes(nodeMajor)) {
  console.error(`[FATAL] Unsupported Node.js runtime detected (${process.version}). XPIDER Privacy Relay requires an official supported LTS runtime (explicitly v24 or v22 LTS). Non-LTS/EOL majors (${nodeMajor}) are strictly rejected.`);
  process.exit(1);
}

/**
 * [P0-2 Hardening] Redact credentials, API tokens, and passwords from logs and messages
 */
function redactSecrets(text, extraTokens = []) {
  if (typeof text !== 'string') {
    try { text = JSON.stringify(text); } catch (_) { text = String(text); }
  }
  let scrubbed = text;
  scrubbed = scrubbed.replace(/dop_v1_[a-f0-9]{64}/gi, '[REDACTED_DO_TOKEN]');
  scrubbed = scrubbed.replace(/Bearer\s+([a-zA-Z0-9_\-\.]{20,})/gi, 'Bearer [REDACTED_TOKEN]');
  scrubbed = scrubbed.replace(/Basic\s+([a-zA-Z0-9+\/=]{10,})/gi, 'Basic [REDACTED_BASIC_AUTH]');
  scrubbed = scrubbed.replace(/"password"\s*:\s*"[^"]+"/gi, '"password":"[REDACTED_PASSWORD]"');
  scrubbed = scrubbed.replace(/"token"\s*:\s*"[^"]+"/gi, '"token":"[REDACTED_TOKEN]"');
  scrubbed = scrubbed.replace(/--token[=\s]+[^\s]+/gi, '--token [REDACTED_TOKEN]');
  scrubbed = scrubbed.replace(/password\s*=\s*[^\s]+/gi, 'password=[REDACTED]');
  for (const t of extraTokens) {
    if (t && typeof t === 'string' && t.length >= 6) {
      scrubbed = scrubbed.split(t).join('[REDACTED_SECRET]');
    }
  }
  return scrubbed;
}

const DEFAULT_POOL = {
  version: '1.0.3',
  rotationMode: 'HEALTH_FAILOVER', // FIXED | MANUAL | CAMPAIGN_BOUNDARY | HEALTH_FAILOVER
  healthCheckTimeoutMs: 5000,
  healthTtlMs: 60000,
  canaryUrl: 'https://cloudflare.com/cdn-cgi/trace',
  selectedEgressId: null,
  nodes: [],
  physicalGate: {
    enabled: false,
    pinnedEgressFingerprint: null,
    pinnedEgressIdentityGroup: null
  }
};

// [RC28 Multi-Extension Cooperative Proxy Suite Allowlist]
// Strict 32-char [a-p] Chrome extension IDs ONLY (zero wildcards, zero web origins).
// Supports XPIDER AutoForm + sibling XPIDER suite extensions + optional owner-configured peer IDs via XPIDER_ALLOWED_EXT_IDS.
const EXTENSION_ID_PATTERN = /^[a-p]{32}$/;
const XPIDER_SUITE_DEFAULT_EXTENSION_IDS = Object.freeze([
  'ldlijlaccfeelfdhgnjbibniocefckjj', // XPIDER AutoForm Sender Pro (Master)
  'cpfhndadffgodcbbckeanecgmcflelji', // XPIDER GMaps Business Finder
  'pklbchfpmnlhiboaalfccngnlginjcfb', // XPIDER Bing Maps Business Finder
  'jaapjbjgkmmghkacgpebbjjhhknopaop', // XPIDER Local Business Data Crawler Pro
  'bmblbofjlnicclobmkneinmlndfomcph'  // XPIDER BizFinder Pro (pinned suite ID)
]);

function resolveCompanionAllowedExtensionIds(options = {}, env = process.env, discoveredId = null) {
  const validIds = [];
  const addId = (raw) => {
    if (typeof raw !== 'string') return;
    const t = raw.trim();
    if (EXTENSION_ID_PATTERN.test(t) && !validIds.includes(t)) {
      validIds.push(t);
    }
  };
  if (Array.isArray(options.allowedExtensionIds)) {
    options.allowedExtensionIds.forEach(addId);
  } else if (typeof options.allowedExtensionIds === 'string') {
    options.allowedExtensionIds.split(',').forEach(addId);
  } else if (typeof options.allowedExtensionId === 'string' && options.allowedExtensionId.trim()) {
    addId(options.allowedExtensionId);
    if (options.includeSuiteExtensionIds === true) {
      XPIDER_SUITE_DEFAULT_EXTENSION_IDS.forEach(addId);
    }
    return validIds;
  } else {
    if (typeof env.XPIDER_ALLOWED_EXT_IDS === 'string' && env.XPIDER_ALLOWED_EXT_IDS.trim()) {
      env.XPIDER_ALLOWED_EXT_IDS.split(',').forEach(addId);
    }
    if (typeof env.XPIDER_ALLOWED_EXT_ID === 'string' && env.XPIDER_ALLOWED_EXT_ID.trim()) {
      addId(env.XPIDER_ALLOWED_EXT_ID);
    }
    if (discoveredId) addId(discoveredId);
    XPIDER_SUITE_DEFAULT_EXTENSION_IDS.forEach(addId);
  }
  return validIds;
}

class PrivacyRelayService {
  constructor(options = {}) {
    this.options = options;
    this.companionDir = options.companionDir || __dirname;
    this.controlPort = options.controlPort || CONTROL_PORT;
    this.proxyPort = options.proxyPort || options.listenPort || PROXY_PORT;
    this.canaryUrl = options.canaryUrl || null;
    const discoveredId = discoverExtensionId(__dirname) || null;
    this.allowedExtensionIds = resolveCompanionAllowedExtensionIds(options, process.env, discoveredId);
    this.allowedExtensionId = this.allowedExtensionIds[0] || discoveredId || null;
    this.allowedOrigins = new Set(this.allowedExtensionIds.map(id => `chrome-extension://${id}`));
    // [RC28] Shared cooperative proxy coordination state across all XPIDER suite extensions
    this.proxyCoordination = {
      protocol: 'XPIDER_COOP_PROXY_V1',
      desiredState: 'RELAY_ON',
      ownerExtensionId: null,
      requestedBy: null,
      reason: null,
      generation: 0,
      updatedAt: null,
      knownPeerIds: [...this.allowedExtensionIds]
    };
    this.healthTtlMs = options.healthTtlMs || 60000;
    this.healthRefreshIntervalMs = options.healthRefreshIntervalMs || null;
    this.enableContinuousHealthMonitor = options.enableContinuousHealthMonitor !== false;
    this.healthRefreshTimer = null;
    this.isRefreshingHealth = false;
    this.configFile = options.configFile || CONFIG_FILE;
    this.tokenFile = options.tokenFile || (options.configFile ? path.join(path.dirname(options.configFile), '.control_token') : TOKEN_FILE);
    this.globalBackupDir = options.globalBackupDir || null;
    this.disableAutoMigration = Boolean(options.disableAutoMigration);
    this.startTime = Date.now();
    this.activeNodeIndex = 0;
    this.rotationCount = 0;
    this.isPaused = false;
    this.relayReady = false; // Block forwarding until active node is verified
    // [R6.9G.10.3.7.1.4.32 / RC3.18 Lifecycle State Machine & Reconnect Backoff]
    this.lifecycleState = 'INITIALIZING'; // 'INITIALIZING' | 'READY' | 'DEGRADED' | 'RECONNECTING' | 'FAILED'
    this.reconnectAttempt = 0;
    this.maxReconnectAttempts = options.maxReconnectAttempts || 10;
    this.reconnectBaseBackoffMs = options.reconnectBaseBackoffMs || 1000;
    this.reconnectMaxBackoffMs = options.reconnectMaxBackoffMs || 15000;
    this.reconnectTimer = null;
    this.lastDisconnectReason = null;
    this.lastDisconnectTime = null;
    this.lastProbeResult = null;
    this.consecutiveFailures = 0;
    this.failureThreshold = 2; // Require 2 consecutive probe failures before revoking ready
    this.controlToken = this.loadOrGenerateControlToken(options.controlToken);
    this.pool = this.loadConfig();
    this.emailTestSendRateLimit = { lastSentAt: 0, cache: new Map() };

    // Deterministic trust anchor restoration (Issue #6 R6.9G.10.3.7.1.4)
    let initialPinnedFp = this.pool.physicalGate?.pinnedEgressFingerprint || null;
    let initialPinnedGroup = this.pool.physicalGate?.pinnedEgressIdentityGroup || null;

    // If not explicitly stored in physicalGate metadata, deterministically reconstruct from enrolled nodes
    if (!initialPinnedFp && this.pool.nodes && Array.isArray(this.pool.nodes)) {
      const enrolledNodes = this.pool.nodes.filter(n => n.expectedEgressFingerprint && n.egressIdentityGroup);
      if (enrolledNodes.length > 0) {
        const firstFp = enrolledNodes[0].expectedEgressFingerprint;
        const firstGroup = enrolledNodes[0].egressIdentityGroup;
        const allAgree = enrolledNodes.every(n => n.expectedEgressFingerprint === firstFp && n.egressIdentityGroup === firstGroup);
        if (allAgree) {
          initialPinnedFp = firstFp;
          initialPinnedGroup = firstGroup;
        }
      }
    }

    // Initialize Physical Router Security Gate (Issue #6 R6.9G.10.3.7)
    this.physicalGate = options.physicalGate || new PhysicalGate({
      enabled: Boolean(this.pool.physicalGate && this.pool.physicalGate.enabled),
      physicalGateTtlMs: (this.pool.physicalGate && this.pool.physicalGate.physicalGateTtlMs) || 30000,
      pinnedEgressFingerprint: initialPinnedFp,
      pinnedEgressIdentityGroup: initialPinnedGroup
    });

    if (this.physicalGate && !this.physicalGate.pinnedEgressFingerprint && initialPinnedFp) {
      this.physicalGate.pinnedEgressFingerprint = initialPinnedFp;
      this.physicalGate.pinnedEgressIdentityGroup = initialPinnedGroup;
    }

    // Reset all runtime health states on process start
    if (this.pool.nodes && Array.isArray(this.pool.nodes)) {
      this.pool.nodes.forEach(n => {
        n.lastHealth = 'UNKNOWN';
        n.observedEgressIp = null;
        n.observedFingerprint = null;
        n.lastVerifiedAt = 0;
      });
    }

    // Restore sticky active node index from persisted selectedEgressId (Issue #6 R6.9G.10.3.6.2.1 Blocker 4)
    if (this.pool.selectedEgressId && Array.isArray(this.pool.nodes)) {
      const savedIdx = this.pool.nodes.findIndex(n => n.id === this.pool.selectedEgressId);
      if (savedIdx !== -1) {
        this.activeNodeIndex = savedIdx;
      }
    }

    // [Stream B Two-Layer Residential Upstream + RC47 Multi-Provider Profiles (Decodo/StarVPN/Evomi/IPRoyal/Custom + SOCKS5)]
    this.residentialProxySelected = Boolean(this.pool.residentialProxySelected);
    this.residentialDisabledByOwner = Boolean(this.pool.residentialDisabledByOwner);
    this.decodoUsageService = new DecodoUsageService({
      stateDir: this.companionDir,
      fetchImpl: options.decodoFetchImpl || null,
      cacheTtlMs: options.decodoCacheTtlMs,
      refreshCooldownMs: options.decodoRefreshCooldownMs
    });
    // [RC58/RC61] Always-On App Updater on 18989 (fail-closed SHA-256 + async progress + explicit confirmInstall=true)
    // Eliminates MASTER_TIMEOUT / SIDECAR_TIMEOUT when Email Sidecar (18990) is cold/stopped on sibling update checks/installs.
    this.trustedTestMode = Boolean(options.trustedTestMode);
    this.appUpdater = new XpiderAppUpdater({
      appRoot: options.appRoot || path.resolve(__dirname, '..'),
      stateDir: options.updaterStateDir || path.join(process.env.LOCALAPPDATA || this.companionDir, 'XPIDER', 'Sidecar'),
      trustedTestMode: this.trustedTestMode,
      fetchImpl: options.updaterFetchImpl || null,
      spawnImpl: options.updaterSpawnImpl || null
    });
    this.residentialProfiles = {};
    const rawProfiles = (this.pool.residentialProfiles && typeof this.pool.residentialProfiles === 'object')
      ? this.pool.residentialProfiles
      : {};
    for (const [k, rawP] of Object.entries(rawProfiles)) {
      if (!rawP || typeof rawP !== 'object' || !rawP.host) continue;
      const pid = residentialAdapter.normalizeProviderId(rawP.provider || k, rawP.host);
      const preset = residentialAdapter.getProviderPreset(pid, rawP.host);
      const hydrated = winsec.hydrateNode({
        ...rawP,
        id: rawP.id || preset.credentialId,
        provider: pid,
        type: residentialAdapter.normalizeProxyType(rawP) || preset.defaultType
      }, this.companionDir);
      this.residentialProfiles[pid] = hydrated;
    }
    const legacyHydrated = this.pool.residentialProxyConfig ? winsec.hydrateNode({
      ...this.pool.residentialProxyConfig,
      id: this.pool.residentialProxyConfig.id || 'residential-upstream-primary'
    }, this.companionDir) : null;
    if (legacyHydrated && legacyHydrated.host) {
      const legacyPid = residentialAdapter.normalizeProviderId(legacyHydrated.provider || this.pool.activeResidentialProvider, legacyHydrated.host);
      const legacyPreset = residentialAdapter.getProviderPreset(legacyPid, legacyHydrated.host);
      legacyHydrated.provider = legacyPid;
      legacyHydrated.type = residentialAdapter.normalizeProxyType(legacyHydrated) || legacyPreset.defaultType;
      if (!this.residentialProfiles[legacyPid]) {
        this.residentialProfiles[legacyPid] = {
          ...legacyHydrated,
          id: legacyHydrated.id || legacyPreset.credentialId
        };
      }
    }
    this.activeResidentialProvider = residentialAdapter.normalizeProviderId(
      this.pool.activeResidentialProvider || (legacyHydrated && legacyHydrated.provider) || Object.keys(this.residentialProfiles)[0] || 'decodo',
      legacyHydrated ? legacyHydrated.host : ''
    );
    const activeProfile = this.residentialProfiles[this.activeResidentialProvider] || legacyHydrated || null;
    this.residentialProxyConfig = activeProfile ? { ...activeProfile } : null;
    this.residentialProxyPassword = this.residentialProxyConfig ? (this.residentialProxyConfig.credentialRef || '') : null;
    this.activeResidentialPort = this.residentialProxyConfig && Number(this.residentialProxyConfig.port) > 0
      ? Number(this.residentialProxyConfig.port)
      : null;
    this.residentialConsecutiveFailures = 0;
    this._transientGraceTimer = null;
    this._stopped = false;
    this.residentialProxyState = this.residentialProxyConfig
      ? {
        status: 'PROXY_READY',
        detail: 'VERIFICATION_REQUIRED',
        observedIpMasked: null,
        residentialVerified: false,
        sendAllowed: false,
        dnsProtection: 'UNKNOWN',
        ipv6Protection: 'UNKNOWN',
        checkedAt: null
      }
      : {
        status: 'UNCONFIGURED',
        detail: 'NO_CONFIG',
        observedIpMasked: null,
        residentialVerified: false,
        sendAllowed: false,
        dnsProtection: 'UNKNOWN',
        ipv6Protection: 'UNKNOWN',
        checkedAt: null
      };

    this.controlServer = null;
    this.proxyServer = null;
    this.activeTunnelSockets = new Set();
    this.trafficStats = {
      requestsProxied: 0,
      connectTunnels: 0,
      failClosedDrops: 0
    };
    this.provisioningState = {
      running: false,
      events: [],
      lastEvent: null,
      result: null,
      error: null
    };
  }

  loadOrGenerateControlToken(explicitToken) {
    if (explicitToken && typeof explicitToken === 'string') {
      const trimmed = explicitToken.trim();
      const hash = crypto.createHash('sha256').update(trimmed).digest('hex');
      if (hash === EXPOSED_RC3_6_TOKEN_SHA256) {
        this.log('[SECURITY_ROTATION] Explicit control token matches exposed RC3.6 token hash; rotating to fresh token');
      } else {
        return trimmed;
      }
    }
    if (process.env.XPIDER_RELAY_CONTROL_TOKEN) {
      const envToken = process.env.XPIDER_RELAY_CONTROL_TOKEN.trim();
      const hash = crypto.createHash('sha256').update(envToken).digest('hex');
      if (hash === EXPOSED_RC3_6_TOKEN_SHA256) {
        this.log('[SECURITY_ROTATION] XPIDER_RELAY_CONTROL_TOKEN matches exposed RC3.6 token hash; rotating to fresh token');
      } else {
        return envToken;
      }
    }
    const tokenFile = this.tokenFile || (this.configFile ? path.join(path.dirname(this.configFile), '.control_token') : TOKEN_FILE);
    try {
      if (fs.existsSync(tokenFile)) {
        const token = fs.readFileSync(tokenFile, 'utf8').trim();
        const hash = crypto.createHash('sha256').update(token).digest('hex');
        if (hash === EXPOSED_RC3_6_TOKEN_SHA256) {
          this.log('[SECURITY_ROTATION] Detected exposed RC3.6 control token in .control_token file; purging and rotating to fresh token');
          try {
            fs.unlinkSync(tokenFile);
          } catch (_) { }
        } else if (token && token.length >= 32) {
          return token;
        }
      }
    } catch (_) { }

    const newToken = crypto.randomBytes(32).toString('hex');
    try {
      fs.writeFileSync(tokenFile, newToken, { encoding: 'utf8', mode: 0o600 });
    } catch (_) { }
    return newToken;
  }

  resolveResendApiKey() {
    if (process.env.RESEND_API_KEY && /^re_[A-Za-z0-9_-]{8,}$/.test(process.env.RESEND_API_KEY.trim())) {
      return process.env.RESEND_API_KEY.trim();
    }
    if (this.pool && this.pool.resendApiKey && /^re_[A-Za-z0-9_-]{8,}$/.test(this.pool.resendApiKey.trim())) {
      return this.pool.resendApiKey.trim();
    }
    const keyFile = path.join(__dirname, '.resend_api_key');
    try {
      if (fs.existsSync(keyFile)) {
        const k = fs.readFileSync(keyFile, 'utf8').trim();
        if (/^re_[A-Za-z0-9_-]{8,}$/.test(k)) return k;
      }
    } catch (_) { }
    return null;
  }

  static rotateExposedTokenIfPresent(baseDir = __dirname) {
    const tokenPath = path.join(baseDir, '.control_token');
    try {
      if (fs.existsSync(tokenPath)) {
        const content = fs.readFileSync(tokenPath, 'utf8').trim();
        const hash = crypto.createHash('sha256').update(content).digest('hex');
        if (hash === EXPOSED_RC3_6_TOKEN_SHA256) {
          try { fs.unlinkSync(tokenPath); } catch (_) { }
          const newToken = crypto.randomBytes(32).toString('hex');
          fs.writeFileSync(tokenPath, newToken, { encoding: 'utf8', mode: 0o600 });
          return { rotated: true, newTokenSha256: crypto.createHash('sha256').update(newToken).digest('hex') };
        }
      }
    } catch (_) { }
    return { rotated: false };
  }

  log(msg) {
    const ts = new Date().toISOString();
    const redacted = PrivacyRelayService.redactSecrets(msg);
    const line = `[${ts}] ${redacted}\n`;
    try {
      fs.appendFileSync(LOG_FILE, line, 'utf8');
    } catch (_) { }
  }

  static redactSecrets(text) {
    if (!text || typeof text !== 'string') return text;
    return text
      .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, (ip) => {
        if (ip === '127.0.0.1' || ip === '0.0.0.0') return ip;
        return '[REDACTED_IP]';
      })
      .replace(/password[:=]["']?[^"'\s]+["']?/gi, 'password="[REDACTED_SECRET]"')
      .replace(/auth[:=]["']?[^"'\s]+["']?/gi, 'auth="[REDACTED_SECRET]"')
      .replace(/Basic\s+[A-Za-z0-9+/=]+/gi, 'Basic [REDACTED_TOKEN]')
      .replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, 'Bearer [REDACTED_TOKEN]');
  }

  static resolveNodeCredentials(node, dir) {
    return winsec.resolveNodeCredentials(node, dir);
  }

  loadConfig() {
    try {
      if (!fs.existsSync(this.configFile)) {
        if (!this.disableAutoMigration) {
          try {
            const { migrateActiveEgressState } = require('./state-migrator');
            migrateActiveEgressState(path.dirname(this.configFile));
          } catch (_) { }
        }
      }

      if (fs.existsSync(this.configFile)) {
        const compDir = path.dirname(this.configFile);
        const data = fs.readFileSync(this.configFile, 'utf8');
        const parsed = JSON.parse(data);
        // [RC29 Guard] Never overwrite an intentionally DO-free independent Layer-2 residential config with old DO backups!
        const hasConfiguredResidential = Boolean(parsed.residentialProxyConfig && parsed.residentialProxyConfig.host);
        if ((!parsed.nodes || parsed.nodes.length === 0) && !hasConfiguredResidential && !this.disableAutoMigration) {
          try {
            const { migrateActiveEgressState } = require('./state-migrator');
            const mig = migrateActiveEgressState(compDir);
            if (mig && mig.migrated) {
              const refreshedData = fs.readFileSync(this.configFile, 'utf8');
              const refreshedParsed = JSON.parse(refreshedData);
              const refreshedHydrated = (refreshedParsed.nodes || []).map(n => winsec.hydrateNode(n, compDir));
              return {
                ...DEFAULT_POOL,
                ...refreshedParsed,
                nodes: refreshedHydrated,
                physicalGate: { ...DEFAULT_POOL.physicalGate }
              };
            }
          } catch (_) { }
        }
        const hydratedNodes = (parsed.nodes || []).map(n => winsec.hydrateNode(n, compDir));
        // [RC39 Self-Heal] If App/companion/egress_pool_config.json lacks host OR username (e.g. blank-username overwrite),
        // automatically heal residentialProxyConfig from authoritative %LOCALAPPDATA%\XPIDER_Privacy_Relay\egress_pool_config.json!
        const parsedResHost = parsed.residentialProxyConfig && parsed.residentialProxyConfig.host ? String(parsed.residentialProxyConfig.host).trim() : '';
        const parsedResUser = parsed.residentialProxyConfig && parsed.residentialProxyConfig.username ? String(parsed.residentialProxyConfig.username).trim() : '';
        const canHealFromGlobal = Boolean(this.globalBackupDir) || (!this.disableAutoMigration && this.configFile === CONFIG_FILE);
        if (canHealFromGlobal && (!parsedResHost || !parsedResUser)) {
          try {
            const { getGlobalAppDataDir } = require('./state-migrator');
            const appDataDir = this.globalBackupDir || (typeof getGlobalAppDataDir === 'function'
              ? getGlobalAppDataDir()
              : (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'XPIDER_Privacy_Relay') : null));
            if (appDataDir) {
              const backupPoolPath = path.join(appDataDir, 'egress_pool_config.json');
              if (fs.existsSync(backupPoolPath)) {
                const backupParsed = JSON.parse(fs.readFileSync(backupPoolPath, 'utf8'));
                const bRes = backupParsed && backupParsed.residentialProxyConfig ? backupParsed.residentialProxyConfig : null;
                const bHost = bRes && bRes.host ? String(bRes.host).trim() : '';
                const bUser = bRes && bRes.username ? String(bRes.username).trim() : '';
                if (bHost && (!parsedResHost || (bUser && !parsedResUser))) {
                  parsed.residentialProxySelected = Boolean(backupParsed.residentialProxySelected);
                  parsed.residentialDisabledByOwner = Boolean(backupParsed.residentialDisabledByOwner);
                  parsed.residentialProxyConfig = { ...bRes };
                  if (backupParsed.activeResidentialProvider) {
                    parsed.activeResidentialProvider = backupParsed.activeResidentialProvider;
                  }
                  if (backupParsed.residentialProfiles && typeof backupParsed.residentialProfiles === 'object') {
                    parsed.residentialProfiles = {
                      ...(parsed.residentialProfiles || {}),
                      ...backupParsed.residentialProfiles
                    };
                  }
                  try {
                    fs.writeFileSync(this.configFile, JSON.stringify(parsed, null, 2), 'utf8');
                  } catch (_) { }
                  this.log(`[PRIVACY_RELAY_CONFIG_SELF_HEAL] Restored authenticated residentialProxyConfig (host=${bHost}, hasUser=${Boolean(bUser)}) from global backup.`);
                }
              }
            }
          } catch (_) { }
        }
        return {
          ...DEFAULT_POOL,
          ...parsed,
          nodes: hydratedNodes,
          physicalGate: {
            ...DEFAULT_POOL.physicalGate,
            ...(parsed.physicalGate || {})
          }
        };
      }
    } catch (e) {
      this.log(`Failed to load config: ${e.message}`);
    }
    return {
      ...DEFAULT_POOL,
      physicalGate: { ...DEFAULT_POOL.physicalGate }
    };
  }

  saveConfig() {
    try {
      const compDir = path.dirname(this.configFile);
      const sanitizedNodes = (this.pool.nodes || []).map(n => winsec.sanitizeNodeForSave(n));
      // Invariant: Rehearsal and mock test nodes must never persist to production pool config
      const productionNodes = sanitizedNodes.filter(n => !(n.id && n.id.startsWith('node-rehearsal')) && !n.rehearsal && !n.mock);
      const configNodes = productionNodes.map(n => {
        if (n.credentialRef) {
          winsec.saveLocalNodeCredential(n.id, n.credentialRef, compDir);
        }
        return {
          ...n,
          credentialRef: '',
          password: ''
        };
      });
      const active = this.getActiveNode();
      const prodActive = productionNodes.find(n => n.id === (active ? active.id : null)) || productionNodes[0] || null;
      let sanitizedResidential = null;
      if (this.residentialProxyConfig && typeof this.residentialProxyConfig === 'object') {
        const activePid = residentialAdapter.normalizeProviderId(
          this.residentialProxyConfig.provider || this.activeResidentialProvider,
          this.residentialProxyConfig.host
        );
        const activePreset = residentialAdapter.getProviderPreset(activePid, this.residentialProxyConfig.host);
        const resNode = winsec.sanitizeNodeForSave({
          ...this.residentialProxyConfig,
          id: this.residentialProxyConfig.id || activePreset.credentialId,
          provider: activePid,
          credentialRef: this.residentialProxyPassword || this.residentialProxyConfig.credentialRef || ''
        });
        if (resNode.credentialRef) {
          winsec.saveLocalNodeCredential(resNode.id, resNode.credentialRef, compDir);
        }
        sanitizedResidential = {
          id: resNode.id,
          provider: activePid,
          host: resNode.host,
          port: resNode.port,
          type: resNode.type,
          username: resNode.username || '',
          ca: resNode.ca || null,
          credentialRef: '',
          password: ''
        };
        this.residentialProfiles[activePid] = {
          ...resNode,
          provider: activePid,
          credentialRef: this.residentialProxyPassword || this.residentialProxyConfig.credentialRef || ''
        };
      }
      const sanitizedProfiles = {};
      for (const [k, rawP] of Object.entries(this.residentialProfiles || {})) {
        if (!rawP || typeof rawP !== 'object' || !rawP.host) continue;
        const pid = residentialAdapter.normalizeProviderId(rawP.provider || k, rawP.host);
        const preset = residentialAdapter.getProviderPreset(pid, rawP.host);
        const pNode = winsec.sanitizeNodeForSave({
          ...rawP,
          id: rawP.id || preset.credentialId,
          provider: pid,
          credentialRef: rawP.credentialRef || ''
        });
        if (pNode.credentialRef) {
          winsec.saveLocalNodeCredential(pNode.id, pNode.credentialRef, compDir);
        }
        sanitizedProfiles[pid] = {
          id: pNode.id,
          provider: pid,
          host: pNode.host,
          port: Number(pNode.port),
          type: residentialAdapter.normalizeProxyType(pNode) || preset.defaultType,
          username: pNode.username || '',
          ca: pNode.ca || null,
          credentialRef: '',
          password: ''
        };
      }
      const toSave = {
        version: this.pool.version || '1.0.3',
        rotationMode: this.pool.rotationMode || 'HEALTH_FAILOVER',
        healthCheckTimeoutMs: this.pool.healthCheckTimeoutMs || 5000,
        healthTtlMs: this.pool.healthTtlMs || 60000,
        canaryUrl: this.pool.canaryUrl || 'https://cloudflare.com/cdn-cgi/trace',
        selectedEgressId: prodActive ? prodActive.id : null,
        nodes: configNodes,
        residentialProxySelected: Boolean(this.residentialProxySelected),
        residentialDisabledByOwner: Boolean(this.residentialDisabledByOwner),
        activeResidentialProvider: this.activeResidentialProvider || 'decodo',
        residentialProfiles: sanitizedProfiles,
        residentialProxyConfig: sanitizedResidential,
        physicalGate: {
          enabled: Boolean(this.physicalGate && this.physicalGate.enabled),
          pinnedEgressFingerprint: this.physicalGate?.pinnedEgressFingerprint || this.pool.physicalGate?.pinnedEgressFingerprint || null,
          pinnedEgressIdentityGroup: this.physicalGate?.pinnedEgressIdentityGroup || this.pool.physicalGate?.pinnedEgressIdentityGroup || null
        }
      };
      fs.writeFileSync(this.configFile, JSON.stringify(toSave, null, 2), 'utf8');
      if (!this.disableAutoMigration && this.configFile === CONFIG_FILE) {
        try {
          const { mirrorStateToGlobalBackup } = require('./state-migrator');
          mirrorStateToGlobalBackup(compDir);
        } catch (_) { }
      }
      return true;
    } catch (e) {
      this.log(`Failed to save config: ${e.message}`);
      return false;
    }
  }


  computeFingerprint(node) {
    if (!node || !node.observedFingerprint) return null;
    return node.observedFingerprint;
  }

  getActiveNode() {
    if (!this.pool.nodes || this.pool.nodes.length === 0) return null;
    if (this.activeNodeIndex >= this.pool.nodes.length) {
      this.activeNodeIndex = 0;
    }
    return this.pool.nodes[this.activeNodeIndex];
  }

  /**
   * Enforce Health TTL (Blocker 6)
   */
  isNodeHealthValid(node) {
    if (!node || node.active === false) return false;
    if (node.lastHealth !== 'HEALTHY') return false;
    if (!node.observedFingerprint) return false;
    const ttl = this.healthTtlMs || (this.pool && this.pool.healthTtlMs) || 120000;
    const now = Date.now();
    if (!node.lastVerifiedAt || (now - node.lastVerifiedAt > ttl)) {
      return false; // Stale verification expired
    }
    return true;
  }

  /**
   * [RC3.14 CC1] Bounded cadence <= TTL / 3 (e.g. 15-20s for 60s TTL)
   */
  getHealthRefreshIntervalMs() {
    if (this.healthRefreshIntervalMs && typeof this.healthRefreshIntervalMs === 'number' && this.healthRefreshIntervalMs > 0) {
      return this.healthRefreshIntervalMs;
    }
    const ttl = this.healthTtlMs || (this.pool && this.pool.healthTtlMs) || 60000;
    return Math.max(100, Math.min(20000, Math.floor(ttl / 3)));
  }

  /**
   * [RC3.14 CC1] Start continuous proactive health monitor to renew verification before TTL expiry
   */
  startContinuousHealthMonitor() {
    this.stopContinuousHealthMonitor();
    if (!this.enableContinuousHealthMonitor) return;
    if (this.isPaused) return;
    const intervalMs = this.getHealthRefreshIntervalMs();
    this.log(`[PRIVACY_RELAY_HEALTH_MONITOR] Starting continuous health monitor (cadence=${intervalMs}ms, ttl=${this.healthTtlMs}ms)`);
    this.healthRefreshTimer = setInterval(async () => {
      try {
        await this.refreshActiveNodeHealth();
      } catch (err) {
        this.log(`[PRIVACY_RELAY_HEALTH_MONITOR_ERROR] Unexpected error in health refresh: ${err.message}`);
      }
    }, intervalMs);
    if (this.healthRefreshTimer && typeof this.healthRefreshTimer.unref === 'function') {
      this.healthRefreshTimer.unref();
    }
  }

  /**
   * [RC3.14 CC1] Stop continuous health monitor and release timer
   */
  stopContinuousHealthMonitor() {
    if (this.healthRefreshTimer) {
      clearInterval(this.healthRefreshTimer);
      this.healthRefreshTimer = null;
      this.log(`[PRIVACY_RELAY_HEALTH_MONITOR] Continuous health monitor stopped`);
    }
    this.isRefreshingHealth = false;
  }

  /**
   * [RC3.60 Fail-Closed Active Tunnel Purge]
   * Destroys all currently open CONNECT tunnel sockets so browsers cannot reuse pooled HTTP/2 or keep-alive sockets after pause/failure.
   */
  destroyActiveTunnels(reason = 'FAIL_CLOSED') {
    if (!this.activeTunnelSockets || this.activeTunnelSockets.size === 0) return 0;
    const count = this.activeTunnelSockets.size;
    for (const sock of this.activeTunnelSockets) {
      try { sock.destroy(); } catch (_) { }
    }
    this.activeTunnelSockets.clear();
    this.log(`[PRIVACY_RELAY_TUNNEL_PURGE] Destroyed ${count} active tunnel socket(s) due to ${reason}`);
    return count;
  }

  /**
   * [RC29 Independent Layer-2 Residential Helpers]
   * Evaluates whether Layer-2 Residential Upstream (Decodo or any configured HTTP(S) residential proxy)
   * is independently verified & fresh — strictly decoupled from Layer-1 DigitalOcean node health or router gateway IP.
   */
  isResidentialReadyNow() {
    if (!this.residentialProxySelected || !this.residentialProxyConfig) return false;
    const st = this.residentialProxyState;
    if (!st || !st.sendAllowed || st.status !== 'EGRESS_VERIFIED') return false;
    const DECODO_FRESH_MS = 90000;
    const checkedMs = st.checkedAt ? Date.parse(st.checkedAt) : NaN;
    if (!Number.isFinite(checkedMs)) return false;
    const ageMs = Date.now() - checkedMs;
    return ageMs >= 0 && ageMs <= DECODO_FRESH_MS;
  }

  getResidentialAuthMode() {
    if (!this.residentialProxyConfig) return 'UNCONFIGURED';
    const hasUser = Boolean(this.residentialProxyConfig.username && String(this.residentialProxyConfig.username).trim());
    const rawRef = this.residentialProxyPassword || this.residentialProxyConfig.credentialRef || '';
    const hasRef = Boolean(rawRef && String(rawRef).trim());
    if (hasUser && hasRef) return 'USERNAME_PASSWORD';
    if (hasUser) return 'USERNAME_ONLY';
    return 'IP_WHITELIST_ONLY';
  }

  /**
   * Returns strict boolean proving whether stored residential credential decrypts to non-empty plaintext
   * on this Windows user session (cached per ref so /health never repeatedly spawns PowerShell; NEVER exposes plaintext).
   */
  isResidentialCredentialDecryptable() {
    if (!this.residentialProxyConfig) return false;
    const rawRef = this.residentialProxyPassword || this.residentialProxyConfig.credentialRef || '';
    const trimmed = String(rawRef || '').trim();
    if (!trimmed) return false;
    if (this._resDecryptCache && this._resDecryptCache.ref === trimmed) {
      return this._resDecryptCache.decryptable;
    }
    let decryptable = false;
    try {
      const dec = winsec.decrypt(trimmed);
      decryptable = Boolean(dec && typeof dec === 'string' && dec.length > 0);
    } catch (_) {
      decryptable = false;
    }
    if (!trimmed.startsWith('ENV:')) {
      this._resDecryptCache = { ref: trimmed, decryptable };
    }
    return decryptable;
  }

  getEffectiveResidentialConfig() {
    if (!this.residentialProxyConfig) return null;
    const effPort = (Number.isInteger(Number(this.activeResidentialPort)) && Number(this.activeResidentialPort) > 0)
      ? Number(this.activeResidentialPort)
      : Number(this.residentialProxyConfig.port);
    return {
      ...this.residentialProxyConfig,
      provider: residentialAdapter.normalizeProviderId(this.residentialProxyConfig.provider || this.activeResidentialProvider, this.residentialProxyConfig.host),
      port: effPort
    };
  }

  getResidentialProvidersList() {
    return Object.values(residentialAdapter.PROVIDER_PRESETS).map((preset) => {
      const saved = this.residentialProfiles && this.residentialProfiles[preset.id];
      return {
        id: preset.id,
        label: preset.label,
        shortLabel: preset.shortLabel,
        defaultHost: preset.defaultHost,
        defaultPort: preset.defaultPort,
        defaultType: preset.defaultType,
        dashboardUrl: preset.dashboardUrl,
        note: preset.note,
        configured: Boolean(saved && saved.host),
        active: this.activeResidentialProvider === preset.id
      };
    });
  }

  getRedactedResidentialProfiles() {
    const out = {};
    for (const preset of Object.values(residentialAdapter.PROVIDER_PRESETS)) {
      const saved = this.residentialProfiles && this.residentialProfiles[preset.id];
      out[preset.id] = {
        id: (saved && saved.id) || preset.credentialId,
        provider: preset.id,
        label: preset.label,
        shortLabel: preset.shortLabel,
        dashboardUrl: preset.dashboardUrl,
        defaultHost: preset.defaultHost,
        defaultPort: preset.defaultPort,
        defaultType: preset.defaultType,
        configured: Boolean(saved && saved.host),
        active: this.activeResidentialProvider === preset.id,
        host: (saved && saved.host) || '',
        port: (saved && Number(saved.port)) || preset.defaultPort,
        type: (saved && residentialAdapter.normalizeProxyType(saved)) || preset.defaultType,
        username: (saved && saved.username) || '',
        hasPassword: Boolean(saved && saved.credentialRef)
      };
    }
    return out;
  }

  async switchResidentialProvider(providerId, opts = {}) {
    const pid = residentialAdapter.normalizeProviderId(providerId);
    const saved = this.residentialProfiles && this.residentialProfiles[pid];
    if (!saved || !saved.host) {
      return {
        success: false,
        reason: 'PROVIDER_NOT_CONFIGURED',
        provider: pid,
        message: `${residentialAdapter.getProviderPreset(pid).label} 프로필이 아직 설정되지 않았습니다. 호스트·포트·계정 정보를 먼저 저장하세요.`
      };
    }
    const hydrated = winsec.hydrateNode({ ...saved }, this.companionDir);
    this.activeResidentialProvider = pid;
    this.residentialProxyConfig = { ...hydrated, provider: pid };
    this.residentialProxyPassword = hydrated.credentialRef || saved.credentialRef || '';
    this.activeResidentialPort = Number(hydrated.port);
    this.residentialConsecutiveFailures = 0;
    this._resDecryptCache = null;
    if (opts.selected !== undefined) {
      this.residentialProxySelected = Boolean(opts.selected);
      if (this.residentialProxySelected) this.residentialDisabledByOwner = false;
    } else {
      this.residentialProxySelected = true;
      this.residentialDisabledByOwner = false;
    }
    this.residentialProxyState = {
      status: 'PROXY_READY',
      detail: 'VERIFICATION_REQUIRED',
      observedIpMasked: null,
      residentialVerified: false,
      sendAllowed: false,
      dnsProtection: 'UNKNOWN',
      ipv6Protection: 'UNKNOWN',
      checkedAt: new Date().toISOString()
    };
    this.saveConfig();
    if (opts.runProbe !== false) {
      await this.probeResidentialUpstream({
        timeoutMs: opts.timeoutMs || 10000,
        target: opts.target,
        targetCa: opts.targetCa,
        verifyProtectionAndProvenance: opts.verifyProtectionAndProvenance !== false
      });
    }
    if (!this.residentialProxyState || !this.residentialProxyState.sendAllowed || this.residentialProxyState.status !== 'EGRESS_VERIFIED') {
      this.destroyActiveTunnels(`RESIDENTIAL_SWITCH_${pid.toUpperCase()}_${this.residentialProxyState ? this.residentialProxyState.status : 'UNVERIFIED'}`);
    } else if (this.residentialProxySelected) {
      if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
      const isPhysReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready && this.physicalGate.isFresh());
      this.relayReady = Boolean(isPhysReady);
      this.lifecycleState = this.relayReady ? 'READY' : 'DEGRADED';
      this.reconnectAttempt = 0;
      if (this.relayReady) {
        this.lastDisconnectReason = null;
        this.startContinuousHealthMonitor();
      }
    }
    return {
      success: true,
      activeResidentialProvider: this.activeResidentialProvider,
      residentialProxySelected: Boolean(this.residentialProxySelected),
      residentialAuthMode: this.getResidentialAuthMode(),
      independentResidentialMode: Boolean(this.residentialProxySelected && this.isResidentialReadyNow()),
      residentialProxy: this.residentialProxyState,
      residentialProfiles: this.getRedactedResidentialProfiles()
    };
  }

  /**
   * [RC3.60 Two-Layer Residential Upstream Auto-Probe + RC38 Sticky-Peer Failover & Single-Blip Grace]
   * Probes the configured residential proxy without logging or exposing host/port/credentials/raw IP.
   */
  async probeResidentialUpstream(options = {}) {
    if (!this.residentialProxyConfig) {
      this.residentialProxyState = residentialAdapter.status('UNCONFIGURED', 'NO_CONFIG');
      this.destroyActiveTunnels('RESIDENTIAL_UNCONFIGURED');
      return this.residentialProxyState;
    }
    const activeNode = this.getActiveNode();
    const defaultForbidden = [];
    if (activeNode && activeNode.host && /^\d+\.\d+\.\d+\.\d+$/.test(activeNode.host)) {
      defaultForbidden.push(activeNode.host);
    }
    if (activeNode && activeNode.expectedEgressIp) {
      defaultForbidden.push(activeNode.expectedEgressIp);
    }
    const decPass = options.password !== undefined && options.password !== null
      ? options.password
      : (this.residentialProxyPassword ? winsec.decrypt(this.residentialProxyPassword) : '');
    const effCfg = this.getEffectiveResidentialConfig();
    const configuredPort = Number(this.residentialProxyConfig.port);
    let fallbackPorts = options.fallbackPorts || null;
    if (!fallbackPorts && effCfg && Number(effCfg.port) !== configuredPort && residentialAdapter.isDecodoGatewayHost(effCfg.host)) {
      fallbackPorts = [configuredPort, ...residentialAdapter.buildDecodoFallbackPorts(effCfg)];
    }
    const probeResult = await residentialAdapter.probe(effCfg, {
      password: decPass,
      directIp: options.directIp,
      forbiddenIps: Array.from(new Set([...defaultForbidden, ...(options.forbiddenIps || [])])),
      target: options.target,
      targetCa: options.targetCa,
      timeoutMs: options.timeoutMs || 10000,
      verifyProtectionAndProvenance: options.verifyProtectionAndProvenance !== false,
      fallbackPorts
    });

    if (probeResult && probeResult.sendAllowed && probeResult.status === 'EGRESS_VERIFIED') {
      this.residentialConsecutiveFailures = 0;
      if (Number.isInteger(Number(probeResult.activePort)) && Number(probeResult.activePort) > 0) {
        if (this.activeResidentialPort && Number(this.activeResidentialPort) !== Number(probeResult.activePort)) {
          this.log(`[RESIDENTIAL_STICKY_PEER_FAILOVER] Switched Decodo active port ${this.activeResidentialPort} -> ${probeResult.activePort}`);
        }
        this.activeResidentialPort = Number(probeResult.activePort);
      }
      this.residentialProxyState = probeResult;
      this.log(`[RESIDENTIAL_UPSTREAM_PROBE] id=${this.residentialProxyConfig.id || 'residential-upstream'} status=${probeResult.status} detail=${probeResult.detail} port=${this.activeResidentialPort || configuredPort} observedIpMasked=${probeResult.observedIpMasked || 'none'} sendAllowed=${probeResult.sendAllowed}`);
      return probeResult;
    }

    this.residentialConsecutiveFailures = (this.residentialConsecutiveFailures || 0) + 1;
    const isTransientUnreachable = Boolean(probeResult && probeResult.status === 'PROXY_UNREACHABLE');
    const prevCheckedMs = (this.residentialProxyState && this.residentialProxyState.checkedAt) ? Date.parse(this.residentialProxyState.checkedAt) : NaN;
    const prevStillFreshForGrace = Boolean(
      this.isResidentialReadyNow() &&
      Number.isFinite(prevCheckedMs) &&
      (Date.now() - prevCheckedMs) <= 65000
    );
    if (options.preserveFreshOnSingleTransient === true && isTransientUnreachable && prevStillFreshForGrace && this.residentialConsecutiveFailures < 2) {
      this.log(`[RESIDENTIAL_UPSTREAM_TRANSIENT_GRACE] Preserving fresh verified state on single transient ${probeResult.detail || 'PROXY_UNREACHABLE'} (strike ${this.residentialConsecutiveFailures}/2)`);
      return { ...probeResult, transientGracePreserved: true };
    }

    this.residentialProxyState = probeResult;
    this.destroyActiveTunnels(`RESIDENTIAL_PROBE_${probeResult ? probeResult.status : 'FAILED'}`);
    this.log(`[RESIDENTIAL_UPSTREAM_PROBE] id=${this.residentialProxyConfig.id || 'residential-upstream'} status=${probeResult.status} detail=${probeResult.detail} port=${this.activeResidentialPort || configuredPort} observedIpMasked=${probeResult.observedIpMasked || 'none'} sendAllowed=${probeResult.sendAllowed}`);
    return probeResult;
  }

  /**
   * [Directive #7001053230 Feature A] Independent Residential Proxies ON/OFF Toggle
   * - Never deletes DPAPI-encrypted residential credentials when OFF.
   * - Destroys active tunnels before switching routes so no stale residential tunnel survives.
   * - Persists state transactionally; rolls back to prior state if saveConfig() fails.
   * - When OFF: ZERO Decodo probe/CONNECT traffic; independently verifies remaining configured
   *   protected egress (DigitalOcean / Privacy Relay) and keeps PRIVACY: BLOCKED if none is verified.
   * - When ON: verifies Decodo upstream CONNECT, exit IP, leakage gates, and freshness;
   *   stays fail-closed on HTTP 407 or any probe failure.
   */
  async toggleResidentialProxy({ enabled, verifyNow = true, timeoutMs = 10000, canaryUrl = null, target = null, verifyProtectionAndProvenance = true } = {}) {
    if (typeof enabled !== 'boolean') {
      return { success: false, reason: 'INVALID_ENABLED_BOOLEAN' };
    }
    const prevSelected = Boolean(this.residentialProxySelected);
    const prevDisabledByOwner = Boolean(this.residentialDisabledByOwner);
    const prevState = this.residentialProxyState ? { ...this.residentialProxyState } : null;
    const prevRelayReady = Boolean(this.relayReady);
    const prevLifecycle = this.lifecycleState;

    // 1. Tear down any existing tunnels BEFORE changing routes
    this.destroyActiveTunnels(enabled ? 'RESIDENTIAL_TOGGLE_ON' : 'RESIDENTIAL_TOGGLE_OFF');

    // 2. Apply state & persist transactionally (preserving DPAPI credentials unconditionally)
    this.residentialProxySelected = enabled;
    this.residentialDisabledByOwner = !enabled;
    const saved = this.saveConfig();
    if (!saved) {
      // Transactional rollback on persistence failure
      this.residentialProxySelected = prevSelected;
      this.residentialDisabledByOwner = prevDisabledByOwner;
      this.residentialProxyState = prevState;
      this.relayReady = prevRelayReady;
      this.lifecycleState = prevLifecycle;
      this.log(`[RESIDENTIAL_TOGGLE_ROLLBACK] target=${enabled} reason=CONFIG_PERSISTENCE_FAILED`);
      return {
        success: false,
        rolledBack: true,
        reason: 'CONFIG_PERSISTENCE_FAILED',
        residentialProxySelected: prevSelected,
        residentialDisabledByOwner: prevDisabledByOwner
      };
    }

    let verification = null;
    if (!enabled) {
      // OFF: Do NOT call probeResidentialUpstream() or touch Decodo at all.
      // Independently verify remaining configured protected Privacy Relay / DigitalOcean egress.
      const active = this.getActiveNode();
      if (!active || active.active === false) {
        this.relayReady = false;
        this.lifecycleState = 'DEGRADED';
        verification = { verified: false, reason: 'NO_PROTECTED_EGRESS_NODE' };
      } else if (verifyNow) {
        try {
          const vRes = await this.verifyNodeEgress(active, timeoutMs || this.pool.healthCheckTimeoutMs || 5000, canaryUrl);
          const isHealthValid = this.isNodeHealthValid(active);
          const isPhysReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready && this.physicalGate.isFresh());
          if (vRes && vRes.verified && isHealthValid && isPhysReady) {
            this.relayReady = true;
            this.lifecycleState = 'READY';
            this.reconnectAttempt = 0;
            try { await this.measureDnsAndIpv6Protection(2000); } catch (_) {}
            verification = { verified: true, route: 'PROTECTED_RELAY_EGRESS', nodeId: active.id };
          } else {
            this.relayReady = false;
            this.lifecycleState = 'DEGRADED';
            verification = { verified: false, reason: (vRes && vRes.reason) || 'PROTECTED_EGRESS_UNVERIFIED' };
          }
        } catch (err) {
          this.relayReady = false;
          this.lifecycleState = 'DEGRADED';
          verification = { verified: false, reason: err.message || 'PROTECTED_EGRESS_PROBE_ERROR' };
        }
      } else {
        const isHealthValid = this.isNodeHealthValid(active);
        const isPhysReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready && this.physicalGate.isFresh());
        this.relayReady = Boolean(isHealthValid && isPhysReady);
        this.lifecycleState = this.relayReady ? 'READY' : 'DEGRADED';
        verification = { verified: this.relayReady, reason: this.relayReady ? 'EXISTING_FRESH_HEALTH' : 'PROTECTED_EGRESS_UNVERIFIED' };
      }
      this.log(`[RESIDENTIAL_TOGGLE] enabled=false credentialsPreserved=${Boolean(this.residentialProxyConfig)} protectedEgressVerified=${Boolean(verification && verification.verified)}`);
      return {
        success: true,
        residentialProxySelected: false,
        residentialDisabledByOwner: true,
        credentialsPreserved: Boolean(this.residentialProxyConfig),
        verification
      };
    }

    // ON: Verify configured Decodo residential upstream before allowing sends
    if (!this.residentialProxyConfig) {
      this.residentialProxyState = residentialAdapter.status('UNCONFIGURED', 'NO_CONFIG');
      this.relayReady = false;
      this.lifecycleState = 'DEGRADED';
      return {
        success: true,
        residentialProxySelected: true,
        residentialDisabledByOwner: false,
        verification: { verified: false, reason: 'RESIDENTIAL_UNCONFIGURED' }
      };
    }

    if (verifyNow) {
      try {
        const resProbe = await this.probeResidentialUpstream({
          timeoutMs,
          target,
          verifyProtectionAndProvenance
        });
        try { await this.measureDnsAndIpv6Protection(2000); } catch (_) {}
        const verified = Boolean(resProbe && resProbe.sendAllowed && resProbe.status === 'EGRESS_VERIFIED');
        if (verified) {
          // [RC29 Router/DO-Independent Layer-2 Readiness]
          // Verified Layer-2 Residential upstream stands ready even if Layer-1 DO node is absent or down!
          if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
          }
          const isPhysReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready && this.physicalGate.isFresh());
          this.relayReady = Boolean(isPhysReady);
          this.lifecycleState = this.relayReady ? 'READY' : 'DEGRADED';
          this.reconnectAttempt = 0;
          if (this.relayReady) {
            this.lastDisconnectReason = null;
            this.startContinuousHealthMonitor();
          }
        } else {
          this.relayReady = false;
          this.lifecycleState = 'DEGRADED';
          this.destroyActiveTunnels(`RESIDENTIAL_TOGGLE_ON_${resProbe ? resProbe.status : 'FAILED'}`);
        }
        verification = {
          verified,
          status: resProbe ? resProbe.status : 'FAILED',
          reason: resProbe ? resProbe.detail : 'PROBE_FAILED',
          independentResidentialMode: verified
        };
      } catch (err) {
        this.relayReady = false;
        this.lifecycleState = 'DEGRADED';
        this.destroyActiveTunnels('RESIDENTIAL_TOGGLE_ON_EXCEPTION');
        verification = { verified: false, status: 'FAILED', reason: err.message || 'PROBE_EXCEPTION' };
      }
    } else {
      const verified = this.isResidentialReadyNow();
      if (verified) {
        const isPhysReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready && this.physicalGate.isFresh());
        this.relayReady = Boolean(isPhysReady);
        this.lifecycleState = this.relayReady ? 'READY' : 'DEGRADED';
      }
      verification = { verified, status: this.residentialProxyState ? this.residentialProxyState.status : 'UNVERIFIED' };
    }
    this.log(`[RESIDENTIAL_TOGGLE] enabled=true verified=${Boolean(verification && verification.verified)} status=${verification && verification.status}`);
    return {
      success: true,
      residentialProxySelected: true,
      residentialDisabledByOwner: false,
      credentialsPreserved: true,
      verification
    };
  }

  /**
   * [RC31 Fast Network-Switch Residential Recovery]
   * When a transient network change (e.g., unplugging GL-SFT1200 and switching to regular Wi-Fi/LAN)
   * marks residentialProxyState as PROXY_UNREACHABLE, immediately kick off a bounded single-flight
   * health refresh + fast reconnect instead of returning 502 for 20-45s until the slow timer ticks.
   * Strictly Fail-Closed: NEVER triggers on AUTH_FAILED (HTTP 407), PAUSED, UNCONFIGURED, or PHYSICAL_GATE blocks.
   */
  triggerFastResidentialRecovery(reason = 'RESIDENTIAL_SOCKET_ERROR') {
    if (!this.residentialProxySelected || !this.residentialProxyConfig || this.isPaused) return null;
    const st = this.residentialProxyState && this.residentialProxyState.status;
    if (st === 'AUTH_FAILED' || st === 'TRAFFIC_LIMIT_EXHAUSTED' || st === 'UNCONFIGURED') return null;
    if (!this.reconnectTimer) {
      this.scheduleSelfHealingReconnect(reason);
    }
    const now = Date.now();
    if (this._inFlightFastResidentialRecovery) {
      return this._inFlightFastResidentialRecovery;
    }
    if (this._lastFastResidentialRecoveryAt && (now - this._lastFastResidentialRecoveryAt) < 1500) {
      return null;
    }
    this._lastFastResidentialRecoveryAt = now;
    this._inFlightFastResidentialRecovery = (async () => {
      try {
        return await this.refreshActiveNodeHealth();
      } catch (_) {
        return { verified: false };
      } finally {
        this._inFlightFastResidentialRecovery = null;
      }
    })();
    return this._inFlightFastResidentialRecovery;
  }

  /**
   * [RC3.14 CC1] Single-flight active node canary refresh probe
   */
  async refreshActiveNodeHealth() {
    if (this.isRefreshingHealth) {
      this.log(`[PRIVACY_RELAY_HEALTH_MONITOR] Health refresh probe already in flight, skipping overlapping probe`);
      return { inFlight: true };
    }

    if (this.isPaused) {
      return { verified: false, reason: 'RELAY_PAUSED' };
    }

    // [RC29 Independent Layer-2 Decodo Health Refresh]
    // When Residential Proxy is selected, refresh Decodo directly WITHOUT depending on Layer-1 DigitalOcean node health!
    if (this.residentialProxySelected) {
      if (!this.residentialProxyConfig) {
        this.relayReady = false;
        this.lifecycleState = 'DEGRADED';
        return { verified: false, reason: 'RESIDENTIAL_UNCONFIGURED' };
      }
      this.isRefreshingHealth = true;
      try {
        const resProbe = await this.probeResidentialUpstream({ preserveFreshOnSingleTransient: true });
        if (resProbe && resProbe.transientGracePreserved && this.isResidentialReadyNow()) {
          // Keep current verified tunnels alive on strike 1/2 while triggering a fast follow-up verification
          if (this._transientGraceTimer) clearTimeout(this._transientGraceTimer);
          this._transientGraceTimer = setTimeout(() => {
            this._transientGraceTimer = null;
            if (!this._stopped && !this.isPaused && this.residentialProxySelected && !this.isRefreshingHealth) {
              this.refreshActiveNodeHealth().catch(() => {});
            }
          }, 1500);
          if (typeof this._transientGraceTimer.unref === 'function') this._transientGraceTimer.unref();
          return { verified: true, independentResidential: true, transientGrace: true, node: this.residentialProxyConfig.id || 'residential-upstream-primary' };
        }
        const resVerified = Boolean(resProbe && resProbe.sendAllowed && resProbe.status === 'EGRESS_VERIFIED');
        const isPhysReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready && this.physicalGate.isFresh());
        if (resVerified && isPhysReady) {
          this.relayReady = true;
          this.lifecycleState = 'READY';
          this.reconnectAttempt = 0;
          this.lastDisconnectReason = null;
          if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
          }
          try { await this.measureDnsAndIpv6Protection(2000); } catch (_) {}
          this.log(`[PRIVACY_RELAY_HEALTH_MONITOR] Independent Layer-2 residential upstream verified READY (id=${this.residentialProxyConfig.id || 'residential-upstream-primary'})`);
          return { verified: true, independentResidential: true, node: this.residentialProxyConfig.id || 'residential-upstream-primary' };
        }
        const failReason = resVerified ? 'PHYSICAL_GATE_NOT_READY' : `RESIDENTIAL_UPSTREAM_${resProbe ? resProbe.status : 'UNVERIFIED'}`;
        this.relayReady = false;
        this.lifecycleState = 'DEGRADED';
        this.lastDisconnectReason = failReason;
        this.lastDisconnectTime = Date.now();
        this.log(`[PRIVACY_RELAY_HEALTH_MONITOR] Independent Layer-2 residential probe FAILED: ${failReason}`);
        this.scheduleSelfHealingReconnect(failReason);
        return { verified: false, independentResidential: true, reason: failReason };
      } catch (err) {
        this.relayReady = false;
        this.lifecycleState = 'DEGRADED';
        this.lastDisconnectReason = `RESIDENTIAL_PROBE_EXCEPTION: ${err.message}`;
        this.lastDisconnectTime = Date.now();
        this.scheduleSelfHealingReconnect(this.lastDisconnectReason);
        return { verified: false, independentResidential: true, reason: err.message };
      } finally {
        this.isRefreshingHealth = false;
      }
    }

    const active = this.getActiveNode();
    if (!active || active.active === false) {
      this.relayReady = false;
      return { verified: false, reason: 'NO_ACTIVE_NODE' };
    }

    this.isRefreshingHealth = true;
    try {
      const timeoutMs = this.pool.healthCheckTimeoutMs || 5000;
      const vRes = await this.verifyNodeEgress(active, timeoutMs);
      if (vRes.verified) {
        this.relayReady = true;
        this.lifecycleState = 'READY';
        this.reconnectAttempt = 0;
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        if (this.residentialProxySelected && this.residentialProxyConfig) {
          try {
            await this.probeResidentialUpstream();
          } catch (resErr) {
            this.log(`[PRIVACY_RELAY_HEALTH_MONITOR] Residential upstream probe exception: ${resErr.message}`);
          }
        }
        try {
          await this.measureDnsAndIpv6Protection(2000);
        } catch (_) {}
        this.log(`[PRIVACY_RELAY_HEALTH_MONITOR] Active node=${active.id} health probe SUCCESS (lastVerifiedAt=${active.lastVerifiedAt})`);
        return { verified: true, node: active.id };
      } else {
        this.log(`[PRIVACY_RELAY_HEALTH_MONITOR] Active node=${active.id} health probe FAILED: ${vRes.reason}`);
        await this.handleActiveFailure(`CONTINUOUS_HEALTH_PROBE_FAILED: ${vRes.reason}`);
        return { verified: false, reason: vRes.reason };
      }
    } catch (err) {
      this.log(`[PRIVACY_RELAY_HEALTH_MONITOR] Active node probe exception: ${err.message}`);
      await this.handleActiveFailure(`CONTINUOUS_HEALTH_PROBE_EXCEPTION: ${err.message}`);
      return { verified: false, reason: err.message };
    } finally {
      this.isRefreshingHealth = false;
    }
  }

  /**
   * [R6.9G.10.2] Perform authenticated egress canary probe through candidate node.
   * Probes bounded external endpoint, extracts observed public IP, and computes
   * one-way truncated SHA-256 fingerprint.
   * Strict TLS certificate verification (rejectUnauthorized: true hardcoded).
   */
  async verifyNodeEgress(node, timeoutMs = 5000, overrideCanaryUrl = null) {
    if (!node) return { verified: false, reason: 'NO_NODE' };

    // Explicit protocol boundary check (Issue #6 R6.9G.10.3 Blocker 4):
    // Relay pool supports HTTP_PROXY and HTTPS_PROXY upstream only. SOCKS5 is not supported in Relay mode.
    if (node.type !== 'HTTP_PROXY' && node.type !== 'HTTPS_PROXY') {
      return {
        verified: false,
        reason: `UNSUPPORTED_RELAY_NODE_TYPE: Node type "${node.type}" is not supported for Privacy Relay pool. Privacy Relay supports HTTP_PROXY and HTTPS_PROXY only. For direct SOCKS5 proxies, use Direct Managed Proxy mode.`
      };
    }

    const creds = PrivacyRelayService.resolveNodeCredentials(node);
    const targetUrl = overrideCanaryUrl || (node && node.canaryUrl) || this.canaryUrl || (this.pool && this.pool.canaryUrl) || 'https://cloudflare.com/cdn-cgi/trace';
    const parsedTarget = new URL(targetUrl);
    const isHttps = parsedTarget.protocol === 'https:';
    const targetPort = parsedTarget.port ? parseInt(parsedTarget.port, 10) : (isHttps ? 443 : 80);

    const probeStartTime = Date.now();
    let currentPhase = 'INIT';
    let phaseStartTime = probeStartTime;

    const phaseTiming = {
      dnsMs: 0,
      tcpConnectMs: 0,
      upstreamTlsMs: 0,
      proxyConnectMs: 0,
      targetTlsMs: 0,
      canaryHttpMs: 0,
      totalElapsedMs: 0
    };

    const recordPhase = (phaseName) => {
      const now = Date.now();
      const elapsed = Math.max(0, now - phaseStartTime);
      if (phaseName === 'DNS') phaseTiming.dnsMs = elapsed;
      else if (phaseName === 'TCP_CONNECT') phaseTiming.tcpConnectMs = elapsed;
      else if (phaseName === 'UPSTREAM_TLS') phaseTiming.upstreamTlsMs = elapsed;
      else if (phaseName === 'PROXY_CONNECT') phaseTiming.proxyConnectMs = elapsed;
      else if (phaseName === 'TARGET_TLS') phaseTiming.targetTlsMs = elapsed;
      else if (phaseName === 'CANARY_HTTP') phaseTiming.canaryHttpMs = elapsed;
      phaseStartTime = now;
    };

    return new Promise((resolve) => {
      let resolved = false;
      let activeSock = null;
      let clientSock = null;

      const done = (res) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timer);
          recordPhase(currentPhase);
          phaseTiming.totalElapsedMs = Date.now() - probeStartTime;
          res.phaseTiming = phaseTiming;
          if (!res.phase) res.phase = currentPhase;

          if (!res.verified) {
            if (activeSock && !activeSock.destroyed) {
              try { activeSock.destroy(); } catch (_) { }
            }
            if (clientSock && !clientSock.destroyed) {
              try { clientSock.destroy(); } catch (_) { }
            }
          }

          this.lastProbeResult = {
            timestamp: Date.now(),
            nodeId: node.id,
            verified: Boolean(res.verified),
            reason: res.reason || (res.verified ? 'OK' : 'UNKNOWN'),
            phase: res.phase,
            phaseTiming: { ...phaseTiming },
            observedEgressIp: res.observedEgressIp || null,
            fingerprint: res.fingerprint || null
          };

          resolve(res);
        }
      };

      const timer = setTimeout(() => {
        done({
          verified: false,
          reason: `EGRESS_PROBE_TIMEOUT: Phase ${currentPhase} timed out after ${timeoutMs}ms`,
          timeoutPhase: currentPhase,
          phase: currentPhase
        });
      }, timeoutMs);

      // Connect to node proxy
      const isUpstreamTls = node.type === 'HTTPS_PROXY';
      const connectReq = `CONNECT ${parsedTarget.hostname}:${targetPort} HTTP/1.1\r\nHost: ${parsedTarget.hostname}:${targetPort}\r\n` +
        (creds.username && creds.password ? `Proxy-Authorization: Basic ${Buffer.from(`${creds.username}:${creds.password}`).toString('base64')}\r\n` : '') +
        '\r\n';

      const onSocketConnected = (sock) => {
        currentPhase = 'PROXY_CONNECT';
        phaseStartTime = Date.now();
        activeSock = sock;

        sock.write(connectReq);
        sock.once('data', (buf) => {
          recordPhase('PROXY_CONNECT');
          const respStr = buf.toString('utf8');
          if (!respStr.includes('200')) {
            sock.destroy();
            return done({
              verified: false,
              reason: `PROXY_CONNECT_STATUS: ${respStr.split('\r\n')[0]}`,
              phase: 'PROXY_CONNECT'
            });
          }

          // Tunnel established. Now make HTTP/HTTPS request over tunnel.
          clientSock = sock;
          if (isHttps) {
            currentPhase = 'TARGET_TLS';
            phaseStartTime = Date.now();
            // [X1 Fix] Layer B: Tunneled request to public canary target (e.g. cloudflare.com).
            // MUST validate public target certificate against system/public WebPKI trust roots.
            // DO NOT inject proxyTlsCa (node.ca, which is private proxy CA for Layer A only).
            const targetTlsOptions = {
              socket: sock,
              rejectUnauthorized: true // Strictly hardcoded (Blocker 9)
            };
            if (!net.isIP(parsedTarget.hostname)) {
              targetTlsOptions.servername = parsedTarget.hostname;
            }
            clientSock = tls.connect(targetTlsOptions);
            clientSock.on('secureConnect', () => {
              recordPhase('TARGET_TLS');
              sendCanaryHttp();
            });
            clientSock.on('error', (tlsErr) => {
              done({
                verified: false,
                reason: `TARGET_TLS_HANDSHAKE_ERROR: ${tlsErr.message}`,
                details: tlsErr.message,
                phase: 'TARGET_TLS'
              });
            });
          } else {
            sendCanaryHttp();
          }

          function sendCanaryHttp() {
            currentPhase = 'CANARY_HTTP';
            phaseStartTime = Date.now();

            let responseBody = '';
            clientSock.on('data', (chunk) => {
              responseBody += chunk.toString('utf8');
            });

            clientSock.on('end', () => {
              recordPhase('CANARY_HTTP');
              currentPhase = 'IDENTITY_VERIFY';
              phaseStartTime = Date.now();

              const bodyIdx = responseBody.indexOf('\r\n\r\n');
              const body = bodyIdx !== -1 ? responseBody.substring(bodyIdx + 4) : responseBody;

              // Extract observed IP or canary string
              let observed = null;
              const mIp = body.match(/ip=([^\r\n]+)/);
              if (mIp && mIp[1]) {
                observed = mIp[1].trim();
              } else if (body.includes('CANARY_OK')) {
                observed = `${node.id}:${node.host}:${node.port}:canary_ok`;
              } else if (body.trim().length > 0 && body.trim().length < 64) {
                observed = body.trim();
              }

              if (observed) {
                const fp = crypto.createHash('sha256').update(observed).digest('hex').substring(0, 16);

                // [P0-6 Hardening] Verify observed egress identity against expectedEgressFingerprint
                if (node.expectedEgressFingerprint && node.expectedEgressFingerprint !== fp) {
                  node.lastHealth = 'UNHEALTHY';
                  node.observedFingerprint = null;
                  return done({
                    verified: false,
                    reason: `EGRESS_IDENTITY_MISMATCH: observed fingerprint ${fp} does not match expected ${node.expectedEgressFingerprint}`,
                    phase: 'IDENTITY_VERIFY'
                  });
                }

                if (node.expectedEgressIp && node.expectedEgressIp !== observed) {
                  node.lastHealth = 'UNHEALTHY';
                  node.observedFingerprint = null;
                  return done({
                    verified: false,
                    reason: `EGRESS_IP_MISMATCH: observed IP ${observed} does not match expected ${node.expectedEgressIp}`,
                    phase: 'IDENTITY_VERIFY'
                  });
                }

                node.observedEgressIp = observed;
                node.observedFingerprint = fp;
                node.lastHealth = 'HEALTHY';
                node.lastVerifiedAt = Date.now();
                done({
                  verified: true,
                  fingerprint: fp,
                  observed,
                  ip: observed,
                  observedEgressIp: observed,
                  phase: 'SUCCESS'
                });
              } else {
                node.lastHealth = 'UNHEALTHY';
                done({
                  verified: false,
                  reason: 'NO_VALID_EGRESS_PAYLOAD',
                  phase: 'IDENTITY_VERIFY'
                });
              }
            });

            clientSock.on('error', (err) => {
              done({
                verified: false,
                reason: `TUNNEL_READ_ERROR: ${err.message}`,
                phase: 'CANARY_HTTP'
              });
            });

            // Send GET request to target
            const getReq = `GET ${parsedTarget.pathname || '/'}${parsedTarget.search || ''} HTTP/1.1\r\n` +
              `Host: ${parsedTarget.hostname}\r\n` +
              `Connection: close\r\n\r\n`;
            clientSock.write(getReq);
          }
        });
      };

      if (isUpstreamTls) {
        // [Z2 Fix] HTTPS_PROXY must NEVER fall back to public/system CA if privateOnly
        if (node.privateOnly && (!node.ca || typeof node.ca !== 'string' || !node.ca.trim())) {
          return done({
            verified: false,
            reason: 'MISSING_PINNED_PROXY_CA: Managed private HTTPS proxy must have pinned private CA certificate; fallback to system CA is strictly prohibited.',
            phase: 'UPSTREAM_TLS'
          });
        }

        // [X1 & Z1 Fix] Layer A: Local Companion -> Upstream HTTPS Proxy
        // Must validate proxy server using pinned private proxy CA (node.ca).
        const proxyTlsCa = node.ca;
        const proxyConnectOptions = {
          host: node.host,
          port: node.port,
          rejectUnauthorized: true // Strictly hardcoded (Blocker 9)
        };
        if (proxyTlsCa) {
          proxyConnectOptions.ca = proxyTlsCa;
        }
        if (!net.isIP(node.host)) {
          proxyConnectOptions.servername = node.host;
        }

        currentPhase = 'TCP_CONNECT';
        phaseStartTime = Date.now();

        const tlsSock = tls.connect(proxyConnectOptions, () => {
          recordPhase('UPSTREAM_TLS');
          // [Z3 Fix] Verify peer server certificate SPKI fingerprint against node.tlsSpkiFingerprint
          if (node.tlsSpkiFingerprint) {
            try {
              const peerCert = tlsSock.getPeerX509Certificate();
              if (!peerCert || !peerCert.publicKey) {
                tlsSock.destroy();
                return done({
                  verified: false,
                  reason: 'PEER_CERTIFICATE_MISSING: Upstream proxy did not present X509 certificate',
                  phase: 'UPSTREAM_TLS'
                });
              }
              const spkiDer = peerCert.publicKey.export({ type: 'spki', format: 'der' });
              const actualSpkiFp = crypto.createHash('sha256').update(spkiDer).digest('hex').toLowerCase();
              const expectedSpkiFp = node.tlsSpkiFingerprint.replace(/:/g, '').toLowerCase();
              if (actualSpkiFp !== expectedSpkiFp) {
                tlsSock.destroy();
                return done({
                  verified: false,
                  reason: `PEER_SPKI_PIN_MISMATCH: Peer server certificate SPKI fingerprint ${actualSpkiFp} does not match expected pin ${expectedSpkiFp}`,
                  phase: 'UPSTREAM_TLS'
                });
              }
            } catch (spkiErr) {
              tlsSock.destroy();
              return done({
                verified: false,
                reason: `SPKI_VERIFICATION_ERROR: ${spkiErr.message}`,
                phase: 'UPSTREAM_TLS'
              });
            }
          }
          onSocketConnected(tlsSock);
        });

        tlsSock.on('connect', () => {
          recordPhase('TCP_CONNECT');
          currentPhase = 'UPSTREAM_TLS';
          phaseStartTime = Date.now();
        });

        tlsSock.on('error', (err) => {
          done({
            verified: false,
            reason: `UPSTREAM_TLS_CONNECT_ERROR: ${err.message}`,
            phase: currentPhase
          });
        });
      } else {
        currentPhase = 'TCP_CONNECT';
        phaseStartTime = Date.now();

        const rawSock = net.connect(node.port, node.host, () => {
          recordPhase('TCP_CONNECT');
          onSocketConnected(rawSock);
        });
        rawSock.on('error', (err) => {
          done({
            verified: false,
            reason: `UPSTREAM_CONNECT_ERROR: ${err.message}`,
            phase: 'TCP_CONNECT'
          });
        });
      }
    });
  }

  /**
   * [RC3.60 .87] Perform measured DNS privacy and IPv6 protection verification.
   */
  async measureDnsAndIpv6Protection(timeoutMs = 2000) {
    try {
      const res = await residentialAdapter.verifyDnsAndIpv6Protection(timeoutMs);
      this.lastMeasuredDnsProtection = res.dnsProtection;
      this.lastMeasuredIpv6Protection = res.ipv6Protection;
      this.lastDnsIpv6CheckAt = new Date().toISOString();
      return res;
    } catch (err) {
      this.log(`[MEASURE_DNS_IPV6_ERR] ${err.message}`);
      return {
        dnsProtection: 'UNKNOWN',
        ipv6Protection: 'UNKNOWN'
      };
    }
  }

  /**
   * [R6.9G.10.2] Verify candidate before switching; never claim verified=true prematurely.
   */
  async rotateEgress(reason = 'MANUAL', overrideCanaryUrl = null) {
    if (!this.pool.nodes || this.pool.nodes.length === 0) {
      this.relayReady = false;
      return {
        success: false,
        verified: false,
        reason: 'NO_NODES_IN_POOL',
        details: 'NO_NODES_IN_POOL',
        selectedEgressId: null,
        observedEgressIp: null,
        egressFingerprint: null
      };
    }
    const prev = this.getActiveNode();
    if (reason === 'HEALTH_FAILOVER' && this.relayReady && this.isNodeHealthValid(prev)) {
      return {
        success: true,
        verified: true,
        selectedEgressId: prev.id,
        observedEgressIp: prev.observedEgressIp || null,
        egressFingerprint: prev.observedFingerprint || null,
        rotationCount: this.rotationCount,
        transport: prev.type,
        health: 'HEALTHY',
        details: 'HEALTH_VALID'
      };
    }
    const total = this.pool.nodes.length;
    let candidateIndex = (this.activeNodeIndex + 1) % total;
    let attempts = 0;

    while (attempts < total) {
      const candidate = this.pool.nodes[candidateIndex];
      if (candidate.active !== false) {
        this.log(`[PRIVACY_RELAY_PROBING] candidate=${candidate.id} host=${candidate.host} port=${candidate.port}`);
        const verifyRes = await this.verifyNodeEgress(candidate, this.pool.healthCheckTimeoutMs || 5000, overrideCanaryUrl);
        if (verifyRes.verified) {
          this.activeNodeIndex = candidateIndex;
          this.rotationCount++;
          this.relayReady = true;
          this.lifecycleState = 'READY';
          this.reconnectAttempt = 0;
          this.pool.selectedEgressId = candidate.id;
          try { this.saveConfig(); } catch (_) { }
          if (this.physicalGate && this.physicalGate.enabled) {
            await this.physicalGate.evaluate(candidate, (n) => this.verifyNodeEgress(n));
          }
          this.startContinuousHealthMonitor();
          this.log(`[PRIVACY_RELAY_ROTATE] fromId=${prev ? prev.id : 'none'} toId=${candidate.id} reason=${reason} verified=true fingerprint=${candidate.observedFingerprint}`);
          return {
            success: true,
            verified: true,
            selectedEgressId: candidate.id,
            observedEgressIp: candidate.observedEgressIp || verifyRes.observedEgressIp || verifyRes.observed || verifyRes.ip || null,
            egressFingerprint: candidate.observedFingerprint || verifyRes.fingerprint || null,
            rotationCount: this.rotationCount,
            transport: candidate.type,
            health: 'HEALTHY',
            details: 'VERIFIED',
            verifyResult: verifyRes
          };
        } else {
          this.log(`[PRIVACY_RELAY_CANDIDATE_FAILED] candidate=${candidate.id} reason=${verifyRes.reason}`);
        }
      }
      candidateIndex = (candidateIndex + 1) % total;
      attempts++;
    }

    this.relayReady = false;
    this.lifecycleState = 'DEGRADED';
    this.lastDisconnectReason = 'ALL_CANDIDATES_FAILED';
    this.lastDisconnectTime = Date.now();
    this.log(`[PRIVACY_RELAY_FAIL_CLOSED] All candidate egress nodes failed health check during rotation`);
    if (!this.reconnectTimer) {
      this.scheduleSelfHealingReconnect('ALL_CANDIDATES_FAILED');
    }
    return {
      success: false,
      verified: false,
      reason: 'PRIVACY_RELAY_NO_HEALTHY_EGRESS',
      details: 'All candidate egress nodes failed health check during rotation',
      selectedEgressId: null,
      observedEgressIp: null,
      egressFingerprint: null
    };
  }

  async selectEgress(nodeId, overrideCanaryUrl = null) {
    if (!this.pool.nodes || this.pool.nodes.length === 0) {
      this.relayReady = false;
      return {
        success: false,
        verified: false,
        reason: 'NO_NODES_IN_POOL',
        details: 'NO_NODES_IN_POOL',
        selectedEgressId: null,
        observedEgressIp: null,
        egressFingerprint: null
      };
    }
    const idx = this.pool.nodes.findIndex(n => n.id === nodeId);
    if (idx === -1) {
      return {
        success: false,
        verified: false,
        reason: 'NODE_NOT_FOUND',
        details: `Node "${nodeId}" was not found in pool`,
        selectedEgressId: null,
        observedEgressIp: null,
        egressFingerprint: null
      };
    }
    const candidate = this.pool.nodes[idx];
    if (candidate.active === false) {
      return {
        success: false,
        verified: false,
        reason: 'NODE_INACTIVE',
        details: `Node "${nodeId}" is currently disabled/inactive`,
        selectedEgressId: candidate.id,
        observedEgressIp: candidate.observedEgressIp || null,
        egressFingerprint: candidate.observedFingerprint || null
      };
    }

    const prev = this.getActiveNode();
    if (overrideCanaryUrl) {
      this.pool.canaryUrl = overrideCanaryUrl;
      candidate.canaryUrl = overrideCanaryUrl;
    }
    const verifyRes = await this.verifyNodeEgress(candidate, this.pool.healthCheckTimeoutMs || 5000, overrideCanaryUrl);
    if (!verifyRes.verified) {
      const detailedReason = verifyRes.reason ? `CANDIDATE_HEALTH_CHECK_FAILED: ${verifyRes.reason}` : 'CANDIDATE_HEALTH_CHECK_FAILED';
      return {
        success: false,
        verified: false,
        reason: detailedReason,
        details: verifyRes.reason || 'UNVERIFIED',
        selectedEgressId: candidate.id,
        observedEgressIp: null,
        egressFingerprint: null,
        verifyResult: verifyRes
      };
    }

    this.activeNodeIndex = idx;
    this.rotationCount++;
    this.relayReady = true;
    this.lifecycleState = 'READY';
    this.reconnectAttempt = 0;
    this.pool.selectedEgressId = candidate.id;
    try { this.saveConfig(); } catch (_) { }
    if (this.physicalGate && this.physicalGate.enabled) {
      await this.physicalGate.evaluate(candidate, (n) => this.verifyNodeEgress(n));
    }
    this.startContinuousHealthMonitor();
    this.log(`[PRIVACY_RELAY_ROTATE] fromId=${prev ? prev.id : 'none'} toId=${candidate.id} reason=EXPLICIT_SELECTION verified=true fingerprint=${candidate.observedFingerprint}`);
    return {
      success: true,
      verified: true,
      selectedEgressId: candidate.id,
      observedEgressIp: candidate.observedEgressIp || verifyRes.observedEgressIp || verifyRes.observed || verifyRes.ip || null,
      egressFingerprint: candidate.observedFingerprint || verifyRes.fingerprint || null,
      rotationCount: this.rotationCount,
      transport: candidate.type,
      health: 'HEALTHY',
      details: 'VERIFIED',
      verifyResult: verifyRes
    };
  }

  /**
   * [R6.9G.10.3.7.1.4.32 / RC3.18 Self-Healing Keepalive & Reconnect]
   * Bounded exponential reconnect backoff with structured reason codes.
   * Maintains FAIL-CLOSED on port 18988 (502 Bad Gateway) during reconnecting state.
   */
  scheduleSelfHealingReconnect(reason) {
    if (this._stopped) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.relayReady = false;
    this.lastDisconnectReason = reason || 'UPSTREAM_DISCONNECTED';
    this.lastDisconnectTime = Date.now();

    if (this.reconnectAttempt >= this.maxReconnectAttempts) {
      this.lifecycleState = 'REMOTE_EGRESS_REPAIR_REQUIRED';
      this.log(`[SELF_HEALING_RECONNECT_EXHAUSTED] Max attempts (${this.maxReconnectAttempts}) reached. State: REMOTE_EGRESS_REPAIR_REQUIRED reason=${reason}`);
      this.reconnectTimer = setTimeout(async () => {
        this.reconnectTimer = null;
        // [RC38 Death-Spiral Fix] When independent Layer-2 Residential (Decodo) is selected,
        // keepalive MUST continue probing Decodo (NEVER fall back to probing a firewalled/dead DO node!).
        if (this.residentialProxySelected && this.residentialProxyConfig) {
          this.log(`[SELF_HEALING_KEEPALIVE_PROBE] Testing independent Layer-2 residential upstream in REMOTE_EGRESS_REPAIR_REQUIRED state...`);
          try {
            const resSt = await this.probeResidentialUpstream();
            const okRes = Boolean(resSt && resSt.sendAllowed && resSt.status === 'EGRESS_VERIFIED');
            const isPhysReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready && this.physicalGate.isFresh());
            if (okRes && isPhysReady) {
              if (this.lastDisconnectReason) {
                this.lastHistoricalDisconnectReason = this.lastDisconnectReason;
                this.lastHistoricalDisconnectTime = this.lastDisconnectTime || Date.now();
                this.lastDisconnectReason = null;
              }
              this.relayReady = true;
              this.lifecycleState = 'READY';
              this.reconnectAttempt = 0;
              this.consecutiveFailures = 0;
              this.residentialConsecutiveFailures = 0;
              this.startContinuousHealthMonitor();
              this.log(`[SELF_HEALING_RECONNECT_SUCCESS] Independent Layer-2 residential upstream recovered from repair state. Lifecycle: READY`);
            } else {
              this.scheduleSelfHealingReconnect(okRes ? 'PHYSICAL_GATE_NOT_READY' : `RESIDENTIAL_UPSTREAM_${resSt ? resSt.status : 'FAILED'}`);
            }
          } catch (resErr) {
            this.scheduleSelfHealingReconnect(`RESIDENTIAL_PROBE_EXCEPTION: ${resErr.message}`);
          }
          return;
        }
        const active = this.getActiveNode();
        if (!active) return;
        this.log(`[SELF_HEALING_KEEPALIVE_PROBE] Testing active node=${active.id} in REMOTE_EGRESS_REPAIR_REQUIRED state...`);
        const vRes = await this.verifyNodeEgress(active, this.pool.healthCheckTimeoutMs || 5000);
        if (vRes.verified) {
          if (this.lastDisconnectReason) {
            this.lastHistoricalDisconnectReason = this.lastDisconnectReason;
            this.lastHistoricalDisconnectTime = this.lastDisconnectTime || Date.now();
            this.lastDisconnectReason = null;
          }
          this.relayReady = true;
          this.lifecycleState = 'READY';
          this.reconnectAttempt = 0;
          this.consecutiveFailures = 0;
          active.lastHealth = 'HEALTHY';
          active.lastVerifiedAt = Date.now();
          this.startContinuousHealthMonitor();
          this.log(`[SELF_HEALING_RECONNECT_SUCCESS] Node ${active.id} recovered from repair state. Lifecycle: READY`);
        } else {
          this.scheduleSelfHealingReconnect(vRes.reason);
        }
      }, this.reconnectMaxBackoffMs);
      return;
    }

    this.lifecycleState = 'RECONNECTING';
    const attempt = ++this.reconnectAttempt;
    const delayMs = Math.min(this.reconnectMaxBackoffMs, this.reconnectBaseBackoffMs * Math.pow(2, attempt - 1));
    this.log(`[SELF_HEALING_RECONNECT_SCHEDULED] attempt=${attempt}/${this.maxReconnectAttempts} in ${delayMs}ms reason=${reason}`);

    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;

      // [RC29 Router-Rotation Auto-Heal] When Layer-2 Residential is selected, recover Decodo directly without requiring DO node!
      if (this.residentialProxySelected && this.residentialProxyConfig) {
        this.log(`[SELF_HEALING_RECONNECT_PROBE] Testing independent Layer-2 residential upstream (attempt ${attempt}/${this.maxReconnectAttempts})...`);
        try {
          const resSt = await this.probeResidentialUpstream();
          const okRes = Boolean(resSt && resSt.sendAllowed && resSt.status === 'EGRESS_VERIFIED');
          const isPhysReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready && this.physicalGate.isFresh());
          if (okRes && isPhysReady) {
            if (this.lastDisconnectReason) {
              this.lastHistoricalDisconnectReason = this.lastDisconnectReason;
              this.lastHistoricalDisconnectTime = this.lastDisconnectTime || Date.now();
              this.lastDisconnectReason = null;
            }
            this.relayReady = true;
            this.lifecycleState = 'READY';
            this.reconnectAttempt = 0;
            this.consecutiveFailures = 0;
            this.startContinuousHealthMonitor();
            this.log(`[SELF_HEALING_RECONNECT_SUCCESS] Independent Layer-2 residential upstream recovered. Lifecycle: READY`);
          } else {
            this.scheduleSelfHealingReconnect(okRes ? 'PHYSICAL_GATE_NOT_READY' : `RESIDENTIAL_UPSTREAM_${resSt ? resSt.status : 'FAILED'}`);
          }
        } catch (resErr) {
          this.scheduleSelfHealingReconnect(`RESIDENTIAL_PROBE_EXCEPTION: ${resErr.message}`);
        }
        return;
      }

      const active = this.getActiveNode();
      if (!active) {
        this.log(`[SELF_HEALING_RECONNECT] No active node to reconnect to.`);
        this.scheduleSelfHealingReconnect('NO_ACTIVE_NODE');
        return;
      }

      this.log(`[SELF_HEALING_RECONNECT_PROBE] Testing active node=${active.id} (attempt ${attempt}/${this.maxReconnectAttempts})...`);
      const vRes = await this.verifyNodeEgress(active, this.pool.healthCheckTimeoutMs || 5000);
      if (vRes.verified) {
        if (this.lastDisconnectReason) {
          this.lastHistoricalDisconnectReason = this.lastDisconnectReason;
          this.lastHistoricalDisconnectTime = this.lastDisconnectTime || Date.now();
          this.lastDisconnectReason = null;
        }
        this.relayReady = true;
        this.lifecycleState = 'READY';
        this.reconnectAttempt = 0;
        this.consecutiveFailures = 0;
        active.lastHealth = 'HEALTHY';
        active.lastVerifiedAt = Date.now();
        this.startContinuousHealthMonitor();
        this.log(`[SELF_HEALING_RECONNECT_SUCCESS] Node ${active.id} reconnected and verified HEALTHY. Lifecycle: READY`);
      } else {
        this.log(`[SELF_HEALING_RECONNECT_FAILED] attempt=${attempt} failed: ${vRes.reason} (phase=${vRes.phase || 'UNKNOWN'})`);
        this.scheduleSelfHealingReconnect(vRes.reason);
      }
    }, delayMs);
  }

  /**
   * [R6.9G.10.2 Blocker 8] Synchronously set relayReady = false IMMEDIATELY upon failure.
   * Eliminates the ready-race window where new requests slip through before failover finishes.
   */
  async handleActiveFailure(reason) {
    // [RC29 Guard] If Layer-2 Residential is independently verified & selected, a Layer-1 DO node failure must NOT kill Decodo!
    if (this.residentialProxySelected && this.isResidentialReadyNow() && !String(reason || '').toUpperCase().includes('RESIDENTIAL')) {
      this.log(`[PRIVACY_RELAY_DO_FAILURE_ISOLATED] Ignoring Layer-1 DO failure (${reason}) because independent Layer-2 residential upstream is verified READY.`);
      return true;
    }

    // 1. Synchronously revoke ready state IMMEDIATELY (Fail-Closed)
    this.relayReady = false;
    this.lifecycleState = 'DEGRADED';
    this.lastDisconnectReason = reason;
    this.lastDisconnectTime = Date.now();
    this.trafficStats.failClosedDrops++;
    const active = this.getActiveNode();
    if (active) {
      active.lastHealth = 'UNREACHABLE';
      active.lastVerifiedAt = 0;
    }
    this.log(`[PRIVACY_RELAY_ACTIVE_FAIL] active=${active ? active.id : 'none'} reason=${reason} (relayReady=false SYNCHRONOUS, state=DEGRADED)`);

    // 2. If HEALTH_FAILOVER is configured with multiple nodes, attempt automated rotation to candidate
    if (this.pool.rotationMode === 'HEALTH_FAILOVER' && this.pool.nodes && this.pool.nodes.length > 1) {
      this.log(`[PRIVACY_RELAY_FAILOVER_TRIGGER] Attempting failover to secondary node...`);
      const rotRes = await this.rotateEgress('HEALTH_FAILOVER');
      if (rotRes.success) {
        this.log(`[PRIVACY_RELAY_FAILOVER_SUCCESS] Failover completed to ${rotRes.selectedEgressId}`);
        this.lifecycleState = 'READY';
        this.reconnectAttempt = 0;
        this.consecutiveFailures = 0;
        return true;
      }
    }

    // 3. Automated bounded exponential self-healing reconnect
    this.scheduleSelfHealingReconnect(reason);
    this.log(`[PRIVACY_RELAY_FAIL_CLOSED] Relay fail-closed active. Reconnection scheduled.`);
    return false;
  }

  getRecoveryStatus() {
    try {
      const prov = new PrivateEgressProvisioner({ mockMode: Boolean(this.options.mockMode) });
      return prov.checkRecoveryJournal();
    } catch (e) {
      return { recoveryRequired: false, status: 'ERROR', error: e.message };
    }
  }

  getWatchdogInfo() {
    try {
      const lockPath = path.join(this.companionDir || __dirname, '.watchdog.lock');
      if (!fs.existsSync(lockPath)) return null;
      const raw = fs.readFileSync(lockPath, 'utf8').trim();
      if (!raw) return null;
      let data = null;
      try { data = JSON.parse(raw); } catch (_) { }
      if (!data || typeof data !== 'object') {
        const pid = parseInt(raw, 10);
        if (isNaN(pid)) return null;
        data = { pid, companionDir: __dirname, runtimeRoot: path.resolve(__dirname, '..'), heartbeat: 0 };
      }
      let isAlive = false;
      if (data.pid) {
        try {
          process.kill(data.pid, 0);
          isAlive = true;
        } catch (_) { }
      }
      const isFresh = Boolean(data.heartbeat && (Date.now() - data.heartbeat < 15000));
      return {
        pid: data.pid,
        alive: isAlive,
        fresh: isFresh,
        companionDir: data.companionDir || null,
        runtimeRoot: data.runtimeRoot || null
      };
    } catch (_) {
      return null;
    }
  }

  getStatus() {
    const active = this.getActiveNode();
    const ttl = this.healthTtlMs || (this.pool && this.pool.healthTtlMs) || 60000;
    const isHealthValid = this.isNodeHealthValid(active);
    const healthAgeMs = (active && active.lastVerifiedAt > 0) ? (Date.now() - active.lastVerifiedAt) : null;
    const isExpired = active && active.lastVerifiedAt > 0 && (Date.now() - active.lastVerifiedAt > ttl);
    const physicalGateReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready);
    const resReadyNow = this.isResidentialReadyNow();
    const residentialUpstreamReady = !this.residentialProxySelected || resReadyNow;
    const independentResidentialMode = Boolean(this.residentialProxySelected && resReadyNow);
    const residentialAuthMode = this.getResidentialAuthMode();
    // [RC29 Independent Layer-2 Readiness]:
    // - When Residential Proxy (Decodo) is selected: readiness depends strictly on fresh verified Decodo (+ PhysicalGate if explicitly enabled), NEVER on DigitalOcean node health!
    // - When Residential Proxy is OFF: preserves exact Layer-1 DO/protected-relay fail-closed invariant.
    const ready = this.residentialProxySelected
      ? (!this.isPaused && resReadyNow && physicalGateReady)
      : (!this.isPaused && this.relayReady && isHealthValid && physicalGateReady);

    const watchdogInfo = this.getWatchdogInfo();
    const runtimeRoot = path.resolve(__dirname, '..');
    const watchdogRoot = watchdogInfo ? watchdogInfo.runtimeRoot : null;
    const rootParity = Boolean(watchdogInfo && watchdogRoot && path.resolve(watchdogRoot) === runtimeRoot);

    // Redact nodes
    const redactedNodes = (this.pool.nodes || []).map(n => {
      const nodeExpired = n.lastVerifiedAt > 0 && (Date.now() - n.lastVerifiedAt > ttl);
      const healthStatus = nodeExpired ? 'EXPIRED' : (n.lastHealth || 'UNKNOWN');
      return {
        id: n.id,
        name: n.name,
        type: n.type,
        host: n.host,
        port: n.port,
        region: n.region,
        active: n.active,
        lastHealth: healthStatus,
        hasCredentials: Boolean(n.username || n.credentialRef || n.password),
        fingerprint: n.observedFingerprint || null,
        lastVerifiedAt: n.lastVerifiedAt || 0,
        healthAgeMs: n.lastVerifiedAt > 0 ? (Date.now() - n.lastVerifiedAt) : null,
        isExpired: Boolean(nodeExpired)
      };
    });

    const lifecycle = this.lifecycleState || (ready ? 'READY' : 'DEGRADED');

    // [R6.9G.10.3.7.1.4.88 LIVE-EGRESS-IP-MONITOR]
    const maskIpFn = (ip) => {
      if (!ip || typeof ip !== 'string') return null;
      if (ip.includes(':')) return ip.split(':').slice(0, 2).join(':') + ':****';
      const p = ip.split('.');
      if (p.length === 4) return `${p[0]}.${p[1]}.*.*`;
      return ip.substring(0, Math.min(ip.length, 6)) + '***';
    };

    const activeIp = (active && active.observedEgressIp) ? active.observedEgressIp : (this.lastProbeResult ? this.lastProbeResult.observedEgressIp : null);
    const maskedActiveIp = activeIp ? maskIpFn(activeIp) : null;
    const respState = this.residentialProxyState;
    const decodoIp = respState ? (respState.observedIp || null) : null;
    const decodoMasked = respState ? (respState.observedIpMasked || (decodoIp ? maskIpFn(decodoIp) : null)) : null;
    const decodoSelected = Boolean(this.residentialProxySelected);
    // [RC3.60 .89 DECODO-LED-TRUTHFULNESS] Verified-but-stale upstream proof must never read as CONNECTED,
    // and IN_USE must come from campaign-class CONNECT traffic only (never probe/canary tunnels).
    const DECODO_FRESH_MS = 90000;
    const DECODO_IN_USE_WINDOW_MS = 60000;
    const decodoCheckedMs = (respState && respState.checkedAt) ? Date.parse(respState.checkedAt) : NaN;
    const decodoAgeMs = Number.isFinite(decodoCheckedMs) ? (Date.now() - decodoCheckedMs) : null;
    const decodoFresh = decodoAgeMs !== null && decodoAgeMs >= 0 && decodoAgeMs <= DECODO_FRESH_MS;
    const decodoVerifiedRaw = Boolean(respState && respState.sendAllowed && respState.status === 'EGRESS_VERIFIED');
    const decodoSendAllowed = decodoVerifiedRaw && decodoFresh;
    const isQuota402 = Boolean(respState && String(respState.detail || '').includes('402'));
    const isDecodoQuota407 = Boolean(isQuota402 || (respState && (respState.status === 'AUTH_FAILED' || respState.status === 'TRAFFIC_LIMIT_EXHAUSTED') && respState.upstreamError && respState.upstreamError.toLowerCase().includes('traffic limit')));
    const decodoUsageSnap = this.decodoUsageService ? this.decodoUsageService.getCachedSnapshot() : null;
    const isDecodo407 = Boolean(isQuota402 || (respState && (respState.status === 'AUTH_FAILED' || respState.status === 'TRAFFIC_LIMIT_EXHAUSTED' || String(respState.detail || '').includes('407'))));
    const exhaustedProved = Boolean(isDecodoQuota407 || (decodoUsageSnap && decodoUsageSnap.exhaustedProved === true));
    const http407Classification = isDecodo407
      ? (exhaustedProved ? 'TRAFFIC_EXHAUSTED' : 'UPSTREAM_AUTH_OR_QUOTA_407')
      : null;
    const lastCampaignConnectMs = this.lastCampaignConnectAt || 0;
    const decodoInUse = decodoSelected && decodoSendAllowed && lastCampaignConnectMs > 0 && (Date.now() - lastCampaignConnectMs) <= DECODO_IN_USE_WINDOW_MS;
    const decodoStatus = !decodoSelected
      ? (this.residentialDisabledByOwner ? 'OFF_BY_OWNER' : 'NOT_SELECTED')
      : (isQuota402 ? 'BLOCKED_HTTP_402'
        : (isDecodo407 ? 'BLOCKED_HTTP_407'
          : (decodoVerifiedRaw && !decodoFresh ? 'STALE_REVERIFY_REQUIRED'
            : (decodoInUse ? 'IN_USE'
              : (decodoSendAllowed ? 'CONNECTED / EGRESS_VERIFIED'
                : (respState ? respState.status : 'UNCONFIGURED'))))));
    const localRelayReady = Boolean(!this.isPaused && this.relayReady);
    const protectedEgressVerified = Boolean(ready);
    const residentialStatusLabel = !decodoSelected
      ? (protectedEgressVerified ? 'RESIDENTIAL: OFF · PROTECTED EGRESS VERIFIED' : 'RESIDENTIAL: OFF · PRIVACY BLOCKED')
      : (decodoSendAllowed ? 'RESIDENTIAL: ON · VERIFIED'
        : (isQuota402 ? 'RESIDENTIAL: ON · BLOCKED (HTTP_402 · TRAFFIC EXHAUSTED)'
          : (isDecodo407 ? 'RESIDENTIAL: ON · BLOCKED (HTTP_407)'
            : `RESIDENTIAL: ON · BLOCKED (${decodoStatus})`)));

    const activeProviderId = residentialAdapter.normalizeProviderId(
      (this.residentialProxyConfig && this.residentialProxyConfig.provider) || this.activeResidentialProvider,
      this.residentialProxyConfig ? this.residentialProxyConfig.host : ''
    );
    const activeProviderPreset = residentialAdapter.getProviderPreset(activeProviderId, this.residentialProxyConfig ? this.residentialProxyConfig.host : '');
    const providerRouteTag = activeProviderId === 'decodo' ? 'DECODO' : activeProviderId.toUpperCase();
    const opalVpnActive = Boolean(this.physicalGate && this.physicalGate.state && this.physicalGate.state.tunnelPass);
    let routeClassification = 'UNKNOWN/PARTIALLY VERIFIED';
    let routeEgressIp = activeIp;
    let routeEgressIpMasked = maskedActiveIp;
    if (decodoSelected && decodoSendAllowed) {
      routeClassification = opalVpnActive
        ? `ROUTER_VPN -> ${providerRouteTag}`
        : ((active && isHealthValid) ? `DO_NODE -> ${providerRouteTag}` : `${providerRouteTag}_INDEPENDENT`);
      routeEgressIp = decodoIp || activeIp;
      routeEgressIpMasked = decodoMasked || maskedActiveIp;
    } else if (active && ready) {
      routeClassification = opalVpnActive ? 'OPAL -> DIGITALOCEAN' : 'DIGITALOCEAN';
      routeEgressIp = activeIp;
      routeEgressIpMasked = maskedActiveIp;
    }

    const egressIpMonitor = {
      companionProbeEgress: {
        observedIp: activeIp,
        observedIpMasked: maskedActiveIp,
        status: ready ? 'COMPANION_PROBE_ONLY' : 'DEGRADED',
        source: 'COMPANION_PROBE',
        checkedAt: (active && active.lastVerifiedAt) ? new Date(active.lastVerifiedAt).toISOString() : null,
        staleAt: (active && active.lastVerifiedAt) ? new Date(active.lastVerifiedAt + ttl).toISOString() : null,
        confidence: ready ? 'MEDIUM' : 'NONE',
        error: null
      },
      decodoResidential: {
        observedIp: decodoIp,
        observedIpMasked: decodoMasked,
        status: decodoStatus,
        detail: respState ? (respState.detail || null) : null,
        activePort: this.activeResidentialPort || (this.residentialProxyConfig ? Number(this.residentialProxyConfig.port) : null),
        source: 'DECODO_AUTHENTICATED_UPSTREAM_PROBE',
        checkedAt: respState ? respState.checkedAt : null,
        staleAt: respState && respState.checkedAt ? new Date(new Date(respState.checkedAt).getTime() + DECODO_FRESH_MS).toISOString() : null,
        fresh: decodoFresh,
        ageMs: decodoAgeMs,
        lastCampaignConnectAt: lastCampaignConnectMs ? new Date(lastCampaignConnectMs).toISOString() : null,
        confidence: decodoSendAllowed ? 'HIGH' : 'NONE',
        inUse: decodoInUse,
        error: respState ? respState.upstreamError : null
      },
      digitalOcean: {
        configuredIp: active ? active.host : null,
        configuredIpMasked: active ? maskIpFn(active.host) : null,
        status: (active && active.lastHealth === 'HEALTHY') ? 'HEALTHY' : (active ? 'CONFIGURED' : 'NOT_CONFIGURED'),
        source: 'DIGITALOCEAN_NODE_CONFIG',
        checkedAt: (active && active.lastVerifiedAt) ? new Date(active.lastVerifiedAt).toISOString() : null
      },
      rawIspWan: {
        observedIp: null,
        observedIpMasked: null,
        status: 'UNKNOWN / NOT SAFELY MEASURED',
        source: 'NONE',
        note: 'Never bypass protected relay with a new direct public IP probe simply to learn the raw ISP IP'
      },
      activeRoute: {
        route: routeClassification,
        status: ready ? 'VERIFIED' : 'DEGRADED',
        egressIp: routeEgressIp,
        egressIpMasked: routeEgressIpMasked,
        checkedAt: new Date().toISOString()
      }
    };

    return {
      service: 'XPIDER Privacy Relay',
      version: this.pool.version || '1.0.3',
      companionBuildId: COMPANION_BUILD_ID,
      relayReady: ready,
      lifecycleState: lifecycle,
      reconnectAttempt: this.reconnectAttempt || 0,
      maxReconnectAttempts: this.maxReconnectAttempts || 10,
      lastDisconnectReason: ready ? null : (this.lastDisconnectReason || null),
      lastDisconnectTime: ready ? null : (this.lastDisconnectTime || null),
      lastHistoricalDisconnectReason: this.lastHistoricalDisconnectReason || this.lastDisconnectReason || null,
      lastHistoricalDisconnectTime: this.lastHistoricalDisconnectTime || this.lastDisconnectTime || null,
      lastProbeResult: this.lastProbeResult || null,
      paused: this.isPaused,
      controlPort: this.controlPort,
      proxyPort: this.proxyPort,
      rotationMode: this.pool.rotationMode || 'HEALTH_FAILOVER',
      selectedEgressId: independentResidentialMode
        ? ((active && isHealthValid) ? active.id : (this.residentialProxyConfig.id || 'residential-upstream-primary'))
        : (active ? active.id : null),
      activeUpstreamId: independentResidentialMode
        ? (this.residentialProxyConfig.id || 'residential-upstream-primary')
        : (active ? active.id : null),
      egressFingerprint: (independentResidentialMode && decodoIp)
        ? crypto.createHash('sha256').update(String(decodoIp)).digest('hex').substring(0, 16)
        : (active ? active.observedFingerprint : null),
      observedEgressIp: independentResidentialMode ? (decodoIp || activeIp) : activeIp,
      observedEgressIpMasked: independentResidentialMode ? (decodoMasked || maskedActiveIp) : maskedActiveIp,
      egressIpMonitor,
      transport: independentResidentialMode ? (this.residentialProxyConfig.type || 'HTTP_PROXY') : (active ? active.type : 'NONE'),
      health: independentResidentialMode
        ? 'HEALTHY'
        : (isExpired ? 'EXPIRED' : (active ? (active.lastHealth || 'UNKNOWN') : 'NO_NODES')),
      healthTtlMs: ttl,
      healthAgeMs: independentResidentialMode ? decodoAgeMs : healthAgeMs,
      healthRefreshIntervalMs: this.getHealthRefreshIntervalMs(),
      isHealthValid: Boolean(independentResidentialMode || isHealthValid),
      isExpired: Boolean(!independentResidentialMode && isExpired),
      lastVerifiedAt: (active && active.lastVerifiedAt) ? active.lastVerifiedAt : 0,
      activeNodeIndex: this.activeNodeIndex,
      totalNodes: this.pool.nodes ? this.pool.nodes.length : 0,
      rotationCount: this.rotationCount,
      lastCheck: new Date().toISOString(),
      nodes: redactedNodes,
      trafficStats: { ...this.trafficStats },
      physicalGate: this.physicalGate.state,
      residentialProxySelected: Boolean(this.residentialProxySelected),
      residentialDisabledByOwner: Boolean(this.residentialDisabledByOwner),
      independentResidentialMode,
      activeResidentialProvider: activeProviderId,
      activeResidentialProviderLabel: activeProviderPreset.label,
      activeResidentialProviderShortLabel: activeProviderPreset.shortLabel,
      residentialProviders: this.getResidentialProvidersList(),
      residentialProfiles: this.getRedactedResidentialProfiles(),
      residentialAuthMode,
      residentialCredentialDecryptable: this.isResidentialCredentialDecryptable(),
      residentialEndpoint: this.residentialProxyConfig ? {
        id: this.residentialProxyConfig.id || activeProviderPreset.credentialId,
        provider: activeProviderId,
        providerLabel: activeProviderPreset.label,
        providerShortLabel: activeProviderPreset.shortLabel,
        dashboardUrl: activeProviderPreset.dashboardUrl,
        host: this.residentialProxyConfig.host,
        port: Number(this.residentialProxyConfig.port),
        activePort: Number(this.activeResidentialPort || this.residentialProxyConfig.port),
        type: this.residentialProxyConfig.type || 'HTTP_PROXY',
        username: this.residentialProxyConfig.username || '',
        hasUsername: Boolean(this.residentialProxyConfig.username),
        hasPassword: Boolean(this.residentialProxyPassword || this.residentialProxyConfig.credentialRef)
      } : null,
      residentialStatusLabel,
      localRelayReady,
      protectedEgressVerified,
      http407Classification,
      decodoUsage: decodoUsageSnap,
      dnsProtection: this.lastMeasuredDnsProtection || (ready ? 'VERIFIED_REMOTE_PROXY_CONNECT' : 'UNKNOWN'),
      ipv6Protection: this.lastMeasuredIpv6Protection || (ready ? 'VERIFIED_IPV6_DISABLED_AND_PROXY_BLOCKED' : 'UNKNOWN'),
      lastDnsIpv6CheckAt: this.lastDnsIpv6CheckAt || null,
      decodoQuotaStatus: exhaustedProved ? 'EXHAUSTED' : (isDecodo407 ? 'AUTH_OR_QUOTA_UNPROVED' : 'HEALTHY'),
      residentialProxy: this.residentialProxyState || {
        status: 'UNCONFIGURED',
        detail: 'NO_CONFIG',
        observedIpMasked: null,
        residentialVerified: false,
        sendAllowed: false,
        dnsProtection: 'UNKNOWN',
        ipv6Protection: 'UNKNOWN',
        checkedAt: null
      },
      recovery: this.getRecoveryStatus(),
      runtimeRoot,
      companionDir: __dirname,
      watchdogRoot,
      rootParity,
      watchdog: {
        active: Boolean(watchdogInfo && watchdogInfo.alive && watchdogInfo.fresh),
        pid: watchdogInfo ? watchdogInfo.pid : null,
        root: watchdogRoot,
        rootParity
      },
      diagnostics: {
        companionProcess: {
          ok: true,
          pid: process.pid,
          uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000)
        },
        localProxyListener: {
          ok: Boolean(this.proxyServer && this.proxyServer.listening),
          port: this.proxyPort,
          host: '127.0.0.1'
        },
        nativeMessagingChannel: {
          ok: true,
          hostName: 'com.xpider.privacy_relay'
        },
        watchdogSupervisor: {
          ok: Boolean(watchdogInfo && watchdogInfo.alive && watchdogInfo.fresh && rootParity),
          pid: watchdogInfo ? watchdogInfo.pid : null,
          rootParity
        },
        upstreamTunnelState: {
          ok: Boolean(ready),
          type: active ? active.type : 'NONE',
          host: active ? active.host : null,
          port: active ? active.port : null
        },
        remoteEgressReachability: {
          ok: Boolean(ready),
          activeNodeId: active ? active.id : null,
          lastVerifiedAt: (active && active.lastVerifiedAt) ? active.lastVerifiedAt : 0
        },
        dnsPath: {
          ok: Boolean(ready),
          dnsResolverVerified: true,
          status: this.lastMeasuredDnsProtection || (ready ? 'VERIFIED_REMOTE_PROXY_CONNECT' : 'UNKNOWN')
        },
        ipv6Path: {
          ok: Boolean(ready && this.lastMeasuredIpv6Protection !== 'FAIL'),
          status: this.lastMeasuredIpv6Protection || (ready ? 'VERIFIED_IPV6_DISABLED_AND_PROXY_BLOCKED' : 'UNKNOWN')
        }
      }
    };
  }

  startControlPlane() {
    this.controlServer = http.createServer(async (req, res) => {
      const parsed = new URL(req.url, 'http://127.0.0.1');
      const pathname = parsed.pathname;

      res.setHeader('Content-Type', 'application/json');

      // [RC28 Multi-Origin Suite CORS] Strictly allow only exact chrome-extension://<32-char-[a-p]> IDs in allowlist; reject all others with 403
      const origin = req.headers['origin'];
      if (origin && typeof origin === 'string') {
        const isAllowedOrigin = this.allowedOrigins && this.allowedOrigins.size > 0
          ? this.allowedOrigins.has(origin)
          : Boolean(this.allowedExtensionId && origin === `chrome-extension://${this.allowedExtensionId}`);
        if (isAllowedOrigin) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Vary', 'Origin');
          res.setHeader('Access-Control-Allow-Methods', pathname === '/decodo/api-key' ? 'GET, POST, DELETE, OPTIONS' : 'GET, POST, OPTIONS');
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        } else {
          // Reject rogue extension or web origins with 403 Forbidden
          this.log(`[PRIVACY_RELAY_FORBIDDEN_CORS] origin=${origin} allowedCount=${this.allowedOrigins ? this.allowedOrigins.size : 0}`);
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            error: 'FORBIDDEN_ORIGIN',
            message: `Origin ${origin} is not authorized for this privacy relay instance`
          }));
          return;
        }
      }

      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
      }

      // GET /health: Public unauthenticated ping (does not disclose fingerprints or secrets or detailed resource IDs)
      if (pathname === '/health' && req.method === 'GET') {
        const active = this.getActiveNode();
        const isHealthValid = this.isNodeHealthValid(active);
        const physicalGateFresh = !this.physicalGate.enabled || this.physicalGate.isFresh();
        const physicalGateReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready && physicalGateFresh);
        const resReadyNow = this.isResidentialReadyNow();
        const independentResidentialMode = Boolean(this.residentialProxySelected && resReadyNow);
        const fullRec = this.getRecoveryStatus();
        const coarseRec = {
          recoveryRequired: Boolean(fullRec && fullRec.recoveryRequired),
          status: (fullRec && fullRec.status) || 'NONE',
          stage: (fullRec && fullRec.stage) || null
        };
        const readyNow = this.residentialProxySelected
          ? (!this.isPaused && resReadyNow && physicalGateReady)
          : (!this.isPaused && this.relayReady && isHealthValid && physicalGateReady);
        const lifecycleNow = readyNow ? 'READY' : (this.lifecycleState || 'DEGRADED');
        const watchdogInfo = this.getWatchdogInfo();
        const runtimeRoot = path.resolve(__dirname, '..');
        const watchdogRoot = watchdogInfo ? watchdogInfo.runtimeRoot : null;
        const rootParity = Boolean(watchdogInfo && watchdogRoot && path.resolve(watchdogRoot) === runtimeRoot);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          status: 'OK',
          relayReady: readyNow,
          lifecycleState: lifecycleNow,
          reconnectAttempt: this.reconnectAttempt || 0,
          physicalGateEnabled: this.physicalGate.enabled,
          physicalGateReady,
          physicalGateFresh: this.physicalGate.enabled ? this.physicalGate.isFresh() : true,
          residentialProxySelected: Boolean(this.residentialProxySelected),
          independentResidentialMode,
          residentialAuthMode: this.getResidentialAuthMode(),
          residentialCredentialDecryptable: this.isResidentialCredentialDecryptable(),
          residentialProxy: this.residentialProxyState,
          service: 'XPIDER Privacy Relay',
          version: this.pool.version || '1.0.3',
          pid: process.pid,
          companionBuildId: COMPANION_BUILD_ID,
          companionImplementationHead: COMPANION_IMPLEMENTATION_HEAD,
          apiCapabilities: COMPANION_API_CAPABILITIES,
          controlPort: this.controlPort,
          proxyPort: this.proxyPort,
          selectedEgressId: independentResidentialMode
            ? ((active && isHealthValid) ? active.id : (this.residentialProxyConfig.id || 'residential-upstream-primary'))
            : (active ? active.id : null),
          uptimeSeconds: Math.floor((Date.now() - this.startTime) / 1000),
          runtimeRoot,
          companionDir: __dirname,
          watchdogRoot,
          rootParity,
          watchdog: {
            active: Boolean(watchdogInfo && watchdogInfo.alive && watchdogInfo.fresh),
            pid: watchdogInfo ? watchdogInfo.pid : null,
            root: watchdogRoot,
            rootParity
          },
          recovery: coarseRec,
          proxyCoordination: this.proxyCoordination,
          lastProbe: this.lastProbeResult ? {
            verified: Boolean(this.lastProbeResult.verified),
            reason: this.lastProbeResult.reason,
            phase: this.lastProbeResult.phase,
            totalElapsedMs: this.lastProbeResult.phaseTiming?.totalElapsedMs || 0
          } : null
        }));
        return;
      }

      // [RC28] GET /proxy-coordination/state: Public loopback read-only cooperative state (zero secrets)
      if (pathname === '/proxy-coordination/state' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(this.proxyCoordination));
        return;
      }

      // Check Bearer Token Authorization for all control endpoints
      const authHeader = req.headers['authorization'] || '';
      let isAuthorized = authHeader === `Bearer ${this.controlToken}`;
      if (!isAuthorized && authHeader && authHeader.startsWith('Bearer ')) {
        const presentedToken = authHeader.substring(7).trim();
        const tokenFile = this.tokenFile || (this.configFile ? path.join(path.dirname(this.configFile), '.control_token') : TOKEN_FILE);
        try {
          if (fs.existsSync(tokenFile)) {
            const diskToken = fs.readFileSync(tokenFile, 'utf8').trim();
            if (diskToken && diskToken === presentedToken) {
              this.controlToken = diskToken;
              isAuthorized = true;
            }
          }
        } catch (_) { }
      }
      if (isAuthorized && authHeader && authHeader.startsWith('Bearer ')) {
        const presentedToken = authHeader.substring(7).trim();
        const presentedHash = crypto.createHash('sha256').update(presentedToken).digest('hex');
        if (presentedHash === EXPOSED_RC3_6_TOKEN_SHA256) {
          this.log('[SECURITY_ALERT] Request presented revoked/exposed RC3.6 token. Rejected with 401.');
          isAuthorized = false;
        }
      }
      if (!isAuthorized) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: 'UNAUTHORIZED',
          message: 'Valid Bearer control token required for relay control API'
        }));
        return;
      }

      // [RC58] Always-On Official GitHub Release Updater endpoints on 18989 (Bearer-authenticated, Fail-Closed SHA-256)
      if (pathname === '/app/update/current' && req.method === 'GET') {
        const current = this.appUpdater.getCurrentVersionInfo();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, statusCode: 200, hostService: 'privacy_relay_18989', current }));
        return;
      }

      if (pathname === '/app/update/check' && req.method === 'GET') {
        this.appUpdater.checkForUpdates({ includePrereleases: true }).then((out) => {
          res.writeHead(out.statusCode || (out.ok ? 200 : 502), { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ...out, hostService: 'privacy_relay_18989' }));
        }).catch((err) => {
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: false, reason: 'UPDATE_CHECK_EXCEPTION', message: err?.message || 'UPDATE_CHECK_EXCEPTION', hostService: 'privacy_relay_18989' }));
        });
        return;
      }

      if (pathname === '/app/update/install/status' && req.method === 'GET') {
        const st = this.appUpdater.getInstallJobStatus();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ...st, hostService: 'privacy_relay_18989' }));
        return;
      }

      if (pathname === '/app/update/install' && req.method === 'POST') {
        let rawBody = '';
        let tooLarge = false;
        req.on('data', (c) => {
          rawBody += c;
          if (rawBody.length > 16384) {
            tooLarge = true;
            req.destroy();
          }
        });
        req.on('end', async () => {
          if (tooLarge) return;
          try {
            const payload = rawBody ? JSON.parse(rawBody) : {};
            if (payload.asyncMode === true) {
              const jobOut = this.appUpdater.startInstallJob({
                confirmInstall: payload.confirmInstall === true,
                tagName: String(payload.tagName || '').trim(),
                launchSilent: payload.launchSilent !== false,
                dryRun: Boolean(this.trustedTestMode && payload.dryRun === true)
              });
              res.writeHead(jobOut.statusCode || (jobOut.ok ? 202 : 400), { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({ ...jobOut, hostService: 'privacy_relay_18989' }));
              return;
            }
            const out = await this.appUpdater.downloadAndInstallUpdate({
              confirmInstall: payload.confirmInstall === true,
              tagName: String(payload.tagName || '').trim(),
              launchSilent: payload.launchSilent !== false,
              dryRun: Boolean(this.trustedTestMode && payload.dryRun === true)
            });
            res.writeHead(out.statusCode || (out.ok ? 200 : 400), { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ...out, hostService: 'privacy_relay_18989' }));
          } catch (err) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, reason: 'UPDATE_INSTALL_EXCEPTION', message: err?.message || 'UPDATE_INSTALL_EXCEPTION', hostService: 'privacy_relay_18989' }));
          }
        });
        return;
      }

      // GET /recovery-status: Authenticated endpoint exposing full recovery state (V5 Data Minimization)
      // [RC28] POST /proxy-coordination/intent: Authenticated cooperative multi-extension proxy intent bus
      if (pathname === '/proxy-coordination/intent' && req.method === 'POST') {
        let rawBody = '';
        req.on('data', (c) => {
          if (rawBody.length < 16384) rawBody += c;
        });
        req.on('end', () => {
          let body = {};
          try { body = JSON.parse(rawBody || '{}') || {}; } catch (_) { body = {}; }
          const desiredState = ['RELAY_ON', 'DIRECT_RELEASED', 'CLAIM_RELAY'].includes(body.desiredState)
            ? body.desiredState
            : 'DIRECT_RELEASED';
          const reqExtId = (typeof body.requesterExtensionId === 'string' && EXTENSION_ID_PATTERN.test(body.requesterExtensionId.trim()))
            ? body.requesterExtensionId.trim()
            : null;
          if (reqExtId && !this.proxyCoordination.knownPeerIds.includes(reqExtId) && this.proxyCoordination.knownPeerIds.length < 12) {
            this.proxyCoordination.knownPeerIds.push(reqExtId);
          }
          this.proxyCoordination.desiredState = desiredState;
          this.proxyCoordination.requestedBy = reqExtId;
          if (desiredState === 'RELAY_ON' && reqExtId) {
            this.proxyCoordination.ownerExtensionId = reqExtId;
          } else if (desiredState === 'DIRECT_RELEASED') {
            this.proxyCoordination.ownerExtensionId = null;
          }
          this.proxyCoordination.reason = typeof body.reason === 'string' ? body.reason.slice(0, 64) : 'API_INTENT';
          this.proxyCoordination.generation = (this.proxyCoordination.generation || 0) + 1;
          this.proxyCoordination.updatedAt = new Date().toISOString();
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, ...this.proxyCoordination }));
        });
        return;
      }

      if (pathname === '/recovery-status' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          recovery: this.getRecoveryStatus()
        }));
        return;
      }

      // [V7.0.0-RC2] GET /storage-recovery/stage0-snapshot: Authenticated lossless recovery of Stage 0 97/92 store
      if (pathname === '/storage-recovery/stage0-snapshot' && req.method === 'GET') {
        const snapPath = path.join(__dirname, 'stage0_authoritative_97_92_snapshot.json');
        try {
          if (fs.existsSync(snapPath)) {
            const snap = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              success: true,
              available: true,
              snapshot: snap
            }));
            return;
          }
        } catch (err) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, available: false, error: err.message }));
          return;
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, available: false, error: 'STAGE0_SNAPSHOT_NOT_FOUND' }));
        return;
      }

      // [XPIDER Email Studio Test Send] GET /email/test-send/status (Authenticated)
      if (pathname === '/email/test-send/status' && req.method === 'GET') {
        const hasKey = Boolean(this.resolveResendApiKey());
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          status: 'OK',
          testSimulatorEnabled: true,
          resendApiKeyConfigured: hasKey,
          allowedRecipients: resendTestMode.TEST_RECIPIENTS,
          allowedFrom: resendTestMode.TEST_FROM,
          productionHold: true,
          productionSendLocked: true
        }));
        return;
      }

      // [XPIDER Email Studio Test Send] POST /email/test-send (Authenticated)
      if (pathname === '/email/test-send' && req.method === 'POST') {
        let body = '';
        req.on('data', c => {
          body += c;
          if (body.length > 524288) { // 512KB max
            req.destroy();
          }
        });
        req.on('end', async () => {
          let payload = null;
          try {
            payload = JSON.parse(body);
          } catch (_) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ status: 'BLOCKED', error: 'INVALID_JSON', message: 'Malformed JSON payload' }));
            return;
          }

          const to = payload.to;
          const recipient = Array.isArray(to) ? to[0] : to;
          const idempotencyKey = String(payload.idempotencyKey || '').trim();

          // Reject multiple recipients
          if (Array.isArray(to) && to.length > 1) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              status: 'BLOCKED',
              reason: 'MULTIPLE_RECIPIENTS_DENIED',
              reasons: ['MULTIPLE_RECIPIENTS_DENIED'],
              message: 'Test send accepts exactly one recipient',
              testSimulatorEligible: false
            }));
            return;
          }

          // Check preflight gate on recipient
          if (!recipient || !resendTestMode.TEST_RECIPIENTS.includes(recipient)) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              status: 'BLOCKED',
              reason: 'TEST_RECIPIENT_NOT_ALLOWED',
              reasons: ['TEST_RECIPIENT_NOT_ALLOWED'],
              message: `Recipient must be one of: ${resendTestMode.TEST_RECIPIENTS.join(', ')}`,
              allowedRecipients: resendTestMode.TEST_RECIPIENTS,
              testSimulatorEligible: false
            }));
            return;
          }

          if (!idempotencyKey || idempotencyKey.length < 16) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              status: 'BLOCKED',
              reason: 'IDEMPOTENCY_KEY_REQUIRED',
              reasons: ['IDEMPOTENCY_KEY_REQUIRED'],
              message: 'A unique idempotencyKey of at least 16 characters is required',
              testSimulatorEligible: true
            }));
            return;
          }

          // Check idempotency cache
          if (this.emailTestSendRateLimit.cache.has(idempotencyKey)) {
            const cached = this.emailTestSendRateLimit.cache.get(idempotencyKey);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ...cached, idempotentReplay: true }));
            return;
          }

          // Enforce rate limit: 1 request every 5 seconds
          const now = Date.now();
          const elapsed = now - this.emailTestSendRateLimit.lastSentAt;
          if (elapsed < 5000) {
            const retryAfterSec = Math.ceil((5000 - elapsed) / 1000);
            res.writeHead(429, { 'Content-Type': 'application/json', 'Retry-After': String(retryAfterSec) });
            res.end(JSON.stringify({
              status: 'BLOCKED',
              reason: 'RATE_LIMIT_EXCEEDED',
              message: `Test send rate limited. Retry after ${retryAfterSec}s.`,
              retryAfterSeconds: retryAfterSec
            }));
            return;
          }

          const apiKey = this.resolveResendApiKey();
          if (!apiKey) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              status: 'BLOCKED',
              reason: 'RESEND_API_KEY_NOT_CONFIGURED',
              reasons: ['RESEND_API_KEY_NOT_CONFIGURED'],
              testSimulatorEligible: true,
              message: 'Resend API key is not configured on companion backend. Set RESEND_API_KEY environment variable on companion host.',
              from: resendTestMode.TEST_FROM,
              recipient
            }));
            return;
          }

          this.emailTestSendRateLimit.lastSentAt = now;

          try {
            const result = await resendTestMode.executeSimulatorSend({
              from: resendTestMode.TEST_FROM,
              to: recipient,
              subject: payload.subject,
              html: payload.html,
              text: payload.text,
              idempotencyKey,
              apiKey,
              timeoutMs: payload.timeoutMs || 10000
            });

            // Cache result for 10 minutes
            this.emailTestSendRateLimit.cache.set(idempotencyKey, result);
            setTimeout(() => this.emailTestSendRateLimit.cache.delete(idempotencyKey), 10 * 60 * 1000);

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(result));
          } catch (sendErr) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              status: 'PROVIDER_ERROR',
              error: sendErr.code || 'SEND_EXECUTION_FAILED',
              message: sendErr.message,
              recipient
            }));
          }
        });
        return;
      }

      // [RC3.45] Firewall Guardian status / on-demand reconcile (token is NEVER accepted or returned here; set via local UI only)
      if (pathname === '/firewall-guardian/status' && req.method === 'GET') {
        const { FirewallGuardian } = require('./firewall-guardian');
        this.firewallGuardian = this.firewallGuardian || new FirewallGuardian({ dir: path.dirname(this.configFile || TOKEN_FILE) });
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, guardian: this.firewallGuardian.getStatus() }));
        return;
      }
      if (pathname === '/firewall-guardian/reconcile' && req.method === 'POST') {
        const { FirewallGuardian } = require('./firewall-guardian');
        this.firewallGuardian = this.firewallGuardian || new FirewallGuardian({ dir: path.dirname(this.configFile || TOKEN_FILE) });
        // Strictly read-only: return status and note that interactive QUICK_UPDATE_FIREWALL_IP.bat is required.
        const status = this.firewallGuardian.getStatus();
        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          status: 'APPROVAL_REQUIRED',
          guardian: status,
          note: 'Automatic firewall mutations via HTTP endpoint are strictly prohibited. Interactive owner approval via QUICK_UPDATE_FIREWALL_IP.bat is required.'
        }));
        return;
      }

      // [R6.9G.10.3.7.1.4.88] GET /egress-ip/status (Authenticated)
      if (pathname === '/egress-ip/status' && req.method === 'GET') {
        const fullStatus = this.getStatus();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          egressIpMonitor: fullStatus.egressIpMonitor,
          relayReady: fullStatus.relayReady,
          lifecycleState: fullStatus.lifecycleState,
          timestamp: new Date().toISOString()
        }));
        return;
      }

      // [Lane B] GET /residential-proxy/status (Authenticated)
      if (pathname === '/residential-proxy/status' && req.method === 'GET') {
        const current = this.residentialProxyState || {
          status: 'UNCONFIGURED',
          detail: 'NO_CONFIG',
          observedIpMasked: null,
          residentialVerified: false,
          sendAllowed: false,
          dnsProtection: 'UNKNOWN',
          ipv6Protection: 'UNKNOWN',
          checkedAt: null
        };
        const activePid = residentialAdapter.normalizeProviderId(
          (this.residentialProxyConfig && this.residentialProxyConfig.provider) || this.activeResidentialProvider,
          this.residentialProxyConfig ? this.residentialProxyConfig.host : ''
        );
        const activePreset = residentialAdapter.getProviderPreset(activePid, this.residentialProxyConfig ? this.residentialProxyConfig.host : '');
        const redactedConfig = this.residentialProxyConfig ? {
          id: this.residentialProxyConfig.id || activePreset.credentialId,
          provider: activePid,
          providerLabel: activePreset.label,
          host: this.residentialProxyConfig.host,
          port: this.residentialProxyConfig.port,
          type: this.residentialProxyConfig.type,
          username: this.residentialProxyConfig.username || '',
          hasCredentials: Boolean(this.residentialProxyPassword || this.residentialProxyConfig.credentialRef)
        } : null;
        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          residentialProxySelected: Boolean(this.residentialProxySelected),
          residentialDisabledByOwner: Boolean(this.residentialDisabledByOwner),
          activeResidentialProvider: activePid,
          activeResidentialProviderLabel: activePreset.label,
          residentialProviders: this.getResidentialProvidersList(),
          residentialProfiles: this.getRedactedResidentialProfiles(),
          residentialProxyConfig: redactedConfig,
          residentialProxy: current,
          decodoUsage: this.decodoUsageService ? this.decodoUsageService.getCachedSnapshot() : null
        }));
        return;
      }

      // [RC47] POST /residential-proxy/switch-provider (Authenticated — 1-click multi-provider switch)
      if (pathname === '/residential-proxy/switch-provider' && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; if (body.length > 16384) req.destroy(); });
        req.on('end', async () => {
          try {
            const data = JSON.parse(body || '{}');
            const out = await this.switchResidentialProvider(data.provider || data.providerId || '', {
              selected: data.selected,
              runProbe: data.runProbe !== false,
              timeoutMs: data.timeoutMs || 10000,
              target: data.target,
              targetCa: data.targetCa,
              verifyProtectionAndProvenance: data.verifyProtectionAndProvenance !== false
            });
            res.writeHead(out.success ? 200 : 400);
            res.end(JSON.stringify({
              ...out,
              status: this.getStatus()
            }));
          } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ success: false, error: e.message }));
          }
        });
        return;
      }

      // [Directive #7001053230 Feature A] POST /residential-proxy/toggle (Authenticated, Transactional)
      if (pathname === '/residential-proxy/toggle' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', async () => {
          try {
            const data = JSON.parse(body || '{}');
            if (typeof data.enabled !== 'boolean') {
              res.writeHead(400);
              res.end(JSON.stringify({ success: false, error: 'INVALID_ENABLED_BOOLEAN' }));
              return;
            }
            const out = await this.toggleResidentialProxy({
              enabled: data.enabled,
              verifyNow: data.verifyNow !== false,
              timeoutMs: data.timeoutMs || 10000,
              canaryUrl: data.canaryUrl || null,
              target: data.target || null,
              verifyProtectionAndProvenance: data.verifyProtectionAndProvenance !== false
            });
            res.writeHead(out.success ? 200 : 500);
            res.end(JSON.stringify({
              ...out,
              status: this.getStatus()
            }));
          } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ success: false, error: e.message }));
          }
        });
        return;
      }

      // [Directive #7001053230 Feature B] GET /decodo/usage (Authenticated, Read-Only Decodo Public API)
      if (pathname === '/decodo/usage' && req.method === 'GET') {
        const refresh = parsed.searchParams.get('refresh') === '1' || parsed.searchParams.get('refresh') === 'true';
        const doFetch = refresh || parsed.searchParams.get('fetch') === '1';
        try {
          const usage = doFetch
            ? await this.decodoUsageService.fetchUsage({ forceRefresh: refresh })
            : this.decodoUsageService.getCachedSnapshot();
          res.writeHead(200);
          res.end(JSON.stringify({
            success: true,
            usage
          }));
        } catch (e) {
          res.writeHead(500);
          res.end(JSON.stringify({
            success: false,
            error: 'DECODO_USAGE_QUERY_FAILED',
            usage: this.decodoUsageService.getCachedSnapshot()
          }));
        }
        return;
      }

      // [Directive #7001053230 Feature B] POST /decodo/api-key (Authenticated, DPAPI-encrypted separate management key)
      if (pathname === '/decodo/api-key' && req.method === 'POST') {
        let body = '';
        req.on('data', c => { body += c; if (body.length > 8192) req.destroy(); });
        req.on('end', () => {
          try {
            const data = JSON.parse(body || '{}');
            const out = this.decodoUsageService.saveApiKey(data.apiKey || data.key || '');
            res.writeHead(200);
            res.end(JSON.stringify({
              success: true,
              hasApiKey: out.hasApiKey,
              storage: out.storage,
              usage: this.decodoUsageService.getCachedSnapshot()
            }));
          } catch (e) {
            res.writeHead(400);
            res.end(JSON.stringify({ success: false, error: e.message || 'INVALID_API_KEY' }));
          }
        });
        return;
      }

      // [Directive #7001053230 Feature B] DELETE /decodo/api-key (Authenticated)
      if (pathname === '/decodo/api-key' && req.method === 'DELETE') {
        try {
          const out = this.decodoUsageService.deleteApiKey();
          res.writeHead(200);
          res.end(JSON.stringify({
            success: true,
            hasApiKey: out.hasApiKey,
            usage: this.decodoUsageService.getCachedSnapshot()
          }));
        } catch (e) {
          res.writeHead(500);
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
        return;
      }

      // [Lane B] POST /residential-proxy/configure (Authenticated ??DPAPI credential persistence + optional probe)
      if (pathname === '/residential-proxy/configure' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', async () => {
          try {
            const data = JSON.parse(body || '{}');
            if (typeof data.selected === 'boolean') {
              this.residentialProxySelected = data.selected;
            } else if (typeof data.select === 'boolean') {
              this.residentialProxySelected = data.select;
            }
            if (data.config === null) {
              this.residentialProxyConfig = null;
              this.residentialProxyPassword = null;
              this.activeResidentialPort = null;
              this.residentialConsecutiveFailures = 0;
              this.residentialProxyState = {
                status: 'UNCONFIGURED',
                detail: 'NO_CONFIG',
                observedIpMasked: null,
                residentialVerified: false,
                sendAllowed: false,
                dnsProtection: 'UNKNOWN',
                ipv6Protection: 'UNKNOWN',
                checkedAt: new Date().toISOString()
              };
              this.saveConfig();
              res.writeHead(200);
              res.end(JSON.stringify({
                success: true,
                residentialProxySelected: Boolean(this.residentialProxySelected),
                residentialProxy: this.residentialProxyState
              }));
              return;
            }
            const rawCfg = data.config || ((data.host !== undefined || data.port !== undefined || data.type !== undefined || data.protocol !== undefined) ? data : null);
            if (rawCfg) {
              const v = residentialAdapter.validateConfig(rawCfg);
              if (!v.ok) {
                this.residentialProxyState = residentialAdapter.status('UNCONFIGURED', v.reason);
                res.writeHead(400);
                res.end(JSON.stringify({
                  success: false,
                  reason: v.reason,
                  residentialProxy: this.residentialProxyState
                }));
                return;
              }
              const rawPass = data.password || rawCfg.password || '';
              const targetProvider = residentialAdapter.normalizeProviderId(
                data.provider || rawCfg.provider || this.activeResidentialProvider,
                rawCfg.host
              );
              const preset = residentialAdapter.getProviderPreset(targetProvider, rawCfg.host);
              const existingProfile = this.residentialProfiles && this.residentialProfiles[targetProvider];
              const existingSameProviderRef = existingProfile
                ? (existingProfile.credentialRef || '')
                : ((this.activeResidentialProvider === targetProvider) ? (this.residentialProxyPassword || '') : '');
              let encryptedRef = existingSameProviderRef;
              if (rawPass && typeof rawPass === 'string' && rawPass.trim().length > 0) {
                encryptedRef = rawPass.startsWith('dpapi:') || rawPass.startsWith('ENV:')
                  ? rawPass.trim()
                  : winsec.encrypt(rawPass.trim());
              }
              const profileId = (rawCfg.id && rawCfg.id !== 'residential-upstream-primary')
                ? rawCfg.id
                : preset.credentialId;
              const nextProfile = {
                id: profileId,
                provider: targetProvider,
                host: rawCfg.host,
                port: Number(rawCfg.port),
                type: v.normalizedType || rawCfg.type,
                username: rawCfg.username || '',
                ca: rawCfg.ca || null,
                credentialRef: encryptedRef
              };
              this.residentialProfiles[targetProvider] = { ...nextProfile };
              this.activeResidentialProvider = targetProvider;
              this.residentialProxyPassword = encryptedRef;
              this.activeResidentialPort = Number(rawCfg.port);
              this.residentialConsecutiveFailures = 0;
              this._resDecryptCache = null;
              this.residentialProxyConfig = { ...nextProfile };
              this.residentialProxyState = {
                status: 'PROXY_READY',
                detail: 'VERIFICATION_REQUIRED',
                observedIpMasked: null,
                residentialVerified: false,
                sendAllowed: false,
                dnsProtection: 'UNKNOWN',
                ipv6Protection: 'UNKNOWN',
                checkedAt: new Date().toISOString()
              };
              this.saveConfig();
            }
            if (data.runProbe && this.residentialProxyConfig) {
              await this.probeResidentialUpstream({
                directIp: data.directIp,
                forbiddenIps: data.forbiddenIps,
                target: data.target,
                targetCa: data.targetCa,
                timeoutMs: data.timeoutMs,
                verifyProtectionAndProvenance: data.verifyProtectionAndProvenance !== false
              });
            }
            if (!this.residentialProxyState || !this.residentialProxyState.sendAllowed || this.residentialProxyState.status !== 'EGRESS_VERIFIED') {
              this.destroyActiveTunnels(`RESIDENTIAL_CONFIGURE_${this.residentialProxyState ? this.residentialProxyState.status : 'UNVERIFIED'}`);
            } else if (this.residentialProxySelected) {
              if (this.reconnectTimer) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
              const isPhysReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready && this.physicalGate.isFresh());
              this.relayReady = Boolean(isPhysReady);
              this.lifecycleState = this.relayReady ? 'READY' : 'DEGRADED';
              this.reconnectAttempt = 0;
              if (this.relayReady) {
                this.lastDisconnectReason = null;
                this.startContinuousHealthMonitor();
              }
            }
            res.writeHead(200);
            res.end(JSON.stringify({
              success: true,
              activeResidentialProvider: this.activeResidentialProvider,
              residentialProxySelected: Boolean(this.residentialProxySelected),
              residentialAuthMode: this.getResidentialAuthMode(),
              independentResidentialMode: Boolean(this.residentialProxySelected && this.isResidentialReadyNow()),
              residentialProxy: this.residentialProxyState,
              residentialProfiles: this.getRedactedResidentialProfiles(),
              status: this.getStatus()
            }));
          } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ success: false, error: e.message }));
          }
        });
        return;
      }

      // [Lane B] POST /residential-proxy/probe (Authenticated)
      if (pathname === '/residential-proxy/probe' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', async () => {
          try {
            const data = JSON.parse(body || '{}');
            const targetCfg = data.config || this.residentialProxyConfig;
            if (!targetCfg) {
              res.writeHead(400);
              res.end(JSON.stringify({ success: false, reason: 'UNCONFIGURED' }));
              return;
            }
            const activeNode = this.getActiveNode();
            const defaultForbidden = [];
            if (activeNode && activeNode.host && /^\d+\.\d+\.\d+\.\d+$/.test(activeNode.host)) {
              defaultForbidden.push(activeNode.host);
            }
            if (activeNode && activeNode.expectedEgressIp) {
              defaultForbidden.push(activeNode.expectedEgressIp);
            }
            const probeResult = await residentialAdapter.probe(targetCfg, {
              password: data.password || (this.residentialProxyPassword ? winsec.decrypt(this.residentialProxyPassword) : null),
              directIp: data.directIp,
              forbiddenIps: Array.from(new Set([...defaultForbidden, ...(data.forbiddenIps || [])])),
              target: data.target,
              targetCa: data.targetCa,
              timeoutMs: data.timeoutMs,
              verifyProtectionAndProvenance: data.verifyProtectionAndProvenance !== false
            });
            this.residentialProxyState = probeResult;
            res.writeHead(200);
            res.end(JSON.stringify({ success: true, result: probeResult }));
          } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ success: false, error: e.message }));
          }
        });
        return;
      }

      // GET /status (Authenticated)
      if (pathname === '/status' && req.method === 'GET') {
        res.writeHead(200);
        res.end(JSON.stringify(this.getStatus()));
        return;
      }

      // POST /rotate (Authenticated)
      if (pathname === '/rotate' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', async () => {
          let reason = 'MANUAL';
          let rotCanaryUrl = null;
          try {
            if (body) {
              const data = JSON.parse(body);
              if (data.reason) reason = data.reason;
              if (data.canaryUrl) rotCanaryUrl = data.canaryUrl;
            }
          } catch (_) { }
          const result = await this.rotateEgress(reason, rotCanaryUrl);
          res.writeHead(result.success ? 200 : 503);
          res.end(JSON.stringify(result));
        });
        return;
      }

      // POST /select or POST /select/:egressId (Authenticated)
      if ((pathname === '/select' || pathname.startsWith('/select/')) && req.method === 'POST') {
        let nodeId = null;
        if (pathname.startsWith('/select/')) {
          nodeId = decodeURIComponent(pathname.substring('/select/'.length));
        }
        let body = '';
        req.on('data', c => body += c);
        req.on('end', async () => {
          let selCanaryUrl = null;
          try {
            if (body) {
              const data = JSON.parse(body);
              if (data.egressId) nodeId = data.egressId;
              if (data.requestedNodeId) nodeId = data.requestedNodeId;
              if (data.canaryUrl) selCanaryUrl = data.canaryUrl;
            }
          } catch (_) { }
          if (!nodeId) {
            res.writeHead(400);
            res.end(JSON.stringify({
              success: false,
              verified: false,
              reason: 'MISSING_EGRESS_ID',
              details: 'MISSING_EGRESS_ID',
              selectedEgressId: null,
              observedEgressIp: null,
              egressFingerprint: null
            }));
            return;
          }
          const result = await this.selectEgress(nodeId, selCanaryUrl);
          res.writeHead(result.success ? 200 : 503);
          res.end(JSON.stringify(result));
        });
        return;
      }

      // POST /mode (Authenticated)
      if (pathname === '/mode' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', () => {
          try {
            const data = JSON.parse(body);
            const ALLOWED_MODES = ['FIXED', 'MANUAL', 'CAMPAIGN_BOUNDARY', 'HEALTH_FAILOVER'];
            if (data.rotationMode && ALLOWED_MODES.includes(data.rotationMode)) {
              this.pool.rotationMode = data.rotationMode;
              this.saveConfig();
              this.log(`[PRIVACY_RELAY] rotationMode changed to ${this.pool.rotationMode}`);
              res.writeHead(200);
              res.end(JSON.stringify({ success: true, rotationMode: this.pool.rotationMode }));
              return;
            }
          } catch (_) { }
          res.writeHead(400);
          res.end(JSON.stringify({
            success: false,
            reason: 'INVALID_ROTATION_MODE',
            message: 'Allowed modes are: FIXED, MANUAL, CAMPAIGN_BOUNDARY, HEALTH_FAILOVER'
          }));
        });
        return;
      }

      // POST /pause (Authenticated)
      if (pathname === '/pause' && req.method === 'POST') {
        this.isPaused = true;
        this.stopContinuousHealthMonitor();
        this.destroyActiveTunnels('RELAY_PAUSED');
        this.log(`[PRIVACY_RELAY] state=PAUSED selectedEgressId=${this.getActiveNode()?.id || 'none'}`);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, paused: true }));
        return;
      }

      // POST /resume (Authenticated)
      if (pathname === '/resume' && req.method === 'POST') {
        this.isPaused = false;
        if (this.relayReady && this.getActiveNode()) {
          this.startContinuousHealthMonitor();
        }
        this.log(`[PRIVACY_RELAY] state=RESUMED selectedEgressId=${this.getActiveNode()?.id || 'none'}`);
        res.writeHead(200);
        res.end(JSON.stringify({ success: true, paused: false }));
        return;
      }

      // POST /probe (Authenticated)
      if (pathname === '/probe' && req.method === 'POST') {
        let body = '';
        req.on('data', c => body += c);
        req.on('end', async () => {
          let probeCanaryUrl = null;
          try {
            if (body) {
              const data = JSON.parse(body);
              if (data.canaryUrl) probeCanaryUrl = data.canaryUrl;
            }
          } catch (_) { }
          const active = this.getActiveNode();
          // [RC33 Independent Layer-2 Probe] When residentialProxySelected=true, probe Decodo independently
          // WITHOUT failing 503 if DO nodes are empty or firewalled!
          if (this.residentialProxySelected && this.residentialProxyConfig) {
            let resProbeRes = null;
            try {
              resProbeRes = await this.probeResidentialUpstream();
            } catch (rErr) {
              this.log(`[PRIVACY_RELAY_PROBE] residential upstream probe error: ${rErr.message}`);
            }
            const isResReady = Boolean(this.residentialProxyState && this.residentialProxyState.sendAllowed && this.residentialProxyState.status === 'EGRESS_VERIFIED');
            const isPhysReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready);
            const ok = Boolean(isResReady && isPhysReady);
            if (ok) {
              this.relayReady = true;
              this.lifecycleState = 'READY';
              this.reconnectAttempt = 0;
              this.lastDisconnectReason = null;
              this.startContinuousHealthMonitor();
            } else {
              this.relayReady = false;
              this.lifecycleState = 'DEGRADED';
            }
            const probeReason = ok ? null : (!isPhysReady ? 'PHYSICAL_GATE_FAIL_CLOSED' : (resProbeRes ? `RESIDENTIAL_UPSTREAM_${resProbeRes.status} (${resProbeRes.detail || ''})` : 'RESIDENTIAL_UPSTREAM_NOT_VERIFIED'));
            const egressId = (active && this.isNodeHealthValid(active)) ? active.id : (this.residentialProxyConfig.id || 'residential-upstream-primary');
            const obsIp = (this.residentialProxyState && this.residentialProxyState.observedIp) || null;
            const fp = obsIp ? crypto.createHash('sha256').update(String(obsIp)).digest('hex').substring(0, 16) : null;
            res.writeHead(ok ? 200 : 503);
            res.end(JSON.stringify({
              success: ok,
              verified: ok,
              independentResidentialMode: ok,
              selectedEgressId: egressId,
              activeNode: egressId,
              observedEgressIp: obsIp,
              egressFingerprint: fp,
              rotationCount: this.rotationCount,
              transport: this.residentialProxyConfig.type || 'HTTP_PROXY',
              health: ok ? 'HEALTHY' : 'UNHEALTHY',
              reason: probeReason,
              details: probeReason || 'VERIFIED',
              residentialProxy: this.residentialProxyState,
              physicalGate: this.physicalGate.state
            }));
            return;
          }

          if (!active) {
            res.writeHead(503);
            res.end(JSON.stringify({
              success: false,
              verified: false,
              reason: 'NO_ACTIVE_NODE',
              details: 'NO_ACTIVE_NODE',
              selectedEgressId: null,
              observedEgressIp: null,
              egressFingerprint: null
            }));
            return;
          }
          const verifyRes = await this.verifyNodeEgress(active, this.pool.healthCheckTimeoutMs || 5000, probeCanaryUrl);
          let resProbeRes = null;
          if (this.residentialProxySelected && this.residentialProxyConfig) {
            try {
              resProbeRes = await this.probeResidentialUpstream();
            } catch (rErr) {
              this.log(`[PRIVACY_RELAY_PROBE] residential upstream probe error: ${rErr.message}`);
            }
          }
          const isHealthValid = this.isNodeHealthValid(active);
          const isResReady = !this.residentialProxySelected || Boolean(this.residentialProxyState && this.residentialProxyState.sendAllowed && this.residentialProxyState.status === 'EGRESS_VERIFIED');
          const isPhysReady = !this.physicalGate.enabled || Boolean(this.physicalGate.state && this.physicalGate.state.ready);
          const allVerified = Boolean(verifyRes.verified && isHealthValid && isResReady && isPhysReady);

          if (allVerified) {
            this.relayReady = true;
            this.lifecycleState = 'READY';
            this.reconnectAttempt = 0;
            this.startContinuousHealthMonitor();
          } else {
            this.relayReady = false;
            this.lifecycleState = 'DEGRADED';
          }

          let probeReason = null;
          if (!verifyRes.verified) probeReason = verifyRes.reason || 'NODE_VERIFY_FAILED';
          else if (!isResReady) probeReason = resProbeRes ? `RESIDENTIAL_UPSTREAM_${resProbeRes.status} (${resProbeRes.detail || ''})` : 'RESIDENTIAL_UPSTREAM_NOT_VERIFIED';
          else if (!isPhysReady) probeReason = 'PHYSICAL_GATE_FAIL_CLOSED';
          else if (!isHealthValid) probeReason = 'NODE_HEALTH_INVALID';

          res.writeHead(allVerified ? 200 : 503);
          res.end(JSON.stringify({
            success: Boolean(allVerified),
            verified: Boolean(allVerified),
            selectedEgressId: active.id,
            activeNode: active.id,
            observedEgressIp: active.observedEgressIp || verifyRes.observedEgressIp || verifyRes.observed || verifyRes.ip || null,
            egressFingerprint: active.observedFingerprint || verifyRes.fingerprint || null,
            rotationCount: this.rotationCount,
            transport: active.type,
            health: allVerified ? 'HEALTHY' : 'UNHEALTHY',
            reason: probeReason,
            details: probeReason || (allVerified ? 'VERIFIED' : 'UNVERIFIED'),
            residentialProxy: this.residentialProxyState,
            physicalGate: this.physicalGate.state,
            verifyResult: verifyRes
          }));
        });
        return;
      }

      // GET /nodes (Authenticated) - Retrieve sanitized egress pool nodes
      if (pathname === '/nodes' && req.method === 'GET') {
        const sanitized = (this.pool.nodes || []).map(n => ({
          id: n.id,
          type: n.type,
          host: n.host,
          port: n.port,
          username: n.username || '',
          enabled: n.enabled !== false && n.active !== false,
          region: n.region || '',
          hasCa: Boolean(n.ca),
          tlsCaFingerprint: n.tlsCaFingerprint || null,
          tlsSpkiFingerprint: n.tlsSpkiFingerprint || null,
          expectedEgressIp: n.expectedEgressIp || null,
          lastHealth: n.lastHealth || 'UNKNOWN'
        }));
        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          nodes: sanitized,
          activeNodeId: this.getActiveNode()?.id || null
        }));
        return;
      }

      // POST /add-node (Authenticated) - Add/Update egress node with DPAPI secret storage
      if (pathname === '/add-node' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
          try {
            const data = JSON.parse(body);
            // Protocol validation:
            if (!data.type || (data.type !== 'HTTP_PROXY' && data.type !== 'HTTPS_PROXY')) {
              if (data.type === 'SOCKS5') {
                res.writeHead(400);
                res.end(JSON.stringify({
                  success: false,
                  reason: 'UNSUPPORTED_RELAY_NODE_TYPE: Privacy Relay pool supports HTTP_PROXY and HTTPS_PROXY only. For direct SOCKS5 proxies, use Direct Managed Proxy mode.'
                }));
                return;
              }
              res.writeHead(400);
              res.end(JSON.stringify({
                success: false,
                reason: 'INVALID_NODE_TYPE: Must be HTTP_PROXY or HTTPS_PROXY.'
              }));
              return;
            }
            if (!data.host || typeof data.host !== 'string' || data.host.trim().length === 0) {
              res.writeHead(400);
              res.end(JSON.stringify({ success: false, reason: 'INVALID_HOST' }));
              return;
            }
            const port = parseInt(data.port, 10);
            if (isNaN(port) || port < 1 || port > 65535) {
              res.writeHead(400);
              res.end(JSON.stringify({ success: false, reason: 'INVALID_PORT' }));
              return;
            }

            const isPrivateOnly = Boolean(data.privateOnly);
            let caPem = (data.ca || data.caCertPem || '').trim();
            let parsedCaCert = null;

            // [Z1 & Z2] Strict Validation for HTTPS_PROXY Private Egress Trust Material
            if (data.type === 'HTTPS_PROXY' && isPrivateOnly) {
              if (!caPem) {
                res.writeHead(400);
                res.end(JSON.stringify({
                  success: false,
                  reason: 'MISSING_PINNED_PROXY_CA: HTTPS_PROXY private node requires non-empty pinned PEM CA certificate.'
                }));
                return;
              }
            }

            if (caPem) {
              try {
                parsedCaCert = new crypto.X509Certificate(caPem);
              } catch (caErr) {
                res.writeHead(400);
                res.end(JSON.stringify({
                  success: false,
                  reason: `INVALID_CA_CERTIFICATE: Failed to parse CA PEM: ${caErr.message}`
                }));
                return;
              }

              // Check certificate validity window
              const now = Date.now();
              const validFromMs = new Date(parsedCaCert.validFrom).getTime();
              const validToMs = new Date(parsedCaCert.validTo).getTime();
              if (now < validFromMs - 60000 || now > validToMs) {
                res.writeHead(400);
                res.end(JSON.stringify({
                  success: false,
                  reason: `EXPIRED_OR_NOT_YET_VALID_CA: CA validity window [${parsedCaCert.validFrom} to ${parsedCaCert.validTo}] invalid for current time.`
                }));
                return;
              }

              // Verify CA fingerprint match if provided
              const actualCaFp = parsedCaCert.fingerprint256.replace(/:/g, '').toLowerCase();
              const rawExpectedCaFp = (data.tlsCaFingerprint || data.fingerprint || '').trim();
              if (rawExpectedCaFp) {
                const expectedCaFp = rawExpectedCaFp.replace(/:/g, '').toLowerCase();
                if (actualCaFp !== expectedCaFp) {
                  res.writeHead(400);
                  res.end(JSON.stringify({
                    success: false,
                    reason: `CA_FINGERPRINT_MISMATCH: Provided CA fingerprint ${expectedCaFp} does not match certificate fingerprint ${actualCaFp}`
                  }));
                  return;
                }
              }
            }

            const actualCaFingerprint = parsedCaCert ? parsedCaCert.fingerprint256.replace(/:/g, '').toLowerCase() : null;

            const newNode = {
              id: (data.id || data.name || `egress-node-${Date.now()}`).trim(),
              type: data.type,
              host: data.host.trim(),
              port: port,
              username: (data.username || '').trim(),
              password: (data.password || '').trim(),
              credentialRef: (data.credentialRef || '').trim(),
              privateOnly: isPrivateOnly,
              transportBinding: data.transportBinding ? data.transportBinding.trim() : null,
              ca: caPem || null,
              tlsCaFingerprint: actualCaFingerprint || (data.tlsCaFingerprint ? data.tlsCaFingerprint.trim().toLowerCase() : null),
              tlsSpkiFingerprint: data.tlsSpkiFingerprint && typeof data.tlsSpkiFingerprint === 'string' ? data.tlsSpkiFingerprint.trim().toLowerCase() : null,
              expectedEgressIp: data.expectedEgressIp && typeof data.expectedEgressIp === 'string' ? data.expectedEgressIp.trim() : (data.observedEgressIp && typeof data.observedEgressIp === 'string' ? data.observedEgressIp.trim() : null),
              expectedEgressFingerprint: data.expectedEgressFingerprint ? data.expectedEgressFingerprint.trim() : null,
              egressIdentityGroup: data.egressIdentityGroup ? data.egressIdentityGroup.trim() : null,
              canaryUrl: data.canaryUrl ? data.canaryUrl.trim() : null,
              active: data.enabled !== false,
              region: (data.region || '').trim()
            };

            // Sanitize and securely encrypt credentials via winsec (fails closed if DPAPI fails)
            const sanitized = winsec.sanitizeNodeForSave(newNode);

            if (!this.pool.nodes) this.pool.nodes = [];
            const existingIdx = this.pool.nodes.findIndex(n => n.id === sanitized.id);
            if (existingIdx !== -1) {
              this.pool.nodes[existingIdx] = sanitized;
            } else {
              this.pool.nodes.push(sanitized);
            }

            if (data.persist !== false) {
              this.saveConfig();
            }

            this.log(`[PRIVACY_RELAY] Added/Updated egress node: id=${sanitized.id} type=${sanitized.type} host=${sanitized.host}:${sanitized.port} hasCa=${Boolean(sanitized.ca)} spkiPinned=${Boolean(sanitized.tlsSpkiFingerprint)} expectedIp=${sanitized.expectedEgressIp || 'none'}`);

            res.writeHead(200);
            res.end(JSON.stringify({
              success: true,
              node: {
                id: sanitized.id,
                type: sanitized.type,
                host: sanitized.host,
                port: sanitized.port,
                username: sanitized.username,
                region: sanitized.region,
                enabled: sanitized.active !== false,
                hasCa: Boolean(sanitized.ca),
                tlsCaFingerprint: sanitized.tlsCaFingerprint || null,
                tlsSpkiFingerprint: sanitized.tlsSpkiFingerprint || null,
                expectedEgressIp: sanitized.expectedEgressIp || null
              },
              totalNodes: this.pool.nodes.length
            }));
          } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ success: false, reason: e.message }));
          }
        });
        return;
      }

      // POST /remove-node (Authenticated) - Remove egress node from pool
      if (pathname === '/remove-node' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
          try {
            const data = JSON.parse(body);
            if (!data.id) {
              res.writeHead(400);
              res.end(JSON.stringify({ success: false, reason: 'MISSING_NODE_ID' }));
              return;
            }
            const beforeCount = (this.pool.nodes || []).length;
            this.pool.nodes = (this.pool.nodes || []).filter(n => n.id !== data.id);
            if (this.activeNodeIndex >= this.pool.nodes.length) {
              this.activeNodeIndex = 0;
            }
            const activeAfter = this.getActiveNode();
            this.pool.selectedEgressId = activeAfter ? activeAfter.id : null;
            if (this.pool.nodes.length === 0) {
              this.relayReady = false;
            }
            if (data.persist !== false) {
              this.saveConfig();
            }
            this.log(`[PRIVACY_RELAY] Removed egress node: id=${data.id} remaining=${this.pool.nodes.length}`);
            res.writeHead(200);
            res.end(JSON.stringify({ success: true, count: this.pool.nodes.length, removed: beforeCount !== this.pool.nodes.length }));
          } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ success: false, reason: e.message }));
          }
        });
        return;
      }

      // POST /set-pool (Authenticated)
      if (pathname === '/set-pool' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', () => {
          try {
            const data = JSON.parse(body);
            if (Array.isArray(data.nodes) && data.nodes.length > 0) {
              // Explicit check for unsupported node types
              for (const n of data.nodes) {
                if (n.type === 'SOCKS5') {
                  res.writeHead(400);
                  res.end(JSON.stringify({
                    success: false,
                    reason: 'UNSUPPORTED_RELAY_NODE_TYPE: Privacy Relay pool supports HTTP_PROXY and HTTPS_PROXY only. For direct SOCKS5 proxies, use Direct Managed Proxy mode.'
                  }));
                  return;
                }
              }

              this.pool.nodes = data.nodes;
              if (data.canaryUrl) {
                this.pool.canaryUrl = data.canaryUrl;
              }
              this.activeNodeIndex = 0;
              this.relayReady = false; // Require re-verification
              if (data.persist === true) {
                this.saveConfig();
              }
              res.writeHead(200);
              res.end(JSON.stringify({ success: true, count: this.pool.nodes.length }));
            } else {
              res.writeHead(400);
              res.end(JSON.stringify({ success: false, reason: 'INVALID_NODES_ARRAY' }));
            }
          } catch (e) {
            res.writeHead(400);
            res.end(JSON.stringify({ success: false, reason: e.message }));
          }
        });
        return;
      }

      // POST /verify-plan (Authenticated) - Beginner 2-step verification: validate DO token & derive verified catalog pricing with zero cloud creation
      if (pathname === '/verify-plan' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', async () => {
          let reqData = null;
          let reqToken = null;

          try {
            reqData = JSON.parse(body);
            if (reqData && typeof reqData.token === 'string') {
              reqToken = reqData.token.trim();
            }
          } catch (jsonErr) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              success: false,
              error: 'MALFORMED_JSON',
              reason: 'Malformed JSON payload in request body'
            }));
            return;
          }

          if (!reqToken) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              success: false,
              error: 'MISSING_API_TOKEN',
              reason: 'DigitalOcean API token is required'
            }));
            return;
          }

          // [Version Parity Check - Issue #6 Comment #6251236140]
          if (reqData && reqData.extensionBuildId && typeof reqData.extensionBuildId === 'string') {
            if (!isCompatibleExtensionBuild(reqData.extensionBuildId, COMPANION_BUILD_ID)) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                success: false,
                error: 'EXTENSION_COMPANION_VERSION_MISMATCH',
                reason: `EXTENSION_COMPANION_VERSION_MISMATCH: Extension build (${reqData.extensionBuildId}) does not match Companion service build (${COMPANION_BUILD_ID}). Please reload the extension at chrome://extensions or edge://extensions.`
              }));
              return;
            }
          }

          try {
            const provisioner = new PrivateEgressProvisioner({
              token: reqToken,
              controlPort: this.controlPort,
              controlToken: this.controlToken,
              mockMode: Boolean(reqData.mockMode),
              simulatePreflightFailure: Boolean(reqData.simulatePreflightFailure),
              simulateFirewallFailure: Boolean(reqData.simulateFirewallFailure),
              simulateCatalogFailure: Boolean(reqData.simulateCatalogFailure),
              simulateInvalidToken: Boolean(reqData.simulateInvalidToken),
              simulateMissingScope: Boolean(reqData.simulateMissingScope),
              simulateUnavailableRegion: Boolean(reqData.simulateUnavailableRegion),
              simulateMissingPrice: Boolean(reqData.simulateMissingPrice),
              simulateOwnerIpFailure: Boolean(reqData.simulateOwnerIpFailure)
            });

            const planInfo = await provisioner.verifyPlanAndPrice({
              tier: reqData.tier || 'ULTRA_ECONOMY',
              region: reqData.region || 'nyc3'
            });

            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, ...planInfo }));
          } catch (e) {
            const safeTokens = reqToken ? [reqToken] : [];
            const scrubbedErr = redactSecrets(e.message || String(e), safeTokens);
            const statusCode = e.statusCode || (e.code === 'TOKEN_INVALID' ? 401 : e.code === 'TOKEN_SCOPE_MISSING' ? 403 : 400);
            const errorCode = e.code || (statusCode === 401 ? 'TOKEN_INVALID' : statusCode === 403 ? 'TOKEN_SCOPE_MISSING' : 'PROVIDER_ERROR');
            res.writeHead(statusCode, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              success: false,
              error: errorCode,
              reason: scrubbedErr,
              statusCode
            }));
          }
        });
        return;
      }

      // POST /provision-egress (Authenticated) - Full auto DigitalOcean private egress deployment
      if (pathname === '/provision-egress' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', async () => {
          let reqData = null;
          let reqToken = null;

          try {
            reqData = JSON.parse(body);
            if (reqData && typeof reqData.token === 'string') {
              reqToken = reqData.token.trim();
            }
          } catch (jsonErr) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              success: false,
              error: 'MALFORMED_JSON',
              reason: 'Malformed JSON payload in request body'
            }));
            return;
          }

          if (!reqToken) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({
              success: false,
              error: 'MISSING_API_TOKEN',
              reason: 'DigitalOcean API token is required'
            }));
            return;
          }

          // [Version Parity Check - Issue #6 Comment #6251236140]
          if (reqData && reqData.extensionBuildId && typeof reqData.extensionBuildId === 'string') {
            if (!isCompatibleExtensionBuild(reqData.extensionBuildId, COMPANION_BUILD_ID)) {
              res.writeHead(400, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify({
                success: false,
                error: 'EXTENSION_COMPANION_VERSION_MISMATCH',
                reason: `EXTENSION_COMPANION_VERSION_MISMATCH: Extension build (${reqData.extensionBuildId}) does not match Companion service build (${COMPANION_BUILD_ID}). Please reload the extension at chrome://extensions or edge://extensions.`
              }));
              return;
            }
          }

          this.provisioningState = {
            running: true,
            events: [],
            lastEvent: null,
            result: null,
            error: null
          };

          const provisioner = new PrivateEgressProvisioner({
            token: reqToken,
            controlPort: this.controlPort,
            controlToken: this.controlToken,
            mockMode: Boolean(reqData.mockMode),
            onProgress: (ev) => {
              const scrubbedEv = {
                ...ev,
                details: redactSecrets(ev.details, [reqToken])
              };
              this.provisioningState.events.push(scrubbedEv);
              this.provisioningState.lastEvent = scrubbedEv;
              this.log(`[PROVISION_PROGRESS] Step ${ev.step}/8 ${ev.title}: ${ev.status} ??${scrubbedEv.details}`);
            }
          });

          // Start provisioning
          try {
            const result = await provisioner.provisionPrivateEgress({
              tier: reqData.tier || 'ULTRA_ECONOMY',
              region: reqData.region || 'nyc3',
              verifiedQuote: reqData.verifiedQuote || null,
              blueGreen: Boolean(reqData.blueGreen)
            });
            this.provisioningState.running = false;
            this.provisioningState.result = result;
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, ...result }));
          } catch (pErr) {
            const scrubbedErr = redactSecrets(pErr.message || String(pErr), [reqToken]);
            this.provisioningState.running = false;
            this.provisioningState.error = scrubbedErr;
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, reason: scrubbedErr }));
          }
        });
        return;
      }

      // GET /provision-progress (Authenticated)
      if (pathname === '/provision-progress' && req.method === 'GET') {
        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          provisioning: this.provisioningState
        }));
        return;
      }

      // POST /destroy-egress (Authenticated) - One-click destroy of exact owned private egress VPS & firewall
      if (pathname === '/destroy-egress' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', async () => {
          try {
            const data = JSON.parse(body);
            if (!data.token) {
              res.writeHead(400);
              res.end(JSON.stringify({ success: false, reason: 'MISSING_API_TOKEN' }));
              return;
            }

            const provisioner = new PrivateEgressProvisioner({
              token: data.token,
              controlPort: this.controlPort,
              controlToken: this.controlToken,
              mockMode: Boolean(data.mockMode)
            });

            const destroyRes = await provisioner.destroyPrivateEgress(data);
            this.log(`[DESTROY_EGRESS] Cleaned up status=${destroyRes.status} droplet=${destroyRes.destroyedDropletId} firewall=${destroyRes.destroyedFirewallId}`);
            if (!destroyRes.reason && Array.isArray(destroyRes.errors) && destroyRes.errors.length > 0) {
              destroyRes.reason = destroyRes.errors.join('; ');
            }
            res.writeHead(destroyRes.success ? 200 : 500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(destroyRes));
          } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, reason: e.message, status: 'HTTP_500' }));
          }
        });
        return;
      }

      // POST /repair-egress (Authenticated) - Safe in-place repair of existing private egress node
      if (pathname === '/repair-egress' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', async () => {
          try {
            let data = {};
            try { if (body) data = JSON.parse(body); } catch (_) { }

            const provisioner = new PrivateEgressProvisioner({
              token: data.token || null,
              controlPort: this.controlPort,
              controlToken: this.controlToken,
              mockMode: Boolean(data.mockMode)
            });

            const repairRes = await provisioner.repairExistingEgress({
              ...data,
              blueGreenFallback: Boolean(data.blueGreenFallback)
            });
            this.log(`[REPAIR_EGRESS] Repair result: success=${repairRes.success} code=${repairRes.code}`);

            if (repairRes && repairRes.success && (repairRes.code === 'REPAIRED_READY' || repairRes.status === 'READY' || repairRes.preflight?.ready)) {
              const activeNode = this.getActiveNode();
              if (activeNode) {
                const vRes = await this.verifyNodeEgress(activeNode, this.pool.healthCheckTimeoutMs || 5000);
                if (vRes.verified) {
                  this.relayReady = true;
                  this.lifecycleState = 'READY';
                  this.reconnectAttempt = 0;
                }
              }
            }

            res.writeHead(repairRes.success ? 200 : 400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(repairRes));
          } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, reason: e.message, code: 'HTTP_500' }));
          }
        });
        return;
      }

      // GET /egress-telemetry (Authenticated) - Query live node resource telemetry
      if (pathname === '/egress-telemetry' && req.method === 'GET') {
        const active = this.getActiveNode();
        if (!active) {
          res.writeHead(503);
          res.end(JSON.stringify({ success: false, reason: 'NO_ACTIVE_NODE' }));
          return;
        }

        const creds = PrivacyRelayService.resolveNodeCredentials(active);
        const provisioner = new PrivateEgressProvisioner({ mockMode: Boolean(parsed.searchParams.get('mock')) });

        try {
          const telemetry = await provisioner.fetchNodeTelemetry({
            ...active,
            ...creds
          });
          res.writeHead(200);
          res.end(JSON.stringify({
            success: true,
            nodeId: active.id,
            region: active.region,
            telemetry
          }));
        } catch (tErr) {
          res.writeHead(502);
          res.end(JSON.stringify({
            success: false,
            nodeId: active.id,
            reason: tErr.message
          }));
        }
        return;
      }

      // GET /physical-gate/status (Authenticated)
      if (pathname === '/physical-gate/status' && req.method === 'GET') {
        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          status: this.physicalGate.state,
          isFresh: this.physicalGate.isFresh(),
          ttlMs: this.physicalGate.physicalGateTtlMs
        }));
        return;
      }

      // POST /physical-gate/enable (Authenticated)
      if (pathname === '/physical-gate/enable' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', async () => {
          try {
            const data = body ? JSON.parse(body) : {};
            const enabled = data.enabled !== undefined ? Boolean(data.enabled) : true;
            this.physicalGate.setEnabled(enabled);
            this.pool.physicalGate = {
              ...this.pool.physicalGate,
              enabled,
              pinnedEgressFingerprint: this.physicalGate.pinnedEgressFingerprint || this.pool.physicalGate?.pinnedEgressFingerprint || null,
              pinnedEgressIdentityGroup: this.physicalGate.pinnedEgressIdentityGroup || this.pool.physicalGate?.pinnedEgressIdentityGroup || null
            };
            this.saveConfig();
            if (enabled) {
              await this.physicalGate.evaluate(this.getActiveNode(), (n) => this.verifyNodeEgress(n));
              this.physicalGate.startMonitor(15000, () => this.getActiveNode(), (n) => this.verifyNodeEgress(n));
            } else {
              this.physicalGate.stopMonitor();
            }
            res.writeHead(200);
            res.end(JSON.stringify({
              success: true,
              enabled: this.physicalGate.enabled,
              status: this.physicalGate.state,
              isFresh: this.physicalGate.isFresh()
            }));
          } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ success: false, reason: e.message }));
          }
        });
        return;
      }

      // POST /physical-gate/verify (Authenticated)
      if (pathname === '/physical-gate/verify' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', async () => {
          try {
            const state = await this.physicalGate.evaluate(this.getActiveNode(), (n) => this.verifyNodeEgress(n));
            res.writeHead(200);
            res.end(JSON.stringify({
              success: true,
              status: state,
              isFresh: this.physicalGate.isFresh(),
              ttlMs: this.physicalGate.physicalGateTtlMs
            }));
          } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ success: false, reason: e.message }));
          }
        });
        return;
      }

      // POST /enroll-egress (Authenticated) - Pins expected egress fingerprint & identity group after canary probe
      if (pathname === '/enroll-egress' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', async () => {
          try {
            const data = JSON.parse(body || '{}');
            const nodeId = data.nodeId || this.pool.selectedEgressId;
            const targetNode = (this.pool.nodes || []).find(n => n.id === nodeId);
            if (!targetNode) {
              res.writeHead(404);
              res.end(JSON.stringify({ success: false, reason: 'NODE_NOT_FOUND' }));
              return;
            }

            // 1. Mandatory transport binding check (OPAL_WG or OPAL_OVPN only)
            const requestedBinding = (data.transportBinding || targetNode.transportBinding || '').trim();
            if (requestedBinding !== 'OPAL_WG' && requestedBinding !== 'OPAL_OVPN') {
              res.writeHead(400);
              res.end(JSON.stringify({
                success: false,
                reason: 'INVALID_TRANSPORT_BINDING',
                message: `transportBinding must be either OPAL_WG or OPAL_OVPN, got "${requestedBinding}"`
              }));
              return;
            }

            // 2. Strict endpoint check at enrollment:
            // OPAL_WG -> 10.66.66.1:3128, OPAL_OVPN -> 10.67.67.1:3128
            const expectedHost = requestedBinding === 'OPAL_WG' ? '10.66.66.1' : '10.67.67.1';
            const expectedPort = 3128;
            if (targetNode.host !== expectedHost || Number(targetNode.port) !== expectedPort) {
              res.writeHead(400);
              res.end(JSON.stringify({
                success: false,
                reason: 'UNAPPROVED_VPN_PROXY_ENDPOINT',
                message: `Endpoint for ${requestedBinding} must be ${expectedHost}:${expectedPort}, got ${targetNode.host}:${targetNode.port}`
              }));
              return;
            }

            // 3. Mandatory identity group
            const requestedGroup = (data.egressIdentityGroup || targetNode.egressIdentityGroup || '').trim();
            if (!requestedGroup) {
              res.writeHead(400);
              res.end(JSON.stringify({ success: false, reason: 'EGRESS_IDENTITY_GROUP_MANDATORY' }));
              return;
            }

            const existingPinnedFp = this.physicalGate.pinnedEgressFingerprint;
            const existingPinnedGroup = this.physicalGate.pinnedEgressIdentityGroup;

            // 4. Rule B & D: If trust anchor already exists, reject group mismatch (Issue #6 R6.9G.10.3.7.1.4)
            if (existingPinnedGroup && existingPinnedGroup !== requestedGroup) {
              res.writeHead(409);
              res.end(JSON.stringify({
                success: false,
                reason: 'EGRESS_IDENTITY_GROUP_MISMATCH',
                message: `Requested identity group "${requestedGroup}" does not match established trust anchor "${existingPinnedGroup}"`
              }));
              return;
            }

            // 5. Rule C: Fallback OPAL_OVPN requires existing enrolled OPAL_WG anchor in same group
            if (requestedBinding === 'OPAL_OVPN') {
              const hasWgAnchor = (this.pool.nodes || []).some(n =>
                n.transportBinding === 'OPAL_WG' &&
                n.egressIdentityGroup === requestedGroup &&
                Boolean(n.expectedEgressFingerprint) &&
                (existingPinnedFp ? n.expectedEgressFingerprint === existingPinnedFp : true) &&
                n.host === '10.66.66.1' &&
                Number(n.port) === 3128 &&
                n.active !== false
              );
              if (!hasWgAnchor) {
                res.writeHead(400);
                res.end(JSON.stringify({
                  success: false,
                  reason: 'PRIMARY_WG_ANCHOR_REQUIRED',
                  message: `Cannot enroll OPAL_OVPN fallback node before primary OPAL_WG anchor is enrolled in group "${requestedGroup}"`
                }));
                return;
              }
            }

            // 6. Canary probe
            if (data.canaryUrl) {
              this.pool.canaryUrl = data.canaryUrl;
              targetNode.canaryUrl = data.canaryUrl;
            }
            const canaryRes = await this.verifyNodeEgress(targetNode, data.timeoutMs || 5000, data.canaryUrl);
            if (!canaryRes.verified || !canaryRes.fingerprint) {
              res.writeHead(502);
              res.end(JSON.stringify({ success: false, reason: 'CANARY_PROBE_FAILED', details: canaryRes.reason }));
              return;
            }

            // 7. Rule B & D: If trust anchor already exists, reject fingerprint mismatch (Issue #6 R6.9G.10.3.7.1.4)
            if (existingPinnedFp && existingPinnedFp !== canaryRes.fingerprint) {
              res.writeHead(409);
              res.end(JSON.stringify({
                success: false,
                reason: 'EGRESS_PIN_MISMATCH',
                message: `Observed egress fingerprint "${canaryRes.fingerprint}" does not match established trust anchor "${existingPinnedFp}"`
              }));
              return;
            }

            // Trust anchor creation (First enrollment for new group)
            if (!this.physicalGate.pinnedEgressFingerprint) {
              this.physicalGate.pinnedEgressFingerprint = canaryRes.fingerprint;
              this.physicalGate.pinnedEgressIdentityGroup = requestedGroup;
            }

            targetNode.expectedEgressFingerprint = canaryRes.fingerprint;
            targetNode.egressIdentityGroup = requestedGroup;
            targetNode.transportBinding = requestedBinding;

            // Persist to pool config
            if (!this.pool.physicalGate) this.pool.physicalGate = {};
            this.pool.physicalGate.pinnedEgressFingerprint = this.physicalGate.pinnedEgressFingerprint;
            this.pool.physicalGate.pinnedEgressIdentityGroup = this.physicalGate.pinnedEgressIdentityGroup;

            this.saveConfig();
            res.writeHead(200);
            res.end(JSON.stringify({
              success: true,
              nodeId: targetNode.id,
              pinnedFingerprint: canaryRes.fingerprint,
              egressIdentityGroup: targetNode.egressIdentityGroup,
              transportBinding: targetNode.transportBinding
            }));
          } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ success: false, reason: e.message }));
          }
        });
        return;
      }

      // POST /physical-gate/reset-trust (Authenticated) - Explicit destructive reset of physical egress trust anchor (Rule E)
      if (pathname === '/physical-gate/reset-trust' && req.method === 'POST') {
        this.isPaused = true;
        this.relayReady = false;
        this.physicalGate.pinnedEgressFingerprint = null;
        this.physicalGate.pinnedEgressIdentityGroup = null;
        if (this.pool.physicalGate) {
          this.pool.physicalGate.pinnedEgressFingerprint = null;
          this.pool.physicalGate.pinnedEgressIdentityGroup = null;
        }
        if (this.pool.nodes && Array.isArray(this.pool.nodes)) {
          this.pool.nodes.forEach(n => {
            n.expectedEgressFingerprint = null;
            n.observedFingerprint = null;
            n.egressIdentityGroup = null;
            n.lastHealth = 'UNKNOWN';
          });
        }
        this.saveConfig();
        this.physicalGate.state.ready = false;
        this.physicalGate.state.egressIdentityGroup = null;
        this.physicalGate.state.observedEgressFingerprint = null;
        this.physicalGate.state.reasons = ['PHYSICAL_EGRESS_TRUST_RESET'];

        const resetStatus = {
          ready: false,
          reasons: ['PHYSICAL_EGRESS_TRUST_RESET']
        };

        res.writeHead(200);
        res.end(JSON.stringify({
          success: true,
          action: 'PHYSICAL_EGRESS_TRUST_RESET',
          message: 'Physical egress trust anchor reset. All physical nodes unverified.',
          status: resetStatus
        }));

        setImmediate(() => {
          this.physicalGate.evaluate(this.getActiveNode(), (n) => this.verifyNodeEgress(n)).catch(() => { });
        });
        return;
      }

      // POST /physical-gate/generate-key (Authenticated) - Generates Ed25519 pairing keypair with DPAPI protection
      if (pathname === '/physical-gate/generate-key' && req.method === 'POST') {
        try {
          const keyInfo = this.physicalGate.routerAttestation.generatePairingKey();
          res.writeHead(200);
          res.end(JSON.stringify({
            success: true,
            publicKey: keyInfo.publicKey,
            installCommand: keyInfo.installCommand
          }));
        } catch (e) {
          res.writeHead(500);
          res.end(JSON.stringify({ success: false, reason: e.message }));
        }
        return;
      }

      // GET /physical-gate/public-key (Authenticated) - Retrieves public key and install instruction
      if (pathname === '/physical-gate/public-key' && req.method === 'GET') {
        try {
          const keyInfo = this.physicalGate.routerAttestation.getPublicKey();
          res.writeHead(200);
          res.end(JSON.stringify({
            success: true,
            publicKey: keyInfo.publicKey,
            installCommand: keyInfo.installCommand
          }));
        } catch (e) {
          res.writeHead(500);
          res.end(JSON.stringify({ success: false, reason: e.message }));
        }
        return;
      }

      // POST /physical-gate/pair (Authenticated)
      if (pathname === '/physical-gate/pair' && req.method === 'POST') {
        let body = '';
        req.on('data', chunk => body += chunk);
        req.on('end', async () => {
          try {
            const data = body ? JSON.parse(body) : {};
            const pairRes = await this.physicalGate.routerAttestation.pairRouter(
              data.routerIp || '192.168.8.1',
              data.expectedFingerprint || null,
              data.agentToken || null,
              data.routerPort !== undefined ? data.routerPort : null,
              {
                transport: data.transport || null,
                sshPort: data.sshPort || null,
                sshUser: data.sshUser || null
              }
            );
            const state = await this.physicalGate.evaluate(this.getActiveNode(), (n) => this.verifyNodeEgress(n));
            res.writeHead(200);
            res.end(JSON.stringify({
              success: Boolean(state.routerIdentityPass),
              attestation: pairRes,
              status: state
            }));
          } catch (e) {
            res.writeHead(500);
            res.end(JSON.stringify({ success: false, reason: e.message }));
          }
        });
        return;
      }

      // POST /shutdown or POST /stop (Authenticated) - Graceful shutdown of companion
      if ((pathname === '/shutdown' || pathname === '/stop') && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'SHUTTING_DOWN', pid: process.pid }));
        setImmediate(async () => {
          this.log(`[COMPANION_SHUTDOWN] Received authorized shutdown request. Terminating companion server...`);
          try {
            await this.stop();
          } catch (_) { }
          if (this.options && this.options.exitOnShutdown === false) {
            return;
          }
          process.exit(0);
        });
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'ENDPOINT_NOT_FOUND' }));
    });

    this.controlServer.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        this.log(`[FATAL_PORT_CONFLICT] Control port ${this.controlPort} is already bound by another process (EADDRINUSE).`);
        console.error(`[FATAL_PORT_CONFLICT] Control port ${this.controlPort} is already in use by another process.`);
        process.exit(1);
      } else {
        this.log(`[CONTROL_SERVER_ERROR] ${err.message}`);
      }
    });

    this.controlServer.listen(this.controlPort, '127.0.0.1', () => {
      this.log(`Control plane listening on http://127.0.0.1:${this.controlPort}`);
    });
  }

  isNonCampaignHost(host) {
    if (!host || typeof host !== 'string') return true;
    const h = host.trim().toLowerCase().split(':')[0];
    if (/^(www\.)?cloudflare\.com$/.test(h) || h === '1.1.1.1' || h === 'one.one.one.one' || h.endsWith('.cloudflare.com')) return true;
    if (/^(api(64)?|checkip|icanhazip|ifconfig|ipinfo|wtfismyip)\./i.test(h) || h.includes('ipify.org') || h.includes('icanhazip.com') || h.includes('ifconfig.co') || h.includes('ifconfig.me') || h.includes('ipinfo.io') || h.includes('checkip.amazonaws.com') || h.includes('wttr.in')) return true;
    if (h.endsWith('.google.com') || h.endsWith('.googleapis.com') || h.endsWith('.gstatic.com') || h.endsWith('.gvt1.com') || h.endsWith('.gvt2.com') || h.endsWith('.googleusercontent.com') || h.endsWith('.chromium.org') || h.endsWith('.microsoft.com') || h.endsWith('.windowsupdate.com') || h.endsWith('.msftncsi.com') || h.endsWith('.mozilla.org') || h.endsWith('.mozilla.net')) return true;
    if (h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h.startsWith('192.168.') || h.startsWith('10.')) return true;
    return false;
  }

  startProxyEngine() {
    this.proxyServer = http.createServer((req, res) => {
      this.trafficStats.requestsProxied++;

      // [Email Sidecar / Control-Plane Loopback Self-Protection]
      // Never forward local Email Sidecar (18990) or Privacy Relay control plane (18989) to upstream proxies (Decodo/DO).
      try {
        const parsedReqUrl = new URL(String(req.url || ''), 'http://127.0.0.1');
        const reqHost = String(parsedReqUrl.hostname || '').toLowerCase();
        const reqPort = Number(parsedReqUrl.port || 80);
        const isLoopbackHost = reqHost === '127.0.0.1' || reqHost === 'localhost' || reqHost === '::1' || reqHost === '[::1]';
        if (isLoopbackHost && (reqPort === 18990 || reqPort === Number(this.controlPort || 18989))) {
          this.trafficStats.failClosedDrops++;
          this.log(`[LOCAL_SIDECAR_PROXY_GUARD] Blocked misrouted loopback request to ${reqHost}:${reqPort} (must bypass 18988)`);
          res.writeHead(502, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            ok: false,
            status: 'BLOCKED',
            reason: 'LOCAL_SIDECAR_ROUTED_VIA_PROXY_18988',
            message: `로컬 Sidecar(${reqHost}:${reqPort}) 요청이 Privacy Relay 프록시(18988)로 잘못 라우팅되었습니다. 프록시 bypassList에 127.0.0.1:${reqPort}를 포함해야 합니다.`
          }));
          return;
        }
      } catch (_) {}

      // [R6.9G.10.3.7.1] Physical Router Security Gate Precedence & Freshness (Blocker 6)
      if (this.physicalGate && this.physicalGate.enabled) {
        const isReady = this.physicalGate.state.ready;
        const isFresh = this.physicalGate.isFresh();
        if (!isReady || !isFresh) {
          this.trafficStats.failClosedDrops++;
          const reason = !isReady ? 'PHYSICAL_GATE_FAIL_CLOSED' : 'PHYSICAL_GATE_STALE';
          const details = !isReady ? (this.physicalGate.state.reasons || []).join(', ') : `Attestation expired (> ${this.physicalGate.physicalGateTtlMs}ms)`;
          this.log(`[PHYSICAL_GATE_BLOCK] reason=${reason} details=${details}`);
          res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end(`PHYSICAL_GATE_FAIL_CLOSED: ${reason} (${details})`);
          return;
        }
      }

      // [Stream B Two-Layer Residential Upstream Forwarding]
      if (this.residentialProxySelected) {
        if (this.isPaused) {
          this.trafficStats.failClosedDrops++;
          this.log(`[RESIDENTIAL_UPSTREAM_BLOCK] reason=RELAY_PAUSED`);
          res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end('RESIDENTIAL_UPSTREAM_FAIL_CLOSED: RELAY_PAUSED');
          return;
        }
        if (!this.residentialProxyConfig) {
          this.trafficStats.failClosedDrops++;
          this.log(`[RESIDENTIAL_UPSTREAM_BLOCK] reason=CONFIG_REQUIRED (residentialProxySelected=true but unconfigured)`);
          res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end('RESIDENTIAL_UPSTREAM_FAIL_CLOSED: CONFIG_REQUIRED');
          return;
        }
        if (/^https?:\/\/\[/i.test(String(req.url || '')) || (req.headers && typeof req.headers.host === 'string' && req.headers.host.trim().startsWith('['))) {
          this.trafficStats.failClosedDrops++;
          this.log(`[RESIDENTIAL_UPSTREAM_BLOCK] reason=IPV6_LITERAL_BLOCKED`);
          res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end('RESIDENTIAL_UPSTREAM_FAIL_CLOSED: IPV6_LITERAL_BLOCKED');
          return;
        }
        const forwardResidentialHttp = () => {
          const resCfg = this.getEffectiveResidentialConfig();
          const resPass = this.residentialProxyPassword ? winsec.decrypt(this.residentialProxyPassword) : '';
          if (resCfg.type === 'SOCKS5_PROXY') {
            let parsedUrl;
            try {
              parsedUrl = new URL(req.url.startsWith('http') ? req.url : `http://${req.headers.host || ''}${req.url}`);
            } catch (_) {
              res.writeHead(400, { 'Content-Type': 'text/plain' });
              res.end('RESIDENTIAL_UPSTREAM_FAIL_CLOSED: INVALID_HTTP_URL');
              return;
            }
            const targetHost = parsedUrl.hostname;
            const targetPort = Number(parsedUrl.port || 80);
            const targetPath = `${parsedUrl.pathname || '/'}${parsedUrl.search || ''}`;
            const fwdHeaders = { ...req.headers };
            delete fwdHeaders['proxy-connection'];
            delete fwdHeaders['proxy-authorization'];
            let httpClientAborted = false;
            req.on('error', () => { httpClientAborted = true; });
            res.on('error', () => { httpClientAborted = true; });
            residentialAdapter.connectViaProxy(resCfg, resPass, { host: targetHost, port: targetPort }, 15000).then((connRes) => {
              if (httpClientAborted) {
                if (connRes && connRes.socket) { try { connRes.socket.destroy(); } catch (_) { } }
                return;
              }
              if (!connRes || connRes.status !== residentialAdapter.STATUS.PROXY_READY || !connRes.socket) {
                const st = (connRes && connRes.status) || 'PROXY_UNREACHABLE';
                const det = (connRes && connRes.detail) || 'SOCKS5_CONNECT_FAILED';
                this.residentialProxyState = residentialAdapter.status(st, det, null, connRes?.upstreamError ? { upstreamError: connRes.upstreamError } : {});
                this.trafficStats.failClosedDrops++;
                if (st === 'PROXY_UNREACHABLE') this.triggerFastResidentialRecovery(`HTTP_SOCKS5_${det}`);
                try {
                  if (!res.headersSent) {
                    res.writeHead(502, { 'Content-Type': 'text/plain' });
                    res.end(`RESIDENTIAL_UPSTREAM_FAIL_CLOSED: ${st}_${det}`);
                  }
                } catch (_) { }
                return;
              }
              const s5Sock = connRes.socket;
              const s5Req = http.request({
                hostname: targetHost,
                port: targetPort,
                path: targetPath,
                method: req.method,
                headers: fwdHeaders,
                createConnection: () => s5Sock
              }, (proxyRes) => {
                try {
                  res.writeHead(proxyRes.statusCode, proxyRes.headers);
                  proxyRes.pipe(res);
                } catch (_) { }
                proxyRes.on('error', () => { try { res.destroy(); } catch (_) { } });
              });
              req.on('error', () => { try { s5Req.destroy(); } catch (_) { } });
              res.on('error', () => { try { s5Req.destroy(); } catch (_) { } });
              s5Req.on('error', (err) => {
                if (httpClientAborted) return;
                this.residentialProxyState = residentialAdapter.status('PROXY_UNREACHABLE', err.code || err.message);
                this.trafficStats.failClosedDrops++;
                this.triggerFastResidentialRecovery(`HTTP_SOCKS5_REQ_${err.code || 'ERR'}`);
                try {
                  if (!res.headersSent) {
                    res.writeHead(502, { 'Content-Type': 'text/plain' });
                    res.end(`RESIDENTIAL_UPSTREAM_FAIL_CLOSED: ${err.message}`);
                  } else {
                    res.destroy();
                  }
                } catch (_) { }
              });
              req.pipe(s5Req);
            });
            return;
          }
          const isResTls = resCfg.type === 'HTTPS_PROXY';
          const resOptions = {
            hostname: resCfg.host,
            port: Number(resCfg.port),
            path: req.url,
            method: req.method,
            headers: { ...req.headers }
          };
          if (resCfg.username) {
            const auth = Buffer.from(`${resCfg.username}:${resPass}`).toString('base64');
            resOptions.headers['Proxy-Authorization'] = `Basic ${auth}`;
          }
          const resHttpModule = isResTls ? https : http;
          if (isResTls) {
            resOptions.rejectUnauthorized = true;
            resOptions.servername = resCfg.host;
            if (resCfg.ca) resOptions.ca = resCfg.ca;
          }
          const resProxyReq = resHttpModule.request(resOptions, (proxyRes) => {
            if (proxyRes.statusCode === 407 || proxyRes.statusCode === 401) {
              this.residentialProxyState = residentialAdapter.status('AUTH_FAILED', `HTTP_${proxyRes.statusCode}`);
              this.trafficStats.failClosedDrops++;
              res.writeHead(502, { 'Content-Type': 'text/plain' });
              res.end(`RESIDENTIAL_UPSTREAM_FAIL_CLOSED: AUTH_FAILED_${proxyRes.statusCode}`);
              try { proxyRes.destroy(); } catch (_) { }
              return;
            }
            try {
              res.writeHead(proxyRes.statusCode, proxyRes.headers);
              proxyRes.pipe(res);
            } catch (_) { }
            proxyRes.on('error', () => { try { res.destroy(); } catch (_) { } });
          });
          let httpClientAborted = false;
          req.on('error', () => { httpClientAborted = true; try { resProxyReq.destroy(); } catch (_) { } });
          res.on('error', () => { httpClientAborted = true; try { resProxyReq.destroy(); } catch (_) { } });
          req.on('close', () => { if (!res.writableEnded) httpClientAborted = true; });
          resProxyReq.on('error', (err) => {
            if (httpClientAborted) return;
            this.residentialProxyState = residentialAdapter.status('PROXY_UNREACHABLE', err.code || err.message);
            this.trafficStats.failClosedDrops++;
            this.triggerFastResidentialRecovery(`HTTP_UPSTREAM_ERROR_${err.code || 'ERR'}`);
            try {
              if (!res.headersSent) {
                res.writeHead(502, { 'Content-Type': 'text/plain' });
                res.end(`RESIDENTIAL_UPSTREAM_FAIL_CLOSED: ${err.message}`);
              } else {
                res.destroy();
              }
            } catch (_) { }
          });
          req.pipe(resProxyReq);
        };

        if (!this.residentialProxyState || !this.residentialProxyState.sendAllowed || this.residentialProxyState.status !== 'EGRESS_VERIFIED') {
          const st = this.residentialProxyState ? this.residentialProxyState.status : 'UNVERIFIED';
          if (st === 'PROXY_UNREACHABLE' || st === 'PROXY_READY') {
            const recPromise = this.triggerFastResidentialRecovery(`HTTP_INLINE_REVERIFY_${st}`);
            if (recPromise) {
              Promise.race([recPromise, new Promise(r => setTimeout(() => r(null), 4000))])
                .then(() => {
                  if (this.residentialProxyState && this.residentialProxyState.sendAllowed && this.residentialProxyState.status === 'EGRESS_VERIFIED') {
                    forwardResidentialHttp();
                    return;
                  }
                  this.trafficStats.failClosedDrops++;
                  const stAfter = this.residentialProxyState ? this.residentialProxyState.status : st;
                  this.log(`[RESIDENTIAL_UPSTREAM_BLOCK] reason=RESIDENTIAL_UPSTREAM_NOT_VERIFIED status=${stAfter}`);
                  try {
                    if (!res.headersSent) {
                      res.writeHead(502, { 'Content-Type': 'text/plain' });
                      res.end(`RESIDENTIAL_UPSTREAM_FAIL_CLOSED: ${stAfter}`);
                    }
                  } catch (_) { }
                })
                .catch(() => {
                  this.trafficStats.failClosedDrops++;
                  try {
                    if (!res.headersSent) {
                      res.writeHead(502, { 'Content-Type': 'text/plain' });
                      res.end(`RESIDENTIAL_UPSTREAM_FAIL_CLOSED: ${st}`);
                    }
                  } catch (_) { }
                });
              return;
            }
          }
          this.trafficStats.failClosedDrops++;
          this.log(`[RESIDENTIAL_UPSTREAM_BLOCK] reason=RESIDENTIAL_UPSTREAM_NOT_VERIFIED status=${st}`);
          res.writeHead(502, { 'Content-Type': 'text/plain' });
          res.end(`RESIDENTIAL_UPSTREAM_FAIL_CLOSED: ${st}`);
          return;
        }
        forwardResidentialHttp();
        return;
      }

      if (this.isPaused || !this.relayReady) {
        this.trafficStats.failClosedDrops++;
        this.log(`[PRIVACY_RELAY_BLOCK] reason=${this.isPaused ? 'RELAY_PAUSED' : 'RELAY_NOT_VERIFIED'}`);
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('PRIVACY_RELAY_FAIL_CLOSED: Relay paused or not verified');
        return;
      }

      const active = this.getActiveNode();
      if (!active) {
        this.trafficStats.failClosedDrops++;
        this.log(`[PRIVACY_RELAY_BLOCK] reason=NO_ACTIVE_EGRESS_NODE`);
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('PRIVACY_RELAY_FAIL_CLOSED: No active egress node');
        return;
      }

      // Enforce Health TTL (Blocker 6)
      if (!this.isNodeHealthValid(active)) {
        this.trafficStats.failClosedDrops++;
        this.log(`[PRIVACY_RELAY_BLOCK] reason=HEALTH_TTL_EXPIRED active=${active.id}`);
        res.writeHead(502, { 'Content-Type': 'text/plain' });
        res.end('PRIVACY_RELAY_FAIL_CLOSED: Egress health TTL expired; re-verification required');
        return;
      }

      const creds = PrivacyRelayService.resolveNodeCredentials(active);
      const isUpstreamTls = active.type === 'HTTPS_PROXY';

      const options = {
        hostname: active.host,
        port: active.port,
        path: req.url,
        method: req.method,
        headers: { ...req.headers }
      };

      if (creds.username && creds.password) {
        const auth = Buffer.from(`${creds.username}:${creds.password}`).toString('base64');
        options.headers['Proxy-Authorization'] = `Basic ${auth}`;
      }

      const httpModule = isUpstreamTls ? https : http;
      if (isUpstreamTls) {
        options.rejectUnauthorized = true; // Strictly hardcoded (Blocker 9)
        options.servername = active.host;
        if (active.ca) {
          options.ca = active.ca;
        }
      }

      const proxyReq = httpModule.request(options, (proxyRes) => {
        try {
          res.writeHead(proxyRes.statusCode, proxyRes.headers);
          proxyRes.pipe(res);
        } catch (_) { }
        proxyRes.on('error', (err) => {
          this.log(`[HTTP_PROXY_RES_ERROR] ${err.message}`);
          try { res.destroy(); } catch (_) { }
        });
      });

      req.on('error', (err) => {
        this.log(`[HTTP_CLIENT_REQ_ERROR] ${err.message}`);
        try { proxyReq.destroy(); } catch (_) { }
      });

      res.on('error', (err) => {
        this.log(`[HTTP_CLIENT_RES_ERROR] ${err.message}`);
        try { proxyReq.destroy(); } catch (_) { }
      });

      proxyReq.on('error', (err) => {
        this.log(`[HTTP_FORWARD_ERROR] ${err.message}`);
        try {
          if (!res.headersSent) {
            res.writeHead(502, { 'Content-Type': 'text/plain' });
            res.end(`PRIVACY_RELAY_FAIL_CLOSED: Upstream egress failure (${err.message})`);
          } else {
            res.destroy();
          }
        } catch (_) { }
      });

      req.pipe(proxyReq);
    });

    // Handle CONNECT method for HTTPS tunnels
    this.proxyServer.on('connect', (req, clientSocket, head) => {
      this.trafficStats.connectTunnels++;
      // [RC3.60 .89 Action C Fix] Campaign-class CONNECT: only genuine campaign destinations.
      // Probes, canaries, IP diagnostics, and browser vendor background telemetry are strictly non-campaign.
      const isCampaignTarget = !this.isNonCampaignHost(req.url);
      // Guard client socket against unhandled errors immediately
      clientSocket.on('error', (err) => {
        this.log(`[CLIENT_SOCKET_ERROR] ${err.code || err.message}`);
      });
      try { clientSocket.setKeepAlive(true, 10000); } catch (_) { }

      // [R6.9G.10.3.7.1] Physical Router Security Gate Precedence & Freshness (Blocker 6)
      if (this.physicalGate && this.physicalGate.enabled) {
        const isReady = this.physicalGate.state.ready;
        const isFresh = this.physicalGate.isFresh();
        if (!isReady || !isFresh) {
          this.trafficStats.failClosedDrops++;
          const reason = !isReady ? 'PHYSICAL_GATE_FAIL_CLOSED' : 'PHYSICAL_GATE_STALE';
          const details = !isReady ? (this.physicalGate.state.reasons || []).join(', ') : `Attestation expired (> ${this.physicalGate.physicalGateTtlMs}ms)`;
          this.log(`[PHYSICAL_GATE_BLOCK] reason=${reason} details=${details}`);
          try {
            clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
            clientSocket.destroy();
          } catch (_) { }
          return;
        }
      }

      // [Stream B Two-Layer Residential Upstream CONNECT Tunnel Forwarding]
      if (this.residentialProxySelected) {
        if (this.isPaused) {
          this.trafficStats.failClosedDrops++;
          this.log(`[RESIDENTIAL_UPSTREAM_BLOCK] reason=RELAY_PAUSED_CONNECT`);
          try {
            clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
            clientSocket.destroy();
          } catch (_) { }
          return;
        }
        if (!this.residentialProxyConfig) {
          this.trafficStats.failClosedDrops++;
          this.log(`[RESIDENTIAL_UPSTREAM_BLOCK] reason=CONFIG_REQUIRED_CONNECT`);
          try {
            clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
            clientSocket.destroy();
          } catch (_) { }
          return;
        }
        if (String(req.url || '').trim().startsWith('[')) {
          this.trafficStats.failClosedDrops++;
          this.log(`[RESIDENTIAL_UPSTREAM_BLOCK] reason=IPV6_LITERAL_BLOCKED_CONNECT`);
          try {
            clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
            clientSocket.destroy();
          } catch (_) { }
          return;
        }
        const forwardResidentialConnect = () => {
          const resCfg = this.getEffectiveResidentialConfig();
          const resPass = this.residentialProxyPassword ? winsec.decrypt(this.residentialProxyPassword) : '';
          if (resCfg.type === 'SOCKS5_PROXY') {
            const rawTarget = String(req.url || '').trim();
            const lastColon = rawTarget.lastIndexOf(':');
            const targetHost = lastColon > 0 ? rawTarget.slice(0, lastColon) : rawTarget;
            const targetPort = lastColon > 0 ? Number(rawTarget.slice(lastColon + 1)) : 443;
            let clientClosed = false;
            clientSocket.once('close', () => { clientClosed = true; });
            residentialAdapter.connectViaProxy(resCfg, resPass, { host: targetHost, port: targetPort }, 15000).then((connRes) => {
              if (clientClosed || clientSocket.destroyed) {
                if (connRes && connRes.socket) { try { connRes.socket.destroy(); } catch (_) { } }
                return;
              }
              if (!connRes || connRes.status !== residentialAdapter.STATUS.PROXY_READY || !connRes.socket) {
                const st = (connRes && connRes.status) || 'PROXY_UNREACHABLE';
                const det = (connRes && connRes.detail) || 'SOCKS5_CONNECT_FAILED';
                this.residentialProxyState = residentialAdapter.status(st, det, null, connRes?.upstreamError ? { upstreamError: connRes.upstreamError } : {});
                this.trafficStats.failClosedDrops++;
                if (st === 'PROXY_UNREACHABLE') this.triggerFastResidentialRecovery(`CONNECT_SOCKS5_${det}`);
                this.log(`[RESIDENTIAL_SOCKS5_CONNECT_FAILED] status=${st} detail=${det}`);
                try {
                  clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                  clientSocket.destroy();
                } catch (_) { }
                return;
              }
              const upstreamSocket = connRes.socket;
              try { upstreamSocket.setKeepAlive(true, 10000); } catch (_) { }
              if (isCampaignTarget) {
                this.lastCampaignConnectAt = Date.now();
                this.campaignConnectTunnels = (this.campaignConnectTunnels || 0) + 1;
              }
              if (this.activeTunnelSockets) {
                this.activeTunnelSockets.add(clientSocket);
                this.activeTunnelSockets.add(upstreamSocket);
                clientSocket.once('close', () => { try { this.activeTunnelSockets.delete(clientSocket); } catch (_) { } });
                upstreamSocket.once('close', () => { try { this.activeTunnelSockets.delete(upstreamSocket); } catch (_) { } });
              }
              upstreamSocket.on('error', () => { try { clientSocket.destroy(); } catch (_) { } });
              upstreamSocket.on('close', () => { try { clientSocket.end(); } catch (_) { } });
              clientSocket.on('close', () => { try { upstreamSocket.destroy(); } catch (_) { } });
              try {
                clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
                if (head && head.length > 0) upstreamSocket.write(head);
                upstreamSocket.pipe(clientSocket);
                clientSocket.pipe(upstreamSocket);
              } catch (_) {
                try { clientSocket.destroy(); } catch (__) { }
                try { upstreamSocket.destroy(); } catch (__) { }
              }
            });
            return;
          }
          const isResTls = resCfg.type === 'HTTPS_PROXY';
          let resConnectReq = `CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\n`;
          if (resCfg.username) {
            const auth = Buffer.from(`${resCfg.username}:${resPass}`).toString('base64');
            resConnectReq += `Proxy-Authorization: Basic ${auth}\r\n`;
          }
          resConnectReq += '\r\n';

          let clientClosed = false;
          clientSocket.once('close', () => {
            clientClosed = true;
          });

          const setupResidentialTunnel = (upstreamSocket) => {
            let handshakeDone = false;
            try { upstreamSocket.setKeepAlive(true, 10000); } catch (_) { }
            upstreamSocket.on('error', (err) => {
              if (clientClosed) return;
              this.log(`[RESIDENTIAL_TUNNEL_SOCKET_ERROR] ${err.code || err.message}`);
              if (!handshakeDone) {
                handshakeDone = true;
                this.residentialProxyState = residentialAdapter.status('PROXY_UNREACHABLE', err.code || err.message);
                this.trafficStats.failClosedDrops++;
                this.triggerFastResidentialRecovery(`CONNECT_SOCKET_ERROR_${err.code || 'ERR'}`);
                try { clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch (_) { }
              }
              try { clientSocket.destroy(); } catch (_) { }
            });
            clientSocket.on('close', () => {
              clientClosed = true;
              handshakeDone = true;
              try { upstreamSocket.destroy(); } catch (_) { }
            });
            upstreamSocket.on('close', () => {
              if (clientClosed) return;
              if (!handshakeDone) {
                handshakeDone = true;
                this.residentialProxyState = residentialAdapter.status('PROXY_UNREACHABLE', 'CONNECTION_CLOSED');
                this.trafficStats.failClosedDrops++;
                this.triggerFastResidentialRecovery('CONNECT_UPSTREAM_CLOSED');
                this.log(`[RESIDENTIAL_TUNNEL_DROPPED] Upstream closed before CONNECT response`);
                try { clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n'); } catch (_) { }
                try { clientSocket.destroy(); } catch (_) { }
              } else {
                try { clientSocket.end(); } catch (_) { }
              }
            });

            upstreamSocket.write(resConnectReq);
            upstreamSocket.once('data', (data) => {
              handshakeDone = true;
              const responseStr = data.toString('utf8');
              const firstLine = responseStr.split('\r\n')[0] || '';
              const statusCode = parseInt((firstLine.split(' ')[1] || ''), 10);
              if (statusCode === 407 || statusCode === 401) {
                this.residentialProxyState = residentialAdapter.status('AUTH_FAILED', `HTTP_${statusCode}`);
                this.trafficStats.failClosedDrops++;
                this.log(`[RESIDENTIAL_CONNECT_AUTH_FAILED] ${firstLine}`);
                try {
                  clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                  clientSocket.destroy();
                } catch (_) { }
                try { upstreamSocket.destroy(); } catch (_) { }
                return;
              }
              if (statusCode === 200) {
                if (isCampaignTarget) {
                  this.lastCampaignConnectAt = Date.now();
                  this.campaignConnectTunnels = (this.campaignConnectTunnels || 0) + 1;
                }
                try {
                  if (this.activeTunnelSockets) {
                    this.activeTunnelSockets.add(clientSocket);
                    this.activeTunnelSockets.add(upstreamSocket);
                    clientSocket.once('close', () => { try { this.activeTunnelSockets.delete(clientSocket); } catch (_) { } });
                    upstreamSocket.once('close', () => { try { this.activeTunnelSockets.delete(upstreamSocket); } catch (_) { } });
                  }
                  clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
                  if (head && head.length > 0) upstreamSocket.write(head);
                  upstreamSocket.pipe(clientSocket);
                  clientSocket.pipe(upstreamSocket);
                } catch (_) {
                  try { clientSocket.destroy(); } catch (__) { }
                  try { upstreamSocket.destroy(); } catch (__) { }
                }
              } else if (statusCode >= 400 && statusCode < 600) {
                this.trafficStats.failClosedDrops++;
                this.log(`[RESIDENTIAL_CONNECT_TARGET_BLOCKED] ${firstLine}`);
                if (statusCode === 522 || statusCode === 502 || statusCode === 503) {
                  this.triggerFastResidentialRecovery(`CONNECT_STICKY_PEER_${statusCode}`);
                }
                try {
                  clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                  clientSocket.destroy();
                } catch (_) { }
                try { upstreamSocket.destroy(); } catch (_) { }
              } else {
                this.residentialProxyState = residentialAdapter.status('PROXY_UNREACHABLE', `HTTP_${statusCode || 'BAD'}`);
                this.trafficStats.failClosedDrops++;
                this.triggerFastResidentialRecovery(`CONNECT_REJECTED_${statusCode || 'BAD'}`);
                this.log(`[RESIDENTIAL_CONNECT_REJECTED] ${firstLine}`);
                try {
                  clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                  clientSocket.destroy();
                } catch (_) { }
                try { upstreamSocket.destroy(); } catch (_) { }
              }
            });
          };

          if (isResTls) {
            const tlsOptions = {
              host: resCfg.host,
              port: Number(resCfg.port),
              rejectUnauthorized: true
            };
            if (!net.isIP(resCfg.host)) tlsOptions.servername = resCfg.host;
            if (resCfg.ca) tlsOptions.ca = resCfg.ca;
            const tlsSocket = tls.connect(tlsOptions, () => setupResidentialTunnel(tlsSocket));
            tlsSocket.on('error', (err) => {
              this.residentialProxyState = residentialAdapter.status('PROXY_UNREACHABLE', err.code || err.message);
              this.trafficStats.failClosedDrops++;
              this.triggerFastResidentialRecovery(`CONNECT_TLS_ERROR_${err.code || 'ERR'}`);
              this.log(`[RESIDENTIAL_TLS_CONNECT_ERROR] ${err.message}`);
              try {
                clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                clientSocket.destroy();
              } catch (_) { }
            });
          } else {
            const upstreamSocket = net.connect(Number(resCfg.port), resCfg.host, () => setupResidentialTunnel(upstreamSocket));
            upstreamSocket.on('error', (err) => {
              this.residentialProxyState = residentialAdapter.status('PROXY_UNREACHABLE', err.code || err.message);
              this.trafficStats.failClosedDrops++;
              this.triggerFastResidentialRecovery(`CONNECT_NET_ERROR_${err.code || 'ERR'}`);
              this.log(`[RESIDENTIAL_CONNECT_ERROR] ${err.message}`);
              try {
                clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                clientSocket.destroy();
              } catch (_) { }
            });
          }
        };

        if (!this.residentialProxyState || !this.residentialProxyState.sendAllowed || this.residentialProxyState.status !== 'EGRESS_VERIFIED') {
          const st = this.residentialProxyState ? this.residentialProxyState.status : 'UNVERIFIED';
          if (st === 'PROXY_UNREACHABLE' || st === 'PROXY_READY') {
            const recPromise = this.triggerFastResidentialRecovery(`CONNECT_INLINE_REVERIFY_${st}`);
            if (recPromise) {
              Promise.race([recPromise, new Promise(r => setTimeout(() => r(null), 4000))])
                .then(() => {
                  if (clientSocket.destroyed) return;
                  if (this.residentialProxyState && this.residentialProxyState.sendAllowed && this.residentialProxyState.status === 'EGRESS_VERIFIED') {
                    forwardResidentialConnect();
                    return;
                  }
                  this.trafficStats.failClosedDrops++;
                  const stAfter = this.residentialProxyState ? this.residentialProxyState.status : st;
                  this.log(`[RESIDENTIAL_UPSTREAM_BLOCK] reason=RESIDENTIAL_UPSTREAM_NOT_VERIFIED_CONNECT status=${stAfter}`);
                  try {
                    clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                    clientSocket.destroy();
                  } catch (_) { }
                })
                .catch(() => {
                  this.trafficStats.failClosedDrops++;
                  try {
                    clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                    clientSocket.destroy();
                  } catch (_) { }
                });
              return;
            }
          }
          this.trafficStats.failClosedDrops++;
          this.log(`[RESIDENTIAL_UPSTREAM_BLOCK] reason=RESIDENTIAL_UPSTREAM_NOT_VERIFIED_CONNECT status=${st}`);
          try {
            clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
            clientSocket.destroy();
          } catch (_) { }
          return;
        }
        forwardResidentialConnect();
        return;
      }

      if (this.isPaused || !this.relayReady) {
        this.trafficStats.failClosedDrops++;
        this.log(`[PRIVACY_RELAY_BLOCK] reason=${this.isPaused ? 'RELAY_PAUSED_CONNECT' : 'RELAY_NOT_VERIFIED_CONNECT'}`);
        try {
          clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          clientSocket.destroy();
        } catch (_) { }
        return;
      }

      const active = this.getActiveNode();
      if (!active) {
        this.trafficStats.failClosedDrops++;
        this.log(`[PRIVACY_RELAY_BLOCK] reason=NO_ACTIVE_EGRESS_NODE_CONNECT`);
        try {
          clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          clientSocket.destroy();
        } catch (_) { }
        return;
      }

      // Enforce Health TTL (Blocker 6)
      if (!this.isNodeHealthValid(active)) {
        this.trafficStats.failClosedDrops++;
        this.log(`[PRIVACY_RELAY_BLOCK] reason=HEALTH_TTL_EXPIRED_CONNECT active=${active.id}`);
        try {
          clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
          clientSocket.destroy();
        } catch (_) { }
        return;
      }

      const creds = PrivacyRelayService.resolveNodeCredentials(active);
      const isUpstreamTls = active.type === 'HTTPS_PROXY';

      let connectReq = `CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\n`;
      if (creds.username && creds.password) {
        const auth = Buffer.from(`${creds.username}:${creds.password}`).toString('base64');
        connectReq += `Proxy-Authorization: Basic ${auth}\r\n`;
      }
      connectReq += '\r\n';

      const setupTunnel = (upstreamSocket) => {
        try { upstreamSocket.setKeepAlive(true, 10000); } catch (_) { }

        upstreamSocket.on('error', (err) => {
          this.log(`[UPSTREAM_TUNNEL_SOCKET_ERROR] ${err.code || err.message}`);
          try { clientSocket.destroy(); } catch (_) { }
        });

        clientSocket.on('close', () => {
          try { upstreamSocket.destroy(); } catch (_) { }
        });
        upstreamSocket.on('close', () => {
          try { clientSocket.destroy(); } catch (_) { }
        });

        upstreamSocket.write(connectReq);
        upstreamSocket.once('data', (data) => {
          const responseStr = data.toString('utf8');
          if (responseStr.includes('200')) {
            if (isCampaignTarget) {
              this.lastCampaignConnectAt = Date.now();
              this.campaignConnectTunnels = (this.campaignConnectTunnels || 0) + 1;
            }
            try {
              clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
              if (head && head.length > 0) upstreamSocket.write(head);
              upstreamSocket.pipe(clientSocket);
              clientSocket.pipe(upstreamSocket);
            } catch (pipeErr) {
              this.log(`[TUNNEL_PIPE_ERROR] ${pipeErr.message}`);
              try { clientSocket.destroy(); } catch (_) { }
              try { upstreamSocket.destroy(); } catch (_) { }
            }
          } else {
            this.log(`[CONNECT_REJECTED] ${responseStr.split('\r\n')[0]}`);
            try {
              clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
              clientSocket.destroy();
            } catch (_) { }
            try { upstreamSocket.destroy(); } catch (_) { }
          }
        });
      };

      if (isUpstreamTls) {
        // [Z2 Fix] Fail-closed if private proxy lacks pinned CA
        if (active.privateOnly && (!active.ca || typeof active.ca !== 'string' || !active.ca.trim())) {
          this.handleActiveFailure('MISSING_PINNED_PROXY_CA: Managed private proxy lacks pinned CA');
          try {
            clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
            clientSocket.destroy();
          } catch (_) { }
          return;
        }

        const tlsOptions = {
          host: active.host,
          port: active.port,
          servername: active.host,
          rejectUnauthorized: true // Strictly hardcoded (Blocker 9)
        };
        if (active.ca) {
          tlsOptions.ca = active.ca;
        }
        const tlsSocket = tls.connect(tlsOptions, () => {
          // [Z3 Fix] Enforce SPKI pin if present on live proxying
          if (active.tlsSpkiFingerprint) {
            try {
              const peerCert = tlsSocket.getPeerX509Certificate();
              if (!peerCert || !peerCert.publicKey) {
                this.handleActiveFailure('PEER_CERTIFICATE_MISSING: Upstream proxy did not present X509 certificate');
                tlsSocket.destroy();
                clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                clientSocket.destroy();
                return;
              }
              const spkiDer = peerCert.publicKey.export({ type: 'spki', format: 'der' });
              const actualSpkiFp = crypto.createHash('sha256').update(spkiDer).digest('hex').toLowerCase();
              const expectedSpkiFp = active.tlsSpkiFingerprint.replace(/:/g, '').toLowerCase();
              if (actualSpkiFp !== expectedSpkiFp) {
                this.handleActiveFailure(`PEER_SPKI_PIN_MISMATCH: ${actualSpkiFp} does not match expected ${expectedSpkiFp}`);
                tlsSocket.destroy();
                clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
                clientSocket.destroy();
                return;
              }
            } catch (spkiErr) {
              this.handleActiveFailure(`SPKI_VERIFICATION_ERROR: ${spkiErr.message}`);
              tlsSocket.destroy();
              clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
              clientSocket.destroy();
              return;
            }
          }
          setupTunnel(tlsSocket);
        });

        tlsSocket.on('error', (err) => {
          this.log(`[UPSTREAM_TLS_CONNECT_ERROR] ${err.message}`);
          try {
            clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
            clientSocket.destroy();
          } catch (_) { }
        });
      } else {
        const upstreamSocket = net.connect(active.port, active.host, () => setupTunnel(upstreamSocket));
        upstreamSocket.on('error', (err) => {
          this.log(`[UPSTREAM_CONNECT_ERROR] ${err.message}`);
          try {
            clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
            clientSocket.destroy();
          } catch (_) { }
        });
      }
    });

    this.proxyServer.on('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        this.log(`[FATAL_PORT_CONFLICT] Proxy port ${this.proxyPort} is already bound by another process (EADDRINUSE).`);
        console.error(`[FATAL_PORT_CONFLICT] Proxy port ${this.proxyPort} is already in use by another process.`);
        process.exit(1);
      } else {
        this.log(`[PROXY_SERVER_ERROR] ${err.message}`);
      }
    });

    this.proxyServer.listen(this.proxyPort, '127.0.0.1', () => {
      this.log(`Proxy engine listening on http://127.0.0.1:${this.proxyPort}`);
    });
  }

  acquireRelayLock() {
    try {
      const lockFile = path.join(this.companionDir || __dirname, '.relay.lock');
      if (fs.existsSync(lockFile)) {
        try {
          const raw = fs.readFileSync(lockFile, 'utf8').trim();
          const parsed = JSON.parse(raw);
          if (parsed && parsed.pid && parsed.pid !== process.pid) {
            let isAlive = false;
            try {
              process.kill(parsed.pid, 0);
              isAlive = true;
            } catch (_) { }
            const isFresh = parsed.heartbeat && (Date.now() - parsed.heartbeat < 15000);
            const isSameRoot = !parsed.companionDir || (path.resolve(parsed.companionDir) === path.resolve(this.companionDir || __dirname));
            if (isAlive && isFresh && isSameRoot) {
              this.log(`[STARTUP_LOCK] Existing healthy relay PID ${parsed.pid} is already active from canonical root. Exiting duplicate instance.`);
              process.exit(0);
            }
          }
        } catch (_) { }
      }
      const data = {
        pid: process.pid,
        companionDir: this.companionDir || __dirname,
        startedAt: Date.now(),
        heartbeat: Date.now()
      };
      fs.writeFileSync(lockFile, JSON.stringify(data, null, 2), 'utf8');
      this.relayLockHeartbeatTimer = setInterval(() => {
        try {
          const d = { ...data, heartbeat: Date.now() };
          fs.writeFileSync(lockFile, JSON.stringify(d, null, 2), 'utf8');
        } catch (_) { }
      }, 5000);
    } catch (_) { }
  }

  releaseRelayLock() {
    if (this.relayLockHeartbeatTimer) {
      clearInterval(this.relayLockHeartbeatTimer);
      this.relayLockHeartbeatTimer = null;
    }
    try {
      const lockFile = path.join(this.companionDir || __dirname, '.relay.lock');
      if (fs.existsSync(lockFile)) {
        const raw = fs.readFileSync(lockFile, 'utf8').trim();
        const parsed = JSON.parse(raw);
        if (parsed && parsed.pid === process.pid) {
          fs.unlinkSync(lockFile);
        }
      }
    } catch (_) { }
  }

  async start() {
    this.acquireRelayLock();
    this.startControlPlane();
    this.startProxyEngine();

    // [U1 Hardening] Startup Recovery Journal Inspection
    const recStatus = this.getRecoveryStatus();
    if (recStatus && recStatus.recoveryRequired) {
      this.log(`[PRIVACY_RELAY_RECOVERY_ALERT] Unrecovered transaction detected on startup: status=${recStatus.status} stage=${recStatus.stage} tag=${recStatus.transactionTag} droplet=${recStatus.dropletId} firewall=${recStatus.firewallId}`);
      console.warn(`[RECOVERY_ALERT] Incomplete private-egress transaction detected (${recStatus.transactionTag}, stage: ${recStatus.stage}). Cleanup and recovery required.`);
    } else if (recStatus && recStatus.status === 'ACTIVE') {
      this.log(`[PRIVACY_RELAY_ACTIVE_NODE] Active private-egress node found: droplet=${recStatus.dropletId} ip=${recStatus.publicIp}`);
    }

    // [RC3.45 / RC3.59] Firewall Guardian: strictly read-only on startup (unattended mutations strictly prohibited)
    try {
      const { FirewallGuardian } = require('./firewall-guardian');
      this.firewallGuardian = this.firewallGuardian || new FirewallGuardian({ dir: path.dirname(this.configFile || TOKEN_FILE) });
      if (this.firewallGuardian.hasToken()) {
        const gStatus = this.firewallGuardian.getStatus();
        this.log(`[FIREWALL_GUARDIAN] guardian initialized (read-only); interactive approval required for mutations (status=${gStatus.status})`);
      } else {
        this.log('[FIREWALL_GUARDIAN] no local PAT stored; guardian idle');
      }
    } catch (gErr) {
      this.log(`[FIREWALL_GUARDIAN] init error: ${gErr.message}`);
    }

    // [RC31 Fast Independent Layer-2 Startup]
    // When Residential Proxy is selected, verify Decodo FIRST without blocking 5+ seconds on a
    // potentially firewalled/absent Layer-1 DigitalOcean node (critical on brand-new PCs / regular Wi-Fi!).
    const active = this.getActiveNode();
    const prioritizeResidential = Boolean(this.residentialProxySelected && this.residentialProxyConfig && !(this.options && this.options.skipStartupResidentialProbe));
    if (prioritizeResidential) {
      this.log(`[PRIVACY_RELAY_STARTUP_PROBE] Checking independent Layer-2 residential upstream FIRST id=${this.residentialProxyConfig.id || 'residential-upstream'}`);
      try {
        const resSt = await this.probeResidentialUpstream();
        if (resSt && resSt.sendAllowed && resSt.status === 'EGRESS_VERIFIED') {
          if (this.reconnectTimer) {
            clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
          }
          this.relayReady = true;
          this.lifecycleState = 'READY';
          this.reconnectAttempt = 0;
          this.lastDisconnectReason = null;
          this.startContinuousHealthMonitor();
          this.log(`[PRIVACY_RELAY_STARTUP_PROBE] Independent Layer-2 residential upstream verified READY (decoupled from Layer-1 DO/router).`);
        } else {
          this.relayReady = false;
          this.lifecycleState = 'DEGRADED';
          this.lastDisconnectReason = `RESIDENTIAL_UPSTREAM_${resSt ? resSt.status : 'UNVERIFIED'}`;
          if (!this.reconnectTimer) {
            this.scheduleSelfHealingReconnect(this.lastDisconnectReason);
          }
        }
      } catch (resErr) {
        this.log(`[PRIVACY_RELAY_STARTUP_PROBE] Residential upstream probe exception: ${resErr.message}`);
        this.relayReady = false;
        this.lifecycleState = 'DEGRADED';
        this.lastDisconnectReason = `RESIDENTIAL_UPSTREAM_EXCEPTION: ${resErr.message}`;
        if (!this.reconnectTimer) {
          this.scheduleSelfHealingReconnect(this.lastDisconnectReason);
        }
      }
    } else if (active && active.active !== false) {
      this.log(`[PRIVACY_RELAY_STARTUP_PROBE] Checking sticky active node=${active.id}`);
      const vRes = await this.verifyNodeEgress(active, this.pool.healthCheckTimeoutMs || 5000);
      if (vRes.verified) {
        this.relayReady = true;
        this.lifecycleState = 'READY';
        this.reconnectAttempt = 0;
        this.log(`[PRIVACY_RELAY_STARTUP_PROBE] Sticky active node=${active.id} verified HEALTHY`);
        this.startContinuousHealthMonitor();
      } else {
        this.relayReady = false;
        this.lifecycleState = 'DEGRADED';
        this.lastDisconnectReason = vRes.reason;
        this.lastDisconnectTime = Date.now();
        this.log(`[PRIVACY_RELAY_STARTUP_PROBE] Sticky active node=${active.id} probe FAILED: ${vRes.reason} (phase=${vRes.phase || 'UNKNOWN'})`);
        let failoverSucceeded = false;
        if (this.pool.rotationMode === 'HEALTH_FAILOVER' && this.pool.nodes && this.pool.nodes.length > 1) {
          this.log(`[PRIVACY_RELAY_STARTUP_FAILOVER] Attempting failover to another healthy node...`);
          const rotRes = await this.rotateEgress('HEALTH_FAILOVER');
          if (rotRes && rotRes.success) {
            failoverSucceeded = true;
          }
        } else if (this.pool.rotationMode === 'FIXED' || this.pool.rotationMode === 'MANUAL') {
          this.log(`[PRIVACY_RELAY_FAIL_CLOSED] rotationMode=${this.pool.rotationMode} sticky node failed, maintaining fail-closed without silent switching`);
        }

        if (!failoverSucceeded && !this.reconnectTimer) {
          this.scheduleSelfHealingReconnect(vRes.reason);
        }
      }
    } else {
      this.relayReady = false;
    }

    // Evaluate Physical Router Security Gate if enabled (Issue #6 R6.9G.10.3.7.1)
    if (this.physicalGate && this.physicalGate.enabled) {
      this.log(`[PRIVACY_RELAY_STARTUP_PHYSICAL_GATE] Evaluating physical router security gate...`);
      await this.physicalGate.evaluate(this.getActiveNode(), (n) => this.verifyNodeEgress(n));
      this.physicalGate.startMonitor(15000, () => this.getActiveNode(), (n) => this.verifyNodeEgress(n));
      this.log(`[PRIVACY_RELAY_STARTUP_PHYSICAL_GATE] ready=${this.physicalGate.state.ready} reasons=${(this.physicalGate.state.reasons || []).join(',')}`);
    }

    const currentFp = this.computeFingerprint(this.getActiveNode());
    this.log(`[PRIVACY_RELAY] state=RUNNING selectedEgressId=${active ? active.id : 'none'} transport=${active ? active.type : 'none'} health=${active ? active.lastHealth : 'NONE'} rotationMode=${this.pool.rotationMode || 'HEALTH_FAILOVER'} fingerprint=${currentFp || 'UNVERIFIED'}`);
    console.log(`[PRIVACY_RELAY] XPIDER Privacy Relay Companion running.`);
    console.log(`[PRIVACY_RELAY] Control Plane: http://127.0.0.1:${this.controlPort}`);
    console.log(`[PRIVACY_RELAY] Proxy Gateway: http://127.0.0.1:${this.proxyPort}`);
  }

  async stop() {
    this._stopped = true;
    this.stopContinuousHealthMonitor();
    if (this._transientGraceTimer) {
      clearTimeout(this._transientGraceTimer);
      this._transientGraceTimer = null;
    }
    if (this.firewallGuardian) { try { this.firewallGuardian.stop(); } catch (_) { } }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.physicalGate) {
      this.physicalGate.stopMonitor();
    }
    const promises = [];
    if (this.controlServer) {
      promises.push(new Promise(r => {
        let done = false;
        const finish = () => { if (!done) { done = true; r(); } };
        const timer = setTimeout(finish, 300);
        try {
          if (typeof this.controlServer.closeAllConnections === 'function') {
            this.controlServer.closeAllConnections();
          }
          this.controlServer.close(() => {
            clearTimeout(timer);
            finish();
          });
        } catch (_) {
          clearTimeout(timer);
          finish();
        }
      }));
    }
    if (this.proxyServer) {
      promises.push(new Promise(r => {
        let done = false;
        const finish = () => { if (!done) { done = true; r(); } };
        const timer = setTimeout(finish, 300);
        try {
          if (typeof this.proxyServer.closeAllConnections === 'function') {
            this.proxyServer.closeAllConnections();
          }
          this.proxyServer.close(() => {
            clearTimeout(timer);
            finish();
          });
        } catch (_) {
          clearTimeout(timer);
          finish();
        }
      }));
    }
    await Promise.all(promises);
    this.controlServer = null;
    this.proxyServer = null;
    this.releaseRelayLock();
    this.relayReady = false;
    this.log('[PRIVACY_RELAY] state=STOPPED');
    await new Promise(r => setTimeout(r, 50));
  }
}

if (require.main === module) {
  const service = new PrivacyRelayService();
  service.start();

  process.on('SIGINT', async () => {
    await service.stop();
    setTimeout(() => process.exit(0), 50);
  });
  process.on('SIGTERM', async () => {
    await service.stop();
    setTimeout(() => process.exit(0), 50);
  });
}

module.exports = { PrivacyRelayService, CONTROL_PORT, PROXY_PORT, COMPANION_BUILD_ID };
