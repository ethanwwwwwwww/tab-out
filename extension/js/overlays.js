/* Tab Out — overlays.js
   Card "…" menu, idle-tab helper, search palette and masonry layout. */

'use strict';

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
    document.querySelector('[aria-haspopup="menu"][aria-expanded="true"]')?.setAttribute('aria-expanded', 'false');
  }
}

const menuItem = (action, icon, label, extra = '') =>
  `<button class="card-menu-item" role="menuitem" data-action="${action}"${extra}>${icon}<span>${label}</span></button>`;

/** Shows the shared popover menu under anchorEl with the given items. */
function showMenu(anchorEl, itemsHtml) {
  const menu = document.getElementById('cardMenu');
  if (!menu) return;
  menu.innerHTML = itemsHtml;

  const rect = anchorEl.getBoundingClientRect();
  menu.hidden = false;
  const width = menu.offsetWidth;
  menu.style.top  = `${rect.bottom + 6}px`;
  menu.style.left = `${Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8))}px`;
  anchorEl.setAttribute('aria-expanded', 'true');
  menu.querySelector('button')?.focus();
}

function showCardMenu(anchorEl) {
  const group = findGroupById(anchorEl.dataset.domainId);
  if (!group) return;

  const id = ` data-domain-id="${escapeHtml(anchorEl.dataset.domainId)}"`;
  const n = group.tabs.length;
  const s = n !== 1 ? 's' : '';
  showMenu(anchorEl, [
    menuItem('copy-group-links', ICONS.copy, `Copy ${n} link${s} as Markdown`, id),
    menuItem('sleep-group', ICONS.moon, `Sleep ${n} tab${s} (free memory)`, id),
    menuItem('park-group', ICONS.archive, 'Park group &amp; close', id),
  ].join(''));
}

/**
 * showHeaderMenu(anchorEl)
 *
 * Less frequent whole-browser actions, with live counts.
 */
function showHeaderMenu(anchorEl) {
  const realTabs   = getRealTabs();
  // Each window's visible tab can't be discarded, so only count the rest
  const awakeCount = realTabs.filter(t => !t.active && !t.discarded).length;
  const staleCount = realTabs.filter(isStaleTab).length;
  const hasGroups  = openTabs.some(t => t.groupId !== -1);
  const multi      = domainGroups.filter(g => g.tabs.length >= 2).length;
  const plural     = (n, word) => `${n} ${word}${n !== 1 ? 's' : ''}`;

  showMenu(anchorEl, [
    menuItem('apply-tab-groups', ICONS.groups, `Organize into Chrome tab groups (${plural(multi, 'group')})`),
    hasGroups ? menuItem('remove-tab-groups', ICONS.groups, 'Remove Chrome tab groups') : '',
    menuItem('merge-all-windows', ICONS.merge, 'Merge all windows &amp; sort'),
    awakeCount > 0 ? menuItem('sleep-all-tabs', ICONS.moon, `Sleep ${plural(awakeCount, 'tab')}`) : '',
    staleCount > 0 ? menuItem('close-stale-tabs', ICONS.clock, `Close ${plural(staleCount, 'tab')} idle ${settings.staleDays}d+`) : '',
    menuItem('park-all-windows', ICONS.archive, 'Park everything &amp; close (end of day)'),
    '<div class="card-menu-divider" role="separator"></div>',
    menuItem('open-settings', ICONS.gear, 'Settings…'),
  ].join(''));
}

/* ----------------------------------------------------------------
   IDLE TABS — not looked at in settings.staleDays
   ---------------------------------------------------------------- */

function isStaleTab(tab) {
  return !tab.active && !tab.pinned && !!tab.lastAccessed
    && (Date.now() - tab.lastAccessed) >= settings.staleDays * DAY_MS;
}

/* ----------------------------------------------------------------
   SEARCH PALETTE — ⌘K / Ctrl+K or "/" pops up a quick switcher
   ---------------------------------------------------------------- */

const PALETTE_MAX_RESULTS = 60;

// Saved / parked / recently closed tabs, loaded when the palette opens
let paletteExtras = [];

/**
 * PALETTE_COMMANDS — what "> …" in the palette can run. Each one is the
 * same data-action a button would trigger (see handleAction in events.js).
 */
