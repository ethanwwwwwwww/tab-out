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

const STALE_AFTER_DAYS = 7;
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

  await chrome.windows.create({ url: entry.tabs.map(t => t.url), focused: true });
  await setLocalStorageValues({ parked: parked.filter(p => p.id !== id) });
  return entry;
}

async function dismissParkedGroup(id) {
  const parked = await getLocalStorageValue('parked', []);
  return setLocalStorageValues({ parked: parked.filter(p => p.id !== id) });
}

/* ----------------------------------------------------------------
   TOPICS — group tabs by subject with Chrome's on-device Gemini Nano
   (Prompt API). Nothing leaves the machine.
   ---------------------------------------------------------------- */

const TOPIC_MODEL_OPTIONS = {
  expectedInputs:  [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }],
};

const TOPIC_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    groups: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          tabs: { type: 'array', items: { type: 'integer' } },
        },
        required: ['name', 'tabs'],
      },
    },
  },
  required: ['groups'],
};

const TOPIC_SYSTEM_PROMPT = `You organize a person's open browser tabs into topic groups.
Group tabs by what they are about or which task they belong to, not by website:
a GitHub repo, an arXiv paper and a blog post about the same subject belong together.
Rules:
- Use as many groups as the tabs naturally need; the user message suggests a count.
- Give each group a short, specific name of 1 to 3 words in English Title Case (e.g. "Agent RL", "Trip Planning").
- Every tab number must appear in exactly one group.
- Put tabs that fit nowhere into a group named "Misc".`;

/**
 * getTopicModelAvailability()
 *
 * Returns 'unsupported' when this Chrome has no Prompt API, otherwise
 * LanguageModel.availability(): unavailable | downloadable | downloading | available.
 */
async function getTopicModelAvailability() {
  if (typeof LanguageModel === 'undefined') return 'unsupported';
  try {
    // availability() can hang on machines without the on-device model
    return await Promise.race([
      LanguageModel.availability(TOPIC_MODEL_OPTIONS),
      new Promise(resolve => setTimeout(() => resolve('unavailable'), 8000)),
    ]);
  } catch (err) {
    console.warn('[tab-out] LanguageModel.availability failed:', err);
    return 'unavailable';
  }
}

function describeTabForModel(tab, index, titleMax) {
  let where = '';
  let hostname = '';
  try {
    const u = new URL(tab.url);
    hostname = u.hostname;
    where = (u.hostname.replace(/^www\./, '') + u.pathname).slice(0, 60);
  } catch {}
  // Same cleanup as the cards: drop "| Site" suffixes, "[id]" / "Paper page -" prefixes
  const label = cleanTitle(smartTitle(stripTitleNoise(tab.title || ''), tab.url), hostname);
  const parts = getTitleParts(label, tab.url);
  const cleaned = parts.secondary ? `${parts.primary}: ${parts.secondary}` : parts.primary;
  const title = cleaned.replace(/\s+/g, ' ').slice(0, titleMax);
  return `${index}. ${title} (${where})`;
}

/**
 * clusterTabsWithNano(tabs)
 *
 * Asks Gemini Nano to cluster the given tabs. Returns
 * { topics: [name], assignments: { url: name } }.
 */
async function clusterTabsWithNano(tabs, onStatus = () => {}) {
  // One entry per URL -- duplicates share a topic
  const unique = [];
  const seen = new Set();
  for (const tab of tabs) {
    if (!tab.url || seen.has(tab.url)) continue;
    seen.add(tab.url);
    unique.push(tab);
  }
  if (unique.length === 0) return { topics: [], assignments: {} };

  const session = await LanguageModel.create({
    ...TOPIC_MODEL_OPTIONS,
    initialPrompts: [{ role: 'system', content: TOPIC_SYSTEM_PROMPT }],
    monitor(m) {
      m.addEventListener('downloadprogress', e => {
        onStatus(`Downloading Gemini Nano… ${Math.round((e.loaded || 0) * 100)}%`);
      });
    },
  });

  try {
    onStatus('Grouping tabs on-device…');

    // Shrink titles (then the tab list) until the prompt fits the context window
    let titleMax = 90;
    let list = unique;
    let promptText = '';
    // Roughly one group per 6 tabs, at least 2, at most 12
    const buildPrompt = () => {
      const suggested = Math.min(12, Math.max(2, Math.round(list.length / 6)));
      return `Here are ${list.length} open tabs, numbered:\n\n` +
        list.map((t, i) => describeTabForModel(t, i, titleMax)).join('\n') +
        `\n\nGroup them into about ${suggested} groups (fewer or more if the topics clearly call for it). ` +
        `Answer with JSON: {"groups":[{"name":"...","tabs":[0,3,5]}]}`;
    };

    for (let attempt = 0; attempt < 6; attempt++) {
      promptText = buildPrompt();
      if (typeof session.measureContextUsage !== 'function' || !Number.isFinite(session.contextWindow)) break;
      const needed = await session.measureContextUsage(promptText, { responseConstraint: TOPIC_RESPONSE_SCHEMA });
      // Leave room for the answer (roughly 6 tokens per tab)
      const budget = session.contextWindow - (session.contextUsage || 0) - list.length * 6 - 64;
      if (needed <= budget) break;
      if (titleMax > 40) titleMax -= 25;
      else list = list.slice(0, Math.floor(list.length * 0.75));
    }

    const raw = await session.prompt(promptText, { responseConstraint: TOPIC_RESPONSE_SCHEMA });
    const parsed = JSON.parse(raw);

    const assignments = {};
    const order = [];
    for (const g of parsed.groups || []) {
      const name = String(g.name || '').trim().slice(0, 40) || 'Misc';
      for (const idx of g.tabs || []) {
        const tab = list[idx];
        if (!tab || assignments[tab.url]) continue;
        assignments[tab.url] = name;
        if (!order.includes(name)) order.push(name);
      }
    }
    // Anything the model skipped (or that didn't fit) goes to Misc
    for (const tab of unique) {
      if (assignments[tab.url]) continue;
      assignments[tab.url] = 'Misc';
      if (!order.includes('Misc')) order.push('Misc');
    }
    return { topics: order, assignments };
  } finally {
    session.destroy();
  }
}

