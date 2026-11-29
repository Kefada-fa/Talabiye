-- =====================================================================
-- Step 10.1: storefront data.
-- Run once, after 20261128200000_photo_focus.sql.
--
--   1. Plain-text + translation helpers (languages en / ar / fr).
--   2. Shops: theme, palette settings, page sections, floating WhatsApp,
--      LBP display, landmark, About / Contact, gift options, delivery /
--      pickup day, languages, translations.
--   3. Items: details rows, "In the box", badge, related items, sale end
--      date, video (upload or Instagram / TikTok / YouTube link),
--      translations. Option values: swatch colour.
--   4. Orders: gift wrap, gift message, delivery / pickup day, landmark,
--      the customer's language.
--   5. Page sections: saved only by owners, through save_shop_sections()
--      (safe links, own photos/videos only, plain text, known types).
--   6. Storage: section photos in "shop-assets"; new bucket "shop-media"
--      for videos (hero = owners, items = members).
--   7. plan_limits.max_videos (null = no limit) — for plans later.
--   8. shop_best_sellers(): which items sell most (never the numbers).
--   9. save_product(): the new item fields + swatches.
--  10. place_order(): gift options, day, landmark, language, sale end date.
--
-- LANGUAGES: existing text columns hold the shop's DEFAULT language; each
-- table's "translations" column holds the other languages, e.g.
--   {"ar": {"name": "…", "description": "…"}, "fr": {…}, "_auto": {"ar": ["name"]}}
-- ("_auto" is kept for a future auto-translate: which fields were machine
-- translated). New owner texts are stored directly as {"en": …, "ar": …, "fr": …}.
-- One helper in the app (lib/i18n/owner-text.ts) reads both shapes with
-- the fallback to the default language.
-- =====================================================================


-- =====================================================================
-- 1. HELPERS
-- =====================================================================
-- Looks like an HTML tag? ("<script", "<img", "</div>", "<!--"). Normal
-- texts like "<3" or "Orders < $10" are fine. Texts are always shown as
-- text (escaped), never as HTML — this is a second safety net.
create function private.has_html_tag(p text)
returns boolean
language sql immutable set search_path = ''
as $$ select coalesce(p ~ '<\s*/?\s*[A-Za-z!]', false) $$;

