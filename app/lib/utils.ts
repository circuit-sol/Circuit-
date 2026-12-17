/**
 * Circuit — Utility Functions
 */

import { SOLSCAN_BASE, CLUSTER } from './constants';
import { DEFAULT_SOL_MARKET_PRICE } from './price-service';

// ── Address Helpers ──────────────────────────────────────────────────

const ADDR_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz123456789';

export function genAddress(): string {
  let addr = '';
  for (let i = 0; i < 44; i++) addr += ADDR_CHARS[Math.floor(Math.random() * ADDR_CHARS.length)];
  return addr;
}

export function genSignature(): string {
  let sig = '';
  for (let i = 0; i < 88; i++) sig += ADDR_CHARS[Math.floor(Math.random() * ADDR_CHARS.length)];
  return sig;
}

export function truncateAddress(addr: string, start = 6, end = 4): string {
  if (!addr || addr.length < start + end + 3) return addr;
  return `${addr.slice(0, start)}...${addr.slice(-end)}`;
}

// ── Solscan & Solana Explorer URL Builders ───────────────────────────

const clusterSuffix = CLUSTER === 'mainnet-beta' || CLUSTER === 'mainnet' ? '' : `?cluster=${CLUSTER}`;

export function solscanTxUrl(sig: string): string {
  return `https://explorer.solana.com/tx/${sig}${clusterSuffix}`;
}

export function solanaExplorerTxUrl(sig: string): string {
  return `https://explorer.solana.com/tx/${sig}${clusterSuffix}`;
}

export function solscanAccountUrl(addr: string): string {
  return `https://explorer.solana.com/address/${addr}${clusterSuffix}`;
}

export function solanaExplorerAccountUrl(addr: string): string {
  return `https://explorer.solana.com/address/${addr}${clusterSuffix}`;
}

export function solscanTokenUrl(mint: string): string {
  return `https://explorer.solana.com/address/${mint}${clusterSuffix}`;
}

// ── Formatting ───────────────────────────────────────────────────────

export function formatUsd(amount: number | string | undefined | null, opts: { includeCode?: boolean; prefix?: string } = {}): string {
  const val = Number(amount || 0);
  const formatted = val.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const prefix = opts.prefix !== undefined ? opts.prefix : '$';
  const code = opts.includeCode ? ' USD' : '';
  return `${prefix}${formatted}${code}`;
}

export function formatSol(amount: number | string | undefined | null, maxDecimals = 3): string {
  const val = Number(amount || 0);
  if (!val || isNaN(val)) return '0';
  if (val < 0.001) {
    return Number(val.toFixed(4)).toString();
  }
  return Number(val.toFixed(maxDecimals)).toString();
}

export interface PricingResolution {
  unitUsd: number;
  totalUsd: number;
  unitSol: number;
  totalSol: number;
  unitUsdFormatted: string;
  totalUsdFormatted: string;
  unitSolFormatted: string;
  totalSolFormatted: string;
}

export function resolvePricing(params: {
  editionPriceUsd?: number | string | null;
  batchLamports?: string | number | null;
  quantity?: number;
  selectedSize?: string;
  pricesBySize?: Record<string, number | string>;
  solRateUsd?: number | null;
  extraUsd?: number | null;
}): PricingResolution {
  const {
    editionPriceUsd,
    batchLamports,
    quantity = 1,
    selectedSize,
    pricesBySize,
    solRateUsd,
    extraUsd,
  } = params;

  // 1. Resolve unit USD price: check variable size pricing first, then base edition price
  let unitUsd = 0;
  if (selectedSize && pricesBySize && pricesBySize[selectedSize] !== undefined && Number(pricesBySize[selectedSize]) > 0) {
    unitUsd = Number(pricesBySize[selectedSize]);
  } else if (editionPriceUsd !== undefined && editionPriceUsd !== null && Number(editionPriceUsd) > 0) {
    unitUsd = Number(editionPriceUsd);
  }

  // 2. Resolve unit SOL: use on-chain batch lamports if available; else derive using reference/live rate
  const referenceSolRate = (solRateUsd && solRateUsd > 0) ? solRateUsd : DEFAULT_SOL_MARKET_PRICE;
  let unitSol = 0;

  if (batchLamports) {
    unitSol = Number(BigInt(batchLamports)) / 1e9;
    // If unitUsd was not set on the edition, derive it from batch lamports
    if (unitUsd === 0) {
      unitUsd = Number((unitSol * referenceSolRate).toFixed(2));
    }
  } else if (unitUsd > 0) {
    unitSol = Number((unitUsd / referenceSolRate).toFixed(3));
  }

  const safeQuantity = Math.max(1, quantity || 1);
  const extra = Math.max(0, Number(extraUsd) || 0);
  const totalUsd = Number(((unitUsd * safeQuantity) + extra).toFixed(2));
  const extraSol = extra > 0 ? Number((extra / referenceSolRate).toFixed(4)) : 0;
  const totalSol = Number(((unitSol * safeQuantity) + extraSol).toFixed(4));

  return {
    unitUsd,
    totalUsd,
    unitSol,
    totalSol,
    unitUsdFormatted: formatUsd(unitUsd, { includeCode: true }),
    totalUsdFormatted: formatUsd(totalUsd, { includeCode: true }),
    unitSolFormatted: formatSol(unitSol),
    totalSolFormatted: formatSol(totalSol),
  };
}

