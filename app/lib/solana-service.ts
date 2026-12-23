/**
 * ═══════════════════════════════════════════════════════════════════════
 * Circuit — Solana Service Layer (TypeScript)
 * ═══════════════════════════════════════════════════════════════════════
 *
 * Clean separation between UI and blockchain logic.
 * In SIMULATION mode, realistic mock data is returned with latency.
 * When disabled, stubs are ready for Anchor RPC replacement.
 *
 * Source of Truth: Circuit-/INTEGRATION.md & programs/circuit-escrow
 *
 * Current V2 PDA Seeds:
 *   Batch Vault:   ["batch-vault", batchPubkey]
 *   Order Receipt: ["order", vaultPubkey, orderIdUUID]
 *   Circuit Config: ["circuit-config"]
 *   Drop/Batch:    ["batch", batchId] / ["drop", dropId]
 * ═══════════════════════════════════════════════════════════════════════
 */

import {
  SIMULATION_MODE,
  ESCROW_PROGRAM_ID,
  DROPS_PROGRAM_ID,
  GARMENT_MINT,
  DROP_ID,
  DESIGNER_PUBKEY,
  PRICE_SOL,
  MAX_SUPPLY,
  PRODUCTION_DATE,
  FABRIC,
  HEADPIECE,
  EMBROIDERY,
  BRAND,
  DEMO_START_COUNT,
  RPC_ENDPOINT,
  CLUSTER,
} from './constants';



import { Connection, clusterApiUrl, PublicKey, Transaction } from '@solana/web3.js';
import { Program, AnchorProvider, type Idl } from '@coral-xyz/anchor';
import * as backendApi from './backendApi';
import { createUmi } from '@metaplex-foundation/umi-bundle-defaults';
import { mplTokenMetadata, fetchDigitalAsset } from '@metaplex-foundation/mpl-token-metadata';
import { publicKey as umiPublicKey } from '@metaplex-foundation/umi';

import {
  solscanTxUrl,
  solscanTokenUrl,
} from './utils';

// ── Types ────────────────────────────────────────────────────────────

export interface EscrowResult {
  success: boolean;
  orderNumber: number;
  currentCount: number;
  maxSupply: number;
  txSignature: string;
  escrowPDA: string;
  solscanUrl: string;
}

export interface OrderResult {
  success: boolean;
  orderNumber: number;
  currentCount: number;
  maxSupply: number;
  txSignature: string;
}

export interface DeliveryResult {
  success: boolean;
  txSignature: string;
  fundsReleased: number;
  designerAddress: string;
  solscanUrl: string;
}

export interface DropData {
  dropId: string;
  maxSupply: number;
  currentCount: number;
  active: boolean;
  designerPubkey: string;
}

export interface EscrowStatus {
  buyer: string;
  designer: string;
  amount: number;
  delivered: boolean;
  dropId: string;
}

export interface PassportData {
  garmentName: string;
  edition: string;
  dropId: string;
  productionDate: string;
  fabric: string;
  cap: string;
  embroidery: string;
  owner: string;

  creator: string;
  symbol: string;
  royaltyBps: number;
  royaltyPercent: string;
  mintAddress: string;
  isMutable: boolean;
  standard: string;
  solscanUrl: string;
}

export interface CircuitError {
  code: string;
  errorCode?: number;
  message: string;
  program?: string;
}

// ── Anchor IDLs (minimal — read-only account fetching) ───────────────

const DROPS_IDL = {
  address:      DROPS_PROGRAM_ID,
  metadata:     { name: 'circuit_drops', version: '0.1.0', spec: '0.1.0' },
  instructions: [{
    name:          'register_order',
    discriminator: [92, 37, 29, 46, 77, 250, 219, 6],
    accounts: [
      { name: 'authority',   signer: true              },
      { name: 'drop_account', writable: true            },
    ],
    args: [],
  }],
  accounts:     [{ name: 'DropAccount', discriminator: [173, 242, 121, 245, 229, 150, 14, 87] }],
  types: [{
    name: 'DropAccount',
    type: {
      kind: 'struct',
      fields: [
        { name: 'designer',      type: 'pubkey' },
        { name: 'max_supply',    type: 'u64'    },
        { name: 'current_count', type: 'u64'    },
        { name: 'drop_id',       type: 'string' },
        { name: 'active',        type: 'bool'   },
        { name: 'bump',          type: 'u8'     },
      ],
    },
  }],
  errors: [],
} as unknown as Idl;

