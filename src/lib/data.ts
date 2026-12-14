import type { Product, Sale, SaleItem } from "../types";

export let currentRevision = 1;
export let canEditState = false;
export let isSupabaseConfigured = true;

// Token disimpan hanya di memori JS (bersama HttpOnly cookie dari /api/owner)
let ownerToken: string | null = null;

export function getOwnerToken(): string | null {
  return ownerToken;
}

export function setOwnerToken(token: string | null) {
  ownerToken = token;
}

export function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  if (ownerToken) {
    headers["Authorization"] = `Bearer ${ownerToken}`;
    headers["x-owner-token"] = ownerToken;
  }
  return headers;
}

export function getJakartaTodayIso(d: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Jakarta",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(d);
  } catch {
    return new Date(d.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }
}

function parseStateResponse(rawState: unknown, rev: number) {
  const state = (typeof rawState === "string" ? JSON.parse(rawState) : (rawState || {})) as Record<string, unknown>;
  currentRevision = Number(rev) || currentRevision || 1;
  const todayIso = getJakartaTodayIso();

  const rawProducts = (Array.isArray(state.products) ? state.products : []) as Record<string, unknown>[];
  const products: Product[] = rawProducts.map((p) => {
    const payloadObj = (p.payload as Record<string, unknown>) || {};
    const stockVal = Number(p.stock !== undefined ? p.stock : (payloadObj.stock ?? 0));
    const minStockVal = Number(p.min_stock !== undefined ? p.min_stock : (payloadObj.min_stock ?? 2));
    return {
      id: String(p.id || ""),
      urutan: Number(p.urutan || 0),
      sku: String(p.sku || p.kode || p.code || ""),
      code: String(p.code || p.kode || p.sku || ""),
      kode: String(p.kode || p.code || p.sku || ""),
      name: String(p.name || p.nama || ""),
      category: String(p.category || "Jamu Cair"),
      unit: String(p.unit || p.satuan || "BOTOL"),
      buy_price: Number(p.buy_price ?? payloadObj.buy_price ?? 0),
      sell_price: Number(p.sell_price || p.price || p.harga || 0),
      stock: stockVal,
      min_stock: minStockVal,
      status: String(p.status || payloadObj.status || (stockVal <= minStockVal ? "Stok menipis" : "Stok aman")),
      last_updated: String(p.last_updated || payloadObj.last_updated || todayIso)
    };
  });

  const rawSales = (Array.isArray(state.transactions)
    ? state.transactions
    : (Array.isArray(state.sales) ? state.sales : [])) as Record<string, unknown>[];

  const sales: Sale[] = rawSales.map((s) => {
    const payloadObj = (s.payload as Record<string, unknown>) || {};
    const invoiceNo = String(s.invoice_no || s.nomor || s.number || "");
    const explicitDate = String(s.tanggal || s.date || "").trim();
    let dateStr = explicitDate.length >= 10 ? explicitDate.slice(0, 10) : "";
    if (!dateStr) {
      const match = invoiceNo.match(/TRX-(\d{4})(\d{2})(\d{2})/);
      if (match) {
        dateStr = `${match[1]}-${match[2]}-${match[3]}`;
      }
    }
    const createdAt = String(s.created_at || payloadObj.created_at || "");
    const rawStatus = String(s.status || "Tercatat").trim();
    const lowerStatus = rawStatus.toLowerCase();
    const uiStatus =
      lowerStatus === "cancelled" || lowerStatus === "void" || lowerStatus === "batal" || lowerStatus === "dibatalkan"
        ? "Dibatalkan"
        : (lowerStatus === "valid" || lowerStatus === "tercatat" ? "Tercatat" : rawStatus);

    return {
      id: String(s.id || ""),
      urutan: Number(s.urutan || 0),
      invoice_no: invoiceNo,
      customer_name: String(s.customer_name || payloadObj.customer_name || s.catatan || "Pendapatan jamu"),
      total: Number(s.total || 0),
      payment_method: String(s.payment_method || payloadObj.payment_method || "Tunai"),
      notes: s.notes || s.catatan ? String(s.notes || s.catatan) : null,
      status: uiStatus,
      tanggal: dateStr,
      date: dateStr,
      created_at: createdAt || (dateStr ? `${dateStr}T12:00:00Z` : new Date().toISOString())
    };
  });

  sales.sort((a, b) => {
    const getTrxDate = (x: Sale) => {
      if (x.tanggal && /^\d{4}-\d{2}-\d{2}/.test(x.tanggal)) return x.tanggal.slice(0, 10);
      if (x.date && /^\d{4}-\d{2}-\d{2}/.test(x.date)) return x.date.slice(0, 10);
      const m = (x.invoice_no || "").match(/TRX-(\d{4})(\d{2})(\d{2})/);
      if (m) return `${m[1]}-${m[2]}-${m[3]}`;
      return (x.created_at || "").slice(0, 10);
    };

    const da = getTrxDate(a);
    const db = getTrxDate(b);
    const dateDiff = db.localeCompare(da);
    if (dateDiff !== 0) return dateDiff;
    const ca = a.created_at || "";
    const cb = b.created_at || "";
    if (ca && cb) {
      const cDiff = cb.localeCompare(ca);
      if (cDiff !== 0) return cDiff;
    }
    return (b.urutan || 0) - (a.urutan || 0);
  });

  return { products, sales, revision: currentRevision, canEdit: canEditState, rawState: state };
}

