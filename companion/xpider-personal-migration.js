'use strict';
/**
 * XPIDER V7.1 Local-Only Personal Settings & Credentials Migration Tool.
 *
 * CRITICAL SECURITY SEPARATION:
 * - Used STRICTLY by the Owner's LOCAL-ONLY private installer builder (`scripts/build_local_private_installer.ps1`).
 * - NEVER invoked by the public GitHub release builder (`scripts/build_windows_installer.ps1`).
 * - Solves the cross-PC Windows DPAPI barrier:
 *   1. On pack (Owner's source PC): reads local Sidecar settings/keys AND unwraps this PC's
 *      Windows DPAPI Gmail OAuth client/account refresh tokens into a checksummed local seed file
 *      (`XPIDER_PERSONAL_SEED.bin`).
 *   2. On apply (Owner's new PC during local-only EXE install): verifies SHA-256 integrity,
 *      writes all keys/configs with strict NTFS user-only ACLs (`writeProtectedSecretFile`),
 *      RE-SEALS Gmail OAuth Client ID/Secret & Refresh Tokens using the NEW PC's Windows DPAPI,
 *      and immediately deletes the temporary extracted seed file.
 * - ZERO hardcoded secrets anywhere in this source file.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const winsec = require('./winsec');
const { writeProtectedSecretFile, verifyWindowsDacl } = require('./email-test-sidecar-set-key');

const SEED_SCHEMA_VERSION = 'xpider-personal-local-seed-v1';

const PORTABLE_TEXT_FILES = Object.freeze([
  '.resend_api_key',
  '.resend_webhook_secret',
  '.ai_copy_api_key',
  '.image_host_config.json',
  '.unsubscribe_config.json',
  '.unsubscribe_sync_token',
  '.email_pipeline_hmac_secret',
  '.gmail_domain_config.json',
  '.gmail_domain_caps.json',
  '.gmail_web_compose_state.json',
  '.suppressed_recipient_hashes.json',
  '.email_saved_campaigns.json'
]);

const SENSITIVE_ACL_FILES = new Set([
  '.resend_api_key',
  '.resend_webhook_secret',
  '.ai_copy_api_key',
  '.image_host_config.json',
  '.unsubscribe_config.json',
  '.unsubscribe_sync_token',
  '.email_pipeline_hmac_secret',
  '.gmail_domain_config.json',
  '.gmail_domain_caps.json',
  '.gmail_web_compose_state.json',
  '.suppressed_recipient_hashes.json',
  '.email_saved_campaigns.json',
  '.gmail_oauth_client.dpapi.json',
  '.gmail_accounts_vault.dpapi.json',
  '.master_cloud_config.dpapi.json'
]);

function repairSidecarFileAcls({ targetStateDir, trustedTestMode = false } = {}) {
  const repaired = [];
  const verified = [];
  const failed = [];
  if (!targetStateDir || !fs.existsSync(targetStateDir)) {
    return { ok: true, repaired, verified, failed };
  }
  if (trustedTestMode || process.platform !== 'win32' || !process.env.USERNAME) {
    return { ok: true, repaired, verified, failed };
  }
  const username = process.env.USERNAME;
  for (const fname of SENSITIVE_ACL_FILES) {
    const fp = path.join(targetStateDir, fname);
    if (!fs.existsSync(fp)) continue;
    try {
      verifyWindowsDacl(fp, username);
      verified.push(fname);
    } catch (_) {
      try {
        const raw = fs.readFileSync(fp, 'utf8');
        writeProtectedSecretFile(fp, raw);
        repaired.push(fname);
      } catch (repairErr) {
        failed.push({ file: fname, error: repairErr.message });
      }
    }
  }
  return { ok: failed.length === 0, repaired, verified, failed };
}

function defaultCryptoBox() {
  return {
    encrypt: (plain) => winsec.encrypt(plain),
    decrypt: (cipher) => winsec.decrypt(cipher)
  };
}

function tryDecryptField(val, cryptoBox) {
  const s = String(val || '');
  if (!s) return '';
  if (s.startsWith('dpapi:') || s.startsWith('testbox:')) {
    return String(cryptoBox.decrypt(s) || '');
  }
  return s;
}

function packPersonalSeed({
  sourceStateDir,
  sourcePrivacyDir = null,
  outSeedPath,
  cryptoBox = null,
  includeWebComposeState = true
} = {}) {
  if (!sourceStateDir || !fs.existsSync(sourceStateDir)) {
    throw new Error(`SOURCE_STATE_DIR_NOT_FOUND: ${sourceStateDir}`);
  }
  const box = cryptoBox || defaultCryptoBox();
  const files = {};
  const includedNames = [];

  for (const fname of PORTABLE_TEXT_FILES) {
    if (!includeWebComposeState && fname === '.gmail_web_compose_state.json') continue;
    const fp = path.join(sourceStateDir, fname);
    if (!fs.existsSync(fp)) continue;
    const content = fs.readFileSync(fp, 'utf8');
    if (content && content.length > 0) {
      files[fname] = content;
      includedNames.push(fname);
    }
  }

  // Unwrap DPAPI Gmail OAuth Client (.gmail_oauth_client.dpapi.json -> clientId + clientSecretRef)
  let gmailOAuthClient = null;
  const oauthClientPath = path.join(sourceStateDir, '.gmail_oauth_client.dpapi.json');
  if (fs.existsSync(oauthClientPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(oauthClientPath, 'utf8'));
      const clientId = tryDecryptField(raw.clientId || raw.clientIdEnc, box);
      const clientSecret = tryDecryptField(raw.clientSecretRef || raw.clientSecretEnc || raw.clientSecret, box);
      if (clientId) {
        gmailOAuthClient = {
          version: raw.version || 1,
          clientId,
          clientSecret,
          updatedAt: raw.updatedAt || raw.savedAt || new Date().toISOString()
        };
        includedNames.push('.gmail_oauth_client.dpapi.json(re-sealable)');
      }
    } catch (err) {
      throw new Error(`FAILED_TO_UNWRAP_OAUTH_CLIENT_DPAPI: ${err.message}`);
    }
  }

  // Unwrap DPAPI Gmail Accounts Vault (.gmail_accounts_vault.dpapi.json -> accounts[].tokenRef)
  let gmailAccountsVault = null;
  const vaultPath = path.join(sourceStateDir, '.gmail_accounts_vault.dpapi.json');
  if (fs.existsSync(vaultPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(vaultPath, 'utf8'));
      const accounts = Array.isArray(raw.accounts) ? raw.accounts : [];
      const portableAccounts = accounts.map(acct => {
        const clone = { ...acct };
        if (clone.tokenRef) {
          clone._portableTokenJson = tryDecryptField(clone.tokenRef, box);
          delete clone.tokenRef;
        }
        if (clone.refreshTokenEnc) {
          clone._portableRefreshToken = tryDecryptField(clone.refreshTokenEnc, box);
          delete clone.refreshTokenEnc;
        }
        if (clone.accessTokenEnc) {
          clone._portableAccessToken = tryDecryptField(clone.accessTokenEnc, box);
          delete clone.accessTokenEnc;
        }
        return clone;
      });
      if (portableAccounts.length > 0) {
        gmailAccountsVault = {
          version: raw.version || 1,
          updatedAt: raw.updatedAt || new Date().toISOString(),
          accounts: portableAccounts
        };
        includedNames.push(`.gmail_accounts_vault.dpapi.json(${portableAccounts.length} accounts, re-sealable)`);
      }
    } catch (err) {
      throw new Error(`FAILED_TO_UNWRAP_GMAIL_VAULT_DPAPI: ${err.message}`);
    }
  }

  // Unwrap DPAPI Master Workspace Private Cloud Config (.master_cloud_config.dpapi.json -> tokenRef)
  let masterCloudConfig = null;
  const masterCloudPath = path.join(sourceStateDir, '.master_cloud_config.dpapi.json');
  if (fs.existsSync(masterCloudPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(masterCloudPath, 'utf8'));
      const plainToken = raw.tokenRef ? tryDecryptField(raw.tokenRef, box) : '';
      masterCloudConfig = {
        version: raw.version || 1,
        provider: raw.provider || 'GITHUB_PRIVATE_GIST',
        owner: raw.owner || '',
        repo: raw.repo || '',
        branch: raw.branch || 'main',
        pathPrefix: raw.pathPrefix || 'xpider-master-snapshots',
        endpointUrl: raw.endpointUrl || '',
        tokenHint: raw.tokenHint || '',
        token: plainToken,
        updatedAt: raw.updatedAt || new Date().toISOString()
      };
      includedNames.push('.master_cloud_config.dpapi.json(re-sealable)');
    } catch (err) {
      throw new Error(`FAILED_TO_UNWRAP_MASTER_CLOUD_DPAPI: ${err.message}`);
    }
  }

  // Unwrap Privacy Relay config & DPAPI node credentials (%LOCALAPPDATA%\XPIDER_Privacy_Relay)
  let privacyRelay = null;
  if (sourcePrivacyDir && fs.existsSync(sourcePrivacyDir)) {
    const pr = {
      egressPoolConfig: null,
      privateEgressTransaction: null,
      nodeCredentials: {}
    };
    let prHasAny = false;
    const poolPath = path.join(sourcePrivacyDir, 'egress_pool_config.json');
    if (fs.existsSync(poolPath)) {
      const content = fs.readFileSync(poolPath, 'utf8');
      if (content && content.trim()) {
        pr.egressPoolConfig = content;
        prHasAny = true;
        includedNames.push('XPIDER_Privacy_Relay/egress_pool_config.json');
      }
    }
    const txPath = path.join(sourcePrivacyDir, '.private_egress_transaction.json');
    if (fs.existsSync(txPath)) {
      const content = fs.readFileSync(txPath, 'utf8');
      if (content && content.trim()) {
        pr.privateEgressTransaction = content;
        prHasAny = true;
        includedNames.push('XPIDER_Privacy_Relay/.private_egress_transaction.json');
      }
    }
    const credsPath = path.join(sourcePrivacyDir, '.local_credentials.json');
    if (fs.existsSync(credsPath)) {
      try {
        const rawCreds = JSON.parse(fs.readFileSync(credsPath, 'utf8'));
        const collected = {};
        if (rawCreds && typeof rawCreds === 'object') {
          for (const [k, v] of Object.entries(rawCreds)) {
            if (k === 'nodes') continue;
            const ref = (typeof v === 'string') ? v : (v && typeof v === 'object' ? v.credentialRef : '');
            if (ref) collected[k] = ref;
          }
          if (rawCreds.nodes && typeof rawCreds.nodes === 'object') {
            for (const [k, v] of Object.entries(rawCreds.nodes)) {
              const ref = (typeof v === 'string') ? v : (v && typeof v === 'object' ? v.credentialRef : '');
              if (ref && !collected[k]) collected[k] = ref;
            }
          }
        }
        let unwrappedCount = 0;
        for (const [nodeId, cipherRef] of Object.entries(collected)) {
          const plain = tryDecryptField(cipherRef, box);
          if (plain) {
            pr.nodeCredentials[nodeId] = plain;
            unwrappedCount++;
          }
        }
        if (unwrappedCount > 0) {
          prHasAny = true;
          includedNames.push(`XPIDER_Privacy_Relay/.local_credentials.json(${unwrappedCount} nodes, re-sealable)`);
        }
      } catch (err) {
        throw new Error(`FAILED_TO_UNWRAP_PRIVACY_RELAY_DPAPI: ${err.message}`);
      }
    }
    if (prHasAny) privacyRelay = pr;
  }

  const payload = {
    schemaVersion: SEED_SCHEMA_VERSION,
    warning: 'LOCAL_PRIVATE_ONLY — CONTAINS OWNER CREDENTIALS — DO NOT COMMIT OR UPLOAD TO GITHUB',
    packedAtUtc: new Date().toISOString(),
    files,
    gmailOAuthClient,
    gmailAccountsVault,
    masterCloudConfig,
    privacyRelay
  };

  const jsonBuf = Buffer.from(JSON.stringify(payload), 'utf8');
  const sha256 = crypto.createHash('sha256').update(jsonBuf).digest('hex');
  // Wrap in AES-256-GCM envelope (prevents accidental plain-text scanning / corruption, verifies integrity via GCM tag + SHA-256)
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(jsonBuf), cipher.final()]);
  const tag = cipher.getAuthTag();

  const envelope = {
    magic: 'XPIDER_LOCAL_SEED_V1',
    warning: 'LOCAL_PRIVATE_ONLY_DO_NOT_UPLOAD_TO_GITHUB',
    alg: 'aes-256-gcm',
    sha256,
    k: key.toString('base64'),
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: enc.toString('base64')
  };

  if (outSeedPath) {
    fs.mkdirSync(path.dirname(outSeedPath), { recursive: true });
    fs.writeFileSync(outSeedPath, JSON.stringify(envelope), { mode: 0o600 });
  }

  return {
    ok: true,
    includedCount: includedNames.length,
    includedNames,
    sha256,
    outSeedPath: outSeedPath || null
  };
}

function applyPersonalSeed({
  seedPath,
  targetStateDir,
  targetPrivacyDir = null,
  targetCompanionDir = null,
  overwriteExisting = false,
  deleteSeedAfterApply = false,
  trustedTestMode = false,
  cryptoBox = null
} = {}) {
  if (!seedPath || !fs.existsSync(seedPath)) {
    throw new Error(`SEED_FILE_NOT_FOUND: ${seedPath}`);
  }
  if (!targetStateDir) throw new Error('TARGET_STATE_DIR_REQUIRED');
  fs.mkdirSync(targetStateDir, { recursive: true });

  const box = cryptoBox || defaultCryptoBox();
  const envelope = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
  if (!envelope || envelope.magic !== 'XPIDER_LOCAL_SEED_V1' || envelope.alg !== 'aes-256-gcm') {
    throw new Error('INVALID_PERSONAL_SEED_ENVELOPE');
  }

  const key = Buffer.from(envelope.k, 'base64');
  const iv = Buffer.from(envelope.iv, 'base64');
  const tag = Buffer.from(envelope.tag, 'base64');
  const enc = Buffer.from(envelope.data, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  const plainBuf = Buffer.concat([decipher.update(enc), decipher.final()]);
  const actualSha = crypto.createHash('sha256').update(plainBuf).digest('hex');
  if (actualSha !== envelope.sha256) {
    throw new Error('PERSONAL_SEED_SHA256_MISMATCH');
  }

  const payload = JSON.parse(plainBuf.toString('utf8'));
  if (payload.schemaVersion !== SEED_SCHEMA_VERSION) {
    throw new Error(`UNSUPPORTED_SEED_SCHEMA: ${payload.schemaVersion}`);
  }

  const writeFileSafe = (destPath, contentStr, sensitive) => {
    if (sensitive && !trustedTestMode) {
      writeProtectedSecretFile(destPath, contentStr);
    } else {
      fs.writeFileSync(destPath, contentStr, { mode: 0o600 });
    }
  };

  const applied = [];
  const skippedExisting = [];
  const files = payload.files && typeof payload.files === 'object' ? payload.files : {};

  for (const fname of PORTABLE_TEXT_FILES) {
    if (typeof files[fname] !== 'string' || !files[fname]) continue;
    const destPath = path.join(targetStateDir, fname);
    if (!overwriteExisting && fs.existsSync(destPath)) {
      if (SENSITIVE_ACL_FILES.has(fname) && !trustedTestMode && process.platform === 'win32' && process.env.USERNAME) {
        try {
          verifyWindowsDacl(destPath, process.env.USERNAME);
          skippedExisting.push(fname);
        } catch (_) {
          const existingContent = fs.readFileSync(destPath, 'utf8');
          writeProtectedSecretFile(destPath, existingContent);
          applied.push(`${fname}(acl-repaired)`);
        }
      } else {
        skippedExisting.push(fname);
      }
      continue;
    }
    writeFileSafe(destPath, files[fname], SENSITIVE_ACL_FILES.has(fname));
    applied.push(fname);
  }

  // Re-seal Gmail OAuth Client matching exact GmailAccountVault schema (clientId + clientSecretRef)
  if (payload.gmailOAuthClient && payload.gmailOAuthClient.clientId) {
    const destPath = path.join(targetStateDir, '.gmail_oauth_client.dpapi.json');
    if (!overwriteExisting && fs.existsSync(destPath)) {
      skippedExisting.push('.gmail_oauth_client.dpapi.json');
    } else {
      const c = payload.gmailOAuthClient;
      const secretRef = c.clientSecret ? box.encrypt(c.clientSecret) : null;
      const resealed = {
        version: c.version || 1,
        clientId: String(c.clientId),
        hasClientSecret: Boolean(secretRef),
        clientSecretRef: secretRef,
        updatedAt: c.updatedAt || new Date().toISOString(),
        migratedAt: new Date().toISOString()
      };
      writeFileSafe(destPath, JSON.stringify(resealed, null, 2) + '\n', true);
      applied.push('.gmail_oauth_client.dpapi.json(resealed)');
    }
  }

  // Re-seal Gmail Connected Accounts Vault matching exact GmailAccountVault schema (accounts[].tokenRef)
  if (payload.gmailAccountsVault && Array.isArray(payload.gmailAccountsVault.accounts) && payload.gmailAccountsVault.accounts.length > 0) {
    const destPath = path.join(targetStateDir, '.gmail_accounts_vault.dpapi.json');
    if (!overwriteExisting && fs.existsSync(destPath)) {
      skippedExisting.push('.gmail_accounts_vault.dpapi.json');
    } else {
      const resealedAccounts = payload.gmailAccountsVault.accounts.map(acct => {
        const out = { ...acct };
        if (out._portableTokenJson) {
          out.tokenRef = box.encrypt(out._portableTokenJson);
          delete out._portableTokenJson;
        }
        if (out._portableRefreshToken) {
          out.refreshTokenEnc = box.encrypt(out._portableRefreshToken);
          delete out._portableRefreshToken;
        }
        if (out._portableAccessToken) {
          out.accessTokenEnc = box.encrypt(out._portableAccessToken);
          delete out._portableAccessToken;
        }
        return out;
      });
      const resealedVault = {
        version: payload.gmailAccountsVault.version || 1,
        updatedAt: new Date().toISOString(),
        accounts: resealedAccounts
      };
      writeFileSafe(destPath, JSON.stringify(resealedVault, null, 2) + '\n', true);
      applied.push(`.gmail_accounts_vault.dpapi.json(${resealedAccounts.length} accounts resealed)`);
    }
  }

  // Re-seal Master Workspace Private Cloud Config (.master_cloud_config.dpapi.json)
  if (payload.masterCloudConfig && payload.masterCloudConfig.provider) {
    const destPath = path.join(targetStateDir, '.master_cloud_config.dpapi.json');
    if (!overwriteExisting && fs.existsSync(destPath)) {
      skippedExisting.push('.master_cloud_config.dpapi.json');
    } else {
      const mc = payload.masterCloudConfig;
      const tokenRef = mc.token ? box.encrypt(mc.token) : null;
      const resealedMc = {
        version: mc.version || 1,
        provider: mc.provider,
        owner: mc.owner || '',
        repo: mc.repo || '',
        branch: mc.branch || 'main',
        pathPrefix: mc.pathPrefix || 'xpider-master-snapshots',
        endpointUrl: mc.endpointUrl || '',
        hasToken: Boolean(tokenRef),
        tokenHint: mc.tokenHint || '',
        tokenRef,
        updatedAt: mc.updatedAt || new Date().toISOString(),
        migratedAt: new Date().toISOString()
      };
      writeFileSafe(destPath, JSON.stringify(resealedMc, null, 2) + '\n', true);
      applied.push('.master_cloud_config.dpapi.json(resealed)');
    }
  }

  // Re-seal & restore Privacy Relay pool config, transaction metadata & node credentials (.local_credentials.json)
  if (payload.privacyRelay && typeof payload.privacyRelay === 'object') {
    const pr = payload.privacyRelay;
    const prTargets = [];
    if (targetPrivacyDir) prTargets.push({ label: 'XPIDER_Privacy_Relay', dir: targetPrivacyDir });
    if (targetCompanionDir) prTargets.push({ label: 'App/companion', dir: targetCompanionDir });

    const seedPoolParsed = (() => {
      try { return pr.egressPoolConfig ? JSON.parse(pr.egressPoolConfig) : null; } catch (_) { return null; }
    })();
    const seedResCfg = seedPoolParsed && seedPoolParsed.residentialProxyConfig ? seedPoolParsed.residentialProxyConfig : null;
    const seedHasResAuth = Boolean(seedResCfg && seedResCfg.host && seedResCfg.username && String(seedResCfg.username).trim().length > 0);
    const seedResNodeId = (seedResCfg && seedResCfg.id) || 'residential-upstream-primary';

    const shouldRestorePoolFile = (destPath) => {
      if (overwriteExisting || !fs.existsSync(destPath)) return true;
      try {
        const parsed = JSON.parse(fs.readFileSync(destPath, 'utf8'));
        if (!parsed) return true;
        // [RC32 Upgrade Fix] If personal seed carries authenticated Decodo/residential credentials (USERNAME_PASSWORD),
        // ALWAYS upgrade an existing PC whose pool config lacks residential username or still has residential disabled!
        const curRes = parsed.residentialProxyConfig || null;
        const curHasResAuth = Boolean(curRes && curRes.host && curRes.username && String(curRes.username).trim().length > 0);
        if (seedHasResAuth && (!curHasResAuth || (seedPoolParsed.residentialProxySelected && !parsed.residentialProxySelected))) {
          return true;
        }
        return (!Array.isArray(parsed.nodes) || parsed.nodes.length === 0) && !curHasResAuth;
      } catch (_) {
        return true;
      }
    };

    const nodeCredEntries = pr.nodeCredentials && typeof pr.nodeCredentials === 'object'
      ? Object.entries(pr.nodeCredentials).filter(([k, v]) => k && typeof v === 'string' && v.length > 0)
      : [];
    const resealedCredsMap = {};
    for (const [nodeId, plain] of nodeCredEntries) {
      resealedCredsMap[nodeId] = box.encrypt(plain);
    }

    for (const tgt of prTargets) {
      fs.mkdirSync(tgt.dir, { recursive: true });
      if (typeof pr.egressPoolConfig === 'string' && pr.egressPoolConfig.trim()) {
        const destPool = path.join(tgt.dir, 'egress_pool_config.json');
        if (shouldRestorePoolFile(destPool)) {
          writeFileSafe(destPool, pr.egressPoolConfig, false);
          applied.push(`${tgt.label}/egress_pool_config.json`);
        } else if (seedHasResAuth && seedPoolParsed && fs.existsSync(destPool)) {
          // [RC38] Even on an existing PC that already had a username saved, sync the seed's authoritative
          // residentialProxyConfig (host/port/type/username) & physicalGate.enabled=false so stale host/port never breaks!
          try {
            const curParsed = JSON.parse(fs.readFileSync(destPool, 'utf8')) || {};
            const curRes = curParsed.residentialProxyConfig || {};
            const needsSync = (
              curRes.host !== seedResCfg.host ||
              Number(curRes.port) !== Number(seedResCfg.port) ||
              curRes.type !== seedResCfg.type ||
              curRes.username !== seedResCfg.username ||
              curParsed.activeResidentialProvider !== seedPoolParsed.activeResidentialProvider ||
              Boolean(curParsed.residentialDisabledByOwner) ||
              !curParsed.residentialProxySelected
            );
            if (needsSync) {
              const mergedPool = {
                ...curParsed,
                residentialProxySelected: Boolean(seedPoolParsed.residentialProxySelected),
                residentialDisabledByOwner: false,
                activeResidentialProvider: seedPoolParsed.activeResidentialProvider || curParsed.activeResidentialProvider || 'decodo',
                residentialProfiles: {
                  ...(curParsed.residentialProfiles && typeof curParsed.residentialProfiles === 'object' ? curParsed.residentialProfiles : {}),
                  ...(seedPoolParsed.residentialProfiles && typeof seedPoolParsed.residentialProfiles === 'object' ? seedPoolParsed.residentialProfiles : {})
                },
                residentialProxyConfig: { ...seedResCfg },
                physicalGate: { ...(curParsed.physicalGate || {}), enabled: false }
              };
              writeFileSafe(destPool, JSON.stringify(mergedPool, null, 2) + '\n', false);
              applied.push(`${tgt.label}/egress_pool_config.json(res-synced)`);
            } else {
              skippedExisting.push(`${tgt.label}/egress_pool_config.json`);
            }
          } catch (_) {
            writeFileSafe(destPool, pr.egressPoolConfig, false);
            applied.push(`${tgt.label}/egress_pool_config.json`);
          }
        } else {
          skippedExisting.push(`${tgt.label}/egress_pool_config.json`);
        }
      }
      if (typeof pr.privateEgressTransaction === 'string' && pr.privateEgressTransaction.trim()) {
        const destTx = path.join(tgt.dir, '.private_egress_transaction.json');
        if (overwriteExisting || !fs.existsSync(destTx)) {
          writeFileSafe(destTx, pr.privateEgressTransaction, false);
          applied.push(`${tgt.label}/.private_egress_transaction.json`);
        } else {
          skippedExisting.push(`${tgt.label}/.private_egress_transaction.json`);
        }
      }
      if (Object.keys(resealedCredsMap).length > 0) {
        const destCreds = path.join(tgt.dir, '.local_credentials.json');
        let merged = {};
        if (!overwriteExisting && fs.existsSync(destCreds)) {
          try { merged = JSON.parse(fs.readFileSync(destCreds, 'utf8')) || {}; } catch (_) { merged = {}; }
        }
        if (!merged.nodes || typeof merged.nodes !== 'object') merged.nodes = {};
        let updatedCount = 0;
        for (const [nodeId, cipherRef] of Object.entries(resealedCredsMap)) {
          // Always refresh re-sealed residential upstream credential when seed carries authenticated residential config
          const isResUpgrade = seedHasResAuth && (nodeId === seedResNodeId || nodeId === 'residential-upstream-primary');
          if (overwriteExisting || isResUpgrade || !merged[nodeId] || !merged.nodes[nodeId]) {
            merged[nodeId] = cipherRef;
            merged.nodes[nodeId] = { credentialRef: cipherRef };
            updatedCount++;
          }
        }
        if (updatedCount > 0 || overwriteExisting || !fs.existsSync(destCreds)) {
          writeFileSafe(destCreds, JSON.stringify(merged, null, 2) + '\n', true);
          applied.push(`${tgt.label}/.local_credentials.json(${updatedCount} nodes resealed)`);
        } else {
          skippedExisting.push(`${tgt.label}/.local_credentials.json`);
        }
      }
    }
  }

  if (deleteSeedAfterApply) {
    try { fs.unlinkSync(seedPath); } catch (_) {}
  }

  return {
    ok: true,
    appliedCount: applied.length,
    applied,
    skippedExistingCount: skippedExisting.length,
    skippedExisting
  };
}

// CLI entrypoint for local-only builder & XpiderSetup.cs installer
if (require.main === module) {
  const args = process.argv.slice(2);
  const getArg = (flag) => {
    const idx = args.indexOf(flag);
    return (idx >= 0 && idx + 1 < args.length) ? args[idx + 1] : '';
  };
  try {
    if (args.includes('--pack-seed')) {
      const srcDir = getArg('--source-state-dir') || path.join(process.env.LOCALAPPDATA || '', 'XPIDER', 'Sidecar');
      const srcPrivacyDir = getArg('--source-privacy-dir') || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'XPIDER_Privacy_Relay') : null);
      const outPath = getArg('--out');
      if (!outPath) throw new Error('MISSING_--out');
      const res = packPersonalSeed({ sourceStateDir: srcDir, sourcePrivacyDir: srcPrivacyDir, outSeedPath: outPath });
      console.log(`PERSONAL_SEED_PACKED count=${res.includedCount} sha256=${res.sha256}`);
      console.log(`ITEMS=${res.includedNames.join(', ')}`);
      process.exit(0);
    }
    if (args.includes('--apply-seed')) {
      const seedPath = getArg('--seed');
      const targetDir = getArg('--target-state-dir') || path.join(process.env.LOCALAPPDATA || '', 'XPIDER', 'Sidecar');
      const targetPrivacyDir = getArg('--target-privacy-dir') || (process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'XPIDER_Privacy_Relay') : null);
      const targetCompanionDir = getArg('--target-companion-dir') || null;
      const overwrite = args.includes('--overwrite');
      const delAfter = args.includes('--delete-after');
      const res = applyPersonalSeed({
        seedPath,
        targetStateDir: targetDir,
        targetPrivacyDir,
        targetCompanionDir,
        overwriteExisting: overwrite,
        deleteSeedAfterApply: delAfter
      });
      console.log(`PERSONAL_SEED_APPLIED applied=${res.appliedCount} skipped=${res.skippedExistingCount}`);
      if (res.applied.length) console.log(`APPLIED=${res.applied.join(', ')}`);
      if (res.skippedExisting.length) console.log(`SKIPPED=${res.skippedExisting.join(', ')}`);
      process.exit(0);
    }
    if (args.includes('--repair-acls')) {
      const targetDir = getArg('--target-state-dir') || path.join(process.env.LOCALAPPDATA || '', 'XPIDER', 'Sidecar');
      const res = repairSidecarFileAcls({ targetStateDir: targetDir });
      console.log(`SIDECAR_ACLS_CHECKED verified=${res.verified.length} repaired=${res.repaired.length} failed=${res.failed.length}`);
      if (res.repaired.length) console.log(`REPAIRED=${res.repaired.join(', ')}`);
      if (res.failed.length) console.log(`FAILED=${res.failed.map(f => `${f.file}:${f.error}`).join('; ')}`);
      process.exit(res.ok ? 0 : 1);
    }
    console.error('USAGE: node xpider-personal-migration.js --pack-seed --source-state-dir <dir> --out <file> | --apply-seed --seed <file> --target-state-dir <dir> [--overwrite] [--delete-after] | --repair-acls --target-state-dir <dir>');
    process.exit(1);
  } catch (err) {
    console.error(`[XPIDER_MIGRATION_ERROR] ${err.message}`);
    process.exit(1);
  }
}

module.exports = {
  SEED_SCHEMA_VERSION,
  PORTABLE_TEXT_FILES,
  SENSITIVE_ACL_FILES,
  repairSidecarFileAcls,
  packPersonalSeed,
  applyPersonalSeed
};
