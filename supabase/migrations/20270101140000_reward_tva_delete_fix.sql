-- Orders with a loyalty reward failed on Supabase with "DELETE requires a WHERE clause": Supabase's
-- pg_safeupdate refuses a DELETE / UPDATE without WHERE (the local test database doesn't have it).
-- private.order_tva_recalc emptied its scratch table with a bare DELETE. Same function, "where true" added.
create or replace function private.order_tva_recalc(p_order uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  o        public.orders%rowtype;
  v_left   numeric;
  v_base   numeric;
  v_cents  bigint;
  v_given  bigint := 0;
  v_big    uuid;
  v_items  numeric(10,2) := 0;
  v_tva    numeric(10,2);
  l        record;
begin
  select * into o from public.orders where id = p_order;
  if not found then return; end if;
  create temp table if not exists pg_temp.tva_lines (id uuid, total numeric, exempt boolean, share numeric) on commit drop;
  delete from pg_temp.tva_lines where true;  -- Supabase refuses a DELETE without WHERE (pg_safeupdate)
  insert into pg_temp.tva_lines
    select i.id, i.unit_price * i.quantity, i.tva_exempt,
           case when i.reward_free then least(o.reward_amount, private.free_unit(i)) else 0 end
    from public.order_items i where i.order_id = o.id;
  v_left := greatest(o.discount - coalesce((select sum(share) from pg_temp.tva_lines), 0), 0);
  select coalesce(sum(total - share), 0) into v_base from pg_temp.tva_lines;
  if v_left > 0 and v_base > 0 then
    v_cents := round(least(v_left, v_base) * 100);
    select id into v_big from pg_temp.tva_lines order by total - share desc, id limit 1;
    for l in select * from pg_temp.tva_lines where id <> v_big loop
      update pg_temp.tva_lines set share = share + floor(v_cents * (l.total - l.share) / v_base) / 100 where id = l.id;
      v_given := v_given + floor(v_cents * (l.total - l.share) / v_base);
    end loop;
    update pg_temp.tva_lines set share = share + (v_cents - v_given) / 100.0 where id = v_big;
  end if;
  update public.order_items i
     set tva_amount = case when o.tva_rate is not null and not x.exempt
                           then private.tva_part(x.total - x.share, o.tva_rate, o.tva_included) else 0 end
    from pg_temp.tva_lines x where x.id = i.id;
  select coalesce(sum(i.tva_amount), 0) into v_items from public.order_items i where i.order_id = o.id;
  v_tva := case when o.tva_rate is null then 0
                else v_items
                     + case when o.tva_on_delivery then private.tva_part(o.delivery_fee, o.tva_rate, o.tva_included) else 0 end
                     + private.tva_part(private.extra_fees_total(o.extra_fees), o.tva_rate, o.tva_included) end;
  update public.orders
     set tva_items  = case when o.tva_rate is null then 0 else v_items end,
         tva_amount = v_tva,
         tva_added  = case when o.tva_rate is not null and not o.tva_included then v_tva else 0 end,
         total      = o.subtotal - o.discount + o.delivery_fee + private.extra_fees_total(o.extra_fees)
                      + case when o.tva_rate is not null and not o.tva_included then v_tva else 0 end
   where id = o.id;
end;
$$;