/**
 * Ambil data toko langsung dari server API (/api/store -> Supabase)
 * Tidak menggunakan mock/demo fallback agar data selalu konsisten dengan database.
 */
export async function fetchStore(): Promise<{
  products: Product[];
  sales: Sale[];
  revision: number;
  canEdit: boolean;
}> {
  const res = await fetch("/api/store", {
    headers: { ...getAuthHeaders() },
    credentials: "same-origin"
  });

  const payload = await res.json().catch(() => null);
  if (!res.ok || !payload) {
    isSupabaseConfigured = res.status !== 503;
    const message = payload?.error || `Gagal memuat data dari Supabase (HTTP ${res.status}).`;
    throw new Error(message);
  }

  isSupabaseConfigured = true;
  canEditState = Boolean(payload.canEdit);
  const parsed = parseStateResponse(payload.state, payload.revision);
  return { products: parsed.products, sales: parsed.sales, revision: parsed.revision, canEdit: canEditState };
}

/**
 * Kirim mutasi ke server API (/api/store -> Supabase) tanpa menyembunyikan error
 */
export async function sendStoreAction(action: string, payload: unknown): Promise<{
  products: Product[];
  sales: Sale[];
  revision: number;
  canEdit: boolean;
}> {
  const res = await fetch("/api/store", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...getAuthHeaders()
    },
    credentials: "same-origin",
    body: JSON.stringify({
      revision: currentRevision,
      action,
      payload
    })
  });

  const data = await res.json().catch(() => null);

  if (res.status === 409) {
    if (data?.currentRevision) {
      currentRevision = Number(data.currentRevision);
    }
    throw new Error(data?.error || "Data telah diperbarui oleh sesi lain. Memuat ulang data terbaru…");
  }

  if (res.status === 403) {
    throw new Error(data?.error || "Akses ditolak: hanya pemilik toko yang dapat mengubah data.");
  }

  if (!res.ok || !data) {
    throw new Error(data?.error || `Gagal menyimpan ke Supabase (HTTP ${res.status}).`);
  }

  canEditState = Boolean(data.canEdit);
  const parsed = parseStateResponse(data.state, data.revision);
  return { products: parsed.products, sales: parsed.sales, revision: parsed.revision, canEdit: canEditState };
}

/**
 * Login owner via /api/owner
 */
export async function authenticateOwnerApi(code: string): Promise<boolean> {
  const res = await fetch("/api/owner", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ code })
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || "Kode akses tidak valid. Silakan coba kembali.");
  }

  const data = await res.json();
  canEditState = Boolean(data.canEdit);
  if (data.token) {
    setOwnerToken(data.token);
  }
  return canEditState;
}

/**
 * Logout owner via /api/owner
 */
export async function logoutOwnerApi(): Promise<void> {
  try {
    await fetch("/api/owner", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getAuthHeaders()
      },
      credentials: "same-origin",
      body: JSON.stringify({ action: "logout" })
    });
  } finally {
    setOwnerToken(null);
    canEditState = false;
  }
}

export async function getProducts(): Promise<Product[]> {
  const store = await fetchStore();
  return store.products;
}

