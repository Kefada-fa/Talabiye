-- Step 13.5 fix: "+ New order" saves the order first and adds its email a moment later (order_create →
-- private.set_order_email), so the "Order confirmed" email was never queued. The trigger now also fires when an
-- email is ADDED to a confirmed order in the same save (created in this transaction). An email added or corrected
-- later never sends by itself (use "Resend invoice email").

create or replace function private.enqueue_order_confirmed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.table_bill_id is not null or new.source = 'table' then return null; end if;
  if new.customer_email is null or trim(new.customer_email) = '' then return null; end if;
  if new.status not in ('pending', 'paid') then return null; end if;
  if tg_op = 'UPDATE' then
    -- Leaving "unconfirmed" (confirm, Whish received, kitchen accept…)…
    if old.status is distinct from 'unconfirmed' then
      -- …or the email added while the shop saves the order (same transaction).
      if not (coalesce(trim(old.customer_email), '') = '' and new.created_at >= now()) then return null; end if;
    end if;
  end if;
  insert into public.notification_outbox (shop_id, order_id, event_type, channel, recipient)
  values (new.shop_id, new.id, 'order.confirmed', 'email', lower(trim(new.customer_email)))
  on conflict do nothing;
  return null;
end;
$$;

revoke all on function private.enqueue_order_confirmed() from public, anon, authenticated;

drop trigger if exists orders_enqueue_order_confirmed on public.orders;
create trigger orders_enqueue_order_confirmed
  after insert or update of status, customer_email on public.orders
  for each row execute function private.enqueue_order_confirmed();
