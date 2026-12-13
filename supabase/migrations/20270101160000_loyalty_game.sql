-- Loyalty Part 4: the game after an order (Spin the wheel / Scratch card). Every value is an OWNER setting.
-- * Settings (shop_loyalty_settings): game_kind off | wheel | scratch, game_types (which orders give a play),
--   game_min (products after discounts + rewards), game_days (play within N days after the order is done),
--   game_budget ($ per Beirut month, null = no budget), prize_days (prize valid N days, null = never ends),
--   prize_min (minimum order to use a prize).
-- * game_prizes: label {en, ar, fr}, kind amount | percent | free_item | bonus (stamps / points in the shop's
--   current type) | nothing ("Next time"), value, item, chance %, max per month, on / off. NEVER cash.
--   Chances of the prizes that are on add up to exactly 100.
-- * game_plays: ONE per order (unique). Made when the order is DONE (same rule as earning: paid + delivered /
--   picked up), it has an email account, its type is ticked and it reaches the minimum. Table rounds never.
--   An unplayed play goes away if the order stops being done; a ready prize from it is taken back.
-- * game_play(shop, track_token, ip) SERVER ONLY: picks under a per-shop lock with gen_random_bytes. A prize
--   that reached its monthly max or doesn't fit the budget left keeps its slice but gives "Next time", so the
--   other prizes' odds never go up. $ off + free item count their value when won, % off when used, bonus
--   never counts toward the budget. Pressing twice = the same result.
-- Every DELETE / UPDATE has a WHERE (Supabase pg_safeupdate).

-- ---------------------------------------------------------------------
-- 1. Settings + prizes + plays
-- ---------------------------------------------------------------------
alter table public.shop_loyalty_settings
  add column game_kind   text not null default 'off' check (game_kind in ('off', 'wheel', 'scratch')),
  add column game_types  text[] not null default array['delivery', 'pickup', 'dine_in'],
  add column game_min    numeric(10,2) not null default 0 check (game_min >= 0 and game_min <= 100000),
  add column game_days   integer not null default 3 check (game_days between 1 and 30),
  add column game_budget numeric(10,2) default 150 check (game_budget is null or (game_budget >= 0 and game_budget <= 100000)),
  add column prize_days  integer default 30 check (prize_days is null or prize_days between 1 and 365),
  add column prize_min   numeric(10,2) not null default 0 check (prize_min >= 0 and prize_min <= 100000),
  add constraint loyalty_game_types_ok check (cardinality(game_types) between 1 and 3 and game_types <@ array['delivery', 'pickup', 'dine_in']);

create table public.game_prizes (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  shop_id     uuid not null references public.shops (id) on delete cascade,
  position    integer not null default 0,
  label       jsonb not null,
  kind        text not null check (kind in ('amount', 'percent', 'free_item', 'bonus', 'nothing')),
  value       numeric(10,2),
  product_id  uuid references public.products (id) on delete set null,
  variant_id  uuid references public.product_variants (id) on delete set null,
  chance      numeric(5,2) not null check (chance >= 0 and chance <= 100),
  month_max   integer check (month_max is null or month_max between 1 and 100000),
  active      boolean not null default true,
  constraint game_prizes_value_ok check (
    (kind = 'amount' and value > 0 and value <= 10000) or
    (kind = 'percent' and value > 0 and value <= 100) or
    (kind = 'bonus' and value >= 1 and value <= 10000 and value = trunc(value)) or
    (kind in ('free_item', 'nothing') and value is null))
);
create index game_prizes_shop_idx on public.game_prizes (shop_id, position);
alter table public.game_prizes enable row level security;
create policy "owners read game prizes" on public.game_prizes
  for select to authenticated using ((select private.is_shop_owner(shop_id)));
revoke all on public.game_prizes from anon, authenticated;
grant select on public.game_prizes to authenticated;
grant select on public.game_prizes to service_role;

