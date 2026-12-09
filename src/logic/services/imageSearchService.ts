/**
 * XEENAPS DUAL CODING IMAGE SEARCH SERVICE
 * Modular Monolith: Located in src/logic/services/
 * 
 * Provides high-relevance visual search for educational/academic concepts,
 * diagrams, and scientific figures to support Dual Coding Theory.
 * 
 * Architecture:
 * 1. Query Synthesizer: Filters academic jargon and extracts crisp visual subject terms.
 * 2. Server-to-Server Proxy (/api/search-image) to bypass browser CORS & hotlink shields.
 * 3. Direct Browser-side Wikimedia Commons fallback (CORS-friendly native open API).
 * 4. Image Pinning & Attachment helpers for permanent Library item retention.
 */

export interface ImageCandidate {
  id: string;
  title: string;
  url: string;
  thumbnailUrl: string;
  sourceUrl?: string;
  sourceTitle?: string;
  width?: number;
  height?: number;
  provider: 'duckduckgo' | 'wikimedia' | 'openverse' | 'custom';
  isPinned?: boolean;
}

export interface ImageSearchResult {
  rawQuery: string;
  effectiveQuery: string;
  synthesized: boolean;
  total: number;
  candidates: ImageCandidate[];
}

/**
 * Extracts a concise 2-4 word core academic topic by stripping study-type wrappers and metaphors
 */
export function extractCoreTopicWords(title: string, keywords?: string[] | string): string {
  let cleanTitle = (title || '').trim();

  let kwList: string[] = [];
  if (Array.isArray(keywords)) {
    kwList = keywords.map((k) => String(k).trim()).filter(Boolean);
  } else if (typeof keywords === 'string' && keywords.trim()) {
    kwList = keywords.split(/[,;\n]+/).map((k) => k.trim()).filter(Boolean);
  }

  // Handle subtitle dividers: prefer the more descriptive half if short, or inspect both
  if (cleanTitle.includes(':')) {
    const parts = cleanTitle.split(':').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const first = parts[0];
      const second = parts.slice(1).join(' ');
      const studyWrapperRe = /^(?:a\s+|an\s+)?(?:meta-analysis|systematic|scoping|rapid|comparative|empirical|exploratory|qualitative|quantitative)\b/i;
      // If second half is a study wrapper, try first half; if first half is long/poetic and we have a strong keyword, prefer keyword later
      cleanTitle = studyWrapperRe.test(second) ? first : (second.length <= 50 ? second : first);
    }
  }

  // Strip academic boilerplate & methodology prefixes
  const noisePatterns = [
    /^(?:a\s+|an\s+|the\s+)?(?:meta-analysis|meta\s+analysis|systematic\s+(?:literature\s+)?review|scoping\s+review|rapid\s+review|narrative\s+review|comparative\s+(?:study|analysis)|empirical\s+(?:investigation|evaluation|study)|case\s+(?:study|report|series))\s+(?:on|of|into|about|regarding)\s+/i,
    /^(?:design\s+and\s+)?implementation\s+(?:and\s+evaluation\s+)?(?:of|on)\s+/i,
    /^(?:an\s+)?in-depth\s+(?:study|exploration)\s+(?:of|on)\s+/i,
    /^(?:the\s+)?(?:relation|relationship|association|impact|effect|effects|role|influence|determinants|moderating\s+factors)\s+(?:between|of|on)\s+/i,
    /^(?:analysis|evaluation|investigation|assessment|overview|review)\s+of\s+/i,
    /^(?:towards|toward|on\s+the|development\s+of|understanding)\s+/i,
  ];

  let prev = '';
  while (prev !== cleanTitle) {
    prev = cleanTitle;
    for (const pattern of noisePatterns) {
      cleanTitle = cleanTitle.replace(pattern, '').trim();
    }
  }

  // Cut trailing clause after comma/conjunction if still long
  if (cleanTitle.includes(',')) {
    cleanTitle = cleanTitle.split(',')[0].trim();
  }

  // If cleanTitle is still long (> 5 words) and we have keywords, prioritize top 1-2 concise keywords
  const cleanWords = cleanTitle.replace(/[^\w\s-]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (kwList.length > 0 && (cleanWords.length > 5 || cleanWords.length === 0)) {
    return kwList.slice(0, 2).join(' ').trim();
  }

  const coreTitle = cleanWords.slice(0, 4).join(' ').trim();
  if (coreTitle) return coreTitle;

  return kwList.slice(0, 2).join(' ').trim();
}

/**
 * Transforms paper titles / topic keywords into concise visual-optimized query strings
 */
