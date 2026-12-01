import { describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { clearGameCache, getCachedGame, setCachedGame } from '../src/storage/cache';
import { DEFAULT_SETTINGS } from '../src/core/contracts';
import { getSettings, saveSettings } from '../src/storage/settings';

describe('storage', () => {
  it('returns defaults and persists valid settings', async () => {
    await expect(getSettings()).resolves.toEqual(DEFAULT_SETTINGS);
    const settings = { ...DEFAULT_SETTINGS, timeFormat: 'hoursMinutes' as const, cacheDurationDays: 30 as const };
    await saveSettings(settings);
    await expect(getSettings()).resolves.toEqual(settings);
  });

  it('distinguishes fresh and stale cache entries', async () => {
    const now = Date.now();
    await setCachedGame({
      appId: '3375780', gameId: 123, requestedTitle: 'Trails in the Sky 1st Chapter', matchedTitle: 'Trails in the Sky 1st Chapter',
      mainStory: 2400, mainPlusExtras: 3420, completionist: 3480, hltbUrl: 'https://howlongtobeat.com/game/155183',
      availability: 'timed',
      changes: { mainStory: null, mainPlusExtras: null, completionist: null }, baselineUpdatedAt: null, source: 'network', updatedAt: now, stale: false,
    });
    await expect(getCachedGame('3375780', 'Trails in the Sky 1st Chapter', 7, now + 1_000)).resolves.toMatchObject({ fresh: true });
    await expect(getCachedGame('3375780', 'Trails in the Sky 1st Chapter', 1, now + 90_000_000)).resolves.toMatchObject({ fresh: false, data: { stale: true } });
  });

  it('lazily migrates a v3 cache entry without retaining its HLTB image', async () => {
    await browser.storage.local.set({
      'game:v3:3375780:trails in the sky 1st chapter': {
        schema: 3,
        data: {
          appId: '3375780', gameId: 123, requestedTitle: 'Trails in the Sky 1st Chapter', matchedTitle: 'Trails in the Sky 1st Chapter',
          mainStory: 2400, mainPlusExtras: 3420, completionist: 3480,
          hltbUrl: 'https://howlongtobeat.com/game/155183', imageUrl: 'https://howlongtobeat.com/games/old.jpg', fetchedAt: 1_000,
        },
      },
    });
    await expect(getCachedGame('3375780', 'Trails in the Sky 1st Chapter', 7, 2_000))
      .resolves.toMatchObject({ fresh: true, data: { updatedAt: 1_000, availability: 'timed' } });
    const stored = await browser.storage.local.get(null);
    expect(stored['game:v3:3375780:trails in the sky 1st chapter']).toBeUndefined();
    expect(JSON.stringify(stored)).not.toContain('old.jpg');
  });

  it('lazily migrates a v4 cache entry and derives the known-without-times state', async () => {
    await browser.storage.local.set({
      'game:v4:3181220:av director life': {
        schema: 4,
        data: {
          appId: '3181220', gameId: 123, requestedTitle: 'AV Director Life!', matchedTitle: 'AV Director Life!',
          mainStory: null, mainPlusExtras: null, completionist: null,
          hltbUrl: 'https://howlongtobeat.com/game/175491', updatedAt: 1_000,
        },
      },
    });
    await expect(getCachedGame('3181220', 'AV Director Life!', 7, 2_000))
      .resolves.toMatchObject({ fresh: true, data: { availability: 'known_without_times' } });
  });

  it('uses a legacy result even when migration cannot write it', async () => {
    const key = 'game:v4:10:game';
    await browser.storage.local.set({
      [key]: {
        schema: 4,
        data: {
          appId: '10', requestedTitle: 'Game', matchedTitle: 'Game', mainStory: 60,
          mainPlusExtras: null, completionist: null, hltbUrl: 'https://howlongtobeat.com/game/4', updatedAt: 1_000,
        },
      },
    });
    const write = vi.spyOn(browser.storage.local, 'set').mockRejectedValue(new Error('quota exceeded'));
    try {
      await expect(getCachedGame('10', 'Game', 7, 2_000)).resolves.toMatchObject({ fresh: true, data: { gameId: 4 } });
      expect((await browser.storage.local.get(key))[key]).toBeDefined();
    } finally {
      write.mockRestore();
    }
  });

  it('does not use cache entries older than the permitted stale fallback', async () => {
    const key = 'game:v6:10:game';
    await browser.storage.local.set({ [key]: { schema: 6, data: { appId: '10', updatedAt: 1_000 } } });
    await expect(getCachedGame('10', 'Game', 30, 61 * 86_400_000)).resolves.toBeNull();
    expect((await browser.storage.local.get(key))[key]).toBeUndefined();
  });

  it('prunes expired and oldest entries when cache capacity is reached', async () => {
    const now = Date.now();
    await browser.storage.local.set({
      'settings:v2': DEFAULT_SETTINGS,
      'game:v3:1:expired': { schema: 3, data: { fetchedAt: now - 61 * 86_400_000 } },
      ...Object.fromEntries(Array.from({ length: 512 }, (_, index) => [
        `game:v6:2:${index}`, { schema: 6, data: { updatedAt: now - 1000 + index } },
      ])),
    });
    await setCachedGame({
      appId: '10', gameId: 4, requestedTitle: 'Game', matchedTitle: 'Game', mainStory: 60,
      mainPlusExtras: null, completionist: null, hltbUrl: 'https://howlongtobeat.com/game/4', updatedAt: now,
      availability: 'timed', changes: { mainStory: null, mainPlusExtras: null, completionist: null },
      baselineUpdatedAt: null, source: 'network', stale: false,
    });
    const stored = await browser.storage.local.get(null);
    expect(stored['settings:v2']).toEqual(DEFAULT_SETTINGS);
    expect(stored['game:v3:1:expired']).toBeUndefined();
    expect(stored['game:v6:2:0']).toBeUndefined();
    expect(stored['game:v6:2:511']).toBeDefined();
    expect(stored['game:v6:10:game']).toBeDefined();
    expect(Object.keys(stored).filter((key) => key.startsWith('game:v'))).toHaveLength(512);
  });

  it('clears game cache without deleting settings', async () => {
    await browser.storage.local.set({ 'settings:v2': DEFAULT_SETTINGS, 'game:v3:1:test': { schema: 3 } });
    await clearGameCache();
    expect(await browser.storage.local.get(null)).toEqual({ 'settings:v2': DEFAULT_SETTINGS });
  });
});
