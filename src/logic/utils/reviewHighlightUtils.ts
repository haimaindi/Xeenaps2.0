import { ReviewScreeningItem } from '@logic/types';

export interface KeywordMatchSummary {
  includeHits: string[];
  excludeHits: string[];
  conflictHits: string[];
  includeMatchCount: number;
  excludeMatchCount: number;
}

export interface KeywordFacetStat {
  keyword: string;
  polarity: 'include' | 'exclude' | 'conflict';
  matchCount: number;
}

export const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const normalizeKeywordKey = (value: string): string =>
  String(value || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();

export const normalizeKeywordList = (keywords: string[]): string[] => {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of keywords || []) {
    const clean = String(raw || '').trim().replace(/\s+/g, ' ');
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }
  return result;
};

export const parseKeywordInputChunk = (raw: string): string[] =>
  normalizeKeywordList(String(raw || '').split(/[,\n;]+/));

export const getConflictingProtocolKeywords = (
  includeKeywords: string[],
  excludeKeywords: string[]
): Set<string> => {
  const incKeys = new Set(normalizeKeywordList(includeKeywords).map((k) => k.toLowerCase()));
  const conflicts = new Set<string>();
  for (const exc of normalizeKeywordList(excludeKeywords)) {
    const key = exc.toLowerCase();
    if (incKeys.has(key)) {
      conflicts.add(key);
    }
  }
  return conflicts;
};

export const buildKeywordTokenRegex = (keywords: string[]): RegExp | null => {
  const cleanTerms = normalizeKeywordList(keywords);
  if (cleanTerms.length === 0) return null;

  const patterns = cleanTerms
    .sort((a, b) => b.length - a.length)
    .map((term) => escapeRegExp(term).replace(/\s+/g, '\\s+'));

  const union = patterns.join('|');
  try {
    return new RegExp(`(?<![\\p{L}\\p{N}_])(${union})(?![\\p{L}\\p{N}_])`, 'giu');
  } catch {
    return new RegExp(`(?<![a-zA-Z0-9_])(${union})(?![a-zA-Z0-9_])`, 'gi');
  }
};

export const buildSingleKeywordRegex = (keyword: string): RegExp | null =>
  buildKeywordTokenRegex([keyword]);

export const findMatchedKeywordsInText = (
  text: string,
  keywords: string[]
): string[] => {
  const cleanText = String(text || '');
  const cleanTerms = normalizeKeywordList(keywords);
  if (!cleanText || cleanTerms.length === 0) return [];

  const matched: string[] = [];
  for (const term of cleanTerms) {
    const rx = buildSingleKeywordRegex(term);
    if (rx && rx.test(cleanText)) {
      matched.push(term);
    }
  }
  return matched;
};

export const getItemSearchableText = (item: ReviewScreeningItem): string =>
  [
    item.title || '',
    item.abstract || '',
    ...(item.keywords || []),
    ...(item.customTags || []),
  ]
    .filter(Boolean)
    .join(' \n ');

export const analyzeItemKeywordHits = (
  item: ReviewScreeningItem,
  includeKeywords: string[],
  excludeKeywords: string[]
): KeywordMatchSummary => {
  const combinedText = getItemSearchableText(item);
  const includeHits = findMatchedKeywordsInText(combinedText, includeKeywords);
  const excludeHits = findMatchedKeywordsInText(combinedText, excludeKeywords);

  const excSet = new Set(excludeHits.map((k) => normalizeKeywordKey(k)));
  const conflictHits = includeHits.filter((k) => excSet.has(normalizeKeywordKey(k)));

  return {
    includeHits,
    excludeHits,
    conflictHits,
    includeMatchCount: includeHits.length,
    excludeMatchCount: excludeHits.length,
  };
};

export const computeKeywordFacetStats = (
  items: ReviewScreeningItem[],
  includeKeywords: string[],
  excludeKeywords: string[]
): {
  includeFacets: KeywordFacetStat[];
  excludeFacets: KeywordFacetStat[];
  conflictKeys: Set<string>;
} => {
  const incClean = normalizeKeywordList(includeKeywords);
  const excClean = normalizeKeywordList(excludeKeywords);
  const conflictKeys = getConflictingProtocolKeywords(incClean, excClean);

  const countMatchesForTerm = (term: string): number => {
    const rx = buildSingleKeywordRegex(term);
    if (!rx) return 0;
    let count = 0;
    for (const item of items) {
      const text = getItemSearchableText(item);
      rx.lastIndex = 0;
      if (rx.test(text)) count += 1;
    }
    return count;
  };

  const includeFacets: KeywordFacetStat[] = incClean.map((kw) => ({
    keyword: kw,
    polarity: conflictKeys.has(kw.toLowerCase()) ? 'conflict' : 'include',
    matchCount: countMatchesForTerm(kw),
  }));

  const excludeFacets: KeywordFacetStat[] = excClean.map((kw) => ({
    keyword: kw,
    polarity: conflictKeys.has(kw.toLowerCase()) ? 'conflict' : 'exclude',
    matchCount: countMatchesForTerm(kw),
  }));

  return { includeFacets, excludeFacets, conflictKeys };
};
