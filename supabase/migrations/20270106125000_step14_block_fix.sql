-- Step 14.3 fix: a block covers EVERY phone and email shown on the customer's page.
--
-- Before: blocking an email customer only blocked the email account; the phone on their orders is its own phone
-- record (a separate customer until someone links them), so ordering with that phone and no email went through.
-- Now customer_block also remembers the group's phones (its phone records + the phones on its orders) and emails
-- (its account + the emails on its orders) in blocked_phones / blocked_emails, and private.group_block() treats any
-- customer whose phone record or email account is in such a list as blocked too (same reason). So: the checkout
-- refuses that phone, the list / + New order / customer page show it as blocked, and Unblock (from either page)
-- lifts it everywhere.

-- Stop with a clear error after 10 s instead of waiting forever when another session is still using the table
-- (e.g. an earlier try of this script that the SQL Editor gave up on). Safe to run again.
set lock_timeout = '10s';

alter table public.shop_customers
  add column if not exists blocked_phones text[],
  add column if not exists blocked_emails text[];
create index if not exists shop_customers_blocked_idx on public.shop_customers (shop_id) where blocked_at is not null;

-- The phones / emails of a group (records + its orders), as stored (+961… / lower case).
create or replace function private.group_contacts(p_gid uuid)
returns table (phones text[], emails text[])
language sql stable security definer set search_path = ''
as $$
  with g as (select q.shop_id from public.shop_customers q where q.id = p_gid),
  recs as (
    select c.phone, lower(a.email) as email
      from public.shop_customer_keys k
      join public.shop_customers q on q.id = k.person_id
      left join public.customers c on c.id = k.customer_id
      left join public.customer_accounts a on a.id = k.account_id
     where coalesce(q.linked_to, q.id) = p_gid
  ),
  ords as (
    select co.phone, lower(o.customer_email) as email
      from private.customer_orders((select shop_id from g)) co
      left join public.orders o on o.id = co.order_id
     where co.gid = p_gid
  )
  select array(select distinct x.phone from (select phone from recs union all select phone from ords) x where x.phone is not null order by 1),
         array(select distinct x.email from (select email from recs union all select email from ords) x where x.email is not null order by 1)
$$;

-- The block of a group: its own records, or a blocked customer whose phones / emails include one of its records.
create or replace function private.group_block(p_gid uuid)
returns table (at timestamptz, reason text, by text)
language sql stable security definer set search_path = ''
as $$
  with recs as (
    select c.phone, lower(a.email) as email
      from public.shop_customer_keys k
      join public.shop_customers q on q.id = k.person_id
      left join public.customers c on c.id = k.customer_id
      left join public.customer_accounts a on a.id = k.account_id
     where coalesce(q.linked_to, q.id) = p_gid
  )
  select h.blocked_at, h.blocked_reason, h.blocked_by
    from public.shop_customers h
   where h.blocked_at is not null
     and h.shop_id = (select q.shop_id from public.shop_customers q where q.id = p_gid)
     and (h.id = p_gid or h.linked_to = p_gid
          or h.blocked_phones && array(select phone from recs where phone is not null)
          or h.blocked_emails && array(select email from recs where email is not null))
   order by h.blocked_at desc
   limit 1
$$;

-- Every blocked record that blocks this group (for Unblock).
create or replace function private.group_blockers(p_gid uuid)
returns setof uuid
language sql stable security definer set search_path = ''
as $$
  with recs as (
    select c.phone, lower(a.email) as email
      from public.shop_customer_keys k
      join public.shop_customers q on q.id = k.person_id
      left join public.customers c on c.id = k.customer_id
      left join public.customer_accounts a on a.id = k.account_id
     where coalesce(q.linked_to, q.id) = p_gid
  )
  select h.id
    from public.shop_customers h
   where h.blocked_at is not null
     and h.shop_id = (select q.shop_id from public.shop_customers q where q.id = p_gid)
     and (h.id = p_gid or h.linked_to = p_gid
          or h.blocked_phones && array(select phone from recs where phone is not null)
          or h.blocked_emails && array(select email from recs where email is not null))
$$;
revoke all on function private.group_contacts(uuid), private.group_block(uuid), private.group_blockers(uuid) from public, anon, authenticated;

create or replace function public.customer_block(p_person uuid, p_reason text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  p        public.shop_customers;
  v_reason text := btrim(regexp_replace(coalesce(p_reason, ''), '\s+', ' ', 'g'));
  v_ph     text[];
  v_em     text[];
begin
  select * into p from public.shop_customers where id = p_person;
  if not found or not private.is_shop_member(p.shop_id) then raise exception 'Customer not found' using errcode = '42501'; end if;
  if not private.can(p.shop_id, 'customer_block') then raise exception 'right_missing: customer_block' using errcode = '42501'; end if;
  if char_length(v_reason) < 3 or char_length(v_reason) > 200 then
    raise exception 'block_reason' using errcode = 'P0010';
  end if;
  select * into p from public.shop_customers where id = coalesce(p.linked_to, p.id) for update;
  if exists (select 1 from private.group_block(p.id)) then raise exception 'already_blocked' using errcode = 'P0010'; end if;
  select c.phones, c.emails into v_ph, v_em from private.group_contacts(p.id) c;
  update public.shop_customers
     set blocked_at = now(), blocked_reason = v_reason, blocked_by = private.member_name(),
         blocked_phones = nullif(v_ph, '{}'), blocked_emails = nullif(v_em, '{}')
   where id = p.id;
  perform private.customer_log(p.shop_id, p.id, 'Blocked: ' || v_reason);
  return jsonb_build_object('ok', true);
end;
$$;

create or replace function public.customer_unblock(p_person uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  p     public.shop_customers;
  v_ids uuid[];
begin
  select * into p from public.shop_customers where id = p_person;
  if not found or not private.is_shop_member(p.shop_id) then raise exception 'Customer not found' using errcode = '42501'; end if;
  if not private.can(p.shop_id, 'customer_block') then raise exception 'right_missing: customer_block' using errcode = '42501'; end if;
  select * into p from public.shop_customers where id = coalesce(p.linked_to, p.id) for update;
  v_ids := array(select private.group_blockers(p.id));
  if cardinality(v_ids) = 0 then return jsonb_build_object('ok', true); end if;
  update public.shop_customers
     set blocked_at = null, blocked_reason = null, blocked_by = null, blocked_phones = null, blocked_emails = null
   where id = any (v_ids);
  perform private.customer_log(p.shop_id, p.id, 'Unblocked');
  -- the other customer whose block covered this one gets the line too
  perform private.customer_log(p.shop_id, x, 'Unblocked') from unnest(v_ids) x where x <> p.id;
  return jsonb_build_object('ok', true);
end;
$$;

-- Customers blocked before this fix: remember their phones / emails now.
update public.shop_customers h
   set blocked_phones = nullif((select c.phones from private.group_contacts(h.id) c), '{}'),
       blocked_emails = nullif((select c.emails from private.group_contacts(h.id) c), '{}')
 where h.blocked_at is not null and h.linked_to is null;

reset lock_timeout;
