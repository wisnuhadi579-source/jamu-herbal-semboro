// ============================================================================
// server/kulakan-db.js - Kulakan Wisnu Supabase REST & Memory Fallback Adapter
// ============================================================================

import { getSupabaseConfig } from './supabase-db.js';

export const MASTER_KULAKAN_PRICES = Object.freeze([
  { code: 'H', name: 'Habba', price: 31000 },
  { code: 'KS', name: 'Kunyit Sirih', price: 31000 },
  { code: 'SS', name: 'Sirih Sereh', price: 31000 },
  { code: 'SP', name: 'Sambiloto Pahit', price: 28000 },
  { code: 'M', name: 'Mengkudu', price: 23000 },
  { code: 'K', name: 'Kencur', price: 23000 },
  { code: 'O', name: 'Olahan Temulawak', price: 23000 },
  { code: 'P', name: 'Pahit', price: 23000 },
  { code: 'B', name: 'Beras Kencur', price: 23000 },
  { code: 'HJ', name: 'Herbal Jahe', price: 23000 },
  { code: 'PB', name: 'Paitan Bersih', price: 23000 },
  { code: 'PLS', name: 'Pegal Linu Super', price: 23000 },
  { code: 'DRT', name: 'Darah Tinggi', price: 23000 },
  { code: 'KCM', name: 'Kencing Manis', price: 23000 },
  { code: 'ML', name: 'Madu Lanang', price: 90000 }
]);

export const initialKulakanState = {
  kulakan: []
};

// Memory fallback store khusus test / unconfigured env
let localKulakanMemory = [];

function isTestMemoryMode(env = {}) {
  const flag = env.USE_MEMORY_STORE || (typeof process !== 'undefined' ? process.env?.USE_MEMORY_STORE : '');
  return String(flag).toLowerCase() === 'true';
}

function makeHeaders(key) {
  return {
    'Content-Type': 'application/json',
    'apikey': key,
    'Authorization': `Bearer ${key}`
  };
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
 * Panggil RPC kulakan_wisnu_storage pada Supabase atau fallback ke memory store
 */
export async function callKulakanStorageMemo(operation, args = {}, env = {}) {
  if (isTestMemoryMode(env)) {
    return handleLocalKulakanMemory(operation, args);
  }

  const { url, key, configured } = getSupabaseConfig(env);
  if (!configured) {
    return handleLocalKulakanMemory(operation, args);
  }

  const endpoint = `${url}/rest/v1/rpc/kulakan_wisnu_storage`;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: makeHeaders(key),
      body: JSON.stringify({ operation, args })
    });

    if (res.ok) {
      const text = await res.text();
      return text ? JSON.parse(text) : { success: true };
    }

    const errText = await res.text();
    if (res.status === 404 || errText.includes('PGRST202') || errText.includes('could not find the function')) {
      return fallbackRelationalKulakan(url, key, operation, args);
    }

    let parsedErr = null;
    try {
      parsedErr = JSON.parse(errText);
    } catch {
      // ignore
    }
    const message = parsedErr?.message || errText;
    const err = new Error(`Supabase Kulakan RPC Error (${res.status}): ${message}`);
    err.status = res.status;
    throw err;
  } catch (err) {
    if (err.status && err.status !== 503) {
      throw err;
    }
    return handleLocalKulakanMemory(operation, args);
  }
}

