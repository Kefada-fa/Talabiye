-- Step 13.4: packing slips get their OWN right name in the one rights helper (private.can = lib/backoffice/rights.ts):
--   packing_print — every member for now (an owner setting per shop later decides, inside can()).

create or replace function private.can(p_shop uuid, p_action text)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_action is null or p_action not in ('create_order', 'edit_order', 'change_price', 'give_discount',
                                          'change_delivery_fee', 'exchange', 'refund',
                                          'invoice_settings_view', 'invoice_settings_edit', 'invoice_share',
                                          'invoice_print', 'invoice_download', 'email_resend',
                                          'packing_print') then
    raise exception 'Unknown action %', p_action using errcode = '22023';
  end if;
  if p_shop is null or not private.is_shop_member(p_shop) then return false; end if;
  -- Temporary rule (an owner setting per shop later): prices, discounts and delivery fees = owners.
  -- invoice_settings_edit follows the rest of Settings (owners edit, members view).
  if p_action in ('change_price', 'give_discount', 'change_delivery_fee', 'invoice_settings_edit') then
    return private.is_shop_owner(p_shop);
  end if;
  return true;
end;
$$;


revoke all on function private.can(uuid, text) from public, anon, authenticated;
