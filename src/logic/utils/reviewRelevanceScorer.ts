import { ReviewScreeningItem } from '@logic/types';

export interface LocalItemRelevanceRating {
  stars: 1 | 2 | 3 | 4 | 5;
  score: number;
  hasEmptyAbstract: boolean;
}

export interface LocalRelevanceModelResult {
  isReady: boolean;
  includedCount: number;
  excludedCount: number;
  minRequiredPerClass: number;
  ratingsById: Map<string, LocalItemRelevanceRating>;
}

const MIN_REQUIRED_PER_CLASS = 5;

const STOPWORDS = new Set<string>([
  // English functional stopwords
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'else', 'when', 'where', 'while',
  'of', 'in', 'on', 'at', 'by', 'for', 'with', 'about', 'against', 'between', 'into',
  'through', 'during', 'before', 'after', 'above', 'below', 'to', 'from', 'up', 'down',
  'out', 'off', 'over', 'under', 'again', 'further', 'once', 'here', 'there', 'all',
  'any', 'both', 'each', 'few', 'more', 'most', 'other', 'some', 'such', 'no', 'nor',
  'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very', 'can', 'will', 'just',
  'should', 'now', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has',
  'had', 'having', 'do', 'does', 'did', 'doing', 'would', 'could', 'may', 'might',
  'must', 'shall', 'this', 'that', 'these', 'those', 'it', 'its', 'they', 'them',
  'their', 'we', 'our', 'you', 'your', 'as', 'which', 'who', 'whom', 'whose', 'what',
  'using', 'used', 'based', 'among', 'across', 'also', 'however', 'results', 'study',
  'studies', 'paper', 'article', 'research', 'findings',
  // Indonesian functional stopwords
  'dan', 'atau', 'yang', 'di', 'ke', 'dari', 'pada', 'dalam', 'untuk', 'dengan',
  'adalah', 'itu', 'ini', 'oleh', 'sebagai', 'akan', 'telah', 'sudah', 'belum',
  'dapat', 'bisa', 'tidak', 'bukan', 'juga', 'serta', 'karena', 'jika', 'bila',
  'agar', 'supaya', 'bahwa', 'antara', 'terhadap', 'secara', 'melalui', 'namun',
  'tetapi', 'sedangkan', 'sehingga', 'masih', 'lebih', 'sangat', 'hanya', 'para',
  'penelitian', 'studi', 'hasil', 'artikel',
]);

const extractWeightedTokens = (item: ReviewScreeningItem): Map<string, number> => {
  const tf = new Map<string, number>();

  const addTokens = (text: string, weight: number) => {
    if (!text) return;
    let matches: string[] | null = null;
    try {
      matches = text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu);
    } catch {
      matches = text.toLowerCase().match(/[a-z0-9]{2,}/g);
    }
    if (!matches) return;
    for (const token of matches) {
      if (STOPWORDS.has(token) || /^\d+$/.test(token)) continue;
      tf.set(token, (tf.get(token) || 0) + weight);
    }
  };

  addTokens(item.title || '', 3);
  addTokens((item.keywords || []).join(' '), 2.5);
  addTokens(item.abstract || '', 1);

  return tf;
};

const normalizeVector = (vec: Map<string, number>): Map<string, number> => {
  let normSq = 0;
  vec.forEach((v) => {
    normSq += v * v;
  });
  const norm = Math.sqrt(normSq);
  if (!Number.isFinite(norm) || norm <= 0) return new Map();
  const out = new Map<string, number>();
  vec.forEach((v, k) => {
    out.set(k, v / norm);
  });
  return out;
};

const dotProduct = (a: Map<string, number>, b: Map<string, number>): number => {
  if (a.size === 0 || b.size === 0) return 0;
  let sum = 0;
  const [smaller, larger] = a.size <= b.size ? [a, b] : [b, a];
  smaller.forEach((val, key) => {
    const other = larger.get(key);
    if (other !== undefined) {
      sum += val * other;
    }
  });
  return sum;
};

