/* ================================================================
   Tab Out — Dashboard App (Pure Extension Edition)

   This file is the brain of the dashboard. Now that the dashboard
   IS the extension page (not inside an iframe), it can call
   chrome.tabs and chrome.storage directly — no postMessage bridge needed.

   What this file does:
   1. Reads open browser tabs directly via chrome.tabs.query()
   2. Groups tabs by domain with a landing pages category
   3. Renders domain cards, banners, and stats
   4. Handles all user actions (close tabs, save for later, focus tab)
   5. Stores "Saved for Later" tabs in chrome.storage.local (no server)
   ================================================================ */

'use strict';


/* ----------------------------------------------------------------
   CHROME TABS — Direct API Access

   Since this page IS the extension's new tab page, it has full
   access to chrome.tabs and chrome.storage. No middleman needed.
   ---------------------------------------------------------------- */

// All open tabs — populated by fetchOpenTabs()
let openTabs = [];
let renderTimer = null;
let renderInFlight = null;
let rerenderQueued = false;
let contextReloadScheduled = false;
let lastRenderCompletedAt = 0;
let appShellRevealed = false;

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

/**
 * fetchOpenTabs()
 *
 * Reads all currently open browser tabs directly from Chrome.
 * Sets the extensionId flag so we can identify Tab Out's own pages.
 */
async function fetchOpenTabs() {
  try {
    const extensionId = chrome.runtime.id;
    // The new URL for this page is now index.html (not newtab.html)
    const newtabUrl = `chrome-extension://${extensionId}/index.html`;

    const tabs = await chrome.tabs.query({});
    openTabs = tabs.map(t => ({
      id:         t.id,
      url:        t.url,
      title:      t.title,
      windowId:   t.windowId,
      active:     t.active,
      favIconUrl: t.favIconUrl || '',
      // Flag Tab Out's own pages so we can detect duplicate new tabs
      isTabOut:   t.url === newtabUrl || t.url === 'chrome://newtab/',
    }));
  } catch (err) {
    if (handleExtensionContextError(err, 'Fetching open tabs')) return;
    // chrome.tabs API unavailable (shouldn't happen in an extension page)
    openTabs = [];
  }
}

/**
 * closeTabsByIds(tabIds)
 *
 * Closes the exact tab ids provided. After closing, re-fetches the tab list
 * so the UI can stay in sync.
 */
async function closeTabsByIds(tabIds) {
  const toClose = [...new Set((tabIds || []).filter(id => Number.isInteger(id)))];
  if (toClose.length === 0) return;
  await chrome.tabs.remove(toClose);
  await fetchOpenTabs();
}

/**
 * splitSortableHostname(hostname)
 *
 * Splits a hostname into its registrable/base domain and any remaining
 * subdomain prefix so we can sort starting from the second-level domain.
 * e.g. mail.google.com -> { baseDomain: 'google.com', subdomain: 'mail' }
 */
function splitSortableHostname(hostname) {
  if (!hostname) return { baseDomain: '', subdomain: '' };

  const h = hostname.replace(/\.$/, '').replace(/^www\./i, '').toLowerCase();
  const parts = h.split('.').filter(Boolean);

  if (parts.length === 0) return { baseDomain: '', subdomain: '' };
  if (parts.length === 1) return { baseDomain: parts[0], subdomain: '' };
  const compoundSuffixes = new Set([
    'ac.uk',
    'co.jp',
    'co.kr',
    'co.nz',
    'co.uk',
    'com.au',
    'com.br',
    'com.cn',
    'com.mx',
    'com.sg',
    'com.tr',
    'com.tw',
    'gov.uk',
    'net.au',
    'org.au',
    'org.uk',
  ]);
  const suffix = parts.slice(-2).join('.').toLowerCase();
  const baseDomainPartCount = parts.length >= 3 && compoundSuffixes.has(suffix) ? 3 : 2;

  return {
    baseDomain: parts.slice(-baseDomainPartCount).join('.'),
    subdomain: parts.slice(0, -baseDomainPartCount).join('.'),
  };
}

/**
 * getSortableTabUrlKey(url)
 *
 * Creates a lexicographically sortable URL key that starts at the
 * second-level domain and ignores the http(s) scheme and leading www.
 */
function getSortableTabUrlKey(url) {
  if (!url) return '';

  try {
    const parsed = new URL(url);

    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      const { baseDomain, subdomain } = splitSortableHostname(parsed.hostname);
      const hostKey = subdomain ? `${baseDomain}/${subdomain}` : baseDomain;
      const portKey = parsed.port ? `:${parsed.port}` : '';
      return `${hostKey}${portKey}${parsed.pathname}${parsed.search}${parsed.hash}`;
    }

    if (parsed.protocol === 'file:') {
      return `file://${parsed.pathname}`;
    }

    return `${parsed.protocol}//${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`.toLowerCase();
  } catch {
    return url.toLowerCase();
  }
}

/**
 * shouldSortTabLast(url)
 *
 * Keeps empty tabs and browser/internal pages at the end of the merged
 * sort order. Includes blank tabs, Chrome pages, and Tab Out itself.
 */
function shouldSortTabLast(url) {
  if (!url) return true;

  const normalizedUrl = String(url).trim().toLowerCase();
  if (!normalizedUrl || normalizedUrl === 'about:blank') return true;
  if (isTabOutPageUrl(url)) return true;

  try {
    const parsed = new URL(url);
    if (['about:', 'chrome:', 'chrome-search:', 'chrome-untrusted:', 'edge:', 'brave:'].includes(parsed.protocol)) {
      return true;
    }
  } catch {
    // Fall through to prefix checks below for malformed or special URLs.
  }

  if (
    normalizedUrl.startsWith('view-source:') ||
    normalizedUrl.startsWith('devtools:') ||
    normalizedUrl.startsWith('chrome://') ||
    normalizedUrl.startsWith('edge://') ||
    normalizedUrl.startsWith('brave://')
  ) {
    return true;
  }

  return false;
}

/**
 * mergeAndSortTabsToCurrentWindow()
 *
 * Moves all open tabs from other windows into the current window,
 * then sorts every tab by a normalized URL key that starts from the
 * second-level domain and ignores https://www. style prefixes.
 * Returns the number of tabs that were moved from other windows.
 */
async function mergeAndSortTabsToCurrentWindow() {
  const currentWindow = await chrome.windows.getCurrent();
  const currentWindowId = currentWindow.id;

  // 1. Move all foreign tabs into the current window
  const allTabs = await chrome.tabs.query({});
  let movedCount = 0;
  for (const tab of allTabs) {
    if (tab.windowId !== currentWindowId) {
      try {
        await chrome.tabs.move(tab.id, { windowId: currentWindowId, index: -1 });
        movedCount++;
      } catch (err) {
        console.warn('[tab-out] Could not move tab:', tab.url, err);
      }
    }
  }

  // 2. Sort all tabs in the current window by normalized URL
  const currentTabs = await chrome.tabs.query({ windowId: currentWindowId });
  const tabsWithKey = currentTabs.map(tab => ({
    tab,
    key: getSortableTabUrlKey(tab.url),
    sortLast: shouldSortTabLast(tab.url),
  }));

  tabsWithKey.sort((a, b) => {
    if (a.sortLast !== b.sortLast) return a.sortLast ? 1 : -1;
    if (a.key !== b.key) return a.key.localeCompare(b.key);
    // Fallback: stable-ish sort by original ID so duplicates stay in order
    return a.tab.id - b.tab.id;
  });

  // 3. Reorder tabs from back to front so indices don't shift under us
  for (let i = tabsWithKey.length - 1; i >= 0; i--) {
    try {
      await chrome.tabs.move(tabsWithKey[i].tab.id, { index: i });
    } catch (err) {
      console.warn('[tab-out] Could not reorder tab:', tabsWithKey[i].tab.url, err);
    }
  }

  await fetchOpenTabs();
  return movedCount;
}

