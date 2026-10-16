/* Tab Out — saved.js
   "Saved for later" storage in chrome.storage.local. */

'use strict';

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
