import { dispatchWebRequestToApi } from './api/_utils/serverlessAdapter';

declare const HTMLRewriter: any;

interface Env {
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
  [key: string]: unknown;
}

interface ExecutionContext {
  waitUntil: (promise: Promise<any>) => void;
  passThroughOnException?: () => void;
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    // 1. Direct API routes to unified serverless handler
    if (url.pathname.startsWith('/api/') || url.pathname === '/api') {
      return dispatchWebRequestToApi(request, {
        env,
        waitUntil: (p) => ctx.waitUntil(p),
      });
    }

    // 2. Serve static SPA assets from ./dist via Cloudflare Workers Static Assets
    if (env.ASSETS) {
      const response = await env.ASSETS.fetch(request);
      const contentType = response.headers.get('content-type') || '';

      // If serving an HTML document, inject runtime public environment variables directly into <head>
      if (contentType.toLowerCase().includes('text/html')) {
        const readVar = (keys: string[], fallback = ''): string => {
          for (const k of keys) {
            const fromEnv = env[k];
            if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
            if (typeof process !== 'undefined' && process.env?.[k]?.trim()) {
              return String(process.env[k]).trim();
            }
          }
          return fallback;
        };

        const supabaseUrl = readVar(['VITE_SUPABASE_URL', 'SUPABASE_URL']);
        const supabaseAnonKey = readVar(['VITE_SUPABASE_ANON_KEY', 'SUPABASE_ANON_KEY']);
        const tigrisEndpoint = readVar(
          ['TIGRIS_STORAGE_ENDPOINT', 'VITE_TIGRIS_STORAGE_ENDPOINT', 'S3_ENDPOINT', 'VITE_S3_ENDPOINT'],
          'https://t3.storage.dev'
        ).replace(/\/+$/, '');
        const tigrisRegion = readVar(
          ['TIGRIS_STORAGE_REGION', 'VITE_TIGRIS_STORAGE_REGION', 'S3_REGION'],
          'auto'
        );
        const tigrisBucket = readVar(['TIGRIS_STORAGE_BUCKET', 'VITE_TIGRIS_STORAGE_BUCKET', 'S3_BUCKET', 'VITE_S3_BUCKET']);
        const hasTigrisAccessKey = Boolean(
          readVar(['TIGRIS_STORAGE_ACCESS_KEY_ID', 'VITE_TIGRIS_STORAGE_ACCESS_KEY_ID', 'S3_ACCESS_KEY_ID', 'VITE_S3_ACCESS_KEY_ID'])
        );
        const hasTigrisSecretKey = Boolean(
          readVar(['TIGRIS_STORAGE_SECRET_ACCESS_KEY', 'VITE_TIGRIS_STORAGE_SECRET_ACCESS_KEY', 'S3_SECRET_ACCESS_KEY', 'VITE_S3_SECRET_ACCESS_KEY'])
        );
        const primaryStorageConfigured = Boolean(
          tigrisEndpoint && tigrisBucket && hasTigrisAccessKey && hasTigrisSecretKey
        );

        if (supabaseUrl || supabaseAnonKey || primaryStorageConfigured) {
          const publicConfig = {
            ...(supabaseUrl ? { VITE_SUPABASE_URL: supabaseUrl, SUPABASE_URL: supabaseUrl } : {}),
            ...(supabaseAnonKey ? { VITE_SUPABASE_ANON_KEY: supabaseAnonKey, SUPABASE_ANON_KEY: supabaseAnonKey } : {}),
            PRIMARY_STORAGE_CONFIGURED: primaryStorageConfigured ? 'true' : 'false',
            PRIMARY_STORAGE_ENDPOINT: primaryStorageConfigured ? tigrisEndpoint : '',
            PRIMARY_STORAGE_BUCKET: primaryStorageConfigured ? tigrisBucket : '',
            PRIMARY_STORAGE_REGION: primaryStorageConfigured ? tigrisRegion : 'auto',
          };

          const serializedConfig = JSON.stringify(publicConfig).replace(/</g, '\\u003c');
          const scriptTag = `<script>window.__PUBLIC_ENV__=Object.assign(window.__PUBLIC_ENV__||{},${serializedConfig});</script>`;

          if (typeof HTMLRewriter !== 'undefined') {
            return new HTMLRewriter()
              .on('head', {
                element(element: any) {
                  element.append(scriptTag, { html: true });
                },
              })
              .transform(response);
          }

          const originalHtml = await response.text();
          const modifiedHtml = originalHtml.includes('</head>')
            ? originalHtml.replace('</head>', `${scriptTag}</head>`)
            : `${scriptTag}${originalHtml}`;

          const newHeaders = new Headers(response.headers);
          newHeaders.delete('content-length');

          return new Response(modifiedHtml, {
            status: response.status,
            statusText: response.statusText,
            headers: newHeaders,
          });
        }
      }

      return response;
    }

    return new Response('Static assets binding not found', { status: 500 });
  },
};
