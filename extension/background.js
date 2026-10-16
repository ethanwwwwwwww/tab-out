/**
 * background.js — Tab Out's service worker
 *
 * 1. Keeps the toolbar badge showing the current open tab count.
 * 2. Opens the search palette from any tab (keyboard command "open-search").
 * 3. Auto-sleeps idle tabs (settings.autoSleepHours, checked by an alarm).
 * 4. Optionally switches to an already-open tab instead of opening a
 *    duplicate (settings.duplicateOpen === 'switch').
 *
 * Since we no longer have a server, we query chrome.tabs directly.
 * The badge counts real web tabs (skipping chrome:// and extension pages).
 *
 * Color coding gives a quick at-a-glance health signal:
 *   Green  (#3d7a4a) → 1–10 tabs  (focused, manageable)
 *   Amber  (#b8892e) → 11–20 tabs (getting busy)
 *   Red    (#b35a5a) → 21+ tabs   (time to cull!)
 */

importScripts('js/defaults.js');

const DASHBOARD_URL = chrome.runtime.getURL('index.html');

async function getSettings() {
  try {
    const { settings } = await chrome.storage.local.get('settings');
    return mergeSettings(settings);
  } catch {
    return mergeSettings(null);
  }
}

// ─── Badge updater ────────────────────────────────────────────────────────────

/**
 * updateBadge()
 *
 * Counts open real-web tabs and updates the extension's toolbar badge.
 * "Real" tabs = not chrome://, not extension pages, not about:blank.
 */
async function updateBadge() {
  try {
    const tabs = await chrome.tabs.query({});

    // Only count actual web pages — skip browser internals and extension pages
    const count = tabs.filter(t => {
      const url = t.url || '';
      return (
        !url.startsWith('chrome://') &&
        !url.startsWith('chrome-extension://') &&
        !url.startsWith('about:') &&
        !url.startsWith('edge://') &&
        !url.startsWith('brave://')
      );
    }).length;

    // Don't show "0" — an empty badge is cleaner
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });

    if (count === 0) return;

    // Pick badge color based on workload level
    let color;
    if (count <= 10) {
      color = '#3d7a4a'; // Green — you're in control
    } else if (count <= 20) {
      color = '#b8892e'; // Amber — things are piling up
    } else {
      color = '#b35a5a'; // Red — time to focus and close some tabs
    }

    await chrome.action.setBadgeBackgroundColor({ color });

  } catch {
    // If something goes wrong, clear the badge rather than show stale data
    chrome.action.setBadgeText({ text: '' });
  }
}

// ─── Event listeners ──────────────────────────────────────────────────────────

// Update badge when the extension is first installed
chrome.runtime.onInstalled.addListener(() => {
  updateBadge();
});

// Update badge when Chrome starts up
chrome.runtime.onStartup.addListener(() => {
  updateBadge();
});

// Update badge whenever a tab is opened
chrome.tabs.onCreated.addListener(() => {
  updateBadge();
});

// Update badge whenever a tab is closed
chrome.tabs.onRemoved.addListener(() => {
  updateBadge();
});

// Update badge when a tab's URL changes (e.g. navigating to/from chrome://)
chrome.tabs.onUpdated.addListener(() => {
  updateBadge();
});

// ─── Search from any tab ──────────────────────────────────────────────────────

/**
 * openSearchPalette()
 *
 * Shows Tab Out in the current window with the search palette open:
 * reuses a Tab Out tab if this window has one, otherwise opens a new one.
 */
async function openSearchPalette() {
  const [current] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const windowId = current?.windowId;
  const dashboards = (await chrome.tabs.query(windowId ? { windowId } : {}))
    .filter(t => (t.url || '').startsWith(DASHBOARD_URL));
  const target = dashboards.find(t => t.active) || dashboards[0];

  if (!target) {
    await chrome.tabs.create({ url: `${DASHBOARD_URL}#search`, ...(windowId ? { windowId } : {}) });
    return;
  }
  await chrome.tabs.update(target.id, { active: true });
  await chrome.windows.update(target.windowId, { focused: true });
  chrome.runtime.sendMessage({ type: 'open-palette', tabId: target.id }).catch(() => {});
}

chrome.commands.onCommand.addListener(command => {
  if (command === 'open-search') openSearchPalette();
});

// ─── Auto-sleep idle tabs ─────────────────────────────────────────────────────

const AUTO_SLEEP_ALARM = 'auto-sleep';

/**
 * sleepIdleTabs()
 *
 * Discards tabs not viewed for settings.autoSleepHours. Skips each window's
 * visible tab, pinned tabs, tabs playing audio and Tab Out itself.
 */
async function sleepIdleTabs() {
  const { autoSleepHours } = await getSettings();
  if (!autoSleepHours) return 0;

  const cutoff = Date.now() - autoSleepHours * 60 * 60 * 1000;
  const tabs = await chrome.tabs.query({ active: false, discarded: false, pinned: false, audible: false });
  let slept = 0;
  for (const tab of tabs) {
    if (!/^https?:/.test(tab.url || '') || !tab.lastAccessed || tab.lastAccessed > cutoff) continue;
    try {
      await chrome.tabs.discard(tab.id);
      slept++;
    } catch {}
  }
  return slept;
}

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === AUTO_SLEEP_ALARM) sleepIdleTabs();
});

// Alarms survive worker restarts; create once (every 15 minutes)
chrome.alarms.get(AUTO_SLEEP_ALARM).then(existing => {
  if (!existing) chrome.alarms.create(AUTO_SLEEP_ALARM, { periodInMinutes: 15 });
});

// ─── Switch to an already-open tab instead of duplicating it ──────────────────

// Tabs opened in the last few seconds, so only fresh tabs are affected --
// never a tab the user navigated themselves.
const recentlyCreatedTabs = new Map();
const FRESH_TAB_MS = 15000;
// Session restore at startup reopens lots of tabs at once; leave those alone
let ignoreDuplicatesUntil = 0;

chrome.runtime.onStartup.addListener(() => {
  ignoreDuplicatesUntil = Date.now() + 60000;
});

chrome.tabs.onCreated.addListener(tab => {
  if (Date.now() < ignoreDuplicatesUntil) return;
  recentlyCreatedTabs.set(tab.id, Date.now());
});

chrome.tabs.onRemoved.addListener(tabId => recentlyCreatedTabs.delete(tabId));

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (!changeInfo.url || !/^https?:/.test(changeInfo.url)) return;
  const createdAt = recentlyCreatedTabs.get(tabId);
  if (!createdAt) return;
  recentlyCreatedTabs.delete(tabId);
  if (Date.now() - createdAt > FRESH_TAB_MS) return;

  const { duplicateOpen } = await getSettings();
  if (duplicateOpen !== 'switch') return;

  const twin = (await chrome.tabs.query({})).find(t => t.id !== tabId && t.url === changeInfo.url);
  if (!twin) return;

  try {
    await chrome.tabs.update(twin.id, { active: true });
    await chrome.windows.update(twin.windowId, { focused: true });
    await chrome.tabs.remove(tabId);
  } catch {}
});

// ─── Initial run ─────────────────────────────────────────────────────────────

// Run once immediately when the service worker first loads
updateBadge();
