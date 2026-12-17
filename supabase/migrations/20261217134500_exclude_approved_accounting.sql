-- Keep operational counts; exclude manually approved orders from accounting.
CREATE OR REPLACE FUNCTION public.get_admin_analytics_summary()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public AS $fn$
declare result jsonb;
begin if not public.is_admin() then raise exception 'not authorized'; end if;
with base as (
 select o.*,(o.created_at at time zone 'Africa/Mogadishu')::date mog_date,lower(coalesce(o.status,'')) st,lower(coalesce(o.delivery_status,'')) dst,
 public.al_islaam_effective_order_cost_v2(o.cost_price,o.package_id,o.discovery_root_id,o.discovery_menu_label,o.selling_price) eff_cost,coalesce(p.evoucher_rate,0) ev_rate,public.al_islaam_is_flow_order(o.id,o.package_id,o.discovery_root_id) is_flow,
 lower(coalesce(o.manual_action_type,'')) <> 'approved' and lower(coalesce(o.payment_source,'')) not in ('offline_unmatched_approved','offline_unmatched_approved_excluded') financial
 from orders o left join providers_config p on p.id=o.provider_id where lower(coalesce(o.status,''))<>'cancelled'
), periods as (
 select 'today' key,(now() at time zone 'Africa/Mogadishu')::date start_date union all select 'week',(now() at time zone 'Africa/Mogadishu')::date-7 union all select 'month',(now() at time zone 'Africa/Mogadishu')::date-30 union all select 'year',(now() at time zone 'Africa/Mogadishu')::date-365
), summaries as (
 select p.key,jsonb_build_object(
 'orders',count(*) filter(where b.st='completed'),
 'revenue',coalesce(sum(b.selling_price) filter(where b.st='completed' and b.financial),0),
 'cost',coalesce(sum(b.eff_cost) filter(where b.st='completed' and b.dst='delivered' and b.financial),0),
 'profit',coalesce(sum(case when b.is_flow then b.selling_price-b.eff_cost else b.selling_price*(1+b.ev_rate)-b.eff_cost end) filter(where b.st='completed' and b.dst='delivered' and b.financial),0),
 'delivered',count(*) filter(where b.dst='delivered'),'failed',count(*) filter(where b.dst in('failed','timeout')),'pending',count(*) filter(where b.dst in('pending','processing','queued'))) val
 from periods p left join base b on b.mog_date>=p.start_date group by p.key
)
select coalesce(jsonb_object_agg(key,val),'{}'::jsonb)||jsonb_build_object('delivered_orders',(select count(*) from base where dst='delivered'),'pending_orders',(select count(*) from base where dst in('pending','processing','queued')),'failed_orders',(select count(*) from base where dst in('failed','timeout'))) into result from summaries; return result; end
$fn$;
CREATE OR REPLACE FUNCTION public.get_admin_provider_daily_stats(p_date text DEFAULT NULL)
RETURNS TABLE(provider_id uuid, provider_name text, order_count bigint, revenue numeric, profit numeric, day date)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public AS $fn$
BEGIN
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'not authorized'; END IF;
 RETURN QUERY
 SELECT p.id,p.provider_name,count(o.id),
 coalesce(sum(o.selling_price) FILTER (WHERE lower(coalesce(o.manual_action_type,''))<>'approved' AND lower(coalesce(o.payment_source,'')) NOT IN ('offline_unmatched_approved','offline_unmatched_approved_excluded')),0),
 coalesce(sum(o.selling_price-o.cost_price) FILTER (WHERE lower(coalesce(o.manual_action_type,''))<>'approved' AND lower(coalesce(o.payment_source,'')) NOT IN ('offline_unmatched_approved','offline_unmatched_approved_excluded')),0),
 (o.created_at AT TIME ZONE 'UTC')::date
 FROM public.providers_config p LEFT JOIN public.orders o ON o.provider_id=p.id AND o.status='completed'
 AND (p_date IS NULL OR (o.created_at AT TIME ZONE 'UTC')::date=p_date::date)
 GROUP BY p.id,p.provider_name,(o.created_at AT TIME ZONE 'UTC')::date ORDER BY 3 DESC;
END;
$fn$;
CREATE OR REPLACE FUNCTION public.get_admin_reports(p_start timestamptz DEFAULT NULL,p_end timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public AS $fn$
DECLARE result jsonb;
BEGIN
 IF NOT public.is_admin() THEN RAISE EXCEPTION 'not authorized'; END IF;
 SELECT jsonb_build_object('orders',count(*),
 'revenue',coalesce(sum(selling_price) FILTER (WHERE financial),0),
 'cost',coalesce(sum(cost_price) FILTER (WHERE financial),0),
 'profit',coalesce(sum(selling_price-cost_price) FILTER (WHERE financial),0))
 INTO result FROM (SELECT o.*,lower(coalesce(o.manual_action_type,''))<>'approved' AND lower(coalesce(o.payment_source,'')) NOT IN ('offline_unmatched_approved','offline_unmatched_approved_excluded') AS financial FROM public.orders o WHERE status='completed' AND (p_start IS NULL OR created_at>=p_start) AND (p_end IS NULL OR created_at<=p_end)) b;
 RETURN result;
END;
$fn$;
