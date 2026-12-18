-- Step 14.3: blocking customers.
--
--   * shop_customers.blocked_at / blocked_reason / blocked_by. A customer GROUP is blocked when any of its records is
--     (so linking / unlinking never loses a block). customer_block(person, reason) (reason 3–200) / customer_unblock(person)
--     (right customer_block; history lines).
--   * Orders the CUSTOMER places online (source website / table) from a blocked phone OR email account are refused by a
--     BEFORE INSERT / UPDATE trigger (the email is linked right after the insert, in the same transaction) with the
--     neutral P0010 'customer_blocked' → "We can't take this order online. Please contact the shop on WhatsApp."
--     Orders the shop enters (+ New order, counter, staff table rounds) are allowed.
--   * customer_lookup (+ New order) returns 'blocked' + the person; customers_find rows carry 'blocked';
--     customer_status(person) = the block + times refused at this shop (the "block?" hint).

alter table public.shop_customers
  add column blocked_at     timestamptz,
  add column blocked_reason text check (char_length(blocked_reason) between 3 and 200),
  add column blocked_by     text check (char_length(blocked_by) <= 100),
  add constraint shop_customers_block_ok check ((blocked_at is null) = (blocked_reason is null));

-- =====================================================================
-- 1. Helpers
-- =====================================================================
-- The person (group head) of a phone record / email account.
create or replace function private.person_of(p_customer uuid, p_account uuid)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select coalesce(p.linked_to, p.id) from public.shop_customer_keys k join public.shop_customers p on p.id = k.person_id
   where (p_account is not null and k.account_id = p_account) or (p_customer is not null and k.customer_id = p_customer)
   order by (k.account_id is not null) desc limit 1
$$;

-- The block of a group (any record of it), newest first.
create or replace function private.group_block(p_gid uuid)
returns table (at timestamptz, reason text, by text)
language sql stable security definer set search_path = ''
as $$
  select q.blocked_at, q.blocked_reason, q.blocked_by from public.shop_customers q
   where (q.id = p_gid or q.linked_to = p_gid) and q.blocked_at is not null
   order by q.blocked_at desc limit 1
$$;

-- The block that applies to an order's phone record or email account (either one blocked = blocked).
create or replace function private.customer_block_of(p_shop uuid, p_customer uuid, p_account uuid)
returns table (at timestamptz, reason text, by text)
language sql stable security definer set search_path = ''
as $$
  select b.at, b.reason, b.by
    from public.shop_customer_keys k
    join public.shop_customers p on p.id = k.person_id
    cross join lateral private.group_block(coalesce(p.linked_to, p.id)) b
   where k.shop_id = p_shop
     and ((p_customer is not null and k.customer_id = p_customer) or (p_account is not null and k.account_id = p_account))
   order by b.at desc limit 1
$$;
revoke all on function private.person_of(uuid, uuid), private.group_block(uuid), private.customer_block_of(uuid, uuid, uuid)
  from public, anon, authenticated;

-- =====================================================================
-- 2. Online orders from a blocked customer are refused
-- =====================================================================
create or replace function private.refuse_blocked_customer()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.source not in ('website', 'table') then return new; end if;
  -- Staff adding to a table bill (table_add_items) = the shop's own order.
  if new.source = 'table' and coalesce(current_setting('app.staff_round', true), '') <> '' then return new; end if;
  if tg_op = 'UPDATE' then
    -- Only while the order is being placed (its email is linked in the same transaction); never older orders.
    if (new.customer_id is not distinct from old.customer_id and new.account_id is not distinct from old.account_id)
       or new.created_at < now() then
      return new;
    end if;
  end if;
  if exists (select 1 from private.customer_block_of(new.shop_id, new.customer_id, new.account_id)) then
    raise exception 'customer_blocked' using errcode = 'P0010';
  end if;
  return new;
end;
$$;
revoke all on function private.refuse_blocked_customer() from public, anon, authenticated;

create trigger orders_zb_blocked_customer
  before insert or update of customer_id, account_id on public.orders
  for each row execute function private.refuse_blocked_customer();

