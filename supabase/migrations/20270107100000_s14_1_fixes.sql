-- =====================================================================
-- Step 14 fix round S14-1
--   1. Customers search: an order number finds the customer who placed it ("GLOD-0015" exactly, or "0015" / "#15").
--   2. Customer history lines (link / unlink) name a record by its FULL phone ("71 111 017") and email, never masked.
--      (Lines written before this keep their text.)
-- Safe to run again (create or replace).
-- =====================================================================
set lock_timeout = '10s';

-- "+96170111014" → "70 111 014"; "+9613123456" → "03 123 456" (the way people write Lebanese mobiles).
create or replace function private.local_phone(p text)
returns text language sql immutable set search_path = ''
as $$
  select case when p is null then null else (
    with d as (select case when char_length(regexp_replace(p, '^\+961', '')) = 7 then '0' else '' end || regexp_replace(p, '^\+961', '') as n)
    select left(n, 2) || ' ' || substr(n, 3, 3) || ' ' || substr(n, 6) from d) end
$$;
revoke all on function private.local_phone(text) from public, anon, authenticated;

-- Customers list / export: + order numbers.
create or replace function private.customers_query(
  p_shop uuid, p_q text, p_filters jsonb, p_sort text, p_offset integer, p_limit integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_q       text := private.search_norm(left(coalesce(p_q, ''), 80));
  v_raw     text := left(btrim(coalesce(p_q, '')), 80);
  v_dig     text;
  -- S14-1: an order number finds the customer who placed it: "GLOD-0015" (exact) or "0015" / "#15" (the shop's number).
  v_numtxt  text := upper(regexp_replace(left(btrim(coalesce(p_q, '')), 80), '\s', '', 'g'));
  v_num     integer := case when btrim(coalesce(p_q, '')) ~ '^#?\s*[0-9]{1,6}$' then nullif(regexp_replace(p_q, '\D', '', 'g'), '')::integer end;
  v_by_num  uuid[];
  v_contact boolean := private.can(p_shop, 'customers_contact_view');
  f         jsonb := coalesce(p_filters, '{}'::jsonb);
  f_kind    text := nullif(f ->> 'kind', '');
  f_area    text := nullif(btrim(coalesce(f ->> 'area', '')), '');
  f_source  text := nullif(f ->> 'source', '');
  v_sort    text := coalesce(p_sort, 'last');
  s         public.shop_loyalty_settings;
  v_out     jsonb;
begin
  if v_sort not in ('last', 'spent', 'orders', 'rewards') then raise exception 'Unknown sort' using errcode = '22023'; end if;
  if f_kind is not null and f_kind not in ('new', 'returning') then raise exception 'Unknown filter' using errcode = '22023'; end if;
  v_dig := regexp_replace(regexp_replace(regexp_replace(v_raw, '\D', '', 'g'), '^961', ''), '^0', '');
  if char_length(v_dig) < 3 or v_raw ~ '[^0-9 +()-]' then v_dig := null; end if;
  if v_numtxt ~ '^[A-Z0-9]{2,5}-[0-9]{1,9}$' or v_num is not null then
    v_by_num := array(select co.gid from private.customer_orders(p_shop) co
                        join public.orders o on o.id = co.order_id
                       where co.gid is not null
                         and (upper(o.display_number) = v_numtxt or (v_num is not null and o.order_number = v_num)));
  end if;
  perform private.loyalty_expire(p_shop);
  select * into s from public.shop_loyalty_settings where shop_id = p_shop;

  with base as (select * from private.customer_rows(p_shop)),
  r as (
    select * from base x
     where (v_q = ''
            or private.search_norm(x.name) like '%' || v_q || '%'
            or position(v_q in lower(coalesce(x.email, ''))) > 0
            or (v_dig is not null and exists (select 1 from unnest(x.phones) ph where ph like '%' || v_dig || '%'))
            or x.gid = any (coalesce(v_by_num, '{}')))
       and (not coalesce((f ->> 'ready')::boolean, false) or x.ready > 0)
       and (f_kind is null or (f_kind = 'new' and x.orders = 1) or (f_kind = 'returning' and x.orders >= 2))
       and (not coalesce((f ->> 'quiet')::boolean, false) or x.last_at is null or x.last_at < now() - interval '60 days')
       and (not coalesce((f ->> 'refused')::boolean, false) or x.refused_elsewhere > 0)
       and (f_area is null or private.search_norm(x.area) = private.search_norm(f_area))
       and (f_source is null or f_source = any (x.sources))
  ),
  ranked as (
    select r.*, row_number() over (order by
       case when v_sort = 'spent' then r.spent end desc nulls last,
       case when v_sort = 'orders' then r.orders end desc nulls last,
       case when v_sort = 'rewards' then r.ready end desc nulls last,
       case when v_sort = 'rewards' then (case when s.kind = 'stamps' then r.stamps else r.points end) end desc nulls last,
       r.last_at desc nulls last, r.gid) as n
      from r
  ),
  page as (select * from ranked where n > p_offset and n <= p_offset + p_limit)
  select jsonb_build_object(
    'total', (select count(*) from r),
    'contact', v_contact,
    'loyalty', jsonb_build_object('kind', coalesce(s.kind, 'off'), 'per_card', s.stamps_per_card),
    'areas', (select coalesce(jsonb_agg(distinct x.area order by x.area), '[]'::jsonb) from base x where x.area is not null),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', p.gid, 'name', p.name,
               'phone', case when v_contact then p.phone else private.mask_phone(p.phone) end,
               'phones', case when v_contact then to_jsonb(p.phones) else '[]'::jsonb end,
               'email', case when v_contact then p.email else private.mask_email(p.email) end,
               'area', p.area, 'lang', p.lang, 'orders', p.orders, 'spent', p.spent, 'last_at', p.last_at, 'first_at', p.first_at,
               'sources', to_jsonb(p.sources), 'refused_here', p.refused_here, 'refused_elsewhere', p.refused_elsewhere,
               'stamps', p.stamps, 'points', p.points, 'ready', p.ready, 'has_account', p.account_id is not null,
               'note', (select c.note from public.shop_customers c where c.id = p.gid))
             order by p.n), '[]'::jsonb) from page p)
  ) into v_out;
  return v_out;
