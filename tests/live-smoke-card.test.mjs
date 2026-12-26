// @vitest-environment node

import { describe, expect, it } from 'vitest';
import { assertSteamSnapshotCard } from '../scripts/live-smoke-checks.mjs';

const cardText = 'CRYMACHINAMain Story15½ HoursMain + Extras19 HoursCompletionist29 HoursOpen on HowLongToBeat ↗';
const footer = 'Open on HowLongToBeat ↗';

describe('live smoke Steam snapshot card check', () => {
  it('accepts the current snapshot card without the removed date footer', () => {
    expect(() => assertSteamSnapshotCard({ text: cardText, footer })).not.toThrow();
  });

  it('rejects a card that still shows a snapshot date or status footer', () => {
    expect(() => assertSteamSnapshotCard({
      text: cardText,
      footer: 'Updated Dec 25, 2026Open on HowLongToBeat ↗',
    })).toThrow(/removed snapshot footer/);
    expect(() => assertSteamSnapshotCard({
      text: cardText,
      footer: 'Local snapshotOpen on HowLongToBeat ↗',
    })).toThrow(/removed snapshot footer/);
  });

  it('rejects a card missing its completion-time categories', () => {
    expect(() => assertSteamSnapshotCard({ text: 'CRYMACHINA', footer })).toThrow(/snapshot categories/);
  });
});