-- =====================================================================
-- 3. Block / unblock
-- =====================================================================
create or replace function public.customer_block(p_person uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  p        public.shop_customers;
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
begin
  select * into p from public.shop_customers where id = p_person;
  if not found or not private.is_shop_member(p.shop_id) then raise exception 'Customer not found' using errcode = '42501'; end if;
  if not private.can(p.shop_id, 'customer_block') then raise exception 'right_missing: customer_block' using errcode = '42501'; end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 200 then
    raise exception 'block_reason' using errcode = 'P0010';
  end if;
  select * into p from public.shop_customers where id = coalesce(p.linked_to, p.id) for update;
  if exists (select 1 from private.group_block(p.id)) then raise exception 'already_blocked' using errcode = 'P0010'; end if;
  update public.shop_customers set blocked_at = now(), blocked_reason = v_reason, blocked_by = private.member_name() where id = p.id;
  perform private.customer_log(p.shop_id, p.id, 'Blocked: ' || v_reason);
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.customer_unblock(p_person uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  p public.shop_customers;
begin
  select * into p from public.shop_customers where id = p_person;
  if not found or not private.is_shop_member(p.shop_id) then raise exception 'Customer not found' using errcode = '42501'; end if;
  if not private.can(p.shop_id, 'customer_block') then raise exception 'right_missing: customer_block' using errcode = '42501'; end if;
  select * into p from public.shop_customers where id = coalesce(p.linked_to, p.id) for update;
  if not exists (select 1 from private.group_block(p.id)) then return jsonb_build_object('ok', true); end if;
  update public.shop_customers set blocked_at = null, blocked_reason = null, blocked_by = null
   where (id = p.id or linked_to = p.id) and blocked_at is not null;
  perform private.customer_log(p.shop_id, p.id, 'Unblocked');
  return jsonb_build_object('ok', true);
end;
$$;

-- The block + how many times the customer refused an order at THIS shop (the "block?" hint).
create or replace function public.customer_status(p_person uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  p     public.shop_customers;
  v_gid uuid;
begin
  select * into p from public.shop_customers where id = p_person;
  if not found or not private.can(p.shop_id, 'customers_view') then raise exception 'Customer not found' using errcode = '42501'; end if;
  v_gid := coalesce(p.linked_to, p.id);
  return jsonb_build_object(
    'blocked', (select jsonb_build_object('reason', b.reason, 'at', b.at, 'by', b.by) from private.group_block(v_gid) b),
    'refused_here', (select count(*)::int from private.customer_orders(p.shop_id) o where o.gid = v_gid and o.status = 'refused'));
end;
$$;

-- =====================================================================
-- 4. The list shows who is blocked
-- =====================================================================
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
  -- The page never needs the private note in the list; it does show who is blocked.
  return jsonb_set(v, '{rows}', coalesce((
    select jsonb_agg((r - 'note' - 'phones') || jsonb_build_object('blocked', exists (select 1 from private.group_block((r ->> 'id')::uuid))) order by n)
      from jsonb_array_elements(v -> 'rows') with ordinality as x(r, n)), '[]'::jsonb));
end;
$$;

-- =====================================================================
-- 5. + New order: the phone lookup says when the customer is blocked
-- =====================================================================
create or replace function public.customer_lookup(p_shop uuid, p_phone text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_phone text;
  v_cust  public.customers%rowtype;
begin
  if not private.can(p_shop, 'create_order') then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  begin
    v_phone := private.normalize_lb_phone(p_phone);
  exception when others then
    return jsonb_build_object('known', false, 'phone_ok', false);
  end;
  select * into v_cust from public.customers c where c.shop_id = p_shop and c.phone = v_phone;
  if not found then
    return jsonb_build_object('known', false, 'phone_ok', true, 'phone', v_phone, 'refused', private.refused_elsewhere(p_shop, v_phone));
  end if;
  return jsonb_build_object(
    'known', exists (select 1 from public.orders o where o.customer_id = v_cust.id and o.table_bill_id is null),
    'phone_ok', true,
    'phone', v_phone,
    'name', v_cust.name,
    'email', (select o.customer_email from public.orders o
              where o.customer_id = v_cust.id and o.customer_email is not null order by o.created_at desc limit 1),
    'orders', (select count(*) from public.orders o where o.customer_id = v_cust.id and o.table_bill_id is null
                 and o.status not in ('cancelled', 'refused') and o.stage is distinct from 'returned'),
    'refused', private.refused_elsewhere(p_shop, v_phone),
    -- Step 14.3: a blocked customer (the shop can still enter the order; the screen shows it in red).
    'blocked', (select jsonb_build_object('reason', b.reason, 'at', b.at, 'by', b.by) from private.customer_block_of(p_shop, v_cust.id, null) b),
    'person', private.person_of(v_cust.id, null),
    'addresses', coalesce((
      select jsonb_agg(b.x order by b.at desc) from (select a.* from (
        select distinct on (lower(coalesce(o.area_name, '')), lower(coalesce(o.governorate, '')), lower(coalesce(o.district, '')),
                            lower(coalesce(o.city, '')), lower(coalesce(o.street, '')), lower(coalesce(o.building, '')),
                            lower(coalesce(o.floor, '')), lower(coalesce(o.apartment, '')))
               o.created_at as at,
               jsonb_build_object('area_id', o.area_id, 'area_name', o.area_name, 'governorate', o.governorate,
                 'district', o.district, 'city', o.city, 'neighbourhood', o.neighbourhood, 'street', o.street,
                 'details', o.details, 'building', o.building, 'floor', o.floor, 'apartment', o.apartment,
                 'landmark', o.landmark, 'lat', o.lat, 'lng', o.lng, 'at', o.created_at) as x
        from public.orders o
        where o.customer_id = v_cust.id and o.method = 'delivery' and o.table_bill_id is null
          and (nullif(btrim(coalesce(o.street, '')), '') is not null or nullif(btrim(coalesce(o.city, '')), '') is not null or o.area_id is not null)
        order by lower(coalesce(o.area_name, '')), lower(coalesce(o.governorate, '')), lower(coalesce(o.district, '')),
                 lower(coalesce(o.city, '')), lower(coalesce(o.street, '')), lower(coalesce(o.building, '')),
                 lower(coalesce(o.floor, '')), lower(coalesce(o.apartment, '')), o.created_at desc
      ) a order by a.at desc limit 5) b), '[]'::jsonb));
end;
$$;

revoke all on function public.customer_block(uuid, text), public.customer_unblock(uuid), public.customer_status(uuid) from public, anon;
grant execute on function public.customer_block(uuid, text), public.customer_unblock(uuid), public.customer_status(uuid) to authenticated;
