-- =====================================================================
-- Customer accounts: email + 6-digit code sign-in (one account per EMAIL
-- per shop). Kept apart from the owners' login system (auth.users):
-- own tables, RLS on, no grants to anon / authenticated, SERVER-ONLY
-- functions (service_role; the app reads the IP and the cookie).
--
-- * public.customer_accounts: shop + email (lower case). Made by the first
--   order that has an email (checkout field, optional) or when staff add an
--   email to a table bill. Orders keep customer_email + account_id.
-- * private.account_codes: the code is stored HASHED (sha256 of a random salt
--   + the code); 10 minutes; 5 tries; a new code cancels the older ones.
--   A code is only made when the email has an account in this shop — the
--   app says the same thing either way ("If this email has orders, a code is
--   on its way") and sends the email in the background.
-- * private.account_sessions: only sha256(random 32-byte token); the token
--   lives in the httpOnly sf_acct cookie on the shop's address, 90 days.
--   "Sign out" deletes the row.
-- * Limits (private.public_hits): send a code 30 / hour per IP, 3 / 15 min and
--   10 / day per email (all shops together); check a code 60 / hour per IP.
-- * Saved addresses belong to the ACCOUNT from now on (addresses saved per
--   phone before stay in the table, unused: a typed phone proves nothing, so
--   they are never moved into an email account).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Email rule (= lib/account/email.ts)
-- ---------------------------------------------------------------------
create function private.email_ok(p text)
returns boolean
language sql immutable set search_path = ''
as $$
  select p is not null and char_length(p) <= 254 and p = lower(p)
     and p ~ '^[a-z0-9._%+''-]{1,64}@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
     and p !~ '\.\.'
$$;

-- "  Rami@Gmail.com " → "rami@gmail.com"; null when it isn't an email.
create function private.email_clean(p text)
returns text
language sql immutable set search_path = ''
as $$ select case when private.email_ok(lower(btrim(coalesce(p, '')))) then lower(btrim(p)) end $$;

-- ---------------------------------------------------------------------
-- 2. Accounts
-- ---------------------------------------------------------------------
create table public.customer_accounts (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  shop_id     uuid not null references public.shops (id) on delete cascade,
  email       text not null check (private.email_ok(email)),
  unique (shop_id, email),
  unique (id, shop_id)
);
alter table public.customer_accounts enable row level security;
revoke all on public.customer_accounts from public, anon, authenticated;
grant select on public.customer_accounts to service_role;

-- The account of an email in a shop (made when missing).
create function private.account_for(p_shop uuid, p_email text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text := private.email_clean(p_email);
  v_id    uuid;
begin
  if v_email is null then return null; end if;
  insert into public.customer_accounts (shop_id, email) values (p_shop, v_email)
  on conflict (shop_id, email) do nothing;
  select id into v_id from public.customer_accounts where shop_id = p_shop and email = v_email;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------
-- 3. Orders: the customer's email + account
-- ---------------------------------------------------------------------
alter table public.orders
  add column customer_email text check (customer_email is null or private.email_ok(customer_email)),
  add column account_id     uuid,
  add constraint orders_account_fk foreign key (account_id, shop_id) references public.customer_accounts (id, shop_id);
create index orders_account_idx on public.orders (account_id, created_at desc) where account_id is not null;

-- Puts an email on an order (its account is made when missing). Null / blank = no email.
create function private.set_order_email(p_order uuid, p_email text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  o     public.orders%rowtype;
  v_acc uuid;
begin
  select * into o from public.orders where id = p_order for update;
  if not found then return null; end if;
  if nullif(btrim(coalesce(p_email, '')), '') is null then
    update public.orders set customer_email = null, account_id = null where id = o.id;
    return null;
  end if;
  if private.email_clean(p_email) is null then
    raise exception 'email_bad' using errcode = 'P0010';
  end if;
  v_acc := private.account_for(o.shop_id, p_email);
  update public.orders set customer_email = private.email_clean(p_email), account_id = v_acc where id = o.id;
  return v_acc;
end;
$$;

-- ---------------------------------------------------------------------
-- 4. Sign-in codes + sessions (private schema: never reachable from the API)
-- ---------------------------------------------------------------------
create table private.account_codes (
  id          uuid primary key default gen_random_uuid(),
  created_at  timestamptz not null default now(),
  shop_id     uuid not null references public.shops (id) on delete cascade,
  email       text not null,
  salt        text not null,
  code_hash   text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  tries       integer not null default 0 check (tries between 0 and 5),
  expires_at  timestamptz not null default now() + interval '10 minutes',
  used_at     timestamptz
);
create index account_codes_email_idx on private.account_codes (shop_id, email, created_at desc);
alter table private.account_codes enable row level security;
revoke all on private.account_codes from public, anon, authenticated;

create table private.account_sessions (
  id            uuid primary key default gen_random_uuid(),
  created_at    timestamptz not null default now(),
  shop_id       uuid not null references public.shops (id) on delete cascade,
  account_id    uuid not null references public.customer_accounts (id) on delete cascade,
  token_hash    text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  last_seen_at  timestamptz not null default now(),
  expires_at    timestamptz not null default now() + interval '90 days'
);
create index account_sessions_account_idx on private.account_sessions (account_id);
alter table private.account_sessions enable row level security;
revoke all on private.account_sessions from public, anon, authenticated;

create function private.session_hash(p_token text)
returns text
language sql immutable set search_path = ''
as $$ select case when p_token ~ '^[0-9a-f]{64}$' then private.upload_hash('acct:' || p_token) end $$;

-- The signed-in account on this device (null = signed out / expired / another shop).
create function private.account_of(p_shop uuid, p_token text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if p_shop is null or private.session_hash(p_token) is null then return null; end if;
  update private.account_sessions
     set last_seen_at = now()
   where token_hash = private.session_hash(p_token) and shop_id = p_shop and expires_at > now()
  returning account_id into v_id;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------
-- 5. Rate limits: new kinds + limits keyed by something else than the IP
-- ---------------------------------------------------------------------
alter table private.public_hits drop constraint if exists public_hits_kind_check;
alter table private.public_hits add constraint public_hits_kind_check
  check (kind in ('track', 'my', 'my_open', 'review', 'review_send',
                  'acct_send_ip', 'acct_send_mail', 'acct_send_day', 'acct_check_ip'));

-- Counts one try for a key (already hashed); raises 'rate_limited' over the limit.
create function private.hit_key(p_kind text, p_key text)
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
    ('acct_check_ip', 60, interval '1 hour')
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

create or replace function private.hit(p_kind text, p_ip text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.hit_key(p_kind, private.upload_hash('ip:' || coalesce(nullif(btrim(p_ip), ''), 'unknown')));
end;
$$;

-- ---------------------------------------------------------------------
-- 6. Sign in (SERVER ONLY)
-- ---------------------------------------------------------------------
-- Step 1: "Send me a code". Always the same answer shape for the app; a code only when the email has
-- an account in this shop ({send: true, code, email}). The app shows the same text either way.
create function public.account_code_send(p_shop_id uuid, p_email text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text := private.email_clean(p_email);
  v_code  text;
  v_salt  text;
begin
  if v_email is null then
    raise exception 'email_bad' using errcode = 'P0010';
  end if;
  perform private.hit('acct_send_ip', p_ip);
  -- Per email, every shop together (nobody can flood a mailbox through many shops).
  perform private.hit_key('acct_send_mail', private.upload_hash('mail:' || v_email));
  perform private.hit_key('acct_send_day', private.upload_hash('mail:' || v_email));
  if random() < 0.05 then
    delete from private.account_codes where created_at < now() - interval '1 day';
    delete from private.account_sessions where expires_at < now();
  end if;
  if not exists (select 1 from public.customer_accounts a join public.shops s on s.id = a.shop_id
                 where a.shop_id = p_shop_id and a.email = v_email and s.is_active) then
    return jsonb_build_object('send', false);
  end if;
  -- A new code cancels the older ones.
  update private.account_codes set used_at = now()
   where shop_id = p_shop_id and email = v_email and used_at is null;
  v_code := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
  v_salt := encode(extensions.gen_random_bytes(16), 'hex');
  insert into private.account_codes (shop_id, email, salt, code_hash)
  values (p_shop_id, v_email, v_salt, private.upload_hash(v_salt || ':' || v_code));
  return jsonb_build_object('send', true, 'code', v_code, 'email', v_email);
end;
$$;

-- Step 2: the code. {ok: true, token} (a new 90-day session) or {ok: false, error: wrong | expired | tries}.
create function public.account_code_check(p_shop_id uuid, p_email text, p_code text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text := private.email_clean(p_email);
  c       private.account_codes%rowtype;
  v_acc   uuid;
  v_token text;
begin
  perform private.hit('acct_check_ip', p_ip);
  if v_email is null then
    return jsonb_build_object('ok', false, 'error', 'expired');
  end if;
  select * into c from private.account_codes
   where shop_id = p_shop_id and email = v_email and used_at is null
   order by created_at desc limit 1
   for update;
  if not found or c.expires_at <= now() then
    return jsonb_build_object('ok', false, 'error', 'expired');
  end if;
  if c.tries >= 5 then
    return jsonb_build_object('ok', false, 'error', 'tries');
  end if;
  update private.account_codes set tries = tries + 1 where id = c.id;
  if coalesce(p_code, '') !~ '^[0-9]{6}$' or private.upload_hash(c.salt || ':' || p_code) <> c.code_hash then
    return jsonb_build_object('ok', false, 'error', case when c.tries + 1 >= 5 then 'tries' else 'wrong' end);
  end if;
  update private.account_codes set used_at = now() where id = c.id;
  select id into v_acc from public.customer_accounts where shop_id = p_shop_id and email = v_email;
  if v_acc is null then
    return jsonb_build_object('ok', false, 'error', 'expired');
  end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into private.account_sessions (shop_id, account_id, token_hash)
  values (p_shop_id, v_acc, private.session_hash(v_token));
  return jsonb_build_object('ok', true, 'token', v_token, 'email', v_email);
end;
$$;

-- "Sign out" (this device only).
create function public.account_sign_out(p_shop_id uuid, p_token text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  delete from private.account_sessions where shop_id = p_shop_id and token_hash = private.session_hash(p_token);
end;
$$;

-- ---------------------------------------------------------------------
-- 7. Saved addresses belong to the account
-- ---------------------------------------------------------------------
alter table public.customer_addresses
  alter column customer_id drop not null,
  add column account_id uuid,
  add constraint customer_addresses_account_fk foreign key (account_id, shop_id)
    references public.customer_accounts (id, shop_id) on delete cascade;
create index customer_addresses_account_idx on public.customer_addresses (account_id, last_used_at desc) where account_id is not null;

-- A delivery order with an account keeps its address for that account (max 5). The account is set
-- right after the order is placed (place_order_pay) or by an owner's email correction.
create or replace function private.remember_address()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  if new.method <> 'delivery' or new.account_id is null or new.table_bill_id is not null then
    return null;
  end if;
  select a.id into v_id from public.customer_addresses a
   where a.account_id = new.account_id and a.shop_id = new.shop_id
     and private.address_key(a.city, a.area_name, a.street, a.building, a.floor, a.apartment)
       = private.address_key(new.city, new.area_name, new.street, new.building, new.floor, new.apartment)
   limit 1;
  if v_id is not null then
    update public.customer_addresses
       set last_used_at = now(), details = coalesce(new.details, details), landmark = coalesce(new.landmark, landmark),
           lat = coalesce(new.lat, lat), lng = coalesce(new.lng, lng)
     where id = v_id;
  else
    insert into public.customer_addresses
      (shop_id, account_id, governorate, district, city, neighbourhood, area_id, area_name, street, building, floor,
       apartment, details, landmark, lat, lng)
    values (new.shop_id, new.account_id, new.governorate, new.district, new.city, new.neighbourhood, new.area_id,
            new.area_name, new.street, new.building, new.floor, new.apartment, new.details, new.landmark, new.lat, new.lng);
    delete from public.customer_addresses
     where id in (select id from public.customer_addresses
                   where account_id = new.account_id and shop_id = new.shop_id
                   order by last_used_at desc offset 5);
  end if;
  return null;
exception when others then
  -- Never block an order because of its address copy.
  return null;
end;
$$;
drop trigger if exists orders_remember_address on public.orders;
create trigger orders_remember_address
  after insert or update of account_id on public.orders
  for each row
  execute function private.remember_address();

-- Edit / remove a saved address (SERVER ONLY; the signed-in account's own).
create function public.account_save_address(p_shop_id uuid, p_token text, p_address_id uuid, p_data jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_acc  uuid := private.account_of(p_shop_id, p_token);
  v_text text;
  k      text;
begin
  if v_acc is null then
    raise exception 'signed_out: Please sign in again' using errcode = 'P0001';
  end if;
  if jsonb_typeof(p_data) is distinct from 'object' then
    raise exception 'Bad address' using errcode = '22023';
  end if;
  foreach k in array array['label', 'city', 'street', 'building', 'floor', 'apartment', 'details', 'landmark'] loop
    v_text := p_data ->> k;
    if v_text is not null and private.has_html_tag(v_text) then
      raise exception 'Bad address' using errcode = '22023';
    end if;
  end loop;
  update public.customer_addresses
     set label     = nullif(btrim(p_data ->> 'label'), ''),
         city      = coalesce(nullif(btrim(p_data ->> 'city'), ''), city),
         street    = nullif(btrim(p_data ->> 'street'), ''),
         building  = nullif(btrim(p_data ->> 'building'), ''),
         floor     = nullif(btrim(p_data ->> 'floor'), ''),
         apartment = nullif(btrim(p_data ->> 'apartment'), ''),
         details   = nullif(btrim(p_data ->> 'details'), ''),
         landmark  = nullif(btrim(p_data ->> 'landmark'), '')
   where id = p_address_id and account_id = v_acc and shop_id = p_shop_id;
  if not found then
    raise exception 'Address not found' using errcode = 'P0001';
  end if;
  return jsonb_build_object('id', p_address_id);
end;
$$;

create function public.account_delete_address(p_shop_id uuid, p_token text, p_address_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_acc uuid := private.account_of(p_shop_id, p_token);
begin
  if v_acc is null then
    raise exception 'signed_out: Please sign in again' using errcode = 'P0001';
  end if;
  delete from public.customer_addresses where id = p_address_id and account_id = v_acc and shop_id = p_shop_id;
end;
$$;

-- ---------------------------------------------------------------------
-- 8. Reserved shop address: account
-- ---------------------------------------------------------------------
alter table public.shops
  add constraint shops_slug_not_reserved_account check (slug not in ('account')) not valid;

-- ---------------------------------------------------------------------
-- 9. Grants: everything here is SERVER ONLY
-- ---------------------------------------------------------------------
revoke all on function private.email_ok(text) from public, anon;
-- Used by CHECK constraints on orders (owners still edit an order's notes directly).
grant execute on function private.email_ok(text) to authenticated, service_role;
revoke all on function private.email_clean(text), private.account_for(uuid, text),
  private.set_order_email(uuid, text), private.session_hash(text), private.account_of(uuid, text),
  private.hit_key(text, text)
  from public, anon, authenticated;
revoke all on function public.account_code_send(uuid, text, text), public.account_code_check(uuid, text, text, text),
  public.account_sign_out(uuid, text), public.account_save_address(uuid, text, uuid, jsonb),
  public.account_delete_address(uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.account_code_send(uuid, text, text), public.account_code_check(uuid, text, text, text),
  public.account_sign_out(uuid, text), public.account_save_address(uuid, text, uuid, jsonb),
  public.account_delete_address(uuid, text, uuid)
  to service_role;
