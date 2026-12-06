// ============================================================================
// server/supabase-db.js - Safe Supabase REST & RPC Persistence Adapter
// ============================================================================

import { applyAction, getJakartaTodayIso, initialSchema1State } from './core.js';

let localMemoryState = JSON.parse(JSON.stringify(initialSchema1State));
let localRevision = 1;

function isTestMemoryMode(env = {}) {
  const flag = env.USE_MEMORY_STORE || (typeof process !== 'undefined' ? process.env?.USE_MEMORY_STORE : '');
  return String(flag).toLowerCase() === 'true';
}

/**
 * Dapatkan konfigurasi Supabase secara ketat dari server environment
 * Tidak pernah menyimpan service_role key secara hardcoded di source code
 */
export function getSupabaseConfig(env = {}) {
  const rawUrl = env.SUPABASE_URL || (typeof process !== 'undefined' ? process.env?.SUPABASE_URL : '') || '';
  const rawKey = env.SUPABASE_SERVICE_ROLE_KEY || (typeof process !== 'undefined' ? process.env?.SUPABASE_SERVICE_ROLE_KEY : '') || '';
  const url = String(rawUrl).trim().replace(/\/$/, '');
  const key = String(rawKey).trim();
  const configured = Boolean(url && key);
  return { url, key, configured };
}

function makeHeaders(key, extra = {}) {
  return {
    'Content-Type': 'application/json',
    'apikey': key,
    'Authorization': `Bearer ${key}`,
    ...extra
  };
}

function ensureConfigured(env = {}) {
  const cfg = getSupabaseConfig(env);
  if (!cfg.configured) {
    const err = new Error('Konfigurasi Supabase server (SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY) belum diatur.');
    err.status = 503;
    throw err;
  }
  return cfg;
}

async function fetchJsonOrThrow(url, options, contextLabel) {
  const res = await fetch(url, options);
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(`${contextLabel} (${res.status}): ${text}`);
    err.status = res.status >= 400 && res.status < 600 ? res.status : 500;
    throw err;
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Cek apakah error RPC berasal dari fungsi jamu_storage versi lama yang belum diupgrade
 */
function isLegacyRpcError(errText = '', status = 0) {
  return (
    status === 404 ||
    errText.includes('DELETE requires a WHERE clause') ||
    errText.includes('Operasi RPC tidak dikenal') ||
    errText.includes('could not find the function') ||
    errText.includes('PGRST202')
  );
}

/**
 * Panggil REST RPC jamu_storage pada Supabase secara ketat (tanpa menyembunyikan error)
 */
export async function callJamuStorage(operation, args = [], env = {}) {
  if (isTestMemoryMode(env)) {
    return handleLocalMemoryOperation(operation, args);
  }

  const { url, key } = ensureConfigured(env);
  const endpoint = `${url}/rest/v1/rpc/jamu_storage`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: makeHeaders(key),
    body: JSON.stringify({ operation, args })
  });

  if (res.ok) {
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  const errText = await res.text();
  const err = new Error(`Supabase RPC Error (${res.status}): ${errText}`);
  err.status = res.status;
  err.rawBody = errText;
  throw err;
}

/**
 * Membaca state toko lengkap secara langsung dari tabel relasional Supabase (5 GET paralel)
 * Memastikan kolom tanggal, created_at, urutan, status, dan payload terbaca utuh.
 */
