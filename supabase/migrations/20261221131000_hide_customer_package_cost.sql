-- Persist customer visibility per package; leave accounting costs intact.
-- Mirrors Riyokaab_App 20261008113652_hide_customer_package_cost, adapted to
-- Al-Islaam's al_catalog RPC, which exposes cost_price as comparison_price
-- (the crossed-out price on customer package cards).
ALTER TABLE public.data_packages_config
  ADD COLUMN IF NOT EXISTS hide_cost_price boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.data_packages_config.hide_cost_price IS
  'Hide the crossed-out cost price from customer package cards and public package RPCs.';

-- Keep the existing al_catalog signature and grants. When hide_cost_price is
-- on, comparison_price comes back NULL so the customer card shows only the
-- selling price. Admin-only table access and updates continue to use the
-- existing is_admin() RLS policy.
CREATE OR REPLACE FUNCTION public.al_catalog(p_provider_id uuid)
returns table(id uuid,package_name text,data_amount text,validity_days text,selling_price numeric,
 connection_type_label text,category_id uuid,provider_id uuid,display_order integer,
 phone_prefix text,is_ussd_only boolean,is_discovery_root boolean,is_active boolean,comparison_price numeric)
language sql stable security definer set search_path='' as $$
 select p.*, case when d.hide_cost_price then null else d.cost_price end
 from public.get_public_packages(p_provider_id,null) p join public.data_packages_config d on d.id=p.id
 where p.provider_id=p_provider_id order by p.display_order
$$;
revoke all on function public.al_catalog(uuid) from public;
grant execute on function public.al_catalog(uuid) to anon,authenticated;

NOTIFY pgrst, 'reload schema';