const ESCROW_IDL = {
  address:      ESCROW_PROGRAM_ID,
  metadata:     { name: 'circuit_escrow', version: '0.1.0', spec: '0.1.0' },
  instructions: [
    {
      name:          'initialize_escrow',
      discriminator: [243, 160, 77, 153, 11, 92, 48, 209],
      accounts: [
        { name: 'buyer',          writable: true, signer: true },
        { name: 'designer'                                      },
        { name: 'escrow_account', writable: true               },
        { name: 'system_program', address: '11111111111111111111111111111111' },
      ],
      args: [
        { name: 'drop_id', type: 'string' },
        { name: 'amount',  type: 'u64'    },
      ],
    },
    {
      name:          'confirm_delivery',
      discriminator: [11, 109, 227, 53, 179, 190, 88, 155],
      accounts: [
        { name: 'buyer',          writable: true, signer: true },
        { name: 'designer',       writable: true               },
        { name: 'escrow_account', writable: true               },
      ],
      args: [],
    },
  ],
  accounts:     [{ name: 'EscrowAccount', discriminator: [36, 69, 48, 18, 128, 225, 125, 135] }],
  types: [{
    name: 'EscrowAccount',
    type: {
      kind: 'struct',
      fields: [
        { name: 'buyer',     type: 'pubkey' },
        { name: 'designer',  type: 'pubkey' },
        { name: 'amount',    type: 'u64'    },
        { name: 'drop_id',   type: 'string' },
        { name: 'delivered', type: 'bool'   },
        { name: 'bump',      type: 'u8'     },
      ],
    },
  }],
  errors: [],
} as unknown as Idl;

// ── Anchor provider (read-only, for data fetching) ───────────────────

function makeReadOnlyProvider(): AnchorProvider {
  const connection = new Connection(RPC_ENDPOINT, 'confirmed');

  return new AnchorProvider(
    connection,
    {
      publicKey:           PublicKey.default,
      signTransaction:     async <T>(tx: T): Promise<T> => tx,
      signAllTransactions: async <T>(txs: T[]): Promise<T[]> => txs,
    },
    { commitment: 'confirmed' }
  );
}

// ── Internal State ───────────────────────────────────────────────────
let _currentCount = DEMO_START_COUNT;

// ── PDA Derivation Stubs ─────────────────────────────────────────────

/**
 * @deprecated Legacy V1 POC method. In V2, each batch uses a unique BatchVault PDA,
 * and individual orders are minted as OrderReceipt PDAs with UUID seeds via executeVerifiedPurchase.
 */
export function deriveEscrowPDA(dropId: string, buyerPubkey: PublicKey): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('escrow'), Buffer.from(dropId), buyerPubkey.toBuffer()],
    new PublicKey(ESCROW_PROGRAM_ID)
  );
}

/**
 * Derive Drop PDA address.
 * Seeds: ["drop", dropId]
 * See INTEGRATION.md §7
 */
export function deriveDropPDA(dropId: string): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('drop'), Buffer.from(dropId)],
    new PublicKey(DROPS_PROGRAM_ID)
  );
}

// ── Core Transactions ────────────────────────────────────────────────

/**
 * @deprecated Legacy V1 custodial route. In V2, buyers sign non-custodially via Phantom
 * using executeVerifiedPurchase and backend-signed batch intents.
 */
export async function initializeEscrow(
  dropId: string,
  amount: number,
  buyerWalletAddress?: string,
): Promise<EscrowResult> {
  if (!buyerWalletAddress) {
    throw new Error('Buyer wallet address required for escrow initialization.');
  }
  const buyerPubkey = new PublicKey(buyerWalletAddress);
  const [derivedPda] = deriveEscrowPDA(dropId, buyerPubkey);

  const result = await backendApi.confirmOrder(dropId, amount);
  const drop   = await fetchDropData(dropId).catch(() => ({ currentCount: 0, maxSupply: MAX_SUPPLY }));

  return {
    success:      true,
    orderNumber:  drop.currentCount,
    currentCount: drop.currentCount,
    maxSupply:    drop.maxSupply,
    txSignature:  result.signature,
    escrowPDA:    result.escrowPDA || derivedPda.toBase58(),
    solscanUrl:   solscanTxUrl(result.signature),
  };
}

/**
 * Increment the on-chain supply counter via the backend wallet service.
 * Maps to INTEGRATION.md §5.2: register_order.
 */
export async function registerOrder(
  dropId: string,
): Promise<OrderResult> {
  let result: { signature: string };
  try {
    result = await backendApi.registerOrder(dropId);
  } catch (err) {
    const e = err as Record<string, unknown>;
    if (e['error'] === 'DropSoldOut' || String(err).includes('DropSoldOut')) {
      throw { code: 'DropSoldOut', errorCode: 6000, message: 'This drop is sold out.', program: 'circuit_drops' } as CircuitError;
    }
    throw err;
  }

  const drop = await fetchDropData(dropId).catch(() => ({ currentCount: 0, maxSupply: MAX_SUPPLY }));

  return {
    success:      true,
    orderNumber:  drop.currentCount,
    currentCount: drop.currentCount,
    maxSupply:    drop.maxSupply,
    txSignature:  result.signature,
  };
}

