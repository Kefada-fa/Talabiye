-- =====================================================================
-- "Book a table" button (restaurant shops): one owner switch, off by default.
--
-- The button opens a small form on the shop page and sends the request to
-- the shop on WhatsApp (wa.me link with a prepared message). Nothing about
-- the booking is saved here — only this switch.
--
-- Reading: like the other restaurant switches (the public reads the
-- settings of active shops, members read their own). Changing: owners only
-- (the existing "Owners can change their restaurant settings" policy +
-- this column grant).
-- =====================================================================

alter table public.shop_restaurant_settings
  add column book_button_on boolean not null default false;

grant update (book_button_on) on public.shop_restaurant_settings to authenticated;
