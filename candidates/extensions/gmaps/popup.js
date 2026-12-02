// ─── XPIDER EXCLUSIVE SECURE LOCK (Extension UI Script) ──────────────────
(function _initSecureLock() {
  let lockApplied = false;
  function lockExtensionGracefully(reason) {
    if (lockApplied) return;
    lockApplied = true;
    const lockReason = reason || 'SECURITY_TOKEN_INVALID_OR_MISSING';
    console.error('[SECURITY] XPIDER SECURE LOCK ACTIVE (fail-closed, non-crashing):', lockReason);
    if (typeof document !== 'undefined') {
      const injectWarning = () => {
        if (document.getElementById('xpider-unauthorized-overlay')) return;
        const overlay = document.createElement('div');
        overlay.id = 'xpider-unauthorized-overlay';
        overlay.setAttribute('data-lock-reason', lockReason);
        overlay.style.position = 'fixed';
        overlay.style.top = '0';
        overlay.style.left = '0';
        overlay.style.width = '100vw';
        overlay.style.height = '100vh';
        overlay.style.backgroundColor = '#1a0000';
        overlay.style.color = '#ff3333';
        overlay.style.display = 'flex';
        overlay.style.flexDirection = 'column';
        overlay.style.justifyContent = 'center';
        overlay.style.alignItems = 'center';
        overlay.style.zIndex = '2147483647';
        overlay.style.fontFamily = 'sans-serif';
        overlay.style.fontSize = '15px';
        overlay.style.fontWeight = 'bold';
        overlay.style.textAlign = 'center';
        overlay.style.padding = '20px';
        overlay.style.boxSizing = 'border-box';
        const box = document.createElement('div');
        box.style.cssText = 'border:2px solid #ff3333;padding:24px;border-radius:8px;background:#000;max-width:420px;';
        const title = document.createElement('h2');
        title.style.cssText = 'margin:0 0 12px 0;font-size:18px;color:#ff3333;';
        title.textContent = '⚠️ [SECURITY LOCK — FAIL-CLOSED]';
        const msg = document.createElement('p');
        msg.style.cssText = 'margin:0 0 10px 0;line-height:1.4;font-size:13px;color:#f8fafc;';
        msg.textContent = 'Packaged security token is missing or invalid. Operations are blocked fail-closed.';
        const detail = document.createElement('div');
        detail.style.cssText = 'font-size:11px;color:#fca5a5;font-family:monospace;margin-top:8px;';
        detail.textContent = 'Reason: ' + lockReason;
        box.appendChild(title);
        box.appendChild(msg);
        box.appendChild(detail);
        overlay.appendChild(box);
        (document.body || document.documentElement).prepend(overlay);
      };
      if (document.body) injectWarning();
      else document.addEventListener('DOMContentLoaded', injectWarning);
    }
  }

  let verified = false;
  function tryInternalExtensionTokenCheck() {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getURL === 'function') {
        fetch(chrome.runtime.getURL('security-token.json'))
          .then(r => {
            if (!r || !r.ok) throw new Error('HTTP_' + (r ? r.status : 'ERR'));
            return r.json();
          })
          .then(data => {
            if (data && data.token === 'XPIDER_SECURE_SESSION_v4_17_5') {
              verified = true;
              console.log('[SECURITY] XPIDER Extension UI verified via internal extension token.');
            } else {
              lockExtensionGracefully('SECURITY_TOKEN_MISMATCH');
            }
          })
          .catch(() => lockExtensionGracefully('SECURITY_TOKEN_MISSING_OR_UNREADABLE'));
      } else {
        lockExtensionGracefully('CHROME_RUNTIME_UNAVAILABLE');
      }
    } catch (e) {
      lockExtensionGracefully('SECURITY_CHECK_EXCEPTION');
    }
  }

  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
      const safetyTimeout = setTimeout(() => { if (!verified) tryInternalExtensionTokenCheck(); }, 1000);
      chrome.runtime.sendMessage({ action: 'xpider-check-security-status' }, (response) => {
        clearTimeout(safetyTimeout);
        if (response && response.verified === true) {
          verified = true;
          console.log('[SECURITY] XPIDER Extension UI verified via Background SW.');
        } else {
          tryInternalExtensionTokenCheck();
        }
      });
    } else {
      tryInternalExtensionTokenCheck();
    }
  } catch (e) {
    lockExtensionGracefully('SECURITY_INIT_EXCEPTION');
  }
})();
// ─── END XPIDER EXCLUSIVE SECURE LOCK ──────────────────────────────────────

