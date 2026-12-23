'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Transaction } from '@solana/web3.js';
import { useWallet } from '@solana/wallet-adapter-react';
import { getEditions } from '@/lib/db';
import * as backendApi from '@/lib/backendApi';
import { fetchDropsUpgradeAuthority, executeVerifiedAdminAction, fetchVaultTransactions, type VaultTransactionItem } from '@/lib/solana-service';
import { useAuth } from '@/lib/auth-context';
import { getLiveSolPrice, DEFAULT_SOL_MARKET_PRICE } from '@/lib/price-service';
import { solanaExplorerAccountUrl, solanaExplorerTxUrl, solscanTxUrl } from '@/lib/utils';
import AdminNavbar from '@/components/AdminNavbar';
import { showToast } from '@/components/Toast';

// ── Types ──────────────────────────────────────────────────────────────

interface Order {
  id: string;
  email: string;
  drop_id: string;
  status: string;
  tx_signature: string;
  created_at: string;
  size?: string;
  amount_usd: number;
  amount_lamports?: string;
  garment_serial?: string;
}

interface Edition {
  id: string;
  brand_id?: string;
  name: string;
  price_usd: number;
  max_supply: number;
  is_active: boolean;
  published?: boolean;
  chain_status?: string;
  fulfillment_status?: backendApi.FulfillmentStatus;
  fulfillment_note?: string | null;
  fulfillment_updated_at?: string | null;
}

interface DisputeItem {
  id: string;
  order_id: string;
  batch_id?: string;
  user_email: string;
  drop_id: string;
  reason: string;
  status: 'active' | 'investigating' | 'refunded' | 'resolved' | 'dismissed';
  is_frozen: boolean;
  admin_note?: string | null;
  created_at: string;
}

type AdminTab = 'overview' | 'brands' | 'collections' | 'disputes' | 'payments';
type AdminRole = 'admin_authority' | 'platform_authority' | 'upgrade_authority' | null;

const shortAddr = (addr?: string | null) =>
  addr && addr.length > 10 ? `${addr.slice(0, 6)}...${addr.slice(-4)}` : addr || '—';

