-- Step 13.3: the PRIVATE invoice link <shop>/invoice/<token>.
--   orders.invoice_token  long random secret per order (like track_token). The link shows the FULL invoice (full phone,
--                         full address: the owner's choice) to whoever has it, so it only ever goes to the customer
--                         (WhatsApp / My account / tracking page). Members read it (to share it).
--   invoice_open(token, ip)  SERVER ONLY (admin client): rate limit 'invoice' 60 / 10 min per IP, then the order's id +
--                         shop id for an order of an ACTIVE shop (never a table round). The app loads the invoice with the
--                         same fixed columns as the back office (never costs).
--   The tracking page (track_view) and My account (account_view) return the token for an "Invoice" link.

alter table public.orders
  add column invoice_token text not null default encode(extensions.gen_random_bytes(24), 'hex')
    check (invoice_token ~ '^[0-9a-f]{48}$');
alter table public.orders add constraint orders_invoice_token_key unique (invoice_token);

alter table private.public_hits drop constraint if exists public_hits_kind_check;
alter table private.public_hits add constraint public_hits_kind_check
  check (kind in ('track', 'my', 'my_open', 'review', 'review_send',
                  'acct_send_ip', 'acct_send_mail', 'acct_send_day', 'acct_check_ip', 'game', 'invoice'));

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
    -- Lebanese mobile networks put many people behind one IP: generous per IP, strict per email.
    ('acct_send_ip', 30, interval '1 hour'),
    ('acct_send_mail', 3, interval '15 minutes'),
    ('acct_send_day', 10, interval '1 day'),
    ('acct_check_ip', 60, interval '1 hour'),
    ('game', 30, interval '10 minutes'),
    ('invoice', 60, interval '10 minutes')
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


create function public.invoice_open(p_token text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v jsonb;
begin
  perform private.hit('invoice', p_ip);
  if p_token is null or p_token !~ '^[0-9a-f]{48}$' then return null; end if;
  select jsonb_build_object('order_id', o.id, 'shop_id', o.shop_id) into v
    from public.orders o join public.shops s on s.id = o.shop_id
   where o.invoice_token = p_token and o.table_bill_id is null and s.is_active;
  return v;
end;
$$;
revoke all on function public.invoice_open(text, text) from public, anon, authenticated;
grant execute on function public.invoice_open(text, text) to service_role;

create or replace function private.track_view(o public.orders)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  s        public.shops%rowtype;
  v_dep    numeric := case when o.deposit_status = 'paid' then o.deposit_amount else 0 end;
  v_driver_name  text;
  v_driver_phone text;
  v_courier text;
  v_review text;
begin
  select * into s from public.shops where id = o.shop_id;
  -- Who brings it: a company (never named) or the shop's own driver.
  v_courier := case
    when o.method <> 'delivery' then null
    when o.driver_id is not null then 'own'
    when o.company_id is not null or exists (select 1 from public.order_handovers h where h.id = o.handover_id and h.kind = 'company') then 'company'
    when s.delivery_by in ('company', 'own') then s.delivery_by
  end;
  if o.driver_id is not null and o.stage = 'out_for_delivery' then
    select split_part(btrim(d.name), ' ', 1), d.phone into v_driver_name, v_driver_phone from public.delivery_drivers d where d.id = o.driver_id;
  end if;
  if private.can_review(o) and not exists (select 1 from public.order_reviews r where r.order_id = o.id) then
    v_review := private.review_token_for(o.id, o.shop_id);
  end if;
  return jsonb_build_object(
    'id', o.id,
    'shop_id', o.shop_id,
    'number', o.display_number,
    'created_at', o.created_at,
    'status', o.status,
    'stage', o.stage,
    'stage_at', o.stage_at,
    'method', o.method,
    'language', o.customer_language,
    'first_name', (select split_part(btrim(c.name), ' ', 1) from public.customers c where c.id = o.customer_id),
    'courier', v_courier,
    'driver', case when v_driver_name is not null then jsonb_build_object('name', v_driver_name, 'phone', v_driver_phone) end,
    'payment', o.payment_method,
    'whish', case when o.payment_method = 'whish' then jsonb_build_object(
        'status', o.whish_status, 'due_at', o.whish_due_at, 'proofs', cardinality(o.whish_proofs),
        'name', s.whish_name, 'number', s.whish_number) end,
    'deposit', jsonb_build_object('status', o.deposit_status, 'amount', o.deposit_amount),
    'to_pay', case when o.status = 'paid' then 0 else greatest(0, o.total - v_dep - coalesce(o.paid_amount, 0)) end,
    -- Whish items only: what to send on Whish, and the cash to have ready at the door.
    'whish_amount', case when o.payment_method = 'whish' then o.total end,
    -- cash to have ready: the company's delivery fee (items-only Whish), else what the shop collects.
    'cash', private.cash_part(o) + case when o.status in ('cancelled', 'refused') then 0 else coalesce(o.courier_fee, 0) end,
    'fulfil_date', o.fulfil_date,
    'fulfil_time', o.fulfil_time,
    'subtotal', o.subtotal,
    'discount', o.discount,
    'delivery_fee', o.delivery_fee + coalesce(o.courier_fee, 0),
    'extra_fees', o.extra_fees,
    'tva', case when o.tva_amount > 0 then jsonb_build_object(
        'rate', o.tva_rate, 'included', o.tva_included, 'amount', o.tva_amount, 'added', o.tva_added) end,
    'total', o.total + coalesce(o.courier_fee, 0),
    'address', case when o.method = 'delivery' then jsonb_build_object(
        'governorate', o.governorate, 'district', o.district, 'city', o.city, 'neighbourhood', o.neighbourhood,
        'area_name', o.area_name, 'street', o.street, 'building', o.building, 'floor', o.floor,
        'apartment', o.apartment, 'details', o.details, 'landmark', o.landmark) end,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object(
                'name', i.name, 'option', i.option_label, 'quantity', i.quantity,
                'total', round(i.unit_price * i.quantity, 2), 'photo', i.photo,
                'product_id', i.product_id, 'variant_id', i.variant_id)
              order by i.created_at), '[]'::jsonb)
              from public.order_items i where i.order_id = o.id),
    'review_token', v_review,
    'invoice_token', o.invoice_token,
    'returned', o.stage = 'returned',
    'cancelled', o.status in ('cancelled', 'refused')
  );