/**
 * Record collection / receipt of garment by buyer.
 * Maps to /api/chain/orders/:id/collected (recording physical delivery).
 * Payouts follow the automated 30%/70% batch escrow settlement schedule.
 */
export async function confirmDelivery(
  orderIdOrDropId: string,
): Promise<DeliveryResult> {
  await backendApi.recordOrderCollected(orderIdOrDropId);

  return {
    success:         true,
    txSignature:     '',
    fundsReleased:   0,
    designerAddress: '',
    solscanUrl:      '',
  };
}

// ── Verified Intent Chain Flow (4-Step Atomic Engine) ──────────────────

function generateUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export interface VerifiedPurchaseParams {
  batchId: string;
  quantity: number;
  size?: string;
  pickupLocationId: string;
  signTransaction: (tx: Transaction) => Promise<Transaction>;
  onStepChange?: (step: 'prepare' | 'sign' | 'submit' | 'confirm') => void;
}

export interface VerifiedPurchaseResult {
  success: boolean;
  orderId: string;
  intentId: string;
  signature: string;
  solscanUrl: string;
  order?: backendApi.ChainOrder;
}

/**
 * 4-Step Verified Chain Checkout Flow:
 * 1. Prepare intent with atomic quote & operational cosignature
 * 2. Buyer signs transaction via Phantom / Wallet Adapter
 * 3. Submit transaction to Solana devnet via backend
 * 4. Confirm transaction on-chain & persist verified order
 */
export async function executeVerifiedPurchase(
  params: VerifiedPurchaseParams
): Promise<VerifiedPurchaseResult> {
  const orderId = generateUUID();

  // Step 1: Prepare
  params.onStepChange?.('prepare');
  const intent = await backendApi.prepareBatchPurchase(params.batchId, {
    order_id: orderId,
    quantity: params.quantity,
    size: params.size,
    pickup_location_id: params.pickupLocationId,
  });

  // Step 2: Sign
  params.onStepChange?.('sign');
  const tx = Transaction.from(Buffer.from(intent.transaction_base64, 'base64'));
  const signedTx = await params.signTransaction(tx);
  const signedBase64 = Buffer.from(signedTx.serialize({ requireAllSignatures: false })).toString('base64');

  // Step 3: Submit
  params.onStepChange?.('submit');
  const submitRes = await backendApi.submitChainIntent(intent.intent_id, signedBase64);
  const signature = submitRes.signature;

  // Step 4: Confirm
  params.onStepChange?.('confirm');
  let confirmedOrder: backendApi.ChainOrder | undefined;
  let retries = 0;
  const maxRetries = 15;
  while (retries < maxRetries) {
    try {
      const confirmRes = await backendApi.confirmChainIntent(intent.intent_id, signature);
      if (confirmRes.status === 'confirmed') {
        confirmedOrder = confirmRes.order;
        break;
      }
    } catch (err: unknown) {
      const errObj = err as { status?: number; retry_after_seconds?: number; error?: string };
      if (errObj?.status === 202 || errObj?.retry_after_seconds || errObj?.error === 'CHAIN_ACCOUNT_NOT_FINALIZED') {
        const delay = (errObj.retry_after_seconds || 2) * 1000;
        await new Promise((resolve) => setTimeout(resolve, delay));
        retries++;
        continue;
      }
      if (retries >= maxRetries - 1) throw err;
      await new Promise((resolve) => setTimeout(resolve, 2000));
      retries++;
    }
  }

  return {
    success: true,
    orderId,
    intentId: intent.intent_id,
    signature,
    solscanUrl: solscanTxUrl(signature),
    order: confirmedOrder,
  };
}

/**
 * Execute cancellation within the 24-hour buyer window
 */
