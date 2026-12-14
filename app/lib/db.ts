import * as backendApi from './backendApi';

const BASE = (process.env.NEXT_PUBLIC_BACKEND_URL ?? 'http://localhost:3001').replace(/\/+$/, '');

// ── Admin Authentication ────────────────────────────────────────────

export async function loginAdmin(identifier: string, passwordHash: string) {
  try {
    const res = await fetch(`${BASE}/api/auth/admin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identifier, passwordHash })
    });
    if (res.ok) {
      const data = await res.json();
      return data.admin;
    }
  } catch (err) {
    console.warn('Admin Auth notice:', err);
  }

  // Password-based admin login is retired (backend 410 USE_ADMIN_WALLET_AUTH).
  // Production requires authenticated Solana wallet signature.
  return null;
}

// Note: User mapping is handled by auth-context via SIWS (/api/auth/verify) and /api/user/email

// ── Order Management (Legacy V1 Fallbacks) ──────────────────────────

/**
 * @deprecated Legacy V1 order persistence. Verified on-chain purchases are automatically
 * stored in the database by confirmChainIntent and queried via backendApi.getMyChainOrders.
 */
export async function saveOrder(orderData: {
  email: string;
  drop_id: string;
  tx_signature: string;
  escrow_pda: string;
  amount_usd: number;
  size?: string;
  quantity?: number;
  garment_serial?: string;
  order_number?: number;
}) {
  try {
    const res = await fetch(`${BASE}/api/db/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(orderData)
    });
    if (res.ok) {
      return await res.json();
    }
  } catch (_) {
    // Legacy route may be disabled in verified chain mode; fall through to local cache
  }

  // Fallback: Local Storage
  if (typeof window !== 'undefined') {
    const orders = JSON.parse(localStorage.getItem('circuit_orders') || '[]');
    const newOrder = { ...orderData, status: 'pending', created_at: new Date().toISOString() };
    orders.push(newOrder);
    localStorage.setItem('circuit_orders', JSON.stringify(orders));
    return newOrder;
  }
}

/**
 * @deprecated Legacy V1 status update. On-chain orders update status via Solana programs
 * (e.g. executeVerifiedCancel and recordOrderCollected).
 */
