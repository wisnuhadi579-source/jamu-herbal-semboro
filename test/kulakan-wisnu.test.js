// ============================================================================
// test/kulakan-wisnu.test.js - Comprehensive Validation Suite for Kulakan Wisnu
// ============================================================================

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  MASTER_KULAKAN_PRICES,
  resetLocalKulakanForTest
} from '../server/kulakan-db.js';
import {
  getKulakanStore,
  createKulakan,
  payKulakan
} from '../server/kulakan-service.js';
import { getStore } from '../server/store-service.js';
import { resetLocalMemory } from '../server/supabase-db.js';

const testEnv = { USE_MEMORY_STORE: 'true' };

test('Verifikasi File Migrasi 004 & 004 Revisi (Strict Master Lock & Idempotent RPC)', () => {
  const sql004Path = path.resolve('supabase/004_Kulakan_Wisnu.sql');
  const sql004RevisiPath = path.resolve('supabase/004_Kulakan_Wisnu_Revisi.sql');

  assert.ok(fs.existsSync(sql004Path), 'File 004_Kulakan_Wisnu.sql harus ada');
  assert.ok(fs.existsSync(sql004RevisiPath), 'File 004_Kulakan_Wisnu_Revisi.sql harus ada');

  const content = fs.readFileSync(sql004RevisiPath, 'utf8');
  assert.match(content, /create or replace function public\.kulakan_wisnu_storage/i);
  assert.match(content, /operation = 'read'/i);
  assert.match(content, /operation = 'create'/i);
  assert.match(content, /operation = 'pay'/i);
  assert.match(content, /already_exists/i);
  assert.match(content, /already_paid/i);
  assert.match(content, /31000/);
  assert.match(content, /90000/);
});

test('TEST 01 — MASTER DATA: 15 Produk Master Lock Masing-masing 1 Unit', async () => {
  resetLocalKulakanForTest();

  // 15 produk resmi
  assert.equal(MASTER_KULAKAN_PRICES.length, 15, 'Harus ada tepat 15 varian produk master kulakan');

  const expectedPrices = {
    H: 31000,
    KS: 31000,
    SS: 31000,
    SP: 28000,
    M: 23000,
    K: 23000,
    O: 23000,
    P: 23000,
    B: 23000,
    HJ: 23000,
    PB: 23000,
    PLS: 23000,
    DRT: 23000,
    KCM: 23000,
    ML: 90000
  };

  let sumSingleUnit = 0;
  for (const [code, price] of Object.entries(expectedPrices)) {
    const item = MASTER_KULAKAN_PRICES.find(m => m.code === code);
    assert.ok(item, `Produk ${code} harus ada di master`);
    assert.equal(item.price, price, `Harga satuan produk ${code} harus tepat ${price}`);
    sumSingleUnit += price;
  }
  assert.equal(sumSingleUnit, 441000, 'Total harga 1 unit 15 produk harus tepat Rp441.000');

  // Input kulakan 1 unit masing-masing
  const itemsAll = MASTER_KULAKAN_PRICES.map(p => ({
    kode_produk: p.code,
    jumlah: 1,
    harga_satuan: p.price
  }));

  const res = await createKulakan({
    id: 'tx-test-01',
    tanggal: '2026-12-13',
    items: itemsAll
  }, true, testEnv);

  assert.equal(res.success, true);
  assert.equal(res.total_jumlah, 15, 'Total jumlah unit harus 15');
  assert.equal(res.total_harga, 441000, 'Total harga transaksi harus tepat Rp441.000');
});

test('TEST 02 — TAMBAH KULAKAN: H = 2 unit, ML = 1 unit', async () => {
  // Melanjutkan dari TEST 01 (transaksi kedua)
  const items = [
    { kode_produk: 'H', jumlah: 2, harga_satuan: 31000 },
    { kode_produk: 'ML', jumlah: 1, harga_satuan: 90000 }
  ];

  const res = await createKulakan({
    id: 'tx-test-02',
    tanggal: '2026-12-13',
    items
  }, true, testEnv);

  assert.equal(res.success, true);
  assert.equal(res.total_jumlah, 3, 'Total jumlah unit harus 3');
  assert.equal(res.total_harga, 152000, 'Total harga harus Rp152.000 (2x31.000 + 1x90.000)');
});

