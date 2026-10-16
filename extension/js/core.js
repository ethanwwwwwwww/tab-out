/* Tab Out — core.js
   Shared state, extension-context guards and chrome.storage helpers.

   The dashboard is split into classic scripts that share one global
   scope, loaded in order by index.html:
   core → tabs → topics → saved → ui → titles → render → overlays → events.
   Only events.js runs code at load time (listeners + startup).
   Saved tabs, parked groups and settings live in chrome.storage.local. */

'use strict';

/* ----------------------------------------------------------------
   SETTINGS — defaults in js/defaults.js, stored under "settings"
   ---------------------------------------------------------------- */

let settings = mergeSettings(null);

async function loadSettings() {
  settings = mergeSettings(await getLocalStorageValue('settings', null));
  applyTheme();
  return settings;
}

async function saveSettings(patch) {
  settings = mergeSettings({ ...settings, ...patch });
  applyTheme();
  return setLocalStorageValues({ settings });
}

/**
 * applyTheme()
 *
 * "system" follows the OS; light/dark pin it. The choice is mirrored into
 * localStorage so js/theme-boot.js can apply it before first paint.
 */
function applyTheme() {
  const root = document.documentElement;
  if (settings.theme === 'light' || settings.theme === 'dark') root.dataset.theme = settings.theme;
  else delete root.dataset.theme;
  try { localStorage.setItem('tabout-theme', settings.theme); } catch {}
}

/* ----------------------------------------------------------------
   SHARED STATE

   This page IS the extension's new tab page, so it calls chrome.tabs
   and chrome.storage directly. Everything stays on this machine.
   ---------------------------------------------------------------- */

// All open tabs — populated by fetchOpenTabs()
let openTabs = [];
let renderTimer = null;
let renderInFlight = null;
let rerenderQueued = false;
let contextReloadScheduled = false;
let lastRenderCompletedAt = 0;
let appShellRevealed = false;
let tabSearchQuery = '';
let tabSearchIndex = 0;
let paletteResults = [];
let undoClosedTabs = null;
let toastTimer = null;
let masonryObserver = null;
let groupingMode = 'domain';     // 'domain' | 'topic'
let topicCache = null;           // { topics: [name], assignments: { url: name }, createdAt }
let topicStatus = '';            // progress text while Gemini Nano is working
let topicJobRunning = false;

const DAY_MS = 24 * 60 * 60 * 1000;

const DASHBOARD_BOOT_GRACE_MS = 800;
const FOREGROUND_REFRESH_COOLDOWN_MS = 1500;
const dashboardBootedAt = Date.now();

function isTabOutPageUrl(url = '') {
  const dashboardUrl = chrome.runtime.getURL('index.html');
  return url === dashboardUrl || url === 'chrome://newtab/';
}

function isInDashboardBootGracePeriod() {
  return (Date.now() - dashboardBootedAt) < DASHBOARD_BOOT_GRACE_MS;
}

function shouldRefreshAfterForegroundResume() {
  if (document.hidden) return false;
  if (isInDashboardBootGracePeriod()) return false;
  return (Date.now() - lastRenderCompletedAt) > FOREGROUND_REFRESH_COOLDOWN_MS;
}

function shouldRenderForTabUpdate(changeInfo = {}, tab = null) {
  if (isTabOutPageUrl(changeInfo.url || tab?.url || '')) return false;

  return (
    typeof changeInfo.url === 'string' ||
    typeof changeInfo.title === 'string' ||
    typeof changeInfo.favIconUrl === 'string' ||
    typeof changeInfo.discarded === 'boolean' ||
    changeInfo.status === 'complete'
  );
}

function revealAppShell() {
  if (appShellRevealed) return;
  appShellRevealed = true;
  document.body.classList.remove('app-loading');
}

async function loadOptionalLocalConfig() {
  const configUrl = chrome.runtime.getURL('config.local.js');

  try {
    const response = await fetch(configUrl, { cache: 'no-store' });
    if (!response.ok) {
      if (response.status !== 404) {
        console.warn(`[tab-out] Optional config.local.js returned ${response.status}. Using defaults.`);
      }
      return false;
    }

    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = configUrl;
      script.onload = () => {
        script.remove();
        resolve();
      };
      script.onerror = () => {
        script.remove();
        reject(new Error('Failed to load optional config.local.js'));
      };
      document.head.appendChild(script);
    });

    return true;
  } catch (err) {
    if (handleExtensionContextError(err, 'Loading optional config.local.js')) return false;
    if (/Failed to fetch/i.test(err?.message || String(err || ''))) return false;
    console.warn('[tab-out] Optional config.local.js could not be loaded. Using defaults.', err);
    return false;
  }
}

function isExtensionContextInvalidated(err) {
  return /Extension context invalidated/i.test(err?.message || String(err || ''));
}

function handleExtensionContextError(err, source = 'extension API call') {
  if (!isExtensionContextInvalidated(err)) return false;
  if (contextReloadScheduled) return true;

  contextReloadScheduled = true;
  console.info(`[tab-out] ${source} hit an invalidated extension context. Refreshing...`);

  setTimeout(() => {
    try {
      window.location.reload();
    } catch {
      // Ignore reload failures; the page is already in a torn-down state.
    }
  }, 50);

  return true;
}

function hasLiveExtensionContext() {
  if (contextReloadScheduled) return false;

  try {
    void chrome.runtime.id;
    return true;
  } catch (err) {
    handleExtensionContextError(err, 'Context check');
    return false;
  }
}

async function getLocalStorageValue(key, fallbackValue) {
  if (!hasLiveExtensionContext()) return fallbackValue;

  try {
    const result = await chrome.storage.local.get(key);
    return result?.[key] ?? fallbackValue;
  } catch (err) {
    if (handleExtensionContextError(err, `Reading chrome.storage.local.${key}`)) {
      return fallbackValue;
    }
    throw err;
  }
}

async function setLocalStorageValues(values) {
  if (!hasLiveExtensionContext()) return false;

  try {
    await chrome.storage.local.set(values);
    return true;
  } catch (err) {
    if (handleExtensionContextError(err, 'Writing chrome.storage.local')) {
      return false;
    }
    throw err;
  }
}
