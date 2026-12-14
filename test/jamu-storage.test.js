// ============================================================================
// test/jamu-storage.test.js - Test Suite untuk Migrasi 002/003 & Server API
// ============================================================================

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { getStore, updateStore } from '../server/store-service.js';
import { resetLocalMemory } from '../server/supabase-db.js';
import { authenticateOwner, lockOwnerSession, isOwnerAuthenticated } from '../server/owner-auth.js';

const testEnv = { USE_MEMORY_STORE: 'true' };

test('1. Verifikasi File Migrasi 002 & 003 (Safe Persistence Tanpa DELETE Tanpa WHERE)', () => {
  const sql002Path = path.resolve('supabase/002_Jamu_Herbal_Tabel_Terpisah.sql');
  const sql003Path = path.resolve('supabase/003_Fix_Safe_Persistence_And_RPC.sql');
  assert.ok(fs.existsSync(sql002Path), 'File 002_Jamu_Herbal_Tabel_Terpisah.sql harus ada');
  assert.ok(fs.existsSync(sql003Path), 'File 003_Fix_Safe_Persistence_And_RPC.sql harus ada');

  const sql003 = fs.readFileSync(sql003Path, 'utf8');
  assert.match(sql003, /create or replace function public\.jamu_storage/i, 'Harus mendefinisikan public.jamu_storage');
  assert.match(sql003, /operation = 'read'/i);
  assert.match(sql003, /operation = 'upsert_sale'/i);
  assert.match(sql003, /operation = 'update_sale'/i);
  assert.match(sql003, /operation = 'delete_sale'/i);
  assert.match(sql003, /operation = 'upsert_stock'/i);
  assert.match(sql003, /operation = 'upsert_product'/i);
  assert.match(sql003, /operation = 'update'/i);
  assert.match(sql003, /grant execute on function public\.jamu_storage\(text, jsonb\) to service_role/i);

  // Pastikan setiap pernyataan DELETE pada 003 selalu memiliki klausa WHERE (tanpa WHERE TRUE)
  const deleteMatches = [...sql003.matchAll(/delete\s+from\s+[\w.]+\s*([^;]*);/gi)];
  assert.ok(deleteMatches.length > 0, 'Harus memiliki operasi delete terfilter');
  for (const m of deleteMatches) {
    assert.match(m[1], /\bwhere\b/i, `DELETE harus memakai WHERE: ${m[0]}`);
    assert.doesNotMatch(m[1], /\bwhere\s+true\b/i, 'Tidak boleh memakai WHERE TRUE');
  }
});

test('2. Data Sumber Awal Oktober 2026: 15 Produk, 16 Transaksi, 30 Stok Harian, Omzet Rp4.687.000', async () => {
  resetLocalMemory();
  const store = await getStore(false, testEnv);

  assert.equal(store.state.products.length, 15, 'Harus ada 15 produk jamu');
  assert.equal(store.state.transactions.length, 16, 'Harus memuat 16 transaksi penjualan awal');
  assert.equal(store.state.dailyStocks.length, 30, 'Harus memuat 30 catatan stok harian awal');

  const baselineOmzet = store.state.transactions.reduce((acc, t) => acc + Number(t.total), 0);
  assert.equal(baselineOmzet, 4687000, 'Total omzet transaksi baseline Oktober harus tepat Rp4.687.000');

  const expectedStocks = {
    H: 10, KS: 12, SS: 4, SP: 10, M: 7, K: 4, O: 14, P: 3, B: 3, HJ: 7, PB: 5, PLS: 3, DRT: 3, KCM: 2, ML: 28
  };
  for (const [code, expectedQty] of Object.entries(expectedStocks)) {
    const prod = store.state.products.find(p => p.kode === code || p.sku === code || p.code === code);
    assert.ok(prod, `Produk dengan kode ${code} harus ditemukan`);
    assert.equal(prod.stock, expectedQty, `Stok awal ${code} harus ${expectedQty}`);
  }
});