test('TEST 03 — REKAPAN: Gabungan Transaksi Pertama dan Kedua', async () => {
  const store = await getKulakanStore(true, testEnv);
  assert.equal(store.kulakan.length, 2, 'Harus ada 2 transaksi tersimpan');

  const unpaid = store.kulakan.filter(k => k.status !== 'paid');
  assert.equal(unpaid.length, 2, 'Kedua transaksi harus masih unpaid');

  const totalJumlah = unpaid.reduce((sum, k) => sum + k.total_jumlah, 0);
  const totalTagihan = unpaid.reduce((sum, k) => sum + k.total_harga, 0);

  assert.equal(totalJumlah, 18, 'Total jumlah unit gabungan harus 18 (15 + 3)');
  assert.equal(totalTagihan, 593000, 'Total tagihan gabungan harus Rp593.000 (Rp441.000 + Rp152.000)');
});

test('TEST 04 — BAYAR TRANSAKSI PERTAMA', async () => {
  const payRes = await payKulakan({ id: 'tx-test-01' }, true, testEnv);
  assert.equal(payRes.success, true);
  assert.equal(payRes.status, 'paid');

  const store = await getKulakanStore(true, testEnv);
  assert.equal(store.kulakan.length, 2, 'Riwayat transaksi pertama harus tetap tersimpan');

  const tx1 = store.kulakan.find(k => k.id === 'tx-test-01');
  assert.ok(tx1, 'Transaksi pertama harus tetap ada');
  assert.equal(tx1.status, 'paid', 'Status transaksi pertama harus paid');

  const unpaid = store.kulakan.filter(k => k.status !== 'paid');
  assert.equal(unpaid.length, 1, 'Hanya tersisa 1 transaksi belum lunas');

  const totalJumlah = unpaid.reduce((sum, k) => sum + k.total_jumlah, 0);
  const totalTagihan = unpaid.reduce((sum, k) => sum + k.total_harga, 0);

  assert.equal(totalJumlah, 3, 'Rekapan tersisa 3 unit');
  assert.equal(totalTagihan, 152000, 'Total tagihan tersisa Rp152.000');
});

test('TEST 05 — BAYAR TRANSAKSI KEDUA', async () => {
  const payRes = await payKulakan({ id: 'tx-test-02' }, true, testEnv);
  assert.equal(payRes.success, true);
  assert.equal(payRes.status, 'paid');

  const store = await getKulakanStore(true, testEnv);
  assert.equal(store.kulakan.length, 2, 'Kedua transaksi tetap tersimpan dalam riwayat');

  const allPaid = store.kulakan.every(k => k.status === 'paid');
  assert.ok(allPaid, 'Kedua transaksi harus berstatus Lunas');

  const unpaid = store.kulakan.filter(k => k.status !== 'paid');
  assert.equal(unpaid.length, 0, 'Tidak ada transaksi unpaid yang tersisa');

  const totalJumlah = unpaid.reduce((sum, k) => sum + k.total_jumlah, 0);
  const totalTagihan = unpaid.reduce((sum, k) => sum + k.total_harga, 0);

  assert.equal(totalJumlah, 0, 'Rekapan belum bayar menjadi 0 unit');
  assert.equal(totalTagihan, 0, 'Total tagihan belum bayar menjadi Rp0');
});

