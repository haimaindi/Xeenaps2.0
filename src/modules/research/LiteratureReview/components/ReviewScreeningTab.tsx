import React, { useMemo, useState } from 'react';
import {
  Check,
  HelpCircle,
  X,
  Plus,
  Upload,
  CopyCheck,
  Paperclip,
  Trash2,
  Search,
  ChevronDown,
  Star,
} from 'lucide-react';
import {
  ReviewProject,
  ReviewScreeningItem,
  ReviewScreeningStatus,
} from '@logic/types';
import {
  computePrismaStats,
  detectDuplicateReviewItems,
} from '@logic/utils/reviewCitationFileParser';
import {
  analyzeItemKeywordHits,
  buildSingleKeywordRegex,
  getItemSearchableText,
  KeywordMatchSummary,
} from '@logic/utils/reviewHighlightUtils';
import { buildExclusionReasonOptions } from '@logic/utils/reviewCriteriaUtils';
import { computeLocalRelevanceRatings } from '@logic/utils/reviewRelevanceScorer';
import { showXeenapsDeleteConfirm } from '@logic/utils/confirmUtils';
import { showXeenapsToast } from '@logic/utils/toastUtils';
import {
  CompactDropdown,
  FormInput,
  FormTextarea,
} from '@ui/components/common/FormComponents';
import { StandardButton } from '@ui/components/common/ButtonComponents';
import ReviewExclusionReasonSelect from './ReviewExclusionReasonSelect';
import ReviewHighlightedText from './ReviewHighlightedText';
import ReviewScreeningProtocolBar from './ReviewScreeningProtocolBar';

interface ReviewScreeningTabProps {
  project: ReviewProject;
  items: ReviewScreeningItem[];
  isDemoMode?: boolean;
  onUpdateItems: (
    updater: (prev: ReviewScreeningItem[]) => ReviewScreeningItem[]
  ) => void;
  onProjectUpdated?: (updated: ReviewProject) => void;
  onOpenLibraryPicker: () => void;
  onOpenImportModal: () => void;
  onOpenAttachPdf: (item: ReviewScreeningItem) => void;
}

const SCREENING_PAGE_SIZE = 25;