export async function executeVerifiedCancel(
  orderId: string,
  signTransaction: (tx: Transaction) => Promise<Transaction>,
  onStepChange?: (step: 'prepare' | 'sign' | 'submit' | 'confirm') => void
) {
  onStepChange?.('prepare');
  const intent = await backendApi.prepareOrderCancel(orderId);

  onStepChange?.('sign');
  const tx = Transaction.from(Buffer.from(intent.transaction_base64, 'base64'));
  const signedTx = await signTransaction(tx);

  // Cancel transactions are buyer-signed only (not platform co-signed), so wallets like
  // Phantom inject ComputeBudget instructions or re-serialize the message bytes, which
  // causes /api/chain/intents/:id/submit & /confirm to reject with TRANSACTION_MISMATCH.
  // Broadcast the signed cancel_order transaction directly to Solana, confirm it on-chain,
  // and sync the cancelled OrderReceipt into Supabase via GET /api/chain/orders/:id.
  onStepChange?.('submit');
  const connection = new Connection(RPC_ENDPOINT, 'confirmed');
  const rawTx = signedTx.serialize({ requireAllSignatures: false });
  const signature = await connection.sendRawTransaction(rawTx, {
    skipPreflight: false,
    preflightCommitment: 'confirmed',
    maxRetries: 3,
  });

  onStepChange?.('confirm');
  const blockhash = signedTx.recentBlockhash || tx.recentBlockhash;
  if (blockhash && intent.last_valid_block_height) {
    const confirmation = await connection.confirmTransaction(
      {
        signature,
        blockhash,
        lastValidBlockHeight: intent.last_valid_block_height,
      },
      'confirmed'
    );
    if (confirmation.value.err) {
      throw new Error(`On-chain cancellation failed: ${JSON.stringify(confirmation.value.err)}`);
    }
  } else {
    const confirmation = await connection.confirmTransaction(signature, 'confirmed');
    if (confirmation.value.err) {
      throw new Error(`On-chain cancellation failed: ${JSON.stringify(confirmation.value.err)}`);
    }
  }

  // Sync the cancelled state into Supabase via GET /api/chain/orders/:id (runs syncOrder
  // from the live on-chain OrderReceipt once finalized — never checks intent.message_base64).
  let syncedOrder: backendApi.ChainOrder | undefined;
  for (let i = 0; i < 15; i++) {
    try {
      const res = await backendApi.getChainOrderById(orderId);
      if (res?.order) {
        syncedOrder = res.order;
        if (res.order.cancelled) break;
      }
    } catch {
      // Keep polling while slot reaches finalized
    }
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }

  return {
    status: 'confirmed' as const,
    intent_id: intent.intent_id,
    signature,
    solscanUrl: solscanTxUrl(signature),
    order: syncedOrder,
  };
}

/**
 * Creator claims 30% production advance or 70% final balance payout on Solana.
 * Because claim_advance / claim_balance are single-signer (not platform co-signed),
 * broadcast directly to Solana Devnet to avoid Phantom ComputeBudget TRANSACTION_MISMATCH.
 */
export async function executeVerifiedBatchClaim(
  batchId: string,
  action: 'advance' | 'balance',
  signTransaction: (tx: Transaction) => Promise<Transaction>,
  onStepChange?: (step: 'prepare' | 'sign' | 'submit' | 'confirm') => void
) {
  onStepChange?.('prepare');
  const intent = await backendApi.prepareBatchAction(batchId, { action });

  onStepChange?.('sign');
  const tx = Transaction.from(Buffer.from(intent.transaction_base64, 'base64'));
  const signedTx = await signTransaction(tx);

  onStepChange?.('submit');
  const connection = new Connection(RPC_ENDPOINT, 'confirmed');
  const rawTx = signedTx.serialize({ requireAllSignatures: false });
  const signature = await connection.sendRawTransaction(rawTx, {
    skipPreflight: false,
    preflightCommitment: 'confirmed',
    maxRetries: 3,
  });

  onStepChange?.('confirm');
  const blockhash = signedTx.recentBlockhash || tx.recentBlockhash;
  if (blockhash && intent.last_valid_block_height) {
    const confirmation = await connection.confirmTransaction(
      {
        signature,
        blockhash,
        lastValidBlockHeight: intent.last_valid_block_height,
      },
      'confirmed'
    );
    if (confirmation.value.err) {
      throw new Error(`On-chain payout claim failed: ${JSON.stringify(confirmation.value.err)}`);
    }
  } else {
    const confirmation = await connection.confirmTransaction(signature, 'confirmed');
    if (confirmation.value.err) {
      throw new Error(`On-chain payout claim failed: ${JSON.stringify(confirmation.value.err)}`);
    }
  }

  return {
    status: 'confirmed' as const,
    intent_id: intent.intent_id,
    signature,
    solscanUrl: solscanTxUrl(signature),
  };
}

/**
 * Admin executes an on-chain escrow control action (freeze, unfreeze, refund, seller_payment, redirect).
 * Broadcasts directly to Solana Devnet after admin wallet signature so Phantom priority-fee
 * injection cannot trigger TRANSACTION_MISMATCH on /intents/:id/submit.
 */
