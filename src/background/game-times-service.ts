import { DEFAULT_SETTINGS, type ClientContext, type GameTimes, type LookupResult, type TimeCategory, type TimeChange } from '../core/contracts';
import { getLookupTitle } from '../core/aliases';
import { withTimeout } from '../core/async';
import { HltbClient } from '../hltb/client';
import { HltbNetworkError, HltbRateLimitError } from '../hltb/errors';
import { getCachedGame, setCachedGame } from '../storage/cache';
import { getSettings } from '../storage/settings';
import { HltbSnapshot, type SnapshotGameTimes } from '../snapshot/snapshot';

export interface SnapshotLookup {
  lookup(appId: string, title: string): Promise<SnapshotGameTimes | null>;
}

const MAX_QUEUED_REQUESTS = 8;
const QUEUE_TIMEOUT_MS = 2_500;
const STORAGE_TIMEOUT_MS = 750;
const SNAPSHOT_TIMEOUT_MS = 4_000;
const STEAM_MAPPING_TIMEOUT_MS = 1_000;
// Includes the HLTB client's 12-second network budget and the optional index lookup.
const NETWORK_SLOT_TIMEOUT_MS = 13_500;

export class GameTimesService {
  private readonly pending = new Map<string, Promise<LookupResult>>();
  private activeRequests = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly client = new HltbClient(),
    private readonly maxConcurrent = 2,
    private readonly snapshot: SnapshotLookup = new HltbSnapshot(),
  ) {}

  getGameTimes(appId: string, title: string, clientContext: ClientContext = 'browser'): Promise<LookupResult> {
    const key = `${clientContext}:${appId}:${title}`;
    const existing = this.pending.get(key);
    if (existing) return existing;
    const request = this.lookup(appId, title, clientContext).finally(() => {
      if (this.pending.get(key) === request) this.pending.delete(key);
    });
    this.pending.set(key, request);
    return request;
  }

  invalidatePendingLookups(): void {
    this.pending.clear();
  }

  private async lookup(appId: string, requestedTitle: string, clientContext: ClientContext): Promise<LookupResult> {
    if (!/^\d+$/.test(appId) || !requestedTitle.trim()) return { ok: false, error: 'invalid_request' };
    const lookupTitle = getLookupTitle(appId, requestedTitle.trim());
    const snapshotLookup = this.getSnapshot(appId, requestedTitle, lookupTitle);
    if (clientContext === 'steam') {
      try {
        const data = await snapshotLookup;
        return data ? { ok: true, data } : { ok: false, error: 'not_found' };
      } catch {
        return { ok: false, error: 'service_error' };
      }
    }

    const snapshot = snapshotLookup.catch(() => null);
    const settings = await withTimeout(getSettings(), STORAGE_TIMEOUT_MS).catch(() => DEFAULT_SETTINGS);
    const cached = await withTimeout(getCachedGame(appId, requestedTitle, settings.cacheDurationDays), STORAGE_TIMEOUT_MS)
      .catch(() => null);
    if (cached?.fresh) return { ok: true, data: this.addSnapshotHistory(cached.data, await snapshot) };

    const fallback = async (failure: LookupResult): Promise<LookupResult> => {
      const snapshotData = await snapshot;
      if (cached && (!snapshotData || cached.data.updatedAt >= snapshotData.updatedAt)) {
        return { ok: true, data: this.addSnapshotHistory(cached.data, snapshotData) };
      }
      return snapshotData ? { ok: true, data: snapshotData } : failure;
    };

    if (!await this.acquire()) return fallback({ ok: false, error: 'service_error' });
    let found;
    try {
      found = await withTimeout(this.client.lookup(lookupTitle, async () => {
        // An empty title limits this snapshot lookup to the explicit Steam index.
        const mapped = await withTimeout(this.snapshot.lookup(appId, ''), STEAM_MAPPING_TIMEOUT_MS).catch(() => null);
        return mapped?.gameId ?? null;
      }), NETWORK_SLOT_TIMEOUT_MS);
    } catch (error) {
      if (error instanceof HltbRateLimitError) {
        return fallback({ ok: false, error: 'rate_limited', retryAfterSeconds: error.retryAfterSeconds });
      }
      if (error instanceof HltbNetworkError) {
        return fallback({
          ok: false,
          error: 'network',
          diagnostic: { stage: error.stage, ...(error.status === undefined ? {} : { status: error.status }) },
        });
      }
      return fallback({ ok: false, error: 'service_error' });
    } finally {
      this.release();
    }
    if (!found) return fallback({ ok: false, error: 'not_found' });
    const data: GameTimes = {
      appId,
      gameId: found.gameId,
      requestedTitle,
      matchedTitle: found.matchedTitle,
      mainStory: found.mainStory,
      mainPlusExtras: found.mainPlusExtras,
      completionist: found.completionist,
      changes: this.emptyChanges(),
      baselineUpdatedAt: null,
      availability: this.availability(found.mainStory, found.mainPlusExtras, found.completionist),
      hltbUrl: found.hltbUrl,
      source: 'network',
      updatedAt: Date.now(),
      stale: false,
    };
    const [snapshotData] = await Promise.all([
      snapshot,
      withTimeout(setCachedGame(data), STORAGE_TIMEOUT_MS).catch(() => undefined),
    ]);
    return { ok: true, data: this.addSnapshotHistory(data, snapshotData) };
  }

  private async getSnapshot(appId: string, requestedTitle: string, lookupTitle: string): Promise<GameTimes | null> {
    const snapshot = await withTimeout(this.snapshot.lookup(appId, lookupTitle), SNAPSHOT_TIMEOUT_MS);
    return snapshot ? {
      appId,
      gameId: snapshot.gameId,
      requestedTitle,
      matchedTitle: snapshot.matchedTitle,
      mainStory: snapshot.mainStory,
      mainPlusExtras: snapshot.mainPlusExtras,
      completionist: snapshot.completionist,
      changes: snapshot.changes,
      baselineUpdatedAt: snapshot.baselineUpdatedAt,
      availability: this.availability(snapshot.mainStory, snapshot.mainPlusExtras, snapshot.completionist),
      hltbUrl: `https://howlongtobeat.com/game/${snapshot.gameId}`,
      source: 'snapshot',
      updatedAt: snapshot.updatedAt,
      stale: false,
    } : null;
  }

  private addSnapshotHistory(data: GameTimes, snapshot: GameTimes | null): GameTimes {
    if (!snapshot || snapshot.gameId !== data.gameId || snapshot.baselineUpdatedAt === null || data.updatedAt < snapshot.baselineUpdatedAt) {
      return data;
    }
    const categories: TimeCategory[] = ['mainStory', 'mainPlusExtras', 'completionist'];
    const changes = this.emptyChanges();
    for (const category of categories) {
      const baseline = this.baselineValue(snapshot[category], snapshot.changes[category]);
      changes[category] = this.compareTimes(baseline, data[category]);
    }
    return { ...data, changes, baselineUpdatedAt: snapshot.baselineUpdatedAt };
  }

  private baselineValue(current: number | null, change: TimeChange): number | null {
    if (!change) return current;
    if (change.kind === 'new') return null;
    if (change.kind === 'removed') return change.previous;
    return current === null ? null : current - change.minutes;
  }

  private compareTimes(previous: number | null, current: number | null): TimeChange {
    if (previous === current) return null;
    if (previous === null) return current === null ? null : { kind: 'new' };
    if (current === null) return { kind: 'removed', previous };
    return { kind: 'delta', minutes: current - previous };
  }

  private emptyChanges(): Record<TimeCategory, TimeChange> {
    return { mainStory: null, mainPlusExtras: null, completionist: null };
  }

  private availability(...times: Array<number | null>): GameTimes['availability'] {
    return times.every((value) => value === null) ? 'known_without_times' : 'timed';
  }

  private async acquire(): Promise<boolean> {
    if (this.activeRequests < this.maxConcurrent) {
      this.activeRequests += 1;
      return true;
    }
    if (this.waiters.length >= MAX_QUEUED_REQUESTS) return false;
    return new Promise((resolve) => {
      const grant = () => {
        clearTimeout(timeout);
        resolve(true);
      };
      const timeout = setTimeout(() => {
        this.waiters.splice(this.waiters.indexOf(grant), 1);
        resolve(false);
      }, QUEUE_TIMEOUT_MS);
      this.waiters.push(grant);
    });
  }

  private release(): void {
    const next = this.waiters.shift();
    if (next) next();
    else this.activeRequests -= 1;
  }
}
