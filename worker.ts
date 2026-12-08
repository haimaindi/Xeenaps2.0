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
        const supabaseUrl = String(
          env.VITE_SUPABASE_URL ||
          env.SUPABASE_URL ||
          (typeof process !== 'undefined' ? (process.env?.VITE_SUPABASE_URL || process.env?.SUPABASE_URL) : '') ||
          ''
        ).trim();

        const supabaseAnonKey = String(
          env.VITE_SUPABASE_ANON_KEY ||
          env.SUPABASE_ANON_KEY ||
          (typeof process !== 'undefined' ? (process.env?.VITE_SUPABASE_ANON_KEY || process.env?.SUPABASE_ANON_KEY) : '') ||
          ''
        ).trim();

        if (supabaseUrl || supabaseAnonKey) {
          const publicConfig = {
            VITE_SUPABASE_URL: supabaseUrl,
            SUPABASE_URL: supabaseUrl,
            VITE_SUPABASE_ANON_KEY: supabaseAnonKey,
            SUPABASE_ANON_KEY: supabaseAnonKey,
          };

          const scriptTag = `<script>window.__PUBLIC_ENV__=Object.assign(window.__PUBLIC_ENV__||{},${JSON.stringify(publicConfig)});</script>`;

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