test('TEST 06 — MASTER LOCK & INTEGRITY VALIDATION', async () => {
  resetLocalKulakanForTest();

  // A. Kode produk tidak dikenal harus ditolak
  await assert.rejects(
    async () => {
      await createKulakan({
        id: 'tx-err-unknown',
        tanggal: '2026-12-13',
        items: [{ kode_produk: 'XYZ', jumlah: 1 }]
      }, true, testEnv);
    },
    /Kode produk kulakan tidak dikenal/i
  );

  // B. Harga satuan yang tidak sesuai master harus ditolak
  await assert.rejects(
    async () => {
      await createKulakan({
        id: 'tx-err-price',
        tanggal: '2026-12-13',
        items: [{ kode_produk: 'H', jumlah: 1, harga_satuan: 99999 }]
      }, true, testEnv);
    },
    /tidak sesuai master/i
  );

  // C. Jumlah negatif harus ditolak
  await assert.rejects(
    async () => {
      await createKulakan({
        id: 'tx-err-neg',
        tanggal: '2026-12-13',
        items: [{ kode_produk: 'H', jumlah: -5 }]
      }, true, testEnv);
    },
    /tidak boleh negatif/i
  );

  // D. Jumlah pecahan/desimal harus ditolak
  await assert.rejects(
    async () => {
      await createKulakan({
        id: 'tx-err-float',
        tanggal: '2026-12-13',
        items: [{ kode_produk: 'H', jumlah: 2.5 }]
      }, true, testEnv);
    },
    /harus berupa bilangan bulat/i
  );

  // E. Transaksi kosong harus ditolak
  await assert.rejects(
    async () => {
      await createKulakan({
        id: 'tx-err-empty',
        tanggal: '2026-12-13',
        items: []
      }, true, testEnv);
    },
    /minimal satu produk/i
  );

  await assert.rejects(
    async () => {
      await createKulakan({
        id: 'tx-err-zero',
        tanggal: '2026-12-13',
        items: [{ kode_produk: 'H', jumlah: 0 }]
      }, true, testEnv);
    },
    /Transaksi kulakan kosong/i
  );

  // F. Pengiriman ulang ID yang sama dengan isi transaksi yang sama tidak boleh menghasilkan duplikasi
  const validPayload = {
    id: 'tx-idempotent-01',
    tanggal: '2026-12-13',
    items: [{ kode_produk: 'H', jumlah: 3 }]
  };
  const firstRes = await createKulakan(validPayload, true, testEnv);
  assert.equal(firstRes.success, true);
  assert.equal(firstRes.already_exists, false);

  const retryRes = await createKulakan(validPayload, true, testEnv);
  assert.equal(retryRes.success, true);
  assert.equal(retryRes.already_exists, true, 'Pengiriman ulang harus terdeteksi already_exists=true');

  const store = await getKulakanStore(true, testEnv);
  assert.equal(store.kulakan.length, 1, 'Hanya ada 1 transaksi yang tersimpan (tidak duplikasi)');

  // G. Pengiriman ulang ID yang sama dengan isi transaksi berbeda harus ditolak
  await assert.rejects(
    async () => {
      await createKulakan({
        id: 'tx-idempotent-01',
        tanggal: '2026-12-13',
        items: [{ kode_produk: 'ML', jumlah: 5 }]
      }, true, testEnv);
    },
    /sudah ada dengan rincian transaksi berbeda/i
  );

  // H. Pembayaran ulang tidak boleh mengurangi tagihan kembali (idempotent already_paid)
  const pay1 = await payKulakan({ id: 'tx-idempotent-01' }, true, testEnv);
  assert.equal(pay1.success, true);
  assert.equal(pay1.already_paid, false);

  const payRetry = await payKulakan({ id: 'tx-idempotent-01' }, true, testEnv);
  assert.equal(payRetry.success, true);
  assert.equal(payRetry.already_paid, true, 'Pembayaran ulang harus terdeteksi already_paid=true');
});

test('TEST 07 — KEAMANAN & INDEPENDENSI: Validasi Mode Pemilik & Tidak Memengaruhi Penjualan', async () => {
  // A. Akses tanpa mode pemilik (canEdit = false) harus ditolak
  await assert.rejects(
    async () => {
      await getKulakanStore(false, testEnv);
    },
    /Akses ditolak/i
  );

  await assert.rejects(
    async () => {
      await createKulakan({ tanggal: '2026-12-13', items: [{ kode_produk: 'H', jumlah: 1 }] }, false, testEnv);
    },
    /Akses ditolak/i
  );

  await assert.rejects(
    async () => {
      await payKulakan({ id: 'any-id' }, false, testEnv);
    },
    /Akses ditolak/i
  );

  // B. Independensi: Penjualan, omzet, dan stok toko tidak berubah sama sekali
  resetLocalMemory();
  const initialSalesStore = await getStore(false, testEnv);
  const initialTransactionsCount = initialSalesStore.state.transactions.length;
  const initialOmzet = initialSalesStore.state.transactions.reduce((acc, t) => acc + Number(t.total), 0);
  const initialStockH = initialSalesStore.state.products.find(p => p.kode === 'H').stock;

  // Lakukan aktivitas kulakan
  await createKulakan({
    id: 'tx-indep-test',
    tanggal: '2026-12-13',
    items: [{ kode_produk: 'H', jumlah: 100 }]
  }, true, testEnv);

  const afterSalesStore = await getStore(false, testEnv);
  assert.equal(afterSalesStore.state.transactions.length, initialTransactionsCount, 'Jumlah transaksi penjualan tidak boleh berubah');
  const afterOmzet = afterSalesStore.state.transactions.reduce((acc, t) => acc + Number(t.total), 0);
  assert.equal(afterOmzet, initialOmzet, 'Omzet penjualan tidak boleh berubah');
  const afterStockH = afterSalesStore.state.products.find(p => p.kode === 'H').stock;
  assert.equal(afterStockH, initialStockH, 'Stok produk penjualan tidak boleh terpengaruh oleh kulakan');
});

