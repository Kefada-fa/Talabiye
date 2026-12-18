-- Step 14.4: "Tell me when it's back" (back in stock).
--
--   * shops.back_in_stock_on (owners, default OFF; Settings → Taking orders; never for Restaurant mode, which has
--     "Sold out today"). While it is OFF the shop page hides the button, new requests are refused and the lists hide
--     the requests — they are KEPT, and show again when it is turned back on.
--   * stock_waits: one request = an item (+ an option, or any option) + a Lebanese mobile (+961…) and, when the customer
--     is signed in to My account on that device, their email account. 60 days, then it lapses. No direct access.
--   * stock_wait_add(shop, product, variant, phone, account_token, lang, ip)  SERVER ONLY (admin client): the item (or
--     the option) must be sold out; limits 60 / hour per connection (IP — Lebanese mobile networks share IPs), 10 / day
--     per phone, ONE open request per item + option per phone (asking again = "already on the list").
--   * stock_waits_list(shop)  (right back_in_stock_view): every open request grouped by item + option, "back" = in stock
--     again now; phone / email masked without customers_contact_view.
--   * stock_wait_notified(shop, ids)  (right back_in_stock_view): "Notified" ticks (WhatsApp done by hand).
--   * stock_wait_email(shop, product, variant)  (right back_in_stock_view): queues ONE email per waiting customer that
--     has an email account (outbox event 'stock.back') and ticks them notified. Only when the item is back.
--   * customer_waits(person) (customers_view): "Waiting for: …" on the customer page.

-- =====================================================================
-- 1. Setting
-- =====================================================================
alter table public.shops add column if not exists back_in_stock_on boolean not null default false;
grant update (back_in_stock_on) on public.shops to authenticated;

-- =====================================================================
-- 2. Requests
-- =====================================================================
create table public.stock_waits (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '60 days',
  shop_id       uuid not null references public.shops (id) on delete cascade,
  product_id    uuid not null,
  variant_id    uuid,                     -- null = any option of the item (or an item without options)
  phone         text not null check (phone ~ '^\+961[0-9]{7,8}$'),
  account_id    uuid,
  language      text not null default 'en' check (language in ('en', 'ar', 'fr')),
  notified_at   timestamptz,
  notified_by   text check (char_length(notified_by) <= 100),
  notified_how  text check (notified_how in ('whatsapp', 'email')),
  foreign key (product_id, shop_id) references public.products (id, shop_id) on delete cascade,
  foreign key (variant_id, shop_id) references public.product_variants (id, shop_id) on delete cascade,
  foreign key (account_id, shop_id) references public.customer_accounts (id, shop_id) on delete set null (account_id)
);
create index stock_waits_shop_idx on public.stock_waits (shop_id, product_id) where notified_at is null;
create unique index stock_waits_one_open on public.stock_waits (product_id, coalesce(variant_id, '00000000-0000-0000-0000-000000000000'::uuid), phone)
  where notified_at is null;
alter table public.stock_waits enable row level security;
revoke all on public.stock_waits from public, anon, authenticated;

-- =====================================================================
-- 3. Limits (same helper as the other public pages)
-- =====================================================================
alter table private.public_hits drop constraint if exists public_hits_kind_check;
alter table private.public_hits add constraint public_hits_kind_check
  check (kind in ('track', 'my', 'my_open', 'review', 'review_send',
                  'acct_send_ip', 'acct_send_mail', 'acct_send_day', 'acct_check_ip', 'game', 'invoice', 'stock_ip', 'stock_phone'));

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
    -- Lebanese mobile networks put many people behind one IP: generous per IP, strict per email / phone.
    ('acct_send_ip', 30, interval '1 hour'),
    ('acct_send_mail', 3, interval '15 minutes'),
    ('acct_send_day', 10, interval '1 day'),
    ('acct_check_ip', 60, interval '1 hour'),
    ('game', 30, interval '10 minutes'),
    ('invoice', 60, interval '10 minutes'),
    ('stock_ip', 60, interval '1 hour'),
    ('stock_phone', 10, interval '1 day')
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

