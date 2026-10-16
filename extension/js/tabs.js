/* Tab Out — tabs.js
   Tab operations: fetch, close + undo, merge/sort, move to a window, sleep, park, focus, duplicates. */

'use strict';

/* ----------------------------------------------------------------
   CHROME TABS — reading and changing open tabs
   ---------------------------------------------------------------- */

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
      discarded:  !!t.discarded,
      pinned:     !!t.pinned,
      groupId:    Number.isInteger(t.groupId) ? t.groupId : -1,
      lastAccessed: Number.isFinite(t.lastAccessed) ? t.lastAccessed : null,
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
  if (toClose.length === 0) return [];
  const snapshot = (await chrome.tabs.query({}))
    .filter(t => toClose.includes(t.id))
    .map(t => ({ url: t.url, windowId: t.windowId, index: t.index, pinned: t.pinned }));
  await chrome.tabs.remove(toClose);
  await fetchOpenTabs();
  return snapshot;
}

/**
 * undoLastClose()
 *
 * Reopens the tabs from the most recent close action. Prefers
 * chrome.sessions.restore (keeps history + scroll position), and falls
 * back to plain chrome.tabs.create for anything the session list misses.
 * Returns the number of tabs restored.
 */
async function undoLastClose() {
  const closed = undoClosedTabs;
  undoClosedTabs = null;
  if (!closed || closed.length === 0) return 0;

  const remaining = closed.slice();
  let restored = 0;

  try {
    const sessions = await chrome.sessions.getRecentlyClosed({
      maxResults: chrome.sessions.MAX_SESSION_RESULTS,
    });
    for (const session of sessions) {
      if (remaining.length === 0) break;
      const sessionTabs = session.tab ? [session.tab] : (session.window?.tabs || []);
      if (sessionTabs.length === 0) continue;

      // Only restore entries made up entirely of tabs we closed
      const pool = remaining.slice();
      const allOurs = sessionTabs.every(st => {
        const i = pool.findIndex(r => r.url === st.url);
        if (i === -1) return false;
        pool.splice(i, 1);
        return true;
      });
      if (!allOurs) continue;

      await chrome.sessions.restore(session.tab ? session.tab.sessionId : session.window.sessionId);
      remaining.splice(0, remaining.length, ...pool);
      restored += sessionTabs.length;
    }
  } catch (err) {
    console.warn('[tab-out] Session restore failed, falling back:', err);
  }

  if (remaining.length > 0) {
    const liveWindowIds = new Set((await chrome.windows.getAll()).map(w => w.id));
    remaining.sort((a, b) => a.index - b.index);
    for (const tab of remaining) {
      const sameWindow = liveWindowIds.has(tab.windowId);
      try {
        await chrome.tabs.create({
          url: tab.url,
          active: false,
          pinned: !!tab.pinned,
          ...(sameWindow ? { windowId: tab.windowId, index: tab.index } : {}),
        });
        restored++;
      } catch (err) {
        console.warn('[tab-out] Could not reopen tab:', tab.url, err);
      }
    }
  }

  // sessions.restore activates the restored tab -- bring the dashboard back
  try {
    const self = await chrome.tabs.getCurrent();
    if (self) {
      await chrome.tabs.update(self.id, { active: true });
      await chrome.windows.update(self.windowId, { focused: true });
    }
  } catch {}

  await fetchOpenTabs();
  return restored;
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
 * sleepTabs(tabIds)
 *
 * Discards the given tabs so Chrome frees their memory. They stay in the
 * tab strip and reload when clicked. Active tabs can't be discarded.
 * Returns the number of tabs put to sleep.
 */
async function sleepTabs(tabIds) {
  const ids = new Set(tabIds);
  const tabs = (await chrome.tabs.query({})).filter(t => ids.has(t.id) && !t.active && !t.discarded);
  let slept = 0;
  for (const tab of tabs) {
    try {
      await chrome.tabs.discard(tab.id);
      slept++;
    } catch (err) {
      console.warn('[tab-out] Could not discard tab:', tab.url, err);
    }
  }
  await fetchOpenTabs();
  return slept;
}

/**
 * groupToMarkdown(group)
 *
 * One "- [title](url)" line per unique URL in the group.
 */
function groupToMarkdown(group) {
  const seen = new Set();
  const lines = [];
  for (const tab of group.tabs) {
    if (!tab.url || seen.has(tab.url)) continue;
    seen.add(tab.url);
    const title = (stripTitleNoise(tab.title || '') || tab.url).replace(/([\[\]])/g, '\\$1');
    lines.push(`- [${title}](${tab.url})`);
  }
  return lines.join('\n');
}

/**
 * parkGroup(group, label)
 *
 * Saves every tab in a group as one "parked" entry, then closes them.
 * A parked group can be reopened later as its own window.
 */
async function parkGroup(group, label) {
  const parked = await getLocalStorageValue('parked', []);
  const seen = new Set();
  const tabs = [];
  for (const tab of group.tabs) {
    if (!tab.url || seen.has(tab.url)) continue;
    seen.add(tab.url);
    tabs.push({ url: tab.url, title: tab.title || tab.url, favIconUrl: tab.favIconUrl || '' });
  }
  if (tabs.length === 0) return 0;

  parked.unshift({
    id:      globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    label,
    savedAt: new Date().toISOString(),
    tabs,
  });
  const saved = await setLocalStorageValues({ parked });
  if (!saved) return 0;

  await closeTabsByIds(group.tabs.map(t => t.id));
  return tabs.length;
}

/**
 * restoreParkedGroup(id)
 *
 * Opens a parked group's tabs in a new window and removes the entry.
 */
async function restoreParkedGroup(id) {
  const parked = await getLocalStorageValue('parked', []);
  const entry = parked.find(p => p.id === id);
  if (!entry) return null;

  // A parked session remembers its windows; a parked card is one window
  const windows = entry.windows?.length ? entry.windows : [entry.tabs];
  for (const tabs of windows) {
    await chrome.windows.create({ url: tabs.map(t => t.url), focused: true });
  }
  await setLocalStorageValues({ parked: parked.filter(p => p.id !== id) });
  return entry;
}

/**
 * parkAllWindows()
 *
 * "End of day": saves every open tab (by window) as one parked session,
 * then closes them. Pinned tabs and this dashboard stay open.
 * Returns { tabCount, windowCount }.
 */
async function parkAllWindows() {
  await fetchOpenTabs();
  const tabs = getRealTabs().filter(t => !t.pinned);
  if (tabs.length === 0) return { tabCount: 0, windowCount: 0 };

  const byWindow = new Map();
  for (const tab of tabs) {
    if (!byWindow.has(tab.windowId)) byWindow.set(tab.windowId, []);
    byWindow.get(tab.windowId).push({ url: tab.url, title: tab.title || tab.url, favIconUrl: tab.favIconUrl || '' });
  }
  const windows = [...byWindow.values()];
  const when = new Date().toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

  const parked = await getLocalStorageValue('parked', []);
  parked.unshift({
    id:      globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    label:   `Session · ${when}`,
    savedAt: new Date().toISOString(),
    tabs:    windows.flat(),
    windows,
  });
  const saved = await setLocalStorageValues({ parked });
  if (!saved) return { tabCount: 0, windowCount: 0 };

  await closeTabsByIds(tabs.map(t => t.id));
  return { tabCount: tabs.length, windowCount: windows.length };
}

/* ----------------------------------------------------------------
   CHROME TAB GROUPS — turn cards into native, colored tab groups
   ---------------------------------------------------------------- */

const TAB_GROUP_COLORS = ['blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange', 'grey'];

/**
 * applyChromeTabGroups(groups)
 *
 * Creates one Chrome tab group per card (2+ tabs) in the current window,
 * titled like the card and laid out in card order. Tabs from other
 * windows move here; pinned tabs can't be grouped and are skipped.
 * Returns the number of groups created.
 */
async function applyChromeTabGroups(groups) {
  const currentWindow = await chrome.windows.getCurrent();
  const live = new Map((await chrome.tabs.query({})).map(t => [t.id, t]));
  let created = 0;

  for (const group of groups) {
    const ids = group.tabs.map(t => t.id).filter(id => live.has(id) && !live.get(id).pinned);
    if (ids.length < 2) continue;
    try {
      const groupId = await chrome.tabs.group({ tabIds: ids, createProperties: { windowId: currentWindow.id } });
      await chrome.tabGroups.update(groupId, {
        title: getGroupLabel(group),
        color: TAB_GROUP_COLORS[created % TAB_GROUP_COLORS.length],
        collapsed: false,
      });
      await chrome.tabGroups.move(groupId, { index: -1 });
      created++;
    } catch (err) {
      console.warn('[tab-out] Could not create tab group:', getGroupLabel(group), err);
    }
  }

  await fetchOpenTabs();
  return created;
}

/** Ungroups every tab in every window. Returns how many tabs were ungrouped. */
async function removeChromeTabGroups() {
  const ids = (await chrome.tabs.query({})).filter(t => Number.isInteger(t.groupId) && t.groupId !== -1).map(t => t.id);
  if (ids.length > 0) await chrome.tabs.ungroup(ids);
  await fetchOpenTabs();
  return ids.length;
}

async function dismissParkedGroup(id) {
  const parked = await getLocalStorageValue('parked', []);
  return setLocalStorageValues({ parked: parked.filter(p => p.id !== id) });
}