test('TEST 08 — VALIDATION: SUMMARY CARDS & COMPACT TABLE LOGIC', async () => {
  resetLocalKulakanForTest();

  // Helper matching App.tsx calculation logic
  const currentMonthIso = '2026-12';
  const getCards = (list) => ({
    totalKulakanUnpaid: list
      .filter(k => String(k.status || '').toLowerCase() !== 'paid')
      .reduce((sum, k) => sum + (Number(k.total_harga) || 0), 0),
    totalKulakanBulanIni: list
      .filter(k => String(k.tanggal || '').trim().slice(0, 7) === currentMonthIso)
      .reduce((sum, k) => sum + (Number(k.total_harga) || 0), 0)
  });

  // 1. Kulakan Rp441.000 belum dibayar menghasilkan kedua kartu Rp441.000 (bulan berjalan)
  const itemsAll = MASTER_KULAKAN_PRICES.map(p => ({
    kode_produk: p.code,
    jumlah: 1,
    harga_satuan: p.price
  }));

  await createKulakan({
    id: 'tx-card-01',
    tanggal: '2026-12-05',
    items: itemsAll
  }, true, testEnv);

  let store = await getKulakanStore(true, testEnv);
  let cards = getCards(store.kulakan);
  assert.equal(cards.totalKulakanUnpaid, 441000, 'Kartu 1 harus Rp441.000');
  assert.equal(cards.totalKulakanBulanIni, 441000, 'Kartu 2 harus Rp441.000');

  // 2. Tambahan kulakan Rp152.000 menghasilkan total Rp593.000
  await createKulakan({
    id: 'tx-card-02',
    tanggal: '2026-12-10',
    items: [
      { kode_produk: 'H', jumlah: 2, harga_satuan: 31000 },
      { kode_produk: 'ML', jumlah: 1, harga_satuan: 90000 }
    ]
  }, true, testEnv);

  store = await getKulakanStore(true, testEnv);
  cards = getCards(store.kulakan);
  assert.equal(cards.totalKulakanUnpaid, 593000, 'Kartu 1 harus Rp593.000');
  assert.equal(cards.totalKulakanBulanIni, 593000, 'Kartu 2 harus Rp593.000');

  // 3. Pelunasan transaksi Rp441.000 mengurangi tagihan menjadi Rp152.000
  await payKulakan({ id: 'tx-card-01' }, true, testEnv);
  store = await getKulakanStore(true, testEnv);
  cards = getCards(store.kulakan);
  assert.equal(cards.totalKulakanUnpaid, 152000, 'Tagihan belum dibayar berkurang menjadi Rp152.000');

  // 4. Total kulakan bulan ini tetap Rp593.000 (pembayaran tidak mengurangi omzet kulakan bulan berjalan)
  assert.equal(cards.totalKulakanBulanIni, 593000, 'Total kulakan bulan ini tetap Rp593.000');

  // 5. Pelunasan seluruh transaksi menghasilkan tagihan Rp0
  await payKulakan({ id: 'tx-card-02' }, true, testEnv);
  store = await getKulakanStore(true, testEnv);
  cards = getCards(store.kulakan);
  assert.equal(cards.totalKulakanUnpaid, 0, 'Tagihan seluruhnya lunas menjadi Rp0');
  assert.equal(cards.totalKulakanBulanIni, 593000, 'Total kulakan bulan ini tetap tercatat Rp593.000');

  // 6 & 7. Tagihan belum lunas dari bulan sebelumnya tetap masuk kartu belum dibayar, namun TIDAK masuk total bulan ini
  await createKulakan({
    id: 'tx-card-prev-month',
    tanggal: '2026-11-20',
    items: [{ kode_produk: 'SP', jumlah: 2, harga_satuan: 28000 }] // Rp56.000
  }, true, testEnv);

  store = await getKulakanStore(true, testEnv);
  cards = getCards(store.kulakan);
  assert.equal(cards.totalKulakanUnpaid, 56000, 'Tagihan belum dibayar mencakup bulan sebelumnya (Rp56.000)');
  assert.equal(cards.totalKulakanBulanIni, 593000, 'Total kulakan bulan ini TIDAK memasukkan transaksi bulan sebelumnya');

  // 8. Verifikasi CSS Compact Table & Summary Grid
  const cssContent = fs.readFileSync(path.resolve('src/styles.css'), 'utf8');
  assert.match(cssContent, /\.kulakan-summary-grid/);
  assert.match(cssContent, /\.kulakan-compact-table/);
  assert.match(cssContent, /tabular-nums/);
  assert.match(cssContent, /#edf5eb/i, 'Warna header tabel hijau pastel harus ada di CSS');

  // 9. Verifikasi App.tsx mengandung tabel compact dengan format angka murni di kolom jumlah
  const appContent = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.match(appContent, /className="kulakan-compact-table"/);
  assert.match(appContent, /className="kulakan-summary-grid"/);
  assert.match(appContent, /Total kulakan belum dibayar/);
  assert.match(appContent, /Total kulakan bulan ini/);
});
