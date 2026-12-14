'use client';

import { useEffect } from 'react';
import Link from 'next/link';

export default function GlobalPageError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('Circuit page error:', error);
  }, [error]);

  return (
    <div className="min-h-[calc(100vh-72px)] flex items-center justify-center bg-black text-white px-6">
      <div className="max-w-md w-full rounded-3xl border border-white/10 bg-white/[0.03] p-8 text-center flex flex-col items-center gap-4">
        <span className="text-[0.65rem] font-mono uppercase tracking-[0.2em] text-amber-400">
          Something went wrong
        </span>
        <h2 className="text-xl font-bold tracking-tight">We hit a temporary snag</h2>
        <p className="text-xs text-[#888] leading-relaxed">
          The page ran into an unexpected error. You can retry without losing your place or head back to the drops catalog.
        </p>
        <div className="flex items-center gap-3 pt-2">
          <button
            type="button"
            onClick={() => reset()}
            className="px-5 py-2.5 rounded-full bg-white text-black text-xs font-bold hover:bg-neutral-200 transition-colors"
          >
            Try Again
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
