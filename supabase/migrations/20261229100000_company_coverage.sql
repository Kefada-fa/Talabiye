-- =====================================================================
-- Step 11 owner test fixes: a delivery company only takes orders it DELIVERS TO.
--
-- private.list_reach(list, order) = 'yes' | 'no' | 'unknown' (same rule as listReach in
-- lib/delivery/price-lists.ts, unit-tested with the same cases):
--   fixed fee            → 'yes' (everywhere)
--   per governorate      → 'yes' when the list has a fee for the order's governorate, else 'no'
--   own areas            → 'yes' when a SHOWN area matches (id, or name in any language), else 'no'
--   no list / the order's place can't be read (no governorate / no area, e.g. old orders) → 'unknown'
-- orders_handover refuses 'no' for the whole hand-over (SQLSTATE P0010 'company_no_coverage',
-- detail = {company, orders: [{id, number, place}]}); 'unknown' still goes (fee "check fee").
-- =====================================================================

create function private.list_reach(p_list uuid, o public.orders)
returns text
language sql stable security definer set search_path = ''
as $$
  select case
    when l.id is null then 'unknown'
    when l.mode = 'fixed' then 'yes'
    when l.mode = 'governorate' then
      case when nullif(btrim(coalesce(o.governorate, '')), '') is null then 'unknown'
           when exists (select 1 from public.delivery_price_fees f where f.list_id = l.id and f.governorate = o.governorate) then 'yes'
           else 'no' end
    else
      case when o.area_id is null and nullif(btrim(coalesce(o.area_name, '')), '') is null then 'unknown'
           when exists (select 1 from public.shop_delivery_areas a
                         where a.list_id = l.id and a.visible
                           and (a.id = o.area_id
                                or (o.area_name is not null and exists (
                                      select 1 from jsonb_each_text(a.name) x where lower(btrim(x.value)) = lower(btrim(o.area_name)))))) then 'yes'
           else 'no' end
  end
  from (select 1) one
  left join public.delivery_price_lists l on l.id = p_list
$$;

revoke all on function private.list_reach(uuid, public.orders) from public, anon, authenticated;

create or replace function public.orders_handover(p_shop_id uuid, p_ids uuid[], p_kind text, p_partner uuid, p_tracking jsonb default '{}'::jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_block jsonb;
  o       public.orders%rowtype;
  v_name  text;
  v_fee   numeric;
  v_list  uuid;
  v_cfee  numeric;
  v_cok   boolean;
  v_id    uuid;
  v_no    integer;
  v_track text;
  v_stage text := case p_kind when 'company' then 'in_transit' when 'driver' then 'out_for_delivery' end;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  if v_stage is null then
    raise exception 'Unknown hand-over' using errcode = '22023';
  end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 200 then
    raise exception 'Choose 1 to 200 orders' using errcode = '22023';
  end if;
  if (select count(*) from public.orders where id = any (p_ids) and shop_id = p_shop_id) <> cardinality(array(select distinct unnest(p_ids))) then
    raise exception 'Some orders are not from this shop' using errcode = '42501';
  end if;
  if p_tracking is not null and jsonb_typeof(p_tracking) <> 'object' then
    raise exception 'Bad tracking numbers' using errcode = '22023';
  end if;

  if p_partner is not null then
    if p_kind = 'company' then
      select name, fee_delivery into v_name, v_fee from public.delivery_companies where id = p_partner and shop_id = p_shop_id and active;
    else
      select name into v_name from public.delivery_drivers where id = p_partner and shop_id = p_shop_id and active;
    end if;
    if v_name is null then
      raise exception 'Choose one of your % (Settings → Delivery)', (case p_kind when 'company' then 'delivery companies' else 'drivers' end) using errcode = 'P0001';
    end if;
  elsif exists (select 1 from public.delivery_companies where shop_id = p_shop_id and active and p_kind = 'company')
     or exists (select 1 from public.delivery_drivers where shop_id = p_shop_id and active and p_kind = 'driver') then
    raise exception 'Choose who takes the orders' using errcode = 'P0001';
  end if;

  -- A company takes only orders it DELIVERS TO (its price list has the order's governorate / area; a
  -- fixed fee = everywhere). Orders whose place can't be read (old orders) still go, marked "check fee".
  if p_kind = 'company' and p_partner is not null then
    select jsonb_agg(jsonb_build_object('id', x.id, 'number', x.display_number, 'place', coalesce(x.area_name, x.governorate, '')) order by x.order_number)
      into v_block
      from public.orders x
     where x.id = any (p_ids)
       and private.list_reach((select l.id from public.delivery_price_lists l where l.company_id = p_partner), x) = 'no';
    if v_block is not null then
      raise exception 'company_no_coverage' using errcode = 'P0010', detail = jsonb_build_object('company', v_name, 'orders', v_block)::text;
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('handover:' || p_shop_id::text));
  select coalesce(max(number), 0) + 1 into v_no from public.order_handovers where shop_id = p_shop_id;
  insert into public.order_handovers (shop_id, number, kind, company_id, driver_id, partner_name, created_by)
  values (p_shop_id, v_no, p_kind,
          case when p_kind = 'company' then p_partner end, case when p_kind = 'driver' then p_partner end,
          v_name, (select auth.uid()))
  returning id into v_id;

  for o in select * from public.orders where id = any (p_ids) order by order_number for update loop
    v_track := nullif(btrim(coalesce(p_tracking ->> o.id::text, '')), '');
    if v_track is not null and v_track !~ '^[A-Za-z0-9][A-Za-z0-9 ._/#-]{0,39}$' then
      raise exception 'Tracking number for % : letters, numbers, - . / # only (max 40)', o.display_number using errcode = '22023';
    end if;
    perform private.move_order(o, v_stage);
    -- The company's fee = ITS price list for the order's area (even with free delivery); no match =
    -- the fee the customer paid, marked "check fee".
    v_cfee := null; v_cok := true;
    if p_kind = 'company' then
      v_list := (select l.id from public.delivery_price_lists l where l.company_id = p_partner);
      select f.fee, f.matched into v_cfee, v_cok from private.list_fee(v_list, o) f;
    end if;
    update public.orders
       set handover_id = v_id,
           company_id = case when p_kind = 'company' then p_partner end,
           driver_id = case when p_kind = 'driver' then p_partner end,
           tracking_number = coalesce(v_track, tracking_number),
           company_fee = case when p_kind = 'company' then coalesce(v_cfee, o.delivery_fee + coalesce(o.courier_fee, 0)) end,
           company_fee_check = (p_kind = 'company' and not coalesce(v_cok, false)),
           balance_open = (p_kind = 'company')
     where id = o.id;
    insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
    values (p_shop_id, o.id,
            'Hand-over #' || v_no || coalesce(': ' || v_name, '') || coalesce(' · tracking ' || v_track, ''),
            (select auth.uid()), private.actor_label());
  end loop;
  return jsonb_build_object('handover_id', v_id, 'number', v_no);
end;
$$;
