import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { launch, sleep } from './helpers.mjs';

let h;
afterEach(() => h?.close());

const card = (page, name) => page.locator('.mission-card', { has: page.locator('.mission-name', { hasText: name }) });

test('close a group, then undo brings the tabs back', async () => {
  h = await launch();
  await h.openTabs(['foo.com/a', 'foo.com/b', 'bar.io/c']);
  const page = await h.dashboard();
  const before = await h.tabUrls();

  await card(page, 'Foo').locator('[data-action="close-domain-tabs"]').click();
  await sleep(500);
  assert.deepEqual((await h.tabUrls()).filter(u => u.startsWith('foo.com')), []);
  assert.match(await page.textContent('#toastText'), /Closed 2 tabs from Foo/);

  await page.click('#toastUndo');
  await sleep(1000);
  assert.deepEqual(await h.tabUrls(), before);
  assert.deepEqual(h.errors, []);
});

test('move a group to a new window', async () => {
  h = await launch();
  await h.openTabs(['foo.com/a', 'foo.com/b', 'bar.io/c']);
  const page = await h.dashboard();
  await card(page, 'Foo').locator('[data-action="move-domain-to-window"]').click();
  await sleep(600);
  const windows = await h.sw.evaluate(() => chrome.windows.getAll({ populate: true }));
  const fooWindow = windows.find(w => w.tabs.every(t => t.url.includes('foo.com')));
  assert.ok(fooWindow, 'a window holding only foo.com tabs');
  assert.equal(fooWindow.tabs.length, 2);
});

test('close all extras keeps one of each URL and one Tab Out page', async () => {
  h = await launch();
  await h.openTabs(['foo.com/a', 'foo.com/a', 'foo.com/a', 'bar.io/b', 'bar.io/b', 'qux.org/c']);
  await h.sw.evaluate(async id => {
    await chrome.windows.create({ url: 'http://bar.io/b' });
    await chrome.tabs.create({ url: `chrome-extension://${id}/index.html`, active: false });
  }, h.extensionId);
  const page = await h.dashboard();

  assert.match(await page.textContent('[data-action="close-all-extras"]'), /Close 5 extras/);
  await page.click('[data-action="close-all-extras"]');
  await sleep(700);
  assert.deepEqual(await h.tabUrls(), ['TABOUT', 'bar.io/b', 'foo.com/a', 'qux.org/c']);
  assert.equal(await page.$('[data-action="close-all-extras"]'), null);
});

test('sleep all skips each window\'s visible tab', async () => {
  h = await launch();
  await h.openTabs(['foo.com/a', 'bar.io/b', 'qux.org/c']);
  const page = await h.dashboard();
  const tabs = await h.sw.evaluate(() => chrome.tabs.query({}));
  const expected = tabs.filter(t => !t.active && t.url.startsWith('http')).map(t => t.id).sort();

  await page.click('[data-action="open-header-menu"]');
  await page.click('#cardMenu [data-action="sleep-all-tabs"]');
  await sleep(400);
  const discarded = (await page.evaluate(() => window.__discarded)).sort();
  assert.deepEqual(discarded, expected);
});

test('card menu: copy links, park the group, reopen it', async () => {
  h = await launch({ titles: { 'foo.com/a': 'Foo [A]', 'foo.com/b': 'Foo B' } });
  await h.ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
  await h.openTabs(['foo.com/a', 'foo.com/b', 'bar.io/c']);
  const page = await h.dashboard();
  const foo = card(page, 'Foo');

  await foo.hover();
  await foo.locator('[data-action="open-card-menu"]').click();
  await page.click('#cardMenu [data-action="copy-group-links"]');
  const md = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(md, '- [Foo \\[A\\]](http://foo.com/a)\n- [Foo B](http://foo.com/b)');

  await foo.locator('[data-action="open-card-menu"]').click();
  await page.click('#cardMenu [data-action="park-group"]');
  await sleep(600);
  assert.deepEqual((await h.tabUrls()).filter(u => u.startsWith('foo.com')), []);
  assert.match(await page.innerText('#parkedList'), /Foo[\s\S]*2 tabs/);

  await page.click('[data-action="restore-parked"]');
  await sleep(800);
  const windows = await h.sw.evaluate(() => chrome.windows.getAll({ populate: true }));
  assert.ok(windows.some(w => w.tabs.length === 2 && w.tabs.every(t => t.url.includes('foo.com'))));
  assert.deepEqual(h.errors, []);
});

test('organize cards into Chrome tab groups, then remove them', async () => {
  h = await launch();
  await h.openTabs(['foo.com/a', 'foo.com/b', 'bar.io/c', 'bar.io/d', 'solo.dev/e']);
  await h.sw.evaluate(() => chrome.windows.create({ url: 'http://foo.com/z' }));   // another window
  const page = await h.dashboard();

  await page.click('[data-action="open-header-menu"]');
  await page.click('#cardMenu [data-action="apply-tab-groups"]');
  await sleep(800);
  const groups = await h.sw.evaluate(async () => {
    const groups = await chrome.tabGroups.query({});
    const tabs = await chrome.tabs.query({});
    return groups.map(g => ({ title: g.title, windowId: g.windowId, tabs: tabs.filter(t => t.groupId === g.id).map(t => t.url) }));
  });
  assert.deepEqual(groups.map(g => g.title).sort(), ['Bar', 'Foo']);
  assert.equal(groups.find(g => g.title === 'Foo').tabs.length, 3, 'tab from the other window joins its group');
  assert.equal(new Set(groups.map(g => g.windowId)).size, 1);

  await page.click('[data-action="open-header-menu"]');
  await page.click('#cardMenu [data-action="remove-tab-groups"]');
  await sleep(500);
  assert.equal((await h.sw.evaluate(() => chrome.tabGroups.query({}))).length, 0);
  assert.deepEqual(h.errors, []);
});

test('park everything keeps windows apart and restores them', async () => {
  h = await launch();
  await h.openTabs(['foo.com/a', 'bar.io/b']);
  await h.sw.evaluate(() => chrome.windows.create({ url: ['http://qux.org/c', 'http://qux.org/d'] }));
  const page = await h.dashboard();

  await page.click('[data-action="open-header-menu"]');
  await page.click('#cardMenu [data-action="park-all-windows"]');
  await sleep(800);
  assert.deepEqual(await h.tabUrls(), ['TABOUT']);
  assert.match(await page.innerText('#parkedList'), /Session[\s\S]*2 windows · 4 tabs/);

  await page.click('[data-action="restore-parked"]');
  await sleep(1200);
  const windows = await h.sw.evaluate(() => chrome.windows.getAll({ populate: true }));
  const restored = windows.map(w => w.tabs.map(t => t.url.replace('http://', '')).sort().join(',')).sort();
  assert.ok(restored.includes('bar.io/b,foo.com/a'), restored.join(' | '));
  assert.ok(restored.includes('qux.org/c,qux.org/d'), restored.join(' | '));
  assert.deepEqual(h.errors, []);
});
