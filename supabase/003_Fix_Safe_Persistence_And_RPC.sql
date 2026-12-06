-- ============================================================================
-- Migrasi 003: Perbaikan Safe Persistence & RPC public.jamu_storage
-- ============================================================================
-- Kompatibel dengan schema tabel aktual di Supabase tanpa reset / hapus data:
--   - public.produk (id text PK, urutan int4, payload jsonb, kode text, nama text, satuan text, harga int8, aktif bool)
--   - public.transaksi_penjualan (id text PK, urutan int4 default seq, payload jsonb, nomor text, tanggal date, status text, total int8, catatan text not null default '', created_at timestamptz default now())
--   - public.stok_harian (id text PK, urutan int4, payload jsonb, produk_id text FK, tanggal date, jumlah int8, status text default 'safe')
--   - public.mutasi_stok (id text PK, urutan int4, payload jsonb, produk_id text FK, tanggal date, jumlah int8, jenis text, catatan text)
--   - public.jamu_meta (id int4 PK, revision int8, settings jsonb, extra jsonb, owner_user_id text, migration_version int4)
--   - public.owner_attempts (bucket text PK, attempts int4, expires int8)
--
-- PERBAIKAN UTAMA:
-- 1. Menghilangkan seluruh DELETE tanpa WHERE (mencegah PostgreSQL error 21000:
--    "DELETE requires a WHERE clause" dari pg_safeupdate).
-- 2. Tidak pernah memakai WHERE TRUE atau TRUNCATE pada alur transaksi normal.
-- 3. Menggunakan INSERT ... ON CONFLICT (id) DO UPDATE (UPSERT), UPDATE ... WHERE id = ...,
--    dan DELETE ... WHERE id = ... yang aman dan idempoten.
-- 4. Menjamin created_at transaksi baru otomatis diisi NOW() oleh database dan
--    urutan memakai sequence otomatis.
-- 5. Menjaga Row Level Security (RLS) aktif pada semua tabel serta membatasi
--    eksekusi RPC jamu_storage ke service_role saja.
-- ============================================================================

create extension if not exists pgcrypto;

-- Pastikan sequence & default kolom transaksi_penjualan tetap aktif tanpa mengubah data lama
create sequence if not exists public.transaksi_penjualan_urutan_seq;

do $$
declare
  v_max_urutan bigint;
begin
  select coalesce(max(urutan), 0) into v_max_urutan from public.transaksi_penjualan;
  perform setval('public.transaksi_penjualan_urutan_seq', greatest(v_max_urutan, 1), v_max_urutan > 0);
end $$;

alter table public.transaksi_penjualan
  alter column urutan set default nextval('public.transaksi_penjualan_urutan_seq');

alter table public.transaksi_penjualan
  alter column created_at set default now();

-- Pastikan indeks pengurutan dan pencarian tersedia
create index if not exists idx_produk_urutan on public.produk(urutan);
create index if not exists idx_transaksi_tanggal_created_at
  on public.transaksi_penjualan(tanggal desc, created_at desc, urutan desc);
create index if not exists idx_stok_harian_tanggal on public.stok_harian(tanggal desc);
create index if not exists idx_mutasi_stok_tanggal on public.mutasi_stok(tanggal desc);

-- Pastikan RLS tetap aktif pada semua tabel
alter table public.produk enable row level security;
alter table public.transaksi_penjualan enable row level security;
alter table public.stok_harian enable row level security;
alter table public.mutasi_stok enable row level security;
alter table public.jamu_meta enable row level security;
alter table public.owner_attempts enable row level security;