export async function executeVerifiedAdminAction(
  batchId: string,
  payload: {
    action: 'freeze' | 'unfreeze' | 'refund' | 'seller_payment' | 'redirect';
    amount_lamports?: string;
    recipient?: string;
    reason?: string;
    order_id?: string;
  },
  signTransaction: (tx: Transaction) => Promise<Transaction>
) {
  const intent = await backendApi.prepareBatchAction(batchId, payload);
  const tx = Transaction.from(Buffer.from(intent.transaction_base64, 'base64'));
  const signedTx = await signTransaction(tx);

  const connection = new Connection(RPC_ENDPOINT, 'confirmed');
  const rawTx = signedTx.serialize({ requireAllSignatures: false });
  const signature = await connection.sendRawTransaction(rawTx, {
    skipPreflight: false,
    preflightCommitment: 'confirmed',
    maxRetries: 3,
  });

  const blockhash = signedTx.recentBlockhash || tx.recentBlockhash;
  if (blockhash && intent.last_valid_block_height) {
    const confirmation = await connection.confirmTransaction(
      {
        signature,
        blockhash,
        lastValidBlockHeight: intent.last_valid_block_height,
      },
      'confirmed'
    );
    if (confirmation.value.err) {
      throw new Error(`Admin on-chain action failed: ${JSON.stringify(confirmation.value.err)}`);
    }
  } else {
    const confirmation = await connection.confirmTransaction(signature, 'confirmed');
    if (confirmation.value.err) {
      throw new Error(`Admin on-chain action failed: ${JSON.stringify(confirmation.value.err)}`);
    }
  }

  return {
    status: 'confirmed' as const,
    intent_id: intent.intent_id,
    signature,
    solscanUrl: solscanTxUrl(signature),
  };
}

/**
 * Seller initializes a batch and vault on Solana
 */
export async function executeBatchInitialize(
  batchId: string,
  pricing: { expected_revision: number; unit_price_lamports: string; prices_by_size_lamports?: Record<string, string> },
  signTransaction: (tx: Transaction) => Promise<Transaction>
) {
  const intent = await backendApi.prepareBatchInitialize(batchId, pricing);
  const tx = Transaction.from(Buffer.from(intent.transaction_base64, 'base64'));
  const signedTx = await signTransaction(tx);
  const signedBase64 = Buffer.from(signedTx.serialize({ requireAllSignatures: false })).toString('base64');
  const submitRes = await backendApi.submitChainIntent(intent.intent_id, signedBase64);
  const signature = submitRes.signature;

  let retries = 0;
  const maxRetries = 25;
  while (retries < maxRetries) {
    try {
      const confirmRes = await backendApi.confirmChainIntent(intent.intent_id, signature);
      if (confirmRes.status === 'confirmed') {
        return {
          ...confirmRes,
          signature,
          solscanUrl: solscanTxUrl(signature),
        };
      }
      retries++;
      await new Promise((resolve) => setTimeout(resolve, 2500));
    } catch (err: any) {
      const status = err?.status;
      if (status === 202 || err?.retry_after_seconds || err?.error === 'TRANSACTION_NOT_FINALIZED' || err?.error === 'CHAIN_ACCOUNT_NOT_FINALIZED') {
        if (retries >= maxRetries - 1) throw err;
        const delay = Math.max(2000, (Number(err?.retry_after_seconds) || 3) * 1000);
        await new Promise((resolve) => setTimeout(resolve, delay));
        retries++;
        continue;
      }
      if (status === 400 || status === 401 || status === 403 || status === 404 || retries >= maxRetries - 1) {
        throw err;
      }
      retries++;
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
  }
  throw new Error('Batch initialization confirmation timed out while waiting for Solana finalization.');
}


// ── Data Fetching ────────────────────────────────────────────────────

/**
 * Fetch current drop data directly from the circuit_drops program.
 * Maps to INTEGRATION.md §5.3: fetchDrop.
 */
export async function fetchDropData(dropId?: string): Promise<DropData> {
  const id = dropId || DROP_ID;
  const [dropPda] = deriveDropPDA(id);
  const program = new Program(DROPS_IDL, makeReadOnlyProvider());

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = await (program.account as any)['dropAccount'].fetch(dropPda) as Record<string, unknown>;
    return {
      dropId:         data['dropId']       as string,
      maxSupply:      (data['maxSupply']    as { toNumber(): number }).toNumber(),
      currentCount:   (data['currentCount'] as { toNumber(): number }).toNumber(),
      active:         data['active']        as boolean,
      designerPubkey: (data['designer']     as PublicKey).toBase58(),
    };
  } catch (err) {
    if (String(err).includes('Account does not exist')) throw new Error(`Drop not found: ${id}`);
    throw err;
  }
}

/**
 * Fetch escrow account status directly from the circuit_escrow program.
 * Returns null if the escrow has not been initialized yet.
 * Maps to INTEGRATION.md §4.3: fetchEscrow.
 */