create table public.game_plays (
  id           uuid primary key default gen_random_uuid(),
  created_at   timestamptz not null default now(),
  shop_id      uuid not null references public.shops (id) on delete cascade,
  order_id     uuid not null unique references public.orders (id) on delete cascade,
  account_id   uuid not null,
  play_until   timestamptz not null,
  played_at    timestamptz,
  prize_id     uuid references public.game_prizes (id) on delete set null,
  reward_id    uuid references public.customer_rewards (id) on delete set null,
  result       jsonb,            -- what the customer saw: {kind, label, value, item, slice, expires_at}
  budget_value numeric(10,2) not null default 0 check (budget_value >= 0),
  foreign key (account_id, shop_id) references public.customer_accounts (id, shop_id) on delete cascade
);
create index game_plays_month_idx on public.game_plays (shop_id, played_at) where played_at is not null;
create index game_plays_account_idx on public.game_plays (account_id);
alter table public.game_plays enable row level security;
revoke all on public.game_plays from anon, authenticated;
grant select on public.game_plays to service_role;

-- Bonus stamps / points from a prize are their own history line.
alter table public.loyalty_ledger drop constraint if exists loyalty_ledger_kind_check;
alter table public.loyalty_ledger add constraint loyalty_ledger_kind_check
  check (kind in ('earn', 'skip', 'take_back', 'card_full', 'card_undone', 'adjust', 'expire', 'spend', 'refund', 'game'));

-- Rate limit for pressing "Spin" / "Scratch".
alter table private.public_hits drop constraint if exists public_hits_kind_check;
alter table private.public_hits add constraint public_hits_kind_check
  check (kind in ('track', 'my', 'my_open', 'review', 'review_send',
                  'acct_send_ip', 'acct_send_mail', 'acct_send_day', 'acct_check_ip', 'game'));
create or replace function private.hit_key(p_kind text, p_key text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_max int;
  v_win interval;
begin
  select m, w into v_max, v_win from (values
    ('track', 60, interval '10 minutes'),
    ('my', 60, interval '10 minutes'),
    ('my_open', 20, interval '1 hour'),
    ('review', 30, interval '10 minutes'),
    ('review_send', 10, interval '1 hour'),
    -- Lebanese mobile networks put many people behind one IP: generous per IP, strict per email.
    ('acct_send_ip', 30, interval '1 hour'),
    ('acct_send_mail', 3, interval '15 minutes'),
    ('acct_send_day', 10, interval '1 day'),
    ('acct_check_ip', 60, interval '1 hour'),
    ('game', 30, interval '10 minutes')
  ) as x(k, m, w) where k = p_kind;
  if v_max is null then
    raise exception 'Unknown limit' using errcode = '22023';
  end if;
  if random() < 0.02 then
    delete from private.public_hits where at < now() - interval '1 day';
  end if;
  if (select count(*) from private.public_hits where kind = p_kind and key_hash = p_key and at > now() - v_win) >= v_max then
    raise exception 'rate_limited: Too many tries, please wait a little' using errcode = 'P0001';
  end if;
  insert into private.public_hits (kind, key_hash) values (p_kind, p_key);
end;
$$;

-- ---------------------------------------------------------------------
-- 2. A play for a done order (trigger, next to earning)
-- ---------------------------------------------------------------------
create function private.game_settle(o public.orders)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  s     public.shop_loyalty_settings%rowtype;
  p     public.game_plays%rowtype;
  v_has boolean;
begin
  if o.table_bill_id is not null then return; end if;
  select * into p from public.game_plays where order_id = o.id for update;
  v_has := found;
  if not private.loyalty_done(o) then
    if v_has then
      if p.played_at is null then
        delete from public.game_plays where id = p.id;
      elsif p.reward_id is not null then
        -- A prize from an order that came back / was cancelled: taken back while unused.
        update public.customer_rewards set state = 'revoked' where id = p.reward_id and state = 'ready';
      end if;
    end if;
    return;
  end if;
  if v_has or o.account_id is null then return; end if;  -- one play per order; no email = nowhere to keep a prize
  select * into s from public.shop_loyalty_settings where shop_id = o.shop_id;
  if not found or s.game_kind = 'off' or not (o.method = any (s.game_types)) or private.loyalty_base(o) < s.game_min then
    return;
  end if;
  if not exists (select 1 from public.game_prizes g where g.shop_id = o.shop_id and g.active) then return; end if;
  insert into public.game_plays (shop_id, order_id, account_id, play_until)
  values (o.shop_id, o.id, o.account_id, now() + make_interval(days => s.game_days))
  on conflict (order_id) do nothing;
end;
$$;

create function private.on_order_game()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.game_settle(new);
  return null;
exception when others then
  -- Never block an order because of the game.
  raise warning 'game_settle failed for order %: %', new.id, sqlerrm;
  return null;
end;
$$;
create trigger orders_game
  after update of status, stage on public.orders
  for each row
  when (old.status is distinct from new.status or old.stage is distinct from new.stage)
  execute function private.on_order_game();

-- ---------------------------------------------------------------------
-- 3. Prize helpers
-- ---------------------------------------------------------------------
-- What a prize is worth for the budget ($ off = its value, free item = the item's price, % off = 0 now: it
-- counts when used; bonus / nothing never count).
create function private.prize_value(g public.game_prizes)
returns numeric
language sql stable security definer set search_path = ''
as $$
  select case g.kind
    when 'amount' then g.value
    when 'free_item' then coalesce(
      (select v.price_override from public.product_variants v where v.id = g.variant_id),
      (select coalesce(p.sale_price, p.price) from public.products p where p.id = g.product_id), 0)
    else 0 end
$$;

-- This Beirut month's prize spending for the shop (won $ off / free items + used % off prizes).
create function private.game_spent(p_shop uuid)
returns numeric
language sql stable security definer set search_path = ''
as $$
  select coalesce((select sum(budget_value) from public.game_plays
                    where shop_id = p_shop and played_at >= date_trunc('month', now() at time zone 'Asia/Beirut') at time zone 'Asia/Beirut'), 0)
       + coalesce((select sum(used_amount) from public.customer_rewards
                    where shop_id = p_shop and source = 'game' and kind = 'percent' and state = 'used'
                      and used_at >= date_trunc('month', now() at time zone 'Asia/Beirut') at time zone 'Asia/Beirut'), 0)
$$;

-- Can this prize still come out right now (monthly max, budget, still makes sense)?
create function private.prize_open(g public.game_prizes, s public.shop_loyalty_settings, p_spent numeric)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not g.active then return false; end if;
  if g.kind = 'nothing' then return true; end if;
  if g.kind = 'bonus' and s.kind = 'off' then return false; end if;
  if g.kind = 'free_item' and not exists (select 1 from public.products p where p.id = g.product_id and p.shop_id = g.shop_id) then
    return false;
  end if;
  if g.month_max is not null and (select count(*) from public.game_plays x where x.prize_id = g.id
        and x.played_at >= date_trunc('month', now() at time zone 'Asia/Beirut') at time zone 'Asia/Beirut') >= g.month_max then
    return false;
  end if;
  if s.game_budget is not null and g.kind in ('amount', 'free_item', 'percent') then
    if g.kind = 'percent' then return p_spent < s.game_budget; end if;
    return p_spent + private.prize_value(g) <= s.game_budget;
  end if;
  return true;
end;
$$;

-- The slices the customer sees (labels only, never the chances), in the owner's order.
create function private.game_slices(p_shop uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'label', g.label, 'kind', g.kind) order by g.position, g.created_at), '[]'::jsonb)
  from public.game_prizes g where g.shop_id = p_shop and g.active
