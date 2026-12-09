import React, { useEffect, useMemo, useState } from 'react';
import { PhotoIcon } from '@heroicons/react/24/outline';
import {
  buildImageProxyUrl,
  isRenderableImageUrl,
} from '@logic/services/imageSearchService';

export interface ResilientImageProps {
  urls: Array<string | undefined | null>;
  alt: string;
  className?: string;
  loading?: 'eager' | 'lazy';
  referrerPolicy?: React.HTMLAttributeReferrerPolicy;
  enableProxyFallback?: boolean;
  onClick?: (e: React.MouseEvent<HTMLElement>) => void;
  fallbackVariant?: 'card' | 'lightbox';
}

const isSignedStorageUrl = (url: string): boolean =>
  /[?&](?:X-Amz-Signature|Signature|X-Goog-Signature)=/i.test(url);

const isAlreadyProxiedOrLocal = (url: string): boolean =>
  url.startsWith('/api/download-image') ||
  url.startsWith('/') ||
  url.startsWith('data:') ||
  url.startsWith('blob:');

export const ResilientImage: React.FC<ResilientImageProps> = ({
  urls,
  alt,
  className = 'w-full h-full object-cover',
  loading = 'lazy',
  referrerPolicy = 'no-referrer',
  enableProxyFallback = true,
  onClick,
  fallbackVariant = 'card',
}) => {
  const candidateUrls = useMemo(() => {
    const seen = new Set<string>();
    const ordered: string[] = [];
    const isHttpsPage =
      typeof window !== 'undefined' && window.location.protocol === 'https:';

    const pushUnique = (u: string) => {
      if (!u || seen.has(u)) return;
      seen.add(u);
      ordered.push(u);
    };

    const validInputs: string[] = [];
    for (const raw of urls) {
      const clean = String(raw || '').trim();
      if (!clean) continue;
      if (!isRenderableImageUrl(clean)) continue;
      validInputs.push(clean);
    }

    // 1. Direct URLs first (use proxy directly for insecure http:// on https:// pages)
    for (const clean of validInputs) {
      if (isHttpsPage && clean.startsWith('http://') && enableProxyFallback) {
        pushUnique(buildImageProxyUrl(clean));
      } else {
        pushUnique(clean);
      }
    }

    // 2. Server-side inline proxy fallback for external hotlink/CORS-blocked images
    if (enableProxyFallback) {
      for (const clean of validInputs) {
        if (
          /^https?:\/\//i.test(clean) &&
          !isAlreadyProxiedOrLocal(clean) &&
          !isSignedStorageUrl(clean)
        ) {
          pushUnique(buildImageProxyUrl(clean));
        }
      }
    }

    return ordered;
  }, [urls, enableProxyFallback]);

  const candidateSignature = candidateUrls.join('\n');
  const [attemptIndex, setAttemptIndex] = useState(0);

  useEffect(() => {
    setAttemptIndex(0);
  }, [candidateSignature]);

  const activeSrc =
    attemptIndex >= 0 && attemptIndex < candidateUrls.length
      ? candidateUrls[attemptIndex]
      : null;

  if (!activeSrc) {
    if (fallbackVariant === 'lightbox') {
      return (
        <div
          onClick={onClick}
          className="flex flex-col items-center justify-center gap-2 p-6 rounded-2xl bg-slate-900/70 border border-white/10 text-center"
        >
          <PhotoIcon className="w-10 h-10 text-slate-400" />
          <p className="text-xs font-semibold text-slate-300 max-w-xs">
            Image preview unavailable
          </p>
        </div>
      );
    }

    return (
      <div
        onClick={onClick}
        className="w-full h-full flex items-center justify-center bg-slate-100 text-slate-300"
        aria-label={alt}
      >
        <PhotoIcon className="w-8 h-8" />
      </div>
    );
  }

  return (
    <img
      src={activeSrc}
      alt={alt}
      referrerPolicy={referrerPolicy}
      loading={loading}
      onClick={onClick}
      className={className}
      onError={() => {
        setAttemptIndex((prev) => prev + 1);
      }}
    />
  );
};

export default ResilientImage;