export async function readStoreFromSupabase(env = {}) {
  if (isTestMemoryMode(env)) {
    return handleLocalMemoryOperation('read', []);
  }

  const { url, key } = ensureConfigured(env);
  const headers = makeHeaders(key);

  const [metaRows, productRows, saleRows, stockRows, mutationRows] = await Promise.all([
    fetchJsonOrThrow(`${url}/rest/v1/jamu_meta?id=eq.1&select=*`, { headers }, 'Gagal membaca jamu_meta'),
    fetchJsonOrThrow(`${url}/rest/v1/produk?aktif=eq.true&select=*&order=urutan.asc,kode.asc`, { headers }, 'Gagal membaca produk'),
    fetchJsonOrThrow(`${url}/rest/v1/transaksi_penjualan?select=*&order=tanggal.desc,created_at.desc,urutan.desc`, { headers }, 'Gagal membaca transaksi_penjualan'),
    fetchJsonOrThrow(`${url}/rest/v1/stok_harian?select=*&order=tanggal.desc,urutan.asc`, { headers }, 'Gagal membaca stok_harian'),
    fetchJsonOrThrow(`${url}/rest/v1/mutasi_stok?select=*&order=tanggal.desc,urutan.asc`, { headers }, 'Gagal membaca mutasi_stok')
  ]);

  const meta = Array.isArray(metaRows) ? metaRows[0] : null;
  if (!meta) {
    return null;
  }

  const products = (Array.isArray(productRows) ? productRows : []).map(p => ({
    id: p.id,
    urutan: p.urutan || 0,
    code: p.kode,
    kode: p.kode,
    sku: p.kode,
    name: p.nama,
    nama: p.nama,
    unit: p.satuan || 'BOTOL',
    satuan: p.satuan || 'BOTOL',
    price: Number(p.harga || 0),
    harga: Number(p.harga || 0),
    sell_price: Number(p.harga || 0),
    buy_price: Number(p.payload?.buy_price || 0),
    stock: Number(p.payload?.stock ?? 0),
    min_stock: Number(p.payload?.min_stock ?? 2),
    status: p.payload?.status || (Number(p.payload?.stock ?? 0) <= Number(p.payload?.min_stock ?? 2) ? 'Stok menipis' : 'Stok aman'),
    last_updated: p.payload?.last_updated || undefined,
    active: Boolean(p.aktif),
    aktif: Boolean(p.aktif),
    payload: p.payload || {}
  }));

  const sales = (Array.isArray(saleRows) ? saleRows : []).map(t => ({
    id: t.id,
    urutan: Number(t.urutan || 0),
    invoice_no: t.nomor,
    nomor: t.nomor,
    number: t.nomor,
    date: String(t.tanggal || '').slice(0, 10),
    tanggal: String(t.tanggal || '').slice(0, 10),
    created_at: t.created_at,
    status: t.status,
    total: Number(t.total || 0),
    note: t.catatan || '',
    notes: t.catatan || '',
    catatan: t.catatan || '',
    customer_name: t.payload?.customer_name || t.catatan || 'Pendapatan jamu',
    payment_method: t.payload?.payment_method || 'Tunai',
    items: t.payload?.items || [],
    payload: t.payload || {}
  }));

  const dailyStocks = (Array.isArray(stockRows) ? stockRows : []).map(s => ({
    id: s.id,
    urutan: Number(s.urutan || 0),
    produk_id: s.produk_id,
    productId: s.produk_id,
    tanggal: String(s.tanggal || '').slice(0, 10),
    date: String(s.tanggal || '').slice(0, 10),
    jumlah: Number(s.jumlah || 0),
    qty: Number(s.jumlah || 0),
    status: s.payload?.status || (s.status === 'low' ? 'Stok menipis' : 'Stok aman'),
    raw_status: s.status,
    payload: s.payload || {}
  }));

  const mutations = Array.isArray(mutationRows) ? mutationRows : [];

  return {
    revision: Number(meta.revision) || 1,
    owner_user_id: meta.owner_user_id || 'owner-code',
    data: JSON.stringify({
      schemaVersion: 1,
      products,
      sales,
      transactions: sales,
      dailyStocks,
      stok_harian: dailyStocks,
      moves: mutations,
      stockMutations: mutations,
      mutasi_stok: mutations,
      settings: meta.settings || { name: 'Jamu Herbal', zone: 'Asia/Jakarta' },
      extra: meta.extra || {}
    })
  };
}

/**
 * Atomic revision check-and-bump via PostgREST WHERE id=1 AND revision=expectedRev
 */
async function bumpRevisionAtomically(url, headers, expectedRev, extraMeta = {}) {
  const updatedRows = await fetchJsonOrThrow(
    `${url}/rest/v1/jamu_meta?id=eq.1&revision=eq.${expectedRev}`,
    {
      method: 'PATCH',
      headers: { ...headers, 'Prefer': 'return=representation' },
      body: JSON.stringify({
        revision: expectedRev + 1,
        ...extraMeta
      })
    },
    'Gagal memperbarui revisi jamu_meta'
  );

  if (!Array.isArray(updatedRows) || updatedRows.length === 0) {
    return { ok: false, revision: expectedRev };
  }

  return { ok: true, revision: Number(updatedRows[0].revision) || expectedRev + 1 };
}

