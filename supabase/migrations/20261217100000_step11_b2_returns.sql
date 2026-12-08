-- =====================================================================
-- Step 11 Part B2: returned / failed deliveries
-- =====================================================================
-- order_return(order, reason, restock, note) — members, delivery orders on
-- their way or delivered (status pending or paid):
--   * reason: refused_door | no_answer | wrong_address | damaged | other
--     ("other" needs a note). ONLY refused_door counts on the phone's
--     refusal record (delivery_outcomes).
--   * not paid yet → status refused (refused_door) or cancelled (others),
--     stage returned. A PAID deposit stays with the shop: deposit_kept.
--   * already PAID (e.g. Whish received) → status stays paid, stage
--     returned, refund_owed = the total (refunds are handled in Step 12).
--   * restock = put the items back in stock (the form ticks it, except for
--     "damaged"); unticked = stock unchanged.

alter table public.orders
  add column return_reason text check (return_reason in ('refused_door', 'no_answer', 'wrong_address', 'damaged', 'other')),
  add column return_note   text check (return_note is null or (char_length(return_note) <= 300 and not private.has_html_tag(return_note))),
  add column returned_at   timestamptz,
  add column restocked     boolean,
  add column refund_owed   numeric(12, 2) check (refund_owed is null or refund_owed >= 0),
  add column deposit_kept  numeric(12, 2) check (deposit_kept is null or deposit_kept >= 0),
  add constraint orders_return_has_reason check ((stage = 'returned') = (return_reason is not null) or stage is null);

