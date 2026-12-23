'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';

export default function GlobalPageError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    console.error('Circuit page error:', error);

    // Auto-recover once from stale Next.js chunk errors right after a fresh deployment
    const msg = error?.message || '';
    const isChunkError =
      error?.name === 'ChunkLoadError' ||
      msg.includes('ChunkLoadError') ||
      msg.includes('Loading chunk') ||
      msg.includes('Failed to fetch dynamically imported module');

    if (isChunkError && typeof window !== 'undefined') {
      const key = 'circuit_chunk_reload_at';
      const last = Number(sessionStorage.getItem(key) || '0');
      if (Date.now() - last > 15000) {
        sessionStorage.setItem(key, String(Date.now()));
        window.location.reload();
      }
    }
  }, [error]);

  const handleTryAgain = () => {
    setRetrying(true);
    // Attempt React segment reset first; if the same error immediately persists or it's a stale chunk, hard-reload
    try {
      reset();
    } catch {
      // Fall through to full reload
    }
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        window.location.reload();
      }, 250);
    }
  };

  return (
    <div className="min-h-[calc(100vh-72px)] flex items-center justify-center bg-black text-white px-6">
      <div className="max-w-md w-full rounded-3xl border border-white/10 bg-white/[0.03] p-8 text-center flex flex-col items-center gap-4">
        <span className="text-[0.65rem] font-mono uppercase tracking-[0.2em] text-amber-400">
          Something went wrong
        </span>
        <h2 className="text-xl font-bold tracking-tight">We hit a temporary snag</h2>
        <p className="text-xs text-[#888] leading-relaxed">
          The page ran into an unexpected error. Click Try Again to reload cleanly without losing your saved draft, or head back to the drops catalog.
        </p>

        {(error?.message || error?.digest) && (
          <details className="w-full text-left rounded-xl bg-black/50 border border-white/10 px-3.5 py-2 text-[0.68rem] font-mono text-[#888]">
            <summary className="cursor-pointer text-[#aaa] hover:text-white">Technical details</summary>
            <p className="mt-2 break-words text-red-300/90">
              {error.message || 'Unknown client error'}
              {error.digest ? ` (digest: ${error.digest})` : ''}
            </p>
          </details>
        )}

        <div className="flex items-center gap-3 pt-2">
          <button
            type="button"
            onClick={handleTryAgain}
            disabled={retrying}
            className="px-5 py-2.5 rounded-full bg-white text-black text-xs font-bold hover:bg-neutral-200 transition-colors disabled:opacity-60"
          >
            {retrying ? 'Reloading...' : 'Try Again'}
          </button>
          <Link
            href="/drop"
            className="px-5 py-2.5 rounded-full border border-white/15 text-xs font-semibold text-white/80 hover:text-white hover:border-white/30 transition-colors"
          >
            View Drops
          </Link>
        </div>
      </div>
    </div>
  );
}
