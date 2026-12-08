import { createClient, SupabaseClient } from '@supabase/supabase-js';

/**
 * XEENAPS SUPABASE CLIENT CONFIG
 * Modular Lib bridge for Supabase operations.
 * Supports Vite build-time env vars, Cloudflare Worker runtime injection,
 * and dynamic /api/client-env serverless fallback.
 */

declare global {
  interface Window {
    __PUBLIC_ENV__?: {
      VITE_SUPABASE_URL?: string;
      SUPABASE_URL?: string;
      VITE_SUPABASE_ANON_KEY?: string;
      SUPABASE_ANON_KEY?: string;
      PRIMARY_STORAGE_CONFIGURED?: string;
      PRIMARY_STORAGE_ENDPOINT?: string;
      PRIMARY_STORAGE_BUCKET?: string;
      PRIMARY_STORAGE_REGION?: string;
      [key: string]: string | undefined;
    };
  }
}

export interface PrimaryStoragePublicMeta {
  configured: boolean;
  endpoint: string;
  bucket: string;
  region: string;
}

const STORAGE_KEY_URL = 'xeenaps_public_supabase_url';
const STORAGE_KEY_KEY = 'xeenaps_public_supabase_anon_key';
const SESSION_KEY_PRIMARY_STORAGE = 'xeenaps_public_primary_storage_v1';

let supabaseInstance: SupabaseClient | null = null;
let initPromise: Promise<SupabaseClient | null> | null = null;
let publicEnvPromise: Promise<void> | null = null;

const applyPrimaryStorageToWindow = (meta?: Partial<PrimaryStoragePublicMeta> | null): void => {
  if (typeof window === 'undefined' || !meta || typeof meta.configured !== 'boolean') return;
  window.__PUBLIC_ENV__ = window.__PUBLIC_ENV__ || {};
  window.__PUBLIC_ENV__.PRIMARY_STORAGE_CONFIGURED = meta.configured ? 'true' : 'false';
  window.__PUBLIC_ENV__.PRIMARY_STORAGE_ENDPOINT = String(meta.endpoint || '').trim();
  window.__PUBLIC_ENV__.PRIMARY_STORAGE_BUCKET = String(meta.bucket || '').trim();
  window.__PUBLIC_ENV__.PRIMARY_STORAGE_REGION = String(meta.region || 'auto').trim() || 'auto';

  try {
    window.sessionStorage?.setItem(
      SESSION_KEY_PRIMARY_STORAGE,
      JSON.stringify({
        configured: Boolean(meta.configured),
        endpoint: window.__PUBLIC_ENV__.PRIMARY_STORAGE_ENDPOINT,
        bucket: window.__PUBLIC_ENV__.PRIMARY_STORAGE_BUCKET,
        region: window.__PUBLIC_ENV__.PRIMARY_STORAGE_REGION,
      })
    );
  } catch {
    // Ignore sessionStorage write errors
  }
};

export const getPrimaryStoragePublicMeta = (): PrimaryStoragePublicMeta | null => {
  if (typeof window === 'undefined') return null;

  const envObj = window.__PUBLIC_ENV__;
  if (envObj && envObj.PRIMARY_STORAGE_CONFIGURED !== undefined) {
    return {
      configured: envObj.PRIMARY_STORAGE_CONFIGURED === 'true',
      endpoint: String(envObj.PRIMARY_STORAGE_ENDPOINT || '').trim(),
      bucket: String(envObj.PRIMARY_STORAGE_BUCKET || '').trim(),
      region: String(envObj.PRIMARY_STORAGE_REGION || 'auto').trim() || 'auto',
    };
  }

  try {
    const raw = window.sessionStorage?.getItem(SESSION_KEY_PRIMARY_STORAGE);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.configured === 'boolean') {
        return {
          configured: Boolean(parsed.configured),
          endpoint: String(parsed.endpoint || '').trim(),
          bucket: String(parsed.bucket || '').trim(),
          region: String(parsed.region || 'auto').trim() || 'auto',
        };
      }
    }
  } catch {
    // Ignore sessionStorage read errors
  }

  return null;
};

