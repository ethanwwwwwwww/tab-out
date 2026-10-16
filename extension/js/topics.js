/* Tab Out — topics.js
   Topic grouping with Chrome's on-device Gemini Nano (Prompt API). */

'use strict';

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