$$;

-- What the page needs for one order's play (null = no play for this order).
create function private.game_view(p public.game_plays)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'kind', s.game_kind,
    'play_until', p.play_until,
    'played', p.played_at is not null,
    'expired', p.played_at is null and p.play_until < now(),
    'result', p.result,
    'slices', private.game_slices(p.shop_id))
  from public.shop_loyalty_settings s where s.shop_id = p.shop_id
$$;

-- ---------------------------------------------------------------------
-- 4. Customer side (SERVER ONLY, admin client): read + play, by the order's private tracking token
-- ---------------------------------------------------------------------
create function public.game_state(p_shop_id uuid, p_track_token text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  p public.game_plays%rowtype;
begin
  if p_track_token is null or p_track_token !~ '^[0-9a-f]{48}$' then return null; end if;
  select gp.* into p from public.game_plays gp join public.orders o on o.id = gp.order_id
   where o.track_token = p_track_token and o.shop_id = p_shop_id and gp.shop_id = p_shop_id;
  if not found then return null; end if;
  if (select game_kind from public.shop_loyalty_settings where shop_id = p_shop_id) = 'off' and p.played_at is null then
    return null;  -- the owner turned the game off: unplayed plays wait (they come back if it's turned on again)
  end if;
  return private.game_view(p);
end;
$$;

create function public.game_play(p_shop_id uuid, p_track_token text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  p       public.game_plays%rowtype;
  s       public.shop_loyalty_settings%rowtype;
  g       public.game_prizes%rowtype;
  v_hit   public.game_prizes%rowtype;
  v_spent numeric;
  v_roll  integer;
  v_acc   integer := 0;
  v_slice integer := 0;
  v_none  integer;          -- the first "Next time" slice (where the wheel stops when a prize can't come out)
  v_i     integer := 0;
  v_win   boolean := false;
  v_rew   uuid;
  v_item  text;
  v_opt   text;
  v_val   numeric := 0;
  v_unit  text;
  a       public.loyalty_accounts;
  v_res   jsonb;
begin
  perform private.hit('game', p_ip);
  if p_track_token is null or p_track_token !~ '^[0-9a-f]{48}$' then
    raise exception 'game_none' using errcode = 'P0010';
  end if;
  -- One shop at a time: the monthly max + budget can't be passed by two presses together.
  perform pg_advisory_xact_lock(hashtextextended('game:' || p_shop_id::text, 0));
  select gp.* into p from public.game_plays gp join public.orders o on o.id = gp.order_id
   where o.track_token = p_track_token and o.shop_id = p_shop_id and gp.shop_id = p_shop_id
   for update of gp;
  if not found then raise exception 'game_none' using errcode = 'P0010'; end if;
  if p.played_at is not null then return private.game_view(p); end if;  -- pressed twice: same result
  if p.play_until < now() then raise exception 'game_expired' using errcode = 'P0010'; end if;
  select * into s from public.shop_loyalty_settings where shop_id = p_shop_id;
  if s.game_kind = 'off' then raise exception 'game_none' using errcode = 'P0010'; end if;

  -- The roll: 0.00 … 99.99, secure random; walk the slices (prizes that are on) in the owner's order.
  v_roll := ((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 10000)::integer;
  v_spent := private.game_spent(p_shop_id);
  for g in select * from public.game_prizes where shop_id = p_shop_id and active order by position, created_at loop
    if v_hit.id is null and v_roll < v_acc + round(g.chance * 100) then
      v_hit := g;
      v_slice := v_i;
    end if;
    if v_none is null and g.kind = 'nothing' then v_none := v_i; end if;
    v_acc := v_acc + round(g.chance * 100)::integer;
    v_i := v_i + 1;
  end loop;
  -- Landed on a prize that can't come out now (max / budget / item gone) = "Next time" (its own slice).
  v_win := v_hit.id is not null and v_hit.kind <> 'nothing' and private.prize_open(v_hit, s, v_spent);
  if not v_win and v_none is not null then v_slice := v_none; end if;

  if v_win and v_hit.kind in ('amount', 'percent', 'free_item') then
    if v_hit.kind = 'free_item' then
      select name into v_item from public.products where id = v_hit.product_id;
      select label into v_opt from public.product_variants where id = v_hit.variant_id;
    end if;
    v_val := private.prize_value(v_hit);
    insert into public.customer_rewards (shop_id, account_id, source, kind, value, product_id, variant_id, item_name,
                                         option_label, name, min_order, expires_at, earned_order_id)
    values (p_shop_id, p.account_id, 'game', v_hit.kind, case when v_hit.kind = 'free_item' then null else v_hit.value end,
            case when v_hit.kind = 'free_item' then v_hit.product_id end,
            case when v_hit.kind = 'free_item' then v_hit.variant_id end,
            v_item, v_opt, v_hit.label, s.prize_min,
            case when s.prize_days is null then null else now() + make_interval(days => s.prize_days) end,
            p.order_id)
    returning id into v_rew;
  elsif v_win and v_hit.kind = 'bonus' then
    v_unit := case when s.kind = 'stamps' then 'stamp' else 'point' end;
    a := private.loyalty_account(p_shop_id, p.account_id);
    update public.loyalty_accounts
       set stamps = stamps + case when v_unit = 'stamp' then v_hit.value::integer else 0 end,
           points = points + case when v_unit = 'point' then v_hit.value::integer else 0 end,
           expires_at = case when s.expiry_months is null then null else now() + make_interval(months => s.expiry_months) end,
           updated_at = now()
     where id = a.id
     returning * into a;
    insert into public.loyalty_ledger (shop_id, account_id, unit, kind, qty, balance, order_id)
    values (p_shop_id, p.account_id, v_unit, 'game', v_hit.value::integer,
            case when v_unit = 'stamp' then a.stamps else a.points end, p.order_id);
    if v_unit = 'stamp' then perform private.loyalty_fill_cards(a.id, p.order_id); end if;
  end if;

  v_res := jsonb_build_object(
    'kind', case when v_win then v_hit.kind else 'nothing' end,
    'label', case when v_win then v_hit.label end,
    'value', case when v_win then v_hit.value end,
    'item', v_item, 'option', v_opt,
    'unit', v_unit,
    'slice', v_slice,
    'expires_at', case when v_rew is not null and s.prize_days is not null then now() + make_interval(days => s.prize_days) end);
  update public.game_plays
     set played_at = now(), prize_id = case when v_win then v_hit.id end, reward_id = v_rew, result = v_res,
         budget_value = case when v_win and v_hit.kind in ('amount', 'free_item') then v_val else 0 end
   where id = p.id
   returning * into p;
  return private.game_view(p);
end;
$$;

-- The customer's plays (My account): orders with a play still to use or just played, newest first.
create function public.game_mine(p_shop_id uuid, p_token text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_acc uuid := private.account_of(p_shop_id, p_token);
begin
  if v_acc is null then return null; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('order', o.display_number, 'track_token', o.track_token,
                                                     'play_until', gp.play_until) order by gp.play_until), '[]'::jsonb)
          from public.game_plays gp join public.orders o on o.id = gp.order_id
          join public.shop_loyalty_settings s on s.shop_id = gp.shop_id
          where gp.shop_id = p_shop_id and gp.account_id = v_acc and gp.played_at is null and gp.play_until > now()
            and s.game_kind <> 'off');
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Owners: save the game settings + prizes (all or nothing)
-- ---------------------------------------------------------------------
create function public.loyalty_save_game(p_shop_id uuid, p_game jsonb, p_prizes jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_kind  text := coalesce(p_game ->> 'kind', 'off');
  v_types text[];
  v_ok    text[];
  x       jsonb;
  v_pos   integer := 0;
  v_ids   uuid[] := '{}';
  v_id    uuid;
  v_sum   numeric := 0;
  v_label text;
  v_pkind text;
begin
  if not private.is_shop_member(p_shop_id) then raise exception 'Not your shop' using errcode = '42501'; end if;
  if not private.is_shop_owner(p_shop_id) then raise exception 'Only the shop owner can change the game.' using errcode = '42501'; end if;
  if v_kind not in ('off', 'wheel', 'scratch') then raise exception 'Choose Off, Spin the wheel or Scratch card.' using errcode = '22023'; end if;
  if jsonb_typeof(p_prizes) is distinct from 'array' or jsonb_array_length(p_prizes) > 12 then
    raise exception 'Up to 12 prizes.' using errcode = '22023';
  end if;
  v_ok := case when exists (select 1 from public.shop_restaurant_settings r where r.shop_id = p_shop_id and r.restaurant_on and r.dine_in_on)
               then array['delivery', 'pickup', 'dine_in'] else array['delivery', 'pickup'] end;
  select coalesce(array_agg(distinct t), '{}') into v_types from jsonb_array_elements_text(coalesce(p_game -> 'types', '[]')) t;
  if cardinality(v_types) = 0 or not (v_types <@ v_ok) then
    raise exception 'Tick at least one order type for the game.' using errcode = '22023';
  end if;

  for x in select * from jsonb_array_elements(p_prizes) loop
    v_pos := v_pos + 1;
    v_pkind := x ->> 'kind';
    v_label := btrim(coalesce(x -> 'label' ->> 'en', ''));
    if char_length(v_label) < 1 or char_length(v_label) > 40 or private.has_html_tag(v_label) then
      raise exception 'Prize %: write a short label (up to 40 characters, no HTML).', v_pos using errcode = '22023';
    end if;
    if v_pkind is null or v_pkind not in ('amount', 'percent', 'free_item', 'bonus', 'nothing') then
      raise exception 'Prize %: choose a prize type.', v_pos using errcode = '22023';
    end if;
    if v_pkind = 'free_item' and not exists (select 1 from public.products p where p.id = (x ->> 'product_id')::uuid and p.shop_id = p_shop_id and p.kind <> 'deal') then
      raise exception 'Prize %: choose one of your items.', v_pos using errcode = '22023';
    end if;
    if v_pkind = 'free_item' and nullif(x ->> 'variant_id', '') is not null and not exists (
         select 1 from public.product_variants v where v.id = (x ->> 'variant_id')::uuid and v.product_id = (x ->> 'product_id')::uuid) then
      raise exception 'Prize %: that option isn''t one of the item''s.', v_pos using errcode = '22023';
    end if;
    if v_pkind = 'bonus' and (select kind from public.shop_loyalty_settings where shop_id = p_shop_id) = 'off' then
      raise exception 'Prize %: bonus stamps / points need a stamp card or points (Settings tab).', v_pos using errcode = '22023';
    end if;
    begin
      if (x ->> 'id') is not null and (x ->> 'id') <> '' and exists (select 1 from public.game_prizes where id = (x ->> 'id')::uuid and shop_id = p_shop_id) then
        update public.game_prizes set position = v_pos, label = jsonb_build_object('en', v_label), kind = v_pkind,
               value = case when v_pkind in ('free_item', 'nothing') then null else (x ->> 'value')::numeric end,
               product_id = case when v_pkind = 'free_item' then (x ->> 'product_id')::uuid end,
               variant_id = case when v_pkind = 'free_item' then nullif(x ->> 'variant_id', '')::uuid end,
               chance = (x ->> 'chance')::numeric, month_max = nullif(x ->> 'month_max', '')::integer,
               active = coalesce((x ->> 'active')::boolean, true)
         where id = (x ->> 'id')::uuid and shop_id = p_shop_id
         returning id into v_id;
      else
        insert into public.game_prizes (shop_id, position, label, kind, value, product_id, variant_id, chance, month_max, active)
        values (p_shop_id, v_pos, jsonb_build_object('en', v_label), v_pkind,
                case when v_pkind in ('free_item', 'nothing') then null else (x ->> 'value')::numeric end,
                case when v_pkind = 'free_item' then (x ->> 'product_id')::uuid end,
                case when v_pkind = 'free_item' then nullif(x ->> 'variant_id', '')::uuid end,
                (x ->> 'chance')::numeric, nullif(x ->> 'month_max', '')::integer, coalesce((x ->> 'active')::boolean, true))
        returning id into v_id;
      end if;
    exception
      when check_violation or invalid_text_representation or numeric_value_out_of_range then
        raise exception 'Prize %: check its value, chance (0–100) and max per month.', v_pos using errcode = '22023';
    end;
    v_ids := v_ids || v_id;
    if coalesce((x ->> 'active')::boolean, true) then v_sum := v_sum + (x ->> 'chance')::numeric; end if;
  end loop;
  delete from public.game_prizes where shop_id = p_shop_id and not (id = any (v_ids));

  if v_kind <> 'off' then
    if not exists (select 1 from public.game_prizes where shop_id = p_shop_id and active) then
      raise exception 'Add at least one prize to turn the game on.' using errcode = '22023';
    end if;
    if v_sum <> 100 then
      raise exception 'The chances of the prizes that are on must add up to 100 (now %).', v_sum using errcode = '22023';
    end if;
  end if;

  begin
    update public.shop_loyalty_settings set
      game_kind = v_kind,
      game_types = v_types,
      game_min = coalesce((p_game ->> 'min')::numeric, 0),
      game_days = coalesce((p_game ->> 'days')::integer, 3),
      game_budget = nullif(p_game ->> 'budget', '')::numeric,
      prize_days = nullif(p_game ->> 'prize_days', '')::integer,
      prize_min = coalesce((p_game ->> 'prize_min')::numeric, 0)
    where shop_id = p_shop_id;
  exception
    when check_violation or invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Check the game numbers (play within 1–30 days, prize valid 1–365 days, amounts 0 or more).' using errcode = '22023';
  end;
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Grants
-- ---------------------------------------------------------------------
revoke all on function private.game_settle(public.orders), private.on_order_game(), private.prize_value(public.game_prizes),
  private.game_spent(uuid), private.prize_open(public.game_prizes, public.shop_loyalty_settings, numeric),
  private.game_slices(uuid), private.game_view(public.game_plays) from public, anon, authenticated;
revoke all on function public.game_state(uuid, text), public.game_play(uuid, text, text), public.game_mine(uuid, text),
  public.loyalty_save_game(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.game_state(uuid, text), public.game_play(uuid, text, text), public.game_mine(uuid, text) to service_role;
grant execute on function public.loyalty_save_game(uuid, jsonb, jsonb) to authenticated;
