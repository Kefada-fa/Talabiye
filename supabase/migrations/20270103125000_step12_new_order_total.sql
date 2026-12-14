-- Step 12 Part 3 fixes: a new total ABOVE the order ("+ New order" → Discount → New total, confirmed by an owner).
-- order_create accepts p_order.markup (right change_price; never together with a discount): the extra is added to the
-- item prices by private.order_markup — spread over the lines by their value, in whole cents per piece (leftover cents
-- go to the lines with the fewest pieces), list_price raised with it (no fake "sale"), subtotal + TVA + total worked out
-- again, and a history line "Prices raised by $X (new total)". Every DELETE / UPDATE has a WHERE.

create function private.order_markup(p_order uuid, p_amount numeric)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_cents bigint := round(coalesce(p_amount, 0) * 100);
  v_base  bigint;
  v_given bigint := 0;
  v_add   bigint;
  v_left  bigint;
  l       record;
begin
  select sum(round(i.unit_price * 100)::bigint * i.quantity) into v_base from public.order_items i where i.order_id = p_order;
  if v_cents <= 0 or coalesce(v_base, 0) <= 0 then return; end if;
  -- Each line: its share by value, as whole cents per piece.
  for l in select i.id, i.quantity, round(i.unit_price * 100)::bigint as uc from public.order_items i
           where i.order_id = p_order order by i.unit_price * i.quantity desc, i.id loop
    v_add := floor((v_cents * l.uc * l.quantity / v_base) / l.quantity);
    if v_add > 0 then
      update public.order_items
         set unit_price = unit_price + v_add / 100.0, list_price = greatest(list_price, unit_price + v_add / 100.0)
       where id = l.id;
      v_given := v_given + v_add * l.quantity;
    end if;
  end loop;
  -- The cents left: on the lines with the fewest pieces (a single piece takes any amount).
  v_left := v_cents - v_given;
  for l in select i.id, i.quantity from public.order_items i where i.order_id = p_order order by i.quantity, i.id loop
    exit when v_left <= 0;
    v_add := floor(v_left / l.quantity);
    if v_add > 0 then
      update public.order_items
         set unit_price = unit_price + v_add / 100.0, list_price = greatest(list_price, unit_price + v_add / 100.0)
       where id = l.id;
      v_left := v_left - v_add * l.quantity;
    end if;
  end loop;
  update public.orders o
     set subtotal = (select sum(i.unit_price * i.quantity) from public.order_items i where i.order_id = o.id)
   where o.id = p_order;
  perform private.order_tva_recalc(p_order);
  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  select o.shop_id, o.id, 'Prices raised by $' || to_char((v_cents - v_left) / 100.0, 'FM999999990.00') || ' (new total)',
         (select auth.uid()), 'Shop'
  from public.orders o where o.id = p_order;
end;
$$;
revoke all on function private.order_markup(uuid, numeric) from public, anon, authenticated;

create or replace function public.order_create(p_shop uuid, p_order jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_slug   text;
  v_key    text := encode(extensions.gen_random_bytes(16), 'hex');
  v_disc   numeric;
  v_markup numeric;
  v_res    jsonb;
  v_id     uuid;
  v_src    text := p_order ->> 'source';
  v_pay    text := coalesce(nullif(p_order ->> 'payment', ''), 'cod');
  v_extras jsonb;
begin
  perform private.require_right(p_shop, 'create_order');
  if jsonb_typeof(p_order) <> 'object' then raise exception 'Invalid order' using errcode = '22023'; end if;
  if v_src is null or v_src not in ('whatsapp', 'instagram', 'phone', 'other') then
    raise exception 'Please choose where the order came from' using errcode = '22023';
  end if;
  if v_pay not in ('cod', 'whish') then raise exception 'Invalid payment' using errcode = '22023'; end if;
  if jsonb_typeof(p_order -> 'discount') not in ('number', 'null') or jsonb_typeof(p_order -> 'delivery_fee') not in ('number', 'null') then
    raise exception 'Invalid amount' using errcode = '22023';
  end if;
  v_disc := coalesce((p_order ->> 'discount')::numeric, 0);
  if v_disc <> 0 then perform private.require_right(p_shop, 'give_discount'); end if;
  if jsonb_typeof(p_order -> 'delivery_fee') = 'number' then perform private.require_right(p_shop, 'change_delivery_fee'); end if;
  -- A new total ABOVE the order (confirmed by the owner): added to the item prices.
  if jsonb_typeof(p_order -> 'markup') not in ('number', 'null') then raise exception 'Invalid amount' using errcode = '22023'; end if;
  v_markup := round(coalesce((p_order ->> 'markup')::numeric, 0), 2);
  if v_markup < 0 or v_markup > 100000 then raise exception 'Invalid amount' using errcode = '22023'; end if;
  if v_markup > 0 then
    perform private.require_right(p_shop, 'change_price');
    if v_disc <> 0 then raise exception 'A discount and a higher total can''t go together' using errcode = '22023'; end if;
  end if;

  select s.slug into v_slug from public.shops s where s.id = p_shop and s.is_active;
  if v_slug is null then raise exception 'Shop not found' using errcode = '42501'; end if;

  v_extras := jsonb_strip_nulls(jsonb_build_object(
    'shop_order', v_key, 'source', v_src, 'area_id', p_order ->> 'area_id', 'building', p_order ->> 'building',
    'floor', p_order ->> 'floor', 'apartment', p_order ->> 'apartment', 'landmark', p_order ->> 'landmark',
    'lat', p_order -> 'lat', 'lng', p_order -> 'lng', 'discount', p_order -> 'discount',
    'delivery_fee', p_order -> 'delivery_fee'));
  perform set_config('app.shop_order', v_key, true);
  perform set_config('app.order_payment', v_pay, true);
  v_res := public.place_order(v_slug, p_order ->> 'name', p_order ->> 'phone', p_order ->> 'method',
    p_order ->> 'governorate', p_order ->> 'district', p_order ->> 'city', p_order ->> 'neighbourhood',
    p_order ->> 'street', p_order ->> 'details', p_order ->> 'notes', p_order -> 'items', true, v_extras);
  perform set_config('app.shop_order', '', true);
  perform set_config('app.order_payment', '', true);
  if not coalesce((v_res ->> 'ok')::boolean, false) then return v_res; end if;

  v_id := (v_res ->> 'order_id')::uuid;
  update public.orders set shop_discount = v_disc, created_by = (select auth.uid()) where id = v_id;
  if nullif(btrim(coalesce(p_order ->> 'email', '')), '') is not null then
    perform private.set_order_email(v_id, p_order ->> 'email');
  end if;
  if v_markup > 0 then
    perform private.order_markup(v_id, v_markup);
  end if;
  -- TVA after the discount (the same spread as rewards).
  if v_disc > 0 then perform private.order_tva_recalc(v_id); end if;
  return (select jsonb_build_object('ok', true, 'order_id', o.id, 'display_number', o.display_number, 'total', o.total)
          from public.orders o where o.id = v_id);
end;
$$;