test('3. Transaksi Harian, Tanggal Sebelumnya, Edit, dan Hapus Satu Transaksi Secara Aman', async () => {
  resetLocalMemory();
  let current = await getStore(true, testEnv);
  const initialCount = current.state.transactions.length;
  const initialStockH = current.state.products.find(p => p.kode === 'H').stock;

  // A. Tambah transaksi tanggal sebelumnya
  current = await updateStore({
    revision: current.revision,
    action: 'income',
    payload: {
      id: 'trx-uji-prev',
      tanggal: '2026-12-05',
      total: 100000,
      customer_name: 'Pelanggan Uji Kemarin',
      payment_method: 'Tunai'
    }
  }, true, testEnv);
  assert.equal(current.state.transactions.length, initialCount + 1);

  // B. Tambah dua transaksi di tanggal yang sama
  current = await updateStore({
    revision: current.revision,
    action: 'income',
    payload: {
      id: 'trx-uji-1',
      tanggal: '2026-12-06',
      total: 150000,
      customer_name: 'Pelanggan Uji 1',
      payment_method: 'Tunai'
    }
  }, true, testEnv);
  current = await updateStore({
    revision: current.revision,
    action: 'income',
    payload: {
      id: 'trx-uji-2',
      tanggal: '2026-12-06',
      total: 250000,
      customer_name: 'Pelanggan Uji 2',
      payment_method: 'QRIS'
    }
  }, true, testEnv);
  assert.equal(current.state.transactions.length, initialCount + 3);

  // Stok tidak boleh berkurang otomatis oleh pencatatan pendapatan
  assert.equal(current.state.products.find(p => p.kode === 'H').stock, initialStockH);

  // C. Edit satu transaksi tanpa mengubah transaksi lain
  current = await updateStore({
    revision: current.revision,
    action: 'edit_sale',
    payload: {
      id: 'trx-uji-1',
      tanggal: '2026-12-06',
      total: 175000,
      notes: 'Pelanggan Uji 1 Diedit',
      payment_method: 'Transfer',
      status: 'Tercatat'
    }
  }, true, testEnv);
  const edited = current.state.transactions.find(t => t.id === 'trx-uji-1');
  assert.equal(edited.total, 175000);
  assert.equal(edited.payment_method, 'Transfer');
  assert.equal(current.state.transactions.length, initialCount + 3);

  // D. Hapus satu transaksi tanpa memengaruhi transaksi lain
  current = await updateStore({
    revision: current.revision,
    action: 'delete_sale',
    payload: { id: 'trx-uji-1' }
  }, true, testEnv);
  assert.equal(current.state.transactions.length, initialCount + 2);
  assert.equal(current.state.transactions.find(t => t.id === 'trx-uji-1'), undefined);
  assert.ok(current.state.transactions.find(t => t.id === 'trx-uji-2'), 'Transaksi lain harus tetap ada');
});

test('4. Input Stok (stocktake): Menyesuaikan Stok Produk Tanpa Menghapus Riwayat Transaksi', async () => {
  resetLocalMemory();
  const current = await getStore(true, testEnv);
  const prod1Id = current.state.products[0].id;
  const prod2Id = current.state.products[1].id;
  const initialTrxCount = current.state.transactions.length;

  const res = await updateStore({
    revision: current.revision,
    action: 'stocktake',
    payload: {
      tanggal: '2026-12-06',
      items: {
        [prod1Id]: 15,
        [prod2Id]: 2
      },
      statuses: {
        [prod1Id]: 'Stok aman',
        [prod2Id]: 'Stok menipis'
      }
    }
  }, true, testEnv);

  assert.equal(res.state.products.find(p => p.id === prod1Id).stock, 15);
  assert.equal(res.state.products.find(p => p.id === prod2Id).stock, 2);
  assert.equal(res.state.products.find(p => p.id === prod2Id).status, 'Stok menipis');
  assert.equal(res.state.transactions.length, initialTrxCount, 'Riwayat transaksi tidak boleh hilang saat update stok');
});

test('5. Keamanan Akses & Fail-Closed: Viewer 403, Konflik 409, dan Server Tanpa Config 503', async () => {
  resetLocalMemory();
  const current = await getStore(false, testEnv);

  await assert.rejects(
    async () => {
      await updateStore({
        revision: current.revision,
        action: 'income',
        payload: { total: 50000 }
      }, false, testEnv);
    },
    (err) => err.status === 403
  );

  // Optimistic concurrency 409
  const update1 = await updateStore({
    revision: current.revision,
    action: 'settings',
    payload: { storeName: 'Jamu Herbal Semboro' }
  }, true, testEnv);
  assert.equal(update1.revision, current.revision + 1);

  await assert.rejects(
    async () => {
      await updateStore({
        revision: current.revision,
        action: 'settings',
        payload: { storeName: 'Konflik' }
      }, true, testEnv);
    },
    (err) => err.status === 409
  );

  // Server tanpa kredensial Supabase wajib melempar 503 (tidak diam-diam memakai mock/demo)
  await assert.rejects(
    async () => {
      await getStore(false, {});
    },
    (err) => err.status === 503
  );
});

