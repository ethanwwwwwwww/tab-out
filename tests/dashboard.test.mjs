import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { launch } from './helpers.mjs';

const TITLES = {
  'arxiv.org/abs/2212.10560': '[2212.10560] Self-Instruct: Aligning Language Models',
  'alphaxiv.org/abs/2608.27454': 'WikiSkill: Compiling Agent Skills | alphaXiv',
  'huggingface.co/papers/2609.01234': 'Paper page - Prime Agent: A Self-Improving RLM Harness',
  'news.ycombinator.com/a': 'HN A',
  'news.ycombinator.com/b': 'HN B',
  'foo.com/recipe': 'Best pasta recipe',
  'bar.io/trip': 'Kyoto trip itinerary',
  'qux.org/w': 'Weather',
  'x.com/home': 'Home / X',
};

let h, page;
before(async () => {
  h = await launch({ titles: TITLES });
  await h.openTabs(Object.keys(TITLES));
  page = await h.dashboard();
});
after(() => h.close());

test('groups paper sites, folds single-tab domains, keeps homepages first', async () => {
  const cards = await h.cards(page);
  const names = cards.map(c => c.name);
  assert.equal(names[0], 'Homepages');
  assert.ok(names.includes('Papers'));
  assert.ok(names.includes('Hacker News'));
  assert.equal(names.at(-1), 'Other sites');
  const other = cards.find(c => c.name === 'Other sites');
  assert.ok(other.rows.some(r => r.includes('Kyoto trip itinerary') && r.includes('bar.io')));
});

test('paper titles drop site noise and show the paper id', async () => {
  const papers = (await h.cards(page)).find(c => c.name === 'Papers');
  assert.ok(papers.rows.some(r => r.startsWith('Self-Instruct') && r.includes('2212.10560')));
  assert.ok(papers.rows.some(r => r.startsWith('WikiSkill: Compiling Agent Skills') && !r.includes('alphaXiv')));
  assert.ok(papers.rows.some(r => r.startsWith('Prime Agent') && !r.includes('Paper page')));
});

test('GitHub titles split into repo and description', async () => {
  const parts = await page.evaluate(() => [
    getTitleParts('GitHub - openai/agents: A lightweight framework', 'https://github.com/openai/agents'),
    getTitleParts('openai/agents PR #12', 'https://github.com/openai/agents/pull/12'),
    getTitleParts('Some blog', 'https://example.com/post'),
  ]);
  assert.deepEqual(parts[0], { primary: 'openai/agents', secondary: 'A lightweight framework', tag: '' });
  assert.deepEqual(parts[1], { primary: 'openai/agents', secondary: 'PR #12', tag: '' });
  assert.deepEqual(parts[2], { primary: 'Some blog', secondary: '', tag: '' });
});

test('masonry gives every card a row span', async () => {
  const spans = await page.$$eval('.mission-card', els => els.map(e => e.style.gridRowEnd));
  assert.ok(spans.length > 0 && spans.every(s => /^span \d+$/.test(s)));
});

test('no page errors', () => assert.deepEqual(h.errors, []));
