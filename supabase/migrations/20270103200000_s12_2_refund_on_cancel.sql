-- S12-2 #1: money already received comes back as "Refund owed" when an order ends without being delivered.
--   Cancelled, refused or returned → refund_owed = what the shop HOLDS for this order:
--     paid order          → total + any refund already owed (an edit took it down) — refunds already SENT are out of it
--     not paid (pending)  → paid_amount (paid before an edit raised the total, e.g. on Whish)
--                           + a paid deposit when CANCELLED by the shop.
--   A paid deposit stays with the shop when the CUSTOMER refused / the parcel came back (deposit_kept, Step 11 B2 rule).
--   One history line "Refund owed $X (money already received)". The Refund box (Whish) then works as for any order.
-- Every DELETE / UPDATE has a WHERE.

create function private.refund_on_end()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_dep  numeric := case when old.deposit_status = 'paid' then coalesce(old.deposit_amount, 0) else 0 end;
  v_held numeric;
  v_ends boolean := (new.status in ('cancelled', 'refused') and old.status not in ('cancelled', 'refused'))
                    or (new.stage = 'returned' and old.stage is distinct from 'returned');
begin
  if not v_ends or new.table_bill_id is not null then return new; end if;
  if old.status = 'paid' then
    v_held := old.total + coalesce(old.refund_owed, 0);
  else
    v_held := coalesce(old.paid_amount, 0) + case when new.status = 'cancelled' and new.stage is distinct from 'returned' then v_dep else 0 end;
    -- The customer refused / it came back: a paid deposit stays with the shop.
    if v_dep > 0 and not (new.status = 'cancelled' and new.stage is distinct from 'returned') and new.deposit_kept is null then
      new.deposit_kept := v_dep;
    end if;
  end if;
  v_held := round(greatest(v_held, 0), 2);
  if v_held > coalesce(new.refund_owed, 0) then
    new.refund_owed := v_held;
    new.paid_amount := null;
    insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
    values (new.shop_id, new.id, 'Refund owed $' || to_char(v_held, 'FM999990.00') || ' (money already received)',
            (select auth.uid()), private.actor_label());
  end if;
  return new;
end;
$$;
revoke all on function private.refund_on_end() from public, anon, authenticated;

create trigger orders_refund_on_end
  before update of status, stage on public.orders
  for each row execute function private.refund_on_end();

-- Orders that ended BEFORE this fix with money received after an edit (e.g. GLOD-0023): owe it back now.
insert into public.order_history (shop_id, order_id, text, actor_label)
select o.shop_id, o.id, 'Refund owed $' || to_char(o.paid_amount, 'FM999990.00') || ' (money already received)', 'System'
  from public.orders o
 where (o.status in ('cancelled', 'refused') or o.stage = 'returned') and o.paid_amount > 0 and o.refund_owed is null
   and o.table_bill_id is null;
update public.orders o
   set refund_owed = o.paid_amount, paid_amount = null
 where (o.status in ('cancelled', 'refused') or o.stage = 'returned') and o.paid_amount > 0 and o.refund_owed is null
   and o.table_bill_id is null;
