const SNAPSHOT_CATEGORY_LABELS = ['Main Story', 'Main + Extras', 'Completionist'];

export function assertSteamSnapshotCard({ text, footer }) {
  if (!SNAPSHOT_CATEGORY_LABELS.every((label) => text.includes(label))) {
    throw new Error(`Steam mode did not render the snapshot categories: ${text}`);
  }
  // Dates were removed from snapshot cards in 2.2.4; the footer only keeps the HLTB link.
  if (/Updated|Checked|Local snapshot/.test(footer)) {
    throw new Error(`Steam mode rendered a removed snapshot footer: ${footer}`);
  }
  if (!footer.includes('Open on HowLongToBeat')) {
    throw new Error(`Steam mode did not render the HLTB link: ${footer}`);
  }
}
