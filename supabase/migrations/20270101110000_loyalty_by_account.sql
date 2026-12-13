-- =====================================================================
-- Loyalty belongs to the customer's EMAIL account (per shop), not the phone.
--
-- * loyalty_accounts / loyalty_ledger / customer_rewards get account_id; the
--   older phone rows (customer_id) stay in the tables but are never shown.
-- * Orders earn only with an account (an email at checkout). Using a reward
--   needs the sign-in on THIS device (place_order_pay's p_extras.account_token,
--   read by the server from the httpOnly sf_acct cookie) AND the order's email
--   = the signed-in email: reward_signin / reward_email otherwise.
-- * Table bills: signed-in customers who send a round join the bill
--   (table_link_account); staff can add an email (table_bill_add_email,
--   "added by <name>") and pick who earns (table_bill_set_account).
-- * account_view(shop, token, with_orders) replaces my_orders + loyalty_my:
--   email, first name, orders, saved addresses, rewards. SERVER ONLY.
-- * Owners correct an order's email (order_set_email) until it has earned
--   (history "Email corrected by <name>"); staff can't.
-- * The phone "My orders" functions, customer_devices and the sf_my cookie
--   are gone. customer_my_links stays (unused) until it is dropped later.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------
alter table public.loyalty_accounts
  alter column customer_id drop not null,
  add column account_id uuid,
  add constraint loyalty_accounts_account_fk foreign key (account_id, shop_id)
    references public.customer_accounts (id, shop_id) on delete cascade,
  add constraint loyalty_accounts_account_key unique (shop_id, account_id);

alter table public.loyalty_ledger
  alter column customer_id drop not null,
  add column account_id uuid,
  add constraint loyalty_ledger_account_fk foreign key (account_id, shop_id)
    references public.customer_accounts (id, shop_id) on delete cascade;
create index loyalty_ledger_account_idx on public.loyalty_ledger (shop_id, account_id, created_at desc) where account_id is not null;

alter table public.customer_rewards
  alter column customer_id drop not null,
  add column account_id uuid,
  add constraint customer_rewards_account_fk foreign key (account_id, shop_id)
    references public.customer_accounts (id, shop_id) on delete cascade;
create index customer_rewards_account_idx on public.customer_rewards (shop_id, account_id, state) where account_id is not null;

-- Table bills: who earns = an account.
alter table public.table_bills drop column customer_id;
alter table public.table_bills
  add column account_id uuid,
  add constraint table_bills_account_fk foreign key (account_id, shop_id)
    references public.customer_accounts (id, shop_id);

drop table public.table_bill_customers;
create table public.table_bill_accounts (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  shop_id       uuid not null references public.shops (id) on delete cascade,
  bill_id       uuid not null references public.table_bills (id) on delete cascade,
  account_id    uuid not null,
  added_by      uuid,
  added_by_name text check (char_length(added_by_name) <= 100),
  unique (bill_id, account_id),
  foreign key (account_id, shop_id) references public.customer_accounts (id, shop_id) on delete cascade
);
alter table public.table_bill_accounts enable row level security;
revoke all on public.table_bill_accounts from public, anon, authenticated;
grant select on public.table_bill_accounts to service_role;

-- ---------------------------------------------------------------------
-- 2. Earning (same rules as before, on the account)
-- ---------------------------------------------------------------------
drop function private.loyalty_account(uuid, uuid);
create function private.loyalty_account(p_shop uuid, p_account uuid)
returns public.loyalty_accounts
language plpgsql security definer set search_path = ''
as $$
declare
  a public.loyalty_accounts;
begin
  perform pg_advisory_xact_lock(hashtextextended('loyalty:' || p_account::text, 0));
  insert into public.loyalty_accounts (shop_id, account_id) values (p_shop, p_account)
  on conflict (shop_id, account_id) do nothing;
  select * into a from public.loyalty_accounts
  where shop_id = p_shop and account_id = p_account for update;
  return a;
end;
$$;

