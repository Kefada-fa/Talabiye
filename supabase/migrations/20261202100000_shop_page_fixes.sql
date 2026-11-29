-- =====================================================================
-- Step 10.3 fix round
--   1. Shops: shop type, shop page filters, working hours, address,
--      TikTok / X usernames, call number (landlines allowed), About photo.
--      Owners change them (RLS "Owners can update their shops").
--   2. Items: "New" badge mode — auto (New for 20 days after creation),
--      on, off. Items with the old "New" badge become "on".
--   3. Storage: shop-assets may hold "about-…" photos (owners only).
-- The map link (maps_url) keeps its generic https check here; the app
-- accepts only Google Maps / Waze links when saving, and hides older
-- links that aren't (the owner sees a notice), so nothing is cleared.
-- =====================================================================


-- =====================================================================
-- 1. SHOPS
-- =====================================================================
-- Shop page filters: [{"kind": "category"}, {"kind": "option", "name": "Size"}, …]
create function private.filters_ok(p jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select p is not null
     and jsonb_typeof(p) = 'array'
     and jsonb_array_length(p) <= 20
     and not exists (
       select 1 from jsonb_array_elements(p) f
       where jsonb_typeof(f) <> 'object'
          or (f ->> 'kind') is null
          or (f ->> 'kind') not in ('category', 'collection', 'option', 'brand', 'price', 'in_stock', 'on_sale')
          or exists (select 1 from jsonb_object_keys(f) k where k not in ('kind', 'name'))
          or ((f ->> 'kind') = 'option') <> (coalesce(jsonb_typeof(f -> 'name'), '') = 'string')
          or ((f ->> 'kind') = 'option' and (char_length(trim(f ->> 'name')) not between 1 and 50
                                             or private.has_html_tag(f ->> 'name')))
     )
     -- no filter twice
     and (select count(*) from jsonb_array_elements(p))
       = (select count(distinct (f ->> 'kind') || ':' || lower(coalesce(f ->> 'name', ''))) from jsonb_array_elements(p) f);
$$;

-- Working hours: {"mon": {"open": true, "from": "09:00", "to": "18:00"}, …, "sun": {"open": false}}
-- (any day may be left out = not given). "to" before "from" = past midnight.
create function private.hours_ok(p jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select p is null or (
    jsonb_typeof(p) = 'object'
    and not exists (select 1 from jsonb_object_keys(p) k where k not in ('mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'))
    and not exists (
      select 1 from jsonb_each(p) d
      where jsonb_typeof(d.value) <> 'object'
         or jsonb_typeof(d.value -> 'open') <> 'boolean'
         or exists (select 1 from jsonb_object_keys(d.value) k where k not in ('open', 'from', 'to'))
         or ((d.value ->> 'open')::boolean and (
               coalesce(d.value ->> 'from', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
            or coalesce(d.value ->> 'to', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
            or (d.value ->> 'from') = (d.value ->> 'to')))
    )
  );
$$;

revoke all on function private.filters_ok(jsonb), private.hours_ok(jsonb) from public, anon, authenticated;
grant execute on function private.filters_ok(jsonb), private.hours_ok(jsonb) to authenticated, service_role;

alter table public.shops
  add column shop_type        text not null default 'other'
                              check (shop_type in ('fashion', 'kids', 'beauty', 'perfume', 'jewellery', 'electronics',
                                                   'supplements', 'restaurant', 'sweets', 'gifts', 'home', 'toys', 'other')),
  add column filters          jsonb not null default '[{"kind": "category"}, {"kind": "collection"}]'::jsonb,
  add column hours            jsonb,
  add column address_text     jsonb,                               -- {en, ar, fr}
  add column tiktok           text check (tiktok ~ '^[A-Za-z0-9._]{2,24}$'),
  add column x_handle         text check (x_handle ~ '^[A-Za-z0-9_]{1,15}$'),
  add column call_number      text check (call_number ~ '^\+961[0-9]{7,8}$'),
  add column about_photo_path text,
  add constraint shops_filters_ok check (private.filters_ok(filters)),
  add constraint shops_hours_ok check (private.hours_ok(hours)),
  add constraint shops_address_ok check (private.is_localized(address_text, 300)),
  add constraint shops_about_photo_own
    check (about_photo_path is null
           or about_photo_path ~ ('^' || id::text || '/about-[A-Za-z0-9-]{1,64}\.(webp|jpg|png)$'));

-- Existing shops: Category + Collection + their own option types (in the
-- order they first appear), max 20 filters.
update public.shops s
   set filters = (
     select jsonb_agg(f order by o)
       from (
         select '{"kind": "category"}'::jsonb f, 0 o
         union all select '{"kind": "collection"}'::jsonb, 1
         union all
         select jsonb_build_object('kind', 'option', 'name', n), 2 + row_number() over (order by first_at)
           from (
             select min(trim(t.name)) n, min(t.created_at) first_at
               from public.product_option_types t
              where t.shop_id = s.id and char_length(trim(t.name)) between 1 and 50
              group by lower(trim(t.name))
           ) names
       ) x
      where o < 20
   );

grant update (shop_type, filters, hours, address_text, tiktok, x_handle, call_number, about_photo_path)
  on public.shops to authenticated;


-- =====================================================================
-- 2. ITEMS: the "New" badge
-- =====================================================================
alter table public.products
  add column new_mode text not null default 'auto' check (new_mode in ('auto', 'on', 'off'));

update public.products set new_mode = 'on', badge_type = null where badge_type = 'new';


-- =====================================================================
-- 3. STORAGE: About photo in shop-assets ("<shop>/about-…"), owners only
-- =====================================================================
create or replace function private.can_manage_shop_asset(p_name text)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_folder text := split_part(coalesce(p_name, ''), '/', 1);
begin
  if coalesce(p_name, '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(logo|share|section|about)-[A-Za-z0-9-]{1,64}\.(webp|jpg|png)$' then
    return false;
  end if;
  return private.is_shop_owner(v_folder::uuid);
end;
$$;