end;
$$;
revoke all on function private.customers_query(uuid, text, jsonb, text, integer, integer) from public, anon, authenticated;

-- A short label for history lines: name, else the phone / email in full.
create or replace function private.customer_label(p_shop uuid, p_gid uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select coalesce(x.name, private.local_phone(x.phone), x.email) from private.customer_rows(p_shop) x where x.gid = p_gid),
    (select coalesce(private.local_phone(c.phone), a.email)
       from public.shop_customer_keys k
       left join public.customers c on c.id = k.customer_id
       left join public.customer_accounts a on a.id = k.account_id
      where k.person_id = p_gid limit 1),
    'a customer')
$$;
revoke all on function private.customer_label(uuid, uuid) from public, anon, authenticated;

create or replace function public.customer_unlink(p_person uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  p      public.shop_customers;
  v_new  uuid;
  v_head uuid;
  v_lab  text;
begin
  select * into p from public.shop_customers where id = p_person;
  if not found or not private.is_shop_member(p.shop_id) then raise exception 'Customer not found' using errcode = '42501'; end if;
  if not private.can(p.shop_id, 'customer_link') then raise exception 'right_missing: customer_link' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('customer_link'), hashtext(p.shop_id::text));
  select * into p from public.shop_customers where id = p_person for update;
  v_lab := (select coalesce(private.local_phone(c.phone), a.email)
              from public.shop_customer_keys k
              left join public.customers c on c.id = k.customer_id
              left join public.customer_accounts a on a.id = k.account_id
             where k.person_id = p.id limit 1);

  if p.linked_to is not null then
    v_head := p.linked_to;
    update public.shop_customers set linked_to = null where id = p.id;
  else
    -- A head: the oldest other record takes the group (and its note).
    select id into v_new from public.shop_customers where linked_to = p.id order by created_at, id limit 1;
    if v_new is null then raise exception 'not_linked' using errcode = 'P0010'; end if;
    v_head := v_new;
    update public.shop_customers set linked_to = null, note = p.note, note_at = p.note_at, note_by = p.note_by where id = v_new;
    update public.shop_customers set linked_to = v_new where linked_to = p.id and id <> v_new;
    update public.shop_customers set note = null, note_at = null, note_by = null where id = p.id;
  end if;
  perform private.customer_log(p.shop_id, v_head, 'Unlinked ' || coalesce(v_lab, 'a record'));
  perform private.customer_log(p.shop_id, p.id, 'Unlinked ' || coalesce(v_lab, 'a record'));
  return jsonb_build_object('ok', true, 'head', v_head);
end;
$$;

reset lock_timeout;