/**
 * buildTopicGroups(tabs)
 *
 * Turns the cached topic assignments into card groups. Tabs opened
 * since the last grouping go into a "Not grouped yet" card.
 */
function buildTopicGroups(tabs) {
  const byName = new Map();
  const ungrouped = [];
  for (const tab of tabs) {
    const name = topicCache?.assignments?.[tab.url];
    if (!name) { ungrouped.push(tab); continue; }
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(tab);
  }

  const names = [...byName.keys()].sort((a, b) => {
    if ((a === 'Misc') !== (b === 'Misc')) return a === 'Misc' ? 1 : -1;
    return byName.get(b).length - byName.get(a).length;
  });

  const groups = names.map((name, i) => ({
    domain: `topic-${i}`,
    label: name,
    isTopic: true,
    tabs: byName.get(name).sort((a, b) => getSortableTabUrlKey(a.url).localeCompare(getSortableTabUrlKey(b.url))),
  }));
  if (ungrouped.length > 0) {
    groups.push({ domain: 'topic-ungrouped', label: 'Not grouped yet', isTopic: true, tabs: ungrouped });
  }
  return groups;
}

async function setGroupingMode(mode) {
  groupingMode = mode === 'topic' ? 'topic' : 'domain';
  await setLocalStorageValues({ groupingMode });
}

/**
 * runTopicGrouping()
 *
 * Called from a click (Prompt API needs user activation to download the
 * model). Clusters the current tabs and caches the result.
 */
async function runTopicGrouping() {
  if (topicJobRunning) return;

  showToast('Checking for Gemini Nano…');
  const availability = await getTopicModelAvailability();
  if (availability === 'unsupported') {
    showToast('Topics need Chrome\'s built-in Gemini Nano (Chrome 138+)');
    return;
  }
  if (availability === 'unavailable') {
    showToast('Gemini Nano isn\'t available on this device');
    return;
  }

  topicJobRunning = true;
  const setStatus = text => {
    topicStatus = text;
    const el = document.getElementById('topicStatus');
    if (el) el.textContent = text;
  };
  setStatus(availability === 'available' ? 'Grouping tabs on-device…' : 'Downloading Gemini Nano…');

  try {
    await fetchOpenTabs();
    // Homepages keep their own card in topic mode, so don't spend context on them
    const landingIds = new Set(
      domainGroups.filter(g => g.domain === '__landing-pages__').flatMap(g => g.tabs.map(t => t.id))
    );
    const tabs = getRealTabs().filter(t => !landingIds.has(t.id));
    const result = await clusterTabsWithNano(tabs, setStatus);
    topicCache = { ...result, createdAt: Date.now() };
    await setLocalStorageValues({ topicCache });
    await setGroupingMode('topic');
    showToast(`Grouped ${tabs.length} tabs into ${result.topics.length} topics`);
  } catch (err) {
    console.error('[tab-out] Topic grouping failed:', err);
    showToast(err?.name === 'QuotaExceededError'
      ? 'Too many tabs for the on-device model'
      : 'Topic grouping failed — see console');
  } finally {
    topicJobRunning = false;
    topicStatus = '';
    await renderDashboard();
  }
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

  return closeTabsByIds(toClose);
}

/**
 * getDuplicateBuckets(tabs)
 *
 * Groups tabs that are copies of each other: same exact URL, and every
 * Tab Out page counts as one page. Only buckets with 2+ tabs are returned.
 */
function getDuplicateBuckets(tabs) {
  const buckets = new Map();
  for (const tab of tabs) {
    if (!tab.url) continue;
    const key = isTabOutPageUrl(tab.url) ? '__tab-out__' : tab.url;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(tab);
  }
  return [...buckets.entries()].filter(([, group]) => group.length > 1);
}

/**
 * countExtraTabs()
 *
 * How many tabs "Close extras" would close (from the last fetch).
 */
function countExtraTabs() {
  return getDuplicateBuckets(openTabs).reduce((sum, [, group]) => sum + group.length - 1, 0);
}

/**
 * closeAllExtraTabs()
 *
 * Closes every duplicate tab across all windows, keeping one copy of each
 * URL, plus extra Tab Out pages (this dashboard is the one kept).
 * Prefers keeping the copy you're looking at, then a pinned one.
 * Returns { closedCount, undoTabs } -- Tab Out pages aren't worth undoing.
 */
