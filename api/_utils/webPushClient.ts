export interface WebPushSubscriptionInput {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export interface VapidDetailsInput {
  subject: string;
  publicKey: string;
  privateKey: string;
}

export class WebPushSendError extends Error {
  statusCode: number;
  body: string;
  endpoint: string;

  constructor(message: string, statusCode: number, body: string, endpoint: string) {
    super(message);
    this.name = 'WebPushSendError';
    this.statusCode = statusCode;
    this.body = body;
    this.endpoint = endpoint;
  }
}

const textEncoder = new TextEncoder();

function getWebCrypto(): Crypto {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
    return globalThis.crypto;
  }
  throw new Error('Web Crypto API (crypto.subtle) is unavailable in this runtime.');
}

export function normalizeBase64Url(input: string): string {
  return String(input || '')
    .trim()
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function toBase64Url(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url');
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function fromBase64Url(input: string): Uint8Array {
  const normalized = normalizeBase64Url(input);
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(normalized, 'base64url'));
  }
  const pad = '='.repeat((4 - (normalized.length % 4)) % 4);
  const base64 = normalized.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const binary = atob(base64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function concatBytes(...chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function hmacSha256(keyBytes: Uint8Array, dataBytes: Uint8Array): Promise<Uint8Array> {
  const webCrypto = getWebCrypto();
  const key = await webCrypto.subtle.importKey(
    'raw',
    toArrayBuffer(keyBytes),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await webCrypto.subtle.sign('HMAC', key, toArrayBuffer(dataBytes));
  return new Uint8Array(sig);
}

async function hkdfSha256SingleBlock(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  length: number
): Promise<Uint8Array> {
  const prk = await hmacSha256(salt, ikm);
  const infoWithCounter = concatBytes(info, new Uint8Array([1]));
  const okm = await hmacSha256(prk, infoWithCounter);
  return okm.slice(0, length);
}

function validateVapidSubject(subject: string): string {
  const trimmed = String(subject || '').trim();
  if (!trimmed) {
    throw new Error('VAPID subject is required.');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid VAPID subject URL: ${trimmed}`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'mailto:') {
    throw new Error(`VAPID subject must use https: or mailto: scheme (${trimmed}).`);
  }
  return trimmed;
}

export async function generateVapidKeysWebCrypto(): Promise<{
  publicKey: string;
  privateKey: string;
}> {
  const webCrypto = getWebCrypto();
  const keyPair = await webCrypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );

  const rawPub = new Uint8Array(await webCrypto.subtle.exportKey('raw', keyPair.publicKey));
  const jwkPriv = await webCrypto.subtle.exportKey('jwk', keyPair.privateKey);
  const privB64 = normalizeBase64Url(String(jwkPriv.d || ''));

  if (rawPub.byteLength !== 65 || fromBase64Url(privB64).byteLength !== 32) {
    throw new Error('Failed to generate valid P-256 VAPID keypair.');
  }

  return {
    publicKey: toBase64Url(rawPub),
    privateKey: privB64,
  };
}

async function createVapidAuthorizationHeader(
  audience: string,
  vapid: VapidDetailsInput
): Promise<string> {
  const webCrypto = getWebCrypto();
  const subject = validateVapidSubject(vapid.subject);
  const pubB64 = normalizeBase64Url(vapid.publicKey);
  const privB64 = normalizeBase64Url(vapid.privateKey);

  const pubBytes = fromBase64Url(pubB64);
  const privBytes = fromBase64Url(privB64);

  if (pubBytes.byteLength !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('VAPID public key must be 65 bytes uncompressed P-256 point.');
  }
  if (privBytes.byteLength !== 32) {
    throw new Error('VAPID private key must be 32 bytes.');
  }

  const x = toBase64Url(pubBytes.slice(1, 33));
  const y = toBase64Url(pubBytes.slice(33, 65));

  const signingKey = await webCrypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x,
      y,
      d: privB64,
      ext: true,
    },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const headerB64 = toBase64Url(textEncoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;
  const payloadB64 = toBase64Url(
    textEncoder.encode(
      JSON.stringify({
        aud: audience,
        exp,
        sub: subject,
      })
    )
  );

  const signingInput = `${headerB64}.${payloadB64}`;
  const rawSig = new Uint8Array(
    await webCrypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      signingKey,
      toArrayBuffer(textEncoder.encode(signingInput))
    )
  );

  const jwt = `${signingInput}.${toBase64Url(rawSig)}`;
  return `vapid t=${jwt}, k=${pubB64}`;
}

export async function encryptAes128GcmWebPushPayload(
  userPublicKeyB64: string,
  userAuthB64: string,
  payloadText: string
): Promise<Uint8Array> {
  const webCrypto = getWebCrypto();

  const uaPublicBytes = fromBase64Url(userPublicKeyB64);
  const authSecretBytes = fromBase64Url(userAuthB64);

  if (uaPublicBytes.byteLength !== 65 || uaPublicBytes[0] !== 0x04) {
    throw new Error('Invalid subscription p256dh public key (expected 65 bytes).');
  }
  if (authSecretBytes.byteLength < 16) {
    throw new Error('Invalid subscription auth secret (expected at least 16 bytes).');
  }

  const uaPublicKey = await webCrypto.subtle.importKey(
    'raw',
    toArrayBuffer(uaPublicBytes),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const asKeyPair = await webCrypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );

  const asPublicBytes = new Uint8Array(
    await webCrypto.subtle.exportKey('raw', asKeyPair.publicKey)
  );

  const ecdhSecret = new Uint8Array(
    await webCrypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPublicKey },
      asKeyPair.privateKey,
      256
    )
  );

  const salt = webCrypto.getRandomValues(new Uint8Array(16));

  // RFC 8291 Section 3.3 / 3.4:
  // IKM = HKDF-Expand(HKDF-Extract(auth_secret, ecdh_secret), "WebPush: info\0" || ua_public || as_public, 32)
  const keyInfo = concatBytes(
    textEncoder.encode('WebPush: info\0'),
    uaPublicBytes,
    asPublicBytes
  );
  const ikm = await hkdfSha256SingleBlock(authSecretBytes, ecdhSecret, keyInfo, 32);

  // CEK & Nonce per RFC 8291 / RFC 8188
  const cek = await hkdfSha256SingleBlock(
    salt,
    ikm,
    textEncoder.encode('Content-Encoding: aes128gcm\0'),
    16
  );
  const nonce = await hkdfSha256SingleBlock(
    salt,
    ikm,
    textEncoder.encode('Content-Encoding: nonce\0'),
    12
  );

  const payloadBytes = textEncoder.encode(payloadText);
  const paddedPlaintext = concatBytes(payloadBytes, new Uint8Array([0x02]));

  const aesKey = await webCrypto.subtle.importKey(
    'raw',
    toArrayBuffer(cek),
    { name: 'AES-GCM' },
    false,
    ['encrypt']
  );

  const ciphertext = new Uint8Array(
    await webCrypto.subtle.encrypt(
      {
        name: 'AES-GCM',
        iv: toArrayBuffer(nonce),
        tagLength: 128,
      },
      aesKey,
      toArrayBuffer(paddedPlaintext)
    )
  );

  // RFC 8188 header: salt (16B) || rs (4B BE, 4096) || idlen (1B, 65) || keyid (asPublicBytes, 65B)
  const header = new Uint8Array(21 + asPublicBytes.byteLength);
  header.set(salt, 0);
  const view = new DataView(header.buffer);
  view.setUint32(16, 4096, false);
  header[20] = asPublicBytes.byteLength;
  header.set(asPublicBytes, 21);

  return concatBytes(header, ciphertext);
}

export async function sendWebPushNotification(
  subscription: WebPushSubscriptionInput,
  payload: string,
  vapid: VapidDetailsInput,
  options: { ttlSeconds?: number; urgency?: 'very-low' | 'low' | 'normal' | 'high'; timeoutMs?: number } = {}
): Promise<{ statusCode: number; body: string }> {
  const endpoint = String(subscription?.endpoint || '').trim();
  if (!endpoint) {
    throw new Error('Subscription endpoint is required.');
  }

  let parsedEndpoint: URL;
  try {
    parsedEndpoint = new URL(endpoint);
  } catch {
    throw new Error(`Invalid subscription endpoint URL: ${endpoint}`);
  }

  const p256dh = String(subscription?.keys?.p256dh || '').trim();
  const auth = String(subscription?.keys?.auth || '').trim();
  if (!p256dh || !auth) {
    throw new Error('Subscription keys (p256dh, auth) are required.');
  }

  const audience = `${parsedEndpoint.protocol}//${parsedEndpoint.host}`;
  const [authorization, encryptedBody] = await Promise.all([
    createVapidAuthorizationHeader(audience, vapid),
    encryptAes128GcmWebPushPayload(p256dh, auth, payload),
  ]);

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 15000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: authorization,
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(options.ttlSeconds ?? 2419200),
        Urgency: options.urgency ?? 'normal',
      },
      body: toArrayBuffer(encryptedBody),
      signal: controller.signal,
    });

    const responseText = await response.text().catch(() => '');
    if (!response.ok) {
      throw new WebPushSendError(
        `Push service HTTP ${response.status}${responseText ? `: ${responseText.slice(0, 200)}` : ''}`,
        response.status,
        responseText,
        endpoint
      );
    }

    return {
      statusCode: response.status,
      body: responseText,
    };
  } finally {
    clearTimeout(timer);
  }
}