-- =====================================================================
-- 4. Helpers
-- =====================================================================
-- Is the item (any option) / this option in stock right now? (null stock = not counted = in stock)
create or replace function private.wait_in_stock(p_product uuid, p_variant uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select case
    when p_variant is not null then
      exists (select 1 from public.product_variants v where v.id = p_variant and (v.stock is null or v.stock > 0))
    when exists (select 1 from public.product_variants v where v.product_id = p_product) then
      exists (select 1 from public.product_variants v where v.product_id = p_product and (v.stock is null or v.stock > 0))
    else
      exists (select 1 from public.products p where p.id = p_product and (p.stock is null or p.stock > 0))
  end
$$;

-- "Color: Coral" (the option's own name, as on order lines).
create or replace function private.wait_option(p_product uuid, p_variant uuid)
returns text
language sql stable security definer set search_path = ''
as $$
  select coalesce(p.option_label || ': ', '') || v.label
    from public.product_variants v join public.products p on p.id = v.product_id
   where v.id = p_variant and v.product_id = p_product
$$;

-- Restaurant mode never uses it (Sold out today instead).
create or replace function private.back_in_stock_live(p_shop uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select s.back_in_stock_on and s.is_active
         and not coalesce((select r.restaurant_on from public.shop_restaurant_settings r where r.shop_id = s.id), false)
    from public.shops s where s.id = p_shop
$$;
revoke all on function private.wait_in_stock(uuid, uuid), private.wait_option(uuid, uuid), private.back_in_stock_live(uuid)
  from public, anon, authenticated;

-- =====================================================================
-- 5. The customer asks (server only)
-- =====================================================================
create or replace function public.stock_wait_add(
  p_shop uuid, p_product uuid, p_variant uuid, p_phone text, p_account_token text, p_lang text, p_ip text
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_phone text;
  v_acc   uuid;
  p       public.products;
begin
  if not coalesce(private.back_in_stock_live(p_shop), false) then
    raise exception 'stock_wait_off' using errcode = 'P0010';
  end if;
  select * into p from public.products where id = p_product and shop_id = p_shop;
  if not found or not p.is_active or p.kind is distinct from 'item' then
    raise exception 'stock_wait_item' using errcode = 'P0010';
  end if;
  if p_variant is not null and not exists (select 1 from public.product_variants v where v.id = p_variant and v.product_id = p_product) then
    raise exception 'stock_wait_item' using errcode = 'P0010';
  end if;
  begin
    v_phone := private.normalize_lb_phone(p_phone);
  exception when others then
    raise exception 'stock_wait_phone' using errcode = 'P0010';
  end;
  if v_phone is null then raise exception 'stock_wait_phone' using errcode = 'P0010'; end if;
  if private.wait_in_stock(p_product, p_variant) then
    raise exception 'stock_wait_in_stock' using errcode = 'P0010';
  end if;
  perform private.hit_key('stock_ip', private.upload_hash('ip:' || coalesce(nullif(btrim(p_ip), ''), 'unknown')));
  -- Already on the list = fine (nothing new, no limit used).
  if exists (select 1 from public.stock_waits w
              where w.product_id = p_product and w.variant_id is not distinct from p_variant and w.phone = v_phone
                and w.notified_at is null and w.expires_at > now()) then
    return jsonb_build_object('ok', true, 'already', true);
  end if;
  perform private.hit_key('stock_phone', private.upload_hash('stock:' || v_phone));
  v_acc := private.account_of(p_shop, p_account_token);
  -- A lapsed request for the same thing makes room for the new one.
  delete from public.stock_waits w
   where w.product_id = p_product and w.variant_id is not distinct from p_variant and w.phone = v_phone
     and w.notified_at is null and w.expires_at <= now();
  insert into public.stock_waits (shop_id, product_id, variant_id, phone, account_id, language)
  values (p_shop, p_product, p_variant, v_phone, v_acc, case when p_lang in ('en', 'ar', 'fr') then p_lang else 'en' end);
  return jsonb_build_object('ok', true, 'already', false);
end;
$$;
revoke all on function public.stock_wait_add(uuid, uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.stock_wait_add(uuid, uuid, uuid, text, text, text, text) to service_role;

-- =====================================================================
-- 6. The shop's list
-- =====================================================================
create or replace function public.stock_waits_list(p_shop uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_contact boolean;
begin
  if not private.can(p_shop, 'back_in_stock_view') then
    raise exception 'right_missing: back_in_stock_view' using errcode = '42501';
  end if;
  if not coalesce(private.back_in_stock_live(p_shop), false) then
    return jsonb_build_object('on', false, 'groups', '[]'::jsonb);
  end if;
  v_contact := private.can(p_shop, 'customers_contact_view');
  return jsonb_build_object('on', true, 'groups', (
    select coalesce(jsonb_agg(g.v order by g.back desc, g.n desc, g.first_at), '[]'::jsonb) from (
      select private.wait_in_stock(w.product_id, w.variant_id) as back, count(*) as n, min(w.created_at) as first_at,
             jsonb_build_object(
               'product_id', w.product_id, 'variant_id', w.variant_id, 'name', p.name,
               'option', private.wait_option(w.product_id, w.variant_id),
               'photo', (select ph.storage_path from public.product_photos ph where ph.product_id = w.product_id order by ph.position limit 1),
               'back', private.wait_in_stock(w.product_id, w.variant_id),
               'waiting', jsonb_agg(jsonb_build_object(
                  'id', w.id, 'at', w.created_at, 'lang', w.language,
                  'phone', case when v_contact then w.phone else private.mask_phone(w.phone) end,
                  'wa', case when v_contact then w.phone end,
                  'email', case when a.email is null then null when v_contact then a.email else private.mask_email(a.email) end,
                  'name', (select c.name from public.customers c where c.shop_id = w.shop_id and c.phone = w.phone),
                  'person', private.person_of((select c.id from public.customers c where c.shop_id = w.shop_id and c.phone = w.phone), w.account_id))
                 order by w.created_at)) as v
        from public.stock_waits w
        join public.products p on p.id = w.product_id
        left join public.customer_accounts a on a.id = w.account_id
       where w.shop_id = p_shop and w.notified_at is null and w.expires_at > now() and p.is_active
       group by w.product_id, w.variant_id, p.name
    ) g));
end;
$$;

-- How many customers wait for items that are back (Home / Live notice).
create or replace function public.stock_waits_back(p_shop uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select case when private.can(p_shop, 'back_in_stock_view') and coalesce(private.back_in_stock_live(p_shop), false) then
    (select count(*)::int from public.stock_waits w join public.products p on p.id = w.product_id
      where w.shop_id = p_shop and w.notified_at is null and w.expires_at > now() and p.is_active
        and private.wait_in_stock(w.product_id, w.variant_id))
  else 0 end
$$;

create or replace function public.stock_wait_notified(p_shop uuid, p_ids uuid[])
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if not private.can(p_shop, 'back_in_stock_view') then
    raise exception 'right_missing: back_in_stock_view' using errcode = '42501';
  end if;
  update public.stock_waits
     set notified_at = now(), notified_by = private.member_name(), notified_how = 'whatsapp'
   where shop_id = p_shop and id = any (p_ids[1:500]) and notified_at is null;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- =====================================================================
-- 7. "Email them" (outbox event stock.back)
-- =====================================================================
alter table public.notification_outbox alter column order_id drop not null;
alter table public.notification_outbox add column if not exists wait_id uuid references public.stock_waits (id) on delete cascade;
alter table public.notification_outbox drop constraint if exists notification_outbox_event_type_check;
alter table public.notification_outbox
  add constraint notification_outbox_event_type_check check (event_type in ('order.created', 'order.confirmed', 'stock.back'));
alter table public.notification_outbox drop constraint if exists notification_outbox_subject_check;
alter table public.notification_outbox
  add constraint notification_outbox_subject_check check (
    case when event_type = 'stock.back' then wait_id is not null and order_id is null else order_id is not null end);
create unique index if not exists notification_outbox_wait_once on public.notification_outbox (wait_id, event_type) where wait_id is not null;

create or replace function public.stock_wait_email(p_shop uuid, p_product uuid, p_variant uuid)
returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  n integer;
begin
  if not private.can(p_shop, 'back_in_stock_view') then
    raise exception 'right_missing: back_in_stock_view' using errcode = '42501';
  end if;
  if not coalesce(private.back_in_stock_live(p_shop), false) then raise exception 'stock_wait_off' using errcode = 'P0010'; end if;
  if not private.wait_in_stock(p_product, p_variant) then raise exception 'stock_wait_not_back' using errcode = 'P0010'; end if;
  with picked as (
    update public.stock_waits w
       set notified_at = now(), notified_by = private.member_name(), notified_how = 'email'
      from public.customer_accounts a
     where a.id = w.account_id and w.shop_id = p_shop and w.product_id = p_product
       and w.variant_id is not distinct from p_variant and w.notified_at is null and w.expires_at > now()
    returning w.id, w.shop_id, a.email
  )
  insert into public.notification_outbox (shop_id, order_id, wait_id, event_type, channel, recipient)
  select shop_id, null, id, 'stock.back', 'email', email from picked;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- The email's data (server only).
create or replace function public.stock_wait_mail(p_wait uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'shop_id', s.id, 'shop', s.name, 'slug', s.slug, 'active', s.is_active, 'lang', w.language,
    'product_id', p.id, 'name', p.name, 'translations', p.translations, 'option', private.wait_option(w.product_id, w.variant_id),
    'in_stock', private.wait_in_stock(w.product_id, w.variant_id) and p.is_active)
    from public.stock_waits w join public.shops s on s.id = w.shop_id join public.products p on p.id = w.product_id
   where w.id = p_wait
$$;
revoke all on function public.stock_wait_mail(uuid) from public, anon, authenticated;
grant execute on function public.stock_wait_mail(uuid) to service_role;

-- =====================================================================
-- 8. The customer page: "Waiting for: …"
-- =====================================================================
create or replace function public.customer_waits(p_person uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  p     public.shop_customers;
  v_gid uuid;
begin
  select * into p from public.shop_customers where id = p_person;
  if not found or not private.can(p.shop_id, 'customers_view') then raise exception 'Customer not found' using errcode = '42501'; end if;
  if not coalesce(private.back_in_stock_live(p.shop_id), false) then return '[]'::jsonb; end if;
  v_gid := coalesce(p.linked_to, p.id);
  return (
    select coalesce(jsonb_agg(jsonb_build_object('name', pr.name, 'option', private.wait_option(w.product_id, w.variant_id),
                                                 'at', w.created_at, 'back', private.wait_in_stock(w.product_id, w.variant_id))
                              order by w.created_at desc), '[]'::jsonb)
      from public.stock_waits w join public.products pr on pr.id = w.product_id
     where w.shop_id = p.shop_id and w.notified_at is null and w.expires_at > now()
       and (w.account_id in (select k.account_id from public.shop_customer_keys k join public.shop_customers q on q.id = k.person_id
                              where coalesce(q.linked_to, q.id) = v_gid and k.account_id is not null)
            or w.phone in (select x from unnest((select c.phones from private.group_contacts(v_gid) c)) x)));
end;
$$;

revoke all on function public.stock_waits_list(uuid), public.stock_waits_back(uuid), public.stock_wait_notified(uuid, uuid[]),
  public.stock_wait_email(uuid, uuid, uuid), public.customer_waits(uuid) from public, anon;
grant execute on function public.stock_waits_list(uuid), public.stock_waits_back(uuid), public.stock_wait_notified(uuid, uuid[]),
  public.stock_wait_email(uuid, uuid, uuid), public.customer_waits(uuid) to authenticated;
