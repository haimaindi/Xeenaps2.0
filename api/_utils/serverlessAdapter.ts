type HandlerLoader = () => Promise<{ default: (req: any, res: any) => any }>;

const API_ROUTE_LOADERS: Record<string, HandlerLoader> = {
  '/api/health': () => import('../health'),
  '/api/auth/session': () => import('../auth/session'),
  '/api/db-config': () => import('../db-config'),
  '/api/db-sync': () => import('../db-sync'),
  '/api/db-migrate': () => import('../db-migrate'),
  '/api/neon/query': () => import('../neon/query'),
  '/api/gemini/models': () => import('../gemini/models'),
  '/api/gemini/generate': () => import('../gemini/generate'),
  '/api/gemini/stream': () => import('../gemini/stream'),
  '/api/gemini/generate-image': () => import('../gemini/generate-image'),
  '/api/generate-image': () => import('../generate-image'),
  '/api/gemini/tts': () => import('../gemini-tts'),
  '/api/gemini-tts': () => import('../gemini-tts'),
  '/api/tts/piper': () => import('../tts-piper'),
  '/api/tts-piper': () => import('../tts-piper'),
  '/api/glm/generate': () => import('../glm/generate'),
  '/api/glm/queue-status': () => import('../glm/queue-status'),
  '/api/fetch-public-doc': () => import('../fetch-public-doc'),
  '/api/search-video': () => import('../search-video'),
  '/api/search-image': () => import('../search-image'),
  '/api/download-image': () => import('../download-image'),
  '/api/generate-podcast': () => import('../generate-podcast'),
  '/api/audio/validate': () => import('../audio-validate'),
  '/api/audio-validate': () => import('../audio-validate'),
  '/api/cron-ping': () => import('../cron-ping'),
  '/api/push-subscribe': () => import('../push-subscribe'),
  '/api/push-dispatch': () => import('../push-dispatch'),
  '/api/client-env': () => import('../client-env'),
  '/api/config/public': () => import('../client-env'),
  '/api/storage/calibrate': () => import('../storage/calibrate'),
  '/api/storage/s3': () => import('../storage/s3'),
};

export function hydrateProcessEnv(env?: Record<string, unknown>): void {
  if (!env || typeof globalThis === 'undefined') return;
  const g = globalThis as any;
  if (!g.process) {
    g.process = { env: {} };
  }
  if (!g.process.env) {
    g.process.env = {};
  }
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string' && !g.process.env[key]) {
      g.process.env[key] = value;
    }
  }
  // Cross-map VITE_ and non-VITE_ Supabase aliases
  if (g.process.env.SUPABASE_URL && !g.process.env.VITE_SUPABASE_URL) {
    g.process.env.VITE_SUPABASE_URL = g.process.env.SUPABASE_URL;
  } else if (g.process.env.VITE_SUPABASE_URL && !g.process.env.SUPABASE_URL) {
    g.process.env.SUPABASE_URL = g.process.env.VITE_SUPABASE_URL;
  }
  if (g.process.env.SUPABASE_ANON_KEY && !g.process.env.VITE_SUPABASE_ANON_KEY) {
    g.process.env.VITE_SUPABASE_ANON_KEY = g.process.env.SUPABASE_ANON_KEY;
  } else if (g.process.env.VITE_SUPABASE_ANON_KEY && !g.process.env.SUPABASE_ANON_KEY) {
    g.process.env.SUPABASE_ANON_KEY = g.process.env.VITE_SUPABASE_ANON_KEY;
  }
}

export function normalizeApiPathname(rawPathname: string): string {
  let clean = (rawPathname || '/').replace(/\/+$/, '') || '/';
  if (clean.startsWith('/.netlify/functions/api')) {
    const suffix = clean.slice('/.netlify/functions/api'.length);
    clean = suffix ? (suffix.startsWith('/') ? `/api${suffix}` : `/api/${suffix}`) : '/api';
  }
  return clean;
}

function buildQueryObject(searchParams: URLSearchParams): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  searchParams.forEach((value, key) => {
    const existing = query[key];
    if (existing === undefined) {
      query[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      query[key] = [existing, value];
    }
  });
  return query;
}

async function parseRequestBody(request: Request, method: string): Promise<any> {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return {};
  }
  const contentType = String(request.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/octet-stream')) {
    const ab = await request.arrayBuffer().catch(() => new ArrayBuffer(0));
    return new Uint8Array(ab);
  }

  const rawText = await request.text().catch(() => '');
  if (!rawText) return {};

  if (contentType.includes('application/json')) {
    try {
      return JSON.parse(rawText);
    } catch {
      return {};
    }
  }

  if (contentType.includes('application/x-www-form-urlencoded')) {
    const params = new URLSearchParams(rawText);
    return Object.fromEntries(params.entries());
  }

  const trimmed = rawText.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return rawText;
    }
  }
  return rawText;
}

