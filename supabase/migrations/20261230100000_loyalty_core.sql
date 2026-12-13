-- =====================================================================
-- Step 10b++ Part 1: Loyalty core (stamp card or points).
--
-- * shop_loyalty_settings: ONE row per shop (made by a trigger), every value
--   is an owner setting. Owners read it; saved ONLY by loyalty_save_settings().
-- * loyalty_rewards: the points rewards list (owners).
-- * loyalty_accounts: one per customer of a shop — stamps AND points are both
--   kept, so switching Stamps <-> Points (or Off) loses nothing.
-- * loyalty_ledger: the history (earned, no stamp + why, taken back, card
--   full, expired, adjusted, spent, refunded).
-- * customer_rewards: the customer's wallet (ready / held / used / expired /
--   revoked rewards; a full stamp card adds one; points + game come later).
--   Accounts, history and wallet: NO direct access for anyone; read through
--   functions only (members: loyalty_brief; later parts add the customer's
--   own server-only reads).
--
-- EARNING (server only): a trigger on orders. An order is "done" when it is
-- PAID and delivered / picked up (dine-in without a table bill: served),
-- whichever comes last. A done order earns ONCE (per customer lock + its
-- own history rows): 1 stamp when products after discounts >= the minimum,
-- or floor(products after discounts x points per $1). An earned order that
-- stops being done (returned, cancelled, refused, a collection undone) gives
-- it back (never below 0; a card it completed is taken back while unused).
-- Table rounds don't earn here (a closed bill earns in Part 2).
-- Expiry: N months after the customer's last earning order (daily job).
-- =====================================================================

-- ---------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------
create table public.shop_loyalty_settings (
  shop_id            uuid primary key references public.shops (id) on delete cascade,
  kind               text not null default 'off' check (kind in ('off', 'stamps', 'points')),
  -- Stamp card
  stamp_min          numeric(10,2) not null default 10 check (stamp_min between 0 and 100000),
  stamps_per_card    integer not null default 8 check (stamps_per_card between 2 and 30),
  card_reward_kind   text not null default 'free_item' check (card_reward_kind in ('free_item', 'amount', 'percent')),
  card_reward_value  numeric(10,2) check (card_reward_value is null or card_reward_value > 0),
  card_reward_product_id uuid references public.products (id) on delete set null,
  card_reward_variant_id uuid references public.product_variants (id) on delete set null,
  card_reward_days   integer default 90 check (card_reward_days is null or card_reward_days between 1 and 3650),
  -- Points
  points_per_usd     integer not null default 10 check (points_per_usd between 1 and 1000),
  -- Which orders earn / where rewards can be used
  earn_types         text[] not null default array['delivery', 'pickup', 'dine_in'],
  use_types          text[] not null default array['delivery', 'pickup', 'dine_in'],
  -- Stamps / points expire N months after the last earning order (null = never)
  expiry_months      integer default 12 check (expiry_months is null or expiry_months between 1 and 120),
  updated_at         timestamptz not null default now(),
  constraint loyalty_earn_types_ok check (cardinality(earn_types) between 1 and 3 and earn_types <@ array['delivery', 'pickup', 'dine_in']),
  constraint loyalty_use_types_ok check (cardinality(use_types) between 1 and 3 and use_types <@ array['delivery', 'pickup', 'dine_in'])
);

alter table public.shop_loyalty_settings enable row level security;
create policy "owners read loyalty settings" on public.shop_loyalty_settings
  for select to authenticated using ((select private.is_shop_owner(shop_id)));
revoke all on public.shop_loyalty_settings from anon, authenticated;
grant select on public.shop_loyalty_settings to authenticated;
grant select on public.shop_loyalty_settings to service_role;

create function private.add_loyalty_settings()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.shop_loyalty_settings (shop_id) values (new.id) on conflict (shop_id) do nothing;
  return new;
end;
$$;
revoke all on function private.add_loyalty_settings() from public, anon, authenticated;
create trigger shops_add_loyalty_settings
  after insert on public.shops
  for each row execute function private.add_loyalty_settings();

insert into public.shop_loyalty_settings (shop_id)
select s.id from public.shops s
on conflict (shop_id) do nothing;

