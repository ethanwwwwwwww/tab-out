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
  // A hidden input can keep focus and swallow the next "/" or ⌘K
  const input = document.getElementById('paletteInput');
  if (input) {
    input.value = '';
    input.blur();
  }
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

