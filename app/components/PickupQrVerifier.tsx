'use client';

import { useState, useRef, useEffect } from 'react';
import { fetchOnChainOrderReceipt, type OnChainOrderReceipt } from '@/lib/solana-service';
import { solanaExplorerAccountUrl, truncateAddress } from '@/lib/utils';
import { showToast } from '@/components/Toast';
import type * as backendApi from '@/lib/backendApi';

interface PickupQrVerifierProps {
  orders: backendApi.ChainOrder[];
  editions: backendApi.Edition[];
}

interface VerifiedResult {
  source: 'on-chain' | 'matched-order';
  validForHandover: boolean;
  cancelled: boolean;
  orderId?: string;
  orderAddress?: string;
  vaultAddress?: string;
  buyerWallet?: string;
  editionName?: string;
  size?: string;
  quantity: number;
  purchasedAt?: string;
  collectedAt?: string;
  garmentSerial?: string | number;
}

const HANDOVER_STORAGE_KEY = 'circuit_creator_handovers';

function loadLocalHandovers(): Record<string, string> {
  if (typeof window === 'undefined') return {};
  try {
    return JSON.parse(localStorage.getItem(HANDOVER_STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

export default function PickupQrVerifier({ orders, editions }: PickupQrVerifierProps) {
  const [rawInput, setRawInput] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [result, setResult] = useState<VerifiedResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [handovers, setHandovers] = useState<Record<string, string>>({});
  const [cameraOpen, setCameraOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setHandovers(loadLocalHandovers());
    return () => stopCamera();
  }, []);

  const stopCamera = () => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraOpen(false);
  };

  const extractLookupKeys = (input: string): { orderId?: string; pda?: string; editionId?: string } => {
    const trimmed = input.trim();
    if (!trimmed) return {};
    try {
      if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
        const url = new URL(trimmed);
        return {
          orderId: url.searchParams.get('order') || url.searchParams.get('orderId') || undefined,
          pda: url.searchParams.get('pda') || undefined,
          editionId: url.searchParams.get('edition') || undefined,
        };
      }
    } catch {
      // Not a URL — treat as raw ID or Solana PDA
    }
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed);
    return isUuid ? { orderId: trimmed } : { pda: trimmed };
  };

  const verifyCode = async (valueToVerify?: string) => {
    const query = (valueToVerify ?? rawInput).trim();
    if (!query) return;

    setVerifying(true);
    setErrorMsg(null);
    setResult(null);

    try {
      const { orderId, pda, editionId } = extractLookupKeys(query);

      // 1. Cross-match against creator's own loaded batch orders
      const matchedOrder = orders.find((o) => {
        if (orderId && o.id?.toLowerCase() === orderId.toLowerCase()) return true;
        if (pda && o.order_address?.toLowerCase() === pda.toLowerCase()) return true;
        return false;
      });

      const targetPda = pda || matchedOrder?.order_address;
      let chainReceipt: OnChainOrderReceipt | null = null;
      if (targetPda) {
        chainReceipt = await fetchOnChainOrderReceipt(targetPda);
      }

      if (!chainReceipt && !matchedOrder) {
        setErrorMsg('No matching order found on Solana Devnet or in your brand orders. Check the QR link or Order ID.');
        return;
      }

      const matchedOrderRefunded = Boolean(
        matchedOrder?.amount_lamports &&
        matchedOrder?.refunded_lamports &&
        BigInt(matchedOrder.amount_lamports) > BigInt(0) &&
        BigInt(matchedOrder.refunded_lamports) >= BigInt(matchedOrder.amount_lamports)
      );
      const cancelled = chainReceipt
        ? chainReceipt.cancelled || chainReceipt.isFullyRefunded
        : Boolean(matchedOrder?.cancelled) || matchedOrderRefunded;
      const matchedEdition =
        editions.find((e) => e.id === editionId) ||
        editions.find((e) => e.id === (matchedOrder as any)?.edition_id);

      setResult({
        source: chainReceipt ? 'on-chain' : 'matched-order',
        validForHandover: !cancelled,
        cancelled,
        orderId: matchedOrder?.id || orderId,
        orderAddress: chainReceipt?.orderAddress || matchedOrder?.order_address,
        vaultAddress: chainReceipt?.vaultAddress || matchedOrder?.vault_address,
        buyerWallet: chainReceipt?.buyerWallet || matchedOrder?.buyer_wallet,
        editionName: matchedEdition?.name || (matchedOrder as any)?.edition_name || editionId || 'Circuit Edition',
        size: matchedOrder?.size || undefined,
        quantity: chainReceipt?.quantity ?? Number(matchedOrder?.quantity || 1),
        purchasedAt: chainReceipt?.purchasedAt || matchedOrder?.purchased_at || matchedOrder?.created_at,
        collectedAt: matchedOrder?.collected_at,
        garmentSerial: matchedOrder?.garment_serial,
      });
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not verify QR code right now. Please try again.');
    } finally {
      setVerifying(false);
    }
  };

  const startCameraScan = async () => {
    if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      showToast('Camera Unavailable', 'Use the paste box below to enter the buyer QR link or Order ID.');
      return;
    }
    const BarcodeDetectorCtor = (window as any).BarcodeDetector;
    if (!BarcodeDetectorCtor) {
      showToast('Browser Notice', 'Live QR camera scanning is supported in Chrome/Edge/Android. You can scan with your phone camera and paste the link below.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 60);

      const detector = new BarcodeDetectorCtor({ formats: ['qr_code'] });
      scanTimerRef.current = window.setInterval(async () => {
        if (!videoRef.current || videoRef.current.readyState < 2) return;
        try {
          const barcodes = await detector.detect(videoRef.current);
          if (barcodes && barcodes.length > 0 && barcodes[0].rawValue) {
            const scanned = String(barcodes[0].rawValue);
            setRawInput(scanned);
            stopCamera();
            verifyCode(scanned);
          }
        } catch {
          // Ignore single-frame detection errors
        }
      }, 450);
    } catch {
      showToast('Camera Permission Denied', 'Allow camera access or paste the QR verification link manually.');
      stopCamera();
    }
  };

  const handoverKey = result?.orderAddress || result?.orderId || '';
  const isHandedOver = Boolean(handoverKey && (handovers[handoverKey] || result?.collectedAt));

  const toggleHandover = () => {
    if (!handoverKey) return;
    const next = { ...handovers };
    if (next[handoverKey]) {
      delete next[handoverKey];
      showToast('Handover Cleared', 'Order marked as awaiting pickup.');
    } else {
      next[handoverKey] = new Date().toISOString();
      showToast('✓ Handover Logged', 'Garment pickup recorded in your studio checklist.');
    }
    setHandovers(next);
    try {
      localStorage.setItem(HANDOVER_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  };

  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 sm:p-5 flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <span className="text-[0.6rem] font-mono font-bold uppercase tracking-[0.2em] text-emerald-400 block">
            Collection Point & Handover
          </span>
          <h3 className="text-base sm:text-lg font-bold text-white">Verify Buyer Pickup QR</h3>
          <p className="text-xs text-[#888]">
            Scan a buyer&apos;s QR code or paste their Passport link / Order PDA to verify live payment &amp; cancellation status on Solana before handing over a garment.
          </p>
        </div>
        <button
          type="button"
          onClick={cameraOpen ? stopCamera : startCameraScan}
          className="px-3.5 py-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 text-xs font-bold transition-colors shrink-0"
        >
          {cameraOpen ? '✕ Close Camera' : '📷 Scan QR Camera'}
        </button>
      </div>

      {cameraOpen && (
        <div className="relative rounded-2xl overflow-hidden border border-emerald-500/30 bg-black max-w-sm mx-auto w-full aspect-square">
          <video ref={videoRef} playsInline muted className="w-full h-full object-cover" />
          <div className="absolute inset-0 border-2 border-emerald-400/50 m-10 rounded-xl pointer-events-none" />
          <span className="absolute bottom-3 left-1/2 -translate-x-1/2 px-3 py-1 rounded-full bg-black/75 text-[0.65rem] font-mono text-emerald-300">
            Point camera at buyer&apos;s QR code
          </span>
        </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          verifyCode();
        }}
        className="flex flex-col sm:flex-row gap-2"
      >
        <input
          type="text"
          value={rawInput}
          onChange={(e) => setRawInput(e.target.value)}
          placeholder="Paste buyer QR link, Order Receipt PDA, or Order ID..."
          className="flex-1 bg-black/60 border border-white/15 rounded-xl px-3.5 py-2.5 text-xs text-white placeholder:text-[#555] focus:outline-none focus:border-white/40 font-mono"
        />
        <button
          type="submit"
          disabled={verifying || !rawInput.trim()}
          className="btn-circuit shrink-0 disabled:opacity-40"
        >
          <span>{verifying ? 'Verifying...' : 'Verify Order'}</span>
        </button>
      </form>

      {errorMsg && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
          {errorMsg}
        </div>
      )}

      {result && (
        <div
          className={`rounded-2xl border p-4 flex flex-col gap-3 animate-fade-in ${
            result.cancelled
              ? 'border-red-500/40 bg-red-500/10'
              : 'border-emerald-500/35 bg-emerald-500/[0.06]'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className={`w-2.5 h-2.5 rounded-full ${result.cancelled ? 'bg-red-400' : 'bg-emerald-400'}`} />
              <span className={`text-xs font-bold uppercase tracking-wider font-mono ${result.cancelled ? 'text-red-300' : 'text-emerald-300'}`}>
                {result.cancelled
                  ? '✗ Cancelled & Refunded — Do Not Hand Over'
                  : '✓ Valid Paid Order — Verified on Solana'}
              </span>
            </div>
            {!result.cancelled && (
              <button
                type="button"
                onClick={toggleHandover}
                className={`px-3 py-1.5 rounded-lg text-[0.68rem] font-bold uppercase tracking-wider transition-colors ${
                  isHandedOver
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'bg-white text-black hover:bg-neutral-200'
                }`}
              >
                {isHandedOver ? '✓ Handed Over' : 'Mark Handed Over'}
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
            <div className="rounded-xl bg-black/40 border border-white/10 p-2.5">
              <span className="text-[0.58rem] uppercase font-mono text-[#777] block">Edition</span>
              <span className="text-white font-semibold truncate block">{result.editionName}</span>
            </div>
            <div className="rounded-xl bg-black/40 border border-white/10 p-2.5">
              <span className="text-[0.58rem] uppercase font-mono text-[#777] block">Quantity / Size</span>
              <span className="text-white font-mono font-semibold block">
                {result.quantity} unit{result.quantity === 1 ? '' : 's'}{result.size ? ` · ${result.size}` : ''}
              </span>
            </div>
            <div className="rounded-xl bg-black/40 border border-white/10 p-2.5">
              <span className="text-[0.58rem] uppercase font-mono text-[#777] block">Buyer Wallet</span>
              <span className="text-white font-mono block">
                {result.buyerWallet ? truncateAddress(result.buyerWallet) : '—'}
              </span>
            </div>
            <div className="rounded-xl bg-black/40 border border-white/10 p-2.5">
              <span className="text-[0.58rem] uppercase font-mono text-[#777] block">Purchased</span>
              <span className="text-white font-mono block">
                {result.purchasedAt ? new Date(result.purchasedAt).toLocaleDateString() : '—'}
              </span>
            </div>
          </div>

          {result.orderAddress && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-[0.65rem] font-mono text-white/60 pt-1 border-t border-white/10">
              <span>Order PDA: {truncateAddress(result.orderAddress)}</span>
              <a
                href={solanaExplorerAccountUrl(result.orderAddress)}
                target="_blank"
                rel="noopener noreferrer"
                className="text-emerald-300 hover:text-emerald-200 underline"
              >
                View on Solana Explorer ↗
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
