-- Step 14.1: Customers (per shop) — the list + the customer page, built from the orders.
--
--   * shop_customers      = one PERSON per shop (private note; `linked_to` = the head of a linked group, Step 14.2).
--   * shop_customer_keys  = which phone record (customers) / email account (customer_accounts) belongs to a person.
--                           Made by triggers when a phone record or an email account is created (= by orders), so
--                           there is nothing to set up; existing ones are filled below.
--   * customer_history    = what staff changed on a customer (note now; link / block / export later), who + when.
--   The NUMBERS (orders, total spent, last order, area, how they ordered…) are worked out LIVE from the orders every
--   time (customers_find / customer_view): never stored, so edits, refunds, returns and exchanges are always right.
--   An order belongs to its email account's person, else its phone's person. Exchange orders never count as an extra
--   order; their extra payment / money back adjusts total spent. Closed table bills count as one order for the
--   customer who earned on them. Tables: no direct access for anyone; functions only, each with its own right.
--
-- Rights (one helper, private.can = lib/backoffice/rights.ts; temporary rule: every member): customers_view,
-- customers_contact_view, customers_export, customer_note_edit, customer_link, customer_block, back_in_stock_view,
-- settings_search.

-- =====================================================================
-- 1. Rights
-- =====================================================================
create or replace function private.can(p_shop uuid, p_action text)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_action is null or p_action not in ('create_order', 'edit_order', 'change_price', 'give_discount',
                                          'change_delivery_fee', 'exchange', 'refund',
                                          'invoice_settings_view', 'invoice_settings_edit', 'invoice_share',
                                          'invoice_print', 'invoice_download', 'email_resend',
                                          'packing_print',
                                          'customers_view', 'customers_contact_view', 'customers_export',
                                          'customer_note_edit', 'customer_link', 'customer_block',
                                          'back_in_stock_view', 'settings_search') then
    raise exception 'Unknown action %', p_action using errcode = '22023';
  end if;
  if p_shop is null or not private.is_shop_member(p_shop) then return false; end if;
  -- Temporary rule (an owner setting per shop later): prices, discounts and delivery fees = owners.
  -- invoice_settings_edit follows the rest of Settings (owners edit, members view).
  if p_action in ('change_price', 'give_discount', 'change_delivery_fee', 'invoice_settings_edit') then
    return private.is_shop_owner(p_shop);
  end if;
  return true;
end;
$$;
revoke all on function private.can(uuid, text) from public, anon, authenticated;


-- =====================================================================
-- 2. Search helper (= normalizeSearch in lib/i18n/search.ts, same test cases)
-- =====================================================================
create or replace function private.search_norm(p text)
returns text
language sql immutable parallel safe set search_path = ''
as $$
  select btrim(regexp_replace(lower(translate(
           regexp_replace(normalize(coalesce(p, ''), NFKD), '[̀-ًͯ-ٰٟۖ-ۭـ]', '', 'g'),
           'آأإٱةىؤئ٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹', 'ااااهيوي01234567890123456789')), '\s+', ' ', 'g'))
$$;

-- "+96170123456" → "70 ••• 456"; "rana@gmail.com" → "ra•••@gmail.com" (without customers_contact_view).
create or replace function private.mask_phone(p text)
returns text language sql immutable set search_path = ''
as $$ select case when p is null then null else left(regexp_replace(p, '^\+961', ''), 2) || ' ••• ' || right(p, 3) end $$;
create or replace function private.mask_email(p text)
returns text language sql immutable set search_path = ''
as $$ select case when p is null or position('@' in p) = 0 then p else left(split_part(p, '@', 1), 2) || '•••@' || split_part(p, '@', 2) end $$;

revoke all on function private.search_norm(text), private.mask_phone(text), private.mask_email(text) from public, anon, authenticated;


-- =====================================================================
-- 3. Tables
-- =====================================================================
create table public.shop_customers (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  shop_id     uuid not null references public.shops (id) on delete cascade,
  linked_to   uuid,  -- Step 14.2: the head of the linked group (null = this person is a head)
  note        text check (char_length(note) <= 2000),
  note_at     timestamptz,
  note_by     text check (char_length(note_by) <= 100),
  unique (id, shop_id)
);
create index shop_customers_shop_idx on public.shop_customers (shop_id);

