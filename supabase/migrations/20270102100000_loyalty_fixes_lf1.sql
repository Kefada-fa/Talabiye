-- Fix round LF-1 (owner test on menu-demo):
-- 1. Free item rewards: a reward FOR ONE OPTION (e.g. Kunafa Box Small) used on a bigger option (Large) covers the
--    reward option's price (+ the piece's add-ons); the customer pays the difference. "Any option" (variant null)
--    still covers the whole piece (the owner sees a warning). Values shown (Customers with rewards, prizes budget) =
--    the reward option's price; "any option" = the dearest option. Same rule in TS (lib/loyalty/reward.ts freeUnitIn).
-- 3. My account: rewards HELD on an open order are listed ("On your order MEND-0009").
-- 5. Customers with rewards: "orders" + "Last order" skip cancelled / refused / returned orders.
-- 6. account_view gives the latest name + phone of the email (checkout pre-fill, still editable).
-- Every DELETE / UPDATE has a WHERE (Supabase pg_safeupdate).

-- One piece of an item at today's price: the option's own price, else the sale price (while it runs), else the price.
create function private.variant_unit(p_product uuid, p_variant uuid)
returns numeric
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select v.price_override from public.product_variants v where v.id = p_variant and v.product_id = p_product),
    (select case when p.sale_price is not null and p.sale_price > 0 and p.sale_price < p.price
                      and (p.sale_ends_at is null or p.sale_ends_at > now())
                 then p.sale_price else p.price end
       from public.products p where p.id = p_product))
$$;

-- The most a free item reward is worth today: its option's price; "any option" = the dearest option.
create function private.free_item_value(p_product uuid, p_variant uuid)
returns numeric
language sql stable security definer set search_path = ''
as $$
  select coalesce(case when p_variant is not null then private.variant_unit(p_product, p_variant)
                       else greatest(private.variant_unit(p_product, null),
                                     (select max(private.variant_unit(p_product, v.id)) from public.product_variants v
                                       where v.product_id = p_product)) end, 0)
$$;

-- What a free item reward takes off ONE piece of this line: the whole piece (add-ons included) when the reward is
-- for any option or for the line's own option; otherwise up to the reward option's price + the piece's add-ons.
create function private.reward_free_amount(r public.customer_rewards, i public.order_items)
returns numeric
language sql stable security definer set search_path = ''
as $$
  select case
    when r.variant_id is null or i.variant_id is not distinct from r.variant_id then private.free_unit(i)
    else least(private.free_unit(i),
               private.variant_unit(r.product_id, r.variant_id)
               + coalesce((select sum((a ->> 'price')::numeric) from jsonb_array_elements(coalesce(i.addons, '[]'::jsonb)) a
                           where jsonb_typeof(a -> 'price') = 'number'), 0))
  end
$$;

revoke all on function private.variant_unit(uuid, uuid), private.free_item_value(uuid, uuid),
  private.reward_free_amount(public.customer_rewards, public.order_items) from public, anon, authenticated;

-- Game prizes: a free item counts the reward option's price (any option = the dearest).
create or replace function private.prize_value(g public.game_prizes)
returns numeric
language sql stable security definer set search_path = ''
as $$
  select case g.kind
    when 'amount' then g.value
    when 'free_item' then private.free_item_value(g.product_id, g.variant_id)
    else 0 end
$$;

