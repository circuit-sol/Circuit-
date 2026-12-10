'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import Image from 'next/image';
import Link from 'next/link';
import * as backendApi from '@/lib/backendApi';
import { fetchDropsUpgradeAuthority } from '@/lib/solana-service';
import { useAuth } from '@/lib/auth-context';
import AdminNavbar from '@/components/AdminNavbar';

export default function AdminLoginPage() {
  const [chainAuthorities, setChainAuthorities] = useState<{
    admin_wallet: string;
    operational_wallet: string;
    upgrade_authority_wallet?: string | null;
  } | null>(null);
  const [loadingChain, setLoadingChain] = useState(true);
  const [error, setError] = useState('');
  const router = useRouter();
  const { user, isSignedIn, triggerConnect, isAuthenticating } = useAuth();

  useEffect(() => {
    let isMounted = true;
    async function loadAuthority() {
      try {
        const [chainRes, rpcUpgradeAuth] = await Promise.all([
          backendApi.getChainStatus().catch(() => null),
          fetchDropsUpgradeAuthority().catch(() => null),
        ]);
        if (chainRes?.admin_wallet && isMounted) {
          setChainAuthorities({
            admin_wallet: chainRes.admin_wallet,
            operational_wallet: chainRes.operational_wallet,
            upgrade_authority_wallet: chainRes.upgrade_authority_wallet || rpcUpgradeAuth,
          });
        }
      } catch (err) {
        console.warn('Could not load admin clearance:', err);
      } finally {
        if (isMounted) setLoadingChain(false);
      }
    }
    loadAuthority();
    return () => {
      isMounted = false;
    };
  }, []);

  useEffect(() => {
    if (isSignedIn && user?.walletAddress) {
      if (chainAuthorities) {
        const allowed = [
          chainAuthorities.admin_wallet,
          chainAuthorities.operational_wallet,
          chainAuthorities.upgrade_authority_wallet,
        ].filter(Boolean);
        if (allowed.includes(user.walletAddress)) {
          router.push('/admin');
        } else {
          setError('This wallet does not have admin access. Please connect an authorized Circuit wallet.');
        }
      } else {
        router.push('/admin');
      }
    }
  }, [isSignedIn, user, chainAuthorities, router]);

  return (
    <div className="min-h-screen bg-black text-white flex flex-col items-center justify-center px-4 py-12 selection:bg-white selection:text-black">
      <AdminNavbar />

      <div className="w-full max-w-md animate-fade-in relative z-10">
        <div className="flex flex-col items-center mb-8 text-center">
          <div className="mb-5 p-4 rounded-2xl bg-white/[0.03] border border-white/10">
            <Image src="/logo/logo_icon_white.svg" alt="Circuit" width={40} height={40} className="brightness-125" />
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Circuit Admin</h1>
          <p className="text-xs text-[#888] mt-1.5">Sign in with your authorized wallet to continue</p>
        </div>

        <div className="card-glass p-6 sm:p-8 rounded-3xl border border-white/10 flex flex-col gap-5 shadow-2xl">
          <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
            <div className="flex items-center gap-2">
              <span className={`w-2 h-2 rounded-full ${loadingChain ? 'bg-amber-400 animate-pulse' : 'bg-emerald-400'}`} />
              <span className="text-xs font-semibold text-white">Wallet Sign-In</span>
            </div>
            <span className="text-[0.65rem] text-[#888]">
              {loadingChain ? 'Checking...' : 'Ready'}
            </span>
          </div>

          <p className="text-xs sm:text-sm text-[#aaa] leading-relaxed">
            Connect your authorized Circuit wallet to manage brands, collections, customer disputes, and payouts.
          </p>

          {error && (
            <div className="p-3.5 bg-red-500/10 border border-red-500/25 rounded-2xl text-red-400 text-xs leading-relaxed">
              {error}
            </div>
          )}

          <button
            onClick={() => {
              setError('');
              triggerConnect();
            }}
            disabled={isAuthenticating}
            className="btn-circuit py-3.5 justify-center w-full text-xs font-bold uppercase tracking-wider"
          >
            <span>{isAuthenticating ? 'Waiting for Wallet...' : 'Connect Admin Wallet'}</span>
            <span className="btn-arrow">→</span>
          </button>
        </div>

        <div className="text-center mt-6">
          <Link href="/" className="text-xs text-[#777] hover:text-white transition-colors">
            ← Back to Storefront
          </Link>
        </div>
      </div>
    </div>
  );
}
