-- Step 13.1 follow-up: the invoice policy box starts from the shop's own return & exchange policy text (up to 1000)
-- + the exchange days line, so an owner's edited version may be up to 1200 characters.
alter table public.shops drop constraint shops_invoice_policy_ok;
alter table public.shops
  add constraint shops_invoice_policy_ok check (private.is_localized(invoice_policy, 1200));
