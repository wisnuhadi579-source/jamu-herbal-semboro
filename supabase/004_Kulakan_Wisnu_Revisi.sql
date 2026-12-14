-- ============================================================================
-- Migrasi 004 Revisi: Modul Kulakan Wisnu (Independent Procurement & Bill Tracking)
-- ============================================================================
-- Ketentuan Master Lock Permanen (15 Varian Produk):
--   H: 31000, KS: 31000, SS: 31000, SP: 28000, M: 23000, K: 23000,
--   O: 23000, P: 23000, B: 23000, HJ: 23000, PB: 23000, PLS: 23000,
--   DRT: 23000, KCM: 23000, ML: 90000
--   Total 1 unit per produk = Rp441.000.
--
-- Sepenuhnya independen dari tabel penjualan existing:
--   - public.kulakan_wisnu (header transaksi kulakan & status pembayaran)
--   - public.kulakan_wisnu_items (detail item kulakan dengan price snapshot)
--
-- Menjaga RLS aktif dan membatasi akses langsung hanya untuk service_role.
-- ============================================================================

create extension if not exists pgcrypto;

-- 1. Header Kulakan Wisnu
create table if not exists public.kulakan_wisnu (
  id text primary key,
  tanggal date not null default (now() at time zone 'Asia/Jakarta')::date,
  total_jumlah bigint not null default 0 check (total_jumlah >= 0),
  total_harga bigint not null default 0 check (total_harga >= 0),
  status text not null default 'unpaid' check (status in ('unpaid', 'paid')),
  created_at timestamptz not null default now(),
  paid_at timestamptz
);

-- 2. Detail Item Kulakan Wisnu
create table if not exists public.kulakan_wisnu_items (
  id text primary key,
  kulakan_id text not null references public.kulakan_wisnu(id) on delete cascade,
  kode_produk text not null check (kode_produk in (
    'H', 'KS', 'SS', 'SP', 'M', 'K', 'O', 'P', 'B', 'HJ', 'PB', 'PLS', 'DRT', 'KCM', 'ML'
  )),
  jumlah bigint not null default 0 check (jumlah >= 0),
  harga_satuan bigint not null default 0 check (harga_satuan >= 0),
  subtotal bigint not null default 0 check (subtotal >= 0)
);

-- Indeks performa
create index if not exists idx_kulakan_wisnu_tanggal on public.kulakan_wisnu(tanggal desc, created_at desc);
create index if not exists idx_kulakan_wisnu_status on public.kulakan_wisnu(status);
create index if not exists idx_kulakan_items_kulakan_id on public.kulakan_wisnu_items(kulakan_id);

-- RLS Aktif
alter table public.kulakan_wisnu enable row level security;
alter table public.kulakan_wisnu_items enable row level security;

-- Kebijakan RLS (hanya backend service_role / fungsi definer yang dapat mengakses)
drop policy if exists "Deny direct public access on kulakan_wisnu" on public.kulakan_wisnu;
create policy "Deny direct public access on kulakan_wisnu" on public.kulakan_wisnu
  for all using (false) with check (false);

drop policy if exists "Deny direct public access on kulakan_wisnu_items" on public.kulakan_wisnu_items;
create policy "Deny direct public access on kulakan_wisnu_items" on public.kulakan_wisnu_items
  for all using (false) with check (false);

