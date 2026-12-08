import {
  applyAuthenticatedCors,
  isRequestAuthenticated,
  supabaseRestRequest,
} from '../_utils/serverSecurity';
import {
  getServerPrimaryS3Config,
  scanServerBucketPhysicalUsage,
} from '../_utils/serverS3';

const DEFAULT_LOCK_BYTES = 4_500_000_000;

export default async function handler(req: any, res: any) {
  if (!applyAuthenticatedCors(req, res, 'POST, OPTIONS')) return;

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ status: 'error', message: 'Method Not Allowed' });
  }

  if (!isRequestAuthenticated(req)) {
    return res.status(401).json({ status: 'error', message: 'Authentication required.' });
  }

  const config = getServerPrimaryS3Config();
  if (!config) {
    return res.status(400).json({
      status: 'error',
      message: 'Primary Tigris S3 credentials are not configured in server runtime environment.',
    });
  }

  try {
    const { totalBytes, fileCount } = await scanServerBucketPhysicalUsage(config);
    const nowIso = new Date().toISOString();

    let ledger: {
      nodeId: string;
      usedBytes: number;
      objectCount: number;
      isLocked: boolean;
      quotaLimitBytes: number;
      lastCalibratedAt: string | null;
    } | null = null;

    // 1. Try reconciling directly via Supabase RPC
    const rpcRes = await supabaseRestRequest('rpc/reconcile_storage_node_usage', {
      method: 'POST',
      body: {
        p_node_id: 'node-01',
        p_used_bytes: totalBytes,
        p_object_count: fileCount,
      },
    }).catch(() => null);

    if (rpcRes?.ok && rpcRes.data && typeof rpcRes.data === 'object') {
      const raw = rpcRes.data as Record<string, any>;
      const limitRaw = Number(raw.quota_limit_bytes);
      const quotaLimitBytes =
        limitRaw > 0 && limitRaw !== 4831838208 ? limitRaw : DEFAULT_LOCK_BYTES;
      const usedBytes = Math.max(0, Number(raw.used_bytes) || 0);
      ledger = {
        nodeId: 'node-01',
        usedBytes,
        objectCount: Math.max(0, Number(raw.object_count) || 0),
        isLocked: Boolean(raw.is_locked) || usedBytes >= quotaLimitBytes,
        quotaLimitBytes,
        lastCalibratedAt: raw.last_calibrated_at ? String(raw.last_calibrated_at) : nowIso,
      };
    } else {
      // 2. Fallback upsert to storage_nodes if RPC is unavailable
      const existingRes = await supabaseRestRequest(
        'storage_nodes?node_id=eq.node-01&select=quota_limit_bytes,is_active&limit=1'
      ).catch(() => null);
      const existingRow =
        existingRes?.ok && Array.isArray(existingRes.data) ? existingRes.data[0] : null;
      const rawLimit = Number(existingRow?.quota_limit_bytes);
      const effectiveLimit =
        rawLimit > 0 && rawLimit !== 4831838208 ? rawLimit : DEFAULT_LOCK_BYTES;
      const isLocked = totalBytes >= effectiveLimit;

      const upsertRes = await supabaseRestRequest('storage_nodes?on_conflict=node_id', {
        method: 'POST',
        headers: {
          Prefer: 'resolution=merge-duplicates,return=representation',
        },
        body: [
          {
            node_id: 'node-01',
            label: 'Tigris Node 1 (Primary .ENV)',
            provider: 'TIGRIS_S3',
            endpoint: 'ENV_MANAGED',
            bucket: 'ENV_MANAGED',
            region: 'auto',
            access_key_id: 'ENV_MANAGED',
            encrypted_secret_key: '',
            iv: '',
            quota_limit_bytes: effectiveLimit,
            used_bytes: totalBytes,
            object_count: fileCount,
            is_locked: isLocked,
            last_calibrated_at: nowIso,
            is_active: existingRow?.is_active ?? true,
            notes: 'Ledger kuota otomatis untuk node environment utama.',
            created_by: 'admin-01',
            updated_by: 'admin-01',
            updated_at: nowIso,
            updated_datetime: nowIso,
          },
        ],
      }).catch(() => null);

      const savedRow =
        upsertRes?.ok && Array.isArray(upsertRes.data) ? upsertRes.data[0] : null;
      if (savedRow) {
        ledger = {
          nodeId: 'node-01',
          usedBytes: Math.max(0, Number(savedRow.used_bytes) || 0),
          objectCount: Math.max(0, Number(savedRow.object_count) || 0),
          isLocked: Boolean(savedRow.is_locked) || totalBytes >= effectiveLimit,
          quotaLimitBytes: Number(savedRow.quota_limit_bytes) || effectiveLimit,
          lastCalibratedAt: savedRow.last_calibrated_at ? String(savedRow.last_calibrated_at) : nowIso,
        };
      }
    }

    return res.status(200).json({
      status: 'success',
      nodeId: 'node-01',
      totalBytes,
      fileCount,
      ledger,
    });
  } catch (err: any) {
    return res.status(502).json({
      status: 'error',
      message: err?.message || 'Failed to calibrate primary storage node.',
    });
  }
}
