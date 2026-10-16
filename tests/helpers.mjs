// Test harness: launches Chromium with the unpacked extension, serves fake
// web pages for any hostname, and opens the Tab Out dashboard.
import { chromium } from 'playwright';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const EXTENSION_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../extension');

/**
 * launch({ titles, mockDiscard, nano })
 *
 * titles      { 'host/path': 'Page title' } -- pages answer with these titles
 * mockDiscard record chrome.tabs.discard calls instead of discarding
 *             (a real discard tears down Playwright's connection)
 * nano        install a fake LanguageModel: 'available' | 'unavailable' | null
 */
export async function launch({ titles = {}, mockDiscard = true, nano = null, viewport = { width: 1400, height: 1000 } } = {}) {
  const server = http.createServer((req, res) => {
    const key = `${req.headers.host}${req.url}`.replace(/^www\./, '');
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(`<title>${titles[key] || key}</title><h1>${key}</h1>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  const ctx = await chromium.launchPersistentContext('', {
    // The default headless shell can't load extensions; full Chromium can
    channel: 'chromium',
    headless: true,
    viewport,
    args: [
      `--disable-extensions-except=${EXTENSION_DIR}`,
      `--load-extension=${EXTENSION_DIR}`,
      `--host-resolver-rules=MAP * 127.0.0.1:${port}`,
    ],
  });

  await ctx.addInitScript(({ mockDiscard, nano }) => {
    if (!location.href.startsWith('chrome-extension://')) return;
    if (mockDiscard && globalThis.chrome?.tabs) {
      window.__discarded = [];
      chrome.tabs.discard = async id => { window.__discarded.push(id); return { id }; };
    }
    if (nano) {
      window.__prompts = [];
      window.LanguageModel = {
        availability: async () => nano,
        create: async opts => ({
          contextWindow: 9000,
          contextUsage: 50,
          measureContextUsage: async text => Math.ceil(text.length / 4),
          prompt: async text => {
            window.__prompts.push({ system: opts.initialPrompts?.[0]?.content, text });
            // Fake model: anything mentioning agents/papers is "Agent Research"
            const ai = [], other = [];
            for (const line of text.split('\n')) {
              const m = line.match(/^(\d+)\. /);
              if (m) (/agent|instruct|skill|paper/i.test(line) ? ai : other).push(Number(m[1]));
            }
            return JSON.stringify({ groups: [{ name: 'Agent Research', tabs: ai }, { name: 'Life Admin', tabs: other }] });
          },
          destroy() {},
        }),
      };
    }
  }, { mockDiscard, nano });

  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const extensionId = new URL(sw.url()).host;
  const errors = [];

  const h = {
    ctx, sw, extensionId, errors,
    dashboardUrl: `chrome-extension://${extensionId}/index.html`,

    /** Open each 'host/path' as a tab (http). */
    async openTabs(urls) {
      for (const u of urls) {
        const p = await ctx.newPage();
        await p.goto(`http://${u}`).catch(() => {});
      }
      for (const p of ctx.pages()) if (p.url() === 'about:blank') await p.close().catch(() => {});
    },

    /** Open the dashboard and wait for the first render. */
    async dashboard() {
      const page = await ctx.newPage();
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => {
        // config.local.js is optional; its 404 is expected
        if (m.type() === 'error' && !m.text().includes('ERR_FILE_NOT_FOUND')) errors.push(m.text());
      });
      await page.goto(h.dashboardUrl);
      await page.waitForSelector('#openTabsSection', { state: 'visible' });
      await page.waitForTimeout(400);
      return page;
    },

    /** All tabs as 'host/path' strings (dashboard pages as 'TABOUT'). */
    async tabUrls() {
      const tabs = await sw.evaluate(() => chrome.tabs.query({}));
      return tabs
        .map(t => t.url.startsWith('chrome-extension://') ? 'TABOUT' : t.url.replace(/^https?:\/\//, ''))
        .sort();
    },

    /** Card titles with their tab row texts. */
    async cards(page) {
      return page.$$eval('.mission-card', els => els.map(el => ({
        name: el.querySelector('.mission-name').textContent.trim(),
        id: el.dataset.domainId,
        rows: [...el.querySelectorAll('.page-chip[data-action="focus-tab"] .chip-text')].map(c => c.innerText.replace(/\s+/g, ' ').trim()),
      })));
    },

    async close() {
      await ctx.close().catch(() => {});
      server.close();
    },
  };
  return h;
}

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
