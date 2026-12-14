-- Step 12 Part 1 = groundwork (no new screens yet).
-- 1. orders.source: website | table | whatsapp | instagram | phone | other | counter (reports later). Table rounds
--    were saved as 'website' → 'table' (a BEFORE INSERT trigger sets it for new rounds); old 'manual' → 'other'.
--    Website + table orders start unconfirmed; orders the SHOP enters start pending (status guard).
-- 2. Rights: ONE helper private.can(shop, action) / private.require_right(shop, action). Actions: create_order,
--    edit_order, change_price, give_discount, change_delivery_fee, exchange, refund. For now change_price /
--    give_discount / change_delivery_fee = owners, the rest = owners + staff; anyone else = nothing.
--    (Later an owner setting per shop replaces the rule inside can(); callers don't change.) = lib/backoffice/rights.ts
-- 3. shops.exchange_days (default 3, null = no limit; owners; Settings → Orders comes with the Exchange part).
-- 4. Loyalty only for orders the CUSTOMER places online (website, table QR): orders the shop enters never earn,
--    never get a game play, never use a reward, never show "Stamp coming soon" (private.online_order).
-- 5. Table bills earn ONLY for customers who joined from their own signed-in phone: staff can't add an email any
--    more (table_bill_add_email dropped); emails staff added on OPEN bills are removed; staff still pick who earns
--    among the customers who joined.
-- Every DELETE / UPDATE has a WHERE (Supabase pg_safeupdate).

-- ---------------------------------------------------------------------
-- 1. Order sources
-- ---------------------------------------------------------------------
alter table public.orders drop constraint if exists orders_source_check;
update public.orders set source = 'table' where table_bill_id is not null and source <> 'table';
update public.orders set source = 'other' where source = 'manual';
-- The updates above queue the (deferred) total check; run it now, or Postgres refuses the ALTER TABLE below
-- ("pending trigger events").
set constraints all immediate;
alter table public.orders add constraint orders_source_check
  check (source in ('website', 'table', 'whatsapp', 'instagram', 'phone', 'other', 'counter'));

-- Placed by the customer online (website or a table QR) = the only orders loyalty looks at.
create function private.online_order(o public.orders)
returns boolean
language sql immutable set search_path = ''
as $$ select o.source in ('website', 'table') $$;
revoke all on function private.online_order(public.orders) from public, anon, authenticated;

-- A table round is always source 'table' (runs before the other BEFORE INSERT triggers: name order).
create function private.order_source_default()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.table_bill_id is not null then new.source := 'table'; end if;
  return new;
end;
$$;
create trigger orders_aa_source
  before insert on public.orders
  for each row execute function private.order_source_default();
revoke all on function private.order_source_default() from public, anon, authenticated;

create or replace function private.guard_order_status()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- The customer's own orders (website, table QR) wait for the shop; orders the shop enters are confirmed.
    if new.source in ('website', 'table') and new.status <> 'unconfirmed' then
      raise exception 'New website orders must start as unconfirmed';
    end if;
    if new.source not in ('website', 'table') and new.status <> 'pending' then
      raise exception 'Orders entered by the shop must start as pending';
    end if;
    return new;
  end if;

  if new.status is distinct from old.status then
    if not (
         (old.status = 'unconfirmed' and new.status in ('pending', 'cancelled'))
      or (old.status = 'pending'     and new.status in ('paid', 'cancelled', 'refused'))
      -- Step 12 only: edit_order() reopens a paid invoice (see top of file)
      or (old.status = 'paid' and new.status = 'pending'
          and coalesce(current_setting('app.reopen_paid_order', true), '') = 'on')
    ) then
      raise exception 'An order cannot go from % to %', old.status, new.status;
    end if;

    if new.status = 'paid' then
      new.paid_at := now();
    elsif old.status = 'paid' then
      new.paid_at := null;
    end if;
  end if;
  return new;
end;
$$;

create or replace function private.write_order_history()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_text  text;
  v_label text;
begin
  if tg_op = 'INSERT' then
    v_text := case when new.source in ('website', 'table') then 'Order placed on the website' else 'Order created' end;
  elsif new.status is distinct from old.status then
    v_text := case new.status
      when 'pending'   then case when old.status = 'paid' then 'Reopened for editing' else 'Order confirmed' end
      when 'paid'      then 'Marked as paid'
      when 'cancelled' then 'Cancelled: ' || coalesce(new.cancel_reason, '')
      when 'refused'   then 'Marked as refused (customer refused the delivery)'
      else 'Status changed to ' || new.status
    end;
  else
    return null;
  end if;

  v_label := case
    when v_uid is not null then 'Shop'
    when tg_op = 'INSERT' and new.source in ('website', 'table') then 'Customer'
    else 'System'
  end;

  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (new.shop_id, new.id, v_text, v_uid, v_label);
  return null;
end;
$$;

-- ---------------------------------------------------------------------
-- 2. Rights (ONE place)
-- ---------------------------------------------------------------------
create function private.can(p_shop uuid, p_action text)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_action is null or p_action not in ('create_order', 'edit_order', 'change_price', 'give_discount',
                                          'change_delivery_fee', 'exchange', 'refund') then
    raise exception 'Unknown action %', p_action using errcode = '22023';
  end if;
  if p_shop is null or not private.is_shop_member(p_shop) then return false; end if;
  -- Temporary rule (an owner setting per shop later): prices, discounts and delivery fees = owners.
  if p_action in ('change_price', 'give_discount', 'change_delivery_fee') then
    return private.is_shop_owner(p_shop);
  end if;
  return true;
end;
$$;

-- Raises "You can't …" (42501) when the signed-in member may not do it.
create function private.require_right(p_shop uuid, p_action text)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.can(p_shop, p_action) then
    raise exception 'right_missing: %', p_action using errcode = '42501';
  end if;
end;
$$;
revoke all on function private.can(uuid, text), private.require_right(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- 3. Exchange days (owners; null = no limit)
-- ---------------------------------------------------------------------
alter table public.shops
  add column exchange_days integer default 3 check (exchange_days is null or exchange_days between 1 and 365);

-- ---------------------------------------------------------------------
-- 4. Loyalty only for orders placed online
-- ---------------------------------------------------------------------
create or replace function private.on_order_loyalty()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.online_order(new) then return null; end if;  -- orders the shop enters never earn
  perform private.loyalty_settle(new);
  return null;
end;
$$;

create or replace function private.on_order_game()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.online_order(new) then return null; end if;  -- no play for orders the shop enters
  perform private.game_settle(new);
  return null;
exception when others then
  -- Never block an order because of the game.
  raise warning 'game_settle failed for order %: %', new.id, sqlerrm;
  return null;
end;
$$;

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
  if o.table_bill_id is not null or not private.online_order(o) then raise exception 'reward_gone' using errcode = 'P0010'; end if;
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

-- My account: "Stamp coming soon" only for website orders.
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
        and o.stage in ('delivered', 'picked_up') and o.status = 'pending' and o.source = 'website'
        and o.method = any (s.earn_types) and s.kind <> 'off'
        and not exists (select 1 from public.loyalty_ledger l where l.order_id = o.id))
  );
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Table bills: only customers who joined from their own phone
-- ---------------------------------------------------------------------
drop function public.table_bill_add_email(uuid, text);
delete from public.table_bill_accounts c using public.table_bills b
 where b.id = c.bill_id and b.status = 'open' and c.added_by is not null;