-- ============================================================================
-- RPC: public.jamu_storage(operation text, args jsonb)
-- ============================================================================
create or replace function public.jamu_storage(
  operation text,
  args jsonb default '[]'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_meta record;
  v_products jsonb;
  v_sales jsonb;
  v_stocks jsonb;
  v_mutations jsonb;
  v_state jsonb;
  v_state_str text;
  v_expected_rev bigint;
  v_new_rev bigint;
  v_bucket text;
  v_expires bigint;
  v_now bigint;
  v_attempts integer;
  v_item jsonb;
  v_id text;
  v_nomor text;
  v_tanggal date;
  v_status text;
  v_total bigint;
  v_catatan text;
  v_payload jsonb;
  v_prod_id text;
  v_qty bigint;
  v_stock_status text;
  v_jakarta_today date := (now() at time zone 'Asia/Jakarta')::date;
begin
  -- -------------------------------------------------------------------------
  -- 1. READ: Mengembalikan snapshot state dari seluruh tabel tanpa mengubah data
  -- -------------------------------------------------------------------------
  if operation = 'read' then
    select * into v_meta from public.jamu_meta where id = 1;
    if not found then
      return null;
    end if;

    select coalesce(jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'urutan', p.urutan,
        'code', p.kode,
        'kode', p.kode,
        'sku', p.kode,
        'name', p.nama,
        'nama', p.nama,
        'unit', p.satuan,
        'satuan', p.satuan,
        'price', p.harga,
        'harga', p.harga,
        'sell_price', p.harga,
        'buy_price', coalesce((p.payload->>'buy_price')::numeric, 0),
        'stock', coalesce((p.payload->>'stock')::numeric, 0),
        'min_stock', coalesce((p.payload->>'min_stock')::numeric, 2),
        'status', coalesce(p.payload->>'status', case when coalesce((p.payload->>'stock')::numeric, 0) <= coalesce((p.payload->>'min_stock')::numeric, 2) then 'Stok menipis' else 'Stok aman' end),
        'active', p.aktif,
        'aktif', p.aktif,
        'payload', p.payload
      ) order by p.urutan, p.kode
    ), '[]'::jsonb) into v_products
    from public.produk p
    where p.aktif = true;

    select coalesce(jsonb_agg(
      jsonb_build_object(
        'id', t.id,
        'urutan', t.urutan,
        'invoice_no', t.nomor,
        'nomor', t.nomor,
        'number', t.nomor,
        'date', t.tanggal::text,
        'tanggal', t.tanggal::text,
        'created_at', t.created_at,
        'status', t.status,
        'total', t.total,
        'note', t.catatan,
        'notes', t.catatan,
        'catatan', t.catatan,
        'customer_name', coalesce(nullif(t.payload->>'customer_name', ''), nullif(t.catatan, ''), 'Pendapatan jamu'),
        'payment_method', coalesce(nullif(t.payload->>'payment_method', ''), 'Tunai'),
        'items', coalesce(t.payload->'items', '[]'::jsonb),
        'payload', t.payload
      ) order by t.tanggal desc, t.created_at desc, t.urutan desc
    ), '[]'::jsonb) into v_sales
    from public.transaksi_penjualan t;

    select coalesce(jsonb_agg(
      jsonb_build_object(
        'id', s.id,
        'urutan', s.urutan,
        'produk_id', s.produk_id,
        'productId', s.produk_id,
        'tanggal', s.tanggal::text,
        'date', s.tanggal::text,
        'jumlah', s.jumlah,
        'qty', s.jumlah,
        'status', coalesce(s.payload->>'status', case when s.status = 'low' then 'Stok menipis' else 'Stok aman' end),
        'raw_status', s.status,
        'payload', s.payload
      ) order by s.tanggal desc, s.urutan
    ), '[]'::jsonb) into v_stocks
    from public.stok_harian s;

    select coalesce(jsonb_agg(
      jsonb_build_object(
        'id', m.id,
        'urutan', m.urutan,
        'produk_id', m.produk_id,
        'tanggal', m.tanggal::text,
        'jumlah', m.jumlah,
        'jenis', m.jenis,
        'catatan', m.catatan,
        'payload', m.payload
      ) order by m.tanggal desc, m.urutan
    ), '[]'::jsonb) into v_mutations
    from public.mutasi_stok m;

    v_state := jsonb_build_object(
      'schemaVersion', 1,
      'products', v_products,
      'sales', v_sales,
      'transactions', v_sales,
      'dailyStocks', v_stocks,
      'stok_harian', v_stocks,
      'moves', v_mutations,
      'stockMutations', v_mutations,
      'mutasi_stok', v_mutations,
      'settings', v_meta.settings,
      'extra', v_meta.extra
    );

    return jsonb_build_object(
      'revision', v_meta.revision,
      'owner_user_id', v_meta.owner_user_id,
      'data', v_state::text
    );

  -- -------------------------------------------------------------------------
  -- 2. UPSERT_SALE: Tambah / perbarui 1 transaksi secara atomik (tanpa DELETE)
  --    args = [saleJson, expectedRevision]
  -- -------------------------------------------------------------------------
  elsif operation = 'upsert_sale' then
    v_item := case
      when jsonb_typeof(args->0) = 'string' then (args->>0)::jsonb
      else coalesce(args->0, '{}'::jsonb)
    end;
    v_expected_rev := (args->>1)::bigint;

    select * into v_meta from public.jamu_meta where id = 1 for update;
    if not found or v_meta.revision <> v_expected_rev then
      return jsonb_build_object('changes', 0, 'conflict', true);
    end if;

    v_id := nullif(trim(coalesce(v_item->>'id', '')), '');
    if v_id is null then
      v_id := 'trx-' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text || '-' || substr(md5(random()::text), 1, 6);
    end if;

    v_tanggal := coalesce(nullif(substr(coalesce(v_item->>'tanggal', v_item->>'date', ''), 1, 10), '')::date, v_jakarta_today);
    v_nomor := coalesce(
      nullif(trim(coalesce(v_item->>'nomor', v_item->>'invoice_no', v_item->>'number', '')), ''),
      'TRX-' || to_char(v_tanggal, 'YYYYMMDD') || '-' || upper(substr(md5(v_id || clock_timestamp()::text), 1, 6))
    );
    v_status := case
      when lower(coalesce(v_item->>'status', '')) in ('batal', 'dibatalkan', 'cancelled', 'void') then 'cancelled'
      else 'valid'
    end;
    v_total := greatest(0, round(coalesce((v_item->>'total')::numeric, 0))::bigint);
    v_catatan := coalesce(trim(coalesce(v_item->>'catatan', v_item->>'notes', v_item->>'note', v_item->>'customer_name', '')), '');
    v_payload := coalesce(v_item->'payload', '{}'::jsonb) || jsonb_build_object(
      'customer_name', coalesce(nullif(trim(coalesce(v_item->>'customer_name', '')), ''), nullif(v_catatan, ''), 'Pendapatan jamu'),
      'payment_method', coalesce(nullif(trim(coalesce(v_item->>'payment_method', '')), ''), 'Tunai'),
      'items', coalesce(v_item->'items', coalesce(v_item->'payload'->'items', '[]'::jsonb))
    );

    insert into public.transaksi_penjualan (id, nomor, tanggal, status, total, catatan, payload)
    values (v_id, v_nomor, v_tanggal, v_status, v_total, v_catatan, v_payload)
    on conflict (id) do update set
      nomor = excluded.nomor,
      tanggal = excluded.tanggal,
      status = excluded.status,
      total = excluded.total,
      catatan = excluded.catatan,
      payload = excluded.payload;

    update public.jamu_meta
      set revision = v_meta.revision + 1
      where id = 1
      returning revision into v_new_rev;

    return jsonb_build_object('changes', 1, 'id', v_id, 'revision', v_new_rev);

  -- -------------------------------------------------------------------------
  -- 3. UPDATE_SALE: Ubah 1 transaksi spesifik dengan WHERE id = v_id
  --    args = [salePatchJson, expectedRevision]
  -- -------------------------------------------------------------------------
  elsif operation = 'update_sale' then
    v_item := case
      when jsonb_typeof(args->0) = 'string' then (args->>0)::jsonb
      else coalesce(args->0, '{}'::jsonb)
    end;
    v_expected_rev := (args->>1)::bigint;
    v_id := nullif(trim(coalesce(v_item->>'id', '')), '');

    if v_id is null then
      raise exception 'ID transaksi wajib diisi untuk operasi update_sale.';
    end if;

    select * into v_meta from public.jamu_meta where id = 1 for update;
    if not found or v_meta.revision <> v_expected_rev then
      return jsonb_build_object('changes', 0, 'conflict', true);
    end if;

    v_status := case
      when v_item ? 'status' then
        case
          when lower(coalesce(v_item->>'status', '')) in ('batal', 'dibatalkan', 'cancelled', 'void') then 'cancelled'
          else 'valid'
        end
      else null
    end;

    update public.transaksi_penjualan
    set
      tanggal = coalesce(nullif(substr(coalesce(v_item->>'tanggal', v_item->>'date', ''), 1, 10), '')::date, tanggal),
      total = case when v_item ? 'total' then greatest(0, round((v_item->>'total')::numeric)::bigint) else total end,
      status = coalesce(v_status, status),
      catatan = case
        when (v_item ? 'catatan') or (v_item ? 'notes') or (v_item ? 'note') then
          coalesce(trim(coalesce(v_item->>'catatan', v_item->>'notes', v_item->>'note', '')), '')
        else catatan
      end,
      payload = coalesce(payload, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
        'customer_name', nullif(trim(coalesce(v_item->>'customer_name', '')), ''),
        'payment_method', nullif(trim(coalesce(v_item->>'payment_method', '')), ''),
        'cancellation_reason', nullif(trim(coalesce(v_item->>'cancellation_reason', v_item->>'alasan', '')), ''),
        'cancelled_at', case when v_status = 'cancelled' then now()::text else null end
      ))
    where id = v_id;

    if not found then
      raise exception 'Transaksi dengan id % tidak ditemukan.', v_id;
    end if;

    update public.jamu_meta
      set revision = v_meta.revision + 1
      where id = 1
      returning revision into v_new_rev;

    return jsonb_build_object('changes', 1, 'id', v_id, 'revision', v_new_rev);

  -- -------------------------------------------------------------------------
  -- 4. DELETE_SALE: Hapus 1 transaksi spesifik dengan WHERE id = v_id
  --    args = [saleId, expectedRevision]
  -- -------------------------------------------------------------------------
  elsif operation = 'delete_sale' then
    v_id := nullif(trim(coalesce(args->>0, '')), '');
    v_expected_rev := (args->>1)::bigint;

    if v_id is null then
      raise exception 'ID transaksi wajib diisi untuk operasi delete_sale.';
    end if;

    select * into v_meta from public.jamu_meta where id = 1 for update;
    if not found or v_meta.revision <> v_expected_rev then
      return jsonb_build_object('changes', 0, 'conflict', true);
    end if;

    delete from public.transaksi_penjualan
    where id = v_id;

    if not found then
      raise exception 'Transaksi dengan id % tidak ditemukan.', v_id;
    end if;

    update public.jamu_meta
      set revision = v_meta.revision + 1
      where id = 1
      returning revision into v_new_rev;

    return jsonb_build_object('changes', 1, 'deleted_id', v_id, 'revision', v_new_rev);

  -- -------------------------------------------------------------------------
  -- 5. UPSERT_STOCK: Perbarui stok harian & produk secara aman tanpa menghapus transaksi
  --    args = [stockPayloadJson, expectedRevision]
  -- -------------------------------------------------------------------------
  elsif operation = 'upsert_stock' then
    v_state := case
      when jsonb_typeof(args->0) = 'string' then (args->>0)::jsonb
      else coalesce(args->0, '{}'::jsonb)
    end;
    v_expected_rev := (args->>1)::bigint;

    select * into v_meta from public.jamu_meta where id = 1 for update;
    if not found or v_meta.revision <> v_expected_rev then
      return jsonb_build_object('changes', 0, 'conflict', true);
    end if;

    if v_state ? 'dailyStocks' and jsonb_typeof(v_state->'dailyStocks') = 'array' then
      for v_item in select value from jsonb_array_elements(v_state->'dailyStocks') loop
        v_prod_id := nullif(trim(coalesce(v_item->>'produk_id', v_item->>'productId', '')), '');
        v_tanggal := coalesce(nullif(substr(coalesce(v_item->>'tanggal', v_item->>'date', ''), 1, 10), '')::date, v_jakarta_today);
        if v_prod_id is not null then
          v_qty := greatest(0, round(coalesce((v_item->>'jumlah')::numeric, (v_item->>'qty')::numeric, (v_item->>'stock')::numeric, 0))::bigint);
          v_stock_status := case
            when lower(coalesce(v_item->>'status', '')) in ('low', 'stok menipis', 'stok tipis') then 'low'
            else 'safe'
          end;
          v_payload := coalesce(v_item->'payload', '{}'::jsonb) || jsonb_build_object(
            'stock', v_qty,
            'status', case when v_stock_status = 'low' then 'Stok menipis' else 'Stok aman' end
          );

          insert into public.stok_harian (id, urutan, produk_id, tanggal, jumlah, status, payload)
          values (
            coalesce(nullif(trim(coalesce(v_item->>'id', '')), ''), 'stock-' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text || '-' || v_prod_id),
            coalesce((v_item->>'urutan')::integer, 1),
            v_prod_id,
            v_tanggal,
            v_qty,
            v_stock_status,
            v_payload
          )
          on conflict (produk_id, tanggal) do update set
            urutan = excluded.urutan,
            jumlah = excluded.jumlah,
            status = excluded.status,
            payload = excluded.payload;

          update public.produk
          set payload = coalesce(payload, '{}'::jsonb) || jsonb_build_object(
            'stock', v_qty,
            'status', case when v_stock_status = 'low' then 'Stok menipis' else 'Stok aman' end,
            'last_updated', v_tanggal::text
          )
          where id = v_prod_id;
        end if;
      end loop;
    end if;

    update public.jamu_meta
      set revision = v_meta.revision + 1
      where id = 1
      returning revision into v_new_rev;

    return jsonb_build_object('changes', 1, 'revision', v_new_rev);

  -- -------------------------------------------------------------------------
  -- 6. UPSERT_PRODUCT: Tambah / ubah produk spesifik
  --    args = [productJson, expectedRevision]
  -- -------------------------------------------------------------------------
  elsif operation = 'upsert_product' then
    v_item := case
      when jsonb_typeof(args->0) = 'string' then (args->>0)::jsonb
      else coalesce(args->0, '{}'::jsonb)
    end;
    v_expected_rev := (args->>1)::bigint;

    select * into v_meta from public.jamu_meta where id = 1 for update;
    if not found or v_meta.revision <> v_expected_rev then
      return jsonb_build_object('changes', 0, 'conflict', true);
    end if;

    v_id := coalesce(nullif(trim(coalesce(v_item->>'id', '')), ''), 'prod-' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text);

    insert into public.produk (id, urutan, kode, nama, satuan, harga, aktif, payload)
    values (
      v_id,
      coalesce((v_item->>'urutan')::integer, 0),
      coalesce(nullif(trim(coalesce(v_item->>'kode', v_item->>'code', v_item->>'sku', '')), ''), 'JH'),
      coalesce(nullif(trim(coalesce(v_item->>'nama', v_item->>'name', '')), ''), 'Produk'),
      coalesce(nullif(trim(coalesce(v_item->>'satuan', v_item->>'unit', '')), ''), 'BOTOL'),
      greatest(0, round(coalesce((v_item->>'harga')::numeric, (v_item->>'price')::numeric, (v_item->>'sell_price')::numeric, 0))::bigint),
      coalesce((v_item->>'aktif')::boolean, (v_item->>'active')::boolean, true),
      coalesce(v_item->'payload', '{}'::jsonb) || jsonb_build_object(
        'stock', greatest(0, coalesce((v_item->>'stock')::numeric, (v_item->'payload'->>'stock')::numeric, 0)),
        'buy_price', greatest(0, coalesce((v_item->>'buy_price')::numeric, (v_item->'payload'->>'buy_price')::numeric, 0)),
        'min_stock', greatest(0, coalesce((v_item->>'min_stock')::numeric, (v_item->'payload'->>'min_stock')::numeric, 2))
      )
    )
    on conflict (id) do update set
      urutan = excluded.urutan,
      kode = excluded.kode,
      nama = excluded.nama,
      satuan = excluded.satuan,
      harga = excluded.harga,
      aktif = excluded.aktif,
      payload = excluded.payload;

    update public.jamu_meta
      set revision = v_meta.revision + 1
      where id = 1
      returning revision into v_new_rev;

    return jsonb_build_object('changes', 1, 'id', v_id, 'revision', v_new_rev);

  -- -------------------------------------------------------------------------
  -- 7. UPDATE: Sinkronisasi penuh yang aman (UPSERT only, TANPA DELETE tanpa WHERE)
  --    args = [nextStateJsonStr, ownerCode, expectedRevision]
  -- -------------------------------------------------------------------------
  elsif operation = 'update' then
    v_state_str := args->>0;
    v_expected_rev := (args->>2)::bigint;

    select * into v_meta from public.jamu_meta where id = 1 for update;
    if not found or v_meta.revision <> v_expected_rev then
      return jsonb_build_object('changes', 0);
    end if;

    v_state := v_state_str::jsonb;

    update public.jamu_meta
      set revision = v_meta.revision + 1,
          settings = coalesce(v_state->'settings', v_meta.settings),
          extra = coalesce(v_state->'extra', v_meta.extra),
          migration_version = greatest(coalesce(v_meta.migration_version, 2), 3)
      where id = 1;

    -- Upsert produk (tanpa menghapus data lama)
    if v_state ? 'products' and jsonb_typeof(v_state->'products') = 'array' then
      for v_item in select value from jsonb_array_elements(v_state->'products') loop
        insert into public.produk (id, urutan, kode, nama, satuan, harga, aktif, payload)
        values (
          coalesce(nullif(trim(coalesce(v_item->>'id', '')), ''), gen_random_uuid()::text),
          coalesce((v_item->>'urutan')::integer, 0),
          coalesce(nullif(trim(coalesce(v_item->>'kode', v_item->>'code', v_item->>'sku', '')), ''), 'JH'),
          coalesce(nullif(trim(coalesce(v_item->>'nama', v_item->>'name', '')), ''), 'Produk'),
          coalesce(nullif(trim(coalesce(v_item->>'satuan', v_item->>'unit', '')), ''), 'BOTOL'),
          greatest(0, round(coalesce((v_item->>'harga')::numeric, (v_item->>'price')::numeric, (v_item->>'sell_price')::numeric, 0))::bigint),
          coalesce((v_item->>'aktif')::boolean, (v_item->>'active')::boolean, true),
          coalesce(v_item->'payload', '{}'::jsonb)
        )
        on conflict (id) do update set
          urutan = excluded.urutan,
          kode = excluded.kode,
          nama = excluded.nama,
          satuan = excluded.satuan,
          harga = excluded.harga,
          aktif = excluded.aktif,
          payload = excluded.payload;
      end loop;
    end if;

    -- Upsert transaksi penjualan (tanpa DELETE, created_at otomatis oleh DB)
    if v_state ? 'transactions' or v_state ? 'sales' then
      for v_item in select value from jsonb_array_elements(coalesce(v_state->'transactions', v_state->'sales')) loop
        v_tanggal := coalesce(nullif(substr(coalesce(v_item->>'tanggal', v_item->>'date', ''), 1, 10), '')::date, v_jakarta_today);
        v_status := case
          when lower(coalesce(v_item->>'status', '')) in ('batal', 'dibatalkan', 'cancelled', 'void') then 'cancelled'
          else 'valid'
        end;
        v_catatan := coalesce(trim(coalesce(v_item->>'catatan', v_item->>'notes', v_item->>'note', v_item->>'customer_name', '')), '');
        v_total := greatest(0, round(coalesce((v_item->>'total')::numeric, 0))::bigint);

        if coalesce((v_item->>'urutan')::integer, 0) > 0 then
          insert into public.transaksi_penjualan (id, urutan, nomor, tanggal, status, total, catatan, payload)
          values (
            coalesce(nullif(trim(coalesce(v_item->>'id', '')), ''), gen_random_uuid()::text),
            (v_item->>'urutan')::integer,
            coalesce(nullif(trim(coalesce(v_item->>'nomor', v_item->>'invoice_no', v_item->>'number', '')), ''), 'TRX-' || to_char(v_tanggal, 'YYYYMMDD') || '-' || upper(substr(md5(random()::text), 1, 6))),
            v_tanggal,
            v_status,
            v_total,
            v_catatan,
            coalesce(v_item->'payload', '{}'::jsonb)
          )
          on conflict (id) do update set
            nomor = excluded.nomor,
            tanggal = excluded.tanggal,
            status = excluded.status,
            total = excluded.total,
            catatan = excluded.catatan,
            payload = excluded.payload;
        else
          insert into public.transaksi_penjualan (id, nomor, tanggal, status, total, catatan, payload)
          values (
            coalesce(nullif(trim(coalesce(v_item->>'id', '')), ''), gen_random_uuid()::text),
            coalesce(nullif(trim(coalesce(v_item->>'nomor', v_item->>'invoice_no', v_item->>'number', '')), ''), 'TRX-' || to_char(v_tanggal, 'YYYYMMDD') || '-' || upper(substr(md5(random()::text), 1, 6))),
            v_tanggal,
            v_status,
            v_total,
            v_catatan,
            coalesce(v_item->'payload', '{}'::jsonb)
          )
          on conflict (id) do update set
            nomor = excluded.nomor,
            tanggal = excluded.tanggal,
            status = excluded.status,
            total = excluded.total,
            catatan = excluded.catatan,
            payload = excluded.payload;
        end if;
      end loop;
    end if;

    -- Upsert stok harian (tanpa menghapus riwayat stok tanggal lain)
    if v_state ? 'dailyStocks' or v_state ? 'stok_harian' or v_state ? 'stockEntries' then
      for v_item in select value from jsonb_array_elements(coalesce(v_state->'dailyStocks', v_state->'stok_harian', v_state->'stockEntries')) loop
        v_prod_id := nullif(trim(coalesce(v_item->>'produk_id', v_item->>'productId', '')), '');
        v_tanggal := nullif(substr(coalesce(v_item->>'tanggal', v_item->>'date', ''), 1, 10), '')::date;
        if v_prod_id is not null and v_tanggal is not null then
          v_qty := greatest(0, round(coalesce((v_item->>'jumlah')::numeric, (v_item->>'qty')::numeric, (v_item->>'stock')::numeric, 0))::bigint);
          v_stock_status := case
            when lower(coalesce(v_item->>'status', '')) in ('low', 'stok menipis', 'stok tipis') then 'low'
            else 'safe'
          end;

          insert into public.stok_harian (id, urutan, produk_id, tanggal, jumlah, status, payload)
          values (
            coalesce(nullif(trim(coalesce(v_item->>'id', '')), ''), gen_random_uuid()::text),
            coalesce((v_item->>'urutan')::integer, 1),
            v_prod_id,
            v_tanggal,
            v_qty,
            v_stock_status,
            coalesce(v_item->'payload', '{}'::jsonb)
          )
          on conflict (produk_id, tanggal) do update set
            urutan = excluded.urutan,
            jumlah = excluded.jumlah,
            status = excluded.status,
            payload = excluded.payload;
        end if;
      end loop;
    end if;

    return jsonb_build_object('changes', 1);

  -- -------------------------------------------------------------------------
  -- 8. INSERT: Inisialisasi hanya bila metadata belum ada (preserve data lama)
  -- -------------------------------------------------------------------------
  elsif operation = 'insert' then
    v_state_str := args->>0;
    v_state := v_state_str::jsonb;

    insert into public.jamu_meta (id, revision, settings, extra, migration_version)
    values (1, 1, coalesce(v_state->'settings', '{}'::jsonb), coalesce(v_state->'extra', '{}'::jsonb), 3)
    on conflict (id) do nothing;

    return jsonb_build_object('changes', 1);

  -- -------------------------------------------------------------------------
  -- 9. ATTEMPT: Rate limit login pemilik
  -- -------------------------------------------------------------------------
  elsif operation = 'attempt' then
    v_bucket := args->>0;
    v_expires := (args->>1)::bigint;

    insert into public.owner_attempts (bucket, attempts, expires)
    values (v_bucket, 1, v_expires)
    on conflict (bucket) do update set
      attempts = case
        when public.owner_attempts.expires < (extract(epoch from now()) * 1000)::bigint then 1
        else public.owner_attempts.attempts + 1
      end,
      expires = excluded.expires
    returning attempts into v_attempts;

    return jsonb_build_object('attempts', v_attempts);

  -- -------------------------------------------------------------------------
  -- 10. CLEANUP: Hapus percobaan kadaluarsa (selalu menggunakan WHERE)
  -- -------------------------------------------------------------------------
  elsif operation = 'cleanup' then
    v_bucket := args->>0;
    v_now := (args->>1)::bigint;

    delete from public.owner_attempts
    where bucket = v_bucket or expires < v_now;

    return jsonb_build_object('changes', 1);

  else
    raise exception 'Operasi RPC tidak dikenal: %', operation;
  end if;
end;
$$;

-- Catat versi migrasi 3 pada jamu_meta bila baris id=1 sudah ada (tanpa menghapus data)
update public.jamu_meta
set migration_version = 3
where id = 1 and coalesce(migration_version, 0) < 3;

-- Batasi eksekusi RPC hanya untuk service_role (backend / Cloudflare Pages Functions)
revoke all on function public.jamu_storage(text, jsonb) from public, anon, authenticated;
grant execute on function public.jamu_storage(text, jsonb) to service_role;
