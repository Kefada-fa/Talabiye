-- Step 12 Part 6 add-on: closed TABLE BILLS are invoices too (one row per bill, never per round).
-- invoices_find (same signature) now returns orders AND table bills, newest first, each row with
-- kind = 'order' | 'bill'. A bill row:
--   * closed = state "paid" (paid_with cash / card / Whish); cancelled (all its rounds cancelled) = "cancelled";
--     bills merged into another bill are left out (the other bill has their rounds); open bills stay on Live;
--   * source = 'table' (the "Where from" filter "Table" shows only bills; other sources never show bills);
--   * number = "Check #12", table name, number of rounds, date = when the bill opened (Beirut days);
--   * total = its live rounds + the service charge (+ its TVA when TVA is added on top) = the Tables board;
--   * customer = the first round's customer / guest name and phone; searchable by check number ("12", "#12"),
--     table name, any round's customer name, guest name, email or phone.
-- Mirrors: lib/orders/invoices.ts. Every DELETE / UPDATE has a WHERE (none here).

create or replace function public.invoices_find(
  p_shop   uuid,
  p_q      text default null,
  p_state  text default null,
  p_source text default null,
  p_from   date default null,
  p_to     date default null,
  p_offset integer default 0,
  p_limit  integer default 50
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  v_q      text := nullif(btrim(coalesce(p_q, '')), '');
  v_like   text;
  v_digits text;
  v_check  integer;
  v_limit  integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_rows   jsonb;
begin
  if not private.is_shop_member(p_shop) then
    raise exception 'Shop not found' using errcode = '42501';
  end if;
  if p_state is not null and p_state not in ('paid', 'unpaid', 'cancelled', 'refused', 'returned') then
    raise exception 'Unknown state' using errcode = '22023';
  end if;
  if v_q is not null then
    v_q := left(v_q, 80);
    v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    -- "12", "#12", "check 12" = a check number.
    if v_q ~* '^\s*(check\s*)?#?\s*[0-9]{1,9}\s*$' then
      v_check := regexp_replace(v_q, '\D', '', 'g')::integer;
    end if;
    v_digits := regexp_replace(v_q, '\D', '', 'g');
    v_digits := regexp_replace(regexp_replace(v_digits, '^961', ''), '^0', '');
    if char_length(v_digits) < 3 or v_q ~ '[^0-9 +()-]' then v_digits := null; end if;
  end if;

  with found as (
    -- Finished orders (never table rounds).
    select 'order' as kind, o.id, o.display_number, o.order_number as sort_no, o.created_at, o.stage_at, o.status, o.stage,
           o.source, o.method, o.payment_method, o.total, o.refund_owed, o.return_reason, c.name, c.phone,
           null::text as table_name, null::integer as rounds, null::text as paid_with
      from public.orders o
      left join public.customers c on c.id = o.customer_id
     where o.shop_id = p_shop
       and o.table_bill_id is null
       and (o.stage in ('delivered', 'picked_up', 'served', 'returned') or o.status in ('cancelled', 'refused'))
       and (p_state is null
            or (p_state = 'paid' and o.status = 'paid' and o.stage is distinct from 'returned')
            or (p_state = 'unpaid' and o.status in ('unconfirmed', 'pending') and o.stage is distinct from 'returned')
            or (p_state = 'cancelled' and o.status = 'cancelled' and o.stage is distinct from 'returned')
            or (p_state = 'refused' and o.status = 'refused' and o.stage is distinct from 'returned')
            or (p_state = 'returned' and o.stage = 'returned'))
       and (p_source is null or o.source = p_source)
       and (p_from is null or o.created_at >= (p_from::timestamp at time zone 'Asia/Beirut'))
       and (p_to is null or o.created_at < ((p_to + 1)::timestamp at time zone 'Asia/Beirut'))
       and (v_q is null
            or o.display_number ilike v_like
            or c.name ilike v_like
            or o.customer_email ilike v_like
            or (v_digits is not null and c.phone like '%' || v_digits || '%'))
    union all
    -- Closed / cancelled table bills (one row each).
    select 'bill', b.id, 'Check #' || b.check_number, b.check_number, b.opened_at, coalesce(b.closed_at, b.last_activity_at),
           case b.status when 'closed' then 'paid' else 'cancelled' end, null, 'table', 'dine_in', b.paid_with,
           coalesce(r.total, 0) + b.service_amount + case when b.tva_rate is not null and b.tva_included = false then b.service_tva else 0 end,
           null, null, r.name, r.phone, t.name, coalesce(r.rounds, 0), b.paid_with
      from public.table_bills b
      join public.shop_tables t on t.id = b.table_id
      left join lateral (
        select sum(o.total) filter (where o.status not in ('cancelled', 'refused')) as total,
               count(*)::integer as rounds,
               (array_agg(coalesce(c.name, o.guest_name) order by o.round_no) filter (where coalesce(c.name, o.guest_name) is not null))[1] as name,
               (array_agg(c.phone order by o.round_no) filter (where c.phone is not null))[1] as phone,
               bool_or(v_q is not null and (c.name ilike v_like or o.guest_name ilike v_like or o.customer_email ilike v_like
                                            or (v_digits is not null and c.phone like '%' || v_digits || '%'))) as hit
          from public.orders o
          left join public.customers c on c.id = o.customer_id
         where o.table_bill_id = b.id
      ) r on true
     where b.shop_id = p_shop
       and b.status in ('closed', 'cancelled')
       and b.merged_into is null
       and coalesce(r.rounds, 0) > 0
       and (p_state is null or (p_state = 'paid' and b.status = 'closed') or (p_state = 'cancelled' and b.status = 'cancelled'))
       and (p_source is null or p_source = 'table')
       and (p_from is null or b.opened_at >= (p_from::timestamp at time zone 'Asia/Beirut'))
       and (p_to is null or b.opened_at < ((p_to + 1)::timestamp at time zone 'Asia/Beirut'))
       and (v_q is null or b.check_number = v_check or t.name ilike v_like or coalesce(r.hit, false))
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.created_at desc, x.sort_no desc), '[]'::jsonb)
    into v_rows
    from (select * from found order by created_at desc, sort_no desc
           offset greatest(coalesce(p_offset, 0), 0) limit v_limit + 1) x;

  return jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(e.x order by e.n), '[]'::jsonb) from jsonb_array_elements(v_rows) with ordinality e(x, n) where e.n <= v_limit),
    'more', jsonb_array_length(v_rows) > v_limit);
end;
$$;
revoke all on function public.invoices_find(uuid, text, text, text, date, date, integer, integer) from public, anon;
grant execute on function public.invoices_find(uuid, text, text, text, date, date, integer, integer) to authenticated;