create table public.shop_customer_keys (
  id           uuid primary key default gen_random_uuid(),
  shop_id      uuid not null,
  person_id    uuid not null,
  customer_id  uuid unique,
  account_id   uuid unique,
  check (num_nonnulls(customer_id, account_id) = 1),
  foreign key (person_id, shop_id) references public.shop_customers (id, shop_id) on delete cascade,
  foreign key (customer_id, shop_id) references public.customers (id, shop_id) on delete cascade,
  foreign key (account_id, shop_id) references public.customer_accounts (id, shop_id) on delete cascade
);
create index shop_customer_keys_person_idx on public.shop_customer_keys (person_id);
create index shop_customer_keys_shop_idx on public.shop_customer_keys (shop_id);

create table public.customer_history (
  id             uuid primary key default gen_random_uuid(),
  at             timestamptz not null default now(),
  shop_id        uuid not null references public.shops (id) on delete cascade,
  person_id      uuid,  -- null = about the whole list (e.g. an export)
  text           text not null check (char_length(text) between 1 and 1000),
  actor_user_id  uuid,
  actor_label    text not null check (char_length(actor_label) between 1 and 100),
  foreign key (person_id, shop_id) references public.shop_customers (id, shop_id) on delete cascade
);
create index customer_history_person_idx on public.customer_history (person_id, at desc);
create index customer_history_shop_idx on public.customer_history (shop_id, at desc);

alter table public.shop_customers enable row level security;
alter table public.shop_customer_keys enable row level security;
alter table public.customer_history enable row level security;
revoke all on public.shop_customers, public.shop_customer_keys, public.customer_history from public, anon, authenticated;

create index if not exists orders_shop_customer_idx on public.orders (shop_id, customer_id) where customer_id is not null;
create index if not exists orders_shop_account_idx on public.orders (shop_id, account_id) where account_id is not null;


-- =====================================================================
-- 4. A person for every phone record and email account (triggers + the ones that exist)
-- =====================================================================
create or replace function private.customer_person_for(p_shop uuid, p_customer uuid, p_account uuid)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v uuid;
begin
  select person_id into v from public.shop_customer_keys
   where (p_customer is not null and customer_id = p_customer) or (p_account is not null and account_id = p_account)
   limit 1;
  if v is not null then return v; end if;
  insert into public.shop_customers (shop_id) values (p_shop) returning id into v;
  insert into public.shop_customer_keys (shop_id, person_id, customer_id, account_id) values (p_shop, v, p_customer, p_account);
  return v;
end;
$$;

create or replace function private.customer_person_on_phone()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.customer_person_for(new.shop_id, new.id, null);
  return null;
end;
$$;
create or replace function private.customer_person_on_account()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.customer_person_for(new.shop_id, null, new.id);
  return null;
end;
$$;
revoke all on function private.customer_person_for(uuid, uuid, uuid), private.customer_person_on_phone(),
  private.customer_person_on_account() from public, anon, authenticated;

create trigger customers_person after insert on public.customers
  for each row execute function private.customer_person_on_phone();
create trigger customer_accounts_person after insert on public.customer_accounts
  for each row execute function private.customer_person_on_account();

-- The ones that already exist.
do $$
declare r record;
begin
  for r in select c.shop_id, c.id from public.customers c
            where not exists (select 1 from public.shop_customer_keys k where k.customer_id = c.id) loop
    perform private.customer_person_for(r.shop_id, r.id, null);
  end loop;
  for r in select a.shop_id, a.id from public.customer_accounts a
            where not exists (select 1 from public.shop_customer_keys k where k.account_id = a.id) loop
    perform private.customer_person_for(r.shop_id, null, r.id);
  end loop;
end $$;


-- =====================================================================
-- 5. Who did it (history)
-- =====================================================================
create or replace function private.customer_log(p_shop uuid, p_person uuid, p_text text)
returns void language sql security definer set search_path = ''
as $$
  insert into public.customer_history (shop_id, person_id, text, actor_user_id, actor_label)
  values (p_shop, p_person, left(p_text, 1000), (select auth.uid()), private.member_name());
$$;
revoke all on function private.customer_log(uuid, uuid, text) from public, anon, authenticated;


