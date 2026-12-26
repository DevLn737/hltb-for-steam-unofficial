import { chromium } from '@playwright/test';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const expectedVersion = process.argv[2];
if (!expectedVersion) {
  throw new Error('Usage: node scripts/smoke-local-snapshot.mjs <expected-snapshot-version> [extension-directory]');
}

const buildPath = path.resolve(process.argv[3] ?? '.output/chrome-mv3');
const temporary = await mkdtemp(path.join(tmpdir(), 'hltb-acceptance-'));
const extensionPath = path.join(temporary, 'extension');
const profilePath = path.join(temporary, 'profile');
const hltbRequests = [];
let activeContext;

async function launch() {
  const context = await chromium.launchPersistentContext(profilePath, {
    channel: 'chromium',
    headless: true,
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; Valve Steam Client) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.183 Safari/537.36',
    args: [`--disable-extensions-except=${extensionPath}`, `--load-extension=${extensionPath}`],
  });
  activeContext = context;
  context.on('request', (request) => {
    if (request.url().startsWith('https://howlongtobeat.com/')) hltbRequests.push(request.url());
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const extensionId = worker.url().split('/')[2];
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  return { context, page };
}

async function message(page, payload) {
  return page.evaluate((request) => globalThis.chrome.runtime.sendMessage(request), payload);
}

function assert(condition, messageText) {
  if (!condition) throw new Error(messageText);
}

function formatBadge(change) {
  if (!change) return null;
  if (change.kind === 'new') return 'NEW';
  if (change.kind === 'removed') return 'REMOVED';
  const rounded = Math.round(Math.abs(change.minutes) / 30) * 30;
  if (!rounded) return null;
  return `${change.minutes > 0 ? '▲' : '▼'} ${new Intl.NumberFormat('en', { maximumFractionDigits: 1 }).format(rounded / 60)}h`;
}

function expectedBadges(changes) {
  return ['mainStory', 'mainPlusExtras', 'completionist'].map((key) => formatBadge(changes[key])).filter(Boolean);
}

function formatBaselineDate(baselineUpdatedAt) {
  return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(baselineUpdatedAt);
}

async function assertWidget(context, fixture) {
  const { appId, title, slug, data } = fixture;
  const url = `https://store.steampowered.com/app/${appId}/${slug}/`;
  const page = await context.newPage();
  await page.route(url, (route) => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html><head><meta property="og:title" content="${title}"></head><body><div class="apphub_AppName">${title}</div><main><div class="game_area_purchase"></div></main></body></html>`,
  }));
  await page.goto(url);
  const widget = page.locator('#hltb-for-steam-unofficial');
  await widget.waitFor();
  const badges = await widget.locator('.time-change').allTextContents();
  const expected = expectedBadges(data.changes);
  assert(JSON.stringify(badges) === JSON.stringify(expected), `${title} badge mismatch: expected ${JSON.stringify(expected)}, got ${JSON.stringify(badges)}`);
  const labels = await widget.locator('.time-change').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
  if (labels.length > 0) {
    const baselineDate = formatBaselineDate(data.baselineUpdatedAt);
    assert(labels.every((label) => label?.includes(baselineDate)), `${title} baseline date ${baselineDate} is missing: ${JSON.stringify(labels)}`);
  }
  const categories = await widget.locator('.time-label-text').allTextContents();
  assert(JSON.stringify(categories) === JSON.stringify(['Main Story', 'Main + Extras', 'Completionist']), `${title} category mismatch: ${JSON.stringify(categories)}`);
  const href = await widget.locator('a').getAttribute('href');
  assert(href === `https://howlongtobeat.com/game/${data.gameId}`, `${title} link mismatch: ${href}`);
}

try {
  await cp(buildPath, extensionPath, { recursive: true });
  let { context, page } = await launch();
  const update = await message(page, { type: 'CHECK_SNAPSHOT_UPDATE', force: true });
  assert(update.ok === true, `Snapshot update failed: ${JSON.stringify(update)}`);
  assert(update.update.status === 'updated', `Expected updated status, got ${JSON.stringify(update.update)}`);
  assert(update.update.activeVersion === expectedVersion, `Expected ${expectedVersion}, got ${update.update.activeVersion}`);

  const cases = [
    { appId: 1623730, title: 'Palworld', slug: 'Palworld' },
    { appId: 674750, title: 'Yet Another Zombie Defense HD', slug: 'Yet_Another_Zombie_Defense_HD' },
    { appId: 3628950, title: "Succubus Successor: Delilah's Juicy Journey", slug: 'Succubus_Successor_Delilahs_Juicy_Journey' },
  ];
  for (const fixture of cases) {
    const response = await message(page, { type: 'GET_GAME_TIMES', appId: fixture.appId, title: fixture.title, client: 'steam' });
    assert(response.ok === true, `${fixture.title} lookup failed: ${JSON.stringify(response)}`);
    assert(response.data.source === 'snapshot', `${fixture.title} did not use snapshot`);
    fixture.data = response.data;
    console.log(`${fixture.title}: ${JSON.stringify(response.data.changes)}`);
  }
  for (const fixture of cases) await assertWidget(context, fixture);
  await context.close();
  activeContext = undefined;

  ({ context, page } = await launch());
  const persisted = await message(page, { type: 'GET_GAME_TIMES', appId: 1623730, title: 'Palworld', client: 'steam' });
  assert(persisted.ok === true && persisted.data.source === 'snapshot', 'Remote snapshot was not retained after browser restart');
  await context.close();
  activeContext = undefined;

  assert(hltbRequests.length === 0, `Steam mode contacted HLTB: ${hltbRequests.join(', ')}`);
  console.log(`Accepted signed snapshot ${expectedVersion}; IndexedDB restart and Steam offline routing passed.`);
} finally {
  await activeContext?.close().catch(() => undefined);
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch((error) => {
    console.warn(`Could not remove temporary files: ${error.message}`);
  });
}
