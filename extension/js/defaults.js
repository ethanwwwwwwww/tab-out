/* Tab Out — defaults.js
   Settings defaults. Loaded first by index.html and via importScripts()
   by background.js, so both read settings the same way. */

'use strict';

const DEFAULT_SETTINGS = Object.freeze({
  theme: 'system',             // 'system' | 'light' | 'dark'
  staleDays: 7,                // tabs not viewed for this many days count as idle
  autoSleepHours: 0,           // 0 = off; otherwise sleep tabs idle this many hours
  duplicateOpen: 'off',        // 'off' | 'switch' -- opening a page that's already open
  foldSingleTabDomains: true,  // single-tab sites share one "Other sites" card
  tabsPerCard: 8,              // rows before "+N more"
  sound: true,
  confetti: true,
});

/**
 * mergeSettings(stored)
 *
 * Defaults overlaid with stored values of the right type, so a stale or
 * hand-edited storage entry can't break the page.
 */
function mergeSettings(stored) {
  const merged = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (stored && typeof stored[key] === typeof DEFAULT_SETTINGS[key]) merged[key] = stored[key];
  }
  return merged;
}
