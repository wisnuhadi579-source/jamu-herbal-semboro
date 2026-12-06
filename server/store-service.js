// ============================================================================
// server/store-service.js - Koordinasi Penyimpanan & Operasi Toko
// ============================================================================

import { applyAction, getJakartaTodayIso, initialSchema1State } from './core.js';
import { callJamuStorage, persistStoreMutation, readStoreFromSupabase } from './supabase-db.js';

function normalizeSaleStatus(status) {
  const s = String(status || '').trim().toLowerCase();
  if (s === 'cancelled' || s === 'void' || s === 'batal' || s === 'dibatalkan') {
    return 'Dibatalkan';
  }
  if (s === 'valid' || s === 'tercatat' || !s) {
    return 'Tercatat';
  }
  return status;
}

function normalizeStockStatus(s, qty, minStock = 2) {
  const payloadStatus = s.payload?.status;
  if (payloadStatus && typeof payloadStatus === 'string') {
    return payloadStatus;
  }
  const raw = String(s.status || '').trim().toLowerCase();
  if (raw === 'safe' || raw === 'stok aman') return 'Stok aman';
  if (raw === 'low' || raw === 'stok menipis' || raw === 'stok tipis') return 'Stok menipis';
  return qty <= minStock ? 'Stok menipis' : 'Stok aman';
}

/**
 * Normalisasi state agar kompatibel dengan schema 1 dan antarmuka pengguna
 */
function normalizeState(state) {
  const products = state.products || [];
  const sales = state.sales || state.transactions || [];
  const stockEntries = state.stockEntries || state.dailyStocks || state.stok_harian || [];
  const moves = state.moves || state.stockMutations || state.mutasi_stok || [];
  const todayIso = getJakartaTodayIso();

  // Hitung stok terkini per produk dari stockEntries historis (jika produk belum punya stok terbaru)
  const stockMap = {};
  const statusMap = {};
  const dateMap = {};
  [...stockEntries]
    .sort((a, b) => {
      const dateA = String(a.date || a.tanggal || '').slice(0, 10);
      const dateB = String(b.date || b.tanggal || '').slice(0, 10);
      if (dateA !== dateB) return dateA.localeCompare(dateB);
      return (Number(a.urutan) || 0) - (Number(b.urutan) || 0);
    })
    .forEach(s => {
      const pId = s.productId || s.produk_id;
      if (pId) {
        const qtyVal = Number(s.qty !== undefined ? s.qty : (s.jumlah !== undefined ? s.jumlah : s.stock)) || 0;
        stockMap[pId] = qtyVal;
        statusMap[pId] = normalizeStockStatus(s, qtyVal);
        dateMap[pId] = String(s.date || s.tanggal || '').slice(0, 10);
      }
    });

  const normalizedProducts = products.map(p => {
    const hasExplicitStock = p.stock !== undefined && p.stock !== null;
    const fromPayload = p.payload?.stock;
    let currentStock = hasExplicitStock
      ? Number(p.stock)
      : (fromPayload !== undefined && fromPayload !== null ? Number(fromPayload) : stockMap[p.id]);
    if (currentStock === undefined && stockMap[p.kode] !== undefined) {
      currentStock = stockMap[p.kode];
    }
    if (currentStock === undefined && stockMap[p.code] !== undefined) {
      currentStock = stockMap[p.code];
    }
    if (currentStock === undefined) {
      currentStock = 0;
    }

    const minStock = Number(p.min_stock ?? p.payload?.min_stock ?? 2);
    const resolvedStatus =
      p.status ||
      p.payload?.status ||
      statusMap[p.id] ||
      (currentStock <= minStock ? 'Stok menipis' : 'Stok aman');

    return {
      id: p.id,
      urutan: p.urutan || 0,
      code: p.code || p.kode || p.sku || 'JH',
      kode: p.kode || p.code || p.sku || 'JH',
      sku: p.code || p.kode || p.sku || 'JH',
      name: p.name || p.nama || 'Produk',
      nama: p.nama || p.name || 'Produk',
      unit: p.unit || p.satuan || 'BOTOL',
      satuan: p.satuan || p.unit || 'BOTOL',
      price: Number(p.price || p.harga || p.sell_price || 0),
      harga: Number(p.harga || p.price || p.sell_price || 0),
      sell_price: Number(p.sell_price || p.price || p.harga || 0),
      buy_price: Number(p.buy_price ?? p.payload?.buy_price ?? 0),
      stock: currentStock,
      min_stock: minStock,
      status: resolvedStatus,
      active: p.active !== undefined ? p.active : (p.aktif !== undefined ? p.aktif : true),
      aktif: p.aktif !== undefined ? p.aktif : (p.active !== undefined ? p.active : true),
      last_updated: dateMap[p.id] || p.last_updated || p.payload?.last_updated || todayIso,
      payload: p.payload || {}
    };
  });

  const normalizedSales = sales.map(s => {
    const rawDate = String(s.tanggal || s.date || '').trim();
    let dateStr = rawDate.length >= 10 ? rawDate.slice(0, 10) : '';
    const num = s.number || s.nomor || s.invoice_no || '';
    if (!dateStr) {
      const match = num.match(/TRX-(\d{4})(\d{2})(\d{2})/);
      if (match) {
        dateStr = `${match[1]}-${match[2]}-${match[3]}`;
      }
    }
    const createdAtStr = s.created_at || (s.payload && s.payload.created_at) || undefined;
    const notesStr = s.notes ?? s.note ?? s.catatan ?? '';

    return {
      id: s.id,
      urutan: s.urutan ? Number(s.urutan) : 0,
      invoice_no: num || 'TRX',
      nomor: num || 'TRX',
      number: num || 'TRX',
      total: Number(s.total) || 0,
      date: dateStr,
      tanggal: dateStr,
      created_at: createdAtStr,
      status: normalizeSaleStatus(s.status),
      notes: notesStr,
      catatan: notesStr,
      customer_name: s.customer_name || s.payload?.customer_name || notesStr || 'Pendapatan jamu',
      payment_method: s.payment_method || s.payload?.payment_method || 'Tunai',
      items: s.items || s.payload?.items || [],
      payload: s.payload || {}
    };
  });

  normalizedSales.sort((a, b) => {
    const da = a.tanggal || a.date || '';
    const db = b.tanggal || b.date || '';
    const dateDiff = db.localeCompare(da);
    if (dateDiff !== 0) return dateDiff;
    const ca = a.created_at || '';
    const cb = b.created_at || '';
    if (ca && cb) {
      const cDiff = cb.localeCompare(ca);
      if (cDiff !== 0) return cDiff;
    }
    return (b.urutan || 0) - (a.urutan || 0);
  });

  const normalizedStocks = stockEntries.map(s => {
    const qtyVal = Number(s.qty !== undefined ? s.qty : s.jumlah) || 0;
    return {
      id: s.id,
      urutan: s.urutan || 0,
      productId: s.productId || s.produk_id,
      produk_id: s.produk_id || s.productId,
      date: String(s.date || s.tanggal || '').slice(0, 10),
      tanggal: String(s.tanggal || s.date || '').slice(0, 10),
      qty: qtyVal,
      jumlah: qtyVal,
      status: normalizeStockStatus(s, qtyVal),
      payload: s.payload || {}
    };
  });

  return {
    schemaVersion: 1,
    schema: 1,
    products: normalizedProducts,
    sales: normalizedSales,
    transactions: normalizedSales,
    stockEntries: normalizedStocks,
    dailyStocks: normalizedStocks,
    stok_harian: normalizedStocks,
    moves,
    stockMutations: moves,
    mutasi_stok: moves,
    settings: state.settings || { name: 'Jamu Herbal', zone: 'Asia/Jakarta' },
    extra: state.extra || {}
  };
}