test('6. Otorisasi Pemilik: Login Kode, Session Cookie HttpOnly, dan Logout', () => {
  const validCode = 'TEST-ISOLATED-OWNER-99';
  const authEnv = {
    OWNER_ACCESS_CODE: validCode,
    OWNER_SESSION_SECRET: 'test-session-secret-key-isolated'
  };

  // Tanpa OWNER_ACCESS_CODE di server, autentikasi harus gagal secara aman
  const unconfiguredAuth = authenticateOwner(validCode, '127.0.0.2', true, {});
  assert.equal(unconfiguredAuth.success, false);
  assert.equal(unconfiguredAuth.status, 401);

  const badAuth = authenticateOwner('wrong-code-xyz', '127.0.0.3', true, authEnv);
  assert.equal(badAuth.success, false);
  assert.equal(badAuth.status, 401);
  assert.equal(badAuth.error, 'Kode akses tidak valid. Silakan coba kembali.');

  const goodAuth = authenticateOwner(validCode, '127.0.0.4', true, authEnv);
  assert.equal(goodAuth.success, true);
  assert.ok(goodAuth.cookieHeader.includes('HttpOnly'), 'Cookie harus HttpOnly');
  assert.ok(goodAuth.cookieHeader.includes('SameSite=None'), 'Cookie HTTPS harus SameSite=None');
  assert.ok(goodAuth.cookieHeader.includes('Secure'), 'Cookie HTTPS harus Secure');

  const cookieVal = goodAuth.cookieHeader.split(';')[0].split('=')[1];
  const reqMock = { headers: { cookie: `jamu_owner_session=${cookieVal}` } };
  assert.equal(isOwnerAuthenticated(reqMock, authEnv), true, 'Request dengan session cookie sah harus terautentikasi');

  // Kode akses mentah TIDAK boleh dipakai sebagai pengganti session token
  assert.equal(isOwnerAuthenticated({ headers: { authorization: `Bearer ${validCode}` } }, authEnv), false);
  assert.equal(isOwnerAuthenticated({ headers: { 'x-owner-code': validCode } }, authEnv), false);

  const logout = lockOwnerSession(true);
  assert.ok(logout.cookieHeader.includes('Max-Age=0'), 'Logout harus menghapus cookie');
});