/**
 * moveTabsToNewWindow(tabIds)
 *
 * Opens a new window containing exactly the given tabs, sorted by the
 * same normalized URL key used by "Merge & sort". Returns the number
 * of tabs that ended up in the new window.
 */
async function moveTabsToNewWindow(tabIds) {
  const ids = [...new Set((tabIds || []).filter(id => Number.isInteger(id)))];
  if (ids.length === 0) return 0;

  const liveTabs = (await chrome.tabs.query({})).filter(t => ids.includes(t.id));
  if (liveTabs.length === 0) return 0;

  liveTabs.sort((a, b) => {
    const aKey = getSortableTabUrlKey(a.url);
    const bKey = getSortableTabUrlKey(b.url);
    if (aKey !== bKey) return aKey.localeCompare(bKey);
    return a.id - b.id;
  });

  // Create the window with the first tab so no stray blank tab is left behind
  const [firstTab, ...restTabs] = liveTabs;
  const newWindow = await chrome.windows.create({ tabId: firstTab.id, focused: true });

  let movedCount = 1;
  for (const tab of restTabs) {
    try {
      await chrome.tabs.move(tab.id, { windowId: newWindow.id, index: -1 });
      movedCount++;
    } catch (err) {
      console.warn('[tab-out] Could not move tab to new window:', tab.url, err);
    }
  }

  await chrome.tabs.update(firstTab.id, { active: true });
  await fetchOpenTabs();
  return movedCount;
}

/**
 * focusTab(url)
 *
 * Switches Chrome to the tab with the given URL (exact match first,
 * then hostname fallback). Also brings the window to the front.
 */
async function focusTab(url, tabId = null) {
  const allTabs = await chrome.tabs.query({});
  const currentWindow = await chrome.windows.getCurrent();

  if (Number.isInteger(tabId)) {
    const exactMatch = allTabs.find(t => t.id === tabId);
    if (exactMatch) {
      await chrome.tabs.update(exactMatch.id, { active: true });
      await chrome.windows.update(exactMatch.windowId, { focused: true });
      return;
    }
  }

  if (!url) return;

  // Try exact URL match first
  let matches = allTabs.filter(t => t.url === url);

  // Fall back to hostname match
  if (matches.length === 0) {
    try {
      const targetHost = new URL(url).hostname;
      matches = allTabs.filter(t => {
        try { return new URL(t.url).hostname === targetHost; }
        catch { return false; }
      });
    } catch {}
  }

  if (matches.length === 0) return;

  // Prefer a match in a different window so it actually switches windows
  const match = matches.find(t => t.windowId !== currentWindow.id) || matches[0];
  await chrome.tabs.update(match.id, { active: true });
  await chrome.windows.update(match.windowId, { focused: true });
}

/**
 * closeDuplicateTabs(urls, keepOne)
 *
 * Closes duplicate tabs for the given list of URLs.
 * keepOne=true → keep one copy of each, close the rest.
 * keepOne=false → close all copies.
 */
async function closeDuplicateTabs(urls, keepOne = true) {
  const allTabs = await chrome.tabs.query({});
  const toClose = [];

  for (const url of urls) {
    const matching = allTabs.filter(t => t.url === url);
    if (keepOne) {
      const keep = matching.find(t => t.active) || matching[0];
      for (const tab of matching) {
        if (tab.id !== keep.id) toClose.push(tab.id);
      }
    } else {
      for (const tab of matching) toClose.push(tab.id);
    }
  }

  if (toClose.length > 0) await chrome.tabs.remove(toClose);
  await fetchOpenTabs();
}

/**
 * closeTabOutDupes()
 *
 * Closes all duplicate Tab Out new-tab pages except the current one.
 */
async function closeTabOutDupes() {
  const extensionId = chrome.runtime.id;
  const newtabUrl = `chrome-extension://${extensionId}/index.html`;

  const allTabs = await chrome.tabs.query({});
  const currentWindow = await chrome.windows.getCurrent();
  const tabOutTabs = allTabs.filter(t =>
    t.url === newtabUrl || t.url === 'chrome://newtab/'
  );

  if (tabOutTabs.length <= 1) return;

  // Keep the active Tab Out tab in the CURRENT window — that's the one the
  // user is looking at right now. Falls back to any active one, then the first.
  const keep =
    tabOutTabs.find(t => t.active && t.windowId === currentWindow.id) ||
    tabOutTabs.find(t => t.active) ||
    tabOutTabs[0];
  const toClose = tabOutTabs.filter(t => t.id !== keep.id).map(t => t.id);
  if (toClose.length > 0) await chrome.tabs.remove(toClose);
  await fetchOpenTabs();
}


/* ----------------------------------------------------------------
   SAVED FOR LATER — chrome.storage.local

   Replaces the old server-side SQLite + REST API with Chrome's
   built-in key-value storage. Data persists across browser sessions
   and doesn't require a running server.

   Data shape stored under the "deferred" key:
   [
     {
       id: "1712345678901",          // timestamp-based unique ID
       url: "https://example.com",
       title: "Example Page",
       savedAt: "2026-04-04T10:00:00.000Z",  // ISO date string
       completed: false,             // true = checked off (archived)
       dismissed: false              // true = dismissed without reading
     },
     ...
   ]
   ---------------------------------------------------------------- */

/**
 * saveTabForLater(tab)
 *
 * Saves a single tab to the "Saved for Later" list in chrome.storage.local.
 * @param {{ url: string, title: string }} tab
 */
async function saveTabForLater(tab) {
  const deferred = await getLocalStorageValue('deferred', []);
  deferred.push({
    id:         globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    url:        tab.url,
    title:      tab.title,
    favIconUrl: tab.favIconUrl || '',
    savedAt:    new Date().toISOString(),
    completed:  false,
    dismissed:  false,
  });
  return setLocalStorageValues({ deferred });
}

/**
 * getSavedTabs()
 *
 * Returns all saved tabs from chrome.storage.local.
 * Filters out dismissed items (those are gone for good).
 * Splits into active (not completed) and archived (completed).
 */
async function getSavedTabs() {
  const deferred = await getLocalStorageValue('deferred', []);
  const visible = deferred.filter(t => !t.dismissed);
  return {
    active:   visible.filter(t => !t.completed).sort((a, b) => (b.savedAt || '').localeCompare(a.savedAt || '')),
    archived: visible.filter(t => t.completed).sort((a, b) => (b.completedAt || b.savedAt || '').localeCompare(a.completedAt || a.savedAt || '')),
  };
}

/**
 * checkOffSavedTab(id)
 *
 * Marks a saved tab as completed (checked off). It moves to the archive.
 */
async function checkOffSavedTab(id) {
  const deferred = await getLocalStorageValue('deferred', []);
  const tab = deferred.find(t => t.id === id);
  if (tab) {
    tab.completed = true;
    tab.completedAt = new Date().toISOString();
    return setLocalStorageValues({ deferred });
  }
  return false;
}

/**
 * getFaviconUrl(url, favIconUrl)
 *
 * Returns a Chrome-safe favicon URL for a given page when possible.
 * For normal web pages we use Chrome's internal favicon endpoint so
 * the new tab page does not fetch cross-origin icons directly.
 */
function getFaviconUrl(url, favIconUrl = '') {
  if (favIconUrl && /^(data:|blob:|chrome-extension:)/.test(favIconUrl)) return favIconUrl;

  try {
    const parsed = new URL(url);
    if (/^https?:$/.test(parsed.protocol)) {
      const faviconUrl = new URL(chrome.runtime.getURL('/_favicon/'));
      faviconUrl.searchParams.set('pageUrl', parsed.toString());
      faviconUrl.searchParams.set('size', '16');
      return faviconUrl.toString();
    }
  } catch {
    // Ignore malformed or non-standard URLs and fall back below.
  }

  return '';
}