create or replace function private.loyalty_fill_cards(p_account uuid, p_order uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  a  public.loyalty_accounts;
  s  public.shop_loyalty_settings;
  p  public.products;
  v_option text;
  v_reward uuid;
begin
  select * into a from public.loyalty_accounts where id = p_account for update;
  select * into s from public.shop_loyalty_settings where shop_id = a.shop_id;
  while a.stamps >= s.stamps_per_card loop
    v_option := null;
    if s.card_reward_kind = 'free_item' then
      select * into p from public.products where id = s.card_reward_product_id and shop_id = a.shop_id;
      if not found then return; end if;  -- the reward item is gone: the card waits until the owner fixes it
      if s.card_reward_variant_id is not null then
        select label into v_option from public.product_variants where id = s.card_reward_variant_id;
      end if;
    elsif s.card_reward_value is null then
      return;
    end if;
    insert into public.customer_rewards (shop_id, account_id, source, kind, value, product_id, variant_id,
                                         item_name, option_label, expires_at, earned_order_id)
    values (a.shop_id, a.account_id, 'card', s.card_reward_kind,
            case when s.card_reward_kind = 'free_item' then null else s.card_reward_value end,
            case when s.card_reward_kind = 'free_item' then p.id end,
            case when s.card_reward_kind = 'free_item' then s.card_reward_variant_id end,
            case when s.card_reward_kind = 'free_item' then p.name end, v_option,
            case when s.card_reward_days is null then null else now() + make_interval(days => s.card_reward_days) end,
            p_order)
    returning id into v_reward;
    update public.loyalty_accounts
      set stamps = stamps - s.stamps_per_card, cards_done = cards_done + 1, updated_at = now()
      where id = a.id
      returning * into a;
    insert into public.loyalty_ledger (shop_id, account_id, unit, kind, qty, balance, order_id, reward_id)
    values (a.shop_id, a.account_id, 'stamp', 'card_full', -s.stamps_per_card, a.stamps, p_order, v_reward);
  end loop;
end;
$$;

-- An earned order stops being "done": give back what it earned (to the account it earned for).
create or replace function private.loyalty_take_back(o public.orders, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  e  public.loyalty_ledger;
  a  public.loyalty_accounts;
  c  record;
  v_new integer;
begin
  select * into e from public.loyalty_ledger where order_id = o.id and kind = 'earn' order by created_at desc limit 1;
  if e.account_id is null then return; end if;  -- an older phone row: nothing to give back here
  a := private.loyalty_account(o.shop_id, e.account_id);
  if e.unit = 'stamp' then
    for c in
      select l.qty, r.id as reward from public.loyalty_ledger l
      join public.customer_rewards r on r.id = l.reward_id
      where l.order_id = o.id and l.kind = 'card_full' and r.state = 'ready'
        and not exists (select 1 from public.loyalty_ledger u where u.kind = 'card_undone' and u.reward_id = r.id)
    loop
      update public.customer_rewards set state = 'revoked' where id = c.reward;
      update public.loyalty_accounts set stamps = stamps - c.qty, cards_done = greatest(cards_done - 1, 0), updated_at = now()
        where id = a.id returning * into a;
      insert into public.loyalty_ledger (shop_id, account_id, unit, kind, qty, balance, order_id, reward_id)
      values (a.shop_id, a.account_id, 'stamp', 'card_undone', -c.qty, a.stamps, o.id, c.reward);
    end loop;
    v_new := greatest(a.stamps - e.qty, 0);
    update public.loyalty_accounts set stamps = v_new, updated_at = now() where id = a.id;
  else
    v_new := greatest(a.points - e.qty, 0);
    update public.loyalty_accounts set points = v_new, updated_at = now() where id = a.id;
  end if;
  insert into public.loyalty_ledger (shop_id, account_id, unit, kind, qty, balance, order_id, reason)
  values (o.shop_id, e.account_id, e.unit, 'take_back',
          v_new - case when e.unit = 'stamp' then a.stamps else a.points end, v_new, o.id, p_reason);
end;
$$;

-- Gives a held / used reward back: points are refunded (the row is closed), a card / game reward
-- is ready again (or expired if its date passed). Older phone rewards refund their phone row.
create or replace function private.release_reward(p_reward uuid, p_reason text)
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
    if r.account_id is not null then
      a := private.loyalty_account(r.shop_id, r.account_id);
    else
      select * into a from public.loyalty_accounts where shop_id = r.shop_id and customer_id = r.customer_id for update;
      if not found then return; end if;
    end if;
    update public.loyalty_accounts set points = points + r.points_cost, updated_at = now() where id = a.id returning * into a;
    insert into public.loyalty_ledger (shop_id, account_id, customer_id, unit, kind, qty, balance, order_id, bill_id, reward_id, reason)
    values (r.shop_id, r.account_id, case when r.account_id is null then r.customer_id end, 'point', 'refund',
            r.points_cost, a.points, r.order_id, r.bill_id, r.id, p_reason);
  else
    update public.customer_rewards
       set state = case when expires_at is not null and expires_at < now() then 'expired' else 'ready' end,
           order_id = null, bill_id = null, used_at = null, used_amount = null
     where id = r.id;
  end if;
end;
$$;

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
  if o.table_bill_id is not null then return; end if;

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

  if v_last = 'earn' or o.account_id is null then return; end if;  -- once only; no email = no loyalty
  perform pg_advisory_xact_lock(hashtextextended('loyalty:' || o.account_id::text, 0));
  select * into s from public.shop_loyalty_settings where shop_id = o.shop_id;
  if not found or s.kind = 'off' then return; end if;
  v_unit := case s.kind when 'stamps' then 'stamp' else 'point' end;
  v_base := private.loyalty_base(o);

  if not (o.method = any (s.earn_types)) then v_skip := 'type_off';
  elsif s.kind = 'stamps' and v_base < s.stamp_min then v_skip := 'below_min';
  elsif s.kind = 'points' and private.loyalty_points(v_base, s.points_per_usd) <= 0 then v_skip := 'zero';
  end if;

  a := private.loyalty_account(o.shop_id, o.account_id);
  if v_skip is not null then
    if not exists (select 1 from public.loyalty_ledger where order_id = o.id and kind in ('earn', 'skip')) then
      insert into public.loyalty_ledger (shop_id, account_id, unit, kind, qty, balance, order_id, reason)
      values (o.shop_id, o.account_id, v_unit, 'skip', 0,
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
  insert into public.loyalty_ledger (shop_id, account_id, unit, kind, qty, balance, order_id)
  values (o.shop_id, o.account_id, v_unit, 'earn', v_qty, case when v_unit = 'stamp' then a.stamps else a.points end, o.id);
  if v_unit = 'stamp' then
    perform private.loyalty_fill_cards(a.id, o.id);
  end if;
end;
$$;

create or replace function private.loyalty_expire(p_shop uuid default null)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  a   public.loyalty_accounts;
  v_n integer := 0;
begin
  for a in
    select * from public.loyalty_accounts
    where (p_shop is null or shop_id = p_shop) and expires_at < now() and (stamps > 0 or points > 0)
    for update
  loop
    if a.stamps > 0 then
      insert into public.loyalty_ledger (shop_id, account_id, customer_id, unit, kind, qty, balance)
      values (a.shop_id, a.account_id, a.customer_id, 'stamp', 'expire', -a.stamps, 0);
    end if;
    if a.points > 0 then
      insert into public.loyalty_ledger (shop_id, account_id, customer_id, unit, kind, qty, balance)
      values (a.shop_id, a.account_id, a.customer_id, 'point', 'expire', -a.points, 0);
    end if;
    update public.loyalty_accounts set stamps = 0, points = 0, updated_at = now() where id = a.id;
    v_n := v_n + 1;
  end loop;
  update public.customer_rewards set state = 'expired'
  where (p_shop is null or shop_id = p_shop) and state = 'ready' and expires_at < now();
  return v_n;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Using a reward (checkout + table bill)
-- ---------------------------------------------------------------------
drop function private.reward_take(uuid, uuid, jsonb, text, numeric);
create function private.reward_take(p_shop uuid, p_account uuid, p_pick jsonb, p_method text, p_base numeric)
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
  a := private.loyalty_account(p_shop, p_account);  -- locks this account's loyalty
  if coalesce(p_pick ->> 'wallet', '') ~* '^[0-9a-f-]{36}$' then
    v_id := (p_pick ->> 'wallet')::uuid;
    select * into r from public.customer_rewards
    where id = v_id and shop_id = p_shop and account_id = p_account and state = 'ready'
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
    insert into public.customer_rewards (shop_id, account_id, source, kind, value, product_id, variant_id, item_name,
                                         option_label, name, loyalty_reward_id, points_cost, min_order, state)
    values (p_shop, p_account, 'points', lr.kind, case when lr.kind = 'free_item' then null else lr.value end,
            lr.product_id, lr.variant_id,
            (select p.name from public.products p where p.id = lr.product_id), v_option,
            lr.name, lr.id, lr.cost, lr.min_order, 'ready')
    returning * into r;
    if r.kind = 'free_item' and r.item_name is null then raise exception 'reward_gone' using errcode = 'P0010'; end if;
    update public.loyalty_accounts set points = points - lr.cost, updated_at = now() where id = a.id returning * into a;
    insert into public.loyalty_ledger (shop_id, account_id, unit, kind, qty, balance, reward_id)
    values (p_shop, p_account, 'point', 'spend', -lr.cost, a.points, r.id);
  else
    raise exception 'reward_gone' using errcode = 'P0010';
  end if;
  if p_base < r.min_order then
    raise exception 'reward_min' using errcode = 'P0010', detail = jsonb_build_object('min', r.min_order)::text;
  end if;
  return r;
end;
$$;

-- Checkout: the chosen reward on a just-placed order. Only for the account signed in on THIS device,
-- and only when the order's email is that account's email.
drop function private.apply_order_reward(uuid, jsonb, text);
create function private.apply_order_reward(p_order uuid, p_pick jsonb, p_token text)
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

-- place_order_pay v3 (same signature): + the customer's email, then the reward.
--   p_extras.email = the checkout's email field (optional); p_extras.account_token = the server's
--   sf_acct cookie (never typed); p_extras.reward = {"wallet": id} | {"points": id}.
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
  v_email text := nullif(btrim(coalesce(p_extras ->> 'email', '')), '');
begin
  if coalesce(p_payment, '') not in ('cod', 'whish') then
    raise exception 'Unknown payment method' using errcode = '22023';
  end if;
  if v_email is not null and private.email_clean(v_email) is null then
    raise exception 'email_bad' using errcode = 'P0010';
  end if;
  perform set_config('app.order_payment', p_payment, true);
  r := public.place_order(p_shop_slug, p_customer_name, p_customer_phone, p_method, p_governorate, p_district,
                          p_city, p_neighbourhood, p_street, p_details, p_notes, p_items, p_policy_accepted,
                          coalesce(p_extras, '{}'::jsonb) - 'reward' - 'my_device' - 'email' - 'account_token');
  perform set_config('app.order_payment', '', true);
  if coalesce((r ->> 'ok')::boolean, false) and r ? 'order_id' then
    if v_email is not null then
      perform private.set_order_email((r ->> 'order_id')::uuid, v_email);
      r := r || jsonb_build_object('has_email', true);
    end if;
    -- The reward (checked against the order just placed; a refusal undoes the whole order).
    if jsonb_typeof(p_extras -> 'reward') = 'object' then
      v_rew := private.apply_order_reward((r ->> 'order_id')::uuid, p_extras -> 'reward', p_extras ->> 'account_token');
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
      r := r || jsonb_build_object('courier_fee', o.courier_fee, 'whish_amount', o.total,
                                   'delivery_fee', o.courier_fee, 'total', o.total + o.courier_fee);
    end if;
  end if;
  return r;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Table bills
-- ---------------------------------------------------------------------
drop function private.bill_customer(public.table_bills);
create function private.bill_account(b public.table_bills)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select coalesce(b.account_id,
                  (select c.account_id from public.table_bill_accounts c where c.bill_id = b.id order by c.created_at, c.id limit 1))
$$;

create or replace function private.loyalty_settle_bill(b public.table_bills)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  s       public.shop_loyalty_settings;
  a       public.loyalty_accounts;
  e       public.loyalty_ledger;
  v_acc   uuid := private.bill_account(b);
  v_last  text;
  v_unit  text;
  v_base  numeric;
  v_qty   integer;
  v_skip  text;
  v_by    text;
  v_old   integer;
begin
  if b.reward_id is not null then
    if b.status = 'closed' then
      if b.reward_amount > 0 then
        update public.customer_rewards set state = 'used', used_at = coalesce(used_at, now()), used_amount = b.reward_amount
        where id = b.reward_id and state = 'held';
      else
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
    if v_last = 'earn' and e.account_id is not null then
      a := private.loyalty_account(b.shop_id, e.account_id);
      v_old := case when e.unit = 'stamp' then a.stamps else a.points end;
      if e.unit = 'stamp' then
        update public.loyalty_accounts set stamps = greatest(stamps - e.qty, 0), updated_at = now() where id = a.id returning * into a;
      else
        update public.loyalty_accounts set points = greatest(points - e.qty, 0), updated_at = now() where id = a.id returning * into a;
      end if;
      insert into public.loyalty_ledger (shop_id, account_id, unit, kind, qty, balance, bill_id, reason)
      values (b.shop_id, e.account_id, e.unit, 'take_back',
              case when e.unit = 'stamp' then a.stamps else a.points end - v_old,
              case when e.unit = 'stamp' then a.stamps else a.points end, b.id, 'undone');
    end if;
    return;
  end if;
  if v_last = 'earn' or v_acc is null then return; end if;
  select * into s from public.shop_loyalty_settings where shop_id = b.shop_id;
  if not found or s.kind = 'off' then return; end if;
  v_unit := case s.kind when 'stamps' then 'stamp' else 'point' end;
  select coalesce(sum(greatest(o.subtotal - o.discount, 0)), 0) into v_base
  from public.orders o where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused');
  select c.added_by_name into v_by from public.table_bill_accounts c where c.bill_id = b.id and c.account_id = v_acc;
  if not ('dine_in' = any (s.earn_types)) then v_skip := 'type_off';
  elsif s.kind = 'stamps' and v_base < s.stamp_min then v_skip := 'below_min';
  elsif s.kind = 'points' and private.loyalty_points(v_base, s.points_per_usd) <= 0 then v_skip := 'zero';
  end if;
  a := private.loyalty_account(b.shop_id, v_acc);
  if v_skip is not null then
    if not exists (select 1 from public.loyalty_ledger where bill_id = b.id and kind in ('earn', 'skip')) then
      insert into public.loyalty_ledger (shop_id, account_id, unit, kind, qty, balance, bill_id, reason, by_name)
      values (b.shop_id, v_acc, v_unit, 'skip', 0, case when v_unit = 'stamp' then a.stamps else a.points end, b.id, v_skip, v_by);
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
  insert into public.loyalty_ledger (shop_id, account_id, unit, kind, qty, balance, bill_id, by_name)
  values (b.shop_id, v_acc, v_unit, 'earn', v_qty, case when v_unit = 'stamp' then a.stamps else a.points end, b.id, v_by);
  if v_unit = 'stamp' then
    perform private.loyalty_fill_cards(a.id, null);
  end if;
end;
$$;

-- A signed-in customer who sends a round joins the bill (server only: the bill comes from the signed
-- table cookie, the token from the sf_acct cookie).
drop function public.table_link_customer(uuid, text);
create function public.table_link_account(p_bill uuid, p_token text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  b     public.table_bills%rowtype;
  v_acc uuid;
begin
  select * into b from public.table_bills where id = p_bill and status = 'open';
  if not found then return false; end if;
  v_acc := private.account_of(b.shop_id, p_token);
  if v_acc is null then return false; end if;
  insert into public.table_bill_accounts (shop_id, bill_id, account_id) values (b.shop_id, b.id, v_acc)
  on conflict (bill_id, account_id) do nothing;
  return true;
end;
$$;

-- "Use a reward on this bill" (server only). p_pick = {"wallet": id} | {"points": id} | null (= take it off).
drop function public.table_bill_reward(uuid, text, jsonb);
create function public.table_bill_reward(p_bill uuid, p_token text, p_pick jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  b     public.table_bills%rowtype;
  r     public.customer_rewards%rowtype;
  v_acc uuid;
  v_base numeric;
begin
  select * into b from public.table_bills where id = p_bill and status = 'open' for update;
  if not found then raise exception 'table_session_ended' using errcode = 'P0010'; end if;
  v_acc := private.account_of(b.shop_id, p_token);
  if v_acc is null then raise exception 'reward_signin' using errcode = 'P0010'; end if;
  insert into public.table_bill_accounts (shop_id, bill_id, account_id) values (b.shop_id, b.id, v_acc)
  on conflict (bill_id, account_id) do nothing;
  if b.reward_id is not null then
    if not exists (select 1 from public.customer_rewards where id = b.reward_id and account_id = v_acc) then
      raise exception 'reward_bill_taken' using errcode = 'P0010';
    end if;
    perform private.release_reward(b.reward_id, 'changed');
    update public.table_bills set reward_id = null where id = b.id;
  end if;
  if p_pick is not null and jsonb_typeof(p_pick) = 'object' then
    select coalesce(sum(o.subtotal - o.discount), 0) into v_base
    from public.orders o where o.table_bill_id = b.id and o.status not in ('cancelled', 'refused');
    r := private.reward_take(b.shop_id, v_acc, p_pick, 'dine_in', v_base);
    update public.customer_rewards set state = 'held', bill_id = b.id where id = r.id;
    update public.table_bills set reward_id = r.id, account_id = v_acc where id = b.id;
    perform private.bill_history(b.id, null, 'Reward chosen', null, private.reward_label(r), null, 'Customer');
  end if;
  perform private.bill_reward_sync(b.id);
  select * into b from public.table_bills where id = b.id;
  return jsonb_build_object('label', b.reward_label, 'amount', b.reward_amount);
end;
$$;

-- Members: type the customer's email on the bill (history says who added it).
drop function public.table_bill_add_phone(uuid, text, text);
create function public.table_bill_add_email(p_bill uuid, p_email text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  b     public.table_bills%rowtype := private.member_bill_for_update(p_bill);
  v_acc uuid;
  v_by  text := private.member_name();
begin
  if b.status <> 'open' then raise exception 'This bill is not open'; end if;
  if private.email_clean(p_email) is null then raise exception 'Enter a valid email address' using errcode = '22023'; end if;
  v_acc := private.account_for(b.shop_id, p_email);
  insert into public.table_bill_accounts (shop_id, bill_id, account_id, added_by, added_by_name)
  values (b.shop_id, b.id, v_acc, (select auth.uid()), v_by)
  on conflict (bill_id, account_id) do nothing;
  perform private.bill_history(b.id, null, 'Customer email added', null, private.email_clean(p_email), null, v_by);
  return jsonb_build_object('account_id', v_acc);
end;
$$;

-- Members: who earns on this bill (one of its accounts).
drop function public.table_bill_set_customer(uuid, uuid);
create function public.table_bill_set_account(p_bill uuid, p_account uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  b public.table_bills%rowtype := private.member_bill_for_update(p_bill);
begin
  if b.status <> 'open' then raise exception 'This bill is not open'; end if;
  if not exists (select 1 from public.table_bill_accounts c where c.bill_id = b.id and c.account_id = p_account) then
    raise exception 'This customer is not on the bill' using errcode = '22023';
  end if;
  if b.reward_id is not null and not exists (select 1 from public.customer_rewards r where r.id = b.reward_id and r.account_id = p_account) then
    raise exception 'Remove the reward first: it belongs to another customer' using errcode = '22023';
  end if;
  update public.table_bills set account_id = p_account where id = b.id;
end;
$$;

-- The first name a customer gave on their latest order (null = none yet).
create function private.account_name(p_account uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select nullif(split_part(btrim(c.name), ' ', 1), '')
  from public.orders o join public.customers c on c.id = o.customer_id
  where o.account_id = p_account
  order by o.created_at desc limit 1
$$;

-- Members: the bill's customers + the reward (Tables board).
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
      where c.bill_id = b.id),
    'per_card', s.stamps_per_card);
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Owners' numbers + the Live line (on accounts)
-- ---------------------------------------------------------------------
create or replace function public.loyalty_month(p_shop_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_start timestamptz := date_trunc('month', now() at time zone 'Asia/Beirut') at time zone 'Asia/Beirut';
  v_kind  text;
  v_old   integer;
  v_back  integer;
  v_out   jsonb;
begin
  if not private.is_shop_owner(p_shop_id) then
    raise exception 'Only owners can see loyalty numbers.' using errcode = '42501';
  end if;
  perform private.loyalty_expire(p_shop_id);
  select kind into v_kind from public.shop_loyalty_settings where shop_id = p_shop_id;
  select count(distinct l.account_id) into v_old from public.loyalty_ledger l
  where l.shop_id = p_shop_id and l.kind = 'earn' and l.created_at < v_start;
  select count(distinct l.account_id) into v_back from public.loyalty_ledger l
  where l.shop_id = p_shop_id and l.kind in ('earn', 'skip') and l.created_at >= v_start
    and exists (select 1 from public.loyalty_ledger p where p.shop_id = p_shop_id and p.account_id = l.account_id
                and p.kind = 'earn' and p.created_at < v_start);
  select jsonb_build_object(
    'rewards_used', (select count(*) from public.customer_rewards r where r.shop_id = p_shop_id and r.state = 'used'
                     and r.source in ('card', 'points') and r.used_at >= v_start),
    'rewards_value', (select coalesce(sum(r.used_amount), 0) from public.customer_rewards r where r.shop_id = p_shop_id
                      and r.state = 'used' and r.source in ('card', 'points') and r.used_at >= v_start),
    'prizes', (select count(*) from public.customer_rewards r where r.shop_id = p_shop_id and r.source = 'game' and r.created_at >= v_start),
    'prizes_value', (select coalesce(sum(r.used_amount), 0) from public.customer_rewards r where r.shop_id = p_shop_id
                     and r.source = 'game' and r.state = 'used' and r.used_at >= v_start),
    'customers', (select count(*) from public.loyalty_accounts a where a.shop_id = p_shop_id and a.account_id is not null
                  and case v_kind when 'stamps' then a.stamps > 0 when 'points' then a.points > 0 else false end),
    'came_back_pct', case when v_old = 0 then null else round(100.0 * v_back / v_old) end
  ) into v_out;
  return v_out;
end;
$$;

create or replace function public.loyalty_brief(p_order_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  o public.orders;
  s public.shop_loyalty_settings;
  a public.loyalty_accounts;
  v_ready integer;
begin
  select * into o from public.orders where id = p_order_id;
  if not found or not private.is_shop_member(o.shop_id) then
    raise exception 'Not your order.' using errcode = '42501';
  end if;
  if o.account_id is null then return null; end if;
  select * into s from public.shop_loyalty_settings where shop_id = o.shop_id;
  select * into a from public.loyalty_accounts where shop_id = o.shop_id and account_id = o.account_id;
  select count(*) into v_ready from public.customer_rewards
  where shop_id = o.shop_id and account_id = o.account_id and state = 'ready' and (expires_at is null or expires_at > now());
  if (s.kind is null or s.kind = 'off') and v_ready = 0 then return null; end if;
  return jsonb_build_object(
    'kind', coalesce(s.kind, 'off'),
    'stamps', case when a.expires_at < now() then 0 else coalesce(a.stamps, 0) end,
    'per_card', s.stamps_per_card,
    'points', case when a.expires_at < now() then 0 else coalesce(a.points, 0) end,
    'ready', v_ready);
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Owners correct an order's email (until the order has earned)
-- ---------------------------------------------------------------------
-- Members: can this order's email still be corrected (owners only)? {email, can_fix, why}
create function public.order_email_info(p_order uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  o public.orders%rowtype;
begin
  select * into o from public.orders where id = p_order;
  if not found or not private.is_shop_member(o.shop_id) then raise exception 'Not your order.' using errcode = '42501'; end if;
  return jsonb_build_object(
    'email', o.customer_email,
    'why', case
      when o.table_bill_id is not null then 'table'
      when exists (select 1 from public.loyalty_ledger l where l.order_id = o.id and l.kind = 'earn') then 'earned'
      when o.reward_id is not null then 'reward'
    end,
    'owner', private.is_shop_owner(o.shop_id));
end;
$$;

create function public.order_set_email(p_order uuid, p_email text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o     public.orders%rowtype;
  v_new text := nullif(btrim(coalesce(p_email, '')), '');
  v_acc uuid;
begin
  select * into o from public.orders where id = p_order for update;
  if not found or not private.is_shop_member(o.shop_id) then raise exception 'Not your order.' using errcode = '42501'; end if;
  if not private.is_shop_owner(o.shop_id) then
    raise exception 'Only the shop owner can correct a customer''s email.' using errcode = '42501';
  end if;
  if o.table_bill_id is not null then raise exception 'Table rounds have no email.' using errcode = '22023'; end if;
  if exists (select 1 from public.loyalty_ledger l where l.order_id = o.id and l.kind = 'earn') then
    raise exception 'This order already earned its stamp / points: the email can''t change any more.' using errcode = '22023';
  end if;
  if o.reward_id is not null then
    raise exception 'This order used a reward of that email: the email can''t change.' using errcode = '22023';
  end if;
  if v_new is not null and private.email_clean(v_new) is null then
    raise exception 'Enter a valid email address' using errcode = '22023';
  end if;
  if private.email_clean(v_new) is not distinct from o.customer_email then
    return jsonb_build_object('email', o.customer_email);
  end if;
  v_acc := private.set_order_email(o.id, v_new);
  -- Its "no stamp" line (if any) follows the order.
  update public.loyalty_ledger set account_id = v_acc where order_id = o.id and kind = 'skip';
  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (o.shop_id, o.id,
          left('Email corrected by ' || private.member_name() || ': ' || coalesce(o.customer_email, '(none)') || ' → '
               || coalesce(private.email_clean(v_new), '(none)'), 1000),
          (select auth.uid()), private.actor_label());
  return jsonb_build_object('email', private.email_clean(v_new));
end;
$$;

-- ---------------------------------------------------------------------
-- 7. The customer's own page (SERVER ONLY): My account
-- ---------------------------------------------------------------------
create function private.account_loyalty(p_shop_id uuid, p_account uuid)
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

-- Null = signed out on this device (or another shop's sign-in). p_orders = false for the checkout /
-- table page (email, name, addresses, rewards only).
create function public.account_view(p_shop_id uuid, p_token text, p_orders boolean default true)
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

-- ---------------------------------------------------------------------
-- 8. The phone "My orders" is gone (customer_my_links stays, unused)
-- ---------------------------------------------------------------------
drop function public.loyalty_my(uuid, text, text);
drop function public.my_open(text, text, text);
drop function public.my_orders(uuid, text, text);
drop function public.my_save_address(uuid, text, uuid, jsonb);
drop function public.my_delete_address(uuid, text, uuid);
drop function public.my_forget(uuid, text);
drop function private.device_customer(uuid, text);
drop table public.customer_devices;

-- ---------------------------------------------------------------------
-- 9. Grants
-- ---------------------------------------------------------------------
revoke all on function private.loyalty_account(uuid, uuid), private.reward_take(uuid, uuid, jsonb, text, numeric),
  private.apply_order_reward(uuid, jsonb, text), private.bill_account(public.table_bills), private.account_name(uuid),
  private.account_loyalty(uuid, uuid)
  from public, anon, authenticated;

revoke all on function public.table_link_account(uuid, text), public.table_bill_reward(uuid, text, jsonb),
  public.account_view(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.table_link_account(uuid, text), public.table_bill_reward(uuid, text, jsonb),
  public.account_view(uuid, text, boolean) to service_role;

revoke all on function public.table_bill_add_email(uuid, text), public.table_bill_set_account(uuid, uuid),
  public.order_email_info(uuid), public.order_set_email(uuid, text) from public, anon;
grant execute on function public.table_bill_add_email(uuid, text), public.table_bill_set_account(uuid, uuid),
  public.order_email_info(uuid), public.order_set_email(uuid, text) to authenticated;
