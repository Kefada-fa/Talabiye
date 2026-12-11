-- Step 11 add-on: "Review highlight" shows SEVERAL reviews (or all of them).
-- Section content becomes { review_ids: [...], all: true|false } (the app reads the
-- older { review_id } as a list of one). Only private.sections_problem changes: it
-- now also checks review_ids (at most 30, each a review of this shop). Same as the
-- copy in 20261222100000_step11_d_reviews.sql otherwise.

create or replace function private.sections_problem(p_shop_id uuid, p jsonb)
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
                                 'footer_links', 'welcome', 'all_items', 'specials')
  ) then
    return 'Unknown or broken section';
  end if;
  if (select count(distinct s ->> 'id') from jsonb_array_elements(p) s) <> jsonb_array_length(p) then
    return 'Two sections have the same id';
  end if;
  if exists (select 1 from jsonb_array_elements(p) s
             where s ->> 'type' = 'hero' and jsonb_typeof(s -> 'content' -> 'slides') = 'array'
               and jsonb_array_length(s -> 'content' -> 'slides') > 5) then
    return 'A big banner can have at most 5 photos';
  end if;
  if (select count(*) from jsonb_array_elements(p) s where s ->> 'type' = 'welcome') > 1
     or (select count(*) from jsonb_array_elements(p) s where s ->> 'type' = 'all_items') > 1 then
    return 'Only one Welcome text and one All items section';
  end if;
  if (select count(*) from jsonb_array_elements(p) s where s ->> 'type' = 'specials') > 1 then
    return 'Only one Today''s specials section';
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
      elsif v_pair.key = 'review_ids' then
        -- Several reviews (Step 11 add-on): a list of at most 30 reviews of THIS shop. Any state is
        -- accepted (hiding a review later must never block saving the page); the shop only ever
        -- draws the approved ones (order_reviews_public).
        if jsonb_typeof(v_pair.value) <> 'array' or jsonb_array_length(v_pair.value) > 30 then
          return 'Pick at most 30 reviews';
        end if;
        if exists (select 1 from jsonb_array_elements(v_pair.value) x
                   where jsonb_typeof(x) <> 'string'
                      or not exists (select 1 from public.order_reviews r
                                     where r.id::text = (x #>> '{}') and r.shop_id = p_shop_id)) then
          return 'Only reviews of your shop can be shown';
        end if;
      elsif v_pair.key = 'review_id' and jsonb_typeof(v_pair.value) = 'string' then
        if not exists (select 1 from public.order_reviews r
                       where r.id::text = (v_pair.value #>> '{}') and r.shop_id = p_shop_id and r.status = 'approved') then
          return 'Only approved reviews of your shop can be shown';
        end if;
      end if;
    end loop;
  end loop;
  return null;
end;
$$;
