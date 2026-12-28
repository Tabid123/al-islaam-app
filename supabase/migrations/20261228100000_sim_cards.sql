-- SIM Cards (ported from Awdheegle, single-tenant adaptation for Al-Islaam).
-- Catalog + orders, payment providers opt-in via enabled_for_sim_cards.
-- prefix_code may hold a comma list, e.g. '61,77' (main checkout already
-- parses comma/space separated prefixes in PaymentProviders).

alter table public.payment_providers_config
  add column if not exists enabled_for_sim_cards boolean not null default false;

create table if not exists public.sim_cards_catalog (
  id uuid primary key default gen_random_uuid(),
  name text,
  sim_type text not null default 'STANDARD',
  number text not null,
  features text not null default '',
  popular boolean not null default false,
  is_active boolean not null default true,
  providers jsonb not null default '[]'::jsonb,
  sort_order integer not null default 0,
  sold_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sim_cards_catalog_sort_idx
  on public.sim_cards_catalog (is_active, sort_order);

create table if not exists public.sim_card_orders (
  id uuid primary key default gen_random_uuid(),
  catalog_id uuid references public.sim_cards_catalog(id) on delete set null,
  user_id uuid,
  full_name text not null,
  mother_name text not null,
  guarantor_phone text not null,
  date_of_birth date,
  sim_provider text,
  sim_number text not null,
  sim_type text,
  price numeric(14,2) not null default 0 check (price >= 0),
  payment_provider text,
  payment_phone text,
  payment_status text not null default 'pending',
  order_status text not null default 'new',
  waafipay_transaction_id text,
  waafipay_reference_id text,
  waafipay_response jsonb,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sim_card_orders_created_idx
  on public.sim_card_orders (created_at desc);
create index if not exists sim_card_orders_catalog_idx
  on public.sim_card_orders (catalog_id);

alter table public.sim_cards_catalog enable row level security;
alter table public.sim_card_orders enable row level security;

revoke all on public.sim_cards_catalog from public, anon, authenticated;
revoke all on public.sim_card_orders from public, anon, authenticated;
grant select on public.sim_cards_catalog to anon, authenticated;
grant insert, update, delete on public.sim_cards_catalog to authenticated;
grant insert on public.sim_card_orders to anon, authenticated;
grant select, update, delete on public.sim_card_orders to authenticated;
grant all on public.sim_cards_catalog to service_role;
grant all on public.sim_card_orders to service_role;

-- Catalog: customers see active SIMs; admins (user_roles admin/super_admin
-- via public.is_admin()) see and manage everything.
drop policy if exists sim_catalog_read on public.sim_cards_catalog;
create policy sim_catalog_read on public.sim_cards_catalog
  for select using (is_active or public.is_admin());
drop policy if exists sim_catalog_insert on public.sim_cards_catalog;
create policy sim_catalog_insert on public.sim_cards_catalog
  for insert to authenticated with check (public.is_admin());
drop policy if exists sim_catalog_update on public.sim_cards_catalog;
create policy sim_catalog_update on public.sim_cards_catalog
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists sim_catalog_delete on public.sim_cards_catalog;
create policy sim_catalog_delete on public.sim_cards_catalog
  for delete to authenticated using (public.is_admin());

-- Orders: customers may only create a fresh pending order (never a fake
-- paid one); order details (names, DOB, guarantor) are admin-only. The
-- waafipay-simcard-payment edge function uses service_role.
drop policy if exists sim_orders_insert on public.sim_card_orders;
create policy sim_orders_insert on public.sim_card_orders
  for insert with check (payment_status = 'pending' and order_status = 'new');
drop policy if exists sim_orders_read on public.sim_card_orders;
create policy sim_orders_read on public.sim_card_orders
  for select to authenticated using (public.is_admin());
drop policy if exists sim_orders_update on public.sim_card_orders;
create policy sim_orders_update on public.sim_card_orders
  for update to authenticated using (public.is_admin()) with check (public.is_admin());
drop policy if exists sim_orders_delete on public.sim_card_orders;
create policy sim_orders_delete on public.sim_card_orders
  for delete to authenticated using (public.is_admin());

drop trigger if exists trg_updated_at_sim_cards_catalog on public.sim_cards_catalog;
create trigger trg_updated_at_sim_cards_catalog
  before update on public.sim_cards_catalog
  for each row execute function public.update_updated_at_column();
drop trigger if exists trg_updated_at_sim_card_orders on public.sim_card_orders;
create trigger trg_updated_at_sim_card_orders
  before update on public.sim_card_orders
  for each row execute function public.update_updated_at_column();

-- Realtime for the customer catalog list.
do $$ begin
  if not exists (select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public'
      and tablename = 'sim_cards_catalog') then
    alter publication supabase_realtime add table public.sim_cards_catalog;
  end if;
end $$;

-- Enable Hormuud/EVC (61,77) and eDahab (62,65) for SIM checkout.
-- Guarded: prefix_code is only widened when it is empty or still the single
-- first prefix, so an admin-customised value is never overwritten.
update public.payment_providers_config
set enabled_for_sim_cards = true,
    prefix_code = case
      when prefix_code is null or btrim(prefix_code) = '' or btrim(prefix_code) = '61'
        then '61,77'
      else prefix_code
    end
where lower(provider_name) like '%hormuud%'
   or lower(provider_name) like '%evc%';

update public.payment_providers_config
set enabled_for_sim_cards = true,
    prefix_code = case
      when prefix_code is null or btrim(prefix_code) = '' or btrim(prefix_code) = '62'
        then '62,65'
      else prefix_code
    end
where lower(provider_name) like '%edahab%'
   or lower(provider_name) like '%e-dahab%'
   or lower(provider_name) like '%e dahab%';
