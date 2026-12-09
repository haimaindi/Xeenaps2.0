/**
 * SERVERLESS / EXPRESS HANDLER: /api/search-image
 * Searches web images & academic diagrams via DuckDuckGo, Wikimedia Commons, and Openverse.
 * Operates server-to-server to avoid browser CORS restrictions and works consistently across
 * local Node/Express dev (server.ts) and Cloudflare Workers / Vercel edge deployments.
 */

export interface ImageSearchResultItem {
  id: string;
  title: string;
  url: string;
  thumbnailUrl: string;
  sourceUrl?: string;
  sourceTitle?: string;
  width?: number;
  height?: number;
  provider: 'duckduckgo' | 'wikimedia' | 'openverse';
}

const ALLOWED_IMAGE_MIME_RE =
  /^image\/(jpeg|jpg|png|webp|gif|svg\+xml|avif|bmp)$/i;
const BLOCKED_FILE_EXT_RE =
  /\.(pdf|djvu|tiff?|xcf|stl|ogg|ogv|oga|webm|mp4|mp3|wav|flac|midi?|zip|gz|bz2|txt|html?)($|[?#])/i;

const isRenderableImageCandidate = (
  url?: string,
  mime?: string
): boolean => {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl || !/^https?:\/\//i.test(cleanUrl)) return false;
  if (BLOCKED_FILE_EXT_RE.test(cleanUrl)) return false;
  if (mime && mime.trim()) {
    const baseMime = mime.split(';')[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_MIME_RE.test(baseMime)) return false;
  }
  return true;
};

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number = 8000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Searches images via DuckDuckGo i.js API
 */
async function searchViaDuckDuckGo(
  query: string,
  limit: number = 20
): Promise<ImageSearchResultItem[]> {
  try {
    const userAgent =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

    // Step 1: Obtain VQD token from DuckDuckGo
    const tokenUrl = `https://duckduckgo.com/?q=${encodeURIComponent(query)}&ia=images&iax=images`;
    const tokenRes = await fetchWithTimeout(
      tokenUrl,
      {
        headers: {
          'User-Agent': userAgent,
          Accept:
            'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      },
      7000
    );

    if (!tokenRes.ok) {
      throw new Error(`Failed to fetch VQD token, status: ${tokenRes.status}`);
    }

    const html = await tokenRes.text();
    const vqdMatch =
      html.match(/vqd=["']?([\d-]+)["']?/) ||
      html.match(/vqd=([\d-]+)/) ||
      html.match(/vqd:\s*["']([\d-]+)["']/);

    const vqd = vqdMatch ? vqdMatch[1] : null;
    if (!vqd) {
      throw new Error('Could not extract DuckDuckGo VQD token');
    }

    // Step 2: Fetch images JSON using VQD token
    const searchUrl = `https://duckduckgo.com/i.js?l=us-en&o=json&q=${encodeURIComponent(query)}&vqd=${vqd}&f=,,,`;
    const imageRes = await fetchWithTimeout(
      searchUrl,
      {
        headers: {
          'User-Agent': userAgent,
          Referer: 'https://duckduckgo.com/',
          Accept: 'application/json',
        },
      },
      7000
    );

    if (!imageRes.ok) {
      throw new Error(
        `DuckDuckGo image API returned status ${imageRes.status}`
      );
    }

    const data: any = await imageRes.json();
    const rawResults = Array.isArray(data?.results) ? data.results : [];

    const items: ImageSearchResultItem[] = [];
    for (let idx = 0; idx < rawResults.length && items.length < limit; idx++) {
      const r = rawResults[idx];
      const primaryUrl = String(r?.image || r?.thumbnail || '').trim();
      const thumbUrl = String(r?.thumbnail || r?.image || '').trim();
      if (
        !isRenderableImageCandidate(primaryUrl) &&
        !isRenderableImageCandidate(thumbUrl)
      ) {
        continue;
      }
      items.push({
        id: `ddg-${Date.now()}-${idx}`,
        title: r.title || query,
        url: isRenderableImageCandidate(primaryUrl) ? primaryUrl : thumbUrl,
        thumbnailUrl: isRenderableImageCandidate(thumbUrl)
          ? thumbUrl
          : primaryUrl,
        sourceUrl: r.url || '',
        sourceTitle: r.source || '',
        width: r.width ? Number(r.width) : undefined,
        height: r.height ? Number(r.height) : undefined,
        provider: 'duckduckgo' as const,
      });
    }

    return items;
  } catch (err) {
    console.warn('[search-image] DuckDuckGo scraper warning:', err);
    return [];
  }
}

/**
 * Searches academic & educational diagrams via Wikimedia Commons API
 * Requests iiurlwidth=640 so thumburl is always generated and filters strictly to browser-renderable image MIMEs.
 */
async function searchViaWikimedia(
  query: string,
  limit: number = 20
): Promise<ImageSearchResultItem[]> {
  try {
    const fetchLimit = Math.min(50, Math.max(limit * 2, 24));
    const endpoint = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(query)}&gsrlimit=${fetchLimit}&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=640&format=json&origin=*`;

    const response = await fetchWithTimeout(
      endpoint,
      {
        headers: {
          'User-Agent':
            'XeenapsAcademicImageBot/1.0 (mailto:admin@xeenaps.app)',
          Accept: 'application/json',
        },
      },
      8000
    );

    if (!response.ok) return [];

    const data: any = await response.json();
    const pages = data?.query?.pages || {};
    const items: ImageSearchResultItem[] = [];

    const pageKeys = Object.keys(pages);
    for (let idx = 0; idx < pageKeys.length && items.length < limit; idx++) {
      const pageId = pageKeys[idx];
      const page = pages[pageId];
      const imageInfo = page?.imageinfo?.[0];
      if (!imageInfo?.url) continue;

      if (!isRenderableImageCandidate(imageInfo.url, imageInfo.mime)) {
        continue;
      }

      const thumbUrl = imageInfo.thumburl || imageInfo.url;
      if (!isRenderableImageCandidate(thumbUrl)) {
        continue;
      }

      const extMeta = imageInfo.extmetadata || {};
      const titleClean = (page.title || '')
        .replace(/^File:/i, '')
        .replace(/\.[^/.]+$/, '')
        .replace(/_/g, ' ');
      const desc = extMeta.ImageDescription?.value
        ? extMeta.ImageDescription.value.replace(/<[^>]+>/g, '').trim()
        : titleClean;

      items.push({
        id: `wiki-${pageId}-${idx}`,
        title: desc || titleClean || query,
        url: imageInfo.url,
        thumbnailUrl: thumbUrl,
        sourceUrl:
          imageInfo.descriptionurl ||
          `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title)}`,
        sourceTitle: 'Wikimedia Commons',
        width: imageInfo.width ? Number(imageInfo.width) : undefined,
        height: imageInfo.height ? Number(imageInfo.height) : undefined,
        provider: 'wikimedia' as const,
      });
    }

    return items;
  } catch (err) {
    console.warn('[search-image] Wikimedia search warning:', err);
    return [];
  }
}

/**
 * Searches open-licensed images & diagrams via Openverse public REST API.
 * Datacenter/Cloudflare-friendly fallback when scraping endpoints block server IPs.
 */
async function searchViaOpenverse(
  query: string,
  limit: number = 16
): Promise<ImageSearchResultItem[]> {
  try {
    const pageSize = Math.min(20, Math.max(6, limit));
    const endpoint = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=${pageSize}`;

    const response = await fetchWithTimeout(
      endpoint,
      {
        headers: {
          'User-Agent':
            'XeenapsAcademicImageBot/1.0 (mailto:admin@xeenaps.app)',
          Accept: 'application/json',
        },
      },
      7500
    );

    if (!response.ok) return [];

    const data: any = await response.json();
    const rawResults = Array.isArray(data?.results) ? data.results : [];
    const items: ImageSearchResultItem[] = [];

    for (let idx = 0; idx < rawResults.length && items.length < limit; idx++) {
      const r = rawResults[idx];
      const primaryUrl = String(r?.url || '').trim();
      const thumbUrl = String(r?.thumbnail || r?.url || '').trim();
      if (
        !isRenderableImageCandidate(primaryUrl) &&
        !isRenderableImageCandidate(thumbUrl)
      ) {
        continue;
      }

      items.push({
        id: `ov-${r.id || idx}-${Date.now()}`,
        title: String(r.title || '').trim() || query,
        url: isRenderableImageCandidate(primaryUrl) ? primaryUrl : thumbUrl,
        thumbnailUrl: isRenderableImageCandidate(thumbUrl)
          ? thumbUrl
          : primaryUrl,
        sourceUrl: r.foreign_landing_url || r.url || '',
        sourceTitle: r.source ? `Openverse (${r.source})` : 'Openverse',
        width: r.width ? Number(r.width) : undefined,
        height: r.height ? Number(r.height) : undefined,
        provider: 'openverse' as const,
      });
    }

    return items;
  } catch (err) {
    console.warn('[search-image] Openverse search warning:', err);
    return [];
  }
}

function interleaveImagePools(
  pools: ImageSearchResultItem[][],
  limit: number
): ImageSearchResultItem[] {
  const merged: ImageSearchResultItem[] = [];
  const seenUrls = new Set<string>();
  const maxLen = Math.max(0, ...pools.map((p) => p.length));

  for (let i = 0; i < maxLen && merged.length < limit; i++) {
    for (const pool of pools) {
      const item = pool[i];
      if (!item) continue;
      const key = (item.url || item.thumbnailUrl || '').toLowerCase();
      if (!key || seenUrls.has(key)) continue;
      seenUrls.add(key);
      merged.push(item);
      if (merged.length >= limit) break;
    }
  }

  return merged;
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  let query = '';
  let limit = 24;
  let source = 'all'; // 'all' | 'ddg' | 'wikimedia'

  if (req.method === 'POST') {
    query = req.body?.query || req.body?.keywords || '';
    if (req.body?.limit) limit = Number(req.body.limit);
    if (req.body?.source) source = String(req.body.source);
  } else if (req.method === 'GET') {
    query = req.query?.query || req.query?.q || '';
    if (req.query?.limit) limit = Number(req.query.limit);
    if (req.query?.source) source = String(req.query.source);
  }

  if (!query || typeof query !== 'string' || !query.trim()) {
    return res.status(400).json({
      status: 'error',
      message: 'Query parameter is required',
    });
  }

  const cleanQuery = query.trim();
  const safeLimit =
    Number.isFinite(limit) && limit > 0 ? Math.min(40, Math.round(limit)) : 24;

  try {
    let results: ImageSearchResultItem[] = [];

    if (source === 'wikimedia') {
      results = await searchViaWikimedia(cleanQuery, safeLimit);
    } else if (source === 'ddg') {
      const ddgResults = await searchViaDuckDuckGo(cleanQuery, safeLimit);
      if (ddgResults.length > 0) {
        results = ddgResults;
      } else {
        const [ovResults, wikiResults] = await Promise.all([
          searchViaOpenverse(cleanQuery, Math.ceil(safeLimit * 0.6)),
          searchViaWikimedia(cleanQuery, Math.ceil(safeLimit * 0.6)),
        ]);
        results = interleaveImagePools([ovResults, wikiResults], safeLimit);
      }
    } else {
      // Default 'all': Run DuckDuckGo, Wikimedia, and Openverse in parallel for cross-environment resilience
      const [ddgResults, wikiResults, ovResults] = await Promise.all([
        searchViaDuckDuckGo(cleanQuery, Math.ceil(safeLimit * 0.5)),
        searchViaWikimedia(cleanQuery, Math.ceil(safeLimit * 0.5)),
        searchViaOpenverse(cleanQuery, Math.ceil(safeLimit * 0.5)),
      ]);

      results = interleaveImagePools(
        [ddgResults, wikiResults, ovResults],
        safeLimit
      );
    }

    return res.status(200).json({
      status: 'success',
      query: cleanQuery,
      total: results.length,
      candidates: results,
    });
  } catch (err: any) {
    console.error('[search-image] Global handler error:', err);
    return res.status(500).json({
      status: 'error',
      message: err?.message || 'Failed to search images',
    });
  }
}
