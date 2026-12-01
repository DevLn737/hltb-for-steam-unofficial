import { chromium, expect, test, type BrowserContext, type Worker } from '@playwright/test';
import path from 'node:path';

const buildPath = path.resolve('.output/chrome-mv3');
let context: BrowserContext;
let worker: Worker;
const hltbRequests: string[] = [];

test.beforeAll(async () => {
  const executablePath = process.env.HLTB_CHROMIUM_EXECUTABLE;
  context = await chromium.launchPersistentContext('', {
    ...(executablePath ? { executablePath, headless: false } : { channel: 'chromium', headless: true }),
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; Valve Steam Client) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.6478.183 Safari/537.36',
    args: [
      ...(executablePath ? ['--headless=new'] : []),
      '--no-proxy-server',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      `--disable-extensions-except=${buildPath}`,
      `--load-extension=${buildPath}`,
    ],
  });
  const expectedMajor = process.env.HLTB_CHROMIUM_MAJOR;
  if (expectedMajor) {
    const page = await context.newPage();
    const session = await context.newCDPSession(page);
    const version = await session.send('Browser.getVersion');
    await page.close();
    expect(version.product.split('/')[1]?.split('.')[0]).toBe(expectedMajor);
  }
  context.on('request', (request) => {
    if (request.url().startsWith('https://howlongtobeat.com/')) hltbRequests.push(request.url());
  });
  worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
});

test.afterAll(async () => {
  await context?.close();
});

test('loads the MV3 worker and popup', async () => {
  const extensionId = worker.url().split('/')[2];
  expect(extensionId).toBeTruthy();
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/popup.html`);
  await expect(page.locator('header')).toContainText('HowLongToBeat');
  await expect(page.locator('#cacheDuration')).toHaveValue('7');
});

test('injects one Shadow DOM widget on a Steam game page', async () => {
  const page = await context.newPage();
  await page.route('https://store.steampowered.com/app/3375780/Trails_in_the_Sky_1st_Chapter/', (route) => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html><head><meta property="og:title" content="Wrong title on Steam"><meta property="og:image" content="https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3375780/header.jpg"></head><body><div class="apphub_AppName">Trails in the Sky 1st Chapter</div><main><div class="game_area_purchase"></div></main><aside class="rightcol"></aside></body></html>',
  }));
  await page.goto('https://store.steampowered.com/app/3375780/Trails_in_the_Sky_1st_Chapter/');
  const widget = page.locator('#hltb-for-steam-unofficial');
  await expect(widget).toHaveCount(1);
  await expect(widget.locator('xpath=following-sibling::*[1]')).toHaveClass('game_area_purchase');
  await expect(widget.locator('.time-label-text')).toHaveText(['Main Story', 'Main + Extras', 'Completionist']);
  await expect(widget.locator('.time strong')).toHaveText([
    /^\d+[½¼¾]?(?:\.\d+)? Hours$/,
    /^\d+[½¼¾]?(?:\.\d+)? Hours$/,
    /^\d+[½¼¾]?(?:\.\d+)? Hours$/,
  ]);
  await expect(widget.locator('a')).toHaveAttribute('href', /howlongtobeat\.com\/game\/156025/);
  await expect(widget.locator('a')).toHaveAttribute('target', '_self');
  await expect(widget).not.toContainText('4.6');
  await expect(widget).not.toContainText('Local snapshot');

  await page.locator('main').evaluate((main) => {
    const replacement = document.createElement('main');
    replacement.innerHTML = '<div class="game_area_purchase"></div>';
    main.replaceWith(replacement);
  });
  await expect(widget.locator('a')).toHaveAttribute('href', 'https://howlongtobeat.com/game/156025');
  const popup = await context.newPage();
  await popup.goto(`chrome-extension://${worker.url().split('/')[2]}/popup.html`);
  await expect(popup.locator('#timeFormat')).toHaveValue('decimal');
  await popup.locator('#timeFormat').selectOption('hoursMinutes');
  await expect(widget.locator('.time-mainStory strong')).toHaveText(/^\d+h(?: \d+m)?$/);
  await popup.locator('#timeFormat').selectOption('decimal');
  await expect(widget.locator('.time-mainStory strong')).toHaveText(/Hours$/);
  await popup.close();
  expect(hltbRequests).toEqual([]);
});

test('renders a known untimed Steam game as a gray result card with a direct HLTB link', async () => {
  const page = await context.newPage();
  await page.route('https://store.steampowered.com/app/3181220/AV_Director_Life/', (route) => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html><head><meta property="og:title" content="AV Director Life!"><meta property="og:image" content="https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/3181220/header.jpg"></head><body><div class="apphub_AppName">AV Director Life!</div><main><div class="game_area_purchase"></div></main></body></html>',
  }));
  await page.goto('https://store.steampowered.com/app/3181220/AV_Director_Life/');
  const widget = page.locator('#hltb-for-steam-unofficial');
  await expect(widget).toContainText('AV Director Life!');
  await expect(widget.locator('.time.is-unavailable')).toHaveCount(3);
  await expect(widget.locator('.time strong')).toHaveText(['—', '—', '—']);
  await expect(widget.locator('a')).toHaveAttribute('href', 'https://howlongtobeat.com/game/175491');
  await expect(widget.locator('a')).toHaveAttribute('target', '_self');
  await expect(widget).not.toContainText('No confident title match');
  expect(hltbRequests).toEqual([]);
});