export function synthesizeVisualQuery(
  title: string,
  keywords?: string[] | string,
  mode: 'diagram' | 'general' | 'photo' = 'diagram'
): string {
  const core = extractCoreTopicWords(title, keywords);
  if (!core) return '';

  if (mode === 'diagram') {
    const lower = core.toLowerCase();
    const hasVisualCue = /(diagram|model|framework|architecture|flowchart|chart|schema|map|concept)/i.test(lower);
    if (!hasVisualCue) {
      return `${core} diagram`.trim();
    }
  }

  return core.trim();
}

const ALLOWED_IMAGE_MIME_RE =
  /^image\/(jpeg|jpg|png|webp|gif|svg\+xml|avif|bmp)$/i;
const BLOCKED_IMAGE_EXT_RE =
  /\.(pdf|djvu|tiff?|xcf|stl|ogg|ogv|oga|webm|mp4|mp3|wav|flac|midi?|zip|gz|bz2|txt|html?)($|[?#])/i;

export function isRenderableImageUrl(url?: string, mime?: string): boolean {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl) return false;
  if (cleanUrl.startsWith('data:image/') || cleanUrl.startsWith('blob:') || cleanUrl.startsWith('/')) {
    return true;
  }
  if (!/^https?:\/\//i.test(cleanUrl)) return false;
  if (BLOCKED_IMAGE_EXT_RE.test(cleanUrl)) return false;
  if (mime && mime.trim()) {
    const baseMime = mime.split(';')[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_MIME_RE.test(baseMime)) return false;
  }
  return true;
}

export function buildImageProxyUrl(url: string): string {
  return `/api/download-image?url=${encodeURIComponent(url)}&inline=1`;
}

/**
 * Direct browser fallback to Wikimedia Commons Open REST API
 */
async function fallbackSearchWikimedia(
  query: string,
  limit: number = 20,
  signal?: AbortSignal
): Promise<ImageCandidate[]> {
  try {
    const fetchLimit = Math.min(50, Math.max(limit * 2, 24));
    const endpoint = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(query)}&gsrlimit=${fetchLimit}&prop=imageinfo&iiprop=url|size|mime|extmetadata&iiurlwidth=640&format=json&origin=*`;

    const res = await fetch(endpoint, { signal });
    if (!res.ok) return [];

    const data = await res.json();
    const pages = data?.query?.pages || {};
    const items: ImageCandidate[] = [];

    const pageKeys = Object.keys(pages);
    for (let idx = 0; idx < pageKeys.length && items.length < limit; idx++) {
      const pageId = pageKeys[idx];
      const page = pages[pageId];
      const imageInfo = page?.imageinfo?.[0];
      if (!imageInfo?.url) continue;
      if (!isRenderableImageUrl(imageInfo.url, imageInfo.mime)) continue;

      const thumbUrl = imageInfo.thumburl || imageInfo.url;
      if (!isRenderableImageUrl(thumbUrl)) continue;

      const extMeta = imageInfo.extmetadata || {};
      const titleClean = (page.title || '')
        .replace(/^File:/i, '')
        .replace(/\.[^/.]+$/, '')
        .replace(/_/g, ' ');
      const desc = extMeta.ImageDescription?.value
        ? extMeta.ImageDescription.value.replace(/<[^>]+>/g, '').trim()
        : titleClean;

      items.push({
        id: `wiki-fb-${pageId}-${idx}`,
        title: desc || titleClean || query,
        url: imageInfo.url,
        thumbnailUrl: thumbUrl,
        sourceUrl:
          imageInfo.descriptionurl ||
          `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title)}`,
        sourceTitle: 'Wikimedia Commons',
        width: imageInfo.width ? Number(imageInfo.width) : undefined,
        height: imageInfo.height ? Number(imageInfo.height) : undefined,
        provider: 'wikimedia',
      });
    }

    return items;
  } catch (err) {
    console.warn('[imageSearchService] Browser Wikimedia fallback error:', err);
    return [];
  }
}

/**
 * Direct browser fallback to Openverse Open REST API (CORS-enabled)
 */
async function fallbackSearchOpenverse(
  query: string,
  limit: number = 12,
  signal?: AbortSignal
): Promise<ImageCandidate[]> {
  try {
    const pageSize = Math.min(20, Math.max(6, limit));
    const endpoint = `https://api.openverse.org/v1/images/?q=${encodeURIComponent(query)}&page_size=${pageSize}`;
    const res = await fetch(endpoint, {
      headers: { Accept: 'application/json' },
      signal,
    });
    if (!res.ok) return [];

    const data = await res.json();
    const rawResults = Array.isArray(data?.results) ? data.results : [];
    const items: ImageCandidate[] = [];

    for (let idx = 0; idx < rawResults.length && items.length < limit; idx++) {
      const r = rawResults[idx];
      const primaryUrl = String(r?.url || '').trim();
      const thumbUrl = String(r?.thumbnail || r?.url || '').trim();
      if (!isRenderableImageUrl(primaryUrl) && !isRenderableImageUrl(thumbUrl)) {
        continue;
      }
      items.push({
        id: `ov-fb-${r.id || idx}-${Date.now()}`,
        title: String(r.title || '').trim() || query,
        url: isRenderableImageUrl(primaryUrl) ? primaryUrl : thumbUrl,
        thumbnailUrl: isRenderableImageUrl(thumbUrl) ? thumbUrl : primaryUrl,
        sourceUrl: r.foreign_landing_url || r.url || '',
        sourceTitle: r.source ? `Openverse (${r.source})` : 'Openverse',
        width: r.width ? Number(r.width) : undefined,
        height: r.height ? Number(r.height) : undefined,
        provider: 'openverse',
      });
    }

    return items;
  } catch (err) {
    console.warn('[imageSearchService] Browser Openverse fallback error:', err);
    return [];
  }
}