/**
 * Dapatkan state toko saat ini dari Supabase
 */
export async function getStore(canEdit = false, env = {}) {
  const result = await readStoreFromSupabase(env);

  if (!result || !result.data) {
    // Hanya inisialisasi metadata awal jika jamu_meta belum ada sama sekali
    try {
      await callJamuStorage('insert', [JSON.stringify(initialSchema1State), 'owner-code'], env);
    } catch {
      // Abaikan jika RPC belum terpasang pada DB kosong
    }
    return {
      state: normalizeState(initialSchema1State),
      revision: 1,
      canEdit
    };
  }

  let state;
  try {
    state = typeof result.data === 'string' ? JSON.parse(result.data) : result.data;
  } catch (err) {
    const parseErr = new Error('Data state dari Supabase tidak valid.');
    parseErr.status = 500;
    throw parseErr;
  }

  const normalized = normalizeState(state);

  return {
    state: normalized,
    revision: Number(result.revision) || 1,
    canEdit
  };
}

/**
 * Update state toko berdasarkan aksi yang valid secara inkremental & atomik
 * Menolak pembaruan dari viewer (canEdit = false -> 403 Forbidden)
 * Mendeteksi konflik revisi (revision !== expected -> 409 Conflict)
 */
export async function updateStore({ revision, action, payload, state: directState }, canEdit = false, env = {}) {
  if (!canEdit) {
    const err = new Error('Akses ditolak: hanya pemilik toko yang dapat mengubah data.');
    err.status = 403;
    throw err;
  }

  if (revision === undefined || revision === null) {
    const err = new Error('Parameter revision diperlukan untuk mencegah konflik.');
    err.status = 400;
    throw err;
  }

  const expectedRev = Number(revision);

  // Ambil state terkini dari database
  const current = await getStore(canEdit, env);

  if (current.revision !== expectedRev) {
    const conflictErr = new Error(`Konflik revisi: data di server (rev ${current.revision}) telah diperbarui oleh sesi lain.`);
    conflictErr.status = 409;
    conflictErr.currentRevision = current.revision;
    throw conflictErr;
  }

  // Terapkan aksi ke state terkini
  let nextState;
  const resolvedAction = action || 'restore';
  if (action) {
    nextState = applyAction(current.state, action, payload);
  } else if (directState && typeof directState === 'object') {
    nextState = directState;
  } else {
    const err = new Error('Aksi atau state baru harus disertakan.');
    err.status = 400;
    throw err;
  }

  // Simpan perubahan secara inkremental ke Supabase (tanpa DELETE tanpa WHERE)
  const persistRes = await persistStoreMutation({
    action: resolvedAction,
    payload,
    currentState: current.state,
    nextState,
    expectedRev,
    env
  });

  if (!persistRes || persistRes.changes !== 1) {
    const conflictErr = new Error('Penyimpanan gagal karena terjadi konflik perubahan bersamaan.');
    conflictErr.status = 409;
    throw conflictErr;
  }

  return {
    state: normalizeState(nextState),
    revision: Number(persistRes.revision) || expectedRev + 1,
    canEdit: true
  };
}