end;
$$;


create or replace function public.account_view(p_shop_id uuid, p_token text, p_orders boolean default true)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_acc     uuid := private.account_of(p_shop_id, p_token);
  v_reviews boolean;
begin
  if v_acc is null then return null; end if;
  select reviews_on into v_reviews from public.shops where id = p_shop_id;
  return jsonb_build_object(
    'email', (select email from public.customer_accounts where id = v_acc),
    'first_name', private.account_name(v_acc),
    -- Checkout only (p_orders = false): My account itself never shows the phone.
    'contact', case when not p_orders then (select jsonb_build_object('name', c.name, 'phone', c.phone)
                from public.orders o join public.customers c on c.id = o.customer_id
                where o.account_id = v_acc and o.shop_id = p_shop_id and o.table_bill_id is null
                order by o.created_at desc limit 1) end,
    'orders', case when not p_orders then '[]'::jsonb else (select coalesce(jsonb_agg(x.v order by x.at desc), '[]'::jsonb) from (
        select o.created_at as at, jsonb_build_object(
          'number', o.display_number,
          'created_at', o.created_at,
          'method', o.method,
          'table', null,
          'status', o.status,
          'stage', o.stage,
          'total', o.total + coalesce(o.courier_fee, 0),
          'whish_amount', case when o.payment_method = 'whish' then o.total end,
          'whish_received', o.payment_method = 'whish' and o.whish_status = 'received',
          'track_token', o.track_token,
          'invoice_token', o.invoice_token,
          'items', (select coalesce(jsonb_agg(jsonb_build_object(
                      'name', i.name, 'option', i.option_label, 'quantity', i.quantity,
                      'unit_price', i.unit_price, 'photo', i.photo,
                      'product_id', i.product_id, 'variant_id', i.variant_id) order by i.created_at), '[]'::jsonb)
                    from public.order_items i where i.order_id = o.id),
          'rated', exists (select 1 from public.order_reviews r where r.order_id = o.id),
          'review_token', case
            when v_reviews and private.can_review(o)
             and not exists (select 1 from public.order_reviews r where r.order_id = o.id)
            then private.review_token_for(o.id, o.shop_id) end
        ) as v
        from public.orders o
        where o.account_id = v_acc and o.shop_id = p_shop_id and o.table_bill_id is null
        order by o.created_at desc
        limit 50) x) end,
    'addresses', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id, 'label', a.label, 'governorate', a.governorate, 'district', a.district, 'city', a.city,
        'neighbourhood', a.neighbourhood, 'area_id', a.area_id, 'area_name', a.area_name, 'street', a.street,
        'building', a.building, 'floor', a.floor, 'apartment', a.apartment, 'details', a.details, 'landmark', a.landmark)
        order by a.last_used_at desc), '[]'::jsonb)
      from public.customer_addresses a where a.account_id = v_acc and a.shop_id = p_shop_id),
    'loyalty', private.account_loyalty(p_shop_id, v_acc)
  );
end;
$$;