export const ReviewScreeningTab: React.FC<ReviewScreeningTabProps> = ({
  project,
  items,
  isDemoMode = false,
  onUpdateItems,
  onProjectUpdated,
  onOpenLibraryPicker,
  onOpenImportModal,
  onOpenAttachPdf,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [eligibilityFilter, setEligibilityFilter] = useState<string>('All');
  const [signalFilter, setSignalFilter] = useState<string>('All');
  const [activeKeywordFacet, setActiveKeywordFacet] = useState<string>('');
  const [sortBy, setSortBy] = useState<string>('default');
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedNotesId, setExpandedNotesId] = useState<string | null>(null);
  const [bulkReason, setBulkReason] = useState('Wrong Study Design');

  const prisma = useMemo(() => computePrismaStats(items), [items]);

  const exclusionReasonOptions = useMemo(
    () => buildExclusionReasonOptions(project.exclusionCriteria),
    [project.exclusionCriteria]
  );

  const keywordHitsById = useMemo(() => {
    const inc = project.includeKeywords || [];
    const exc = project.excludeKeywords || [];
    const map = new Map<string, KeywordMatchSummary>();
    for (const item of items) {
      map.set(item.id, analyzeItemKeywordHits(item, inc, exc));
    }
    return map;
  }, [items, project.includeKeywords, project.excludeKeywords]);

  const relevanceModel = useMemo(() => computeLocalRelevanceRatings(items), [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const facetRegex = activeKeywordFacet
      ? buildSingleKeywordRegex(activeKeywordFacet)
      : null;

    const matched = items.filter((item) => {
      if (statusFilter !== 'All' && item.screeningStatus !== statusFilter) return false;
      if (eligibilityFilter === 'FullText') {
        if (item.pdfEligibility !== 'upload_pdf' && item.pdfEligibility !== 'gdrive_pdf') {
          return false;
        }
      } else if (eligibilityFilter === 'AbstractOnly') {
        if (item.pdfEligibility !== 'abstract_only') return false;
      } else if (eligibilityFilter === 'Duplicates') {
        if (!item.isDuplicate) return false;
      }

      const hits = keywordHitsById.get(item.id);
      if (signalFilter === 'HasInclude' && (!hits || hits.includeMatchCount === 0)) {
        return false;
      }
      if (signalFilter === 'HasExclude' && (!hits || hits.excludeMatchCount === 0)) {
        return false;
      }
      if (signalFilter === 'Conflict' && (!hits || hits.conflictHits.length === 0)) {
        return false;
      }

      if (facetRegex) {
        facetRegex.lastIndex = 0;
        if (!facetRegex.test(getItemSearchableText(item))) return false;
      }

      if (!q) return true;
      const haystack = `${getItemSearchableText(item)} ${(item.authors || []).join(' ')} ${item.journalName || ''} ${item.year || ''} ${item.doi || ''}`.toLowerCase();
      return haystack.includes(q);
    });

    if (sortBy === 'include_desc') {
      return [...matched].sort(
        (a, b) =>
          (keywordHitsById.get(b.id)?.includeMatchCount || 0) -
          (keywordHitsById.get(a.id)?.includeMatchCount || 0)
      );
    }
    if (sortBy === 'exclude_desc') {
      return [...matched].sort(
        (a, b) =>
          (keywordHitsById.get(b.id)?.excludeMatchCount || 0) -
          (keywordHitsById.get(a.id)?.excludeMatchCount || 0)
      );
    }
    if (sortBy === 'relevance_desc' && relevanceModel.isReady) {
      return [...matched].sort(
        (a, b) =>
          (relevanceModel.ratingsById.get(b.id)?.score ?? -Infinity) -
          (relevanceModel.ratingsById.get(a.id)?.score ?? -Infinity)
      );
    }
    if (sortBy === 'relevance_asc' && relevanceModel.isReady) {
      return [...matched].sort(
        (a, b) =>
          (relevanceModel.ratingsById.get(a.id)?.score ?? Infinity) -
          (relevanceModel.ratingsById.get(b.id)?.score ?? Infinity)
      );
    }

    return matched;
  }, [
    items,
    searchQuery,
    statusFilter,
    eligibilityFilter,
    signalFilter,
    activeKeywordFacet,
    sortBy,
    keywordHitsById,
    relevanceModel,
  ]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / SCREENING_PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pagedItems = useMemo(() => {
    const start = (safePage - 1) * SCREENING_PAGE_SIZE;
    return filteredItems.slice(start, start + SCREENING_PAGE_SIZE);
  }, [filteredItems, safePage]);

  const handleScanDuplicates = () => {
    const diffs = detectDuplicateReviewItems(items);
    if (diffs.length === 0) {
      const existingDupes = items.filter((i) => i.isDuplicate).length;
      showXeenapsToast('info', `Duplicate scan complete: ${existingDupes} duplicate(s) flagged.`);
      return;
    }
    const diffMap = new Map(diffs.map((d) => [d.id, d]));
    const nowIso = new Date().toISOString();
    onUpdateItems((prev) =>
      prev.map((item) => {
        const diff = diffMap.get(item.id);
        if (!diff) return item;
        return {
          ...item,
          isDuplicate: diff.isDuplicate,
          duplicateOfId: diff.duplicateOfId,
          updatedAt: nowIso,
        };
      })
    );
    showXeenapsToast(
      'success',
      `Duplicate scan complete: ${diffs.filter((d) => d.isDuplicate).length} duplicate(s) flagged.`
    );
  };

  const handleScreenDecision = (
    itemId: string,
    status: ReviewScreeningStatus,
    reason?: string
  ) => {
    const nowIso = new Date().toISOString();
    onUpdateItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const nextReason =
          status === 'Exclude'
            ? reason || item.exclusionReason || 'Wrong Study Design'
            : '';
        return {
          ...item,
          screeningStatus: status,
          exclusionReason: nextReason,
          updatedAt: nowIso,
        };
      })
    );
  };

  const handleNoteChange = (itemId: string, nextNote: string) => {
    const nowIso = new Date().toISOString();
    onUpdateItems((prev) =>
      prev.map((item) =>
        item.id === itemId
          ? {
              ...item,
              reviewerNotes: nextNote,
              updatedAt: nowIso,
            }
          : item
      )
    );
  };

  const handleBulkDecision = (status: ReviewScreeningStatus) => {
    if (selectedIds.size === 0) return;
    const targetCount = selectedIds.size;
    const nowIso = new Date().toISOString();
    onUpdateItems((prev) =>
      prev.map((item) => {
        if (!selectedIds.has(item.id)) return item;
        return {
          ...item,
          screeningStatus: status,
          exclusionReason: status === 'Exclude' ? bulkReason : '',
          updatedAt: nowIso,
        };
      })
    );
    setSelectedIds(new Set());
    showXeenapsToast('success', `Marked ${targetCount} item(s) as ${status}. Click Save Changes to persist.`);
  };

  const handleBulkRemove = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    const confirmed = await showXeenapsDeleteConfirm(ids.length);
    if (!confirmed) return;
    const removeSet = new Set(ids);
    onUpdateItems((prev) => prev.filter((item) => !removeSet.has(item.id)));
    setSelectedIds(new Set());
    showXeenapsToast('success', `Staged removal of ${ids.length} item(s). Click Save Changes to persist.`);
  };

  const toggleSelectAllOnPage = () => {
    const pageIds = pagedItems.map((i) => i.id);
    const allChecked = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      pageIds.forEach((id) => {
        if (allChecked) next.delete(id);
        else next.add(id);
      });
      return next;
    });
  };

  return (
    <div className="space-y-4">
      {/* Live PRISMA Flow Counters */}
      <div
        data-tour="review-prisma-strip"
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3"
      >
        <div className="p-3.5 rounded-xl bg-white border border-slate-200">
          <div className="text-xs font-medium text-slate-500">Total Identified</div>
          <div className="text-xl font-normal text-primary font-mono tabular-nums mt-1">
            {prisma.totalIdentified}
          </div>
        </div>
        <div className="p-3.5 rounded-xl bg-white border border-slate-200">
          <div className="text-xs font-medium text-slate-500">Duplicates Flagged</div>
          <div className="text-xl font-normal text-amber-600 font-mono tabular-nums mt-1">
            {prisma.duplicatesFlagged}
          </div>
        </div>
        <div className="p-3.5 rounded-xl bg-white border border-slate-200">
          <div className="text-xs font-medium text-slate-500">Undecided</div>
          <div className="text-xl font-normal text-slate-700 font-mono tabular-nums mt-1">
            {prisma.undecidedCount}
          </div>
        </div>
        <div className="p-3.5 rounded-xl bg-white border border-slate-200">
          <div className="text-xs font-medium text-slate-500">Maybe</div>
          <div className="text-xl font-normal text-amber-600 font-mono tabular-nums mt-1">
            {prisma.maybeCount}
          </div>
        </div>
        <div className="p-3.5 rounded-xl bg-white border border-slate-200">
          <div className="text-xs font-medium text-slate-500">Excluded</div>
          <div className="text-xl font-normal text-rose-600 font-mono tabular-nums mt-1">
            {prisma.excludedCount}
          </div>
        </div>
        <div className="p-3.5 rounded-xl border border-emerald-200 bg-emerald-50/40">
          <div className="text-xs font-medium text-emerald-800">Included</div>
          <div className="text-xl font-normal text-emerald-700 font-mono tabular-nums mt-1">
            {prisma.includedCount}
          </div>
          <div className="text-xs text-emerald-700 font-normal tabular-nums mt-0.5">
            {prisma.fullTextReadyCount} PDF · {prisma.abstractOnlyCount} Abstract
          </div>
        </div>
      </div>

      {/* Criteria Reference & Rayyan-Style Keyword Facets (0 AI) */}
      <ReviewScreeningProtocolBar
        project={project}
        items={items}
        isDemoMode={isDemoMode}
        activeKeywordFacet={activeKeywordFacet}
        onSelectKeywordFacet={(kw) => {
          setActiveKeywordFacet(kw);
          setPage(1);
        }}
        onProjectUpdated={onProjectUpdated}
      />

      {/* Action & Filter Toolbar */}
      <div
        data-tour="review-screening-toolbar"
        className="p-4 rounded-2xl bg-white border border-slate-200 space-y-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <StandardButton
              variant="primary"
              size="compact"
              onClick={onOpenLibraryPicker}
              icon={<Plus className="w-4 h-4 shrink-0" />}
            >
              Add From Library PDF
            </StandardButton>
            <StandardButton
              variant="secondary"
              size="compact"
              onClick={onOpenImportModal}
              icon={<Upload className="w-4 h-4 shrink-0" />}
            >
              Import RIS / BIB / CSV
            </StandardButton>
            <StandardButton
              variant="outline"
              size="compact"
              disabled={items.length < 2}
              onClick={handleScanDuplicates}
              icon={<CopyCheck className="w-4 h-4 shrink-0" />}
            >
              Scan Duplicates
            </StandardButton>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-normal tabular-nums text-slate-500">
              {relevanceModel.isReady
                ? 'Local Relevance Rating: Active'
                : `Relevance Rating: ${relevanceModel.includedCount}/${relevanceModel.minRequiredPerClass} Include · ${relevanceModel.excludedCount}/${relevanceModel.minRequiredPerClass} Exclude`}
            </span>
            <div className="text-xs font-normal tabular-nums text-slate-500">
              Showing {filteredItems.length} of {items.length} record(s)
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-4 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <FormInput
              type="text"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setPage(1);
              }}
              placeholder="Filter title, abstract, authors, journal, DOI..."
              className="pl-10"
            />
          </div>
          <div className="md:col-span-2">
            <CompactDropdown
              value={statusFilter}
              onChange={(v) => {
                setStatusFilter(String(v || 'All'));
                setPage(1);
              }}
              options={[
                { value: 'All', label: 'Status: All' },
                { value: 'Undecided', label: 'Status: Undecided' },
                { value: 'Include', label: 'Status: Included' },
                { value: 'Maybe', label: 'Status: Maybe' },
                { value: 'Exclude', label: 'Status: Excluded' },
              ]}
              allowCustom={false}
              isMulti={false}
              placeholder="Status filter"
            />
          </div>
          <div className="md:col-span-2">
            <CompactDropdown
              value={eligibilityFilter}
              onChange={(v) => {
                setEligibilityFilter(String(v || 'All'));
                setPage(1);
              }}
              options={[
                { value: 'All', label: 'Coverage: All' },
                { value: 'FullText', label: 'Full-Text PDF Ready' },
                { value: 'AbstractOnly', label: 'Abstract-Only' },
                { value: 'Duplicates', label: 'Flagged Duplicates' },
              ]}
              allowCustom={false}
              isMulti={false}
              placeholder="Coverage filter"
            />
          </div>
          <div className="md:col-span-2">
            <CompactDropdown
              value={signalFilter}
              onChange={(v) => {
                setSignalFilter(String(v || 'All'));
                setPage(1);
              }}
              options={[
                { value: 'All', label: 'Keywords: All' },
                { value: 'HasInclude', label: 'Has Include Hits' },
                { value: 'HasExclude', label: 'Has Exclude Hits' },
                { value: 'Conflict', label: 'Keyword Conflicts' },
              ]}
              allowCustom={false}
              isMulti={false}
              placeholder="Keyword signals"
            />
          </div>
          <div className="md:col-span-2">
            <CompactDropdown
              value={sortBy}
              onChange={(v) => {
                setSortBy(String(v || 'default'));
                setPage(1);
              }}
              options={[
                { value: 'default', label: 'Sort: Default' },
                { value: 'include_desc', label: 'Most Include Hits' },
                { value: 'exclude_desc', label: 'Most Exclude Hits' },
                ...(relevanceModel.isReady
                  ? [
                      { value: 'relevance_desc', label: 'Relevance: High to Low' },
                      { value: 'relevance_asc', label: 'Relevance: Low to High' },
                    ]
                  : []),
              ]}
              allowCustom={false}
              isMulti={false}
              placeholder="Sort order"
            />
          </div>
        </div>

        {selectedIds.size > 0 && (
          <div className="p-3 rounded-xl bg-sky-50 border border-sky-200 flex flex-wrap items-center justify-between gap-2.5">
            <span className="text-sm font-semibold tabular-nums text-primary">
              {selectedIds.size} item(s) selected
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleBulkDecision('Include')}
                className="min-h-10 px-3.5 py-2 rounded-xl bg-emerald-600 text-white hover:bg-emerald-700 text-sm font-semibold transition-colors cursor-pointer"
              >
                Include Selected
              </button>
              <button
                type="button"
                onClick={() => handleBulkDecision('Maybe')}
                className="min-h-10 px-3.5 py-2 rounded-xl bg-amber-500 text-white hover:bg-amber-600 text-sm font-semibold transition-colors cursor-pointer"
              >
                Maybe Selected
              </button>
              <div className="w-52">
                <ReviewExclusionReasonSelect
                  value={bulkReason}
                  options={exclusionReasonOptions}
                  fallbackReason="Wrong Study Design"
                  placeholder="Exclusion reason"
                  onCommit={(reason) => setBulkReason(reason)}
                />
              </div>
              <button
                type="button"
                onClick={() => handleBulkDecision('Exclude')}
                className="min-h-10 px-3.5 py-2 rounded-xl bg-rose-600 text-white hover:bg-rose-700 text-sm font-semibold transition-colors cursor-pointer"
              >
                Exclude Selected
              </button>
              <StandardButton
                variant="danger"
                size="compact"
                onClick={() => void handleBulkRemove()}
                icon={<Trash2 className="w-4 h-4 shrink-0" />}
              >
                Remove Selected
              </StandardButton>
            </div>
          </div>
        )}
      </div>

      {/* Candidate List */}
      {pagedItems.length === 0 ? (
        <div className="p-10 rounded-2xl bg-white border border-slate-200 text-center space-y-2">
          <p className="text-base font-bold text-primary">No Citations in Screening Queue</p>
          <p className="text-sm text-slate-500">
            Add eligible PDF collections from your Library or import bulk .ris / .bib / .csv citations above.
          </p>
        </div>
      ) : (
        <div data-tour="review-screening-list" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <label className="min-h-11 inline-flex items-center gap-2.5 text-sm font-medium text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={
                  pagedItems.length > 0 &&
                  pagedItems.every((i) => selectedIds.has(i.id))
                }
                onChange={toggleSelectAllOnPage}
                className="w-4 h-4 rounded border-slate-300 accent-primary"
              />
              <span>Select all on this page</span>
            </label>
            <span className="text-xs font-normal tabular-nums text-slate-500">
              Page {safePage} of {totalPages}
            </span>
          </div>

          {pagedItems.map((item) => {
            const isNoteOpen = expandedNotesId === item.id;
            const hasFullText =
              item.pdfEligibility === 'upload_pdf' || item.pdfEligibility === 'gdrive_pdf';
            const hits = keywordHitsById.get(item.id);
            const rating = relevanceModel.isReady
              ? relevanceModel.ratingsById.get(item.id)
              : undefined;

            return (
              <div
                key={item.id}
                className={`p-4 md:p-5 rounded-2xl bg-white border transition-colors space-y-3 ${
                  item.screeningStatus === 'Include'
                    ? 'border-emerald-200'
                    : item.screeningStatus === 'Exclude'
                    ? 'border-rose-200 bg-rose-50/10'
                    : item.screeningStatus === 'Maybe'
                    ? 'border-amber-200'
                    : 'border-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    <input
                      type="checkbox"
                      checked={selectedIds.has(item.id)}
                      onChange={() =>
                        setSelectedIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(item.id)) next.delete(item.id);
                          else next.add(item.id);
                          return next;
                        })
                      }
                      className="mt-1 w-4 h-4 rounded border-slate-300 accent-primary shrink-0 cursor-pointer"
                    />
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {item.pdfEligibility === 'upload_pdf' && (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 font-medium">
                            Uploaded PDF Ready
                          </span>
                        )}
                        {item.pdfEligibility === 'gdrive_pdf' && (
                          <span className="px-2 py-0.5 rounded-md bg-sky-50 text-primary border border-sky-200 font-medium">
                            GDrive PDF Ready
                          </span>
                        )}
                        {item.pdfEligibility === 'abstract_only' && (
                          <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 font-medium">
                            Abstract-Only
                          </span>
                        )}
                        {item.isDuplicate && (
                          <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 font-medium">
                            Possible Duplicate
                          </span>
                        )}
                        {hits && hits.includeMatchCount > 0 && (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200 font-mono tabular-nums font-medium">
                            +{hits.includeMatchCount} Include hit
                          </span>
                        )}
                        {hits && hits.excludeMatchCount > 0 && (
                          <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700 border border-rose-200 font-mono tabular-nums font-medium">
                            -{hits.excludeMatchCount} Exclude hit
                          </span>
                        )}
                        {hits && hits.conflictHits.length > 0 && (
                          <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-300 font-medium">
                            Keyword conflict
                          </span>
                        )}
                        {rating && (
                          <span
                            title="Local TF-IDF relevance rating based on your Include/Exclude decisions"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-primary border border-slate-200 font-mono tabular-nums font-medium"
                          >
                            <Star className="w-3 h-3 text-amber-500 fill-amber-400 shrink-0" />
                            <span>{rating.stars}/5</span>
                            {rating.hasEmptyAbstract && (
                              <span className="text-slate-500 font-sans">· No abstract</span>
                            )}
                          </span>
                        )}
                        <span className="font-mono font-normal text-slate-400">
                          {item.sourceOrigin}
                        </span>
                      </div>

                      <h4 className="text-base font-bold text-primary leading-snug">
                        <ReviewHighlightedText
                          text={item.title}
                          includeKeywords={project.includeKeywords || []}
                          excludeKeywords={project.excludeKeywords || []}
                        />
                      </h4>

                      <div className="text-xs text-slate-600">
                        {(item.authors || []).slice(0, 5).join(', ') || 'Unknown Author'} ·{' '}
                        <span className="font-mono font-normal tabular-nums">
                          {item.year || 'n.d.'}
                        </span>
                        {item.journalName ? ` · ${item.journalName}` : ''}
                        {item.doi ? (
                          <span className="font-mono font-normal text-slate-500">
                            {' '}
                            · DOI: {item.doi}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {/* Instant Decision Buttons */}
                  <div className="flex flex-wrap items-center gap-2 shrink-0 w-full sm:w-auto justify-end">
                    <button
                      type="button"
                      onClick={() => handleScreenDecision(item.id, 'Include')}
                      className={`min-h-11 sm:min-h-10 inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl text-sm font-semibold transition-colors cursor-pointer ${
                        item.screeningStatus === 'Include'
                          ? 'bg-emerald-600 text-white shadow-sm'
                          : 'bg-slate-100 text-slate-700 hover:bg-emerald-50 hover:text-emerald-700'
                      }`}
                    >
                      <Check className="w-4 h-4 shrink-0" />
                      <span>Include</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleScreenDecision(item.id, 'Maybe')}
                      className={`min-h-11 sm:min-h-10 inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl text-sm font-semibold transition-colors cursor-pointer ${
                        item.screeningStatus === 'Maybe'
                          ? 'bg-amber-500 text-white shadow-sm'
                          : 'bg-slate-100 text-slate-700 hover:bg-amber-50 hover:text-amber-700'
                      }`}
                    >
                      <HelpCircle className="w-4 h-4 shrink-0" />
                      <span>Maybe</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleScreenDecision(item.id, 'Exclude')}
                      className={`min-h-11 sm:min-h-10 inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-xl text-sm font-semibold transition-colors cursor-pointer ${
                        item.screeningStatus === 'Exclude'
                          ? 'bg-rose-600 text-white shadow-sm'
                          : 'bg-slate-100 text-slate-700 hover:bg-rose-50 hover:text-rose-700'
                      }`}
                    >
                      <X className="w-4 h-4 shrink-0" />
                      <span>Exclude</span>
                    </button>
                  </div>
                </div>

                {item.abstract && (
                  <p className="text-sm text-slate-700 leading-relaxed bg-slate-50/80 p-3.5 rounded-xl border border-slate-100">
                    <ReviewHighlightedText
                      text={item.abstract}
                      includeKeywords={project.includeKeywords || []}
                      excludeKeywords={project.excludeKeywords || []}
                    />
                  </p>
                )}

                {item.keywords && item.keywords.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.keywords.slice(0, 12).map((kw, kwIdx) => (
                      <span
                        key={`${item.id}-kw-${kwIdx}`}
                        className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-xs text-slate-700"
                      >
                        <ReviewHighlightedText
                          text={kw}
                          includeKeywords={project.includeKeywords || []}
                          excludeKeywords={project.excludeKeywords || []}
                        />
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {item.screeningStatus === 'Exclude' && (
                      <div className="w-60">
                        <ReviewExclusionReasonSelect
                          value={item.exclusionReason || 'Wrong Study Design'}
                          options={exclusionReasonOptions}
                          fallbackReason="Wrong Study Design"
                          placeholder="Exclusion reason"
                          onCommit={(reason) =>
                            handleScreenDecision(item.id, 'Exclude', reason)
                          }
                        />
                      </div>
                    )}

                    {!hasFullText && (
                      <StandardButton
                        variant="outline"
                        size="compact"
                        onClick={() => onOpenAttachPdf(item)}
                        icon={<Paperclip className="w-4 h-4 shrink-0" />}
                      >
                        Attach Library PDF
                      </StandardButton>
                    )}

                    <StandardButton
                      variant="secondary"
                      size="compact"
                      onClick={() =>
                        setExpandedNotesId((prev) => (prev === item.id ? null : item.id))
                      }
                      icon={<ChevronDown className={`w-4 h-4 shrink-0 transition-transform ${isNoteOpen ? 'rotate-180' : ''}`} />}
                    >
                      {isNoteOpen
                        ? 'Close Note'
                        : item.reviewerNotes
                        ? 'Edit Note'
                        : 'Add Note'}
                    </StandardButton>
                  </div>

                  {item.reviewerNotes && !isNoteOpen && (
                    <span className="text-xs text-slate-500 italic truncate max-w-md">
                      Note: {item.reviewerNotes}
                    </span>
                  )}
                </div>

                {isNoteOpen && (
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                    <FormTextarea
                      rows={2}
                      surface="inset"
                      value={item.reviewerNotes || ''}
                      onChange={(e) => handleNoteChange(item.id, e.target.value)}
                      placeholder="Write screening rationale or quality observations (staged immediately for Save Changes)..."
                      className="min-h-20"
                    />
                    <div className="flex justify-end">
                      <StandardButton
                        variant="secondary"
                        size="compact"
                        onClick={() => setExpandedNotesId(null)}
                      >
                        Done
                      </StandardButton>
                    </div>
                  </div>
                )}
              </div>
            );
          })}

          {totalPages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <span className="text-xs font-normal tabular-nums text-slate-500">
                Page {safePage} of {totalPages}
              </span>
              <div className="flex items-center gap-2">
                <StandardButton
                  variant="outline"
                  size="compact"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Prev
                </StandardButton>
                <StandardButton
                  variant="outline"
                  size="compact"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Next
                </StandardButton>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ReviewScreeningTab;
