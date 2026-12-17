-- Step 13.5: the customer's "Order confirmed" email (with the invoice PDF), through the SAME outbox as the shop's
-- new-order alerts.
--
--   * notification_outbox: new event 'order.confirmed' (to the customer), `next_attempt_at` (back-off) and `sends`
--     (each resend = a new send, so the email provider doesn't drop it as a duplicate).
--   * Trigger: ONE row when an order with an email becomes confirmed (website: unconfirmed → pending / paid) or is
--     saved by the shop already confirmed (insert as pending / paid). Never for table rounds.
--   * Back-off: a failed try waits 1 min, then 10, then 60; after the 4th try = failed. Done by the server-only
--     notification_failed() (p_final = give up at once); notification_sent() marks it sent and writes the history line "Invoice emailed to …".
--   * email_resend(order) (members, right email_resend): queues it again (to the order's CURRENT email).
--   * orders.email_status keeps following the shop's new-order alert only.

-- =====================================================================
-- 1. Outbox columns
-- =====================================================================
alter table public.notification_outbox drop constraint if exists notification_outbox_event_type_check;
alter table public.notification_outbox
  add constraint notification_outbox_event_type_check check (event_type in ('order.created', 'order.confirmed'));

alter table public.notification_outbox
  add column if not exists next_attempt_at timestamptz not null default now(),
  add column if not exists sends integer not null default 0 check (sends between 0 and 1000);

create index if not exists notification_outbox_next_idx
  on public.notification_outbox (next_attempt_at)
  where status in ('pending', 'sending');


-- =====================================================================
-- 2. claim_notifications: only rows that are due; up to 4 tries
-- =====================================================================
create or replace function public.claim_notifications(p_limit integer default 20)
returns setof public.notification_outbox
language sql security invoker set search_path = ''
as $$
  update public.notification_outbox o
     set status     = 'sending',
         attempts   = o.attempts + 1,
         claimed_at = now()
   where o.id in (
     select q.id
     from public.notification_outbox q
     where q.attempts < 4
       and ((q.status = 'pending' and q.next_attempt_at <= now())
            or (q.status = 'sending' and q.claimed_at < now() - interval '10 minutes'))
     order by q.next_attempt_at, q.created_at
     limit least(greatest(coalesce(p_limit, 20), 1), 100)
     for update skip locked
   )
  returning o.*;
$$;

revoke all on function public.claim_notifications(integer) from public, anon, authenticated;
grant execute on function public.claim_notifications(integer) to service_role;


-- =====================================================================
-- 3. Sent / failed (server only)
-- =====================================================================
create or replace function public.notification_sent(p_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  n public.notification_outbox;
begin
  update public.notification_outbox o
     set status = 'sent', sent_at = now(), last_error = null
   where o.id = p_id and o.status = 'sending'
  returning o.* into n;
  if not found then return; end if;
  if n.event_type = 'order.confirmed' and n.channel = 'email' then
    insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
    values (n.shop_id, n.order_id, left('Invoice emailed to ' || n.recipient, 1000), null, 'System');
  end if;
end;
$$;

create or replace function public.notification_failed(p_id uuid, p_error text, p_final boolean default false)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  -- 1st failure → again in 1 min, 2nd → 10 min, 3rd → 60 min, 4th = failed for good.
  -- p_final = no point trying again (the order was cancelled, the shop suspended…).
  update public.notification_outbox o
     set status = case when o.attempts >= 4 or coalesce(p_final, false) then 'failed' else 'pending' end,
         last_error = left(coalesce(nullif(trim(p_error), ''), 'unknown error'), 2000),
         next_attempt_at = now() + case o.attempts when 1 then interval '1 minute'
                                                   when 2 then interval '10 minutes'
                                                   else interval '60 minutes' end
   where o.id = p_id and o.status = 'sending';
end;
$$;

revoke all on function public.notification_sent(uuid) from public, anon, authenticated;
revoke all on function public.notification_failed(uuid, text, boolean) from public, anon, authenticated;
grant execute on function public.notification_sent(uuid) to service_role;
grant execute on function public.notification_failed(uuid, text, boolean) to service_role;


-- =====================================================================
-- 4. Trigger: queue the "Order confirmed" email
-- =====================================================================
create or replace function private.enqueue_order_confirmed()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.table_bill_id is not null or new.source = 'table' then return null; end if;
  if new.customer_email is null or trim(new.customer_email) = '' then return null; end if;
  if new.status not in ('pending', 'paid') then return null; end if;
  -- An update counts only the moment it leaves "unconfirmed" (confirm, Whish received, kitchen accept…).
  if tg_op = 'UPDATE' and old.status is distinct from 'unconfirmed' then return null; end if;
  insert into public.notification_outbox (shop_id, order_id, event_type, channel, recipient)
  values (new.shop_id, new.id, 'order.confirmed', 'email', lower(trim(new.customer_email)))
  on conflict do nothing;
  return null;
end;
$$;

revoke all on function private.enqueue_order_confirmed() from public, anon, authenticated;

drop trigger if exists orders_enqueue_order_confirmed on public.orders;
create trigger orders_enqueue_order_confirmed
  after insert or update of status on public.orders
  for each row execute function private.enqueue_order_confirmed();


-- =====================================================================
-- 5. orders.email_status = the shop's new-order alert only
-- =====================================================================
create or replace function private.sync_order_email_status()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.channel <> 'email' or new.event_type <> 'order.created' then
    return null;
  end if;
  update public.orders o
     set email_status = (
       select case
         when count(*) = 0 then 'none'
         when bool_or(n.status in ('pending', 'sending')) then 'pending'
         when bool_or(n.status = 'failed') then 'failed'
         else 'sent'
       end
       from public.notification_outbox n
       where n.order_id = new.order_id and n.channel = 'email' and n.event_type = 'order.created'
     )
   where o.id = new.order_id;
  return null;
end;
$$;


-- =====================================================================
-- 6. email_resend(order) — members (right email_resend)
-- =====================================================================
create or replace function public.email_resend(p_order uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  o public.orders;
  n public.notification_outbox;
  v_to text;
begin
  select * into o from public.orders where id = p_order;
  if not found or not private.is_shop_member(o.shop_id) then
    raise exception 'Not your order.' using errcode = '42501';
  end if;
  if not private.can(o.shop_id, 'email_resend') then
    raise exception 'right_missing: email_resend' using errcode = '42501';
  end if;
  if o.table_bill_id is not null or o.source = 'table' then
    raise exception 'Table rounds have no invoice email.' using errcode = '22023';
  end if;
  v_to := lower(trim(coalesce(o.customer_email, '')));
  if v_to = '' then
    raise exception 'This order has no email address.' using errcode = '22023';
  end if;
  if o.status = 'unconfirmed' then
    raise exception 'Confirm the order first: the email goes out when it is confirmed.' using errcode = '22023';
  end if;

  select * into n from public.notification_outbox
   where order_id = o.id and event_type = 'order.confirmed' and channel = 'email' and recipient = v_to
   for update;
  if found then
    if n.status in ('pending', 'sending') then
      raise exception 'The invoice email is already on its way.' using errcode = '22023';
    end if;
    if n.sent_at is not null and n.sent_at > now() - interval '1 minute' then
      raise exception 'The invoice email was just sent. Try again in a minute.' using errcode = '22023';
    end if;
    if n.sends >= 20 then
      raise exception 'This invoice was emailed too many times.' using errcode = '22023';
    end if;
    update public.notification_outbox
       set status = 'pending', attempts = 0, next_attempt_at = now(), last_error = null,
           claimed_at = null, sent_at = null, sends = sends + 1
     where id = n.id;
  else
    insert into public.notification_outbox (shop_id, order_id, event_type, channel, recipient, sends)
    values (o.shop_id, o.id, 'order.confirmed', 'email', v_to, 1);
  end if;

  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (o.shop_id, o.id, left('Invoice email resent to ' || v_to || ' by ' || private.member_name(), 1000),
          (select auth.uid()), private.actor_label());
  return jsonb_build_object('ok', true, 'to', v_to);
end;
$$;

revoke all on function public.email_resend(uuid) from public, anon;
grant execute on function public.email_resend(uuid) to authenticated;