-- Points rewards (owners)
create table public.loyalty_rewards (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  shop_id     uuid not null references public.shops (id) on delete cascade,
  name        jsonb not null check (jsonb_typeof(name) = 'object'),   -- {en, ar, fr}
  kind        text not null check (kind in ('free_item', 'amount', 'percent')),
  value       numeric(10,2) check (value is null or value > 0),
  product_id  uuid references public.products (id) on delete set null,
  variant_id  uuid references public.product_variants (id) on delete set null,
  cost        integer not null check (cost between 1 and 1000000),
  min_order   numeric(10,2) not null default 0 check (min_order between 0 and 100000),
  active      boolean not null default true,
  position    integer not null default 0
);
create index loyalty_rewards_shop_idx on public.loyalty_rewards (shop_id, position);

alter table public.loyalty_rewards enable row level security;
create policy "owners read points rewards" on public.loyalty_rewards
  for select to authenticated using ((select private.is_shop_owner(shop_id)));
revoke all on public.loyalty_rewards from anon, authenticated;
grant select on public.loyalty_rewards to authenticated;
grant select on public.loyalty_rewards to service_role;

-- ---------------------------------------------------------------------
-- Accounts, history, wallet (no direct access for anyone)
-- ---------------------------------------------------------------------
create table public.loyalty_accounts (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  shop_id       uuid not null references public.shops (id) on delete cascade,
  customer_id   uuid not null,
  stamps        integer not null default 0 check (stamps >= 0),
  points        integer not null default 0 check (points >= 0),
  cards_done    integer not null default 0 check (cards_done >= 0),
  last_earn_at  timestamptz,
  expires_at    timestamptz,
  unique (shop_id, customer_id),
  foreign key (customer_id, shop_id) references public.customers (id, shop_id) on delete cascade
);

create table public.loyalty_ledger (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  shop_id      uuid not null references public.shops (id) on delete cascade,
  customer_id  uuid not null,
  unit         text not null check (unit in ('stamp', 'point')),
  kind         text not null check (kind in ('earn', 'skip', 'take_back', 'card_full', 'card_undone',
                                              'adjust', 'expire', 'spend', 'refund')),
  qty          integer not null,          -- signed change (0 for "skip")
  balance      integer not null check (balance >= 0),
  order_id     uuid references public.orders (id) on delete set null,
  reward_id    uuid,
  -- skip: below_min | type_off | zero; take_back: returned | cancelled | refused | undone;
  -- adjust: the owner's reason (Part 3)
  reason       text check (char_length(reason) <= 200),
  by_user      uuid,
  by_name      text check (char_length(by_name) <= 100),
  foreign key (customer_id, shop_id) references public.customers (id, shop_id) on delete cascade
);
create index loyalty_ledger_customer_idx on public.loyalty_ledger (shop_id, customer_id, created_at desc);
create index loyalty_ledger_order_idx on public.loyalty_ledger (order_id) where order_id is not null;

create table public.customer_rewards (
  id               uuid primary key default gen_random_uuid(),
  created_at       timestamptz not null default now(),
  shop_id          uuid not null references public.shops (id) on delete cascade,
  customer_id      uuid not null,
  source           text not null check (source in ('card', 'points', 'game')),
  kind             text not null check (kind in ('free_item', 'amount', 'percent')),
  value            numeric(10,2) check (value is null or value > 0),
  product_id       uuid references public.products (id) on delete set null,
  variant_id       uuid references public.product_variants (id) on delete set null,
  item_name        text check (char_length(item_name) <= 200),     -- snapshot
  option_label     text check (char_length(option_label) <= 200),  -- snapshot
  name             jsonb,                                           -- a points reward's own name
  loyalty_reward_id uuid references public.loyalty_rewards (id) on delete set null,
  points_cost      integer check (points_cost > 0),
  min_order        numeric(10,2) not null default 0 check (min_order >= 0),
  expires_at       timestamptz,
  state            text not null default 'ready' check (state in ('ready', 'held', 'used', 'expired', 'revoked')),
  order_id         uuid references public.orders (id) on delete set null,   -- held / used on
  earned_order_id  uuid references public.orders (id) on delete set null,   -- the order that filled the card
  used_at          timestamptz,
  used_amount      numeric(10,2) check (used_amount >= 0),
  constraint customer_rewards_complete check (
    (kind = 'free_item' and item_name is not null) or (kind in ('amount', 'percent') and value is not null)),
  constraint customer_rewards_percent check (kind <> 'percent' or value <= 100),
  foreign key (customer_id, shop_id) references public.customers (id, shop_id) on delete cascade
);
create index customer_rewards_customer_idx on public.customer_rewards (shop_id, customer_id, state);

