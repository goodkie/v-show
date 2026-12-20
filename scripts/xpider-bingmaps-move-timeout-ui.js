/**
 * XPIDER Bing Maps Business Finder — Manual Map Move Timeout Control (RC51 · MV3 CSP-Safe)
 *
 * Non-destructively injected into staged Bing Maps Business Finder sidepanel.html.
 * Lets the operator manually configure MAP_MOVE_TIMEOUT (3s–300s) via:
 *   1. Slider (5s–120s)
 *   2. Exact manual seconds number input (3s–300s)
 *   3. 1-click presets (7s / 15s / 30s / 60s / 120s)
 * Persists automatically to chrome.storage.local (`xpider_bing_map_move_timeout_sec`)
 * and pushes live updates (`setCruiserMoveTimeout`) to the active Bing Maps tab so
 * adjustments take effect immediately even while AutoCruiser Pro is running.
 */
(function () {
  'use strict';
  if (typeof globalThis === 'undefined') return;
  if (globalThis.__XPIDER_BING_MOVE_TIMEOUT_UI__) return;

  const STORAGE_KEY = 'xpider_bing_map_move_timeout_sec';
  const MIN_SEC = 3;
  const MAX_SEC = 300;
  const SLIDER_MIN_SEC = 5;
  const SLIDER_MAX_SEC = 120;
  const DEFAULT_SEC = 15;

  let currentSec = DEFAULT_SEC;

  function clampTimeoutSec(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return DEFAULT_SEC;
    return Math.max(MIN_SEC, Math.min(MAX_SEC, Math.round(n)));
  }

  function getSec() {
    if (typeof document !== 'undefined') {
      const numInput = document.getElementById('cruiserMoveTimeoutInput');
      if (numInput && numInput.value !== '') {
        const parsed = Number(numInput.value);
        if (Number.isFinite(parsed) && parsed > 0) {
          currentSec = clampTimeoutSec(parsed);
        }
      } else {
        const slider = document.getElementById('cruiserMoveTimeout');
        if (slider && slider.value !== '') {
          const parsed = Number(slider.value);
          if (Number.isFinite(parsed) && parsed > 0) {
            currentSec = clampTimeoutSec(parsed);
          }
        }
      }
    }
    return currentSec;
  }

  function getMs() {
    return getSec() * 1000;
  }

  function persistTimeoutSec(sec) {
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.set === 'function') {
        chrome.storage.local.set({ [STORAGE_KEY]: sec }, () => {
          void (chrome.runtime && chrome.runtime.lastError);
        });
      }
    } catch (_) {}
  }

  function pushLiveUpdateToActiveTab(sec) {
    const payload = {
      action: 'setCruiserMoveTimeout',
      moveTimeoutSec: sec,
      moveTimeoutMs: sec * 1000
    };
    try {
      if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.query === 'function') {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
          if (chrome.runtime && chrome.runtime.lastError) return;
          const tabId = tabs && tabs[0] && tabs[0].id;
          if (typeof tabId !== 'number') return;
          try {
            chrome.tabs.sendMessage(tabId, payload, () => {
              void (chrome.runtime && chrome.runtime.lastError);
            });
          } catch (_) {}
        });
      }
    } catch (_) {}
    try {
      if (typeof window !== 'undefined' && typeof window.postMessage === 'function') {
        window.postMessage({
          type: 'XPIDER_INVOKE',
          channel: 'xpider-ext-tabs-send-message',
          args: { message: payload },
          id: 'cruiser_move_timeout_' + Date.now()
        }, '*');
      }
    } catch (_) {}
  }

  let savedFeedbackTimer = null;
  function flashSavedStatus(sec) {
    if (typeof document === 'undefined') return;
    const statusEl = document.getElementById('cruiserMoveTimeoutSaved');
    if (!statusEl) return;
    statusEl.textContent = `✓ ${sec}s 적용됨 (자동 저장)`;
    statusEl.style.opacity = '1';
    if (savedFeedbackTimer) clearTimeout(savedFeedbackTimer);
    savedFeedbackTimer = setTimeout(() => {
      if (statusEl) statusEl.style.opacity = '0.72';
    }, 1800);
  }

  function syncDom(sec, opts) {
    const options = opts || {};
    currentSec = clampTimeoutSec(sec);
    if (typeof document !== 'undefined') {
      const badge = document.getElementById('cruiserMoveTimeoutVal');
      const slider = document.getElementById('cruiserMoveTimeout');
      const numInput = document.getElementById('cruiserMoveTimeoutInput');
      if (badge) {
        badge.textContent = `${currentSec}s`;
      }
      if (slider && options.skipSlider !== true) {
        const clampedSlider = Math.max(SLIDER_MIN_SEC, Math.min(SLIDER_MAX_SEC, currentSec));
        slider.value = String(clampedSlider);
      }
      if (numInput && options.skipInput !== true) {
        numInput.value = String(currentSec);
      }
      const presetBtns = document.querySelectorAll('.xpider-move-timeout-preset');
      presetBtns.forEach((btn) => {
        const val = parseInt(btn.getAttribute('data-timeout-sec') || '', 10);
        const isActive = val === currentSec;
        btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
        btn.style.background = isActive ? 'rgba(56, 189, 248, 0.25)' : 'rgba(15, 23, 42, 0.72)';
        btn.style.borderColor = isActive ? 'rgba(56, 189, 248, 0.85)' : 'rgba(148, 163, 184, 0.30)';
        btn.style.color = isActive ? '#e0f2fe' : '#cbd5e1';
        btn.style.fontWeight = isActive ? '700' : '600';
      });
    }
    if (options.persist !== false) {
      persistTimeoutSec(currentSec);
      pushLiveUpdateToActiveTab(currentSec);
      flashSavedStatus(currentSec);
    }
    return currentSec;
  }

  function wireControls() {
    if (typeof document === 'undefined') return;
    const slider = document.getElementById('cruiserMoveTimeout');
    const numInput = document.getElementById('cruiserMoveTimeoutInput');
    const presetBtns = document.querySelectorAll('.xpider-move-timeout-preset');

    // Also wire Empty-Sector Skip cleanly via JS (CSP-safe mirror)
    const skipSlider = document.getElementById('cruiserSkipK');
    const skipBadge = document.getElementById('cruiserSkipKVal');
    if (skipSlider && skipBadge && !skipSlider.dataset.xpiderWired) {
      skipSlider.dataset.xpiderWired = '1';
      skipSlider.addEventListener('input', () => {
        skipBadge.textContent = String(skipSlider.value);
      });
    }

    if (slider && !slider.dataset.xpiderWired) {
      slider.dataset.xpiderWired = '1';
      slider.addEventListener('input', () => {
        syncDom(slider.value, { skipSlider: true, persist: true });
      });
    }

    if (numInput && !numInput.dataset.xpiderWired) {
      numInput.dataset.xpiderWired = '1';
      numInput.addEventListener('input', () => {
        const raw = Number(numInput.value);
        if (!Number.isFinite(raw) || raw < MIN_SEC) return;
        syncDom(raw, { skipInput: true, persist: true });
      });
      numInput.addEventListener('change', () => {
        syncDom(numInput.value, { persist: true });
      });
      numInput.addEventListener('blur', () => {
        syncDom(numInput.value, { persist: true });
      });
    }

    presetBtns.forEach((btn) => {
      if (btn.dataset.xpiderWired) return;
      btn.dataset.xpiderWired = '1';
      btn.addEventListener('click', () => {
        const val = parseInt(btn.getAttribute('data-timeout-sec') || '', 10);
        if (Number.isFinite(val)) {
          syncDom(val, { persist: true });
        }
      });
    });

    // Render initial value first, then hydrate saved value from chrome.storage.local
    syncDom(currentSec, { persist: false });
    try {
      if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.get === 'function') {
        chrome.storage.local.get([STORAGE_KEY], (res) => {
          if (chrome.runtime && chrome.runtime.lastError) return;
          if (res && res[STORAGE_KEY] !== undefined && res[STORAGE_KEY] !== null) {
            syncDom(res[STORAGE_KEY], { persist: false });
          }
        });
      }
    } catch (_) {}
  }

  globalThis.getXpiderBingMapMoveTimeoutSec = getSec;
  globalThis.getXpiderBingMapMoveTimeoutMs = getMs;
  globalThis.__XPIDER_BING_MOVE_TIMEOUT_UI__ = Object.freeze({
    STORAGE_KEY,
    MIN_SEC,
    MAX_SEC,
    SLIDER_MIN_SEC,
    SLIDER_MAX_SEC,
    DEFAULT_SEC,
    clampTimeoutSec,
    getSec,
    getMs,
    setSec: (sec, opts) => syncDom(sec, opts),
    wireControls
  });

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', wireControls);
    } else {
      wireControls();
    }
  }
})();