-- Every text anywhere inside a JSON value is plain text.
create function private.is_plain_json(p jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select p is null or coalesce(bool_and(not private.has_html_tag(v #>> '{}')), true)
  from jsonb_path_query(p, 'lax $.**') as v
  where jsonb_typeof(v) = 'string';
$$;

-- A text in several languages: {"en": "…", "ar": "…", "fr": "…"} (any of
-- them), each 0..max characters, plain text.
create function private.is_localized(p jsonb, p_max integer)
returns boolean
language sql immutable set search_path = ''
as $$
  select p is null or (
    jsonb_typeof(p) = 'object'
    and not exists (
      select 1 from jsonb_each(p) e
      where e.key not in ('en', 'ar', 'fr')
         or jsonb_typeof(e.value) <> 'string'
         or char_length(e.value #>> '{}') > p_max
         or private.has_html_tag(e.value #>> '{}')
    )
  );
$$;

-- A table's translations column (see the top of this file).
create function private.is_valid_translations(p jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select p is not null
     and jsonb_typeof(p) = 'object'
     and pg_column_size(p) <= 60000
     and private.is_plain_json(p)
     and not exists (
       select 1 from jsonb_each(p) e
       where e.key not in ('en', 'ar', 'fr', '_auto') or jsonb_typeof(e.value) <> 'object'
     );
$$;

-- A safe link: an internal shop path ("/…", not "//…") or an https:// URL.
create function private.is_safe_link(p text)
returns boolean
language sql immutable set search_path = ''
as $$
  select p is not null
     and char_length(p) <= 500
     and p !~ '[[:space:]<>"\\]'
     and (p ~ '^/([^/]|$)' or p ~* '^https://[A-Za-z0-9.-]+\.[A-Za-z]{2,}(/|\?|#|$)');
$$;

-- Product video links: Instagram, TikTok or YouTube only (https).
create function private.is_video_link(p text)
returns boolean
language sql immutable set search_path = ''
as $$
  select p is not null and char_length(p) <= 300 and p ~* (
    '^https://(www\.|m\.)?('
    || 'instagram\.com/(reel|reels|p)/[A-Za-z0-9_-]{5,40}/?'
    || '|tiktok\.com/@[A-Za-z0-9._]{1,40}/video/[0-9]{5,25}'
    || '|vm\.tiktok\.com/[A-Za-z0-9]{5,20}/?'
    || '|youtube\.com/(watch\?v=[A-Za-z0-9_-]{11}|shorts/[A-Za-z0-9_-]{11})'
    || '|youtu\.be/[A-Za-z0-9_-]{11}'
    || ')([?&][A-Za-z0-9_=&.%-]{0,100})?$'
  );
$$;


-- =====================================================================
-- 2. SHOPS
-- =====================================================================
alter table public.shops
  add column theme              text not null default 'atelier'
                                check (theme in ('atelier', 'glow', 'pulse', 'menu', 'bloom')),
  add column theme_settings     jsonb not null default '{}'::jsonb,   -- palette, light/dark, custom colours (10.2)
  add column sections           jsonb,                                -- null = the theme's default sections
  add column whatsapp_float_on  boolean not null default true,
  add column lbp_on             boolean not null default false,
  add column lbp_rate           numeric(12,2),
  add column landmark_on        boolean not null default false,
  add column about_text         jsonb,                                -- {en, ar, fr}
  add column contact_text       jsonb,                                -- {en, ar, fr}
  add column gift_wrap_on       boolean not null default false,
  add column gift_wrap_price    numeric(10,2) not null default 0,     -- 0 = free
  add column gift_wrap_label    jsonb,                                -- {en, ar, fr}; empty = "Gift wrap"
  add column gift_message_on    boolean not null default false,
  add column day_choice_on      boolean not null default false,       -- delivery / pickup day
  add column day_today_until    smallint default 14,                  -- "today" until this hour (Beirut); null = never today
  add column day_max_ahead      smallint not null default 7,
  add column languages          text[] not null default '{en}',
  add column default_language   text not null default 'en',
  add column translations       jsonb not null default '{}'::jsonb,
  add constraint shops_theme_settings_ok
    check (jsonb_typeof(theme_settings) = 'object' and pg_column_size(theme_settings) <= 4000
           and private.is_plain_json(theme_settings)),
  add constraint shops_sections_shape
    check (sections is null or (jsonb_typeof(sections) = 'array' and pg_column_size(sections) <= 120000)),
  add constraint shops_lbp_rate_range check (lbp_rate > 0 and lbp_rate <= 10000000),
  add constraint shops_lbp_needs_rate check (not lbp_on or lbp_rate is not null),
  add constraint shops_about_ok check (private.is_localized(about_text, 2000)),
  add constraint shops_contact_ok check (private.is_localized(contact_text, 1000)),
  add constraint shops_gift_wrap_price_range check (gift_wrap_price between 0 and 1000),
  add constraint shops_gift_wrap_label_ok check (private.is_localized(gift_wrap_label, 40)),
  add constraint shops_day_today_range check (day_today_until between 0 and 24),
  add constraint shops_day_max_range check (day_max_ahead between 1 and 60),
  add constraint shops_languages_ok
    check (cardinality(languages) between 1 and 3 and languages <@ array['en', 'ar', 'fr']),
  add constraint shops_default_language_offered check (default_language = any (languages)),
  add constraint shops_translations_ok check (private.is_valid_translations(translations));

-- Owners change these directly (RLS: owners only). Sections: only via
-- save_shop_sections() below.
grant update (theme, theme_settings, whatsapp_float_on, lbp_on, lbp_rate, landmark_on,
              about_text, contact_text, gift_wrap_on, gift_wrap_price, gift_wrap_label,
              gift_message_on, day_choice_on, day_today_until, day_max_ahead,
              languages, default_language, translations)
  on public.shops to authenticated;

alter table public.shop_private_settings
  add column translations jsonb not null default '{}'::jsonb,
  add constraint shop_private_settings_translations_ok check (private.is_valid_translations(translations));
grant update (translations) on public.shop_private_settings to authenticated;

alter table public.shop_catalog_labels
  add column translations jsonb not null default '{}'::jsonb,
  add constraint shop_catalog_labels_translations_ok check (private.is_valid_translations(translations));
grant update (translations) on public.shop_catalog_labels to authenticated;


-- =====================================================================
-- 3. ITEMS + OPTIONS
-- =====================================================================
-- Details rows: [{"label": {en…}, "value": {en…}}] (max 20).
create function private.is_valid_details(p jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select jsonb_typeof(p) = 'array'
     and jsonb_array_length(p) <= 20
     and not exists (
       select 1 from jsonb_array_elements(p) r
       where jsonb_typeof(r) <> 'object'
          or not private.is_localized(r -> 'label', 40) or not private.is_localized(r -> 'value', 300)
          or r -> 'label' is null or r -> 'value' is null
     );
$$;

-- "In the box": [{en…}, …] (max 20, each max 80 characters).
create function private.is_valid_box(p jsonb)
returns boolean
language sql immutable set search_path = ''
as $$
  select jsonb_typeof(p) = 'array'
     and jsonb_array_length(p) <= 20
     and not exists (
       select 1 from jsonb_array_elements(p) r
       where jsonb_typeof(r) <> 'object' or not private.is_localized(r, 80)
     );
$$;

alter table public.products
  add column details        jsonb not null default '[]'::jsonb,
  add column in_the_box     jsonb not null default '[]'::jsonb,
  add column badge_type     text check (badge_type in ('new', 'bestseller', 'custom')),
  add column badge_text     jsonb,                               -- custom badge, {en…} max 20
  add column related_mode   text not null default 'collection'
                            check (related_mode in ('none', 'collection', 'picked')),
  add column related_ids    uuid[] not null default '{}',
  add column sale_ends_at   timestamptz,                         -- after it, the sale price stops everywhere
  add column video_kind     text check (video_kind in ('upload', 'link')),
  add column video_path     text,                                -- shop-media: "<shop>/items/<product>/<uuid>.mp4"
  add column video_url      text,                                -- Instagram / TikTok / YouTube
  add column video_poster   text,                                -- shop-media image; null = the first photo
  add column video_duration numeric(5,2),
  add column video_position smallint not null default 1,         -- place in the gallery (0 = first)
  add column translations   jsonb not null default '{}'::jsonb,
  add constraint products_details_ok check (private.is_valid_details(details)),
  add constraint products_box_ok check (private.is_valid_box(in_the_box)),
  add constraint products_badge_text_ok check (private.is_localized(badge_text, 20)),
  add constraint products_custom_badge_needs_text check (badge_type is distinct from 'custom' or badge_text is not null),
  add constraint products_related_max check (cardinality(related_ids) <= 8),
  add constraint products_video_position_range check (video_position between 0 and 10),
  add constraint products_video_upload
    check (video_kind is distinct from 'upload'
           or (video_path is not null and video_url is null
               and video_duration > 0 and video_duration <= 30.5
               and video_path ~ '^[0-9a-f-]{36}/items/[0-9a-f-]{36}/[A-Za-z0-9-]{1,64}\.(mp4|mov|webm)$'
               and split_part(video_path, '/', 1) = shop_id::text
               and split_part(video_path, '/', 3) = id::text)),
  add constraint products_video_link
    check (video_kind is distinct from 'link'
           or (video_url is not null and video_path is null and private.is_video_link(video_url))),
  add constraint products_video_none
    check (video_kind is not null or (video_path is null and video_url is null)),
  add constraint products_video_poster_own
    check (video_poster is null
           or (video_poster ~ '^[0-9a-f-]{36}/items/[0-9a-f-]{36}/[A-Za-z0-9-]{1,64}\.(jpg|webp|png)$'
               and split_part(video_poster, '/', 1) = shop_id::text
               and split_part(video_poster, '/', 3) = id::text)),
  add constraint products_translations_ok check (private.is_valid_translations(translations));

alter table public.product_option_values
  add column swatch       text check (swatch ~ '^#[0-9A-Fa-f]{6}$'),   -- colour dot / shade finder
  add column translations jsonb not null default '{}'::jsonb,
  add constraint product_option_values_translations_ok check (private.is_valid_translations(translations));

alter table public.product_option_types
  add column translations jsonb not null default '{}'::jsonb,
  add constraint product_option_types_translations_ok check (private.is_valid_translations(translations));

-- Videos per shop by plan (null = no limit). Platform setting.
alter table public.plan_limits
  add column max_videos integer check (max_videos >= 0);

create function private.check_video_limit()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_max integer;
begin
  if new.video_kind is null or (tg_op = 'UPDATE' and old.video_kind is not null) then
    return new;
  end if;
  select l.max_videos into v_max
  from public.shops s join public.plan_limits l on l.plan = s.plan
  where s.id = new.shop_id;
  if v_max is not null and (select count(*) from public.products p
                            where p.shop_id = new.shop_id and p.video_kind is not null and p.id <> new.id) >= v_max then
    raise exception 'Your plan allows % videos. Remove a video from another item first.', v_max using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger products_video_limit
  before insert or update of video_kind on public.products
  for each row execute function private.check_video_limit();


-- =====================================================================
-- 4. ORDERS
-- =====================================================================
alter table public.orders
  add column gift_wrap          boolean not null default false,
  add column gift_message       text check (char_length(gift_message) between 1 and 140),
  add column fulfil_date        date,                          -- delivery / pickup day chosen by the customer
  add column landmark           text check (char_length(landmark) between 1 and 120),
  add column customer_language  text not null default 'en' check (customer_language in ('en', 'ar', 'fr'));


-- =====================================================================
-- 5. PAGE SECTIONS (owners, through this function only)
-- =====================================================================
-- What's wrong with a sections list (null = all good). Checked again in
-- the app with more detail per section type.
--   * max 30 sections, unique ids, known types, plain text everywhere
--   * keys ending in "link" / "href": safe links only
--   * keys ending in "photo" / "poster" / "image": this shop's own
--     "shop-assets" folder (section-…)
--   * keys ending in "video": this shop's own "shop-media" hero folder
--   * review_id: an APPROVED review of this shop
create function private.sections_problem(p_shop_id uuid, p jsonb)
returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_obj   jsonb;
  v_pair  record;
  v_shop  text := p_shop_id::text;
begin
  if p is null then
    return null;
  end if;
  if jsonb_typeof(p) <> 'array' then
    return 'Sections must be a list';
  end if;
  if jsonb_array_length(p) > 30 then
    return 'A shop page can have at most 30 sections';
  end if;
  if pg_column_size(p) > 120000 then
    return 'The shop page is too big';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p) s
    where jsonb_typeof(s) <> 'object'
       or jsonb_typeof(s -> 'id') <> 'string' or (s ->> 'id') !~ '^[a-z0-9-]{1,40}$'
       or jsonb_typeof(s -> 'visible') <> 'boolean'
       or jsonb_typeof(s -> 'content') <> 'object'
       or (s ->> 'type') not in ('announcement', 'highlights', 'hero', 'category_tiles', 'product_row',
                                 'lookbook', 'promo_banner', 'occasions', 'shade_finder', 'flash_deal',
                                 'steps', 'trust_badges', 'review_highlight', 'about', 'contact',
                                 'footer_links')
  ) then
    return 'Unknown or broken section';
  end if;
  if (select count(distinct s ->> 'id') from jsonb_array_elements(p) s) <> jsonb_array_length(p) then
    return 'Two sections have the same id';
  end if;
  if not private.is_plain_json(p) then
    return 'Texts can''t contain HTML';
  end if;

  for v_obj in select v from jsonb_path_query(p, 'lax $.**') v where jsonb_typeof(v) = 'object' loop
    for v_pair in select key, value from jsonb_each(v_obj) loop
      if v_pair.key ~* '(link|href)$' and jsonb_typeof(v_pair.value) = 'string' and (v_pair.value #>> '{}') <> '' then
        if not private.is_safe_link(v_pair.value #>> '{}') then
          return 'Links must be a page of your shop or start with https://';
        end if;
      elsif v_pair.key ~* '(photo|poster|image)$' and jsonb_typeof(v_pair.value) = 'string' and (v_pair.value #>> '{}') <> '' then
        if (v_pair.value #>> '{}') !~ ('^' || v_shop || '/section-[A-Za-z0-9-]{1,64}\.(webp|jpg|png)$') then
          return 'Photos must be uploaded to your own shop';
        end if;
      elsif v_pair.key ~* 'video$' and jsonb_typeof(v_pair.value) = 'string' and (v_pair.value #>> '{}') <> '' then
        if (v_pair.value #>> '{}') !~ ('^' || v_shop || '/hero/[A-Za-z0-9-]{1,64}\.(mp4|webm)$') then
          return 'Videos must be uploaded to your own shop';
        end if;
      elsif v_pair.key = 'review_id' and jsonb_typeof(v_pair.value) = 'string' then
        if not exists (select 1 from public.product_reviews r
                       where r.id::text = (v_pair.value #>> '{}') and r.shop_id = p_shop_id and r.status = 'approved') then
          return 'Only approved reviews of your shop can be shown';
        end if;
      end if;
    end loop;
  end loop;
  return null;
end;
$$;

create function public.save_shop_sections(p_shop_id uuid, p_sections jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_problem text;
begin
  if p_shop_id is null or not private.is_shop_owner(p_shop_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  v_problem := private.sections_problem(p_shop_id, p_sections);
  if v_problem is not null then
    raise exception '%', v_problem using errcode = '23514';
  end if;
  update public.shops set sections = p_sections where id = p_shop_id;
end;
$$;


-- =====================================================================
-- 6. STORAGE
-- =====================================================================
-- shop-assets: logo, share image, and now section photos ("section-…").
create or replace function private.can_manage_shop_asset(p_name text)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_folder text := split_part(coalesce(p_name, ''), '/', 1);
begin
  if coalesce(p_name, '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(logo|share|section)-[A-Za-z0-9-]{1,64}\.(webp|jpg|png)$' then
    return false;
  end if;
  return private.is_shop_owner(v_folder::uuid);
end;
$$;

-- shop-media: videos (and their poster frames). Public read, max 15 MB.
--   "<shop>/hero/<name>.mp4|webm"                    → OWNERS (hero video, 8 MB checked by the app)
--   "<shop>/items/<product>/<name>.mp4|mov|webm|jpg|webp|png" → MEMBERS, item of that shop
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('shop-media', 'shop-media', true, 15728640,
        array['video/mp4', 'video/quicktime', 'video/webm', 'image/jpeg', 'image/webp', 'image/png'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create function private.can_manage_shop_media(p_name text)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_uuid constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  v_shop text := split_part(coalesce(p_name, ''), '/', 1);
begin
  if coalesce(p_name, '') ~ ('^' || v_uuid || '/hero/[A-Za-z0-9-]{1,64}\.(mp4|webm)$') then
    return private.is_shop_owner(v_shop::uuid);
  end if;
  if coalesce(p_name, '') ~ ('^' || v_uuid || '/items/' || v_uuid || '/[A-Za-z0-9-]{1,64}\.(mp4|mov|webm|jpg|webp|png)$') then
    return private.is_shop_member(v_shop::uuid)
       and exists (select 1 from public.products p
                   where p.id = split_part(p_name, '/', 3)::uuid and p.shop_id = v_shop::uuid);
  end if;
  return false;
end;
$$;

create policy "Members can view their shop media files"
  on storage.objects for select to authenticated
  using (bucket_id = 'shop-media' and private.can_manage_shop_media(name));
create policy "Members can upload shop media"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'shop-media' and private.can_manage_shop_media(name));
create policy "Members can replace shop media"
  on storage.objects for update to authenticated
  using (bucket_id = 'shop-media' and private.can_manage_shop_media(name))
  with check (bucket_id = 'shop-media' and private.can_manage_shop_media(name));
create policy "Members can delete shop media"
  on storage.objects for delete to authenticated
  using (bucket_id = 'shop-media' and private.can_manage_shop_media(name));


-- =====================================================================
-- 8. BEST SELLERS (public: which items, never how many)
-- =====================================================================
create function public.shop_best_sellers(p_shop_id uuid, p_limit integer default 12)
returns table (product_id uuid)
language sql stable security definer set search_path = ''
as $$
  select oi.product_id
  from public.order_items oi
  join public.orders o on o.id = oi.order_id
  join public.products p on p.id = oi.product_id
  join public.shops s on s.id = o.shop_id
  where o.shop_id = p_shop_id
    and s.is_active and p.is_active
    and o.status in ('pending', 'paid')
    and o.created_at >= now() - interval '90 days'
  group by oi.product_id
  order by sum(oi.quantity) desc, oi.product_id
  limit least(greatest(coalesce(p_limit, 12), 1), 50);
$$;


-- =====================================================================
-- Function permissions
-- =====================================================================
revoke all on function private.has_html_tag(text) from public, anon, authenticated;
revoke all on function private.is_plain_json(jsonb) from public, anon, authenticated;
revoke all on function private.is_localized(jsonb, integer) from public, anon, authenticated;
revoke all on function private.is_valid_translations(jsonb) from public, anon, authenticated;
revoke all on function private.is_safe_link(text) from public, anon, authenticated;
revoke all on function private.is_video_link(text) from public, anon, authenticated;
revoke all on function private.is_valid_details(jsonb) from public, anon, authenticated;
revoke all on function private.is_valid_box(jsonb) from public, anon, authenticated;
-- (used by table checks: logged-in users write these tables)
grant execute on function private.has_html_tag(text), private.is_plain_json(jsonb),
  private.is_localized(jsonb, integer), private.is_valid_translations(jsonb),
  private.is_safe_link(text), private.is_video_link(text),
  private.is_valid_details(jsonb), private.is_valid_box(jsonb)
  to authenticated, service_role;

revoke all on function private.check_video_limit() from public, anon, authenticated;
revoke all on function private.sections_problem(uuid, jsonb) from public, anon, authenticated;
revoke all on function private.can_manage_shop_media(text) from public, anon, authenticated;
grant execute on function private.can_manage_shop_media(text) to authenticated;

revoke all on function public.save_shop_sections(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.save_shop_sections(uuid, jsonb) to authenticated, service_role;
revoke all on function public.shop_best_sellers(uuid, integer) from public, anon, authenticated;
grant execute on function public.shop_best_sellers(uuid, integer) to anon, authenticated, service_role;


-- =====================================================================
-- 9 + 10: save_product() and place_order() (below, generated from their
-- previous versions with only the new parts added)
-- =====================================================================

-- ---------------------------------------------------------------------
-- 9. save_product(): + details, In the box, badge, related items, sale end
--    date (only when sent) + swatch per option value.
-- ---------------------------------------------------------------------
create or replace function public.save_product(p_shop_id uuid, p_product_id uuid, p_data jsonb)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_id          uuid;
  v_types       jsonb := coalesce(p_data -> 'types', '[]'::jsonb);
  v_variants    jsonb := coalesce(p_data -> 'variants', '[]'::jsonb);
  v_ntypes      integer;
  v_keys        jsonb := '{}'::jsonb;
  v_type        jsonb;
  v_val         jsonb;
  v_var         jsonb;
  v_type_id     uuid;
  v_value_id    uuid;
  v_pos         integer := 0;
  v_vpos        integer;
  v_keep        uuid[];
  v_keep_vars   uuid[] := '{}';
  v_v1          uuid;
  v_v2          uuid;
  v_var_id      uuid;
  v_stock       integer;
  v_price       numeric;
  v_expected    integer := 1;
  v_cur         integer;
  v_base        integer;
  v_collection  text;
  v_categories  text[];
  v_name        text;
  v_related     uuid[];
begin
  if p_shop_id is null or not private.is_shop_member(p_shop_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object'
     or jsonb_typeof(v_types) <> 'array' or jsonb_typeof(v_variants) <> 'array' then
    raise exception 'Invalid item' using errcode = '22023';
  end if;
  v_ntypes := jsonb_array_length(v_types);
  if v_ntypes > 2 then
    raise exception 'An item can have at most 2 option types' using errcode = '23514';
  end if;

  perform set_config('app.stock_reason', 'edit', true);

  v_name := trim(coalesce(p_data ->> 'name', ''));
  v_collection := nullif(trim(coalesce(p_data ->> 'collection', '')), '');
  if char_length(v_collection) > 50 then
    raise exception 'Collection names must be 1 to 50 characters' using errcode = '23514';
  end if;
  select coalesce(array_agg(c order by o), '{}') into v_categories
  from (select distinct on (lower(trim(c))) trim(c) as c, o
        from jsonb_array_elements_text(coalesce(p_data -> 'categories', '[]'::jsonb)) with ordinality as e(c, o)
        where trim(c) <> ''
        order by lower(trim(c)), o) x;
  if exists (select 1 from unnest(v_categories) c where char_length(c) > 50) then
    raise exception 'Category names must be 1 to 50 characters' using errcode = '23514';
  end if;

  -- ---- The item itself ----
  if p_product_id is null then
    v_id := coalesce(nullif(p_data ->> 'id', '')::uuid, gen_random_uuid());
    insert into public.products (id, shop_id, name, price)
    values (v_id, p_shop_id, v_name, coalesce((p_data ->> 'price')::numeric, 0));
  else
    select p.id into v_id from public.products p
    where p.id = p_product_id and p.shop_id = p_shop_id
    for update;
    if not found then
      raise exception 'Item not found' using errcode = 'P0002';
    end if;
  end if;

  update public.products
     set name        = v_name,
         description = nullif(trim(coalesce(p_data ->> 'description', '')), ''),
         price       = (p_data ->> 'price')::numeric,
         sale_price  = nullif(p_data ->> 'sale_price', '')::numeric,
         code        = nullif(trim(coalesce(p_data ->> 'code', '')), ''),
         collection  = v_collection,
         categories  = v_categories,
         is_active   = coalesce((p_data ->> 'is_active')::boolean, true),
         brand       = nullif(trim(coalesce(p_data ->> 'brand', '')), ''),
         expiry_date = nullif(p_data ->> 'expiry_date', '')::date,
         barcode     = nullif(trim(coalesce(p_data ->> 'barcode', '')), ''),
         weight      = nullif(trim(coalesce(p_data ->> 'weight', '')), '')
   where id = v_id;

  -- ---- Step 10.1 extras (only when sent, so older callers keep them) ----
  if p_data ? 'related_ids' then
    if jsonb_typeof(p_data -> 'related_ids') <> 'array' or jsonb_array_length(p_data -> 'related_ids') > 8 then
      raise exception 'Pick at most 8 related items' using errcode = '23514';
    end if;
    -- only items of THIS shop, never the item itself
    select coalesce(array_agg(x.id order by x.o), '{}') into v_related
    from (select (e #>> '{}')::uuid as id, min(o) as o
          from jsonb_array_elements(p_data -> 'related_ids') with ordinality as r(e, o)
          group by 1) x
    where x.id <> v_id and exists (select 1 from public.products p where p.id = x.id and p.shop_id = p_shop_id);
  end if;
  update public.products
     set details      = case when p_data ? 'details' then coalesce(p_data -> 'details', '[]'::jsonb) else details end,
         in_the_box   = case when p_data ? 'in_the_box' then coalesce(p_data -> 'in_the_box', '[]'::jsonb) else in_the_box end,
         badge_type   = case when p_data ? 'badge_type' then nullif(p_data ->> 'badge_type', '') else badge_type end,
         badge_text   = case when p_data ? 'badge_text' then nullif(p_data -> 'badge_text', 'null'::jsonb) else badge_text end,
         related_mode = case when p_data ? 'related_mode' then coalesce(nullif(p_data ->> 'related_mode', ''), 'collection') else related_mode end,
         related_ids  = case when p_data ? 'related_ids' then v_related else related_ids end,
         sale_ends_at = case when p_data ? 'sale_ends_at' then nullif(p_data ->> 'sale_ends_at', '')::timestamptz else sale_ends_at end
   where id = v_id;

  perform private.ensure_catalog_labels(p_shop_id, v_collection, v_categories);

  -- ---- Wholesale price: owners only ----
  if p_data ? 'cost' then
    if not private.is_shop_owner(p_shop_id) then
      raise exception 'Only the shop owner can change the wholesale price' using errcode = '42501';
    end if;
    if jsonb_typeof(p_data -> 'cost') = 'number' then
      insert into public.product_costs (shop_id, product_id, wholesale_price)
      values (p_shop_id, v_id, (p_data ->> 'cost')::numeric)
      on conflict (product_id) do update set wholesale_price = excluded.wholesale_price;
    else
      delete from public.product_costs where product_id = v_id;
    end if;
  end if;

  -- ---- Option types + values ----
  select coalesce(array_agg((t ->> 'id')::uuid), '{}') into v_keep
  from jsonb_array_elements(v_types) t where nullif(t ->> 'id', '') is not null;
  delete from public.product_option_types where product_id = v_id and id <> all (v_keep);

  for v_type in select value from jsonb_array_elements(v_types) loop
    v_pos := v_pos + 1;
    if char_length(trim(coalesce(v_type ->> 'name', ''))) not between 1 and 50 then
      raise exception 'Option names must be 1 to 50 characters' using errcode = '23514';
    end if;
    if jsonb_typeof(v_type -> 'values') <> 'array' or jsonb_array_length(v_type -> 'values') not between 1 and 50 then
      raise exception '% needs 1 to 50 values', trim(v_type ->> 'name') using errcode = '23514';
    end if;
    v_expected := v_expected * jsonb_array_length(v_type -> 'values');

    if nullif(v_type ->> 'id', '') is not null then
      update public.product_option_types
         set name = trim(v_type ->> 'name'), position = v_pos
       where id = (v_type ->> 'id')::uuid and product_id = v_id
      returning id into v_type_id;
      if v_type_id is null then
        raise exception 'An option type was not found' using errcode = 'P0002';
      end if;
    else
      insert into public.product_option_types (shop_id, product_id, position, name)
      values (p_shop_id, v_id, v_pos, trim(v_type ->> 'name'))
      returning id into v_type_id;
    end if;

    select coalesce(array_agg((x ->> 'id')::uuid), '{}') into v_keep
    from jsonb_array_elements(v_type -> 'values') x where nullif(x ->> 'id', '') is not null;
    delete from public.product_option_values where option_type_id = v_type_id and id <> all (v_keep);
    -- temporary names, so renames like A→B, B→A never clash
    update public.product_option_values set value = '~' || id::text where option_type_id = v_type_id;

    v_vpos := 0;
    for v_val in select value from jsonb_array_elements(v_type -> 'values') loop
      v_vpos := v_vpos + 1;
      if char_length(trim(coalesce(v_val ->> 'value', ''))) not between 1 and 100 then
        raise exception 'Option values must be 1 to 100 characters' using errcode = '23514';
      end if;
      v_value_id := null;
      if nullif(v_val ->> 'id', '') is not null then
        update public.product_option_values
           set value = trim(v_val ->> 'value'), position = v_vpos,
               photo_id = nullif(v_val ->> 'photo_id', '')::uuid,
               swatch = nullif(v_val ->> 'swatch', '')
         where id = (v_val ->> 'id')::uuid and option_type_id = v_type_id
        returning id into v_value_id;
        if v_value_id is null then
          raise exception 'An option value was not found' using errcode = 'P0002';
        end if;
      else
        insert into public.product_option_values (shop_id, product_id, option_type_id, value, position, photo_id, swatch)
        values (p_shop_id, v_id, v_type_id, trim(v_val ->> 'value'), v_vpos, nullif(v_val ->> 'photo_id', '')::uuid,
                nullif(v_val ->> 'swatch', ''))
        returning id into v_value_id;
      end if;
      v_keys := v_keys || jsonb_build_object(coalesce(v_val ->> 'key', v_value_id::text), v_value_id::text);
    end loop;
    v_type_id := null;
  end loop;

  -- ---- Stock: one box, or one per value / combination ----
  if v_ntypes = 0 then
    delete from public.product_variants where product_id = v_id;
    v_stock := case when jsonb_typeof(p_data -> 'stock') = 'number' then (p_data ->> 'stock')::integer end;
    if v_stock < 0 then
      raise exception 'Stock can''t be negative' using errcode = '23514';
    end if;
    if p_data ? 'stock_base' then
      select stock into v_cur from public.products where id = v_id;
      v_base := case when jsonb_typeof(p_data -> 'stock_base') = 'number' then (p_data ->> 'stock_base')::integer end;
      if v_stock is not distinct from v_base then
        v_stock := v_cur;                       -- not touched: keep the current stock
      elsif v_cur is distinct from v_base then
        raise exception 'Stock changed while you were editing (a new order or a quick stock change). Reload the page and try again.';
      end if;
    end if;
    update public.products set stock = v_stock where id = v_id;
  else
    update public.products set stock = null where id = v_id and stock is not null;
    delete from public.product_variants where product_id = v_id and value1_id is null;  -- older data

    for v_var in select value from jsonb_array_elements(v_variants) loop
      v_v1 := (v_keys ->> (v_var ->> 'v1'))::uuid;
      v_v2 := case when v_ntypes = 2 then (v_keys ->> (v_var ->> 'v2'))::uuid end;
      if v_v1 is null or (v_ntypes = 2 and v_v2 is null) then
        raise exception 'Invalid option combination' using errcode = '22023';
      end if;
      v_stock := case when jsonb_typeof(v_var -> 'stock') = 'number' then (v_var ->> 'stock')::integer end;
      v_price := case when jsonb_typeof(v_var -> 'price') = 'number' then (v_var ->> 'price')::numeric end;
      if v_stock < 0 then
        raise exception 'Stock can''t be negative' using errcode = '23514';
      end if;
      if v_price < 0 or v_price > 1000000 then
        raise exception 'Option prices must be from 0 to 1000000' using errcode = '23514';
      end if;

      v_var_id := null;
      v_cur := null;
      select pv.id, pv.stock into v_var_id, v_cur from public.product_variants pv
      where pv.product_id = v_id and pv.value1_id = v_v1 and pv.value2_id is not distinct from v_v2
      for update;
      if v_var_id is not null and v_var ? 'stock_base' then
        v_base := case when jsonb_typeof(v_var -> 'stock_base') = 'number' then (v_var ->> 'stock_base')::integer end;
        if v_stock is not distinct from v_base then
          v_stock := v_cur;                     -- not touched: keep the current stock
        elsif v_cur is distinct from v_base then
          raise exception 'Stock changed while you were editing (a new order or a quick stock change). Reload the page and try again.';
        end if;
      end if;

      if v_var_id is not null then
        update public.product_variants pv
           set label = left(a.value || coalesce(' / ' || b.value, ''), 100), stock = v_stock,
               price_override = v_price, sort_order = a.position * 1000 + coalesce(b.position, 0)
          from public.product_option_values a
          left join public.product_option_values b on b.id = v_v2
         where pv.id = v_var_id and a.id = v_v1;
      else
        insert into public.product_variants
          (shop_id, product_id, value1_id, value2_id, label, stock, price_override, sort_order)
        select p_shop_id, v_id, v_v1, v_v2,
               left(a.value || coalesce(' / ' || b.value, ''), 100), v_stock, v_price,
               a.position * 1000 + coalesce(b.position, 0)
        from public.product_option_values a
        left join public.product_option_values b on b.id = v_v2
        where a.id = v_v1
        returning id into v_var_id;
      end if;
      v_keep_vars := v_keep_vars || v_var_id;
    end loop;

    delete from public.product_variants where product_id = v_id and id <> all (v_keep_vars);
    if (select count(*) from public.product_variants where product_id = v_id) <> v_expected then
      raise exception 'Every option combination needs a stock box' using errcode = '22023';
    end if;
  end if;

  perform set_config('app.stock_reason', '', true);
  return jsonb_build_object('product_id', v_id, 'value_ids', v_keys);
end;
$$;

-- ---------------------------------------------------------------------
-- 10. place_order(): + p_extras (gift wrap / gift message / delivery or
--     pickup day / landmark / customer language) + the sale end date.
--     Gift wrap with a price is an extra fee line (like delivery: not
--     counted in sales). The old 13-argument version is replaced.
-- ---------------------------------------------------------------------
drop function public.place_order(text, text, text, text, text, text, text, text, text, text, text, jsonb, boolean);

create function public.place_order(
  p_shop_slug        text,
  p_customer_name    text,
  p_customer_phone   text,
  p_method           text,      -- 'pickup' | 'delivery'
  p_governorate      text,
  p_district         text,
  p_city             text,
  p_neighbourhood    text,
  p_street           text,
  p_details          text,
  p_notes            text,
  p_items            jsonb,     -- [{"product_id": "…", "variant_id": "…" | null, "quantity": 2, "expected_price": 10}]
  p_policy_accepted  boolean,
  p_extras           jsonb default '{}'::jsonb   -- {gift_wrap, gift_message, day, landmark, language}
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  c_max_qty_per_item     constant integer := 20;
  c_max_entries          constant integer := 30;
  c_max_shop_per_hour    constant integer := 25;
  c_max_unconfirmed      constant integer := 3;
  c_max_phone_per_24h    constant integer := 4;

  v_shop        public.shops%rowtype;
  v_extras      jsonb := coalesce(p_extras, '{}'::jsonb);
  v_gift_wrap   boolean := false;
  v_gift_msg    text;
  v_gift_fee    numeric(10,2) := 0;
  v_fees        jsonb := '[]'::jsonb;
  v_day         date;
  v_today       date := (now() at time zone 'Asia/Beirut')::date;
  v_hour        integer := extract(hour from now() at time zone 'Asia/Beirut')::integer;
  v_landmark    text;
  v_lang        text;
  v_day_word    text;
  v_name        text;
  v_phone       text;
  v_method      text := lower(trim(coalesce(p_method, '')));
  v_gov         text;
  v_district    text;
  v_city        text;
  v_neigh       text;
  v_street      text;
  v_details     text;
  v_notes       text;
  v_gov_fee     numeric(10,2);
  v_item        record;
  v_product     public.products%rowtype;
  v_variant     public.product_variants%rowtype;
  v_option      text;
  v_available   integer;
  v_list        numeric(10,2);
  v_unit        numeric(10,2);
  v_photo       text;
  v_lines       jsonb := '[]'::jsonb;
  v_problems    jsonb := '[]'::jsonb;
  v_messages    text[] := '{}';
  v_changes     jsonb := '[]'::jsonb;   -- prices that changed since the cart was filled
  v_change_msgs text[] := '{}';
  v_subtotal    numeric(10,2) := 0;
  v_pieces      integer := 0;
  v_fee         numeric(10,2) := 0;
  v_free        boolean := false;
  v_customer_id uuid;
  v_order       public.orders%rowtype;
  v_line        jsonb;
  v_receipt     jsonb := '[]'::jsonb;
begin
  -- ---- 1. Shop ---------------------------------------------------------
  select * into v_shop
  from public.shops s
  where s.slug = lower(trim(p_shop_slug)) and s.is_active;
  if not found then
    raise exception 'Shop not found';
  end if;

  -- Closed by the owner (vacation mode): refuse with the shop's message.
  if not v_shop.accepting_orders then
    raise exception '%', coalesce(nullif(trim(coalesce(v_shop.closed_message, '')), ''),
                                  v_shop.name || ' is not taking orders right now. Please check back soon.');
  end if;

  -- ---- 2. Customer -----------------------------------------------------
  v_name := trim(coalesce(p_customer_name, ''));
  if v_name = '' then
    raise exception 'Please enter your name';
  end if;
  if char_length(v_name) > 100 then
    raise exception 'Name is too long (max 100 characters)';
  end if;

  v_phone := private.normalize_lb_phone(p_customer_phone);  -- mobile only, raises if invalid

  v_notes := nullif(trim(coalesce(p_notes, '')), '');
  if char_length(coalesce(v_notes, '')) > 2000 then
    raise exception 'Notes are too long (max 2000 characters)';
  end if;

  -- ---- 3. Pickup or delivery + address -----------------------------------
  if v_method not in ('pickup', 'delivery') then
    raise exception 'Please choose pickup or delivery';
  end if;

  -- Pickup only when the shop offers it (shops.pickup_on, off by default).
  if v_method = 'pickup' and not v_shop.pickup_on then
    raise exception '% does not offer pickup. Please choose delivery.', v_shop.name;
  end if;

  if v_method = 'delivery' then
    if not v_shop.delivery_on then
      if v_shop.pickup_on then
        raise exception '% does not deliver at the moment. Please choose pickup.', v_shop.name;
      else
        raise exception '% is not taking delivery orders at the moment.', v_shop.name;
      end if;
    end if;

    select g.name into v_gov
    from public.lebanon_governorates g
    where lower(g.name) = lower(trim(coalesce(p_governorate, '')));
    if v_gov is null then
      raise exception 'Please choose your governorate';
    end if;

    select d.name into v_district
    from public.lebanon_districts d
    where d.governorate = v_gov and lower(d.name) = lower(trim(coalesce(p_district, '')));
    if v_district is null then
      raise exception 'Please choose a district in %', v_gov;
    end if;

    v_city    := nullif(trim(coalesce(p_city, '')), '');
    v_street  := nullif(trim(coalesce(p_street, '')), '');
    v_neigh   := nullif(trim(coalesce(p_neighbourhood, '')), '');
    v_details := nullif(trim(coalesce(p_details, '')), '');
    if v_city is null then
      raise exception 'Please enter your city or town';
    end if;
    if v_street is null then
      raise exception 'Please enter your street';
    end if;
    if char_length(v_city) > 100 or char_length(v_street) > 200
       or char_length(coalesce(v_neigh, '')) > 100 or char_length(coalesce(v_details, '')) > 500 then
      raise exception 'Some of the address is too long';
    end if;

    -- Is there delivery to this governorate?
    if v_shop.delivery_mode = 'governorate' then
      select f.fee into v_gov_fee
      from public.shop_delivery_fees f
      where f.shop_id = v_shop.id and f.governorate = v_gov;
      if v_gov_fee is null then
        if v_shop.pickup_on then
          raise exception 'Sorry, % does not deliver to % yet. Please choose pickup or another address.', v_shop.name, v_gov;
        else
          raise exception 'Sorry, % does not deliver to % yet. Please choose another address.', v_shop.name, v_gov;
        end if;
      end if;
    end if;
  end if;

  -- ---- 4. Policy -------------------------------------------------------
  if v_shop.policy_on and not coalesce(p_policy_accepted, false) then
    raise exception 'Please accept the shop''s policy to place your order';
  end if;

  -- ---- 4b. Gift options, delivery / pickup day, landmark, language ------
  -- (each only when the shop turned it on; checked here, never trusted)
  if jsonb_typeof(v_extras) <> 'object' then
    raise exception 'Invalid order options';
  end if;

  if jsonb_typeof(v_extras -> 'gift_wrap') = 'boolean' and (v_extras ->> 'gift_wrap')::boolean then
    if not v_shop.gift_wrap_on then
      raise exception '% doesn''t offer gift wrap.', v_shop.name;
    end if;
    v_gift_wrap := true;
    v_gift_fee  := v_shop.gift_wrap_price;
    if v_gift_fee > 0 then
      v_fees := jsonb_build_array(jsonb_build_object(
        'label',  coalesce(nullif(trim(v_shop.gift_wrap_label ->> v_shop.default_language), ''),
                           nullif(trim(v_shop.gift_wrap_label ->> 'en'), ''), 'Gift wrap'),
        'amount', v_gift_fee));
    end if;
  end if;

  v_gift_msg := nullif(trim(coalesce(v_extras ->> 'gift_message', '')), '');
  if v_gift_msg is not null then
    if not v_shop.gift_message_on then
      raise exception '% doesn''t offer gift messages.', v_shop.name;
    end if;
    if char_length(v_gift_msg) > 140 then
      raise exception 'The gift message is too long (max 140 characters)';
    end if;
  end if;

  if v_shop.day_choice_on then
    v_day_word := case when v_method = 'pickup' then 'pickup' else 'delivery' end;
    if coalesce(v_extras ->> 'day', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
      raise exception 'Please choose a % day', v_day_word;
    end if;
    begin
      v_day := (v_extras ->> 'day')::date;
    exception when others then
      raise exception 'Please choose a % day', v_day_word;
    end;
    if v_day < v_today or v_day > v_today + v_shop.day_max_ahead then
      raise exception 'Please choose a % day between today and the next % days', v_day_word, v_shop.day_max_ahead;
    end if;
    if v_day = v_today and (v_shop.day_today_until is null or v_hour >= v_shop.day_today_until) then
      raise exception 'Same-day % is not available anymore today. Please choose another day.', v_day_word;
    end if;
  end if;

  if v_shop.landmark_on and v_method = 'delivery' then
    v_landmark := nullif(trim(coalesce(v_extras ->> 'landmark', '')), '');
    if char_length(v_landmark) > 120 then
      raise exception 'The landmark is too long (max 120 characters)';
    end if;
  end if;

  v_lang := coalesce(v_extras ->> 'language', '');
  if not (v_lang = any (v_shop.languages)) then
    v_lang := v_shop.default_language;
  end if;

  -- ---- 5. Cart shape ---------------------------------------------------
  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Your cart is empty';
  end if;
  if jsonb_array_length(p_items) > c_max_entries then
    raise exception 'Too many items in one order (max %)', c_max_entries;
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_items) as e
    where jsonb_typeof(e) <> 'object'
       or jsonb_typeof(e -> 'product_id') is distinct from 'string'
       or (e ->> 'product_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       or (e ? 'variant_id'
           and jsonb_typeof(e -> 'variant_id') <> 'null'
           and (jsonb_typeof(e -> 'variant_id') <> 'string'
                or (e ->> 'variant_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
  ) then
    raise exception 'Invalid item in cart';
  end if;

  -- expected_price (optional) = the unit price the customer SAW in the cart.
  if exists (
    select 1 from jsonb_array_elements(p_items) as e
    where e ? 'expected_price' and jsonb_typeof(e -> 'expected_price') <> 'number'
  ) then
    raise exception 'Invalid item in cart';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_items) as e,
         lateral (select case when jsonb_typeof(e -> 'quantity') = 'number'
                              then (e ->> 'quantity')::numeric end as q) as x
    where x.q is null or x.q <> trunc(x.q) or x.q < 1 or x.q > c_max_qty_per_item
  ) then
    raise exception 'Each quantity must be a whole number from 1 to %', c_max_qty_per_item;
  end if;

  -- ---- 6. Spam limits (per shop) ----------------------------------------
  -- Lock per shop + phone, so two requests at the same moment are counted.
  perform pg_advisory_xact_lock(hashtextextended('place_order:' || v_shop.id::text || ':' || v_phone, 0));

  if (select count(*) from public.orders o
      where o.shop_id = v_shop.id and o.source = 'website'
        and o.created_at > now() - interval '1 hour') >= c_max_shop_per_hour then
    raise exception 'This shop is receiving a lot of orders right now. Please try again in a little while or message the shop on WhatsApp.';
  end if;

  if (select count(*) from public.orders o
      join public.customers c on c.id = o.customer_id
      where o.shop_id = v_shop.id and c.phone = v_phone and o.status = 'unconfirmed') >= c_max_unconfirmed then
    raise exception 'You already have % orders waiting for confirmation from this shop. Please wait for the shop to contact you, or message them on WhatsApp.', c_max_unconfirmed;
  end if;

  if (select count(*) from public.orders o
      join public.customers c on c.id = o.customer_id
      where o.shop_id = v_shop.id and c.phone = v_phone
        and o.created_at > now() - interval '24 hours') >= c_max_phone_per_24h then
    raise exception 'You have reached the limit of % orders in 24 hours for this shop. Please message the shop on WhatsApp.', c_max_phone_per_24h;
  end if;

  -- ---- 7. Check every line: prices + stock (rows locked) ----------------
  -- Same product + option listed twice is merged. Sorted, so parallel
  -- orders lock rows in the same order (no deadlocks).
  for v_item in
    select (e ->> 'product_id')::uuid                 as product_id,
           (nullif(e ->> 'variant_id', ''))::uuid      as variant_id,
           sum((e ->> 'quantity')::numeric::integer)   as quantity,
           min((e ->> 'expected_price')::numeric)      as expected_min,
           max((e ->> 'expected_price')::numeric)      as expected_max
    from jsonb_array_elements(p_items) as e
    group by 1, 2
    order by 1, 2
  loop
    if v_item.quantity > c_max_qty_per_item then
      raise exception 'You can order at most % of each item', c_max_qty_per_item;
    end if;
    v_pieces := v_pieces + v_item.quantity;

    select * into v_product
    from public.products p
    where p.id = v_item.product_id and p.shop_id = v_shop.id and p.is_active
    for update;
    if not found then
      raise exception 'A product in your cart is no longer available';
    end if;

    if exists (select 1 from public.product_variants pv where pv.product_id = v_product.id) then
      -- Product with options: one combination must be chosen.
      if v_item.variant_id is null then
        raise exception 'Please choose % for %',
          coalesce((select string_agg(t.name, ' and ' order by t.position)
                    from public.product_option_types t where t.product_id = v_product.id),
                   'an option'),
          v_product.name;
      end if;

      select * into v_variant
      from public.product_variants pv
      where pv.id = v_item.variant_id and pv.product_id = v_product.id and pv.shop_id = v_shop.id
      for update;
      if not found then
        raise exception 'An option in your cart is no longer available';
      end if;

      -- "Flavor: Chocolate" or "Color: Red / Size: M", using the seller's own names.
      select string_agg(t.name || ': ' || ov.value, ' / ' order by t.position) into v_option
      from public.product_option_values ov
      join public.product_option_types t on t.id = ov.option_type_id
      where ov.id in (v_variant.value1_id, v_variant.value2_id);
      if v_option is null then
        v_option := coalesce(v_product.option_label || ': ', '') || v_variant.label;
      end if;

      v_available := v_variant.stock;
      -- The option's own price wins; otherwise sale price, otherwise price.
      v_list := coalesce(v_variant.price_override, v_product.price);
      v_unit := coalesce(v_variant.price_override,
                         case when v_product.sale_ends_at is null or v_product.sale_ends_at > now() then v_product.sale_price end,
                         v_product.price);
    else
      if v_item.variant_id is not null then
        raise exception 'An option in your cart is no longer available';
      end if;
      v_option    := null;
      v_available := v_product.stock;
      v_list      := v_product.price;
      v_unit      := coalesce(case when v_product.sale_ends_at is null or v_product.sale_ends_at > now() then v_product.sale_price end,
                               v_product.price);
    end if;

    if v_available is not null and v_available < v_item.quantity then
      v_problems := v_problems || jsonb_build_array(jsonb_build_object(
        'product_id', v_product.id,
        'variant_id', v_item.variant_id,
        'product',    v_product.name,
        'option',     v_option,
        'requested',  v_item.quantity,
        'available',  greatest(v_available, 0)
      ));
      v_messages := v_messages || (
        'Not enough stock for ' || v_product.name || coalesce(' (' || v_option || ')', '')
        || case when v_available <= 0 then ': sold out' else ': only ' || v_available || ' left' end
      );
    end if;

    select pp.storage_path into v_photo
    from public.product_photos pp
    where pp.product_id = v_product.id
    order by pp.position, pp.created_at
    limit 1;

    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'product_id',   v_product.id,
      'variant_id',   v_item.variant_id,
      'name',         v_product.name,
      'code',         v_product.code,
      'option_label', v_option,
      'list_price',   v_list,
      'unit_price',   v_unit,
      'quantity',     v_item.quantity,
      'photo',        coalesce(v_photo, v_product.image_url),
      'tracked',      v_available is not null
    ));
    v_subtotal := v_subtotal + v_unit * v_item.quantity;

    -- The price changed since it was put in the cart: don't charge a price
    -- the customer never saw.
    if v_item.expected_min is not null
       and (round(v_item.expected_min, 2) <> v_unit or round(v_item.expected_max, 2) <> v_unit) then
      v_changes := v_changes || jsonb_build_array(jsonb_build_object(
        'product_id', v_product.id,
        'variant_id', v_item.variant_id,
        'product',    v_product.name,
        'option',     v_option,
        'old_price',  round(v_item.expected_max, 2),
        'new_price',  v_unit,
        'list_price', v_list
      ));
      v_change_msgs := v_change_msgs || (
        v_product.name || coalesce(' (' || v_option || ')', '') || ': was $' ||
        to_char(round(v_item.expected_max, 2), 'FM999999990.00') || ', now $' || to_char(v_unit, 'FM999999990.00')
      );
    end if;
  end loop;

  -- The shop's own limit (1–50, default 20).
  if v_pieces > v_shop.max_pieces then
    raise exception 'You can order at most % pieces in one order (your cart has %)', v_shop.max_pieces, v_pieces;
  end if;

  if jsonb_array_length(v_problems) > 0 or jsonb_array_length(v_changes) > 0 then
    -- Nothing has been saved. The storefront shows these lists and fixes
    -- the cart (quantities and prices); the customer then orders again.
    return jsonb_build_object(
      'ok',             false,
      'error',          case when jsonb_array_length(v_problems) > 0 then 'stock' else 'prices' end,
      'message',        array_to_string(v_messages || v_change_msgs, '. ') || '.',
      'stock_problems', v_problems,
      'price_changes',  v_changes
    );
  end if;

  -- Minimum order (subtotal, before delivery).
  if v_shop.min_order_amount is not null and v_subtotal < v_shop.min_order_amount then
    raise exception 'Minimum order is $%. Please add a little more to your cart.',
      case when v_shop.min_order_amount = trunc(v_shop.min_order_amount)
           then to_char(v_shop.min_order_amount, 'FM999999990')
           else to_char(v_shop.min_order_amount, 'FM999999990.00') end;
  end if;

  -- ---- 8. Delivery fee (decided here, never by the browser) --------------
  if v_method = 'delivery' then
    v_fee := case when v_shop.delivery_mode = 'governorate' then v_gov_fee else v_shop.delivery_fixed end;
    if v_shop.free_delivery_on and v_subtotal >= v_shop.free_delivery_above then
      v_fee  := 0;
      v_free := true;
    end if;
  end if;

  -- ---- 9. Customer (one per phone per shop; existing name kept) ----------
  insert into public.customers (shop_id, name, phone, area, address)
  values (v_shop.id, v_name, v_phone, coalesce(v_city, v_district),
          nullif(left(concat_ws(', ', v_street, v_neigh, v_details), 500), ''))
  on conflict (shop_id, phone) do update
    set area    = coalesce(excluded.area, public.customers.area),
        address = coalesce(excluded.address, public.customers.address)
  returning id into v_customer_id;

  -- ---- 10. Order -----------------------------------------------------------
  insert into public.orders (
    shop_id, customer_id, source, status, method,
    governorate, district, city, neighbourhood, street, details, notes,
    subtotal, discount, delivery_fee, total, payment_method, policy_accepted_at,
    extra_fees, gift_wrap, gift_message, fulfil_date, landmark, customer_language
  )
  values (
    v_shop.id, v_customer_id, 'website', 'unconfirmed', v_method,
    v_gov, v_district, v_city, v_neigh, v_street, v_details, v_notes,
    v_subtotal, 0, v_fee, v_subtotal + v_fee + v_gift_fee, 'cod',
    case when v_shop.policy_on then now() end,
    v_fees, v_gift_wrap, v_gift_msg, v_day, v_landmark, v_lang
  )
  returning * into v_order;

  -- ---- 11. Lines + hold the stock ----------------------------------------
  -- (stock history: these changes are "order placed", for this order)
  perform set_config('app.stock_reason', 'order_placed', true);
  perform set_config('app.stock_order_id', v_order.id::text, true);

  for v_line in select value from jsonb_array_elements(v_lines) loop
    insert into public.order_items (
      shop_id, order_id, product_id, variant_id, name, code, option_label,
      list_price, unit_price, quantity, photo
    )
    values (
      v_shop.id, v_order.id,
      (v_line ->> 'product_id')::uuid, (v_line ->> 'variant_id')::uuid,
      v_line ->> 'name', v_line ->> 'code', v_line ->> 'option_label',
      (v_line ->> 'list_price')::numeric, (v_line ->> 'unit_price')::numeric,
      (v_line ->> 'quantity')::integer, v_line ->> 'photo'
    );

    if (v_line ->> 'tracked')::boolean then
      if v_line ->> 'variant_id' is not null then
        update public.product_variants pv
           set stock = pv.stock - (v_line ->> 'quantity')::integer
         where pv.id = (v_line ->> 'variant_id')::uuid;
      else
        update public.products p
           set stock = p.stock - (v_line ->> 'quantity')::integer
         where p.id = (v_line ->> 'product_id')::uuid;
      end if;
    end if;

    v_receipt := v_receipt || jsonb_build_array(jsonb_build_object(
      'name',         v_line ->> 'name',
      'option_label', v_line ->> 'option_label',
      'quantity',     (v_line ->> 'quantity')::integer,
      'list_price',   (v_line ->> 'list_price')::numeric,
      'unit_price',   (v_line ->> 'unit_price')::numeric,
      'line_total',   (v_line ->> 'unit_price')::numeric * (v_line ->> 'quantity')::integer
    ));
  end loop;

  perform set_config('app.stock_reason', '', true);
  perform set_config('app.stock_order_id', '', true);

  -- Receipt for the person who just ordered — never confirm_token.
  return jsonb_build_object(
    'ok',             true,
    'order_id',       v_order.id,
    'order_number',   v_order.order_number,
    'display_number', v_order.display_number,
    'items',          v_receipt,
    'subtotal',       v_subtotal,
    'delivery_fee',   v_fee,
    'free_delivery',  v_free,
    'total',          v_subtotal + v_fee + v_gift_fee,
    'extra_fees',     v_fees,
    'gift_wrap',      v_gift_wrap,
    'gift_message',   v_gift_msg,
    'fulfil_date',    v_day,
    'customer_name',  v_name,
    'method',         v_method,
    'governorate',    v_gov,
    'district',       v_district,
    'city',           v_city,
    'payment_method', 'cod'
  );
end;
$$;

-- Still SERVER ONLY.
revoke all on function public.place_order(text, text, text, text, text, text, text, text, text, text, text, jsonb, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.place_order(text, text, text, text, text, text, text, text, text, text, text, jsonb, boolean, jsonb) to service_role;
