import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { launch, sleep } from './helpers.mjs';

let h, page;
const state = () => page.evaluate(() => ({
  open: !document.getElementById('palette').hidden,
  focused: document.activeElement?.id,
  items: [...document.querySelectorAll('.palette-item')].map(e => ({
    selected: e.classList.contains('is-selected'),
    text: e.innerText.replace(/\s+/g, ' ').trim(),
  })),
}));

before(async () => {
  h = await launch({ titles: {
    'arxiv.org/abs/2212.10560': '[2212.10560] Self-Instruct',
    'arxiv.org/abs/2608.27454': '[2608.27454] WikiSkill',
    'bar.io/trip': 'Kyoto trip itinerary',
    'foo.com/r': 'Best pasta recipe',
  } });
  await h.openTabs(['arxiv.org/abs/2212.10560', 'arxiv.org/abs/2608.27454', 'bar.io/trip', 'foo.com/r']);
  page = await h.dashboard();
});
after(() => h.close());

test('hidden until ⌘K, then lists every tab', async () => {
  assert.equal((await state()).open, false);
  await page.keyboard.press('Meta+k');
  const s = await state();
  assert.equal(s.open, true);
  assert.equal(s.focused, 'paletteInput');
  assert.equal(s.items.length, 4);
});

test('filters, moves the selection and closes the selected tab', async () => {
  await page.keyboard.type('arxiv');
  await page.keyboard.press('ArrowDown');
  let s = await state();
  assert.deepEqual(s.items.map(i => i.selected), [false, true]);
  assert.ok(s.items[0].text.startsWith('Self-Instruct'), 'titles drop the [id] prefix');

  await page.keyboard.press('Meta+Backspace');
  await sleep(600);
  s = await state();
  assert.equal(s.open, true);
  assert.equal(s.items.length, 1);
  assert.ok(!(await h.tabUrls()).includes('arxiv.org/abs/2608.27454'));
});

test('Esc closes; "/" reopens; Enter jumps to the tab', async () => {
  await page.keyboard.press('Escape');
  assert.equal((await state()).open, false);
  await page.keyboard.press('/');
  await page.keyboard.type('kyoto');
  await page.keyboard.press('Enter');
  await sleep(800);
  assert.equal((await state()).open, false);
  const active = await h.sw.evaluate(() => chrome.tabs.query({ active: true }));
  assert.ok(active.some(t => t.url === 'http://bar.io/trip'));
});

test('clicking the backdrop closes it', async () => {
  await page.bringToFront();
  await page.keyboard.press('Meta+k');
  await page.mouse.click(20, 980);
  assert.equal((await state()).open, false);
  assert.deepEqual(h.errors, []);
});
