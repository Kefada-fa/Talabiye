-- Step 13 Part 1: the shop's invoice.
--   shops.invoice_policy      {en, ar, fr} "Return & exchange policy" box (null = built from the exchange days)
--   shops.invoice_show_codes  item codes under the item name (default on)
--   (the tagline under the shop name = the existing shops.tagline)
--   Rights: every invoice action has its own name in the ONE helper private.can (= lib/backoffice/rights.ts):
--   invoice_settings_view, invoice_settings_edit, invoice_share, invoice_print, invoice_download, email_resend.
--   For now invoice_settings_edit = owners (like the rest of Settings); the others = every member.

alter table public.shops
  add column invoice_policy     jsonb,
  add column invoice_show_codes boolean not null default true;
alter table public.shops
  add constraint shops_invoice_policy_ok check (private.is_localized(invoice_policy, 600));
grant update (invoice_policy, invoice_show_codes) on public.shops to authenticated;

create or replace function private.can(p_shop uuid, p_action text)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_action is null or p_action not in ('create_order', 'edit_order', 'change_price', 'give_discount',
                                          'change_delivery_fee', 'exchange', 'refund',
                                          'invoice_settings_view', 'invoice_settings_edit', 'invoice_share',
                                          'invoice_print', 'invoice_download', 'email_resend') then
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