function toDbSaleStatus(status) {
  const normalized = String(status || '').trim().toLowerCase();
  if (normalized === 'batal' || normalized === 'dibatalkan' || normalized === 'cancelled' || normalized === 'void') {
    return 'cancelled';
  }
  return 'valid';
}

function toDbStockStatus(status, qty, minStock = 2) {
  const normalized = String(status || '').trim().toLowerCase();
  if (normalized === 'low' || normalized === 'stok menipis' || normalized === 'stok tipis') {
    return 'low';
  }
  if (normalized === 'safe' || normalized === 'stok aman') {
    return 'safe';
  }
  return qty <= minStock ? 'low' : 'safe';
}

function toUiStockStatus(status, qty, minStock = 2) {
  const normalized = String(status || '').trim().toLowerCase();
  if (normalized === 'low' || normalized === 'stok menipis' || normalized === 'stok tipis') {
    return 'Stok menipis';
  }
  if (normalized === 'safe' || normalized === 'stok aman') {
    return 'Stok aman';
  }
  return qty <= minStock ? 'Stok menipis' : 'Stok aman';
}

/**
 * Menyimpan mutasi toko secara inkremental, atomik, dan aman (tanpa DELETE tanpa WHERE
 * dan maksimal 2-4 subrequest agar 100% aman di Cloudflare Pages Workers).
 */
