/* Tab Out — render.js
   Icons, grouping rules, card + column renderers and the main dashboard render. */

'use strict';

/* ----------------------------------------------------------------
   SVG ICON STRINGS
   ---------------------------------------------------------------- */
const ICONS = {
  merge:   `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M16.5 8.25V6a2.25 2.25 0 0 0-2.25-2.25H6A2.25 2.25 0 0 0 3.75 6v8.25a2.25 2.25 0 0 0 2.25 2.25h2.25m8.25-8.25V6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v8.25a2.25 2.25 0 0 1-2.25 2.25h-2.25m-8.25-6h10.5" /></svg>`,
  groups:  `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M3.75 6A2.25 2.25 0 0 1 6 3.75h2.25A2.25 2.25 0 0 1 10.5 6v2.25a2.25 2.25 0 0 1-2.25 2.25H6a2.25 2.25 0 0 1-2.25-2.25V6ZM3.75 15.75A2.25 2.25 0 0 1 6 13.5h2.25a2.25 2.25 0 0 1 2.25 2.25V18a2.25 2.25 0 0 1-2.25 2.25H6A2.25 2.25 0 0 1 3.75 18v-2.25ZM13.5 6a2.25 2.25 0 0 1 2.25-2.25H18A2.25 2.25 0 0 1 20.25 6v2.25A2.25 2.25 0 0 1 18 10.5h-2.25a2.25 2.25 0 0 1-2.25-2.25V6ZM13.5 15.75a2.25 2.25 0 0 1 2.25-2.25H18a2.25 2.25 0 0 1 2.25 2.25V18A2.25 2.25 0 0 1 18 20.25h-2.25A2.25 2.25 0 0 1 13.5 18v-2.25Z" /></svg>`,
  clock:   `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M12 6v6h4.5m4.5 0a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z" /></svg>`,
  gear:    `<svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke-width="1.8" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" d="M10.5 6h9.75M10.5 6a1.5 1.5 0 1 1-3 0m3 0a1.5 1.5 0 1 0-3 0M3.75 6H7.5m3 12h9.75m-9.75 0a1.5 1.5 0 0 1-3 0m3 0a1.5 1.5 0 0 0-3 0m-3.75 0H7.5m9-6h3.75m-3.75 0a1.5 1.5 0 0 1-3 0m3 0a1.5 1.5 0 0 0-3 0m-9.75 0h9.75" /></svg>`,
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
    ? `<span class="chip-age${idleDays >= settings.staleDays ? ' is-stale' : ''}" title="Last viewed ${idleDays} day${idleDays !== 1 ? 's' : ''} ago">${idleDays}d</span>`
    : '';
  const stateClass = (tab.discarded ? ' is-discarded' : '') + (idleDays >= settings.staleDays ? ' is-stale' : '');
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

  const visibleTabs = uniqueTabs.slice(0, settings.tabsPerCard);
  const extraCount  = uniqueTabs.length - visibleTabs.length;

  // Mixed and rule-based cards strip "- Site" suffixes using each tab's own domain
  const titleDomain = (isMisc || group.label) ? '' : group.domain;
  const renderChip  = tab => renderTabChip(tab, urlCounts, titleDomain, isMisc);
  const pageChips = visibleTabs.map(renderChip).join('')
    + (extraCount > 0 ? buildOverflowChips(uniqueTabs.slice(settings.tabsPerCard).map(renderChip).join(''), extraCount) : '');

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
  const windowCount = entry.windows?.length || 0;
  const icons = entry.tabs.slice(0, 6).map(t => renderFavicon(t.url, t.favIconUrl, t.title || '')).join('');
  const titles = escapeHtml(entry.tabs.map(t => t.title || t.url).join('\n'));
  return `
    <div class="parked-item">
      <div class="parked-main" title="${titles}">
        <div class="parked-label">${label}</div>
        <div class="parked-meta">
          <span class="parked-icons">${icons}</span>
          <span>${windowCount > 1 ? `${windowCount} windows · ` : ''}${n} tab${n !== 1 ? 's' : ''} · ${escapeHtml(timeAgo(entry.savedAt))}</span>
        </div>
      </div>
      <button class="action-btn" data-action="restore-parked" data-parked-id="${id}" title="${windowCount > 1 ? `Reopen its ${windowCount} windows` : 'Reopen in a new window'}">Reopen</button>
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
  if (settings.foldSingleTabDomains && singleTabKeys.length >= 3) {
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
      <button class="header-btn section-action-btn" data-action="open-header-menu" aria-haspopup="menu" title="More actions">
        ${ICONS.more}
        More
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
  if (isPaletteOpen()) {
    renderPalette();
    loadPaletteExtras().then(() => { if (isPaletteOpen()) renderPalette(); });
  }

  // --- Footer stats ---
  const statTabs = document.getElementById('statTabs');
  if (statTabs) statTabs.textContent = realTabs.length;

  // --- Render "Saved for Later" column ---
  await renderDeferredColumn();
}
