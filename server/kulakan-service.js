// ============================================================================
// server/kulakan-service.js - Independent Procurement & Bill Tracking Service
// ============================================================================

import { callKulakanStorageMemo, MASTER_KULAKAN_PRICES } from './kulakan-db.js';

/**
 * Ambil seluruh data kulakan (Wajib Mode Pemilik)
 */
export async function getKulakanStore(canEdit = false, env = {}) {
  if (!canEdit) {
    const err = new Error('Akses ditolak: hanya pemilik toko yang dapat mengakses data Kulakan Wisnu.');
    err.status = 403;
    throw err;
  }

  const result = await callKulakanStorageMemo('read', {}, env);
  return {
    success: true,
    kulakan: result.kulakan || [],
    masterPrices: MASTER_KULAKAN_PRICES,
    canEdit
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