async function fallbackRelationalKulakan(url, key, operation, args) {
  const headers = makeHeaders(key);
  if (operation === 'read') {
    const headersList = await fetchJsonOrThrow(`${url}/rest/v1/kulakan_wisnu?select=*&order=tanggal.desc,created_at.desc`, { headers }, 'Gagal membaca kulakan_wisnu');
    const itemsList = await fetchJsonOrThrow(`${url}/rest/v1/kulakan_wisnu_items?select=*`, { headers }, 'Gagal membaca kulakan_wisnu_items');
    
    const kulakan = (Array.isArray(headersList) ? headersList : []).map(h => ({
      ...h,
      items: (Array.isArray(itemsList) ? itemsList : []).filter(i => i.kulakan_id === h.id)
    }));
    return { success: true, kulakan };
  }

  if (operation === 'create') {
    const validated = validateKulakanPayload(args);
    const { id, tanggal, total_jumlah, total_harga, rowItems } = validated;

    // Cek idempotensi
    const existing = await fetchJsonOrThrow(`${url}/rest/v1/kulakan_wisnu?id=eq.${encodeURIComponent(id)}&select=*`, { headers }, 'Cek kulakan_wisnu');
    if (Array.isArray(existing) && existing.length > 0) {
      const ex = existing[0];
      if (ex.tanggal === tanggal && Number(ex.total_jumlah) === total_jumlah && Number(ex.total_harga) === total_harga) {
        return { success: true, id, total_jumlah, total_harga, status: ex.status, already_exists: true };
      }
      const err = new Error(`ID transaksi ${id} sudah ada dengan rincian transaksi berbeda.`);
      err.status = 409;
      throw err;
    }

    await fetchJsonOrThrow(`${url}/rest/v1/kulakan_wisnu`, {
      method: 'POST',
      headers: { ...headers, 'Prefer': 'return=minimal' },
      body: JSON.stringify({ id, tanggal, total_jumlah, total_harga, status: 'unpaid' })
    }, 'Gagal menyimpan kulakan_wisnu');

    if (rowItems.length > 0) {
      await fetchJsonOrThrow(`${url}/rest/v1/kulakan_wisnu_items`, {
        method: 'POST',
        headers: { ...headers, 'Prefer': 'return=minimal' },
        body: JSON.stringify(rowItems)
      }, 'Gagal menyimpan kulakan_wisnu_items');
    }

    return { success: true, id, total_jumlah, total_harga, status: 'unpaid', already_exists: false };
  }

  if (operation === 'pay') {
    const id = String(args.id || '').trim();
    if (!id) {
      const err = new Error('ID kulakan wajib diisi untuk pembayaran.');
      err.status = 400;
      throw err;
    }

    const existing = await fetchJsonOrThrow(`${url}/rest/v1/kulakan_wisnu?id=eq.${encodeURIComponent(id)}&select=*`, { headers }, 'Cek status kulakan');
    if (!Array.isArray(existing) || existing.length === 0) {
      const err = new Error(`Transaksi kulakan ${id} tidak ditemukan.`);
      err.status = 404;
      throw err;
    }

    if (existing[0].status === 'paid') {
      return { success: true, id, status: 'paid', already_paid: true, paid_at: existing[0].paid_at };
    }

    const paidAt = new Date().toISOString();
    await fetchJsonOrThrow(`${url}/rest/v1/kulakan_wisnu?id=eq.${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { ...headers, 'Prefer': 'return=minimal' },
      body: JSON.stringify({ status: 'paid', paid_at: paidAt })
    }, 'Gagal melunasi kulakan');
    return { success: true, id, status: 'paid', already_paid: false, paid_at: paidAt };
  }

  throw new Error(`Operasi Kulakan tidak dikenal: ${operation}`);
}

function validateKulakanPayload(args = {}) {
  const id = String(args.id || '').trim() || `kul-${Date.now()}-${Math.random().toString(16).substring(2, 8)}`;
  const tanggal = String(args.tanggal || new Date().toISOString().slice(0, 10)).slice(0, 10);
  const itemsInput = Array.isArray(args.items) ? args.items : [];

  if (itemsInput.length === 0) {
    const err = new Error('Transaksi kulakan kosong: minimal satu produk dengan jumlah > 0 harus diisi.');
    err.status = 400;
    throw err;
  }

  let total_jumlah = 0;
  let total_harga = 0;
  const rowItems = [];

  for (const it of itemsInput) {
    const rawVal = it.jumlah !== undefined ? it.jumlah : it.qty;
    if (rawVal === undefined || rawVal === null || rawVal === '') continue;

    const numVal = Number(rawVal);
    if (isNaN(numVal) || !Number.isInteger(numVal)) {
      const err = new Error(`Jumlah kulakan harus berupa bilangan bulat: ${rawVal}`);
      err.status = 400;
      throw err;
    }

    if (numVal < 0) {
      const err = new Error(`Jumlah kulakan tidak boleh negatif: ${numVal}`);
      err.status = 400;
      throw err;
    }

    if (numVal > 0) {
      const code = String(it.kode_produk || it.code || '').trim().toUpperCase();
      const foundMaster = MASTER_KULAKAN_PRICES.find(m => m.code === code);
      if (!foundMaster) {
        const err = new Error(`Kode produk kulakan tidak dikenal: ${code}`);
        err.status = 400;
        throw err;
      }

      const providedPrice = it.harga_satuan !== undefined ? it.harga_satuan : it.price;
      if (providedPrice !== undefined && providedPrice !== null) {
        if (Number(providedPrice) !== foundMaster.price) {
          const err = new Error(`Harga satuan untuk produk ${code} tidak sesuai master: ${providedPrice} (seharusnya ${foundMaster.price})`);
          err.status = 400;
          throw err;
        }
      }

      const price = foundMaster.price;
      const subtotal = numVal * price;
      total_jumlah += numVal;
      total_harga += subtotal;
      rowItems.push({
        id: `item-${Date.now()}-${Math.random().toString(16).substring(2, 6)}`,
        kulakan_id: id,
        kode_produk: code,
        jumlah: numVal,
        harga_satuan: price,
        subtotal
      });
    }
  }

  if (total_jumlah <= 0) {
    const err = new Error('Transaksi kulakan kosong: minimal satu produk dengan jumlah > 0 harus diisi.');
    err.status = 400;
    throw err;
  }

  return { id, tanggal, total_jumlah, total_harga, rowItems };
}

function handleLocalKulakanMemory(operation, args) {
  if (operation === 'read') {
    return { success: true, kulakan: localKulakanMemory };
  }

  if (operation === 'create') {
    const { id, tanggal, total_jumlah, total_harga, rowItems } = validateKulakanPayload(args);

    const existing = localKulakanMemory.find(k => k.id === id);
    if (existing) {
      if (existing.tanggal === tanggal && existing.total_jumlah === total_jumlah && existing.total_harga === total_harga) {
        return {
          success: true,
          id,
          total_jumlah: existing.total_jumlah,
          total_harga: existing.total_harga,
          status: existing.status,
          already_exists: true
        };
      }
      const err = new Error(`ID transaksi ${id} sudah ada dengan rincian transaksi berbeda.`);
      err.status = 409;
      throw err;
    }

    const newRecord = {
      id,
      tanggal,
      total_jumlah,
      total_harga,
      status: 'unpaid',
      created_at: new Date().toISOString(),
      paid_at: null,
      items: rowItems
    };

    localKulakanMemory = [newRecord, ...localKulakanMemory];
    return { success: true, id, total_jumlah, total_harga, status: 'unpaid', already_exists: false };
  }

  if (operation === 'pay') {
    const id = String(args.id || '').trim();
    if (!id) {
      const err = new Error('ID kulakan wajib diisi untuk pembayaran.');
      err.status = 400;
      throw err;
    }

    const existing = localKulakanMemory.find(k => k.id === id);
    if (!existing) {
      const err = new Error(`Transaksi kulakan ${id} tidak ditemukan.`);
      err.status = 404;
      throw err;
    }

    if (existing.status === 'paid') {
      return { success: true, id, status: 'paid', already_paid: true, paid_at: existing.paid_at };
    }

    const paidAt = new Date().toISOString();
    localKulakanMemory = localKulakanMemory.map(k => {
      if (k.id === id) {
        return { ...k, status: 'paid', paid_at: paidAt };
      }
      return k;
    });

    return { success: true, id, status: 'paid', already_paid: false, paid_at: paidAt };
  }

  throw new Error(`Operasi Kulakan Memory tidak dikenal: ${operation}`);
}

export function resetLocalKulakanForTest() {
  localKulakanMemory = [];
}
