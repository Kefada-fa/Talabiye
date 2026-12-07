-- =====================================================================
-- STEP 11 · PART A2 — Whish payments, deposits, WhatsApp messages.
--
--   * Whish (owners turn it on): the customer picks "Whish" at checkout,
--     then sends the money within the shop's time and uploads a screenshot.
--     Staff press "Whish received" → the order is PAID at once while its
--     stage carries on. Late = only flagged ("overdue"), nothing automatic.
--   * Deposits: staff ask a cash customer for a deposit, then mark it paid.
--   * More WhatsApp message templates (whish reminder, on its way ×2).
--   * Payment screenshots: PRIVATE bucket, uploaded only by the server,
--     seen only by members of that shop.
-- =====================================================================


-- =====================================================================
-- 1. SETTINGS
-- =====================================================================
alter table public.shops
  add column whish_on      boolean  not null default false,
  add column whish_name    text     check (char_length(trim(whish_name)) between 1 and 60),
  add column whish_number  text     check (whish_number ~ '^\+961(3[0-9]{6}|(70|71|76|78|79|81)[0-9]{6})$'),
  add column whish_note    text     check (char_length(trim(whish_note)) between 1 and 300),
  add column whish_minutes smallint not null default 30 check (whish_minutes between 15 and 120),
  add constraint shops_whish_complete check (not whish_on or (whish_name is not null and whish_number is not null));
grant update (whish_on, whish_name, whish_number, whish_note, whish_minutes) on public.shops to authenticated;

alter table public.shop_private_settings
  add column wa_whish_template          text check (char_length(trim(wa_whish_template)) between 1 and 1000),
  add column wa_onway_template          text check (char_length(trim(wa_onway_template)) between 1 and 1000),
  add column wa_onway_company_template  text check (char_length(trim(wa_onway_company_template)) between 1 and 1000);
grant update (wa_whish_template, wa_onway_template, wa_onway_company_template) on public.shop_private_settings to authenticated;


-- =====================================================================
-- 2. ORDERS: Whish payment state
-- =====================================================================
--   waiting  = the customer still has to send it (overdue after whish_due_at)
--   proof    = a screenshot was uploaded: staff should check
--   received = staff saw the money (the order is paid)
alter table public.orders
  add column whish_status      text check (whish_status in ('waiting', 'proof', 'received')),
  add column whish_due_at      timestamptz,
  add column whish_proof_path  text,
  add column whish_proof_at    timestamptz,
  add column whish_received_at timestamptz,
  add constraint orders_whish_only_for_whish check (whish_status is null or payment_method = 'whish');

-- The checkout's payment choice reaches the new order through this setting
-- (set by place_order_pay, below, in the SAME transaction).
create function private.apply_order_payment()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_pay  text := nullif(current_setting('app.order_payment', true), '');
  v_shop record;
begin
  if v_pay is distinct from 'whish' then
    return new;
  end if;
  select whish_on, whish_minutes into v_shop from public.shops where id = new.shop_id;
  if not coalesce(v_shop.whish_on, false) or new.method not in ('delivery', 'pickup') or new.table_bill_id is not null then
    perform private.refuse_order('whish_off');
  end if;
  new.payment_method := 'whish';
  new.whish_status := 'waiting';
  new.whish_due_at := now() + make_interval(mins => v_shop.whish_minutes);
  return new;
end;
$$;

create trigger orders_apply_payment
  before insert on public.orders
  for each row execute function private.apply_order_payment();