export async function fetchEscrowStatus(
  dropId: string,
  buyerPubkey: PublicKey,
): Promise<EscrowStatus | null> {
  const [escrowPda] = deriveEscrowPDA(dropId, buyerPubkey);
  const program = new Program(ESCROW_IDL, makeReadOnlyProvider());

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const data = await (program.account as any)['escrowAccount'].fetch(escrowPda) as Record<string, unknown>;
    return {
      buyer:     (data['buyer']    as PublicKey).toBase58(),
      designer:  (data['designer'] as PublicKey).toBase58(),
      amount:    (data['amount']   as { toNumber(): number }).toNumber() / 1e9, // lamports → SOL
      delivered:  data['delivered'] as boolean,
      dropId:     data['dropId']    as string,
    };
  } catch (err) {
    if (String(err).includes('Account does not exist')) return null;
    throw err;
  }
}

/**
 * Fetch garment passport data from Metaplex (on-chain) + off-chain JSON.
 * Metaplex pads on-chain names with null bytes — these are stripped.
 * Maps to INTEGRATION.md §6.1: fetchGarmentMetadata.
 */
export async function fetchPassportData(mintAddress?: string): Promise<PassportData> {
  const mint = mintAddress || GARMENT_MINT;
  const umi  = createUmi(RPC_ENDPOINT).use(mplTokenMetadata());

  const asset = await fetchDigitalAsset(umi, umiPublicKey(mint));
  const meta  = asset.metadata;

  // Pull attributes from off-chain JSON when a real URI is available
  const attrs: Record<string, string> = {};
  if (meta.uri && !meta.uri.includes('placeholder')) {
    try {
      const res  = await fetch(meta.uri);
      const json = await res.json() as { attributes?: { trait_type: string; value: string }[] };
      for (const a of (json.attributes ?? [])) attrs[a.trait_type] = a.value;
    } catch { /* fallback to constants below */ }
  }

  const royaltyBps = meta.sellerFeeBasisPoints;
  return {
    garmentName:    meta.name.replace(/\0/g, '').trim(),
    edition:        attrs['Edition']         ?? '01',
    dropId:         attrs['Drop']            ?? DROP_ID,
    productionDate: attrs['Production Date'] ?? PRODUCTION_DATE,
    fabric:         attrs['Fabric']          ?? FABRIC,
    cap:            attrs['Cap']             ?? HEADPIECE,
    embroidery:     attrs['Embroidery']      ?? EMBROIDERY,
    owner:          mint,

    creator:        BRAND.name,
    symbol:         meta.symbol,
    royaltyBps,
    royaltyPercent: `${royaltyBps / 100}%`,
    mintAddress:    mint,
    isMutable:      meta.isMutable,
    standard:       'Programmable Non-Fungible',
    solscanUrl:     solscanTokenUrl(mint),
  };
}

// ── Error Parser ─────────────────────────────────────────────────────
/**
 * Parse errors into user-friendly messages.
 * Maps to INTEGRATION.md §8: Error Codes Reference.
 */