update public.table_bills b set account_id = null
 where b.status = 'open' and b.account_id is not null
   and not exists (select 1 from public.table_bill_accounts c where c.bill_id = b.id and c.account_id = b.account_id);
create or replace function private.bill_account(b public.table_bills)
returns uuid
language sql stable security definer set search_path = ''
as $$
  -- Only customers who joined from their own signed-in phone (added_by null); the one staff picked first.
  select c.account_id from public.table_bill_accounts c
  where c.bill_id = b.id and c.added_by is null
  order by (c.account_id = b.account_id) desc nulls last, c.created_at, c.id
  limit 1
$$;

create or replace function public.table_bill_set_account(p_bill uuid, p_account uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  b public.table_bills%rowtype := private.member_bill_for_update(p_bill);
begin
  if b.status <> 'open' then raise exception 'This bill is not open'; end if;
  if not exists (select 1 from public.table_bill_accounts c where c.bill_id = b.id and c.account_id = p_account and c.added_by is null) then
    raise exception 'This customer is not on the bill' using errcode = '22023';
  end if;
  if b.reward_id is not null and not exists (select 1 from public.customer_rewards r where r.id = b.reward_id and r.account_id = p_account) then
    raise exception 'Remove the reward first: it belongs to another customer' using errcode = '22023';
  end if;
  update public.table_bills set account_id = p_account where id = b.id;
end;
$$;

-- Tables board: only the customers who joined from their own phone.
create or replace function public.table_bill_loyalty(p_bill uuid)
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
    'customer_id', private.bill_account(b),
    'chosen', b.account_id is not null,
    'reward', case when b.reward_id is not null then jsonb_build_object('label', b.reward_label, 'amount', b.reward_amount) end,
    'customers', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', c.account_id, 'name', private.account_name(c.account_id), 'email', ca.email,
        'added_by', c.added_by_name,
        'stamps', a.stamps, 'points', a.points) order by c.created_at, c.id), '[]'::jsonb)
      from public.table_bill_accounts c join public.customer_accounts ca on ca.id = c.account_id
      left join public.loyalty_accounts a on a.shop_id = c.shop_id and a.account_id = c.account_id
      where c.bill_id = b.id and c.added_by is null),
    'per_card', s.stamps_per_card);
end;
$$;
