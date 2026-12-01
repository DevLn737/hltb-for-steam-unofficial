// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { verifyReleaseChannel, verifyReleaseFreshness, verifyReleaseTag } from '../scripts/verify-release-snapshot.mjs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const now = Date.parse('2026-10-12T04:00:00Z');
const current = {
  sourceUpdatedAt: '2026-10-12',
  checkedDates: ['2026-09-05', '2026-10-12'],
  origin: 'Private updater; packaged from signed snapshot 2026.10.12.1',
};

describe('release snapshot freshness gate', () => {
  it('accepts fresh signed incremental data without relabeling older game checks', () => {
    expect(verifyReleaseFreshness(current, now)).toBe('2026-10-12');
  });

  it('rejects the stale September database even with a new extension version', () => {
    expect(() => verifyReleaseFreshness({ ...current, sourceUpdatedAt: '2026-09-07' }, now)).toThrow(/stale/);
  });

  it('accepts the exact 72-hour limit and rejects an older snapshot', () => {
    const source = Date.parse('2026-10-12T00:00:00Z');
    expect(verifyReleaseFreshness(current, source + 72 * 60 * 60 * 1000)).toBe('2026-10-12');
    expect(() => verifyReleaseFreshness(current, source + 72 * 60 * 60 * 1000 + 1)).toThrow(/stale/);
  });

  it('rejects future dates', () => {
    expect(() => verifyReleaseFreshness({ ...current, sourceUpdatedAt: '2026-10-13' }, now)).toThrow(/future/);
  });

  it.each(['2026-02-30', '2026-10-12T00:00:00Z', undefined])('rejects an invalid source date: %s', (sourceUpdatedAt) => {
    expect(() => verifyReleaseFreshness({ ...current, sourceUpdatedAt }, now)).toThrow(/invalid source date/);
  });

  it('requires actual successful checks on the source date', () => {
    expect(() => verifyReleaseFreshness({ ...current, checkedDates: ['2026-09-05'] }, now)).toThrow(/no successful/);
  });

  it('rejects data without signed-channel provenance', () => {
    expect(() => verifyReleaseFreshness({ ...current, origin: 'Unsigned import' }, now)).toThrow(/signed snapshot channel/);
  });
});

describe('release snapshot provenance', () => {
  const channel = (relative) => readFile(path.join('docs/data/v2', relative));
  const packaged = (relative) => readFile(path.join('public/data/hltb-snapshot', relative));

  it('requires the complete v-prefixed package version', () => {
    expect(() => verifyReleaseTag('v2.2.8', '2.2.8')).not.toThrow();
    expect(() => verifyReleaseTag('v2.2.7', '2.2.8')).toThrow(/does not match/);
    expect(() => verifyReleaseTag('2.2.8', '2.2.8')).toThrow(/does not match/);
    expect(() => verifyReleaseTag('v2.2.8-rc', '2.2.8')).toThrow(/does not match/);
  });

  it('accepts the exact files derived from the committed signed channel', async () => {
    await expect(verifyReleaseChannel(channel, packaged)).resolves.toMatch(/^\d{4}\.\d{2}\.\d{2}\.\d+$/);
  });

  it('rejects a matching pointer with a damaged signature or pack', async () => {
    for (const damaged of [(relative) => relative === 'stable.sig', (relative) => relative.endsWith('.pack')]) {
      await expect(verifyReleaseChannel(async (relative) => {
        const bytes = await channel(relative);
        if (damaged(relative)) bytes[0] ^= 128;
        return bytes;
      }, packaged)).rejects.toThrow(/signature|pack checksum/);
    }
  });

  it('rejects a changed packaged bucket or manifest despite valid channel files', async () => {
    for (const damaged of ['snapshot.json', 'title/0.bin.gz']) {
      await expect(verifyReleaseChannel(channel, async (relative) => {
        const bytes = await packaged(relative);
        if (relative === damaged) bytes[0] ^= 128;
        return bytes;
      })).rejects.toThrow(/does not match the signed channel/);
    }
  });
});