export function parseError(err: unknown): string {
  if (!err) return 'An unexpected error occurred. Please try again.';

  const e = err as CircuitError;
  const code = e.code;
  const msg = e.message || '';

  // Escrow errors
  if (code === 'AlreadyDelivered') return 'This order has already been confirmed.';
  if (code === 'UnauthorizedBuyer') return 'Only the original buyer can confirm delivery.';
  if (code === 'InvalidDesigner') return 'Designer account mismatch. Please contact support.';

  // Drop errors
  if (code === 'DropSoldOut') return `Drop has reached maximum supply. No more orders can be registered.`;
  if (code === 'DropNotActive') return 'This drop is no longer active.';

  // Batch & Verified Chain errors
  if (code === 'BATCH_OPENING_HAS_PASSED' || msg.includes('BATCH_OPENING_HAS_PASSED') || msg.includes('OpeningMustBeFuture') || msg.includes('BATCH_OPENING_TOO_SOON')) {
    return 'The preorder opening time has passed or was scheduled too soon. The schedule has been refreshed to 10 minutes from now. Please retry publishing.';
  }
  if (code === 'BLOCKHASH_EXPIRED' || msg.includes('BLOCKHASH_EXPIRED')) {
    return 'Transaction approval window timed out. Please retry and confirm promptly in Phantom.';
  }
  if (code === 'BATCH_NOT_EDITABLE' || msg.includes('BATCH_NOT_EDITABLE')) {
    return 'This batch draft was locked from a previous attempt. A fresh draft is being prepared for publishing.';
  }
  if (code === 'PREPARE_RATE_LIMIT' || msg.includes('PREPARE_RATE_LIMIT')) {
    return 'Rate limit reached. Please wait a minute before creating a new checkout attempt.';
  }
  if (code === 'BATCH_NOT_AVAILABLE' || msg.includes('BATCH_NOT_AVAILABLE')) {
    return 'This batch is currently closed or not yet initialized for checkout.';
  }
  if (code === 'ORDER_ALREADY_RECORDED' || msg.includes('ORDER_ALREADY_RECORDED')) {
    return 'This order has already been recorded.';
  }
  if (code === 'CANCELLATION_UNAVAILABLE' || msg.includes('CANCELLATION_UNAVAILABLE')) {
    return 'Cancellation is no longer available (the 24-hour window has expired).';
  }
  if (code === 'REPORTING_NOT_OPEN' || msg.includes('REPORTING_NOT_OPEN')) {
    return 'Dispute reporting opens on the batch release date.';
  }
  if (code === 'ORDER_NOT_COLLECTIBLE' || msg.includes('ORDER_NOT_COLLECTIBLE')) {
    return 'This order cannot be marked as collected.';
  }
  if (code === 'CHAIN_SERVICE_UNAVAILABLE' || msg.includes('CHAIN_SERVICE_UNAVAILABLE')) {
    return 'Solana devnet integration is currently syncing. Please try again shortly.';
  }
  if (code === 'CHAIN_INTEGRATION_DISABLED' || msg.includes('CHAIN_INTEGRATION_DISABLED')) {
    return 'Chain integration is currently operating in simulation mode.';
  }

  // Wallet / network errors
  if (msg.includes('User rejected') || msg.includes('cancelled')) {
    return 'Transaction cancelled. You can try again when ready.';
  }
  if (msg.includes('insufficient') || msg.includes('Insufficient')) {
    return CLUSTER === 'mainnet-beta' || CLUSTER === 'mainnet'
      ? 'Insufficient funds in your Solana wallet to complete this purchase.'
      : 'Insufficient funds. Get devnet SOL from faucet.solana.com';
  }
  if (msg.includes('Network') || msg.includes('fetch') || msg.includes('timeout')) {
    return 'Unable to reach the Solana network. Please check your connection.';
  }

  return msg || 'Transaction failed. Please try again.';
}

export const parseSolanaError = parseError;

/**
 * Reads the on-chain Upgrade Authority of the Circuit Drops program directly
 * from the BPF Loader Upgradeable ProgramData account (no backend needed).
 */
export async function fetchDropsUpgradeAuthority(): Promise<string | null> {
  try {
    const connection = new Connection(RPC_ENDPOINT, 'confirmed');
    const progInfo = await connection.getAccountInfo(new PublicKey(DROPS_PROGRAM_ID));
    if (!progInfo || progInfo.data.length < 36) return null;
    const view = new DataView(progInfo.data.buffer, progInfo.data.byteOffset, progInfo.data.byteLength);
    if (view.getUint32(0, true) !== 2) return null;
    const programDataKey = new PublicKey(progInfo.data.subarray(4, 36));
    const pdInfo = await connection.getAccountInfo(programDataKey);
    if (!pdInfo || pdInfo.data.length < 45) return null;
    const pdView = new DataView(pdInfo.data.buffer, pdInfo.data.byteOffset, pdInfo.data.byteLength);
    if (pdView.getUint32(0, true) !== 3 || pdInfo.data[12] !== 1) return null;
    return new PublicKey(pdInfo.data.subarray(13, 45)).toBase58();
  } catch {
    return null;
  }
}

/**
 * Reads the exact total active (non-cancelled) units purchased across one or more
 * on-chain BatchVault addresses directly from Solana OrderReceipt PDAs.
 *
 * OrderReceipt layout (circuit-escrow):
 *   0..8   : Anchor discriminator
 *   8      : version (u8)
 *   9..41  : vault (Pubkey)
 *   41..57 : order_id ([u8; 16])
 *   57..89 : buyer (Pubkey)
 *   89..105: pickup_location_id ([u8; 16])
 *   105..109: quantity (u32 LE)
 *   109..141: amount_paid, refunded_lamports, purchased_at, cancel_until (4 x 8 bytes)
 *   141    : cancelled (bool)
 *   142    : bump (u8)
 *   Total  : 143 bytes
 */
export async function fetchOnChainSoldUnits(vaultAddresses: string[]): Promise<number> {
  const uniqueVaults = Array.from(new Set(vaultAddresses.filter((v) => typeof v === 'string' && v.trim().length > 0)));
  if (uniqueVaults.length === 0) return 0;

  const connection = new Connection(RPC_ENDPOINT, 'confirmed');
  const programId = new PublicKey(ESCROW_PROGRAM_ID);

  const counts = await Promise.all(
    uniqueVaults.map(async (vaultAddr) => {
      // Validate public key before querying
      const vaultKey = new PublicKey(vaultAddr).toBase58();
      const accounts = await connection.getProgramAccounts(programId, {
        filters: [
          { dataSize: 143 },
          { memcmp: { offset: 9, bytes: vaultKey } },
        ],
      });
      let units = 0;
      for (const acct of accounts) {
        const data = acct.account.data;
        if (data.length < 143) continue;
        const cancelled = data[141] !== 0;
        if (cancelled) continue;
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const amountPaid = view.getBigUint64(109, true);
        const refunded = view.getBigUint64(117, true);
        // Exclude orders that were 100% refunded by Admin (admin_refund sets refunded_lamports = amount_paid)
        if (amountPaid > BigInt(0) && refunded >= amountPaid) continue;
        units += view.getUint32(105, true);
      }
      return units;
    })
  );

  return counts.reduce((sum, n) => sum + n, 0);
}