export const ensurePublicRuntimeEnv = async (): Promise<void> => {
  if (typeof window === 'undefined') return;
  if (window.__PUBLIC_ENV__?.PRIMARY_STORAGE_CONFIGURED !== undefined) return;
  if (publicEnvPromise) return publicEnvPromise;

  publicEnvPromise = (async () => {
    try {
      const res = await fetch('/api/client-env', {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (!data) return;

      const fetchedUrl = String(data?.supabaseUrl || '').trim();
      const fetchedKey = String(data?.supabaseAnonKey || '').trim();
      if (fetchedUrl && fetchedKey) {
        window.__PUBLIC_ENV__ = window.__PUBLIC_ENV__ || {};
        window.__PUBLIC_ENV__.VITE_SUPABASE_URL = fetchedUrl;
        window.__PUBLIC_ENV__.SUPABASE_URL = fetchedUrl;
        window.__PUBLIC_ENV__.VITE_SUPABASE_ANON_KEY = fetchedKey;
        window.__PUBLIC_ENV__.SUPABASE_ANON_KEY = fetchedKey;
        try {
          localStorage.setItem(STORAGE_KEY_URL, fetchedUrl);
          localStorage.setItem(STORAGE_KEY_KEY, fetchedKey);
        } catch {}
        if (!supabaseInstance) {
          try {
            supabaseInstance = createClient(fetchedUrl, fetchedKey);
            window.dispatchEvent(
              new CustomEvent('xeenaps:supabase-ready', {
                detail: { url: fetchedUrl },
              })
            );
          } catch {}
        }
      }

      if (data?.primaryStorage) {
        applyPrimaryStorageToWindow(data.primaryStorage);
        window.dispatchEvent(new CustomEvent('xeenaps:public-env-ready'));
      }
    } catch {
      // Ignore network fetch errors for public runtime env
    } finally {
      publicEnvPromise = null;
    }
  })();

  return publicEnvPromise;
};

export const getSupabaseConfig = (): { url: string; key: string } => {
  let url = '';
  let key = '';

  // 1. Check window.__PUBLIC_ENV__ (injected directly at runtime into HTML by Worker / server)
  if (typeof window !== 'undefined' && window.__PUBLIC_ENV__) {
    url = window.__PUBLIC_ENV__.VITE_SUPABASE_URL || window.__PUBLIC_ENV__.SUPABASE_URL || '';
    key = window.__PUBLIC_ENV__.VITE_SUPABASE_ANON_KEY || window.__PUBLIC_ENV__.SUPABASE_ANON_KEY || '';
  }

  // 2. Check Vite build-time statically replaced env variables
  if (!url) {
    try {
      // @ts-ignore
      url = import.meta.env?.VITE_SUPABASE_URL || import.meta.env?.SUPABASE_URL || '';
    } catch {}
  }
  if (!key) {
    try {
      // @ts-ignore
      key = import.meta.env?.VITE_SUPABASE_ANON_KEY || import.meta.env?.SUPABASE_ANON_KEY || '';
    } catch {}
  }

  // 3. Check LocalStorage cache (persisted from previous successful session)
  if (typeof window !== 'undefined' && window.localStorage) {
    if (!url) {
      try {
        url = localStorage.getItem(STORAGE_KEY_URL) || '';
      } catch {}
    }
    if (!key) {
      try {
        key = localStorage.getItem(STORAGE_KEY_KEY) || '';
      } catch {}
    }
  }

  url = String(url || '').trim();
  key = String(key || '').trim();

  // Cache to localStorage for fast future synchronous startup
  if (url && key && typeof window !== 'undefined' && window.localStorage) {
    try {
      if (localStorage.getItem(STORAGE_KEY_URL) !== url) {
        localStorage.setItem(STORAGE_KEY_URL, url);
      }
      if (localStorage.getItem(STORAGE_KEY_KEY) !== key) {
        localStorage.setItem(STORAGE_KEY_KEY, key);
      }
    } catch {}
  }

  return { url, key };
};

export const isSupabaseConfigured = (): boolean => {
  const { url, key } = getSupabaseConfig();
  return Boolean(url && key);
};

export const getSupabase = (): SupabaseClient | null => {
  if (supabaseInstance) return supabaseInstance;

  const { url, key } = getSupabaseConfig();

  if (!url || !key) {
    // If running in browser and credentials are not yet available, trigger background auto-fetch
    if (typeof window !== 'undefined' && !initPromise) {
      void ensureSupabaseClient();
    }
    return null;
  }

  try {
    supabaseInstance = createClient(url, key);
    return supabaseInstance;
  } catch (err) {
    console.error("Failed to initialize Supabase:", err);
    return null;
  }
};

/**
 * Asynchronously ensures Supabase client is ready.
 * If credentials are not present locally or via window.__PUBLIC_ENV__,
 * fetches public config from /api/client-env and initializes the client.
 */
export const ensureSupabaseClient = async (): Promise<SupabaseClient | null> => {
  if (supabaseInstance) return supabaseInstance;

  const { url, key } = getSupabaseConfig();
  if (url && key) {
    try {
      supabaseInstance = createClient(url, key);
      return supabaseInstance;
    } catch (err) {
      console.error("Failed to initialize Supabase:", err);
    }
  }

  if (typeof window === 'undefined') return null;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const res = await fetch('/api/client-env', {
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.primaryStorage) {
          applyPrimaryStorageToWindow(data.primaryStorage);
          window.dispatchEvent(new CustomEvent('xeenaps:public-env-ready'));
        }
        const fetchedUrl = String(data?.supabaseUrl || '').trim();
        const fetchedKey = String(data?.supabaseAnonKey || '').trim();

        if (fetchedUrl && fetchedKey) {
          window.__PUBLIC_ENV__ = window.__PUBLIC_ENV__ || {};
          window.__PUBLIC_ENV__.VITE_SUPABASE_URL = fetchedUrl;
          window.__PUBLIC_ENV__.VITE_SUPABASE_ANON_KEY = fetchedKey;

          try {
            localStorage.setItem(STORAGE_KEY_URL, fetchedUrl);
            localStorage.setItem(STORAGE_KEY_KEY, fetchedKey);
          } catch {}

          supabaseInstance = createClient(fetchedUrl, fetchedKey);
          window.dispatchEvent(
            new CustomEvent('xeenaps:supabase-ready', {
              detail: { url: fetchedUrl },
            })
          );
          return supabaseInstance;
        }
      }
    } catch (err) {
      console.warn('[SupabaseClient] Dynamic env fetch error:', err);
    } finally {
      initPromise = null;
    }

    return getSupabase();
  })();

  return initPromise;
};
