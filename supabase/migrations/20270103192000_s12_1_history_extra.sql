-- S12-1 #9: an edit that raises a PAID order writes "Waiting for the extra $18.00" (not "Reopened for editing");
-- other paid → pending moves (an undone company collection) say "Payment undone".

create or replace function private.write_order_history()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_text  text;
  v_label text;
begin
  if tg_op = 'INSERT' then
    v_text := case when new.source in ('website', 'table') then 'Order placed on the website' else 'Order created' end;
  elsif new.status is distinct from old.status then
    v_text := case new.status
      when 'pending'   then case
                             -- An edit raised a paid order: say what is still to come (paid_amount = what was paid before).
                             when old.status = 'paid' and new.paid_amount is not null then
                               'Waiting for the extra $' || to_char(greatest(0, new.total - new.paid_amount
                                 - case when new.deposit_status = 'paid' then coalesce(new.deposit_amount, 0) else 0 end), 'FM999990.00')
                             when old.status = 'paid' then 'Payment undone'
                             else 'Order confirmed' end
      when 'paid'      then 'Marked as paid'
      when 'cancelled' then 'Cancelled: ' || coalesce(new.cancel_reason, '')
      when 'refused'   then 'Marked as refused (customer refused the delivery)'
      else 'Status changed to ' || new.status
    end;
  else
    return null;
  end if;

  v_label := case
    when v_uid is not null then 'Shop'
    when tg_op = 'INSERT' and new.source in ('website', 'table') then 'Customer'
    else 'System'
  end;

  insert into public.order_history (shop_id, order_id, text, actor_user_id, actor_label)
  values (new.shop_id, new.id, v_text, v_uid, v_label);
  return null;
end;
$$;