async function closeAllExtraTabs() {
  const allTabs = await chrome.tabs.query({});
  const currentWindow = await chrome.windows.getCurrent();
  const self = await chrome.tabs.getCurrent().catch(() => null);

  const toClose = [];
  for (const [key, group] of getDuplicateBuckets(allTabs)) {
    const keep =
      (key === '__tab-out__' && self && group.find(t => t.id === self.id)) ||
      group.find(t => t.active && t.windowId === currentWindow.id) ||
      group.find(t => t.active) ||
      group.find(t => t.pinned) ||
      group[0];
    for (const tab of group) {
      if (tab.id !== keep.id) toClose.push(tab.id);
    }
  }

  const closed = await closeTabsByIds(toClose);
  return {
    closedCount: closed.length,
    undoTabs: closed.filter(t => !isTabOutPageUrl(t.url)),
  };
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
function showToast(message, { undoTabs = null } = {}) {
  const toast = document.getElementById('toast');
  const undoBtn = document.getElementById('toastUndo');
  const canUndo = Array.isArray(undoTabs) && undoTabs.length > 0;

  undoClosedTabs = canUndo ? undoTabs : null;
  document.getElementById('toastText').textContent = message;
  if (undoBtn) undoBtn.hidden = !canUndo;
  toast.classList.toggle('has-action', canUndo);
  toast.classList.add('visible');

  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove('visible');
    undoClosedTabs = null;
  }, canUndo ? 8000 : 2500);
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
  more:    `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM12.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0ZM18.75 12a.75.75 0 1 1-1.5 0 .75.75 0 0 1 1.5 0Z" /></svg>`,
  copy:    `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M15.75 17.25v3.375c0 .621-.504 1.125-1.125 1.125h-9.75a1.125 1.125 0 0 1-1.125-1.125V7.875c0-.621.504-1.125 1.125-1.125H6.75a9.06 9.06 0 0 1 1.5.124m7.5 10.376h3.375c.621 0 1.125-.504 1.125-1.125V11.25c0-4.46-3.243-8.161-7.5-8.876a9.06 9.06 0 0 0-1.5-.124H9.375c-.621 0-1.125.504-1.125 1.125v3.5m7.5 10.375H9.375a1.125 1.125 0 0 1-1.125-1.125v-9.25m12 6.625v-1.875a3.375 3.375 0 0 0-3.375-3.375h-1.5a1.125 1.125 0 0 1-1.125-1.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H9.75" /></svg>`,
  moon:    `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M21.752 15.002A9.72 9.72 0 0 1 18 15.75c-5.385 0-9.75-4.365-9.75-9.75 0-1.33.266-2.597.748-3.752A9.753 9.753 0 0 0 3 11.25C3 16.635 7.365 21 12.75 21a9.753 9.753 0 0 0 9.002-5.998Z" /></svg>`,
  sparkle: `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M9.813 15.904 9 18.75l-.813-2.846a4.5 4.5 0 0 0-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 0 0 3.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 0 0 3.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 0 0-3.09 3.09ZM18.259 8.715 18 9.75l-.259-1.035a3.375 3.375 0 0 0-2.455-2.456L14.25 6l1.036-.259a3.375 3.375 0 0 0 2.455-2.456L18 2.25l.259 1.035a3.375 3.375 0 0 0 2.456 2.456L21.75 6l-1.035.259a3.375 3.375 0 0 0-2.456 2.456Z" /></svg>`,
  focus:   `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="m4.5 19.5 15-15m0 0H8.25m11.25 0v11.25" /></svg>`,
};


/* ----------------------------------------------------------------
   BUILT-IN GROUP RULES (same shape as LOCAL_CUSTOM_GROUPS)
   ---------------------------------------------------------------- */
const DEFAULT_CUSTOM_GROUPS = [
  { hostname: 'arxiv.org',              groupKey: '__papers__', groupLabel: 'Papers' },
  { hostname: 'www.arxiv.org',          groupKey: '__papers__', groupLabel: 'Papers' },
  { hostname: 'alphaxiv.org',           groupKey: '__papers__', groupLabel: 'Papers' },
  { hostname: 'www.alphaxiv.org',       groupKey: '__papers__', groupLabel: 'Papers' },
  { hostname: 'huggingface.co',         groupKey: '__papers__', groupLabel: 'Papers', pathPrefix: '/papers' },
  { hostname: 'openreview.net',         groupKey: '__papers__', groupLabel: 'Papers' },
  { hostname: 'www.semanticscholar.org', groupKey: '__papers__', groupLabel: 'Papers' },
  { hostname: 'paperswithcode.com',     groupKey: '__papers__', groupLabel: 'Papers' },
  { hostname: 'papers.cool',            groupKey: '__papers__', groupLabel: 'Papers' },
  { hostnameEndsWith: '.aclanthology.org', groupKey: '__papers__', groupLabel: 'Papers' },
  { hostname: 'aclanthology.org',       groupKey: '__papers__', groupLabel: 'Papers' },
];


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



/* ----------------------------------------------------------------
   OVERFLOW CHIPS ("+N more" expand button in domain cards)
   ---------------------------------------------------------------- */

/**
 * renderTabChip(tab, urlCounts, titleDomain, showHost)
 *
 * Builds one tab row. titleDomain is used to strip "- Site Name" suffixes;
 * showHost adds a small domain label (used by the mixed "Other sites" card).
 */
