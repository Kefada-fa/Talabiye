-- =====================================================================
-- Testing round fixes, Part 4 (Step 10.5). Run AFTER 20261205100000.
--
--   1. Size guide (optional) per item OR per collection: a small text
--      table (max 12 rows × 6 columns) or a photo, plus a short note.
--      Shown as "<Option> guide" next to that option on the item page.
--      Item guides: members (like the rest of the item); collection
--      guides: owners (Settings → Lists). Plain text only; photos only
--      from the shop's / item's own folder.
--   2. Link in bio: <shop>/links — big buttons for the Instagram bio
--      (Settings → Shop info, owners). null = automatic buttons.
--   3. Renaming / deleting a collection or category also updates the
--      custom Link-in-bio buttons that point to it.
-- =====================================================================

-- ---------- 1. size guide ----------
create or replace function private.size_guide_ok(p jsonb, p_shop uuid, p_product uuid)
returns boolean
language plpgsql stable set search_path = ''
as $$
declare
  v_row  jsonb;
  v_cell jsonb;
  v_path text;
begin
  if p is null then
    return true;
  end if;
  if jsonb_typeof(p) <> 'object'
     or (select count(*) from jsonb_object_keys(p) k where k not in ('kind', 'option', 'rows', 'photo', 'note')) > 0
     or p ->> 'kind' not in ('table', 'photo') then
    return false;
  end if;
  -- option name + note: plain text, short
  if p ? 'option' and jsonb_typeof(p -> 'option') <> 'null'
     and (jsonb_typeof(p -> 'option') <> 'string' or char_length(p ->> 'option') > 50 or private.has_html_tag(p ->> 'option')) then
    return false;
  end if;
  if p ? 'note' and jsonb_typeof(p -> 'note') <> 'null'
     and (jsonb_typeof(p -> 'note') <> 'string' or char_length(p ->> 'note') > 200 or private.has_html_tag(p ->> 'note')) then
    return false;
  end if;
  if p ->> 'kind' = 'table' then
    if jsonb_typeof(p -> 'rows') <> 'array' or jsonb_array_length(p -> 'rows') not between 1 and 12 then
      return false;
    end if;
    for v_row in select r from jsonb_array_elements(p -> 'rows') r loop
      if jsonb_typeof(v_row) <> 'array' or jsonb_array_length(v_row) not between 1 and 6 then
        return false;
      end if;
      for v_cell in select c from jsonb_array_elements(v_row) c loop
        if jsonb_typeof(v_cell) <> 'string' or char_length(v_cell #>> '{}') > 30 or private.has_html_tag(v_cell #>> '{}') then
          return false;
        end if;
      end loop;
    end loop;
    return not (p ? 'photo' and jsonb_typeof(p -> 'photo') <> 'null');
  end if;
  -- photo: an item's guide lives in the item's folder (product-photos),
  -- a collection's guide in the shop's folder (shop-assets).
  v_path := p ->> 'photo';
  if v_path is null then
    return false;
  end if;
  if p_product is not null then
    return v_path ~ ('^' || p_shop::text || '/' || p_product::text || '/sizeguide-[A-Za-z0-9-]{1,64}\.(webp|jpg|png)$');
  end if;
  return v_path ~ ('^' || p_shop::text || '/sizeguide-[A-Za-z0-9-]{1,64}\.(webp|jpg|png)$');
end;
$$;
revoke all on function private.size_guide_ok(jsonb, uuid, uuid) from public, anon, authenticated;
grant execute on function private.size_guide_ok(jsonb, uuid, uuid) to authenticated, service_role;

-- Items (members save it like the rest of the item; RLS = members of the shop).
alter table public.products
  add column size_guide jsonb,
  add constraint products_size_guide_ok check (private.size_guide_ok(size_guide, shop_id, id));

-- Collections (owners: Settings → Lists). Only collections have one.
alter table public.shop_catalog_labels
  add column size_guide jsonb,
  add constraint shop_catalog_labels_size_guide_ok check (private.size_guide_ok(size_guide, shop_id, null)),
  add constraint shop_catalog_labels_size_guide_collection check (size_guide is null or kind = 'collection');
grant update (size_guide) on public.shop_catalog_labels to authenticated;

-- Collection guide photos: "shop-assets/<shop>/sizeguide-…" (owners only, like the other shop pictures).
create or replace function private.can_manage_shop_asset(p_name text)
returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_folder text := split_part(coalesce(p_name, ''), '/', 1);
begin
  if coalesce(p_name, '') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/(logo|share|section|about|sizeguide)-[A-Za-z0-9-]{1,64}\.(webp|jpg|png)$' then
    return false;
  end if;
  return private.is_shop_owner(v_folder::uuid);
end;
$$;

-- ---------- 2. link in bio ----------
-- {"on": true, "buttons": [{"kind": "shop" | "new" | "sale" | "whatsapp" |
--   "instagram" | "tiktok" | "facebook" | "custom", "label": {en…} | null,
--   "target": {…} (custom only)}]}  — max 12 buttons.
create or replace function private.link_bio_ok(p jsonb)
returns boolean
language plpgsql stable set search_path = ''
as $$
declare
  v_b jsonb;
begin
  if p is null then
    return true;
  end if;
  if jsonb_typeof(p) <> 'object'
     or (select count(*) from jsonb_object_keys(p) k where k not in ('on', 'buttons')) > 0
     or jsonb_typeof(p -> 'on') <> 'boolean'
     or jsonb_typeof(p -> 'buttons') <> 'array' or jsonb_array_length(p -> 'buttons') > 12
     or pg_column_size(p) > 20000
     or not private.is_plain_json(p) then
    return false;
  end if;
  for v_b in select b from jsonb_array_elements(p -> 'buttons') b loop
    if jsonb_typeof(v_b) <> 'object'
       or (select count(*) from jsonb_object_keys(v_b) k where k not in ('kind', 'label', 'target')) > 0
       or v_b ->> 'kind' not in ('shop', 'new', 'sale', 'whatsapp', 'instagram', 'tiktok', 'facebook', 'custom')
       or not (coalesce(jsonb_typeof(v_b -> 'label'), 'null') = 'null' or private.is_localized(v_b -> 'label', 40)) then
      return false;
    end if;
    if v_b ->> 'kind' = 'custom' then
      -- ("none" = its collection was deleted: the button just doesn't show)
      if jsonb_typeof(v_b -> 'target') <> 'object' or v_b -> 'target' ->> 'to' not in ('none', 'page', 'collection', 'category', 'product', 'link') then
        return false;
      end if;
      if v_b -> 'target' ->> 'to' = 'link' and not private.is_safe_link(coalesce(v_b -> 'target' ->> 'link', '')) then
        return false;
      end if;
    end if;
  end loop;
  return true;
end;
$$;
revoke all on function private.link_bio_ok(jsonb) from public, anon, authenticated;
grant execute on function private.link_bio_ok(jsonb) to authenticated, service_role;

alter table public.shops
  add column link_bio jsonb,
  add constraint shops_link_bio_ok check (private.link_bio_ok(link_bio));
-- Owners change it (RLS "Owners can update their shops"); staff can't.
grant update (link_bio) on public.shops to authenticated;

-- ---------- 3. renames also update Link-in-bio buttons ----------
create or replace function private.relabel_shop_links(p_shop_id uuid, p_kind text, p_old text, p_new text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_shop_owner(p_shop_id) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_kind not in ('collection', 'category') then
    raise exception 'Unknown list' using errcode = '22023';
  end if;
  update public.shops
     set sections = private.relabel_json(sections, p_kind, p_old, p_new),
         link_bio = private.relabel_json(link_bio, p_kind, p_old, p_new)
   where id = p_shop_id and (sections is not null or link_bio is not null);
end;
$$;
