-- Step 12 Part 6 = the Invoices tab: FINISHED orders only (open orders live on the Live board).
-- Finished = delivered / picked up / served / returned, or cancelled / refused. Table rounds are not invoices
-- (their bill is), so they are left out.
-- invoices_find(shop, search, state, source, from, to, offset, limit) (members, security INVOKER = RLS):
--   * search: an order number ("0012", "MEND-0012"), a customer name or email, or a phone ("03 123 456",
--     "+961 3 123456", "3123456": digits only, without 961 / the leading 0);
--   * state: paid | unpaid (done but not paid yet, e.g. cash still with the delivery company) | cancelled |
--     refused | returned; source: website | whatsapp | instagram | phone | other | counter;
--   * from / to = days in Asia/Beirut (the day the order was placed), both included;
--   * newest first; {rows: [...], more: true/false}. Max 100 a page.
-- Mirrors: lib/orders/invoices.ts (finished / state rules, unit-tested).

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
    v_digits := regexp_replace(v_q, '\D', '', 'g');
    v_digits := regexp_replace(regexp_replace(v_digits, '^961', ''), '^0', '');
    if char_length(v_digits) < 3 or v_q ~ '[^0-9 +()-]' then v_digits := null; end if;
  end if;

  select coalesce(jsonb_agg(r order by r.created_at desc, r.order_number desc), '[]'::jsonb)
    into v_rows
    from (
      select o.id, o.display_number, o.order_number, o.created_at, o.stage_at, o.status, o.stage, o.source, o.method,
             o.payment_method, o.total, o.refund_owed, o.return_reason, c.name, c.phone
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
       order by o.created_at desc, o.order_number desc
       offset greatest(coalesce(p_offset, 0), 0)
       limit v_limit + 1
    ) r;

  return jsonb_build_object(
    'rows', (select coalesce(jsonb_agg(e.x order by e.n), '[]'::jsonb) from jsonb_array_elements(v_rows) with ordinality e(x, n) where e.n <= v_limit),
    'more', jsonb_array_length(v_rows) > v_limit);
end;
$$;
revoke all on function public.invoices_find(uuid, text, text, text, date, date, integer, integer) from public, anon;
grant execute on function public.invoices_find(uuid, text, text, text, date, date, integer, integer) to authenticated;

create index if not exists orders_finished_idx on public.orders (shop_id, created_at desc)
  where table_bill_id is null and (stage in ('delivered', 'picked_up', 'served', 'returned') or status in ('cancelled', 'refused'));
