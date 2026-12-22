'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState, useEffect, useRef } from 'react';

import Image from 'next/image';
import { useAuth } from '@/lib/auth-context';
import SignInModal from './SignInModal';
import { truncateAddress } from '@/lib/utils';
import { showToast } from './Toast';

import { getEditions } from '@/lib/db';

const NAV_LINKS = [
  { href: '/drop', label: 'Drops', page: 'drop' },
  { href: '/passport', label: 'Digital Passport', page: 'passport' },
  { href: '/creator', label: 'Creator Studio', page: 'creator' },
];

export default function Navbar({ customEditions }: { customEditions?: any[] }) {
  const pathname = usePathname();
  const { user, isSignedIn, signOut, sessionExpired, clearSessionExpired, triggerConnect, isAuthenticating } = useAuth();
  const [editions, setEditions] = useState<any[]>(customEditions || []);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [isSignInOpen, setIsSignInOpen] = useState(false);
  const [signInMode, setSignInMode] = useState<'signin' | 'update-email'>('signin');
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const profileRef = useRef<HTMLDivElement>(null);

  // Automatically load editions for hover preview if not supplied
  useEffect(() => {
    if (customEditions && customEditions.length > 0) {
      setEditions(customEditions);
      return;
    }
    let isMounted = true;
    getEditions().then((eds) => {
      if (isMounted && eds && eds.length > 0) {
        setEditions(eds);
      }
    }).catch(() => {});
    return () => { isMounted = false; };
  }, [customEditions]);

  // Close drawer on route change
  useEffect(() => {
    setDrawerOpen(false);
    setIsProfileOpen(false);
  }, [pathname]);

  // Handle outside clicks and scroll
  useEffect(() => {
    const handleClose = () => setIsProfileOpen(false);
    const handleMouseDown = (e: MouseEvent) => {
      if (profileRef.current && !profileRef.current.contains(e.target as Node)) {
        handleClose();
      }
    };

    if (isProfileOpen) {
      document.addEventListener('mousedown', handleMouseDown);
      window.addEventListener('scroll', handleClose, { passive: true });
    }

    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('scroll', handleClose);
    };
  }, [isProfileOpen]);

  // Lock scroll when drawer is open
  useEffect(() => {
    document.body.style.overflow = drawerOpen ? 'hidden' : 'unset';
    return () => {
      document.body.style.overflow = 'unset';
    };
  }, [drawerOpen]);

  const activePage = pathname.startsWith('/passport') ? 'passport' :
    pathname.startsWith('/creator') ? 'creator' :
    pathname.startsWith('/drop') ? 'drop' : '';

  const handleCopyWallet = () => {
    if (user?.walletAddress) {
      navigator.clipboard.writeText(user.walletAddress);
      showToast('✓ Copied', 'Wallet address copied to clipboard');
    }
  };

  return (
    <>
      <nav className="fixed top-0 left-0 w-full h-[64px] md:h-[68px] z-[1000] bg-black/70 backdrop-blur-[24px] border-b border-white/[0.08]" role="navigation">
        <div className="max-w-[1360px] mx-auto h-full flex items-center justify-between px-4 sm:px-6 lg:px-10">
          
          {/* Brand - Left */}
          <Link href="/" className="flex items-center gap-2.5 shrink-0 z-[1001]">
            <Image src="/logo/logo_icon_white.svg" alt="Circuit" width={28} height={28} className="brightness-110" />
            <span className="font-brand text-[1.2rem] font-bold tracking-[0.05em] bg-gradient-to-b from-white to-[#A3A3A3] bg-clip-text text-transparent">Circuit</span>
          </Link>

          {/* Desktop Nav - Center (Unified Luxury Bar) */}
          <div className="hidden md:flex absolute left-1/2 -translate-x-1/2 items-center gap-1 p-1 bg-white/[0.03] border border-white/[0.08] rounded-full backdrop-blur-md">
            {/* 1. Drops Link with Hover Showcase */}
            <div className="relative group">
              <Link
                href="/drop"
                className={`px-5 py-2 rounded-full text-[0.8rem] font-semibold uppercase tracking-[0.06em] transition-all flex items-center gap-1.5 ${
                  activePage === 'drop'
                    ? 'text-white bg-white/[0.1] shadow-[0_0_15px_rgba(255,255,255,0.05)]'
                    : 'text-[#888] hover:text-white'
                }`}
              >
                <span>Drops</span>
                {editions.length > 0 && <span className="text-[9px] text-[#666] group-hover:text-white transition-colors">▾</span>}
              </Link>

              {editions.length > 0 && (
                <div className="absolute top-full left-1/2 -translate-x-1/2 pt-2 w-72 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto transition-all duration-200 z-50">
                  <div className="p-2 border border-white/[0.12] rounded-2xl shadow-[0_20px_50px_rgba(0,0,0,0.8)] backdrop-blur-2xl bg-black/95 flex flex-col gap-1">
                    <Link
                      href="/drop"
                      className="flex items-center justify-between px-3.5 py-2.5 text-[0.7rem] font-bold uppercase tracking-wider text-emerald-400 hover:text-emerald-300 hover:bg-white/[0.05] rounded-xl transition-colors border-b border-white/[0.06] mb-1"
                    >
                      <span>Explore All Drops</span>
                      <span className="text-xs">→</span>
                    </Link>
                    <div className="flex flex-col gap-1 max-h-72 overflow-y-auto no-scrollbar">
                      {editions.map(ed => (
                        <Link
                          key={ed.id}
                          href={`/drop?edition=${ed.id}`}
                          className="flex items-center gap-3 px-3 py-2 text-[0.75rem] font-bold text-white/80 hover:text-white hover:bg-white/[0.06] rounded-xl transition-colors group/item"
                        >
                          <div className="w-8 h-8 rounded-lg overflow-hidden bg-white/5 relative shrink-0 border border-white/10">
                            <Image
                              src={ed.images?.[0]?.url || ed.image_url || '/satin.png'}
                              alt={ed.name}
                              fill
                              className="object-cover group-hover/item:scale-105 transition-transform"
                            />
                          </div>
                          <div className="flex flex-col min-w-0 flex-1">
                            <span className="truncate text-white text-[0.75rem] font-semibold">{ed.name}</span>
                            <span className="text-[0.62rem] font-mono text-[#888]">${ed.price_usd} USD</span>
                          </div>
                        </Link>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* 2. Digital Passport */}
            <Link
              href="/passport"
              className={`px-5 py-2 rounded-full text-[0.8rem] font-semibold uppercase tracking-[0.06em] transition-all ${
                activePage === 'passport'
                  ? 'text-white bg-white/[0.1] shadow-[0_0_15px_rgba(255,255,255,0.05)]'
                  : 'text-[#888] hover:text-white'
              }`}
            >
              Digital Passport
            </Link>

            {/* 3. Creator Studio */}
            <Link
              href="/creator"
              className={`px-5 py-2 rounded-full text-[0.8rem] font-semibold uppercase tracking-[0.06em] transition-all ${
                activePage === 'creator'
                  ? 'text-white bg-white/[0.1] shadow-[0_0_15px_rgba(255,255,255,0.05)]'
                  : 'text-[#888] hover:text-white'
              }`}
            >
              Creator Studio
            </Link>
          </div>

          {/* Actions - Right */}
          <div className="flex items-center gap-4 z-[1001]">
            {/* Devnet Badge (Desktop only) */}
            <div className="hidden lg:flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/[0.04] border border-white/[0.08] text-[0.6rem] font-bold uppercase tracking-[0.1em] text-[#666]">
              <span className="w-1 h-1 bg-white rounded-full animate-pulse shadow-[0_0_5px_white]" />
              Devnet
            </div>

            {isSignedIn ? (
              <div className="relative hidden md:block" ref={profileRef}>
                <button 
                  onClick={() => setIsProfileOpen(!isProfileOpen)}
                  className="flex items-center gap-3 pl-1.5 pr-5 py-1.5 rounded-full bg-white text-black hover:bg-[#D1D1D1] transition-all shadow-[0_8px_30px_rgba(255,255,255,0.1)] group"
                >
                  <div className="w-7 h-7 rounded-full bg-black text-white flex items-center justify-center text-[11px] font-bold shadow-inner">
                    {user?.email ? user.email[0].toUpperCase() : user?.walletAddress.slice(0, 2).toUpperCase()}
                  </div>
                  <span className="text-[0.75rem] font-bold max-w-[120px] truncate">{user?.email ?? user?.walletAddress.slice(0, 8) + '...'}</span>
                </button>

                {/* Desktop Dropdown - Fixed Contrast */}
                {isProfileOpen && (
                  <div className="absolute top-[calc(100%+12px)] right-0 w-64 card-glass p-2 border border-white/[0.15] shadow-[0_30px_60px_rgba(0,0,0,0.7)] animate-fade-in z-[1100]">
                    <div 
                      onClick={handleCopyWallet}
                      className="px-4 py-3.5 border-b border-white/[0.1] mb-1 cursor-pointer hover:bg-white/[0.04] transition-colors group/wallet rounded-xl"
                    >
                      <div className="flex justify-between items-center mb-1.5">
                        <p className="text-[0.6rem] font-bold text-[#A3A3A3] uppercase tracking-[0.15em]">Your Account ID</p>
                        <span className="text-[0.55rem] text-[#666] group-hover/wallet:text-white/60 transition-colors uppercase font-mono">Copy 📋</span>
                      </div>
                      <p className="text-[0.7rem] font-mono text-white/70 break-all leading-relaxed transition-colors group-hover/wallet:text-white">{user?.walletAddress}</p>
                    </div>

                    {/* Notification Email Section */}
                    <div 
                      onClick={() => { setSignInMode('update-email'); setIsSignInOpen(true); setIsProfileOpen(false); }}
                      className="px-4 py-3 border-b border-white/[0.1] mb-1 cursor-pointer hover:bg-white/[0.04] transition-colors rounded-xl flex items-center justify-between group/email"
                    >
                      <div className="flex flex-col min-w-0 pr-2">
                        <span className="text-[0.6rem] font-bold text-[#A3A3A3] uppercase tracking-[0.15em]">
                          Notification Email
                        </span>
                        <span className="text-[0.7rem] truncate text-white/90">
                          {user?.email || <span className="text-amber-400 font-medium">⚠️ No email linked</span>}
                        </span>
                      </div>
                      <span className="text-[0.65rem] text-white/50 group-hover/email:text-white transition-colors underline shrink-0">
                        {user?.email ? 'Edit' : 'Add'}
                      </span>
                    </div>

                    <div className="p-1 flex flex-col gap-1">
                      <Link 
                        href="/passport/history"
                        onClick={() => setIsProfileOpen(false)}
                        className="w-full text-left px-4 py-3 text-[0.75rem] font-semibold text-[#D1D1D1] hover:text-white hover:bg-white/[0.08] rounded-xl transition-all flex items-center gap-3.5 group"
                      >
                        <span className="text-base group-hover:scale-110 transition-transform">📜</span>
                        My Orders
                      </Link>

                      <Link 
                        href="/creator"
                        onClick={() => setIsProfileOpen(false)}
                        className="w-full text-left px-4 py-3 text-[0.75rem] font-semibold text-[#D1D1D1] hover:text-white hover:bg-white/[0.08] rounded-xl transition-all flex items-center gap-3.5 group"
                      >
                        <span className="text-base group-hover:scale-110 transition-transform">✨</span>
                        Creator Studio
                      </Link>

                      <button 
                        onClick={() => { signOut(); setIsProfileOpen(false); }}
                        className="w-full text-left px-4 py-3 text-[0.75rem] font-bold text-[#ff5050] hover:bg-[#ff5050]/[0.1] rounded-xl transition-all flex items-center gap-3.5 group"
                      >
                        <span className="text-base group-hover:scale-110 transition-transform">🚪</span>
                        Sign Out
                      </button>
                    </div>
                  </div>
                )}

              </div>

            ) : (
              <button 
                onClick={() => { setSignInMode('signin'); setIsSignInOpen(true); }}
                className="hidden md:block bg-white text-black px-6 py-2 rounded-full text-[0.75rem] font-bold uppercase tracking-[0.06em] hover:shadow-[0_8px_30px_rgba(255,255,255,0.15)] transition-all"
              >
                Sign In
              </button>
            )}

            {/* Hamburger Toggle - Always on Right */}
            <button
              className="md:hidden w-10 h-10 flex flex-col items-center justify-center gap-1.5 rounded-full hover:bg-white/[0.05] transition-all"
              onClick={() => setDrawerOpen(!drawerOpen)}
              aria-label="Toggle menu"
            >
              <span className={`block w-5 h-0.5 bg-white transition-all duration-300 ${drawerOpen ? 'rotate-45 translate-y-2' : ''}`} />
              <span className={`block w-5 h-0.5 bg-white transition-all duration-300 ${drawerOpen ? 'opacity-0' : ''}`} />
              <span className={`block w-5 h-0.5 bg-white transition-all duration-300 ${drawerOpen ? '-rotate-45 -translate-y-2' : ''}`} />
            </button>
          </div>
        </div>
      </nav>

      {/* Mobile Drawer - Full Polish */}
      <div
        className={`fixed inset-0 bg-black/95 backdrop-blur-[30px] z-[999] md:hidden transition-all duration-500 ${
          drawerOpen ? 'opacity-100 translate-y-0' : 'opacity-0 -translate-y-full'
        }`}
      >
        <div className="h-full flex flex-col px-8 pt-32 pb-12">
          <div className="flex flex-col gap-6">
            {/* 01 Drops */}
            <div className="flex flex-col gap-2">
              <Link
                href="/drop"
                onClick={() => setDrawerOpen(false)}
                className="group flex items-baseline gap-4"
              >
                <span className="text-[0.7rem] font-mono text-[#444] group-hover:text-white transition-colors">01</span>
                <span className={`text-[2.2rem] font-bold tracking-[-0.03em] ${
                  activePage === 'drop' ? 'text-white' : 'text-[#666] hover:text-white'
                }`}>
                  Drops
                </span>
              </Link>
              {editions.length > 0 && (
                <div className="flex flex-col gap-2 pl-9 pt-1 border-l border-white/[0.08] ml-2">
                  <Link
                    href="/drop"
                    onClick={() => setDrawerOpen(false)}
                    className="text-[0.75rem] font-bold uppercase tracking-wider text-emerald-400 py-1"
                  >
                    View All Drops Catalog →
                  </Link>
                  {editions.slice(0, 5).map((ed) => (
                    <Link
                      key={ed.id}
                      href={`/drop?edition=${ed.id}`}
                      onClick={() => setDrawerOpen(false)}
                      className="text-xs text-white/70 hover:text-white truncate flex items-center justify-between py-1"
                    >
                      <span>{ed.name}</span>
                      <span className="font-mono text-[10px] text-white/40">${ed.price_usd}</span>
                    </Link>
                  ))}
                </div>
              )}
            </div>

            {/* 02 Digital Passport */}
            <Link
              href="/passport"
              onClick={() => setDrawerOpen(false)}
              className="group flex items-baseline gap-4"
            >
              <span className="text-[0.7rem] font-mono text-[#444] group-hover:text-white transition-colors">02</span>
              <span className={`text-[2.2rem] font-bold tracking-[-0.03em] ${
                activePage === 'passport' ? 'text-white' : 'text-[#666] hover:text-white'
              }`}>
                Digital Passport
              </span>
            </Link>

            {/* 03 Creator Studio */}
            <Link
              href="/creator"
              onClick={() => setDrawerOpen(false)}
              className="group flex items-baseline gap-4"
            >
              <span className="text-[0.7rem] font-mono text-[#444] group-hover:text-white transition-colors">03</span>
              <span className={`text-[2.2rem] font-bold tracking-[-0.03em] ${
                activePage === 'creator' ? 'text-white' : 'text-[#666] hover:text-white'
              }`}>
                Creator Studio
              </span>
            </Link>
          </div>

          <div className="mt-auto pt-12 border-t border-white/[0.08] flex flex-col gap-8">
            {isSignedIn ? (
              <div className="flex flex-col gap-5">
                <div className="flex flex-col">
                  <span className="text-[0.6rem] font-bold text-[#666] uppercase tracking-[0.1em]">Connected Account</span>
                  <div className="flex items-center justify-between mb-2">
                    <span className="text-base font-bold text-white truncate max-w-[200px]">
                      {user?.email || <span className="text-amber-400 text-xs font-normal">⚠️ No email linked</span>}
                    </span>
                    <button
                      onClick={() => { setSignInMode('update-email'); setIsSignInOpen(true); setDrawerOpen(false); }}
                      className="text-[0.7rem] text-white/70 hover:text-white underline font-semibold"
                    >
                      {user?.email ? 'Change' : '+ Add Email'}
                    </button>
                  </div>
                  
                  {/* Copyable Mobile Wallet Address */}
                  <div 
                    onClick={handleCopyWallet}
                    className="p-3.5 bg-white/[0.03] border border-white/[0.08] rounded-xl flex flex-col gap-1.5 cursor-pointer hover:bg-white/[0.06] active:bg-white/[0.08] transition-all"
                  >
                    <div className="flex justify-between items-center">
                      <span className="text-[0.55rem] font-bold text-[#A3A3A3] uppercase tracking-[0.1em]">Your Account ID</span>
                      <span className="text-[0.55rem] text-[#666] uppercase font-mono">Copy 📋</span>
                    </div>
                    <span className="text-[0.65rem] font-mono text-white/60 break-all leading-normal">{user?.walletAddress}</span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-x-6 gap-y-2 mt-1">
                  <Link 
                    href="/passport/history" 
                    onClick={() => setDrawerOpen(false)}
                    className="text-[0.75rem] font-bold text-white underline flex items-center gap-1.5"
                  >
                    📜 My Orders
                  </Link>

                  <Link 
                    href="/creator" 
                    onClick={() => setDrawerOpen(false)}
                    className="text-[0.75rem] font-bold text-white underline flex items-center gap-1.5"
                  >
                    ✨ Creator Studio
                  </Link>

                  <button onClick={() => { signOut(); setDrawerOpen(false); }} className="text-[0.75rem] font-bold text-[#ff5050] underline">Sign Out</button>
                </div>
              </div>
            ) : (
              <button 
                onClick={() => { setSignInMode('signin'); setIsSignInOpen(true); setDrawerOpen(false); }}
                className="bg-white text-black w-full py-4 rounded-2xl text-[0.8rem] font-bold uppercase tracking-[0.1em]"
              >
                Sign In to Circuit
              </button>
            )}
            
            <div className="flex justify-between items-center text-[0.6rem] font-bold text-[#444] uppercase tracking-[0.2em]">
              <span>Secure Order Tracking</span>
              <span>v1.0.0</span>
            </div>
          </div>
        </div>
      </div>

      {/* Session Expired Notice Banner */}
      {sessionExpired && !isSignedIn && (
        <div className="fixed top-[64px] md:top-[68px] left-0 w-full z-[998] bg-amber-500/15 border-b border-amber-500/35 backdrop-blur-xl px-4 py-2">
          <div className="max-w-[1400px] mx-auto flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-amber-200 font-medium">
              Your session expired. Sign in again to place orders or manage your account.
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={isAuthenticating}
                onClick={() => {
                  clearSessionExpired();
                  triggerConnect();
                }}
                className="px-3.5 py-1 rounded-full bg-white text-black font-bold text-[0.7rem] hover:bg-neutral-200 transition-colors disabled:opacity-50"
              >
                {isAuthenticating ? 'Signing In...' : 'Sign In'}
              </button>
              <button
                type="button"
                onClick={clearSessionExpired}
                className="text-amber-200/70 hover:text-white px-1.5 text-sm"
                aria-label="Dismiss session expired notice"
              >
                ✕
              </button>
            </div>
          </div>
        </div>
      )}

      <SignInModal isOpen={isSignInOpen} onClose={() => setIsSignInOpen(false)} mode={signInMode} />
    </>
  );
}