-- place_order + the payment choice (cod | whish). SERVER-ONLY, like place_order.
create function public.place_order_pay(
  p_payment          text,
  p_shop_slug        text,
  p_customer_name    text,
  p_customer_phone   text,
  p_method           text,
  p_governorate      text,
  p_district         text,
  p_city             text,
  p_neighbourhood    text,
  p_street           text,
  p_details          text,
  p_notes            text,
  p_items            jsonb,
  p_policy_accepted  boolean,
  p_extras           jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  r jsonb;
  o record;
begin
  if coalesce(p_payment, '') not in ('cod', 'whish') then
    raise exception 'Unknown payment method' using errcode = '22023';
  end if;
  perform set_config('app.order_payment', p_payment, true);
  r := public.place_order(p_shop_slug, p_customer_name, p_customer_phone, p_method, p_governorate, p_district,
                          p_city, p_neighbourhood, p_street, p_details, p_notes, p_items, p_policy_accepted, p_extras);
  perform set_config('app.order_payment', '', true);
  if coalesce((r ->> 'ok')::boolean, false) and r ? 'order_id' then
    select payment_method, whish_due_at into o from public.orders where id = (r ->> 'order_id')::uuid;
    r := r || jsonb_build_object('payment_method', o.payment_method, 'whish_due_at', o.whish_due_at);
  end if;
  return r;
end;
$$;


-- =====================================================================
-- 3. WHISH + DEPOSITS (members of the order's shop)
-- =====================================================================
create function private.money_history(o public.orders, p_text text)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (o.shop_id, o.id, p_text, (select auth.uid()), private.actor_label());
$$;

-- "Whish received": paid at once; the stage carries on (a new order is confirmed).
create function public.whish_received(p_order_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype := private.member_order_for_update(p_order_id);
begin
  if o.payment_method <> 'whish' or o.whish_status not in ('waiting', 'proof') then
    raise exception 'This order is not waiting for a Whish payment' using errcode = 'P0001';
  end if;
  if o.status not in ('unconfirmed', 'pending') then
    raise exception 'This order is % — it can''t be marked paid', o.status using errcode = 'P0001';
  end if;
  update public.orders set whish_status = 'received', whish_received_at = now() where id = o.id;
  if o.status = 'unconfirmed' then
    update public.orders set status = 'pending' where id = o.id;
  end if;
  perform set_config('app.keep_stage', 'on', true);
  update public.orders set status = 'paid' where id = o.id;
  perform set_config('app.keep_stage', '', true);
  perform private.money_history(o, 'Whish payment received');
  return jsonb_build_object('order_id', o.id, 'status', 'paid');
end;
$$;

-- The customer will pay cash instead.
create function public.whish_to_cash(p_order_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype := private.member_order_for_update(p_order_id);
begin
  if o.payment_method <> 'whish' or o.whish_status not in ('waiting', 'proof') or o.status not in ('unconfirmed', 'pending') then
    raise exception 'This order can''t switch to cash now' using errcode = 'P0001';
  end if;
  update public.orders set payment_method = 'cod', whish_status = null, whish_due_at = null where id = o.id;
  perform private.money_history(o, 'Switched to cash (no Whish payment)');
  return jsonb_build_object('order_id', o.id, 'payment_method', 'cod');
end;
$$;

-- The customer's screenshot (SERVER-ONLY: the checkout's signed cookie proves
-- it is the customer's own order). Returns the old file to delete.
create function public.whish_proof_saved(p_order_id uuid, p_path text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o     public.orders%rowtype;
  v_old text;
begin
  select * into o from public.orders where id = p_order_id for update;
  if not found or o.payment_method <> 'whish' or o.whish_status not in ('waiting', 'proof') or o.status not in ('unconfirmed', 'pending') then
    raise exception 'This order is not waiting for a Whish payment' using errcode = 'P0001';
  end if;
  if coalesce(p_path, '') !~ ('^' || o.shop_id || '/' || o.id || '/[A-Za-z0-9-]{1,64}\.(webp|jpg|png)$') then
    raise exception 'Bad file name' using errcode = '22023';
  end if;
  v_old := o.whish_proof_path;
  update public.orders set whish_proof_path = p_path, whish_proof_at = now(), whish_status = 'proof' where id = o.id;
  perform private.money_history(o, 'Whish screenshot sent by the customer');
  return jsonb_build_object('old_path', v_old);
end;
$$;

-- Ask a cash customer for a deposit (unconfirmed / pending orders).
create function public.request_deposit(p_order_id uuid, p_amount numeric)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype := private.member_order_for_update(p_order_id);
begin
  if o.status not in ('unconfirmed', 'pending') or o.payment_method <> 'cod' or o.deposit_status = 'paid' then
    raise exception 'A deposit can''t be asked for this order' using errcode = 'P0001';
  end if;
  if p_amount is null or p_amount <= 0 or p_amount > o.total or p_amount <> round(p_amount, 2) then
    raise exception 'The deposit must be more than 0 and at most the order total' using errcode = '22023';
  end if;
  update public.orders set deposit_amount = p_amount, deposit_status = 'requested' where id = o.id;
  perform private.money_history(o, 'Deposit of $' || to_char(p_amount, 'FM999990.00') || ' requested');
  return jsonb_build_object('order_id', o.id, 'deposit_status', 'requested');
end;
$$;

create function public.deposit_paid(p_order_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders%rowtype := private.member_order_for_update(p_order_id);
begin
  if o.deposit_status <> 'requested' or o.status not in ('unconfirmed', 'pending') then
    raise exception 'No deposit is waiting on this order' using errcode = 'P0001';
  end if;
  update public.orders set deposit_status = 'paid' where id = o.id;
  perform private.money_history(o, 'Deposit of $' || to_char(o.deposit_amount, 'FM999990.00') || ' received');
  return jsonb_build_object('order_id', o.id, 'deposit_status', 'paid');
end;
$$;

-- The "Ask for a review" link (paid orders of the member's shop).
create function public.order_review_token(p_order_id uuid)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_shop  uuid;
  v_token text;
begin
  select shop_id into v_shop from public.orders where id = p_order_id;
  if v_shop is null or not private.is_shop_member(v_shop) then
    raise exception 'Order not found' using errcode = '42501';
  end if;
  select token into v_token from public.order_review_tokens where order_id = p_order_id;
  return v_token;
end;
$$;


-- =====================================================================
-- 4. "NEEDS YOU" now also counts Whish screenshots to check
-- =====================================================================
create or replace function public.live_needs(p_shop_id uuid)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_orders  integer;
  v_whish   integer;
  v_rounds  integer;
  v_bills   integer;
  v_waiters integer;
  v_o timestamptz; v_p timestamptz; v_r timestamptz; v_b timestamptz; v_w timestamptz;
  v_first_orders timestamptz;
  v_tab text;
begin
  if not private.is_shop_member(p_shop_id) then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  select count(*), min(created_at) into v_orders, v_o from public.orders
   where shop_id = p_shop_id and status = 'unconfirmed' and stage = 'new' and table_bill_id is null;
  select count(*), min(whish_proof_at) into v_whish, v_p from public.orders
   where shop_id = p_shop_id and whish_status = 'proof' and status in ('unconfirmed', 'pending');
  select count(*), min(created_at) into v_rounds, v_r from public.orders
   where shop_id = p_shop_id and status = 'unconfirmed' and kitchen_state = 'held';
  select count(*), min(bill_asked_at) into v_bills, v_b from public.table_bills
   where shop_id = p_shop_id and status = 'open' and bill_asked_at is not null;
  select count(*), min(waiter_called_at) into v_waiters, v_w from public.shop_tables
   where shop_id = p_shop_id and waiter_called_at is not null;
  v_first_orders := least(coalesce(v_o, 'infinity'), coalesce(v_p, 'infinity'));
  v_tab := case
    when v_first_orders < 'infinity' and v_first_orders <= least(coalesce(v_r, 'infinity'), coalesce(v_b, 'infinity'), coalesce(v_w, 'infinity')) then 'orders'
    when coalesce(v_r, v_b, v_w) is not null then 'tables'
    else null end;
  return jsonb_build_object('orders', v_orders, 'whish', v_whish, 'rounds', v_rounds, 'bills', v_bills, 'waiters', v_waiters,
                            'total', v_orders + v_whish + v_rounds + v_bills + v_waiters, 'tab', v_tab);
end;
$$;


-- =====================================================================
-- 5. STORAGE: "payment-proofs" — PRIVATE (screenshots of payments)
-- =====================================================================
-- Files: "<shop id>/<order id>/<random>.webp". Only the server uploads them
-- (no insert / update / delete policy for anyone). Members of that shop can
-- view them (a short-lived signed link from the back office).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('payment-proofs', 'payment-proofs', false, 307200, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create function private.can_view_payment_proof(p_name text)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
begin
  if coalesce(p_name, '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9-]{1,64}\.(webp|jpg|png)$' then
    return false;
  end if;
  return private.is_shop_member(split_part(p_name, '/', 1)::uuid);
end;
$$;
revoke all on function private.can_view_payment_proof(text) from public, anon, authenticated;
grant execute on function private.can_view_payment_proof(text) to authenticated;

create policy "Members can view their shop's payment screenshots"
  on storage.objects for select to authenticated
  using (bucket_id = 'payment-proofs' and private.can_view_payment_proof(name));


-- =====================================================================
-- 6. PERMISSIONS
-- =====================================================================
revoke all on function private.apply_order_payment(), private.money_history(public.orders, text) from public, anon, authenticated;
revoke all on function public.place_order_pay(text, text, text, text, text, text, text, text, text, text, text, text, jsonb, boolean, jsonb),
  public.whish_proof_saved(uuid, text) from public, anon, authenticated;
grant execute on function public.place_order_pay(text, text, text, text, text, text, text, text, text, text, text, text, jsonb, boolean, jsonb),
  public.whish_proof_saved(uuid, text) to service_role;
revoke all on function public.whish_received(uuid), public.whish_to_cash(uuid), public.request_deposit(uuid, numeric),
  public.deposit_paid(uuid), public.order_review_token(uuid) from public, anon;
grant execute on function public.whish_received(uuid), public.whish_to_cash(uuid), public.request_deposit(uuid, numeric),
  public.deposit_paid(uuid), public.order_review_token(uuid) to authenticated, service_role;