const PALETTE_COMMANDS = [
  { action: 'close-all-extras',    label: 'Close duplicate tabs',            keywords: 'extras dedupe' },
  { action: 'sleep-all-tabs',      label: 'Sleep all tabs',                  keywords: 'memory discard free' },
  { action: 'close-stale-tabs',    label: 'Close idle tabs',                 keywords: 'stale old' },
  { action: 'merge-all-windows',   label: 'Merge all windows & sort',        keywords: 'combine' },
  { action: 'apply-tab-groups',    label: 'Organize into Chrome tab groups', keywords: 'native group color' },
  { action: 'remove-tab-groups',   label: 'Remove Chrome tab groups',        keywords: 'ungroup' },
  { action: 'park-all-windows',    label: 'Park everything & close',         keywords: 'end of day session save' },
  { action: 'set-grouping-mode',   label: 'Group by domain',                 keywords: 'sites view', data: { mode: 'domain' } },
  { action: 'set-grouping-mode',   label: 'Group by topic (Gemini Nano)',    keywords: 'ai view', data: { mode: 'topic' } },
  { action: 'regroup-topics',      label: 'Regroup topics',                  keywords: 'ai refresh' },
  { action: 'open-settings',       label: 'Settings',                        keywords: 'preferences dark theme' },
  { action: 'close-all-open-tabs', label: 'Close all tabs',                  keywords: 'everything' },
];

function isPaletteOpen() {
  const palette = document.getElementById('palette');
  return !!palette && !palette.hidden;
}

/** Card-style display title for any tab-like { url, title }. */
function getPaletteLabel(url, title) {
  let hostname = '';
  try { hostname = new URL(url).hostname.replace(/^www\./, ''); } catch {}
  const cleaned = cleanTitle(smartTitle(stripTitleNoise(title || ''), url), hostname) || url;
  // Same display as the cards: "owner/repo — description", paper titles without "[id]"
  const parts = getTitleParts(cleaned, url);
  return { label: parts.secondary ? `${parts.primary} — ${parts.secondary}` : parts.primary, hostname };
}

/**
 * getOpenTabItems()
 *
 * Every open tab once, in card order, with the text we match against.
 */
function getOpenTabItems() {
  const items = [];
  const seen = new Set();
  for (const group of domainGroups) {
    const groupLabel = getGroupLabel(group);
    for (const tab of group.tabs) {
      if (seen.has(tab.id)) continue;
      seen.add(tab.id);
      const { label, hostname } = getPaletteLabel(tab.url, tab.title);
      items.push({
        kind: 'open',
        tab,
        url: tab.url,
        favIconUrl: tab.favIconUrl,
        label,
        meta: hostname && hostname !== groupLabel ? `${groupLabel} · ${hostname}` : groupLabel,
        haystack: `${tab.title || ''} ${label} ${tab.url || ''} ${groupLabel}`.toLowerCase(),
      });
    }
  }
  return items;
}

/**
 * loadPaletteExtras()
 *
 * Tabs that aren't open but are worth finding: saved for later, parked,
 * and recently closed. Anything that's open right now is left out.
 */
async function loadPaletteExtras() {
  // Live list: openTabs may lag behind a tab that was just closed
  const openUrls = new Set((await chrome.tabs.query({})).map(t => t.url));
  const extras = [];
  const add = (kind, url, title, favIconUrl, meta, extra = {}) => {
    if (!url || openUrls.has(url) || isTabOutPageUrl(url)) return;
    openUrls.add(url);
    const { label } = getPaletteLabel(url, title);
    extras.push({ kind, url, favIconUrl, label, meta, haystack: `${title || ''} ${label} ${url} ${meta}`.toLowerCase(), ...extra });
  };

  try {
    const { active, archived } = await getSavedTabs();
    for (const item of [...active, ...archived]) add('saved', item.url, item.title, item.favIconUrl, item.completed ? 'Archive' : 'Saved for later');
    for (const entry of await getLocalStorageValue('parked', [])) {
      for (const tab of entry.tabs) add('parked', tab.url, tab.title, tab.favIconUrl, `Parked · ${entry.label}`);
    }
    const sessions = await chrome.sessions.getRecentlyClosed({ maxResults: chrome.sessions.MAX_SESSION_RESULTS });
    for (const session of sessions) {
      for (const tab of session.tab ? [session.tab] : (session.window?.tabs || [])) {
        add('closed', tab.url, tab.title, tab.favIconUrl, 'Recently closed', { sessionId: tab.sessionId });
      }
    }
  } catch (err) {
    console.warn('[tab-out] Could not load palette extras:', err);
  }
  paletteExtras = extras;
}

/** "> query" lists commands instead of tabs. */
function getCommandItems(query) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  return PALETTE_COMMANDS
    .filter(cmd => terms.every(t => `${cmd.label} ${cmd.keywords}`.toLowerCase().includes(t)))
    .map(cmd => ({ kind: 'command', command: cmd, label: cmd.label, meta: 'Command' }));
}

/**
 * renderPalette()
 *
 * Filters by every word of the query (title, URL or group name) and paints
 * the result list. Open tabs come first; saved, parked and recently closed
 * tabs follow once you type something. "> …" switches to commands.
 */
