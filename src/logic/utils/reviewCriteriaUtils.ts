export interface CriteriaDropdownOption {
  value: string;
  label: string;
}

export const DEFAULT_EXCLUSION_REASONS: CriteriaDropdownOption[] = [
  { value: 'Wrong Population', label: 'Wrong Population' },
  { value: 'Wrong Intervention / Exposure', label: 'Wrong Intervention / Exposure' },
  { value: 'Wrong Outcome', label: 'Wrong Outcome' },
  { value: 'Wrong Study Design', label: 'Wrong Study Design' },
  { value: 'Duplicate Record', label: 'Duplicate Record' },
  { value: 'Non-Empirical / Editorial', label: 'Non-Empirical / Editorial' },
  { value: 'No Full Text Available', label: 'No Full Text Available' },
  { value: 'Out of Timeframe / Language', label: 'Out of Timeframe / Language' },
];

export const parseCriteriaLines = (raw?: string): string[] => {
  const text = String(raw || '').trim();
  if (!text) return [];

  const rawSegments = text
    .split(/\r?\n|[;]+/)
    .map((line) =>
      line
        .replace(/^\s*(?:[-*•]+|\d+[.)])\s*/, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter((line) => line.length >= 3);

  const seen = new Set<string>();
  const result: string[] = [];
  for (const seg of rawSegments) {
    const key = seg.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(seg);
  }
  return result;
};

export const buildExclusionReasonOptions = (
  exclusionCriteria?: string
): CriteriaDropdownOption[] => {
  const protocolClauses = parseCriteriaLines(exclusionCriteria).flatMap((line) => {
    const commaParts = line
      .split(/,\s+(?=[A-Za-z0-9])/)
      .map((part) => part.replace(/\.+$/, '').trim())
      .filter((part) => part.length >= 4 && part.length <= 72);
    return commaParts.length > 1 ? commaParts : [line.replace(/\.+$/, '').slice(0, 72).trim()];
  });

  const seen = new Set<string>();
  const merged: CriteriaDropdownOption[] = [];

  for (const clause of protocolClauses) {
    const key = clause.toLowerCase();
    if (!clause || seen.has(key)) continue;
    seen.add(key);
    merged.push({ value: clause, label: `Protocol: ${clause}` });
  }

  for (const preset of DEFAULT_EXCLUSION_REASONS) {
    const key = preset.value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(preset);
  }

  return merged;
};