test('7. Kompatibilitas Cloudflare Pages Functions: handleFetchApi, Cache-Control, dan Tanpa node:crypto', async () => {
  const authSrc = fs.readFileSync(path.resolve('server/owner-auth.js'), 'utf8');
  assert.doesNotMatch(authSrc, /node:crypto|Buffer\.from/, 'server/owner-auth.js tidak boleh bergantung pada node:crypto atau Buffer');

  const { handleFetchApi } = await import('../server/api.js');
  const { onRequest } = await import('../functions/api/[[path]].js');
  assert.equal(typeof onRequest, 'function', 'Cloudflare Pages onRequest handler harus tersedia');

  resetLocalMemory();
  const isolatedTestCode = 'TEST-CF-CODE-77';
  const cfEnv = {
    USE_MEMORY_STORE: 'true',
    OWNER_ACCESS_CODE: isolatedTestCode,
    SUPABASE_SERVICE_ROLE_KEY: 'dummy-deterministic-seed'
  };

  // 1. GET /api/store mengembalikan JSON & Cache-Control: no-store
  const storeRes = await onRequest({
    request: new Request('https://jamu-herbal-semboro.pages.dev/api/store', { method: 'GET' }),
    env: cfEnv
  });
  assert.equal(storeRes.status, 200);
  assert.match(storeRes.headers.get('content-type') || '', /application\/json/i);
  assert.match(storeRes.headers.get('cache-control') || '', /no-store/i);
  const storeBody = await storeRes.json();
  assert.equal(storeBody.canEdit, false);
  assert.equal(storeBody.state.products.length, 15);
  assert.ok(!JSON.stringify(storeBody).includes(isolatedTestCode), 'API store tidak boleh membocorkan kode akses');

  // 2. POST /api/owner unlock mengembalikan token & cookie HttpOnly Secure SameSite=None
  const unlockRes = await handleFetchApi(
    new Request('https://jamu-herbal-semboro.pages.dev/api/owner', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Origin': 'https://jamu-herbal-semboro.pages.dev', 'Host': 'jamu-herbal-semboro.pages.dev' },
      body: JSON.stringify({ code: isolatedTestCode })
    }),
    cfEnv
  );
  assert.equal(unlockRes.status, 200);
  const unlockBody = await unlockRes.json();
  assert.equal(unlockBody.canEdit, true);
  assert.ok(unlockBody.token);
  assert.ok(!JSON.stringify(unlockBody).includes(isolatedTestCode), 'API owner tidak boleh membocorkan kode akses');

  // 3. POST /api/store dengan token Bearer berhasil menyimpan mutasi
  const writeRes = await handleFetchApi(
    new Request('https://jamu-herbal-semboro.pages.dev/api/store', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${unlockBody.token}`,
        'Origin': 'https://jamu-herbal-semboro.pages.dev',
        'Host': 'jamu-herbal-semboro.pages.dev'
      },
      body: JSON.stringify({
        revision: storeBody.revision,
        action: 'settings',
        payload: { storeName: 'Jamu Herbal Semboro' }
      })
    }),
    cfEnv
  );
  assert.equal(writeRes.status, 200);
  const writeBody = await writeRes.json();
  assert.equal(writeBody.revision, storeBody.revision + 1);
  assert.equal(writeBody.canEdit, true);
});

test('8. Security Hardening: Rate Limiting, Fail-Closed Auth, dan Nol Kebocoran Kredensial Frontend/Backend', async () => {
  const { handleFetchApi } = await import('../server/api.js');
  const secEnv = {
    USE_MEMORY_STORE: 'true',
    OWNER_ACCESS_CODE: 'SEC-TEST-CODE-999',
    OWNER_SESSION_SECRET: 'sec-test-session-secret-key',
    SUPABASE_SERVICE_ROLE_KEY: 'sec-dummy-service-key'
  };

  // A. Rate limiting: 5 percobaan salah -> percobaan ke-6 dikunci (429)
  const testIp = '10.20.30.40';
  for (let i = 0; i < 5; i++) {
    const fail = authenticateOwner('bad-attempt', testIp, true, secEnv);
    assert.equal(fail.success, false);
    assert.equal(fail.status, 401);
    assert.ok(!fail.error.includes('SEC-TEST-CODE-999'));
  }
  const lockedOut = authenticateOwner('SEC-TEST-CODE-999', testIp, true, secEnv);
  assert.equal(lockedOut.success, false);
  assert.equal(lockedOut.status, 429);

  // B. Mode terkunci tidak bisa menyimpan ke /api/store maupun /api/kulakan
  const lockedWrite = await handleFetchApi(
    new Request('https://jamu-herbal-semboro.pages.dev/api/store', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Origin': 'https://jamu-herbal-semboro.pages.dev',
        'Host': 'jamu-herbal-semboro.pages.dev'
      },
      body: JSON.stringify({ revision: 1, action: 'income', payload: { total: 50000 } })
    }),
    secEnv
  );
  assert.equal(lockedWrite.status, 403);

  // C. Pemeriksaan statis source frontend & backend agar bebas kebocoran kode akses
  const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.match(appSrc, /useState\(""\)/);
  assert.match(appSrc, /type=\{showUnlockPassword \? "text" : "password"\}/);
  assert.doesNotMatch(appSrc, /Gunakan Kode Akses/i);
  assert.doesNotMatch(appSrc, /Contoh:\s*WISNU/i);
  assert.doesNotMatch(appSrc, /kode:\s*WISNU/i);
  assert.doesNotMatch(appSrc, /\(WISNU\)/i);
  assert.doesNotMatch(appSrc, /JAMU2026/i);

  const authSrc = fs.readFileSync(path.resolve('server/owner-auth.js'), 'utf8');
  assert.doesNotMatch(authSrc, /'WISNU'|"WISNU"|'JAMU2026'|"JAMU2026"/);
});