/**
 * dismissSavedTab(id)
 *
 * Marks a saved tab as dismissed (removed from all lists).
 */
async function dismissSavedTab(id) {
  const deferred = await getLocalStorageValue('deferred', []);
  const tab = deferred.find(t => t.id === id);
  if (tab) {
    tab.dismissed = true;
    return setLocalStorageValues({ deferred });
  }
  return false;
}


/* ----------------------------------------------------------------
   UI HELPERS
   ---------------------------------------------------------------- */

/**
 * playCloseSound()
 *
 * Plays a clean "swoosh" sound when tabs are closed.
 * Built entirely with the Web Audio API — no sound files needed.
 * A filtered noise sweep that descends in pitch, like air moving.
 */
function playCloseSound() {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const t = ctx.currentTime;

    // Swoosh: shaped white noise through a sweeping bandpass filter
    const duration = 0.25;
    const buffer = ctx.createBuffer(1, ctx.sampleRate * duration, ctx.sampleRate);
    const data = buffer.getChannelData(0);

    // Generate noise with a natural envelope (quick attack, smooth decay)
    for (let i = 0; i < data.length; i++) {
      const pos = i / data.length;
      // Envelope: ramps up fast in first 10%, then fades out smoothly
      const env = pos < 0.1 ? pos / 0.1 : Math.pow(1 - (pos - 0.1) / 0.9, 1.5);
      data[i] = (Math.random() * 2 - 1) * env;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;

    // Bandpass filter sweeps from high to low — creates the "swoosh" character
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.0;
    filter.frequency.setValueAtTime(4000, t);
    filter.frequency.exponentialRampToValueAtTime(400, t + duration);

    // Volume
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.15, t);
    gain.gain.exponentialRampToValueAtTime(0.001, t + duration);

    source.connect(filter).connect(gain).connect(ctx.destination);
    source.start(t);

    setTimeout(() => ctx.close(), 500);
  } catch {
    // Audio not supported — fail silently
  }
}

function burstConfetti(originEl) {
  const rect = originEl?.getBoundingClientRect?.() || null;
  const originX = rect ? rect.left + rect.width / 2 : window.innerWidth / 2;
  const originY = rect ? rect.top + Math.min(rect.height / 2, 24) : window.innerHeight / 2;
  const colors = ['#d97757', '#5a7a62', '#b8892e', '#5a6b7a', '#b35a5a'];

  for (let i = 0; i < 18; i++) {
    const piece = document.createElement('span');
    piece.className = 'confetti-piece';
    piece.style.left = `${originX}px`;
    piece.style.top = `${originY}px`;
    piece.style.background = colors[i % colors.length];
    piece.style.setProperty('--confetti-x', `${(Math.random() - 0.5) * 180}px`);
    piece.style.setProperty('--confetti-y', `${-40 - Math.random() * 90}px`);
    piece.style.setProperty('--confetti-rotate', `${Math.random() * 540 - 270}deg`);
    piece.style.animationDelay = `${Math.random() * 30}ms`;
    document.body.appendChild(piece);
    setTimeout(() => piece.remove(), 900);
  }
}

function celebrateClose(originEl) {
  playCloseSound();
  burstConfetti(originEl);
}

/**
 * showToast(message)
 *
 * Brief pop-up notification at the bottom of the screen.
 */
function showToast(message) {
  const toast = document.getElementById('toast');
  document.getElementById('toastText').textContent = message;
  toast.classList.add('visible');
  setTimeout(() => toast.classList.remove('visible'), 2500);
}

function escapeHtml(value = '') {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getUrlParts(url) {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

function getDomainInfo(url) {
  if (!url) return { hostname: '', displayDomain: '', label: 'Unknown' };
  if (url.startsWith('file://')) {
    return { hostname: 'local-files', displayDomain: 'local files', label: 'Local Files' };
  }

  const parsed = getUrlParts(url);
  const hostname = parsed?.hostname || '';
  return {
    hostname,
    displayDomain: hostname.replace(/^www\./, ''),
    label: friendlyDomain(hostname),
  };
}

function renderFavicon(url, favIconUrl, label) {
  const faviconUrl = getFaviconUrl(url, favIconUrl);
  const fallbackLabel = (label || getDomainInfo(url).label || '?').trim();
  const initial = escapeHtml((fallbackLabel[0] || '?').toUpperCase());

  if (faviconUrl) {
    return `
      <span class="chip-favicon-shell" aria-hidden="true">
        <img class="chip-favicon" data-favicon-img src="${escapeHtml(faviconUrl)}" alt="" loading="lazy">
        <span class="chip-favicon chip-favicon-fallback is-hidden" data-favicon-fallback>${initial}</span>
      </span>
    `;
  }

  return `<span class="chip-favicon-shell" aria-hidden="true"><span class="chip-favicon chip-favicon-fallback">${initial}</span></span>`;
}

/**
 * timeAgo(dateStr)
 *
 * Converts an ISO date string into a human-friendly relative time.
 * "2026-04-04T10:00:00Z" → "2 hrs ago" or "yesterday"
 */
function timeAgo(dateStr) {
  if (!dateStr) return '';
  const then = new Date(dateStr);
  const now  = new Date();
  const diffMins  = Math.floor((now - then) / 60000);
  const diffHours = Math.floor((now - then) / 3600000);
  const diffDays  = Math.floor((now - then) / 86400000);

  if (diffMins < 1)   return 'just now';
  if (diffMins < 60)  return diffMins + ' min ago';
  if (diffHours < 24) return diffHours + ' hr' + (diffHours !== 1 ? 's' : '') + ' ago';
  if (diffDays === 1) return 'yesterday';
  return diffDays + ' days ago';
}

function scheduleRender(immediate = false) {
  if (!hasLiveExtensionContext()) return;

  if (renderTimer) {
    clearTimeout(renderTimer);
    renderTimer = null;
  }

  if (immediate) {
    void renderDashboard();
    return;
  }

  renderTimer = setTimeout(() => {
    renderTimer = null;
    void renderDashboard();
  }, 120);
}

/**
 * getGreeting() — "Good morning / afternoon / evening"
 */
function getGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/**
 * getDateDisplay() — "Friday, April 4, 2026"
 */
function getDateDisplay() {
  return new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    year:    'numeric',
    month:   'long',
    day:     'numeric',
  });
}


/* ----------------------------------------------------------------
   DOMAIN & TITLE CLEANUP HELPERS
   ---------------------------------------------------------------- */

