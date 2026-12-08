export interface ServerS3Config {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface PublicPrimaryS3Metadata {
  configured: boolean;
  endpoint: string;
  bucket: string;
  region: string;
}

const encoder = new TextEncoder();

export function getServerPrimaryS3Config(): ServerS3Config | null {
  const endpoint = String(
    process.env.TIGRIS_STORAGE_ENDPOINT ||
      process.env.VITE_TIGRIS_STORAGE_ENDPOINT ||
      process.env.S3_ENDPOINT ||
      process.env.VITE_S3_ENDPOINT ||
      'https://t3.storage.dev'
  )
    .trim()
    .replace(/\/+$/, '');

  const region = String(
    process.env.TIGRIS_STORAGE_REGION ||
      process.env.VITE_TIGRIS_STORAGE_REGION ||
      process.env.S3_REGION ||
      'auto'
  ).trim() || 'auto';

  const bucket = String(
    process.env.TIGRIS_STORAGE_BUCKET ||
      process.env.VITE_TIGRIS_STORAGE_BUCKET ||
      process.env.S3_BUCKET ||
      process.env.VITE_S3_BUCKET ||
      ''
  ).trim();

  const accessKeyId = String(
    process.env.TIGRIS_STORAGE_ACCESS_KEY_ID ||
      process.env.VITE_TIGRIS_STORAGE_ACCESS_KEY_ID ||
      process.env.S3_ACCESS_KEY_ID ||
      process.env.VITE_S3_ACCESS_KEY_ID ||
      ''
  ).trim();

  const secretAccessKey = String(
    process.env.TIGRIS_STORAGE_SECRET_ACCESS_KEY ||
      process.env.VITE_TIGRIS_STORAGE_SECRET_ACCESS_KEY ||
      process.env.S3_SECRET_ACCESS_KEY ||
      process.env.VITE_S3_SECRET_ACCESS_KEY ||
      ''
  ).trim();

  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
    return null;
  }

  return {
    endpoint,
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
  };
}

export function getPublicPrimaryS3Metadata(): PublicPrimaryS3Metadata {
  const config = getServerPrimaryS3Config();
  if (!config) {
    return {
      configured: false,
      endpoint: '',
      bucket: '',
      region: 'auto',
    };
  }
  return {
    configured: true,
    endpoint: config.endpoint,
    bucket: config.bucket,
    region: config.region || 'auto',
  };
}

export function normalizeSafeS3ObjectKey(
  rawKeyOrUrl: string,
  config: ServerS3Config
): string | null {
  const raw = String(rawKeyOrUrl || '').trim();
  if (!raw) return null;

  let key = raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      const expectedOrigin = new URL(config.endpoint).origin;
      if (parsed.origin !== expectedOrigin) {
        return null;
      }
      const bucketPrefix = `/${config.bucket}/`;
      if (!parsed.pathname.startsWith(bucketPrefix)) {
        return null;
      }
      key = decodeURIComponent(parsed.pathname.slice(bucketPrefix.length));
    } catch {
      return null;
    }
  } else {
    key = key.replace(/^\/+/, '');
    const bucketPrefix = `${config.bucket}/`;
    if (key.startsWith(bucketPrefix)) {
      key = key.slice(bucketPrefix.length);
    }
  }

  key = key.replace(/^\/+/, '').trim();
  if (!key || key.length > 512) return null;
  if (/[\x00-\x1f\x7f]/.test(key)) return null;

  const segments = key.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return null;
  }

  return key;
}

export function buildServerS3ObjectUrl(config: ServerS3Config, objectKey: string): string {
  const cleanEndpoint = config.endpoint.trim().replace(/\/+$/, '');
  const cleanKey = objectKey.replace(/^\/+/, '');
  return `${cleanEndpoint}/${config.bucket}/${cleanKey}`;
}

async function hmacSha256(key: ArrayBuffer | Uint8Array, message: string): Promise<ArrayBuffer> {
  const keyBuf =
    key instanceof Uint8Array
      ? (key.buffer.slice(key.byteOffset, key.byteOffset + key.byteLength) as ArrayBuffer)
      : key;
  const cryptoKey = await globalThis.crypto.subtle.importKey(
    'raw',
    keyBuf,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return await globalThis.crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(message));
}