function renderTabChip(tab, urlCounts = {}, titleDomain = '', showHost = false) {
  let hostname = '';
  try { hostname = new URL(tab.url).hostname; } catch {}

  let label = cleanTitle(smartTitle(stripTitleNoise(tab.title || ''), tab.url), titleDomain || hostname);
  // For localhost tabs, prepend port number so you can tell projects apart
  try {
    const parsed = new URL(tab.url);
    if (parsed.hostname === 'localhost' && parsed.port) label = `${parsed.port} ${label}`;
  } catch {}
  const count     = urlCounts[tab.url] || 1;
  const dupeTag   = count > 1 ? ` <span class="chip-dupe-badge">(${count}x)</span>` : '';
  const chipClass = count > 1 ? ' chip-has-dupes' : '';
  const safeUrl   = escapeHtml(tab.url || '');
  const safeTitle = escapeHtml(label);
  const safeTabId = Number.isInteger(tab.id) ? String(tab.id) : '';
  const parts     = getTitleParts(label, tab.url);
  const hostTag   = showHost && hostname
    ? `<span class="chip-tag">${escapeHtml(hostname.replace(/^www\./, ''))}</span>`
    : '';
  const idTag     = parts.tag ? `<span class="chip-tag">${escapeHtml(parts.tag)}</span>` : '';
  const titleHtml = parts.secondary
    ? `<span class="chip-primary">${escapeHtml(parts.primary)}</span> <span class="chip-secondary">${escapeHtml(parts.secondary)}</span>`
    : escapeHtml(parts.primary);

  // How long since you last looked at this tab
  const idleMs   = !tab.active && tab.lastAccessed ? Date.now() - tab.lastAccessed : 0;
  const idleDays = Math.floor(idleMs / DAY_MS);
  const ageTag   = idleDays >= 1
    ? `<span class="chip-age${idleDays >= STALE_AFTER_DAYS ? ' is-stale' : ''}" title="Last viewed ${idleDays} day${idleDays !== 1 ? 's' : ''} ago">${idleDays}d</span>`
    : '';
  const stateClass = (tab.discarded ? ' is-discarded' : '') + (idleDays >= STALE_AFTER_DAYS ? ' is-stale' : '');
  return `<div class="page-chip clickable${chipClass}${stateClass}" tabindex="0" role="button" data-action="focus-tab" data-tab-id="${safeTabId}" data-tab-url="${safeUrl}" title="${safeTitle}" aria-label="Switch to ${safeTitle}">
      ${renderFavicon(tab.url, tab.favIconUrl, label)}
      <span class="chip-text">${titleHtml}${idTag}${hostTag}</span>${dupeTag}${ageTag}
      <div class="chip-actions">
        <button class="chip-action chip-save" data-action="defer-single-tab" data-tab-id="${safeTabId}" data-tab-url="${safeUrl}" data-tab-title="${safeTitle}" title="Save for later">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M17.593 3.322c1.1.128 1.907 1.077 1.907 2.185V21L12 17.25 4.5 21V5.507c0-1.108.806-2.057 1.907-2.185a48.507 48.507 0 0 1 11.186 0Z" /></svg>
        </button>
        <button class="chip-action chip-close" data-action="close-single-tab" data-tab-id="${safeTabId}" data-tab-url="${safeUrl}" title="Close this tab">
          <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="2.5" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M6 18 18 6M6 6l12 12" /></svg>
        </button>
      </div>
    </div>`;
}

/**
 * getTitleParts(label, url)
 *
 * Splits a cleaned title into what matters most on a few sites:
 *   GitHub repo  -> primary "owner/repo", secondary = description
 *   arXiv & co.  -> tag = paper id, primary = paper title
 */
function getTitleParts(label, url) {
  const result = { primary: label, secondary: '', tag: '' };
  let parsed;
  try { parsed = new URL(url); } catch { return result; }
  const host = parsed.hostname.replace(/^www\./, '');
  const segments = parsed.pathname.split('/').filter(Boolean);

  if (host === 'github.com' && segments.length >= 2) {
    const repo = `${segments[0]}/${segments[1]}`;
    const text = label.replace(/^GitHub\s*-\s*/i, '');
    if (text.toLowerCase().startsWith(repo.toLowerCase())) {
      const rest = text.slice(repo.length).replace(/^[\s:—–-]+/, '').trim();
      if (rest) return { primary: repo, secondary: rest, tag: '' };
    }
    return result;
  }

  const isPaperSite = host === 'arxiv.org' || host === 'alphaxiv.org'
    || (host === 'huggingface.co' && segments[0] === 'papers');
  if (isPaperSite) {
    const match = parsed.pathname.match(/(\d{4}\.\d{4,5})(v\d+)?/);
    if (match) {
      const primary = label
        .replace(/^Paper page\s*-\s*/i, '')
        .replace(/^\[?\d{4}\.\d{4,5}(v\d+)?\]?\s*/, '')
        .replace(/^arxiv\s*:?\s*/i, '')
        .trim();
      return { primary: primary || label, secondary: '', tag: match[1] };
    }
  }
  return result;
}