-- ============================================================================
-- RPC: public.kulakan_wisnu_storage(operation text, args jsonb)
-- ============================================================================
create or replace function public.kulakan_wisnu_storage(
  operation text,
  args jsonb default '{}'::jsonb
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_kulakan_id text;
  v_tanggal date;
  v_items jsonb;
  v_item jsonb;
  v_code text;
  v_raw_qty text;
  v_qty_numeric numeric;
  v_qty bigint;
  v_master_price bigint;
  v_provided_price bigint;
  v_subtotal bigint;
  v_total_jumlah bigint := 0;
  v_total_harga bigint := 0;
  v_item_id text;
  v_existing record;
  v_existing_items jsonb;
  v_result jsonb;
  v_jakarta_today date := (now() at time zone 'Asia/Jakarta')::date;
begin
  -- -------------------------------------------------------------------------
  -- 1. READ: Ambil seluruh riwayat kulakan beserta item detailnya
  -- -------------------------------------------------------------------------
  if operation = 'read' then
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'id', k.id,
        'tanggal', k.tanggal::text,
        'total_jumlah', k.total_jumlah,
        'total_harga', k.total_harga,
        'status', k.status,
        'created_at', k.created_at,
        'paid_at', k.paid_at,
        'items', (
          select coalesce(jsonb_agg(
            jsonb_build_object(
              'id', i.id,
              'kulakan_id', i.kulakan_id,
              'kode_produk', i.kode_produk,
              'jumlah', i.jumlah,
              'harga_satuan', i.harga_satuan,
              'subtotal', i.subtotal
            ) order by i.kode_produk
          ), '[]'::jsonb)
          from public.kulakan_wisnu_items i
          where i.kulakan_id = k.id
        )
      ) order by k.tanggal desc, k.created_at desc
    ), '[]'::jsonb) into v_result
    from public.kulakan_wisnu k;

    return jsonb_build_object('success', true, 'kulakan', v_result);

  -- -------------------------------------------------------------------------
  -- 2. CREATE: Simpan transaksi kulakan baru & item detailnya secara atomik
  -- -------------------------------------------------------------------------
  elsif operation = 'create' then
    v_kulakan_id := nullif(trim(coalesce(args->>'id', '')), '');
    if v_kulakan_id is null then
      v_kulakan_id := 'kul-' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text || '-' || substr(md5(random()::text), 1, 6);
    end if;

    v_tanggal := coalesce(nullif(substr(coalesce(args->>'tanggal', ''), 1, 10), '')::date, v_jakarta_today);
    v_items := coalesce(args->'items', '[]'::jsonb);

    if jsonb_typeof(v_items) != 'array' or jsonb_array_length(v_items) = 0 then
      raise exception 'Transaksi kulakan kosong: minimal satu produk dengan jumlah > 0 harus diisi.';
    end if;

    -- Hitung dan validasi kuantitas, kode produk, dan harga master
    for v_item in select value from jsonb_array_elements(v_items) loop
      v_raw_qty := coalesce(v_item->>'jumlah', v_item->>'qty');
      if v_raw_qty is null or trim(v_raw_qty) = '' then
        v_qty_numeric := 0;
      else
        begin
          v_qty_numeric := v_raw_qty::numeric;
        exception when others then
          raise exception 'Jumlah kulakan harus berupa bilangan bulat: %', v_raw_qty;
        end;
      end if;

      if v_qty_numeric < 0 then
        raise exception 'Jumlah kulakan tidak boleh negatif: %', v_qty_numeric;
      end if;

      if (v_qty_numeric % 1) != 0 then
        raise exception 'Jumlah kulakan harus berupa bilangan bulat: %', v_raw_qty;
      end if;

      v_qty := v_qty_numeric::bigint;

      if v_qty > 0 then
        v_code := upper(trim(coalesce(v_item->>'kode_produk', v_item->>'code', '')));

        -- Master lock harga satuan permanen
        v_master_price := case v_code
          when 'H' then 31000
          when 'KS' then 31000
          when 'SS' then 31000
          when 'SP' then 28000
          when 'M' then 23000
          when 'K' then 23000
          when 'O' then 23000
          when 'P' then 23000
          when 'B' then 23000
          when 'HJ' then 23000
          when 'PB' then 23000
          when 'PLS' then 23000
          when 'DRT' then 23000
          when 'KCM' then 23000
          when 'ML' then 90000
          else null
        end;

        if v_master_price is null then
          raise exception 'Kode produk kulakan tidak dikenal: %', v_code;
        end if;

        -- Validasi harga satuan apabila disertakan oleh caller
        if (v_item ? 'harga_satuan' and (v_item->>'harga_satuan') is not null) or
           (v_item ? 'price' and (v_item->>'price') is not null) then
          v_provided_price := round(coalesce((v_item->>'harga_satuan')::numeric, (v_item->>'price')::numeric, 0))::bigint;
          if v_provided_price != v_master_price then
            raise exception 'Harga satuan untuk produk % tidak sesuai master: % (seharusnya %)', v_code, v_provided_price, v_master_price;
          end if;
        end if;

        v_subtotal := v_qty * v_master_price;
        v_total_jumlah := v_total_jumlah + v_qty;
        v_total_harga := v_total_harga + v_subtotal;
      end if;
    end loop;

    if v_total_jumlah <= 0 then
      raise exception 'Transaksi kulakan kosong: minimal satu produk dengan jumlah > 0 harus diisi.';
    end if;

    -- Cek idempotensi: apakah ID transaksi ini sudah ada sebelumnya?
    select * into v_existing from public.kulakan_wisnu where id = v_kulakan_id;
    if found then
      -- Periksa apakah konten transaksi sama persis (idempotent retry)
      if v_existing.tanggal = v_tanggal and
         v_existing.total_jumlah = v_total_jumlah and
         v_existing.total_harga = v_total_harga then
        return jsonb_build_object(
          'success', true,
          'id', v_kulakan_id,
          'total_jumlah', v_existing.total_jumlah,
          'total_harga', v_existing.total_harga,
          'status', v_existing.status,
          'already_exists', true
        );
      else
        raise exception 'ID transaksi % sudah ada dengan rincian transaksi berbeda.', v_kulakan_id;
      end if;
    end if;

    -- Insert Header Baru
    insert into public.kulakan_wisnu (id, tanggal, total_jumlah, total_harga, status, created_at)
    values (v_kulakan_id, v_tanggal, v_total_jumlah, v_total_harga, 'unpaid', now());

    -- Insert Items
    for v_item in select value from jsonb_array_elements(v_items) loop
      v_qty := round(coalesce((v_item->>'jumlah')::numeric, (v_item->>'qty')::numeric, 0))::bigint;
      if v_qty > 0 then
        v_code := upper(trim(coalesce(v_item->>'kode_produk', v_item->>'code', '')));
        v_master_price := case v_code
          when 'H' then 31000
          when 'KS' then 31000
          when 'SS' then 31000
          when 'SP' then 28000
          when 'M' then 23000
          when 'K' then 23000
          when 'O' then 23000
          when 'P' then 23000
          when 'B' then 23000
          when 'HJ' then 23000
          when 'PB' then 23000
          when 'PLS' then 23000
          when 'DRT' then 23000
          when 'KCM' then 23000
          when 'ML' then 90000
        end;
        v_subtotal := v_qty * v_master_price;
        v_item_id := 'item-' || floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text || '-' || substr(md5(random()::text), 1, 4);

        insert into public.kulakan_wisnu_items (id, kulakan_id, kode_produk, jumlah, harga_satuan, subtotal)
        values (v_item_id, v_kulakan_id, v_code, v_qty, v_master_price, v_subtotal);
      end if;
    end loop;

    return jsonb_build_object(
      'success', true,
      'id', v_kulakan_id,
      'total_jumlah', v_total_jumlah,
      'total_harga', v_total_harga,
      'status', 'unpaid',
      'already_exists', false
    );

  -- -------------------------------------------------------------------------
  -- 3. PAY: Lunasi transaksi kulakan spesifik secara atomik (Idempotent)
  -- -------------------------------------------------------------------------
  elsif operation = 'pay' then
    v_kulakan_id := nullif(trim(coalesce(args->>'id', '')), '');
    if v_kulakan_id is null then
      raise exception 'ID kulakan wajib diisi untuk pembayaran.';
    end if;

    select * into v_existing from public.kulakan_wisnu where id = v_kulakan_id;
    if not found then
      raise exception 'Transaksi kulakan % tidak ditemukan.', v_kulakan_id;
    end if;

    -- Jika sudah berstatus paid, kembalikan already_paid=true tanpa mengubah tagihan
    if v_existing.status = 'paid' then
      return jsonb_build_object(
        'success', true,
        'id', v_existing.id,
        'status', 'paid',
        'already_paid', true,
        'paid_at', v_existing.paid_at
      );
    end if;

    -- Update status menjadi paid
    update public.kulakan_wisnu
    set status = 'paid',
        paid_at = now()
    where id = v_kulakan_id
      and status = 'unpaid';

    return jsonb_build_object(
      'success', true,
      'id', v_kulakan_id,
      'status', 'paid',
      'already_paid', false,
      'paid_at', now()
    );

  else
    raise exception 'Operasi RPC Kulakan Wisnu tidak dikenal: %', operation;
  end if;
end;
$$;

-- Hak akses eksekusi RPC hanya untuk service_role
revoke all on function public.kulakan_wisnu_storage(text, jsonb) from public, anon, authenticated;
grant execute on function public.kulakan_wisnu_storage(text, jsonb) to service_role;
