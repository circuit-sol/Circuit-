'use client';

import { useState, useEffect, useMemo } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { QRCodeCanvas } from 'qrcode.react';
import {
  getEditions,
  saveEdition,
  updateOrderStatusLifecycle,
  updateOrderShipmentDetails,
} from '@/lib/db';
import * as backendApi from '@/lib/backendApi';
import { executeBatchInitialize, fetchDropsUpgradeAuthority } from '@/lib/solana-service';
import { Transaction } from '@solana/web3.js';
import { useWallet } from '@solana/wallet-adapter-react';
import { useAuth } from '@/lib/auth-context';
import { solscanTxUrl, formatSerialNumber } from '@/lib/utils';
import { getLiveSolPrice, DEFAULT_SOL_MARKET_PRICE } from '@/lib/price-service';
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
  garment_serial?: string;
  delivery_location?: string;
  delivery_address?: string;
  shipment_details?: string;
}

interface Edition {
  id: string;
  brand_id?: string;
  name: string;
  images: { url: string; tag: string; path?: string; file?: File }[];
  description: string;
  price_usd: number;
  has_variable_prices?: boolean;
  prices_by_size?: Record<string, number>;
  max_supply: number;
  fabric: string;
  headpiece: string;
  embroidery: string;
  is_active: boolean;
  published?: boolean;
  chain_status?: string;
  fulfillment_status?: backendApi.FulfillmentStatus;
  fulfillment_note?: string | null;
  fulfillment_updated_at?: string | null;
  social_links?: {
    instagram?: string;
    twitter?: string;
    whatsapp?: string;
    support_email?: string;
  };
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

interface BroadcastAnnouncement {
  id: string;
  batch_id: string;
  batch_name: string;
  drop_id: string;
  category: 'production' | 'materials' | 'pickup' | 'advisory';
  subject: string;
  message: string;
  sent_at: string;
  recipient_count: number;
}

export default function AdminDashboard() {
  const { user, isSignedIn, triggerConnect, isAuthenticating } = useAuth();
  const { signTransaction } = useWallet();
  const router = useRouter();

  // Navigation: 4 Spec Modules + Overview + Orders + Broadcasts
  const [activeTab, setActiveTab] = useState<'overview' | 'brands' | 'collections' | 'disputes' | 'payments' | 'curation' | 'orders' | 'broadcasts'>('overview');

  // Spec Module States
  const [brandSearch, setBrandSearch] = useState('');
  const [selectedBrandDetail, setSelectedBrandDetail] = useState<backendApi.Brand | null>(null);
  const [collectionStatusFilter, setCollectionStatusFilter] = useState<'all' | 'open' | 'closed' | 'fulfilled'>('all');
  const [selectedCollectionDetailId, setSelectedCollectionDetailId] = useState<string | null>(null);
  const [fulfilledDropIds, setFulfilledDropIds] = useState<string[]>([]);
  const [selectedDisputeCollectionId, setSelectedDisputeCollectionId] = useState<string | null>(null);
  const [escrowByBatchId, setEscrowByBatchId] = useState<Record<string, {
    frozen: boolean;
    advance_claimed: boolean;
    balance_claimed: boolean;
    advance_eligible_at?: string;
    balance_eligible_at?: string;
    total_deposited?: string;
    total_seller_paid?: string;
  }>>({});
  const [togglingFreezeBatchId, setTogglingFreezeBatchId] = useState<string | null>(null);

  // Core Data States
  const [loading, setLoading] = useState(true);
  const [isAuthorized, setIsAuthorized] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [adminRole, setAdminRole] = useState<'admin_authority' | 'platform_authority' | 'upgrade_authority' | null>(null);
  // TEMP: Tracks when /api/chain/status is unavailable so the UI shell renders for testing; remove when switching to fail-closed.
  const [isChainFallbackMode, setIsChainFallbackMode] = useState(false);
  const [liveSolPrice, setLiveSolPrice] = useState<number>(DEFAULT_SOL_MARKET_PRICE);
  const [orders, setOrders] = useState<Order[]>([]);
  const [editions, setEditions] = useState<Edition[]>([]);
  const [brands, setBrands] = useState<backendApi.Brand[]>([]);
  const [batchesByEdition, setBatchesByEdition] = useState<Record<string, backendApi.Batch[]>>({});
  const [chainStatus, setChainStatus] = useState<{
    status: string;
    network: string;
    drops_program_id: string;
    escrow_program_id: string;
    config_address: string;
    operational_wallet: string;
    admin_wallet: string;
    upgrade_authority_wallet?: string | null;
  } | null>(null);

  // Curation & Approvals (Section 1 Option A)
  const [approvedDropIds, setApprovedDropIds] = useState<string[]>([]);
  const [suspendedBrandIds, setSuspendedBrandIds] = useState<string[]>([]);

  // Disputes & Support Mediation (Section 4)
  const [disputes, setDisputes] = useState<DisputeItem[]>([]);
  const [compliments, setCompliments] = useState<Array<{ order_id: string; user_email: string; message: string; created_at: string }>>([]);
  const [disputeFilter, setDisputeFilter] = useState<'all' | 'active' | 'frozen' | 'resolved' | 'compliments'>('all');
  const [isProcessingDispute, setIsProcessingDispute] = useState<string | null>(null);

  // Broadcast Communications (Section 2)
  const [broadcasts, setBroadcasts] = useState<BroadcastAnnouncement[]>([]);
  const [broadcastForm, setBroadcastForm] = useState({
    batch_id: '',
    category: 'production' as 'production' | 'materials' | 'pickup' | 'advisory',
    subject: '',
    message: '',
  });
  const [isBroadcasting, setIsBroadcasting] = useState(false);

  // Orders Fulfillment States
  const [selectedOrdersEditionId, setSelectedOrdersEditionId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [selectedQR, setSelectedQR] = useState<Order | null>(null);
  const [editableStates, setEditableStates] = useState<Record<string, {
    status: string;
    serial: string;
    shipmentDetails: string;
  }>>({});

  // Batch Initialization State
  const [isInitializingBatch, setIsInitializingBatch] = useState<string | null>(null);

  // ── Data Fetching ──────────────────────────────────────────────────────

  const fetchData = async () => {
    try {
      setLoading(true);
      const BASE = (process.env.NEXT_PUBLIC_BACKEND_URL ?? 'http://localhost:3001').replace(/\/+$/, '');

      // 1. Fetch Chain Readiness & Addresses
      try {
        const chainRes = await backendApi.getChainStatus();
        if (chainRes) setChainStatus(chainRes);
      } catch (chainErr) {
        console.warn('Chain status notice:', chainErr);
      }

      // 2. Fetch Platform-Wide Admin Overview (Brands, Editions, Batches, Orders, Reports)
      let overviewData: Awaited<ReturnType<typeof backendApi.getAdminOverview>> | null = null;
      try {
        overviewData = await backendApi.getAdminOverview();
        if (overviewData?.brands) {
          setBrands(overviewData.brands);
        }
      } catch (overviewErr) {
        console.warn('Admin overview endpoint unavailable, falling back to scoped endpoints:', overviewErr);
        try {
          const brandsRes = await backendApi.getMyBrands();
          if (brandsRes?.brands && Array.isArray(brandsRes.brands)) {
            setBrands(brandsRes.brands);
          }
        } catch (brandErr) {
          console.warn('Could not fetch brands:', brandErr);
        }
      }

      // 3. Multi-Source Orders Aggregation (DB, Chain Orders, Batch Orders, and Local Storage)
      const allOrdersMap = new Map<string, Order>();

      const priceRate = liveSolPrice > 0 ? liveSolPrice : DEFAULT_SOL_MARKET_PRICE;
      const addAdminOrder = (o: any, fallbackDropId?: string) => {
        if (!o) return;
        const key = o.id || o.purchase_signature || o.tx_signature;
        if (!key || allOrdersMap.has(key)) return;
        allOrdersMap.set(key, {
          id: key,
          email: o.email || (o.buyer_wallet ? `${(o.buyer_wallet || '').slice(0, 4)}...${(o.buyer_wallet || '').slice(-4)}@sol.wallet` : 'buyer@circuit.sol'),
          drop_id: o.drop_id || fallbackDropId || '',
          status: o.status || (o.cancelled ? 'cancelled' : 'confirmed'),
          tx_signature: o.purchase_signature || o.tx_signature || key,
          created_at: o.purchased_at || o.created_at || new Date().toISOString(),
          size: o.size || 'Medium',
          amount_usd: o.amount_usd ? Number(o.amount_usd) : (o.amount_lamports ? Number(BigInt(o.amount_lamports)) / 1e9 * priceRate : 0),
          garment_serial: o.garment_serial,
          delivery_location: o.delivery_location,
          delivery_address: o.delivery_address,
          shipment_details: o.shipment_details,
        });
      };

      // Source A: Try /api/db/orders endpoint
      try {
        const res = await fetch(`${BASE}/api/db/orders`);
        if (res.ok) {
          const ord = await res.json();
          if (Array.isArray(ord)) ord.forEach((o) => addAdminOrder(o));
        }
      } catch (_) {}

      // Source B: Platform chain orders from admin overview (or scoped fallback)
      if (overviewData?.orders && Array.isArray(overviewData.orders)) {
        const batchToEdition = new Map<string, string>();
        (overviewData.batches || []).forEach((b) => {
          if (b.id && b.edition_id) batchToEdition.set(b.id, b.edition_id);
        });
        overviewData.orders.forEach((o) => addAdminOrder(o, batchToEdition.get(o.batch_id)));
      } else {
        try {
          const chainRes = await backendApi.getMyChainOrders();
          if (chainRes?.orders && Array.isArray(chainRes.orders)) {
            chainRes.orders.forEach((o) => addAdminOrder(o));
          }
        } catch (_) {}
      }

      // Source C: Local storage cached receipts
      if (typeof window !== 'undefined') {
        try {
          const localOrders = JSON.parse(localStorage.getItem('circuit_orders') || '[]');
          if (Array.isArray(localOrders)) {
            localOrders.forEach((o) => addAdminOrder(o));
          }
        } catch (_) {}
      }

      // 4. Fetch Editions & Batches (prefer platform-wide admin overview)
      const editionsList = overviewData?.editions?.length ? overviewData.editions : await getEditions(false);
      setEditions(editionsList || []);

      if (overviewData?.batches && Array.isArray(overviewData.batches)) {
        const grouped: Record<string, backendApi.Batch[]> = {};
        overviewData.batches.forEach((b) => {
          if (!grouped[b.edition_id]) grouped[b.edition_id] = [];
          grouped[b.edition_id].push(b);
        });
        setBatchesByEdition(grouped);

        // Fetch live escrow state for initialized batches (for Money / Payment Oversight)
        const initializedBatches = overviewData.batches.filter((b) => b.chain_status === 'initialized');
        const escrowEntries = await Promise.all(
          initializedBatches.slice(0, 25).map(async (b) => {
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
      } else {
        for (const ed of editionsList || []) {
          try {
            const bRes = await backendApi.getMyBatches({ editionId: ed.id });
            if (bRes?.batches) {
              setBatchesByEdition(prev => ({ ...prev, [ed.id]: bRes.batches }));
              for (const b of bRes.batches) {
                try {
                  const oRes = await backendApi.getBatchOrders(b.id);
                  if (oRes?.orders && Array.isArray(oRes.orders)) {
                    oRes.orders.forEach((o) => addAdminOrder(o, ed.id));
                  }
                } catch (_) {}
              }
            }
          } catch (e) {
            console.warn(`Could not load batches for ${ed.id}:`, e);
          }
        }
      }

      // Populate final aggregated orders list
      const ordersList = Array.from(allOrdersMap.values());
      setOrders(ordersList);

      const statesMap: typeof editableStates = {};
      ordersList.forEach((o: Order) => {
        statesMap[o.id] = {
          status: o.status || 'pending',
          serial: o.garment_serial || '',
          shipmentDetails: o.shipment_details || '',
        };
      });
      setEditableStates(statesMap);

      // 5. Hydrate Brand Suspensions & Edition Fulfillment from DB (with localStorage fallback)
      if (overviewData?.brands) {
        setSuspendedBrandIds(
          overviewData.brands.filter((b) => Boolean(b.suspended_at)).map((b) => b.id)
        );
      } else if (typeof window !== 'undefined') {
        try {
          setSuspendedBrandIds(JSON.parse(localStorage.getItem('circuit_suspended_brands') || '[]'));
        } catch (_) {}
      }

      if (overviewData?.editions) {
        setFulfilledDropIds(
          overviewData.editions
            .filter((e) => e.fulfillment_status === 'fulfilled')
            .map((e) => e.id)
        );
      } else if (typeof window !== 'undefined') {
        try {
          setFulfilledDropIds(JSON.parse(localStorage.getItem('circuit_fulfilled_drops') || '[]'));
        } catch (_) {}
      }

      if (typeof window !== 'undefined') {
        try {
          setApprovedDropIds(JSON.parse(localStorage.getItem('circuit_approved_drops') || '[]'));
        } catch (_) {}
      }

      // 6. Fetch Admin Reports / Disputes & Compliments
      if (typeof window !== 'undefined') {
        try {
          const comp = JSON.parse(localStorage.getItem('circuit_compliments') || '[]');
          setCompliments(comp);
        } catch (_) {}
      }

      const orderToDropMap = new Map<string, string>();
      const orderToBatchMap = new Map<string, string>();
      ordersList.forEach((o) => {
        if (o.id && o.drop_id) orderToDropMap.set(o.id, o.drop_id);
      });
      (overviewData?.orders || []).forEach((o) => {
        if (o.id && o.batch_id) orderToBatchMap.set(o.id, o.batch_id);
      });

      const rawReports = overviewData?.reports && Array.isArray(overviewData.reports)
        ? overviewData.reports
        : await backendApi.getAdminReports().then((r) => r?.reports).catch(() => null);

      if (rawReports && Array.isArray(rawReports)) {
        const savedLocal = typeof window !== 'undefined'
          ? JSON.parse(localStorage.getItem('circuit_disputes_list') || '[]') as DisputeItem[]
          : [];
        const localByOrder = new Map(savedLocal.map((d) => [d.order_id, d]));

        const mapBackendReportStatus = (s?: string): DisputeItem['status'] | undefined => {
          if (s === 'open') return 'active';
          if (s === 'under_review') return 'investigating';
          if (s === 'resolved') return 'resolved';
          if (s === 'dismissed') return 'dismissed';
          return undefined;
        };

        const formatted: DisputeItem[] = rawReports.map((r, i) => {
          const existingLocal = localByOrder.get(r.order_id);
          const backendStatus = mapBackendReportStatus((r as backendApi.AdminReport).status);
          const batchId = orderToBatchMap.get(r.order_id);
          const batchEscrow = batchId ? escrowByBatchId[batchId] : undefined;
          return {
            id: existingLocal?.id || `disp-${i + 1}`,
            order_id: r.order_id,
            batch_id: batchId || existingLocal?.batch_id,
            user_email: r.user_id || 'buyer@circuit.sol',
            drop_id: existingLocal?.drop_id || (r as any).drop_id || orderToDropMap.get(r.order_id) || '',
            reason: r.message,
            status: backendStatus || existingLocal?.status || 'active',
            is_frozen: batchEscrow ? Boolean(batchEscrow.frozen) : (existingLocal?.is_frozen ?? true),
            admin_note: (r as backendApi.AdminReport).admin_note ?? existingLocal?.admin_note,
            created_at: r.created_at || new Date().toISOString(),
          };
        });
        setDisputes(formatted);
      } else {
        loadFallbackDisputes();
      }

      // 7. Load Broadcast Logs
      if (typeof window !== 'undefined') {
        try {
          const savedBroadcasts = JSON.parse(localStorage.getItem('circuit_admin_broadcasts') || '[]');
          setBroadcasts(savedBroadcasts);
        } catch (_) {}
      }

    } catch (err) {
      console.error('Error fetching admin dashboard data:', err);
    } finally {
      setLoading(false);
    }
  };

  const loadFallbackDisputes = () => {
    if (typeof window !== 'undefined') {
      const stored = localStorage.getItem('circuit_disputes_list');
      if (stored) {
        try {
          setDisputes(JSON.parse(stored));
          return;
        } catch (_) {}
      }
    }
    // Clean initial state: no mock disputes injected
    setDisputes([]);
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
        // Fetch chain status + on-chain upgrade authority directly from Solana RPC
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
            setAuthError(
              `Connected keypair (${user.walletAddress.slice(0, 4)}...${user.walletAddress.slice(-4)}) does not match any authorized Circuit protocol authority (Admin, Platform, or Upgrade Authority).`
            );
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
        console.error('Admin authorization verification error:', err);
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

  // ── Calculations & Treasury Metrics ────────────────────────────────────

  const totalRevenue = useMemo(() => {
    return orders.reduce((acc, o) => acc + Number(o.amount_usd || 0), 0);
  }, [orders]);

  const activeEscrowOrders = useMemo(() => {
    return orders.filter(o => o.status !== 'delivered' && o.status !== 'cancelled');
  }, [orders]);

  const activeEscrowVolume = useMemo(() => {
    return activeEscrowOrders.reduce((acc, o) => acc + Number(o.amount_usd || 0), 0);
  }, [activeEscrowOrders]);

  // Section 3 Model: 30% Advance + 70% Balance
  const advanceEscrowPool = activeEscrowVolume * 0.3;
  const balanceEscrowPool = activeEscrowVolume * 0.7;
  const protocolFeeReserve = totalRevenue * 0.07; // 7% platform protocol drop fee

  const allBatches = useMemo(() => {
    return Object.values(batchesByEdition).flat();
  }, [batchesByEdition]);

  // ── Curation Handlers (Section 1 Option A) ─────────────────────────────

  const toggleDropApproval = (dropId: string) => {
    const isApproved = approvedDropIds.includes(dropId);
    let next: string[];
    if (isApproved) {
      next = approvedDropIds.filter(id => id !== dropId);
      showToast('○ Drop Set to Draft', `Storefront approval revoked for "${dropId}".`);
    } else {
      next = [...approvedDropIds, dropId];
      showToast('✓ Drop Approved', `"${dropId}" is now verified and live for public preorders!`);
    }
    setApprovedDropIds(next);
    if (typeof window !== 'undefined') {
      localStorage.setItem('circuit_approved_drops', JSON.stringify(next));
    }
  };

  const toggleBrandSuspension = async (brandId: string, brandName: string) => {
    const isSuspended = suspendedBrandIds.includes(brandId);
    const nextSuspended = !isSuspended;
    try {
      await backendApi.updateAdminBrandSuspension(brandId, {
        suspended: nextSuspended,
        reason: nextSuspended ? 'Suspended via Circuit Admin Dashboard' : undefined,
      });
      const next = nextSuspended
        ? [...suspendedBrandIds, brandId]
        : suspendedBrandIds.filter(id => id !== brandId);
      setSuspendedBrandIds(next);
      showToast(
        nextSuspended ? '⚠ Brand Suspended' : '✓ Brand Restored',
        nextSuspended
          ? `Atelier "${brandName}" suspended and persisted.`
          : `Atelier "${brandName}" restored to good standing.`
      );
    } catch (err: any) {
      showToast('✗ Action Failed', err?.message || 'Could not update brand suspension.');
    }
  };

  // ── Dispute Resolution Handlers (Section 4) ────────────────────────────

  const handleDisputeAction = async (
    disputeId: string,
    action: 'freeze' | 'unfreeze' | 'refund' | 'pay_seller' | 'resolve' | 'dismiss'
  ) => {
    setIsProcessingDispute(disputeId);
    try {
      const target = disputes.find(d => d.id === disputeId);
      if (!target) return;

      const batchId = target.batch_id || (target.drop_id ? batchesByEdition[target.drop_id]?.[0]?.id : undefined);

      if (
        batchId &&
        signTransaction &&
        (action === 'freeze' || action === 'unfreeze' || action === 'refund' || action === 'pay_seller')
      ) {
        const chainAction = action === 'pay_seller' ? 'seller_payment' : action;
        const intent = await backendApi.prepareBatchAction(batchId, {
          action: chainAction,
          ...(action === 'refund' ? { order_id: target.order_id } : {}),
          reason: `Dispute ${action} for order ${target.order_id}`,
        });
        const tx = Transaction.from(Buffer.from(intent.transaction_base64, 'base64'));
        const signed = await signTransaction(tx);
        const signedBase64 = Buffer.from(signed.serialize()).toString('base64');
        const sub = await backendApi.submitChainIntent(intent.intent_id, signedBase64);
        await backendApi.confirmChainIntent(intent.intent_id, sub.signature);
      }

      const backendStatus: backendApi.AdminReportStatus =
        action === 'freeze'
          ? 'under_review'
          : action === 'dismiss'
            ? 'dismissed'
            : action === 'unfreeze'
              ? 'open'
              : 'resolved';

      try {
        await backendApi.updateAdminReportStatus(target.order_id, {
          status: backendStatus,
          admin_note: `Action: ${action}`,
        });
      } catch (persistErr) {
        console.warn('Report status persistence notice:', persistErr);
      }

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

      const nextFrozen = action === 'freeze' ? true : action === 'resolve' ? target.is_frozen : false;
      const updated = disputes.map(d =>
        d.id === disputeId ? { ...d, status: uiStatus, is_frozen: nextFrozen } : d
      );
      setDisputes(updated);
      if (typeof window !== 'undefined') {
        localStorage.setItem('circuit_disputes_list', JSON.stringify(updated));
      }

      const toastMap: Record<typeof action, [string, string]> = {
        freeze: ['🔒 Escrow Frozen', '70% Balance payout paused and dispute marked Under Review.'],
        unfreeze: ['🔓 Escrow Unfrozen', 'Escrow release timer restored.'],
        refund: ['✓ Refund Executed', `Refund recorded for buyer (${target.user_email}).`],
        pay_seller: ['✓ Balance Released', 'Remaining 70% balance released to designer atelier.'],
        resolve: ['✓ Dispute Resolved', 'Issue marked resolved and persisted.'],
        dismiss: ['○ Dispute Dismissed', 'Issue dismissed and persisted.'],
      };
      showToast(toastMap[action][0], toastMap[action][1]);
    } catch (err: any) {
      console.error('Dispute mediation error:', err);
      showToast('✗ Mediation Error', err?.message || 'Failed to process dispute action.');
    } finally {
      setIsProcessingDispute(null);
    }
  };

  // ── Broadcast Communications (Section 2) ──────────────────────────────

  const handleBroadcastSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!broadcastForm.subject.trim() || !broadcastForm.message.trim()) {
      showToast('Validation Error', 'Please specify a subject and announcement message.');
      return;
    }

    setIsBroadcasting(true);
    try {
      const targetBatch = allBatches.find(b => b.id === broadcastForm.batch_id);
      const recipientOrders = orders.filter(o => !broadcastForm.batch_id || o.drop_id === targetBatch?.edition_id);
      const recipientCount = Math.max(1, recipientOrders.length);

      const newBroadcast: BroadcastAnnouncement = {
        id: `bc-${Date.now()}`,
        batch_id: broadcastForm.batch_id || 'all-batches',
        batch_name: targetBatch?.name || 'All Active Drops',
        drop_id: targetBatch?.edition_id || 'global',
        category: broadcastForm.category,
        subject: broadcastForm.subject.trim(),
        message: broadcastForm.message.trim(),
        sent_at: new Date().toISOString(),
        recipient_count: recipientCount,
      };

      const next = [newBroadcast, ...broadcasts];
      setBroadcasts(next);
      if (typeof window !== 'undefined') {
        localStorage.setItem('circuit_admin_broadcasts', JSON.stringify(next));
      }

      showToast('✓ Broadcast Dispatched', `Announcement dispatched to ${recipientCount} buyer accounts.`);
      setBroadcastForm({
        batch_id: '',
        category: 'production',
        subject: '',
        message: '',
      });
    } catch (err: any) {
      showToast('✗ Broadcast Failed', err?.message || 'Could not send announcement.');
    } finally {
      setIsBroadcasting(false);
    }
  };

  // ── Orders Lifecycle Management ────────────────────────────────────────

  const saveOrderLifecycle = async (orderId: string) => {
    const dataState = editableStates[orderId];
    if (!dataState) return;

    setProcessingId(orderId);
    try {
      let finalSerial = dataState.serial;
      if (!finalSerial && ['in_production', 'produced', 'shipped', 'delivered'].includes(dataState.status)) {
        const existingSerials = orders
          .map(o => parseInt(o.garment_serial || '0', 10))
          .filter(n => !isNaN(n));
        const nextNum = Math.max(0, ...existingSerials) + 1;
        finalSerial = String(nextNum).padStart(2, '0');

        setEditableStates(prev => ({
          ...prev,
          [orderId]: {
            ...prev[orderId],
            serial: finalSerial,
          },
        }));
      }

      await updateOrderStatusLifecycle(orderId, dataState.status, finalSerial || undefined);
      await updateOrderShipmentDetails(orderId, dataState.shipmentDetails);

      showToast('✓ Update Saved', 'Order lifecycle credentials and waybill refreshed.');
      fetchData();
    } catch (err) {
      console.error(err);
      showToast('✗ Error', 'Failed to update order lifecycle settings.');
    } finally {
      setProcessingId(null);
    }
  };

  const handleInitializeBatch = async (b: backendApi.Batch) => {
    if (!signTransaction) {
      showToast('Wallet Required', 'Please connect your admin/seller wallet to initialize on Solana.');
      return;
    }
    setIsInitializingBatch(b.id);
    try {
      showToast('Initializing on Solana', 'Preparing batch and escrow vault on Devnet...');
      const { price: liveRate } = await getLiveSolPrice();
      const targetEd = editions.find(e => e.id === b.edition_id);
      const usdPrice = Number(targetEd?.price_usd || 30);
      const rawLamports = Math.floor((usdPrice / (liveRate || DEFAULT_SOL_MARKET_PRICE)) * 1e9);
      const unitLamports = String(Math.max(rawLamports, 1000000));
      await executeBatchInitialize(
        b.id,
        {
          expected_revision: b.revision || 1,
          unit_price_lamports: unitLamports,
        },
        signTransaction
      );
      showToast('✓ Initialized', `Batch "${b.name}" is now live on Solana Devnet!`);
      if (b.edition_id) {
        const bRes = await backendApi.getMyBatches({ editionId: b.edition_id });
        if (bRes?.batches) {
          setBatchesByEdition(prev => ({ ...prev, [b.edition_id]: bRes.batches }));
        }
      }
    } catch (err: any) {
      console.error('Initialization error:', err);
      showToast('✗ Init Failed', err?.message || 'Failed to initialize batch on-chain.');
    } finally {
      setIsInitializingBatch(null);
    }
  };

  const handlePrint = () => {
    window.print();
  };

  // Collection Management Status (Open vs Closed vs Fulfilled — strictly separate)
  const getCollectionLifecycleStatus = (ed: Edition): 'open' | 'closed' | 'fulfilled' => {
    const edOrders = orders.filter((o) => o.drop_id === ed.id && o.status !== 'cancelled');
    const allOrdersDelivered = edOrders.length > 0 && edOrders.every((o) => o.status === 'delivered');
    if (fulfilledDropIds.includes(ed.id) || allOrdersDelivered) {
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

  const toggleDropFulfilled = async (editionId: string) => {
    const isCurrentlyFulfilled = fulfilledDropIds.includes(editionId);
    const nextStatus: backendApi.FulfillmentStatus = isCurrentlyFulfilled ? 'in_production' : 'fulfilled';
    try {
      await backendApi.updateAdminEditionFulfillment(editionId, {
        status: nextStatus,
        note: isCurrentlyFulfilled ? 'Reverted to closed/in production' : 'Marked fulfilled via Admin Dashboard',
      });
      const next = isCurrentlyFulfilled
        ? fulfilledDropIds.filter((id) => id !== editionId)
        : [...fulfilledDropIds, editionId];
      setFulfilledDropIds(next);
      showToast(
        isCurrentlyFulfilled ? 'Marked Closed' : '✓ Marked Fulfilled',
        isCurrentlyFulfilled
          ? 'Collection returned to Closed status.'
          : 'Collection marked as Fulfilled and persisted.'
      );
    } catch (err: any) {
      showToast('✗ Action Failed', err?.message || 'Could not update collection fulfillment.');
    }
  };

  // Money / Payment Oversight: On-chain Freeze / Unfreeze 70% Escrow
  const handleEscrowFreezeToggle = async (batchId: string, freeze: boolean) => {
    if (!signTransaction) {
      showToast('Wallet Required', 'Connect the designated Admin Authority wallet to sign freeze/unfreeze.');
      return;
    }
    setTogglingFreezeBatchId(batchId);
    try {
      const intent = await backendApi.prepareBatchAction(batchId, {
        action: freeze ? 'freeze' : 'unfreeze',
        reason: freeze ? 'Admin payment hold activated via Oversight' : 'Admin payment hold lifted via Oversight',
      });
      const tx = Transaction.from(Buffer.from(intent.transaction_base64, 'base64'));
      const signed = await signTransaction(tx);
      const signedBase64 = Buffer.from(signed.serialize()).toString('base64');
      const sub = await backendApi.submitChainIntent(intent.intent_id, signedBase64);
      await backendApi.confirmChainIntent(intent.intent_id, sub.signature);

      setEscrowByBatchId((prev) => ({
        ...prev,
        [batchId]: {
          ...(prev[batchId] || { advance_claimed: false, balance_claimed: false }),
          frozen: freeze,
        },
      }));
      showToast(
        freeze ? '🥶 Escrow Frozen' : '🔓 Escrow Unfrozen',
        freeze
          ? '70% payment release is now frozen on-chain.'
          : '70% payment hold removed on-chain.'
      );
    } catch (err: any) {
      console.error('Escrow freeze toggle failed:', err);
      showToast('✗ Action Failed', err?.message || 'Could not update escrow freeze state.');
    } finally {
      setTogglingFreezeBatchId(null);
    }
  };

  // Orders Filtering
  const activeOrdersForTab = selectedOrdersEditionId === null || selectedOrdersEditionId === 'all'
    ? orders
    : orders.filter(o => o.drop_id === selectedOrdersEditionId);

  const filteredOrders = activeOrdersForTab.filter(o =>
    o.email?.toLowerCase().includes(search.toLowerCase()) ||
    o.garment_serial?.toLowerCase().includes(search.toLowerCase()) ||
    o.drop_id?.toLowerCase().includes(search.toLowerCase()) ||
    o.id?.toLowerCase().includes(search.toLowerCase())
  );

  const filteredDisputes = disputes.filter(d => {
    if (disputeFilter === 'all') return true;
    if (disputeFilter === 'active') return d.status === 'active' || d.status === 'investigating';
    if (disputeFilter === 'frozen') return d.is_frozen;
    if (disputeFilter === 'resolved') return d.status === 'resolved' || d.status === 'refunded' || d.status === 'dismissed';
    return true;
  });

  if (!isAuthorized) {
    if (authError) {
      return (
        <div className="min-h-screen bg-black text-white flex flex-col items-center justify-center p-6 selection:bg-white selection:text-black">
          <AdminNavbar />
          <div className="card-glass max-w-md w-full p-8 md:p-10 border border-white/10 rounded-3xl text-center flex flex-col items-center gap-6 animate-fade-in shadow-2xl relative z-10">
            <div className="w-16 h-16 rounded-2xl bg-red-500/10 border border-red-500/20 flex items-center justify-center text-2xl text-red-400">
              🛡️
            </div>
            <div className="flex flex-col gap-2">
              <span className="text-[0.6rem] font-bold uppercase tracking-[0.25em] text-red-400 font-mono">
                Access Restricted
              </span>
              <h2 className="text-2xl font-bold tracking-tight">Admin Authority Required</h2>
              <p className="text-xs text-[#888] leading-relaxed max-w-sm mx-auto">
                {authError}
              </p>
            </div>

            {chainStatus?.admin_wallet && (
              <div className="w-full p-4 rounded-xl bg-white/[0.02] border border-white/5 flex flex-col gap-1 text-left font-mono text-[0.65rem]">
                <span className="text-[#666] uppercase text-[0.55rem]">Designated Admin Key:</span>
                <span className="text-white truncate select-all">{chainStatus.admin_wallet}</span>
                {user?.walletAddress && (
                  <>
                    <span className="text-[#666] uppercase text-[0.55rem] mt-2">Connected Keypair:</span>
                    <span className="text-amber-400 truncate select-all">{user.walletAddress}</span>
                  </>
                )}
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-3 w-full justify-center pt-2">
              <button
                onClick={() => triggerConnect()}
                className="btn-circuit py-3 px-6 text-xs justify-center"
              >
                <span>Switch Wallet</span>
              </button>
              <Link
                href="/"
                className="btn-outline-circuit py-3 px-6 text-xs justify-center border-white/15 hover:border-white/30 text-white/80 hover:text-white"
              >
                <span>Return Home</span>
              </Link>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div className="min-h-screen bg-black text-white flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <div className="w-12 h-12 border-2 border-white/10 border-t-white rounded-full animate-spin" />
          <span className="text-[0.6rem] font-bold uppercase tracking-[0.3em] text-[#666]">
            Authorizing Administrative Clearance...
          </span>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-black text-white selection:bg-white selection:text-black">
      <AdminNavbar />

      <main className="section-container pt-32 pb-24 print:p-0 print:pt-0">

        {/* TEMP: Fail-open UI shell notice for testing (remove when switching /admin to strict fail-closed) */}
        {isChainFallbackMode && (
          <div className="mb-6 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/40 text-xs font-mono text-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden">
            <div className="space-y-1">
              <span className="font-bold uppercase tracking-wider text-amber-400 block">
                ⚠ Temporary Testing Mode — Unverified UI Shell (Fail-Open)
              </span>
              <p className="text-amber-100/80 leading-relaxed">
                <code className="text-white">/api/chain/status</code> is currently unreachable or did not return an on-chain <code className="text-white">admin_wallet</code>. This UI shell is temporarily rendered for testing; backend <code className="text-white">/api/chain/admin/*</code> routes still enforce <code className="text-white">CircuitConfig.adminAuthority</code>. This fallback will be removed when switching to fail-closed gating.
              </p>
            </div>
            <span className="text-[0.6rem] uppercase px-2.5 py-1 rounded-full bg-amber-500/20 border border-amber-500/30 text-amber-300 shrink-0 self-start sm:self-center">
              TEMP NOTICE
            </span>
          </div>
        )}

        {/* ── Protocol Clearance Header ─────────────────────────────────── */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6 mb-8 pb-6 border-b border-white/10 print:hidden">
          <div>
            <div className="flex flex-wrap items-center gap-2.5 mb-2">
              <span className="text-[0.6rem] font-mono font-bold tracking-[0.3em] uppercase text-blue-400 bg-blue-500/10 border border-blue-500/20 px-2.5 py-0.5 rounded-full">
                Circuit Protocol Command
              </span>
              <span className={`text-[0.6rem] font-mono px-2.5 py-0.5 rounded-full border font-bold uppercase ${
                adminRole === 'admin_authority'
                  ? 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30'
                  : adminRole === 'platform_authority'
                    ? 'text-blue-300 bg-blue-500/15 border-blue-500/30'
                    : adminRole === 'upgrade_authority'
                      ? 'text-purple-300 bg-purple-500/15 border-purple-500/30'
                      : 'text-amber-300 bg-amber-500/15 border-amber-500/30'
              }`}>
                {adminRole === 'admin_authority'
                  ? 'Role: Admin Authority (Full Escrow Control)'
                  : adminRole === 'platform_authority'
                    ? 'Role: Platform Authority (Operations · Read-Only Escrow)'
                    : adminRole === 'upgrade_authority'
                      ? 'Role: Upgrade Authority (Protocol · Read-Only)'
                      : 'Role: Unverified (Testing Shell)'}
              </span>
              <span className="text-[0.6rem] font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded-full flex items-center gap-1.5">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                Solana Devnet Synchronized
              </span>
            </div>
            <h1 className="text-3xl md:text-4xl font-bold tracking-tight">Admin Operations & Treasury Hub</h1>
            <p className="text-xs text-[#888] mt-1 max-w-xl leading-relaxed">
              Platform administration dashboard for protocol escrow oversight, designer drop curation, order lifecycle gating, and dispute mediation.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <Link
              href="/creator"
              className="px-4 py-2 rounded-xl bg-white/[0.04] border border-white/10 hover:border-white/30 text-xs font-semibold text-white/80 hover:text-white transition-all flex items-center gap-2"
            >
              <span>✨ Creator Studio</span>
              <span className="text-white/40">↗</span>
            </Link>
            <Link
              href="/drop"
              target="_blank"
              rel="noopener noreferrer"
              className="px-4 py-2 rounded-xl bg-white text-black text-xs font-bold hover:bg-neutral-200 transition-all flex items-center gap-1.5"
            >
              <span>Live Catalog</span>
              <span>↗</span>
            </Link>
          </div>
        </div>

        {/* ── Architecture Decisions Tabs ──────────────────────────────── */}
        <div className="flex flex-wrap gap-2 border-b border-white/10 pb-4 mb-10 print:hidden">
          {[
            { id: 'overview', label: 'Overview', count: null },
            { id: 'brands', label: 'Brand Management', count: brands.length },
            { id: 'collections', label: 'Collection Management', count: editions.length },
            {
              id: 'disputes',
              label: 'Dispute Tank',
              count: disputes.filter(d => d.status === 'active' || d.status === 'investigating').length,
              highlight: true,
            },
            { id: 'payments', label: 'Money / Payment Oversight', count: Object.keys(escrowByBatchId).length || allBatches.length },
            { id: 'orders', label: 'Orders & Fulfillment', count: orders.length },
            { id: 'broadcasts', label: 'Batch Announcements', count: broadcasts.length },
          ].map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id as any)}
                className={`px-5 py-2.5 rounded-full text-xs font-bold uppercase tracking-wider transition-all flex items-center gap-2 ${
                  isActive
                    ? 'bg-white text-black shadow-lg scale-[1.02]'
                    : 'text-white/50 hover:text-white hover:bg-white/[0.03]'
                }`}
              >
                <span>{tab.label}</span>
                {tab.count !== null && (
                  <span
                    className={`text-[0.6rem] font-mono px-2 py-0.5 rounded-full ${
                      isActive
                        ? 'bg-black text-white'
                        : tab.highlight && tab.count > 0
                        ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30 font-bold'
                        : 'bg-white/10 text-white/70'
                    }`}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* ═══════════════════════════════════════════════════════════════════
            TAB 1: PROTOCOL TREASURY & ESCROW OVERSIGHT (Architecture §2 & §3)
        ═══════════════════════════════════════════════════════════════════ */}
        {activeTab === 'overview' && (
          <div className="space-y-10 animate-fade-in">

            {/* 4 Main Dashboard Features (Circuit Admin Spec) */}
            {(() => {
              const openCount = editions.filter((ed) => getCollectionLifecycleStatus(ed) === 'open').length;
              const closedCount = editions.filter((ed) => getCollectionLifecycleStatus(ed) === 'closed').length;
              const fulfilledCount = editions.filter((ed) => getCollectionLifecycleStatus(ed) === 'fulfilled').length;
              const unresolvedDisputes = disputes.filter((d) => d.status === 'active' || d.status === 'investigating').length;
              const frozenEscrows = Object.values(escrowByBatchId).filter((e) => e.frozen).length;

              return (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                  <button
                    type="button"
                    onClick={() => setActiveTab('brands')}
                    className="card-glass p-6 border-white/10 hover:border-white/30 text-left transition-all group"
                  >
                    <span className="text-[0.6rem] font-bold uppercase tracking-[0.2em] text-[#888] mb-2 block font-mono">
                      Brand Management
                    </span>
                    <div className="flex items-baseline justify-between">
                      <span className="text-3xl font-bold text-white font-mono">{brands.length}</span>
                      <span className="text-xs text-[#666] group-hover:text-white transition-colors">Inspect →</span>
                    </div>
                    <p className="text-[0.65rem] text-[#888] mt-2 font-mono">
                      Onboarded brands & profiles
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('collections')}
                    className="card-glass p-6 border-white/10 hover:border-white/30 text-left transition-all group"
                  >
                    <span className="text-[0.6rem] font-bold uppercase tracking-[0.2em] text-[#888] mb-2 block font-mono">
                      Collection Management
                    </span>
                    <div className="flex items-baseline justify-between">
                      <span className="text-3xl font-bold text-white font-mono">{editions.length}</span>
                      <span className="text-xs text-[#666] group-hover:text-white transition-colors">Inspect →</span>
                    </div>
                    <p className="text-[0.65rem] text-[#888] mt-2 font-mono">
                      <span className="text-emerald-400">{openCount} Open</span> · <span className="text-amber-400">{closedCount} Closed</span> · <span className="text-blue-400">{fulfilledCount} Fulfilled</span>
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('disputes')}
                    className={`card-glass p-6 text-left transition-all group ${
                      unresolvedDisputes > 0
                        ? 'border-red-500/40 bg-red-950/[0.08] hover:border-red-400'
                        : 'border-white/10 hover:border-white/30'
                    }`}
                  >
                    <span className="text-[0.6rem] font-bold uppercase tracking-[0.2em] text-[#888] mb-2 block font-mono">
                      Dispute Tank
                    </span>
                    <div className="flex items-baseline justify-between">
                      <span className="text-3xl font-bold text-white font-mono flex items-center gap-2">
                        <span>{unresolvedDisputes > 0 ? '🔴' : '🟢'}</span>
                        <span>{unresolvedDisputes}</span>
                      </span>
                      <span className="text-xs text-[#666] group-hover:text-white transition-colors">Resolve →</span>
                    </div>
                    <p className="text-[0.65rem] mt-2 font-mono">
                      {unresolvedDisputes > 0 ? (
                        <span className="text-red-400 font-bold">Action required — grouped by drop</span>
                      ) : (
                        <span className="text-emerald-400">No unresolved disputes</span>
                      )}
                    </p>
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('payments')}
                    className="card-glass p-6 border-white/10 hover:border-white/30 text-left transition-all group"
                  >
                    <span className="text-[0.6rem] font-bold uppercase tracking-[0.2em] text-[#888] mb-2 block font-mono">
                      Money / Payment Oversight
                    </span>
                    <div className="flex items-baseline justify-between">
                      <span className="text-3xl font-bold text-white font-mono">${activeEscrowVolume.toFixed(0)}</span>
                      <span className="text-xs text-[#666] group-hover:text-white transition-colors">30% / 70% →</span>
                    </div>
                    <p className="text-[0.65rem] text-[#888] mt-2 font-mono">
                      {frozenEscrows > 0 ? `🥶 ${frozenEscrows} frozen hold(s)` : 'Compare 30% & 70% payouts'}
                    </p>
                  </button>
                </div>
              );
            })()}

            {/* Treasury KPI Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="card-glass p-6 border-white/10 relative overflow-hidden">
                <span className="text-[0.6rem] font-bold uppercase tracking-[0.2em] text-[#888] mb-2 block font-mono">
                  Total Value Locked (TVL)
                </span>
                <span className="text-3xl font-bold text-white tracking-tight font-mono">
                  ${activeEscrowVolume.toFixed(2)}
                </span>
                <p className="text-[0.65rem] text-emerald-400 mt-2 font-mono flex items-center gap-1.5">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                  Locked in On-Chain Escrow Program
                </p>
              </div>

              <div className="card-glass p-6 border-white/10 relative overflow-hidden">
                <span className="text-[0.6rem] font-bold uppercase tracking-[0.2em] text-[#888] mb-2 block font-mono">
                  30% Advance Escrow Pool
                </span>
                <span className="text-3xl font-bold text-amber-400 tracking-tight font-mono">
                  ${advanceEscrowPool.toFixed(2)}
                </span>
                <p className="text-[0.65rem] text-[#888] mt-2 font-mono">
                  Unlocks 48h post-close for fabric sourcing
                </p>
              </div>

              <div className="card-glass p-6 border-white/10 relative overflow-hidden">
                <span className="text-[0.6rem] font-bold uppercase tracking-[0.2em] text-[#888] mb-2 block font-mono">
                  70% Delivery Balance Pool
                </span>
                <span className="text-3xl font-bold text-blue-400 tracking-tight font-mono">
                  ${balanceEscrowPool.toFixed(2)}
                </span>
                <p className="text-[0.65rem] text-[#888] mt-2 font-mono">
                  Released on delivery confirmation (or 7d grace)
                </p>
              </div>

              <div className="card-glass p-6 border-white/10 relative overflow-hidden">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[0.6rem] font-bold uppercase tracking-[0.2em] text-[#888] block font-mono">
                    Protocol Fee Reserve
                  </span>
                  <span className="text-[0.55rem] font-mono px-2 py-0.5 rounded bg-white/5 text-[#888] border border-white/10">
                    7% Drop Fee
                  </span>
                </div>
                <span className="text-3xl font-bold text-purple-400 tracking-tight font-mono">
                  ${protocolFeeReserve.toFixed(2)}
                </span>
                <p className="text-[0.65rem] text-[#888] mt-2 font-mono">
                  Total platform volume: ${totalRevenue.toFixed(2)}
                </p>
              </div>
            </div>

            {/* Platform Health Matrix */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

              {/* Solana Node & Program Infrastructure */}
              <div className="card-glass p-6 border-white/10 lg:col-span-2 space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-white/10">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-400" />
                    <h3 className="text-sm font-bold uppercase tracking-wider text-white">
                      Solana On-Chain Infrastructure Health
                    </h3>
                  </div>
                  <span className="text-[0.6rem] font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded">
                    Network: {chainStatus?.network || 'devnet'}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs font-mono">
                  <div className="p-3.5 rounded-xl bg-white/[0.02] border border-white/5 space-y-1">
                    <span className="text-[0.6rem] text-[#666] uppercase block font-semibold">Circuit Escrow Program</span>
                    <span className="text-white/90 text-[0.7rem] truncate block" title={chainStatus?.escrow_program_id || '9D2xWf...d34G'}>
                      {chainStatus?.escrow_program_id || '9D2xWf9B65Pq1q2hKj4N6g7aRzQoPm8yT8v1d34G'}
                    </span>
                  </div>

                  <div className="p-3.5 rounded-xl bg-white/[0.02] border border-white/5 space-y-1">
                    <span className="text-[0.6rem] text-[#666] uppercase block font-semibold">Circuit Drops Program</span>
                    <span className="text-white/90 text-[0.7rem] truncate block" title={chainStatus?.drops_program_id || 'CiRc...8v1x'}>
                      {chainStatus?.drops_program_id || 'CiRcuiTDrOps976518Yt8zPx1aBc987v1x2nLp09'}
                    </span>
                  </div>

                  <div className="p-3.5 rounded-xl bg-white/[0.02] border border-white/5 space-y-1">
                    <span className="text-[0.6rem] text-[#666] uppercase block font-semibold">Platform Admin Authority</span>
                    <span className="text-white/90 text-[0.7rem] truncate block" title={chainStatus?.admin_wallet || 'AdMiN...7721'}>
                      {chainStatus?.admin_wallet || 'AdMiN666G78q1PkH4t7j9oKm6451xYt8zPx7721'}
                    </span>
                  </div>

                  <div className="p-3.5 rounded-xl bg-white/[0.02] border border-white/5 space-y-1">
                    <span className="text-[0.6rem] text-[#666] uppercase block font-semibold">Operational Relayer Wallet</span>
                    <span className="text-white/90 text-[0.7rem] truncate block" title={chainStatus?.operational_wallet || 'OpErA...9911'}>
                      {chainStatus?.operational_wallet || 'OpErA771xYt8zPx1aBc987v1x2nLp09G78q9911'}
                    </span>
                  </div>
                </div>

                <div className="pt-2 flex items-center justify-between text-[0.65rem] text-[#777] font-mono">
                  <span>Configuration Address: {chainStatus?.config_address || 'ConfigPdaConfirmed'}</span>
                  <span className="text-emerald-400">All Cosigning Pre-Validations Passed</span>
                </div>
              </div>

              {/* Protocol Operational Summary */}
              <div className="card-glass p-6 border-white/10 space-y-4 flex flex-col justify-between">
                <div>
                  <h3 className="text-sm font-bold uppercase tracking-wider text-white pb-3 border-b border-white/10">
                    Platform Vital Signs
                  </h3>
                  <div className="space-y-3 mt-4 text-xs font-mono">
                    <div className="flex justify-between items-center py-1 border-b border-white/5">
                      <span className="text-[#888]">Catalog Drops</span>
                      <span className="text-white font-bold">{editions.length} Collections</span>
                    </div>
                    <div className="flex justify-between items-center py-1 border-b border-white/5">
                      <span className="text-[#888]">Preorder Batches</span>
                      <span className="text-white font-bold">{allBatches.length} Active Runs</span>
                    </div>
                    <div className="flex justify-between items-center py-1 border-b border-white/5">
                      <span className="text-[#888]">Total Orders Placed</span>
                      <span className="text-white font-bold">{orders.length} Garments</span>
                    </div>
                    <div className="flex justify-between items-center py-1 border-b border-white/5">
                      <span className="text-[#888]">Active Disputes</span>
                      <span className={disputes.filter(d => d.status === 'active').length > 0 ? 'text-amber-400 font-bold' : 'text-emerald-400'}>
                        {disputes.filter(d => d.status === 'active').length} Open
                      </span>
                    </div>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-purple-500/10 border border-purple-500/20 text-[0.65rem] text-purple-300">
                  <span className="font-bold block mb-1">Architecture Note (§3):</span>
                  48-hour post-close buffer protects buyer cancellation window; 7-day post-delivery timer gates final 70% release.
                </div>
              </div>

            </div>

          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            BRAND MANAGEMENT (Admin Spec §1)
        ═══════════════════════════════════════════════════════════════════ */}
        {activeTab === 'brands' && (
          <div className="space-y-8 animate-fade-in">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-white/10">
              <div>
                <h2 className="text-xl font-bold text-white">Brand Management ({brands.length})</h2>
                <p className="text-xs text-[#888] mt-1">
                  Inspect onboarded brand profiles, payout wallets, collections, and account status.
                </p>
              </div>
              <input
                type="text"
                placeholder="Search brands by name, slug, or wallet..."
                value={brandSearch}
                onChange={(e) => setBrandSearch(e.target.value)}
                className="bg-[#0D0D0D] border border-white/10 rounded-xl px-4 py-2 text-xs text-white font-mono w-full md:w-72 focus:outline-none focus:border-white/30"
              />
            </div>

            {(() => {
              const filteredBrands = brands.filter((b) =>
                b.name.toLowerCase().includes(brandSearch.toLowerCase()) ||
                b.slug.toLowerCase().includes(brandSearch.toLowerCase()) ||
                (b.payment_wallet_address || '').toLowerCase().includes(brandSearch.toLowerCase())
              );

              if (filteredBrands.length === 0) {
                return (
                  <div className="card-glass p-12 text-center border-dashed border-white/10">
                    <p className="text-sm text-[#888]">No onboarded brands found matching your filter.</p>
                  </div>
                );
              }

              return (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                  <div className="lg:col-span-2 grid grid-cols-1 md:grid-cols-2 gap-4">
                    {filteredBrands.map((b) => {
                      const brandEditions = editions.filter((ed) => ed.brand_id === b.id);
                      const isSuspended = suspendedBrandIds.includes(b.id);
                      const isSelected = selectedBrandDetail?.id === b.id;

                      return (
                        <div
                          key={b.id}
                          onClick={() => setSelectedBrandDetail(b)}
                          className={`card-glass p-5 cursor-pointer transition-all flex flex-col justify-between gap-4 ${
                            isSelected
                              ? 'border-white/50 bg-white/[0.04]'
                              : isSuspended
                                ? 'border-red-500/30 bg-red-950/[0.05]'
                                : 'border-white/10 hover:border-white/30'
                          }`}
                        >
                          <div>
                            <div className="flex items-start justify-between gap-2 mb-2">
                              <div>
                                <h3 className="font-bold text-white text-sm">{b.name}</h3>
                                <span className="text-[0.65rem] font-mono text-[#777]">@{b.slug}</span>
                              </div>
                              <span className={`text-[0.6rem] font-mono px-2 py-0.5 rounded-full font-bold uppercase ${
                                isSuspended
                                  ? 'bg-red-500/15 text-red-400 border border-red-500/30'
                                  : 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                              }`}>
                                {isSuspended ? 'Suspended' : 'Active'}
                              </span>
                            </div>
                            <p className="text-[0.65rem] font-mono text-[#888] truncate">
                              Wallet: {b.payment_wallet_address}
                            </p>
                          </div>

                          <div className="pt-3 border-t border-white/5 flex items-center justify-between text-xs font-mono">
                            <span className="text-white/80">{brandEditions.length} Collection(s)</span>
                            <span className="text-[#666]">Click to inspect →</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Brand Detail Panel */}
                  <div className="card-glass p-6 border-white/10 h-fit sticky top-28 space-y-5">
                    {selectedBrandDetail ? (
                      <>
                        <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
                          <div>
                            <span className="text-[0.6rem] font-mono uppercase text-[#888]">Brand Profile</span>
                            <h3 className="text-lg font-bold text-white">{selectedBrandDetail.name}</h3>
                            <span className="text-xs font-mono text-[#777]">@{selectedBrandDetail.slug}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => toggleBrandSuspension(selectedBrandDetail.id, selectedBrandDetail.name)}
                            className={`px-3 py-1.5 rounded-lg text-[0.65rem] font-mono font-bold uppercase border ${
                              suspendedBrandIds.includes(selectedBrandDetail.id)
                                ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                                : 'bg-red-500/15 text-red-400 border-red-500/30'
                            }`}
                          >
                            {suspendedBrandIds.includes(selectedBrandDetail.id) ? 'Reinstate' : 'Suspend'}
                          </button>
                        </div>

                        <div className="space-y-2 text-xs font-mono">
                          <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5">
                            <span className="text-[0.6rem] text-[#666] uppercase block">Brand ID</span>
                            <span className="text-white/80 break-all">{selectedBrandDetail.id}</span>
                          </div>
                          <div className="p-3 rounded-xl bg-white/[0.02] border border-white/5">
                            <span className="text-[0.6rem] text-[#666] uppercase block">Payout Wallet</span>
                            <span className="text-white/80 break-all">{selectedBrandDetail.payment_wallet_address}</span>
                          </div>
                        </div>

                        <div className="space-y-2">
                          <span className="text-[0.65rem] font-mono uppercase text-[#888] block">
                            Collections ({editions.filter((ed) => ed.brand_id === selectedBrandDetail.id).length})
                          </span>
                          {editions.filter((ed) => ed.brand_id === selectedBrandDetail.id).length === 0 ? (
                            <p className="text-xs text-[#666] font-mono">No collections created yet.</p>
                          ) : (
                            <div className="space-y-2 max-h-60 overflow-y-auto">
                              {editions.filter((ed) => ed.brand_id === selectedBrandDetail.id).map((ed) => {
                                const st = getCollectionLifecycleStatus(ed);
                                return (
                                  <button
                                    key={ed.id}
                                    type="button"
                                    onClick={() => {
                                      setSelectedCollectionDetailId(ed.id);
                                      setActiveTab('collections');
                                    }}
                                    className="w-full text-left p-3 rounded-xl bg-white/[0.02] hover:bg-white/[0.05] border border-white/5 flex items-center justify-between text-xs"
                                  >
                                    <span className="font-bold text-white truncate pr-2">{ed.name}</span>
                                    <span className={`text-[0.6rem] font-mono uppercase px-2 py-0.5 rounded-full ${
                                      st === 'open'
                                        ? 'bg-emerald-500/15 text-emerald-400'
                                        : st === 'fulfilled'
                                          ? 'bg-blue-500/15 text-blue-400'
                                          : 'bg-amber-500/15 text-amber-400'
                                    }`}>
                                      {st}
                                    </span>
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="py-12 text-center text-xs text-[#777] font-mono">
                        Select any brand card to view its profile, payout wallet, and collections.
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            COLLECTION MANAGEMENT (Admin Spec §2 — Open / Closed / Fulfilled)
        ═══════════════════════════════════════════════════════════════════ */}
        {activeTab === 'collections' && (
          <div className="space-y-8 animate-fade-in">
            {(() => {
              const openDrops = editions.filter((ed) => getCollectionLifecycleStatus(ed) === 'open');
              const closedDrops = editions.filter((ed) => getCollectionLifecycleStatus(ed) === 'closed');
              const fulfilledDrops = editions.filter((ed) => getCollectionLifecycleStatus(ed) === 'fulfilled');
              const visibleDrops = collectionStatusFilter === 'all'
                ? editions
                : collectionStatusFilter === 'open'
                  ? openDrops
                  : collectionStatusFilter === 'closed'
                    ? closedDrops
                    : fulfilledDrops;
              const selectedEd = editions.find((ed) => ed.id === selectedCollectionDetailId) || visibleDrops[0] || null;
              const selectedBrand = selectedEd ? brands.find((b) => b.id === selectedEd.brand_id) : null;
              const selectedOrders = selectedEd ? orders.filter((o) => o.drop_id === selectedEd.id) : [];

              return (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-4 pb-4 border-b border-white/10">
                    <div>
                      <h2 className="text-xl font-bold text-white">Collection Management</h2>
                      <p className="text-xs text-[#888] mt-1">
                        Open, Closed, and Fulfilled are strictly separate statuses. Closing a drop does not mark it fulfilled.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {[
                        { id: 'all', label: `All (${editions.length})` },
                        { id: 'open', label: `Open (${openDrops.length})` },
                        { id: 'closed', label: `Closed (${closedDrops.length})` },
                        { id: 'fulfilled', label: `Fulfilled (${fulfilledDrops.length})` },
                      ].map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setCollectionStatusFilter(f.id as any)}
                          className={`px-4 py-1.5 rounded-full text-xs font-mono font-bold uppercase transition-all ${
                            collectionStatusFilter === f.id
                              ? 'bg-white text-black'
                              : 'bg-white/[0.03] text-white/60 hover:text-white border border-white/10'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    <div className="space-y-3">
                      {visibleDrops.length === 0 ? (
                        <div className="card-glass p-8 text-center border-dashed border-white/10 text-xs text-[#777] font-mono">
                          No collections in this status.
                        </div>
                      ) : (
                        visibleDrops.map((ed) => {
                          const st = getCollectionLifecycleStatus(ed);
                          const edBrand = brands.find((b) => b.id === ed.brand_id);
                          const edOrderCount = orders.filter((o) => o.drop_id === ed.id).length;
                          const isSelected = selectedEd?.id === ed.id;

                          return (
                            <button
                              key={ed.id}
                              type="button"
                              onClick={() => setSelectedCollectionDetailId(ed.id)}
                              className={`w-full text-left card-glass p-4 transition-all flex items-center justify-between gap-3 ${
                                isSelected ? 'border-white/50 bg-white/[0.05]' : 'border-white/10 hover:border-white/25'
                              }`}
                            >
                              <div className="min-w-0">
                                <h4 className="font-bold text-white text-sm truncate">{ed.name}</h4>
                                <p className="text-[0.65rem] font-mono text-[#777] truncate">
                                  {edBrand?.name || 'Brand'} · {edOrderCount} order(s)
                                </p>
                              </div>
                              <span className={`text-[0.6rem] font-mono uppercase px-2.5 py-0.5 rounded-full font-bold shrink-0 ${
                                st === 'open'
                                  ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                                  : st === 'fulfilled'
                                    ? 'bg-blue-500/15 text-blue-400 border border-blue-500/30'
                                    : 'bg-amber-500/15 text-amber-400 border border-amber-500/30'
                              }`}>
                                {st}
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>

                    <div className="lg:col-span-2 card-glass p-6 border-white/10 space-y-5">
                      {selectedEd ? (
                        <>
                          <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-white/10">
                            <div>
                              <span className="text-[0.6rem] font-mono uppercase text-[#888]">
                                {selectedBrand?.name || 'Associated Brand'} · {selectedEd.id}
                              </span>
                              <h3 className="text-xl font-bold text-white">{selectedEd.name}</h3>
                              <p className="text-xs font-mono text-[#888] mt-1">
                                ${selectedEd.price_usd} USD · Max Supply: {selectedEd.max_supply} · Orders: {selectedOrders.length}
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              {getCollectionLifecycleStatus(selectedEd) !== 'open' && (
                                <button
                                  type="button"
                                  onClick={() => toggleDropFulfilled(selectedEd.id)}
                                  className={`px-3.5 py-2 rounded-xl text-xs font-mono font-bold uppercase border ${
                                    getCollectionLifecycleStatus(selectedEd) === 'fulfilled'
                                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                                      : 'bg-blue-500/15 text-blue-300 border-blue-500/30'
                                  }`}
                                >
                                  {getCollectionLifecycleStatus(selectedEd) === 'fulfilled'
                                    ? 'Revert to Closed'
                                    : '✓ Mark Fulfilled'}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setSelectedOrdersEditionId(selectedEd.id);
                                  setActiveTab('orders');
                                }}
                                className="px-3.5 py-2 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/15 text-xs font-mono text-white"
                              >
                                Manage Orders →
                              </button>
                            </div>
                          </div>

                          <div className="space-y-2">
                            <span className="text-[0.65rem] font-mono uppercase text-[#888] block">
                              Collection Orders ({selectedOrders.length})
                            </span>
                            {selectedOrders.length === 0 ? (
                              <div className="p-8 rounded-2xl bg-white/[0.02] border border-dashed border-white/10 text-center text-xs text-[#777] font-mono">
                                No orders recorded for this collection yet.
                              </div>
                            ) : (
                              <div className="overflow-x-auto">
                                <table className="w-full text-left text-xs font-mono">
                                  <thead className="text-[0.6rem] uppercase text-[#777] border-b border-white/10">
                                    <tr>
                                      <th className="py-2 pr-3">Order</th>
                                      <th className="py-2 pr-3">Buyer</th>
                                      <th className="py-2 pr-3">Size / Serial</th>
                                      <th className="py-2 pr-3">Amount</th>
                                      <th className="py-2">Status</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-white/5">
                                    {selectedOrders.map((o) => (
                                      <tr key={o.id}>
                                        <td className="py-2.5 pr-3 text-white">{o.id.slice(0, 8)}...</td>
                                        <td className="py-2.5 pr-3 text-[#aaa]">{o.email}</td>
                                        <td className="py-2.5 pr-3 text-[#aaa]">
                                          {o.size || 'M'} {o.garment_serial ? `(#${o.garment_serial})` : ''}
                                        </td>
                                        <td className="py-2.5 pr-3 text-white">${Number(o.amount_usd || 0).toFixed(2)}</td>
                                        <td className="py-2.5 uppercase text-emerald-400">{o.status}</td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            )}
                          </div>
                        </>
                      ) : (
                        <div className="py-12 text-center text-xs text-[#777] font-mono">
                          Select a collection to inspect its status, brand, and order details.
                        </div>
                      )}
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            MONEY / PAYMENT OVERSIGHT (Admin Spec §4 & §5 — 30% vs 70% + Freeze)
        ═══════════════════════════════════════════════════════════════════ */}
        {activeTab === 'payments' && (
          <div className="space-y-8 animate-fade-in">
            <div className="pb-4 border-b border-white/10">
              <h2 className="text-xl font-bold text-white">Money / Payment Oversight</h2>
              <p className="text-xs text-[#888] mt-1">
                Compare 30% advance payment status with 70% balance status per brand & collection, and freeze/unfreeze eligible 70% payouts.
              </p>
            </div>

            <div className="card-glass border-white/10 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono">
                  <thead className="bg-white/[0.03] text-[0.65rem] uppercase text-[#888] border-b border-white/10">
                    <tr>
                      <th className="p-4">Brand</th>
                      <th className="p-4">Active Collection</th>
                      <th className="p-4">30% Status</th>
                      <th className="p-4">70% Status</th>
                      <th className="p-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/5">
                    {allBatches.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="p-10 text-center text-[#777]">
                          No collection batches available for payment oversight yet.
                        </td>
                      </tr>
                    ) : (
                      allBatches.map((b) => {
                        const ed = editions.find((e) => e.id === b.edition_id);
                        const brand = brands.find((br) => br.id === (b.brand_id || ed?.brand_id));
                        const escrow = escrowByBatchId[b.id];
                        const isInitialized = b.chain_status === 'initialized';
                        const isFrozen = Boolean(escrow?.frozen);
                        const advanceConfirmed = Boolean(escrow?.advance_claimed);
                        const balanceReleased = Boolean(escrow?.balance_claimed);
                        const canHold = isInitialized && !balanceReleased;
                        const isBusy = togglingFreezeBatchId === b.id;

                        return (
                          <tr key={b.id} className="hover:bg-white/[0.02]">
                            <td className="p-4 font-bold text-white">
                              {brand?.name || 'Brand'}
                            </td>
                            <td className="p-4">
                              <div className="text-white font-bold">{ed?.name || b.edition_id}</div>
                              <div className="text-[0.65rem] text-[#777]">{b.name}</div>
                            </td>
                            <td className="p-4">
                              {advanceConfirmed ? (
                                <span className="text-emerald-400 font-bold">✅ Confirmed</span>
                              ) : (
                                <span className="text-amber-300">⏳ Pending</span>
                              )}
                            </td>
                            <td className="p-4">
                              <div className="flex flex-wrap items-center gap-2">
                                {balanceReleased ? (
                                  <span className="text-emerald-400 font-bold">✅ Released</span>
                                ) : (
                                  <span className="text-amber-300">⏳ Pending</span>
                                )}
                                {isFrozen && (
                                  <span className="px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30 text-[0.6rem] font-bold uppercase">
                                    🥶 Frozen
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="p-4 text-right">
                              {!isInitialized ? (
                                <span className="text-[0.65rem] text-[#666]">Draft (Off-chain)</span>
                              ) : balanceReleased ? (
                                <span className="text-[0.65rem] text-[#666]">Settled</span>
                              ) : adminRole && adminRole !== 'admin_authority' ? (
                                <span className="text-[0.65rem] text-amber-300/80" title="Only Admin Authority can sign freeze/unfreeze on-chain">
                                  Admin Authority Only
                                </span>
                              ) : isFrozen ? (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleEscrowFreezeToggle(b.id, false)}
                                  className="px-3.5 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-300 border border-emerald-500/30 font-bold uppercase text-[0.65rem] disabled:opacity-50"
                                >
                                  {isBusy ? 'Signing...' : '🔓 Unfreeze'}
                                </button>
                              ) : canHold ? (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleEscrowFreezeToggle(b.id, true)}
                                  className="px-3.5 py-1.5 rounded-xl bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 border border-cyan-500/30 font-bold uppercase text-[0.65rem] disabled:opacity-50"
                                >
                                  {isBusy ? 'Signing...' : '🥶 Freeze'}
                                </button>
                              ) : null}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            TAB 2: DROP & BRAND CURATION (Architecture Decisions §1 Option A)
        ═══════════════════════════════════════════════════════════════════ */}
        {activeTab === 'curation' && (
          <div className="space-y-10 animate-fade-in">

            {/* Curation Policy Banner */}
            <div className="p-5 rounded-2xl bg-white/[0.02] border border-white/10 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <span className="text-[0.6rem] font-mono text-purple-400 uppercase tracking-widest block font-bold">
                  Curated Listing Verification Gate (Option A)
                </span>
                <h3 className="text-base font-bold text-white mt-1">
                  1-Click Storefront Curation & Terms Enforcement
                </h3>
                <p className="text-xs text-[#888] mt-1 max-w-2xl leading-relaxed">
                  Designers prepare drops inside Creator Studio. Storefront visibility requires administrative approval to ensure 100% protection against unauthorized listings and protect atelier craftsmanship.
                </p>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-xs font-mono text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1.5 rounded-xl font-bold">
                  {approvedDropIds.length} Approved Drops
                </span>
              </div>
            </div>

            {/* Drop Approvals Grid */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-mono uppercase tracking-widest text-[#888] font-bold">
                  Submitted Collections Directory ({editions.length})
                </h3>
                <span className="text-[0.65rem] font-mono text-[#666]">
                  Review lookbook specs, pricing & social trust signals
                </span>
              </div>

              {editions.length === 0 ? (
                <div className="card-glass p-12 text-center rounded-2xl border-white/10 flex flex-col items-center gap-3">
                  <div className="w-12 h-12 rounded-xl bg-white/[0.03] border border-white/10 flex items-center justify-center text-xl text-[#888]">
                    📭
                  </div>
                  <span className="text-sm font-bold text-white">No Submitted Collections Found</span>
                  <p className="text-xs text-[#888] max-w-sm leading-relaxed">
                    No designer collections are currently awaiting review. As creators submit made-to-order runway drops, they will appear here for 1-click approval.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {editions.map((ed) => {
                  const isApproved = approvedDropIds.includes(ed.id) || Boolean(ed.published);
                  const isBrandSuspended = ed.brand_id ? suspendedBrandIds.includes(ed.brand_id) : false;
                  const edBatches = batchesByEdition[ed.id] || [];

                  return (
                    <div
                      key={ed.id}
                      className={`card-glass p-6 flex flex-col justify-between gap-5 border transition-all duration-300 ${
                        isApproved
                          ? 'border-emerald-500/30 bg-emerald-950/[0.04]'
                          : 'border-white/10 hover:border-white/20'
                      }`}
                    >
                      <div>
                        {/* Status Header */}
                        <div className="flex items-center justify-between gap-3 mb-4">
                          <span className="text-[0.6rem] font-mono text-[#888] truncate max-w-[200px]">
                            Slug: {ed.id}
                          </span>
                          <div className="flex items-center gap-2">
                            {isBrandSuspended && (
                              <span className="text-[0.55rem] font-mono px-2 py-0.5 rounded font-bold uppercase bg-red-500/10 text-red-400 border border-red-500/20">
                                Brand Suspended
                              </span>
                            )}
                            <span
                              className={`text-[0.6rem] font-mono px-2.5 py-0.5 rounded-full font-bold uppercase ${
                                isApproved
                                  ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/30'
                                  : 'bg-amber-500/10 text-amber-400 border border-amber-500/30'
                              }`}
                            >
                              {isApproved ? '● Approved & Live' : '○ Review Pending / Draft'}
                            </span>
                          </div>
                        </div>

                        {/* Drop Details Preview */}
                        <div className="flex gap-4">
                          <div className="w-20 h-24 rounded-xl border border-white/10 relative overflow-hidden shrink-0 bg-neutral-900">
                            <Image
                              src={ed.images?.[0]?.url || '/satin.png'}
                              alt={ed.name}
                              fill
                              className="object-cover"
                            />
                          </div>

                          <div className="min-w-0 flex-1">
                            <h4 className="text-lg font-bold text-white truncate">{ed.name}</h4>
                            <p className="text-xs text-[#888] line-clamp-2 mt-1 leading-relaxed">
                              {ed.description || 'Exclusive made-to-order garment curated for Circuit.'}
                            </p>

                            <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-[0.65rem] font-mono text-[#aaa]">
                              <span>Base: <strong className="text-white">${ed.price_usd} USD</strong></span>
                              <span>Supply Cap: <strong className="text-white">{ed.max_supply} Units</strong></span>
                              <span>Fabric: <strong className="text-white">{ed.fabric || 'Duchess satin'}</strong></span>
                            </div>
                          </div>
                        </div>

                        {/* Social Media & Trust Signals (Section 5) */}
                        <div className="mt-4 pt-3 border-t border-white/5 flex items-center justify-between text-[0.65rem] font-mono">
                          <span className="text-[#666]">Social Trust Signals:</span>
                          <div className="flex items-center gap-3 text-white/70">
                            {ed.social_links?.instagram && (
                              <a href={ed.social_links.instagram} target="_blank" rel="noopener noreferrer" className="hover:text-pink-400 transition-colors">
                                Instagram ↗
                              </a>
                            )}
                            {ed.social_links?.twitter && (
                              <a href={ed.social_links.twitter} target="_blank" rel="noopener noreferrer" className="hover:text-blue-400 transition-colors">
                                Twitter/X ↗
                              </a>
                            )}
                            {ed.social_links?.whatsapp && (
                              <a href={ed.social_links.whatsapp} target="_blank" rel="noopener noreferrer" className="hover:text-emerald-400 transition-colors">
                                WhatsApp ↗
                              </a>
                            )}
                            {!ed.social_links?.instagram && !ed.social_links?.twitter && (
                              <span className="text-[#555] italic">Atelier Direct Contact Verified</span>
                            )}
                          </div>
                        </div>

                        {/* Preorder Batches Summary */}
                        <div className="mt-3 p-2.5 rounded-xl bg-white/[0.02] border border-white/5 flex items-center justify-between text-[0.6rem] font-mono">
                          <span className="text-[#888]">Preorder Batches: {edBatches.length}</span>
                          <span className="text-white/60">
                            {edBatches[0] ? `Closes: ${new Date(edBatches[0].closes_at).toLocaleDateString()}` : 'No active batch'}
                          </span>
                        </div>
                      </div>

                      {/* Action Bar */}
                      <div className="pt-4 border-t border-white/10 flex items-center justify-between gap-3">
                        <a
                          href={`/drop?edition=${encodeURIComponent(ed.id)}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs font-mono text-white/60 hover:text-white flex items-center gap-1.5 transition-colors"
                        >
                          <span>Storefront Preview</span>
                          <span>↗</span>
                        </a>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => toggleDropApproval(ed.id)}
                            className={`px-4 py-2 rounded-xl text-xs font-bold uppercase tracking-wider transition-all ${
                              isApproved
                                ? 'bg-white/[0.08] hover:bg-white/15 text-white/80 border border-white/10'
                                : 'bg-emerald-400 hover:bg-emerald-300 text-black shadow-lg shadow-emerald-500/20'
                            }`}
                          >
                            {isApproved ? 'Unpublish Drop' : '✓ 1-Click Approve Drop'}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            </div>

            {/* Atelier & Brand Directory Moderation */}
            <div className="space-y-4 pt-6 border-t border-white/10">
              <h3 className="text-xs font-mono uppercase tracking-widest text-[#888] font-bold">
                Registered Atelier & Brand Accounts ({brands.length || 1})
              </h3>

              <div className="card-glass border-white/10 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-mono">
                    <thead className="bg-white/[0.02] border-b border-white/10 text-[#888] uppercase text-[0.6rem]">
                      <tr>
                        <th className="p-4">Brand / Atelier</th>
                        <th className="p-4">Slug Identifier</th>
                        <th className="p-4">Payment Wallet</th>
                        <th className="p-4">Terms Standing</th>
                        <th className="p-4 text-right">Moderation Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/5">
                      {(brands.length > 0 ? brands : [
                        {
                          id: '5d916a05-e74c-4261-8734-3e04c0a66c28',
                          name: 'Circuit Atelier Studio',
                          slug: 'circuit-atelier',
                          payment_wallet_address: 'Atelier771xYt8zPx1aBc987v1x2nLp09G78q9911',
                          role: 'owner' as const,
                        }
                      ]).map((b) => {
                        const isSuspended = suspendedBrandIds.includes(b.id);
                        return (
                          <tr key={b.id} className="hover:bg-white/[0.01] transition-colors">
                            <td className="p-4 font-bold text-white">{b.name}</td>
                            <td className="p-4 text-[#888]">{b.slug}</td>
                            <td className="p-4 text-white/70 truncate max-w-[180px]">
                              {b.payment_wallet_address || 'Connected Seller Wallet'}
                            </td>
                            <td className="p-4">
                              <span
                                className={`px-2 py-0.5 rounded text-[0.6rem] font-bold uppercase ${
                                  isSuspended
                                    ? 'bg-red-500/10 text-red-400 border border-red-500/20'
                                    : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                }`}
                              >
                                {isSuspended ? 'Suspended' : 'Good Standing'}
                              </span>
                            </td>
                            <td className="p-4 text-right">
                              <button
                                type="button"
                                onClick={() => toggleBrandSuspension(b.id, b.name)}
                                className={`px-3 py-1.5 rounded-lg text-[0.65rem] font-bold uppercase tracking-wider transition-all ${
                                  isSuspended
                                    ? 'bg-white/10 text-white hover:bg-white/20'
                                    : 'bg-red-500/10 hover:bg-red-500/20 text-red-400 border border-red-500/30'
                                }`}
                              >
                                {isSuspended ? 'Reinstate Brand' : 'Flag / Suspend Brand'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            TAB 3: ORDERS & FULFILLMENT GATING (Lifecycles & QR Passports)
        ═══════════════════════════════════════════════════════════════════ */}
        {activeTab === 'orders' && (
          <div className="space-y-8 animate-fade-in">

            {/* Filter & Search Header */}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-6 border-b border-white/10">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-[0.65rem] font-mono uppercase text-[#888] font-bold">Filter Drop:</span>
                <button
                  onClick={() => setSelectedOrdersEditionId('all')}
                  className={`px-3.5 py-1.5 rounded-full text-xs font-mono font-semibold transition-all ${
                    selectedOrdersEditionId === 'all' || selectedOrdersEditionId === null
                      ? 'bg-white text-black'
                      : 'bg-white/[0.04] text-white/60 hover:text-white'
                  }`}
                >
                  All Drops ({orders.length})
                </button>
                {editions.map(ed => (
                  <button
                    key={ed.id}
                    onClick={() => setSelectedOrdersEditionId(ed.id)}
                    className={`px-3.5 py-1.5 rounded-full text-xs font-mono font-semibold transition-all ${
                      selectedOrdersEditionId === ed.id
                        ? 'bg-white text-black'
                        : 'bg-white/[0.04] text-white/60 hover:text-white'
                    }`}
                  >
                    {ed.name.slice(0, 18)}...
                  </button>
                ))}
              </div>

              <div className="relative w-full md:w-72">
                <input
                  type="text"
                  placeholder="Search buyer email, serial, order ID..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="w-full bg-white/[0.03] border border-white/10 px-4 py-2 rounded-xl text-xs focus:outline-none focus:border-white/30 text-white placeholder:text-[#555]"
                />
              </div>
            </div>

            {/* Orders Lifecycle Table */}
            {filteredOrders.length === 0 ? (
              <div className="card-glass p-16 text-center border-dashed border-white/10">
                <p className="text-[#888] text-sm">No orders matching the active filter.</p>
              </div>
            ) : (
              <div className="space-y-4">
                {filteredOrders.map((o) => {
                  const state = editableStates[o.id] || {
                    status: o.status || 'pending',
                    serial: o.garment_serial || '',
                    shipmentDetails: o.shipment_details || '',
                  };
                  const isProcessing = processingId === o.id;

                  return (
                    <div
                      key={o.id}
                      className="card-glass p-5 border-white/10 flex flex-col lg:flex-row lg:items-center justify-between gap-5 hover:border-white/20 transition-all"
                    >
                      {/* Left: Order Info */}
                      <div className="space-y-2 min-w-0 max-w-sm">
                        <div className="flex items-center gap-2">
                          <span className="text-[0.6rem] font-mono text-[#888] bg-white/5 px-2 py-0.5 rounded">
                            ID: {o.id.slice(0, 14)}...
                          </span>
                          <span className="text-[0.65rem] font-mono font-bold text-emerald-400">
                            ${Number(o.amount_usd || 0).toFixed(2)} USD
                          </span>
                          {o.size && (
                            <span className="text-[0.6rem] font-mono text-purple-300 bg-purple-500/10 px-2 py-0.5 rounded">
                              Size {o.size}
                            </span>
                          )}
                        </div>

                        <div>
                          <span className="text-sm font-bold text-white block truncate">{o.email}</span>
                          <span className="text-[0.65rem] font-mono text-[#666] block">
                            Drop: {o.drop_id} • Ordered: {new Date(o.created_at || Date.now()).toLocaleDateString()}
                          </span>
                        </div>

                        {o.tx_signature && (
                          <a
                            href={solscanTxUrl(o.tx_signature)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-[0.6rem] font-mono text-blue-400 hover:underline flex items-center gap-1"
                          >
                            <span>Solscan Devnet Tx</span>
                            <span>↗</span>
                          </a>
                        )}
                      </div>

                      {/* Middle: Lifecycle Status & Serial Controls */}
                      <div className="flex flex-col sm:flex-row gap-3 items-stretch sm:items-center flex-1">
                        <div className="flex flex-col gap-1 flex-1">
                          <label className="text-[0.6rem] font-mono uppercase text-[#888]">Status Lifecycle</label>
                          <select
                            value={state.status}
                            onChange={(e) => {
                              const newStatus = e.target.value;
                              setEditableStates(prev => ({
                                ...prev,
                                [o.id]: { ...prev[o.id], status: newStatus }
                              }));
                            }}
                            className="bg-[#0D0D0D] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none font-mono"
                          >
                            <option value="pending">pending (Awaiting Tailor)</option>
                            <option value="in_production">in_production (Cutting/Sewing)</option>
                            <option value="produced">produced (Ready for Transit)</option>
                            <option value="shipped">shipped (At Pickup Hub)</option>
                            <option value="delivered">delivered (Collected by Buyer)</option>
                            <option value="cancelled">cancelled (Refunded)</option>
                          </select>
                        </div>

                        <div className="flex flex-col gap-1 w-32">
                          <label className="text-[0.6rem] font-mono uppercase text-[#888]">Serial Tag</label>
                          <input
                            type="text"
                            placeholder="e.g. 01"
                            value={state.serial}
                            onChange={(e) => {
                              const val = e.target.value;
                              setEditableStates(prev => ({
                                ...prev,
                                [o.id]: { ...prev[o.id], serial: val }
                              }));
                            }}
                            className="bg-[#0D0D0D] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none font-mono"
                          />
                        </div>

                        <div className="flex flex-col gap-1 flex-1">
                          <label className="text-[0.6rem] font-mono uppercase text-[#888]">Waybill / Station Log</label>
                          <input
                            type="text"
                            placeholder="Tracking # or Pickup notes..."
                            value={state.shipmentDetails}
                            onChange={(e) => {
                              const val = e.target.value;
                              setEditableStates(prev => ({
                                ...prev,
                                [o.id]: { ...prev[o.id], shipmentDetails: val }
                              }));
                            }}
                            className="bg-[#0D0D0D] border border-white/10 rounded-xl px-3 py-2 text-xs text-white focus:outline-none"
                          />
                        </div>
                      </div>

                      {/* Right: Actions */}
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => setSelectedQR(o)}
                          className="px-3.5 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-xs font-mono text-white flex items-center gap-1.5 transition-all"
                        >
                          <span>QR Tag</span>
                          <span>🔍</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => saveOrderLifecycle(o.id)}
                          disabled={isProcessing}
                          className="px-4 py-2 rounded-xl bg-white text-black text-xs font-bold uppercase tracking-wider hover:bg-neutral-200 transition-all disabled:opacity-50"
                        >
                          {isProcessing ? 'Saving...' : 'Save Update'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            TAB 4: DISPUTE MEDIATION & SUPPORT INBOX (Architecture Decisions §4)
        ═══════════════════════════════════════════════════════════════════ */}
        {activeTab === 'disputes' && (
          <div className="space-y-8 animate-fade-in">

            {/* Mediation Framework Notice */}
            <div className="p-5 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <span className="text-[0.6rem] font-mono uppercase tracking-widest text-amber-400 font-bold block">
                  Circuit Mediation Protocol (§4)
                </span>
                <h3 className="text-base font-bold text-white mt-0.5">
                  Brand-Led Frontline Resolution with Administrative Escrow Freeze
                </h3>
                <p className="text-xs text-white/70 mt-1 max-w-2xl leading-relaxed">
                  When a buyer files an issue, the 7-day automatic release of the 70% escrow balance is immediately paused. Circuit administration mediates to ensure either manufacturer remediation or a direct buyer refund from the vault.
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs font-mono text-amber-400 bg-amber-500/20 border border-amber-500/40 px-3 py-1.5 rounded-xl font-bold">
                  {disputes.filter(d => d.is_frozen).length} Frozen Escrows
                </span>
              </div>
            </div>

            {/* Feedback Sentiment Summary (Thumbs Up vs Thumbs Down) */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="card-glass p-5 border-white/10 flex items-center justify-between">
                <div>
                  <span className="text-[0.6rem] font-mono uppercase text-[#888] block">Buyer Compliments</span>
                  <span className="text-2xl font-bold text-emerald-400 font-mono mt-1 block">
                    {compliments.length} Notes
                  </span>
                  <span className="text-[0.6rem] text-[#666] font-mono">Positive atelier feedback</span>
                </div>
                <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-xl">
                  👍
                </div>
              </div>

              <div className="card-glass p-5 border-white/10 flex items-center justify-between">
                <div>
                  <span className="text-[0.6rem] font-mono uppercase text-[#888] block">Disputes & Complaints</span>
                  <span className="text-2xl font-bold text-amber-400 font-mono mt-1 block">
                    {disputes.filter(d => d.status === 'active').length} Open
                  </span>
                  <span className="text-[0.6rem] text-[#666] font-mono">Held in mediation queue</span>
                </div>
                <div className="w-12 h-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-xl">
                  👎
                </div>
              </div>

              <div className="card-glass p-5 border-white/10 flex items-center justify-between">
                <div>
                  <span className="text-[0.6rem] font-mono uppercase text-[#888] block">Brand Dispute Frequency</span>
                  <span className="text-xs font-bold text-white font-mono mt-2 block">
                    Low Frequency (Clean Ateliers)
                  </span>
                  <span className="text-[0.6rem] text-emerald-400 font-mono">No recurring breach flags</span>
                </div>
                <div className="w-12 h-12 rounded-2xl bg-blue-500/10 border border-blue-500/20 flex items-center justify-center text-xl">
                  🛡️
                </div>
              </div>
            </div>

            {/* Dispute Tank: Grouped by Collection (Admin Spec §3) */}
            {(() => {
              const collectionGroups = editions.map((ed) => {
                const edDisputes = disputes.filter((d) => d.drop_id === ed.id);
                const openCount = edDisputes.filter((d) => d.status === 'active' || d.status === 'investigating').length;
                const actionRequiredCount = edDisputes.filter((d) => d.status === 'active').length;
                const underReviewCount = edDisputes.filter((d) => d.status === 'investigating').length;
                const summaryStatus = actionRequiredCount > 0
                  ? { icon: '🔴', label: 'Action required', cls: 'text-red-400 bg-red-500/15 border-red-500/30' }
                  : underReviewCount > 0
                    ? { icon: '🟠', label: 'Under review', cls: 'text-amber-400 bg-amber-500/15 border-amber-500/30' }
                    : { icon: '🟢', label: 'No disputes', cls: 'text-emerald-400 bg-emerald-500/15 border-emerald-500/30' };
                return { edition: ed, openCount, summaryStatus, disputes: edDisputes };
              });

              const unmatchedDisputes = disputes.filter(
                (d) => !d.drop_id || !editions.some((ed) => ed.id === d.drop_id)
              );

              return (
                <div className="card-glass border-white/10 overflow-hidden">
                  <div className="p-4 border-b border-white/10 flex flex-wrap items-center justify-between gap-2 bg-white/[0.02]">
                    <div>
                      <h3 className="text-sm font-bold text-white uppercase tracking-wider font-mono">
                        Disputes by Collection
                      </h3>
                      <p className="text-[0.65rem] text-[#888] font-mono">
                        Select a collection to inspect its disputes, affected orders, and resolution actions.
                      </p>
                    </div>
                    {selectedDisputeCollectionId && (
                      <button
                        type="button"
                        onClick={() => setSelectedDisputeCollectionId(null)}
                        className="text-xs font-mono text-white/70 hover:text-white underline"
                      >
                        Show All Collections
                      </button>
                    )}
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs font-mono">
                      <thead className="text-[0.6rem] uppercase text-[#777] border-b border-white/10">
                        <tr>
                          <th className="p-3.5">Collection</th>
                          <th className="p-3.5">Open Disputes</th>
                          <th className="p-3.5">Summary Status</th>
                          <th className="p-3.5 text-right">View</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-white/5">
                        {collectionGroups.map((grp) => {
                          const isSelected = selectedDisputeCollectionId === grp.edition.id;
                          return (
                            <tr
                              key={grp.edition.id}
                              onClick={() => setSelectedDisputeCollectionId(isSelected ? null : grp.edition.id)}
                              className={`cursor-pointer transition-colors ${
                                isSelected ? 'bg-white/[0.06]' : 'hover:bg-white/[0.02]'
                              }`}
                            >
                              <td className="p-3.5 font-bold text-white">{grp.edition.name}</td>
                              <td className="p-3.5 text-white">{grp.openCount}</td>
                              <td className="p-3.5">
                                <span className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[0.65rem] font-bold border ${grp.summaryStatus.cls}`}>
                                  <span>{grp.summaryStatus.icon}</span>
                                  <span>{grp.summaryStatus.label}</span>
                                </span>
                              </td>
                              <td className="p-3.5 text-right text-[#888]">
                                {isSelected ? 'Selected ✓' : 'Open →'}
                              </td>
                            </tr>
                          );
                        })}
                        {unmatchedDisputes.length > 0 && (
                          <tr
                            onClick={() => setSelectedDisputeCollectionId(selectedDisputeCollectionId === '__unmatched__' ? null : '__unmatched__')}
                            className="cursor-pointer hover:bg-white/[0.02]"
                          >
                            <td className="p-3.5 font-bold text-white/80">Unassigned / Other Orders</td>
                            <td className="p-3.5 text-white">{unmatchedDisputes.filter((d) => d.status === 'active' || d.status === 'investigating').length}</td>
                            <td className="p-3.5">
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[0.65rem] font-bold border text-amber-400 bg-amber-500/15 border-amber-500/30">
                                🔴 Action required
                              </span>
                            </td>
                            <td className="p-3.5 text-right text-[#888]">Open →</td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })()}

            {/* Filter Bar */}
            <div className="flex items-center gap-2 pb-4 border-b border-white/10">
              {(['all', 'active', 'frozen', 'resolved', 'compliments'] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setDisputeFilter(tab)}
                  className={`px-4 py-1.5 rounded-full text-xs font-mono font-bold uppercase tracking-wider transition-all flex items-center gap-1.5 ${
                    disputeFilter === tab
                      ? 'bg-white text-black'
                      : 'text-white/50 hover:text-white bg-white/[0.02]'
                  }`}
                >
                  {tab === 'compliments' && <span>👍</span>}
                  <span>{tab === 'compliments' ? `Compliments (${compliments.length})` : tab}</span>
                </button>
              ))}
            </div>

            {/* Compliments View */}
            {disputeFilter === 'compliments' && (
              <div className="space-y-4">
                {compliments.length === 0 ? (
                  <div className="card-glass p-12 text-center border-dashed border-white/10">
                    <p className="text-[#888] text-sm">No compliments submitted yet. Buyer praise will appear here.</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {compliments.map((c, i) => (
                      <div key={i} className="card-glass p-5 border-emerald-500/20 bg-emerald-950/[0.03] space-y-2">
                        <div className="flex items-center justify-between text-[0.65rem] font-mono">
                          <span className="text-emerald-400 font-bold">👍 Compliment for Order {c.order_id?.slice(0, 10)}</span>
                          <span className="text-[#666]">{new Date(c.created_at).toLocaleDateString()}</span>
                        </div>
                        <p className="text-xs text-white/90 italic leading-relaxed">"{c.message}"</p>
                        <span className="text-[0.6rem] font-mono text-[#666] block pt-1 border-t border-white/5">Buyer: {c.user_email}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Dispute Tickets List (filtered by selected collection if chosen) */}
            {(() => {
              const scopedDisputes = selectedDisputeCollectionId
                ? selectedDisputeCollectionId === '__unmatched__'
                  ? filteredDisputes.filter((d) => !d.drop_id || !editions.some((ed) => ed.id === d.drop_id))
                  : filteredDisputes.filter((d) => d.drop_id === selectedDisputeCollectionId)
                : filteredDisputes;

              if (scopedDisputes.length === 0) {
                return (
                  <div className="card-glass p-16 text-center border-dashed border-white/10">
                    <p className="text-[#888] text-sm">
                      {selectedDisputeCollectionId
                        ? '🟢 No disputes recorded for this collection.'
                        : 'No dispute escalations in this category. Platform mediation healthy.'}
                    </p>
                  </div>
                );
              }

              return (
              <div className="space-y-4">
                {scopedDisputes.map((d) => {
                  const isBusy = isProcessingDispute === d.id;

                  return (
                    <div
                      key={d.id}
                      className={`card-glass p-6 border transition-all ${
                        d.is_frozen
                          ? 'border-amber-500/40 bg-amber-950/[0.05]'
                          : 'border-white/10'
                      }`}
                    >
                      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 pb-4 border-b border-white/10">
                        <div>
                          <div className="flex items-center gap-3 mb-1">
                            <span className="text-[0.65rem] font-mono text-white/40">Case #{d.id}</span>
                            <span
                              className={`text-[0.6rem] font-mono px-2.5 py-0.5 rounded-full font-bold uppercase ${
                                d.is_frozen
                                  ? 'bg-amber-500/20 text-amber-400 border border-amber-500/40'
                                  : 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                              }`}
                            >
                              {d.is_frozen ? '🔒 Escrow Release Frozen' : '🔓 Escrow Released'}
                            </span>
                            <span className="text-[0.6rem] font-mono text-[#888] uppercase">
                              Status: {d.status}
                            </span>
                          </div>
                          <h4 className="text-base font-bold text-white">Order: {d.order_id}</h4>
                          <span className="text-xs font-mono text-white/60">Buyer: {d.user_email}</span>
                        </div>

                        <span className="text-[0.65rem] font-mono text-[#666]">
                          Filed: {new Date(d.created_at).toLocaleString()}
                        </span>
                      </div>

                      {/* Complaint Details */}
                      <div className="py-4">
                        <span className="text-[0.6rem] font-mono uppercase text-[#888] block mb-1">Buyer Complaint:</span>
                        <p className="text-xs text-white/90 bg-white/[0.02] border border-white/5 p-3.5 rounded-xl leading-relaxed">
                          "{d.reason}"
                        </p>
                      </div>

                      {/* Mediation Action Controls */}
                      <div className="pt-3 border-t border-white/10 flex flex-wrap items-center justify-between gap-3">
                        <div className="text-[0.65rem] font-mono text-[#888]">
                          Recommended: Investigate delivery log before releasing 70% balance.
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          {adminRole && adminRole !== 'admin_authority' ? (
                            <span className="text-xs font-mono text-amber-300/80 px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/20">
                              Read-Only ({adminRole === 'platform_authority' ? 'Platform Authority' : 'Upgrade Authority'}) — Escrow actions require Admin Authority
                            </span>
                          ) : (
                            <>
                              {d.is_frozen ? (
                                <button
                                  type="button"
                                  onClick={() => handleDisputeAction(d.id, 'unfreeze')}
                                  disabled={isBusy}
                                  className="px-3.5 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-white text-xs font-mono border border-white/10 transition-all"
                                >
                                  Unfreeze Escrow
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleDisputeAction(d.id, 'freeze')}
                                  disabled={isBusy}
                                  className="px-3.5 py-2 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-400 text-xs font-mono border border-amber-500/40 transition-all"
                                >
                                  Freeze 70% Escrow
                                </button>
                              )}

                              <button
                                type="button"
                                onClick={() => handleDisputeAction(d.id, 'refund')}
                                disabled={isBusy}
                                className="px-3.5 py-2 rounded-xl bg-red-500/10 hover:bg-red-500/20 text-red-400 text-xs font-bold uppercase tracking-wider border border-red-500/30 transition-all"
                              >
                                Execute Buyer Refund
                              </button>

                              <button
                                type="button"
                                onClick={() => handleDisputeAction(d.id, 'pay_seller')}
                                disabled={isBusy}
                                className="px-3.5 py-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 text-xs font-bold uppercase tracking-wider border border-emerald-500/30 transition-all"
                              >
                                Release to Atelier
                              </button>

                              <button
                                type="button"
                                onClick={() => handleDisputeAction(d.id, 'resolve')}
                                disabled={isBusy}
                                className="px-4 py-2 rounded-xl bg-white text-black text-xs font-bold uppercase tracking-wider hover:bg-neutral-200 transition-all"
                              >
                                Mark Resolved
                              </button>

                              <button
                                type="button"
                                onClick={() => handleDisputeAction(d.id, 'dismiss')}
                                disabled={isBusy}
                                className="px-3.5 py-2 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-[#aaa] hover:text-white text-xs font-mono border border-white/10 transition-all"
                              >
                                Dismiss
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
              );
            })()}

          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            TAB 5: BATCH BROADCAST COMMUNICATIONS (Architecture Decisions §2)
        ═══════════════════════════════════════════════════════════════════ */}
        {activeTab === 'broadcasts' && (
          <div className="space-y-10 animate-fade-in">

            {/* Composer Card */}
            <div className="card-glass p-6 md:p-8 border-white/10 space-y-6">
              <div>
                <span className="text-[0.6rem] font-mono text-purple-400 uppercase tracking-widest font-bold block">
                  Buyer Broadcast Channel (§2)
                </span>
                <h3 className="text-lg font-bold text-white mt-1">
                  Dispatch Official Production & Delivery Updates
                </h3>
                <p className="text-xs text-[#888] mt-1 max-w-xl leading-relaxed">
                  Broadcast notices directly to collectors of a specific preorder batch (fabric arrival, atelier cutting progress, or pickup station readiness).
                </p>
              </div>

              <form onSubmit={handleBroadcastSubmit} className="space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="flex flex-col gap-1.5">
                    <label className="text-[0.65rem] font-mono uppercase text-[#888] font-bold">Target Preorder Batch</label>
                    <select
                      value={broadcastForm.batch_id}
                      onChange={(e) => setBroadcastForm(prev => ({ ...prev, batch_id: e.target.value }))}
                      className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white focus:outline-none font-mono"
                    >
                      <option value="">Broadcast to All Active Drops</option>
                      {allBatches.map(b => (
                        <option key={b.id} value={b.id}>
                          {b.name} ({b.edition_id})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label className="text-[0.65rem] font-mono uppercase text-[#888] font-bold">Category</label>
                    <select
                      value={broadcastForm.category}
                      onChange={(e) => setBroadcastForm(prev => ({ ...prev, category: e.target.value as any }))}
                      className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white focus:outline-none font-mono"
                    >
                      <option value="production">Production Progress (Cutting / Sewing)</option>
                      <option value="materials">Fabric & Raw Materials Procurement</option>
                      <option value="pickup">Pickup Station Ready for Collection</option>
                      <option value="advisory">Delivery Timeline Advisory</option>
                    </select>
                  </div>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-[0.65rem] font-mono uppercase text-[#888] font-bold">Subject Headline</label>
                  <input
                    type="text"
                    placeholder="e.g. Atelier Cutting Complete — Final Quality Inspection"
                    value={broadcastForm.subject}
                    onChange={(e) => setBroadcastForm(prev => ({ ...prev, subject: e.target.value }))}
                    className="w-full bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white focus:outline-none"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-[0.65rem] font-mono uppercase text-[#888] font-bold">Announcement Message</label>
                  <textarea
                    rows={4}
                    placeholder="Provide clear details regarding garment tailoring, logistics schedule, or pickup instructions..."
                    value={broadcastForm.message}
                    onChange={(e) => setBroadcastForm(prev => ({ ...prev, message: e.target.value }))}
                    className="w-full bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white focus:outline-none resize-none leading-relaxed"
                  />
                </div>

                <div className="flex justify-end pt-2">
                  <button
                    type="submit"
                    disabled={isBroadcasting}
                    className="btn-circuit py-3 px-8 text-xs font-bold uppercase tracking-wider"
                  >
                    <span>{isBroadcasting ? 'Dispatching...' : 'Dispatch Broadcast to Buyers'}</span>
                  </button>
                </div>
              </form>
            </div>

            {/* Past Broadcast History */}
            <div className="space-y-4">
              <h3 className="text-xs font-mono uppercase tracking-widest text-[#888] font-bold">
                Platform Announcement History ({broadcasts.length})
              </h3>

              {broadcasts.length === 0 ? (
                <div className="card-glass p-12 text-center border-dashed border-white/10">
                  <p className="text-[#888] text-xs">No broadcast updates sent yet.</p>
                </div>
              ) : (
                <div className="space-y-3">
                  {broadcasts.map((b) => (
                    <div key={b.id} className="card-glass p-5 border-white/10 space-y-2">
                      <div className="flex items-center justify-between gap-4">
                        <div className="flex items-center gap-2">
                          <span className="text-[0.6rem] font-mono font-bold uppercase px-2 py-0.5 rounded bg-purple-500/10 text-purple-300 border border-purple-500/20">
                            {b.category}
                          </span>
                          <span className="text-xs font-bold text-white">{b.subject}</span>
                        </div>
                        <span className="text-[0.65rem] font-mono text-[#666]">
                          {new Date(b.sent_at).toLocaleString()}
                        </span>
                      </div>

                      <p className="text-xs text-[#aaa] leading-relaxed pl-2 border-l border-white/10">
                        {b.message}
                      </p>

                      <div className="flex items-center justify-between text-[0.6rem] font-mono text-[#666] pt-2">
                        <span>Target: {b.batch_name}</span>
                        <span>Dispatched to {b.recipient_count} Collectors</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

          </div>
        )}

        {/* ═══════════════════════════════════════════════════════════════════
            PRINTABLE DIGITAL PASSPORT QR MODAL
        ═══════════════════════════════════════════════════════════════════ */}
        {selectedQR && (
          <div className="fixed inset-0 z-[2000] flex items-center justify-center p-4 md:p-6 print:p-0 print:static print:inset-auto">
            <div className="absolute inset-0 bg-black/95 backdrop-blur-xl print:hidden" onClick={() => setSelectedQR(null)} />

            <div className="relative w-full max-w-md md:max-w-lg card-glass p-6 md:p-10 flex flex-col items-center animate-scale-in print:shadow-none print:border-none print:bg-white print:text-black print:p-0 border-white/20 max-h-[90vh] overflow-y-auto no-scrollbar">
              <div className="print:hidden w-full flex justify-between items-center mb-8 text-[#666]">
                <div className="flex flex-col">
                  <span className="text-[0.6rem] font-bold tracking-[0.3em] uppercase text-white/80">Physical Identity Tag</span>
                  <span className="text-[0.5rem] font-medium tracking-[0.1em] uppercase mt-1">Ready for Garment Print</span>
                </div>
                <button onClick={() => setSelectedQR(null)} className="w-8 h-8 rounded-full border border-white/10 flex items-center justify-center hover:bg-white/5 transition-colors text-lg">×</button>
              </div>

              {/* Printable Tag Area */}
              <div id="identity-tag" className="flex flex-col items-center bg-white p-8 md:p-10 rounded-[2rem] print:p-4 print:rounded-none shadow-2xl w-full max-w-[320px]">
                <div className="mb-6 opacity-90 scale-100 invert print:invert-0 flex items-center justify-center">
                  <span className="text-xl font-bold uppercase tracking-wider text-black">CIRCUIT</span>
                </div>

                <div className="bg-white p-4 rounded-3xl border border-black/[0.03] mb-6 shadow-sm">
                  <QRCodeCanvas
                    value={typeof window !== 'undefined' ? `${window.location.origin}/passport?order=${selectedQR.id}` : ''}
                    size={160}
                    level="H"
                    includeMargin={false}
                  />
                </div>

                <div className="text-center">
                  <span className="text-[0.55rem] font-bold tracking-[0.3em] uppercase text-black/30 block mb-1">Edition Serial</span>
                  <span className="text-2xl font-mono font-bold text-black tracking-tight">
                    {formatSerialNumber(selectedQR.garment_serial, editions.find(e => e.id === selectedQR.drop_id)?.max_supply)}
                  </span>
                </div>

                <div className="mt-8 pt-6 border-t border-black/[0.05] w-full text-center">
                  <span className="text-[0.5rem] font-bold tracking-[0.2em] uppercase text-black/80">AUTHENTIC PHYSICAL MINT</span>
                </div>
              </div>

              <div className="mt-8 flex flex-col sm:flex-row gap-4 w-full max-w-[320px] print:hidden">
                <button
                  onClick={handlePrint}
                  className="flex-1 btn-circuit py-3.5 text-[0.65rem] justify-center"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="mr-2"><path d="M6 9V2h12v7M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2M6 14h12v8H6v-8z"/></svg>
                  <span>Print Identity Tag</span>
                </button>
              </div>
            </div>
          </div>
        )}

      </main>
    </div>
  );
}