function buildOverflowChips(hiddenChipsHtml, hiddenCount) {
  return `
    <div class="page-chips-overflow" style="display:none">${hiddenChipsHtml}</div>
    <div class="page-chip page-chip-overflow clickable" data-action="expand-chips">
      <span class="chip-text">+${hiddenCount} more</span>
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
  const isMisc    = group.domain === '__misc__' || !!group.isTopic;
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
  const asleep = tabs.length > 0 && tabs.every(t => t.discarded);
  const sleepBadge = asleep ? `<span class="open-tabs-badge">${ICONS.moon} asleep</span>` : '';

  // Deduplicate for display: show each URL once, with (Nx) badge if duped
  const seen = new Set();
  const uniqueTabs = [];
  for (const tab of tabs) {
    if (!seen.has(tab.url)) { seen.add(tab.url); uniqueTabs.push(tab); }
  }

  const visibleTabs = uniqueTabs.slice(0, 8);
  const extraCount  = uniqueTabs.length - visibleTabs.length;

  // Mixed and rule-based cards strip "- Site" suffixes using each tab's own domain
  const titleDomain = (isMisc || group.label) ? '' : group.domain;
  const renderChip  = tab => renderTabChip(tab, urlCounts, titleDomain, isMisc);
  const pageChips = visibleTabs.map(renderChip).join('')
    + (extraCount > 0 ? buildOverflowChips(uniqueTabs.slice(8).map(renderChip).join(''), extraCount) : '');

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
    <div class="mission-card domain-card ${hasDupes ? 'has-amber-bar' : 'has-neutral-bar'}${asleep ? ' is-asleep' : ''}" data-domain-id="${stableId}">
      <div class="status-bar"></div>
      <div class="mission-content">
        <div class="mission-top">
          <div class="mission-top-main">
            <div class="mission-top-line">
              <span class="mission-name">${safeGroupLabel}</span>
              <div class="mission-top-badges">
                ${dupeBadge}${sleepBadge}
              </div>
            </div>
          </div>
          <div class="mission-top-buttons">
            <button
              class="mission-top-close mission-top-window"
              data-action="open-card-menu"
              data-domain-id="${stableId}"
              title="More actions"
              aria-label="More actions for ${safeGroupLabel}"
              aria-haspopup="menu"
            >
              ${ICONS.more}
            </button>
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
    const parked = await getLocalStorageValue('parked', []);

    // Hide the entire column if there's nothing to show
    if (active.length === 0 && archived.length === 0 && parked.length === 0) {
      column.style.display = 'none';
      return;
    }

    column.style.display = 'block';

    // Parked groups (whole cards saved for later)
    const parkedSection = document.getElementById('parkedSection');
    if (parkedSection) {
      parkedSection.style.display = parked.length > 0 ? 'block' : 'none';
      document.getElementById('parkedCount').textContent = parked.length > 0
        ? `${parked.length} group${parked.length !== 1 ? 's' : ''}` : '';
      document.getElementById('parkedList').innerHTML = parked.map(renderParkedItem).join('');
    }
    const savedSection = document.getElementById('savedSection');
    if (savedSection) {
      savedSection.style.display = (active.length > 0 || archived.length > 0 || parked.length === 0) ? 'block' : 'none';
    }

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
 * renderParkedItem(entry)
 *
 * One parked group: label, tab count, favicons, reopen + dismiss.
 */
function renderParkedItem(entry) {
  const id = escapeHtml(entry.id);
  const label = escapeHtml(entry.label || 'Parked tabs');
  const n = entry.tabs.length;
  const icons = entry.tabs.slice(0, 6).map(t => renderFavicon(t.url, t.favIconUrl, t.title || '')).join('');
  const titles = escapeHtml(entry.tabs.map(t => t.title || t.url).join('\n'));
  return `
    <div class="parked-item">
      <div class="parked-main" title="${titles}">
        <div class="parked-label">${label}</div>
        <div class="parked-meta">
          <span class="parked-icons">${icons}</span>
          <span>${n} tab${n !== 1 ? 's' : ''} · ${escapeHtml(timeAgo(entry.savedAt))}</span>
        </div>
      </div>
      <button class="action-btn" data-action="restore-parked" data-parked-id="${id}" title="Reopen in a new window">Reopen</button>
      <button class="deferred-dismiss" data-action="dismiss-parked" data-parked-id="${id}" title="Dismiss">
        ${ICONS.close}
      </button>
    </div>`;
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

  // Custom group rules from config.local.js (if any) take precedence
  // over the built-in ones (e.g. paper sites -> one "Papers" card)
  const customGroups = [
    ...(typeof LOCAL_CUSTOM_GROUPS !== 'undefined' ? LOCAL_CUSTOM_GROUPS : []),
    ...DEFAULT_CUSTOM_GROUPS,
  ];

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

  // Fold single-tab domains into one "Other sites" card so they don't
  // each take up a whole card in the grid
  const singleTabKeys = Object.keys(groupMap).filter(k => groupMap[k].tabs.length === 1 && !groupMap[k].label);
  if (singleTabKeys.length >= 3) {
    const miscTabs = singleTabKeys.flatMap(k => groupMap[k].tabs);
    for (const k of singleTabKeys) delete groupMap[k];
    miscTabs.sort((a, b) => getSortableTabUrlKey(a.url).localeCompare(getSortableTabUrlKey(b.url)));
    groupMap['__misc__'] = { domain: '__misc__', label: 'Other sites', tabs: miscTabs };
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

    const aIsMisc = a.domain === '__misc__';
    const bIsMisc = b.domain === '__misc__';
    if (aIsMisc !== bIsMisc) return aIsMisc ? 1 : -1;

    const aIsPriority = isLandingDomain(a.domain);
    const bIsPriority = isLandingDomain(b.domain);
    if (aIsPriority !== bIsPriority) return aIsPriority ? -1 : 1;

    return b.tabs.length - a.tabs.length;
  });

  // --- Topic mode: regroup everything except homepages by Gemini Nano topics ---
  const inTopicMode = groupingMode === 'topic' && topicCache;
  if (inTopicMode) {
    const landing = domainGroups.filter(g => g.domain === '__landing-pages__');
    const landingIds = new Set(landing.flatMap(g => g.tabs.map(t => t.id)));
    domainGroups = [...landing, ...buildTopicGroups(realTabs.filter(t => !landingIds.has(t.id)))];
  }

  // --- Render domain cards ---
  const openTabsSection      = document.getElementById('openTabsSection');
  const openTabsMissionsEl   = document.getElementById('openTabsMissions');
  const openTabsSectionCount = document.getElementById('openTabsSectionCount');
  const openTabsSectionTitle = document.getElementById('openTabsSectionTitle');

  if (domainGroups.length > 0 && openTabsSection) {
    if (openTabsSectionTitle) openTabsSectionTitle.textContent = 'Open tabs';
    const groupNoun   = inTopicMode ? 'topic' : 'domain';
    const extraCount  = countExtraTabs();
    // Each window's visible tab can't be discarded, so only count the rest
    const awakeCount  = realTabs.filter(t => !t.active && !t.discarded).length;
    const staleCount  = realTabs.filter(isStaleTab).length;
    openTabsSectionCount.innerHTML = `
      <div class="mode-toggle" role="group" aria-label="Group tabs by">
        <button class="mode-toggle-btn${inTopicMode ? '' : ' is-active'}" data-action="set-grouping-mode" data-mode="domain" aria-pressed="${!inTopicMode}">Domains</button>
        <button class="mode-toggle-btn${inTopicMode ? ' is-active' : ''}" data-action="set-grouping-mode" data-mode="topic" aria-pressed="${!!inTopicMode}" title="Group by topic with on-device Gemini Nano">${ICONS.sparkle}Topics</button>
      </div>
      ${inTopicMode || topicJobRunning ? `
        <button class="header-btn section-action-btn" data-action="regroup-topics" ${topicJobRunning ? 'disabled' : ''} title="Re-run topic grouping on the current tabs">
          ${ICONS.sparkle}<span id="topicStatus">${escapeHtml(topicStatus || 'Regroup')}</span>
        </button>` : ''}
      <span>${domainGroups.length} ${groupNoun}${domainGroups.length !== 1 ? 's' : ''}</span>
      <span aria-hidden="true">&middot;</span>
      ${extraCount > 0 ? `
        <button class="header-btn section-action-btn" data-action="close-all-extras" title="Close duplicate tabs in every window (and extra Tab Out pages), keeping one of each">
          ${ICONS.close}
          Close ${extraCount} extra${extraCount !== 1 ? 's' : ''}
        </button>` : ''}
      ${staleCount > 0 ? `
        <button class="header-btn section-action-btn" data-action="close-stale-tabs" title="Close tabs you haven't looked at in ${STALE_AFTER_DAYS}+ days">
          ${ICONS.moon}
          Close ${staleCount} idle ${STALE_AFTER_DAYS}d+
        </button>` : ''}
      ${awakeCount > 0 ? `
        <button class="header-btn section-action-btn" data-action="sleep-all-tabs" title="Free memory: unload every tab you're not looking at (they reload when clicked)">
          ${ICONS.moon}
          Sleep ${awakeCount} tab${awakeCount !== 1 ? 's' : ''}
        </button>` : ''}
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

  layoutMasonry();
  if (isPaletteOpen()) renderPalette();

  // --- Footer stats ---
  const statTabs = document.getElementById('statTabs');
  if (statTabs) statTabs.textContent = realTabs.length;

  // --- Render "Saved for Later" column ---
  await renderDeferredColumn();
}

