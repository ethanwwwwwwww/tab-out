import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, sleep } from './helpers.mjs';

let h, page;
const URLS = ['foo.com/1', 'foo.com/2', 'foo.com/3', 'foo.com/4', 'foo.com/5', 'foo.com/6', 'a.com/x', 'b.com/y', 'c.com/z'];

before(async () => {
  h = await launch();
  await h.openTabs(URLS);
  page = await h.dashboard();
});
after(() => h.close());

const setControl = async (selector, value) => {
  await page.selectOption(`#settings ${selector}`, String(value));
  await sleep(300);
};

test('gear opens settings with current values; Esc closes', async () => {
  await page.click('[data-action="open-settings"]');
  assert.equal(await page.isVisible('#settings'), true);
  assert.equal(await page.isChecked('#settings input[value="system"]'), true);
  assert.equal(await page.inputValue('#settings [data-setting="staleDays"]'), '7');
  await page.keyboard.press('Escape');
  assert.equal(await page.isVisible('#settings'), false);
});

test('dark theme applies, survives reload, and paints a dark background', async () => {
  await page.click('[data-action="open-settings"]');
  await page.click('#settings input[value="dark"] + span');
  await sleep(300);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.reload();
  await page.waitForSelector('#openTabsSection', { state: 'visible' });
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  assert.equal(bg, 'rgb(25, 23, 21)');
  await page.screenshot({ path: process.env.SCREENSHOT_DIR ? `${process.env.SCREENSHOT_DIR}/dark.png` : '/dev/null', fullPage: true }).catch(() => {});
});

test('tabs per card and single-tab folding change the layout', async () => {
  await page.click('[data-action="open-settings"]');
  await setControl('[data-setting="tabsPerCard"]', 5);
  const overflow = await page.textContent('.mission-card .page-chip-overflow');
  assert.match(overflow, /\+1 more/);

  assert.ok((await h.cards(page)).some(c => c.name === 'Other sites'));
  await page.click('#settings [data-setting="foldSingleTabDomains"]');
  await sleep(300);
  assert.ok(!(await h.cards(page)).some(c => c.name === 'Other sites'));
});

test('settings are stored for the background worker too', async () => {
  await setControl('[data-setting="autoSleepHours"]', 4);
  const stored = await h.sw.evaluate(() => chrome.storage.local.get('settings'));
  assert.equal(stored.settings.autoSleepHours, 4);
  assert.equal(stored.settings.tabsPerCard, 5);
  assert.equal(stored.settings.theme, 'dark');
  assert.deepEqual(h.errors, []);
});