-- =====================================================================
-- 6. The customers of a shop, with their numbers (one row per linked group)
-- =====================================================================
-- Every order of the shop with its customer group (gid); `counted` = not cancelled / refused / returned.
create or replace function private.customer_orders(p_shop uuid)
returns table (gid uuid, order_id uuid, created_at timestamptz, status text, stage text, source text, method text,
               total numeric, money_back numeric, counted boolean, area text, name text, phone text, lang text,
               customer_id uuid)
language sql stable security definer set search_path = ''
as $$
  with keys as (
    select k.customer_id, k.account_id, coalesce(p.linked_to, p.id) as gid
      from public.shop_customer_keys k join public.shop_customers p on p.id = k.person_id
     where k.shop_id = p_shop
  )
  select coalesce(ka.gid, kc.gid), o.id, o.created_at, o.status, o.stage, o.source, o.method, o.total,
         -- an exchange's money back to the customer (owed or sent), never counted twice
         case when o.source = 'exchange'
              then greatest(coalesce(o.refund_owed, 0) + coalesce(o.refunded, 0), coalesce(o.exchange_refund, 0)) else 0 end,
         o.status not in ('cancelled', 'refused') and o.stage is distinct from 'returned',
         case when o.method = 'delivery' then coalesce(nullif(o.area_name, ''), nullif(o.city, '')) end,
         coalesce(c.name, o.guest_name), c.phone, o.customer_language, o.customer_id
    from public.orders o
    left join keys ka on ka.account_id = o.account_id
    left join keys kc on kc.customer_id = o.customer_id
    left join public.customers c on c.id = o.customer_id
   where o.shop_id = p_shop and o.table_bill_id is null
     and (o.account_id is not null or o.customer_id is not null)
  union all
  -- Closed table bills: one order for the customer who earned on it.
  select ka.gid, b.id, coalesce(b.closed_at, b.opened_at), 'paid', 'served', 'table', 'dine_in',
         coalesce((select sum(x.total) from public.orders x where x.table_bill_id = b.id and x.status not in ('cancelled', 'refused')), 0)
           + b.service_amount + case when b.tva_rate is not null and b.tva_included = false then b.service_tva else 0 end,
         0, true, null, null, null, null, null
    from public.table_bills b
    join keys ka on ka.account_id = private.bill_account(b)
   where b.shop_id = p_shop and b.status = 'closed'
$$;
revoke all on function private.customer_orders(uuid) from public, anon, authenticated;

-- One row per group with everything the list needs (no paging, no rights: callers check).
create or replace function private.customer_rows(p_shop uuid)
returns table (gid uuid, name text, phone text, email text, account_id uuid, area text, lang text, orders integer,
               spent numeric, last_at timestamptz, first_at timestamptz, sources text[], refused_here integer,
               refused_elsewhere integer, stamps integer, points integer, ready integer, phones text[])