export async function saveProduct(product: Partial<Product> & { name: string }) {
  const payload = {
    id: product.id,
    nama: product.name.trim(),
    name: product.name.trim(),
    kode: product.sku || product.code || "JH",
    code: product.sku || product.code || "JH",
    sku: product.sku || product.code || "JH",
    satuan: product.unit || "BOTOL",
    unit: product.unit || "BOTOL",
    harga: Number(product.sell_price || 0),
    buy_price: Number(product.buy_price || 0),
    sell_price: Number(product.sell_price || 0),
    stock: Number(product.stock || 0),
    min_stock: Number(product.min_stock || 2)
  };

  const res = await sendStoreAction("product", payload);
  return res.products.find(p => p.id === product.id || p.sku === payload.sku) || (product as Product);
}

export async function deleteProduct(id: string) {
  await sendStoreAction("variants", { id, aktif: false, active: false });
}

export async function getSales(): Promise<Sale[]> {
  const store = await fetchStore();
  return store.sales;
}

export async function createSale(input: {
  id?: string;
  customer_name?: string;
  payment_method?: string;
  notes?: string;
  total?: number;
  date?: string;
  tanggal?: string;
  items?: { product_id: string; qty: number; unit_price: number }[];
}) {
  const total = input.total !== undefined
    ? Number(input.total)
    : (input.items || []).reduce((s, it) => s + it.qty * it.unit_price, 0);

  const dateStr = String(input.tanggal || input.date || getJakartaTodayIso()).slice(0, 10);
  const randomPart = Math.random().toString(16).substring(2, 8).toUpperCase();
  const datePart = dateStr.replace(/-/g, "");
  const invoiceNo = `TRX-${datePart}-${randomPart}`;
  const trxId = input.id || `trx-${Date.now()}-${randomPart}`;

  await sendStoreAction("income", {
    id: trxId,
    nomor: invoiceNo,
    invoice_no: invoiceNo,
    tanggal: dateStr,
    date: dateStr,
    total,
    customer_name: input.customer_name || input.notes || "Pendapatan jamu",
    payment_method: input.payment_method || "Tunai",
    notes: input.notes || input.customer_name || "Pendapatan transaksi jamu",
    items: input.items || []
  });

  return invoiceNo;
}

export async function updateSale(input: {
  id: string;
  tanggal: string;
  total: number;
  payment_method?: string;
  notes?: string;
  customer_name?: string;
  status?: string;
}) {
  return sendStoreAction("edit_sale", {
    id: input.id,
    tanggal: String(input.tanggal).slice(0, 10),
    total: Number(input.total),
    payment_method: input.payment_method || "Tunai",
    notes: input.notes || "",
    catatan: input.notes || "",
    customer_name: input.customer_name || input.notes || "Pendapatan jamu",
    status: input.status || "Tercatat"
  });
}

export async function deleteSale(id: string) {
  return sendStoreAction("delete_sale", { id });
}

export async function recordStocktake(
  items: Record<string, number>,
  date?: string,
  statuses?: Record<string, string>
) {
  return sendStoreAction("stocktake", {
    tanggal: date ? String(date).slice(0, 10) : getJakartaTodayIso(),
    items,
    statuses
  });
}

export async function getSaleItems(_saleId: string): Promise<SaleItem[]> {
  return [];
}

export async function fetchKulakanStore() {
  const res = await fetch("/api/kulakan", {
    headers: { ...getAuthHeaders() },
    credentials: "same-origin"
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    throw new Error(data?.error || `Gagal memuat data Kulakan (HTTP ${res.status}).`);
  }
  return data;
}

export async function createKulakanRecord(payload: { id?: string; tanggal: string; items: { kode_produk: string; jumlah: number; harga_satuan?: number }[] }) {
  const res = await fetch("/api/kulakan", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...getAuthHeaders()
    },
    credentials: "same-origin",
    body: JSON.stringify(payload)
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    throw new Error(data?.error || `Gagal menyimpan kulakan (HTTP ${res.status}).`);
  }
  return data;
}

export async function payKulakanRecord(id: string) {
  const res = await fetch("/api/kulakan/pay", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...getAuthHeaders()
    },
    credentials: "same-origin",
    body: JSON.stringify({ id, action: "pay" })
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) {
    throw new Error(data?.error || `Gagal melunasi kulakan (HTTP ${res.status}).`);
  }
  return data;
}

