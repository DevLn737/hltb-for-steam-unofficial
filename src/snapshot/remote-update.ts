import { browser } from 'wxt/browser';
import type { RemoteSnapshotPointer, SnapshotUpdateState } from './contracts';
import { sha256Hex, verifyPointerSignature } from './crypto';
import { compareSnapshotVersions, parseRemoteSnapshotPointer, parseSnapshotManifestV7, resolveSnapshotUrl } from './manifest';
import { validateAndExtractPack } from './pack';
import { REMOTE_SNAPSHOT_BASE_URL, REMOTE_SNAPSHOT_PUBLIC_KEY } from './remote-config';
import type { ActiveRemoteSnapshot, RemoteSnapshotStore } from './remote-store';

const UPDATE_STATE_KEY = 'snapshot:update:v1';
const DEFAULT_INTERVAL_MS = 24 * 60 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 45_000;

export interface SnapshotUpdateMetadata {
  lastCheckedAt: number;
  nextCheckAt: number;
  activeVersion?: string;
  lastError?: string;
}

export interface SnapshotUpdateMetadataStore {
  read(): Promise<SnapshotUpdateMetadata | null>;
  write(value: SnapshotUpdateMetadata): Promise<void>;
}

class BrowserSnapshotUpdateMetadataStore implements SnapshotUpdateMetadataStore {
  async read(): Promise<SnapshotUpdateMetadata | null> {
    const result = await browser.storage.local.get(UPDATE_STATE_KEY);
    const value = result[UPDATE_STATE_KEY] as SnapshotUpdateMetadata | undefined;
    return value && typeof value.lastCheckedAt === 'number' && typeof value.nextCheckAt === 'number' ? value : null;
  }

  async write(value: SnapshotUpdateMetadata): Promise<void> {
    await browser.storage.local.set({ [UPDATE_STATE_KEY]: value });
  }
}

export interface SnapshotUpdateOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
  publicKey?: JsonWebKey;
  metadata?: SnapshotUpdateMetadataStore;
  now?: () => number;
  intervalMs?: number;
}

function parseJson(bytes: Uint8Array): unknown {
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function responseBytes(response: Response, label: string, maximumBytes: number): Promise<Uint8Array> {
  if (!response.ok) throw new Error(`${label} returned HTTP ${response.status}`);
  const length = Number(response.headers.get('content-length'));
  // With Content-Encoding, Content-Length describes the encoded transfer while
  // fetch() exposes the decoded body. Enforce the limit against the body below.
  if (!response.headers.has('content-encoding') && Number.isFinite(length) && length > maximumBytes) {
    throw new Error(`${label} exceeds its size limit`);
  }
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximumBytes) {
        void reader.cancel().catch(() => undefined);
        throw new Error(`${label} exceeds its size limit`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export class SnapshotUpdateManager {
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;
  private readonly publicKey: JsonWebKey;
  private readonly metadata: SnapshotUpdateMetadataStore;
  private readonly now: () => number;
  private readonly intervalMs: number;
  private pending: Promise<SnapshotUpdateState> | undefined;

  constructor(private readonly store: RemoteSnapshotStore, options: SnapshotUpdateOptions = {}) {
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.baseUrl = options.baseUrl ?? REMOTE_SNAPSHOT_BASE_URL;
    this.publicKey = options.publicKey ?? REMOTE_SNAPSHOT_PUBLIC_KEY;
    this.metadata = options.metadata ?? new BrowserSnapshotUpdateMetadataStore();
    this.now = options.now ?? Date.now;
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  }

  check(force = false): Promise<SnapshotUpdateState> {
    this.pending ??= this.run(force).finally(() => { this.pending = undefined; });
    return this.pending;
  }

  private async isComplete(snapshot: ActiveRemoteSnapshot): Promise<boolean> {
    const { entries } = snapshot.manifest;
    if (entries.length !== 32) return false;
    const valid = await Promise.all(entries.map(async (entry) => {
      const bucket = await this.store.getBucket(snapshot.activeVersion, entry.path);
      return bucket !== null && bucket.byteLength === entry.compressedBytes && await sha256Hex(bucket) === entry.sha256;
    }));
    return valid.every(Boolean);
  }

  private async run(force: boolean): Promise<SnapshotUpdateState> {
    const checkedAt = this.now();
    const previous = await this.metadata.read();
    const active = await this.store.getActive().catch(() => null);
    if (!force && previous && checkedAt < previous.nextCheckAt) {
      return { status: 'skipped', checkedAt, ...(active ? { activeVersion: active.activeVersion } : {}) };
    }
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    const request = { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal } as const;
    try {
      const pointerUrl = resolveSnapshotUrl(this.baseUrl, 'stable.json');
      const signatureUrl = resolveSnapshotUrl(this.baseUrl, 'stable.sig');
      const [pointerResponse, signatureResponse] = await Promise.all([
        this.fetchImpl(pointerUrl, request),
        this.fetchImpl(signatureUrl, request),
      ]);
      const [pointerBytes, signatureBytes] = await Promise.all([
        responseBytes(pointerResponse, 'Snapshot pointer', 64 * 1024),
        responseBytes(signatureResponse, 'Snapshot signature', 4 * 1024),
      ]);
      if (!await verifyPointerSignature(pointerBytes, new TextDecoder().decode(signatureBytes), this.publicKey)) {
        throw new Error('Remote snapshot pointer signature is invalid');
      }
      const pointer: RemoteSnapshotPointer = parseRemoteSnapshotPointer(parseJson(pointerBytes));
      const order = active ? compareSnapshotVersions(pointer.snapshotVersion, active.activeVersion) : 1;
      if (active && (order < 0 || (order === 0 && await this.isComplete(active).catch(() => false)))) {
        await this.metadata.write({ lastCheckedAt: checkedAt, nextCheckAt: checkedAt + this.intervalMs, activeVersion: active.activeVersion });
        return { status: 'current', checkedAt, activeVersion: active.activeVersion };
      }

      const manifestUrl = resolveSnapshotUrl(this.baseUrl, pointer.manifestPath);
      const manifestBytes = await responseBytes(
        await this.fetchImpl(manifestUrl, request),
        'Snapshot manifest', 2 * 1024 * 1024,
      );
      if (await sha256Hex(manifestBytes) !== pointer.manifestSha256) throw new Error('Remote snapshot manifest checksum mismatch');
      const manifest = parseSnapshotManifestV7(parseJson(manifestBytes), pointer.snapshotVersion);
      const packUrl = resolveSnapshotUrl(new URL('.', manifestUrl).toString(), manifest.pack.path);
      const pack = await responseBytes(
        await this.fetchImpl(packUrl, request),
        'Snapshot pack', manifest.pack.bytes,
      );
      const buckets = await validateAndExtractPack(manifest, pack);
      await this.store.install(manifest, buckets);
      await this.metadata.write({
        lastCheckedAt: checkedAt,
        nextCheckAt: checkedAt + this.intervalMs,
        activeVersion: manifest.snapshotVersion,
      });
      return { status: 'updated', checkedAt, activeVersion: manifest.snapshotVersion };
    } catch (error) {
      const message = controller.signal.aborted
        ? 'Snapshot download timed out'
        : error instanceof Error ? error.message : 'Unknown snapshot update error';
      await this.metadata.write({
        lastCheckedAt: checkedAt,
        nextCheckAt: checkedAt + this.intervalMs,
        ...(active ? { activeVersion: active.activeVersion } : {}),
        lastError: message,
      });
      return { status: 'failed', checkedAt, ...(active ? { activeVersion: active.activeVersion } : {}), error: message };
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }
  }
}