export async function persistStoreMutation({ action, payload, currentState, nextState, expectedRev, env = {} }) {
  if (isTestMemoryMode(env)) {
    return handleLocalMemoryOperation('update', [JSON.stringify(nextState), 'owner-code', expectedRev]);
  }

  const { url, key } = ensureConfigured(env);
  const headers = makeHeaders(key);

  // 1. Coba RPC atomik baru bila migrasi 003 sudah aktif di database
  if (action === 'income') {
    const latestTrx = (nextState.transactions || nextState.sales || []).find(t => t.id === payload?.id) ||
      (nextState.transactions || nextState.sales || [])[0];
    if (latestTrx) {
      try {
        const rpcRes = await callJamuStorage('upsert_sale', [latestTrx, expectedRev], env);
        if (rpcRes && typeof rpcRes.changes === 'number') {
          return rpcRes;
        }
      } catch (err) {
        if (!isLegacyRpcError(err.rawBody || err.message, err.status)) {
          throw err;
        }
      }

      // Fallback REST aman (2 subrequest: bump revision + single UPSERT)
      const revRes = await bumpRevisionAtomically(url, headers, expectedRev);
      if (!revRes.ok) return { changes: 0 };

      const row = {
        id: latestTrx.id,
        nomor: latestTrx.nomor || latestTrx.invoice_no,
        tanggal: String(latestTrx.tanggal || latestTrx.date || getJakartaTodayIso()).slice(0, 10),
        status: toDbSaleStatus(latestTrx.status),
        total: Math.max(0, Math.round(Number(latestTrx.total) || 0)),
        catatan: String(latestTrx.catatan || latestTrx.notes || latestTrx.customer_name || '').trim(),
        payload: {
          ...(latestTrx.payload || {}),
          customer_name: latestTrx.customer_name || latestTrx.catatan || 'Pendapatan jamu',
          payment_method: latestTrx.payment_method || 'Tunai',
          items: latestTrx.items || []
        }
      };

      await fetchJsonOrThrow(
        `${url}/rest/v1/transaksi_penjualan?on_conflict=id`,
        {
          method: 'POST',
          headers: { ...headers, 'Prefer': 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify(row)
        },
        'Gagal menyimpan transaksi ke Supabase'
      );

      return { changes: 1, revision: revRes.revision };
    }
  }

  if (action === 'edit_sale' || action === 'cancel') {
    const targetId = String(payload.id || payload.nomor || payload.invoice_no || '').trim();
    const updatedTrx = (nextState.transactions || nextState.sales || []).find(
      t => t.id === targetId || t.nomor === targetId || t.invoice_no === targetId
    );
    if (!updatedTrx) {
      const notFoundErr = new Error('Transaksi yang akan diubah tidak ditemukan.');
      notFoundErr.status = 404;
      throw notFoundErr;
    }

    try {
      const rpcRes = await callJamuStorage('update_sale', [{
        id: updatedTrx.id,
        tanggal: updatedTrx.tanggal || updatedTrx.date,
        total: updatedTrx.total,
        status: updatedTrx.status,
        catatan: updatedTrx.catatan || updatedTrx.notes || '',
        customer_name: updatedTrx.customer_name,
        payment_method: updatedTrx.payment_method,
        cancellation_reason: updatedTrx.payload?.cancellation_reason
      }, expectedRev], env);
      if (rpcRes && typeof rpcRes.changes === 'number') {
        return rpcRes;
      }
    } catch (err) {
      if (!isLegacyRpcError(err.rawBody || err.message, err.status)) {
        throw err;
      }
    }

    // Fallback REST aman (2 subrequest: bump revision + PATCH WHERE id=eq...)
    const revRes = await bumpRevisionAtomically(url, headers, expectedRev);
    if (!revRes.ok) return { changes: 0 };

    const patchedRows = await fetchJsonOrThrow(
      `${url}/rest/v1/transaksi_penjualan?id=eq.${encodeURIComponent(updatedTrx.id)}`,
      {
        method: 'PATCH',
        headers: { ...headers, 'Prefer': 'return=representation' },
        body: JSON.stringify({
          tanggal: String(updatedTrx.tanggal || updatedTrx.date).slice(0, 10),
          total: Math.max(0, Math.round(Number(updatedTrx.total) || 0)),
          status: toDbSaleStatus(updatedTrx.status),
          catatan: String(updatedTrx.catatan || updatedTrx.notes || '').trim(),
          payload: updatedTrx.payload || {}
        })
      },
      'Gagal memperbarui transaksi di Supabase'
    );

    if (!Array.isArray(patchedRows) || patchedRows.length === 0) {
      const err = new Error(`Transaksi ${updatedTrx.id} tidak ditemukan di Supabase.`);
      err.status = 404;
      throw err;
    }

    return { changes: 1, revision: revRes.revision };
  }

  if (action === 'delete_sale') {
    const targetId = String(payload.id || '').trim();
    if (!targetId) {
      const err = new Error('ID transaksi wajib diisi untuk penghapusan.');
      err.status = 400;
      throw err;
    }

    try {
      const rpcRes = await callJamuStorage('delete_sale', [targetId, expectedRev], env);
      if (rpcRes && typeof rpcRes.changes === 'number') {
        return rpcRes;
      }
    } catch (err) {
      if (!isLegacyRpcError(err.rawBody || err.message, err.status)) {
        throw err;
      }
    }

    // Fallback REST aman (2 subrequest: bump revision + DELETE WHERE id=eq...)
    const revRes = await bumpRevisionAtomically(url, headers, expectedRev);
    if (!revRes.ok) return { changes: 0 };

    const deletedRows = await fetchJsonOrThrow(
      `${url}/rest/v1/transaksi_penjualan?id=eq.${encodeURIComponent(targetId)}`,
      {
        method: 'DELETE',
        headers: { ...headers, 'Prefer': 'return=representation' }
      },
      'Gagal menghapus transaksi di Supabase'
    );

    if (!Array.isArray(deletedRows) || deletedRows.length === 0) {
      const err = new Error(`Transaksi ${targetId} tidak ditemukan di Supabase.`);
      err.status = 404;
      throw err;
    }

    return { changes: 1, revision: revRes.revision };
  }

  if (action === 'stocktake') {
    const dateVal = String(payload.tanggal || payload.date || getJakartaTodayIso()).slice(0, 10);
    const items = payload.items || payload.stocks || {};
    const statuses = payload.statuses || {};
    const changedProductIds = new Set();
    const stockPayloadRows = [];
    const productUpsertRows = [];

    for (const [rawPid, amount] of Object.entries(items)) {
      const prod = (nextState.products || []).find(
        x => x.id === rawPid || x.kode === rawPid || x.code === rawPid || x.sku === rawPid
      );
      const prodId = prod ? prod.id : rawPid;
      if (changedProductIds.has(prodId)) continue;
      changedProductIds.add(prodId);

      const qty = Math.max(0, Math.round(Number(amount) || 0));
      const minStock = Number(prod?.min_stock ?? 2);
      const explicitStatus = statuses[rawPid] || (prod && statuses[prod.id]) || prod?.status;
      const dbStatus = toDbStockStatus(explicitStatus, qty, minStock);
      const uiStatus = toUiStockStatus(explicitStatus, qty, minStock);

      const stockRow = (nextState.dailyStocks || []).find(
        s => (s.produk_id === prodId || s.productId === prodId) && String(s.tanggal || s.date).slice(0, 10) === dateVal
      );

      stockPayloadRows.push({
        id: stockRow?.id || `stock-${Date.now()}-${prodId}`,
        urutan: Number(stockRow?.urutan) || 1,
        produk_id: prodId,
        tanggal: dateVal,
        jumlah: qty,
        status: dbStatus,
        payload: { stock: qty, status: uiStatus }
      });

      if (prod) {
        productUpsertRows.push({
          id: prod.id,
          urutan: Number(prod.urutan) || 0,
          kode: prod.kode || prod.code || prod.sku || 'JH',
          nama: prod.nama || prod.name || 'Produk',
          satuan: prod.satuan || prod.unit || 'BOTOL',
          harga: Math.max(0, Math.round(Number(prod.harga ?? prod.price ?? prod.sell_price ?? 0))),
          aktif: prod.aktif !== undefined ? Boolean(prod.aktif) : true,
          payload: {
            ...(prod.payload || {}),
            stock: qty,
            status: uiStatus,
            last_updated: dateVal,
            buy_price: Number(prod.buy_price ?? prod.payload?.buy_price ?? 0),
            min_stock: minStock
          }
        });
      }
    }

    try {
      const rpcRes = await callJamuStorage('upsert_stock', [{ dailyStocks: stockPayloadRows }, expectedRev], env);
      if (rpcRes && typeof rpcRes.changes === 'number') {
        return rpcRes;
      }
    } catch (err) {
      if (!isLegacyRpcError(err.rawBody || err.message, err.status)) {
        throw err;
      }
    }

    // Fallback REST bulk upsert (maksimal 3 subrequest total!)
    const revRes = await bumpRevisionAtomically(url, headers, expectedRev);
    if (!revRes.ok) return { changes: 0 };

    if (stockPayloadRows.length > 0) {
      await fetchJsonOrThrow(
        `${url}/rest/v1/stok_harian?on_conflict=produk_id,tanggal`,
        {
          method: 'POST',
          headers: { ...headers, 'Prefer': 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify(stockPayloadRows)
        },
        'Gagal menyimpan stok harian ke Supabase'
      );
    }

    if (productUpsertRows.length > 0) {
      await fetchJsonOrThrow(
        `${url}/rest/v1/produk?on_conflict=id`,
        {
          method: 'POST',
          headers: { ...headers, 'Prefer': 'resolution=merge-duplicates,return=representation' },
          body: JSON.stringify(productUpsertRows)
        },
        'Gagal memperbarui stok produk di Supabase'
      );
    }

    return { changes: 1, revision: revRes.revision };
  }

  if (action === 'product' || action === 'variants') {
    const targetProd = (nextState.products || []).find(
      p => p.id === payload.id || (payload.kode && p.kode === payload.kode)
    );
    if (!targetProd) {
      const err = new Error('Produk yang disimpan tidak ditemukan.');
      err.status = 400;
      throw err;
    }

    try {
      const rpcRes = await callJamuStorage('upsert_product', [targetProd, expectedRev], env);
      if (rpcRes && typeof rpcRes.changes === 'number') {
        return rpcRes;
      }
    } catch (err) {
      if (!isLegacyRpcError(err.rawBody || err.message, err.status)) {
        throw err;
      }
    }

    const revRes = await bumpRevisionAtomically(url, headers, expectedRev);
    if (!revRes.ok) return { changes: 0 };

    await fetchJsonOrThrow(
      `${url}/rest/v1/produk?on_conflict=id`,
      {
        method: 'POST',
        headers: { ...headers, 'Prefer': 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify({
          id: targetProd.id,
          urutan: Number(targetProd.urutan) || 0,
          kode: targetProd.kode || targetProd.code || targetProd.sku || 'JH',
          nama: targetProd.nama || targetProd.name || 'Produk',
          satuan: targetProd.satuan || targetProd.unit || 'BOTOL',
          harga: Math.max(0, Math.round(Number(targetProd.harga ?? targetProd.price ?? targetProd.sell_price ?? 0))),
          aktif: targetProd.aktif !== undefined ? Boolean(targetProd.aktif) : true,
          payload: targetProd.payload || {}
        })
      },
      'Gagal menyimpan produk ke Supabase'
    );

    return { changes: 1, revision: revRes.revision };
  }

  if (action === 'settings') {
    const revRes = await bumpRevisionAtomically(url, headers, expectedRev, {
      settings: nextState.settings || currentState.settings || {}
    });
    if (!revRes.ok) return { changes: 0 };
    return { changes: 1, revision: revRes.revision };
  }

  // Restore / Migrate / Archive: Bulk UPSERT (<= 4 subrequest, tidak pernah DELETE tanpa WHERE)
  const revRes = await bumpRevisionAtomically(url, headers, expectedRev, {
    settings: nextState.settings || currentState.settings || {},
    extra: nextState.extra || currentState.extra || {}
  });
  if (!revRes.ok) return { changes: 0 };

  const productRows = (nextState.products || []).map(p => ({
    id: p.id,
    urutan: Number(p.urutan) || 0,
    kode: p.kode || p.code || p.sku || 'JH',
    nama: p.nama || p.name || 'Produk',
    satuan: p.satuan || p.unit || 'BOTOL',
    harga: Math.max(0, Math.round(Number(p.harga ?? p.price ?? p.sell_price ?? 0))),
    aktif: p.aktif !== undefined ? Boolean(p.aktif) : true,
    payload: p.payload || { stock: Number(p.stock || 0), min_stock: Number(p.min_stock || 2), buy_price: Number(p.buy_price || 0) }
  }));

  if (productRows.length > 0) {
    await fetchJsonOrThrow(
      `${url}/rest/v1/produk?on_conflict=id`,
      {
        method: 'POST',
        headers: { ...headers, 'Prefer': 'resolution=merge-duplicates' },
        body: JSON.stringify(productRows)
      },
      'Gagal menyinkronkan produk'
    );
  }

  const saleRows = (nextState.sales || nextState.transactions || []).map(t => ({
    id: t.id,
    nomor: t.nomor || t.invoice_no || t.number,
    tanggal: String(t.tanggal || t.date || getJakartaTodayIso()).slice(0, 10),
    status: toDbSaleStatus(t.status),
    total: Math.max(0, Math.round(Number(t.total) || 0)),
    catatan: String(t.catatan || t.notes || t.note || '').trim(),
    payload: t.payload || {}
  }));

  if (saleRows.length > 0) {
    await fetchJsonOrThrow(
      `${url}/rest/v1/transaksi_penjualan?on_conflict=id`,
      {
        method: 'POST',
        headers: { ...headers, 'Prefer': 'resolution=merge-duplicates' },
        body: JSON.stringify(saleRows)
      },
      'Gagal menyinkronkan transaksi'
    );
  }

  return { changes: 1, revision: revRes.revision };
}

/**
 * In-memory handler khusus untuk unit test (USE_MEMORY_STORE=true)
 */
function handleLocalMemoryOperation(operation, args) {
  if (operation === 'read') {
    return {
      revision: localRevision,
      owner_user_id: 'local-owner',
      data: JSON.stringify(localMemoryState)
    };
  }

  if (operation === 'update') {
    const nextStateStr = args[0];
    const expectedRev = Number(args[2]);

    if (expectedRev !== localRevision) {
      return { changes: 0 };
    }

    localMemoryState = JSON.parse(nextStateStr);
    localRevision += 1;
    return { changes: 1, revision: localRevision };
  }

  if (operation === 'insert') {
    const stateStr = args[0];
    localMemoryState = JSON.parse(stateStr);
    localRevision = 1;
    return { changes: 1 };
  }

  if (operation === 'attempt') {
    return { attempts: 1 };
  }

  if (operation === 'cleanup') {
    return { changes: 1 };
  }

  throw new Error(`Operasi RPC tidak didukung: ${operation}`);
}

export function applyMemoryActionForTest(action, payload) {
  localMemoryState = applyAction(localMemoryState, action, payload);
  localRevision += 1;
  return { state: localMemoryState, revision: localRevision };
}

export function resetLocalMemory() {
  localMemoryState = JSON.parse(JSON.stringify(initialSchema1State));
  localRevision = 1;
}
