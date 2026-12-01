import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readSignedSnapshot, remoteSnapshotReader } from './update-packaged-snapshot.mjs';
import { reportSnapshotBudget, verifySnapshot } from './verify-snapshot.mjs';

const maximumAge = 72 * 60 * 60 * 1000;

export function verifyReleaseFreshness(manifest, now = Date.now()) {
  const sourceDate = manifest.sourceUpdatedAt;
  const timestamp = typeof sourceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(sourceDate)
    ? Date.parse(`${sourceDate}T00:00:00Z`) : Number.NaN;
  if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== sourceDate) {
    throw new Error('The packaged snapshot has an invalid source date');
  }
  if (timestamp > now) throw new Error('The packaged snapshot source date is in the future');
  if (now - timestamp > maximumAge) {
    throw new Error(`The packaged snapshot is stale (${sourceDate}); run npm run snapshot:update-packaged before releasing`);
  }
  if (!Array.isArray(manifest.checkedDates) || !manifest.checkedDates.includes(sourceDate)) {
    throw new Error('The packaged snapshot has no successful game checks on its source date');
  }
  if (typeof manifest.origin !== 'string'
    || !/packaged from signed snapshot \d{4}\.\d{2}\.\d{2}\.\d+$/.test(manifest.origin)) {
    throw new Error('Release data must come from the verified signed snapshot channel');
  }
  return sourceDate;
}

export function verifyReleaseTag(tag, version) {
  if (typeof version !== 'string' || tag !== `v${version}`) {
    throw new Error(`Release tag ${tag} does not match version ${version}`);
  }
}

export async function verifyReleaseChannel(loadChannel, loadPackaged) {
  const { version, files } = await readSignedSnapshot(loadChannel);
  for (const [relative, expected] of files) {
    if (!(await loadPackaged(relative)).equals(expected)) {
      throw new Error(`Packaged ${relative} does not match the signed channel`);
    }
  }
  return version;
}

async function main() {
  const channel = (relative) => readFile(path.join('docs/data/v2', relative));
  const [option, value, ...builds] = process.argv.slice(2);
  if (option === '--published' && value) {
    const { version } = await readSignedSnapshot(remoteSnapshotReader(value), await channel('stable.json'));
    console.log(`Verified published signed snapshot ${version} against the committed pointer.`);
    return;
  }
  if (option === '--tag' && value) {
    const packageManifest = JSON.parse(await readFile('package.json', 'utf8'));
    verifyReleaseTag(value, packageManifest.version);
    for (const build of builds) {
      const manifest = JSON.parse(await readFile(path.join(build, 'manifest.json'), 'utf8'));
      verifyReleaseTag(value, manifest.version);
    }
  } else if (option) {
    throw new Error('Usage: verify-release-snapshot.mjs [--tag TAG [BUILD_DIR ...] | --published CHANNEL_URL]');
  }
  for (const root of ['public', ...builds]) {
    const directory = path.resolve(root, 'data/hltb-snapshot');
    const manifest = JSON.parse(await readFile(path.join(directory, 'snapshot.json'), 'utf8'));
    const sourceDate = verifyReleaseFreshness(manifest);
    const version = await verifyReleaseChannel(channel, (relative) => readFile(path.join(directory, relative)));
    const { packagedBytes } = await verifySnapshot(directory);
    console.log(`Verified ${root} release data from signed snapshot ${version} (${sourceDate}, maximum age 72 hours).`);
    if (root === 'public') reportSnapshotBudget(packagedBytes);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
