/**
 * winsec.js
 * 
 * Windows Secure Secret Storage for XPIDER Companion Privacy Relay (Issue #6 R6.9G.10.3 Blocker 2).
 * 
 * Invariants (Strict Fail-Closed):
 * - Persistent JSON configs must NEVER contain plaintext proxy passwords.
 * - Windows DPAPI (CurrentUser scope) encrypts proxy credentials into "dpapi:<base64>".
 * - Opt-in environment variable reference "ENV:<name>" supported.
 * - ZERO weak machine-derived cipher fallbacks. DPAPI failure MUST fail closed.
 * - ZERO plaintext fallback in decrypt(): unknown/unprefixed credentialRef is rejected.
 * - sanitizeNodeForSave() strictly rejects/migrates insecure credentialRef values.
 * - In-memory cache prevents spawning PowerShell on every proxied request.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

function resolveWindowsPowerShell() {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const full = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(full) ? full : 'powershell.exe';
}

const memoryCache = new Map();

/**
 * Encrypt plaintext string using Windows DPAPI (CurrentUser scope).
 * Returns string starting with 'dpapi:<base64>'.
 * Fails closed if DPAPI is unavailable or encounters an error.
 */
function encrypt(plaintext) {
  if (!plaintext || typeof plaintext !== 'string') return '';
  if (memoryCache.has(`ENC:${plaintext}`)) {
    return memoryCache.get(`ENC:${plaintext}`);
  }

  // Support test hook for DPAPI failure injection
  if (process.env.XPIDER_FORCE_DPAPI_FAIL === '1') {
    throw new Error('[WINSEC_FATAL] DPAPI encryption failed (injected failure). Fail-closed: refusing insecure secret storage.');
  }

  if (process.platform === 'win32') {
    try {
      const plainB64 = Buffer.from(plaintext, 'utf8').toString('base64');
      const script = `
        $ProgressPreference = 'SilentlyContinue'
        Add-Type -AssemblyName System.Security
        $bytes = [Convert]::FromBase64String('${plainB64}')
        $enc = [System.Security.Cryptography.ProtectedData]::Protect($bytes, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
        [Convert]::ToBase64String($enc)
      `;
      const b64 = Buffer.from(script, 'utf16le').toString('base64');
      const out = execFileSync(resolveWindowsPowerShell(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', b64], { encoding: 'utf8' });
      const rawCipher = out.trim().split(/\r?\n/).pop().trim();
      if (rawCipher && rawCipher.length > 10) {
        const result = `dpapi:${rawCipher}`;
        memoryCache.set(`ENC:${plaintext}`, result);
        memoryCache.set(result, plaintext);
        return result;
      }
      throw new Error('DPAPI returned empty or invalid ciphertext');
    } catch (err) {
      throw new Error(`[WINSEC_FATAL] DPAPI encryption failed: ${err.message}. Fail-closed: refusing insecure secret storage.`);
    }
  }

  // Non-Windows platform: fail closed unless ENV reference is used
  throw new Error('[WINSEC_FATAL] Windows DPAPI is required for secret encryption on this system. For non-Windows environments, use ENV:<VAR_NAME>.');
}

/**
 * Decrypt credential reference.
 * Strictly accepts ONLY explicit secure schemes:
 * - 'dpapi:<base64>'
 * - 'ENV:<variable_name>'
 * 
 * Rejects unknown or unprefixed credentialRef.
 * NEVER returns raw credentialRef as plaintext.
 */
function decrypt(cipherRef) {
  if (!cipherRef || typeof cipherRef !== 'string') return '';
  if (memoryCache.has(cipherRef)) {
    return memoryCache.get(cipherRef);
  }

  // Scheme 1: Environment variable reference (ENV:VAR_NAME)
  if (cipherRef.startsWith('ENV:')) {
    const envVar = cipherRef.slice(4).trim();
    return process.env[envVar] || '';
  }

  // Scheme 2: Windows DPAPI ciphertext (dpapi:BASE64)
  if (cipherRef.startsWith('dpapi:')) {
    const rawCipher = cipherRef.slice(6).trim();
    if (process.platform === 'win32') {
      try {
        const script = `
          $ProgressPreference = 'SilentlyContinue'
          Add-Type -AssemblyName System.Security
          $raw = [Convert]::FromBase64String('${rawCipher.replace(/'/g, "''")}')
          $dec = [System.Security.Cryptography.ProtectedData]::Unprotect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
          [Convert]::ToBase64String($dec)
        `;
        const b64 = Buffer.from(script, 'utf16le').toString('base64');
        const out = execFileSync(resolveWindowsPowerShell(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', b64], { encoding: 'utf8' });
        const decB64 = out.trim().split(/\r?\n/).pop().trim();
        const plain = Buffer.from(decB64, 'base64').toString('utf8');
        memoryCache.set(cipherRef, plain);
        return plain;
      } catch (err) {
        console.warn('[WINSEC_WARN] DPAPI decryption failed:', err.message);
        return '';
      }
    }
    return '';
  }

  // Rejection of unknown/unprefixed schemes: NEVER return raw cipherRef as plaintext!
  console.warn('[WINSEC_REJECT] Insecure or unsupported credentialRef scheme. Only "dpapi:" and "ENV:" are accepted:', cipherRef);
  return '';
}

/**
 * Discovers and reads the unversioned local credentials store (.local_credentials.json).
 * Checks companion directory, workspace roots, and persistent %LOCALAPPDATA%.
 */
function getGlobalAppDataDir() {
  if (process.env.XPIDER_DISABLE_GLOBAL_CRED_STORE === '1') return null;
  const localAppData = process.env.LOCALAPPDATA || (process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local') : null);
  if (!localAppData) return null;
  return path.join(localAppData, 'XPIDER_Privacy_Relay');
}

function loadAllLocalCredentialStores(companionDir) {
  const candidates = [];
  const appData = getGlobalAppDataDir();
  if (appData) {
    // 1. Authoritative persistent global store (%LOCALAPPDATA%\XPIDER_Privacy_Relay\.local_credentials.json)
    candidates.push(path.join(appData, '.local_credentials.json'));
  }
  // 2. Package-local fallback stores
  candidates.push(
    path.join(companionDir || __dirname, '.local_credentials.json'),
    path.join(__dirname, '.local_credentials.json'),
    path.join(process.cwd(), 'companion', '.local_credentials.json'),
    path.join(process.cwd(), '.local_credentials.json')
  );

  const seen = new Set();
  const stores = [];
  for (const p of candidates) {
    const norm = path.resolve(p).toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    try {
      if (fs.existsSync(p)) {
        const raw = fs.readFileSync(p, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          stores.push(parsed);
        }
      }
    } catch (_) {}
  }
  return stores;
}

function loadLocalCredentials(companionDir) {
  const stores = loadAllLocalCredentialStores(companionDir);
  return stores.length > 0 ? stores[0] : null;
}

function extractCredRefFromStore(store, nodeId) {
  if (!store || !nodeId) return '';
  if (typeof store[nodeId] === 'string' && store[nodeId].trim()) {
    return store[nodeId].trim();
  }
  if (store[nodeId] && typeof store[nodeId].credentialRef === 'string' && store[nodeId].credentialRef.trim()) {
    return store[nodeId].credentialRef.trim();
  }
  if (store.nodes && store.nodes[nodeId]) {
    const ent = store.nodes[nodeId];
    if (typeof ent === 'string' && ent.trim()) return ent.trim();
    if (ent && typeof ent.credentialRef === 'string' && ent.credentialRef.trim()) return ent.credentialRef.trim();
  }
  return '';
}

/**
 * Persists an encrypted credential into the unversioned local store (.local_credentials.json).
 * Automatically excluded from git and release packages.
 */
function saveLocalNodeCredential(nodeId, credentialRef, companionDir) {
  if (!nodeId || !credentialRef) return false;
  const targetDir = companionDir || __dirname;
  const targetFile = path.join(targetDir, '.local_credentials.json');
  const appData = getGlobalAppDataDir();
  const appDataFile = appData ? path.join(appData, '.local_credentials.json') : null;

  let currentStore = {};
  // Load existing from appData first, then targetFile
  try {
    if (appDataFile && fs.existsSync(appDataFile)) {
      currentStore = JSON.parse(fs.readFileSync(appDataFile, 'utf8')) || {};
    } else if (fs.existsSync(targetFile)) {
      currentStore = JSON.parse(fs.readFileSync(targetFile, 'utf8')) || {};
    }
  } catch (_) {}

  if (!currentStore.nodes) currentStore.nodes = {};
  currentStore.nodes[nodeId] = { credentialRef };
  currentStore[nodeId] = credentialRef;

  // 1. Write to targetFile (package-local)
  try {
    fs.writeFileSync(targetFile, JSON.stringify(currentStore, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch (_) {}

  // 2. Write to appData (authoritative persistent store)
  if (appData && appDataFile) {
    try {
      if (!fs.existsSync(appData)) fs.mkdirSync(appData, { recursive: true });
      fs.writeFileSync(appDataFile, JSON.stringify(currentStore, null, 2), { encoding: 'utf8', mode: 0o600 });
    } catch (_) {}
  }
  return true;
}

/**
 * Hydrates node.credentialRef in memory from .local_credentials.json if empty.
 * [RC40 Resilience] Scans all candidate stores (global AppData -> package companionDir -> fallbacks);
 * if store #1 lacks the nodeId or contains an undecryptable blob on this Windows session, falls back
 * to the first store whose credentialRef actually decrypts cleanly (and also aliases residential IDs
 * such as 'decodo-ip-auth' to 'residential-upstream-primary' when absent).
 */
function hydrateNode(node, companionDir) {
  if (!node || typeof node !== 'object') return node;
  const hydrated = { ...node };
  if (!hydrated.credentialRef || hydrated.credentialRef === '') {
    const stores = loadAllLocalCredentialStores(companionDir);
    const lookupIds = [];
    if (hydrated.id) lookupIds.push(hydrated.id);
    if (hydrated.id && /decodo|residential/i.test(String(hydrated.id)) && hydrated.id !== 'residential-upstream-primary') {
      lookupIds.push('residential-upstream-primary');
    }
    let firstFoundRef = '';
    for (const store of stores) {
      for (const lid of lookupIds) {
        const ref = extractCredRefFromStore(store, lid);
        if (!ref) continue;
        if (!firstFoundRef) firstFoundRef = ref;
        if (stores.length === 1) {
          hydrated.credentialRef = ref;
          return hydrated;
        }
        try {
          const dec = decrypt(ref);
          if (dec && typeof dec === 'string' && dec.length > 0) {
            hydrated.credentialRef = ref;
            return hydrated;
          }
        } catch (_) {}
      }
    }
    if (firstFoundRef) {
      hydrated.credentialRef = firstFoundRef;
    }
  }
  return hydrated;
}

/**
 * Resolve node credentials safely.
 * If credentialRef is present, it is decrypted. Unprefixed credentialRef is strictly rejected.
 * Hydrates from local protected store if credentialRef is blank in tracked config.
 */
function resolveNodeCredentials(node, companionDir) {
  if (!node) return { username: '', password: '' };
  const username = node.username || '';
  let password = '';

  let credRef = node.credentialRef;
  if (!credRef && !node.password) {
    const hydrated = hydrateNode(node, companionDir);
    credRef = hydrated.credentialRef;
  }

  if (credRef !== undefined && credRef !== null && credRef !== '') {
    password = decrypt(credRef);
  } else if (node.password) {
    // Only permitted for temporary in-memory node objects before persistence
    password = node.password;
  }

  return { username, password };
}

/**
 * Sanitize node before writing to persistent JSON configuration.
 * Plaintext passwords are NEVER permitted in persisted config.
 * 
 * Rules:
 * 1. Plaintext `password` is encrypted to `dpapi:<base64>` and then wiped from the object.
 * 2. Insecure / unprefixed `credentialRef` is migrated to DPAPI or rejected.
 * 3. If DPAPI is unavailable, fails closed (throws Error).
 * 4. Runtime ephemeral fields (observedEgressIp, observedFingerprint, lastVerifiedAt) are deleted.
 */
function sanitizeNodeForSave(node) {
  if (!node || typeof node !== 'object') {
    throw new Error('[WINSEC_FATAL] Invalid node object provided to sanitizeNodeForSave');
  }

  const sanitized = { ...node };

  // 1. If node has plaintext password, encrypt it immediately to DPAPI
  if (sanitized.password && typeof sanitized.password === 'string' && sanitized.password.trim().length > 0) {
    sanitized.credentialRef = encrypt(sanitized.password.trim());
  }
  sanitized.password = ''; // Always wipe plaintext

  // 2. Validate and migrate credentialRef
  if (sanitized.credentialRef && typeof sanitized.credentialRef === 'string') {
    const trimmed = sanitized.credentialRef.trim();
    if (trimmed.startsWith('dpapi:') || trimmed.startsWith('ENV:')) {
      sanitized.credentialRef = trimmed;
    } else {
      // Insecure / raw credentialRef value (e.g. "plain-secret")
      // Migrate to DPAPI or fail closed
      sanitized.credentialRef = encrypt(trimmed);
      if (!sanitized.credentialRef.startsWith('dpapi:') && !sanitized.credentialRef.startsWith('ENV:')) {
        throw new Error('[WINSEC_FATAL] Failed to securely encrypt credentialRef. Refusing to persist insecure secret.');
      }
    }
  } else {
    sanitized.credentialRef = '';
  }

  // Strict double check: ensure password property is strictly blank
  sanitized.password = '';

  // Never persist ephemeral test/runtime state
  delete sanitized.observedEgressIp;
  delete sanitized.observedFingerprint;
  delete sanitized.lastVerifiedAt;
  sanitized.lastHealth = 'UNKNOWN';

  return sanitized;
}

function clearMemoryCache() {
  memoryCache.clear();
}

module.exports = {
  encrypt,
  decrypt,
  protectSecret: encrypt,
  unprotectSecret: decrypt,
  resolveNodeCredentials,
  sanitizeNodeForSave,
  clearMemoryCache,
  loadLocalCredentials,
  saveLocalNodeCredential,
  hydrateNode
};