alter table public.loyalty_accounts enable row level security;
alter table public.loyalty_ledger enable row level security;
alter table public.customer_rewards enable row level security;
revoke all on public.loyalty_accounts, public.loyalty_ledger, public.customer_rewards from anon, authenticated;
grant select on public.loyalty_accounts, public.loyalty_ledger, public.customer_rewards to service_role;

-- ---------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------
-- What an order counts for (products after discounts and rewards).
create function private.loyalty_base(o public.orders)
returns numeric
language sql immutable set search_path = ''
as $$ select greatest(coalesce(o.subtotal, 0) - coalesce(o.discount, 0), 0) $$;

-- floor(base x points per $1), on cents (no float surprises). = pointsFor() in lib/loyalty/rules.ts
create function private.loyalty_points(p_base numeric, p_rate integer)
returns integer
language sql immutable set search_path = ''
as $$ select greatest(floor(round(coalesce(p_base, 0), 2) * 100 * p_rate / 100), 0)::integer $$;

-- Is the order "done" for loyalty? Paid AND delivered / picked up (dine-in without a bill: served).
create function private.loyalty_done(o public.orders)
returns boolean
language sql immutable set search_path = ''
as $$
  select o.status = 'paid'
     and (o.stage in ('delivered', 'picked_up') or (o.method = 'dine_in' and o.stage = 'served'))
$$;

-- The customer's account, made when missing, LOCKED for this transaction.
create function private.loyalty_account(p_shop uuid, p_customer uuid)
returns public.loyalty_accounts
language plpgsql security definer set search_path = ''
as $$
declare
  a public.loyalty_accounts;
begin
  perform pg_advisory_xact_lock(hashtextextended('loyalty:' || p_customer::text, 0));
  insert into public.loyalty_accounts (shop_id, customer_id) values (p_shop, p_customer)
  on conflict (shop_id, customer_id) do nothing;
  select * into a from public.loyalty_accounts
  where shop_id = p_shop and customer_id = p_customer for update;
  return a;
end;
$$;

-- Full stamp cards → a reward in the wallet each, the card starts again.
create function private.loyalty_fill_cards(p_account uuid, p_order uuid)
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
    insert into public.customer_rewards (shop_id, customer_id, source, kind, value, product_id, variant_id,
                                         item_name, option_label, expires_at, earned_order_id)
    values (a.shop_id, a.customer_id, 'card', s.card_reward_kind,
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
    insert into public.loyalty_ledger (shop_id, customer_id, unit, kind, qty, balance, order_id, reward_id)
    values (a.shop_id, a.customer_id, 'stamp', 'card_full', -s.stamps_per_card, a.stamps, p_order, v_reward);
  end loop;
end;
$$;

-- An earned order stops being "done": give back what it earned.
create function private.loyalty_take_back(o public.orders, p_reason text)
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
  a := private.loyalty_account(o.shop_id, o.customer_id);
  -- A card this order filled, still unused → taken back, its stamps return to the card.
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
      insert into public.loyalty_ledger (shop_id, customer_id, unit, kind, qty, balance, order_id, reward_id)
      values (a.shop_id, a.customer_id, 'stamp', 'card_undone', -c.qty, a.stamps, o.id, c.reward);
    end loop;
    v_new := greatest(a.stamps - e.qty, 0);
    update public.loyalty_accounts set stamps = v_new, updated_at = now() where id = a.id;
  else
    v_new := greatest(a.points - e.qty, 0);
    update public.loyalty_accounts set points = v_new, updated_at = now() where id = a.id;
  end if;
  insert into public.loyalty_ledger (shop_id, customer_id, unit, kind, qty, balance, order_id, reason)
  values (o.shop_id, o.customer_id, e.unit, 'take_back',
          v_new - case when e.unit = 'stamp' then a.stamps else a.points end, v_new, o.id, p_reason);
end;
$$;

-- The heart: called by the orders trigger.
create function private.loyalty_settle(o public.orders)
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
begin
  if o.customer_id is null or o.table_bill_id is not null then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('loyalty:' || o.customer_id::text, 0));
  -- Where is this order now: earned (last row 'earn') or not.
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

  if v_last = 'earn' then return; end if;  -- once only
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
    -- One "no stamp / no points" line per order (never twice).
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

create function private.on_order_loyalty()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.loyalty_settle(new);
  return null;
end;
$$;
create trigger orders_loyalty
  after update of status, stage on public.orders
  for each row
  when (old.status is distinct from new.status or old.stage is distinct from new.stage)
  execute function private.on_order_loyalty();