// Map of known hostnames → friendly display names.
const FRIENDLY_DOMAINS = {
  'github.com':           'GitHub',
  'www.github.com':       'GitHub',
  'gist.github.com':      'GitHub Gist',
  'youtube.com':          'YouTube',
  'www.youtube.com':      'YouTube',
  'music.youtube.com':    'YouTube Music',
  'x.com':                'X',
  'www.x.com':            'X',
  'twitter.com':          'X',
  'www.twitter.com':      'X',
  'reddit.com':           'Reddit',
  'www.reddit.com':       'Reddit',
  'old.reddit.com':       'Reddit',
  'substack.com':         'Substack',
  'www.substack.com':     'Substack',
  'medium.com':           'Medium',
  'www.medium.com':       'Medium',
  'linkedin.com':         'LinkedIn',
  'www.linkedin.com':     'LinkedIn',
  'stackoverflow.com':    'Stack Overflow',
  'www.stackoverflow.com':'Stack Overflow',
  'news.ycombinator.com': 'Hacker News',
  'google.com':           'Google',
  'www.google.com':       'Google',
  'mail.google.com':      'Gmail',
  'docs.google.com':      'Google Docs',
  'drive.google.com':     'Google Drive',
  'calendar.google.com':  'Google Calendar',
  'meet.google.com':      'Google Meet',
  'gemini.google.com':    'Gemini',
  'chatgpt.com':          'ChatGPT',
  'www.chatgpt.com':      'ChatGPT',
  'chat.openai.com':      'ChatGPT',
  'claude.ai':            'Claude',
  'www.claude.ai':        'Claude',
  'code.claude.com':      'Claude Code',
  'notion.so':            'Notion',
  'www.notion.so':        'Notion',
  'figma.com':            'Figma',
  'www.figma.com':        'Figma',
  'slack.com':            'Slack',
  'app.slack.com':        'Slack',
  'discord.com':          'Discord',
  'www.discord.com':      'Discord',
  'wikipedia.org':        'Wikipedia',
  'en.wikipedia.org':     'Wikipedia',
  'amazon.com':           'Amazon',
  'www.amazon.com':       'Amazon',
  'netflix.com':          'Netflix',
  'www.netflix.com':      'Netflix',
  'spotify.com':          'Spotify',
  'open.spotify.com':     'Spotify',
  'vercel.com':           'Vercel',
  'www.vercel.com':       'Vercel',
  'npmjs.com':            'npm',
  'www.npmjs.com':        'npm',
  'developer.mozilla.org':'MDN',
  'arxiv.org':            'arXiv',
  'www.arxiv.org':        'arXiv',
  'huggingface.co':       'Hugging Face',
  'www.huggingface.co':   'Hugging Face',
  'producthunt.com':      'Product Hunt',
  'www.producthunt.com':  'Product Hunt',
  'xiaohongshu.com':      'RedNote',
  'www.xiaohongshu.com':  'RedNote',
  'local-files':          'Local Files',
};

function friendlyDomain(hostname) {
  if (!hostname) return '';
  if (FRIENDLY_DOMAINS[hostname]) return FRIENDLY_DOMAINS[hostname];

  if (hostname.endsWith('.substack.com') && hostname !== 'substack.com') {
    return capitalize(hostname.replace('.substack.com', '')) + "'s Substack";
  }
  if (hostname.endsWith('.github.io')) {
    return capitalize(hostname.replace('.github.io', '')) + ' (GitHub Pages)';
  }

  let clean = hostname
    .replace(/^www\./, '')
    .replace(/\.(com|org|net|io|co|ai|dev|app|so|me|xyz|info|us|uk|co\.uk|co\.jp)$/, '');

  return clean.split('.').map(part => capitalize(part)).join(' ');
}

function capitalize(str) {
  if (!str) return '';
  return str.charAt(0).toUpperCase() + str.slice(1);
}