// popup.js - UI Management & Exporting

document.addEventListener('DOMContentLoaded', () => {
  const startBtn = document.getElementById('startBtn');
  const stopBtn = document.getElementById('stopBtn');
  const clearBtn = document.getElementById('clearBtn');
  const exportCsv = document.getElementById('exportCsv');
  const exportJson = document.getElementById('exportJson');
  
  const leadCountEl = document.getElementById('leadCount');
  const emailCountEl = document.getElementById('emailCount');
  const statusBadge = document.getElementById('botStatus');
  const resultsTable = document.getElementById('resultsTable').querySelector('tbody');

  // Settings elements
  const settingsBtn = document.getElementById('settingsBtn');
  const settingsScreen = document.getElementById('settingsScreen');
  const closeSettingsBtn = document.getElementById('closeSettingsBtn');
  const langSelect = document.getElementById('langSelect');
  const witKeyInput = document.getElementById('witKey');
  const saveConfigBtn = document.getElementById('saveConfigBtn');

  let currentLang = 'en';

  // Load initial state and language
  chrome.storage.local.get(['scrapedData', 'scrapingActive', 'language', 'witKey'], (result) => {
    currentLang = result.language || 'en';
    if (langSelect) langSelect.value = currentLang;
    applyTranslations(currentLang);

    // Load Captcha Settings
    if (witKeyInput && result.witKey) witKeyInput.value = result.witKey;

    if (result.scrapedData) updateUI(result.scrapedData, currentLang);
    if (result.scrapingActive) setUIStatus(true, currentLang);
  });

  // Listen for updates from background
  chrome.runtime.onMessage.addListener((message) => {
    if (message.action === 'dataUpdated') {
      updateUI(message.data);
    }
  });

  startBtn.addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      chrome.tabs.sendMessage(tabs[0].id, { action: 'start' });
      chrome.runtime.sendMessage({ action: 'startScraping' });
      setUIStatus(true);
    });
  });

  stopBtn.addEventListener('click', () => {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      chrome.tabs.sendMessage(tabs[0].id, { action: 'stop' });
      chrome.runtime.sendMessage({ action: 'stopScraping' });
      setUIStatus(false);
    });
  });

  clearBtn.addEventListener('click', () => {
    if (confirm('Are you sure you want to clear all scraped data?')) {
      chrome.storage.local.set({ scrapedData: [] }, () => {
        updateUI([], currentLang);
      });
    }
  });
  saveConfigBtn.addEventListener('click', () => {
    const config = {
      captchaMethod: 'audio', // 항상 Wit.ai 음성 우회
      witKey: witKeyInput ? witKeyInput.value.trim() : ''
    };
    chrome.storage.local.set(config, () => {
      saveConfigBtn.innerText = i18n('btn_save_success', currentLang);
      saveConfigBtn.classList.add('save-success');
      saveConfigBtn.disabled = true;
      
      setTimeout(() => {
        saveConfigBtn.innerText = i18n('btn_save_config', currentLang);
        saveConfigBtn.classList.remove('save-success');
        saveConfigBtn.disabled = false;
      }, 3000);
    });
  });

  // Settings Logic
  settingsBtn.addEventListener('click', () => {
    settingsScreen.classList.remove('hidden');
  });

  closeSettingsBtn.addEventListener('click', () => {
    settingsScreen.classList.add('hidden');
  });

  if (langSelect) {
    langSelect.addEventListener('change', (e) => {
      currentLang = e.target.value;
      chrome.storage.local.set({ language: currentLang }, () => {
        applyTranslations(currentLang);
        chrome.storage.local.get(['scrapedData', 'scrapingActive'], (res) => {
          updateUI(res.scrapedData || [], currentLang);
          setUIStatus(res.scrapingActive || false, currentLang);
        });
      });
    });
  }

  exportCsv.addEventListener('click', () => {
    chrome.storage.local.get(['scrapedData'], (result) => {
      const data = result.scrapedData || [];
      if (data.length === 0) return alert('No data to export');
      downloadCsv(data);
    });
  });

  exportJson.addEventListener('click', () => {
    chrome.storage.local.get(['scrapedData'], (result) => {
      const data = result.scrapedData || [];
      if (data.length === 0) return alert('No data to export');
      downloadJson(data);
    });
  });

  function updateUI(data, lang = currentLang) {
    leadCountEl.innerText = data.length;
    
    let enrichmentCount = 0;
    if (lang === 'en') {
      enrichmentCount = data.filter(b => b.email && b.email !== 'N/A' && b.email !== 'Not Found').length;
    } else {
      enrichmentCount = data.filter(b => {
        const hasEmail = b.email && b.email !== 'N/A' && b.email !== 'Not Found';
        const hasNewWebsite = b.website && b.website !== 'N/A' && b.status === 'complete';
        return hasEmail || hasNewWebsite;
      }).length;
    }
    
    emailCountEl.innerText = enrichmentCount;
    
    // Update table (show last 10)
    resultsTable.innerHTML = '';
    data.slice(-10).reverse().forEach(business => {
      const row = document.createElement('tr');
      row.innerHTML = `
        <td>${business.name}</td>
        <td style="color: ${business.email !== 'N/A' && business.email !== 'Not Found' ? '#10b981' : 'inherit'}">${business.email}</td>
        <td>${business.phone}</td>
        <td>${business.website}</td>
      `;
      resultsTable.appendChild(row);
    });
  }

  function setUIStatus(active, lang = currentLang) {
    statusBadge.innerText = active ? i18n('status_active', lang) : i18n('status_idle', lang);
    statusBadge.className = active ? 'status-badge active' : 'status-badge';
    startBtn.disabled = active;
    stopBtn.disabled = !active;
  }

  function downloadCsv(data) {
    const headers = ['Name', 'Category', 'Rating', 'Reviews', 'Address', 'Phone', 'Website', 'Email', 'Google Maps URL'];
    const rows = data.map(b => [
      `"${b.name}"`,
      `"${b.category}"`,
      b.rating,
      b.reviews,
      `"${b.address}"`,
      `"${b.phone}"`,
      `"${b.website}"`,
      `"${b.email}"`,
      `"${b.url}"`
    ]);
    const csvContent = '\uFEFF' + [headers.join(','), ...rows.map(r => r.join(','))].join('\n');
    const filename = `gmaps_leads_${new Date().toISOString().split('T')[0]}.csv`;
    // [Fix] chrome.downloads.download → ext-preload.js DOWNLOADS BRIDGE → xpider-download-file IPC
    const blob = new Blob([csvContent], { type: 'text/csv' });
    const reader = new FileReader();
    reader.onloadend = () => {
      chrome.downloads.download({ url: reader.result, filename, saveAs: true });
    };
    reader.readAsDataURL(blob);
  }

  function downloadJson(data) {
    const jsonContent = JSON.stringify(data, null, 2);
    const filename = `gmaps_leads_${new Date().toISOString().split('T')[0]}.json`;
    // [Fix] chrome.downloads.download → ext-preload.js DOWNLOADS BRIDGE → xpider-download-file IPC
    const blob = new Blob([jsonContent], { type: 'application/json' });
    const reader = new FileReader();
    reader.onloadend = () => {
      chrome.downloads.download({ url: reader.result, filename, saveAs: true });
    };
    reader.readAsDataURL(blob);
  }
});
