import {
  CachedShardKind,
  deleteCachedS3Shard,
  getCachedS3Shard,
  setCachedS3Shard,
} from './libraryCacheService';
import {
  deleteFileFromS3Node,
  encodeStorageNodeCell,
  ensureStorageNodesHydrated,
  getActiveS3Config,
  parseStorageNodeCell,
  readTextFileFromS3,
  resolveNodeIdForConfig,
  resolveS3ConfigForFile,
  uploadFileToS3Node,
} from './s3StorageService';
import { isValidS3AssetKey } from './unifiedStorageService';

/**
 * XEENAPS REUSABLE S3 JSON SHARD HELPER (DRY Core)
 * Centralizes read / write / replace-cleanup / delete + 2-tier RAM/IndexedDB caching
 * for JSON payloads offloaded from PostgreSQL to Multi-Node S3 (Tigris).
 */

export interface WriteJsonShardParams<T> {
  kind: CachedShardKind;
  prefix: string;
  id: string;
  payload: T;
  previousKey?: string;
  previousNodeUrl?: string;
  deferPreviousDelete?: boolean;
}

export interface WriteJsonShardResult {
  sharded: boolean;
  isNewUpload?: boolean;
  jsonId: string;
  nodeUrl: string;
  rawNodeUrl?: string;
  nodeId?: string;
  sizeBytes?: number;
  previousKeyToDelete?: string;
  previousNodeUrlToDelete?: string;
}

export const writeJsonShard = async <T>(
  params: WriteJsonShardParams<T>
): Promise<WriteJsonShardResult> => {
  const { kind, prefix, id, payload, previousKey, previousNodeUrl, deferPreviousDelete } = params;
  const fallbackKey = previousKey && isValidS3AssetKey(previousKey) ? previousKey : '';
  const fallbackNodeUrl = fallbackKey ? (previousNodeUrl || '') : '';

  try {
    await ensureStorageNodesHydrated().catch(() => {});
    const activeConfig = getActiveS3Config();
    if (!activeConfig) {
      return { sharded: Boolean(fallbackKey), jsonId: fallbackKey, nodeUrl: fallbackNodeUrl };
    }

    const serialized = JSON.stringify(payload);
    const blob = new Blob([serialized], { type: 'application/json;charset=utf-8' });
    const safeId = String(id || 'item').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
    const file = new File([blob], `${prefix}_${safeId}_${Date.now()}.json`, {
      type: 'application/json',
    });

    const uploadRes = await uploadFileToS3Node(file, activeConfig);
    if (uploadRes.status === 'success' && isValidS3AssetKey(uploadRes.fileId)) {
      await setCachedS3Shard(uploadRes.fileId, kind, payload);

      const resolvedNodeId = uploadRes.nodeId || resolveNodeIdForConfig(activeConfig);
      const uploadedSize = uploadRes.sizeBytes ?? file.size;
      const encodedNodeUrl = encodeStorageNodeCell({
        url: uploadRes.storageNodeUrl,
        nodeId: resolvedNodeId,
        sizeBytes: uploadedSize,
      });

      const hasReplacedOldShard = Boolean(fallbackKey && fallbackKey !== uploadRes.fileId);
      if (hasReplacedOldShard && !deferPreviousDelete) {
        const oldMeta = parseStorageNodeCell(previousNodeUrl);
        await deleteCachedS3Shard(fallbackKey).catch(() => {});
        await deleteFileFromS3Node(
          fallbackKey,
          oldMeta.nodeId || oldMeta.url
            ? { nodeId: oldMeta.nodeId, nodeUrl: oldMeta.url, sizeBytes: oldMeta.sizeBytes }
            : fallbackKey,
          oldMeta.sizeBytes,
          oldMeta.nodeId
        ).catch(() => false);
      }

      return {
        sharded: true,
        isNewUpload: true,
        jsonId: uploadRes.fileId,
        nodeUrl: encodedNodeUrl,
        rawNodeUrl: uploadRes.storageNodeUrl,
        nodeId: resolvedNodeId,
        sizeBytes: uploadedSize,
        previousKeyToDelete: hasReplacedOldShard && deferPreviousDelete ? fallbackKey : undefined,
        previousNodeUrlToDelete:
          hasReplacedOldShard && deferPreviousDelete ? previousNodeUrl : undefined,
      };
    }
  } catch (err) {
    console.warn(`[jsonShardHelper] S3 upload skipped for ${prefix}/${id}, using fallback:`, err);
  }

  return { sharded: Boolean(fallbackKey), jsonId: fallbackKey, nodeUrl: fallbackNodeUrl };
};

