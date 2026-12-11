import React, { useEffect, useState } from 'react';
import { fetchAuthenticatedBlobUrl } from '../../api/client';

const MAX_IMAGE_CACHE_ENTRIES = 200;
const authenticatedImageCache = new Map<string, string>();
const inFlightImagePrefetches = new Map<string, Promise<void>>();

function cacheImageBlobUrl(src: string, blobUrl: string): void {
  if (authenticatedImageCache.size >= MAX_IMAGE_CACHE_ENTRIES) {
    const oldestKey = authenticatedImageCache.keys().next().value;
    if (oldestKey) {
      const oldestUrl = authenticatedImageCache.get(oldestKey);
      authenticatedImageCache.delete(oldestKey);
      if (oldestUrl) URL.revokeObjectURL(oldestUrl);
    }
  }
  authenticatedImageCache.set(src, blobUrl);
}

export function prefetchAuthenticatedImage(
  src: string | null | undefined,
): Promise<void> {
  if (!src || src.startsWith('data:') || src.startsWith('blob:')) {
    return Promise.resolve();
  }
  if (authenticatedImageCache.has(src)) {
    return Promise.resolve();
  }
  const existing = inFlightImagePrefetches.get(src);
  if (existing) return existing;

  const task = fetchAuthenticatedBlobUrl(src)
    .then((blobUrl) => {
      cacheImageBlobUrl(src, blobUrl);
    })
    .catch(() => {
      // Ignore background prefetch errors; component will retry on mount
    })
    .finally(() => {
      inFlightImagePrefetches.delete(src);
    });

  inFlightImagePrefetches.set(src, task);
  return task;
}

interface AuthenticatedImageProps {
  src: string | null | undefined;
  alt: string;
  className?: string;
}

export const AuthenticatedImage: React.FC<AuthenticatedImageProps> = ({
  src,
  alt,
  className = '',
}) => {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!src) {
      setResolvedUrl(null);
      setLoading(false);
      setFailed(false);
      return;
    }

    if (src.startsWith('data:') || src.startsWith('blob:')) {
      setResolvedUrl(src);
      setLoading(false);
      setFailed(false);
      return;
    }

    const cached = authenticatedImageCache.get(src);
    if (cached) {
      setResolvedUrl(cached);
      setLoading(false);
      setFailed(false);
      return;
    }

    let cancelled = false;

    setLoading(true);
    setFailed(false);

    fetchAuthenticatedBlobUrl(src)
      .then((blobUrl) => {
        if (cancelled) {
          cacheImageBlobUrl(src, blobUrl);
          return;
        }
        cacheImageBlobUrl(src, blobUrl);
        setResolvedUrl(blobUrl);
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) {
          setResolvedUrl(null);
          setFailed(true);
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [src]);

  if (!src || failed) {
    return (
      <div
        className={`flex items-center justify-center bg-asphalt-950 border border-asphalt-700 text-[11px] text-asphalt-400 ${className}`}
      >
        {failed ? 'No disponible' : 'Sin captura'}
      </div>
    );
  }

  if (loading || !resolvedUrl) {
    return (
      <div
        className={`flex items-center justify-center bg-asphalt-950 border border-asphalt-700 text-[11px] text-pavasal-400 animate-pulse ${className}`}
      >
        Cargando imagen...
      </div>
    );
  }

  return <img src={resolvedUrl} alt={alt} className={className} />;
};

export default AuthenticatedImage;