export function formatEdition(n: number, total: number): string {
  return `${String(n).padStart(2, '0')} of ${total}`;
}

export function formatSerialNumber(serial: string | number | undefined, maxSupply: number | undefined): string {
  if (serial === undefined || serial === null || serial === '') return 'Pending';
  const supply = maxSupply || 50;
  const parsed = typeof serial === 'number' ? serial : parseInt(String(serial), 10);
  if (!isNaN(parsed) && parsed > 0) {
    return `#${String(parsed).padStart(2, '0')} of ${supply}`;
  }
  return `#${serial} of ${supply}`;
}

export interface OrderLike {
  garment_serial?: string;
  order_number?: number;
  drop_id?: string;
  batch_id?: string;
  created_at?: string;
  purchased_at?: string;
  [key: string]: any;
}

export function resolveUniqueOrderSerials<T extends OrderLike>(orders: T[]): T[] {
  if (!orders || orders.length === 0) return orders;

  // Group by edition/drop (serial counters are scoped per edition on the backend)
  const byDrop = new Map<string, T[]>();
  orders.forEach((ord) => {
    const dropKey = ord.edition_id || ord.drop_id || ord.batch_id || 'default';
    if (!byDrop.has(dropKey)) byDrop.set(dropKey, []);
    byDrop.get(dropKey)!.push(ord);
  });

  byDrop.forEach((dropOrders) => {
    // 1. Sort chronologically (oldest first) so established prior purchases retain their serials
    dropOrders.sort((a, b) => {
      const tA = new Date(a.purchased_at || a.created_at || 0).getTime();
      const tB = new Date(b.purchased_at || b.created_at || 0).getTime();
      const validA = isNaN(tA) ? 0 : tA;
      const validB = isNaN(tB) ? 0 : tB;
      return validA - validB;
    });

    const usedSerials = new Set<number>();
    const pendingOrders: T[] = [];

    // 2. Preserve backend-assigned garment_serial values verbatim (including cancelled orders,
    //    whose serials are permanently retired and must never be reused by later orders).
    dropOrders.forEach((o) => {
      const hasBackendSerial = o.garment_serial !== undefined && o.garment_serial !== null && o.garment_serial !== '';
      const existing = hasBackendSerial ? o.garment_serial : o.order_number;
      const parsed = existing !== undefined && existing !== null && existing !== '' ? parseInt(String(existing), 10) : NaN;

      // Also reserve every unit serial in multi-unit orders
      if (Array.isArray(o.garments)) {
        o.garments.forEach((g: any) => {
          const gs = parseInt(String(g?.garment_serial ?? ''), 10);
          if (!isNaN(gs) && gs > 0) usedSerials.add(gs);
        });
      }

      if (!isNaN(parsed) && parsed > 0 && (hasBackendSerial || !usedSerials.has(parsed))) {
        const qty = Math.max(1, Number(o.quantity) || 1);
        for (let i = 0; i < qty; i++) usedSerials.add(parsed + i);
        o.garment_serial = String(parsed);
        o.order_number = parsed;
      } else {
        // Only legacy/offline orders with no backend serial fall back to local numbering
        o.garment_serial = undefined;
        o.order_number = undefined;
        pendingOrders.push(o);
      }
    });

    // 3. Assign monotonic fallback serials strictly AFTER the highest known serial
    //    so we never fill gaps left by cancelled orders.
    let nextCandidate = usedSerials.size > 0 ? Math.max(...Array.from(usedSerials)) + 1 : 1;
    pendingOrders.forEach((o) => {
      const qty = Math.max(1, Number(o.quantity) || 1);
      o.garment_serial = String(nextCandidate);
      o.order_number = nextCandidate;
      for (let i = 0; i < qty; i++) usedSerials.add(nextCandidate + i);
      nextCandidate += qty;
    });
  });

  return orders;
}

