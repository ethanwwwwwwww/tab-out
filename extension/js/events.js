/* Tab Out — events.js
   Event handlers (one delegated click listener, keyboard, chrome events) and startup. */

'use strict';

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
  if (action !== 'open-card-menu' && action !== 'open-header-menu') hideCardMenu();
  if (!actionEl) return;
  await handleAction(action, actionEl, e);
});

/**
 * handleAction(action, actionEl, e)
 *
 * Runs one data-action. Called by the click listener, and by palette
 * commands with a detached element carrying the same data-* attributes.
 */
async function handleAction(action, actionEl, e = null) {
  // ---- Settings ----
  if (action === 'open-settings') {
    openSettings();
    return;
  }

  if (action === 'close-settings') {
    closeSettings();
    return;
  }

  if (action === 'open-shortcut-settings') {
    await chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
    return;
  }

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
    e?.stopPropagation();
    const isOpen = actionEl.getAttribute('aria-expanded') === 'true';
    hideCardMenu();
    if (!isOpen) showCardMenu(actionEl);
    return;
  }

  if (action === 'open-header-menu') {
    e?.stopPropagation();
    const isOpen = actionEl.getAttribute('aria-expanded') === 'true';
    hideCardMenu();
    if (!isOpen) showHeaderMenu(actionEl);
    return;
  }

  // ---- Chrome tab groups ----
  if (action === 'apply-tab-groups') {
    const created = await applyChromeTabGroups(domainGroups);
    showToast(created > 0
      ? `Created ${created} Chrome tab group${created !== 1 ? 's' : ''} in this window`
      : 'No cards with 2+ tabs to group');
    await renderDashboard();
    return;
  }

  if (action === 'remove-tab-groups') {
    const ungrouped = await removeChromeTabGroups();
    showToast(`Ungrouped ${ungrouped} tab${ungrouped !== 1 ? 's' : ''}`);
    await renderDashboard();
    return;
  }

  // ---- End of day: park every window ----
  if (action === 'park-all-windows') {
    const { tabCount, windowCount } = await parkAllWindows();
    if (tabCount > 0) {
      celebrateClose(null);
      showToast(`Parked ${tabCount} tab${tabCount !== 1 ? 's' : ''} from ${windowCount} window${windowCount !== 1 ? 's' : ''}. See you tomorrow.`);
    }
    await renderDashboard();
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
    e?.stopPropagation(); // don't trigger parent chip's focus-tab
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
    e?.stopPropagation();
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
}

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

// ---- Settings form ----
document.addEventListener('change', async (e) => {
  const el = e.target.closest?.('#settings [data-setting]');
  if (!el) return;
  await saveSettings({ [el.dataset.setting]: readSettingControl(el) });
  await renderDashboard();
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && isSettingsOpen()) {
    e.preventDefault();
    closeSettings();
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
    if (item?.kind !== 'open') return;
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
  const inField = e.target.closest?.('input, textarea, select, [contenteditable="true"]');
  if (inField || isSettingsOpen()) return;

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
  if (changes.settings) {
    settings = mergeSettings(changes.settings.newValue);
    applyTheme();
  }
  if (changes.groupingMode) groupingMode = changes.groupingMode.newValue || 'domain';
  if (changes.deferred || changes.parked || changes.topicCache || changes.groupingMode || changes.settings) scheduleRender();
});

// Keyboard command from background.js ("Search from any tab")
chrome.runtime.onMessage.addListener(async (message) => {
  if (message?.type !== 'open-palette') return;
  const self = await chrome.tabs.getCurrent().catch(() => null);
  if (self && self.id === message.tabId) openPalette();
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
    await loadSettings();
    groupingMode = await getLocalStorageValue('groupingMode', 'domain');
    topicCache   = await getLocalStorageValue('topicCache', null);
    await renderDashboard();
    // Opened by the "Search from any tab" shortcut
    if (location.hash === '#search') {
      history.replaceState(null, '', location.pathname);
      openPalette();
    }
  } finally {
    revealAppShell();
  }
})();
