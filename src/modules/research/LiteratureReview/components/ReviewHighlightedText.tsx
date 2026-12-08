import React, { useMemo } from 'react';
import {
  buildKeywordTokenRegex,
  normalizeKeywordKey,
  normalizeKeywordList,
} from '@logic/utils/reviewHighlightUtils';

interface ReviewHighlightedTextProps {
  text: string;
  includeKeywords: string[];
  excludeKeywords: string[];
}

export const ReviewHighlightedText: React.FC<ReviewHighlightedTextProps> = ({
  text,
  includeKeywords,
  excludeKeywords,
}) => {
  const rendered = useMemo(() => {
    if (!text) return null;

    const incClean = normalizeKeywordList(includeKeywords);
    const excClean = normalizeKeywordList(excludeKeywords);
    const allTerms = [...incClean, ...excClean];
    if (allTerms.length === 0) return text;

    const regex = buildKeywordTokenRegex(allTerms);
    if (!regex) return text;

    const incSet = new Set(incClean.map((k) => normalizeKeywordKey(k)));
    const excSet = new Set(excClean.map((k) => normalizeKeywordKey(k)));

    const parts = text.split(regex);
    return parts.map((part, idx) => {
      const key = normalizeKeywordKey(part);
      const isInc = incSet.has(key);
      const isExc = excSet.has(key);

      if (isInc && isExc) {
        return (
          <mark
            key={idx}
            title="Keyword appears in both Include and Exclude lists"
            className="px-1 rounded bg-amber-100 text-amber-900 font-semibold underline decoration-rose-500"
          >
            {part}
          </mark>
        );
      }
      if (isInc) {
        return (
          <mark
            key={idx}
            className="px-1 rounded bg-emerald-100 text-emerald-900 font-semibold"
          >
            {part}
          </mark>
        );
      }
      if (isExc) {
        return (
          <mark
            key={idx}
            className="px-1 rounded bg-rose-100 text-rose-900 font-semibold"
          >
            {part}
          </mark>
        );
      }
      return <React.Fragment key={idx}>{part}</React.Fragment>;
    });
  }, [text, includeKeywords, excludeKeywords]);

  return <>{rendered}</>;
};

export default ReviewHighlightedText;