-- 1. Stock history: "order_returned" (a paid order's items back on the shelf).
alter table public.stock_changes drop constraint stock_changes_reason_check;
alter table public.stock_changes add constraint stock_changes_reason_check
  check (reason in ('edit', 'quick_stock', 'order_placed', 'order_cancelled', 'order_refused', 'order_edit', 'order_returned'));

create or replace function private.log_stock_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_reason   text := coalesce(nullif(current_setting('app.stock_reason', true), ''), 'edit');
  v_order    uuid := nullif(current_setting('app.stock_order_id', true), '')::uuid;
  v_old      integer := case when tg_op = 'UPDATE' then old.stock end;
  v_product  uuid;
  v_variant  uuid;
  v_label    text;
begin
  if tg_op = 'UPDATE' and old.stock is not distinct from new.stock then
    return null;
  end if;
  if tg_op = 'INSERT' and new.stock is null then
    return null;
  end if;
  if v_reason not in ('edit', 'quick_stock', 'order_placed', 'order_cancelled', 'order_refused', 'order_edit', 'order_returned') then
    v_reason := 'edit';
  end if;

  if tg_table_name = 'product_variants' then
    v_product := new.product_id;
    v_variant := new.id;
    select string_agg(t.name || ': ' || ov.value, ' / ' order by t.position) into v_label
    from public.product_option_values ov
    join public.product_option_types t on t.id = ov.option_type_id
    where ov.id in (new.value1_id, new.value2_id);
    v_label := coalesce(v_label, new.label);
  else
    v_product := new.id;
  end if;

  insert into public.stock_changes
    (shop_id, product_id, variant_id, option_label, stock_from, stock_to, change, reason, user_id, order_id)
  values
    (new.shop_id, v_product, v_variant, v_label, v_old, new.stock, new.stock - v_old, v_reason,
     (select auth.uid()), case when v_reason like 'order_%' then v_order end);
  return null;
end;
$$;

-- Gives an order's items back (tracked stock only), with the history reason.
create function private.order_stock_back(p_order_id uuid, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform set_config('app.stock_reason', p_reason, true);
  perform set_config('app.stock_order_id', p_order_id::text, true);
  update public.product_variants pv
     set stock = pv.stock + x.qty
    from (select oi.variant_id, sum(oi.quantity) as qty
          from public.order_items oi
          where oi.order_id = p_order_id and oi.variant_id is not null
          group by oi.variant_id) as x
   where pv.id = x.variant_id and pv.stock is not null;
  update public.products p
     set stock = p.stock + x.qty
    from (select oi.product_id, sum(oi.quantity) as qty
          from public.order_items oi
          where oi.order_id = p_order_id and oi.variant_id is null and oi.product_id is not null
          group by oi.product_id) as x
   where p.id = x.product_id and p.stock is not null;
  perform set_config('app.stock_reason', '', true);
  perform set_config('app.stock_order_id', '', true);
end;
$$;

-- 2. Cancel / refuse gives stock back — unless the return said "don't" (damaged).
create or replace function private.on_order_status_change()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status is not distinct from old.status then
    return null;
  end if;

  if new.status in ('cancelled', 'refused') and coalesce(current_setting('app.no_restock', true), '') <> 'on' then
    perform private.order_stock_back(new.id, 'order_' || new.status);
  end if;

  -- Paid: create the secret review token (once).
  if new.status = 'paid' then
    insert into public.order_review_tokens (shop_id, order_id)
    values (new.shop_id, new.id)
    on conflict (order_id) do nothing;
  end if;

  return null;
end;
$$;

-- 3. The phone's record: a return counts as "refused" ONLY for refused_door;
-- other returns count nothing (not the customer's fault, or not known).
create or replace function private.record_delivery_outcome()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_phone text;
  v_out   text := case
                    when new.stage = 'returned' then case when new.return_reason = 'refused_door' then 'refused' end
                    when new.status = 'refused' then 'refused'
                    when new.status = 'paid' or new.stage in ('delivered', 'picked_up') then 'delivered' end;
begin
  if new.method = 'dine_in' or new.customer_id is null or v_out is null then
    delete from public.delivery_outcomes d where d.order_id = new.id;
    return new;
  end if;
  select c.phone into v_phone from public.customers c where c.id = new.customer_id;
  insert into public.delivery_outcomes (phone_hash, shop_id, order_id, outcome)
  values (private.phone_hash(v_phone), new.shop_id, new.id, v_out)
  on conflict (order_id)
    do update set outcome = excluded.outcome, phone_hash = excluded.phone_hash;
  return new;
end;
$$;

-- 4. Returned (members) ------------------------------------------------------
create function public.order_return(p_order_id uuid, p_reason text, p_restock boolean, p_note text default null)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o        public.orders%rowtype := private.member_order_for_update(p_order_id);
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_label  text := case p_reason
                     when 'refused_door' then 'Refused at the door'
                     when 'no_answer' then 'No answer'
                     when 'wrong_address' then 'Wrong address'
                     when 'damaged' then 'Damaged'
                     when 'other' then 'Other' end;
  v_status text;
  v_kept   numeric;
  v_refund numeric;
begin
  if v_label is null then
    raise exception 'Choose why it came back' using errcode = '22023';
  end if;
  if p_restock is null then
    raise exception 'Say if the items go back in stock' using errcode = '22023';
  end if;
  if p_reason = 'other' and v_note is null then
    raise exception 'Please write what happened' using errcode = '22023';
  end if;
  if v_note is not null and (char_length(v_note) > 300 or private.has_html_tag(v_note)) then
    raise exception 'The note can be up to 300 characters, without HTML' using errcode = '22023';
  end if;
  if o.method <> 'delivery' or o.stage is null or o.stage not in ('in_transit', 'out_for_delivery', 'delivered')
     or o.status not in ('pending', 'paid') then
    raise exception 'Order % can''t be marked returned now', o.display_number using errcode = 'P0001';
  end if;

  if o.status = 'paid' then
    -- Paid already (e.g. Whish): stays paid; the shop owes the money back (Step 12 refunds).
    v_refund := o.total;
    update public.orders
       set stage = 'returned', return_reason = p_reason, return_note = v_note, returned_at = now(),
           restocked = p_restock, refund_owed = v_refund
     where id = o.id;
    if p_restock then
      perform private.order_stock_back(o.id, 'order_returned');
    end if;
  else
    v_status := case when p_reason = 'refused_door' then 'refused' else 'cancelled' end;
    if o.deposit_status = 'paid' and o.deposit_amount > 0 then
      v_kept := o.deposit_amount; -- the deposit stays with the shop
    end if;
    perform set_config('app.no_restock', case when p_restock then '' else 'on' end, true);
    update public.orders
       set stage = 'returned', status = v_status,
           cancel_reason = case when v_status = 'cancelled' then 'Returned: ' || v_label || coalesce(' — ' || v_note, '') else cancel_reason end,
           return_reason = p_reason, return_note = v_note, returned_at = now(),
           restocked = p_restock, deposit_kept = v_kept
     where id = o.id;
    perform set_config('app.no_restock', '', true);
  end if;

  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (o.shop_id, o.id,
          'Returned: ' || v_label || coalesce(' — ' || v_note, '')
            || case when p_restock then ' · items back in stock' else ' · items NOT put back in stock' end
            || coalesce(' · refund owed $' || to_char(v_refund, 'FM999999990.00'), '')
            || coalesce(' · deposit kept $' || to_char(v_kept, 'FM999999990.00'), ''),
          (select auth.uid()), private.actor_label());

  select * into o from public.orders where id = p_order_id;
  return jsonb_build_object('order_id', o.id, 'status', o.status, 'stage', o.stage,
                            'refund_owed', o.refund_owed, 'deposit_kept', o.deposit_kept);
end;
$$;

-- 5. Permissions ------------------------------------------------------------
revoke all on function private.order_stock_back(uuid, text) from public, anon, authenticated;
revoke all on function public.order_return(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.order_return(uuid, text, boolean, text) to authenticated;
