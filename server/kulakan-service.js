// ============================================================================
// server/kulakan-service.js - Independent Procurement & Bill Tracking Service
// ============================================================================

import { callKulakanStorageMemo, MASTER_KULAKAN_PRICES } from './kulakan-db.js';

function sanitizePublicKulakanRecord(record = {}) {
  const rawItems = Array.isArray(record.items) ? record.items : [];
  return {
    id: String(record.id || ''),
    tanggal: String(record.tanggal || '').slice(0, 10),
    total_jumlah: Number(record.total_jumlah || 0),
    total_harga: Number(record.total_harga || 0),
    status: String(record.status || 'unpaid'),
    created_at: record.created_at || null,
    paid_at: record.paid_at || null,
    items: rawItems.map(it => {
      const code = String(it.kode_produk || it.code || '').trim().toUpperCase();
      const jumlah = Number(it.jumlah || 0);
      const master = MASTER_KULAKAN_PRICES.find(m => m.code === code);
      const hargaSatuan = master ? master.price : Number(it.harga_satuan || 0);
      return {
        kode_produk: code,
        jumlah,
        harga_satuan: hargaSatuan,
        subtotal: jumlah * hargaSatuan
      };
    })
  };
}

/**
 * Ambil seluruh data kulakan (Read-only untuk user umum, Read & Write untuk pemilik)
 */
export async function getKulakanStore(canEdit = false, env = {}) {
  const result = await callKulakanStorageMemo('read', {}, env);
  const rawList = Array.isArray(result?.kulakan) ? result.kulakan : [];
  return {
    success: true,
    kulakan: rawList.map(sanitizePublicKulakanRecord),
    masterPrices: MASTER_KULAKAN_PRICES.map(m => ({
      code: m.code,
      name: m.code,
      price: m.price
    })),
    canEdit: Boolean(canEdit)
  };
}

/**
 * Buat transaksi kulakan baru (Wajib Mode Pemilik)
 */
export async function createKulakan(payload = {}, canEdit = false, env = {}) {
  if (!canEdit) {
    const err = new Error('Akses ditolak: hanya pemilik toko yang dapat mencatat kulakan.');
    err.status = 403;
    throw err;
  }

  const id = payload.id ? String(payload.id).trim() : '';
  const tanggal = String(payload.tanggal || "").trim();
  const items = Array.isArray(payload.items) ? payload.items : [];

  const res = await callKulakanStorageMemo('create', {
    id,
    tanggal,
    items
  }, env);

  return res;
}

/**
 * Lunasi pembayaran kulakan (Wajib Mode Pemilik)
 */
export async function payKulakan(payload = {}, canEdit = false, env = {}) {
  if (!canEdit) {
    const err = new Error('Akses ditolak: hanya pemilik toko yang dapat mencatat pembayaran.');
    err.status = 403;
    throw err;
  }

  const id = String(payload.id || "").trim();
  if (!id) {
    const err = new Error('ID kulakan wajib diisi.');
    err.status = 400;
    throw err;
  }

  const res = await callKulakanStorageMemo('pay', { id }, env);
  return res;
}
