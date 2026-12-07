-- =====================================================================
-- Whish screenshots: limits (small fix before Step 11 Part B)
-- =====================================================================
-- The customer's payment screenshot (public upload, server-only saving):
--   * max 2 files per order (both kept: whish_proofs; whish_proof_path = the latest)
--   * only while the order waits for the Whish payment (never once paid /
--     cancelled / refused)
--   * rate limits: per order 5 tries / 10 min, per IP 10 tries / hour
--     (IP stored only as a sha256 hash, kept 1 day)
--   * files: WebP or JPEG only (the browser turns jpg/png/webp/heic into WebP,
--     JPEG on browsers that can't make WebP), 300 KB
-- Flow (server action): whish_proof_start(order, ip) → upload → whish_proof_saved.

-- 1. Both screenshots are kept.
alter table public.orders
  add column whish_proofs text[] not null default '{}';
update public.orders set whish_proofs = array[whish_proof_path] where whish_proof_path is not null;
alter table public.orders
  add constraint orders_whish_proofs_max check (cardinality(whish_proofs) <= 2);

-- 2. Tries (rate limits). Private: no grants to anyone but the functions.
create table private.upload_tries (
  id       bigint generated always as identity primary key,
  kind     text not null check (kind in ('order', 'ip')),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  at       timestamptz not null default now()
);
create index upload_tries_key_idx on private.upload_tries (kind, key_hash, at);
alter table private.upload_tries enable row level security;
revoke all on private.upload_tries from public, anon, authenticated;

create function private.upload_hash(p_text text)
returns text
language sql immutable set search_path = ''
as $$ select encode(extensions.digest(convert_to(p_text, 'UTF8'), 'sha256'), 'hex') $$;

-- Can this order take a screenshot now? (no file count / state change yet)
create function private.whish_proof_problem(o public.orders)
returns text
language sql stable set search_path = ''
as $$
  select case
    when o.payment_method is distinct from 'whish'
      or o.whish_status not in ('waiting', 'proof')
      or o.status not in ('unconfirmed', 'pending') then 'proof_closed'
    when cardinality(o.whish_proofs) >= 2 then 'proof_too_many'
  end
$$;

-- 3. Before the upload (SERVER-ONLY): checks the order + counts the try.
create function public.whish_proof_start(p_order_id uuid, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o       public.orders%rowtype;
  v_ip    text := private.upload_hash('ip:' || coalesce(nullif(btrim(p_ip), ''), 'unknown'));
  v_order text := private.upload_hash('order:' || p_order_id::text);
  v_p     text;
begin
  select * into o from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'proof_closed: This order is not waiting for a Whish payment' using errcode = 'P0001';
  end if;
  v_p := private.whish_proof_problem(o);
  if v_p = 'proof_closed' then
    raise exception 'proof_closed: This order is not waiting for a Whish payment' using errcode = 'P0001';
  elsif v_p = 'proof_too_many' then
    raise exception 'proof_too_many: This order already has 2 screenshots' using errcode = 'P0001';
  end if;

  delete from private.upload_tries where at < now() - interval '1 day';
  if (select count(*) from private.upload_tries where kind = 'ip' and key_hash = v_ip and at > now() - interval '1 hour') >= 10 then
    raise exception 'proof_rate_ip: Too many uploads, try again later' using errcode = 'P0001';
  end if;
  if (select count(*) from private.upload_tries where kind = 'order' and key_hash = v_order and at > now() - interval '10 minutes') >= 5 then
    raise exception 'proof_rate_order: Too many uploads for this order, try again later' using errcode = 'P0001';
  end if;
  insert into private.upload_tries (kind, key_hash) values ('ip', v_ip), ('order', v_order);
  return jsonb_build_object('left', 2 - cardinality(o.whish_proofs));
end;
$$;

-- 4. After the upload (SERVER-ONLY): same checks again under the row lock.
create or replace function public.whish_proof_saved(p_order_id uuid, p_path text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o   public.orders%rowtype;
  v_p text;
begin
  select * into o from public.orders where id = p_order_id for update;
  if not found then
    raise exception 'proof_closed: This order is not waiting for a Whish payment' using errcode = 'P0001';
  end if;
  v_p := private.whish_proof_problem(o);
  if v_p = 'proof_closed' then
    raise exception 'proof_closed: This order is not waiting for a Whish payment' using errcode = 'P0001';
  elsif v_p = 'proof_too_many' then
    raise exception 'proof_too_many: This order already has 2 screenshots' using errcode = 'P0001';
  end if;
  if coalesce(p_path, '') !~ ('^' || o.shop_id || '/' || o.id || '/[A-Za-z0-9-]{1,64}\.(webp|jpg)$')
     or p_path = any (o.whish_proofs) then
    raise exception 'Bad file name' using errcode = '22023';
  end if;
  update public.orders
     set whish_proofs = whish_proofs || p_path, whish_proof_path = p_path, whish_proof_at = now(), whish_status = 'proof'
   where id = o.id;
  perform private.money_history(o, 'Whish screenshot sent by the customer');
  return jsonb_build_object('left', 1 - cardinality(o.whish_proofs), 'old_path', null);
end;
$$;

-- 5. Storage: WebP / JPEG only, 300 KB (the server checks the bytes too).
update storage.buckets
   set allowed_mime_types = array['image/jpeg', 'image/webp'], file_size_limit = 307200, public = false
 where id = 'payment-proofs';

-- 6. Permissions
revoke all on function private.upload_hash(text), private.whish_proof_problem(public.orders) from public, anon, authenticated;
revoke all on function public.whish_proof_start(uuid, text), public.whish_proof_saved(uuid, text) from public, anon, authenticated;
grant execute on function public.whish_proof_start(uuid, text), public.whish_proof_saved(uuid, text) to service_role;