function renderPalette() {
  const list = document.getElementById('paletteResults');
  const meta = document.getElementById('paletteMeta');
  if (!list) return;

  const query = tabSearchQuery.trim();
  const commandMode = query.startsWith('>');
  let matches;
  if (commandMode) {
    matches = getCommandItems(query.slice(1));
  } else {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    const pool = terms.length > 0 ? [...getOpenTabItems(), ...paletteExtras] : getOpenTabItems();
    matches = pool.filter(item => terms.every(t => item.haystack.includes(t)));
  }
  paletteResults = matches.slice(0, PALETTE_MAX_RESULTS);
  tabSearchIndex = Math.min(Math.max(tabSearchIndex, 0), Math.max(paletteResults.length - 1, 0));

  list.innerHTML = paletteResults.map((item, i) => {
    const icon = item.kind === 'command'
      ? `<span class="palette-command-icon">›</span>`
      : renderFavicon(item.url, item.favIconUrl, item.label);
    return `<div class="palette-item palette-kind-${item.kind}${i === tabSearchIndex ? ' is-selected' : ''}" role="option" aria-selected="${i === tabSearchIndex}" data-action="palette-open" data-index="${i}">
        ${icon}
        <span class="palette-item-title">${escapeHtml(item.label)}</span>
        <span class="palette-item-meta">${escapeHtml(item.meta)}</span>
      </div>`;
  }).join('') || `<div class="palette-empty">${commandMode ? 'No matching commands' : `Nothing matches “${escapeHtml(query)}”`}</div>`;

  list.querySelector('.palette-item.is-selected')?.scrollIntoView({ block: 'nearest' });
  if (meta) {
    const noun = commandMode ? 'command' : 'result';
    meta.textContent = matches.length > paletteResults.length
      ? `${paletteResults.length} of ${matches.length}`
      : `${matches.length} ${noun}${matches.length !== 1 ? 's' : ''}`;
  }
}

function openPalette() {
  const palette = document.getElementById('palette');
  const input = document.getElementById('paletteInput');
  if (!palette || !input) return;
  hideCardMenu();
  closeSettings();
  palette.hidden = false;
  input.value = tabSearchQuery;
  input.focus();
  input.select();
  renderPalette();
  loadPaletteExtras().then(() => { if (isPaletteOpen()) renderPalette(); });
}

function closePalette() {
  const palette = document.getElementById('palette');
  if (!palette || palette.hidden) return;
  palette.hidden = true;
  tabSearchQuery = '';
  tabSearchIndex = 0;
  // A hidden input can keep focus and swallow the next "/" or ⌘K
  const input = document.getElementById('paletteInput');
  if (input) {
    input.value = '';
    input.blur();
  }
}

/**
 * openPaletteResult(index)
 *
 * Open tab -> switch to it. Recently closed -> restore it (with history).
 * Saved / parked -> open it in a new tab. Command -> run it.
 */
async function openPaletteResult(index) {
  const item = paletteResults[index];
  if (!item) return;
  closePalette();

  if (item.kind === 'command') {
    const el = document.createElement('button');
    el.dataset.action = item.command.action;
    Object.assign(el.dataset, item.command.data || {});
    await handleAction(item.command.action, el);
    return;
  }
  if (item.kind === 'open') {
    await focusTab(item.url, item.tab.id);
    return;
  }
  if (item.kind === 'closed' && item.sessionId) {
    try {
      await chrome.sessions.restore(item.sessionId);
      return;
    } catch {}
  }
  await chrome.tabs.create({ url: item.url, active: true });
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
   SETTINGS DIALOG
   ---------------------------------------------------------------- */

function isSettingsOpen() {
  const dialog = document.getElementById('settings');
  return !!dialog && !dialog.hidden;
}

/**
 * renderSettingsForm()
 *
 * Copies the current settings into the form controls (data-setting="key").
 */
async function renderSettingsForm() {
  for (const el of document.querySelectorAll('#settings [data-setting]')) {
    const value = settings[el.dataset.setting];
    if (el.type === 'radio') el.checked = el.value === String(value);
    else if (el.type === 'checkbox') el.checked = !!value;
    else el.value = String(value);
  }

  const hint = document.getElementById('shortcutHint');
  if (hint && chrome.commands?.getAll) {
    try {
      const command = (await chrome.commands.getAll()).find(c => c.name === 'open-search');
      hint.textContent = command?.shortcut
        ? `${command.shortcut} opens Tab Out search from any tab`
        : 'No shortcut set yet';
    } catch {}
  }
}

function openSettings() {
  const dialog = document.getElementById('settings');
  if (!dialog) return;
  hideCardMenu();
  closePalette();
  dialog.hidden = false;
  renderSettingsForm();
  dialog.querySelector('[data-setting]')?.focus();
}

function closeSettings() {
  const dialog = document.getElementById('settings');
  if (!dialog || dialog.hidden) return;
  dialog.hidden = true;
  document.activeElement?.blur?.();
}

/** Reads one control back into a settings value of the right type. */
function readSettingControl(el) {
  if (el.type === 'checkbox') return el.checked;
  if (el.dataset.type === 'number') return Number(el.value);
  return el.value;
}

