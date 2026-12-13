-- Loyalty Part 3: Settings → Loyalty → "Customers with rewards".
-- * loyalty_customers(shop, ready_only, search)  MEMBERS (staff read-only): {kind, per_card, customers: one row per customer (email
--   account) with stamps / points / ready rewards; latest name, phone and language from their orders.
--   Sorted: ready rewards, their value, progress, last order. Max 300 rows.}
-- * loyalty_customer_history(shop, account)       MEMBERS: the ledger (incl. Adjust reasons + who) and wallet.
-- * loyalty_adjust(shop, account, qty, reason)     OWNERS ONLY: + / − stamps or points (the shop's current
--   type), reason required, never below 0; added stamps fill cards like earning does.
-- Every DELETE / UPDATE has a WHERE (Supabase pg_safeupdate).

-- ---------------------------------------------------------------------
-- The list
-- ---------------------------------------------------------------------
create function public.loyalty_customers(p_shop_id uuid, p_ready_only boolean default false, p_search text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s     public.shop_loyalty_settings%rowtype;
  v_q   text := lower(btrim(coalesce(p_search, '')));
  v_dig text := regexp_replace(coalesce(p_search, ''), '[^0-9]', '', 'g');
begin
  if not private.is_shop_member(p_shop_id) then raise exception 'Not your shop' using errcode = '42501'; end if;
  if char_length(v_q) > 100 then v_q := left(v_q, 100); end if;
  perform private.loyalty_expire(p_shop_id);
  select * into s from public.shop_loyalty_settings where shop_id = p_shop_id;
  return jsonb_build_object('kind', coalesce(s.kind, 'off'), 'per_card', s.stamps_per_card, 'customers', (
    select coalesce(jsonb_agg(x.v order by x.ready desc, x.ready_value desc, x.progress desc, x.last_at desc nulls last), '[]'::jsonb)
    from (
      select c.ready, c.ready_value, c.progress, c.last_at, jsonb_build_object(
               'id', c.account_id, 'email', c.email, 'name', c.name, 'phone', c.phone, 'language', c.lang,
               'stamps', c.stamps, 'points', c.points, 'ready', c.ready, 'ready_value', c.ready_value,
               'ready_labels', c.labels, 'last_order_at', c.last_at, 'orders', c.orders) as v
      from (
        select ca.id as account_id, ca.email,
               lo.name, lo.phone, lo.lang, lo.at as last_at,
               (select count(*) from public.orders o where o.account_id = ca.id and o.table_bill_id is null
                  and o.status not in ('cancelled', 'refused'))::int as orders,
               coalesce(la.stamps, 0) as stamps, coalesce(la.points, 0) as points,
               coalesce(rw.n, 0) as ready, coalesce(rw.value, 0) as ready_value, coalesce(rw.labels, '[]'::jsonb) as labels,
               case when s.kind = 'stamps' then coalesce(la.stamps, 0)::numeric / greatest(s.stamps_per_card, 1)
                    when s.kind = 'points' then coalesce(la.points, 0)::numeric
                    else 0 end as progress
        from public.customer_accounts ca
        left join public.loyalty_accounts la on la.shop_id = ca.shop_id and la.account_id = ca.id
        left join lateral (
          select count(*)::int as n,
                 coalesce(sum(case when r.kind = 'amount' then r.value
                                   when r.kind = 'free_item' then coalesce(
                                     (select v.price_override from public.product_variants v where v.id = r.variant_id),
                                     (select coalesce(p.sale_price, p.price) from public.products p where p.id = r.product_id), 0)
                                   else 0 end), 0) as value,
                 jsonb_agg(jsonb_build_object('kind', r.kind, 'value', r.value, 'item', r.item_name, 'option', r.option_label,
                                              'name', r.name, 'expires_at', r.expires_at) order by r.expires_at nulls last, r.created_at) as labels
          from public.customer_rewards r
          where r.shop_id = ca.shop_id and r.account_id = ca.id and r.state = 'ready'
            and (r.expires_at is null or r.expires_at > now())
        ) rw on true
        left join lateral (
          select c2.name, c2.phone, o.customer_language as lang, o.created_at as at
          from public.orders o join public.customers c2 on c2.id = o.customer_id
          where o.account_id = ca.id and o.table_bill_id is null
          order by o.created_at desc limit 1
        ) lo on true
        where ca.shop_id = p_shop_id
          and (coalesce(la.stamps, 0) > 0 or coalesce(la.points, 0) > 0 or coalesce(rw.n, 0) > 0)
          and (not coalesce(p_ready_only, false) or coalesce(rw.n, 0) > 0)
          and (v_q = ''
               or position(v_q in ca.email) > 0
               or position(v_q in lower(coalesce(lo.name, ''))) > 0
               or (char_length(v_dig) >= 3 and position(v_dig in regexp_replace(coalesce(lo.phone, ''), '[^0-9]', '', 'g')) > 0))
      ) c
      order by c.ready desc, c.ready_value desc, c.progress desc, c.last_at desc nulls last
      limit 300
    ) x
  ));
end;
$$;

-- ---------------------------------------------------------------------
-- One customer's history (ledger + wallet)
-- ---------------------------------------------------------------------
create function public.loyalty_customer_history(p_shop_id uuid, p_account uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_shop_member(p_shop_id) then raise exception 'Not your shop' using errcode = '42501'; end if;
  if not exists (select 1 from public.customer_accounts where id = p_account and shop_id = p_shop_id) then
    raise exception 'Not a customer of this shop' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'lines', (select coalesce(jsonb_agg(h.v order by h.at desc), '[]'::jsonb) from (
        select l.created_at as at, jsonb_build_object(
          'at', l.created_at, 'kind', l.kind, 'unit', l.unit, 'qty', l.qty, 'balance', l.balance, 'reason', l.reason,
          'by', l.by_name, 'order', (select o.display_number from public.orders o where o.id = l.order_id),
          'table', l.bill_id is not null) as v
        from public.loyalty_ledger l where l.shop_id = p_shop_id and l.account_id = p_account
        order by l.created_at desc limit 100) h),
    'rewards', (select coalesce(jsonb_agg(jsonb_build_object(
        'at', r.created_at, 'source', r.source, 'kind', r.kind, 'value', r.value, 'item', r.item_name, 'option', r.option_label,
        'name', r.name, 'state', r.state, 'expires_at', r.expires_at, 'used_at', r.used_at, 'used_amount', r.used_amount,
        'order', (select o.display_number from public.orders o where o.id = r.order_id)) order by r.created_at desc), '[]'::jsonb)
      from (select * from public.customer_rewards r0 where r0.shop_id = p_shop_id and r0.account_id = p_account
            order by r0.created_at desc limit 50) r));
end;
$$;

-- ---------------------------------------------------------------------
-- Adjust (owners)
-- ---------------------------------------------------------------------
create function public.loyalty_adjust(p_shop_id uuid, p_account uuid, p_qty integer, p_reason text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s        public.shop_loyalty_settings%rowtype;
  a        public.loyalty_accounts;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_unit   text;
  v_have   integer;
begin
  if not private.is_shop_member(p_shop_id) then raise exception 'Not your shop' using errcode = '42501'; end if;
  if not private.is_shop_owner(p_shop_id) then
    raise exception 'Only the shop owner can adjust stamps or points.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.customer_accounts where id = p_account and shop_id = p_shop_id) then
    raise exception 'Not a customer of this shop' using errcode = '42501';
  end if;
  select * into s from public.shop_loyalty_settings where shop_id = p_shop_id;
  if s.kind is null or s.kind = 'off' then
    raise exception 'Loyalty is off: turn on a stamp card or points first.' using errcode = '22023';
  end if;
  if p_qty is null or p_qty = 0 or abs(p_qty) > 10000 then
    raise exception 'Enter a number to add or take away (up to 10,000).' using errcode = '22023';
  end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 200 then
    raise exception 'Write a short reason (3 to 200 characters).' using errcode = '22023';
  end if;
  v_unit := case when s.kind = 'stamps' then 'stamp' else 'point' end;
  perform private.loyalty_expire(p_shop_id);
  a := private.loyalty_account(p_shop_id, p_account);
  v_have := case when v_unit = 'stamp' then a.stamps else a.points end;
  if v_have + p_qty < 0 then
    raise exception 'This customer only has % % — you can take away at most that.', v_have,
      case when v_unit = 'stamp' then 'stamps' else 'points' end using errcode = '22023';
  end if;
  update public.loyalty_accounts
     set stamps = stamps + case when v_unit = 'stamp' then p_qty else 0 end,
         points = points + case when v_unit = 'point' then p_qty else 0 end,
         expires_at = case when p_qty > 0 and s.expiry_months is not null
                           then now() + make_interval(months => s.expiry_months) else expires_at end,
         updated_at = now()
   where id = a.id
   returning * into a;
  insert into public.loyalty_ledger (shop_id, account_id, unit, kind, qty, balance, reason, by_user, by_name)
  values (p_shop_id, p_account, v_unit, 'adjust', p_qty,
          case when v_unit = 'stamp' then a.stamps else a.points end,
          v_reason, (select auth.uid()), left(private.member_name(), 100));
  -- Added stamps fill cards exactly like earning (a full card goes to the wallet).
  if v_unit = 'stamp' and p_qty > 0 then
    perform private.loyalty_fill_cards(a.id, null);
    select * into a from public.loyalty_accounts where id = a.id;
  end if;
  return jsonb_build_object('stamps', a.stamps, 'points', a.points);
end;
$$;

revoke all on function public.loyalty_customers(uuid, boolean, text), public.loyalty_customer_history(uuid, uuid),
  public.loyalty_adjust(uuid, uuid, integer, text) from public, anon;
grant execute on function public.loyalty_customers(uuid, boolean, text), public.loyalty_customer_history(uuid, uuid),
  public.loyalty_adjust(uuid, uuid, integer, text) to authenticated;