export default function AdminDashboard() {
  const { user, isSignedIn, triggerConnect } = useAuth();
  const { signTransaction } = useWallet();
  const router = useRouter();

  const [activeTab, setActiveTab] = useState<AdminTab>('overview');
  const [loading, setLoading] = useState(true);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [adminRole, setAdminRole] = useState<AdminRole>(null);
  // TEMP: Tracks when /api/chain/status is unavailable so the UI shell renders for testing; remove when switching to fail-closed.
  const [isChainFallbackMode, setIsChainFallbackMode] = useState(false);

  const [liveSolPrice, setLiveSolPrice] = useState<number>(DEFAULT_SOL_MARKET_PRICE);
  const [brands, setBrands] = useState<backendApi.Brand[]>([]);
  const [editions, setEditions] = useState<Edition[]>([]);
  const [batchesByEdition, setBatchesByEdition] = useState<Record<string, backendApi.Batch[]>>({});
  const [orders, setOrders] = useState<Order[]>([]);
  const [disputes, setDisputes] = useState<DisputeItem[]>([]);
  const [chainStatus, setChainStatus] = useState<{
    network: string;
    drops_program_id: string;
    escrow_program_id: string;
    config_address: string;
    operational_wallet: string;
    admin_wallet: string;
    upgrade_authority_wallet?: string | null;
  } | null>(null);

  // Module UI States
  const [brandSearch, setBrandSearch] = useState('');
  const [selectedBrandId, setSelectedBrandId] = useState<string | null>(null);
  const [suspendedBrandIds, setSuspendedBrandIds] = useState<string[]>([]);

  const [collectionFilter, setCollectionFilter] = useState<'all' | 'open' | 'closed' | 'fulfilled'>('all');
  const [selectedCollectionId, setSelectedCollectionId] = useState<string | null>(null);
  const [collectionOrderSearch, setCollectionOrderSearch] = useState('');
  const [fulfilledDropIds, setFulfilledDropIds] = useState<string[]>([]);

  const [selectedDisputeCollectionId, setSelectedDisputeCollectionId] = useState<string | null>(null);
  const [disputeFilter, setDisputeFilter] = useState<'all' | 'open' | 'resolved'>('all');
  const [isProcessingDispute, setIsProcessingDispute] = useState<string | null>(null);

  const [escrowByBatchId, setEscrowByBatchId] = useState<
    Record<
      string,
      Partial<backendApi.EscrowSummary> & {
        frozen: boolean;
        advance_claimed: boolean;
        balance_claimed: boolean;
      }
    >
  >({});
  const [togglingFreezeBatchId, setTogglingFreezeBatchId] = useState<string | null>(null);
  const [togglingBrandId, setTogglingBrandId] = useState<string | null>(null);
  const [togglingFulfillId, setTogglingFulfillId] = useState<string | null>(null);
  const [showPoolInfo, setShowPoolInfo] = useState(false);
  const [inspectVaultBatchId, setInspectVaultBatchId] = useState<string | null>(null);
  const [vaultTxHistory, setVaultTxHistory] = useState<Record<string, VaultTransactionItem[]>>({});
  const [loadingVaultTxBatchId, setLoadingVaultTxBatchId] = useState<string | null>(null);

  const openAdminVaultInspector = async (batchId: string, vaultAddress?: string) => {
    setInspectVaultBatchId(batchId);
    if (!vaultAddress || vaultTxHistory[batchId]) return;
    setLoadingVaultTxBatchId(batchId);
    try {
      const txs = await fetchVaultTransactions(vaultAddress, 10);
      setVaultTxHistory((prev) => ({ ...prev, [batchId]: txs }));
    } finally {
      setLoadingVaultTxBatchId((cur) => (cur === batchId ? null : cur));
    }
  };

  const canExecuteEscrowActions = adminRole === 'admin_authority' || isChainFallbackMode;

  const fetchData = async () => {
    try {
      setLoading(true);
      const priceRate = liveSolPrice > 0 ? liveSolPrice : DEFAULT_SOL_MARKET_PRICE;

      let overviewData: Awaited<ReturnType<typeof backendApi.getAdminOverview>> | null = null;
      try {
        overviewData = await backendApi.getAdminOverview();
        if (overviewData?.brands) setBrands(overviewData.brands);
      } catch (err) {
        console.warn('Admin overview unavailable, using scoped fallback:', err);
        try {
          const bRes = await backendApi.getMyBrands();
          if (bRes?.brands) setBrands(bRes.brands);
        } catch (_) {}
      }

      const editionsList: Edition[] = overviewData?.editions?.length
        ? (overviewData.editions as Edition[])
        : ((await getEditions(false)) as Edition[]) || [];
      setEditions(editionsList);

      const batchToEdition = new Map<string, string>();
      const groupedBatches: Record<string, backendApi.Batch[]> = {};
      const allBatchesList: backendApi.Batch[] = [];

      if (overviewData?.batches && Array.isArray(overviewData.batches)) {
        overviewData.batches.forEach((b) => {
          if (b.id && b.edition_id) batchToEdition.set(b.id, b.edition_id);
          if (!groupedBatches[b.edition_id]) groupedBatches[b.edition_id] = [];
          groupedBatches[b.edition_id].push(b);
          allBatchesList.push(b);
        });
      } else {
        for (const ed of editionsList) {
          try {
            const bRes = await backendApi.getMyBatches({ editionId: ed.id });
            if (bRes?.batches) {
              groupedBatches[ed.id] = bRes.batches;
              bRes.batches.forEach((b) => {
                if (b.id && b.edition_id) batchToEdition.set(b.id, b.edition_id);
                allBatchesList.push(b);
              });
            }
          } catch (_) {}
        }
      }
      setBatchesByEdition(groupedBatches);

      // Fetch live escrow state for initialized batches
      const initializedBatches = allBatchesList.filter((b) => b.chain_status === 'initialized');
      const escrowEntries = await Promise.all(
        initializedBatches.slice(0, 30).map(async (b) => {
          try {
            const eRes = await backendApi.getBatchEscrow(b.id);
            return [b.id, eRes.escrow] as const;
          } catch {
            return null;
          }
        })
      );
      const nextEscrow: typeof escrowByBatchId = {};
      escrowEntries.forEach((entry) => {
        if (entry) nextEscrow[entry[0]] = entry[1];
      });
      setEscrowByBatchId(nextEscrow);

      // Aggregate Orders
      const ordersMap = new Map<string, Order>();
      const addOrder = (o: any, fallbackDropId?: string) => {
        if (!o) return;
        const key = o.id || o.purchase_signature || o.tx_signature;
        if (!key || ordersMap.has(key)) return;
        ordersMap.set(key, {
          id: key,
          email:
            o.email ||
            (o.buyer_wallet ? shortAddr(o.buyer_wallet) : 'Customer'),
          drop_id: o.drop_id || fallbackDropId || batchToEdition.get(o.batch_id) || '',
          status: o.status || (o.cancelled ? 'cancelled' : 'confirmed'),
          tx_signature: o.purchase_signature || o.tx_signature || key,
          created_at: o.purchased_at || o.created_at || new Date().toISOString(),
          size: o.size || 'M',
          amount_usd: o.amount_usd
            ? Number(o.amount_usd)
            : o.amount_lamports
              ? (Number(BigInt(o.amount_lamports)) / 1e9) * priceRate
              : 0,
          amount_lamports: o.amount_lamports ? String(o.amount_lamports) : undefined,
          garment_serial: o.garment_serial ? String(o.garment_serial) : undefined,
        });
      };

      if (overviewData?.orders) {
        overviewData.orders.forEach((o) => addOrder(o));
      } else {
        try {
          const chainOrders = await backendApi.getMyChainOrders();
          chainOrders?.orders?.forEach((o) => addOrder(o));
        } catch (_) {}
      }

      const ordersList = Array.from(ordersMap.values());
      setOrders(ordersList);

      // Hydrate Brand Suspensions & Collection Fulfillment
      if (overviewData?.brands) {
        setSuspendedBrandIds(overviewData.brands.filter((b) => Boolean(b.suspended_at)).map((b) => b.id));
      } else if (typeof window !== 'undefined') {
        try {
          setSuspendedBrandIds(JSON.parse(localStorage.getItem('circuit_suspended_brands') || '[]'));
        } catch (_) {}
      }

      if (overviewData?.editions) {
        setFulfilledDropIds(
          overviewData.editions.filter((e) => e.fulfillment_status === 'fulfilled').map((e) => e.id)
        );
      } else if (typeof window !== 'undefined') {
        try {
          setFulfilledDropIds(JSON.parse(localStorage.getItem('circuit_fulfilled_drops') || '[]'));
        } catch (_) {}
      }

      // Hydrate Disputes
      const orderToDropMap = new Map<string, string>();
      const orderToBatchMap = new Map<string, string>();
      ordersList.forEach((o) => {
        if (o.id && o.drop_id) orderToDropMap.set(o.id, o.drop_id);
      });
      (overviewData?.orders || []).forEach((o) => {
        if (o.id && o.batch_id) orderToBatchMap.set(o.id, o.batch_id);
      });

      const rawReports =
        overviewData?.reports && Array.isArray(overviewData.reports)
          ? overviewData.reports
          : await backendApi.getAdminReports().then((r) => r?.reports).catch(() => null);

      if (rawReports && Array.isArray(rawReports)) {
        const mapStatus = (s?: string): DisputeItem['status'] => {
          if (s === 'under_review') return 'investigating';
          if (s === 'resolved') return 'resolved';
          if (s === 'dismissed') return 'dismissed';
          return 'active';
        };
        const formatted: DisputeItem[] = rawReports.map((r, i) => {
          const batchId = orderToBatchMap.get(r.order_id);
          const batchEscrow = batchId ? nextEscrow[batchId] : undefined;
          return {
            id: `disp-${i + 1}`,
            order_id: r.order_id,
            batch_id: batchId,
            user_email: r.user_id || 'Customer',
            drop_id: (r as any).drop_id || orderToDropMap.get(r.order_id) || '',
            reason: r.message,
            status: mapStatus(r.status),
            is_frozen: batchEscrow ? Boolean(batchEscrow.frozen) : false,
            admin_note: r.admin_note,
            created_at: r.created_at || new Date().toISOString(),
          };
        });
        setDisputes(formatted);
      } else {
        setDisputes([]);
      }
    } catch (err) {
      console.error('Failed to load admin data:', err);
    } finally {
      setHasLoadedOnce(true);
      setLastSyncedAt(Date.now());
      setLoading(false);
    }
  };

  useEffect(() => {
    let isCancelled = false;

    async function checkAuthAndFetch() {
      if (!isSignedIn || !user?.walletAddress) {
        router.push('/admin/login');
        return;
      }

      try {
        setLoading(true);
        getLiveSolPrice()
          .then(({ price }) => {
            if (price > 0) setLiveSolPrice(price);
          })
          .catch(() => {});

        const [chainRes, rpcUpgradeAuth] = await Promise.all([
          backendApi.getChainStatus().catch(() => null),
          fetchDropsUpgradeAuthority().catch(() => null),
        ]);
        if (isCancelled) return;

        if (chainRes && chainRes.admin_wallet) {
          const upgradeAuthWallet = chainRes.upgrade_authority_wallet || rpcUpgradeAuth;
          setChainStatus({ ...chainRes, upgrade_authority_wallet: upgradeAuthWallet });
          setIsChainFallbackMode(false);

          if (user.walletAddress === chainRes.admin_wallet) {
            setAdminRole('admin_authority');
          } else if (user.walletAddress === chainRes.operational_wallet) {
            setAdminRole('platform_authority');
          } else if (upgradeAuthWallet && user.walletAddress === upgradeAuthWallet) {
            setAdminRole('upgrade_authority');
          } else {
            setAdminRole(null);
            setIsAuthorized(false);
            setAuthError('This wallet does not have admin access. Please switch to an authorized Circuit wallet.');
            setLoading(false);
            return;
          }
        } else {
          // TEMP: Fail-open UI shell for testing when /api/chain/status is unreachable; remove for fail-closed production.
          setAdminRole(null);
          setIsChainFallbackMode(true);
        }

        setIsAuthorized(true);
        setAuthError(null);
        await fetchData();
      } catch (err) {
        console.error('Admin verification error:', err);
        setIsAuthorized(false);
      } finally {
        if (!isCancelled) setLoading(false);
      }
    }

    checkAuthAndFetch();
    return () => {
      isCancelled = true;
    };
  }, [router, isSignedIn, user?.walletAddress]);

  const allBatches = useMemo(() => Object.values(batchesByEdition).flat(), [batchesByEdition]);

  // Collection Status: Open / Closed / Fulfilled (Closed and Fulfilled remain strictly separate)
  const getCollectionStatus = (ed: Edition): 'open' | 'closed' | 'fulfilled' => {
    const edOrders = orders.filter((o) => o.drop_id === ed.id && o.status !== 'cancelled');
    const allOrdersDelivered = edOrders.length > 0 && edOrders.every((o) => o.status === 'delivered');
    if (fulfilledDropIds.includes(ed.id) || ed.fulfillment_status === 'fulfilled' || allOrdersDelivered) {
      return 'fulfilled';
    }
    const edBatches = batchesByEdition[ed.id] || [];
    const nowMs = Date.now();
    const hasOpenBatch = edBatches.some(
      (b) => b.is_active && b.chain_status === 'initialized' && new Date(b.closes_at).getTime() > nowMs
    );
    if (hasOpenBatch) return 'open';
    const hasClosedBatch = edBatches.some((b) => new Date(b.closes_at).getTime() <= nowMs);
    if (hasClosedBatch || ed.is_active === false) return 'closed';
    return 'open';
  };

  // Actions
  const handleToggleBrandSuspension = async (brand: backendApi.Brand) => {
    if (!canExecuteEscrowActions) {
      showToast('Permission Required', 'Only the Full Admin wallet can suspend or reinstate brands.');
      return;
    }
    const isSuspended = suspendedBrandIds.includes(brand.id);
    const nextSuspended = !isSuspended;
    setTogglingBrandId(brand.id);
    try {
      await backendApi.updateAdminBrandSuspension(brand.id, {
        suspended: nextSuspended,
        reason: nextSuspended ? 'Suspended by Circuit Admin' : undefined,
      });
      setSuspendedBrandIds((prev) =>
        nextSuspended ? [...prev, brand.id] : prev.filter((id) => id !== brand.id)
      );
      showToast(
        nextSuspended ? 'Brand Suspended' : 'Brand Active',
        nextSuspended ? `"${brand.name}" has been suspended.` : `"${brand.name}" is now active.`
      );
    } catch (err: any) {
      showToast('Update Failed', err?.message || 'Could not update brand status.');
    } finally {
      setTogglingBrandId(null);
    }
  };

  const handleToggleCollectionFulfilled = async (ed: Edition) => {
    if (!canExecuteEscrowActions) {
      showToast('Permission Required', 'Only the Full Admin wallet can update fulfillment status.');
      return;
    }
    const isFulfilled = getCollectionStatus(ed) === 'fulfilled';
    const nextStatus: backendApi.FulfillmentStatus = isFulfilled ? 'in_production' : 'fulfilled';
    setTogglingFulfillId(ed.id);
    try {
      await backendApi.updateAdminEditionFulfillment(ed.id, {
        status: nextStatus,
        note: isFulfilled ? 'Reopened to Closed' : 'Marked Fulfilled by Admin',
      });
      setFulfilledDropIds((prev) =>
        isFulfilled ? prev.filter((id) => id !== ed.id) : [...prev, ed.id]
      );
      showToast(
        isFulfilled ? 'Marked Closed' : 'Marked Fulfilled',
        isFulfilled ? `"${ed.name}" returned to Closed.` : `"${ed.name}" marked as Fulfilled.`
      );
    } catch (err: any) {
      showToast('Update Failed', err?.message || 'Could not update collection status.');
    } finally {
      setTogglingFulfillId(null);
    }
  };

  const handleManualSellerPayout = async (batchId: string, availableLamports: string) => {
    if (!canExecuteEscrowActions || !signTransaction) {
      showToast('Wallet Required', 'Connect the Full Admin wallet to release manual seller payouts.');
      return;
    }
    setTogglingFreezeBatchId(batchId);
    try {
      await executeVerifiedAdminAction(
        batchId,
        {
          action: 'seller_payment',
          amount_lamports: availableLamports,
          reason: 'Manual settlement seller balance payout',
        },
        signTransaction
      );

      setEscrowByBatchId((prev) => {
        const cur = prev[batchId];
        if (!cur) return prev;
        const paid = BigInt(cur.total_seller_paid || '0') + BigInt(availableLamports);
        return {
          ...prev,
          [batchId]: {
            ...cur,
            balance_claimed: true,
            total_seller_paid: paid.toString(),
          },
        };
      });
      showToast('✓ Seller Balance Released', 'Remaining vault balance transferred to brand payout wallet on Solana.');
    } catch (err: any) {
      showToast('Payout Failed', err?.message || 'Could not release manual seller payout.');
    } finally {
      setTogglingFreezeBatchId(null);
    }
  };

  const handleEscrowFreezeToggle = async (batchId: string, freeze: boolean) => {
    if (!canExecuteEscrowActions || !signTransaction) {
      showToast('Wallet Required', 'Connect the Full Admin wallet to freeze or unfreeze payouts.');
      return;
    }
    setTogglingFreezeBatchId(batchId);
    try {
      await executeVerifiedAdminAction(
        batchId,
        {
          action: freeze ? 'freeze' : 'unfreeze',
          reason: freeze ? 'Admin payment hold activated' : 'Admin payment hold removed',
        },
        signTransaction
      );

      setEscrowByBatchId((prev) => ({
        ...prev,
        [batchId]: {
          ...(prev[batchId] || { advance_claimed: false, balance_claimed: false }),
          frozen: freeze,
        },
      }));
      showToast(
        freeze ? 'Payout Frozen' : 'Payout Unfrozen',
        freeze ? '70% balance payout is now on hold.' : '70% balance hold removed.'
      );
    } catch (err: any) {
      showToast('Action Failed', err?.message || 'Could not update payout hold.');
    } finally {
      setTogglingFreezeBatchId(null);
    }
  };

  const handleDisputeAction = async (
    dispute: DisputeItem,
    action: 'freeze' | 'unfreeze' | 'refund' | 'pay_seller' | 'resolve' | 'dismiss'
  ) => {
    if (!canExecuteEscrowActions) {
      showToast('Permission Required', 'Only the Full Admin wallet can resolve disputes.');
      return;
    }
    setIsProcessingDispute(dispute.id);
    try {
      const batchId = dispute.batch_id || (dispute.drop_id ? batchesByEdition[dispute.drop_id]?.[0]?.id : undefined);

      if (
        batchId &&
        signTransaction &&
        (action === 'freeze' || action === 'unfreeze' || action === 'refund' || action === 'pay_seller')
      ) {
        const chainAction = action === 'pay_seller' ? 'seller_payment' : action;
        const matchedOrder = orders.find((o) => o.id === dispute.order_id);
        const rawLamports = matchedOrder?.amount_lamports ? String(matchedOrder.amount_lamports) : undefined;
        await executeVerifiedAdminAction(
          batchId,
          {
            action: chainAction,
            ...(action === 'refund' ? { order_id: dispute.order_id } : {}),
            ...((action === 'refund' || action === 'pay_seller') && rawLamports ? { amount_lamports: rawLamports } : {}),
            reason: `Dispute ${action} for order ${dispute.order_id}`,
          },
          signTransaction
        );
      }

      const backendStatus: backendApi.AdminReportStatus =
        action === 'freeze'
          ? 'under_review'
          : action === 'dismiss'
            ? 'dismissed'
            : action === 'unfreeze'
              ? 'open'
              : 'resolved';

      await backendApi.updateAdminReportStatus(dispute.order_id, {
        status: backendStatus,
        admin_note: `Admin action: ${action}`,
      });

      const uiStatus: DisputeItem['status'] =
        action === 'freeze'
          ? 'investigating'
          : action === 'refund'
            ? 'refunded'
            : action === 'dismiss'
              ? 'dismissed'
              : action === 'unfreeze'
                ? 'active'
                : 'resolved';

      const nextFrozen = action === 'freeze' ? true : action === 'resolve' ? dispute.is_frozen : false;
      setDisputes((prev) =>
        prev.map((d) => (d.id === dispute.id ? { ...d, status: uiStatus, is_frozen: nextFrozen } : d))
      );
      if (batchId && (action === 'freeze' || action === 'unfreeze')) {
        setEscrowByBatchId((prev) => ({
          ...prev,
          [batchId]: { ...(prev[batchId] || { advance_claimed: false, balance_claimed: false }), frozen: action === 'freeze' },
        }));
      }

      const labels: Record<typeof action, string> = {
        freeze: 'Payout frozen & dispute marked under review.',
        unfreeze: 'Payout hold removed.',
        refund: 'Buyer refund processed.',
        pay_seller: '70% balance released to brand.',
        resolve: 'Dispute marked resolved.',
        dismiss: 'Dispute dismissed.',
      };
      showToast('Updated', labels[action]);
    } catch (err: any) {
      showToast('Action Failed', err?.message || 'Could not update dispute.');
    } finally {
      setIsProcessingDispute(null);
    }
  };

  const copyText = (text: string, label: string) => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(text);
      showToast('Copied', `${label} copied to clipboard.`);
    }
  };

  // Derived Totals
  const totalVolume = useMemo(
    () => orders.filter((o) => o.status !== 'cancelled').reduce((sum, o) => sum + Number(o.amount_usd || 0), 0),
    [orders]
  );
  const advancePool = totalVolume * 0.3;
  const balancePool = totalVolume * 0.7;

  const openCount = editions.filter((ed) => getCollectionStatus(ed) === 'open').length;
  const closedCount = editions.filter((ed) => getCollectionStatus(ed) === 'closed').length;
  const fulfilledCount = editions.filter((ed) => getCollectionStatus(ed) === 'fulfilled').length;
  const unresolvedDisputes = disputes.filter((d) => d.status === 'active' || d.status === 'investigating').length;
  const frozenCount = Object.values(escrowByBatchId).filter((e) => e.frozen).length;

  // Auth / Loading Gate
  if (!isAuthorized) {
    if (authError) {
      return (
        <div className="min-h-screen bg-black text-white flex flex-col items-center justify-center px-4 py-12">
          <AdminNavbar />
          <div className="card-glass max-w-md w-full p-6 sm:p-8 border border-white/10 rounded-3xl text-center flex flex-col items-center gap-5">
            <div className="w-12 h-12 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-xl">
              🛡️
            </div>
            <div className="space-y-2">
              <h2 className="text-xl font-bold">Admin Access Required</h2>
              <p className="text-xs sm:text-sm text-[#888] leading-relaxed">{authError}</p>
            </div>
            <div className="flex flex-col sm:flex-row gap-3 w-full">
              <button onClick={() => triggerConnect()} className="btn-circuit py-3 px-5 text-xs justify-center flex-1">
                Switch Wallet
              </button>
              <Link href="/" className="btn-outline-circuit py-3 px-5 text-xs justify-center flex-1 border-white/15">
                Back Home
              </Link>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center px-4">
        <div className="flex flex-col items-center gap-4">
          <div className="w-10 h-10 border-2 border-white/15 border-t-white rounded-full animate-spin" />
          <span className="text-xs text-[#888]">Loading Circuit Admin...</span>
        </div>
      </div>
    );
  }

  const isInitialLoading = loading && !hasLoadedOnce;

  const roleBadge =
    adminRole === 'admin_authority'
      ? { label: 'Full Admin', cls: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30' }
      : adminRole === 'platform_authority'
        ? { label: 'Operations (View Only)', cls: 'text-blue-300 bg-blue-500/15 border-blue-500/30' }
        : adminRole === 'upgrade_authority'
          ? { label: 'Owner (View Only)', cls: 'text-purple-300 bg-purple-500/15 border-purple-500/30' }
          : { label: 'Testing Shell', cls: 'text-amber-300 bg-amber-500/15 border-amber-500/30' };

  return (
    <div className="min-h-screen bg-black text-white selection:bg-white selection:text-black">
      <AdminNavbar />

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-24 sm:pt-28 pb-20">
        {/* TEMP: Fail-open UI shell notice for testing (remove when switching /admin to strict fail-closed) */}
        {isChainFallbackMode && (
          <div className="mb-6 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1">
              <span className="font-semibold text-amber-300 block">
                Temporary Testing Mode (Unverified Shell)
              </span>
              <p className="text-amber-100/80 leading-relaxed">
                Could not verify the admin wallet from the backend. This shell is temporarily visible for testing and will be locked down for production.
              </p>
            </div>
            <span className="text-[0.65rem] uppercase px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-500/30 text-amber-300 shrink-0 self-start sm:self-center">
              TEMP
            </span>
          </div>
        )}

        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-6 mb-6 border-b border-white/10">
          <div>
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className={`text-[0.68rem] px-2.5 py-0.5 rounded-full border font-medium ${roleBadge.cls}`}>
                {roleBadge.label}
              </span>
              {loading ? (
                <span className="inline-flex items-center gap-1.5 text-[0.65rem] font-mono px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                  <span className="w-1.5 h-1.5 rounded-full bg-amber-300 animate-pulse" />
                  {hasLoadedOnce ? 'Syncing...' : 'Loading live data...'}
                </span>
              ) : lastSyncedAt ? (
                <span className="text-[0.65rem] font-mono text-[#666]">
                  Updated {new Date(lastSyncedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                </span>
              ) : null}
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Circuit Admin</h1>
            <p className="text-xs sm:text-sm text-[#888] mt-1">
              Manage brands, collections, customer disputes, and payouts.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={fetchData}
              disabled={loading}
              className="px-3.5 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-xs font-medium text-white/80 hover:text-white transition-colors"
            >
              Refresh
            </button>
            <Link
              href="/drop"
              target="_blank"
              rel="noopener noreferrer"
              className="px-4 py-2 rounded-xl bg-white text-black text-xs font-semibold hover:bg-neutral-200 transition-colors"
            >
              View Storefront ↗
            </Link>
          </div>
        </div>

        {/* Navigation Tabs (Scrollable on Mobile) */}
        <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-3 mb-8 border-b border-white/10">
          {(
            [
              { id: 'overview', label: 'Overview', count: null },
              { id: 'brands', label: 'Brands', count: brands.length },
              { id: 'collections', label: 'Collections', count: editions.length },
              { id: 'disputes', label: 'Disputes', count: unresolvedDisputes, alert: unresolvedDisputes > 0 },
              { id: 'payments', label: 'Payments', count: allBatches.length },
            ] as const
          ).map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-4 py-2 rounded-full text-xs font-semibold whitespace-nowrap transition-all flex items-center gap-2 shrink-0 ${
                  active
                    ? 'bg-white text-black'
                    : 'bg-white/[0.03] text-[#aaa] hover:text-white hover:bg-white/[0.07]'
                }`}
              >
                <span>{tab.label}</span>
                {tab.count !== null && (
                  isInitialLoading ? (
                    <span className="w-5 h-4 rounded-full bg-white/10 animate-pulse inline-block" />
                  ) : (
                    <span
                      className={`text-[0.65rem] px-2 py-0.5 rounded-full ${
                        active
                          ? 'bg-black text-white'
                          : 'alert' in tab && tab.alert
                            ? 'bg-red-500/20 text-red-400 border border-red-500/30'
                            : 'bg-white/10 text-white/80'
                      }`}
                    >
                      {tab.count}
                    </span>
                  )
                )}
              </button>
            );
          })}
        </div>

        {/* ── TAB 1: OVERVIEW ───────────────────────────────────────────── */}
        {activeTab === 'overview' && (
          <div className="space-y-8 animate-fade-in">
            {/* 4 Main Action Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <button
                type="button"
                onClick={() => setActiveTab('brands')}
                className="card-glass p-5 rounded-2xl border border-white/10 hover:border-white/30 text-left transition-all group"
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-[#888]">Brands</span>
                  <span className="text-xs text-[#666] group-hover:text-white">Open →</span>
                </div>
                {isInitialLoading ? (
                  <div className="space-y-2 animate-pulse mt-1">
                    <div className="h-8 w-14 rounded-lg bg-white/10" />
                    <div className="h-3 w-32 rounded bg-white/[0.06]" />
                  </div>
                ) : (
                  <>
                    <div className="text-3xl font-bold text-white">{brands.length}</div>
                    <p className="text-xs text-[#777] mt-1.5">Onboarded brands & profiles</p>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('collections')}
                className="card-glass p-5 rounded-2xl border border-white/10 hover:border-white/30 text-left transition-all group"
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-[#888]">Collections</span>
                  <span className="text-xs text-[#666] group-hover:text-white">Open →</span>
                </div>
                {isInitialLoading ? (
                  <div className="space-y-2 animate-pulse mt-1">
                    <div className="h-8 w-14 rounded-lg bg-white/10" />
                    <div className="h-3 w-40 rounded bg-white/[0.06]" />
                  </div>
                ) : (
                  <>
                    <div className="text-3xl font-bold text-white">{editions.length}</div>
                    <p className="text-xs text-[#888] mt-1.5">
                      <span className="text-emerald-400">{openCount} Open</span> ·{' '}
                      <span className="text-amber-300">{closedCount} Closed</span> ·{' '}
                      <span className="text-blue-400">{fulfilledCount} Fulfilled</span>
                    </p>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('disputes')}
                className={`card-glass p-5 rounded-2xl border text-left transition-all group ${
                  !isInitialLoading && unresolvedDisputes > 0
                    ? 'border-red-500/40 bg-red-950/[0.08] hover:border-red-400'
                    : 'border-white/10 hover:border-white/30'
                }`}
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-[#888]">Dispute Tank</span>
                  <span className="text-xs text-[#666] group-hover:text-white">Open →</span>
                </div>
                {isInitialLoading ? (
                  <div className="space-y-2 animate-pulse mt-1">
                    <div className="h-8 w-16 rounded-lg bg-white/10" />
                    <div className="h-3 w-28 rounded bg-white/[0.06]" />
                  </div>
                ) : (
                  <>
                    <div className="text-3xl font-bold text-white flex items-center gap-2">
                      <span>{unresolvedDisputes > 0 ? '🔴' : '🟢'}</span>
                      <span>{unresolvedDisputes}</span>
                    </div>
                    <p className="text-xs mt-1.5">
                      {unresolvedDisputes > 0 ? (
                        <span className="text-red-400 font-medium">Action required</span>
                      ) : (
                        <span className="text-emerald-400">No open disputes</span>
                      )}
                    </p>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('payments')}
                className="card-glass p-5 rounded-2xl border border-white/10 hover:border-white/30 text-left transition-all group"
              >
                <div className="flex items-center justify-between mb-2">
                  <span className="text-xs font-medium text-[#888]">Payments</span>
                  <span className="text-xs text-[#666] group-hover:text-white">Open →</span>
                </div>
                {isInitialLoading ? (
                  <div className="space-y-2 animate-pulse mt-1">
                    <div className="h-8 w-24 rounded-lg bg-white/10" />
                    <div className="h-3 w-36 rounded bg-white/[0.06]" />
                  </div>
                ) : (
                  <>
                    <div className="text-3xl font-bold text-white">${totalVolume.toFixed(0)}</div>
                    <p className="text-xs text-[#888] mt-1.5">
                      {frozenCount > 0 ? `❄️ ${frozenCount} payout(s) frozen` : '30% & 70% payout status'}
                    </p>
                  </>
                )}
              </button>
            </div>

            {/* Plain-English Money Summary */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="card-glass p-5 rounded-2xl border border-white/10">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-[#888]">Total Held</span>
                  <button
                    type="button"
                    onClick={() => setShowPoolInfo(true)}
                    title="View escrow pool breakdown across all vaults"
                    aria-label="View escrow pool breakdown"
                    className="w-5 h-5 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/15 hover:border-white/40 text-[0.65rem] font-mono font-bold text-white/75 hover:text-white flex items-center justify-center transition-colors shrink-0"
                  >
                    i
                  </button>
                </div>
                {isInitialLoading ? (
                  <div className="space-y-2 animate-pulse mt-2">
                    <div className="h-7 w-28 rounded-md bg-white/10" />
                    <div className="h-3 w-32 rounded bg-white/[0.06]" />
                  </div>
                ) : (
                  <>
                    <span className="text-2xl font-bold text-white mt-1 block">${totalVolume.toFixed(2)}</span>
                    <span className="text-xs text-[#777] mt-1 block">Across {orders.length} order(s)</span>
                  </>
                )}
              </div>
              <div className="card-glass p-5 rounded-2xl border border-white/10">
                <span className="text-xs text-[#888] block">30% Advance Pool</span>
                {isInitialLoading ? (
                  <div className="space-y-2 animate-pulse mt-2">
                    <div className="h-7 w-28 rounded-md bg-amber-300/15" />
                    <div className="h-3 w-40 rounded bg-white/[0.06]" />
                  </div>
                ) : (
                  <>
                    <span className="text-2xl font-bold text-amber-300 mt-1 block">${advancePool.toFixed(2)}</span>
                    <span className="text-xs text-[#777] mt-1 block">Unlocks 48h after a drop closes</span>
                  </>
                )}
              </div>
              <div className="card-glass p-5 rounded-2xl border border-white/10">
                <span className="text-xs text-[#888] block">70% Final Balance Pool</span>
                {isInitialLoading ? (
                  <div className="space-y-2 animate-pulse mt-2">
                    <div className="h-7 w-28 rounded-md bg-blue-400/15" />
                    <div className="h-3 w-32 rounded bg-white/[0.06]" />
                  </div>
                ) : (
                  <>
                    <span className="text-2xl font-bold text-blue-400 mt-1 block">${balancePool.toFixed(2)}</span>
                    <span className="text-xs text-[#777] mt-1 block">Released after delivery</span>
                  </>
                )}
              </div>
            </div>

            {/* Collapsed Developer Info */}
            {chainStatus && (
              <details className="card-glass p-5 rounded-2xl border border-white/10 text-xs">
                <summary className="cursor-pointer font-semibold text-[#aaa] hover:text-white flex items-center justify-between">
                  <span>System Info (Network & Program Details)</span>
                  <span className="text-[#666]">▾</span>
                </summary>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-4 pt-4 border-t border-white/10 font-mono text-[0.7rem]">
                  <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5">
                    <span className="text-[#666] block">Network</span>
                    <span className="text-emerald-400">{chainStatus.network}</span>
                  </div>
                  <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5">
                    <span className="text-[#666] block">Drops Program</span>
                    <span className="text-white/80 break-all">{chainStatus.drops_program_id}</span>
                  </div>
                  <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5">
                    <span className="text-[#666] block">Escrow Program</span>
                    <span className="text-white/80 break-all">{chainStatus.escrow_program_id}</span>
                  </div>
                  <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5">
                    <span className="text-[#666] block">Config Address</span>
                    <span className="text-white/80 break-all">{chainStatus.config_address}</span>
                  </div>
                </div>
              </details>
            )}
          </div>
        )}

        {/* ── TAB 2: BRAND MANAGEMENT ───────────────────────────────────── */}
        {activeTab === 'brands' && (
          <div className="space-y-6 animate-fade-in">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold">Brands ({brands.length})</h2>
                <p className="text-xs text-[#888]">Click a brand to view its profile, collections, and account status.</p>
              </div>
              <input
                type="text"
                placeholder="Search by brand name or handle..."
                value={brandSearch}
                onChange={(e) => setBrandSearch(e.target.value)}
                className="bg-[#0D0D0D] border border-white/10 rounded-xl px-4 py-2.5 text-xs text-white w-full sm:w-72 focus:outline-none focus:border-white/30"
              />
            </div>

            {(() => {
              const filtered = brands.filter(
                (b) =>
                  b.name.toLowerCase().includes(brandSearch.toLowerCase()) ||
                  b.slug.toLowerCase().includes(brandSearch.toLowerCase())
              );
              const selectedBrand = brands.find((b) => b.id === selectedBrandId) || filtered[0] || null;
              const selectedBrandEditions = selectedBrand
                ? editions.filter((ed) => ed.brand_id === selectedBrand.id)
                : [];

              if (isInitialLoading) {
                return (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[0, 1, 2].map((idx) => (
                      <div key={idx} className="card-glass p-5 rounded-2xl border border-white/10 space-y-3 animate-pulse">
                        <div className="h-5 w-40 rounded bg-white/10" />
                        <div className="h-3 w-24 rounded bg-white/[0.06]" />
                        <div className="h-3 w-32 rounded bg-white/[0.06]" />
                      </div>
                    ))}
                  </div>
                );
              }

              if (filtered.length === 0) {
                return (
                  <div className="card-glass p-10 rounded-2xl border border-dashed border-white/10 text-center text-sm text-[#888]">
                    No brands found.
                  </div>
                );
              }

              return (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  <div className="lg:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3.5 content-start">
                    {filtered.map((b) => {
                      const count = editions.filter((ed) => ed.brand_id === b.id).length;
                      const suspended = suspendedBrandIds.includes(b.id);
                      const isSelected = selectedBrand?.id === b.id;

                      return (
                        <button
                          key={b.id}
                          type="button"
                          onClick={() => setSelectedBrandId(b.id)}
                          className={`card-glass p-4 rounded-2xl border text-left transition-all flex flex-col justify-between gap-3 ${
                            isSelected
                              ? 'border-white/50 bg-white/[0.05]'
                              : 'border-white/10 hover:border-white/25'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2 w-full">
                            <div className="min-w-0">
                              <h3 className="font-semibold text-white text-sm truncate">{b.name}</h3>
                              <span className="text-xs text-[#777]">@{b.slug}</span>
                            </div>
                            <span
                              className={`text-[0.65rem] px-2 py-0.5 rounded-full font-medium shrink-0 ${
                                suspended
                                  ? 'bg-red-500/15 text-red-400 border border-red-500/30'
                                  : 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                              }`}
                            >
                              {suspended ? 'Suspended' : 'Active'}
                            </span>
                          </div>
                          <div className="pt-2.5 border-t border-white/5 flex items-center justify-between text-xs text-[#888] w-full">
                            <span>{count} collection(s)</span>
                            <span>Details →</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {selectedBrand && (
                    <div className="card-glass p-5 rounded-2xl border border-white/10 space-y-5 h-fit lg:sticky lg:top-24">
                      <div className="flex items-start justify-between gap-3 pb-4 border-b border-white/10">
                        <div className="min-w-0">
                          <h3 className="text-lg font-bold text-white truncate">{selectedBrand.name}</h3>
                          <span className="text-xs text-[#777]">@{selectedBrand.slug}</span>
                        </div>
                        {canExecuteEscrowActions && (
                          <button
                            type="button"
                            disabled={togglingBrandId === selectedBrand.id}
                            onClick={() => handleToggleBrandSuspension(selectedBrand)}
                            className={`px-3 py-1.5 rounded-xl text-xs font-semibold border shrink-0 ${
                              suspendedBrandIds.includes(selectedBrand.id)
                                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                : 'bg-red-500/15 text-red-300 border-red-500/30'
                            }`}
                          >
                            {togglingBrandId === selectedBrand.id
                              ? 'Saving...'
                              : suspendedBrandIds.includes(selectedBrand.id)
                                ? 'Reinstate'
                                : 'Suspend'}
                          </button>
                        )}
                      </div>

                      <div className="space-y-2.5 text-xs">
                        <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[#777] block text-[0.68rem]">Payout Wallet</span>
                            <span className="font-mono text-white/90">{shortAddr(selectedBrand.payment_wallet_address)}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => copyText(selectedBrand.payment_wallet_address, 'Payout wallet')}
                            className="px-2.5 py-1 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-[0.68rem] text-white/80 shrink-0"
                          >
                            Copy
                          </button>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <span className="text-xs font-medium text-[#888] block">
                          Collections ({selectedBrandEditions.length})
                        </span>
                        {selectedBrandEditions.length === 0 ? (
                          <p className="text-xs text-[#666]">No collections yet.</p>
                        ) : (
                          <div className="space-y-2 max-h-60 overflow-y-auto">
                            {selectedBrandEditions.map((ed) => {
                              const st = getCollectionStatus(ed);
                              return (
                                <button
                                  key={ed.id}
                                  type="button"
                                  onClick={() => {
                                    setSelectedCollectionId(ed.id);
                                    setActiveTab('collections');
                                  }}
                                  className="w-full text-left p-3 rounded-xl bg-white/[0.02] hover:bg-white/[0.06] border border-white/5 flex items-center justify-between gap-2 text-xs"
                                >
                                  <span className="font-medium text-white truncate">{ed.name}</span>
                                  <span
                                    className={`text-[0.65rem] capitalize px-2 py-0.5 rounded-full shrink-0 ${
                                      st === 'open'
                                        ? 'bg-emerald-500/15 text-emerald-400'
                                        : st === 'fulfilled'
                                          ? 'bg-blue-500/15 text-blue-400'
                                          : 'bg-amber-500/15 text-amber-300'
                                    }`}
                                  >
                                    {st}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}

        {/* ── TAB 3: COLLECTION MANAGEMENT ──────────────────────────────── */}
        {activeTab === 'collections' && (
          <div className="space-y-6 animate-fade-in">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-bold">Collections ({editions.length})</h2>
                <p className="text-xs text-[#888]">
                  Closed drops are not fulfilled until orders are delivered or marked fulfilled.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {(
                  [
                    { id: 'all', label: `All (${editions.length})` },
                    { id: 'open', label: `Open (${openCount})` },
                    { id: 'closed', label: `Closed (${closedCount})` },
                    { id: 'fulfilled', label: `Fulfilled (${fulfilledCount})` },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setCollectionFilter(f.id)}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all ${
                      collectionFilter === f.id
                        ? 'bg-white text-black'
                        : 'bg-white/[0.04] text-[#aaa] hover:text-white border border-white/10'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {(() => {
              const visible = editions.filter((ed) =>
                collectionFilter === 'all' ? true : getCollectionStatus(ed) === collectionFilter
              );
              const selectedEd = editions.find((ed) => ed.id === selectedCollectionId) || visible[0] || null;
              const selectedBrand = selectedEd ? brands.find((b) => b.id === selectedEd.brand_id) : null;
              const selectedOrders = selectedEd
                ? orders.filter(
                    (o) =>
                      o.drop_id === selectedEd.id &&
                      (!collectionOrderSearch ||
                        o.id.toLowerCase().includes(collectionOrderSearch.toLowerCase()) ||
                        o.email.toLowerCase().includes(collectionOrderSearch.toLowerCase()) ||
                        (o.garment_serial || '').includes(collectionOrderSearch))
                  )
                : [];

              return (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  <div className="space-y-2.5">
                    {visible.length === 0 ? (
                      <div className="card-glass p-8 rounded-2xl border border-dashed border-white/10 text-center text-xs text-[#777]">
                        No collections in this status.
                      </div>
                    ) : (
                      visible.map((ed) => {
                        const st = getCollectionStatus(ed);
                        const edBrand = brands.find((b) => b.id === ed.brand_id);
                        const count = orders.filter((o) => o.drop_id === ed.id).length;
                        const active = selectedEd?.id === ed.id;

                        return (
                          <button
                            key={ed.id}
                            type="button"
                            onClick={() => setSelectedCollectionId(ed.id)}
                            className={`w-full text-left card-glass p-4 rounded-2xl border transition-all flex items-center justify-between gap-3 ${
                              active ? 'border-white/50 bg-white/[0.05]' : 'border-white/10 hover:border-white/25'
                            }`}
                          >
                            <div className="min-w-0">
                              <h3 className="font-semibold text-white text-sm truncate">{ed.name}</h3>
                              <p className="text-xs text-[#777] truncate">
                                {edBrand?.name || 'Brand'} · {count} order(s)
                              </p>
                            </div>
                            <span
                              className={`text-[0.65rem] capitalize px-2.5 py-0.5 rounded-full font-medium shrink-0 ${
                                st === 'open'
                                  ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                                  : st === 'fulfilled'
                                    ? 'bg-blue-500/15 text-blue-400 border border-blue-500/30'
                                    : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                              }`}
                            >
                              {st}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>

                  <div className="lg:col-span-2 card-glass p-5 sm:p-6 rounded-2xl border border-white/10 space-y-5 h-fit">
                    {selectedEd ? (
                      <>
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 pb-4 border-b border-white/10">
                          <div>
                            <span className="text-xs text-[#888]">
                              {selectedBrand?.name || 'Brand'} · ${selectedEd.price_usd} · Supply {selectedEd.max_supply}
                            </span>
                            <h3 className="text-xl font-bold text-white mt-0.5">{selectedEd.name}</h3>
                          </div>
                          {canExecuteEscrowActions && getCollectionStatus(selectedEd) !== 'open' && (
                            <button
                              type="button"
                              disabled={togglingFulfillId === selectedEd.id}
                              onClick={() => handleToggleCollectionFulfilled(selectedEd)}
                              className={`px-4 py-2 rounded-xl text-xs font-semibold border shrink-0 ${
                                getCollectionStatus(selectedEd) === 'fulfilled'
                                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                  : 'bg-blue-500/15 text-blue-300 border-blue-500/30'
                              }`}
                            >
                              {togglingFulfillId === selectedEd.id
                                ? 'Saving...'
                                : getCollectionStatus(selectedEd) === 'fulfilled'
                                  ? 'Revert to Closed'
                                  : 'Mark as Fulfilled'}
                            </button>
                          )}
                        </div>

                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <span className="text-xs font-semibold text-[#aaa]">
                            Orders ({selectedOrders.length})
                          </span>
                          <input
                            type="text"
                            placeholder="Search orders..."
                            value={collectionOrderSearch}
                            onChange={(e) => setCollectionOrderSearch(e.target.value)}
                            className="bg-[#0D0D0D] border border-white/10 rounded-xl px-3.5 py-2 text-xs text-white w-full sm:w-56 focus:outline-none focus:border-white/30"
                          />
                        </div>

                        {selectedOrders.length === 0 ? (
                          <div className="p-8 rounded-2xl bg-white/[0.02] border border-dashed border-white/10 text-center text-xs text-[#777]">
                            No orders for this collection yet.
                          </div>
                        ) : (
                          <>
                            {/* Mobile Cards */}
                            <div className="space-y-2.5 md:hidden">
                              {selectedOrders.map((o) => (
                                <div key={o.id} className="p-3.5 rounded-xl bg-white/[0.02] border border-white/10 space-y-1.5 text-xs">
                                  <div className="flex items-center justify-between">
                                    <span className="font-mono text-white">{shortAddr(o.id)}</span>
                                    <span className="capitalize text-emerald-400 font-medium">{o.status}</span>
                                  </div>
                                  <div className="flex items-center justify-between text-[#aaa]">
                                    <span>{o.email}</span>
                                    <span>${Number(o.amount_usd || 0).toFixed(2)}</span>
                                  </div>
                                  <div className="text-[#777]">
                                    Size {o.size || 'M'} {o.garment_serial ? `· #${o.garment_serial}` : ''}
                                  </div>
                                </div>
                              ))}
                            </div>

                            {/* Desktop Table */}
                            <div className="hidden md:block overflow-x-auto">
                              <table className="w-full text-left text-xs">
                                <thead className="text-[#777] border-b border-white/10">
                                  <tr>
                                    <th className="py-2.5 pr-3 font-medium">Order</th>
                                    <th className="py-2.5 pr-3 font-medium">Customer</th>
                                    <th className="py-2.5 pr-3 font-medium">Size / Serial</th>
                                    <th className="py-2.5 pr-3 font-medium">Amount</th>
                                    <th className="py-2.5 font-medium">Status</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-white/5">
                                  {selectedOrders.map((o) => (
                                    <tr key={o.id}>
                                      <td className="py-2.5 pr-3 font-mono text-white">{shortAddr(o.id)}</td>
                                      <td className="py-2.5 pr-3 text-[#aaa]">{o.email}</td>
                                      <td className="py-2.5 pr-3 text-[#aaa]">
                                        {o.size || 'M'} {o.garment_serial ? `(#${o.garment_serial})` : ''}
                                      </td>
                                      <td className="py-2.5 pr-3 text-white">${Number(o.amount_usd || 0).toFixed(2)}</td>
                                      <td className="py-2.5 capitalize text-emerald-400 font-medium">{o.status}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </>
                        )}
                      </>
                    ) : (
                      <div className="py-12 text-center text-xs text-[#777]">
                        Select a collection to inspect its details and orders.
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        {/* ── TAB 4: DISPUTE TANK ───────────────────────────────────────── */}
        {activeTab === 'disputes' && (
          <div className="space-y-6 animate-fade-in">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold">Dispute Tank</h2>
                <p className="text-xs text-[#888]">Select a collection to view and resolve its disputes.</p>
              </div>
              <div className="flex gap-2">
                {(
                  [
                    { id: 'all', label: 'All' },
                    { id: 'open', label: `Open (${unresolvedDisputes})` },
                    { id: 'resolved', label: 'Resolved' },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setDisputeFilter(f.id)}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-semibold ${
                      disputeFilter === f.id
                        ? 'bg-white text-black'
                        : 'bg-white/[0.04] text-[#aaa] hover:text-white border border-white/10'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Grouped by Collection */}
            <div className="card-glass rounded-2xl border border-white/10 overflow-hidden">
              <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between bg-white/[0.02]">
                <span className="text-xs font-semibold text-white">Collections</span>
                {selectedDisputeCollectionId && (
                  <button
                    type="button"
                    onClick={() => setSelectedDisputeCollectionId(null)}
                    className="text-xs text-[#aaa] hover:text-white underline"
                  >
                    Show All
                  </button>
                )}
              </div>

              <div className="divide-y divide-white/5">
                {isInitialLoading ? (
                  <div className="p-4 space-y-3 animate-pulse">
                    {[0, 1, 2].map((idx) => (
                      <div key={idx} className="h-10 rounded-xl bg-white/[0.05]" />
                    ))}
                  </div>
                ) : editions.length === 0 ? (
                  <div className="p-8 text-center text-xs text-[#777]">No collections available.</div>
                ) : (
                  editions.map((ed) => {
                    const edDisputes = disputes.filter((d) => d.drop_id === ed.id);
                    const open = edDisputes.filter((d) => d.status === 'active' || d.status === 'investigating').length;
                    const actionNeeded = edDisputes.some((d) => d.status === 'active');
                    const underReview = edDisputes.some((d) => d.status === 'investigating');
                    const badge = actionNeeded
                      ? { icon: '🔴', label: 'Action required', cls: 'text-red-400 bg-red-500/15 border-red-500/30' }
                      : underReview
                        ? { icon: '🟠', label: 'Under review', cls: 'text-amber-300 bg-amber-500/15 border-amber-500/30' }
                        : { icon: '🟢', label: 'No disputes', cls: 'text-emerald-400 bg-emerald-500/15 border-emerald-500/30' };
                    const isSelected = selectedDisputeCollectionId === ed.id;

                    return (
                      <button
                        key={ed.id}
                        type="button"
                        onClick={() => setSelectedDisputeCollectionId(isSelected ? null : ed.id)}
                        className={`w-full px-4 py-3.5 text-left flex flex-wrap items-center justify-between gap-3 transition-colors ${
                          isSelected ? 'bg-white/[0.06]' : 'hover:bg-white/[0.02]'
                        }`}
                      >
                        <div className="min-w-0">
                          <span className="font-semibold text-sm text-white block truncate">{ed.name}</span>
                          <span className="text-xs text-[#777]">{open} open dispute(s)</span>
                        </div>
                        <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium border ${badge.cls}`}>
                          <span>{badge.icon}</span>
                          <span>{badge.label}</span>
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Individual Disputes */}
            {(() => {
              const filtered = disputes.filter((d) => {
                if (selectedDisputeCollectionId && d.drop_id !== selectedDisputeCollectionId) return false;
                if (disputeFilter === 'open') return d.status === 'active' || d.status === 'investigating';
                if (disputeFilter === 'resolved') return d.status === 'resolved' || d.status === 'refunded' || d.status === 'dismissed';
                return true;
              });

              if (isInitialLoading) {
                return (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {[0, 1, 2].map((idx) => (
                      <div key={idx} className="card-glass p-5 rounded-2xl border border-white/10 space-y-3 animate-pulse">
                        <div className="h-5 w-40 rounded bg-white/10" />
                        <div className="h-3 w-24 rounded bg-white/[0.06]" />
                        <div className="h-3 w-32 rounded bg-white/[0.06]" />
                      </div>
                    ))}
                  </div>
                );
              }

              if (filtered.length === 0) {
                return (
                  <div className="card-glass p-10 rounded-2xl border border-dashed border-white/10 text-center text-sm text-[#888]">
                    {selectedDisputeCollectionId ? '🟢 No disputes for this collection.' : '🟢 No disputes in this view.'}
                  </div>
                );
              }

              return (
                <div className="space-y-4">
                  {filtered.map((d) => {
                    const busy = isProcessingDispute === d.id;
                    return (
                      <div key={d.id} className="card-glass p-5 rounded-2xl border border-white/10 space-y-4">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-white/10">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold text-white">Order {shortAddr(d.order_id)}</span>
                              <span className="text-[0.65rem] capitalize px-2 py-0.5 rounded-full bg-white/10 text-white/80">
                                {d.status.replace('_', ' ')}
                              </span>
                              {d.is_frozen && (
                                <span className="text-[0.65rem] px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                                  ❄️ Payout Frozen
                                </span>
                              )}
                            </div>
                            <span className="text-xs text-[#888] block mt-0.5">Customer: {d.user_email}</span>
                          </div>
                          <span className="text-xs text-[#666]">{new Date(d.created_at).toLocaleDateString()}</span>
                        </div>

                        <p className="text-xs sm:text-sm text-white/90 bg-white/[0.02] border border-white/5 p-3.5 rounded-xl leading-relaxed">
                          &ldquo;{d.reason}&rdquo;
                        </p>

                        <div className="flex flex-wrap gap-2 pt-1">
                          {!canExecuteEscrowActions ? (
                            <span className="text-xs text-amber-300/80">
                              View only — Full Admin wallet required to take action.
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleDisputeAction(d, d.is_frozen ? 'unfreeze' : 'freeze')}
                                className="px-3.5 py-2 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 text-xs font-semibold disabled:opacity-50"
                              >
                                {d.is_frozen ? 'Unfreeze Payout' : 'Freeze Payout'}
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleDisputeAction(d, 'refund')}
                                className="px-3.5 py-2 rounded-xl bg-red-500/15 hover:bg-red-500/25 text-red-300 border border-red-500/30 text-xs font-semibold disabled:opacity-50"
                              >
                                Refund Buyer
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleDisputeAction(d, 'pay_seller')}
                                className="px-3.5 py-2 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 text-xs font-semibold disabled:opacity-50"
                              >
                                Release to Brand
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleDisputeAction(d, 'resolve')}
                                className="px-3.5 py-2 rounded-xl bg-white text-black hover:bg-neutral-200 text-xs font-semibold disabled:opacity-50"
                              >
                                Resolve
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleDisputeAction(d, 'dismiss')}
                                className="px-3.5 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-[#aaa] hover:text-white border border-white/10 text-xs font-medium disabled:opacity-50"
                              >
                                Dismiss
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
          </div>
        )}

        {/* ── TAB 5: MONEY / PAYMENT OVERSIGHT ──────────────────────────── */}
        {activeTab === 'payments' && (
          <div className="space-y-6 animate-fade-in">
            <div>
              <h2 className="text-lg font-bold">Money / Payment Oversight</h2>
              <p className="text-xs text-[#888]">
                Compare 30% advance and 70% balance status per brand and collection, and freeze or unfreeze eligible 70% payouts.
              </p>
            </div>

            {isInitialLoading ? (
              <div className="space-y-3 animate-pulse">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="card-glass p-5 rounded-2xl border border-white/10 flex flex-col gap-3">
                    <div className="flex justify-between">
                      <div className="h-4 w-48 rounded bg-white/10" />
                      <div className="h-4 w-24 rounded bg-white/10" />
                    </div>
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      <div className="h-8 rounded bg-white/[0.06]" />
                      <div className="h-8 rounded bg-white/[0.06]" />
                      <div className="h-8 rounded bg-white/[0.06]" />
                      <div className="h-8 rounded bg-white/[0.06]" />
                    </div>
                  </div>
                ))}
              </div>
            ) : allBatches.length === 0 ? (
              <div className="card-glass p-10 rounded-2xl border border-dashed border-white/10 text-center text-sm text-[#888]">
                No drops available for payment oversight yet.
              </div>
            ) : (
              <>
                {/* Mobile Stacked Cards */}
                <div className="space-y-3 md:hidden">
                  {allBatches.map((b) => {
                    const ed = editions.find((e) => e.id === b.edition_id);
                    const brand = brands.find((br) => br.id === (b.brand_id || ed?.brand_id));
                    const escrow = escrowByBatchId[b.id];
                    const isLive = b.chain_status === 'initialized';
                    const isFrozen = Boolean(escrow?.frozen);
                    const isManual = Boolean(escrow?.manual_settlement);
                    const advPaid = Boolean(escrow?.advance_claimed);
                    const balPaid = Boolean(escrow?.balance_claimed);
                    const busy = togglingFreezeBatchId === b.id;
                    const availableBig = escrow
                      ? BigInt(escrow.total_deposited || '0') +
                        BigInt(escrow.total_topups || '0') -
                        BigInt(escrow.total_cancelled || '0') -
                        BigInt(escrow.total_admin_refunded || '0') -
                        BigInt(escrow.total_seller_paid || '0') -
                        BigInt(escrow.total_redirected || '0')
                      : BigInt(0);

                    return (
                      <div key={b.id} className="card-glass p-4 rounded-2xl border border-white/10 space-y-3 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="font-semibold text-white text-sm">{ed?.name || b.edition_id}</div>
                            <div className="text-[#888]">{brand?.name || 'Brand'} · {b.name}</div>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 justify-end">
                            <button
                              type="button"
                              onClick={() => openAdminVaultInspector(b.id, escrow?.vault_address || b.chain_vault_address)}
                              title="Inspect full vault ledger, wallet & on-chain claims"
                              aria-label="Inspect vault ledger and claims"
                              className="w-6 h-6 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/15 hover:border-white/40 text-[0.65rem] font-mono font-bold text-white/80 hover:text-white flex items-center justify-center transition-colors shrink-0"
                            >
                              i
                            </button>
                            {isManual && (
                              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[0.65rem] font-semibold">
                                ⚖ Manual
                              </span>
                            )}
                            {isFrozen && (
                              <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 text-[0.65rem] font-semibold">
                                ❄️ Frozen
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="grid grid-cols-2 gap-2 pt-2 border-t border-white/5">
                          <div>
                            <span className="text-[#777] block">30% Advance</span>
                            <span className={advPaid ? 'text-emerald-400 font-medium' : 'text-amber-300'}>
                              {advPaid ? '✅ Paid' : '⏳ Pending'}
                            </span>
                          </div>
                          <div>
                            <span className="text-[#777] block">70% Balance</span>
                            <span className={balPaid ? 'text-emerald-400 font-medium' : 'text-amber-300'}>
                              {balPaid ? '✅ Released' : isManual ? '⚖ Manual Release' : '⏳ Pending'}
                            </span>
                          </div>
                        </div>
                        {isLive && !balPaid && canExecuteEscrowActions && (
                          <div className="flex flex-col gap-2">
                            {isManual && availableBig > BigInt(0) && (
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleManualSellerPayout(b.id, availableBig.toString())}
                                className="w-full py-2 rounded-xl text-xs font-semibold border bg-amber-500/20 text-amber-200 border-amber-500/40 hover:bg-amber-500/30 disabled:opacity-50"
                              >
                                {busy ? 'Processing...' : `Release ${(Number(availableBig) / 1e9).toFixed(4)} SOL to Brand`}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleEscrowFreezeToggle(b.id, !isFrozen)}
                              className={`w-full py-2 rounded-xl text-xs font-semibold border ${
                                isFrozen
                                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                                  : 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30'
                              }`}
                            >
                              {busy ? 'Processing...' : isFrozen ? 'Unfreeze 70% Payout' : 'Freeze 70% Payout'}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Desktop Table */}
                <div className="hidden md:block card-glass rounded-2xl border border-white/10 overflow-hidden">
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-white/[0.03] text-[#888] border-b border-white/10">
                        <tr>
                          <th className="p-4 font-semibold">Brand</th>
                          <th className="p-4 font-semibold">Active Collection</th>
                          <th className="p-4 font-semibold">30% Status</th>
                          <th className="p-4 font-semibold">70% Status</th>
                          <th className="p-4 font-semibold text-right">Action</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5">
                        {allBatches.map((b) => {
                          const ed = editions.find((e) => e.id === b.edition_id);
                          const brand = brands.find((br) => br.id === (b.brand_id || ed?.brand_id));
                          const escrow = escrowByBatchId[b.id];
                          const isLive = b.chain_status === 'initialized';
                          const isFrozen = Boolean(escrow?.frozen);
                          const isManual = Boolean(escrow?.manual_settlement);
                          const advPaid = Boolean(escrow?.advance_claimed);
                          const balPaid = Boolean(escrow?.balance_claimed);
                          const busy = togglingFreezeBatchId === b.id;
                          const availableBig = escrow
                            ? BigInt(escrow.total_deposited || '0') +
                              BigInt(escrow.total_topups || '0') -
                              BigInt(escrow.total_cancelled || '0') -
                              BigInt(escrow.total_admin_refunded || '0') -
                              BigInt(escrow.total_seller_paid || '0') -
                              BigInt(escrow.total_redirected || '0')
                            : BigInt(0);

                          return (
                            <tr key={b.id} className="hover:bg-white/[0.02]">
                              <td className="p-4 font-semibold text-white">{brand?.name || 'Brand'}</td>
                              <td className="p-4">
                                <div className="flex items-center gap-2">
                                  <div>
                                    <div className="text-white font-medium">{ed?.name || b.edition_id}</div>
                                    <div className="text-[0.7rem] text-[#777]">{b.name}</div>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => openAdminVaultInspector(b.id, escrow?.vault_address || b.chain_vault_address)}
                                    title="Inspect full vault ledger, wallet & on-chain claims"
                                    aria-label="Inspect vault ledger and claims"
                                    className="w-5 h-5 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/15 hover:border-white/40 text-[0.65rem] font-mono font-bold text-white/80 hover:text-white flex items-center justify-center transition-colors shrink-0"
                                  >
                                    i
                                  </button>
                                </div>
                              </td>
                              <td className="p-4">
                                {advPaid ? (
                                  <span className="text-emerald-400 font-medium">✅ Confirmed</span>
                                ) : (
                                  <span className="text-amber-300">⏳ Pending</span>
                                )}
                              </td>
                              <td className="p-4">
                                <div className="flex flex-wrap items-center gap-2">
                                  {balPaid ? (
                                    <span className="text-emerald-400 font-medium">✅ Released</span>
                                  ) : isManual ? (
                                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30 text-[0.65rem] font-semibold">
                                      ⚖ Manual Settlement
                                    </span>
                                  ) : (
                                    <span className="text-amber-300">⏳ Pending</span>
                                  )}
                                  {isFrozen && (
                                    <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 text-[0.65rem] font-semibold">
                                      ❄️ Frozen
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td className="p-4 text-right">
                                {!isLive ? (
                                  <span className="text-[#666]">Draft</span>
                                ) : balPaid || (isManual && availableBig <= BigInt(0)) ? (
                                  <span className="text-[#666]">Settled</span>
                                ) : !canExecuteEscrowActions ? (
                                  <span className="text-amber-300/80">View only</span>
                                ) : (
                                  <div className="inline-flex flex-wrap items-center justify-end gap-2">
                                    {isManual && availableBig > BigInt(0) && (
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => handleManualSellerPayout(b.id, availableBig.toString())}
                                        className="px-3.5 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-500/40 font-semibold disabled:opacity-50"
                                      >
                                        {busy ? 'Signing...' : `Release ${(Number(availableBig) / 1e9).toFixed(4)} SOL`}
                                      </button>
                                    )}
                                    {isFrozen ? (
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => handleEscrowFreezeToggle(b.id, false)}
                                        className="px-3.5 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 font-semibold disabled:opacity-50"
                                      >
                                        {busy ? 'Signing...' : 'Unfreeze'}
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() => handleEscrowFreezeToggle(b.id, true)}
                                        className="px-3.5 py-1.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 font-semibold disabled:opacity-50"
                                      >
                                        {busy ? 'Signing...' : 'Freeze'}
                                      </button>
                                    )}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </main>

      {/* Platform Escrow Pools Breakdown Modal (from Overview Total Held ⓘ button) */}
      {showPoolInfo && (() => {
        const activeOrdersList = orders.filter((o) => o.status !== 'cancelled');
        const cancelledOrdersList = orders.filter((o) => o.status === 'cancelled');
        const escrowList = Object.values(escrowByBatchId);
        const totalDepositedSol = escrowList.reduce((s, e) => s + Number(e.total_deposited || 0), 0) / 1e9;
        const totalCancelledSol = escrowList.reduce((s, e) => s + Number(e.total_cancelled || 0) + Number(e.total_admin_refunded || 0), 0) / 1e9;
        const totalSellerPaidSol = escrowList.reduce((s, e) => s + Number(e.total_seller_paid || 0), 0) / 1e9;
        const netOnChainSol = Math.max(0, totalDepositedSol - totalCancelledSol);
        const manualCount = escrowList.filter((e) => e.manual_settlement).length;
        const settledCount = escrowList.filter((e) => e.balance_claimed).length;

        return (
          <div
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
            onClick={() => setShowPoolInfo(false)}
          >
            <div
              className="bg-[#0B0B0D] border border-white/15 rounded-2xl sm:rounded-3xl max-w-lg w-full max-h-[85vh] overflow-y-auto p-5 sm:p-6 flex flex-col gap-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
                <div>
                  <span className="text-[0.6rem] font-mono uppercase tracking-[0.2em] text-emerald-400 block">
                    Platform Escrow Breakdown
                  </span>
                  <h3 className="text-base sm:text-lg font-bold text-white mt-0.5">All Vaults &amp; Payout Pools</h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowPoolInfo(false)}
                  className="w-8 h-8 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/10 text-sm text-[#aaa] hover:text-white flex items-center justify-center shrink-0"
                  aria-label="Close escrow breakdown"
                >
                  ✕
                </button>
              </div>

              <div className="rounded-xl bg-black/40 border border-white/10 p-3.5 space-y-2 text-xs font-mono">
                <div className="flex justify-between">
                  <span className="text-[#888]">Active Orders / Cancelled</span>
                  <span className="text-white">{activeOrdersList.length} active · {cancelledOrdersList.length} cancelled</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#888]">On-Chain Gross Deposited</span>
                  <span className="text-white">{totalDepositedSol.toFixed(4)} SOL</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#888]">On-Chain Cancelled + Refunded</span>
                  <span className="text-red-300">-{totalCancelledSol.toFixed(4)} SOL</span>
                </div>
                <div className="flex justify-between pt-1.5 border-t border-white/10 font-bold">
                  <span className="text-white">Net On-Chain Volume</span>
                  <span className="text-white">{netOnChainSol.toFixed(4)} SOL (≈ ${(netOnChainSol * liveSolPrice).toFixed(2)})</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#888]">Claimed by Creators So Far</span>
                  <span className="text-emerald-300 font-bold">{totalSellerPaidSol.toFixed(4)} SOL</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#888]">Remaining Across Vaults</span>
                  <span className="text-amber-300 font-bold">{Math.max(0, netOnChainSol - totalSellerPaidSol).toFixed(4)} SOL</span>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2.5 text-center text-xs font-mono">
                <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3">
                  <span className="text-lg font-bold text-cyan-300 block">{frozenCount}</span>
                  <span className="text-[0.6rem] text-[#888]">Frozen</span>
                </div>
                <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3">
                  <span className="text-lg font-bold text-amber-300 block">{manualCount}</span>
                  <span className="text-[0.6rem] text-[#888]">Manual Settle</span>
                </div>
                <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3">
                  <span className="text-lg font-bold text-emerald-300 block">{settledCount}</span>
                  <span className="text-[0.6rem] text-[#888]">Fully Settled</span>
                </div>
              </div>

              <p className="text-[0.68rem] text-[#888] leading-relaxed">
                Open the <strong>Payments</strong> tab and click any batch&apos;s <strong>i</strong> button to inspect individual creator wallets, claim schedules, and live Solana transactions.
              </p>
            </div>
          </div>
        );
      })()}

      {/* Admin Vault & Claim Inspector Modal (from Payments tab ⓘ buttons) */}
      {inspectVaultBatchId && (() => {
        const b = allBatches.find((x) => x.id === inspectVaultBatchId);
        if (!b) return null;
        const ed = editions.find((e) => e.id === b.edition_id);
        const brand = brands.find((br) => br.id === (b.brand_id || ed?.brand_id));
        const escrow = escrowByBatchId[b.id];
        const isSuspended = brand ? suspendedBrandIds.includes(brand.id) : false;

        const depositedSol = Number(escrow?.total_deposited || 0) / 1e9;
        const topupsSol = Number(escrow?.total_topups || 0) / 1e9;
        const cancelledSol = Number(escrow?.total_cancelled || 0) / 1e9;
        const adminRefundedSol = Number(escrow?.total_admin_refunded || 0) / 1e9;
        const sellerPaidSol = Number(escrow?.total_seller_paid || 0) / 1e9;
        const redirectedSol = Number(escrow?.total_redirected || 0) / 1e9;
        const availableSol = Math.max(
          0,
          depositedSol + topupsSol - cancelledSol - adminRefundedSol - sellerPaidSol - redirectedSol
        );

        const walletDest = escrow?.seller_payment_wallet || b.chain_terms?.payment_wallet || brand?.payment_wallet_address || '';
        const vaultAddr = escrow?.vault_address || b.chain_vault_address || '';
        const batchAddr = escrow?.batch_address || b.chain_batch_address || '';
        const openDisputesForEd = disputes.filter(
          (d) => d.drop_id === b.edition_id && (d.status === 'active' || d.status === 'investigating')
        ).length;
        const txs = vaultTxHistory[b.id] || [];
        const isLoadingTxs = loadingVaultTxBatchId === b.id;

        const fmtDt = (val?: string | null) =>
          val && !isNaN(new Date(val).getTime())
            ? new Date(val).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
            : '—';

        return (
          <div
            className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
            onClick={() => setInspectVaultBatchId(null)}
          >
            <div
              className="bg-[#0B0B0D] border border-white/15 rounded-2xl sm:rounded-3xl max-w-2xl w-full max-h-[85vh] overflow-y-auto p-5 sm:p-6 flex flex-col gap-4 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[0.6rem] font-mono uppercase tracking-[0.2em] text-emerald-400">
                      Admin Vault &amp; Claim Inspector
                    </span>
                    {isSuspended && (
                      <span className="text-[0.6rem] font-mono px-2 py-0.5 rounded-full bg-red-500/20 text-red-300 border border-red-500/30">
                        Brand Suspended
                      </span>
                    )}
                  </div>
                  <h3 className="text-base sm:text-lg font-bold text-white mt-0.5">{ed?.name || b.edition_id}</h3>
                  <span className="text-[0.68rem] font-mono text-[#888]">
                    {brand?.name || 'Brand'} · {b.name} · Seq #{escrow?.admin_sequence || '0'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setInspectVaultBatchId(null)}
                  className="w-8 h-8 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/10 text-sm text-[#aaa] hover:text-white flex items-center justify-center shrink-0"
                  aria-label="Close vault inspector"
                >
                  ✕
                </button>
              </div>

              {/* Creator Payout Destination Wallet */}
              <div className="rounded-xl bg-emerald-500/[0.05] border border-emerald-500/25 p-3.5 text-xs font-mono space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[0.6rem] uppercase tracking-wider text-emerald-300">Creator Payout Wallet</span>
                  {walletDest && (
                    <a
                      href={solanaExplorerAccountUrl(walletDest)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-emerald-400 hover:text-emerald-300 underline"
                    >
                      Explorer ↗
                    </a>
                  )}
                </div>
                {walletDest ? (
                  <button
                    type="button"
                    onClick={() => copyText(walletDest, 'Creator Payout Wallet')}
                    className="text-white break-all text-left hover:text-emerald-300"
                  >
                    {walletDest} ⧉
                  </button>
                ) : (
                  <span className="text-[#888]">Not initialized</span>
                )}
              </div>

              {/* Complete On-Chain Vault Accounting */}
              <div className="rounded-xl bg-black/40 border border-white/10 p-3.5 space-y-2 text-xs font-mono">
                <span className="text-[0.6rem] uppercase tracking-wider text-[#888] block mb-1">On-Chain Vault Ledger</span>
                <div className="flex justify-between">
                  <span className="text-[#888]">Total Deposited</span>
                  <span className="text-white">{depositedSol.toFixed(4)} SOL</span>
                </div>
                {topupsSol > 0 && (
                  <div className="flex justify-between">
                    <span className="text-[#888]">Admin Top-Ups</span>
                    <span className="text-blue-300">+{topupsSol.toFixed(4)} SOL</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="text-[#888]">Buyer Cancellations</span>
                  <span className="text-red-300">-{cancelledSol.toFixed(4)} SOL</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#888]">Admin Dispute Refunds</span>
                  <span className="text-red-300">-{adminRefundedSol.toFixed(4)} SOL</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#888]">Paid to Creator Wallet</span>
                  <span className="text-emerald-300 font-bold">-{sellerPaidSol.toFixed(4)} SOL</span>
                </div>
                {redirectedSol > 0 && (
                  <div className="flex justify-between">
                    <span className="text-[#888]">Admin Redirected</span>
                    <span className="text-amber-300">-{redirectedSol.toFixed(4)} SOL</span>
                  </div>
                )}
                <div className="flex justify-between pt-1.5 border-t border-white/10 font-bold">
                  <span className="text-amber-300">Available Vault Balance</span>
                  <span className="text-amber-300">
                    {availableSol.toFixed(4)} SOL <span className="text-[#888] font-normal">(≈ ${(availableSol * liveSolPrice).toFixed(2)})</span>
                  </span>
                </div>
              </div>

              {/* Claim & Control Flags */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs font-mono">
                <div className="rounded-xl bg-white/[0.02] border border-white/10 p-3 space-y-1">
                  <span className="text-[0.58rem] uppercase text-[#777] block">30% Advance</span>
                  <span className={`font-bold block ${escrow?.advance_claimed ? 'text-emerald-400' : 'text-amber-300'}`}>
                    {escrow?.advance_claimed ? '✓ Claimed by Creator' : '⏳ Not Yet Claimed'}
                  </span>
                  <span className="text-[0.62rem] text-[#888] block">
                    Eligible: {fmtDt(escrow?.advance_eligible_at || b.advance_eligible_at)}
                  </span>
                </div>
                <div className="rounded-xl bg-white/[0.02] border border-white/10 p-3 space-y-1">
                  <span className="text-[0.58rem] uppercase text-[#777] block">70% Final Balance</span>
                  <span className={`font-bold block ${escrow?.balance_claimed ? 'text-emerald-400' : 'text-amber-300'}`}>
                    {escrow?.balance_claimed ? '✓ Released to Creator' : escrow?.manual_settlement ? '⚖ Manual Settlement' : '⏳ Not Yet Claimed'}
                  </span>
                  <span className="text-[0.62rem] text-[#888] block">
                    Eligible: {fmtDt(escrow?.balance_eligible_at || b.balance_eligible_at)}
                  </span>
                </div>
                <div className="rounded-xl bg-white/[0.02] border border-white/10 p-3 space-y-1">
                  <span className="text-[0.58rem] uppercase text-[#777] block">Vault Freeze Status</span>
                  <span className={`font-bold block ${escrow?.frozen ? 'text-cyan-300' : 'text-emerald-400'}`}>
                    {escrow?.frozen ? '❄️ Frozen (Payouts Blocked)' : 'Active (Unfrozen)'}
                  </span>
                </div>
                <div className="rounded-xl bg-white/[0.02] border border-white/10 p-3 space-y-1">
                  <span className="text-[0.58rem] uppercase text-[#777] block">Open Disputes</span>
                  <span className={`font-bold block ${openDisputesForEd > 0 ? 'text-red-400' : 'text-emerald-400'}`}>
                    {openDisputesForEd > 0 ? `🔴 ${openDisputesForEd} Open Dispute(s)` : '🟢 0 Open Disputes'}
                  </span>
                </div>
              </div>

              {/* On-Chain Addresses & Live Vault Transactions */}
              <div className="rounded-xl bg-black/40 border border-white/10 p-3.5 space-y-2 text-xs font-mono">
                <div className="flex items-center justify-between">
                  <span className="text-[0.6rem] uppercase tracking-wider text-[#888]">Live Vault Transactions (Devnet)</span>
                  <div className="flex items-center gap-3">
                    {batchAddr && (
                      <a href={solanaExplorerAccountUrl(batchAddr)} target="_blank" rel="noopener noreferrer" className="text-[0.62rem] text-[#aaa] hover:text-white underline">
                        Batch PDA ↗
                      </a>
                    )}
                    {vaultAddr && (
                      <a href={solanaExplorerAccountUrl(vaultAddr)} target="_blank" rel="noopener noreferrer" className="text-[0.62rem] text-emerald-400 hover:text-emerald-300 underline">
                        Vault PDA ↗
                      </a>
                    )}
                  </div>
                </div>
                {isLoadingTxs ? (
                  <div className="space-y-2 py-2 animate-pulse">
                    <div className="h-6 rounded bg-white/[0.06]" />
                    <div className="h-6 rounded bg-white/[0.06]" />
                  </div>
                ) : txs.length === 0 ? (
                  <p className="text-[0.68rem] text-[#666] py-1">No recent Solana transactions found for this vault.</p>
                ) : (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                    {txs.map((tx) => (
                      <div key={tx.signature} className="flex items-center justify-between gap-2 py-1.5 px-2.5 rounded-lg bg-white/[0.02] border border-white/5">
                        <div className="min-w-0">
                          <span className={`text-[0.65rem] font-semibold ${tx.err ? 'text-red-400' : 'text-white/90'}`}>
                            {shortAddr(tx.signature)}
                          </span>
                          <span className="text-[0.6rem] text-[#777] block">
                            {tx.blockTime ? new Date(tx.blockTime * 1000).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'Confirmed'}
                            {tx.err ? ' · Failed' : ''}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 text-[0.62rem]">
                          <a href={solanaExplorerTxUrl(tx.signature)} target="_blank" rel="noopener noreferrer" className="text-emerald-400 hover:text-emerald-300 underline">
                            Explorer ↗
                          </a>
                          <a href={solscanTxUrl(tx.signature)} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:text-blue-300 underline">
                            Solscan ↗
                          </a>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
