import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, Check, SlidersHorizontal, Tag, X } from 'lucide-react';
import { ReviewProject, ReviewScreeningItem } from '@logic/types';
import {
  computeKeywordFacetStats,
  getConflictingProtocolKeywords,
  normalizeKeywordKey,
  normalizeKeywordList,
} from '@logic/utils/reviewHighlightUtils';
import { parseCriteriaLines } from '@logic/utils/reviewCriteriaUtils';
import { updateReviewProjectProtocol } from '@logic/services/ReviewService';
import { showXeenapsToast } from '@logic/utils/toastUtils';
import { FormTagInput } from '@ui/components/common/FormComponents';
import { StandardButton } from '@ui/components/common/ButtonComponents';
import { UI_TOKENS } from '@ui/styles/tokens';

interface ReviewScreeningProtocolBarProps {
  project: ReviewProject;
  items: ReviewScreeningItem[];
  isDemoMode?: boolean;
  activeKeywordFacet: string;
  onSelectKeywordFacet: (keyword: string) => void;
  onProjectUpdated?: (updated: ReviewProject) => void;
}

export const ReviewScreeningProtocolBar: React.FC<ReviewScreeningProtocolBarProps> = ({
  project,
  items,
  isDemoMode = false,
  activeKeywordFacet,
  onSelectKeywordFacet,
  onProjectUpdated,
}) => {
  const [isCriteriaOpen, setIsCriteriaOpen] = useState(false);
  const [isEditingKeywords, setIsEditingKeywords] = useState(false);
  const [isSavingKeywords, setIsSavingKeywords] = useState(false);
  const [draftInclude, setDraftInclude] = useState<string[]>(project.includeKeywords || []);
  const [draftExclude, setDraftExclude] = useState<string[]>(project.excludeKeywords || []);

  useEffect(() => {
    setDraftInclude(project.includeKeywords || []);
    setDraftExclude(project.excludeKeywords || []);
  }, [project.id, project.includeKeywords, project.excludeKeywords]);

  const inclusionLines = useMemo(
    () => parseCriteriaLines(project.inclusionCriteria),
    [project.inclusionCriteria]
  );
  const exclusionLines = useMemo(
    () => parseCriteriaLines(project.exclusionCriteria),
    [project.exclusionCriteria]
  );
  const hasCriteria = inclusionLines.length > 0 || exclusionLines.length > 0;

  const { includeFacets, excludeFacets, conflictKeys } = useMemo(
    () =>
      computeKeywordFacetStats(
        items,
        project.includeKeywords || [],
        project.excludeKeywords || []
      ),
    [items, project.includeKeywords, project.excludeKeywords]
  );

  const hasKeywords = includeFacets.length > 0 || excludeFacets.length > 0;

  const handleSaveQuickKeywords = async () => {
    const cleanInc = normalizeKeywordList(draftInclude);
    const cleanExc = normalizeKeywordList(draftExclude);

    if (isDemoMode) {
      onProjectUpdated?.({
        ...project,
        includeKeywords: cleanInc,
        excludeKeywords: cleanExc,
      });
      setIsEditingKeywords(false);
      showXeenapsToast('info', 'Demo preview: Highlighter keywords updated in memory.');
      return;
    }

    setIsSavingKeywords(true);
    try {
      const ok = await updateReviewProjectProtocol(project.id, {
        includeKeywords: cleanInc,
        excludeKeywords: cleanExc,
      });
      if (!ok) {
        showXeenapsToast('error', 'Failed to update highlighter keywords.');
        return;
      }
      onProjectUpdated?.({
        ...project,
        includeKeywords: cleanInc,
        excludeKeywords: cleanExc,
        updatedAt: new Date().toISOString(),
      });
      setIsEditingKeywords(false);
      showXeenapsToast('success', 'Highlighter keywords updated.');
    } finally {
      setIsSavingKeywords(false);
    }
  };

  return (
    <div className="p-4 rounded-2xl bg-white border border-slate-200 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setIsCriteriaOpen((prev) => !prev)}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs font-semibold text-primary transition-colors cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span>
              Eligibility Criteria ({inclusionLines.length} Include · {exclusionLines.length} Exclude)
            </span>
            <ChevronDown
              className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                isCriteriaOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          <button
            type="button"
            onClick={() => setIsEditingKeywords((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-xs font-semibold text-slate-700 transition-colors cursor-pointer"
          >
            <Tag className="w-3.5 h-3.5 shrink-0 text-primary" />
            <span>{isEditingKeywords ? 'Close Keyword Editor' : 'Quick Edit Keywords'}</span>
          </button>
        </div>

        {activeKeywordFacet && (
          <button
            type="button"
            onClick={() => onSelectKeywordFacet('')}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-50 border border-sky-200 text-xs font-semibold text-primary hover:bg-sky-100 transition-colors cursor-pointer"
          >
            <span>Filtered by keyword: "{activeKeywordFacet}"</span>
            <X className="w-3.5 h-3.5 shrink-0" />
          </button>
        )}
      </div>

      {/* Keyword Facet Filter Chips (Rayyan-style 0-AI) */}
      {hasKeywords && !isEditingKeywords && (
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {includeFacets.map((facet) => {
            const isActive =
              normalizeKeywordKey(activeKeywordFacet) === normalizeKeywordKey(facet.keyword);
            return (
              <button
                key={`inc-${facet.keyword}`}
                type="button"
                onClick={() =>
                  onSelectKeywordFacet(isActive ? '' : facet.keyword)
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-emerald-600 text-white border-emerald-700 shadow-sm'
                    : facet.polarity === 'conflict'
                    ? 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                    : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                }`}
              >
                <span>+{facet.keyword}</span>
                <span
                  className={`font-mono text-xs tabular-nums ${
                    isActive ? 'text-emerald-100' : 'text-emerald-700/80'
                  }`}
                >
                  {facet.matchCount}
                </span>
              </button>
            );
          })}

          {excludeFacets.map((facet) => {
            const isActive =
              normalizeKeywordKey(activeKeywordFacet) === normalizeKeywordKey(facet.keyword);
            return (
              <button
                key={`exc-${facet.keyword}`}
                type="button"
                onClick={() =>
                  onSelectKeywordFacet(isActive ? '' : facet.keyword)
                }
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-rose-600 text-white border-rose-700 shadow-sm'
                    : facet.polarity === 'conflict'
                    ? 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                    : 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
                }`}
              >
                <span>-{facet.keyword}</span>
                <span
                  className={`font-mono text-xs tabular-nums ${
                    isActive ? 'text-rose-100' : 'text-rose-700/80'
                  }`}
                >
                  {facet.matchCount}
                </span>
              </button>
            );
          })}

          {conflictKeys.size > 0 && (
            <span className={UI_TOKENS.badge.secondary}>
              Overlap: {Array.from(conflictKeys).join(', ')}
            </span>
          )}
        </div>
      )}

      {!hasKeywords && !hasCriteria && !isEditingKeywords && (
        <div className="text-xs text-slate-500">
          No eligibility criteria or highlighter keywords configured yet. Use Quick Edit Keywords above or Edit Protocol to guide rapid screening.
        </div>
      )}

      {/* Collapsible Inclusion & Exclusion Criteria Drawer */}
      {isCriteriaOpen && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1 border-t border-slate-100">
          <div className="p-3.5 rounded-xl bg-emerald-50/50 border border-emerald-200 space-y-1.5">
            <div className="text-xs font-bold text-emerald-900">Inclusion Criteria</div>
            {inclusionLines.length > 0 ? (
              <ul className="space-y-1 text-xs text-emerald-900/90 list-disc pl-4 leading-relaxed">
                {inclusionLines.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-emerald-800/70 italic">
                Not specified yet. Add rules in Edit Protocol.
              </p>
            )}
          </div>

          <div className="p-3.5 rounded-xl bg-rose-50/50 border border-rose-200 space-y-1.5">
            <div className="text-xs font-bold text-rose-900">Exclusion Criteria</div>
            {exclusionLines.length > 0 ? (
              <ul className="space-y-1 text-xs text-rose-900/90 list-disc pl-4 leading-relaxed">
                {exclusionLines.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            ) : (
              <p className="text-xs text-rose-800/70 italic">
                Not specified yet. Add rules in Edit Protocol.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Inline Quick Keyword Editor */}
      {isEditingKeywords && (
        <div className="p-3.5 rounded-xl bg-slate-50/80 border border-slate-200 space-y-3">
          {(() => {
            const draftConflicts = getConflictingProtocolKeywords(draftInclude, draftExclude);
            return (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-primary">Include Highlighter Keywords</div>
                  <FormTagInput
                    values={draftInclude}
                    onChange={setDraftInclude}
                    tone="include"
                    conflictKeys={draftConflicts}
                    placeholder="Type keyword and press Enter..."
                    disabled={isSavingKeywords}
                  />
                </div>
                <div className="space-y-1">
                  <div className="text-xs font-semibold text-primary">Exclude Highlighter Keywords</div>
                  <FormTagInput
                    values={draftExclude}
                    onChange={setDraftExclude}
                    tone="exclude"
                    conflictKeys={draftConflicts}
                    placeholder="Type keyword and press Enter..."
                    disabled={isSavingKeywords}
                  />
                </div>
              </div>
            );
          })()}

          <div className="flex flex-wrap items-center justify-end gap-2">
            <StandardButton
              variant="secondary"
              size="compact"
              disabled={isSavingKeywords}
              onClick={() => {
                setDraftInclude(project.includeKeywords || []);
                setDraftExclude(project.excludeKeywords || []);
                setIsEditingKeywords(false);
              }}
            >
              Cancel
            </StandardButton>
            <StandardButton
              variant="primary"
              size="compact"
              disabled={isSavingKeywords}
              onClick={() => void handleSaveQuickKeywords()}
              icon={<Check className="w-4 h-4 shrink-0" />}
            >
              {isSavingKeywords ? 'Saving...' : 'Save Keywords'}
            </StandardButton>
          </div>
        </div>
      )}
    </div>
  );
};

export default ReviewScreeningProtocolBar;