export interface OnChainOrderReceipt {
  orderAddress: string;
  vaultAddress: string;
  buyerWallet: string;
  quantity: number;
  amountLamports: string;
  refundedLamports: string;
  purchasedAt: string;
  cancelUntil: string;
  cancelled: boolean;
  isFullyRefunded: boolean;
}

/**
 * Publicly reads and verifies a single on-chain OrderReceipt PDA directly from Solana
 * (no authentication required). Used for public QR verification & creator pickup checks.
 */
export async function fetchOnChainOrderReceipt(orderPdaAddress: string): Promise<OnChainOrderReceipt | null> {
  if (!orderPdaAddress || typeof orderPdaAddress !== 'string') return null;
  try {
    const connection = new Connection(RPC_ENDPOINT, 'confirmed');
    const pubkey = new PublicKey(orderPdaAddress.trim());
    const info = await connection.getAccountInfo(pubkey, 'confirmed');
    if (!info || !info.owner.equals(new PublicKey(ESCROW_PROGRAM_ID)) || info.data.length < 143) {
      return null;
    }
    const data = info.data;
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const vaultAddress = new PublicKey(data.subarray(9, 41)).toBase58();
    const buyerWallet = new PublicKey(data.subarray(57, 89)).toBase58();
    const quantity = view.getUint32(105, true);
    const amountBig = view.getBigUint64(109, true);
    const refundedBig = view.getBigUint64(117, true);
    const amountLamports = amountBig.toString();
    const refundedLamports = refundedBig.toString();
    const purchasedSec = Number(view.getBigInt64(125, true));
    const cancelUntilSec = Number(view.getBigInt64(133, true));
    const cancelled = data[141] !== 0;
    const isFullyRefunded = amountBig > BigInt(0) && refundedBig >= amountBig;

    return {
      orderAddress: pubkey.toBase58(),
      vaultAddress,
      buyerWallet,
      quantity,
      amountLamports,
      refundedLamports,
      purchasedAt: new Date(purchasedSec * 1000).toISOString(),
      cancelUntil: new Date(cancelUntilSec * 1000).toISOString(),
      cancelled,
      isFullyRefunded,
    };
  } catch {
    return null;
  }
}

export interface VaultTransactionItem {
  signature: string;
  blockTime: number | null;
  err: boolean;
  memo: string | null;
}

/**
 * Fetches recent confirmed Solana transactions touching a BatchVault PDA
 * so Creators and Admins can inspect deposits, refunds, freezes, and 30%/70% payout claims.
 */
export async function fetchVaultTransactions(
  vaultAddress: string,
  limit = 10
): Promise<VaultTransactionItem[]> {
  if (!vaultAddress) return [];
  try {
    const pubkey = new PublicKey(vaultAddress);
    const connection = new Connection(RPC_ENDPOINT, 'confirmed');
    const sigs = await connection.getSignaturesForAddress(pubkey, { limit });
    return sigs.map((s) => ({
      signature: s.signature,
      blockTime: typeof s.blockTime === 'number' ? s.blockTime : null,
      err: Boolean(s.err),
      memo: s.memo || null,
    }));
  } catch {
    return [];
  }
}

// ── Demo Controls ────────────────────────────────────────────────────

export function resetState(): void {
  _currentCount = DEMO_START_COUNT;
}

export function setCount(n: number): void {
  _currentCount = n;
}

export function getCount(): number {
  return _currentCount;
}

// ── Init Log ─────────────────────────────────────────────────────────
if (typeof window !== 'undefined' && SIMULATION_MODE) {
  console.log(
    '%c⚡ Circuit running in SIMULATION mode — mock data active',
    'color: #D1D1D1; font-weight: bold; font-size: 12px;'
  );
  console.log(
    '%cProgram IDs (Devnet):\n' +
    `  Escrow:        ${ESCROW_PROGRAM_ID}\n` +
    `  Drop Registry: ${DROPS_PROGRAM_ID}\n` +
    `  Garment NFT:   ${GARMENT_MINT}`,
    'color: #888; font-size: 10px;'
  );
}