-- 1. Checkout: the free line = the item (own option first), worth reward_free_amount.
create or replace function private.apply_order_reward(p_order uuid, p_pick jsonb, p_token text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o        public.orders%rowtype;
  r        public.customer_rewards%rowtype;
  v_acc    uuid;
  v_base   numeric;
  v_line   public.order_items%rowtype;
  v_amount numeric(10,2);
  v_label  text;
begin
  select * into o from public.orders where id = p_order for update;
  if o.table_bill_id is not null then raise exception 'reward_gone' using errcode = 'P0010'; end if;
  v_acc := private.account_of(o.shop_id, p_token);
  if v_acc is null then raise exception 'reward_signin' using errcode = 'P0010'; end if;
  if o.account_id is distinct from v_acc then raise exception 'reward_email' using errcode = 'P0010'; end if;
  v_base := greatest(o.subtotal - o.discount, 0);
  r := private.reward_take(o.shop_id, v_acc, p_pick, o.method, v_base);
  if r.kind = 'free_item' then
    select i.* into v_line from public.order_items i
    where i.order_id = o.id and i.product_id = r.product_id
    order by (r.variant_id is not null and i.variant_id is not distinct from r.variant_id) desc,
             private.reward_free_amount(r, i) desc limit 1;
    if not found then
      raise exception 'reward_item' using errcode = 'P0010', detail = jsonb_build_object('item', r.item_name)::text;
    end if;
    update public.order_items set reward_free = true where id = v_line.id;
  end if;
  v_amount := private.reward_amount_for(r, v_base, case when r.kind = 'free_item' then private.reward_free_amount(r, v_line) end);
  v_label := private.reward_label(r);
  update public.customer_rewards set state = 'held', order_id = o.id where id = r.id;
  update public.orders
     set discount = discount + v_amount, reward_id = r.id, reward_label = v_label, reward_amount = v_amount
   where id = o.id;
  -- Free delivery counts what the customer pays: the items AFTER the reward.
  perform private.reward_delivery_back(o.id);
  perform private.order_tva_recalc(o.id);
  return jsonb_build_object('label', v_label, 'amount', v_amount, 'kind', r.kind,
                            'free_line', case when r.kind = 'free_item' then v_line.name end,
                            'free_option', case when r.kind = 'free_item' then v_line.option_label end);
end;
$$;

-- 1. Table bills: the same.
create or replace function private.bill_reward_sync(p_bill uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  b        public.table_bills%rowtype;
  r        public.customer_rewards%rowtype;
  v_base   numeric := 0;
  v_amount numeric(10,2) := 0;
  v_line   public.order_items%rowtype;
  v_cents  bigint;
  v_given  bigint := 0;
  v_big    uuid;
  x        record;
begin
  select * into b from public.table_bills where id = p_bill for update;
  if not found then return; end if;
  -- Take the old shares off.
  for x in select id, reward_amount from public.orders where table_bill_id = b.id and (reward_amount > 0 or reward_id is not null) loop
    update public.orders set discount = greatest(discount - reward_amount, 0), reward_amount = 0, reward_id = null, reward_label = null where id = x.id;
    update public.order_items set reward_free = false where order_id = x.id and reward_free;
    perform private.order_tva_recalc(x.id);
  end loop;
  if b.reward_id is not null then
    select * into r from public.customer_rewards where id = b.reward_id and state in ('held', 'used');
  end if;
  if r.id is null then
    update public.table_bills set reward_id = null, reward_label = null, reward_amount = 0 where id = b.id;
    return;
  end if;
  select coalesce(sum(o.subtotal - o.discount), 0) into v_base
  from public.orders o where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused');
  if r.kind = 'free_item' then
    select i.* into v_line from public.order_items i join public.orders o on o.id = i.order_id
    where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused')
      and i.product_id = r.product_id
    order by (r.variant_id is not null and i.variant_id is not distinct from r.variant_id) desc,
             private.reward_free_amount(r, i) desc limit 1;
    if v_line.id is not null then
      v_amount := private.reward_amount_for(r, v_base, private.reward_free_amount(r, v_line));
      update public.order_items set reward_free = true where id = v_line.id;
      update public.orders set discount = discount + v_amount, reward_amount = v_amount, reward_id = r.id, reward_label = private.reward_label(r)
       where id = v_line.order_id;
      perform private.order_tva_recalc(v_line.order_id);
    end if;
  else
    v_amount := private.reward_amount_for(r, v_base, null);
    if v_amount > 0 and v_base > 0 then
      v_cents := round(v_amount * 100);
      select o.id into v_big from public.orders o where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused')
      order by o.subtotal - o.discount desc, o.id limit 1;
      for x in select o.id, o.subtotal - o.discount as part from public.orders o
               where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused') loop
        if x.id = v_big then continue; end if;
        update public.orders set discount = discount + floor(v_cents * x.part / v_base) / 100.0,
                                 reward_amount = floor(v_cents * x.part / v_base) / 100.0, reward_id = r.id, reward_label = private.reward_label(r)
         where id = x.id;
        v_given := v_given + floor(v_cents * x.part / v_base);
        perform private.order_tva_recalc(x.id);
      end loop;
      update public.orders set discount = discount + (v_cents - v_given) / 100.0, reward_amount = (v_cents - v_given) / 100.0,
                               reward_id = r.id, reward_label = private.reward_label(r)
       where id = v_big;
      perform private.order_tva_recalc(v_big);
    end if;
  end if;
  update public.table_bills set reward_label = private.reward_label(r), reward_amount = v_amount where id = b.id;
end;
$$;

-- 3. My account: + held rewards.
create or replace function private.account_loyalty(p_shop_id uuid, p_account uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  s public.shop_loyalty_settings%rowtype;
  a public.loyalty_accounts%rowtype;
  p public.products%rowtype;
begin
  perform private.loyalty_expire(p_shop_id);
  select * into s from public.shop_loyalty_settings where shop_id = p_shop_id;
  select * into a from public.loyalty_accounts where shop_id = p_shop_id and account_id = p_account;
  if s.card_reward_kind = 'free_item' then
    select * into p from public.products where id = s.card_reward_product_id;
  end if;
  return jsonb_build_object(
    'kind', s.kind,
    'settings', jsonb_build_object(
      'stamp_min', s.stamp_min, 'stamps_per_card', s.stamps_per_card, 'card_reward_kind', s.card_reward_kind,
      'card_reward_value', s.card_reward_value, 'card_item', p.name, 'card_item_translations', p.translations,
      'card_option', (select v.label from public.product_variants v where v.id = s.card_reward_variant_id),
      'points_per_usd', s.points_per_usd, 'use_types', to_jsonb(s.use_types), 'earn_types', to_jsonb(s.earn_types)),
    'stamps', coalesce(a.stamps, 0),
    'points', coalesce(a.points, 0),
    'expires_at', a.expires_at,
    'ready', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', r.id, 'source', r.source, 'kind', r.kind, 'value', r.value, 'product_id', r.product_id,
        'variant_id', r.variant_id, 'item', r.item_name, 'option', r.option_label, 'name', r.name,
        'min_order', r.min_order, 'expires_at', r.expires_at) order by r.expires_at nulls last, r.created_at), '[]'::jsonb)
      from public.customer_rewards r where r.shop_id = p_shop_id and r.account_id = p_account and r.state = 'ready'
        and (r.expires_at is null or r.expires_at > now())),
    -- Held on an order that isn't finished yet: "On your order MEND-0009".
    'held', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', r.id, 'source', r.source, 'kind', r.kind, 'value', r.value, 'product_id', r.product_id,
        'variant_id', r.variant_id, 'item', r.item_name, 'option', r.option_label, 'name', r.name,
        'min_order', r.min_order, 'expires_at', r.expires_at,
        'order', coalesce((select o.display_number from public.orders o where o.id = r.order_id),
                          (select '#' || b.check_number from public.table_bills b where b.id = r.bill_id)))
        order by r.created_at), '[]'::jsonb)
      from public.customer_rewards r where r.shop_id = p_shop_id and r.account_id = p_account and r.state = 'held'),
    'points_rewards', case when s.kind = 'points' then (select coalesce(jsonb_agg(jsonb_build_object(
        'id', l.id, 'name', l.name, 'kind', l.kind, 'value', l.value, 'product_id', l.product_id, 'variant_id', l.variant_id,
        'item', (select x.name from public.products x where x.id = l.product_id),
        'option', (select v.label from public.product_variants v where v.id = l.variant_id),
        'cost', l.cost, 'min_order', l.min_order) order by l.position), '[]'::jsonb)
      from public.loyalty_rewards l where l.shop_id = p_shop_id and l.active) else '[]'::jsonb end,
    'history', (select coalesce(jsonb_agg(h.v order by h.at desc), '[]'::jsonb) from (
        select l.created_at as at, jsonb_build_object(
          'at', l.created_at, 'kind', l.kind, 'unit', l.unit, 'qty', l.qty, 'reason',
          case when l.kind = 'adjust' then null else l.reason end,
          'order', (select o.display_number from public.orders o where o.id = l.order_id),
          'table', l.bill_id is not null) as v
        from public.loyalty_ledger l where l.shop_id = p_shop_id and l.account_id = p_account
        order by l.created_at desc limit 50) h),
    -- Delivered / picked up but not paid yet (the courier still has the cash): "Stamp coming soon".
    'coming', (select coalesce(jsonb_agg(o.display_number order by o.created_at desc), '[]'::jsonb)
      from public.orders o where o.shop_id = p_shop_id and o.account_id = p_account and o.table_bill_id is null
        and o.stage in ('delivered', 'picked_up') and o.status = 'pending'
        and o.method = any (s.earn_types) and s.kind <> 'off'
        and not exists (select 1 from public.loyalty_ledger l where l.order_id = o.id))
  );
