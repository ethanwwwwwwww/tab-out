import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { launch, sleep } from './helpers.mjs';

const TITLES = {
  'arxiv.org/abs/2212.10560': '[2212.10560] Self-Instruct',
  'alphaxiv.org/abs/2608.27454': 'WikiSkill: Compiling Agent Skills | alphaXiv',
  'foo.com/recipe': 'Best pasta recipe',
  'bar.io/trip': 'Kyoto trip itinerary',
  'x.com/home': 'Home / X',
};

let h;
afterEach(() => h?.close());

test('groups tabs by topic with Gemini Nano and remembers the mode', async () => {
  h = await launch({ titles: TITLES, nano: 'available' });
  await h.openTabs(Object.keys(TITLES));
  const page = await h.dashboard();

  await page.click('[data-action="set-grouping-mode"][data-mode="topic"]');
  await sleep(800);
  const names = (await h.cards(page)).map(c => c.name);
  assert.deepEqual(names, ['Homepages', 'Agent Research', 'Life Admin']);

  const [{ text }] = await page.evaluate(() => window.__prompts);
  assert.ok(!text.includes('x.com/home'), 'homepages are not sent to the model');
  assert.ok(text.includes('WikiSkill: Compiling Agent Skills (alphaxiv.org'), 'titles are cleaned');
  assert.ok(!text.includes('[2212.10560]'));

  await page.reload();
  await sleep(800);
  assert.equal((await page.textContent('.mode-toggle-btn.is-active')).trim(), 'Topics');
  assert.deepEqual(h.errors, []);
});

test('explains when Gemini Nano is unavailable', async () => {
  h = await launch({ titles: TITLES, nano: 'unavailable' });
  await h.openTabs(Object.keys(TITLES));
  const page = await h.dashboard();
  await page.click('[data-action="set-grouping-mode"][data-mode="topic"]');
  await sleep(300);
  assert.match(await page.textContent('#toastText'), /isn't available/);
  assert.equal((await page.textContent('.mode-toggle-btn.is-active')).trim(), 'Domains');
});