function stripTitleNoise(title) {
  if (!title) return '';
  // Strip leading notification count: "(2) Title"
  title = title.replace(/^\(\d+\+?\)\s*/, '');
  // Strip inline counts like "Inbox (16,359)"
  title = title.replace(/\s*\([\d,]+\+?\)\s*/g, ' ');
  // Strip email addresses (privacy + cleaner display)
  title = title.replace(/\s*[\-\u2010-\u2015]\s*[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g, '');
  title = title.replace(/[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g, '');
  // Clean X/Twitter format
  title = title.replace(/\s+on X:\s*/, ': ');
  title = title.replace(/\s*\/\s*X\s*$/, '');
  return title.trim();
}

function cleanTitle(title, hostname) {
  if (!title || !hostname) return title || '';

  const friendly = friendlyDomain(hostname);
  const domain   = hostname.replace(/^www\./, '');
  const seps     = [' - ', ' | ', ' — ', ' · ', ' – '];

  for (const sep of seps) {
    const idx = title.lastIndexOf(sep);
    if (idx === -1) continue;
    const suffix     = title.slice(idx + sep.length).trim();
    const suffixLow  = suffix.toLowerCase();
    if (
      suffixLow === domain.toLowerCase() ||
      suffixLow === friendly.toLowerCase() ||
      suffixLow === domain.replace(/\.\w+$/, '').toLowerCase() ||
      domain.toLowerCase().includes(suffixLow) ||
      friendly.toLowerCase().includes(suffixLow)
    ) {
      const cleaned = title.slice(0, idx).trim();
      if (cleaned.length >= 5) return cleaned;
    }
  }
  return title;
}

function smartTitle(title, url) {
  if (!url) return title || '';
  let pathname = '', hostname = '';
  try { const u = new URL(url); pathname = u.pathname; hostname = u.hostname; }
  catch { return title || ''; }

  const titleIsUrl = !title || title === url || title.startsWith(hostname) || title.startsWith('http');

  if ((hostname === 'x.com' || hostname === 'twitter.com' || hostname === 'www.x.com') && pathname.includes('/status/')) {
    const username = pathname.split('/')[1];
    if (username) return titleIsUrl ? `Post by @${username}` : title;
  }

  if (hostname === 'github.com' || hostname === 'www.github.com') {
    const parts = pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      const [owner, repo, ...rest] = parts;
      if (rest[0] === 'issues' && rest[1]) return `${owner}/${repo} Issue #${rest[1]}`;
      if (rest[0] === 'pull'   && rest[1]) return `${owner}/${repo} PR #${rest[1]}`;
      if (rest[0] === 'blob' || rest[0] === 'tree') return `${owner}/${repo} — ${rest.slice(2).join('/')}`;
      if (titleIsUrl) return `${owner}/${repo}`;
    }
  }

  if ((hostname === 'www.youtube.com' || hostname === 'youtube.com') && pathname === '/watch') {
    if (titleIsUrl) return 'YouTube Video';
  }

  if ((hostname === 'www.reddit.com' || hostname === 'reddit.com' || hostname === 'old.reddit.com') && pathname.includes('/comments/')) {
    const parts  = pathname.split('/').filter(Boolean);
    const subIdx = parts.indexOf('r');
    if (subIdx !== -1 && parts[subIdx + 1]) {
      if (titleIsUrl) return `r/${parts[subIdx + 1]} post`;
    }
  }

  return title || url;
}


/* ----------------------------------------------------------------
   SVG ICON STRINGS
   ---------------------------------------------------------------- */
const ICONS = {
  tabs:    `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M3 8.25V18a2.25 2.25 0 0 0 2.25 2.25h13.5A2.25 2.25 0 0 0 21 18V8.25m-18 0V6a2.25 2.25 0 0 1 2.25-2.25h13.5A2.25 2.25 0 0 1 21 6v2.25m-18 0h18" /></svg>`,
  close:   `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>`,
  archive: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M20.25 7.5l-.625 10.632a2.25 2.25 0 0 1-2.247 2.118H6.622a2.25 2.25 0 0 1-2.247-2.118L3.75 7.5m6 4.125l2.25 2.25m0 0l2.25 2.25M12 13.875l2.25-2.25M12 13.875l-2.25 2.25M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125Z" /></svg>`,
  newWindow: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M13.5 6H5.25A2.25 2.25 0 0 0 3 8.25v10.5A2.25 2.25 0 0 0 5.25 21h10.5A2.25 2.25 0 0 0 18 18.75V10.5m-10.5 6L21 3m0 0h-5.25M21 3v5.25" /></svg>`,
  focus:   `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="m4.5 19.5 15-15m0 0H8.25m11.25 0v11.25" /></svg>`,
};


/* ----------------------------------------------------------------
   IN-MEMORY STORE FOR OPEN-TAB GROUPS
   ---------------------------------------------------------------- */
let domainGroups = [];


/* ----------------------------------------------------------------
   HELPER: filter out browser-internal pages
   ---------------------------------------------------------------- */

/**
 * getRealTabs()
 *
 * Returns tabs that are real web pages — no chrome://, extension
 * pages, about:blank, etc.
 */
function getRealTabs() {
  return openTabs.filter(t => {
    const url = t.url || '';
    return (
      !url.startsWith('chrome://') &&
      !url.startsWith('chrome-extension://') &&
      !url.startsWith('about:') &&
      !url.startsWith('edge://') &&
      !url.startsWith('brave://')
    );
  });
}

/**
 * checkTabOutDupes()
 *
 * Counts how many Tab Out pages are open. If more than 1,
 * shows a banner offering to close the extras.
 */
function checkTabOutDupes() {
  const tabOutTabs = openTabs.filter(t => t.isTabOut);
  const banner  = document.getElementById('tabOutDupeBanner');
  const countEl = document.getElementById('tabOutDupeCount');
  if (!banner) return;

  if (tabOutTabs.length > 1) {
    if (countEl) countEl.textContent = tabOutTabs.length;
    banner.style.display = 'flex';
    document.body.classList.add('has-tabout-dupes');
    document.body.classList.remove('no-tabout-dupes');
  } else {
    banner.style.display = 'none';
    document.body.classList.add('no-tabout-dupes');
    document.body.classList.remove('has-tabout-dupes');
  }
}


/* ----------------------------------------------------------------
   OVERFLOW CHIPS ("+N more" expand button in domain cards)
   ---------------------------------------------------------------- */

function buildOverflowChips(hiddenTabs, urlCounts = {}) {
  const hiddenChips = hiddenTabs.map(tab => {
    const label    = cleanTitle(smartTitle(stripTitleNoise(tab.title || ''), tab.url), '');
    const count    = urlCounts[tab.url] || 1;
    const dupeTag  = count > 1 ? ` <span class="chip-dupe-badge">(${count}x)</span>` : '';
    const chipClass = count > 1 ? ' chip-has-dupes' : '';
    const safeUrl   = escapeHtml(tab.url || '');
    const safeTitle = escapeHtml(label);
    const safeTabId = Number.isInteger(tab.id) ? String(tab.id) : '';
    return `<div class="page-chip clickable${chipClass}" tabindex="0" role="button" data-action="focus-tab" data-tab-id="${safeTabId}" data-tab-url="${safeUrl}" title="${safeTitle}" aria-label="Switch to ${safeTitle}">
      ${renderFavicon(tab.url, tab.favIconUrl, label)}
      <span class="chip-text">${safeTitle}</span>${dupeTag}
      <div class="chip-actions">
        <button class="chip-action chip-save" data-action="defer-single-tab" data-tab-id="${safeTabId}" data-tab-url="${safeUrl}" data-tab-title="${safeTitle}" title="Save for later">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z" /></svg>
        </button>
        <button class="chip-action chip-close" data-action="close-single-tab" data-tab-id="${safeTabId}" data-tab-url="${safeUrl}" title="Close this tab">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
        </button>
      </div>
    </div>`;
  }).join('');

  return `
    <div class="page-chips-overflow" style="display:none">${hiddenChips}</div>
    <div class="page-chip page-chip-overflow clickable" data-action="expand-chips">
      <span class="chip-text">+${hiddenTabs.length} more</span>
    </div>`;
}


/* ----------------------------------------------------------------
   DOMAIN CARD RENDERER
   ---------------------------------------------------------------- */

/**
 * renderDomainCard(group, groupIndex)
 *
 * Builds the HTML for one domain group card.
 * group = { domain: string, tabs: [{ url, title, id, windowId, active }] }
 */
function renderDomainCard(group) {
  const tabs      = group.tabs || [];
  const tabCount  = tabs.length;
  const isLanding = group.domain === '__landing-pages__';
  const stableId  = 'domain-' + group.domain.replace(/[^a-z0-9]/g, '-');
  const groupLabel = isLanding ? 'Homepages' : (group.label || friendlyDomain(group.domain));
  const safeGroupLabel = escapeHtml(groupLabel);

  // Count duplicates (exact URL match)
  const urlCounts = {};
  for (const tab of tabs) urlCounts[tab.url] = (urlCounts[tab.url] || 0) + 1;
  const dupeUrls   = Object.entries(urlCounts).filter(([, c]) => c > 1);
  const hasDupes   = dupeUrls.length > 0;
  const totalExtras = dupeUrls.reduce((s, [, c]) => s + c - 1, 0);

  const dupeBadge = hasDupes
    ? `<span class="open-tabs-badge open-tabs-badge-dupe">
        ${totalExtras} duplicate${totalExtras !== 1 ? 's' : ''}
      </span>`
    : '';

  // Deduplicate for display: show each URL once, with (Nx) badge if duped
  const seen = new Set();
  const uniqueTabs = [];
  for (const tab of tabs) {
    if (!seen.has(tab.url)) { seen.add(tab.url); uniqueTabs.push(tab); }
  }

  const visibleTabs = uniqueTabs.slice(0, 8);
  const extraCount  = uniqueTabs.length - visibleTabs.length;

  const pageChips = visibleTabs.map(tab => {
    let label = cleanTitle(smartTitle(stripTitleNoise(tab.title || ''), tab.url), group.domain);
    // For localhost tabs, prepend port number so you can tell projects apart
    try {
      const parsed = new URL(tab.url);
      if (parsed.hostname === 'localhost' && parsed.port) label = `${parsed.port} ${label}`;
    } catch {}
    const count    = urlCounts[tab.url];
    const dupeTag  = count > 1 ? ` <span class="chip-dupe-badge">(${count}x)</span>` : '';
    const chipClass = count > 1 ? ' chip-has-dupes' : '';
    const safeUrl   = escapeHtml(tab.url || '');
    const safeTitle = escapeHtml(label);
    const safeTabId = Number.isInteger(tab.id) ? String(tab.id) : '';
    return `<div class="page-chip clickable${chipClass}" tabindex="0" role="button" data-action="focus-tab" data-tab-id="${safeTabId}" data-tab-url="${safeUrl}" title="${safeTitle}" aria-label="Switch to ${safeTitle}">
      ${renderFavicon(tab.url, tab.favIconUrl, label)}
      <span class="chip-text">${safeTitle}</span>${dupeTag}
      <div class="chip-actions">
        <button class="chip-action chip-save" data-action="defer-single-tab" data-tab-id="${safeTabId}" data-tab-url="${safeUrl}" data-tab-title="${safeTitle}" title="Save for later">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z" /></svg>
        </button>
        <button class="chip-action chip-close" data-action="close-single-tab" data-tab-id="${safeTabId}" data-tab-url="${safeUrl}" title="Close this tab">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
        </button>
      </div>
    </div>`;
  }).join('') + (extraCount > 0 ? buildOverflowChips(uniqueTabs.slice(8), urlCounts) : '');

  let actionsHtml = '';

  if (hasDupes) {
    const dupeUrlsEncoded = dupeUrls.map(([url]) => encodeURIComponent(url)).join(',');
    actionsHtml += `
      <button class="action-btn" data-action="dedup-keep-one" data-dupe-urls="${dupeUrlsEncoded}">
        Close ${totalExtras} duplicate${totalExtras !== 1 ? 's' : ''}
      </button>`;
  }

  const closeGroupButton = `
    <button
      class="mission-top-close"
      data-action="close-domain-tabs"
      data-domain-id="${stableId}"
      title="Close all ${tabCount} tab${tabCount !== 1 ? 's' : ''}"
      aria-label="Close all ${tabCount} tab${tabCount !== 1 ? 's' : ''} in ${safeGroupLabel}"
    >
      ${ICONS.close}
    </button>`;

  const newWindowButton = `
    <button
      class="mission-top-close mission-top-window"
      data-action="move-domain-to-window"
      data-domain-id="${stableId}"
      title="Move ${tabCount} tab${tabCount !== 1 ? 's' : ''} to a new window"
      aria-label="Move ${tabCount} tab${tabCount !== 1 ? 's' : ''} in ${safeGroupLabel} to a new window"
    >
      ${ICONS.newWindow}
    </button>`;

  return `
    <div class="mission-card domain-card ${hasDupes ? 'has-amber-bar' : 'has-neutral-bar'}" data-domain-id="${stableId}">
      <div class="status-bar"></div>
      <div class="mission-content">
        <div class="mission-top">
          <div class="mission-top-main">
            <div class="mission-top-line">
              <span class="mission-name">${safeGroupLabel}</span>
              <div class="mission-top-badges">
                ${dupeBadge}
              </div>
            </div>
          </div>
          <div class="mission-top-buttons">
            ${newWindowButton}
            ${closeGroupButton}
          </div>
        </div>
        <div class="mission-pages">${pageChips}</div>
        ${actionsHtml ? `<div class="actions">${actionsHtml}</div>` : ''}
      </div>
      <div class="mission-meta">
        <div class="mission-page-count">${tabCount}</div>
        <div class="mission-page-label">tabs</div>
      </div>
    </div>`;
}


/* ----------------------------------------------------------------
   SAVED FOR LATER — Render Checklist Column
   ---------------------------------------------------------------- */

/**
 * renderDeferredColumn()
 *
 * Reads saved tabs from chrome.storage.local and renders the right-side
 * "Saved for Later" checklist column. Shows active items as a checklist
 * and completed items in a collapsible archive.
 */
async function renderDeferredColumn() {
  const column         = document.getElementById('deferredColumn');
  const list           = document.getElementById('deferredList');
  const empty          = document.getElementById('deferredEmpty');
  const countEl        = document.getElementById('deferredCount');
  const archiveEl      = document.getElementById('deferredArchive');
  const archiveCountEl = document.getElementById('archiveCount');
  const archiveList    = document.getElementById('archiveList');

  if (!column) return;

  try {
    const { active, archived } = await getSavedTabs();

    // Hide the entire column if there's nothing to show
    if (active.length === 0 && archived.length === 0) {
      column.style.display = 'none';
      return;
    }

    column.style.display = 'block';

    // Render active checklist items
    if (active.length > 0) {
      countEl.textContent = `${active.length} item${active.length !== 1 ? 's' : ''}`;
      list.innerHTML = active.map(item => renderDeferredItem(item)).join('');
      list.style.display = 'block';
      empty.style.display = 'none';
    } else {
      list.style.display = 'none';
      countEl.textContent = '';
      empty.style.display = 'block';
    }

    // Render archive section
    if (archived.length > 0) {
      archiveCountEl.textContent = `(${archived.length})`;
      archiveList.innerHTML = archived.map(item => renderArchiveItem(item)).join('');
      archiveEl.style.display = 'block';
    } else {
      archiveEl.style.display = 'none';
    }

  } catch (err) {
    if (handleExtensionContextError(err, 'Rendering saved tabs')) return;
    console.warn('[tab-out] Could not load saved tabs:', err);
    column.style.display = 'none';
  }
}

/**
 * renderDeferredItem(item)
 *
 * Builds HTML for one active checklist item: checkbox, title link,
 * domain, time ago, dismiss button.
 */
function renderDeferredItem(item) {
  const { displayDomain } = getDomainInfo(item.url);
  const ago = timeAgo(item.savedAt);
  const title = escapeHtml(item.title || item.url);
  const href = escapeHtml(item.url || '#');
  const safeDomain = escapeHtml(displayDomain || 'saved link');

  return `
    <div class="deferred-item" data-deferred-id="${item.id}">
      <input type="checkbox" class="deferred-checkbox" data-action="check-deferred" data-deferred-id="${item.id}">
      <div class="deferred-info">
        <a href="${href}" target="_blank" rel="noopener" class="deferred-title" title="${title}">
          ${renderFavicon(item.url, item.favIconUrl, item.title || displayDomain)}${title}
        </a>
        <div class="deferred-meta">
          <span>${safeDomain}</span>
          <span>${escapeHtml(ago)}</span>
        </div>
      </div>
      <button class="deferred-dismiss" data-action="dismiss-deferred" data-deferred-id="${item.id}" title="Dismiss">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
      </button>
    </div>`;
}

/**
 * renderArchiveItem(item)
 *
 * Builds HTML for one completed/archived item (simpler: just title + date).
 */
function renderArchiveItem(item) {
  const ago = item.completedAt ? timeAgo(item.completedAt) : timeAgo(item.savedAt);
  const title = escapeHtml(item.title || item.url);
  const href = escapeHtml(item.url || '#');
  return `
    <div class="archive-item">
      <a href="${href}" target="_blank" rel="noopener" class="archive-item-title" title="${title}">
        ${title}
      </a>
      <span class="archive-item-date">${escapeHtml(ago)}</span>
    </div>`;
}


/* ----------------------------------------------------------------
   MAIN DASHBOARD RENDERER
   ---------------------------------------------------------------- */

/**
 * renderStaticDashboard()
 *
 * The main render function:
 * 1. Paints greeting + date
 * 2. Fetches open tabs via chrome.tabs.query()
 * 3. Groups tabs by domain (with landing pages pulled out to their own group)
 * 4. Renders domain cards
 * 5. Updates footer stats
 * 6. Renders the "Saved for Later" checklist
 */
async function renderStaticDashboard() {
  // --- Header ---
  const greetingEl = document.getElementById('greeting');
  const dateEl     = document.getElementById('dateDisplay');
  if (greetingEl) greetingEl.textContent = getGreeting();
  if (dateEl)     dateEl.textContent     = getDateDisplay();

  // --- Fetch tabs ---
  await fetchOpenTabs();
  const realTabs = getRealTabs();

  // --- Group tabs by domain ---
  // Landing pages (Gmail inbox, Twitter home, etc.) get their own special group
  // so they can be closed together without affecting content tabs on the same domain.
  const LANDING_PAGE_PATTERNS = [
    { hostname: 'mail.google.com', test: (p, h) =>
        !h.includes('#inbox/') && !h.includes('#sent/') && !h.includes('#search/') },
    { hostname: 'x.com',               pathExact: ['/home'] },
    { hostname: 'www.linkedin.com',    pathExact: ['/'] },
    { hostname: 'github.com',          pathExact: ['/'] },
    { hostname: 'www.youtube.com',     pathExact: ['/'] },
    // Merge personal patterns from config.local.js (if it exists)
    ...(typeof LOCAL_LANDING_PAGE_PATTERNS !== 'undefined' ? LOCAL_LANDING_PAGE_PATTERNS : []),
  ];

  function isLandingPage(url) {
    try {
      const parsed = new URL(url);
      return LANDING_PAGE_PATTERNS.some(p => {
        // Support both exact hostname and suffix matching (for wildcard subdomains)
        const hostnameMatch = p.hostname
          ? parsed.hostname === p.hostname
          : p.hostnameEndsWith
            ? parsed.hostname.endsWith(p.hostnameEndsWith)
            : false;
        if (!hostnameMatch) return false;
        if (p.test)       return p.test(parsed.pathname, url);
        if (p.pathPrefix) return parsed.pathname.startsWith(p.pathPrefix);
        if (p.pathExact)  return p.pathExact.includes(parsed.pathname);
        return parsed.pathname === '/';
      });
    } catch { return false; }
  }

  domainGroups = [];
  const groupMap    = {};
  const landingTabs = [];

  // Custom group rules from config.local.js (if any)
  const customGroups = typeof LOCAL_CUSTOM_GROUPS !== 'undefined' ? LOCAL_CUSTOM_GROUPS : [];

  // Check if a URL matches a custom group rule; returns the rule or null
  function matchCustomGroup(url) {
    try {
      const parsed = new URL(url);
      return customGroups.find(r => {
        const hostMatch = r.hostname
          ? parsed.hostname === r.hostname
          : r.hostnameEndsWith
            ? parsed.hostname.endsWith(r.hostnameEndsWith)
            : false;
        if (!hostMatch) return false;
        if (r.pathPrefix) return parsed.pathname.startsWith(r.pathPrefix);
        return true; // hostname matched, no path filter
      }) || null;
    } catch { return null; }
  }

  for (const tab of realTabs) {
    try {
      if (isLandingPage(tab.url)) {
        landingTabs.push(tab);
        continue;
      }

      // Check custom group rules first (e.g. merge subdomains, split by path)
      const customRule = matchCustomGroup(tab.url);
      if (customRule) {
        const key = customRule.groupKey;
        if (!groupMap[key]) groupMap[key] = { domain: key, label: customRule.groupLabel, tabs: [] };
        groupMap[key].tabs.push(tab);
        continue;
      }

      let hostname;
      if (tab.url && tab.url.startsWith('file://')) {
        hostname = 'local-files';
      } else {
        hostname = new URL(tab.url).hostname;
      }
      if (!hostname) continue;

      if (!groupMap[hostname]) groupMap[hostname] = { domain: hostname, tabs: [] };
      groupMap[hostname].tabs.push(tab);
    } catch {
      // Skip malformed URLs
    }
  }

  if (landingTabs.length > 0) {
    groupMap['__landing-pages__'] = { domain: '__landing-pages__', tabs: landingTabs };
  }

  // Sort: landing pages first, then domains from landing page sites, then by tab count
  // Collect exact hostnames and suffix patterns for priority sorting
  const landingHostnames = new Set(LANDING_PAGE_PATTERNS.map(p => p.hostname).filter(Boolean));
  const landingSuffixes = LANDING_PAGE_PATTERNS.map(p => p.hostnameEndsWith).filter(Boolean);
  function isLandingDomain(domain) {
    if (landingHostnames.has(domain)) return true;
    return landingSuffixes.some(s => domain.endsWith(s));
  }
  domainGroups = Object.values(groupMap).sort((a, b) => {
    const aIsLanding = a.domain === '__landing-pages__';
    const bIsLanding = b.domain === '__landing-pages__';
    if (aIsLanding !== bIsLanding) return aIsLanding ? -1 : 1;

    const aIsPriority = isLandingDomain(a.domain);
    const bIsPriority = isLandingDomain(b.domain);
    if (aIsPriority !== bIsPriority) return aIsPriority ? -1 : 1;

    return b.tabs.length - a.tabs.length;
  });

  // --- Render domain cards ---
  const openTabsSection      = document.getElementById('openTabsSection');
  const openTabsMissionsEl   = document.getElementById('openTabsMissions');
  const openTabsSectionCount = document.getElementById('openTabsSectionCount');
  const openTabsSectionTitle = document.getElementById('openTabsSectionTitle');

  if (domainGroups.length > 0 && openTabsSection) {
    if (openTabsSectionTitle) openTabsSectionTitle.textContent = 'Open tabs';
    openTabsSectionCount.innerHTML = `
      <span>${domainGroups.length} domain${domainGroups.length !== 1 ? 's' : ''}</span>
      <span aria-hidden="true">&middot;</span>
      <button class="header-btn section-action-btn" data-action="merge-all-windows" title="Merge all tabs into this window and group by domain">
        <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
          <path stroke-linecap="round" stroke-linejoin="round" d="M16.5 8.25V6a2.25 2.25 0 0 0-2.25-2.25H6A2.25 2.25 0 0 0 3.75 6v8.25a2.25 2.25 0 0 0 2.25 2.25h2.25m8.25-8.25V6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v8.25a2.25 2.25 0 0 1-2.25 2.25h-2.25m-8.25-6h10.5" />
        </svg>
        Merge & sort tabs
      </button>
      <button class="header-btn section-action-btn close-tabs-btn" data-action="close-all-open-tabs" title="Close all ${realTabs.length} tabs">
        ${ICONS.close}
        Close all ${realTabs.length} tabs
      </button>
    `;
    openTabsMissionsEl.innerHTML = domainGroups.map(g => renderDomainCard(g)).join('');
    openTabsSection.style.display = 'block';
  } else if (openTabsSection) {
    if (openTabsSectionTitle) openTabsSectionTitle.textContent = 'Open tabs';
    openTabsSectionCount.textContent = '0 domains';
    openTabsMissionsEl.innerHTML = `
      <div class="missions-empty-state">
        <div class="empty-checkmark">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.5" stroke="currentColor">
            <path stroke-linecap="round" stroke-linejoin="round" d="m4.5 12.75 6 6 9-13.5" />
          </svg>
        </div>
        <div class="empty-title">Inbox zero, but for tabs.</div>
        <div class="empty-subtitle">You're free.</div>
      </div>
    `;
    openTabsSection.style.display = 'block';
  }

  // --- Footer stats ---
  const statTabs = document.getElementById('statTabs');
  if (statTabs) statTabs.textContent = realTabs.length;

  // --- Check for duplicate Tab Out tabs ---
  checkTabOutDupes();

  // --- Render "Saved for Later" column ---
  await renderDeferredColumn();
}

async function renderDashboard() {
  if (!hasLiveExtensionContext()) return null;

  if (renderInFlight) {
    rerenderQueued = true;
    return renderInFlight;
  }

  renderInFlight = (async () => {
    try {
      await renderStaticDashboard();
      lastRenderCompletedAt = Date.now();
    } catch (err) {
      if (handleExtensionContextError(err, 'Rendering dashboard')) return;
      console.error('[tab-out] Dashboard render failed:', err);
    } finally {
      renderInFlight = null;
      if (rerenderQueued) {
        rerenderQueued = false;
        scheduleRender(true);
      }
    }
  })();

  return renderInFlight;
}


/* ----------------------------------------------------------------
   EVENT HANDLERS — using event delegation

   One listener on document handles ALL button clicks.
   Think of it as one security guard watching the whole building
   instead of one per door.
   ---------------------------------------------------------------- */

document.addEventListener('click', async (e) => {
  // Walk up the DOM to find the nearest element with data-action
  const actionEl = e.target.closest('[data-action]');
  if (!actionEl) return;

  const action = actionEl.dataset.action;

  // ---- Merge all tabs into current window and sort by domain ----
  if (action === 'merge-all-windows') {
    const movedCount = await mergeAndSortTabsToCurrentWindow();
    if (movedCount > 0) {
      showToast(`Merged & sorted ${movedCount} tab${movedCount !== 1 ? 's' : ''} by domain`);
    } else {
      showToast('All tabs sorted by domain');
    }
    await renderDashboard();
    return;
  }

  // ---- Close duplicate Tab Out tabs ----
  if (action === 'close-tabout-dupes') {
    await closeTabOutDupes();
    celebrateClose(actionEl);
    const banner = document.getElementById('tabOutDupeBanner');
    if (banner) {
      banner.style.transition = 'opacity 0.4s';
      banner.style.opacity = '0';
      setTimeout(() => { banner.style.display = 'none'; banner.style.opacity = '1'; }, 400);
    }
    showToast('Closed extra Tab Out tabs');
    await renderDashboard();
    return;
  }

  const card = actionEl.closest('.mission-card');

  // ---- Expand overflow chips ("+N more") ----
  if (action === 'expand-chips') {
    const overflowContainer = actionEl.parentElement.querySelector('.page-chips-overflow');
    if (overflowContainer) {
      overflowContainer.style.display = 'contents';
      actionEl.remove();
    }
    return;
  }

  // ---- Focus a specific tab ----
  if (action === 'focus-tab') {
    const tabUrl = actionEl.dataset.tabUrl;
    const tabId = Number(actionEl.dataset.tabId);
    if (tabUrl || Number.isInteger(tabId)) {
      await focusTab(tabUrl, Number.isInteger(tabId) ? tabId : null);
    }
    return;
  }

  // ---- Close a single tab ----
  if (action === 'close-single-tab') {
    e.stopPropagation(); // don't trigger parent chip's focus-tab
    const tabUrl = actionEl.dataset.tabUrl;
    const tabId = Number(actionEl.dataset.tabId);
    if (!tabUrl && !Number.isInteger(tabId)) return;

    // Close the tab in Chrome directly
    const allTabs = await chrome.tabs.query({});
    const match = Number.isInteger(tabId)
      ? allTabs.find(t => t.id === tabId) || allTabs.find(t => t.url === tabUrl)
      : allTabs.find(t => t.url === tabUrl);
    if (match) await chrome.tabs.remove(match.id);
    await fetchOpenTabs();

    celebrateClose(actionEl);
    showToast('Tab closed');
    await renderDashboard();
    return;
  }

  // ---- Save a single tab for later (then close it) ----
  if (action === 'defer-single-tab') {
    e.stopPropagation();
    const tabUrl   = actionEl.dataset.tabUrl;
    const tabTitle = actionEl.dataset.tabTitle || tabUrl;
    const tabId = Number(actionEl.dataset.tabId);
    if (!tabUrl && !Number.isInteger(tabId)) return;

    // Look up the tab so we can grab its native favicon
    const allTabs = await chrome.tabs.query({});
    const match = Number.isInteger(tabId)
      ? allTabs.find(t => t.id === tabId) || allTabs.find(t => t.url === tabUrl)
      : allTabs.find(t => t.url === tabUrl);

    // Save to chrome.storage.local first (so we don't lose it if save fails)
    try {
      const saved = await saveTabForLater({ url: tabUrl, title: tabTitle, favIconUrl: match?.favIconUrl || '' });
      if (!saved) return;
    } catch (err) {
      console.error('[tab-out] Failed to save tab:', err);
      showToast('Failed to save tab');
      return;
    }

    // Close the tab in Chrome
    if (match) await chrome.tabs.remove(match.id);
    await fetchOpenTabs();

    celebrateClose(actionEl);
    showToast('Saved for later');
    await renderDashboard();
    return;
  }

  // ---- Check off a saved tab (moves it to archive) ----
  if (action === 'check-deferred') {
    const id = actionEl.dataset.deferredId;
    if (!id) return;

    const updated = await checkOffSavedTab(id);
    if (!updated) return;

    // Animate: strikethrough first, then slide out
    const item = actionEl.closest('.deferred-item');
    if (item) {
      item.classList.add('checked');
      setTimeout(() => {
        item.classList.add('removing');
        setTimeout(() => {
          scheduleRender(true);
        }, 300);
      }, 800);
    }
    return;
  }

  // ---- Dismiss a saved tab (removes it entirely) ----
  if (action === 'dismiss-deferred') {
    const id = actionEl.dataset.deferredId;
    if (!id) return;

    const dismissed = await dismissSavedTab(id);
    if (!dismissed) return;

    const item = actionEl.closest('.deferred-item');
    if (item) {
      item.classList.add('removing');
      setTimeout(() => {
        scheduleRender(true);
      }, 300);
    }
    return;
  }

  // ---- Close all tabs in a domain group ----
  if (action === 'close-domain-tabs') {
    const domainId = actionEl.dataset.domainId;
    const group    = domainGroups.find(g => {
      return 'domain-' + g.domain.replace(/[^a-z0-9]/g, '-') === domainId;
    });
    if (!group) return;

    await closeTabsByIds(group.tabs.map(t => t.id));
    const groupLabel = group.domain === '__landing-pages__' ? 'Homepages' : (group.label || friendlyDomain(group.domain));
    celebrateClose(card || actionEl);
    showToast(`Closed ${group.tabs.length} tab${group.tabs.length !== 1 ? 's' : ''} from ${groupLabel}`);
    await renderDashboard();
    return;
  }

  // ---- Move all tabs in a domain group to a new window ----
  if (action === 'move-domain-to-window') {
    const domainId = actionEl.dataset.domainId;
    const group    = domainGroups.find(g => {
      return 'domain-' + g.domain.replace(/[^a-z0-9]/g, '-') === domainId;
    });
    if (!group) return;

    const movedCount = await moveTabsToNewWindow(group.tabs.map(t => t.id));
    if (movedCount === 0) return;
    const groupLabel = group.domain === '__landing-pages__' ? 'Homepages' : (group.label || friendlyDomain(group.domain));
    showToast(`Moved ${movedCount} tab${movedCount !== 1 ? 's' : ''} from ${groupLabel} to a new window`);
    await renderDashboard();
    return;
  }

  // ---- Close duplicates, keep one copy ----
  if (action === 'dedup-keep-one') {
    const urlsEncoded = actionEl.dataset.dupeUrls || '';
    const urls = urlsEncoded.split(',').map(u => decodeURIComponent(u)).filter(Boolean);
    if (urls.length === 0) return;

    await closeDuplicateTabs(urls, true);
    celebrateClose(card || actionEl);
    showToast('Closed duplicates, kept one copy each');
    await renderDashboard();
    return;
  }

  // ---- Close ALL open tabs ----
  if (action === 'close-all-open-tabs') {
    await closeTabsByIds(getRealTabs().map(t => t.id));
    celebrateClose(actionEl);
    showToast('All tabs closed. Fresh start.');
    await renderDashboard();
    return;
  }
});

// ---- Archive toggle — expand/collapse the archive section ----
document.addEventListener('click', (e) => {
  const toggle = e.target.closest('#archiveToggle');
  if (!toggle) return;

  toggle.classList.toggle('open');
  const body = document.getElementById('archiveBody');
  if (body) {
    body.style.display = body.style.display === 'none' ? 'block' : 'none';
  }
});

document.addEventListener('keydown', (e) => {
  const actionEl = e.target.closest?.('[data-action="focus-tab"]');
  if (!actionEl) return;
  if (e.key !== 'Enter' && e.key !== ' ') return;

  e.preventDefault();
  actionEl.click();
});

document.addEventListener('error', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.matches('[data-favicon-img]')) return;

  img.classList.add('is-hidden');
  const fallback = img.parentElement?.querySelector('[data-favicon-fallback]');
  if (fallback) fallback.classList.remove('is-hidden');
}, true);

