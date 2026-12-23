'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { useAuth } from '@/lib/auth-context';
import { useWallet } from '@solana/wallet-adapter-react';
import * as backendApi from '@/lib/backendApi';
import {
  getEditions,
  uploadEditionImage,
  deleteEditionImage,
  saveEditionSocialLinks,
  getEditionSocialLinks,
  saveEditionDeliveryOption,
  getEditionDeliveryOption,
  saveCreatorBrandProfile,
  getCreatorBrandProfile,
  resolveCreatorDefaults,
} from '@/lib/db';
import { executeBatchInitialize, executeVerifiedBatchClaim, fetchVaultTransactions, parseSolanaError, type VaultTransactionItem } from '@/lib/solana-service';
import { showToast } from '@/components/Toast';
import PickupQrVerifier from '@/components/PickupQrVerifier';
import { solscanTxUrl, solanaExplorerAccountUrl, solanaExplorerTxUrl, truncateAddress, decodeUnitSizes } from '@/lib/utils';
import { getLiveSolPrice, DEFAULT_SOL_MARKET_PRICE } from '@/lib/price-service';
import { downloadOfficialProductionGuide, exportProductionPlannerExcel } from '@/lib/productionGuide';

interface ApparelImage {
  url: string;
  tag: string;
  path?: string;
  file?: File;
}

