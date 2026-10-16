import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { launch, sleep } from './helpers.mjs';

let h;
afterEach(() => h?.close());

const setSettings = (h, patch) => h.sw.evaluate(p => chrome.storage.local.set({ settings: p }), patch);

test('"Search from any tab" opens Tab Out with the palette', async () => {
  h = await launch();
  await h.openTabs(['foo.com/a', 'bar.io/b']);
  await h.sw.evaluate(() => openSearchPalette());   // what the keyboard command runs
  await sleep(1500);
  const page = h.ctx.pages().find(p => p.url().startsWith(h.dashboardUrl));
  assert.ok(page, 'a dashboard tab was opened');
  assert.equal(await page.evaluate(() => !document.getElementById('palette').hidden), true);
  assert.equal(new URL(page.url()).hash, '', '#search is cleaned up');

  // Second time: reuses the open dashboard instead of opening another
  await page.keyboard.press('Escape');
  await h.sw.evaluate(() => openSearchPalette());
  await sleep(600);
  assert.equal(h.ctx.pages().filter(p => p.url().startsWith(h.dashboardUrl)).length, 1);
  assert.equal(await page.evaluate(() => !document.getElementById('palette').hidden), true);
});

test('auto-sleep discards only tabs idle longer than the setting', async () => {
  h = await launch();
  await h.openTabs(['foo.com/a', 'bar.io/b', 'qux.org/c']);
  const result = await h.sw.evaluate(async () => {
    const discarded = [];
    const realDiscard = chrome.tabs.discard;
    chrome.tabs.discard = async id => { discarded.push(id); };   // a real discard drops Playwright
    try {
      await chrome.storage.local.set({ settings: { autoSleepHours: 1 } });
      const before = await sleepIdleTabs();                       // everything was just used
      const realNow = Date.now;
      Date.now = () => realNow() + 2 * 60 * 60 * 1000;            // two hours later
      const later = await sleepIdleTabs();
      Date.now = realNow;
      const tabs = await chrome.tabs.query({});
      return { before, later, discardedUrls: tabs.filter(t => discarded.includes(t.id)).map(t => t.url), active: tabs.filter(t => t.active).map(t => t.url) };
    } finally {
      chrome.tabs.discard = realDiscard;
    }
  });
  assert.equal(result.before, 0);
  assert.equal(result.later, 2);
  assert.ok(result.discardedUrls.every(u => !result.active.includes(u)), 'visible tabs are never slept');
});

test('opening an already-open page switches to it when enabled', async () => {
  h = await launch();
  await h.openTabs(['foo.com/a', 'bar.io/b']);
  await h.sw.evaluate(() => { ignoreDuplicatesUntil = 0; });

  // Off by default: the duplicate stays
  await h.sw.evaluate(() => chrome.tabs.create({ url: 'http://foo.com/a' }));
  await sleep(1000);
  assert.equal((await h.tabUrls()).filter(u => u === 'foo.com/a').length, 2);

  await setSettings(h, { duplicateOpen: 'switch' });
  await h.sw.evaluate(() => chrome.tabs.create({ url: 'http://bar.io/b' }));
  await sleep(1000);
  assert.equal((await h.tabUrls()).filter(u => u === 'bar.io/b').length, 1);
  const active = await h.sw.evaluate(() => chrome.tabs.query({ active: true, lastFocusedWindow: true }));
  assert.equal(active[0].url, 'http://bar.io/b');
});