async function runBrowserFallbacks(
  query: string,
  limit: number,
  source: 'all' | 'ddg' | 'wikimedia',
  signal?: AbortSignal
): Promise<ImageCandidate[]> {
  if (source === 'wikimedia') {
    return fallbackSearchWikimedia(query, limit, signal);
  }
  const [wikiItems, ovItems] = await Promise.all([
    fallbackSearchWikimedia(query, Math.ceil(limit * 0.6), signal),
    fallbackSearchOpenverse(query, Math.ceil(limit * 0.6), signal),
  ]);
  const merged: ImageCandidate[] = [];
  const seen = new Set<string>();
  const maxLen = Math.max(wikiItems.length, ovItems.length);
  for (let i = 0; i < maxLen && merged.length < limit; i++) {
    for (const item of [ovItems[i], wikiItems[i]]) {
      if (!item) continue;
      const key = (item.url || item.thumbnailUrl || '').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
      if (merged.length >= limit) break;
    }
  }
  return merged;
}

/**
 * Main Image Search function
 */
export async function searchImages(options: {
  query: string;
  keywords?: string[] | string;
  limit?: number;
  source?: 'all' | 'ddg' | 'wikimedia';
  synthesizeVisual?: boolean;
  signal?: AbortSignal;
}): Promise<ImageSearchResult> {
  const { query, keywords, limit = 24, source = 'all', synthesizeVisual = false, signal } = options;
  const rawQuery = (query || '').trim();

  if (!rawQuery) {
    return {
      rawQuery: '',
      effectiveQuery: '',
      synthesized: false,
      total: 0,
      candidates: []
    };
  }

  const effectiveQuery = synthesizeVisual ? synthesizeVisualQuery(rawQuery, keywords) : rawQuery;
  const isSynthesized = effectiveQuery !== rawQuery;

  try {
    const response = await fetch('/api/search-image', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      body: JSON.stringify({
        query: effectiveQuery,
        limit,
        source
      }),
      signal
    });

    const contentType = response.headers.get('content-type') || '';
    if (response.ok && contentType.includes('application/json')) {
      const data = await response.json();
      const rawCandidates: ImageCandidate[] = Array.isArray(data?.candidates) ? data.candidates : [];
      const validCandidates = rawCandidates.filter(
        (c) => isRenderableImageUrl(c.thumbnailUrl) || isRenderableImageUrl(c.url)
      );
      if (validCandidates.length > 0) {
        return {
          rawQuery,
          effectiveQuery,
          synthesized: isSynthesized,
          total: validCandidates.length,
          candidates: validCandidates
        };
      }
    }

    if (signal?.aborted) {
      return { rawQuery, effectiveQuery, synthesized: isSynthesized, total: 0, candidates: [] };
    }

    // Fallback: Direct Wikimedia + Openverse browser query if proxy is unready or empty
    const fallbackResults = await runBrowserFallbacks(effectiveQuery, limit, source, signal);
    return {
      rawQuery,
      effectiveQuery,
      synthesized: isSynthesized,
      total: fallbackResults.length,
      candidates: fallbackResults
    };
  } catch (err: any) {
    if (err === 'TIMEOUT' || err?.name === 'AbortError' || signal?.aborted) {
      return { rawQuery, effectiveQuery, synthesized: isSynthesized, total: 0, candidates: [] };
    }
    console.warn('[imageSearchService] Primary API error, attempting direct fallback:', err);
    const fallbackResults = await runBrowserFallbacks(effectiveQuery, limit, source, signal);
    return {
      rawQuery,
      effectiveQuery,
      synthesized: isSynthesized,
      total: fallbackResults.length,
      candidates: fallbackResults
    };
  }
}