language sql stable security definer set search_path = ''
as $$
  with o as (select * from private.customer_orders(p_shop) where gid is not null),
  s as (
    select o.gid,
           (count(*) filter (where o.counted and o.source is distinct from 'exchange'))::int as orders,
           coalesce(sum(o.total) filter (where o.counted), 0) - coalesce(sum(o.money_back) filter (where o.counted), 0) as spent,
           max(o.created_at) filter (where o.counted) as last_at,
           min(o.created_at) filter (where o.counted) as first_at,
           array_agg(distinct o.source) filter (where o.source is not null and o.source <> 'exchange') as sources,
           (count(*) filter (where o.status = 'refused'))::int as refused_here,
           array_agg(distinct o.phone) filter (where o.phone is not null) as order_phones
      from o group by o.gid
  ),
  acc as (  -- the group's email account (at most one per group, Step 14.2) and its phones
    select coalesce(p.linked_to, p.id) as gid,
           (array_agg(k.account_id) filter (where k.account_id is not null))[1] as account_id,
           array_agg(c.phone) filter (where c.phone is not null) as phones
      from public.shop_customer_keys k
      join public.shop_customers p on p.id = k.person_id
      left join public.customers c on c.id = k.customer_id
     where k.shop_id = p_shop
     group by 1
  )
  , ph as (  -- every phone of the group: its phone records + the phones on its orders (an email customer's too)
    select s.gid, array(select distinct x from unnest(coalesce(acc.phones, '{}') || coalesce(s.order_phones, '{}')) x order by x) as phones
      from s left join acc on acc.gid = s.gid
  )
  select s.gid, lo.name, coalesce(lo.phone, ph.phones[1]), ca.email, acc.account_id, la.area, lo.lang,
         s.orders, round(s.spent, 2), s.last_at, s.first_at, coalesce(s.sources, '{}'), s.refused_here,
         (select count(*)::int from public.delivery_outcomes d join public.orders x on x.id = d.order_id
           where d.phone_hash = any (select private.phone_hash(p1) from unnest(ph.phones) p1)
             and d.outcome = 'refused' and d.shop_id <> p_shop and x.created_at < now() - interval '24 hours'),
         coalesce(lac.stamps, 0), coalesce(lac.points, 0),
         (select count(*)::int from public.customer_rewards r
           where r.shop_id = p_shop and r.account_id = acc.account_id and r.state = 'ready'
             and (r.expires_at is null or r.expires_at > now())),
         ph.phones
    from s
    join ph on ph.gid = s.gid
    left join acc on acc.gid = s.gid
    left join public.customer_accounts ca on ca.id = acc.account_id
    left join public.loyalty_accounts lac on lac.shop_id = p_shop and lac.account_id = acc.account_id
    left join lateral (
      select o.name, o.phone, o.lang from o where o.gid = s.gid and (o.name is not null or o.phone is not null)
       order by o.created_at desc limit 1
    ) lo on true
    left join lateral (
      select o.area from o where o.gid = s.gid and o.area is not null order by o.created_at desc limit 1
    ) la on true
$$;
revoke all on function private.customer_rows(uuid) from public, anon, authenticated;

create or replace function public.customers_find(
  p_shop    uuid,
  p_q       text default null,
  p_filters jsonb default '{}'::jsonb,
  p_sort    text default 'last',
  p_offset  integer default 0,
  p_limit   integer default 50
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_q       text := private.search_norm(left(coalesce(p_q, ''), 80));
  v_raw     text := left(btrim(coalesce(p_q, '')), 80);
  v_dig     text;
  v_limit   integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_offset  integer := least(greatest(coalesce(p_offset, 0), 0), 100000);
  v_contact boolean;
  f         jsonb := coalesce(p_filters, '{}'::jsonb);
  f_kind    text := nullif(f ->> 'kind', '');
  f_area    text := nullif(btrim(coalesce(f ->> 'area', '')), '');
  f_source  text := nullif(f ->> 'source', '');
  s         public.shop_loyalty_settings;
  v_out     jsonb;
begin
  if not private.can(p_shop, 'customers_view') then
    raise exception 'right_missing: customers_view' using errcode = '42501';
  end if;
  if coalesce(p_sort, 'last') not in ('last', 'spent', 'orders', 'rewards') then raise exception 'Unknown sort' using errcode = '22023'; end if;
  if f_kind is not null and f_kind not in ('new', 'returning') then raise exception 'Unknown filter' using errcode = '22023'; end if;
  v_contact := private.can(p_shop, 'customers_contact_view');
  v_dig := regexp_replace(regexp_replace(regexp_replace(v_raw, '\D', '', 'g'), '^961', ''), '^0', '');
  if char_length(v_dig) < 3 or v_raw ~ '[^0-9 +()-]' then v_dig := null; end if;
  perform private.loyalty_expire(p_shop);
  select * into s from public.shop_loyalty_settings where shop_id = p_shop;

  with r as (
    select * from private.customer_rows(p_shop) x
     where (v_q = ''
            or private.search_norm(x.name) like '%' || v_q || '%'
            or position(v_q in lower(coalesce(x.email, ''))) > 0
            or (v_dig is not null and exists (select 1 from unnest(x.phones) ph where ph like '%' || v_dig || '%')))
       and (not coalesce((f ->> 'ready')::boolean, false) or x.ready > 0)
       and (f_kind is null or (f_kind = 'new' and x.orders = 1) or (f_kind = 'returning' and x.orders >= 2))
       and (not coalesce((f ->> 'quiet')::boolean, false) or x.last_at is null or x.last_at < now() - interval '60 days')
       and (not coalesce((f ->> 'refused')::boolean, false) or x.refused_elsewhere > 0)
       and (f_area is null or private.search_norm(x.area) = private.search_norm(f_area))
       and (f_source is null or f_source = any (x.sources))
  ),
  page as (
    select * from r
     order by
       case when p_sort = 'spent' then r.spent end desc nulls last,
       case when p_sort = 'orders' then r.orders end desc nulls last,
       case when p_sort = 'rewards' then r.ready end desc nulls last,
       case when p_sort = 'rewards' then (case when s.kind = 'stamps' then r.stamps else r.points end) end desc nulls last,
       r.last_at desc nulls last, r.gid
     offset v_offset limit v_limit
  )
  select jsonb_build_object(
    'total', (select count(*) from r),
    'contact', v_contact,
    'loyalty', jsonb_build_object('kind', coalesce(s.kind, 'off'), 'per_card', s.stamps_per_card),
    'areas', (select coalesce(jsonb_agg(distinct x.area order by x.area), '[]'::jsonb)
                from private.customer_rows(p_shop) x where x.area is not null),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', p.gid, 'name', p.name,
               'phone', case when v_contact then p.phone else private.mask_phone(p.phone) end,
               'email', case when v_contact then p.email else private.mask_email(p.email) end,
               'area', p.area, 'lang', p.lang, 'orders', p.orders, 'spent', p.spent, 'last_at', p.last_at,
               'sources', to_jsonb(p.sources), 'refused_here', p.refused_here, 'refused_elsewhere', p.refused_elsewhere,
               'stamps', p.stamps, 'points', p.points, 'ready', p.ready, 'has_account', p.account_id is not null)
             order by
               case when p_sort = 'spent' then p.spent end desc nulls last,
               case when p_sort = 'orders' then p.orders end desc nulls last,
               case when p_sort = 'rewards' then p.ready end desc nulls last,
               case when p_sort = 'rewards' then (case when s.kind = 'stamps' then p.stamps else p.points end) end desc nulls last,
               p.last_at desc nulls last, p.gid), '[]'::jsonb) from page p)
  ) into v_out;
  return v_out;
