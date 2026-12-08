-- =====================================================================
-- Step 11 Part C3: My orders — prices for "Reorder" + the "Rate it" link
-- =====================================================================
-- my_orders (SERVER-ONLY, same signature) now also returns, per item, the
-- unit price and photo it was bought at (the cart refreshes prices when it
-- opens; place_order decides), and per order a review token when the order
-- is paid, not returned, the shop takes reviews and nothing was rated yet.
-- =====================================================================

-- The order's review token (made once). SERVER-ONLY helper.
create function private.review_token_for(p_order_id uuid, p_shop_id uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v text;
begin
  select token into v from public.order_review_tokens where order_id = p_order_id;
  if v is null then
    insert into public.order_review_tokens (shop_id, order_id) values (p_shop_id, p_order_id)
    on conflict (order_id) do nothing
    returning token into v;
    if v is null then
      select token into v from public.order_review_tokens where order_id = p_order_id;
    end if;
  end if;
  return v;
end;
$$;
revoke all on function private.review_token_for(uuid, uuid) from public, anon, authenticated;

create or replace function public.my_orders(p_shop_id uuid, p_device text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_customer uuid;
  c          public.customers%rowtype;
  v_reviews  boolean;
begin
  perform private.hit('my', p_ip);
  v_customer := private.device_customer(p_shop_id, p_device);
  if v_customer is null then
    return null;
  end if;
  select * into c from public.customers where id = v_customer;
  select reviews_on into v_reviews from public.shops where id = p_shop_id;
  return jsonb_build_object(
    'first_name', split_part(btrim(c.name), ' ', 1),
    'phone_end', right(c.phone, 3),
    'orders', (select coalesce(jsonb_agg(x.v order by x.at desc), '[]'::jsonb) from (
        select o.created_at as at, jsonb_build_object(
          'number', o.display_number,
          'created_at', o.created_at,
          'method', o.method,
          'table', (select t.name from public.table_bills b join public.shop_tables t on t.id = b.table_id where b.id = o.table_bill_id),
          'status', o.status,
          'stage', o.stage,
          'total', o.total,
          'track_token', case when o.table_bill_id is null then o.track_token end,
          'items', (select coalesce(jsonb_agg(jsonb_build_object(
                      'name', i.name, 'option', i.option_label, 'quantity', i.quantity,
                      'unit_price', i.unit_price, 'photo', i.photo,
                      'product_id', i.product_id, 'variant_id', i.variant_id) order by i.created_at), '[]'::jsonb)
                    from public.order_items i where i.order_id = o.id),
          'rated', exists (select 1 from public.product_reviews r where r.order_id = o.id),
          'review_token', case
            when v_reviews and o.status = 'paid' and coalesce(o.stage, '') <> 'returned' and o.table_bill_id is null
             and not exists (select 1 from public.product_reviews r where r.order_id = o.id)
            then private.review_token_for(o.id, o.shop_id) end
        ) as v
        from public.orders o
        where o.customer_id = v_customer and o.shop_id = p_shop_id
          and not (o.status = 'cancelled' and o.kitchen_state = 'held')
        order by o.created_at desc
        limit 50) x),
    'addresses', (select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id, 'label', a.label, 'governorate', a.governorate, 'district', a.district, 'city', a.city,
        'neighbourhood', a.neighbourhood, 'area_name', a.area_name, 'street', a.street, 'building', a.building,
        'floor', a.floor, 'apartment', a.apartment, 'details', a.details, 'landmark', a.landmark)
        order by a.last_used_at desc), '[]'::jsonb)
      from public.customer_addresses a where a.customer_id = v_customer and a.shop_id = p_shop_id)
  );
end;
$$;