end;
$$;

-- 6. + contact (latest name + phone of the email).
create or replace function public.account_view(p_shop_id uuid, p_token text, p_orders boolean default true)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_acc     uuid := private.account_of(p_shop_id, p_token);
  v_reviews boolean;
begin
  if v_acc is null then return null; end if;
  select reviews_on into v_reviews from public.shops where id = p_shop_id;
  return jsonb_build_object(
    'email', (select email from public.customer_accounts where id = v_acc),
    'first_name', private.account_name(v_acc),
    -- Checkout only (p_orders = false): My account itself never shows the phone.
    'contact', case when not p_orders then (select jsonb_build_object('name', c.name, 'phone', c.phone)
                from public.orders o join public.customers c on c.id = o.customer_id
                where o.account_id = v_acc and o.shop_id = p_shop_id and o.table_bill_id is null
                order by o.created_at desc limit 1) end,
    'orders', case when not p_orders then '[]'::jsonb else (select coalesce(jsonb_agg(x.v order by x.at desc), '[]'::jsonb) from (
        select o.created_at as at, jsonb_build_object(
          'number', o.display_number,
          'created_at', o.created_at,
          'method', o.method,
          'table', null,
          'status', o.status,
          'stage', o.stage,
          'total', o.total + coalesce(o.courier_fee, 0),
          'whish_amount', case when o.payment_method = 'whish' then o.total end,
          'whish_received', o.payment_method = 'whish' and o.whish_status = 'received',
          'track_token', o.track_token,
          'items', (select coalesce(jsonb_agg(jsonb_build_object(
                      'name', i.name, 'option', i.option_label, 'quantity', i.quantity,
                      'unit_price', i.unit_price, 'photo', i.photo,
                      'product_id', i.product_id, 'variant_id', i.variant_id) order by i.created_at), '[]'::jsonb)
                    from public.order_items i where i.order_id = o.id),
          'rated', exists (select 1 from public.order_reviews r where r.order_id = o.id),
          'review_token', case
            when v_reviews and private.can_review(o)
             and not exists (select 1 from public.order_reviews r where r.order_id = o.id)
            then private.review_token_for(o.id, o.shop_id) end
        ) as v
        from public.orders o
        where o.account_id = v_acc and o.shop_id = p_shop_id and o.table_bill_id is null
        order by o.created_at desc
        limit 50) x) end,
    'addresses', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id, 'label', a.label, 'governorate', a.governorate, 'district', a.district, 'city', a.city,
        'neighbourhood', a.neighbourhood, 'area_id', a.area_id, 'area_name', a.area_name, 'street', a.street,
        'building', a.building, 'floor', a.floor, 'apartment', a.apartment, 'details', a.details, 'landmark', a.landmark)
        order by a.last_used_at desc), '[]'::jsonb)
      from public.customer_addresses a where a.account_id = v_acc and a.shop_id = p_shop_id),
    'loyalty', private.account_loyalty(p_shop_id, v_acc)
  );
end;
$$;

-- 1 + 5. Customers with rewards.
create or replace function public.loyalty_customers(p_shop_id uuid, p_ready_only boolean default false, p_search text default null)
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
               lo.name, lo.phone, lo.lang,
               (select max(o.created_at) from public.orders o where o.account_id = ca.id and o.table_bill_id is null
                  and o.status not in ('cancelled', 'refused') and o.stage is distinct from 'returned') as last_at,
               (select count(*) from public.orders o where o.account_id = ca.id and o.table_bill_id is null
                  and o.status not in ('cancelled', 'refused') and o.stage is distinct from 'returned')::int as orders,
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
                                   when r.kind = 'free_item' then private.free_item_value(r.product_id, r.variant_id)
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