/* ----------------------------------------------------------------
   CARD MENU — "…" popover with less frequent group actions
   ---------------------------------------------------------------- */

function findGroupById(domainId) {
  return domainGroups.find(g => 'domain-' + g.domain.replace(/[^a-z0-9]/g, '-') === domainId) || null;
}

function getGroupLabel(group) {
  return group.domain === '__landing-pages__' ? 'Homepages' : (group.label || friendlyDomain(group.domain));
}

function hideCardMenu() {
  const menu = document.getElementById('cardMenu');
  if (menu && !menu.hidden) {
    menu.hidden = true;
    document.querySelector('[data-action="open-card-menu"][aria-expanded="true"]')?.setAttribute('aria-expanded', 'false');
  }
}

function showCardMenu(anchorEl) {
  const menu = document.getElementById('cardMenu');
  const group = findGroupById(anchorEl.dataset.domainId);
  if (!menu || !group) return;

  const id = escapeHtml(anchorEl.dataset.domainId);
  const n = group.tabs.length;
  const s = n !== 1 ? 's' : '';
  menu.innerHTML = `
    <button class="card-menu-item" role="menuitem" data-action="copy-group-links" data-domain-id="${id}">${ICONS.copy}<span>Copy ${n} link${s} as Markdown</span></button>
    <button class="card-menu-item" role="menuitem" data-action="sleep-group" data-domain-id="${id}">${ICONS.moon}<span>Sleep ${n} tab${s} (free memory)</span></button>
    <button class="card-menu-item" role="menuitem" data-action="park-group" data-domain-id="${id}">${ICONS.archive}<span>Park group &amp; close</span></button>`;

  const rect = anchorEl.getBoundingClientRect();
  menu.hidden = false;
  const width = menu.offsetWidth;
  menu.style.top  = `${rect.bottom + 6}px`;
  menu.style.left = `${Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))}px`;
  anchorEl.setAttribute('aria-expanded', 'true');
  menu.querySelector('button')?.focus();
}

/* ----------------------------------------------------------------
   SEARCH — filter open tabs, jump with the keyboard
   ---------------------------------------------------------------- */

function isStaleTab(tab) {
  return !tab.active && !tab.pinned && !!tab.lastAccessed
    && (Date.now() - tab.lastAccessed) >= STALE_AFTER_DAYS * DAY_MS;
}

/* ----------------------------------------------------------------
   SEARCH PALETTE — ⌘K / Ctrl+K or "/" pops up a quick switcher
   ---------------------------------------------------------------- */

const PALETTE_MAX_RESULTS = 60;

function isPaletteOpen() {
  const palette = document.getElementById('palette');
  return !!palette && !palette.hidden;
}

/**
 * getPaletteItems()
 *
 * Every open tab once, in card order, with the text we match against.
 */
function getPaletteItems() {
  const items = [];
  const seen = new Set();
  for (const group of domainGroups) {
    const groupLabel = getGroupLabel(group);
    for (const tab of group.tabs) {
      if (seen.has(tab.id)) continue;
      seen.add(tab.id);
      let hostname = '';
      try { hostname = new URL(tab.url).hostname.replace(/^www\./, ''); } catch {}
      const cleaned = cleanTitle(smartTitle(stripTitleNoise(tab.title || ''), tab.url), hostname) || tab.url;
      // Same display as the cards: "owner/repo description", paper titles without "[id]"
      const parts = getTitleParts(cleaned, tab.url);
      const label = parts.secondary ? `${parts.primary} — ${parts.secondary}` : parts.primary;
      items.push({
        tab,
        label,
        hostname,
        groupLabel,
        haystack: `${tab.title || ''} ${label} ${tab.url || ''} ${groupLabel}`.toLowerCase(),
      });
    }
  }
  return items;
}

