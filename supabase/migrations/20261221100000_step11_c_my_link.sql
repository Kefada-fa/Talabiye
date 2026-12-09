-- =====================================================================
-- Step 11 Part C fix: a SEPARATE My orders link per customer
-- =====================================================================
-- Before: <shop>/my/<tracking token> opened My orders, so anyone holding ONE
-- forwarded tracking link (gift recipient, family, courier) got the whole
-- order history + saved addresses for 90 days.
-- Now:
--   * customer_my_links: one random 48-hex token per customer (made by a
--     trigger for every customer, backfilled here). Members of the shop READ
--     it (they send it in the confirmation: {my_link}); nobody writes it
--     directly.
--   * my_open(token, device, ip) only accepts that token — a tracking token
--     is refused.
--   * Every phone remembered so far (opened with a tracking link) is
--     forgotten: customer_devices is emptied.
-- =====================================================================

create table public.customer_my_links (
  customer_id uuid primary key,
  shop_id     uuid not null references public.shops (id) on delete cascade,
  token       text not null unique default encode(extensions.gen_random_bytes(24), 'hex') check (token ~ '^[0-9a-f]{48}$'),
  created_at  timestamptz not null default now(),
  foreign key (customer_id, shop_id) references public.customers (id, shop_id) on delete cascade
);
alter table public.customer_my_links enable row level security;
create policy "Members read their shop's My orders links"
  on public.customer_my_links for select to authenticated using (private.is_shop_member(shop_id));
revoke all on public.customer_my_links from public, anon, authenticated;
grant select on public.customer_my_links to authenticated;

-- Every customer gets one (place_order creates customers).
create function private.make_my_link()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.customer_my_links (customer_id, shop_id) values (new.id, new.shop_id)
  on conflict (customer_id) do nothing;
  return null;
end;
$$;
revoke all on function private.make_my_link() from public, anon, authenticated;
create trigger customers_make_my_link
  after insert on public.customers
  for each row execute function private.make_my_link();

insert into public.customer_my_links (customer_id, shop_id)
select c.id, c.shop_id from public.customers c
on conflict (customer_id) do nothing;

-- Open My orders: ONLY the customer's own My orders link (never a tracking link).
create or replace function public.my_open(p_token text, p_device text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  l     public.customer_my_links%rowtype;
  v_key text := private.device_key(p_device);
begin
  perform private.hit('my_open', p_ip);
  if coalesce(p_token, '') !~ '^[0-9a-f]{48}$' or v_key is null then
    return null;
  end if;
  select * into l from public.customer_my_links where token = p_token;
  if not found or not exists (select 1 from public.shops where id = l.shop_id and is_active) then
    return null;
  end if;
  insert into public.customer_devices (shop_id, customer_id, device_hash)
  values (l.shop_id, l.customer_id, v_key)
  on conflict (shop_id, device_hash) do update
     set customer_id = excluded.customer_id, last_seen_at = now(), expires_at = now() + interval '90 days';
  return jsonb_build_object('shop_id', l.shop_id);
end;
$$;

-- Phones remembered through a tracking link lose that access now.
delete from public.customer_devices;