export const commitDeferredShardCleanup = async (
  shardRes?: Partial<WriteJsonShardResult> | null,
  explicitDeleteKey?: string,
  explicitDeleteNodeUrl?: string
): Promise<void> => {
  const keysToDelete: Array<{ key: string; nodeUrl?: string }> = [];
  if (shardRes?.previousKeyToDelete && isValidS3AssetKey(shardRes.previousKeyToDelete)) {
    keysToDelete.push({
      key: shardRes.previousKeyToDelete,
      nodeUrl: shardRes.previousNodeUrlToDelete,
    });
  }
  if (
    explicitDeleteKey &&
    isValidS3AssetKey(explicitDeleteKey) &&
    explicitDeleteKey !== shardRes?.previousKeyToDelete
  ) {
    keysToDelete.push({
      key: explicitDeleteKey,
      nodeUrl: explicitDeleteNodeUrl,
    });
  }

  await Promise.allSettled(
    keysToDelete.map((entry) => deleteJsonShard(entry.key, entry.nodeUrl))
  );
};

export const rollbackNewJsonShard = async (
  shardRes?: Partial<WriteJsonShardResult> | null
): Promise<void> => {
  if (
    shardRes?.isNewUpload &&
    shardRes.jsonId &&
    isValidS3AssetKey(shardRes.jsonId) &&
    shardRes.jsonId !== shardRes.previousKeyToDelete
  ) {
    await deleteJsonShard(shardRes.jsonId, shardRes.nodeUrl);
  }
};

export interface ReadJsonShardParams<T> {
  jsonId?: string;
  nodeUrl?: string;
  kind: CachedShardKind;
  signal?: AbortSignal;
  validate?: (parsed: any) => parsed is T;
}

export const readJsonShard = async <T = any>(
  params: ReadJsonShardParams<T>
): Promise<T | null> => {
  const { jsonId, nodeUrl, kind, signal, validate } = params;
  const cleanKey = (jsonId || '').trim();
  if (!isValidS3AssetKey(cleanKey)) return null;

  const cached = await getCachedS3Shard<T>(cleanKey);
  if (cached !== null && cached !== undefined) {
    if (!validate || validate(cached)) {
      return cached;
    }
  }

  try {
    await ensureStorageNodesHydrated().catch(() => {});
    const cfg = resolveS3ConfigForFile(nodeUrl || cleanKey);
    let s3Res = await readTextFileFromS3(cleanKey, cfg, signal);
    if (!s3Res.success && nodeUrl && !signal?.aborted) {
      s3Res = await readTextFileFromS3(cleanKey, undefined, signal);
    }

    if (s3Res.success && s3Res.content) {
      const parsed = JSON.parse(s3Res.content);
      if (parsed !== null && parsed !== undefined && (!validate || validate(parsed))) {
        await setCachedS3Shard(cleanKey, kind, parsed);
        return parsed as T;
      }
    }
  } catch (err: any) {
    if (err?.name === 'AbortError' || signal?.aborted) throw err;
    console.warn(`[jsonShardHelper] Failed to read ${kind} shard (${cleanKey}):`, err);
  }

  return null;
};

export const deleteJsonShard = async (
  jsonId?: string,
  nodeUrl?: string
): Promise<void> => {
  const cleanKey = (jsonId || '').trim();
  if (!isValidS3AssetKey(cleanKey)) return;

  try {
    await deleteCachedS3Shard(cleanKey);
    await ensureStorageNodesHydrated().catch(() => {});
    const meta = parseStorageNodeCell(nodeUrl);
    await deleteFileFromS3Node(
      cleanKey,
      meta.nodeId || meta.url
        ? { nodeId: meta.nodeId, nodeUrl: meta.url, sizeBytes: meta.sizeBytes }
        : cleanKey,
      meta.sizeBytes,
      meta.nodeId
    ).catch(() => false);
  } catch {
    // Non-blocking S3 cleanup
  }
};

export const hydrateManyWithConcurrency = async <T, R>(
  items: T[],
  worker: (item: T) => Promise<R>,
  concurrency: number = 5
): Promise<R[]> => {
  if (!items.length) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const current = nextIndex;
      nextIndex += 1;
      results[current] = await worker(items[current]);
    }
  });

  await Promise.all(runners);
  return results;
};