export async function updateOrderStatus(txSignature: string, status: 'delivered' | 'cancelled') {
  try {
    const res = await fetch(`${BASE}/api/db/orders/${txSignature}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
    if (res.ok) {
      return await res.json();
    }
  } catch (_) {
    // Silently fall through to local cache update
  }

  // Fallback: Local Storage
  if (typeof window !== 'undefined') {
    const orders = JSON.parse(localStorage.getItem('circuit_orders') || '[]');
    const updatedOrders = orders.map((o: any) =>
      o.tx_signature === txSignature ? { ...o, status } : o
    );
    localStorage.setItem('circuit_orders', JSON.stringify(updatedOrders));
  }
}

/**
 * @deprecated Legacy V1 delivery update. V2 uses on-chain pickup locations.
 */
export async function updateOrderDelivery(email: string, location: string, address: string) {
  try {
    const res = await fetch(`${BASE}/api/db/orders/delivery`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, delivery_location: location, delivery_address: address })
    });
    if (res.ok) {
      return await res.json();
    }
  } catch (_) {
    // Silently fall through to local cache update
  }

  // Fallback: Local Storage
  if (typeof window !== 'undefined') {
    const orders = JSON.parse(localStorage.getItem('circuit_orders') || '[]');
    const updatedOrders = orders.map((o: any) =>
      o.email === email && o.status === 'pending'
        ? { ...o, delivery_location: location, delivery_address: address }
        : o
    );
    localStorage.setItem('circuit_orders', JSON.stringify(updatedOrders));
  }
}

export async function getUserOrders(email: string) {
  try {
    const res = await fetch(`${BASE}/api/db/orders/${encodeURIComponent(email)}`);
    if (res.ok) {
      return await res.json();
    }
  } catch (err) {
    console.error('getUserOrders Fetch Error:', err);
  }

  // Fallback: Local Storage
  if (typeof window !== 'undefined') {
    const orders = JSON.parse(localStorage.getItem('circuit_orders') || '[]');
    return orders.filter((o: any) => o.email === email);
  }
  return [];
}

// ── Editions / Collections ───────────────────────────────────────────

export async function getEditions(activeOnly = true) {
  let editions: any[] = [];

  // 1. If administrative/inactive editions are explicitly requested, prioritize authenticated /mine endpoint
  if (!activeOnly) {
    try {
      const mine = await backendApi.getMyEditions();
      if (mine && Array.isArray(mine) && mine.length > 0) {
        editions = mine.map(formatEditionImages);
        if (typeof window !== 'undefined') {
          try {
            localStorage.setItem('circuit_cached_editions', JSON.stringify(editions));
          } catch (_) {}
        }
        return editions;
      }
    } catch (err) {
      console.warn('Could not fetch /api/editions/mine:', err);
    }
  }

  // 2. Try public editions endpoint (published collections)
  try {
    const res = await fetch(`${BASE}/api/editions`);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data) && data.length > 0) {
        editions = data.map(formatEditionImages);
      }
    }
  } catch (err) {
    console.error('getEditions public Fetch Error:', err);
  }

  // 3. If public list is empty (e.g. editions are in draft before Solana batch init),
  // check if authenticated seller has managed collections available.
  if (editions.length === 0) {
    try {
      const mine = await backendApi.getMyEditions();
      if (mine && Array.isArray(mine) && mine.length > 0) {
        editions = mine.map(formatEditionImages);
        if (typeof window !== 'undefined') {
          try {
            localStorage.setItem('circuit_cached_editions', JSON.stringify(editions));
          } catch (_) {}
        }
      }
    } catch (_) {}
  }

  // 4. If still empty, check browser cache from recent admin session
  if (editions.length === 0 && typeof window !== 'undefined') {
    try {
      const cached = localStorage.getItem('circuit_cached_editions');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          editions = parsed;
        }
      }
    } catch (_) {}
  }

  return editions;
}

export function saveEditionSocialLinks(editionId: string, socialLinks: {
  instagram?: string;
  twitter?: string;
  whatsapp?: string;
  support_email?: string;
}) {
  if (typeof window === 'undefined' || !editionId) return;
  try {
    localStorage.setItem(`circuit_social_links_${editionId}`, JSON.stringify(socialLinks));
  } catch (_) {}
}

export function getEditionSocialLinks(editionId?: string, brandId?: string) {
  if (typeof window !== 'undefined') {
    try {
      if (editionId) {
        const stored = localStorage.getItem(`circuit_social_links_${editionId}`);
        if (stored) return JSON.parse(stored);
      }
      if (brandId) {
        const storedBrand = localStorage.getItem(`circuit_social_links_${brandId}`);
        if (storedBrand) return JSON.parse(storedBrand);
      }
    } catch (_) {}
  }
  return {
    instagram: '',
    twitter: '',
    whatsapp: '',
    support_email: 'support@circuit.fashion',
  };
}

export function saveEditionDeliveryOption(editionId: string, options: {
  allows_delivery: boolean;
  delivery_fee_usd?: number;
  delivery_notes?: string;
}) {
  if (typeof window === 'undefined' || !editionId) return;
  try {
    localStorage.setItem(`circuit_delivery_option_${editionId}`, JSON.stringify(options));
  } catch (_) {}
}

export function getEditionDeliveryOption(editionId?: string): {
  allows_delivery: boolean;
  delivery_fee_usd: number;
  delivery_notes: string;
} {
  if (typeof window !== 'undefined' && editionId) {
    try {
      const stored = localStorage.getItem(`circuit_delivery_option_${editionId}`);
      if (stored) return JSON.parse(stored);
    } catch (_) {}
  }
  return {
    allows_delivery: false, // Default: deactivated by brand
    delivery_fee_usd: 0,
    delivery_notes: '',
  };
}

function formatEditionImages(ed: any) {
  if (!ed) return ed;
  if (ed.images) {
    ed.images = ed.images.map((img: any) => {
      let finalUrl = img.url;
      if (finalUrl && finalUrl.includes('supabase') && !finalUrl.startsWith('/api/proxy-image')) {
        finalUrl = `/api/proxy-image?url=${encodeURIComponent(finalUrl)}`;
      }
      return {
        ...img,
        url: finalUrl && finalUrl.startsWith('/api/proxy-image') ? `${BASE}${finalUrl}` : finalUrl
      };
    });
  }

  // Ensure social_links is never missing on any edition
  if (!ed.social_links || Object.keys(ed.social_links).length === 0) {
    ed.social_links = getEditionSocialLinks(ed.id, ed.brand_id);
  }

  // Ensure delivery options configured by the brand are attached
  const deliveryOpt = getEditionDeliveryOption(ed.id);
  ed.allows_delivery = ed.allows_delivery !== undefined ? ed.allows_delivery : deliveryOpt.allows_delivery;
  ed.delivery_fee_usd = ed.delivery_fee_usd !== undefined ? ed.delivery_fee_usd : deliveryOpt.delivery_fee_usd;
  ed.delivery_notes = ed.delivery_notes !== undefined ? ed.delivery_notes : deliveryOpt.delivery_notes;

  return ed;
}

export async function getEditionById(id: string) {
  if (!id) return null;

  // 1. Try public endpoint
  try {
    const res = await fetch(`${BASE}/api/editions/${encodeURIComponent(id)}`);
    if (res.ok) {
      const data = await res.json();
      if (data && data.id) {
        return formatEditionImages(data);
      }
    }
  } catch (err) {
    console.error('getEditionById Fetch Error:', err);
  }

  // 2. Try authenticated seller endpoint for drafts
  try {
    const mine = await backendApi.getMyEditions();
    if (mine && Array.isArray(mine)) {
      const match = mine.find((e: any) => e.id === id);
      if (match) {
        return formatEditionImages(match);
      }
    }
  } catch (_) {}

  // 3. Try cached editions
  if (typeof window !== 'undefined') {
    try {
      const cached = localStorage.getItem('circuit_cached_editions');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed)) {
          const match = parsed.find((e: any) => e.id === id);
          if (match) return formatEditionImages(match);
        }
      }
    } catch (_) {}
  }

  return null;
}

export async function saveEdition(editionData: any) {
  try {
    // Separate supported fields for draft creation
    const payload: backendApi.CreateEditionPayload = {
      id: editionData.id,
      brand_id: editionData.brand_id,
      name: editionData.name,
      description: editionData.description,
      price_usd: Number(editionData.price_usd),
      max_supply: Number(editionData.max_supply),
      fabric: editionData.fabric,
      headpiece: editionData.headpiece,
      embroidery: editionData.embroidery,
      ...(editionData.social_links ? { social_links: editionData.social_links } : {}),
      ...(editionData.allows_delivery !== undefined ? {
        allows_delivery: Boolean(editionData.allows_delivery),
        delivery_fee_usd: editionData.allows_delivery
          ? Math.round((Number(editionData.delivery_fee_usd) || 0) * 100) / 100
          : 0,
        delivery_notes: String(editionData.delivery_notes || '').trim().slice(0, 2000),
      } : {}),
    };

    const res = await backendApi.createEdition(payload);
    return res;
  } catch (err) {
    console.error('saveEdition API Error:', err);
    throw err;
  }
}

// ── Complete Order Lifecycle Management ──────────────────────────────

export async function updateOrderStatusLifecycle(
  orderId: string,
  status: string,
  garmentSerial?: string
) {
  try {
    const res = await fetch(`${BASE}/api/db/orders/lifecycle`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, status, garmentSerial })
    });
    if (!res.ok) {
      const errData = await res.json();
      console.error('Update lifecycle error:', errData.error);
    } else {
      return await res.json();
    }
  } catch (err) {
    console.error('updateOrderStatusLifecycle Fetch Error:', err);
  }

  // Fallback: Local Storage
  if (typeof window !== 'undefined') {
    const orders = JSON.parse(localStorage.getItem('circuit_orders') || '[]');
    const updatedOrders = orders.map((o: any) => {
      if (o.id === orderId) {
        const updated = { ...o, status };
        if (garmentSerial) updated.garment_serial = garmentSerial;
        return updated;
      }
      return o;
    });
    localStorage.setItem('circuit_orders', JSON.stringify(updatedOrders));
  }
}

export async function updateOrderShipmentDetails(orderId: string, details: string) {
  try {
    const res = await fetch(`${BASE}/api/db/orders/shipment`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderId, details })
    });
    if (!res.ok) {
      const errData = await res.json();
      console.error('Update shipment details error:', errData.error);
    } else {
      return await res.json();
    }
  } catch (err) {
    console.error('updateOrderShipmentDetails Fetch Error:', err);
  }

  // Fallback: Local Storage
  if (typeof window !== 'undefined') {
    const orders = JSON.parse(localStorage.getItem('circuit_orders') || '[]');
    const updatedOrders = orders.map((o: any) =>
      o.id === orderId ? { ...o, shipment_details: details } : o
    );
    localStorage.setItem('circuit_orders', JSON.stringify(updatedOrders));
  }
}

export async function uploadEditionImage(file: File, id: string, tag?: string): Promise<{ url: string; path: string } | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onloadend = async () => {
      try {
        const base64Data = reader.result as string;
        const res = await backendApi.uploadEditionImage(id, base64Data, tag);
        if (res && res.publicUrl) {
          resolve({
            url: res.publicUrl,
            path: res.image.path
          });
        } else {
          resolve(null);
        }
      } catch (err) {
        console.error('uploadEditionImage Fetch Error:', err);
        resolve(null);
      }
    };
    reader.readAsDataURL(file);
  });
}

export async function deleteEditionImage(id: string, path: string): Promise<boolean> {
  try {
    const res = await backendApi.deleteEditionImage(id, path);
    return res && res.success;
  } catch (err) {
    console.error('deleteEditionImage Fetch Error:', err);
    return false;
  }
}

// ── Creator Brand Profile & Reusable Drop Defaults ──────────────────

export interface CreatorBrandProfile {
  brand_id: string;
  instagram?: string;
  twitter?: string;
  whatsapp?: string;
  support_email?: string;
  pickup_name?: string;
  pickup_address?: string;
  pickup_city?: string;
  pickup_country?: string;
  pickup_instructions?: string;
  allows_delivery?: boolean;
  delivery_fee_usd?: number;
  delivery_notes?: string;
  updated_at?: string;
}

export function saveCreatorBrandProfile(brandId: string, profile: Omit<CreatorBrandProfile, 'brand_id' | 'updated_at'>) {
  if (typeof window === 'undefined' || !brandId) return;
  try {
    const existing = getCreatorBrandProfile(brandId) || ({} as Partial<CreatorBrandProfile>);
    // Avoid overwriting previously saved defaults with empty strings (e.g. when saving a Step 1 draft)
    const cleaned: Partial<CreatorBrandProfile> = {};
    for (const [key, val] of Object.entries(profile)) {
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (trimmed) (cleaned as any)[key] = trimmed;
      } else if (val !== undefined) {
        (cleaned as any)[key] = val;
      }
    }
    const merged: CreatorBrandProfile = {
      ...existing,
      ...cleaned,
      brand_id: brandId,
      updated_at: new Date().toISOString(),
    };
    localStorage.setItem(`circuit_brand_profile_${brandId}`, JSON.stringify(merged));
  } catch (_) {}
}

export function getCreatorBrandProfile(brandId?: string): CreatorBrandProfile | null {
  if (typeof window === 'undefined' || !brandId) return null;
  try {
    const stored = localStorage.getItem(`circuit_brand_profile_${brandId}`);
    if (stored) return JSON.parse(stored) as CreatorBrandProfile;
  } catch (_) {}
  return null;
}

/**
 * Resolves reusable creator/brand defaults for a new drop:
 * 1. Saved brand profile in localStorage (non-empty fields)
 * 2. Fallback to the creator's most recent edition & batch from the database
 */
export function resolveCreatorDefaults(
  brandId: string | undefined,
  editions: any[],
  batchesByEdition: Record<string, backendApi.Batch[]>,
): CreatorBrandProfile | null {
  const saved = getCreatorBrandProfile(brandId);
  const brandEditions = brandId
    ? editions.filter((ed) => !ed.brand_id || ed.brand_id === brandId)
    : editions;

  const latestEdition = brandEditions[0];
  let latestBatch: backendApi.Batch | undefined;
  for (const ed of brandEditions) {
    const list = batchesByEdition[ed.id];
    if (list && list.length > 0) {
      latestBatch = list[0];
      break;
    }
  }

  if (!saved && !latestEdition && !latestBatch) return null;

  const latestSocials = latestEdition?.social_links || (latestEdition ? getEditionSocialLinks(latestEdition.id, brandId) : {});
  const latestDelivery = latestEdition ? getEditionDeliveryOption(latestEdition.id) : null;
  const loc = latestBatch?.pickup_locations?.[0];
  const addressParts = (loc?.address || '').split(',').map((s) => s.trim());

  return {
    brand_id: brandId || '',
    instagram: saved?.instagram || latestSocials?.instagram || '',
    twitter: saved?.twitter || latestSocials?.twitter || '',
    whatsapp: saved?.whatsapp || latestSocials?.whatsapp || '',
    support_email: saved?.support_email || latestSocials?.support_email || '',
    pickup_name: saved?.pickup_name || loc?.name || '',
    pickup_address: saved?.pickup_address || addressParts[0] || '',
    pickup_city: saved?.pickup_city || loc?.city || addressParts[1] || '',
    pickup_country: saved?.pickup_country || loc?.country || addressParts[2] || '',
    pickup_instructions: saved?.pickup_instructions || loc?.instructions || '',
    allows_delivery: saved?.allows_delivery ?? latestEdition?.allows_delivery ?? latestDelivery?.allows_delivery ?? false,
    delivery_fee_usd: saved?.delivery_fee_usd ?? latestEdition?.delivery_fee_usd ?? latestDelivery?.delivery_fee_usd ?? 0,
    delivery_notes: saved?.delivery_notes || latestEdition?.delivery_notes || latestDelivery?.delivery_notes || '',
  };
}