export default function CreatorStudioPage() {
  const { user, isSignedIn, triggerConnect, isAuthenticating } = useAuth();
  const { signTransaction } = useWallet();

  // Atelier Context
  const [brands, setBrands] = useState<backendApi.Brand[]>([]);
  const [selectedBrand, setSelectedBrand] = useState<backendApi.Brand | null>(null);
  const [editions, setEditions] = useState<any[]>([]);
  const [batchesByEdition, setBatchesByEdition] = useState<Record<string, backendApi.Batch[]>>({});
  const [ordersByBatch, setOrdersByBatch] = useState<Record<string, backendApi.ChainOrder[]>>({});
  const [loading, setLoading] = useState(true);
  const [liveSolPrice, setLiveSolPrice] = useState<number>(DEFAULT_SOL_MARKET_PRICE);

  // Active View Tabs
  const [activeTab, setActiveTab] = useState<'wizard' | 'directory' | 'demand' | 'claims'>('wizard');

  // 3-Step Wizard State
  const [wizardStep, setWizardStep] = useState<1 | 2 | 3>(1);
  const [isDeploying, setIsDeploying] = useState(false);
  const [deployStepText, setDeployStepText] = useState<string>('');
  const [deployResult, setDeployResult] = useState<{
    editionId?: string;
    batchId?: string;
    signature?: string;
    solscanUrl?: string;
  } | null>(null);

  // Claim actions & live on-chain escrow analytics state
  const [claimingBatchId, setClaimingBatchId] = useState<string | null>(null);
  const [claimingAction, setClaimingAction] = useState<'advance' | 'balance' | null>(null);
  const [claimStep, setClaimStep] = useState<'idle' | 'prepare' | 'sign' | 'submit' | 'confirm'>('idle');
  const [escrowByBatch, setEscrowByBatch] = useState<Record<string, backendApi.EscrowSummary>>({});
  const [isSyncingEscrow, setIsSyncingEscrow] = useState(false);
  const [escrowSyncedOnce, setEscrowSyncedOnce] = useState(false);
  const [escrowFailedIds, setEscrowFailedIds] = useState<string[]>([]);
  const [escrowLastSyncedAt, setEscrowLastSyncedAt] = useState<number | null>(null);
  const [earningsNowMs, setEarningsNowMs] = useState<number>(() => Date.now());
  const [statsBreakdownBatchId, setStatsBreakdownBatchId] = useState<string | null>(null);
  const [payoutInfoBatchId, setPayoutInfoBatchId] = useState<string | null>(null);
  const [vaultTxHistory, setVaultTxHistory] = useState<Record<string, VaultTransactionItem[]>>({});
  const [loadingVaultTxBatchId, setLoadingVaultTxBatchId] = useState<string | null>(null);

  const openPayoutInfoModal = async (batchId: string, vaultAddress?: string) => {
    setPayoutInfoBatchId(batchId);
    if (!vaultAddress || vaultTxHistory[batchId]) return;
    setLoadingVaultTxBatchId(batchId);
    try {
      const txs = await fetchVaultTransactions(vaultAddress, 10);
      setVaultTxHistory((prev) => ({ ...prev, [batchId]: txs }));
    } finally {
      setLoadingVaultTxBatchId((cur) => (cur === batchId ? null : cur));
    }
  };

  // Draft editing state
  const [isEditingExisting, setIsEditingExisting] = useState(false);
  const [editingEditionId, setEditingEditionId] = useState('');
  const [editingBatchId, setEditingBatchId] = useState<string | null>(null);
  const [editingBatchRevision, setEditingBatchRevision] = useState<number>(1);
  const [isSavingDraft, setIsSavingDraft] = useState(false);

  // Launch Schedule Mode: 'immediate' (Opens in 15 mins) | 'scheduled' (Custom future date)
  const [scheduleMode, setScheduleMode] = useState<'immediate' | 'scheduled'>('immediate');
  const [scheduleWarningModal, setScheduleWarningModal] = useState<{
    isOpen: boolean;
    pastTimeStr: string;
    onAutoAdjustAndPublish: () => void;
  }>({
    isOpen: false,
    pastTimeStr: '',
    onAutoAdjustAndPublish: () => {},
  });

  const [isSlugManuallyEdited, setIsSlugManuallyEdited] = useState(false);
  const [hasAutoFilledDefaults, setHasAutoFilledDefaults] = useState(false);

  // Creator Account Registration & Editable Brand Profile Modal
  const [brandModalMode, setBrandModalMode] = useState<'create' | 'edit' | null>(null);
  const [isSavingBrand, setIsSavingBrand] = useState(false);
  const [isBrandSlugEdited, setIsBrandSlugEdited] = useState(false);
  const [brandForm, setBrandForm] = useState({
    name: '',
    slug: '',
    payment_wallet_address: '',
    support_email: '',
    whatsapp: '',
    instagram: '',
    twitter: '',
    pickup_name: '',
    pickup_address: '',
    pickup_city: '',
    pickup_country: '',
    pickup_instructions: '',
    allows_delivery: false,
    delivery_fee_usd: 0 as string | number,
    delivery_notes: '',
  });

  const isOrderActiveForProduction = (o: any): boolean => {
    if (!o || o.cancelled) return false;
    if (
      o.amount_lamports &&
      o.refunded_lamports &&
      BigInt(o.amount_lamports) > BigInt(0) &&
      BigInt(o.refunded_lamports) >= BigInt(o.amount_lamports)
    ) {
      return false;
    }
    return true;
  };

  // Helper to slugify a name for collection URLs
  const slugify = (text: string) => {
    return text
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32);
  };

  const formatSocialLinks = (form: { instagram?: string; twitter?: string; whatsapp?: string; support_email?: string }) => {
    let instagram = (form.instagram || '').trim();
    if (instagram) {
      if (instagram.startsWith('@')) instagram = instagram.slice(1);
      if (!instagram.startsWith('http://') && !instagram.startsWith('https://')) {
        instagram = `https://instagram.com/${instagram}`;
      }
    }

    let twitter = (form.twitter || '').trim();
    if (twitter) {
      if (twitter.startsWith('@')) twitter = twitter.slice(1);
      if (!twitter.startsWith('http://') && !twitter.startsWith('https://')) {
        twitter = `https://x.com/${twitter}`;
      }
    }

    let whatsapp = (form.whatsapp || '').trim().replace(/[\s\-()]/g, '');
    if (whatsapp && !whatsapp.startsWith('+')) {
      if (whatsapp.startsWith('0')) {
        whatsapp = `+234${whatsapp.slice(1)}`;
      } else {
        whatsapp = `+${whatsapp}`;
      }
    }

    let support_email = (form.support_email || '').trim();

    return {
      whatsapp,
      instagram,
      twitter,
      support_email,
    };
  };

  // Step 1: Edition Design Form
  const [editionForm, setEditionForm] = useState<{
    id: string;
    name: string;
    description: string;
    price_usd: string | number;
    max_supply: string | number;
    fabric: string;
    headpiece: string;
    embroidery: string;
    instagram: string;
    twitter: string;
    whatsapp: string;
    support_email: string;
    allows_delivery: boolean;
    delivery_fee_usd: string | number;
    delivery_notes: string;
    images: ApparelImage[];
  }>({
    id: '',
    name: '',
    description: '',
    price_usd: '',
    max_supply: 50,
    fabric: '',
    headpiece: '',
    embroidery: '',
    instagram: '',
    twitter: '',
    whatsapp: '',
    support_email: '',
    allows_delivery: false,
    delivery_fee_usd: 0,
    delivery_notes: '',
    images: [] as ApparelImage[],
  });

  // Step 2: Preorder Terms & Station Form
  const now = Date.now();
  const [batchForm, setBatchForm] = useState({
    name: 'Inaugural Atelier Run — 01',
    opens_at: new Date(now + 600000).toISOString().slice(0, 16), // +10 minutes safe future opening
    closes_at: new Date(now + 86400000 * 7).toISOString().slice(0, 16), // +7 days
    production_starts_at: new Date(now + 86400000 * 10).toISOString().slice(0, 16), // +10 days (>= closes + 48h)
    release_at: new Date(now + 86400000 * 25).toISOString().slice(0, 16), // +25 days
    pickup_name: '',
    pickup_address: '',
    pickup_city: '',
    pickup_country: '',
    pickup_instructions: 'Please present your digital passport reference upon collection.',
  });

  const WIZARD_DRAFT_KEY = 'circuit_creator_wizard_draft';
  const draftRestoredRef = useRef(false);

  const clearWizardDraft = () => {
    if (typeof window === 'undefined') return;
    try {
      sessionStorage.removeItem(WIZARD_DRAFT_KEY);
    } catch (_) {}
  };

  // Restore unsaved wizard form draft on mount (so session expiry or refresh never loses form progress)
  useEffect(() => {
    if (typeof window === 'undefined' || draftRestoredRef.current) return;
    try {
      const raw = sessionStorage.getItem(WIZARD_DRAFT_KEY);
      if (raw) {
        const saved = JSON.parse(raw);
        const hasContent = Boolean(
          saved?.editionForm?.name?.trim() ||
          saved?.editionForm?.description?.trim() ||
          saved?.editionForm?.price_usd ||
          saved?.batchForm?.pickup_address?.trim()
        );
        if (hasContent) {
          if (saved.editionForm) {
            const safeImages = Array.isArray(saved.editionForm.images)
              ? saved.editionForm.images.filter((img: any) => typeof img?.url === 'string' && !img.url.startsWith('blob:'))
              : [];
            setEditionForm((prev) => ({ ...prev, ...saved.editionForm, images: safeImages }));
          }
          if (saved.batchForm) {
            setBatchForm((prev) => ({ ...prev, ...saved.batchForm }));
          }
          if (saved.wizardStep === 1 || saved.wizardStep === 2 || saved.wizardStep === 3) {
            setWizardStep(saved.wizardStep);
          }
          if (saved.scheduleMode === 'immediate' || saved.scheduleMode === 'scheduled') {
            setScheduleMode(saved.scheduleMode);
          }
          if (saved.isEditingExisting) {
            setIsEditingExisting(true);
            if (saved.editingEditionId) setEditingEditionId(saved.editingEditionId);
            if (saved.editingBatchId) setEditingBatchId(saved.editingBatchId);
            if (saved.editingBatchRevision) setEditingBatchRevision(saved.editingBatchRevision);
          }
        }
      }
    } catch (_) {}
    draftRestoredRef.current = true;
  }, []);

  // Auto-save wizard form draft to sessionStorage so creators resume right where they stopped after re-signing in
  useEffect(() => {
    if (typeof window === 'undefined' || !draftRestoredRef.current || deployResult) return;
    const hasContent = Boolean(
      editionForm.name?.trim() ||
      editionForm.description?.trim() ||
      editionForm.price_usd ||
      batchForm.pickup_address?.trim()
    );
    if (!hasContent) return;
    try {
      const serializableImages = (editionForm.images || [])
        .filter((img) => typeof img?.url === 'string' && !img.url.startsWith('blob:'))
        .map(({ url, tag, path }) => ({ url, tag, path }));
      sessionStorage.setItem(
        WIZARD_DRAFT_KEY,
        JSON.stringify({
          editionForm: { ...editionForm, images: serializableImages },
          batchForm,
          wizardStep,
          scheduleMode,
          isEditingExisting,
          editingEditionId,
          editingBatchId,
          editingBatchRevision,
        })
      );
    } catch (_) {}
  }, [editionForm, batchForm, wizardStep, scheduleMode, isEditingExisting, editingEditionId, editingBatchId, editingBatchRevision, deployResult]);

  // Apply saved brand profile / previous drop defaults to a new drop form (all fields remain editable)
  const applyCreatorDefaults = (
    brandId: string | undefined,
    edsList: any[],
    batchesMap: Record<string, backendApi.Batch[]>,
  ) => {
    const defaults = resolveCreatorDefaults(brandId, edsList, batchesMap);
    if (!defaults) {
      setHasAutoFilledDefaults(false);
      return;
    }

    setEditionForm(prev => ({
      ...prev,
      instagram: prev.instagram || defaults.instagram || '',
      twitter: prev.twitter || defaults.twitter || '',
      whatsapp: prev.whatsapp || defaults.whatsapp || '',
      support_email: prev.support_email || defaults.support_email || '',
      allows_delivery: defaults.allows_delivery ?? prev.allows_delivery,
      delivery_fee_usd: defaults.delivery_fee_usd ?? prev.delivery_fee_usd,
      delivery_notes: prev.delivery_notes || defaults.delivery_notes || '',
    }));

    setBatchForm(prev => ({
      ...prev,
      pickup_name: defaults.pickup_name || prev.pickup_name,
      pickup_address: defaults.pickup_address || prev.pickup_address,
      pickup_city: defaults.pickup_city || prev.pickup_city,
      pickup_country: defaults.pickup_country || prev.pickup_country,
      pickup_instructions: defaults.pickup_instructions || prev.pickup_instructions,
    }));

    setHasAutoFilledDefaults(true);
  };

  const openBrandModal = (mode: 'create' | 'edit') => {
    if (mode === 'edit' && selectedBrand) {
      const defaults = resolveCreatorDefaults(selectedBrand.id, editions, batchesByEdition);
      setBrandForm({
        name: selectedBrand.name || '',
        slug: selectedBrand.slug || '',
        payment_wallet_address: selectedBrand.payment_wallet_address || user?.walletAddress || '',
        support_email: defaults?.support_email || user?.email || '',
        whatsapp: defaults?.whatsapp || '',
        instagram: defaults?.instagram || '',
        twitter: defaults?.twitter || '',
        pickup_name: defaults?.pickup_name || '',
        pickup_address: defaults?.pickup_address || '',
        pickup_city: defaults?.pickup_city || '',
        pickup_country: defaults?.pickup_country || '',
        pickup_instructions: defaults?.pickup_instructions || 'Please present your digital passport reference upon collection.',
        allows_delivery: defaults?.allows_delivery ?? false,
        delivery_fee_usd: defaults?.delivery_fee_usd ?? 0,
        delivery_notes: defaults?.delivery_notes || '',
      });
      setIsBrandSlugEdited(true);
    } else {
      setBrandForm({
        name: '',
        slug: '',
        payment_wallet_address: user?.walletAddress || '',
        support_email: user?.email || '',
        whatsapp: '',
        instagram: '',
        twitter: '',
        pickup_name: '',
        pickup_address: '',
        pickup_city: '',
        pickup_country: '',
        pickup_instructions: 'Please present your digital passport reference upon collection.',
        allows_delivery: false,
        delivery_fee_usd: 0,
        delivery_notes: '',
      });
      setIsBrandSlugEdited(false);
    }
    setBrandModalMode(mode);
  };

  const handleSaveBrandProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = brandForm.name.trim();
    const slug = (brandForm.slug.trim() || slugify(name)).toLowerCase();
    const payoutWallet = brandForm.payment_wallet_address.trim() || user?.walletAddress || '';

    if (!name) {
      showToast('Brand Name Required', 'Please enter your brand or studio name.');
      return;
    }
    if (!slug || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) {
      showToast('Invalid Handle', 'Brand handle must be lowercase letters, numbers, and hyphens.');
      return;
    }
    if (!payoutWallet || payoutWallet.length < 32 || payoutWallet.length > 44) {
      showToast('Invalid Wallet', 'Please enter a valid Solana payout wallet address.');
      return;
    }

    setIsSavingBrand(true);
    try {
      let savedBrand: backendApi.Brand;
      if (brandModalMode === 'edit' && selectedBrand) {
        const res = await backendApi.updateBrand(selectedBrand.id, {
          name,
          payment_wallet_address: payoutWallet,
        });
        savedBrand = res.brand;
        setBrands(prev => prev.map(b => (b.id === savedBrand.id ? savedBrand : b)));
      } else {
        const res = await backendApi.createBrand({
          name,
          slug,
          payment_wallet_address: payoutWallet,
        });
        savedBrand = res.brand;
        setBrands(prev => [savedBrand, ...prev.filter(b => b.id !== savedBrand.id)]);
      }

      if (brandForm.support_email.trim() && !user?.email) {
        backendApi.saveUserEmail(brandForm.support_email.trim()).catch(() => {});
      }

      const profileData = {
        instagram: brandForm.instagram.trim(),
        twitter: brandForm.twitter.trim(),
        whatsapp: brandForm.whatsapp.trim(),
        support_email: brandForm.support_email.trim(),
        pickup_name: brandForm.pickup_name.trim(),
        pickup_address: brandForm.pickup_address.trim(),
        pickup_city: brandForm.pickup_city.trim(),
        pickup_country: brandForm.pickup_country.trim(),
        pickup_instructions: brandForm.pickup_instructions.trim(),
        allows_delivery: Boolean(brandForm.allows_delivery),
        delivery_fee_usd: Number(brandForm.delivery_fee_usd) || 0,
        delivery_notes: brandForm.delivery_notes.trim(),
      };

      saveCreatorBrandProfile(savedBrand.id, profileData);
      setSelectedBrand(savedBrand);

      // Immediately pre-populate current new-drop form if not editing an existing drop
      if (!isEditingExisting) {
        setEditionForm(prev => ({
          ...prev,
          instagram: profileData.instagram,
          twitter: profileData.twitter,
          whatsapp: profileData.whatsapp,
          support_email: profileData.support_email,
          allows_delivery: profileData.allows_delivery,
          delivery_fee_usd: profileData.delivery_fee_usd,
          delivery_notes: profileData.delivery_notes,
        }));
        setBatchForm(prev => ({
          ...prev,
          pickup_name: profileData.pickup_name,
          pickup_address: profileData.pickup_address,
          pickup_city: profileData.pickup_city,
          pickup_country: profileData.pickup_country,
          pickup_instructions: profileData.pickup_instructions || prev.pickup_instructions,
        }));
        setHasAutoFilledDefaults(true);
      }

      setBrandModalMode(null);
      showToast(
        brandModalMode === 'edit' ? '✓ Brand Profile Updated' : '✓ Creator Account Registered',
        brandModalMode === 'edit'
          ? 'Your saved brand details will auto-fill future drops.'
          : `${savedBrand.name} is registered and ready to launch drops.`
      );
    } catch (err: any) {
      console.error('Save brand profile failed:', err);
      showToast('✗ Registration Failed', err?.message || 'Could not save brand profile.');
    } finally {
      setIsSavingBrand(false);
    }
  };

  // Ensure the creator has an active, valid brand in Supabase brand_memberships
  const ensureValidBrand = async (): Promise<backendApi.Brand | null> => {
    const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (selectedBrand && uuidPattern.test(selectedBrand.id)) {
      return selectedBrand;
    }

    if (!user?.walletAddress) return null;

    // Check if user already owns any brands in database
    try {
      const brandsRes = await backendApi.getMyBrands();
      const existing = (brandsRes.brands || []).find(b => uuidPattern.test(b.id));
      if (existing) {
        setSelectedBrand(existing);
        setBrands(brandsRes.brands);
        return existing;
      }
    } catch (_) {}

    // If no registered brand exists yet, prompt the creator registration modal
    openBrandModal('create');
    return null;
  };

  // Load brands and managed data
  useEffect(() => {
    async function loadCreatorData() {
      if (!isSignedIn) {
        setLoading(false);
        return;
      }

      setLoading(true);
      getLiveSolPrice().then(({ price }) => {
        if (price > 0) setLiveSolPrice(price);
      }).catch(() => {});
      try {
        const brandsRes = await backendApi.getMyBrands().catch(() => ({ brands: [] }));
        const userBrands = brandsRes.brands || [];

        const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        const validBrand = selectedBrand && userBrands.some(b => b.id === selectedBrand.id)
          ? userBrands.find(b => b.id === selectedBrand.id)
          : userBrands.find(b => uuidPattern.test(b.id)) || userBrands[0];

        setBrands(userBrands);
        if (validBrand) {
          setSelectedBrand(validBrand);
        } else {
          setSelectedBrand(null);
        }

        // Fetch managed editions
        const managedList = await getEditions(false);
        setEditions(managedList);

        // Fetch batches for each edition
        const batchMap: Record<string, backendApi.Batch[]> = {};
        for (const ed of managedList) {
          try {
            const res = await backendApi.getMyBatches({ editionId: ed.id });
            if (res?.batches) {
              batchMap[ed.id] = res.batches;
              // Fetch authoritative on-chain batch orders strictly from backend (never merge browser localStorage,
              // which causes cross-device discrepancies and inflates unit counts with stale test records)
              for (const b of res.batches) {
                try {
                  const oRes = await backendApi.getBatchOrders(b.id);
                  const resolvedList = Array.isArray(oRes?.orders) ? oRes.orders : [];
                  setOrdersByBatch((prev) => ({ ...prev, [b.id]: resolvedList }));
                } catch (_) {
                  setOrdersByBatch((prev) => ({ ...prev, [b.id]: prev[b.id] || [] }));
                }
              }
            }
          } catch (_) {}
        }
        setBatchesByEdition(batchMap);
        if (!isEditingExisting && validBrand) {
          applyCreatorDefaults(validBrand.id, managedList, batchMap);
        }
      } catch (err) {
        console.error('Error loading creator studio data:', err);
      } finally {
        setLoading(false);
      }
    }

    loadCreatorData();
  }, [isSignedIn, user?.walletAddress, selectedBrand?.id]);

  // Handle Image Upload for Edition Draft
  const handleImageSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;

    const availableSlots = 10 - editionForm.images.length;
    const filesToProcess = Array.from(files).slice(0, availableSlots);

    const newImages: ApparelImage[] = filesToProcess.map((file, idx) => ({
      url: URL.createObjectURL(file),
      tag: editionForm.images.length === 0 && idx === 0 ? 'Front View' : `Look ${editionForm.images.length + idx + 1}`,
      file,
    }));

    setEditionForm(prev => ({
      ...prev,
      images: [...prev.images, ...newImages],
    }));
  };

  const removeImage = async (index: number) => {
    const img = editionForm.images[index];
    if (img.path && editingEditionId) {
      try {
        await deleteEditionImage(editingEditionId, img.path);
        showToast('Image Removed', 'Lookbook photo removed from storage.');
      } catch (err) {
        console.warn('Image deletion error:', err);
      }
    } else if (img.file && img.url.startsWith('blob:')) {
      URL.revokeObjectURL(img.url);
    }
    setEditionForm(prev => ({
      ...prev,
      images: prev.images.filter((_, i) => i !== index),
    }));
  };

  const handleResetToNew = () => {
    clearWizardDraft();
    setIsEditingExisting(false);
    setEditingEditionId('');
    setEditingBatchId(null);
    setEditingBatchRevision(1);
    setIsSlugManuallyEdited(false);

    const defaults = resolveCreatorDefaults(selectedBrand?.id, editions, batchesByEdition);
    setHasAutoFilledDefaults(Boolean(defaults));

    setEditionForm({
      id: '',
      name: '',
      description: '',
      price_usd: '',
      max_supply: 50,
      fabric: '',
      headpiece: '',
      embroidery: '',
      instagram: defaults?.instagram || '',
      twitter: defaults?.twitter || '',
      whatsapp: defaults?.whatsapp || '',
      support_email: defaults?.support_email || '',
      allows_delivery: defaults?.allows_delivery ?? false,
      delivery_fee_usd: defaults?.delivery_fee_usd ?? 0,
      delivery_notes: defaults?.delivery_notes || '',
      images: [],
    });

    if (defaults) {
      setBatchForm(prev => ({
        ...prev,
        pickup_name: defaults.pickup_name || prev.pickup_name,
        pickup_address: defaults.pickup_address || prev.pickup_address,
        pickup_city: defaults.pickup_city || prev.pickup_city,
        pickup_country: defaults.pickup_country || prev.pickup_country,
        pickup_instructions: defaults.pickup_instructions || prev.pickup_instructions,
      }));
    }

    setDeployResult(null);
    setWizardStep(1);
    setActiveTab('wizard');
    showToast(
      'New Drop Form Ready',
      defaults ? 'Brand & collection details auto-filled from your saved profile.' : 'Configure your fresh collection pieces.'
    );
  };

  const handleEditEdition = (ed: any) => {
    setIsEditingExisting(true);
    setEditingEditionId(ed.id);
    setIsSlugManuallyEdited(true);

    const socials = ed.social_links || getEditionSocialLinks(ed.id, ed.brand_id) || {};
    const deliveryOpt = ed.allows_delivery !== undefined
      ? { allows_delivery: Boolean(ed.allows_delivery), delivery_fee_usd: ed.delivery_fee_usd || 0, delivery_notes: ed.delivery_notes || '' }
      : getEditionDeliveryOption(ed.id);

    setEditionForm({
      id: ed.id,
      name: ed.name || '',
      description: ed.description || '',
      price_usd: ed.price_usd != null ? String(ed.price_usd) : '',
      max_supply: ed.max_supply != null ? String(ed.max_supply) : 50,
      fabric: ed.fabric || '',
      headpiece: ed.headpiece || '',
      embroidery: ed.embroidery || '',
      instagram: socials.instagram || '',
      twitter: socials.twitter || '',
      whatsapp: socials.whatsapp || '',
      support_email: socials.support_email || '',
      allows_delivery: deliveryOpt.allows_delivery,
      delivery_fee_usd: deliveryOpt.delivery_fee_usd,
      delivery_notes: deliveryOpt.delivery_notes,
      images: (ed.images || []).map((img: any) => ({
        url: img.url,
        tag: img.tag || 'Look',
        path: img.path,
      })),
    });

    const edBatches = batchesByEdition[ed.id] || [];
    if (edBatches.length > 0) {
      const b = edBatches[0];
      setEditingBatchId(b.id);
      setEditingBatchRevision(b.revision || 1);
      const primaryLoc = b.pickup_locations?.[0];
      setBatchForm({
        name: b.name || 'Batch 01',
        opens_at: b.opens_at && new Date(b.opens_at).getTime() > Date.now() + 60000
          ? new Date(b.opens_at).toISOString().slice(0, 16)
          : new Date(Date.now() + 60000).toISOString().slice(0, 16),
        closes_at: b.closes_at ? new Date(b.closes_at).toISOString().slice(0, 16) : new Date(Date.now() + 86400000 * 7).toISOString().slice(0, 16),
        production_starts_at: b.production_starts_at ? new Date(b.production_starts_at).toISOString().slice(0, 16) : new Date(Date.now() + 86400000 * 10).toISOString().slice(0, 16),
        release_at: b.release_at ? new Date(b.release_at).toISOString().slice(0, 16) : new Date(Date.now() + 86400000 * 25).toISOString().slice(0, 16),
        pickup_name: primaryLoc?.name || 'Circuit Atelier Hub',
        pickup_address: primaryLoc?.address?.split(',')[0]?.trim() || '14 Adeola Odeku Street, Victoria Island',
        pickup_city: primaryLoc?.city || 'Lagos',
        pickup_country: primaryLoc?.country || 'Nigeria',
        pickup_instructions: primaryLoc?.instructions || 'Please present your digital passport reference upon collection.',
      });
    } else {
      setEditingBatchId(null);
    }

    setDeployResult(null);
    setActiveTab('wizard');
    setWizardStep(1);
    showToast('✓ Loaded Draft', `Loaded "${ed.name || ed.id}" for editing.`);
  };

  const handleSaveDraft = async () => {
    const activeBrand = await ensureValidBrand();
    if (!activeBrand) {
      showToast('Brand Required', 'Please connect your creator wallet to initialize your atelier brand.');
      return;
    }
    if (!editionForm.name.trim()) {
      showToast('Name Required', 'Please enter a name for this collection.');
      return;
    }

    const slugId = (isEditingExisting && editingEditionId)
      ? editingEditionId
      : (editionForm.id.trim() || editionForm.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')).slice(0, 32);

    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slugId)) {
      showToast('Invalid ID', 'Collection ID must be lowercase alphanumeric words separated by hyphens (max 32 chars).');
      return;
    }

    setIsSavingDraft(true);
    try {
      const formattedSocials = formatSocialLinks(editionForm);
      const deliveryFields = {
        allows_delivery: Boolean(editionForm.allows_delivery),
        delivery_fee_usd: editionForm.allows_delivery
          ? Math.round((Number(editionForm.delivery_fee_usd) || 0) * 100) / 100
          : 0,
        delivery_notes: editionForm.delivery_notes.trim().slice(0, 2000),
      };
      if (isEditingExisting && editingEditionId) {
        await backendApi.updateEditionDraft(editingEditionId, {
          name: editionForm.name.trim(),
          description: editionForm.description.trim(),
          price_usd: Number(editionForm.price_usd) || 0,
          max_supply: Number(editionForm.max_supply) || 50,
          fabric: editionForm.fabric.trim(),
          headpiece: editionForm.headpiece.trim(),
          embroidery: editionForm.embroidery.trim(),
          social_links: formattedSocials,
          ...deliveryFields,
        });
      } else {
        await backendApi.createEdition({
          id: slugId,
          brand_id: activeBrand.id,
          name: editionForm.name.trim(),
          description: editionForm.description.trim(),
          price_usd: Number(editionForm.price_usd) || 0,
          max_supply: Number(editionForm.max_supply) || 50,
          fabric: editionForm.fabric.trim(),
          headpiece: editionForm.headpiece.trim(),
          embroidery: editionForm.embroidery.trim(),
          social_links: formattedSocials,
          ...deliveryFields,
        });
        setIsEditingExisting(true);
        setEditingEditionId(slugId);
        setEditionForm(prev => ({ ...prev, id: slugId }));
      }

      // Persist social trust signals
      saveEditionSocialLinks(slugId, {
        instagram: editionForm.instagram.trim() || undefined,
        twitter: editionForm.twitter.trim() || undefined,
        whatsapp: editionForm.whatsapp.trim() || undefined,
        support_email: editionForm.support_email.trim() || undefined,
      });

      // Persist doorstep delivery configuration
      saveEditionDeliveryOption(slugId, {
        allows_delivery: Boolean(editionForm.allows_delivery),
        delivery_fee_usd: Number(editionForm.delivery_fee_usd) || 0,
        delivery_notes: editionForm.delivery_notes.trim(),
      });

      // Remember brand/creator defaults for future drops
      saveCreatorBrandProfile(activeBrand.id, {
        instagram: editionForm.instagram.trim(),
        twitter: editionForm.twitter.trim(),
        whatsapp: editionForm.whatsapp.trim(),
        support_email: editionForm.support_email.trim(),
        pickup_name: batchForm.pickup_name.trim(),
        pickup_address: batchForm.pickup_address.trim(),
        pickup_city: batchForm.pickup_city.trim(),
        pickup_country: batchForm.pickup_country.trim(),
        pickup_instructions: batchForm.pickup_instructions.trim(),
        allows_delivery: Boolean(editionForm.allows_delivery),
        delivery_fee_usd: Number(editionForm.delivery_fee_usd) || 0,
        delivery_notes: editionForm.delivery_notes.trim(),
      });

      // Remember brand/creator defaults for future drops
      saveCreatorBrandProfile(activeBrand.id, {
        instagram: editionForm.instagram.trim(),
        twitter: editionForm.twitter.trim(),
        whatsapp: editionForm.whatsapp.trim(),
        support_email: editionForm.support_email.trim(),
        pickup_name: batchForm.pickup_name.trim(),
        pickup_address: batchForm.pickup_address.trim(),
        pickup_city: batchForm.pickup_city.trim(),
        pickup_country: batchForm.pickup_country.trim(),
        pickup_instructions: batchForm.pickup_instructions.trim(),
        allows_delivery: Boolean(editionForm.allows_delivery),
        delivery_fee_usd: Number(editionForm.delivery_fee_usd) || 0,
        delivery_notes: editionForm.delivery_notes.trim(),
      });

      // Upload new images
      for (let i = 0; i < editionForm.images.length; i++) {
        const img = editionForm.images[i];
        if (img.file) {
          const uploaded = await uploadEditionImage(img.file, slugId, img.tag);
          if (uploaded) {
            editionForm.images[i] = {
              url: uploaded.url,
              tag: img.tag,
              path: uploaded.path,
            };
          }
        }
      }

      // Save or update batch draft if filled
      if (batchForm.name.trim()) {
        const opensMs = new Date(batchForm.opens_at).getTime();
        const closesMs = new Date(batchForm.closes_at).getTime();
        const prodMs = new Date(batchForm.production_starts_at).getTime();
        const relMs = new Date(batchForm.release_at).getTime();

        const safeOpens = new Date(opensMs);
        safeOpens.setMilliseconds(0);
        const safeCloses = new Date(closesMs);
        safeCloses.setMilliseconds(0);
        const safeProd = new Date(prodMs);
        safeProd.setMilliseconds(0);
        const safeRel = new Date(relMs);
        safeRel.setMilliseconds(0);

        const fullAddress = `${batchForm.pickup_address}, ${batchForm.pickup_city}, ${batchForm.pickup_country}`.slice(0, 500);
        const batchPayload = {
          name: batchForm.name.trim(),
          opens_at: safeOpens.toISOString(),
          closes_at: safeCloses.toISOString(),
          production_starts_at: safeProd.toISOString(),
          release_at: safeRel.toISOString(),
          pickup_locations: [
            {
              name: batchForm.pickup_name.trim() || 'Circuit Atelier Station',
              address: fullAddress,
              instructions: batchForm.pickup_instructions.trim(),
            },
          ],
        };

        if (editingBatchId) {
          try {
            let currentRev = editingBatchRevision;
            try {
              const fresh = await backendApi.getMyBatchById(editingBatchId);
              if (fresh?.batch?.revision) currentRev = fresh.batch.revision;
            } catch (_) {}
            const res = await backendApi.updateBatchDraft(editingBatchId, batchPayload, currentRev);
            if (res?.batch?.revision) setEditingBatchRevision(res.batch.revision);
          } catch (bErr) {
            console.warn('Batch draft update note:', bErr);
          }
        } else if (closesMs > opensMs) {
          try {
            const res = await backendApi.createBatchDraft({
              edition_id: slugId,
              ...batchPayload,
            });
            if (res?.batch) {
              setEditingBatchId(res.batch.id);
              setEditingBatchRevision(res.batch.revision || 1);
            }
          } catch (bErr) {
            console.warn('Batch draft create note:', bErr);
          }
        }
      }

      const updated = await getEditions(false);
      setEditions(updated);
      showToast('✓ Draft Saved', 'Collection draft saved to database successfully.');
    } catch (err: any) {
      console.error('Save draft error:', err);
      showToast('✗ Save Failed', err?.message || 'Failed to save draft changes.');
    } finally {
      setIsSavingDraft(false);
    }
  };

  // Validation for Step 1: Garment Design
  const validateStep1 = (): boolean => {
    if (!editionForm.name.trim()) {
      showToast('Drop Name Required', 'Please enter a name for your garment.');
      return false;
    }
    const slugId = (isEditingExisting && editingEditionId)
      ? editingEditionId
      : (editionForm.id.trim() || slugify(editionForm.name)).slice(0, 32);
    if (!slugId || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slugId)) {
      showToast('Drop Link Required', 'Please enter a valid lowercase drop link (e.g. yellow-gown).');
      return false;
    }
    if (!editionForm.description.trim()) {
      showToast('Description Required', 'Please add a description of your garment and inspiration.');
      return false;
    }
    if (!editionForm.fabric.trim()) {
      showToast('Main Fabric Required', 'Please specify the main fabric used (e.g. Duchess Satin).');
      return false;
    }
    if (!editionForm.headpiece.trim()) {
      showToast('Headpiece / Accent Required', 'Please specify the headpiece or accent detail.');
      return false;
    }
    if (!editionForm.embroidery.trim()) {
      showToast('Finishing Details Required', 'Please describe the finishing & details (e.g. Hand-sewn trim).');
      return false;
    }
    const priceUsd = Number(editionForm.price_usd);
    if (!editionForm.price_usd || isNaN(priceUsd) || priceUsd <= 0) {
      showToast('Price Required', 'Please enter a valid price in USD (greater than $0).');
      return false;
    }
    const maxSupply = Number(editionForm.max_supply);
    if (!editionForm.max_supply || isNaN(maxSupply) || maxSupply <= 0) {
      showToast('Pieces Available Required', 'Please specify the available pieces cap (at least 1).');
      return false;
    }
    if (!editionForm.images || editionForm.images.length === 0) {
      showToast('Photos Required', 'Please upload at least 1 photo for your garment before continuing.');
      return false;
    }
    return true;
  };

  // Validation for Step 2: Preorder Terms & Pickup
  const validateStep2 = (): boolean => {
    if (!batchForm.name.trim()) {
      showToast('Preorder Run Name Required', 'Please enter a preorder run name.');
      return false;
    }
    if (scheduleMode === 'scheduled' && !batchForm.opens_at) {
      showToast('Orders Open Required', 'Please specify when orders should open.');
      return false;
    }
    if (!batchForm.closes_at) {
      showToast('Orders Close Required', 'Please specify when orders should close.');
      return false;
    }
    if (!batchForm.production_starts_at) {
      showToast('Production Start Required', 'Please specify when production starts.');
      return false;
    }
    if (!batchForm.release_at) {
      showToast('Pickup Date Required', 'Please specify when garments will be ready for collection.');
      return false;
    }

    const opensMs = scheduleMode === 'immediate' ? Date.now() + 900000 : new Date(batchForm.opens_at).getTime();
    const closesMs = new Date(batchForm.closes_at).getTime();
    const prodMs = new Date(batchForm.production_starts_at).getTime();
    const relMs = new Date(batchForm.release_at).getTime();

    if (closesMs <= opensMs) {
      showToast('Invalid Dates', 'Orders closing date must be after opening date.');
      return false;
    }
    if (prodMs < closesMs + 48 * 3600000) {
      showToast('Invalid Dates', 'Production start must be at least 48 hours after orders close.');
      return false;
    }
    if (relMs <= prodMs) {
      showToast('Invalid Dates', 'Pickup date must be after production starts.');
      return false;
    }

    if (!batchForm.pickup_name.trim()) {
      showToast('Pickup Location Name Required', 'Please enter the pickup location name.');
      return false;
    }
    if (!batchForm.pickup_city.trim()) {
      showToast('City Required', 'Please specify the pickup city.');
      return false;
    }
    if (!batchForm.pickup_country.trim()) {
      showToast('Country Required', 'Please specify the pickup country.');
      return false;
    }
    if (!batchForm.pickup_address.trim()) {
      showToast('Street Address Required', 'Please enter the physical street address for pickup.');
      return false;
    }
    if (!batchForm.pickup_instructions.trim()) {
      showToast('Note for Buyers Required', 'Please provide instructions or notes for buyers collecting the piece.');
      return false;
    }

    return true;
  };

  // 3-Step Wizard Execution: Deploy Preorder Vault to Solana
  const deployWithOpeningTime = async (safeOpensMs: number) => {
    const activeBrand = await ensureValidBrand();
    if (!activeBrand) {
      showToast('Brand Required', 'Please connect and sign in with your creator wallet to initialize your atelier brand.');
      return;
    }

    if (!signTransaction) {
      showToast('Wallet Signature Required', 'Please connect your Phantom wallet to co-sign the on-chain vault.');
      return;
    }

    if (!validateStep1()) {
      setWizardStep(1);
      return;
    }

    if (!validateStep2()) {
      setWizardStep(2);
      return;
    }

    const priceUsd = Number(editionForm.price_usd);
    const maxSupply = Number(editionForm.max_supply);
    const slugId = (isEditingExisting && editingEditionId)
      ? editingEditionId
      : (editionForm.id.trim() || slugify(editionForm.name)).slice(0, 32);

    const closesMs = Math.max(new Date(batchForm.closes_at).getTime(), safeOpensMs + 86400000);
    const prodMs = Math.max(new Date(batchForm.production_starts_at).getTime(), closesMs + 48 * 3600000 + 3600000);
    const relMs = Math.max(new Date(batchForm.release_at).getTime(), prodMs + 86400000);

    if (closesMs <= safeOpensMs) {
      showToast('Invalid Dates', 'Preorder closing date must be after opening date.');
      return;
    }
    if (prodMs < closesMs + 48 * 3600000) {
      showToast('Invalid Dates', 'Production start must be at least 48 hours after batch closing.');
      return;
    }
    if (relMs <= prodMs) {
      showToast('Invalid Dates', 'Release date must be after production start.');
      return;
    }

    if (selectedBrand?.suspended_at) {
      showToast('Brand Suspended', selectedBrand.suspension_reason || 'Your brand is currently suspended by Circuit Admin and cannot publish new drops.');
      return;
    }
    setIsDeploying(true);
    setDeployResult(null);

    try {
      // Step A: Save or Update Edition Draft
      setDeployStepText('1/4 Saving collection design metadata...');
      const formattedSocials = formatSocialLinks(editionForm);
      const deliveryFields = {
        allows_delivery: Boolean(editionForm.allows_delivery),
        delivery_fee_usd: editionForm.allows_delivery
          ? Math.round((Number(editionForm.delivery_fee_usd) || 0) * 100) / 100
          : 0,
        delivery_notes: editionForm.delivery_notes.trim().slice(0, 2000),
      };
      if (isEditingExisting && editingEditionId) {
        await backendApi.updateEditionDraft(editingEditionId, {
          name: editionForm.name.trim(),
          description: editionForm.description.trim(),
          price_usd: priceUsd,
          max_supply: maxSupply,
          fabric: editionForm.fabric.trim(),
          headpiece: editionForm.headpiece.trim(),
          embroidery: editionForm.embroidery.trim(),
          social_links: formattedSocials,
          ...deliveryFields,
        });
      } else {
        await backendApi.createEdition({
          id: slugId,
          brand_id: activeBrand.id,
          name: editionForm.name.trim(),
          description: editionForm.description.trim(),
          price_usd: priceUsd,
          max_supply: maxSupply,
          fabric: editionForm.fabric.trim(),
          headpiece: editionForm.headpiece.trim(),
          embroidery: editionForm.embroidery.trim(),
          social_links: formattedSocials,
          ...deliveryFields,
        });
      }

      saveEditionSocialLinks(slugId, {
        instagram: editionForm.instagram.trim() || undefined,
        twitter: editionForm.twitter.trim() || undefined,
        whatsapp: editionForm.whatsapp.trim() || undefined,
        support_email: editionForm.support_email.trim() || undefined,
      });

      saveEditionDeliveryOption(slugId, {
        allows_delivery: Boolean(editionForm.allows_delivery),
        delivery_fee_usd: Number(editionForm.delivery_fee_usd) || 0,
        delivery_notes: editionForm.delivery_notes.trim(),
      });

      // Remember brand/creator defaults for future drops
      saveCreatorBrandProfile(activeBrand.id, {
        instagram: editionForm.instagram.trim(),
        twitter: editionForm.twitter.trim(),
        whatsapp: editionForm.whatsapp.trim(),
        support_email: editionForm.support_email.trim(),
        pickup_name: batchForm.pickup_name.trim(),
        pickup_address: batchForm.pickup_address.trim(),
        pickup_city: batchForm.pickup_city.trim(),
        pickup_country: batchForm.pickup_country.trim(),
        pickup_instructions: batchForm.pickup_instructions.trim(),
        allows_delivery: Boolean(editionForm.allows_delivery),
        delivery_fee_usd: Number(editionForm.delivery_fee_usd) || 0,
        delivery_notes: editionForm.delivery_notes.trim(),
      });

      // Step B: Upload Media
      setDeployStepText('2/4 Synchronizing lookbook photography...');
      for (const img of editionForm.images) {
        if (img.file) {
          await uploadEditionImage(img.file, slugId, img.tag);
        }
      }

      // Step C: Create or Update Preorder Batch Draft
      setDeployStepText('3/4 Creating preorder batch terms...');
      const fullAddress = `${batchForm.pickup_address}, ${batchForm.pickup_city}, ${batchForm.pickup_country}`.slice(0, 500);
      const safeOpens = new Date(safeOpensMs);
      safeOpens.setMilliseconds(0);
      const safeCloses = new Date(closesMs);
      safeCloses.setMilliseconds(0);
      const safeProd = new Date(prodMs);
      safeProd.setMilliseconds(0);
      const safeRel = new Date(relMs);
      safeRel.setMilliseconds(0);

      const batchPayload = {
        name: batchForm.name.trim(),
        opens_at: safeOpens.toISOString(),
        closes_at: safeCloses.toISOString(),
        production_starts_at: safeProd.toISOString(),
        release_at: safeRel.toISOString(),
        pickup_locations: [
          {
            name: batchForm.pickup_name.trim() || 'Circuit Atelier Station',
            address: fullAddress,
            instructions: batchForm.pickup_instructions.trim(),
          },
        ],
      };

      let targetBatchId = editingBatchId;
      let targetBatchRevision = editingBatchRevision;

      if (editingBatchId) {
        // Fetch fresh revision to avoid BATCH_REVISION_CONFLICT
        let currentRev = targetBatchRevision;
        let canUpdate = true;
        try {
          const fresh = await backendApi.getMyBatchById(editingBatchId);
          if (fresh?.batch) {
            currentRev = fresh.batch.revision ?? targetBatchRevision;
            // If the batch was previously locked in 'initializing' but never deployed, updateDraft will fail with BATCH_NOT_EDITABLE.
            // In that case, we should create a fresh batch draft rather than crashing on the dead batch.
            if (fresh.batch.chain_status === 'initializing' && !fresh.batch.chain_batch_address) {
              canUpdate = false;
            }
          }
        } catch (_) {}

        if (canUpdate) {
          try {
            const updatedBatchRes = await backendApi.updateBatchDraft(editingBatchId, batchPayload, currentRev);
            if (updatedBatchRes?.batch?.revision) {
              targetBatchRevision = updatedBatchRes.batch.revision ?? targetBatchRevision;
            }
          } catch (updateErr: any) {
            if (updateErr?.message?.includes('BATCH_NOT_EDITABLE') || updateErr?.error?.includes('BATCH_NOT_EDITABLE')) {
              canUpdate = false;
            } else {
              throw updateErr;
            }
          }
        }

        if (!canUpdate) {
          const batchRes = await backendApi.createBatchDraft({
            edition_id: slugId,
            ...batchPayload,
          });
          targetBatchId = batchRes.batch.id;
          targetBatchRevision = batchRes.batch.revision || 1;
          setEditingBatchId(targetBatchId);
          setEditingBatchRevision(targetBatchRevision);
        }
      } else {
        const batchRes = await backendApi.createBatchDraft({
          edition_id: slugId,
          ...batchPayload,
        });
        targetBatchId = batchRes.batch.id;
        targetBatchRevision = batchRes.batch.revision || 1;
        setEditingBatchId(targetBatchId);
        setEditingBatchRevision(targetBatchRevision);
      }

      if (!targetBatchId) {
        throw new Error('Failed to resolve batch for deployment.');
      }

      // Step D: On-Chain Vault Deployment
      setDeployStepText('4/4 Please approve vault initialization in Phantom...');
      showToast('Phantom Approval Required', 'Please confirm the on-chain vault creation transaction in Phantom.');

      // Convert USD price to on-chain lamports using live market oracle
      const liveOracle = await getLiveSolPrice();
      const activeRate = liveOracle.price || liveSolPrice || DEFAULT_SOL_MARKET_PRICE;
      const rawLamports = Math.floor((Number(editionForm.price_usd || 30) / activeRate) * 1e9);
      const unitLamports = String(Math.max(rawLamports, 1000000));

      const initResult = await executeBatchInitialize(
        targetBatchId,
        {
          expected_revision: targetBatchRevision,
          unit_price_lamports: unitLamports,
        },
        signTransaction
      );

      clearWizardDraft();
      setDeployResult({
        editionId: slugId,
        batchId: targetBatchId,
        signature: initResult?.signature || '',
        solscanUrl: initResult?.solscanUrl || (initResult?.signature ? solscanTxUrl(initResult.signature) : ''),
      });

      showToast('✓ Vault Initialized', 'Collection is now published and live on the storefront!');

      // Reload directory
      const updatedList = await getEditions(false);
      setEditions(updatedList);
    } catch (err: any) {
      console.error('Deployment failure:', err);
      const userMsg = parseSolanaError(err);
      showToast('✗ Deployment Notice', userMsg);
    } finally {
      setIsDeploying(false);
      setDeployStepText('');
    }
  };

  const handleDeployToSolana = async () => {
    if (!validateStep1()) {
      setWizardStep(1);
      return;
    }
    if (!validateStep2()) {
      setWizardStep(2);
      return;
    }

    const nowMs = Date.now();
    let rawOpensMs = new Date(batchForm.opens_at).getTime();

    // In immediate mode: deploy with safe 15-minute future buffer automatically
    if (scheduleMode === 'immediate') {
      const immediateOpensMs = nowMs + 900000; // 15 mins
      deployWithOpeningTime(immediateOpensMs);
      return;
    }

    // In scheduled mode: check if the selected launch time has passed or is < 10 mins away
    const minBufferMs = 600000; // 10 minutes
    if (isNaN(rawOpensMs) || rawOpensMs < nowMs + minBufferMs) {
      const pastTimeStr = !isNaN(rawOpensMs) ? new Date(rawOpensMs).toLocaleString() : 'Selected date';
      setScheduleWarningModal({
        isOpen: true,
        pastTimeStr,
        onAutoAdjustAndPublish: () => {
          setScheduleWarningModal(prev => ({ ...prev, isOpen: false }));
          setScheduleMode('immediate');
          const autoOpens = new Date(Date.now() + 900000);
          setBatchForm(prev => ({ ...prev, opens_at: autoOpens.toISOString().slice(0, 16) }));
          deployWithOpeningTime(autoOpens.getTime());
        },
      });
      return;
    }

    deployWithOpeningTime(rawOpensMs);
  };

  // Fetch live on-chain escrow vault summaries (prefetched on studio load + refreshed on My Earnings tab)
  const refreshEscrowSummaries = useCallback(async (batchMap: Record<string, backendApi.Batch[]>) => {
    const initializedBatches = Object.values(batchMap)
      .flat()
      .filter((b) => b.chain_status === 'initialized');

    if (initializedBatches.length === 0) {
      setEscrowSyncedOnce(true);
      setIsSyncingEscrow(false);
      setEscrowFailedIds([]);
      return;
    }

    setIsSyncingEscrow(true);
    try {
      const results = await Promise.all(
        initializedBatches.map(async (b) => {
          try {
            const res = await backendApi.getBatchEscrow(b.id);
            if (res?.escrow) return { id: b.id, escrow: res.escrow, ok: true as const };
            return { id: b.id, escrow: null, ok: false as const };
          } catch {
            return { id: b.id, escrow: null, ok: false as const };
          }
        })
      );

      const next: Record<string, backendApi.EscrowSummary> = {};
      const failed: string[] = [];
      for (const r of results) {
        if (r.ok && r.escrow) {
          next[r.id] = r.escrow;
        } else {
          failed.push(r.id);
        }
      }

      if (Object.keys(next).length > 0) {
        setEscrowByBatch((prev) => ({ ...prev, ...next }));
      }
      setEscrowFailedIds(failed);
      setEscrowLastSyncedAt(Date.now());
    } finally {
      setEscrowSyncedOnce(true);
      setIsSyncingEscrow(false);
    }
  }, []);

  // Prefetch escrow summaries as soon as batches load so My Earnings is instant (no 0.0000 SOL flash)
  useEffect(() => {
    if (loading) return;
    refreshEscrowSummaries(batchesByEdition);
  }, [loading, batchesByEdition, refreshEscrowSummaries]);

  // Tick countdown clock & refresh on-chain escrow when My Earnings tab is open
  useEffect(() => {
    if (activeTab !== 'claims') return;
    setEarningsNowMs(Date.now());
    const ticker = setInterval(() => setEarningsNowMs(Date.now()), 30000);
    if (!loading) {
      refreshEscrowSummaries(batchesByEdition);
    }
    return () => clearInterval(ticker);
  }, [activeTab, loading, batchesByEdition, refreshEscrowSummaries]);

  // Creator Escrow Payout Claim (Advance 30% / Balance 70%) — real Phantom sign + Solana broadcast
  const handleClaimPayout = async (batchId: string, action: 'advance' | 'balance') => {
    if (!signTransaction) {
      showToast('Wallet Required', 'Please connect your Phantom wallet to sign and claim funds.');
      triggerConnect();
      return;
    }

    const label = action === 'advance' ? '30% Advance' : '70% Balance';
    setClaimingBatchId(batchId);
    setClaimingAction(action);
    setClaimStep('prepare');
    try {
      const res = await executeVerifiedBatchClaim(batchId, action, signTransaction, (step) => {
        setClaimStep(step);
        if (step === 'sign') showToast('Confirm in Phantom', `Approve the ${label} payout transaction in Phantom.`);
        if (step === 'submit') showToast('Broadcasting', 'Submitting payout claim to Solana Devnet...');
        if (step === 'confirm') showToast('Confirming', 'Waiting for Solana confirmation...');
      });

      showToast('✓ Payout Claimed', `${label} transferred to your brand payout wallet on Solana!`);

      // Optimistically mark claimed right away (Solana finalized commitment takes ~25-35s,
      // so GET /escrow may briefly still return the pre-finalized state right after 'confirmed')
      setEscrowByBatch((prev) => {
        const cur = prev[batchId];
        if (!cur) return prev;
        const net = Math.max(
          0,
          Number(cur.total_deposited || 0) - Number(cur.total_cancelled || 0) - Number(cur.total_admin_refunded || 0)
        );
        const alreadyPaid = Number(cur.total_seller_paid || 0);
        const addedPaid =
          action === 'advance'
            ? Math.max(0, Math.floor(net * 0.3) - alreadyPaid)
            : Math.max(0, net - alreadyPaid);
        return {
          ...prev,
          [batchId]: {
            ...cur,
            advance_claimed: action === 'advance' ? true : cur.advance_claimed,
            balance_claimed: action === 'balance' ? true : cur.balance_claimed,
            total_seller_paid: String(alreadyPaid + addedPaid),
          },
        };
      });

      // Refresh live on-chain escrow summary once finalized state catches up
      try {
        const refreshed = await backendApi.getBatchEscrow(batchId);
        if (
          refreshed?.escrow &&
          ((action === 'advance' && refreshed.escrow.advance_claimed) ||
            (action === 'balance' && refreshed.escrow.balance_claimed))
        ) {
          setEscrowByBatch((prev) => ({ ...prev, [batchId]: refreshed.escrow }));
        }
      } catch {
        // Keep optimistic claimed state
      }

      if (res?.signature) {
        console.log(`⚡ Circuit: ${label} claimed — ${res.solscanUrl}`);
      }
    } catch (err: any) {
      console.error('Claim error:', err);
      const rawMsg = String(err?.message || err?.error || '');
      if (/reject|cancel|denied/i.test(rawMsg)) {
        showToast('Claim Cancelled', 'Transaction was cancelled in Phantom.');
      } else {
        showToast('✗ Claim Failed', parseSolanaError(err) || rawMsg || 'Payout window not yet open or already claimed.');
      }
    } finally {
      setClaimingBatchId(null);
      setClaimingAction(null);
      setClaimStep('idle');
    }
  };

  // Not signed in state
  if (!isSignedIn) {
    return (
      <div className="min-h-screen bg-black text-white flex flex-col selection:bg-white selection:text-black">
        <main className="flex-1 flex items-center justify-center px-6 pt-24 pb-12">
          <div className="card-glass max-w-lg w-full p-8 md:p-12 flex flex-col items-center text-center gap-6 border-white/10 rounded-3xl animate-fade-in">
            <div className="w-16 h-16 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-center text-2xl shadow-inner">
              ✂️
            </div>
            <div>
              <span className="text-[0.6rem] font-bold uppercase tracking-[0.25em] text-[#666] font-mono block mb-2">
                Circuit — Brand Atelier
              </span>
              <h1 className="text-3xl md:text-4xl font-bold tracking-tight">Creator Studio</h1>
              <p className="text-sm text-[#888] leading-relaxed mt-3">
                Connect your brand authority wallet to architect limited collections, launch smart contract escrow vaults, and inspect production demand.
              </p>
            </div>
            <button
              onClick={triggerConnect}
              disabled={isAuthenticating}
              className="btn-circuit w-full justify-center py-4 text-xs font-bold uppercase tracking-wider"
            >
              <span>{isAuthenticating ? 'Connecting Phantom...' : 'Connect Designer Wallet'}</span>
            </button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-[calc(100vh-68px)] bg-black text-white flex flex-col selection:bg-white selection:text-black">
      <main className="flex-1 section-container pt-4 sm:pt-6 pb-14">
        {/* Studio Header */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-3 sm:gap-4 pb-4 border-b border-white/[0.08] mb-5">
          <div>
            <div className="flex items-center gap-2 mb-1 font-mono">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span className="text-[0.6rem] font-bold uppercase tracking-widest text-emerald-400">Your Studio is Live</span>
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Creator Studio</h1>
            <p className="text-[#888] text-xs sm:text-sm mt-1 max-w-md">
              Create drops, track orders, and get paid safely.
            </p>
          </div>

          {/* Active Brand Selector, Profile Controls & Wallet Pill */}
          <div className="flex flex-wrap items-center gap-2.5">
            {brands.length > 0 ? (
              <>
                <div className="flex items-center gap-2 bg-white/[0.03] border border-white/10 rounded-2xl p-1.5 pl-3">
                  <span className="text-[0.65rem] uppercase font-bold text-[#666] font-mono">Brand:</span>
                  <select
                    value={selectedBrand?.id || ''}
                    onChange={(e) => {
                      const b = brands.find(item => item.id === e.target.value);
                      if (b) {
                        setSelectedBrand(b);
                        if (!isEditingExisting) {
                          applyCreatorDefaults(b.id, editions, batchesByEdition);
                        }
                      }
                    }}
                    className="bg-transparent text-xs text-white font-bold font-mono focus:outline-none cursor-pointer pr-2"
                  >
                    {brands.map(b => (
                      <option key={b.id} value={b.id} className="bg-black text-white">
                        {b.name}
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  onClick={() => openBrandModal('edit')}
                  className="px-3 py-1.5 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-xs font-mono text-white/80 hover:text-white transition-colors"
                >
                  ✎ Edit Profile
                </button>
                <button
                  type="button"
                  onClick={() => openBrandModal('create')}
                  className="px-3 py-1.5 rounded-2xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/10 text-xs font-mono text-white/80 hover:text-white transition-colors"
                >
                  + New Brand
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => openBrandModal('create')}
                className="px-3.5 py-1.5 rounded-2xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-xs font-mono text-emerald-300 font-bold transition-colors"
              >
                + Register Creator Brand
              </button>
            )}

            <div className="px-3 py-1.5 rounded-2xl bg-white/[0.03] border border-white/10 text-xs font-mono text-emerald-400 flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
              <span>{user?.walletAddress ? `${user.walletAddress.slice(0, 4)}...${user.walletAddress.slice(-4)}` : user?.email || 'Connected'}</span>
            </div>
          </div>
        </div>

        {/* Brand Suspension Notice Banner */}
        {selectedBrand?.suspended_at && (
          <div className="mb-5 p-4 rounded-2xl bg-red-500/10 border border-red-500/35 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2.5">
              <span className="w-2.5 h-2.5 rounded-full bg-red-400 shrink-0" />
              <div>
                <strong className="text-red-300 uppercase tracking-wider font-mono block">
                  Brand Suspended — Publishing Paused
                </strong>
                <span className="text-red-200/80">
                  {selectedBrand.suspension_reason
                    ? `Reason: ${selectedBrand.suspension_reason}`
                    : 'This brand has been temporarily suspended by Circuit Admin. Contact support to resolve open disputes.'}
                </span>
              </div>
            </div>
          </div>
        )}

        {/* Creator Account Onboarding Banner (shown when signed-in creator has no registered brand yet) */}
        {!loading && brands.length === 0 && (
          <div className="mb-8 p-6 sm:p-8 rounded-3xl bg-gradient-to-br from-emerald-500/[0.08] via-white/[0.03] to-transparent border border-emerald-500/25 flex flex-col md:flex-row md:items-center justify-between gap-6 animate-fade-in">
            <div className="flex flex-col gap-2 max-w-2xl">
              <span className="text-[0.65rem] font-mono font-bold uppercase tracking-[0.2em] text-emerald-400">
                Step 0 — Creator Registration
              </span>
              <h2 className="text-xl sm:text-2xl font-bold text-white">
                Register Your Brand Profile
              </h2>
              <p className="text-xs sm:text-sm text-[#aaa] leading-relaxed">
                Save your brand name, payout wallet, support contacts, and default collection point once. Every new drop you create will automatically pre-fill these details (and you can still edit them per drop).
              </p>
            </div>
            <button
              type="button"
              onClick={() => openBrandModal('create')}
              className="btn-circuit px-6 py-3.5 text-xs font-bold uppercase tracking-wider shrink-0"
            >
              <span>Complete Brand Registration →</span>
            </button>
          </div>
        )}

        {/* Studio Navigation Tabs */}
        <div className="flex gap-1.5 sm:gap-2 border-b border-white/[0.06] pb-3 mb-5 overflow-x-auto no-scrollbar">
          {[
            { id: 'wizard', label: '1. Create a New Drop', icon: '🚀' },
            { id: 'directory', label: loading ? '2. My Drops' : `2. My Drops (${editions.length})`, icon: '📁' },
            { id: 'demand', label: '3. Production Guide', icon: '✂️' },
            { id: 'claims', label: '4. My Earnings', icon: '💰' },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={`px-3.5 sm:px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 whitespace-nowrap ${
                activeTab === tab.id
                  ? 'bg-white text-black shadow-lg shadow-white/5'
                  : 'text-[#888] hover:text-white hover:bg-white/[0.04]'
              }`}
            >
              <span>{tab.icon}</span>
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        {/* ── TAB 1: 3-STEP "PUBLISH TO CHAIN" WIZARD ────────────────────────── */}
        {activeTab === 'wizard' && (
          <div className="max-w-4xl mx-auto flex flex-col gap-5 animate-fade-in">
            {/* Compact Step Progress Tracker */}
            <div className="grid grid-cols-3 gap-2 sm:gap-3">
              {[
                { num: 1, title: 'Your Piece', desc: 'Photos, fabric & details' },
                { num: 2, title: 'Schedule', desc: 'Dates & collection point' },
                { num: 3, title: 'Publish', desc: 'Approve & go live' },
              ].map((s) => (
                <button
                  type="button"
                  key={s.num}
                  onClick={() => {
                    if (isDeploying) return;
                    if (s.num === 1) {
                      setWizardStep(1);
                    } else if (s.num === 2) {
                      if (validateStep1()) setWizardStep(2);
                    } else if (s.num === 3) {
                      if (validateStep1() && validateStep2()) setWizardStep(3);
                    }
                  }}
                  className={`p-2.5 sm:p-3.5 rounded-xl sm:rounded-2xl border transition-all cursor-pointer text-left ${
                    wizardStep === s.num
                      ? 'bg-white/[0.05] border-white/30'
                      : wizardStep > s.num
                        ? 'bg-emerald-500/[0.04] border-emerald-500/25 opacity-80'
                        : 'bg-white/[0.01] border-white/10 opacity-45'
                  }`}
                >
                  <div className="flex items-center gap-1.5 sm:gap-2">
                    <span className={`w-5 h-5 rounded-full flex items-center justify-center text-[0.65rem] font-bold shrink-0 ${
                      wizardStep === s.num ? 'bg-white text-black' : wizardStep > s.num ? 'bg-emerald-400 text-black' : 'bg-white/10 text-white'
                    }`}>
                      {wizardStep > s.num ? '✓' : s.num}
                    </span>
                    <span className="text-[0.68rem] sm:text-xs font-bold text-white uppercase tracking-wider truncate">{s.title}</span>
                  </div>
                  <p className="hidden sm:block text-[0.65rem] text-[#777] font-mono pl-7 mt-0.5 truncate">{s.desc}</p>
                </button>
              ))}
            </div>

            {/* Editing Existing Collection Banner */}
            {isEditingExisting && (
              <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-xs font-mono text-amber-300 animate-fade-in">
                <div className="flex items-center gap-2.5">
                  <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />
                  <span>
                    Editing Collection: <strong className="text-white">{editingEditionId}</strong>
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleResetToNew}
                  className="text-[0.65rem] underline uppercase tracking-wider text-amber-400/80 hover:text-white transition-colors"
                >
                  Cancel & Start Fresh Drop
                </button>
              </div>
            )}

            {/* STEP 1: GARMENT DESIGN */}
            {wizardStep === 1 && (
              <div className="card-glass p-4 sm:p-6 border-white/10 rounded-2xl sm:rounded-3xl flex flex-col gap-5 animate-fade-in">
                <div className="border-b border-white/10 pb-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-xl font-bold">Step 1: Your Piece</h2>
                    <p className="text-xs text-[#888] mt-1">Add your garment details and photos.</p>
                  </div>
                  {hasAutoFilledDefaults && !isEditingExisting && (
                    <span className="text-[0.65rem] font-mono px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
                      ✓ Brand details auto-filled (editable)
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  <div className="flex flex-col gap-2">
                    <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                      Drop Name <span className="text-red-400 font-bold ml-1">*</span>
                    </label>
                    <input
                      type="text"
                      value={editionForm.name}
                      onChange={(e) => {
                        const newName = e.target.value;
                        setEditionForm(prev => {
                          const updated = { ...prev, name: newName };
                          if (!isEditingExisting && !isSlugManuallyEdited) {
                            updated.id = slugify(newName);
                          }
                          return updated;
                        });
                        setBatchForm(prev => {
                          if (prev.name === 'Inaugural Atelier Run — 01' || prev.name.endsWith('— Run 01')) {
                            return {
                              ...prev,
                              name: newName.trim() ? `${newName.trim()} — Run 01` : 'Inaugural Atelier Run — 01'
                            };
                          }
                          return prev;
                        });
                      }}
                      placeholder="e.g. Yellow Gown"
                      className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-white/30"
                    />
                  </div>

                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                        Drop Link <span className="text-red-400 font-bold ml-1">*</span>
                      </label>
                      {!isEditingExisting && editionForm.id && (
                        <span className="text-[0.6rem] font-mono text-emerald-400/80">
                          {isSlugManuallyEdited ? 'Customized' : 'Auto-derived'}
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      disabled={isEditingExisting}
                      value={editionForm.id}
                      onChange={(e) => {
                        const cleaned = e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);
                        if (!cleaned) {
                          setIsSlugManuallyEdited(false);
                          setEditionForm(prev => ({ ...prev, id: slugify(prev.name) }));
                        } else {
                          setIsSlugManuallyEdited(true);
                          setEditionForm(prev => ({ ...prev, id: cleaned }));
                        }
                      }}
                      placeholder="e.g. yellow-gown"
                      className={`bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white font-mono focus:outline-none focus:border-white/30 ${
                        isEditingExisting ? 'opacity-60 cursor-not-allowed' : ''
                      }`}
                    />
                    <div className="flex items-center justify-between text-[0.6rem] font-mono px-1 text-[#666]">
                      {isEditingExisting ? (
                        <span>Drop link is immutable once created.</span>
                      ) : (
                        <span>
                          Storefront link: <strong className="text-emerald-400 font-mono">/drop?edition={editionForm.id || 'your-link'}</strong>
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                    Description <span className="text-red-400 font-bold ml-1">*</span>
                  </label>
                  <textarea
                    rows={3}
                    value={editionForm.description}
                    onChange={(e) => setEditionForm(prev => ({ ...prev, description: e.target.value }))}
                    placeholder="Tell buyers about the look, the fabric and what inspired it."
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white focus:outline-none focus:border-white/30 resize-none"
                  />
                </div>

                {/* Specs Matrix */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  <div className="flex flex-col gap-2">
                    <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                      Main Fabric <span className="text-red-400 font-bold ml-1">*</span>
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Duchess Satin"
                      value={editionForm.fabric}
                      onChange={(e) => setEditionForm(prev => ({ ...prev, fabric: e.target.value }))}
                      className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                      Headpiece / Accent <span className="text-red-400 font-bold ml-1">*</span>
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Velvet flower accent"
                      value={editionForm.headpiece}
                      onChange={(e) => setEditionForm(prev => ({ ...prev, headpiece: e.target.value }))}
                      className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                      Finishing & Details <span className="text-red-400 font-bold ml-1">*</span>
                    </label>
                    <input
                      type="text"
                      placeholder="e.g. Hand-sewn trim, raw hem, metallic accents..."
                      value={editionForm.embroidery}
                      onChange={(e) => setEditionForm(prev => ({ ...prev, embroidery: e.target.value }))}
                      className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white focus:outline-none"
                    />
                  </div>
                </div>

                {/* Price and Cap */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="flex flex-col gap-2">
                    <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                      Price (USD) <span className="text-red-400 font-bold ml-1">*</span>
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={editionForm.price_usd}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditionForm(prev => ({ ...prev, price_usd: val }));
                      }}
                      placeholder="0.00"
                      className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white font-mono focus:outline-none focus:border-white/30"
                    />
                    <div className="flex items-center justify-between text-[0.6rem] font-mono text-[#888] px-1">
                      <span>≈ {Number(((Number(editionForm.price_usd) || 0) / (liveSolPrice || DEFAULT_SOL_MARKET_PRICE)).toFixed(4))} SOL</span>
                      <span className="text-emerald-400/80">1 SOL ≈ ${liveSolPrice.toFixed(2)}</span>
                    </div>
                  </div>
                  <div className="flex flex-col gap-2">
                    <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                      Pieces Available <span className="text-red-400 font-bold ml-1">*</span>
                    </label>
                    <input
                      type="number"
                      min="1"
                      value={editionForm.max_supply}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditionForm(prev => ({ ...prev, max_supply: val }));
                      }}
                      placeholder="50"
                      className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white font-mono focus:outline-none focus:border-white/30"
                    />
                  </div>
                </div>

                {/* Media Uploader */}
                <div className="flex flex-col gap-3">
                  <div className="flex justify-between items-center">
                    <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                      Photos ({editionForm.images.length}/10) <span className="text-red-400 font-bold ml-1">*</span>
                    </label>
                    <span className="text-[0.6rem] text-[#666] font-mono">Your first photo is the cover image in the shop</span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                    {editionForm.images.map((img, idx) => (
                      <div key={idx} className="relative aspect-[4/5] rounded-xl overflow-hidden border border-white/15 bg-white/[0.02] group">
                        <Image src={img.url} alt={img.tag || `Look ${idx + 1}`} fill className="object-cover" />
                        
                        {/* Top action: Delete button */}
                        <div className="absolute top-2 right-2 z-10">
                          <button
                            type="button"
                            onClick={() => removeImage(idx)}
                            className="p-1 rounded-full bg-red-500/90 hover:bg-red-500 text-white text-[11px] leading-none shadow-lg transition-transform hover:scale-110 flex items-center justify-center w-5 h-5"
                            title="Remove photo"
                          >
                            ✕
                          </button>
                        </div>

                        {/* Bottom action: Editable Look Tag / Label */}
                        <div className="absolute inset-x-0 bottom-0 p-2 bg-gradient-to-t from-black/90 via-black/50 to-transparent flex flex-col justify-end z-10">
                          <div className="flex items-center gap-1.5 bg-black/80 hover:bg-black/95 focus-within:bg-black backdrop-blur-md border border-white/20 focus-within:border-white/60 rounded-lg px-2 py-1 transition-all">
                            <input
                              type="text"
                              value={img.tag}
                              onChange={(e) => {
                                const val = e.target.value;
                                setEditionForm(prev => ({
                                  ...prev,
                                  images: prev.images.map((item, i) => (i === idx ? { ...item, tag: val } : item)),
                                }));
                              }}
                              placeholder={idx === 0 ? 'Front View' : `Look ${idx + 1}`}
                              onClick={(e) => e.stopPropagation()}
                              className="bg-transparent text-[0.65rem] font-mono text-white focus:outline-none w-full placeholder:text-white/40"
                              title="Click to edit photo tag (e.g. Front View, Back View, Detail Shot)"
                            />
                            <span className="text-[10px] text-white/40 select-none pointer-events-none">✎</span>
                          </div>
                        </div>
                      </div>
                    ))}

                    {editionForm.images.length < 10 && (
                      <label className="aspect-[4/5] rounded-xl border border-dashed border-white/20 hover:border-white/40 bg-white/[0.01] hover:bg-white/[0.03] transition-all flex flex-col items-center justify-center gap-2 cursor-pointer p-4 text-center">
                        <span className="text-xl">📷</span>
                        <span className="text-[0.65rem] font-bold uppercase text-[#888]">Add Photo</span>
                        <input
                          type="file"
                          accept="image/*"
                          multiple
                          onChange={handleImageSelect}
                          className="hidden"
                        />
                      </label>
                    )}
                  </div>
                </div>

                {/* Brand Presence & Customer Care (Socials & Contacts) */}
                <div className="flex flex-col gap-4 p-5 rounded-2xl bg-white/[0.02] border border-white/10">
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm">🛡️</span>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-white font-mono">Brand Trust & Customer Care</h3>
                    </div>
                    <p className="text-[0.65rem] text-[#888] font-mono leading-relaxed">
                      Provide verified contact channels for your buyers. These links appear on your storefront drop page and order receipts.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div className="flex flex-col gap-1.5">
                      <label className="text-[0.6rem] uppercase tracking-wider text-[#aaa] font-mono flex items-center justify-between">
                        <span>WhatsApp Concierge</span>
                        <span className="text-[0.55rem] text-emerald-400 font-mono">Auto-formats to +234...</span>
                      </label>
                      <input
                        type="text"
                        placeholder="+234 800 000 0000"
                        value={editionForm.whatsapp}
                        onChange={(e) => setEditionForm(prev => ({ ...prev, whatsapp: e.target.value }))}
                        className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-white/30 placeholder:text-white/20 font-mono"
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label className="text-[0.6rem] uppercase tracking-wider text-[#aaa] font-mono flex items-center justify-between">
                        <span>Customer Support Email</span>
                        <span className="text-[0.55rem] text-[#666] font-mono">Direct inbox</span>
                      </label>
                      <input
                        type="email"
                        placeholder="care@atelier.com"
                        value={editionForm.support_email}
                        onChange={(e) => setEditionForm(prev => ({ ...prev, support_email: e.target.value }))}
                        className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-white/30 placeholder:text-white/20 font-mono"
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label className="text-[0.6rem] uppercase tracking-wider text-[#aaa] font-mono flex items-center justify-between">
                        <span>Instagram Profile</span>
                        <span className="text-[0.55rem] text-[#666] font-mono">@handle or URL</span>
                      </label>
                      <input
                        type="text"
                        placeholder="@atelier or https://instagram.com/..."
                        value={editionForm.instagram}
                        onChange={(e) => setEditionForm(prev => ({ ...prev, instagram: e.target.value }))}
                        className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-white/30 placeholder:text-white/20 font-mono"
                      />
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label className="text-[0.6rem] uppercase tracking-wider text-[#aaa] font-mono flex items-center justify-between">
                        <span>Twitter / 𝕏 Profile</span>
                        <span className="text-[0.55rem] text-[#666] font-mono">@handle or URL</span>
                      </label>
                      <input
                        type="text"
                        placeholder="@atelier or https://x.com/..."
                        value={editionForm.twitter}
                        onChange={(e) => setEditionForm(prev => ({ ...prev, twitter: e.target.value }))}
                        className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-white/30 placeholder:text-white/20 font-mono"
                      />
                    </div>
                  </div>
                </div>

                {/* Fulfillment & Doorstep Delivery Settings */}
                <div className="flex flex-col gap-4 p-5 rounded-2xl bg-white/[0.02] border border-white/10">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-sm">📦</span>
                      <h3 className="text-xs font-bold uppercase tracking-wider text-white font-mono">Fulfillment & Delivery Options</h3>
                    </div>
                    <span className={`text-[0.6rem] font-mono px-2 py-0.5 rounded-full border ${
                      editionForm.allows_delivery
                        ? 'border-emerald-500/30 text-emerald-400 bg-emerald-500/10'
                        : 'border-white/10 text-[#888] bg-white/[0.02]'
                    }`}>
                      {editionForm.allows_delivery ? 'Delivery: Activated' : 'Delivery: Deactivated (Collection Point Only)'}
                    </span>
                  </div>

                  <p className="text-[0.65rem] text-[#888] font-mono leading-relaxed">
                    Decide how your buyers receive this collection piece. You can keep it strictly for in-person Collection Point pickup or activate direct delivery.
                  </p>

                  {/* Mode Selectors */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => setEditionForm(prev => ({ ...prev, allows_delivery: false }))}
                      className={`p-4 rounded-xl text-left border transition-all flex flex-col justify-between gap-2 ${
                        !editionForm.allows_delivery
                          ? 'border-white bg-white/[0.06] shadow-[0_0_20px_rgba(255,255,255,0.05)]'
                          : 'border-white/10 bg-[#0D0D0D]/60 hover:border-white/20'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-white font-mono flex items-center gap-1.5">
                          <span>📍</span> Collection Point Only
                        </span>
                        {!editionForm.allows_delivery && (
                          <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
                        )}
                      </div>
                      <p className="text-[0.65rem] text-[#888] leading-relaxed">
                        In-person pickup only. Buyer collects from your designated Collection Point with QR verification.
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => setEditionForm(prev => ({ ...prev, allows_delivery: true }))}
                      className={`p-4 rounded-xl text-left border transition-all flex flex-col justify-between gap-2 ${
                        editionForm.allows_delivery
                          ? 'border-emerald-500/50 bg-emerald-500/[0.06] shadow-[0_0_20px_rgba(16,185,129,0.08)]'
                          : 'border-white/10 bg-[#0D0D0D]/60 hover:border-white/20'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-white font-mono flex items-center gap-1.5">
                          <span>🚚</span> Enable Delivery
                        </span>
                        {editionForm.allows_delivery && (
                          <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#34d399]" />
                        )}
                      </div>
                      <p className="text-[0.65rem] text-[#888] leading-relaxed">
                        Buyers can choose either Collection Point pickup OR provide their address for direct delivery.
                      </p>
                    </button>
                  </div>

                  {/* Configurable Delivery Surcharge and Dispatch Terms if activated */}
                  {editionForm.allows_delivery && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-3 border-t border-white/5 animate-fade-in">
                      <div className="flex flex-col gap-1.5">
                        <label className="text-[0.6rem] uppercase tracking-wider text-[#aaa] font-mono flex items-center justify-between">
                          <span>Delivery Surcharge (USD)</span>
                          <span className="text-[0.55rem] text-emerald-400 font-mono">0.00 = Free Delivery</span>
                        </label>
                        <input
                          type="number"
                          step="0.01"
                          min="0"
                          placeholder="15.00"
                          value={editionForm.delivery_fee_usd}
                          onChange={(e) => setEditionForm(prev => ({ ...prev, delivery_fee_usd: e.target.value }))}
                          className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-white/30 placeholder:text-white/20 font-mono"
                        />
                        <span className="text-[0.58rem] text-[#666] font-mono">
                          Added to order total when buyer selects Doorstep Delivery on storefront.
                        </span>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <label className="text-[0.6rem] uppercase tracking-wider text-[#aaa] font-mono flex items-center justify-between">
                          <span>Courier Coverage / Notes</span>
                          <span className="text-[0.55rem] text-[#666] font-mono">Visible to buyers</span>
                        </label>
                        <input
                          type="text"
                          placeholder="e.g. Nationwide insured courier within 48h of production finish"
                          value={editionForm.delivery_notes}
                          onChange={(e) => setEditionForm(prev => ({ ...prev, delivery_notes: e.target.value }))}
                          className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-white/30 placeholder:text-white/20 font-mono"
                        />
                        <span className="text-[0.58rem] text-[#666] font-mono">
                          e.g. Regions covered, transit partner, or dispatch turnaround.
                        </span>
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between pt-4 border-t border-white/10">
                  <button
                    type="button"
                    onClick={handleSaveDraft}
                    disabled={isSavingDraft}
                    className="btn-outline-circuit py-3 px-6 text-xs uppercase tracking-wider text-white/80 hover:text-white border-white/20 hover:border-white/40"
                  >
                    <span>{isSavingDraft ? 'Saving Draft...' : '💾 Save Draft'}</span>
                  </button>

                  <button
                    onClick={() => {
                      if (validateStep1()) {
                        setWizardStep(2);
                      }
                    }}
                    className="btn-circuit px-8 py-3.5 text-xs font-bold uppercase tracking-wider"
                  >
                    <span>Proceed to Dates & Collection →</span>
                  </button>
                </div>
              </div>
            )}

            {/* STEP 2: PREORDER TERMS & COLLECTION */}
            {wizardStep === 2 && (
              <div className="card-glass p-8 border-white/10 rounded-3xl flex flex-col gap-6 animate-fade-in">
                <div className="border-b border-white/10 pb-4">
                  <h2 className="text-xl font-bold">Step 2: Dates & Collection</h2>
                  <p className="text-xs text-[#888] mt-1">When orders open and where buyers collect.</p>
                </div>

                <div className="flex flex-col gap-2">
                  <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                    Preorder Run Name <span className="text-red-400 font-bold ml-1">*</span>
                  </label>
                  <input
                    type="text"
                    value={batchForm.name}
                    onChange={(e) => setBatchForm(prev => ({ ...prev, name: e.target.value }))}
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white focus:outline-none"
                  />
                </div>

                {/* Launch Timing Dual-Mode Control */}
                <div className="flex flex-col gap-2.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[0.65rem] font-bold uppercase tracking-wider text-white font-mono">Launch Timing</label>
                    <span className="text-[10px] text-[#777] font-mono">Choose when orders open</span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setScheduleMode('immediate');
                        const safeOpens = new Date(Date.now() + 900000);
                        setBatchForm(prev => ({
                          ...prev,
                          opens_at: safeOpens.toISOString().slice(0, 16)
                        }));
                      }}
                      className={`p-4 rounded-2xl border text-left flex flex-col gap-1.5 transition-all ${
                        scheduleMode === 'immediate'
                          ? 'bg-white/[0.08] border-white text-white shadow-xl ring-1 ring-white/20'
                          : 'bg-[#0D0D0D] border-white/10 text-white/60 hover:border-white/20 hover:text-white/80'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold font-mono uppercase tracking-wider text-white">⚡ Launch Imminently</span>
                        {scheduleMode === 'immediate' && (
                          <span className="text-[10px] text-emerald-400 font-mono font-bold bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">Selected</span>
                        )}
                      </div>
                      <p className="text-[0.65rem] text-[#888] leading-relaxed">
                        Preorder opens ~15 minutes after deployment. Perfect for launching your drop right away.
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => setScheduleMode('scheduled')}
                      className={`p-4 rounded-2xl border text-left flex flex-col gap-1.5 transition-all ${
                        scheduleMode === 'scheduled'
                          ? 'bg-white/[0.08] border-white text-white shadow-xl ring-1 ring-white/20'
                          : 'bg-[#0D0D0D] border-white/10 text-white/60 hover:border-white/20 hover:text-white/80'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold font-mono uppercase tracking-wider text-white">📅 Schedule Ahead</span>
                        {scheduleMode === 'scheduled' && (
                          <span className="text-[10px] text-emerald-400 font-mono font-bold bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">Selected</span>
                        )}
                      </div>
                      <p className="text-[0.65rem] text-[#888] leading-relaxed">
                        Pick an exact future date and time for a planned marketing launch (e.g. tomorrow or next week).
                      </p>
                    </button>
                  </div>
                </div>

                {/* Timeline Matrix */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {scheduleMode === 'scheduled' ? (
                    <div className="flex flex-col gap-2">
                      <div className="flex justify-between items-center">
                        <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                          1. Orders Open (Scheduled) <span className="text-red-400 font-bold ml-1">*</span>
                        </label>
                        {new Date(batchForm.opens_at).getTime() > Date.now() + 600000 ? (
                          <span className="text-[10px] text-emerald-400 font-mono">🟢 Future launch set</span>
                        ) : (
                          <span className="text-[10px] text-amber-400 font-mono">⚠️ Time is very close or past</span>
                        )}
                      </div>
                      <input
                        type="datetime-local"
                        value={batchForm.opens_at}
                        onChange={(e) => setBatchForm(prev => ({ ...prev, opens_at: e.target.value }))}
                        className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white font-mono focus:outline-none focus:border-white/30"
                      />
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2 justify-center p-3.5 rounded-xl bg-white/[0.02] border border-white/10">
                      <span className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono">1. Orders Open</span>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-emerald-400 font-mono font-bold">⚡ Opens ~15 mins post-publish</span>
                      </div>
                      <span className="text-[10px] text-[#666]">Vault initializes immediately; checkout opens 15 mins later.</span>
                    </div>
                  )}

                  <div className="flex flex-col gap-2">
                    <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                      2. Orders Close <span className="text-red-400 font-bold ml-1">*</span>
                    </label>
                    <input
                      type="datetime-local"
                      value={batchForm.closes_at}
                      onChange={(e) => setBatchForm(prev => ({ ...prev, closes_at: e.target.value }))}
                      className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white font-mono focus:outline-none"
                    />
                  </div>

                  <div className="flex flex-col gap-2">
                    <label className="text-[0.65rem] font-bold uppercase tracking-wider text-amber-400 font-mono flex items-center">
                      3. Production starts <span className="text-red-400 font-bold ml-1">*</span>
                    </label>
                    <input
                      type="datetime-local"
                      value={batchForm.production_starts_at}
                      onChange={(e) => setBatchForm(prev => ({ ...prev, production_starts_at: e.target.value }))}
                      className="bg-[#0D0D0D] border border-amber-500/20 rounded-xl p-3 text-xs text-white font-mono focus:outline-none"
                    />
                  </div>

                  <div className="flex flex-col gap-2">
                    <label className="text-[0.65rem] font-bold uppercase tracking-wider text-[#888] font-mono flex items-center">
                      4. Collection Date <span className="text-red-400 font-bold ml-1">*</span>
                    </label>
                    <input
                      type="datetime-local"
                      value={batchForm.release_at}
                      onChange={(e) => setBatchForm(prev => ({ ...prev, release_at: e.target.value }))}
                      className="bg-[#0D0D0D] border border-white/10 rounded-xl p-3 text-xs text-white font-mono focus:outline-none"
                    />
                  </div>
                </div>

                {/* Collection Point Details */}
                <div className="p-5 rounded-2xl bg-white/[0.02] border border-white/10 flex flex-col gap-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <svg className="w-4 h-4 text-white" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z" />
                        <circle cx="12" cy="9" r="2.5" />
                      </svg>
                      <span className="text-xs font-bold uppercase tracking-wider text-white">Collection Point</span>
                    </div>
                    {hasAutoFilledDefaults && !isEditingExisting && (
                      <span className="text-[0.6rem] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-300 border border-emerald-500/25">
                        ✓ Auto-filled (editable)
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                    <div className="flex flex-col gap-1.5">
                      <label className="text-[0.6rem] font-mono text-[#777] uppercase flex items-center">
                        Location Name <span className="text-red-400 font-bold ml-1">*</span>
                      </label>
                      <input
                        type="text"
                        value={batchForm.pickup_name}
                        onChange={(e) => setBatchForm(prev => ({ ...prev, pickup_name: e.target.value }))}
                        className="bg-black border border-white/10 rounded-lg p-2.5 text-xs text-white"
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label className="text-[0.6rem] font-mono text-[#777] uppercase flex items-center">
                        City <span className="text-red-400 font-bold ml-1">*</span>
                      </label>
                      <input
                        type="text"
                        value={batchForm.pickup_city}
                        onChange={(e) => setBatchForm(prev => ({ ...prev, pickup_city: e.target.value }))}
                        className="bg-black border border-white/10 rounded-lg p-2.5 text-xs text-white"
                      />
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label className="text-[0.6rem] font-mono text-[#777] uppercase flex items-center">
                        Country <span className="text-red-400 font-bold ml-1">*</span>
                      </label>
                      <input
                        type="text"
                        value={batchForm.pickup_country}
                        onChange={(e) => setBatchForm(prev => ({ ...prev, pickup_country: e.target.value }))}
                        className="bg-black border border-white/10 rounded-lg p-2.5 text-xs text-white"
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label className="text-[0.6rem] font-mono text-[#777] uppercase flex items-center">
                      Street Address <span className="text-red-400 font-bold ml-1">*</span>
                    </label>
                    <input
                      type="text"
                      value={batchForm.pickup_address}
                      onChange={(e) => setBatchForm(prev => ({ ...prev, pickup_address: e.target.value }))}
                      className="bg-black border border-white/10 rounded-lg p-2.5 text-xs text-white"
                    />
                  </div>

                  <div className="flex flex-col gap-1.5">
                    <label className="text-[0.6rem] font-mono text-[#777] uppercase flex items-center">
                      Note for Buyers <span className="text-red-400 font-bold ml-1">*</span>
                    </label>
                    <input
                      type="text"
                      value={batchForm.pickup_instructions}
                      onChange={(e) => setBatchForm(prev => ({ ...prev, pickup_instructions: e.target.value }))}
                      placeholder="Please show your order number when you arrive."
                      className="bg-black border border-white/10 rounded-lg p-2.5 text-xs text-white"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-4 pt-4 border-t border-white/10">
                  <div className="flex items-center gap-3">
                    <button
                      onClick={() => setWizardStep(1)}
                      className="text-xs text-[#888] hover:text-white font-mono uppercase tracking-wider"
                    >
                      ← Back
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveDraft}
                      disabled={isSavingDraft}
                      className="btn-outline-circuit py-2.5 px-5 text-xs uppercase tracking-wider text-white/80 hover:text-white border-white/20 hover:border-white/40"
                    >
                      <span>{isSavingDraft ? 'Saving Draft...' : '💾 Save Draft'}</span>
                    </button>
                  </div>
                  <button
                    onClick={() => {
                      if (validateStep2()) {
                        setWizardStep(3);
                      }
                    }}
                    className="btn-circuit px-8 py-3.5 text-xs font-bold uppercase tracking-wider"
                  >
                    <span>Review & Publish →</span>
                  </button>
                </div>
              </div>
            )}

            {/* STEP 3: DEPLOY PREORDER VAULT ON SOLANA */}
            {wizardStep === 3 && (
              <div className="card-glass p-8 border-white/10 rounded-3xl flex flex-col gap-6 animate-fade-in">
                <div className="border-b border-white/10 pb-4">
                  <h2 className="text-xl font-bold">Step 3: Review & Publish</h2>
                  <p className="text-xs text-[#888] mt-1">
                    Buyers' payments are held safely until they receive their orders. Once you publish, your drop goes live in the shop.
                  </p>
                </div>

                {/* Summary Matrix */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6 p-6 rounded-2xl bg-white/[0.02] border border-white/10">
                  <div className="flex flex-col gap-3">
                    <span className="text-[0.65rem] font-bold uppercase tracking-widest text-[#666] font-mono">Drop Details</span>
                    <div className="text-sm font-bold text-white">{editionForm.name || 'Name your drop'}</div>
                    <div className="text-xs text-[#888] leading-relaxed">{editionForm.description || 'Add a short description'}</div>
                    <div className="flex gap-4 pt-2 font-mono text-xs">
                      <div><span className="text-[#666]">Price:</span> ${Number(editionForm.price_usd) || 0} each</div>
                      <div><span className="text-[#666]">Limit:</span> {Number(editionForm.max_supply) || 50} pieces</div>
                    </div>
                  </div>

                  <div className="flex flex-col gap-3 border-t md:border-t-0 md:border-l border-white/10 md:pl-6 pt-4 md:pt-0">
                    <span className="text-[0.65rem] font-bold uppercase tracking-widest text-[#666] font-mono">Order Timeline</span>
                    <div className="text-xs font-mono space-y-1.5 text-white/90">
                      <div><span className="text-[#666]">Drop Name:</span> {batchForm.name}</div>
                      <div>
                        <span className="text-[#666]">Orders Open:</span>{' '}
                        {scheduleMode === 'immediate'
                          ? 'Opens ~15 mins after publishing (Immediate Launch)'
                          : new Date(batchForm.opens_at).toLocaleString()}
                      </div>
                      <div><span className="text-[#666]">Orders Close:</span> {new Date(batchForm.closes_at).toLocaleString()}</div>
                      <div><span className="text-[#666]">Production starts:</span> {new Date(batchForm.production_starts_at).toLocaleString()}</div>
                      <div><span className="text-[#666]">Ready for Pickup:</span> {new Date(batchForm.release_at).toLocaleString()}</div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[#666]">Pickup Spot:</span> 
                        <svg className="w-3 h-3 text-white inline shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                          <path d="M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7z" />
                          <circle cx="12" cy="9" r="2.5" />
                        </svg>
                        <span>{batchForm.pickup_name} ({batchForm.pickup_city})</span>
                      </div>
                    </div>
                  </div>

                  {/* Lookbook Photos Review */}
                  {editionForm.images.length > 0 && (
                    <div className="flex flex-col gap-2 pt-4 border-t border-white/10 md:col-span-2">
                      <span className="text-[0.65rem] font-bold uppercase tracking-widest text-[#666] font-mono">
                        Lookbook Photos ({editionForm.images.length})
                      </span>
                      <div className="flex gap-3 overflow-x-auto pb-2 no-scrollbar">
                        {editionForm.images.map((img, i) => (
                          <div key={i} className="w-16 h-20 rounded-xl relative overflow-hidden border border-white/10 shrink-0 bg-[#0D0D0D]">
                            <Image src={img.url} alt={img.tag || `Look ${i + 1}`} fill className="object-cover" />
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Brand Social & Customer Care Channels Review */}
                  <div className="flex flex-col gap-2 pt-4 border-t border-white/10 md:col-span-2">
                    <span className="text-[0.65rem] font-bold uppercase tracking-widest text-[#666] font-mono">Brand Trust & Care Signals</span>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono">
                      <div className="p-2.5 rounded-xl bg-black/40 border border-white/5 flex flex-col gap-0.5">
                        <span className="text-[0.6rem] text-[#777] uppercase">WhatsApp</span>
                        <span className="text-emerald-400 truncate">{editionForm.whatsapp || 'Not set'}</span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-black/40 border border-white/5 flex flex-col gap-0.5">
                        <span className="text-[0.6rem] text-[#777] uppercase">Instagram</span>
                        <span className="text-white truncate">{editionForm.instagram || 'Not set'}</span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-black/40 border border-white/5 flex flex-col gap-0.5">
                        <span className="text-[0.6rem] text-[#777] uppercase">Twitter / 𝕏</span>
                        <span className="text-white truncate">{editionForm.twitter || 'Not set'}</span>
                      </div>
                      <div className="p-2.5 rounded-xl bg-black/40 border border-white/5 flex flex-col gap-0.5">
                        <span className="text-[0.6rem] text-[#777] uppercase">Support Email</span>
                        <span className="text-white truncate">{editionForm.support_email || 'Not set'}</span>
                      </div>
                    </div>
                  </div>

                  {/* Fulfillment & Delivery Configuration Review */}
                  <div className="flex flex-col gap-2 pt-4 border-t border-white/10 md:col-span-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[0.65rem] font-bold uppercase tracking-widest text-[#666] font-mono">
                        Fulfillment Policy
                      </span>
                      <span className={`text-[0.6rem] font-mono px-2 py-0.5 rounded-full border ${
                        editionForm.allows_delivery
                          ? 'border-emerald-500/30 text-emerald-400 bg-emerald-500/10'
                          : 'border-white/10 text-[#888] bg-white/[0.02]'
                      }`}>
                        {editionForm.allows_delivery ? 'Doorstep Delivery: Activated' : 'Doorstep Delivery: Deactivated (Station Only)'}
                      </span>
                    </div>

                    <div className="p-3.5 rounded-xl bg-black/40 border border-white/5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs font-mono">
                      <div className="flex items-center gap-2.5">
                        <span className="text-lg">{editionForm.allows_delivery ? '🚚' : '📍'}</span>
                        <div className="flex flex-col gap-0.5">
                          <span className="text-white font-bold">
                            {editionForm.allows_delivery
                              ? 'Doorstep Courier & Atelier Pickup Enabled'
                              : 'Atelier Collection Station Pickup Only'}
                          </span>
                          <span className="text-[0.65rem] text-[#888]">
                            {editionForm.allows_delivery
                              ? editionForm.delivery_notes || 'Bonded courier dispatch to buyer address'
                              : 'Doorstep shipping disabled. In-person authentication and physical collection only.'}
                          </span>
                        </div>
                      </div>

                      {editionForm.allows_delivery && (
                        <div className="sm:text-right shrink-0">
                          <span className="text-[0.6rem] text-[#777] uppercase block">Delivery Surcharge</span>
                          <span className="text-emerald-400 font-bold">
                            {Number(editionForm.delivery_fee_usd) > 0 ? `+$${Number(editionForm.delivery_fee_usd).toFixed(2)} USD` : 'Free Delivery'}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                {/* Deployment Results Card */}
                {deployResult && (
                  <div className="p-6 rounded-2xl bg-emerald-500/10 border border-emerald-500/30 flex flex-col gap-3 animate-fade-in">
                    <div className="flex items-center gap-2 text-emerald-400 font-bold text-sm">
                      <span>✓</span>
                      <span>Drop Published to Storefront!</span>
                    </div>
                    <div className="flex flex-wrap gap-4 text-xs font-mono pt-2">
                      <a
                        href={deployResult.solscanUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-white hover:underline flex items-center gap-1"
                      >
                        <span>View Solana Transaction</span>
                        <span>↗</span>
                      </a>
                      <Link
                        href={`/drop?edition=${encodeURIComponent(deployResult.editionId || '')}`}
                        target="_blank"
                        className="text-emerald-400 font-bold hover:underline flex items-center gap-1"
                      >
                        <span>View Live on Storefront</span>
                        <span>➔</span>
                      </Link>
                    </div>
                  </div>
                )}

                <div className="flex justify-between items-center pt-4 border-t border-white/10">
                  <button
                    onClick={() => setWizardStep(2)}
                    disabled={isDeploying}
                    className="text-xs text-[#888] hover:text-white font-mono uppercase tracking-wider"
                  >
                    ← Back
                  </button>

                  <button
                    onClick={handleDeployToSolana}
                    disabled={isDeploying}
                    className={`btn-circuit px-10 py-4 text-xs font-bold uppercase tracking-wider justify-center ${
                      isDeploying ? 'opacity-80 cursor-wait' : ''
                    }`}
                  >
                    <span>{isDeploying ? (deployStepText || 'Broadcasting to Solana...') : 'Publish My Drop ➔'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── TAB 2: COLLECTIONS DIRECTORY ──────────────────────────────────── */}
        {activeTab === 'directory' && (
          <div className="flex flex-col gap-6 animate-fade-in">
            <div className="flex justify-between items-center">
              <div>
                <h2 className="text-2xl font-bold">My Drops</h2>
                <p className="text-xs text-[#888] mt-1">All your drops, live and draft.</p>
              </div>
              <button
                onClick={handleResetToNew}
                className="btn-circuit px-5 py-2.5 text-xs font-bold uppercase tracking-wider"
              >
                <span>+ Create New Drop</span>
              </button>
            </div>

            {loading ? (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
                {[0, 1, 2].map((idx) => (
                  <div key={idx} className="card-glass p-6 rounded-3xl border-white/10 flex flex-col gap-4 animate-pulse">
                    <div className="h-44 w-full rounded-2xl bg-white/[0.06]" />
                    <div className="h-4 w-2/3 rounded bg-white/10" />
                    <div className="h-3 w-1/2 rounded bg-white/[0.06]" />
                    <div className="h-9 w-full rounded-xl bg-white/[0.06] mt-2" />
                  </div>
                ))}
              </div>
            ) : editions.length === 0 ? (
              <div className="card-glass p-12 text-center rounded-3xl border-white/10 flex flex-col items-center gap-4 py-16">
                <div className="w-14 h-14 rounded-2xl bg-white/[0.03] border border-white/10 flex items-center justify-center text-2xl text-[#888]">
                  ✂
                </div>
                <div className="flex flex-col gap-1">
                  <h3 className="text-xl font-bold">No Drops Created Yet</h3>
                  <p className="text-xs text-[#888] max-w-sm mx-auto leading-relaxed">
                    You have 0 published or draft collections. Start your first made-to-order runway drop by filling out the details above.
                  </p>
                </div>
                <button
                  onClick={handleResetToNew}
                  className="btn-circuit px-6 py-3 text-xs font-bold uppercase tracking-wider mt-2"
                >
                  <span>+ Start First Drop</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
                {editions.map((ed) => {
                  const edBatches = batchesByEdition[ed.id] || [];
                  const isPublished = Boolean(ed.published);

                  return (
                    <div key={ed.id} className="card-glass p-6 rounded-3xl border-white/10 flex flex-col justify-between gap-5 group hover:border-white/20 transition-all">
                      <div className="flex flex-col gap-4">
                        {/* Image & Status Badge */}
                        <div className="relative aspect-[4/3] rounded-2xl overflow-hidden bg-[#0D0D0D] border border-white/10">
                          <Image
                            src={ed.images?.[0]?.url || ed.image_url || '/satin.png'}
                            alt={ed.name}
                            fill
                            className="object-cover group-hover:scale-105 transition-transform duration-500"
                          />
                        <div className="absolute top-3 left-3">
                          <span className={`text-[0.6rem] font-bold uppercase font-mono px-2.5 py-1 rounded-full ${
                            isPublished
                              ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                              : 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                          }`}>
                            {isPublished ? '● Live on Storefront' : '○ Draft (not live yet)'}
                          </span>
                        </div>
                      </div>

                      {/* Info */}
                      <div>
                        <span className="text-[0.6rem] font-mono text-[#666] uppercase block mb-1">Link: {ed.id}</span>
                        <h3 className="text-lg font-bold text-white truncate">{ed.name}</h3>
                        <p className="text-xs text-[#888] line-clamp-2 mt-1 leading-relaxed">{ed.description}</p>
                      </div>

                      <div className="flex justify-between items-center text-xs font-mono text-[#A3A3A3] pt-2 border-t border-white/5">
                        <span>${ed.price_usd} USD</span>
                        <span>{ed.max_supply} pieces</span>
                      </div>
                    </div>

                    {/* Actions */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-white/5">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleEditEdition(ed)}
                          className={`px-3 py-1.5 rounded-xl text-xs font-mono font-bold transition-all flex items-center gap-1.5 ${
                            isPublished
                              ? 'bg-white/10 text-white hover:bg-white/20 border border-white/20'
                              : 'bg-white text-black hover:bg-neutral-200'
                          }`}
                        >
                          <span>✏️</span>
                          <span>{isPublished ? 'Edit Details' : 'Edit Draft'}</span>
                        </button>

                        <Link
                          href={`/drop?edition=${encodeURIComponent(ed.id)}`}
                          target="_blank"
                          className="text-xs font-mono text-[#888] hover:text-white hover:underline flex items-center gap-1 px-2 py-1"
                        >
                          <span>{isPublished ? 'Storefront ➔' : 'Preview ↗'}</span>
                        </Link>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
            )}
          </div>
        )}

        {/* ── TAB 3: PRODUCTION GUIDE & PICKUP VERIFICATION ─────────────────── */}
        {activeTab === 'demand' && (
          <div className="flex flex-col gap-6 animate-fade-in">
            <PickupQrVerifier
              orders={Object.values(ordersByBatch).flat()}
              editions={editions}
            />

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-white/10">
              <div>
                <h2 className="text-2xl font-bold">Production Guide</h2>
                <p className="text-xs text-[#888] mt-1">Confirmed orders sorted by size, color and units to cut.</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={downloadOfficialProductionGuide}
                  className="btn-outline-circuit py-2 px-3 text-xs font-mono border-white/10 text-white/80 hover:text-white flex items-center gap-1.5"
                  title="Download the official blank Circuit Collection Production Guide workbook"
                >
                  <span>📥 Download Template (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const firstEd = editions[0];
                    const firstBatches = firstEd ? batchesByEdition[firstEd.id] : [];
                    const firstBatch = firstBatches?.[0];
                    const orders = firstBatch ? (ordersByBatch[firstBatch.id] || []).filter(isOrderActiveForProduction) : [];
                    exportProductionPlannerExcel({
                      collectionName: firstEd?.name || 'Circuit Studio Collection',
                      brandName: selectedBrand?.name || 'Circuit Atelier',
                      totalUnitsPlanned: firstEd?.max_supply || 50,
                      productionWindow: firstBatch ? `${new Date(firstBatch.opens_at).toLocaleDateString()} - ${new Date(firstBatch.closes_at).toLocaleDateString()}` : undefined,
                      targetCompletion: firstBatch?.release_at ? new Date(firstBatch.release_at).toLocaleDateString() : undefined,
                      fabricSpec: firstEd?.fabric,
                      embroiderySpec: firstEd?.embroidery,
                      headpieceSpec: firstEd?.headpiece,
                      pickupLocation: firstBatch?.pickup_locations?.[0]?.name,
                      orders,
                    });
                    showToast('✓ Production Planner Downloaded', 'Excel Production Guide generated and saved.');
                  }}
                  className="btn-circuit py-2 px-4 text-xs font-mono font-bold flex items-center gap-1.5 bg-white text-black hover:bg-neutral-200"
                  title="Export live collection production data to Excel"
                >
                  <span>📊 Export Production Planner (.xlsx)</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="btn-outline-circuit py-2 px-3 text-xs font-mono border-white/10 text-[#888] hover:text-white"
                  title="Print cutting table layout"
                >
                  <span>🖨️ Print</span>
                </button>
              </div>
            </div>

            {Object.keys(batchesByEdition).length === 0 ? (
              <div className="card-glass p-12 text-center rounded-3xl border-white/10 text-xs text-[#888] flex flex-col items-center gap-4">
                <div className="w-12 h-12 rounded-2xl bg-white/[0.04] border border-white/10 flex items-center justify-center text-xl">
                  📊
                </div>
                <div className="max-w-md space-y-1">
                  <h4 className="text-sm font-bold text-white uppercase tracking-wider">No Active Production Batches Yet</h4>
                  <p className="text-xs text-[#888] leading-relaxed">
                    Once your drop gathers customer orders, your live size cutting guide will populate here. You can also download the official Excel template to plan your workshop offline.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3 pt-2">
                  <button
                    type="button"
                    onClick={downloadOfficialProductionGuide}
                    className="btn-circuit py-2.5 px-5 text-xs font-mono font-bold flex items-center gap-2"
                  >
                    <span>📥 Download Excel Production Planner (.xlsx)</span>
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-8">
                {Object.entries(batchesByEdition).map(([editionId, batches]) => {
                  const ed = editions.find(e => e.id === editionId);
                  return (
                    <div key={editionId} className="card-glass p-6 md:p-8 rounded-3xl border-white/10 flex flex-col gap-6">
                      <div className="flex justify-between items-baseline border-b border-white/10 pb-4">
                        <div>
                          <span className="text-[0.6rem] font-mono text-[#666] uppercase block">Collection</span>
                          <h3 className="text-xl font-bold">{ed?.name || editionId}</h3>
                        </div>
                        <div className="flex items-center gap-3">
                          <span className="text-xs font-mono text-emerald-400 font-bold">
                            Cap: {ed?.max_supply || 50} pieces
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              const allBatchOrders = batches.flatMap(b => (ordersByBatch[b.id] || []).filter(isOrderActiveForProduction));
                              exportProductionPlannerExcel({
                                collectionName: ed?.name || editionId,
                                brandName: selectedBrand?.name || 'Circuit Atelier',
                                totalUnitsPlanned: ed?.max_supply || 50,
                                fabricSpec: ed?.fabric,
                                embroiderySpec: ed?.embroidery,
                                headpieceSpec: ed?.headpiece,
                                orders: allBatchOrders,
                              });
                              showToast('✓ Collection Planner Exported', `${ed?.name || 'Collection'} Excel guide downloaded.`);
                            }}
                            className="btn-outline-circuit py-1.5 px-3 text-xs font-mono border-white/15 text-white/80 hover:text-white flex items-center gap-1.5"
                          >
                            <span>📊 Export Collection Sheet</span>
                          </button>
                        </div>
                      </div>

                      {batches.map((b) => {
                        const batchOrders = ordersByBatch[b.id] || [];
                        const activeBatchOrders = batchOrders.filter(isOrderActiveForProduction);
                        const sizeCounts: Record<string, number> = {
                          Small: 0,
                          Medium: 0,
                          Large: 0,
                          'Extra Large': 0,
                        };

                        activeBatchOrders.forEach((o) => {
                          const qty = Math.max(1, Number(o.quantity) || 1);
                          const unitSizes = decodeUnitSizes(o.size, qty);
                          unitSizes.forEach((sz) => {
                            sizeCounts[sz] = (sizeCounts[sz] || 0) + 1;
                          });
                        });

                        const totalCommitted = Object.values(sizeCounts).reduce((a, b) => a + b, 0);

                        return (
                          <div key={b.id} className="p-6 rounded-2xl bg-white/[0.02] border border-white/5 flex flex-col gap-5">
                            <div className="flex flex-wrap justify-between items-center gap-3">
                              <div>
                                <span className="text-xs font-bold text-white uppercase font-mono">{b.name}</span>
                                <span className="text-[0.65rem] text-[#888] font-mono block">
                                  Closes: {new Date(b.closes_at).toLocaleDateString()} | Ready: {new Date(b.release_at).toLocaleDateString()}
                                </span>
                              </div>
                              <div className="flex items-center gap-2.5">
                                <span className="text-xs font-mono text-white bg-white/10 px-3 py-1 rounded-full font-bold">
                                  {totalCommitted} Pieces to Cut
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    exportProductionPlannerExcel({
                                      collectionName: ed?.name || b.name,
                                      brandName: selectedBrand?.name || 'Circuit Atelier',
                                      totalUnitsPlanned: ed?.max_supply || totalCommitted || 50,
                                      productionWindow: `${new Date(b.opens_at).toLocaleDateString()} - ${new Date(b.closes_at).toLocaleDateString()}`,
                                      targetCompletion: new Date(b.release_at).toLocaleDateString(),
                                      fabricSpec: ed?.fabric,
                                      embroiderySpec: ed?.embroidery,
                                      headpieceSpec: ed?.headpiece,
                                      pickupLocation: b.pickup_locations?.[0]?.name || b.pickup_locations?.[0]?.address,
                                      orders: activeBatchOrders,
                                    });
                                    showToast('✓ Batch Planner Exported', `${b.name} production guide downloaded.`);
                                  }}
                                  className="btn-outline-circuit py-1.5 px-3 text-xs font-mono border-white/15 hover:border-white/30 text-white flex items-center gap-1.5"
                                  title="Download Excel Production Guide for this batch"
                                >
                                  <span>📥 Export Batch (.xlsx)</span>
                                </button>
                              </div>
                            </div>

                            {/* Automated Cutting Guide Table */}
                            <div className="overflow-x-auto">
                              <table className="w-full text-left text-xs font-mono border border-white/10 rounded-xl overflow-hidden">
                                <thead className="bg-white/[0.03] text-[#888] uppercase text-[0.6rem]">
                                  <tr>
                                    <th className="p-3">Size Pattern</th>
                                    <th className="p-3">Confirmed Orders</th>
                                    <th className="p-3">Fabric Sourcing Spec</th>
                                    <th className="p-3 text-right">Production Action</th>
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-white/5">
                                  {Object.entries(sizeCounts).map(([sz, count]) => (
                                    <tr key={sz} className="hover:bg-white/[0.01]">
                                      <td className="p-3 font-bold text-white">{sz}</td>
                                      <td className="p-3 text-emerald-400 font-bold">{count} units</td>
                                      <td className="p-3 text-[#888]">{ed?.fabric || 'Standard atelier cut'}</td>
                                      <td className="p-3 text-right text-[#666]">
                                        {count > 0 ? '✓ Ready for cutting table' : 'Nil'}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* ── TAB 4: MY EARNINGS & SALES ANALYTICS ─────────────────────────────── */}
        {activeTab === 'claims' && (() => {
          const allBatches = Object.entries(batchesByEdition).flatMap(([edId, list]) =>
            list.map((b) => ({
              batch: b,
              edition: editions.find((e) => e.id === edId) || null,
            }))
          );

          const formatExactDateTime = (ms: number) =>
            new Date(ms).toLocaleString(undefined, {
              month: 'short',
              day: 'numeric',
              year: 'numeric',
              hour: 'numeric',
              minute: '2-digit',
            });

          const formatCountdown = (targetMs: number) => {
            const diff = targetMs - earningsNowMs;
            if (diff <= 0) return 'Now';
            const totalMins = Math.floor(diff / 60000);
            const days = Math.floor(totalMins / 1440);
            const hrs = Math.floor((totalMins % 1440) / 60);
            const mins = totalMins % 60;
            if (days > 0) return `in ${days}d ${hrs}h`;
            if (hrs > 0) return `in ${hrs}h ${mins}m`;
            return `in ${Math.max(1, mins)}m`;
          };

          // Aggregate studio-wide analytics
          let totalActiveUnits = 0;
          let totalCancelledUnits = 0;
          let totalNetLamports = 0;
          let totalClaimedLamports = 0;

          const enrichedBatches = allBatches.map(({ batch: b, edition: ed }) => {
            const bOrders = ordersByBatch[b.id] || [];
            const activeOrders = bOrders.filter(isOrderActiveForProduction);
            const cancelledOrders = bOrders.filter((o) => !isOrderActiveForProduction(o));
            const activeUnits = activeOrders.reduce((s, o) => s + (Number(o.quantity) || 1), 0);
            const cancelledUnits = cancelledOrders.reduce((s, o) => s + (Number(o.quantity) || 1), 0);
            const escrow = escrowByBatch[b.id];

            const depositedLamports = escrow
              ? Number(escrow.total_deposited || 0)
              : bOrders.reduce((s, o) => s + Number(o.amount_lamports || 0), 0);
            const cancelledLamports = escrow
              ? Number(escrow.total_cancelled || 0) + Number(escrow.total_admin_refunded || 0)
              : cancelledOrders.reduce((s, o) => s + Number(o.amount_lamports || 0), 0);
            const netLamports = Math.max(0, depositedLamports - cancelledLamports);
            const paidLamports = escrow ? Number(escrow.total_seller_paid || 0) : 0;

            totalActiveUnits += activeUnits;
            totalCancelledUnits += cancelledUnits;
            totalNetLamports += netLamports;
            totalClaimedLamports += paidLamports;

            return {
              batch: b,
              edition: ed,
              activeOrdersCount: activeOrders.length,
              cancelledOrdersCount: cancelledOrders.length,
              activeUnits,
              cancelledUnits,
              escrow,
              netLamports,
              paidLamports,
            };
          });

          const totalNetSol = totalNetLamports / 1e9;
          const totalClaimedSol = totalClaimedLamports / 1e9;
          const totalInEscrowSol = Math.max(0, totalNetLamports - totalClaimedLamports) / 1e9;
          const hasInitializedBatches = allBatches.some(({ batch: b }) => b.chain_status === 'initialized');
          const isInitialEarningsLoading = loading || (hasInitializedBatches && !escrowSyncedOnce);

          return (
            <div className="flex flex-col gap-5 animate-fade-in">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-white/10">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-xl sm:text-2xl font-bold">My Earnings &amp; Sales Analytics</h2>
                    {(loading || isSyncingEscrow) && (
                      <span className="inline-flex items-center gap-1.5 text-[0.62rem] font-mono px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                        <span className="w-1.5 h-1.5 rounded-full bg-amber-300 animate-pulse" />
                        Syncing on-chain...
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[#888] mt-0.5">
                    Live sales counts, escrow balances, exact payout unlock times, and on-chain claims.
                    {escrowLastSyncedAt && !isSyncingEscrow && !loading && (
                      <span className="ml-2 text-[#666] font-mono">
                        · Updated {new Date(escrowLastSyncedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                      </span>
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => refreshEscrowSummaries(batchesByEdition)}
                    disabled={loading || isSyncingEscrow}
                    className="text-[0.65rem] font-mono px-2.5 py-1 rounded-lg bg-white/[0.04] hover:bg-white/[0.09] text-white/80 hover:text-white border border-white/10 transition-colors disabled:opacity-50"
                  >
                    {isSyncingEscrow ? 'Syncing...' : '↻ Refresh'}
                  </button>
                  <span className="text-[0.65rem] font-mono px-2.5 py-1 rounded-lg bg-white/[0.04] text-[#888] border border-white/10">
                    30% Advance · 70% Balance
                  </span>
                </div>
              </div>

              {/* Studio-Wide KPI Summary Strip */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-3.5 sm:p-4">
                  <span className="text-[0.6rem] font-mono uppercase tracking-wider text-[#777] block">Active Units Sold</span>
                  {loading ? (
                    <div className="mt-2 space-y-2 animate-pulse">
                      <div className="h-7 w-16 rounded-md bg-white/10" />
                      <div className="h-3 w-24 rounded bg-white/[0.06]" />
                    </div>
                  ) : (
                    <>
                      <span className="text-xl sm:text-2xl font-bold text-white font-mono mt-1 block">{totalActiveUnits}</span>
                      <span className="text-[0.62rem] font-mono text-[#777]">
                        {totalCancelledUnits > 0 ? `${totalCancelledUnits} cancelled` : '0 cancellations'}
                      </span>
                    </>
                  )}
                </div>
                <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-3.5 sm:p-4">
                  <span className="text-[0.6rem] font-mono uppercase tracking-wider text-[#777] block">Net Sales Volume</span>
                  {isInitialEarningsLoading ? (
                    <div className="mt-2 space-y-2 animate-pulse">
                      <div className="h-7 w-28 rounded-md bg-white/10" />
                      <div className="h-3 w-20 rounded bg-white/[0.06]" />
                    </div>
                  ) : (
                    <>
                      <span className="text-xl sm:text-2xl font-bold text-white font-mono mt-1 block">{totalNetSol.toFixed(4)} SOL</span>
                      <span className="text-[0.62rem] font-mono text-emerald-400">
                        ≈ ${(totalNetSol * liveSolPrice).toFixed(2)} USD
                      </span>
                    </>
                  )}
                </div>
                <div className="rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.04] p-3.5 sm:p-4">
                  <span className="text-[0.6rem] font-mono uppercase tracking-wider text-emerald-300/80 block">Already Claimed</span>
                  {isInitialEarningsLoading ? (
                    <div className="mt-2 space-y-2 animate-pulse">
                      <div className="h-7 w-28 rounded-md bg-emerald-400/15" />
                      <div className="h-3 w-20 rounded bg-emerald-400/10" />
                    </div>
                  ) : (
                    <>
                      <span className="text-xl sm:text-2xl font-bold text-emerald-300 font-mono mt-1 block">{totalClaimedSol.toFixed(4)} SOL</span>
                      <span className="text-[0.62rem] font-mono text-emerald-400/70">
                        ≈ ${(totalClaimedSol * liveSolPrice).toFixed(2)} USD
                      </span>
                    </>
                  )}
                </div>
                <div className="rounded-2xl border border-white/10 bg-white/[0.02] p-3.5 sm:p-4">
                  <span className="text-[0.6rem] font-mono uppercase tracking-wider text-[#777] block">In Escrow Vaults</span>
                  {isInitialEarningsLoading ? (
                    <div className="mt-2 space-y-2 animate-pulse">
                      <div className="h-7 w-28 rounded-md bg-amber-300/15" />
                      <div className="h-3 w-20 rounded bg-white/[0.06]" />
                    </div>
                  ) : (
                    <>
                      <span className="text-xl sm:text-2xl font-bold text-amber-300 font-mono mt-1 block">{totalInEscrowSol.toFixed(4)} SOL</span>
                      <span className="text-[0.62rem] font-mono text-[#777]">
                        ≈ ${(totalInEscrowSol * liveSolPrice).toFixed(2)} USD
                      </span>
                    </>
                  )}
                </div>
              </div>

              {/* Payout Milestone Policy Drawer (FAQ) */}
              <details className="p-3.5 rounded-2xl bg-white/[0.02] border border-white/5 text-xs text-[#888] group">
                <summary className="cursor-pointer font-mono text-white/80 hover:text-white flex items-center justify-between font-bold">
                  <span>How milestone escrow payouts work (FAQ)</span>
                  <span className="text-xs group-open:rotate-180 transition-transform">▾</span>
                </summary>
                <div className="mt-3 pt-3 border-t border-white/5 space-y-1.5 leading-relaxed text-[#aaa]">
                  <p>• <strong>30% Advance</strong> unlocks exactly <strong>48 hours after the drop closes</strong> to fund fabric sourcing and manufacturing.</p>
                  <p>• <strong>70% Balance</strong> unlocks exactly <strong>7 days after the release date</strong> unless frozen by Admin due to an open dispute.</p>
                  <p>• Funds transfer directly on Solana to your brand&apos;s designated payout wallet when you click Claim (if you skip the 30% advance, claiming the 70% balance pays 100% of net unpaid proceeds).</p>
                </div>
              </details>

              <div className="space-y-4">
                {loading ? (
                  [0, 1].map((idx) => (
                    <div key={idx} className="card-glass p-5 sm:p-6 rounded-2xl sm:rounded-3xl border-white/10 flex flex-col gap-4 animate-pulse">
                      <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/[0.07]">
                        <div className="space-y-2">
                          <div className="h-5 w-52 rounded bg-white/10" />
                          <div className="h-3 w-36 rounded bg-white/[0.06]" />
                        </div>
                        <div className="space-y-1.5 text-right">
                          <div className="h-5 w-24 rounded bg-white/10 ml-auto" />
                          <div className="h-3 w-20 rounded bg-white/[0.06] ml-auto" />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                        {[0, 1, 2, 3].map((cell) => (
                          <div key={cell} className="rounded-xl bg-black/40 border border-white/10 p-3 space-y-2">
                            <div className="h-2.5 w-20 rounded bg-white/[0.06]" />
                            <div className="h-4 w-24 rounded bg-white/10" />
                            <div className="h-2.5 w-16 rounded bg-white/[0.06]" />
                          </div>
                        ))}
                      </div>
                      <div className="flex gap-2.5">
                        <div className="h-10 w-44 rounded-xl bg-white/[0.06]" />
                        <div className="h-10 w-44 rounded-xl bg-white/[0.06]" />
                      </div>
                    </div>
                  ))
                ) : enrichedBatches.length === 0 ? (
                  <div className="card-glass p-10 text-center rounded-3xl border-white/10 text-xs text-[#888]">
                    No active payout batches yet. Once you publish a drop, live sales analytics and 30%/70% payout windows will appear here.
                  </div>
                ) : (
                  enrichedBatches.map(({ batch: b, edition: ed, activeOrdersCount, cancelledOrdersCount, activeUnits, cancelledUnits, escrow, netLamports, paidLamports }) => {
                    const closesMs = new Date(b.closes_at).getTime();
                    const releaseMs = new Date(b.release_at).getTime();
                    const advanceUnlockMs = escrow?.advance_eligible_at
                      ? new Date(escrow.advance_eligible_at).getTime()
                      : closesMs + 48 * 3600000;
                    const balanceUnlockMs = escrow?.balance_eligible_at
                      ? new Date(escrow.balance_eligible_at).getTime()
                      : releaseMs + 7 * 86400000;

                    const advanceClaimed = Boolean(escrow?.advance_claimed);
                    const balanceClaimed = Boolean(escrow?.balance_claimed);
                    const isFrozen = Boolean(escrow?.frozen);
                    const isManualSettlement = Boolean(escrow?.manual_settlement);
                    const isBatchEscrowFailed = b.chain_status === 'initialized' && !escrow && escrowFailedIds.includes(b.id);
                    const isBatchEscrowLoading =
                      b.chain_status === 'initialized' && !escrow && !isBatchEscrowFailed && (isSyncingEscrow || !escrowSyncedOnce);
                    const escrowReady = b.chain_status !== 'initialized' || Boolean(escrow);
                    const advanceEligible = escrowReady && !advanceClaimed && !isFrozen && !isManualSettlement && netLamports > 0 && earningsNowMs >= advanceUnlockMs;
                    const balanceEligible = escrowReady && !balanceClaimed && !isFrozen && !isManualSettlement && netLamports > 0 && earningsNowMs >= balanceUnlockMs;

                    const netSol = netLamports / 1e9;
                    const advanceSol = netSol * 0.3;
                    const balanceSliceSol = Math.max(0, netSol - advanceSol);
                    const balanceSol = advanceClaimed ? Math.max(0, netLamports - paidLamports) / 1e9 : balanceSliceSol;
                    const maxSupply = Number(ed?.max_supply) || 0;

                    const isClaimingThisAdvance = claimingBatchId === b.id && claimingAction === 'advance';
                    const isClaimingThisBalance = claimingBatchId === b.id && claimingAction === 'balance';
                    const stepLabel =
                      claimStep === 'prepare'
                        ? 'Preparing...'
                        : claimStep === 'sign'
                        ? 'Confirm in Phantom...'
                        : claimStep === 'submit'
                        ? 'Broadcasting...'
                        : 'Confirming...';

                    return (
                      <div key={b.id} className="card-glass p-5 sm:p-6 rounded-2xl sm:rounded-3xl border-white/10 flex flex-col gap-4">
                        {/* Batch Header */}
                        <div className="flex flex-wrap items-start justify-between gap-3 pb-3 border-b border-white/[0.07]">
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm sm:text-base font-bold text-white">{ed?.name || b.name}</span>
                              <span className="text-[0.62rem] font-mono text-[#777] px-2 py-0.5 rounded-full bg-white/[0.04] border border-white/10">
                                {b.name}
                              </span>
                              {isFrozen ? (
                                <span className="text-[0.6rem] font-mono font-bold uppercase px-2 py-0.5 rounded-full bg-red-500/15 text-red-300 border border-red-500/30">
                                  🔒 Vault Frozen
                                </span>
                              ) : isManualSettlement ? (
                                <span className="text-[0.6rem] font-mono font-bold uppercase px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                  ⚖ Manual Admin Settlement
                                </span>
                              ) : balanceClaimed ? (
                                <span className="text-[0.6rem] font-mono font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                  ✓ Fully Settled
                                </span>
                              ) : advanceClaimed ? (
                                <span className="text-[0.6rem] font-mono font-bold uppercase px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-300 border border-blue-500/30">
                                  30% Advance Claimed
                                </span>
                              ) : null}
                            </div>
                            {b.chain_vault_address && (
                              <div className="flex flex-wrap items-center gap-3 mt-1 text-[0.65rem] font-mono text-[#777]">
                                <span>Vault: {truncateAddress(b.chain_vault_address)}</span>
                                <a
                                  href={solanaExplorerAccountUrl(b.chain_vault_address)}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-emerald-400 hover:text-emerald-300 underline"
                                >
                                  Inspect Escrow on Solana ↗
                                </a>
                              </div>
                            )}
                          </div>
                          <div className="text-right font-mono">
                            {isBatchEscrowLoading ? (
                              <div className="space-y-1.5 animate-pulse">
                                <div className="h-4 w-24 rounded bg-white/10 ml-auto" />
                                <div className="h-3 w-20 rounded bg-white/[0.06] ml-auto" />
                              </div>
                            ) : (
                              <>
                                <span className="text-sm font-bold text-white block">{netSol.toFixed(4)} SOL</span>
                                <span className="text-[0.62rem] text-emerald-400">≈ ${(netSol * liveSolPrice).toFixed(2)} USD net</span>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Per-Batch Sales & Payout Breakdown Grid */}
                        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                          <div className="rounded-xl bg-black/40 border border-white/10 p-3">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[0.58rem] font-mono uppercase text-[#777]">Units Purchased</span>
                              <button
                                type="button"
                                onClick={() => setStatsBreakdownBatchId(b.id)}
                                title="View full order & unit breakdown"
                                aria-label="View order and unit breakdown"
                                className="w-5 h-5 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/15 hover:border-white/40 text-[0.65rem] font-mono font-bold text-white/75 hover:text-white flex items-center justify-center transition-colors shrink-0"
                              >
                                i
                              </button>
                            </div>
                            <span className="text-sm font-bold text-white font-mono mt-0.5 block">
                              {activeUnits}{maxSupply > 0 ? ` / ${maxSupply}` : ''} active
                            </span>
                            <span className="text-[0.6rem] font-mono text-[#777]">
                              {activeOrdersCount} order{activeOrdersCount === 1 ? '' : 's'}
                              {cancelledUnits > 0
                                ? ` · ${cancelledOrdersCount} cancelled (${cancelledUnits} unit${cancelledUnits === 1 ? '' : 's'})`
                                : ''}
                            </span>
                          </div>

                          <div className="rounded-xl bg-black/40 border border-white/10 p-3">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[0.58rem] font-mono uppercase text-[#777]">Paid Out So Far</span>
                              <button
                                type="button"
                                onClick={() => openPayoutInfoModal(b.id, escrow?.vault_address || b.chain_vault_address)}
                                title="View wallet payout ledger & on-chain claim history"
                                aria-label="View wallet payout ledger and on-chain claim history"
                                className="w-5 h-5 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/15 hover:border-white/40 text-[0.65rem] font-mono font-bold text-white/75 hover:text-white flex items-center justify-center transition-colors shrink-0"
                              >
                                i
                              </button>
                            </div>
                            {isBatchEscrowLoading ? (
                              <div className="mt-1.5 space-y-1.5 animate-pulse">
                                <div className="h-4 w-24 rounded bg-emerald-400/15" />
                                <div className="h-2.5 w-20 rounded bg-white/[0.06]" />
                              </div>
                            ) : isBatchEscrowFailed ? (
                              <div className="mt-1 space-y-1">
                                <span className="text-xs font-bold text-amber-300 font-mono block">— Unavailable</span>
                                <button
                                  type="button"
                                  onClick={() => refreshEscrowSummaries(batchesByEdition)}
                                  className="text-[0.6rem] font-mono text-emerald-400 hover:text-emerald-300 underline"
                                >
                                  Retry sync
                                </button>
                              </div>
                            ) : (
                              <>
                                <span className="text-sm font-bold text-emerald-300 font-mono mt-0.5 block">
                                  {(paidLamports / 1e9).toFixed(4)} SOL
                                </span>
                                <span className="text-[0.6rem] font-mono text-[#777]">
                                  {escrow?.seller_payment_wallet ? `To ${truncateAddress(escrow.seller_payment_wallet)}` : 'Brand payout wallet'}
                                </span>
                              </>
                            )}
                          </div>

                          <div className="rounded-xl bg-black/40 border border-white/10 p-3">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[0.58rem] font-mono uppercase text-[#777]">
                                30% Advance {isBatchEscrowLoading ? '' : `(${advanceSol.toFixed(4)} SOL)`}
                              </span>
                              <button
                                type="button"
                                onClick={() => openPayoutInfoModal(b.id, escrow?.vault_address || b.chain_vault_address)}
                                title="View 30% advance & wallet claim details"
                                aria-label="View 30 percent advance and wallet claim details"
                                className="w-5 h-5 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/15 hover:border-white/40 text-[0.65rem] font-mono font-bold text-white/75 hover:text-white flex items-center justify-center transition-colors shrink-0"
                              >
                                i
                              </button>
                            </div>
                            {isBatchEscrowLoading ? (
                              <div className="mt-1.5 space-y-1.5 animate-pulse">
                                <div className="h-4 w-20 rounded bg-white/10" />
                                <div className="h-2.5 w-24 rounded bg-white/[0.06]" />
                              </div>
                            ) : advanceClaimed ? (
                              <span className="text-xs font-bold text-emerald-400 font-mono mt-0.5 block">✓ Claimed</span>
                            ) : earningsNowMs >= advanceUnlockMs ? (
                              <span className="text-xs font-bold text-emerald-300 font-mono mt-0.5 block">🟢 Eligible Now</span>
                            ) : (
                              <>
                                <span className="text-[0.68rem] font-bold text-amber-300 font-mono mt-0.5 block">
                                  ⏳ {formatCountdown(advanceUnlockMs)}
                                </span>
                                <span className="text-[0.58rem] font-mono text-[#888] block">
                                  {formatExactDateTime(advanceUnlockMs)}
                                </span>
                              </>
                            )}
                          </div>

                          <div className="rounded-xl bg-black/40 border border-white/10 p-3">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-[0.58rem] font-mono uppercase text-[#777]">
                                70% Balance {isBatchEscrowLoading ? '' : `(${balanceSol.toFixed(4)} SOL)`}
                              </span>
                              <button
                                type="button"
                                onClick={() => openPayoutInfoModal(b.id, escrow?.vault_address || b.chain_vault_address)}
                                title="View 70% balance & wallet claim details"
                                aria-label="View 70 percent balance and wallet claim details"
                                className="w-5 h-5 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/15 hover:border-white/40 text-[0.65rem] font-mono font-bold text-white/75 hover:text-white flex items-center justify-center transition-colors shrink-0"
                              >
                                i
                              </button>
                            </div>
                            {isBatchEscrowLoading ? (
                              <div className="mt-1.5 space-y-1.5 animate-pulse">
                                <div className="h-4 w-20 rounded bg-white/10" />
                                <div className="h-2.5 w-24 rounded bg-white/[0.06]" />
                              </div>
                            ) : balanceClaimed ? (
                              <span className="text-xs font-bold text-emerald-400 font-mono mt-0.5 block">✓ Claimed</span>
                            ) : earningsNowMs >= balanceUnlockMs ? (
                              <span className="text-xs font-bold text-emerald-300 font-mono mt-0.5 block">🟢 Eligible Now</span>
                            ) : (
                              <>
                                <span className="text-[0.68rem] font-bold text-amber-300 font-mono mt-0.5 block">
                                  ⏳ {formatCountdown(balanceUnlockMs)}
                                </span>
                                <span className="text-[0.58rem] font-mono text-[#888] block">
                                  {formatExactDateTime(balanceUnlockMs)}
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        {isManualSettlement && !balanceClaimed && (
                          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200 leading-relaxed">
                            An admin dispute refund occurred on this vault, switching it to <strong>Manual Settlement</strong> on-chain. Remaining creator balance ({balanceSol.toFixed(4)} SOL) is disbursed directly by Circuit Admin after final settlement review.
                          </div>
                        )}

                        {/* Claim Buttons — strictly gated by on-chain unlock time & escrow state */}
                        <div className="flex flex-wrap items-center gap-2.5 pt-1">
                          {isBatchEscrowLoading ? (
                            <span className="px-4 py-2.5 rounded-xl text-xs font-mono text-[#777] bg-white/[0.02] border border-white/10">
                              Syncing vault...
                            </span>
                          ) : isBatchEscrowFailed ? (
                            <button
                              type="button"
                              onClick={() => refreshEscrowSummaries(batchesByEdition)}
                              className="px-4 py-2.5 rounded-xl text-xs font-mono font-bold text-amber-300 bg-amber-500/10 border border-amber-500/30 hover:bg-amber-500/20 transition-colors"
                            >
                              ↻ Retry Vault Sync
                            </button>
                          ) : (
                            <>
                              {/* 30% Advance Action / Lock Status */}
                              {advanceClaimed ? (
                                <span className="px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider font-mono bg-emerald-500/10 text-emerald-400/80 border border-emerald-500/20">
                                  ✓ 30% Advance Claimed
                                </span>
                              ) : advanceEligible ? (
                                <button
                                  type="button"
                                  onClick={() => handleClaimPayout(b.id, 'advance')}
                                  disabled={claimingBatchId === b.id}
                                  className="px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider font-mono border bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/30 transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                                >
                                  {isClaimingThisAdvance
                                    ? stepLabel
                                    : `Claim 30% Advance (${advanceSol.toFixed(4)} SOL)`}
                                </button>
                              ) : !balanceClaimed && !isFrozen && !isManualSettlement && netLamports > 0 ? (
                                <span className="px-3.5 py-2.5 rounded-xl text-xs font-mono text-[#888] bg-white/[0.02] border border-white/10">
                                  🔒 30% Advance unlocks {formatCountdown(advanceUnlockMs)} ({formatExactDateTime(advanceUnlockMs)})
                                </span>
                              ) : null}

                              {/* 70% Final Balance Action / Lock Status */}
                              {balanceClaimed ? (
                                <span className="px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider font-mono bg-emerald-500/10 text-emerald-400/80 border border-emerald-500/20">
                                  ✓ Final Balance Claimed
                                </span>
                              ) : isFrozen ? (
                                <span className="px-3.5 py-2.5 rounded-xl text-xs font-mono text-red-300 bg-red-500/10 border border-red-500/25">
                                  🔒 Payout Held — Under Admin Review
                                </span>
                              ) : isManualSettlement ? (
                                <span className="px-3.5 py-2.5 rounded-xl text-xs font-mono text-amber-300 bg-amber-500/10 border border-amber-500/25">
                                  ⚖ Final Balance Pending Admin Settlement
                                </span>
                              ) : balanceEligible ? (
                                <button
                                  type="button"
                                  onClick={() => handleClaimPayout(b.id, 'balance')}
                                  disabled={claimingBatchId === b.id}
                                  className="px-4 py-2.5 rounded-xl text-xs font-bold uppercase tracking-wider font-mono border bg-white text-black border-white hover:bg-neutral-200 transition-all disabled:opacity-60 disabled:cursor-not-allowed"
                                >
                                  {isClaimingThisBalance
                                    ? stepLabel
                                    : `Claim 70% Balance (${balanceSol.toFixed(4)} SOL)`}
                                </button>
                              ) : netLamports > 0 ? (
                                <span className="px-3.5 py-2.5 rounded-xl text-xs font-mono text-[#888] bg-white/[0.02] border border-white/10">
                                  🔒 Final Balance unlocks {formatCountdown(balanceUnlockMs)} ({formatExactDateTime(balanceUnlockMs)})
                                </span>
                              ) : null}
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          );
        })()}
        {/* Order & Unit Breakdown Modal (from My Earnings ⓘ button) */}
        {statsBreakdownBatchId && (() => {
          const allBatchesFlat = Object.entries(batchesByEdition).flatMap(([edId, list]) =>
            list.map((b) => ({ batch: b, edition: editions.find((e) => e.id === edId) || null }))
          );
          const match = allBatchesFlat.find((x) => x.batch.id === statsBreakdownBatchId);
          if (!match) return null;

          const bOrders = [...(ordersByBatch[match.batch.id] || [])].sort(
            (a, b) =>
              new Date(b.purchased_at || b.created_at || 0).getTime() -
              new Date(a.purchased_at || a.created_at || 0).getTime()
          );
          const activeList = bOrders.filter(isOrderActiveForProduction);
          const voidedList = bOrders.filter((o) => !isOrderActiveForProduction(o));
          const activeUnitTotal = activeList.reduce((s, o) => s + (Number(o.quantity) || 1), 0);
          const voidedUnitTotal = voidedList.reduce((s, o) => s + (Number(o.quantity) || 1), 0);
          const multiUnitOrdersCount = bOrders.filter((o) => (Number(o.quantity) || 1) > 1).length;

          const activeSizeBreakdown: Record<string, number> = {};
          activeList.forEach((o) => {
            decodeUnitSizes(o.size, Number(o.quantity) || 1).forEach((sz) => {
              activeSizeBreakdown[sz] = (activeSizeBreakdown[sz] || 0) + 1;
            });
          });

          return (
            <div
              className="fixed inset-0 z-[2000] flex items-start sm:items-center justify-center p-3 sm:p-5 bg-black/85 backdrop-blur-md overflow-y-auto animate-fade-in"
              onClick={() => setStatsBreakdownBatchId(null)}
            >
              <div
                className="w-full max-w-2xl max-h-[calc(100dvh-1.5rem)] overflow-y-auto my-auto rounded-3xl border border-white/15 bg-[#0b0b0c] p-5 sm:p-6 shadow-[0_30px_80px_rgba(0,0,0,0.85)] flex flex-col gap-4"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
                  <div>
                    <span className="text-[0.6rem] font-mono uppercase tracking-[0.2em] text-emerald-400 block">
                      Order &amp; Unit Breakdown
                    </span>
                    <h3 className="text-base sm:text-lg font-bold text-white">
                      {match.edition?.name || match.batch.name}
                    </h3>
                    <span className="text-[0.68rem] font-mono text-[#777]">{match.batch.name}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStatsBreakdownBatchId(null)}
                    className="w-8 h-8 rounded-full border border-white/15 text-white/70 hover:text-white hover:border-white/35 flex items-center justify-center text-sm shrink-0"
                    aria-label="Close order breakdown"
                  >
                    ✕
                  </button>
                </div>

                {/* Top Summary Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono">
                  <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3">
                    <span className="text-[0.58rem] uppercase text-[#777] block">Total Orders</span>
                    <span className="text-base font-bold text-white block mt-0.5">{bOrders.length}</span>
                    <span className="text-[0.6rem] text-[#777]">{activeUnitTotal + voidedUnitTotal} total units</span>
                  </div>
                  <div className="rounded-xl bg-emerald-500/[0.06] border border-emerald-500/25 p-3">
                    <span className="text-[0.58rem] uppercase text-emerald-300/80 block">Active</span>
                    <span className="text-base font-bold text-emerald-300 block mt-0.5">
                      {activeUnitTotal}{match.edition?.max_supply ? ` / ${match.edition.max_supply}` : ''} units
                    </span>
                    <span className="text-[0.6rem] text-emerald-400/75">{activeList.length} order{activeList.length === 1 ? '' : 's'}</span>
                  </div>
                  <div className="rounded-xl bg-red-500/[0.06] border border-red-500/25 p-3">
                    <span className="text-[0.58rem] uppercase text-red-300/80 block">Cancelled / Refunded</span>
                    <span className="text-base font-bold text-red-300 block mt-0.5">{voidedUnitTotal} units</span>
                    <span className="text-[0.6rem] text-red-400/75">{voidedList.length} order{voidedList.length === 1 ? '' : 's'}</span>
                  </div>
                  <div className="rounded-xl bg-white/[0.03] border border-white/10 p-3">
                    <span className="text-[0.58rem] uppercase text-[#777] block">Multi-Unit Orders</span>
                    <span className="text-base font-bold text-white block mt-0.5">{multiUnitOrdersCount}</span>
                    <span className="text-[0.6rem] text-[#777]">Orders with 2+ units</span>
                  </div>
                </div>

                {/* Active Size Distribution */}
                {Object.keys(activeSizeBreakdown).length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                    <span className="text-[0.62rem] uppercase text-[#777]">Active Sizes:</span>
                    {Object.entries(activeSizeBreakdown).map(([sz, count]) => (
                      <span
                        key={sz}
                        className="px-2.5 py-1 rounded-full bg-white/[0.05] border border-white/10 text-white/90 text-[0.68rem]"
                      >
                        {sz}: <strong className="text-emerald-300">{count}</strong>
                      </span>
                    ))}
                  </div>
                )}

                {/* Per-Order Audit List */}
                <div className="flex flex-col gap-2 max-h-72 overflow-y-auto pr-1">
                  {bOrders.length === 0 ? (
                    <div className="p-6 text-center text-xs text-[#777] rounded-xl border border-white/10">
                      No orders recorded for this batch yet.
                    </div>
                  ) : (
                    bOrders.map((o) => {
                      const active = isOrderActiveForProduction(o);
                      const qty = Number(o.quantity) || 1;
                      const decodedSizes = decodeUnitSizes(o.size, qty);
                      const sizeSummary = Array.from(new Set(decodedSizes)).length === 1
                        ? decodedSizes[0]
                        : decodedSizes.join(', ');
                      const solAmt = o.amount_lamports ? (Number(o.amount_lamports) / 1e9).toFixed(4) : '0.0000';
                      const ts = o.purchased_at || o.created_at;

                      return (
                        <div
                          key={o.id}
                          className={`rounded-xl border p-3 flex flex-wrap items-center justify-between gap-2 text-xs ${
                            active
                              ? 'border-white/10 bg-white/[0.02]'
                              : 'border-red-500/20 bg-red-500/[0.04] opacity-80'
                          }`}
                        >
                          <div className="flex flex-col gap-0.5 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`px-2 py-0.5 rounded-full text-[0.58rem] font-mono font-bold uppercase ${
                                  active
                                    ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                    : 'bg-red-500/15 text-red-300 border border-red-500/30'
                                }`}
                              >
                                {active ? 'Active' : o.cancelled ? 'Cancelled' : 'Refunded'}
                              </span>
                              <span className="font-mono font-bold text-white">
                                {qty} unit{qty === 1 ? '' : 's'} · {sizeSummary}
                              </span>
                              {o.garment_serial && active && (
                                <span className="text-[0.62rem] font-mono text-amber-300">
                                  #{o.garment_serial}{qty > 1 ? `–#${Number(o.garment_serial) + qty - 1}` : ''}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-2 text-[0.62rem] font-mono text-[#777]">
                              <span>Buyer: {o.buyer_wallet ? truncateAddress(o.buyer_wallet) : '—'}</span>
                              {ts && (
                                <span>
                                  · {new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-3 font-mono shrink-0">
                            <span className={`font-bold ${active ? 'text-white' : 'text-red-300 line-through'}`}>
                              {solAmt} SOL
                            </span>
                            {o.order_address && (
                              <a
                                href={solanaExplorerAccountUrl(o.order_address)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[0.62rem] text-emerald-400 hover:text-emerald-300 underline"
                              >
                                PDA ↗
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          );
        })()}

        {/* Wallet Payout & Vault Ledger Modal (from Paid Out / 30% / 70% ⓘ buttons) */}
        {payoutInfoBatchId && (() => {
          const allBatchesFlat = Object.entries(batchesByEdition).flatMap(([edId, list]) =>
            list.map((b) => ({ batch: b, edition: editions.find((e) => e.id === edId) || null }))
          );
          const match = allBatchesFlat.find((x) => x.batch.id === payoutInfoBatchId);
          if (!match) return null;

          const { batch: b, edition: ed } = match;
          const escrow = escrowByBatch[b.id];
          const bOrders = ordersByBatch[b.id] || [];
          const cancelledOrders = bOrders.filter((o) => !isOrderActiveForProduction(o));

          const depositedSol = (escrow ? Number(escrow.total_deposited || 0) : bOrders.reduce((s, o) => s + Number(o.amount_lamports || 0), 0)) / 1e9;
          const cancelledSol = (escrow ? Number(escrow.total_cancelled || 0) : cancelledOrders.reduce((s, o) => s + Number(o.amount_lamports || 0), 0)) / 1e9;
          const adminRefundedSol = (escrow ? Number(escrow.total_admin_refunded || 0) : 0) / 1e9;
          const topupsSol = (escrow ? Number(escrow.total_topups || 0) : 0) / 1e9;
          const redirectedSol = (escrow ? Number(escrow.total_redirected || 0) : 0) / 1e9;
          const paidSol = (escrow ? Number(escrow.total_seller_paid || 0) : 0) / 1e9;
          const netSol = Math.max(0, depositedSol - cancelledSol - adminRefundedSol);
          const remainingSol = Math.max(0, netSol - paidSol);
          const advanceSol = netSol * 0.3;
          const balanceSol = escrow?.advance_claimed ? remainingSol : Math.max(0, netSol - advanceSol);

          const walletDest = escrow?.seller_payment_wallet || b.chain_terms?.payment_wallet || selectedBrand?.payment_wallet_address || '';
          const vaultAddr = escrow?.vault_address || b.chain_vault_address || '';
          const batchAddr = escrow?.batch_address || b.chain_batch_address || '';
          const txs = vaultTxHistory[b.id] || [];
          const isLoadingTxs = loadingVaultTxBatchId === b.id;

          const fmtDt = (val?: string | null) =>
            val && !isNaN(new Date(val).getTime())
              ? new Date(val).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
              : '—';
          const copyVal = (val: string, label: string) => {
            if (typeof navigator !== 'undefined' && navigator.clipboard && val) {
              navigator.clipboard.writeText(val);
              showToast('Copied', `${label} copied to clipboard.`);
            }
          };

          return (
            <div
              className="fixed inset-0 z-50 bg-black/80 backdrop-blur-md flex items-center justify-center p-4"
              onClick={() => setPayoutInfoBatchId(null)}
            >
              <div
                className="bg-[#0B0B0D] border border-white/15 rounded-2xl sm:rounded-3xl max-w-2xl w-full max-h-[85vh] overflow-y-auto p-5 sm:p-6 flex flex-col gap-4 shadow-2xl"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-start justify-between gap-3 pb-3 border-b border-white/10">
                  <div>
                    <span className="text-[0.6rem] font-mono uppercase tracking-[0.2em] text-emerald-400 block">
                      Wallet Payout &amp; Vault Ledger
                    </span>
                    <h3 className="text-base sm:text-lg font-bold text-white mt-0.5">{ed?.name || b.name}</h3>
                    <span className="text-[0.68rem] font-mono text-[#888]">{b.name}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPayoutInfoBatchId(null)}
                    className="w-8 h-8 rounded-full border border-white/15 bg-white/[0.04] hover:bg-white/10 text-sm text-[#aaa] hover:text-white flex items-center justify-center shrink-0"
                    aria-label="Close payout ledger"
                  >
                    ✕
                  </button>
                </div>

                {/* Destination Payout Wallet */}
                <div className="rounded-xl bg-emerald-500/[0.05] border border-emerald-500/25 p-3.5 text-xs font-mono space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[0.6rem] uppercase tracking-wider text-emerald-300">Payout Destination Wallet</span>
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
                      onClick={() => copyVal(walletDest, 'Payout Wallet')}
                      className="text-white break-all text-left hover:text-emerald-300"
                    >
                      {walletDest} ⧉
                    </button>
                  ) : (
                    <span className="text-[#888]">Not set</span>
                  )}
                  <p className="text-[0.62rem] text-[#888] font-sans">
                    Locked at batch initialization. All 30% Advance and 70% Balance claims transfer directly to this wallet on Solana.
                  </p>
                </div>

                {/* Full Vault Accounting Ledger */}
                <div className="rounded-xl bg-black/40 border border-white/10 p-3.5 space-y-2 text-xs font-mono">
                  <span className="text-[0.6rem] uppercase tracking-wider text-[#888] block mb-1">Escrow Accounting</span>
                  <div className="flex justify-between">
                    <span className="text-[#888]">Gross Buyer Deposits</span>
                    <span className="text-white">{depositedSol.toFixed(4)} SOL</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#888]">Buyer Cancellations (24h window)</span>
                    <span className="text-red-300">-{cancelledSol.toFixed(4)} SOL</span>
                  </div>
                  {adminRefundedSol > 0 && (
                    <div className="flex justify-between">
                      <span className="text-[#888]">Admin Dispute Refunds</span>
                      <span className="text-red-300">-{adminRefundedSol.toFixed(4)} SOL</span>
                    </div>
                  )}
                  <div className="flex justify-between pt-1.5 border-t border-white/10 font-bold">
                    <span className="text-white">Net Creator Proceeds</span>
                    <span className="text-white">
                      {netSol.toFixed(4)} SOL <span className="text-emerald-400 font-normal">(≈ ${(netSol * liveSolPrice).toFixed(2)})</span>
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#888]">Already Claimed to Wallet</span>
                    <span className="text-emerald-300 font-bold">{paidSol.toFixed(4)} SOL</span>
                  </div>
                  {topupsSol > 0 && (
                    <div className="flex justify-between">
                      <span className="text-[#888]">Admin Top-Ups</span>
                      <span className="text-blue-300">+{topupsSol.toFixed(4)} SOL</span>
                    </div>
                  )}
                  {redirectedSol > 0 && (
                    <div className="flex justify-between">
                      <span className="text-[#888]">Admin Redirects</span>
                      <span className="text-amber-300">-{redirectedSol.toFixed(4)} SOL</span>
                    </div>
                  )}
                  <div className="flex justify-between pt-1.5 border-t border-white/10 font-bold">
                    <span className="text-amber-300">Remaining Unpaid Balance</span>
                    <span className="text-amber-300">
                      {remainingSol.toFixed(4)} SOL <span className="text-[#888] font-normal">(≈ ${(remainingSol * liveSolPrice).toFixed(2)})</span>
                    </span>
                  </div>
                </div>

                {/* Milestone Schedule */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs font-mono">
                  <div className="rounded-xl bg-white/[0.02] border border-white/10 p-3 space-y-1">
                    <span className="text-[0.58rem] uppercase text-[#777] block">30% Advance Milestone</span>
                    <span className="text-sm font-bold text-white block">{advanceSol.toFixed(4)} SOL</span>
                    <span className="text-[0.65rem] text-[#aaa] block">
                      Unlocks: {fmtDt(escrow?.advance_eligible_at || new Date(new Date(b.closes_at).getTime() + 48 * 3600000).toISOString())}
                    </span>
                    <span className={`text-[0.65rem] font-bold block ${escrow?.advance_claimed ? 'text-emerald-400' : 'text-amber-300'}`}>
                      {escrow?.advance_claimed ? '✓ Claimed to wallet' : 'Pending claim'}
                    </span>
                  </div>
                  <div className="rounded-xl bg-white/[0.02] border border-white/10 p-3 space-y-1">
                    <span className="text-[0.58rem] uppercase text-[#777] block">70% Final Balance Milestone</span>
                    <span className="text-sm font-bold text-white block">{balanceSol.toFixed(4)} SOL</span>
                    <span className="text-[0.65rem] text-[#aaa] block">
                      Unlocks: {fmtDt(escrow?.balance_eligible_at || new Date(new Date(b.release_at).getTime() + 7 * 86400000).toISOString())}
                    </span>
                    <span className={`text-[0.65rem] font-bold block ${
                      escrow?.balance_claimed ? 'text-emerald-400' : escrow?.frozen ? 'text-red-300' : escrow?.manual_settlement ? 'text-amber-300' : 'text-amber-300'
                    }`}>
                      {escrow?.balance_claimed
                        ? '✓ Claimed to wallet'
                        : escrow?.frozen
                          ? '🔒 Frozen by Admin'
                          : escrow?.manual_settlement
                            ? '⚖ Manual Admin Settlement'
                            : 'Pending unlock / claim'}
                    </span>
                  </div>
                </div>

                {/* On-Chain Addresses & Live Vault Transactions */}
                <div className="rounded-xl bg-black/40 border border-white/10 p-3.5 space-y-2 text-xs font-mono">
                  <div className="flex items-center justify-between">
                    <span className="text-[0.6rem] uppercase tracking-wider text-[#888]">On-Chain Vault Activity</span>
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
                              {truncateAddress(tx.signature)}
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

        {/* Schedule Adjustment Modal */}
        {scheduleWarningModal.isOpen && (
          <div className="fixed inset-0 z-[2000] flex items-start sm:items-center justify-center p-3 sm:p-4 bg-black/80 backdrop-blur-md animate-fade-in overflow-y-auto">
            <div className="card-glass p-5 sm:p-8 max-w-lg w-full rounded-3xl border-white/20 bg-[#0E0E0E]/95 shadow-2xl flex flex-col gap-5 my-auto max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-3rem)] overflow-y-auto">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400 text-lg">
                  ⏰
                </div>
                <div>
                  <h3 className="text-base font-bold text-white">Scheduled Launch Time Passed</h3>
                  <p className="text-xs text-[#888]">Preorder vaults require opening in the future.</p>
                </div>
              </div>

              <div className="p-4 rounded-2xl bg-white/[0.03] border border-white/10 text-xs text-[#aaa] space-y-2 leading-relaxed">
                <p>
                  Your chosen launch time (<span className="text-white font-mono font-bold">{scheduleWarningModal.pastTimeStr}</span>) was reached while completing the draft.
                </p>
                <p>
                  On Solana, on-chain preorder escrow vaults cannot be initialized with a timestamp in the past.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setScheduleWarningModal(prev => ({ ...prev, isOpen: false }));
                    setWizardStep(2);
                  }}
                  className="flex-1 py-3 px-4 rounded-xl text-xs font-mono uppercase tracking-wider text-[#aaa] hover:text-white border border-white/10 hover:border-white/20 bg-white/[0.02]"
                >
                  Adjust Schedule Manually
                </button>

                <button
                  type="button"
                  onClick={scheduleWarningModal.onAutoAdjustAndPublish}
                  className="flex-1 btn-circuit py-3 px-5 text-xs font-bold uppercase tracking-wider justify-center"
                >
                  <span>Launch in 15 Minutes →</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Creator Account Registration & Editable Brand Profile Modal */}
        {brandModalMode && (
          <div className="fixed inset-0 z-[2000] flex items-start sm:items-center justify-center p-3 sm:p-4 bg-black/85 backdrop-blur-md animate-fade-in overflow-y-auto">
            <form
              onSubmit={handleSaveBrandProfile}
              className="card-glass p-5 sm:p-8 max-w-2xl w-full rounded-2xl sm:rounded-3xl border-white/20 bg-[#0E0E0E]/95 shadow-2xl flex flex-col gap-5 my-auto max-h-[calc(100dvh-1.5rem)] sm:max-h-[calc(100dvh-3rem)] overflow-y-auto"
            >
              <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
                <div>
                  <span className="text-[0.6rem] font-mono uppercase tracking-[0.2em] text-emerald-400 font-bold">
                    {brandModalMode === 'edit' ? 'Creator Brand Profile' : 'Creator Registration'}
                  </span>
                  <h3 className="text-xl font-bold text-white mt-1">
                    {brandModalMode === 'edit' ? 'Edit Saved Brand Details' : 'Register Your Brand Account'}
                  </h3>
                  <p className="text-xs text-[#888] mt-1">
                    These details automatically pre-fill every new drop you create and remain editable per drop.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setBrandModalMode(null)}
                  className="text-[#666] hover:text-white text-sm px-2 py-1"
                  aria-label="Close modal"
                >
                  ✕
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <label className="text-[0.65rem] font-mono uppercase text-[#aaa]">
                    Brand / Studio Name <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Lagos Atelier"
                    value={brandForm.name}
                    onChange={(e) => {
                      const val = e.target.value;
                      setBrandForm(prev => ({
                        ...prev,
                        name: val,
                        slug: !isBrandSlugEdited && brandModalMode === 'create' ? slugify(val) : prev.slug,
                      }));
                    }}
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-white/30"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-[0.65rem] font-mono uppercase text-[#aaa]">
                    Brand Handle (Slug) <span className="text-red-400">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    disabled={brandModalMode === 'edit'}
                    placeholder="lagos-atelier"
                    value={brandForm.slug}
                    onChange={(e) => {
                      setIsBrandSlugEdited(true);
                      setBrandForm(prev => ({ ...prev, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') }));
                    }}
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white font-mono focus:outline-none focus:border-white/30 disabled:opacity-50"
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-[0.65rem] font-mono uppercase text-[#aaa]">
                  Payout Wallet Address (Solana) <span className="text-red-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={brandForm.payment_wallet_address}
                  onChange={(e) => setBrandForm(prev => ({ ...prev, payment_wallet_address: e.target.value }))}
                  className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white font-mono focus:outline-none focus:border-white/30"
                />
              </div>

              <div className="border-t border-white/10 pt-4">
                <span className="text-[0.65rem] font-mono uppercase tracking-wider text-white/80 font-bold block mb-3">
                  Default Contact & Social Channels (Auto-filled on new drops)
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <input
                    type="email"
                    placeholder="Support Email (e.g. care@atelier.com)"
                    value={brandForm.support_email}
                    onChange={(e) => setBrandForm(prev => ({ ...prev, support_email: e.target.value }))}
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white font-mono focus:outline-none focus:border-white/30"
                  />
                  <input
                    type="text"
                    placeholder="WhatsApp (e.g. +234 800 000 0000)"
                    value={brandForm.whatsapp}
                    onChange={(e) => setBrandForm(prev => ({ ...prev, whatsapp: e.target.value }))}
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white font-mono focus:outline-none focus:border-white/30"
                  />
                  <input
                    type="text"
                    placeholder="Instagram (@handle or URL)"
                    value={brandForm.instagram}
                    onChange={(e) => setBrandForm(prev => ({ ...prev, instagram: e.target.value }))}
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white font-mono focus:outline-none focus:border-white/30"
                  />
                  <input
                    type="text"
                    placeholder="Twitter / X (@handle or URL)"
                    value={brandForm.twitter}
                    onChange={(e) => setBrandForm(prev => ({ ...prev, twitter: e.target.value }))}
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white font-mono focus:outline-none focus:border-white/30"
                  />
                </div>
              </div>

              <div className="border-t border-white/10 pt-4">
                <span className="text-[0.65rem] font-mono uppercase tracking-wider text-white/80 font-bold block mb-3">
                  Default Collection Point (Auto-filled on new drops)
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
                  <input
                    type="text"
                    placeholder="Location Name"
                    value={brandForm.pickup_name}
                    onChange={(e) => setBrandForm(prev => ({ ...prev, pickup_name: e.target.value }))}
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-white/30"
                  />
                  <input
                    type="text"
                    placeholder="City"
                    value={brandForm.pickup_city}
                    onChange={(e) => setBrandForm(prev => ({ ...prev, pickup_city: e.target.value }))}
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-white/30"
                  />
                  <input
                    type="text"
                    placeholder="Country"
                    value={brandForm.pickup_country}
                    onChange={(e) => setBrandForm(prev => ({ ...prev, pickup_country: e.target.value }))}
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-white/30"
                  />
                </div>
                <div className="grid grid-cols-1 gap-3">
                  <input
                    type="text"
                    placeholder="Street Address"
                    value={brandForm.pickup_address}
                    onChange={(e) => setBrandForm(prev => ({ ...prev, pickup_address: e.target.value }))}
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-white/30"
                  />
                  <input
                    type="text"
                    placeholder="Collection Instructions for Buyers"
                    value={brandForm.pickup_instructions}
                    onChange={(e) => setBrandForm(prev => ({ ...prev, pickup_instructions: e.target.value }))}
                    className="bg-[#0D0D0D] border border-white/10 rounded-xl p-2.5 text-xs text-white focus:outline-none focus:border-white/30"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-4 border-t border-white/10">
                <button
                  type="button"
                  onClick={() => setBrandModalMode(null)}
                  className="px-5 py-2.5 rounded-xl text-xs font-mono uppercase tracking-wider text-[#aaa] hover:text-white border border-white/10"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingBrand}
                  className="btn-circuit px-6 py-2.5 text-xs font-bold uppercase tracking-wider"
                >
                  <span>{isSavingBrand ? 'Saving...' : brandModalMode === 'edit' ? 'Save Brand Profile' : 'Register Brand →'}</span>
                </button>
              </div>
            </form>
          </div>
        )}
      </main>
    </div>
  );
}