export function formatRoyalty(bps: number): string {
  return `${bps / 100}%`;
}

export function formatDate(date?: Date): string {
  const d = date || new Date();
  return d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

// ── Delay ────────────────────────────────────────────────────────────

export function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

export function randomDelay(min = 800, max = 2000): Promise<void> {
  return delay(min + Math.random() * (max - min));
}

// ── Multi-Unit Size Encoding / Decoding ──────────────────────────────

const SIZE_TO_CODE: Record<string, string> = {
  'Extra Small': 'XS',
  'Small': 'S',
  'Medium': 'M',
  'Large': 'L',
  'Extra Large': 'XL',
  'XXL': 'XXL',
  'XS': 'XS',
  'S': 'S',
  'M': 'M',
  'L': 'L',
  'XL': 'XL',
};

const CODE_TO_SIZE: Record<string, string> = {
  XS: 'Extra Small',
  S: 'Small',
  M: 'Medium',
  L: 'Large',
  XL: 'Extra Large',
  XXL: 'XXL',
};

/**
 * Encodes an array of per-unit sizes into a backend-safe string matching /^[A-Za-z0-9 _-]{1,32}$/.
 * - Single unit or all identical sizes -> returns the full size name (e.g. "Medium").
 * - Mixed sizes -> returns compact dash-separated codes (e.g. "S-M-L"), or run-length encoded
 *   (e.g. "2S-3M-1L") if more than 32 characters.
 */
export function encodeUnitSizes(sizes: string[]): string {
  if (!sizes || sizes.length === 0) return 'Medium';
  const unique = Array.from(new Set(sizes));
  if (unique.length === 1) return unique[0];

  const codes = sizes.map((s) => SIZE_TO_CODE[s] || s.replace(/[^A-Za-z0-9]/g, '').slice(0, 4) || 'M');
  const joined = codes.join('-');
  if (joined.length <= 32) return joined;

  const counts: Record<string, number> = {};
  codes.forEach((c) => {
    counts[c] = (counts[c] || 0) + 1;
  });
  return Object.entries(counts)
    .map(([code, n]) => `${n}${code}`)
    .join('-')
    .slice(0, 32);
}

/**
 * Decodes a stored size string (e.g. "Medium", "S-M-L", or "2S-1L") into an array of
 * per-unit human-readable sizes of length `quantity`.
 */
export function decodeUnitSizes(sizeStr: string | null | undefined, quantity = 1): string[] {
  const qty = Math.max(1, Number(quantity) || 1);
  const raw = (sizeStr || 'Medium').trim();
  if (!raw) return Array(qty).fill('Medium');

  if (SIZE_TO_CODE[raw] && !raw.includes('-')) {
    const label = CODE_TO_SIZE[raw.toUpperCase()] || raw;
    return Array(qty).fill(label);
  }

  if (raw.includes('-')) {
    const tokens = raw.split('-').filter(Boolean);
    const expanded: string[] = [];
    for (const token of tokens) {
      const rle = token.match(/^(\d+)([A-Za-z]+)$/);
      if (rle) {
        const count = parseInt(rle[1], 10);
        const label = CODE_TO_SIZE[rle[2].toUpperCase()] || rle[2];
        for (let i = 0; i < count; i++) expanded.push(label);
      } else {
        expanded.push(CODE_TO_SIZE[token.toUpperCase()] || token);
      }
    }
    if (expanded.length >= qty) return expanded.slice(0, qty);
    if (expanded.length > 0) {
      while (expanded.length < qty) expanded.push(expanded[expanded.length - 1]);
      return expanded;
    }
  }

  return Array(qty).fill(raw);
}