async function getSignatureKey(
  secretKey: string,
  dateStamp: string,
  region: string,
  service: string = 's3'
): Promise<ArrayBuffer> {
  const kDate = await hmacSha256(encoder.encode(`AWS4${secretKey}`), dateStamp);
  const kRegion = await hmacSha256(kDate, region);
  const kService = await hmacSha256(kRegion, service);
  return await hmacSha256(kService, 'aws4_request');
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function signServerS3Request(
  method: string,
  url: string,
  config: ServerS3Config,
  bodyBuffer?: ArrayBuffer | Uint8Array | null,
  contentType: string = 'application/octet-stream'
): Promise<Record<string, string>> {
  const parsedUrl = new URL(url);
  const host = parsedUrl.host;
  const path = parsedUrl.pathname;

  const queryEntries = Array.from(parsedUrl.searchParams.entries()).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  const canonicalQueryString = queryEntries
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]/g, '').split('.')[0] + 'Z';
  const dateStamp = amzDate.substring(0, 8);
  const region = config.region || 'auto';

  let payloadHash = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  if (bodyBuffer) {
    const bufferData: ArrayBuffer =
      bodyBuffer instanceof Uint8Array
        ? (bodyBuffer.buffer.slice(
            bodyBuffer.byteOffset,
            bodyBuffer.byteOffset + bodyBuffer.byteLength
          ) as ArrayBuffer)
        : bodyBuffer;
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bufferData);
    payloadHash = toHex(digest);
  }

  const canonicalHeaders = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';

  const canonicalRequest = [
    method.toUpperCase(),
    path,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const requestHashBuffer = await globalThis.crypto.subtle.digest(
    'SHA-256',
    encoder.encode(canonicalRequest)
  );
  const requestHash = toHex(requestHashBuffer);

  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, requestHash].join('\n');

  const signingKey = await getSignatureKey(config.secretAccessKey, dateStamp, region, 's3');
  const signatureBuffer = await hmacSha256(signingKey, stringToSign);
  const signature = toHex(signatureBuffer);

  const authorizationHeader = `AWS4-HMAC-SHA256 Credential=${config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const headers: Record<string, string> = {
    Host: host,
    'x-amz-date': amzDate,
    'x-amz-content-sha256': payloadHash,
    Authorization: authorizationHeader,
  };

  if (contentType && method.toUpperCase() === 'PUT') {
    headers['Content-Type'] = contentType;
  }

  return headers;
}

export async function createServerPresignedGetUrl(
  objectKey: string,
  config: ServerS3Config,
  expiresInSeconds: number = 3600
): Promise<string> {
  const safeExpires = Math.min(604800, Math.max(60, Math.trunc(Number(expiresInSeconds) || 3600)));
  const rawTarget = buildServerS3ObjectUrl(config, objectKey);
  const parsedUrl = new URL(rawTarget);
  const host = parsedUrl.host;
  const path = parsedUrl.pathname;

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]/g, '').split('.')[0] + 'Z';
  const dateStamp = amzDate.substring(0, 8);
  const region = config.region || 'auto';
  const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;

  const queryParams = [
    'X-Amz-Algorithm=AWS4-HMAC-SHA256',
    `X-Amz-Credential=${encodeURIComponent(`${config.accessKeyId}/${credentialScope}`)}`,
    `X-Amz-Date=${amzDate}`,
    `X-Amz-Expires=${safeExpires}`,
    'X-Amz-SignedHeaders=host',
  ];
  const canonicalQueryString = queryParams.join('&');
  const canonicalHeaders = `host:${host}\n`;
  const signedHeaders = 'host';
  const payloadHash = 'UNSIGNED-PAYLOAD';

  const canonicalRequest = [
    'GET',
    path,
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const requestHashBuffer = await globalThis.crypto.subtle.digest(
    'SHA-256',
    encoder.encode(canonicalRequest)
  );
  const requestHash = toHex(requestHashBuffer);
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, requestHash].join('\n');

  const signingKey = await getSignatureKey(config.secretAccessKey, dateStamp, region, 's3');
  const signatureBuffer = await hmacSha256(signingKey, stringToSign);
  const signature = toHex(signatureBuffer);

  return `${parsedUrl.origin}${path}?${canonicalQueryString}&X-Amz-Signature=${signature}`;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractXmlTag(xml: string, tagName: string): string | null {
  const re = new RegExp(`<${tagName}>([\\s\\S]*?)<\\/${tagName}>`, 'i');
  const match = xml.match(re);
  return match ? decodeXmlEntities(match[1].trim()) : null;
}

export async function scanServerBucketPhysicalUsage(
  config: ServerS3Config
): Promise<{ totalBytes: number; fileCount: number }> {
  const cleanEndpoint = config.endpoint.trim().replace(/\/+$/, '');
  let totalBytes = 0;
  let fileCount = 0;
  let continuationToken: string | null = null;
  let isTruncated = true;
  let pageCount = 0;

  while (isTruncated && pageCount < 50) {
    pageCount++;
    let queryUrl = `${cleanEndpoint}/${config.bucket}?list-type=2`;
    if (continuationToken) {
      queryUrl += `&continuation-token=${encodeURIComponent(continuationToken)}`;
    }

    const authHeaders = await signServerS3Request('GET', queryUrl, config, null);
    const res = await fetch(queryUrl, {
      method: 'GET',
      headers: authHeaders,
      signal: AbortSignal.timeout(20000),
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: Failed to inspect bucket ${config.bucket}`);
    }

    const xmlText = await res.text();

    const errorBlockMatch = xmlText.match(/<Error>([\s\S]*?)<\/Error>/i);
    if (errorBlockMatch) {
      const errMsg = extractXmlTag(errorBlockMatch[1], 'Message') || 'S3 Inspection Error';
      throw new Error(errMsg);
    }

    const contentsRegex = /<Contents>([\s\S]*?)<\/Contents>/gi;
    let contentMatch: RegExpExecArray | null;
    while ((contentMatch = contentsRegex.exec(xmlText)) !== null) {
      const sizeStr = extractXmlTag(contentMatch[1], 'Size');
      if (sizeStr !== null) {
        const sizeVal = parseInt(sizeStr, 10);
        if (!Number.isNaN(sizeVal) && sizeVal >= 0) {
          totalBytes += sizeVal;
          fileCount++;
        }
      }
    }

    const truncatedStr = extractXmlTag(xmlText, 'IsTruncated');
    isTruncated = (truncatedStr || '').toLowerCase() === 'true';

    if (isTruncated) {
      continuationToken = extractXmlTag(xmlText, 'NextContinuationToken');
      if (!continuationToken) break;
    }
  }

  return { totalBytes, fileCount };
}