const addScaledVector = (
  target: Map<string, number>,
  source: Map<string, number>,
  scale: number
) => {
  source.forEach((val, key) => {
    target.set(key, (target.get(key) || 0) + val * scale);
  });
};

export const computeLocalRelevanceRatings = (
  items: ReviewScreeningItem[]
): LocalRelevanceModelResult => {
  const includedItems = items.filter((i) => i.screeningStatus === 'Include');
  const excludedItems = items.filter((i) => i.screeningStatus === 'Exclude');

  if (
    includedItems.length < MIN_REQUIRED_PER_CLASS ||
    excludedItems.length < MIN_REQUIRED_PER_CLASS
  ) {
    return {
      isReady: false,
      includedCount: includedItems.length,
      excludedCount: excludedItems.length,
      minRequiredPerClass: MIN_REQUIRED_PER_CLASS,
      ratingsById: new Map(),
    };
  }

  const N = items.length;
  const rawTfByItem = new Map<string, Map<string, number>>();
  const df = new Map<string, number>();

  for (const item of items) {
    const tf = extractWeightedTokens(item);
    rawTfByItem.set(item.id, tf);
    tf.forEach((_, token) => {
      df.set(token, (df.get(token) || 0) + 1);
    });
  }

  const tfidfByItem = new Map<string, Map<string, number>>();
  for (const item of items) {
    const tf = rawTfByItem.get(item.id)!;
    const weighted = new Map<string, number>();
    tf.forEach((count, token) => {
      const docFreq = df.get(token) || 1;
      const idf = Math.log((N + 1) / (docFreq + 1)) + 1;
      weighted.set(token, (1 + Math.log(count)) * idf);
    });
    tfidfByItem.set(item.id, normalizeVector(weighted));
  }

  const incCentroidRaw = new Map<string, number>();
  for (const inc of includedItems) {
    const vec = tfidfByItem.get(inc.id);
    if (vec) addScaledVector(incCentroidRaw, vec, 1 / includedItems.length);
  }

  const excCentroidRaw = new Map<string, number>();
  for (const exc of excludedItems) {
    const vec = tfidfByItem.get(exc.id);
    if (vec) addScaledVector(excCentroidRaw, vec, 1 / excludedItems.length);
  }

  const incCentroid = normalizeVector(incCentroidRaw);
  const excCentroid = normalizeVector(excCentroidRaw);

  const rawScores = new Map<string, number>();
  let minScore = Infinity;
  let maxScore = -Infinity;

  for (const item of items) {
    const vec = tfidfByItem.get(item.id) || new Map();
    const simInc = dotProduct(vec, incCentroid);
    const simExc = dotProduct(vec, excCentroid);
    const score = Number.isFinite(simInc - simExc) ? simInc - simExc : 0;
    rawScores.set(item.id, score);
    if (score < minScore) minScore = score;
    if (score > maxScore) maxScore = score;
  }

  const spread = maxScore - minScore;
  const ratingsById = new Map<string, LocalItemRelevanceRating>();

  for (const item of items) {
    const score = rawScores.get(item.id) ?? 0;
    const normalized = spread > 1e-6 ? (score - minScore) / spread : 0.5;
    let stars: 1 | 2 | 3 | 4 | 5;
    if (normalized >= 0.8) stars = 5;
    else if (normalized >= 0.6) stars = 4;
    else if (normalized >= 0.4) stars = 3;
    else if (normalized >= 0.2) stars = 2;
    else stars = 1;

    ratingsById.set(item.id, {
      stars,
      score,
      hasEmptyAbstract: !String(item.abstract || '').trim(),
    });
  }

  return {
    isReady: true,
    includedCount: includedItems.length,
    excludedCount: excludedItems.length,
    minRequiredPerClass: MIN_REQUIRED_PER_CLASS,
    ratingsById,
  };
};
