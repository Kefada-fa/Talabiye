-- =====================================================================
-- Step 10b++ Part 2: using rewards (orders + table bills), customer reads.
--
-- * A reward = a DISCOUNT on the order (orders.discount += reward_amount;
--   reward_id / reward_label / reward_amount say which). TVA is worked out
--   AFTER it (private.order_tva_recalc: the free line first, the rest spread
--   over the lines). Every amount (total, Whish, cash to collect, deposit,
--   balances, receipts, messages) follows the total. Delivery minimum and
--   "free delivery from" stay on the products BEFORE the reward (place_order
--   decides them before the reward is applied).
-- * Checkout: place_order_pay (same signature) applies p_extras.reward
--   ({"wallet": id} or {"points": loyalty reward id}) with p_extras.my_device
--   (the server reads the My orders cookie; never typed). The device's
--   customer must be the order's customer (typed phone), the order type must
--   be ticked, the minimum met, a free item must be in the cart. Refusals =
--   P0010 codes (reward_*), nothing is saved.
-- * HELD on the order → USED when it is done (paid + delivered / picked up)
--   → given back when it is cancelled, refused or returned (points refunded).
-- * Table bills: phones opened from the My orders link are linked to the
--   bill (or staff type a phone); staff pick who earns when there are
--   several (default: the first). A linked phone can put ONE reward on the
--   bill: spread over the rounds as discounts, kept up to date as rounds
--   change, used when the bill closes, given back when it is cancelled. A
--   closed bill = 1 dine-in order for earning (reopened = taken back).
-- * loyalty_my(shop, device, ip): SERVER ONLY — the customer's card / points,
--   ready rewards, points rewards, history (+ "coming soon": delivered, not
--   paid yet). Only for the device's own customer; a typed phone never shows
--   anything.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------
alter table public.orders
  add column reward_id     uuid,
  add column reward_label  text check (char_length(reward_label) <= 200),
  add column reward_amount numeric(10,2) not null default 0 check (reward_amount >= 0),
  add constraint orders_reward_in_discount check (reward_amount <= discount);

alter table public.order_items
  add column reward_free boolean not null default false;
grant select (reward_free) on public.order_items to authenticated;

alter table public.table_bills
  add column customer_id   uuid references public.customers (id) on delete set null,
  add column reward_id     uuid,
  add column reward_label  text check (char_length(reward_label) <= 200),
  add column reward_amount numeric(10,2) not null default 0 check (reward_amount >= 0);

alter table public.customer_rewards
  add column bill_id uuid references public.table_bills (id) on delete set null;
create unique index customer_rewards_one_per_order on public.customer_rewards (order_id) where state in ('held', 'used') and order_id is not null;
create unique index customer_rewards_one_per_bill on public.customer_rewards (bill_id) where state in ('held', 'used') and bill_id is not null;

alter table public.loyalty_ledger
  add column bill_id uuid references public.table_bills (id) on delete set null;
create index loyalty_ledger_bill_idx on public.loyalty_ledger (bill_id) where bill_id is not null;

-- Phones on a table bill (My orders link, or typed by staff).
create table public.table_bill_customers (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  shop_id       uuid not null references public.shops (id) on delete cascade,
  bill_id       uuid not null references public.table_bills (id) on delete cascade,
  customer_id   uuid not null,
  added_by      uuid,
  added_by_name text check (char_length(added_by_name) <= 100),
  unique (bill_id, customer_id),
  foreign key (customer_id, shop_id) references public.customers (id, shop_id) on delete cascade
);
alter table public.table_bill_customers enable row level security;
revoke all on public.table_bill_customers from anon, authenticated;
grant select on public.table_bill_customers to service_role;

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------
-- "$5" / "$12.50"
create function private.money_text(p numeric)
returns text
language sql immutable set search_path = ''
as $$ select '$' || regexp_replace(to_char(coalesce(p, 0), 'FM999999990.00'), '\.00$', '') $$;

-- The English label kept on the order / bill: "Free Mixed grill plate (Large)", "$5 off", "10% off".
create function private.reward_label(r public.customer_rewards)
returns text
language sql immutable set search_path = ''
as $$
  select left(case
    when r.name ->> 'en' is not null and btrim(r.name ->> 'en') <> '' then btrim(r.name ->> 'en')
    when r.kind = 'free_item' then 'Free ' || r.item_name || coalesce(' (' || r.option_label || ')', '')
    when r.kind = 'amount' then private.money_text(r.value) || ' off'
    else regexp_replace(to_char(r.value, 'FM990.00'), '\.00$', '') || '% off'
  end, 200)
$$;