/**
 * renderPalette()
 *
 * Filters tabs by every word of the query (title, URL or group name)
 * and paints the result list with the current selection.
 */
function renderPalette() {
  const list = document.getElementById('paletteResults');
  const meta = document.getElementById('paletteMeta');
  if (!list) return;

  const terms = tabSearchQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = getPaletteItems().filter(item => terms.every(t => item.haystack.includes(t)));
  paletteResults = matches.slice(0, PALETTE_MAX_RESULTS);
  tabSearchIndex = Math.min(Math.max(tabSearchIndex, 0), Math.max(paletteResults.length - 1, 0));

  list.innerHTML = paletteResults.map((item, i) => {
    const safeLabel = escapeHtml(item.label);
    return `<div class="palette-item${i === tabSearchIndex ? ' is-selected' : ''}" role="option" aria-selected="${i === tabSearchIndex}" data-action="palette-open" data-index="${i}">
        ${renderFavicon(item.tab.url, item.tab.favIconUrl, item.label)}
        <span class="palette-item-title">${safeLabel}</span>
        <span class="palette-item-meta">${escapeHtml(item.groupLabel)}${item.hostname && item.hostname !== item.groupLabel ? ` · ${escapeHtml(item.hostname)}` : ''}</span>
      </div>`;
  }).join('') || `<div class="palette-empty">No tabs match “${escapeHtml(tabSearchQuery.trim())}”</div>`;

  list.querySelector('.palette-item.is-selected')?.scrollIntoView({ block: 'nearest' });
  if (meta) {
    meta.textContent = matches.length > paletteResults.length
      ? `${paletteResults.length} of ${matches.length}`
      : `${matches.length} tab${matches.length !== 1 ? 's' : ''}`;
  }
}

function openPalette() {
  const palette = document.getElementById('palette');
  const input = document.getElementById('paletteInput');
  if (!palette || !input) return;
  hideCardMenu();
  palette.hidden = false;
  input.value = tabSearchQuery;
  input.focus();
  input.select();
  renderPalette();
}

function closePalette() {
  const palette = document.getElementById('palette');
  if (!palette || palette.hidden) return;
  palette.hidden = true;
  tabSearchQuery = '';
  tabSearchIndex = 0;
}

async function openPaletteResult(index) {
  const item = paletteResults[index];
  if (!item) return;
  closePalette();
  await focusTab(item.tab.url, item.tab.id);
}

/* ----------------------------------------------------------------
   MASONRY — pack cards of different heights without row gaps.
   The grid uses tiny rows; each card spans as many as its height needs.
   ---------------------------------------------------------------- */

const MASONRY_ROW_PX = 4;
const MASONRY_GAP_PX = 12;

function sizeMasonryItem(el) {
  const height = el.getBoundingClientRect().height;
  el.style.gridRowEnd = `span ${Math.max(1, Math.ceil((height + MASONRY_GAP_PX) / MASONRY_ROW_PX))}`;
}