// ---- Archive search — filter archived items as user types ----
document.addEventListener('input', async (e) => {
  if (e.target.id !== 'archiveSearch') return;

  const q = e.target.value.trim().toLowerCase();
  const archiveList = document.getElementById('archiveList');
  if (!archiveList) return;

  try {
    const { archived } = await getSavedTabs();

    if (q.length < 2) {
      // Show all archived items
      archiveList.innerHTML = archived.map(item => renderArchiveItem(item)).join('');
      return;
    }

    // Filter by title or URL containing the query string
    const results = archived.filter(item =>
      (item.title || '').toLowerCase().includes(q) ||
      (item.url  || '').toLowerCase().includes(q)
    );

    archiveList.innerHTML = results.map(item => renderArchiveItem(item)).join('')
      || '<div style="font-size:12px;color:var(--muted);padding:8px 0">No results</div>';
  } catch (err) {
    console.warn('[tab-out] Archive search failed:', err);
  }
});

chrome.tabs.onCreated.addListener((tab) => {
  if (isInDashboardBootGracePeriod() && isTabOutPageUrl(tab?.url || '')) return;
  scheduleRender();
});
chrome.tabs.onRemoved.addListener(() => scheduleRender());
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!shouldRenderForTabUpdate(changeInfo, tab)) return;
  scheduleRender();
});
chrome.tabs.onMoved.addListener(() => scheduleRender());
chrome.tabs.onAttached.addListener(() => scheduleRender());
chrome.tabs.onDetached.addListener(() => scheduleRender());
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local' && changes.deferred) scheduleRender();
});

window.addEventListener('focus', () => {
  if (shouldRefreshAfterForegroundResume()) scheduleRender();
});
document.addEventListener('visibilitychange', () => {
  if (shouldRefreshAfterForegroundResume()) scheduleRender(true);
});


/* ----------------------------------------------------------------
   INITIALIZE
   ---------------------------------------------------------------- */
void (async () => {
  try {
    await loadOptionalLocalConfig();
    await renderDashboard();
  } finally {
    revealAppShell();
  }
})();
