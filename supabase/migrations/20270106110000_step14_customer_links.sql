-- Step 14.2: link / unlink customers + CSV export.
--
--   * customer_link(person, other)   (right customer_link): the two GROUPS become one (same shop only; a group holds AT MOST
--     ONE email account — two email accounts are refused, P0010 'two_accounts'). The group with the email account stays the
--     head (else the first one). Notes are kept (the other note is added under it). History line on the group.
--   * customer_unlink(person)        (right customer_link): that phone / email record leaves its group (a head hands the
--     group to the oldest other record).
--   * customer_links(person)         (customers_view): the group's records (phone / email, masked without
--     customers_contact_view) + "Maybe the same person" suggestions (same phone on their orders, or the same name).
--     Never links by itself.
--   * customers_export(shop, q, filters, sort)  (right customers_export): the list as shown (max 5000) + ONE shop-level
--     history line "Exported N customers" (who + when); customers_exports(shop) = the last 20 of them.
--   customers_find keeps its signature; its body moved to private.customers_query (shared with the export).

-- =====================================================================
-- 1. The list query (shared by the page and the export)
-- =====================================================================
create or replace function private.customers_query(
  p_shop uuid, p_q text, p_filters jsonb, p_sort text, p_offset integer, p_limit integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_q       text := private.search_norm(left(coalesce(p_q, ''), 80));
  v_raw     text := left(btrim(coalesce(p_q, '')), 80);
  v_dig     text;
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
  perform private.loyalty_expire(p_shop);
  select * into s from public.shop_loyalty_settings where shop_id = p_shop;

  with base as (select * from private.customer_rows(p_shop)),
  r as (
    select * from base x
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
  v jsonb;
begin
  if not private.can(p_shop, 'customers_view') then
    raise exception 'right_missing: customers_view' using errcode = '42501';
  end if;
  v := private.customers_query(p_shop, p_q, p_filters, p_sort,
                               least(greatest(coalesce(p_offset, 0), 0), 100000), least(greatest(coalesce(p_limit, 50), 1), 100));
  -- The page never needs the private note in the list.
  return jsonb_set(v, '{rows}', coalesce((select jsonb_agg(r - 'note' - 'phones') from jsonb_array_elements(v -> 'rows') r), '[]'::jsonb));
end;
$$;


-- =====================================================================
-- 2. CSV export (+ one shop-level history line)
-- =====================================================================
create or replace function public.customers_export(
  p_shop uuid, p_q text default null, p_filters jsonb default '{}'::jsonb, p_sort text default 'last'
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v jsonb;
  n integer;
begin
  if not private.can(p_shop, 'customers_view') or not private.can(p_shop, 'customers_export') then
    raise exception 'right_missing: customers_export' using errcode = '42501';
  end if;
  v := private.customers_query(p_shop, p_q, p_filters, p_sort, 0, 5000);
  n := jsonb_array_length(v -> 'rows');
  perform private.customer_log(p_shop, null,
    'Exported ' || n || case when n = 1 then ' customer' else ' customers' end
    || case when (v ->> 'contact')::boolean then '' else ' (without phone / email)' end);
  return v;
end;
$$;

create or replace function public.customers_exports(p_shop uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.can(p_shop, 'customers_view') then
    raise exception 'right_missing: customers_view' using errcode = '42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('at', h.at, 'text', h.text, 'who', h.actor_label) order by h.at desc), '[]'::jsonb)
            from (select * from public.customer_history h where h.shop_id = p_shop and h.person_id is null
                   order by h.at desc limit 20) h);
end;
$$;


-- =====================================================================
-- 3. Link / unlink
-- =====================================================================
-- A short label for history lines: name, else the masked phone / email.
create or replace function private.customer_label(p_shop uuid, p_gid uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select coalesce(x.name, private.mask_phone(x.phone), private.mask_email(x.email)) from private.customer_rows(p_shop) x where x.gid = p_gid),
    (select coalesce(private.mask_phone(c.phone), private.mask_email(a.email))
       from public.shop_customer_keys k
       left join public.customers c on c.id = k.customer_id
       left join public.customer_accounts a on a.id = k.account_id
      where k.person_id = p_gid limit 1),
    'a customer')
$$;
revoke all on function private.customer_label(uuid, uuid) from public, anon, authenticated;

create or replace function public.customer_link(p_person uuid, p_other uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  a      public.shop_customers;
  b      public.shop_customers;
  v_head uuid;
  v_tail uuid;
  v_acc  integer;
  v_la   text;
  v_lb   text;
  v_note text;
begin
  select * into a from public.shop_customers where id = p_person;
  select * into b from public.shop_customers where id = p_other;
  if a.id is null or b.id is null or a.shop_id <> b.shop_id or not private.is_shop_member(a.shop_id) then
    raise exception 'Customer not found' using errcode = '42501';
  end if;
  if not private.can(a.shop_id, 'customer_link') then raise exception 'right_missing: customer_link' using errcode = '42501'; end if;
  -- One shop at a time: lock the shop's customer groups while they change.
  perform pg_advisory_xact_lock(hashtext('customer_link'), hashtext(a.shop_id::text));
  select * into a from public.shop_customers where id = coalesce((select linked_to from public.shop_customers where id = p_person), p_person) for update;
  select * into b from public.shop_customers where id = coalesce((select linked_to from public.shop_customers where id = p_other), p_other) for update;
  if a.id = b.id then raise exception 'already_linked' using errcode = 'P0010'; end if;

  select count(*) into v_acc from public.shop_customer_keys k join public.shop_customers p on p.id = k.person_id
   where coalesce(p.linked_to, p.id) in (a.id, b.id) and k.account_id is not null;
  if v_acc > 1 then raise exception 'two_accounts' using errcode = 'P0010'; end if;

  -- The group with the email account stays the head (its page keeps the rewards); else the one the member opened.
  if exists (select 1 from public.shop_customer_keys k join public.shop_customers p on p.id = k.person_id
              where coalesce(p.linked_to, p.id) = b.id and k.account_id is not null) then
    v_head := b.id; v_tail := a.id;
  else
    v_head := a.id; v_tail := b.id;
  end if;
  v_la := private.customer_label(a.shop_id, v_head);
  v_lb := private.customer_label(a.shop_id, v_tail);

  select nullif(btrim(concat_ws(E'\n', (select note from public.shop_customers where id = v_head),
                                       (select note from public.shop_customers where id = v_tail))), '')
    into v_note;
  update public.shop_customers set linked_to = v_head
   where shop_id = a.shop_id and (id = v_tail or linked_to = v_tail);
  update public.shop_customers
     set note = left(v_note, 2000),
         note_at = case when (select note from public.shop_customers where id = v_tail) is not null then now() else note_at end,
         note_by = case when (select note from public.shop_customers where id = v_tail) is not null then private.member_name() else note_by end
   where id = v_head;
  update public.shop_customers set note = null, note_at = null, note_by = null where id = v_tail;
  perform private.customer_log(a.shop_id, v_head, 'Linked ' || v_la || ' with ' || v_lb);
  return jsonb_build_object('ok', true, 'head', v_head);
end;
$$;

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
  v_lab := (select coalesce(private.mask_phone(c.phone), private.mask_email(a.email))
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


-- =====================================================================
-- 4. The group's records + "Maybe the same person"
-- =====================================================================
create or replace function public.customer_links(p_person uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  p         public.shop_customers;
  v_gid     uuid;
  v_contact boolean;
  v_phones  text[];
  v_name    text;
  v_acc     boolean;
begin
  select * into p from public.shop_customers where id = p_person;
  if not found or not private.can(p.shop_id, 'customers_view') then raise exception 'Customer not found' using errcode = '42501'; end if;
  v_gid := coalesce(p.linked_to, p.id);
  v_contact := private.can(p.shop_id, 'customers_contact_view');
  select x.phones, private.search_norm(x.name), x.account_id is not null into v_phones, v_name, v_acc
    from private.customer_rows(p.shop_id) x where x.gid = v_gid;

  return jsonb_build_object(
    'head', v_gid,
    'records', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', q.id, 'head', q.id = v_gid,
               'phone', case when v_contact then c.phone else private.mask_phone(c.phone) end,
               'email', case when v_contact then a.email else private.mask_email(a.email) end) order by q.id <> v_gid, q.created_at), '[]'::jsonb)
        from public.shop_customers q
        join public.shop_customer_keys k on k.person_id = q.id
        left join public.customers c on c.id = k.customer_id
        left join public.customer_accounts a on a.id = k.account_id
       where q.shop_id = p.shop_id and coalesce(q.linked_to, q.id) = v_gid),
    'suggestions', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'id', x.gid, 'name', x.name, 'reason', x.reason, 'orders', x.orders, 'last_at', x.last_at, 'can_link', x.can_link,
               'phone', case when v_contact then x.phone else private.mask_phone(x.phone) end,
               'email', case when v_contact then x.email else private.mask_email(x.email) end) order by x.reason, x.last_at desc nulls last), '[]'::jsonb)
        from (
          select r.gid, r.name, r.phone, r.email, r.orders, r.last_at,
                 case when r.phones && coalesce(v_phones, '{}') then 'phone' else 'name' end as reason,
                 not (coalesce(v_acc, false) and r.account_id is not null) as can_link
            from private.customer_rows(p.shop_id) r
           where r.gid <> v_gid
             and (r.phones && coalesce(v_phones, '{}')
                  or (coalesce(v_name, '') <> '' and char_length(v_name) >= 3 and private.search_norm(r.name) = v_name))
           order by 1 limit 5
        ) x)
  );
end;
$$;

revoke all on function public.customers_export(uuid, text, jsonb, text), public.customers_exports(uuid), public.customer_link(uuid, uuid),
  public.customer_unlink(uuid), public.customer_links(uuid) from public, anon;
grant execute on function public.customers_export(uuid, text, jsonb, text), public.customers_exports(uuid), public.customer_link(uuid, uuid),
  public.customer_unlink(uuid), public.customer_links(uuid) to authenticated;
