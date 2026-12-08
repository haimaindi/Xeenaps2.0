import React, { useEffect, useMemo, useRef, useState } from 'react';
import { CompactDropdown, DropdownOption } from '@ui/components/common/FormComponents';

interface ReviewExclusionReasonSelectProps {
  value: string;
  options: DropdownOption[];
  fallbackReason?: string;
  placeholder?: string;
  onCommit: (reason: string) => void;
}

export const ReviewExclusionReasonSelect: React.FC<ReviewExclusionReasonSelectProps> = ({
  value,
  options,
  fallbackReason = 'Wrong Study Design',
  placeholder = 'Exclusion reason',
  onCommit,
}) => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<number | null>(null);
  const [draft, setDraft] = useState<string>(value || fallbackReason);

  useEffect(() => {
    setDraft(value || fallbackReason);
  }, [value, fallbackReason]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const optionKeySet = useMemo(
    () => new Set(options.map((opt) => opt.value.trim().toLowerCase())),
    [options]
  );

  const commitDraft = (raw: string, allowFallback: boolean = true) => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const clean = raw.trim() || (allowFallback ? fallbackReason : '');
    if (!clean) return;
    setDraft(clean);
    if (clean !== value) {
      onCommit(clean);
    }
  };

  return (
    <div
      ref={wrapperRef}
      onBlurCapture={(e) => {
        const nextTarget = e.relatedTarget as Node | null;
        if (nextTarget && wrapperRef.current?.contains(nextTarget)) return;
        commitDraft(draft, true);
      }}
      onKeyDownCapture={(e) => {
        if (e.key === 'Enter') {
          window.setTimeout(() => {
            commitDraft(draft, true);
          }, 0);
        }
      }}
    >
      <CompactDropdown
        value={draft}
        onChange={(nextVal) => {
          const str = String(nextVal ?? '');
          setDraft(str);
          if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
          }
          const trimmed = str.trim();
          if (!trimmed) return;
          if (optionKeySet.has(trimmed.toLowerCase())) {
            commitDraft(trimmed, true);
          } else {
            timerRef.current = window.setTimeout(() => {
              commitDraft(trimmed, false);
            }, 220);
          }
        }}
        options={options}
        allowCustom={true}
        isMulti={false}
        placeholder={placeholder}
      />
    </div>
  );
};

export default ReviewExclusionReasonSelect;