end;
$$;


-- =====================================================================
-- 7. One customer (the page)
-- =====================================================================
create or replace function public.customer_view(p_person uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  p         public.shop_customers;
  v_gid     uuid;
  v_contact boolean;
  r         record;
  s         public.shop_loyalty_settings;
begin
  select * into p from public.shop_customers where id = p_person;
  if not found or not private.can(p.shop_id, 'customers_view') then
    raise exception 'Customer not found' using errcode = '42501';
  end if;
  v_gid := coalesce(p.linked_to, p.id);
  select * into p from public.shop_customers where id = v_gid;
  v_contact := private.can(p.shop_id, 'customers_contact_view');
  select * into r from private.customer_rows(p.shop_id) x where x.gid = v_gid;
  select * into s from public.shop_loyalty_settings where shop_id = p.shop_id;

  return jsonb_build_object(
    'id', v_gid,
    'shop_id', p.shop_id,
    'contact', v_contact,
    'name', r.name,
    'lang', r.lang,
    'phone', case when v_contact then r.phone else private.mask_phone(r.phone) end,
    'phones', (select coalesce(jsonb_agg(case when v_contact then ph else private.mask_phone(ph) end), '[]'::jsonb) from unnest(coalesce(r.phones, '{}')) ph),
    'email', case when v_contact then r.email else private.mask_email(r.email) end,
    'account_id', r.account_id,
    'orders', coalesce(r.orders, 0),
    'spent', coalesce(r.spent, 0),
    'average', case when coalesce(r.orders, 0) > 0 then round(r.spent / r.orders, 2) end,
    'first_at', r.first_at,
    'last_at', r.last_at,
    'sources', to_jsonb(coalesce(r.sources, '{}')),
    'refused_here', coalesce(r.refused_here, 0),
    'refused_elsewhere', coalesce(r.refused_elsewhere, 0),
    'loyalty', jsonb_build_object('kind', coalesce(s.kind, 'off'), 'per_card', s.stamps_per_card,
                                  'stamps', coalesce(r.stamps, 0), 'points', coalesce(r.points, 0), 'ready', coalesce(r.ready, 0)),
    'note', p.note, 'note_at', p.note_at, 'note_by', p.note_by,
    -- Every delivery address used (latest first; the same address once).
    'addresses', (
      select coalesce(jsonb_agg(a.v order by a.at desc), '[]'::jsonb) from (
        select distinct on (private.address_key(o.city, o.area_name, o.street, o.building, o.floor, o.apartment))
               o.created_at as at,
               jsonb_build_object('governorate', o.governorate, 'district', o.district, 'city', o.city,
                                  'neighbourhood', o.neighbourhood, 'area_name', o.area_name, 'street', o.street,
                                  'building', o.building, 'floor', o.floor, 'apartment', o.apartment, 'details', o.details,
                                  'landmark', o.landmark, 'last_at', o.created_at) as v
          from private.customer_orders(p.shop_id) co
          join public.orders o on o.id = co.order_id
         where co.gid = v_gid and o.method = 'delivery'
         order by private.address_key(o.city, o.area_name, o.street, o.building, o.floor, o.apartment), o.created_at desc
      ) a limit 20),
    -- Every order (any status) + closed table bills, newest first.
    'order_list', (
      select coalesce(jsonb_agg(x.v order by x.at desc), '[]'::jsonb) from (
        select co.created_at as at, jsonb_build_object(
                 'id', co.order_id, 'kind', case when co.source = 'table' and o.id is null then 'bill' else 'order' end,
                 'number', coalesce(o.display_number, 'Check #' || b.check_number), 'created_at', co.created_at,
                 'status', co.status, 'stage', co.stage, 'source', co.source, 'method', co.method, 'total', co.total,
                 'counted', co.counted, 'invoice_token', o.invoice_token, 'exchange_of', ex.display_number) as v
          from private.customer_orders(p.shop_id) co
          left join public.orders o on o.id = co.order_id
          left join public.table_bills b on b.id = co.order_id
          left join public.orders ex on ex.id = o.exchange_of
         where co.gid = v_gid
         order by co.created_at desc
         limit 300
      ) x),
    'history', (
      select coalesce(jsonb_agg(jsonb_build_object('at', h.at, 'text', h.text, 'who', h.actor_label) order by h.at desc), '[]'::jsonb)
        from (select * from public.customer_history h
               where h.person_id in (select q.id from public.shop_customers q where coalesce(q.linked_to, q.id) = v_gid)
               order by h.at desc limit 100) h)
  );
end;
$$;


-- =====================================================================
-- 8. The private note (never shown to the customer)
-- =====================================================================
create or replace function public.customer_note_save(p_person uuid, p_note text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  p      public.shop_customers;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  select * into p from public.shop_customers where id = p_person for update;
  if not found or not private.is_shop_member(p.shop_id) then raise exception 'Customer not found' using errcode = '42501'; end if;
  if not private.can(p.shop_id, 'customer_note_edit') then raise exception 'right_missing: customer_note_edit' using errcode = '42501'; end if;
  if p.linked_to is not null then
    select * into p from public.shop_customers where id = p.linked_to for update;
  end if;
  if char_length(coalesce(v_note, '')) > 2000 then raise exception 'The note can be up to 2000 characters.' using errcode = '22023'; end if;
  if v_note is not distinct from p.note then return jsonb_build_object('ok', true); end if;
  update public.shop_customers set note = v_note, note_at = now(), note_by = private.member_name() where id = p.id;
  perform private.customer_log(p.shop_id, p.id, case when v_note is null then 'Note removed' else 'Note changed' end);
  return jsonb_build_object('ok', true);
end;
$$;


-- =====================================================================
-- 9. Which customer an order belongs to (links from Live / Invoices)
-- =====================================================================
create or replace function public.customer_of_order(p_order uuid)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select coalesce(pa.linked_to, pa.id, pc.linked_to, pc.id)
    from public.orders o
    left join public.shop_customer_keys ka on ka.account_id = o.account_id
    left join public.shop_customers pa on pa.id = ka.person_id
    left join public.shop_customer_keys kc on kc.customer_id = o.customer_id
    left join public.shop_customers pc on pc.id = kc.person_id
   where o.id = p_order and o.table_bill_id is null and private.can(o.shop_id, 'customers_view')
$$;

revoke all on function public.customers_find(uuid, text, jsonb, text, integer, integer), public.customer_view(uuid),
  public.customer_note_save(uuid, text), public.customer_of_order(uuid) from public, anon;
grant execute on function public.customers_find(uuid, text, jsonb, text, integer, integer), public.customer_view(uuid),
  public.customer_note_save(uuid, text), public.customer_of_order(uuid) to authenticated;