-- One unit of a line WITHOUT its add-ons (= the item's own price, options included).
create function private.free_unit(i public.order_items)
returns numeric
language sql immutable set search_path = ''
as $$
  select greatest(i.unit_price - coalesce((select sum((a ->> 'price')::numeric)
                                           from jsonb_array_elements(coalesce(i.addons, '[]'::jsonb)) a
                                           where jsonb_typeof(a -> 'price') = 'number'), 0), 0)
$$;

-- An order's TVA again, AFTER its discount (= lib/loyalty/reward.ts allocateDiscount + orderTva):
-- the free line takes the reward first (up to its total), the rest of the discount is spread over
-- the lines by their totals (cents, the remainder on the biggest line); each line's TVA on what is
-- left. Subtotal stays; total = subtotal − discount + delivery + extra fees + TVA added on top.
create function private.order_tva_recalc(p_order uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  o        public.orders%rowtype;
  v_left   numeric;
  v_base   numeric;
  v_cents  bigint;
  v_given  bigint := 0;
  v_big    uuid;
  v_items  numeric(10,2) := 0;
  v_tva    numeric(10,2);
  l        record;
begin
  select * into o from public.orders where id = p_order;
  if not found then return; end if;
  create temp table if not exists pg_temp.tva_lines (id uuid, total numeric, exempt boolean, share numeric) on commit drop;
  delete from pg_temp.tva_lines;
  insert into pg_temp.tva_lines
    select i.id, i.unit_price * i.quantity, i.tva_exempt,
           case when i.reward_free then least(o.reward_amount, private.free_unit(i)) else 0 end
    from public.order_items i where i.order_id = o.id;
  v_left := greatest(o.discount - coalesce((select sum(share) from pg_temp.tva_lines), 0), 0);
  select coalesce(sum(total - share), 0) into v_base from pg_temp.tva_lines;
  if v_left > 0 and v_base > 0 then
    v_cents := round(least(v_left, v_base) * 100);
    select id into v_big from pg_temp.tva_lines order by total - share desc, id limit 1;
    for l in select * from pg_temp.tva_lines where id <> v_big loop
      update pg_temp.tva_lines set share = share + floor(v_cents * (l.total - l.share) / v_base) / 100 where id = l.id;
      v_given := v_given + floor(v_cents * (l.total - l.share) / v_base);
    end loop;
    update pg_temp.tva_lines set share = share + (v_cents - v_given) / 100.0 where id = v_big;
  end if;
  update public.order_items i
     set tva_amount = case when o.tva_rate is not null and not x.exempt
                           then private.tva_part(x.total - x.share, o.tva_rate, o.tva_included) else 0 end
    from pg_temp.tva_lines x where x.id = i.id;
  select coalesce(sum(i.tva_amount), 0) into v_items from public.order_items i where i.order_id = o.id;
  v_tva := case when o.tva_rate is null then 0
                else v_items
                     + case when o.tva_on_delivery then private.tva_part(o.delivery_fee, o.tva_rate, o.tva_included) else 0 end
                     + private.tva_part(private.extra_fees_total(o.extra_fees), o.tva_rate, o.tva_included) end;
  update public.orders
     set tva_items  = case when o.tva_rate is null then 0 else v_items end,
         tva_amount = v_tva,
         tva_added  = case when o.tva_rate is not null and not o.tva_included then v_tva else 0 end,
         total      = o.subtotal - o.discount + o.delivery_fee + private.extra_fees_total(o.extra_fees)
                      + case when o.tva_rate is not null and not o.tva_included then v_tva else 0 end
   where id = o.id;
end;
$$;

-- What a reward takes off: free item = one unit of the most expensive matching line (without add-ons);
-- $ off = up to the products; % off = of the products (cents, half up).
create function private.reward_amount_for(r public.customer_rewards, p_base numeric, p_free_unit numeric)
returns numeric
language sql immutable set search_path = ''
as $$
  select case r.kind
    when 'free_item' then least(coalesce(p_free_unit, 0), greatest(p_base, 0))
    when 'amount' then least(r.value, greatest(p_base, 0))
    else least(round(greatest(p_base, 0) * r.value / 100, 2), greatest(p_base, 0))
  end
$$;

-- Gives a held / used reward back: a points reward refunds its points (the row is closed), a
-- card / game reward is ready again (or expired if its date passed).
create function private.release_reward(p_reward uuid, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  r public.customer_rewards%rowtype;
  a public.loyalty_accounts%rowtype;
begin
  select * into r from public.customer_rewards where id = p_reward and state in ('held', 'used') for update;
  if not found then return; end if;
  if r.source = 'points' then
    update public.customer_rewards set state = 'revoked' where id = r.id;
    a := private.loyalty_account(r.shop_id, r.customer_id);
    update public.loyalty_accounts set points = points + r.points_cost, updated_at = now() where id = a.id returning * into a;
    insert into public.loyalty_ledger (shop_id, customer_id, unit, kind, qty, balance, order_id, bill_id, reward_id, reason)
    values (r.shop_id, r.customer_id, 'point', 'refund', r.points_cost, a.points, r.order_id, r.bill_id, r.id, p_reason);
  else
    update public.customer_rewards
       set state = case when expires_at is not null and expires_at < now() then 'expired' else 'ready' end,
           order_id = null, bill_id = null, used_at = null, used_amount = null
     where id = r.id;
  end if;
end;
$$;

-- Takes a reward for an order / bill (locked, HELD): {"wallet": id} or {"points": id}. Checks the
-- order type and the minimum (products before the reward). Raises P0010 codes.
create function private.reward_take(p_shop uuid, p_customer uuid, p_pick jsonb, p_method text, p_base numeric)
returns public.customer_rewards
language plpgsql security definer set search_path = ''
as $$
declare
  s   public.shop_loyalty_settings%rowtype;
  r   public.customer_rewards%rowtype;
  lr  public.loyalty_rewards%rowtype;
  a   public.loyalty_accounts%rowtype;
  v_id uuid;
  v_option text;
begin
  select * into s from public.shop_loyalty_settings where shop_id = p_shop;
  if not (p_method = any (coalesce(s.use_types, '{}'))) then
    raise exception 'reward_type' using errcode = 'P0010', detail = jsonb_build_object('type', p_method)::text;
  end if;
  a := private.loyalty_account(p_shop, p_customer);  -- locks this customer's loyalty
  if coalesce(p_pick ->> 'wallet', '') ~* '^[0-9a-f-]{36}$' then
    v_id := (p_pick ->> 'wallet')::uuid;
    select * into r from public.customer_rewards
    where id = v_id and shop_id = p_shop and customer_id = p_customer and state = 'ready'
      and (expires_at is null or expires_at > now())
    for update;
    if not found then raise exception 'reward_gone' using errcode = 'P0010'; end if;
  elsif coalesce(p_pick ->> 'points', '') ~* '^[0-9a-f-]{36}$' then
    if s.kind <> 'points' then raise exception 'reward_gone' using errcode = 'P0010'; end if;
    select * into lr from public.loyalty_rewards where id = (p_pick ->> 'points')::uuid and shop_id = p_shop and active;
    if not found then raise exception 'reward_gone' using errcode = 'P0010'; end if;
    if a.points < lr.cost or (a.expires_at is not null and a.expires_at < now()) then
      raise exception 'reward_points' using errcode = 'P0010', detail = jsonb_build_object('cost', lr.cost)::text;
    end if;
    if p_base < lr.min_order then
      raise exception 'reward_min' using errcode = 'P0010', detail = jsonb_build_object('min', lr.min_order)::text;
    end if;
    if lr.kind = 'free_item' and lr.variant_id is not null then
      select label into v_option from public.product_variants where id = lr.variant_id;
    end if;
    insert into public.customer_rewards (shop_id, customer_id, source, kind, value, product_id, variant_id, item_name,
                                         option_label, name, loyalty_reward_id, points_cost, min_order, state)
    values (p_shop, p_customer, 'points', lr.kind, case when lr.kind = 'free_item' then null else lr.value end,
            lr.product_id, lr.variant_id,
            (select p.name from public.products p where p.id = lr.product_id), v_option,
            lr.name, lr.id, lr.cost, lr.min_order, 'ready')
    returning * into r;
    if r.kind = 'free_item' and r.item_name is null then raise exception 'reward_gone' using errcode = 'P0010'; end if;
    update public.loyalty_accounts set points = points - lr.cost, updated_at = now() where id = a.id returning * into a;
    insert into public.loyalty_ledger (shop_id, customer_id, unit, kind, qty, balance, reward_id)
    values (p_shop, p_customer, 'point', 'spend', -lr.cost, a.points, r.id);
  else
    raise exception 'reward_gone' using errcode = 'P0010';
  end if;
  if p_base < r.min_order then
    raise exception 'reward_min' using errcode = 'P0010', detail = jsonb_build_object('min', r.min_order)::text;
  end if;
  return r;
end;
$$;

-- Checkout: puts the chosen reward on a just-placed order (same transaction as place_order).
create function private.apply_order_reward(p_order uuid, p_pick jsonb, p_device text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o        public.orders%rowtype;
  r        public.customer_rewards%rowtype;
  v_cust   uuid;
  v_base   numeric;
  v_line   public.order_items%rowtype;
  v_amount numeric(10,2);
  v_label  text;
begin
  select * into o from public.orders where id = p_order for update;
  if o.table_bill_id is not null then raise exception 'reward_gone' using errcode = 'P0010'; end if;
  v_cust := private.device_customer(o.shop_id, p_device);
  if v_cust is null then raise exception 'reward_not_linked' using errcode = 'P0010'; end if;
  if v_cust is distinct from o.customer_id then raise exception 'reward_phone' using errcode = 'P0010'; end if;
  v_base := greatest(o.subtotal - o.discount, 0);
  r := private.reward_take(o.shop_id, v_cust, p_pick, o.method, v_base);
  if r.kind = 'free_item' then
    select i.* into v_line from public.order_items i
    where i.order_id = o.id and i.product_id = r.product_id and (r.variant_id is null or i.variant_id = r.variant_id)
    order by private.free_unit(i) desc limit 1;
    if not found then
      raise exception 'reward_item' using errcode = 'P0010', detail = jsonb_build_object('item', r.item_name)::text;
    end if;
    update public.order_items set reward_free = true where id = v_line.id;
  end if;
  v_amount := private.reward_amount_for(r, v_base, case when r.kind = 'free_item' then private.free_unit(v_line) end);
  v_label := private.reward_label(r);
  update public.customer_rewards set state = 'held', order_id = o.id where id = r.id;
  update public.orders
     set discount = discount + v_amount, reward_id = r.id, reward_label = v_label, reward_amount = v_amount
   where id = o.id;
  perform private.order_tva_recalc(o.id);
  return jsonb_build_object('label', v_label, 'amount', v_amount, 'kind', r.kind,
                            'free_line', case when r.kind = 'free_item' then v_line.name end,
                            'free_option', case when r.kind = 'free_item' then v_line.option_label end);
end;
$$;

-- ---------------------------------------------------------------------
-- place_order_pay (same signature): + the reward
-- ---------------------------------------------------------------------
create or replace function public.place_order_pay(
  p_payment          text,
  p_shop_slug        text,
  p_customer_name    text,
  p_customer_phone   text,
  p_method           text,
  p_governorate      text,
  p_district         text,
  p_city             text,
  p_neighbourhood    text,
  p_street           text,
  p_details          text,
  p_notes            text,
  p_items            jsonb,
  p_policy_accepted  boolean,
  p_extras           jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r       jsonb;
  o       record;
  v_rew   jsonb;
  v_items jsonb := '[]'::jsonb;
  v_done  boolean := false;
  x       jsonb;
begin
  if coalesce(p_payment, '') not in ('cod', 'whish') then
    raise exception 'Unknown payment method' using errcode = '22023';
  end if;
  perform set_config('app.order_payment', p_payment, true);
  r := public.place_order(p_shop_slug, p_customer_name, p_customer_phone, p_method, p_governorate, p_district,
                          p_city, p_neighbourhood, p_street, p_details, p_notes, p_items, p_policy_accepted,
                          coalesce(p_extras, '{}'::jsonb) - 'reward' - 'my_device');
  perform set_config('app.order_payment', '', true);
  if coalesce((r ->> 'ok')::boolean, false) and r ? 'order_id' then
    -- The reward (checked against the order just placed; a refusal undoes the whole order).
    if jsonb_typeof(p_extras -> 'reward') = 'object' then
      v_rew := private.apply_order_reward((r ->> 'order_id')::uuid, p_extras -> 'reward', p_extras ->> 'my_device');
      -- Mark the free line on the receipt (the first line with that name / option).
      for x in select value from jsonb_array_elements(r -> 'items') loop
        if not v_done and v_rew ->> 'free_line' is not null and x ->> 'name' = v_rew ->> 'free_line'
           and (x ->> 'option_label') is not distinct from (v_rew ->> 'free_option') then
          x := x || jsonb_build_object('free', true);
          v_done := true;
        end if;
        v_items := v_items || jsonb_build_array(x);
      end loop;
      r := r || jsonb_build_object('items', v_items, 'reward', jsonb_build_object('label', v_rew ->> 'label', 'amount', (v_rew ->> 'amount')::numeric));
    end if;
    select payment_method, whish_due_at, total, courier_fee, tva_amount, tva_added into o from public.orders where id = (r ->> 'order_id')::uuid;
    r := r || jsonb_build_object('payment_method', o.payment_method, 'whish_due_at', o.whish_due_at, 'total', o.total);
    if r ? 'tva' and jsonb_typeof(r -> 'tva') = 'object' then
      r := jsonb_set(jsonb_set(r, '{tva,amount}', to_jsonb(o.tva_amount)), '{tva,added}', to_jsonb(o.tva_added));
    end if;
    if o.courier_fee is not null then
      -- Whish = the items (o.total); the delivery fee is paid in cash to the delivery company.
      r := r || jsonb_build_object('courier_fee', o.courier_fee, 'whish_amount', o.total,
                                   'delivery_fee', o.courier_fee, 'total', o.total + o.courier_fee);
    end if;
  end if;
  return r;
end;
$$;

-- ---------------------------------------------------------------------
-- Earning + rewards on orders (replaces Part 1's loyalty_settle)
-- ---------------------------------------------------------------------
create or replace function private.loyalty_settle(o public.orders)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  s       public.shop_loyalty_settings;
  a       public.loyalty_accounts;
  v_last  text;
  v_unit  text;
  v_base  numeric;
  v_qty   integer;
  v_skip  text;
  v_rew   uuid;
begin
  if o.customer_id is null or o.table_bill_id is not null then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('loyalty:' || o.customer_id::text, 0));

  -- The reward on this order: used when done, given back when the order never arrives.
  select id into v_rew from public.customer_rewards where order_id = o.id and state in ('held', 'used') for update;
  if v_rew is not null then
    if o.status in ('cancelled', 'refused') or o.stage = 'returned' then
      perform private.release_reward(v_rew, case when o.stage = 'returned' then 'returned' else o.status end);
    elsif private.loyalty_done(o) then
      update public.customer_rewards set state = 'used', used_at = coalesce(used_at, now()), used_amount = o.reward_amount
      where id = v_rew and state = 'held';
    else
      update public.customer_rewards set state = 'held', used_at = null, used_amount = null where id = v_rew and state = 'used';
    end if;
  end if;

  select kind into v_last from public.loyalty_ledger
  where order_id = o.id and kind in ('earn', 'take_back')
  order by created_at desc, (kind = 'take_back') desc limit 1;

  if not private.loyalty_done(o) then
    if v_last = 'earn' then
      perform private.loyalty_take_back(o, case
        when o.stage = 'returned' then 'returned'
        when o.status in ('cancelled', 'refused') then o.status
        else 'undone' end);
    end if;
    return;
  end if;

  if v_last = 'earn' then return; end if;
  select * into s from public.shop_loyalty_settings where shop_id = o.shop_id;
  if not found or s.kind = 'off' then return; end if;
  v_unit := case s.kind when 'stamps' then 'stamp' else 'point' end;
  v_base := private.loyalty_base(o);

  if not (o.method = any (s.earn_types)) then v_skip := 'type_off';
  elsif s.kind = 'stamps' and v_base < s.stamp_min then v_skip := 'below_min';
  elsif s.kind = 'points' and private.loyalty_points(v_base, s.points_per_usd) <= 0 then v_skip := 'zero';
  end if;

  a := private.loyalty_account(o.shop_id, o.customer_id);
  if v_skip is not null then
    if not exists (select 1 from public.loyalty_ledger where order_id = o.id and kind in ('earn', 'skip')) then
      insert into public.loyalty_ledger (shop_id, customer_id, unit, kind, qty, balance, order_id, reason)
      values (o.shop_id, o.customer_id, v_unit, 'skip', 0,
              case when v_unit = 'stamp' then a.stamps else a.points end, o.id, v_skip);
    end if;
    return;
  end if;

  v_qty := case when s.kind = 'stamps' then 1 else private.loyalty_points(v_base, s.points_per_usd) end;
  update public.loyalty_accounts set
    stamps = stamps + case when v_unit = 'stamp' then v_qty else 0 end,
    points = points + case when v_unit = 'point' then v_qty else 0 end,
    last_earn_at = now(),
    expires_at = case when s.expiry_months is null then null else now() + make_interval(months => s.expiry_months) end,
    updated_at = now()
  where id = a.id
  returning * into a;
  insert into public.loyalty_ledger (shop_id, customer_id, unit, kind, qty, balance, order_id)
  values (o.shop_id, o.customer_id, v_unit, 'earn', v_qty, case when v_unit = 'stamp' then a.stamps else a.points end, o.id);
  if v_unit = 'stamp' then
    perform private.loyalty_fill_cards(a.id, o.id);
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- Table bills: the reward spread over the rounds
-- ---------------------------------------------------------------------
create function private.bill_reward_sync(p_bill uuid)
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
      and i.product_id = r.product_id and (r.variant_id is null or i.variant_id = r.variant_id)
    order by private.free_unit(i) desc limit 1;
    if v_line.id is not null then
      v_amount := private.reward_amount_for(r, v_base, private.free_unit(v_line));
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

-- Rounds change (new round, cancelled, edited, moved) → the bill's reward again.
create function private.on_round_reward()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.table_bill_id is not null and exists (select 1 from public.table_bills b where b.id = new.table_bill_id and b.reward_id is not null) then
    perform private.bill_reward_sync(new.table_bill_id);
  end if;
  if tg_op = 'UPDATE' and old.table_bill_id is not null and old.table_bill_id is distinct from new.table_bill_id
     and exists (select 1 from public.table_bills b where b.id = old.table_bill_id and b.reward_id is not null) then
    perform private.bill_reward_sync(old.table_bill_id);
  end if;
  return null;
end;
$$;
create trigger orders_round_reward
  after insert or update of status, subtotal, table_bill_id on public.orders
  for each row execute function private.on_round_reward();

-- Who earns on a bill: the chosen customer, else the first linked phone.
create function private.bill_customer(b public.table_bills)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select coalesce(b.customer_id,
                  (select c.customer_id from public.table_bill_customers c where c.bill_id = b.id order by c.created_at, c.id limit 1))
$$;

-- A closed bill = ONE dine-in order: earn (once), the reward is used; reopened = taken back,
-- cancelled / merged = the reward given back.
create function private.loyalty_settle_bill(b public.table_bills)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  s       public.shop_loyalty_settings;
  a       public.loyalty_accounts;
  e       public.loyalty_ledger;
  v_cust  uuid := private.bill_customer(b);
  v_last  text;
  v_unit  text;
  v_base  numeric;
  v_qty   integer;
  v_skip  text;
  v_by    text;
  v_old   integer;
begin
  -- The reward
  if b.reward_id is not null then
    if b.status = 'closed' then
      if b.reward_amount > 0 then
        update public.customer_rewards set state = 'used', used_at = coalesce(used_at, now()), used_amount = b.reward_amount
        where id = b.reward_id and state = 'held';
      else
        -- A free item that was never ordered: the reward goes back.
        perform private.release_reward(b.reward_id, 'not_ordered');
      end if;
    elsif b.status = 'open' then
      update public.customer_rewards set state = 'held', used_at = null, used_amount = null where id = b.reward_id and state = 'used';
    else
      perform private.release_reward(b.reward_id, 'bill_' || b.status);
    end if;
  end if;

  select * into e from public.loyalty_ledger where bill_id = b.id and kind in ('earn', 'take_back')
  order by created_at desc, (kind = 'take_back') desc limit 1;
  v_last := e.kind;
  if b.status <> 'closed' then
    if v_last = 'earn' then
      a := private.loyalty_account(b.shop_id, e.customer_id);
      v_old := case when e.unit = 'stamp' then a.stamps else a.points end;
      if e.unit = 'stamp' then
        update public.loyalty_accounts set stamps = greatest(stamps - e.qty, 0), updated_at = now() where id = a.id returning * into a;
      else
        update public.loyalty_accounts set points = greatest(points - e.qty, 0), updated_at = now() where id = a.id returning * into a;
      end if;
      insert into public.loyalty_ledger (shop_id, customer_id, unit, kind, qty, balance, bill_id, reason)
      values (b.shop_id, e.customer_id, e.unit, 'take_back',
              case when e.unit = 'stamp' then a.stamps else a.points end - v_old,
              case when e.unit = 'stamp' then a.stamps else a.points end, b.id, 'undone');
    end if;
    return;
  end if;
  if v_last = 'earn' or v_cust is null then return; end if;
  select * into s from public.shop_loyalty_settings where shop_id = b.shop_id;
  if not found or s.kind = 'off' then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('loyalty:' || v_cust::text, 0));
  v_unit := case s.kind when 'stamps' then 'stamp' else 'point' end;
  select coalesce(sum(greatest(o.subtotal - o.discount, 0)), 0) into v_base
  from public.orders o where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused');
  select c.added_by_name into v_by from public.table_bill_customers c where c.bill_id = b.id and c.customer_id = v_cust;
  if not ('dine_in' = any (s.earn_types)) then v_skip := 'type_off';
  elsif s.kind = 'stamps' and v_base < s.stamp_min then v_skip := 'below_min';
  elsif s.kind = 'points' and private.loyalty_points(v_base, s.points_per_usd) <= 0 then v_skip := 'zero';
  end if;
  a := private.loyalty_account(b.shop_id, v_cust);
  if v_skip is not null then
    if not exists (select 1 from public.loyalty_ledger where bill_id = b.id and kind in ('earn', 'skip')) then
      insert into public.loyalty_ledger (shop_id, customer_id, unit, kind, qty, balance, bill_id, reason, by_name)
      values (b.shop_id, v_cust, v_unit, 'skip', 0, case when v_unit = 'stamp' then a.stamps else a.points end, b.id, v_skip, v_by);
    end if;
    return;
  end if;
  v_qty := case when s.kind = 'stamps' then 1 else private.loyalty_points(v_base, s.points_per_usd) end;
  update public.loyalty_accounts set
    stamps = stamps + case when v_unit = 'stamp' then v_qty else 0 end,
    points = points + case when v_unit = 'point' then v_qty else 0 end,
    last_earn_at = now(),
    expires_at = case when s.expiry_months is null then null else now() + make_interval(months => s.expiry_months) end,
    updated_at = now()
  where id = a.id returning * into a;
  insert into public.loyalty_ledger (shop_id, customer_id, unit, kind, qty, balance, bill_id, by_name)
  values (b.shop_id, v_cust, v_unit, 'earn', v_qty, case when v_unit = 'stamp' then a.stamps else a.points end, b.id, v_by);
  if v_unit = 'stamp' then
    perform private.loyalty_fill_cards(a.id, null);
  end if;
end;
$$;

create function private.on_bill_loyalty()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.loyalty_settle_bill(new);
  return null;
end;
$$;
create trigger table_bills_loyalty
  after update of status on public.table_bills
  for each row when (old.status is distinct from new.status)
  execute function private.on_bill_loyalty();

-- The staff member's name for history lines ("added by Rana").
create function private.member_name()
returns text
language sql stable security definer set search_path = ''
as $$
  select left(coalesce((select nullif(split_part(u.email, '@', 1), '') from auth.users u where u.id = (select auth.uid())), 'Shop'), 100)
$$;

-- ---------------------------------------------------------------------
-- Table bills: server-only (the customer's phone) + members
-- ---------------------------------------------------------------------
-- A phone opened from the My orders link joins the bill (server only; the bill comes from the signed
-- table cookie, the device from the My orders cookie).
create function public.table_link_customer(p_bill uuid, p_device text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  b      public.table_bills%rowtype;
  v_cust uuid;
begin
  select * into b from public.table_bills where id = p_bill and status = 'open';
  if not found then return false; end if;
  v_cust := private.device_customer(b.shop_id, p_device);
  if v_cust is null then return false; end if;
  insert into public.table_bill_customers (shop_id, bill_id, customer_id) values (b.shop_id, b.id, v_cust)
  on conflict (bill_id, customer_id) do nothing;
  return true;
end;
$$;

-- "Use a reward on this bill" (server only). p_pick = {"wallet": id} | {"points": id} | null (= take it off).
create function public.table_bill_reward(p_bill uuid, p_device text, p_pick jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  b      public.table_bills%rowtype;
  r      public.customer_rewards%rowtype;
  v_cust uuid;
  v_base numeric;
begin
  select * into b from public.table_bills where id = p_bill and status = 'open' for update;
  if not found then raise exception 'table_session_ended' using errcode = 'P0010'; end if;
  v_cust := private.device_customer(b.shop_id, p_device);
  if v_cust is null then raise exception 'reward_not_linked' using errcode = 'P0010'; end if;
  insert into public.table_bill_customers (shop_id, bill_id, customer_id) values (b.shop_id, b.id, v_cust)
  on conflict (bill_id, customer_id) do nothing;
  if b.reward_id is not null then
    if not exists (select 1 from public.customer_rewards where id = b.reward_id and customer_id = v_cust) then
      raise exception 'reward_bill_taken' using errcode = 'P0010';
    end if;
    perform private.release_reward(b.reward_id, 'changed');
    update public.table_bills set reward_id = null where id = b.id;
  end if;
  if p_pick is not null and jsonb_typeof(p_pick) = 'object' then
    select coalesce(sum(o.subtotal - o.discount), 0) into v_base
    from public.orders o where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused');
    r := private.reward_take(b.shop_id, v_cust, p_pick, 'dine_in', v_base);
    update public.customer_rewards set state = 'held', bill_id = b.id where id = r.id;
    update public.table_bills set reward_id = r.id, customer_id = v_cust where id = b.id;
    perform private.bill_history(b.id, null, 'Reward chosen', null, private.reward_label(r), null, 'Customer');
  end if;
  perform private.bill_reward_sync(b.id);
  select * into b from public.table_bills where id = b.id;
  return jsonb_build_object('label', b.reward_label, 'amount', b.reward_amount);
end;
$$;

-- Members: type the customer's phone on the bill (history says who added it).
create function public.table_bill_add_phone(p_bill uuid, p_phone text, p_name text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  b      public.table_bills%rowtype := private.member_bill_for_update(p_bill);
  v_ph   text := private.normalize_lb_phone(p_phone);
  v_cust uuid;
  v_by   text := private.member_name();
begin
  if b.status <> 'open' then raise exception 'This bill is not open'; end if;
  if v_ph is null then raise exception 'Enter a Lebanese mobile number' using errcode = '22023'; end if;
  select id into v_cust from public.customers where shop_id = b.shop_id and phone = v_ph;
  if v_cust is null then
    insert into public.customers (shop_id, name, phone)
    values (b.shop_id, coalesce(nullif(left(btrim(coalesce(p_name, '')), 100), ''), 'Guest'), v_ph)
    returning id into v_cust;
  end if;
  insert into public.table_bill_customers (shop_id, bill_id, customer_id, added_by, added_by_name)
  values (b.shop_id, b.id, v_cust, (select auth.uid()), v_by)
  on conflict (bill_id, customer_id) do nothing;
  perform private.bill_history(b.id, null, 'Customer phone added', null, '•••' || right(v_ph, 3), null, v_by);
  return jsonb_build_object('customer_id', v_cust);
end;
$$;

-- Members: who earns on this bill (one of its phones).
create function public.table_bill_set_customer(p_bill uuid, p_customer uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  b public.table_bills%rowtype := private.member_bill_for_update(p_bill);
begin
  if b.status <> 'open' then raise exception 'This bill is not open'; end if;
  if not exists (select 1 from public.table_bill_customers c where c.bill_id = b.id and c.customer_id = p_customer) then
    raise exception 'This phone is not on the bill' using errcode = '22023';
  end if;
  if b.reward_id is not null and not exists (select 1 from public.customer_rewards r where r.id = b.reward_id and r.customer_id = p_customer) then
    raise exception 'Remove the reward first: it belongs to another phone' using errcode = '22023';
  end if;
  update public.table_bills set customer_id = p_customer where id = b.id;
end;
$$;

-- Members: take the reward off the bill (it goes back to the customer).
create function public.table_bill_reward_remove(p_bill uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  b public.table_bills%rowtype := private.member_bill_for_update(p_bill);
begin
  if b.status <> 'open' then raise exception 'This bill is not open'; end if;
  if b.reward_id is null then return; end if;
  perform private.release_reward(b.reward_id, 'removed');
  perform private.bill_history(b.id, null, 'Reward removed', b.reward_label, null, null, private.member_name());
  update public.table_bills set reward_id = null where id = b.id;
  perform private.bill_reward_sync(b.id);
end;
$$;

-- Members: the bill's phones + the reward (Tables board / check page).
create function public.table_bill_loyalty(p_bill uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  b public.table_bills%rowtype;
  s public.shop_loyalty_settings%rowtype;
begin
  select * into b from public.table_bills where id = p_bill;
  if not found or not private.is_shop_member(b.shop_id) then raise exception 'Not your bill' using errcode = '42501'; end if;
  select * into s from public.shop_loyalty_settings where shop_id = b.shop_id;
  return jsonb_build_object(
    'kind', s.kind,
    'customer_id', private.bill_customer(b),
    'chosen', b.customer_id is not null,
    'reward', case when b.reward_id is not null then jsonb_build_object('label', b.reward_label, 'amount', b.reward_amount) end,
    'customers', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', c.customer_id, 'name', split_part(btrim(cu.name), ' ', 1), 'phone_end', right(cu.phone, 3),
        'added_by', c.added_by_name,
        'stamps', a.stamps, 'points', a.points) order by c.created_at, c.id), '[]'::jsonb)
      from public.table_bill_customers c join public.customers cu on cu.id = c.customer_id
      left join public.loyalty_accounts a on a.shop_id = c.shop_id and a.customer_id = c.customer_id
      where c.bill_id = b.id),
    'per_card', s.stamps_per_card);
end;
$$;

-- ---------------------------------------------------------------------
-- The customer's own loyalty (server only: My orders → Rewards, checkout, table page)
-- ---------------------------------------------------------------------
create function public.loyalty_my(p_shop_id uuid, p_device text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_cust uuid;
  s      public.shop_loyalty_settings%rowtype;
  a      public.loyalty_accounts%rowtype;
  p      public.products%rowtype;
begin
  perform private.hit('my', p_ip);
  v_cust := private.device_customer(p_shop_id, p_device);
  if v_cust is null then return null; end if;
  perform private.loyalty_expire(p_shop_id);
  select * into s from public.shop_loyalty_settings where shop_id = p_shop_id;
  select * into a from public.loyalty_accounts where shop_id = p_shop_id and customer_id = v_cust;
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
      from public.customer_rewards r where r.shop_id = p_shop_id and r.customer_id = v_cust and r.state = 'ready'
        and (r.expires_at is null or r.expires_at > now())),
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
        from public.loyalty_ledger l where l.shop_id = p_shop_id and l.customer_id = v_cust
        order by l.created_at desc limit 50) h),
    -- Delivered / picked up but not paid yet (the courier still has the cash): "Stamp coming soon".
    'coming', (select coalesce(jsonb_agg(o.display_number order by o.created_at desc), '[]'::jsonb)
      from public.orders o where o.shop_id = p_shop_id and o.customer_id = v_cust and o.table_bill_id is null
        and o.stage in ('delivered', 'picked_up') and o.status = 'pending'
        and o.method = any (s.earn_types) and s.kind <> 'off'
        and not exists (select 1 from public.loyalty_ledger l where l.order_id = o.id))
  );
end;
$$;

-- ---------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------
revoke all on function private.money_text(numeric), private.reward_label(public.customer_rewards),
  private.free_unit(public.order_items), private.order_tva_recalc(uuid),
  private.reward_amount_for(public.customer_rewards, numeric, numeric), private.release_reward(uuid, text),
  private.reward_take(uuid, uuid, jsonb, text, numeric), private.apply_order_reward(uuid, jsonb, text),
  private.bill_reward_sync(uuid), private.on_round_reward(), private.bill_customer(public.table_bills),
  private.loyalty_settle_bill(public.table_bills), private.on_bill_loyalty(), private.member_name()
  from public, anon, authenticated;

revoke all on function public.table_link_customer(uuid, text), public.table_bill_reward(uuid, text, jsonb),
  public.loyalty_my(uuid, text, text) from public, anon, authenticated;
grant execute on function public.table_link_customer(uuid, text), public.table_bill_reward(uuid, text, jsonb),
  public.loyalty_my(uuid, text, text) to service_role;

revoke all on function public.table_bill_add_phone(uuid, text, text), public.table_bill_set_customer(uuid, uuid),
  public.table_bill_reward_remove(uuid), public.table_bill_loyalty(uuid) from public, anon;
grant execute on function public.table_bill_add_phone(uuid, text, text), public.table_bill_set_customer(uuid, uuid),
  public.table_bill_reward_remove(uuid), public.table_bill_loyalty(uuid) to authenticated;
