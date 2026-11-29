-- =====================================================================
-- Step 10.3: "Directions" link for the shop page (Menu theme's
-- Call / Directions / WhatsApp buttons; Contact section).
-- An https:// link only (e.g. a Google Maps or Apple Maps link), max 500.
-- Owners change it in Settings → Shop info (RLS: owners only).
-- =====================================================================
alter table public.shops
  add column maps_url text,
  add constraint shops_maps_url_ok
    check (maps_url is null or (maps_url ~ '^https://' and private.is_safe_link(maps_url) and char_length(maps_url) <= 500));

grant update (maps_url) on public.shops to authenticated;