export async function dispatchWebRequestToApi(
  request: Request,
  options?: {
    env?: Record<string, unknown>;
    waitUntil?: (promise: Promise<any>) => void;
    overridePath?: string;
  }
): Promise<Response> {
  hydrateProcessEnv(options?.env);

  const url = new URL(request.url);
  const apiPath = normalizeApiPathname(options?.overridePath || url.pathname);
  const loader = API_ROUTE_LOADERS[apiPath];

  if (!loader) {
    return new Response(
      JSON.stringify({
        status: 'error',
        message: `API endpoint not found: ${apiPath}`,
      }),
      {
        status: 404,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      }
    );
  }

  const method = request.method.toUpperCase();
  const headersObj: Record<string, string> = {};
  request.headers.forEach((value, key) => {
    headersObj[key.toLowerCase()] = value;
  });
  if (!headersObj.host && url.host) {
    headersObj.host = url.host;
  }

  const body = await parseRequestBody(request, method);
  const query = buildQueryObject(url.searchParams);

  const reqListeners = new Map<string, Set<(...args: any[]) => void>>();
  const resListeners = new Map<string, Set<(...args: any[]) => void>>();

  const addListener = (
    map: Map<string, Set<(...args: any[]) => void>>,
    event: string,
    fn: (...args: any[]) => void
  ) => {
    if (!fn) return;
    let set = map.get(event);
    if (!set) {
      set = new Set();
      map.set(event, set);
    }
    set.add(fn);
  };

  const removeListener = (
    map: Map<string, Set<(...args: any[]) => void>>,
    event: string,
    fn: (...args: any[]) => void
  ) => {
    map.get(event)?.delete(fn);
  };

  const emitEvent = (map: Map<string, Set<(...args: any[]) => void>>, event: string) => {
    const set = map.get(event);
    if (!set) return;
    for (const fn of Array.from(set)) {
      try {
        fn();
      } catch {
        // Ignore listener cleanup errors
      }
    }
  };

  const reqShim: any = {
    method,
    url: url.pathname + url.search,
    path: apiPath,
    headers: headersObj,
    query,
    body,
    aborted: false,
    destroyed: false,
    on: (ev: string, fn: (...args: any[]) => void) => addListener(reqListeners, ev, fn),
    once: (ev: string, fn: (...args: any[]) => void) => addListener(reqListeners, ev, fn),
    off: (ev: string, fn: (...args: any[]) => void) => removeListener(reqListeners, ev, fn),
    removeListener: (ev: string, fn: (...args: any[]) => void) => removeListener(reqListeners, ev, fn),
  };

  const responseHeaders = new Headers();
  const encoder = new TextEncoder();
  let statusCode = 200;
  let responseResolved = false;
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  let resolveResponse!: (res: Response) => void;

  const responsePromise = new Promise<Response>((resolve) => {
    resolveResponse = resolve;
  });

  const finalizeBufferedResponse = (bodyInit: BodyInit | null) => {
    if (responseResolved || resShim.destroyed) return;
    responseResolved = true;
    resShim.headersSent = true;
    resShim.writableEnded = true;
    resShim.writableFinished = true;
    resolveResponse(
      new Response(bodyInit, {
        status: statusCode,
        headers: responseHeaders,
      })
    );
  };

  const ensureStreamingStarted = () => {
    if (streamController || responseResolved) return;
    resShim.headersSent = true;
    responseResolved = true;

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller;
      },
      cancel() {
        resShim.destroyed = true;
        reqShim.aborted = true;
        reqShim.destroyed = true;
        emitEvent(resListeners, 'close');
        emitEvent(reqListeners, 'aborted');
      },
    });

    resolveResponse(
      new Response(stream, {
        status: statusCode,
        headers: responseHeaders,
      })
    );
  };

  const toUint8Array = (chunk: any): Uint8Array<ArrayBuffer> => {
    if (chunk instanceof ArrayBuffer) {
      return new Uint8Array(chunk);
    }
    if (chunk instanceof Uint8Array) {
      const copy = new Uint8Array(new ArrayBuffer(chunk.byteLength));
      copy.set(chunk);
      return copy;
    }
    if (ArrayBuffer.isView(chunk)) {
      const view = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      const copy = new Uint8Array(new ArrayBuffer(view.byteLength));
      copy.set(view);
      return copy;
    }
    const encoded = encoder.encode(String(chunk ?? ''));
    const copy = new Uint8Array(new ArrayBuffer(encoded.byteLength));
    copy.set(encoded);
    return copy;
  };

  const resShim: any = {
    headersSent: false,
    writableEnded: false,
    writableFinished: false,
    destroyed: false,
    closed: false,
    statusCode: 200,
    on: (ev: string, fn: (...args: any[]) => void) => addListener(resListeners, ev, fn),
    once: (ev: string, fn: (...args: any[]) => void) => addListener(resListeners, ev, fn),
    off: (ev: string, fn: (...args: any[]) => void) => removeListener(resListeners, ev, fn),
    removeListener: (ev: string, fn: (...args: any[]) => void) => removeListener(resListeners, ev, fn),
    setHeader: (name: string, value: string | number | string[]) => {
      const lower = String(name).toLowerCase();
      if (lower === 'set-cookie') {
        responseHeaders.delete('set-cookie');
        const list = Array.isArray(value) ? value : [value];
        for (const item of list) {
          responseHeaders.append('set-cookie', String(item));
        }
        return resShim;
      }
      if (Array.isArray(value)) {
        responseHeaders.set(lower, value.map(String).join(', '));
      } else {
        responseHeaders.set(lower, String(value));
      }
      return resShim;
    },
    getHeader: (name: string) => responseHeaders.get(String(name).toLowerCase()) ?? undefined,
    removeHeader: (name: string) => {
      responseHeaders.delete(String(name).toLowerCase());
      return resShim;
    },
    status: (code: number) => {
      statusCode = Number(code) || 200;
      resShim.statusCode = statusCode;
      return resShim;
    },
    flushHeaders: () => {
      ensureStreamingStarted();
      return resShim;
    },
    write: (chunk: any) => {
      if (resShim.writableEnded || resShim.destroyed) return false;
      ensureStreamingStarted();
      if (streamController && chunk !== undefined && chunk !== null) {
        try {
          streamController.enqueue(toUint8Array(chunk));
          return true;
        } catch {
          return false;
        }
      }
      return false;
    },
    json: (payload: any) => {
      if (!responseHeaders.has('content-type')) {
        responseHeaders.set('content-type', 'application/json; charset=utf-8');
      }
      const jsonStr = JSON.stringify(payload);
      if (streamController) {
        try {
          streamController.enqueue(encoder.encode(jsonStr));
          streamController.close();
        } catch {}
        resShim.writableEnded = true;
        resShim.writableFinished = true;
        return resShim;
      }
      finalizeBufferedResponse(jsonStr);
      return resShim;
    },
    send: (payload: any) => {
      if (payload === undefined || payload === null) {
        return resShim.end();
      }
      if (
        payload instanceof Uint8Array ||
        payload instanceof ArrayBuffer ||
        ArrayBuffer.isView(payload) ||
        (typeof Buffer !== 'undefined' && Buffer.isBuffer(payload))
      ) {
        const bytes = toUint8Array(payload);
        // Let Web Fetch / edge proxies compute exact byte length safely
        responseHeaders.delete('content-length');
        if (streamController) {
          try {
            streamController.enqueue(bytes);
            streamController.close();
          } catch {}
          resShim.writableEnded = true;
          resShim.writableFinished = true;
          return resShim;
        }
        finalizeBufferedResponse(bytes);
        return resShim;
      }
      if (typeof payload === 'object') {
        return resShim.json(payload);
      }
      if (!responseHeaders.has('content-type')) {
        responseHeaders.set('content-type', 'text/plain; charset=utf-8');
      }
      if (streamController) {
        try {
          streamController.enqueue(encoder.encode(String(payload)));
          streamController.close();
        } catch {}
        resShim.writableEnded = true;
        resShim.writableFinished = true;
        return resShim;
      }
      finalizeBufferedResponse(String(payload));
      return resShim;
    },
    end: (chunk?: any) => {
      if (streamController) {
        try {
          if (chunk !== undefined && chunk !== null) {
            streamController.enqueue(toUint8Array(chunk));
          }
          streamController.close();
        } catch {}
        resShim.writableEnded = true;
        resShim.writableFinished = true;
        return resShim;
      }
      const bodyInit = chunk !== undefined && chunk !== null ? toUint8Array(chunk) : null;
      finalizeBufferedResponse(bodyInit);
      return resShim;
    },
  };

  const onRequestAbort = () => {
    reqShim.aborted = true;
    reqShim.destroyed = true;
    resShim.closed = true;
    resShim.destroyed = true;
    emitEvent(resListeners, 'close');
    emitEvent(reqListeners, 'aborted');
  };

  request.signal?.addEventListener?.('abort', onRequestAbort, { once: true });

  const executionPromise = (async () => {
    try {
      const mod = await loader();
      await mod.default(reqShim, resShim);
      if (streamController && !resShim.writableEnded) {
        try {
          streamController.close();
        } catch {}
        resShim.writableEnded = true;
        resShim.writableFinished = true;
      } else if (!responseResolved) {
        finalizeBufferedResponse(null);
      }
    } catch (err: any) {
      console.error(`[serverlessAdapter] Unhandled error on ${apiPath}:`, err);
      if (streamController && !resShim.writableEnded) {
        try {
          streamController.close();
        } catch {}
        resShim.writableEnded = true;
      } else if (!responseResolved) {
        statusCode = 500;
        responseHeaders.set('content-type', 'application/json; charset=utf-8');
        finalizeBufferedResponse(
          JSON.stringify({
            status: 'error',
            message: err?.message || 'Internal server error',
          })
        );
      }
    } finally {
      request.signal?.removeEventListener?.('abort', onRequestAbort);
    }
  })();

  if (options?.waitUntil) {
    options.waitUntil(executionPromise);
  }

  return responsePromise;
}
