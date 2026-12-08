import React, { useState } from 'react';
import { XMarkIcon } from '@heroicons/react/24/outline';
import {
  normalizeKeywordKey,
  normalizeKeywordList,
  parseKeywordInputChunk,
} from '@logic/utils/reviewHighlightUtils';
import { UI_TOKENS } from '@ui/styles/tokens';

export interface FormTagInputProps {
  values: string[];
  onChange: (nextValues: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  tone?: 'primary' | 'include' | 'exclude';
  conflictKeys?: Set<string>;
  ariaLabel?: string;
}

export const FormTagInput: React.FC<FormTagInputProps> = ({
  values,
  onChange,
  placeholder = 'Type keyword and press Enter...',
  disabled = false,
  className = '',
  tone = 'primary',
  conflictKeys,
  ariaLabel,
}) => {
  const [draft, setDraft] = useState('');

  const commitChunk = (raw: string) => {
    const incoming = parseKeywordInputChunk(raw);
    if (incoming.length === 0) return;
    const merged = normalizeKeywordList([...values, ...incoming]);
    if (
      merged.length !== values.length ||
      merged.some((val, idx) => val !== values[idx])
    ) {
      onChange(merged);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;
    if (e.key === 'Enter' || e.key === ',') {
      if (draft.trim()) {
        e.preventDefault();
        commitChunk(draft);
        setDraft('');
      } else if (e.key === 'Enter') {
        e.preventDefault();
      }
      return;
    }

    if (e.key === 'Backspace' && !draft && values.length > 0) {
      onChange(values.slice(0, -1));
    }
  };

  const handleBlur = () => {
    if (draft.trim()) {
      commitChunk(draft);
      setDraft('');
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const text = e.clipboardData.getData('text');
    if (text && /[,\n;]/.test(text)) {
      e.preventDefault();
      commitChunk(text);
      setDraft('');
    }
  };

  const handleRemove = (target: string) => {
    const targetKey = normalizeKeywordKey(target);
    onChange(values.filter((v) => normalizeKeywordKey(v) !== targetKey));
  };

  const chipClassByTone = (isConflict: boolean): string => {
    if (isConflict) {
      return UI_TOKENS.badge.secondary;
    }
    if (tone === 'include') {
      return UI_TOKENS.badge.success;
    }
    if (tone === 'exclude') {
      return UI_TOKENS.badge.danger;
    }
    return UI_TOKENS.badge.primary;
  };

  return (
    <div className={`space-y-1.5 min-w-0 ${className}`}>
      <div
        className={`flex items-center w-full rounded-xl border bg-slate-50/80 border-slate-200 hover:border-slate-300 focus-within:bg-white focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/10 transition-all ${
          disabled ? 'opacity-50 pointer-events-none' : ''
        }`}
      >
        <input
          type="text"
          value={draft}
          aria-label={ariaLabel}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          onBlur={handleBlur}
          onPaste={handlePaste}
          placeholder={placeholder}
          disabled={disabled}
          className="w-full min-w-0 bg-transparent px-3.5 py-2.5 text-base md:text-sm font-normal text-slate-800 placeholder:text-slate-400 placeholder:font-normal focus:outline-none"
        />
      </div>

      {values.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-0.5">
          {values.map((tag) => {
            const isConflict = Boolean(conflictKeys?.has(normalizeKeywordKey(tag)));
            return (
              <span key={tag} className={chipClassByTone(isConflict)}>
                <span>{tag}</span>
                {isConflict && (
                  <span className="text-amber-700 font-bold" title="Appears in both Include and Exclude">
                    !
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => handleRemove(tag)}
                  disabled={disabled}
                  aria-label={`Remove ${tag}`}
                  className="opacity-75 hover:opacity-100 hover:text-rose-600 transition-colors cursor-pointer disabled:opacity-50"
                >
                  <XMarkIcon className="w-3.5 h-3.5" />
                </button>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default FormTagInput;