-- ---------------------------------------------------------------------
-- Expiry (daily job; also run before the owner's numbers are read)
-- ---------------------------------------------------------------------
create function private.loyalty_expire(p_shop uuid default null)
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
      insert into public.loyalty_ledger (shop_id, customer_id, unit, kind, qty, balance)
      values (a.shop_id, a.customer_id, 'stamp', 'expire', -a.stamps, 0);
    end if;
    if a.points > 0 then
      insert into public.loyalty_ledger (shop_id, customer_id, unit, kind, qty, balance)
      values (a.shop_id, a.customer_id, 'point', 'expire', -a.points, 0);
    end if;
    update public.loyalty_accounts set stamps = 0, points = 0, updated_at = now() where id = a.id;
    v_n := v_n + 1;
  end loop;
  update public.customer_rewards set state = 'expired'
  where (p_shop is null or shop_id = p_shop) and state = 'ready' and expires_at < now();
  return v_n;
end;
$$;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform cron.unschedule(j.jobid) from cron.job j where j.jobname = 'loyalty-expire';
    perform cron.schedule('loyalty-expire', '15 0 * * *', 'select private.loyalty_expire()');
  else
    raise notice 'pg_cron is not available here: stamps / points expire when the owner opens Loyalty.';
  end if;
end;
$$;

-- ---------------------------------------------------------------------
-- Owners: save the settings + the points rewards list (all or nothing)
-- ---------------------------------------------------------------------
create function private.loyalty_problem_reward(p_shop uuid, p_kind text, p_value numeric, p_product uuid, p_variant uuid)
returns text
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_kind = 'free_item' then
    if p_product is null or not exists (select 1 from public.products where id = p_product and shop_id = p_shop) then
      return 'Choose the free item.';
    end if;
    if p_variant is not null and not exists (select 1 from public.product_variants where id = p_variant and product_id = p_product) then
      return 'Choose an option of that item.';
    end if;
  elsif p_kind = 'amount' then
    if p_value is null or p_value <= 0 or p_value > 10000 then return 'Enter the amount off (more than $0).'; end if;
  elsif p_kind = 'percent' then
    if p_value is null or p_value < 1 or p_value > 100 then return 'Enter a % off between 1 and 100.'; end if;
  else
    return 'Choose the reward.';
  end if;
  return null;
end;
$$;

create function public.loyalty_save_settings(p_shop_id uuid, p_settings jsonb, p_rewards jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_kind    text := p_settings ->> 'kind';
  v_types   text[];
  v_earn    text[];
  v_use     text[];
  v_months  integer;
  v_old     public.shop_loyalty_settings;
  v_problem text;
  r         jsonb;
  v_ids     uuid[] := '{}';
  v_id      uuid;
  v_pos     integer := 0;
  v_name    text;
begin
  if not private.is_shop_owner(p_shop_id) then
    raise exception 'Only owners can change loyalty settings.' using errcode = '42501';
  end if;
  if v_kind is null or v_kind not in ('off', 'stamps', 'points') then
    raise exception 'Choose Off, Stamp card or Points.' using errcode = '22023';
  end if;
  -- Order types this shop has (dine-in only for restaurants with dine-in).
  v_types := array['delivery', 'pickup'] || case when exists (
    select 1 from public.shop_restaurant_settings where shop_id = p_shop_id and restaurant_on and dine_in_on)
    then array['dine_in'] else '{}'::text[] end;
  select coalesce(array_agg(distinct x), '{}') into v_earn
  from jsonb_array_elements_text(coalesce(p_settings -> 'earn_types', '[]')) x where x = any (v_types);
  select coalesce(array_agg(distinct x), '{}') into v_use
  from jsonb_array_elements_text(coalesce(p_settings -> 'use_types', '[]')) x where x = any (v_types);
  if cardinality(v_earn) = 0 then raise exception 'Tick at least one kind of order that earns.' using errcode = '22023'; end if;
  if cardinality(v_use) = 0 then raise exception 'Tick at least one kind of order where rewards can be used.' using errcode = '22023'; end if;
  v_months := nullif(p_settings ->> 'expiry_months', '')::integer;

  if v_kind = 'stamps' then
    v_problem := private.loyalty_problem_reward(p_shop_id, p_settings ->> 'card_reward_kind',
      nullif(p_settings ->> 'card_reward_value', '')::numeric,
      nullif(p_settings ->> 'card_reward_product_id', '')::uuid, nullif(p_settings ->> 'card_reward_variant_id', '')::uuid);
    if v_problem is not null then raise exception '%', v_problem using errcode = '22023'; end if;
  end if;

  select * into v_old from public.shop_loyalty_settings where shop_id = p_shop_id for update;
  update public.shop_loyalty_settings set
    kind = v_kind,
    stamp_min = coalesce(nullif(p_settings ->> 'stamp_min', '')::numeric, 0),
    stamps_per_card = (p_settings ->> 'stamps_per_card')::integer,
    card_reward_kind = coalesce(p_settings ->> 'card_reward_kind', card_reward_kind),
    card_reward_value = case when p_settings ->> 'card_reward_kind' = 'free_item' then null
                             else nullif(p_settings ->> 'card_reward_value', '')::numeric end,
    card_reward_product_id = case when p_settings ->> 'card_reward_kind' = 'free_item'
                                  then nullif(p_settings ->> 'card_reward_product_id', '')::uuid end,
    card_reward_variant_id = case when p_settings ->> 'card_reward_kind' = 'free_item'
                                  then nullif(p_settings ->> 'card_reward_variant_id', '')::uuid end,
    card_reward_days = nullif(p_settings ->> 'card_reward_days', '')::integer,
    points_per_usd = (p_settings ->> 'points_per_usd')::integer,
    earn_types = v_earn,
    use_types = v_use,
    expiry_months = v_months,
    updated_at = now()
  where shop_id = p_shop_id;

  -- A new expiry rule applies to every customer (counted from their last earning order).
  if v_old.expiry_months is distinct from v_months then
    update public.loyalty_accounts set
      expires_at = case when v_months is null or last_earn_at is null then null
                        else last_earn_at + make_interval(months => v_months) end
    where shop_id = p_shop_id;
  end if;

  -- Points rewards list
  if jsonb_typeof(coalesce(p_rewards, '[]')) <> 'array' or jsonb_array_length(coalesce(p_rewards, '[]')) > 20 then
    raise exception 'Up to 20 rewards.' using errcode = '22023';
  end if;
  for r in select * from jsonb_array_elements(coalesce(p_rewards, '[]')) loop
    v_pos := v_pos + 1;
    v_name := btrim(coalesce(r #>> '{name,en}', ''));
    if char_length(v_name) not between 1 and 60 then
      raise exception 'Reward %: give it a name (up to 60 characters).', v_pos using errcode = '22023';
    end if;
    if private.has_html_tag(v_name) then
      raise exception 'Reward %: the name can''t contain HTML.', v_pos using errcode = '22023';
    end if;
    v_problem := private.loyalty_problem_reward(p_shop_id, r ->> 'kind', nullif(r ->> 'value', '')::numeric,
      nullif(r ->> 'product_id', '')::uuid, nullif(r ->> 'variant_id', '')::uuid);
    if v_problem is not null then raise exception 'Reward %: %', v_pos, v_problem using errcode = '22023'; end if;
    if coalesce(nullif(r ->> 'cost', '')::integer, 0) not between 1 and 1000000 then
      raise exception 'Reward %: enter how many points it costs.', v_pos using errcode = '22023';
    end if;
    v_id := nullif(r ->> 'id', '')::uuid;
    if v_id is not null and exists (select 1 from public.loyalty_rewards where id = v_id and shop_id = p_shop_id) then
      update public.loyalty_rewards set
        name = jsonb_build_object('en', v_name) || coalesce(name - 'en', '{}'),
        kind = r ->> 'kind',
        value = case when r ->> 'kind' = 'free_item' then null else (r ->> 'value')::numeric end,
        product_id = case when r ->> 'kind' = 'free_item' then (r ->> 'product_id')::uuid end,
        variant_id = case when r ->> 'kind' = 'free_item' then nullif(r ->> 'variant_id', '')::uuid end,
        cost = (r ->> 'cost')::integer,
        min_order = coalesce(nullif(r ->> 'min_order', '')::numeric, 0),
        active = coalesce((r ->> 'active')::boolean, true),
        position = v_pos
      where id = v_id;
    else
      insert into public.loyalty_rewards (shop_id, name, kind, value, product_id, variant_id, cost, min_order, active, position)
      values (p_shop_id, jsonb_build_object('en', v_name), r ->> 'kind',
              case when r ->> 'kind' = 'free_item' then null else (r ->> 'value')::numeric end,
              case when r ->> 'kind' = 'free_item' then (r ->> 'product_id')::uuid end,
              case when r ->> 'kind' = 'free_item' then nullif(r ->> 'variant_id', '')::uuid end,
              (r ->> 'cost')::integer, coalesce(nullif(r ->> 'min_order', '')::numeric, 0),
              coalesce((r ->> 'active')::boolean, true), v_pos)
      returning id into v_id;
    end if;
    v_ids := v_ids || v_id;
  end loop;
  delete from public.loyalty_rewards where shop_id = p_shop_id and not (id = any (v_ids));
end;
$$;

-- ---------------------------------------------------------------------
-- Owners: "This month" numbers (Beirut calendar month)
-- ---------------------------------------------------------------------
create function public.loyalty_month(p_shop_id uuid)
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
  -- Came back = customers who earned before this month and finished an order again this month.
  select count(distinct l.customer_id) into v_old from public.loyalty_ledger l
  where l.shop_id = p_shop_id and l.kind = 'earn' and l.created_at < v_start;
  select count(distinct l.customer_id) into v_back from public.loyalty_ledger l
  where l.shop_id = p_shop_id and l.kind in ('earn', 'skip') and l.created_at >= v_start
    and exists (select 1 from public.loyalty_ledger p where p.shop_id = p_shop_id and p.customer_id = l.customer_id
                and p.kind = 'earn' and p.created_at < v_start);
  select jsonb_build_object(
    'rewards_used', (select count(*) from public.customer_rewards r where r.shop_id = p_shop_id and r.state = 'used'
                     and r.source in ('card', 'points') and r.used_at >= v_start),
    'rewards_value', (select coalesce(sum(r.used_amount), 0) from public.customer_rewards r where r.shop_id = p_shop_id
                      and r.state = 'used' and r.source in ('card', 'points') and r.used_at >= v_start),
    'prizes', (select count(*) from public.customer_rewards r where r.shop_id = p_shop_id and r.source = 'game' and r.created_at >= v_start),
    'prizes_value', (select coalesce(sum(r.used_amount), 0) from public.customer_rewards r where r.shop_id = p_shop_id
                     and r.source = 'game' and r.state = 'used' and r.used_at >= v_start),
    'customers', (select count(*) from public.loyalty_accounts a where a.shop_id = p_shop_id
                  and case v_kind when 'stamps' then a.stamps > 0 when 'points' then a.points > 0 else false end),
    'came_back_pct', case when v_old = 0 then null else round(100.0 * v_back / v_old) end
  ) into v_out;
  return v_out;
end;
$$;

-- ---------------------------------------------------------------------
-- Members: the loyalty line on an order ("Rami · stamp card 7/8 · 1 prize")
-- ---------------------------------------------------------------------
create function public.loyalty_brief(p_order_id uuid)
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
  if o.customer_id is null then return null; end if;
  select * into s from public.shop_loyalty_settings where shop_id = o.shop_id;
  select * into a from public.loyalty_accounts where shop_id = o.shop_id and customer_id = o.customer_id;
  select count(*) into v_ready from public.customer_rewards
  where shop_id = o.shop_id and customer_id = o.customer_id and state = 'ready' and (expires_at is null or expires_at > now());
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
-- Grants (explicit; nothing for anon)
-- ---------------------------------------------------------------------
revoke all on function private.loyalty_base(public.orders) from public, anon, authenticated;
revoke all on function private.loyalty_points(numeric, integer) from public, anon, authenticated;
revoke all on function private.loyalty_done(public.orders) from public, anon, authenticated;
revoke all on function private.loyalty_account(uuid, uuid) from public, anon, authenticated;
revoke all on function private.loyalty_fill_cards(uuid, uuid) from public, anon, authenticated;
revoke all on function private.loyalty_take_back(public.orders, text) from public, anon, authenticated;
revoke all on function private.loyalty_settle(public.orders) from public, anon, authenticated;
revoke all on function private.on_order_loyalty() from public, anon, authenticated;
revoke all on function private.loyalty_expire(uuid) from public, anon, authenticated;
revoke all on function private.loyalty_problem_reward(uuid, text, numeric, uuid, uuid) from public, anon, authenticated;

revoke all on function public.loyalty_save_settings(uuid, jsonb, jsonb) from public, anon;
revoke all on function public.loyalty_month(uuid) from public, anon;
revoke all on function public.loyalty_brief(uuid) from public, anon;
grant execute on function public.loyalty_save_settings(uuid, jsonb, jsonb) to authenticated;
grant execute on function public.loyalty_month(uuid) to authenticated;
grant execute on function public.loyalty_brief(uuid) to authenticated;