function layoutMasonry() {
  const container = document.getElementById('openTabsMissions');
  if (!container) return;

  if (!masonryObserver && 'ResizeObserver' in window) {
    // Re-size cards when they change height (expand "+N more", search, window resize)
    masonryObserver = new ResizeObserver(entries => {
      for (const entry of entries) sizeMasonryItem(entry.target);
    });
  }
  masonryObserver?.disconnect();
  for (const el of container.children) {
    sizeMasonryItem(el);
    masonryObserver?.observe(el);
  }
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
  const action = actionEl?.dataset.action;
  if (action !== 'open-card-menu') hideCardMenu();
  if (!actionEl) return;

  // ---- Search palette ----
  if (action === 'palette-open') {
    await openPaletteResult(Number(actionEl.dataset.index));
    return;
  }

  if (action === 'close-palette') {
    closePalette();
    return;
  }

  // ---- "…" menu on a card ----
  if (action === 'open-card-menu') {
    e.stopPropagation();
    const isOpen = actionEl.getAttribute('aria-expanded') === 'true';
    hideCardMenu();
    if (!isOpen) showCardMenu(actionEl);
    return;
  }

  // ---- Group by domain / topic ----
  if (action === 'set-grouping-mode') {
    const mode = actionEl.dataset.mode;
    if (mode === 'topic' && !topicCache) {
      await runTopicGrouping();
      return;
    }
    await setGroupingMode(mode);
    await renderDashboard();
    return;
  }

  if (action === 'regroup-topics') {
    await runTopicGrouping();
    return;
  }

  // ---- Group menu actions ----
  if (action === 'copy-group-links' || action === 'sleep-group' || action === 'park-group') {
    const group = findGroupById(actionEl.dataset.domainId);
    if (!group) return;
    const label = getGroupLabel(group);

    if (action === 'copy-group-links') {
      try {
        await navigator.clipboard.writeText(groupToMarkdown(group));
        showToast(`Copied ${label} links as Markdown`);
      } catch (err) {
        console.warn('[tab-out] Clipboard write failed:', err);
        showToast('Could not copy to clipboard');
      }
      return;
    }

    if (action === 'sleep-group') {
      const slept = await sleepTabs(group.tabs.map(t => t.id));
      showToast(slept > 0
        ? `Put ${slept} tab${slept !== 1 ? 's' : ''} from ${label} to sleep`
        : `${label} is already asleep`);
      await renderDashboard();
      return;
    }

    const parked = await parkGroup(group, label);
    if (parked > 0) {
      celebrateClose(document.querySelector(`.mission-card[data-domain-id="${CSS.escape(actionEl.dataset.domainId)}"]`) || actionEl);
      showToast(`Parked ${parked} tab${parked !== 1 ? 's' : ''} from ${label}`);
    }
    await renderDashboard();
    return;
  }

  // ---- Parked groups ----
  if (action === 'restore-parked') {
    const entry = await restoreParkedGroup(actionEl.dataset.parkedId);
    if (entry) showToast(`Reopened ${entry.label} in a new window`);
    await renderDashboard();
    return;
  }

  if (action === 'dismiss-parked') {
    await dismissParkedGroup(actionEl.dataset.parkedId);
    await renderDashboard();
    return;
  }

  // ---- Sleep every tab that isn't on screen ----
  if (action === 'sleep-all-tabs') {
    const slept = await sleepTabs(getRealTabs().map(t => t.id));
    showToast(slept > 0
      ? `Put ${slept} tab${slept !== 1 ? 's' : ''} to sleep`
      : 'Everything is already asleep');
    await renderDashboard();
    return;
  }

  // ---- Close tabs not viewed in a week ----
  if (action === 'close-stale-tabs') {
    const closed = await closeTabsByIds(getRealTabs().filter(isStaleTab).map(t => t.id));
    celebrateClose(actionEl);
    showToast(`Closed ${closed.length} idle tab${closed.length !== 1 ? 's' : ''}`, { undoTabs: closed });
    await renderDashboard();
    return;
  }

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

  // ---- Undo the last close ----
  if (action === 'undo-close') {
    const restored = await undoLastClose();
    document.getElementById('toast')?.classList.remove('visible');
    if (restored > 0) showToast(`Reopened ${restored} tab${restored !== 1 ? 's' : ''}`);
    await renderDashboard();
    return;
  }

  // ---- Close every duplicate tab (incl. extra Tab Out pages) ----
  if (action === 'close-all-extras') {
    const { closedCount, undoTabs } = await closeAllExtraTabs();
    celebrateClose(actionEl);
    showToast(`Closed ${closedCount} extra tab${closedCount !== 1 ? 's' : ''}, kept one of each`, { undoTabs });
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
    const closed = match ? await closeTabsByIds([match.id]) : [];

    celebrateClose(actionEl);
    showToast('Tab closed', { undoTabs: closed });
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

    const closed = await closeTabsByIds(group.tabs.map(t => t.id));
    const groupLabel = group.domain === '__landing-pages__' ? 'Homepages' : (group.label || friendlyDomain(group.domain));
    celebrateClose(card || actionEl);
    showToast(`Closed ${closed.length} tab${closed.length !== 1 ? 's' : ''} from ${groupLabel}`, { undoTabs: closed });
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

    const closed = await closeDuplicateTabs(urls, true);
    celebrateClose(card || actionEl);
    showToast('Closed duplicates, kept one copy each', { undoTabs: closed });
    await renderDashboard();
    return;
  }

  // ---- Close ALL open tabs ----
  if (action === 'close-all-open-tabs') {
    const closed = await closeTabsByIds(getRealTabs().map(t => t.id));
    celebrateClose(actionEl);
    showToast('All tabs closed. Fresh start.', { undoTabs: closed });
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

// ---- Search palette ----
document.addEventListener('input', (e) => {
  if (e.target.id !== 'paletteInput') return;
  tabSearchQuery = e.target.value;
  tabSearchIndex = 0;
  renderPalette();
});

document.addEventListener('keydown', async (e) => {
  if (e.target.id !== 'paletteInput') return;

  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (paletteResults.length === 0) return;
    const step = e.key === 'ArrowDown' ? 1 : -1;
    tabSearchIndex = (tabSearchIndex + step + paletteResults.length) % paletteResults.length;
    renderPalette();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    await openPaletteResult(tabSearchIndex);
  } else if (e.key === 'Backspace' && (e.metaKey || e.ctrlKey)) {
    // Close the selected tab and stay in the palette
    const item = paletteResults[tabSearchIndex];
    if (!item) return;
    e.preventDefault();
    const closed = await closeTabsByIds([item.tab.id]);
    showToast('Tab closed', { undoTabs: closed });
    await renderDashboard();
  } else if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
    e.preventDefault();
    closePalette();
  }
});

// ---- Global shortcuts: "/" or ⌘K to search, ⌘Z to undo the last close ----
document.addEventListener('keydown', (e) => {
  const inField = e.target.closest?.('input, textarea, [contenteditable="true"]');
  if (inField) return;

  if (e.key === 'Escape') hideCardMenu();

  if (e.key === '/' || ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k')) {
    e.preventDefault();
    openPalette();
  } else if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && undoClosedTabs) {
    e.preventDefault();
    document.getElementById('toastUndo')?.click();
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
  if (areaName !== 'local') return;
  if (changes.topicCache) topicCache = changes.topicCache.newValue || null;
  if (changes.groupingMode) groupingMode = changes.groupingMode.newValue || 'domain';
  if (changes.deferred || changes.parked || changes.topicCache || changes.groupingMode) scheduleRender();
});

window.addEventListener('scroll', hideCardMenu, { passive: true });
window.addEventListener('resize', hideCardMenu);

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
    groupingMode = await getLocalStorageValue('groupingMode', 'domain');
    topicCache   = await getLocalStorageValue('topicCache', null);
    await renderDashboard();
  } finally {
    revealAppShell();
  }
})();
