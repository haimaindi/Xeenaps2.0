import {
  applyAuthenticatedCors,
  isRequestAuthenticated,
} from '../_utils/serverSecurity';
import {
  buildServerS3ObjectUrl,
  createServerPresignedGetUrl,
  getPublicPrimaryS3Metadata,
  getServerPrimaryS3Config,
  normalizeSafeS3ObjectKey,
  signServerS3Request,
} from '../_utils/serverS3';

function toBinaryUint8Array(payload: any): Uint8Array | null {
  if (!payload) return null;
  if (payload instanceof Uint8Array) return payload;
  if (payload instanceof ArrayBuffer) return new Uint8Array(payload);
  if (ArrayBuffer.isView(payload)) {
    return new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
  }
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(payload)) {
    return new Uint8Array(payload);
  }
  return null;
}

function decodeBase64ToUint8Array(base64Str: string): Uint8Array {
  const clean = String(base64Str || '').split(',').pop()?.trim() || '';
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(clean, 'base64'));
  }
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export default async function handler(req: any, res: any) {
  if (!applyAuthenticatedCors(req, res, 'GET, POST, PUT, DELETE, OPTIONS')) return;

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (!isRequestAuthenticated(req)) {
    return res.status(401).json({ status: 'error', message: 'Authentication required.' });
  }

  const action = String(req.query?.action || req.body?.action || '').trim().toLowerCase();

  if (req.method === 'GET' && action === 'meta') {
    return res.status(200).json({
      status: 'success',
      primaryStorage: getPublicPrimaryS3Metadata(),
    });
  }

  const config = getServerPrimaryS3Config();
  if (!config) {
    return res.status(400).json({
      status: 'error',
      message: 'Primary Tigris S3 credentials are not configured in server runtime environment.',
    });
  }

  if (req.method === 'GET') {
    const rawKey = String(req.query?.key || '').trim();
    const safeKey = normalizeSafeS3ObjectKey(rawKey, config);
    if (!safeKey) {
      return res.status(400).json({ status: 'error', message: 'Invalid storage object key.' });
    }

    const targetUrl = buildServerS3ObjectUrl(config, safeKey);

    if (action === 'head') {
      try {
        const headers = await signServerS3Request('HEAD', targetUrl, config, null);
        const s3Res = await fetch(targetUrl, {
          method: 'HEAD',
          headers,
          signal: AbortSignal.timeout(15000),
        });
        if (!s3Res.ok) {
          return res.status(s3Res.status).json({
            status: 'error',
            message: `HTTP ${s3Res.status}: Failed to inspect object metadata`,
          });
        }
        const lenHeader = s3Res.headers.get('content-length');
        const contentLength = lenHeader ? Number(lenHeader) : undefined;
        return res.status(200).json({
          status: 'success',
          contentLength:
            typeof contentLength === 'number' && Number.isFinite(contentLength) && contentLength >= 0
              ? Math.trunc(contentLength)
              : null,
        });
      } catch (err: any) {
        return res.status(502).json({
          status: 'error',
          message: err?.message || 'Failed to inspect object metadata.',
        });
      }
    }

    if (action === 'read_text' || action === 'read_binary') {
      try {
        const headers = await signServerS3Request('GET', targetUrl, config, null);
        const s3Res = await fetch(targetUrl, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(30000),
        });
        if (!s3Res.ok) {
          return res.status(s3Res.status).json({
            status: 'error',
            message: `HTTP ${s3Res.status}: ${s3Res.statusText || 'Failed to read from S3'}`,
          });
        }

        if (action === 'read_text') {
          const content = await s3Res.text();
          return res.status(200).json({ status: 'success', content });
        }

        const buf = await s3Res.arrayBuffer();
        const contentType = s3Res.headers.get('content-type') || 'application/octet-stream';
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'private, max-age=300');
        return res.status(200).send(new Uint8Array(buf));
      } catch (err: any) {
        return res.status(502).json({
          status: 'error',
          message: err?.message || 'Failed to read object from primary storage.',
        });
      }
    }

    return res.status(400).json({ status: 'error', message: 'Unsupported GET action.' });
  }

  if (req.method === 'PUT' || (req.method === 'POST' && (action === 'put_text' || action === 'put_base64'))) {
    const rawKey = String(req.query?.key || req.body?.key || '').trim();
    const safeKey = normalizeSafeS3ObjectKey(rawKey, config);
    if (!safeKey) {
      return res.status(400).json({ status: 'error', message: 'Invalid upload object key.' });
    }

    const uploadUrl = buildServerS3ObjectUrl(config, safeKey);
    let bodyBytes: Uint8Array | null = null;
    let contentType = 'application/octet-stream';

    if (req.method === 'PUT') {
      bodyBytes = toBinaryUint8Array(req.body);
      if (!bodyBytes) {
        return res.status(400).json({ status: 'error', message: 'Binary upload payload is required.' });
      }
      contentType =
        String(req.headers?.['x-file-content-type'] || req.query?.contentType || '').trim() ||
        'application/octet-stream';
    } else if (action === 'put_text') {
      const textContent = String(req.body?.content ?? '');
      bodyBytes = new TextEncoder().encode(textContent);
      contentType = String(req.body?.contentType || 'text/plain;charset=utf-8').trim();
    } else if (action === 'put_base64') {
      const b64 = String(req.body?.contentBase64 || '');
      if (!b64) {
        return res.status(400).json({ status: 'error', message: 'Base64 payload is required.' });
      }
      bodyBytes = decodeBase64ToUint8Array(b64);
      contentType = String(req.body?.contentType || 'application/octet-stream').trim();
    }

    if (!bodyBytes) {
      return res.status(400).json({ status: 'error', message: 'Empty upload payload.' });
    }

    try {
      const authHeaders = await signServerS3Request('PUT', uploadUrl, config, bodyBytes, contentType);
      const exactBodyBuffer = bodyBytes.buffer.slice(
        bodyBytes.byteOffset,
        bodyBytes.byteOffset + bodyBytes.byteLength
      ) as ArrayBuffer;

      const s3Res = await fetch(uploadUrl, {
        method: 'PUT',
        headers: authHeaders,
        body: exactBodyBuffer,
        signal: AbortSignal.timeout(45000),
      });

      if (!s3Res.ok) {
        const errBody = await s3Res.text().catch(() => '');
        return res.status(s3Res.status).json({
          status: 'error',
          message: `S3 upload failed (HTTP ${s3Res.status}${errBody ? `: ${errBody.slice(0, 120)}` : ''})`,
        });
      }

      const presignedUrl = await createServerPresignedGetUrl(safeKey, config, 3600).catch(
        () => uploadUrl
      );

      return res.status(200).json({
        status: 'success',
        fileId: safeKey,
        storageNodeUrl: uploadUrl,
        presignedUrl,
        sizeBytes: bodyBytes.byteLength,
      });
    } catch (err: any) {
      return res.status(502).json({
        status: 'error',
        message: err?.message || 'Failed to upload object to primary storage.',
      });
    }
  }

  if (req.method === 'POST') {
    if (action === 'presign') {
      const rawKey = String(req.body?.key || '').trim();
      const safeKey = normalizeSafeS3ObjectKey(rawKey, config);
      if (!safeKey) {
        return res.status(400).json({ status: 'error', message: 'Invalid storage object key.' });
      }
      const expiresIn = Number(req.body?.expiresIn || 3600);
      const url = await createServerPresignedGetUrl(safeKey, config, expiresIn);
      return res.status(200).json({ status: 'success', url });
    }

    if (action === 'delete') {
      const rawKey = String(req.body?.key || '').trim();
      const safeKey = normalizeSafeS3ObjectKey(rawKey, config);
      if (!safeKey) {
        return res.status(400).json({ status: 'error', message: 'Invalid storage object key.' });
      }
      const targetUrl = buildServerS3ObjectUrl(config, safeKey);
      try {
        const authHeaders = await signServerS3Request('DELETE', targetUrl, config, null);
        const s3Res = await fetch(targetUrl, {
          method: 'DELETE',
          headers: authHeaders,
          signal: AbortSignal.timeout(15000),
        });
        const deleted = s3Res.ok || s3Res.status === 204;
        return res.status(deleted ? 200 : s3Res.status).json({
          status: deleted ? 'success' : 'error',
          deleted,
        });
      } catch (err: any) {
        return res.status(502).json({
          status: 'error',
          deleted: false,
          message: err?.message || 'Failed to delete object from primary storage.',
        });
      }
    }

    if (action === 'test') {
      const startTime = Date.now();
      const cleanEndpoint = config.endpoint.trim().replace(/\/+$/, '');
      const bucketUrl = `${cleanEndpoint}/${config.bucket}`;
      try {
        const headStart = Date.now();
        const headHeaders = await signServerS3Request('HEAD', bucketUrl, config, null);
        const headRes = await fetch(bucketUrl, {
          method: 'HEAD',
          headers: headHeaders,
          signal: AbortSignal.timeout(15000),
        }).catch(() => null);

        const corsEnabled = Boolean(headRes?.headers?.has('access-control-allow-origin'));
        const testFileKey = `ping_test_${Date.now()}.txt`;
        const uploadUrl = buildServerS3ObjectUrl(config, testFileKey);
        const testPayload = new TextEncoder().encode(`xeenaps_ping_${Date.now()}`);
        const putHeaders = await signServerS3Request('PUT', uploadUrl, config, testPayload, 'text/plain');
        const putRes = await fetch(uploadUrl, {
          method: 'PUT',
          headers: putHeaders,
          body: testPayload.buffer.slice(
            testPayload.byteOffset,
            testPayload.byteOffset + testPayload.byteLength
          ) as ArrayBuffer,
          signal: AbortSignal.timeout(15000),
        });

        let canRead = false;
        const canWrite = putRes.ok;

        if (canWrite) {
          const getHeaders = await signServerS3Request('GET', uploadUrl, config, null);
          const getRes = await fetch(uploadUrl, {
            method: 'GET',
            headers: getHeaders,
            signal: AbortSignal.timeout(15000),
          });
          canRead = getRes.ok;

          const delHeaders = await signServerS3Request('DELETE', uploadUrl, config, null);
          await fetch(uploadUrl, {
            method: 'DELETE',
            headers: delHeaders,
            signal: AbortSignal.timeout(15000),
          }).catch(() => {});
        }

        const latency = Date.now() - (headStart || startTime);
        return res.status(200).json({
          status: 'success',
          connected: canWrite && canRead,
          canRead,
          canWrite,
          corsEnabled,
          latencyMs: latency,
          endpoint: config.endpoint,
          bucket: config.bucket,
          message:
            canWrite && canRead
              ? `Koneksi server ke Tigris S3 (${config.bucket}) berhasil (PUT, GET, DELETE verified).`
              : `Koneksi gagal pada operasi ${!canWrite ? 'Write/PUT' : 'Read/GET'} (HTTP ${putRes.status}).`,
        });
      } catch (err: any) {
        return res.status(502).json({
          status: 'error',
          connected: false,
          canRead: false,
          canWrite: false,
          corsEnabled: false,
          latencyMs: Date.now() - startTime,
          endpoint: config.endpoint,
          bucket: config.bucket,
          message: err?.message || 'Koneksi ke S3 Storage gagal.',
        });
      }
    }

    return res.status(400).json({ status: 'error', message: 'Unsupported POST action.' });
  }

  return res.status(405).json({ status: 'error', message: 'Method Not Allowed' });
}
